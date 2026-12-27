import { S, sessionOwner } from '../public/state.js'
import { setMediaPreloadGate } from '../public/media-preload.js'
import type { Page, WorkspaceSummary } from './net'
import { workspaceBase, isPublicPath } from './net'
import { registryFloor, sameCacheAccess } from './cache-access'
import { active, currentGeneration } from './cache-session'
import { runtimeAvailable, stopReads } from './asset-bridge'
import { createAssetRepository } from './asset-db'
import { retireMissingSpaces } from './asset-retention'
import {
  attachments,
  removedSources,
  readablePage,
  referenced,
  sameFiles,
  type RemovedSources,
} from './asset-sources'
import type { AssetLease, AssetUsage } from './asset-contract'
import type { AssetSettings } from './cache-panel-contract'
import { mayPreload, readSettings, settingsKey, scopeHash, storageBudget, validSettings } from './asset-policy'

export const repository = createAssetRepository()
const clearKey = 'bn-media-cleared'

type Session = {
  scope: string
  access: number
  registryAccessFloor?: number
  settings: AssetSettings
  current: () => boolean
  lease: AssetLease | null
  budget: number
  controller: AbortController
  waiting?: boolean
  reviewPending?: boolean
  removed: RemovedSources
}
let state: Session | undefined
let ready: Promise<Session | undefined> | undefined
let generation = 0
let sweep = 0
let usageCheck = 0
let markerKey = ''
let watching = false

function live(session: Session) {
  return session === state && session.current() && !session.controller.signal.aborted
}
export function checkSession(session: Session) {
  if (!live(session)) throw new DOMException('Session changed', 'AbortError')
}
function cancel(session: Session) {
  session.controller.abort()
  // A tab retired by a different login must not stop the new controller.
  if (session.lease && active(currentGeneration())) stopReads(session.lease)
}
export function stop() {
  generation++
  clearTimeout(sweep)
  sweep = 0
  if (state) cancel(state)
  state = undefined
  ready = undefined
  if (watching) removeEventListener('storage', storageChange)
  watching = false
  setMediaPreloadGate(() => false)
}

function updatePreload(s: Session) {
  setMediaPreloadGate(() => live(s) && !S.disconnected && s.settings.enabled && mayPreload(s.settings.preload))
}

async function updatePreferences(s: Session, settings: AssetSettings) {
  checkSession(s)
  if (s.lease && s.settings.enabled && settings.enabled) {
    // Don't retire a whole lease just to stop automatic metadata loading.
    // Active playback and users of the same file in other tabs must survive.
    const limitChanged = s.settings.limit !== settings.limit
    s.settings = settings
    updatePreload(s)
    if (limitChanged) await refreshBudget(s)
    return
  }
  if (!settings.enabled) setMediaPreloadGate(() => false)
  await open(s.access, markerKey, true)
}

async function estimate(settings: AssetSettings, usage: AssetUsage) {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
  return storageBudget(settings.limit, usage.total, estimate)
}

// At the browser's hard quota even an update of a counter can fail. Keep
// the authenticated catalog and its clear button available in that case.
function overQuota(error: unknown) {
  if (!error || typeof error !== 'object' || !('name' in error) || error.name !== 'QuotaExceededError') throw error
}

async function activate(session: Session) {
  const { scope, access, registryAccessFloor } = session
  const current = () => live(session) && !S.disconnected
  try {
    return await repository.activate(scope, access, current, registryAccessFloor)
  } catch (error) {
    overQuota(error)
    // An epoch upgrade can roll back both retirement and creation. A
    // delete-only transaction releases the obsolete files even at hard quota.
    const previous = current() && (await repository.current(scope))
    // A directory-only change is not a reason to purge existing pins at
    // hard quota. Leave the retired lease inaccessible until the next retry.
    if (!previous || previous.access >= access || !current() ||
        sameCacheAccess(previous.access, access, registryAccessFloor)) throw error
    await repository.clear(scope, current, previous)
    if (!current()) throw error
    return repository.activate(scope, access, current, registryAccessFloor)
  }
}

async function begin(session: Session, retry: boolean): Promise<Session | undefined> {
  checkSession(session)
  if (!session.settings.enabled) return session
  if (S.disconnected) {
    session.waiting = true
    return
  }
  if (!(await runtimeAvailable(retry))) return
  checkSession(session)
  if (S.disconnected) {
    session.waiting = true
    return
  }
  localStorage.setItem(markerKey, '1')
  const lease = await activate(session)
  checkSession(session)
  await repository
    .observe(lease, { revision: S.rev, current: () => live(session) && !S.disconnected })
    .catch(overQuota)
  checkSession(session)
  const usage = await repository.usage(lease)
  const budget = await estimate(session.settings, usage)
  checkSession(session)
  if (usage.total > budget) await repository.trim(lease, budget).catch(overQuota)
  checkSession(session)
  usageCheck = 0
  session.lease = lease
  session.budget = budget
  if (usage.files) scheduleReview()
  return session
}

