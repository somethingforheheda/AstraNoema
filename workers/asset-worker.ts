import { createAssetRepository } from '../client/asset-db'
import {
  assetId,
  AssetResponseError,
  createAssetVerifier,
  NewerAccess,
  parseAssetRange,
} from '../client/asset-http'
import { createAssetPump, sameLease } from '../client/asset-pump'
import type { AssetLease } from '../client/asset-contract'

declare const self: ServiceWorkerGlobalScope

const repo = createAssetRepository()
const pump = createAssetPump(repo)
const verifier = createAssetVerifier()
type Part = { key: string; start: number; end: number }
type Check = {
  id: string
  clientId: string
  media: boolean
  controller: AbortController
  preload?: string
  lease?: AssetLease
  cancelled?: Set<string>
  ready?: (part: Part) => void
}
const checking = new Set<Check>()
const receiving = new Map<AbortSignal, Part>()

// Chromium propagates a cancelled response stream before it propagates an
// abort on the intercepted Request. Publish verified 206 headers promptly to
// every reader joining the same in-flight transfer, including late joiners.
function announce(part: Part, signal: AbortSignal) {
  receiving.set(signal, part)
  for (const check of checking) check.ready?.(part)
}
function waitForHeaders(check: Check, key: string, start: number) {
  return new Promise<void>((resolve) => {
    check.ready = (part) => {
      if (part.key === key && part.start <= start && start < part.end) resolve()
    }
    for (const part of receiving.values()) check.ready(part)
  })
}

const digest = /^[a-f0-9]{64}$/
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
type Grant = { lease: AssetLease; budget: number }

function readLease(data: unknown): AssetLease | undefined {
  if (!object(data)) return
  const { scope, access, generation } = data
  if (
    typeof scope !== 'string' ||
    !digest.test(scope) ||
    typeof access !== 'number' ||
    !Number.isSafeInteger(access) ||
    access < 0 ||
    typeof generation !== 'string' ||
    !generation
  )
    return
  return { scope, access, generation }
}
function grant(data: unknown): Grant | undefined {
  if (!object(data)) return
  const lease = readLease(data.lease),
    { budget } = data
  if (!lease || typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0) return
  return { lease, budget }
}

// Only the application shell for this exact workspace can opt in. Share pages,
// including those in a secondary workspace, never participate in the protocol.
function workspace(client: Client) {
  if (client.type !== 'window') return
  const url = new URL(client.url)
  if (url.origin !== self.location.origin) return
  return /^(\/w\/[\w-]+)?\/?$/.exec(url.pathname)?.[0].replace(/\/$/, '')
}

function askWindow(client: Client, signal: AbortSignal, preload?: string): Promise<Grant | undefined> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timer = setTimeout(stop, 700)
    function stop(value?: Grant) {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      port1.close()
      port2.close()
      resolve(value)
    }
    const abort = () => stop()
    if (signal.aborted) return stop()
    signal.addEventListener('abort', abort, { once: true })
    port1.onmessage = (event) => stop(grant(event.data))
    port1.onmessageerror = abort
    try {
      client.postMessage({ type: 'bn-media:lease', ...(preload ? { preload } : {}) }, [port2])
    } catch {
      stop()
    }
  })
}

const leaseKey = (lease: AssetLease) => JSON.stringify([lease.scope, lease.access, lease.generation])
function cancel(scope?: string, id?: string, lease?: AssetLease, clientId?: string, mediaOnly = false) {
  pump.cancel(scope, id, { lease, clientId, mediaOnly })
  for (const task of checking) {
    if (mediaOnly && !task.media) continue
    if ((id && task.id !== id) || (clientId && task.clientId !== clientId)) continue
    if (lease && task.lease && !sameLease(lease, task.lease)) continue
    if (!scope || task.lease?.scope === scope) task.controller.abort()
    // An in-flight handshake has no known owner yet. Remember the cancelled
    // scopes for this request only, so a late reply cannot restart a download.
    else if (!task.lease) (task.cancelled ??= new Set()).add(lease ? leaseKey(lease) : scope)
  }
}

