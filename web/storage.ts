import type {
  Block,
  CommitResult,
  Database,
  DraftEntry,
  DraftPayload,
  MediaRef,
  MergeResult,
  NotebookDoc,
  NotebookHead,
  Page,
  StorageDirtyHint,
  StoreConfig,
  UploadReceipt,
  VersionEntry,
  WorkspaceDelta,
} from './types.js'
import type { BackupPlan, StoreConfigLike } from './backup.js'
import { uid, clone, same, safeURL, has, validateDoc, productName } from './model.js'
import { levelOf, MAX_LEVELS, removeLevel } from './page-layout.js'
import { readInkEnvelope, isRecord, isBlob, isSafeIdentifier, FORBIDDEN_KEYS, TransferError } from './backup.js'

export function validateInkEnvelope(
  file: unknown,
  config: StoreConfigLike = {},
  signal?: AbortSignal | null,
  localize?: (zh: string, en: string) => string,
): Promise<BackupPlan & { mediaCount: number }> {
  return readInkEnvelope(value => checkBackupDoc(value, localize), file, config, signal, localize)
}

interface ApiOptions extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>
}

interface UploadPart {
  key: string
  start: number
  total: number
}

// A complete diff can include changes missing from the caller's edit journal.
type StorageCommit = CommitResult & { recoveredBase?: NotebookDoc }

interface HeadMeta extends VersionEntry {
  sharded: boolean
  schema: number
  name: string
  home: string | null
  favorites: string[]
  pageOrder: string[]
  dbIds: string[]
}

interface UndoMetaSnapshot {
  name: string
  home: string | null
  favorites: string[]
  pageOrder?: string[]
  dbIds?: string[]
}

type StoredHeadMeta = Pick<HeadMeta, 'sharded' | 'rev'> & Partial<HeadMeta>

interface BackupMediaEntry {
  key: string
  size: number
  name?: string
  mime?: string
}

interface IdRecord {
  id: string
  [key: string]: unknown
}

const ASSET_ID_RE = /^[a-z0-9]{10,80}$/i
const prefix = (): string => globalThis.boundlessPath || ''
const headers: Record<string, string> = { 'X-Boundless': '1' }
const databaseName = 'inkstone-workspace-v1'
const notifyLoginRequired = (): void => {
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('ink:login-required'))
}
const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || Error('无法保存'))
    tx.onerror = () => reject(tx.error || Error('无法保存'))
  })
function localDatabase(): Promise<IDBDatabase> {
  if (!globalThis.indexedDB) throw Error('请允许浏览器存储网站数据')
  const req = indexedDB.open(databaseName, 2)
  req.onupgradeneeded = () => {
    const db = req.result
    for (const name of ['workspace', 'versions', 'assets', 'drafts', 'pages', 'dbs']) {
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
    }
  }
  return request(req)
}
async function api(path: string, options: ApiOptions = {}): Promise<unknown> {
  const res = await fetch(prefix() + '/api/' + path, {
    cache: 'no-store',
    ...options,
    headers: {
      ...headers,
      ...(globalThis.boundlessActor ? { 'X-Actor': globalThis.boundlessActor } : {}),
      ...options.headers,
    },
  })
  if (res.status === 401) {
    notifyLoginRequired()
    throw Error('登录已过期，请重新登录')
  }
  if (res.status === 409) {
    try {
      const body: unknown = await res.json()
      if (isRecord(body)) return { ...body, conflict: true }
    } catch {}
    return { conflict: true }
  }
  if (res.status === 413) throw Error('文件或工作区超过大小限制')
  if (res.status === 507) throw Error('服务器磁盘剩余空间不足，无法完成上传。 (507)')
  if (!res.ok) throw Error('读取或保存失败 (' + res.status + ')')
  try {
    return await res.json()
  } catch {
    throw Error('服务器返回了非 JSON 响应')
  }
}
function checkUpload(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new DOMException('上传已取消', 'AbortError')
}
async function putLocal(
  db: IDBDatabase,
  store: string,
  key: IDBValidKey,
  value: unknown,
  signal?: AbortSignal,
): Promise<void> {
  checkUpload(signal)
  const tx = db.transaction(store, 'readwrite')
  const end = finished(tx)
  const abort = () => {
    try {
      tx.abort()
    } catch {}
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (value == null) tx.objectStore(store).delete(key)
    else tx.objectStore(store).put(value, key)
    await end
  } finally {
    signal?.removeEventListener('abort', abort)
    checkUpload(signal)
  }
}
function postBlob(
  file: Blob,
  progress?: (ratio: number) => void,
  signal?: AbortSignal,
  part: UploadPart | null = null,
): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(part ? 'PUT' : 'POST', prefix() + (part ? '/api/uploads/' + part.key : '/api/assets'))
    if (part) {
      xhr.setRequestHeader('Content-Range', 'bytes ' + part.start + '-' + (part.start + file.size - 1) + '/' + part.total)
    }
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    xhr.setRequestHeader('X-Boundless', '1')
    if (globalThis.boundlessActor) xhr.setRequestHeader('X-Actor', globalThis.boundlessActor)
    xhr.responseType = 'json'
    xhr.upload.onprogress = (event) => progress?.(event.loaded / (event.total || file.size || 1))
    xhr.onerror = () => reject(Error(part ? '网络中断，重新选择同一文件可以续传' : '网络中断，请重新上传'))
    xhr.onabort = () => reject(new DOMException('上传已取消', 'AbortError'))
    xhr.onload = () => {
      const resp: unknown = xhr.response
      if ([200, 201].includes(xhr.status)) {
        if (isRecord(resp)) return resolve(resp)
        return reject(Error('服务器返回了非 JSON 响应'))
      }
      const msg = isRecord(resp) && typeof resp.message === 'string' && resp.message.trim() ? resp.message.trim() : ''
      if (xhr.status === 401) {
        notifyLoginRequired()
        return reject(Error(msg || '登录已过期，请重新登录 (401)'))
      }
      if (xhr.status === 413) return reject(Error(msg || '文件或工作区超过大小限制 (413)'))
      if (xhr.status === 507) return reject(Error(msg || '服务器磁盘剩余空间不足，无法完成上传。'))
      reject(Error(msg || '上传失败 (' + xhr.status + ')'))
    }
    const cancel = () => xhr.abort()
    xhr.onloadend = () => signal?.removeEventListener('abort', cancel)
    if (signal?.aborted) return reject(new DOMException('上传已取消', 'AbortError'))
    signal?.addEventListener('abort', cancel, { once: true })
    xhr.send(file)
  })
}
// Only an explicit cancel discards a resumable part. Network failures, view
// teardown and login changes must leave the server-side offset available.
const pendingUploads = new WeakMap<AbortSignal, { actor: string; base: string; key: string }>()
export function cancelUpload(controller: AbortController): void {
  const { signal } = controller
  if (signal.aborted) return
  const pending = pendingUploads.get(signal)
  pendingUploads.delete(signal)
  controller.abort()
  if (!pending || pending.actor !== globalThis.boundlessActor || pending.base !== prefix()) return
  void fetch(pending.base + '/api/uploads/' + pending.key, {
    method: 'DELETE', cache: 'no-store', headers: { ...headers, 'X-Actor': pending.actor },
  }).catch(() => {}) // An offline cancellation falls back to normal expiry.
}

