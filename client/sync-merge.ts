import { isRecord as record } from './values'
import * as Y from 'yjs'
import { blockSubtreeEnd, clone, same, uid } from '../public/model.js'
import { plain } from '../public/rich.js'
import { mergeChanges } from '../public/storage.js'
import type { Block, Notebook, Page } from './net'
import type { Changes, Snapshot } from './sync-contract'

function minimalDiff(a: string, b: string) {
  let l = 0,
    r = 0
  while (l < a.length && a[l] === b[l]) l++
  while (r < a.length - l && r < b.length - l && a[a.length - r - 1] === b[b.length - r - 1]) r++
  if (l && /[\ud800-\udbff]/.test(a[l - 1])) l--
  if (r && /[\udc00-\udfff]/.test(a[a.length - r])) r--
  return { l, r }
}
// A prefix and a suffix can arrive in the same update. Prefer a unique
// unchanged context around the caret over replacing the whole middle.
function nearbyOffset(before: string, after: string, pos: number) {
  const start = Math.max(0, pos - 10)
  const context = before.slice(start, pos + 10)
  if (!context || before.indexOf(context) !== start || before.lastIndexOf(context) !== start) return
  const index = after.indexOf(context)
  if (index >= 0 && index === after.lastIndexOf(context)) return index + pos - start
}
// Mapping the visible caret and rebasing historical selections both use
// the same Unicode-safe changed region, with distinct fallback behavior.
export function caretAfterMerge(before: string, after: string, index: number) {
  const anchored = nearbyOffset(before, after, index)
  if (anchored !== undefined) return anchored
  const doc = new Y.Doc()
  try {
    const text = doc.getText('body')
    text.insert(0, before)
    const relative = Y.createRelativePositionFromTypeIndex(text, index, -1)
    const { l, r } = minimalDiff(before, after)
    text.delete(l, before.length - l - r)
    text.insert(l, after.slice(l, after.length - r))
    return Y.createAbsolutePositionFromRelativePosition(relative, doc)?.index ?? index
  } finally {
    doc.destroy()
  }
}

// History positions refer to the text captured when the user typed. Move
// both endpoints past independent edits without changing the saved marks.
export function rebaseMark(mark: import('./sync-history').TypingMarks['before'], original: Pick<Notebook, 'pages'>, live: Pick<Notebook, 'pages'>) {
  const field = (doc: Pick<Notebook, 'pages'>) => {
    const page = doc.pages[mark.page]
    return mark.bid ? page?.blocks.find((b: Block) => b.id === mark.bid)?.html : page?.title
  }
  const a = field(original), b = field(live)
  if (a === b || typeof a !== 'string' || typeof b !== 'string') return mark
  const before = mark.bid ? plain(a) : a
  const after = mark.bid ? plain(b) : b
  const { l, r } = minimalDiff(before, after)
  const shift = (pos: number) => {
    const anchored = nearbyOffset(before, after, pos)
    if (anchored !== undefined) return anchored
    return pos < l ? pos : pos >= before.length - r ? pos + after.length - before.length : l
  }
  return { ...mark, anchor: shift(mark.anchor), focus: shift(mark.focus) }
}

// Undo uses only the local edit, and refuses to overwrite a changed region.
function rebaseText(from: string, to: string, current: string) {
  const { l, r } = minimalDiff(from, to)
  const removed = from.slice(l, from.length - r),
    added = to.slice(l, to.length - r)
  const right = from.slice(from.length - r, from.length - r + 10),
    left = from.slice(Math.max(0, l - 10), l)
  const match = left + removed + right,
    offset = current.indexOf(match)
  if (!match || offset < 0) return
  // Test both versions. A collaborator can delete all but one occurrence,
  // leaving a unique match that now points to the wrong location.
  const origin = l - left.length
  if (from.indexOf(match) !== origin || from.indexOf(match, origin + 1) !== -1 ||
      current.indexOf(match, offset + 1) !== -1) {
    // A fill-in line can end in many identical characters. Only widen the
    // anchor when the entire original is still unique and a peer added text
    // solely on the opposite side of the edit. Never pick a repeated span.
    const extra = current.length - from.length
    if (extra > 0 && l && current.endsWith(from) && current.indexOf(from) === extra)
      return current.slice(0, extra) + to
    if (extra > 0 && r && current.startsWith(from) && current.indexOf(from, 1) === -1)
      return to + current.slice(from.length)
    return
  }
  return current.slice(0, offset) + left + added + right + current.slice(offset + match.length)
}


// Arrays in mergeChanges paths are indexed by stable block ID, never by
// position. Resolve only the row whose text is contested.
function at(root: unknown, path: string[]) {
  let value = root
  for (let i = 0; i < path.length; i++) {
    const key = path[i]
    if (key === 'items' && Array.isArray(value)) {
      const id = path[++i]
      value = value.find(item => record(item) && item.id === id)
    } else if (record(value) && Object.hasOwn(value, key)) value = value[key]
    else return
  }
  return record(value) ? value : undefined
}