async function invalidate(lease: AssetLease, id: string, error?: AssetResponseError) {
  cancel(lease.scope, id, lease)
  // The origin still authorized this exact file. A fresh workspace snapshot
  // decides whether its stored parts survive, never an old window's lease.
  if (error instanceof NewerAccess) return
  // Storage errors must never turn an authorization failure into a cache hit.
  try {
    await repo.remove(lease, id)
  } catch {
    /* Unavailable storage is bypassed. */
  }
}

const denied = (error: unknown): error is AssetResponseError => error instanceof AssetResponseError && error.denied

async function serve(event: FetchEvent, id: string): Promise<Response> {
  const { request, clientId } = event
  if (request.signal.aborted) return Response.error()
  const controller = new AbortController()
  const preload = request.destination === '' && request.headers.get('X-Boundless-Preload') === '1'
  // A manual preload has a range-aware fallback in the page. Never stream a
  // second full copy from the network if this worker cannot join the read.
  const fallback = () =>
    preload ? new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } }) : fetch(request)
  const media = request.destination === 'video' || request.destination === 'audio'
  const check: Check = { id, clientId, controller, media }
  if (preload) check.preload = request.headers.get('X-Boundless-Preload-Id') || undefined
  const abort = () => controller.abort()
  let prefix: string | undefined
  checking.add(check)
  request.signal.addEventListener('abort', abort, { once: true })
  try {
    const client = await self.clients.get(clientId)
    controller.signal.throwIfAborted()
    if (!client) return Response.error()
    prefix = workspace(client)
    if (prefix === undefined || new URL(request.url).pathname !== prefix + '/api/assets/' + id) return fallback()
    const permission = await askWindow(client, controller.signal, check.preload)
    controller.signal.throwIfAborted()
    if (!permission) {
      // A navigation can abandon a media decoder without propagating abort
      // to its last range request. Never refetch that tail for a missing tab.
      const owner = await self.clients.get(clientId)
      if (controller.signal.aborted || !owner || workspace(owner) !== prefix) return Response.error()
      return fallback()
    }
    const { lease, budget } = permission
    if (check.cancelled?.has(lease.scope) || check.cancelled?.has(leaseKey(lease))) return Response.error()
    check.lease = lease
    const live = await repo.current(lease.scope)
    controller.signal.throwIfAborted()
    if (!live || !sameLease(live, lease)) return fallback()
    let key: string
    const { file, headers, fetchPart } = await verifier.verify(
      request.url,
      lease,
      controller.signal,
      (start, end, signal) => announce({ key, start, end }, signal),
    )
    // A document torn down during HEAD may lose its last cancellation
    // message. Do not start a manual range on behalf of a vanished window.
    if (preload && !(await self.clients.get(clientId))) return Response.error()
    controller.signal.throwIfAborted()
    const range = parseAssetRange(request.headers.get('Range'), file.size)
    if (!range) return fallback()
    const { start, end, status } = range
    key = JSON.stringify([lease.scope, lease.access, lease.generation, id, file.etag, file.size, file.kind])
    const reader = pump
      .stream({
        lease,
        file,
        budget,
        start,
        end,
        signal: request.signal,
        clientId,
        media,
        async fetchPart(from, to, signal) {
          try {
            return await fetchPart(from, to, signal)
          } finally {
            receiving.delete(signal)
          }
        },
      })
      .getReader()
    // Only cancel this subscription while its first range is pending. The
    // pump keeps a shared request alive for the remaining readers.
    if (check.preload)
      controller.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}), { once: true })
    // Do not commit response headers until the first cache hit or a verified
    // 206. A stale or unsupported first GET can still fail or pass through.
    let first: ReturnType<typeof reader.read> | undefined = reader.read()
    await Promise.race([first, waitForHeaders(check, key, start)])
    controller.signal.throwIfAborted()
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(target) {
          try {
            const next = await (first ?? reader.read())
            first = undefined
            if (next.done) target.close()
            else target.enqueue(next.value)
          } catch (error) {
            if (denied(error)) await invalidate(lease, id, error)
            target.error(error)
          }
        },
        cancel(reason) {
          return reader.cancel(reason)
        },
      },
      { highWaterMark: 0 },
    )
    if (preload) headers.set('X-Boundless-Media-Stream', '1')
    headers.set('Cache-Control', 'no-store')
    headers.set('Content-Length', String(end - start))
    if (status === 206) headers.set('Content-Range', 'bytes ' + start + '-' + (end - 1) + '/' + file.size)
    return new Response(body, { status, headers })
  } catch (error) {
    if (error instanceof AssetResponseError) {
      if (error.denied && check.lease) await invalidate(check.lease, id, error)
      if (error instanceof NewerAccess) {
        if (preload) return new Response(null, { status: 409, headers: { 'Cache-Control': 'no-store' } })
        // The asset was authorized for a fresher epoch. Let the origin
        // independently authorize this GET and don't read or fill the stale cache.
        const owner = await self.clients.get(clientId)
        if (request.signal.aborted || !owner || workspace(owner) !== prefix) return Response.error()
        const online = await fetch(request, { cache: 'no-store', redirect: 'error' })
        if (check.lease && [401, 403, 404, 410].includes(online.status)) await invalidate(check.lease, id)
        return online
      }
      const refusal = error.status >= 400 && error.status <= 599
      if (error.denied || refusal)
        return new Response(null, {
          status: refusal ? error.status : 403,
          headers: { 'Cache-Control': 'no-store' },
        })
      // Only a complete 200 can indicate a legacy endpoint. Never reissue
      // a malformed partial response or a failed transfer without validation.
      if (error.status !== 200) return Response.error()
    }
    if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError'))
      return Response.error()
    return fallback()
  } finally {
    checking.delete(check)
    request.signal.removeEventListener('abort', abort)
  }
}

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('message', (event) => {
  const { data, source } = event
  if (!source || !('type' in source) || workspace(source) === undefined || !object(data)) return
  if (data.type === 'bn-media:cancel-preload') {
    if (!source.id || typeof data.token !== 'string' || !data.token) return
    for (const task of checking)
      if (task.clientId === source.id && task.preload === data.token) task.controller.abort()
    return
  }
  if (data.type !== 'bn-media:cancel') return
  const { scope, id } = data
  if (scope !== undefined && (typeof scope !== 'string' || !digest.test(scope))) return
  if (id !== undefined && (typeof id !== 'string' || !digest.test(id))) return
  const lease = readLease(data.lease)
  if (data.lease !== undefined && (!lease || lease.scope !== scope)) return
  // Older tabs do not identify their lease. Limit their targeted requests
  // to their own readers. An explicit sign-out still clears the whole origin.
  if (!lease && (scope || id)) {
    if (source.id) cancel(scope, id, undefined, source.id, data.mediaOnly === true)
  } else cancel(scope, id, lease)
})
self.addEventListener('fetch', (event) => {
  const { request, clientId } = event
  if (
    !clientId ||
    request.method !== 'GET' ||
    request.credentials === 'omit' ||
    request.mode === 'navigate' ||
    !['', 'image', 'audio', 'video', 'track'].includes(request.destination)
  )
    return
  const id = assetId(request.url)
  if (!id) return
  for (const key of [
    'Authorization',
    'Proxy-Authorization',
    'X-Actor',
    'If-Match',
    'If-None-Match',
    'If-Range',
    'If-Modified-Since',
    'If-Unmodified-Since',
    'X-Boundless-Asset-Cache',
  ])
    if (request.headers.has(key)) return
  event.respondWith(serve(event, id))
})
