import type {Block, Column, Database, NotebookDoc, Page} from './types.js'
import {SelectionModel} from './db-interact.js'

export interface CellCoord {
  row: number
  col: number
}

export interface CellRect {
  top: number
  bottom: number
  left: number
  right: number
}

export interface CellSelectionModel {
  active: CellCoord | null
  anchor: CellCoord | null
  ranges: CellRect[]
  clear(): void
  selectSingle(row: number, col: number): void
  extendTo(row: number, col: number): void
  addRange(row: number, col: number): void
  selectAll(rowCount: number, colCount: number): void
  primaryRange(): CellRect | null
  contains(row: number, col: number): boolean
  isActive(row: number, col: number): boolean
  clampToBounds(rowCount: number, colCount: number): void
  allSelectedCells(): CellCoord[]
}

export interface ActiveCellAnchor {
  p: string
  c: string
}

export interface ActiveCell {
  block: string
  p: string
  c: string
  anchor?: ActiveCellAnchor
}

export type SelectionBounds = readonly [left: number, right: number, top: number, bottom: number]

export interface SelectionAxes {
  readonly rows: readonly Pick<Page, 'id'>[]
  readonly cols: readonly Pick<Column, 'id'>[]
}

export type FillDragAxis = 'vertical' | 'horizontal' | null

export interface FillDragTargetResult {
  axis: FillDragAxis
  target: CellRect
}

export interface RowSelectionSyncSummary {
  picked: Page[]
  available: Page[]
  allChecked: boolean
  indeterminate: boolean
}

export interface CoveredCellState {
  peekId: string | null
  peekLeaving: boolean
  hasPop: boolean
  isModal: boolean
  hasPickLayer: boolean
}

export interface DatabaseSelectionContext {
  p: Page
  b: Pick<Block, 'id'>
  db: Database
  root: HTMLElement
  cols: Column[]
  rows: Page[]
  drawn: Page[]
  drawnIndex: Map<string, number>
  locked: boolean
  configLocked: boolean
  orderLocked?: boolean
  v: {layout: string}
  last?: Page
  lastIndex?: number
  shiftSelecting?: boolean
  open(record: Page, options?: {mode?: string; focus?: boolean}): unknown
  select(record: Page): void
}

export type BulkBarClickHandler = (event: Event, target: HTMLElement) => void

export interface AnchorRect {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface BulkBarUI {
  div(cls?: string, ...kids: (Node | string | null | undefined)[]): HTMLElement
  span(cls?: string, ...kids: (Node | string | null | undefined)[]): HTMLElement
  btn(
    iconName: string | Node | null,
    text?: string | Node | (Node | string)[] | null,
    fn?: BulkBarClickHandler,
    cls?: string,
    tooltip?: string,
    size?: number,
  ): HTMLButtonElement
  ib(
    iconName: string | Node,
    tooltip: string,
    fn?: BulkBarClickHandler,
    cls?: string,
    size?: number,
  ): HTMLButtonElement
  label(text: string): HTMLElement
  item(iconName: string | Node, text: string, fn: () => void): HTMLElement
  pop(anchor: AnchorRect, children: (HTMLElement | HTMLElement[] | null)[]): unknown
  pos(target: HTMLElement): AnchorRect
  typeIcon(col: Column): SVGSVGElement
}

export interface SelectionHost<Ctx extends DatabaseSelectionContext = DatabaseSelectionContext> {
  getDoc(): NotebookDoc | null
  getContext(blockId: string): Ctx | undefined
  getRowSelectionMap(): Map<string, Set<string>>
  getActiveCell(): ActiveCell | null
  setActiveCell(cell: ActiveCell | null): void
  getPeekId(): string | null
  hasPop(): boolean
  isModal(): boolean
  isPublicTeam(): boolean
  canEditPage(page: Page): boolean
  canRestorePage(page: Page): boolean
  isReadOnlyType(type: string): boolean
  isColumnLocked(ctx: Ctx, col: Column): boolean
  titleOf(page: Page): string
  displayCell(doc: NotebookDoc, page: Page, col: Column): string
  formatTsv(rows: readonly (readonly string[])[]): string
  ancestorsOf(doc: NotebookDoc, parentId: string | null): readonly Page[]
  copyPageRow(doc: NotebookDoc, page: Page, patch: {title: string; locked: boolean}): Page
  moveOrder(order: string[], id: string, targetId: string, after: boolean): void
  invalidateDb(db: Database): void
  trashPageRow(doc: NotebookDoc, page: Page): void
  recordChange(ctx: Ctx, row: Page | null, orderChanged: boolean, fn: () => void): void
  changeRecords(ctx: Ctx, rows: ReadonlySet<Page>, apply: () => void): boolean
  undo(): void
  copyText(text: string): void
  toast(message: string, actionLabel?: string, action?: () => void): void
  L(zh: string, en?: string): string
  editPropertyBulk(ctx: Ctx, rows: Page[], col: Column, anchor: AnchorRect): void
  onAttachFillHandle(cellEl: HTMLElement, ctx: Ctx): void
  onMobileSelectionModeChange(blockId: string): void
  ui: BulkBarUI
}

const EMPTY_BOUNDS: SelectionBounds = [-1, -1, -1, -1]

function targetToElement(target: EventTarget | null | undefined): Element | null {
  if (typeof Element !== 'undefined' && target instanceof Element) return target
  if (typeof Node !== 'undefined' && target instanceof Node) return target.parentElement
  return null
}

function sameIdOrder(a: readonly {readonly id: string}[], b: readonly {readonly id: string}[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id) return false
  }
  return true
}

