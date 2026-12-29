// Pure conflict planning shared by ordinary edits and atomic teamspace
// creation. Only the Sync adapter is allowed to install a new baseline.
import { same, trashed } from '../public/model.js'
import { reconcile } from './sync-merge'
import type { Notebook, Version } from './net'
import type { Changes, CreateInSpace, FullSnapshot } from './sync-contract'
import { rebasableConflictPageIds } from './sync-session'
import { collectUncommittedSubtree, hasSpaceCreateAccess } from './sync-teamspace'

type Rebase = {
  was: Notebook
  base: Notebook
  head: FullSnapshot
  versions: Version
  changes: Changes
  pending: ReadonlyMap<string, string>
  create?: CreateInSpace
}

export function planPageRebase({ was, base, head, versions, changes, pending, create }: Rebase) {
  // Uncommitted local pages (teamspace, private, or child pages) are submitted
  // alongside any preceding page edit. Rebase only real page conflicts while
  // preserving newly created pages whose destination is still writable.
  let delta = changes
  const added = Object.keys(changes.pages ?? {}).filter(id => changes.pages?.[id] && !Object.hasOwn(base.pages, id))
  const local = added.length ? collectUncommittedSubtree(was, base, added) : undefined
  if (create && (!local?.pages.has(create.page) || pending.get(create.page) !== create.space)) return
  if (local) {
    if (!changes.pages || local.pages.size !== added.length || local.dbs.size || head.public) return
    if (Object.keys(changes).some(key => key !== 'pages' && key !== 'page_order')) return
    if (changes.page_order && (!same(changes.page_order, Object.keys(was.pages)) ||
        !same(changes.page_order.filter(id => !local.pages.has(id)), Object.keys(base.pages)))) return
    for (const id of local.pages) {
      const page = was.pages[id]
      if (!page || page.id !== id || !Object.hasOwn(changes.pages, id) || page.trash || page.db || page.template ||
          Object.hasOwn(versions.pages, id) || Object.hasOwn(head.doc.pages, id) || Object.hasOwn(head.versions.pages, id)) return
      const space = pending.get(id)
      if (space) {
        if (page.parent || !hasSpaceCreateAccess(head, space)) return
      } else if (page.parent == null) {
        if (!head.canCreate) return
      } else if (local.pages.has(page.parent)) {
        if (was.pages[page.parent].locked) return
      } else {
        const before = base.pages[page.parent], target = head.doc.pages[page.parent]
        if (!before || !target || before.parent !== target.parent || before.db !== target.db ||
            trashed(head.doc, target) || target.locked || (head.roles[page.parent] ?? 0) < 4) return
      }
    }
    delta = { pages: Object.fromEntries(Object.entries(changes.pages).filter(([id]) => !local.pages.has(id))) }
  }
  const ids = rebasableConflictPageIds(409, delta, was, base, head)
  if (!ids?.length) return
  // A missing historical revision can produce a 409 without a newer page.
  const advanced = ids.some(id => head.versions.pages[id] > versions.pages[id])
  if (local && !advanced) return
  const plans = ids.map(id => {
    const previous = base.pages[id], live = was.pages[id], server = head.doc.pages[id]
    // Resolve independent text changes before publishing the draft or asking
    // for a decision. Use the same merge as live projection and conflict choices.
    const unresolved = new Set<string>()
    const { page: merged } = reconcile({ page: previous }, { page: live }, { page: server }, unresolved)
    return { id, previous, live, server, merged, review: unresolved.size > 0 }
  })
  return { ids, plans, advanced, local }
}
