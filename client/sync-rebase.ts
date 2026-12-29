// Pure conflict planning shared by ordinary edits and atomic teamspace
// creation. Only the Sync adapter is allowed to install a new baseline.
import { same } from '../public/model.js'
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
  // A create is submitted atomically with any preceding page edit. Rebase only
  // real page conflicts. Never replay a change of order or a rejected target.
  let delta = changes
  const local = create ? collectUncommittedSubtree(was, base, pending.keys()) : undefined
  if (create && local) {
    if (!hasSpaceCreateAccess(head, create.space) || Object.hasOwn(head.doc.pages, create.page)) return
    if (!changes.pages || Object.keys(changes).some(key => key !== 'pages' && key !== 'page_order')) return
    if (changes.page_order && !same(changes.page_order.filter(id => !local.pages.has(id)), Object.keys(base.pages))) return
    delta = { pages: Object.fromEntries(Object.entries(changes.pages).filter(([id]) => !local.pages.has(id))) }
  }
  const ids = rebasableConflictPageIds(409, delta, was, base, head)
  if (!ids?.length) return
  // A missing historical revision can produce a 409 without a newer page.
  const advanced = ids.some(id => head.versions.pages[id] > versions.pages[id])
  if (create && !advanced) return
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
