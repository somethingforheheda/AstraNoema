import { clone, invalidateDB, same, validateDoc } from '../public/model.js'
import { continuedInput, historySelection } from '../public/state.js'
import { workspaceDelta } from '../public/storage.js'
import { applyUploads } from '../public/uploads.js'
import { softUndo } from './changes'
import { applyChanges, rebaseMark, reconcile } from './sync-merge'
import type { Changes } from './sync-contract'
import type { Data, Notebook, Page, State, Version } from './net'

type Point = { page: string; bid?: string; anchor: number; focus: number; peek?: boolean }
export type TypingMarks = { before: Point; after: Point; session?: number }
// loaded uses the full history snapshot, but only for commands that know
// their read set and have already hydrated it. changedWhere still fences
// every pending page against any attempted modification.
export type EditScope = 'page' | 'workspace' | 'loaded' | { create: string | readonly string[] }
export type HistoryEntry = {
  a: Changes
  b: Changes
  host: string | null
  group: string
  time: number
  ids?: string[]
  marks?: TypingMarks
}

// The normal history entry owns a detached before/after pair. On uninterrupted
// plain typing only the trailing text, timestamp and caret change. Object identity
// and the edit serial guard against navigation, structural edits and peer updates.
export type TextEdit = { block: Page['blocks'][number]; html: string } | { title: string }
export type TextRun = {
  page: Page; entry: HistoryEntry; serial: number; block?: Page['blocks'][number]; index: number
}
export function continueText(run: TextRun, edit: TextEdit, host: string | null, group: string, marks?: TypingMarks) {
  const {entry, page, block, index} = run
  const after = entry.b.pages?.[page.id]
  const time = Date.now()
  if (!group || group !== entry.group || host !== entry.host || !after || entry.ids?.length !== 1 ||
      entry.ids[0] !== page.id || page.updated !== after.updated || page.blocks.length !== after.blocks.length ||
      !continuedInput(entry.marks, marks, time - entry.time < 900)) return false
  if ('block' in edit) {
    const saved = after.blocks[index]
    if (edit.block !== block || page.blocks[index] !== block || saved?.id !== block.id || saved.html !== block.html)
      return false
    if (edit.html === block.html) return true
    saved.html = block.html = edit.html
  } else {
    if (block || page.title !== after.title) return false
    if (edit.title === page.title) return true
    after.title = page.title = edit.title
  }
  after.updated = page.updated = entry.time = time
  if (entry.marks && marks) entry.marks = {...marks, before:entry.marks.before}
  return true
}

type HistoryAccess = {
  info: State
  versions: Version
  role(page?: Page): number
  canEdit(page: Page): boolean
}
export type UploadResult = { kind: string; media: { asset?: string; url?: string; name?: string } }
const kinds = ['pages', 'dbs'] as const

function singleCell(doc: Notebook, page: Page, hint: unknown) {
  if (!page.db || !hint || typeof hint !== 'object') return false
  const { type, kind, delta, rows, db, colId } = hint as Record<string, unknown>
  return type === 'db' && kind === 'cell' && delta === true && Array.isArray(rows) &&
    rows.length === 1 && rows[0] === page && db === page.db &&
    doc.dbs[page.db]?.columns.some((column: Data) => column.id === colId && column.type !== 'relation')
}

// Do not infer a bounded write from a group name. A relation or database
// title edit can also change another row, source page or database schema.
function affectedPages(doc: Notebook, page: Page | undefined, scope: EditScope, hint: unknown) {
  if (page && (page.database || page !== doc.pages[page.id])) return
  if (page && (scope === 'page' || singleCell(doc, page, hint))) return [page.id]
  if (typeof scope === 'object' && scope?.create) {
    // A clip creates a snapshot and possibly its notes page atomically.
    // A collision cannot turn a new ID into an implicit edit target.
    const added = typeof scope.create === 'string' ? [scope.create] : scope.create
    if (added.length && new Set(added).size === added.length && added.every(id => id && !doc.pages[id]))
      return page ? [page.id, ...added] : [...added]
  }
}

function projection(doc: Notebook, ids?: string[]): Notebook {
  if (!ids) return doc
  const pages: Notebook['pages'] = {}
  for (const id of ids) if (doc.pages[id]) pages[id] = doc.pages[id]
  // Only selected pages enter this temporary document, never workspace order or favorites.
  return { schema: doc.schema, name: doc.name, home: null, favorites: [], pages, dbs: {} }
}

