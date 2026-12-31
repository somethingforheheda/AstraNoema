import type {Column, Database, NotebookDoc, Page, PageProps} from './types.js'
import type {Anchor, DatabaseBlock, DatabaseContext as SharedDatabaseContext, DatabaseView, FilterState, ViewConfig} from './database-types.js'
import type {SummaryColumnMetrics, SummaryItem} from './database-summary.js'
import {SUMMARY_GROUP_HEIGHT, hasActiveSummary} from './database-summary.js'
import {findMountedCellElement} from './database-selection.js'
import {S,copyAccess, title, pageURL, viewOwner, canDescribeDatabase} from './state.js'
import {groupBy, groupByNested, column, display, setCell, delimited, row, moveTo, copyPage, clone, seedForView, groupValue, trashed, recordTree, setRecordParent, ancestors, invalidateDB, sourceBlock} from './model.js'
import {h, div, span, icon, btn, ib, item, label, line, note, pop, pos, dismiss, checkbox, L, toast, copyText, stop, input} from './ui.js'
import {canSetRelation, editCell, viewChange, recordChange} from './properties.js'
import {recordTemplate} from './views.js'
import {canAddInGroup, occupiedGroup, groupLabel, groupLocked, isRegroup, groupDropInfo, applyRegroup, toastReadOnlyGroup, toastSortOrder} from './layouts.js'
import {touchMove, markEdge, animateUI} from './motion.js'
import {filteredView} from './view-filters.js'

export interface RowOpenOptions {
  mode?: string
  focus?: boolean
}

export interface AddRowOptions {
  template?: string | Pick<Page, 'id'> | null
  title?: string
  group?: string
  day?: string
  props?: PageProps
  parent?: Page | null
  after?: Page | null
  keepSearch?: boolean
  silent?: boolean
  inline?: boolean
}

export interface DatabaseRowsContext extends SharedDatabaseContext {
  p: Page
  b: DatabaseBlock
  v: DatabaseView
  db: Database
  root: HTMLElement
  expanded: boolean
  cols: Column[]
  rows: Page[]
  drawn: Page[]
  drawnIndex: Map<string, number>
  locked: boolean
  configLocked: boolean
  orderLocked?: boolean
  revision: number
  serial: number
  access: number | undefined
  filterUser?: string
  personalFilters?: FilterState | null
  last?: Page
  shiftSelecting?: boolean
  open(record: Page, options?: RowOpenOptions): unknown
  add(options?: AddRowOptions): Page | undefined
  menu(rec: Page, anchor: Anchor): void
  move(rec: Page, key: string, col?: Column): void
  drag(rec: Page, grip: HTMLElement, el?: HTMLElement): void
  rowTools(rec: Page, el: HTMLElement, key: string): HTMLElement
  select(rec: Page): void
}

export interface RecordTreeNode {
  p: Page
  depth: number
  count: number
  closed: boolean
}

export interface SubGroupBucket {
  key: string
  rows: Page[]
}

export interface GroupBucket {
  key: string
  rows: Page[]
  subGroups?: SubGroupBucket[]
}

export interface VirtualRowItem {
  kind: 'row'
  key: string
  p: Page
  rowNo: number
  drawnIdx: number
  groupKey: string
  subKey: string | undefined
  tree: RecordTreeNode | null
}

export interface VirtualGroupItem {
  kind: 'group'
  key: string
  groupKey: string
  prop: Column
  count: number
  closed: boolean
}

export interface VirtualSubGroupItem {
  kind: 'subgroup'
  key: string
  groupKey: string
  subKey: string
  subUid: string
  prop: Column
  count: number
  closed: boolean
}

export interface VirtualGuideItem {
  kind: 'guide'
  key: string
}

export interface VirtualAddItem {
  kind: 'add'
  key: string
  groupKey?: string
  prop?: Column
}

export type StructuralVirtualItem =
  | VirtualGroupItem
  | VirtualSubGroupItem
  | VirtualGuideItem
  | VirtualAddItem

export type VirtualItem =
  | VirtualRowItem
  | StructuralVirtualItem
  | SummaryItem

