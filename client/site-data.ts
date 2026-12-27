import { isRecord } from './values.ts'
import type { Registration } from './site-route'

export const MiB = 1024 ** 2
export const maxBytes = 1024 ** 5
export const maxSpaces = 100000

export type Quota = { storageBytes: number; fileBytes: number; workspaceLimit: number }
type Usage = { workspaces: number; usedBytes: number; partialBytes: number }
export type SiteUser = Usage & {
  id: string; name: string; username: string; created: number
  siteAdmin: boolean; registered: boolean; banned: boolean; customQuota: boolean; quota: Quota
}
export type Overview = {
  registration: Registration; defaults: Quota
  stats: Usage & { users: number; active: number; banned: number }
  total: number; offset: number; limit: number; users: SiteUser[]
}
export type SiteEdit =
  | ['admin-settings', { registration: Registration; defaults?: Quota } | { defaults: Quota; registration?: Registration }]
  | ['admin-quota', { user: string; quota: Quota | null }]
  | ['admin-ban', { user: string; banned: boolean }]

export type ApplyEdit = (prepare: () => SiteEdit) => void

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid site overview')
}
function number(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max)
  return value
}
function quota(value: unknown): Quota {
  check(isRecord(value))
  return {
    storageBytes: number(value.storageBytes, maxBytes),
    fileBytes: number(value.fileBytes, maxBytes),
    workspaceLimit: number(value.workspaceLimit, maxSpaces),
  }
}
function usage(value: Record<string, unknown>): Usage {
  return {
    workspaces: number(value.workspaces),
    usedBytes: number(value.usedBytes),
    partialBytes: number(value.partialBytes),
  }
}
function user(value: unknown): SiteUser {
  check(isRecord(value))
  const { id, name, username, siteAdmin, registered, banned, customQuota } = value
  check(typeof id === 'string' && /^[\w-]{1,120}$/.test(id) &&
    typeof name === 'string' && typeof username === 'string' &&
    typeof siteAdmin === 'boolean' && typeof registered === 'boolean' &&
    typeof banned === 'boolean' && typeof customQuota === 'boolean')
  return {
    id, name, username, siteAdmin, registered, banned, customQuota,
    created: number(value.created), quota: quota(value.quota), ...usage(value),
  }
}

// Select only account and metering fields. A missing ban flag or malformed
// quota must never become an enabled account or an unlimited allowance.
export function overview(value: unknown): Overview {
  check(isRecord(value))
  const { registration, stats, users } = value
  check(registration === 'closed' || registration === 'invite' || registration === 'open')
  const limit = number(value.limit)
  check(isRecord(stats) && Array.isArray(users) && limit > 0 && users.length <= limit)
  const accounts = users.map(user)
  check(new Set(accounts.map(({ id }) => id)).size === accounts.length)
  return {
    registration, defaults: quota(value.defaults),
    stats: { users: number(stats.users), active: number(stats.active), banned: number(stats.banned), ...usage(stats) },
    total: number(value.total), offset: number(value.offset), limit, users: accounts,
  }
}

export function sameQuota(a: Quota, b: Quota) {
  return a.storageBytes === b.storageBytes && a.fileBytes === b.fileBytes && a.workspaceLimit === b.workspaceLimit
}

// Converting through a power of two preserves non-MiB quotas returned by the
// server. A positive fraction that rounds to zero must never mean unlimited.
export function fromMiB(amount: number) {
  const bytes = Math.round(amount * MiB)
  if (!Number.isFinite(amount) || amount < 0 || amount > maxBytes / MiB || (amount > 0 && !bytes))
    throw new RangeError('Invalid byte limit')
  return bytes
}
