import type {CalendarFeed} from './calendar-feed.js'
import type {CalendarPlan,Projection} from './calendar-projection.js'
import type {Page} from './types.js'
import {calendarBytes,calendarInfo,CalendarError,readCalendar} from './calendar-feed.js'
import {calendarConflict,calendarDetails,calendarKey,calendarMismatch,findCalendar,planCalendar} from './calendar-projection.js'
import {openReceipt} from './import-receipt.js'
import {readUtf8Text} from './transfer-checks.js'
import {S,change,flush,hasPageAccess,sessionOwner} from './state.js'
import {dayKey,invalidateDB,trashed} from './model.js'
import {btn,closeModal,div,field,grow,h,input,L,modal,modalHead,note,pickFiles,toast} from './ui.js'

type Check=()=>void
type Preview={plan:CalendarPlan,key:string,before:string,disconnect:boolean}
type ReadHandle={getFile:(signal?:AbortSignal)=>Promise<File>,remote?:boolean}
type Subscription={file:ReadHandle,owns:CheckOwner,whole:boolean,active:boolean,stop:()=>void}
type Picker=Window&{showOpenFilePicker?:(options:object)=>Promise<ReadHandle[]>}
// Never persist a file capability. A tab switch to another account or
// workspace invalidates handles, even if it later returns to this page.
const sessions=new WeakMap<object,Map<string,Subscription>>()
type CheckOwner=()=>boolean
function handles(){
  const owner=S.team||S.store
  if(!owner)throw notReady()
  let map=sessions.get(owner)
  if(!map)sessions.set(owner,map=new Map())
  for(const [id,saved] of map)if(!saved.owns()){saved.stop();map.delete(id)}
  return map
}
const scope=()=>JSON.stringify([location.origin,S.team?['team',S.team.info.workspace?.id||'',S.team.info.user.id]:
  [S.store?.private?'server':'browser',window.boundlessPath||'']])
const notReady=()=>Error(L('请核对连接和保存状态，重新预览。','Check your connection and saved changes, then preview again.'))
const privateOnly=()=>Error(L('仅可更新你本人拥有且未共享的私有日历。','Update only private, unshared calendars that you own.'))
const snapshot=(p?:Projection)=>p?JSON.stringify(p):''
function current(key:string){
  const {doc,team}=S
  if(!doc)throw notReady()
  const data=findCalendar(doc,key)
  if(!data)return
  const {db,host,rows}=data
  for(const p of [host,...rows]){
    if(trashed(doc,p)||!hasPageAccess(p)||team?.bodyPending?.(p.id))throw calendarConflict()
    if(team){
      const published=team.info.published as Record<string,number>|undefined
      const outgoing=team.info.outgoing as Record<string,boolean>|undefined
      if(!team.info.owners[p.id]||team.role(p)!==5||team.info.areas[p.id]!=='mine'||
         outgoing?.[p.id]||(published?.[p.id]||0)>Date.now())throw privateOnly()
    }
  }
  if(team&&(team.info.dbRoles[db.id]!==5||team.info.schemaLocked[db.id]||
     team.info.readOnly[db.id]?.length||team.info.rules?.[db.id]))throw privateOnly()
  return data
}
async function complete(key:string,check:Check){
  const roots=Object.keys(S.doc!.pages).filter(id=>id.startsWith('ics1'+key.slice(0,32)))
  const ids=[...roots,...Object.values(S.doc!.dbs).filter(db=>roots.includes(db.page)).flatMap(db=>db.order)]
  const ready=S.team?.waitForPages?.(ids)
  if(ready&&!await ready)throw notReady()
  check()
  return current(key)
}
async function save(preview:Preview,check:Check){
  const {key,before,plan}=preview
  const {host,db,write}=plan
  await flush()
  check()
  if(S.team&&!await S.team.connected())throw notReady()
  check()
  await complete(key,check)
  const assertCurrent=()=>{
    check()
    if(S.status!=='saved'||S.disconnected)throw notReady()
    const live=current(key)
    if(snapshot(live)!==before)throw calendarConflict()
    const doc=S.doc!
    if(!live&&(Object.hasOwn(doc.pages,host.id)||Object.hasOwn(doc.dbs,db.id)))throw calendarConflict()
    const allowed=new Set(live?.db.order)
    if(write.some(p=>Object.hasOwn(doc.pages,p.id)&&!allowed.has(p.id)))throw calendarConflict()
  }
  const {store,team}=S
  const context=team?await team.importScope?.():store?.local?{
    db:store.local,store:'workspace',scope:scope(),active:()=>store===S.store&&!S.team,
  }:undefined
  assertCurrent()
  const receipt=await openReceipt(context&&{...context,scope:context.scope+'\0calendar-v1'},key)
  async function apply(){
    assertCurrent()
    if(receipt?.previous&&receipt.previous.phase!=='preparing'&&receipt.previous.root!==host.id)throw calendarConflict()
    if(!plan.changed){
      if(receipt?.previous?.phase==='submitted')await receipt.committed()
      return
    }
    const max=S.store?.config?.maxDocument
    if(max){
      const doc=S.doc!
      const pages={...doc.pages,[host.id]:host,...Object.fromEntries(write.map(p=>[p.id,p]))}
      if(new Blob([JSON.stringify({...doc,pages,dbs:{...doc.dbs,[db.id]:db}})]).size>max-1024)
        throw Error(L('工作区空间不足，请缩小日期范围。','Not enough workspace space. Select a smaller range.'))
    }
    await receipt?.prepare(host.id)
    assertCurrent()
    let applied=false
    change(preview.disconnect?L('断开日历','Disconnect calendar'):L('更新只读日历','Update read-only calendar'),()=>{
      const doc=S.doc!
      doc.pages[host.id]=host
      for(const p of write)doc.pages[p.id]=p
      if(!before||db.order.length!==doc.dbs[db.id].order.length)doc.dbs[db.id]=db
      invalidateDB(doc.dbs[db.id],doc)
      if(!doc.home)doc.home=host.id
      applied=true
    },false,null,'','loaded')
    if(!applied)throw notReady()
    try{await receipt?.submitted([host.id])}finally{await flush()}
    check()
    if(S.status!=='saved'||S.base?.pages[host.id]?.blocks[0]?.html!==host.blocks[0].html||
       write.some(p=>!S.base?.pages[p.id])||S.base?.dbs[db.id]?.order.length!==db.order.length)throw notReady()
    await receipt?.committed()
  }
  if(receipt)await receipt.exclusive(apply)
  else await apply()
}

