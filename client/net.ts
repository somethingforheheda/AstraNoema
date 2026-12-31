import { isRecord as record } from './values'
import { watchDatabaseStyle } from './database-style'
import type { Registration, SiteActor } from './site-route'
import { clearTabSessionState, clearTeamCache, clearWorkspaceCache, currentGeneration, sameCacheLogin, stopLocalCache } from './cache-session'

export type Data = Record<string, unknown>
export type IDMap<T> = Record<string, T>
export type Person = {
  portrait?: string
  id: string
  name: string
  kind: string
  username?: string
  email?: string
  disabled?: boolean
}
export type Space = {
  id: string
  name: string
  role: number
  kind: string
  visibility: string
  default_role: number
  owner: string
  admin: boolean
  users: IDMap<number>
  requests: string[]
  requested: boolean
}
export type Block = Data & {
  id: string
  type: string
  html: string
  page?: string
  db?: string
  linked?: boolean
  caption?: string
  media?: { name?: string }
}
export type Page = Data & {
  id: string
  parent?: string | null
  title: string
  blocks: Block[]
  props: Data
  db?: string
  locked?: boolean
  trash?: number | boolean
}
export type Notebook = {
  schema: number
  pages: IDMap<Page>
  dbs: IDMap<import('../public/model.js').ModelDatabase & Data>
  name: string
  home: string | null
  favorites: string[]
}
export type Version = { pages: IDMap<number>; dbs: IDMap<number> }
export type WorkspaceSummary = {
  id: string
  name: string
  icon?: string
  kind?: string
  members: number
  isPrimary: boolean
  current?: boolean
  url: string
}
// A saved rule may explicitly disable a grant. Zero is distinct from a
// missing entry, and page ownership (level 5) is never a column grant.
export type DatabaseAccess = {
  person: string | null
  assigned: number
  onlyAssigned: boolean
  columns: IDMap<{ default: number; grants: IDMap<number> }>
}
export type State = {
  registryAccessFloor?: number
  user: Person
  sidebar?: import('./sidebar-layout').Layout
  workspace?: WorkspaceSummary
  workspaces?: WorkspaceSummary[]
  roles: IDMap<number>
  aiBlocked: IDMap<boolean>
  records: IDMap<boolean>
  pageLocks?: IDMap<boolean>
  dbRoles: IDMap<number>
  owners: IDMap<boolean>
  rules: IDMap<DatabaseAccess>
  schemaLocked: IDMap<boolean>
  readOnly: IDMap<string[]>
  areas: IDMap<string>
  outgoing?: IDMap<boolean>
  published?: IDMap<number>
  upcoming?: {pid: string; due: number; msg: string}[]
  people: Person[]
  spaces: Space[]
  inbox: Data[]
  notifyPrefs?: Record<string, boolean>
  upload: boolean
  public: boolean
  canCreate: boolean
  share: null | { records: boolean; children: boolean; general?: boolean; noCreate?: string[] }
}
export type { Snapshot } from './sync-contract'
export class Issue extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message)
  }
}
export const workspaceBase = location.pathname.match(/^\/w\/[\w-]+/)?.[0] || ''
export const shareBase = location.pathname.match(/^(?:\/w\/[\w-]+)?(\/s\/[\w-]+)/)?.[1] || ''
export const base = workspaceBase + shareBase
export const isPublicPath = Boolean(shareBase)
type RuntimeConfig = import('../public/storage.js').NotebookStore['config'] & {
  aiEnabled?: boolean
  yProtocol?: number
  stagedPages?: number
  bodySearch?: number
  sharedLive?: number
  checkAccount?: boolean
  actor?: Readonly<Person> | null
  lab?: boolean
  public?: boolean
  registration?: Registration
  siteAdmin?: boolean
  siteActor?: SiteActor
  siteHome?: string
}
export const config: RuntimeConfig = {}
let workspace: { id: string; user: string; actor: Readonly<Person> } | undefined
// Only the verified initial sync can bind a destructive operation to a
// workspace. A URL, an arbitrary 404 or an unverified mode reply cannot.
export function bindWorkspace(id: string) {
  const actor = config.actor
  workspace = actor && !isPublicPath && !config.public && id && '/w/' + id === workspaceBase
    ? { id, user: actor.id, actor } : undefined
}
function boundWorkspace() {
  return workspace && workspace.actor === config.actor && workspace.user === config.actor.id ? workspace : undefined
}

