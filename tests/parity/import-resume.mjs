import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeZip } from '../../public/archive.js'
import { importFingerprint } from '../../public/import-receipt.js'
import { checkMarkdown, planCSV } from '../../public/import-plan.js'
import { parseCSVTable } from '../../public/migration.js'
import { col } from '../../public/model.js'
import { withWorkspace, newOwner, waitForEditor } from './browser.mjs'
import { setup } from './collab-fixture.mjs'

const pack=async (first='first')=>Buffer.from(await (await writeZip([
  {path:'notes.md',data:'# 笔记\n\n[甲](a.bin)\n\n[乙](b.bin)\n\n导入中断后继续'},
  {path:'a.bin',data:first},
  {path:'b.bin',data:'second'}
])).arrayBuffer())
test('file receipts distinguish content and folder paths without relying on modification times',async()=>{
  const f=(name,text)=>new File([text],name,{lastModified:1})
  const a=f('sample.md','one'),b=f('b.md','two')
  const original=await importFingerprint('folder',[a,b])
  assert.ok(original)
  assert.equal(await importFingerprint('folder',[b,a]),original)
  assert.notEqual(await importFingerprint('folder',[f('sample.md','two'),b]),original)
  assert.notEqual(await importFingerprint('folder',[f('other.md','one'),b]),original)
  const z=await pack()
  assert.equal(await importFingerprint('zip',[f('a.zip',z)]),await importFingerprint('zip',[f('renamed.zip',z)]))
  const abort=new AbortController()
  await assert.rejects(()=>importFingerprint('zip',[f('large.zip',Buffer.alloc(5*1024*1024))],abort.signal,()=>abort.abort()),{name:'AbortError'})
})
async function fixture(base,browser,large=false){
  const {cookie,authenticated}=await newOwner(base)
  const sync=async()=>{
    const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action:'sync'})})
    assert.equal(r.status,200)
    return r.json()
  }
  let start=await sync()
  if(large){
    let rev=start.rev
    for(let batch=0;batch<1200;batch+=200){
      const pages=Object.fromEntries(Array.from({length:200},(_,index)=>{
        const id='library'+(batch+index)
        return [id,{id,parent:null,title:'试验笔记 '+id,created:1,updated:1,props:{},
          blocks:[{id:'text'+id,type:'text',html:'与这次表格合并无关的独立正文。'.repeat(16)+id}]}]
      }))
      const response=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({
        action:'commit',since:rev,access:start.access,versions:{pages:{},dbs:{}},request:randomUUID(),delta:{pages},
      })})
      assert.equal(response.status,200)
      rev=(await response.json()).rev
    }
    start=await sync()
  }
  // The media worker can claim the tab between upload 1 and commit.
  // Keep these deliberate network failures visible to Playwright's routes.
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:900}})
  const [name,...value]=cookie.split('=')
  await context.addCookies([{name,value:value.join('='),url:base}])
  const page=await context.newPage()
  const errors=[],batches=[],writes=[]
  context.on('request',r=>{
    if(r.url()!==base+'/api/team'||r.method()!=='POST')return
    const data=r.postDataJSON()
    if(data?.action==='page-bodies')batches.push(Object.keys(data.pages))
    if(data?.action==='commit')writes.push(data.delta)
  })
  page.context().on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
  page.on('pageerror',e=>errors.push(e.message))
  const load=async (p,id=start.doc.home)=>{
    p.setDefaultTimeout(6000)
    await p.emulateMedia({reducedMotion:'reduce'})
    await p.goto(base+'/#/'+id)
    await waitForEditor(p,id)
  }
  await load(page)
  const choose=async(p,buffer,name='pack.zip')=>{
    await p.locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]').first().click()
    await p.locator('#pop button').filter({hasText:/导入|Import/}).first().click()
    const action=p.locator('#dialog button').filter({hasText:/^Notion [^)]*\(\.zip\)/})
    const [select]=await Promise.all([p.waitForEvent('filechooser'),action.click()])
    await select.setFiles({name,mimeType:'application/zip',buffer})
    await p.locator('#dialog .modal-foot .primary').last().waitFor()
  }
  const receipts=async p=>p.evaluate(async()=>{
    const read=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
    const db=await read(indexedDB.open('boundless-team-cache-v1'))
    try{return await read(db.transaction('imports').objectStore('imports').getAll())}
    finally{db.close()}
  })
  return {page,sync,start,load,choose,receipts,errors,authenticated,batches,writes}
}
// A page route may disappear before pagehide retries a pending commit.
// Model an outage in just this tab until it closes. For a lost reply,
// send one real request, verify its HTTP status and hide it from the app.
async function interruptCommit(p,accepted){
  await p.evaluate(accepted=>{
    const send=window.fetch.bind(window)
    let attempted=false
    window.fetch=async(url,options)=>{
      if(!String(url).endsWith('/api/team')||typeof options?.body!=='string'||
          JSON.parse(options.body).action!=='commit')return send(url,options)
      if(!attempted){
        attempted=true
        window.interruptedStatus=accepted?(await send(url,options)).status:0
      }
      throw new TypeError('Failed to fetch')
    }
  },accepted)
  return async()=>{
    await p.waitForFunction(()=>Number.isInteger(window.interruptedStatus),null,{timeout:12000})
    assert.equal(await p.evaluate(()=>window.interruptedStatus),accepted?200:0)
  }
}
const submit=p=>p.locator('#dialog .modal-foot .primary').last().click()
const ack=p=>p.waitForResponse(r=>r.url().endsWith('/api/team')&&r.request().postDataJSON()?.action==='commit')

