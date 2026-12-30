import { isRecord } from './values'
import {
  h,
  div,
  span,
  icon,
  btn,
  input,
  line,
  prettyTime,
  preferences,
  confirmAction,
  toast,
  copyText,
} from '../public/ui.js'
import { Issue, send, type Data, type Person } from './net'
import { action, badge, box, button, check, clip, flex, quiet, row, stack, sub, write } from './widgets'
import { setupPrompt } from './mcp-setup'
import {
  approvalBadge,
  approvalGroup,
  approvalSummary,
  hasWriteRights,
  normalizeApproval,
} from './mcp-approval'
import './connections.css'

type TargetKind = 'pages' | 'dbs'
type ReviewDecision = 'approve' | 'reject' | 'undo'

export type McpOption = {
  id: string
  kind: TargetKind
  title: string
}

type McpOptionsResponse = {
  items: McpOption[]
}

export type McpGrant = {
  all: boolean
  children: boolean
  pages: string[]
  dbs: string[]
  rights: string[]
  approval?: string
}

export type McpConnection = {
  id: string
  name: string
  grant: McpGrant
  used: number
  created?: number
  kind: string
  expires: number | null
}

export type LegacyApiKey = {
  id: string
  name: string
  expires: number
  write: boolean
}

export type McpActivityTarget = {
  id?: string
  title: string
}

export type McpActivity = {
  id: string
  created: number
  tool: string
  status: string
  connection: string
  targets: McpActivityTarget[]
  summary: string
  details: string
  expires: number
  undoUntil: number
}

export type ConnectionsData = {
  connections: McpConnection[]
  legacy: LegacyApiKey[]
  endpoint: string
  activity: McpActivity[]
}

type OAuthInfo = {
  name: string
  redirect: string
  scope?: string
  expires?: number
}

type OAuthDecideReply = {
  redirect: string
}

type ApiCreateReply = {
  token: string
  connection?: string
}

type DisconnectTarget = {
  id: string
  name: string
}


const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback

const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return String(error)
}

function parseGrant(value: unknown): McpGrant {
  const rec = isRecord(value) ? value : {}
  return {
    all: rec.all === true,
    children: rec.children === true,
    pages: asStringList(rec.pages),
    dbs: asStringList(rec.dbs),
    rights: asStringList(rec.rights),
    approval: typeof rec.approval === 'string' ? rec.approval : undefined,
  }
}

function parseConnection(value: unknown): McpConnection | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    grant: parseGrant(value.grant),
    used: asNumber(value.used),
    created: typeof value.created === 'number' && Number.isFinite(value.created) ? value.created : undefined,
    kind: asString(value.kind, 'oauth'),
    expires: typeof value.expires === 'number' && Number.isFinite(value.expires) ? value.expires : null,
  }
}

function parseLegacyKey(value: unknown): LegacyApiKey | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    expires: asNumber(value.expires),
    write: Boolean(value.write),
  }
}

function parseActivity(value: unknown): McpActivity | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  const targets: McpActivityTarget[] = Array.isArray(value.targets)
    ? value.targets
        .filter(isRecord)
        .map((t) => ({ id: typeof t.id === 'string' ? t.id : undefined, title: asString(t.title) }))
    : []
  return {
    id: value.id,
    created: asNumber(value.created),
    tool: asString(value.tool),
    status: asString(value.status),
    connection: asString(value.connection),
    targets,
    summary: asString(value.summary),
    details: asString(value.details),
    expires: asNumber(value.expires),
    undoUntil: asNumber(value.undoUntil),
  }
}

function readConnectionsData(raw: ConnectionsData | Data): ConnectionsData {
  if (!isRecord(raw)) return { connections: [], legacy: [], endpoint: '', activity: [] }
  return {
    connections: Array.isArray(raw.connections)
      ? raw.connections.map(parseConnection).filter((item): item is McpConnection => item !== null)
      : [],
    legacy: Array.isArray(raw.legacy)
      ? raw.legacy.map(parseLegacyKey).filter((item): item is LegacyApiKey => item !== null)
      : [],
    endpoint: asString(raw.endpoint),
    activity: Array.isArray(raw.activity)
      ? raw.activity.map(parseActivity).filter((item): item is McpActivity => item !== null)
      : [],
  }
}

