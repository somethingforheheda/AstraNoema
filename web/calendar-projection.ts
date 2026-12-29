// A calendar lives on a new locked page. Its database is the projection.
// No file handles, account credentials, source URLs or raw UIDs are stored.
import type {CalendarFeed,CalendarItem,CalendarRange,Revision} from './calendar-feed.js'
import type {Database,NotebookDoc,Page,PageProps} from './types.js'
import {CalendarError,compareRevision} from './calendar-feed.js'
import {block,clone,col,createDB,dayRange,escapeText,newPage,newView,row,uid,workspace} from './model.js'

type L10n=(zh:string,en:string)=>string
type Version=Pick<Revision,'sequence'|'stamp'>
export type Projection={host:Page,db:Database,rows:Page[]}
type Details=CalendarRange&{active:boolean,key:string,withId:boolean}
export type CalendarPlan=Projection&{
  added:number,updated:number,cancelled:number,removed:number,stale:number,
  changed:boolean,write:Page[],range:CalendarRange,
}
const encoder=new TextEncoder()
async function hash(values:unknown[]){
  if(!globalThis.crypto?.subtle)throw new CalendarError('请在安全上下文中使用日历同步。','Use a secure context for calendar sync.')
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(values)))
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}
export async function calendarKey(scope:string,identity:string,label:string,name=''){
  const owner=await hash(['calendar-owner-v1',scope])
  const source=await hash(['calendar-v1',scope,...(identity?['id',identity]:['name',label,name])])
  return owner.slice(0,12)+source.slice(0,52)
}
export const calendarConflict=()=>new CalendarError('日历内容、位置或权限已变动。请检查原页，重新预览。','The calendar, its location or access changed. Check the original and preview again.')
export const calendarMismatch=()=>new CalendarError('文件来源与当前日历不一致，请选择同一来源的导出文件。','The file does not match this calendar. Choose an export from the same source.')
const nothing=()=>new CalendarError('范围内没有活动，请调整日期或核对文件。','No events in range. Adjust the dates or check the file.')
const prefix=(key:string)=>'ics1'+key.slice(0,32)
export function calendarDetails(host:Page):Details{
  const header=host.blocks[0]
  const match=header?.id?.match(/^ical([in])([a-f0-9]{64})$/)
  const data=header?.html?.match(/ · ([^ <]+) · (\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d)<br>/)
  if(!match||!host.id.startsWith(prefix(match[2]))||!data||
     header.type!=='callout'||!['📅','⏸'].includes(header.emoji||''))throw calendarConflict()
  const [,zone,from,to]=data
  return {zone,from,to,active:header.emoji==='📅',key:match[2],withId:match[1]==='i'}
}
export function findCalendar(doc:NotebookDoc,key:string):Projection|undefined{
  const hosts=Object.values(doc.pages).filter(p=>p.id.startsWith(prefix(key)))
  if(!hosts.length)return
  const host=hosts[0],source=host.blocks[1],db=source?.db&&doc.dbs[source.db]
  if(hosts.length!==1||host.trash||!host.locked||host.parent||host.db||host.blocks.length!==2||
     calendarDetails(host).key!==key||source?.type!=='database'||source.linked||!db||!db.locked||
     db.page!==host.id||db.trash||db.templates.length||db.order.length!==new Set(db.order).size||
     Object.values(doc.pages).filter(p=>p.db===db.id).length!==db.order.length)throw calendarConflict()
  const rows=db.order.map(id=>{
    const p=doc.pages[id]
    if(!p||p.trash||!p.locked||p.db!==db.id||p.parent!==host.id||p.blocks.length!==1||
       p.blocks[0]?.type!=='text'||typeof p.props.icalUID!=='string'||!p.props.icalOccurrence)throw calendarConflict()
    return p
  })
  return {host,db,rows}
}
const technical=['icalUID','icalOccurrence','icalSequence','icalStamp','icalBase','icalReason','icalOff']
function emptyCalendar(key:string,label:string,withId:boolean,L:L10n):Projection{
  const host=newPage(label,null,{id:prefix(key)+uid(),locked:true,full:true,icon:'📅',blocks:[]})
  const doc=workspace()
  const columns=[col('title',L('活动','Event')),col('date',L('日期','Date'),218,{id:'icalDay'}),
    col('text',L('开始','Start'),188,{id:'icalStart'}),col('text',L('结束（不含）','End (exclusive)'),188,{id:'icalEnd'}),
    col('text',L('来源时区','Source zone'),170,{id:'icalZone'}),col('text',L('地点','Location'),185,{id:'icalPlace'}),
    col('text',L('状态','Status'),120,{id:'icalStatus'}),
    ...technical.map(id=>col(id==='icalSequence'?'number':id==='icalOff'?'check':'text',id,undefined,{id,hideOnPage:true}))]
  const view=(layout:string,name:string,history=false)=>newView(layout,name,{
    date:'icalDay',hidden:[...technical],filters:[{col:'icalOff',op:history?'checked':'unchecked'}],
    sorts:[{col:'icalStart'}],showNew:false,showEdit:false,showPageIcon:false,
  })
  const source=createDB(doc,host,label,columns,[view('calendar',L('日历','Calendar')),view('table',L('日程','Agenda')),
    view('table',L('已取消或移除','Cancelled or removed'),true)])
  const db=doc.dbs[source.db]
  db.locked=true
  host.blocks.push(block('callout','',{id:'ical'+(withId?'i':'n')+key}),source)
  return {host,db,rows:[]}
}

