// Boot-time IndexedDB cache session fence and connection lifecycle.
// Kept separate from TeamCache / sync-contract / recovery so the pre-auth
// bootstrap chunk only loads session fencing and cache clearing.
import { clearMediaOnSignOut, clearWorkspaceMedia } from './asset-bridge'
import { localDatabase } from './indexed-db'
const database = 'boundless-team-cache-v1'
const sessionKey = 'boundless-team-session'
const chatPrefix = 'bl:last-chat:v1'
export function chatTabKey(workspace?: string) {
  return workspace ? chatPrefix + ':' + workspace : chatPrefix
}
export const stores = ['meta', 'pages', 'dbs']
export const allStores = [...stores, 'drafts', 'imports']

let connection: Promise<IDBDatabase | null> | undefined
let opened: IDBDatabase | null = null
let generation = ''
let stopped = false
let cleanup: Promise<void> | undefined
const workspacePrefix = 'bl-workspace:'
export const draftSpoolPrefix = 'bl-draft:'
let fence = ''
let lease = ''
let retired = false

function stamp(key = sessionKey): string | null {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return null
  }
}

// Record the generation before /mode.json. A reply arriving after another
// tab signed out must not sign the old browser cache back in.
const initial = stamp()

export function currentGeneration(): string {
  return generation
}

// Include a workspace's membership lease as well as the login generation.
// Rejoining the same workspace must never attach to a retired tab group.
export function livePartition() {
  return active(generation) ? JSON.stringify([generation,lease]) : ''
}

// A workspace can be closed while its parent login remains unchanged.
export function sameCacheLogin(token: string): boolean {
  return !!token && !stopped && token === generation && stamp() === token
}

export function active(token: string): boolean {
  return !retired && sameCacheLogin(token) &&
    (!fence || (!!lease && stamp(fence) === lease))
}

export function cachedDb(): IDBDatabase | null {
  return opened
}

export function dropCachedDb(db: IDBDatabase) {
  if (opened === db) opened = null
  connection = undefined
}

export function openDb(): Promise<IDBDatabase | null> {
  const factory = localDatabase()
  if (!factory) return Promise.resolve(null)
  if (connection) return connection
  connection = new Promise<IDBDatabase | null>((resolve) => {
    const req = factory.open(database, 3)
    req.onupgradeneeded = () => {
      for (const name of allStores)
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
    }
    let abandoned = false
    const abandon = () => {
      abandoned = true
      clearTimeout(timeout)
      connection = undefined
      resolve(null)
    }
    const timeout = window.setTimeout(abandon, 1600)
    req.onblocked = req.onerror = abandon
    req.onsuccess = () => {
      clearTimeout(timeout)
      const db = req.result
      if (abandoned) {
        db.close()
        return
      }
      opened = db
      db.onversionchange = () => {
        if (opened === db) opened = null
        db.close()
        connection = undefined
      }
      db.onclose = () => {
        if (opened === db) opened = null
        connection = undefined
      }
      resolve(db)
    }
  }).catch(() => {
    connection = undefined
    return null
  })
  return connection
}

export function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    tx.oncomplete = () => resolve(true)
    tx.onabort = () => resolve(false)
  })
}

// Older tabs predate the tab-local generation marker. On their first
// authenticated load keep this user's workspace-local recovery pointers.
function ownedBy(key: string, user: string) {
  if (key.startsWith('bl-edit:')) return key.endsWith('|' + user)
  if (key.startsWith('play:')) {
    const view = key.split(':', 2)[1]
    return view === 'boundless-view-' + user ||
      (view.startsWith('boundless-view-') && view.endsWith('-' + user))
  }
  try {
    if (key.startsWith(chatPrefix)) {
      const saved: unknown = JSON.parse(sessionStorage.getItem(key) || 'null')
      return Array.isArray(saved) && saved[1] === user && chatTabKey(saved[0]) === key
    }
    const parts: unknown = JSON.parse(key.slice('boundless:filters:1:'.length))
    return Array.isArray(parts) && parts[String(parts[0]).startsWith('/w/') ? 1 : 0] === user
  } catch { return false }
}

