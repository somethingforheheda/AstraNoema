// Local, unacknowledged operations never participate in warm sync. Restore is
// explicit, optimistic and uses the same server permission checks as editing.
import type { Data, Notebook, Page, State, Version } from './net'
import { registryFloor, sameCacheAccess } from './cache-access.ts'
import { isRecord } from './values.ts'
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

const kinds = ['pages', 'dbs'] as const
const meta = ['name', 'home', 'favorites', 'page_order'] as const
const isSafeId = (id: unknown): id is string =>
  typeof id === 'string' && /^[\w-]{1,120}$/.test(id) && !['constructor', '__proto__', 'prototype'].includes(id)
export type PendingEdit = {
  access: number
  rev: number
  at: number
  delta: Data
  versions: Version
  before: Data
  ai: boolean
  needsReview?: boolean
  createSpaces?: Record<string, string>
  submittedRoot?: Page
}
export type Recovery = PendingEdit & { tab: string; generation: string; key: string }
export const lifetime = 7 * 24 * 3600 * 1000

export function draftOf(
  delta: Data, base: Notebook, versions: Version, rev: number, access: number, ai: boolean,
  createSpaces?: Readonly<Record<string, string>>,
): PendingEdit {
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
  const spaces: Record<string, string> = {}
  if (createSpaces) {
    const pages = isRecord(delta.pages) ? delta.pages : undefined
    for (const [pid, sid] of Object.entries(createSpaces)) {
      if (isSafeId(pid) && isSafeId(sid) && pages && isRecord(pages[pid]) && !affected.pages[pid]) {
        spaces[pid] = sid
      }
    }
  }
  return Object.keys(spaces).length
    ? { delta, versions: affected, before, rev, access, ai, at: Date.now(), createSpaces: spaces }
    : { delta, versions: affected, before, rev, access, ai, at: Date.now() }
}

// No automatic replay. A changed server record can be exported for comparison,
// but it cannot be overwritten by accepting a recovery prompt.
export function planDraft(
  edit: PendingEdit, doc: Notebook, versions: Version, info: State, rev: number, access: number,
): { status: 'discard' | 'current' | 'review' | 'ready'; delta?: Data; createSpaces?: Record<string, string> } {
  const reject = { status: 'discard' } as const
  if (info.public || !sameCacheAccess(edit.access, access, registryFloor(info)) || edit.rev > rev || !edit.at ||
      Date.now() - edit.at > lifetime || !edit.delta || !edit.versions) return reject
  const rawSpaces = edit.createSpaces
  if (rawSpaces !== undefined && !isRecord(rawSpaces)) return reject
  if (rawSpaces) {
    for (const [pid, sid] of Object.entries<unknown>(rawSpaces)) {
      if (!isSafeId(pid) || !isSafeId(sid)) return reject
    }
  }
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
      if (!isSafeId(id)
          || (value !== null && (typeof value !== 'object' || Array.isArray(value) ||
            !('id' in value) || value.id !== id))) return reject
      const previous = edit.versions[k]?.[id]
      if (!Number.isSafeInteger(previous) || previous < 0) return reject
      const current = doc[k][id]
      if (previous && !current) return reject
      if (!current && (!info.canCreate || !value)) return reject
      if (current && (k === 'pages' ? !info.roles[id] : !info.dbRoles[id])) return reject
      if (same(current, value)) continue
      // A create may have committed before its response was lost. Only
      // resume typing on the exact page sent by this account. A subsequent
      // collaborator edit, space change or role change still requires review.
      const sid = k === 'pages' && previous === 0 ? rawSpaces?.[id] : undefined
      const ownCreation = sid && current && edit.submittedRoot?.id === id &&
        versions.pages[id] === edit.rev + 1 && info.owners[id] && info.roles[id] === 5 &&
        info.areas[id] === sid && info.canCreate &&
        info.spaces.some(space => space.id === sid && space.kind === 'space' && space.role >= 4) &&
        same(current, edit.submittedRoot)
      if (value === null || (previous !== (versions[k][id] || 0) && !ownCreation)) conflict = true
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
  const recoveredSpaces: Record<string, string> = {}
  if (rawSpaces) {
    const pendingPages = isRecord(delta.pages) ? delta.pages : undefined
    for (const [pid, sid] of Object.entries<unknown>(rawSpaces)) {
      if (!isSafeId(pid) || !isSafeId(sid)) return reject
      if (!pendingPages || !Object.hasOwn(pendingPages, pid)) continue
      if (doc.pages[pid]) continue
      const allowed = Array.isArray(info.spaces) &&
        info.spaces.some((space) => space.id === sid && space.kind === 'space' && space.role >= 4)
      if (!allowed) conflict = true
      else recoveredSpaces[pid] = sid
    }
  }
  if (Object.keys(recoveredSpaces).length) {
    return { status: conflict ? 'review' : 'ready', delta, createSpaces: recoveredSpaces }
  }
  return { status: conflict ? 'review' : 'ready', delta }
}
