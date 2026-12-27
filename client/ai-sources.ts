import { S } from '../public/state.js'
import { readableSource } from './page-context'
import type { Data } from './net'

export type AgentGrant = {
  fixed?: boolean
  pages?: string[]
  dbs?: string[]
  allowEdits?: boolean
}

// A pending reply may outlive its page, a parent page or the database
// containing the selected record. Resolve the live graph at each async boundary.
function visibleSource(p?: Data) {
  return !!p && p === S.doc?.pages[p.id] && !!S.team && !S.team.ended && !S.team.public &&
    S.team.role(p) >= 1 && readableSource(S.doc, S.team.info.aiBlocked, p.id)
}
export function availableDatabase(id: string) {
  const db = S.doc?.dbs[id]
  return !!db && !db.trash && !!S.team && S.team.info.dbRoles[id] !== 0 && visibleSource(S.doc.pages[db.page])
}
export function availableSource(p?: Data) {
  return visibleSource(p) && (!p?.db || availableDatabase(p.db))
}

// A grant narrows the live user's rights. A database grant includes its
// visible records, while a page grant never authorizes an entire database.
export function allowedPage(page?: Data, grant?: AgentGrant) {
  return !!page && availableSource(page) &&
    (!grant?.fixed || !!grant.pages?.includes(page.id) || !!(page.db && grant.dbs?.includes(page.db)))
}
export function allowedDatabase(id: string, grant?: AgentGrant, ownedOnly = false) {
  return availableDatabase(id) && (!grant?.fixed || !!grant.dbs?.includes(id)) &&
    (!ownedOnly || (S.team.info.dbRoles[id] === 5 && S.team.role(S.doc.pages[S.doc.dbs[id].page]) === 5))
}
