import type {Anchor,DatabaseContext,DatabaseView,PropertyContext,RecordContext,ViewConfig} from './database-types.js'
import type {Column,ColumnOption,Database,MediaRef,NotebookDoc,Page} from './types.js'
import type {CellOrigin,ChildNodeInput,ElementProps,RectLike,UIElement} from './ui.js'
import {S,change,title,viewOwner,afterPageSave} from './state.js'
import {activeDatabase,activeRelationTarget,assignablePerson,personMatcher,cell,value,display,col,column,readOnly,tagTypes,colors,empty,uid,stringify,types,parseCell,setCell,mirrorOccupied,renameOption,removeColumn,reconcileViewColumn,allViews,dayRange,dayKey,plusDays,safeURL,clone,clamp,trashed,sourceBlock,row,filterLeaves,pruneFilters,insertColumn,invalidateDB,same,applyMultiDelta,reorderList} from './model.js'
import {resolveFileDestination} from './uploads.js'
import {filteredView} from './view-filters.js'
import {clockPart,reversedRange} from './calendar-range.js'
import {compileFormula,analyzeFormula,renameFormulaReferences,functionCatalog,inspectFormulaCaret} from './formula.js'
import {$,h,div,span,btn,ib,grow,icon,input,field,select,checkbox,pageIcon,tag,item,label,line,note,toggle,modal,modalHead,closeModal,pop,dismiss,pos,confirmAction,toast,copyText,L,pref,stop,submenu} from './ui.js'
import {mediaPicker,mediaKind,previewNode,fileList,lightbox,sendFiles} from './media.js'


type Target=Anchor|RectLike
type CellPanel=HTMLElement&{cellOrigin?:CellOrigin}
type ChoiceColumn=Column&{options:ColumnOption[]}
type CellOptions={hasVal?:boolean;val?:unknown;plain?:boolean;placeholder?:boolean}
type PersonChoice=string[]|{add?:string[];remove?:string[]}|null
type Suggestion={kind:string;label:string;meta:string;apply:()=>void}
type CaretInfo={
  matchingBrackets:[number,number]|null;unmatchedBrackets:number[]
  wordAtCaret:{text:string;start:number;end:number;inPropString:boolean}
  activeCall:{meta?:{signature:string;description:string;example:string}}|null
}
type FormulaAnalysis={
  tokens:{start:number;end:number;kind:string;raw:string}[]
  diagnostics:{start:number;end:number;line:number;column:number;severity:'error'|'warning';message:string}[]
  inferredType:string
}
function makeTextarea(props:ElementProps<UIElement>):HTMLTextAreaElement{
  const el=h('textarea',props)
  if(!(el instanceof HTMLTextAreaElement))throw new TypeError('Expected textarea element')
  return el
}
function toMediaAnchor(r:RectLike):DOMRectReadOnly{
  if(typeof DOMRectReadOnly!=='undefined'&&r instanceof DOMRectReadOnly)return r
  const snapshot={x:r.left,y:r.top,top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height}
  return {...snapshot,toJSON:()=>snapshot}
}

