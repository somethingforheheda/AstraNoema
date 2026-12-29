import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, withWorkspace, waitForEditor } from './browser.mjs'
import { note, text, soon, saved, setup, disconnectWrites } from './collab-fixture.mjs'

const native = { skip: !process.env.BOUNDLESS_TEAM_BIN }
const doc = n => note('log'+n, [text('front'+n,'记录 '+n),
  text('last'+n,'河岸和潮汐。'.repeat(18)+'航标'+n)])
async function library(api) {
  const first = await api('sync')
  let rev = first.rev
  for(let i=0;i<1000;i+=200) {
    const pages = Object.fromEntries(Array.from({length:200},(_,k)=>{
      const row=doc(i+k)
      return [row.id,row]
    }))
    if(!i)pages.log0.blocks[1].html='水'.repeat(35000)
    if(i===800)pages.log970.blocks[1].html='İ'.repeat(40)+'<b>银杏渡口</b> 🌱 &amp; 风'
    rev = (await api('commit',{since:rev,access:first.access,request:randomUUID(),
      versions:{pages:{},dbs:{}},delta:{pages}})).rev
  }
}
async function cache(page,damage=false) {
  return page.evaluate(async damage=>{
    const req = q=>new Promise((ok,fail)=>{
      q.onsuccess=()=>ok(q.result)
      q.onerror=()=>fail(q.error)
    })
    const db=await req(indexedDB.open('boundless-team-cache-v1'))
    try {
      const tx=db.transaction(['meta','pages','drafts'],damage?'readwrite':'readonly')
      const table=tx.objectStore('meta')
      const [row]=await req(table.getAll())
      if(!row)return null
      const pages=await req(tx.objectStore('pages').getAll())
      const drafts=await req(tx.objectStore('drafts').getAll())
      if(damage) {
        row.directory[0].version++
        await req(table.put(row,row.scopeKey))
      }
      return {format:row.format, rev:row.rev, count:row.pageOrder.length, ids:pages.map(p=>p.id),
        missing:row.directory?.length??0, drafts:drafts.map(d=>Object.keys(d.delta.pages??{})),
        hint:pages.some(p=>p.id==='log970'&&p.positions),
        leaked:row.directory?.some(item=>item.header.blocks.length>0)}
    } finally { db.close() }
  },damage)
}
async function search(page,term) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.locator('.search-box').fill(term)
  await page.locator('.search-results[aria-busy=false]').waitFor({state:'attached'})
}
async function goto(page,id) {
  await page.evaluate(id=>{location.hash='#/'+id},id)
  await waitForEditor(page,id)
  await page.locator('#scroll [data-doc="'+id+'"] .rich').first().waitFor()
}
const visible=(page,id)=>page.locator('[data-hit="'+id+'"]')
async function openClip(tab) {
  await tab.locator('#sidebar .bl-side-settings').click()
  await tab.locator('#dialog .bl-settings-nav-btn',{hasText:/^(导入|Import)$/}).click()
  await tab.locator('#dialog .bl-set-card').filter({hasText:/网页剪藏|Web clips/}).click()
  const modal=tab.locator('#dialog .source-import')
  await modal.getByRole('textbox',{name:/原始网址|Source URL/}).fill('https://fixture.invalid/reading')
  await modal.getByRole('textbox',{name:/正文|Article text/}).fill('潮汐与银杏\n从北门出发。')
  const primary=modal.locator('.modal-foot .primary')
  await primary.click()
  await modal.locator('.source-import-card').waitFor()
  await primary.click()
  await modal.waitFor({state:'hidden'})
}

