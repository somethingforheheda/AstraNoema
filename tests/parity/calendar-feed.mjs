// Synthetic iCalendar fixtures only. No public feeds or real accounts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarError, readCalendar } from '../../public/calendar-feed.js'
import { calendarDetails, calendarKey, findCalendar, planCalendar } from '../../public/calendar-projection.js'
import { workspace } from '../../public/model.js'
import { withWorkspace,waitForEditor } from './browser.mjs'
import { note,setup,text } from './collab-fixture.mjs'

const year={from:'2026-01-01',to:'2026-12-31',zone:'UTC'}
const event=(uid,fields)=>['BEGIN:VEVENT','UID:'+uid,...fields,'END:VEVENT'].join('\r\n')
const ics=(events,headers=['X-WR-CALNAME:山间观察','UID:calendar-example'])=>
  ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//AstraNoema//Calendar Tests//EN',...headers,...events,'END:VCALENDAR',''].join('\r\n')
const series=(at,rule,props=[])=>event('bird',['SUMMARY:观鸟',at,'RRULE:'+rule,...props])
const read=(fields,range=year)=>readCalendar(ics(fields),range)
const starts=(...fields)=>read(fields).items.map(row=>row.start)
const weekly=series('DTSTART;TZID=America/New_York:20260301T090000','FREQ=WEEKLY;COUNT=3',['DURATION:PT1H30M'])
const asEN=(_zh,en)=>en
const bookKey=await calendarKey('A/work','calendar-example','山间观察')
const project=(prior,feed,whole=false)=>planCalendar(bookKey,'山间观察',prior,feed,whole,asEN)
const asDoc=p=>{
  const doc=workspace()
  doc.dbs[p.db.id]=p.db
  for(const row of [p.host,...p.rows])doc.pages[row.id]=row
  return doc
}

test('calendar respects local wall times through spring and fall, DST gaps and explicit ambiguities',()=>{
  const feed=read([weekly])
  assert.deepEqual(feed.items.map(row=>row.start),['2026-03-01T14:00:00','2026-03-08T13:00:00','2026-03-15T13:00:00'])
  assert.equal(feed.items[1].end,'2026-03-08T14:30:00')
  assert.deepEqual(starts(series('DTSTART;TZID=America/New_York:20260307T023000','FREQ=DAILY;COUNT=3')),
    ['2026-03-07T07:30:00','2026-03-09T06:30:00','2026-03-10T06:30:00'])
  assert.deepEqual(starts(event('ambiguous',['DTSTART;TZID=America/New_York:20261101T013000'])),['2026-11-01T05:30:00'])
  assert.deepEqual(starts(event('gap',['DTSTART;TZID=America/New_York:20260308T023000'])),['2026-03-08T07:30:00'])
  const full=read([event('day',['DTSTART;TZID=America/New_York:20260307T090000','DURATION:P1D'])])
  assert.equal(full.items[0].end,'2026-03-08T13:00:00')
})
test('calendar expands ordinal, set position, month end, week start and bounded yearly rules',()=>{
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20260131','FREQ=MONTHLY;COUNT=4')),
    ['2026-01-31','2026-03-31','2026-05-31','2026-07-31'])
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20260130','FREQ=MONTHLY;COUNT=4;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')),
    ['2026-01-30','2026-02-27','2026-03-31','2026-04-30'])
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20260126','FREQ=MONTHLY;BYDAY=-1MO;UNTIL=20260330')),
    ['2026-01-26','2026-02-23','2026-03-30'])
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20260103','FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU;WKST=SU;COUNT=4')),
    ['2026-01-03','2026-01-11','2026-01-17','2026-01-25'])
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20240430','FREQ=YEARLY;BYMONTH=4,9;BYMONTHDAY=-1')),
    ['2026-04-30','2026-09-30'])
  assert.deepEqual(starts(series('DTSTART;VALUE=DATE:20240229','FREQ=YEARLY')),[])
})
test('calendar handles exclusion, addition and moved or cancelled instances by original UTC key',()=>{
  const recur=series('DTSTART;TZID=America/New_York:20260301T090000','FREQ=WEEKLY;COUNT=4',
    ['DURATION:PT1H','EXDATE:20260308T130000Z','RDATE:20260322T130000Z,20260329T130000Z'])
  const moved=event('bird',['RECURRENCE-ID:20260315T130000Z','DTSTART:20260316T150000Z'])
  const cancelled=event('bird',['RECURRENCE-ID;TZID=America/New_York:20260322T090000','STATUS:CANCELLED'])
  const feed=read([moved,recur,cancelled])
  assert.deepEqual(feed.items.map(row=>row.start),['2026-03-01T14:00:00','2026-03-16T15:00:00','2026-03-29T13:00:00'])
  assert.equal(feed.items[1].occurrence,'2026-03-15T13:00:00Z')
  assert.equal(feed.items[1].end,'2026-03-16T16:00:00')
  assert.equal(feed.items[1].title,'观鸟')
  assert.deepEqual(feed.cancelled.map(row=>row.occurrence),['2026-03-08T13:00:00Z','2026-03-22T13:00:00Z'])
})
test('calendar treats all-day dates as labels, handles exact midnight and unfolded, escaped text',()=>{
  const feed=read([
    event('festival',['SUMMARY:桥\\, 山\\; 水','DTSTART;VALUE=DATE:20260310','DTEND;VALUE=DATE:20260313',
      'DESCRIPTION:第一行\\n第二行',' 续写','URL:https://ignore.invalid/a','ATTACH:https://ignore.invalid/b',
      'BEGIN:VALARM','DESCRIPTION:忽略提醒','END:VALARM']),
    event('late',['DTSTART:20260314T100000Z','DTEND:20260314T160000Z']),
  ],{...year,zone:'Asia/Shanghai'})
  const [a,b]=feed.items
  assert.deepEqual([a.first,a.last,a.end],['2026-03-10','2026-03-12','2026-03-13'])
  assert.equal(a.title,'桥, 山; 水')
  assert.equal(a.description,'第一行\n第二行续写')
  assert.doesNotMatch(JSON.stringify(feed),/ignore|忽略提醒/)
  assert.deepEqual([b.first,b.last,b.end],['2026-03-14','2026-03-14','2026-03-15T00:00:00'])
})
test('calendar selects the latest matching UID revision and rejects incomplete, conflicting or excessive input',()=>{
  const current=event('same',['SEQUENCE:2','DTSTAMP:20260301T030000Z','DTSTART:20260303T090000Z'])
  const older=event('same',['SEQUENCE:2','DTSTAMP:20260301T010000Z','DTSTART:20260302T090000Z'])
  assert.deepEqual(starts(older,current,older,current),['2026-03-03T09:00:00'])
  assert.throws(()=>read([current,current.replace('090000Z','080000Z')]),CalendarError)
  for(const props of [['DTSTART:20260230'],['DTSTART;TZID=Fictitious/Zone:20260102T100000'],['DTSTART:20260103','DTEND:20260102'],
    ['DTSTART:20260101','RRULE:FREQ=MINUTELY'],['DTSTART:20260101','RRULE:FREQ=DAILY;INTERVAL=0'],
    ['DTSTART:20260101','RRULE:FREQ=DAILY;BYHOUR=9'],['DTSTART:20260101','RRULE:FREQ=DAILY;COUNT=2;UNTIL=20270101']])
    assert.throws(()=>read([event('x',props)]),CalendarError)
  assert.throws(()=>readCalendar(ics([current]).slice(0,-20),year),CalendarError)
  assert.throws(()=>read([current],{...year,to:'2030-01-01'}),CalendarError)
  assert.throws(()=>read(Array.from({length:8},(_,i)=>event('e'+i,['DTSTART:20260101','RRULE:FREQ=DAILY']))),CalendarError)
})

