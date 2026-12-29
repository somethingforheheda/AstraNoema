import {beginColumnDrag,columnOrderForMove} from './column-drag.js'
import {TableSummaryManager,summaryFooterHeight} from './database-summary.js'
import type {PatchableSummaryEntry,SummaryColumnMetrics,SummaryFooterEntry} from './database-summary.js'
import {findMountedCellElement,reconcileRange} from './database-selection.js'
import type {SelectionAxes} from './database-selection.js'
import {buildTableFlatItems,isContainedNode} from './database-rows.js'
import type {DatabaseRowsContext as DatabaseContext,VirtualItem,VirtualRowItem} from './database-rows.js'
import type {Column,DragState,FilterRule,Page} from './types.js'
import {S,change,title} from './state.js'
import {column,display,clamp,matches} from './model.js'
import {getFormulaGraph} from './formula.js'
import {h,div,span,icon,btn,ib,item,pos,checkbox,pref,L,stop,dragResize} from './ui.js'
import {columnMenu,chooseColumnType,viewChange,typeIcon} from './properties.js'
import {settings} from './views.js'
import {animateUI,moving} from './motion.js'
import {filteredView} from './view-filters.js'
import {AdaptiveVirtualizer,computeColumnMetrics,computeScrollMapping,computeVisibleColumns,toScrollTopForLogical,toVisualTop} from './db-virtual.js'
import {requireDoc,activePopover,fillCellNode,makeCellNode,positionColumnElement,reconcileCellPicker,repositionTablePopover} from './database-cells.js'
import type {CellEnvironment,ActiveCellEditor} from './database-cells.js'

interface ScrollMapping {
  realHeight: number
  virtualHeight: number
  compressed: boolean
  scale: number
}

interface VerticalWindow {
  startIndex: number
  endIndex: number
  anchorIndex: number
  mountedIndices: number[]
  mapping: ScrollMapping
  logicalScrollTop: number
}

interface FenwickTreeLike {
  readonly length: number
  readonly total: number
  get(index: number): number
  offsetOf(index: number): number
}

interface VirtualizerLike {
  readonly tree: FenwickTreeLike
  resetHeights(heights: ArrayLike<number>): void
  updateHeight(index: number, measuredHeight: number, anchorIndex: number): {delta: number; scrollAdjust: number}
  computeWindow(scrollTop: number, viewportHeight: number, nowMs: number, pinnedRows?: Iterable<number>): VerticalWindow
}

interface VisibleColumnRange {
  frozenIndices: number[]
  scrollStart: number
  scrollEnd: number
  mountedIndices: number[]
}

interface ScrollMemoryEntry {
  top: number
  left: number
}

interface WrapColumnSpec {
  c: Column
  x: number
  signature: string
}

interface WrappedCellHeight {
  signature: string
  text: string
  height: number
}

interface WrappedRowHeightRecord {
  signature: string
  cells: Map<string, WrappedCellHeight>
  height: number
}

interface MountedEntryBase {
  el: HTMLElement
  itemKey: string
  item: VirtualItem
  colMap: Map<number, HTMLElement> | null
  anim?: Animation | null
  measureDirty?: boolean
  heightSignature?: string
  observedCells?: Map<HTMLElement, Element[]>
}

interface MountedRowEntry extends MountedEntryBase {
  item: VirtualRowItem
  colMap: Map<number, HTMLElement>
  checkEl: HTMLInputElement | null
  rowNoEl: HTMLElement | null
  tailEl: HTMLElement | null
}

type MountedEntry = MountedRowEntry | MountedEntryBase

interface ObservedCellContent {
  entry: MountedRowEntry
  width: number
  height: number
}

type ColumnDragState = DragState & {
  type: 'dbcol'
  col: Column
  block: string
  view: string
}

const scrollMemory=new Map<string, ScrollMemoryEntry>()
function isMountedRowEntry(entry: MountedEntry): entry is MountedRowEntry {
  return entry.item.kind==='row'&&entry.colMap!==null
}

function baseRowHeight(ctx: DatabaseContext): number {
  if(ctx.v.compact)return 29
  if(typeof matchMedia==='function'&&matchMedia('(max-width:680px)').matches)return 45
  return 37
}
function width(ctx: DatabaseContext, c: Column): number {return ctx.v.widths?.[c.id]||c.width||160}
// Reserve enough room to navigate the unfrozen side even when the AI
// sidebar narrows the table, without overwriting the user's saved choice.
const tableTail=72
export function frozenColumns(widths: number[], requested: number, available: number, gutter: number): number {
  if(requested<1)return 0
  let count=0,used=gutter
  const limit=Math.min(requested,widths.length)
  const budget=available-Math.min(220,Math.max(148,Math.round(available*.32)))
  while(count<limit&&used+widths[count]<=budget)used+=widths[count++]
  return count
}
function requestedFrozenCount(ctx: DatabaseContext): number {
  const freezeId=ctx.v.freeze
  if(!freezeId)return 0
  const direct=ctx.cols.findIndex(c=>c.id===freezeId)
  if(direct>=0)return direct+1
  // If the freeze-boundary column is hidden while still in schema, keep
  // visible columns before it frozen rather than dropping all frozen columns.
  const dbCols=ctx.db.columns
  const colOrder=ctx.v.columnOrder
  const ordered: Column[]=colOrder
    ?[...colOrder.map(id=>dbCols.find(c=>c.id===id)).filter((c): c is Column=>Boolean(c)),...dbCols.filter(c=>!colOrder.includes(c.id))]
    :dbCols
  const fullIdx=ordered.findIndex(c=>c.id===freezeId)
  if(fullIdx<0)return 0
  const visibleIds=new Set(ctx.cols.map(c=>c.id))
  let count=0
  for(let i=0;i<fullIdx;i++)if(visibleIds.has(ordered[i].id))count++
  return count
}

export function cellScrollLeft(
  metrics: Pick<SummaryColumnMetrics, 'count' | 'frozenCount' | 'frozenWidth' | 'lefts' | 'widths' | 'tailWidth'>,
  index: number,
  left: number,
  viewport: number,
  rowStart=false,
): number {
  // Explicit jumps to the start must reveal the adjacent data columns too.
  // Vertical travel inside a frozen cell keeps the horizontal viewport.
  if(rowStart&&index===0)return 0
  if(index<metrics.frozenCount||index>=metrics.count)return left
  const start=metrics.lefts[index],colWidth=metrics.widths[index]
  const room=viewport-metrics.frozenWidth
  const trailing=index===metrics.count-1?metrics.tailWidth:0
  // Reveal both header actions at the last cell, as long as the cell
  // itself fits. On a phone, prefer its contents to the trailing tools.
  const end=start+colWidth+Math.min(trailing,Math.max(0,room-colWidth))
  if(colWidth>room||start<left+metrics.frozenWidth)return Math.max(0,start-metrics.frozenWidth)
  if(end>left+viewport)return Math.max(0,end-viewport)
  return left
}
function gutterWidthFor(ctx: DatabaseContext, environment: TableEnvironment): number {
  const mobile=typeof matchMedia==='function'&&matchMedia('(max-width:680px)').matches
  const compact=mobile&&matchMedia('(hover:hover) and (pointer:fine)').matches
  const toolsW=ctx.locked?0:(mobile?(compact||environment.selectionStore.selectedCount(ctx.b.id)?28:0):70)
  return toolsW+(ctx.v.rowNumbers?(mobile?32:42):0)
}
function columnAffectsView(ctx: DatabaseContext, colId: string): boolean {
  const v=filteredView(ctx)
  const depCols=getFormulaGraph(ctx.db).getAffectedColumns(colId)
  const affected=new Set<string>([colId,...depCols])
  if(v.group&&affected.has(v.group))return true
  if(v.subGroup&&affected.has(v.subGroup))return true
  if((v.sorts||[]).some(s=>affected.has(s.col)))return true
  if((v.colors||[]).some(r=>Boolean(r.col&&affected.has(r.col))))return true
  const hasFilter=(rules: readonly FilterRule[] | undefined): boolean=>(rules||[]).some(f=>f.filters?hasFilter(f.filters):Boolean(f.col&&affected.has(f.col)))
  if(hasFilter(v.filters))return true
  if(S.query[ctx.b.id]?.trim())return true
  return false
}

