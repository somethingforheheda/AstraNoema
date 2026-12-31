import { isRecord } from './values'
import { S, title, type NavigationOptions } from '../public/state.js'
import { div, h, icon, span } from '../public/ui.js'
import type { ChatActivity, ReplyDetails } from './chat-requests'
import type { Notebook, Page } from './net'
import { cfg } from './ai-config'
import { face } from './agent-ui'
import { quiet, sub } from './widgets'

export type TraceEventKind =
  | 'start'
  | 'sources'
  | 'search'
  | 'read'
  | 'query'
  | 'draft'
  | 'review'
  | 'checklist'
  | 'correction'
  | 'retry'
  | 'research'
  | 'subagent'

const symbols: Record<TraceEventKind, string> = {
  start: 'bulb',
  sources: 'book',
  search: 'search',
  read: 'page',
  query: 'table',
  draft: 'pen',
  review: 'checkSquare',
  checklist: 'checkSquare',
  correction: 'search',
  retry: 'refresh',
  research: 'search',
  subagent: 'people',
}

export type TraceVisit = (page: Page, options?: NavigationOptions) => void

export type TraceOperation = {
  tool?: string
  arguments?: Record<string, unknown>
}

export type TraceChecklistItem = {
  name: string
  status: string
}

export type TraceEventInput = ChatActivity

export type TraceMessage = Pick<ReplyDetails, 'activity' | 'agent' | 'plan'>

type TraceEventBase = {
  label: string
  database?: string
  dbs: string[]
  pages: string[]
}

export type ParsedTraceEvent =
  | (TraceEventBase & { kind: 'start'; count?: number; databases?: number })
  | (TraceEventBase & { kind: 'sources'; count?: number })
  | (TraceEventBase & { kind: 'search'; count?: number })
  | (TraceEventBase & { kind: 'read'; count?: number })
  | (TraceEventBase & { kind: 'query'; count?: number; total?: number })
  | (TraceEventBase & { kind: 'draft'; index?: number; draft?: TraceOperation })
  | (TraceEventBase & { kind: 'review'; count?: number })
  | (TraceEventBase & { kind: 'checklist'; items: TraceChecklistItem[] })
  | (TraceEventBase & { kind: 'subagent'; index: number; count: number; done: boolean })
  | (TraceEventBase & { kind: 'correction' | 'retry' | 'research'; count?: number })
  | (TraceEventBase & { kind: 'other'; rawKind: string; count?: number })


function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item) out.push(item)
  }
  return out
}

function parseChecklistItems(value: unknown): TraceChecklistItem[] {
  if (!Array.isArray(value)) return []
  const out: TraceChecklistItem[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    out.push({ name: asString(item.name), status: asString(item.status) })
  }
  return out
}

function parseOperation(value: unknown): TraceOperation | undefined {
  if (!isRecord(value)) return undefined
  return {
    tool: typeof value.tool === 'string' ? value.tool : undefined,
    arguments: isRecord(value.arguments) ? value.arguments : undefined,
  }
}

function parseEvent(raw: Record<string, unknown>): ParsedTraceEvent {
  const kind = asString(raw.kind)
  const base: TraceEventBase = {
    label: asString(raw.label),
    database: typeof raw.database === 'string' && raw.database ? raw.database : undefined,
    dbs: asStringList(raw.dbs),
    pages: asStringList(raw.pages),
  }
  switch (kind) {
    case 'start':
      return { ...base, kind, count: asNumber(raw.count), databases: asNumber(raw.databases) }
    case 'sources':
    case 'search':
    case 'read':
    case 'review':
    case 'correction':
    case 'retry':
    case 'research':
      return { ...base, kind, count: asNumber(raw.count) }
    case 'query':
      return { ...base, kind, count: asNumber(raw.count), total: asNumber(raw.total) }
    case 'draft':
      return { ...base, kind, index: asNumber(raw.index), draft: parseOperation(raw.draft) }
    case 'checklist':
      return { ...base, kind, items: parseChecklistItems(raw.items) }
    case 'subagent':
      return { ...base, kind, index: asNumber(raw.index) ?? 0, count: asNumber(raw.count) ?? 0,
        done: raw.status === 'completed' }
    default:
      return { ...base, kind: 'other', rawKind: kind, count: asNumber(raw.count) }
  }
}

