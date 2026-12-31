import type {Block,Column,Database,FilterRule,MediaRef,NotebookDoc,Page,PageProps,RemovedSlot,TeamSessionInfo,View} from './types.js'
import type {FormulaDependencyGraph,FormulaRunner,PageRef} from '../engine/formula-engine.js'
import type {QueryOptions} from '../engine/query.js'
import {compileFormula,executeBytecode,pageReference,personReference,getFormulaGraph,getCachedComputed,setCachedComputed,invalidateFormulaRecord,invalidateFormulaDatabase,invalidateCrossDatabaseDependents} from './formula.js'
import {clearSlot,inheritSlot,normalizeLanes,sameLane,slotOf} from './page-layout.js'
import {spanIndex} from './cells.js'
import {clockPart,activeFilterNodes,UNARY_FILTERS,queryDatabase,groupRows,groupRowsNested,aggregateValues,evaluateFilterMatch,getTableIndex,invalidateDatabaseIndex,invalidateRecordIndex} from './db-query.js'

type LayoutSlot=Pick<Block,'columns'|'side'|'depth'|'columnRatio'|'columnWidths'|'columnPath'|'columnCount'>
type GroupId=NonNullable<Block['columns']>
type DatabaseBlock=Block&{db:string}
type Removal={items:Block[],children:Page[],detached:Page[],sources:DatabaseBlock[],orphans:Database[]}
type DateInput=Date|number|string|null
type DateRange={start:string,end?:string}
type ParsedCell=string|number|boolean|string[]|DateRange
type ChoicePerson={id:string,name?:string,email?:string,role?:string,kind?:string,disabled?:boolean}
type FormulaStack=Set<string>&{budget?:{left:number}}
type RowGroup={key:string,rows:Page[],subGroups?:{key:string,rows:Page[]}[]}
type DirtyCells={rows:Set<Page>,cols:Set<string>}
type CellRow=Pick<Page,'id'|'db'|'title'|'props'|'num'>&Partial<Pick<Page,'created'|'updated'>>


