/** Optional workspace rooms. Ordinary chats never attach to this transcript. */
import { S } from '../public/state.js'
import {
  btn, confirmAction, copyText, div, field, grow, h, ib, icon, input, isComposingInput, span, toast,
} from '../public/ui.js'
import { face } from './agent-ui'
import { active, aiFailure, cfg, settings, stream } from './ai-config'
import type { RoomBot, RoomSummary } from './ai-settings-state'
import { richAnswer } from './answer'
import { chatPage } from './chat'
import type { Persona } from './chat-input'
import { ai, Issue, type Person } from './net'
import { agentEditor } from './tasks'
import { isRecord } from './values'
import { action, badge, button, check, chooser, flex, quiet, row, stack, sub } from './widgets'

type View = {
  pane: HTMLElement
  heading: HTMLElement
  content: HTMLElement
  bottom: HTMLElement
  live(): boolean
  signal: AbortSignal
  stop?: () => void
}
type Bot = RoomBot & { id: string; custom?: Persona }
type Message = { user?: string; bot?: string; name: string; text: string; at: number; avatar?: string; summary?: boolean; turn?: number }
type History = {messages: Message[]; before?: number}
type Room = History & RoomSummary & {
  leader: string; members: string[]; shared: boolean; bots: Bot[]
  people: {id:string; name:string; pending:boolean}[]
}
type Change = Room | {unchanged:true} | (History & {delta:true; edited:number})
const list = () => chatPage('rooms')
function profiles(): Bot[] {
  const builtins = Object.entries(cfg.roomBots || {}).map(([id, profile]) => ({ ...profile, id }))
  const custom = cfg.agents.filter(a => a.owner && 'trigger' in a && a.trigger === 'manual' && !a.routine)
  return [...builtins, ...custom.map(a => ({ ...a, custom: a }))]
}
const portraits = (bots: Bot[]) => div('bl-room-faces', ...bots.map(bot => face(bot.avatar, 36)))
const botNote = (bot: Bot) => bot.description || (bot.custom?.model ? bot.custom.model : '自定义 Bot')
function editBot(view: View, done: (bot: Persona) => void, original?: Persona) {
  agentEditor(original ?? { trigger: 'manual', allowEdits: false }, bot => {
    if (!view.live()) return
    if (bot) done(bot)
    else welcome(view)
  }, undefined, 'room')
}


// A view owns one refresh loop. Switching to a form, closing the pane or
// changing account aborts its pending read and detaches visibility listeners.
function watch(view: View, run: (signal: AbortSignal) => Promise<void>, delay: number) {
  view.stop?.()
  const ctrl = new AbortController()
  const {signal} = ctrl
  let timer = 0
  let reading = false
  const stop = view.stop = () => {
    window.clearTimeout(timer)
    ctrl.abort()
    view.signal.removeEventListener('abort', stop)
  }
  async function tick() {
    if (!view.live() || signal.aborted) return stop()
    if (reading || document.hidden) return
    window.clearTimeout(timer)
    reading = true
    try {
      await run(signal)
    } catch (error) {
      if (!signal.aborted && view.live() && error instanceof Issue && [403,404].includes(error.status)) {
        stop()
        toast('群聊已关闭或你已不在群中')
        list()
      }
    } finally {
      reading = false
      if (!signal.aborted && view.live()) timer = window.setTimeout(tick, delay)
    }
  }
  view.signal.addEventListener('abort', stop, {once:true})
  document.addEventListener('visibilitychange', tick, {signal})
  window.addEventListener('online', tick, {signal})
  window.addEventListener('focus', tick, {signal})
  timer = window.setTimeout(tick, delay)
}

function invitation(view: View, room: RoomSummary) {
  async function reply(join: boolean) {
    await ai(join ? 'room-join' : 'room-leave', {id:room.id}, view.signal)
    if (view.live()) chatPage(join ? room.id : 'rooms')
  }
  return div('bl-room-invite',
    row(icon('people'), flex(h('strong', '', room.name), sub(room.host + ' 邀请你加入'))),
    sub('加入后可查看完整群记录。群内文字可能会发给成员选择的模型。只发文字不消耗模型额度。'),
    row(quiet('拒绝', () => reply(false)), action('加入群聊', () => reply(true))))
}