test('partial directories keep confirmed pages across tabs, queries and reloads without loading unrelated bodies',
  native,async()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  const api=async(action,body={},status=200)=>{
    const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...body})})
    assert.equal(r.status,status,action+' '+r.status)
    return r.json()
  }
  await library(api)
  const input=await api('sync',{openPages:['log75']})
  assert.ok(input.deferredBodies.includes('log970'))
  const selected = {...{user:input.user.id,workspace:input.workspace.id,access:input.access},
    pages:{log970:input.versions.pages.log970},query:'银杏渡口'}
  const response=await api('page-matches',selected)
  assert.deepEqual(Object.keys(response.matches),['log970'])
  const {detail,block}=response.matches.log970
  assert.match(detail,/银杏渡口 🌱 & 风/)
  assert.equal(block,'last970')
  const huge={log0:input.versions.pages.log0}
  assert.deepEqual((await api('page-bodies',{...selected,pages:huge,prefetch:true})).blocks,{})
  assert.ok((await api('page-bodies',{...selected,pages:huge})).blocks.log0[1].html.length>=35000)
  for(const patch of [{user:'other'},{workspace:'other'},{access:input.access+1},{pages:{log970:1}}])
    await api('page-matches',{...selected,...patch},409)
  const a=await openPage(browser,base,cookie)
  const ctx=a.context()
  ctx.setDefaultTimeout(8500)
  const batches=[],queries=[],syncs=[],errors=[],writes=[]
  let failTwice=2,blocked=false
  const arrived=Promise.withResolvers(),release=Promise.withResolvers()
  const listen=p=>{
    p.on('pageerror',e=>errors.push(e.message))
    p.on('dialog',d=>d.accept())
  }
  listen(a)
  await ctx.route('**/*',async r=>{
    const req=r.request()
    if(new URL(req.url()).origin!==base){errors.push('external request');return r.abort()}
    if(!req.url().endsWith('/api/team')||req.method()!=='POST')return r.continue()
    const data=req.postDataJSON()
    if(data.action==='sync')syncs.push(data.since)
    if(data.action==='commit'){
      if(blocked)return r.abort()
      writes.push(data)
    }
    if(data.action==='page-bodies')batches.push(Object.keys(data.pages))
    if(data.action==='page-matches'){
      queries.push({term:data.query,keys:Object.keys(data.pages)})
      if(data.query==='航标999'){
        const reply=await r.fetch()
        arrived.resolve()
        await release.promise
        return r.fulfill({response:reply}).catch(()=>{})
      }
      if(data.query==='银杏渡口'&&failTwice>0) {
        failTwice--
        return r.fulfill({status:409,json:{error:'版本已变化'}})
      }
    }
    return r.continue()
  })
  try {
    await a.goto(base+'/#/log75')
    await waitForEditor(a,'log75')
    await soon(async()=>(await cache(a))?.ids.includes('log1'),'no cached prefetch')
    const partial=await cache(a)
    assert.equal(partial.format,3)
    assert.equal(partial.count,partial.ids.length+partial.missing)
    assert.ok(partial.missing>970)
    assert.equal(partial.leaked,false)
    assert.equal(batches.length,1)
    assert.ok(batches[0].length<=16)
    await a.keyboard.press('ControlOrMeta+k')
    const box=a.locator('.search-box')
    await box.fill('航标999')
    await soon(()=>queries.some(r=>r.term==='航标999'),'first search never started')
    await arrived.promise
    await box.fill('银杏渡口')
    await visible(a,'log970').waitFor()
    release.resolve()
    assert.equal(failTwice,0)
    assert.equal(await visible(a,'log970').locator('mark').textContent(),'银杏渡口')
    assert.equal(await visible(a,'log999').count(),0)
    await box.press('Enter')
    await a.locator('#scroll [data-bid="last970"]').waitFor({state:'visible'})
    await soon(async()=>(await cache(a))?.hint,'same revision did not retain hydrated page and index')
    const b=await ctx.newPage()
    listen(b)
    await b.goto(base+'/#/log970')
    await waitForEditor(b,'log970')
    await b.locator('#scroll [data-bid=last970]').waitFor()
    assert.equal(batches.filter(ids=>ids.includes('log970')).length,1)
    await Promise.all([goto(a,'log900'),goto(b,'log901')])
    await soon(async()=>{
      const state=await cache(a)
      return ['log900','log901','log970'].every(id=>state?.ids.includes(id))
    },'tabs dropped each other’s confirmed bodies')
    await b.close()
    const reads=batches.length
    await a.reload()
    await waitForEditor(a,'log900')
    await search(a,'银杏渡口')
    assert.equal(await visible(a,'log970').locator('mark').textContent(),'银杏渡口')
    assert.ok(!queries.at(-1).keys.includes('log970'))
    assert.equal(batches.length,reads)
    await a.keyboard.press('Escape')
    assert.equal(syncs.filter(n=>n===undefined).length,1)
    // Keep the previous directory while the independent journal is durable.
    // Only the edited page may be fetched to compare that journal on reload.
    await a.evaluate(()=>{
      const put=IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put=function(value,...args){
        if(this.transaction.db.name==='boundless-team-cache-v1'&&['meta','pages'].includes(this.name))
          return this.get(args[0])
        return put.call(this,value,...args)
      }
    })
    await goto(a,'log877')
    await disconnectWrites(a)
    blocked=true
    await a.locator('#scroll [data-bid=front877] .rich').fill('本机尚未发送的航海记录')
    await soon(async()=>(await cache(a))?.drafts.some(ids=>ids.includes('log877')),'journal not created')
    assert.ok(!(await cache(a)).ids.includes('log877'))
    await a.evaluate(()=>{location.hash='#/log75'})
    await a.reload()
    const recover=a.getByRole('button',{name:'恢复修改',exact:true})
    await recover.waitFor()
    assert.equal((await api('sync')).doc.pages.log877.blocks[0].html,doc(877).blocks[0].html)
    blocked=false
    await recover.click()
    await soon(async()=>!(await cache(a))?.drafts.length,'journal not retired')
    const after=(await api('sync')).doc.pages
    assert.equal(after.log877.blocks[0].html,'本机尚未发送的航海记录')
    assert.deepEqual(after.log999.blocks,input.doc.pages.log999.blocks.length?input.doc.pages.log999.blocks:doc(999).blocks)
    assert.ok(batches.filter(ids=>ids.includes('log877')).length>=2)
    assert.ok(batches.slice(1).every(keys=>keys.length===1))
    for(const write of writes)assert.deepEqual(Object.keys(write.delta.pages??{}),['log877'])
    await openClip(a)
    const clipped=await api('sync')
    assert.equal(Object.keys(clipped.doc.pages).filter(id=>/^s[nv]1/.test(id)).length,2)
    assert.ok(batches.slice(1).every(keys=>keys.length===1))
    await soon(async()=>(await cache(a))?.rev===clipped.rev,'clip cache not confirmed')
    await cache(a,true)
    const before=syncs.filter(x=>x===undefined).length
    await a.reload()
    await waitForEditor(a)
    await soon(()=>syncs.filter(x=>x===undefined).length>before,'damaged directory was accepted')
    assert.deepEqual(errors,[])
    console.log('staged reads',batches.map(a=>a.length),'searches',queries.length,'journal and import confirmed')
  } finally { release.resolve();await ctx.close() }
}))