function storageChange(event: StorageEvent) {
  const s = state
  if (!s || !live(s)) return
  if (event.key === settingsKey(s.scope)) {
    void updatePreferences(s, readSettings(s.scope)).catch(() => {})
  } else if (event.key === clearKey && event.newValue?.startsWith(s.scope + ':')) {
    void open(s.access, markerKey, true)
  }
}

// Run outside the editor's initial render, including when an account that
// used to be a member may now enter as a guest only.
export async function pruneSpaces(access: number, list: WorkspaceSummary[], before: number) {
  const team = S.team,
    info = team?.info,
    token = currentGeneration()
  if (!info?.workspaces?.length || info.workspaces !== list || isPublicPath || info.public || !active(token)) return
  const owner = sessionOwner()
  const current = () =>
    owner() && active(token) && !S.disconnected && !team.ended && team.info === info && info.workspaces === list && team.access === access
  await retireMissingSpaces(
    repository,
    info.workspaces,
    info.user.id,
    workspaceBase.slice(3),
    access,
    ['owner', 'admin', 'member'].includes(info.user.kind),
    current,
    (lease) => {
      try { localStorage.removeItem(settingsKey(lease.scope)) } catch { /* optional preference */ }
      stopReads(lease)
    },
    before,
  )
}

// Derive the cache identity from the verified session, never from a URL
// argument or media metadata. No cookies or account names enter IndexedDB.
export async function open(access: number, marker: string, renew = false) {
  const team = S.team,
    actor = team?.info?.user,
    token = currentGeneration()
  if (!team || !actor || access !== team.access) return
  const allowed = () =>
    !isPublicPath && !team.public && !team.ended && ['owner', 'admin', 'member'].includes(team.info.user.kind)
  if (!allowed() || !active(token)) {
    stop()
    return
  }
  const owner = sessionOwner()
  const current = () => owner() && active(token) && allowed() && team.access === access
  if (!renew && state?.access === access && live(state)) {
    const existing = await session(true)
    if (existing?.lease) scheduleReview()
    return
  }
  const intent = ++generation
  const old = state
  if (old) cancel(old)
  state = undefined
  markerKey = marker
  if (!watching) {
    watching = true
    addEventListener('storage', storageChange)
  }
  ready = (async () => {
    const scope = await scopeHash(workspaceBase.slice(3), actor.id)
    if (intent !== generation || !current()) return
    const settings = readSettings(scope)
    const next: Session = {
      scope,
      settings,
      access,
      registryAccessFloor: workspaceBase ? undefined : registryFloor(team.info),
      current,
      lease: null,
      budget: 0,
      controller: new AbortController(),
      removed: { files: new Set(), branches: new Set() },
    }
    state = next
    const opened = await begin(next, renew)
    if (live(next)) updatePreload(next)
    return opened
  })().catch(() => undefined)
  await ready
}

export async function usable(lease: AssetLease) {
  const active = await repository.current(lease.scope)
  return active?.access === lease.access && active.generation === lease.generation
}

// Only a verified foreground session can reacquire a retired or evicted store.
// A worker handshake must never reactivate a partition on its own.
export async function session(recover = false): Promise<Session | undefined> {
  const pending = ready
  const s = await pending
  if (pending !== ready) return
  if (!recover || S.disconnected) return s && live(s) ? s : undefined
  const previous = state
  if (!previous || !live(previous)) return
  if (s && (!s.lease || (await usable(s.lease)))) return live(s) ? s : undefined
  if (!live(previous) || S.disconnected) return
  await open(previous.access, markerKey, true)
  return session()
}
export async function workerLease() {
  const s = await session()
  if (!s?.lease || !s.settings.enabled || S.disconnected) return null
  if (Date.now() > usageCheck) {
    usageCheck = Date.now() + 60_000
    if (!s.budget) await refreshBudget(s)
    else void refreshBudget(s).catch(() => {})
  }
  if (!(await usable(s.lease)) || !live(s) || S.disconnected) return null
  return { lease: s.lease, budget: s.budget }
}

export async function refreshBudget(s: Session) {
  checkSession(s)
  if (!s.lease) return
  const usage = await repository.usage(s.lease)
  const budget = await estimate(s.settings, usage)
  checkSession(s)
  s.budget = budget
  if (usage.total <= budget) return usage
  const total = await repository.trim(s.lease, budget).catch(overQuota)
  checkSession(s)
  if (total === undefined || total === usage.total) return usage
  const after = await repository.usage(s.lease)
  const adjusted = await estimate(s.settings, after)
  checkSession(s)
  s.budget = adjusted
  return after
}