const rights: Record<string, string> = {
  read: '读取内容',
  search: '搜索笔记',
  create: '新建页面与记录',
  update: '编辑已有内容',
  upload: '上传附件',
  delete: '删除和恢复',
}
const states: Record<string, string> = {
  pending: '待确认',
  applied: '已执行',
  undone: '已撤销',
  rejected: '已拒绝',
  expired: '已过期',
  stale: '已失效 · 内容已更新',
  read: '已读取',
}
const pretty = (x: number) => prettyTime(x, true)
function scopeForm(items: McpOption[], previous?: McpGrant) {
  const active = new Set<string>(previous?.rights || ['read', 'search'])
  const enabled = (r: string) => !previous || (previous.rights || []).includes(r)
  const selected = new Set<string>()
  for (const kind of ['pages', 'dbs'] as const) for (const id of previous?.[kind] || []) selected.add(kind + '/' + id)
  // Keep retired grants visible and removable without disclosing old titles.
  const available = new Set(items.map(x => x.kind + '/' + x.id))
  const missing: McpOption[] = []
  for (const kind of ['pages', 'dbs'] as const) for (const id of previous?.[kind] || []) {
    if (!available.has(kind + '/' + id)) missing.push({ kind, id, title: '已移除或不可用 · ' + id })
  }
  items = [...missing, ...items]
  let all = previous?.all === true,
    children = previous?.children === true
  const buttons = div('mc-segment'),
    list = div('mc-targets'),
    count = span('bl-sub'),
    source = stack()
  const query = input('', '搜索页面或数据库', () => render(), { 'aria-label': '搜索页面或数据库' })
  const search = div('mc-search', icon('search', 16), query)
  function render() {
    count.textContent = '已选 ' + selected.size + ' 项'
    const term = query.value.trim().toLowerCase()
    const visible = items.filter(
      (x) =>
        (!previous || previous.all || (previous[x.kind] || []).includes(x.id)) &&
        (!term || x.title.toLowerCase().includes(term) || x.id.includes(term)),
    )
    list.replaceChildren()
    let at = 0
    function more() {
      for (const x of visible.slice(at, at + 60)) {
        const key = x.kind + '/' + x.id,
          db = x.kind === 'dbs'
        const el = check('', selected.has(key), (yes: boolean) => {
          if (yes) selected.add(key)
          else selected.delete(key)
          count.textContent = '已选 ' + selected.size + ' 项'
        })
        el.append(
          icon(db ? 'table' : 'page', 16),
          span('truncate', x.title),
          span('mc-meta', db ? '数据库' : '页面'),
        )
        el.title = x.title + ' · ' + x.id
        list.append(el)
      }
      at += 60
      if (at < visible.length)
        list.append(
          quiet('加载更多', (b: HTMLElement) => {
            b.remove()
            more()
          }),
        )
    }
    more()
    if (!visible.length) list.append(sub('没有可授权的匹配项'))
  }
  const kids = check('包含子页面及其自有数据库', children, (yes: boolean) => {
    children = yes
  })
  if (previous && !previous.all && !previous.children) kids.hidden = true
  if (missing.length) source.append(sub('取消勾选可移除失效授权。保留时，内容恢复可用后仍受原授权范围限制。'))
  source.append(search, list, row(flex(kids), count))
  const allHint = sub('允许访问账号当前及以后可访问的内容，仍受页面 AI 限制。')
  function choose(value: boolean) {
    if (value && previous && !previous.all) return
    all = value
    source.hidden = all
    allHint.hidden = !all
    for (const [i, b] of Array.from<HTMLButtonElement>(buttons.querySelectorAll('button')).entries())
      b.setAttribute('aria-pressed', String(!!i === all))
  }
  buttons.append(btn(null, '指定页面或数据库', () => choose(false), 'btn'))
  if (!previous || previous.all) buttons.append(btn(null, '全部可访问内容', () => choose(true), 'btn'))
  choose(all)
  render()
  const perms = div('mc-perms')
  const approval = approvalGroup(
    previous ? previous.approval : 'review',
    () => hasWriteRights(active),
    Boolean(previous),
  )
  for (const [key, label] of Object.entries(rights)) {
    const field = check(label, active.has(key), (yes: boolean) => {
      if (key === 'read' || !enabled(key)) return
      if (yes) active.add(key)
      else active.delete(key)
      approval.sync()
    })
    field.dataset.right = key
    const checkbox = field.querySelector('input')
    if (checkbox) checkbox.disabled = key === 'read' || !enabled(key)
    perms.append(field)
  }
  approval.sync()
  const el = div(
    'mc-form',
    h('strong', '', '访问范围'),
    buttons,
    source,
    allHint,
    line(),
    h('strong', '', '允许的操作'),
    perms,
    line(),
    approval.el,
  )
  return {
    el,
    value(): McpGrant {
      const nextAll = previous && !previous.all ? false : all
      if (!nextAll && !selected.size) throw Error('请先选择一个页面或数据库')
      const ids = (kind: TargetKind): string[] => {
        if (nextAll) return []
        const picked = [...selected].filter((x) => x.startsWith(kind + '/')).map((x) => x.slice(kind.length + 1))
        return previous && !previous.all ? picked.filter((id) => (previous[kind] || []).includes(id)) : picked
      }
      const nextRights = previous
        ? [...active].filter((r) => (previous.rights || []).includes(r))
        : [...active]
      return {
        all: nextAll,
        children: !nextAll && children && (!previous || previous.all || previous.children === true),
        pages: ids('pages'),
        dbs: ids('dbs'),
        rights: nextRights,
        approval: approval.value(),
      }
    },
  }
}