/**
 * Numeric ranges are meaningful only in the view and order they came from.
 * A redraw may retain the same record, but move it to a different position.
 */
export function reconcileRange(
  sel: CellSelectionModel,
  active: ActiveCell | null,
  previous: SelectionAxes | null,
  rows: readonly Pick<Page, 'id'>[],
  cols: readonly Pick<Column, 'id'>[],
  rowIndex: ReadonlyMap<string, number>,
): ActiveCell | null {
  if (!active) {
    sel.clear()
    return null
  }
  const position = sel.active?.row
  const row = position != null && rows[position]?.id === active.p ? position : rowIndex.get(active.p)
  const col = cols.findIndex((c) => c.id === active.c)
  if (row === undefined || col < 0) {
    sel.clear()
    return null
  }
  if (!previous || !sel.isActive(row, col) || !sameIdOrder(previous.rows, rows) || !sameIdOrder(previous.cols, cols)) {
    sel.selectSingle(row, col)
    return {block: active.block, p: active.p, c: active.c}
  }
  return active
}

export function getDrawnRowIndex(
  drawn: readonly Pick<Page, 'id'>[] | undefined,
  drawnIndex: ReadonlyMap<string, number> | undefined,
  rowId: string | undefined,
): number {
  if (!rowId) return -1
  if (drawnIndex) {
    const idx = drawnIndex.get(rowId)
    if (idx !== undefined) return idx
  }
  if (!drawn) return -1
  for (let i = 0; i < drawn.length; i++) {
    if (drawn[i].id === rowId) return i
  }
  return -1
}

export function isMultiCellSelection(sel: Pick<CellSelectionModel, 'ranges'> | null | undefined): boolean {
  if (!sel || !sel.ranges.length) return false
  if (sel.ranges.length > 1) return true
  const first = sel.ranges[0]
  return first.top !== first.bottom || first.left !== first.right
}

export function computeSelectionBounds(
  sel: Pick<CellSelectionModel, 'primaryRange'> | null | undefined,
  active: ActiveCell | null,
  blockId: string,
  cols: readonly Pick<Column, 'id'>[],
  getRowIndex: (rowId: string) => number,
): SelectionBounds {
  const rect = sel?.primaryRange()
  if (rect) return [rect.left, rect.right, rect.top, rect.bottom]
  if (!active || active.block !== blockId) return EMPTY_BOUNDS
  const anchor = active.anchor ?? active
  const x = cols.findIndex((col) => col.id === active.c)
  const xx = cols.findIndex((col) => col.id === anchor.c)
  const y = getRowIndex(active.p)
  const yy = getRowIndex(anchor.p)
  return [Math.min(x, xx), Math.max(x, xx), Math.min(y, yy), Math.max(y, yy)]
}

export function isCellFillHandleTarget(
  sel: Pick<CellSelectionModel, 'primaryRange'> | null | undefined,
  locked: boolean,
  rowIdx: number,
  colIdx: number,
): boolean {
  if (locked || !sel) return false
  const rect = sel.primaryRange()
  if (!rect) return false
  return rowIdx === rect.bottom && colIdx === rect.right
}

