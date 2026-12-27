import type {Column, Database, NotebookDoc, Page, View} from './types.js'
import {calculate, calculateColumn, cell, getCachedColumnAggregate, setCachedColumnAggregate} from './model.js'
import {btn, div, span} from './ui.js'
import {aggLabel, calcMenu, formatNumber} from './properties.js'

export const SUMMARY_FOOTER_HEIGHT = 40
export const SUMMARY_GROUP_HEIGHT = 34
export const SUMMARY_DEFER_THRESHOLD = 4000
export const SUMMARY_CHUNK_SIZE = 400
export const SUMMARY_FRAME_BUDGET_MS = 3.5

const NUMERIC_FORMAT_MODES = new Set(['sum', 'avg', 'median', 'min', 'max', 'range'])

export interface SummaryColumnMetrics {
  count: number
  gutterWidth: number
  tailWidth: number
  frozenCount: number
  frozenWidth: number
  widths: number[]
  lefts: number[]
  totalWidth: number
}

export interface VisibleSummaryColumns {
  mountedIndices: readonly number[]
}

export interface SummaryItem {
  kind: 'summary'
  key: string
  groupKey: string
  rows: Page[]
}

export interface SummaryContext {
  db: Database
  v: View
  cols: readonly Column[]
  configLocked: boolean
}

export interface SummaryFooterEntry {
  el: HTMLDivElement
  item: SummaryItem
  colMap: Map<number, HTMLElement>
  hasCalc: true
}

export interface SummaryMountEntry {
  el: HTMLDivElement
  itemKey: string
  item: SummaryItem
  colMap: Map<number, HTMLElement>
}

export interface PatchableSummaryEntry {
  item: {
    kind: string
    rows?: Page[]
  }
  colMap?: Map<number, HTMLElement> | null
}

export type PositionColumnFn = (el: HTMLElement, metrics: SummaryColumnMetrics, colIndex: number) => void

export function getColumnCalcMode(view: Pick<View, 'calc'> | null | undefined, colId: string): string | null {
  const mode = view?.calc?.[colId]
  if (!mode || mode === 'none') return null
  return mode
}

export function hasActiveSummary(
  cols: readonly Pick<Column, 'id'>[],
  view: Pick<View, 'calc'> | null | undefined,
): boolean {
  for (let i = 0; i < cols.length; i++) {
    if (getColumnCalcMode(view, cols[i].id) !== null) return true
  }
  return false
}

export function summaryFooterHeight(footer: {hasCalc?: boolean} | null | undefined): number {
  return footer?.hasCalc ? SUMMARY_FOOTER_HEIGHT : 0
}

export function formatSummaryValue(value: unknown, mode: string, col: Column): string {
  if (typeof value === 'number') {
    return formatNumber(value, NUMERIC_FORMAT_MODES.has(mode) ? col : null)
  }
  return String(value ?? '')
}

export function computeMountedSummaryColumns(
  visibleCols: VisibleSummaryColumns,
  metrics: SummaryColumnMetrics,
  cols: readonly Pick<Column, 'id'>[],
  view: Pick<View, 'calc'> | null | undefined,
): number[] {
  const mounted: number[] = []
  for (let i = 0; i < visibleCols.mountedIndices.length; i++) {
    const x = visibleCols.mountedIndices[i]
    const col = cols[x]
    if (!col) continue
    if (x < metrics.frozenCount || getColumnCalcMode(view, col.id) !== null) {
      mounted.push(x)
    }
  }
  return mounted
}

function createFrozenSpacer(col: Column, colIndex: number): HTMLDivElement {
  const spacer = div('db-vcell db-vsummary-spacer') as HTMLDivElement
  spacer.setAttribute('aria-hidden', 'true')
  spacer.dataset.col = col.id
  spacer.dataset.colIdx = String(colIndex)
  spacer.dataset.calcMode = ''
  return spacer
}

