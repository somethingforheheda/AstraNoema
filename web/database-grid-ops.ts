import type {Column, Database, NotebookDoc, Page, TeamPerson} from './types.js'
import {activeRelationTarget, assignablePerson, column, empty, tagTypes} from './model.js'
import {EdgeAutoScroller, computeFillSeries} from './db-interact.js'
import {computeFillDragTarget, findMountedCellElement, isCellInFillPreview, isMultiCellSelection} from './database-selection.js'
import type {ActiveCell, CellCoord, CellRect, DatabaseSelectionContext, DatabaseSelectionController, FillDragAxis, SelectionBounds} from './database-selection.js'

export interface EdgeAutoScrollerLike {
  update(
    container: HTMLElement | null,
    clientX: number,
    clientY: number,
    onTick?: () => void,
    edgePx?: number,
    maxSpeed?: number,
  ): void
  stop(): void
}

export interface FillDragState {
  pointerId?: number
  block: string
  drawn: Page[]
  cols: Column[]
  source: CellRect
  target: CellRect
  axis: FillDragAxis
  alt: boolean
}

export interface RangeDragState {
  el: HTMLElement
  block: string
  x: number
  y: number
  moved: boolean
}

export interface FillAxisSlice {
  reverse: boolean
  start: number
  end: number
  count: number
}

export interface GridScrollController {
  readonly vscroll: HTMLElement
  scrollToCell(rowId: string, colId: string, rowStart?: boolean, drawnIndex?: number): void
}

export interface GridOpsHost<Ctx extends DatabaseSelectionContext = DatabaseSelectionContext> {
  getDoc(): NotebookDoc | null
  getContext(blockId: string): Ctx | undefined
  getController(blockId: string): GridScrollController | undefined
  getActiveCell(): ActiveCell | null
  getDragType(): string | null
  hasPop(): boolean
  canEditPage(page: Page): boolean
  isReadOnlyType(type: string): boolean
  isColumnLocked(ctx: Ctx, col: Column): boolean
  getTeamPeople(): TeamPerson[] | undefined
  readCell(doc: NotebookDoc, page: Page, col: Column): unknown
  displayCell(doc: NotebookDoc, page: Page, col: Column): string
  parseCellValue(
    doc: NotebookDoc,
    col: Column,
    raw: unknown,
    opts?: {add?: boolean; people?: TeamPerson[]},
  ): unknown
  canSetRelation(doc: NotebookDoc, col: Column, page: Page | undefined, val: unknown): boolean
  writeCell(doc: NotebookDoc, page: Page, col: Column, val: unknown): void
  parseTsv(text: string): string[][]
  formatTsv(rows: readonly (readonly string[])[]): string
  cloneValue<T>(value: T): T
  createTextColumn(name: string): Column
  uniqueColumnName(db: Database, base: string): string
  seedRowForView(doc: NotebookDoc, db: Database, ctx: Ctx): Record<string, unknown>
  createRow(doc: NotebookDoc, db: Database, title: string, props: Record<string, unknown>): Page
  changeRecords(ctx: Ctx, rows: ReadonlySet<Page>, apply: () => void,
                label: string, append?: boolean, schema?: boolean): boolean
  editCell(
    ctx: Ctx,
    page: Page,
    col: Column,
    target: HTMLElement,
    opts?: {select?: boolean; initial?: string},
  ): void
  undo(): void
  toast(message: string, actionLabel?: string, action?: () => void): void
  fail(err: unknown): void
  stop(e: Event): void
  L(zh: string, en?: string): string
}

const ARRAY_EMPTY_TYPES = new Set(['person', 'relation', 'multi', 'file'])

const ARROW_DELTAS: Readonly<Record<string, readonly [dy: number, dx: number]>> = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
}

export function isSameRect(a: CellRect, b: CellRect): boolean {
  return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right
}

export function isColumnWritableForGridWrite(
  col: Column | undefined,
  isReadOnlyType: (type: string) => boolean,
  isColumnLocked: boolean,
  allowFile = false,
): col is Column {
  if (!col) return false
  if (isReadOnlyType(col.type)) return false
  if (!allowFile && col.type === 'file') return false
  if (isColumnLocked) return false
  return true
}

export function emptyValueForColumnType(type: string): unknown {
  if (ARRAY_EMPTY_TYPES.has(type)) return []
  if (type === 'check') return false
  return ''
}

export function computeVerticalFillSlice(source: CellRect, target: CellRect): FillAxisSlice | null {
  const reverse = target.top < source.top
  const start = reverse ? target.top : source.bottom + 1
  const end = reverse ? source.top - 1 : target.bottom
  const count = end - start + 1
  if (count <= 0) return null
  return {reverse, start, end, count}
}

export function computeHorizontalFillSlice(source: CellRect, target: CellRect): FillAxisSlice | null {
  const reverse = target.left < source.left
  const start = reverse ? target.left : source.right + 1
  const end = reverse ? source.left - 1 : target.right
  const count = end - start + 1
  if (count <= 0) return null
  return {reverse, start, end, count}
}