test('ZIP resumes verified attachments after a reload and stale windows cannot duplicate a submitted import',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,start,load,choose,receipts,errors,authenticated}=await fixture(base,browser)
  const zip=await pack()
  const sent=[],heads=[]
  await p.route('**/api/assets*',async r=>{
    if(r.request().method()!=='POST')return r.continue()
    sent.push(r.request().postDataBuffer().toString())
    if(sent.length===2)return r.abort('connectionfailed')
    return r.continue()
  })
  await p.route('**/api/assets/*',async r=>{
    if(r.request().method()==='HEAD')heads.push(r.request().url())
    return r.continue()
  })
  const other=await p.context().newPage()
  await load(other)
  await choose(other,zip)
  await choose(p,zip)
  assert.deepEqual(await receipts(p),[])
  await submit(p)
  await p.locator('#toast').filter({hasText:/网络|中断/}).waitFor()
  assert.deepEqual(sent,['first','second'])
  assert.equal((await sync()).rev,start.rev)
  const partial=await receipts(p)
  assert.equal(partial.find(r=>r.phase==='preparing')?.completed,1)
  assert.ok(!/pack\.zip|notes\.md|a\.bin|导入中断/.test(JSON.stringify(partial)))
  await p.reload()
  await waitForEditor(p,start.doc.home)
  await choose(p,zip,'renamed.zip')
  assert.match(await p.locator('.modal-body').innerText(),/上次已上传 1 个附件/)
  if(process.env.BN_SHOTS)await p.screenshot({path:process.env.BN_SHOTS+'/import-resume.png'})
  const ok=ack(p)
  await submit(p)
  assert.equal((await ok).status(),200)
  assert.deepEqual(sent,['first','second','second'])
  assert.equal(heads.length,1)
  const current=await sync()
  await p.waitForFunction(async()=>{
    const read=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
    const db=await read(indexedDB.open('boundless-team-cache-v1'))
    try{return (await read(db.transaction('imports').objectStore('imports').getAll())).some(r=>r.phase==='committed')}
    finally{db.close()}
  })
  const values=await receipts(p)
  const [header]=values.filter(r=>r.phase==='committed')
  const targets=values.find(r=>r.ids)?.ids
  assert.equal(targets.length,1)
  assert.equal(current.doc.pages[targets[0]].parent,header.root)
  assert.ok(current.doc.pages[header.root])
  assert.equal(header.completed,2)
  assert.equal(Object.keys(current.doc.pages).length,Object.keys(start.doc.pages).length+2)
  await submit(other)
  await other.locator('#toast').filter({hasText:'另一窗口'}).waitFor()
  assert.equal((await sync()).rev,current.rev)
  await other.close()
  const renamed={...current.doc.pages[header.root],title:'协作者更新后的原页'}
  const res=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({
    action:'commit',since:current.rev,access:current.access,request:randomUUID(),versions:{pages:{[header.root]:current.versions.pages[header.root]},dbs:{}},delta:{pages:{[header.root]:renamed}}
  })})
  assert.equal(res.status,200)
  await p.reload()
  await waitForEditor(p,header.root)
  await choose(p,zip)
  await p.getByRole('button',{name:'打开原页'}).click()
  await waitForEditor(p,header.root)
  assert.equal((await sync()).doc.pages[header.root].title,renamed.title)
  await choose(p,await pack('other'))
  assert.equal(await p.locator('.import-replay').count(),0)
  await p.keyboard.press('Escape')
  await choose(p,zip)
  await p.getByRole('button',{name:'另存一份'}).click()
  const copy=ack(p)
  await submit(p)
  assert.equal((await copy).status(),200)
  const final=await sync()
  assert.equal(Object.keys(final.doc.pages).length,Object.keys(current.doc.pages).length+2)
  assert.equal(final.doc.pages[header.root].title,renamed.title)
  await p.locator('#sidebar .bl-ws-top').click()
  await p.getByText('退出登录',{exact:true}).first().click()
  await p.waitForSelector('.bl-gate')
  assert.deepEqual(await receipts(p),[])
  assert.deepEqual(errors,[])
}))
test('reopening a ZIP after the server accepted it but the editor missed the reply opens its original root',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,start,load,choose,receipts,errors}=await fixture(base,browser)
  const zip=await pack()
  const saved=await interruptCommit(p,true)
  await choose(p,zip)
  await submit(p)
  await saved()
  const context=p.context()
  await p.close()
  const reopened=await context.newPage()
  await load(reopened)
  const first=await sync()
  assert.equal(first.rev,start.rev+1)
  const [pending]=(await receipts(reopened)).filter(r=>r.phase==='submitted')
  assert.ok(first.doc.pages[pending.root])
  await choose(reopened,zip)
  await reopened.getByRole('button',{name:'打开原页'}).click()
  await waitForEditor(reopened,pending.root)
  assert.equal((await sync()).rev,first.rev)
  assert.deepEqual(errors,[])
}))

