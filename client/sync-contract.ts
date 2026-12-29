import { isRecord as object } from './values.ts'
/** The transport is untrusted. Decode before exposing documents, permissions or
 * revisions to the editor. An incremental packet is only a projection of the
 * changed objects. Validate that projection in O(size of change), never O(workspace).
 */
import type { IDMap, Notebook, Page, Person, State, Version } from './net'
import { isLayout, type Layout } from './sidebar-layout.ts'

export const accessKeys = [
  'roles', 'areas', 'owners', 'dbRoles', 'rules', 'schemaLocked', 'readOnly', 'records', 'aiBlocked', 'pageLocks',
] as const
export type Access = Pick<State, (typeof accessKeys)[number]>
export type Identity = Omit<State, keyof Access | 'registryAccessFloor' | 'published' | 'outgoing' | 'sidebar'>
export type Cursor = { since: number; access: number }
export type Changes = Partial<Pick<Notebook, 'favorites' | 'name' | 'home'>> & {
  page_order?: string[]
  pages?: IDMap<Page | null>
  dbs?: IDMap<Notebook['dbs'][string] | null>
}
export type CreateInSpace = { page: string; space: string }
export type Commit = Cursor & {
  request: string
  label: string
  delta: Changes
  versions: Version
  aiWrite?: true
  meeting?: string
  createInSpace?: CreateInSpace
}

type Packet = {
  doc: Notebook
  versions: Version
  rev: number
  access: number
  registryAccessFloor?: number
  commit?: number
  duplicate?: boolean
}
export type FullSnapshot = Packet & State & { full: true; deferredBodies?: string[] }
export type Increment = Packet & Partial<Access> & { full: false; sidebar?: Layout | null }
export type Snapshot = FullSnapshot | Increment

type ObjectMap = Record<string, unknown>
export const isId = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(x) &&
  x !== '__proto__' && x !== 'constructor' && x !== 'prototype'
const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const role = (x: unknown) => count(x) && x >= 1 && x <= 5
const ids = (x: unknown): x is string[] => Array.isArray(x) && x.every(isId)
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('工作区同步数据不完整，请稍后重试')
}

function person(value: unknown): value is Person {
  return object(value) && isId(value.id) && typeof value.kind === 'string' && typeof value.name === 'string'
}

function workspace(value: unknown) {
  return object(value) && (value.id === '' || isId(value.id)) && typeof value.name === 'string' &&
    value.isPrimary === (value.id === '') && count(value.members) &&
    value.url === (value.id ? '/w/' + value.id + '/' : '/')
}

const identityKeys = [
  'user', 'workspace', 'workspaces', 'people', 'spaces', 'inbox', 'upcoming', 'notifyPrefs',
  'public', 'upload', 'canCreate', 'share',
] as const satisfies readonly (keyof Identity)[]

function assertIdentity(value: unknown): asserts value is Identity {
  check(object(value) && person(value.user) && ['anonymous', 'member', 'owner', 'admin', 'guest'].includes(value.user.kind))
  check(typeof value.public === 'boolean' && value.public === (value.user.kind === 'anonymous'))
  check(typeof value.upload === 'boolean' && typeof value.canCreate === 'boolean')
  check(Array.isArray(value.people) && value.people.every(person) &&
    Array.isArray(value.spaces) && Array.isArray(value.inbox))
  for (const space of value.spaces) {
    check(object(space) && isId(space.id) && typeof space.name === 'string' && typeof space.kind === 'string' &&
      typeof space.visibility === 'string' && typeof space.role === 'number' && typeof space.admin === 'boolean')
  }
  check(value.inbox.every(object))
  if (value.upcoming !== undefined) check(Array.isArray(value.upcoming) &&
    value.upcoming.every(item => object(item) && isId(item.pid) && typeof item.due === 'number' &&
      Number.isFinite(item.due) && typeof item.msg === 'string'))
  if (value.notifyPrefs !== undefined) check(object(value.notifyPrefs) &&
    Object.values(value.notifyPrefs).every(flag => typeof flag === 'boolean'))
  if (value.public) {
    check(!value.canCreate && object(value.share) && typeof value.share.children === 'boolean' &&
      typeof value.share.records === 'boolean' && !value.people.length && !value.spaces.length &&
      (value.share.general === undefined || typeof value.share.general === 'boolean') &&
      (value.share.noCreate === undefined || ids(value.share.noCreate)))
  } else check(value.share === null)
  if (value.workspace !== undefined) check(workspace(value.workspace))
  if (value.workspaces !== undefined) check(Array.isArray(value.workspaces) && value.workspaces.every(workspace))
}

