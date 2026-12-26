import { S } from '../public/state.js'
import { readableSource } from './page-context'
import type { Data } from './net'

// A pending reply may outlive its page, a parent page or the database
// containing the selected record. Resolve the live graph at each async boundary.
function visibleSource(p?: Data) {
  return !!p && p === S.doc.pages[p.id] && !S.team.public && S.team.role(p) >= 1 &&
    readableSource(S.doc, S.team.info.aiBlocked, p.id)
}
export function availableDatabase(id: string) {
  const db = S.doc.dbs[id]
  return !!db && !db.trash && S.team.info.dbRoles[id] !== 0 && visibleSource(S.doc.pages[db.page])
}
export function availableSource(p?: Data) {
  return visibleSource(p) && (!p?.db || availableDatabase(p.db))
}