export function computeNextCellStep(
  curRow: number,
  curCol: number,
  dy: number,
  dx: number,
  rowCount: number,
  colCount: number,
): CellCoord | null {
  // A just-committed edit can remove the row from its own filter.
  if (curRow < 0 || curRow >= rowCount || curCol < 0 || curCol >= colCount) return null
  let nextRow = curRow + dy
  let nextCol = curCol + dx
  if (nextCol >= colCount) {
    nextRow++
    nextCol = 0
  }
  if (nextCol < 0) {
    nextRow--
    nextCol = colCount - 1
  }
  if (nextRow < 0 || nextRow >= rowCount || nextCol < 0 || nextCol >= colCount) return null
  return {row: nextRow, col: nextCol}
}

export function computePageJumpRow(
  curRow: number,
  direction: -1 | 1,
  rowCount: number,
  stepSize = 15,
): number {
  if (rowCount <= 0) return -1
  const target = curRow + direction * stepSize
  return Math.min(rowCount - 1, Math.max(0, target))
}

export function resolveArrowDelta(key: string): readonly [dy: number, dx: number] | null {
  if (!Object.hasOwn(ARROW_DELTAS, key)) return null
  return ARROW_DELTAS[key]
}

export function isInvalidNumericPaste(
  col: Pick<Column, 'type'> | undefined,
  rawText: string,
  parsedValue: unknown,
): boolean {
  return col?.type === 'number' && rawText.trim().length > 0 && parsedValue === ''
}

// A non-empty paste that cannot resolve a value must never act like Delete.
function allowedOption(col: Column, value: unknown) {
  const matches = (name: unknown) => col.options?.some(o => o.name === name)
  return Array.isArray(value) ? value.filter(matches) : matches(value) ? value : ''
}

/**
 * Single-responsibility controller for table clipboard (TSV copy/cut/paste),
 * fill-handle & drag-selection writes, bulk cell clearing, and spreadsheet keyboard navigation.
 */
export class TableGridOpsController<Ctx extends DatabaseSelectionContext = DatabaseSelectionContext> {
  private readonly selection: DatabaseSelectionController<Ctx>
  private readonly host: GridOpsHost<Ctx>
  private readonly autoScroller: EdgeAutoScrollerLike = new EdgeAutoScroller()
  private rangeDrag: RangeDragState | null = null
  private fillDrag: FillDragState | null = null
  private ignoreNextClick = false
  private listenersDisposer: (() => void) | null = null

  constructor(selection: DatabaseSelectionController<Ctx>, host: GridOpsHost<Ctx>) {
    this.selection = selection
    this.host = host
  }

  shouldIgnoreClick(): boolean {
    return this.ignoreNextClick
  }