test('file conversion reports use physical lines, preserve empty cells and never mutate the source database',()=>{
  const origin={headers:[],lines:[],heading:1,blanks:0}
  const raw='\r\nName,Count,Date,Tags,Owner,Owner\r\n"Two\r\nlines",0,2026-03-07,Red,Bea,1\r\n'+
    ',,,,,\r\nOne,invalid,2026-02-31,Other,Unknown,2\r\nTwo,,,Blue,,'
  const sheet={...parseCSVTable(raw,'sample.csv','Field ','empty',false,origin),origin}
  assert.deepEqual(origin.headers,['Name','Count','Date','Tags','Owner','Owner'])
  assert.deepEqual(origin.lines,[3,6,7])
  assert.equal(origin.blanks,2)
  const db={id:'table',page:'host',order:[],seq:0,templates:[],columns:[
    col('title','Name'),col('number','Count'),col('date','Date'),col('select','Tags',undefined,{options:[
      {name:'Red',color:'red'},{name:'Blue',color:'blue'}]}),col('person','Owner'),
  ]}
  const before=structuredClone(db)
  const fields=sheet.top.map((name,i)=>({name,type:db.columns[i]?.type||'text',target:db.columns[i]?.id||'skip'}))
  const plan=planCSV('sample.csv',sheet,fields,db,{people:[{id:'bea',name:'Bea'}],allowNew:false,readOnly:[]})
  assert.deepEqual(before,db)
  const [,count,date,tags,owner]=db.columns
  assert.equal(plan.records[0].title,'Two\nlines')
  assert.equal(plan.records[0].props[count.id],0)
  assert.deepEqual(plan.records[0].props[owner.id],['bea'])
  assert.equal(plan.records[1].props[tags.id],undefined)
  assert.equal(plan.records[1].props[date.id],undefined)
  assert.equal(plan.records[2].props[count.id],undefined)
  assert.equal(plan.records[2].props[date.id],undefined)
  assert.deepEqual(plan.issues.map(x=>[x.line,x.column,x.kind]),[
    [2,6,'header'],[2,6,'skipped'],[6,2,'number'],[6,3,'date'],[6,4,'option'],[6,5,'person'],
  ])
  const report={count:0,issues:[]}
  const body='~~~\n#### Code heading\n~~~\n#### Tiny heading\n![local](pic.jpg)'
  checkMarkdown(report,'note.md','# Title\n\n'+body,body)
  assert.deepEqual(report.issues.map(x=>[x.line,x.kind]),[[6,'heading'],[7,'unresolved']])
})

