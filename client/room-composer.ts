/** A message's text and quote determine who was invited. No sticky recipients. */
import { S } from '../public/state.js'
import { btn, div, grow, h, ib, isComposingInput, span, toast } from '../public/ui.js'
import { face } from './agent-ui'
import { active, cfg, settings } from './ai-config'
import { mentions, queryAt, roomMembers, type Member } from './room-mentions'
import type { Bot, Intent, Message, RoomSession } from './room-session'
import { avatar, quiet, row, sub } from './widgets'
import type { Person } from './net'

export function personFor(id: string, name: string): Person {
  if (id === S.team.info.user.id) return S.team.info.user
  return S.team.info.people?.find((p: Person) => p.id === id) || { id, name, kind: 'member' }
}

export function roomComposer(session: RoomSession, signal: AbortSignal, follow: () => void) {
  const { room } = session
  const members = roomMembers(room)
  const roster = members.filter(m => m.bot || m.id !== S.team.info.user.id)
  const prompt = h('textarea', {
    rows: 1,
    maxLength: 12000,
    'aria-label': '群聊消息',
    placeholder: '发消息，输入 @ 选择成员',
    autocomplete: 'off',
  })
  prompt.setAttribute('enterkeyhint', 'send')
  prompt.value = session.draft
  const panel = div('bl-room-composer')
  const quote = div('bl-room-citation')
  const menu = div({ class: 'bl-room-mentions', role: 'listbox', 'aria-label': '点名成员' })
  menu.id = 'bl-room-suggestions'
  prompt.setAttribute('aria-controls', menu.id)
  prompt.setAttribute('aria-autocomplete', 'list')
  const cost = sub('')
  const modelHelp = row(
    sub('需要配置模型'),
    quiet('只发文字', () => send(true)),
    quiet('设置模型', () => settings()),
  )
  modelHelp.classList.add('bl-room-model-help')
  const go = btn(null, '发送', () => send(), 'btn primary bl-room-send')

  let choices: Member[] = []
  let choice = 0
  let range = { from: 0, to: 0 }

  function hideMenu() {
    menu.hidden = true
    prompt.removeAttribute('aria-activedescendant')
    prompt.setAttribute('aria-expanded', 'false')
    choices = []
  }
  function highlight(index: number) {
    if (!choices.length) return
    choice = (index + choices.length) % choices.length
    const items = menu.querySelectorAll('button')
    items.forEach((item, i) => item.setAttribute('aria-selected', String(i === choice)))
    prompt.setAttribute('aria-activedescendant', items[choice].id)
    items[choice].scrollIntoView({ block: 'nearest' })
  }
  function suggestions(members: Member[], from: number, to: number) {
    if (!members.length) return hideMenu()
    range = { from, to }
    choices = members
    menu.replaceChildren(
      ...members.map((m, i) => {
        const item = btn(
          null,
          [
            m.bot ? face(m.avatar, 28) : avatar(personFor(m.id, m.name)),
            span('truncate', m.name),
            grow(),
            sub(m.bot ? 'Bot' : '成员'),
          ],
          () => mentionAt(m, from, to),
          'bl-room-option',
        )
        item.id = 'bl-room-option-' + i
        item.tabIndex = -1
        item.setAttribute('role', 'option')
        item.onmousedown = e => e.preventDefault()
        return item
      }),
    )
    menu.hidden = false
    prompt.setAttribute('aria-expanded', 'true')
    highlight(0)
  }
  function suggest() {
    if (signal.aborted || prompt.selectionStart !== prompt.selectionEnd) return hideMenu()
    const q = queryAt(prompt.value, prompt.selectionStart, roster)
    if (q) suggestions(q.choices, q.from, q.to)
    else hideMenu()
  }

  function insert(text: string, from: number, to: number) {
    if (prompt.value.length + text.length - (to - from) > prompt.maxLength) return toast('消息过长')
    prompt.setRangeText(text, from, to, 'end')
    prompt.focus({ preventScroll: true })
    input()
  }
  function mentionAt(member: Member, from: number, to: number) {
    const pad = from && /[a-zA-Z0-9_]$/.test(prompt.value.slice(0, from)) ? ' ' : ''
    // Move past an existing space when replacing a selection. Otherwise
    // the next keystroke would become part of the recipient's name.
    insert(pad + '@' + member.tag + ' ', from, to + (prompt.value[to] === ' ' ? 1 : 0))
    hideMenu()
  }
  function mentionPerson(name: string, bot?: string) {
    const person = roster.find(m => m.name === name && (bot ? m.id === bot : !m.bot))
    if (!person) return
    const q = queryAt(prompt.value, prompt.selectionStart, roster)
    mentionAt(person, q?.from ?? prompt.selectionStart, q?.to ?? prompt.selectionEnd)
  }
  const mention = ib(
    'at',
    '点名成员',
    () => {
      if (!menu.hidden) return hideMenu()
      prompt.focus()
      const q = queryAt(prompt.value, prompt.selectionStart, roster)
      suggestions(roster, q?.from ?? prompt.selectionStart, q?.to ?? prompt.selectionEnd)
    },
    '',
    20,
  )
  mention.hidden = !roster.length
  const emoji = ib(
    'smile',
    '表情',
    (_e, b) => {
      hideMenu()
      const from = prompt.selectionStart,
        to = prompt.selectionEnd
      S.emojiPicker(b, value => {
        if (!signal.aborted) insert(value, from, to)
      })
    },
    '',
    20,
  )

  function displayQuote() {
    const q = session.quote
    quote.hidden = !q
    if (!q) return quote.replaceChildren()
    quote.replaceChildren(
      h('strong', 'truncate', q.name),
      span('truncate', q.text),
      ib(
        'x',
        '取消引用',
        () => {
          session.quote = undefined
          displayQuote()
          refresh()
          prompt.focus()
        },
        '',
        14,
      ),
    )
  }
  function reply(msg: Message) {
    hideMenu()
    session.quote = { key: msg.key, name: msg.name, text: msg.text.slice(0, 500), bot: msg.bot }
    displayQuote()
    refresh()
    prompt.focus()
  }

  function available(bot: Bot) {
    const preset = room.owner === S.team.info.user.id && cfg.agents.find(a => a.id === bot.id && a.owner)
    return !!active('agent', preset && (preset.provider || preset.model) ? preset : undefined)
  }
  function destination(): Intent['target'] {
    const tags = mentions(prompt.value, members)
    const ids = [...new Set(tags.filter(t => t.member.bot).map(t => t.member.id))]
    if (ids.length) return ids.length === 1 ? ids[0] : ids
    if (tags.length) return 'human'
    if (session.quote) return room.bots.find(b => b.id === session.quote?.bot)?.id || 'human'
    if (session.plainDraft || (room.shared && !cfg.defaults.sharedRoomReplies)) return 'human'
    return room.bots.some(available) ? 'natural' : 'human'
  }
  function refresh() {
    const target = destination()
    const direct = Array.isArray(target) ? target : [target]
    const missing = room.bots.some(b => direct.includes(b.id) && !available(b))
    modelHelp.hidden = !missing
    const count = target === 'natural' ? room.bots.filter(available).length : direct.length
    const ready = !!prompt.value.trim()
    cost.hidden = !ready || missing || target === 'human'
    cost.textContent = cost.hidden ? '' : count + ' 次模型调用'
    go.disabled = !ready || missing
    go.title = cost.textContent || '发送消息'
  }
  function resize() {
    prompt.style.height = 'auto'
    prompt.style.height = Math.min(prompt.scrollHeight + 2, 148) + 'px'
  }
  function input() {
    session.draft = prompt.value
    if (!session.draft) session.plainDraft = false
    suggest()
    resize()
    refresh()
  }
  function send(plain = false) {
    const text = prompt.value.trim()
    if (!session.live() || !text || (go.disabled && !plain) || signal.aborted || isComposingInput(prompt)) return
    const intent = { text, quote: session.quote, target: plain ? 'human' : destination() }
    session.draft = prompt.value = ''
    session.plainDraft = false
    session.quote = undefined
    hideMenu()
    displayQuote()
    resize()
    refresh()
    session.send(intent)
    follow()
    prompt.focus({ preventScroll: true })
  }

  // Show candidates as soon as IME text contains an @. Never take over
  // Enter/arrow keys until the input method has finished composing.
  prompt.oninput = input
  prompt.addEventListener('compositionend', () =>
    queueMicrotask(() => {
      if (!signal.aborted) input()
    }),
  )
  prompt.addEventListener('click', suggest)
  prompt.onkeyup = e => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) suggest()
  }
  prompt.onkeydown = e => {
    if (e.isComposing || isComposingInput(prompt) || e.keyCode === 229) return
    if (choices.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key) && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Enter' || e.key === 'Tab') mentionAt(choices[choice], range.from, range.to)
      else highlight(choice + (e.key === 'ArrowDown' ? 1 : -1))
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (!e.repeat) send()
    }
  }
  window.addEventListener(
    'keydown',
    e => {
      if (
        e.key !== 'Escape' ||
        menu.hidden ||
        e.isComposing ||
        isComposingInput(e.target) ||
        document.querySelector('#dialog > *, #pop > *, .pick-layer:not(.pick-leaving)')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      hideMenu()
      prompt.focus({ preventScroll: true })
    },
    { capture: true, signal },
  )
  document.addEventListener(
    'pointerdown',
    e => {
      const n = e.target
      if (n instanceof Node && !menu.contains(n) && !mention.contains(n)) hideMenu()
    },
    { signal },
  )
  panel.append(quote, prompt, div('bl-room-tools', emoji, mention, grow(), cost, go), menu)
  hideMenu()
  displayQuote()
  refresh()
  return {
    panel,
    modelHelp,
    reply,
    resize,
    refresh,
    prompt,
    mentionPerson,
    members,
    restore(text: string) {
      const value = (prompt.value ? '\n' : '') + text
      if (prompt.value.length + value.length > prompt.maxLength) {
        toast('请先处理输入框里的草稿')
        return false
      }
      insert(value, prompt.value.length, prompt.value.length)
      return true
    },
  }
}
