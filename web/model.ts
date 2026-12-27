import type {NotebookDoc,Page,Database} from './types.js'
import {compileFormula,executeBytecode,pageReference,getFormulaGraph,getCachedComputed,setCachedComputed,invalidateFormulaRecord,invalidateFormulaDatabase,invalidateCrossDatabaseDependents} from './formula.js'
import {spanIndex} from './cells.js'
import {activeFilterNodes,UNARY_FILTERS,queryDatabase,groupRows,groupRowsNested,aggregateValues,evaluateFilterMatch,getTableIndex,invalidateDatabaseIndex,invalidateRecordIndex} from './db-query.js'

export const uid=()=>[...crypto.getRandomValues(new Uint32Array(3))].map(n=>n.toString(36)).join('')
export const clone=v=>v===undefined?undefined:structuredClone(v)
export const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export const colors=['gray','brown','orange','yellow','green','blue','purple','pink','red']
export const has=(obj,id)=>obj!=null&&Object.hasOwn(obj,id)
export const clamp=(n,min,max)=>Math.min(max,Math.max(min,n))
export const empty=v=>v==null||v===''||(Array.isArray(v)&&!v.length)
export const escapeText=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
export const safeURL=(value,protocol='https:')=>{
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
export const dayKey=(date: any = new Date()): string => {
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
export const plusDays=(n: number, day: any = new Date()): string => {
  if(!Number.isFinite(n))return ''
  const key=dayKey(day)
  if(!key)return ''
  const d=new Date(key+'T00:00:00Z')
  d.setUTCDate(d.getUTCDate()+n)
  return Number.isFinite(d.getTime())&&d.getUTCFullYear()>=0&&d.getUTCFullYear()<=9999?d.toISOString().slice(0,10):''
}
export const dayRange=v=>typeof v==='object'&&v? [v.start||'',v.end||'']:[v||'','']
export const tagTypes=['select','status','multi']
export const readOnly=['formula','rollup','created','updated','id']
export const types={
  title:['名称','Title','type'],text:['文本','Text','text'],number:['数字','Number','hash'],
  select:['单选','Select','select'],multi:['多选','Multi-select','multi'],status:['状态','Status','status'],
  date:['日期','Date','calendar'],check:['复选框','Checkbox','checkSquare'],url:['网址','URL','link'],
  email:['电子邮件','Email','mail'],phone:['电话','Phone','phone'],file:['文件和媒体','Files & media','clip'],
  formula:['公式','Formula','sigma'],relation:['关联','Relation','arrowUpRight'],rollup:['汇总','Rollup','search'],
  created:['创建时间','Created time','clock'],updated:['最后编辑时间','Last edited time','history'],id:['编号','ID','id']
}
export const layouts={table:['表格','Table'],board:['看板','Board'],list:['列表','List'],gallery:['画廊','Gallery'],
  calendar:['日历','Calendar'],timeline:['时间线','Timeline'],chart:['图表','Chart'],form:['表单','Form']}
export function block(type: any = 'text', text: any = '', options: any = {}): any {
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
export function importedCaption(b: any, next?: any): any {
  if(!b?.media||!b.caption||b.alt!==b.caption)return ''
  if(next?.type==='text'&&next.html===escapeText(b.caption)&&
      next.columns===b.columns&&next.side===b.side)return 'paragraph'
  const original=b.media.name?.replace(/ \d+(?=\.[a-z0-9]+$)/i,'')
  return original===b.caption&&original!==b.media.name?'filename':''
}
export function newPage(title: any = '', parent: any = null, extra: any = {}): any {
  const id=uid(),now=Date.now()
  return {id,parent,title,created:now,updated:now,icon:'',blocks:[block()],props:{},...extra}
}
// Render the original default name without rewriting existing workspaces or backup contents.
export function workspaceName(doc){
  return !doc.name||doc.name==='墨页'?'无界笔记':doc.name
}
export function workspace(name?: any): any {
  return {schema:1,name:'无界笔记',home:null,pages:{},dbs:{},favorites:[]}
}
export function col(type: any = 'text', name: any = types[type][0], width?: any, extra: any = {}): any {
  return {id:type==='title'?'title':uid(),type,name,width:width||({title:280,text:210,url:245,check:110,number:135,date:185,created:200,updated:200,relation:200}[type]||150),
    options:type==='status'?[{name:'未开始',color:'gray'},{name:'进行中',color:'blue'},{name:'已完成',color:'green'}]:[],...extra}
}
export function newView(layout: any = 'table', name: any = layouts[layout][0], options: any = {}): any {
  // Only seed new table views. An existing view without a freeze setting
  // (or a view where the user chose Unfreeze) keeps its original layout.
  return {id:uid(),name,layout,filters:[],sorts:[],hidden:[],widths:{},wrap:{},calc:{},...(layout==='table'?{freeze:'title'}:{}),...options}
}
export function createDB(doc: any, page: any, title: any = '新数据库', columns: any = [col('title'),col('multi','标签')], views: any = [newView()]): any {
  const db={id:uid(),page:page.id,title,columns,order:[],seq:0,templates:[]}
  doc.dbs[db.id]=db
  return block('database','',{db:db.id,views})
}
function statusDefaults(db,props){
  for(const c of db.columns)if(c.type==='status'&&props[c.id]==null&&c.options.length)props[c.id]=c.options[0].name
}
export function row(doc: any, db: any, title: any = '', props: any = {}, extra: any = {}): any {
  const p=newPage(title,db.page,{db:db.id,props, ...extra})
  statusDefaults(db,props)
  if(p.template)db.templates.push(p.id)
  else {p.num=++db.seq;db.order.push(p.id)}
  doc.pages[p.id]=p
  invalidateDB(db,doc)
  return p
}
export function setRecordParent(doc: any, p: any, parent: any = null): boolean {
  const db=doc.dbs[p?.db]
  if(!db||db.locked||p.locked||p.template||doc.pages[db.page]?.locked)return false
  if(parent&&(parent.db!==db.id||parent.template||parent.locked||trashed(doc,parent)||ancestors(doc,parent.id).some(item=>item.id===p.id)))return false
  p.parent=parent?.id||db.page
  if(parent)db.subitems=true
  p.updated=Date.now()
  invalidateDB(db,doc)
  return true
}
export function recordTree(rows: any[], collapsed: any = () => false): any {
  const groups=new Map(),ids=new Set(rows.map(p=>p.id)),roots=[]
  for(const p of rows){
    if(!ids.has(p.parent)){roots.push(p);continue}
    if(!groups.has(p.parent))groups.set(p.parent,[])
    groups.get(p.parent).push(p)
  }
  const result=[],pending=roots.reverse().map(p=>[p,0])
  while(pending.length){
    const [p,depth]=pending.pop()
    const children=groups.get(p.id)||[],closed=!!(children.length&&collapsed(p))
    result.push({p,depth,count:children.length,closed})
    if(!closed)for(let i=children.length-1;i>=0;i--)pending.push([children[i],depth+1])
  }
  return result
}
export const column=(db,id)=>db?.columns.find(c=>c.id===id)
// The server persists root order separately. Child links in the parent
// are authoritative even if the records were loaded in creation order.
export function orderChildren(parent:any,list:Page[]):Page[]{
  if(list.length<2||!parent?.blocks?.length)return list
  const pending=new Map(list.map(p=>[p.id,p]))
  const ordered:Page[]=[]
  for(const b of parent.blocks){
    if(b.type!=='page')continue
    const p=pending.get(b.page)
    if(p){ordered.push(p);pending.delete(b.page)}
    if(!pending.size)break
  }
  for(const p of pending.values())ordered.push(p)
  return ordered
}
export function children(doc: NotebookDoc, id: any): Page[]{
  const list=Object.values(doc.pages).filter(p=>p.parent===id&&!p.db&&!p.trash&&!p.template)
  return orderChildren(id?doc.pages[id]:null,list)
}
export function ancestors(doc,id){
  let items=[],seen=new Set()
  while(id&&has(doc.pages,id)&&!seen.has(id)){
    items.unshift(doc.pages[id]);seen.add(id);id=doc.pages[id].parent
  }
  return items
}
export const trashed=(doc,p)=>!p||!!p.trash||(p.parent&&ancestors(doc,p.parent).some(x=>x.trash))||false
export const pages=(doc: NotebookDoc, withRows: any = true): Page[] =>Object.values(doc.pages).filter(p=>!p.template&&(withRows||!p.db)&&!trashed(doc,p))
export const visibleCols=(db,v)=>{const cols=db.columns.filter(c=>c.type==='title'||!v.hidden.includes(c.id))
  if(!v.columnOrder)return cols
  return [...v.columnOrder.map(id=>cols.find(c=>c.id===id)).filter(Boolean),...cols.filter(c=>!v.columnOrder.includes(c.id))]
}
export const sourceBlock=(doc,db)=>doc.pages[db?.page]?.blocks.find(b=>b.type==='database'&&b.db===db.id&&!b.linked)
export function allViews(doc: NotebookDoc, db: any) {
  return Object.values(doc.pages).flatMap(p=>p.blocks.filter(b=>b.db===db.id&&b.views).flatMap(b=>b.views))
}
// The displayed order of a linked view can differ from the database schema.
// Resolve the adjacent column by ID in each order before inserting.
export function insertColumn(doc: any, db: any, c: any, near: any = null, after: any = true): any {
  const index=db.columns.findIndex(col=>col.id===near)
  for(const view of allViews(doc,db)){
    if(!view.columnOrder)continue
    const order=[...view.columnOrder,...db.columns.map(k=>k.id).filter(id=>!view.columnOrder.includes(id))]
    const at=order.indexOf(near)
    order.splice(at<0?order.length:at+Number(after),0,c.id)
    view.columnOrder=order
  }
  db.columns.splice(index<0?db.columns.length:index+Number(after),0,c)
  invalidateDB(db,doc)
}
export function moveTo(arr,from,to,after=false){
  const i=arr.indexOf(from)
  if(i<0||from===to)return
  arr.splice(i,1)
  const j=arr.indexOf(to)
  arr.splice(j<0?arr.length:j+Number(after),0,from)
}
// Preserve surrounding prose, grid positions and comment anchors when
// rearranging page links within the same parent.
function atPageSlot(link,slot){
  const result={...link}
  for(const key of ['columns','side','depth','columnRatio']){
    if(slot&&Object.hasOwn(slot,key))result[key]=slot[key]
    else delete result[key]
  }
  return result
}
export function movePage(doc:any,p:any,to:any,sibling:any=null,after=false):boolean{
  if(!p||doc.pages[p.id]!==p||p.db||p.trash||p.locked)return false
  const old=doc.pages[p.parent],dest=doc.pages[to],target=doc.pages[sibling]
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
      const links=old.blocks.filter(b=>b.type==='page'&&doc.pages[b.page]?.parent===to)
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
export function canMergeBlocks(a: any, b: any, richTypes: string[]): boolean {
  if(!a||!b)return false
  if(!richTypes.includes(a.type)||!richTypes.includes(b.type))return false
  if((a.type==='code')!==(b.type==='code'))return false
  if((a.columns||'')!==(b.columns||''))return false
  if(a.columns&&(a.side||0)!==(b.side||0))return false
  return true
}
export function normalizeColumnGroups(blocks: any[],ratios: Map<string,number>=new Map()): void {
  const groups=new Map<string, any[]>()
  for(const b of blocks){
    if(b?.columns){
      let list=groups.get(b.columns)
      if(!list){list=[];groups.set(b.columns,list)}
      if(Number.isFinite(b.columnRatio)&&!ratios.has(b.columns))ratios.set(b.columns,b.columnRatio)
      list.push(b)
    }
  }
  for(const [id,list] of groups){
    const sides=[...new Set(list.map(x=>x.side||0))].sort((a,b)=>a-b)
    if(sides.length===2&&ratios.has(id))list[0].columnRatio=ratios.get(id)
    if(sides.length<=1){
      for(const x of list){delete x.columns;delete x.side;delete x.columnRatio}
    }else if(sides.some((s,i)=>s!==i)){
      const remap=new Map(sides.map((s,i)=>[s,i]))
      for(const x of list)x.side=remap.get(x.side||0)??0
    }
  }
}
export const sameBlockSlot=(a:any,b:any)=>!!a&&!!b&&(a.columns||'')===(b.columns||'')&&(!a.columns||(a.side||0)===(b.side||0))

export function blockSubtreeEnd(blocks:any[],start:number){
  const root=blocks[start]
  if(!root)return start
  let end=start+1
  while(end<blocks.length&&sameBlockSlot(root,blocks[end])&&(blocks[end].depth||0)>(root.depth||0))end++
  return end
}

export function indentTrees(blocks:any[],tree:any[],by:-1|1):boolean{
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
  for(const b of tree)b.depth=(b.depth||0)+by
  return true
}

type MoveUnit={start:number;end:number;depth:number;group:boolean;whole:boolean;touched:boolean;fixed:boolean}

function shiftUnits(blocks:any[],roots:any[],direction:-1|1,wholeGroups:boolean):boolean{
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
  const result:any[]=[]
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

export function shiftBlockSubtree(blocks:any[],index:number,direction:-1|1):boolean{
  if(!Number.isInteger(index)||index<0||index>=blocks.length)return false
  return shiftUnits(blocks,[blocks[index]],direction,false)
}
export function shiftSelectedBlocks(blocks:any[],roots:any[],direction:-1|1):boolean{
  return shiftUnits(blocks,roots,direction,true)
}
export function splicePastedBlocks(target: any, before: string, after: string, parsed: any[], richTypes: string[]): any[] {
  if(!parsed.length)return []
  const inlineMergeable=(x: any)=>richTypes.includes(x.type)&&x.type!=='code'
  const out=[...parsed]
  let keptPrefix=false
  const toggle=target.type==='toggle'
  if(toggle){
    // A heading or divider starts a new block. Keep the toggle and its existing children.
    const head={...target,html:before}
    if(out[0].type==='text')head.html+=out.shift().html||''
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
    else out.push(block('text',after))
  }
  // Rebase the first inserted row as a sibling of a closed toggle or a child of an open one.
  const base=(target.depth||0)+Number(toggle&&!target.closed)
  const indent=toggle?(out[1]?.depth||0):0
  for(let i=0;i<out.length;i++){
    const x=out[i]
    if(!(keptPrefix&&i===0))x.depth=clamp(base+Math.max(0,(x.depth||0)-indent),0,8)
    if(target.columns){x.columns=target.columns;x.side=target.side}
  }
  return out
}
export function applyMultiDelta(existing: any[], added: any[] = [], removed: any[] = []): any[] {
  const keyOf=(x: any)=>x&&typeof x==='object'?(x.asset||x.url||JSON.stringify(x)):x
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
export function stripHtmlToText(html: any): string {
  if(!html)return ''
  return String(html)
    .replace(/<br\s*\/?>/gi,' ')
    .replace(/<[^>]*>/g,' ')
    .replace(/&nbsp;/gi,' ')
    .replace(/&amp;/gi,'&')
    .replace(/&lt;/gi,'<')
    .replace(/&gt;/gi,'>')
    .replace(/&quot;/gi,'"')
    .replace(/&#39;/gi,"'")
}
export function pageSearchText(doc: any, p: any): string {
  const fields=(p.blocks||[]).map((b: any)=>[
    stripHtmlToText(b.html),
    b.caption,
    b.name,
    b.url,
    b.cells?.flat().map(stripHtmlToText).join(' '),
    b.media?.name,
    doc.dbs[b.db]?.title,
  ].filter(Boolean).join(' '))
  if(p.db)fields.push(...(doc.dbs[p.db]?.columns||[]).map((c: any)=>display(doc,p,c)))
  return fields.join(' ').replace(/\s+/g,' ').trim()
}
// Selected roots include hidden children in their own column only.
export function blockTrees(blocks,roots){
  const selected=new Set(roots)
  let anchor=null,depth=null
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
function liveTargets(doc: NotebookDoc, children, databases, chosen, host='', protect=false, referrers=null){
  const edges=new Map()
  let origin=''
  function owner(id,incoming=false){
    const seen=new Set()
    while(id&&doc.pages[id]&&!seen.has(id)){
      seen.add(id)
      const target=doc.pages[id]
      if(id===host)return false
      if(target.trash&&!(protect&&incoming))return false
      if(children.has(id))return 'p:'+id
      if(databases.has(target.db))return 'd:'+target.db
      id=target.parent
    }
    return null
  }
  const dbOwner=id=>databases.has(id)?'d:'+id:owner(doc.dbs[id]?.page)
  function ref(src,dst){
    if(!dst||src===false||src===dst)return
    if(src===null&&origin)referrers?.add(origin)
    if(!edges.has(src))edges.set(src,new Set())
    edges.get(src).add(dst)
  }
  function links(src,value){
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
      for(const k of ['html','cells','url','href'])links(src,b[k])
    }
    for(const c of doc.dbs[page.db]?.columns||[]){
      const value=page.props?.[c.id]
      if(c.type==='relation'&&Array.isArray(value))for(const id of value)ref(src,owner(id,true))
      else links(src,value)
    }
  }
  for(const db of Object.values(doc.dbs))if(!db.trash){
    origin=db.page
    for(const c of db.columns)if(c.type==='relation'&&c.target)ref(dbOwner(db.id),dbOwner(c.target))
  }
  const live=new Set([null])
  for(const src of live)for(const dst of edges.get(src)||[])live.add(dst)
  return live
}

// An inline table can outlive its original block while a linked view, a
// relation or even a single record link remains usable from another page.
function detachedTables(doc: NotebookDoc){
  const byHost=new Map()
  const ids=new Set<string>()
  for(const db of Object.values(doc.dbs)){
    const p=doc.pages[db.page]
    if(!p||p.database||db.trash||trashed(doc,p))continue
    if(!byHost.has(p.id))byHost.set(p.id,new Set(p.blocks.filter(b=>b.type==='database'&&!b.linked).map(b=>b.db)))
    if(!byHost.get(p.id).has(db.id))ids.add(db.id)
  }
  return ids
}

export function referencedTables(doc: NotebookDoc, host, table=null, referrers=null){
  const candidates=Object.values(doc.dbs).filter(db=>
    table?db.id===table.id||ancestors(doc,db.page).some(p=>p.db===table.id):
      ancestors(doc,db.page).some(p=>p.id===host.id))
  if(!candidates.length)return []
  const ids=new Set(candidates.map(d=>d.id))
  const live=liveTargets(doc,new Set(),ids,new Set(),table?'':host.id,true,referrers)
  return candidates.filter(d=>live.has('d:'+d.id))
}

export function blockRemoval(doc: NotebookDoc, p: any, roots: any){
  const items=blockTrees(p.blocks,roots),chosen=new Set(items)
  const children=new Set(),sources=new Map()
  for(const b of items){
    if(b.linked)continue
    if(b.type==='page'&&doc.pages[b.page]?.parent===p.id&&!doc.pages[b.page].trash)children.add(b.page)
    if(b.type==='database'&&doc.dbs[b.db]?.page===p.id&&!doc.dbs[b.db].trash)sources.set(b.db,b)
  }
  const result={items,children:[],detached:[],sources:[],orphans:[]}
  if(!children.size&&!sources.size&&!items.some(b=>b.db||b.page||b.cells||
    [b.html,b.href,b.url].some(x=>typeof x==='string'&&(/#\/|data-ref/.test(x)))))return result
  const detached=detachedTables(doc)
  const databases=new Set([...sources.keys(),...detached])
  if(!children.size&&!databases.size)return result
  const live=liveTargets(doc,children,databases,chosen)
  result.children=[...children].filter((id: any)=>!live.has('p:'+id)).map((id: any)=>doc.pages[id])
  const remaining=new Set(p.blocks.filter(b=>!chosen.has(b)&&b.type==='page').map(b=>b.page))
  result.detached=[...children].filter((id: any)=>live.has('p:'+id)&&!remaining.has(id)).map((id: any)=>doc.pages[id])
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
function removedSlot(blocks,index){
  const b=blocks[index]
  if(!b)return
  const slot=atPageSlot({id:b.id},b),depth=b.depth||0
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
function restoreAtSlot(doc,blocks,source,index,slot){
  const node=atPageSlot(source,slot)
  if(blocks.some(b=>b.id===node.id))node.id=uid()
  const depth=node.depth||0
  function locate(id){
    if(!id)return -1
    const i=blocks.findIndex(b=>b.id===id),b=blocks[i]
    if(!sameBlockSlot(node,b)||b.trash)return -1
    if(b.type==='page'&&trashed(doc,doc.pages[b.page]))return -1
    if(b.type==='database'){
      const db=doc.dbs[b.db]
      if(!db||db.trash||trashed(doc,doc.pages[db.page]))return -1
    }
    return i
  }
  const parent=depth?locate(slot?.parent):-1
  let at=-1
  if(!depth||parent>=0&&(blocks[parent].depth||0)===depth-1){
    const end=parent<0?blocks.length:blockSubtreeEnd(blocks,parent)
    const sibling=(i)=>i>parent&&i<end&&(blocks[i].depth||0)===depth
    const next=locate(slot?.next),prev=locate(slot?.prev)
    if(sibling(next))at=next
    else if(sibling(prev))at=blockSubtreeEnd(blocks,prev)
    else if(parent>=0)at=end
  }
  if(at<0){
    // Old backups, a missing parent, or a vanished column cannot prove
    // a nested position. Never split another subtree or column grid.
    delete node.depth;delete node.columns;delete node.side
    delete node.columnRatio;delete node.columnCount
    at=Number.isInteger(index)&&index>=0?Math.min(index,blocks.length):blocks.length
    while(at<blocks.length&&((blocks[at].depth||0)>0||
      blocks[at].columns&&blocks[at].columns===blocks[at-1]?.columns))at++
  }
  blocks.splice(at,0,node)
}
export function trashPage(doc: NotebookDoc, p: any){
  if(!p)return
  if(!p.db&&p.removedAt!=null){
    const blocks=doc.pages[p.parent]?.blocks||[]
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
export function blockingDatabase(doc,p){
  if(!p)return null
  for(const parent of ancestors(doc,p.id)){
    const table=parent.db&&doc.dbs[parent.db]
    if(table?.trash)return table
  }
  return null
}
export function restorePage(doc,p){
  if(!p||doc.pages[p.id]!==p||blockingDatabase(doc,p))return false
  for(const a of ancestors(doc,p.id)){
    delete a.trash
    const parent=doc.pages[a.parent]
    if(parent&&!a.db&&!parent.blocks.some(b=>b.type==='page'&&b.page===a.id)){
      const link=block('page','',{page:a.id})
      if(a.removedSlot?.id)link.id=a.removedSlot.id
      restoreAtSlot(doc,parent.blocks,link,a.removedAt,a.removedSlot)
    }
    delete a.removedAt;delete a.removedSlot
    if(a.db&&doc.dbs[a.db])invalidateDatabaseIndex(doc.dbs[a.db])
  }
  for(const db of Object.values(doc.dbs))invalidateDB(db)
  return true
}
export function trashDatabase(doc,p,b){
  const db=doc.dbs[b.db]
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
export function trashDetachedTable(doc,db){
  const host=doc.pages[db.page]
  if(!host||host.database||db.trash||sourceBlock(doc,db))return
  // The old source block really was removed. Restore a neutral view without
  // embedding another page's view settings in the shared database.
  trashDatabase(doc,host,block('database','',{db:db.id,views:[newView()]}))
}
export function restoreDatabase(doc,db){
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
  invalidateDB(db,doc)
  return true
}
export function purgePage(doc: NotebookDoc, p: any, seen: any = new Set()): void {
  if(!p||seen.has(p.id))return
  seen.add(p.id)
  for(const child of Object.values(doc.pages))if(child.parent===p.id)purgePage(doc,child,seen)
  const db=doc.dbs[p.db]
  if(db){
    for(const k of ['templates','order'])db[k]=db[k].filter(id=>id!==p.id)
    if(db.default===p.id)db.default=''
  }
  for(const db of Object.values(doc.dbs))if(db.page===p.id)delete doc.dbs[db.id]
  for(const other of Object.values(doc.pages)){
    other.blocks=other.blocks.filter(b=>!(b.type==='page'&&b.page===p.id))
    for(const c of doc.dbs[other.db]?.columns||[]){
      if(c.type==='relation'&&other.props[c.id])other.props[c.id]=other.props[c.id].filter(id=>id!==p.id)
    }
  }
  doc.favorites=doc.favorites.filter(id=>id!==p.id)
  if(doc.home===p.id)doc.home=null
  if(db)invalidateDB(db,doc)
  delete doc.pages[p.id]
}
export function purgeDatabase(doc: NotebookDoc, db: any): void {
  if(!db||!doc.dbs[db.id])return
  invalidateDB(db,doc)
  const ids=new Set([...(db.order||[]),...(db.templates||[]),...(db.removed?.rows||[])])
  for(const id of ids){
    const record=doc.pages[id]
    if(record)purgePage(doc,record)
  }
  for(const other of Object.values(doc.pages)){
    other.blocks=other.blocks.filter(b=>!(b.type==='database'&&b.db===db.id))
  }
  delete doc.dbs[db.id]
}
// Copy one graph per action so references between multiple selected roots,
// views, records and their children resolve within the same copy.
function copyGraph(doc: NotebookDoc, withChildren: boolean, fromTemplate=false){
  const mapping=new Map(),dbmap=new Map(),copiedDbs=new Set(),made=[]
  function copy(original,override){
    const p={...clone(original),id:uid(),updated:Date.now(),created:Date.now(),...override}
    delete p.trash
    if(fromTemplate)delete p.comments
    made.push(p);mapping.set(original.id,p.id);doc.pages[p.id]=p
    if(p.db){
      const db=doc.dbs[p.db]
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
  function copyContents(sourceId,parent,blocks,suffix){
    for(const b of blocks){
      b.id=uid()
      if(b.type==='page'&&doc.pages[b.page]&&withChildren&&!mapping.has(b.page)){
        const child=doc.pages[b.page]
        if(child.parent===sourceId&&!child.trash)b.page=copy(child,{parent}).id
      }
      if(b.type==='database'){
        b.views.forEach(v=>v.id=uid())
        const src=doc.dbs[b.db]
        if(src&&!b.linked&&src.page===sourceId&&!dbmap.has(src.id)){
          const db={...clone(src),id:uid(),page:parent,order:[],templates:[],seq:0}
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
  function remap(blocks){
    for(const b of blocks){
      if(mapping.size){
        if(typeof b.html==='string'&&b.html.includes('<'))b.html=remapLinks(b.html)
        if(b.type==='table'&&Array.isArray(b.cells)){
          for(const cells of b.cells)if(Array.isArray(cells)){
            for(let i=0;i<cells.length;i++)if(typeof cells[i]==='string'&&cells[i].includes('<'))cells[i]=remapLinks(cells[i])
          }
        }
      }
      if(mapping.has(b.page))b.page=mapping.get(b.page)
      if(dbmap.has(b.db))b.db=dbmap.get(b.db)
      if(b.type!=='database'||!copiedDbs.has(b.db))continue
      const db=doc.dbs[b.db]
      for(const view of b.views){
        for(const rule of [...filterLeaves(view.filters||[]),...filterLeaves(view.colors||[])]){
          const c=column(db,rule.col)
          if(c?.type!=='relation'||!copiedDbs.has(c.target))continue
          const mapValue=id=>mapping.get(id)||id
          rule.value=Array.isArray(rule.value)?rule.value.map(mapValue):mapValue(rule.value)
        }
      }
    }
  }
  function finish(){
    for(const [old,id] of mapping){
      const p=doc.pages[old],parent=doc.pages[p.parent]
      if(p.db&&parent?.db===p.db&&mapping.has(p.parent))doc.pages[id].parent=mapping.get(p.parent)
    }
    for(const id of dbmap.values()){
      copiedDbs.add(id)
      const db=doc.dbs[id]
      if(db.default){
        const template=mapping.get(db.default)
        db.default=db.templates.includes(template)?template:''
      }
      for(const c of db.columns){
        if(dbmap.has(c.target))c.target=dbmap.get(c.target)
        else if(c.type==='relation')delete c.mirror
      }
    }
    for(const p of made){
      remap(p.blocks)
      for(const c of doc.dbs[p.db]?.columns||[]){
        if(c.type!=='relation'||!Array.isArray(p.props[c.id]))continue
        // A deleted target was skipped. Do not point the new database back into its source.
        const values=p.props[c.id].map(id=>mapping.get(id)||id)
        p.props[c.id]=copiedDbs.has(c.target)?values.filter(id=>doc.pages[id]?.db===c.target):values
      }
    }
  }
  return {copy,copyContents,remap,finish}
}
export function copyPage(doc: NotebookDoc, source: any, extra: any = {}, withChildren: any = true): any {
  const graph=copyGraph(doc,withChildren,!!source.template)
  const result=graph.copy(source,extra)
  graph.finish()
  return result
}
function partialColumnGroups(blocks,selected){
  const partial=new Set()
  for(const b of blocks)if(b.columns&&!selected.has(b))partial.add(b.columns)
  return partial
}
// Insert each partial selection next to its siblings, never under a
// different parent. A complete grid instead gets a single new group ID.
export function duplicateTrees(doc:NotebookDoc,page:any,tree:any[],suffix:string){
  if(!tree.length)return []
  const selected=new Set(tree),partial=partialColumnGroups(page.blocks,selected)
  const groups=new Map(),copies=clone(tree)
  const graph=copyGraph(doc,true)
  graph.copyContents(page.id,page.id,copies,suffix)
  graph.finish()
  graph.remap(copies)
  const out=[]
  let anchor=null,first=0,next=0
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
    if(whole){
      if(!groups.has(b.columns))groups.set(b.columns,uid())
      copies[next].columns=groups.get(b.columns)
    }
    next++
  }
  flush()
  page.blocks=out
  return copies
}
export function extractTrees(page:any,tree:any[],destination?:any){
  const selected=new Set(tree),partial=partialColumnGroups(page.blocks,selected)
  const existing=new Set((destination?.blocks||[]).map(b=>b.columns).filter(Boolean))
  const remap=new Map()
  const ratios=new Map<string,number>()
  let anchor=null
  for(const b of page.blocks){
    if(b.columns&&Number.isFinite(b.columnRatio)&&!ratios.has(b.columns))ratios.set(b.columns,b.columnRatio)
    if(!selected.has(b)){anchor=null;continue}
    const depth=b.depth||0
    if(!sameBlockSlot(anchor,b)||depth<=anchor.depth)anchor={columns:b.columns,side:b.side,depth}
    b.depth=depth-anchor.depth
    if(partial.has(b.columns)){delete b.columns;delete b.side;delete b.columnRatio}
    else if(existing.has(b.columns)){
      if(!remap.has(b.columns))remap.set(b.columns,uid())
      b.columns=remap.get(b.columns)
    }
  }
  page.blocks=page.blocks.filter(x=>!selected.has(x))
  normalizeColumnGroups(page.blocks,ratios)
  if(!page.blocks.length)page.blocks.push(block())
}
export function stringify(v){
  if(v==null)return ''
  if(Array.isArray(v))return v.map(stringify).join(', ')
  if(typeof v==='object')return v.start?[v.start,v.end].filter(Boolean).join(' → '):v.name||''
  return String(v)
}
export function calculate(values,mode='count'){
  return aggregateValues(values,mode)
}
const fastBudget={left:30000}
function readBoundDep(doc: NotebookDoc, p: any, dep: any, stack: any, graph: any): any {
  const t=dep.type
  if(t==='number'){
    const v=p.props[dep.id]
    return v==null||v===''?0:v
  }
  if(t==='title')return p.title
  if(t==='check')return !!p.props[dep.id]
  if(t==='text'||t==='select'||t==='status'||t==='url'||t==='email'||t==='phone'||t==='date')return p.props[dep.id]??''
  if(t==='id')return (dep.prefix?dep.prefix+'-':'')+p.num
  if(t==='created'||t==='updated')return new Date(p[t]).toISOString()
  if(t==='formula'||t==='rollup')return value(doc,p,dep,stack,graph)
  if(t==='relation'){
    const ids=p.props[dep.id]
    if(!Array.isArray(ids)||!ids.length)return []
    const out=[]
    for(let i=0;i<ids.length;i++){
      const r=doc.pages[ids[i]]
      if(r&&!trashed(doc,r))out.push(pageReference(r.id,r.title))
    }
    return out
  }
  const v=p.props[dep.id]
  return v??(t==='multi'||t==='file'||t==='person'?[]:'')
}
export function value(doc: NotebookDoc, p: any, c: any, stack: any = null, knownGraph: any = null){
  if(!c||!p)return ''
  const t=c.type
  if(t==='title')return p.title
  if(t==='number'||t==='text'||t==='select'||t==='status'||t==='url'||t==='email'||t==='phone'||t==='date')return p.props[c.id]??''
  if(t==='check')return !!p.props[c.id]
  if(t==='id')return (c.prefix?c.prefix+'-':'')+p.num
  if(t==='created'||t==='updated')return new Date(p[t]).toISOString()
  if(t==='formula'||t==='rollup'){
    const db=doc.dbs[p.db]
    const graph=knownGraph&&db&&(knownGraph.getColumnById(c.id)===c)?knownGraph:(db?getFormulaGraph(db):null)
    const useCache=Boolean(db&&graph&&c===graph.getColumnById(c.id))
    const key=stack?p.id+':'+c.id:''
    if(stack&&(stack.has(key)||stack.size>=16))throw Error('检测到循环引用')
    if(useCache){
      const cycleMsg=graph.getCycleError(c.id)
      if(cycleMsg)throw Error(cycleMsg)
      const hit=getCachedComputed(db,p.id,c.id,p.updated||0,graph)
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
          setCachedComputed(db,p.id,c.id,p.updated||0,{ok:false,error:err.message},graph)
          throw err
        }
      }
    }
    if(!stack)stack=new Set()
    const entryKey=key||(p.id+':'+c.id)
    if(stack.has(entryKey)||stack.size>=16)throw Error('检测到循环引用')
    stack.budget??={left:30000}
    if(--stack.budget.left<0)throw Error('公式计算量过大')
    stack.add(entryKey)
    try{
      let out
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
          const runner=plan?plan.runner:compileFormula(c.formula)
          out=runner((name,recordId)=>{
            const record=recordId?doc.pages[recordId]:p
            const recDb=doc.dbs[record?.db]
            const dep=recDb===db&&graph?graph.getColumnByName(name):recDb?.columns.find(x=>x.name===name)
            if(!dep)throw Error('找不到属性 '+name)
            const val=value(doc,record,dep,stack,recDb===db?graph:null)
            if(dep.type==='relation')return (val||[]).map(id=>doc.pages[id]).filter(r=>r&&!trashed(doc,r)).map(r=>pageReference(r.id,r.title))
            if(dep.type==='number'&&empty(val))return 0
            return val
          },p.id,stack.budget)
        }
      }else{
        const rel=graph?graph.getColumnById(c.rel):column(db,c.rel),dest=doc.dbs[rel?.target],prop=dest?column(dest,c.prop):null
        if(!rel||!prop)out=''
        else{
          const ids=p.props[rel.id]
          if(!Array.isArray(ids)||!ids.length)out=calculate([],c.aggregation||'count')
          else{
            const destPage=doc.pages[dest.page]
            const destAlive=Boolean(destPage&&!trashed(doc,destPage))
            const vals=[]
            for(let i=0;i<ids.length;i++){
              const x=doc.pages[ids[i]]
              if(!x||x.trash)continue
              if(x.parent===dest.page?!destAlive:trashed(doc,x))continue
              vals.push(value(doc,x,prop,stack,null))
            }
            out=calculate(vals,c.aggregation||'count')
          }
        }
      }
      if(useCache)setCachedComputed(db,p.id,c.id,p.updated||0,{ok:true,value:out},graph)
      return out
    }catch(err){
      if(useCache&&stack.size<=1)setCachedComputed(db,p.id,c.id,p.updated||0,{ok:false,error:err.message},graph)
      throw err
    }finally{stack.delete(entryKey)}
  }
  const v=p.props[c.id]
  return v??(['multi','file','relation','person'].includes(t)?[]:'')
}
export function cell(doc,p,c){
  try{return value(doc,p,c)}catch(e){return '⚠ '+e.message}
}
export function display(doc,p,c){
  let v=cell(doc,p,c)
  return c?.type==='person'?(v||[]).map(id=>globalThis.boundlessName?.(id)||id).join(', '):c?.type==='relation'?v.map(id=>doc.pages[id]?.title||'').join(', '):stringify(v)
}
export function setCell(doc,p,c,v){
  if(!p||!c||readOnly.includes(c.type))return
  if(c.type==='title')p.title=stringify(v)
  else{
    if(c.type==='relation'&&c.mirror){
      const prev=p.props[c.id]||[]
      for(const id of new Set([...prev,...(v||[])])){
        const target=doc.pages[id]
        if(!target)continue
        const next=new Set(target.props[c.mirror]||[])
        if(v?.includes(id))next.add(p.id);else next.delete(p.id)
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
    const affected=invalidateFormulaRecord(db,p.id,c.id)
    invalidateRecordIndex(doc,db,p.id,[c.id,...affected],queryEvaluator,true)
    invalidateRelated(doc,db.id)
  }
  if(c.type==='relation'&&c.mirror)invalidateDB(doc.dbs[c.target],doc)
}
export function normalizeDateText(raw: any): string {
  return stringify(raw).trim().replace(
    /(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/g,
    (_, y, m, d, hh, mm) => `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}${hh?`T${hh.padStart(2,'0')}:${mm}`:''}`
  )
}
export function parsePersonCell(raw: any, people: any[] = []): string[] {
  const s=stringify(raw).trim()
  if(!s||!Array.isArray(people)||!people.length)return []
  const eligible=people.filter(p=>p&&p.id&&p.role!=='anonymous')
  const out: string[]=[]
  for(const token of s.split(/[,，、;；]/).map(x=>x.trim()).filter(Boolean)){
    const lower=token.toLowerCase()
    const hit=eligible.find(p=>p.id===token||(p.name&&String(p.name).trim().toLowerCase()===lower)||(p.email&&String(p.email).trim().toLowerCase()===lower))
    if(hit&&!out.includes(hit.id))out.push(hit.id)
  }
  return out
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
export function parseCell(doc: any, c: any, raw: any, {add=true,people=null}: any = {}): any {
  const s=stringify(raw).trim()
  if(empty(s))return ['multi','relation','file','person'].includes(c.type)?[]:c.type==='check'?false:''
  if(c.type==='number')return parseNumericCell(s)
  if(c.type==='check')return /^(1|true|y|yes|x|✓|是|完成|已完成|已勾选|checked|✔|☑)$/i.test(s)
  if(c.type==='date'){
    const [start,end]=normalizeDateText(s).split(/\s*(?:→|～|至|\s-\s)\s*/).map(x=>x.replaceAll('/','-'))
    const fix=x=>{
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
    return fix(end)&&fix(start)?{start:fix(start),end:fix(end)}:fix(start)
  }
  if(c.type==='relation'){
    const db=doc.dbs[c.target]
    if(!db)return []
    return s.split(/[,，]/).map(t=>db.order.find(id=>id===t.trim()||doc.pages[id]?.title===t.trim())).filter(Boolean)
  }
  if(c.type==='file')return []
  if(c.type==='person')return parsePersonCell(s,people||[])
  if(tagTypes.includes(c.type)){
    const list=c.type==='multi'?[...new Set(s.split(/[,，]/).map(x=>x.trim()).filter(Boolean))]:[s]
    for(const name of list)if(add&&!c.options.some(o=>o.name===name))c.options.push({name,color:colors[(c.options.length+4)%colors.length]})
    return c.type==='multi'?list:s
  }
  return stringify(raw)
}
export function renameOption(doc: NotebookDoc, db: any, c: any, old: any, next: any){
  const item=c.options.find(o=>o.name===old)
  if(!item||old===next||c.options.some(o=>o.name===next))return false
  if(next)item.name=next
  else c.options=c.options.filter(o=>o!==item)
  for(const p of Object.values(doc.pages).filter(p=>p.db===db.id)){
    const v=p.props[c.id]
    if(c.type==='multi'&&Array.isArray(v))p.props[c.id]=v.map(x=>x===old?next:x).filter(Boolean)
    else if(v===old)p.props[c.id]=next
  }
  for(const v of allViews(doc,db)){
    for(const f of [...filterLeaves(v.filters),...(v.colors||[])])if(f.col===c.id&&f.value===old)f.value=next
  }
  invalidateDB(db,doc)
  return true
}
export function removeColumn(doc: NotebookDoc, db: any, c: any){
  if(c.type==='title')return
  db.columns=db.columns.filter(x=>x.id!==c.id)
  for(const p of Object.values(doc.pages))if(p.db===db.id)delete p.props[c.id]
  if(c.mirror){
    const target=doc.dbs[c.target],other=column(target,c.mirror)
    if(other)delete other.mirror
  }
  for(const v of allViews(doc,db)){
    v.filters=pruneFilters(v.filters,c.id)
    v.sorts=v.sorts.filter(x=>x.col!==c.id)
    v.colors=v.colors?.filter(x=>x.col!==c.id)||[]
    v.hidden=v.hidden.filter(id=>id!==c.id)
    if(v.columnOrder)v.columnOrder=v.columnOrder.filter(id=>id!==c.id)
    for(const k of ['widths','wrap','calc'])delete v[k][c.id]
    for(const k of ['freeze','group','subGroup','date','chartValue'])if(v[k]===c.id)delete v[k]
  }
  invalidateDB(db,doc)
}
export const filterLeaves=rules=>rules.flatMap(x=>x.filters?filterLeaves(x.filters):[x])
export function pruneFilters(rules,id){
  const result=[]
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
const queryEvaluator={cell,display,trashed}
const dirtyEdits=new Map()
function markDirtyFull(dbId){if(dbId)dirtyEdits.set(dbId,'full')}
function recordDirtyCell(dbId,p,colId){
  const cur=dirtyEdits.get(dbId)
  if(cur==='full')return
  if(!cur){dirtyEdits.set(dbId,{rows:new Set([p]),cols:new Set([colId])});return}
  cur.rows.add(p);cur.cols.add(colId)
  if(cur.rows.size>64)dirtyEdits.set(dbId,'full')
}
export function consumeCellEdits(dbId: any): any {
  const cur=dirtyEdits.get(dbId)
  dirtyEdits.delete(dbId)
  return cur||null
}
function invalidateRelated(doc,id){
  for(const dependent of invalidateCrossDatabaseDependents(doc.dbs,id)){
    invalidateDatabaseIndex(doc.dbs[dependent])
    markDirtyFull(dependent)
  }
}
export function needsTableRefresh(id){return dirtyEdits.get(id)==='full'}
export function invalidateDB(db: any, doc?: any): void {
  if(!db)return
  markDirtyFull(db.id)
  invalidateFormulaDatabase(db)
  invalidateDatabaseIndex(db)
  if(doc)invalidateRelated(doc,db.id)
}
export function matches(doc,p,c,f){
  if(!c)return false
  return evaluateFilterMatch(cell(doc,p,c),c,f)
}
export function query(doc: any, db: any, v: any, search: any = '', options: any = {}): any[] {
  return queryDatabase(doc,db,v,queryEvaluator,{search,...options})
}
export function calculateColumn(doc,db,rows,c,mode='count'){
  return getTableIndex(db).aggregateColumn(doc,rows,c,mode,queryEvaluator)
}
export function getCachedColumnAggregate(db,rows,c,mode='count'){
  return getTableIndex(db).getCachedAggregate(c.id,mode,rows.length)
}
export function setCachedColumnAggregate(db,rows,c,mode,val){
  getTableIndex(db).setCachedAggregate(c.id,mode,rows.length,val)
}
export function groupBy(doc: any, rows: any[], c: any, showEmpty: any = false): any[] {
  return groupRows(doc,rows,c,queryEvaluator,showEmpty)
}
export function groupByNested(doc: any, rows: any[], c: any, subCol?: any, showEmpty: any = false): any[] {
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
function seedDate(value:any,c:any,rules:any[],days:ReturnType<typeof seedCalendar>){
  const accepts=(candidate:any)=>rules.every(r=>evaluateFilterMatch(candidate,c,r,days))
  if(accepts(value))return value
  let lo='',hi='',required=false,blank=false
  const excluded=new Set<string>()
  const bound=(value:any)=>{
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
      if(value?.start){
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
export function groupValue(doc,c,key){
  if(c.type==='multi'||c.type==='person')return key?[String(key)]:[]
  return parseCell(doc,c,key,{add:false})
}
export function seedForView(doc: any, db: any, v: any, group?: any, day?: any, baseProps?: any, title=''): any {
  const hasBase=baseProps!=null
  const props=hasBase?clone(baseProps):{}
  if(hasBase)statusDefaults(db,props)
  const cand={id:'',db:db.id,title,props}
  const clearVal=(c: any)=>['multi','relation','file','person'].includes(c.type)?[]:c.type==='check'?false:''
  const excludedByCol=new Map<string, Set<string>>()
  const dateRules=new Map<any,any[]>(),alternatives=[]
  let days:ReturnType<typeof seedCalendar>
  const matchesNode=(node: any): boolean => {
    if(node.filters){
      return node.logic==='or'?node.filters.some(matchesNode):node.filters.every(matchesNode)
    }
    const c=column(db,node.col)
    if(c?.type==='date')return evaluateFilterMatch(props[c.id],c,node,days??=seedCalendar())
    return !!c&&!readOnly.includes(c.type)&&matches(doc,cand,c,node)
  }
  function applyNode(node: any){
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
      if(!dateRules.has(c))dateRules.set(c,[])
      dateRules.get(c).push(node)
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
      if(Array.isArray(props[c.id])){
        const drop=new Set([node.value].flat().map(x=>String(x).toLowerCase()))
        props[c.id]=props[c.id].filter(x=>!drop.has(String(x).toLowerCase()))
      }
      return
    }
    if(node.op==='neq'&&['status','select'].includes(c.type)){
      if(!excludedByCol.has(c.id))excludedByCol.set(c.id,new Set())
      excludedByCol.get(c.id).add(String(node.value).toLowerCase())
      return
    }
    if(node.op==='eq'||node.op==='contains'&&['multi','relation','person'].includes(c.type)){
      if(hasBase&&matches(doc,cand,c,node))return
      const parsed=Array.isArray(node.value)&&(c.type==='person'||c.type==='multi')
        ?node.value.filter(Boolean)
        :groupValue(doc,c,node.value)
      props[c.id]=Array.isArray(parsed)?[...new Set([...(Array.isArray(props[c.id])?props[c.id]:[]),...parsed])]:parsed
    }
  }
  applyNode({logic:v.logic,filters:activeFilters(v.filters)})
  for(const [c,rules] of dateRules){
    const candidate=seedDate(props[c.id],c,rules,days??=seedCalendar())
    if(candidate!==undefined)props[c.id]=candidate
  }
  for(const node of alternatives){
    if(matchesNode(node))continue
    for(const child of node.filters){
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
      const allowed=c.options.find((o: any)=>!blocked.has(o.name.toLowerCase()))
      props[colId]=allowed?allowed.name:''
    }
  }
  if(v.group&&group!==undefined){
    const c=column(db,v.group)
    if(c&&!readOnly.includes(c.type)&&c.type!=='title'){
      props[c.id]=groupValue(doc,c,group)
    }
  }
  if(v.date&&day&&column(db,v.date)?.type==='date')props[v.date]=day
  return props
}
export function parseDelimited(text,delimiter=','){
  text=text.replace(/^\uFEFF/,'')
  const rows=[];let line=[],cell='',quotes=false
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
export function delimited(rows,sep=',',safe=false){
  return rows.map(r=>r.map(cell=>{
    let s=stringify(cell)
    if(safe&&/^[\s]*[=+@\-\t\r]/.test(s)&&!/^[-+]\d+(\.\d+)?$/.test(s))s="'"+s
    return s.includes(sep)||/[\n\r"]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s
  }).join(sep)).join('\r\n')
}
export function inferType(values){
  const v=values.filter(x=>x?.trim())
  if(!v.length)return 'text'
  if(v.every(x=>/^https?:\/\/[^\s]+$/i.test(x)))return 'url'
  if(v.every(x=>/^(true|false|是|否|yes|no|✓|☑|☐)$/i.test(x)))return 'check'
  if(v.every(x=>/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(normalizeDateText(x))))return 'date'
  if(v.every(x=>/^-?(0|[1-9]\d*)(\.\d+)?$/.test(x)&&x.length<16))return 'number'
  return 'text'
}
export function validateDoc(doc){
  const bad=()=>{throw Error('工作区文件格式不正确')}
  const okId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(id)&&!['__proto__','prototype','constructor'].includes(id)
  const validRules=(list,depth=0)=>depth<=3&&Array.isArray(list)&&list.every(f=>f&&
    (f.filters?validRules(f.filters,depth+1):okId(f.col)&&typeof f.op==='string'))
  if(!doc||doc.schema!==1||!doc.pages||!doc.dbs||!Array.isArray(doc.favorites))bad()
  for(const [id,p] of Object.entries<any>(doc.pages)){
    if(!okId(id)||p.id!==id||typeof p.title!=='string'||!Array.isArray(p.blocks)||!p.props)bad()
    for(const b of p.blocks){
      if(!okId(b.id)||typeof b.type!=='string')bad()
      if(b.type==='database'){
        if(!Array.isArray(b.views)||!b.views.length)bad()
        for(const v of b.views)if(!okId(v.id)||!has(layouts,v.layout)||!Array.isArray(v.hidden)||!validRules(v.filters)||!Array.isArray(v.sorts))bad()
      }
      if(b.type==='table'){
        if(!Array.isArray(b.cells)||!b.cells.length||!Array.isArray(b.widths)||!b.widths.length||
          !b.cells.every(row=>Array.isArray(row)&&row.length===b.widths.length&&row.every(v=>typeof v==='string')))bad()
        if(b.merges){if(!Array.isArray(b.merges))bad();spanIndex(b)}
      }
    }
    if(p.parent&&ancestors(doc,p.parent).some(a=>a.id===p.id))bad()
  }
  for(const [id,db] of Object.entries<any>(doc.dbs)){
    if(!okId(id)||db.id!==id||!Array.isArray(db.order)||!Array.isArray(db.templates)||!Array.isArray(db.columns)||!db.columns.some(c=>c.type==='title'))bad()
    for(const c of db.columns)if(!okId(c.id)||!has(types,c.type)||!Array.isArray(c.options)||typeof c.name!=='string')bad()
  }
  return doc
}
