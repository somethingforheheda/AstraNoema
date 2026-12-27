import type { MediaRef } from './types.js'
import { S } from './state.js'
import {
  resolvePreloadMode,
  releaseMediaFetch,
  preloadRootMargin,
  subscribeMediaPolicy,
  createPreloadQueue,
} from './media-preload.js'

export type MediaLoadState = 'idle' | 'queued' | 'loading' | 'ready' | 'playing' | 'error' | 'released'
export type MediaStateListener = (state: MediaLoadState, el: HTMLMediaElement, userActivated: boolean) => void
export interface MountMediaOptions {
  readonly eager?: boolean
  readonly scopeKey?: string
  readonly slotKey?: string
  readonly showPoster?: () => void
  readonly isErrorCardActive: () => boolean
  readonly onUnavailable: () => void
  readonly onResetAttempts: () => void
}
interface MediaController {
  readonly el: HTMLMediaElement
  readonly media: MediaRef
  readonly kind: 'video' | 'audio'
  readonly eager: boolean
  readonly slotKey: string | null
  readonly abort: AbortController
  state: MediaLoadState
  mounted: boolean
  nearViewport: boolean
  userActivated: boolean
  previewRequested?: boolean
  showPoster?: () => void
  reattaching: boolean
  resolvedUrl: string | null
  urlPromise: Promise<string> | null
  generation: number
  slotTimer: ReturnType<typeof setTimeout> | undefined
  leaveTimer: ReturnType<typeof setTimeout> | undefined
  observerKey: string | null
  onStateChange?: MediaStateListener
  readonly isErrorCardActive: () => boolean
  readonly onUnavailable: () => void
  readonly onResetAttempts: () => void
}

const PRELOAD_SLOT_TIMEOUT_MS = 10000,
  POST_META_SLOT_HOLD_MS = 2500,
  SCROLL_AWAY_CANCEL_DELAY_MS = 350
const controllers = new Set<MediaController>()
const pendingImages = new Map<HTMLImageElement, () => void>()
const byElement = new WeakMap<HTMLMediaElement, MediaController>()
const liveSlots = new Map<string, MediaController>()
const rootIds = new WeakMap<Element, number>()
const viewportObservers = new Map<string, { observer: IntersectionObserver; targets: Set<HTMLMediaElement> }>()

let nextRootId = 1,
  globalHooksActive = false,
  fallbackListening = false,
  fallbackScheduled = false,
  sweepScheduled = false
let domObserver: MutationObserver | null = null
let unsubPolicy: (() => void) | null = null

const isReleased = (c: MediaController): boolean => c.state === 'released'
const isStale = (c: MediaController, gen: number): boolean =>
  gen !== c.generation || isReleased(c) || !c.el.isConnected
const isHttpSource = (m: MediaRef): boolean => Boolean(m.url || S.store?.private)