function clearTabData(keepUser?: string) {
  try {
    if (typeof sessionStorage === 'undefined' || typeof sessionStorage.key !== 'function') return
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i)
      if (!key || !(key.startsWith('play:') || key.startsWith('bl-edit:') || key.startsWith('boundless:filters:1:') ||
          key === chatPrefix || key.startsWith(chatPrefix + ':'))) continue
      if (!keepUser || !ownedBy(key, keepUser)) sessionStorage.removeItem(key)
    }
  } catch { /* sessionStorage is optional */ }
}

export function clearTabSessionState() {
  clearTabData()
  try { sessionStorage.removeItem(sessionKey) } catch { /* optional */ }
}

// A tab on an access notice or a failed /mode.json never starts TeamCache.
// Check the local generation there too. The marker survives same-tab navigation
// gaps, including a sign-out on another tab while this app wasn't loaded.
export function watchTabSession() {
  const check = () => {
    if (generation || stopped) return // handed off to the live cache listener
    const live = stamp()
    if (live === null) return
    try {
      const before = sessionStorage.getItem(sessionKey) ?? initial
      if (before !== null && live !== before) clearTabSessionState()
    } catch { /* optional */ }
  }
  check()
  window.addEventListener('storage', (event) => {
    if (event.key === sessionKey || event.key === null) check()
  })
  window.addEventListener('pageshow', check)
}

function bindTabLogin(user: string) {
  try {
    const prior = sessionStorage.getItem(sessionKey)
    const token = stamp()
    // With IndexedDB unavailable a login may not have rotated the local
    // cache. Only a generation belonging to the verified user can be reused.
    if (!token?.startsWith(user + '|')) {
      clearTabData(user)
      sessionStorage.removeItem(sessionKey)
      return
    }
    if (!prior) clearTabData(user)
    else if (prior !== token) clearTabData()
    if (token !== prior) sessionStorage.setItem(sessionKey, token)
  } catch { /* optional */ }
}