export function isLoginScreen(value: unknown) {
  return record(value) && value.team === true && typeof value.ready === 'boolean' &&
    !('actor' in value) && !('siteActor' in value)
}

// Losing a single workspace must not discard the rest of the user's drafts.
// The root may be a site login with no membership in the primary workspace.
export async function clearExpiredLogin(): Promise<boolean> {
  if (isPublicPath) return false
  if (workspaceBase) {
    stopLocalCache()
    const owner = config.actor
    try {
      const response = await fetch('/mode.json', {
        cache: 'no-store', redirect: 'error', signal: globalThis.AbortSignal?.timeout?.(5000),
      })
      if (!response.ok || owner !== config.actor) return false
      const live: unknown = await response.json()
      const actor = record(live) && live.team === true ? (live.siteActor ?? live.actor) : undefined
      const switched = owner && record(actor) && typeof actor.id === 'string' && !!actor.id && actor.id !== owner.id
      if ((!isLoginScreen(live) && !switched) || owner !== config.actor) return false
    } catch { return false }
  }
  await clearTeamCache()
  return true
}
function headers(id?: string) {
  const result: Record<string, string> = { 'Content-Type': 'application/json', 'X-Boundless': '1' }
  if (id) result['X-Actor'] = id
  return result
}
type JsonRoute = '/api/team' | '/api/ai' | '/api/site' | '/api/calendar'
type TextRoute = '/api/extract' | '/api/transcribe'

type SharedRead = (text: string, signal?: AbortSignal) => Promise<Response | undefined> | undefined
let sharedRead: SharedRead | undefined
export function bindSharedReads(read: SharedRead) {
  sharedRead = read
  return () => { if (sharedRead === read) sharedRead = undefined }
}

// Capture the owner BEFORE fetch, including an unauthenticated start. The
// server may respond after a fresh session has already opened in this tab.
export async function post(
  route: JsonRoute | TextRoute, body: BodyInit, signal?: AbortSignal,
  content: Record<string, string> = {}, onHeaders?: (response: Response) => void,
  teamAction?: string,
) {
  // An invited site account may have no local identity yet. Authenticate at
  // the root, leaving the original workspace and invitation in the address bar.
  const site = route === '/api/site' ||
    (teamAction === 'login' && !!config.registration && location.hash?.startsWith('#join='))
  if (site && (isPublicPath || config.public)) throw new Issue(403, '请在个人工作区操作')
  const owner = config.actor
  const account = site ? config.siteActor : undefined
  const scope = boundWorkspace()
  const id = owner?.id
  const sameLogin = () => {
    if (site && account !== config.siteActor) throw new Issue(401, '账号已切换')
    if ((expired && !expiringLogin) || owner !== config.actor || id !== config.actor?.id) throw new Issue(401, '账号已切换')
    if (signal?.aborted) signal.throwIfAborted()
  }
  const current = () => {
    sameLogin()
    if (expired || (owner && owner === signedOut)) throw new Issue(401, '账号已切换')
  }
  current()
  const removal = teamAction === 'workspace-delete' && scope ? currentGeneration() : ''
  // Share only the exact, read-only wire actions. Each tab still verifies
  // its own live identity and authorization before decoding the response.
  const grouped = sharedRead && route === '/api/team' && !site && !isPublicPath && !config.public &&
    (teamAction === 'sync' || teamAction === 'page-bodies') && typeof body === 'string'
    ? sharedRead(body, signal) : undefined
  let response = grouped ? await grouped : undefined
  if (!response) {
    current()
    response = await fetch(site ? route : base + route, {
      method: 'POST', headers: { ...headers(id ?? account?.id), ...content }, body, signal,
      ...(site && { redirect: 'error' }),
    })
  }
  // A sibling's directory or a concurrent sync may report the deletion
  // before the initiating tab gets its acknowledgement. Only this in-flight
  // success may finish, for the original workspace and login.
  const checkReply = removal && response.ok ? () => {
    if (!sameCacheLogin(removal)) throw new Issue(401, '账号已切换')
    if (closedWorkspace === scope && scope === boundWorkspace()) {
      if (signal?.aborted) signal.throwIfAborted()
      return
    }
    current()
  } : current
  if (response.ok && expiringLogin && (teamAction === 'logout' || teamAction === 'password')) sameLogin()
  else checkReply()
  onHeaders?.(response)
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => null)
    current()
    const data = record(result) ? result : {}
    const error = typeof data.error === 'string' ? data.error : undefined
    const message = typeof data.message === 'string' ? data.message : undefined
    if (
      owner && (response.status === 401 || (isPublicPath && response.status === 410)) &&
      error !== '账号或密码不正确'
    ) expire(error, true, !isPublicPath && error === '登录账号已切换，请重新加载' ? 'reset' : 'retry')
    if (scope && scope === boundWorkspace() && (teamAction === 'sync' || teamAction === 'me' || teamAction === 'commit') &&
        (response.status === 404 || response.status === 403) && error === '工作空间不存在') {
      expire('工作空间不存在或已删除', false, 'primary')
      await clearWorkspaceCache(scope.id, scope.user)
    }
    throw new Issue(response.status, message || error || '请求未完成，请重试', data)
  }
  return { response, current: checkReply, sameLogin }
}

