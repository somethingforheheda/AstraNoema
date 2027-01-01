/** Group conversations. Navigation detaches the view, not a pending reply. */
import { S } from '../public/state.js'
import { btn, confirmAction, copyText, div, grow, h, ib, icon, item, pop, span, toast } from '../public/ui.js'
import { face } from './agent-ui'
import { mentions } from './room-mentions'
import { richAnswer } from './answer'
import { editRoom, watch, type View } from './bot-rooms'
import { chatPage } from './chat'
import { ai } from './net'
import { personFor, roomComposer } from './room-composer'
import { roomSession, type Message, type Outgoing, type Quote, type Room, type RoomSession } from './room-session'
import { avatar, badge, quiet, row, sub } from './widgets'

type Composer = ReturnType<typeof roomComposer>
const list = () => chatPage('rooms')
const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

function members(view: View, session: RoomSession, composer: Composer, signal: AbortSignal) {
  const { room } = session
  const active = room.people.filter(p => !p.pending)
  const count = active.length + room.bots.length
  const label = btn(
    null,
    [span('truncate', room.name), span('bl-room-count', '(' + count + ')'), icon('people', 17)],
    () => visible(!!rail.hidden),
    'bl-room-title',
    '群成员',
  )
  label.setAttribute('aria-label', '群成员')
  const close = ib('x', '收起群成员', () => {
    visible(false)
    label.focus()
  })
  const shade = div('bl-room-shade')
  const rail = h(
    'aside',
    { class: 'bl-room-members', 'aria-label': '群成员列表' },
    row(h('strong', '', '群成员'), grow(), close),
    sub(active.length + ' 人 · ' + room.bots.length + ' 位 Bot'),
  )
  let compact = view.pane.clientWidth < 800
  function visible(show: boolean) {
    label.setAttribute('aria-expanded', String(show))
    rail.hidden = !show
    shade.hidden = !compact || !show
  }
  function narrow() {
    if (compact) visible(false)
  }
  shade.onclick = narrow
  const resize = new ResizeObserver(() => {
    if (compact === view.pane.clientWidth < 800) return
    compact = !compact
    visible(!compact)
  })
  resize.observe(view.pane)
  signal.addEventListener('abort', () => resize.disconnect(), { once: true })
  window.addEventListener(
    'keydown',
    e => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !rail.hidden &&
        compact &&
        !document.querySelector('#dialog > *, #pop > *, .pick-layer:not(.pick-leaving)')
      ) {
        e.preventDefault()
        e.stopPropagation()
        visible(false)
        label.focus()
      }
    },
    { capture: true, signal },
  )
  visible(!compact)
  const roster = div('bl-room-roster')
  for (const p of room.people) {
    const self = p.id === S.team.info.user.id
    const title = p.pending ? '待加入' : p.id === room.owner ? '群主' : self ? '我' : ''
    const parts = [avatar(personFor(p.id, p.name)), span('truncate', p.name + (self ? '（我）' : '')), grow()]
    if (title && title !== '我') parts.push(badge(title))
    if (self || p.pending) roster.append(div('bl-room-contact', ...parts))
    else
      roster.append(
        btn(
          null,
          parts,
          () => {
            narrow()
            composer.mentionPerson(p.name)
          },
          'bl-room-contact',
          '提及 ' + p.name,
        ),
      )
  }
  for (const b of room.bots) {
    const button = btn(
      null,
      [face(b.avatar, 30), span('truncate', b.name), grow(), badge('Bot')],
      () => {
        narrow()
        composer.mentionPerson(b.name, b.id)
      },
      'bl-room-contact',
    )
    button.title = b.description || b.name
    button.setAttribute('aria-label', '点名 ' + b.name)
    if (room.role === 'owner') {
      const preferences = ib('settings', b.name + '的记忆与技能', () =>
        chatPage('profile-' + b.id + '?room=' + room.id), 'tiny', 15)
      roster.append(div('bl-room-bot-contact', button, preferences))
    } else roster.append(button)
  }
  const leave = () =>
    confirmAction(
      '退出群聊',
      '退出「' + room.name + '」后，需要群主重新邀请才能查看记录。已发送的消息会保留。',
      async () => {
        if (signal.aborted) return
        await ai('room-leave', { id: room.id }, signal)
        session.close()
        if (view.live()) list()
      },
      '退出',
      true,
    )
  const settings =
    room.role === 'owner'
      ? quiet('群设置', () => editRoom(view, session.room, () => discussion(view, session.room)), 'settings')
      : quiet('退出群聊', leave)
  rail.append(
    roster,
    row(
      settings,
      grow(),
      ib('link', '复制群聊链接', async () => {
        await copyText(location.origin + location.pathname + '#/ai/' + room.id)
        toast('链接已复制，只有群成员可以查看')
      }),
    ),
  )
  view.heading.replaceChildren(ib('left', '全部群聊', list), label)
  return [shade, rail]
}