async function upload(
  file: Blob,
  progress?: (ratio: number) => void,
  signal?: AbortSignal,
  step?: number,
  team = false,
): Promise<string> {
  if (!step || file.size <= step || !crypto.subtle) {
    const receipt = await postBlob(file, progress, signal)
    if (typeof receipt.id !== 'string' || !ASSET_ID_RE.test(receipt.id)) {
      throw Error('上传响应无效，缺少合法的附件 ID')
    }
    return receipt.id
  }
  const actor = globalThis.boundlessActor
  const base = prefix()
  const size = file.size
  const hashes = new Uint8Array(Math.ceil(size / step) * 32)
  const check = () => {
    checkUpload(signal)
    if (team && (actor !== globalThis.boundlessActor || base !== prefix())) {
      throw new DOMException('账号或工作空间已切换', 'AbortError')
    }
  }
  for (let start = 0, i = 0; start < size; start += step, i++) {
    check()
    const digest = await crypto.subtle.digest('SHA-256', await file.slice(start, start + step).arrayBuffer())
    hashes.set(new Uint8Array(digest), i * 32)
    progress?.(Math.min(1, (start + step) / size) * 0.08)
  }
  const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', hashes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  check()
  const state: unknown = await api('uploads/' + key, { signal })
  check()
  if (!isRecord(state)) throw Error('上传响应无效，返回数据无效')
  if (typeof state.id === 'string' && ASSET_ID_RE.test(state.id)) {
    if (signal) pendingUploads.delete(signal)
    progress?.(1)
    return state.id
  }
  if (state.id != null) throw Error('上传响应无效，缺少合法的附件 ID')
  const initialOffset = state.offset
  if (typeof initialOffset !== 'number' || !Number.isSafeInteger(initialOffset) || initialOffset < 0) {
    throw Error('上传进度无效，请重试')
  }
  if (team && actor && signal) pendingUploads.set(signal, { actor, base, key })
  // Re-send only a partial or uncommitted last chunk after an interruption.
  let start = Math.floor(Math.min(initialOffset, size - 1) / step) * step
  while (start < size) {
    check()
    const slice = file.slice(start, start + step, file.type)
    const partState = await postBlob(
      slice,
      (k: number) => progress?.(0.08 + (0.92 * (start + k * slice.size)) / size),
      signal,
      { key, start, total: size },
    )
    check()
    if (typeof partState.id === 'string' && ASSET_ID_RE.test(partState.id)) {
      if (signal) pendingUploads.delete(signal)
      progress?.(1)
      return partState.id
    }
    if (partState.id != null) throw Error('上传响应无效，缺少合法的附件 ID')
    const nextOffset = partState.offset
    if (typeof nextOffset !== 'number' || !Number.isSafeInteger(nextOffset) || nextOffset <= start) {
      throw Error('上传进度无效，请重试')
    }
    start = nextOffset
  }
  throw Error('文件未保存，请重新选择以续传。')
}

function invalidLocal(part: string): never {
  throw Error('本地工作区' + part + '缺失或格式不正确，无法读取')
}

// Read only the record boundaries here. validateDoc checks nested content when
// installing the workspace. Older pages and databases may lack timestamps or seq.
function isStoredPage(value: unknown): value is Page {
  return (
    isRecord(value) &&
    isSafeIdentifier(value.id) &&
    typeof value.title === 'string' &&
    (value.parent == null || typeof value.parent === 'string') &&
    (value.created === undefined || typeof value.created === 'number') &&
    (value.updated === undefined || typeof value.updated === 'number') &&
    Array.isArray(value.blocks) &&
    isRecord(value.props)
  )
}

function isStoredDatabase(value: unknown): value is Database {
  return (
    isRecord(value) &&
    isSafeIdentifier(value.id) &&
    (value.title === undefined || typeof value.title === 'string') &&
    (value.page === undefined || typeof value.page === 'string') &&
    (value.seq === undefined || typeof value.seq === 'number') &&
    Array.isArray(value.columns) &&
    value.columns.length > 0 &&
    Array.isArray(value.order) &&
    Array.isArray(value.templates)
  )
}

// Check the same record boundaries as the local reader before a preview can
// replace the workspace. In particular, an array is not a property map.
function checkBackupDoc(value: unknown, localize = (zh: string, _en: string) => zh): NotebookDoc {
  const bad = (): never => {
    throw new TransferError('corrupt-source', localize('备份中的页面或数据库格式不正确', 'Invalid page or database in the backup'))
  }
  const doc = validateDoc(value)
  if (doc.name !== undefined && typeof doc.name !== 'string') bad()
  for (const page of Object.values(doc.pages)) {
    if (!isStoredPage(page)) bad()
    const ids = new Set<string>()
    for (const b of page.blocks) {
      if (ids.has(b.id) || (b.html !== undefined && typeof b.html !== 'string')) bad()
      ids.add(b.id)
      if (b.depth !== undefined && (!Number.isSafeInteger(b.depth) || b.depth < 0)) bad()
      if (b.type === 'code' && b.language !== undefined && typeof b.language !== 'string') bad()
      if (b.type !== 'database') continue
      const views = new Set<string>()
      for (const v of b.views || []) {
        if (views.has(v.id) || typeof v.layout !== 'string' || (v.name !== undefined && typeof v.name !== 'string')) bad()
        views.add(v.id)
        for (const map of [v.widths, v.wrap, v.calc]) if (map !== undefined && !isRecord(map)) bad()
      }
    }
  }
  for (const db of Object.values(doc.dbs)) {
    if (!isStoredDatabase(db)) bad()
    const ids = new Set<string>()
    for (const c of db.columns) {
      if (ids.has(c.id) || typeof c.type !== 'string') bad()
      ids.add(c.id)
      for (const o of c.options || []) if (!isRecord(o) || typeof o.name !== 'string') bad()
    }
  }
  return doc
}

