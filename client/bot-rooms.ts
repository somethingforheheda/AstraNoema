/** Optional workspace rooms. Ordinary chats never attach to this transcript. */
import { S } from '../public/state.js'
import {
  btn, confirmAction, div, field, grow, h, icon, input, span, toast,
} from '../public/ui.js'
import { face } from './agent-ui'
import { cfg, settings } from './ai-config'
import { botIdentities as profiles, type BotIdentity as Bot, type RoomSummary } from './ai-settings-state'
import { botProfile, botSummaries } from './bot-profile'
import { skillMarket } from './skill-market'
import './bot-library.css'
import { discussion } from './room-timeline'
import { chatPage } from './chat'
import type { Persona } from './chat-input'
import { ai, Issue, type Person } from './net'
import { agentEditor } from './tasks'
import { inboxLine, type Preview, type Room } from './room-session'
import { action, badge, button, check, flex, quiet, row, stack, sub } from './widgets'

export type View = {
  pane: HTMLElement
  heading: HTMLElement
  content: HTMLElement
  bottom: HTMLElement
  live(): boolean
  signal: AbortSignal
  stop?: () => void
}
const list = () => chatPage('rooms')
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
export function watch(view: View, run: (signal: AbortSignal) => Promise<void>, delay: number, immediate=false, revoked?: () => void) {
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
    let next = delay
    try {
      await run(signal)
    } catch (error) {
      next = Math.max(delay, 1800)
      if (!signal.aborted && view.live() && error instanceof Issue && [403,404].includes(error.status)) {
        stop()
        revoked?.()
        toast('群聊已关闭或你已不在群中')
        list()
      }
    } finally {
      reading = false
      if (!signal.aborted && view.live()) timer = window.setTimeout(tick, next)
    }
  }
  view.signal.addEventListener('abort', stop, {once:true})
  document.addEventListener('visibilitychange', tick, {signal})
  window.addEventListener('online', tick, {signal})
  window.addEventListener('focus', tick, {signal})
  timer = window.setTimeout(tick, immediate ? 0 : delay)
  return signal
}

function invitation(view: View, room: RoomSummary) {
  async function reply(join: boolean) {
    await ai(join ? 'room-join' : 'room-leave', {id:room.id}, view.signal)
    if (view.live()) chatPage(join ? room.id : 'rooms')
  }
  return div('bl-room-invite',
    row(icon('people'), flex(h('strong', '', room.name), sub(room.host + ' 邀请你加入'))),
    sub('加入后可查看本群历史。群消息、允许共享的 Bot 记忆和技能可能会发给成员选择的模型。只发文字不消耗额度。'),
    row(quiet('拒绝', () => reply(false)), action('加入群聊', () => reply(true))))
}

