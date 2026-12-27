import { validateDoc } from '../public/model.js'
import { base, send } from './net'
import {
  checkCursor, decodeLivePacket, decodeSnapshot, encodePresenceSignal, identity,
  type Commit, type Cursor, type Identity, type LivePacket, type PresenceSignal, type Snapshot,
} from './sync-contract'
import { restoreSnapshot, type Cached } from './team-cache'

type LiveHandlers = {
  isCurrent(): boolean
  onOpen(): void
  onPacket(packet: LivePacket): void
  onClose(): void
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

  constructor(signal: AbortSignal) {
    this.signal = signal
    signal.addEventListener('abort', () => clearTimeout(this.reconnectTimer), { once: true })
  }

  private send(action: 'me' | 'sync' | 'commit', body?: Cursor | Commit) {
    return send<unknown>(action, body, undefined, this.signal)
  }

  async readIdentity() {
    return identity(await this.send('me'))
  }

  async readHead() {
    const started = Date.now()
    return checked(decodeSnapshot(await this.send('sync')), started)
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
    current: () => boolean) {
    if (!current()) return
    if (pending && !pending.acknowledged) {
      const body = pending.body
      const started = Date.now()
      const receipt = checked(decodeSnapshot(await this.send('commit', body), body, true), started)
      if (!current()) return
      if (!receipt.duplicate || receipt.rev !== receipt.commit) return receipt
      // A cached acknowledgement can predate peer edits. On a failed
      // catch-up, retry only the read from this commit's original cursor.
      pending.acknowledged = true
    }
    const snap = await this.pull(cursor)
    if (current()) return snap
  }

  connectLive(handlers: LiveHandlers) {
    clearTimeout(this.reconnectTimer)
    const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + base + '/live')
    socket.onopen = () => {
      if (handlers.isCurrent()) handlers.onOpen()
    }
    socket.onmessage = event => {
      if (!handlers.isCurrent()) return
      const packet = decodeLivePacket(event.data)
      if (packet) handlers.onPacket(packet)
    }
    socket.onclose = () => {
      if (!handlers.isCurrent()) return
      handlers.onClose()
      if (!handlers.isCurrent()) return
      this.reconnectTimer = window.setTimeout(() => {
        if (handlers.isCurrent()) handlers.onReconnect()
      }, 2200)
    }
    return socket
  }

  sendPresence(socket: WebSocket | undefined, signal: PresenceSignal) {
    if (socket?.readyState !== 1 || this.signal.aborted) return
    const frame = encodePresenceSignal(signal)
    if (frame) socket.send(frame)
  }
}