  attachFillHandle(el: HTMLElement, ctx: Ctx): void {
    el.querySelector('.fill-handle')?.remove()
    if (ctx.locked) return
    const handle = document.createElement('span')
    handle.className = 'fill-handle'
    handle.setAttribute('aria-label', this.host.L('拖动填充序列', 'Drag to fill series'))
    handle.dataset.tip = this.host.L('拖动填充（按住 Alt 递增步长）', 'Drag to fill (hold Alt to increment)')
    handle.onpointerdown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary || this.fillDrag) return
      this.host.stop(e)
      const rect = this.selection.selectionFor(ctx.b.id).primaryRange()
      if (!rect) return
      this.fillDrag = {
        pointerId: e.pointerId,
        block: ctx.b.id,
        drawn: ctx.drawn,
        cols: ctx.cols,
        source: {...rect},
        target: {...rect},
        axis: null,
        alt: e.altKey,
      }
    }
    el.append(handle)
  }

  startRangeDrag(el: HTMLElement, blockId: string, clientX: number, clientY: number): void {
    this.rangeDrag = {el, block: blockId, x: clientX, y: clientY, moved: false}
  }

  /**
   * A single rectangle needs no per-cell coordinate array. The selection model
   * deduplicates overlapping multi-area selections for fill and explicit delete.
   */
  visitSelectedCells(
    ctx: Ctx,
    rect: SelectionBounds | null,
    visit: (page: Page | undefined, col: Column | undefined) => void,
  ): void {
    const existing = this.selection.peekSelection(ctx.b.id)
    if (!rect && existing && existing.ranges.length > 1) {
      const coords = existing.allSelectedCells()
      for (let i = 0; i < coords.length; i++) {
        const {row: y, col: x} = coords[i]
        visit(ctx.drawn[y], ctx.cols[x])
      }
      return
    }
    const [left, right, top, bottom] = rect ?? this.selection.getBounds(ctx)
    if (left < 0 || top < 0 || right >= ctx.cols.length || bottom >= ctx.drawn.length) return
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        visit(ctx.drawn[y], ctx.cols[x])
      }
    }
  }

  private writable(ctx: Ctx, col?: Column): col is Column {
    return isColumnWritableForGridWrite(col, type => this.host.isReadOnlyType(type),
      col ? this.host.isColumnLocked(ctx, col) : false)
  }

  applyFillDrag(drag: FillDragState, altKey: boolean): void {
    const ctx = this.host.getContext(drag.block)
    const doc = this.host.getDoc()
    // A history, filter or view refresh can replace the drag's coordinate space.
    if (!ctx || !doc || ctx.locked || ctx.drawn !== drag.drawn || ctx.cols !== drag.cols) return
    const s = drag.source
    const t = drag.target
    if (isSameRect(s, t) || !drag.axis || s.top < 0 || s.bottom >= ctx.drawn.length) return
    const vertical = drag.axis === 'vertical'
    const slice = vertical ? computeVerticalFillSlice(s, t) : computeHorizontalFillSlice(s, t)
    if (!slice) return
    const columns = ctx.cols.slice(vertical ? s.left : slice.start, (vertical ? s.right : slice.end) + 1)
    if (!columns.some(col => this.writable(ctx, col))) return
    // A multi-select group can display the same record twice. Walk the series
    // in drag order, counting each destination once and never replacing a seed.
    const destinations: Page[] = []
    const seen = new Set<string>()
    if (vertical) for (let y = s.top; y <= s.bottom; y++) seen.add(ctx.drawn[y].id)
    const count = vertical ? slice.count : s.bottom - s.top + 1
    for (let i = 0; i < count; i++) {
      const y = vertical ? (slice.reverse ? slice.end - i : slice.start + i) : s.top + i
      const rec = ctx.drawn[y]
      if (!rec || seen.has(rec.id)) continue
      seen.add(rec.id)
      destinations.push(rec)
    }
    const rows = new Set(destinations.filter(rec => rec.db === ctx.db.id && this.host.canEditPage(rec)))
    if (!rows.size) return
    // A former member can remain visible on an old record. Do not assign
    // them to a new one, or turn an unresolvable name into a clear action.
    const host = this.host
    const people = columns.some(c => c.type === 'person') ? host.getTeamPeople() : undefined
    const assignable = people && new Set(people.filter(assignablePerson).map(p => p.id))
    let skipped = false, skippedLink = false, skippedValue = false
    const writable = (c?: Column): c is Column => this.writable(ctx, c)
    type Write = {rec: Page; col: Column; raw: unknown; copy: boolean}
    const plan = (rec: Page, col: Column, raw: unknown, copy: boolean): Write | undefined => {
      if (col.type === 'relation') {
        const value = copy ? raw : host.parseCellValue(doc, col, raw, {add:false})
        if ((!empty(raw) && empty(value)) || (Array.isArray(value) && value.some(id => !activeRelationTarget(doc, col, id))) ||
            !host.canSetRelation(doc, col, rec, value)) {
          skippedLink = true
          return
        }
        return {rec, col, raw:value, copy:true}
      }
      if (col.type === 'number') {
        const value = typeof raw === 'number' ? raw : host.parseCellValue(doc, col, raw, {add:false})
        if (isInvalidNumericPaste(col, String(raw ?? ''), value) || (typeof value === 'number' && !Number.isFinite(value))) {
          skippedValue = true
          return
        }
        return {rec, col, raw:value, copy:true}
      }
      if (ctx.configLocked && tagTypes.includes(col.type) || col.type === 'date') {
        let value = copy ? raw : host.parseCellValue(doc, col, raw, {add: false})
        if (col.type !== 'date') value = allowedOption(col, value)
        if (!empty(raw) && empty(value)) {
          skippedValue = true
          return
        }
        return {rec, col, raw:value, copy:true}
      }
      if (col.type !== 'person' || !assignable) return {rec, col, raw, copy}
      const ids = Array.isArray(raw)
        ? raw.filter(id => assignable.has(id))
        : host.parseCellValue(doc, col, raw, {people})
      if (Array.isArray(raw) && Array.isArray(ids) && ids.length !== raw.length) skipped = true
      if (Array.isArray(ids) && !ids.length && (Array.isArray(raw) ? raw.length : String(raw ?? '').trim())) {
        skipped = true
        return
      }
      return {rec, col, raw: ids, copy: true}
    }
    // Start the history entry only once a cell can be written. Stream one
    // series at a time rather than staging a second copy of the entire grid.
    const writes = function* () {
      if (vertical) {
        for (const col of columns) {
          if (!writable(col)) continue
          const srcVals: unknown[] = []
          for (let y = s.top; y <= s.bottom; y++) {
            const srcRow = ctx.drawn[y]
            srcVals.push(srcRow ? host.readCell(doc, srcRow, col) : undefined)
          }
          const filled = computeFillSeries(srcVals, destinations.length, col.type, {
            reverse: slice.reverse,
            forceStep: altKey,
          })
          for (let i = 0; i < destinations.length; i++) {
            const rec = destinations[i]
            if (!rows.has(rec)) continue
            const cell = plan(rec, col, filled[i], true)
            if (cell) yield cell
          }
        }
      } else {
        const refType = ctx.cols[s.left]?.type ?? 'text'
        for (const rec of rows) {
          const srcVals: unknown[] = []
          for (let x = s.left; x <= s.right; x++) {
            const srcCol = ctx.cols[x]
            srcVals.push(srcCol ? host.readCell(doc, rec, srcCol) : undefined)
          }
          const filled = computeFillSeries(srcVals, slice.count, refType, {
            reverse: slice.reverse,
            forceStep: altKey,
          })
          for (let i = 0; i < slice.count; i++) {
            const col = ctx.cols[slice.reverse ? slice.end - i : slice.start + i]
            if (!writable(col)) continue
            const cell = plan(rec, col, filled[i], col.type === refType && !tagTypes.includes(col.type))
            if (cell) yield cell
          }
        }
      }
    }()
    const first = writes.next()
    if (first.done) {
      if (skippedLink) host.toast(host.L('关联不可编辑，已保留原值', 'Relation is not editable. Original values kept.'))
      else if (skippedValue) host.toast(host.L('选项、日期或数字无效，已保留原值', 'Invalid option, date or number. Original values kept.'))
      else if (skipped) host.toast(host.L('成员不可用，已保留原值', 'Person unavailable. Original values kept.'))
      return
    }
    const write = ({rec, col, raw, copy}: Write) => {
      const value = copy ? host.cloneValue(raw) : host.parseCellValue(doc, col, raw, {add: !ctx.configLocked, people})
      host.writeCell(doc, rec, col, value)
    }
    const applied = host.changeRecords(
      ctx, rows,
      () => {
        write(first.value)
        for (const cell of writes) write(cell)
        // Publish the expanded range before the redraw. If sorting or filtering
        // moves its cells, the table can reconcile it against the active ID.
        // Keep the keyboard cursor on the cell that still owns DOM focus.
        const sel = this.selection.selectionFor(ctx.b.id)
        sel.ranges = [{...t}]
        sel.anchor = {row: t.top, col: t.left}
      },
      this.host.L('填充单元格', 'Fill cells'), false, !vertical,
    )
    if (!applied) return
    this.selection.syncSelectionDOM(this.host.getContext(drag.block))
    host.toast(skippedLink ? host.L('已跳过不可编辑的关联', 'Skipped read-only relations.')
      : skippedValue ? host.L('已跳过无效选项、日期或数字', 'Skipped invalid options, dates or numbers.')
      : skipped ? host.L('已填充，已跳过不可用的成员', 'Filled cells. Unavailable people skipped.')
      : host.L('已填充序列', 'Filled series'), host.L('撤销', 'Undo'), () => host.undo())
  }

  stepCell(
    ctx: Ctx,
    pageOrId: Page | string,
    colOrId: Column | string,
    dy: number,
    dx: number,
    extend = false,
  ): void {
    const active = this.host.getContext(ctx.b.id) ?? ctx
    const curRow = this.selection.getDrawnIndex(active, typeof pageOrId === 'string' ? pageOrId : pageOrId.id)
    const colId = typeof colOrId === 'string' ? colOrId : colOrId?.id
    const curCol = active.cols.findIndex((colItem) => colItem.id === colId)
    const next = computeNextCellStep(curRow, curCol, dy, dx, active.drawn.length, active.cols.length)
    if (!next) return
    const targetRow = active.drawn[next.row]
    const targetCol = active.cols[next.col]
    const ctrl = this.host.getController(active.b.id)
    if (ctrl) ctrl.scrollToCell(targetRow.id, targetCol.id, dx > 0 && next.col === 0, next.row)
    const el = findMountedCellElement(active.b.id, targetRow.id, targetCol.id, document, next.row)
    if (el) {
      if (!ctrl) el.scrollIntoView({block: 'nearest', inline: 'nearest'})
      this.selection.activateCell(el, true, extend)
    }
  }

  pasteGrid(ctx: Ctx, page: Page, col: Column, text: string): void {
    if (ctx.locked) return
    const doc = this.host.getDoc()
    if (!doc) return
    let data: string[][]
    try {
      data = this.host.parseTsv(text)
    } catch (e: unknown) {
      this.host.fail(e)
      return
    }
    if (!data.length) return

    const records = ctx.drawn
    const sel = this.selection.selectionFor(ctx.b.id)
    const [x1, x2, y1, y2] = this.selection.getBounds(ctx)
    const hasMulti = x1 >= 0 && y1 >= 0 && (sel.ranges.length > 1 || x1 !== x2 || y1 !== y2)
    if (!hasMulti && page.locked) return
    const start = hasMulti ? y1 : this.selection.getDrawnIndex(ctx, page.id)
    const left = hasMulti ? x1 : ctx.cols.findIndex((prop) => prop.id === col.id)
    if (start < 0 || left < 0) return

    const cols = [...ctx.cols]
    let required = cols.length
    const fill = hasMulti && data.length === 1 && data[0].length === 1

    // Plan skipped cells before expanding the schema or creating rows.
    const people = this.host.getTeamPeople()
    let skipped = 0, skippedPeople = 0, skippedLinks = 0, skippedValues = 0
    // Reserve single reverse cells before allocating any appended rows. A
    // row index identifies a pending record until it receives its real ID.
    const claimed = new Map<string, Page | number>()
    const parse = (rec: Page | undefined, prop: Column, txt: string, write: boolean, index?: number) => {
      const raw = this.host.parseCellValue(doc, prop, txt, {people, add: write && !ctx.configLocked})
      const restricted = ctx.configLocked && tagTypes.includes(prop.type)
      const value = restricted ? allowedOption(prop, raw) : raw
      const invalid = !!txt.trim() && empty(value)
      if (prop.type === 'relation') {
        const source = index ?? rec
        const keys = prop.mirror && prop.target && column(doc.dbs[prop.target], prop.mirror)?.single && Array.isArray(value)
          ? value.map(id => prop.mirror + ':' + id) : []
        if (source === undefined || invalid || !this.host.canSetRelation(doc, prop, rec, value) ||
            keys.some(key => claimed.has(key) && claimed.get(key) !== source)) {
          if (!write) skippedLinks++
          return undefined
        }
        if (!write) for (const key of keys) claimed.set(key, source)
        return value
      } else if (invalid && prop.type === 'person') {
        if (!write) skippedPeople++
      } else if (invalid && (prop.type === 'date' || restricted)) {
        if (!write) skippedValues++
      } else if (isInvalidNumericPaste(prop, txt, value)) {
        if (!write) skipped++
      } else return value
      return undefined
    }
    const accepts = (rec: Page | undefined, prop: Column | undefined, txt: string, index?: number) =>
      this.writable(ctx, prop) && parse(rec, prop, txt, false, index) !== undefined
    const rows = new Set<Page>()
    const append = new Set<number>()
    if (fill) {
      this.visitSelectedCells(ctx, null, (rec, prop) => {
        if (rec && rec.db === ctx.db.id && this.host.canEditPage(rec) && accepts(rec, prop, data[0][0])) rows.add(rec)
      })
    } else {
      data.forEach((line, i) => {
        const rec = records[start + i]
        if (rec ? rec.db !== ctx.db.id || !this.host.canEditPage(rec) : ctx.orderLocked) return
        let usable = false
        line.forEach((txt, j) => {
          const prop = cols[left + j]
          if (prop ? accepts(rec, prop, txt, i) : !ctx.configLocked) usable = true
        })
        if (!usable) return
        required = Math.max(required, left + line.length)
        if (rec) rows.add(rec)
        else append.add(i)
      })
    }
    if (!rows.size && !append.size) {
      if (skippedLinks) this.host.toast(this.host.L('关联不可编辑，已保留原值', 'Relation is not editable. Original values kept.'))
      else if (skippedPeople) this.host.toast(this.host.L('无法识别可用成员，已保留原值', 'No available people matched. Original values kept.'))
      else if (skippedValues) this.host.toast(this.host.L('选项或日期格式无效，已保留原值', 'Invalid option or date. Original values kept.'))
      else if (skipped) this.host.toast(this.host.L('数字格式无效，已保留原值', 'Invalid number. Original values kept.'))
      return
    }
    const applied = this.host.changeRecords(
      ctx, rows,
      () => {
        const write = (record: Page | undefined, prop: Column | undefined, txt: string, index?: number): void => {
          if (!record || !rows.has(record) || !this.writable(ctx, prop)) return
          const parsed = parse(record, prop, txt, true, index)
          if (parsed !== undefined) this.host.writeCell(doc, record, prop, parsed)
        }
        if (fill) {
          this.visitSelectedCells(ctx, null, (record, prop) => write(record, prop, data[0][0]))
          return
        }
        while (!ctx.configLocked && cols.length < required) {
          const added = this.host.createTextColumn(this.host.uniqueColumnName(ctx.db, this.host.L('文本', 'Text')))
          ctx.db.columns.push(added)
          cols.push(added)
        }
        const seed = this.host.seedRowForView(doc, ctx.db, ctx)
        for (let i = 0; i < data.length; i++) {
          const lineItems = data[i]
          let record = records[start + i]
          if (append.has(i)) {
            record = this.host.createRow(doc, ctx.db, '', this.host.cloneValue(seed))
            rows.add(record)
          }
          if (!record || !rows.has(record)) continue
          for (let j = 0; j < lineItems.length; j++) {
            write(record, cols[left + j], lineItems[j], i)
          }
        }
      },
      this.host.L('粘贴表格', 'Paste cells'), append.size > 0, true,
    )
    if (!applied) return
    const message = skippedLinks
      ? this.host.L('已粘贴可写单元格，已跳过 ' + skippedLinks + ' 个冲突或不可编辑的关联', 'Pasted writable cells. Skipped read-only relations or conflicts (' + skippedLinks + ').')
      : skippedPeople || skippedValues
      ? this.host.L('已跳过 ' + (skippedPeople + skippedValues + skipped) + ' 个无法识别的单元格，原值不变',
          'Skipped ' + (skippedPeople + skippedValues + skipped) + ' unrecognized cells. Original values kept.')
      : skipped ? this.host.L(
          '已跳过 ' + skipped + ' 个无效数字，原值不变',
          'Skipped ' + skipped + ' invalid numeric cells. Original values kept.',
        )
      : this.host.L('已粘贴 ', 'Pasted ') + (fill ? 1 : rows.size) + this.host.L(' 行', ' rows')
    this.host.toast(message, this.host.L('撤销', 'Undo'), () => this.host.undo())
  }

  clearCells(ctx: Ctx, rect: SelectionBounds | null = null): void {
    const active = this.host.getActiveCell()
    const doc = this.host.getDoc()
    if (!doc || active?.block !== ctx.b.id || ctx.locked || this.host.getContext(ctx.b.id) !== ctx) return
    // Do not open an undo group for protected or already-empty cells.
    // Store only the affected rows, even for a large rectangular selection.
    const writable = (rec: Page, prop: Column | undefined): prop is Column => {
      if (!isColumnWritableForGridWrite(
        prop, type => this.host.isReadOnlyType(type),
        prop ? this.host.isColumnLocked(ctx, prop) : false, true,
      )) return false
      if (prop.type === 'relation' && !this.host.canSetRelation(doc, prop, rec, [])) return false
      const value = this.host.readCell(doc, rec, prop)
      return value != null && value !== '' && !(prop.type === 'check' && value === false) &&
        !(Array.isArray(value) && value.length === 0)
    }
    const rows = new Set<Page>()
    this.visitSelectedCells(ctx, rect, (rec, prop) => {
      if (rec && rec.db === ctx.db.id && !rows.has(rec) && !rec.locked && this.host.canEditPage(rec) && writable(rec, prop)) rows.add(rec)
    })
    if (!rows.size) return
    this.host.changeRecords(ctx, rows, () => {
      this.visitSelectedCells(ctx, rect, (rec, prop) => {
        if (rec && rows.has(rec) && writable(rec, prop)) {
          this.host.writeCell(doc, rec, prop, emptyValueForColumnType(prop.type))
        }
      })
    }, this.host.L('清空单元格', 'Clear cells'))
  }

  handleClipboard(e: ClipboardEvent, cut: boolean): void {
    const el = document.activeElement
    const active = this.host.getActiveCell()
    const doc = this.host.getDoc()
    if (
      !doc ||
      !e.clipboardData ||
      e.defaultPrevented ||
      !active ||
      !(el instanceof HTMLElement) ||
      !el.classList.contains('db-cell') ||
      this.selection.isCoveredCell(el)
    ) {
      return
    }
    if (
      el.closest<HTMLElement>('.database')?.dataset.block !== active.block ||
      el.closest<HTMLElement>('.db-row')?.dataset.row !== active.p ||
      el.dataset.col !== active.c
    ) {
      return
    }
    const ctx = this.host.getContext(active.block)
    if (!ctx) return
    const [x1, x2, y1, y2] = this.selection.getBounds(ctx)
    if (x1 < 0 || y1 < 0 || x2 >= ctx.cols.length || y2 >= ctx.drawn.length) return
    const values = ctx.drawn
      .slice(y1, y2 + 1)
      .map((rec) => ctx.cols.slice(x1, x2 + 1).map((prop) => this.host.displayCell(doc, rec, prop)))
    this.host.stop(e)
    e.clipboardData.setData('text/plain', this.host.formatTsv(values))
    const sel = this.selection.selectionFor(ctx.b.id)
    const multiple = sel.ranges.length > 1
    if (cut) this.clearCells(ctx, [x1, x2, y1, y2])
    if (multiple) {
      this.host.toast(
        this.host.L('仅复制最后一个选区，其他区域已保留', 'Only the last range was copied. Other cells were left intact.'),
      )
    }
  }

  handleCellKeydown(
    e: KeyboardEvent,
    ctx: Ctx,
    page: Page,
    col: Column,
    el: HTMLElement,
  ): void {
    if (e.isComposing || e.keyCode === 229 || e.target !== el || this.selection.isCoveredCell(el)) return
    const delta = resolveArrowDelta(e.key)
    if (delta) {
      this.host.stop(e)
      this.stepCell(ctx, page, col, delta[0], delta[1], e.shiftKey)
      return
    }
    if (e.key === 'Tab') {
      this.host.stop(e)
      this.stepCell(ctx, page, col, 0, e.shiftKey ? -1 : 1)
      return
    }
    if (e.key === 'Home' && (e.metaKey || e.ctrlKey)) {
      this.host.stop(e)
      const first = ctx.drawn[0]
      const col0 = ctx.cols[0]
      if (first && col0) {
        this.host.getController(ctx.b.id)?.scrollToCell(first.id, col0.id, true, 0)
        this.selection.activateCell(findMountedCellElement(ctx.b.id, first.id, col0.id, document, 0), true, e.shiftKey)
      }
      return
    }
    if (e.key === 'End' && (e.metaKey || e.ctrlKey)) {
      this.host.stop(e)
      const last = ctx.drawn[ctx.drawn.length - 1]
      const colLast = ctx.cols[ctx.cols.length - 1]
      if (last && colLast) {
        const idx = ctx.drawn.length - 1
        this.host.getController(ctx.b.id)?.scrollToCell(last.id, colLast.id, false, idx)
        this.selection.activateCell(findMountedCellElement(ctx.b.id, last.id, colLast.id, document, idx), true, e.shiftKey)
      }
      return
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      this.host.stop(e)
      const curIdx = this.selection.getDrawnIndex(ctx, page.id)
      const idx = computePageJumpRow(curIdx, e.key === 'PageDown' ? 1 : -1, ctx.drawn.length, 15)
      const target = idx >= 0 ? ctx.drawn[idx] : undefined
      if (target) {
        this.host.getController(ctx.b.id)?.scrollToCell(target.id, col.id, false, idx)
        this.selection.activateCell(findMountedCellElement(ctx.b.id, target.id, col.id, document, idx), true, e.shiftKey)
      }
      return
    }
    if (e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey) && !e.altKey && ctx.drawn.length && ctx.cols.length) {
      this.host.stop(e)
      this.selection.selectAllCells(ctx, page, col)
      return
    }
    if (e.key === 'Escape') {
      this.host.stop(e)
      this.selection.clearCellSelection(ctx)
      // Keep keyboard navigation inside this table after leaving a cell.
      ctx.root.focus({preventScroll: true})
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      this.host.stop(e)
      ctx.open(page)
      return
    }
    if (e.key === ' ' && e.shiftKey) {
      this.host.stop(e)
      if (!ctx.locked && !page.locked && this.host.canEditPage(page)) {
        this.selection.toggleRow(ctx, page)
      }
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey || ctx.locked || page.locked) return
    if (e.key === 'Backspace' || e.key === 'Delete') {
      this.host.stop(e)
      this.clearCells(ctx)
      return
    }
    if (e.key === 'Enter' || e.key === 'F2' || e.key === ' ') {
      this.host.stop(e)
      this.host.getController(ctx.b.id)?.scrollToCell(page.id, col.id)
      this.host.editCell(ctx, page, col, el, {
        select: e.key === 'Enter',
      })
      return
    }
    if (e.key.length === 1 && col.type !== 'check') {
      this.host.stop(e)
      this.host.getController(ctx.b.id)?.scrollToCell(page.id, col.id)
      this.host.editCell(ctx, page, col, el, {
        initial: e.key,
      })
    }
  }

  handleDocumentKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' && e.key !== 'Delete' && e.key !== 'Backspace') return
    const target =
      e.target instanceof Element ? e.target : e.target instanceof Node ? e.target.parentElement : null
    if (
      !target ||
      e.defaultPrevented ||
      e.isComposing ||
      e.keyCode === 229 ||
      this.selection.isCoveredCell(target) ||
      target.closest('textarea,.picker,[contenteditable=true],[contenteditable=plaintext-only],#dialog') ||
      (target.matches('input') && !target.matches('.row-selector input'))
    ) {
      return
    }
    // There may be a valid selection in every inline database. A key sent to
    // the body or an unrelated toolbar never authorizes acting on any of them.
    const table = target.closest<HTMLElement>('.database')
    if (!table?.isConnected) return
    const blockId = table.dataset.block
    if (!blockId) return
    const ctx = this.host.getContext(blockId)
    if (!ctx || ctx.root !== table || !this.selection.selectedCount(ctx.b.id)) return
    if (e.key === 'Escape') {
      this.host.stop(e)
      this.selection.selectedIds(ctx).clear()
      this.selection.updateSelected(ctx)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      this.host.stop(e)
      this.selection.removeRows(ctx, this.selection.selectedRows(ctx))
    }
  }

  private fillPosition(drag: FillDragState, e: PointerEvent) {
    const ctx = this.host.getContext(drag.block)
    if (!ctx || ctx.locked || ctx.drawn !== drag.drawn || ctx.cols !== drag.cols) return
    const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.db-cell')
    if (!cell || cell.closest('.database') !== ctx.root) return
    const row = cell.closest<HTMLElement>('.db-row')
    const r = this.selection.getDrawnIndex(ctx, row?.dataset.row, row)
    const c = Number(cell.dataset.colIdx)
    if (r < 0 || !Number.isInteger(c) || c < 0 || c >= ctx.cols.length) return
    return computeFillDragTarget(drag.source, r, c)
  }

  private clearFillPreview(): void {
    for (const el of document.querySelectorAll('.db-cell.in-fill-preview')) el.classList.remove('in-fill-preview')
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.fillDrag && (e.buttons & 1)) {
      if (this.fillDrag.pointerId !== e.pointerId) return
      const ctrl = this.host.getController(this.fillDrag.block)
      const ctx = this.host.getContext(this.fillDrag.block)
      if (!ctx) return
      this.autoScroller.update(ctrl?.vscroll ?? null, e.clientX, e.clientY)
      const next = this.fillPosition(this.fillDrag, e)
      if (!next) {
        this.clearFillPreview()
        return
      }
      this.fillDrag.axis = next.axis
      this.fillDrag.target = next.target
      const s = this.fillDrag.source
      const t = this.fillDrag.target
      const rowNodes = ctx.root.querySelectorAll<HTMLElement>('.db-row')
      for (let i = 0; i < rowNodes.length; i++) {
        const rowEl = rowNodes[i]
        const ry = this.selection.getDrawnIndex(ctx, rowEl.dataset.row, rowEl)
        const cellNodes = rowEl.querySelectorAll<HTMLElement>('.db-cell')
        for (let j = 0; j < cellNodes.length; j++) {
          const cellEl = cellNodes[j]
          const cx = Number(cellEl.dataset.colIdx)
          cellEl.classList.toggle('in-fill-preview', isCellInFillPreview(s, t, ry, cx))
        }
      }
      return
    }
    if (!this.rangeDrag || !(e.buttons & 1) || this.host.hasPop()) return
    if (!this.rangeDrag.moved && Math.hypot(e.clientX - this.rangeDrag.x, e.clientY - this.rangeDrag.y) < 5) return
    const ctrl = this.host.getController(this.rangeDrag.block)
    this.autoScroller.update(ctrl?.vscroll ?? null, e.clientX, e.clientY)
    const hit = document.elementFromPoint(e.clientX, e.clientY)
    const target = hit instanceof Element ? hit.closest<HTMLElement>('.db-cell') : null
    if (!target || target.closest<HTMLElement>('.database')?.dataset.block !== this.rangeDrag.block) return
    if (!this.rangeDrag.moved) {
      if (target === this.rangeDrag.el) return
      this.rangeDrag.moved = true
      this.selection.activateCell(this.rangeDrag.el, true)
    }
    if (!target.classList.contains('focused')) {
      this.selection.activateCell(target, true, true)
    }
  }

  private endDrag(e?: PointerEvent): void {
    if (e && this.fillDrag && this.fillDrag.pointerId !== e.pointerId) return
    this.autoScroller.stop()
    if (this.fillDrag) {
      const drag = this.fillDrag
      this.fillDrag = null
      this.clearFillPreview()
      if (e?.type === 'pointerup') {
        const hit = this.fillPosition(drag, e)
        if (hit) this.applyFillDrag({ ...drag, ...hit }, e.altKey)
        this.suppressNextClick()
      }
    }
    if (this.rangeDrag?.moved) {
      this.suppressNextClick()
    }
    this.rangeDrag = null
  }

  private suppressNextClick(): void {
    this.ignoreNextClick = true
    setTimeout(() => {
      this.ignoreNextClick = false
    }, 0)
  }

  bindGlobalListeners(): () => void {
    if (this.listenersDisposer) return this.listenersDisposer
    const onPointerMove = (e: PointerEvent): void => this.handlePointerMove(e)
    const onEndDrag = (e: PointerEvent): void => this.endDrag(e)
    const onBlur = (): void => this.endDrag()
    const cancelFill = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !this.fillDrag) return
      this.host.stop(e)
      this.endDrag()
    }
    const onDragOver = (e: DragEvent): void => {
      if (this.host.getDragType() !== 'dbrow') return
      const vscroll = e.target instanceof Element ? e.target.closest<HTMLElement>('.db-vscroll') : null
      if (vscroll) this.autoScroller.update(vscroll, e.clientX, e.clientY)
    }
    const onStopScroll = (): void => this.autoScroller.stop()
    const onOutsidePointerDown = (e: PointerEvent): void => {
      this.selection.clearSelectionsOnOutsidePointerDown(e.target)
    }
    const onCopy = (e: ClipboardEvent): void => this.handleClipboard(e, false)
    const onCut = (e: ClipboardEvent): void => this.handleClipboard(e, true)
    const onDocKeydown = (e: KeyboardEvent): void => this.handleDocumentKeydown(e)

    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('dragend', onStopScroll, true)
    document.addEventListener('drop', onStopScroll, true)
    window.addEventListener('pointerup', onEndDrag)
    window.addEventListener('pointercancel', onEndDrag)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', cancelFill, true)
    document.addEventListener('pointerdown', onOutsidePointerDown, true)
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCut)
    document.addEventListener('keydown', onDocKeydown)

    const dispose = (): void => {
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragend', onStopScroll, true)
      document.removeEventListener('drop', onStopScroll, true)
      window.removeEventListener('pointerup', onEndDrag)
      window.removeEventListener('pointercancel', onEndDrag)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', cancelFill, true)
      this.endDrag()
      document.removeEventListener('pointerdown', onOutsidePointerDown, true)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCut)
      document.removeEventListener('keydown', onDocKeydown)
      this.autoScroller.stop()
      if (this.listenersDisposer === dispose) this.listenersDisposer = null
    }
    this.listenersDisposer = dispose
    return dispose
  }

  disposeGlobalListeners(): void {
    this.listenersDisposer?.()
  }

  hasMultiSelection(blockId: string): boolean {
    return isMultiCellSelection(this.selection.peekSelection(blockId))
  }
}