function welcome(view: View) {
  view.heading.textContent = 'AI 群聊'
  view.bottom.replaceChildren()
  const bots = profiles()
  const groups = div('bl-room-groups')
  type Inbox = {rooms:RoomSummary[]; previews:Record<string,Preview>}
  const previews = new Map<string,Preview>()
  const title = h('h2', '', '我的群聊')
  const newGroup = () => editRoom(view)
  const header = row(title,grow(),action('新建群聊',newGroup,'plus'))
  let shown = ''
  function render(items: RoomSummary[]) {
    const invites = items.filter(r => r.role === 'invited')
    const chats = items.filter(r => r.role !== 'invited').map(room=>{
      const preview = previews.get(room.id)
      const line = inboxLine(room,preview)
      const date = new Date(preview?.stamp || room.edited)
      const when = date.toDateString()===new Date().toDateString()
        ? date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})
        : date.toLocaleDateString([], {month:'short',day:'numeric'})
      return {room,when,...line}
    })
    const state = JSON.stringify([invites,chats])
    if (state===shown) return
    shown = state
    title.textContent = chats.length ? '我的群聊' : '一起讨论一个问题'
    const entries = chats.map(({room,when,prefix,text,unread})=>{
      const button = btn(null,[
        div('bl-room-group-icon',icon('people',22),unread ? span('bl-room-unread') : null),
        div('bl-room-snippet',row(h('strong','truncate',room.name),grow(),sub(when)),
          div('truncate',prefix ? span('bl-room-label','['+prefix+'] ') : null,text)),
      ],()=>chatPage(room.id),'bl-room-link')
      button.setAttribute('aria-label',room.name+(unread?'，有新消息':''))
      return button
    })
    groups.replaceChildren(...invites.map(r=>invitation(view,r)),...entries)
  }
  render(cfg.rooms || [])
  let known:Record<string,number> = {}
  watch(view,async signal=>{
    const inbox = await ai<Inbox>('room-list',{preview:true,known},signal)
    if (signal.aborted || !view.live()) return
    const names = (groups:RoomSummary[])=>JSON.stringify(groups.map(({id,name,role})=>[id,name,role]))
    const changed = names(cfg.rooms||[])!==names(inbox.rooms)
    cfg.rooms = inbox.rooms
    if (changed) S.team.refreshSidebar?.('rooms')
    known = Object.fromEntries(inbox.rooms.filter(r=>r.role!=='invited').slice(0,40).map(r=>[r.id,r.edited]))
    for (const key of previews.keys()) if (!(key in known)) previews.delete(key)
    for (const [key,value] of Object.entries(inbox.previews || {})) previews.set(key,value)
    render(inbox.rooms)
  },3000,true)
  const hero = div('bl-room-hero',header,
    sub('和不同角色的 Bot 讨论，也可以邀请工作区成员一起发言。'))
  const add = () => editBot(view, () => welcome(view))
  const cards = div('bl-bot-cards')
  const summary = new Map<string, HTMLElement>()
  for (const bot of bots) {
    const info = sub(bot.custom?'自定义 Bot':'内置 Bot')
    summary.set(bot.id,info)
    const open = () => chatPage('profile-'+bot.id)
    const profile=btn(null,[face(bot.avatar,40),flex(h('strong','truncate',bot.name),info)],open,'bl-bot-link')
    profile.setAttribute('aria-label','管理 Bot '+bot.name)
    const memory=quiet('记忆与技能',open,'book')
    memory.setAttribute('aria-label',bot.name+'的记忆与技能')
    cards.append(div('bl-bot-card',profile,div('bl-market-caption',botNote(bot)),
      row(memory,grow(),bot.custom?quiet('编辑',()=>editBot(view,()=>welcome(view),bot.custom),'pen'):null)))
  }
  const market = button('技能市场',()=>chatPage('skills'),'btn small','grid')
  market.setAttribute('aria-label','进入技能市场')
  view.content.replaceChildren(hero, groups,
    div('bl-bot-section-title',h('strong', '', '我的 Bot'), grow(),market,button('定制 Bot', add, 'btn small border', 'plus')),
    cards, quiet('管理代理与任务', () => settings('代理与任务'), 'settings'))
  void botSummaries(view).then(data=>{
    if(!view.live()||!cards.isConnected)return
    for(const [id,node] of summary){
      const state=data[id]
      node.textContent=(state?.enabled===false?'记忆已关闭':(state?.count??0)+' 条记忆')+' · '+(state?.skills.length??0)+' 个技能'
    }
  }).catch(()=>{ /* The room list remains usable while counts are unavailable. */ })
  S.team.refreshSidebar?.('rooms')
  view.content.scrollTop = 0
}

export function editRoom(view: View, room?: Room, cancel: () => void = () => welcome(view)) {
  const { heading, content, bottom, live, signal } = view
  view.stop?.()
  heading.textContent = room ? '群设置' : '新建群聊'
  const name = input(room?.name || '', '例如，产品评审组', null, { maxLength: 60, 'aria-label': '群名称' })
  const chosen = new Set(room?.members ?? ['bot-analyst', 'bot-reviewer'])
  const rows = stack()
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
        input(roles.get(bot.id) || '', '例如，只在有人讨论预算时核对金额', text => roles.set(bot.id, text),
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
        id: room?.id, expected: room?.edited, name: name.value.trim(), members: [...chosen],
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
    count.textContent = '已选 ' + chosen.size + ' / 5'
    drawRoles()
    save.disabled = chosen.size < 2
    rows.replaceChildren(...bots.map(bot => {
      const selected = chosen.has(bot.id)
      const toggle = btn(null, [
        face(bot.avatar, 38), flex(div('truncate', bot.name), sub(botNote(bot))),
        span({ class: 'bl-room-tick', 'aria-hidden': 'true' },
          selected ? icon('check', 13) : null),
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
      rows, warning, publicRoles, sub('选择 2 至 5 位 Bot。在「我的 Bot」可为它们分别配置记忆和技能。')),
  )
  bottom.replaceChildren(row(...(room ? [quiet('删除群聊', remove, 'trash')] : []), grow(),
    quiet('取消', cancel), save))
  draw()
  content.scrollTop = 0
  if (!room) name.focus()
}

export async function openRooms(view: View, id: string) {
  const { content, bottom, pane, live, signal } = view
  if (id === 'skills') return skillMarket(view)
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
  if (id === 'rooms-new') return editRoom(view, undefined, list)
  if (id.startsWith('profile-')) return botProfile(view,id.slice(8))
  const invite = cfg.rooms?.find(r => r.id === id && r.role === 'invited')
  if (invite) {
    content.replaceChildren(invitation(view, invite), quiet('全部群聊', list))
    return
  }
  const room = await ai<Room>('room-get', {id, live:true}, signal)
  if (live()) discussion(view, room)
}
