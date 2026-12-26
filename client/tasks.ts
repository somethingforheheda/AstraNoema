import { S, title, change } from '../public/state.js'
import { block, uid } from '../public/model.js'
import {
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
import { ai, base, headers, receive, type Data, type Page, type Block, type Person, checkAiWrite } from './net'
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
import { appearance, face, profiles } from './agent-ui'
import { openAgentPortraitEditor } from './portrait-editor'
import { cfg, settings, picker, active, stream, skills, effortPicker } from './ai-config'

function scheduleRate(entry: Data) {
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
function formatLocalDateTimeInput(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    'T' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  )
}
function parseLocalDateTime(value: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!m) return NaN
  const year = Number(m[1]),
    month = Number(m[2]),
    day = Number(m[3]),
    hour = Number(m[4]),
    minute = Number(m[5]),
    second = Number(m[6] || 0)
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return NaN
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
    return NaN
  const local = new Date(year, month - 1, day, hour, minute, second, 0)
  // A clock change may skip an hour. Never silently schedule a different wall time.
  if (local.getHours() !== hour || local.getMinutes() !== minute || local.getDate() !== day) return NaN
  let ms = local.getTime()
  const nowMs = Date.now()
  if (ms <= nowMs) {
    // On DST fall-back, the same local wall-clock occurs twice; resolve to the repeated future occurrence if present.
    for (const shift of [30 * 60000, 60 * 60000]) {
      const cand = new Date(ms + shift)
      if (
        cand.getFullYear() === year &&
        cand.getMonth() === month - 1 &&
        cand.getDate() === day &&
        cand.getHours() === hour &&
        cand.getMinutes() === minute &&
        cand.getSeconds() === second &&
        cand.getTime() > nowMs
      ) {
        ms = cand.getTime()
        break
      }
    }
  }
  return ms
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
  let guess = wall
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, timeZone)
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
    const diff = wall - seen
    if (diff === 0) break
    guess += diff
  }
  return guess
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
  return curMs
}