export const typeName=(type:string):string=>L(...types[type as keyof typeof types])
const glyphs=['page','text','star','pin','calendar','clock','status','checkSquare','person','mail','link','clip','hash','table','folder','flag','bulb','sparkles']
export const typeIcon=(c:Column|string,size=16)=>icon(typeof c!=='string'&&c.glyph&&glyphs.includes(c.glyph)?c.glyph:types[(typeof c==='string'?c:c.type) as keyof typeof types]?.[2]||'text',size)
export const labelFor=(c:Column,name:string):HTMLElement=>tag(name,c?.options?.find(x=>x.name===name)?.color||'gray',c?.type==='status')
function isChoiceColumn(c:Column):c is ChoiceColumn{
  return tagTypes.includes(c.type)&&Array.isArray(c.options)
}
function cleanOrder(db:Database,v:DatabaseView){
  const ids=new Set(db.columns.map(c=>c.id))
  if(v.columnOrder)v.columnOrder=[...new Set(v.columnOrder.filter(id=>ids.has(id)))]
  const titleId=db.columns.find(c=>c.type==='title')?.id
  if(titleId)ids.delete(titleId)
  v.hidden=[...new Set(v.hidden.filter(id=>ids.has(id)))]
}
export const viewChange=(ctx:Pick<PropertyContext,'p'|'db'|'v'>,fn:()=>void,why?:string)=>change(why||ctx.db.title||title(ctx.p),()=>{
  const schema=JSON.stringify(ctx.db.columns),order=ctx.v?.columnOrder,hidden=ctx.v?.hidden
  fn()
  if(ctx.v&&(ctx.v.columnOrder!==order||ctx.v.hidden!==hidden))cleanOrder(ctx.db,ctx.v)
  if(schema!==JSON.stringify(ctx.db.columns))invalidateDB(ctx.db,S.doc)
},'db:'+ctx.db.id,ctx.p)
function canWritePage(p:Page|null|undefined){
  if(!p||p.locked)return false
  if(!S.team)return true
  if(S.team.info.roles[p.id]==null&&S.base?.pages[p.id])return false
  return !S.team.public&&S.team.canEdit(p)
}
function canConfigure(db:Database|undefined){
  const source=db&&S.doc?.pages[db.page]
  if(!db||!source||db.trash||db.locked||!canWritePage(source)||trashed(S.doc,source))return false
  if(S.team&&S.team.info.dbRoles[db.id]==null&&S.base?.dbs[db.id])return false
  const check={db,p:source,configLocked:false}
  S.team?.configureDB(check)
  return !check.configLocked&&(!S.team||S.team.role(source)>=4)
}
// A record editor may update properties but not the linked views in its body.
// Never send a partial conversion of a column with protected values.
type SchemaEdit=string|{option:string}
function schemaScope(db:Database,c:Column|null,mode:SchemaEdit){
  // In a restricted linked view, keep string equality filters intact for
  // select-to-text conversions. Other type changes can invalidate its rules.
  const pages:Record<string,Page>=Object.create(null)
  if(!S.doc||(!c&&mode!=='insert'))return null
  const replace=mode!=='insert'&&!!c
  if(replace&&c.mirror&&!canConfigure(c.target?S.doc.dbs[c.target]:undefined))return null
  for(const p of Object.values(S.doc.pages)){
    const writable=canWritePage(p)
    if(writable&&(!S.team||S.team.role(p)>=4)){
      pages[p.id]=p
      continue
    }
    if(p.db===db.id){
      if(writable)pages[p.id]={...p,blocks:[]}
      else if(replace&&typeof mode==='object'){
        const value=p.props[c.id]
        if(value===mode.option||Array.isArray(value)&&value.includes(mode.option))return null
      }else if(replace){
        const value=p.props[c.id]
        const blankDate=c.type==='date'&&typeof value==='object'&&(!value||!('start' in value&&value.start)&&!('end' in value&&value.end))
        const retired=mode==='person'&&(p.template||trashed(S.doc,p))
        if(!retired&&!empty(value)&&!blankDate&&!(c.type==='check'&&value===false))return null
      }
    }
    if(replace)for(const b of p.blocks){
      if(b.db!==db.id)continue
      // A reader can create their own linked view and share it back. Its
      // private predicates cannot veto a legitimate source deletion. The
      // view keeps the rule as unavailable; we never rewrite that host.
      if(mode==='remove'&&b.linked&&S.team&&S.team.role(p)<4)continue
      for(const v of b.views||[]){
        if(typeof mode==='object'){
          // Only predicates that actually name this option need a rewrite.
          const predicates=[...filterLeaves(v.filters),...(v.colors||[])]
          if(predicates.some(f=>f.col===c.id&&f.value===mode.option))return null
          continue
        }
        if([v.group,v.subGroup,v.date,v.chartValue,v.preview].includes(c.id)||v.sorts?.some(s=>s.col===c.id))return null
        const rules=[...filterLeaves(v.filters),...(v.colors||[])]
        if(rules.some(f=>f.col===c.id&&!(mode==='text'&&['select','status'].includes(c.type)&&['eq','neq','empty','notEmpty'].includes(f.op||''))))return null
      }
    }
  }
  return {...S.doc,pages}
}
// A schema save can itself advance access. Recheck current permissions, the
// mounted view and the target column instead of rejecting the new revision.
function liveConfig(ctx:ViewConfig|RecordContext,colId:string|null){
  let mounted:PropertyContext
  if(!S.doc)return null
  const p=S.doc.pages[ctx.p.id],db=S.doc.dbs[ctx.db.id]
  if(!canWritePage(p)||trashed(S.doc,p)||!canConfigure(db))return null
  if(ctx.detail===true){
    if(p.db!==db.id||p.id!==S.pageId&&p.id!==S.peekId)return null
    mounted=ctx
  }else{
    const current:DatabaseContext|undefined=S.context?.(ctx.b.id)
    if(!current?.root.isConnected||current.p!==p||current.db!==db||current.v.id!==ctx.v.id||
      current.filterUser!==ctx.filterUser||S.team&&S.team.role(p)<4)return null
    mounted=current
  }
  const c:Column|null=colId!=null?column(db,colId)??null:null
  if(colId!=null&&(!c||S.team?.columnLocked(mounted,c)))return null
  return {ctx:{...mounted,p,db},c}
}
// Settings menus can survive replacement of their host page. Resolve the
// active view again on each click, while protecting concurrent view and
// schema edits. Repeated toggles in the same panel use the last saved view.
export function viewEditor(ctx:DatabaseContext){
  const ownsView=viewOwner()
  return (update:(live:DatabaseContext)=>void)=>{
    const live=ownsView()&&!ctx.configLocked?liveConfig(ctx,null)?.ctx:null
    if(!live||live.detail||live.configLocked||live.b.hideTitle!==ctx.b.hideTitle||
       live.db.page!==ctx.db.page||live.db.subitems!==ctx.db.subitems||
       live.v!==ctx.v&&!same(live.v,ctx.v)||
       live.db.columns!==ctx.db.columns&&!same(live.db.columns,ctx.db.columns)){
      dismiss()
      toast(L('视图或权限已变化，本次未保存。请重新打开设置。','The view or permissions changed. Reopen settings and try again.'))
      return
    }
    let applied=false
    viewChange(live,()=>{update(live);applied=true})
    if(!applied)return
    ctx=live
    return live
  }
}
export function addChartMeasure(edit:ReturnType<typeof viewEditor>){
  let created=''
  const live=edit(({db,v})=>{
    const next=col('number',uniqueName(db,L('数值','Value')))
    db.columns.push(next)
    created=v.chartValue=next.id
    v.chartAgg='sum'
  })
  if(!live||!created)return
  afterPageSave(live.p.id,p=>!!p.blocks.find(block=>block.id===live.b.id&&block.db===live.db.id)
    ?.views?.some(view=>view.id===live.v.id&&view.chartValue===created),
    ()=>toast(L('已新建数值列并设为统计值','Added number property for chart')))
  return live
}
type Mounted<C>=C extends RecordContext?RecordContext:DatabaseContext
type ConfigColumn<I>=I extends string?Column:null
type ConfigDocument<M>=M extends ''?'':NotebookDoc
function runConfig<C extends ViewConfig|RecordContext,I extends string|null,M extends SchemaEdit=''>(
  ctx:C,colId:I,fn:(live:Mounted<C>,col:ConfigColumn<I>,scoped:ConfigDocument<M>)=>void,mode?:M){
  const resolved=liveConfig(ctx,colId),before=colId!=null?column(ctx.db,colId):null
  const liveCol=resolved?.c??null
  if(!resolved||colId!=null&&(!before||!liveCol||(['name','type','target','mirror','description','glyph'] as const).some(k=>before[k]!==liveCol[k]))){
    toast(L('数据库或权限已更新，请重新打开菜单','Database or permissions changed. Reopen the menu.'))
    return null
  }
  const scoped=mode?schemaScope(resolved.ctx.db,resolved.c,mode):''
  if(mode&&!scoped){
    toast(typeof mode==='object'
      ?L('只读记录或筛选条件仍在使用这个选项，未修改。','A read-only record or filter still uses this option. Nothing changed.')
      :L('无法完整更新此属性，请检查权限和视图设置','Check permissions and view settings before changing this property.'))
    return null
  }
  viewChange(resolved.ctx,()=>fn(resolved.ctx as Mounted<C>,resolved.c as ConfigColumn<I>,scoped as ConfigDocument<M>))
  return resolved
}
function insertColumnWritable(scoped:NotebookDoc,db:Database,next:Column,near?:string,after=true){
  for(const v of allViews(scoped,db) as DatabaseView[])cleanOrder(db,v)
  insertColumn(scoped,db,next,near,after)
}
// Only use for edits whose target is the source database or one of its
// records. View configuration still goes through viewChange and the host.
export function recordChange(ctx:DatabaseContext,source:Page|null|undefined,order:boolean,fn:()=>void,edit?:'date'){
  const {db}=ctx
  if(ctx.locked||!S.doc||S.doc.dbs[db.id]!==db||db.trash||S.doc.pages[ctx.p.id]!==ctx.p)return
  if(source&&(S.doc.pages[source.id]!==source||source.db!==db.id||source.locked||source.trash))return
  if(S.team){
    const role=S.team.info.dbRoles[db.id]??(S.team.public?0:5)
    if(ctx.access!==S.team.access||role<3||S.team.role(ctx.p)<1||source&&!S.team.canEdit(source))
      return toast(L('当前权限无法修改记录','You cannot edit this record'))
    if(order&&db.locked&&role<5)return toast(L('数据库已锁定','Database is locked'))
  }
  // Passing the host as the write target stamps its updated time even if
  // only a source record changed. The normal diff, undo and server checks stay in force.
  // The calendar editor has already resolved the visible date property
  // and record. Other edits may depend on pages outside this database.
  const loaded=edit==='date'&&source&&!order&&!S.team?.bodyPending?.(source.id)&&!S.team?.bodyPending?.(ctx.p.id)
  change(db.title||title(ctx.p),fn,'db:'+db.id,null,'',loaded?'loaded':'workspace')
}
export function uniqueName(db:Pick<Database,'columns'>,desired:string,ignore?:Column){
  let s=desired,n=2
  while(db.columns.some(c=>c!==ignore&&c.name===s))s=desired+' '+n++
  return s
}
export function dateLabel(raw:unknown,c?:Column|{dateFormat:string}){
  if(!raw)return ''
  return dayRange(raw).filter(Boolean).map((part:unknown)=>{
    const str=String(part)
    const clock=clockPart(str)
    const moment=new Date(str.slice(0,10)+(clock||'T00:00:00'))
    if(isNaN(+moment))return str
    const timed=clock.startsWith('T')
    const lang=L('zh-CN','en-US')
    const fmt=c?.dateFormat||'long'
    const key=dayKey(moment)
    let text=fmt==='short'?key:moment.toLocaleDateString(lang,{year:'numeric',month:'short',day:'numeric'})
    if(fmt==='relative')text=key===dayKey()?L('今天','Today'):key===plusDays(1)?L('明天','Tomorrow'):key===plusDays(-1)?L('昨天','Yesterday'):text
    if(timed)text+=' '+moment.toLocaleTimeString(lang,{hour:'2-digit',minute:'2-digit',hour12:false})
    return text
  }).join(' → ')
}
function linkNode(v:string,type:string){
  const url=type==='url'?safeURL(v):type==='email'?'mailto:'+encodeURIComponent(v):'tel:'+v.replace(/[^\d+]/g,'')
  if(!url)return span('cell-text',v)
  let content:string|HTMLElement[]=v
  if(type==='url'){
    const u=new URL(url)
    const path=(u.pathname==='/'&&!u.search?'':u.pathname)+u.search+u.hash
    const short=path.length>17?path.slice(0,4)+'…'+path.slice(-6):path
    content=[span('url-domain',u.hostname.replace(/^www\./,'')),span('url-path',short)]
  }
  return h('a',{class:'data-url truncate',href:url,target:'_blank',rel:'noopener noreferrer','data-tip':v,onclick:(e:MouseEvent)=>e.stopPropagation()},content)
}
export function formatNumber(v:unknown,c?:Column){
  if(typeof v!=='number')return stringify(v)
  const fmt=c?.format||'plain'
  if(fmt==='plain')return String(v)
  const opts: Intl.NumberFormatOptions = {maximumFractionDigits:4}
  if(fmt==='percent')opts.style='percent'
  if(['CNY','USD','EUR','JPY','GBP'].includes(fmt)){opts.style='currency';opts.currency=fmt}
  const formatter=new Intl.NumberFormat(L('zh-CN','en-US'),opts)
  const text=formatter.format(v===0?0:v)
  // A small negative can also round to zero at the current display precision.
  return v<0&&v>-1&&!/[1-9]/.test(text)?formatter.format(0):text
}
const stringValues=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(x=>typeof x==='string')
const mediaValues=(v:unknown):v is MediaRef[]=>Array.isArray(v)&&v.every(x=>x&&typeof x==='object')
export function cellContent(ctx:PropertyContext,p:Page,c:Column,options:CellOptions = {}){
  const doc=S.doc
  if(!doc)return null
  const v=options.hasVal?options.val:cell(doc,p,c)
  if(c.type==='title'){
    const open=()=>ctx.detail!==true&&(ctx.root?.classList.contains('selecting-rows')&&matchMedia('(max-width:680px), (pointer:coarse)').matches?ctx.select(p):ctx.open(p))
    return [ctx.v?.showPageIcon===false?null:btn(pageIcon(p,18),null,open,'row-icon',L('打开页面','Open page')),span('row-name cell-text'+(p.title?'':' dim-text'),title(p)),
      !options.plain?btn('panelRight',L('打开','OPEN'),open,'open-row',L('在页面中打开','Open as page'),13):null]
  }
  if(c.type==='check'){
    const tick=checkbox(v,(next:boolean)=>{if(!ctx.locked&&!p.locked&&!S.team?.columnLocked(ctx,c))commit(ctx,[p],c,next)},c.name)
    tick.disabled=!!(p.locked||ctx.locked||S.team?.columnLocked(ctx,c))
    return tick
  }
  if(empty(v))return options.placeholder?span('empty-value',L('空','Empty')):null
  if(c.type==='person'&&stringValues(v))return v.map(id=>tag(globalThis.boundlessName?.(id)||'成员','blue'))
  if(tagTypes.includes(c.type))return (Array.isArray(v)?v:[v]).map(x=>labelFor(c,x))
  if(c.type==='file'&&mediaValues(v)){
    return v.map((m,i)=>{
      const kind=mediaKind(m)
      const content=kind==='image'?previewNode(m,'image',{thumb:true}):[icon(kind==='file'?'clip':kind,15),span('truncate',m.name)]
      return btn(null,content,(_e:MouseEvent,t:HTMLButtonElement)=>lightbox(v,i,kind,$('img',t)),'file-chip',m.name)
    })
  }
  if(c.type==='relation'&&stringValues(v)){
    return v.map(id=>doc.pages[id]).filter(x=>!trashed(S.doc,x)).map(x=>btn(pageIcon(x,16),title(x),()=>S.openRow(x),'rel-chip'))
  }
  if(['url','email','phone'].includes(c.type))return linkNode(stringify(v),c.type)
  if(['date','created','updated'].includes(c.type))return span('cell-text',dateLabel(v,c))
  if(typeof v==='number'){
    const num=span('number-value',formatNumber(v,c))
    if(c.style==='bar'||c.style==='ring'){
      const pct=clamp(v/Number(c.max||100)*100,0,100)
      return [num,h('span',{class:'value-'+c.style+' color-'+(c.color||'green'),style:{background:c.style==='ring'?'conic-gradient(var(--ink) '+pct+'%, var(--active) 0)':'linear-gradient(to right,var(--ink) '+pct+'%, var(--active) 0)'}})]
    }
    return num
  }
  if(typeof v==='boolean')return icon(v?'checkSquare':'square',16)
  const text=stringify(v)
  if(['formula','rollup'].includes(c.type)&&text.startsWith('⚠ '))return span('cell-text danger',icon('alert',15),' ',text.slice(2))
  return span('cell-text',text)
}
function selectionChanged(){
  toast(L('所选记录已变更，本次未保存。请重新选择记录。','The selection changed. Nothing was saved. Select the records again.'))
}
// A projected role-3 source can be marked read-only because the editor
// cannot change its layout. Only a real page lock blocks its record values.
function writableSource(doc:NotebookDoc,db:Database){
  const source=doc.pages[db.page],team=S.team
  if(!source||db.trash||trashed(doc,source))return false
  if(!team)return !source.locked
  const role=team.role(source)
  return role>=3&&(team.info.dbRoles[db.id]??(team.public||S.base?.dbs[db.id]?0:5))>=3&&
    !(source.locked&&(role>=4||team.info.pageLocks?.[source.id]))
}
// Mirror edits write to both databases. A one-way relation only needs
// read access to its destination, and unchanged reverse links are not edits.
export function canEditMirror(doc:NotebookDoc,c:Column,id?:string){
  if(c.type!=='relation'||!c.mirror)return true
  const db=c.target?doc.dbs[c.target]:undefined
  const back=column(db,c.mirror)
  if(!db||back?.type!=='relation'||!writableSource(doc,db)||S.team?.columnLocked({db},back))return false
  if(id===undefined)return true
  const target=doc.pages[id]
  return !!target&&target.db===db.id&&!target.template&&!target.locked&&!trashed(doc,target)&&
    (!S.team||S.team.canEdit(target))
}
export function canSetRelation(doc:NotebookDoc,c:Column,record:Page|undefined,value:unknown){
  if(c.type!=='relation')return true
  if(Array.isArray(value)&&((c.single&&value.length>1)||value.some(id=>!activeRelationTarget(doc,c,id))))return false
  if(!Array.isArray(value)&&!empty(value))return false
  if(!c.mirror||record?.template)return true
  if(!canEditMirror(doc,c))return false
  const prev=record?.props[c.id],after=new Set<string>(Array.isArray(value)?value:[])
  for(const id of new Set<string>([...(Array.isArray(prev)?prev:[]),...after])){
    const linked=doc.pages[id]?.props[c.mirror]
    const has=!!record&&Array.isArray(linked)&&linked.includes(record.id)
    if(after.has(id)&&!has&&mirrorOccupied(doc,c,id,record?.id))return false
    if(after.has(id)!==has&&!canEditMirror(doc,c,id))return false
  }
  return true
}
function commit(ctx:PropertyContext,rows:Page[],c:Column,v:unknown,after?:(()=>void)|null){
  if(ctx.locked||readOnly.includes(c.type)||S.team?.columnLocked(ctx,c))return
  // A remote patch can replace a record while the picker stays mounted.
  const doc=S.doc
  if(!doc)return
  const db=doc.dbs[ctx.db.id],current=column(db,c.id)
  if(!db||!current||current.type!==c.type||!writableSource(doc,db))return selectionChanged()
  rows=rows.map(r=>doc.pages[r.id])
  if(rows.some(r=>!r||r.db!==db.id||trashed(doc,r)||!canSetRelation(doc,current,r,v)))return selectionChanged()
  c=current
  const hint={type:'db',db:ctx.db.id,kind:'cell',rows,colId:c.id,delta:!after&&rows.length===1&&c.type!=='relation',multiDelta:!after&&rows.length<=200&&c.type!=='relation'}
  change(c.name,()=>{
    for(const p of rows)if(!p.locked)setCell(doc,p,c,clone(v))
    after?.()
  },hint,rows[0])
}
// A picker can outlive a remote replacement of the host, the rows or either
// database. Resolve its logical targets together before any mutation.
function pickerCells(ctx:PropertyContext,rows:Page[],c:Column){
  const {doc,team}=S
  if(!doc||!rows.length||ctx.locked)return null
  const db=doc.dbs[ctx.db.id],host=doc.pages[ctx.p.id],current=column(db,c.id)
  if(!db||trashed(doc,host)||!writableSource(doc,db)||!current||current.type!==c.type||
    current.target!==c.target||current.mirror!==c.mirror||current.single!==c.single||
    team?.columnLocked(ctx,current))return null
  if(ctx.detail){
    if(host.db!==db.id||host.id!==S.pageId&&host.id!==S.peekId)return null
  }else{
    const mounted=S.context?.(ctx.b.id)
    if(!mounted?.root.isConnected||mounted.p!==host||mounted.db!==db||mounted.locked||
      mounted.v.id!==ctx.v.id||mounted.filterUser!==ctx.filterUser)return null
  }
  if(team&&team.role(host)<(!ctx.detail&&ctx.b.linked?1:3))return null
  const records=rows.map(r=>doc.pages[r.id])
  if(records.some(p=>!p||p.db!==db.id||trashed(doc,p)||p.locked||team&&!team.canEdit(p)))return null
  return {doc,db,records,current}
}
function commitMulti(ctx:PropertyContext,rows:Page[],c:Column,added:string[]=[],removed:string[]=[],before?:(()=>void)|null){
  const live=pickerCells(ctx,rows,c)
  if(!live)return selectionChanged()
  const {doc,db,records,current}=live
  if(current.type==='person'&&S.team&&added.some(id=>!S.team?.info.people?.some(u=>u.id===id&&!u.disabled&&u.kind!=='anonymous')))return selectionChanged()
  // A linked host can be read-only while its source records are writable.
  // Use the current record for both identity and permission checks.
  const edits:{rec:Page;next:string[]}[]=[]
  for(const rec of records){
    const existing=cell(doc,rec,current)||[]
    if(!stringValues(existing))return selectionChanged()
    const next=applyMultiDelta(existing,added,removed)
    if(!canSetRelation(doc,current,rec,next))return selectionChanged()
    if(!same(existing,next))edits.push({rec,next})
  }
  if(!before&&!edits.length)return
  change(current.name,()=>{
    before?.()
    for(const {rec,next} of edits)setCell(doc,rec,current,next)
  },'db:'+db.id,records[0])
}
function optionEdit(ctx:PropertyContext,c:ChoiceColumn,option:ColumnOption,target:Target,back?:()=>void){
  const r=pos(target),owns=viewOwner(),original=clone(option)
  const name=input(original.name,L('选项名称','Option name'),null,{onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);save()}}})
  const apply=(next:string,color?:string)=>{
    const current=owns()?liveConfig(ctx,c.id)?.c:null
    const found=current?.options?.find(o=>o.name===original.name)
    if(!current||!found||!same(found,original))return selectionChanged()
    if(next&&next!==original.name&&current.options?.some(o=>o.name===next))return toast(L('已有相同名称','Name already exists'))
    dismiss()
    if(next===original.name){
      if(color)runConfig(ctx,c.id,()=>{found.color=color})
    }else{
      const applied=runConfig(ctx,c.id,(live,col,scoped)=>{
        if(color)found.color=color
        renameOption(scoped,live.db,col,original.name,next)
      },{option:original.name})
      if(!applied)return
    }
    back?.()
  }
  const save=()=>{if(name.value.trim())apply(name.value.trim())}
  pop(r,[div('pad row',name,ib('check',L('保存','Save'),save)),line(),label(L('颜色','Color')),
    colors.map((color,i)=>item(span('swatch color-'+color),L(['灰色','棕色','橙色','黄色','绿色','蓝色','紫色','粉色','红色'][i],color[0].toUpperCase()+color.slice(1)),
      ()=>apply(name.value.trim()||original.name,color),original.color===color?icon('check',15):null)),line(),
    item('trash',L('删除选项','Delete option'),()=>confirmAction(L('删除选项？','Delete option?'),L('所有使用此选项的记录都会更新。','This will update every page using this option.'),
      ()=>apply(''),L('删除','Delete'),true),null,'danger')],{width:214,focus:name,select:true})
}
// Virtual rows are recycled. The picker belongs to a logical cell, never
// to whichever record occupies its old screen position after a refresh.
function bindCellPicker(panel:CellPanel|null,ctx:PropertyContext,rows:Page[],c:Column){
  if(!panel||ctx.v?.layout!=='table'||!ctx.b||rows.length!==1)return
  panel.cellOrigin={block:ctx.b.id,db:ctx.db.id,view:ctx.v.id,row:rows[0].id,col:c.id,type:c.type}
  // A queued activation can arrive after the old panel has been retired.
  panel.addEventListener('click',(e:MouseEvent)=>{if(panel!==$('#pop > .popover'))stop(e)},true)
}
function tagsPicker(ctx:PropertyContext,rows:Page[],c:ChoiceColumn,target:Target,initial=''){
  const r=pos(target),multi=c.type==='multi'
  const selected=():string[]=>{
    const live=pickerCells(ctx,rows,c)
    const value=live&&cell(live.doc,live.records[0],live.current)
    if(multi)return stringValues(value)?[...value]:[]
    return typeof value==='string'&&value?[value]:[]
  }
  const chips=div('chosen-tags')
  const results=div('menu-scroll')
  const text=input(initial,L('搜索或创建…','Search or create…'),draw,{class:'tag-input',onkeydown:(e:KeyboardEvent)=>{
    if(e.key==='Backspace'&&!text.value){
      const last=selected().at(-1)
      if(last!==undefined){stop(e);choose(last,true)}
    }
    if(e.key==='Enter'&&!e.isComposing){stop(e);($('.current',results)||$('.tag-option',results))?.click()}
  }})
  const reopen=()=>tagsPicker(ctx,rows,c,r)
  function choose(name:string,remove=false,newName=false){
    const live=pickerCells(ctx,rows,c)
    if(!live||!isChoiceColumn(live.current))return selectionChanged()
    const current=live.current
    const found=current.options.find(o=>newName?o.name.toLowerCase()===name.toLowerCase():o.name===name)
    if(newName&&found)name=found.name
    if(newName&&!found&&(ctx.configLocked||!liveConfig(ctx,c.id)))return selectionChanged()
    if(!newName&&name&&!remove&&!found)return selectionChanged()
    const addOption=newName&&!found?()=>{
      current.options.push({name,color:colors[(current.options.length+4)%colors.length]})
      invalidateDB(live.db,live.doc)
    }:null
    if(!multi){
      dismiss()
      commit(ctx,rows,c,remove?'':name,addOption)
      return
    }
    // Preserve the user's visible add/remove intent if a peer chose the
    // same item before this click. Apply that delta to the latest values.
    commitMulti(ctx,rows,c,remove?[]:[name],remove?[name]:[],addOption)
    text.value='';draw();text.focus()
  }
  function draw(){
    const live=pickerCells(ctx,rows,c)
    if(!live||!isChoiceColumn(live.current))return
    const current=live.current
    const q=text.value.trim().toLowerCase(),items=selected()
    chips.replaceChildren(...items.map(name=>{
      const chip=labelFor(current,name)
      chip.append(ib('x',L('移除','Remove'),()=>choose(name,true),'tiny',12))
      return chip
    }))
    results.replaceChildren(label(L('选择选项或创建一个','Select an option or create one')))
    for(const o of current.options.filter(o=>o.name.toLowerCase().includes(q))){
      const checked=items.includes(o.name)
      const option=item(null,labelFor(current,o.name),()=>choose(o.name,multi&&checked),checked?icon('check',15):null,'tag-option keep')
      const handle=ib('more',L('编辑选项','Edit option'),(_e:MouseEvent,t:HTMLButtonElement)=>optionEdit(ctx,current,o,t,reopen),'tiny',16)
      results.append(div('option-line',option,!ctx.configLocked?handle:null))
    }
    if(q&&!current.options.some(o=>o.name.toLowerCase()===q)&&!ctx.configLocked){
      results.append(item('plus',[span('',L('新建','Create')),tag(text.value.trim(),colors[(current.options.length+4)%colors.length])],()=>choose(text.value.trim(),false,true),null,'tag-option keep'))
    }
    if(!multi&&items.length)results.append(item('x',L('清空','Clear'),()=>choose('',true),null,'keep'))
    $('.tag-option',results)?.classList.add('current')
  }
  draw()
  const panel=pop(r,[div('tag-top',chips,text),results],{over:true,width:Math.max(260,Math.min(450,r.width+25)),focus:text,cls:'tag-menu',sheet:true})
  bindCellPicker(panel,ctx,rows,c)
}
function relationPicker(ctx:PropertyContext,rows:Page[],c:Column,target:Target){
  const r=pos(target),destination=c.target&&S.doc?.dbs[c.target]
  if(!destination)return toast(L('请在属性设置中选择目标数据库。','Choose a database in property settings.'))
  const destId=destination.id
  const resolve=()=>{
    const live=pickerCells(ctx,rows,c)
    if(!live||live.current.target!==destId)return null
    const dest=live.doc.dbs[destId]
    if(!dest||dest.trash||trashed(live.doc,live.doc.pages[dest.page]))return null
    const exclusive=!!live.current.mirror&&column(dest,live.current.mirror)?.single
    const canCreate=(!exclusive||live.records.length===1)&&!dest.locked&&writableSource(live.doc,dest)&&canEditMirror(live.doc,live.current)&&
      (!live.current.single||live.records.every(p=>canSetRelation(live.doc,live.current,p,[])))
    return {...live,dest,canCreate}
  }
  const list=div('menu-scroll'),query=input('',L('搜索或新建页面…','Search or create page…'),draw,{onkeydown:(e:KeyboardEvent)=>{
    if(e.key==='Enter'&&!e.isComposing){stop(e);($('.current',list)||$('.item',list))?.click()}
  }})
  function draw(){
    const live=resolve()
    if(!live){list.replaceChildren(note(L('关联或权限已变更，请重新打开。','The relation or access changed. Reopen the picker.')));return}
    const {doc,dest,current,records}=live
    const selected=cell(doc,records[0],current)
    if(!stringValues(selected))return
    const selectedSet=new Set(selected)
    const term=query.value.trim(),lower=term.toLowerCase()
    list.replaceChildren(label(dest.title||title(doc.pages[dest.page])))
    const canClear=records.every(p=>canSetRelation(doc,current,p,[]))
    if(!canEditMirror(doc,current)||current.single&&!canClear){
      list.append(note(L('修改双向关联需要能编辑对方的关联字段。','Editing a two-way relation requires write access to the reverse field.')))
      return
    }
    const MAX_SHOWN=80
    let shown=0,totalMatches=0
    const appendCandidate=(id: string)=>{
      const p=doc.pages[id]
      if(!p||p.db!==dest.id||trashed(doc,p)||!canEditMirror(doc,current,id))return
      if(!selectedSet.has(id)&&current.mirror&&column(dest,current.mirror)?.single&&
        (records.length>1||mirrorOccupied(doc,current,id,records[0]?.id)))return
      if(lower&&!title(p).toLowerCase().includes(lower))return
      totalMatches++
      if(shown>=MAX_SHOWN)return
      shown++
      list.append(item(pageIcon(p),title(p),()=>{
        const latest=resolve()
        const target=latest?.doc.pages[id]
        if(!latest||!target||target.db!==destId||trashed(latest.doc,target)||!canEditMirror(latest.doc,latest.current,id)){
          draw()
          return selectionChanged()
        }
        const removing=selectedSet.has(id)
        if(latest.current.single)commit(ctx,rows,latest.current,removing?[]:[id])
        else commitMulti(ctx,rows,latest.current,removing?[]:[id],removing?[id]:[])
        if(latest.current.single)dismiss();else{query.value='';draw();query.focus()}
      },selectedSet.has(id)?icon('check',15):null,'keep'))
    }
    // Always surface already-linked records first, then cap remaining candidates for 100k DBs
    for(const id of selected)appendCandidate(id)
    for(let i=0;i<dest.order.length;i++){
      const id=dest.order[i]
      if(selectedSet.has(id))continue
      appendCandidate(id)
      if(!lower&&shown>=MAX_SHOWN){totalMatches=dest.order.length;break}
    }
    if(totalMatches>shown){
      list.append(note(L('已显示前 '+shown+' 条，共 '+totalMatches+' 条；输入关键词精确定位','Showing first '+shown+' of '+totalMatches+'; type to filter')))
    }
    if(term&&live.canCreate)list.append(item('plus',L('新建 ','Create ')+term,()=>{
      const latest=resolve()
      if(!latest?.canCreate)return selectionChanged()
      const {doc,db,records,current,dest}=latest
      // Allocate and link in one change, using the same live document for
      // both the new page and the target database's order and sequence.
      change(current.name,()=>{
        const p=row(doc,dest,term,{},{},S.team?.info)
        for(const rec of records){
          const existing=cell(doc,rec,current)||[]
          if(stringValues(existing))setCell(doc,rec,current,current.single?[p.id]:applyMultiDelta(existing,[p.id]))
        }
      },'db:'+db.id,records[0])
      if(current.single)dismiss();else{query.value='';draw();query.focus()}
    },null,'keep'))
    if(selected.length&&canClear)list.append(item('x',L('清除关联','Clear relations'),()=>{
      const latest=resolve()
      if(!latest)return selectionChanged()
      commit(ctx,rows,latest.current,[])
    }))
    $('.item',list)?.classList.add('current')
  }
  draw()
  const panel=pop(r,[div('pad',query),list],{over:true,width:310,focus:query,active:true,sheet:true})
  bindCellPicker(panel,ctx,rows,c)
}
export function calendarGrid<T>(date:Date,render:(d:Date,key:string,other:boolean)=>T,weekStart=1){
  const first=new Date(date.getFullYear(),date.getMonth(),1,12)
  const offset=(first.getDay()-weekStart+7)%7
  const total=new Date(date.getFullYear(),date.getMonth()+1,0).getDate()
  const n=Math.ceil((offset+total)/7)*7
  return Array.from({length:n},(_,i)=>{
    const d=new Date(first);d.setDate(i-offset+1)
    return render(d,dayKey(d),d.getMonth()!==date.getMonth())
  })
}
export const weekLabels=(start=1)=>Array.from({length:7},(_,i)=>L('日一二三四五六'[(i+start)%7],['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][(i+start)%7]))
export const monthText=(date:Date)=>date.toLocaleDateString(L('zh-CN','en-US'),{year:'numeric',month:'long'})
function datePicker(ctx:PropertyContext,rows:Page[],c:Column,target:Target){
  if(!S.doc)return
  const initial=cell(S.doc,rows[0],c)
  let [start,end]:string[]=dayRange(initial)
  let timed=clockPart(start).startsWith('T')||clockPart(end).startsWith('T'),range=!!end,endpoint=0
  let month=new Date((start||dayKey()).slice(0,10)+'T12:00')
  if(!Number.isFinite(+month))month=new Date()
  let modified=false
  const caption=span('grow'),cal=div('date-grid')
  const header=div('date-head',caption,ib('left',L('上个月','Previous month'),()=>turn(-1),'tiny',15),
    ib('bullet',L('本月','This month'),()=>{month=new Date();draw()},'tiny',14),ib('right',L('下个月','Next month'),()=>turn(1),'tiny',15))
  const props={onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'&&!e.isComposing){stop(e);dismiss()}}}
  const a=input('','',(v:string)=>{start=v;modified=true;draw()},props)
  const b=input('','',(v:string)=>{end=v;modified=true;draw()},props)
  a.onfocus=()=>endpoint=0
  b.onfocus=()=>endpoint=1
  const dates=div('date-inputs',a)
  let shown: Date,days: {key:string,button:HTMLButtonElement}[]=[]
  function update(){
    for(const [field,stamp] of [[a,start],[b,end]] as const){
      const clock=clockPart(stamp)
      const type=timed&&(!stamp||clock.startsWith('T'))?'datetime-local':'date'
      if(field.type!==type)field.type=type
      field.value=stamp.slice(0,10)+(type==='date'?'':clock.slice(0,6))
    }
    if(!range)b.remove()
    else if(!b.parentNode)dates.append(b)
    draw()
  }
  function turn(n:number){month=new Date(month.getFullYear(),month.getMonth()+n,1);draw()}
  function pick(key:string){
    modified=true
    const fmt=(old:string)=>key+(old?old.slice(10):timed?'T09:00':'')
    if(range&&endpoint===1){end=fmt(end);if(start&&reversedRange(start,end))[start,end]=[end,start];endpoint=0}
    else{start=fmt(start);if(range&&(!end||reversedRange(start,end)))end=start;endpoint=1}
    if(!range&&!timed){dismiss('escape');commit(ctx,rows,c,start)}
    else update()
  }
  function draw(){
    // Only changing months needs a new grid. Editing a range keeps the
    // selected button mounted without focusing a native date input.
    if(shown!==month){
      shown=month
      caption.textContent=monthText(month)
      const ws=pref.weekStart===0?0:1
      days=calendarGrid(month,(d,key,other)=>({
        key,button:btn(null,String(d.getDate()),()=>pick(key),other?'day muted-day':'day',key)
      }),ws)
      cal.replaceChildren(...weekLabels(ws).map(x=>span('weekday',x)),...days.map(day=>day.button))
    }
    const today=dayKey(),first=start.slice(0,10),last=end.slice(0,10)
    for(const {key,button} of days){
      button.classList.toggle('today',key===today)
      button.classList.toggle('selected',key===first||range&&key===last)
      button.classList.toggle('between',range&&key>first&&key<last)
    }
  }
  const save=(reason:string)=>{
    if(reason==='escape'||!modified)return
    if(a.validity?.badInput||range&&b.validity?.badInput)
      return toast(L('日期还没填完整，已保留原值','Incomplete date. Original value kept.'))
    if(range&&start&&end&&reversedRange(start,end))[start,end]=[end,start]
    commit(ctx,rows,c,range&&end?(start?{start,end}:end):start)
  }
  update()
  const panel=pop(target,[dates,header,cal,line(),
    toggle(L('结束日期','End date'),range,(v:boolean)=>{range=v;if(range){start=start||(dayKey()+(timed?'T09:00':''));end=end||start;endpoint=1}modified=true;update()},'calendar'),
    toggle(L('包含时间','Include time'),timed,(v:boolean)=>{
      timed=v;const fmt=(x:string)=>x.slice(0,10)+(v?(clockPart(x)||'T09:00'):'')
      start=fmt(start||dayKey());end=end?fmt(end):'';modified=true;update()
    },'clock'),line(),div('row',btn(null,L('清除','Clear'),()=>{dismiss('escape');commit(ctx,rows,c,'')},'btn subtle'),
      btn(null,L('今天','Today'),()=>pick(dayKey()),'btn subtle'),grow(),btn(null,L('完成','Done'),()=>dismiss(),'btn primary'))],
    {width:285,cls:'date-pop',arrows:false,focus:true,close:save,sheet:true})
  bindCellPicker(panel,ctx,rows,c)
  // Some touch browsers blur the input without focusing the tapped button.
  panel.addEventListener('click',(e:MouseEvent)=>{
    if(!e.detail||e.defaultPrevented||panel!==$('#pop > .popover'))return
    const button=e.target instanceof Element?e.target.closest('button'):null
    if(button&&button!==document.activeElement)button.focus({preventScroll:true})
  },true)
}
// Resolve before the transfer and again when it completes. A page switch or
// sync can replace the original row, and another upload can finish meanwhile.
function fileReceiver(ctx:PropertyContext,rows:Page[],c:Column){
  const target={db:ctx.db.id,page:ctx.p.id,col:c.id,rows:rows.filter(r=>!r.locked).map(r=>r.id)}
  const store=S.store,team=S.team,user=team?.info?.user?.id,workspace=team?.info?.workspace?.id
  const resolve=()=>{
    if(S.store!==store||S.team!==team||team?.ended||team?.info?.user?.id!==user||
      team?.info?.workspace?.id!==workspace||S.status==='conflict')return
    const slot=resolveFileDestination(S.doc,target)
    if(!slot)return
    const {db,p,c,rows,owner}=slot
    const live={...ctx,db,p,locked:!!(p.locked||owner?.locked)}
    team?.configureDB(live)
    if(live.locked||team?.columnLocked(live,c)||(team&&rows.some(r=>!team.canEdit(r))))return
    return {live,rows,c}
  }
  if(ctx.locked||!resolve())return
  return (added:MediaRef[],removed?:{file:MediaRef;occurrence:number})=>{
    if(!added.length&&!removed)return
    const slot=resolve()
    if(!slot){
      if(!team?.ended)toast(L('附件位置或权限已改变，未修改记录','Attachment destination or access changed. Record unchanged.'))
      return
    }
    const {live,rows,c}=slot,doc=S.doc
    if(!doc)return
    // Only remove the selected occurrence. A file may have been attached twice.
    const edits:[Page,MediaRef[]][]=[]
    for(const r of rows){
      const files=cell(doc,r,c)
      if(!mediaValues(files))return
      if(!removed){edits.push([r,[...files,...clone(added)]]);continue}
      let occurrence=removed.occurrence
      const at=files.findIndex(f=>same(f,removed.file)&&occurrence--===0)
      if(at>=0)edits.push([r,files.filter((_,i)=>i!==at)])
    }
    if(!edits.length)return
    if(edits.length===1)return commit(live,[edits[0][0]],c,edits[0][1])
    const hint={type:'db',db:live.db.id,kind:'cell',rows:edits.map(([r])=>r),colId:c.id,multiDelta:edits.length<=200}
    change(c.name,()=>{for(const [r,value] of edits)setCell(doc,r,c,value)},hint,edits[0][0])
  }
}
export function uploadCellFiles(ctx:PropertyContext,p:Page,c:Column,files:File[]){
  if(!p||c?.type!=='file'||!files.length)return
  const add=fileReceiver(ctx,[p],c)
  if(add)return sendFiles(files,add)
}
function filesPicker(ctx:PropertyContext,rows:Page[],c:Column,target:Target){
  const r=pos(target)
  if(!S.doc)return
  const files=cell(S.doc,rows[0],c)
  if(!mediaValues(files))return
  const add=fileReceiver(ctx,rows,c)
  if(!add)return
  const mediaAnchor=toMediaAnchor(r)
  const actions=div('row',
    btn('upload',L('添加文件','Add files'),()=>mediaPicker(mediaAnchor,'file',add,{multiple:true}),'btn block-btn'),
    btn('link',L('链接','Link'),()=>mediaPicker(mediaAnchor,'file',add,{multiple:true,tab:'url'}),'btn'))
  const drop:UIElement=h('div',{class:'file-drop',ondragover:(e:DragEvent)=>{stop(e);drop.classList.add('drop-over')},ondragleave:():void=>{drop.classList.remove('drop-over')},
    ondrop:(e:DragEvent)=>{stop(e);dismiss();if(e.dataTransfer?.files.length)sendFiles([...e.dataTransfer.files],add)}},
    files.length?fileList(files,(_next:MediaRef[],index:number)=>{
      const file=files[index]
      const occurrence=files.slice(0,index).filter(f=>same(f,file)).length
      add([],{file,occurrence})
      const doc=S.doc
      if(!doc)return
      const current=rows.map(row=>doc.pages[row.id])
      if(current.every(Boolean))filesPicker(ctx,current,c,r)
    }):note(L('拖放文件，或点击下方按钮上传。','Drop files here or upload below.')),line(),actions)
  bindCellPicker(pop(r,[drop],{width:352,over:true,sheet:true}),ctx,rows,c)
}
export function fileDrop(el:HTMLElement,ctx:PropertyContext,p:Page,c:Column){
  // fillCellNode can mount the same element for another row, even a locked one.
  if(c?.type!=='file'){
    el.ondragover=el.ondragleave=el.ondrop=null
    return
  }
  el.ondragover=e=>{
    if(!e.dataTransfer?.types.includes('Files'))return
    stop(e)
    if(!ctx.locked&&!p.locked&&!S.team?.columnLocked(ctx,c))el.classList.add('drop-over')
    else e.dataTransfer.dropEffect='none'
  }
  el.ondragleave=()=>el.classList.remove('drop-over')
  el.ondrop=e=>{
    if(!e.dataTransfer?.files.length)return
    stop(e);el.classList.remove('drop-over')
    if(el.isConnected)uploadCellFiles(ctx,p,c,[...e.dataTransfer.files])
  }
}
export function editCell(ctx:PropertyContext,record:Page|Page[],c:Column,target:Target,options:{initial?:string;select?:boolean} = {}){
  const rows=Array.isArray(record)?record:[record],p=rows[0]
  if(!S.doc||!p||!c||ctx.locked||p.locked||S.team?.columnLocked(ctx,c))return
  if(readOnly.includes(c.type)){
    if(!ctx.configLocked&&['formula','rollup'].includes(c.type))propertySettings(ctx,c,target)
    return
  }
  const v=cell(S.doc,p,c)
  const r=pos(target)
  if(c.type==='person'&&S.team){
    const panel=S.team.personPicker(rows,c,r,(next:PersonChoice)=>{
      if(next&&!Array.isArray(next)&&(next.add||next.remove))commitMulti(ctx,rows,c,next.add||[],next.remove||[])
      else commit(ctx,rows,c,next)
    })
    return bindCellPicker(panel instanceof HTMLElement?panel:null,ctx,rows,c)
  }
  if(isChoiceColumn(c))return tagsPicker(ctx,rows,c,r,options.initial)
  if(c.type==='date')return datePicker(ctx,rows,c,r)
  if(c.type==='check')return commit(ctx,rows,c,!v)
  if(c.type==='relation')return relationPicker(ctx,rows,c,r)
  if(c.type==='file')return filesPicker(ctx,rows,c,r)
  const current=options.initial??stringify(v)
  const control=makeTextarea({class:'cell-input',rows:1,placeholder:c.name,'aria-label':c.name,value:current,spellcheck:c.type==='text'})
  control.inputMode=c.type==='number'?'decimal':c.type==='url'?'url':'text'
  const resize=()=>{
    control.style.height='auto';control.style.height=clamp(control.scrollHeight,36,300)+'px'
    control.closest<HTMLElement&{reposition?:()=>void}>('.popover')?.reposition?.()
  }
  let explicit=false
  control.oninput=()=>{explicit=true;resize()}
  let composing=false
  control.addEventListener('compositionstart',()=>{composing=true})
  control.addEventListener('compositionend',()=>{composing=false})
  control.addEventListener('ink:composition-recovered',()=>{composing=false})
  control.onkeydown=e=>{
    if(e.isComposing||composing||e.keyCode===229)return
    if((e.key==='Enter'&&!e.shiftKey)||e.key==='Tab'){
      explicit=true;stop(e);const tab=e.key==='Tab';dismiss()
      if(!ctx.detail)S.stepCell?.(ctx,p,c,tab?0:1,tab?(e.shiftKey?-1:1):0)
    }
  }
  control.onpaste=e=>{
    const text=e.clipboardData?.getData('text/plain')||''
    if(!ctx.detail&&text.includes('\t')&&S.pasteGrid){stop(e);dismiss('escape');S.pasteGrid(ctx,p,c,text)}
  }
  function save(reason:string){
    S.setEditingCell?.(null)
    if(!S.doc||reason==='escape'||(control.value===stringify(v)&&(rows.length===1||!explicit)))return
    const raw=control.value
    const next=parseCell(S.doc,c,raw)
    if(c.type==='number'&&raw.trim()&&next===''){toast(L('数字格式无效，已保留原值','Invalid number. Original value kept.'));return}
    function submit(expected:unknown):void{
      const live=S.doc?.pages[p.id],db=S.doc?.dbs[ctx.db.id]
      if(!S.doc||!live||live.locked||trashed(S.doc,live)||!db||db.trash||column(db,c.id)?.type!==c.type){
        toast(L('记录或属性已变更，无法保存。','The record or property has changed.'))
        return
      }
      const latest=cell(S.doc,live,c)
      if(rows.length===1&&!same(latest,expected)){
        if(same(latest,next))return
        confirmAction(L('此单元格已被其他人修改','This cell has changed'),
          div('stack',note(L('当前内容','Current value')),div('',stringify(latest)),
            note(L('我的输入','My draft')),div('',raw)),
          ()=>{submit(latest)},L('使用我的输入','Use my draft'))
        return
      }
      commit(ctx,rows,c,next)
    }
    submit(v)
  }
  const body:ChildNodeInput[]=[control]
  if(['url','email','phone'].includes(c.type)&&typeof v==='string'&&v)body.push(line(),div('row pad',linkNode(v,c.type),grow(),ib('duplicate',L('复制','Copy'),()=>copyText(v),'tiny',16)))
  if(ctx.b?.id)S.setEditingCell?.({block:ctx.b.id,rowId:p.id,colId:c.id})
  pop(r,body,{over:true,width:clamp(Math.ceil(r.width)+2,200,620),x:-1,y:-1,gap:0,cls:'text-cell-pop',arrows:false,close:save})
  resize()
  // A Tab keystroke can follow the open before the queued popover focus.
  // Give the editor ownership now, so it handles the keystroke exactly once.
  control.focus({preventScroll:true})
  if(options.select)control.select()
  else control.setSelectionRange(control.value.length,control.value.length)
}
const aggregations:Record<string,[string,string]>={all:['显示原始值','Show original'],uniqueValues:['显示唯一值','Show unique values'],count:['全部计数','Count all'],filled:['非空计数','Count not empty'],empty:['空值计数','Count empty'],unique:['唯一值计数','Count unique'],percent:['非空百分比','Percent not empty'],percentEmpty:['空值百分比','Percent empty'],sum:['求和','Sum'],avg:['平均值','Average'],median:['中位数','Median'],min:['最小值','Min'],max:['最大值','Max'],range:['范围','Range'],checked:['已勾选','Checked'],unchecked:['未勾选','Unchecked'],percentChecked:['勾选百分比','Percent checked'],earliest:['最早日期','Earliest date'],latest:['最晚日期','Latest date']}
export function aggOptions(c:Column,rollup=false){
  let modes=rollup?['all','uniqueValues']:[]
  modes.push('count','filled','empty','unique','percent','percentEmpty')
  if(['number','formula','rollup'].includes(c?.type))modes.push('sum','avg','median','min','max','range')
  if(['date','created','updated'].includes(c?.type))modes.push('earliest','latest')
  if(c?.type==='check')modes.push('checked','unchecked','percentChecked')
  return modes.map(id=>[id,L(...aggregations[id])])
}
export const aggLabel=(id:string):string=>aggregations[id]?L(...aggregations[id]):''
function calcOptions(ctx:ViewConfig,c:Column){
  const v=ctx.v
  return [item('x',L('无','None'),()=>runConfig(ctx,c.id,(live,colItem)=>{delete live.v.calc[colItem.id]}),!v.calc[c.id]?icon('check',15):null),
    ...aggOptions(c).map(([id,text])=>item('sigma',text,()=>runConfig(ctx,c.id,(live,colItem)=>{live.v.calc[colItem.id]=id}),v.calc[c.id]===id?icon('check',15):null))]
}
export function calcMenu(ctx:ViewConfig,c:Column,r:Target){
  if(!c||ctx.configLocked)return
  pop(r,[label(c.name),calcOptions(ctx,c)],{width:204,above:true})
}
function changeType(ctx:PropertyContext,colItem:Column,type:string,target:Target){
  const doc=S.doc
  if(!doc||!colItem||type===colItem.type||colItem.type==='title'||ctx.configLocked)return
  const initial=liveConfig(ctx,colItem.id)
  if(!initial)return toast(L('数据库或权限已更新，请重新打开菜单','Database or permissions changed. Reopen the menu.'))
  const run=()=>{
    // Validate all assignments before changing either the type or a cell.
    // A partially matched list would otherwise silently drop unknown names.
    const assignments=new Map<string,string[]>()
    if(type==='person'){
      const doc=S.doc,live=liveConfig(ctx,colItem.id)
      if(!doc||!live?.c||live.c.type!==colItem.type)return selectionChanged()
      const match=personMatcher(S.team?.info.people)
      for(const p of Object.values(doc.pages))if(p.db===live.ctx.db.id){
        const result=match(display(doc,p,live.c))
        if(result.unmatched&&(p.template||trashed(doc,p)))continue
        if(result.unmatched)return toast(L('有成员无法唯一匹配，请检查姓名或使用成员 ID。原列已保留。','Some people could not be matched uniquely. Check names or use member IDs. The column was kept.'))
        assignments.set(p.id,result.ids)
      }
    }
    const resolved=runConfig(ctx,colItem.id,(live,c,scoped)=>{
      const current=S.doc
      if(!current||type===c.type||c.type==='title')return
      const copy=col(type,c.name,c.width,{id:c.id})
      const entries=Object.values(current.pages).filter(p=>p.db===live.db.id&&scoped.pages[p.id]).map(p=>[p,display(current,p,c)] as const)
      const orig=c.type
      if(tagTypes.includes(orig)&&tagTypes.includes(type)&&c.options)copy.options=clone(c.options)
      const mirror=c.target&&c.mirror&&column(current.dbs[c.target],c.mirror)
      if(mirror)delete mirror.mirror
      for(const key in c)Reflect.deleteProperty(c,key)
      Object.assign(c,copy)
      for(const [p,raw] of entries){
        delete p.props[c.id]
        if(!readOnly.includes(type))setCell(current,p,c,type==='person'?assignments.get(p.id):parseCell(current,c,raw))
      }
      for(const v of allViews(scoped,live.db) as DatabaseView[]){
        delete v.calc[c.id]
        reconcileViewColumn(v,c.id,type)
        v.filters=pruneFilters(v.filters,c.id)
        if(v.colors)v.colors=v.colors.filter(f=>f.col!==c.id)
      }
    },type)
    if(resolved?.c)propertySettings(resolved.ctx,resolved.c,target)
  }
  if(initial.ctx.db.order.some(id=>!empty(cell(doc,doc.pages[id],initial.c))))confirmAction(L('更改属性类型？','Change property type?'),
    type==='person'?L('将按成员姓名、邮箱或 ID 匹配。无法唯一匹配时会保留整列原值。','Match names, emails or member IDs. The column stays intact if a name cannot be matched uniquely.'):
    L('无法转换的值将被清空。可用撤销恢复。','Incompatible values will be cleared. You can undo this.'),run,L('更改','Change'))
  else run()
}
export function chooseColumnType(ctx:PropertyContext,target:Target,c?:Column|null,near?:string,after=true){
  if(ctx.configLocked)return
  if(!liveConfig(ctx,c?c.id:near??null))return toast(L('数据库或权限已更新，请重新打开菜单','Database or permissions changed. Reopen the menu.'))
  const r=pos(target)
  const list=div('menu-scroll')
  const q=input('',L('搜索属性类型…','Find a type…'),draw)
  function draw(){
    list.replaceChildren()
    for(const [type,info] of Object.entries(types)){
      if(type==='title'||!info.join(' ').toLowerCase().includes(q.value.trim().toLowerCase()))continue
      list.append(item(typeIcon(type),typeName(type),()=>{
        if(c)return changeType(ctx,c,type,r)
        let next:Column|undefined
        const resolved=runConfig(ctx,near??null,(live,_,scoped)=>{
          next=col(type,uniqueName(live.db,typeName(type))) as Column
          insertColumnWritable(scoped,live.db,next,near,after)
          if(type==='status')for(const id of live.db.order){
            const rec=scoped.pages[id]
            if(!trashed(S.doc,rec))rec.props[next.id]=next.options?.[0]?.name
          }
        },'insert')
        if(resolved&&next)propertySettings(resolved.ctx,next,r,true)
      },c?.type===type?icon('check',16):null))
    }
    $('.item',list)?.classList.add('current')
  }
  draw()
  pop(r,[div('pad',q),label(c?L('更改类型','Change type'):L('新建属性','New property')),list],{width:254,focus:q})
}
function addOption(ctx:PropertyContext,c:ChoiceColumn,target:Target,back:()=>void){
  const update=propertyWriter(ctx,c)
  const name=input('',L('新选项','New option'),null,{onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);save()}}})
  function save(){
    const s=name.value.trim()
    if(!s||c.options.some(o=>o.name===s))return
    const options=[...c.options,{name:s,color:colors[(c.options.length+4)%colors.length]}]
    if(update({options})){dismiss();back()}
  }
  pop(target,div('row pad',name,ib('plus',L('添加','Add'),save)),{focus:name,width:255})
}
function updateName(ctx:PropertyContext,c:Column,desired:string,metadata?:{description:string;glyph:string}){
  const s=desired.trim()||c.name
  if(c.name===s&&(!metadata||(Object.keys(metadata) as (keyof typeof metadata)[]).every(k=>metadata[k]===(c[k]||''))))return
  runConfig(ctx,c.id,(live,liveCol)=>{
    const next=uniqueName(live.db,s,liveCol)
    if(metadata)for(const [k,v] of Object.entries(metadata) as [keyof typeof metadata,string][]){if(v)liveCol[k]=v;else delete liveCol[k]}
    if(liveCol.name===next)return
    const doc=S.doc!
    for(const db of Object.values(doc.dbs)){
      if(db!==live.db&&!canConfigure(db))continue
      for(const f of db.columns){
        if(f.type!=='formula'||!f.formula)continue
        const source=renameFormulaReferences(f.formula,doc.dbs,db,live.db,liveCol.name,next)
        if(source!==f.formula){
          f.formula=source
          if(db!==live.db)invalidateDB(db,doc)
        }
      }
    }
    liveCol.name=next
  })
}
function formulaDialog(ctx:PropertyContext,c:Column){
  const ownsView=viewOwner(),original=c.formula||''
  const originalColumns=ctx.db.columns.map(({id,name,type})=>({id,name,type}))
  const colTypes=Object.fromEntries(originalColumns.map(o=>[o.name,o.type]))
  const text=makeTextarea({class:'input formula-input formula-textarea',spellcheck:false,rows:5,placeholder:'prop("数量") * prop("单价")',value:c.formula||''})
  const highlight=h('pre',{class:'formula-highlight','aria-hidden':'true'})
  const editorWrap=div('formula-editor-wrap',highlight,text)
  const sigBar=div('formula-sig-bar')
  sigBar.hidden=true
  const suggest=div('formula-suggest')
  suggest.hidden=true
  const result=div('formula-result'),typeTag=span('formula-type-badge','')
  const doc=S.doc
  if(!doc)return
  const rows=ctx.db.order.map(id=>doc.pages[id]).filter(p=>p&&!p.trash)
  let i=0,activeSuggest=0,suggestItems:Suggestion[]=[],activeCategory='all'

  const typeLabels:Record<string,string>={number:L('数字','Number'),string:L('文本','Text'),boolean:L('布尔','Bool'),date:L('日期','Date'),list:L('列表','List'),page:L('页面','Page'),any:L('动态','Any'),unknown:L('错误','Error')}
  const categories=[['all',L('全部','All')],['property',L('属性','Prop')],['logic',L('逻辑','Logic')],['math',L('数学','Math')],['text',L('文本','Text')],['date',L('日期','Date')],['list',L('列表','List')]]

  const insert=(s:string,inside=false)=>{
    const selected=text.value.slice(text.selectionStart,text.selectionEnd)
    text.setRangeText(inside?s.slice(0,-1)+selected+')':s,text.selectionStart,text.selectionEnd,'end')
    if(inside&&!selected)text.setSelectionRange(text.selectionEnd-1,text.selectionEnd-1)
    suggest.hidden=true
    text.focus();draw()
  }

  function renderHighlight(src:string,analysis:FormulaAnalysis,caretInfo:CaretInfo){
    highlight.replaceChildren()
    if(!src){highlight.append(document.createTextNode('\n'));return}
    const errStart=analysis.diagnostics[0]?.start??-1
    const errEnd=analysis.diagnostics[0]?.end??-1
    const matchSet=new Set(caretInfo.matchingBrackets||[])
    const badSet=new Set(caretInfo.unmatchedBrackets||[])
    const tokens=analysis.tokens||[]
    let cursor=0
    const pushSeg=(str:string,cls:string)=>{
      if(!str)return
      highlight.append(cls?h('span',{class:cls},str):document.createTextNode(str))
    }
    for(let idx=0;idx<tokens.length;idx++){
      const tok=tokens[idx]
      if(tok.start>cursor)pushSeg(src.slice(cursor,tok.start),'')
      let cls='ft-'+tok.kind
      if(tok.kind==='ident'&&tokens[idx+1]?.raw==='(')cls='ft-fn'
      if(tok.kind==='string'&&tokens[idx-1]?.raw==='('&&tokens[idx-2]?.raw==='prop')cls='ft-prop'
      if(matchSet.has(tok.start))cls+=' ft-bracket-match'
      if(badSet.has(tok.start))cls+=' ft-bracket-bad'
      if(errStart>=0&&tok.start<errEnd&&tok.end>errStart)cls+=' ft-err'
      pushSeg(src.slice(tok.start,tok.end),cls)
      cursor=tok.end
    }
    if(cursor<src.length){
      const tail=src.slice(cursor)
      pushSeg(tail,errStart>=cursor?'ft-err':'')
    }
    if(src.endsWith('\n'))highlight.append(document.createTextNode(' '))
    highlight.scrollTop=text.scrollTop
    highlight.scrollLeft=text.scrollLeft
  }

  function renderSuggest(caretInfo:CaretInfo){
    const w=caretInfo.wordAtCaret
    if(!w.text&&!w.inPropString){suggest.hidden=true;suggestItems=[];return}
    const q=w.text.toLowerCase()
    const items=[]
    if(w.inPropString){
      for(const o of ctx.db.columns){
        if(o===c)continue
        if(!q||o.name.toLowerCase().includes(q)){
          items.push({kind:'prop',label:o.name,meta:typeName(o.type),apply:()=>{
            text.setRangeText(o.name,w.start,w.end,'end')
            suggest.hidden=true;text.focus();draw()
          }})
        }
      }
    }else if(q.length>=1){
      for(const o of ctx.db.columns){
        if(o===c)continue
        if(o.name.toLowerCase().includes(q)){
          items.push({kind:'prop',label:'prop("'+o.name+'")',meta:typeName(o.type),apply:()=>{
            text.setRangeText('prop('+JSON.stringify(o.name)+')',w.start,w.end,'end')
            suggest.hidden=true;text.focus();draw()
          }})
        }
      }
      for(const fn of functionCatalog){
        if(fn.name.toLowerCase().startsWith(q)||fn.name.toLowerCase().includes(q)){
          items.push({kind:'fn',label:fn.name+'()',meta:fn.signature,apply:()=>{
            const emptyArgs=['id','pi','today','now'].includes(fn.name)
            text.setRangeText(fn.name+'()',w.start,w.end,'end')
            if(!emptyArgs)text.setSelectionRange(text.selectionEnd-1,text.selectionEnd-1)
            suggest.hidden=true;text.focus();draw()
          }})
        }
      }
    }
    suggestItems=items.slice(0,8)
    if(!suggestItems.length){suggest.hidden=true;return}
    activeSuggest=Math.min(activeSuggest,suggestItems.length-1)
    suggest.hidden=false
    suggest.replaceChildren(...suggestItems.map((it,idx)=>h('button',{
      type:'button',
      class:'formula-suggest-item'+(idx===activeSuggest?' active':''),
      onmousedown:(e:MouseEvent)=>{stop(e);it.apply()}
    },span('fs-kind fs-'+it.kind,it.kind==='prop'?L('属性','P'):'ƒ'),span('fs-label',it.label),span('fs-meta truncate',it.meta))))
  }

  function renderSignature(caretInfo:CaretInfo){
    const call=caretInfo.activeCall
    if(!call?.meta){sigBar.hidden=true;return}
    sigBar.hidden=false
    sigBar.replaceChildren(
      span('fsig-sig',call.meta.signature),
      span('fsig-desc',call.meta.description),
      span('fsig-ex',L('示例：','Example: ')+call.meta.example))
  }

  function draw(){
    const src=text.value
    const analysis:FormulaAnalysis=analyzeFormula(src,colTypes)
    const caretInfo=inspectFormulaCaret(src,text.selectionStart||0)
    renderHighlight(src,analysis,caretInfo)
    renderSignature(caretInfo)
    renderSuggest(caretInfo)

    const preview=rows[i]
    typeTag.textContent=typeLabels[analysis.inferredType]||''
    typeTag.dataset.kind=analysis.inferredType
    const errDiag=analysis.diagnostics.find(d=>d.severity==='error')
    if(errDiag){
      result.classList.add('danger')
      result.textContent=L('第 '+errDiag.line+' 行第 '+errDiag.column+' 列：','Line '+errDiag.line+', col '+errDiag.column+': ')+errDiag.message
      return false
    }
    try{
      compileFormula(src)
      result.classList.remove('danger')
    }catch(e){
      result.classList.add('danger')
      result.textContent=e instanceof Error?e.message:String(e)
      return false
    }
    try{
      const v=preview&&S.doc?value(S.doc,preview,{...c,formula:src}):''
      const warn=analysis.diagnostics.find(d=>d.severity==='warning')
      result.textContent=(preview?L('预览 · ','Preview · ')+title(preview)+' → '+(stringify(v)||L('空','Empty')):L('语法检查通过','Valid expression'))+(warn?'  ·  ⚠ '+warn.message:'')
    }catch(e){
      result.classList.add('danger')
      result.textContent=title(preview)+' · '+(e instanceof Error?e.message:String(e))
    }
    return true
  }

  const save=()=>{
    if(!draw())return
    const live=ownsView()?liveConfig(ctx,c.id):null
    const target=live?.c,formula=text.value.trim()
    // A row addition is harmless. A different formula or a renamed, retyped
    // or replaced input property needs review before this draft can be saved.
    const deps=new Set(analyzeFormula(formula,colTypes).dependencies)
    const inputs=(columns:readonly Pick<Column,'id'|'name'|'type'>[])=>columns
      .filter(col=>deps.has(col.name)).map(col=>[col.id,col.name,col.type])
    if(!live||!target||live.ctx.configLocked||target.type!=='formula'||
       (target.formula||'')!==original&&target.formula!==formula||
       !same(inputs(originalColumns),inputs(live.ctx.db.columns))){
      toast(L('公式、相关属性或权限已变化，未保存。请先复制草稿。','The formula, its inputs or access changed. Copy your draft before reopening.'))
      return
    }
    if((target.formula||'')===formula)return closeModal()
    let applied=false
    viewChange(live.ctx,()=>{target.formula=formula;applied=true})
    if(applied&&text.isConnected)closeModal()
  }
  text.oninput=draw
  text.onscroll=()=>{highlight.scrollTop=text.scrollTop;highlight.scrollLeft=text.scrollLeft}
  text.onclick=draw
  text.onkeyup=e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))draw()}
  text.onkeydown=e=>{
    if(e.isComposing)return
    if(!suggest.hidden&&suggestItems.length){
      if(e.key==='ArrowDown'){stop(e);activeSuggest=(activeSuggest+1)%suggestItems.length;renderSuggest(inspectFormulaCaret(text.value,text.selectionStart||0));return}
      if(e.key==='ArrowUp'){stop(e);activeSuggest=(activeSuggest+suggestItems.length-1)%suggestItems.length;renderSuggest(inspectFormulaCaret(text.value,text.selectionStart||0));return}
      if(e.key==='Tab'||(e.key==='Enter'&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey)){stop(e);suggestItems[activeSuggest]?.apply();return}
      if(e.key==='Escape'){stop(e);suggest.hidden=true;return}
    }
    if(e.key==='Tab'){stop(e);insert('  ');return}
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){stop(e);save()}
  }

  const actions=rows.length<2?null:[ib('left',L('上一条记录','Previous record'),()=>{i=(i+rows.length-1)%rows.length;draw()},'tiny',14),
    ib('right',L('下一条记录','Next record'),()=>{i=(i+1)%rows.length;draw()},'tiny',14)]
  const catalog=div('cluster formula-catalog')
  const helpBox=div('formula-help-box',span('muted',L('悬浮或点击下方函数查看签名与示例','Hover a function to inspect its signature and example')))
  const catTabs=div('formula-cats')
  const lookup=input('',L('查找函数…','Find a function…'),()=>renderFns(lookup.value))

  function renderCats(){
    catTabs.replaceChildren(...categories.map(([id,name])=>btn(null,name,()=>{
      activeCategory=id;renderCats();renderFns(lookup.value)
    },'btn small formula-cat'+(activeCategory===id?' active':''))))
  }
  function renderFns(s=''){
    const q=s.toLowerCase().trim()
    const list=functionCatalog.filter(m=>(activeCategory==='all'||m.category===activeCategory)&&
      (!q||m.name.toLowerCase().includes(q)||m.description.toLowerCase().includes(q)))
    catalog.replaceChildren(...list.map(m=>{
      const b=btn(null,m.name,()=>insert(m.name+'()',!['id','pi','today','now'].includes(m.name)),'btn border small',m.signature)
      b.onmouseenter=()=>helpBox.replaceChildren(span('fh-sig',m.signature),span('fh-desc',m.description),span('fh-ex',m.example))
      return b
    }))
    if(!catalog.childElementCount)catalog.append(note(L('没有匹配的函数','No matching functions')))
    catalog.scrollTop=0
  }
  renderCats();draw();renderFns()
  modal([modalHead(L('编辑公式','Edit formula')),div('modal-body stack',S.team?.ai.formula(ctx,c,text,draw),
    div('formula-stage',editorWrap,suggest),sigBar,
    div('row formula-preview',typeTag,result,grow(),actions),
    label(L('属性','Properties')),
    div('cluster',ctx.db.columns.filter(o=>o!==c).map(o=>btn(typeIcon(o),o.name,()=>insert('prop('+JSON.stringify(o.name)+')'),'btn border small'))),
    div('row formula-find',label(L('函数','Functions')),catTabs,grow(),lookup),catalog,helpBox,
    note(L('支持语法高亮、自动补全（↑↓ / Tab）、括号匹配和多行编辑。按 ⌘ 或 Ctrl 加回车保存。','Supports syntax highlighting, autocomplete, bracket matching and multi-line editing. Press ⌘/Ctrl + Enter to save.'))),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),btn(null,L('完成','Done'),save,'btn primary'))],{width:680,focus:text})
}
function relationSettings(ctx:PropertyContext,c:Column,again:()=>void){
  const doc=S.doc
  if(!doc)return []
  const targets=Object.values(doc.dbs).filter(d=>!d.trash&&!trashed(doc,doc.pages[d.page]))
  const owns=viewOwner(),targetId=c.target,reverseId=c.mirror
  const dest=targetId?doc.dbs[targetId]:undefined
  const resolve=()=>{
    const doc=S.doc,live=owns()?liveConfig(ctx,c.id):null
    if(!doc||!live?.c||live.c.type!=='relation'||live.c.target!==targetId||live.c.mirror!==reverseId)return
    const dest=targetId?doc.dbs[targetId]:undefined
    if(reverseId&&(!canConfigure(dest)||column(dest,reverseId)?.mirror!==live.c.id))return
    return {doc,live:live.ctx,col:live.c,dest}
  }
  const links=(doc:NotebookDoc)=>Object.values(doc.pages).flatMap(p=>{
    const ids=p.db===ctx.db.id?p.props[c.id]:null
    return Array.isArray(ids)&&ids.length?[{id:p.id,ids:ids.slice()}]:[]
  })
  const switchTarget=(id:string)=>{
    if(!id||id===targetId)return
    const initial=resolve()
    if(!initial)return selectionChanged()
    const previous=links(initial.doc)
    const run=()=>{
      const current=resolve(),target=current?.doc.dbs[id]
      if(!current||!target||target.trash||trashed(current.doc,current.doc.pages[target.page])||
        !same(links(current.doc),previous))return selectionChanged()
      const {doc,live,col,dest}=current
      if(previous.some(row=>!canWritePage(doc.pages[row.id])))return selectionChanged()
      viewChange(live,()=>{
        const mirror=column(dest,reverseId)
        if(mirror)delete mirror.mirror
        delete col.mirror
        for(const row of previous)delete doc.pages[row.id].props[col.id]
        col.target=id
      })
      again()
    }
    if(previous.length)confirmAction(L('切换数据库？','Change database?'),L('将移除这一列中的原有关联。','Existing links in this column will be cleared.'),run)
    else run()
  }
  const picker=select([['',L('选择数据库','Choose database'),{placeholder:true}],...targets.map(x=>[x.id,x.title||title(doc.pages[x.page]),{icon:'table'}])],targetId||'',switchTarget)
  if(reverseId&&!canConfigure(dest))picker.disabled=true
  const makeTwoWay=()=>{
    const current=resolve()
    if(!current?.dest||!canConfigure(current.dest)||current.col.mirror)return selectionChanged()
    const {doc,dest,live}=current
    // Backfill only the destination. Existing source rows, including locked
    // rows, already hold the link and must not get a fresh update timestamp.
    const reverse=new Map<Page,Set<string>>()
    for(const row of links(doc)){
      if(doc.pages[row.id].template||trashed(doc,doc.pages[row.id]))continue
      for(const id of row.ids){
        const target=doc.pages[id]
        if(!target||target.template||trashed(doc,target))continue
        if(target.db!==dest.id||!canWritePage(target))return selectionChanged()
        const ids=reverse.get(target)||new Set<string>()
        ids.add(row.id)
        reverse.set(target,ids)
      }
    }
    viewChange(live,()=>{
      const other=col('relation',uniqueName(dest,live.db.title||title(live.p)),200,{target:live.db.id,mirror:current.col.id})
      dest.columns.push(other)
      current.col.mirror=other.id
      for(const [page,ids] of reverse){
        page.props[other.id]=[...ids]
        page.updated=Date.now()
      }
      invalidateDB(dest,doc)
    })
    again()
  }
  return [field(L('关联到','Related to'),picker),
    toggle(L('只允许一个页面','Limit to one page'),c.single,(v:boolean)=>runConfig(ctx,c.id,(_,current)=>{current.single=v})),
    picker.disabled?note(L('切换双向关联前需要能编辑原目标库的属性。','Changing this relation requires permission to edit the original database properties.')):
    dest&&!reverseId&&canConfigure(dest)?item('both',L('创建双向关联','Add two-way relation'),makeTwoWay):
      reverseId?note(L('双向关联已开启','Two-way relation enabled')):null]
}
// An open menu can outlive an entire database object when another member
// adds a row. Check the settings the user saw, then patch just those fields.
type PropertyPatch=Partial<Pick<Column,'format'|'style'|'max'|'color'|'prefix'|'dateFormat'|'options'|'rel'|'prop'|'aggregation'>>
function propertyWriter(ctx:PropertyContext,c:Column){
  const active=viewOwner(),expected=clone(c)
  return (patch:PropertyPatch,allow?:(db:Database)=>boolean)=>{
    const live=active()?liveConfig(ctx,c.id):null
    const target=live?.c
    const keys=Object.keys(patch) as (keyof PropertyPatch)[]
    const check:(keyof Column)[]=['name','type',...keys]
    if('max' in patch||'color' in patch)check.push('style')
    if(expected.type==='rollup')check.push('rel','prop','aggregation')
    if(!live||live.ctx.configLocked||!target||check.some(key=>!same(expected[key],target[key]))||
       allow&&!allow(live.ctx.db)){
      toast(L('属性或权限已变化，未保存。请重新打开设置。','Property or access changed. Reopen settings before saving.'))
      return false
    }
    if(keys.every(key=>same(target[key],patch[key])))return true
    let applied=false
    viewChange(live.ctx,()=>{
      Object.assign(target,clone(patch))
      applied=true
    })
    if(applied)Object.assign(expected,clone(patch))
    return applied
  }
}
function rollupSettings(ctx:PropertyContext,c:Column,again:()=>void,update:ReturnType<typeof propertyWriter>){
  const rels=ctx.db.columns.filter(x=>x.type==='relation'&&activeDatabase(S.doc,x.target))
  const dest=activeDatabase(S.doc,rels.find(x=>x.id===c.rel)?.target)
  const unavailable=c.rel&&!dest?note(L('原关联不可用，请选择其他关联。','Previous relation unavailable. Choose another relation.')):null
  if(!rels.length)return unavailable||note(L('请先添加并配置一个「关联」属性。','Create a relation first.'))
  const prop=column(dest,c.prop)
  const targets=new Map(rels.map(r=>[r.id,r.target]))
  const inputs=new Map(dest?.columns.map(p=>[p.id,{type:p.type,name:p.name}]))
  const available=(db:Database,rel?:string,key?:string)=>{
    if(!rel)return !key
    const link=column(db,rel)
    const other=activeDatabase(S.doc,link?.target)
    if(!other||link?.type!=='relation'||link.target!==targets.get(rel))return false
    if(!key)return true
    const prior=inputs.get(key),now=column(other,key)
    return !!prior&&!!now&&prior.type===now.type&&prior.name===now.name
  }
  return [unavailable,field(L('关联','Relation'),select([['',L('选择关联','Choose a relation'),{placeholder:true}],...rels.map(x=>[x.id,x.name,{icon:'arrowUpRight'}])],dest?c.rel||'':'',(id:string)=>{
    if(update({rel:id,prop:'',aggregation:'count'},db=>available(db,id)))again()
  })),dest?field(L('目标属性','Target property'),select([['',L('选择属性','Property'),{placeholder:true}],...dest.columns.filter(x=>x!==c).map(x=>[x.id,x.name,{icon:types[x.type as keyof typeof types]?.[2]}])],c.prop||'',(id:string)=>{
    if(update({prop:id,aggregation:'count'},db=>available(db,c.rel,id)))again()
  })):null,prop?field(L('计算方式','Calculate'),select(aggOptions(prop,true),c.aggregation||'count',(id:string)=>
    update({aggregation:id},db=>available(db,c.rel,c.prop)))):null]
}
export function propertySettings(ctx:PropertyContext,c:Column,target:Target,selectName=false){
  if(!c||ctx.configLocked)return
  const resolved=liveConfig(ctx,c.id)
  if(!resolved||!resolved.c)return toast(L('数据库或权限已更新，请重新打开菜单','Database or permissions changed. Reopen the menu.'))
  ctx=resolved.ctx;c=resolved.c
  const r=pos(target),again=()=>propertySettings(ctx,c,r)
  const update=propertyWriter(ctx,c)
  const name=input(c.name,L('属性名称','Property name'),null,{onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);dismiss()}}})
  const body:ChildNodeInput[]=[div('row pad',typeIcon(c,20),name,ib('check',L('完成','Done'),()=>dismiss(),'tiny blue')),line(),
    c.type!=='title'?item('refresh',L('类型','Type'),()=>chooseColumnType(ctx,r,c),typeName(c.type)):note(L('每条记录的页面标题','Page title for each record'))]
  if(isChoiceColumn(c)){
    body.push(line(),div('row',label(L('选项','Options')),grow(),ib('plus',L('添加选项','Add option'),()=>addOption(ctx,c,r,again),'tiny')))
    const list=div('menu-scroll')
    c.options.forEach(o=>{
      const current:HTMLElement=item('grip',labelFor(c,o.name),()=>optionEdit(ctx,c,o,r,again),icon('more',17))
      current.draggable=true
      current.ondragstart=e=>{S.drag={type:'tag-order',o};e.dataTransfer?.setData('text/plain',o.name)}
      current.ondragend=()=>{S.drag=null;current.classList.remove('drop-before')}
      current.ondragover=e=>{if(S.drag?.type==='tag-order'&&S.drag.o!==o){stop(e);current.classList.add('drop-before')}}
      current.ondragleave=()=>current.classList.remove('drop-before')
      current.ondrop=e=>{
        current.classList.remove('drop-before')
        if(S.drag?.type!=='tag-order')return
        stop(e)
        const source=S.drag.o;S.drag=null
        if(source===o)return
        const options=c.options.slice()
        if(reorderList(options,source,o)&&update({options}))again()
      }
      list.append(current)
    })
    body.push(list,item('plus',L('添加选项','Add option'),()=>addOption(ctx,c,r,again)))
  }
  if(c.type==='number'){
    const format=select([['plain',L('数字','Number')],['comma',L('千位分隔','With commas')],['percent',L('百分比','Percent')],['CNY','¥ CNY'],['USD','$ USD'],['EUR','€ EUR'],['JPY','¥ JPY'],['GBP','£ GBP']],c.format||'plain',(v:string)=>update({format:v}))
    const mode=select([['number',L('数字','Number')],['bar',L('进度条','Bar')],['ring',L('圆环','Ring')]],c.style||'number',(v:string)=>{if(update({style:v}))again()})
    body.push(line(),field(L('数字格式','Number format'),format),field(L('显示为','Show as'),mode))
    if(c.style&&c.style!=='number'){
      const max=input(c.max||100,'100',null,{type:'number',min:0.01,onchange:(e:Event)=>{
        if(!(e.target instanceof HTMLInputElement))return
        const nextMax=Math.max(0.01,Number(e.target.value)||100)
        update({max:nextMax})
      }})
      body.push(field(L('最大值','Divide by'),max),field(L('颜色','Color'),select(colors.map((key,i)=>[key,L(['灰色','棕色','橙色','黄色','绿色','蓝色','紫色','粉色','红色'][i],key),{color:key}]),c.color||'green',(v:string)=>update({color:v}))))
    }
  }
  if(['date','created','updated'].includes(c.type))body.push(field(L('日期格式','Date format'),select([['long',L('完整日期','Full date')],['short','YYYY-MM-DD'],['relative',L('相对日期','Relative')]],c.dateFormat||'long',(v:string)=>update({dateFormat:v}))))
  if(c.type==='relation')body.push(relationSettings(ctx,c,again))
  if(c.type==='rollup')body.push(rollupSettings(ctx,c,again,update))
  if(c.type==='formula')body.push(item('sigma',L('编辑公式','Edit formula'),()=>formulaDialog(ctx,c)),note(c.formula||L('尚未设置公式','No formula yet')))
  if(c.type==='id')body.push(field(L('前缀','Prefix'),input(c.prefix||'','ID',null,{onchange:(e:Event)=>{
    if(!(e.target instanceof HTMLInputElement))return
    const nextPrefix=e.target.value
    update({prefix:nextPrefix})
  }})))
  body.push(line(),btn(null,L('完成','Done'),()=>dismiss(),'btn primary wide-btn'))
  pop(r,body,{width:284,focus:selectName?name:null,select:selectName,close:(reason:string)=>{if(reason!=='escape')updateName(ctx,c,name.value)}})
}
export function columnMenu(ctx:PropertyContext,c:Column,target:Target){
  const {db}=ctx
  const dbCtx=ctx.detail===true?null:ctx
  const r=pos(target),locked=ctx.configLocked,primary=c.type==='title'
  const name=input(c.name,L('属性名称','Property name'),null,{readOnly:locked,onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);dismiss()}}})
  let glyph=c.glyph||''
  const showDescription=!locked||!!c.description?.trim()
  const desc=makeTextarea({class:'input column-description',value:c.description||'',placeholder:locked?'':L('添加属性说明…','Add a description…'),rows:2,readOnly:locked,'aria-label':L('属性说明','Property description')})
  const choose=div('column-icons')
  desc.hidden=choose.hidden=true
  const info=ib('info',L('属性说明','Property description'),()=>{
    setExtras(desc.hidden?desc:null)
    if(!desc.hidden)desc.focus({preventScroll:true})
  },'column-info'+(c.description?' has-info':''),15)
  const mark=ib(typeIcon(c),L('更改属性图标','Change property icon'),()=>setExtras(choose.hidden?choose:null),'column-type')
  mark.disabled=locked
  function setExtras(el:HTMLElement|null){
    desc.hidden=el!==desc
    choose.hidden=el!==choose
    info.setAttribute('aria-expanded',String(!desc.hidden))
    mark.setAttribute('aria-expanded',String(!choose.hidden))
    box.reposition?.()
  }
  function setGlyph(value:string){
    glyph=value
    mark.replaceChildren(typeIcon({...c,glyph}))
    setExtras(null)
    mark.focus({preventScroll:true})
  }
  if(!locked)for(const key of ['',...glyphs]){
    const symbol=key?icon(key,16):typeIcon(c.type)
    choose.append(ib(symbol,key?L('属性图标','Property icon')+' · '+key:L('默认图标','Default icon'),()=>setGlyph(key),'tiny'))
  }
  const head=div('column-edit',mark,div('column-input',name,showDescription?info:null))
  const checked=(on:boolean)=>on?icon('check',15):null
  const order=dbCtx?filteredView(dbCtx).sorts:[]
  const sorting=()=>[
    ...[false,true].map(desc=>item(desc?'desc':'asc',desc?L('降序','Descending'):L('升序','Ascending'),()=>{
      S.applySorts?.(ctx,[{col:c.id,desc},...order.filter(s=>s.col!==c.id)])
    },checked(order.some(s=>s.col===c.id&&!!s.desc===desc)))),
    order.some(s=>s.col===c.id)?item('x',L('移除排序','Remove sort'),()=>S.applySorts?.(ctx,order.filter(s=>s.col!==c.id))):null
  ]
  const group=()=>!dbCtx?[]:[
    item(typeIcon(c),L('按「','Group by “')+c.name+L('」分组','”'),()=>runConfig(dbCtx,c.id,(live,liveCol)=>{live.v.group=liveCol.id;live.v.collapsed=[]}),checked(dbCtx.v.group===c.id)),
    dbCtx.v.group?item('x',L('取消分组','Remove grouping'),()=>runConfig(dbCtx,null,live=>{live.v.group='';live.v.collapsed=[]})):null,
    line(),item('group',L('分组设置','Group settings'),()=>S.groups?.(dbCtx,r),icon('right',14))
  ]
  const hiddenCount=dbCtx?db.columns.filter(col=>col.type!=='title'&&dbCtx.v.hidden.includes(col.id)).length:0
  const viewOptions=!dbCtx||locked?[]:[
    line(),item('filter',L('筛选','Filter'),()=>S.filters?.(dbCtx,r,c)),
    submenu('sort',L('排序','Sort'),sorting),
    c.type!=='file'?submenu('group',L('群组','Group'),group):null,
    dbCtx.v.layout!=='table'?submenu('sigma',L('计算','Calculate'),()=>calcOptions(dbCtx,c)):null,
    !primary?item('eye',L('隐藏','Hide'),()=>runConfig(dbCtx,c.id,(live,liveCol)=>{if(!live.v.hidden.includes(liveCol.id))live.v.hidden=[...live.v.hidden,liveCol.id]})):null,
    hiddenCount?item('eye',L('恢复已隐藏的列 ('+hiddenCount+')','Restore hidden ('+hiddenCount+')'),()=>runConfig(dbCtx,null,live=>{live.v.hidden=[]})):null,
    item('wrap',L('内容换行显示','Wrap content'),()=>runConfig(dbCtx,c.id,(live,liveCol)=>{live.v.wrap[liveCol.id]=!(live.v.wrap[liveCol.id]??live.v.wrapAll)}),checked(dbCtx.v.wrap[c.id]??dbCtx.v.wrapAll))
  ]
  const box=pop(r,[head,showDescription?desc:null,choose,
    dbCtx&&!locked&&dbCtx.v.layout==='table'?[
      item('pin',dbCtx.v.freeze===c.id?L('取消冻结','Unfreeze'):L('冻结至此列','Freeze up to here'),()=>runConfig(dbCtx,c.id,(live,liveCol)=>{live.v.freeze=live.v.freeze===liveCol.id?'':liveCol.id})),
      submenu('sigma',L('计算','Calculate'),()=>calcOptions(dbCtx,c)),
      line()
    ]:null,
    primary&&!locked&&dbCtx?toggle(L('显示页面图标','Show page icon'),dbCtx.v.showPageIcon!==false,(on:boolean)=>{
      dismiss()
      runConfig(dbCtx,null,live=>{live.v.showPageIcon=on})
    },'smile'):null,
    !primary&&!locked?[item('settings',L('编辑属性','Edit property'),()=>propertySettings(ctx,c,r),icon('right',14)),
      item('refresh',L('更改类型','Change type'),()=>chooseColumnType(ctx,r,c),typeName(c.type))]:null,
    S.team?.ai.columnItems(ctx,c),
    !locked?[viewOptions,line(),dbCtx?[
      item('insertLeft',L('在左侧插入','Insert left'),()=>chooseColumnType(dbCtx,r,null,c.id,false)),
      item('insertRight',L('在右侧插入','Insert right'),()=>chooseColumnType(dbCtx,r,null,c.id,true))]:null,
      !primary?[item('duplicate',L('复制属性','Duplicate property'),()=>runConfig(ctx,c.id,(live,liveCol,scoped)=>{
        if(liveCol.type==='title')return
        const next={...clone(liveCol),id:uid(),name:uniqueName(live.db,liveCol.name)}
        delete next.mirror
        insertColumnWritable(scoped,live.db,next,liveCol.id)
        const active=next.type==='person'&&S.team?new Set((S.team.info.people||[]).filter(assignablePerson).map(p=>p.id)):null
        for(const p of Object.values(scoped.pages)){
          const value=p.props[liveCol.id]
          if(p.db!==live.db.id||value==null)continue
          if(active){
            const ids=Array.isArray(value)?value.filter(id=>active.has(id)):[]
            if(ids.length)p.props[next.id]=ids
          }else p.props[next.id]=clone(value)
        }
      },'insert')),item('trash',L('删除属性','Delete property'),()=>confirmAction(L('删除属性？','Delete property?'),
        L('所有视图都会移除「','All views will lose “')+c.name+L('」及该列中的内容。其他页面中依赖此列的筛选可能需要重新设置。','” and its values. Filters on other pages may need a new property.'),()=>runConfig(ctx,c.id,(live,liveCol,scoped)=>{
          removeColumn(scoped,live.db,liveCol)
          for(const v of allViews(scoped,live.db) as DatabaseView[])cleanOrder(live.db,v)
        },'remove'),L('删除','Delete'),true),null,'danger')]:null
    ]:note(L('数据库已锁定','Database locked'))],{
      width:248,cls:'column-menu',gap:1,sheet:true,focus:!locked&&!matchMedia('(max-width:680px), (pointer:coarse)').matches?name:null,select:true,
      close:(reason:string)=>{if(!locked&&reason!=='escape')updateName(ctx,c,name.value,{description:desc.value.trim(),glyph})}
    })
}
export function rowProperties(p:Page,db:Database){
  const doc=S.doc
  if(!doc)return null
  const ctx:RecordContext={p,db,detail:true,locked:!!(p.locked||doc.pages[db.page]?.locked),configLocked:!!(db.locked||p.locked||doc.pages[db.page]?.locked)}
  S.team?.configureDB(ctx)
  const root=h('div',{class:'row-props','data-props':db.id,'data-record':p.id})
  if(db.subitems&&!p.template){
    const source=sourceBlock(doc,db)
    const parent=p.parent&&p.parent!==db.page?doc.pages[p.parent]:null
    const children=db.order.map(id=>doc.pages[id]).filter(x=>x&&x.parent===p.id&&!x.trash)
    const open=(x:Page)=>btn(pageIcon(x,16),title(x),()=>S.openRow(x),'rel-chip')
    root.append(div('prop-pair',span('prop-key',icon('arrowUpRight',16),L('父项目','Parent item')),
      div('prop-value cluster',parent?open(parent):span('empty-value',L('顶层','Top level')),
        !ctx.configLocked&&source?.views?.length?ib('pen',L('更改父项目','Change parent item'),(_e:MouseEvent,t:HTMLButtonElement)=>S.parentPicker?.({...ctx,b:source,v:source.views?.[0]},p,t),'tiny',14):null)))
    if(children.length)root.append(div('prop-pair',span('prop-key',icon('list',16),L('子项目','Sub-items')),
      div('prop-value cluster',children.map(open))))
  }
  const available=db.columns.filter(c=>c.type!=='title'&&!c.hideOnPage)
  const order=new Set(Array.isArray(p.primaryProperties)?p.primaryProperties:[])
  const byId=new Map(available.map(c=>[c.id,c]))
  const primary=Array.from(order).flatMap(id=>byId.get(id)??[])
  // A deleted column (or a property omitted by the server) should never
  // make the rest of a record disappear. Keep each live editor mounted once.
  const rest=primary.length?available.filter(c=>!order.has(c.id)):[]
  const more=h('details',{class:'secondary-props'},
    h('summary',{},L('另有 '+rest.length+' 个属性',rest.length+' more properties')))
  for(const c of primary.length?[...primary,...rest]:available){
    const key=btn(typeIcon(c,17),c.name,(_e:MouseEvent,t:HTMLButtonElement)=>columnMenu(ctx,c,t),'prop-key')
    const value=h('div',{class:'prop-value '+(readOnly.includes(c.type)?'readonly':''),role:'button',tabindex:0,'aria-label':c.name,
      onclick:(e:MouseEvent)=>{if(!(e.target instanceof Element&&e.target.closest('a,button,input')))editCell(ctx,p,c,value)},
      onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'&&e.target===value){stop(e);editCell(ctx,p,c,value)}}},
      cellContent(ctx,p,c,{placeholder:true}))
    if(c.type==='file'){
      fileDrop(value,ctx,p,c)
      value.onpaste=(e:ClipboardEvent)=>{
        if(e.defaultPrevented||!e.clipboardData?.files?.length)return
        stop(e)
        if(value.isConnected)uploadCellFiles(ctx,p,c,[...e.clipboardData.files])
      }
    }
    const section=primary.length&&!order.has(c.id)?more:root
    section.append(div('prop-pair',key,value))
  }
  if(rest.length)root.append(more)
  if(!ctx.configLocked)root.append(btn('plus',L('添加属性','Add a property'),(_e:MouseEvent,t:HTMLButtonElement)=>chooseColumnType(ctx,t),'btn subtle add-prop'))
  return root
}