function welcome(view: View) {
  view.heading.textContent = 'AI 群聊'
  view.bottom.replaceChildren()
  const bots = profiles()
  const groups = div('bl-room-groups')
  const title = h('h2', '')
  function render(items: RoomSummary[]) {
    const invites = items.filter(r => r.role === 'invited')
    const chats = items.filter(r => r.role !== 'invited')
    title.textContent = chats.length ? '我的群聊' : '一起讨论一个问题'
    groups.replaceChildren(...invites.map(r => invitation(view, r)), ...chats.map(room =>
      btn('people', [span('truncate', room.name), grow(),
        room.role === 'member' ? sub('群主 ' + room.host) : null, icon('right', 15)],
      () => chatPage(room.id), 'bl-room-link')))
  }
  render(cfg.rooms || [])
  let shown = JSON.stringify(cfg.rooms)
  watch(view, async signal => {
    const {rooms} = await ai<{rooms:RoomSummary[]}>('room-list', {}, signal)
    if (!view.live() || signal.aborted || JSON.stringify(rooms) === shown) return
    cfg.rooms = rooms
    shown = JSON.stringify(rooms)
    render(rooms)
  }, 4500)
  const newGroup = () => editRoom(view)
  const custom = bots.filter(b => b.custom)
  const hero = div('bl-room-hero',
    portraits(bots.slice(0, 3)),
    title,
    sub('和不同角色的 Bot 讨论，也可以邀请工作区成员一起发言。'),
    action('新建群聊', newGroup, 'plus'),
  )
  const add = () => editBot(view, () => welcome(view))
  view.content.replaceChildren(hero, groups,
    row(h('strong', '', '我的 Bot'), grow(), button('定制 Bot', add, 'btn small border', 'plus')),
    ...custom.map(bot => row(face(bot.avatar), flex(div('truncate', bot.name), sub(botNote(bot))),
      quiet('编辑', () => editBot(view, () => welcome(view), bot.custom), 'pen'))),
    ...(!custom.length ? [sub('新建可复用的 Bot，为它设置头像、擅长的任务、工作指令和模型。')] : []),
    quiet('管理代理与任务', () => settings('代理与任务'), 'settings'))
  view.content.scrollTop = 0
}

