import { validateDoc } from '../public/model.js'
import { base, config, Issue, send, sendKeepalive, type IDMap, type Page, type Version } from './net'
import { sharedLink, type LiveLink, type LiveScope } from './live-pool'
import { ActiveDocuments, encodeCommit, expandUpdates, type YCommit } from './y-document'
import {
  checkCursor, decodeLivePacket, decodeSnapshot, encodePresenceSignal, identity,
  type Commit, type Cursor, type Identity, type LivePacket, type PresenceSignal, type Snapshot,
} from './sync-contract'
import { restoreSnapshot, type Cached } from './team-cache'

// Equal jitter keeps a fleet of tabs from retrying on the same boundaries,
// including after the exponential delay reaches its one-minute limit.
export function retryDelay(failures: number, first = 1600, sample = Math.random()) {
  const upper = Math.min(60000, first * 2 ** Math.min(10, Math.max(0, failures)))
  return Math.round(upper * (0.5 + 0.5 * sample))
}

type LiveHandlers = {
  isCurrent(): boolean
  onOpen(): void
  onPacket(packet: LivePacket): void
  onClose(denied: boolean): void
  onReconnect(): void
}

// A window can live much longer than a membership. Only retire partitions
// opened before the request which supplied this particular directory. Keep
// the watermark local: never trust a timestamp from the network or IDB.
const requestStarts = new WeakMap<Snapshot, number>()
export function membershipAsOf(data: Snapshot) {
  return requestStarts.get(data) ?? performance.timeOrigin
}

function checked<T extends Snapshot>(value: T, started?: number): T {
  validateDoc(value.doc)
  if (started !== undefined && value.full) requestStarts.set(value, started)
  return value
}

export class SyncTransport {
  private readonly signal: AbortSignal
  private reconnectTimer = 0
  private failures = 0
  private dedicated = false
  private reconnect?: () => void
  private readonly documents = new ActiveDocuments()
  private readonly wire = new WeakMap<Commit, YCommit>()

  constructor(signal: AbortSignal) {
    this.signal = signal
    signal.addEventListener('abort', () => this.documents.clear(), { once: true })
    signal.addEventListener('abort', () => this.cancelReconnect(), { once: true })
  }

  private send(action: 'me' | 'sync' | 'commit', body?: Cursor | Commit) {
    return send<unknown>(action, body, undefined, this.signal)
  }

  private async confirmsLegacyServer(current: () => boolean) {
    const owner = config.actor
    if (!current() || !owner?.id || config.public) return false
    const response = await fetch(base + '/mode.json', {
      cache: 'no-store', signal: this.signal, redirect: 'error',
    })
    if (!response.ok || !current()) return false
    const mode = await response.json()
    return current() && config.actor === owner && mode?.app === 'boundless-notes' &&
      mode.team === true && mode.authenticated === true && mode.public === false &&
      mode.actor?.id === owner.id && mode.yProtocol == null
  }

  async readIdentity() {
    return identity(await this.send('me'))
  }

  async readHead(openPages?: string[]) {
    this.documents.clear()
    const started = Date.now()
    const raw = openPages?.length
      ? await send<unknown>('sync', {openPages}, undefined, this.signal)
      : await this.send('sync')
    const head = checked(decodeSnapshot(raw), started)
    if (head.deferredBodies && !openPages?.length) throw Error('未返回完整工作区')
    return head
  }

  async pull(cursor: Cursor & { sidebarVersion?: number }) {
    checkCursor(cursor)
    const started = Date.now()
    return checked(decodeSnapshot(await this.send('sync', cursor), cursor), started)
  }

  restore(cached: Cached, response: Snapshot, me: Identity) {
    if (response.full) return response
    return checked(decodeSnapshot(restoreSnapshot(cached, response, me)))
  }

