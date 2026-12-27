// Keep the same text node while a reply grows. A new preview, a tool step
// or the final answer can restart the stream without sharing its prefix.
export class ReplyText {
  private length = 0
  private restart = false
  private next = ''

  push(all: string, fresh: boolean) {
    this.next = all
    this.restart ||= fresh
  }
  paint(out: HTMLElement) {
    const old = out.firstChild
    if (!this.next || this.restart || !old || old.nodeType !== 3 || this.next.length < this.length)
      out.textContent = this.next
    else if (this.length < this.next.length)
      (old as Text).appendData(this.next.slice(this.length))
    this.length = this.next.length
    this.restart = false
  }
}

type Message = { role: string; text: string }

export function earlierMessages(messages: Message[], end: number, limit = 24) {
  let start = Math.max(0, end - limit)
  // Keep a reply and its preceding user prompt together, including across a page boundary.
  if (start > 0 && messages[start].role !== 'user' && messages[start - 1].role === 'user') start--
  let previous = ''
  for (let i = start - 1; i >= 0 && messages[start]?.role !== 'user'; i--) {
    if (messages[i].role === 'user') {
      previous = messages[i].text
      break
    }
  }
  return { start, previous }
}

export function mountConversation(
  feed: HTMLElement,
  messages: Message[],
  render: (m: Message, prior: string) => HTMLElement,
  earlier: HTMLButtonElement,
) {
  let end = messages.length
  const load = () => {
    if (end <= 0) return
    const anchor = earlier.nextElementSibling
    const before = anchor?.getBoundingClientRect().top ?? 0
    const batch = document.createDocumentFragment()
    let { start, previous } = earlierMessages(messages, end)
    for (let i = start; i < end; i++) {
      const message = messages[i]
      if (message.role === 'user') previous = message.text
      batch.append(render(message, previous))
    }
    end = start
    earlier.after(batch)
    if (!end) {
      earlier.remove()
      feed.removeEventListener('scroll', onScroll)
    }
    // Use the actual first existing message as the anchor. Browsers with
    // native scroll anchoring may already have compensated part of the move.
    if (anchor) feed.scrollTop += anchor.getBoundingClientRect().top - before
    else feed.scrollTop = feed.scrollHeight
  }
  let last = 0
  const onScroll = () => {
    if (feed.scrollTop < last && feed.scrollTop <= 160) load()
    last = feed.scrollTop
  }
  if (!end) return
  earlier.addEventListener('click', load)
  feed.prepend(earlier)
  load()
  if (end > 0) {
    last = feed.scrollTop
    feed.addEventListener('scroll', onScroll, { passive: true })
  }
}

// A pointer or keyboard click can focus a toolbar button before its click
// handler runs. Remember the prompt selection while focus is away, and only
// put it back after an explicit action that returns to this conversation.
type Prompt = HTMLElement & { disabled: boolean; capture(): () => void }
export function promptFocus(field: Prompt, available: () => boolean) {
  const mark = () => ({ restore: field.capture(), scroll: field.scrollTop })
  let parked: ReturnType<typeof mark> | undefined
  field.addEventListener('blur', () => { parked = mark() })
  let revision = 0
  const clear = () => { parked = undefined; revision++ }
  field.addEventListener('focus', clear)
  field.addEventListener('input', clear)
  function save() {
    const point = parked ?? mark()
    const saved = ++revision
    return () => {
      if (saved !== revision || !field.isConnected || field.disabled || !available()) return
      field.focus({ preventScroll: true })
      if (field.ownerDocument.activeElement !== field) return
      point.restore()
      field.scrollTop = point.scroll
    }
  }
  function resume() {
    const restore = save()
    restore()
  }
  return { save, resume }
}

// Any intervening input, even focus on an element that disappeared again,
// wins over automatic focus after the history and settings reads complete.
export function openingFocus(pane: HTMLElement) {
  const doc = pane.ownerDocument
  const stop = new AbortController()
  let claimed = false
  const cancel = () => {
    claimed = true
    stop.abort()
  }
  const options = { capture: true, signal: stop.signal }
  for (const event of ['focusin', 'pointerdown', 'click', 'keydown', 'input', 'visibilitychange'])
    doc.addEventListener(event, cancel, options)
  for (const event of ['bl:page-change', 'bl:closing']) pane.addEventListener(event, cancel, options)
  doc.defaultView?.addEventListener('blur', cancel, { signal: stop.signal })
  doc.defaultView?.addEventListener('bl:end', cancel, options)
  return () => {
    stop.abort()
    return !claimed
  }
}

export function replyDisplay(feed: HTMLElement, out: HTMLElement, status: HTMLElement, live: () => boolean) {
  const reply = new ReplyText()
  let follow = true, frame = 0, hasText = false
  feed.scrollTop = feed.scrollHeight
  const scrolled = () => {
    follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64
  }
  feed.addEventListener('scroll', scrolled, { passive: true })
  const scroll = () => { if (follow) feed.scrollTop = feed.scrollHeight }
  const paint = () => {
    frame = 0
    if (!live()) return
    if (hasText) status.hidden = true
    reply.paint(out)
    scroll()
  }
  const queue = () => { if (!frame) frame = requestAnimationFrame(paint) }
  return {
    scroll,
    text(value: string, fresh: boolean) {
      hasText = !!value
      reply.push(value, fresh)
      queue()
    },
    step(label: string, kind?: string) {
      if (kind !== undefined) {
        if (kind !== 'review' && hasText) {
          hasText = false
          reply.push('', true)
        }
        status.hidden = true
      } else status.textContent = label
      queue()
    },
    dispose() {
      cancelAnimationFrame(frame)
      feed.removeEventListener('scroll', scrolled)
      paint()
    },
  }
}

const planOptions: Record<string, string> = {
  side: '侧边预览', center: '居中预览', full: '完整页面',
  nested: '嵌套', flat: '平铺', parents: '父项', children: '子项',
  and: '全部满足', or: '任一满足',
  bar: '条形图', column: '柱状图', line: '折线图', donut: '环形图',
}

export function planOption(value: string) {
  return planOptions[value] || value
}

const quickPrompts = [
  ['calendar', '日程', '请按优先级和可用时间为我安排日程，列出时间、事项和准备工作。'],
  ['grid', '幻灯片', '请为以下主题写一份逐页的幻灯片大纲，包含标题、要点和演讲提示。'],
  ['table', '表格', '请把以下资料整理成表格，提取关键字段，将缺失的信息留空。'],
  ['search', '研究', '请围绕以下问题整理研究思路，区分已有证据、待验证的假设和下一步。'],
  ['chart', '可视化', '请把以下信息整理成页面图表视图（条形图、柱状图、折线图或环形图），并说明关键结论。'],
]

export function promptActions(choose: (instruction: string) => void) {
  return quickPrompts.map(([icon, label, text]) => ({ icon, label, run: () => choose(text) }))
}