function editRoom(view: View, room?: Room, cancel: () => void = () => welcome(view)) {
  const { heading, content, bottom, live, signal } = view
  view.stop?.()
  heading.textContent = room ? '群设置' : '新建群聊'
  const name = input(room?.name || '', '例如，产品评审组', null, { maxLength: 60, 'aria-label': '群名称' })
  const chosen = new Set(room?.members ?? ['bot-analyst', 'bot-reviewer'])
  let leader = room?.leader || 'bot-analyst'
  const rows = stack()
  const lead = div('')
  const count = sub('')
  const warning = sub('')
  const self = S.team.info.user.id
  const people: Person[] = (S.team.info.people || []).filter((p:Person) =>
    !p.disabled && ['owner','admin','member'].includes(p.kind) && p.id !== self)
  const current = new Map(room?.people.filter(p => p.id !== self).map(p => [p.id, p]))
  const humans = new Set(current.keys())
  const roles = new Map<string,string>()
  if (room?.shared) for (const b of room.bots) roles.set(b.id, b.description || '')
  const roster = div('bl-room-people')
  const invited = sub('')
  const publicRoles = stack()
  const find = input('', '搜索工作区成员', () => showPeople(), {'aria-label':'搜索工作区成员'})
  function showPeople() {
    const query = find.value.trim().toLowerCase()
    roster.replaceChildren(...people.filter(p => p.name.toLowerCase().includes(query)).map(p => {
      const label = check(p.name, humans.has(p.id), yes => {
        if (yes && humans.size >= 50) throw Error('最多邀请 50 位工作区成员')
        if (yes) humans.add(p.id)
        else humans.delete(p.id)
        drawRoles()
      })
      const state = current.get(p.id)
      return row(label, grow(), state ? badge(state.pending ? '待加入' : '已加入') : null)
    }))
    if (!roster.childElementCount) roster.append(sub('没有匹配的工作区成员'))
  }
  function drawRoles() {
    const shared = humans.size > 0
    invited.textContent = shared ? '已选 ' + humans.size + ' 人' : '仅自己'
    const custom = profiles().filter(bot => bot.custom && chosen.has(bot.id))
    publicRoles.replaceChildren(...(shared && custom.length ? [
      h('strong', '', '为定制 Bot 设置群内职责'),
      sub('群成员可以看到 Bot 名称、头像和这里填写的职责。私人指令和模型配置只对你可见。'),
      ...custom.map(bot => field(bot.name + '的群内职责',
        input(roles.get(bot.id) || '', '例如，复核每项预算和合计金额', text => roles.set(bot.id, text),
          {maxLength:500, 'aria-label':bot.name + '的群内职责'}))),
    ] : []))
    publicRoles.hidden = !publicRoles.childElementCount
  }
  const save = action(room ? '保存群设置' : '创建群聊', async () => {
    if (!name.value.trim()) {
      name.focus()
      return toast('请输入群名称')
    }
    const duties: Record<string,string> = {}
    if (humans.size) for (const b of profiles()) {
      if (!b.custom || !chosen.has(b.id)) continue
      const role = roles.get(b.id)?.trim()
      if (!role) {
        publicRoles.querySelectorAll('input').forEach(el => {
          if (el.getAttribute('aria-label') === b.name + '的群内职责') el.focus()
        })
        return toast('请填写' + b.name + '的群内职责')
      }
      duties[b.id] = role
    }
    const sharing = !!room?.messages.length && [...humans].some(id => !current.has(id))
    const submit = async () => {
      if (!live() || !save.isConnected) return
      const result = await ai<{id: string}>('room-save', {
        id: room?.id, expected: room?.edited, name: name.value.trim(), members: [...chosen], leader,
        humans: [...humans], roles: duties, shareHistory: sharing,
      }, signal)
      if (live()) chatPage(result.id)
    }
    if (sharing) {
      confirmAction('向新成员开放历史消息？',
        '受邀人加入后可查看全部群消息，也可以将近期讨论交给自己的模型处理。', submit, '确认邀请')
    } else await submit()
  })
  const draw = () => {
    const bots = profiles()
    const missing = [...chosen].filter(id => !bots.some(b => b.id === id))
    for (const id of missing) chosen.delete(id)
    if (missing.length) warning.textContent = '有 Bot 已不可用，请检查成员后再保存。'
    if (!chosen.has(leader)) leader = [...chosen][0] || ''
    count.textContent = '已选 ' + chosen.size + ' / 5 · 按选择顺序发言'
    drawRoles()
    save.disabled = chosen.size < 2
    rows.replaceChildren(...bots.map(bot => {
      const selected = chosen.has(bot.id)
      const toggle = btn(null, [
        face(bot.avatar, 38), flex(div('truncate', bot.name), sub(botNote(bot))),
        span({ class: 'bl-room-tick', 'aria-hidden': 'true' },
          selected ? String([...chosen].indexOf(bot.id) + 1) : null),
      ], () => {
        if (selected) chosen.delete(bot.id)
        else if (chosen.size === 5) return toast('一个群最多 5 位 Bot')
        else chosen.add(bot.id)
        draw()
        rows.querySelectorAll('button')[bots.indexOf(bot)]?.focus({ preventScroll: true })
      }, 'bl-room-choice')
      toggle.setAttribute('aria-pressed', String(selected))
      return toggle
    }))
    const selected = [...chosen].map(id => bots.find(b => b.id === id)).filter((b): b is Bot => !!b)
    lead.replaceChildren(...(selected.length ? [
      field('负责人', chooser(selected.map(b => [b.id, b.name]), leader, v => { leader = v }, '选择负责人')),
      sub('自动选人时，由负责人的模型决定谁发言。也可以指定负责人汇总。'),
    ] : []))
  }
  const add = () => editBot(view, bot => {
    if ('trigger' in bot && bot.trigger === 'manual' && chosen.size < 5) chosen.add(bot.id)
    draw()
  })
  const remove = () => {
    if (!room) return
    confirmAction('删除群聊', '删除「' + room.name + '」及全部群消息？Bot 仍会保留。', async () => {
      if (!live()) return
      await ai('room-delete', {id: room.id, expected: room.edited}, signal)
      if (live()) list()
    }, '删除', true)
  }
  showPeople()
  content.replaceChildren(
    div('bl-room-form', field('群名称', name),
      row(h('strong', '', '邀请工作区成员'), grow(), invited),
      ...(people.length ? [
        sub('勾选后发送邀请，取消勾选可移除成员。加入后能查看全部群消息，调用 Bot 时各自使用自己的模型。'),
        ...(people.length > 6 ? [find] : []), roster,
      ] : [sub('暂无可邀请的成员，可以先与 Bot 讨论，之后在群设置中邀请。')]),
      row(h('strong', '', '选择 Bot'), count, grow(), quiet('定制 Bot', add, 'plus')),
      rows, warning, publicRoles, lead, sub('选择 2 至 5 位 Bot。发言时会提供近期群消息。')),
  )
  bottom.replaceChildren(row(...(room ? [quiet('删除群聊', remove, 'trash')] : []), grow(),
    quiet('取消', cancel), save))
  draw()
  content.scrollTop = 0
  if (!room) name.focus()
}