test('calendar incremental replay reuses page IDs, preserves comments, isolates scopes and never mutates the preview input',async()=>{
  const old=await project(undefined,read([weekly]))
  assert.equal(old.rows.length,3)
  const p=old.rows[1],before=asDoc(old)
  p.comments=[{id:'comment',text:'个人备注',time:1}]
  const input=structuredClone(before)
  const prior=findCalendar(before,bookKey)
  const moved=event('bird',['RECURRENCE-ID:20260308T130000Z','SEQUENCE:2','DTSTART:20260309T090000Z','SUMMARY:改期'])
  const updated=await project(prior,read([moved]))
  assert.equal(updated.updated,1)
  assert.equal(updated.rows[1].id,p.id)
  assert.equal(updated.rows[1].blocks[0].id,p.blocks[0].id)
  assert.deepEqual(updated.rows[1].comments,p.comments)
  assert.equal(updated.rows[1].title,'改期')
  assert.deepEqual(before,input)
  assert.equal((await project(updated,read([moved]))).changed,false)
  assert.equal((await project(updated,read([weekly]))).stale,1)
  assert.equal(findCalendar(before,await calendarKey('B/work','calendar-example','山间观察')),undefined)
  assert.equal(findCalendar(before,await calendarKey('A/work','separate','山间观察')),undefined)
  assert.doesNotMatch(JSON.stringify(before),/bird|calendar-example/)
  assert.equal(old.host.locked,true)
  assert.equal(old.db.locked,true)
  assert.equal(old.rows.every(r=>r.locked),true)
  assert.deepEqual(old.db.order,old.rows.map(p=>p.id))
  const disconnected=await project(prior,undefined)
  assert.equal(calendarDetails(disconnected.host).active,false)
  assert.deepEqual(disconnected.rows,old.rows)
  assert.equal(calendarDetails((await project(disconnected,read([weekly]))).host).active,true)
})