export interface FlatItemsPlan {
  items: VirtualItem[]
  drawn: Page[]
  drawnIndex: Map<string, number>
  rowIdToFlat: Map<string, number | number[]>
  heights: Int32Array
  footerItem: SummaryItem | null
}

export interface StructuralMountEntry {
  el: HTMLElement
  itemKey: string
  item: VirtualItem
  colMap: Map<number, HTMLElement> | null
}

export interface DatabaseRowsHost<Ctx extends DatabaseRowsContext = DatabaseRowsContext> {
  getContext(blockId: string): Ctx | undefined
  hasSelectedRow(blockId: string, rowId: string): boolean
  selectedRows(ctx: Ctx): Page[]
  clearSelectedRows(ctx: Ctx): void
  selectRow(ctx: Ctx, rec: Page | undefined, checked: boolean, shift: boolean, index?: number): void
  duplicateRows(ctx: Ctx, rows: readonly Page[]): void
  removeRows(ctx: Ctx, rows: readonly Page[]): void
  activateCell(el: HTMLElement, focus?: boolean): void
  scrollToCell(blockId: string, rowId: string, colId: string): void
}

function requireDoc(): NotebookDoc {
  if(!S.doc)throw new Error('Document is not loaded')
  return S.doc
}

export function isContainedNode(container: Node, target: EventTarget | null): boolean {
  return target instanceof Node&&container.contains(target)
}

export function foldedKey(ctx: Pick<ViewConfig, 'v'>, p: Page): string {
  return 'item:'+ctx.v.id+':'+p.id
}

type ParentContext = Omit<ViewConfig, 'detail'> & {detail?: boolean}

export function parentPicker(ctx: ParentContext, p: Page, r: Anchor): void {
  if(ctx.configLocked||p.locked||!S.doc||!ctx.v)return
  const ownsView=viewOwner(),previous=p.parent,sourceId=ctx.db.page
  const live=()=>{
    const doc=S.doc
    if(!doc||!ownsView())return null
    const db=doc.dbs[ctx.db.id],record=doc.pages[p.id],host=doc.pages[ctx.p.id]
    const source=db&&doc.pages[db.page]
    if(!db||db.trash||db.page!==sourceId||!source||trashed(doc,source)||!canDescribeDatabase(source,db)||
      !record||record.db!==db.id||record.template||record.locked||record.parent!==previous||
      trashed(doc,record)||!db.order.includes(record.id)||!host||host.locked||trashed(doc,host)||
      S.team&&!S.team.canEdit(record))return null
    if(ctx.detail){
      if(host!==record||sourceBlock(doc,db)?.id!==ctx.b.id)return null
    }else{
      const current=S.context?.(ctx.b.id)
      if(!current?.root.isConnected||current.p!==host||current.db!==db||current.v.id!==ctx.v.id||
        current.filterUser!==ctx.filterUser||current.configLocked||current.locked)return null
    }
    return {doc,db,record,host}
  }
  const eligible=(doc:NotebookDoc,db:Database,x:Page|null|undefined):x is Page=>!!x&&x.db===db.id&&
    !x.template&&!x.locked&&!trashed(doc,x)&&!ancestors(doc,x.id).some(a=>a.id===p.id)
  const changed=()=>toast(L('父项目或权限已变化，本次未保存。请重新选择。','The parent or permissions changed. Select a parent again.'))
  const choose=(id: string | null): void=>{
    dismiss()
    const target=live()
    if(!target){changed();return}
    const {doc,db,record,host}=target
    const next=id?doc.pages[id]:null
    if(id&&(!db.order.includes(id)||!eligible(doc,db,next))){changed();return}
    if(record.parent===(next?.id||db.page))return
    viewChange({p:host,db,v:ctx.v},()=>{
      if(!setRecordParent(doc,record,next))throw Error(L('无法更改父项目','Unable to change the parent item'))
      if(next)S.collapsed.delete(foldedKey(ctx,next))
    })
    if(S.peekId)S.render()
  }
  const choices=div('menu-scroll')
  const find=input('',L('查找父项目…','Find parent item…'),draw)
  function draw(): void {
    const target=live()
    if(!target){choices.replaceChildren(note(L('父项目或权限已变化','The parent or permissions changed')));return}
    const {doc,db}=target
    const q=find.value.toLowerCase()
    const results=db.order
      .map(id=>doc.pages[id])
      .filter((x): x is Page=>eligible(doc,db,x)&&title(x).toLowerCase().includes(q))
      .slice(0,80)
    choices.replaceChildren(...results.map(x=>item('page',title(x),()=>choose(x.id),previous===x.id?icon('check',15):null)))
    if(!results.length)choices.append(note(L('没有可选的父项目','No parent items available')))
  }
  draw()
  pop(r,[label(L('更改父项目','Change parent item')),div('pad',find),
    item('arrowUpRight',L('移到顶层','Move to top level'),()=>choose(null),p.parent===ctx.db.page?icon('check',15):null),line(),choices],
    {width:300,focus:find})
}

