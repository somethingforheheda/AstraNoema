import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { writeZip } from '../../public/archive.js'
import { note, setup } from './collab-fixture.mjs'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

const pageOf = i => ({
  id:'focus'+i, parent:null, title:'文库 '+i, props:{}, created:1700000000000, updated:1700000000000+i,
  blocks:[{id:'b'+i,type:'text',html:'入口 '+i}, {id:'detail'+i,type:'text',html:('林间的星光从风中穿过。'.repeat(40))+'锚点'+i}],
})
test('large cold starts prioritize the linked page, isolate delayed reads and preserve live edits',
  {skip:!process.env.BOUNDLESS_TEAM_BIN}, async()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  async function call(action,args={},status=200) {
    const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...args})})
    const b=await r.json()
    assert.equal(r.status,status,JSON.stringify(b).slice(0,240))
    return b
  }
  const start=await call('sync')
  let rev=start.rev
  for(let i=0;i<1200;i+=200) {
    const pages=Object.fromEntries(Array.from({length:200},(_,j)=>{const p=pageOf(i+j);return [p.id,p]}))
    if (!i) pages.focus2.blocks=[{id:'ref',type:'link',html:'',page:'focus17'}]
    rev=(await call('commit',{since:rev,access:start.access,versions:{pages:{},dbs:{}},request:randomUUID(),delta:{pages}})).rev
  }
  const full=await call('sync')
  const staged=await call('sync',{openPages:['focus301']})
  assert.equal(full.deferredBodies,undefined)
  assert.equal(staged.deferredBodies.length,1198)
  assert.equal(staged.doc.pages.focus2.blocks[0].page,'focus17')
  assert.equal(staged.doc.pages.focus301.blocks.length,2)
  assert.equal(staged.doc.pages.focus600.blocks.length,0)
  const auth={workspace:staged.workspace.id,user:staged.user.id,access:staged.access}
  const want={...auth,pages:{focus600:staged.versions.pages.focus600}}
  const fetched=await call('page-bodies',want)
  assert.deepEqual(fetched.blocks.focus600,full.doc.pages.focus600.blocks)
  await call('page-bodies',{...want,access:staged.access+1},409)
  await call('page-bodies',{...want,pages:{focus600:1}},409)
  await call('page-bodies',{...want,user:'another'},409)
  // Default requests and an incremental read cannot accidentally get placeholders.
  assert.deepEqual((await call('sync',{since:full.rev,access:full.access,openPages:['focus301']})).doc.pages,{})
  assert.equal((await call('sync',{since:0,access:full.access,openPages:['focus301']})).deferredBodies,undefined)
  const size=x=>Buffer.byteLength(JSON.stringify(x))
  console.log('cold snapshot bytes',size(full),size(staged))
  assert.ok(size(staged)<size(full)*.4)
  const tab=await openPage(browser,base,cookie)
  const errors=[],batches=[],writes=[],uploads=[]
  let resume, started, slow = new Promise(r=>{resume=r}), first = new Promise(r=>{started=r})
  tab.on('pageerror',e=>errors.push(e.message))
  tab.setDefaultTimeout(7500)
  await tab.route('**/*',async route=>{
    const req=route.request()
    if(new URL(req.url()).origin!==base){errors.push('unexpected origin');return route.abort()}
    if(req.url().endsWith('/api/assets')&&req.method()==='POST')uploads.push(req.url())
    if(req.url().endsWith('/api/team') && req.method()==='POST'){
      const data=req.postDataJSON()
      if(data?.action==='page-bodies'){
        const keys=Object.keys(data.pages)
        batches.push(keys)
        if(keys.length>1){
          const reply=await route.fetch()
          started()
          await slow
          await route.fulfill({response:reply}).catch(()=>{})
          return
        }
      }
      if(data?.action==='commit')writes.push(data)
    }
    return route.continue()
  })
  try {
    await tab.goto(base+'/#/focus301')
    await waitForEditor(tab,'focus301')
    let timer
    try { await Promise.race([first,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('no staged reads')),5000)})]) }
    finally { clearTimeout(timer) }
    // Only the selected text files are new roots. Keep the first page-body
    // read blocked to prove neither saving nor replay waits for the library.
    const importChoice=async heading=>{
      await tab.locator('#sidebar .bl-side-settings').click()
      await tab.locator('#dialog .bl-settings-nav-btn',{hasText:/^(导入|Import)$/}).click()
      return tab.locator('#dialog button.bl-set-card').filter({has:tab.locator('strong',{hasText:heading})})
    }
    const chooseNotes=async files=>{
      const choice=await importChoice(/^Markdown (?:或纯文本|or plain text)$/)
      const [picker]=await Promise.all([tab.waitForEvent('filechooser'),choice.click()])
      await picker.setFiles(files)
    }
    const single={name:'new.md',mimeType:'text/markdown',buffer:Buffer.from('# 新建笔记\n\n独立的文字')}
    const plain={name:'plain.txt',mimeType:'text/plain',buffer:Buffer.from('  Literal text')}
    for(const files of [[single],[plain,{...single,name:'other.md'}]]){
      const pending=tab.waitForResponse(r=>r.url()===base+'/api/team'&&r.request().postDataJSON().action==='commit')
      await chooseNotes(files)
      assert.equal((await pending).status(),200)
      const delta=writes.at(-1).delta
      const ids=Object.keys(delta.pages)
      assert.deepEqual(Object.keys(delta),['pages'])
      assert.equal(ids.length,files.length)
      assert.ok(ids.every(id=>!full.doc.pages[id]&&delta.pages[id].parent===null))
      const root=ids.find(id=>delta.pages[id].title===(files.length===1?'新建笔记':'plain'))
      await waitForEditor(tab,root)
      await chooseNotes([...files].reverse())
      await tab.locator('#dialog .import-replay').waitFor()
      await tab.keyboard.press('Escape')
      await tab.evaluate(()=>{location.hash='#/focus301'})
      await waitForEditor(tab,'focus301')
    }
    await chooseNotes([plain,{name:'bad.md',mimeType:'text/markdown',buffer:Buffer.from([0,255,255])}])
    await tab.locator('#toast').filter({hasText:/UTF|二进制|文本|编码/}).waitFor()
    assert.equal(writes.length,2)
    assert.equal(uploads.length,0)
    assert.equal(batches.length,1)
    const imported=await call('sync')
    for(const [id,original] of Object.entries(full.doc.pages))assert.deepEqual(imported.doc.pages[id],original)
    writes.length=0
    // ZIP previews can use local files before the first prefetch completes.
    // An explicit write waits for the full graph. Cancel during this wait.
    const archive=await importChoice(/^Notion .*\(\.zip\)$/)
    const zip=await writeZip([{path:'sample.md',data:'# 样例\n\n[附件](sample.bin)'},{path:'sample.bin',data:'fixture'}])
    const [picker]=await Promise.all([tab.waitForEvent('filechooser'),archive.click()])
    await picker.setFiles({name:'sample.zip',mimeType:'application/zip',buffer:Buffer.from(await zip.arrayBuffer())})
    await tab.locator('#dialog .import-sources').first().waitFor()
    assert.equal(batches.length,1)
    const confirm=tab.locator('#dialog .modal-foot .primary')
    await confirm.click()
    await confirm.filter({hasText:/正在载入页面|Loading pages/}).waitFor()
    await tab.getByRole('button',{name:/^(取消|Cancel)$/}).first().click()
    await tab.locator('#dialog .modal').waitFor({state:'hidden'})
    assert.equal(await tab.locator('#scroll [data-doc]').getAttribute('data-doc'),'focus301')
    assert.equal(writes.length,0)
    assert.equal(uploads.length,0)
    const input=tab.locator('#scroll [data-bid=b301] .rich')
    await input.fill('在后台补齐前输入的文字')
    await tab.waitForFunction(()=>document.querySelector('.edit-state')?.textContent?.includes('上次编辑'))
    assert.deepEqual(Object.keys(writes[0].delta.pages),['focus301'])
    assert.equal((await call('sync')).doc.pages.focus301.blocks[0].html,'在后台补齐前输入的文字')
    await tab.evaluate(()=>location.hash='#/focus600?block=detail600')
    await tab.locator('#scroll [data-bid=detail600]').waitFor({state:'visible'})
    assert.equal(await tab.locator('#scroll [data-bid=b600] .rich').textContent(),'入口 600')
    assert.ok(batches.some(k=>k.length===1&&k[0]==='focus600'))
    // A live update to a page in the first held response supersedes its old body.
    const newer=pageOf(17)
    newer.blocks[0].html='新正文来自另一位编辑者'
    const prev=await call('sync')
    await call('commit',{since:prev.rev,access:prev.access,versions:{pages:{focus17:prev.versions.pages.focus17},dbs:{}},
      request:randomUUID(),delta:{pages:{focus17:newer}}})
    await tab.evaluate(()=>location.hash='#/focus17')
    await tab.locator('#scroll [data-bid=b17]').waitFor({state:'visible'})
    await tab.waitForFunction(()=>document.querySelector('#scroll [data-bid=b17] .rich')?.textContent==='新正文来自另一位编辑者')
    await tab.keyboard.press('Control+k')
    await tab.locator('.search-box').fill('锚点1191')
    await tab.locator('.search-box').press('Enter')
    resume()
    await tab.locator('#scroll [data-bid=detail1191]').waitFor({state:'visible'})
    await tab.evaluate(()=>location.hash='#/focus17')
    await waitForEditor(tab,'focus17')
    assert.equal(await tab.locator('#scroll [data-bid=b17] .rich').textContent(),'新正文来自另一位编辑者')
    assert.equal(uploads.length,0)
    assert.equal(writes.length,1)
    assert.deepEqual(errors,[])
    console.log('batch lengths',batches.map(k=>k.length))
    // Simulate a version rollback between the first response and the body reads.
    const rolled=await openPage(browser,base,cookie)
    let rejected=0,recovered=0
    await rolled.route('**/*',route=>{
      if(new URL(route.request().url()).origin!==base)return route.abort()
      if(route.request().url().endsWith('/api/team')){
        const r=route.request().postDataJSON()
        if(r?.action==='page-bodies'){
          rejected++
          return route.fulfill({status:422,json:{error:'当前版本不支持分批读取'}})
        }
        if(r?.action==='sync' && !r.openPages && r.since===undefined)recovered++
      }
      return route.continue()
    })
    await rolled.goto(base+'/#/focus301')
    await waitForEditor(rolled,'focus301')
    await rolled.keyboard.press('Control+k')
    await rolled.locator('.search-box').fill('锚点1188')
    await rolled.locator('[data-hit=focus1188]').click({timeout:8000})
    await rolled.locator('#scroll [data-bid=detail1188]').waitFor({state:'visible',timeout:5000})
    assert.ok(rejected>=1 && recovered>=1)
    await rolled.context().close()
  } finally {resume();await tab.context().close()}
}))