function messageRow(msg: Message) {
  const time = new Date(msg.at)
  const stamp = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (!msg.bot) {
    if (msg.user === S.team.info.user.id) return div('bl-room-question', msg.text)
    return div('bl-room-person', span('bl-room-initial', [...msg.name][0] || '人'), flex(
      row(h('strong', 'truncate', msg.name), sub(stamp)), div('bl-room-text', msg.text)))
  }
  const copy = ib('duplicate', '复制回答', () => copyText(msg.text), '', 15)
  const move = ib('edit', '带到普通对话草稿', () => chatPage('', false, {prompt: msg.text}), '', 15)
  return div('bl-room-message', face(msg.avatar, 34), flex(
    row(h('strong', 'truncate', msg.name), badge('Bot'), msg.summary ? badge('负责人汇总') : null,
      msg.turn && msg.turn > 1 ? sub('第 ' + msg.turn + ' 轮') : null, sub(stamp), grow(), copy, move),
    richAnswer(msg.text),
  ))
}

function isMessage(value: unknown): value is Message {
  return isRecord(value) && typeof value.name === 'string' && typeof value.text === 'string' &&
    typeof value.at === 'number' && (value.bot === undefined || typeof value.bot === 'string') &&
    (value.avatar === undefined || typeof value.avatar === 'string')
}

function isHistory(value: unknown): value is History {
  return isRecord(value) && Array.isArray(value.messages) && value.messages.every(isMessage) &&
    (value.before === undefined || typeof value.before === 'number')
}

