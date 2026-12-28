import type { Block, Notebook, Page, State, Version } from './net'
import type { Changes, CreateInSpace, FullSnapshot } from './sync-contract'
import { plain } from '../public/rich.js'

export function hasSpaceCreateAccess(info: Pick<State, 'canCreate' | 'spaces'>, spaceId: string) {
  return Boolean(
    info.canCreate &&
    Array.isArray(info.spaces) &&
    info.spaces.some((space) => space.id === spaceId && space.kind === 'space' && space.role >= 4),
  )
}
// Follow ownership only. A reference to another page or another
// database's linked view never makes it part of this new branch.
export function collectUncommittedSubtree(doc: Notebook, base: Notebook, roots: Iterable<string>) {
  const pages = new Set<string>(), dbs = new Set<string>()
  for (const root of roots) {
    if (Object.hasOwn(doc.pages, root) && !Object.hasOwn(base.pages, root)) pages.add(root)
  }
  const byParent = new Map<string, string[]>(), byOwner = new Map<string, string[]>()
  function child(map: Map<string, string[]>, parent: string, key: string) {
    const items = map.get(parent)
    if (items) items.push(key)
    else map.set(parent, [key])
  }
  for (const [id, db] of Object.entries(doc.dbs)) {
    if (!Object.hasOwn(base.dbs, id)) child(byOwner, db.page, id)
  }
  for (const [id, page] of Object.entries(doc.pages)) {
    if (Object.hasOwn(base.pages, id)) continue
    if (page.parent) child(byParent, page.parent, id)
    if (page.db && !Object.hasOwn(base.dbs, page.db)) {
      const db = doc.dbs[page.db]
      if (db) child(byParent, db.page, id)
    }
  }
  for (const page of pages) {
    for (const db of byOwner.get(page) ?? []) dbs.add(db)
    for (const sub of byParent.get(page) ?? []) pages.add(sub)
  }
  return { pages, dbs }
}

export function queuedCreations(delta: Changes, spaces: ReadonlyMap<string, string>, base: Notebook, versions: Version) {
  const creates: CreateInSpace[] = []
  if (!delta.pages) return creates
  for (const [page, space] of spaces) {
    if (delta.pages[page] && Object.hasOwn(delta.pages, page) &&
        !Object.hasOwn(versions.pages, page) && !Object.hasOwn(base.pages, page))
      creates.push({ page, space })
  }
  return creates
}

export function draftSpaces(creates: CreateInSpace[]): Record<string, string> | undefined {
  return creates.length ? Object.fromEntries(creates.map(({page, space}) => [page, space])) : undefined
}

// Only the outbound delta is mutable. The full draft stays available to
// commit each subsequent root with its own destination.
export function partitionSpaceCommit(delta: Changes, creates: CreateInSpace[]): { createInSpace?: CreateInSpace; deferred: boolean } {
  const pages = delta.pages
  if (!pages || !creates.length) return { deferred: false }
  const [first, ...rest] = creates
  if (!rest.length) return { createInSpace: first, deferred: false }

  // Server commits accept one createInSpace target per request. Hold back any
  // other uncommitted teamspace roots (and items depending on them) for the
  // next commit so a second new teamspace page never lands as a private page.
  const deferredPages = new Set(rest.map((item) => item.page))
  const deferredDbs = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    if (delta.dbs) {
      for (const [dbId, db] of Object.entries(delta.dbs)) {
        if (!deferredDbs.has(dbId) && db && deferredPages.has(db.page)) {
          deferredDbs.add(dbId)
          grew = true
        }
      }
    }
    for (const [pid, page] of Object.entries(pages)) {
      if (pid === first.page || deferredPages.has(pid) || !page) continue
      if (
        (page.parent && deferredPages.has(page.parent)) ||
        (page.db && deferredDbs.has(page.db)) ||
        page.blocks.some((b) => (b.page && deferredPages.has(b.page)) || (b.db && deferredDbs.has(b.db)))
      ) {
        deferredPages.add(pid)
        grew = true
      }
    }
  }
  for (const pid of deferredPages) delete pages[pid]
  if (delta.dbs) {
    for (const dbId of deferredDbs) delete delta.dbs[dbId]
    if (!Object.keys(delta.dbs).length) delete delta.dbs
  }
  if (delta.home && deferredPages.has(delta.home)) delete delta.home
  if (delta.favorites?.some((id) => deferredPages.has(id))) delete delta.favorites
  if (delta.page_order) delete delta.page_order
  return { createInSpace: first, deferred: true }
}

