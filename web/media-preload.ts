import type { MediaRef } from './types.js'

export type MediaPreloadMode = 'none' | 'metadata' | 'auto'
export interface MediaPreloadContext {
  readonly media: MediaRef
  readonly kind: 'video' | 'audio'
  readonly eager: boolean
  readonly reducedMotion: boolean
  readonly saveData: boolean
  readonly connectionType: string
  readonly effectiveType: string
}
export type MediaPreloadPolicy = (context: MediaPreloadContext) => MediaPreloadMode | null | undefined
export interface PreloadQueueHooks<T> {
  isEager(item: T): boolean
  isQueued(item: T): boolean
  isConnected(item: T): boolean
  isVisibleNow(item: T): boolean
  resolveMode(item: T): MediaPreloadMode
  onDequeue(item: T): void
  onStart(item: T, mode: 'metadata' | 'auto'): void
  onDeferredNone(item: T): void
}
export interface PreloadQueue<T> {
  enqueue(item: T): void
  dequeue(item: T): void
  release(item: T): void
  hasActive(item: T): boolean
  pump(): void
  clear(): void
}
interface NetworkInfoLike {
  readonly saveData?: boolean
  readonly type?: string
  readonly effectiveType?: string
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

const NORMAL_ROOT_MARGIN = '280px 0px',
  REDUCED_ROOT_MARGIN = '0px 0px'
const NORMAL_ROOT_MARGIN_PX = 280,
  NORMAL_PRELOAD_CONCURRENCY = 2,
  REDUCED_PRELOAD_CONCURRENCY = 1

// An account's network setting is a ceiling. Per-embed policy may choose a
// lower mode, but must never start automatic loading on a disallowed link.
let networkAllows: (() => boolean) | undefined
let onIdle: ((id: string) => void) | undefined
export function onMediaIdle(handler: (id: string) => void) {
  onIdle = handler
}
export function releaseMediaFetch(id: string) {
  onIdle?.(id)
}
export function setMediaPreloadGate(allowed: () => boolean) {
  networkAllows = allowed
  notifySubscribers()
}

let injectedPolicy: MediaPreloadPolicy | null = null
let suppressedGlobal: unknown = null
const subscribers = new Set<() => void>()
let activeConn: NetworkInfoLike | null = null
let activeMotion: MediaQueryList | null = null
let activeReconnect = false

function readNetworkConnection(): NetworkInfoLike | null {
  if (typeof navigator === 'undefined') return null
  const raw: unknown =
    Reflect.get(navigator, 'connection') ??
    Reflect.get(navigator, 'mozConnection') ??
    Reflect.get(navigator, 'webkitConnection')
  return raw && typeof raw === 'object' ? (raw as NetworkInfoLike) : null
}
function readNetworkInfo() {
  const conn = readNetworkConnection()
  if (!conn) return { saveData: false, connectionType: '', effectiveType: '' }
  return {
    saveData: Boolean(conn.saveData),
    connectionType: typeof conn.type === 'string' ? conn.type : '',
    effectiveType: typeof conn.effectiveType === 'string' ? conn.effectiveType : '',
  }
}
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.hasAttribute('data-still')) return true
  if (typeof matchMedia === 'function') {
    try {
      return matchMedia('(prefers-reduced-motion: reduce)').matches
    } catch {}
  }
  return false
}
function notifySubscribers(): void {
  for (const cb of [...subscribers]) cb()
}
function attachEnvListeners(): void {
  const conn = !activeConn ? readNetworkConnection() : null
  if (conn && typeof conn.addEventListener === 'function') {
    activeConn = conn
    conn.addEventListener('change', notifySubscribers)
  }
  if (!activeMotion && typeof matchMedia === 'function') {
    try {
      const mq = matchMedia('(prefers-reduced-motion: reduce)')
      if (typeof mq.addEventListener === 'function') {
        activeMotion = mq
        mq.addEventListener('change', notifySubscribers)
      }
    } catch {}
  }
  if (!activeReconnect && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    activeReconnect = true
    document.addEventListener('ink:reconnected', notifySubscribers)
  }
}
function detachEnvListeners(): void {
  if (activeConn) {
    activeConn.removeEventListener?.('change', notifySubscribers)
    activeConn = null
  }
  if (activeMotion) {
    activeMotion.removeEventListener?.('change', notifySubscribers)
    activeMotion = null
  }
  if (activeReconnect && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    activeReconnect = false
    document.removeEventListener('ink:reconnected', notifySubscribers)
  }
}
export function subscribeMediaPolicy(cb: () => void): () => void {
  const first = subscribers.size === 0
  subscribers.add(cb)
  if (first) attachEnvListeners()
  let active = true
  return () => {
    if (!active) return
    active = false
    subscribers.delete(cb)
    if (subscribers.size === 0) detachEnvListeners()
  }
}
export function getMediaPreloadPolicy(): MediaPreloadPolicy | null {
  if (injectedPolicy) return injectedPolicy
  const raw: unknown = Reflect.get(globalThis, 'boundlessMediaPreloadPolicy')
  return typeof raw === 'function' && raw !== suppressedGlobal ? (raw as MediaPreloadPolicy) : null
}
export function setMediaPreloadPolicy(policy?: MediaPreloadPolicy | null): void {
  if (typeof policy === 'function') {
    injectedPolicy = policy
    suppressedGlobal = null
  } else {
    injectedPolicy = null
    suppressedGlobal = policy === null ? Reflect.get(globalThis, 'boundlessMediaPreloadPolicy') : null
  }
  notifySubscribers()
}
export function resolvePreloadMode(media: MediaRef, kind: 'video' | 'audio', eager: boolean): MediaPreloadMode {
  if (networkAllows && !networkAllows()) return 'none'
  const net = readNetworkInfo(),
    reducedMotion = prefersReducedMotion()
  const ctx: MediaPreloadContext = {
    media,
    kind,
    eager,
    reducedMotion,
    saveData: net.saveData,
    connectionType: net.connectionType,
    effectiveType: net.effectiveType,
  }
  const policy = getMediaPreloadPolicy()
  if (policy) {
    try {
      const picked = policy(ctx)
      if (picked === 'none' || picked === 'metadata' || picked === 'auto')
        return reducedMotion && picked === 'auto' ? 'metadata' : picked
    } catch {}
  }
  if (eager) return 'metadata'
  return net.saveData || net.effectiveType === 'slow-2g' || net.effectiveType === '2g' ? 'none' : 'metadata'
}
function reducePreloading(): boolean {
  if (prefersReducedMotion()) return true
  if (typeof navigator === 'undefined') return false
  // Browsers can withhold either hardware hint independently.
  try {
    const gib = 'deviceMemory' in navigator ? navigator.deviceMemory : undefined
    if (typeof gib === 'number' && gib > 0 && gib <= 2) return true
  } catch {}
  try {
    const cores = navigator.hardwareConcurrency
    return cores === 1 || cores === 2
  } catch {
    return false
  }
}
export function maxPreloadConcurrency(): number {
  return reducePreloading() ? REDUCED_PRELOAD_CONCURRENCY : NORMAL_PRELOAD_CONCURRENCY
}
export function preloadRootMargin(): { css: string; px: number } {
  return reducePreloading()
    ? { css: REDUCED_ROOT_MARGIN, px: 0 }
    : { css: NORMAL_ROOT_MARGIN, px: NORMAL_ROOT_MARGIN_PX }
}
export function createPreloadQueue<T>(hooks: PreloadQueueHooks<T>): PreloadQueue<T> {
  const active = new Set<T>(),
    queue: T[] = []
  const pickNext = (): number => {
    for (let i = 0; i < queue.length; i++) if (hooks.isEager(queue[i])) return i
    for (let i = 0; i < queue.length; i++) if (hooks.isVisibleNow(queue[i])) return i
    return 0
  }
  const pump = (): void => {
    for (const item of [...active]) if (!hooks.isConnected(item)) active.delete(item)
    for (let i = queue.length - 1; i >= 0; i--)
      if (!hooks.isQueued(queue[i]) || !hooks.isConnected(queue[i])) queue.splice(i, 1)
    const limit = maxPreloadConcurrency()
    while (active.size < limit && queue.length > 0) {
      const idx = pickNext(),
        item = queue[idx]
      queue.splice(idx, 1)
      if (!item || !hooks.isQueued(item) || !hooks.isConnected(item)) continue
      const mode = hooks.resolveMode(item)
      if (mode === 'none') {
        hooks.onDeferredNone(item)
        continue
      }
      active.add(item)
      hooks.onStart(item, mode)
    }
  }
  return {
    enqueue: (item: T) => {
      if (!hooks.isConnected(item) || active.has(item)) return
      if (!queue.includes(item)) queue.push(item)
      pump()
    },
    dequeue: (item: T) => {
      const idx = queue.indexOf(item)
      if (idx >= 0) {
        queue.splice(idx, 1)
        hooks.onDequeue(item)
      }
    },
    release: (item: T) => {
      const idx = queue.indexOf(item)
      if (idx >= 0) queue.splice(idx, 1)
      if (active.delete(item)) pump()
    },
    hasActive: (item: T) => active.has(item),
    pump,
    clear: () => {
      active.clear()
      queue.length = 0
    },
  }
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('bl:media-policy', (e: Event) => {
    if (typeof CustomEvent === 'function' && e instanceof CustomEvent) {
      if (e.detail === null) setMediaPreloadPolicy(null)
      else if (typeof e.detail === 'function') setMediaPreloadPolicy(e.detail as MediaPreloadPolicy)
      else notifySubscribers()
    } else notifySubscribers()
  })
}