// Let vertical scrolling and native text selection win. A deliberate left
// swipe on a bubble quotes it without opening the context menu.
function swipeReply(bubble: HTMLElement, reply: () => void) {
  let start: PointerEvent | undefined
  function reset() {
    start = undefined
    bubble.style.removeProperty('translate')
    bubble.classList.remove('is-quoting')
  }
  bubble.onpointerdown = e => {
    if (
      e.pointerType !== 'touch' ||
      !e.isPrimary ||
      !(e.target instanceof Element) ||
      e.target.closest('button, a, pre, table')
    )
      return reset()
    start = e
  }
  bubble.onpointermove = e => {
    if (!start || start.pointerId !== e.pointerId) return
    const shift = start.clientX - e.clientX
    if (Math.abs(e.clientY - start.clientY) > 18 || shift < -8 || window.getSelection()?.toString()) return reset()
    if (shift < 8) return
    bubble.style.translate = -Math.min(shift * 0.55, 36) + 'px'
    bubble.classList.toggle('is-quoting', shift >= 50)
  }
  bubble.onpointercancel = reset
  bubble.onpointerup = e => {
    const quote =
      start?.pointerId === e.pointerId &&
      start.clientX - e.clientX >= 50 &&
      Math.abs(e.clientY - start.clientY) <= 18 &&
      !window.getSelection()?.toString()
    reset()
    if (quote) reply()
  }
}

function messageRow(
  room: Room,
  msg: Message,
  self: boolean,
  composer: Composer,
  jump: (key: string) => void,
  quote?: Quote,
) {
  const pending = msg.key.startsWith('pending-')
  const portrait = msg.bot ? face(msg.avatar, 34) : avatar(personFor(msg.user || '', msg.name))
  const canMention = msg.bot
    ? room.bots.some(b => b.id === msg.bot && b.name === msg.name)
    : !self && room.people.some(p => p.id === msg.user && !p.pending)
  const contact = canMention
    ? btn(null, portrait, () => composer.mentionPerson(msg.name, msg.bot), 'bl-room-at', '提及 ' + msg.name)
    : portrait
  const bubble = div('bl-room-bubble')
  if (quote)
    bubble.append(
      btn(
        null,
        [h('strong', 'truncate', quote.name), span('truncate', quote.text)],
        () => jump(quote.key),
        'bl-room-reference',
        '查看引用的消息',
      ),
    )
  if (msg.bot) bubble.append(richAnswer(msg.text))
  else {
    const tags = mentions(msg.text, composer.members)
    const text = div('bl-room-text')
    const legacy = msg.target === 'all' ? '全员' : room.bots.find(b => b.id === msg.target)?.name
    if (legacy && !quote && !tags.length && !/^[@＠]/.test(msg.text))
      text.append(span('bl-room-tag', '@' + legacy + ' '))
    let offset = 0
    for (const tag of tags) {
      text.append(msg.text.slice(offset, tag.from), span('bl-room-tag', msg.text.slice(tag.from, tag.to)))
      offset = tag.to
    }
    text.append(msg.text.slice(offset))
    bubble.append(text)
  }
  const line = div('bl-room-line ' + (self ? 'bl-room-question' : msg.bot ? 'bl-room-message' : 'bl-room-person'))
  const column = div('bl-room-column')
  const copy = () => copyText(msg.text)
  const reply = () => composer.reply(msg)
  const move = () => chatPage('', false, { prompt: msg.text })
  const copyLabel = msg.bot ? '复制回答' : '复制消息'
  const menu = (at: MouseEvent | HTMLElement) =>
    pop(
      at,
      [
        ...(!pending ? [item('quote', '引用回复', reply)] : []),
        item('duplicate', copyLabel, copy),
        ...(msg.bot ? [item('edit', '带到普通对话草稿', move)] : []),
      ],
      { width: 192 },
    )
  const actions = div(
    'bl-room-message-actions',
    ...(!pending ? [ib('quote', '引用回复', reply, '', 15)] : []),
    ib('duplicate', copyLabel, copy, '', 15),
    ...(msg.bot ? [ib('edit', '带到普通对话草稿', move, '', 15)] : []),
    ib('more', '消息操作', (_e, b) => menu(b), 'bl-room-more', 16),
  )
  if (!pending) swipeReply(bubble, reply)
  bubble.oncontextmenu = e => {
    if (window.getSelection()?.toString() || (e.target instanceof Element && e.target.closest('a,pre'))) return
    e.preventDefault()
    menu(e)
  }
  if (!self)
    column.append(
      div('bl-room-byline', h('strong', 'truncate', msg.name), msg.bot ? badge('Bot') : null, sub(time(msg.at))),
    )
  const status = div('bl-room-delivery')
  column.append(bubble, status)
  line.append(contact, column, actions)
  line.dataset.key = msg.key
  line.title = self ? time(msg.at) : ''
  return { line, status }
}