export function moveGroup(ctx: DatabaseRowsContext, p: Page, key: string, c: Column | undefined=column(ctx.db,ctx.v.group)): void {
  const doc=S.doc
  if(!doc||!c||p.locked||!isRegroup(p,c,key))return
  if(groupLocked(ctx,c,key))return toastReadOnlyGroup(occupiedGroup(c,key))
  const next=groupValue(doc,c,key)
  if(canSetRelation(doc,c,p,next))setCell(doc,p,c,next)
}

export function buildTableFlatItems(
  doc: NotebookDoc,
  ctx: DatabaseRowsContext,
  baseHeight: number,
  hasWrapColumns: boolean,
  estimateWrappedHeight: (item: VirtualRowItem) => number,
): FlatItemsPlan {
  const {db,v}=ctx
  const prop=column(db,v.group)
  const subProp=prop&&v.subGroup&&v.subGroup!==v.group?column(db,v.subGroup):undefined
  const buckets: GroupBucket[]=subProp
    ?groupByNested(doc,ctx.rows,prop,subProp,v.hideEmpty===false)
    :groupBy(doc,ctx.rows,prop,v.hideEmpty===false).map(([key,rows])=>({key,rows,subGroups:undefined}))

  const items: VirtualItem[]=[]
  const drawn: Page[]=[]
  const drawnIndex=new Map<string, number>()
  const rowIdToFlat=new Map<string, number | number[]>()
  const nested=Boolean(db.subitems&&(!v.subitems||v.subitems==='nested'))
  let rowCounter=0
  let footerItem: SummaryItem | null=null

  const pushRow=(p: Page, tree: RecordTreeNode | null, groupKey: string, subKey?: string): void=>{
    const dIdx=drawn.length
    drawn.push(p)
    if(!drawnIndex.has(p.id))drawnIndex.set(p.id,dIdx)
    const flatIdx=items.length
    // A multi-select group may render the same record more than once.
    // Keep the single-index fast path for ordinary (including large) tables.
    const earlier=rowIdToFlat.get(p.id)
    if(earlier===undefined)rowIdToFlat.set(p.id,flatIdx)
    else if(typeof earlier==='number')rowIdToFlat.set(p.id,[earlier,flatIdx])
    else earlier.push(flatIdx)
    items.push({kind:'row',key:'r:'+p.id+':'+groupKey+(subKey!==undefined?':'+subKey:''),p,rowNo:rowCounter++,drawnIdx:dIdx,groupKey,subKey,tree})
  }

  const pushRowList=(list: Page[], groupKey: string, subKey?: string): void=>{
    if(nested){
      const visible=recordTree(list,(p: Page)=>S.collapsed.has(foldedKey(ctx,p)))
      for(let i=0;i<visible.length;i++)pushRow(visible[i].p,visible[i],groupKey,subKey)
    }else{
      for(let i=0;i<list.length;i++)pushRow(list[i],null,groupKey,subKey)
    }
  }

  // The query already includes any requested empty groups. A generic add row
  // must not invent an unassigned group or override a filter's initial value.
  if(!buckets.length&&!ctx.locked&&!ctx.orderLocked)items.push({kind:'add',key:'add'})
  for(const {key,rows,subGroups} of buckets){
    const closed=Boolean(prop&&S.collapsed.has(v.id+':'+key))
    if(prop){
      items.push({kind:'group',key:'g:'+key,groupKey:key,prop,count:rows.length,closed})
      if(closed)continue
    }
    if(subProp&&subGroups){
      for(const sg of subGroups){
        const subUid='sub:'+v.id+':'+key+':'+sg.key
        const subClosed=S.collapsed.has(subUid)
        items.push({kind:'subgroup',key:'sg:'+key+':'+sg.key,groupKey:key,subKey:sg.key,subUid,prop:subProp,count:sg.rows.length,closed:subClosed})
        if(!subClosed)pushRowList(sg.rows,key,sg.key)
      }
    }else{
      pushRowList(rows,key)
    }
    if(!ctx.locked&&!ctx.orderLocked&&canAddInGroup(ctx,prop,key)){
      // Pure visual guides. No blank records in counts, filters, exports or sync.
      if(!db.order.length&&!ctx.p.database&&!ctx.expanded&&!ctx.b.linked&&!prop&&
         !S.query[ctx.b.id]&&!filteredView(ctx).filters?.length){
        for(let i=0;i<3;i++)items.push({kind:'guide',key:'guide:'+i})
      }
      items.push({kind:'add',key:'a:'+key,groupKey:key,prop})
    }
    // Explicit calculations still report zero under an empty filter.
    if(hasActiveSummary(ctx.cols,v)){
      const summaryItem: SummaryItem={kind:'summary',key:'s:'+key,groupKey:key,rows}
      if(prop){
        items.push(summaryItem)
      }else{
        // Keep the overall footer outside the recycled rows and in the
        // same horizontal scroll container as the header and cells.
        footerItem=summaryItem
      }
    }
  }

  const heights=new Int32Array(items.length)
  for(let i=0;i<items.length;i++){
    const it=items[i]
    if(it.kind==='group'){heights[i]=44;continue}
    if(it.kind==='subgroup'){heights[i]=36;continue}
    if(it.kind==='guide'){heights[i]=baseHeight;continue}
    if(it.kind==='add'){heights[i]=35;continue}
    if(it.kind==='summary'){heights[i]=SUMMARY_GROUP_HEIGHT;continue}
    heights[i]=hasWrapColumns?estimateWrappedHeight(it):baseHeight
  }

  return {items,drawn,drawnIndex,rowIdToFlat,heights,footerItem}
}