export async function readTextResult(
  route: TextRoute, file: Blob, signal: AbortSignal, content: Record<string, string>,
  details?: (data: Record<string, unknown>, text: string) => void,
) {
  const { response, current } = await post(route, file, signal, content)
  const data: unknown = await response.json()
  current()
  if (!record(data) || typeof data.text !== 'string') throw new Issue(502, '未收到有效的文本结果')
  details?.(data, data.text)
  return data.text
}

let closedWorkspace: typeof workspace
let expired = false
let expiringLogin = false
let signedOut: RuntimeConfig['actor']
function clearStaleRoute() {
  if (isPublicPath) return
  try {
    if (typeof history !== 'undefined' && typeof history.replaceState === 'function')
      history.replaceState(null, '', '/')
  } catch { /* optional browser history cleanup */ }
}

function gateEnglish(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem('boundless-appearance') || '{}')
    if (saved?.lang === 'en') return true
    if (saved?.lang === 'zh') return false
  } catch { /* ignore */ }
  return typeof document !== 'undefined' && document.documentElement?.lang === 'en'
}
const gateEnMessages: Record<string, string> = {
  '登录已过期或分享已结束': 'Your session expired or this shared link is no longer active.',
  '分享链接已关闭或过期': 'This shared link is closed or has expired.',
  '此分享会话已经结束': 'This shared session has ended.',
  '登录已过期': 'Your session has expired.',
  '登录账号已切换，请重新加载': 'Your account changed. Reload to continue.',
  '当前账号或工作区已切换': 'Your account or workspace changed.',
  '当前账号已退出或已切换': 'You were signed out or switched accounts.',
  '登录状态已更新，请重新打开工作区': 'Your login changed. Reopen this workspace.',
  '需要重新验证当前账号': 'Please verify your account again.',
  '当前工作空间已不可用': 'This workspace is no longer available.',
  '工作空间不存在或已删除': 'This workspace does not exist or has been deleted.',
  '无法确认登录状态，请重试': 'Could not verify your sign-in state. Try again.',
  '暂时无法连接星念笔记，请检查服务后重试。': 'Unable to connect to AstraNoema. Check the service and try again.',
}

