import type {Anchor,DatabaseContext,Person} from './database-types.js'
import type {Column,MediaRef,Page} from './types.js'
import {S,title,afterPageSave} from './state.js'
import {validCardRatio} from './page-layout.js'
import {timelineRows} from './timeline-row.js'
import {monthView} from './month-view.js'
import {readSpan} from './calendar-range.js'
import {openCalendarImport} from './calendar-import.js'
import {activeDatabase,activeRelationTarget,assignablePerson,cell,column,mirrorOccupied,viewDateColumn,empty,groupBy,dayKey,plusDays,tagTypes,newView,readOnly,row,parseCell,groupValue,calculateColumn,colors,matches,moveTo,recordTree,safeURL,invalidateDB} from './model.js'
import {$,h,div,span,grow,append,btn,ib,icon,item,checkbox,pageIcon,label,input,select,line,note,pop,pos,toast,L,pref,preferences,stop} from './ui.js'
import {canEditMirror,viewChange,viewEditor,addChartMeasure,recordChange,cellContent,editCell,monthText,labelFor,typeIcon,fileDrop,dateLabel,formatNumber} from './properties.js'
import {mediaKind,previewNode,mediaPicker,fileList} from './media.js'
import {plain} from './rich.js'
import {filteredView} from './view-filters.js'
import {holdCardMenu,touchMove,markEdge,animateUI} from './motion.js'
import {AdaptiveVirtualizer,toVisualTop,computeGridMetrics} from './db-virtual.js'


type Groups=[string,Page[]][]
type NestedRow={p:Page;count:number;closed:boolean;depth:number}
type GroupRow={kind:'group';key:string;items:Page[];closed:boolean}|{kind:'add';groupKey:string}
type ListRow=GroupRow|{kind:'row';entry:Page|NestedRow;groupKey:string;drawnIdx:number}
type GalleryRow=GroupRow|{kind:'gridRow';items:Page[];cols:number;groupKey:string}
type GroupColumn=Column|null|undefined
type BoardGroup={c:GroupColumn;key:string;subCol?:GroupColumn;subKey?:string}

const VIRTUAL_LIST_THRESHOLD=40
const VIRTUAL_BOARD_THRESHOLD=30
const VIRTUAL_GALLERY_THRESHOLD=36
const VIRTUAL_TIMELINE_THRESHOLD=35
const FORM_RELATION_CAP=120
const timelineScales={day:{days:21,minCol:42,label:['日','Day']},week:{days:28,minCol:36,label:['周','Week']},month:{days:0,minCol:33,label:['月','Month']},quarter:{days:90,minCol:18,label:['季','Quarter']}}
const scaleState=new Map<string,keyof typeof timelineScales>()
const layoutControllers=new Map<string, Array<{ destroy(): void }>>()
const layoutScrollMemory=new Map<string, number>()

function registerLayoutController(blockId: string, ctrl: { destroy(): void }){
  let list=layoutControllers.get(blockId)
  if(!list){list=[];layoutControllers.set(blockId,list)}
  list.push(ctrl)
}

export function destroyLayout(blockId?: string){
  if(blockId!==undefined){
    const list=layoutControllers.get(blockId)
    if(list){
      for(const ctrl of list)ctrl.destroy()
      layoutControllers.delete(blockId)
    }
    return
  }
  for(const list of layoutControllers.values()){
    for(const ctrl of list)ctrl.destroy()
  }
  layoutControllers.clear()
}

/**
 * Windowed vertical virtual recycler shared by List, Gallery, Board columns & Timeline.
 * Uses FenwickTree dynamic heights + MAX_VIRTUAL_HEIGHT compression + ResizeObserver
 * so 10k-100k records maintain constant bounded DOM with zero observer/listener leaks.
 */
class VirtualLayoutHost {
  scroller: HTMLElement
  body: HTMLElement
  virtualizer:AdaptiveVirtualizer
  mounted: Map<number, { el: HTMLElement; height: number }>
  count: number
  renderOne: (index: number) => HTMLElement
  gap: number
  measureDynamic: boolean
  fallbackHeight: number
  scrollKey: string
  scrollFrame = 0
  measureFrame = 0
  lastAnchor = 0
  destroyed = false
  pendingMeasure: Map<number, HTMLElement>
  elToIndex: WeakMap<Element, number>
  resizeObs: ResizeObserver | null
  viewportObs: ResizeObserver | null
  onScrollBound: () => void

  constructor(opts: {
    blockId: string
    scroller: HTMLElement
    body: HTMLElement
    heights: Int32Array
    renderOne: (index: number) => HTMLElement
    gap?: number
    measureDynamic?: boolean
    fallbackHeight?: number
    scrollKey?: string
    baseOverscan?: number
    maxOverscan?: number
    onViewportResize?: () => void
  }){
    this.scroller=opts.scroller
    this.body=opts.body
    this.virtualizer=new AdaptiveVirtualizer(opts.baseOverscan??4,opts.maxOverscan??12)
    this.mounted=new Map()
    this.pendingMeasure=new Map()
    this.elToIndex=new WeakMap()
    this.count=opts.heights.length
    this.renderOne=opts.renderOne
    this.gap=opts.gap||0
    this.measureDynamic=!!opts.measureDynamic
    this.fallbackHeight=opts.fallbackHeight||520
    this.scrollKey=opts.scrollKey||''
    this.virtualizer.resetHeights(opts.heights)

    this.resizeObs=this.measureDynamic&&typeof ResizeObserver==='function'
      ?new ResizeObserver(entries=>{
        if(this.destroyed)return
        for(const rec of entries){
          const idx=this.elToIndex.get(rec.target)
          if(idx!==undefined&&this.mounted.get(idx)?.el===rec.target&&rec.target instanceof HTMLElement){
            this.pendingMeasure.set(idx,rec.target)
          }
        }
        this.scheduleMeasure()
      })
      :null

    this.onScrollBound=()=>{
      if(this.destroyed)return
      if(this.scrollKey)layoutScrollMemory.set(this.scrollKey,this.scroller.scrollTop)
      if(!this.scrollFrame){
        this.scrollFrame=requestAnimationFrame(()=>{
          this.scrollFrame=0
          if(!this.destroyed&&this.scroller.isConnected)this.renderWindow()
        })
      }
    }
    this.scroller.addEventListener('scroll',this.onScrollBound,{passive:true})

    this.viewportObs=typeof ResizeObserver==='function'
      ?new ResizeObserver(()=>{
        if(this.destroyed||!this.scroller.isConnected)return
        opts.onViewportResize?.()
        this.renderWindow()
      })
      :null
    this.viewportObs?.observe(this.scroller)
    registerLayoutController(opts.blockId,this)

    if(this.scrollKey){
      const saved=layoutScrollMemory.get(this.scrollKey)
      if(saved&&saved>0){
        requestAnimationFrame(()=>{
          if(!this.destroyed&&this.scroller.isConnected){
            this.scroller.scrollTop=saved
            this.renderWindow()
          }
        })
      }
    }
    this.renderWindow()
  }

  reset(heights: Int32Array, renderOne?: (index: number) => HTMLElement){
    if(this.destroyed)return
    if(renderOne)this.renderOne=renderOne
    this.clearMounted()
    this.count=heights.length
    this.virtualizer.resetHeights(heights)
    this.renderWindow()
  }

  private clearMounted(){
    for(const entry of this.mounted.values()){
      this.resizeObs?.unobserve(entry.el)
      entry.el.remove()
    }
    this.mounted.clear()
    this.pendingMeasure.clear()
  }

  private scheduleMeasure(){
    if(this.destroyed||this.measureFrame||!this.pendingMeasure.size)return
    this.measureFrame=requestAnimationFrame(()=>{
      this.measureFrame=0
      this.flushMeasures()
    })
  }

  private flushMeasures(){
    if(this.destroyed||!this.scroller.isConnected||!this.pendingMeasure.size)return
    let changed=false,totalAdjust=0
    for(const [idx,el] of this.pendingMeasure){
      const cur=this.mounted.get(idx)
      if(!cur||cur.el!==el||!el.isConnected)continue
      // Measure layout, independent of hover and entrance transforms.
      const hVal=el.offsetHeight
      if(hVal<=0)continue
      const target=hVal+this.gap
      if(target!==cur.height){
        cur.height=target
        const {delta,scrollAdjust}=this.virtualizer.updateHeight(idx,target,this.lastAnchor)
        if(delta!==0){changed=true;totalAdjust+=scrollAdjust}
      }
    }
    this.pendingMeasure.clear()
    if(changed){
      if(totalAdjust!==0)this.scroller.scrollTop+=totalAdjust
      this.renderWindow()
    }
  }

  renderWindow(){
    if(this.destroyed)return
    const vh=this.scroller.clientHeight||this.fallbackHeight
    const scrollTop=this.scroller.scrollTop
    const win=this.virtualizer.computeWindow(scrollTop,vh,performance.now())
    this.lastAnchor=win.anchorIndex
    this.body.style.height=Math.max(0,win.mapping.virtualHeight)+'px'

    const wanted=new Set<number>(win.mountedIndices)
    for(const [idx,entry] of this.mounted){
      if(!wanted.has(idx)){
        this.resizeObs?.unobserve(entry.el)
        this.pendingMeasure.delete(idx)
        entry.el.remove()
        this.mounted.delete(idx)
      }
    }

    const frag=document.createDocumentFragment()
    for(const idx of win.mountedIndices){
      if(idx<0||idx>=this.count)continue
      let entry=this.mounted.get(idx)
      if(!entry){
        const el=this.renderOne(idx)
        el.classList.add('vlayout-item')
        const estH=this.virtualizer.tree.get(idx)
        entry={el,height:estH}
        this.mounted.set(idx,entry)
        this.elToIndex.set(el,idx)
        frag.append(el)
        if(this.measureDynamic){
          this.resizeObs?.observe(el)
          this.pendingMeasure.set(idx,el)
        }
      }
      const logicalY=this.virtualizer.tree.offsetOf(idx)
      const visualY=toVisualTop(logicalY,scrollTop,win.mapping)
      entry.el.style.transform='translate3d(0,'+Math.round(visualY)+'px,0)'
    }
    if(frag.childNodes.length)this.body.append(frag)
    if(this.measureDynamic&&this.pendingMeasure.size)this.scheduleMeasure()
  }