test('calendar keeps cancellation tombstones across replay, distinguishes partial and full exports, and leaves unrelated UIDs alone',async()=>{
  const single=event('other',['DTSTART;VALUE=DATE:20260310','SUMMARY:另一个日程'])
  const plan=await project(undefined,read([weekly,single]))
  const partial=await project(plan,read([weekly]))
  assert.equal(partial.changed,false)
  const full=await project(plan,read([weekly]),true)
  assert.equal(full.removed,1)
  assert.equal(full.rows.length,4)
  const rid=event('bird',['SEQUENCE:2','RECURRENCE-ID:20260308T130000Z'])
  const cancelled=await project(plan,readCalendar(ics([rid],['METHOD:CANCEL']),year))
  assert.equal(cancelled.cancelled,1)
  assert.equal((await project(cancelled,read([weekly]))).changed,false)
  const all=await project(cancelled,read([event('bird',['STATUS:CANCELLED','SEQUENCE:3'])]))
  assert.equal(all.rows.filter(p=>p.props.icalOff).length,3)
  assert.equal((await project(all,read([weekly]))).changed,false)
  const restored=await project(all,read([weekly.replace('UID:bird','UID:bird\r\nSEQUENCE:4')]))
  assert.equal(restored.rows.filter(p=>p.props.icalOff).length,0)
  assert.deepEqual(restored.db.order,plan.db.order)
})
test('calendar remembers an excluded instance before its first sync, and retires a detached occurrence moved out of range',async()=>{
  const excluded=weekly.replace('END:VEVENT','EXDATE:20260308T130000Z\r\nEND:VEVENT')
  const first=await project(undefined,read([excluded]))
  assert.equal(first.added,2)
  assert.equal(first.cancelled,1)
  const marker=first.rows.find(r=>r.props.icalOff)
  assert.equal(marker.props.icalOccurrence,'2026-03-08T13:00:00Z')
  assert.equal((await project(first,read([excluded]))).changed,false)
  assert.equal((await project(first,read([weekly]))).changed,false)
  const restored=await project(first,read([weekly.replace('UID:bird','UID:bird\r\nSEQUENCE:2')]))
  assert.equal(restored.rows.find(r=>r.id===marker.id).props.icalOff,false)
  const outside=event('bird',['SEQUENCE:3','RECURRENCE-ID:20260315T130000Z','DTSTART:20270122T150000Z'])
  const moved=await project(restored,read([outside]))
  assert.equal(moved.removed,1)
  const old=moved.rows.find(r=>r.props.icalOccurrence==='2026-03-15T13:00:00Z')
  assert.equal(old.props.icalOff,true)
  const included=await project(moved,read([outside],{...year,to:'2027-08-01'}))
  assert.equal(included.rows.find(r=>r.id===old.id).props.icalDay,'2027-01-22')
  assert.equal(included.rows.find(r=>r.id===old.id).props.icalOff,false)
})
test('calendar retains equivalent-version detached exceptions on partial master replay',async()=>{
  const moved=event('bird',['RECURRENCE-ID:20260308T130000Z','DTSTART:20260309T150000Z'])
  const first=await project(undefined,read([weekly,moved]))
  const next=await project(first,read([weekly]))
  assert.equal(next.changed,false)
  assert.equal(next.rows[1].props.icalStart,'2026-03-09 15:00:00')
  const fromArchive=series('DTSTART:10000101T100000Z','FREQ=DAILY')
  assert.equal(read([fromArchive]).items.length,365)
})
test('calendar fails closed on missing, moved, unlocked or locally changed rows',async()=>{
  const plan=await project(undefined,read([weekly]))
  for(const mutate of [p=>{delete p.pages[plan.rows[0].id]},p=>{p.pages[plan.rows[1].id].parent=null},
    p=>{p.pages[plan.host.id].locked=false},p=>{p.pages[plan.rows[1].id].title='本地修改'},
    p=>{p.pages[plan.rows[1].id].blocks[0].html='本地备注'},p=>{p.dbs[plan.db.id].title='新名称'}]){
    const doc=structuredClone(asDoc(plan))
    mutate(doc)
    await assert.rejects(async()=>project(findCalendar(doc,bookKey),read([weekly])),CalendarError)
  }
})

