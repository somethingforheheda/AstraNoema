import {
  ASSET_KINDS,
  PART_SIZE,
  type AssetCatalogEntry,
  type AssetFile,
  type AssetLease,
  type AssetRepository,
  type AssetSource,
  type AssetUsage,
  type Piece,
} from './asset-contract'
import { sameCacheAccess } from './cache-access'
import { localDatabase } from './indexed-db'

const database = 'boundless-media-v1'
const stores = ['scopes', 'files', 'parts']
type Scope = AssetLease & {
  // Physical key only. All authorization and lease comparisons use access.
  storageAccess?: number
  created?: number
  total: number
  clock: number
  writeRevision?: number
  removals?: { revision: number; floor: number; records: [string, number][] }
  sourceRevision?: number
  lastWrite?: number
  pressureUntil?: number
}
// Keep IDB v1 so a still-open older tab can sign out and clear all data.
// Its client only understands [scope, access, generation] as a physical
// prefix. Hide retained rows from that client (no top-level generation)
// and use an out-of-domain access ceiling so it cannot adopt a second key.
const legacyCeiling = Number.MAX_VALUE
type RetainedRow = { scope: string; access: number; format: 2; retained: Scope }
type ScopeRow = Scope | RetainedRow | { scope: IDBValidKey[] }

function storedScope(row: Scope): Scope | RetainedRow {
  if (row.storageAccess === undefined) return row
  return { scope: row.scope, access: legacyCeiling, format: 2, retained: row }
}

function readScope(row: ScopeRow | undefined, key?: string): Scope | undefined {
  if (!row || !('access' in row)) return
  if (key !== undefined && row.scope !== key) throw invalid()
  if (!('format' in row)) return row
  const live = row.retained
  if (row.format !== 2 || row.access !== legacyCeiling || !live?.generation || live.scope !== row.scope ||
      !Number.isSafeInteger(live.access) || live.storageAccess === undefined ||
      !Number.isSafeInteger(live.storageAccess) || live.storageAccess < 1 || live.storageAccess >= live.access)
    throw invalid()
  return live
}

type Entry = AssetFile & {
  scope: string
  stored: number
  window?: [slot: number, bytes: number][]
  touched: number
  written?: number
  pins: [string, string][]
  skippedByPage?: [string, string[]][]
}
type Run = { start: number; bytes: Uint8Array<ArrayBuffer> }
type Slot = Run[] | Blob
type StoredPiece =
  Extract<Piece, { hit: false }> | { hit: true; bytes: Run['bytes'] | Blob; writeRevision?: number }
type Tables = { scopes: IDBObjectStore; files: IDBObjectStore; parts: IDBObjectStore }
const partition = (row: Scope) => [row.scope, row.storageAccess ?? row.access, row.generation]
const fileKey = (row: Scope, file: AssetFile) => [...partition(row), file.id, file.etag]
// Every remaining component is a number or string, both ordered before array keys.
const prefix = (key: IDBValidKey[]) => IDBKeyRange.bound(key, [...key, []])
const quotaError = (error: unknown) =>
  !!error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError'
const invalid = () => new DOMException('Media cache is unavailable or retired', 'InvalidStateError')
const budgetExceeded = () => new Error('Media cache budget exceeded')
const totalMarker = (scope: AssetLease) => [scope.scope, scope.generation]
const active = (scope: Scope | undefined, lease: AssetLease): scope is Scope =>
  !!scope?.generation &&
  scope.generation === lease.generation &&
  scope.access === lease.access &&
  scope.scope === lease.scope
const applies = (scope: Scope, source?: AssetSource) =>
  !source ||
  (source.current() && Number.isSafeInteger(source.revision) && source.revision >= (scope.sourceRevision ?? 0))
const leaseOf = ({ scope, access, generation }: AssetLease): AssetLease => ({ scope, access, generation })
const descriptor = ({ id, etag, kind, size }: AssetFile): AssetFile => ({ id, etag, kind, size })
const validFile = (f: AssetFile) =>
  typeof f.id === 'string' &&
  !!f.id &&
  typeof f.etag === 'string' &&
  /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(f.etag) &&
  Number.isSafeInteger(f.size) &&
  f.size > 0 &&
  ASSET_KINDS.includes(f.kind)
const validRange = (f: AssetFile, start: number, end: number) =>
  validFile(f) &&
  Number.isSafeInteger(start) &&
  Number.isSafeInteger(end) &&
  start >= 0 &&
  start < end &&
  end <= f.size &&
  end - start <= PART_SIZE