// Old v1 files may omit timestamps and the sequence counter. Keep preview
// and cancelled plans untouched; apply defaults only to a successful restore.
function completeLegacyBackup(doc: NotebookDoc): void {
  doc.name ??= productName
  doc.home ??= null
  const missingSeq = new Set<string>()
  for (const db of Object.values(doc.dbs)) {
    db.title ??= doc.pages[db.page]?.title || ''
    if (db.seq === undefined) {
      db.seq = db.order.length
      missingSeq.add(db.id)
    }
  }
  for (const page of Object.values(doc.pages)) {
    page.parent ??= null
    page.created ??= page.updated ?? 0
    page.updated ??= page.created
    if (page.db && missingSeq.has(page.db) && typeof page.num === 'number' && Number.isSafeInteger(page.num)) {
      const db = doc.dbs[page.db]
      db.seq = Math.max(db.seq, page.num)
    }
  }
}

function isStoredMeta(value: unknown): value is Partial<UndoMetaSnapshot> & Record<string, unknown> {
  return (
    isRecord(value) &&
    (value.name === undefined || typeof value.name === 'string') &&
    (value.home == null || typeof value.home === 'string') &&
    (value.favorites === undefined || isStringArray(value.favorites)) &&
    (value.dbIds === undefined || isStringArray(value.dbIds)) &&
    (value.pageOrder === undefined || isStringArray(value.pageOrder))
  )
}

function isHeadMeta(value: unknown): value is StoredHeadMeta {
  return (
    isRecord(value) &&
    value.sharded === true &&
    typeof value.rev === 'number' &&
    Number.isSafeInteger(value.rev) &&
    value.rev >= 0 &&
    (value.schema === undefined || typeof value.schema === 'number') &&
    (value.label === undefined || typeof value.label === 'string') &&
    (value.edited === undefined || typeof value.edited === 'number') &&
    isStoredMeta(value)
  )
}

function readShards<T extends { id: string }>(
  items: unknown[],
  order: string[] | undefined,
  valid: (item: unknown) => item is T,
  part: string,
): Record<string, T> {
  const pending = new Map<string, T>()
  for (const item of items) {
    if (!valid(item) || pending.has(item.id)) invalidLocal(part)
    pending.set(item.id, item)
  }
  const result: Record<string, T> = {}
  for (const id of order ?? []) {
    const item = pending.get(id)
    if (!item) invalidLocal(part)
    result[id] = item
    pending.delete(id)
  }
  // Older indexes may omit records. Keep every remaining shard.
  for (const [id, item] of pending) result[id] = item
  return result
}

function undoShards<T extends { id: string }>(
  items: Record<string, T>,
  previous: unknown,
  valid: (item: unknown) => item is T,
  part: string,
): void {
  if (previous === undefined) return
  if (!isRecord(previous)) invalidLocal(part)
  for (const [id, item] of Object.entries(previous)) {
    if (!isSafeIdentifier(id)) invalidLocal(part)
    if (item === null) delete items[id]
    else if (valid(item) && item.id === id) items[id] = item
    else invalidLocal(part)
  }
}

function restoreOrder<T>(items: Record<string, T>, order: string[]): Record<string, T> {
  const ordered: Record<string, T> = {}
  for (const id of order) {
    if (typeof id !== 'string' || !has(items, id)) invalidLocal('历史顺序')
    ordered[id] = items[id]
  }
  for (const id of Object.keys(items)) if (!has(ordered, id)) ordered[id] = items[id]
  return ordered
}

export function validateLocalDoc(doc: unknown): void {
  if (!isStoredMeta(doc) || !isRecord(doc) || !isRecord(doc.pages) || !isRecord(doc.dbs) || !isStringArray(doc.favorites)) {
    invalidLocal('快照')
  }
  for (const id in doc.pages) {
    const page = doc.pages[id]
    if (!isStoredPage(page) || page.id !== id) invalidLocal('快照页面')
  }
  for (const id in doc.dbs) {
    const db = doc.dbs[id]
    if (!isStoredDatabase(db) || db.id !== id) invalidLocal('快照数据库')
  }
}

function readLocalSnapshot(raw: unknown): NotebookHead {
  if (!isRecord(raw) || typeof raw.rev !== 'number' || !Number.isSafeInteger(raw.rev) || raw.rev < 0) {
    invalidLocal('快照版本')
  }
  if (raw.rev === 0 && raw.doc == null) return { rev: 0, doc: null }
  validateLocalDoc(raw.doc)
  return parseNotebookHead(raw)
}

function sameOrder(order: string[] | undefined, ids: string[]): boolean {
  return !!order && order.length === ids.length && order.every((id, i) => id === ids[i])
}

// The fast path describes in-place edits only. Both sides of every edit
// must be readable, including the before-image used by reverse history.
function inPlace<T extends { id: string; title?: string; updated?: number }>(
  ids: string[],
  records: Record<string, T>,
  baseline: Record<string, T> | undefined,
  after: Record<string, T | null> = {},
  before: Record<string, T | null> = {},
  valid: (value: unknown) => value is T,
): boolean {
  if (!isRecord(after) || !isRecord(before) || Object.keys(after).length !== Object.keys(before).length) return false
  // Detect edits omitted from both maps without traversing untouched bodies.
  if (baseline) for (const id of ids) {
    const old = baseline[id], next = records[id]
    if (old !== next && (!old || !next || old.title !== next.title || old.updated !== next.updated) && !has(after, id))
      return false
  }
  for (const id of Object.keys(after)) {
    const next = records[id], prior = before[id]
    if (!has(records, id) || !has(before, id) || !valid(next) || next.id !== id ||
        !valid(prior) || prior.id !== id || (after[id] !== next && !same(after[id], next))) return false
    const old = baseline?.[id]
    if (old && old !== next && old !== prior && !same(old, prior)) return false
  }
  return true
}

function parseNotebookHead(raw: unknown): NotebookHead {
  if (!isRecord(raw) || typeof raw.rev !== 'number' || !Number.isSafeInteger(raw.rev) || raw.rev < 0) {
    throw Error('返回数据无效')
  }
  if (raw.doc !== null && raw.doc !== undefined && !isRecord(raw.doc)) {
    throw Error('返回数据无效')
  }
  return {
    rev: raw.rev,
    edited: typeof raw.edited === 'number' ? raw.edited : undefined,
    label: typeof raw.label === 'string' ? raw.label : '',
    doc: (raw.doc as NotebookDoc | null | undefined) ?? null,
  }
}