export class DatabaseRowsController<Ctx extends DatabaseRowsContext = DatabaseRowsContext> {
  readonly host: DatabaseRowsHost<Ctx>

  constructor(host: DatabaseRowsHost<Ctx>) {
    this.host=host
  }

  rowMenu(ctx: Ctx, p: Page, r: Anchor): void {
    const owns=viewOwner(),blockId=ctx.b.id,hostId=ctx.p.id,viewId=ctx.v.id,dbId=ctx.db.id
    const {access,filterUser,locked,configLocked,orderLocked}=ctx
    const isPicked=this.host.hasSelectedRow(blockId,p.id)
    const selected=isPicked?this.host.selectedRows(ctx):[p]
    const ids=selected.map(rec=>rec.id)
    const titleCol=ctx.db.columns.find(c=>c.type==='title')
    const changed=()=>toast(L('记录、视图或权限已变化，请重新打开行菜单。','Records, view or permissions changed. Reopen the row menu.'))
    // A peer edit may replace the host DOM while the menu remains open.
    // Use the original IDs with the current view, never a recycled row node.
    const action=(run:(live:Ctx,rec:Page,rows:Page[])=>unknown)=>()=>{
      const doc=S.doc,live=this.host.getContext(blockId),rec=doc?.pages[p.id]
      if(!owns()||!doc||!live?.root.isConnected||live.p.id!==hostId||live.p!==doc.pages[hostId]||
        live.db.id!==dbId||live.db!==doc.dbs[dbId]||live.db.trash||live.v.id!==viewId||
        live.filterUser!==filterUser||live.access!==access||access!==S.team?.access||
        locked!==live.locked||configLocked!==live.configLocked||orderLocked!==live.orderLocked||
        !rec||rec.db!==dbId||rec.template||rec.parent!==p.parent||!!rec.locked!==!!p.locked||
        trashed(doc,rec)||!live.rows.includes(rec)||this.host.hasSelectedRow(blockId,rec.id)!==isPicked)return changed()
      const picked=isPicked?this.host.selectedRows(live):[rec]
      if(!ids.length||picked.length!==ids.length||picked.some((row,i)=>
        row.id!==ids[i]||row!==doc.pages[row.id]||row.db!==dbId||row.trash||
        !!row.locked!==!!selected[i].locked))return changed()
      return run(live,rec,picked)
    }
    pop(r,[
      item('panelRight',L('侧边打开','Open in side peek'),action((live,rec)=>live.open(rec,{mode:'side'}))),
      item('maximize',L('整页打开','Open as page'),action((_,rec)=>S.navigate(rec))),
      item('link',L('复制链接','Copy link'),action((_,rec)=>copyText(pageURL(rec)))),
      item('duplicate',L('复制表格内容','Copy cells'),action((live,_,rows)=>{
        const doc=requireDoc()
        copyText(delimited(rows.map(rec=>live.cols.map(c=>display(doc,rec,c))),'\t'))
      })),
      !locked&&!p.locked&&titleCol?item('pen',L('编辑标题','Edit title'),action((live,rec)=>{
        const col=column(live.db,titleCol.id)
        if(col?.type!=='title'||S.team?.columnLocked(live,col))return changed()
        editCell(live,rec,col,r)
      })):null,
      !locked?[
        line(),
        item('checkSquare',isPicked?L('取消选择此行','Deselect row'):L('选择记录','Select row'),action((live,rec)=>live.select(rec))),
        !orderLocked?item('plus',L('在下方插入','Insert below'),action((live,rec)=>live.add({after:rec,inline:true}))):null,
        !configLocked&&!p.locked?[
          item('plus',L('添加子项目','Add sub-item'),action((live,rec)=>live.add({parent:rec,inline:true}))),
          item('arrowUpRight',L('更改父项目','Change parent item'),action((live,rec)=>parentPicker(live,rec,r))),
        ]:null,
        !orderLocked?item('duplicate',L('创建副本','Duplicate'),action((live,_,rows)=>this.host.duplicateRows(live,rows))):null,
        !p.locked&&!S.team?.public?item('trash',L('移到回收站','Move to trash'),action((live,_,rows)=>this.host.removeRows(live,rows)),null,'danger'):null,
      ]:null,
    ],{width:230,sheet:true})
  }