export async function consent(actor: Pick<Person, 'name'> | Data, id: string) {
  preferences()
  const card = div('mc-consent'),
    main = div('mc-screen', card)
  document.title = '授权连接 · 星念笔记 · AstraNoema'
  document.querySelector('#boot')?.replaceWith(main)
  const back = btn(null, '返回星念笔记', () => location.replace('/'), 'btn border')
  try {
    const [app, catalog] = await Promise.all([
      send<OAuthInfo>('oauth-info', { id }),
      send<McpOptionsResponse>('mcp-options'),
    ])
    const form = scopeForm(Array.isArray(catalog?.items) ? catalog.items : []),
      error = div('bl-error')
    const decide = async (allow: boolean) => {
      try {
        error.textContent = ''
        const reply = await send<OAuthDecideReply>('oauth-decide', { id, allow, grant: allow ? form.value() : undefined })
        location.replace(reply.redirect)
      } catch (e) {
        error.textContent = errorText(e)
      }
    }
    card.append(
      row(
        h('img', { src: '/boundless.svg', width: 32, height: 32, alt: '' }),
        flex(h('strong', '', '星念笔记 · AstraNoema')),
        badge(asString(actor.name)),
      ),
      h('h1', '', app.name + ' 请求访问你的笔记'),
      sub('应用名称由客户端提供。请核对回调地址，仅允许你刚刚发起的连接。'),
      h('code', 'mc-uri', app.redirect),
      form.el,
      error,
      div(
        'mc-footer',
        button('取消', () => decide(false)),
        action('允许访问', () => decide(true)),
      ),
    )
  } catch (e) {
    card.append(h('h2', '', '无法授权'), sub(errorText(e)), back)
  }
}

function clientSetup(endpoint: string) {
  return div(
    'mc-setup',
    flex(h('strong', '', '连接 AI 客户端'), sub('把提示词发给你正在使用的 AI，首次连接时在浏览器确认权限。')),
    action('复制配置提示词', () => copyText(setupPrompt(endpoint)), 'duplicate'),
  )
}

