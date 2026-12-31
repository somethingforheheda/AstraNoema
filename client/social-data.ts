import { isRecord as record } from './values.ts'
import type { Person, State } from './net'

type Flag = boolean | 0 | 1
type Watch = 'all' | 'comments' | 'mentions' | 'off'
type Proposal = { status: 'pending' | 'accepted' | 'rejected'; text: string }
type Reaction = { count: number; mine: boolean }

export type DiscussionEntry = {
  id: string
  author: string
  name: string
  portrait?: string | null
  body: string
  created: number
  parent?: string | null
  resolved: Flag
  deleted?: Flag
  finalized?: boolean
  published: boolean
  bid?: string | null
  quote?: string | null
  offset?: number | null
  parts?: { bid: string; offset: number; length: number }[]
  proposal?: Proposal | null
  reactions?: Record<string, Reaction> | null
}
export type Discussion = { items: DiscussionEntry[]; people: Person[]; watch: Watch }
type Notice = {
  id: string
  kind: string
  name: string
  pid?: string | null
  cid?: string | null
  chat?: string | null
  msg?: string | null
  due?: number | null
  created: number
  archived: Flag
  seen: Flag
}
type Reminder = NonNullable<State['upcoming']>[number] & { id?: string | null }

const text = (v: unknown): v is string => typeof v === 'string'
const optional = (v: unknown) => v == null || text(v)
const flag = (v: unknown): v is Flag => v === true || v === false || v === 0 || v === 1
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function entry(v: unknown): v is DiscussionEntry {
  if (!record(v) || !text(v.id) || !text(v.author) || !text(v.name) || !text(v.body) ||
      !count(v.created) || !flag(v.resolved) || typeof v.published !== 'boolean' ||
      (v.deleted !== undefined && !flag(v.deleted)) || (v.finalized !== undefined && typeof v.finalized !== 'boolean') ||
      !optional(v.parent) || !optional(v.portrait) || !optional(v.bid) || !optional(v.quote) ||
      (v.offset != null && !count(v.offset))) return false
  const { proposal, reactions } = v
  if (v.parts !== undefined) {
    if (!Array.isArray(v.parts) || v.parts.length < 2 || v.parts.length > 64 ||
        !text(v.quote) || !v.quote || !v.bid || v.offset !== null || proposal != null) return false
    const ids = new Set<string>()
    let length = 0
    for (const part of v.parts) {
      if (!record(part) || !text(part.bid) || !part.bid || ids.has(part.bid) ||
          !count(part.offset) || !count(part.length) || !part.length ||
          (ids.size ? part.offset !== 0 : part.bid !== v.bid)) return false
      ids.add(part.bid)
      length += part.length
    }
    if (length !== Array.from(v.quote).length) return false
  }
  if (proposal != null && (!record(proposal) || !text(proposal.text) ||
      !(proposal.status === 'pending' || proposal.status === 'accepted' || proposal.status === 'rejected'))) return false
  return reactions == null || (record(reactions) && Object.values(reactions).every(r =>
    record(r) && count(r.count) && typeof r.mine === 'boolean'))
}

function collaborator(value: unknown): Person {
  if (!record(value) || !text(value.id) || !text(value.name) || !optional(value.portrait))
    throw Error('讨论成员信息无效，请重试')
  // Discussion participants do not carry a workspace role. Never infer membership.
  return { id: value.id, name: value.name, kind: text(value.kind) ? value.kind : '',
    portrait: text(value.portrait) ? value.portrait : undefined }
}

export function discussionData(value: unknown): Discussion {
  if (!record(value) || !Array.isArray(value.items) || !value.items.every(entry) ||
      (value.people != null && !Array.isArray(value.people))) throw Error('讨论数据无效，请重试')
  const watch = value.watch ?? 'mentions'
  if (watch !== 'all' && watch !== 'comments' && watch !== 'mentions' && watch !== 'off')
    throw Error('讨论订阅设置无效，请重试')
  return { items: value.items, people: (value.people ?? []).map(collaborator), watch }
}

function notice(v: unknown): v is Notice {
  return record(v) && text(v.id) && text(v.kind) && text(v.name) && count(v.created) &&
    optional(v.pid) && optional(v.cid) && optional(v.chat) && optional(v.msg) &&
    (v.due == null || count(v.due)) && flag(v.seen) && flag(v.archived)
}

export function inboxRows(value: unknown): Notice[] {
  if (!Array.isArray(value) || !value.every(notice)) throw Error('收件箱数据无效，请重试')
  return value
}

function reminder(v: unknown): v is Reminder {
  return record(v) && optional(v.id) && text(v.pid) && text(v.msg) && count(v.due)
}

export function feedData(value: unknown) {
  if (!record(value) || (value.upcoming != null && (!Array.isArray(value.upcoming) || !value.upcoming.every(reminder))))
    throw Error('提醒数据无效，请重试')
  return { inbox: inboxRows(value.inbox), upcoming: value.upcoming ?? [] }
}