test('archive parsing stays local until confirmation and an access change during hydration prevents all uploads',
  {skip:!process.env.BOUNDLESS_TEAM_BIN,timeout:45000},async()=>withWorkspace(async(base,browser)=>{
    const {admin,editor,grant,open,seed}=await setup(base,browser)
    for(let i=0;i<1000;i+=200)await seed(editor,Array.from({length:200},(_,k)=>pageOf(i+k)))
    await seed(admin,[note('shared')])
    await grant('shared',4)
    const initial=await editor('sync')
    const tab=await open('focus301')
    const writes=[],uploads=[],bodies=[],errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    tab.on('request',req=>{
      if(req.method()!=='POST')return
      if(req.url().startsWith(base+'/api/assets'))uploads.push('upload')
      if(req.url()!==base+'/api/team')return
      const q=req.postDataJSON()
      if(q.action==='commit')writes.push(q.delta)
      if(q.action==='page-bodies'&&!q.prefetch)bodies.push(Object.keys(q.pages).length)
    })
    await tab.evaluate(()=>{
      const send=window.fetch.bind(window)
      const hold=new Promise(resolve=>{window.releasePages=resolve})
      window.fetch=async(url,init)=>{
        const q=String(url).endsWith('/api/team')&&typeof init?.body==='string'?JSON.parse(init.body):{}
        const response=await send(url,init)
        if(q.action==='page-bodies'&&!q.prefetch){
          window.zipBodiesArrived=true
          await hold
        }
        return response
      }
    })
    const choose=async files=>{
      await tab.locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]').first().click()
      await tab.locator('#pop button').filter({hasText:/导入|Import/}).first().click()
      const item=tab.locator('#dialog button').filter({hasText:/^Notion .*\(\.zip\)$/})
      const [input]=await Promise.all([tab.waitForEvent('filechooser'),item.click()])
      await input.setFiles(files)
    }
    const zip=await writeZip([{path:'sample.md',data:'# 小记\n\n[附件](hello.bin)'},{path:'hello.bin',data:'test fixture'}])
    const archive={name:'portable.zip',mimeType:'application/zip',buffer:Buffer.from(await zip.arrayBuffer())}
    const preview=async()=>{
      await choose(archive)
      await tab.locator('#dialog .import-sources').first().waitFor()
    }
    try{
      await choose([])
      await choose({...archive,buffer:Buffer.from('broken')})
      await tab.locator('#toast').filter({hasText:/ZIP|压缩包/}).waitFor()
      await preview()
      await tab.keyboard.press('Escape')
      await preview()
      assert.deepEqual(bodies,[])
      assert.deepEqual(writes,[])
      assert.deepEqual(uploads,[])
      const confirm=tab.locator('#dialog .modal-foot .primary')
      await confirm.click()
      await tab.waitForFunction(()=>window.zipBodiesArrived)
      assert.equal(await confirm.isDisabled(),true)
      assert.equal(bodies.length,1)
      assert.deepEqual(writes,[])
      assert.deepEqual(uploads,[])
      const changed=tab.waitForResponse(async r=>{
        if(r.url()!==base+'/api/team'||r.request().postDataJSON()?.action!=='sync')return false
        return (await r.json()).access>initial.access
      })
      await grant('shared',0)
      await changed
      await tab.evaluate(()=>window.releasePages())
      await tab.waitForFunction(()=>!document.querySelector('#dialog .modal')||document.querySelector('#toast')?.textContent.includes('权限'))
      const after=await editor('sync')
      assert.equal(after.doc.pages.shared,undefined)
      assert.deepEqual(writes,[])
      assert.deepEqual(uploads,[])
      for(let i=0;i<1000;i++)assert.deepEqual(after.doc.pages['focus'+i],initial.doc.pages['focus'+i])
      // Starting again with fresh authority still permits the intended import.
      await tab.reload()
      await waitForEditor(tab,'focus301')
      await preview()
      // Hold a successful response. A late receipt must not redirect the
      // user back to the archive root after they opened another page.
      await tab.evaluate(()=>{
        const send=window.fetch.bind(window)
        const hold=new Promise(resolve=>{window.releaseZipCommit=resolve})
        window.fetch=async(url,init)=>{
          const response=await send(url,init)
          if(String(url).endsWith('/api/team')&&typeof init?.body==='string'&&
             JSON.parse(init.body).action==='commit')await hold
          return response
        }
      })
      const saved=tab.waitForResponse(r=>r.url()===base+'/api/team'&&r.request().postDataJSON()?.action==='commit')
      await confirm.click()
      assert.equal((await saved).status(),200)
      await tab.evaluate(()=>{location.hash='#/focus702'})
      await waitForEditor(tab,'focus702')
      await tab.evaluate(()=>window.releaseZipCommit())
      await tab.locator('#toast').filter({hasText:/已添加到新页面|Added (?:with|as)/}).waitFor()
      assert.equal(new URL(tab.url()).hash,'#/focus702')
      await waitForEditor(tab,'focus702')
      assert.equal(writes.length,1)
      assert.equal(uploads.length,1)
      assert.ok(Object.keys(writes[0].pages).every(id=>!initial.doc.pages[id]))
      assert.deepEqual(errors,[])
    }finally{
      await tab.evaluate(()=>window.releasePages?.()).catch(()=>{})
      await tab.context().close()
    }
  }))