export const uid=()=>[...crypto.getRandomValues(new Uint32Array(3))].map(n=>n.toString(36)).join('')
export const clone=<T>(v:T):T=>v===undefined?v:structuredClone(v)
export const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
export const colors=['gray','brown','orange','yellow','green','blue','purple','pink','red']
export const has=(obj:object|null|undefined,id:PropertyKey)=>obj!=null&&Object.hasOwn(obj,id)
export const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n))
export const empty=(v:unknown)=>v==null||v===''||(Array.isArray(v)&&!v.length)
export const escapeText=(s:unknown)=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
export const safeURL=(value:unknown,protocol='https:')=>{
  const s=String(value||'').trim()
  if(!s)return ''
  try{
    let u=new URL(/^[a-z][\w+.-]*:/i.test(s)?s:protocol+'//'+s)
    return ['http:','https:'].includes(u.protocol)?u.href:''
  }catch{return ''}
}
// A bare date is a calendar label. Only timestamps are converted to the
// user's timezone. Reject overflow such as February 30 instead of rolling it.
const ISO_DAY=/^\d{4}-\d{2}-\d{2}$/
function validDay(key:string){
  const d=new Date(key+'T00:00:00Z')
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===key
}
export const dayKey=(date:DateInput= new Date()): string => {
  if(date==null)return ''
  if(typeof date==='string'){
    const value=date.trim(),key=value.slice(0,10)
    if(ISO_DAY.test(key)){
      if(!validDay(key))return ''
      if(value===key)return key
    }
  }
  const d=date instanceof Date?date:new Date(date)
  if(!Number.isFinite(d.getTime()))return ''
  return [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
export const plusDays=(n: number, day:DateInput= new Date()): string => {
  if(!Number.isFinite(n))return ''
  const key=dayKey(day)
  if(!key)return ''
  const d=new Date(key+'T00:00:00Z')
  d.setUTCDate(d.getUTCDate()+n)
  return Number.isFinite(d.getTime())&&d.getUTCFullYear()>=0&&d.getUTCFullYear()<=9999?d.toISOString().slice(0,10):''
}
export const dayRange=(value:unknown):[string,string]=>{
  if(value&&typeof value==='object'){
    const start='start' in value?value.start:'',end='end' in value?value.end:''
    return [typeof start==='string'?start:'',typeof end==='string'?end:'']
  }
  return [typeof value==='string'?value:'','']
}
export const tagTypes=['select','status','multi']
export const readOnly=['formula','rollup','created','updated','id']
export const types:Record<string,[string,string,string]>={
  title:['名称','Title','type'],text:['文本','Text','text'],number:['数字','Number','hash'],
  select:['单选','Select','select'],multi:['多选','Multi-select','multi'],status:['状态','Status','status'],
  date:['日期','Date','calendar'],check:['复选框','Checkbox','checkSquare'],url:['网址','URL','link'],
  email:['电子邮件','Email','mail'],phone:['电话','Phone','phone'],file:['文件和媒体','Files & media','clip'],
  formula:['公式','Formula','sigma'],relation:['关联','Relation','arrowUpRight'],rollup:['汇总','Rollup','search'],
  created:['创建时间','Created time','clock'],updated:['最后编辑时间','Last edited time','history'],id:['编号','ID','id']
}
export const layouts:Record<string,[string,string]>={table:['表格','Table'],board:['看板','Board'],list:['列表','List'],gallery:['画廊','Gallery'],
  calendar:['日历','Calendar'],timeline:['时间线','Timeline'],chart:['图表','Chart'],form:['表单','Form']}
export function block<T extends Partial<Block>>(type:string,text:string,options:T):Block&T
export function block(type?:string,text?:string):Block
export function block(type='text',text='',options:Partial<Block>={}):Block{
  return {id:uid(),type,html:escapeText(text),...options}
}
// Archive link scanning and Markdown parsing must agree on where code ends.
export function markdownFence(line:string,open=''):string{
  const text=line.trim()
  const marker=text.match(/^(`{3,}|~{3,})/)?.[0]
  if(!marker)return ''
  if(open)return marker===text&&marker.startsWith(open)?marker:''
  return marker[0]==='`'&&text.includes('`',marker.length)?'':marker
}
// Notion can export the same caption as both image alt text and the next
// paragraph. Keep that paragraph editable. Do not hide handwritten captions.
export function importedCaption(b:Block,next?:Block) {
  if(!b?.media||!b.caption||b.alt!==b.caption)return ''
  if(next?.type==='text'&&next.html===escapeText(b.caption)&&
      sameLane(next,b))return 'paragraph'
  const original=b.media.name?.replace(/ \d+(?=\.[a-z0-9]+$)/i,'')
  return original===b.caption&&original!==b.media.name?'filename':''
}
export function newPage(title='',parent:string|null=null,extra:Partial<Page>={}):Page{
  const id=uid(),now=Date.now()
  return {id,parent,title,created:now,updated:now,icon:'',blocks:[block()],props:{},...extra}
}
// Render the original default name without rewriting existing workspaces or backup contents.
export const productName='星念笔记 · AstraNoema'
// Older local notebooks keep their original name on disk. Named team
// workspaces can use the old product name as a custom label.
export function workspaceName(doc:Pick<NotebookDoc,'name'>|null,primary=true){
  const name=doc?.name
  return !name||primary&&(name==='墨页'||name==='无界笔记'||name==='星念 · AstraNoema')?productName:name
}
export function windowTitle(subject:string,name:string){
  return subject+' · '+name+(name===productName||name==='星念笔记'||name==='AstraNoema'?'':' · '+productName)
}
export function workspace(_name?:string):NotebookDoc{
  return {schema:1,name:productName,home:null,pages:{},dbs:{},favorites:[]}
}
const defaultWidths:Record<string,number>={title:280,text:210,url:245,check:110,number:135,date:185,created:200,updated:200,relation:200}
export function col(type='text',name=types[type][0],width?:number,extra:Partial<Column>={}):Column&Required<Pick<Column,'width'|'options'>>{
  return {id:type==='title'?'title':uid(),type,name,width:width||defaultWidths[type]||150,
    options:type==='status'?[{name:'未开始',color:'gray'},{name:'进行中',color:'blue'},{name:'已完成',color:'green'}]:[],...extra}
}
export function newView(layout='table',name=layouts[layout][0],options:Partial<View>={}):View&Required<Pick<View,'filters'|'sorts'|'hidden'|'widths'|'wrap'|'calc'>>{
  // Only seed new table views. An existing view without a freeze setting
  // (or a view where the user chose Unfreeze) keeps its original layout.
  return {id:uid(),name,layout,filters:[],sorts:[],hidden:[],widths:{},wrap:{},calc:{},...(layout==='table'?{freeze:'title'}:{}),...options}
}
export function createDB(doc:NotebookDoc,page:Page,title='新数据库',columns:Column[]=[col('title'),col('multi','标签')],views:View[]=[newView()]){
  const db:Database={id:uid(),page:page.id,title,columns,order:[],seq:0,templates:[]}
  doc.dbs[db.id]=db
  return block('database','',{db:db.id,views})
}
type NewRecordAccess=Pick<TeamSessionInfo,'readOnly'|'people'|'public'>&{requireBody?:(id:string)=>void;canMirror?:(page:Page,db:Database,c:Column)=>boolean}
export function assignablePerson(p:ChoicePerson){
  return !!p?.id&&!p.disabled&&p.kind!=='anonymous'&&p.role!=='anonymous'
}

// Apply only to newly allocated records. A historical assignment must remain
// intact on the source row, even after a member leaves the workspace.
function prepareNewRecords(access?:NewRecordAccess){
  if(!access)return
  let active:Set<string>|undefined
  return (db:Database,props:PageProps)=>{
    for(const key of access.readOnly?.[db.id]||[])delete props[key]
    for(const c of db.columns){
      if(c.type!=='person'||!Object.hasOwn(props,c.id))continue
      const raw=props[c.id]
      if(access.public||!Array.isArray(raw)){
        delete props[c.id]
        continue
      }
      const idsAvailable=active??=new Set((access.people||[]).filter(assignablePerson).map(p=>p.id))
      const ids=raw.filter(id=>idsAvailable.has(id))
      if(ids.length)props[c.id]=ids
      else delete props[c.id]
    }
  }
}
function statusDefaults(db:Database,props:PageProps){
  for(const c of db.columns)if(c.type==='status'&&props[c.id]==null&&c.options?.length)props[c.id]=c.options[0].name
}
export function row(doc:NotebookDoc,db:Database,title='',props:PageProps={},extra:Partial<Page>={},access?:NewRecordAccess):Page{
  const p=newPage(title,db.page,{db:db.id,props, ...extra})
  statusDefaults(db,p.props)
  prepareNewRecords(access)?.(db,p.props)
  if(p.template)db.templates.push(p.id)
  else {p.num=++db.seq;db.order.push(p.id)}
  doc.pages[p.id]=p
  invalidateDB(db,doc)
  return p
}
export function setRecordParent(doc:NotebookDoc,p:Page,parent:Page|null=null):boolean{
  const db=p?.db?doc.dbs[p.db]:undefined
  if(!db||db.locked||p.locked||p.template||doc.pages[db.page]?.locked)return false
  if(parent&&(parent.db!==db.id||parent.template||parent.locked||trashed(doc,parent)||ancestors(doc,parent.id).some(item=>item.id===p.id)))return false
  p.parent=parent?.id||db.page
  if(parent)db.subitems=true
  p.updated=Date.now()
  invalidateDB(db,doc)
  return true
}
export function recordTree(rows:readonly Page[],collapsed:(p:Page)=>boolean=()=>false){
  const groups=new Map<string,Page[]>(),ids=new Set(rows.map(p=>p.id)),roots:Page[]=[]
  for(const p of rows){
    if(!p.parent||!ids.has(p.parent)){roots.push(p);continue}
    const siblings=groups.get(p.parent)
    if(siblings)siblings.push(p)
    else groups.set(p.parent,[p])
  }
  const result=[],pending:[Page,number][]=roots.reverse().map(p=>[p,0])
  while(pending.length){
    const [p,depth]=pending.pop()!
    const children=groups.get(p.id)||[],closed=!!(children.length&&collapsed(p))
    result.push({p,depth,count:children.length,closed})
    if(!closed)for(let i=children.length-1;i>=0;i--)pending.push([children[i],depth+1])
  }
  return result
}
export const column=(db:Database|null|undefined,id:string|undefined)=>db?.columns.find(c=>c.id===id)
// A deleted or converted date property leaves existing calendar views unbound.
// Rendering, property settings and day-specific inserts must agree on the fallback.
export function viewDateColumn(db:Database,v:Pick<View,'date'>) {
  const selected=column(db,v.date)
  return selected?.type==='date'?selected:db.columns.find(c=>c.type==='date')
}
// The server persists root order separately. Child links in the parent
// are authoritative even if the records were loaded in creation order.
export function orderChildren(parent:Page|null|undefined,list:Page[]):Page[]{
  if(list.length<2||!parent?.blocks?.length)return list
  const pending=new Map(list.map(p=>[p.id,p]))
  const ordered:Page[]=[]
  for(const b of parent.blocks){
    if(b.type!=='page'||!b.page)continue
    const p=pending.get(b.page)
    if(p){ordered.push(p);pending.delete(b.page)}
    if(!pending.size)break
  }
  for(const p of pending.values())ordered.push(p)
  return ordered
}
export function children(doc: NotebookDoc, id:string|null): Page[]{
  const list=Object.values(doc.pages).filter(p=>p.parent===id&&!p.db&&!p.trash&&!p.template)
  return orderChildren(id?doc.pages[id]:null,list)
}
export function ancestors(doc:Pick<NotebookDoc,'pages'>|null|undefined,id:string|null|undefined){
  const items:Page[]=[],seen=new Set<string>()
  while(doc&&id&&has(doc.pages,id)&&!seen.has(id)){
    items.unshift(doc.pages[id]);seen.add(id);id=doc.pages[id].parent
  }
  return items
}
export const trashed=(doc:Pick<NotebookDoc,'pages'>|null|undefined,p:Page|null|undefined):boolean=>!p||!!p.trash||(p.parent&&ancestors(doc,p.parent).some(x=>x.trash))||false
export const pages=(doc: NotebookDoc, withRows=true): Page[] =>Object.values(doc.pages).filter(p=>!p.template&&(withRows||!p.db)&&!trashed(doc,p))
export const visibleCols=(db:Database,v:View):Column[]=>{const cols=db.columns.filter(c=>c.type==='title'||!v.hidden?.includes(c.id))
  const order=v.columnOrder
  if(!order)return cols
  return [...order.map(id=>cols.find(c=>c.id===id)).filter(c=>c!==undefined),...cols.filter(c=>!order.includes(c.id))]
}
export function activeDatabase(doc:NotebookDoc|null|undefined,id:string|undefined):Database|undefined{
  const db=id&&doc?.dbs[id]
  return db&&!db.trash&&!trashed(doc,doc?.pages[db.page])?db:undefined
}
export function activeRelationTarget(doc:NotebookDoc,c:Pick<Column,'target'>,id:unknown):boolean{
  const p=typeof id==='string'?doc.pages[id]:undefined
  return !!p&&!!c.target&&p.db===c.target&&!p.template&&!trashed(doc,p)&&!!activeDatabase(doc,c.target)
}
export const sourceBlock=(doc:NotebookDoc,db:Database|null|undefined)=>db?doc.pages[db.page]?.blocks.find(b=>b.type==='database'&&b.db===db.id&&!b.linked):undefined
export function allViews(doc: NotebookDoc, db:Database) {
  return Object.values(doc.pages).flatMap(p=>p.blocks.filter(b=>b.db===db.id&&b.views).flatMap(b=>b.views||[]))
}
// The displayed order of a linked view can differ from the database schema.
// Resolve the adjacent column by ID in each order before inserting.
export function insertColumn(doc:NotebookDoc,db:Database,c:Column,near:string|null=null,after=true):void{
  const index=db.columns.findIndex(col=>col.id===near)
  for(const view of allViews(doc,db)){
    const current=view.columnOrder
    if(!current)continue
    const order=[...current,...db.columns.map(k=>k.id).filter(id=>!current.includes(id))]
    const at=near===null?-1:order.indexOf(near)
    order.splice(at<0?order.length:at+Number(after),0,c.id)
    view.columnOrder=order
  }
  db.columns.splice(index<0?db.columns.length:index+Number(after),0,c)
  invalidateDB(db,doc)
}
export function moveTo<T>(arr:T[],from:T,to:T|null|undefined,after=false){
  const i=arr.indexOf(from)
  if(i<0||from===to)return
  arr.splice(i,1)
  const j=to==null?-1:arr.indexOf(to)
  arr.splice(j<0?arr.length:j+Number(after),0,from)
}
// Preserve surrounding prose, grid positions and comment anchors when
// rearranging page links within the same parent.
function copySlotKey<K extends keyof LayoutSlot>(result:LayoutSlot,slot:LayoutSlot|null|undefined,key:K){
  if(slot&&Object.hasOwn(slot,key))result[key]=slot[key]
  else delete result[key]
}
function atPageSlot<T extends Pick<Block,'id'>>(link:T,slot?:LayoutSlot|null):T&LayoutSlot{
  const result:T&LayoutSlot={...link}
  for(const key of ['columns','side','depth','columnRatio','columnCount','columnWidths','columnPath'] as const)copySlotKey(result,slot,key)
  return result
}
export function movePage(doc:NotebookDoc,p:Page,to:string|null,sibling:string|null=null,after=false):boolean{
  if(!p||doc.pages[p.id]!==p||p.db||p.trash||p.locked)return false
  const old=p.parent?doc.pages[p.parent]:undefined,dest=to?doc.pages[to]:undefined,target=sibling?doc.pages[sibling]:undefined
  if(old?.locked||to&&(!dest||dest.database||dest.locked||trashed(doc,dest)||ancestors(doc,to).some(a=>a.id===p.id)))return false
  if(sibling&&(!target||target.id===p.id||target.db||target.trash||(target.parent||null)!==(to||null)))return false
  const same=(p.parent||null)===(to||null)
  const link=old?.blocks.find(b=>b.type==='page'&&b.page===p.id)
  let placed=false
  if(same){
    const peers=children(doc,to||null)
    const index=peers.findIndex(x=>x.id===p.id)
    if(index>=0&&(sibling?peers[index+(after?-1:1)]?.id===sibling:index===peers.length-1))return true
    if(old&&link){
      const links=old.blocks.filter(b=>b.type==='page'&&b.page&&doc.pages[b.page]?.parent===to)
      const neighbor=sibling?links.find(b=>b.page===sibling):null
      if(!sibling||neighbor){
        const slots=new Set(links)
        moveTo(links,link,neighbor,after)
        let cursor=0
        old.blocks=old.blocks.map(b=>slots.has(b)?atPageSlot(links[cursor++],b):b)
        placed=true
      }
    }
  }
  if(!placed){
    if(old){
      old.blocks=old.blocks.filter(b=>!(b.type==='page'&&b.page===p.id))
      normalizeColumnGroups(old.blocks)
    }
    p.parent=to||null
    if(dest){
      const a=dest.blocks,i=sibling?a.findIndex(b=>b.type==='page'&&b.page===sibling):-1
      const slot=i<0?null:a[i]
      const at=i<0?a.length:after?blockSubtreeEnd(a,i):i
      const moved=link&&!a.some(b=>b.id===link.id)?link:block('page','',{page:p.id})
      a.splice(at,0,atPageSlot(moved,slot))
    }
  }
  const ids=Object.keys(doc.pages)
  moveTo(ids,p.id,sibling,after)
  doc.pages=Object.fromEntries(ids.map(k=>[k,doc.pages[k]]))
  return true
}
export function canMergeBlocks(a:Block|null|undefined,b:Block|null|undefined,richTypes:readonly string[]):boolean{
  if(!a||!b)return false
  if(!richTypes.includes(a.type)||!richTypes.includes(b.type))return false
  if((a.type==='code')!==(b.type==='code'))return false
  return sameLane(a,b)
}
export function normalizeColumnGroups(blocks:Block[],ratios:Map<GroupId,number>=new Map()):void{
  normalizeLanes(blocks)
  const assigned=new Set<GroupId>()
  for(const b of blocks)if(b.columns&&!b.columnWidths&&!assigned.has(b.columns)){
    const ratio=ratios.get(b.columns)
    if(ratio!=null){b.columnRatio=ratio;assigned.add(b.columns)}
  }
}
export const sameBlockSlot=(a:LayoutSlot|null|undefined,b:LayoutSlot|null|undefined)=>!!a&&!!b&&sameLane(a,b)

export function blockSubtreeEnd(blocks:Block[],start:number){
  const root=blocks[start]
  if(!root)return start
  let end=start+1
  while(end<blocks.length&&sameBlockSlot(root,blocks[end])&&(blocks[end].depth||0)>(root.depth||0))end++
  return end
}

export function canIndentTrees(blocks:Block[],tree:Block[],by:-1|1):boolean{
  if(!tree.length)return false
  const selection=new Set(tree)
  // A range can start in one column and continue into the next. Validate
  // every run before moving anything, including descendants at the depth limit.
  for(let i=0;i<blocks.length;i++){
    const b=blocks[i]
    if(!selection.has(b))continue
    const depth=b.depth||0,prev=blocks[i-1]
    if(by<0){if(depth===0)return false;continue}
    if(depth>=8||!sameBlockSlot(b,prev))return false
    if(!selection.has(prev)&&depth>(prev.depth||0))return false
  }
  return true
}
export function indentTrees(blocks:Block[],tree:Block[],by:-1|1):boolean{
  if(!canIndentTrees(blocks,tree,by))return false
  for(const b of tree)b.depth=(b.depth||0)+by
  return true
}

type MoveUnit={start:number;end:number;depth:number;group:boolean;whole:boolean;touched:boolean;fixed:boolean}

function shiftUnits(blocks:Block[],roots:Block[],direction:-1|1,wholeGroups:boolean):boolean{
  const n=blocks.length
  if(n<2||!roots.length)return false
  const selected=new Set(roots)
  const ends=new Uint32Array(n)
  // Jump over already measured children. Each direct child is visited once.
  for(let i=n-1;i>=0;i--){
    const b=blocks[i],depth=b.depth||0
    let end=i+1
    while(end<n&&sameBlockSlot(b,blocks[end])&&(blocks[end].depth||0)>depth)end=ends[end]
    ends[i]=end
  }
  // Count covered blocks, including hidden descendants, in each interval.
  const covered=new Uint32Array(n+1)
  let until=0
  for(let i=0;i<n;i++){
    if(selected.has(blocks[i]))until=Math.max(until,ends[i])
    covered[i+1]=covered[i]+Number(i<until)
  }
  if(!covered[n])return false

  let moved=false
  const result:Block[]=[]
  function emit(lo:number,hi:number,outer:boolean){
    const units:MoveUnit[]=[]
    for(let i=lo;i<hi;){
      const b=blocks[i],group=outer&&!!b.columns
      let end=ends[i]
      if(group)while(end<hi&&blocks[end].columns===b.columns)end++
      const count=covered[end]-covered[i]
      // On legacy pages an indented paragraph can begin immediately after
      // a grid. Keep that boundary in place so it cannot acquire a parent.
      const fixed=group&&end<n&&!blocks[end].columns&&(blocks[end].depth||0)>0
      units.push({start:i,end,depth:group?0:(b.depth||0),group,
        whole:count===end-i&&(!group||wholeGroups),touched:count>0,fixed})
      i=end
    }
    // Swap only siblings. A partially selected neighbor cannot be crossed:
    // that would reverse the relative order of selected descendants.
    for(let i=direction<0?1:units.length-2;i>=0&&i<units.length;i-=direction){
      const a=units[i],b=units[i+direction]
      if(!a.whole||b.touched||a.fixed||b.fixed||a.depth!==b.depth)continue
      units[i]=b
      units[i+direction]=a
      moved=true
    }
    for(const u of units){
      if(!u.touched||u.whole){
        for(let i=u.start;i<u.end;i++)result.push(blocks[i])
      }else if(u.group){
        for(let i=u.start;i<u.end;){
          let end=i+1
          while(end<u.end&&sameBlockSlot(blocks[i],blocks[end]))end++
          emit(i,end,false)
          i=end
        }
      }else{
        result.push(blocks[u.start])
        emit(u.start+1,u.end,false)
      }
    }
  }
  emit(0,n,true)
  // Commit only the complete permutation. Avoid variadic splice limits.
  if(!moved||result.length!==n)return false
  for(let i=0;i<n;i++)blocks[i]=result[i]
  return true
}

export function shiftBlockSubtree(blocks:Block[],index:number,direction:-1|1):boolean{
  if(!Number.isInteger(index)||index<0||index>=blocks.length)return false
  return shiftUnits(blocks,[blocks[index]],direction,false)
}
export function shiftSelectedBlocks(blocks:Block[],roots:Block[],direction:-1|1):boolean{
  return shiftUnits(blocks,roots,direction,true)
}
export function splicePastedBlocks(target:Block, before: string, after: string, parsed: Block[], richTypes: string[]): Block[] {
  if(!parsed.length)return []
  const inlineMergeable=(x:Block)=>richTypes.includes(x.type)&&x.type!=='code'
  const out=[...parsed]
  let keptPrefix=false
  const toggle=target.type==='toggle'
  if(toggle){
    // A heading or divider starts a new block. Keep the toggle and its existing children.
    const head={...target,html:before}
    if(out[0].type==='text')head.html+=out.shift()?.html||''
    out.unshift(head)
    keptPrefix=true
  }else if(inlineMergeable(out[0])){
    out[0].html=before+(out[0].html||'')
    if(out[0].type==='text'&&target.type!=='text'){
      out[0].type=target.type
      if(target.type==='todo'&&target.checked)out[0].checked=true
      if(target.type==='callout'&&target.emoji)out[0].emoji=target.emoji
    }
    out[0].id=target.id
  }else if(before){
    out.unshift({...target,html:before})
    keptPrefix=true
  }else{
    out[0].id=target.id
  }
  if(after){
    const last=out[out.length-1]
    if(inlineMergeable(last))last.html=(last.html||'')+after
    // splitAt already returns sanitized HTML, just like the rich branch above.
    else out.push(block('text','',{html:after}))
  }
  // Rebase the first inserted row as a sibling of a closed toggle or a child of an open one.
  const base=(target.depth||0)+Number(toggle&&!target.closed)
  const indent=toggle?(out[1]?.depth||0):0
  for(let i=0;i<out.length;i++){
    const x=out[i]
    if(!(keptPrefix&&i===0))x.depth=clamp(base+Math.max(0,(x.depth||0)-indent),0,8)
    if(target.columns)inheritSlot(x,target)
  }
  return out
}
export function applyMultiDelta<T extends string|MediaRef>(existing:T[],added:T[]=[],removed:T[]=[]):T[]{
  const keyOf=(x:T)=>x&&typeof x==='object'?(x.asset||x.url||JSON.stringify(x)):x
  const drop=new Set(removed.map(keyOf))
  const out=(Array.isArray(existing)?existing:[]).filter(x=>!drop.has(keyOf(x)))
  const seen=new Set(out.map(keyOf))
  for(const item of added){
    const k=keyOf(item)
    if(!seen.has(k)){seen.add(k);out.push(item)}
  }
  return out
}
export function reorderList<T>(list: T[], source: T, target: T): boolean {
  if(source===target)return false
  const from=list.indexOf(source),to=list.indexOf(target)
  if(from<0||to<0||from===to)return false
  list.splice(from,1)
  list.splice(list.indexOf(target),0,source)
  return true
}
const HTML_ENTITY_RE=/&(?:#x27|#39|nbsp|amp|lt|gt|quot);/gi
const HTML_ENTITIES:Record<string,string>={'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'",'&#x27;':"'"}
export function stripHtmlToText(html:unknown): string {
  if(!html)return ''
  const s=typeof html==='string'?html:String(html)
  if(!s.includes('<')&&!s.includes('&'))return s
  const noTags=s.includes('<')?s.replace(/<\/?(?:br|div|p|li|tr|td|th|h[1-6])\b[^>]*>/gi,' ').replace(/<[^>]*>/g,''):s
  return noTags.includes('&')?noTags.replace(HTML_ENTITY_RE,m=>HTML_ENTITIES[m.toLowerCase()]??m):noTags
}
function searchableBlock(doc:NotebookDoc,b:Block):string{
  const visible=(text:string='')=>stripHtmlToText(text.includes('data-ref')?
    text.replace(/<a\b[^>]*?\sdata-ref=["']([\w-]+)["'][^>]*>[\s\S]*?<\/a>/gi,(_,id)=>{
      const target=doc.pages[id]
      return target&&!trashed(doc,target)?escapeText(target.title||'未命名'):''
    }):text)
  const html=visible(b.html)
  if(!b.caption&&!b.name&&!b.url&&!b.cells&&!b.media?.name&&!b.db)return html
  return [html,b.caption,b.name,b.url,b.cells?.flat().map(visible).join(' '),
    b.media?.name,b.db&&doc.dbs[b.db]?.title].filter(Boolean).join(' ')
}
const normalizeSearch=(s:string)=>s.replace(/\s+/g,' ').trim()
export function pageSearchText(doc:NotebookDoc,p:Page):string{
  const blocks=p.blocks||[]
  if(!p.db&&blocks.length===1)return normalizeSearch(searchableBlock(doc,blocks[0]))
  const fields:string[]=[]
  for(const b of blocks){
    const value=searchableBlock(doc,b)
    if(value)fields.push(value)
  }
  if(p.db)for(const c of doc.dbs[p.db]?.columns||[]){
    const v=display(doc,p,c)
    if(v)fields.push(v)
  }
  return normalizeSearch(fields.join(' '))
}
// Resolve the starting block only when opening a current, visible hit. Looking it
// up in the live page handles reordered blocks and a query spanning two blocks.
// Derived record properties belong to the page and have no block address.
export function searchTarget(doc:NotebookDoc,p:Page,term:string):{block?:string}|null{
  const q=term.toLowerCase()
  if(!q)return {}
  const at=pageSearchText(doc,p).toLowerCase().indexOf(q)
  if(at<0)return null
  let start=0
  for(const b of p.blocks||[]){
    const field=normalizeSearch(searchableBlock(doc,b))
    if(!field)continue
    const end=start+field.toLowerCase().length
    if(at<end)return {block:b.id}
    start=end+1
  }
  return {}
}
// Selected roots include hidden children in their own column only.
export function blockTrees(blocks:readonly Block[],roots:readonly Block[]){
  const selected=new Set(roots)
  let anchor:Block|null=null,depth:number|null=null
  return blocks.filter(b=>{
    const level=b.depth||0
    if(depth!==null&&level>depth&&sameBlockSlot(anchor,b))return true
    if(selected.has(b)){anchor=b;depth=level;return true}
    anchor=null;depth=null
    return false
  })
}

// Resolve incoming links after the complete selection has been removed. A
// reference to a row or nested page must also keep its containing object live.
type Owner=string|null|false
function liveTargets(doc:NotebookDoc,children:ReadonlySet<string>,databases:ReadonlySet<string>,
  chosen:ReadonlySet<Block>,host='',protect=false,referrers:Set<string>|null=null){
  const edges=new Map<string|null,Set<string>>()
  let origin=''
  function owner(id:string|null|undefined,incoming=false):Owner{
    const seen=new Set<string>()
    while(id&&doc.pages[id]&&!seen.has(id)){
      seen.add(id)
      const target=doc.pages[id]
      if(id===host)return false
      if(target.trash&&!(protect&&incoming))return false
      if(children.has(id))return 'p:'+id
      if(target.db&&databases.has(target.db))return 'd:'+target.db
      id=target.parent
    }
    return null
  }
  const dbOwner=(id:string)=>databases.has(id)?'d:'+id:owner(doc.dbs[id]?.page)
  function ref(src:Owner,dst:Owner){
    if(!dst||src===false||src===dst)return
    if(src===null&&origin)referrers?.add(origin)
    const targets=edges.get(src)
    if(targets)targets.add(dst)
    else edges.set(src,new Set([dst]))
  }
  function links(src:Owner,value:unknown){
    if(Array.isArray(value))for(const part of value)links(src,part)
    else if(typeof value==='string'){
      for(const m of value.matchAll(/(?:#\/|data-ref\s*=\s*["'])([a-zA-Z0-9_-]+)/g))ref(src,owner(m[1],true))
    }
  }
  for(const id of [doc.home,...(doc.favorites||[])])ref(null,owner(id,true))
  // An external route to an inner database also keeps the page or database
  // containing its host alive. An unrelated host cannot keep an orphan alive.
  for(const id of databases)ref('d:'+id,owner(doc.dbs[id]?.page,true))
  for(const page of Object.values(doc.pages)){
    const src=owner(page.id)
    if(src===false)continue
    origin=page.id
    for(const b of page.blocks){
      if(chosen.has(b))continue
      if(b.page)ref(src,owner(b.page,true))
      if(b.db)ref(src,dbOwner(b.db))
      for(const k of ['html','cells','url','href'] as const)links(src,b[k])
    }
    for(const c of page.db?doc.dbs[page.db]?.columns||[]:[]){
      const value=page.props?.[c.id]
      if(c.type==='relation'&&Array.isArray(value))for(const id of value)ref(src,owner(id,true))
      else links(src,value)
    }
  }
  for(const db of Object.values(doc.dbs))if(!db.trash){
    origin=db.page
    for(const c of db.columns)if(c.type==='relation'&&c.target)ref(dbOwner(db.id),dbOwner(c.target))
  }
  const live=new Set<string|null>([null])
  for(const src of live)for(const dst of edges.get(src)||[])live.add(dst)
  return live
}

// An inline table can outlive its original block while a linked view, a
// relation or even a single record link remains usable from another page.
function detachedTables(doc: NotebookDoc){
  const byHost=new Map<string,Set<string|undefined>>()
  const ids=new Set<string>()
  for(const db of Object.values(doc.dbs)){
    const p=doc.pages[db.page]
    if(!p||p.database||db.trash||trashed(doc,p))continue
    let blocks=byHost.get(p.id)
    if(!blocks){
      blocks=new Set(p.blocks.filter(b=>b.type==='database'&&!b.linked).map(b=>b.db))
      byHost.set(p.id,blocks)
    }
    if(!blocks.has(db.id))ids.add(db.id)
  }
  return ids
}

export function referencedTables(doc:NotebookDoc,host:Page|null,table:Database|null=null,referrers:Set<string>|null=null){
  if(!host&&!table)return []
  const hostId=table?'':host?.id||''
  const candidates=Object.values(doc.dbs).filter(db=>
    table?db.id===table.id||ancestors(doc,db.page).some(p=>p.db===table.id):
      ancestors(doc,db.page).some(p=>p.id===hostId))
  if(!candidates.length)return []
  const ids=new Set(candidates.map(d=>d.id))
  const live=liveTargets(doc,new Set(),ids,new Set(),hostId,true,referrers)
  return candidates.filter(d=>live.has('d:'+d.id))
}

export function blockRemoval(doc:NotebookDoc,p:Page,roots:readonly Block[]):Removal{
  const items=blockTrees(p.blocks,roots),chosen=new Set(items)
  const children=new Set<string>(),sources=new Map<string,DatabaseBlock>()
  for(const b of items){
    if(b.linked)continue
    if(b.type==='page'&&b.page&&doc.pages[b.page]?.parent===p.id&&!doc.pages[b.page].trash)children.add(b.page)
    if(b.type==='database'&&b.db&&doc.dbs[b.db]?.page===p.id&&!doc.dbs[b.db].trash)sources.set(b.db,b as DatabaseBlock)
  }
  const result:Removal={items,children:[],detached:[],sources:[],orphans:[]}
  if(!children.size&&!sources.size&&!items.some(b=>b.db||b.page||b.cells||
    [b.html,b.href,b.url].some(x=>typeof x==='string'&&(/#\/|data-ref/.test(x)))))return result
  const detached=detachedTables(doc)
  const databases=new Set([...sources.keys(),...detached])
  if(!children.size&&!databases.size)return result
  const live=liveTargets(doc,children,databases,chosen)
  result.children=[...children].filter(id=>!live.has('p:'+id)).map(id=>doc.pages[id])
  const remaining=new Set(p.blocks.filter(b=>!chosen.has(b)&&b.type==='page').map(b=>b.page))
  result.detached=[...children].filter(id=>live.has('p:'+id)&&!remaining.has(id)).map(id=>doc.pages[id])
  result.sources=[...sources.values()].filter(b=>!live.has('d:'+b.db))
  // Only collect a table that lost its last inbound path in this operation.
  // Existing unrelated orphans are not part of the deletion.
  const lost=[...detached].filter(id=>!live.has('d:'+id))
  if(lost.length){
    const earlier=liveTargets(doc,children,databases,new Set())
    result.orphans=lost.filter(id=>earlier.has('d:'+id)).map(id=>doc.dbs[id])
  }
  return result
}

// Only keep structural coordinates. Labels are not identities and may repeat.
function removedSlot(blocks:Block[],index:number){
  const b=blocks[index]
  if(!b)return
  const slot:RemovedSlot=atPageSlot({id:b.id},b),depth=b.depth||0
  for(let i=index-1;i>=0&&sameBlockSlot(b,blocks[i]);i--){
    const level=blocks[i].depth||0
    if(level<depth){slot.parent=blocks[i].id;break}
    if(level===depth&&!slot.prev)slot.prev=blocks[i].id
    if(!depth&&slot.prev)break
  }
  const next=blocks[blockSubtreeEnd(blocks,index)]
  if(sameBlockSlot(b,next)&&(next.depth||0)===depth)slot.next=next.id
  return slot
}
function restoreAtSlot(doc:NotebookDoc,blocks:Block[],source:Block,index:number|undefined,slot?:RemovedSlot){
  const node=atPageSlot(source,slot)
  if(blocks.some(b=>b.id===node.id))node.id=uid()
  const depth=node.depth||0
  function locate(id?:string){
    if(!id)return -1
    const i=blocks.findIndex(b=>b.id===id),b=blocks[i]
    if(!sameBlockSlot(node,b)||b.trash)return -1
    if(b.type==='page'&&(!b.page||trashed(doc,doc.pages[b.page])))return -1
    if(b.type==='database'){
      const db=b.db&&doc.dbs[b.db]
      if(!db||db.trash||trashed(doc,doc.pages[db.page]))return -1
    }
    return i
  }
  const parent=depth?locate(slot?.parent):-1
  let at=-1
  if(!depth||parent>=0&&(blocks[parent].depth||0)===depth-1){
    const end=parent<0?blocks.length:blockSubtreeEnd(blocks,parent)
    const sibling=(i:number)=>i>parent&&i<end&&(blocks[i].depth||0)===depth
    const next=locate(slot?.next),prev=locate(slot?.prev)
    if(sibling(next))at=next
    else if(sibling(prev))at=blockSubtreeEnd(blocks,prev)
    else if(parent>=0)at=end
  }
  if(at<0){
    // Old backups, a missing parent, or a vanished column cannot prove
    // a nested position. Never split another subtree or column grid.
    delete node.depth;clearSlot(node)
    at=index!==undefined&&Number.isInteger(index)&&index>=0?Math.min(index,blocks.length):blocks.length
    while(at<blocks.length&&((blocks[at].depth||0)>0||
      blocks[at].columns&&blocks[at].columns===blocks[at-1]?.columns))at++
  }
  blocks.splice(at,0,node)
}
export function trashPage(doc: NotebookDoc, p:Page|null|undefined){
  if(!p)return
  if(!p.db&&p.removedAt!=null){
    const blocks=p.parent?doc.pages[p.parent]?.blocks||[]:[]
    const index=blocks.findIndex(b=>b.type==='page'&&b.page===p.id&&!b.linked)
    if(index>=0){p.removedAt=index;p.removedSlot=removedSlot(blocks,index)}
  }
  p.trash=Date.now()
  if(p.db){
    const db=doc.dbs[p.db]
    if(db){
      if(p.template&&db.default===p.id)db.default=''
      invalidateDB(db,doc)
    }
  }
  for(const db of Object.values(doc.dbs))if(db.page===p.id||db.subitems)invalidateDB(db,doc)
}
export function blockingDatabase(doc:NotebookDoc,p:Page|null|undefined){
  if(!p)return null
  for(const parent of ancestors(doc,p.id)){
    const table=parent.db?doc.dbs[parent.db]:undefined
    if(table?.trash)return table
  }
  return null
}
// Restore only needs to edit a parent when its subpage block is missing.
export function restoreParent(doc:NotebookDoc,p:Page){
  const parent=!p.db&&p.parent&&doc.pages[p.parent]
  return parent&&!parent.blocks.some(b=>b.type==='page'&&b.page===p.id)?parent:undefined
}
// A single reverse slot may be claimed while a record or any ancestor is away.
function reconcileRestoredLinks(doc:NotebookDoc,roots:Set<string>){
  if(!roots.size)return
  for(const db of Object.values(doc.dbs)){
    if(db.trash)continue
    const links=db.columns.filter(c=>c.type==='relation'&&c.mirror&&c.target&&column(doc.dbs[c.target],c.mirror)?.single)
    if(!links.length)continue
    for(const id of db.order){
      const record=doc.pages[id]
      if(!record||record.template||record.trash||!links.some(c=>Array.isArray(record.props[c.id])))continue
      const path=ancestors(doc,id)
      if(path.some(a=>a.trash)||!path.some(a=>roots.has(a.id)))continue
      for(const c of links){
        const ids=record.props[c.id]
        if(Array.isArray(ids))record.props[c.id]=ids.filter(key=>!mirrorOccupied(doc,c,key,id))
      }
    }
  }
}
export function restorePage(doc:NotebookDoc,p:Page|null|undefined){
  if(!p||doc.pages[p.id]!==p||blockingDatabase(doc,p))return false
  const roots=new Set<string>()
  for(const a of ancestors(doc,p.id)){
    if(a.trash)roots.add(a.id)
    delete a.trash
    const parent=restoreParent(doc,a)
    if(parent){
      const link=block('page','',{page:a.id})
      if(a.removedSlot?.id)link.id=a.removedSlot.id
      restoreAtSlot(doc,parent.blocks,link,a.removedAt,a.removedSlot)
    }
    delete a.removedAt;delete a.removedSlot
    if(a.db&&doc.dbs[a.db])invalidateDatabaseIndex(doc.dbs[a.db])
  }
  reconcileRestoredLinks(doc,roots)
  for(const db of Object.values(doc.dbs))invalidateDB(db)
  return true
}
export function trashDatabase(doc:NotebookDoc,p:Page,b:Block){
  const db=b.db&&doc.dbs[b.db]
  if(!db||b.linked||db.page!==p.id)return
  invalidateDB(db,doc)
  db.trash=Date.now()
  const index=p.blocks.indexOf(b)
  db.removed={block:clone(b),index,slot:removedSlot(p.blocks,index),rows:[]}
  for(const id of [...db.order,...db.templates]){
    const record=doc.pages[id]
    if(record&&!record.trash){record.trash=db.trash;db.removed.rows.push(id)}
  }
}
export function trashDetachedTable(doc:NotebookDoc,db:Database){
  const host=doc.pages[db.page]
  if(!host||host.database||db.trash||sourceBlock(doc,db))return
  // The old source block really was removed. Restore a neutral view without
  // embedding another page's view settings in the shared database.
  trashDatabase(doc,host,block('database','',{db:db.id,views:[newView()]}))
}
export function restoreDatabase(doc:NotebookDoc,db:Database){
  const p=doc.pages[db.page]
  if(!p||doc.dbs[db.id]!==db||!db.removed||!restorePage(doc,p))return false
  const {block:source,index,rows,slot}=db.removed
  if(!sourceBlock(doc,db)){
    const restored=clone(source)
    if(restored.linked)delete restored.linked
    restoreAtSlot(doc,p.blocks,restored,index,slot)
  }
  for(const id of rows||[]){
    const record=doc.pages[id]
    if(record?.db===db.id&&record.trash===db.trash)delete record.trash
  }
  delete db.trash;delete db.removed
  reconcileRestoredLinks(doc,new Set(rows))
  invalidateDB(db,doc)
  return true
}
type CanCleanReference=(page:Page,column?:Column)=>boolean
function removeReferences(page:Page,refers:(b:Block)=>boolean){
  page.blocks=page.blocks.filter(b=>!refers(b))
  normalizeColumnGroups(page.blocks)
  if(!page.database&&!page.blocks.length)page.blocks.push(block())
}
export function purgePage(doc:NotebookDoc,p:Page|null|undefined,seen=new Set<string>(),canClean?:CanCleanReference):void{
  if(!p||seen.has(p.id))return
  seen.add(p.id)
  for(const child of Object.values(doc.pages))if(child.parent===p.id)purgePage(doc,child,seen,canClean)
  const db=p.db&&doc.dbs[p.db]
  if(db){
    for(const k of ['templates','order'] as const)db[k]=db[k].filter(id=>id!==p.id)
    if(db.default===p.id)db.default=''
  }
  for(const db of Object.values(doc.dbs))if(db.page===p.id)delete doc.dbs[db.id]
  // A team member may own the target but only be able to read its referrers.
  // Leave those pages untouched. The server omits links to purged records.
  const refers=(b:Block)=>b.type==='page'&&b.page===p.id
  const changed=new Set<Database>()
  for(const other of Object.values(doc.pages)){
    if(other.blocks.some(refers)&&(!canClean||canClean(other)))removeReferences(other,refers)
    const source=other.db&&doc.dbs[other.db]
    if(!source)continue
    for(const c of source.columns){
      if(c.type!=='relation')continue
      const links=other.props[c.id]
      if(!Array.isArray(links)||!links.includes(p.id)||canClean&&!canClean(other,c))continue
      other.props[c.id]=links.filter(id=>id!==p.id)
      changed.add(source)
    }
  }
  for(const affected of changed)invalidateDB(affected,doc)
  doc.favorites=doc.favorites.filter(id=>id!==p.id)
  if(doc.home===p.id)doc.home=null
  if(db)invalidateDB(db,doc)
  delete doc.pages[p.id]
}
export function purgeDatabase(doc:NotebookDoc,db:Database,canClean?:CanCleanReference):void{
  if(!db||!doc.dbs[db.id])return
  invalidateDB(db,doc)
  const ids=new Set([...(db.order||[]),...(db.templates||[]),...(db.removed?.rows||[])])
  const removed=new Set<string>()
  for(const id of ids){
    const record=doc.pages[id]
    if(record)purgePage(doc,record,removed,canClean)
  }
  const refers=(b:Block)=>b.type==='database'&&b.db===db.id
  for(const other of Object.values(doc.pages)){
    if(other.blocks.some(refers)&&(!canClean||canClean(other)))removeReferences(other,refers)
  }
  delete doc.dbs[db.id]
}
// A projected label carries a slot number known only to its original
// block. Copies keep the visible label as text, never the private slot.
export const visibleLabel=(html:string)=>typeof html==='string'&&html.includes('data-bl-private')?
  html.replace(/<span\b[^>]*\sdata-bl-private=["']\d+["'][^>]*>([^<]*)<\/span>/gi,'$1'):html

// Copy one graph per action so references between multiple selected roots,
// views, records and their children resolve within the same copy.
function copyGraph(doc: NotebookDoc, withChildren: boolean, fromTemplate=false,access?:NewRecordAccess){
  const prepare=prepareNewRecords(access)
  const mapping=new Map<string,string>(),dbmap=new Map<string,string>(),copiedDbs=new Set<string>(),made:Page[]=[]
  function copy(original:Page,override:Partial<Page>):Page{
    access?.requireBody?.(original.id)
    const p={...clone(original),id:uid(),updated:Date.now(),created:Date.now(),...override}
    delete p.trash
    if(fromTemplate)delete p.comments
    made.push(p);mapping.set(original.id,p.id);doc.pages[p.id]=p
    if(p.db){
      const db=doc.dbs[p.db]
      prepare?.(db,p.props)
      if(p.template)db.templates.push(p.id)
      else{p.num=++db.seq;db.order.push(p.id)}
      if(withChildren&&db.subitems&&!p.template&&p.db===original.db){
        const nested=db.order.map(id=>doc.pages[id]).filter(x=>x&&x.parent===original.id&&!x.trash&&!mapping.has(x.id))
        for(const child of nested)copy(child,{parent:p.id})
      }
    }
    copyContents(original.id,p.id,p.blocks,'')
    return p
  }
  function copyContents(sourceId:string,parent:string,blocks:Block[],suffix:string){
    for(const b of blocks){
      b.id=uid()
      if(b.html)b.html=visibleLabel(b.html)
      if(b.type==='table'&&b.cells)b.cells=b.cells.map(row=>row.map(visibleLabel))
      if(b.type==='page'&&b.page&&doc.pages[b.page]&&withChildren&&!mapping.has(b.page)){
        const child=doc.pages[b.page]
        if(child.parent===sourceId&&!child.trash)b.page=copy(child,{parent}).id
      }
      if(b.type==='database'){
        b.views?.forEach(v=>v.id=uid())
        const src=b.db&&doc.dbs[b.db]
        if(src&&!b.linked&&src.page===sourceId&&!dbmap.has(src.id)){
          const db:Database={...clone(src),id:uid(),page:parent,order:[],templates:[],seq:0}
          if(suffix)db.title+=suffix
          delete db.removed
          dbmap.set(src.id,db.id);doc.dbs[db.id]=db;b.db=db.id
          for(const id of [...src.order,...src.templates]){
            const r=doc.pages[id]
            if(!trashed(doc,r)&&!mapping.has(id))copy(r,{db:db.id,parent})
          }
        }
      }
    }
  }
  // Restrict rewriting to local page link attributes. Leave ordinary text,
  // code, and remote URLs containing the same ID unchanged.
  const remapLinks=(html:string)=>html.replace(/<a\b[^>]*>/gi,tag=>
    tag.replace(/(\s(?:href\s*=\s*["']#\/|data-ref\s*=\s*["']))([\w-]+)(?=["'])/gi,
      (_,prefix,id)=>prefix+(mapping.get(id)||id)))
  function remap(blocks:Block[]){
    for(const b of blocks){
      if(mapping.size){
        if(typeof b.html==='string'&&b.html.includes('<'))b.html=remapLinks(b.html)
        if(b.type==='table'&&Array.isArray(b.cells)){
          for(const cells of b.cells)if(Array.isArray(cells)){
            for(let i=0;i<cells.length;i++)if(typeof cells[i]==='string'&&cells[i].includes('<'))cells[i]=remapLinks(cells[i])
          }
        }
      }
      if(b.page&&mapping.has(b.page))b.page=mapping.get(b.page)
      if(b.db&&dbmap.has(b.db))b.db=dbmap.get(b.db)
      if(b.type!=='database'||!b.db||!copiedDbs.has(b.db))continue
      const db=doc.dbs[b.db]
      for(const view of b.views||[]){
        for(const rule of [...filterLeaves(view.filters||[]),...filterLeaves(view.colors||[])]){
          const c=column(db,rule.col)
          if(c?.type!=='relation'||!c.target||!copiedDbs.has(c.target))continue
          const mapValue=(id:unknown)=>typeof id==='string'?mapping.get(id)||id:id
          rule.value=Array.isArray(rule.value)?rule.value.map(mapValue):mapValue(rule.value)
        }
      }
    }
  }
  function finish(){
    for(const [old,id] of mapping){
      const p=doc.pages[old],parent=p.parent?doc.pages[p.parent]:undefined
      if(p.db&&parent?.db===p.db)doc.pages[id].parent=mapping.get(parent.id)??doc.pages[id].parent
    }
    for(const id of dbmap.values()){
      copiedDbs.add(id)
      const db=doc.dbs[id]
      if(db.default){
        const template=mapping.get(db.default)
        db.default=template&&db.templates.includes(template)?template:''
      }
      for(const c of db.columns){
        if(c.target&&dbmap.has(c.target))c.target=dbmap.get(c.target)
        else if(c.type==='relation')delete c.mirror
      }
    }
    for(const p of made){
      remap(p.blocks)
      for(const c of p.db?doc.dbs[p.db]?.columns||[]:[]){
        const ids=p.props[c.id]
        if(c.type!=='relation'||!Array.isArray(ids))continue
        // A deleted target was skipped. Do not point the new database back into its source.
        const values=ids.map((id:string)=>mapping.get(id)||id).filter(id=>activeRelationTarget(doc,c,id))
        if(values.length)p.props[c.id]=values
        else delete p.props[c.id]
        if(!c.mirror||!c.target||p.template||!p.db||copiedDbs.has(p.db))continue
        // Copies inside the same database are new records on the reverse side too.
        const dest=doc.dbs[c.target],back=column(dest,c.mirror)
        const links=values.filter(id=>{
          const target=doc.pages[id]
          return back?.type==='relation'&&!target.locked&&!mirrorOccupied(doc,c,id,p.id)&&
            (access?.canMirror?.(target,dest,back)??!doc.pages[dest.page]?.locked)
        })
        delete p.props[c.id]
        if(links.length)setCell(doc,p,c,links)
      }
    }
  }
  return {copy,copyContents,remap,finish}
}
export function copyPage(doc:NotebookDoc,source:Page,extra:Partial<Page>={},withChildren=true,access?:NewRecordAccess):Page{
  const graph=copyGraph(doc,withChildren,!!source.template,access)
  const result=graph.copy(source,extra)
  graph.finish()
  return result
}
function partialColumnGroups(blocks:Block[],selected:ReadonlySet<Block>){
  const partial=new Set<GroupId>()
  for(const b of blocks)if(b.columns&&!selected.has(b))partial.add(b.columns)
  return partial
}
export function remapLanes(b:Block,ids:Map<GroupId,string>){
  const id=(old:GroupId)=>{
    if(!ids.has(old))ids.set(old,uid())
    return ids.get(old)!
  }
  if(b.columns)b.columns=id(b.columns)
  if(b.columnPath)b.columnPath=b.columnPath.map(slot=>({...slot,id:id(slot.id)}))
}
// Insert each partial selection next to its siblings, never under a
// different parent. A complete grid instead gets a single new group ID.
export function duplicateTrees(doc:NotebookDoc,page:Page,tree:Block[],suffix:string,access?:NewRecordAccess){
  if(!tree.length)return []
  const selected=new Set(tree),partial=partialColumnGroups(page.blocks,selected)
  const groups=new Map<GroupId,string>(),copies=clone(tree)
  const graph=copyGraph(doc,true,false,access)
  graph.copyContents(page.id,page.id,copies,suffix)
  graph.finish()
  graph.remap(copies)
  const out:Block[]=[]
  let anchor:Block|null=null,first=0,next=0
  const flush=()=>{
    while(first<next)out.push(copies[first++])
    anchor=null
  }
  for(const b of page.blocks){
    const whole=b.columns&&!partial.has(b.columns)
    if(anchor&&(!selected.has(b)||(whole
      ?anchor.columns!==b.columns
      :!sameBlockSlot(anchor,b)||(b.depth||0)<(anchor.depth||0))))flush()
    out.push(b)
    if(!selected.has(b))continue
    if(!anchor)anchor=b
    if(whole)remapLanes(copies[next],groups)
    next++
  }
  flush()
  page.blocks=out
  return copies
}
export function extractTrees(page:Page,tree:Block[],destination?:Page){
  const selected=new Set(tree),partial=partialColumnGroups(page.blocks,selected)
  const existing=new Set<GroupId>()
  for(const b of destination?.blocks||[]){
    if(b.columns)existing.add(b.columns)
    for(const slot of b.columnPath||[])existing.add(slot.id)
  }
  const collisions=new Set<GroupId>()
  for(const b of tree)if(b.columns&&(existing.has(b.columns)||b.columnPath?.some(s=>existing.has(s.id))))collisions.add(b.columns)
  const remap=new Map<GroupId,string>()
  const ratios=new Map<GroupId,number>()
  let anchor:(LayoutSlot&{depth:number})|null=null
  for(const b of page.blocks){
    if(b.columns&&b.columnRatio!==undefined&&Number.isFinite(b.columnRatio)&&!ratios.has(b.columns))ratios.set(b.columns,b.columnRatio)
    if(!selected.has(b)){anchor=null;continue}
    const depth=b.depth||0
    if(!anchor||!sameBlockSlot(anchor,b)||depth<=anchor.depth)anchor={...slotOf(b),depth}
    b.depth=depth-anchor.depth
    if(b.columns&&partial.has(b.columns))clearSlot(b)
    else if(b.columns&&collisions.has(b.columns))remapLanes(b,remap)
  }
  page.blocks=page.blocks.filter(x=>!selected.has(x))
  normalizeColumnGroups(page.blocks,ratios)
  if(!page.blocks.length)page.blocks.push(block())
}
export function stringify(v:unknown):string{
  if(v==null)return ''
  if(Array.isArray(v))return v.map(stringify).join(', ')
  if(typeof v==='object'){
    if('start' in v&&v.start)return [v.start,'end' in v?v.end:''].filter(Boolean).join(' → ')
    return 'name' in v&&typeof v.name==='string'?v.name:''
  }
  return String(v)
}
export function calculate(values:readonly unknown[],mode='count'):unknown{
  return aggregateValues(values,mode)
}
// Only formula dependencies are hydrated. The property editor, filters
// and sync continue to exchange the original list of member IDs.
function formulaPeople(raw:unknown){
  if(!Array.isArray(raw))return []
  return raw.filter((id):id is string=>typeof id==='string').map(id=>{
    const person=globalThis.boundlessPerson?.(id)
    return personReference(id,person?.name||globalThis.boundlessName?.(id)||'成员',person?.email||'')
  })
}
const fastBudget={left:30000}
function readBoundDep(doc:NotebookDoc,p:CellRow,dep:Column,stack:FormulaStack|null,graph:FormulaDependencyGraph|null):unknown{
  const t=dep.type
  if(t==='number'){
    const v=p.props[dep.id]
    return v==null||v===''?0:v
  }
  if(t==='title')return p.title
  if(t==='check')return !!p.props[dep.id]
  if(t==='text'||t==='select'||t==='status'||t==='url'||t==='email'||t==='phone'||t==='date')return p.props[dep.id]??''
  if(t==='id')return (dep.prefix?dep.prefix+'-':'')+p.num
  if(t==='created'||t==='updated')return new Date(p[t]??NaN).toISOString()
  if(t==='formula'||t==='rollup')return value(doc,p,dep,stack,graph)
  if(t==='relation'){
    const ids=p.props[dep.id]
    if(!Array.isArray(ids)||!ids.length)return []
    const out:PageRef[]=[]
    for(let i=0;i<ids.length;i++){
      const r=doc.pages[ids[i]]
      if(r&&!trashed(doc,r))out.push(pageReference(r.id,r.title))
    }
    return out
  }
  const v=p.props[dep.id]
  if(t==='person')return formulaPeople(v)
  return v??(t==='multi'||t==='file'?[]:'')
}
export function value(doc:NotebookDoc,p:CellRow,c:Column|null|undefined,stack:FormulaStack|null=null,
  knownGraph:FormulaDependencyGraph|null=null):unknown{
  if(!c||!p)return ''
  const t=c.type
  if(t==='title')return p.title
  if(t==='number'||t==='text'||t==='select'||t==='status'||t==='url'||t==='email'||t==='phone'||t==='date')return p.props[c.id]??''
  if(t==='check')return !!p.props[c.id]
  if(t==='id')return (c.prefix?c.prefix+'-':'')+p.num
  if(t==='created'||t==='updated')return new Date(p[t]??NaN).toISOString()
  if(t==='formula'||t==='rollup'){
    const db=p.db?doc.dbs[p.db]:undefined
    const graph:FormulaDependencyGraph|null=knownGraph&&db&&(knownGraph.getColumnById(c.id)===c)?knownGraph:(db?getFormulaGraph(db):null)
    const useCache=db&&graph&&c===graph.getColumnById(c.id)
    const key=stack?p.id+':'+c.id:''
    if(stack&&(stack.has(key)||stack.size>=16))throw Error('检测到循环引用')
    if(useCache){
      const cycleMsg=graph.getCycleError(c.id)
      if(cycleMsg)throw Error(cycleMsg)
      const hit:{ok:boolean,value?:unknown,error?:string}|undefined=getCachedComputed(db,p.id,c.id,p.updated||0,graph)
      if(hit){
        if(hit.ok)return hit.value
        throw Error(hit.error)
      }
    }
    // Zero-allocation hot path for leaf bytecode formulas (no computed dependencies)
    if(t==='formula'&&useCache&&!stack){
      const plan=graph.getColumnPlan(c.id)
      if(plan&&plan.bytecode&&!plan.hasComputedDep){
        fastBudget.left=29999
        const depCols=plan.depCols
        const propNames=plan.bytecode.propNames
        try{
          const out=executeBytecode(plan.bytecode,idx=>{
            const dep=depCols[idx]
            if(!dep)throw Error('找不到属性 '+propNames[idx])
            return readBoundDep(doc,p,dep,null,graph)
          },fastBudget)
          setCachedComputed(db,p.id,c.id,p.updated||0,{ok:true,value:out},graph)
          return out
        }catch(err){
          setCachedComputed(db,p.id,c.id,p.updated||0,{ok:false,error:err instanceof Error?err.message:String(err)},graph)
          throw err
        }
      }
    }
    if(!stack)stack=new Set<string>()
    const entryKey=key||(p.id+':'+c.id)
    if(stack.has(entryKey)||stack.size>=16)throw Error('检测到循环引用')
    stack.budget??={left:30000}
    if(--stack.budget.left<0)throw Error('公式计算量过大')
    stack.add(entryKey)
    try{
      let out:unknown
      if(t==='formula'){
        const plan=useCache?graph.getColumnPlan(c.id):null
        if(plan&&plan.bytecode){
          const depCols=plan.depCols
          const propNames=plan.bytecode.propNames
          out=executeBytecode(plan.bytecode,idx=>{
            const dep=depCols[idx]
            if(!dep)throw Error('找不到属性 '+propNames[idx])
            return readBoundDep(doc,p,dep,stack,graph)
          },stack.budget)
        }else{
          const runner:FormulaRunner=plan?plan.runner:compileFormula(c.formula||'')
          out=runner((name,recordId)=>{
            const record=recordId?doc.pages[recordId]:p
            const recDb=record?.db?doc.dbs[record.db]:undefined
            const dep=recDb===db&&graph?graph.getColumnByName(name):recDb?.columns.find(x=>x.name===name)
            if(!dep)throw Error('找不到属性 '+name)
            const val=value(doc,record,dep,stack,recDb===db?graph:null)
            if(dep.type==='relation')return (Array.isArray(val)?val:[]).map((id:string)=>doc.pages[id]).filter(r=>r&&!trashed(doc,r)).map(r=>pageReference(r.id,r.title))
            if(dep.type==='person')return formulaPeople(val)
            if(dep.type==='number'&&empty(val))return 0
            return val
          },p.id,stack.budget)
        }
      }else{
        const rel=graph&&c.rel?graph.getColumnById(c.rel):column(db,c.rel)
        const dest=rel?.target?doc.dbs[rel.target]:undefined,prop=column(dest,c.prop)
        if(!rel||!dest||!prop)out=''
        else{
          const ids=p.props[rel.id]
          if(!Array.isArray(ids)||!ids.length)out=calculate([],c.aggregation||'count')
          else{
            const destPage=doc.pages[dest.page]
            const destAlive=Boolean(destPage&&!trashed(doc,destPage))
            const vals:unknown[]=[]
            for(let i=0;i<ids.length;i++){
              const x=doc.pages[ids[i]]
              if(!x||x.trash||x.template)continue
              if(x.parent===dest.page?!destAlive:trashed(doc,x))continue
              vals.push(value(doc,x,prop,stack,null))
            }
            out=calculate(vals,c.aggregation||'count')
            if(Array.isArray(out)){
              if(prop.type==='relation')out=out.map(id=>doc.pages[id]?.title||'')
              else if(prop.type==='person')out=out.map(id=>globalThis.boundlessName?.(id)||'成员')
            }
          }
        }
      }
      if(useCache)setCachedComputed(db,p.id,c.id,p.updated||0,{ok:true,value:out},graph)
      return out
    }catch(err){
      if(useCache&&stack.size<=1)setCachedComputed(db,p.id,c.id,p.updated||0,{ok:false,error:err instanceof Error?err.message:String(err)},graph)
      throw err
    }finally{stack.delete(entryKey)}
  }
  const v=p.props[c.id]
  if(t==='relation'&&Array.isArray(v))return v.filter(id=>{
    const target=doc.pages[id]
    return target&&!target.template&&!trashed(doc,target)
  })
  return v??(['multi','file','relation','person'].includes(t)?[]:'')
}
export function cell(doc:NotebookDoc,p:CellRow,c:Column|null|undefined):unknown{
  try{return value(doc,p,c)}catch(e){return '⚠ '+(e instanceof Error?e.message:String(e))}
}
export function display(doc:NotebookDoc,p:CellRow,c:Column|null|undefined):string{
  const v=cell(doc,p,c)
  if(c?.type==='person'&&Array.isArray(v))return v.map((id:string)=>globalThis.boundlessName?.(id)||id).join(', ')
  if(c?.type==='relation'&&Array.isArray(v))return v.map((id:string)=>doc.pages[id]?.title||'').join(', ')
  return stringify(v)
}
export function mirrorOccupied(doc:NotebookDoc,c:Column,id:string,source?:string){
  if(!c.mirror||!c.target||!column(doc.dbs[c.target],c.mirror)?.single)return false
  const links=doc.pages[id]?.props[c.mirror]
  return Array.isArray(links)&&links.some(other=>other!==source&&!doc.pages[other]?.template&&!trashed(doc,doc.pages[other]))
}
export function setCell(doc:NotebookDoc,p:Page,c:Column,v:unknown){
  if(!p||!c||readOnly.includes(c.type))return
  if(c.type==='title')p.title=stringify(v)
  else{
    if(c.type==='relation'&&Array.isArray(v)&&c.single&&v.length>1)return
    if(c.type==='relation'&&c.mirror&&!p.template){
      if(Array.isArray(v)&&v.some(id=>mirrorOccupied(doc,c,id,p.id)))return
      const prev=p.props[c.id],nextIds=new Set<string>(Array.isArray(v)?v:[])
      for(const id of new Set<string>([...(Array.isArray(prev)?prev:[]),...nextIds])){
        const target=doc.pages[id]
        if(!target)continue
        const single=!!c.target&&column(doc.dbs[c.target],c.mirror)?.single
        const linked=target.props[c.mirror]
        const next=new Set<string>(Array.isArray(linked)?linked.filter(key=>
          !doc.pages[key]?.template&&(!single||!nextIds.has(id)||!trashed(doc,doc.pages[key]))):[])
        if(nextIds.has(id)===next.has(p.id))continue
        if(nextIds.has(id))next.add(p.id);else next.delete(p.id)
        target.props[c.mirror]=[...next]
        target.updated=Date.now()
      }
    }
    if(empty(v)) delete p.props[c.id]
    else p.props[c.id]=v
  }
  p.updated=Date.now()
  if(p.db&&doc.dbs[p.db]){
    const db=doc.dbs[p.db]
    recordDirtyCell(db.id,p,c.id)
    const affected:Iterable<string>=invalidateFormulaRecord(db,p.id,c.id)
    invalidateRecordIndex(doc,db,p.id,[c.id,...affected],queryEvaluator,true)
    invalidateRelated(doc,db.id)
  }
  if(c.type==='relation'&&c.mirror&&c.target)invalidateDB(doc.dbs[c.target],doc)
}
// Some CSV and Markdown imports separate the day and time with a space.
// Preserve the source spelling on drag; only normalize for comparisons/UI.
export {clockPart}

export function crossesMidnight(start: string, end: string) {
  if (start.length <= 10 || end.length <= 10) return false
  const clock = (stamp: string) => {
    const suffix = clockPart(stamp)
    return Date.parse('2000-01-02' + suffix + (/(?:Z|[+-]\d\d:?\d\d)$/i.test(suffix) ? '' : 'Z'))
  }
  return clock(start) > clock(end)
}

export function reversedRange(start: string, end: string) {
  const a=start.slice(0,10), b=end.slice(0,10)
  return a === b ? crossesMidnight(start, end) : a > b
}

export function normalizeDateText(raw:unknown): string {
  return stringify(raw).trim().replace(
    /(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/g,
    (_, y, m, d, hh, mm) => `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}${hh?`T${hh.padStart(2,'0')}:${mm}`:''}`
  )
}
// Build the directory once for a whole column conversion. A display name
// shared by two people must not pick whichever account happens to come first.
export function personMatcher(people:readonly ChoicePerson[]=[]){
  const identifiers=new Map<string,string|null>(),names=new Map<string,string|null>()
  for(const person of Array.isArray(people)?people:[]){
    if(!person?.id)continue
    const id=assignablePerson(person)?person.id:null
    identifiers.set(person.id,id)
    if(!id)continue
    for(const alias of [person.name,person.email]){
      const key=String(alias||'').trim().toLowerCase()
      if(key)names.set(key,names.has(key)&&names.get(key)!==id?null:id)
    }
  }
  return (raw:unknown)=>{
    const s=stringify(raw).trim()
    const ids=new Set<string>()
    let unmatched=false
    for(const token of s.split(/[,，、;；\n]/).map(x=>x.trim()).filter(Boolean)){
      const id=identifiers.has(token)?identifiers.get(token):names.get(token.toLowerCase())
      if(id)ids.add(id)
      else unmatched=true
    }
    return {ids:[...ids],unmatched:unmatched||!!s&&!ids.size}
  }
}
export function parsePersonCell(raw:unknown,people:readonly ChoicePerson[]=[]):string[]{
  return personMatcher(people)(raw).ids
}
// Accept the currency labels produced by the Chinese and English table views.
// Keep signs and units at the edges so malformed numbers cannot be joined.
const currencyPrefix=/^([+-]?)\s*(?:(?:CN|JP)?[¥￥]|(?:US)?\$|€|£|CNY|RMB|JPY|USD|EUR|GBP)\s*/i
const decimalCell=/^([+-]?)((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?(\s*%)?$/i
function parseNumericCell(text:string){
  const value=text.replace(/[０-９．＋－％，＄]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-0xfee0)).replaceAll('−','-')
  const prefix=currencyPrefix.exec(value)
  const match=decimalCell.exec(prefix?value.slice(prefix[0].length):value)
  if(!match)return ''
  const [,sign,mantissa,exponent,percent]=match
  if(prefix&&(percent||prefix[1]&&sign))return ''
  // Shift the decimal exponent before rounding to a JS number (19.9% -> 0.199).
  const power=Number(exponent||0)-(percent?2:0)
  const n=Number((sign||prefix?.[1]||'')+mantissa.replaceAll(',','')+'e'+power)
  if(!Number.isFinite(n)||n===0&&/[1-9]/.test(mantissa))return ''
  return n===0?0:n
}
export function parseCell(doc:NotebookDoc,c:Pick<Column,'type'|'target'|'options'>,raw:unknown,
  {add=true,people=null}:{add?:boolean,people?:readonly ChoicePerson[]|null}={}):ParsedCell{
  const s=stringify(raw).trim()
  if(empty(s))return ['multi','relation','file','person'].includes(c.type)?[]:c.type==='check'?false:''
  if(c.type==='number')return parseNumericCell(s)
  if(c.type==='check')return /^(1|true|y|yes|x|✓|是|完成|已完成|已勾选|checked|✔|☑)$/i.test(s)
  if(c.type==='date'){
    const [start,end]=normalizeDateText(s).split(/\s*(?:→|～|至|\s-\s)\s*/).map(x=>x.replaceAll('/','-'))
    const fix=(x:string)=>{
      if(!x)return ''
      const m=x.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?$/)
      if(m){
        const [,y,mo,d,hh,mm]=m
        const hr=hh===undefined?0:+hh,min=mm===undefined?0:+mm
        const key=`${y}-${mo.padStart(2,'0')}-${d.padStart(2,'0')}`
        if(!validDay(key)||hr>23||min>59)return ''
        return key+(hh!==undefined?`T${hh.padStart(2,'0')}:${mm}`:'')
      }
      if(Number.isNaN(Date.parse(x)))return ''
      return dayKey(new Date(x))
    }
    const a=fix(start),b=fix(end)
    if(!a||!b)return a
    return reversedRange(a,b)?{start:b,end:a}:{start:a,end:b}
  }
  if(c.type==='relation'){
    const db=activeDatabase(doc,c.target)
    if(!db)return []
    const names=s.split(/[,，]/).map(t=>t.trim()).filter(Boolean)
    return [...new Set(names.map(name=>db.order.find(id=>{
      const p=doc.pages[id]
      return p&&(id===name||p.title===name)&&activeRelationTarget(doc,c,id)
    })).filter(id=>id!==undefined))]
  }
  if(c.type==='file')return []
  if(c.type==='person')return parsePersonCell(s,people||[])
  if(tagTypes.includes(c.type)){
    const values=Array.isArray(raw)?raw.filter((x):x is string=>typeof x==='string'):s.split(/[,，]/)
    const list=c.type==='multi'?[...new Set(values.map(x=>x.trim()).filter(Boolean))]:[s]
    if(add){
      const options=c.options??=[]
      for(const name of list)if(!options.some(o=>o.name===name))options.push({name,color:colors[(options.length+4)%colors.length]})
    }
    return c.type==='multi'?list:s
  }
  return stringify(raw)
}
export function renameOption(doc:NotebookDoc,db:Database,c:Column,old:string,next:string){
  if(!c.options)return false
  const item=c.options.find(o=>o.name===old)
  if(!item||old===next||c.options.some(o=>o.name===next))return false
  if(next)item.name=next
  else c.options=c.options.filter(o=>o!==item)
  for(const p of Object.values(doc.pages).filter(p=>p.db===db.id)){
    const v=p.props[c.id]
    if(c.type==='multi'&&Array.isArray(v))p.props[c.id]=v.map(x=>x===old?next:x).filter(Boolean)
    else if(v===old)p.props[c.id]=next
  }
  function update(rules:FilterRule[]):FilterRule[]{
    return rules.filter(rule=>{
      if(rule.filters){
        rule.filters=update(rule.filters)
        return rule.filters.length>0
      }
      if(rule.col!==c.id)return true
      if(Array.isArray(rule.value)&&rule.value.includes(old)){
        rule.value=rule.value.map(x=>x===old?next:x).filter(Boolean)
        return (rule.value as unknown[]).length>0
      }
      if(rule.value!==old)return true
      if(!next)return false
      rule.value=next
      return true
    })
  }
  for(const v of allViews(doc,db)){
    v.filters=update(v.filters||[])
    if(v.colors)v.colors=update(v.colors)
  }
  invalidateDB(db,doc)
  return true
}
export function setViewGroup(v:View,id:string){
  v.group=id
  if(!id||v.subGroup===id)delete v.subGroup
  v.collapsed=[]
}
export function reconcileViewColumn(v:View,id:string,type?:string){
  if(v.chartValue===id&&(!type||!['number','formula','rollup'].includes(type))){
    delete v.chartValue
    delete v.chartAgg
  }
  if(!type||type==='file'){
    if(v.group===id){delete v.group;delete v.subGroup}
    else if(v.subGroup===id)delete v.subGroup
  }
  if(v.date===id&&type!=='date')delete v.date
  if(v.preview===id&&type!=='file')delete v.preview
}
export function removeColumn(doc:NotebookDoc,db:Database,c:Column){
  if(c.type==='title')return
  db.columns=db.columns.filter(x=>x.id!==c.id)
  for(const p of Object.values(doc.pages))if(p.db===db.id)delete p.props[c.id]
  if(c.mirror&&c.target){
    const target=doc.dbs[c.target],other=column(target,c.mirror)
    if(other)delete other.mirror
  }
  for(const v of allViews(doc,db)){
    v.filters=pruneFilters(v.filters,c.id)
    v.sorts=(v.sorts||[]).filter(x=>x.col!==c.id)
    v.colors=v.colors?.filter(x=>x.col!==c.id)||[]
    v.hidden=(v.hidden||[]).filter(id=>id!==c.id)
    if(v.columnOrder)v.columnOrder=v.columnOrder.filter(id=>id!==c.id)
    for(const k of ['widths','wrap','calc'] as const)delete v[k]?.[c.id]
    if(v.freeze===c.id)delete v.freeze
    reconcileViewColumn(v,c.id)
  }
  invalidateDB(db,doc)
}
export const filterLeaves=(rules:FilterRule[]=[]):FilterRule[]=>rules.flatMap(x=>x.filters?filterLeaves(x.filters):[x])
export function pruneFilters(rules:FilterRule[]=[],id:string):FilterRule[]{
  const result:FilterRule[]=[]
  for(const f of rules){
    if(f.filters){
      const filters=pruneFilters(f.filters,id)
      if(filters.length)result.push({...f,filters})
    }else if(f.col!==id)result.push(f)
  }
  return result
}
export const unaryFilters=[...UNARY_FILTERS]
export const activeFilters=activeFilterNodes
const queryEvaluator={cell,display,trashed,
  mayMatchFormulaText:(db:Database,id:string,q:string)=>getFormulaGraph(db).mayMatchText(id,q)
}
const dirtyEdits=new Map<string,DirtyCells|'full'>()
function markDirtyFull(dbId:string){if(dbId)dirtyEdits.set(dbId,'full')}
function recordDirtyCell(dbId:string,p:Page,colId:string){
  const cur=dirtyEdits.get(dbId)
  if(cur==='full')return
  if(!cur){dirtyEdits.set(dbId,{rows:new Set([p]),cols:new Set([colId])});return}
  cur.rows.add(p);cur.cols.add(colId)
  if(cur.rows.size>64)dirtyEdits.set(dbId,'full')
}
export function consumeCellEdits(dbId:string){
  const cur=dirtyEdits.get(dbId)
  dirtyEdits.delete(dbId)
  return cur||null
}
function invalidateRelated(doc:NotebookDoc,id:string){
  for(const dependent of invalidateCrossDatabaseDependents(doc.dbs,id)){
    invalidateDatabaseIndex(doc.dbs[dependent])
    markDirtyFull(dependent)
  }
}
export function needsTableRefresh(id:string){return dirtyEdits.get(id)==='full'}
export function invalidateDB(db:Database|null|undefined,doc?:NotebookDoc|null):void{
  if(!db)return
  markDirtyFull(db.id)
  invalidateFormulaDatabase(db)
  invalidateDatabaseIndex(db)
  if(doc)invalidateRelated(doc,db.id)
}
export function matches(doc:NotebookDoc,p:CellRow,c:Column|null|undefined,f:FilterRule){
  if(!c)return false
  return evaluateFilterMatch(cell(doc,p,c),c,f)
}
export function query(doc:NotebookDoc,db:Database,v:View,search='',options:QueryOptions={}):Page[]{
  return queryDatabase(doc,db,v,queryEvaluator,{search,...options})
}
export function calculateColumn(doc:NotebookDoc,db:Database,rows:Page[],c:Column,mode='count'):unknown{
  return getTableIndex(db).aggregateColumn(doc,rows,c,mode,queryEvaluator)
}
export function getCachedColumnAggregate(db:Database,rows:Page[],c:Column,mode='count'):{hit:boolean,value:unknown}{
  return getTableIndex(db).getCachedAggregate(c.id,mode,rows.length)
}
export function setCachedColumnAggregate(db:Database,rows:Page[],c:Column,mode:string,val:unknown){
  getTableIndex(db).setCachedAggregate(c.id,mode,rows.length,val)
}
export function groupBy(doc:NotebookDoc,rows:Page[],c:Column|null|undefined,showEmpty=false):[string,Page[]][]{
  return groupRows(doc,rows,c,queryEvaluator,showEmpty)
}
export function groupByNested(doc:NotebookDoc,rows:Page[],c:Column|null|undefined,subCol?:Column|null,showEmpty=false):RowGroup[]{
  return groupRowsNested(doc,rows,c,subCol,queryEvaluator,showEmpty)
}
// Use the same calendar snapshot for both matching and inferring defaults.
function seedCalendar(){
  const now=new Date(),today=dayKey(now),dow=now.getDay()||7
  const month=(offset:number)=>dayKey(new Date(now.getFullYear(),now.getMonth()+offset,1,12))
  return {
    today,tomorrow:plusDays(1,now),yesterday:plusDays(-1,now),
    next7:plusDays(7,now),last7:plusDays(-7,now),
    weekStart:plusDays(1-dow,now),weekEnd:plusDays(7-dow,now),
    thisMonth:today.slice(0,7),lastMonth:month(-1).slice(0,7),nextMonth:month(1)
  }
}
function isDateRange(value:unknown):value is DateRange{
  return !!value&&typeof value==='object'&&'start' in value&&typeof value.start==='string'&&
    (!('end' in value)||value.end==null||typeof value.end==='string')
}
function seedDate(value:unknown,c:Column,rules:FilterRule[],days:ReturnType<typeof seedCalendar>){
  const accepts=(candidate:unknown)=>rules.every(r=>evaluateFilterMatch(candidate,c,r,days))
  if(accepts(value))return value
  let lo='',hi='',required=false,blank=false
  const excluded=new Set<string>()
  const bound=(value:unknown)=>{
    const key=String(value??'').toLowerCase()
    if(key==='today'||key==='tomorrow'||key==='yesterday')return days[key]
    return ISO_DAY.test(key)&&validDay(key)?key:''
  }
  for(const rule of rules){
    const {op}=rule
    if(op==='empty'){blank=true;continue}
    let start='',end=''
    if(op==='next7'){start=days.today;end=days.next7}
    else if(op==='last7'){start=days.last7;end=days.today}
    else if(op==='thisWeek'){start=days.weekStart;end=days.weekEnd}
    else if(op==='thisMonth'){start=days.thisMonth+'-01';end=plusDays(-1,days.nextMonth)}
    else if(op==='lastMonth'){start=days.lastMonth+'-01';end=plusDays(-1,days.thisMonth+'-01')}
    else if(op!=='notEmpty'){
      const key=bound(rule.value)
      if(!key&&(op!=='between'||!empty(rule.value)))return
      if(op==='neq'){excluded.add(key);continue}
      if(op==='between'){
        start=key;end=bound(rule.valueEnd)
        if(!end&&!empty(rule.valueEnd))return
      }else if(op==='eq')start=end=key
      else if(op==='gte')start=key
      else if(op==='lte')end=key
      else if(op==='gt')start=plusDays(1,key)
      else if(op==='lt')end=plusDays(-1,key)
      else return
    }
    required=true
    if(start&&(!lo||start>lo))lo=start
    if(end&&(!hi||end<hi))hi=end
  }
  if(!required)return ''
  if(blank||lo&&hi&&lo>hi)return
  const within=(d:string)=>d&&(!lo||lo<=d)&&(!hi||d<=hi)
  const from=within(days.today)?days.today:lo||hi
  // At most one excluded day is passed per step. Impossible rules leave
  // the template copy untouched, independent of the order of the filters.
  for(let i=0;i<=excluded.size;i++){
    for(const d of i?[plusDays(i,from),plusDays(-i,from)]:[from]){
      if(!within(d)||excluded.has(d))continue
      if(!accepts(d))return
      if(typeof value==='string'&&value[10]==='T')return d+value.slice(10)
      if(isDateRange(value)&&value.start){
        const moved={...value,start:d+value.start.slice(10)}
        if(value.end){
          const offset=(Date.parse(d)-Date.parse(value.start.slice(0,10)))/86400000
          const end=plusDays(offset,value.end.slice(0,10))
          if(!end)return d
          moved.end=end+value.end.slice(10)
        }
        if(accepts(moved))return moved
      }
      return d
    }
  }
}
// Group keys come from existing choices, not comma-delimited input.
export function groupValue(doc:NotebookDoc,c:Column,key:unknown){
  if(c.type==='multi'||c.type==='person')return key?[String(key)]:[]
  return parseCell(doc,c,key,{add:false})
}
export function seedForView(doc:NotebookDoc,db:Database,v:View,group?:string,day?:string,
  baseProps?:PageProps|null,title=''):PageProps{
  const hasBase=baseProps!=null
  const props:PageProps=hasBase?clone(baseProps):{}
  if(hasBase)statusDefaults(db,props)
  const cand={id:'',db:db.id,title,props}
  const clearVal=(c:Column)=>['multi','relation','file','person'].includes(c.type)?[]:c.type==='check'?false:''
  const excludedByCol=new Map<string, Set<string>>()
  const dateRules=new Map<Column,FilterRule[]>(),alternatives:FilterRule[]=[]
  let days:ReturnType<typeof seedCalendar>
  const matchesNode=(node:FilterRule): boolean => {
    if(node.filters){
      return node.logic==='or'?node.filters.some(matchesNode):node.filters.every(matchesNode)
    }
    const c=column(db,node.col)
    if(c?.type==='date')return evaluateFilterMatch(props[c.id],c,node,days??=seedCalendar())
    return !!c&&!readOnly.includes(c.type)&&matches(doc,cand,c,node)
  }
  function applyNode(node:FilterRule){
    if(node.filters){
      if(node.logic==='or'){
        // Try date alternatives after the mandatory bounds are known.
        if(node.filters.every(f=>!f.filters)&&node.filters.some(f=>column(db,f.col)?.type==='date')){
          alternatives.push(node)
          return
        }
        if(hasBase&&matchesNode(node))return
        if(node.filters[0])applyNode(node.filters[0])
        return
      }
      for(const child of node.filters)applyNode(child)
      return
    }
    const c=column(db,node.col)
    if(!c||readOnly.includes(c.type)||c.type==='title')return
    if(c.type==='date'){
      const rules=dateRules.get(c)
      if(rules)rules.push(node)
      else dateRules.set(c,[node])
      return
    }
    if(node.op==='checked'){props[c.id]=true;return}
    if(node.op==='unchecked'){
      if(!hasBase||props[c.id])props[c.id]=false
      return
    }
    if(node.op==='empty'){
      if(!hasBase||!empty(props[c.id])||c.type==='status')props[c.id]=clearVal(c)
      return
    }
    if(node.op==='excludes'&&['multi','relation','person'].includes(c.type)){
      const items=props[c.id]
      if(Array.isArray(items)){
        const drop=new Set([node.value].flat().map(x=>String(x).toLowerCase()))
        props[c.id]=items.filter(x=>!drop.has(String(x).toLowerCase()))
      }
      return
    }
    if(node.op==='neq'&&['status','select'].includes(c.type)){
      const excluded=excludedByCol.get(c.id)??new Set<string>()
      excluded.add(String(node.value).toLowerCase())
      excludedByCol.set(c.id,excluded)
      return
    }
    if(node.op==='eq'||node.op==='contains'&&['multi','relation','person'].includes(c.type)){
      if(hasBase&&matches(doc,cand,c,node))return
      const parsed=Array.isArray(node.value)&&(c.type==='person'||c.type==='multi')
        ?node.value.filter(Boolean)
        :groupValue(doc,c,node.value)
      const items=props[c.id]
      props[c.id]=Array.isArray(parsed)?[...new Set([...(Array.isArray(items)?items:[]),...parsed])]:parsed
    }
  }
  applyNode({logic:v.logic,filters:activeFilters(v.filters)})
  for(const [c,rules] of dateRules){
    const candidate=seedDate(props[c.id],c,rules,days??=seedCalendar())
    if(candidate!==undefined)props[c.id]=candidate
  }
  for(const node of alternatives){
    if(matchesNode(node))continue
    for(const child of node.filters||[]){
      const c=column(db,child.col)
      if(!c||readOnly.includes(c.type)||c.type==='title')continue
      if(c.type!=='date'){applyNode(child);break}
      const rules=[...(dateRules.get(c)||[]),child]
      const candidate=seedDate(props[c.id],c,rules,days??=seedCalendar())
      if(candidate===undefined)continue
      props[c.id]=candidate
      dateRules.set(c,rules)
      break
    }
  }
  for(const [colId,blocked] of excludedByCol){
    const c=column(db,colId)
    if(!c||!c.options?.length)continue
    const current=props[colId]??(c.type==='status'?c.options[0]?.name:'')
    if(current&&blocked.has(String(current).toLowerCase())){
      const allowed=c.options.find(o=>!blocked.has(o.name.toLowerCase()))
      props[colId]=allowed?allowed.name:''
    }
  }
  if(v.group&&group!==undefined){
    const c=column(db,v.group)
    if(c&&!readOnly.includes(c.type)&&c.type!=='title'){
      props[c.id]=groupValue(doc,c,group)
    }
  }
  if(day){
    const date=v.layout==='calendar'||v.layout==='timeline'?viewDateColumn(db,v):column(db,v.date)
    if(date?.type==='date')props[date.id]=day
  }
  return props
}
export function parseDelimited(text:string,delimiter=','){
  text=text.replace(/^\uFEFF/,'')
  const rows:string[][]=[];let line:string[]=[],cell='',quotes=false
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(ch==='"'&&quotes&&text[i+1]==='"'){cell+='"';i++}
    else if(ch==='"'&&(quotes||!cell))quotes=!quotes
    else if(ch===delimiter&&!quotes){line.push(cell);cell=''}
    else if((ch==='\r'||ch==='\n')&&!quotes){
      line.push(cell);rows.push(line);line=[];cell=''
      if(ch==='\r'&&text[i+1]==='\n')i++
    }else cell+=ch
  }
  if(quotes)throw Error('引号未闭合')
  if(line.length||cell||text.endsWith('""'))rows.push([...line,cell])
  return rows
}
export function delimited(rows:readonly (readonly unknown[])[],sep=',',safe=false){
  return rows.map(r=>r.map(cell=>{
    let s=stringify(cell)
    if(safe&&/^[\s]*[=+@\-\t\r]/.test(s)&&!/^[-+]\d+(\.\d+)?$/.test(s))s="'"+s
    return s.includes(sep)||/[\n\r"]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s
  }).join(sep)).join('\r\n')
}
export function inferType(values:readonly string[]){
  const v=values.filter(x=>x?.trim())
  if(!v.length)return 'text'
  if(v.every(x=>/^https?:\/\/[^\s]+$/i.test(x)))return 'url'
  if(v.every(x=>/^(true|false|是|否|yes|no|✓|☑|☐)$/i.test(x)))return 'check'
  if(v.every(x=>/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(normalizeDateText(x))))return 'date'
  if(v.every(x=>/^-?(0|[1-9]\d*)(\.\d+)?$/.test(x)&&x.length<16))return 'number'
  return 'text'
}
export function validateDoc(input:unknown):NotebookDoc{
  function bad():never{throw Error('工作区文件格式不正确')}
  const okId=(id:unknown)=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(id)&&!['__proto__','prototype','constructor'].includes(id)
  const validRules=(list:unknown,depth=0):boolean=>depth<=3&&Array.isArray(list)&&list.every(f=>f&&
    (f.filters?validRules(f.filters,depth+1):okId(f.col)&&typeof f.op==='string'))
  if(!input||typeof input!=='object'||!('schema' in input)||input.schema!==1||
    !('pages' in input)||!input.pages||typeof input.pages!=='object'||
    !('dbs' in input)||!input.dbs||typeof input.dbs!=='object'||
    !('favorites' in input)||!Array.isArray(input.favorites))bad()
  const doc=input as NotebookDoc
  for(const [id,p] of Object.entries(doc.pages)){
    if(!p||!okId(id)||p.id!==id||typeof p.title!=='string'||!Array.isArray(p.blocks)||!p.props)bad()
    for(const b of p.blocks){
      if(!b||!okId(b.id)||typeof b.type!=='string')bad()
      if(b.type==='database'){
        if(!Array.isArray(b.views)||!b.views.length)bad()
        for(const v of b.views)if(!v||!okId(v.id)||!has(layouts,v.layout)||!Array.isArray(v.hidden)||!validRules(v.filters)||!Array.isArray(v.sorts))bad()
      }
      if(b.type==='table'){
        const {cells,widths}=b
        if(!Array.isArray(cells)||!cells.length||!Array.isArray(widths)||!widths.length||
          !cells.every(row=>Array.isArray(row)&&row.length===widths.length&&row.every(v=>typeof v==='string')))bad()
        if(b.merges){if(!Array.isArray(b.merges))bad();spanIndex({cells,merges:b.merges})}
      }
    }
    if(p.parent&&ancestors(doc,p.parent).some(a=>a.id===p.id))bad()
  }
  for(const [id,db] of Object.entries(doc.dbs)){
    if(!db||!okId(id)||db.id!==id||!Array.isArray(db.order)||!Array.isArray(db.templates)||!Array.isArray(db.columns)||!db.columns.some(c=>c.type==='title'))bad()
    for(const c of db.columns)if(!c||!okId(c.id)||!has(types,c.type)||!Array.isArray(c.options)||typeof c.name!=='string')bad()
  }
  return doc
}
