import {DatabaseSelectionController,findMountedCellElement,reconcileRange} from './database-selection.js'
import {TableGridOpsController} from './database-grid-ops.js'
import {DatabaseRowsController,moveGroup,parentPicker} from './database-rows.js'
import type {AddRowOptions,DatabaseRowsContext as DatabaseContext} from './database-rows.js'
import type {DatabaseBlock,DatabaseView} from './database-types.js'
import type {Block,Column,Database,Page,View} from './types.js'
import {S,copyAccess,typing,title,undo,canDescribeDatabase} from './state.js'
import {query,visibleCols,cell,display,col,parseCell,setCell,parseDelimited,delimited,row,moveTo,copyPage,clone,trashPage,seedForView,readOnly,trashed,ancestors,invalidateDB,consumeCellEdits,needsTableRefresh} from './model.js'
import {h,div,span,append,icon,btn,ib,item,label,pop,pos,hasPop,isModal,pref,L,toast,copyText,stop,fail,rebindMenu} from './ui.js'
import {canSetRelation,editCell,viewChange,recordChange,typeIcon,rowProperties,uniqueName} from './properties.js'
import {toolbar,settings,setupViews,openSource,renderRules} from './views.js'
import {renderLayout,destroyLayout,clearMountedForms} from './layouts.js'
import {viewBefore,viewAfter,revealSearch} from './motion.js'
import {attachFilters,filteredView} from './view-filters.js'
import {requireDoc,reconcileCellPicker} from './database-cells.js'
import type {ActiveCellEditor} from './database-cells.js'
import {VirtualTableController,type TableEnvironment} from './database-table.js'

interface ColWidthRefreshHint {
  type?: 'db'
  db?: string
  blockId?: string
  viewId?: string
  kind: 'col-width'
  colId: string
  width: number
}

interface CellRefreshHint {
  type?: 'db'
  db?: string
  kind: 'cell'
  rows: Page[]
  colId: string
  delta?: boolean
  multiDelta?: boolean
}

interface DatabaseEventHint {
  type: 'db'
  db: string
  kind?: string
  rows?: Page[]
  colId?: string
  width?: number
  blockId?: string
  viewId?: string
  delta?: boolean
  multiDelta?: boolean
}

type DatabaseRefreshHint = DatabaseEventHint | ColWidthRefreshHint | CellRefreshHint | null

const contexts=new Map<string, DatabaseContext>()
const controllers=new Map<string, VirtualTableController>()
let editingCell: ActiveCellEditor | null=null

function isDatabaseView(v: View): v is DatabaseView {
  return Boolean(v.filters&&v.sorts&&v.widths&&v.wrap&&v.calc&&v.hidden)
}

function isDatabaseBlock(b: Block): b is DatabaseBlock {
  return Array.isArray(b.views)&&b.views.every(isDatabaseView)
}

function ensureDatabaseBlock(b: Block): DatabaseBlock | null {
  if(!Array.isArray(b.views)||!b.views.length)return null
  for(const v of b.views){
    if(!v.filters)v.filters=[]
    if(!v.sorts)v.sorts=[]
    if(!v.widths)v.widths={}
    if(!v.wrap)v.wrap={}
    if(!v.calc)v.calc={}
    if(!v.hidden)v.hidden=[]
  }
  return isDatabaseBlock(b)?b:null
}

function canEditRecord(p: Page): boolean {
  return !!p.db&&!p.trash&&!p.locked&&S.doc?.pages[p.id]===p&&(!S.team||S.team.canEdit(p))
}

// Grid writes belong to source records, even on a read-only linked host.
// Only a schema-capable paste or fill may modify the view or column options.
function changeRecords(ctx: DatabaseContext, rows: ReadonlySet<Page>, apply: () => void,
                       label?: string, append=false, schema=false): boolean {
  const {doc,team}=S
  if(!doc||ctx.locked||contexts.get(ctx.b.id)!==ctx||!ctx.root.isConnected||
    ctx.access!==team?.access||doc.pages[ctx.p.id]!==ctx.p||doc.dbs[ctx.db.id]!==ctx.db||ctx.db.trash||
    append&&ctx.orderLocked||!rows.size&&!append)return false
  if(team&&(team.role(ctx.p)<1||(team.info.dbRoles[ctx.db.id]??(team.public||S.base?.dbs[ctx.db.id]?0:5))<3))return false
  for(const p of rows)if(p.db!==ctx.db.id||!canEditRecord(p))return false
  let applied=false
  const run=()=>{apply();applied=true}
  if(schema&&!ctx.configLocked)viewChange(ctx,run,label)
  else recordChange(ctx,rows.values().next().value,append,run)
  return applied
}