function clearAccountLocalStorage(token: string, user: string) {
  try {
    if (stamp() !== token || typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return
    const ownView = user ? 'boundless-view-' + user : ''
    const ownChildSuffix = user ? '-' + user : ''
    for (let i = localStorage.length - 1; i >= 0; i--) {
      if (stamp() !== token) return
      const key = localStorage.key(i)
      if (!key) continue
      if (
        key.startsWith(workspacePrefix) ||
        key.startsWith(draftSpoolPrefix) ||
        key.startsWith('bn-media-pref:') ||
        key.startsWith('bn-embed-pref:') ||
        key === 'bn-media-cleared' ||
        (key.startsWith('boundless-view-') && (!user || (key !== ownView && !key.endsWith(ownChildSuffix))))
      ) {
        localStorage.removeItem(key)
      }
    }
  } catch { /* localStorage is optional */ }
}

// An origin may contain several workspaces. Rotate the fence synchronously,
// even if IndexedDB is busy or currently unavailable. Older timers and
// read/write transactions check this fence before touching any records.
async function rotate(user = ''): Promise<string> {
  const token = user + '|' + crypto.getRandomValues(new Uint32Array(4)).join('-')
  try {
    localStorage.setItem(sessionKey, token)
  } catch {
    generation = ''
  }
  clearTabSessionState()
  clearAccountLocalStorage(token, user)
  try {
    await clearMediaOnSignOut(() => stamp() === token)
    const db = await openDb()
    if (!db || (stamp() !== token && stamp() !== null)) return ''
    const tx = db.transaction(allStores, 'readwrite')
    const ready = done(tx)
    for (const name of allStores) tx.objectStore(name).clear()
    if ((await ready) && stamp() === token) return token
  } catch {
    // Unavailable storage must never prevent login or online editing.
  }
  return ''
}

export function clearTeamCache(): Promise<void> {
  clearTabSessionState()
  if (stopped) return cleanup ?? Promise.resolve()
  stopped = true
  const previous = generation || initial
  generation = ''
  window.dispatchEvent(new Event('bl:cache-stop'))
  if (stamp() === previous) cleanup = rotate().then(() => {})
  return cleanup ?? Promise.resolve()
}

function workspaceKey(workspace: string, user: string) {
  return location.origin + '|/w/' + workspace + '|' + user
}

function childViewKey(scope: string) {
  const [id, actor] = scope.slice((location.origin + '|/w/').length).split('|')
  return 'boundless-view-' + id + '-' + actor
}

function childOf(scope: string, token: string) {
  const prefix = location.origin + '|/w/'
  const suffix = '|' + token.split('|')[0]
  return scope.startsWith(prefix) && scope.endsWith(suffix) &&
    /^[\w-]{1,120}$/.test(scope.slice(prefix.length, -suffix.length))
}

// The counter advances on retirement, including when membership is lost
// and later restored under the same account. Only a fresh mode response
// which began in the new epoch may acquire a lease in it.
function marker(key: string, token: string) {
  const value = stamp(key)
  const [epoch, created] = value?.startsWith(token + '|') ? value.slice(token.length + 1).split('|') : []
  return { epoch: Number(epoch) || 0, created: Number(created) || 0 }
}

export function workspaceLogin(id: string) {
  const user = initial?.split('|')[0]
  const epoch = id && initial && user ? marker(workspacePrefix + workspaceKey(id, user), initial).epoch : 0
  return { id, epoch }
}

// A workspace can have a verified sync in flight before its first IDB row.
// Include these scopes in membership reconciliation, but never let an older
// request evict a workspace joined after that request began.
export function cachedWorkspaceScopes(token: string, before = performance.timeOrigin): string[] {
  const scopes: string[] = []
  if (!active(token)) return scopes
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(draftSpoolPrefix)) {
        const scope = key.slice(draftSpoolPrefix.length).split('\0')[0]
        if (childOf(scope, token) && marker(workspacePrefix + scope, token).created < before && !scopes.includes(scope))
          scopes.push(scope)
        continue
      }
      if (!key?.startsWith(workspacePrefix)) continue
      const scope = key.slice(workspacePrefix.length)
      if (!childOf(scope, token)) continue
      const { created } = marker(key, token)
      if (created && created < before && !scopes.includes(scope)) scopes.push(scope)
    }
  } catch { /* storage can become unavailable */ }
  return scopes
}

function clearScopeDraftSpool(scope: string) {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return
    const prefix = draftSpoolPrefix + scope + '\0'
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) localStorage.removeItem(key)
    }
  } catch { /* localStorage is optional */ }
}

export function retireWorkspaceScope(scope: string, token: string, before = Infinity): boolean {
  if (!sameCacheLogin(token) || !childOf(scope, token)) return false
  const key = workspacePrefix + scope
  const { epoch, created } = marker(key, token)
  if (created >= before) return false
  clearScopeDraftSpool(scope)
  try {
    localStorage.removeItem(childViewKey(scope))
    localStorage.removeItem('bn-embed-pref:' + scope)
  } catch { /* optional view preferences */ }
  if (epoch && !created) return true
  try {
    // A tombstone is smaller than the live lease. If the browser refuses
    // even that write, removing the key still invalidates outstanding leases.
    localStorage.setItem(key, token + '|' + (epoch + 1))
  } catch {
    try { localStorage.removeItem(key) } catch { /* storage is blocked */ }
  }
  return true
}

export function stopLocalCache() {
  if (retired || !generation) return
  retired = true
  window.dispatchEvent(new Event('bl:cache-stop'))
}