export function agents(result: Data, refresh: TabRefresh) {
  cfg.agents = result.agents
  const changeAgent = async (action: string, id: string) => {
    Object.assign(result, await ai(action, { id }))
    cfg.agents = result.agents
    await refresh()
  }
  const list = stack(),
    routines = stack()
  for (const entry of result.agents) {
    if (entry.routine) {
      const when = entry.enabled ? formatScheduleTime(entry.next, entry.timeZone) : ''
      const rate = scheduleRate(entry)
      const state = entry.enabled
        ? '下次运行 · ' + when + (entry.timeZone ? ' · ' + entry.timeZone : '')
        : '已暂停'
      const card = row(
        flex(h('strong', '', entry.name), sub(rate + ' · ' + state)),
        entry.enabled
          ? quiet(
              '暂停',
              async () => {
                await changeAgent('agent-pause', entry.id)
              },
              'pause',
            )
          : null,
        entry.enabled
          ? quiet(
              '运行一次',
              async () => {
                await changeAgent('agent-run', entry.id)
                toast('已排队，稍后查看运行记录')
              },
              'play',
            )
          : null,
        quiet('编辑', () => agentEditor(entry), 'pen'),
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
              ? '限定来源 · ' + entry.pages.length + ' 页和 ' + entry.dbs.length + ' 个数据库'
              : '按对话选取来源',
            entry.allowEdits === false ? ' · 只读' : ' · 修改前确认',
          ),
          sub(
            entry.owner && entry.trigger === 'schedule'
              ? (entry.enabled
                  ? '下次运行 · ' +
                    formatScheduleTime(entry.next, entry.timeZone) +
                    (entry.timeZone ? ' · ' + entry.timeZone : '')
                  : '已暂停') +
                  ' · ' +
                  scheduleRate(entry)
              : entry.owner
                ? entry.enabled && entry.trigger !== 'manual'
                  ? '自动运行中 · 使用创建者自己的模型'
                  : entry.trigger === 'manual'
                    ? '手动运行'
                    : '已暂停'
                : '共享 · 使用自己的模型',
          ),
        ),
        entry.owner ? quiet('设置', () => agentEditor(entry)) : null,
        entry.owner && entry.enabled && entry.trigger !== 'manual'
          ? quiet('暂停', async () => {
              await changeAgent('agent-pause', entry.id)
            })
          : null,
        entry.owner && entry.enabled && entry.trigger !== 'manual'
          ? quiet('运行一次', async () => {
              await changeAgent('agent-run', entry.id)
              toast('已排队，稍后查看运行记录')
            })
          : null,
        button('开始对话', () => agentChat(entry.id)),
      ),
    )
  }
  if (!list.children.length)
    list.append(div('bl-tip', '为常用任务保存指令与来源。可以让代理在指定时间或记录变化时生成私有草稿。'))
  const log = stack()
  const outcomes: Data = {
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
  for (const run of result.runs || []) {
    log.append(
      row(
        flex(run.name, sub(run.actor, ' · ', prettyTime(run.created, true))),
        badge(outcomes[run.status] || '未完成'),
        run.chat ? quiet('查看对话', () => chatPage(run.chat)) : null,
      ),
    )
  }
  if (log.children.length && result.jobs.length) log.append(line(), sub('自动任务'))
  for (const job of result.jobs) {
    const status = ({ running: '执行中', queued: '排队中', failed: '未完成', done: '已完成' } as Data)[
      job.status
    ]
    log.append(
      row(
        flex(job.name, sub(prettyTime(job.created, true), job.status === 'failed' ? ' · ' + job.info : '')),
        badge(status),
        job.status === 'done' ? quiet('查看结果', () => chatPage(job.info)) : null,
      ),
    )
  }
  return {
    content: [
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
  const a = cfg.agents.find((a: Data) => a.id === id)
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
export function agentEditor(a?: Data, activate?: (agent: Data) => void) {
  const routine = a?.trigger === 'schedule' && (!a?.id || a.routine === true)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const repeatZone = a?.timeZone || zone
  // Snapshot the editor's starting state. Another client or a scheduled run may advance it.
  const expected = a?.id
    ? { expectedVersion: a.version, expectedNext: a.next, expectedEnabled: a.enabled }
    : undefined
  const name = input(a?.name || '', '例如每周项目回顾')
  const description = input(a?.description || '', '一句话介绍擅长的任务')
  const instr = elText(a?.instruction || '', '任务、输出格式和边界', 3)
  let creationId: string | undefined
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
  ]
  const trigger = chooser(opt, a?.trigger || 'manual', () => draw(), '触发方式')
  const interval = chooser(
    [
      ...(a?.needsInterval ? [['choose', '选择重复频率', { icon: 'clock' }]] : []),
      [60, '每小时', { icon: 'clock' }],
      [1440, '每天', { icon: 'calendar' }],
      ['weekdays', '每个工作日', { icon: 'calendar', description: '周一至周五' }],
      [10080, '每周', { icon: 'calendar' }],
      ...(a?.interval && !a?.weekdays && ![60, 1440, 10080].includes(a.interval)
        ? [[a.interval, scheduleRate(a), { icon: 'clock' }]]
        : []),
    ],
    a?.needsInterval ? 'choose' : a?.weekdays ? 'weekdays' : a?.interval || 1440,
    () => nextRun(),
    '频率',
  )
  const nowMs = Date.now()
  const pausedPast = a?.id && a.trigger === 'schedule' && a.enabled === false && a.next > 0 && a.next <= nowMs
  const initialNext = pausedPast
    ? a!.next
    : a?.next > nowMs
      ? Math.floor(a!.next / 60000) * 60000 > nowMs
        ? a!.next
        : Math.ceil(a!.next / 60000) * 60000
      : nowMs + 3600000
  const initialText = formatLocalDateTimeInput(initialNext)
  const next = h('input', {
    type: 'datetime-local',
    'aria-label': '首次执行时间',
    class: 'input',
    value: initialText,
  })
  const scheduleHint = sub()
  scheduleHint.setAttribute('aria-live', 'polite')
  function keepPausedTime() {
    return pausedPast && next.value === initialText && !enabled.querySelector('input').checked
  }
  function resolvedNext() {
    if (keepPausedTime()) return initialNext
    // The repeated hour of a fall-back can map to two instants. Keep an
    // existing appointment exact when only its name or prompt changed.
    const raw = next.value === initialText && initialNext === expected?.expectedNext && initialNext > Date.now()
      ? initialNext
      : parseLocalDateTime(next.value)
    if (!Number.isFinite(raw) || raw <= Date.now()) return NaN
    return interval.value === 'weekdays' ? skipWeekendInZone(raw, repeatZone) : raw
  }
  function nextRun() {
    if (interval.value === 'choose') {
      scheduleHint.textContent = '暂不支持这项时间安排。请选择可用的重复频率，或取消。'
      return
    }
    const at = resolvedNext()
    if (keepPausedTime()) {
      scheduleHint.textContent = '已暂停 · 启用前请选择将来的执行时间'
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
  next.oninput = nextRun
  next.onchange = nextRun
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
    return routine ? (enabled.querySelector('input').checked ? '保存并启用' : '保存为暂停') : '保存代理'
  }
  let pages = new Set<string>(a?.pages || []),
    dbs = new Set<string>(a?.dbs || []),
    profile = a?.provider
      ? { provider: a.provider, model: a.model, reasoningEffort: a.reasoningEffort }
      : active('agent')
  const members = new Set<string>(a?.members || [])
  const editors = new Set<string>(a?.editors || (a?.fixed ? [] : a?.members || []))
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
    const others = S.team.info.people.filter(
      (u: Person) =>
        ['owner', 'admin', 'member'].includes(u.kind) && u.id !== S.team.info.user.id && !u.disabled,
    )
    const heading = h('summary', '', '共享代理 · ' + members.size)
    const choices = [
      ['none', '不共享'],
      ['read', '只读', { icon: 'eye' }],
    ]
    if (allowEdits) choices.push(['write', '可提议修改', { icon: 'pen' }])
    sharing.replaceChildren(
      heading,
      sub('成员可查看指令，使用自己的模型和额度。你只能查看成员的运行状态。请勿在指令中填写密钥。'),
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
  const deleteAgent = () =>
    confirmAction(
      routine ? '删除定时任务？' : '删除代理？',
      '自动任务也将停止。',
      async () => {
        await ai('agent-delete', { id: a!.id })
        await settings('代理与任务')
      },
      '删除',
      true,
    )
  const save = async () => {
    if (saving || disposed || submodal) return
    const when = trigger.value
    if (!name.value.trim() || !instr.value.trim()) return toast('请填写名称和任务指令')
    if (when === 'schedule' && interval.value === 'choose') {
      interval.focus()
      return toast('请先选择重复频率')
    }
    const scheduledNext = when === 'schedule' ? resolvedNext() : parseLocalDateTime(next.value)
    if (when === 'schedule' || fixed) {
      if (when === 'schedule' && !Number.isFinite(scheduledNext)) {
        if (!routine) modelSection.open = true
        next.focus()
        return toast('请选择将来的首次执行时间')
      }
      if (!pages.size && !dbs.size) {
        if (!routine) sourceSection.open = true
        sources.querySelector('button')?.focus()
        return toast('请先选择任务来源')
      }
      if (
        [...pages].some(
          (pid) => !S.doc.pages[pid] || S.team.role(S.doc.pages[pid]) !== 5 || S.team.info.aiBlocked[pid],
        ) ||
        [...dbs].some(
          (id) =>
            !S.doc.dbs[id] ||
            !S.doc.pages[S.doc.dbs[id].page] ||
            S.team.info.dbRoles?.[id] !== 5 ||
            S.team.info.aiBlocked[S.doc.dbs[id].page],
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
    const ctrl = new AbortController()
    saveCtrl = ctrl
    saving = true
    let saved: Data
    try {
      saved = await ai(
        'agent-save',
        {
          id: a?.id,
          ...expected,
          ...(!a?.id && when === 'schedule' ? { requestId: (creationId ??= uid()) } : {}),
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
          ...profile,
          trigger: when,
          routine,
          dailyLimit,
          interval: interval.value === 'weekdays' ? 1440 : +interval.value,
          weekdays: interval.value === 'weekdays',
          timeZone: repeatZone,
          next: scheduledNext,
          enabled: when !== 'manual' && enabled.querySelector('input').checked,
        },
        ctrl.signal,
      )
    } catch (error) {
      if (ctrl.signal.aborted || disposed) return
      throw error
    } finally {
      if (saveCtrl === ctrl) saveCtrl = undefined
      saving = false
    }
    if (ctrl.signal.aborted || disposed) return
    cfg.agents = saved.agents
    S.team?.refreshSidebar?.('agents')
    if (routine)
      toast(enabled.querySelector('input').checked ? '定时任务已启用' : '已保存，任务当前处于暂停状态')
    if (activate) {
      closeModal()
      activate(saved.agents.find((agent: Data) => agent.id === saved.id))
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
        ...[...pages].map((id) => badge(title(S.doc.pages[id]))),
        ...[...dbs].map((id) => badge(S.doc.dbs[id]?.title || '已移除')),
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
    draw()
    drawPermissions()
    const submit = action(submitLabel(), save)
    enabled.onchange = () => {
      if (trigger.value === 'schedule') nextRun()
      const label = submitLabel()
      const caption = submit.querySelector('.truncate')
      if (caption) caption.textContent = label
      else submit.textContent = label
      submit.setAttribute('aria-label', label)
    }
    box(
      routine ? (a?.id ? '编辑定时任务' : '安排任务') : a?.id ? '编辑代理' : '新建代理',
      [
        ...(!routine
          ? [look.node, templates, confirmTemplate]
          : [sub('按计划读取所选来源，向你的私人对话和收件箱发送结果。')]),
        routine
          ? field('名称', name)
          : div('bl-form-pair bl-agent-identity', field('名称', name), field('简介', description)),
        field(routine ? '每次执行的内容' : '指令', instr),
        a?.partialSource ? sub('临时选区、文件和受限页面不会自动加入定时任务。请核对下方的固定来源。') : null,
        ...(routine ? [sources, opts, modelSection] : [sourceSection, modelSection]),
        !routine && a?.subject ? sub('代理标识 · ' + a.subject) : null,
      ],
      [
        a?.id ? quiet('删除', deleteAgent) : null,
        grow(),
        activate
          ? quiet('取消', closeModal)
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
export function embed(p: Page, b: Block, placement: Data = {}) {
  const entries = cfg.agents.map((agent: Data) =>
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
  const r = await receive(
    await fetch(base + '/api/transcribe', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': blob.type || 'audio/webm' },
      body: blob,
      signal,
    }),
  )
  return (await r.json()).text
}
export async function voice(next: (s: string) => void, back?: () => void) {
  const audioModel = active('audio')
  if (!audioModel) return void settings()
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
    state.textContent = '仅发送这段音频给 ' + audioModel.model
    actions.replaceChildren(
      button('重录', begin),
      action('确认转写', async () => {
        state.textContent = '正在转写…'
        try {
          const result = await transcribe(blob, ctrl.signal)
          if (ctrl.signal.aborted) return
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
          if (!document.querySelector('#dialog>*') && !S.team.ended) back()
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
    if (!S.doc.pages[p.id] || !S.team.canEdit(S.doc.pages[p.id])) return
    const text = elText(transcript, '粘贴会议转录稿，或选择录音转写', 7)
    const result = elText(draft, 'AI 将在这里生成会议纪要', 6)
    const skill = chooser(
      [
        ['meeting', '会议纪要', { icon: 'text' }],
        ['todos', '行动项', { icon: 'checkSquare' }],
        ...skills('meeting')
          .filter((s) => !s.builtin)
          .map((s) => [s.id, s.name]),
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
      await clean()
      if (!result.value.trim()) throw Error('请先生成或填写纪要')
      await checkAiWrite(p.id)
      const live = S.doc.pages[p.id]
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
      const busy = (on: boolean) => {
        cancel.hidden = !on
        for (const node of [skill, voiceButton, insert, text, result, consent.querySelector('input')])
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
      } catch (e: any) {
        result.value = previous
        if (e.name !== 'AbortError') throw e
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
      () => ctrl?.abort(),
    )
  }
  show()
}
