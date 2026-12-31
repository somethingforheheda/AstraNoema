import type { DatabaseContext } from './database-types.js'
import type { Column, NotebookDoc, Page } from './types.js'
import type { DisplaySpan, Edge, Span } from './calendar-range.js'
import { captureDateResize, dateEditor, dateHandle } from './calendar-edit.js'
import { moveSpan, readSpan, resizeSpan } from './calendar-range.js'
import { cell, clamp, column, matches, plusDays } from './model.js'
import { dateLabel } from './properties.js'
import { S, title } from './state.js'
import { btn, div, h, icon, L, pageIcon, span, stop } from './ui.js'

export function timelineRows(
  ctx: DatabaseContext, doc: NotebookDoc, c: Column, root: HTMLElement, days: string[], today: number,
) {
  const { writable, current, save } = dateEditor(ctx, doc, c, root)
  const first = days[0], last = days[days.length - 1]
  const firstTime = Date.parse(first)
  const index = (value: string) => clamp((Date.parse(value.slice(0, 10)) - firstTime) / 86400000, 0, days.length - 1)
  const place = (bar: HTMLElement, range: Span) => {
    bar.style.gridColumn = (index(range.start) + 2) + ' / ' + (index(range.end) + 3)
  }
  const dayAt = (track: HTMLElement, ev: MouseEvent) => {
    const r = track.getBoundingClientRect()
    if (!r.width || ev.clientX < r.left || ev.clientX >= r.right) return ''
    return days[Math.floor((ev.clientX - r.left) * days.length / r.width)]
  }

  // The track and the bar are CSS grid siblings. Both are valid destinations.
  // Native drop events round their coordinates to pixels. Measure distance
  // from the original press before rounding, including horizontal scrolling.
  const columnAt = (track: HTMLElement, ev: MouseEvent) => {
    const rect = track.getBoundingClientRect()
    return (ev.clientX - rect.left) * days.length / rect.width
  }
  let move: { page: Page; range: DisplaySpan; anchor: number } | undefined
  const drop = (ev: DragEvent) => {
    const data = S.drag
    if (data?.type !== 'dbrow' || data.db !== ctx.db.id || !data.row) return
    const hit = ev.target instanceof Element && ev.target.closest('.time-track,.time-entry')
    if (!hit) return
    const track = hit.closest('.time-row')?.querySelector<HTMLElement>('.time-track')
    if (!track) return
    const page = doc.pages[data.row], source = move?.page.id === data.row ? move : undefined
    const key = dayAt(track, ev)
    const before = source ? source.range : page && readSpan(cell(doc, page, c))
    if (!page || !key || !current(page, before)) return
    stop(ev)
    if (ev.type !== 'drop') return
    S.drag = null
    move = undefined
    const start = before?.start.slice(0, 10)
    const target = source && start ? plusDays(Math.round(columnAt(track, ev) - source.anchor), start) : key
    if (target) save(page, before, before && start ? moveSpan(before, start, target) : { start: key, end: key })
  }
  if (!ctx.locked) {
    root.addEventListener('dragover', drop)
    root.addEventListener('drop', drop)
  }

  return (page: Page) => {
    const raw = cell(doc, page, c), range = readSpan(raw)
    const row = div('time-row', btn(pageIcon(page, 16), title(page), () => ctx.open(page), 'time-name'))
    row.dataset.row = page.id
    const color = ctx.v.colors?.find(f => matches(doc, page, column(ctx.db, f.col), f))
    if (color) row.classList.add('tinted', 'color-' + color.color)
    const track = div('time-track')
    track.style.gridColumn = '2 / ' + (days.length + 2)
    track.onclick = ev => {
      if (ev.target !== track || !current(page, range)) return
      const key = dayAt(track, ev)
      if (key) save(page, range, range ? moveSpan(range, range.start.slice(0, 10), key) : { start: key, end: key })
    }
    if (today >= 0) {
      const line = div('time-today-line')
      line.style.left = today / days.length * 100 + '%'
      track.append(line)
    }
    row.append(track)
    if (!range) return row
    const bar = h('div', {
      class: 'time-entry', role: 'button', tabindex: 0, 'data-tip': range.invalidEnd
        ? L('结束日期无效，请打开记录修正', 'Open this record to correct its end date') : dateLabel(raw, c),
      onclick: (ev: MouseEvent) => {
        if (!(ev.target instanceof Element && ev.target.closest('.time-handle'))) ctx.open(page)
      },
      onkeydown: (ev: KeyboardEvent) => {
        if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) {
          stop(ev)
          ctx.open(page)
        }
      },
    }, span('truncate', title(page)))
    if (range.invalidEnd) bar.prepend(icon('alert', 14))
    place(bar, range)
    row.append(bar)
    if (!writable(page) || range.invalidEnd) return row

    ctx.drag(page, bar)
    let anchor: number | undefined
    bar.addEventListener('pointerdown', ev => { anchor = columnAt(track, ev) })
    bar.addEventListener('dragstart', ev => {
      if (root.classList.contains('is-resizing') || !current(page, range)) { stop(ev); S.drag = null; return }
      move = { page, range, anchor: anchor ?? columnAt(track, ev) }
    })
    bar.addEventListener('dragend', () => { move = undefined; anchor = undefined })

    const grip = (edge: Edge) => {
      const handle = dateHandle(ctx, page, range, edge, 'time-handle', save)
      handle.onpointerdown = e => {
        if (e.button !== 0 || !e.isPrimary || !current(page, range)) return
        const start = columnAt(track, e)
        const endpoint = edge === 'left' ? range.start : range.end
        const tip = span('timeline-resize-tip', '')
        tip.hidden = true
        bar.append(tip)
        root.classList.add('is-resizing')
        const preview = (ev: PointerEvent) => {
          const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.time-track,.time-entry')
          if (!under || !root.contains(under) || !dayAt(track, ev)) {
            place(bar, range)
            tip.hidden = true
            return
          }
          const delta = Math.round(columnAt(track, ev) - start)
          const day = plusDays(delta, endpoint.slice(0, 10))
          if (!day) return
          const next = resizeSpan(range, edge, day)
          place(bar, next)
          tip.hidden = false
          tip.textContent = next.start.slice(0, 10) + ' → ' + next.end.slice(0, 10)
          return next
        }
        captureDateResize(handle, e, () => current(page, range), preview, () => {
          root.classList.remove('is-resizing')
          tip.remove()
          place(bar, range)
        }, next => save(page, range, next))
      }
      return handle
    }
    if (range.start.slice(0, 10) >= first) bar.prepend(grip('left'))
    if (range.end.slice(0, 10) <= last) bar.append(grip('right'))
    return row
  }
}