const matches = (row: Entry | undefined, f: AssetFile): row is Entry =>
  !!row && row.id === f.id && row.etag === f.etag && row.size === f.size && row.kind === f.kind

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || invalid())
  })
}
function scan<T>(
  source: IDBObjectStore | IDBIndex,
  range: IDBValidKey | IDBKeyRange | null,
  visit: (row: T, cursor: IDBCursorWithValue) => void | false,
) {
  return new Promise<void>((resolve, reject) => {
    const request = source.openCursor(range)
    request.onerror = () => reject(request.error || invalid())
    request.onsuccess = () => {
      try {
        const cursor = request.result
        if (!cursor || visit(cursor.value, cursor) === false) resolve()
        else cursor.continue()
      } catch (error) {
        reject(error)
      }
    }
  })
}

// A bounded metadata batch avoids one browser callback per file. The last
// key remains a valid lower bound even if retention deletes its record.
async function entries(store: IDBObjectStore, scope: Scope, key: IDBValidKey[], visit: (row: Entry) => void) {
  const limit = 256
  let range = prefix(key)
  for (;;) {
    const batch: Entry[] = await result(store.getAll(range, limit))
    for (const row of batch) visit(row)
    if (batch.length < limit) return
    range = IDBKeyRange.bound(fileKey(scope, batch[limit - 1]), [...key, []], true)
  }
}

function connect(factory: IDBFactory, retire: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(database, 1)
    let abandoned = false
    const fail = () => {
      abandoned = true
      clearTimeout(timer)
      reject((request.readyState === 'done' && request.error) || invalid())
    }
    const timer = setTimeout(fail, 1600)
    request.onerror = request.onblocked = fail
    request.onupgradeneeded = () => {
      if (abandoned) return request.transaction?.abort()
      const db = request.result
      db.createObjectStore('scopes', { keyPath: 'scope' })
      const files = db.createObjectStore('files')
      files.createIndex('lru', ['scope', 'touched'])
      files.createIndex('pins', 'pins', { multiEntry: true })
      db.createObjectStore('parts')
    }
    request.onsuccess = () => {
      clearTimeout(timer)
      const db = request.result
      if (abandoned) return db.close()
      db.onversionchange = () => {
        db.close()
        retire()
      }
      db.onclose = retire
      resolve(db)
    }
  })
}

// Each aligned slot contains only its actual bytes. Maintain sorted disjoint
// runs and join touching intervals, even when a write bridges several holes.
function merge(runs: Run[], start: number, bytes: Uint8Array<ArrayBuffer>): number {
  // put() already took a private snapshot. Never retain a larger backing
  // buffer when an unaligned write is split between two slots.
  if (!runs.length && bytes.byteLength === bytes.buffer.byteLength) {
    runs.push({ start, bytes })
    return bytes.byteLength
  }
  const end = start + bytes.length
  let first = 0
  while (first < runs.length && runs[first].start + runs[first].bytes.length < start) first++
  let last = first,
    left = start,
    right = end,
    replaced = 0
  while (last < runs.length && runs[last].start <= end) {
    const run = runs[last++]
    left = Math.min(left, run.start)
    right = Math.max(right, run.start + run.bytes.length)
    replaced += run.bytes.length
  }
  const merged = new Uint8Array(right - left)
  for (let i = first; i < last; i++) merged.set(runs[i].bytes, runs[i].start - left)
  merged.set(bytes, start - left)
  runs.splice(first, last - first, { start: left, bytes: merged })
  return merged.length - replaced
}

// Only complete generic file slots are blobs. Keep sparse/legacy runs
// byte-addressable, and splice an overlap without awaiting Blob I/O in IDB.
function writeSlot(
  previous: Slot | undefined,
  file: AssetFile,
  slot: number,
  start: number,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const length = Math.min(PART_SIZE, file.size - slot)
  if (previous instanceof Blob) {
    if (previous.size !== length) throw invalid()
    const at = start - slot
    return { value: new Blob([previous.slice(0, at), bytes, previous.slice(at + bytes.length)]), added: 0 }
  }
  const runs = previous ?? []
  const added = merge(runs, start, bytes)
  if (file.kind === 'file' && runs.length === 1 && runs[0].start === slot && runs[0].bytes.length === length)
    return { value: new Blob([runs[0].bytes]), added }
  return { value: runs, added }
}

