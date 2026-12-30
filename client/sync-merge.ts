import { isRecord as record } from './values'
import * as Y from 'yjs'
import { blockSubtreeEnd, clone, same, uid, visibleLabel } from '../public/model.js'
import { plain } from '../public/rich.js'
import { mergeChanges } from '../public/storage.js'
import type { Block, Data, Notebook, Page } from './net'
import { isId, type Changes, type Snapshot } from './sync-contract'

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

// The server restores a projected reference by block ID, and within a simple
// table by row and column. Only compare the ordered slots, never their labels.
function privateMarks(html?: string): string {
  if (!html?.includes('data-bl-private')) return ''
  return Array.from(html.matchAll(/<span\b[^>]*\sdata-bl-private=["'](\d+)["']/gi), m => m[1]).join(',')
}

function alignProtectedRefs(candidate: SyncItem, server: SyncItem) {
  if (candidate === server || !Array.isArray(candidate.blocks) || !Array.isArray(server.blocks))
    return { item: candidate, blocked: false }
  const remaining = new Map<string, Block>(server.blocks.map((b: Block) => [b.id, b]))
  let blocked = false, changed = false
  function align(value: string, shared?: string) {
    const slots = privateMarks(shared)
    if (slots === privateMarks(value)) return value
    // The author removed the protected link. Preserve the collaborator's
    // visible text. A newly required slot cannot be reconstructed locally.
    if (!slots) return visibleLabel(value)
    blocked = true
    return value
  }
  const blocks = candidate.blocks.map((b: Block) => {
    const shared = remaining.get(b.id)
    remaining.delete(b.id)
    const html = align(b.html, shared?.html)
    let next = b
    if (html !== b.html) next = { ...next, html }
    const mine = b.type === 'table' && cellGrid(b.cells) ? b.cells : []
    const theirs = shared?.type === 'table' && cellGrid(shared.cells) ? shared.cells : []
    let cells = mine
    for (let r = 0; r < Math.max(mine.length, theirs.length); r++) {
      const row = mine[r] ?? [], other = theirs[r] ?? []
      for (let c = 0; c < Math.max(row.length, other.length); c++) {
        const value = align(row[c], other[c])
        if (value === row[c]) continue
        if (cells === mine) cells = mine.slice()
        if (cells[r] === row) cells[r] = row.slice()
        cells[r][c] = value
      }
    }
    if (cells !== mine) next = { ...next, cells }
    if (next !== b) changed = true
    return next
  })
  for (const b of remaining.values()) {
    if (privateMarks(b.html) || b.type === 'table' && cellGrid(b.cells) &&
        b.cells.some(row => row.some(cell => privateMarks(cell)))) blocked = true
  }
  return { item: changed ? { ...candidate, blocks } : candidate, blocked }
}

export type ConflictChoices = {
  local: SyncItem
  remote: SyncItem
  both?: SyncItem
  cells?: { block: number; row: number; column: number }[]
  localProtected?: boolean
}

export function conflictChoices(k: Collection, previous: SyncItem, live: SyncItem, server: SyncItem): ConflictChoices {
  const finalize = (choices: ConflictChoices): ConflictChoices => {
    if (k !== 'pages') return choices
    const mine = alignProtectedRefs(choices.local, server)
    const shared = alignProtectedRefs(choices.remote, server)
    const combined = choices.both && alignProtectedRefs(choices.both, server)
    const result: ConflictChoices = { ...choices, local: mine.item, remote: shared.blocked ? server : shared.item }
    if (combined?.blocked) delete result.both
    else if (combined) result.both = combined.item
    if (mine.blocked) {
      result.localProtected = true
      // The original cell must keep its reference. Offer an explicit, lossless
      // choice for plain text on a second line in that same simple-table cell.
      if (!shared.blocked && choices.cells?.length && Array.isArray(mine.item.blocks) && Array.isArray(shared.item.blocks)) {
        const both = { ...shared.item, blocks: clone(shared.item.blocks) }
        let added = false
        for (const { block, row, column } of choices.cells) {
          const text = visibleLabel(mine.item.blocks[block].cells[row][column])
          const grid = both.blocks[block].cells
          if (text && text !== grid[row][column]) {
            grid[row][column] = [grid[row][column], text].filter(Boolean).join('<br>')
            added = true
          }
        }
        if (added) result.both = both
      }
    }
    return result
  }
  const whole = { local: live, remote: server }
  if (k !== 'pages' || live.database || server.database) return finalize(whole)
  const base = { item: previous }, mine = { item: live }, theirs = { item: server }
  const unresolved = new Set<string>()
  const local = reconcile(base, mine, theirs, unresolved).item
  if (!unresolved.size) return finalize({ local, remote: local })

  // Duplicate only unresolved rich text. References, attachment ownership and
  // competing structural edits require an explicit choice between versions.
  if (Array.isArray(local.blocks) && Array.isArray(server.blocks)) {
    const peer = new Map<string, Block>(server.blocks.map((b: Block) => [b.id, b]))
    const ids = new Set(local.blocks.map((b: Block) => b.id))
    const remote = { ...local, blocks: [...local.blocks] } as Page
    const sharedPage = server as Page
    let fieldConflict = false
    function takeField(target: Data, source: Data, key: string) {
      if (Object.hasOwn(source, key)) target[key] = source[key]
      else delete target[key]
      fieldConflict = true
    }
    for (const path of unresolved) {
      const field = path.slice('item.'.length)
      if (['title','icon','coverMode','position','font','small','full'].includes(field)) takeField(remote,sharedPage,field)
      else if (/^item\.props\.[\w-]+$/.test(path)) {
        const key = path.slice('item.props.'.length)
        remote.props = { ...remote.props }
        takeField(remote.props,sharedPage.props,key)
      } else continue
      unresolved.delete(path)
    }
    const both = { ...local, blocks: [...local.blocks] }
    const cells: NonNullable<ConflictChoices['cells']> = []
    const rich = ['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'quote', 'callout', 'code']
    // Walking backwards puts child copies inside the original subtree before
    // inserting the parent's sibling. Existing comments keep their shared ID.
    for (let i = local.blocks.length - 1; i >= 0; i--) {
      const b: Block = local.blocks[i], shared = peer.get(b.id)
      const prefix = 'item.blocks.items.' + b.id
      if (shared?.type === b.type) {
        for (const field of ['emoji','checked','color','bg','closed','caption','language','align','width','height','tone']) {
          if (!unresolved.delete(prefix + '.' + field)) continue
          if (remote.blocks[i] === b) remote.blocks[i] = { ...b }
          takeField(remote.blocks[i],shared,field)
        }
      }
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
        remote.blocks[i] = { ...remote.blocks[i], cells: grid }
        continue
      }
      const path = prefix + '.html'
      if (!unresolved.has(path) || shared?.type !== b.type || !rich.includes(b.type) ||
          b.db || b.page || b.media || b.linked || b.views || b.cells ||
          typeof b.html !== 'string' || typeof shared.html !== 'string') continue
      unresolved.delete(path)
      remote.blocks[i] = both.blocks[i] = { ...remote.blocks[i], html: shared.html }
      let id = uid()
      while (ids.has(id)) id = uid()
      ids.add(id)
      // Server-side protected ref placeholders belong only to their original
      // block ID. Keep the shared block's live refs and flatten the new copy.
      both.blocks.splice(blockSubtreeEnd(both.blocks, i), 0, { ...b, id, html: visibleLabel(b.html) })
    }
    if (!unresolved.size) {
      if (fieldConflict) return finalize({local, remote})
      if (!cells.length) return finalize({ local, remote, both })
      // Show both complete versions when prose is disputed as well.
      return finalize(both.blocks.length === local.blocks.length ? { local, remote, cells } : { local, remote })
    }
  }
  return finalize(whole)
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

// Only simultaneous edits to distinct, plain text blocks on an otherwise
// identical page qualify. Leave overlap, structural changes and all replays
// to reconcile(), which also handles conflict paths and nested columns.
const textPageKeys = new Set(['id', 'title', 'parent', 'created', 'icon', 'small', 'full'])
const textTypes = new Set(['text', 'quote', 'bullet', 'number', 'h1', 'h2', 'h3'])
const complexText = /<(?!\/?(?:strong|b|i|u|em|s|del|code|mark|sub|sup|kbd|br)>)|#\/|\/api\/assets\//i

function matchingKeys(a: object, b: object, c: object) {
  const keys = Object.keys(a), left = Object.keys(b), right = Object.keys(c)
  if (keys.length === left.length && keys.length === right.length &&
      keys.every((key, i) => key === left[i] && key === right[i])) return keys
}

function mergeDisjointText(a: Page, b: Page, c: Page): Page | undefined {
  const count = a.blocks.length
  if (count < 512 || b.blocks.length !== count || c.blocks.length !== count || !isId(a.id)) return
  const start = a.updated, local = b.updated, remote = c.updated
  if (typeof start !== 'number' || typeof local !== 'number' || typeof remote !== 'number' ||
      ![start, local, remote].every(v => Number.isSafeInteger(v) && v > 0)) return
  const keys = matchingKeys(a, b, c)
  if (!keys || !keys.every(key => {
    if (key === 'blocks' || key === 'updated') return true
    if (key === 'props') return [a, b, c].every(p => record(p.props) &&
      Object.getPrototypeOf(p.props) === Object.prototype && !Object.keys(p.props).length)
    const value = a[key]
    return textPageKeys.has(key) && Object.is(value, b[key]) && Object.is(value, c[key]) &&
      (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value))
  })) return

  const ids = new Set<string>(), blocks: Block[] = []
  let mine = false, theirs = false
  for (let i = 0; i < count; i++) {
    const old = a.blocks[i], left = b.blocks[i], right = c.blocks[i]
    if (!old || !left || !right || !textTypes.has(old.type) || !isId(old.id) || ids.has(old.id)) return
    ids.add(old.id)
    const fields = matchingKeys(old, left, right)
    if (!fields || !fields.every(k => k === 'html' ||
      ((k === 'id' || k === 'type' || (k === 'depth' && old.depth === 0)) &&
        Object.is(old[k], left[k]) && Object.is(old[k], right[k])))) return
    const l = old.html !== left.html, r = old.html !== right.html
    if ((l && r) || typeof old.html !== 'string' || complexText.test(old.html)) return
    const next = r ? right : left
    if ((l || r) && (old.type.startsWith('h') || typeof next.html !== 'string' ||
        old.html.includes('<') || next.html.includes('<') || complexText.test(next.html))) return
    mine ||= l
    theirs ||= r
    blocks.push(next)
  }
  if (!mine || !theirs) return
  // The generic merger takes a one-sided change before comparing timestamps.
  // Clone the selected blocks as a single graph, keeping the page's null
  // prototype and the detached ownership expected by undo and the renderer.
  const updated = local === start ? remote : remote === start ? local : Math.max(local, remote)
  return Object.assign(Object.create(null), clone({ ...a, blocks, updated }))
}

type MergePolicy = {
  textPage?: string
  dirty: boolean
  reset: boolean
  fullSync: boolean
  revoked: ReadonlySet<string>
  restricted: ReadonlySet<string>
}
export function touchesRestrictedContent(
  id: string, page: Page | undefined, { revoked, restricted }: Pick<MergePolicy, 'revoked' | 'restricted'>,
) {
  const referencesRevoked = (html: string) => {
    for (const m of html.matchAll(/(?:#\/|data-ref=")([\w-]+)/g)) if (revoked.has(m[1])) return true
    return false
  }
  return revoked.has(id) || restricted.has(id) ||
    !!(page?.db && restricted.has(page.db)) || !!page?.blocks.some(block =>
      (block.db && restricted.has(block.db)) || (block.page && revoked.has(block.page)) ||
      (revoked.size > 0 && ((block.html && referencesRevoked(block.html)) ||
        (block.type === 'table' && cellGrid(block.cells) && block.cells.some(row => row.some(referencesRevoked))))))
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

  function resolve<T extends SyncItem>(
    kind: Collection, id: string, previous: T | undefined, live: T | undefined, server: T,
    textMerge?: (before: T, mine: T, theirs: T) => T | undefined,
  ) {
    const page = kind === 'pages' ? doc.pages[id] : undefined
    const overwrite = fullSync && (reset || touchesRestrictedContent(id, page, policy))
    if ((!overwrite && live && same(previous, server)) || same(live, server)) return
    if (overwrite || !previous || !live || same(previous, live)) return server
    try {
      return textMerge?.(previous, live, server) ?? reconcile({ item: previous }, { item: live }, { item: server }).item
    } catch {
      conflicts.push({ kind, id, previous, live, server })
    }
  }

  for (const [id, server] of Object.entries(data.doc.pages)) {
    const live = doc.pages[id]
    const pending = sent.pages?.[id]
    const text = policy.textPage === id && policy.dirty && !data.full && !reset && !fullSync &&
      !policy.revoked.size && !policy.restricted.size && !data.duplicate &&
      !!pending && pending.id === id && (data.roles?.[id] ?? 0) >= 4 &&
      !data.pageLocks?.[id] && !data.records?.[id] && !data.aiBlocked?.[id]
    const next = resolve('pages', id, pending || base.pages[id], live, server, text ? mergeDisjointText : undefined)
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