function delivery(status: HTMLElement, job: Outgoing | undefined, session: RoomSession, composer: Composer) {
  const state = job?.state || ''
  if (status.dataset.delivery === state) return
  status.dataset.delivery = state
  if (!job || job.state === 'answering') {
    if (status.childElementCount) status.replaceChildren()
    return
  }
  const phase = job.state
  const error = phase === 'failed'
  status.classList.toggle('is-error', error)
  if (phase === 'posting') status.replaceChildren(sub('发送中…'))
  else if (phase === 'waiting')
    status.replaceChildren(
      sub('等待回复'),
      quiet('取消排队', () => session.stop(job)),
    )
  else {
    const text = error ? job.error || '发送失败' : '已停止回复'
    status.replaceChildren(sub(text))
    if (!job.answered && !job.outdated)
      status.append(quiet(!job.committed ? '重试发送' : error ? '重试回复' : '重新回复', () => session.retry(job)))
    if (!job.committed)
      status.append(
        quiet('重新编辑', () => {
          if (composer.restore(job.intent.text)) session.dismiss(job)
        }),
      )
    else status.append(ib('x', '关闭提示', () => session.dismiss(job), '', 14))
  }
}

function timestamp(at: number) {
  const d = new Date(at)
  const today = new Date()
  const prefix =
    d.toDateString() === today.toDateString()
      ? ''
      : d.toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
          ...(today.getFullYear() === d.getFullYear() ? {} : { year: 'numeric' }),
        }) + ' '
  return div('bl-room-stamp', prefix + time(at))
}