export class NotebookStore {
  urls: Map<string, Promise<string>> = new Map()
  config: StoreConfig = {}
  private: boolean = false
  local: IDBDatabase | null = null
  tab: string = ''
  static async open(): Promise<NotebookStore> {
    const config: unknown = await fetch('/mode.json', { cache: 'no-store' }).then((r) => r.json())
    if (
      !isRecord(config) ||
      typeof config.app !== 'string' ||
      typeof config.mode !== 'string' ||
      !['boundless-notes', 'inkstone-notes'].includes(config.app) ||
      !['private', 'browser'].includes(config.mode)
    ) {
      throw Error('工作区入口不可用')
    }
    const s = new NotebookStore()
    s.config = config as StoreConfig
    s.private = config.mode === 'private'
    try {
      s.local = await localDatabase()
    } catch (e) {
      if (!s.private) throw e
    }
    s.tab = uid() as string
    return s
  }
  private requireLocal(): IDBDatabase {
    if (!this.local) throw Error('请允许浏览器存储网站数据')
    return this.local
  }
  readStore<T = unknown>(name: string, key: IDBValidKey): Promise<T | undefined> {
    return request<T | undefined>(this.requireLocal().transaction(name).objectStore(name).get(key))
  }
  async loadShardedHead(): Promise<NotebookHead | null> {
    if (!this.local) return null
    const tx = this.local.transaction(['workspace', 'pages', 'dbs'], 'readonly')
    const [meta, pageList, dbList] = await Promise.all([
      request<unknown>(tx.objectStore('workspace').get('head-meta')),
      request<unknown[]>(tx.objectStore('pages').getAll()),
      request<unknown[]>(tx.objectStore('dbs').getAll()),
    ])
    if (meta === undefined && !pageList.length && !dbList.length) return null
    if (!isHeadMeta(meta)) invalidLocal('索引')
    const doc: NotebookDoc = {
      schema: meta.schema ?? 1,
      name: meta.name ?? productName,
      home: meta.home ?? null,
      favorites: meta.favorites ?? [],
      pages: readShards(pageList, meta.pageOrder, isStoredPage, '页面'),
      dbs: readShards(dbList, meta.dbIds, isStoredDatabase, '数据库'),
    }
    return { rev: meta.rev, edited: meta.edited, label: meta.label || '', doc }
  }
  async load(rev?: number): Promise<NotebookHead> {
    if (this.private) return parseNotebookHead(await api(rev ? 'history/' + rev : 'state'))
    if (!rev) {
      const sharded = await this.loadShardedHead()
      if (sharded) return sharded
      const legacy = await this.readStore<unknown>('workspace', 'head')
      if (legacy === undefined) return { rev: 0, doc: null }
      return readLocalSnapshot(legacy)
    }
    const entry = await this.readStore('versions', rev)
    if (entry !== undefined && (!isRecord(entry) || (entry.rev !== undefined && entry.rev !== rev))) {
      invalidLocal('历史版本')
    }
    if (isRecord(entry) && entry.doc !== undefined) {
      return readLocalSnapshot({ ...entry, rev })
    }
    const head = await this.loadShardedHead()
    if (!head || !head.doc) return { rev: 0, doc: null }
    if (rev === head.rev) return head
    if (rev > head.rev || !isRecord(entry)) return { rev: 0, doc: null }
    // Reconstruct historical revision by walking reverse deltas from current sharded head
    const doc = head.doc
    const tx = this.requireLocal().transaction('versions', 'readonly')
    const store = tx.objectStore('versions')
    for (let r = head.rev; r > rev; r--) {
      const step = await request<unknown>(store.get(r))
      if (!isRecord(step) || (step.rev !== undefined && step.rev !== r)) invalidLocal('历史版本')
      if (step.undoDelta === undefined && (step.sharded === true || isRecord(step.doc))) return { rev: 0, doc: null }
      const delta = step.undoDelta
      if (
        !isRecord(delta) ||
        (delta.prevMeta === undefined && delta.prevPages === undefined && delta.prevDbs === undefined)
      ) {
        invalidLocal('历史增量')
      }
      undoShards(doc.pages, delta.prevPages, isStoredPage, '历史页面')
      undoShards(doc.dbs, delta.prevDbs, isStoredDatabase, '历史数据库')
      const pm = delta.prevMeta
      if (pm === undefined) continue
      if (!isStoredMeta(pm)) invalidLocal('历史索引')
      if (pm.name !== undefined) doc.name = pm.name
      if (pm.home !== undefined) doc.home = pm.home
      if (pm.favorites !== undefined) doc.favorites = pm.favorites
      if (pm.pageOrder) doc.pages = restoreOrder(doc.pages, pm.pageOrder)
      if (pm.dbIds) doc.dbs = restoreOrder(doc.dbs, pm.dbIds)
    }
    return {
      rev,
      edited: typeof entry.edited === 'number' ? entry.edited : head.edited,
      label: typeof entry.label === 'string' ? entry.label : '',
      doc,
    }
  }
  async revision(signal?: AbortSignal): Promise<number> {
    if (this.private) {
      const data = await api('revision', { signal })
      if (!isRecord(data) || typeof data.rev !== 'number' || !Number.isSafeInteger(data.rev) || data.rev < 0) {
        throw Error('返回数据无效')
      }
      return data.rev
    }
    const rev = await this.readStore<unknown>('workspace', 'rev')
    return typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0 ? rev : 0
  }
  async history(): Promise<VersionEntry[]> {
    if (this.private) {
      const list = await api('history')
      if (!Array.isArray(list)) throw Error('返回数据无效')
      return list as VersionEntry[]
    }
    const list = await this.readStore<unknown>('workspace', 'history')
    return Array.isArray(list) ? (list as VersionEntry[]) : []
  }
  async commit(
    base: number,
    doc: NotebookDoc,
    label = '',
    previous?: NotebookDoc | null,
    dirtyHint?: StorageDirtyHint | null,
  ): Promise<StorageCommit> {
    if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 0) {
      throw Error('版本编号无效')
    }
    if (!isRecord(doc) || !isRecord(doc.pages) || !isRecord(doc.dbs)) {
      throw Error('工作区文件格式不正确')
    }
    if (this.private) {
      const data =
        previous && base && this.config.delta ? { base, delta: workspaceDelta(previous, doc), label } : { base, doc, label }
      const res = await api('state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (!isRecord(res)) throw Error('返回数据无效')
      if (res.conflict === true) {
        return typeof res.rev === 'number' && Number.isSafeInteger(res.rev)
          ? { conflict: true, rev: res.rev }
          : { conflict: true }
      }
      if (typeof res.rev !== 'number' || !Number.isSafeInteger(res.rev) || res.rev < 0) {
        throw Error('返回数据无效')
      }
      return { rev: res.rev }
    }
    const tx = this.requireLocal().transaction(['workspace', 'versions', 'pages', 'dbs'], 'readwrite')
    const end = finished(tx)
    const state = tx.objectStore('workspace')
    const versions = tx.objectStore('versions')
    const pagesStore = tx.objectStore('pages')
    const dbsStore = tx.objectStore('dbs')
    let recoveredBase: NotebookDoc | undefined
    const op = new Promise<StorageCommit>((resolve, reject) => {
      const r = state.get('rev')
      r.onsuccess = () => {
        const rev = typeof r.result === 'number' && Number.isSafeInteger(r.result) ? r.result : 0
        if (rev !== base) return resolve({ conflict: true, rev })
        const hReq = state.get('history')
        const mReq = state.get('head-meta')
        let historyVal: VersionEntry[] = []
        let headMeta: StoredHeadMeta | null = null
        const pageIds = Object.keys(doc.pages)
        const dbIds = Object.keys(doc.dbs)
        const write = () => {
          const meta: VersionEntry = { rev: rev + 1, edited: Date.now(), label }
          const nextHeadMeta: HeadMeta = {
            ...meta,
            sharded: true,
            schema: doc.schema || 1,
            name: doc.name,
            home: doc.home ?? null,
            favorites: doc.favorites || [],
            pageOrder: pageIds,
            dbIds,
          }
          const history: VersionEntry[] = [meta, ...historyVal]
          const historyLimit = 48
          for (const old of history.splice(historyLimit)) versions.delete(old.rev)

          const incremental = Boolean(headMeta?.sharded && (dirtyHint || previous))
          if (incremental && headMeta) {
            const prevPages: Record<string, Page | null> = {}
            const prevDbs: Record<string, Database | null> = {}
            if (dirtyHint) {
              for (const id of Object.keys(dirtyHint.changedPages || {})) pagesStore.put(doc.pages[id], id)
              for (const id of Object.keys(dirtyHint.changedDbs || {})) dbsStore.put(doc.dbs[id], id)
              Object.assign(prevPages, dirtyHint.prevPages)
              Object.assign(prevDbs, dirtyHint.prevDbs)
            } else if (previous) {
              for (const id of Object.keys(previous.pages || {})) {
                if (FORBIDDEN_KEYS.has(id)) continue
                if (!has(doc.pages, id)) {
                  pagesStore.delete(id)
                  prevPages[id] = previous.pages[id]
                }
              }
              for (const id of pageIds) {
                const prev = previous.pages?.[id]
                const next = doc.pages[id]
                if (prev !== next && !same(prev, next)) {
                  pagesStore.put(next, id)
                  prevPages[id] = prev === undefined ? null : prev
                }
              }
              for (const id of Object.keys(previous.dbs || {})) {
                if (FORBIDDEN_KEYS.has(id)) continue
                if (!has(doc.dbs, id)) {
                  dbsStore.delete(id)
                  prevDbs[id] = previous.dbs[id]
                }
              }
              for (const id of dbIds) {
                const prev = previous.dbs?.[id]
                const next = doc.dbs[id]
                if (prev !== next && !same(prev, next)) {
                  dbsStore.put(next, id)
                  prevDbs[id] = prev === undefined ? null : prev
                }
              }
            }
            const prevMeta: UndoMetaSnapshot = {
              name: headMeta.name ?? productName,
              home: headMeta.home ?? null,
              favorites: headMeta.favorites || [],
            }
            if (!dirtyHint && !sameOrder(headMeta.pageOrder, pageIds)) prevMeta.pageOrder = headMeta.pageOrder
            if (!dirtyHint && !sameOrder(headMeta.dbIds, dbIds)) prevMeta.dbIds = headMeta.dbIds
            versions.put({ ...meta, undoDelta: { prevMeta, prevPages, prevDbs } }, meta.rev)
          } else {
            // Initial sharded commit or full workspace replacement
            pagesStore.clear()
            dbsStore.clear()
            for (let i = 0; i < pageIds.length; i++) pagesStore.put(doc.pages[pageIds[i]], pageIds[i])
            for (let i = 0; i < dbIds.length; i++) dbsStore.put(doc.dbs[dbIds[i]], dbIds[i])
            state.delete('head')
            if (pageIds.length <= 400) versions.put({ ...meta, doc }, meta.rev)
            else versions.put({ ...meta, sharded: true }, meta.rev)
          }

          state.put(history, 'history')
          state.put(meta.rev, 'rev')
          state.put(nextHeadMeta, 'head-meta')
          resolve(recoveredBase ? { rev: meta.rev, recoveredBase } : { rev: meta.rev })
        }
        hReq.onsuccess = () => {
          historyVal = Array.isArray(hReq.result) ? (hReq.result as VersionEntry[]) : []
        }
        // Requests on a transaction complete in order. Validate before even
        // trimming history, and abort if a later put cannot clone its input.
        const prepare = async () => {
          const stored: unknown = mReq.result
          if (stored !== undefined && (!isHeadMeta(stored) || stored.rev !== rev)) invalidLocal('索引')
          headMeta = stored ?? null
          if (!headMeta && rev > 0) {
            const legacy = readLocalSnapshot(await request(state.get('head')))
            if (legacy.rev !== rev) invalidLocal('索引')
          }
          if (!isStoredMeta(doc) || !isStringArray(doc.favorites) || doc.schema !== 1) invalidLocal('保存索引')
          if (
            headMeta && dirtyHint && headMeta.name === doc.name && headMeta.home === doc.home &&
            same(headMeta.favorites, doc.favorites) &&
            sameOrder(headMeta.pageOrder, pageIds) && sameOrder(headMeta.dbIds, dbIds) &&
            inPlace(pageIds, doc.pages, previous?.pages, dirtyHint.changedPages, dirtyHint.prevPages, isStoredPage) &&
            inPlace(dbIds, doc.dbs, previous?.dbs, dirtyHint.changedDbs, dirtyHint.prevDbs, isStoredDatabase)
          ) return write()
          validateLocalDoc(doc)
          if (dirtyHint) {
            // Untouched rows can still be live references in a partial snapshot.
            recoveredBase = clone(doc)
            doc = recoveredBase
          }
          if (headMeta && (dirtyHint || previous)) {
            if (!previous) invalidLocal('保存基线')
            const priorPages = Object.keys(previous.pages), priorDbs = Object.keys(previous.dbs)
            if (dirtyHint || !sameOrder(headMeta.pageOrder, priorPages) || !sameOrder(headMeta.dbIds, priorDbs)) {
              // Only a suspect hint or incomplete index reaches this recovery
              // path. A shallow baseline can share an unreported in-place edit.
              const [oldPages, oldDbs] = await Promise.all([request(pagesStore.getAll()), request(dbsStore.getAll())])
              const pages = readShards(oldPages, headMeta.pageOrder, isStoredPage, '页面')
              const dbs = readShards(oldDbs, headMeta.dbIds, isStoredDatabase, '数据库')
              if (priorPages.length !== oldPages.length || priorPages.some(id => !has(pages, id)) ||
                  priorDbs.length !== oldDbs.length || priorDbs.some(id => !has(dbs, id))) invalidLocal('保存基线')
              previous = { ...previous, pages, dbs }
              headMeta = { ...headMeta, pageOrder: Object.keys(pages), dbIds: Object.keys(dbs) }
            } else validateLocalDoc(previous)
          }
          dirtyHint = null
          write()
        }
        mReq.onsuccess = () => {
          void prepare().catch(error => {
            reject(error)
            if (!tx.error) tx.abort()
          })
        }
        hReq.onerror = () => reject(hReq.error)
        mReq.onerror = () => reject(mReq.error)
      }
      r.onerror = () => reject(r.error)
    })
    return (await Promise.all([op, end]))[0]
  }
  async draft(value: DraftPayload | null, tab = this.tab, expected?: DraftEntry): Promise<void> {
    if (!this.local) return
    if (!value && expected) {
      // Another tab may have replaced its draft during review or saving.
      const tx = this.local.transaction('drafts', 'readwrite')
      const end = finished(tx)
      const drafts = tx.objectStore('drafts')
      const read = drafts.get(tab)
      read.onsuccess = () => {
        if (same(read.result, expected)) drafts.delete(tab)
      }
      return end
    }
    return putLocal(
      this.local,
      'drafts',
      tab,
      value ? { ...value, tab, time: Date.now(), private: this.private } : null,
    )
  }
  async drafts(): Promise<DraftEntry[]> {
    if (!this.local) return []
    const all = await request<unknown[]>(this.local.transaction('drafts').objectStore('drafts').getAll())
    if (!Array.isArray(all)) return []
    return all
      .filter(
        (x): x is DraftEntry =>
          isRecord(x) &&
          x.private === this.private &&
          typeof x.tab === 'string' &&
          x.tab !== this.tab &&
          typeof x.time === 'number',
      )
      .sort((a, b) => b.time - a.time)
  }
  async upload(file: Blob | File, progress?: (ratio: number) => void, signal?: AbortSignal): Promise<UploadReceipt> {
    if (!isBlob(file)) throw Error('无效的文件对象')
    if (this.config.team && !this.config.upload) throw Error('此页面未开放附件上传')
    if (this.config.maxFile && file.size > this.config.maxFile) {
      throw Error('部署者设置的文件上限为 ' + Math.round(this.config.maxFile / 1048576) + ' MB')
    }
    if (!file.size) throw Error('文件为空')
    let target: Blob | File = file
    const fileName = 'name' in target && typeof target.name === 'string' ? target.name : ''
    if ((!target.type || target.type === 'application/octet-stream') && fileName) {
      const extension = fileName.split('.').at(-1)?.toLowerCase() || ''
      const type = new Map<string, string>([
        ['png', 'image/png'],
        ['jpg', 'image/jpeg'],
        ['jpeg', 'image/jpeg'],
        ['avif', 'image/avif'],
        ['webp', 'image/webp'],
        ['gif', 'image/gif'],
        ['mp4', 'video/mp4'],
        ['m4v', 'video/mp4'],
        ['mov', 'video/quicktime'],
        ['webm', 'video/webm'],
        ['ogv', 'video/ogg'],
        ['mp3', 'audio/mpeg'],
        ['m4a', 'audio/mp4'],
        ['aac', 'audio/aac'],
        ['wav', 'audio/wav'],
        ['ogg', 'audio/ogg'],
        ['flac', 'audio/flac'],
      ]).get(extension)
      if (type) {
        const lastModified = 'lastModified' in target && typeof target.lastModified === 'number' ? target.lastModified : Date.now()
        target = new File([target], fileName, { type, lastModified })
      }
    }
    let asset: string
    if (this.private) {
      asset = await upload(target, progress, signal, this.config.partBytes, this.config.team)
    } else {
      asset = uid() as string
      await putLocal(this.requireLocal(), 'assets', asset, target, signal)
      progress?.(1)
    }
    return { asset, name: fileName || '文件', mime: target.type || 'application/octet-stream', size: target.size }
  }
  // A prior import may have lost access to an unreferenced upload. Recheck
  // it in the current workspace, without transferring the file a second time.
  async hasUpload(key: string, size: number, signal?: AbortSignal) {
    if (!ASSET_ID_RE.test(key) || size <= 0) return false
    checkUpload(signal)
    if (!this.private) {
      const blob = await this.readStore<unknown>('assets', key)
      return isBlob(blob) && blob.size === size
    }
    const r = await fetch(prefix() + '/api/assets/' + key, {
      method: 'HEAD', cache: 'no-store', headers, signal,
    })
    if (r.status === 401) {
      notifyLoginRequired()
      throw Error('登录已过期，请重新登录')
    }
    return r.ok && Number(r.headers.get('content-length')) === size
  }
  async blob(key: string, signal?: AbortSignal): Promise<Blob> {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
    if (typeof key !== 'string' || !ASSET_ID_RE.test(key)) throw Error('附件编号无效')
    let blob: unknown
    if (this.private) {
      const r = await fetch(prefix() + '/api/assets/' + key, { headers, signal })
      if (r.status === 401) {
        notifyLoginRequired()
        throw Error('登录已过期，请重新登录')
      }
      if (r.status === 403) throw Error('没有执行此操作的权限 (403)')
      if (r.status === 404) throw Error('找不到附件')
      if (!r.ok) throw Error('读取或保存失败 (' + r.status + ')')
      blob = await r.blob()
    } else {
      blob = await this.readStore<unknown>('assets', key)
    }
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
    if (!isBlob(blob)) throw Error('找不到附件')
    return blob
  }
  async url(media: MediaRef | null | undefined): Promise<string> {
    if (!media) return ''
    if (media.url) return safeURL(media.url) as string
    const key = media.asset
    if (typeof key !== 'string' || !ASSET_ID_RE.test(key)) return ''
    if (this.private) return prefix() + '/api/assets/' + key
    let pending = this.urls.get(key)
    if (!pending) {
      pending = this.blob(key)
        .then((blob) => URL.createObjectURL(blob))
        .catch((e: unknown) => {
          this.urls.delete(key)
          throw e
        })
      this.urls.set(key, pending)
    }
    return pending
  }
  release(): void {
    for (const promise of this.urls.values()) promise.then((x) => URL.revokeObjectURL(x)).catch(() => {})
    this.urls.clear()
  }
  async backup(doc: NotebookDoc, progress?: (done: number, total: number) => void): Promise<Blob> {
    const refs = collectMedia(doc)
    const parts: Blob[] = []
    const media: BackupMediaEntry[] = []
    for (const [key, items] of refs) {
      progress?.(parts.length, refs.size)
      const blob = await this.blob(key)
      parts.push(blob)
      media.push({ key, size: blob.size, name: items[0].name, mime: items[0].mime })
    }
    const meta = new Blob([JSON.stringify({ format: 'inkstone-v1', doc, media })])
    const header = 'INKSTONE1\n' + String(meta.size).padStart(10, '0') + '\n'
    return new Blob([header, meta, ...parts], { type: 'application/octet-stream' })
  }
  // Preparing a preview must never write a blob, even if the final entry is invalid.
  async prepareBackup(
    file: Blob,
    signal?: AbortSignal,
    localize?: (zh: string, en: string) => string,
  ): Promise<BackupPlan & { mediaCount: number }> {
    return validateInkEnvelope(file, this.config, signal, localize)
  }
  async saveBackup(
    plan: BackupPlan,
    progress?: (index: number, total: number, name: string, ratio: number) => void,
    signal?: AbortSignal,
    check?: () => void,
  ): Promise<NotebookDoc> {
    if (!isRecord(plan) || !isRecord(plan.doc) || !Array.isArray(plan.files)) {
      throw Error('备份解析结果无效')
    }
    const { doc, files } = plan
    const refs = collectMedia(doc)
    const saved = new Map<string, string>()
    const keys = new Set(files.map((entry) => entry.key))
    for (const key of refs.keys()) if (!keys.has(key)) throw Error('附件列表不完整')
    for (const [i, { key, file }] of files.entries()) {
      checkUpload(signal)
      check?.()
      progress?.(i, files.length, file.name, 0)
      checkUpload(signal)
      const result = await this.upload(file, (n: number) => progress?.(i, files.length, file.name, n), signal)
      checkUpload(signal)
      if (!isRecord(result) || !isSafeIdentifier(result.asset)) throw Error('附件未保存')
      saved.set(key, result.asset)
    }
    checkUpload(signal)
    check?.()
    // Do not partially rebind a document on failure, cancellation or retry.
    for (const [key, items] of refs) {
      const nextAsset = saved.get(key)
      if (!nextAsset) throw Error('附件未保存')
      for (const item of items) item.asset = nextAsset
    }
    completeLegacyBackup(doc)
    return doc
  }
  async importBackup(
    file: Blob,
    progress?: (index: number, total: number, name: string, ratio: number) => void,
    signal?: AbortSignal,
  ): Promise<NotebookDoc> {
    return this.saveBackup(await this.prepareBackup(file, signal), progress, signal)
  }
}

