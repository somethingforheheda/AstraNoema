import { isRecord } from './values'
import type { GeneralGrant } from './general-access'
import type { Data, Person, Space } from './net'

type AccessReason = [string, number]

export type InviteResponse = {
  code: string
}

export type MyAccessResponse = {
  role: number
  why: AccessReason[]
  pending: boolean
}

type PublicLinkInfo = {
  code: string
  role: number
  uploads: number | boolean
  children: number | boolean
  records: number | boolean
  expires: number
}

type SharingGeneralGrant = GeneralGrant & {
  role?: number
}

export type OtherAccessPath = {
  up: boolean
  title: string
  role: number
  expires: number
  general: boolean
  children?: boolean
  records?: boolean
  ordinary?: boolean
}

export type SharingResponse = {
  paths?: OtherAccessPath[]
  why?: AccessReason[]
  grants: Record<string, number>
  hasInvites: boolean
  access: number
  aiPrivate: boolean
  owner: string
  public: PublicLinkInfo | null
  general: SharingGeneralGrant | null
  inherit: boolean
  space: string | null
  spaceName?: string | null
  people: Person[]
  requests: string[]
  editRequests: string[]
}

export type PublicPreviewResponse = {
  children: number
  records: number
  files: number
  databases: number
  missing: number
  total: number
  scopeHash: string
}

type MoveChange = {
  name: string
  old: number
  role: number
}

export type MovePreviewResponse = {
  changes: MoveChange[]
  access: number
}

type PreviewColumn = {
  name: string
  edit: boolean
}

type PreviewTable = {
  source?: string
  role?: number
  linked?: boolean
  edit?: boolean
  add?: boolean
  title: string
  rows: number
  columns: PreviewColumn[]
  samples: string[]
}

export type AccessPreviewResponse = {
  role: number
  afterRole?: number
  access?: number
  name: string
  why: AccessReason[]
  tables: PreviewTable[]
  childCount: number
}

export type MemberInvite = {
  id: string
  kind: string
  role: number
  created?: number
  expires: number
}

export type MemberSession = {
  id: string
  agent?: string | null
  issued: number
  current?: boolean
}

export type MembersInfo = {
  people?: Person[]
  spaces?: Space[]
  invites?: MemberInvite[]
  sessions?: MemberSession[]
}

export type ActivityEntry = {
  action: string
  stamp: number
  name: string
}

export type ActivityInfo = {
  entries?: ActivityEntry[]
}

export type ShareActionArgs = {
  grant: { target: string; role: number; expectedAccess?: number }
  'dismiss-request': { target: string }
  'web-link': Data
  inherit: { on: boolean }
  'move-space': { space: string; access: number }
  'ai-policy': { deny: boolean }
  link: {
    role: number
    days?: number
    keepExpiry?: boolean
    children?: boolean
    records?: boolean
    uploads?: boolean
    rotate?: boolean
    scopeHash?: string
  }
  transfer: { target: string }
}

export type MemberActionArgs = {
  role: { user: string; kind: string }
  disable: { user: string; disabled: boolean }
  'revoke-invite': { id: string }
  'dismiss-space': { id: string; user: string }
  'request-space': { id: string }
  'join-space': { id: string }
  leave: { id: string }
  profile: { name: string }
  'revoke-session': { id: string }
}

export type SpaceActionArgs = {
  'dismiss-space': { user: string }
  membership: { user: string; role: number; expectedRole: number }
  'transfer-space': { user: string }
  'remove-space': Record<string, never>
}

export type HistoryRevision = { rev: number; stamp: number; label?: string; name?: string | null }

function parseNumberMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(value)) return out
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

function parsePerson(value: unknown): Person | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    kind: typeof value.kind === 'string' ? value.kind : 'member',
    portrait: typeof value.portrait === 'string' ? value.portrait : undefined,
    username: typeof value.username === 'string' ? value.username : undefined,
    disabled: Boolean(value.disabled),
  }
}

function parseSpace(value: unknown): Space | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    role: typeof value.role === 'number' && Number.isFinite(value.role) ? value.role : 0,
    kind: typeof value.kind === 'string' ? value.kind : 'space',
    visibility: typeof value.visibility === 'string' ? value.visibility : 'private',
    default_role: typeof value.default_role === 'number' && Number.isFinite(value.default_role) ? value.default_role : 4,
    owner: typeof value.owner === 'string' ? value.owner : '',
    admin: Boolean(value.admin),
    users: parseNumberMap(value.users),
    requests: Array.isArray(value.requests) ? value.requests.filter((x): x is string => typeof x === 'string') : [],
    requested: Boolean(value.requested),
  }
}

function parseInvite(value: unknown): MemberInvite | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  return {
    id: value.id,
    kind: typeof value.kind === 'string' ? value.kind : '',
    role: typeof value.role === 'number' && Number.isFinite(value.role) ? value.role : 0,
    created: typeof value.created === 'number' && Number.isFinite(value.created) ? value.created : undefined,
    expires: typeof value.expires === 'number' && Number.isFinite(value.expires) ? value.expires : 0,
  }
}

function parseSession(value: unknown): MemberSession | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  return {
    id: value.id,
    agent: typeof value.agent === 'string' ? value.agent : '',
    issued: typeof value.issued === 'number' && Number.isFinite(value.issued) ? value.issued : 0,
    current: Boolean(value.current),
  }
}

function parseActivityEntry(value: unknown): ActivityEntry | null {
  if (!isRecord(value) || typeof value.action !== 'string') return null
  return {
    action: value.action,
    stamp: typeof value.stamp === 'number' && Number.isFinite(value.stamp) ? value.stamp : 0,
    name: typeof value.name === 'string' ? value.name : '',
  }
}

export function readMembersInfo(raw: unknown): Required<MembersInfo> {
  if (!isRecord(raw)) return { people: [], spaces: [], invites: [], sessions: [] }
  return {
    people: Array.isArray(raw.people)
      ? raw.people.map(parsePerson).filter((item): item is Person => item !== null)
      : [],
    spaces: Array.isArray(raw.spaces)
      ? raw.spaces.map(parseSpace).filter((item): item is Space => item !== null)
      : [],
    invites: Array.isArray(raw.invites)
      ? raw.invites.map(parseInvite).filter((item): item is MemberInvite => item !== null)
      : [],
    sessions: Array.isArray(raw.sessions)
      ? raw.sessions.map(parseSession).filter((item): item is MemberSession => item !== null)
      : [],
  }
}

export function readActivityEntries(raw: unknown): ActivityEntry[] {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return []
  return raw.entries.map(parseActivityEntry).filter((item): item is ActivityEntry => item !== null)
}