// Readers always follow the live controller; a remount can replace it mid-drag.
export interface TableEnvironment extends CellEnvironment {
  readonly controllers: ReadonlyMap<string,VirtualTableController>
}

/**
 * Bidirectional Virtual Table Controller (one independent instance per database block).
 * Manages Fenwick tree dynamic row heights, horizontal column virtualization, frozen columns,
 * node recycling, scroll anchoring, pinned active cell, and fine-grained incremental patching.
 */
export class VirtualTableController{
  private readonly environment:TableEnvironment
  ctx: DatabaseContext
  virtualizer: VirtualizerLike
  flatItems: VirtualItem[]
  rowIdToFlat: Map<string, number | number[]>
  axes: SelectionAxes | null
  heightCache: Map<string, WrappedRowHeightRecord>
  pendingMeasurements: Map<number, MountedRowEntry>
  observedContents: Map<Element, ObservedCellContent>
  wrapColumns: WrapColumnSpec[]
  mounted: Map<number, MountedEntry>
  rowPool: MountedRowEntry[]
  headCells: Map<number, HTMLElement>
  scrollFrame: number
  measureFrame: number
  summary: TableSummaryManager
  lastAnchorIndex: number
  lastColKey: string
  metrics: SummaryColumnMetrics
  columnMove: ReturnType<typeof beginColumnDrag> | null = null
  previewWidths: Map<string, number>
  resizingColId: string | null
  cancelWidth: (()=>void)|null=null
  wasHidden: boolean
  pendingScrollRestore: ScrollMemoryEntry | null
  baseHeight: number = 36
  heightSignature: string = ''
  destroyed: boolean
  resizeObs: ResizeObserver | null
  viewportObs: ResizeObserver | null
  vscroll: HTMLElement
  grid: HTMLElement
  head: HTMLElement
  body: HTMLElement
  footer: SummaryFooterEntry | null
  emptyHint: HTMLElement
  onScrollBound: ()=>void
  onWindowResizeBound: ()=>void
  constructor(ctx: DatabaseContext,environment:TableEnvironment){
    this.environment=environment
    this.ctx=ctx
    this.virtualizer=new AdaptiveVirtualizer(5,14)
    this.flatItems=[]
    this.rowIdToFlat=new Map()
    this.axes=null
    this.heightCache=new Map()
    this.pendingMeasurements=new Map()
    this.observedContents=new Map()
    this.wrapColumns=[]
    this.mounted=new Map() // flatIndex -> {el, itemKey, item, colMap: Map<colIdx, HTMLElement>}
    this.rowPool=[] // recycled data-row DOM entries for zero-churn fast scrolling
    this.headCells=new Map() // colIdx -> HTMLElement
    this.scrollFrame=0
    this.measureFrame=0
    this.summary=new TableSummaryManager(positionColumnElement)
    this.footer=null
    this.lastAnchorIndex=0
    this.lastColKey=''
    this.metrics=computeColumnMetrics([],0,0,tableTail)
    this.previewWidths=new Map()
    this.resizingColId=null
    this.wasHidden=false
    this.pendingScrollRestore=null
    this.destroyed=false
    this.resizeObs=typeof ResizeObserver==='function'?new ResizeObserver(entries=>this.onResize(entries)):null

    this.vscroll=div('db-vscroll')
    this.grid=h('div',{class:'db-grid db-vgrid',role:'grid'})
    this.head=h('div',{class:'db-head db-vhead',role:'row'})
    this.body=div('db-vbody')
    this.emptyHint=div('db-empty-hint',L('没有符合当前筛选或搜索条件的记录','No pages match the current filters or search'))
    this.emptyHint.hidden=true

    this.grid.append(this.head,this.body,this.emptyHint)
    this.vscroll.append(this.grid)

    this.onScrollBound=()=>{
      if(this.vscroll.isConnected&&this.vscroll.clientWidth>0){
        this.pendingScrollRestore=null
        const mem=scrollMemory.get(this.ctx.b.id)||{top:0,left:0}
        mem.top=this.vscroll.scrollTop
        mem.left=this.vscroll.scrollLeft
        scrollMemory.set(this.ctx.b.id,mem)
      }
      if(!this.scrollFrame){
        this.scrollFrame=requestAnimationFrame(()=>{
          this.scrollFrame=0
          if(!this.destroyed)this.renderWindow()
        })
      }
    }
    this.vscroll.addEventListener('scroll',this.onScrollBound,{passive:true})
    this.onWindowResizeBound=()=>{
      if(this.destroyed)return
      if(!this.vscroll.isConnected||!this.vscroll.clientWidth){
        this.wasHidden=true
        return
      }
      const restoring=this.wasHidden||!!this.pendingScrollRestore
      const saved=this.pendingScrollRestore||(this.wasHidden?scrollMemory.get(this.ctx.b.id)||null:null)
      this.wasHidden=false
      this.pendingScrollRestore=null
      const prevGutter=this.metrics.gutterWidth
      const prevFrozen=this.metrics.frozenCount
      const prevBase=this.baseHeight
      const active=document.activeElement instanceof HTMLElement?document.activeElement:null
      const cellEl=active?.matches('.db-cell')&&this.body.contains(active)?active:null
      const rowId=cellEl?.closest<HTMLElement>('[data-row]')?.dataset.row
      const colId=cellEl?.dataset.col
      const origin=activePopover()?.cellOrigin
      const editor: ActiveCellEditor | null=origin?{block:origin.block,rowId:origin.row,colId:origin.col}:this.environment.editingCell
      this.computeMetrics()
      // A freeze boundary only changes positioning. Retain the mounted
      // cells so focus, selected ranges and attached editors stay alive.
      if(prevGutter!==this.metrics.gutterWidth||prevBase!==this.baseHeight){
        if(restoring&&saved){
          this.vscroll.scrollTop=saved.top
          this.vscroll.scrollLeft=saved.left
        }
        this.updateData(this.ctx,false)
        reconcileCellPicker(this.environment,this.ctx)
        // Row-height or gutter changes really do replace the rows. Only
        // restore focus if this exact cell held it before the layout change.
        if(rowId&&colId&&document.activeElement===document.body){
          this.scrollToCell(rowId,colId)
          findMountedCellElement(this.ctx.b.id,rowId,colId)?.focus({preventScroll:true})
        }else if(editor?.block===this.ctx.b.id){
          // The input owns focus while its row is rebuilt. Keep the anchor
          // visible if its height changed or it is no longer frozen.
          this.scrollToCell(editor.rowId,editor.colId)
        }
        repositionTablePopover(this.environment,this.ctx)
        return
      }
      this.head.style.width=this.metrics.totalWidth+'px'
      this.body.style.width=this.metrics.totalWidth+'px'
      this.updateLayoutClasses()
      if(restoring&&saved){
        this.vscroll.scrollTop=saved.top
        this.vscroll.scrollLeft=saved.left
      }
      this.clampScroll()
      if(cellEl&&colId){
        const x=Number(cellEl.dataset.colIdx)
        this.vscroll.scrollLeft=cellScrollLeft(this.metrics,x,this.vscroll.scrollLeft,this.getViewportSize().vw)
      }else if(editor?.block===this.ctx.b.id&&prevFrozen>this.metrics.frozenCount){
        const ex=this.ctx.cols.findIndex(c=>c.id===editor.colId)
        if(ex>=this.metrics.frozenCount&&ex<prevFrozen){
          this.vscroll.scrollLeft=cellScrollLeft(this.metrics,ex,this.vscroll.scrollLeft,this.getViewportSize().vw)
        }
      }
      this.renderWindow()
      repositionTablePopover(this.environment,this.ctx)
      if(this.wrapColumns.length)this.measureWrappedRows(this.mounted)
    }
    window.addEventListener('resize',this.onWindowResizeBound,{passive:true})
    window.addEventListener('orientationchange',this.onWindowResizeBound,{passive:true})
    window.addEventListener('bl:layout',this.onWindowResizeBound,{passive:true})
    window.visualViewport?.addEventListener('resize',this.onWindowResizeBound,{passive:true})

    this.viewportObs=typeof ResizeObserver==='function'?new ResizeObserver(this.onWindowResizeBound):null
    this.viewportObs?.observe(this.vscroll)
    this.updateData(ctx,true)
    if(!this.vscroll.isConnected){
      queueMicrotask(()=>{
        if(!this.destroyed&&this.vscroll.isConnected&&this.vscroll.clientWidth>0)this.onWindowResizeBound()
      })
    }
  }