const dialog=p=>p.locator('#dialog .calendar-import')
const action=(p,name)=>dialog(p).getByRole('button',{name,exact:true})
const submit=p=>dialog(p).locator('.modal-foot .primary')
const error=p=>dialog(p).locator('.calendar-import-status.failure')
const summary=p=>dialog(p).locator('.calendar-import-summary')
const refresh=p=>p.locator('#scroll .calendar-controls').getByRole('button',{name:'更新日历'})
async function start(base,browser){
  const env=await setup(base,browser)
  const initial=await env.admin('sync')
  const p=await env.open(initial.doc.home,true)
  const errors=[],outside=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(new URL(r.url()).origin!==base)outside.push(r.resourceType())})
  const inspect=async()=>{
    const head=await env.admin('sync')
    const calendars=Object.values(head.doc.pages).filter(p=>p.id.startsWith('ics1'))
    const host=calendars[0],db=host&&head.doc.dbs[host.blocks[1]?.db]
    return {head,calendars,host,db,rows:db?.order.map(id=>head.doc.pages[id])}
  }
  const shot=async label=>{
    if(process.env.BN_SHOTS)await p.screenshot({path:process.env.BN_SHOTS+'/ics-'+label+'.png',animations:'disabled'})
  }
  return {...env,initial,p,inspect,errors,outside,shot}
}
async function openImport(p){
  await p.locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]').first().click()
  await p.locator('#pop button').filter({hasText:/导入|Import/}).first().click()
  await p.getByRole('button',{name:'只读日历同步',exact:true}).click()
  await dialog(p).waitFor()
}
async function pick(p,text){
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),action(p,'选择 .ics 文件').click()])
  await chooser.setFiles({name:'personal.ics',mimeType:'text/calendar',buffer:Buffer.from(text)})
  await dialog(p).locator('.calendar-import-source').filter({hasText:'personal.ics'}).or(error(p)).first().waitFor()
}
async function review(p,text,initial=false){
  if(text)await pick(p,text)
  if(initial){
    await dialog(p).getByLabel('开始日期').fill(year.from)
    await dialog(p).getByLabel('结束日期').fill(year.to)
    await dialog(p).getByLabel('显示时区').fill('UTC')
  }
  await submit(p).click()
  await summary(p).or(error(p)).first().waitFor()
  if(await error(p).count())throw Error(await error(p).innerText())
}
async function save(p){
  await submit(p).click()
  await p.waitForFunction(()=>!document.querySelector('.calendar-import')||document.querySelector('.calendar-import-status.failure'))
  if(await error(p).count())throw Error(await error(p).innerText())
  await waitForEditor(p)
}
test('browser imports a private locked calendar and applies changed, cancelled and disconnected snapshots without rewriting notes',async()=>withWorkspace(async(base,browser)=>{
  const {p,initial,inspect,errors,outside,shot}=await start(base,browser)
  const camp=event('camp',['DTSTART;VALUE=DATE:20260307','DTEND;VALUE=DATE:20260310','SUMMARY:帐篷',
    'DESCRIPTION:<img src="https://ignore.invalid/x.png">','ATTACH:https://ignore.invalid/photo','URL:https://ignore.invalid/subscription'])
  const first=ics([weekly,camp])
  await openImport(p)
  await pick(p,first)
  await shot('form')
  await review(p,null,true)
  await shot('preview')
  assert.match(await summary(p).innerText(),/新增 4/)
  assert.equal((await inspect()).head.rev,initial.rev)
  await save(p)
  const saved=await inspect()
  assert.equal(saved.calendars.length,1)
  assert.equal(saved.rows.length,4)
  assert.equal(saved.host.locked&&saved.db.locked&&saved.rows.every(row=>row.locked),true)
  assert.deepEqual(saved.head.doc.pages[initial.doc.home],initial.doc.pages[initial.doc.home])
  assert.deepEqual(saved.rows.find(r=>r.title==='帐篷').props.icalDay,{start:'2026-03-07',end:'2026-03-09'})
  assert.doesNotMatch(JSON.stringify(saved.rows),/ignore\.invalid\/(photo|subscription)|<img/)
  await refresh(p).waitFor()
  await shot('calendar')
  const visibleRows=()=>p.locator('#scroll .record-calendar').evaluateAll(nodes=>new Set(nodes.map(n=>n.dataset.row)).size)
  assert.equal(await visibleRows(),4)
  assert.equal(await p.locator('#scroll .calendar-resize').count(),0)
  assert.equal(await p.locator('#scroll .month-cell [aria-label="在此日期新建"]').count(),0)
  await p.reload()
  await waitForEditor(p,saved.host.id)
  await refresh(p).click()
  await review(p,first)
  assert.equal(await submit(p).innerText(),'打开日历')
  await save(p)
  assert.equal((await inspect()).head.rev,saved.head.rev)
  await refresh(p).click()
  const moved=event('bird',['RECURRENCE-ID:20260308T130000Z','SEQUENCE:3','DTSTART:20260309T110000Z','SUMMARY:下一站'])
  const cancelled=event('bird',['RECURRENCE-ID:20260315T130000Z','SEQUENCE:2','STATUS:CANCELLED'])
  await review(p,ics([moved,cancelled]))
  assert.match(await summary(p).innerText(),/更新 1 · 取消 1/)
  await save(p)
  const second=await inspect()
  assert.deepEqual(second.db.order,saved.db.order)
  assert.equal(second.rows.find(r=>r.title==='下一站').props.icalDay,'2026-03-09')
  assert.equal(second.rows.filter(r=>r.props.icalOff).length,1)
  assert.equal(await visibleRows(),3)
  await refresh(p).click()
  await action(p,'断开日历').click()
  await summary(p).waitFor()
  await save(p)
  const disconnected=await inspect()
  assert.equal(calendarDetails(disconnected.host).active,false)
  assert.deepEqual(disconnected.rows,second.rows)
  await refresh(p).click()
  await review(p,first)
  assert.match(await summary(p).innerText(),/忽略旧版 2/)
  assert.equal(await submit(p).innerText(),'重新连接')
  await save(p)
  const resumed=await inspect()
  assert.equal(calendarDetails(resumed.host).active,true)
  assert.deepEqual(resumed.rows,second.rows)
  assert.deepEqual(resumed.head.doc.pages[initial.doc.home],initial.doc.pages[initial.doc.home])
  assert.deepEqual(outside,[])
  assert.deepEqual(errors,[])
}))