// Only standalone roots from the current local create queue can cross an
// access reset. Extra fields may point to a page, database or attachment.
const pageKeys = new Set(['id', 'parent', 'title', 'created', 'updated', 'icon', 'blocks', 'props', 'full', 'small'])
const blockKeys = new Set(['id', 'type', 'html', 'depth', 'checked'])
const textTypes = new Set(['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'code', 'quote', 'callout'])
const internal = /#\/|\/api\/assets\//i

export function independentTextBlock(block: Block) {
  return textTypes.has(block.type) && Object.keys(block).every(key => blockKeys.has(key)) &&
    !block.html.replace(/<\/?(?:br|b|i|strong|em|s|del|strike|u|code|mark|sub|sup|kbd)>/gi, '').includes('<') &&
    !internal.test(plain(block.html))
}

function independentText(page: Page) {
  return !page.parent && !page.icon && !internal.test(page.title) && !Object.keys(page.props).length &&
    Object.keys(page).every(key => pageKeys.has(key)) &&
    page.blocks.every(independentTextBlock)
}

// Keep ordinary words around a mention, without its rendered label or URL.
// A template is inert. Never insert this markup into a mounted document.
function localWords(page: Page) {
  const parts = [page.title]
  for (const block of page.blocks) {
    if (!textTypes.has(block.type) || block.page || block.db || block.media || !block.html) continue
    let html = block.html
    if (html.includes('<')) {
      const template = document.createElement('template')
      template.innerHTML = html
      for (const item of template.content.querySelectorAll('*')) {
        if (!/^(BR|B|I|STRONG|EM|S|DEL|STRIKE|U|CODE|MARK|SUB|SUP|KBD|SPAN)$/.test(item.tagName) ||
            item.matches('[data-ref], [data-person], [data-bl-private], [contenteditable=false], [hidden]')) item.remove()
      }
      html = template.innerHTML
    }
    parts.push(plain(html))
  }
  return parts.map(line => line.replace(/\S+/g, word => internal.test(word) ? '' : word).trim()).filter(Boolean).join('\n')
}

export function planQueuedSpaceDrafts(
  was: Notebook, base: Notebook, head: FullSnapshot, versions: Version,
  pending: ReadonlyMap<string, string>, rejected?: string, manualOnly = false,
) {
  const pages: Record<string, Page> = {}
  const spaces = new Map<string, string>()
  if (!pending.size || head.public) return { pages, spaces, text: '' }
  const backup: string[] = []
  const local = (id: string, page: Page) => page.id === id && !page.trash && !page.db && !page.template &&
    !Object.hasOwn(base.pages, id) && !Object.hasOwn(versions.pages, id) &&
    !Object.hasOwn(head.doc.pages, id) && !Object.hasOwn(head.versions.pages, id)
  // Follow parentage only among never-synced local pages, never link targets.
  const children = new Map<string, Page[]>()
  for (const [id, page] of Object.entries(was.pages)) {
    if (!page.parent || pending.has(id) || !local(id, page)) continue
    if (!children.has(page.parent)) children.set(page.parent, [])
    children.get(page.parent)!.push(page)
  }
  for (const [id, sid] of pending) {
    const page = was.pages[id]
    if (!page || !local(id, page)) continue
    if (id !== rejected && !manualOnly && hasSpaceCreateAccess(head, sid) && !children.has(id) && independentText(page)) {
      spaces.set(id, sid)
      pages[id] = page
    } else {
      const subtree = [page]
      for (const item of subtree) {
        const text = localWords(item)
        if (text) backup.push(text)
        for (const child of children.get(item.id) || []) subtree.push(child)
      }
    }
  }
  return { pages, spaces, text: backup.join('\n\n---\n\n') }
}
