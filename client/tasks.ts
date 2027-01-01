import { isRecord } from './values'
import { formatLocalDateTimeInput, parseLocalDateTime, validScheduleTime, readableSource } from './page-context'
import { S, title, change } from '../public/state.js'
import { block, uid } from '../public/model.js'
import {
  type Option,
  h,
  div,
  span,
  grow,
  field,
  input,
  toast,
  line,
  modal,
  modalHead,
  closeModal,
  confirmAction,
  prettyTime,
} from '../public/ui.js'
import { parseMarkdown } from '../public/rich.js'
import { ai, readTextResult, type Data, type Page, type Block, type Person, checkAiWrite } from './net'
import {
  row,
  stack,
  button,
  action,
  sub,
  flex,
  badge,
  quiet,
  box,
  check,
  chooser,
  clean,
  elText,
  type TabRefresh,
} from './widgets'
import { sourceChooser, chatPage } from './chat'
import type { Persona } from './chat-input'
import { appearance, face, profiles } from './agent-ui'
import { openAgentPortraitEditor } from './portrait-editor'
import { cfg, settings, picker, active, stream, skills, effortPicker, type ModelOverride } from './ai-config'

export type ScheduleEntry = {
  enabled?: boolean
  needsReview?: boolean
  next?: number
  interval?: number
  weekdays?: boolean
  timeZone?: string
  scheduleAnchor?: number
}

export type AgentRecord = Persona & ScheduleEntry & {
  subject?: string
  instruction?: string
  trigger?: string
  version?: string
  dailyLimit?: number
  members?: string[]
  editors?: string[]
  events?: string[]
  pausedReason?: string
  lastScheduled?: number
  provider_ver?: number
  needsInterval?: boolean
  partialSource?: boolean
}

export type AgentDraft = Partial<Omit<AgentRecord, 'provider' | 'model'>> & {
  provider?: string | null
  model?: string | null
}

export type AgentJob = {
  id: string
  agent: string
  name: string
  created: number
  status: string
  info: string
  done?: number | null
}

export type AgentRun = {
  name: string
  actor: string
  status: string
  created: number
  chat?: string | null
}

export type AgentListResponse = {
  agents: AgentRecord[]
  jobs: AgentJob[]
  runs?: AgentRun[]
  id?: string
}

function optString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
function optNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}
function optBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}
function optStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined
}
function isValidScheduleTime(ms: unknown): ms is number {
  return typeof ms === 'number' && validScheduleTime(ms)
}
function errorStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === 'number' ? error.status : undefined
}
function dbTitle(id: string): string {
  const db = S.doc?.dbs?.[id]
  return db && typeof db.title === 'string' && db.title ? db.title : '已移除'
}
function normalizeAgentDraft(raw: AgentDraft | Data): AgentDraft {
  return {
    id: optString(raw.id),
    name: optString(raw.name),
    owner: optBool(raw.owner),
    avatar: optString(raw.avatar),
    description: optString(raw.description),
    routine: optBool(raw.routine),
    fixed: optBool(raw.fixed),
    pages: optStringArray(raw.pages),
    dbs: optStringArray(raw.dbs),
    allowEdits: optBool(raw.allowEdits),
    provider: optString(raw.provider),
    model: optString(raw.model),
    reasoningEffort: optString(raw.reasoningEffort),
    enabled: optBool(raw.enabled),
    needsReview: optBool(raw.needsReview),
    next: optNumber(raw.next),
    interval: optNumber(raw.interval),
    weekdays: optBool(raw.weekdays),
    timeZone: optString(raw.timeZone),
    scheduleAnchor: optNumber(raw.scheduleAnchor),
    subject: optString(raw.subject),
    instruction: optString(raw.instruction),
    trigger: optString(raw.trigger),
    version: optString(raw.version),
    dailyLimit: optNumber(raw.dailyLimit),
    members: optStringArray(raw.members),
    editors: optStringArray(raw.editors),
    events: optStringArray(raw.events),
    pausedReason: optString(raw.pausedReason),
    lastScheduled: optNumber(raw.lastScheduled),
    provider_ver: optNumber(raw.provider_ver),
    needsInterval: optBool(raw.needsInterval),
    partialSource: optBool(raw.partialSource),
  }
}
function normalizeAgentRecord(raw: unknown): AgentRecord | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null
  const draft = normalizeAgentDraft(raw)
  return {
    ...draft,
    id: raw.id,
    name: raw.name,
    provider: typeof draft.provider === 'string' ? draft.provider : undefined,
    model: typeof draft.model === 'string' ? draft.model : undefined,
  }
}
function normalizeAgentJob(raw: unknown): AgentJob | null {
  if (
    !isRecord(raw) ||
    typeof raw.agent !== 'string' ||
    typeof raw.name !== 'string' ||
    typeof raw.created !== 'number' ||
    typeof raw.status !== 'string'
  )
    return null
  return {
    id: optString(raw.id) ?? '',
    agent: raw.agent,
    name: raw.name,
    created: raw.created,
    status: raw.status,
    info: optString(raw.info) ?? '',
    done: typeof raw.done === 'number' ? raw.done : null,
  }
}
function normalizeAgentRun(raw: unknown): AgentRun | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.created !== 'number') return null
  return {
    name: raw.name,
    actor: optString(raw.actor) ?? '',
    status: optString(raw.status) ?? '',
    created: raw.created,
    chat: optString(raw.chat) ?? null,
  }
}
function readAgentList(input: AgentListResponse | Data): AgentListResponse {
  const agentsList = Array.isArray(input.agents)
    ? input.agents.map(normalizeAgentRecord).filter((entry): entry is AgentRecord => entry !== null)
    : []
  const jobsList = Array.isArray(input.jobs)
    ? input.jobs.map(normalizeAgentJob).filter((job): job is AgentJob => job !== null)
    : []
  const runsList = Array.isArray(input.runs)
    ? input.runs.map(normalizeAgentRun).filter((run): run is AgentRun => run !== null)
    : []
  return {
    agents: agentsList,
    jobs: jobsList,
    runs: runsList,
    id: optString(input.id),
  }
}