function isReadablePath(id: string): boolean {
  const doc = S.doc
  if (!doc?.pages?.[id]) return false
  const blocked = S.team?.info?.aiBlocked
  const dbRoles = S.team?.info?.dbRoles
  const seen = new Set<string>()
  let cur: string | null | undefined = id
  while (cur) {
    if (seen.has(cur) || blocked?.[cur]) return false
    const page: Page | undefined = doc.pages[cur]
    if (!page) break
    const dbId = typeof page.db === 'string' ? page.db : ''
    if (page.trash || (dbId && (!doc.dbs?.[dbId] || doc.dbs[dbId].trash || dbRoles?.[dbId] === 0))) return false
    seen.add(cur)
    cur = page.parent
  }
  return true
}

function livePage(id: string): Page | undefined {
  const doc = S.doc
  const team = S.team
  if (!doc?.pages || !team || team.ended) return undefined
  const page = doc.pages[id]
  if (!page || team.role(page) < 1 || !isReadablePath(id)) return undefined
  return page
}

function liveDatabase(id: string): { db: Notebook['dbs'][string]; host: Page } | undefined {
  const doc = S.doc
  const team = S.team
  if (!doc?.dbs || !team || team.ended) return undefined
  const db = doc.dbs[id]
  if (!db || db.trash || team.info?.dbRoles?.[id] === 0) return undefined
  const host = livePage(db.page)
  if (!host) return undefined
  return { db, host }
}

function detail(event: ParsedTraceEvent, visit: TraceVisit) {
  const links = div('bl-trace-links')
  const dbIds = event.database ? [event.database, ...event.dbs] : event.dbs
  for (const id of dbIds) {
    const entry = liveDatabase(id)
    if (entry) {
      links.append(
        quiet(
          asString(entry.db.title),
          () => {
            const current = liveDatabase(id)
            if (current) visit(current.host)
          },
          'table',
        ),
      )
    }
  }
  for (const pid of event.pages) {
    const page = livePage(pid)
    if (page) {
      links.append(
        quiet(
          title(page),
          () => {
            const current = livePage(pid)
            if (current) visit(current)
          },
          'page',
        ),
      )
    }
  }
  if (event.kind === 'start' && (event.count || event.databases)) {
    links.append(sub('可用内容 · ' + (event.count ?? 0) + ' 页，' + (event.databases ?? 0) + ' 个数据库'))
  }
  if (event.kind === 'query' && event.total !== undefined && event.count !== undefined && event.total > event.count) {
    links.append(sub('本次读取 ' + event.count + ' 条，匹配 ' + event.total + ' 条'))
  }
  return links
}

function draftName(op?: TraceOperation): string {
  const args = op?.arguments
  if (!args) return ''
  if (typeof args.title === 'string' && args.title) return args.title
  if (typeof args.name === 'string' && args.name) return args.name
  if (isRecord(args.column) && typeof args.column.name === 'string' && args.column.name) return args.column.name
  if (typeof args.page_id === 'string') {
    const page = livePage(args.page_id)
    if (page) return title(page)
  }
  return ''
}

function describe(event: ParsedTraceEvent, op?: TraceOperation): string {
  switch (event.kind) {
    case 'search':
      return event.count !== undefined ? '找到 ' + event.count + ' 个相关片段' : event.label
    case 'sources':
      return event.count !== undefined ? '整理 ' + event.count + ' 个来源' : event.label
    case 'draft': {
      const name = draftName(op)
      return event.label + (name ? ' · ' + name : '')
    }
    case 'query':
      return event.count !== undefined ? '读取 ' + event.count + ' 条记录' : event.label
    case 'review':
      return event.count !== undefined ? '核对 ' + event.count + ' 项修改的权限与版本' : event.label
    case 'read': {
      const first = event.pages[0]
      const page = first ? livePage(first) : undefined
      if (page) return event.label + ' · ' + title(page)
      return event.label
    }
    default:
      return event.label
  }
}