export function workspaceDelta(previous: NotebookDoc, doc: NotebookDoc): WorkspaceDelta {
  const delta: WorkspaceDelta = {}
  if (previous.home !== doc.home && !same(previous.home, doc.home)) delta.home = doc.home
  if (previous.name !== doc.name && !same(previous.name, doc.name)) delta.name = doc.name
  if (previous.favorites !== doc.favorites && !same(previous.favorites, doc.favorites)) delta.favorites = doc.favorites
  const pageChanges: Record<string, Page | null> = {}
  const prevPages = previous.pages
  const nextPages = doc.pages
  const prevPageKeys = Object.keys(prevPages)
  const nextPageKeys = Object.keys(nextPages)
  for (let i = 0; i < prevPageKeys.length; i++) {
    const id = prevPageKeys[i]
    if (!FORBIDDEN_KEYS.has(id) && !has(nextPages, id)) pageChanges[id] = null
  }
  for (let i = 0; i < nextPageKeys.length; i++) {
    const id = nextPageKeys[i]
    if (FORBIDDEN_KEYS.has(id)) continue
    const next = nextPages[id]
    const prev = prevPages[id]
    if (prev !== next && !same(prev, next)) pageChanges[id] = next
  }
  if (Object.keys(pageChanges).length) delta.pages = pageChanges
  let orderSame = prevPageKeys.length === nextPageKeys.length
  if (orderSame) {
    for (let i = 0; i < prevPageKeys.length; i++) {
      if (prevPageKeys[i] !== nextPageKeys[i]) {
        orderSame = false
        break
      }
    }
  }
  if (!orderSame) delta.page_order = nextPageKeys

  const dbChanges: Record<string, Database | null> = {}
  const prevDbs = previous.dbs
  const nextDbs = doc.dbs
  const prevDbKeys = Object.keys(prevDbs)
  const nextDbKeys = Object.keys(nextDbs)
  for (let i = 0; i < prevDbKeys.length; i++) {
    const id = prevDbKeys[i]
    if (!FORBIDDEN_KEYS.has(id) && !has(nextDbs, id)) dbChanges[id] = null
  }
  for (let i = 0; i < nextDbKeys.length; i++) {
    const id = nextDbKeys[i]
    if (FORBIDDEN_KEYS.has(id)) continue
    const next = nextDbs[id]
    const prev = prevDbs[id]
    if (prev !== next && !same(prev, next)) dbChanges[id] = next
  }
  if (Object.keys(dbChanges).length) delta.dbs = dbChanges
  return delta
}

