/** The transport is untrusted. Decode before exposing documents, permissions or
 * revisions to the editor. An incremental packet is only a projection of the
 * changed objects. Validate that projection in O(size of change), never O(workspace).
 */
import type { Data, IDMap, Notebook, Page, Person, State, Version } from './net'

export const accessKeys = [
  'roles', 'areas', 'owners', 'dbRoles', 'rules', 'schemaLocked', 'readOnly', 'records', 'aiBlocked',
] as const
export type Access = Pick<State, (typeof accessKeys)[number]>
export type Identity = Omit<State, keyof Access | 'published' | 'outgoing'>
export type Cursor = { since: number; access: number }
export type Changes = Partial<Pick<Notebook, 'favorites' | 'name' | 'home'>> & {
  page_order?: string[]
  pages?: IDMap<Page | null>
  dbs?: IDMap<Data | null>
}
export type Commit = Cursor & {
  request: string
  label: string
  delta: Changes
  versions: Version
  aiWrite?: true
  meeting?: string
}

type Packet = {
  doc: Notebook
  versions: Version
  rev: number
  access: number
  commit?: number
  duplicate?: boolean
}
export type FullSnapshot = Packet & State & { full: true }
export type Increment = Packet & Partial<Access> & { full: false }
export type Snapshot = FullSnapshot | Increment

type ObjectMap = Record<string, unknown>
const object = (v: unknown): v is ObjectMap => !!v && typeof v === 'object' && !Array.isArray(v)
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

function assertIdentity(value: unknown): asserts value is Identity {
  check(object(value) && person(value.user) && ['anonymous', 'member', 'owner', 'admin', 'guest'].includes(value.user.kind))
  check(typeof value.public === 'boolean' && value.public === (value.user.kind === 'anonymous'))
  check(typeof value.upload === 'boolean' && typeof value.canCreate === 'boolean')
  check(Array.isArray(value.people) && value.people.every(person) &&
    Array.isArray(value.spaces) && Array.isArray(value.inbox))
  if (value.public) {
    check(!value.canCreate && object(value.share) && typeof value.share.children === 'boolean' &&
      typeof value.share.records === 'boolean' && !value.people.length && !value.spaces.length)
  } else check(value.share === null)
  if (value.workspace !== undefined) check(workspace(value.workspace))
  if (value.workspaces !== undefined) check(Array.isArray(value.workspaces) && value.workspaces.every(workspace))
}

// A /me response can refresh identity and preferences, never replace ACL maps.
export function identity(value: unknown): Identity {
  assertIdentity(value)
  const { user, workspace, workspaces, people, spaces, inbox, upcoming, notifyPrefs, public: guest,
    upload, canCreate, share } = value
  return { user, workspace, workspaces, people, spaces, inbox, upcoming, notifyPrefs, public: guest,
    upload, canCreate, share }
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
  if (cursor) check(value.rev >= cursor.since && value.access >= cursor.access)
  if (!value.full) {
    check(cursor && value.access === cursor.access && !Object.hasOwn(value, 'user') && !Object.hasOwn(value, 'workspace'))
  }
  if (write) {
    check(count(value.commit) && value.commit > 0 && value.commit <= value.rev)
    check(value.duplicate === undefined || value.duplicate === true)
  } else check(value.commit === undefined && value.duplicate === undefined)
  const doc = value.doc, versions = value.versions
  check(object(doc) && doc.schema === 1 && typeof doc.name === 'string' &&
    (doc.home === null || isId(doc.home)) && ids(doc.favorites) && object(versions))
  const pages = doc.pages, dbs = doc.dbs
  const start = value.full ? 0 : cursor!.since
  contents(pages, versions.pages, value.roles, start, value.rev, true)
  contents(dbs, versions.dbs, value.dbRoles, start, value.rev, false)
  if (value.full || Object.keys(pages).length || Object.keys(dbs).length || accessKeys.some(k => k in value)) {
    for (const key of accessKeys) check(object(value[key]))
    const owners = value.owners, areas = value.areas, readOnly = value.readOnly
    check(object(owners) && object(areas) && object(readOnly))
    for (const key of Object.keys(pages)) check(typeof owners[key] === 'boolean' && isId(areas[key]))
    for (const key of Object.keys(dbs)) check(ids(readOnly[key]))
    check(Object.keys(owners).length === Object.keys(pages).length &&
      Object.keys(areas).length === Object.keys(pages).length &&
      Object.keys(readOnly).length === Object.keys(dbs).length)
    for (const k of ['records', 'aiBlocked']) subset(value[k], pages, item => item === true)
    subset(value.rules, dbs, object)
    subset(value.schemaLocked, dbs, item => item === true)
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
    ['pages', ['records', 'aiBlocked']],
    ['dbs', ['rules', 'schemaLocked']],
  ] as const) {
    for (const id in delta.doc[key]) {
      for (const field of fields) {
        if (!Object.hasOwn(delta[field] ?? {}, id)) delete target[field][id]
      }
    }
  }
  for (const key of accessKeys) {
    if (delta[key]) Object.assign(target[key], delta[key])
  }
}
