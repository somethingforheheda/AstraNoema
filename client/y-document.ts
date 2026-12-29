// Yjs updates for the authorized page projection. Each committed revision is
// a checkpoint. An old client, an AI edit and a restored snapshot therefore
// have the same starting state without ever receiving historical tombstones.
import * as Y from 'yjs'
import type { Block, Page, IDMap, Version } from './net'
import { isId, type Commit } from './sync-contract'
import { isRecord } from './values'

const SEED = 1
const MAX_FIELDS = 4096
const MAX_WIRE = 8 * 1024 * 1024
type TextEdit = { continue?: true; client: number; at: number; remove: number; insert: string; update: string }
type PageUpdate = {
  base: number
  text: Record<string, TextEdit>
  fields?: { client: number; values: Record<string, string>; update: string }
}
type WirePage = Page | null | { yjs: 1 }
export type YCommit = Omit<Commit, 'delta'> & {
  delta: Omit<Commit['delta'], 'pages'> & { pages?: IDMap<WirePage> }
  yjs?: Record<string, PageUpdate>
}

function encode(bytes: Uint8Array) {
  let data = ''
  for (let i = 0; i < bytes.length; i += 16384)
    data += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(data)
}

type Leaves = Map<string, Y.Doc>

// Per-session native replicas for recently edited text, fenced by both page
// revision and workspace permissions. No grant or prior text crosses a reset.
export class ActiveDocuments {
  private pages = new Map<string, { revision: number; leaves: Leaves }>()
  private access?: number
  read(id: string, revision: number, access: number) {
    if (this.access !== access) this.clear()
    this.access = access
    const item = this.pages.get(id)
    if (item?.revision === revision) return item.leaves
  }
  replace(id: string, revision: number, leaves: Leaves) {
    this.drop(id)
    if (!leaves.size) return
    if (this.pages.size >= 12) this.drop(this.pages.keys().next().value!)
    this.pages.set(id, { revision, leaves })
  }
  private drop(id: string) {
    this.pages.get(id)?.leaves.forEach(doc => doc.destroy())
    this.pages.delete(id)
  }
  clear() { for (const id of this.pages.keys()) this.drop(id) }
}

function docFor(text: string, previous?: Y.Doc) {
  const doc = new Y.Doc()
  if (previous) {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(previous))
    while (doc.clientID <= SEED || doc.store.clients.has(doc.clientID)) doc.clientID = (doc.clientID + 1) >>> 0
    return doc
  }
  const id = doc.clientID
  const body = doc.getText('body')
  // Only the immutable common ancestor uses this ID. Writers are independent.
  doc.clientID = SEED
  if (text) body.insert(0, text)
  doc.clientID = id <= SEED ? 2 : id
  return doc
}

// Yjs counts UTF-16 units. Never split a surrogate pair at either splice edge.
function textEdit(before: string, after: string, previous?: Y.Doc): TextEdit {
  let at = 0, suffix = 0
  const n = Math.min(before.length, after.length)
  while (at < n && before[at] === after[at]) at++
  if (at && /[\ud800-\udbff]/.test(before[at - 1])) at--
  while (suffix < n - at && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  if (suffix && /[\udc00-\udfff]/.test(before[before.length - suffix])) suffix--
  const insert = after.slice(at, after.length - suffix)
  const remove = before.length - at - suffix
  // Multi-span deletion can have several equally valid delete-set orders.
  // Start a fresh checkpoint in that case for deterministic wire validation.
  const reuse = previous && remove <= 1 && previous.getText('body').toString() === before
  const doc = docFor(before, reuse ? previous : undefined)
  try {
    let delta: Uint8Array | undefined
    doc.once('update', (bytes: Uint8Array) => { delta = bytes })
    const body = doc.getText('body')
    doc.transact(() => {
      if (remove) body.delete(at, remove)
      if (insert) body.insert(at, insert)
    })
    // Splice witnesses let the service verify a canonical update without
    // handing an arbitrary network buffer to a CRDT decoder.
    if (!delta) throw Error('未生成文档更新')
    return { client: doc.clientID, at, remove, insert, update: encode(delta), ...(reuse ? { continue: true } : {}) }
  } finally { doc.destroy() }
}

function sameFields(a: Block, b: Block) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k =>
    k === 'html' || a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]))
}