  destroy(){
    this.destroyed=true
    if(this.scrollFrame)cancelAnimationFrame(this.scrollFrame)
    if(this.measureFrame)cancelAnimationFrame(this.measureFrame)
    this.scroller.removeEventListener('scroll',this.onScrollBound)
    this.resizeObs?.disconnect()
    this.viewportObs?.disconnect()
    this.clearMounted()
  }
}

export function occupiedGroup(c:GroupColumn,key?:string){
  return !!(c?.type==='relation'&&key&&S.doc&&mirrorOccupied(S.doc,c,key))
}
export function canAddInGroup(ctx:DatabaseContext,c:GroupColumn,key?:string): boolean {
  if(!c||key===undefined)return true
  if(S.team?.columnLocked(ctx,c)||key&&S.doc&&!canEditMirror(S.doc,c,key)||occupiedGroup(c,key))return false
  return c.type!=='person'||!key||!S.team||!!S.team.info.people?.some(p=>p.id===key&&assignablePerson(p))
}
export function groupLocked(ctx:DatabaseContext,c:GroupColumn,key?:string): boolean {
  return !!c&&(readOnly.includes(c.type)||c.type==='title'||!canAddInGroup(ctx,c,key))
}
export function isRegroup(p:Page,c:GroupColumn,key:string|undefined): boolean {
  return !!S.doc&&!!c&&key!=null&&!groupBy(S.doc,[p],c).some(([k])=>k===key)
}
export function toastReadOnlyGroup(occupied=false){
  if(occupied)return toast(L('该分组只能关联一条记录，已有记录占用。','This group already has its one allowed record.'))
  toast(L('该分组为只读或已不可用，无法移动记录。','This group is read-only or unavailable.'))
}
export function toastSortOrder(ctx:DatabaseContext){
  if(ctx.orderLocked)return toast(L('数据库已锁定，无法调整行顺序。','The database is locked for reordering.'))
  toast(L('请先移除排序，再手动调整行顺序。','Remove sorts before manually reordering.'))
}
export function groupDropInfo(ctx:DatabaseContext,source:Page,c:GroupColumn,key:string|undefined,subCol?:GroupColumn,subKey?:string){
  const regroupPrimary=isRegroup(source,c,key)
  const regroupSub=isRegroup(source,subCol,subKey)
  const locked=(regroupPrimary&&groupLocked(ctx,c,key))||(regroupSub&&groupLocked(ctx,subCol,subKey))
  const fixedOrder=ctx.orderLocked||filteredView(ctx).sorts.length>0
  const occupied=locked&&(regroupPrimary&&occupiedGroup(c,key)||regroupSub&&occupiedGroup(subCol,subKey))
  return {key,subCol,subKey,regroupPrimary,regroupSub,regroup:regroupPrimary||regroupSub,locked,occupied,fixedOrder}
}
export function applyRegroup(ctx:DatabaseContext,source:Page,info:ReturnType<typeof groupDropInfo>){
  if(info.regroupPrimary&&info.key!==undefined)ctx.move(source,info.key)
  if(info.regroupSub&&info.subKey!==undefined&&info.subCol)ctx.move(source,info.subKey,info.subCol)
}

export function groupLabel(_ctx:DatabaseContext,c:GroupColumn,key:string){
  if(!c)return span('muted',L('未分组','Ungrouped'))
  if(!key)return span('muted',L('无','No ')+c.name)
  if(tagTypes.includes(c.type))return labelFor(c,key)
  if(c.type==='check')return span('row',icon(key==='true'?'checkSquare':'square',16),key==='true'?L('已勾选','Checked'):L('未勾选','Unchecked'))
  if(c.type==='person')return span('row',icon('person',15),span('truncate',S.team?.info?.people?.find((u:Person)=>u.id===key)?.name||globalThis.boundlessName?.(key)||String(key)))
  if(c.type==='relation')return span('truncate',title(S.doc?.pages[key]))
  if(['date','created','updated'].includes(c.type))return span('truncate',dateLabel(key,{dateFormat:'short'}))
  return span('truncate',String(key))
}
function showCardAdd(ctx:DatabaseContext){
  return !ctx.locked&&!ctx.orderLocked&&(ctx.v.showCardAdd??!ctx.v.presentation)
}