  async exchange(cursor: Cursor, pending: { body: Commit; acknowledged?: boolean } | undefined,
    current: () => boolean, checkpoint?: { pages: IDMap<Page>; versions: Version; deferred?: (id:string) => boolean }) {
    if (!current()) return
    const request = async (action: 'sync' | 'commit', body: Cursor) => {
      const raw = await this.send(action, checkpoint ? { ...body, yProtocol: 1 } as Cursor : body)
      if (!current() || !checkpoint) return raw
      try {
        return expandUpdates(raw, checkpoint.pages, checkpoint.versions, cursor.access, this.documents, checkpoint.deferred)
      } catch {
        // Never repeat an accepted mutation to recover a missing checkpoint.
        // Re-read the authorized projection from the original cursor instead.
        this.documents.clear()
        const full = await this.send('sync', cursor)
        if (action === 'commit' && raw && typeof raw === 'object' && 'commit' in raw)
          return { ...(full as object), commit: raw.commit }
        return full
      }
    }
    if (pending && !pending.acknowledged) {
      const body = pending.body
      const started = Date.now()
      let encoded = this.wire.get(body)
      if (!encoded) {
        encoded = checkpoint ? encodeCommit(body, checkpoint.pages, this.documents) : body
        this.wire.set(body, encoded)
      }
      let raw: unknown
      try {
        raw = await request('commit', encoded)
      } catch (error) {
        // Older services reject the Yjs page marker before writing. Only
        // retry that explicit refusal after checking this very same session.
        if (!encoded.yjs || !(error instanceof Issue) || error.status !== 422 ||
            error.data.error !== 'ID 不匹配' || !await this.confirmsLegacyServer(current)) throw error
        if (!current()) return
        config.yProtocol = undefined
        this.documents.clear()
        this.wire.set(body, body)
        raw = await this.send('commit', body)
      }
      const receipt = checked(decodeSnapshot(raw, body, true), started)
      if (!current()) return
      if (!receipt.duplicate || receipt.rev !== receipt.commit) return receipt
      // A cached acknowledgement can predate peer edits. On a failed
      // catch-up, retry only the read from this commit's original cursor.
      pending.acknowledged = true
    }
    const started = Date.now()
    const snap = checkpoint
      ? checked(decodeSnapshot(await request('sync', cursor), cursor), started)
      : await this.pull(cursor)
    if (current()) return snap
  }

  keepaliveCommit(
    body: Commit,
    checkpoint?: { pages: IDMap<Page>; versions: Version; deferred?: (id: string) => boolean },
  ): boolean {
    if (this.signal.aborted) return false
    let encoded = this.wire.get(body)
    if (!encoded) {
      encoded = checkpoint ? encodeCommit(body, checkpoint.pages, this.documents) : body
      this.wire.set(body, encoded)
    }
    return sendKeepalive('commit', checkpoint ? { ...encoded, yProtocol: 1 } : encoded)
  }

  private cancelReconnect() {
    clearTimeout(this.reconnectTimer)
    this.reconnect = undefined
  }

  online() {
    if (this.signal.aborted || !this.reconnect) return
    this.failures = 0
    this.reconnect()
  }

  connectLive(handlers: LiveHandlers, scope?: LiveScope): LiveLink {
    this.cancelReconnect()
    let opened: number | undefined
    const open = () => {
      if (!handlers.isCurrent()) return
      opened = Date.now()
      handlers.onOpen()
    }
    const message = (data: unknown) => {
      if (!handlers.isCurrent()) return
      const packet = decodeLivePacket(data)
      if (packet) handlers.onPacket(packet)
    }
    const close = (code: number) => {
      if (!handlers.isCurrent() || this.signal.aborted) return
      const denied = [1008, 4401, 4403, 4404].includes(code)
      handlers.onClose(denied)
      if (denied || !handlers.isCurrent() || this.signal.aborted) return
      if (opened !== undefined && Date.now() - opened >= 10000) this.failures = 0
      const resume = () => {
        if (this.reconnect !== resume || this.signal.aborted) return
        this.cancelReconnect()
        if (handlers.isCurrent()) handlers.onReconnect()
      }
      this.reconnect = resume
      if (typeof navigator === 'undefined' || navigator.onLine !== false)
        this.reconnectTimer = window.setTimeout(resume, retryDelay(this.failures++))
    }
    if (scope && config.sharedLive === 1 && !config.public && !this.dedicated &&
        config.actor?.id === scope.user && base === (scope.workspace ? '/w/' + scope.workspace : '')) {
      const link = sharedLink(scope, {
        valid: () => handlers.isCurrent() && !this.signal.aborted,
        open, message, close,
        fallback: () => {
          this.dedicated = true
          if (handlers.isCurrent() && !this.signal.aborted) handlers.onReconnect()
        },
      })
      if (link) return link
    }
    const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + base + '/live')
    socket.onopen = open
    socket.onmessage = event => message(event.data)
    socket.onclose = event => close(event?.code)
    return socket
  }

  sendPresence(socket: LiveLink | undefined, signal: PresenceSignal) {
    if (socket?.readyState !== 1 || this.signal.aborted) return
    const frame = encodePresenceSignal(signal)
    if (frame) socket.send(frame)
  }
}