export function computeShiftRowRange<T>(rows: readonly T[], anchor: T | undefined, target: T, start?: number, end?: number): T[] {
  if (anchor === undefined) return [target]
  const a = start != null && rows[start] === anchor ? start : rows.indexOf(anchor)
  const b = end != null && rows[end] === target ? end : rows.indexOf(target)
  if (a < 0 || b < 0) return [target]
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1)
}

export function computeRowSelectionSync(selectedIds: ReadonlySet<string>, rows: readonly Page[]): RowSelectionSyncSummary {
  const picked: Page[] = []
  const available: Page[] = []
  if (selectedIds.size > 0) {
    for (let i = 0; i < rows.length; i++) {
      const rec = rows[i]
      if (!selectedIds.has(rec.id)) continue
      picked.push(rec)
      if (!rec.locked) available.push(rec)
    }
  }
  const allChecked = picked.length === rows.length && rows.length > 0
  const indeterminate = picked.length > 0 && picked.length < rows.length
  return {picked, available, allChecked, indeterminate}
}

export function filterTopLevelSelectedRows(
  rows: readonly Page[],
  getAncestorIds: (parentId: string | null) => readonly string[],
): Page[] {
  const pickedIds = new Set<string>()
  for (let i = 0; i < rows.length; i++) pickedIds.add(rows[i].id)
  const topLevel: Page[] = []
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i]
    const ancIds = getAncestorIds(rec.parent)
    let nested = false
    for (let j = 0; j < ancIds.length; j++) {
      if (pickedIds.has(ancIds[j])) {
        nested = true
        break
      }
    }
    if (!nested) topLevel.push(rec)
  }
  return topLevel
}

export function computeFillDragTarget(source: CellRect, rowIdx: number, colIdx: number): FillDragTargetResult {
  const dy = rowIdx < source.top ? source.top - rowIdx : rowIdx > source.bottom ? rowIdx - source.bottom : 0
  const dx = colIdx < source.left ? source.left - colIdx : colIdx > source.right ? colIdx - source.right : 0
  if (dy >= dx && dy > 0) {
    return {
      axis: 'vertical',
      target: {
        top: Math.min(source.top, rowIdx),
        bottom: Math.max(source.bottom, rowIdx),
        left: source.left,
        right: source.right,
      },
    }
  }
  if (dx > 0) {
    return {
      axis: 'horizontal',
      target: {
        top: source.top,
        bottom: source.bottom,
        left: Math.min(source.left, colIdx),
        right: Math.max(source.right, colIdx),
      },
    }
  }
  return {
    axis: null,
    target: {top: source.top, bottom: source.bottom, left: source.left, right: source.right},
  }
}

export function isCellInFillPreview(source: CellRect, target: CellRect, rowIdx: number, colIdx: number): boolean {
  const inTarget = rowIdx >= target.top && rowIdx <= target.bottom && colIdx >= target.left && colIdx <= target.right
  if (!inTarget) return false
  const inSource = rowIdx >= source.top && rowIdx <= source.bottom && colIdx >= source.left && colIdx <= source.right
  return !inSource
}

/**
 * Focus can still be on a cell behind a detail panel. Keep row and cell
 * actions in the active pane, including when the panel holds its own table.
 */
export function isActiveTablePane(peekId: string | null | undefined, target: EventTarget | null | undefined): boolean {
  const el = targetToElement(target)
  return Boolean(peekId) === Boolean(el?.closest('#peek'))
}

/**
 * An opening picker or closing peek panel can leave native focus on the cell.
 * Guard text input, selection shortcuts, and clipboard ops while covered.
 */
export function isCellCoveredByOverlay(target: EventTarget | null | undefined, state: CoveredCellState): boolean {
  if (!isActiveTablePane(state.peekId, target)) return true
  if (!state.peekId && state.peekLeaving) return true
  if (state.hasPop) return true
  const el = targetToElement(target)
  if (state.isModal && !el?.closest('#dialog .modal')) return true
  if (state.hasPickLayer) return true
  return false
}

