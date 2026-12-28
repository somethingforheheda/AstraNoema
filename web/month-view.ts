import type { DatabaseContext } from './database-types.js'
import type { Column, Page } from './types.js'
import { S, title } from './state.js'
import { cell, column, dayKey, plusDays, setCell } from './model.js'
import { btn, div, grow, ib, icon, item, L, pageIcon, pop, span, stop } from './ui.js'
import { calendarGrid, dateLabel, recordChange, weekLabels } from './properties.js'
import { monthWindow, moveSpan, readSpan, reserveLane, resizeSpan, spanValue } from './calendar-range.js'
import type { DisplaySpan, Edge, Segment, Span } from './calendar-range.js'

type CalendarCard = (ctx: DatabaseContext, page: Page, kind: 'calendar') => HTMLElement
type Entry = { page: Page; range: DisplaySpan }
type Placed = Entry & { part: Segment; lane: number }

function place(el: HTMLElement, part: Segment, lane: number) {
  el.style.gridRow = String(part.week + 2)
  el.style.gridColumn = (part.first % 7 + 1) + ' / span ' + (part.last - part.first + 1)
  el.style.setProperty('--lane', String(lane))
  el.classList.toggle('continues-before', !part.head)
  el.classList.toggle('continues-after', !part.tail)
}

function same(a: DisplaySpan | undefined, b: DisplaySpan | undefined) {
  return a?.start === b?.start && a?.end === b?.end && a?.invalidEnd === b?.invalidEnd
}