function pageUpdate(before: Page, after: Page, base: number, leaves?: Leaves): PageUpdate | undefined {
  const text: Record<string, TextEdit> = Object.create(null)
  const values: Record<string, string> = Object.create(null)
  if (before.title !== after.title) text.title = textEdit(before.title, after.title, leaves?.get('title'))
  const fields = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of fields) {
    if (key === 'blocks' || key === 'title' || key === 'id') continue
    const value = JSON.stringify(after[key])
    if (value !== JSON.stringify(before[key])) {
      if (!isId(key)) return
      values['p:' + key] = value ?? ''
    }
  }
  const ordered = before.blocks.length === after.blocks.length &&
    after.blocks.every((b, i) => b.id === before.blocks[i].id)
  const old = ordered ? undefined : new Map(before.blocks.map(b => [b.id, b]))
  if (!ordered) {
    // Enter on a long page changes one interval, even with thousands of siblings.
    const a = before.blocks, b = after.blocks
    let at = 0, tail = 0
    const overlap = Math.min(a.length, b.length)
    while (at < overlap && a[at].id === b[at].id) at++
    while (tail < overlap - at && a[a.length - tail - 1].id === b[b.length - tail - 1].id) tail++
    values.order = JSON.stringify({ at, remove: a.length - at - tail, insert: b.slice(at, b.length - tail).map(x => x.id) })
  }
  for (let i = 0; i < after.blocks.length; i++) {
    const b = after.blocks[i]
    const prev = old ? old.get(b.id) : before.blocks[i]
    const key = 'b:' + b.id
    if (!prev || !sameFields(prev, b) || typeof prev.html !== typeof b.html)
      values[key] = JSON.stringify(b)
    else if (prev.html !== b.html) text[key] = textEdit(prev.html, b.html, leaves?.get(key))
  }
  const count = Object.keys(values).length
  if (count + Object.keys(text).length > MAX_FIELDS) return
  const patch: PageUpdate = { base, text }
  if (count) {
    const doc = new Y.Doc()
    try {
      if (doc.clientID <= SEED) doc.clientID = 2
      const changes = doc.getMap<string>('fields')
      doc.transact(() => { for (const [k, v] of Object.entries(values)) changes.set(k, v) })
      patch.fields = { client: doc.clientID, values, update: encode(Y.encodeStateAsUpdate(doc)) }
    } finally { doc.destroy() }
  } else if (!Object.keys(text).length) return
  return patch
}

// Do not mutate the detached full delta: recovery, local undo and three-way
// merge still need it while the HTTP request (including retries) is pending.
export function encodeCommit(body: Commit, baseline: IDMap<Page>, sessions?: ActiveDocuments): YCommit {
  if (!body.delta.pages) return body
  const pages: IDMap<WirePage> = { ...body.delta.pages }
  const yjs: Record<string, PageUpdate> = Object.create(null)
  for (const [id, page] of Object.entries(body.delta.pages)) {
    const version = body.versions.pages[id]
    const base = baseline[id]
    if (!page || !base || !version || !isId(id)) continue
    const patch = pageUpdate(base, page, version, sessions?.read(id, version, body.access))
    if (!patch || JSON.stringify(patch).length > MAX_WIRE) continue
    yjs[id] = patch
    // Legacy servers must reject this request, never acknowledge an empty delta.
    pages[id] = { yjs: 1 }
  }
  if (!Object.keys(yjs).length || Object.keys(yjs).length > 128) return body
  const result = { ...body, delta: { ...body.delta, pages }, yjs }
  const json = JSON.stringify(result)
  // The service caps UTF-8 bytes. Avoid allocating another buffer on small edits.
  return json.length <= MAX_WIRE / 3 ||
    (json.length <= MAX_WIRE && new TextEncoder().encode(json).length <= MAX_WIRE) ? result : body
}

function apply(doc: Y.Doc, update: unknown) {
  if (typeof update !== 'string' || update.length > MAX_WIRE) throw Error('无效的文档更新')
  Y.applyUpdate(doc, Uint8Array.from(atob(update), c => c.charCodeAt(0)))
  if (doc.store.pendingStructs || doc.store.pendingDs) throw Error('缺少文档更新')
}