// A /me response can refresh identity and preferences, never replace ACL maps.
export function identity(value: unknown): Identity {
  assertIdentity(value)
  return Object.fromEntries(identityKeys.map(key => [key, value[key]])) as Identity
}

const grant = (value: unknown) => count(value) && value <= 4
function databaseAccess(value: unknown) {
  if (!object(value) || !object(value.columns) || !grant(value.assigned) ||
      typeof value.onlyAssigned !== 'boolean' ||
      !(value.person === null || value.person === '@creator' || isId(value.person))) return false
  for (const [id, column] of Object.entries(value.columns)) {
    if (!isId(id) || !object(column) || !grant(column.default) || !object(column.grants)) return false
    for (const [owner, level] of Object.entries(column.grants)) if (!isId(owner) || !grant(level)) return false
  }
  return true
}

function subset(value: unknown, items: ObjectMap, test: (v: unknown) => boolean) {
  check(object(value))
  for (const key of Object.keys(value)) check(Object.hasOwn(items, key) && test(value[key]))
}

function contents(value: unknown, versions: unknown, permissions: unknown, start: number, end: number,
                  page: boolean): asserts value is ObjectMap {
  check(object(value) && object(versions))
  const keys = Object.keys(value)
  check(keys.length === Object.keys(versions).length)
  if (!keys.length && permissions === undefined) return
  check(object(permissions) && Object.keys(permissions).length === keys.length)
  for (const key of keys) {
    const row = value[key], rev = versions[key]
    check(isId(key) && object(row) && row.id === key && count(rev) && rev > start && rev <= end && role(permissions[key]))
    if (page) {
      check(typeof row.title === 'string' && Array.isArray(row.blocks) && object(row.props))
    } else {
      check(Array.isArray(row.columns) && Array.isArray(row.order) && isId(row.page))
    }
  }
}