  addRow(ctx: Ctx | null | undefined, options: AddRowOptions = {}): Page | undefined {
    if(!ctx?.db||ctx.locked||ctx.orderLocked||!S.doc)return
    const {db,v}=ctx
    if(!canAddInGroup(ctx,column(db,v.group),options.group)){
      toast(L('这个分组为只读或已不可用，请选择其他分组。','Choose another group. This group is read-only or unavailable.'))
      return
    }
    const doc=S.doc,values=options.props
    if(values&&db.columns.some(c=>Object.hasOwn(values,c.id)&&!canSetRelation(doc,c,undefined,values[c.id]))){
      toast(L('关联记录不可编辑，已保留填写内容。','The related record is not editable. Your entries were kept.'))
      return
    }
    const requested=options.template
    const id=requested===undefined?db.default:typeof requested==='string'?requested:requested?.id
    const template: Page | null=id&&db.templates.includes(id)?recordTemplate(db,id):null
    if(requested&&!template){
      toast(L('模板已不可用，请重新选择','Template unavailable. Choose another template.'))
      return
    }
    const created: {page: Page | undefined}={page:undefined}
    recordChange(ctx,null,true,()=>{
      const doc=requireDoc()
      const name=options.title??template?.title??''
      const props=seedForView(doc,db,filteredView(ctx),options.group,options.day,template?.props,name)
      if(options.props)Object.assign(props,clone(options.props))
      const nextPage: Page=template
        ?copyPage(doc,template,{title:name,template:false,locked:false,props},true,copyAccess())
        :row(doc,db,name,props,{},S.team?.info)
      if(template)invalidateDB(db,doc)
      created.page=nextPage
      const afterParentId=options.after?.parent
      const afterParent=afterParentId?doc.pages[afterParentId]:undefined
      const parent=options.parent||(afterParent?.db===db.id?afterParent:null)
      if(parent&&!ctx.configLocked){
        if(!setRecordParent(doc,nextPage,parent))throw Error(L('无法更改父项目','Unable to change the parent item'))
        S.collapsed.delete(foldedKey(ctx,parent))
      }
      for(const c of db.columns)if(c.type==='relation'&&c.mirror&&nextPage.props[c.id]){
        if(canSetRelation(doc,c,nextPage,nextPage.props[c.id]))setCell(doc,nextPage,c,nextPage.props[c.id])
        else delete nextPage.props[c.id]
      }
      if(options.after){moveTo(db.order,nextPage.id,options.after.id,true);invalidateDB(db)}
      if(!options.keepSearch)delete S.query[ctx.b.id]
      this.host.clearSelectedRows(ctx)
    })
    const liveDoc=S.doc
    const p=created.page
    if(!p||!liveDoc||liveDoc.pages[p.id]!==p)return
    if(options.silent)return p
    const live=this.host.getContext(ctx.b.id)||ctx
    if(options.inline&&v.layout==='table'){
      this.host.scrollToCell(ctx.b.id,p.id,'title')
      const titleCol=column(db,'title')
      const target=titleCol?findMountedCellElement(ctx.b.id,p.id,titleCol.id):null
      if(target&&titleCol){
        this.host.activateCell(target,false)
        editCell(live,p,titleCol,target,{select:true})
        return p
      }
    }
    live.open(p,{focus:true})
    return p
  }

