import { cleanHTML } from '../public/rich.js'
import { S, title, editing } from '../public/state.js'
import { sameBlockSlot, trashed } from '../public/model.js'
import { formatLocalDateTimeInput, parseLocalDateTime, validScheduleTime } from './page-context'
import {
  h,
  div,
  span,
  grow,
  ib,
  btn,
  item,
  pop,
  pref,
  icon,
  toast,
  fail,
  dismiss,
  closeModal,
  confirmAction,
  promptText,
  prettyTime,
} from '../public/ui.js'
import { send, type Page, type Block } from './net'
import { discussionData, feedData, inboxRows, type Discussion, type DiscussionEntry } from './social-data'
import {
  row,
  stack,
  sub,
  flex,
  button,
  action,
  quiet,
  badge,
  avatar,
  reactions,
  reactionButton,
  box,
  chooser,
  elText,
  clean,
  watchSession,
  layout,
  hide,
} from './widgets'
import { paneLive } from './panels'
import { share } from './members'
import { cfg } from './ai-config'
type Anchor = Partial<Pick<DiscussionEntry, 'bid' | 'quote' | 'offset' | 'parts' | 'resolved' | 'deleted' | 'parent'>>
type DiscussionAction =
  | ['edit-comment', DiscussionEntry, {body: string}]
  | ['delete-comment', DiscussionEntry]
  | ['resolve', DiscussionEntry, {done: boolean}]
  | ['reaction', DiscussionEntry, {emoji: string}]
  | ['review', DiscussionEntry, {accept: boolean}]
  | ['review', {id?: never}, {accept: boolean; ids: string[]}]

const notices: Record<string, string> = {
  request: '申请访问',
  shared: '向你分享了页面',
  edited: '更新了页面',
  mention: '提到了你',
  comment: '发布了评论',
  reply: '回复了你',
  accepted: '接受了建议',
  rejected: '拒绝了建议',
  suggestion: '提出了建议',
  reminder: '提醒',
  agent: '已完成',
  assigned: '将记录分配给你',
}
export const counts = new Map<string, number>()
export function updateCounts(p: Page, items: readonly Anchor[]) {
  const byBlock = new Map<string, number>()
  for (const item of items) {
    if (item.bid && !item.deleted && !item.resolved && !item.parent)
      byBlock.set(item.bid, (byBlock.get(item.bid) || 0) + 1)
  }
  const prefix = p.id + '/'
  if (!byBlock.size) {
    for (const key of counts.keys()) if (key.startsWith(prefix)) counts.delete(key)
    return byBlock
  }
  const valid = new Set(p.blocks.map((b) => b.id))
  for (const key of Array.from(counts.keys())) {
    if (key.startsWith(prefix)) {
      const bid = key.slice(prefix.length)
      if (!valid.has(bid) || !byBlock.has(bid)) counts.delete(key)
    }
  }
  for (const block of p.blocks) {
    const key = prefix + block.id
    if (byBlock.has(block.id)) counts.set(key, byBlock.get(block.id)!)
    else counts.delete(key)
  }
  return byBlock
}
export type DiscussionRead = { page: string; access: number; read: Promise<Discussion> }
// Offsets refer to the last confirmed block. A prefix edit can leave the
// same quote at the old offset, but belonging to another occurrence.
const anchors = new WeakMap<Anchor, { index: number; html: string[]; valid: () => boolean }>()
export function readDiscussion(page: string): DiscussionRead {
  const access = S.team.access, active = watchSession()
  const read = send<unknown>('discussion', { page }).then(reply => {
    if (!active() || access !== S.team.access) throw new DOMException('会话已切换', 'AbortError')
    const data = discussionData(reply)
    const blocks: Block[] | undefined = S.base?.pages?.[page]?.blocks
    if (blocks && data.items.some(c => c.quote && c.bid)) {
      const valid = () => active() && access === S.team.access && editing()?.id === page
      const indices = new Map(blocks.map((b, i) => [b.id, i]))
      for (const c of data.items) {
        const index = c.quote && c.bid ? indices.get(c.bid) : undefined
        if (index === undefined || c.parts?.some((part, i) => blocks[index + i]?.id !== part.bid)) continue
        const html = c.parts ? c.parts.map((_, i) => blocks[index + i].html) : [blocks[index].html]
        anchors.set(c, { index, html, valid })
      }
    }
    return data
  })
  return { page, access, read }
}
let liveRefresh:
  | { page?: string; draw: (batch?: DiscussionRead) => Promise<void>; redraw?: () => void }
  | undefined
