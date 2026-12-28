import type { DatabaseContext } from './database-types.js'
import type { Column, NotebookDoc, Page } from './types.js'
import type { DisplaySpan, Span } from './calendar-range.js'
import { readSpan, spanValue } from './calendar-range.js'
import { cell, setCell, viewDateColumn } from './model.js'
import { recordChange } from './properties.js'
import { S } from './state.js'
import { stop } from './ui.js'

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
    recordChange(ctx, page, false, () => setCell(doc, page, c, spanValue(next)))
  }
  return { writable, current, save }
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