const selectionStore=new DatabaseSelectionController<DatabaseContext>({
  getDoc:()=>S.doc,
  getContext:id=>contexts.get(id),
  getRowSelectionMap:()=>S.rows,
  getActiveCell:()=>S.cell,
  setActiveCell:next=>{S.cell=next},
  getPeekId:()=>S.peekId,
  hasPop,
  isModal,
  isPublicTeam:()=>!!S.team?.public,
  canRestorePage:p=>!S.team||S.team.role(p)===5,
  canEditPage:canEditRecord,
  isReadOnlyType:type=>readOnly.includes(type),
  isColumnLocked:(ctx,c)=>!!S.team?.columnLocked(ctx,c),
  titleOf:p=>title(p),
  displayCell:(doc,p,c)=>display(doc,p,c),
  formatTsv:rows=>delimited(rows,'\t'),
  ancestorsOf:(doc,parentId)=>ancestors(doc,parentId),
  copyPageRow:(doc,p,patch)=>copyPage(doc,p,patch,true,copyAccess()),
  moveOrder:(order,id,targetId,after)=>moveTo(order,id,targetId,after),
  invalidateDb:db=>invalidateDB(db),
  trashPageRow:(doc,p)=>trashPage(doc,p),
  recordChange:(ctx,p,orderChanged,fn)=>recordChange(ctx,p,orderChanged,fn),
  changeRecords,
  undo:()=>undo(),
  copyText:text=>copyText(text),
  toast:(msg,actionLabel,action)=>toast(msg,actionLabel,action),
  L:(zh,en)=>L(zh,en),
  editPropertyBulk:(ctx,rows,c,rect)=>editCell(ctx,rows,c,rect),
  onAttachFillHandle:(el,ctx)=>gridOps.attachFillHandle(el,ctx),
  onMobileSelectionModeChange:blockId=>{
    const ctrl=controllers.get(blockId)
    if(ctrl&&!ctrl.destroyed)ctrl.onWindowResizeBound()
  },
  ui:{div,span,btn,ib,label,item,pop,pos,typeIcon},
})

const gridOps=new TableGridOpsController<DatabaseContext>(selectionStore,{
  getDoc:()=>S.doc,
  getContext:id=>contexts.get(id),
  getController:id=>controllers.get(id),
  getActiveCell:()=>S.cell,
  getDragType:()=>S.drag?.type??null,
  hasPop,
  canEditPage:canEditRecord,
  isReadOnlyType:type=>readOnly.includes(type),
  isColumnLocked:(ctx,c)=>!!S.team?.columnLocked(ctx,c),
  getTeamPeople:()=>S.team ? S.team.info.people||[] : undefined,
  readCell:(doc,p,c)=>cell(doc,p,c),
  displayCell:(doc,p,c)=>display(doc,p,c),
  parseCellValue:(doc,c,raw,opts)=>parseCell(doc,c,raw,opts),
  canSetRelation,
  writeCell:(doc,p,c,val)=>setCell(doc,p,c,val),
  parseTsv:text=>parseDelimited(text,'\t'),
  formatTsv:rows=>delimited(rows,'\t'),
  cloneValue:val=>clone(val),
  createTextColumn:name=>col('text',name),
  uniqueColumnName:(db,base)=>uniqueName(db,base),
  seedRowForView:(doc,db,ctx)=>seedForView(doc,db,filteredView(ctx)),
  createRow:(doc,db,name,props)=>row(doc,db,name,props,{},S.team?.info),
  changeRecords,
  editCell:(ctx,p,c,target,opts)=>editCell(ctx,p,c,target,opts),
  undo:()=>undo(),
  toast:(msg,actionLabel,action)=>toast(msg,actionLabel,action),
  fail:err=>fail(err),
  stop:e=>stop(e),
  L:(zh,en)=>L(zh,en),
})