let feedRequest = 0
let navSeq = 0
export function cancelSocialNav() {
  navSeq++
}
export function clearQuoteHighlights() {
  if ('highlights' in CSS) {
    CSS.highlights.delete('bl-discussion')
    CSS.highlights.delete('bl-quote')
  }
}
export function syncDiscussionPane(pageId: string, batch?: DiscussionRead) {
  if (!liveRefresh || liveRefresh.page !== pageId) return
  if (batch) void liveRefresh.draw(batch).catch(() => {})
  else liveRefresh.redraw?.()
}
async function refreshFeed() {
  if (!S.team.public) {
    const active = watchSession()
    const request = ++feedRequest, access = S.team.access
    const reply = await send<unknown>('feed')
    // A background tab can receive new permissions while its next feed read is deferred.
    if (request !== feedRequest || !active() || access !== S.team.access) return
    const data = feedData(reply)
    S.team.info.inbox = data.inbox
    S.team.info.upcoming = data.upcoming
    S.team.refreshSidebar('upcoming')
    const el = document.querySelector('#bl-unread')
    if (el) el.textContent = unread()
  }
  return true
}
export async function refresh(batch?: DiscussionRead) {
  if (batch && liveRefresh?.page === batch.page && S.team.access === batch.access) {
    // Begin the pane read before waiting for feed. A user action that starts
    // a later draw must keep precedence even if the feed returns last.
    await Promise.all([refreshFeed(), liveRefresh.draw(batch)])
  } else {
    const target = liveRefresh
    if ((await refreshFeed()) && target && liveRefresh === target) await target.draw()
  }
}
export function unread() {
  const count = S.team.info.inbox.filter(n => !n.seen && !n.archived).length
  return count > 0 ? String(count) : ''
}
export async function inbox() {
  const view = layout('inbox', '收件箱', [
    quiet('全部已读', async () => {
      await send('inbox', { id: 'all' })
      await refresh()
    }),
    quiet('归档已读', async () => {
      await send('inbox', { archiveRead: true })
      await refresh()
      toast('已归档所有已读通知')
    }),
    ib('settings', '通知设置', () => S.team.settings('通知')),
  ])
  const filter = chooser(
    [
      ['all', '全部动态', { icon: 'inbox' }],
      ['mine', '提及、分配和回复', { icon: 'at' }],
      ['new', '未读', { icon: 'mail' }],
      ['archived', '已归档', { icon: 'archive' }],
    ],
    'all',
    draw,
    '收件箱筛选',
  )
  const list = stack()
  const busyInbox = new Set<string>()
  function draw() {
    const rows = inboxRows(S.team.info.inbox).filter(n =>
      filter.value === 'archived'
        ? n.archived
        : !n.archived &&
          (filter.value === 'new'
            ? !n.seen
            : filter.value === 'mine'
              ? ['mention', 'reply', 'assigned'].includes(n.kind)
              : true),
    )
    list.replaceChildren()
    for (const n of rows) {
      const p = n.pid ? S.doc.pages[n.pid] : undefined
      if ((!p && !n.chat) || (n.chat && S.team.aiEnabled === false)) continue
      if (p && trashed(S.doc, p)) continue
      const open = async () => {
        const seq = ++navSeq,
          access = S.team.access
        try {
          await send('inbox', { id: n.id })
          if (seq !== navSeq || S.team.ended || access !== S.team.access || !paneLive(view.pane)) {
            void refreshFeed().catch(() => {})
            return
          }
          if (n.chat) {
            S.team.ai.chatPage(n.chat)
            await refresh()
            return
          }
          const target = n.pid ? S.doc.pages[n.pid] : undefined
          if (!target || trashed(S.doc, target) || !S.team.role(target)) {
            toast('页面已移除或无访问权限')
            await refresh()
            return
          }
          S.navigate(target)
          if (n.kind === 'request') await share(target)
          else if (n.cid) await comments(target, undefined, '', n.cid)
          else hide()
          await refreshFeed()
        } catch (e) {
          fail(e)
        }
      }
      list.append(
        div(
          'bl-entry',
          row(
            n.seen ? null : span('bl-dot'),
            flex(sub(n.name + ' ' + (notices[n.kind] || '有新动态'))),
            ib(n.seen ? 'mail' : 'check', n.seen ? '标为未读' : '标为已读', async (_: unknown, el: HTMLButtonElement) => {
              const key = 'seen:' + n.id
              if (busyInbox.has(key)) return
              busyInbox.add(key)
              el.disabled = true
              try {
                await send('inbox', { id: n.id, seen: !n.seen })
                await refresh()
              } catch (e) {
                fail(e)
              } finally {
                busyInbox.delete(key)
                el.disabled = false
              }
            }),
            ib(n.archived ? 'undo' : 'archive', n.archived ? '取消归档' : '归档', async (_: unknown, el: HTMLButtonElement) => {
              const key = 'arch:' + n.id
              if (busyInbox.has(key)) return
              busyInbox.add(key)
              el.disabled = true
              try {
                await send('inbox', { id: n.id, archive: !n.archived })
                await refresh()
              } catch (e) {
                fail(e)
              } finally {
                busyInbox.delete(key)
                el.disabled = false
              }
            }),
          ),
          btn(
            null,
            stack(
              h('strong', '', p ? title(p) : 'AI 对话通知'),
              n.msg ? div('bl-clamp', n.msg) : null,
              sub(prettyTime(n.due || n.created, true)),
            ),
            open,
            'bl-feed-link',
          ),
        ),
      )
    }
    if (!list.childElementCount) list.append(div('bl-empty', icon('inbox', 28), sub('暂无新通知')))
  }
  view.content.append(filter, list)
  draw()
  const refreshEntry = { draw: async () => draw() }
  liveRefresh = refreshEntry
  view.pane.addEventListener('bl:closing', () => {
    navSeq++
    if (liveRefresh === refreshEntry) liveRefresh = undefined
  })
  await refresh().catch(fail)
}
export function reminder(p: Page) {
  const due = h('input', { class: 'input', type: 'datetime-local', 'aria-label': '提醒时间' }),
    text = elText('', '提醒内容', 3)
  let presetText = ''
  let presetMs = NaN
  let ctrl: AbortController | undefined
  let saving = false
  let disposed = false
  const setDate = (dt: Date) => {
    presetText = formatLocalDateTimeInput(dt.getTime())
    presetMs = dt.getTime()
    due.value = presetText
  }
  due.oninput = due.onchange = () => {
    if (due.value !== presetText) {
      presetText = ''
      presetMs = NaN
    }
  }
  setDate(new Date(Date.now() + 3600000))
  const atHour = (daysAhead: number, hour: number) => {
    const now = new Date()
    let dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, hour, 0, 0, 0)
    if (dt.getTime() <= now.getTime()) {
      dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead + 1, hour, 0, 0, 0)
    }
    return dt
  }
  const nextMonday = () => {
    const now = new Date()
    const diff = ((8 - now.getDay()) % 7) || 7
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff, 9, 0, 0, 0)
  }
  const presets = div(
    'cluster',
    btn(null, '1 小时后', () => setDate(new Date(Date.now() + 3600000)), 'btn small border'),
    btn(null, '今天 18:00', () => setDate(atHour(0, 18)), 'btn small border'),
    btn(null, '明天 9:00', () => setDate(atHour(1, 9)), 'btn small border'),
    btn(null, '下周一 9:00', () => setDate(nextMonday()), 'btn small border'),
  )
  box(
    '提醒我',
    [presets, due, text, sub('到时会出现在收件箱中，也可在侧边栏「日程」查看或取消。')],
    action('设置提醒', async () => {
      if (saving || disposed) return
      if (S.team.info.notifyPrefs?.reminders === false)
        throw Error('日程与页面提醒已关闭，请先在通知设置中启用。')
      const live = S.doc.pages[p.id]
      if (S.team.ended || S.team.public || !live || trashed(S.doc, live) || !S.team.role(live)) throw Error('页面已移除或无访问权限')
      const nowMs = Date.now()
      const dueMs =
        presetText && due.value === presetText && validScheduleTime(presetMs)
          ? presetMs
          : parseLocalDateTime(due.value, nowMs)
      if (!Number.isFinite(dueMs)) throw Error('请选择有效的将来时间，留意夏令时切换')
      if (!(dueMs > nowMs)) throw Error('请选择将来的时间')
      const msg = text.value.trim() ? text.value : title(live)
      if (Array.from(msg).length > 500) throw Error('提醒内容最多 500 个字符')
      const activeCtrl = new AbortController()
      ctrl = activeCtrl
      saving = true
      try {
        await send('reminder', { page: live.id, due: dueMs, text: msg }, '/api/team', activeCtrl.signal)
      } catch (e) {
        if (activeCtrl.signal.aborted || disposed) return
        throw e
      } finally {
        if (ctrl === activeCtrl) ctrl = undefined
        saving = false
      }
      if (activeCtrl.signal.aborted || disposed) return
      closeModal()
      await refresh()
      toast('提醒已设置')
    }),
    445,
    false,
    () => {
      disposed = true
      ctrl?.abort()
    },
  )
}
const cssEscape = (s: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s)
function blockNode(p: Page, id: string) {
  const expr = '[data-doc="' + cssEscape(p.id) + '"] [data-bid="' + cssEscape(id) + '"]'
  return (
    (S.peekId === p.id ? document.querySelector<HTMLElement>('#peek ' + expr) : null) ||
    document.querySelector<HTMLElement>('#scroll ' + expr) ||
    document.querySelector<HTMLElement>(expr)
  )
}
// Page mentions are atomic. Comments use the persisted label on the wire,
// while the editor always paints the latest name. Both offsets count Unicode points.
export function mentionQuote(b: Block, quote: string, offset?: number, display = false) {
  const unchanged = { quote, offset }
  if (!quote || !b.html?.includes('data-ref')) return unchanged
  const root = document.createElement('template')
  root.innerHTML = cleanHTML(b.html).replace(/<br\s*\/?>/gi, '\n')
  let source = '', target = ''
  const shifts: { start: number; end: number; delta: number }[] = []
  const walk = (node: Node) => {
    const id = node instanceof HTMLElement && node.dataset.ref
    const page = id && S.doc.pages[id]
    if (!page && node.nodeType !== Node.TEXT_NODE) {
      for (const child of node.childNodes) walk(child)
      return
    }
    const saved = node.textContent || ''
    const shown = page ? title(page) : saved
    source += display ? saved : shown
    target += display ? shown : saved
    if (shown !== saved) {
      const len = (display ? saved : shown).length
      shifts.push({ start: source.length - len, end: source.length, delta: target.length - source.length })
    }
  }
  walk(root.content)
  if (!shifts.length) return unchanged
  const start = offset === undefined ? source.indexOf(quote) : Array.from(source).slice(0, offset).join('').length
  if (start < 0 || (offset === undefined && source.lastIndexOf(quote) !== start) || !source.startsWith(quote, start)) return unchanged
  const end = start + quote.length
  const map = (pos: number) => {
    let shift = 0
    for (const change of shifts) {
      if (pos <= change.start) break
      if (pos < change.end) return undefined
      shift = change.delta
    }
    return pos + shift
  }
  const from = map(start), to = map(end)
  if (from === undefined || to === undefined) return unchanged
  return { quote: target.slice(from, to), offset: Array.from(target.slice(0, from)).length }
}