  dragRow(ctx: Ctx, p: Page, grip: HTMLElement, el?: HTMLElement): void {
    const liveRow=(): Page=>{
      const rowId=el?.dataset.row
      return (rowId?S.doc?.pages[rowId]:undefined)||p
    }
    grip.draggable=true
    if(el&&!p.locked){
      touchMove(
        grip,
        el,
        'row',
        ()=>{const cur=liveRow();if(cur&&!cur.locked)S.drag={type:'dbrow',db:ctx.db.id,row:cur.id}},
        ()=>{S.drag=null},
        el.matches('.record-list')?'.record-list':'.db-row',
        (t: Anchor)=>this.rowMenu(this.host.getContext(ctx.b.id)||ctx,liveRow(),t),
      )
    }
    grip.ondragstart=e=>{
      const cur=liveRow()
      if(!cur||cur.locked){e.preventDefault();return}
      e.stopPropagation()
      S.drag={type:'dbrow',db:ctx.db.id,row:cur.id}
      if(e.dataTransfer){
        e.dataTransfer.setData('text/plain',title(cur))
        e.dataTransfer.effectAllowed='move'
        if(el)e.dataTransfer.setDragImage(el,10,10)
      }
    }
    grip.ondragend=()=>{
      S.drag=null
      ctx.root.querySelectorAll<HTMLElement>('.drop-before,.drop-after,.drop-over').forEach(x=>x.classList.remove('drop-before','drop-after','drop-over'))
    }
  }