function groupHeader(ctx:DatabaseContext,c:GroupColumn,key:string,rows:Page[],extraAddProps?:Record<string,unknown>){
  const uid=ctx.v.id+':'+key,closed=S.collapsed.has(uid)
  const toggle=()=>{
    const opened=closed
    closed?S.collapsed.delete(uid):S.collapsed.add(uid)
    S.render('db:'+ctx.db.id)
    // Non-table layouts remount on refresh, including expanded virtual lists.
    const live:DatabaseContext|undefined=ctx.root?.isConnected?ctx:S.context?.(ctx.b.id)
    if(!live||live.p!==ctx.p||live.v.id!==ctx.v.id||live.expanded!==ctx.expanded)return
    const svg=live.root?.querySelector('.group-label[data-group-key="'+CSS.escape(uid)+'"] > svg:first-child')
    if(svg)animateUI(svg,[{rotate:opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
  }
  const lbl=btn(closed?'right':'down',[groupLabel(ctx,c,key),span('group-count',String(rows.length))],toggle,'btn group-label','',15)
  lbl.dataset.groupKey=uid
  lbl.setAttribute('aria-expanded',String(!closed))
  return div('group-heading',lbl,grow(),
    showCardAdd(ctx)&&canAddInGroup(ctx,c,key)?ib('plus',L('新建页面','New page'),()=>ctx.add({group:key,...(extraAddProps?{props:extraAddProps}:{})}),'tiny',17):null)
}
function focalPosition(p:Page,v:DatabaseContext['v']){
  const percent=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)?Math.min(100,Math.max(0,n)):50
  return [percent(p.cardFocusX??v.focusX),percent(p.cardFocusY??v.focusY??(v.preview==='cover'?p.position:undefined))]
}
function cropOptions(ctx:DatabaseContext,p:Page,node:HTMLElement,target:HTMLElement){
  const [x,y]=focalPosition(p,ctx.v)
  const area=node.querySelector<HTMLElement>('.card-preview')
  if(!area)return
  const initial=area.style.getPropertyValue('--card-focus')
  let saved=false
  const draw=()=>area.style.setProperty('--card-focus',horizontal.value+'% '+vertical.value+'%')
  const horizontal=input(x,L('横向焦点','Horizontal focus'),draw,{type:'range',min:0,max:100})
  const vertical=input(y,L('纵向焦点','Vertical focus'),draw,{type:'range',min:0,max:100})
  const save=(clear=false)=>{
    saved=true
    recordChange(ctx,p,false,()=>{
      if(clear){delete p.cardFocusX;delete p.cardFocusY}
      else{p.cardFocusX=Number(horizontal.value);p.cardFocusY=Number(vertical.value)}
    })
  }
  pop(target,[label(L('调整卡片焦点','Card focus')),
    div('card-focus-controls',L('水平','Horizontal'),horizontal,L('垂直','Vertical'),vertical),
    item('undo',L('跟随视图','Use view defaults'),()=>save(true)),item('check',L('保存焦点','Save focus'),()=>save())],
    {width:235,close:()=>{if(!saved)area.style.setProperty('--card-focus',initial)}})
}
function excerpt(p:Page){
  const lines:HTMLElement[]=[]
  for(const b of p.blocks){
    if(!b.html)continue
    lines.push(h('div',{class:'excerpt-'+b.type},b.type==='todo'?[icon(b.checked?'checkSquare':'square',13),' ']:'',plain(b.html)))
    if(lines.length===5)break
  }
  return div('card-excerpt',lines)
}
// Only content previews without an image depend on the edited paragraphs.
// The same record may be visible in more than one linked view or group.
export function refreshRecordExcerpts(p:Page){
  if(!p.db)return
  const selector='.database[data-db="'+CSS.escape(p.db)+'"] .record-card[data-row="'+CSS.escape(p.id)+'"] .card-excerpt'
  for(const previous of document.querySelectorAll<HTMLElement>(selector)){
    const next=excerpt(p)
    if(!previous.isEqualNode(next))previous.replaceWith(next)
  }
}
function preview(ctx:DatabaseContext,p:Page){
  const v=ctx.v,mode=v.preview??(v.layout==='gallery'?'content':'none')
  if(mode==='none')return null
  const area=div('card-preview'+(v.fit?' fit':''))
  const [x,y]=focalPosition(p,v)
  area.style.setProperty('--card-focus',x+'% '+y+'%')
  const ratio=v.cardRatio
  if(validCardRatio(ratio)&&ratio!=='auto'){
    area.style.height='auto'
    area.style.aspectRatio=ratio==='original'?'16 / 9':ratio.replace(':',' / ')
    if(ratio==='original'){
      // Uploaded media can arrive asynchronously, including cover thumbnails.
      const set=(el:EventTarget|null)=>{
        if(el instanceof HTMLImageElement&&el.naturalWidth&&el.naturalHeight)
          area.style.aspectRatio=el.naturalWidth+' / '+el.naturalHeight
        if(el instanceof HTMLVideoElement&&el.videoWidth&&el.videoHeight)
          area.style.aspectRatio=el.videoWidth+' / '+el.videoHeight
      }
      area.addEventListener('load',e=>set(e.target),true)
      area.addEventListener('loadedmetadata',e=>set(e.target),true)
      queueMicrotask(()=>set(area.querySelector('img,video')))
    }
  }
  if(mode==='cover'){append(area,S.coverView?.(p,true));return area}
  const files=p.props[mode]
  const file=mode==='content'?p.blocks.find(b=>b.type==='image'&&b.media)?.media:
    Array.isArray(files)?files.find((m:MediaRef)=>['image','video'].includes(mediaKind(m))):undefined
  if(file){
    const node=previewNode(file,mediaKind(file),{thumb:true})
    const candidate=node.tagName==='IMG'?node:$('img',node)
    if(candidate instanceof HTMLImageElement){candidate.loading='lazy';candidate.decoding='async'}
    area.append(node)
  }else if(mode==='content')area.append(excerpt(p))
  else if(p.cover)append(area,S.coverView?.(p,true))
  return area
}
function syncedCalendar(ctx:DatabaseContext){
  return ctx.p.id===ctx.db.page&&/^ics1[a-f0-9]{32}/.test(ctx.p.id)&&/^ical[in][a-f0-9]{64}$/.test(ctx.p.blocks[0]?.id||'')
}
function card(ctx:DatabaseContext,p:Page,kind='card',extraCls='',boardGroup?:BoardGroup){
  const list=kind==='list',banner=kind==='calendar'
  const edit=ctx.v.showEdit??!ctx.v.presentation
  const color=ctx.v.colors?.find(f=>S.doc&&matches(S.doc,p,column(ctx.db,f.col),f))
  const node:HTMLElement=h('div',{class:'record-'+kind+(extraCls?' '+extraCls:'')+(color?' tinted color-'+color.color:''),role:'button',tabindex:0,'data-row':p.id,'aria-label':title(p),
    onclick:(e:MouseEvent)=>{if(!(e.target instanceof Element&&e.target.closest('a,button,input,.row-tools'))){e.stopPropagation();if(list&&ctx.root.classList.contains('selecting-rows'))ctx.select(p);else ctx.open(p)}},
    onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'&&e.target===node){stop(e);ctx.open(p)}},
    oncontextmenu:(e:MouseEvent)=>{if(edit){stop(e);ctx.menu(p,e)}}})
  const props=div('card-fields')
  if(!banner)for(const c of ctx.cols){
    if(c.type==='title')continue
    if(!S.doc)continue
    const raw=cell(S.doc,p,c)
    if(empty(raw))continue
    const val=h('div',{class:'card-prop','data-tip':c.name,onclick:(e:MouseEvent)=>{if(edit){stop(e);editCell(ctx,p,c,val)}}},cellContent(ctx,p,c,{plain:true,hasVal:true,val:raw}))
    props.append(val)
  }
  const name=div('card-name',ctx.v.showPageIcon===false?null:pageIcon(p,banner?14:17),span(list||banner?'truncate':'card-heading',title(p)))
  if(banner&&syncedCalendar(ctx)){
    const clock=String(p.props.icalStart||'').match(/^\d{4}-\d\d-\d\d (\d\d:\d\d):\d\d$/)
    if(clock)name.prepend(span('calendar-import-clock',clock[1]))
  }
  const tools=div('card-actions',ib('more',L('更多','More'),(_e:MouseEvent,t:HTMLButtonElement)=>ctx.menu(p,t),'tiny',16))
  if(banner)node.append(name)
  else if(list)append(node,name,grow(),props,tools)
  else append(node,preview(ctx,p),div('card-content',name,props),tools)
  if(!edit)tools.remove()
  if(edit&&!ctx.locked&&!p.locked){
    if(!list&&!banner&&!ctx.v.fit&&node.querySelector('.card-preview')&&(p.cover||p.blocks.some(b=>b.type==='image')||ctx.v.preview))
      tools.prepend(ib('image',L('调整卡片焦点','Adjust card focus'),(_e:MouseEvent,t:HTMLButtonElement)=>cropOptions(ctx,p,node,t),'tiny',16))
    ctx.drag(p,node)
    if(ctx.v.layout==='gallery')holdCardMenu(node,t=>ctx.menu(p,t))
    if(ctx.v.layout==='board'){
      const grip=ib('grip',L('拖动卡片','Drag card'),null,'tiny card-grip',16)
      tools.prepend(grip)
      touchMove(grip,node,'card',()=>S.drag={type:'dbrow',db:ctx.db.id,row:p.id},()=>S.drag=null,'.card-section',t=>ctx.menu(p,t))
      node.addEventListener('dragover',e=>{
        if(S.drag?.type!=='dbrow'||S.drag.db!==ctx.db.id)return
        const source=S.drag.row&&S.doc?.pages[S.drag.row]
        if(!source||source.locked)return
        const sec=node.closest('.card-section')
        if(boardGroup){
          const info=groupDropInfo(ctx,source,boardGroup.c,boardGroup.key,boardGroup.subCol,boardGroup.subKey)
          if(info.locked){
            stop(e)
            markEdge(node)
            sec?.classList.remove('drop-over')
            return
          }
          if(info.fixedOrder){
            stop(e)
            markEdge(node)
            sec?.classList.toggle('drop-over',info.regroup)
            return
          }
        }
        if(S.drag.row===p.id){
          stop(e)
          markEdge(node)
          sec?.classList.remove('drop-over')
          return
        }
        stop(e)
        sec?.classList.remove('drop-over')
        const r=pos(node)
        markEdge(node,e.clientY<r.top+r.height/2?'before':'after')
      })
      node.addEventListener('dragleave',e=>{if(!(e.relatedTarget instanceof Node&&node.contains(e.relatedTarget)))markEdge(node)})
    }
    const file=ctx.db.columns.find(c=>c.type==='file'&&c.id===ctx.v.preview)||ctx.db.columns.find(c=>c.type==='file')
    if(file)fileDrop(node,ctx,p,file)
  }
  return node
}
function groupDropTarget(ctx:DatabaseContext,el:HTMLElement,opts:BoardGroup&{itemSelector?:string}){
  if(ctx.locked)return
  const {db}=ctx
  const {c,key,subCol,subKey,itemSelector}=opts
  el.addEventListener('dragover',e=>{
    if(S.drag?.type!=='dbrow'||S.drag.db!==db.id)return
    const source=S.drag.row&&S.doc?.pages[S.drag.row]
    if(!source||source.locked)return
    stop(e)
    const info=groupDropInfo(ctx,source,c,key,subCol,subKey)
    if(info.locked){el.classList.remove('drop-over');return}
    const hit=itemSelector&&e.target instanceof Element?e.target.closest(itemSelector):null
    const target=hit instanceof HTMLElement?hit:null
    const canReorder=!info.fixedOrder&&!!target&&target.dataset.row!==source.id
    el.classList.toggle('drop-over',info.regroup||canReorder)
  })
  el.addEventListener('dragleave',e=>{if(!(e.relatedTarget instanceof Node&&el.contains(e.relatedTarget)))el.classList.remove('drop-over')})
  el.addEventListener('drop',e=>{
    if(S.drag?.type!=='dbrow'||S.drag.db!==db.id)return
    stop(e)
    el.classList.remove('drop-over')
    const hit=itemSelector&&e.target instanceof Element?e.target.closest(itemSelector):null
    const target=hit instanceof HTMLElement?hit:null
    const after=target?target.classList.contains('drop-after')||(!target.classList.contains('drop-before')&&e.clientY>=pos(target).top+pos(target).height/2):false
    if(target)markEdge(target)
    const source=S.drag.row&&S.doc?.pages[S.drag.row]
    S.drag=null
    if(!source||source.locked)return
    const info=groupDropInfo(ctx,source,c,key,subCol,subKey)
    if(info.locked){toastReadOnlyGroup(info.occupied);return}
    if(target&&target.dataset.row===source.id&&!info.regroup)return
    if(info.fixedOrder&&!info.regroup){
      if(itemSelector)toastSortOrder(ctx)
      return
    }
    const reorder=!info.fixedOrder&&!!target&&target.dataset.row!==source.id
    if(!info.regroup&&!reorder)return
    recordChange(ctx,source,reorder,()=>{
      applyRegroup(ctx,source,info)
      if(reorder&&target){
        moveTo(db.order,source.id,target.dataset.row,after)
        invalidateDB(db)
      }
    })
  })
}

function estimateCardHeight(ctx:DatabaseContext,isGallery:boolean){
  const v=ctx.v
  const mode=v.preview??(isGallery?'content':'none')
  const previewH=mode==='none'?0:(v.cardSize==='small'?106:v.cardSize==='large'?196:144)
  const visibleProps=Math.min(5,Math.max(0,ctx.cols.length-1))
  return previewH+52+visibleProps*22
}

function renderListItemNode(ctx:DatabaseContext,entry:Page|NestedRow,nested:boolean|undefined,keyFor:(p:Page)=>string,groupKey:string,drawnIdx:number){
  const p='p' in entry?entry.p:entry
  const node=card(ctx,p,'list')
  node.dataset.drawnIdx=String(drawnIdx)
  node.classList.toggle('selected-row',!!S.rows.get(ctx.b.id)?.has(p.id))
  if(nested&&'p' in entry){
    const {count,closed,depth}=entry
    const arrow=count?ib(closed?'right':'down',L('展开或收起子项目','Toggle sub-items'),()=>{
      if(closed)S.collapsed.delete(keyFor(p));else S.collapsed.add(keyFor(p))
      S.render('db:'+ctx.db.id)
    },'tiny',15):span('')
    arrow.style.flex='0 0 18px';arrow.style.marginLeft=Math.min(depth*18,120)+'px'
    node.prepend(arrow)
  }
  if(!ctx.locked&&(ctx.v.showEdit??!ctx.v.presentation))node.prepend(ctx.rowTools(p,node,groupKey))
  return node
}

function emptyCardSection(ctx:DatabaseContext){
  return div('card-section',
    filteredView(ctx).filters.length||S.query[ctx.b.id]
      ?div('db-empty-hint',L('没有符合当前筛选或搜索条件的记录','No pages match the current filters or search')):null,
    showCardAdd(ctx)?btn('plus',L('新建页面','New page'),()=>ctx.add(),'card-add'):null)
}

function renderListView(ctx:DatabaseContext){
  const {db,v,rows}=ctx
  const doc=S.doc
  if(!doc)return div('empty-state')
  const c:GroupColumn=column(db,v.group)
  const groups:Groups=groupBy(doc,rows,c,!(v.hideEmpty??true))
  ctx.drawn=[]
  ctx.drawnIndex=new Map()
  if(!groups.length)return div('cards-view list',emptyCardSection(ctx))
  const nested=db.subitems&&(!v.subitems||v.subitems==='nested')
  const keyFor=(p:Page)=>'item:'+v.id+':'+p.id
  const flat:ListRow[]=[]
  for(const [key,items] of groups){
    const closed=!!c&&S.collapsed.has(v.id+':'+key)
    if(c)flat.push({kind:'group',key,items,closed})
    if(!closed){
      const visible=nested?recordTree(items,(p:Page)=>S.collapsed.has(keyFor(p))):items
      for(const entry of visible){
        const p='p' in entry?entry.p:entry
        const drawnIdx=ctx.drawn.length
        ctx.drawn.push(p)
        if(!ctx.drawnIndex.has(p.id))ctx.drawnIndex.set(p.id,drawnIdx)
        flat.push({kind:'row',entry,groupKey:key,drawnIdx})
      }
      if(showCardAdd(ctx)&&canAddInGroup(ctx,c,key))flat.push({kind:'add',groupKey:key})
    }
  }
  const fullPage=!!(ctx.p.database||ctx.expanded)
  if(flat.length<=VIRTUAL_LIST_THRESHOLD&&!fullPage){
    let drawnIdx=0
    const root=div('cards-view list size-'+(v.cardSize||'medium'))
    for(const [key,items] of groups){
      const closed=!!c&&S.collapsed.has(v.id+':'+key)
      const section=div('card-section'+(closed?' folded':''))
      if(c)section.append(groupHeader(ctx,c,key,items))
      if(!closed){
        const contents=div('cards')
        const visible=nested?recordTree(items,(p:Page)=>S.collapsed.has(keyFor(p))):items
        for(const entry of visible)contents.append(renderListItemNode(ctx,entry,nested,keyFor,key,drawnIdx++))
        if(showCardAdd(ctx)&&canAddInGroup(ctx,c,key))contents.append(btn('plus',L('新建页面','New page'),()=>ctx.add({group:c?key:undefined}),'card-add'))
        section.append(contents)
        if(c)groupDropTarget(ctx,section,{c,key,itemSelector:'.record-list'})
      }
      root.append(section)
    }
    return root
  }

  // True windowed virtual recycling for large / full-page List views (constant bounded DOM!)
  const scroller=div('vlayout-scroll list-vscroll'+(fullPage?' full-vscroll':' inline-vscroll'))
  const body=div('vlayout-body cards-view list size-'+(v.cardSize||'medium'))
  scroller.append(body)
  const heights=new Int32Array(flat.length)
  for(let i=0;i<flat.length;i++){
    const it=flat[i]
    heights[i]=it.kind==='group'?44:it.kind==='add'?36:38
  }
  new VirtualLayoutHost({
    blockId:ctx.b.id,
    scroller,
    body,
    heights,
    measureDynamic:true,
    fallbackHeight:fullPage?Math.max(480,(window.innerHeight||900)-180):560,
    scrollKey:'list:'+ctx.b.id+':'+v.id,
    renderOne:idx=>{
      const it=flat[idx]
      if(it.kind==='group'){
        const hdr=groupHeader(ctx,c,it.key,it.items)
        if(c)groupDropTarget(ctx,hdr,{c,key:it.key})
        return hdr
      }
      if(it.kind==='add'){
        return btn('plus',L('新建页面','New page'),()=>ctx.add({group:c?it.groupKey:undefined}),'card-add')
      }
      return renderListItemNode(ctx,it.entry,nested,keyFor,it.groupKey,it.drawnIdx)
    }
  })
  return scroller
}

// Small presentation galleries often serve as a row of links. Let the cards
// shrink a little to keep the row together, then distribute short rows evenly.
// Observe the gallery rather than the viewport so this works in resized lanes.
function balanceCards(blockId:string,root:HTMLElement,showcase:boolean){
  if(typeof ResizeObserver!=='function')return
  const grids=Array.from(root.querySelectorAll<HTMLElement>('.card-section>.cards')).filter(g=>g.childElementCount>1)
  if(!grids.length)return
  let width=-1,frame=0
  const observer=new ResizeObserver(([entry])=>{
    const next=entry.contentRect.width
    if(next===width||!next)return
    width=next
    cancelAnimationFrame(frame)
    frame=requestAnimationFrame(()=>{
      if(!root.isConnected)return
      const gap=parseFloat(getComputedStyle(grids[0]).columnGap)||12
      const regular=Math.floor((width+gap)/(180+gap))
      const capacity=Math.max(1,Math.floor((width+gap)/((showcase?128:132)+gap)))
      for(const grid of grids){
        const count=grid.childElementCount
        const columns=Math.ceil(count/Math.ceil(count/capacity))
        grid.style.gridTemplateColumns=count<=regular?'':'repeat('+columns+',minmax(0,1fr))'
      }
    })
  })
  observer.observe(root)
  registerLayoutController(blockId,{destroy:()=>{observer.disconnect();cancelAnimationFrame(frame)}})
}

function renderGalleryView(ctx:DatabaseContext){
  const {db,v,rows}=ctx
  const doc=S.doc
  if(!doc)return div('empty-state')
  const c:GroupColumn=column(db,v.group)
  const groups:Groups=groupBy(doc,rows,c,!(v.hideEmpty??true))
  if(!groups.length)return div('cards-view gallery',emptyCardSection(ctx))
  const totalCount=groups.reduce((s,[,items])=>s+items.length,0)
  const fullPage=!!(ctx.p.database||ctx.expanded)
  if(totalCount<=VIRTUAL_GALLERY_THRESHOLD&&!fullPage){
    const root=div('cards-view gallery size-'+(v.cardSize||'medium'))
    for(const [key,items] of groups){
      const closed=!!c&&S.collapsed.has(v.id+':'+key)
      const section=div('card-section'+(closed?' folded':''))
      if(c)section.append(groupHeader(ctx,c,key,items))
      if(!closed){
        const contents=div('cards')
        for(const p of items)contents.append(card(ctx,p,'card'))
        if(showCardAdd(ctx)&&canAddInGroup(ctx,c,key))contents.append(btn('plus',L('新建页面','New page'),()=>ctx.add({group:c?key:undefined}),'card-add'))
        section.append(contents)
        if(c)groupDropTarget(ctx,section,{c,key,itemSelector:'.record-card'})
      }
      root.append(section)
    }
    if(v.presentation&&v.cardSize==='small'&&!showCardAdd(ctx))balanceCards(ctx.b.id,root,!!ctx.p.showcase)
    return root
  }

  // Row-chunked windowed virtual grid for Gallery view
  const minCardW=v.cardSize==='small'?180:v.cardSize==='large'?315:236
  const gap=12
  const estRowH=estimateCardHeight(ctx,true)+gap
  const scroller=div('vlayout-scroll gallery-vscroll'+(fullPage?' full-vscroll':' inline-vscroll'))
  const body=div('vlayout-body cards-view gallery size-'+(v.cardSize||'medium'))
  scroller.append(body)

  const initialWidth=ctx.root?.clientWidth||Math.min(1160,(window.innerWidth||1200)-280)
  let colsPerRow=computeGridMetrics(initialWidth,minCardW,Math.max(1,totalCount),gap).colsPerRow
  let flat:GalleryRow[]=[]
  const buildChunks=(cols: number)=>{
    const out:GalleryRow[]=[]
    for(const [key,items] of groups){
      const closed=!!c&&S.collapsed.has(v.id+':'+key)
      if(c)out.push({kind:'group',key,items,closed})
      if(!closed){
        for(let i=0;i<items.length;i+=cols){
          out.push({kind:'gridRow',items:items.slice(i,i+cols),cols,groupKey:key})
        }
        if(showCardAdd(ctx)&&canAddInGroup(ctx,c,key))out.push({kind:'add',groupKey:key})
      }
    }
    return out
  }
  const buildHeights=(list:GalleryRow[])=>{
    const hArr=new Int32Array(list.length)
    for(let i=0;i<list.length;i++){
      const it=list[i]
      hArr[i]=it.kind==='group'?46:it.kind==='add'?46:estRowH
    }
    return hArr
  }
  flat=buildChunks(colsPerRow)
  const renderChunk=(idx: number)=>{
    const it=flat[idx]
    if(it.kind==='group'){
      const hdr=groupHeader(ctx,c,it.key,it.items)
      if(c)groupDropTarget(ctx,hdr,{c,key:it.key})
      return hdr
    }
    if(it.kind==='add'){
      return btn('plus',L('新建页面','New page'),()=>ctx.add({group:c?it.groupKey:undefined}),'card-add')
    }
    const rowEl=div('vgallery-row')
    rowEl.style.gridTemplateColumns='repeat('+it.cols+',minmax(0,1fr))'
    for(let j=0;j<it.items.length;j++)rowEl.append(card(ctx,it.items[j],'card'))
    if(c)groupDropTarget(ctx,rowEl,{c,key:it.groupKey,itemSelector:'.record-card'})
    return rowEl
  }
  const host=new VirtualLayoutHost({
    blockId:ctx.b.id,
    scroller,
    body,
    heights:buildHeights(flat),
    gap,
    measureDynamic:true,
    fallbackHeight:fullPage?Math.max(480,(window.innerHeight||900)-180):560,
    scrollKey:'gallery:'+ctx.b.id+':'+v.id,
    baseOverscan:2,
    maxOverscan:5,
    renderOne:renderChunk,
    onViewportResize:()=>{
      const w=scroller.clientWidth
      if(!w)return
      const nextCols=computeGridMetrics(w,minCardW,Math.max(1,totalCount),gap).colsPerRow
      if(nextCols!==colsPerRow){
        colsPerRow=nextCols
        flat=buildChunks(colsPerRow)
        host.reset(buildHeights(flat),renderChunk)
      }
    }
  })
  return scroller
}

function renderBoardColumn(ctx:DatabaseContext,c:GroupColumn,key:string,items:Page[],subCol?:GroupColumn,subKey?:string){
  const {v}=ctx
  const closed=!!c&&S.collapsed.has(v.id+':'+key)
  const section=div('card-section'+(closed?' folded':''))
  const extraProps=S.doc&&subCol&&subKey!==undefined&&!readOnly.includes(subCol.type)&&subCol.type!=='title'
    ?{[subCol.id]:groupValue(S.doc,subCol,subKey)}
    :undefined
  if(c&&!subCol)section.append(groupHeader(ctx,c,key,items))
  if(!closed){
    const boardGroup={c,key,subCol,subKey}
    const contents=div('cards board-cards-scroll')
    if(items.length<=VIRTUAL_BOARD_THRESHOLD){
      for(let i=0;i<items.length;i++)contents.append(card(ctx,items[i],'card','',boardGroup))
    }else{
      // True per-column windowed virtual recycling (constant ~12-18 cards per column even at 100k rows!)
      const gap=7
      const estH=estimateCardHeight(ctx,false)+gap
      const body=div('vlayout-body board-vbody')
      contents.classList.add('board-vscroll')
      contents.append(body)
      const heights=new Int32Array(items.length)
      heights.fill(estH)
      new VirtualLayoutHost({
        blockId:ctx.b.id,
        scroller:contents,
        body,
        heights,
        gap,
        measureDynamic:true,
        fallbackHeight:Math.max(360,(window.innerHeight||900)-260),
        scrollKey:'board:'+ctx.b.id+':'+v.id+':'+key+':'+(subKey||''),
        renderOne:idx=>card(ctx,items[idx],'card','',boardGroup),
      })
    }
    section.append(contents)
    if(showCardAdd(ctx)&&canAddInGroup(ctx,c,key)&&canAddInGroup(ctx,subCol,subKey)){
      section.append(btn('plus',L('新建页面','New page'),()=>ctx.add({group:c?key:undefined,...(extraProps?{props:extraProps}:{})}),'card-add'))
    }
    groupDropTarget(ctx,section,{c,key,subCol,subKey,itemSelector:'.record-card'})
  }
  return section
}

function renderBoardView(ctx:DatabaseContext){
  const {db,v,rows}=ctx
  const doc=S.doc
  if(!doc)return div('empty-state')
  const c:GroupColumn=column(db,v.group)
  const subCol:GroupColumn=v.subGroup&&v.subGroup!==v.group?column(db,v.subGroup):null
  const groups:Groups=groupBy(doc,rows,c,!(v.hideEmpty??false))

  if(subCol&&rows.length){
    // Board with horizontal collapsible swimlanes (Sub-group!)
    const subGroups:Groups=groupBy(doc,rows,subCol,false)
    const wrap=div('board-swimlanes size-'+(v.cardSize||'medium'))
    // Shared sticky column header bar
    const colHead=div('cards-view board board-lane-headers')
    for(const [key,items] of groups){
      const closed=!!c&&S.collapsed.has(v.id+':'+key)
      const colBox=div('card-section board-head-col'+(closed?' folded':''),groupHeader(ctx,c,key,items))
      colHead.append(colBox)
    }
    wrap.append(colHead)
    for(const [subKey,subRows] of subGroups){
      const laneUid='sub:'+v.id+':'+subKey
      const laneClosed=S.collapsed.has(laneUid)
      const laneToggle=btn(laneClosed?'right':'down',[groupLabel(ctx,subCol,subKey),span('group-count',String(subRows.length))],()=>{
        laneClosed?S.collapsed.delete(laneUid):S.collapsed.add(laneUid)
        S.render('db:'+db.id)
      },'btn group-label lane-label','',14)
      laneToggle.dataset.groupKey=laneUid
      laneToggle.setAttribute('aria-expanded',String(!laneClosed))
      const lane=div('board-lane'+(laneClosed?' folded':''),div('board-lane-head',laneToggle))
      if(!laneClosed){
        const byPrimary=new Map<string,Page[]>(groupBy(doc,subRows,c,true))
        const colsRow=div('cards-view board size-'+(v.cardSize||'medium'))
        for(const [key] of groups){
          colsRow.append(renderBoardColumn(ctx,c,key,byPrimary.get(key)||[],subCol,subKey))
        }
        lane.append(colsRow)
      }
      wrap.append(lane)
    }
    return wrap
  }

  const root=div('cards-view board size-'+(v.cardSize||'medium'))
  if(!groups.length)root.append(emptyCardSection(ctx))
  for(const [key,items] of groups){
    root.append(renderBoardColumn(ctx,c,key,items))
  }
  if(c&&tagTypes.includes(c.type)&&c.options&&!ctx.configLocked){
    const add=btn('plus',L('新建分组','New group'),()=>{
      const newGroup=input('',L('分组名称','Group name'),null,{onkeydown:(e:KeyboardEvent)=>{
        if(e.key==='Enter'&&newGroup.value.trim()){
          const name=newGroup.value.trim()
          if(!c.options||c.options.some(o=>o.name===name))return toast(L('名称已存在','Name already exists'))
          viewChange(ctx,()=>{
            if(!c.options)return
            c.options.push({name,color:colors[(c.options.length+4)%colors.length]})
            v.hideEmpty=false
          })
        }
        if(e.key==='Escape'){stop(e);newGroup.blur()}
      }})
      newGroup.onblur=()=>newGroup.replaceWith(add)
      add.replaceWith(newGroup);newGroup.focus()
    },'btn subtle new-group')
    root.append(add)
  }
  return root
}

function cards(ctx:DatabaseContext){
  if(ctx.v.layout==='list')return renderListView(ctx)
  if(ctx.v.layout==='gallery')return renderGalleryView(ctx)
  return renderBoardView(ctx)
}

function calendar(ctx:DatabaseContext,timeline=false){
  const {db,v,rows}=ctx
  const doc=S.doc
  if(!doc)return div('empty-state')
  const c=viewDateColumn(db,v)
  if(!c)return div('empty-state',icon('calendar',26),L('请先添加日期属性','Add a Date property first'))
  const date=S.month[v.id]||new Date()
  const scaleKey=scaleState.get(v.id)||'month'
  const move=(n:number)=>{
    const rolling=timeline&&(scaleKey==='day'||scaleKey==='week')
    S.month[v.id]=!n?new Date():rolling
      ?new Date(date.getFullYear(),date.getMonth(),date.getDate()+n*(scaleKey==='day'?1:7),12)
      :new Date(date.getFullYear(),date.getMonth()+n*(timeline&&scaleKey==='quarter'?3:1),1,12)
    S.render('db:'+db.id)
  }
  const missing:Page[]=[]
  for(let i=0;i<rows.length;i++){
    const raw=cell(doc,rows[i],c)
    if(!readSpan(raw))missing.push(rows[i])
  }
  const root=div('calendar-layout'+(timeline?' timeline-view scale-'+scaleKey:''))
  const scalePicker=timeline?div('timeline-scales',(['day','week','month','quarter'] as const).map(k=>{
    const meta=timelineScales[k]
    return btn(null,L(...meta.label),()=>{
      scaleState.set(v.id,k);S.render('db:'+db.id)
    },'btn small'+(scaleKey===k?' active':''))
  })):null
  const controls=div('calendar-controls',span('month-title',monthText(date)),scalePicker,grow(),
    !timeline&&syncedCalendar(ctx)&&
      (!S.team||!S.team.public&&S.team.info.owners[ctx.p.id])?
      btn('calendar',L('更新日历','Update calendar'),()=>openCalendarImport(undefined,ctx.p),'btn small subtle'):null,
    missing.length?btn('calendar',L('无日期 ','No date ')+missing.length,(_e:MouseEvent,t:HTMLButtonElement)=>pop(t,[label(c.name),missing.slice(0,100).map(p=>item(pageIcon(p),title(p),()=>ctx.open(p)))],{align:'right'}),'btn small subtle'):null,
    ib('left',L('上一周期','Previous'),()=>move(-1),'tiny',15),btn(null,L('今天','Today'),()=>move(0),'btn small'),ib('right',L('下一周期','Next'),()=>move(1),'tiny',15))
  root.append(controls)
  const weekStart=v.sunday!=null?(v.sunday?0:1):(pref.weekStart===0?0:1)

  if(timeline){
    const cfg=timelineScales[scaleKey]||timelineScales.month
    const start=scaleKey==='day'?date.getDate()-10:scaleKey==='week'?date.getDate()-(date.getDay()-weekStart+7)%7-7:1
    const firstDate=new Date(date.getFullYear(),date.getMonth(),start,12)
    const days=scaleKey==='quarter'?Math.round((+new Date(date.getFullYear(),date.getMonth()+3,1,12)-+firstDate)/86400000):
      cfg.days||new Date(date.getFullYear(),date.getMonth()+1,0).getDate()
    const dayKeys=Array.from({length:days},(_,idx)=>plusDays(idx,firstDate))
    const first=dayKeys[0],lastDayKey=dayKeys[days-1],todayStr=dayKey()
    const todayIdx=dayKeys.indexOf(todayStr)
    const fullPage=!!(ctx.p.database||ctx.expanded)

    const visibleRows:Page[]=[]
    for(let i=0;i<rows.length;i++){
      const p=rows[i]
      const range=readSpan(cell(doc,p,c))
      if(!range||range.start.slice(0,10)<=lastDayKey&&range.end.slice(0,10)>=first)visibleRows.push(p)
    }

    const renderTimelineRow=timelineRows(ctx,doc,c,root,dayKeys,todayIdx)
    const addByDay=()=>!ctx.locked&&!ctx.orderLocked&&!S.team?.columnLocked(ctx,c)
    const axis=div('time-row time-top',div('time-name',column(db,'title')?.name))
    for(let i=0;i<days;i++){
      const key=dayKeys[i]
      const dayNum=key.slice(8)
      const labelText=dayNum==='01'||i===0?key.slice(5):String(Number(dayNum))
      axis.append(btn(null,labelText,()=>addByDay()&&ctx.add({day:key}),'time-day'+(key===todayStr?' current-day':''),key))
    }

    if(visibleRows.length<=VIRTUAL_TIMELINE_THRESHOLD&&!fullPage){
      const grid=div('timeline-grid')
      grid.style.setProperty('--days',String(days))
      grid.style.setProperty('--day-col',cfg.minCol+'px')
      grid.append(axis)
      for(let i=0;i<visibleRows.length;i++)grid.append(renderTimelineRow(visibleRows[i]))
      root.append(grid)
    }else{
      const scroller=div('vlayout-scroll timeline-vscroll'+(fullPage?' full-vscroll':' inline-vscroll'))
      const grid=div('timeline-grid timeline-vgrid')
      grid.style.setProperty('--days',String(days))
      grid.style.setProperty('--day-col',cfg.minCol+'px')
      const body=div('vlayout-body timeline-vbody')
      grid.append(axis,body)
      scroller.append(grid)
      const heights=new Int32Array(visibleRows.length)
      heights.fill(39) // 38px track plus the row's top border
      new VirtualLayoutHost({
        blockId:ctx.b.id,
        scroller,
        body,
        heights,
        measureDynamic:false,
        fallbackHeight:fullPage?Math.max(460,(window.innerHeight||900)-220):520,
        scrollKey:'timeline:'+ctx.b.id+':'+v.id+':'+first,
        renderOne:idx=>renderTimelineRow(visibleRows[idx]),
      })
      root.append(scroller)
    }
    if(!ctx.locked&&!ctx.orderLocked)root.append(btn('plus',L('新建页面','New page'),()=>ctx.add({day:first}),'btn subtle'))
    return root
  }

  // O(R) single-pass month-window bucketing for Calendar view (replaces O(42 * R) scan!)
  root.append(monthView(ctx,c,date,weekStart,card))
  return root
}

const chartTypes:[string,string,string][]=[['column','柱状图','Vertical bar'],['bar','条形图','Horizontal bar'],['line','折线图','Line'],['donut','环形图','Donut']]
const chartAggs:[string,string,string][]=[['sum','求和','Sum'],['avg','平均值','Average'],['median','中位数','Median'],['min','最小值','Min'],['max','最大值','Max']]
const chartSorts:[string,string,string][]=[['default','默认顺序','Default order'],['value_desc','按数值降序','Value descending'],['value_asc','按数值升序','Value ascending'],['label_asc','按分组名称','Label A–Z']]
function chartTypeLabel(kind?:string){
  const found=chartTypes.find(([id])=>id===(kind||'bar'))
  return found?L(found[1],found[2]):L('条形图','Horizontal bar')
}
function chartAggLabel(agg?:string){
  const found=chartAggs.find(([id])=>id===(agg||'sum'))
  return found?L(found[1],found[2]):L('求和','Sum')
}
function chartControl(ic:string,text:string,tooltip:string,role:string,fn:(e:MouseEvent,t:HTMLButtonElement)=>void){
  const b=btn(ic,text,fn,'btn small border chart-ctl',tooltip,14)
  b.append(icon('down',13))
  b.dataset.chartControl=role
  b.setAttribute('aria-haspopup','menu')
  return b
}
function openChartTypeMenu(ctx:DatabaseContext,target:Anchor){
  const cur=ctx.v.chart||'bar',edit=viewEditor(ctx)
  const curSort=ctx.v.chartSort||'default'
  pop(target,[label(L('图表类型','Chart type')),
    ...chartTypes.map(([id,zh,en])=>item('chart',L(zh,en),()=>edit(({v})=>{v.chart=id}),cur===id?icon('check',15):null)),
    line(),
    label(L('排序方式','Sort bars')),
    ...chartSorts.map(([id,zh,en])=>item('sort',L(zh,en),()=>edit(({v})=>{if(id==='default')delete v.chartSort;else v.chartSort=id}),curSort===id?icon('check',15):null))
  ],{width:210,align:'right'})
}
function openChartMeasureMenu(ctx:DatabaseContext,target:Anchor){
  const {db,v}=ctx,edit=viewEditor(ctx)
  const numeric=db.columns.filter(c=>['number','formula','rollup'].includes(c.type))
  const curAgg=v.chartAgg||'sum'
  pop(target,[label(L('统计值','Measure')),
    item('hash',L('记录数','Count'),()=>edit(({v})=>{v.chartValue='';delete v.chartAgg}),!v.chartValue?icon('check',15):null),
    ...numeric.map(c=>item('hash',chartAggLabel(curAgg)+' · '+c.name,()=>edit(({v})=>{v.chartValue=c.id;if(!v.chartAgg)v.chartAgg='sum'}),v.chartValue===c.id?icon('check',15):null)),
    ...(v.chartValue?[
      line(),
      label(L('聚合方式','Aggregation')),
      ...chartAggs.map(([id,zh,en])=>item('sigma',L(zh,en),()=>edit(({v})=>{v.chartAgg=id}),curAgg===id?icon('check',15):null))
    ]:[]),
    line(),
    item('plus',L('新建数值列','New number property'),()=>addChartMeasure(edit))
  ],{width:242,align:'right'})
}
function openChartTable(ctx:DatabaseContext){
  const existing=ctx.b.views.find(x=>x.layout==='table')
  if(existing){
    pref.views[ctx.b.id]=existing.id;preferences();S.cell=null;S.rows.delete(ctx.b.id)
    S.render('db:'+ctx.db.id)
    return
  }
  if(ctx.configLocked)return
  viewChange(ctx,()=>{
    const next=newView('table',L('数据表','Table'))
    ctx.b.views.push(next)
    pref.views[ctx.b.id]=next.id;preferences()
  })
}
function seedChartSample(ctx:DatabaseContext){
  const {db,v}=ctx
  if(ctx.locked||ctx.orderLocked||db.order.length||!ctx.root.isConnected||S.context?.(ctx.b.id)!==ctx)return
  const created:string[]=[]
  const insert=()=>{
    if(!S.doc)return
    const prop=column(db,v.group)
    const data=column(db,v.chartValue)
    let keys:(string|number|boolean)[]=[L('分类 A','Category A'),L('分类 B','Category B'),L('分类 C','Category C')]
    if(prop?.options&&tagTypes.includes(prop.type)&&!S.team?.columnLocked(ctx,prop)){
      const options=prop.options
      if(!options.length&&!ctx.configLocked){
        options.push({name:String(keys[0]),color:'blue'},{name:String(keys[1]),color:'green'},{name:String(keys[2]),color:'orange'})
      }
      if(options.length)keys=[0,1,2].map(i=>options[i%options.length].name)
    }else if(prop?.type==='check'){
      keys=[true,false,true]
    }else if(prop?.type==='date'){
      keys=[plusDays(0),plusDays(1),plusDays(2)]
    }else if(prop?.type==='number'){
      keys=[1,2,3]
    }
    const nums=[120,185,95]
    for(let i=0;i<3;i++){
      const props:Record<string,unknown>={}
      // Leave real people, files and related records unassigned. Sample
      // labels are only meaningful on scalar or enumerated group fields.
      if(prop&&!S.team?.columnLocked(ctx,prop)&&(['text','check','date','number'].includes(prop.type)||
        tagTypes.includes(prop.type)&&prop.options?.length)){
        props[prop.id]=prop.type==='multi'?[keys[i]]:keys[i]
      }
      if(data?.type==='number'&&data.id!==prop?.id&&!S.team?.columnLocked(ctx,data))props[data.id]=nums[i]
      const name=prop?.type==='title'?String(keys[i]):L('示例 ','Sample ')+(i+1)
      created.push(row(S.doc,db,name,props,{},S.team?.info).id)
    }
  }
  if(ctx.configLocked)recordChange(ctx,null,true,insert)
  else viewChange(ctx,insert)
  if(created.length===3)afterPageSave(created[0],p=>p.db===db.id&&!p.trash,()=>{
    if(created.every(id=>S.doc?.pages[id]?.db===db.id&&(!S.team||S.base?.pages[id]?.db===db.id)))
      toast(L('已填入 3 条示例数据，可切到数据表修改','Added 3 sample rows. Edit them in the table view.'))
  })
}
function chart(ctx:DatabaseContext){
  const {rows,v,db}=ctx
  const doc=S.doc
  if(!doc)return div('empty-state')
  const prop=column(db,v.group)
  const data=column(db,v.chartValue)
  const aggMode=data?(v.chartAgg||'sum'):'count'
  const rawGroups:Groups=groupBy(doc,rows,prop,v.hideEmpty===false)
  const stringifyLabel=(k:string):string=>{
    if(!k)return L('无','None')
    if(prop?.type==='person')return S.team?.info?.people?.find((u:Person)=>u.id===k)?.name||globalThis.boundlessName?.(k)||String(k)
    if(prop?.type==='relation')return title(S.doc?.pages[k])
    if(prop?.type==='check')return k==='true'?L('已勾选','Checked'):L('未勾选','Unchecked')
    return String(k)
  }
  const entries=rawGroups.map(([key,items],origIdx)=>({
    key,
    items,
    value:data?calculateColumn(doc,db,items,data,aggMode):items.length,
    origIdx,
  }))
  if(v.chartSort==='value_desc'||v.chartSort==='value_asc'){
    const desc=v.chartSort==='value_desc'
    entries.sort((a,b)=>{
      const ea=a.value===''||a.value==null||!Number.isFinite(Number(a.value))
      const eb=b.value===''||b.value==null||!Number.isFinite(Number(b.value))
      if(ea!==eb)return ea?1:-1
      if(ea&&eb)return a.origIdx-b.origIdx
      const d=Number(a.value)-Number(b.value)
      return (desc?-d:d)||a.origIdx-b.origIdx
    })
  }else if(v.chartSort==='label_asc')entries.sort((a,b)=>stringifyLabel(a.key).localeCompare(stringifyLabel(b.key),'zh-Hans-CN',{numeric:true}))

  const groups:Groups=entries.map(e=>[e.key,e.items])
  const values=entries.map(e=>e.value)
  const fmtVal=(val:unknown)=>val===''||val==null?'—':formatNumber(val,data)
  const nums=values.map(x=>Number.isFinite(Number(x))?Number(x):0)
  const low=Math.min(0,...nums),high=Math.max(0,...nums)
  const signed=low<0
  // Scale the endpoints first so equal and opposite large values cannot
  // overflow the range. Each group uses the same zero and the same unit.
  const unit=Math.max(-low,high)||1
  const extent=high/unit-low/unit||1
  const percent=(n:number)=>n/unit/extent*100+'%'
  const zero=percent(-low)
  const bar=(i:number,vertical=false)=>{
    const n=nums[i]
    const length=percent(Math.abs(n))
    const origin=percent(Math.min(n,0)-low)
    const prefix=vertical?'col':'bar'
    const fill=h('div',{class:prefix+'-fill'+(n<0?' negative':''),
      style:vertical?{height:length,bottom:origin,background:palette[i]}:{width:length,left:origin,background:palette[i]}})
    const space=div(prefix+'-space',fill)
    if(signed)space.style.setProperty('--chart-zero',zero)
    return space
  }
  const palette=groups.map(([key],i)=>'var(--t-'+(prop?.options?.find(o=>o.name===key)?.color||['blue','green','orange','purple','yellow','pink','red','brown','gray'][i%9])+')')
  const panel=div('chart-panel')
  const measureTitle=data?(chartAggLabel(aggMode)+' · '+data.name):L('记录数','Count')
  const heading=div('chart-title',measureTitle,prop?' · '+prop.name:'',span('meta chart-total',' · '+rows.length+L(' 条',' records')))
  const controls=!ctx.configLocked?div('chart-controls',
    chartControl('chart',chartTypeLabel(v.chart),L('切换图表类型与排序','Change chart type & sort'),'type',(_e:MouseEvent,t:HTMLButtonElement)=>openChartTypeMenu(ctx,t)),
    chartControl('group',L('分组: ','Group: ')+(prop?prop.name:L('未设置','None')),L('选择分组依据','Group by'),'group',(_e:MouseEvent,t:HTMLButtonElement)=>S.groups?.(ctx,t)),
    chartControl('hash',L('统计: ','Value: ')+(data?(chartAggLabel(aggMode)+'·'+data.name):L('记录数','Count')),L('选择统计值与聚合方式','Choose measure & aggregation'),'measure',(_e:MouseEvent,t:HTMLButtonElement)=>openChartMeasureMenu(ctx,t)),
  ):null
  panel.append(div('chart-head',heading,controls))
  if(!rows.length){
    const hasAny=db.order.length>0
    const canTable=ctx.b.views.some(x=>x.layout==='table')||!ctx.configLocked
    const canAppend=!ctx.locked&&!ctx.orderLocked
    const actions=!hasAny&&(canAppend||canTable)?div('chart-empty-actions',
      canTable?btn('table',L('切到数据表录入','Edit in table'),()=>openChartTable(ctx),'btn primary small'):null,
      canAppend?btn('plus',L('新建记录','New record'),()=>ctx.add(),'btn border small'):null,
      canAppend?btn('chart',L('填入示例数据','Fill sample data'),()=>seedChartSample(ctx),'btn subtle small'):null,
    ):null
    panel.append(div('empty-state chart-empty',
      span('',hasAny?L('没有符合条件的记录','No matching records'):L('暂无数据，录入记录后图表会自动生成','No data yet — add records to populate this chart')),
      actions))
    return panel
  }
  const show=(idx:number,t:Anchor)=>pop(t,[label(stringifyLabel(groups[idx][0])),...groups[idx][1].slice(0,100).map(p=>item(pageIcon(p),title(p),()=>ctx.open(p)))],{width:280})
  const legend=div('chart-legend',groups.map(([key],i)=>{
    const it=btn(null,[h('span',{class:'dot',style:{background:palette[i]}}),groupLabel(ctx,prop,key),grow(),span('val',fmtVal(values[i]))],(_e:MouseEvent,t:HTMLButtonElement)=>show(i,t),'legend-item')
    it.style.setProperty('--i',String(Math.min(i,10)))
    return it
  }))
  if(v.chart==='donut'){
    const total=nums.reduce((a,b)=>a+b,0)
    const sum=fmtVal(data?calculateColumn(doc,db,rows,data,aggMode):rows.length)
    const amount=span('donut-num',sum)
    amount.style.setProperty('--digits',String(Math.max(1,sum.length)))
    const disk=div('donut',div('donut-core',amount,span('muted',data?chartAggLabel(aggMode):L('记录数','Count'))))
    let offset=0
    const stops=signed?[]:nums.map((n,i)=>{
      const previous=offset;offset+=n/(total||1)*100
      return palette[i]+' '+previous+'% '+offset+'%'
    })
    disk.style.background=!signed&&total?'conic-gradient('+stops.join(',')+')':'var(--hover)'
    if(signed)panel.append(div('chart-note muted',L('数据含负数，仅显示合计和各组数值。切换到条形图可查看正负方向。','Negative values are present. Showing totals and values only. Use bars to compare directions.')))
    panel.append(div('donut-view',disk,legend))
  }else if(v.chart==='line'){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('class','line-chart')
    const make=(name:'text'|'line'|'circle'|'polyline',attrs:Record<string,string|number>)=>{const node=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,val] of Object.entries(attrs))node.setAttribute(k,String(val));svg.append(node);return node}
    const lo=low,hi=Math.max(high,1)
    // Leave space for long axis labels without measuring a detached SVG.
    let extraLeft=0
    for(let i=0;i<5;i++){
      const val=hi-(hi-lo)*i/4
      const label=String(Math.round(val*100)/100)
      extraLeft=Math.max(extraLeft,label.length*7-36)
      make('line',{x1:46,x2:606,y1:12+46*i,y2:12+46*i,stroke:'var(--border2)'})
      make('text',{x:36,y:16+46*i,'text-anchor':'end',fill:'currentColor','font-size':11}).textContent=label
    }
    svg.setAttribute('viewBox',`${-extraLeft} 0 ${620+extraLeft} 216`)
    const points=nums.map((n,i)=>[50+548*i/Math.max(nums.length-1,1),12+(hi-n)/(hi-lo)*184])
    make('polyline',{class:'line-path',pathLength:'100',points:points.map(p=>p.join(',')).join(' '),fill:'none',stroke:'var(--blue-txt)','stroke-width':'2.3'})
    points.forEach(([cx,cy],i)=>{
      const dot=make('circle',{class:'line-dot',style:'--i:'+Math.min(i,12),cx,cy,r:5,fill:palette[i],stroke:'var(--bg)','stroke-width':1.5,cursor:'pointer'})
      dot.onclick=()=>show(i,dot)
      const tipEl=document.createElementNS(svg.namespaceURI,'title')
      tipEl.textContent=stringifyLabel(groups[i][0])+' · '+values[i];dot.append(tipEl)
    })
    panel.append(svg,legend)
  }else if(v.chart==='column'){
    panel.append(div('column-chart'+(signed?' signed':''),groups.map(([key],i)=>{
      const it=btn(null,[
        span('col-val',fmtVal(values[i])),
        bar(i,true),
        div('col-name',groupLabel(ctx,prop,key))
      ],(_e:MouseEvent,t:HTMLButtonElement)=>show(i,t),'col-item')
      it.style.setProperty('--i',String(Math.min(i,10)))
      return it
    })))
  }else{
    panel.append(div('bar-chart'+(signed?' signed':''),groups.map(([key],i)=>{
      const it=btn(null,[div('bar-name',groupLabel(ctx,prop,key)),bar(i),span('bar-value',fmtVal(values[i]))],(_e:MouseEvent,t:HTMLButtonElement)=>show(i,t),'bar-item')
      it.style.setProperty('--i',String(Math.min(i,10)))
      return it
    })))
  }
  return panel
}
function validateFormField(c:Column,raw:unknown){
  const s=String(raw??'').trim()
  if(c.type==='title'&&!s)return L('请输入标题','Title is required')
  if(!s)return ''
  if(c.type==='number'&&S.doc&&parseCell(S.doc,c,s)==='')return L('请输入有效数字','Enter a valid number')
  if(c.type==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))return L('请输入有效的电子邮箱','Enter a valid email address')
  if(c.type==='url'&&!safeURL(s))return L('请输入有效的网址（如 https://…）','Enter a valid URL')
  return ''
}
function formChoices(c:Column,selected:string[]=[]){
  if(c.type==='multi')return {items:(c.options||[]).map(o=>[o.name,o.name])}
  if(c.type==='person'&&S.team?.info.people){
    return {items:S.team.info.people.filter((u:Person)=>!u.disabled&&u.kind!=='anonymous').map((u:Person)=>[u.id,u.name])}
  }
  if(c.type==='relation'){
    const doc=S.doc,db=activeDatabase(doc,c.target)
    if(!doc||!db)return {items:[],total:0}
    const ids=db.order.filter(id=>activeRelationTarget(doc,c,id)&&canEditMirror(doc,c,id)&&!mirrorOccupied(doc,c,id))
    // A peer inserting a record at the top should not evict a choice just
    // because it moved past the list cap. Only keep still-accessible IDs.
    const shown=new Set(ids.slice(0,FORM_RELATION_CAP))
    for(const id of selected)if(ids.includes(id))shown.add(id)
    const items=[...shown].map(id=>[id,title(doc.pages[id])])
    return {items,total:ids.length}
  }
}