// An opt-in timer belongs to this tab and login. Always use the same
// projection and conflict checks as a manual preview, including after I/O.
const refreshInterval=15*60*1000
function remember(id:string,file:ReadHandle|undefined,auto:boolean,whole:boolean){
  const map=handles()
  map.get(id)?.stop()
  map.delete(id)
  if(!file)return
  const owns=sessionOwner(),controller=new AbortController()
  const {signal}=controller
  let timer=0,running=false,next=Date.now()+refreshInterval
  const stop=()=>{
    controller.abort()
    window.clearInterval(timer)
    entry.active=false
  }
  const entry:Subscription={file,owns,whole,active:auto,stop}
  map.set(id,entry)
  const forget=()=>{stop();if(map.get(id)===entry)map.delete(id)}
  window.addEventListener('bl:end',forget,{once:true,signal})
  if(!auto)return
  function check(){
    if(signal.aborted||!owns()||!S.doc||map.get(id)!==entry||S.team?.public||S.team?.paused)throw notReady()
  }
  async function refresh(){
    if(!owns()){forget();return}
    if(running||signal.aborted||document.hidden||Date.now()<next||S.disconnected||S.status!=='saved'||
       document.querySelector('#dialog > *')||navigator.onLine===false)return
    running=true
    try{
      check()
      const host=S.doc!.pages[id]
      if(!host||host.trash){forget();return}
      const {key,active,from,to,zone}=calendarDetails(host)
      if(!active){forget();return}
      const prior=await complete(key,check)
      if(!prior||prior.host.id!==id)throw calendarConflict()
      const before=snapshot(prior)
      const latest=await entry.file.getFile(signal)
      check()
      const text=await readUtf8Text(latest,'',calendarBytes)
      check()
      const feed=readCalendar(text,{from,to,zone})
      const name=prior.db.title
      if(await calendarKey(scope(),feed.identity,name,feed.name)!==key)throw calendarMismatch()
      check()
      const plan=await planCalendar(key,name,prior,feed,whole,L)
      check()
      if(snapshot(current(key))!==before)throw calendarConflict()
      if(!plan.changed)return
      if(S.status!=='saved'||document.querySelector('#dialog > *'))return
      await save({plan,key,before,disconnect:false},check)
      if(S.pageId===id&&!S.peekId)S.render()
      toast(L('日历自动更新','Calendar refreshed')+' · '+summary(plan))
    }catch{
      if(!owns()){forget();return}
      if(signal.aborted)return
      stop()
      toast(L('已暂停日历自动更新，请在「更新日历」中核对来源与权限。','Automatic calendar updates paused. Check the source and access in Update calendar.'))
    }finally{
      running=false
      next=Date.now()+refreshInterval
    }
  }
  timer=window.setInterval(()=>void refresh(),60000)
  document.addEventListener('visibilitychange',()=>void refresh(),{signal})
  window.addEventListener('online',()=>void refresh(),{signal})
}
function subscription(address:string):ReadHandle{
  const url=address.trim()
  if(!/^(https|webcal):\/\//i.test(url))throw Error(L('请填写 HTTPS 或 webcal 日历直链。','Enter an HTTPS or webcal calendar URL.'))
  const team=S.team
  return {remote:true,async getFile(signal){
    if(!team?.readCalendarFeed||team!==S.team)throw notReady()
    const text=await team.readCalendarFeed(url,signal||new AbortController().signal)
    return new File([text],'calendar.ics',{type:'text/calendar'})
  }}
}

function summary(plan:CalendarPlan){
  const {added,updated,cancelled,removed,stale}=plan
  return [L('新增 '+added,added+' new'),L('更新 '+updated,updated+' updated'),L('取消 '+cancelled,cancelled+' cancelled'),
    L('移除 '+removed,removed+' removed'),stale?L('忽略旧版 '+stale,stale+' older entries ignored'):''].filter(Boolean).join(' · ')
}
function safeLabel(value:string){
  const label=value.replace(/\s+/g,' ').trim()
  if(!label||label.length>150||/:\/\/|[?&][\w-]+=/.test(label))
    throw Error(L('请填写简短的日历名称，不要粘贴订阅地址。','Enter a short calendar name. Leave out subscription URLs.'))
  return label
}
export function openCalendarImport(file?:File,target?:Page){
  if(!S.doc||S.team&&(S.team.public||!S.team.canNew(null)))return
  const owns=sessionOwner()
  let details:ReturnType<typeof calendarDetails>|undefined
  try{if(target)details=calendarDetails(target)}catch{
    const error=calendarConflict()
    toast(L(error.message,error.english))
    return
  }
  const db=target?.blocks[1]?.db
  const source=db&&S.doc.dbs[db]?.title||''
  const caption=L('只读日历同步','Read-only calendar sync')
  const body=div('modal-body calendar-import-body'),footer=div('modal-foot')
  const status=div({class:'calendar-import-status',role:'status','aria-live':'polite'})
  const year=new Date().getFullYear()
  const label=input(source,L('日历名称','Calendar name'),null,{maxlength:150,readOnly:!!target})
  const zone=input(details?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',
    L('显示时区','Display time zone'),null,{maxlength:128,readOnly:!!target})
  const from=input(details?.from||year+'-01-01',L('开始日期','Start date'),null,{type:'date'})
  const to=input(details?.to||(year+1)+'-12-31',L('结束日期','End date'),null,{type:'date'})
  const whole=h('input',{type:'checkbox'})
  const automatic=h('input',{type:'checkbox'})
  const autoRow=h('label','calendar-import-check',automatic,
    L('本次会话自动更新（页面可见时每 15 分钟）','Auto-update every 15 minutes while this tab is visible'))
  autoRow.hidden=true
  const address=input('',L('日历订阅地址','Calendar feed URL'),null,
    {type:'password',autocomplete:'off',spellcheck:false,placeholder:'https://… / webcal://…',maxlength:4096})
  const controller=new AbortController()
  const fileName=div('calendar-import-source')
  const picker=window as Picker
  let busy=false,cancelled=false,raw='',handle:ReadHandle|undefined
  const dialog=modal([modalHead(caption),body,footer],{title:caption,cls:'calendar-import',width:550,close:()=>{cancelled=true;controller.abort()}})
  function check(){
    if(cancelled||!owns()||!dialog.isConnected)throw new DOMException('Cancelled','AbortError')
    if(!S.doc||S.team&&(S.team.paused||S.team.public||!S.team.canNew(null)))throw notReady()
  }
  function message(text:string,error=false){
    status.textContent=text
    status.classList.toggle('failure',error)
  }
  async function task(run:()=>Promise<void>){
    if(busy)return
    try{
      check()
      busy=true
      body.inert=true
      footer.querySelectorAll('button').forEach(b=>{b.disabled=true})
      message(L('正在核对日历…','Checking calendar…'))
      await run()
      if(!cancelled)message('')
    }catch(e){
      if(cancelled||!dialog.isConnected||!owns())return
      if(e instanceof DOMException&&e.name==='AbortError')message('')
      else message(e instanceof CalendarError?L(e.message,e.english):e instanceof Error?e.message:L('请选择有效的 .ics 文件。','Choose a valid .ics file.'),true)
    }finally{
      busy=false
      body.inert=false
      footer.querySelectorAll('button').forEach(b=>{b.disabled=false})
    }
  }
  async function pick(file:File,capability?:ReadHandle){
    check()
    raw=''
    handle=undefined
    autoRow.hidden=true
    automatic.checked=false
    fileName.textContent=''
    const text=await readUtf8Text(file,file.name,calendarBytes)
    check()
    const info=calendarInfo(text)
    if(!target)label.value=safeLabel(info.name||file.name.replace(/\.ics$/i,''))
    fileName.textContent=(capability?.remote?L('已读取订阅','Feed loaded'):file.name)+(info.name?' · '+info.name:'')
    raw=text
    handle=capability
    address.value=''
    autoRow.hidden=!handle
    const saved=target&&handles().get(target.id)
    if(saved&&saved.file===handle){
      automatic.checked=saved.active
      whole.checked=saved.whole
    }
  }
  async function reread(selected:ReadHandle){
    let latest:File
    if(selected.remote)latest=await selected.getFile(controller.signal)
    else try{latest=await selected.getFile()}
    catch{throw Error(L('文件已移动或读取权限失效，请重新选择。','File moved or access expired. Select it again.'))}
    await pick(latest,selected)
  }
  function form(){
    const saved=target&&details?.active?handles().get(target.id):undefined
    const selectFile=btn('upload',L('选择 .ics 文件','Choose .ics file'),()=>task(async()=>{
      const [selected]=await pickFiles('.ics,text/calendar')
      if(selected)await pick(selected)
    }),'btn border')
    const keep=picker.showOpenFilePicker?btn('folder',L('本次会话记住文件','Remember for this session'),()=>task(async()=>{
      const [selected]=await picker.showOpenFilePicker!({multiple:false,types:[{description:'iCalendar',accept:{'text/calendar':['.ics']}}]})
      if(selected)await reread(selected)
    }),'btn border'):null
    const online=S.team?.readCalendarFeed&&S.team.aiEnabled!==false
    const urlTools=online?div('calendar-import-link',field(L('日历订阅地址','Calendar feed URL'),address),
      btn('link',L('读取订阅','Read feed'),()=>task(()=>reread(subscription(address.value))),'btn border')):null
    const pause=saved?.active?btn('pause',L('暂停自动更新','Pause auto-update'),()=>{
      remember(target!.id,saved.file,false,saved.whole)
      automatic.checked=false
      form()
      message(L('自动更新已暂停。','Automatic updates paused.'))
    },'btn border'):null
    body.replaceChildren(
      note(online?L('读取订阅或选择 .ics 文件，预览后保存到私有日历。','Read a feed or choose an .ics file, then preview and save to a private calendar.'):
        L('选择 .ics 文件，预览并确认后保存到私有日历。','Choose an .ics file, then review and save to a private calendar.')),
      ...(urlTools?[urlTools,note(L('工作区服务器通过 HTTPS 读取日历。地址只保留到此标签页刷新或关闭。','The workspace server reads an HTTPS feed. The address is held only in this tab until reload.'))]:[]),
      div('calendar-import-tools',selectFile,keep,
        saved?btn('history',saved.file.remote?L('重读订阅','Read feed again'):L('重读文件','Read file again'),()=>task(()=>reread(saved.file)),'btn border'):null,pause),
      fileName,autoRow,field(L('日历名称','Calendar name'),label),
      field(L('显示时区','Display time zone'),zone),
      note(L('例如 Asia/Shanghai 或 UTC+08:00。全天活动保留原日期。','Use a zone like Asia/Shanghai or UTC+08:00. All-day events keep their dates.')),
      div('calendar-import-range',field(L('开始日期','Start date'),from),field(L('结束日期','End date'),to)),
      h('label','calendar-import-check',whole,L('这是完整导出，将范围内缺少的活动标为已移除','Full export. Mark missing events in this range as removed.')),
      note(L('默认增量更新。取消或移除的活动仍可在历史表中查看。','Updates are incremental by default. Cancelled and removed events remain in history.')))
    footer.replaceChildren(status,...(details?.active?[btn(null,L('断开日历','Disconnect'),()=>task(()=>review(true)),'btn subtle')]:[]),grow(),
      btn(null,L('取消','Cancel'),closeModal,'btn border'),btn(null,L('预览同步','Preview sync'),()=>task(()=>review(false)),'btn primary'))
    body.scrollTop=0
  }
  async function review(disconnect:boolean){
    if(!disconnect&&address.value.trim())await reread(subscription(address.value))
    if(!disconnect&&!raw)throw Error(L('请先选择日历文件。','Choose a calendar file first.'))
    const name=safeLabel(label.value)
    const feed=disconnect?undefined:readCalendar(raw,{zone:zone.value.trim(),from:from.value,to:to.value})
    let key=details?.key||''
    if(disconnect){
      const owner=await calendarKey(scope(),'','')
      check()
      if(key.slice(0,12)!==owner.slice(0,12))throw calendarMismatch()
    }
    if(feed){
      const proposed=await calendarKey(scope(),feed.identity,name,feed.name)
      check()
      if(!key)key=proposed
      // A provider may send a stand-alone cancellation without a calendar UID.
      // Limit this exception to the explicitly opened calendar.
      if(key!==proposed&&!(target&&!feed.identity&&feed.method==='CANCEL'&&proposed.slice(0,12)===key.slice(0,12)))throw calendarMismatch()
    }
    const prior=await complete(key,check)
    if(target&&prior?.host.id!==target.id)throw calendarConflict()
    const before=snapshot(prior)
    const plan=await planCalendar(key,name,prior,feed,whole.checked,L)
    check()
    if(snapshot(current(key))!==before)throw calendarConflict()
    present({plan,key,before,disconnect},feed,!!prior&&!calendarDetails(prior.host).active)
  }
  function present(preview:Preview,feed:CalendarFeed|undefined,reconnect:boolean){
    const {plan,key,before,disconnect}=preview
    const {zone,from,to}=plan.range
    const action=disconnect?L('确认断开','Disconnect'):reconnect?L('重新连接','Reconnect'):
      !plan.changed?L('打开日历','Open calendar'):L('确认同步','Sync calendar')
    const first=plan.write[0]||plan.rows[0]
    body.replaceChildren(h('strong','',plan.host.title),
      note(disconnect?L('断开后保留已有活动，忘记本次会话中的文件。重新选择来源可继续更新。','Keep the snapshot and forget the session file. Select the source again to reconnect.'):
        !before?L('将创建独立的私有日历。','Create a separate private calendar.'):
        reconnect?L('将重新连接这个日历，保留原有记录。','Reconnect this calendar and retain prior entries.'):
        L('将更新已有日历。请核对文件与日历来自同一来源。','Update an existing calendar. Verify that the file belongs to this source.')),
      div('calendar-import-source',[zone,from+' → '+to].join(' · ')),
      div('calendar-import-summary',disconnect?L('保留 '+plan.rows.length+' 条记录','Keep '+plan.rows.length+' records'):summary(plan)))
    if(feed){
      const entries=plan.write.length?plan.write:plan.rows
      body.append(div('calendar-import-preview',entries.slice(0,80).map(p=>
        div('calendar-import-line',h('span','',String(p.props.icalStart)),h('strong','',p.title),h('span','',String(p.props.icalStatus))))))
      if(entries.length>80)body.append(note(L('预览前 80 条。','Showing the first 80 entries.')))
      if(feed.warnings.includes('dedup'))body.append(note(L('已按标识和版本合并重复活动。','Duplicate entries were merged by ID and revision.')))
      if(feed.warnings.includes('components'))body.append(note(L('忽略了待办事项等非活动内容。','Non-event components, such as to-dos, were skipped.')))
      if(handle&&automatic.checked)body.append(note(L('确认后，此标签页将在可见时每 15 分钟按当前范围自动同步。','After confirmation, this tab will sync this range every 15 minutes while visible.')))
      if(whole.checked)body.append(note(L('已选择完整导出。仅标记此日期范围内的缺失活动。','Full export selected. Missing entries will be marked only within these dates.')))
      body.append(note(L('只保存日程、时间、地点和描述。附件、参与者和提醒不会导入。','Save event details, times, locations and descriptions. Skip attachments, attendees and alarms.')))
    }
    body.scrollTop=0
    footer.replaceChildren(status,grow(),btn(null,L('返回','Back'),()=>{message('');form()},'btn border'),
      btn(null,action,()=>task(async()=>{
        await save(preview,check)
        check()
        const data=current(key)
        if(!data||data.host.id!==plan.host.id)throw calendarConflict()
        remember(data.host.id,disconnect?undefined:handle,automatic.checked,whole.checked)
        const view=data.host.blocks[1].views?.find(v=>v.layout==='calendar')
        const start=String(first?.props.icalStart||dayKey())
        if(view&&(!before||plan.write.length))S.month[view.id]=new Date(start.slice(0,7)+'-01T12:00:00')
        S.navigate(data.host)
        if(plan.changed)toast(disconnect?L('日历已断开','Calendar disconnected'):summary(plan))
      }),'btn primary'))
  }
  form()
  if(file)void task(()=>pick(file))
}
