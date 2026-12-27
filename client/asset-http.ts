import { PART_SIZE, type AssetFile, type AssetKind, type AssetLease } from './asset-contract'

export type AssetPartHeaderHook = (start: number, end: number, signal: AbortSignal) => void
export type VerifiedAsset = {
  file: AssetFile
  headers: Headers
  fetchPart: (start: number, end: number, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>
}
export type AssetVerifier = {
  verify: (
    url: string,
    lease: AssetLease,
    signal: AbortSignal,
    onPartHeaders?: AssetPartHeaderHook,
  ) => Promise<VerifiedAsset>
}
export class AssetResponseError extends Error {
  readonly status: number
  readonly denied: boolean
  constructor(status: number, denied = false) {
    super(denied ? 'Asset access or version changed' : 'Cannot verify asset response')
    this.name = 'AssetResponseError'
    this.status = status
    this.denied = denied
  }
}

// A matching, still-readable asset can survive a change elsewhere in the
// workspace. The old lease is unusable, including for manual pinning.
export class NewerAccess extends AssetResponseError {
  constructor(status: number) {
    super(status, true)
  }
}

type Interval = { start: number; end: number; status: 200 | 206 }
function decimal(value: string | null): number {
  if (!value || !/^[0-9]+$/.test(value)) return NaN
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : NaN
}

// The store uses half-open intervals, while the HTTP last position is inclusive.
export function parseAssetRange(range: string | null, size: number): Interval | null {
  if (!Number.isSafeInteger(size) || size <= 0) return null
  if (range === null) return { start: 0, end: size, status: 200 }
  const match = /^[ \t]*bytes=([0-9]*)-([0-9]*)[ \t]*$/i.exec(range)
  if (!match) return null
  if (!match[1]) {
    const suffix = decimal(match[2])
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size, status: 206 } : null
  }
  const start = decimal(match[1])
  const last = match[2] ? decimal(match[2]) : size - 1
  return start < size && last >= start ? { start, end: Math.min(last, size - 1) + 1, status: 206 } : null
}

