/** Compact group composer: live mentions, per-message options and inline quotes. */
import { S } from '../public/state.js'
import { btn, div, grow, h, ib, isComposingInput, span, toast } from '../public/ui.js'
import { face } from './agent-ui'
import { active, cfg, settings } from './ai-config'
import type { Persona } from './chat-input'
import type { Bot, Message, RoomSession } from './room-session'
import { avatar, check, chooser, quiet, row, sub } from './widgets'
import type { Person } from './net'

type Mention = { id: string; name: string; portrait(): HTMLElement }
const everyone = ['所有人', '全体', '全员', '大家', 'everyone', 'all', '全体成员']

export function personFor(id: string, name: string): Person {
  if (id === S.team.info.user.id) return S.team.info.user
  return S.team.info.people?.find((p: Person) => p.id === id) || { id, name, kind: 'member' }
}

export function roomComposer(session: RoomSession, signal: AbortSignal, follow: () => void) {
  const { room } = session
  const optionsDraft = session.options
  const mine = room.owner === S.team.info.user.id
  const bots = room.bots
  function available(bot: Bot) {
    const preset = profile(bot)
    return !!active('agent', preset?.provider || preset?.model ? preset : undefined)
  }
  const defaultTarget = () => (room.shared || !bots.length || !bots.every(available) ? 'human' : 'auto')
  const initial = defaultTarget()
  const prompt = h('textarea', {
    rows: 1,
    maxLength: 12000,
    'aria-label': '群聊消息',
    placeholder: '发消息，输入 @ 选择成员',
    autocomplete: 'off',
  })
  prompt.setAttribute('enterkeyhint', 'send')
  prompt.value = session.draft
  const quote = div('bl-room-citation')
  const options = div('bl-room-options')
  const menu = div({ class: 'bl-room-mentions', role: 'listbox', 'aria-label': '点名成员' })
  menu.id = 'bl-room-suggestions'
  prompt.setAttribute('aria-controls', menu.id)
  prompt.setAttribute('aria-autocomplete', 'list')
  const panel = div('bl-room-composer')
  const note = sub('')
  const modelHelp = row(
    sub('需要配置模型'),
    quiet('只发文字', () => {
      choose('human')
      manual = true
      refresh()
    }),
    quiet('设置模型', () => settings()),
  )
  modelHelp.classList.add('bl-room-model-help')
  const go = btn(null, '发送', () => send(), 'btn primary bl-room-send')
  const all: Mention = { id: 'all', name: '全员', portrait: () => span('bl-room-everyone', '@') }
  const identities: Mention[] = [
    ...bots.map(b => ({ id: b.id, name: b.name, portrait: () => face(b.avatar, 28) })),
    ...(bots.length ? [all] : []),
    ...room.people
      .filter(p => !p.pending && p.id !== S.team.info.user.id)
      .map(p => ({ id: 'human', name: p.name, portrait: () => avatar(personFor(p.id, p.name)) })),
  ]
  const names = [...identities, ...everyone.filter(name => name !== '全员').map(name => ({ ...all, name }))].sort(
    (a, b) => b.name.length - a.name.length,
  )
  let choice = 0
  let choices: Mention[] = []
  let range = { from: 0, to: 0 }
  let typed = optionsDraft?.typed || false
  let quoted = optionsDraft?.quoted || false
  let summarize = optionsDraft?.summarize || false
  let manual = optionsDraft?.manual || false
  const target = chooser(
    [
      ['human', '只发消息'],
      ...(bots.length
        ? ([
            ['auto', '自动选人'],
            ['all', '全员发言'],
            ['summary', '负责人汇总'],
          ] as const)
        : []),
      ...bots.map(b => [b.id, '@' + b.name] as const),
    ],
    optionsDraft?.target || initial,
    () => {
      typed = quoted = false
      manual = true
      refresh()
      prompt.focus()
    },
    '发言人',
  )
  const rounds = chooser(
    [1, 2, 3, 4, 5].map(i => [String(i), i + ' 轮']),
    optionsDraft?.turns || '1',
    () => refresh(),
    '发言轮次',
  )
  const sum = check('追加汇总', summarize, yes => {
    summarize = yes
    refresh()
  })
  const toggle = ib(
    'settings',
    '发言设置',
    () => {
      hideMenu()
      options.hidden = !options.hidden
      toggle.setAttribute('aria-expanded', String(!options.hidden))
    },
    '',
    17,
  )
  const mention = ib(
    'at',
    '点名成员',
    () => {
      if (!menu.hidden) {
        hideMenu()
        return
      }
      closeOptions()
      prompt.focus()
      const n = prompt.selectionStart
      range = { from: n, to: prompt.selectionEnd }
      suggestions('')
    },
    '',
    20,
  )
  const emoji = ib(
    'smile',
    '表情',
    (_e, button) => {
      hideMenu()
      closeOptions()
      const from = prompt.selectionStart,
        to = prompt.selectionEnd
      S.emojiPicker(button, value => {
        if (!signal.aborted) insert(value, from, to)
      })
    },
    '',
    20,
  )
  function closeOptions() {
    options.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
  }
  function hideMenu() {
    menu.hidden = true
    prompt.removeAttribute('aria-activedescendant')
    prompt.setAttribute('aria-expanded', 'false')
    choices = []
  }
  function select(index: number) {
    if (!choices.length) return
    choice = (index + choices.length) % choices.length
    const items = menu.querySelectorAll('button')
    items.forEach((item, i) => item.setAttribute('aria-selected', String(i === choice)))
    prompt.setAttribute('aria-activedescendant', items[choice].id)
    items[choice].scrollIntoView({ block: 'nearest' })
  }
  function suggestions(term: string) {
    choices = identities.filter(b => b.name.toLowerCase().includes(term.toLowerCase()))
    if (!choices.length) {
      hideMenu()
      return
    }
    menu.replaceChildren(
      ...choices.map((b, i) => {
        const item = btn(
          null,
          [
            b.portrait(),
            span('truncate', b.name),
            grow(),
            sub(b.id === 'all' ? '全部 Bot' : b.id === 'human' ? '成员' : b.id === room.leader ? '负责人' : 'Bot'),
          ],
          () => mentionAt(b),
          'bl-room-option',
        )
        item.id = 'bl-room-option-' + i
        item.setAttribute('role', 'option')
        item.onmousedown = e => e.preventDefault()
        return item
      }),
    )
    menu.hidden = false
    prompt.setAttribute('aria-expanded', 'true')
    select(0)
  }
  function insert(text: string, from: number, to: number) {
    if (prompt.value.length + text.length - (to - from) > prompt.maxLength) return toast('消息过长')
    prompt.setRangeText(text, from, to, 'end')
    input()
    prompt.focus()
  }
  function mentionAt(b: Mention) {
    manual = false
    hideMenu()
    const { from, to } = range
    const padding = from && !/\s$/.test(prompt.value.slice(0, from)) ? ' ' : ''
    insert(padding + '@' + b.name + ' ', from, to)
    if (!addressed().has(b.id) || b.id === 'human') choose(b.id)
  }
  function choose(id: string) {
    if (id !== 'human' && id !== 'all' && !bots.some(b => b.id === id)) return
    manual = typed = quoted = false
    target.value = id
    hideMenu()
    refresh()
    prompt.focus()
  }
  function displayQuote() {
    const q = session.quote
    quote.hidden = !q
    if (!q) {
      quote.replaceChildren()
      return
    }
    quote.replaceChildren(
      h('strong', 'truncate', q.name),
      span('truncate', q.text),
      ib(
        'x',
        '取消引用',
        () => {
          session.quote = undefined
          if (quoted) {
            target.value = defaultTarget()
            quoted = false
          }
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
    session.quote = { key: msg.key, name: msg.name, text: msg.text.slice(0, 500), bot: msg.bot }
    if (msg.bot && bots.some(b => b.id === msg.bot)) choose(msg.bot)
    else choose(defaultTarget())
    quoted = true
    refresh()
    displayQuote()
    prompt.focus()
  }
  function profile(bot: Bot): Persona | undefined {
    if (!mine) return
    return cfg.agents.find(a => a.id === bot.id && a.owner)
  }
  function addressed() {
    let rest = prompt.value.trimStart().toLowerCase()
    const matches = new Set<string>()
    while (/^[@＠]/.test(rest)) {
      const match = names.find(
        b =>
          rest.startsWith(b.name.toLowerCase(), 1) &&
          /^($|[\s,，。:：、!！?？@＠])/.test(rest.slice(1 + b.name.length)),
      )
      if (!match) break
      matches.add(match.id)
      rest = rest.slice(match.name.length + 1).replace(/^[ ,，、\t\n]+/, '')
    }
    return matches
  }
  function refresh() {
    session.options = { target: target.value, turns: rounds.value, summarize, typed, quoted, manual }
    const plain = target.value === 'human',
      summary = target.value === 'summary'
    const tagged = target.value === 'auto' ? addressed() : new Set<string>()
    const auto = target.value === 'auto' && !tagged.size
    const allBots = target.value === 'all' || tagged.has('all') || auto
    const required = bots.filter(b => allBots || tagged.has(b.id) || target.value === b.id)
    const max = plain ? 0 : summary ? 1 : required.length * Number(rounds.value) + Number(auto) + Number(summarize)
    if ((summary || summarize) && !required.some(b => b.id === room.leader)) {
      const leader = bots.find(b => b.id === room.leader)
      if (leader) required.push(leader)
    }
    const missing = !plain && required.some(b => !available(b))
    modelHelp.hidden = !missing
    toggle.hidden = plain || summary
    if (toggle.hidden) closeOptions()
    const extras = !toggle.hidden && (rounds.value !== '1' || summarize)
    toggle.classList.toggle('is-on', extras)
    const lines = []
    if (extras && rounds.value !== '1') lines.push(rounds.value + ' 轮')
    if (extras && summarize) lines.push('汇总')
    if (max > 10) lines.push('超过 10 次上限')
    else if (!plain && (prompt.value.trim() || extras || target.value !== defaultTarget()))
      lines.push((auto ? '最多 ' : '') + max + ' 次调用')
    note.textContent = lines.join(' · ')
    note.hidden = !lines.length
    note.classList.toggle('is-error', max > 10)
    go.disabled = !prompt.value.trim() || max > 10 || missing
    go.title = plain ? '发送普通消息' : note.textContent
    target.classList.toggle('is-on', target.value !== defaultTarget() || tagged.size > 0)
    mention.hidden = !identities.length
  }
  function resize() {
    prompt.style.height = 'auto'
    prompt.style.height = Math.min(prompt.scrollHeight + 2, 148) + 'px'
  }
  function input() {
    session.draft = prompt.value
    const tags = addressed()
    if (!manual && tags.size) {
      typed = true
      target.value = tags.has('human')
        ? 'human'
        : tags.has('all')
          ? 'all'
          : tags.size === 1
            ? [...tags][0]
            : 'auto'
    } else if (typed) {
      typed = false
      target.value = defaultTarget()
    }
    const prefix = prompt.value.slice(0, prompt.selectionStart)
    const m = prefix.match(/(?:^|\s)([@＠]([^@＠\s]{0,60}))$/)
    if (m && !isComposingInput(prompt)) {
      closeOptions()
      range = { from: prefix.length - m[1].length, to: prefix.length }
      suggestions(m[2])
    } else hideMenu()
    resize()
    refresh()
  }
  function send() {
    const text = prompt.value.trim()
    if (!session.live() || !text || go.disabled || signal.aborted || isComposingInput(prompt)) return
    const intent = { text, quote: session.quote, target: target.value, turns: Number(rounds.value), summarize }
    // Consume the current draft synchronously. No asynchronous delivery path
    // can clear, lock, focus or replace the next draft.
    session.draft = prompt.value = ''
    session.quote = undefined
    manual = typed = quoted = summarize = false
    rounds.value = '1'
    target.value = defaultTarget()
    sum.querySelector('input')!.checked = false
    closeOptions()
    hideMenu()
    displayQuote()
    resize()
    refresh()
    session.send(intent)
    follow()
    prompt.focus({ preventScroll: true })
  }
  prompt.oninput = input
  prompt.addEventListener('compositionend', input)
  prompt.onkeydown = e => {
    if (e.isComposing || isComposingInput(prompt) || e.keyCode === 229) return
    if (choices.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key) && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Enter' || e.key === 'Tab') mentionAt(choices[choice])
      else select(choice + (e.key === 'ArrowDown' ? 1 : -1))
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (!e.repeat) send()
    }
  }
  // The global AI shortcut closes the page from document capture. A local
  // menu consumes Escape first, including when focus moved into its controls.
  window.addEventListener(
    'keydown',
    e => {
      if (
        e.key !== 'Escape' ||
        (options.hidden && menu.hidden) ||
        e.isComposing ||
        isComposingInput(e.target) ||
        document.querySelector('#dialog > *, #pop > *, .pick-layer:not(.pick-leaving)')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      hideMenu()
      closeOptions()
      prompt.focus({ preventScroll: true })
    },
    { capture: true, signal },
  )
  document.addEventListener(
    'pointerdown',
    e => {
      const node = e.target
      if (!(node instanceof Node)) return
      if (!menu.contains(node) && !mention.contains(node)) hideMenu()
      if (!options.contains(node) && !toggle.contains(node) && !document.getElementById('pop')?.contains(node))
        closeOptions()
    },
    { signal },
  )
  const toolbar = div('bl-room-tools', emoji, mention, target, toggle, note, grow(), go)
  options.append(row(span('', '发言轮次'), grow(), rounds), sum, sub('这些选项只对下一条消息生效'))
  panel.append(quote, prompt, toolbar, options, menu)
  closeOptions()
  hideMenu()
  displayQuote()
  refresh()
  return {
    panel,
    modelHelp,
    choose,
    reply,
    resize,
    refresh,
    prompt,
    restore(text: string) {
      const value = (prompt.value ? '\n' : '') + text
      if (prompt.value.length + value.length > prompt.maxLength) {
        toast('请先处理输入框里的草稿')
        return false
      }
      insert(value, prompt.value.length, prompt.value.length)
      return true
    },
    mentionPerson(name: string, id = 'human') {
      range = { from: prompt.selectionStart, to: prompt.selectionEnd }
      const person = identities.find(i => i.id === id && i.name === name)
      if (person) mentionAt(person)
    },
  }
}