const rowsController=new DatabaseRowsController<DatabaseContext>({
  getContext:id=>contexts.get(id),
  hasSelectedRow:(blockId,rowId)=>selectionStore.hasSelectedRow(blockId,rowId),
  selectedRows:ctx=>selectionStore.selectedRows(ctx),
  clearSelectedRows:ctx=>{selectionStore.selectedIds(ctx).clear()},
  selectRow:(ctx,rec,checked,shift,index)=>selectionStore.selectRow(ctx,rec,checked,shift,index),
  duplicateRows:(ctx,rows)=>selectionStore.duplicateRows(ctx,rows),
  removeRows:(ctx,rows)=>selectionStore.removeRows(ctx,rows),
  activateCell:(el,focus)=>selectionStore.activateCell(el,focus),
  scrollToCell:(blockId,rowId,colId)=>controllers.get(blockId)?.scrollToCell(rowId,colId),
})

const tableEnvironment:TableEnvironment={
  contexts, controllers, selectionStore, gridOps, rowsController,
  get editingCell(){ return editingCell },
}

export {reconcileRange}
export {frozenColumns,cellScrollLeft} from './database-table.js'
export {refreshRecordExcerpts} from './layouts.js'

export function addRow(ctx: DatabaseContext | null | undefined, options: AddRowOptions = {}): Page | undefined {
  return rowsController.addRow(ctx,options)
}
function databaseTitle(ctx: DatabaseContext): HTMLElement | null {
  const {db,b,p}=ctx
  if(!ctx.expanded&&(p.database||(b.hideTitle??ctx.v.presentation)))return null
  if(p.showcase&&ctx.v.presentation&&!ctx.expanded){
    const jump=btn(null,db.title,()=>b.linked?openSource(ctx):S.expandDB?.(p,b),'db-title db-title-link',b.linked?L('前往数据源','Open source'):L('展开为整页','Expand as full page'))
    jump.dataset.source=db.id
    return div('db-title-row',jump,ib('more',L('数据库操作','Database options'),(_e,t)=>settings(ctx,t),'db-name-more tiny'))
  }
  const canEdit=()=>!ctx.configLocked&&canDescribeDatabase(p,db)
  const name=h('div',{class:'db-title',contenteditable:canEdit()?'plaintext-only':'false',role:'textbox','aria-label':L('数据库名称','Database title'),'data-placeholder':L('新数据库','New database'),
    oninput:()=>{
      if(!canEdit()){name.textContent=db.title;return}
      typing(p,b.id+'-db-name',()=>{
        db.title=(name.textContent||'').replace(/\n/g,'')
        const doc=S.doc
        if(doc?.pages[db.page]?.database)doc.pages[db.page].title=db.title
      },'workspace')
    },
    onkeydown:(e: KeyboardEvent)=>{if(e.key==='Enter'&&!e.isComposing){stop(e);name.blur();if(!ctx.locked&&!ctx.orderLocked&&!db.order.length)ctx.add({inline:true})}},
    onblur:()=>{if(!name.textContent)name.replaceChildren()}},db.title)
  const tools=ib('more',L('数据库操作','Database options'),(_e, t)=>settings(ctx,t),'db-name-more tiny')
  tools.dataset.menuAction='db-title'
  tools.append(icon('down',18))
  return div('db-title-row',b.linked?ib('arrowUpRight',L('前往数据源','Open source'),()=>openSource(ctx),'tiny'):null,name,db.locked?icon('lock',17):null,tools)
}