  // Tables recycle row elements. Resolve the live record, group and view at
  // interaction time so controls never act on a previous occupant of the row.
  rowTools(ctx: Ctx, p: Page, el: HTMLElement, groupKey: () => string | undefined, subKey?: () => string | undefined): HTMLElement {
    const live=(): Ctx=>this.host.getContext(ctx.b.id)||ctx
    const record=(): Page | undefined=>{
      const rowId=el.dataset.row
      return rowId?S.doc?.pages[rowId]:undefined
    }
    const add=ib('plus',L('在下方插入','Insert below'),()=>{
      const current=live(),after=record()
      if(after)current.add({after,inline:true,group:current.v.group?groupKey():undefined})
    },'row-insert tiny',16)
    const grip=ib('grip',L('拖动排序，点击打开菜单','Drag to reorder, click for options'),(_e, t)=>{
      const rec=record()
      if(rec)this.rowMenu(live(),rec,t)
    },'row-grip tiny',16)
    const check=checkbox(
      this.host.hasSelectedRow(ctx.b.id,p.id),
      (yes, e)=>{
        this.host.selectRow(live(),record(),yes,Boolean(e.shiftKey)||Boolean(live().shiftSelecting),Number(el.dataset.drawnIdx))
      },
      L('选择记录','Select row'),
    )
    check.addEventListener('click',e=>{live().shiftSelecting=e.shiftKey})
    this.dragRow(ctx,p,grip,el)
    const draggedRowId=(): string | null=>{
      const drag=S.drag
      if(!drag||drag.type!=='dbrow'||drag.db!==ctx.db.id||!drag.row||live().locked)return null
      return drag.row
    }
    const dropInfo=(current: Ctx, source: Page)=>{
      const key=subKey?.()
      const subCol=key==null?null:column(current.db,current.v.subGroup)
      return groupDropInfo(current,source,column(current.db,current.v.group),groupKey(),subCol,key)
    }
    const below=(e: DragEvent): boolean=>{const r=pos(el);return e.clientY>=r.top+r.height/2}
    el.ondragover=e=>{
      const rowId=draggedRowId()
      const doc=S.doc
      if(!rowId||!doc)return
      const current=live(),source=doc.pages[rowId]
      if(!source||source.locked)return
      const sec=el.closest('.card-section')
      if(!e.altKey||current.configLocked||record()?.locked){
        const info=dropInfo(current,source)
        if(info.locked){
          stop(e)
          markEdge(el)
          el.classList.remove('drop-over')
          sec?.classList.remove('drop-over')
          return
        }
        if(info.fixedOrder){
          stop(e)
          markEdge(el)
          if(sec){
            el.classList.remove('drop-over')
            sec.classList.toggle('drop-over',info.regroup)
          }else{
            el.classList.toggle('drop-over',info.regroup)
          }
          return
        }
      }
      stop(e)
      el.classList.remove('drop-over')
      sec?.classList.remove('drop-over')
      markEdge(el,rowId===el.dataset.row?null:below(e)?'after':'before')
    }
    el.ondragleave=e=>{if(!isContainedNode(el,e.relatedTarget)){markEdge(el);el.classList.remove('drop-over')}}
    el.ondrop=e=>{
      const rowId=draggedRowId()
      const doc=S.doc
      if(!rowId||!doc)return
      stop(e)
      const current=live(),source=doc.pages[rowId],target=record()
      const after=el.classList.contains('drop-after')||(!el.classList.contains('drop-before')&&below(e))
      S.drag=null
      markEdge(el)
      el.classList.remove('drop-over')
      el.closest('.card-section')?.classList.remove('drop-over')
      if(!source||source.locked||!target||source===target)return
      if(e.altKey&&!current.configLocked&&!target.locked){
        viewChange(current,()=>{
          const liveDoc=requireDoc()
          if(!setRecordParent(liveDoc,source,target))throw Error(L('不能移入自己的子项目','Cannot move into a descendant'))
          S.collapsed.delete(foldedKey(current,target))
        })
        return
      }
      const info=dropInfo(current,source)
      if(info.locked)return toastReadOnlyGroup(info.occupied)
      if(info.fixedOrder&&!info.regroup)return toastSortOrder(current)
      recordChange(current,source,!info.fixedOrder,()=>{
        if(!info.fixedOrder){
          moveTo(current.db.order,source.id,target.id,after)
          invalidateDB(current.db)
        }
        applyRegroup(current,source,info)
      })
    }
    return div('row-tools',ctx.orderLocked?null:add,grip,h('label','row-selector',check))
  }

