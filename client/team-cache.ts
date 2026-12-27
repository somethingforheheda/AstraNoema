// Only server-confirmed pages are cached. Every read still needs a successful
// sync and identity check before the document is handed to the editor.
import type { Data, Notebook, State, Version } from './net'
import { accessKeys as requiredMaps, isId, mergeAccess, type Access, type FullSnapshot, type Increment, type Identity } from './sync-contract'
import { lifetime, type PendingEdit, type Recovery } from './recovery'

const database = 'boundless-team-cache-v1'
const sessionKey = 'boundless-team-session'
const stores = ['meta', 'pages', 'dbs']
const allStores = [...stores, 'drafts']
const kinds = ['pages', 'dbs'] as const
const metaKeys = [...requiredMaps, 'outgoing', 'published', 'sidebar'] as const

type Stamp = { rev: number; access: number }
type Confirmed = Stamp & { doc: Notebook; versions: Version; info: State }
type Manifest = Stamp & {
  format: 2
  scopeKey: string
  generation: string
  checkpoint: string
  pageOrder: string[]
  dbIds: string[]
  versions: Version
  info: Data
}
type Row = { id: string; version: number; value: Data }
export type Cached = Stamp & { pages: Notebook['pages']; dbs: Notebook['dbs']; versions: Version; info: Data }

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
function active(token: string) {
  return !!token && !stopped && token === generation && stamp() === token
}