async function chooseDocument(p,name,contents,merge=false){
  const csv=/\.(csv|tsv)$/i.test(name)
  let pick
  if(merge){
    await p.locator('#scroll .database .view-settings').first().click()
    await p.locator('#pop .item').filter({hasText:/更多设置|More settings/}).click()
    pick=p.locator('#pop .item').filter({hasText:/合并 CSV|Merge with CSV/})
  }else{
    await p.locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]').first().click()
    await p.locator('#pop button').filter({hasText:/导入|Import/}).first().click()
    pick=p.locator('#dialog button').filter({hasText:csv?/CSV \/ TSV/:/Markdown (?:或纯文本|or plain text)/})
  }
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),pick.click()])
  await chooser.setFiles({name,mimeType:csv?'text/csv':'text/plain',buffer:Buffer.from(contents)})
}
async function edit(base,auth,head,page){
  const response=await fetch(base+'/api/team',{method:'POST',headers:auth,body:JSON.stringify({
    action:'commit',since:head.rev,access:head.access,request:randomUUID(),
    versions:{pages:{[page.id]:head.versions.pages[page.id]},dbs:{}},delta:{pages:{[page.id]:page}},
  })})
  assert.equal(response.status,200)
}
const replay=p=>p.locator('#dialog .import-replay')
const sheet=p=>p.locator('#dialog .csv-fields')
const chooseCopy=p=>replay(p).getByRole('button',{name:/另存一份|再追加一份/}).click()
const shot=async (p,name)=>{
  if(process.env.BN_SHOTS)await p.screenshot({path:process.env.BN_SHOTS+'/transfer-'+name+'.png',animations:'disabled'})
}
async function importRows(p){
  await sheet(p).waitFor()
  const [response]=await Promise.all([ack(p),submit(p)])
  assert.equal(response.status(),200)
  await sheet(p).waitFor({state:'detached'})
  // Only a new CSV has a host in the same delta. Navigation waits for the
  // local receipt after the HTTP response; merging keeps the current editor.
  const {delta}=response.request().postDataJSON()
  const host=Object.values(delta.dbs||{}).find(db=>db?.page&&delta.pages?.[db.page])
  if(host)await waitForEditor(p,host.page)
}
test('a single text file keeps the fast path, preserves manual edits and requires an explicit duplicate or same-name copy',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,start,sync,receipts,authenticated,errors}=await fixture(base,browser)
  const file='field-note.txt',contents='文字第一行\n\n  保留下一行缩进'
  const first=ack(p)
  await chooseDocument(p,file,contents)
  assert.equal((await first).status(),200)
  const head=await sync()
  const original=Object.values(head.doc.pages).find(v=>v.title==='field-note')
  assert.equal(original.blocks[2].html,'  保留下一行缩进')
  await waitForEditor(p,original.id)
  await edit(base,authenticated,head,{...original,title:'我的修改'})
  await p.reload()
  await waitForEditor(p,original.id)
  await chooseDocument(p,file,contents)
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/内容或位置已变化/)
  await shot(p,'text-edited')
  await replay(p).getByRole('button',{name:'打开原页'}).click()
  await waitForEditor(p,original.id)
  await chooseDocument(p,file,contents+'\n新版本')
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/同名文件内容已变化/)
  assert.equal(Object.keys((await sync()).doc.pages).length,Object.keys(start.doc.pages).length+1)
  const saved=ack(p)
  await chooseCopy(p)
  assert.equal((await saved).status(),200)
  const end=await sync()
  assert.equal(end.doc.pages[original.id].title,'我的修改')
  assert.equal(Object.keys(end.doc.pages).length,Object.keys(start.doc.pages).length+2)
  assert.doesNotMatch(JSON.stringify(await receipts(p)),/field-note|文字第一行|我的修改|下一行/)
  assert.deepEqual(errors,[])
}))
test('Markdown and same-named archive members locate conversion losses before any write',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,start,sync,choose,errors}=await fixture(base,browser)
  const markdown='# 山下\n\n#### 小标题\n![照片](folder/picture.jpg)\n~~~md\n#### 字面值'
  await chooseDocument(p,'draft.md',markdown)
  const preview=p.locator('#dialog .import-notes')
  await preview.waitFor()
  const details=await preview.innerText()
  assert.match(details,/draft\.md · 第 3 行/)
  assert.match(details,/第 4 行/)
  assert.match(details,/第 5 行/)
  assert.doesNotMatch(details,/第 6 行/)
  await shot(p,'markdown')
  await p.keyboard.press('Escape')
  const archive=Buffer.from(await (await writeZip([
    {path:'east/read.md',data:'# East\n\nText'},
    {path:'east/report.csv',data:'Name,Amount,Amount\nA,5,0'},
    {path:'west/read.md',data:'# West\n\n#### Extra\n![unknown](missing.png)'},
  ])).arrayBuffer())
  await choose(p,archive,'directions.zip')
  const losses=p.locator('#dialog .import-issues')
  await losses.waitFor()
  assert.match(await losses.innerText(),/west\/read\.md · 第 4 行/)
  assert.doesNotMatch(await losses.innerText(),/east\/read\.md/)
  assert.match(await losses.innerText(),/east\/report\.csv · 第 1 行 · 第 3 列/)
  const paths=p.locator('#dialog .import-sources').first()
  await paths.locator('summary').click()
  assert.match(await paths.innerText(),/east\/read\.md/)
  assert.match(await paths.innerText(),/west\/read\.md/)
  const fields=p.locator('#dialog .import-archive-fields')
  await fields.locator('summary').click()
  assert.match(await fields.innerText(),/east\/report\.csv · 3 · Amount/)
  assert.match(await fields.innerText(),/Amount 2 · 数字/)
  await shot(p,'archive')
  await p.keyboard.press('Escape')
  assert.equal((await sync()).rev,start.rev)
  assert.deepEqual(errors,[])
}))