test('browser remembers only explicitly selected files for this session and converts UTC to local display dates',async()=>withWorkspace(async(base,browser)=>{
  const {p,errors,inspect,shot}=await start(base,browser)
  const timed=(n,title)=>event('night',['SEQUENCE:'+n,'DTSTART:20260308T153000Z','DTEND:20260308T171500Z','SUMMARY:'+title])
  const day=event('mark',['DTSTART;VALUE=DATE:20260308','SUMMARY:标记'])
  const source=ics([timed(1,'晚间'),day])
  await p.evaluate(file=>{
    window.testCalendar=file
    window.fileReads=0
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[{
      getFile:async()=>{
        window.fileReads++
        return new File([window.testCalendar],'selected.ics',{type:'text/calendar'})
      },
    }]})
  },source)
  await openImport(p)
  await action(p,'本次会话记住文件').click()
  await dialog(p).locator('.calendar-import-source').filter({hasText:'selected.ics'}).waitFor()
  await dialog(p).getByLabel('开始日期').fill(year.from)
  await dialog(p).getByLabel('结束日期').fill(year.to)
  await dialog(p).getByLabel('显示时区').fill('Asia/Shanghai')
  await review(p)
  assert.equal(await p.evaluate(()=>window.fileReads),1)
  await save(p)
  const first=await inspect()
  const night=first.rows.find(row=>row.title==='晚间')
  const all=first.rows.find(row=>row.title==='标记')
  assert.deepEqual(night.props.icalDay,{start:'2026-03-08',end:'2026-03-09'})
  assert.equal(night.props.icalStart,'2026-03-08 23:30:00')
  assert.equal(night.props.icalEnd,'2026-03-09 01:15:00')
  assert.equal(all.props.icalDay,'2026-03-08')
  assert.equal(await p.locator('.record-calendar[data-row="'+all.id+'"] .calendar-import-clock').count(),0)
  assert.equal(await p.locator('.record-calendar[data-row="'+night.id+'"] .calendar-import-clock:visible').innerText(),'23:30')
  assert.equal(await p.locator('.record-calendar[data-row="'+night.id+'"].continues-before .calendar-import-clock:visible').count(),0)
  await shot('times')
  await p.evaluate(file=>{window.testCalendar=file},ics([timed(2,'新活动'),day]))
  await refresh(p).click()
  assert.equal(await p.evaluate(()=>window.fileReads),1)
  await action(p,'重读文件').click()
  await review(p)
  assert.match(await summary(p).innerText(),/新增 0 · 更新 1/)
  await save(p)
  const second=await inspect()
  assert.equal(second.rows.find(row=>row.title==='新活动').id,night.id)
  assert.equal(await p.evaluate(()=>window.fileReads),2)
  await refresh(p).click()
  await action(p,'断开日历').click()
  await summary(p).waitFor()
  await save(p)
  await refresh(p).click()
  assert.equal(await action(p,'重读文件').count(),0)
  assert.equal(await p.evaluate(()=>window.fileReads),2)
  assert.deepEqual(errors,[])
}))
test('browser blocks mismatched sources, refuses a shared calendar update, and preserves unrelated original notes',async()=>withWorkspace(async(base,browser)=>{
  const {p,inspect,admin,editor,grant,initial,errors,open}=await start(base,browser)
  await openImport(p)
  await review(p,ics([weekly]),true)
  await save(p)
  const before=await inspect()
  assert.equal((await editor('sync')).doc.pages[before.host.id],undefined)
  await refresh(p).click()
  await pick(p,ics([weekly],['UID:other-calendar']))
  await submit(p).click()
  await error(p).waitFor()
  assert.match(await error(p).innerText(),/来源/)
  assert.equal((await inspect()).head.rev,before.head.rev)
  await action(p,'取消').click()
  await grant(before.host.id,1)
  await p.reload()
  await waitForEditor(p,before.host.id)
  const reader=await open(before.host.id)
  assert.equal(await refresh(reader).count(),0)
  await refresh(p).click()
  await pick(p,ics([event('personal',['DTSTART:20260401','SUMMARY:绝不泄露给共享读者'])]))
  await submit(p).click()
  await error(p).waitFor()
  assert.match(await error(p).innerText(),/私有日历|权限/)
  const after=await admin('sync')
  assert.deepEqual(after.doc.pages[initial.doc.home],initial.doc.pages[initial.doc.home])
  assert.deepEqual(after.doc.pages[before.host.id],before.host)
  assert.doesNotMatch(JSON.stringify((await editor('sync')).doc),/绝不泄露给共享读者/)
  assert.deepEqual(errors,[])
}))
test('browser supports a narrow mobile form, hand-picked complete exports and explicit provider cancellations',async()=>withWorkspace(async(base,browser)=>{
  const {p,inspect,errors,shot}=await start(base,browser)
  const other=event('other',['DTSTART:20260310','SUMMARY:其它事项'])
  await openImport(p)
  await p.setViewportSize({width:390,height:760})
  await pick(p,ics([weekly,other]))
  await shot('mobile')
  assert.equal(await dialog(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&!el.innerText.includes('null')),true)
  await review(p,null,true)
  await shot('mobile-preview')
  await save(p)
  await p.setViewportSize({width:1440,height:900})
  await refresh(p).click()
  await dialog(p).getByRole('checkbox').check()
  await review(p,ics([weekly]))
  assert.match(await summary(p).innerText(),/移除 1/)
  await save(p)
  const after=await inspect()
  assert.equal(after.rows.find(p=>p.title==='其它事项').props.icalOff,true)
  await refresh(p).click()
  await review(p,ics([event('bird',['SEQUENCE:2','RECURRENCE-ID:20260308T130000Z'])],['METHOD:CANCEL']))
  assert.match(await summary(p).innerText(),/取消 1/)
  await save(p)
  const cancelled=await inspect()
  assert.equal(cancelled.rows.find(p=>p.props.icalOccurrence==='2026-03-08T13:00:00Z').props.icalOff,true)
  assert.deepEqual(errors,[])
}))