export async function clearAssets(s: Session) {
  checkSession(s)
  cancel(s)
  try {
    await repository.clear(s.scope, () => state === s && s.current(), s.lease ?? undefined)
    if (s !== state || !s.current()) return
    localStorage.setItem(clearKey, s.scope + ':' + crypto.randomUUID())
  } finally {
    if (s === state && s.current()) await open(s.access, markerKey, true)
  }
}

export async function configure(s: Session, settings: AssetSettings) {
  checkSession(s)
  if (!validSettings(settings)) throw Error('缓存设置无效')
  if (s.lease && settings.enabled && settings.limit < s.settings.limit) {
    const usage = await repository.usage(s.lease)
    checkSession(s)
    if (settings.limit < usage.pinned) throw Error('已固定的附件超过所选上限，请先取消部分固定。')
  }
  localStorage.setItem(settingsKey(s.scope), JSON.stringify(settings))
  if (settings.enabled) await updatePreferences(s, settings)
  else {
    setMediaPreloadGate(() => false)
    await clearAssets(s)
  }
}

// Delete an attachment only when its last readable source goes away. Pins
// account for all current IDs, including explicitly skipped large files.
async function reconcile(s: Session, lease: AssetLease) {
  const base = S.base,
    revision = S.rev
  if (!base || S.disconnected) return
  const pending = s.removed
  const current = () =>
    live(s) && !S.disconnected && S.base === base && S.rev === revision && s.removed === pending
  const source = { revision, current }
  if (!(await repository.observe(lease, source)) || !current()) return
  const files = await repository.catalog(lease)
  if (!current()) return
  const ids = new Set(pending.files)
  for (const row of files) ids.add(row.file.id)
  const kept = await referenced(ids, current, pending.branches)
  if (!kept || !current()) return
  const pins = new Map<string, string[]>()
  for (const row of files) {
    for (const page of row.pages) {
      if (!pins.has(page)) pins.set(page, [])
      pins.get(page)?.push(row.file.id)
    }
    // An explicit partial pin is valid only for the same set of attachments.
    // A skipped ID describes membership, never a right to read the file.
    for (const [page, omitted] of row.skippedByPage ?? []) pins.get(page)?.push(...omitted)
  }
  for (const [id, files] of pins) {
    if (!current()) return
    const page = readablePage(id, base)
    if ((!page || !sameFiles(files.sort(), attachments(page))) && !(await repository.pin(lease, id, [], source))) return
  }
  if (!current()) return
  if (kept.length !== ids.size) {
    await repository.retain(lease, kept, [...ids], source)
    if (!current()) return
    for (const id of kept) ids.delete(id)
    for (const id of ids) stopReads(lease, id)
  }
  pending.files.clear()
  pending.branches.clear()
  s.reviewPending = false
}

export function scheduleReview() {
  // Adding an attachment can invalidate a pin without removing a source.
  // If a newer tab rejects this review, retry on the next delta, not a timer loop.
  if (state) state.reviewPending = true
  if (sweep) return
  sweep = window.setTimeout(() => {
    sweep = 0
    const s = state
    if (s?.lease && live(s) && !S.disconnected) {
      const revision = S.rev,
        base = S.base
      void reconcile(s, s.lease)
        .catch(() => {})
        .finally(() => {
          if (live(s) && (revision !== S.rev || base !== S.base)) scheduleReview()
        })
    }
  }, 700)
}

export async function reviewChanges(old: (Page | undefined)[]) {
  if (state?.waiting && live(state) && !S.disconnected) {
    void open(state.access, markerKey, true)
    return
  }
  const s = state
  if (!s?.lease || !live(s) || S.disconnected) return
  if (
    old.length > 24 ||
    old.some((page) => {
      if (!page) return true
      const next = S.base.pages[page.id]
      return (
        !next ||
        next.trash !== page.trash ||
        next.parent !== page.parent ||
        attachments(page).length ||
        attachments(next).length
      )
    })
  ) {
    // Publish the revision before the idle sweep so a lagging window cannot
    // discard files already referenced by this newer projection.
    void repository
      .observe(s.lease, { revision: S.rev, current: () => live(s) && !S.disconnected })
      .catch(() => {})
    const changes = await removedSources(old, () => live(s))
    if (!changes || !live(s)) return
    // A long scan can finish after a newer delta. Merge both and make
    // in-flight sweeps recheck the union before removing or clearing it.
    if (changes.files.size || changes.branches.size) {
      for (const id of s.removed.files) changes.files.add(id)
      for (const id of s.removed.branches) changes.branches.add(id)
      s.removed = changes
    }
    scheduleReview()
  } else if (s.reviewPending) scheduleReview()
}