const csv='名称,数量,日期,备注,备注\n计划,0,2026-01-01,北,南\n再出发,1,2026-01-02,,'
test('CSV creation handles duplicate headings, races, rename replay and a deliberately requested second copy',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,start,load,receipts,errors}=await fixture(base,browser)
  const other=await p.context().newPage()
  await load(other)
  await chooseDocument(other,'daily.csv',csv)
  await sheet(other).waitFor()
  await chooseDocument(p,'daily.csv',csv)
  await sheet(p).waitFor()
  assert.equal((await sync()).rev,start.rev)
  await p.locator('.import-sources summary').click()
  const preview=p.locator('.import-csv-summary')
  assert.match(await preview.innerText(),/备注 2/)
  assert.match(await preview.innerText(),/第 1 行 · 第 5 列/)
  await shot(p,'csv-new')
  await importRows(p)
  const created=await sync()
  const db=Object.values(created.doc.dbs).find(d=>d.title==='daily')
  assert.ok(db)
  assert.deepEqual(db.columns.map(c=>c.name),['名称','数量','日期','备注','备注 2'])
  assert.equal(created.doc.pages[db.order[0]].props[db.columns[1].id],0)
  assert.equal(created.doc.pages[db.order[1]].props[db.columns[3].id],undefined)
  await submit(other)
  await other.locator('#toast').filter({hasText:/另一窗口/}).waitFor()
  assert.equal((await sync()).rev,created.rev)
  await other.close()
  await chooseDocument(p,'renamed.csv',csv)
  await replay(p).waitFor()
  assert.doesNotMatch(await replay(p).innerText(),/内容或位置已变化/)
  await chooseCopy(p)
  await importRows(p)
  const next=await sync()
  assert.equal(Object.keys(next.doc.dbs).length,Object.keys(created.doc.dbs).length+1)
  assert.deepEqual(next.doc.dbs[db.id],db)
  assert.doesNotMatch(JSON.stringify(await receipts(p)),/daily|renamed|备注|再出发|2026-01/)
  assert.deepEqual(errors,[])
}))
test('CSV merge shows the original cell lines, updates the target once and rejects changed rows after preview',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,receipts,errors,authenticated}=await fixture(base,browser)
  await chooseDocument(p,'daily.csv',csv)
  await importRows(p)
  const before=await sync()
  const db=Object.values(before.doc.dbs).find(d=>d.title==='daily')
  const patch='名称,数量,日期,补充\n"第一\n行",0,2026-04-02,0\n\n第二行,not-a-number,2026-02-30,1'
  await chooseDocument(p,'patch.csv',patch,true)
  await sheet(p).waitFor()
  const summary=p.locator('#dialog .import-csv-summary')
  assert.match(await summary.innerText(),/第 5 行 · 第 2 列/)
  assert.match(await summary.innerText(),/第 5 行 · 第 3 列/)
  assert.match(await p.locator('#dialog .modal-body').innerText(),/跳过 1 个空行/)
  assert.equal((await sync()).rev,before.rev)
  await shot(p,'csv-merge')
  await p.setViewportSize({width:390,height:745})
  await shot(p,'csv-mobile')
  assert.ok(await p.locator('#dialog .modal-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await p.setViewportSize({width:1440,height:900})
  await importRows(p)
  const added=await sync()
  const table=added.doc.dbs[db.id],records=table.order.map(id=>added.doc.pages[id])
  assert.equal(table.order.length,4)
  assert.equal(table.columns.filter(c=>c.name==='补充').length,1)
  assert.equal(records[2].title,'第一\n行')
  assert.equal(records[2].props[db.columns[1].id],0)
  assert.equal(records[3].props[db.columns[1].id],undefined)
  assert.deepEqual(records.slice(0,2),db.order.map(id=>before.doc.pages[id]))
  await chooseDocument(p,'patch.csv',patch,true)
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/再次追加/)
  assert.doesNotMatch(await replay(p).innerText(),/内容或位置已变化/)
  assert.equal((await sync()).rev,added.rev)
  await chooseCopy(p)
  await sheet(p).waitFor()
  await edit(base,authenticated,added,{...records[2],title:'另一个窗口的改动'})
  await submit(p)
  await p.locator('#toast').filter({hasText:/权限已变化|目标数据库/}).waitFor()
  const changed=await sync()
  assert.equal(changed.doc.dbs[db.id].order.length,4)
  assert.equal(changed.doc.pages[records[2].id].title,'另一个窗口的改动')
  await p.reload()
  await waitForEditor(p,db.page)
  await chooseDocument(p,'patch.csv',patch,true)
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/内容或位置已变化/)
  await chooseCopy(p)
  await importRows(p)
  const final=await sync()
  assert.equal(final.doc.dbs[db.id].order.length,6)
  assert.equal(final.doc.pages[records[2].id].title,'另一个窗口的改动')
  assert.doesNotMatch(JSON.stringify(await receipts(p)),/patch\.csv|not-a-number|改动|第二行|补充/)
  assert.deepEqual(errors,[])
}))
test('reselecting CSV after a missed acknowledgement opens the original table, even after a reload',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,start,load,receipts,errors}=await fixture(base,browser)
  const saved=await interruptCommit(p,true)
  await chooseDocument(p,'daily.csv',csv)
  await sheet(p).waitFor()
  await submit(p)
  await saved()
  const context=p.context()
  await p.close()
  const reopened=await context.newPage()
  await load(reopened)
  const first=await sync()
  assert.equal(first.rev,start.rev+1)
  const pending=(await receipts(reopened)).find(r=>r.phase==='submitted')
  assert.ok(first.doc.pages[pending.root])
  await chooseDocument(reopened,'daily.csv',csv)
  await replay(reopened).waitFor()
  assert.equal((await receipts(reopened)).find(r=>r.root===pending.root).phase,'committed')
  await replay(reopened).getByRole('button',{name:'打开原页'}).click()
  await waitForEditor(reopened,pending.root)
  assert.equal((await sync()).rev,first.rev)
  assert.deepEqual(errors,[])
}))