export function collectMedia(doc: unknown): Map<string, MediaRef[]> {
  const refs = new Map<string, MediaRef[]>()
  const visiting = new Set<object>()
  function walk(obj: unknown): void {
    if (!obj || typeof obj !== 'object') return
    if (visiting.has(obj)) return
    visiting.add(obj)
    try {
      if (Array.isArray(obj)) {
        for (const item of obj) walk(item)
        return
      }
      const record = obj as Record<string, unknown>
      if (Object.hasOwn(record, 'asset') && typeof record.asset === 'string' && record.asset.length > 0) {
        const list = refs.get(record.asset) || []
        list.push(record as MediaRef)
        refs.set(record.asset, list)
      }
      for (const child of Object.values(record)) walk(child)
    } finally {
      visiting.delete(obj)
    }
  }
  walk(doc)
  return refs
}

const isStringArray = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((id): id is string => typeof id === 'string')

const isIdRecordArray = (x: unknown): x is IdRecord[] =>
  Array.isArray(x) && x.every((y): y is IdRecord => isRecord(y) && typeof y.id === 'string')

// Only clean up groups that lost a side in this merge. Reuse the renderer's
// level removal to promote surviving nested columns and preserve their widths.
function collapseMergedLanes(before: IdRecord[], merged: IdRecord[]) {
  const hasLanes = (b: IdRecord): b is IdRecord & Pick<Block, 'columns' | 'columnPath' | 'side' | 'columnWidths'> =>
    typeof b.columns === 'string' && !!b.columns
  const mask = (items: IdRecord[]) => {
    const groups = new Map<string, number>()
    for (const b of items) {
      if (!hasLanes(b)) continue
      for (let depth = 0; depth < MAX_LEVELS; depth++) {
        const level = levelOf(b, depth)
        if (!level) break
        groups.set(level.id, (groups.get(level.id) || 0) | (1 << level.side))
      }
    }
    return groups
  }
  const prior = mask(before)
  if (!prior.size) return
  const collapsed = new Set<string>()
  for (const [id, current] of mask(merged)) {
    const old = prior.get(id) || 0
    if ((old & (old - 1)) !== 0 && (current & (current - 1)) === 0) collapsed.add(id)
  }
  if (!collapsed.size) return
  for (const b of merged) {
    if (!hasLanes(b)) continue
    for (let depth = MAX_LEVELS - 1; depth >= 0; depth--) {
      const slot = levelOf(b, depth)
      if (slot && collapsed.has(slot.id)) removeLevel(b, depth)
    }
  }
}

