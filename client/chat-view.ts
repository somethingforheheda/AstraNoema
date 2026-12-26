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
  const clear = () => { parked = undefined }
  field.addEventListener('focus', clear)
  field.addEventListener('input', clear)
  function save() {
    const point = parked ?? mark()
    return () => {
      if (!field.isConnected || field.disabled || !available()) return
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