test('a missing CSV target or receipt cannot silently re-create an edited table',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,authenticated,receipts,errors}=await fixture(base,browser)
  // The server can acknowledge the write and the preview can close before
  // the browser finishes recording the receipt. Delay just that callback.
  await p.evaluate(()=>{
    const put=IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put=function(value,...args){
      if(this.name==='imports'&&value?.phase==='committed'){
        IDBObjectStore.prototype.put=put
        const tx=this.transaction,done=tx.oncomplete
        tx.oncomplete=event=>{window.finishCSV=()=>done.call(tx,event)}
      }
      return put.call(this,value,...args)
    }
  })
  await chooseDocument(p,'daily.csv',csv)
  let landed=false
  const importing=importRows(p).then(()=>{landed=true})
  await p.waitForFunction(()=>!!window.finishCSV)
  const first=await sync(),db=Object.values(first.doc.dbs).find(d=>d.title==='daily')
  assert.equal(landed,false,'an acknowledged commit is not yet a mounted editor')
  await p.evaluate(()=>window.finishCSV())
  await importing
  assert.equal(new URL(p.url()).hash,'#/'+db.page)
  const last=first.doc.pages[db.order.at(-1)]
  await edit(base,authenticated,first,{...last,trash:Date.now(),removedAt:Date.now()})
  await p.reload()
  await waitForEditor(p,db.page)
  const before=await sync()
  await chooseDocument(p,'daily.csv',csv)
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/记录或回执不可用/)
  await p.keyboard.press('Escape')
  assert.equal((await sync()).rev,before.rev)
  const values=await receipts(p)
  assert.ok(values.some(r=>r.ids?.includes(last.id)))
  await p.evaluate(async()=>{
    const read=request=>new Promise((ok,fail)=>{request.onsuccess=()=>ok(request.result);request.onerror=()=>fail(request.error)})
    const db=await read(indexedDB.open('boundless-team-cache-v1'))
    try{
      const tx=db.transaction('imports','readwrite')
      const store=tx.objectStore('imports')
      const keys=await read(store.getAllKeys())
      for(const key of keys)if(String(key).endsWith('\0pages'))store.delete(key)
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=reject})
    }finally{db.close()}
  })
  assert.ok(!(await receipts(p)).some(r=>r.ids))
  await chooseDocument(p,'daily.csv',csv)
  await replay(p).waitFor()
  assert.match(await replay(p).innerText(),/记录或回执不可用/)
  await replay(p).getByRole('button',{name:'打开原页'}).click()
  assert.equal((await sync()).rev,before.rev)
  assert.deepEqual(errors,[])
}))
test('CSV merge receipts are scoped to their source database and TSV mapping stays independent',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,errors}=await fixture(base,browser)
  const file='source.tsv',data='标题\t数量\n原来\t5',extra='标题\t数量\n追加\t1'
  await chooseDocument(p,file,data)
  await importRows(p)
  const initial=await sync()
  const first=Object.values(initial.doc.dbs).find(d=>d.title==='source')
  await chooseDocument(p,'changes.tsv',extra,true)
  await importRows(p)
  await chooseDocument(p,'other.tsv',data+'\n第二张表\t0')
  await importRows(p)
  await chooseDocument(p,'changes.tsv',extra,true)
  await sheet(p).waitFor()
  assert.equal(await replay(p).count(),0)
  await importRows(p)
  const end=await sync(),second=Object.values(end.doc.dbs).find(d=>d.title==='other')
  assert.equal(end.doc.dbs[first.id].order.length,2)
  assert.equal(second.order.length,3)
  assert.notEqual(end.doc.dbs[first.id].order.at(-1),second.order.at(-1))
  assert.deepEqual(errors,[])
}))

