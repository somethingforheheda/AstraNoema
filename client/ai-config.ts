import { isRecord } from './values'
import { S } from '../public/state.js'
import {
  h,
  div,
  span,
  grow,
  btn,
  icon,
  item,
  label,
  input,
  line,
  field,
  toast,
  confirmAction,
  pop,
} from '../public/ui.js'
import { ai, config, post } from './net'
import type { AgentListResponse } from './tasks'
import { orderedSkills, quick, type Skill, type SkillHost, type Surface } from './skill-model'
export { quick } from './skill-model'
import {
  stack,
  row,
  action,
  sub,
  flex,
  check,
  chooser,
  badge,
  elText,
  quiet,
  button,
  box,
  dialogRead,
  tabBox,
  type TabRefresh,
} from './widgets'

import { cfg, update } from './ai-settings-state'
export { cfg, update, primeSettings, chatSettings } from './ai-settings-state'

type ChatModel = import('./chat-drafts').ChatModel
export type ModelKind = 'agent' | 'writing' | 'audio' | 'chat'
export type ModelOverride = {
  provider?: string | null
  model?: string | null
  reasoningEffort?: string
}
export type ProviderSummary = {
  id: string
  name: string
  models: string[]
  base?: string
  updated?: number
}
export type GenerateRequest = Partial<ChatModel> & {
  mode: 'agent' | 'writing' | 'chat'
  prompt?: string
  skill?: string
  selected?: string
  textSelection?: ReturnType<typeof import('./page-context').textSelection>
  originPage?: string
  pages?: string[]
  dbs?: string[]
  explicitDbs?: string[]
  blockIds?: string[]
  wholePage?: string
  layoutOnly?: boolean
  search?: boolean
  images?: string[]
  agentStream?: boolean
  runId?: string
  remember?: boolean
  chat?: string
  agent?: string
  retryChat?: string
  approval?: string
  transientReadOnly?: boolean
  research?: boolean
}
export type StreamResult = Record<string, unknown> & { answer: string }
type ProviderRole = 'agent' | 'writing' | 'audio'
type ProviderDefaultChoice = { model: string }
type ProviderDefaultKey = ProviderRole | 'chat'

const PROVIDER_ROLES: readonly [ProviderRole, string][] = [
  ['agent', '代理'],
  ['writing', '写作'],
  ['audio', '语音'],
]
const SCENE_ROLES: readonly [ProviderRole, string][] = [
  ['agent', '星念笔记 AI 代理'],
  ['writing', '行内写作'],
  ['audio', '语音转写'],
]