function scheduleRate(entry: ScheduleEntry) {
  if (entry.weekdays) return '工作日'
  const minutes = entry.interval ?? 1440
  if (minutes === 60) return '每小时'
  if (minutes === 1440) return '每天'
  if (minutes === 10080) return '每周'
  return minutes % 60 === 0 ? '每 ' + minutes / 60 + ' 小时' : '每 ' + minutes + ' 分钟'
}

function yearInZone(ms: number, timeZone?: string) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: timeZone || undefined, year: 'numeric' }).format(ms)
  } catch {
    return new Intl.DateTimeFormat('en-US', { year: 'numeric' }).format(ms)
  }
}
function formatScheduleTime(ms: number, timeZone?: string) {
  const tz = timeZone || undefined
  const sameYear = yearInZone(ms, tz) === yearInZone(Date.now(), tz)
  const opts: Intl.DateTimeFormatOptions = {
    timeZone: tz,
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  try {
    return new Intl.DateTimeFormat('zh-CN', opts).format(ms)
  } catch {
    delete opts.timeZone
    return new Intl.DateTimeFormat('zh-CN', opts).format(ms)
  }
}
function zonedParts(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms)
  const get = (type: string) => parts.find((p) => p.type === type)?.value || ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: get('weekday'),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  }
}
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const offset = (ms: number) => {
    const p = zonedParts(ms, timeZone)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms
  }
  // The scheduler uses fold=0: pick the earlier occurrence in an overlap
  // and the pre-transition offset in a spring gap.
  const before = offset(wall - 86400000)
  const first = wall - before
  if (offset(first) === before) return first
  const after = offset(wall + 86400000)
  return offset(wall - after) === after ? wall - after : first
}
function skipWeekendInZone(ms: number, timeZone: string) {
  let p = zonedParts(ms, timeZone)
  if (p.weekday !== 'Sat' && p.weekday !== 'Sun') return ms
  const { hour, minute } = p
  const cursor = new Date(Date.UTC(p.year, p.month - 1, p.day))
  let curMs = ms
  for (let i = 0; i < 4 && (p.weekday === 'Sat' || p.weekday === 'Sun'); i++) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    curMs = zonedToUtc(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth() + 1,
      cursor.getUTCDate(),
      hour,
      minute,
      timeZone,
    )
    p = zonedParts(curMs, timeZone)
  }
  return curMs + ms % 60000
}
const validInterval = (minutes: unknown): minutes is number =>
  typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 60 && minutes <= 525600
function nextAlignedSchedule(entry: ScheduleEntry, nowMs: number, timeZone: string) {
  const minutes = entry.weekdays ? 1440 : entry.interval
  if (!isValidScheduleTime(entry.next) || !validInterval(minutes)) return NaN
  if (!timeZone || (minutes !== 1440 && minutes !== 10080)) {
    const step = minutes * 60000
    return entry.next + Math.max(0, Math.floor((nowMs - entry.next) / step) + 1) * step
  }
  const anchor = entry.scheduleAnchor ?? entry.next
  if (!isValidScheduleTime(anchor)) return NaN
  const first = zonedParts(anchor, timeZone)
  const today = zonedParts(nowMs, timeZone)
  const daysStep = minutes / 1440
  const firstUtcDay = Date.UTC(first.year, first.month - 1, first.day)
  const todayUtcDay = Date.UTC(today.year, today.month - 1, today.day)
  const dayDiff = Math.floor((todayUtcDay - firstUtcDay) / 86400000)
  const delta = Math.max(0, Math.floor(dayDiff / daysStep))
  const cursor = new Date(firstUtcDay)
  cursor.setUTCDate(cursor.getUTCDate() + delta * daysStep)
  for (let i = 0; i < 16; i++) {
    const cand = zonedToUtc(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth() + 1,
      cursor.getUTCDate(),
      first.hour,
      first.minute,
      timeZone,
    ) + anchor % 60000
    const parts = zonedParts(cand, timeZone)
    const isWeekend = parts.weekday === 'Sat' || parts.weekday === 'Sun'
    if (cand > nowMs && (!entry.weekdays || !isWeekend)) {
      // A changed next value resets the server's anchor. Requiring an explicit
      // choice in a clock gap avoids permanently moving a 02:30 task to 03:30.
      return parts.hour === first.hour && parts.minute === first.minute ? cand : NaN
    }
    cursor.setUTCDate(cursor.getUTCDate() + daysStep)
  }
  return NaN
}
export function scheduleState(entry: ScheduleEntry) {
  if (!entry.enabled) return entry.needsReview ? '待核对 · 旧积压已暂停（未自动运行）' : '已暂停'
  if (!isValidScheduleTime(entry.next)) return '执行时间无效，请重新设置'
  const when = formatScheduleTime(entry.next, entry.timeZone)
  const prefix = entry.next > 0 && entry.next <= Date.now() ? '已到期（待执行） · ' : '下次运行 · '
  return prefix + when + (entry.timeZone ? ' · ' + entry.timeZone : '')
}
const JOB_STATUS_LABELS: Readonly<Record<string, string>> = {
  running: '执行中',
  queued: '排队中',
  paused: '待核对',
  failed: '未完成',
  done: '已完成',
}
export function jobStatusLabel(status: string) {
  return Object.hasOwn(JOB_STATUS_LABELS, status) ? JOB_STATUS_LABELS[status] : '未完成'
}

