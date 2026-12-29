import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { writeZip } from '../../public/archive.js'
import { importFingerprint } from '../../public/import-receipt.js'
import { withWorkspace, newOwner, waitForEditor } from './browser.mjs'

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
async function fixture(base,browser){
  const {cookie,authenticated}=await newOwner(base)
  const sync=async()=>{
    const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action:'sync'})})
    assert.equal(r.status,200)
    return r.json()
  }
  const start=await sync()
  // The media worker can claim the tab between upload 1 and commit.
  // Keep these deliberate network failures visible to Playwright's routes.
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:900}})
  const [name,...value]=cookie.split('=')
  await context.addCookies([{name,value:value.join('='),url:base}])
  const page=await context.newPage()
  const errors=[]
  page.context().on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
  page.on('pageerror',e=>errors.push(e.message))
  const load=async p=>{
    p.setDefaultTimeout(6000)
    await p.emulateMedia({reducedMotion:'reduce'})
    await p.goto(base+'/#/'+start.doc.home)
    await waitForEditor(p,start.doc.home)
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
  return {page,sync,start,load,choose,receipts,errors,authenticated}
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
  let accepted
  const saved=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('server did not accept the intercepted commit')),10000)
    accepted=status=>{clearTimeout(timer);resolve(status)}
  })
  await p.route('**/api/team',async route=>{
    const req=route.request()
    if(req.postDataJSON()?.action!=='commit')return route.continue()
    const out=await route.fetch({timeout:5000})
    await route.abort('connectionfailed')
    accepted(out.status())
  })
  await choose(p,zip)
  await submit(p)
  assert.equal(await saved,200)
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