  cancelColumnMove(): void {
    this.columnMove?.cancel()
    if(S.drag?.type==='dbcol'&&S.drag.owner===this)S.drag=null
  }

  cancelRowAnimation(entry: MountedEntry): void {
    const anim=entry.anim
    if(anim){
      entry.anim=null
      anim.cancel()
    }
  }

  runRowAnimation(entry: MountedEntry, frames: Keyframe[], duration: number): void {
    this.cancelRowAnimation(entry)
    let anim: Animation | null=null
    anim=animateUI(entry.el,frames,duration,undefined,()=>{
      if(anim&&entry.anim===anim)entry.anim=null
    })||null
    entry.anim=anim
  }

  destroy(): void {
    this.destroyed=true
    this.cancelWidth?.()
    this.cancelColumnMove()
    if(this.scrollFrame)cancelAnimationFrame(this.scrollFrame)
    if(this.measureFrame)cancelAnimationFrame(this.measureFrame)
    this.summary.destroy()
    for(const entry of this.mounted.values())this.cancelRowAnimation(entry)
    this.vscroll.removeEventListener('scroll',this.onScrollBound)
    window.removeEventListener('resize',this.onWindowResizeBound)
    window.removeEventListener('orientationchange',this.onWindowResizeBound)
    window.removeEventListener('bl:layout',this.onWindowResizeBound)
    window.visualViewport?.removeEventListener('resize',this.onWindowResizeBound)
    this.resizeObs?.disconnect()
    this.viewportObs?.disconnect()
    this.pendingMeasurements.clear()
    this.observedContents.clear()
    this.heightCache.clear()
    this.previewWidths.clear()
    this.resizingColId=null
    this.mounted.clear()
    this.rowPool.length=0
    this.headCells.clear()
  }

  clampScroll(): void {
    if(!this.vscroll.isConnected||!this.vscroll.clientWidth)return
    const {vh,vw}=this.getViewportSize()
    const maxLeft=Math.max(0,this.metrics.totalWidth-vw)
    const nextLeft=clamp(this.vscroll.scrollLeft,0,maxLeft)
    if(nextLeft!==this.vscroll.scrollLeft)this.vscroll.scrollLeft=nextLeft
    const virtualH=computeScrollMapping(this.virtualizer.tree.total,vh).virtualHeight
    const maxTop=Math.max(0,virtualH-vh)
    const nextTop=clamp(this.vscroll.scrollTop,0,maxTop)
    if(nextTop!==this.vscroll.scrollTop)this.vscroll.scrollTop=nextTop
    const mem=scrollMemory.get(this.ctx.b.id)
    if(mem&&(mem.left!==this.vscroll.scrollLeft||mem.top!==this.vscroll.scrollTop)){
      mem.left=this.vscroll.scrollLeft
      mem.top=this.vscroll.scrollTop
    }
  }

  computeMetrics(): void {
    const ctx=this.ctx
    const widths=ctx.cols.map(c=>this.previewWidths.get(c.id)??width(ctx,c))
    const gutter=gutterWidthFor(ctx,this.environment)
    const available=this.vscroll.clientWidth
    // In split view recover modest overflow from default widths only. Never
    // persist the adaptation or override explicit column sizing.
    if((ctx.p.database||ctx.expanded)&&available>=560&&!Object.keys(ctx.v.widths||{}).length&&!this.previewWidths.size){
      const total=widths.reduce((sum,w)=>sum+w,0)
      const remaining=available-gutter-tableTail
      if(total>remaining&&remaining>=total*.76){
        const factor=remaining/total
        widths.forEach((w,i)=>{widths[i]=Math.max(Math.min(86,w),Math.floor(w*factor))})
      }
    }
    const requested=requestedFrozenCount(ctx)
    const frozen=frozenColumns(widths,requested,available||ctx.root?.clientWidth||window.innerWidth,gutter)
    this.metrics=computeColumnMetrics(widths,frozen,gutter,tableTail)
    this.baseHeight=baseRowHeight(ctx)
    const styleKey=JSON.stringify([this.baseHeight,!!ctx.v.compact,window.innerWidth,available,ctx.v.showPageIcon!==false])
    this.wrapColumns=[]
    for(let x=0;x<ctx.cols.length;x++){
      const c=ctx.cols[x]
      if(ctx.v.wrap?.[c.id]??ctx.v.wrapAll){
        this.wrapColumns.push({c,x,signature:JSON.stringify([styleKey,c.id,c.type,this.metrics.widths[x]])})
      }
    }
    this.heightSignature=JSON.stringify(this.wrapColumns.map(w=>w.signature))
    if(!this.wrapColumns.length)this.heightCache.clear()
  }

  wrappedHeightRecord(item: VirtualRowItem): WrappedRowHeightRecord {
    const doc=requireDoc()
    const previous=this.heightCache.get(item.key)
    const cells=new Map<string, WrappedCellHeight>()
    let height=this.baseHeight
    for(const {c,x,signature:colSignature} of this.wrapColumns){
      const signature=c.type==='title'?colSignature+'|'+JSON.stringify([item.tree?.depth,item.tree?.count,item.tree?.closed]):colSignature
      const text=display(doc,item.p,c)
      let cached=previous?.cells.get(c.id)
      if(!cached||cached.signature!==signature||cached.text!==text){
        // Only an estimate: explicit newlines count even in very short strings.
        // The 12-line cap never applies to natural DOM measurements.
        const charsPerLine=Math.max(6,Math.floor((Math.max(60,this.metrics.widths[x])-18)/11))
        let lines=0
        for(const part of text.split(/\r\n?|\n/))lines+=Math.max(1,Math.ceil(part.length/charsPerLine))
        cached={signature,text,height:Math.max(this.baseHeight,Math.min(12,lines)*20+(this.ctx.v.compact?8:16))}
      }
      cells.set(c.id,cached)
      height=Math.max(height,cached.height)
    }
    const record: WrappedRowHeightRecord={signature:this.heightSignature,cells,height}
    this.heightCache.set(item.key,record)
    return record
  }

