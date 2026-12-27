// Boot-time IndexedDB cache session fence and connection lifecycle.
// Kept separate from TeamCache / sync-contract / recovery so the pre-auth
// bootstrap chunk only loads session fencing and cache clearing.
import { clearMediaOnSignOut } from './asset-bridge'
import { localDatabase } from './indexed-db'
const database = 'boundless-team-cache-v1'
const sessionKey = 'boundless-team-session'
export const stores = ['meta', 'pages', 'dbs']
export const allStores = [...stores, 'drafts']

let connection: Promise<IDBDatabase | null> | undefined
let generation = ''
let stopped = false

function stamp(): string | null {
  try {
    return localStorage.getItem(sessionKey) || ''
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

export function active(token: string): boolean {
  return !!token && !stopped && token === generation && stamp() === token
}

export function openDb(): Promise<IDBDatabase | null> {
  const factory = localDatabase()
  if (!factory) return Promise.resolve(null)
  if (connection) return connection
  connection = new Promise<IDBDatabase | null>((resolve) => {
    const req = factory.open(database, 2)
    req.onupgradeneeded = () => {
      for (const name of allStores)
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
    }
    let abandoned = false
    const abandon = () => {
      abandoned = true
      clearTimeout(timeout)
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
      db.onversionchange = () => {
        db.close()
        connection = undefined
      }
      db.onclose = () => {
        connection = undefined
      }
      resolve(db)
    }
  }).catch(() => null)
  return connection
}

export function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    tx.oncomplete = () => resolve(true)
    tx.onabort = () => resolve(false)
  })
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

export async function clearTeamCache(): Promise<void> {
  if (stopped) return
  stopped = true
  const previous = generation || initial
  generation = ''
  window.dispatchEvent(new Event('bl:cache-stop'))
  if (stamp() === previous) await rotate()
}

export async function startTeamCache(user: string, onChange: () => void): Promise<void> {
  if (initial === null || !localDatabase()) return
  const current = stamp()
  if (current !== initial && !current?.startsWith(user + '|')) {
    stopped = true
    onChange()
    return
  }
  generation = current?.startsWith(user + '|') ? current : await rotate(user)
  if (!generation) return
  window.addEventListener('storage', (event) => {
    if (event.key !== sessionKey && event.key !== null) return
    if (stopped || active(generation)) return
    stopped = true
    window.dispatchEvent(new Event('bl:cache-stop'))
    onChange()
  })
}