export function expire(message = '登录已过期或分享已结束', clear = true, next: 'retry' | 'primary' | 'reset' = 'retry') {
  if (expired) return
  expired = true
  let target = next
  if (!clear && next === 'primary') closedWorkspace = boundWorkspace()
  if (next === 'reset' && !isPublicPath) {
    clearTabSessionState()
    clearStaleRoute()
  }
  if (clear && !isPublicPath) {
    expiringLogin = true
    void clearExpiredLogin().then((cleared) => {
      if (!cleared) return
      if (target === 'retry') target = 'reset'
      clearStaleRoute()
    })
  }
  const en = gateEnglish()
  document.body.replaceChildren()
  document.title = en ? 'AstraNoema · 星念笔记' : '星念笔记 · AstraNoema'
  const main = document.createElement('div')
  main.className = 'bl-gate'
  const action = document.createElement('button')
  action.className = 'btn border'
  action.textContent = next === 'primary'
    ? (en ? 'Back to primary workspace' : '返回主工作空间')
    : (en ? 'Reopen' : '重新打开')
  action.onclick = () => (target === 'primary' || target === 'reset') ? location.replace('/') : location.reload()
  main.append(en && Object.hasOwn(gateEnMessages, message) ? gateEnMessages[message] : message, action)
  document.body.append(main)
  window.dispatchEvent(new Event('bl:end'))
}
export async function send<T = Data>(
  action: string,
  body: Data = {},
  endpoint: JsonRoute = '/api/team',
  signal?: AbortSignal,
  logoutOwner?: () => boolean,
): Promise<T> {
  const team = !isPublicPath && endpoint === '/api/team'
  const deleting = team && action === 'workspace-delete'
  const scope = deleting ? boundWorkspace() : undefined
  if (deleting && !scope) throw new Issue(409, '工作空间尚未确认')
  const checkStyle = endpoint === '/api/team' && action === 'sync' ? watchDatabaseStyle() : undefined
  const { response, current, sameLogin } = await post(
    endpoint, JSON.stringify({ ...body, action }), signal, {}, undefined, team ? action : undefined,
  )
  const data: T = await response.json()
  if (team && (action === 'logout' || action === 'password')) {
    // An acknowledged logout always upgrades a concurrent child 401 probe
    // to global cleanup. Never join a different login's cleanup.
    sameLogin()
    if (logoutOwner && !logoutOwner()) return data
    if (!expiringLogin) current()
    if (action === 'logout' && !expiringLogin) {
      signedOut = config.actor
      window.dispatchEvent(new Event('bl:end'))
    }
    await clearTeamCache()
    sameLogin()
  } else {
    current()
    checkStyle?.(response)
    if (scope) {
      if (scope !== boundWorkspace() || !record(data) || data.ok !== true) throw new Issue(502, '未确认工作空间删除结果')
      if (closedWorkspace === scope) return data
      signedOut = config.actor
      window.dispatchEvent(new Event('bl:end'))
      await clearWorkspaceCache(scope.id, scope.user)
      sameLogin()
    }
  }
  return data
}
// Browsers cap fetch keepalive request bodies at 64 KiB. Keep headroom for
// headers and UTF-8 expansion while keeping the same actor and session fences.
const KEEPALIVE_MAX_BYTES = 60_000
export function sendKeepalive(action: 'commit', body: Data): boolean {
  if (isPublicPath || config.public) return false
  const owner = config.actor
  const id = owner?.id
  if (expired || expiringLogin || !owner || !id || owner === signedOut) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  let payload: string
  try {
    payload = JSON.stringify({ ...body, action })
  } catch {
    return false
  }
  if (payload.length > KEEPALIVE_MAX_BYTES) return false
  if (payload.length * 3 > KEEPALIVE_MAX_BYTES && new TextEncoder().encode(payload).byteLength > KEEPALIVE_MAX_BYTES)
    return false
  try {
    void fetch(base + '/api/team', {
      method: 'POST',
      headers: headers(id),
      body: payload,
      keepalive: true,
    }).catch(() => {})
    return true
  } catch {
    return false
  }
}
export const ai = <T = Data>(action: string, data: Data = {}, signal?: AbortSignal) =>
  send<T>(action, data, '/api/ai', signal)

// Inline AI results use the regular editor commit path. Check live presence
// before mutating the editor, then check again on the server at commit time.
export async function checkAiWrite(...pages: string[]) {
  await ai('check-ai-write', { pages: [...new Set(pages)] })
}