test('browser refuses duplicate preview races, changed rows and permission drift before applying a calendar',async()=>withWorkspace(async(base,browser)=>{
  const {p,initial,admin,seed,inspect,errors,open,grant,editor}=await start(base,browser)
  const other=await open(initial.doc.home,true)
  const file=ics([weekly])
  await openImport(p)
  await review(p,file,true)
  await openImport(other)
  await review(other,file,true)
  await save(p)
  await submit(other).click()
  await error(other).waitFor()
  const before=await inspect()
  assert.equal(before.calendars.length,1)
  await refresh(p).click()
  const sensitive=ics([event('secret',['DTSTART:20260402','SUMMARY:仅本人可见'])])
  await review(p,sensitive)
  await grant(before.host.id,1)
  await submit(p).click()
  await error(p).waitFor()
  assert.doesNotMatch(JSON.stringify((await editor('sync')).doc),/仅本人可见/)
  assert.equal((await inspect()).rows.length,before.rows.length)
  await action(p,'返回').click()
  await action(p,'取消').click()
  await p.goto(base+'/#/'+initial.doc.home)
  await p.reload()
  await waitForEditor(p,initial.doc.home)
  const second=ics([weekly],['X-WR-CALNAME:未共享来源','UID:distinct'])
  await openImport(p)
  await review(p,second,true)
  await save(p)
  const head=await admin('sync')
  const host=Object.values(head.doc.pages).find(v=>v.title==='未共享来源')
  const row=head.doc.pages[head.doc.dbs[host.blocks[1].db].order[0]]
  await refresh(p).click()
  await review(p,second.replace('SUMMARY:观鸟','SUMMARY:远眺'))
  await seed(admin,[{...row,title:'另一窗口手动修改'}])
  await submit(p).click()
  await error(p).waitFor()
  assert.equal((await admin('sync')).doc.pages[row.id].title,'另一窗口手动修改')
  assert.deepEqual(errors,[])
}))

test('browser creates and refreshes a calendar without fetching the rest of a 1,000-page workspace',
  {skip:!process.env.BOUNDLESS_TEAM_BIN},async()=>withWorkspace(async(base,browser)=>{
  const {admin,seed,open}=await setup(base,browser)
  for(let i=0;i<1000;i+=200)await seed(admin,Array.from({length:200},(_,j)=>note('original'+(i+j),[
    text('detail'+(i+j),'石桥与新月。'.repeat(40)+(i+j)),
  ])))
  const initial=await admin('sync')
  const staged=await admin('sync',{openPages:['original750']})
  assert.ok(staged.deferredBodies.includes('original999'))
  const p=await open('original750',true)
  const batches=[],writes=[],errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{
    if(!r.url().endsWith('/api/team')||r.method()!=='POST')return
    const data=r.postDataJSON()
    if(data.action==='page-bodies')batches.push({ids:Object.keys(data.pages),prefetch:data.prefetch})
    if(data.action==='commit')writes.push(data.delta)
  })
  await p.locator('#sidebar .bl-side-settings').click()
  await p.locator('#dialog .bl-settings-nav-btn',{hasText:/^(导入|Import)$/}).click()
  await p.locator('#dialog .bl-set-card').filter({hasText:/只读日历同步/}).click()
  await review(p,ics([weekly]),true)
  await save(p)
  const created=await admin('sync')
  const host=Object.values(created.doc.pages).find(v=>v.title==='山间观察')
  const db=created.doc.dbs[host.blocks[1].db]
  assert.deepEqual(Object.keys(writes[0].dbs),[db.id])
  assert.deepEqual(new Set(Object.keys(writes[0].pages)),new Set([host.id,...db.order]))
  await refresh(p).click()
  await review(p,ics([event('newEvent',['SUMMARY:第 4 件','DTSTART:20260812'])]))
  await save(p)
  const after=await admin('sync')
  const changed=after.doc.dbs[db.id]
  assert.equal(changed.order.length,4)
  assert.deepEqual(Object.keys(writes[1].dbs),[db.id])
  assert.deepEqual(new Set(Object.keys(writes[1].pages)),new Set([host.id,changed.order.at(-1)]))
  for(const [id,page] of Object.entries(initial.doc.pages))assert.deepEqual(after.doc.pages[id],page)
  const originals=batches.flatMap(b=>b.ids.filter(id=>id.startsWith('original')))
  assert.ok(originals.length<=16,'Unexpected read of '+originals.length+' unrelated pages')
  assert.deepEqual(errors,[])
}))