const markup=(text:string)=>escapeText(text).replace(/\r?\n/g,'<br>')
// The checksum covers the values we replace. Preserve record identities,
// comments, page presentation and view preferences across updates.
function values(props:PageProps){
  return [...dayRange(props.icalDay),props.icalStart,props.icalEnd,props.icalZone,props.icalPlace,props.icalStatus,...technical.map(k=>props[k])]
}
function checksum({host,db,rows}:Projection,caption:string){
  const header=host.blocks[0]
  return hash([host.id,header.id,header.emoji,caption,db.id,db.title,db.columns.map(c=>[c.id,c.type]),
    rows.map(p=>[p.id,p.title,p.blocks[0].id,p.blocks[0].html||'',values(p.props)])])
}
async function verify(data:Projection){
  const caption=data.host.blocks[0].html||''
  const raw=caption.slice(0,-12)
  if(caption!==raw+(await checksum(data,raw)).slice(0,12))throw calendarConflict()
}
async function finish(plan:CalendarPlan,active:boolean,L:L10n){
  if(!plan.changed)return plan
  const {zone,from,to}=plan.range
  const header=plan.host.blocks[0]
  header.emoji=active?'📅':'⏸'
  const mode=active?L('只读 · 手动更新','Read-only · Manual updates'):L('已断开 · 保留快照','Disconnected · Snapshot retained')
  const updated=new Date().toISOString().slice(0,19).replace('T',' ')+' UTC'
  const caption=markup([mode,zone,from+' → '+to].join(' · ')+'\n'+L('更新于 ','Updated ')+updated+L(' · 版本 ',' · Version '))
  header.html=caption+(await checksum(plan,caption)).slice(0,12)
  plan.host.updated=Date.now()
  return plan
}
function version(p:Page):Version{
  return {sequence:Number(p.props.icalSequence),stamp:String(p.props.icalStamp||'')}
}
function baseOf(p:Page){
  const [sequence,stamp]=String(p.props.icalBase||'0/').split('/')
  return {sequence:Number(sequence),stamp:stamp||''}
}
const packed=(v:Version)=>v.sequence+'/'+v.stamp
function propsFor(item:CalendarItem,token:string,base:Version,L:L10n):PageProps{
  return {
    icalDay:item.first===item.last?item.first:{start:item.first,end:item.last},
    icalStart:item.start.replace('T',' '),icalEnd:item.end.replace('T',' '),
    icalZone:item.allDay?L('全天','All day'):item.zone,icalPlace:item.location,icalStatus:L('日程','Scheduled'),
    icalUID:token,icalOccurrence:item.occurrence,icalSequence:item.sequence,icalStamp:item.stamp,
    icalReason:item.detached?'override':'',icalOff:false,icalBase:packed(base),
  }
}
function overlaps(p:Page,range:CalendarRange){
  const [start,end]=dayRange(p.props.icalDay)
  return start<=range.to&&(end||start)>=range.from
}
const isCancelled=(p:Page)=>p.props.icalReason==='series'||p.props.icalReason==='instance'
const keyOf=(token:string,occurrence:string)=>token+'|'+occurrence
export async function planCalendar(
  key:string,label:string,prior:Projection|undefined,feed:CalendarFeed|undefined,whole:boolean,L:L10n,
):Promise<CalendarPlan>{
  const data=prior?clone(prior):emptyCalendar(key,label,!!feed?.identity,L)
  if(prior)await verify(data)
  const details=prior?calendarDetails(data.host):undefined
  if(details&&details.key!==key)throw calendarMismatch()
  const range=feed?.range||details
  if(!range)throw nothing()
  const plan:CalendarPlan={...data,range,changed:false,added:0,updated:0,stale:0,cancelled:0,removed:0,write:[]}
  if(!feed){
    plan.changed=!!details?.active
    return finish(plan,false,L)
  }
  if(!prior&&!feed.items.length)throw nothing()
  if(details&&range.zone!==details.zone)throw new CalendarError('请使用原日历的显示时区 '+details.zone,'Use this calendar’s display time zone '+details.zone)
  if(whole&&(feed.method==='REQUEST'||feed.method==='CANCEL'))throw calendarMismatch()
  // Preserve the language of the stored calendar even if the UI switches.
  const en=plan.db.columns[0].name==='Event'
  const text:L10n=(zh,english)=>en?english:zh
  const old=new Map<string,Page>(),series=new Map<string,Version>(),stopped=new Map<string,Version>()
  for(const p of plan.rows){
    const token=String(p.props.icalUID),id=keyOf(token,String(p.props.icalOccurrence))
    if(old.has(id))throw calendarConflict()
    old.set(id,p)
    const before=series.get(token)
    if(!before||compareRevision(baseOf(p),before)>0)series.set(token,baseOf(p))
    if(p.props.icalReason==='series')stopped.set(token,version(p))
  }
  const names=new Set([...feed.masters,...feed.items,...feed.cancelled,...feed.outside].map(v=>v.uid))
  const tokens=new Map<string,string>()
  await Promise.all([...names].map(async uid=>tokens.set(uid,(await hash([key,uid])).slice(0,32))))
  const tokenOf=(v:Revision)=>tokens.get(v.uid)!
  const heads=new Map(feed.masters.map(m=>[tokenOf(m),m]))
  const cancelled=new Map(feed.cancelled.map(c=>[keyOf(tokenOf(c),c.occurrence),c]))
  const movedOut=new Map(feed.outside.map(c=>[keyOf(tokenOf(c),c.occurrence),c]))
  const doc=workspace()
  doc.pages[plan.host.id]=plan.host
  doc.dbs[plan.db.id]=plan.db
  const write=(p:Page)=>{p.updated=Date.now();plan.write.push(p)}
  for(const item of feed.items){
    const token=tokenOf(item),id=keyOf(token,item.occurrence),p=old.get(id)
    old.delete(id)
    const base=heads.get(token),before=series.get(token),stop=stopped.get(token)
    if(stop&&compareRevision(item,stop)<=0||before&&base&&compareRevision(base,before)<0&&compareRevision(item,before)<=0||
        p&&(compareRevision(item,version(p))<0||compareRevision(item,version(p))===0&&
          (isCancelled(p)||!whole&&!item.detached&&p.props.icalReason==='override'))){
      plan.stale++
      continue
    }
    const props=propsFor(item,token,base||before||item,text)
    const title=item.title||text('未命名活动','Untitled event'),html=markup(item.description)
    if(p){
      if(p.title===title&&p.blocks[0].html===html&&JSON.stringify(values(p.props))===JSON.stringify(values(props)))continue
      Object.assign(p.props,props)
      p.title=title
      p.blocks[0].html=html
      write(p)
      plan.updated++
    }else{
      const added=row(doc,plan.db,title,props,{locked:true,blocks:[block('text','',{html})]})
      plan.rows.push(added)
      write(added)
      plan.added++
    }
  }
  // A partial feed cannot remove unrelated entries. Explicit cancellations
  // can be sent without DTSTART. Keep tombstones and compare revisions on replay.
  for(const [id,p] of old){
    const token=String(p.props.icalUID),head=heads.get(token),exception=cancelled.get(id),moved=movedOut.get(id)
    cancelled.delete(id)
    const cancel=head?.cancelled?head:exception
    if(!cancel&&(!overlaps(p,range)||!whole&&!head&&!moved||p.props.icalOff))continue
    const next=cancel||moved||head||version(p)
    if(compareRevision(next,version(p))<0){plan.stale++;continue}
    const reason=cancel?(head?.cancelled?'series':'instance'):'missing'
    if(p.props.icalReason===reason&&compareRevision(next,version(p))===0)continue
    Object.assign(p.props,{icalReason:reason,icalOff:true,icalSequence:next.sequence,icalStamp:next.stamp,
      icalStatus:cancel?text('已取消','Cancelled'):text('已移除','Removed')})
    if(head)p.props.icalBase=packed(head)
    write(p)
    if(cancel)plan.cancelled++
    else plan.removed++
  }
  // A cancellation can arrive before its instance is ever seen. Keep a
  // non-visible occurrence key for known series so an older export cannot
  // bring that event back. Unknown UIDs from unrelated notices are ignored.
  const known=new Map(plan.rows.map(p=>[String(p.props.icalUID),p.title]))
  for(const entry of cancelled.values()){
    const token=tokenOf(entry),when=entry.start.slice(0,10)
    const head=heads.get(token),base=series.get(token)
    if(!known.has(token)||when<range.from||when>range.to||base&&compareRevision(entry,base)<0)continue
    const props={icalDay:when,icalStart:entry.start.replace('T',' '),icalEnd:'',icalPlace:'',
      icalZone:entry.zone||text('全天','All day'),icalStatus:text('已取消','Cancelled'),
      icalUID:token,icalOccurrence:entry.occurrence,icalSequence:entry.sequence,icalStamp:entry.stamp,
      icalReason:'instance',icalOff:true,icalBase:packed(head||base||entry)}
    const tombstone=row(doc,plan.db,entry.title||known.get(token),props,{locked:true})
    plan.rows.push(tombstone)
    write(tombstone)
    plan.cancelled++
  }
  if(plan.rows.length>5000)throw new CalendarError('本日历记录已达上限，请缩小范围。','Calendar row limit reached. Select a smaller range.')
  plan.changed=!!plan.write.length||!details?.active||details.from!==range.from||details.to!==range.to
  return finish(plan,true,text)
}