function endpoint(raw: string) {
  if (!raw || /[?#\\\s]/.test(raw)) return
  let url: URL
  try {
    url = new URL(raw, location.origin)
  } catch {
    return
  }
  if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.href !== url.origin + url.pathname)
    return
  const id = /^\/(?:w\/[\w-]+\/)?api\/assets\/([0-9a-f]{64})$/.exec(url.pathname)?.[1]
  if (id) return { id, href: url.href }
}
export function assetId(url: string): string | undefined {
  return endpoint(url)?.id
}

const forbidden = new Set([401, 403, 404, 410])
const strong = /^"[\x21\x23-\x7e\x80-\xff]*"$/
const forwarded = [
  'Content-Type',
  'Content-Length',
  'Content-Disposition',
  'Content-Security-Policy',
  'Accept-Ranges',
  'Cache-Control',
  'ETag',
  'Last-Modified',
  'Vary',
  'Referrer-Policy',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Cross-Origin-Resource-Policy',
]

function kind(type: string | null): AssetKind {
  const prefix = type?.split('/', 1)[0].trim().toLowerCase()
  return prefix === 'image' || prefix === 'video' || prefix === 'audio' ? prefix : 'file'
}

function discard(response: Response) {
  // Some servers ignore Range and return a whole movie. Never wait for that
  // body (or an unresponsive transport's cancellation promise) to complete.
  if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
}
function reject(response: Response, denied = false): never {
  discard(response)
  throw new AssetResponseError(response.status, denied)
}

type Identity = { href: string; scope: string; access: number }
type Part = { start: number; end: number; size: number; etag: string }
async function request(identity: Identity, signal: AbortSignal, part?: Part) {
  signal.throwIfAborted()
  const headers = new Headers({ 'X-Boundless-Asset-Cache': '1' })
  if (part) {
    headers.set('Range', 'bytes=' + part.start + '-' + (part.end - 1))
    headers.set('If-Range', part.etag)
  }
  let response: Response
  try {
    response = await fetch(identity.href, {
      method: part ? 'GET' : 'HEAD',
      headers,
      signal,
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new AssetResponseError(0)
  }
  if (signal.aborted) {
    discard(response)
    signal.throwIfAborted()
  }
  const { status, headers: meta } = response
  if (forbidden.has(status) || response.redirected || (response.url && response.url !== identity.href))
    reject(response, true)
  if (status !== 200 && !(part && status === 206)) reject(response)
  const scope = meta.get('X-Boundless-Cache-Scope'),
    access = meta.get('X-Boundless-Access')
  const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(meta.get('Cache-Control') || '')
  // A legacy member endpoint has no opt-in headers at all. A partial pair or
  // any loss of identity after HEAD is a denial, never a legacy retry.
  if (!part && status === 200 && noStore && scope === null && access === null) reject(response)
  const encoding = meta.get('Content-Encoding')
  const encoded = encoding !== null && encoding.toLowerCase() !== 'identity'
  const next = decimal(access)
  if (
    !noStore &&
    !encoded &&
    scope === identity.scope &&
    next > identity.access &&
    access === String(next) &&
    meta.get('ETag') === '"bn-' + identity.href.slice(-64) + '"' &&
    meta.get('Accept-Ranges') === 'bytes' &&
    (part
      ? status === 206 &&
        response.body &&
        meta.get('ETag') === part.etag &&
        meta.get('Content-Length') === String(part.end - part.start) &&
        meta.get('Content-Range') === `bytes ${part.start}-${part.end - 1}/${part.size}`
      : !meta.has('Content-Range') && decimal(meta.get('Content-Length')) > 0)
  ) {
    discard(response)
    throw new NewerAccess(status)
  }
  if (scope !== identity.scope || access !== String(identity.access) || (part && meta.get('ETag') !== part.etag))
    reject(response, true)
  if (status !== (part ? 206 : 200) || noStore || encoded) reject(response)
  return response
}

async function exactBody(response: Response, length: number, signal: AbortSignal) {
  if (!response.body) throw new AssetResponseError(response.status)
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const result = new Uint8Array(length)
    let offset = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (!(value instanceof Uint8Array) || value.byteLength > length - offset)
        throw new AssetResponseError(response.status)
      result.set(value, offset)
      offset += value.byteLength
    }
    if (offset !== length) throw new AssetResponseError(response.status)
    return result
  } catch (error) {
    cancel()
    signal.throwIfAborted()
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new AssetResponseError(response.status)
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

type VerifiedHead = {
  identity: Identity
  file: AssetFile
  headers: Headers
}
type HeadResult = { head: VerifiedHead } | { error: unknown }
type HeadWaiter = (result: HeadResult) => void
type PendingHead = {
  controller: AbortController
  waiters: Set<HeadWaiter>
}

function parseIdentity(url: string, lease: AssetLease) {
  const target = endpoint(url)
  if (!target) throw new AssetResponseError(0)
  const { scope, access } = lease
  if (!/^[0-9a-f]{64}$/.test(scope) || !Number.isSafeInteger(access) || access < 0)
    throw new AssetResponseError(0, true)
  return { target, identity: { href: target.href, scope, access } }
}

async function fetchVerifiedHead(
  target: { id: string; href: string },
  identity: Identity,
  signal: AbortSignal,
): Promise<VerifiedHead> {
  const head = await request(identity, signal)
  discard(head)
  const meta = head.headers
  const size = decimal(meta.get('Content-Length'))
  const etag = meta.get('ETag')
  if (
    !(size > 0) ||
    !etag ||
    !strong.test(etag) ||
    meta.has('Content-Range') ||
    meta.get('Accept-Ranges')?.toLowerCase() !== 'bytes'
  )
    throw new AssetResponseError(head.status)
  const headers = new Headers()
  for (const name of forwarded) {
    const value = meta.get(name)
    if (value !== null) headers.set(name, value)
  }
  return {
    identity,
    headers,
    file: { id: target.id, etag, size, kind: kind(meta.get('Content-Type')) },
  }
}

function materializeAsset(verified: VerifiedHead, onPartHeaders?: AssetPartHeaderHook): VerifiedAsset {
  const { identity, file } = verified
  const { etag, size } = file
  return {
    headers: new Headers(verified.headers),
    file: { ...file },
    async fetchPart(start, end, partSignal) {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end > size ||
        start >= end ||
        end - start > PART_SIZE
      )
        throw new AssetResponseError(0)
      const response = await request(identity, partSignal, { start, end, size, etag })
      const content = /^bytes ([0-9]+)-([0-9]+)\/([0-9]+)$/i.exec(response.headers.get('Content-Range') || '')
      if (
        !content ||
        decimal(content[1]) !== start ||
        decimal(content[2]) !== end - 1 ||
        decimal(response.headers.get('Content-Length')) !== end - start
      )
        reject(response)
      if (decimal(content[3]) !== size) reject(response, true)
      onPartHeaders?.(start, end, partSignal)
      return exactBody(response, end - start, partSignal)
    },
  }
}

export async function verifiedAsset(
  url: string,
  lease: AssetLease,
  signal: AbortSignal,
  onPartHeaders?: AssetPartHeaderHook,
): Promise<VerifiedAsset> {
  const { target, identity } = parseIdentity(url, lease)
  return materializeAsset(await fetchVerifiedHead(target, identity, signal), onPartHeaders)
}

// Coalesce only simultaneously in-flight HEAD checks for the same canonical
// asset URL and authorization lease (scope, access, generation). Settled
// entries are removed before resolving waiters so completed authorizations are
// never reused, and each caller cancels independently.
export function createAssetVerifier(): AssetVerifier {
  const inFlight = new Map<string, PendingHead>()
  return {
    async verify(url, lease, signal, onPartHeaders) {
      signal.throwIfAborted()
      const { target, identity } = parseIdentity(url, lease)
      if (typeof lease.generation !== 'string' || !lease.generation) throw new AssetResponseError(0, true)
      const key = JSON.stringify([target.href, identity.scope, identity.access, lease.generation])
      const prior = inFlight.get(key)
      const entry: PendingHead = prior ?? { controller: new AbortController(), waiters: new Set() }

      function retire() {
        if (inFlight.get(key) === entry) inFlight.delete(key)
      }
      function settle(result: HeadResult) {
        retire()
        for (const receive of entry.waiters) receive(result)
        entry.waiters.clear()
      }
      const pending = new Promise<VerifiedAsset>((resolve, reject) => {
        const receive = (result: HeadResult) => {
          signal.removeEventListener('abort', abort)
          if ('error' in result) reject(result.error)
          else resolve(materializeAsset(result.head, onPartHeaders))
        }
        const abort = () => {
          if (!entry.waiters.delete(receive)) return
          if (!entry.waiters.size) {
            retire()
            entry.controller.abort()
          }
          reject(signal.reason)
        }
        entry.waiters.add(receive)
        signal.addEventListener('abort', abort, { once: true })
      })
      if (!prior) {
        inFlight.set(key, entry)
        void fetchVerifiedHead(target, identity, entry.controller.signal).then(
          (head) => settle({ head }),
          (error: unknown) => settle({ error }),
        )
      }
      return pending
    },
  }
}
