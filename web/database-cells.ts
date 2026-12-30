import type {SummaryColumnMetrics} from './database-summary.js'
import {type DatabaseSelectionController,findMountedCellElement} from './database-selection.js'
import type {TableGridOpsController} from './database-grid-ops.js'
import {type DatabaseRowsController,foldedKey} from './database-rows.js'
import type {DatabaseRowsContext as DatabaseContext,RecordTreeNode} from './database-rows.js'
import type {Column,NotebookDoc,Page} from './types.js'
import type {CellOrigin,PopoverElement} from './ui.js'
import {S} from './state.js'
import {column,cell,display,trashed,tagTypes,readOnly} from './model.js'
import {h,span,append,icon,ib,item,line,pop,pos,dismiss,L,copyText,stop} from './ui.js'
import {cellContent,editCell,fileDrop,uploadCellFiles} from './properties.js'


export interface ActiveCellEditor {
  block: string
  rowId: string
  colId: string
}

export interface CellEnvironment {
  readonly contexts: ReadonlyMap<string, DatabaseContext>
  readonly controllers: ReadonlyMap<string,{scrollToCell(row:string,col:string):void}>
  readonly editingCell: ActiveCellEditor|null
  readonly selectionStore: Pick<DatabaseSelectionController<DatabaseContext>,
    'selectedCount'|'selectionFor'|'selectAllRows'|'isCoveredCell'|'hasSelectedRow'|
    'isCellInRange'|'isFillHandleCell'|'activateCell'>
  readonly gridOps: Pick<TableGridOpsController<DatabaseContext>,
    'attachFillHandle'|'shouldIgnoreClick'|'startRangeDrag'|'handleCellKeydown'|'clearCells'|'pasteGrid'>
  readonly rowsController: Pick<DatabaseRowsController<DatabaseContext>,'mountStructuralItem'|'rowTools'|'rowMenu'>
}

export function requireDoc(): NotebookDoc {
  if(!S.doc)throw new Error('Document is not loaded')
  return S.doc
}

function targetElement(target: EventTarget | null): Element | null {
  return target instanceof Element?target:target instanceof Node?target.parentElement:null
}

export function activePopover(): PopoverElement | null {
  return document.querySelector<PopoverElement>('#pop > .popover')
}

function formatAriaCellValue(doc: NotebookDoc, col: Column, rawVal: unknown): string {
  if(col.type==='person'){
    return Array.isArray(rawVal)?rawVal.map(id=>globalThis.boundlessName?.(String(id))||String(id)).join(', '):''
  }
  if(col.type==='relation'){
    return Array.isArray(rawVal)?rawVal.filter(id=>!trashed(doc,doc.pages[String(id)])).map(id=>doc.pages[String(id)]?.title||'').join(', '):''
  }
  if(rawVal==null)return ''
  if(Array.isArray(rawVal))return rawVal.join(', ')
  if(typeof rawVal==='object'){
    const obj=rawVal as {start?: string; end?: string; name?: string}
    return obj.start?[obj.start,obj.end].filter(Boolean).join(' → '):obj.name||''
  }
  return String(rawVal)
}

