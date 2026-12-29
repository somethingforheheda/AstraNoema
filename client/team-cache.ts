// Only server-confirmed pages are cached. Every read still needs a successful
// sync and identity check before the document is handed to the editor.
import type { Notebook, Page, State, Version } from './net'
import { canIndex, pagePositions, preparePositions } from './search-cache'
import { decodePositions, positionScope, searchFormat, type SearchSnapshot } from './search-positions'
import {
  active, allStores, cachedDb, cachedWorkspaceScopes, clearTeamCache, currentGeneration, done,
  draftSpoolPrefix, dropCachedDb, openDb, retireWorkspaceScope, startTeamCache, stores,
} from './cache-session'
import { sameCacheAccess } from './cache-access'
import { accessKeys as requiredMaps, isId, mergeAccess, type Access, type FullSnapshot, type Increment, type Identity } from './sync-contract'
import { lifetime, type PendingEdit, type Recovery } from './recovery'

export { clearTeamCache, startTeamCache }

const kinds = ['pages', 'dbs'] as const
type CacheInfo = Access & Pick<State,'sidebar'|'outgoing'|'published'>
function cacheFields(info: CacheInfo): CacheInfo {
  const {roles, areas, owners, dbRoles, rules, schemaLocked, readOnly, records, aiBlocked, pageLocks,
    outgoing, published, sidebar} = info
  return {roles, areas, owners, dbRoles, rules, schemaLocked, readOnly, records, aiBlocked, pageLocks: pageLocks ?? {},
    outgoing, published, sidebar}
}

type Stamp = { rev: number; access: number }
type Confirmed = Stamp & { doc: Notebook; versions: Version; info: State; deferred?: ReadonlySet<string> }
// Directory entries are never stored in the page store. Version 2 clients
// ignore this checkpoint and cold start instead of editing an empty body.
type DirectoryEntry = { id: string; version: number; header: Page }
type Manifest = Stamp & {
  format: 2 | 3
  directory?: DirectoryEntry[]
  scopeKey: string
  generation: string
  checkpoint: string
  pageOrder: string[]
  dbIds: string[]
  versions: Version
  info: CacheInfo
}
type Row<T> = { id: string; version: number; value: T; positions?: string }
export type Cached = Stamp & { deferredBodies?: string[]; pages: Notebook['pages']; dbs: Notebook['dbs']; versions: Version; info: CacheInfo }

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

function assertValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Incomplete team cache')
}

export function unpackRows<T extends {id:string}>(ids: string[], versions: Record<string, number>, rows: Row<T>[], rev: number,
  capture?: (byId: Map<string, Row<T>>) => void) {
  // IDB returns rows in key order. Reconstruct the exact server order and
  // reject even a same-length substitution or a stale body with a newer tag.
  assertValid(Array.isArray(ids) && ids.length === rows.length && Object.keys(versions).length === ids.length)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const result: Record<string, T> = Object.create(null)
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
  capture?.(byId)
  return result
}

function isHeader(page: Page) {
  return page && !page.db && !page.database && !page.template && !page.trash &&
    Array.isArray(page.blocks) && page.blocks.length === 0
}

// Check the disjoint union of stored pages and directory entries, including
// the clock of each. Losing a directory entry must invalidate the checkpoint.
export function unpackPages(meta: Pick<Manifest, 'format'|'directory'|'pageOrder'|'versions'|'rev'>, rows: Row<Page>[],
  capture?: (byId: Map<string, Row<Page>>) => void) {
  const directory = meta.directory
  assertValid(meta.format === 2 ? directory === undefined :
    meta.format === 3 && Array.isArray(directory) && directory.length > 0)
  const deferredBodies: string[] = []
  const combined = directory ? rows.slice() : rows
  for (const {id, version, header} of directory ?? []) {
    assertValid(isHeader(header) && header.id === id)
    deferredBodies.push(id)
    combined.push({id,version,value:header})
  }
  const pages = unpackRows(meta.pageOrder, meta.versions.pages, combined, meta.rev, byId => {
    for (const id of deferredBodies) byId.delete(id)
    capture?.(byId)
  })
  return directory ? {pages, deferredBodies} : {pages}
}