function resolveText(path: string, from: object, to: object, current: object, merged: object) {
  const keys = path.split('.')
  const field = keys.pop()
  if (field !== 'html' && field !== 'title') return false
  const start = at(from, keys)?.[field], end = at(to, keys)?.[field], now = at(current, keys)?.[field]
  const target = at(merged, keys)
  if (!target || typeof start !== 'string' || typeof end !== 'string' || typeof now !== 'string') return false
  const replacement = rebaseText(start, end, now)
  if (replacement === undefined) return false
  target[field] = replacement
  return true
}

// Automatic replay must be atomic. Only the explicit comparison dialog can
// request a partial merge and the remaining conflict paths.
export function reconcile<T extends object>(from: T, to: T, current: T, unresolved?: Set<string>): T {
  const { doc, conflicts } = mergeChanges(from, to, current)
  for (const path of conflicts) {
    if (resolveText(path, from, to, current, doc)) continue
    if (!unresolved) throw Error('其他人也改动了这里，已保留共享内容。')
    unresolved.add(path)
  }
  return doc
}

type Collection = 'pages' | 'dbs'
export type SyncItem = Notebook[Collection][string]
export function cellGrid(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every(row => Array.isArray(row) && row.every(cell => typeof cell === 'string'))
}

export type ConflictChoices = {
  local: SyncItem
  remote: SyncItem
  both?: SyncItem
  cells?: { block: number; row: number; column: number }[]
}

