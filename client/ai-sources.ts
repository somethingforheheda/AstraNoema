import { S } from '../public/state.js'
import { readableSource } from './page-context'
import type { Page } from './net'

export type AgentGrant = {
  fixed?: boolean
  pages?: string[]
  dbs?: string[]
  allowEdits?: boolean
}

// A pending reply may outlive its page, a parent page or the database
// containing the selected record. Resolve the live graph at each async boundary.
function visibleSource(p: unknown): p is Page {
  if (!p || typeof p !== 'object' || !('id' in p) || typeof p.id !== 'string' ||
      !S.doc || !Object.hasOwn(S.doc.pages, p.id)) return false
  const live = S.doc.pages[p.id]
  return !!live && p === live && !!S.team && !S.team.ended && !S.team.public && S.team.aiEnabled !== false &&
    S.team.role(live) >= 1 && readableSource(S.doc, S.team.info.aiBlocked, p.id)
}
export function availableDatabase(id: string) {
  const db = S.doc?.dbs[id]
  if (!db || db.id !== id || db.trash || !S.team || !visibleSource(S.doc.pages[db.page])) return false
  const role = S.team.info.dbRoles[id]
  // A new local table may be awaiting its first role. A confirmed table may not.
  return role == null ? !S.base?.dbs[id] && !S.team.versions?.dbs[id] : role > 0
}
export function availableSource(p?: unknown): p is Page {
  return visibleSource(p) && (p.db == null || p.db === '' || typeof p.db === 'string' && availableDatabase(p.db))
}

// A grant narrows the live user's rights. A database grant includes its
// visible records, while a page grant never authorizes an entire database.
export function allowedPage(page?: unknown, grant?: AgentGrant): page is Page {
  return !!page && availableSource(page) &&
    (!grant?.fixed || !!grant.pages?.includes(page.id) || !!(typeof page.db === 'string' && page.db && grant.dbs?.includes(page.db)))
}
export function allowedDatabase(id: string, grant?: AgentGrant, ownedOnly = false) {
  return availableDatabase(id) && (!grant?.fixed || !!grant.dbs?.includes(id)) &&
    (!ownedOnly || (S.team.info.dbRoles[id] === 5 && S.team.role(S.doc.pages[S.doc.dbs[id].page]) === 5))
}