function appendGutter(rowEl: HTMLElement, gutterWidth: number): void {
  if (!gutterWidth) return
  const gutter = div('db-v-gutter frozen') as HTMLDivElement
  gutter.style.width = gutterWidth + 'px'
  rowEl.append(gutter)
}

/**
 * Single-responsibility manager for table column calculations and summary row rendering.
 * Owns active summary detection, chunked async aggregation scheduling, frozen-column
 * alignment spacers, sticky footer creation, and in-place summary cell patching.
 */
export class TableSummaryManager {
  private token = 0
  private readonly frames = new Set<number>()
  private destroyed = false
  private readonly positionColumn: PositionColumnFn

  constructor(positionColumn: PositionColumnFn) {
    this.positionColumn = positionColumn
  }

  cancelPending(): void {
    this.token++
    for (const fid of this.frames) cancelAnimationFrame(fid)
    this.frames.clear()
  }

  destroy(): void {
    this.destroyed = true
    this.cancelPending()
  }

  createFooter(item: SummaryItem, metrics: SummaryColumnMetrics): SummaryFooterEntry {
    const el = div('db-vsummary db-vfooter has-calc') as HTMLDivElement
    el.setAttribute('role', 'row')
    appendGutter(el, metrics.gutterWidth)
    return {el, item, colMap: new Map(), hasCalc: true}
  }

  createGroupSummary(
    item: SummaryItem,
    ctx: SummaryContext,
    doc: NotebookDoc,
    metrics: SummaryColumnMetrics,
    visibleCols: VisibleSummaryColumns,
  ): SummaryMountEntry {
    const el = div('db-vitem db-vsummary') as HTMLDivElement
    el.setAttribute('role', 'row')
    const colMap = new Map<number, HTMLElement>()
    appendGutter(el, metrics.gutterWidth)
    this.syncCells(el, colMap, item, ctx, doc, metrics, visibleCols)
    return {el, itemKey: item.key, item, colMap}
  }

  syncFooter(
    footer: SummaryFooterEntry | null,
    ctx: SummaryContext,
    doc: NotebookDoc,
    metrics: SummaryColumnMetrics,
    visibleCols: VisibleSummaryColumns,
  ): void {
    if (!footer) return
    footer.el.style.width = metrics.totalWidth + 'px'
    this.syncCells(footer.el, footer.colMap, footer.item, ctx, doc, metrics, visibleCols)
  }

  repositionFooter(footer: SummaryFooterEntry | null, metrics: SummaryColumnMetrics): void {
    if (!footer) return
    footer.el.style.width = metrics.totalWidth + 'px'
    for (const [ci, node] of footer.colMap) {
      this.positionColumn(node, metrics, ci)
    }
  }

  syncCells(
    el: HTMLElement,
    colMap: Map<number, HTMLElement>,
    item: SummaryItem,
    ctx: SummaryContext,
    doc: NotebookDoc,
    metrics: SummaryColumnMetrics,
    visibleCols: VisibleSummaryColumns,
  ): void {
    const visible = computeMountedSummaryColumns(visibleCols, metrics, ctx.cols, ctx.v)
    const wanted = new Set(visible)
    for (const [x, node] of colMap) {
      if (!wanted.has(x)) {
        node.remove()
        colMap.delete(x)
        continue
      }
      const col = ctx.cols[x]
      const expectedMode = col ? (getColumnCalcMode(ctx.v, col.id) ?? '') : ''
      if (!col || node.dataset.col !== col.id || (node.dataset.calcMode ?? '') !== expectedMode) {
        const replacement = expectedMode
          ? this.buildCell(doc, ctx, col, x, item.rows, expectedMode)
          : createFrozenSpacer(col, x)
        this.positionColumn(replacement, metrics, x)
        node.replaceWith(replacement)
        colMap.set(x, replacement)
      } else {
        this.positionColumn(node, metrics, x)
      }
    }
    for (let i = 0; i < visible.length; i++) {
      const x = visible[i]
      if (colMap.has(x)) continue
      const col = ctx.cols[x]
      if (!col) continue
      const mode = getColumnCalcMode(ctx.v, col.id)
      const node = mode ? this.buildCell(doc, ctx, col, x, item.rows, mode) : createFrozenSpacer(col, x)
      this.positionColumn(node, metrics, x)
      colMap.set(x, node)
      el.append(node)
    }
  }