export function positionColumnElement(el: HTMLElement, metrics: SummaryColumnMetrics, x: number): void {
  const isFrozen=x<metrics.frozenCount
  el.style.width=metrics.widths[x]+'px'
  el.style.left=metrics.lefts[x]+'px'
  // Virtualized columns can remount after their right-hand neighbors.
  // Sticky cells participate in flex layout. Keep the gutter first and
  // restore column order without moving a focused node in the DOM.
  el.style.order=isFrozen?String(x+1):''
  // The next sticky header must not cover the right half of a resize handle.
  if(el.classList.contains('head-cell'))el.style.zIndex=isFrozen?String(9+metrics.frozenCount-x):''
  el.classList.toggle('frozen',isFrozen)
  el.classList.toggle('freeze-last',isFrozen&&x===metrics.frozenCount-1)
}
export function fillCellNode(
  environment: CellEnvironment,
  el: HTMLElement,
  ctx: DatabaseContext,
  p: Page,
  c: Column,
  x: number,
  tree: RecordTreeNode | null,
  metrics: SummaryColumnMetrics,
  drawnIdx: number,
): void {
  const {selectionStore,gridOps}=environment
  const doc=requireDoc()
  const {v}=ctx
  const wrap=v.wrap?.[c.id]??v.wrapAll
  const fixed=ctx.locked||p.locked||readOnly.includes(c.type)||!!S.team?.columnLocked(ctx,c)
  const activeCell=S.cell
  const focused=activeCell!==null&&activeCell.block===ctx.b.id&&activeCell.p===p.id&&activeCell.c===c.id
  const inRange=selectionStore.isCellInRange(ctx,drawnIdx,x)
  el.className='db-cell db-vcell type-'+c.type+(wrap?' wrap':'')+(fixed?' readonly':'')+(focused?' focused':'')+(inRange?' in-range':'')
  el.setAttribute('aria-readonly',String(fixed))
  el.dataset.col=c.id
  el.dataset.colIdx=String(x)
  if(c.type==='file'||el.ondrop)fileDrop(el,ctx,p,c)
  const rawVal=cell(doc,p,c)
  const ariaVal=formatAriaCellValue(doc,c,rawVal)
  el.setAttribute('aria-label',c.name+' '+ariaVal)
  positionColumnElement(el,metrics,x)
  el.replaceChildren()
  append(el,cellContent(ctx,p,c,{hasVal:true,val:rawVal}))
  if(c.type==='title'&&tree){
    const control: HTMLElement=tree.count?ib(tree.closed?'right':'down',
      (tree.closed?L('展开子项目','Expand sub-items'):L('收起子项目','Collapse sub-items'))+' · '+tree.count,()=>{
        const key=foldedKey(ctx,p)
        if(tree.closed)S.collapsed.delete(key);else S.collapsed.add(key)
        S.render('db:'+ctx.db.id)
      },'sub-toggle tiny',15):!ctx.configLocked&&!p.locked?
        ib('plus',L('添加子项目','Add sub-item'),()=>ctx.add({parent:p,inline:true}),'sub-toggle sub-leaf tiny',14):span('sub-toggle')
    if(tree.count)control.setAttribute('aria-expanded',String(!tree.closed))
    control.style.marginLeft=Math.min(tree.depth*19,Math.max(0,metrics.widths[x]-114))+'px'
    el.prepend(control)
    if(tree.closed)el.append(span('meta',tree.count))
  }
  if(selectionStore.isFillHandleCell(ctx,drawnIdx,x))gridOps.attachFillHandle(el,ctx)
}
export function makeCellNode(
  environment: CellEnvironment,
  ctx: DatabaseContext,
  p: Page,
  c: Column,
  x: number,
  tree: RecordTreeNode | null,
  metrics: SummaryColumnMetrics,
  drawnIdx: number,
): HTMLElement {
  const {selectionStore,gridOps,rowsController,controllers,contexts}=environment
  const el=h('div',{tabindex:0,role:'gridcell'})
  fillCellNode(environment,el,ctx,p,c,x,tree,metrics,drawnIdx)
  const resolveTarget=(): {doc: NotebookDoc; live: DatabaseContext; curRow: Page; curCol: Column} | null=>{
    const doc=S.doc
    if(!doc)return null
    const live=contexts.get(ctx.b.id)||ctx
    const rowId=el.closest<HTMLElement>('.db-row')?.dataset.row
    const curRow=(rowId?doc.pages[rowId]:undefined)||p
    const curCol=column(live.db,el.dataset.col)||c
    return {doc,live,curRow,curCol}
  }
  // Native focus fires between pointerdown and click. The first mouse click
  // selects, so the fill handle and keyboard actions stay accessible.
  let selectedOnPress:boolean|undefined
  el.onclick=e=>{
    const wasFocused=e.detail>0&&selectedOnPress!==undefined?selectedOnPress:el.classList.contains('focused')
    selectedOnPress=undefined
    if(gridOps.shouldIgnoreClick()){stop(e);return}
    const hit=targetElement(e.target)
    if(hit?.closest('button,input,a,.fill-handle'))return
    const resolved=resolveTarget()
    if(!resolved)return
    const {live,curRow,curCol}=resolved
    if(curCol.type==='title'&&matchMedia('(max-width:680px), (pointer:coarse)').matches&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
      if(selectionStore.selectedCount(live.b.id))live.select(curRow)
      else live.open(curRow)
      return
    }
    if(e.shiftKey){stop(e);selectionStore.activateCell(el,true,true);return}
    if(e.metaKey||e.ctrlKey){stop(e);selectionStore.activateCell(el,true,false,true);return}
    selectionStore.activateCell(el)
    if(live.locked||curRow.locked){if(curCol.type==='title')live.open(curRow);return}
    if(curCol.type==='title'&&hit?.closest('.row-name')&&curRow.title&&!e.altKey){live.open(curRow);return}
    // Single-click selects text/number/url cells (like Excel/Sheets); clicking again or double-clicking or clicking picker cells edits immediately
    if(wasFocused||tagTypes.includes(curCol.type)||['date','check','relation','file','person'].includes(curCol.type)){
      editCell(live,curRow,curCol,el)
    }
  }
  el.ondblclick=e=>{
    if(targetElement(e.target)?.closest('button,input,a,.fill-handle'))return
    const resolved=resolveTarget()
    if(!resolved)return
    const {live,curRow,curCol}=resolved
    if(live.locked||curRow.locked)return
    selectionStore.activateCell(el)
    editCell(live,curRow,curCol,el)
  }
  el.addEventListener('compositionstart',()=>{
    if(selectionStore.isCoveredCell(el))return
    const resolved=resolveTarget()
    if(!resolved)return
    const {live,curRow,curCol}=resolved
    if(live.locked||curRow.locked||readOnly.includes(curCol.type)||curCol.type==='check')return
    controllers.get(live.b.id)?.scrollToCell(curRow.id,curCol.id)
    editCell(live,curRow,curCol,findMountedCellElement(live.b.id,curRow.id,curCol.id)||el,{initial:''})
  })
  el.onfocus=e=>{
    const live=contexts.get(ctx.b.id)||ctx
    if(e.target===el&&!targetElement(e.relatedTarget)?.closest('#pop')&&!el.classList.contains('focused')&&!live.shiftSelecting)selectionStore.activateCell(el,false)
  }
  el.onpointerdown=e=>{
    selectedOnPress=e.pointerType==='mouse'&&e.button===0?el.classList.contains('focused'):undefined
    if(e.shiftKey||e.ctrlKey||e.metaKey)e.preventDefault()
    if(e.pointerType==='mouse'&&e.button===0&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!targetElement(e.target)?.closest('input,button,a')){
      gridOps.startRangeDrag(el,ctx.b.id,e.clientX,e.clientY)
    }
  }
  el.onkeydown=e=>{
    const resolved=resolveTarget()
    if(!resolved)return
    const {live,curRow,curCol}=resolved
    gridOps.handleCellKeydown(e,live,curRow,curCol,el)
  }
  el.oncontextmenu=e=>{
    if(targetElement(e.target)?.closest('a'))return
    const resolved=resolveTarget()
    if(!resolved)return
    const {live,curRow,curCol}=resolved
    const fixed=live.locked||curRow.locked||readOnly.includes(curCol.type)||!!S.team?.columnLocked(live,curCol)
    stop(e);selectionStore.activateCell(el)
    const r=pos(el)
    pop(e,[curCol.type==='title'?item('panelRight',L('打开页面','Open page'),()=>live.open(curRow)):null,
      !live.locked?item('checkSquare',selectionStore.hasSelectedRow(live.b.id,curRow.id)?L('取消选择此行','Deselect row'):L('选择记录','Select row'),()=>live.select(curRow)):null,
      !fixed?item('pen',L('编辑','Edit'),()=>editCell(live,curRow,curCol,r)):null,
      item('duplicate',L('复制单元格','Copy value'),()=>{
        const doc=S.doc
        if(doc)copyText(display(doc,curRow,curCol))
      },'⌘ C'),
      !fixed?item('x',L('清空','Clear'),()=>gridOps.clearCells(live)):null,
      line(),item('more',L('行操作','Row actions'),()=>rowsController.rowMenu(live,curRow,r),icon('right',14))],{width:192})
  }
  el.onpaste=e=>{
    if(e.defaultPrevented||!e.clipboardData||e.target!==el||selectionStore.isCoveredCell(el))return
    const live=contexts.get(ctx.b.id)
    const doc=S.doc
    if(!live||!doc||live.locked||!el.isConnected)return
    const rowId=el.closest<HTMLElement>('.db-row')?.dataset.row
    const curRow=(rowId?doc.pages[rowId]:undefined)||p
    const curCol=column(live.db,el.dataset.col)||c
    const fixed=live.locked||curRow.locked||readOnly.includes(curCol.type)||!!S.team?.columnLocked(live,curCol)
    stop(e)
    if(curCol.type==='file'&&e.clipboardData.files.length){
      if(fixed)return
      uploadCellFiles(live,curRow,curCol,[...e.clipboardData.files])
    }else gridOps.pasteGrid(live,curRow,curCol,e.clipboardData.getData('text/plain'))
  }
  return el
}