function openDb(): Promise<IDBDatabase | null> {
  if (connection) return connection
  connection = new Promise<IDBDatabase | null>((resolve) => {
    const req = indexedDB.open(database, 2)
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

function done(tx: IDBTransaction) {
  return new Promise<boolean>((resolve) => {
    tx.oncomplete = () => resolve(true)
    tx.onabort = () => resolve(false)
  })
}
function read<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function prefixRange(scope: string) {
  return IDBKeyRange.bound(scope + '\0', scope + '\0\uffff')
}
function removeScope(tx: IDBTransaction, scope: string) {
  for (const k of kinds) tx.objectStore(k).delete(prefixRange(scope))
  tx.objectStore('meta').delete(scope)
}

// An origin may contain several workspaces. Rotate the fence synchronously,
// even if IndexedDB is busy or currently unavailable. Older timers and
// read/write transactions check this fence before touching any records.
async function rotate(user = '') {
  const token = user + '|' + crypto.getRandomValues(new Uint32Array(4)).join('-')
  try {
    localStorage.setItem(sessionKey, token)
  } catch {
    generation = ''
  }
  try {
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

export async function clearTeamCache() {
  if (stopped) return
  stopped = true
  const previous = generation || initial
  generation = ''
  window.dispatchEvent(new Event('bl:cache-stop'))
  if (stamp() === previous) await rotate()
}

export async function startTeamCache(user: string, onChange: () => void) {
  if (initial === null || typeof indexedDB === 'undefined') return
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

function assertValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Incomplete team cache')
}

export function unpackRows(ids: string[], versions: Record<string, number>, rows: Row[], rev: number) {
  // IDB returns rows in key order. Reconstruct the exact server order and
  // reject even a same-length substitution or a stale body with a newer tag.
  assertValid(Array.isArray(ids) && ids.length === rows.length && Object.keys(versions).length === ids.length)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const result: Record<string, any> = Object.create(null)
  for (const id of ids) {
    const row = byId.get(id)
    assertValid(row && isId(id) && row.value?.id === id && !Object.hasOwn(result, id))
    assertValid(
      Number.isSafeInteger(row.version) &&
        row.version > 0 &&
        row.version <= rev &&
        versions[id] === row.version,
    )
    result[id] = row.value
  }
  return result
}

export class TeamCache {
  private readonly token = generation
  private readonly key: string
  // Advances only on successful commit. Missing, skipped or aborted writes
  // force a rebuild from confirmed state on the next successful write.
  private checkpoint = ''
  private timer = 0
  private rebuild = true
  constructor(
    base: string,
    private readonly user: string,
  ) {
    this.key = location.origin + '|' + (base || '/') + '|' + user
    window.addEventListener('bl:cache-stop', () => clearTimeout(this.timer), { once: true })
  }

  // Drop cached copies of workspaces that the account can no longer open.
  async prune(workspaces: State['workspaces']) {
    if (!workspaces?.length || !active(this.token)) return
    const valid = new Set(
      workspaces.map(({ id }) => location.origin + '|' + (id ? '/w/' + id : '/') + '|' + this.user),
    )
    if (!valid.has(this.key)) return
    try {
      const db = await openDb()
      if (!db || !active(this.token)) return
      const tx = db.transaction(allStores, 'readwrite')
      const [keys, edits] = await Promise.all([
        read(tx.objectStore('meta').getAllKeys()),
        read(tx.objectStore('drafts').getAllKeys()),
      ])
      if (!active(this.token)) return
      for (const key of keys) if (typeof key === 'string' && !valid.has(key)) removeScope(tx, key)
      for (const key of edits) if (typeof key === 'string' && !valid.has(key.split('\0')[0]))
        tx.objectStore('drafts').delete(key)
    } catch {
      /* A full sync still checks access before reading any scope. */
    }
  }

  // Each live tab keeps a separate journal entry. A tab ID is a random
  // document lifetime ID (duplicating tabs must not share a write key).
  private journal = ''
  private previous = ''
  private readonly lock = 'boundless-draft:'

  beginJournal(tab: string) {
    if (!active(this.token)) return
    this.journal = tab
    try {
      const marker = 'bl-edit:' + this.key
      this.previous = sessionStorage.getItem(marker) || ''
      sessionStorage.setItem(marker, tab)
    } catch { /* sessionStorage is optional */ }
    if (globalThis.navigator?.locks) {
      let release!: () => void
      const untilClosed = new Promise<void>((resolve) => { release = resolve })
      window.addEventListener('pagehide', release, { once: true })
      window.addEventListener('bl:cache-stop', release, { once: true })
      void navigator.locks.request(this.lock + tab, () => untilClosed).catch(() => {})
    }
  }

  valid() { return active(this.token) }

  async journalWrite(edit: PendingEdit | null, remove?: Recovery) {
    if (!this.journal || !active(this.token)) return false
    try {
      const db = await openDb()
      if (!db || !active(this.token)) return false
      const key = this.key + '\0' + (remove?.tab ?? this.journal)
      const tx = db.transaction('drafts', 'readwrite')
      const ready = done(tx)
      const table = tx.objectStore('drafts')
      if (edit) table.put({ ...edit, tab: this.journal, generation: this.token, key }, key)
      else if (remove) {
        const existing = await read(table.get(key))
        if (existing?.at === remove.at && existing?.generation === this.token && active(this.token)) table.delete(key)
      } else table.delete(key)
      return await ready
    } catch {
      return false
    }
  }

  async recoverable(access: number, rev: number): Promise<Recovery[]> {
    if (!this.journal || !active(this.token)) return []
    try {
      const db = await openDb()
      if (!db || !active(this.token)) return []
      const table = db.transaction('drafts', 'readonly').objectStore('drafts')
      const edits: Recovery[] = await read(table.getAll(prefixRange(this.key)))
      if (!edits.length || !active(this.token)) return []
      const leases = await globalThis.navigator?.locks?.query?.().catch(() => undefined)
      const holding = new Set(leases?.held?.map(l => l.name))
      const available = []
      for (const d of edits) {
        if (!active(this.token)) return []
        if (!d?.tab || d.tab === this.journal || d.key !== this.key + '\0' + d.tab ||
            d.generation !== this.token || d.rev > rev || d.access > access) continue
        if (d.access !== access || Date.now() - d.at > lifetime) {
          void this.journalWrite(null, d)
          continue
        }
        if (leases ? holding.has(this.lock + d.tab) : d.tab !== this.previous && Date.now() - d.at < 30000) continue
        available.push(d)
      }
      return available.sort((a, b) => b.at - a.at)
    } catch {
      return []
    }
  }

  async load(onStamp?: (stamp: Stamp) => void): Promise<Cached | null> {
    try {
      if (!active(this.token)) return null
      const db = await openDb()
      if (!db || !active(this.token)) return null
      const tx = db.transaction(stores, 'readonly')
      const range = prefixRange(this.key)
      const [meta, pages, dbs]: [Manifest | undefined, Row[], Row[]] = await Promise.all([
        read(tx.objectStore('meta').get(this.key)).then((header: Manifest | undefined) => {
          // Let the origin check the revision while IndexedDB is cloning page
          // bodies. A failed integrity check still requires a new full sync.
          if (header?.format === 2 && header.generation === this.token && header.scopeKey === this.key &&
              Number.isSafeInteger(header.rev) && header.rev > 0 && Number.isSafeInteger(header.access) &&
              active(this.token)) onStamp?.({rev: header.rev, access: header.access})
          return header
        }),
        read(tx.objectStore('pages').getAll(range)),
        read(tx.objectStore('dbs').getAll(range)),
      ])
      if (!meta || !active(this.token)) return null
      assertValid(
        meta.format === 2 && meta.scopeKey === this.key && meta.generation === this.token && meta.checkpoint,
      )
      assertValid(Number.isSafeInteger(meta.rev) && meta.rev > 0 && Number.isSafeInteger(meta.access))
      const result: Cached = {
        rev: meta.rev,
        access: meta.access,
        info: meta.info,
        versions: meta.versions,
        pages: unpackRows(meta.pageOrder, meta.versions.pages, pages, meta.rev),
        dbs: unpackRows(meta.dbIds, meta.versions.dbs, dbs, meta.rev),
      }
      for (const k of requiredMaps) assertValid(meta.info[k] && typeof meta.info[k] === 'object')
      for (const id of meta.pageOrder) assertValid(meta.info.roles[id] && Object.hasOwn(meta.info.owners, id))
      for (const id of meta.dbIds) assertValid(meta.info.dbRoles[id])
      this.checkpoint = meta.checkpoint
      this.rebuild = false
      return result
    } catch {
      return null
    }
  }

  schedule(state: () => Confirmed | null, full = false, urgent = false) {
    if (!active(this.token)) return
    this.rebuild ||= full
    clearTimeout(this.timer)
    if (urgent) void this.save(state)
    else this.timer = window.setTimeout(() => void this.save(state), full ? 120 : 140)
  }

  private async save(state: () => Confirmed | null) {
    let tx: IDBTransaction | undefined
    try {
      const db = await openDb()
      if (!db || !active(this.token)) return
      tx = db.transaction(stores, 'readwrite')
      const finished = done(tx)
      const metadata = tx.objectStore('meta')
      const previous: Manifest | undefined = await read(metadata.get(this.key))
      if (!active(this.token)) return
      // Sample the confirmed document, versions and access epoch together.
      // All puts below synchronously structured-clone their arguments.
      const next = state()
      if (!next || next.info.public || next.info.user.id !== this.user) return
      const { rev, access, doc, versions, info } = next
      const trusted = previous?.format === 2 && previous.generation === this.token
      // A server restore can legitimately invalidate the exact checkpoint
      // we read. A late tab may never replace a newer tab's checkpoint.
      const replacingOwn = this.rebuild && previous?.checkpoint === this.checkpoint && !!this.checkpoint
      if (trusted && !replacingOwn && (previous.rev > rev || previous.access > access)) return
      // If another tab already committed this revision, adopt its durable
      // checkpoint without rewriting thousands of unchanged records.
      if (
        trusted &&
        !this.rebuild &&
        previous.access === access &&
        previous.rev === rev &&
        (previous.info.sidebar?.version || 0) >= ((info as Data).sidebar?.version || 0)
      ) {
        this.checkpoint = previous.checkpoint
        return
      }
      const replace =
        this.rebuild || !trusted || previous.checkpoint !== this.checkpoint || previous.access !== access
      if (replace) removeScope(tx, this.key)
      const meta: Manifest = {
        format: 2,
        scopeKey: this.key,
        generation: this.token,
        checkpoint: crypto.randomUUID(),
        rev,
        access,
        versions,
        pageOrder: Object.keys(doc.pages),
        dbIds: Object.keys(doc.dbs),
        info: {},
      }
      for (const k of metaKeys) meta.info[k] = (info as Data)[k]
      if (
        trusted &&
        previous.access === access &&
        previous.info.sidebar?.version > (meta.info.sidebar?.version || 0)
      )
        meta.info.sidebar = previous.info.sidebar
      for (const k of kinds) {
        const ids = k === 'pages' ? meta.pageOrder : meta.dbIds
        const table = tx.objectStore(k)
        assertValid(ids.length === Object.keys(versions[k]).length)
        for (const id of ids) {
          const version = versions[k][id]
          const value = doc[k][id]
          assertValid(value?.id === id && Number.isSafeInteger(version) && version > 0 && version <= rev)
          if (replace || previous.versions[k][id] !== version)
            table.put({ id, version, value }, this.key + '\0' + id)
        }
        if (!replace) {
          for (const id of Object.keys(previous.versions[k]))
            if (!Object.hasOwn(versions[k], id)) table.delete(this.key + '\0' + id)
        }
      }
      metadata.put(meta, this.key)
      if (!(await finished)) throw new Error('Aborted team cache write')
      this.checkpoint = meta.checkpoint
      this.rebuild = false
    } catch {
      try {
        tx?.abort()
      } catch {
        /* already inactive */
      }
      this.checkpoint = ''
      this.rebuild = true
      // On quota failures remove the old scope as well. A revoked page
      // must not remain in storage just because its replacement failed.
      try {
        const db = await openDb()
        if (!db || !active(this.token)) return
        const drop = db.transaction(stores, 'readwrite')
        const old: Manifest | undefined = await read(drop.objectStore('meta').get(this.key))
        const current = state()
        if (old && current && old.rev <= current.rev && old.access <= current.access && active(this.token))
          removeScope(drop, this.key)
      } catch {
        /* The next load must still pass all server checks. */
      }
    }
  }
}

export function restoreSnapshot(cached: Cached, delta: Increment, me: Identity): FullSnapshot {
  assertValid(delta.full === false && delta.access === cached.access && delta.rev >= cached.rev)
  assertValid(!me.public && Number.isSafeInteger(delta.rev))
  const doc: Notebook = { ...delta.doc, pages: cached.pages, dbs: cached.dbs }
  // Only whitelisted access maps can be hydrated from IndexedDB. Never
  // replace the live identity, workspace or session with cached metadata.
  const fields: Data = {}
  for (const k of requiredMaps) fields[k] = { ...cached.info[k] }
  const result: FullSnapshot = {
    ...(fields as Access),
    outgoing: cached.info.outgoing,
    published: cached.info.published,
    ...me, rev: delta.rev, access: delta.access, doc, versions: cached.versions, full: true,
  }
  if (cached.info.sidebar) (result as Data).sidebar = cached.info.sidebar
  for (const k of kinds) {
    const incoming = Object.entries(delta.doc[k])
    assertValid(incoming.length === Object.keys(delta.versions[k]).length)
    for (const [id, value] of incoming) {
      const version = delta.versions[k][id]
      const role = (k === 'pages' ? delta.roles : delta.dbRoles)?.[id]
      assertValid(
        value?.id === id &&
          role &&
          Number.isSafeInteger(version) &&
          version > cached.rev &&
          version <= delta.rev,
      )
      doc[k][id] = value as any
      result.versions[k][id] = version
    }
  }
  mergeAccess(result, delta)
  return result
}