  buildFlatItems(): void {
    const doc=requireDoc()
    const ctx=this.ctx
    this.footer?.el.remove()
    this.footer=null
    const plan=buildTableFlatItems(doc,ctx,baseRowHeight(ctx),this.wrapColumns.length>0,item=>this.wrappedHeightRecord(item).height)
    if(plan.footerItem){
      this.footer=this.summary.createFooter(plan.footerItem,this.metrics)
      this.grid.append(this.footer.el)
    }
    ctx.drawn=plan.drawn
    ctx.drawnIndex=plan.drawnIndex
    this.flatItems=plan.items
    this.rowIdToFlat=plan.rowIdToFlat
    const active=S.cell?.block===ctx.b.id?S.cell:null
    const cursor=reconcileRange(this.environment.selectionStore.selectionFor(ctx.b.id),active,this.axes,plan.drawn,ctx.cols,plan.drawnIndex)
    if(active)S.cell=cursor
    this.axes={rows:plan.drawn,cols:ctx.cols}
    this.virtualizer.resetHeights(plan.heights)
  }

  updateLayoutClasses(): void {
    const ctx=this.ctx,{v,db}=ctx
    this.grid.className='db-grid db-vgrid'+(v.lines===false?' borderless':'')+(v.compact?' compact-rows':'')
    this.grid.style.setProperty('--db-add-inset',this.metrics.gutterWidth+'px')
    this.grid.setAttribute('aria-label',db.title||title(ctx.p))
    const fullPage=!!(ctx.p.database||ctx.expanded)
    const inlineVirtual=!fullPage&&(this.flatItems.length>40||ctx.cols.length>12)
    this.vscroll.classList.toggle('full-vscroll',fullPage)
    this.vscroll.classList.toggle('inline-vscroll',inlineVirtual)
    this.vscroll.classList.toggle('natural-vscroll',!fullPage&&!inlineVirtual)
  }

