// Local, unacknowledged operations never participate in warm sync. Restore is
// explicit, optimistic and uses the same server permission checks as editing.
import type { Data, Notebook, State, Version } from './net'
import { registryFloor, sameCacheAccess } from './cache-access.ts'
import { isRecord } from './values.ts'
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

const kinds = ['pages', 'dbs'] as const
const meta = ['name', 'home', 'favorites', 'page_order'] as const
export type PendingEdit = {
  access: number
  rev: number
  at: number
  delta: Data
  versions: Version
  before: Data
  ai: boolean
  needsReview?: boolean
}
export type Recovery = PendingEdit & { tab: string; generation: string; key: string }
export const lifetime = 7 * 24 * 3600 * 1000

export function draftOf(delta: Data, base: Notebook, versions: Version, rev: number, access: number, ai: boolean) {
  const affected: Version = { pages: {}, dbs: {} }
  const before: Data = {}
  for (const k of kinds) {
    for (const id of Object.keys(delta[k] ?? {})) {
      affected[k][id] = versions[k][id] || 0
    }
  }
  for (const k of meta) {
    if (Object.hasOwn(delta, k)) before[k] = k === 'page_order' ? Object.keys(base.pages) : base[k]
  }
  return { delta, versions: affected, before, rev, access, ai, at: Date.now() }
}

// No automatic replay. A changed server record can be exported for comparison,
// but it cannot be overwritten by accepting a recovery prompt.
export function planDraft(
  edit: PendingEdit, doc: Notebook, versions: Version, info: State, rev: number, access: number,
): { status: 'discard' | 'current' | 'review' | 'ready'; delta?: Data } {
  const reject = { status: 'discard' } as const
  if (info.public || !sameCacheAccess(edit.access, access, registryFloor(info)) || edit.rev > rev || !edit.at ||
      Date.now() - edit.at > lifetime || !edit.delta || !edit.versions) return reject
  // An unresolved conflict is still a conflict after refreshing this tab,
  // even when the latest shared revision already backs the local editor.
  let conflict = edit.needsReview === true
  const delta: Data = {}
  for (const k of kinds) {
    const batch = edit.delta[k]
    if (batch === undefined) continue
    if (!isRecord(batch)) return reject
    const updates: Record<string, object | null> = {}
    for (const [id, value] of Object.entries<unknown>(batch)) {
      if (!/^[\w-]{1,120}$/.test(id) || ['constructor', '__proto__', 'prototype'].includes(id)
          || (value !== null && (typeof value !== 'object' || Array.isArray(value) ||
            !('id' in value) || value.id !== id))) return reject
      const previous = edit.versions[k]?.[id]
      if (!Number.isSafeInteger(previous) || previous < 0) return reject
      const current = doc[k][id]
      if (previous && !current) return reject
      if (!current && (!info.canCreate || !value)) return reject
      if (current && (k === 'pages' ? !info.roles[id] : !info.dbRoles[id])) return reject
      if (same(current, value)) continue
      if (value === null || previous !== (versions[k][id] || 0)) conflict = true
      if (k === 'pages' && current &&
          (current.locked || info.roles[id] < (current.db || info.records[id] ? 3 : 4))) conflict = true
      if (k === 'dbs' && current && (info.dbRoles[id] < 4 || info.schemaLocked[id])) conflict = true
      if (edit.ai && info.aiBlocked[id]) return reject
      updates[id] = value
    }
    if (Object.keys(updates).length) delta[k] = updates
  }
  for (const k of meta) {
    if (!Object.hasOwn(edit.delta, k)) continue
    const current = k === 'page_order' ? Object.keys(doc.pages) : doc[k]
    if (same(current, edit.delta[k])) continue
    if (!same(current, edit.before?.[k])) conflict = true
    delta[k] = edit.delta[k]
  }
  if (!Object.keys(delta).length) return { status: 'current' }
  return { status: conflict ? 'review' : 'ready', delta }
}