test('a delayed query cannot reintroduce a revoked result in a partial workspace',native,
  async()=>withWorkspace(async(base,browser)=>{
  const {admin,editor,grant,seed,open}=await setup(base,browser)
  await library(editor)
  await seed(admin,[note('zhidden',[text('privateLine','种子库的重要记录'.repeat(20))])])
  await grant('zhidden',4)
  const tab=await open('log943')
  const arrived=Promise.withResolvers(),release=Promise.withResolvers()
  const problems=[]
  let held=false
  tab.on('pageerror',e=>problems.push(e.message))
  try {
    await tab.route('**/api/team',async r=>{
      const data=r.request().postDataJSON()
      if(data.action==='page-matches'&&!held&&data.pages.zhidden){
        held=true
        const response=await r.fetch()
        arrived.resolve(await response.json())
        await release.promise
        return r.fulfill({response}).catch(()=>{})
      }
      return r.continue()
    })
    await tab.keyboard.press('ControlOrMeta+k')
    await tab.locator('.search-box').fill('种子库的重要记录')
    await soon(()=>held,'shared page was not deferred')
    assert.equal((await arrived.promise).matches.zhidden.block,'privateLine')
    await grant('zhidden',0)
    const head=await editor('sync')
    assert.equal(head.doc.pages.zhidden,undefined)
    await soon(async()=>{
      const state=await cache(tab)
      return state?.rev===head.rev&&!state.ids.includes('zhidden')&&!state.missing
    },'revocation did not invalidate the directory')
    release.resolve()
    await soon(async()=>!await tab.locator('.search-results[aria-busy=true]').count(),'superseded lookup stuck')
    assert.equal(await visible(tab,'zhidden').count(),0)
    await tab.reload()
    await waitForEditor(tab,'log943')
    await search(tab,'种子库的重要记录')
    assert.equal(await visible(tab,'zhidden').count(),0)
    assert.deepEqual(problems,[])
  } finally { release.resolve();await tab.context().close() }
}))

