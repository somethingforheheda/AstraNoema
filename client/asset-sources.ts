import { S } from '../public/state.js'
import { trashed } from '../public/model.js'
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

const yieldFrame = () =>
  new Promise<void>((resolve) => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 350 })
    else setTimeout(resolve, 16)
  })

// Sweep confirmed data in slices without cloning the notebook. Stopping
// early when all cached assets are accounted for avoids work on large pages.
export async function referenced(ids: Set<string>, live: () => boolean): Promise<string[] | undefined> {
  const doc = S.base
  if (!doc) return
  if (!ids.size) return []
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
    if (!page || page.trash || !S.team.role(page)) continue
    for (const asset of attachments(page)) {
      if (ids.has(asset) && !trashed(doc, page)) found.add(asset)
    }
    if (found.size === ids.size) break
  }
  return live() && rev === S.rev && doc === S.base ? [...found] : undefined
}