test('1,200-page CSV creation and lost merge acknowledgements stay scoped across two tabs without draining bodies',
  {skip:!process.env.BOUNDLESS_TEAM_BIN},async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,start,load,errors,batches,writes,receipts}=await fixture(base,browser,true)
  const other=await p.context().newPage()
  await load(other)
  for(const current of [p,other]){
    await chooseDocument(current,'large.csv',csv)
    await sheet(current).waitFor()
  }
  await importRows(p)
  const first=await sync()
  const db=Object.values(first.doc.dbs).find(d=>d.title==='large')
  assert.equal(db.order.length,2)
  await submit(other)
  await other.locator('#toast').filter({hasText:/另一窗口/}).waitFor()
  await other.close()
  const accepted=await interruptCommit(p,true)
  const patch='名称,数量\n一次追加,5'
  await chooseDocument(p,'patch.csv',patch,true)
  await sheet(p).waitFor()
  await submit(p)
  await accepted()
  const context=p.context()
  await p.close()
  const restored=await context.newPage()
  await load(restored,db.page)
  await chooseDocument(restored,'patch.csv',patch,true)
  await replay(restored).waitFor()
  assert.match(await replay(restored).innerText(),/再次追加/)
  const final=await sync()
  assert.equal(final.doc.dbs[db.id].order.length,3)
  const row=final.doc.dbs[db.id].order.at(-1)
  assert.ok((await receipts(restored)).some(r=>r.root===row&&r.phase==='committed'))
  assert.equal(writes.length,2)
  assert.deepEqual(new Set(Object.keys(writes[0].pages)),new Set([db.page,...db.order]))
  assert.deepEqual(Object.keys(writes[1].pages),[row])
  assert.deepEqual(Object.keys(writes[1].dbs),[db.id])
  for(const [id,p] of Object.entries(start.doc.pages))assert.deepEqual(final.doc.pages[id],p)
  const read=batches.flat().filter(id=>id.startsWith('library'))
  assert.ok(read.length<=48,'unexpectedly read '+read.length+' unrelated pages')
  assert.deepEqual(errors,[])
}))
test('a collaborator losing access between a CSV preview and submit cannot append or extend its schema',async()=>withWorkspace(async(base,browser)=>{
  const {admin,grant,open}=await setup(base,browser)
  const host=(await admin('sync')).doc.home
  const owner=await open(host,true)
  await chooseDocument(owner,'original.csv',csv)
  await importRows(owner)
  const original=await admin('sync')
  const db=Object.values(original.doc.dbs).find(d=>d.title==='original')
  await grant(db.page,4)
  const p=await open(db.page)
  const errors=[],writes=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(r.url()===base+'/api/team'&&r.postDataJSON()?.action==='commit')writes.push('commit')})
  await chooseDocument(p,'external.csv','名称,新增的列\n待取消的内容,本地资料',true)
  await sheet(p).waitFor()
  const stale=await p.locator('#dialog .modal-foot .primary').elementHandle()
  await grant(db.page,1)
  await stale.evaluate(el=>el.click())
  await p.waitForFunction(()=>!document.querySelector('.csv-fields')||document.querySelector('#toast')?.textContent.includes('权限'))
  await p.reload()
  await waitForEditor(p,db.page)
  const end=await admin('sync')
  assert.deepEqual(end.doc.dbs[db.id],db)
  assert.doesNotMatch(JSON.stringify(end.doc.pages),/待取消的内容|本地资料/)
  assert.deepEqual(writes,[])
  assert.deepEqual(errors,[])
}))

for(const acknowledged of [false,true])test(
  acknowledged?'a lost CSV acknowledgement followed by a peer edit stays in review and never overwrites the peer':
    'an unsubmitted multi-row CSV draft still needs explicit restoration on a partial workspace',
  {skip:!process.env.BOUNDLESS_TEAM_BIN,timeout:30000},async()=>withWorkspace(async(base,browser)=>{
    const {page:p,sync,load,authenticated,errors}=await fixture(base,browser,true)
    await chooseDocument(p,'initial.csv',csv)
    await importRows(p)
    const initial=await sync()
    const table=Object.values(initial.doc.dbs).find(v=>v.title==='initial')
    const stopped=await interruptCommit(p,acknowledged)
    const extra='名称,数量\n追加甲,4\n追加乙,8'
    await chooseDocument(p,'failed.csv',extra,true)
    await sheet(p).waitFor()
    await submit(p)
    await stopped()
    await p.waitForFunction(async()=>{
      const read=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
      const db=await read(indexedDB.open('boundless-team-cache-v1'))
      try{
        const list=await read(db.transaction('drafts').objectStore('drafts').getAll())
        return list.some(item=>item.delta?.dbs&&Object.keys(item.delta.pages||{}).length===2)
      }finally{db.close()}
    })
    const context=p.context()
    await p.close()
    const before=await sync()
    const order=before.doc.dbs[table.id].order
    assert.equal(order.length,acknowledged?4:2)
    const last=order.at(-1)
    if(acknowledged)await edit(base,authenticated,before,{...before.doc.pages[last],title:'协作者改过这一行'})
    const restored=await context.newPage()
    await load(restored,table.page)
    const draft=restored.getByRole('dialog',{name:'发现未同步的修改'})
    await draft.waitFor({timeout:12000})
    const confirm=draft.getByRole('button',{name:'恢复修改',exact:true})
    assert.equal((await sync()).doc.dbs[table.id].order.length,order.length)
    if(acknowledged){
      assert.match(await draft.innerText(),/无法直接恢复/)
      assert.equal(await confirm.count(),0)
      await draft.getByRole('button',{name:'稍后'}).click()
      const final=await sync()
      assert.equal(final.doc.pages[last].title,'协作者改过这一行')
      assert.deepEqual(final.doc.dbs[table.id].order,order)
    }else{
      const [response]=await Promise.all([ack(restored),confirm.click()])
      assert.equal(response.status(),200)
      const final=await sync()
      assert.equal(final.doc.dbs[table.id].order.length,4)
      assert.equal(final.doc.pages[final.doc.dbs[table.id].order.at(-1)].title,'追加乙')
      await chooseDocument(restored,'failed.csv',extra,true)
      await replay(restored).waitFor()
      assert.match(await replay(restored).innerText(),/再次追加/)
      assert.equal((await sync()).rev,final.rev)
    }
    assert.deepEqual(errors,[])
  }))
