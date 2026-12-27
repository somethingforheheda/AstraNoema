import { S } from '../public/state.js'
import { ancestors, trashed } from '../public/model.js'
import { collectMedia } from '../public/storage.js'
import type { Notebook, Page } from './net'

export function readablePage(id: string, doc: Notebook = S.doc) {
  const page = doc?.pages[id]
  const team = S.team
  return page && !team.ended && team.role(page) && !trashed(doc, page) ? page : undefined
}

// Scan this page only. Linked pages, database records and remote embeds keep
// their own separate permissions and are never followed by manual prefetch.
export function attachments(page: Page) {
  return [...collectMedia(page).keys()].filter((id) => /^[a-f0-9]{64}$/.test(id)).sort()
}

export function sameFiles(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, i) => id === right[i])
}

// Keep only identifiers while the browser is waiting for the idle sweep.
// A first HTTP range can be on the wire before there is any catalog row.
export type RemovedSources = { files: Set<string>; branches: Set<string> }
export async function removedSources(old: (Page | undefined)[], live: () => boolean) {
  const pending: RemovedSources = { files: new Set(), branches: new Set() }
  let until = performance.now() + 5
  for (const page of old) {
    if (performance.now() >= until) {
      await yieldFrame()
      if (!live()) return
      until = performance.now() + 5
    }
    const doc = S.base
    if (!doc) return
    if (!page || page.trash) continue
    const next = doc.pages[page.id]
    const hidden = !next || next.trash || (page.parent !== next.parent && trashed(doc, next))
    if (hidden) pending.branches.add(page.id)
    const before = attachments(page)
    if (!before.length) continue
    const remaining = new Set(hidden ? [] : attachments(next))
    for (const id of before) if (!remaining.has(id)) pending.files.add(id)
  }
  return pending
}

const yieldFrame = () =>
  new Promise<void>((resolve) => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 350 })
    else setTimeout(resolve, 16)
  })

// Sweep confirmed data in slices without cloning the notebook. Stopping
// early when all cached assets are accounted for avoids work on large pages.
export async function referenced(
  ids: Set<string>,
  live: () => boolean,
  branches: ReadonlySet<string>,
): Promise<string[] | undefined> {
  const doc = S.base
  if (!doc) return
  if (!ids.size && !branches.size) return []
  const found = new Set<string>()
  const rev = S.rev
  let until = performance.now() + 5
  for (const id of Object.keys(doc.pages)) {
    if (performance.now() >= until) {
      await yieldFrame()
      if (!live() || rev !== S.rev || doc !== S.base) return
      until = performance.now() + 5
    }
    const page = doc.pages[id]
    if (!page || page.trash) continue
    const files = attachments(page)
    if (!files.length) continue
    // Descendants may be implicit trash. Remember earlier live references
    // too, since a shared file can appear before its hidden copy in the scan.
    if (branches.size && ancestors(doc, page.parent).some((p) => branches.has(p.id)) && trashed(doc, page)) {
      for (const id of files) ids.add(id)
    } else if (S.team.role(page) && !trashed(doc, page)) {
      for (const id of files) if (branches.size || ids.has(id)) found.add(id)
    }
    if (!branches.size && found.size === ids.size) break
  }
  return live() && rev === S.rev && doc === S.base ? [...ids].filter((id) => found.has(id)) : undefined
}
