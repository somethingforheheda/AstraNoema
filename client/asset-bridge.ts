import type { AssetLease } from './asset-contract'
import { localDatabase } from './indexed-db'
import type { Snapshot } from './sync-contract'
import type { Notebook } from './net'

declare const __BL_MEDIA_WORKER__: string
const marker = 'bn-media-active'
const supported = typeof __BL_MEDIA_WORKER__ === 'string'
const ours = (worker: ServiceWorker | null | undefined) =>
  !!worker &&
  /^\/bl-[A-Z0-9]{8}\.js\?bn=media-v1$/.test(worker.scriptURL.slice(location.origin.length)) &&
  worker.scriptURL.startsWith(location.origin + '/')

let registration: Promise<boolean> | undefined
let session: Promise<typeof import('./asset-session')> | undefined
let ended = false
let listening = false

function container() {
  try {
    return navigator.serviceWorker
  } catch {
    return undefined
  }
}

export function assetWorkerControlling() {
  return supported && !ended && container()?.controller?.scriptURL === location.origin + __BL_MEDIA_WORKER__
}

export function stopReads(lease?: AssetLease, id?: string) {
  const sw = container()?.controller
  if (ours(sw))
    sw?.postMessage({ type: 'bn-media:cancel', scope: lease?.scope, id, lease, mediaOnly: !lease && !!id })
}

// Chromium can delay aborting an intercepted fetch until its response
// headers arrive. Track only this window's pending preload handshakes.
const preloads = new Set<string>()
export function startPreload(signal: AbortSignal) {
  const worker = container()?.controller
  const token = crypto.randomUUID()
  const cancel = () => {
    preloads.delete(token)
    try {
      if (ours(worker)) worker?.postMessage({ type: 'bn-media:cancel-preload', token })
    } catch {
      // A controller replaced during an update may have stopped already.
    }
  }
  preloads.add(token)
  signal.addEventListener('abort', cancel, { once: true })
  return {
    token,
    done() {
      signal.removeEventListener('abort', cancel)
      preloads.delete(token)
    },
  }
}

async function install(): Promise<boolean> {
  const service = navigator.serviceWorker
  const existing = await service.getRegistration('/')
  if (existing && [existing.active, existing.installing, existing.waiting].some((w) => w && !ours(w))) return false
  const registered = await service.register(__BL_MEDIA_WORKER__, { scope: '/', updateViaCache: 'none' })
  return [registered.active, registered.installing, registered.waiting].some(ours)
}

// Independent of document IndexedDB. Even consent or login pages can be the
// first page opened after a logout, before the editor has been loaded.
export async function clearMediaOnSignOut(current: () => boolean) {
  if (!supported) return
  try {
    if (!current() || !localStorage.getItem(marker)) return
    stopReads()
    const { createAssetRepository } = await import('./asset-db')
    const repo = createAssetRepository()
    try {
      await repo.clear(undefined, current)
      if (current()) localStorage.removeItem(marker)
    } finally {
      repo.close()
    }
  } catch {
    /* a failed browser storage cleanup must not block logout */
  }
}

export async function clearWorkspaceMedia(workspace: string, user: string, current: () => boolean) {
  if (!supported) return
  try {
    if (!current() || !localStorage.getItem(marker)) return
    const [{ scopeHash, settingsKey }, { createAssetRepository }] = await Promise.all([
      import('./asset-policy'), import('./asset-db'),
    ])
    const scope = await scopeHash(workspace, user)
    if (!current()) return
    try { localStorage.removeItem(settingsKey(scope)) } catch { /* continue clearing data */ }
    const repo = createAssetRepository()
    try {
      const lease = await repo.current(scope)
      if (!lease || !current()) return
      try { stopReads(lease) } catch { /* the worker may have been replaced */ }
      await repo.clear(scope, current, lease)
    } finally {
      repo.close()
    }
  } catch {
    /* keep other workspaces and their shared media marker intact */
  }
}

// A previously installed worker may control the first guest tab after logout.
// Reply immediately even when storage is unavailable, without opening a database.
function listen(service: ServiceWorkerContainer) {
  if (listening) return
  service.addEventListener('message', (event) => {
    const port = event.ports[0]
    if (
      !port ||
      event.data?.type !== 'bn-media:lease' ||
      event.source !== service.controller ||
      !ours(service.controller)
    )
      return
    // A cancel may reach the worker before its fetch event is dispatched.
    const token = event.data.preload
    const stale = () => ended || (token && !preloads.has(token))
    if (stale() || !registration || !session) {
      port.postMessage(null)
      port.close()
      return
    }
    void session
      .then((m) => m.workerLease())
      .catch(() => null)
      .then((info) => port.postMessage(stale() ? null : info))
      .finally(() => port.close())
  })
  listening = true
}

export function prepareAssetWorker(member: boolean) {
  if (!supported || !globalThis.isSecureContext || registration || ended) return
  const service = container()
  if (!service) return
  listen(service)
  if (!member) return
  try {
    if (!localDatabase() || !globalThis.crypto?.subtle) return
  } catch {
    return
  }
  const end = () => {
    ended = true
    void session?.then((m) => m.stop()).catch(() => {})
  }
  window.addEventListener('bl:cache-stop', end, { once: true })
  window.addEventListener('bl:end', end, { once: true })
  registration = install().catch(() => false)
  session = import('./asset-session')
  void session.catch(() => {})
  return true
}

export async function runtimeAvailable(retry = false) {
  const attempt = registration
  if (!attempt) return false
  if (await attempt) return true
  if (!retry || ended) return false
  // An explicit foreground retry may recover from a transient failure. Reuse
  // the existing listeners, and still respect any other site's registration.
  if (registration === attempt) registration = install().catch(() => false)
  return registration
}

export function synchronizeAssets(data: Snapshot, previous?: Notebook, before = performance.timeOrigin) {
  if (!supported || ended) return
  if (data.full && !data.public && data.workspaces?.length) {
    try {
      const { access, workspaces } = data
      if (localStorage.getItem(marker)) {
        const media = (session ??= import('./asset-session'))
        void media
          .then((m) => {
            if (!ended) return m.pruneSpaces(access, workspaces, before)
          })
          .catch(() => {})
      }
    } catch {
      /* No durable storage on this device. */
    }
  }
  if (!registration || (!data.full && !session)) return
  const current = (session ??= import('./asset-session'))
  // Do not retain whole sync responses in a delayed listener.
  const { full, access } = data
  const oldPages = !full && previous ? Object.keys(data.doc.pages).map((id) => previous.pages[id]) : []
  void current
    .then((media) => {
      if (ended) return
      if (full) return media.open(access, marker)
      return media.reviewChanges(oldPages)
    })
    .catch(() => {
      /* attachment caching is optional */
    })
}