test('BUG-066: timed milestones accept equal endpoints and explicit zero, but reject malformed or negative spans',()=>{
  const at='DTSTART:20260601T090000Z'
  const timed=(...end)=>read([event('milestone',[at,...end])]).items[0]
  for(const line of ['DTEND:20260601T090000Z','DURATION:PT0S','DURATION:PT0M'])assert.deepEqual(timed(line),timed())
  for(const line of ['DTEND:20260601T085959Z','DURATION:PT','DURATION:P','DURATION:-PT1S'])assert.throws(()=>timed(line),CalendarError)
})
test('BUG-067: yearly BYMONTHDAY expands in every month unless BYMONTH limits it (RFC 5545 section 3.3.10)',()=>{
  const at='DTSTART;VALUE=DATE:20260315'
  const events=rule=>starts(series(at,'FREQ=YEARLY'+rule))
  assert.deepEqual(events(''),['2026-03-15'])
  assert.deepEqual(events(';BYMONTH=3;BYMONTHDAY=15'),events(''))
  assert.deepEqual(events(';BYMONTHDAY=15'),Array.from({length:10},(_,i)=>'2026-'+String(i+3).padStart(2,'0')+'-15'))
})

test('calendar accepts a trailing RRULE separator and cancellations with no start', async () => {
  const begin = 'DTSTART:20260601T090000Z'
  const feed = read([series(begin, 'FREQ=DAILY;COUNT=3;')])
  assert.deepEqual(feed.items.map(row => row.start),
    ['2026-06-01T09:00:00', '2026-06-02T09:00:00', '2026-06-03T09:00:00'])
  const prior = await project(undefined, feed)
  const extras = ['EXDATE:20260602T090000Z', 'RDATE:20260604T090000Z']
  const cancellation = readCalendar(ics([event('bird', ['SEQUENCE:1', ...extras])], ['METHOD:CANCEL']), year)
  const after = await project(prior, cancellation)
  assert.equal(after.rows.filter(r => r.props.icalOff).length, 3)
  assert.throws(() => read([series(begin, 'FREQ=DAILY;;COUNT=3')]), CalendarError)
  assert.throws(() => read([event('bird', extras)]), CalendarError)
  assert.throws(() => read([event('bird', [begin, 'EXDATE:20260602'])]), CalendarError)
})

test('timed rules expand, filter and de-duplicate before applying positions and counts',()=>{
  const at='DTSTART:20260101T090000Z'
  const times=rule=>starts(series(at,rule))
  assert.deepEqual(times('FREQ=DAILY;BYHOUR=16,9,9;BYMINUTE=30,0;BYSETPOS=1,-1;COUNT=4'),[
    '2026-01-01T09:00:00','2026-01-01T16:30:00','2026-01-02T09:00:00','2026-01-02T16:30:00'])
  assert.deepEqual(times('FREQ=HOURLY;BYHOUR=9,11;BYMINUTE=0,30;COUNT=4'),[
    '2026-01-01T09:00:00','2026-01-01T09:30:00','2026-01-01T11:00:00','2026-01-01T11:30:00'])
  assert.deepEqual(times('FREQ=MINUTELY;INTERVAL=10;BYSECOND=0,15;COUNT=3'),[
    '2026-01-01T09:00:00','2026-01-01T09:00:15','2026-01-01T09:10:00'])
  assert.deepEqual(times('FREQ=SECONDLY;INTERVAL=20;UNTIL=20260101T090040Z'),[
    '2026-01-01T09:00:00','2026-01-01T09:00:20','2026-01-01T09:00:40'])
  assert.deepEqual(times('FREQ=YEARLY;BYYEARDAY=1,60,-1'),[
    '2026-01-01T09:00:00','2026-03-01T09:00:00','2026-12-31T09:00:00'])
  assert.deepEqual(times('FREQ=YEARLY;BYWEEKNO=1,-1;BYDAY=TH'),['2026-01-01T09:00:00','2026-12-31T09:00:00'])
  for(const rule of ['DAILY;BYSECOND=61','DAILY;BYMINUTE=60','MINUTELY;BYHOUR=24','DAILY;BYWEEKNO=2',
    'MONTHLY;BYYEARDAY=5','YEARLY;BYWEEKNO=1;BYDAY=1MO','YEARLY;BYYEARDAY=0','SECONDLY'])
    assert.throws(()=>times('FREQ='+rule),CalendarError,rule)
})

test('calendar fixed offsets cross midnight, preserve all-day dates and reject malformed offsets',()=>{
  const fields=[series('DTSTART;TZID="UTC+05:45":20260102T001500','FREQ=DAILY;COUNT=2'),
    event('day',['DTSTART;VALUE=DATE:20260102'])]
  assert.deepEqual(starts(...fields),['2026-01-01T18:30:00','2026-01-02','2026-01-02T18:30:00'])
  assert.deepEqual(read(fields,{...year,zone:'GMT-0330'}).items.map(e=>e.start),
    ['2026-01-01T15:00:00','2026-01-02','2026-01-02T15:00:00'])
  assert.throws(()=>read(fields,{...year,zone:'UTC+29:00'}),CalendarError)
  assert.throws(()=>read(fields,{...year,zone:'-0860'}),CalendarError)
})