export function monthView(ctx: DatabaseContext, c: Column, month: Date, weekStart: number, card: CalendarCard) {
  const doc = S.doc, team = S.team
  if (!doc) return div('empty-state')
  const grid = div('calendar-grid', weekLabels(weekStart).map(label => div('calendar-week', label)))
  const days = calendarGrid(month, (d, key, other) => ({ d, key, other }), weekStart)
  const keys = days.map(d => d.key), segments = monthWindow(keys)
  const weeks = Array.from({ length: days.length / 7 }, () => ({ lanes: [] as number[], more: false }))
  const hidden = days.map(() => [] as Page[])
  const placed: Placed[] = []
  const today = dayKey()

  // In view order, with a stable lane throughout each week. Only visible
  // segments create card elements, including for long, overlapping ranges.
  for (const page of ctx.rows) {
    const range = readSpan(cell(doc, page, c))
    if (!range) continue
    for (const part of segments(range)) {
      const week = weeks[part.week]
      const lane = reserveLane(week.lanes, part)
      if (lane >= 0) placed.push({ page, range, part, lane })
      else {
        week.more = true
        for (let d = part.first; d <= part.last; d++) hidden[d].push(page)
      }
    }
  }

  const writable = (page: Page) => c.type === 'date' && !ctx.locked && !page.locked && !page.trash &&
    !ctx.db.trash && page.db === ctx.db.id && doc.pages[page.id] === page &&
    (!team || (!team.ended && team.access === ctx.access && team.canEdit(page) && !team.columnLocked(ctx, c)))
  const current = (page: Page, previous?: DisplaySpan) => !previous?.invalidEnd && grid.isConnected && S.doc === doc && S.team === team &&
    ctx.root.contains(grid) && doc.dbs[ctx.db.id] === ctx.db && column(ctx.db, c.id) === c &&
    ctx.v.layout === 'calendar' && writable(page) && same(readSpan(cell(doc, page, c)), previous)
  const save = (page: Page, previous: Span | undefined, next: Span) => {
    if (same(previous, next) || !current(page, previous)) return
    recordChange(ctx, page, false, () => setCell(doc, page, c, spanValue(next)))
  }

  const cells = days.map(({ d, key, other }, i) => {
    const add = !ctx.locked && !ctx.orderLocked && c.type === 'date' && !team?.columnLocked(ctx, c)
    const day = div('month-cell' + (other ? ' adjacent' : '') + (key === today ? ' current-day' : ''),
      div('date-number', add ? ib('plus', L('在此日期新建', 'New on this date'), () => ctx.add({ day: key }), 'tiny', 15) : null,
        grow(), span('', d.getDate() === 1 ? L((d.getMonth() + 1) + '月1日',
          d.toLocaleDateString('en', { month: 'short', day: 'numeric' })) : String(d.getDate()))))
    day.dataset.day = key
    const row = Math.floor(i / 7), week = weeks[row]
    day.style.gridColumn = String(i % 7 + 1)
    day.style.gridRow = String(row + 2)
    day.style.setProperty('--slots', String(week.lanes.length + Number(week.more)))
    if (hidden[i].length) day.append(btn(null, '+' + hidden[i].length + L(' 条', ' more'), (_e, anchor) => {
      pop(anchor, hidden[i].map(p => item(pageIcon(p), title(p), () => ctx.open(p))))
    }, 'btn small subtle calendar-more'))
    if (add) day.ondblclick = e => { if (e.target === day) ctx.add({ day: key }) }
    grid.append(day)
    return day
  })

  // Read actual cell boundaries, including the half-pixel rounding of grid
  // tracks. Geometry stays fixed during feedback, even across week breaks.
  function dayAt(x: number, y: number) {
    const bounds = grid.getBoundingClientRect()
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return ''
    let week = 0
    for (; week < weeks.length; week++) {
      const row = cells[week * 7].getBoundingClientRect()
      if (y < row.top) return ''
      if (y < row.bottom) break
    }
    if (week === weeks.length) return ''
    let col = 0
    while (col < 6 && x >= cells[col].getBoundingClientRect().right) col++
    return keys[week * 7 + col]
  }

  let preview: Span | undefined
  const ghosts: HTMLElement[] = []
  function clearPreview() {
    preview = undefined
    for (const ghost of ghosts) ghost.remove()
    ghosts.length = 0
    grid.querySelectorAll('.range-source').forEach(node => node.classList.remove('range-source'))
  }
  function show(page: Page, range: Span, lane: number) {
    if (same(preview, range)) return
    clearPreview()
    preview = range
    for (const node of grid.querySelectorAll<HTMLElement>('.record-calendar'))
      if (node.dataset.row === page.id) node.classList.add('range-source')
    for (const part of segments(range)) {
      const ghost = div('calendar-ghost', span('truncate', title(page)))
      ghost.setAttribute('aria-hidden', 'true')
      place(ghost, part, Math.min(lane, Math.max(0, weeks[part.week].lanes.length - 1)))
      ghosts.push(ghost)
      grid.append(ghost)
    }
  }

  function resize(entry: Placed, edge: Edge, handle: HTMLElement, e: PointerEvent) {
    const { page, range, lane } = entry
    if (e.button || !e.isPrimary || !current(page, range)) return
    stop(e)
    const id = e.pointerId
    handle.setPointerCapture(id)
    const events = new AbortController()
    const opts = { signal: events.signal, capture: true }
    const tip = span('calendar-resize-tip', '')
    tip.setAttribute('role', 'status')
    const finish = () => {
      events.abort()
      // The browser releases capture on pointerup/cancel. After Escape the
      // final click must still land on the grip, not open the card below it.
      grid.classList.remove('is-resizing')
      tip.remove()
      clearPreview()
    }
    const update = (ev: PointerEvent) => {
      const key = dayAt(ev.clientX, ev.clientY)
      if (!key) { clearPreview(); tip.hidden = true; return }
      const next = resizeSpan(range, edge, key)
      if (!same(preview, next)) {
        show(page, next, lane)
        const days = 1 + (Date.parse(next.end.slice(0, 10)) - Date.parse(next.start.slice(0, 10))) / 86400000
        tip.textContent = dateLabel(spanValue(next), c) + ' · ' + days + L(' 天', days === 1 ? ' day' : ' days')
        tip.hidden = false
      }
      tip.style.left = Math.max(6, Math.min(innerWidth - tip.offsetWidth - 6, ev.clientX + 14)) + 'px'
      tip.style.top = (ev.clientY > 54 ? ev.clientY - 41 : ev.clientY + 18) + 'px'
      return next
    }
    tip.hidden = true
    document.body.append(tip)
    grid.classList.add('is-resizing')
    window.addEventListener('pointermove', ev => {
      if (ev.pointerId !== id) return
      if (!current(page, range)) return finish()
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= 3 || preview) update(ev)
    }, opts)
    window.addEventListener('pointerup', ev => {
      if (ev.pointerId !== id) return
      stop(ev)
      const next = preview && current(page, range) ? update(ev) : undefined
      finish()
      if (next) save(page, range, next)
    }, opts)
    window.addEventListener('pointercancel', ev => { if (ev.pointerId === id) finish() }, opts)
    // The document gets lostpointercapture if a refresh removed the handle.
    window.addEventListener('lostpointercapture', ev => { if (ev.pointerId === id) finish() }, opts)
    window.addEventListener('blur', finish, opts)
    window.addEventListener('bl:end', finish, opts)
    window.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { stop(ev); ev.stopImmediatePropagation(); finish() }
    }, opts)
  }

  function grip(entry: Placed, edge: Edge) {
    const { page, range } = entry
    const start = edge === 'left'
    const handle = span('calendar-resize ' + edge)
    // Pointer capture re-enters the handle. Don't queue the card's original
    // date tooltip over the live date range that follows the pointer.
    handle.dataset.tip = ''
    const label = start ? L('调整开始日期', 'Resize start date') : L('调整结束日期', 'Resize end date')
    handle.setAttribute('aria-label', label + ' · ' + title(page))
    handle.setAttribute('role', 'slider')
    const value = (start ? range.start : range.end).slice(0, 10)
    const ordinal = (stamp: string) => String(Date.parse(stamp.slice(0, 10)) / 86400000)
    const min = resizeSpan(range, edge, '0000-01-01'), max = resizeSpan(range, edge, '9999-12-31')
    handle.setAttribute('aria-valuetext', value)
    handle.setAttribute('aria-valuenow', ordinal(value))
    handle.setAttribute('aria-valuemin', ordinal(start ? min.start : min.end))
    handle.setAttribute('aria-valuemax', ordinal(start ? max.start : max.end))
    handle.tabIndex = 0
    handle.onpointerdown = e => resize(entry, edge, handle, e)
    handle.onclick = handle.ondblclick = stop
    handle.onkeydown = e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      stop(e)
      const delta = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 7 : 1)
      const key = plusDays(delta, value)
      const parent = ctx.root.parentElement
      if (!key || !parent) return
      save(page, range, resizeSpan(range, edge, key))
      // recordChange remounts this database. Keep repeated arrow presses on
      // the same record and edge in this instance, not another linked view.
      if (!handle.isConnected && document.activeElement === document.body) {
        const id = CSS.escape(page.id)
        parent.querySelector<HTMLElement>('.record-calendar[data-row="' + id + '"] .calendar-resize.' + edge)?.focus({ preventScroll: true })
      }
    }
    return handle
  }

  // Native centre drag retains the original day under the pointer. Grabbing
  // the middle of a week-long card should not jump the first day to the cursor.
  let move: (Entry & { anchor: string; lane: number }) | undefined
  for (const entry of placed) {
    const { page, part, lane, range } = entry
    const node = card(ctx, page, 'calendar')
    place(node, part, lane)
    // The same row can have multiple visible pieces. A new month's grid
    // should not reuse the geometry of last month's overlapping days.
    node.dataset.calendarSegment = page.id + '/' + keys[0] + '/' + part.week
    node.dataset.start = keys[part.first]
    node.dataset.end = keys[part.last]
    node.dataset.tip = range.invalidEnd ? L('结束日期无效，请打开记录修正', 'Open this record to correct its end date') : dateLabel(spanValue(range), c)
    if (range.invalidEnd) node.prepend(icon('alert', 14))
    if (!range.invalidEnd && writable(page)) {
      if (part.head) node.prepend(grip(entry, 'left'))
      if (part.tail) node.append(grip(entry, 'right'))
      let anchor = ''
      node.addEventListener('pointerdown', ev => { anchor = dayAt(ev.clientX, ev.clientY) })
      node.addEventListener('dragstart', ev => {
        if (grid.classList.contains('is-resizing') || !current(page, range)) {
          stop(ev); S.drag = null; return
        }
        move = { page, range, lane, anchor: anchor || keys[part.first] }
      })
      node.addEventListener('dragend', () => { move = undefined; clearPreview() })
    } else node.draggable = false
    grid.append(node)
  }
  const drag = (ev: DragEvent) => {
    const data = S.drag
    if (data?.type !== 'dbrow' || data.db !== ctx.db.id || !data.row) return
    stop(ev)
    const key = dayAt(ev.clientX, ev.clientY), page = doc.pages[data.row]
    const source = move?.page.id === data.row ? move : undefined
    const before = source ? source.range : page && readSpan(cell(doc, page, c))
    if (!key || !page || !current(page, before)) return clearPreview()
    const next = before ? moveSpan(before, source?.anchor || before.start.slice(0, 10), key) : { start: key, end: key }
    if (ev.type === 'drop') {
      S.drag = null
      move = undefined
      clearPreview()
      save(page, before, next)
    } else show(page, next, source?.lane || 0)
  }
  grid.addEventListener('dragover', drag, true)
  grid.addEventListener('drop', drag, true)
  grid.addEventListener('dragleave', e => {
    if (!(e.relatedTarget instanceof Node && grid.contains(e.relatedTarget))) clearPreview()
  })
  return grid
}