export class TeamCache {
  private readonly token = currentGeneration()
  private readonly key: string
  // Advances only on successful commit. Missing, skipped or aborted writes
  // force a rebuild from confirmed state on the next successful write.
  private checkpoint = ''
  private writeEpoch = 0
  private loaded?: { access: number; rows: Map<string, Row<Page>> }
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
  async prune(workspaces: State['workspaces'], current: () => boolean, before: number) {
    if (!workspaces?.length || !active(this.token) || !current()) return
    const valid = new Set(
      workspaces.map(({ id }) => location.origin + '|' + (id ? '/w/' + id : '/') + '|' + this.user),
    )
    if (!valid.has(this.key)) return
    // End old leases before waiting for a busy IDB transaction or starting
    // media cleanup. Other tabs can still be sleeping through storage events.
    const scopes = new Set(cachedWorkspaceScopes(this.token, before))
    for (const scope of scopes) if (!valid.has(scope)) retireWorkspaceScope(scope, this.token, before)
    try {
      const db = await openDb()
      if (!db || !active(this.token)) return
      const tx = db.transaction(allStores, 'readwrite')
      const [keys, edits, imports] = await Promise.all([
        read(tx.objectStore('meta').getAllKeys()),
        read(tx.objectStore('drafts').getAllKeys()),
        read(tx.objectStore('imports').getAllKeys()),
      ])
      if (!active(this.token) || !current()) return
      // Add dormant scopes known only to IDB. Recheck the
      // opening time below so a fresh membership can supersede this snapshot.
      for (const key of keys) if (typeof key === 'string') scopes.add(key)
      for (const group of [edits, imports]) for (const key of group)
        if (typeof key === 'string') scopes.add(key.split('\0')[0])
      for (const scope of scopes) {
        if (valid.has(scope) || !retireWorkspaceScope(scope, this.token, before)) continue
        removeScope(tx, scope)
        tx.objectStore('drafts').delete(prefixRange(scope))
        tx.objectStore('imports').delete(prefixRange(scope))
      }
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
    void openDb()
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

  async importScope() {
    const db = this.valid() && await openDb()
    if (!db || !this.valid()) return
    return { db, store: 'imports', scope: this.key + '\0' + this.token, active: () => this.valid() }
  }

  searchScope(revision: number, access: number): SearchSnapshot | undefined {
    if (!this.valid() || !Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(access)) return
    const loaded = this.loaded
    this.loaded = undefined
    const rows = loaded?.access === access ? loaded.rows : undefined
    const scope = positionScope(this.key, this.token, access)
    const pending = new Map<string, number>()
    return {
      name: JSON.stringify(['boundless-search-v3', searchFormat, this.key, this.token, access, revision]),
      read: (page, version) => {
        const row = rows?.get(page.id)
        if (row?.value !== page || row.version !== version) return
        const hint = decodePositions(scope, row.id, version, row.positions)
        if (hint === undefined && canIndex(row.value)) {
          if (!pending.size) this.repairPositions(access, scope, pending)
          pending.set(row.id, version)
        }
        return hint
      },
    }
  }

  // Earlier clients stored just the page. Repair absent or damaged filters
  // after authorization, in bounded background transactions. Re-read the
  // committed row, never the editor object (it can now contain a draft).
  private repairPositions(access: number, scope: number, pending: Map<string, number>) {
    const run = async () => {
      try {
        const db = await openDb()
        if (!db || !active(this.token)) return
        const tx = db.transaction(['meta','pages'], 'readwrite')
        const ready = done(tx)
        const meta: Manifest | undefined = await read(tx.objectStore('meta').get(this.key))
        if (!active(this.token) || meta?.scopeKey !== this.key || meta.access !== access ||
            meta.generation !== this.token || meta.checkpoint !== this.checkpoint) return
        const table = tx.objectStore('pages')
        const batch: Promise<void>[] = []
        for (const [id, version] of pending) {
          pending.delete(id)
          if (meta.versions.pages[id] !== version || !meta.info.roles[id]) continue
          const key = this.key + '\0' + id
          batch.push(read<Row<Page>>(table.get(key)).then(row => {
            if (row?.id !== id || row.value?.id !== id || row.version !== version || !active(this.token)) return
            const positions = pagePositions(scope, row.value, version)
            if (positions) table.put({...row, positions}, key)
          }))
          if (batch.length >= 96) break
        }
        await Promise.all(batch)
        if (await ready && pending.size) this.repairPositions(access, scope, pending)
      } catch { /* A failed optional write leaves the committed rows intact. */ }
    }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 800 })
    else window.setTimeout(run, 120)
  }