export function findMountedCellElement(
  blockId: string,
  rowId: string,
  colId: string,
  rootDoc: Document = document,
  drawnIdx?: number,
): HTMLElement | null {
  const dbEl = rootDoc.querySelector<HTMLElement>('.database[data-block="' + blockId + '"]')
  if (!dbEl) return null
  const position = drawnIdx == null ? '' : '[data-drawn-idx="' + drawnIdx + '"]'
  return dbEl.querySelector<HTMLElement>('.db-row[data-row="' + rowId + '"]' + position + ' .db-cell[data-col="' + colId + '"]')
}

/**
 * Single-responsibility controller for cross-view row selection, multi-range cell
 * selection, selection DOM synchronization, bulk row actions, and overlay guards.
 */
export class DatabaseSelectionController<Ctx extends DatabaseSelectionContext = DatabaseSelectionContext> {
  private readonly selections = new Map<string, CellSelectionModel>()
  private readonly host: SelectionHost<Ctx>

  constructor(host: SelectionHost<Ctx>) {
    this.host = host
  }

  selectionFor(blockId: string): CellSelectionModel {
    let model = this.selections.get(blockId)
    if (!model) {
      model = new SelectionModel()
      this.selections.set(blockId, model)
    }
    return model
  }

  peekSelection(blockId: string): CellSelectionModel | undefined {
    return this.selections.get(blockId)
  }

  getDrawnIndex(ctx: Ctx, rowId: string | undefined, mounted?: HTMLElement | null): number {
    const index = mounted ? Number(mounted.dataset.drawnIdx) : this.selections.get(ctx.b.id)?.active?.row
    if (index != null && rowId && ctx.drawn[index]?.id === rowId) return index
    return getDrawnRowIndex(ctx.drawn, ctx.drawnIndex, rowId)
  }

  selectedIds(ctx: Ctx): Set<string> {
    const rowsMap = this.host.getRowSelectionMap()
    let set = rowsMap.get(ctx.b.id)
    if (!set) {
      set = new Set<string>()
      rowsMap.set(ctx.b.id, set)
    }
    return set
  }

  selectedCount(blockId: string): number {
    return this.host.getRowSelectionMap().get(blockId)?.size ?? 0
  }

  hasSelectedRow(blockId: string, rowId: string): boolean {
    return this.host.getRowSelectionMap().get(blockId)?.has(rowId) ?? false
  }

  // The render plan excludes folded rows but can repeat a record in several groups.
  // Keep bulk actions in query order and visit each visible record once.
  private visibleRows(ctx: Ctx): Page[] {
    if (ctx.locked || !['table', 'list'].includes(ctx.v.layout)) return []
    const visible = ctx.drawnIndex ?? new Set(ctx.drawn.map(row => row.id))
    return visible.size === ctx.rows.length ? ctx.rows : ctx.rows.filter(row => visible.has(row.id))
  }

  selectedRows(ctx: Ctx): Page[] {
    const set = this.selectedIds(ctx)
    if (!set.size) return []
    return this.visibleRows(ctx).filter((rec) => set.has(rec.id))
  }

  selectRow(ctx: Ctx, page: Page | undefined, yes: boolean, shift = false, index?: number): void {
    if (ctx.locked || !page) return
    const set = this.selectedIds(ctx)
    const list = ctx.drawn
    if (shift && ctx.last) {
      const range = computeShiftRowRange(list, ctx.last, page, ctx.lastIndex, index)
      for (let i = 0; i < range.length; i++) {
        if (yes) set.add(range[i].id)
        else set.delete(range[i].id)
      }
    } else if (yes) {
      set.add(page.id)
    } else {
      set.delete(page.id)
    }
    ctx.last = page
    ctx.lastIndex = index
    this.updateSelected(ctx)
  }

  toggleRow(ctx: Ctx, page: Page): void {
    this.selectRow(ctx, page, !this.selectedIds(ctx).has(page.id))
  }

  selectAllRows(ctx: Ctx, yes: boolean): void {
    const rowsMap = this.host.getRowSelectionMap()
    rowsMap.set(ctx.b.id, new Set(yes ? this.visibleRows(ctx).map((rec) => rec.id) : []))
    this.updateSelected(ctx)
  }