// The same bounded delta is used for history and the draft journal. The
// order of a few edited rows must never become the order of the workspace.
export function editDelta(before: Notebook, after: Notebook, ids?: string[]): Changes {
  if (!ids) return clone(workspaceDelta(before, after))
  const pages: NonNullable<Changes['pages']> = {}
  for (const id of ids) {
    const previous = before.pages[id], next = after.pages[id]
    if (previous !== next && !same(previous, next)) pages[id] = next ? clone(next) : null
  }
  return Object.keys(pages).length ? { pages } : {}
}

function push(undo: HistoryEntry[], entry: HistoryEntry) {
  const { a, b, group, host, time, marks, ids } = entry
  const last = undo.at(-1)
  if (kinds.some(kind => Object.values(b[kind] || {}).some(item => item === null))) {
    // A permanent purge cannot be reversed by an older history entry.
    undo.length = 0
    return
  }
  if (group && last?.group === group && last.host === host &&
      continuedInput(last.marks, marks, time - last.time < 900) && same(last.ids, ids) &&
      // Never join across a remote acknowledgement or a different write set.
      same(last.b, a)) {
    last.b = b
    last.time = time
    if (last.marks && marks) last.marks = { ...marks, before: last.marks.before }
    return
  }
  undo.push(entry)
  if (undo.length > 70) undo.shift()
}

export function captureEdit(doc: Notebook, page: Page | undefined, scope: EditScope, hint: unknown) {
  const ids = affectedPages(doc, page, scope, hint)
  const before: Notebook = clone(projection(doc, ids))
  return {
    ids,
    changedWhere(current: Notebook, pending: (id:string)=>boolean) {
      return Object.entries(before.pages).some(([id, page]) => pending(id) && !same(page, current.pages[id]))
    },
    detach(base: Notebook) {
      if (ids && page && base.pages[page.id] === page) base.pages[page.id] = before.pages[page.id]
    },
    rollback(current: Notebook): Notebook {
      if (!ids) return before
      for (const id of ids) {
        const saved = before.pages[id]
        if (!saved) delete current.pages[id]
        else if (page && id === page.id) {
          // Restore both the editor's object and the map entry, even when
          // the unsuccessful edit removed or replaced the original object.
          for (const key of Object.keys(page)) if (!Object.hasOwn(saved, key)) delete page[key]
          Object.assign(page, clone(saved))
          current.pages[id] = page
        }
      }
      return current
    },
    record(current: Notebook, undo: HistoryEntry[], host: string | null, group: string, marks?: TypingMarks) {
      // Timestamp only real changes. Stamping first makes an ignored command
      // look like a write, which also consumes the user's redo stack.
      const after = projection(current, ids)
      let b = editDelta(before, after, ids)
      if (!Object.keys(b).length) return false
      const time = Date.now()
      if (page && current.pages[page.id] === page) {
        page.updated = time
        const recorded = b.pages?.[page.id]
        if (recorded) recorded.updated = time
        else b = editDelta(before, after, ids)
      }
      const a = editDelta(after, before, ids)
      push(undo, { a, b, host, group, time, ids, marks })
      return true
    },
  }
}

export function historyUpload(stack: HistoryEntry[], id: string, result: UploadResult, stamp: number) {
  const uploaded = new Map([[id, result]])
  for (const entry of stack) {
    for (const { pages } of [entry.a, entry.b]) {
      if (!pages) continue
      const present: Notebook['pages'] = {}
      for (const [key, page] of Object.entries(pages)) if (page) present[key] = page
      for (const { p } of applyUploads({ pages: present }, uploaded)) p.updated = stamp
    }
  }
}

function fieldsEditable(info: State, db: string, before?: Page | null, after?: Page | null) {
  for (const col of info.readOnly[db] || []) {
    const value = (page?: Page | null) => col === 'title' ? page?.title : page?.props?.[col]
    if (!same(value(before), value(after))) return false
  }
  return true
}