test('timezone aliases, DST position filters, floating overrides and PERIOD exceptions retain the source instant',()=>{
  const alias=['BEGIN:VTIMEZONE','TZID:Vendor/Local','X-LIC-LOCATION:America/New_York','END:VTIMEZONE']
  const source=series('DTSTART;TZID=Vendor/Local:20260307T023000','FREQ=DAILY;BYHOUR=2,3;BYSETPOS=1;COUNT=3')
  const eventSet=readCalendar(ics([source,...alias]),{...year,zone:'Asia/Kolkata'})
  assert.deepEqual(eventSet.items.map(e=>e.start),['2026-03-07T13:00:00','2026-03-08T13:00:00','2026-03-09T12:00:00'])
  const moved=event('bird',['RECURRENCE-ID:20260308T090000','DTSTART;TZID=China Standard Time:20260308T090000'])
  const expected=['2026-03-01T14:00:00','2026-03-08T01:00:00','2026-03-15T13:00:00']
  assert.deepEqual(starts(moved,weekly),expected)
  const older=weekly.replace('America/New_York','Asia/Shanghai')
  const updated=e=>e.replace('UID:bird','UID:bird\r\nSEQUENCE:2')
  assert.deepEqual(starts(updated(moved),updated(weekly),older),expected)
  const rdates=series('DTSTART:20260101T080000Z','FREQ=DAILY;COUNT=2',[
    'DURATION:PT1H','RDATE;VALUE=PERIOD:20260102T080000Z/PT2H,20260103T090000Z/20260103T093000Z'])
  assert.deepEqual(read([rdates]).items.map(r=>r.end),['2026-01-01T09:00:00','2026-01-02T10:00:00','2026-01-03T09:30:00'])
  assert.throws(()=>read([rdates.replace('PT2H','PT0S')]),CalendarError)
})

test('browser auto-updates a confirmed subscription in place and stops on pause',async()=>withWorkspace(async(base,browser)=>{
  const {p,inspect,errors,outside}=await start(base,browser)
  const address='webcal://calendar.example/public/demo.ics?example=synthetic'
  let reads=0
  await p.route('**/api/calendar',async route=>{
    assert.equal(route.request().postDataJSON().url,address)
    reads++
    const text=ics([event('monthly',['DTSTART:20260610T120000Z','SEQUENCE:'+reads,'SUMMARY:会议 '+reads])])
    await route.fulfill({json:{text}})
  })
  await p.clock.install()
  await openImport(p)
  await dialog(p).getByLabel('日历订阅地址').fill(address)
  await action(p,'读取订阅').click()
  await dialog(p).getByLabel(/本次会话自动更新/).check()
  await review(p,null,true)
  assert.equal(reads,1)
  await save(p)
  const before=await inspect()
  assert.equal(before.rows[0].title,'会议 1')
  assert.ok(!JSON.stringify(before).includes('calendar.example'))
  await p.clock.fastForward(14*60000)
  assert.equal(reads,1)
  const updated=p.waitForResponse(r=>r.url().endsWith('/api/team')&&r.request().postDataJSON()?.action==='commit')
  await p.clock.fastForward(61000)
  await updated
  const after=await inspect()
  assert.equal(after.rows[0].title,'会议 2')
  assert.equal(after.rows[0].id,before.rows[0].id)
  assert.equal(after.host.id,before.host.id)
  await refresh(p).click()
  await action(p,'暂停自动更新').click()
  await action(p,'取消').click()
  await p.clock.fastForward(16*60000)
  assert.equal(reads,2)
  assert.deepEqual(outside,[])
  assert.deepEqual(errors,[])
}))

test('a remembered file never auto-applies another calendar or continues polling after a mismatch',async()=>withWorkspace(async(base,browser)=>{
  const {p,inspect,errors}=await start(base,browser)
  const original=ics([event('event1',['DTSTART:20260202T090000Z','SUMMARY:原日程'])])
  await p.clock.install()
  await p.evaluate(text=>{
    window.timesRead=0
    window.showOpenFilePicker=async()=>[{async getFile(){
      window.timesRead++
      const raw=window.timesRead===1?text:text.replace('calendar-example','another-feed').replace('原日程','不应导入')
      return new File([raw],'test.ics',{type:'text/calendar'})
    }}]
  },original)
  await openImport(p)
  await action(p,'本次会话记住文件').click()
  await dialog(p).getByLabel(/本次会话自动更新/).check()
  await review(p,null,true)
  await save(p)
  const before=await inspect()
  await p.clock.fastForward(16*60000)
  await p.getByText(/已暂停日历自动更新/).first().waitFor()
  await p.clock.fastForward(16*60000)
  assert.equal(await p.evaluate(()=>window.timesRead),2)
  assert.deepEqual((await inspect()).rows,before.rows)
  assert.deepEqual(errors,[])
}))