  buildCell(
    doc: NotebookDoc,
    ctx: SummaryContext,
    col: Column,
    colIndex: number,
    rows: Page[],
    mode: string,
  ): HTMLButtonElement {
    const lbl = aggLabel(mode)
    let val: unknown = null
    let deferred = false
    if (rows.length > SUMMARY_DEFER_THRESHOLD) {
      const cached = getCachedColumnAggregate(ctx.db, rows, col, mode)
      if (cached.hit) val = cached.value
      else deferred = true
    } else {
      val = calculateColumn(doc, ctx.db, rows, col, mode)
    }
    const valEl = span('agg-value', deferred ? '…' : formatSummaryValue(val, mode, col)) as HTMLSpanElement
    const el = btn(
      null,
      [span('agg-label', lbl), valEl],
      (_e: Event, target: HTMLElement) => calcMenu(ctx, col, target),
      'calc-cell db-vcell',
    ) as HTMLButtonElement
    el.dataset.col = col.id
    el.dataset.colIdx = String(colIndex)
    el.dataset.calcMode = mode
    el.disabled = ctx.configLocked
    el.setAttribute('aria-label', col.name + ' · ' + lbl + ' ' + (valEl.textContent ?? ''))
    valEl.setAttribute('aria-live', 'polite')
    if (deferred) this.scheduleCalc(doc, ctx.db, valEl, col, mode, rows)
    return el
  }

  patchSummaryEntries(
    entries: Iterable<PatchableSummaryEntry>,
    changedColIndices: ReadonlySet<number>,
    ctx: SummaryContext,
    doc: NotebookDoc,
    metrics: SummaryColumnMetrics,
  ): void {
    for (const entry of entries) {
      if (entry.item.kind !== 'summary' || !entry.colMap || !entry.item.rows) continue
      for (const x of changedColIndices) {
        const col = ctx.cols[x]
        if (!col) continue
        const mode = getColumnCalcMode(ctx.v, col.id)
        if (!mode) continue
        const oldNode = entry.colMap.get(x)
        if (!oldNode) continue
        const fresh = this.buildCell(doc, ctx, col, x, entry.item.rows, mode)
        this.positionColumn(fresh, metrics, x)
        oldNode.replaceWith(fresh)
        entry.colMap.set(x, fresh)
      }
    }
  }

  private scheduleCalc(
    doc: NotebookDoc,
    db: Database,
    valEl: HTMLElement,
    col: Column,
    mode: string,
    rows: Page[],
  ): void {
    const token = this.token
    const vals = new Array<unknown>(rows.length)
    let cursor = 0
    const step = (): void => {
      if (this.destroyed || this.token !== token || !valEl.isConnected) return
      const t0 = performance.now()
      while (cursor < rows.length && performance.now() - t0 < SUMMARY_FRAME_BUDGET_MS) {
        const end = Math.min(rows.length, cursor + SUMMARY_CHUNK_SIZE)
        for (; cursor < end; cursor++) vals[cursor] = cell(doc, rows[cursor], col)
      }
      if (cursor < rows.length) {
        const fid = requestAnimationFrame(() => {
          this.frames.delete(fid)
          step()
        })
        this.frames.add(fid)
        return
      }
      const res = calculate(vals, mode)
      setCachedColumnAggregate(db, rows, col, mode, res)
      if (!this.destroyed && this.token === token && valEl.isConnected) {
        const formatted = formatSummaryValue(res, mode, col)
        valEl.textContent = formatted
        valEl.parentElement?.setAttribute('aria-label', col.name + ' · ' + aggLabel(mode) + ' ' + formatted)
      }
    }
    const fid = requestAnimationFrame(() => {
      this.frames.delete(fid)
      step()
    })
    this.frames.add(fid)
  }
}