// A content editor may edit records on the source page itself. A linked
// view can expose the same writable records on another read-only page.
// Secondary tables may participate only through a reverse relation changed by the same edit.
export function canReplayRecords(
  doc: Notebook, access: HistoryAccess, host: Page, entry: HistoryEntry | undefined, redo: boolean,
) {
  if (!entry || entry.host !== host.id || doc.pages[host.id] !== host || host.trash) return false
  const hostRole = access.role(host)
  if (!hostRole || (host.locked && hostRole >= 4)) return false
  const { a, b } = entry
  if ([...Object.keys(a), ...Object.keys(b)].some(key => !['pages', 'dbs', 'page_order'].includes(key))) return false
  const rows = new Set([...Object.keys(a.pages || {}), ...Object.keys(b.pages || {})])
  const sources = new Set([...Object.keys(a.dbs || {}), ...Object.keys(b.dbs || {})])
  const { versions, info } = access
  for (const id of rows) {
    const record = doc.pages[id], prev = a.pages?.[id], next = b.pages?.[id]
    const db = prev?.db || next?.db
    if (!db || prev && prev.db !== db || next && next.db !== db || id === host.id) return false
    if (record ? record.db !== db || !access.canEdit(record) : !redo || prev || versions.pages[id]) return false
    // Non-owners lose access to a trashed record on acknowledgement.
    if (record?.trash && access.role(record) < 5) return false
    if (info.roles[id] === 0 || (versions.pages[id] && info.roles[id] == null)) return false
    if (!fieldsEditable(info, db, prev, next)) return false
    sources.add(db)
  }
  const id = [...sources].find(key => host.blocks.some(block => block.type === 'database' && block.db === key &&
    (block.linked || (hostRole === 3 && doc.dbs[key]?.page === host.id))))
  if (!id) return false
  const db = doc.dbs[id], role = info.dbRoles[id] ?? 0
  if (!db || db.trash || role < 3) return false
  for (const target of sources) {
    if (target === id) continue
    const other = doc.dbs[target]
    if (!other || other.trash || !(info.dbRoles[target] >= 3) || a.dbs?.[target] || b.dbs?.[target]) return false
    const owner = doc.pages[other.page]
    if (!owner || owner.locked && (access.role(owner) >= 4 || info.pageLocks?.[owner.id])) return false
    for (const key of rows) {
      const before = a.pages?.[key], after = b.pages?.[key]
      if ((before?.db || after?.db) !== target) continue
      if (!before || !after || !same({...before,props:null,updated:0}, {...after,props:null,updated:0})) return false
      for (const col of new Set([...Object.keys(before.props), ...Object.keys(after.props)])) {
        if (same(before.props[col], after.props[col])) continue
        const mirror: Data | undefined = other.columns.find((c: Data) => c.id === col && c.type === 'relation' && c.target === id)
        if (typeof mirror?.mirror !== "string" || !db.columns.some((c: Data) => c.id === mirror.mirror && c.target === target && c.mirror === col)) return false
        const links = (page: Page | undefined, field: string): string[] => {
          const value = page?.props[field]
          return Array.isArray(value) ? value : []
        }
        const oldIds = new Set(links(before,col)), newIds = new Set(links(after,col))
        for (const row of new Set([...oldIds,...newIds])) {
          if (oldIds.has(row) === newIds.has(row)) continue
          if (!rows.has(row) || links(a.pages?.[row] ?? undefined,mirror.mirror).includes(key) !== oldIds.has(row) ||
              links(b.pages?.[row] ?? undefined,mirror.mirror).includes(key) !== newIds.has(row)) return false
        }
      }
    }
  }
  const source = doc.pages[db.page]
  if (source?.locked && (access.role(source) >= 4 || access.info.pageLocks?.[source.id])) return false
  const prior = a.dbs?.[id], next = b.dbs?.[id]
  if (!prior && !next) return true
  // Trashing a saved insertion retains its number and ordering.
  if (!prior && next) return rows.size > 0 && same(db, next)
  if ((db.locked && role < 5) || !prior || !next) return false
  const shape = (item: Data) => ({ ...item, order: [], seq: 0 })
  return same(shape(prior), shape(next))
}