function sameTableGrid(a: unknown, b: unknown, c: unknown): a is string[][] {
  if (!Array.isArray(a) || !a.length || !isStringArray(a[0]) || !a[0].length) return false
  const width = a[0].length
  return [a, b, c].every(grid => Array.isArray(grid) && grid.length === a.length &&
    grid.every(row => isStringArray(row) && row.length === width))
}

// Insert each missing ID after the first occurrence of its immediate predecessor.
// A discarded predecessor means the front, even when an earlier ID survived.
// The links preserve repeats in the preferred order without rescanning or splicing it.
function completeMergeOrder(preferred: readonly string[], extra: readonly string[], kept?: (id: string) => boolean): string[] {
  type Link = { id: string; next?: Link }
  const head: Link = { id: '' }
  const first = new Map<string, Link>()
  let tail = head
  for (const id of preferred) {
    tail = tail.next = { id }
    if (!first.has(id)) first.set(id, tail)
  }
  let previous = head
  for (const id of extra) {
    const found = first.get(id)
    if (found) previous = found
    else if (kept && !kept(id)) previous = head
    else {
      const entry: Link = { id, next: previous.next }
      previous.next = entry
      previous = entry
      first.set(id, entry)
    }
  }
  const order: string[] = []
  for (let item = head.next; item; item = item.next) order.push(item.id)
  return order
}