function providerBase(p: object): string {
  return 'base' in p && typeof p.base === 'string' ? p.base : ''
}
function providerUpdated(p: object): number | undefined {
  return 'updated' in p && typeof p.updated === 'number' ? p.updated : undefined
}
function binding(value: unknown): value is ChatModel {
  return !!value && typeof value === 'object' &&
    'provider' in value && typeof value.provider === 'string' &&
    'model' in value && typeof value.model === 'string'
}
export function active(kind: ModelKind = 'agent', override?: ModelOverride | null): ChatModel | null {
  const selected = cfg.defaults[kind]
  const fallback = binding(selected) ? selected : kind !== 'audio' ? cfg.defaults.chat || cfg.defaults.agent : null
  const choice = override || fallback
  if (!binding(choice) || !cfg.providers.some(p => p.id === choice.provider)) return null
  if (override && fallback && fallback.provider === choice.provider && fallback.model === choice.model)
    return { ...fallback, ...choice }
  return choice
}
export function effortPicker(
  kind: ModelKind,
  selected: ModelOverride | null | undefined,
  save: (next: ChatModel) => void | Promise<void>,
  label = '思考强度',
) {
  const model = active(kind, selected)
  if (kind === 'audio' || !model || !/(?:^|[/:])gpt-6\.[23]-astra(?:-\d{4}-\d{2}-\d{2})?$/i.test(model.model))
    return null
  const levels = [
    ['auto', '默认', '跟随模型设置'],
    ['low', '低', '简短问答和快速校对'],
    ['medium', '中', '日常写作和整理'],
    ['high', '高', '复杂分析和页面设计'],
    ['xhigh', '超高', '深入推理和多步任务'],
    ['max', '最高', '需要 Responses 接口，可能耗时更长'],
  ]
  const chosen = model.reasoningEffort || 'auto'
  const control = chooser(
    levels.map(([id, name, description]) => [id, name, { icon: 'bulb', description }]),
    chosen,
    (value: string) => save({ ...model, reasoningEffort: value }),
    label,
  )
  control.classList.add('bl-effort')
  control.dataset.tip = label + ' · ' + (levels.find((x) => x[0] === chosen)?.[1] || '默认')
  return control
}
export function skills(where: Surface = 'page'): Skill[] {
  return orderedSkills(cfg.skills, cfg.defaults?.order ?? []).filter(
    item => (!item.builtin || quick.includes(item.id)) && item.options?.[where] !== false,
  )
}
export function needModel(kind: ModelKind = 'agent', override?: ModelOverride | null) {
  const selected = active(kind, override)
  if (!selected) {
    void settings()
    throw Error('请先添加供应商并选择模型')
  }
  return selected
}
export function picker(kind: ModelKind, selected: ModelOverride | null | undefined, save: (v: ChatModel) => void) {
  const current = active(kind, selected)
  const control = btn(
    null,
    [span('truncate', current?.model || '未配置'), icon('down', 13)],
    (_: Event, t: HTMLElement) => {
      const list = div('bl-options')
      const draw = (s = '') => {
        list.replaceChildren()
        for (const p of cfg.providers) {
          const models = new Set<string>(p.models)
          for (const v of Object.values(cfg.defaults))
            if (binding(v) && v.provider === p.id && v.model) models.add(v.model)
          const filtered = Array.from(models).filter((m) => m.toLowerCase().includes(s.toLowerCase()))
          if (!filtered.length) continue
          list.append(label(p.name))
          for (const model of filtered)
            list.append(
              item(
                null,
                model,
                () => save({ provider: p.id, model }),
                current?.provider === p.id && current.model === model ? icon('check', 16) : null,
              ),
            )
        }
        if (!list.childElementCount)
          list.append(sub(s.trim() ? '没有匹配的模型' : '暂无可用模型，请先添加供应商'))
      }
      const find = input('', '搜索模型', draw)
      draw()
      pop(t, [div('pad', find), list, line(), item('settings', '管理模型', () => settings())], {
        focus: find,
        width: 264,
        above: true,
        sheet: true,
      })
    },
    'btn small bl-model',
  )
  control.setAttribute('aria-label', '选择模型 · ' + (current?.model || '未配置'))
  return control
}
// The transport, DOM and provider may reject with values from different realms.
export function aiFailure(reason: unknown) {
  const detail = reason && typeof reason === 'object' ? reason : undefined
  const message = detail && 'message' in detail ? detail.message : reason
  return {
    aborted: !!detail && 'name' in detail && detail.name === 'AbortError',
    message: typeof message === 'string' && message ? message : '请求未完成，请重试',
  }
}