function discussion(view: View, room: Room, draft = '') {
  const { heading, pane, content, bottom, live, signal } = view
  const owner = room.role === 'owner'
  const available = new Map(profiles().map(b => [b.id, b]))
  const bots = room.bots.map(b => ({ ...b, custom: owner ? available.get(b.id)?.custom : undefined }))
  const ready = bots.length === room.members.length
  const initial = room.shared ? 'human' : 'auto'
  const leader = bots.find(b => b.id === room.leader)
  const prompt = h('textarea', {
    rows: 2, maxLength: 12000, 'aria-label': '群聊消息', placeholder: '发消息，或在开头输入 @名字 点名…',
  })
  prompt.value = draft
  let running: AbortController | undefined
  let turns = 1
  let summarize = false
  let typedMention = false
  const status = div({ class: 'bl-room-status', role: 'status' })
  const syncNotice = div({class:'bl-room-status', role:'status'})
  const feed = div({ class: 'bl-room-feed', role: 'log', 'aria-label': '群聊记录' })
  const roster = div('bl-room-roster')
  const controls = h('fieldset', 'bl-room-controls')
  const composer = div('bl-room-composer')
  const listBtn = ib('left', '全部群聊', list)
  const leave = () => confirmAction('退出群聊', '退出「' + room.name + '」后，需要群主重新邀请才能查看记录。已发送的消息会保留。', async () => {
    if (!live()) return
    await ai('room-leave', {id:room.id}, signal)
    if (live()) list()
  }, '退出', true)
  const edit = owner
    ? button('群设置', () => editRoom(view, room, () => discussion(view, room, prompt.value)), 'btn small', 'people')
    : quiet('退出群聊', leave)
  const modelHelp = row(flex(sub('请先为发言的 Bot 选择可用模型。')), quiet('设置模型', () => settings()))
  function availableModel(bot: Bot) {
    const custom = bot.custom
    return !!active('agent', custom?.provider || custom?.model ? custom : undefined)
  }
  heading.replaceChildren(listBtn, span('truncate', room.name))
  const draw = () => {
    feed.replaceChildren()
    if (room.before) feed.append(quiet('加载更早的消息', async () => {
      if (running) return
      const page = await ai<History>('room-get', {id:room.id, before:room.before}, signal)
      if (!live() || !feed.isConnected || running) return
      const y = content.scrollHeight
      room.messages.unshift(...page.messages)
      room.before = page.before
      draw()
      content.scrollTop += content.scrollHeight - y
    }))
    if (!room.messages.length) feed.append(div('bl-room-hero', portraits(bots),
      h('h2', '', '想和大家讨论什么？'),
      sub(room.shared ? '直接发送文字，或点名 Bot 参与讨论。成员调用 Bot 时会将本群近期消息交给自己的模型。'
        : '点头像指定发言人，或选择全员依次发言。每位 Bot 都能看到群内前面的发言。')))
    else feed.append(...room.messages.map(messageRow))
  }
  const jump = () => { content.scrollTop = content.scrollHeight }
  const hint = sub('')
  const target = chooser([
    ...(room.shared ? [['human', '只发消息'] as const] : []),
    ...(ready ? [['auto', '自动选人'], ['all', '全员发言'], ['summary', '负责人汇总']] as const : []),
    ...bots.map(b => [b.id, '@' + b.name] as const),
  ], initial, () => { typedMention = false; refresh() }, '发言人')
  const rounds = chooser([1,2,3,4,5].map(n => [String(n), n + ' 轮']), '1',
    value => { turns = Number(value); refresh() }, '发言轮次')
  const sum = check('追加汇总', false, enabled => { summarize = enabled; refresh() })
  const go = btn('up', '发送', () => { void send() }, 'btn primary')
  const abort = btn('x', '停止', () => running?.abort(), 'btn border')
  abort.hidden = true
  function refresh() {
    const only = target.value === 'summary'
    const plain = target.value === 'human'
    sum.hidden = rounds.hidden = only || plain
    const automatic = target.value === 'auto'
    const named = automatic && /^\s*[@＠]/.test(prompt.value)
    const max = only ? 1 : (automatic || target.value === 'all' ? bots.length : 1) * turns
      + Number(automatic && !named) + Number(summarize)
    const over = !plain && max > 10 && !named
    hint.textContent = plain ? '只发消息，不调用模型 · 群成员可以请 Bot 读取近期讨论' : over ? '每轮最多 10 次模型调用，请减少轮次或点名' :
      named ? '按开头的 @名字 发言 · 按实际调用计费' :
      (automatic ? '包含自动选人 · 最多 ' : '预计 ') + max + ' 次模型调用'
    const need = plain ? [] : bots.filter(b => only ? b === leader
      : automatic || target.value === 'all' || b.id === target.value || (summarize && b === leader))
    const unavailable = need.filter(b => !availableModel(b))
    modelHelp.hidden = !unavailable.length
    go.disabled = !!running || !prompt.value.trim() || over ||
      (named ? unavailable.length === need.length : !!unavailable.length)
    go.hidden = !!running
    abort.hidden = !running || plain
    prompt.readOnly = !!running
    controls.disabled = !!running
    edit.disabled = listBtn.disabled = !!running
    roster.querySelectorAll('button').forEach(b => { b.disabled = !!running })
  }
  function choose(key: string) {
    if (running) return
    typedMention = false
    target.value = key
    refresh()
    prompt.focus()
  }
  for (const b of bots) {
    const item = btn(null, [face(b.avatar, 24), span('truncate', b.name),
      b === leader ? badge('负责人') : null], () => choose(b.id), 'btn small', '点名 ' + b.name)
    item.setAttribute('aria-label', '点名 ' + b.name)
    roster.append(item)
  }
  function receive(page: History, pending?: HTMLElement) {
    if (page.before) {
      room.messages = page.messages
      room.before = page.before
      draw()
      return
    }
    if (!pending && !room.messages.length) feed.replaceChildren()
    room.messages.push(...page.messages)
    const nodes = page.messages.map(messageRow)
    if (pending) pending.replaceWith(...nodes)
    else feed.append(...nodes)
  }
  function resize() {
    prompt.style.height = 'auto'
    prompt.style.height = Math.min(prompt.scrollHeight + 2, 145) + 'px'
  }
  async function send() {
    const text = prompt.value.trim()
    if (!live() || !text || running || go.disabled) return
    const ctrl = running = new AbortController()
    const stop = () => ctrl.abort()
    signal.addEventListener('abort', stop, {once:true})
    const current = () => live() && running === ctrl && cfg.defaults.botRooms === true
    const pending = div('bl-room-pending', div('bl-room-question', text))
    if (!room.messages.length) feed.replaceChildren()
    feed.append(pending)
    const plain = target.value === 'human'
    status.textContent = plain ? '正在发送…' : '正在准备讨论…'
    refresh()
    jump()
    try {
      const result = plain
        ? await ai('room-post', {id:room.id, expected:room.edited, prompt:text}, ctrl.signal)
        : await stream({
          mode:'room', room:room.id, expected:room.edited, prompt:text, target:target.value, turns, summarize,
        }, ctrl.signal, () => {}, (label, event) => {
          if (!current() || ctrl.signal.aborted) return
          status.textContent = label
          const follow = content.scrollHeight - content.scrollTop - content.clientHeight < 110
          if (isMessage(event?.message)) pending.append(messageRow(event.message))
          if (follow) jump()
        })
      if (!current()) return
      const {intervening:prior, edited, calls} = result
      if (result.id !== room.id || typeof edited !== 'number' || !isHistory(result) ||
          (prior !== undefined && !isHistory(prior))) throw Error('群聊回复不完整，请重新打开')
      room.edited = edited
      receive({before:prior?.before, messages:[...(prior?.messages || []), ...result.messages]}, pending)
      prompt.value = ''
      typedMention = false
      if (room.shared) target.value = 'human'
      resize()
      jump()
      status.textContent = plain ? '已发送' : '已保存 · 本次 ' + calls + ' 次模型调用'
      prompt.focus()
    } catch (err) {
      if (!current()) return
      const error = aiFailure(err)
      draw()
      jump()
      status.replaceChildren(span('', ctrl.signal.aborted || error.aborted ? '已停止，草稿已保留' : error.message),
        quiet('重新加载', async () => {
          const fresh = await ai<Room>('room-get', {id:room.id}, signal)
          if (live() && !running) discussion(view, fresh, prompt.value)
        }))
    } finally {
      signal.removeEventListener('abort', stop)
      running = undefined
      if (live()) refresh()
    }
  }
  prompt.oninput = () => {
    const text = prompt.value.trimStart().toLowerCase()
    const names = [...bots.map(bot => bot.name.toLowerCase()), '所有人','全体','全员','大家','everyone','all','全体成员']
    const mention = /^[@＠]/.test(text) && names.some(name => text.startsWith(name, 1) &&
      /^($|[\s,，。:：、!！?？@＠])/.test(text.slice(1 + name.length)))
    if (ready && mention) {
      typedMention = true
      target.value = 'auto'
    } else if (typedMention) {
      typedMention = false
      target.value = initial
    }
    resize()
    refresh()
  }
  prompt.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isComposingInput(prompt)) {
      e.preventDefault()
      void send()
    }
  }
  draw()
  const bar = div('bl-room-bar', roster, edit)
  const members = div('bl-room-humans')
  if (room.shared) {
    const people = room.people.filter(p => !p.pending)
    const pending = room.people.length - people.length
    const header = h('summary', '', icon('people', 15), people.length + ' 人 · ' + room.host + ' 是群主',
      pending ? badge(pending + ' 人待加入') : null)
    members.append(h('details', '', header, ...room.people.map(p =>
      row(span('truncate', p.name), p.pending ? badge('待加入') :
        p.id === room.owner ? badge('群主') : null, p.id === S.team.info.user.id ? badge('我') : null)),
      ...bots.filter(b => !cfg.roomBots?.[b.id]).map(b => sub(b.name + ' · ' + b.description))),
      ib('link', '复制群聊链接', () => copyText(location.href), '', 16))
  }
  content.replaceChildren(bar, members, feed)
  controls.append(target, rounds, sum)
  composer.append(prompt, div('bl-room-actions', controls, go, abort))
  if (!ready && !room.shared) {
    bottom.replaceChildren(sub('有 Bot 已移除或停用，请在群设置中更新成员。'), button('返回群聊', list))
  } else {
    bottom.replaceChildren(syncNotice, status, modelHelp, composer, hint)
    if (!ready) bottom.prepend(sub('有 Bot 已停用，群主更新设置前只能发文字。'))
    pane.addEventListener('bl:models', function modelsChanged() {
      if (!composer.isConnected) pane.removeEventListener('bl:models', modelsChanged)
      else refresh()
    }, {signal})
    refresh()
    resize()
  }
  watch(view, async refreshSignal => {
    const since = room.edited
    const change = await ai<Change>('room-get', {id:room.id, since}, refreshSignal).catch(error => {
      if (!refreshSignal.aborted && live()) syncNotice.textContent = '暂时未能同步消息，正在自动重试…'
      throw error
    })
    syncNotice.textContent = ''
    if (refreshSignal.aborted || !live() || running || room.edited !== since || 'unchanged' in change) return
    if ('delta' in change) {
      const follow = content.scrollHeight - content.scrollTop - content.clientHeight < 110
      receive(change)
      room.edited = change.edited
      if (follow) jump()
      else status.replaceChildren(quiet('查看新消息', () => { jump(); status.replaceChildren() }, 'down'))
    } else {
      const focused = document.activeElement === prompt
      const [start, end] = [prompt.selectionStart, prompt.selectionEnd]
      discussion(view, change, prompt.value)
      const next = bottom.querySelector('textarea')
      if (prompt.value) toast('群成员或设置有变化，草稿已保留，请核对后再发送')
      if (focused && next) {
        next.focus({preventScroll:true})
        next.setSelectionRange(start, end)
      }
    }
  }, room.shared ? 2000 : 6000)
  jump()
  pane.removeAttribute('aria-busy')
}

export async function openRooms(view: View, id: string) {
  const { content, bottom, pane, live, signal } = view
  const disabled = () => {
    view.heading.textContent = 'AI 群聊'
    content.replaceChildren(div('bl-room-hero', icon('people', 36), h('h2', '', 'AI 群聊未开启'),
      sub('开启后可以处理群聊邀请，与工作区成员和 Bot 一起讨论。'),
      button('前往设置', () => settings('AI 群聊'), 'btn border', 'settings')))
    bottom.replaceChildren()
  }
  pane.addEventListener('bl:models', () => {
    if (live() && !cfg.defaults.botRooms) {
      disabled()
      chatPage()
    }
  }, {signal})
  if (!cfg.defaults.botRooms || !cfg.roomBots) return disabled()
  if (id === 'rooms') return welcome(view)
  const invite = cfg.rooms?.find(r => r.id === id && r.role === 'invited')
  if (invite) {
    content.replaceChildren(invitation(view, invite), quiet('全部群聊', list))
    return
  }
  const room = await ai<Room>('room-get', {id}, signal)
  if (live()) discussion(view, room)
}