  updateSelected(ctx: Ctx): void {
    const set = this.selectedIds(ctx)
    const root = ctx.root
    const rows = set.size ? this.visibleRows(ctx) : []
    const summary = computeRowSelectionSync(set, rows)
    if (summary.picked.length !== set.size) {
      set.clear()
      for (const row of summary.picked) set.add(row.id)
    }
    if (!set.size || (ctx.last && !ctx.drawn.includes(ctx.last))) {
      ctx.last = undefined
      ctx.lastIndex = undefined
    }
    const rowNodes = root.querySelectorAll<HTMLElement>('.db-row,.record-list')
    for (let i = 0; i < rowNodes.length; i++) {
      const el = rowNodes[i]
      const active = Boolean(el.dataset.row && set.has(el.dataset.row))
      el.classList.toggle('selected-row', active)
      const box = el.querySelector<HTMLInputElement>('.row-selector input')
      if (box) box.checked = active
    }
    const {picked, available, allChecked, indeterminate} = summary
    const wasSelecting = root.classList.contains('selecting-rows')
    root.classList.toggle('selecting-rows', picked.length > 0)
    if (
      wasSelecting !== (picked.length > 0) &&
      typeof matchMedia === 'function' &&
      matchMedia('(max-width:680px)').matches
    ) {
      this.host.onMobileSelectionModeChange(ctx.b.id)
    }
    const checkAllNodes = root.querySelectorAll<HTMLElement>('.check-all')
    for (let i = 0; i < checkAllNodes.length; i++) {
      const tick = checkAllNodes[i].querySelector<HTMLInputElement>('input')
      if (!tick) continue
      tick.checked = allChecked
      tick.indeterminate = indeterminate
    }
    const bar = root.querySelector<HTMLElement>('.bulk-holder')
    if (!bar) return
    bar.replaceChildren()
    if (!picked.length) return

    const {ui} = this.host
    const editPropBtn = ui.btn(
      'pen',
      this.host.L('编辑属性', 'Edit property'),
      (_e, target) => {
        const rect = ui.pos(target)
        if (!available.length) {
          this.host.toast(this.host.L('所选记录已锁定', 'Selected records are locked'))
          return
        }
        const editableCols = ctx.db.columns.filter(
          (col) => !this.host.isReadOnlyType(col.type) && col.type !== 'title' && !this.host.isColumnLocked(ctx, col),
        )
        ui.pop(rect, [
          ui.label(this.host.L('为选中的行设置属性', 'Set a property for selected rows')),
          editableCols.map((col) =>
            ui.item(ui.typeIcon(col), col.name, () => this.host.editPropertyBulk(ctx, available, col, rect)),
          ),
        ])
      },
      'btn small',
    )
    editPropBtn.disabled = !available.length

    const copyBtn = ui.ib(
      'code',
      this.host.L('复制表格内容', 'Copy cells'),
      () => {
        const doc = this.host.getDoc()
        if (!doc) return
        const rowsTsv = picked.map((rec) => ctx.cols.map((col) => this.host.displayCell(doc, rec, col)))
        this.host.copyText(this.host.formatTsv(rowsTsv))
      },
      '',
      16,
    )

    const trashBtn = !this.host.isPublicTeam()
      ? ui.ib(
          'trash',
          this.host.L('移到回收站', 'Move to trash'),
          () => this.removeRows(ctx, available),
          '',
          16,
        )
      : null
    if (trashBtn) trashBtn.disabled = !available.length

    const dupBtn = !ctx.orderLocked
      ? ui.ib(
          'duplicate',
          this.host.L('复制所选行', 'Duplicate selected'),
          () => this.duplicateRows(ctx, picked),
          '',
          16,
        )
      : null

    const clearBtn = ui.ib(
      'x',
      this.host.L('取消选择', 'Deselect'),
      () => {
        set.clear()
        this.updateSelected(ctx)
      },
      '',
      16,
    )

    bar.append(
      ui.div(
        'bulk-bar',
        ui.span('bulk-count', this.host.L('已选 ', '') + picked.length + this.host.L(' 条', ' selected')),
        editPropBtn,
        copyBtn,
        dupBtn,
        trashBtn,
        clearBtn,
      ),
    )
  }