// Oversized files get a private, bounded set of recently written slots.
// Also bound the metadata for tiny probes separated by gigabytes of gaps.
const WINDOW_BYTES = 64 * 1024 * 1024
const WINDOW_SLOTS = WINDOW_BYTES / PART_SIZE + 2
const slotBytes = (value: Slot) =>
  value instanceof Blob ? value.size : value.reduce((n, run) => n + run.bytes.byteLength, 0)

async function openWindow(
  parts: IDBObjectStore,
  key: IDBValidKey[],
  scope: Scope,
  row: Entry,
  room: number,
  incoming: number,
) {
  const slots = new Map(row.window)
  let known = 0
  for (const bytes of slots.values()) known += bytes
  if (known === row.stored) return slots

  // Older writers (or a larger previous budget) have no slot accounting.
  // Leave them alone until space is tight. Then keep just the prefix slot
  // and start tracking, without scanning or loading the old payload.
  delete row.window
  if (row.stored + incoming <= room) {
    // Count only a bounded prefix of keys; a write may span two slots.
    const keys = await result(parts.getAllKeys(prefix(key), WINDOW_SLOTS - 1))
    if (keys.length < WINDOW_SLOTS - 1) return
  }
  const head: Slot | undefined = await result(parts.get([...key, 0]))
  parts.delete(IDBKeyRange.bound([...key, PART_SIZE], [...key, []]))
  const kept = head ? slotBytes(head) : 0
  scope.total -= row.stored - kept
  row.stored = kept
  return new Map<number, number>(kept ? [[0, kept]] : [])
}

function trimWindow(
  parts: IDBObjectStore,
  key: IDBValidKey[],
  scope: Scope,
  row: Entry,
  slots: Map<number, number>,
  room: number,
  start: number,
  end: number,
) {
  const discard = (slot: number, size: number) => {
    parts.delete([...key, slot])
    slots.delete(slot)
    scope.total -= size
    row.stored -= size
  }
  for (const [slot, size] of slots) {
    if (row.stored <= room && slots.size <= WINDOW_SLOTS) break
    if (!slot || (slot < end && slot + PART_SIZE > start)) continue
    discard(slot, size)
  }
  // Prefer the current bytes when even the media header cannot coexist.
  const head = slots.get(0)
  if (row.stored > room && start >= PART_SIZE && head) discard(0, head)
  if (row.stored > room) throw budgetExceeded()
  row.window = [...slots]
}

// Cursor order is byte order. Legacy chunks are converted one at a time.
// Neither a whole-file ArrayBuffer nor a second persistent copy is created.
async function compose(parts: IDBObjectStore, key: IDBValidKey[], size: number) {
  const chunks: Blob[] = []
  let offset = 0
  await scan<Slot>(parts, prefix(key), (value, cursor) => {
    if (!Array.isArray(cursor.key) || cursor.key.at(-1) !== offset || offset >= size) throw invalid()
    const length = Math.min(PART_SIZE, size - offset)
    if (Array.isArray(value)) {
      if (value.length !== 1 || value[0].start !== offset || value[0].bytes.byteLength !== length) throw invalid()
      value = new Blob([value[0].bytes])
    }
    if (!(value instanceof Blob) || value.size !== length) throw invalid()
    chunks.push(value)
    offset += length
  })
  return offset === size ? new Blob(chunks, { type: 'application/octet-stream' }) : null
}

async function piece(parts: IDBObjectStore, key: IDBValidKey[], start: number, end: number): Promise<StoredPiece> {
  let at = start
  let hit: Uint8Array<ArrayBuffer> | Blob | undefined
  // A bounded read touches at most two slots, even for a multi-gigabyte file.
  for (let slot = start - (start % PART_SIZE); slot < end; slot += PART_SIZE) {
    const runs: Slot = (await result(parts.get([...key, slot]))) || []
    if (runs instanceof Blob) {
      if (at < slot) return hit ? { hit: true, bytes: hit } : { hit: false, end: slot }
      const bytes = runs.slice(at - slot, end - slot)
      if (!bytes.size) return hit ? { hit: true, bytes: hit } : { hit: false, end }
      hit = hit ? new Blob([hit, bytes]) : bytes
      at += bytes.size
      continue
    }
    for (const run of runs) {
      const stop = Math.min(end, run.start + run.bytes.length)
      if (stop <= at) continue
      if (run.start > at) return hit ? { hit: true, bytes: hit } : { hit: false, end: Math.min(end, run.start) }
      // IndexedDB already cloned this value for this read. Reuse a whole
      // run only when no bytes outside the requested interval are exposed.
      if (
        !hit &&
        at === run.start &&
        end - at === run.bytes.byteLength &&
        run.bytes.byteLength === run.bytes.buffer.byteLength
      )
        return { hit: true, bytes: run.bytes }
      const bytes = run.bytes.slice(at - run.start, stop - run.start)
      if (hit instanceof Blob) hit = new Blob([hit, bytes])
      else if (hit) {
        const joined = new Uint8Array(hit.length + bytes.length)
        joined.set(hit)
        joined.set(bytes, hit.length)
        hit = joined
      } else hit = bytes
      at = stop
      if (at === end) return { hit: true, bytes: hit }
    }
  }
  return hit ? { hit: true, bytes: hit } : { hit: false, end }
}