export async function stream(
  body: GenerateRequest | {
    mode: 'room'; room: string; post: string; attempt: number
  },
  signal: AbortSignal,
  paint: (all: string, fresh: boolean) => void,
  step?: (t: string, activity?: Record<string, unknown>) => void,
  onChatId?: (id: string) => void,
): Promise<StreamResult> {
  const { response, current } = await post('/api/ai', JSON.stringify({ ...body, action: 'generate' }), signal, {}, raw => {
    // Even a failed first turn may have a conversation id.
    const id = raw.headers.get('X-Boundless-Chat-Id')
    if (id && /^[a-f0-9]{24}$/.test(id)) onChatId?.(id)
  })
  if (!response.body) throw Error('本次响应中断，未收到完整结果')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let all = '',
    pending = '',
    partial = '',
    preview = false,
    result: Record<string, unknown> | undefined
  const consume = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return
    const chunk: unknown = JSON.parse(trimmed)
    if (!isRecord(chunk)) return
    if (chunk.error) throw Error(typeof chunk.error === 'string' ? chunk.error : String(chunk.error))
    if (isRecord(chunk.preview) && typeof chunk.preview.answerDelta === 'string') {
      partial = (chunk.preview.fresh ? '' : partial) + chunk.preview.answerDelta
      paint(partial, !preview || !!chunk.preview.fresh)
      preview = true
    }
    if (typeof chunk.text === 'string' && chunk.text) {
      all += chunk.text
      paint(all, preview)
      preview = false
    }
    if (typeof chunk.progress === 'string' && chunk.progress) {
      if (chunk.activity != null && !isRecord(chunk.activity)) throw Error('无法读取本次进度')
      step?.(chunk.progress, chunk.activity ?? undefined)
    }
    if (isRecord(chunk.finished)) result = chunk.finished
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      current()
      if (done) break
      pending += value
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        consume(pending.slice(0, end))
        pending = pending.slice(end + 1)
      }
    }
    if (pending.trim()) consume(pending)
    if (!result) throw Error('本次响应中断，未收到完整结果')
    if (result.answer !== undefined && typeof result.answer !== 'string') throw Error('模型未返回有效文本，请重试')
    return { ...result, answer: result.answer ?? all }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}
type AgentSettings = AgentListResponse
export function loadAiState(kind: 'config'): Promise<void>
export function loadAiState(kind: 'agents'): Promise<AgentSettings>
export function loadAiState(kind: 'config' | 'agents') {
  return kind === 'agents' ? ai<AgentSettings>('agents') : update()
}

export function skillHost(active: () => boolean): SkillHost {
  const team = S.team, actor = team.info.user.id
  const canPublish = team.info.canCreate && team.info.user.kind !== 'guest'
  return {
    active,
    canPublish,
    people: !canPublish ? [] : (team.info.people ?? []).filter(
      (p: import('./net').Person) => !p.disabled && p.kind !== 'guest' && p.id !== actor,
    ),
    items: () => orderedSkills(cfg.skills, cfg.defaults?.order ?? []),
    reorder: async order => {
      if (active()) await update('prefs', { defaults: { order } })
    },
    save: async data => {
      if (active()) await update('skill', data)
    },
    remove: async id => {
      if (active()) await update('delete-skill', { id })
    },
  }
}

export async function aiSettingsPanel(
  selected: string,
  refresh: TabRefresh,
  fresh: boolean,
  configRead: TabRefresh,
  agentRead: (fresh?: boolean) => Promise<AgentSettings>,
) {
  if (selected === '代理与任务') {
    const team = S.team
    const actor = team?.info?.user?.id
    const workspace = team?.info?.workspace?.id
    const active = () =>
      !!team && S.team === team && !team.ended && team.info?.user?.id === actor && team.info?.workspace?.id === workspace
    const [result] = await Promise.all([agentRead(fresh), configRead()])
    if (!active()) return { content: [] }
    return S.team.ai.agents(result, refresh)
  }
  if (selected === '技能') {
    const team = S.team
    const actor = team?.info?.user?.id
    const active = () => !!actor && S.team === team && !team.ended && actor === team.info.user.id
    const [library] = await Promise.all([import('./ai-skills'), configRead(fresh)])
    if (!active()) return { content: [] }
    return {
      ...library.skillsLibrary(skillHost(active)),
      footer: quiet('打开技能市场', () => S.team.ai.chatPage('skills'), 'grid'),
    }
  }
  await configRead(fresh)
  return settingsPanel(selected, refresh)
}