  private spoolKey(key: string) {
    return draftSpoolPrefix + key
  }

  private writeSpool(record: Recovery): string {
    if (!active(this.token)) return ''
    try {
      if (typeof localStorage === 'undefined') return ''
      const text = JSON.stringify(record)
      if (text.length > 262_144) return ''
      const sk = this.spoolKey(record.key)
      localStorage.setItem(sk, text)
      if (!active(this.token)) {
        localStorage.removeItem(sk)
        return ''
      }
      return text
    } catch {
      return ''
    }
  }

  private readSpoolKey(key: string): Recovery | null {
    try {
      if (typeof localStorage === 'undefined') return null
      const raw = localStorage.getItem(this.spoolKey(key))
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Recovery
      localStorage.removeItem(this.spoolKey(key))
      return null
    } catch {
      try { localStorage.removeItem(this.spoolKey(key)) } catch { /* ignore */ }
      return null
    }
  }

  private removeSpool(key: string, expected?: Recovery): boolean {
    try {
      if (typeof localStorage === 'undefined') return false
      const sk = this.spoolKey(key)
      if (!expected) {
        const had = localStorage.getItem(sk) !== null
        if (had) localStorage.removeItem(sk)
        return had
      }
      const existing = this.readSpoolKey(key)
      if (!existing) return false
      if (existing.generation !== this.token || (Number(existing.at) || 0) <= expected.at) {
        localStorage.removeItem(sk)
        return true
      }
      return false
    } catch {
      return false
    }
  }