  duplicateRows(ctx: Ctx, rows: readonly Page[]): void {
    if (ctx.locked || ctx.orderLocked) return
    const doc = this.host.getDoc()
    if (!doc) return
    this.host.recordChange(ctx, null, true, () => {
      const topLevel = filterTopLevelSelectedRows(rows, (parentId) =>
        this.host.ancestorsOf(doc, parentId).map((anc) => anc.id),
      )
      for (let i = 0; i < topLevel.length; i++) {
        const rec = topLevel[i]
        const next = this.host.copyPageRow(doc, rec, {
          title: this.host.titleOf(rec) + this.host.L(' 副本', ' copy'),
          locked: false,
        })
        this.host.moveOrder(ctx.db.order, next.id, rec.id, true)
      }
      this.host.invalidateDb(ctx.db)
      this.selectedIds(ctx).clear()
    })
  }

  removeRows(ctx: Ctx, rows: readonly Page[]): void {
    if (ctx.locked || this.host.isPublicTeam()) return
    const doc = this.host.getDoc()
    if (!doc) return
    const removable = filterTopLevelSelectedRows(
      rows.filter((rec) => rec.db === ctx.db.id && this.host.canEditPage(rec)),
      parent => this.host.ancestorsOf(doc, parent).map(p => p.id),
    )
    if (!removable.length) return
    // Non-owners lose the trashed row from their projection after sync.
    const canRestore = removable.every(rec => this.host.canRestorePage(rec))
    const applied = this.host.changeRecords(ctx, new Set(removable), () => {
      for (let i = 0; i < removable.length; i++) this.host.trashPageRow(doc, removable[i])
      this.selectedIds(ctx).clear()
      this.host.setActiveCell(null)
    })
    if (!applied) return
    const message = removable.length + this.host.L(' 条记录已移到回收站', ' pages moved to trash')
    if (canRestore) this.host.toast(message, this.host.L('撤销', 'Undo'), () => this.host.undo())
    else this.host.toast(message)
  }

  getBounds(ctx: Ctx): SelectionBounds {
    return computeSelectionBounds(
      this.selections.get(ctx.b.id),
      this.host.getActiveCell(),
      ctx.b.id,
      ctx.cols,
      (rowId) => this.getDrawnIndex(ctx, rowId),
    )
  }

  /**
   * O(1) fast-path check called on every cell render during virtual scrolling.
   * Avoids allocating SelectionModel or bounds tuples when no range is active.
   */
  isCellInRange(ctx: Ctx, rowIdx: number, colIdx: number): boolean {
    const sel = this.selections.get(ctx.b.id)
    if (sel && isMultiCellSelection(sel)) {
      return sel.contains(rowIdx, colIdx)
    }
    const active = this.host.getActiveCell()
    if (!active || active.block !== ctx.b.id || !active.anchor) return false
    const [x1, x2, y1, y2] = this.getBounds(ctx)
    return x1 >= 0 && y1 >= 0 && colIdx >= x1 && colIdx <= x2 && rowIdx >= y1 && rowIdx <= y2
  }

  isFillHandleCell(ctx: Ctx, rowIdx: number, colIdx: number): boolean {
    if (ctx.locked) return false
    const sel = this.selections.get(ctx.b.id)
    return isCellFillHandleTarget(sel, false, rowIdx, colIdx)
  }

  syncSelectionDOM(ctx: Ctx | undefined): void {
    if (!ctx) return
    const sel = this.selectionFor(ctx.b.id)
    const hasMulti = isMultiCellSelection(sel)
    const primary = sel.primaryRange()
    const rowNodes = ctx.root.querySelectorAll<HTMLElement>('.db-row')
    for (let i = 0; i < rowNodes.length; i++) {
      const rowEl = rowNodes[i]
      const y = this.getDrawnIndex(ctx, rowEl.dataset.row, rowEl)
      const cellNodes = rowEl.querySelectorAll<HTMLElement>('.db-cell')
      for (let j = 0; j < cellNodes.length; j++) {
        const el = cellNodes[j]
        const x = Number(el.dataset.colIdx)
        const isAct = sel.isActive(y, x)
        el.classList.toggle('focused', isAct)
        el.classList.toggle('in-range', hasMulti && sel.contains(y, x))
        if (primary && !ctx.locked && y === primary.bottom && x === primary.right) {
          this.host.onAttachFillHandle(el, ctx)
        } else {
          el.querySelector('.fill-handle')?.remove()
        }
      }
    }
  }