export function settings(tab = '模型服务') {
  if (S.team?.settings) return S.team.settings('AI 与模型', tab)
  const configRead = dialogRead(() => loadAiState('config'))
  const agentRead = dialogRead(() => loadAiState('agents'))
  const opened = tabBox(
    ['模型服务', '技能', '个人指令', '代理与任务', ...(S.team?.info?.canCreate ? ['AI 群聊'] : [])],
    tab,
    (selected) => (selected === '代理与任务' ? selected : 'AI 与模型'),
    (selected, refresh, fresh) => aiSettingsPanel(selected, refresh, fresh, configRead, agentRead),
  )
  if (S.team?.info?.canCreate) void agentRead().catch(() => {})
  return opened
}

function settingsPanel(tab: string, refresh: TabRefresh) {
  if (tab === 'AI 群聊' && S.team?.info?.canCreate) {
    const on = cfg.defaults.botRooms === true
    const choice = check('开启 AI 群聊', on, async enabled => {
      await update('prefs', { defaults: { botRooms: enabled } })
      await refresh(true)
    })
    return {
      content: [
        choice,
        sub('每个工作区单独开启。关闭后保留群聊，其他人也会暂停访问你创建的群。'),
        row(icon('people', 20), flex(h('strong', '', '为不同任务组队'),
          sub('可以独自和 Bot 讨论，也可以邀请工作区成员加入。接受邀请后能查看全部群消息。'))),
        row(icon('at', 20), flex(h('strong', '', '输入 @ 点名'),
          sub('点名或引用某个 Bot 时，由它回答。私人群没点名时，各 Bot 根据背景判断是否接话。每个参与判断的 Bot 调用一次模型，保持安静也会计入用量。'))),
        ...(on ? [
          check('让 Bot 在多人群里也能主动接我的话', cfg.defaults.sharedRoomReplies === true, async enabled => {
            await update('prefs', { defaults: { sharedRoomReplies: enabled } })
          }),
          sub('仅影响你发出的消息。开启后，没有点名的群消息也会连同近期对话交给自己的模型判断，使用你的额度。')
        ] : []),
        row(icon('book', 20), flex(h('strong', '', '每位 Bot 有独立记忆和技能'),
          sub('在「我的 Bot」管理长期记忆、各群的短期记忆与技能。私人群可自动记住偏好，支持关闭。'))),
        row(icon('shield', 20), flex(h('strong', '', '多人群的使用范围'),
          sub('近期群消息、允许在多人群使用的记忆、已添加的内置或公开技能可能交给发言人的模型。不会自动附带私人笔记、文件或其他对话。'))),
      ],
      footer: on ? action('打开 AI 群聊', () => S.team.ai.chatPage('rooms'), 'people') : undefined,
    }
  }
  if (tab === '个人指令') {
    const instructions = elText(
      cfg.defaults.instructions || '',
      '例如「用简体中文回复，保留技术术语的原名。」',
      7,
    )
    const allowance = h('input', {
      class: 'input',
      type: 'number',
      min: 0,
      max: 100000,
      step: 1,
      value: cfg.defaults.dailyLimit ?? 0,
      'aria-label': '24 小时调用上限',
    })
    const control = chooser(
      [
        ['ask', '每次确认', { icon: 'shield', description: '写入前逐次确认，可在对话中更改' }],
        ['readonly', '只读', { icon: 'eye', description: '允许查询和回答，禁止代理写入' }],
      ],
      cfg.defaults.approval || 'ask',
      () => {},
      '代理权限',
    )
    return {
      content: [
        field('我的偏好', instructions),
        sub('这些指令将随写作和对话请求发送给所选模型，请勿填写密钥。'),
        field('代理权限', control),
        field('24 小时调用上限 · 已发起 ' + (cfg.usage || 0) + ' 次', allowance),
        sub(
          '填 0 不设个人上限。按请求次数计算，包含连接测试、语音和代理的多轮调用。实际费用由模型服务商结算。',
        ),
        sub('选区外的正文不会自动加入请求。需要更多资料时，在对话框中主动选择页面、数据库或文件。'),
      ],
      footer: action('保存', async () => {
        const team = S.team
        const actor = team?.info?.user?.id
        const workspace = team?.info?.workspace?.id
        const activeSession = () =>
          !!team && S.team === team && !team.ended && team.info?.user?.id === actor && team.info?.workspace?.id === workspace
        const rawLimit = allowance.value.trim()
        const dailyLimit = rawLimit === '' ? 0 : Number(rawLimit)
        if (!allowance.checkValidity() || !Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 100000)
          throw Error('请求上限需要是 0 至 100000 的整数')
        await update('prefs', {
          defaults: {
            instructions: instructions.value,
            approval: control.value,
            dailyLimit,
          },
        })
        if (!activeSession()) return
        toast('个人指令已保存')
        await refresh(true)
      }),
    }
  }
  const head = row(
    flex(h('strong', '', '我的供应商')),
    button('添加供应商', () => provider(), 'btn border', 'plus'),
  )
  const providers = cfg.providers.map((p) =>
    row(
      icon('server', 18),
      flex(div('truncate', p.name), div('bl-sub truncate', providerBase(p))),
      badge(p.models.length + ' 个模型'),
      button('编辑', () => provider(p), 'btn small border'),
    ),
  )
  const body: HTMLElement[] = [head, ...providers]
  if (config.lab) body.push(div('bl-tip', '本地验收环境 · 使用模拟供应商，不能填写真实 Key。'))
  if (!providers.length)
    body.push(
      div(
        'bl-tip',
        div('bl-section', '接入自己的模型'),
        sub('填写 OpenAI 兼容地址和 Key 后，点击「获取模型」。选择完成前不会向外发送笔记。'),
        action('配置第一个模型', () => provider(), 'plus'),
      ),
    )
  if (providers.length) {
    body.push(line(), h('strong', '', '场景默认模型'))
    for (const [k, t] of SCENE_ROLES) {
      const save = async (v: ChatModel) => {
        await update('prefs', { defaults: { [k]: v } })
        await refresh()
      }
      const pick = picker(k, undefined, save)
      const effort = effortPicker(k, undefined, save, t + '思考强度')
      body.push(row(flex(t), pick, effort))
    }
  }
  body.push(sub('Key 由服务端加密保管，仅限当前账号。获取列表只发送认证信息，不会试用模型。'))
  return { content: body }
}
export function provider(saved?: ProviderSummary) {
  const lab = config.lab
  const defaultBase = lab ? 'https://studio.example/v1' : 'https://api.qijixing.fun'
  const existingBase = saved ? providerBase(saved) : ''
  const savedBase = existingBase.trim().replace(/\/+$/, '')
  const name = input(saved?.name || (lab ? '本机示例' : ''), '供应商名称')
  const base = input(existingBase || defaultBase, defaultBase, null, {
    autocomplete: 'off',
    spellcheck: false,
  })
  const secret = input(
    lab && !saved ? 'demo-writing' : '',
    saved ? '已保存 · 留空沿用原 Key' : '输入 API Key',
    null,
    { type: 'password', autocomplete: 'new-password' },
  )
  const effectiveBase = () => (base.value.trim() || defaultBase).replace(/\/+$/, '')
  const sameSavedBase = () => !!saved && effectiveBase() === savedBase
  const defaultFor = (key: ProviderRole): ChatModel | undefined => {
    const value = key === 'agent' ? cfg.defaults.agent || cfg.defaults.chat : cfg.defaults[key]
    return binding(value) ? value : undefined
  }
  const bindings: Record<ProviderRole, ChatModel | undefined> = {
    agent: defaultFor('agent'),
    writing: defaultFor('writing'),
    audio: defaultFor('audio'),
  }
  const current = PROVIDER_ROLES
    .map(([key]) => bindings[key])
    .find((d): d is ChatModel => !!d && !!saved && d.provider === saved.id && !!d.model)
  const model = input(current?.model || '', '输入或选择模型 ID', null, { spellcheck: false })
  const path = sub(''),
    status = sub(''),
    list = div('bl-options bl-model-list'),
    find = input('', '搜索模型')
  status.hidden = true
  const modelsHeading = h('summary', '', '可用模型')
  const panel = h('details', 'bl-form-section', modelsHeading, stack(find, list))
  const team = S.team
  const actor = team?.info?.user?.id
  const workspace = team?.info?.workspace?.id
  const activeSession = () =>
    !!team && S.team === team && !team.ended && team.info?.user?.id === actor && team.info?.workspace?.id === workspace
  let items: string[] = saved?.models || [],
    seq = 0,
    closed = false,
    controller: AbortController | undefined
  const makeSwitch = (k: ProviderRole, t: string) =>
    check(
      t,
      saved
        ? bindings[k]?.provider === saved.id && bindings[k]?.model === current?.model
        : !bindings[k] && k !== 'audio',
    )
  const switches: Record<ProviderRole, HTMLLabelElement> = {
    agent: makeSwitch('agent', '代理'),
    writing: makeSwitch('writing', '写作'),
    audio: makeSwitch('audio', '语音'),
  }
  function show() {
    list.replaceChildren()
    panel.hidden = !items.length
    modelsHeading.textContent = '可用模型 · ' + items.length
    const matches = items.filter((x) => x.toLowerCase().includes(find.value.trim().toLowerCase()))
    for (const id of matches)
      list.append(
        btn(
          null,
          [span('truncate', id), grow(), model.value === id ? icon('check', 15) : null],
          () => {
            model.value = id
            testConfirm = false
            show()
          },
          'item ' + (model.value === id ? 'selected' : ''),
          id,
        ),
      )
    if (!matches.length) list.append(sub('没有匹配结果，可直接填写完整模型 ID'))
    secret.placeholder = !saved
      ? '输入 API Key'
      : sameSavedBase()
        ? '已保存 · 留空沿用原 Key'
        : '地址已改变，请重新输入对应的 API Key'
    const b = effectiveBase()
    try {
      const url = new URL(b)
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error()
      path.textContent = 'GET ' + b + '/models'
    } catch {
      path.textContent = '使用 HTTPS 地址，留空默认 ' + defaultBase
    }
  }
  function msg(value: string, err = false) {
    status.hidden = !value
    status.className = err ? 'bl-error' : 'bl-sub'
    status.textContent = value
  }
  function reset(address = false) {
    seq++
    controller?.abort()
    testConfirm = false
    if (address) secret.value = ''
    model.value = ''
    items = []
    panel.open = false
    find.value = ''
    get.disabled = false
    msg(
      address
        ? sameSavedBase()
          ? '地址已恢复，可留空沿用原 Key，请重新获取模型'
          : '地址已改变，请重新输入对应的 Key'
        : '已清空旧分组，请重新获取模型',
    )
    show()
  }
  function payload() {
    if (lab && secret.value && !/^demo-(writing|research|empty|error)$/.test(secret.value))
      throw Error('验收库只能使用预设的演示 Key')
    return {
      id: saved?.id,
      version: saved ? providerUpdated(saved) : undefined,
      name: name.value.trim() || '自定义接口',
      base: base.value.trim() || defaultBase,
      secret: secret.value.trim(),
      model: model.value.trim(),
    }
  }
  const get = button(
    '获取模型',
    async () => {
      const id = ++seq
      controller?.abort()
      controller = new AbortController()
      msg('正在获取模型…')
      try {
        const result = await ai<{ models: string[] }>('models', payload(), controller.signal)
        if (seq !== id) return
        items = result.models
        panel.open = items.length > 0
        find.value = ''
        if (!items.includes(model.value)) model.value = ''
        msg(
          items.length
            ? '已获取当前 Key 可见的 ' + items.length + ' 个模型'
            : '当前分组没有可见的模型，可手动填写',
        )
        show()
      } catch (e) {
        if (seq === id) {
          msg(aiFailure(e).message, true)
          items = []
          show()
        }
      }
    },
    'btn border',
    'refresh',
  )
  let testConfirm = false
  const test = button('测试连接', async () => {
    const p = payload()
    if (!p.model) return msg('请先选择或输入模型', true)
    if (!testConfirm && !lab) {
      testConfirm = true
      msg('将发送一条简短请求，可能计费，不含笔记。再次点击测试连接以确认。')
      return
    }
    testConfirm = false
    const id = ++seq
    controller?.abort()
    controller = new AbortController()
    try {
      msg('正在测试…')
      await ai('test', p, controller.signal)
      if (seq === id) msg('连接正常，模型已回复')
    } catch (err) {
      if (seq === id) msg(aiFailure(err).message, true)
    }
  })
  const save = action('保存设置', async () => {
    if (closed || !activeSession()) return
    try {
      const p = payload()
      if (!p.model) return msg('请选择模型或手动填写 ID', true)
      const roleDefaults: Partial<Record<ProviderDefaultKey, ProviderDefaultChoice>> = {}
      for (const [k] of PROVIDER_ROLES) {
        if (switches[k].querySelector('input')?.checked) roleDefaults[k] = { model: p.model }
        else if (saved && bindings[k]?.provider === saved.id && bindings[k]?.model === current?.model)
          roleDefaults[k] = { model: '' }
      }
      if (!Object.keys(roleDefaults).length && !cfg.providers.length) roleDefaults.agent = { model: p.model }
      // A legacy chat binding can supply the default agent until an account selects one.
      if (
        roleDefaults.agent?.model === '' &&
        !cfg.defaults.agent &&
        saved &&
        cfg.defaults.chat?.provider === saved.id
      )
        roleDefaults.chat = { model: '' }
      const defaults: Record<string, unknown> = { ...roleDefaults }
      seq++
      controller?.abort()
      await update('provider', { ...p, models: [...new Set([...items, p.model])], defaults })
      if (closed || !activeSession()) return
      toast('已保存模型设置')
      await settings()
    } catch (e) {
      if (!closed && activeSession()) msg(aiFailure(e).message, true)
    }
  })
  base.oninput = () => reset(true)
  secret.oninput = () => reset()
  find.oninput = show
  model.oninput = () => {
    testConfirm = false
    show()
  }
  const samples = lab
    ? row(
        ...[
          ['writing', '写作组'],
          ['research', '研究组'],
          ['empty', '空分组'],
          ['error', '无效 Key'],
        ].map(([key, txt]) =>
          quiet(txt, () => {
            secret.value = 'demo-' + key
            reset()
          }),
        ),
      )
    : null
  const del = saved?.id
    ? button(
        '删除',
        () =>
          confirmAction(
            '删除供应商？',
            '删除后需要重新填写 Key，使用它的自动任务也会暂停。',
            async () => {
              const page = S.pageId, peek = S.peekId
              await update('delete-provider', { id: saved.id })
              if (
                !activeSession() ||
                page !== S.pageId ||
                peek !== S.peekId ||
                document.querySelector('#dialog > *,#pop > *')
              )
                return
              await settings()
            },
            '删除',
            true,
          ),
        'btn danger',
      )
    : null
  box(
    saved?.id ? '编辑供应商' : '添加模型供应商',
    [
      div('bl-form-pair bl-provider-address', field('名称', name), field('Base URL', base)),
      path,
      field('API Key', secret),
      samples,
      saved ? sub('更换地址或 Key 会停用此服务的自动任务，并重置未勾选的用途。') : null,
      row(flex(h('strong', '', '模型')), get),
      model,
      status,
      panel,
      h(
        'details',
        'bl-form-section',
        h('summary', '', '默认模型用途'),
        stack(row(...Object.values(switches)), sub('仅在支持语音转写的服务上选择语音用途。')),
      ),
    ],
    [del, quiet('返回', () => settings()), grow(), test, save],
    514,
    false,
    () => {
      closed = true
      seq++
      controller?.abort()
      secret.value = ''
    },
  )
  show()
}
