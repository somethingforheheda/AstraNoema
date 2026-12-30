// Local, unacknowledged operations never participate in warm sync. Restore is
// explicit, optimistic and uses the same server permission checks as editing.
import type { Data, Notebook, Page, State, Version } from './net'
import { registryFloor, sameCacheAccess } from './cache-access.ts'
import { isRecord, isStringList } from './values.ts'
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

// A content editor may insert records even when the database schema is
// read-only. Only replay an order/sequence change backed by these new rows.
// Existing order, schema, version and permission checks still apply.
function insertsOnly(id: string, value: unknown, edit: PendingEdit, doc: Notebook, info: State) {
  const db = doc.dbs[id]
  const role = info.dbRoles[id] ?? 0
  if (!db || db.trash || role < 3 || db.locked && role < 5 || !isRecord(value)) return false
  const source = doc.pages[db.page]
  if (!source || source.trash || !(info.roles[source.id] >= 3) ||
      source.locked && (info.roles[source.id] >= 4 || info.pageLocks?.[source.id])) return false
  for (const key of new Set([...Object.keys(db), ...Object.keys(value)])) {
    if (key !== 'order' && key !== 'seq' && !same(db[key], value[key])) return false
  }
  const pages = edit.delta.pages
  if (!isRecord(pages) || !isStringList(db.order) || !isStringList(value.order) ||
      !Number.isSafeInteger(db.seq) || !Number.isSafeInteger(value.seq)) return false
  const added = value.order.length - db.order.length
  if (added <= 0 || value.seq !== Number(db.seq) + added) return false
  const seen = new Set<string>(), numbers = new Set<number>()
  const protectedFields = info.readOnly?.[id] || []
  let at = 0
  for (const key of value.order) {
    if (!isSafeId(key) || seen.has(key)) return false
    seen.add(key)
    if (key === db.order[at]) {
      at++
      continue
    }
    const row = pages[key]
    if (doc.pages[key] || edit.versions.pages?.[key] !== 0 || !isRecord(row) ||
        row.id !== key || row.db !== id || row.trash || row.locked || row.template || !isRecord(row.props)) return false
    const number = row.num
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || numbers.has(number)
        || number <= Number(db.seq) || number > Number(value.seq)) return false
    numbers.add(number)
    const parent = row.parent
    if (parent !== source.id && (typeof parent !== 'string' || doc.pages[parent]?.db !== id ||
        doc.pages[parent].trash || !(info.roles[parent] >= 3))) return false
    for (const field of protectedFields) if (Object.hasOwn(row.props, field)) return false
  }
  return at === db.order.length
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
      if (!isSafeId(id) || (value !== null && (!isRecord(value) || value.id !== id))) return reject
      const previous = edit.versions[k]?.[id]
      if (!Number.isSafeInteger(previous) || previous < 0) return reject
      const current = doc[k][id]
      if (previous && !current) return reject
      if (!current && (!info.canCreate || !value)) {
        // Guests may create under an editable shared parent, never at the root.
        if (k !== 'pages' || !value || !isSafeId(value.parent) || value.template || value.trash) return reject
        const parent = doc.pages[value.parent]
        if (!parent || parent.trash) return reject
        if (typeof value.db === 'string' && value.db) {
          const db = doc.dbs[value.db]
          const insert = isRecord(edit.delta.dbs) && edit.delta.dbs[value.db]
          if (!db || db.trash || !(info.dbRoles[value.db] >= 3) || !(info.roles[db.page] >= 3) ||
              (parent.id !== db.page && (parent.db !== value.db || !(info.roles[parent.id] >= 3))) ||
              !isRecord(insert) || !isStringList(insert.order) || !insert.order.includes(id)) return reject
          // Concurrent inserts can make a valid local sequence unsafe to replay.
          // Keep a review copy while the account still has access.
          if (!insertsOnly(value.db, insert, edit, doc, info)) conflict = true
        } else {
          if (!(info.roles[parent.id] >= 4) || parent.database || value.database) return reject
          if (parent.locked || !isRecord(batch[parent.id])) conflict = true
        }
      }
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
      if (k === 'dbs' && current && (info.dbRoles[id] < 4 || info.schemaLocked[id]) &&
          !insertsOnly(id, value, edit, doc, info)) conflict = true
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