export function agents(result: AgentListResponse | Data, refresh: TabRefresh) {
  const data = readAgentList(result)
  const team = S.team
  const pending = new Map<string, string>()
  const changeAgent = (action: 'agent-pause' | 'agent-run', id: string) => async (button: HTMLElement) => {
    const current = () => team === S.team && !team.ended && button.isConnected && button.closest('#dialog > .dim:last-child .modal')
    // A pause supersedes a pending run. Never start a run from an old tab.
    if (!current() || pending.get(id) === action || pending.get(id) === 'agent-pause') return
    pending.set(id, action)
    try {
      const updated = await ai<AgentListResponse>(action, { id })
      if (!current() || pending.get(id) !== action) return
      Object.assign(result, updated)
      cfg.agents = readAgentList(updated).agents
      if (action === 'agent-run') toast('已排队，稍后查看运行记录')
      await refresh()
    } catch (error) {
      if (current() && pending.get(id) === action) throw error
    } finally {
      if (pending.get(id) === action) pending.delete(id)
    }
  }
  const list = stack(),
    routines = stack()
  // A late read can build a panel that the settings dialog has already discarded.
  requestAnimationFrame(() => {
    if (team === S.team && !team.ended && list.isConnected) cfg.agents = data.agents
  })
  const ownedById = new Map<string, AgentRecord>()
  for (const entry of data.agents) {
    if (entry.owner) ownedById.set(entry.id, entry)
    if (entry.routine) {
      const rate = scheduleRate(entry)
      const state = scheduleState(entry)
      const card = row(
        flex(h('strong', '', entry.name), sub(rate + ' · ' + state)),
        entry.enabled ? quiet('暂停', changeAgent('agent-pause', entry.id), 'pause') : null,
        entry.enabled ? quiet('运行一次', changeAgent('agent-run', entry.id), 'play') : null,
        quiet(entry.needsReview ? '核对并启用' : '编辑', () => agentEditor(entry), 'pen'),
      )
      card.classList.add('bl-routine-entry')
      routines.append(card)
      continue
    }
    list.append(
      row(
        face(entry.avatar, 36),
        flex(
          h('strong', '', entry.name),
          entry.description ? sub(entry.description) : null,
          sub(
            entry.fixed
              ? '限定来源 · ' + (entry.pages?.length ?? 0) + ' 页和 ' + (entry.dbs?.length ?? 0) + ' 个数据库'
              : '按对话选取来源',
            entry.allowEdits === false ? ' · 只读' : ' · 修改前确认',
          ),
          sub(
            entry.owner && entry.trigger === 'schedule'
              ? scheduleState(entry) + ' · ' + scheduleRate(entry)
              : entry.owner
                ? entry.enabled && entry.trigger !== 'manual'
                  ? '自动运行中 · 使用创建者自己的模型'
                  : entry.trigger === 'manual'
                    ? '手动运行'
                    : entry.needsReview
                      ? '待核对 · 旧积压已暂停（未自动运行）'
                      : '已暂停'
                : '共享 · 使用自己的模型',
          ),
        ),
        entry.owner ? quiet(entry.needsReview ? '核对并启用' : '设置', () => agentEditor(entry)) : null,
        entry.owner && entry.enabled && entry.trigger !== 'manual'
          ? quiet('暂停', changeAgent('agent-pause', entry.id))
          : null,
        entry.owner && entry.enabled && entry.trigger !== 'manual'
          ? quiet('运行一次', changeAgent('agent-run', entry.id))
          : null,
        button('开始对话', () => agentChat(entry.id)),
      ),
    )
  }
  if (!list.children.length)
    list.append(div('bl-tip', '为常用任务保存指令与来源。可以让代理在指定时间或记录变化时生成私有草稿。'))
  const log = stack()
  const outcomes: Readonly<Record<string, string>> = {
    running: '执行中',
    done: '已完成',
    pending: '待确认',
    failed: '未完成',
    cancelled: '已取消',
    interrupted: '已中断',
    approved: '已执行',
    applied: '已执行',
    discarded: '已放弃',
    expired: '已过期',
    undone: '已撤销',
  }
  for (const run of data.runs || []) {
    const chatId = run.chat
    log.append(
      row(
        flex(run.name, sub(run.actor, ' · ', prettyTime(run.created, true))),
        badge(Object.hasOwn(outcomes, run.status) ? outcomes[run.status] : '未完成'),
        chatId ? quiet('查看对话', () => chatPage(chatId)) : null,
      ),
    )
  }
  if (log.children.length && data.jobs.length) log.append(line(), sub('自动任务'))
  for (const job of data.jobs) {
    const status = jobStatusLabel(job.status)
    const detail = (job.status === 'failed' || job.status === 'paused') && job.info ? ' · ' + job.info : ''
    const reviewTarget = job.status === 'paused' ? ownedById.get(job.agent) : undefined
    log.append(
      row(
        flex(job.name, sub(prettyTime(job.created, true), detail)),
        badge(status),
        job.status === 'done'
          ? quiet('查看结果', () => chatPage(job.info))
          : reviewTarget
            ? quiet('去核对', () => agentEditor(reviewTarget))
            : null,
      ),
    )
  }
  const hasBacklogNotice =
    data.agents.some((entry) => entry.owner && entry.needsReview) ||
    data.jobs.some((job) => job.status === 'paused')
  return {
    content: [
      ...(hasBacklogNotice
        ? [
            div(
              'bl-tip',
              '检测到升级前或重启前遗留的自动任务积压，系统已自动暂停且未调用模型。请点击「核对并启用」确认来源、时间与模型后再重新启用。',
            ),
          ]
        : []),
      row(
        flex(h('strong', '', '我的定时任务')),
        quiet('安排任务', () => agentEditor({ trigger: 'schedule' }), 'routine'),
      ),
      routines.children.length ? routines : sub('安排每日摘要或每周复盘，结果只会发给你。'),
      line(),
      row(
        flex(h('strong', '', '可用代理')),
        action('新建代理', () => agentEditor(), 'plus'),
      ),
      list,
      line(),
      row(
        flex(h('strong', '', '近期运行')),
        quiet('刷新', () => refresh(true), 'refresh'),
      ),
      log,
    ],
  }
}
export function agentChat(id: string) {
  const a = cfg.agents.find((entry) => entry.id === id)
  if (!a) return toast('无权使用这个代理')
  return chatPage('', false, {
    agent: id,
    pages: a.pages,
    dbs: a.dbs,
    wholePage: a.fixed && a.pages?.length === 1 ? a.pages[0] : undefined,
    model: a.model,
    provider: a.provider,
    reasoningEffort: a.reasoningEffort,
  })
}
export function agentEditor(
  initial?: AgentDraft | Data,
  activate?: (agent?: Persona) => void,
  sendOnce?: () => void,
  context: 'agent' | 'room' = 'agent',
) {
  const bot = context === 'room'
  // A feed refresh can mutate the card in place while this editor remains open.
  const a: AgentDraft | undefined = initial ? normalizeAgentDraft(initial) : undefined
  const routine = a?.trigger === 'schedule' && (!a?.id || a.routine === true)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const repeatZone = a?.timeZone || zone
  let zoneAvailable = true
  try { new Intl.DateTimeFormat('en-US', { timeZone: repeatZone }) } catch { zoneAvailable = false }
  // Snapshot the editor's starting state. Another client or a scheduled run may advance it.
  const expected = a?.id
    ? { expectedVersion: a.version, expectedNext: a.next, expectedEnabled: a.enabled }
    : undefined
  const name = input(a?.name || '', bot ? '例如成本顾问' : '例如每周项目回顾')
  const description = input(a?.description || '', '一句话介绍擅长的任务')
  const instr = elText(a?.instruction || '', '任务、输出格式和边界', 3)
  let creationId: string | undefined
  let uncertainCreation: string | undefined
  let saveCtrl: AbortController | undefined
  let saving = false
  let disposed = false
  let submodal = false
  const customizeLook = () => {
    if (saving) return
    submodal = true
    openAgentPortraitEditor(
      look.value(),
      name.value.trim() || (a?.id ? '编辑代理' : '新建代理'),
      (recipe) => {
        look.set(recipe)
        open()
      },
      () => open(),
    )
  }
  const look = appearance(a?.avatar, customizeLook)
  const confirmTemplate = div('bl-tip')
  confirmTemplate.hidden = true
  const applyTemplate = (profile: (typeof profiles)[number]) => {
    const use = () => {
      confirmTemplate.hidden = true
      templates.open = false
      name.value = profile.name
      description.value = profile.description
      instr.value = profile.instruction
      look.set(profile.avatar)
    }
    if (name.value || description.value || instr.value) {
      confirmTemplate.replaceChildren(
        sub('应用「' + profile.name + '」将替换名称、头像、简介和指令，保留已选模型和来源。'),
        row(
          quiet('保留原设置', () => (confirmTemplate.hidden = true)),
          action('应用模板', use),
        ),
      )
      confirmTemplate.hidden = false
      confirmTemplate.scrollIntoView({ block: 'nearest' })
    } else use()
  }
  const templates = h(
    'details',
    'bl-profile-templates',
    h('summary', '', '从角色模板开始'),
    div(
      'bl-profile-grid',
      profiles.map((profile) =>
        h(
          'button',
          { class: 'bl-profile-template', type: 'button', onclick: () => applyTemplate(profile) },
          face(profile.avatar),
          flex(h('strong', '', profile.name), sub(profile.description)),
        ),
      ),
    ),
  )
  const opt = [
    ['manual', '仅按需调用', { icon: 'play' }],
    ['schedule', '定时运行', { icon: 'clock' }],
    ['comment', '我添加了评论', { icon: 'comment' }],
    ['mention', '我在评论中 @ 此代理', { icon: 'at' }],
    ['record', '我新建了数据库记录', { icon: 'table' }],
    ['change', '我修改了来源内容', { icon: 'pen' }],
    ['meeting', '我完成了会议速记', { icon: 'audio' }],
  ] satisfies Option[]
  const trigger = chooser(opt, a?.trigger || 'manual', () => draw(), '触发方式')
  const customInterval = a?.interval
  const interval = chooser(
    [
      ...(a?.needsInterval ? [['choose', '选择重复频率', { icon: 'clock' }]] satisfies Option[] : []),
      [60, '每小时', { icon: 'clock' }],
      [1440, '每天', { icon: 'calendar' }],
      ['weekdays', '每个工作日', { icon: 'calendar', description: '周一至周五' }],
      [10080, '每周', { icon: 'calendar' }],
      ...(customInterval && !a?.weekdays && ![60, 1440, 10080].includes(customInterval)
        ? [[customInterval, scheduleRate(a), { icon: 'clock' }]] satisfies Option[]
        : []),
    ],
    a?.needsInterval ? 'choose' : a?.weekdays ? 'weekdays' : a?.interval || 1440,
    () => alignTime(),
    '频率',
  )
  const existing = Boolean(a?.id && a.trigger === 'schedule')
  // Legacy tasks without a zone repeat by elapsed minutes, even across DST.
  const ruleZone = () => existing && !a?.timeZone && interval.value !== 'weekdays' ? '' : repeatZone
  const originalNext: number = existing
    ? (a?.next ?? NaN)
    : (a?.next ?? Math.floor((Date.now() + 3600000) / 60000) * 60000)
  let proposed: number = originalNext
  let edited = false
  const next = h('input', {
    type: 'datetime-local',
    'aria-label': '首次执行时间',
    class: 'input',
    value: formatLocalDateTimeInput(originalNext),
  })
  const scheduleHint = sub()
  scheduleHint.setAttribute('aria-live', 'polite')
  const isEnabled = () => enabled.querySelector('input')?.checked === true
  function keepPausedTime() {
    return existing && originalNext <= Date.now() && !isEnabled() && !edited &&
      proposed === originalNext && validScheduleTime(originalNext) && next.value === formatLocalDateTimeInput(originalNext)
  }
  function alignTime() {
    if (trigger.value !== 'schedule') return
    const now = Date.now()
    if (zoneAvailable && existing && !edited && originalNext <= now) {
      const weekdays = interval.value === 'weekdays'
      const minutes = weekdays ? 1440 : Number(interval.value)
      const standard = [60, 1440, 10080].includes(minutes)
      proposed = isEnabled() && (a?.enabled || standard)
        ? nextAlignedSchedule({ ...a, interval: minutes, weekdays }, now, ruleZone())
        : originalNext
      next.value = formatLocalDateTimeInput(proposed)
    }
    nextRun()
  }
  function resolvedNext() {
    if (!zoneAvailable) return NaN
    if (keepPausedTime()) return originalNext
    const raw = !edited && next.value === formatLocalDateTimeInput(proposed) ? proposed : parseLocalDateTime(next.value)
    if (!validScheduleTime(raw) || raw <= Date.now()) return NaN
    return interval.value === 'weekdays' ? skipWeekendInZone(raw, repeatZone) : raw
  }
  function nextRun() {
    if (interval.value === 'choose') {
      scheduleHint.textContent = '暂不支持这项时间安排。请选择可用的重复频率，或取消。'
      return
    }
    const at = resolvedNext()
    if (!zoneAvailable) {
      scheduleHint.textContent = '此设备无法识别任务时区，请在支持该时区的设备核对。'
      return
    }
    if (keepPausedTime()) {
      scheduleHint.textContent = a?.needsReview
        ? '待核对（已暂停） · 启用前请选择将来的执行时间'
        : '已暂停 · 启用前请选择将来的执行时间'
      return
    }
    if (!Number.isFinite(at)) {
      scheduleHint.textContent = '请选择有效的将来时间，留意夏令时切换'
      return
    }
    const weekdays = interval.value === 'weekdays'
    const first = formatScheduleTime(at, repeatZone)
    scheduleHint.textContent =
      '首次运行 · ' +
      first +
      (repeatZone !== zone ? ' · ' + repeatZone : '') +
      (weekdays ? ' · 自动跳过周末' : '')
  }
  next.oninput = next.onchange = () => {
    edited = next.value !== formatLocalDateTimeInput(proposed)
    nextRun()
  }
  const budget = h('input', {
    class: 'input',
    type: 'number',
    min: 1,
    max: 10000,
    value: a?.dailyLimit || 30,
    'aria-label': '自动任务调用上限',
  })
  const enabled = check('启用自动运行，使用我自己的模型额度', !!a?.enabled)
  const limits = stack(
    field('24 小时模型请求上限', budget),
    sub(
      '自动任务只读你指定且有完全访问权限的来源，结果仅对你可见。只有你本人的操作能触发事件。一次运行可能调用多轮模型。',
    ),
  )
  function submitLabel() {
    if (bot) return '保存 Bot'
    return routine ? (isEnabled() ? '保存并启用' : '保存为暂停') : '保存代理'
  }
  let pages = new Set<string>(a?.pages || []),
    dbs = new Set<string>(a?.dbs || []),
    profile: ModelOverride | null =
      existing || a?.provider
        ? { provider: a?.provider ?? null, model: a?.model ?? null, reasoningEffort: a?.reasoningEffort }
        : active('agent')
  const memberIds = new Set((S.team.info.people || []).filter((p: Person) =>
    !p.disabled && ['owner', 'admin', 'member'].includes(p.kind) && p.id !== S.team.info.user.id).map((p: Person) => p.id))
  const removed = (a?.members || []).filter(id => !memberIds.has(id))
  const members = new Set<string>((a?.members || []).filter(id => memberIds.has(id)))
  const editors = new Set<string>((a?.editors || (a?.fixed ? [] : a?.members || [])).filter(id => members.has(id)))
  const events = new Set<string>(a?.events || [])
  let fixed = !!a?.fixed
  let allowEdits = a?.allowEdits !== false
  const permissions = stack()
  const sharing = h('details', 'bl-share-skill')
  function drawPermissions() {
    if (routine) return
    permissions.replaceChildren(
      check('仅允许访问指定来源', fixed, (on: boolean) => {
        fixed = on
        if (on) allowEdits = false
        drawPermissions()
      }),
      sub(
        fixed
          ? '只允许访问勾选的页面和数据库。每次运行还会核对使用者当前的权限。'
          : '使用者可自行选择来源。共享时仅分享指令，不包含你选择的页面或数据库。',
      ),
      check('允许提议修改，每次写入前由使用者确认', allowEdits, (on: boolean) => {
        allowEdits = on
        drawPermissions()
      }),
    )
    const others = (S.team.info.people || []).filter((p: Person) => memberIds.has(p.id))
    const heading = h('summary', '', '共享代理 · ' + members.size)
    const choices: Option[] = [
      ['none', '不共享'],
      ['read', '只读', { icon: 'eye' }],
    ]
    if (allowEdits) choices.push(['write', '可提议修改', { icon: 'pen' }])
    sharing.replaceChildren(
      heading,
      sub('成员可查看指令，使用自己的模型和额度。你只能查看成员的运行状态。请勿在指令中填写密钥。'),
      ...(removed.length ? [sub(removed.length + ' 名成员已停用或不再可共享，保存时将移除。')] : []),
      ...others.map((u: Person) =>
        row(
          flex(u.name),
          chooser(
            choices,
            members.has(u.id) ? (allowEdits && editors.has(u.id) ? 'write' : 'read') : 'none',
            (role: string) => {
              if (role !== 'none') members.add(u.id)
              else members.delete(u.id)
              if (role === 'write') editors.add(u.id)
              else editors.delete(u.id)
              heading.textContent = '共享代理 · ' + members.size
            },
            u.name + ' 的代理权限',
          ),
        ),
      ),
      ...(!others.length ? [sub('暂无可共享的工作区成员')] : []),
    )
  }
  const opts = stack(),
    sources = stack(),
    model = stack()
  const sourceCount = span('bl-sub')
  const sourceSection = h(
    'details',
    'bl-form-section',
    h('summary', '', '来源与权限', sourceCount),
    stack(sources, permissions, sharing),
  )
  const automation = span('bl-sub')
  const modelSection = h(
    'details',
    'bl-form-section',
    h('summary', '', routine ? '模型与运行上限' : '模型与自动运行', routine ? null : automation),
    stack(model, routine ? limits : [row(flex('触发方式'), trigger), opts]),
  )
  const deleteAgent = () => {
    const agentId = a?.id
    if (!agentId || saving || !S.team || S.team.ended) return
    confirmAction(
      bot ? '删除 Bot？' : routine ? '删除定时任务？' : '删除代理？',
      bot ? '曾使用该 Bot 的群聊会保留历史。继续讨论前需要更新群成员。' : '自动任务也将停止。',
      async () => {
        const team = S.team, page = S.pageId, peek = S.peekId
        const actor = team.info.user.id, workspace = team.info.workspace?.id
        const result = await ai<AgentListResponse>('agent-delete', { id: agentId })
        if (team !== S.team || team.ended || page !== S.pageId || peek !== S.peekId ||
            actor !== team.info.user.id || workspace !== team.info.workspace?.id ||
            document.querySelector('#dialog > *,#pop > *')) return
        if (bot) {
          cfg.agents = readAgentList(result).agents
          team.refreshSidebar?.('agents')
          activate?.()
        } else await settings('代理与任务')
      },
      '删除',
      true,
    )
  }
  const save = async () => {
    if (saving || disposed || submodal || !S.team || S.team.ended) return
    const team = S.team
    const actor = team.info?.user?.id
    const workspace = team.info?.workspace?.id
    const sameSession = () =>
      S.team === team && !team.ended && team.info?.user?.id === actor && team.info?.workspace?.id === workspace
    const when = trigger.value
    if (!name.value.trim() || !instr.value.trim()) return toast('请填写名称和任务指令')
    if (when === 'schedule' && interval.value === 'choose') {
      interval.focus()
      return toast('请先选择重复频率')
    }
    if (when !== 'manual' && isEnabled() && !active('agent', profile)) {
      modelSection.open = true
      return toast('请先选择可用模型')
    }
    const scheduledNext = when === 'schedule' ? resolvedNext() : parseLocalDateTime(next.value)
    if (when !== 'manual' || fixed) {
      if (when === 'schedule' && !zoneAvailable) return toast('此设备无法识别任务时区')
      if (when === 'schedule' && !validScheduleTime(scheduledNext)) {
        if (!routine) modelSection.open = true
        next.focus()
        return toast('请选择将来的首次执行时间')
      }
      if (!pages.size && !dbs.size) {
        if (!routine) sourceSection.open = true
        sources.querySelector('button')?.focus()
        return toast('请先选择任务来源')
      }
      const blocked = fixed || when === 'schedule' || isEnabled() ? S.team.info.aiBlocked : undefined
      if (
        [...pages].some(
          (pid) => !readableSource(S.doc, blocked, pid) || S.team.role(S.doc?.pages?.[pid]) !== 5,
        ) ||
        [...dbs].some(
          (id) =>
            !S.doc?.dbs?.[id] || S.doc.dbs[id].trash ||
            !readableSource(S.doc, blocked, S.doc.dbs[id].page) ||
            S.team.info.dbRoles?.[id] !== 5,
        )
      ) {
        if (!routine) sourceSection.open = true
        sources.querySelector('button')?.focus()
        return toast('请移除受限来源，并选择你有完全访问权限的页面')
      }
    }
    const dailyLimit = Number(budget.value)
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000) {
      if (!routine) modelSection.open = true
      budget.focus()
      return toast('自动任务上限应为 1 至 10000 的整数')
    }
    const intervalMinutes = interval.value === 'weekdays' ? 1440 : Number(interval.value)
    if (when === 'schedule' && !validInterval(intervalMinutes)) return toast('重复频率应为 60 至 525600 分钟的整数')
    const ctrl = new AbortController()
    saveCtrl = ctrl
    saving = true
    let saved: AgentListResponse
    const payload = {
      id: a?.id,
      ...expected,
      ...(!a?.id ? { requestId: (creationId ??= uid()) } : {}),
      name: name.value,
      avatar: look.value(),
      description: description.value,
      instruction: instr.value,
      pages: [...pages],
      dbs: [...dbs],
      members: [...members],
      fixed,
      allowEdits,
      editors: allowEdits ? [...editors] : [],
      events: when === 'manual' || routine ? [] : [...events].filter((id) => id !== when),
      ...(profile && !active('agent', profile) ? { provider: null, model: null } : profile),
      trigger: when,
      routine,
      dailyLimit,
      interval: validInterval(intervalMinutes) ? intervalMinutes : 1440,
      weekdays: interval.value === 'weekdays',
      timeZone: ruleZone() || undefined,
      next: Number.isFinite(scheduledNext) ? scheduledNext : undefined,
      enabled: when !== 'manual' && isEnabled(),
    }
    const body = JSON.stringify(payload)
    try {
      if (uncertainCreation && body !== uncertainCreation) {
        return toast('上次保存结果未确认。请先核对任务列表，或恢复原内容再重试。')
      }
      saved = await ai<AgentListResponse>('agent-save', payload, ctrl.signal)
    } catch (error) {
      if (ctrl.signal.aborted || disposed || !sameSession()) return
      const status = errorStatus(error)
      if (payload.requestId && (!status || status >= 500)) uncertainCreation = body
      throw error
    } finally {
      if (saveCtrl === ctrl) saveCtrl = undefined
      saving = false
    }
    if (ctrl.signal.aborted || disposed || !sameSession()) return
    const nextState = readAgentList(saved)
    const current = nextState.agents.find((agent) => agent.id === nextState.id)
    if (!current) {
      if (payload.requestId) uncertainCreation = body
      return toast('未收到完整的代理信息，请先核对任务列表。')
    }
    cfg.agents = nextState.agents
    S.team?.refreshSidebar?.('agents')
    if (routine)
      toast(current.enabled ? '定时任务已启用' : '已保存，任务当前处于暂停状态')
    if (activate) {
      closeModal()
      activate(current)
    } else await settings('代理与任务')
  }
  function draw() {
    const count = pages.size + dbs.size
    sourceCount.textContent = count ? ' · 已选 ' + count + ' 项' : ''
    automation.textContent = ' · ' + (opt.find(([key]) => key === trigger.value)?.[1] || '')
    opts.replaceChildren()
    if (trigger.value === 'schedule') {
      const timing = row(field('开始时间 · ' + zone, next), field('重复', interval))
      timing.classList.add('bl-routine-time')
      nextRun()
      opts.append(timing, scheduleHint)
    }
    if (!routine && trigger.value !== 'manual') {
      const heading = h('summary', '', '附加触发事件')
      const countEvents = () => {
        heading.textContent = '附加触发事件 · ' + [...events].filter((id) => id !== trigger.value).length
      }
      countEvents()
      opts.append(
        h(
          'details',
          'bl-share-skill',
          heading,
          ...opt
            .slice(2)
            .filter(([key]) => key !== trigger.value)
            .map(([key, label]) =>
              check(String(label), events.has(String(key)), (on: boolean) => {
                if (on) events.add(String(key))
                else events.delete(String(key))
                countEvents()
              }),
            ),
        ),
      )
    }
    if (trigger.value !== 'manual') {
      opts.append(enabled)
      if (!routine) opts.append(limits)
    }
    sources.replaceChildren(
      row(
        flex(sub('已选 ' + pages.size + ' 页和 ' + dbs.size + ' 个数据库')),
        button('选择来源', () => {
          if (saving) return
          submodal = true
          sourceChooser(
            pages,
            dbs,
            (p: Set<string>, d: Set<string>) => {
              pages = p
              dbs = d
              open()
            },
            open,
            fixed || trigger.value !== 'manual',
          )
        }),
      ),
      div(
        'bl-chiprow',
        ...[...pages].map((id) => badge(title(S.doc?.pages?.[id]))),
        ...[...dbs].map((id) => badge(dbTitle(id))),
      ),
    )
    model.replaceChildren(
      row(
        sub('模型'),
        picker('agent', profile, (v) => {
          profile = v
          draw()
        }),
        effortPicker('agent', profile, (v) => {
          profile = v
          draw()
        }),
      ),
    )
  }
  function open() {
    submodal = false
    disposed = false
    alignTime()
    draw()
    drawPermissions()
    const submit = action(submitLabel(), save)
    enabled.onchange = () => {
      alignTime()
      const label = submitLabel()
      const caption = submit.querySelector('.truncate')
      if (caption) caption.textContent = label
      else submit.textContent = label
      submit.setAttribute('aria-label', label)
    }
    box(
      bot ? (a?.id ? '编辑 Bot' : '定制 Bot')
        : routine ? (a?.id ? '编辑定时任务' : '安排任务') : a?.id ? '编辑代理' : '新建代理',
      [
        ...(!routine
          ? [look.node, templates, confirmTemplate]
          : [sub('按计划读取所选来源，向你的私人对话和收件箱发送结果。')]),
        routine
          ? field('名称', name)
          : div('bl-form-pair bl-agent-identity', field('名称', name), field('简介', description)),
        field(bot ? '背景与指令' : routine ? '每次执行的内容' : '指令', instr),
        a?.needsReview
          ? div(
              'bl-tip',
              '此任务创建于副空间后台调度启用前，已自动暂停且未消耗模型额度。请核对来源、时间与模型后再决定是否启用。',
            )
          : null,
        a?.partialSource ? sub('临时选区、文件和受限页面不会自动加入定时任务。请核对下方的固定来源。') : null,
        ...(bot ? [
          model,
          sub('写明它擅长什么、什么时候接话、何时保持安静。私人群使用这里的背景，多人群单独填写公开的群内职责。'),
          ...(a?.id && (a.fixed || a.members?.length || a.pages?.length || a.dbs?.length) ? [sourceSection] : []),
        ] : routine ? [sources, opts, modelSection] : [sourceSection, modelSection]),
        !bot && !routine && a?.subject ? sub('代理标识 · ' + a.subject) : null,
      ],
      [
        a?.id ? quiet('删除', deleteAgent) : null,
        sendOnce ? quiet('直接按普通对话发送', () => { closeModal(); sendOnce() }) : null,
        grow(),
        activate
          ? quiet('取消', () => closeModal())
          : quiet(routine ? '管理任务与运行记录' : '返回', () => settings('代理与任务')),
        submit,
      ],
      555,
      false,
      () => {
        if (!submodal) {
          disposed = true
          saveCtrl?.abort()
        }
      },
    )
  }
  open()
}
export function embed(p: Page, b: Block, placement: Parameters<typeof S.putBlock>[3] = {}) {
  const entries = cfg.agents.map((agent) =>
    button(
      agent.name,
      () => {
        const item = block('callout', agent.name, { emoji: '✦', agentId: agent.id })
        closeModal()
        if (S.team.info.aiBlocked[p.id]) return
        S.putBlock(p, b, item, { ...placement, label: '插入代理' })
      },
      'item',
      'bulb',
    ),
  )
  box('在页面中添加代理', [
    sub('嵌入不会给读者新增代理权限。'),
    ...entries,
    button('管理代理', () => settings('代理与任务'), 'btn border', 'settings'),
  ])
}
async function transcribe(blob: Blob, signal: AbortSignal) {
  return readTextResult('/api/transcribe', blob, signal, { 'Content-Type': blob.type || 'audio/webm' })
}
export async function voice(next: (s: string) => void, back?: () => void) {
  const audioModel = active('audio')
  if (!audioModel) return void settings()
  const team = S.team
  const transcriptionModel = audioModel.model
  const ctrl = new AbortController()
  let completed = false
  const state = sub('点击录制后，浏览器将请求麦克风权限。停止后可以先试听，确认转写才会发送。')
  const sound = h('audio', { controls: true, hidden: true })
  const actions = row()
  let recorder: MediaRecorder | undefined,
    parts: Blob[] = [],
    url = ''
  const release = () => recorder?.stream.getTracks().forEach((x) => x.stop())
  function playback(blob: Blob) {
    if (ctrl.signal.aborted) return
    if (!blob.size) return toast('音频为空，请重新录制或选择文件')
    if (blob.size > 25 << 20) return toast('请分段处理 25 MB 以内的音频')
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(blob)
    sound.src = url
    sound.hidden = false
    state.textContent = '仅发送这段音频给 ' + transcriptionModel
    actions.replaceChildren(
      button('重录', begin),
      action('确认转写', async () => {
        state.textContent = '正在转写…'
        try {
          const result = await transcribe(blob, ctrl.signal)
          if (ctrl.signal.aborted || S.team !== team || team?.ended) return
          completed = true
          closeModal()
          next(result)
        } catch (err) {
          if (!ctrl.signal.aborted) state.textContent = '转写失败，可重试或重录'
          throw err
        }
      }),
    )
  }
  async function begin() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw Error('此设备不支持录音，可以上传音频文件')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (ctrl.signal.aborted) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    try {
      recorder = new MediaRecorder(stream)
      parts = []
      const local = recorder
      local.ondataavailable = (e) => parts.push(e.data)
      local.onstop = () => {
        release()
        if (!ctrl.signal.aborted) playback(new Blob(parts, { type: local.mimeType }))
      }
      local.start()
      state.textContent = '正在录制 · 完成后点击停止'
      actions.replaceChildren(button('停止', () => local.stop(), 'btn danger-fill'))
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop())
      throw err
    }
  }
  const file = h('input', {
    type: 'file',
    accept: 'audio/webm,audio/mp4,audio/ogg,audio/wav,audio/mpeg',
    hidden: true,
  })
  file.onchange = () => {
    const picked = file.files?.[0]
    file.value = ''
    if (picked) playback(picked)
  }
  actions.append(
    button('选择音频', () => file.click(), 'btn border', 'upload'),
    action('开始录制', begin, 'audio'),
  )
  modal([modalHead('语音输入'), div('modal-body bl-stack', state, sound, file, actions)], {
    width: 445,
    close: () => {
      ctrl.abort()
      if (recorder?.state === 'recording') recorder.stop()
      release()
      if (url) URL.revokeObjectURL(url)
      if (back && !completed)
        queueMicrotask(() => {
          if (!document.querySelector('#dialog>*') && S.team === team && !team?.ended) back()
        })
    },
  })
}
export function meeting(p: Page) {
  let transcript = '',
    draft = '',
    kind = 'meeting',
    consented = false
  const show = () => {
    if (!S.doc?.pages?.[p.id] || !S.team || S.team.ended || !S.team.canEdit(S.doc.pages[p.id])) return
    const team = S.team
    const actor = team.info?.user?.id
    const workspace = team.info?.workspace?.id
    let closed = false
    const activeSession = () =>
      !closed && S.team === team && !team.ended && team.info?.user?.id === actor && team.info?.workspace?.id === workspace
    const text = elText(transcript, '粘贴会议转录稿，或选择录音转写', 7)
    const result = elText(draft, 'AI 将在这里生成会议纪要', 6)
    const skill = chooser(
      [
        ['meeting', '会议纪要', { icon: 'text' }],
        ['todos', '行动项', { icon: 'checkSquare' }],
        ...skills('meeting')
          .filter((s) => !s.builtin)
          .map<Option>((s) => [s.id, s.name]),
      ],
      kind,
      (next: string) => (kind = next),
      '会议技能',
    )
    let ctrl: AbortController | undefined
    const consent = check(
      '已告知与会者并获得录音、转写和使用 AI 的同意',
      consented,
      (on: boolean) => (consented = on),
    )
    const approved = () => {
      if (S.team.info.aiBlocked[p.id]) throw Error('此页已关闭向第三方模型发送内容')
    }
    const voiceButton = quiet(
      '录音或上传',
      () => {
        approved()
        if (!consented) throw Error('请先确认与会者已经知情同意')
        transcript = text.value
        draft = result.value
        if (!active('audio')) throw Error('请先在「AI 与模型」中指定语音转写模型')
        return voice((s) => {
          transcript = [transcript, s].filter(Boolean).join('\n')
          show()
        }, show)
      },
      'audio',
    )
    const insert = action('插入当前页', async () => {
      if (!activeSession()) return
      await clean()
      if (!activeSession()) return
      if (!result.value.trim()) throw Error('请先生成或填写纪要')
      approved()
      await checkAiWrite(p.id)
      if (!activeSession()) return
      const live = S.doc?.pages?.[p.id]
      if (!live || !S.team.canEdit(live)) throw Error('页面不可编辑')
      closeModal()
      S.team.nextMeeting = live.id
      change(
        '完成会议速记',
        () =>
          live.blocks.push(
            block('h2', skill.options[skill.selectedIndex]?.text || '会议纪要'),
            ...parseMarkdown(result.value),
          ),
        true,
        live,
      )
      await clean()
    })
    const cancel = quiet('停止', () => ctrl?.abort())
    cancel.hidden = true
    const generate = button('生成纪要', async () => {
      approved()
      if (!text.value.trim()) throw Error('请填写转录稿或先录音转写')
      const model = active('writing')
      if (!model) throw Error('请先配置写作模型')
      if (ctrl) return
      ctrl = new AbortController()
      const previous = result.value
      const consentInput = consent.querySelector('input')
      const busy = (on: boolean) => {
        cancel.hidden = !on
        for (const node of [skill, voiceButton, insert, text, result, ...(consentInput ? [consentInput] : [])])
          node.disabled = on
      }
      busy(true)
      try {
        await stream(
          { ...model, mode: 'writing', originPage: p.id, selected: text.value, skill: skill.value },
          ctrl.signal,
          (full) => {
            result.value = full
            result.scrollTop = result.scrollHeight
          },
        )
      } catch (e) {
        result.value = previous
        if (!e || typeof e !== 'object' || !('name' in e) || e.name !== 'AbortError') throw e
      } finally {
        ctrl = undefined
        busy(false)
      }
    })
    box(
      'AI 会议速记',
      [
        row(flex('转录稿'), voiceButton),
        consent,
        text,
        row(skill, grow(), cancel, generate),
        result,
        sub('生成时仅发送上方转录稿。纪要可以先手动修改再插入。'),
      ],
      insert,
      565,
      text,
      () => {
        closed = true
        ctrl?.abort()
      },
    )
  }
  show()
}