function unpin(row: Entry, page: string) {
  row.pins = row.pins.filter(([, id]) => id !== page)
  if (row.skippedByPage) {
    row.skippedByPage = row.skippedByPage.filter(([id]) => id !== page)
    if (!row.skippedByPage.length) delete row.skippedByPage
  }
}

function retire(tables: Tables, scope: Scope) {
  const range = prefix([scope.scope])
  tables.files.delete(range)
  tables.parts.delete(range)
  tables.scopes.delete(scope.scope)
  tables.scopes.delete(totalMarker(scope))
}

function drop(parts: IDBObjectStore, scope: Scope, row: Entry, cursor: IDBCursorWithValue) {
  parts.delete(prefix(fileKey(scope, row)))
  cursor.delete()
  scope.total -= row.stored
}

async function evict({ files, parts }: Tables, scope: Scope, limit: number, keep?: AssetFile) {
  if (scope.total <= limit) return
  await scan<Entry>(files.index('lru'), prefix([scope.scope]), (row, cursor) => {
    if (row.pins.length || (keep && row.id === keep.id && row.etag === keep.etag)) return
    drop(parts, scope, row, cursor)
    if (scope.total <= limit) return false
  })
}

// Under a hard quota even a small counter update can fail. Losing this key
// means that a delete-only transaction reclaimed files since the last put.
// Only a successful payload commit can re-arm pressure eviction across tabs.
async function reconcileTotal({ scopes, files }: Tables, scope: Scope) {
  if ((!scope.lastWrite && !scope.total) || (await result(scopes.getKey(totalMarker(scope))))) return false
  scope.total = 0
  await entries(files, scope, partition(scope), (row) => {
    scope.total += row.stored
  })
  return true
}

// A stream can span a sync that removed a different attachment. Keep a
// bounded record of the last committed removals, in the same transaction as
// their bytes. Unknown history (including older workers) always fails closed.
const MAX_REMOVED_FILES = 64
function recordRemovals(scope: Scope, removed: ReadonlySet<string> | undefined) {
  const previous = scope.writeRevision ?? 0
  const revision = previous + 1
  scope.writeRevision = revision
  if (!removed || !removed.size || removed.size > MAX_REMOVED_FILES) {
    delete scope.removals
    return
  }
  const history = scope.removals?.revision === previous ? scope.removals : undefined
  const records = history?.records.filter(([id]) => !removed.has(id)) ?? []
  const count = Math.max(0, records.length + removed.size - MAX_REMOVED_FILES)
  const floor = records[count - 1]?.[1] ?? history?.floor ?? previous
  records.splice(0, count)
  for (const id of removed) records.push([id, revision])
  scope.removals = { revision, floor, records }
}

function mayCommit(scope: Scope, id: string, started: number) {
  const current = scope.writeRevision ?? 0
  if (started === current) return true
  const changes = scope.removals
  return (
    !!changes &&
    changes.revision === current &&
    started >= changes.floor &&
    started < current &&
    !changes.records.some(([file, revision]) => file === id && revision > started)
  )
}