export function conflictChoices(k: Collection, previous: SyncItem, live: SyncItem, server: SyncItem): ConflictChoices {
  const whole = { local: live, remote: server }
  if (k !== 'pages' || live.database || server.database) return whole
  const base = { item: previous }, mine = { item: live }, theirs = { item: server }
  const unresolved = new Set<string>()
  const local = reconcile(base, mine, theirs, unresolved).item
  if (!unresolved.size) return { local, remote: local }

  // Duplicate only unresolved rich text. References, attachment ownership and
  // competing structural edits require an explicit choice between versions.
  if (Array.isArray(local.blocks) && Array.isArray(server.blocks)) {
    const peer = new Map<string, Block>(server.blocks.map((b: Block) => [b.id, b]))
    const ids = new Set(local.blocks.map((b: Block) => b.id))
    const remote = { ...local, blocks: [...local.blocks] }
    const both = { ...local, blocks: [...local.blocks] }
    const cells: NonNullable<ConflictChoices['cells']> = []
    const rich = ['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'quote', 'callout', 'code']
    // Walking backwards puts child copies inside the original subtree before
    // inserting the parent's sibling. Existing comments keep their shared ID.
    for (let i = local.blocks.length - 1; i >= 0; i--) {
      const b: Block = local.blocks[i], shared = peer.get(b.id)
      const prefix = 'item.blocks.items.' + b.id
      if (b.type === 'table' && shared?.type === b.type && cellGrid(b.cells) && cellGrid(shared.cells)) {
        // Each choice keeps the independent cell edits from both writers.
        // Structural conflicts lack coordinates and still require a full review.
        const grid = b.cells.map(row => row.slice())
        for (const key of unresolved) {
          if (!key.startsWith(prefix + '.cells.')) continue
          const position = key.slice(prefix.length + 7)
          if (!/^\d+\.\d+$/.test(position)) continue
          const [row, column] = position.split('.').map(Number)
          const value = shared.cells[row]?.[column]
          if (typeof value !== 'string' || typeof grid[row]?.[column] !== 'string') continue
          grid[row][column] = value
          cells.push({ block: i, row, column })
          unresolved.delete(key)
        }
        remote.blocks[i] = { ...b, cells: grid }
        continue
      }
      const path = prefix + '.html'
      if (!unresolved.has(path) || shared?.type !== b.type || !rich.includes(b.type) ||
          b.db || b.page || b.media || b.linked || b.views || b.cells ||
          typeof b.html !== 'string' || typeof shared.html !== 'string') continue
      unresolved.delete(path)
      remote.blocks[i] = both.blocks[i] = { ...b, html: shared.html }
      let id = uid()
      while (ids.has(id)) id = uid()
      ids.add(id)
      both.blocks.splice(blockSubtreeEnd(both.blocks, i), 0, { ...b, id })
    }
    if (!unresolved.size) {
      if (!cells.length) return { local, remote, both }
      // Show both complete versions when prose is disputed as well.
      return both.blocks.length === local.blocks.length ? { local, remote, cells } : { local, remote }
    }
  }
  return whole
}

function applyRows<T>(target: Record<string, T>, rows: Record<string, T | null> | undefined) {
  if (!rows) return
  for (const [id, item] of Object.entries(rows)) {
    if (item === null) delete target[id]
    else target[id] = clone(item)
  }
}

export function applyChanges(doc: Notebook, delta: Changes) {
  applyRows(doc.pages, delta.pages)
  applyRows(doc.dbs, delta.dbs)
  if (delta.page_order) {
    const order = new Set([...delta.page_order, ...Object.keys(doc.pages)])
    doc.pages = Object.fromEntries([...order].filter(id => Object.hasOwn(doc.pages, id)).map(id => [id, doc.pages[id]]))
  }
  if (delta.name !== undefined) doc.name = delta.name
  if (delta.home !== undefined) doc.home = delta.home
  if (delta.favorites !== undefined) doc.favorites = [...delta.favorites]
}

type MergePolicy = {
  dirty: boolean
  reset: boolean
  fullSync: boolean
  revoked: ReadonlySet<string>
  restricted: ReadonlySet<string>
}
export function touchesRestrictedContent(
  id: string, page: Page | undefined, { revoked, restricted }: Pick<MergePolicy, 'revoked' | 'restricted'>,
) {
  return revoked.has(id) || restricted.has(id) ||
    !!(page?.db && restricted.has(page.db)) || !!page?.blocks.some(block =>
      (block.db && restricted.has(block.db)) || (block.page && revoked.has(block.page)) ||
      (revoked.size > 0 && block.html && Array.from(block.html.matchAll(/(?:#\/|data-ref=")([\w-]+)/g), m => m[1])
        .some(ref => revoked.has(ref))))
}
type Conflict = { kind: Collection; id: string; previous: SyncItem; live: SyncItem; server: SyncItem }

// The server advances the confirmed baseline even when a second local edit
// wins the three-way merge. Report previous page references to the renderer,
// which can keep a live contenteditable node for text-only changes.
export function mergeProjection(doc: Notebook, base: Notebook, data: Snapshot, sent: Changes, policy: MergePolicy) {
  const affected = new Map<string, Page | undefined>()
  const touchedDbs = new Set<string>()
  const conflicts: Conflict[] = []
  const { fullSync, reset } = policy
  let removed = false, schemaChanged = false, metadataChanged = false
  if (data.full) {
    for (const kind of ['pages', 'dbs'] as const) {
      for (const id of Object.keys(base[kind])) {
        if (Object.hasOwn(data.doc[kind], id)) continue
        const db = kind === 'dbs' ? id : doc.pages[id]?.db
        if (db) touchedDbs.add(db)
        delete base[kind][id]
        delete doc[kind][id]
        removed = true
      }
    }
  }

  function resolve<T extends SyncItem>(kind: Collection, id: string, previous: T | undefined, live: T | undefined, server: T) {
    const page = kind === 'pages' ? doc.pages[id] : undefined
    const overwrite = fullSync && (reset || touchesRestrictedContent(id, page, policy))
    if ((!overwrite && live && same(previous, server)) || same(live, server)) return
    if (overwrite || !previous || !live || same(previous, live)) return server
    try {
      return reconcile({ item: previous }, { item: live }, { item: server }).item
    } catch {
      conflicts.push({ kind, id, previous, live, server })
    }
  }

  for (const [id, server] of Object.entries(data.doc.pages)) {
    const live = doc.pages[id]
    const next = resolve('pages', id, sent.pages?.[id] || base.pages[id], live, server)
    base.pages[id] = clone(server)
    if (!next) continue
    affected.set(id, live)
    if (live?.db) touchedDbs.add(live.db)
    if (next.db) touchedDbs.add(next.db)
    doc.pages[id] = next
  }
  for (const [id, server] of Object.entries(data.doc.dbs)) {
    const next = resolve('dbs', id, sent.dbs?.[id] || base.dbs[id], doc.dbs[id], server)
    base.dbs[id] = clone(server)
    if (!next) continue
    doc.dbs[id] = next
    schemaChanged = true
    touchedDbs.add(id)
  }

  const dirty = policy.dirty || conflicts.length > 0
  if (data.full) {
    const ids = Object.keys(data.doc.pages)
    base.pages = Object.fromEntries(ids.map(id => [id, base.pages[id]]))
    if (!dirty && ids.length === Object.keys(doc.pages).length)
      doc.pages = Object.fromEntries(ids.map(id => [id, doc.pages[id]]))
  } else if (sent.page_order?.length) {
    // A reorder acknowledgement advances only the baseline. New local moves survive.
    applyChanges(base, { page_order: sent.page_order })
  }

  function update<K extends 'home' | 'favorites' | 'name'>(key: K) {
    const expected = Object.hasOwn(sent, key) ? sent[key] : base[key]
    if (fullSync || !dirty || same(doc[key], expected)) {
      metadataChanged ||= !same(doc[key], data.doc[key])
      doc[key] = clone(data.doc[key])
    }
    base[key] = clone(data.doc[key])
  }
  update('home')
  update('favorites')
  update('name')
  return { affected, touchedDbs, conflicts, removed, schemaChanged, metadataChanged }
}