test('exporting and duplicating a branch read just its own delayed children',native,
  async()=>withWorkspace(async(base,browser)=>{
  const {editor,seed,open}=await setup(base,browser)
  await library(editor)
  const parent=note('parentBranch',[text('intro','上游观测点'),{type:'page',id:'childItem',page:'childA'}])
  const child=(id,title)=>({...note(id,[text(id+'text',title+'沿河标记'.repeat(60))]), parent:parent.id})
  await seed(editor,[parent,child('childA','未到达的子页')])
  const tab=await open(parent.id)
  const problems=[],batches=[]
  tab.on('pageerror',e=>problems.push(e.message))
  const action=async name=>{
    await tab.locator('#bar [aria-label="更多操作"],#bar [aria-label="More actions"]').first().click()
    await tab.locator('#pop button').filter({hasText:name}).first().click()
  }
  try {
    await tab.route('**/api/team',r=>{
      const body=r.request().postDataJSON()
      if(body.action==='page-bodies')batches.push(Object.keys(body.pages))
      return r.continue()
    })
    const output=async include=>{
      await action(/导出页面|Export page/)
      if(include)await tab.locator('.export-form [role=switch]').click()
      const [file]=await Promise.all([tab.waitForEvent('download'),tab.locator('#dialog .modal-foot .primary').click()])
      const md=await readFile(await file.path(),'utf8')
      await file.delete()
      return md
    }
    await soon(async()=>(await cache(tab))?.ids.length>=16,'cold start missing')
    assert.ok(!(await cache(tab)).ids.includes('childA'))
    batches.length=0
    assert.doesNotMatch(await output(false),/未到达的子页/)
    assert.equal(batches.length,0)
    assert.match(await output(true),/未到达的子页沿河标记/)
    assert.deepEqual(batches,[['childA']])
    // A second browser has no child cached. Duplicate must preflight the
    // subtree and save a complete copy with remapped page and block IDs.
    const fresh=await open(parent.id)
    try {
      const extra=[]
      await fresh.route('**/api/team',r=>{
        const input=r.request().postDataJSON()
        if(input.action==='page-bodies'&&!input.prefetch)extra.push(Object.keys(input.pages))
        return r.continue()
      })
      await fresh.locator('#bar [aria-label="更多操作"],#bar [aria-label="More actions"]').first().click()
      await Promise.all([saved(fresh),fresh.locator('#pop button',{hasText:/创建副本|Duplicate/}).first().click()])
      assert.deepEqual(extra,[['childA']])
      const changed=await editor('sync')
      const copy=Object.values(changed.doc.pages).find(p=>p.title.startsWith('Page parentBranch ')&&p.id!==parent.id)
      assert.ok(copy)
      const link=copy.blocks.find(b=>b.type==='page')
      assert.notEqual(link.page,'childA')
      const nested=changed.doc.pages[link.page]
      assert.equal(nested.parent,copy.id)
      assert.equal(nested.blocks[0].html,changed.doc.pages.childA.blocks[0].html)
      assert.notEqual(nested.blocks[0].id,changed.doc.pages.childA.blocks[0].id)
    } finally { await fresh.context().close() }
    assert.deepEqual(problems,[])
  } finally { await tab.context().close() }
}))