function assertSnapshot(value: unknown, cursor?: Cursor, write = false): asserts value is Snapshot {
  check(object(value) && typeof value.full === 'boolean' && count(value.rev) && count(value.access))
  if (value.registryAccessFloor !== undefined) {
    check(count(value.registryAccessFloor) && value.registryAccessFloor > 0 && value.registryAccessFloor < value.access)
    if (value.full) check(value.public === false && object(value.workspace) && value.workspace.id === '')
  }
  if (cursor) check(value.rev >= cursor.since && value.access >= cursor.access)
  if (!value.full) {
    check(cursor && value.access === cursor.access && !identityKeys.some(key => Object.hasOwn(value, key)))
  }
  if (write) {
    check(count(value.commit) && value.commit > 0 && value.commit <= value.rev)
    check(value.duplicate === undefined || value.duplicate === true)
  } else check(value.commit === undefined && value.duplicate === undefined)
  check(value.sidebar == null || isLayout(value.sidebar))
  const doc = value.doc, versions = value.versions
  check(object(doc) && doc.schema === 1 && typeof doc.name === 'string' &&
    (doc.home === null || isId(doc.home)) && ids(doc.favorites) && object(versions))
  const pages = doc.pages, dbs = doc.dbs
  const start = value.full ? 0 : cursor!.since
  contents(pages, versions.pages, value.roles, start, value.rev, true)
  contents(dbs, versions.dbs, value.dbRoles, start, value.rev, false)
  if (value.full || Object.keys(pages).length || Object.keys(dbs).length || accessKeys.some(k => k in value)) {
    for (const key of accessKeys) {
      if (key === 'pageLocks' && value[key] === undefined) continue // older server
      check(object(value[key]))
    }
    const owners = value.owners, areas = value.areas, readOnly = value.readOnly
    check(object(owners) && object(areas) && object(readOnly))
    for (const key of Object.keys(pages)) check(typeof owners[key] === 'boolean' && isId(areas[key]))
    for (const key of Object.keys(dbs)) check(ids(readOnly[key]))
    check(Object.keys(owners).length === Object.keys(pages).length &&
      Object.keys(areas).length === Object.keys(pages).length &&
      Object.keys(readOnly).length === Object.keys(dbs).length)
    for (const k of ['records', 'aiBlocked']) subset(value[k], pages, item => item === true)
    if (value.pageLocks !== undefined) subset(value.pageLocks, pages, item => item === true)
    subset(value.rules, dbs, databaseAccess)
    subset(value.schemaLocked, dbs, item => item === true)
  }
  if (value.deferredBodies !== undefined) {
    check(value.full && !cursor && value.public === false && ids(value.deferredBodies))
    for (const id of value.deferredBodies) {
      const row = pages[id]
      check(object(row) && !row.db && !row.database && !row.template && Array.isArray(row.blocks) && !row.blocks.length)
    }
  }
  if (value.full) {
    check(doc.home === null || Object.hasOwn(pages, doc.home))
    check(doc.favorites.every(id => Object.hasOwn(pages, id)))
    if (value.outgoing !== undefined) subset(value.outgoing, pages, item => item === true)
    if (value.published !== undefined) subset(value.published, pages, item => typeof item === 'number' && item > 0)
    assertIdentity(value)
  }
}

export function decodeSnapshot(value: unknown): FullSnapshot
export function decodeSnapshot(value: unknown, cursor: Cursor, write?: boolean): Snapshot
export function decodeSnapshot(value: unknown, cursor?: Cursor, write = false): Snapshot {
  assertSnapshot(value, cursor, write)
  return value
}

/** Sparse flags describe the current state of each returned item. In
 * particular, a missing flag on a changed row must not survive forever. */
export function mergeAccess(target: Access, delta: Increment) {
  for (const [key, fields] of [
    ['pages', ['records', 'aiBlocked', 'pageLocks']],
    ['dbs', ['rules', 'schemaLocked']],
  ] as const) {
    for (const id in delta.doc[key]) {
      for (const field of fields) {
        if (!Object.hasOwn(delta[field] ?? {}, id)) delete target[field]?.[id]
      }
    }
  }
  for (const key of accessKeys) {
    if (delta[key]) Object.assign(target[key] ??= {}, delta[key])
  }
}


const deltaFields = new Set<string>(['doc', 'versions', 'full', 'rev', 'access', 'registryAccessFloor', ...accessKeys])
export function emptyDelta(data: Snapshot) {
  return data.full === false && Object.keys(data).every(key => deltaFields.has(key)) &&
    !Object.keys(data.doc.pages).length && !Object.keys(data.doc.dbs).length &&
    !Object.keys(data.versions.pages).length && !Object.keys(data.versions.dbs).length &&
    accessKeys.every(key => !Object.keys(data[key] ?? {}).length)
}

const deltaKeys = new Set<string>(['pages', 'dbs', 'page_order', 'favorites', 'name', 'home'])
function request(ok: unknown): asserts ok {
  if (!ok) throw Error('工作区同步请求格式不正确')
}

export function checkCursor(cursor: Cursor) {
  request(count(cursor.since) && count(cursor.access))
}