function setMediaState(c: MediaController, next: MediaLoadState): void {
  if (c.state === next) return
  c.state = next
  c.el.dataset.mediaState = next
  c.onStateChange?.(next, c.el, c.userActivated)
}
function abortMediaNetwork(el: HTMLMediaElement): void {
  try {
    el.pause()
  } catch {}
  if (el.hasAttribute('src') || el.currentSrc) {
    el.removeAttribute('src')
    el.preload = 'none'
    try {
      el.load()
    } catch {}
  }
}
function resolveMediaUrl(c: MediaController): Promise<string> {
  if (c.resolvedUrl) return Promise.resolve(c.resolvedUrl)
  if (c.urlPromise) return c.urlPromise
  const p = Promise.resolve(S.store?.url(c.media)).then(
    (raw) => {
      const url = raw || ''
      if (url && !isReleased(c)) c.resolvedUrl = url
      return url
    },
    () => '',
  )
  c.urlPromise = p
  void p.finally(() => {
    if (c.urlPromise === p) c.urlPromise = null
  })
  return p
}
function isNearViewport(el: Element, marginPx: number): boolean {
  if (!el.isConnected) return false
  const sr = el.closest('.scroller')?.getBoundingClientRect()
  const b =
    sr && sr.width > 0 && sr.height > 0
      ? sr
      : {
          top: 0,
          bottom: typeof window !== 'undefined' ? window.innerHeight || 0 : 0,
          left: 0,
          right: typeof window !== 'undefined' ? window.innerWidth || 0 : 0,
        }
  if (b.bottom <= b.top && b.right <= b.left) return true
  const r = el.getBoundingClientRect()
  return (
    (r.width > 0 || r.height > 0) &&
    r.bottom >= b.top - marginPx &&
    r.top <= b.bottom + marginPx &&
    r.right >= b.left - marginPx &&
    r.left <= b.right + marginPx
  )
}
const preloadQueue = createPreloadQueue<MediaController>({
  isEager: (c) => c.eager,
  isQueued: (c) => c.state === 'queued',
  isConnected: (c) => !isReleased(c) && c.el.isConnected,
  isVisibleNow: (c) => isNearViewport(c.el, 0),
  resolveMode: (c) => resolvePreloadMode(c.media, c.kind, c.eager),
  onDequeue: (c) => {
    if (c.state === 'queued') setMediaState(c, 'idle')
  },
  onDeferredNone: (c) => {
    if (c.state === 'queued') setMediaState(c, 'idle')
    if (c.kind === 'audio' && isHttpSource(c.media)) void attachAudioIdleSrc(c)
  },
  onStart: (c, mode) => {
    setMediaState(c, 'loading')
    void beginMetadataLoad(c, mode)
  },
})
function releaseSlot(c: MediaController): void {
  if (c.slotTimer !== undefined) {
    clearTimeout(c.slotTimer)
    c.slotTimer = undefined
  }
  preloadQueue.release(c)
}
function settleSlotAfterMetadata(c: MediaController): void {
  if (!preloadQueue.hasActive(c)) return
  if (
    c.el.networkState === HTMLMediaElement.NETWORK_IDLE ||
    c.el.networkState === HTMLMediaElement.NETWORK_EMPTY
  ) {
    releaseSlot(c)
    return
  }
  if (c.slotTimer !== undefined) clearTimeout(c.slotTimer)
  c.slotTimer = setTimeout(() => {
    c.slotTimer = undefined
    releaseSlot(c)
  }, POST_META_SLOT_HOLD_MS)
}
async function attachAudioIdleSrc(c: MediaController): Promise<void> {
  if (c.kind !== 'audio' || isReleased(c) || c.el.getAttribute('src')) return
  const gen = c.generation,
    url = await resolveMediaUrl(c)
  if (!url || isStale(c, gen) || c.el.getAttribute('src')) return
  c.el.preload = 'none'
  c.el.src = url
  c.onStateChange?.(c.state, c.el, c.userActivated)
}
async function beginMetadataLoad(c: MediaController, mode: 'metadata' | 'auto'): Promise<void> {
  const gen = c.generation
  if (!c.previewRequested) {
    c.slotTimer = setTimeout(() => {
      c.slotTimer = undefined
      releaseSlot(c)
    }, PRELOAD_SLOT_TIMEOUT_MS)
  }
  const url = await resolveMediaUrl(c)
  if (isStale(c, gen)) {
    releaseSlot(c)
    return
  }
  if (!url) {
    releaseSlot(c)
    setMediaState(c, 'error')
    c.onUnavailable()
    return
  }
  c.el.preload = mode
  if (c.el.getAttribute('src') !== url) c.el.src = url
  else if (c.el.error || c.el.readyState < 1) {
    try {
      c.el.load()
    } catch {}
  }
  if (c.el.readyState >= 1) {
    if (c.state !== 'playing') setMediaState(c, 'ready')
    settleSlotAfterMetadata(c)
  }
}
function enqueueMedia(c: MediaController): void {
  if (
    !c.el.isConnected ||
    c.state === 'released' ||
    c.state === 'ready' ||
    c.state === 'playing' ||
    c.state === 'loading' ||
    c.state === 'error'
  )
    return
  if (c.state !== 'queued') setMediaState(c, 'queued')
  preloadQueue.enqueue(c)
}
// Removing src may not abort an outstanding worker fetch in Chromium. Keep
// siblings playing the same attachment alive when detaching just one player.
function notifyIdle(c: MediaController) {
  const id = c.media.asset
  if (!id) return
  for (const other of controllers) {
    if (other !== c && !isReleased(other) && other.media.asset === id &&
        (other.userActivated || other.state === 'loading' || other.state === 'playing')) return
  }
  releaseMediaFetch(id)
}

