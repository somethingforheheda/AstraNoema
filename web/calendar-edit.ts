import type { DatabaseContext } from './database-types.js'
import type { Column, NotebookDoc, Page } from './types.js'
import type { DisplaySpan, Edge, Span } from './calendar-range.js'
import { readSpan, resizeSpan, spanValue } from './calendar-range.js'
import { cell, plusDays, setCell, viewDateColumn } from './model.js'
import { recordChange } from './properties.js'
import { S, title } from './state.js'
import { L, span, stop } from './ui.js'

export function sameSpan(a: DisplaySpan | undefined, b: DisplaySpan | undefined) {
  return a?.start === b?.start && a?.end === b?.end && a?.invalidEnd === b?.invalidEnd
}

// A drag belongs to one mounted view, one permission snapshot and one source
// value. Never apply its old geometry to a replacement view or a newer edit.
export function dateEditor(ctx: DatabaseContext, doc: NotebookDoc, c: Column, grid: HTMLElement) {
  const team = S.team, view = ctx.v, layout = view.layout
  const writable = (page: Page) => c.type === 'date' && !ctx.locked && !page.locked && !page.trash &&
    !ctx.db.trash && page.db === ctx.db.id && doc.pages[page.id] === page &&
    (!team || (!team.ended && team.access === ctx.access && team.canEdit(page) && !team.columnLocked(ctx, c)))
  const current = (page: Page, previous?: DisplaySpan) => !previous?.invalidEnd && grid.isConnected &&
    S.doc === doc && S.team === team && ctx.root.contains(grid) && doc.dbs[ctx.db.id] === ctx.db &&
    ctx.v === view && view.layout === layout && viewDateColumn(ctx.db, view) === c &&
    writable(page) && sameSpan(readSpan(cell(doc, page, c)), previous)
  const save = (page: Page, previous: DisplaySpan | undefined, next: Span) => {
    if (sameSpan(previous, next) || !current(page, previous)) return
    recordChange(ctx, page, false, () => setCell(doc, page, c, spanValue(next)), 'date')
  }
  return { writable, current, save }
}

// Both layouts share the same keyboard increments and overnight limits.
// Pointer previews stay local because the two grids have different geometry.
export function dateHandle(
  ctx: DatabaseContext, page: Page, range: Span, edge: Edge, cls: 'calendar-resize' | 'time-handle',
  save: (page: Page, previous: DisplaySpan, next: Span) => void,
) {
  const start = edge === 'left'
  const handle = span(cls + ' ' + edge)
  handle.dataset.tip = ''
  handle.tabIndex = 0
  handle.draggable = false
  handle.onclick = handle.ondblclick = handle.ondragstart = stop
  const label = start ? L('调整开始日期', 'Resize start date') : L('调整结束日期', 'Resize end date')
  handle.setAttribute('aria-label', label + ' · ' + title(page))
  handle.setAttribute('role', 'slider')
  handle.setAttribute('aria-orientation', 'horizontal')
  const value = (start ? range.start : range.end).slice(0, 10)
  const ordinal = (stamp: string) => String(Date.parse(stamp.slice(0, 10)) / 86400000)
  const min = resizeSpan(range, edge, '0000-01-01'), max = resizeSpan(range, edge, '9999-12-31')
  handle.setAttribute('aria-valuetext', value)
  handle.setAttribute('aria-valuenow', ordinal(value))
  handle.setAttribute('aria-valuemin', ordinal(start ? min.start : min.end))
  handle.setAttribute('aria-valuemax', ordinal(start ? max.start : max.end))
  handle.onkeydown = e => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return
    const direction = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 :
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0
    if (!direction) return
    stop(e)
    const key = plusDays(direction * (e.shiftKey ? 7 : 1), value)
    const parent = ctx.root.parentElement
    if (!key || !parent) return
    const focused = document.activeElement === handle
    save(page, range, resizeSpan(range, edge, key))
    if (!focused || handle.isConnected || document.activeElement !== document.body) return
    // A record can also appear in another linked view. Restore focus only
    // in the remounted instance which received this key.
    const root = parent.querySelector<HTMLElement>('.database[data-block="' + CSS.escape(ctx.b.id) +
      '"][data-db="' + CSS.escape(ctx.db.id) + '"]')
    const row = (cls === 'time-handle' ? '.time-row' : '.record-calendar') + '[data-row="' + CSS.escape(page.id) + '"]'
    const restore = () => {
      if (!root?.isConnected || document.activeElement !== document.body) return
      const target = root.querySelector<HTMLElement>(row + ' .' + cls + '.' + edge) ||
        root.querySelector<HTMLElement>(row + (cls === 'time-handle' ? ' .time-name' : '')) || root
      target.focus({ preventScroll: true })
    }
    // The virtual timeline restores its previous scroll window in the next
    // frame. Until then the newly mounted database contains its first rows.
    if (root?.querySelector('.timeline-vscroll')) requestAnimationFrame(restore)
    else restore()
  }
  return handle
}

export function captureDateResize(
  handle: HTMLElement, start: PointerEvent, valid: () => boolean,
  preview: (event: PointerEvent) => Span | undefined, cleanup: () => void, save: (span: Span) => void,
) {
  const id = start.pointerId
  stop(start)
  handle.setPointerCapture(id)
  const events = new AbortController()
  const opts = { signal: events.signal, capture: true }
  let moved = false
  const finish = () => {
    events.abort()
    // Keep capture until release after Escape so the click cannot open a card.
    cleanup()
  }
  window.addEventListener('pointermove', ev => {
    if (ev.pointerId !== id) return
    if (!handle.isConnected || !valid()) return finish()
    moved ||= Math.hypot(ev.clientX - start.clientX, ev.clientY - start.clientY) >= 3
    if (moved) preview(ev)
  }, opts)
  window.addEventListener('pointerup', ev => {
    if (ev.pointerId !== id) return
    stop(ev)
    const next = moved && handle.isConnected && valid() ? preview(ev) : undefined
    finish()
    if (next) save(next)
  }, opts)
  const cancel = (ev: PointerEvent) => { if (ev.pointerId === id) finish() }
  window.addEventListener('pointercancel', cancel, opts)
  window.addEventListener('lostpointercapture', cancel, opts)
  window.addEventListener('blur', finish, opts)
  window.addEventListener('bl:end', finish, opts)
  window.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { stop(ev); ev.stopImmediatePropagation(); finish() }
  }, opts)
}