function stopWorkspace(scope: string) {
  stopLocalCache()
  try {
    if (typeof sessionStorage === 'undefined' || typeof sessionStorage.key !== 'function') return
    sessionStorage.removeItem('bl-edit:' + scope)
    const playPrefix = 'play:' + childViewKey(scope) + ':'
    const [id, actor] = scope.slice((location.origin + '|/w/').length).split('|')
    if (id) sessionStorage.removeItem(chatTabKey(id))
    const filterPrefix = id && actor ? 'boundless:filters:1:' + JSON.stringify(['/w/' + id, actor]).slice(0, -1) + ',' : ''
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i)
      if (key && (key.startsWith(playPrefix) || (filterPrefix && key.startsWith(filterPrefix))))
        sessionStorage.removeItem(key)
    }
  } catch { /* optional, tab-local playback and journal state */ }
}

// Only a server-confirmed deletion retires this scope. A separate fence
// stops late IDB writes even before a suspended tab gets its storage event.
export async function clearWorkspaceCache(workspace: string, user: string) {
  const token = generation
  const scope = workspaceKey(workspace, user)
  if (fence !== workspacePrefix + scope || stamp(fence) !== lease ||
      !retireWorkspaceScope(scope, token)) return
  const tombstone = stamp(fence)
  if (marker(fence, token).created) return
  const current = () => !stopped && generation === token && stamp() === token && stamp(fence) === tombstone
  stopWorkspace(scope)
  const media = clearWorkspaceMedia(workspace, user, current)
  try {
    const db = await openDb()
    if (db && current()) {
      const tx = db.transaction(allStores, 'readwrite')
      const ready = done(tx)
      tx.objectStore('meta').delete(scope)
      const rows = IDBKeyRange.bound(scope + '\0', scope + '\0\uffff')
      for (const name of ['pages', 'dbs', 'drafts', 'imports']) tx.objectStore(name).delete(rows)
      await ready
    }
  } catch { /* the server deletion has already succeeded */ }
  await media
}

export async function startTeamCache(
  user: string, onChange: (deleted?: boolean) => void, login = workspaceLogin(''),
) {
  if (initial === null || !localDatabase()) {
    bindTabLogin(user)
    return
  }
  const current = stamp()
  if (current !== initial && !current?.startsWith(user + '|')) {
    stopped = true
    if (current !== null) clearTabSessionState()
    onChange()
    return
  }
  generation = current?.startsWith(user + '|') ? current : await rotate(user)
  bindTabLogin(user)
  if (!generation) return
  const scope = workspaceKey(login.id, user)
  const end = () => {
    stopWorkspace(scope)
    onChange(true)
  }
  const checkDeleted = () => {
    if (lease && !stopped && !retired && stamp() === generation && stamp(fence) !== lease) end()
  }
  if (login.id) {
    fence = workspacePrefix + scope
    const { epoch, created } = marker(fence, generation)
    if (initial === generation && epoch !== login.epoch) {
      end()
      return false
    }
    lease = generation + '|' + epoch + '|' + (created || Date.now())
    if (!created && stamp() === generation) {
      try { localStorage.setItem(fence, lease) } catch { lease = '' }
    }
    window.addEventListener('pageshow', checkDeleted)
  }
  const checkLogin = () => {
    if (stopped) return
    const live = stamp()
    if (live === generation) return
    stopped = true
    // sessionStorage belongs to this tab. A sign-out in a sibling cannot
    // clear it, and an offline tab cannot wait for the server to do so.
    if (live !== null) clearTabSessionState()
    window.dispatchEvent(new Event('bl:cache-stop'))
    onChange()
  }
  window.addEventListener('storage', (event) => {
    if (event.key === fence) return checkDeleted()
    if (event.key === sessionKey || event.key === null) checkLogin()
  })
  window.addEventListener('pageshow', checkLogin)
}