function databaseHeading(ctx: DatabaseContext): HTMLElement[] {
  const name=databaseTitle(ctx)
  ctx.root.classList.toggle('gallery-tools',!!(ctx.p.showcase&&ctx.v.presentation&&ctx.v.showToolbar&&!ctx.expanded))
  const single=!!name&&!ctx.expanded&&ctx.b.views.length===1&&!(ctx.p.showcase&&ctx.v.showTabs)
  ctx.root.classList.toggle('single-toolbar',single)
  if(single)return [toolbar(ctx,name)]
  return [name,toolbar(ctx)].filter((node): node is HTMLElement=>Boolean(node))
}
function redrawRows(ctx: DatabaseContext): void {
  const doc=S.doc
  if(!doc)return
  ctx.rows=query(doc,ctx.db,filteredView(ctx),S.query[ctx.b.id]||'',{lang:pref.lang})
  ctx.drawn=ctx.rows
  ctx.drawnIndex=new Map(ctx.rows.map((p,i)=>[p.id,i]))
  const view=ctx.root.querySelector<HTMLElement>('.db-canvas')
  if(!view)return
  if(ctx.v.layout==='table'){
    destroyLayout(ctx.b.id)
    let ctrl=controllers.get(ctx.b.id)
    if(ctrl&&!ctrl.destroyed&&view.contains(ctrl.vscroll)){
      ctrl.updateData(ctx,false)
    }else{
      ctrl?.destroy()
      ctrl=new VirtualTableController(ctx,tableEnvironment)
      controllers.set(ctx.b.id,ctrl)
      view.replaceChildren(ctrl.vscroll)
    }
  }else{
    controllers.get(ctx.b.id)?.destroy()
    controllers.delete(ctx.b.id)
    destroyLayout(ctx.b.id)
    const x=view.scrollLeft
    view.replaceChildren(renderLayout(ctx))
    view.scrollLeft=x
  }
  selectionStore.updateSelected(ctx)
  reconcileCellPicker(tableEnvironment,ctx)
}
function buildContext(p: Page, b: DatabaseBlock, v: DatabaseView, db: Database, root: HTMLElement, expanded=false): DatabaseContext {
  const doc=requireDoc()
  const baseLocked=!!(p.locked||doc.pages[db.page]?.locked)
  const ctx: DatabaseContext={
    p,
    b,
    v,
    db,
    root,
    expanded,
    cols:visibleCols(db,v),
    rows:[],
    drawn:[],
    drawnIndex:new Map<string, number>(),
    locked:baseLocked,
    configLocked:!!(db.locked||baseLocked),
    revision:S.rev,
    serial:S.editSerial,
    access:S.team?.access,
    releaseDetached(){
      // A remount may already have rebound this ID. Never dispose its
      // controller or selection when an earlier branch is being removed.
      const id=ctx.b.id
      if(ctx.root.isConnected||contexts.get(id)!==ctx)return false
      controllers.get(id)?.destroy()
      controllers.delete(id)
      destroyLayout(id)
      selectionStore.releaseBlock(id)
      if(editingCell?.block===id)editingCell=null
      contexts.delete(id)
      return true
    },
    open(record, options = {}){
      return S.openRow(record,{ctx,mode:v.peek||'side',...options})
    },
    add(options){
      return addRow(ctx,options)
    },
    menu(rec, r){
      rowsController.rowMenu(ctx,rec,r)
    },
    move(rec, k, c){
      moveGroup(ctx,rec,k,c)
    },
    drag(rec, t, el){
      rowsController.dragRow(ctx,rec,t,el)
    },
    rowTools(rec, el, key){
      return rowsController.rowTools(ctx,rec,el,()=>key)
    },
    select(rec){
      selectionStore.toggleRow(ctx,rec)
    },
  }
  S.team?.configureDB(ctx)
  attachFilters(ctx,S.team&&!S.team.public?S.team.info.user.id:'')
  return ctx
}
export function renderDatabase(p: Page, rawBlock: Block, expanded=false): HTMLElement {
  const doc=S.doc
  const db=doc&&rawBlock.db?doc.dbs[rawBlock.db]:undefined
  if(!doc||!db||db.trash||trashed(doc,doc.pages[db.page]))return div('missing-db',icon('table'),L('数据源已移至回收站','Data source removed'))
  const b=ensureDatabaseBlock(rawBlock)
  const v=b?(b.views.find(x=>x.id===pref.views[b.id])||b.views[0]):undefined
  if(!b||!v)return div('missing-db',icon('table'),L('数据源已移至回收站','Data source removed'))
  const root=h('section',{class:'database layout-'+v.layout+(expanded?' expanded':''),tabindex:-1,'data-block':b.id,'data-db':db.id})
  const ctx=buildContext(p,b,v,db,root,expanded)

  const prior=contexts.get(b.id)
  if(prior&&prior.expanded!==expanded&&prior.root.closest('#scroll')&&prior.root.isConnected&&
    v.layout==='table'&&
    prior.p===ctx.p&&prior.b===ctx.b&&prior.v===ctx.v&&prior.db===ctx.db&&
    prior.revision===ctx.revision&&prior.serial===ctx.serial&&prior.access===ctx.access&&
    prior.locked===ctx.locked&&prior.configLocked===ctx.configLocked&&
    !prior.root.querySelector('video,audio,iframe,.db-cell:focus-within')){
    prior.expanded=expanded
    const live=prior.root
    live.classList.toggle('expanded',expanded)
    live.querySelector<HTMLElement>(':scope > .db-title-row')?.remove()
    live.querySelector<HTMLElement>(':scope > .db-toolbar')?.replaceWith(...databaseHeading(prior))
    for(const el of live.querySelectorAll<HTMLElement>('.db-cell.focused,.db-cell.in-range'))el.classList.remove('focused','in-range')
    if(live.classList.contains('selecting-rows')||S.rows.get(b.id)?.size)selectionStore.updateSelected(prior)
    const ctrl=controllers.get(b.id)
    if(ctrl){ctrl.updateLayoutClasses();ctrl.onWindowResizeBound()}
    return live
  }

  contexts.set(b.id,ctx)
  append(root,databaseHeading(ctx),div('bulk-holder'),h('div',{class:'db-canvas','data-scroll-key':b.id}))
  redrawRows(ctx)
  return root
}
export function refreshDatabase(id: string, hint: DatabaseRefreshHint=null): void {
  refreshOneDatabase(id,hint)
  // A second database on this page can show a rollup of the edited record.
  const visible=new Set([...contexts.values()].filter(ctx=>ctx.root.isConnected).map(ctx=>ctx.db.id))
  for(const other of visible)if(other!==id&&needsTableRefresh(other))refreshOneDatabase(other)
}
function refreshOneDatabase(id: string, hint: DatabaseRefreshHint=null): void {
  const doc=S.doc
  if(!doc)return
  const autoEdits=consumeCellEdits(id)
  let nextHint: DatabaseRefreshHint=hint
  if(autoEdits==='full')nextHint=null
  if(!nextHint&&autoEdits&&autoEdits!=='full'&&autoEdits.cols.size===1){
    nextHint={kind:'cell',rows:[...autoEdits.rows],colId:[...autoEdits.cols][0]}
  }
  const focus=document.activeElement,old=focus?.closest('.db-cell')
  for(const root of document.querySelectorAll<HTMLElement>('.database[data-db="'+id+'"]')){
    const blockId=root.dataset.block
    if(!blockId)continue
    const prevCtx=contexts.get(blockId)
    if(!prevCtx)continue
    const current=doc.pages[prevCtx.p.id],rawBlock=current?.blocks.find(x=>x.id===blockId)
    if(!rawBlock)continue
    const db=rawBlock.db?doc.dbs[rawBlock.db]:undefined
    if(!db||db.trash){
      controllers.get(blockId)?.destroy()
      controllers.delete(blockId)
      destroyLayout(blockId)
      root.replaceWith(renderDatabase(current,rawBlock,prevCtx.expanded))
      continue
    }
    const b=ensureDatabaseBlock(rawBlock)
    if(!b)continue
    const v=b.views.find(x=>x.id===pref.views[b.id])||b.views[0]
    if(!v)continue
    const ctrl=controllers.get(blockId)

    // Fast path 1: column width patch (zero row rebuild)
    if(nextHint?.kind==='col-width'&&typeof nextHint.colId==='string'&&typeof nextHint.width==='number'){
      if(nextHint.blockId&&nextHint.blockId!==blockId)continue
      if(ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&(!nextHint.viewId||nextHint.viewId===v.id)){
        prevCtx.p=current;prevCtx.b=b;prevCtx.v=v;prevCtx.db=db;prevCtx.revision=S.rev;prevCtx.serial=S.editSerial
        ctrl.patchColumnWidth(nextHint.colId,nextHint.width,false)
        continue
      }
    }

    // Fast path 2: single/multi cell edit patch (zero full rebuild when sort/filter/group unaffected)
    if(nextHint?.kind==='cell'&&Array.isArray(nextHint.rows)&&typeof nextHint.colId==='string'&&ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&
      prevCtx.cols.length===visibleCols(db,v).length){
      prevCtx.revision=S.rev;prevCtx.serial=S.editSerial
      if(ctrl.patchCells(nextHint.rows,nextHint.colId)){
        selectionStore.updateSelected(prevCtx)
        continue
      }
    }

    // Fast path 3: in-place virtual table refresh (keeps scroll container, scrollTop/Left, active editor & focus)
    if(ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&prevCtx.v.layout==='table'&&root.contains(ctrl.vscroll)){
      const nextCtx=buildContext(current,b,v,db,root,prevCtx.expanded)
      contexts.set(blockId,nextCtx)
      // Refresh toolbar if title/rules changed, without destroying .db-canvas / .db-vscroll
      const oldBar=root.querySelector<HTMLElement>(':scope > .db-toolbar')
      const oldTitle=root.querySelector<HTMLElement>(':scope > .db-title-row')
      const active=document.activeElement
      const search=oldBar?.querySelector<HTMLInputElement>('.db-search input')||null
      const editingTitle=active?.matches('.db-title')&&(oldTitle?.contains(active)||oldBar?.contains(active))
      // Preserve only the field in use. Buttons must not pin an obsolete
      // toolbar, and an open/close request must change its structure.
      const sameFields=!!search===(S.query[b.id]!=null)
      const sameView=
        prevCtx.p===nextCtx.p&&prevCtx.b===nextCtx.b&&prevCtx.v===nextCtx.v&&prevCtx.db===nextCtx.db&&
        prevCtx.filterUser===nextCtx.filterUser&&prevCtx.access===nextCtx.access&&prevCtx.configLocked===nextCtx.configLocked
      const keepInput=sameView&&sameFields&&(editingTitle||Boolean(search&&search===active))
      if(keepInput&&oldBar){
        renderRules(nextCtx,oldBar)
      }else if(!sameFields||!editingCell||editingCell.block!==blockId){
        const hadSingle=root.classList.contains('single-toolbar')
        oldTitle?.remove()
        const heading=databaseHeading(nextCtx)
        if(oldBar)oldBar.replaceWith(...heading)
        else if(hadSingle)root.prepend(...heading)
        if(!search&&S.query[b.id]!=null)revealSearch(root)
      }
      redrawRows(nextCtx)
      continue
    }

    // Fallback: view layout switched or non-table layout -> full mount with motion transition
    const x=root.querySelector<HTMLElement>('.db-canvas')?.scrollLeft??0
    const tabs=root.querySelector<HTMLElement>('.db-tabs')?.scrollLeft??0
    const activeSearch=root.querySelector<HTMLInputElement>('.db-search input:focus')
    const previous=viewBefore(root)
    ctrl?.destroy()
    controllers.delete(blockId)
    destroyLayout(blockId)
    const next=renderDatabase(current,b,prevCtx.expanded)
    root.replaceWith(next)
    if(activeSearch&&prevCtx.v.id===v.id){
      const search=next.querySelector<HTMLInputElement>('.db-search input')
      if(search){
        search.focus({preventScroll:true})
        search.setSelectionRange(activeSearch.selectionStart,activeSearch.selectionEnd)
      }
    }
    rebindMenu(root,next)
    const nextCanvas=next.querySelector<HTMLElement>('.db-canvas')
    if(nextCanvas)nextCanvas.scrollLeft=x
    const nextTabs=next.querySelector<HTMLElement>('.db-tabs')
    if(nextTabs)nextTabs.scrollLeft=tabs
    viewAfter(previous,next)
  }
  for(const group of document.querySelectorAll<HTMLElement>('.row-props[data-props="'+id+'"]')){
    const recId=group.dataset.record
    const p=recId?doc.pages[recId]:undefined
    const db=doc.dbs[id]
    const nextProps=p&&db?rowProperties(p,db):null
    if(nextProps)group.replaceWith(nextProps)
  }
  if(old&&S.cell&&!editingCell)findMountedCellElement(S.cell.block,S.cell.p,S.cell.c)?.focus({preventScroll:true})
}
export function setupDB(): void {
  setupViews()
  gridOps.bindGlobalListeners()
  Object.assign(S,{
    database:renderDatabase,
    redrawRows,
    stepCell:(ctx: DatabaseContext, p: Page | string, c: Column | string, dy: number, dx: number, extend=false)=>gridOps.stepCell(ctx,p,c,dy,dx,extend),
    pasteGrid:(ctx: DatabaseContext, p: Page, c: Column, text: string)=>gridOps.pasteGrid(ctx,p,c,text),
    rowProperties,
    parentPicker,
    setEditingCell:(info: ActiveCellEditor | null)=>{editingCell=info},
    context:(id: string)=>contexts.get(id),
    tableController:(id: string)=>controllers.get(id),
    clearContexts:(keep?: string | null, resetForms=false)=>{
      if(resetForms)clearMountedForms()
      const ctx=keep?contexts.get(keep):undefined
      for(const [id,ctrl] of controllers){
        if(id!==keep){ctrl.destroy();controllers.delete(id)}
      }
      selectionStore.retainOnly(keep)
      if(!keep)destroyLayout()
      else{
        for(const id of contexts.keys())if(id!==keep)destroyLayout(id)
      }
      contexts.clear()
      if(keep&&ctx)contexts.set(keep,ctx)
    },
    addRow:(_p: Page, b: Block)=>{const ctx=contexts.get(b.id);if(ctx)addRow(ctx)},
  })
}