export function connections(
  root: HTMLElement,
  raw: ConnectionsData | Data,
  reload: () => Promise<void>,
  refresh: () => Promise<void>,
) {
  const data = readConnectionsData(raw)
  const open = async (prev?: McpConnection) => {
    const options = await send<McpOptionsResponse>('mcp-options')
    if (!root.isConnected) return
    const form = scopeForm(Array.isArray(options?.items) ? options.items : [], prev?.grant)
    const name = input('', '例如自动记录日报', null, { maxLength: 50, 'aria-label': '令牌名称' })
    const stillTop = () => {
      const dialog = form.el.closest('.modal')
      return Boolean(dialog && dialog === document.querySelector('#dialog > .dim:last-child .modal'))
    }
    const save = async () => {
      const grant = form.value()
      if (prev) {
        await send('mcp-restrict', {
          id: prev.id,
          previousApproval: normalizeApproval(prev.grant?.approval),
          grant,
        })
        toast('已更新授权范围')
        if (stillTop()) await reload()
      } else {
        if (!name.value.trim()) throw Error('请填写令牌名称')
        const created = await send<ApiCreateReply>('api-create', { name: name.value.trim(), grant })
        if (!stillTop()) return
        box(
          '妥善保存个人令牌',
          [
            sub('仅显示这一次，90 天后过期。只用于本机回环或 SSH 的 MCP 桥接。'),
            clip(created.token, '复制令牌'),
            sub('用 BOUNDLESS_TEAM_PORT 和 BOUNDLESS_TEAM_TOKEN 配置桥接，端口与 --port 一致。'),
          ],
          action('完成', reload),
        )
      }
    }
    box(
      prev ? '调整授权 · ' + prev.name : '创建个人令牌',
      [prev ? sub('可随时更改审批模式。扩大访问范围或增加操作权限需重新授权。') : name, form.el],
      row(button('返回', reload), action(prev ? '保存' : '创建令牌', save)),
      540,
    )
  }
  const disconnect = (a: DisconnectTarget, legacy = false) =>
    confirmAction(
      '断开连接？',
      a.name + ' 将无法继续访问笔记。',
      async () => {
        await send(legacy ? 'api-delete' : 'mcp-disconnect', { id: a.id })
        await refresh()
      },
      '断开',
      true,
    )
  const queue = div('mc-log')
  const review = async (id: string, decision: ReviewDecision) => {
    try {
      await write('mcp-review', { id, decision })
    } catch (error) {
      // Another tab can advance the document while this dialog is open.
      if (error instanceof Issue && [403, 409, 423].includes(error.status)) {
        await refresh()
        if (error.data.code === 'revision_conflict') {
          toast('内容已更新，旧申请已失效')
          return
        }
      }
      throw error
    }
    toast(decision === 'approve' ? '已写入笔记' : decision === 'undo' ? '已撤销修改' : '已拒绝')
    await refresh()
  }
  const describe = (a: McpActivity) => {
    const item = h('details', 'mc-detail'),
      pending = a.status === 'pending'
    item.append(
      h(
        'summary',
        '',
        flex(div('truncate', a.summary), sub(a.connection + ' · ' + pretty(a.created))),
        badge(states[a.status] || a.status),
      ),
    )
    const body = stack()
    for (const t of a.targets) body.append(row(icon('page', 15), span('truncate', t.title)))
    if (pending) {
      const marker = '\n\n操作参数\n'
      const split = a.details.lastIndexOf(marker)
      const preview = split < 0 ? a.details : a.details.slice(0, split)
      body.append(h('div', 'mc-preview', preview))
      if (split >= 0)
        body.append(
          h(
            'details',
            'mc-args',
            h('summary', '', '操作参数 · ' + a.tool),
            h('pre', 'mc-preview', a.details.slice(split + marker.length)),
          ),
        )
      body.append(
        sub('确认截止 ' + pretty(a.expires)),
        row(
          button('拒绝', () => review(a.id, 'reject')),
          action('确认写入', () => review(a.id, 'approve')),
        ),
      )
    } else if (a.undoUntil > Date.now()) {
      if (a.details) body.append(h('div', 'mc-preview', a.details))
      body.append(button('撤销修改', () => review(a.id, 'undo'), 'btn border', 'undo'))
    }
    item.append(body)
    return item
  }
  const pending = data.activity.filter((a) => a.status === 'pending')
  if (pending.length)
    root.append(h('strong', '', '待确认 · ' + pending.length), ...pending.map(describe), line())
  if (data.endpoint) root.append(clientSetup(data.endpoint))
  const tokens = stack(
    sub('通过 OAuth 连接无需创建个人令牌。个人令牌供本机脚本和 SSH 桥接使用。'),
    row(quiet('创建个人令牌', () => open(), 'plus')),
  )
  const tokenCount = data.legacy.length + data.connections.filter((a) => a.kind === 'pat').length
  if (data.endpoint) root.append(row(flex(h('strong', '', '我的连接')), quiet('刷新', refresh)))
  else root.append(row(flex(h('strong', '', '个人令牌')), quiet('刷新', refresh)))
  for (const a of data.connections) {
    const g = a.grant
    const where = g.all ? '全部可访问内容' : g.pages.length + ' 页 · ' + g.dbs.length + ' 个数据库'
    const mode = normalizeApproval(g.approval)
    const writable = hasWriteRights(g.rights)
    const destination = a.kind === 'pat' ? tokens : root
    destination.append(
      div(
        'mc-link' + (mode === 'trusted' ? ' is-trusted' : ''),
        row(
          flex(h('strong', 'truncate', a.name)),
          badge(a.kind === 'pat' ? '个人令牌' : 'OAuth'),
          writable ? approvalBadge(mode) : badge('只读'),
        ),
        sub(where + ' · ' + g.rights.map((x) => rights[x]).join('、')),
        writable ? approvalSummary(mode) : null,
        sub(
          (a.used ? '最近使用 ' + pretty(a.used) : '尚未使用') +
            (a.expires ? ' · 到期 ' + pretty(a.expires) : ''),
        ),
        row(
          quiet('调整权限', () => open(a)),
          button('断开', () => disconnect(a), 'btn small danger'),
        ),
      ),
    )
  }
  for (const a of data.legacy)
    tokens.append(
      row(
        flex(a.name, sub('旧版令牌 · ' + (a.write ? '读写' : '只读') + ' · 到期 ' + pretty(a.expires))),
        quiet('撤销', () => disconnect(a, true)),
      ),
    )
  if (data.endpoint && !data.connections.some((a) => a.kind !== 'pat'))
    root.append(sub('还没有连接应用。'))
  root.append(
    data.endpoint
      ? h(
          'details',
          'mc-disclosure mc-advanced',
          h(
            'summary',
            '',
            icon('right', 14),
            '高级选项 · 个人令牌' + (tokenCount ? '（' + tokenCount + '）' : ''),
          ),
          tokens,
        )
      : tokens,
  )
  for (const a of data.activity) if (a.status !== 'pending') queue.append(describe(a))
  if (queue.childElementCount) root.append(line(), h('strong', '', '最近操作'), queue)
}