test('a failed Markdown save never navigates to an unconfirmed target or uploads files',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,start,sync,errors}=await fixture(base,browser)
  const original=p.url()
  const uploads=[]
  await p.route('**/api/assets*',r=>{uploads.push('asset');return r.abort()})
  await p.route('**/api/team',r=>r.request().postDataJSON()?.action==='commit'?r.abort('connectionfailed'):r.continue())
  await chooseDocument(p,'failed.md','# 不能保存\n\n保持当前页')
  await p.locator('#toast').filter({hasText:/未确认导入|网络连接/}).waitFor()
  assert.equal(p.url(),original)
  await waitForEditor(p,start.doc.home)
  assert.equal((await sync()).rev,start.rev)
  assert.deepEqual(uploads,[])
  assert.deepEqual(errors,[])
}))

test('folder imports disambiguate the same basename, point at source lines and recognise replay',async()=>withWorkspace(async(base,browser)=>{
  const {page:p,sync,receipts,errors}=await fixture(base,browser)
  const root=await mkdtemp(join(tmpdir(),'astranoema-import-'))
  try{
    await mkdir(join(root,'north'))
    await mkdir(join(root,'south'))
    await writeFile(join(root,'north','notes.md'),'# 北侧\n\n独立正文')
    await writeFile(join(root,'south','notes.md'),'# 南侧\n\n![本地](absent.jpg)')
    const chooseFolder=async()=>{
      await p.locator('#sidebar [aria-label="工作区工具"]').first().click()
      await p.locator('#pop button').filter({hasText:/导入/}).first().click()
      const button=p.getByRole('button',{name:'导入已解压的文件夹',exact:true})
      const [picker]=await Promise.all([p.waitForEvent('filechooser'),button.click()])
      await picker.setFiles(root)
      await p.locator('#dialog .modal-foot .primary').last().waitFor()
    }
    await chooseFolder()
    const issues=p.locator('.import-issues')
    assert.match(await issues.innerText(),/south\/notes\.md · 第 3 行/)
    assert.doesNotMatch(await issues.innerText(),/north/)
    const source=p.locator('.import-sources')
    await source.locator('summary').click()
    assert.match(await source.innerText(),/north\/notes\.md/)
    assert.match(await source.innerText(),/south\/notes\.md/)
    const [response]=await Promise.all([ack(p),submit(p)])
    assert.equal(response.status(),200)
    const added=await sync()
    assert.equal(Object.values(added.doc.pages).filter(item=>['北侧','南侧'].includes(item.title)).length,2)
    await chooseFolder()
    await replay(p).waitFor()
    assert.equal((await sync()).rev,added.rev)
    assert.doesNotMatch(JSON.stringify(await receipts(p)),/north|south|notes\.md|北侧|南侧/)
    assert.deepEqual(errors,[])
  }finally{await rm(root,{recursive:true,force:true})}
}))
test('revoking a database removes a stale CSV draft before a collaborator reopens a large workspace',
  {skip:!process.env.BOUNDLESS_TEAM_BIN,timeout:35000},async()=>withWorkspace(async(base,browser)=>{
  const {admin,editor,open,grant,seed}=await setup(base,browser)
  for(let i=0;i<1000;i+=200)await seed(editor,Array.from({length:200},(_,j)=>{
    const id='local'+(i+j)
    return {id,title:id,created:1,updated:1,parent:null,props:{},blocks:[{id:'b'+id,type:'text',html:'独立笔记'.repeat(40)}]}
  }))
  const owner=await open((await admin('sync')).doc.home,true)
  await chooseDocument(owner,'restricted.csv',csv)
  await importRows(owner)
  const original=await admin('sync')
  const db=Object.values(original.doc.dbs).find(d=>d.title==='restricted')
  await grant(db.page,4)
  const p=await open(db.page)
  const stopped=await interruptCommit(p,false)
  await chooseDocument(p,'protected.csv','名称,数量\n旧草稿不应恢复,7',true)
  await sheet(p).waitFor()
  await submit(p)
  const hasDraft=async()=>{
    const read=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
    const db=await read(indexedDB.open('boundless-team-cache-v1'))
    try{
      return JSON.stringify(await read(db.transaction('drafts').objectStore('drafts').getAll())).includes('旧草稿不应恢复')
    }finally{db.close()}
  }
  await stopped()
  await p.waitForFunction(hasDraft)
  const context=p.context()
  await p.close()
  assert.deepEqual((await admin('sync')).doc.dbs[db.id],db)
  await grant(db.page,0)
  const head=await editor('sync')
  assert.equal(head.doc.dbs[db.id],undefined)
  const restored=await context.newPage()
  const writes=[]
  restored.on('request',r=>{
    if(r.url()===base+'/api/team'&&r.postDataJSON()?.action==='commit')writes.push('commit')
  })
  restored.setDefaultTimeout(7000)
  await restored.goto(base+'/#/local25')
  await waitForEditor(restored,'local25')
  await restored.waitForFunction(async()=>{
    const read=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
    const db=await read(indexedDB.open('boundless-team-cache-v1'))
    try{
      return !JSON.stringify(await read(db.transaction('drafts').objectStore('drafts').getAll())).includes('旧草稿不应恢复')
    }finally{db.close()}
  })
  assert.equal(await restored.getByRole('dialog',{name:'发现未同步的修改'}).count(),0)
  assert.deepEqual(writes,[])
  assert.deepEqual((await admin('sync')).doc.dbs[db.id],db)
}))
