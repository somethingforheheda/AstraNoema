import { pageSearchText, trashed } from '../public/model.js'
import type { Notebook, Page, Version } from './net'
import { encodePositions, positionLimit } from './search-positions.ts'

// An already normalized single paragraph is itself a position-addressable
// string in the page cache. Duplicating or checksumming all of it would be
// slower and larger than reusing the confirmed string directly.
export function plainText(page: Page) {
  if (page.db || page.blocks?.length !== 1) return
  const b = page.blocks[0]
  const text = b.html
  if (!b.caption && !b.name && !b.url && !b.cells && !b.media?.name && !b.db &&
      typeof text === 'string' && !/[<&\s]/.test(text)) return text
}

// Index only a cached page whose text depends on that one version. Records,
// inline databases and hidden references continue to use the live projection.
export function canIndex(page: Page) {
  if (page.db || page.database || page.template || page.trash || !page.blocks?.length || plainText(page) !== undefined)
    return false
  let size = 0
  for (const block of page.blocks) {
    if (block.db || block.cells || block.html?.includes('data-bl-private') || block.html?.includes('data-ref')) return false
    size += block.html?.length ?? 0
    if (size > positionLimit) return false
  }
  return true
}

export function pagePositions(scope: number, page: Page, version: number, doc?: Notebook) {
  // Optional data must never make a page or its draft unwritable.
  try {
    if (!canIndex(page) || doc && trashed(doc, page)) return
    const text = pageSearchText(doc ?? { pages: {}, dbs: {} }, page)
    return encodePositions(scope, page.id, version, text)
  } catch { return }
}

// Precompute a first checkpoint in short background slices. Never block a
// transaction or a permission replacement on parsing a large collection.
export async function preparePositions(
  scope: number, doc: Notebook, versions: Version, roles: Readonly<Record<string, number>>, live: () => boolean,
) {
  const prepared = new Map<string, string>()
  const ids = Object.keys(doc.pages)
  if (ids.length < 350 || typeof document === 'undefined') return prepared
  let i = 0, budget = 8 * 1024 * 1024
  while (i < ids.length && budget > 0 && !document.hidden) {
    await new Promise<void>(resolve => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 90 })
      else window.setTimeout(resolve, 0)
    })
    if (!live()) break
    const start = performance.now()
    do {
      const id = ids[i++]
      if (!roles[id]) continue
      const hint = pagePositions(scope, doc.pages[id], versions.pages[id], doc)
      if (hint) {
        prepared.set(id, hint)
        budget -= hint.length
      }
    } while (i < ids.length && budget > 0 && performance.now() - start < 4)
  }
  return prepared
}