function decodePage(page: Page, patch: Record<string, unknown>, previous: Leaves | undefined, leaves: Leaves) {
  const next = { ...page }
  const blocks = new Map(page.blocks.map(b => [b.id, b]))
  let order: string[] | undefined
  if (patch.fields) {
    const doc = new Y.Doc()
    try {
      const changes = doc.getMap<string>('fields')
      apply(doc, patch.fields)
      for (const [key, value] of changes) {
        if (typeof value !== 'string') throw Error('无效字段')
        if (key === 'order') {
          const { at, remove, insert } = JSON.parse(value)
          const ids = page.blocks.map(b => b.id)
          if (!Number.isSafeInteger(at) || !Number.isSafeInteger(remove) || at < 0 || remove < 0 ||
              at + remove > ids.length || !Array.isArray(insert) || !insert.every(isId)) throw Error('无效块顺序')
          order = ids.slice(0, at).concat(insert, ids.slice(at + remove))
          if (new Set(order).size !== order.length) throw Error('重复内容块')
        } else if (key.startsWith('b:')) {
          const b = JSON.parse(value)
          if (!isRecord(b) || !isId(b.id) || b.id !== key.slice(2)) throw Error('无效块')
          blocks.set(b.id, b as Block)
        } else if (key.startsWith('p:') && isId(key.slice(2)) && !['id','blocks','title'].includes(key.slice(2))) {
          if (value === '') delete next[key.slice(2)]
          else next[key.slice(2)] = JSON.parse(value)
        } else throw Error('无效页面属性')
      }
    } finally { doc.destroy() }
  }
  if (!isRecord(patch.text)) throw Error('无效正文更新')
  for (const [key, update] of Object.entries(patch.text)) {
    const block = key.startsWith('b:') ? blocks.get(key.slice(2)) : undefined
    const before = key === 'title' ? next.title : block?.html
    if (typeof before !== 'string') throw Error('正文基线已改变')
    const chained = isRecord(patch.continued) && patch.continued[key] === true
    const prior = chained ? previous?.get(key) : undefined
    if (chained && prior?.getText('body').toString() !== before) throw Error('正文需要重新同步')
    const doc = docFor(before, prior)
    try {
      apply(doc, update)
      const html = doc.getText('body').toString()
      if (block) blocks.set(block.id, { ...block, html })
      else next.title = html
      if (isRecord(patch.retain) && patch.retain[key] === true) leaves.set(key, doc)
    } finally { if (!leaves.has(key)) doc.destroy() }
  }
  next.blocks = (order ?? [...blocks.keys()]).map(id => {
    const block = blocks.get(id)
    if (!block) throw Error('缺少内容块')
    return block
  })
  return next
}

export function expandUpdates(packet: unknown, pages: IDMap<Page>, versions: Version, access: number, sessions?: ActiveDocuments, deferred?: (id:string) => boolean) {
  if (isRecord(packet) && packet.full) sessions?.clear()
  if (!isRecord(packet) || !packet.yjs) return packet
  if (packet.full !== false || access !== packet.access || !isRecord(packet.yjs) ||
      !isRecord(packet.doc) || !isRecord(packet.doc.pages)) throw Error('文档同步范围已变化')
  const expanded = { ...packet.doc.pages }
  for (const [id, patch] of Object.entries(packet.yjs)) {
    if (!isId(id) || !isRecord(patch) || !pages[id] || deferred?.(id) || Object.hasOwn(expanded, id) ||
        versions.pages[id] !== patch.base) throw Error('文档基线已改变')
    const leaves: Leaves = new Map()
    expanded[id] = decodePage(pages[id], patch, sessions?.read(id, versions.pages[id], access), leaves)
    if (sessions && isRecord(packet.versions) && isRecord(packet.versions.pages) && typeof packet.versions.pages[id] === 'number')
      sessions.replace(id, packet.versions.pages[id], leaves)
    else leaves.forEach(doc => doc.destroy())
  }
  const { yjs: _, ...rest } = packet
  return { ...rest, doc: { ...packet.doc, pages: expanded } }
}