export function discussion(view: View, initial: Room) {
  view.stop?.()
  const session = roomSession(initial)
  const { pane, content, bottom } = view
  const signal = watch(
    view,
    async signal => {
      try {
        const updated = await session.sync(signal)
        if (signal.aborted || !view.live()) return
        connection.hidden = true
        if (updated) {
          const focused = document.activeElement === composer.prompt
          const { selectionStart, selectionEnd } = composer.prompt
          discussion(view, updated)
          if (focused) {
            const next = bottom.querySelector('textarea')
            next?.focus({ preventScroll: true })
            next?.setSelectionRange(selectionStart, selectionEnd)
          }
        }
      } catch (err) {
        connection.hidden = false
        throw err
      }
    },
    150,
    true,
    () => session.close(),
  )

  const connection = sub('连接中断，正在重连…')
  connection.hidden = true
  const feed = div({ class: 'bl-room-feed', role: 'log', 'aria-label': '群聊记录' })
  feed.setAttribute('aria-relevant', 'additions')
  const preview = div('bl-room-preview')
  const more = quiet('加载更早的消息', async () => {
    const anchor = feed.querySelector<HTMLElement>('.bl-room-line')
    const top = anchor?.getBoundingClientRect().top
    await session.earlier(signal)
    if (signal.aborted) return
    draw(true)
    if (anchor?.isConnected && top !== undefined) content.scrollTop += anchor.getBoundingClientRect().top - top
  })
  const empty = div(
    'bl-room-empty',
    icon('people', 30),
    h('strong', '', '开始群聊'),
    sub(
      initial.shared
        ? '发消息和群成员聊天，输入 @ 邀请 Bot 参与。'
        : '输入 @ 点名，或直接发消息。Bot 会按自己的背景决定是否接话。',
    ),
  )
  const bar = div({ class: 'bl-room-status', role: 'status' })
  const newsText = span('', '回到最新消息')
  const news = btn(null, [icon('down', 15), newsText], follow, 'btn bl-room-news')
  const composer = roomComposer(session, signal, follow)
  const thread = div('bl-room-thread')
  const layout = div('bl-room-layout', thread, ...members(view, session, composer, signal))
  pane.classList.add('bl-room-chat')
  content.before(layout)
  content.replaceChildren(more, empty, feed, preview)
  bottom.replaceChildren(news, connection, bar, composer.modelHelp, composer.panel)
  thread.append(content, bottom)
  composer.resize()
  pane.addEventListener('bl:models', composer.refresh, { signal })

  let pinned = true
  let unseen = 0
  function follow() {
    pinned = true
    session.markRead()
    unseen = 0
    news.hidden = true
    content.scrollTop = content.scrollHeight
  }
  function position() {
    pinned = content.scrollHeight - content.scrollTop - content.clientHeight < 36
    if (pinned) {
      unseen = 0
      session.markRead()
    }
    news.hidden = pinned
    newsText.textContent = unseen ? unseen + ' 条新消息' : '回到最新消息'
  }
  content.addEventListener('scroll', position, { signal })
  document.addEventListener('visibilitychange', position, { signal })
  const resized = new ResizeObserver(() => {
    if (pinned) follow()
    else position()
  })
  resized.observe(content)
  resized.observe(feed)
  function jump(key: string) {
    const line = rows.get(key)?.line
    if (!line) return toast('请先加载更早的消息')
    line.scrollIntoView({ block: 'center' })
    line.classList.add('is-highlighted')
    window.setTimeout(() => line.classList.remove('is-highlighted'), 1500)
  }
  const rows = new Map<string, ReturnType<typeof messageRow>>()
  const times = new Map<string, HTMLElement>()
  function draw(older = false) {
    const { room, outgoing } = session
    const mine = S.team.info.user.id
    const messages = new Map(room.messages.map(m => [m.key, m]))
    const delivered = new Set(room.messages.filter(m => m.user === mine).map(m => m.nonce))
    for (const job of outgoing.values()) {
      if (!job.committed && !delivered.has(job.nonce)) messages.set(job.line.key, job.line)
    }
    more.hidden = !room.before
    empty.hidden = messages.size > 0
    const keep = new Set<string>()
    let previous: Message | undefined
    let last = 0
    let cursor = feed.firstElementChild
    function place(node: HTMLElement) {
      if (cursor !== node) feed.insertBefore(node, cursor)
      cursor = node.nextElementSibling
    }
    for (const msg of messages.values()) {
      if (msg.at - last > 300000 || new Date(last).getDate() !== new Date(msg.at).getDate()) {
        const stamp = times.get(msg.key) || timestamp(msg.at)
        times.set(msg.key, stamp)
        keep.add(msg.key)
        place(stamp)
      }
      last = msg.at
      const self = msg.user === mine
      let entry = rows.get(msg.key)
      if (!entry) {
        const context =
          msg.source && msg.source !== previous?.key && msg.source !== previous?.source
            ? messages.get(msg.source)
            : msg.quote
        const ref = context && 'user' in context && context.user === mine ? { ...context, name: '我' } : context
        entry = messageRow(room, msg, self, composer, jump, ref)
        rows.set(msg.key, entry)
        if (!older && !pinned && !self) unseen++
      }
      if (self) delivery(entry.status, msg.nonce ? outgoing.get(msg.nonce) : undefined, session, composer)
      place(entry.line)
      previous = msg
    }
    for (const [key, entry] of rows)
      if (!messages.has(key)) {
        entry.line.remove()
        rows.delete(key)
      }
    for (const [key, node] of times)
      if (!keep.has(key)) {
        node.remove()
        times.delete(key)
      }
  }

  let token = ''
  let chunk: HTMLElement | undefined
  let notice = 0
  let lastStatus = ''
  function typing() {
    const voice = session.speaking
    const job = session.replying
    if (voice && token !== voice.token) {
      token = voice.token
      chunk = div('bl-room-chunk')
      preview.replaceChildren(
        face(voice.avatar, 34),
        div(
          'bl-room-column',
          div('bl-room-byline', h('strong', 'truncate', voice.name), badge('Bot')),
          div('bl-room-bubble', div('bl-room-dots', span(), span(), span()), chunk),
        ),
      )
    } else if (!voice && token) {
      preview.replaceChildren()
      token = ''
      chunk = undefined
    }
    if (chunk && voice?.text) {
      const tail = chunk.scrollHeight - chunk.clientHeight - chunk.scrollTop < 24
      chunk.textContent = voice.text
      if (tail) chunk.scrollTop = chunk.scrollHeight
    }
    const label = voice
      ? voice.name + '正在输入…'
      : job
        ? job.state === 'waiting'
          ? '等待回复'
          : job.intent.target === 'natural'
            ? '消息已送达'
            : '正在准备回复…'
        : session.notice
    const key = label + (job?.nonce || '')
    if (key === lastStatus) return
    lastStatus = key
    clearTimeout(notice)
    bar.replaceChildren(
      ...(label ? [span('truncate', label)] : []),
      ...(job && job.state !== 'waiting' ? [quiet('停止', () => session.stop(job), 'x')] : []),
    )
    if (session.notice && !job && !voice)
      notice = window.setTimeout(() => {
        session.notice = ''
        lastStatus = ''
        bar.replaceChildren()
      }, 3500)
  }
  session.changed = kind => {
    if (signal.aborted) return
    if (kind !== 'typing') draw()
    typing()
    if (pinned) follow()
    else if (kind !== 'typing') position()
  }
  signal.addEventListener(
    'abort',
    () => {
      session.detach()
      clearTimeout(notice)
      resized.disconnect()
      pane.classList.remove('bl-room-chat')
      layout.replaceWith(content, bottom)
    },
    { once: true },
  )
  session.changed('messages')
}