  updateData(ctx: DatabaseContext, restoreScroll=false): void {
    this.cancelColumnMove()
    // Snapshot visible item positions for bounded, interruptible FLIP motion on sort/filter/group transitions
    const canAnimate=!restoreScroll&&moving()&&this.mounted.size>0&&this.mounted.size<=120
    const beforePos=canAnimate?new Map<string, number>():null
    const prevFlatLen=this.flatItems.length
    if(beforePos){
      const scrollTop=this.vscroll.scrollTop
      const mapping=this.virtualizer.computeWindow(scrollTop,this.getViewportSize().vh,performance.now()).mapping
      for(const [idx,entry] of this.mounted){
        if(entry.item.kind==='row'||entry.item.kind==='group'){
          const y=Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx),scrollTop,mapping))
          beforePos.set(entry.itemKey,y)
        }
      }
    }

    this.ctx=ctx
    this.computeMetrics()
    this.buildFlatItems()
    this.updateLayoutClasses()
    this.emptyHint.hidden=!(ctx.rows.length===0&&(filteredView(ctx).filters?.length||S.query[ctx.b.id]))

    // Clear stale mounted rows whose keys no longer match (keep container & scroll intact)
    this.summary.cancelPending()
    for(const entry of this.mounted.values()){
      this.unobserveRow(entry)
      this.cancelRowAnimation(entry)
      entry.el.remove()
    }
    this.mounted.clear()
    this.rowPool.length=0
    this.head.replaceChildren()
    this.headCells.clear()
    this.lastColKey=''

    this.head.style.width=this.metrics.totalWidth+'px'
    this.body.style.width=this.metrics.totalWidth+'px'

    if(restoreScroll){
      const mem=scrollMemory.get(ctx.b.id)
      if(mem){
        this.vscroll.scrollTop=mem.top
        this.vscroll.scrollLeft=mem.left
        this.pendingScrollRestore=this.vscroll.isConnected&&this.vscroll.clientWidth>0?null:{top:mem.top,left:mem.left}
      }
    }
    this.clampScroll()
    this.renderWindow()

    // Apply bounded, interruptible FLIP transition only to mounted viewport rows
    if(beforePos&&beforePos.size){
      const vh=this.getViewportSize().vh
      const scrollTop=this.vscroll.scrollTop
      const mapping=this.virtualizer.computeWindow(scrollTop,vh,performance.now()).mapping
      let animated=0,openedDown=false
      const structuralChange=this.flatItems.length!==prevFlatLen
      const fresh: Array<{entry: MountedEntry; newY: number}>=[]
      for(const [idx,entry] of this.mounted){
        if(animated>=36)break
        if(entry.item.kind!=='row'&&entry.item.kind!=='group'&&entry.item.kind!=='add')continue
        const newY=Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx),scrollTop,mapping))
        const oldY=beforePos.get(entry.itemKey)
        if(oldY!==undefined){
          const dy=oldY-newY
          if(dy<-8)openedDown=true
          if(Math.abs(dy)>=2&&Math.abs(dy)<=vh*1.15){
            this.runRowAnimation(entry,[{transform:'translate3d(0,'+oldY+'px,0)'},{transform:'translate3d(0,'+newY+'px,0)'}],225)
            animated++
          }
        }else if(structuralChange&&fresh.length<24){
          fresh.push({entry,newY})
        }
      }
      fresh.forEach(({entry,newY},i)=>{
        if(openedDown){
          const stagger=Math.min(i,5)*15
          this.runRowAnimation(entry,[
            {opacity:0,transform:'translate3d(0,'+(newY-6)+'px,0)'},
            {opacity:0,offset:0.3,transform:'translate3d(0,'+(newY-4)+'px,0)'},
            {opacity:1,transform:'translate3d(0,'+newY+'px,0)'}
          ],220+stagger)
        }else{
          this.runRowAnimation(entry,[{opacity:0.45,transform:'translate3d(0,'+(newY+5)+'px,0)'},{opacity:1,transform:'translate3d(0,'+newY+'px,0)'}],175)
        }
      })
    }
  }

  getViewportSize(): {vh: number; vw: number} {
    const fullPage=!!(this.ctx.p.database||this.ctx.expanded)
    const footerH=summaryFooterHeight(this.footer)
    const height=this.vscroll.clientHeight||(fullPage?Math.max(480,(window.innerHeight||900)-160):Math.min(680,Math.max(320,this.virtualizer.tree.total+36+footerH)))
    const vh=Math.max(1,height-36-footerH)
    const vw=this.vscroll.clientWidth||this.ctx.root?.clientWidth||window.innerWidth||1200
    return {vh,vw}
  }

  private flatPosition(rowId: string, drawnIndex?: number): number | undefined {
    const positions=this.rowIdToFlat.get(rowId)
    if(!Array.isArray(positions))return positions
    const current=drawnIndex??this.environment.selectionStore.selectionFor(this.ctx.b.id).active?.row
    return positions.find(i=>{
      const item=this.flatItems[i]
      return item.kind==='row'&&item.drawnIdx===current
    })??positions[0]
  }

  getPinnedIndices(): {pinnedRows: number[]; pinnedCols: number[]} {
    const pinnedRows: number[]=[],pinnedCols: number[]=[]
    const pin=(rowId: string | null | undefined, colId: string | null | undefined): void=>{
      if(rowId){
        const rIdx=this.flatPosition(rowId)
        if(rIdx!==undefined)pinnedRows.push(rIdx)
      }
      if(colId){
        const cIdx=this.ctx.cols.findIndex(c=>c.id===colId)
        if(cIdx>=0)pinnedCols.push(cIdx)
      }
    }
    if(this.environment.editingCell&&this.environment.editingCell.block===this.ctx.b.id)pin(this.environment.editingCell.rowId,this.environment.editingCell.colId)
    if(S.cell&&S.cell.block===this.ctx.b.id)pin(S.cell.p,S.cell.c)
    const origin=activePopover()?.cellOrigin
    if(origin&&origin.block===this.ctx.b.id)pin(origin.row,origin.col)
    if(this.resizingColId)pin(null,this.resizingColId)
    if(this.columnMove)pinnedCols.push(this.columnMove.from)
    return {pinnedRows,pinnedCols}
  }

  renderHeader(visibleCols: VisibleColumnRange): void {
    const ctx=this.ctx,{v,cols}=ctx,metrics=this.metrics
    const effectiveView=filteredView(ctx)
    const colKey=visibleCols.mountedIndices.join(',')+'|'+metrics.frozenCount+'|'+metrics.gutterWidth+'|'+ctx.locked+'|'+ctx.configLocked+'|'+JSON.stringify(effectiveView.sorts)
    if(colKey===this.lastColKey){
      for(const [x,el] of this.headCells)positionColumnElement(el,metrics,x)
      const tail=this.head.querySelector<HTMLElement>('.db-tail')
      if(tail)tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
      return
    }
    this.lastColKey=colKey
    this.head.replaceChildren()
    this.headCells.clear()

    // Sticky left gutter in header (select-all + row-no)
    if(!ctx.locked||v.rowNumbers){
      const gutter=div('db-v-gutter frozen')
      gutter.style.width=metrics.gutterWidth+'px'
      if(!ctx.locked){
        const picked=this.environment.selectionStore.selectedCount(ctx.b.id)
        const count=ctx.drawnIndex.size
        const boxes=checkbox(picked===count&&count>0,(yes)=>{
          this.environment.selectionStore.selectAllRows(ctx,yes)
        },L('选择所有行','Select all rows'))
        if(picked>0&&picked<count)boxes.indeterminate=true
        gutter.append(span('row-tools check-all',boxes))
      }
      if(v.rowNumbers)gutter.append(span('row-no','#'))
      this.head.append(gutter)
    }

    for(const x of visibleCols.mountedIndices){
      const c=cols[x]
      const el=h('div',{class:'head-cell db-vcell','data-col':c.id,'data-col-idx':String(x),role:'columnheader'})
      const name=btn(typeIcon(c,16),c.name,()=>columnMenu(ctx,c,el),'head-name')
      name.setAttribute('aria-haspopup','dialog')
      name.dataset.menuAction='column:'+c.id
      if(c.description)name.dataset.tip=c.description
      if(x===metrics.frozenCount-1){
        name.append(icon('pin',13))
        name.dataset.tip=[c.description,L('已冻结 · 点击调整','Frozen · Click to adjust')].filter(Boolean).join('\n')
      }
      const sort=(effectiveView.sorts||[]).find(s=>s.col===c.id)
      if(sort){
        el.setAttribute('aria-sort',sort.desc?'descending':'ascending')
        name.append(icon(sort.desc?'sortDown':'sortUp',14))
      }
      el.append(name)
      if(!ctx.configLocked){
        const validLayout=(): boolean=>{
          const live=this.ctx,{p,b,db}=live
          const doc=S.doc
          const views=b.views||[]
          const activeView=views.find(view=>view.id===pref.views[b.id])||views[0]
          if(this.destroyed||!this.vscroll.isConnected||live.v!==v||live.configLocked||p.locked||db.locked||db.trash||
            !doc||doc.pages[p.id]!==p||doc.dbs[db.id]!==db||doc.pages[db.page]?.locked||
            !p.blocks.includes(b)||v!==activeView)return false
          if(S.team){
            const check={db,p,b,configLocked:false}
            S.team.configureDB(check)
            if(check.configLocked||!S.team.canEdit(p))return false
          }
          return true
        }
        const size=div('col-resize')
        size.onpointerdown=e=>{
          if(e.button!==0||this.resizingColId||this.columnMove||!validLayout())return
          const {p,b,v:liveView,db,cols:liveCols,configLocked}=this.ctx
          const colIdx=liveCols.findIndex(colItem=>colItem.id===c.id)
          if(colIdx<0||configLocked)return
          const start=this.metrics.widths[colIdx],saved=liveView.widths?.[c.id]
          let next=start
          const valid=(): boolean=>validLayout()&&this.ctx.p===p&&this.ctx.b===b&&this.ctx.db===db&&this.ctx.v===liveView&&
            liveView.widths?.[c.id]===saved&&
            this.ctx.cols.some(colItem=>colItem.id===c.id)
          const reset=(): void=>{
            this.cancelWidth=null
            this.resizingColId=null
            this.previewWidths.delete(c.id)
          }
          const rollback=(): void=>{
            reset()
            if(!this.destroyed&&this.vscroll.isConnected)this.patchColumnWidth(c.id,start,false)
          }
          this.resizingColId=c.id
          this.cancelWidth=dragResize(e,(dx: number)=>{
            if(!valid())return this.cancelWidth?.()
            next=clamp(Math.round(start+dx),64,1080)
            this.patchColumnWidth(c.id,next,true)
          },()=>{
            if(!valid()||next===start)return rollback()
            reset()
            change(db.title||title(p),()=>{(liveView.widths??={})[c.id]=next},{type:'db',db:db.id,blockId:b.id,viewId:liveView.id,kind:'col-width',colId:c.id,width:next},p)
            if(!this.destroyed&&this.ctx.v.widths?.[c.id]!==next)this.patchColumnWidth(c.id,start,false)
          },rollback)
        }
        size.ondblclick=e=>{
          stop(e)
          const doc=S.doc
          if(!doc||!validLayout())return
          const liveCtx=this.ctx
          let canvas: CanvasRenderingContext2D | null=null
          try{canvas=document.createElement('canvas').getContext?.('2d')||null}catch{}
          if(canvas)canvas.font='14px '+(getComputedStyle(el).fontFamily||'sans-serif')
          const measure=(str: string): number=>{
            if(canvas)return canvas.measureText(str).width
            let total=0
            for(const ch of str)total+=ch.charCodeAt(0)>255?14:8.2
            return total
          }
          const max=Math.max(measure(c.name)+25,...liveCtx.rows.slice(0,800).map(rowPage=>measure(display(doc,rowPage,c))))
          const nextW=clamp(Math.ceil(max+(c.type==='title'?66:34)),82,650)
          const colIdx=liveCtx.cols.findIndex(colItem=>colItem.id===c.id)
          if(colIdx>=0&&nextW===this.metrics.widths[colIdx]&&liveCtx.v.widths?.[c.id]===nextW)return
          change(liveCtx.db.title||title(liveCtx.p),()=>{(liveCtx.v.widths??={})[c.id]=nextW},{type:'db',db:liveCtx.db.id,blockId:liveCtx.b.id,viewId:liveCtx.v.id,kind:'col-width',colId:c.id,width:nextW},liveCtx.p)
        }
        const active=(): boolean=>!this.resizingColId&&validLayout()&&!this.environment.selectionStore.isCoveredCell(this.vscroll)
        const reorder=(id: string, target: string, after: boolean): void=>{
          if(!active()||id===target)return
          const cur=this.ctx
          const order=columnOrderForMove(cur.db.columns,v.columnOrder,id,target,after)
          if(!order)return
          const pinned=requestedFrozenCount(cur)
          viewChange(cur,()=>{
            // Freeze a position, not the property being dragged across it.
            if(pinned&&v.freeze&&cur.cols[pinned-1]?.id===v.freeze){
              const visible=new Set(cur.cols.map(c=>c.id))
              v.freeze=order.filter(key=>visible.has(key))[pinned-1]
            }
            v.columnOrder=order
          })
          // If the drop crossed the pin boundary the saved scroll offset can
          // now put the moved column under a sticky cell. Keep it in view.
          const next=this.environment.controllers.get(cur.b.id)
          if(next&&!next.destroyed&&next.ctx.v===v&&next.ctx.p===cur.p){
            const index=next.ctx.cols.findIndex(colItem=>colItem.id===id)
            const sc=next.vscroll
            const left=cellScrollLeft(next.metrics,index,sc.scrollLeft,sc.clientWidth)
            if(sc.scrollLeft!==left){
              sc.scrollLeft=left
              next.renderWindow()
            }
          }
        }
        name.draggable=true
        name.setAttribute('aria-description',L('单击设置属性，拖动调整列顺序','Click for property options or drag to reorder'))
        name.onpointerdown=e=>{
          if(this.columnMove||!active())return
          this.columnMove=beginColumnDrag(e,name,this,x,{
            valid:active,
            release:()=>{this.columnMove=null},
            mounted:()=>this.environment.controllers.get(ctx.b.id)?.grid,
            commit:to=>reorder(c.id,cols[to].id,to>x)
          })||null
        }
        // Keep native drag events for clients without a pointer session.
        name.ondragstart=e=>{
          if(!active()||this.columnMove)return stop(e)
          e.stopPropagation();S.drag={type:'dbcol',block:ctx.b.id,col:c,view:v.id,owner:this,source:name}
          if(e.dataTransfer){e.dataTransfer.setData('text/plain',c.name);e.dataTransfer.effectAllowed='move'}
        }
        name.ondragend=()=>{
          if(S.drag?.source===name)S.drag=null
          this.headCells.forEach(cellEl=>cellEl.classList.remove('before','after'))
        }
        const accepts=(d: DragState | null): d is ColumnDragState=>
          d?.type==='dbcol'&&d.owner===this&&Boolean(d.source?.isConnected)&&
          d.block===ctx.b.id&&d.view===v.id&&d.col!=null&&d.col.id!==c.id&&active()
        el.ondragover=e=>{
          if(!accepts(S.drag))return
          stop(e);el.classList.remove('before','after')
          const rect=pos(el)
          el.classList.add(e.clientX>rect.left+rect.width/2?'after':'before')
        }
        el.ondragleave=e=>{if(!isContainedNode(el,e.relatedTarget))el.classList.remove('before','after')}
        el.ondrop=e=>{
          const d=S.drag,after=el.classList.contains('after')
          this.headCells.forEach(cellEl=>cellEl.classList.remove('before','after'))
          if(!accepts(d))return
          stop(e);S.drag=null
          reorder(d.col.id,c.id,after)
        }
        el.append(size)
      }
      positionColumnElement(el,metrics,x)
      this.headCells.set(x,el)
      this.head.append(el)
    }

    const tail=div('db-tail db-vcell',
      !ctx.configLocked?ib('plus',L('添加属性','Add property'),(_e, t)=>chooseColumnType(ctx,t),'',17):null,
      ib('more',L('更多属性设置','More options'),(_e, t)=>ctx.configLocked?settings(ctx,t):S.properties?.(ctx,t),'',17))
    tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
    tail.style.width=metrics.tailWidth+'px'
    this.head.append(tail)
  }

  mountRowItem(flatIdx: number, item: VirtualItem, visibleCols: VisibleColumnRange): MountedEntry {
    const ctx=this.ctx,{v,db}=ctx,metrics=this.metrics
    if(item.kind==='group'||item.kind==='subgroup'||item.kind==='guide'||item.kind==='add'){
      return this.environment.rowsController.mountStructuralItem(ctx,item,metrics,entry=>this.syncRowColumns(entry,visibleCols))
    }
    if(item.kind==='summary'){
      return this.summary.createGroupSummary(item,ctx,requireDoc(),metrics,visibleCols)
    }

    // Data row (recycle pooled DOM node when available for 60 FPS fast scroll)
    const doc=requireDoc()
    const {p,rowNo,drawnIdx,tree}=item
    const color=(v.colors||[]).find(rule=>matches(doc,p,column(db,rule.col),rule))
    const isRowSelected=this.environment.selectionStore.hasSelectedRow(ctx.b.id,p.id)
    const pooled=this.rowPool.pop()??null
    if(pooled){
      const el=pooled.el
      el.className='db-row db-vitem db-vrow'+(isRowSelected?' selected-row':'')+(color?' tinted color-'+color.color:'')
      el.dataset.row=p.id
      el.dataset.drawnIdx=String(item.drawnIdx)
      el.dataset.flatIdx=String(flatIdx)
      if(tree)el.setAttribute('aria-level',String(tree.depth+1))
      else el.removeAttribute('aria-level')
      if(pooled.rowNoEl)pooled.rowNoEl.textContent=String(rowNo+1)
      if(pooled.checkEl)pooled.checkEl.checked=isRowSelected
      pooled.itemKey=item.key
      pooled.item=item
      // Reuse existing cells in colMap and only add/remove columns that differ
      const wanted=new Set(visibleCols.mountedIndices)
      for(const [x,node] of pooled.colMap){
        if(!wanted.has(x)){node.remove();pooled.colMap.delete(x)}
        else fillCellNode(this.environment,node,ctx,p,ctx.cols[x],x,tree,metrics,drawnIdx)
      }
      for(const x of visibleCols.mountedIndices){
        if(!pooled.colMap.has(x)){
          const cellEl=makeCellNode(this.environment,ctx,p,ctx.cols[x],x,tree,metrics,drawnIdx)
          pooled.colMap.set(x,cellEl)
          el.append(cellEl)
        }
      }
      if(pooled.tailEl){
        pooled.tailEl.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
        pooled.tailEl.style.width=metrics.tailWidth+'px'
      }
      return pooled
    }
    const el=h('div',{
      class:'db-row db-vitem db-vrow'+(isRowSelected?' selected-row':'')+(color?' tinted color-'+color.color:''),
      role:'row','data-row':p.id,'data-flat-idx':String(flatIdx),'data-drawn-idx':String(item.drawnIdx),'aria-level':tree?tree.depth+1:null,
    })
    let checkEl: HTMLInputElement | null=null,rowNoEl: HTMLElement | null=null
    // Even with a zero-width touch gutter, attach the hold gesture to the row.
    if(metrics.gutterWidth||!ctx.locked){
      const gutter=div('db-v-gutter frozen')
      gutter.style.width=metrics.gutterWidth+'px'
      if(!ctx.locked){
        const liveItem=(): VirtualRowItem | undefined=>{
          const candidate=this.flatItems[Number(el.dataset.flatIdx)]
          return candidate?.kind==='row'?candidate:undefined
        }
        const tools=this.environment.rowsController.rowTools(ctx,p,el,()=>liveItem()?.groupKey,()=>liveItem()?.subKey)
        checkEl=tools.querySelector<HTMLInputElement>('.row-selector input')
        gutter.append(tools)
      }
      if(v.rowNumbers){rowNoEl=span('row-no',String(rowNo+1));gutter.append(rowNoEl)}
      el.append(gutter)
    }

    const colMap=new Map<number, HTMLElement>()
    for(const x of visibleCols.mountedIndices){
      const c=ctx.cols[x]
      const cellEl=makeCellNode(this.environment,ctx,p,c,x,tree,metrics,drawnIdx)
      colMap.set(x,cellEl)
      el.append(cellEl)
    }
    const tailEl=div('db-tail db-vcell')
    tailEl.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
    tailEl.style.width=metrics.tailWidth+'px'
    el.append(tailEl)

    return {el,itemKey:item.key,item,colMap,checkEl,rowNoEl,tailEl}
  }

  syncRowColumns(entry: MountedEntry, visibleCols: VisibleColumnRange): void {
    const ctx=this.ctx,metrics=this.metrics
    const {el,item,colMap}=entry
    if(!colMap)return
    if(item.kind==='summary'){
      this.summary.syncCells(el,colMap,item,ctx,requireDoc(),metrics,visibleCols)
      return
    }
    const wanted=new Set(visibleCols.mountedIndices)
    for(const [x,node] of colMap){
      if(!wanted.has(x)){
        this.unobserveCell(entry,node)
        node.remove()
        colMap.delete(x)
      }else{
        positionColumnElement(node,metrics,x)
      }
    }
    for(const x of visibleCols.mountedIndices){
      if(!colMap.has(x)){
        if(item.kind==='guide'){
          const mark=span('db-vcell')
          positionColumnElement(mark,metrics,x)
          colMap.set(x,mark)
          el.append(mark)
          continue
        }
        if(!isMountedRowEntry(entry))continue
        const cellEl=makeCellNode(this.environment,ctx,entry.item.p,ctx.cols[x],x,entry.item.tree,metrics,entry.item.drawnIdx)
        colMap.set(x,cellEl)
        el.append(cellEl)
        this.observeCell(entry,cellEl)
        if(cellEl.classList.contains('wrap'))entry.measureDirty=true
      }
    }
    const tail=el.querySelector<HTMLElement>('.db-tail')
    if(tail)tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
  }

  renderWindow(): void {
    const doc=S.doc
    if(this.destroyed||!doc)return
    if(this.vscroll.isConnected&&this.vscroll.clientWidth>0)this.clampScroll()
    const {vh,vw}=this.getViewportSize()
    const scrollTop=this.vscroll.scrollTop
    const scrollLeft=this.vscroll.scrollLeft
    const {pinnedRows,pinnedCols}=this.getPinnedIndices()
    const win=this.virtualizer.computeWindow(scrollTop,vh,performance.now(),pinnedRows)
    const visCols=computeVisibleColumns(this.metrics,scrollLeft,vw,2,pinnedCols)

    this.lastAnchorIndex=win.anchorIndex
    this.body.classList.toggle('db-compressed',win.mapping.compressed)
    this.body.style.height=Math.max(0,win.mapping.virtualHeight)+'px'
    this.renderHeader(visCols)
    this.summary.syncFooter(this.footer,this.ctx,doc,this.metrics,visCols)

    const wanted=new Set(win.mountedIndices)
    for(const [idx,entry] of this.mounted){
      if(!wanted.has(idx)){
        this.unobserveRow(entry)
        this.cancelRowAnimation(entry)
        entry.el.remove()
        this.mounted.delete(idx)
        if(isMountedRowEntry(entry)&&this.rowPool.length<48){
          this.rowPool.push(entry)
        }
      }
    }

    const wrapAny=this.wrapColumns.length>0
    const frag=document.createDocumentFragment()
    const toMeasure: Array<[number, MountedRowEntry]>=[]
    for(const idx of win.mountedIndices){
      const item=this.flatItems[idx]
      if(!item)continue
      let entry=this.mounted.get(idx)
      if(!entry){
        entry=this.mountRowItem(idx,item,visCols)
        this.mounted.set(idx,entry)
        frag.append(entry.el)
        if(wrapAny&&isMountedRowEntry(entry)){
          for(const node of entry.colMap.values())this.observeCell(entry,node)
          entry.measureDirty=true
        }
      }else{
        this.syncRowColumns(entry,visCols)
      }
      if(wrapAny&&isMountedRowEntry(entry)&&(entry.measureDirty||entry.heightSignature!==this.heightSignature))toMeasure.push([idx,entry])
      const logicalY=this.virtualizer.tree.offsetOf(idx)
      const visualY=toVisualTop(logicalY,scrollTop,win.mapping)
      entry.el.style.transform='translate3d(0,'+Math.round(visualY)+'px,0)'
      entry.el.style.height=this.virtualizer.tree.get(idx)+'px'
    }
    if(frag.childNodes.length)this.body.append(frag)
    this.columnMove?.mount()
    if(toMeasure.length||this.pendingMeasurements.size)this.measureWrappedRows(toMeasure)
  }

  measureWrappedRows(pairs: Iterable<[number, MountedEntry]>): void {
    for(const [idx,entry] of pairs){
      if(isMountedRowEntry(entry)&&this.wrapColumns.length)this.pendingMeasurements.set(idx,entry)
    }
    if(this.destroyed||this.measureFrame||!this.pendingMeasurements.size)return
    this.measureFrame=requestAnimationFrame(()=>{
      this.measureFrame=0
      this.flushWrappedRows()
    })
  }

  flushWrappedRows(): void {
    // Construction happens before insertion. Hidden/detached tables keep their
    // estimates until a viewport resize/render can request a valid measurement.
    if(this.destroyed||!S.doc||!this.vscroll.isConnected||!this.vscroll.clientWidth||!this.vscroll.clientHeight)return
    const pairs: Array<[number, MountedRowEntry]>=[]
    for(const [idx,entry] of this.pendingMeasurements){
      if(this.mounted.get(idx)!==entry){this.pendingMeasurements.delete(idx);continue}
      if(!entry.el.isConnected)continue
      const box=entry.el.getClientRects()[0]
      if(box&&box.width>0&&box.height>0){
        pairs.push([idx,entry])
        this.pendingMeasurements.delete(idx)
      }
    }
    if(!pairs.length)return
    let totalAdjust=0,changed=false
    // Relax all wrapped cells before reading any border boxes. In particular,
    // sticky/frozen cells must not stretch back to the assigned row height.
    for(const [,entry] of pairs)entry.el.classList.add('db-measuring')
    try{
      for(const [idx,entry] of pairs){
        const record=this.wrappedHeightRecord(entry.item)
        const border=parseFloat(getComputedStyle(entry.el).borderBottomWidth)||0
        for(const [x,node] of entry.colMap){
          if(!node.classList.contains('wrap'))continue
          const box=node.getBoundingClientRect()
          if(box.width<=0||box.height<=0)continue
          const cached=record.cells.get(this.ctx.cols[x].id)
          if(cached)cached.height=Math.ceil(box.height+border)
        }
        // Include offscreen columns (measured or estimated); horizontal
        // virtualization must never let a short column erase a taller one.
        let height=this.baseHeight
        for(const cached of record.cells.values())height=Math.max(height,cached.height)
        record.height=height
        entry.measureDirty=false
        entry.heightSignature=this.heightSignature
        const {delta,scrollAdjust}=this.virtualizer.updateHeight(idx,height,this.lastAnchorIndex)
        if(delta!==0){changed=true;totalAdjust+=scrollAdjust}
      }
    }finally{
      for(const [,entry] of pairs)entry.el.classList.remove('db-measuring')
    }
    if(changed){
      if(totalAdjust!==0)this.vscroll.scrollTop+=totalAdjust
      // Only new/dirty rows are queued by renderWindow, so a height update
      // cannot schedule another measurement of itself indefinitely.
      this.renderWindow()
    }
  }

  observeCell(entry: MountedRowEntry, node: HTMLElement): void {
    if(!this.resizeObs||!node.classList.contains('wrap'))return
    const targets=[...node.children].filter(child=>!child.matches('.open-row,.fill-handle'))
    if(!entry.observedCells)entry.observedCells=new Map()
    entry.observedCells.set(node,targets)
    for(const target of targets){
      this.observedContents.set(target,{entry,width:-1,height:-1})
      this.resizeObs.observe(target)
    }
  }

  unobserveCell(entry: MountedEntry, node: HTMLElement): void {
    const targets=entry.observedCells?.get(node)
    if(!targets)return
    for(const target of targets){
      this.resizeObs?.unobserve(target)
      this.observedContents.delete(target)
    }
    entry.observedCells?.delete(node)
  }

  unobserveRow(entry: MountedEntry): void {
    if(entry.observedCells)for(const node of entry.observedCells.keys())this.unobserveCell(entry,node)
    const idx=Number(entry.el.dataset.flatIdx)
    if(this.pendingMeasurements.get(idx)===entry)this.pendingMeasurements.delete(idx)
  }

  onResize(entries: ResizeObserverEntry[]): void {
    if(this.destroyed)return
    const pairs: Array<[number, MountedRowEntry]>=[]
    for(const rec of entries){
      const observed=this.observedContents.get(rec.target)
      if(!observed)continue
      const {width:w,height:hVal}=rec.contentRect
      if(observed.width===w&&observed.height===hVal)continue
      observed.width=w;observed.height=hVal
      const entry=observed.entry,idx=Number(entry.el.dataset.flatIdx)
      if(this.mounted.get(idx)===entry)pairs.push([idx,entry])
    }
    this.measureWrappedRows(pairs)
  }

  scrollToCell(rowId: string, colId: string, rowStart=false, drawnIndex?: number): void {
    const flatIdx=this.flatPosition(rowId,drawnIndex)
    if(flatIdx===undefined)return
    const {vh,vw}=this.getViewportSize()
    const mapping=this.virtualizer.computeWindow(this.vscroll.scrollTop,vh,performance.now()).mapping
    const rowTop=this.virtualizer.tree.offsetOf(flatIdx)
    const rowH=this.virtualizer.tree.get(flatIdx)
    const logicalCur=mapping.compressed?this.vscroll.scrollTop*mapping.scale:this.vscroll.scrollTop
    if(rowTop<logicalCur){
      this.vscroll.scrollTop=toScrollTopForLogical(rowTop,vh,mapping)
    }else if(rowTop+rowH>logicalCur+vh){
      this.vscroll.scrollTop=toScrollTopForLogical(rowTop+rowH-vh+8,vh,mapping)
    }
    const cIdx=this.ctx.cols.findIndex(c=>c.id===colId)
    this.vscroll.scrollLeft=cellScrollLeft(this.metrics,cIdx,this.vscroll.scrollLeft,vw,rowStart)
    this.renderWindow()
  }

  /**
   * Fine-grained column width update: zero row rebuilds.
   * During active pointer drag (`preview=true`), updates ephemeral preview widths
   * without mutating S.doc / S.base so undo diffs and server sync stay intact.
   */
  patchColumnWidth(colId: string, nextWidth: number, preview=false): void {
    const ctx=this.ctx
    const x=ctx.cols.findIndex(c=>c.id===colId)
    if(x<0)return
    if(preview)this.previewWidths.set(colId,nextWidth)
    else this.previewWidths.delete(colId)
    this.computeMetrics()
    this.head.style.width=this.metrics.totalWidth+'px'
    this.body.style.width=this.metrics.totalWidth+'px'
    for(const [ci,el] of this.headCells)positionColumnElement(el,this.metrics,ci)
    this.summary.repositionFooter(this.footer,this.metrics)
    const headTail=this.head.querySelector<HTMLElement>('.db-tail')
    if(headTail)headTail.style.left=(this.metrics.totalWidth-this.metrics.tailWidth)+'px'
    for(const entry of this.mounted.values()){
      if(!entry.colMap)continue
      for(const [ci,node] of entry.colMap)positionColumnElement(node,this.metrics,ci)
      const tail=entry.el.querySelector<HTMLElement>('.db-tail')
      if(tail)tail.style.left=(this.metrics.totalWidth-this.metrics.tailWidth)+'px'
    }
    this.clampScroll()
    this.renderWindow()
    repositionTablePopover(this.environment,ctx)
  }

  /**
   * Fine-grained cell patch: updates only affected cells + dependent formulas + summary cells.
   * Returns true if handled in-place without rebuilding rows.
   */
  patchCells(rows: readonly Page[], colId: string): boolean {
    const doc=S.doc
    if(!doc)return false
    const ctx=this.ctx
    if(columnAffectsView(ctx,colId))return false
    const depCols=new Set<string>([colId,...getFormulaGraph(ctx.db).getAffectedColumns(colId)])
    const changedColIndices=new Set<number>()
    ctx.cols.forEach((c,idx)=>{
      if(depCols.has(c.id))changedColIndices.add(idx)
    })
    const wrapAffected=this.wrapColumns.some(({c})=>depCols.has(c.id))
    const toMeasure: Array<[number, MountedRowEntry]>=[]
    let totalAdjust=0,heightsChanged=false
    const patchRow=(p: Page,flatIdx: number)=>{
      const item=this.flatItems[flatIdx]
      if(!item||item.kind!=='row')return
      item.p=p
      ctx.drawn[item.drawnIdx]=p
      const entry=this.mounted.get(flatIdx)
      const rowEntry=entry&&isMountedRowEntry(entry)?entry:undefined
      if(wrapAffected){
        const cached=this.heightCache.get(item.key)
        for(const id of depCols)cached?.cells.delete(id)
        if(rowEntry){rowEntry.measureDirty=true;toMeasure.push([flatIdx,rowEntry])}
        else{
          const {delta,scrollAdjust}=this.virtualizer.updateHeight(flatIdx,this.wrappedHeightRecord(item).height,this.lastAnchorIndex)
          if(delta!==0){heightsChanged=true;totalAdjust+=scrollAdjust}
        }
      }
      if(!rowEntry)return
      for(const x of changedColIndices){
        const node=rowEntry.colMap.get(x)
        if(node){
          this.unobserveCell(rowEntry,node)
          fillCellNode(this.environment,node,ctx,p,ctx.cols[x],x,rowEntry.item.tree,this.metrics,rowEntry.item.drawnIdx)
          this.observeCell(rowEntry,node)
        }
      }
    }
    for(const p of rows){
      const positions=this.rowIdToFlat.get(p.id)
      if(typeof positions==='number')patchRow(p,positions)
      else if(positions)for(const index of positions)patchRow(p,index)
    }
    // Include the sticky footer, even when the edited row scrolls out of view.
    const summaries: Iterable<PatchableSummaryEntry>=this.footer?[this.footer]:this.mounted.values()
    this.summary.patchSummaryEntries(summaries,changedColIndices,ctx,doc,this.metrics)
    if(totalAdjust!==0)this.vscroll.scrollTop+=totalAdjust
    if(heightsChanged)this.renderWindow()
    if(toMeasure.length)this.measureWrappedRows(toMeasure)
    return true
  }
}