  mountStructuralItem(
    ctx: Ctx,
    item: StructuralVirtualItem,
    metrics: SummaryColumnMetrics,
    syncGuideColumns: (entry: StructuralMountEntry) => void,
  ): StructuralMountEntry {
    const {v,db}=ctx
    if(item.kind==='group'){
      const el=div('db-vitem db-vgroup')
      const groupUid=v.id+':'+item.groupKey
      const lbl=btn(item.closed?'right':'down',[groupLabel(ctx,item.prop,item.groupKey),span('group-count',String(item.count))],()=>{
        const opened=!!item.closed
        if(item.closed)S.collapsed.delete(groupUid);else S.collapsed.add(groupUid)
        S.render('db:'+db.id)
        const svg=ctx.root.querySelector<SVGElement>('.group-label[data-group-key="'+CSS.escape(groupUid)+'"] > svg:first-child')
        if(svg)animateUI(svg,[{rotate:opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
      },'btn group-label','',14)
      lbl.dataset.groupKey=groupUid
      lbl.setAttribute('aria-expanded',String(!item.closed))
      el.append(div('group-heading',lbl,!ctx.locked&&!ctx.orderLocked&&canAddInGroup(ctx,item.prop,item.groupKey)?ib('plus',L('在此组新建','New page in group'),()=>ctx.add({group:item.groupKey,inline:true}),'tiny',16):null))
      if(!ctx.locked&&item.prop){
        el.ondragover=e=>{
          const drag=S.drag,doc=S.doc
          if(!drag||drag.type!=='dbrow'||drag.db!==db.id||!drag.row||!doc)return
          const liveCtx=this.host.getContext(ctx.b.id)||ctx,source=doc.pages[drag.row]
          if(!source||source.locked)return
          stop(e)
          const regroup=isRegroup(source,item.prop,item.groupKey)
          el.classList.toggle('drop-over',regroup&&!groupLocked(liveCtx,item.prop,item.groupKey))
        }
        el.ondragleave=e=>{if(!isContainedNode(el,e.relatedTarget))el.classList.remove('drop-over')}
        el.ondrop=e=>{
          const drag=S.drag,doc=S.doc
          if(!drag||drag.type!=='dbrow'||drag.db!==db.id||!drag.row||!doc)return
          stop(e);el.classList.remove('drop-over')
          const liveCtx=this.host.getContext(ctx.b.id)||ctx,source=doc.pages[drag.row];S.drag=null
          if(!source||source.locked)return
          if(!isRegroup(source,item.prop,item.groupKey))return
          if(groupLocked(liveCtx,item.prop,item.groupKey))return toastReadOnlyGroup(occupiedGroup(item.prop,item.groupKey))
          recordChange(liveCtx,source,false,()=>moveGroup(liveCtx,source,item.groupKey))
        }
      }
      return {el,itemKey:item.key,item,colMap:null}
    }
    if(item.kind==='subgroup'){
      const el=div('db-vitem db-vsubgroup')
      const lbl=btn(item.closed?'right':'down',[groupLabel(ctx,item.prop,item.subKey),span('group-count',String(item.count))],()=>{
        if(item.closed)S.collapsed.delete(item.subUid);else S.collapsed.add(item.subUid)
        S.render('db:'+db.id)
      },'btn group-label sub-group-label','',13)
      lbl.dataset.groupKey=item.subUid
      lbl.setAttribute('aria-expanded',String(!item.closed))
      el.append(div('group-heading sub-heading',lbl))
      return {el,itemKey:item.key,item,colMap:null}
    }
    if(item.kind==='guide'){
      const el=btn(null,null,()=>ctx.add({inline:true}),'db-vitem db-guide',L('新建页面','New page'))
      el.tabIndex=-1
      if(metrics.gutterWidth){
        const gutter=span('db-v-gutter')
        gutter.style.width=metrics.gutterWidth+'px'
        el.append(gutter)
      }
      const entry: StructuralMountEntry={el,itemKey:item.key,item,colMap:new Map<number, HTMLElement>()}
      syncGuideColumns(entry)
      return entry
    }
    const el=div('db-vitem db-vadd',btn('plus',L('新建页面','New page'),()=>ctx.add({group:item.prop?item.groupKey:undefined,inline:true}),'btn add-row'))
    return {el,itemKey:item.key,item,colMap:null}
  }
}