// Build and validate the exact wire body once. A retry reuses this same
// detached delta, version vector and idempotency key, even after new typing.
export function buildCommitBody(input: {
  cursor: Cursor; delta: Changes; currentVersions: Version; requestId: string; reason: string
  meeting?: string; aiWrite: boolean; createInSpace?: CreateInSpace
}): Commit {
  const { cursor, delta, currentVersions, requestId, meeting, aiWrite, createInSpace } = input
  checkCursor(cursor)
  request(isId(requestId) && typeof input.reason === 'string')
  request(object(delta) && Object.keys(delta).every(key => deltaKeys.has(key)))
  request(delta.page_order === undefined || ids(delta.page_order))
  request(delta.favorites === undefined || ids(delta.favorites))
  request(delta.home == null || isId(delta.home))
  request(delta.name === undefined || typeof delta.name === 'string')
  const versions: Version = { pages: {}, dbs: {} }
  for (const kind of ['pages', 'dbs'] as const) {
    const rows = delta[kind]
    if (rows === undefined) continue
    request(object(rows))
    for (const id of Object.keys(rows)) {
      const value = rows[id]
      request(isId(id) && (value === null || (object(value) && value.id === id)))
      const rev = currentVersions[kind][id]
      if (rev === undefined) continue
      request(count(rev) && rev > 0)
      versions[kind][id] = rev
    }
  }
  const body: Commit = {
    since: cursor.since, access: cursor.access, versions, delta, request: requestId, label: input.reason.slice(0, 320),
  }
  if (meeting) {
    request(typeof meeting === 'string' && meeting.length <= 120)
    body.meeting = meeting
  }
  if (aiWrite) body.aiWrite = true
  if (createInSpace !== undefined) {
    request(
      object(createInSpace) &&
      isId(createInSpace.page) &&
      isId(createInSpace.space) &&
      object(delta.pages?.[createInSpace.page]) &&
      versions.pages[createInSpace.page] === undefined,
    )
    body.createInSpace = { page: createInSpace.page, space: createInSpace.space }
  }
  return body
}

type Position = { block?: string; start?: number; end?: number }
export type PresencePeer = Position & { id: string; name?: string; portrait?: string | null }
export type PresenceSignal = Position & { user: string; page: string; row?: string }
const liveEvents = ['sync', 'portraits', 'discussion', 'ping', 'presence'] as const
type LiveEvent = (typeof liveEvents)[number]
export type LivePacket = { events: LiveEvent[]; page?: string; presence?: PresencePeer[] }
const offset = (value: unknown) => value === undefined || (count(value) && value < 5_000_000)
function validPosition(raw: ObjectMap): raw is ObjectMap & Position {
  return (raw.block === undefined || isId(raw.block)) && offset(raw.start) && offset(raw.end)
}

export function decodeLivePacket(raw: unknown): LivePacket | undefined {
  if (typeof raw !== 'string') return
  let packet: unknown
  try { packet = JSON.parse(raw) } catch { return }
  if (!object(packet) || !Array.isArray(packet.events)) return
  const { events, page, presence } = packet
  if (!events.every(name => typeof name === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(name))) return
  if (page !== undefined && page !== '' && !isId(page)) return
  const result: LivePacket = { events: events.filter((name): name is LiveEvent => liveEvents.includes(name)), page }
  if (presence !== undefined) {
    if (page === undefined || !Array.isArray(presence)) return
    result.presence = []
    for (const peer of presence) {
      if (!object(peer) || !isId(peer.id) || !validPosition(peer)) return
      const { id, name, portrait, block, start, end } = peer
      if (name !== undefined && typeof name !== 'string') return
      if (portrait != null && typeof portrait !== 'string') return
      // The editing row is private to the sender and never belongs on a peer.
      result.presence.push({ id, name, portrait, block, start, end })
    }
  }
  return result
}

export function encodePresenceSignal(signal: PresenceSignal) {
  const { user, page, block, start, end, row } = signal
  if (!isId(user) || (page !== '' && !isId(page)) || !validPosition(signal) ||
      (row !== undefined && !isId(row))) return
  const frame = JSON.stringify(page ? { user, page, block, start, end, row } : { user, page })
  return frame.length < 1800 ? frame : undefined
}