function cancelInFlightMetadata(c: MediaController): void {
  if (isReleased(c) || c.userActivated || !c.el.paused || c.el.readyState >= 1) return
  if (c.leaveTimer !== undefined) {
    clearTimeout(c.leaveTimer)
    c.leaveTimer = undefined
  }
  if (c.state === 'queued') {
    preloadQueue.dequeue(c)
    return
  }
  if (c.state === 'loading') {
    c.generation++
    setMediaState(c, 'idle')
    abortMediaNetwork(c.el)
    releaseSlot(c)
    notifyIdle(c)
  }
}
function unobserveMedia(c: MediaController): void {
  const key = c.observerKey
  if (!key) return
  c.observerKey = null
  const bucket = viewportObservers.get(key)
  if (!bucket) return
  bucket.observer.unobserve(c.el)
  bucket.targets.delete(c.el)
  if (!bucket.targets.size) {
    bucket.observer.disconnect()
    viewportObservers.delete(key)
  }
}
function scheduleFallbackCheck(): void {
  if (fallbackScheduled || !controllers.size) return
  fallbackScheduled = true
  const run = () => {
    fallbackScheduled = false
    if (!controllers.size) return
    const marginPx = preloadRootMargin().px
    for (const c of [...controllers])
      if (!isReleased(c) && c.el.isConnected) handleVisibility(c, c.eager || isNearViewport(c.el, marginPx))
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else setTimeout(run, 50)
}
function setFallbackListeners(on: boolean): void {
  if (fallbackListening === on || typeof document === 'undefined' || typeof window === 'undefined') return
  fallbackListening = on
  if (!on) fallbackScheduled = false
  if (on) {
    if (typeof document.addEventListener === 'function')
      document.addEventListener('scroll', scheduleFallbackCheck, { capture: true, passive: true })
    if (typeof window.addEventListener === 'function')
      window.addEventListener('resize', scheduleFallbackCheck, { passive: true })
  } else {
    if (typeof document.removeEventListener === 'function')
      document.removeEventListener('scroll', scheduleFallbackCheck, true)
    if (typeof window.removeEventListener === 'function')
      window.removeEventListener('resize', scheduleFallbackCheck)
  }
}
function observeMedia(c: MediaController): void {
  if (isReleased(c) || !c.el.isConnected) return
  if (typeof IntersectionObserver !== 'function') {
    setFallbackListeners(true)
    handleVisibility(c, c.eager || isNearViewport(c.el, preloadRootMargin().px))
    return
  }
  const root = c.el.closest('.scroller')
  let id = 0
  if (root) {
    id = rootIds.get(root) ?? nextRootId++
    rootIds.set(root, id)
  }
  const margin = preloadRootMargin().css,
    key = id + ':' + margin
  if (c.observerKey === key) return
  unobserveMedia(c)
  let bucket = viewportObservers.get(key)
  if (!bucket) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!(entry.target instanceof HTMLMediaElement)) continue
          const target = byElement.get(entry.target)
          if (target && !isReleased(target)) handleVisibility(target, entry.isIntersecting)
        }
      },
      { root: root || null, rootMargin: margin, threshold: 0 },
    )
    bucket = { observer, targets: new Set() }
    viewportObservers.set(key, bucket)
  }
  bucket.targets.add(c.el)
  bucket.observer.observe(c.el)
  c.observerKey = key
}
// A native poster fetch has no usable error callback. Keep the first
// attempt pending while offline, including for on-demand videos.
function showCover(c: MediaController) {
  if (!c.showPoster || !c.nearViewport) return
  const offline = S.disconnected || (typeof navigator !== 'undefined' && navigator.onLine === false)
  if (offline && isHttpSource(c.media) && !/^data:/i.test(c.media.poster?.trim() || '')) return
  const show = c.showPoster
  c.showPoster = undefined
  show()
}
function handleVisibility(c: MediaController, isNear: boolean): void {
  c.nearViewport = isNear
  if (c.leaveTimer !== undefined) {
    clearTimeout(c.leaveTimer)
    c.leaveTimer = undefined
  }
  if (isReleased(c) || !c.el.isConnected) return
  if (isNear) {
    showCover(c)
    if (c.state === 'ready' || c.state === 'playing' || c.state === 'loading' || c.state === 'error') return
    if (resolvePreloadMode(c.media, c.kind, c.eager) === 'none') {
      if (isHttpSource(c.media)) {
        if (c.kind === 'audio') void attachAudioIdleSrc(c)
        else void resolveMediaUrl(c)
      }
      return
    }
    enqueueMedia(c)
    return
  }
  if (c.state === 'queued') {
    preloadQueue.dequeue(c)
    return
  }
  if (c.state === 'loading' && !c.userActivated && c.el.paused && c.el.readyState < 1) {
    c.leaveTimer = setTimeout(() => {
      c.leaveTimer = undefined
      if (!c.nearViewport) cancelInFlightMetadata(c)
    }, SCROLL_AWAY_CANCEL_DELAY_MS)
  }
}
// Detached images can keep their decoder and fetch alive until the last byte.
export function watchImage(el: HTMLImageElement): void {
  if (el.complete || !el.isConnected || pendingImages.has(el)) return
  const finish = () => {
    pendingImages.delete(el)
    el.removeEventListener('load', finish)
    el.removeEventListener('error', finish)
    teardownGlobalHooks()
  }
  pendingImages.set(el, () => {
    finish()
    el.removeAttribute('src')
  })
  el.addEventListener('load', finish)
  el.addEventListener('error', finish)
  ensureGlobalHooks()
}
function scheduleSweep(): void {
  if (sweepScheduled || !(controllers.size || pendingImages.size)) return
  sweepScheduled = true
  queueMicrotask(() => {
    sweepScheduled = false
    sweepDetachedMedia()
  })
}
function onPageChange(): void {
  sweepDetachedMedia()
  for (const c of [...controllers]) if (!isReleased(c)) cancelInFlightMetadata(c)
}
function refreshAllMediaPolicies(): void {
  sweepDetachedMedia()
  for (const c of [...controllers]) {
    if (isReleased(c) || !c.el.isConnected) continue
    showCover(c)
    if (c.previewRequested) continue
    if (!c.eager) observeMedia(c)
    if (resolvePreloadMode(c.media, c.kind, c.eager) === 'none') {
      cancelInFlightMetadata(c)
      if (c.kind === 'audio' && c.nearViewport && isHttpSource(c.media)) void attachAudioIdleSrc(c)
    } else if (c.eager || c.nearViewport) enqueueMedia(c)
  }
  preloadQueue.pump()
}
function ensureGlobalHooks(): void {
  if (globalHooksActive) return
  globalHooksActive = true
  unsubPolicy = subscribeMediaPolicy(refreshAllMediaPolicies)
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
    domObserver = new MutationObserver(scheduleSweep)
    domObserver.observe(document.body, { childList: true, subtree: true })
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
    document.addEventListener('bl:page-change', onPageChange)
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', refreshAllMediaPolicies)
    window.addEventListener('bl:end', releaseAllMedia)
    window.addEventListener('pagehide', releaseAllMedia)
    window.addEventListener('bl:page-change', onPageChange)
    window.addEventListener('hashchange', scheduleSweep)
  }
}
function teardownGlobalHooks(): void {
  if (controllers.size || pendingImages.size || !globalHooksActive) return
  globalHooksActive = false
  sweepScheduled = false
  if (unsubPolicy) {
    unsubPolicy()
    unsubPolicy = null
  }
  if (domObserver) {
    domObserver.disconnect()
    domObserver = null
  }
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function')
    document.removeEventListener('bl:page-change', onPageChange)
  if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('online', refreshAllMediaPolicies)
    window.removeEventListener('bl:end', releaseAllMedia)
    window.removeEventListener('pagehide', releaseAllMedia)
    window.removeEventListener('bl:page-change', onPageChange)
    window.removeEventListener('hashchange', scheduleSweep)
  }
  for (const bucket of viewportObservers.values()) bucket.observer.disconnect()
  viewportObservers.clear()
  setFallbackListeners(false)
  preloadQueue.clear()
}
function releaseController(c: MediaController): void {
  if (isReleased(c)) return
  c.generation++
  if (c.slotTimer !== undefined) {
    clearTimeout(c.slotTimer)
    c.slotTimer = undefined
  }
  if (c.leaveTimer !== undefined) {
    clearTimeout(c.leaveTimer)
    c.leaveTimer = undefined
  }
  const transferring = c.state === 'loading' || c.state === 'playing'
  setMediaState(c, 'released')
  c.onStateChange = undefined
  c.abort.abort()
  unobserveMedia(c)
  if (c.slotKey && liveSlots.get(c.slotKey) === c) liveSlots.delete(c.slotKey)
  controllers.delete(c)
  abortMediaNetwork(c.el)
  preloadQueue.release(c)
  if (transferring) notifyIdle(c)
  teardownGlobalHooks()
}
export function releaseAllMedia(): void {
  for (const release of pendingImages.values()) release()
  for (const c of [...controllers]) releaseController(c)
  teardownGlobalHooks()
}
export function sweepDetachedMedia(): void {
  for (const [el, release] of pendingImages) if (!el.isConnected) release()
  if (!controllers.size) return
  for (const c of [...controllers]) {
    if (isReleased(c) || c.reattaching) continue
    if (c.el.isConnected) {
      if (!c.mounted) {
        c.mounted = true
        if (c.eager) handleVisibility(c, true)
        else observeMedia(c)
      }
      continue
    }
    if (c.mounted && !c.isErrorCardActive()) releaseController(c)
  }
  teardownGlobalHooks()
}
export function releaseMediaIn(root?: ParentNode | null): void {
  if (!root) {
    sweepDetachedMedia()
    return
  }
  for (const [el, release] of pendingImages) if (root.contains(el)) release()
  for (const c of [...controllers]) {
    if (!isReleased(c) && (root === c.el || (root instanceof Node && root.contains(c.el)))) releaseController(c)
  }
}
export function isMediaReleased(el: HTMLMediaElement): boolean {
  const c = byElement.get(el)
  return !c || isReleased(c)
}
export function warmMediaUrl(el: HTMLMediaElement): void {
  const c = byElement.get(el)
  if (c && !isReleased(c) && !c.resolvedUrl) void resolveMediaUrl(c)
}
export function bindMediaState(el: HTMLMediaElement, listener: MediaStateListener): void {
  const c = byElement.get(el)
  if (!c) return
  c.onStateChange = listener
  listener(c.state, c.el, c.userActivated)
}
// Opening a video is an explicit metadata request, independent of automatic
// preload priority. Only a separate play gesture may start playback.
export function requestVideoPreview(el: HTMLMediaElement): void {
  const c = byElement.get(el)
  if (!c || c.kind !== 'video' || c.state !== 'idle' || !el.isConnected) return
  c.previewRequested = true
  setMediaState(c, 'loading')
  void beginMetadataLoad(c, 'metadata')
}
export function activateMediaPlayback(el: HTMLMediaElement): void {
  const c = byElement.get(el)
  if (!c || isReleased(c) || !c.el.isConnected) return
  if (c.leaveTimer !== undefined) {
    clearTimeout(c.leaveTimer)
    c.leaveTimer = undefined
  }
  c.userActivated = true
  releaseSlot(c)
  const playNow = (url: string) => {
    c.el.preload = 'auto'
    // A failed decoder retains its error for the same src. Setting src
    // again starts a new load and keeps play() in the user's gesture.
    if (c.el.error || c.el.getAttribute('src') !== url) c.el.src = url
    setMediaState(c, c.el.readyState >= 2 && !c.el.error ? 'playing' : 'loading')
    try {
      const p = c.el.play()
      if (p && typeof p.catch === 'function')
        p.catch(() => {
          if (!isReleased(c) && c.el.paused && c.el.readyState >= 1) setMediaState(c, 'ready')
        })
    } catch {}
  }
  if (c.resolvedUrl) {
    playNow(c.resolvedUrl)
    return
  }
  setMediaState(c, 'loading')
  const gen = c.generation
  void resolveMediaUrl(c).then((url) => {
    if (isStale(c, gen)) return
    if (!url) {
      setMediaState(c, 'error')
      c.onUnavailable()
      return
    }
    playNow(url)
  })
}
export function retryMedia(el: HTMLMediaElement): void {
  const c = byElement.get(el)
  if (!c || isReleased(c)) return
  c.resolvedUrl = null
  c.urlPromise = null
  c.mounted = true
  setMediaState(c, 'idle')
  if (!c.eager) observeMedia(c)
  showCover(c)
  if (c.userActivated) activateMediaPlayback(el)
  else if (c.previewRequested) requestVideoPreview(el)
  else enqueueMedia(c)
}
export function claimLiveMedia(slotKey: string, pageId: string): HTMLMediaElement | null {
  const c = liveSlots.get(slotKey)
  if (!c || isReleased(c) || c.reattaching) return null
  if (!c.el.isConnected) {
    releaseController(c)
    return null
  }
  const docEl = c.el.closest('[data-doc]')
  if ((docEl && docEl.getAttribute('data-doc') !== pageId) || c.el.paused || c.el.ended) return null
  c.reattaching = true
  const resumeTime = c.el.currentTime
  queueMicrotask(() => {
    c.reattaching = false
    if (isReleased(c)) return
    if (!c.el.isConnected) {
      releaseController(c)
      return
    }
    if (!c.eager) observeMedia(c)
    if (c.el.paused && !c.el.ended) {
      if (Number.isFinite(resumeTime) && Math.abs(c.el.currentTime - resumeTime) > 0.25) {
        try {
          c.el.currentTime = resumeTime
        } catch {}
      }
      try {
        const p = c.el.play()
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } catch {}
    }
    c.onStateChange?.(c.state, c.el, c.userActivated)
  })
  return c.el
}
export function mountMedia(
  el: HTMLMediaElement,
  media: MediaRef,
  kind: 'video' | 'audio',
  opts: MountMediaOptions,
): void {
  const abort = new AbortController(),
    { signal } = abort,
    eager = Boolean(opts.eager),
    slotKey = opts.slotKey || null
  let restoredProgress = false
  const c: MediaController = {
    el,
    media,
    kind,
    eager,
    slotKey,
    abort,
    state: 'idle',
    mounted: false,
    nearViewport: eager,
    showPoster: opts.showPoster,
    userActivated: false,
    reattaching: false,
    resolvedUrl: null,
    urlPromise: null,
    generation: 0,
    slotTimer: undefined,
    leaveTimer: undefined,
    observerKey: null,
    isErrorCardActive: opts.isErrorCardActive,
    onUnavailable: opts.onUnavailable,
    onResetAttempts: opts.onResetAttempts,
  }
  el.dataset.mediaState = 'idle'
  byElement.set(el, c)
  controllers.add(c)
  if (slotKey) {
    const prev = liveSlots.get(slotKey)
    if (prev && prev !== c && !prev.el.isConnected) releaseController(prev)
    liveSlots.set(slotKey, c)
  }
  ensureGlobalHooks()
  // Scope tab-local playback positions just like the view preferences. A
  // removed workspace must not erase another workspace's position.
  const ownerKey = globalThis.boundlessPref ? globalThis.boundlessPref + ':' : ''
  const progressKey = 'play:' + ownerKey + (opts.scopeKey ? opts.scopeKey + ':' : '') + String(media.asset || media.url || '')
  el.addEventListener(
    'error',
    () => {
      if (!isReleased(c) && c.state !== 'idle' && el.getAttribute('src')) {
        restoredProgress = false
        releaseSlot(c)
        setMediaState(c, 'error')
        c.onUnavailable()
      }
    },
    { signal },
  )
  el.addEventListener(
    'loadedmetadata',
    () => {
      c.onResetAttempts()
      settleSlotAfterMetadata(c)
      if (c.state !== 'playing' && !isReleased(c)) setMediaState(c, 'ready')
      if (!restoredProgress) {
        restoredProgress = true
        try {
          const saved = Number(sessionStorage.getItem(progressKey))
          if (saved > 1 && Number.isFinite(el.duration) && saved < el.duration - 1) el.currentTime = saved
        } catch {}
      }
    },
    { signal },
  )
  el.addEventListener(
    'loadeddata',
    () => {
      settleSlotAfterMetadata(c)
      if (c.state === 'loading' || c.state === 'queued' || c.state === 'idle') setMediaState(c, 'ready')
    },
    { signal },
  )
  el.addEventListener(
    'suspend',
    () => {
      if (el.readyState >= 1) releaseSlot(c)
    },
    { signal },
  )
  const onPlaying = () => {
    c.userActivated = true
    releaseSlot(c)
    if (!isReleased(c)) setMediaState(c, 'playing')
  }
  el.addEventListener('play', onPlaying, { signal })
  el.addEventListener('playing', onPlaying, { signal })
  el.addEventListener(
    'pause',
    () => {
      if (!c.reattaching && c.state === 'playing') setMediaState(c, 'ready')
    },
    { signal },
  )
  el.addEventListener(
    'seeking',
    () => {
      c.userActivated = true
    },
    { signal },
  )
  el.addEventListener(
    'timeupdate',
    () => {
      try {
        if (!el.paused) sessionStorage.setItem(progressKey, String(el.currentTime))
      } catch {}
    },
    { signal },
  )
  el.addEventListener(
    'ended',
    () => {
      try {
        sessionStorage.removeItem(progressKey)
      } catch {}
    },
    { signal },
  )
  el.addEventListener(
    'pointerdown',
    () => {
      warmMediaUrl(el)
    },
    { signal },
  )
  el.addEventListener(
    'click',
    () => {
      if (!isReleased(c) && el.paused && (el.readyState === 0 || !el.getAttribute('src')))
        activateMediaPlayback(el)
    },
    { signal },
  )
  queueMicrotask(() => {
    if (!isReleased(c) && el.isConnected) {
      c.mounted = true
      if (c.eager) handleVisibility(c, true)
      else observeMedia(c)
    }
  })
}