  private readScopeSpool(): Recovery[] {
    const out: Recovery[] = []
    if (!active(this.token)) return out
    try {
      if (typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return out
      const prefix = draftSpoolPrefix + this.key + '\0'
      const matched: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(prefix)) matched.push(key.slice(draftSpoolPrefix.length))
      }
      for (const key of matched) {
        const entry = this.readSpoolKey(key)
        if (entry) out.push(entry)
      }
    } catch { /* localStorage is optional */ }
    return out
  }

  async hasDraft(edit: Recovery) {
    try {
      if (!active(this.token)) return false
      const key = this.key + '\0' + edit.tab
      const spooled = this.readSpoolKey(key)
      if (spooled?.generation === this.token && spooled.at === edit.at) return true
      const db = await openDb()
      if (!db || !active(this.token)) return false
      const current = await read(db.transaction('drafts', 'readonly').objectStore('drafts').get(key))
      return active(this.token) && current?.generation === this.token && current.at === edit.at
    } catch {
      return false
    }
  }

  async journalWrite(edit: PendingEdit | null, remove?: Recovery, urgent = false) {
    if (!this.journal || !active(this.token)) return false
    const key = this.key + '\0' + (remove?.tab ?? this.journal)
    let mirror = ''
    let removedSpool = false
    if (edit) {
      const record: Recovery = { ...edit, tab: this.journal, generation: this.token, key }
      // IndexedDB commits asynchronously and Chromium can abort uncommitted
      // transactions during reload/close. Mirror urgent unload drafts into the
      // generation-fenced spool until the corresponding transaction commits.
      if (urgent) mirror = this.writeSpool(record)
    } else {
      removedSpool = this.removeSpool(key, remove)
    }
    try {
      // Start the IndexedDB transaction synchronously when a handle is already
      // open so beforeunload/pagehide drafts queue before the document tears down.
      let db = cachedDb()
      let tx: IDBTransaction | undefined
      if (db) {
        try {
          tx = db.transaction('drafts', 'readwrite')
        } catch {
          dropCachedDb(db)
          db = null
        }
      }
      if (!tx) {
        db = await openDb()
        if (!db || !active(this.token)) return !!mirror || removedSpool
        tx = db.transaction('drafts', 'readwrite')
      }
      const ready = done(tx)
      const table = tx.objectStore('drafts')
      if (edit) {
        // Queue the structured clone immediately, including on pagehide.
        // If this write queued behind a purge, roll it back before commit.
        const write = table.put({ ...edit, tab: this.journal, generation: this.token, key }, key)
        write.onsuccess = () => {
          if (!active(this.token)) tx.abort()
        }
      } else if (remove) {
        const existing = await read(table.get(key))
        if (existing?.generation === this.token && (Number(existing.at) || 0) <= remove.at && active(this.token))
          table.delete(key)
      } else table.delete(key)
      const saved = await ready
      if (saved && mirror && active(this.token)) {
        // A second unload signal may already have written a newer snapshot,
        // even within the same millisecond. Only retire this exact copy.
        try {
          const sk = this.spoolKey(key)
          if (localStorage.getItem(sk) === mirror) localStorage.removeItem(sk)
        } catch { /* a later server acknowledgment can still retire it */ }
      }
      return saved || !!mirror || removedSpool
    } catch {
      return !!mirror || removedSpool
    }
  }

  async recoverable(access: number, rev: number, registryAccessFloor?: number): Promise<Recovery[]> {
    if (!this.journal || !active(this.token)) return []
    try {
      const spooled = this.readScopeSpool()
      const db = await openDb()
      if (!active(this.token)) return []
      let idbEdits: Recovery[] = []
      if (db) {
        const table = db.transaction('drafts', 'readonly').objectStore('drafts')
        idbEdits = await read(table.getAll(prefixRange(this.key)))
      }
      if (!active(this.token)) return []
      const merged = new Map<string, Recovery>()
      for (const d of [...idbEdits, ...spooled]) {
        if (!d?.key || typeof d.key !== 'string') continue
        const prev = merged.get(d.key)
        if (!prev || (Number(d.at) || 0) >= (Number(prev.at) || 0)) merged.set(d.key, d)
      }
      const edits = [...merged.values()]
      if (!edits.length) return []
      const leases = await globalThis.navigator?.locks?.query?.().catch(() => undefined)
      const holding = new Set(leases?.held?.map(l => l.name))
      const available = []
      for (const d of edits) {
        if (!active(this.token)) return []
        if (!d?.tab || d.tab === this.journal || d.key !== this.key + '\0' + d.tab ||
            d.generation !== this.token || d.rev > rev || d.access > access) continue
        if (!sameCacheAccess(d.access, access, registryAccessFloor) || Date.now() - d.at > lifetime) {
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

  async load(onStamp?: (stamp: Stamp & { sidebarVersion: number }) => void, allowDirectory = false): Promise<Cached | null> {
    try {
      if (!active(this.token)) return null
      const db = await openDb()
      if (!db || !active(this.token)) return null
      const tx = db.transaction(stores, 'readonly')
      const range = prefixRange(this.key)
      const [meta, pages, dbs]: [Manifest | undefined, Row<Notebook['pages'][string]>[], Row<Notebook['dbs'][string]>[]] = await Promise.all([
        read(tx.objectStore('meta').get(this.key)).then((header: Manifest | undefined) => {
          // Let the origin check the revision while IndexedDB is cloning page
          // bodies. A failed integrity check still requires a new full sync.
          if ((header?.format === 2 || allowDirectory && header?.format === 3) && header.generation === this.token && header.scopeKey === this.key &&
              Number.isSafeInteger(header.rev) && header.rev > 0 && Number.isSafeInteger(header.access) &&
              active(this.token)) {
            const version = header.info?.sidebar?.version ?? 0
            if (Number.isSafeInteger(version) && version >= 0)
              onStamp?.({ rev: header.rev, access: header.access, sidebarVersion: version })
          }
          return header
        }),
        read(tx.objectStore('pages').getAll(range)),
        read(tx.objectStore('dbs').getAll(range)),
      ])
      if (!meta || !active(this.token)) return null
      assertValid(
        (meta.format === 2 || allowDirectory && meta.format === 3) && meta.scopeKey === this.key && meta.generation === this.token && meta.checkpoint,
      )
      assertValid(Number.isSafeInteger(meta.rev) && meta.rev > 0 && Number.isSafeInteger(meta.access))
      const result: Cached = {
        rev: meta.rev,
        access: meta.access,
        info: meta.info,
        versions: meta.versions,
        ...unpackPages(meta, pages, rows => {
          if (meta.pageOrder.length >= 350) this.loaded = { access: meta.access, rows }
        }),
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
    this.writeEpoch++
    this.rebuild ||= full
    clearTimeout(this.timer)
    if (urgent) void this.save(state)
    else this.timer = window.setTimeout(() => void this.save(state), full ? 120 : 140)
  }

  private async save(state: () => Confirmed | null, withPositions = true): Promise<void> {
    let tx: IDBTransaction | undefined
    let wrotePositions = false
    try {
      const epoch = this.writeEpoch
      const first = withPositions && this.rebuild && !this.checkpoint && active(this.token) ? state() : null
      const prepared = first && !first.info.public && first.info.user.id === this.user
        ? await preparePositions(positionScope(this.key, this.token, first.access), first.doc, first.versions,
            first.info.roles, () => epoch === this.writeEpoch && active(this.token)).catch(() => undefined)
        : undefined
      if (epoch !== this.writeEpoch) return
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
      const trusted = (previous?.format === 2 || previous?.format === 3) &&
        previous.scopeKey === this.key && previous.generation === this.token
      // A server restore can legitimately invalidate the exact checkpoint
      // we read. A late tab may never replace a newer tab's checkpoint.
      const replacingOwn = this.rebuild && previous?.checkpoint === this.checkpoint && !!this.checkpoint
      if (trusted && !replacingOwn && (previous.rev > rev || previous.access > access)) return
      // Two tabs can have different complete pages at the same revision.
      // Keep the union only within the same generation, access and page clocks.
      const reuse = trusted && !this.rebuild && previous.access === access
      const missing = new Set(reuse ? previous.directory?.map(row => row.id) : undefined)
      const gained = reuse && previous.directory?.some(row => !next.deferred?.has(row.id))
      if (
        trusted &&
        reuse && !gained &&
        previous.rev === rev &&
        (previous.info.sidebar?.version || 0) >= (info.sidebar?.version || 0)
      ) {
        this.checkpoint = previous.checkpoint
        return
      }
      const replace = !reuse || previous.checkpoint !== this.checkpoint && previous.rev !== rev
      if (replace) removeScope(tx, this.key)
      const directory: DirectoryEntry[] = []
      for (const id of next.deferred ?? []) {
        const header = doc.pages[id], version = versions.pages[id]
        assertValid(header?.id === id && isHeader(header))
        // Never replace a confirmed, equally current page from another tab
        // with a header. Incremental writes below leave its row untouched.
        if (!replace && !missing.has(id) && previous.versions.pages[id] === version) continue
        directory.push({id,version,header})
      }
      const meta: Manifest = {
        format: directory.length ? 3 : 2,
        ...(directory.length ? { directory } : {}),
        scopeKey: this.key,
        generation: this.token,
        checkpoint: crypto.randomUUID(),
        rev,
        access,
        versions,
        pageOrder: Object.keys(doc.pages),
        dbIds: Object.keys(doc.dbs),
        info: cacheFields(info),
      }
      if (
        trusted &&
        previous.access === access &&
        (previous.info.sidebar?.version || 0) > (meta.info.sidebar?.version || 0)
      )
        meta.info.sidebar = previous.info.sidebar
      const scope = positionScope(this.key, this.token, access)
      let inlineBudget = 128
      for (const k of kinds) {
        const ids = k === 'pages' ? meta.pageOrder : meta.dbIds
        const table = tx.objectStore(k)
        assertValid(ids.length === Object.keys(versions[k]).length)
        for (const id of ids) {
          const version = versions[k][id]
          const value = doc[k][id]
          assertValid(value?.id === id && Number.isSafeInteger(version) && version > 0 && version <= rev)
          if (k === 'pages' && next.deferred?.has(id)) {
            if (!replace && previous.versions.pages[id] !== version && !missing.has(id))
              table.delete(this.key + '\0' + id)
            continue
          }
          if (replace || previous.versions[k][id] !== version || k === 'pages' && missing.has(id)) {
            let positions: string | undefined
            if (withPositions && k === 'pages' && ids.length >= 350 && info.roles[id]) {
              if (prepared && first?.access === access && first.rev === rev)
                positions = prepared.get(id)
              else if (!replace && inlineBudget-- > 0)
                positions = pagePositions(scope, doc.pages[id], version, doc)
            }
            if (positions) wrotePositions = true
            table.put(positions ? { id, version, value, positions } : { id, version, value }, this.key + '\0' + id)
          }
        }
        if (!replace) {
          for (const id of Object.keys(previous.versions[k]))
            if (!Object.hasOwn(versions[k], id)) table.delete(this.key + '\0' + id)
        }
      }
      metadata.put(meta, this.key)
      if (!(await finished)) throw tx.error ?? new Error('Aborted team cache write')
      this.checkpoint = meta.checkpoint
      this.rebuild = false
    } catch (error) {
      try {
        tx?.abort()
      } catch {
        /* already inactive */
      }
      // A low storage budget must discard the optional index before any of
      // the existing cache recovery paths run.
      if (wrotePositions && (error as {name?: string})?.name === 'QuotaExceededError' && active(this.token))
        return this.save(state, false)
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
  const fields = cacheFields(cached.info)
  if (Object.hasOwn(delta, 'sidebar')) fields.sidebar = delta.sidebar ?? undefined
  const result: FullSnapshot = {
    ...fields, ...me,
    // Use the live response only. Neither local metadata nor /me can attest
    // which past access epochs are still eligible for draft recovery.
    registryAccessFloor: delta.registryAccessFloor,
    rev: delta.rev, access: delta.access, doc, versions: cached.versions, full: true,
  }
  // Sparse updates change lookup tables. Check the entire incoming batch
  // before publishing its first page or advancing the cached revisions.
  for (const k of requiredMaps) Object.assign(result, { [k]: { ...fields[k] } })
  for (const k of kinds) {
    const incoming = Object.entries(delta.doc[k])
    assertValid(incoming.length === Object.keys(delta.versions[k]).length)
    for (const [id, value] of incoming) {
      const version = delta.versions[k][id]
      const role = (k === 'pages' ? delta.roles : delta.dbRoles)?.[id]
      assertValid(
        isId(id) && value?.id === id &&
          role &&
          Number.isSafeInteger(version) &&
          version > cached.rev &&
          version <= delta.rev,
      )
    }
  }
  for (const k of kinds) {
    Object.assign(doc[k], delta.doc[k])
    Object.assign(result.versions[k], delta.versions[k])
  }
  const deferred = cached.deferredBodies?.filter(id => !Object.hasOwn(delta.doc.pages, id))
  if (deferred?.length) result.deferredBodies = deferred
  mergeAccess(result, delta)
  return result
}