export function createAssetRepository(): AssetRepository {
  let connection: Promise<IDBDatabase> | undefined
  let closed = false
  const pending = new Set<IDBTransaction>()

  // Every payload change and its accounting update or invalidation commit
  // with the owning scope check in one transaction.
  async function run<T>(write: boolean, work: (tables: Tables) => Promise<T>): Promise<T> {
    const factory = localDatabase()
    if (closed || !factory) throw invalid()
    if (!connection) {
      const retireConnection = () => {
        if (connection === opening) connection = undefined
      }
      const opening = connect(factory, retireConnection)
      opening.catch(retireConnection)
      connection = opening
    }
    const db = await connection
    if (closed) throw invalid()
    const tx = db.transaction(stores, write ? 'readwrite' : 'readonly')
    pending.add(tx)
    try {
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || invalid())
      })
      const tables = {
        scopes: tx.objectStore('scopes'),
        files: tx.objectStore('files'),
        parts: tx.objectStore('parts'),
      }
      const [value] = await Promise.all([work(tables), done])
      return value
    } catch (error) {
      try {
        tx.abort()
      } catch {
        /* already aborted */
      }
      throw error
    } finally {
      pending.delete(tx)
    }
  }

  // Capture the caller's token before queuing. Do not follow a mutable
  // foreground session into a newer generation while waiting behind another tab.
  function leased<T>(
    lease: AssetLease,
    write: boolean,
    stale: T,
    work: (tables: Tables, scope: Scope) => Promise<T>,
  ) {
    const expected = leaseOf(lease)
    return run(write, async (tables) => {
      const scope = readScope(await result(tables.scopes.get(expected.scope)), expected.scope)
      return active(scope, expected) ? work(tables, scope) : stale
    })
  }

  // A queued removal, logout or overwrite must win while resolving blobs.
  // Recheck read-only if quota prevents a best-effort recency update.
  function confirmRead(lease: AssetLease, file: AssetFile, written?: number, touchRevision?: number) {
    const check = (write: boolean) =>
      leased(lease, write, false, async ({ files, scopes }, scope) => {
        const key = fileKey(scope, file)
        const row: Entry | undefined = await result(files.get(key))
        if (!matches(row, file) || row.written !== written) return false
        if (write && touchRevision === (scope.writeRevision ?? 0) && row.touched < scope.clock) {
          row.touched = ++scope.clock
          files.put(row, key)
          scopes.put(storedScope(scope))
        }
        return true
      })
    return touchRevision === undefined ? check(false) : check(true).catch(() => check(false))
  }

  // The browser's privacy-rounded estimate may exceed its actual limit.
  // Use only complete LRU victims in this lease. Bound both work and loss,
  // preserving the target and the last committed file even after a reload.
  function releasePressure(
    lease: AssetLease,
    file: AssetFile,
    clock: number,
    revision: number,
    source?: AssetSource,
  ) {
    return leased(lease, true, false, async (tables, scope) => {
      if (
        !scope.lastWrite ||
        scope.clock !== clock ||
        !mayCommit(scope, file.id, revision) ||
        !applies(scope, source) ||
        (scope.pressureUntil ?? 0) > Date.now()
      )
        return false
      // Take the oldest whole files that fit, targeting half and never
      // crossing 60% of this partition, 16 MiB or 16 files.
      const cap = Math.min(16 * 1024 * 1024, Math.floor(scope.total * 0.6))
      if (cap < PART_SIZE || !(await result(tables.scopes.getKey(totalMarker(scope))))) return false
      let freed = 0,
        visited = 0
      const victims: Entry[] = []
      await scan<Entry>(tables.files.index('lru'), prefix([scope.scope]), (row) => {
        if (++visited > 128) return false
        if (row.pins.length || row.stored !== row.size || row.id === file.id || row.written === scope.lastWrite)
          return
        if (freed + row.stored > cap) return
        victims.push(row)
        freed += row.stored
        if (freed >= scope.total / 2 || victims.length === 16) return false
      })
      if (freed < PART_SIZE || !applies(scope, source)) return false
      for (const row of victims) {
        const key = fileKey(scope, row)
        tables.parts.delete(prefix(key))
        tables.files.delete(key)
      }
      tables.scopes.delete(totalMarker(scope))
      return true
    })
  }

  function forget(
    lease: AssetLease,
    id?: string,
    keep?: Set<string>,
    observed?: Set<string>,
    source?: AssetSource,
  ) {
    return leased<void>(lease, true, undefined, async (tables, scope) => {
      if (!applies(scope, source)) throw invalid()
      await reconcileTotal(tables, scope)
      const key = partition(scope)
      if (id !== undefined) key.push(id)
      const before = scope.total
      if (keep?.size === 0 && !observed) {
        tables.files.delete(prefix(key))
        tables.parts.delete(prefix(key))
        scope.total = 0
      } else {
        // Consecutive unreferenced versions share one deletion range. The
        // extra numeric slot in each part key sorts before the [] sentinel.
        let first: IDBValidKey[] | undefined, last: IDBValidKey[]
        const flush = () => {
          if (!first) return
          const range = IDBKeyRange.bound(first, [...last, []])
          tables.files.delete(range)
          tables.parts.delete(range)
          first = undefined
        }
        await entries(tables.files, scope, key, (row) => {
          if (keep?.has(row.id) || (observed && !observed.has(row.id))) return flush()
          last = fileKey(scope, row)
          first ??= last
          scope.total -= row.stored
        })
        flush()
      }
      if (!applies(scope, source)) throw invalid()
      // The first range of a removed file may still be in flight, with
      // nothing in the catalog. Invalidate only the affected writers.
      if (observed && keep) for (const key of keep) observed.delete(key)
      if (id === undefined && scope.total === before && !observed?.size) return
      recordRemovals(scope, id !== undefined ? new Set([id]) : observed)
      tables.scopes.put(storedScope(scope))
    })
  }
  return {
    activate(scope, access, current, registryAccessFloor) {
      return run(true, async (tables) => {
        if (!scope || !Number.isSafeInteger(access) || access < 0) throw invalid()
        const old = readScope(await result(tables.scopes.get(scope)), scope)
        // The one-element key only tracks the maximum server epoch. Keeping
        // it separate makes clearing a partition a delete-only operation,
        // even at hard quota. An older window cannot reactivate it.
        const floor: { access: number } | undefined = old ?? (await result(tables.scopes.get([scope])))
        if ((current && !current()) || (floor && floor.access > access)) throw invalid()
        if (old?.access === access && old.generation) return leaseOf(old)
        if (old?.generation && sameCacheAccess(old.access, access, registryAccessFloor)) {
          // Preserve a directory-only transition without copying file bodies.
          // Committing both rows together immediately fences all older tabs.
          old.storageAccess ??= old.access
          old.access = access
          tables.scopes.put({ scope: [scope], access })
          tables.scopes.put(storedScope(old))
          return leaseOf(old)
        }
        if (old?.generation) retire(tables, old)
        const generation = crypto.getRandomValues(new Uint32Array(4)).join('-')
        const lease = { scope, access, generation }
        tables.scopes.put({ scope: [scope], access })
        tables.scopes.put({ ...lease, created: Date.now(), clock: 0, total: 0 })
        return lease
      })
    },
    current(scope) {
      return run(false, async ({ scopes }) => {
        const saved = readScope(await result(scopes.get(scope)), scope)
        return saved?.generation ? leaseOf(saved) : null
      })
    },
    partitions() {
      return run(false, async ({ scopes }) => {
        const rows: ScopeRow[] = await result(scopes.getAll())
        return rows
          .map((row) => readScope(row))
          .filter((row): row is Scope => !!row?.generation)
          .map((row) => ({ lease: leaseOf(row), created: row.created ?? 0 }))
      })
    },
    clear(scope, current, expected) {
      return run(true, async (tables) => {
        if (current && !current()) return
        if (scope !== undefined) {
          const row = readScope(await result(tables.scopes.get(scope)), scope)
          if (expected && !active(row, expected)) throw invalid()
          if (row && (!current || current())) retire(tables, row)
        } else {
          tables.files.clear()
          tables.parts.clear()
          await scan<ScopeRow>(tables.scopes, null, (row, cursor) => {
            if (!Array.isArray(row.scope) || row.scope.length !== 1) cursor.delete()
          })
        }
      })
    },
    observe(lease, source) {
      return leased(lease, true, false, async ({ scopes }, scope) => {
        if (!applies(scope, source)) return false
        if (source.revision > (scope.sourceRevision ?? 0)) {
          scope.sourceRevision = source.revision
          scopes.put(storedScope(scope))
        }
        return true
      })
    },
    remove: (lease, id, source) => forget(lease, id, undefined, undefined, source),
    retain: (lease, ids, observed, source) =>
      forget(lease, undefined, new Set(ids), observed && new Set(observed), source),
    writeRevision(lease) {
      return leased<number | null>(lease, false, null, async (_, scope) => scope.writeRevision ?? 0)
    },
    completed(lease, id) {
      return leased(lease, false, false, async ({ files }, scope) => {
        let found = false
        await scan<Entry>(files, prefix([...partition(scope), id]), (row) => {
          if (row.kind === 'file' && validFile(row) && row.stored === row.size) {
            found = true
            return false
          }
        })
        return found
      }).catch(() => false)
    },
    async download(lease, file, updateLRU = true) {
      const expected = leaseOf(lease)
      file = descriptor(file)
      if (file.kind !== 'file' || !validFile(file)) return null
      let written: number | undefined
      let touchRevision: number | undefined
      try {
        const blob = await leased<Blob | null>(expected, false, null, async ({ files, parts }, scope) => {
          const key = fileKey(scope, file)
          const row: Entry | undefined = await result(files.get(key))
          if (!matches(row, file) || row.stored !== file.size) return null
          written = row.written
          if (updateLRU && row.touched < scope.clock) touchRevision = scope.writeRevision ?? 0
          return compose(parts, key, file.size)
        })
        return blob && (await confirmRead(expected, file, written, touchRevision)) ? blob : null
      } catch {
        return null
      }
    },
    async read(lease, file, start, end, updateLRU = true) {
      lease = leaseOf(lease)
      file = descriptor(file)
      end = Math.min(end, start + PART_SIZE)
      let touchRevision: number | undefined
      let written: number | undefined
      const found = await leased<StoredPiece>(
        lease,
        false,
        { hit: false, end },
        async ({ files, parts }, scope) => {
          if (!validRange(file, start, end)) return { hit: false, end }
          const key = fileKey(scope, file)
          const row: Entry | undefined = await result(files.get(key))
          written = row?.written
          const value: StoredPiece = matches(row, file) ? await piece(parts, key, start, end) : { hit: false, end }
          value.writeRevision = scope.writeRevision ?? 0
          if (updateLRU && value.hit && row && row.touched < scope.clock) touchRevision = value.writeRevision
          return value
        },
      )
      if (!found.hit) return found
      const bytes = found.bytes instanceof Blob ? new Uint8Array(await found.bytes.arrayBuffer()) : found.bytes
      if (
        (found.bytes instanceof Blob || touchRevision !== undefined) &&
        !(await confirmRead(lease, file, written, touchRevision))
      )
        return { hit: false, end }
      return { hit: true, bytes, writeRevision: found.writeRevision }
    },
    async put(lease, file, start, bytes, budget, writeRevision, source) {
      file = descriptor(file)
      const end = start + bytes.byteLength
      if (!validRange(file, start, end) || !Number.isSafeInteger(budget) || budget < bytes.byteLength) return false
      const oversized = file.size > budget
      const limit = Math.min(WINDOW_BYTES, Math.floor(budget / 8))
      if (oversized && bytes.byteLength > limit) return false
      // Copy just the caller's view before the first await, never its backing file.
      const data = new Uint8Array(bytes)
      const expected = leaseOf(lease)
      let clock: number | undefined
      const write = () =>
        leased(expected, true, false, async (tables, scope) => {
          if (!applies(scope, source)) return false
          if (writeRevision !== undefined && !mayCommit(scope, file.id, writeRevision)) return false
          const { scopes, files, parts } = tables
          const key = fileKey(scope, file)
          const [old, correcting] = await Promise.all([
            result<Entry | undefined>(files.get(key)),
            reconcileTotal(tables, scope),
          ])
          if (old && !matches(old, file)) return false
          // A removal between the failed attempt and the one retry must win.
          writeRevision ??= scope.writeRevision ?? 0
          const canReclaim = !oversized && !correcting && scope.total + data.length <= budget
          const { id, etag, size, kind } = file
          const row: Entry = old || { id, etag, size, kind, scope: scope.scope, stored: 0, pins: [], touched: 0 }
          const room = Math.min(limit, budget - (scope.total - row.stored))
          if (oversized && (row.pins.length || data.length > room)) return false
          const slots = oversized ? await openWindow(parts, key, scope, row, room, data.length) : undefined
          if (!oversized) delete row.window
          let reserved = 0
          for (let at = start; at < end;) {
            const slot = at - (at % PART_SIZE)
            const stop = Math.min(end, slot + PART_SIZE)
            const address = [...key, slot]
            const previous: Slot | undefined = await result(parts.get(address))
            const chunk = data.subarray(at - start, stop - start)
            let { value, added } = writeSlot(previous, file, slot, at, chunk)
            if (slots) {
              let size = slotBytes(value)
              // A seek can share a slot with older bytes. Keep the entire
              // incoming range even when its merged slots exceed the limit.
              if (reserved + size + (end - stop) > room) {
                value = writeSlot(undefined, file, slot, at, chunk).value
                added -= size - chunk.length
                size = chunk.length
              }
              reserved += size
              slots.delete(slot)
              slots.set(slot, size)
            }
            if (added > 0 && canReclaim) clock = scope.clock
            parts.put(value, address)
            row.stored += added
            scope.total += added
            at = stop
          }
          if (slots) trimWindow(parts, key, scope, row, slots, room, start, end)
          else if (!oversized) await evict(tables, scope, budget, file)
          if (!applies(scope, source)) throw invalid()
          if (scope.total > budget) throw budgetExceeded()
          if (!scope.lastWrite || correcting) scopes.put({ scope: totalMarker(scope) })
          if (correcting) scope.pressureUntil = Date.now() + 60_000
          row.touched = ++scope.clock
          row.written = row.touched
          scope.lastWrite = row.written
          files.put(row, key)
          scopes.put(storedScope(scope))
          return true
        })
      try {
        return await write()
      } catch (error) {
        if (clock === undefined || writeRevision === undefined || !quotaError(error)) return false
        if (!(await releasePressure(expected, file, clock, writeRevision, source).catch(() => false))) return false
        return write().catch(() => false)
      }
    },
    catalog(lease) {
      return leased<AssetCatalogEntry[]>(lease, false, [], async ({ files }, scope) => {
        const items: AssetCatalogEntry[] = []
        await entries(files, scope, partition(scope), (row) => {
          const pages = new Set<string>()
          for (const [key, page] of row.pins) if (key === scope.scope) pages.add(page)
          const entry: AssetCatalogEntry = { file: descriptor(row), stored: row.stored, pages: [...pages] }
          if (row.skippedByPage?.length) entry.skippedByPage = row.skippedByPage.filter(([page]) => pages.has(page))
          items.push(entry)
        })
        return items
      })
    },
    usage(lease) {
      const usage: AssetUsage = {
        total: 0,
        files: 0,
        pinned: 0,
        byKind: { image: 0, audio: 0, video: 0, file: 0 },
      }
      return leased(lease, false, usage, async ({ files }, scope) => {
        await entries(files, scope, partition(scope), (row) => {
          usage.total += row.stored
          usage.files++
          usage.byKind[row.kind] += row.stored
          if (row.pins.length) usage.pinned += row.stored
        })
        return usage
      })
    },
    async trim(lease, budget) {
      if (!Number.isSafeInteger(budget) || budget < 0) throw invalid()
      const expected = leaseOf(lease)
      const trim = (deletesOnly: boolean) =>
        leased(expected, true, 0, async (tables, scope) => {
          const before = scope.total
          await reconcileTotal(tables, scope)
          await evict(tables, scope, budget)
          if (before !== scope.total) {
            if (deletesOnly) tables.scopes.delete(totalMarker(scope))
            else tables.scopes.put(storedScope(scope))
          }
          return scope.total
        })
      try {
        return await trim(false)
      } catch (error) {
        if (!quotaError(error)) throw error
        // A counter write can roll back every eviction. Delete the marker
        // instead so the next successful write counts the surviving files.
        return trim(true)
      }
    },
    pin(lease, page, files, source, skippedIds = []) {
      // A page may display the same file in several blocks. Store one pin,
      // rejecting contradictory descriptors for an otherwise identical ID.
      const unique = new Map<string, AssetFile>()
      for (const file of files) {
        const seen = unique.get(file.id)
        if (seen && (seen.etag !== file.etag || seen.kind !== file.kind || seen.size !== file.size))
          return Promise.resolve(false)
        if (!seen) unique.set(file.id, descriptor(file))
      }
      const requested = [...unique.values()]
      const skipped = [...skippedIds]
      const members = new Set(unique.keys())
      if (skipped.length && !members.size) return Promise.resolve(false)
      for (const id of skipped) {
        if (typeof id !== 'string' || !id || members.has(id)) return Promise.resolve(false)
        members.add(id)
      }
      return leased(lease, true, false, async (tables, scope) => {
        if (!page || !applies(scope, source)) return false
        const entries: Entry[] = []
        for (const file of requested) {
          if (!validFile(file)) return false
          const row: Entry | undefined = await result(tables.files.get(fileKey(scope, file)))
          if (!matches(row, file) || row.stored !== file.size) return false
          entries.push(row)
        }
        await scan<Entry>(tables.files.index('pins'), [scope.scope, page], (row, cursor) => {
          unpin(row, page)
          cursor.update(row)
        })
        if (!applies(scope, source)) throw invalid()
        for (const row of entries) {
          // These are pre-update snapshots. Remove the old witness on each
          // retained row too, including when the first selected file changes.
          unpin(row, page)
          row.pins.push([scope.scope, page])
          if (row === entries[0] && skipped.length) (row.skippedByPage ??= []).push([page, skipped])
          tables.files.put(row, fileKey(scope, row))
        }
        return true
      })
    },
    close() {
      closed = true
      for (const tx of pending) {
        try {
          tx.abort()
        } catch {
          /* already complete */
        }
      }
      connection?.then(
        (db) => db.close(),
        () => {},
      )
      connection = undefined
    },
  }
}