export function trace(agent?: string | null, operations?: readonly TraceOperation[], visit: TraceVisit = S.navigate) {
  const profile = cfg.agents.find((entry) => entry.id === agent)
  const style = profile ? profile.avatar || 'classic' : 'dawn'
  const list = div('bl-trace-list')
  const caption = span({ class: 'truncate', role: 'status' }, '正在连接模型…')
  const head = h('summary', '', face(style, 24), caption, icon('right', 13))
  const root = h('details', { class: 'bl-trace working' }, head, list)
  const entries: ParsedTraceEvent[] = []
  const assistants = new Map<number, HTMLElement>()
  const completed = new Set<number>()
  let checklist: HTMLDivElement | undefined
  const updatePlan = (evt: Extract<ParsedTraceEvent, { kind: 'checklist' }>) => {
    if (!checklist) {
      checklist = div('bl-trace-agenda')
      list.before(checklist)
    }
    const rows = evt.items.map((item) => {
      const done = item.status === 'completed'
      const active = item.status === 'in_progress'
      return h(
        'li',
        { class: done ? 'done' : active ? 'current' : '' },
        span(
          { class: 'bl-trace-dot', 'aria-label': done ? '已完成' : active ? '正在进行' : '待处理' },
          done ? icon('check', 12) : null,
        ),
        span('', item.name),
      )
    })
    checklist.replaceChildren(h('ul', { 'aria-label': '本次任务计划' }, ...rows))
    caption.textContent = evt.label
  }
  let overrides = false
  head.onclick = () => {
    overrides = true
  }
  const step = (raw: TraceEventInput) => {
    if (!isRecord(raw)) return
    const evt = parseEvent(raw)
    if (evt.kind === 'subagent') {
      const row = assistants.get(evt.index) ?? div('bl-trace-row')
      if (!assistants.has(evt.index)) {
        list.append(row)
        entries.push(evt)
        assistants.set(evt.index, row)
      }
      if (evt.done) completed.add(evt.index)
      row.replaceChildren(icon(evt.done ? 'check' : symbols.subagent, 15), span('truncate', evt.label))
      caption.textContent = '子代理协作 · 已完成 ' + completed.size + '/' + evt.count
      return
    }
    if (evt.kind === 'checklist' && evt.items.length) {
      if (!checklist) entries.push(evt)
      updatePlan(evt)
      return
    }
    entries.push(evt)
    const info = detail(evt, visit)
    const op =
      evt.kind === 'draft'
        ? evt.draft || (evt.index !== undefined ? operations?.[evt.index] : undefined)
        : undefined
    const action = describe(evt, op)
    const line = div(
      'bl-trace-row',
      icon(evt.kind === 'other' ? 'clock' : symbols[evt.kind], 15),
      div('bl-trace-item', div('truncate', action), info),
    )
    line.title = action
    list.append(line)
    caption.textContent = action
    if (!overrides && list.children.length > 4) list.scrollTop = list.scrollHeight
  }
  const finish = (error = false) => {
    root.classList.remove('working')
    if (!overrides) root.open = false
    let total = 0
    let hasStats = false
    let count = 0
    for (const entry of entries) {
      if (entry.kind === 'search' || entry.kind === 'query') {
        hasStats = true
        total += entry.count ?? 0
      } else if (entry.kind === 'draft') {
        count++
      }
    }
    const text = error
      ? '任务已中断'
      : count
        ? '已整理 ' + count + ' 项修改'
        : hasStats
          ? '查到 ' + total + ' 项结果'
          : '已完成'
    if (error) for (const [index, row] of assistants) {
      if (!completed.has(index))
        row.replaceChildren(icon('x', 15), span('truncate', '子代理 ' + index + ' · 已中断'))
    }
    const summary = !error && completed.size
      ? completed.size + ' 个子代理已完成' + (count ? ' · ' + text : '')
      : text
    caption.textContent = summary + ' · ' + entries.length + ' 步'
    if (!entries.length) root.hidden = true
  }
  return { root, step, finish }
}

export function previousTrace(message: TraceMessage, visit: TraceVisit) {
  if (!message?.activity?.length) return null
  const ops = message.plan?.operations
  const draftCount = message.activity.filter((x) => isRecord(x) && x.kind === 'draft').length
  const log = trace(message.agent, ops?.length === draftCount ? ops : undefined, visit)
  for (const event of message.activity) log.step(event)
  log.finish()
  return log.root
}