export function repositionTablePopover(environment: CellEnvironment, ctx: DatabaseContext): void {
  const {editingCell}=environment
  const panel=activePopover()
  if(!panel)return
  const origin=panel.cellOrigin
  const fromOrigin=origin&&origin.block===ctx.b.id
  const fromEditor=!fromOrigin&&editingCell&&editingCell.block===ctx.b.id&&panel.classList.contains('text-cell-pop')?editingCell:null
  const rowId=fromOrigin?origin.row:fromEditor?.rowId
  const colId=fromOrigin?origin.col:fromEditor?.colId
  if(!rowId||!colId)return
  const el=findMountedCellElement(ctx.b.id,rowId,colId)
  if(el)panel.bindTrigger?.(el)
  panel.reposition?.()
}
export function reconcileCellPicker(environment: CellEnvironment, ctx: DatabaseContext): void {
  const {editingCell}=environment
  const panel=activePopover()
  if(!panel)return
  const from: CellOrigin | null=panel.cellOrigin||(editingCell&&editingCell.block===ctx.b.id&&panel.classList.contains('text-cell-pop')
    ?{block:editingCell.block,db:ctx.db.id,view:ctx.v.id,row:editingCell.rowId,col:editingCell.colId,type:null}:null)
  if(!from||from.block!==ctx.b.id)return
  const c=ctx.cols.find(colItem=>colItem.id===from.col)
  if(ctx.db.id!==from.db||ctx.v.id!==from.view||ctx.v.layout!=='table'||
      !ctx.drawnIndex.has(from.row)||!c||(from.type&&c.type!==from.type)||ctx.locked||
      S.doc?.pages[from.row]?.locked||S.team?.columnLocked(ctx,c)){
    dismiss('escape')
    return
  }
  // Missing DOM is normal during virtualization. Rebind only a mounted
  // replacement. A filter, hidden column or changed view cancels the draft.
  const bind=(): void=>{
    const el=findMountedCellElement(from.block,from.row,from.col)
    if(el)panel.bindTrigger?.(el)
    else panel.reposition?.()
  }
  if(ctx.root.isConnected)bind()
  else queueMicrotask(bind)
}