// Merge non-overlapping edits from other tabs, preserving order for ID-addressed lists.
export function mergeChanges<T extends NotebookDoc = NotebookDoc>(base: T, mine: T, theirs: T): MergeResult<T> {
  const conflicts: string[] = []
  function merge(a: unknown, b: unknown, c: unknown, path: readonly string[]): unknown {
    if (same(b, c) || same(a, c)) return clone(b)
    if (same(a, b)) return clone(c)
    const leafKey = path.at(-1) || ''
    if (['updated', 'seq'].includes(leafKey) && typeof b === 'number' && typeof c === 'number') {
      return Math.max(b, c)
    }
    if (
      ['order', 'templates', 'favorites', 'hidden', 'columnOrder'].includes(leafKey) &&
      isStringArray(a) &&
      isStringArray(b) &&
      isStringArray(c)
    ) {
      const baseSet = new Set(a)
      const localSet = new Set(b)
      const remoteSet = new Set(c)
      const kept = (id: string): boolean => !baseSet.has(id) || (localSet.has(id) && remoteSet.has(id))
      const shared = (x: readonly string[]): string[] => x.filter((id) => baseSet.has(id) && kept(id))
      const original = shared(a), local = shared(b), remote = shared(c)
      const localMoved = !same(original, local)
      const remoteMoved = !same(original, remote)
      if (localMoved && remoteMoved && !same(local, remote)) conflicts.push(path.join('.'))
      return completeMergeOrder((localMoved ? b : c).filter(kept), localMoved ? c : b, kept)
    }
    if (isRecord(a) && isRecord(b) && isRecord(c)) {
      // Keep the same atomic date-field boundary as the team backends.
      if (path.at(-2) === 'props' && [a, b, c].every(v =>
        typeof v.start === 'string' && (!has(v, 'end') || typeof v.end === 'string') &&
        Object.keys(v).every(k => k === 'start' || k === 'end'))) {
        conflicts.push(path.join('.'))
        return clone(b)
      }
      const out = Object.create(null) as Record<string, unknown>
      const table = path.at(-3) === 'blocks' && path.at(-2) === 'items' &&
        a.type === 'table' && b.type === 'table' && c.type === 'table'
      for (const k of new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)])) {
        if (FORBIDDEN_KEYS.has(k)) continue
        if (table && k === 'cells' && same(a.merges ?? [], b.merges ?? []) && same(a.merges ?? [], c.merges ?? []) &&
          sameTableGrid(a.cells, b.cells, c.cells)) {
          const left = b.cells as string[][], right = c.cells as string[][]
          out.cells = a.cells.map((row, y) => row.map((value, x) =>
            merge(value, left[y][x], right[y][x], [...path, 'cells', String(y), String(x)])))
          continue
        }
        const v = merge(has(a, k) ? a[k] : undefined, has(b, k) ? b[k] : undefined, has(c, k) ? c[k] : undefined, [...path, k])
        if (v !== undefined) out[k] = v
      }
      return out
    }
    if (isIdRecordArray(a) && isIdRecordArray(b) && isIdRecordArray(c)) {
      const index = (x: readonly IdRecord[]): Record<string, IdRecord> => {
        const map = Object.create(null) as Record<string, IdRecord>
        for (const y of x) {
          if (!FORBIDDEN_KEYS.has(y.id)) map[y.id] = y
        }
        return map
      }
      const byId = merge(index(a), index(b), index(c), [...path, 'items']) as Record<string, IdRecord>
      const ids = (x: readonly IdRecord[]): string[] => x.map((y) => y.id).filter((id) => has(byId, id))
      const orig = ids(a)
      const local = ids(b)
      const remote = ids(c)
      // Concurrent text edits usually leave the three ID sequences identical.
      let arr = orig
      if (orig.length !== local.length || orig.length !== remote.length ||
          orig.some((id, i) => id !== local[i] || id !== remote[i])) {
        const originalIds = new Set(orig)
        const sharedLocal = local.filter((id) => originalIds.has(id))
        const sharedRemote = remote.filter((id) => originalIds.has(id))
        const localMoved = !same(orig, sharedLocal)
        const remoteMoved = !same(orig, sharedRemote)
        if (localMoved && remoteMoved && !same(sharedLocal, sharedRemote)) conflicts.push(path.join('.'))
        arr = localMoved ? completeMergeOrder(local, remote) : completeMergeOrder(remote, local)
      }
      const ordered = arr.map((id) => byId[id])
      if (leafKey === 'blocks') collapseMergedLanes(a, ordered)
      return ordered
    }
    conflicts.push(path.join('.'))
    return clone(b)
  }
  const doc = merge(base, mine, theirs, []) as T
  // Simultaneous appends can allocate the same display number. Keep remote numbers stable.
  for (const db of Object.values(doc.dbs || {})) {
    const remote = new Set(theirs.dbs?.[db.id]?.order || [])
    const used = new Set<number | undefined>()
    for (const id of [...db.order.filter((x) => remote.has(x)), ...db.order.filter((x) => !remote.has(x))]) {
      const p = doc.pages[id]
      if (!p) continue
      if (used.has(p.num)) p.num = ++db.seq
      used.add(p.num)
    }
  }
  return { doc, conflicts }
}