test('a transient foreground failure retries only the chosen body even after the first prefetch',
  native,async()=>withWorkspace(async(base,browser)=>{
    const {editor,open}=await setup(base,browser)
    await library(editor)
    const tab=await open('log75')
    const loads=[],errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    try {
      await soon(async()=>(await cache(tab))?.ids.includes('log1'),'no cached prefetch')
      await tab.route('**/api/team',r=>{
        const q=r.request().postDataJSON()
        if(q.action==='page-bodies'&&!q.prefetch) {
          const keys=Object.keys(q.pages)
          loads.push(keys)
          if(loads.length===1)return r.fulfill({status:503,json:{error:'暂时不可用'}})
        }
        return r.continue()
      })
      await goto(tab,'log984')
      await soon(async()=>(await cache(tab))?.ids.includes('log984'),'selected body not cached')
      const saved=await cache(tab)
      console.log('after a transient navigation error',loads.map(batch=>batch.length),'still deferred',saved.missing)
      assert.deepEqual(loads.map(batch=>batch.length),[1,1])
      assert.ok(loads.every(ids=>ids[0]==='log984'))
      assert.ok(saved.missing>970)
      assert.deepEqual(errors,[])
    } finally {await tab.context().close()}
  }))

test('an interrupted remote search preserves local results, offers retry and does not open or create a note',
  native,async()=>withWorkspace(async(base,browser)=>{
    const {editor,open}=await setup(base,browser)
    await library(editor)
    const tab=await open('log75')
    const queries=[],loads=[],errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    let offline=true
    try {
      await soon(async()=>(await cache(tab))?.ids.includes('log1'),'no cached prefetch')
      await tab.route('**/api/team',r=>{
        const q=r.request().postDataJSON()
        if(q.action==='page-bodies'&&!q.prefetch)loads.push(Object.keys(q.pages))
        if(q.action==='page-matches'){
          queries.push(q.query)
          if(offline)return r.fulfill({status:503,json:{error:'暂时不可用'}})
        }
        return r.continue()
      })
      await tab.keyboard.press('ControlOrMeta+k')
      const box=tab.locator('.search-box')
      await box.fill('银杏渡口')
      await box.press('Enter')
      await soon(async()=>loads.length>0||await tab.locator('.search-retry').count(),'no retry offered')
      console.log('after a transient search error',loads.map(batch=>batch.length),'attempts',queries.length)
      assert.equal(loads.length,0)
      assert.equal(queries.length,3)
      assert.ok(tab.url().endsWith('#/log75'))
      const results=tab.locator('.search-results')
      await results.locator('.search-retry').waitFor()
      assert.equal(await results.getAttribute('aria-busy'),'false')
      assert.equal(await results.locator('.search-create,.empty-state').count(),0)
      assert.equal(await results.locator('[data-hit]').count(),0)
      assert.match(await results.innerText(),/部分页面|Some pages/)
      // A locally loaded body still participates when remote matches fail.
      await box.fill('航标75')
      await results.locator('.search-retry').waitFor()
      await visible(tab,'log75').waitFor()
      assert.equal(await visible(tab,'log750').count(),0)
      offline=false
      await results.locator('.search-retry').click()
      await visible(tab,'log750').waitFor()
      assert.equal(await results.locator('.search-retry').count(),0)
      assert.equal(loads.length,0)
      await box.fill('银杏渡口')
      await visible(tab,'log970').waitFor()
      await box.press('Enter')
      await tab.locator('#scroll [data-bid=last970]').waitFor({state:'visible'})
      assert.deepEqual(loads,[['log970']])
      assert.deepEqual(errors,[])
    } finally {await tab.context().close()}
  }))