function quoteRange(block: Element, b: Block, text: string, at?: number) {
  const { quote, offset } = mentionQuote(b, text, at, true)
  const rich = block.querySelector('.rich')
  if (!rich) return
  const nodes: { node: Text; pos: number }[] = []
  const walk = document.createTreeWalker(rich, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let source = '',
    node
  while ((node = walk.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) {
      nodes.push({ node: node as Text, pos: source.length })
      source += node.textContent || ''
    } else if (node.nodeName === 'BR') source += '\n'
  }
  let start = -1
  if (offset === undefined) {
    start = source.indexOf(quote)
    if (start < 0 || source.lastIndexOf(quote) !== start) return
  } else {
    if (!Number.isInteger(offset) || offset < 0) return
    const chars = Array.from(source)
    if (offset > chars.length) return
    start = chars.slice(0, offset).join('').length
    // Never guess another occurrence when an explicit numeric offset no longer matches.
    if (source.slice(start, start + quote.length) !== quote) return
  }
  const end = start + quote.length
  const first = nodes.find(({ node, pos }) => start >= pos && start < pos + node.length)
  const last = nodes.find(({ node, pos }) => end > pos && end <= pos + node.length)
  if (!first || !last) return
  const range = new Range()
  range.setStart(first.node, start - first.pos)
  range.setEnd(last.node, end - last.pos)
  return range
}
// Use independent DOM ranges so the selection never includes drag handles,
// comment badges or text from another lane. Reject the whole span on drift.
function quoteRanges(block: Element, p: Page, thread: Anchor, lookup: (id: string) => Element | null): Range[] {
  const { quote, offset, parts } = thread
  if (!quote || (!parts && offset === null)) return []
  const anchor = anchors.get(thread)
  if (!anchor?.valid()) return []
  const index = p.blocks[anchor.index]?.id === thread.bid ? anchor.index : p.blocks.findIndex(b => b.id === thread.bid)
  if (index < 0 || p.blocks[index].html !== anchor.html[0]) return []
  if (!parts) {
    const range = quoteRange(block, p.blocks[index], quote, offset ?? undefined)
    return range ? [range] : []
  }
  const chars = Array.from(quote)
  const ranges: Range[] = []
  let consumed = 0
  for (const [i, part] of parts.entries()) {
    const b = p.blocks[index + i]
    if (b?.id !== part.bid || b.html !== anchor.html[i] || b.type !== 'text' ||
        (b.depth || 0) !== (p.blocks[index].depth || 0) || !sameBlockSlot(b, p.blocks[index])) return []
    const row = i === 0 ? block : lookup(part.bid)
    if (!row || row.closest('[data-doc]') !== block.closest('[data-doc]')) return []
    const range = quoteRange(row, b, chars.slice(consumed, consumed + part.length).join(''), part.offset)
    if (!range) return []
    ranges.push(range)
    consumed += part.length
  }
  return ranges
}
// Index only this paint and this page. A permission change, fold or
// navigation cannot reuse an element from a previous editor projection.
function paintLookup(p: Page, threads: readonly Anchor[]) {
  const direct = (id: string) => blockNode(p, id)
  if (threads.reduce((n, t) => n + (t.parts?.length || 1), 0) < 8) return direct
  const nodes = new Map<string, Element>()
  const selector = '[data-doc="' + cssEscape(p.id) + '"] [data-bid]'
  const priority = (node: Element) => S.peekId === p.id && node.matches('#peek ' + selector)
    ? 2 : node.matches('#scroll ' + selector) ? 1 : 0
  for (const node of document.querySelectorAll(selector)) {
    const id = node.getAttribute('data-bid')!
    // During transitions the same page can exist in both the main editor
    // and the peek panel. Preserve blockNode's exact priority for ties.
    const previous = nodes.get(id)
    if (!previous || priority(node) > priority(previous)) nodes.set(id, node)
  }
  return (id: string) => nodes.get(id) ?? null
}
export function paintQuotes(p: Page, items: readonly Anchor[]) {
  if (!('highlights' in CSS) || typeof Highlight === 'undefined') return
  CSS.highlights.get('bl-quote')?.forEach(range => {
    if (range.collapsed || !range.startContainer.isConnected || !range.endContainer.isConnected)
      CSS.highlights.delete('bl-quote')
  })
  const active = new Highlight()
  const threads = items.filter(t => !t.resolved && t.bid && t.quote && !t.parent && (t.offset !== null || t.parts))
  const lookup = paintLookup(p, threads)
  for (const thread of threads) {
    const block = lookup(thread.bid!)
    if (block) for (const range of quoteRanges(block, p, thread, lookup)) active.add(range)
  }
  if (active.size) CSS.highlights.set('bl-discussion', active)
  else CSS.highlights.delete('bl-discussion')
}
function jump(p: Page, thread: Anchor, notifyMissing = false) {
  const { bid: id, quote } = thread
  if (!id) return
  const live = S.doc.pages[p.id]
  if (!live || editing()?.id !== p.id || S.team.ended || !S.team.info.roles[p.id]) return
  if ('highlights' in CSS) CSS.highlights.delete('bl-quote')
  if (quote && (!anchors.get(thread)?.valid() || (thread.offset === null && !thread.parts))) {
    if (notifyMissing) toast('原选区已更新，请核对正文')
    return
  }
  let block = blockNode(live, id)
  if (!block && live.blocks?.some((b: Block) => b.id === id) && typeof S.jumpTo === 'function') {
    S.jumpTo(live, id, S.team.commentReveals)
    S.team.repaintQuotes?.()
    block = blockNode(live, id)
  }
  if (!block) {
    if (notifyMissing) toast('原内容块已移除或不可见')
    return
  }
  const ranges = quote ? quoteRanges(block, live, thread, id => blockNode(live, id)) : []
  if (quote && !ranges.length) {
    if (notifyMissing) toast('原选区已更新，请核对正文')
    return
  }
  block.scrollIntoView({ behavior: pref.reduceMotion ? 'instant' : 'smooth', block: 'center' })
  if (ranges.length && 'highlights' in CSS && typeof Highlight !== 'undefined') {
    const saved = new Highlight(...ranges)
    saved.priority = 1
    CSS.highlights.set('bl-quote', saved)
    window.setTimeout(() => {
      if (CSS.highlights.get('bl-quote') === saved) CSS.highlights.delete('bl-quote')
    }, 3000)
  }
  if (!pref.reduceMotion)
    block.animate([{ background: 'var(--focus)' }, { background: 'transparent' }], { duration: 1300 })
}
export async function comments(
  p: Page,
  b?: Block,
  quote = '',
  focusId = '',
  suggest = false,
  offset?: number,
) {
  const active = watchSession()
  const opening = ++navSeq,
    openAccess = S.team.access
  try {
    await clean()
  } catch (e) {
    fail(e)
    return
  }
  if (opening !== navSeq || !active() || openAccess !== S.team.access) return
  const initial = p ? S.doc.pages[p.id] : undefined
  if (!initial || trashed(S.doc, initial) || !S.team.role(initial) || editing()?.id !== initial.id) return
  const id = initial.id
  const livePage = () => active() ? S.doc.pages[id] : undefined
  const currentRole = () => {
    const cur = livePage()
    return cur && !trashed(S.doc, cur) ? S.team.role(cur) : 0
  }
  const view = layout('comments', '讨论')
  let parent = '',
    state = 'open',
    data: Partial<Discussion> = {},
    drawnRole = currentRole(),
    posting = false
  const busy = new Set<string>()
  const list = div('bl-comments')
  const message = elText('', '添加评论，输入 @ 提及协作者', 3)
  const replacement = elText(quote, '建议替换为…', 3)
  const picked = div('bl-quote', quote)
  const header = div('bl-tabs')
  const batch = div('bl-actions')
  const tools = div('bl-row')
  function draft() {
    const role = currentRole()
    drawnRole = role
    picked.hidden = !picked.textContent
    replacement.hidden = !suggest
    message.placeholder = suggest ? '说明修改理由（可选）' : '添加评论，输入 @ 提及协作者'
    view.bottom.replaceChildren()
    if (role < 2) return view.bottom.append(sub('你可以阅读此页的讨论'))
    const post = action(suggest ? '提交建议' : '发送', async () => {
      if (posting) return
      if (!message.value.trim() && !suggest) return
      if (currentRole() < 2 || !paneLive(view.pane)) return
      const body = message.value.trim() || '建议修改'
      const payload = {
        page: id,
        body,
        block: b?.id,
        ...(b && quote ? mentionQuote(b, quote, offset) : { quote }),
        parent,
        replacement: suggest ? replacement.value : undefined,
      }
      posting = true
      message.disabled = true
      replacement.disabled = true
      for (const ctrl of tools.querySelectorAll('button')) ctrl.disabled = true
      try {
        await send('comment', payload)
        parent = ''
        suggest = false
        message.value = ''
        replacement.value = ''
        quote = ''
        offset = undefined
        b = undefined
        state = 'open'
        picked.textContent = ''
      } finally {
        posting = false
        message.disabled = false
        replacement.disabled = false
        for (const ctrl of tools.querySelectorAll('button')) ctrl.disabled = false
      }
      if (!paneLive(view.pane)) return
      draft()
      await draw()
      view.content.scrollTop = view.content.scrollHeight
    })
    message.onkeydown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Enter') return
      const sendKey = pref.enterNewline ? (e.ctrlKey || e.metaKey) : (!e.shiftKey || e.ctrlKey || e.metaKey)
      if (sendKey) {
        e.preventDefault()
        post.click()
      }
    }
    const mention = () => {
      // The popover takes focus. Keep the original range, including text to
      // its right, but never apply a stale pick to a new draft.
      const before = message.value
      const { selectionStart: start, selectionEnd: end } = message
      const from = start === end && /[@＠]$/.test(before.slice(0, start)) ? start - 1 : start
      const pick = (name: string) => {
        if (!paneLive(view.pane) || message.value !== before || posting || currentRole() < 2) return
        const suffix = /^\s/.test(before.slice(end)) ? '' : ' '
        message.setRangeText('@' + name + suffix, from, end, 'end')
        message.focus()
      }
      const options = [
        ...(data.people || []).map(u => item(avatar(u), u.name, () => pick(u.name))),
        ...cfg.agents
          .filter(
            a => a.owner && 'enabled' in a && a.enabled && a.pages?.includes(id) &&
              (('trigger' in a && a.trigger === 'mention') ||
                ('events' in a && Array.isArray(a.events) && a.events.includes('mention'))),
          )
          .map(a => item('bulb', a.name, () => pick(a.name), '运行代理')),
      ]
      pop(message, options.length ? options : sub('暂无其他协作者'), { above: true, width: 222 })
    }
    message.oninput = () => {
      const before = message.value.slice(0, message.selectionEnd ?? message.value.length)
      if (!S.team.public && /(?:^|[^A-Za-z0-9._%+-])[@＠]$/.test(before)) mention()
    }
    const reset = () => {
      if (posting) return
      parent = ''
      quote = ''
      offset = undefined
      replacement.value = ''
      b = undefined
      suggest = false
      picked.textContent = ''
      draft()
    }
    tools.replaceChildren()
    if (!S.team.public) tools.append(ib('at', '提及成员', mention))
    if (quote && !parent && !S.team.public)
      tools.append(
        quiet(suggest ? '改为评论' : '建议编辑', () => {
          if (posting) return
          suggest = !suggest
          draft()
        }),
      )
    if (parent || b) tools.append(quiet('取消引用', reset))
    tools.append(grow(), post)
    if (S.team.public || (parent && data.items?.some(c => c.id === parent && c.published)))
      view.bottom.append(sub('此讨论对持有当前公开链接的人可见。'))
    view.bottom.append(picked, replacement, message, tools)
  }
  async function apply(...[actionName, c, options]: DiscussionAction) {
    const key = c.id || '__batch__'
    if (busy.has(key) || !paneLive(view.pane) || S.team.ended || currentRole() < 2) return
    busy.add(key)
    try {
      await send(actionName, { page: id, id: c.id, ...options })
      if (!active()) return
      if (actionName === 'review') await S.team.refresh()
      if (paneLive(view.pane)) await draw()
    } finally {
      busy.delete(key)
    }
  }
  function entry(c: DiscussionEntry) {
    const p = livePage()
    const role = currentRole()
    const detached = c.offset === null && !c.parts
    const own = c.author === S.team.info.user.id
    const actions: HTMLButtonElement[] = []
    if (!c.deleted && own && role >= 2)
      actions.push(
        item('pen', '编辑评论', () =>
          promptText('编辑评论', c.body, (body: string) => apply('edit-comment', c, { body }), '内容', true),
        ),
      )
    if (!c.deleted && ((own && role >= 2) || role === 5))
      actions.push(
        item('trash', '删除评论', () =>
          confirmAction('删除评论？', '此操作会移除评论。', () => apply('delete-comment', c), '删除', true),
        ),
      )
    const container = div(
      'bl-entry' + (c.parent ? ' bl-reply' : ''),
      row(
        avatar({ id: c.author, name: c.name, kind: '', portrait: c.portrait ?? undefined }),
        flex(h('strong', '', c.name), sub(prettyTime(c.created, true))),
        actions.length
          ? ib('more', '评论操作', (_: unknown, t: HTMLElement) => pop(t, actions, { width: 180 }))
          : null,
        !c.parent && !c.deleted && !c.finalized && (!c.proposal || c.proposal.status === 'pending') &&
        p && (own || (!S.team.public && S.team.canEdit(p))) && role >= 2
          ? ib(c.resolved ? 'undo' : 'check', c.resolved ? '重新打开' : '解决讨论', async (_: unknown, el: HTMLButtonElement) => {
              if (busy.has(c.id)) return
              el.disabled = true
              try {
                await apply('resolve', c, { done: !c.resolved })
              } catch (e) {
                fail(e)
              } finally {
                el.disabled = false
              }
            })
          : null,
      ),
      c.published && !S.team.public ? badge('公开链接讨论') : null,
      c.quote && !detached
        ? btn(
            null,
            c.quote,
            () => p && jump(p, c, true),
            'bl-quote' + (c.proposal ? ' bl-before' : ''),
          )
        : null,
      c.quote && detached ? sub(c.quote === '受保护的内容' ? c.quote : '原选区已更新，请核对正文') : null,
      div('bl-text', c.body),
    )
    container.dataset.comment = c.id
    if (c.proposal && !detached) {
      const status = c.proposal.status
      container.append(div('bl-preview', c.proposal.text || '删除这段文字'))
      if (status !== 'pending') container.append(badge(status === 'accepted' ? '已接受' : '已拒绝'))
      else if (!c.resolved && p && !S.team.public && S.team.canEdit(p))
        container.append(
          row(
            c.offset === null ? null : button('接受', () => apply('review', c, { accept: true })),
            quiet('拒绝', () => apply('review', c, { accept: false })),
          ),
        )
    }
    if (!c.deleted && role >= 2) {
      const tools = row()
      for (const [key, value] of Object.entries(c.reactions || {}))
        tools.append(reactionButton(key, () => apply('reaction', c, { emoji: key }), value.count, value.mine))
      tools.append(
        ib('smile', '回应', (_: unknown, t: HTMLElement) =>
          pop(
            t,
            div(
              'bl-row',
              reactions.map((x) =>
                reactionButton(x, () => {
                  dismiss()
                  return apply('reaction', c, { emoji: x })
                }),
              ),
            ),
            { width: 304 },
          ),
        ),
      )
      const threadResolved = c.resolved || (c.parent && data.items?.some(x => x.id === c.parent && x.resolved))
      if (!threadResolved)
        tools.append(
          quiet('回复', () => {
            if (posting) return
            parent = c.parent || c.id
            quote = ''
            offset = undefined
            replacement.value = ''
            b = undefined
            suggest = false
            picked.textContent = '回复 ' + c.name
            draft()
            message.focus()
          }),
        )
      container.append(tools)
    }
    return container
  }
  function renderList() {
    const p = livePage()
    const role = currentRole()
    if (!paneLive(view.pane) || S.team.ended || !p || trashed(S.doc, p) || !role || editing()?.id !== id) {
      if (paneLive(view.pane)) hide()
      return
    }
    const items: DiscussionEntry[] = data.items || []
    if (!posting && parent && !items.some(x => x.id === parent && !x.parent && !x.resolved)) {
      parent = ''
      picked.textContent = ''
      draft()
    } else if (!posting && role !== drawnRole) {
      draft()
    }
    header.replaceChildren(
      ...[
        ['open', '进行中'],
        ['done', '已解决'],
      ].map(([key, txt]) =>
        button(
          txt,
          async () => {
            const prev = state
            state = key
            try {
              await draw()
            } catch (e) {
              if (state === key) state = prev
              throw e
            }
          },
          'btn small ' + (state === key ? 'active' : ''),
        ),
      ),
    )
    if (!S.team.public)
      header.append(
        grow(),
        chooser(
          [
            ['mentions', '提及与回复', { icon: 'at' }],
            ['comments', '全部评论', { icon: 'comment' }],
            ['all', '所有动态', { icon: 'inbox' }],
            ['off', '不关注', { icon: 'hidden' }],
          ],
          data.watch,
          (mode: string) => send('watch', { page: id, mode }),
          '通知我',
        ),
      )
    list.replaceChildren()
    const current = items.filter(x => !x.parent && !x.resolved)
    batch.replaceChildren()
    const pending = current.filter(x => x.proposal?.status === 'pending' && x.offset !== null)
    if (!S.team.public && S.team.canEdit(p) && pending.length > 1 && state === 'open') {
      const ids = pending.slice(0, 100).map(c => c.id)
      const decide = (accept: boolean) =>
        confirmAction(
          accept ? '接受这些建议？' : '拒绝这些建议？',
          '将处理 ' + ids.length + ' 条建议。' + (accept ? '如有原文变化或建议互相重叠，本次不写入。' : ''),
          () => apply('review', {}, { accept, ids }).catch(fail),
          '确认',
        )
      batch.append(
        sub(ids.length + ' 条待处理建议'),
        quiet('全部接受', () => decide(true)),
        quiet('全部拒绝', () => decide(false)),
      )
    }
    updateCounts(p, current)
    const replies = new Map<string, DiscussionEntry[]>()
    for (const item of items) {
      if (!item.parent) continue
      if (!replies.has(item.parent)) replies.set(item.parent, [])
      replies.get(item.parent)!.push(item)
    }
    for (const c of items.filter(x => !x.parent && !!x.resolved === (state === 'done'))) {
      list.append(entry(c))
      for (const reply of replies.get(c.id) || []) list.append(entry(reply))
    }
    if (!list.children.length)
      list.append(
        div(
          'bl-empty',
          icon('comment', 30),
          sub(state === 'done' ? '还没有解决的讨论' : '在这里开始第一条讨论'),
        ),
      )
  }
  let lastDraw = 0
  async function draw(shared?: DiscussionRead) {
    const cur = livePage()
    if (!paneLive(view.pane) || S.team.ended || !S.team.info.roles[id] || !cur || trashed(S.doc, cur) || editing()?.id !== id)
      return
    const request = ++lastDraw
    const discussion = shared ?? readDiscussion(id)
    if (!shared) void S.team.countCurrent(discussion)
    const result = await discussion.read
    const p = livePage()
    if (
      !paneLive(view.pane) ||
      request !== lastDraw ||
      S.team.ended ||
      S.team.access !== discussion.access ||
      !p ||
      trashed(S.doc, p) ||
      !S.team.info.roles[id] ||
      editing()?.id !== id
    )
      return
    data = result
    let pendingJump: DiscussionEntry | undefined
    if (focusId) {
      const target = result.items.find(c => c.id === focusId)
      const root = target?.parent ? result.items.find(item => item.id === target.parent) : target
      if (target?.resolved || root?.resolved) state = 'done'
      pendingJump = target?.quote ? target : root
    }
    renderList()
    if (pendingJump?.bid) jump(p, pendingJump)
    if (focusId) {
      list.querySelector('[data-comment="' + cssEscape(focusId) + '"]')?.scrollIntoView({ block: 'center' })
      focusId = ''
    }
  }
  view.content.append(header, batch, list)
  draft()
  const refreshEntry = {
    page: id,
    draw,
    redraw: () => {
      if (data.items) renderList()
    },
  }
  liveRefresh = refreshEntry
  view.pane.addEventListener('bl:closing', () => {
    if (liveRefresh === refreshEntry) liveRefresh = undefined
  })
  try {
    await draw()
  } catch (e) {
    if (paneLive(view.pane)) {
      list.replaceChildren(
        div('bl-empty', icon('comment', 30), sub('讨论加载失败'), button('重试', () => draw())),
      )
    }
    fail(e)
    return
  }
  if (currentRole() >= 2 && lastDraw === 1 && paneLive(view.pane)) (suggest ? replacement : message).focus()
}
