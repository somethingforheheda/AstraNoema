import type {
  Block,
  Column,
  FileDestination,
  FileDestinationTarget,
  NotebookDoc,
  Page,
  UploadMarker,
  UploadPlacementEntry,
  UploadResult,
} from './types.js'
import { block, uid, trashed, blockSubtreeEnd, column, has } from './model.js'

const FORBIDDEN_IDS = new Set(['__proto__', 'prototype', 'constructor'])

export interface PlaceUploadsOptions {
  target?: string | null
  before?: boolean
}

export interface UploadedBlockRef {
  p: Page
  b: Block & { upload: UploadMarker }
}

// Keep IDs, never a recycled cell or a pre-sync row, across an async transfer.
export function resolveFileDestination(
  doc: NotebookDoc | null | undefined,
  target: FileDestinationTarget | null | undefined,
): FileDestination | undefined {
  if (
    !doc ||
    !target ||
    !doc.dbs ||
    !doc.pages ||
    typeof target.db !== 'string' ||
    typeof target.page !== 'string' ||
    typeof target.col !== 'string' ||
    !Array.isArray(target.rows)
  ) {
    return undefined
  }
  const db = has(doc.dbs, target.db) ? doc.dbs[target.db] : undefined
  if (!db || db.trash) return undefined
  const p = has(doc.pages, target.page) ? doc.pages[target.page] : undefined
  const c = column(db, target.col) as Column | undefined
  const owner = has(doc.pages, db.page) ? doc.pages[db.page] : undefined
  if (!p || trashed(doc, p) || (owner && trashed(doc, owner)) || c?.type !== 'file') return undefined
  const rows: Page[] = []
  for (const id of target.rows) {
    if (typeof id !== 'string' || !has(doc.pages, id)) return undefined
    const r = doc.pages[id]
    if (!r || r.db !== db.id || r.locked || trashed(doc, r)) return undefined
    rows.push(r)
  }
  if (!rows.length) return undefined
  return { db, p, c, rows, owner }
}

// File objects, blob URLs and changing percentages stay in memory, outside the notebook.
export function placeUploads(
  page: Page,
  at: number,
  entries: readonly UploadPlacementEntry[],
  options: PlaceUploadsOptions = {},
): Block | null {
  if (!page || !Array.isArray(page.blocks) || !Array.isArray(entries)) {
    throw Error('上传位置已改变')
  }
  const { target, before = false } = options
  const blocks = page.blocks
  const anchor = blocks[at]
  if (target && (!anchor || anchor.id !== target || entries.length !== 1)) {
    throw Error('上传位置已改变')
  }
  const style: { depth: number; columns?: string | Block[][]; side?: number } = {
    depth: anchor?.depth || 0,
  }
  if (anchor?.columns) {
    style.columns = anchor.columns
    style.side = anchor.side
  }
  const blank = (b: Block | undefined): b is Block => b?.type === 'text' && (!b.html || b.html === '<br>')
  const after = blockSubtreeEnd(blocks, at) as number
  let cursor = before || blank(anchor) ? at : after
  if (target && anchor) {
    const resuming = !!anchor.upload
    anchor.upload = entries[0].marker
    cursor = after
    if (anchor.media || resuming) return null
  } else {
    cursor = Math.max(0, Math.min(blocks.length, cursor))
    const slots = entries.map(({ kind, marker }) => block(kind, '', { ...style, upload: marker }) as Block)
    blocks.splice(cursor, 0, ...slots)
    cursor += slots.length
  }
  const next = blocks[cursor]
  if (blank(next) && next.columns === style.columns && next.side === style.side && (next.depth || 0) === style.depth) {
    return next
  }
  const line = block('text', '', style) as Block
  blocks.splice(cursor, 0, line)
  return line
}

export function uploadEntry(file: unknown, kind: string): UploadPlacementEntry {
  const meta = file && typeof file === 'object' ? (file as { name?: unknown; size?: unknown }) : null
  const name = typeof meta?.name === 'string' ? meta.name : ''
  const size = typeof meta?.size === 'number' && Number.isSafeInteger(meta.size) && meta.size >= 0 ? meta.size : 0
  return { kind, marker: { id: uid() as string, name, size } }
}

// Look up the current block by transfer ID. Its page, object identity or index may have changed.
export function findUploads(
  doc: Pick<NotebookDoc, 'pages'> | null | undefined,
  includeTrash = false,
): UploadedBlockRef[] {
  if (!doc || !doc.pages || typeof doc.pages !== 'object') return []
  const found: UploadedBlockRef[] = []
  for (const p of Object.values(doc.pages)) {
    if (!p || !Array.isArray(p.blocks)) continue
    for (const b of p.blocks) {
      if (b?.upload && typeof b.upload.id === 'string' && b.upload.id.length > 0 && (includeTrash || !trashed(doc, p))) {
        found.push({ p, b: b as Block & { upload: UploadMarker } })
      }
    }
  }
  return found
}

function isValidUploadResult(result: unknown): result is UploadResult {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false
  const r = result as { kind?: unknown; media?: unknown }
  if (typeof r.kind !== 'string' || !r.kind) return false
  if (!r.media || typeof r.media !== 'object' || Array.isArray(r.media)) return false
  const m = r.media as { asset?: unknown; url?: unknown }
  if (m.asset !== undefined) {
    if (typeof m.asset !== 'string' || !m.asset || FORBIDDEN_IDS.has(m.asset)) return false
  }
  if (m.url !== undefined && typeof m.url !== 'string') return false
  return true
}

export function applyUploads(
  doc: Pick<NotebookDoc, 'pages'> | null | undefined,
  results: ReadonlyMap<string, UploadResult> | null | undefined,
): { p: Page; b: Block }[] {
  if (!doc || !results || !results.size) return []
  const updated: { p: Page; b: Block }[] = []
  for (const { p, b } of findUploads(doc, true)) {
    const result = results.get(b.upload.id)
    if (!isValidUploadResult(result)) continue
    b.media = result.media
    b.type = result.kind
    delete (b as Block).upload
    updated.push({ p, b })
  }
  return updated
}