// Splitting a previously joined paragraph must not strand a peer's new
// suffix on the left. Refuse an ambiguous undo without changing either block.
function checkRestoredParagraphs(joined: Page, split: Page, live: Page) {
  if (split.blocks.length <= joined.blocks.length) return
  const original = new Map(joined.blocks.map(block => [block.id, block]))
  for (let i = 1; i < split.blocks.length; i++) {
    const left = split.blocks[i - 1], right = split.blocks[i]
    if (!right.html || original.has(right.id)) continue
    const combined = original.get(left.id)
    if (!combined || combined.html !== (left.html || '') + right.html) continue
    const current = live.blocks.find(block => block.id === left.id)
    if (current && !current.html?.endsWith(right.html)) throw Error('其他人也改动了这里，已保留共享内容。')
  }
}

// Validate the complete patch before installing any of it. Unrelated locked
// pages can share a workspace with the affected pages. A record also depends
// on the current source lock, independent of which linked view was edited.
function checkReplayAccess(doc: Notebook, result: Notebook, access: HistoryAccess, entry: HistoryEntry) {
  const { info, versions } = access
  const { a, b } = entry
  const deny = () => { throw Error('访问权限已变化，未应用此次修改') }
  const database = (id: string, structural: boolean) => {
    const db = doc.dbs[id]
    const role = info.dbRoles[id] ?? (versions.dbs[id] ? 0 : 5)
    // An individual record grant can permit editing a row in a view-only
    // database. Changing order, schema or adding rows still needs DB access.
    if (role < (structural ? 3 : 1) || (!db && versions.dbs[id])) deny()
    if (!db) return // Restoring an uncommitted addition.
    const source = doc.pages[db.page]
    if (!source || source.locked && (access.role(source) >= 4 || info.pageLocks?.[source.id])) deny()
    if (!structural) return
    const next = result.dbs[id]
    if (db.locked && role < 5 || next && db.page !== next.page) deny()
    if (role < 4 || info.public || info.schemaLocked[id]) {
      const shape = (value: Data) => ({ ...value, order: [], seq: 0 })
      if (!next || !same(shape(db), shape(next))) deny()
    }
  }
  const pages = entry.ids ?? new Set([...Object.keys(a.pages || {}), ...Object.keys(b.pages || {})])
  for (const id of pages) {
    const page = doc.pages[id], next = result.pages[id]
    if (info.roles[id] === 0 || page && !access.canEdit(page)) deny()
    if (!page && next && versions.pages[id]) throw Error('页面已从工作区移除')
    if (page && next && !page.db && page.parent !== next.parent && access.role(page) < 5) deny()
    const db = page?.db || next?.db
    if (db) {
      database(db, !page)
      if (!fieldsEditable(info, db, page, next)) deny()
    }
  }
  if (entry.ids) return
  for (const id of new Set([...Object.keys(a.dbs || {}), ...Object.keys(b.dbs || {})])) {
    if (!same(doc.dbs[id], result.dbs[id])) database(id, true)
  }
}

export function replayEdit(
  doc: Notebook, access: HistoryAccess, entry: HistoryEntry, redo: boolean, pending?: Changes,
) {
  const { a, b, ids } = entry
  const current = projection(doc, ids)
  const expected: Notebook = clone(current), desired: Notebook = clone(current)
  applyChanges(expected, redo ? a : b)
  applyChanges(desired, redo ? b : a)
  if (!redo) {
    for (const kind of kinds) {
      for (const id of Object.keys(a[kind] || {})) {
        if (a[kind]?.[id] === null && !same(expected[kind][id], doc[kind][id]))
          throw Error('新增内容已被更新，无法直接撤销')
      }
    }
    for (const id of Object.keys(a.pages || {})) {
      if (expected.pages[id] && desired.pages[id] && current.pages[id])
        checkRestoredParagraphs(expected.pages[id], desired.pages[id], current.pages[id])
    }
    softUndo(expected, desired, a, (kind, id) => !!(access.versions[kind][id] || pending?.[kind]?.[id]))
  }
  const result = reconcile(expected, desired, current)
  const selection = historySelection(entry.marks, redo)
  if (selection) {
    selection.from = rebaseMark(selection.from, expected, current)
    selection.to = rebaseMark(selection.to, desired, result)
  }
  checkReplayAccess(doc, result, access, entry)
  validateDoc(result)
  if (!redo) entry.a = editDelta(expected, desired, ids)
  if (!ids) return { doc: result, selection }
  for (const id of ids) {
    const page = result.pages[id]
    if (page) doc.pages[id] = page
    else delete doc.pages[id]
    if (page?.db) invalidateDB(doc.dbs[page.db], doc)
  }
  return { doc, selection }
}