// The form owns native inputs, picker callbacks and pending files. Only move it
// during a compatible redraw. Always bind submissions to the new live context.
let mountedForms=new WeakMap<HTMLFormElement,(next:DatabaseContext,key:string)=>boolean>()
export function clearMountedForms(){mountedForms=new WeakMap()}
function form(ctx:DatabaseContext){
  const {doc,team}=S
  const formCols=ctx.cols.filter(c=>!readOnly.includes(c.type)&&!team?.columnLocked(ctx,c))
  const heading=formCols.find(c=>c.type==='title')
  const unavailable=!!(ctx.locked||ctx.orderLocked||!heading)
  // A new access revision elsewhere, host text edits and refreshed relation
  // choices preserve the draft. Changes of identity or write scope do not.
  const key=JSON.stringify([pref.lang,ctx.locked,ctx.orderLocked,ctx.expanded,
    team?.info.workspace?.id,team?.info.user?.id,team?.info.readOnly?.[ctx.db.id],
    ctx.p.id,ctx.b.id,ctx.db.id,ctx.db.page,ctx.v.id,ctx.v.layout,formCols.map(({options:_,...field})=>field)])
  const prior=ctx.root?.ownerDocument.querySelector<HTMLFormElement>('.database[data-block="'+CSS.escape(ctx.b.id)+'"] > .db-canvas > form.data-form')
  const focused=document.activeElement
  if(prior&&mountedForms.get(prior)?.(ctx,key)){
    if(focused instanceof HTMLElement&&prior.contains(focused))queueMicrotask(()=>{
      if(focused.isConnected&&document.activeElement===document.body)focused.focus({preventScroll:true})
    })
    return prior
  }
  const root:HTMLFormElement=h('form',{class:'data-form',novalidate:''})
  const props:Record<string,unknown>={},rawInputs:Record<string,unknown>={},errors:Record<string,HTMLElement>={},resetters: (() => void)[]=[]
  const banner=div('form-feedback')
  banner.hidden=true
  let submitted:Page|undefined
  const refreshChoices:((cols:Column[])=>void)[]=[]
  mountedForms.set(root,(next,nextKey)=>{
    if(key!==nextKey||S.doc!==doc||S.team!==team)return false
    for(const refresh of refreshChoices)refresh(next.cols)
    if(submitted&&(doc?.pages[submitted.id]!==submitted||submitted.trash)){
      banner.hidden=true
      banner.replaceChildren()
      submitted=undefined
    }
    ctx=next
    return true
  })
  const controls=div('stack form-fields')
  const inputs=new Map<string,HTMLInputElement>()
  for(const initial of formCols){
    let c=initial
    refreshChoices.push(cols=>{c=cols.find(field=>field.id===initial.id)??initial})
    const choices=formChoices(c)
    let fieldNode:HTMLElement
    const errEl=div('form-error')
    errEl.hidden=true
    errors[c.id]=errEl
    const check=(val:unknown)=>{
      rawInputs[c.id]=val
      const msg=validateFormField(c,val)
      errEl.textContent=msg
      errEl.hidden=!msg
      return !msg
    }
    const write=(x:unknown)=>{props[c.id]=x}
    if(c.type==='file'){
      fieldNode=div('file-input')
      const files=():MediaRef[]=>{
        const value=props[c.id]
        return Array.isArray(value)?value:[]
      }
      const draw=()=>{
        fieldNode.replaceChildren(fileList(files(),(values:MediaRef[])=>{write(values);draw()}),
          btn('clip',L('添加文件','Add file'),(_e:MouseEvent,t:HTMLButtonElement)=>mediaPicker(t,'file',(added:MediaRef[])=>{write([...files(),...added]);draw()},{multiple:true}),'btn border'))
      }
      draw()
      resetters.push(draw)
    }else if(c.type==='check')fieldNode=checkbox(false,write,c.name)
    else if(choices){
      fieldNode=div('form-multi')
      const selected=()=>{
        const current=props[c.id]
        return Array.isArray(current)?current.filter((x):x is string=>typeof x==='string'):[]
      }
      let previous=''
      const nodes=new Map<string,HTMLElement>()
      const renderChoices=(list:typeof choices)=>{
        const signature=JSON.stringify([list,c.options])
        if(signature===previous)return
        previous=signature
        const {items,total}=list
        const available=new Set(items.map(([k])=>k))
        const old=selected(),kept=old.filter(k=>available.has(k))
        if(kept.length!==old.length){
          write(kept)
          errEl.textContent=L('有选项已失效并移除，请核对其余选择。','Some choices are no longer available and were removed. Review your selection.')
          errEl.hidden=false
        }
        const rows=items.map(([k,text])=>{
          const existing=nodes.get(k)
          if(c.type!=='multi'&&existing&&existing.querySelector('input')?.getAttribute('aria-label')===text)return existing
          const tick=checkbox(kept.includes(k),(on:boolean)=>{
            const arr=selected()
            if(on&&c.type==='relation'&&c.single){
              for(const other of fieldNode.querySelectorAll('input:checked'))if(other!==tick)(other as HTMLInputElement).checked=false
              write([k])
            }else write(on?[...arr,k]:arr.filter(x=>x!==k))
            errEl.hidden=true
          },text)
          const option=h('label','row',tick,c.type==='multi'?labelFor(c,k):c.type==='person'?span('row',icon('person',14),text):text)
          nodes.set(k,option)
          return option
        })
        for(const k of nodes.keys())if(!available.has(k))nodes.delete(k)
        fieldNode.replaceChildren(...rows)
        if(total!==undefined&&total>FORM_RELATION_CAP){
          fieldNode.append(note(L('已显示 '+items.length+' 条，共 '+total+' 条记录','Showing '+items.length+' of '+total+' records')))
        }
      }
      renderChoices(choices)
      refreshChoices.push(()=>renderChoices(formChoices(c,selected())||{items:[]}))
    }else if(tagTypes.includes(c.type)){
      const picker=()=>select([['',L('选择选项…','Select…'),{placeholder:true}],...(c.options||[]).map(o=>[o.name,o.name,{color:o.color}])],props[c.id]??'',write,'input',{label:c.name})
      let options=JSON.stringify(c.options)
      let button=picker()
      fieldNode=button
      refreshChoices.push(()=>{
        const signature=JSON.stringify(c.options)
        if(options===signature)return
        options=signature
        if(props[c.id]&&!c.options?.some(o=>o.name===props[c.id])){
          delete props[c.id]
          errEl.textContent=L('选项已移除，请重新选择。','This option was removed. Choose again.')
          errEl.hidden=false
        }
        const fresh=picker()
        button.replaceWith(fresh)
        button=fresh
        button.disabled=unavailable
      })
      resetters.push(()=>{button.value=''})
    }
    else if(c.type==='text')fieldNode=h('textarea',{class:'input',rows:3,oninput:(e:Event)=>{if(e.target instanceof HTMLTextAreaElement){write(e.target.value);check(e.target.value)}}})
    else fieldNode=input('',c.type==='date'?'':c.name,(val:string)=>{
      check(val)
      if(S.doc)write(parseCell(S.doc,c,val))
    },{type:['number','date','email','url'].includes(c.type)?c.type:'text',step:c.type==='number'?'any':null,required:c.type==='title'?'':null})
    if(fieldNode.tagName==='INPUT')inputs.set(c.id,fieldNode as HTMLInputElement)
    controls.append(div('form-field',div('form-title',typeIcon(c),c.name,c.type==='title'?span('danger','*'):null),fieldNode,errEl))
  }
  const submit=h('button',{type:'submit',class:'btn primary',disabled:unavailable},L('提交','Submit'))
  root.append(banner,controls,submit)
  root.onsubmit=e=>{
    stop(e)
    if(ctx.root&&!root.isConnected)return
    if(ctx.locked||ctx.orderLocked||!heading||team&&formCols.some(c=>team.columnLocked(ctx,c))){
      banner.hidden=false
      banner.className='form-feedback error'
      banner.replaceChildren(icon('alert',15),span('',L('填写权限已变更，请核对表单后重试。','Field access changed. Review the form and try again.')))
      return
    }
    let valid=true
    for(const c of formCols){
      if(['title','number','date','email','url'].includes(c.type)){
        const control=inputs.get(c.id)
        const msg=control?.validity.badInput?control.validationMessage:validateFormField(c,rawInputs[c.id]??props[c.id]??'')
        errors[c.id].textContent=msg
        errors[c.id].hidden=!msg
        if(msg)valid=false
      }
    }
    if(!valid){
      banner.hidden=false
      banner.className='form-feedback error'
      banner.replaceChildren(icon('alert',15),span('',L('请先修正标红字段后再提交','Please fix the highlighted fields before submitting')))
      return
    }
    const name=String(props[heading.id]||'').trim()
    const payload={...props}
    delete payload[heading.id]
    const p=ctx.add({title:name,props:payload,template:null,silent:true})
    // Permission or ordering changes can reject insertion while the form is open.
    if(!p){
      banner.hidden=false
      banner.className='form-feedback error'
      banner.replaceChildren(icon('alert',15),span('',L('记录未保存，已保留填写内容','Record not saved. Your entries have been kept.')))
      return
    }
    root.reset()
    for(const k of Object.keys(props))delete props[k]
    for(const k of Object.keys(rawInputs))delete rawInputs[k]
    for(const el of Object.values(errors)){el.textContent='';el.hidden=true}
    for(const reset of resetters)reset()
    for(const refresh of refreshChoices)refresh(ctx.cols)
    banner.hidden=false
    submitted=p
    banner.className='form-feedback success'
    banner.replaceChildren(icon('check',15),span('',L('记录已提交：','Submitted: ')+name),grow(),btn(null,L('打开记录','Open'),()=>ctx.open(p),'btn small'))
    toast(L('记录已添加','Page added'),L('打开','Open'),()=>ctx.open(p))
  }
  if(unavailable)root.querySelectorAll<HTMLInputElement|HTMLButtonElement|HTMLTextAreaElement|HTMLSelectElement>('input,button,textarea,select').forEach(t=>t.disabled=true)
  return root
}
export function renderLayout(ctx:DatabaseContext){
  destroyLayout(ctx.b.id)
  switch(ctx.v.layout){
    case 'calendar':return calendar(ctx)
    case 'timeline':return calendar(ctx,true)
    case 'chart':return chart(ctx)
    case 'form':return form(ctx)
    default:return cards(ctx)
  }
}