  activateCell(el: HTMLElement | null, focus = true, extend = false, addNewRange = false): void {
    if (!el) return
    const block = el.closest<HTMLElement>('.database')?.dataset.block
    const row = el.closest<HTMLElement>('.db-row')
    const rowId = row?.dataset.row
    const colId = el.dataset.col
    if (!block || !rowId || !colId) return
    const ctx = this.host.getContext(block)
    if (!ctx) return
    const y = this.getDrawnIndex(ctx, rowId, row)
    const x = Number(el.dataset.colIdx)
    if (y < 0 || x < 0) return

    const sel = this.selectionFor(block)
    // Clear cell selection in other databases on the same page/pane
    for (const [id, otherSel] of this.selections) {
      if (id !== block && otherSel.ranges.length) {
        otherSel.clear()
        this.syncSelectionDOM(this.host.getContext(id))
      }
    }
    if (addNewRange) sel.addRange(y, x)
    else if (extend) sel.extendTo(y, x)
    else sel.selectSingle(y, x)

    const prev = this.host.getActiveCell()
    const next: ActiveCell = {block, p: rowId, c: colId}
    if (extend && prev?.block === block) {
      next.anchor = prev.anchor ?? {p: prev.p, c: prev.c}
    }
    this.host.setActiveCell(next)
    this.syncSelectionDOM(ctx)
    if (focus) el.focus({preventScroll: true})
  }

  selectAllCells(ctx: Ctx, activeRow: Page, activeCol: Column): void {
    if (!ctx.drawn.length || !ctx.cols.length) return
    this.selectionFor(ctx.b.id).selectAll(ctx.drawn.length, ctx.cols.length)
    this.host.setActiveCell({
      block: ctx.b.id,
      p: activeRow.id,
      c: activeCol.id,
      anchor: {p: ctx.drawn[0].id, c: ctx.cols[0].id},
    })
    this.syncSelectionDOM(ctx)
  }

  clearCellSelection(ctx: Ctx): void {
    this.host.setActiveCell(null)
    this.selectionFor(ctx.b.id).clear()
    this.syncSelectionDOM(ctx)
  }

  clearSelectionsOnOutsidePointerDown(target: EventTarget | null): void {
    if (!this.isActivePane(target)) return
    const el = targetToElement(target)
    if (el?.closest('.db-cell,#pop,.bulk-bar,.row-tools,.fill-handle')) return
    this.host.setActiveCell(null)
    for (const [id, sel] of this.selections) {
      if (sel.ranges.length) {
        sel.clear()
        this.syncSelectionDOM(this.host.getContext(id))
      }
    }
    const staleCells = document.querySelectorAll<HTMLElement>('.db-cell.focused,.in-range')
    for (let i = 0; i < staleCells.length; i++) {
      staleCells[i].classList.remove('focused', 'in-range')
    }
    const clickedBlock = el?.closest<HTMLElement>('.database')?.dataset.block ?? null
    for (const [id, rowSelection] of this.host.getRowSelectionMap()) {
      const ctx = this.host.getContext(id)
      if (!rowSelection.size || !this.isActivePane(ctx?.root ?? null) || clickedBlock === id) continue
      rowSelection.clear()
      if (ctx) this.updateSelected(ctx)
    }
  }

  releaseBlock(blockId: string): void {
    this.selections.delete(blockId)
    this.host.getRowSelectionMap().delete(blockId)
    if (this.host.getActiveCell()?.block === blockId) this.host.setActiveCell(null)
  }

  retainOnly(keepBlockId?: string | null): void {
    for (const id of [...this.selections.keys()]) {
      if (id !== keepBlockId) this.selections.delete(id)
    }
    const active = this.host.getActiveCell()
    if (active && active.block !== keepBlockId) {
      this.host.setActiveCell(null)
    }
  }

  isActivePane(target: EventTarget | null | undefined): boolean {
    return isActiveTablePane(this.host.getPeekId(), target)
  }

  isCoveredCell(target: EventTarget | null | undefined): boolean {
    const peekId = this.host.getPeekId()
    return isCellCoveredByOverlay(target, {
      peekId,
      peekLeaving: !peekId && typeof document !== 'undefined' && Boolean(document.querySelector('#peek .peek-overlay.leaving')),
      hasPop: this.host.hasPop(),
      isModal: this.host.isModal(),
      hasPickLayer: typeof document !== 'undefined' && Boolean(document.querySelector('.pick-layer:not(.pick-leaving)')),
    })
  }
}
