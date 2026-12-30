// Dedicated browser, temporary Rust/Python service, synthetic reading material.
import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import { withWorkspace, waitForEditor, waitForReadback, cacheRecords } from './browser.mjs'
import { setup, saved, soon } from './collab-fixture.mjs'

const sourceURL='https://example.invalid/read/stream?edition=1#opening'
const html=(revision='初稿')=>'<title>水面笔记</title><link rel="canonical" href="'+sourceURL+'">'+
  '<script>window.untrusted=true</script><img src="https://image.invalid/outer.png"><nav>频道导航</nav>'+
  '<article><h1>水面笔记</h1><p>只在原文的首段。</p>'+
  '<p>雨季第三段 · <strong>'+revision+'</strong>。</p><section hidden>隐藏菜单</section>'+
  '<img src="https://image.invalid/hidden.png"><iframe src="https://embed.invalid"></iframe>'+
  '<p>第四段含有 &lt;strong&gt; 字样。</p></article>'
const dialog=p=>p.locator('#dialog .source-import')
const action=(p,name)=>dialog(p).getByRole('button',{name,exact:true})
const inspect=p=>dialog(p).locator('.source-import-card')
const submit=p=>dialog(p).locator('.modal-foot .primary')
const error=p=>dialog(p).locator('.source-import-status.failure')
const captures=async api=>{
  const head=await api('sync')
  const pages=Object.values(head.doc.pages)
  const notes=pages.filter(p=>p.id.startsWith('sn1'))
  const versions=pages.filter(p=>p.id.startsWith('sv1'))
  return {head,pages,notes,versions}
}
async function openImport(p){
  await p.locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]').first().click()
  await p.locator('#pop button').filter({hasText:/导入|Import/}).first().click()
  await p.getByRole('button',{name:'网页剪藏与读书摘录',exact:true}).click()
  await dialog(p).waitFor()
}
async function file(p,name,text,article=false){
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),action(p,article?'打开文章文件':'导入书摘').click()])
  const type=name.endsWith('.html')?'text/html':name.endsWith('.json')?'application/json':'text/plain'
  await chooser.setFiles({name,mimeType:type,buffer:Buffer.from(text)})
  if(article)await dialog(p).locator('textarea').first().filter({visible:true}).waitFor()
  else await inspect(p).first().or(error(p)).first().waitFor()
}
async function article(p,revision='初稿',personal='留给自己的批注'){
  await openImport(p)
  await file(p,'sample.html',html(revision),true)
  await p.waitForFunction(()=>document.querySelector('.source-import input[type=url]')?.value)
  assert.equal(await dialog(p).getByRole('textbox',{name:'原始网址'}).inputValue(),sourceURL)
  await dialog(p).getByRole('spinbutton').fill('3')
  await dialog(p).getByRole('textbox',{name:'个人批注'}).fill(personal)
  await submit(p).click()
  await inspect(p).first().or(error(p)).first().waitFor()
}
async function confirm(p){
  await submit(p).click()
  await p.waitForFunction(()=>!document.querySelector('.source-import')||document.querySelector('.source-import-status.failure'))
  if(await error(p).count())throw Error(await error(p).innerText())
  await waitForEditor(p)
}
async function start(base,browser){
  const env=await setup(base,browser)
  const home=(await env.admin('sync')).doc.home
  const p=await env.open(home,true)
  const errors=[],outside=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(new URL(r.url()).origin!==base)outside.push(r.resourceType())})
  const shot=async label=>{
    if(process.env.BN_SHOTS)await p.screenshot({path:process.env.BN_SHOTS+'/clip-'+label+'.png',animations:'disabled'})
  }
  return {...env,p,errors,outside,shot}
}
test('web clip keeps private versions and personal edits, with a live paragraph citation',async()=>withWorkspace(async(base,browser)=>{
  const {admin,editor,grant,p,errors,outside,shot}=await start(base,browser)
  const initial=await captures(admin)
  await article(p)
  if(await error(p).count())throw Error(await error(p).innerText())
  await shot('preview')
  assert.match(await inspect(p).innerText(),/雨季第三段 · 初稿/)
  assert.equal((await captures(admin)).head.rev,initial.head.rev)
  await confirm(p)
  const first=await captures(admin)
  assert.equal(first.notes.length,1)
  assert.equal(first.versions.length,1)
  const original=first.versions[0],notes=first.notes[0]
  assert.equal(original.locked,true)
  assert.equal(original.blocks[0].url,sourceURL)
  assert.match(original.blocks[0].id,/^sclink[a-f0-9]{64}$/)
  assert.match(original.blocks[1].html,/v1 · \d{4}-\d\d-\d\dT/)
  assert.equal(original.blocks[4].html,'雨季第三段 · 初稿。')
  assert.equal(original.blocks.length,6)
  assert.doesNotMatch(JSON.stringify(original),/频道导航|隐藏菜单|image\.invalid|embed\.invalid|自己的批注/)
  assert.equal(await p.evaluate(()=>window.untrusted),undefined)
  assert.doesNotMatch(JSON.stringify(notes),/雨季第三段|只在原文/)
  const anchor='#/'+original.id+'?block='+original.blocks[4].id
  await p.locator('#scroll .rich a[href="'+anchor+'"]').first().click()
  await waitForEditor(p,original.id)
  assert.equal(new URL(p.url()).hash,anchor)
  await shot('snapshot')
  await p.goBack()
  await waitForEditor(p,notes.id)
  const personal=p.locator('#scroll [data-bid="'+notes.blocks.at(-1).id+'"] .rich')
  await Promise.all([saved(p),personal.fill('我的订正，不随来源变化')])
  await p.reload()
  await waitForEditor(p,notes.id)
  const before=await captures(admin)
  await article(p)
  assert.equal(await submit(p).textContent(),'打开批注')
  await confirm(p)
  assert.equal((await captures(admin)).head.rev,before.head.rev)
  await article(p,'修订')
  await confirm(p)
  const updated=await captures(admin)
  assert.equal(updated.versions.length,2)
  assert.equal(updated.notes[0].id,notes.id)
  assert.deepEqual(updated.versions.find(v=>v.id===original.id),original)
  assert.match(updated.notes[0].blocks.at(-1).html,/我的订正，不随来源变化/)
  assert.deepEqual(updated.notes[0].blocks.slice(-2),before.notes[0].blocks.slice(-2))
  await shot('notebook')
  await openImport(p)
  await action(p,'引用旧版').click()
  const versions=dialog(p).getByRole('combobox',{name:'原文版本'})
  await versions.click()
  await p.getByRole('option',{name:original.title,exact:true}).click()
  assert.equal(await versions.evaluate(el=>el.value),original.id)
  await action(p,'选择版本').click()
  await dialog(p).locator('textarea').first().waitFor()
  await dialog(p).locator('textarea').first().evaluate(el=>{
    const at=el.value.indexOf('第四段')
    el.setSelectionRange(at,at+3)
    el.dispatchEvent(new Event('select'))
  })
  assert.equal(await dialog(p).getByRole('spinbutton').inputValue(),'4')
  await dialog(p).getByRole('textbox',{name:'个人批注'}).fill('旧版的第四段好看')
  await submit(p).click()
  await inspect(p).first().waitFor()
  assert.match(await inspect(p).innerText(),/复用原文/)
  await confirm(p)
  const reused=await captures(admin)
  assert.equal(reused.versions.length,2)
  assert.ok(reused.notes[0].blocks[1].html.includes('#/'+original.id+'?block='+original.blocks[5].id))
  assert.equal(reused.notes[0].blocks[2].html,'旧版的第四段好看')
  await grant(notes.id,1)
  const visible=(await captures(editor)).pages.find(page=>page.id===notes.id)
  assert.ok(visible)
  assert.doesNotMatch(JSON.stringify(visible),/sv1|scpara|example\.invalid|只在原文|雨季第三段/)
  assert.match(JSON.stringify(visible),/data-bl-private/)
  assert.equal((await captures(editor)).versions.length,0)
  await p.reload()
  await waitForEditor(p,notes.id)
  await article(p,'再订正')
  assert.match(await error(p).innerText(),/批注页|权限/)
  assert.equal((await captures(admin)).versions.length,2)
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
}))

const highlight=(id,text,location,note='')=>({id,text,location,note,highlighted_at:'2026-04-09T02:00:00Z'})
const book=(id,title,highlights)=>({user_book_id:id,title,author:'林风',highlights})
const reading=(...results)=>JSON.stringify({results,nextPageCursor:'synthetic-next'})
test('highlights resume by source across exports and keep earlier versions and manual annotations',async()=>withWorkspace(async(base,browser)=>{
  const {p,admin,errors,outside,shot}=await start(base,browser)
  const first=book(10,'纸与墨',[highlight(1,'初版第一条',12,'一条读书批注'),highlight(2,'看见句子，想起夏天。',16)])
  const extra=book(20,'草木集',[highlight(5,'四月的树。',58)])
  await openImport(p)
  await file(p,'highlights.json',reading(first))
  assert.match(await inspect(p).innerText(),/新增 2 条/)
  assert.match(await dialog(p).innerText(),/还有下一批/)
  await confirm(p)
  const initial=await captures(admin)
  assert.equal(initial.versions.length,1)
  const notes=initial.notes[0]
  const target=notes.blocks.find(b=>b.html==='一条读书批注')
  assert.ok(target)
  await Promise.all([saved(p),p.locator('#scroll [data-bid="'+target.id+'"] .rich').fill('我自己的手记')])
  await Promise.all([saved(p),p.locator('#scroll .page-title').first().fill('手动改名的批注')])
  const updated=book(10,'纸与墨',[highlight(1,'修订后的第一条',12,'正文订正'),first.highlights[1],highlight(3,'新读到的内容',50,'读后感')])
  const batch=reading(updated,extra)
  await openImport(p)
  await file(p,'batch.json',batch)
  assert.equal(await inspect(p).count(),2)
  assert.match(await inspect(p).first().innerText(),/新增 1 条，订正 1 条，已有 1 条/)
  await shot('book')
  // Interrupt the batch after the first write reached the disposable server.
  // Hold the actual reply until cancellation. Installing and removing a
  // second route during a request can race the fixture's same-origin guard.
  await p.evaluate(()=>{
    const original=window.fetch
    const pending=Promise.withResolvers()
    window.resumeReply=()=>pending.resolve()
    window.fetch=async function(url,options){
      if(!String(url).endsWith('/api/team')||typeof options?.body!=='string'||
         JSON.parse(options.body).action!=='commit')return original.call(window,url,options)
      window.fetch=original
      const response=await original.call(window,url,options)
      window.savedStatus=response.status
      await pending.promise
      return response
    }
  })
  await Promise.all([saved(p),submit(p).click()])
  await p.waitForFunction(()=>Number.isInteger(window.savedStatus))
  assert.equal(await p.evaluate(()=>window.savedStatus),200)
  await p.keyboard.press('Escape')
  await dialog(p).waitFor({state:'detached'})
  await p.evaluate(()=>window.resumeReply())
  const partial=await captures(admin)
  assert.equal(partial.notes.length,1)
  assert.equal(partial.versions.length,2)
  await p.reload()
  await waitForEditor(p,notes.id)
  await openImport(p)
  await file(p,'renamed.json',batch)
  assert.match(await inspect(p).first().innerText(),/无需重复导入/)
  await confirm(p)
  const done=await captures(admin)
  assert.equal(done.notes.length,2)
  assert.equal(done.versions.length,3)
  const live=done.notes.find(x=>x.id===notes.id)
  assert.equal(live.title,'手动改名的批注')
  assert.equal(live.blocks.find(b=>b.id===target.id).html,'我自己的手记')
  assert.deepEqual(live.blocks.filter(b=>b.type==='quote').map(b=>b.html),['修订后的第一条','新读到的内容','初版第一条','看见句子，想起夏天。'])
  assert.deepEqual(done.versions.find(v=>v.id===initial.versions[0].id),initial.versions[0])
  const csv='Book Title,Book Author,source_id,Highlight ID,Location,Highlight,Note\n纸与墨,林风,10,3,50,新读到的内容,读后感\n纸与墨,林风,10,4,90,"有,逗号","第二页\n笔记"'
  await openImport(p)
  await file(p,'highlights.csv',csv)
  assert.match(await inspect(p).first().innerText(),/新增 1 条，订正 0 条，已有 1 条/)
  await confirm(p)
  const final=await captures(admin)
  assert.equal(final.notes.length,2)
  assert.equal(final.versions.length,4)
  assert.match(JSON.stringify(final.notes),/第二页<br>笔记/)
  const newAnnotation=book(10,'纸与墨',[highlight(1,'初版第一条',12,'外部改过的批注')])
  for(const [name,text] of [['first.json',reading(first)],['other.json',batch],['duplicate.csv',csv],['remote-note.json',reading(newAnnotation)]]){
    await openImport(p)
    await file(p,name,text)
    assert.equal(await submit(p).textContent(),'打开批注')
    await confirm(p)
    assert.equal((await captures(admin)).head.rev,final.head.rev)
  }
  const receipts=await waitForReadback(()=>cacheRecords(p,'imports'),
    rows=>rows.some(r=>r.phase==='committed'&&r.root===live.id),'clip import receipt was not confirmed')
  assert.doesNotMatch(JSON.stringify(receipts),/synthetic-next|纸与墨|读后感|手动改名|夏天/)
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
}))

test('a stale preview never creates a second source, overwrites a draft, or follows a moved page',async()=>withWorkspace(async(base,browser)=>{
  const {p,open,admin,seed,errors}=await start(base,browser)
  const current=(await admin('sync')).doc.home
  const other=await open(current,true)
  await article(p)
  await article(other)
  await confirm(p)
  await submit(other).click()
  await error(other).waitFor()
  const original=await captures(admin)
  assert.equal(original.notes.length,1)
  assert.equal(original.versions.length,1)
  const notes=original.notes[0]
  await article(p,'调整稿')
  await seed(admin,[{...notes,blocks:[...notes.blocks,{id:'manual',type:'text',html:'来自另一个标签页'}]}])
  await submit(p).click()
  await error(p).waitFor()
  const after=await captures(admin)
  assert.equal(after.notes[0].blocks.at(-1).html,'来自另一个标签页')
  assert.equal(after.versions.length,1)
  await seed(admin,[{...after.notes[0],parent:current}])
  await p.reload()
  await waitForEditor(p,notes.id)
  await article(p,'调整稿')
  assert.match(await error(p).innerText(),/页面位置|权限/)
  await seed(admin,[{...after.notes[0],parent:null,trash:Date.now()}])
  await p.goto(base+'/#/'+current)
  await p.reload()
  await waitForEditor(p,current)
  await article(p,'调整稿')
  assert.match(await error(p).innerText(),/页面位置|权限/)
  assert.equal((await captures(admin)).versions.length,1)
  assert.deepEqual(errors,[])
}))

test('clipboard and Markdown clips use safe text and stay usable at narrow widths',async()=>withWorkspace(async(base,browser)=>{
  const {p,admin,errors,outside,shot}=await start(base,browser)
  await openImport(p)
  await p.setViewportSize({width:390,height:844})
  await dialog(p).locator('textarea').first().evaluate((el,raw)=>{
    const data=new DataTransfer()
    data.setData('text/html',raw)
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  },html())
  await shot('mobile')
  await dialog(p).getByRole('checkbox').check()
  await dialog(p).getByRole('spinbutton').fill('3')
  await dialog(p).locator('input[type=url]').fill('https://owner:private@example.invalid/')
  await submit(p).click()
  await error(p).waitFor()
  assert.equal((await captures(admin)).notes.length,0)
  await dialog(p).locator('input[type=url]').fill(sourceURL)
  await submit(p).click()
  await inspect(p).first().waitFor()
  await p.setViewportSize({width:320,height:568})
  assert.ok(await dialog(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.querySelector('.modal-body').scrollWidth<=el.querySelector('.modal-body').clientWidth+1))
  await shot('narrow')
  await confirm(p)
  const result=await captures(admin)
  assert.equal(result.notes[0].blocks.find(b=>b.type==='quote')?.html,'雨季第三段 · 初稿。')
  await p.setViewportSize({width:1400,height:880})
  await p.reload()
  await waitForEditor(p,result.notes[0].id)
  await openImport(p)
  await file(p,'source.md','# 港口\n\n> 一起出发\n\n![避免加载](https://images.invalid/sample.png)\n\n[短文](https://example.invalid/read)',true)
  await p.waitForFunction(()=>document.querySelector('.source-import textarea')?.value.includes('一起出发'))
  await dialog(p).locator('input[type=url]').fill('https://example.invalid/port')
  await shot('form')
  await submit(p).click()
  await inspect(p).first().waitFor()
  await confirm(p)
  const done=await captures(admin)
  const snap=done.versions.find(v=>v.title.startsWith('港口'))
  assert.equal(snap.blocks[2].type,'h1')
  assert.equal(snap.blocks[3].type,'quote')
  assert.ok(!snap.blocks.some(b=>b.media))
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
}))

test('source keys isolate people and workspaces and refuse a modified source even after re-locking',async()=>withWorkspace(async(base,browser)=>{
  const {admin,editor,seed,open,p,errors}=await start(base,browser)
  await article(p)
  await confirm(p)
  const original=await captures(admin)
  const ownerNote=original.notes[0]
  const ownerPage=original.versions[0]
  await seed(editor,[{id:'helper',title:'入口',blocks:[],created:1,updated:1,parent:null,props:{}}])
  const member=await open('helper',false)
  await article(member)
  await confirm(member)
  const own=await captures(editor)
  assert.equal(own.notes.length,1)
  assert.notEqual(own.notes[0].id.slice(0,35),ownerNote.id.slice(0,35))
  assert.equal((await captures(admin)).head.doc.pages[ownerNote.id].title,ownerNote.title)
  await member.context().close()
  const second=await admin('workspace-create',{name:'另一间书房'})
  await p.goto(base+'/w/'+second.id+'/')
  await waitForEditor(p)
  await article(p)
  await confirm(p)
  const id=await p.locator('#scroll [data-doc]').first().getAttribute('data-doc')
  assert.match(id,/^sn1/)
  assert.notEqual(id.slice(0,35),ownerNote.id.slice(0,35))
  await seed(admin,[{...ownerPage,locked:false}])
  const altered=structuredClone(ownerPage)
  altered.blocks[4].html='编辑后的原稿'
  await seed(admin,[altered])
  await p.goto(base+'/#/'+ownerNote.id)
  await waitForEditor(p,ownerNote.id)
  await article(p,'来自新版本')
  assert.match(await error(p).innerText(),/原文或批注页/)
  const final=await captures(admin)
  assert.equal(final.versions.length,1)
  assert.equal(final.versions[0].blocks[4].html,'编辑后的原稿')
  assert.deepEqual(errors,[])
}))

test('a clipped citation in the next column survives the same subtree edit via keyboard and scoped tools',async()=>withWorkspace(async(base,browser)=>{
  const {p,admin,seed,errors,outside}=await start(base,browser)
  await article(p)
  await confirm(p)
  const {notes:[note],versions:[version]}=await captures(admin)
  const [stamp,reference,personal]=note.blocks
  const outer={columns:'outer',side:0,columnWidths:[3,2]}
  const lane=side=>({...outer,columnPath:[{id:'inner',side,widths:[4,5]}]})
  const original=[
    stamp,
    {id:'left',type:'text',html:'本栏',...lane(0)},
    {id:'parent',type:'toggle',html:'折叠组',...lane(0)},
    {id:'child',type:'bullet',html:'下级',depth:1,...lane(0)},
    {...reference,depth:1,...lane(1)},
    {...personal,depth:2,...lane(1)},
    {id:'right',type:'text',html:'另一栏',...lane(1)},
    {id:'other',type:'text',html:'外层另一栏',...outer,side:1},
  ]
  await seed(admin,[{...note,blocks:original}])
  await p.reload()
  await waitForEditor(p,note.id)
  const read=async()=>(await captures(admin)).notes[0].blocks
  const edit=async key=>{
    await Promise.all([saved(p),p.keyboard.press(key)])
    return read()
  }
  await p.locator('[data-bid=parent] .rich').press('Escape')
  await p.locator('.block-toolbar').waitFor()
  const removed=await edit('Backspace')
  assert.deepEqual(removed,[...original.slice(0,2),...original.slice(4)])
  assert.deepEqual(await edit('ControlOrMeta+z'),original)
  assert.deepEqual(await edit('ControlOrMeta+Shift+z'),removed)
  assert.deepEqual(await edit('ControlOrMeta+z'),original)

  // The HTTP response can arrive before the editor consumes it. Let the
  // keyboard undo finish before another writer changes the same page.
  await p.locator('.save-indicator .edit-state').filter({hasText:/上次编辑|Last edited/}).waitFor({state:'attached'})
  await waitForReadback(()=>cacheRecords(p,'drafts'),
    rows=>rows.every(row=>!Object.hasOwn(row.delta?.pages??{},note.id)),'keyboard undo still had a pending draft')
  assert.deepEqual(await read(),original)

  const {token}=await admin('api-create',{name:'引文验证',
    grant:{rights:['read','update','delete'],pages:[note.id,version.id],approval:'trusted'}})
  const tool=async(name,args={})=>{
    const response=await fetch(base+'/api/v1/tools/'+name,{method:'POST',
      headers:{'X-Boundless':'1','Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({page_id:note.id,...args})})
    assert.equal(response.status,200,name)
    return response.json()
  }
  const receipt=await tool('remove_block',{block_id:'parent',if_revision:(await tool('get_page')).revision})
  assert.deepEqual(await read(),removed)
  await admin('mcp-review',{id:receipt.activityId,decision:'undo'})
  assert.deepEqual(await read(),original)
  await tool('append_markdown',{after_block_id:'parent',markdown:'- 同栏列表\n  - 叶子',
    if_revision:(await tool('get_page')).revision})
  const inserted=await read()
  assert.deepEqual([...inserted.slice(0,4),...inserted.slice(6)],original)
  assert.deepEqual(inserted.slice(4,6).map(b=>[b.html,b.depth,b.columnPath]),
    [['同栏列表',0,lane(0).columnPath],['叶子',1,lane(0).columnPath]])
  await p.reload()
  await waitForEditor(p,note.id)
  await article(p)
  assert.equal(await submit(p).textContent(),'打开批注')
  await confirm(p)
  assert.deepEqual(await read(),inserted)
  assert.deepEqual((await captures(admin)).versions,[version])
  const anchor='#/'+version.id+'?block='+version.blocks[4].id
  await p.locator('#scroll .rich a[href="'+anchor+'"]').first().click()
  await waitForEditor(p,version.id)
  assert.equal(new URL(p.url()).hash,anchor)
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
},{enableMcp:true}))

test('Readwise TSV preserves final empty cells and still rejects an actually short row',async()=>withWorkspace(async(base,browser)=>{
  const {p,admin,errors,outside}=await start(base,browser)
  const header='Book Title\tBook Author\tsource_id\tHighlight ID\tLocation\tHighlight\tNote'
  const first='茶园\t方晴\t201\t41\t11\t"春天\t的茶"\t第一条批注'
  const last='茶园\t方晴\t201\t42\t12\t末条摘录'
  const source=header+'\n'+first+'\n'+last
  await openImport(p)
  await file(p,'readwise.tsv',source+'\t\n')
  assert.equal(await error(p).count(),0)
  assert.match(await inspect(p).innerText(),/新增 2 条/)
  await confirm(p)
  const initial=await captures(admin)
  assert.equal(initial.notes.length,1)
  assert.equal(initial.versions.length,1)
  assert.match(JSON.stringify(initial.notes),/第一条批注/)
  assert.equal(initial.notes[0].blocks.filter(b=>b.type==='quote').length,2)
  assert.match(JSON.stringify(initial.versions),/末条摘录/)
  // No trailing newline, Windows with BOM, and two terminal empty fields.
  for(const data of [source+'\t','\uFEFF\r\n'+(source+'\t\n').replace(/\n/g,'\r\n'),
      header+'\tHighlighted At\n'+first+'\t\n'+last+'\t\t\n\n']){
    await openImport(p)
    await file(p,'other.tsv',data)
    assert.equal(await error(p).count(),0)
    assert.equal(await submit(p).textContent(),'打开批注')
    await confirm(p)
    assert.equal((await captures(admin)).head.rev,initial.head.rev)
  }
  await openImport(p)
  for(const data of [source+'\n',source+'\t\t\n',header+'\n茶园\t方晴\t201\t43\t13\t\t\n']){
    await file(p,'missing.tsv',data)
    await error(p).waitFor()
    assert.equal(await inspect(p).count(),0)
  }
  assert.equal((await captures(admin)).head.rev,initial.head.rev)
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
}))

test('source preflight rejects missing fields, malformed and ambiguous records without a commit',async()=>withWorkspace(async(base,browser)=>{
  const {p,admin,errors,outside}=await start(base,browser)
  const startRev=(await admin('sync')).rev
  await openImport(p)
  for(const [name,text] of [
    ['broken.json','[{"text":"partial"'],
    ['empty.csv','title,author,text\n孤本,林风,'],
    ['ambiguous.tsv','title\tauthor\tlocation\ttext\n孤本\t林风\t1\t第一句\n孤本\t林风\t1\t另一句'],
    ['bad-url.json','[{"title":"摘录","text":"第一句","url":"javascript:void(0)"}]'],
    ['large.json',' '.repeat(2*1024*1024+1)],
  ]){
    await file(p,name,text)
    await error(p).waitFor()
    assert.equal(await inspect(p).count(),0)
  }
  assert.equal((await admin('sync')).rev,startRev)
  assert.deepEqual(errors,[])
  assert.deepEqual(outside,[])
}))

test('a cold version picker skips deferred reading highlights and a book preview batches just its own sources',
  {skip:!process.env.BOUNDLESS_TEAM_BIN,timeout:60000},async()=>withWorkspace(async(base,browser)=>{
    const {admin,grant,open,seed}=await setup(base,browser)
    for(let i=0;i<1000;i+=200)await seed(admin,Array.from({length:200},(_,j)=>{
      const id='journal'+(i+j)
      return {id,title:id,created:1,updated:1,parent:null,props:{},
        blocks:[{id:'entry'+id,type:'text',html:'无关的航海日记。'.repeat(12)}]}
    }))
    const initial=await open('journal327',true)
    await article(initial)
    await confirm(initial)
    const books=Array.from({length:6},(_,i)=>book(150+i,i?'海岛 '+i:'水面笔记',
      [highlight(500+i,'书摘条目 '+i,10+i)]))
    await openImport(initial)
    await file(initial,'highlights.json',reading(...books))
    await confirm(initial)
    await initial.context().close()
    const before=await captures(admin)
    const origin=before.versions.find(v=>v.blocks[0].type==='bookmark')
    const snapshot=i=>before.versions.find(v=>v.blocks[2].html.endsWith('书摘条目 '+i))
    const staged=await admin('sync',{openPages:['journal327']})
    assert.equal(staged.deferredBodies.includes(origin.id),false)
    assert.equal(snapshot(0).title,origin.title)
    for(let i=0;i<books.length;i++)assert.ok(staged.deferredBodies.includes(snapshot(i).id))
    const tab=await open('journal327',true)
    const reads=[],writes=[],errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    tab.on('request',r=>{
      if(r.url()!==base+'/api/team'||r.method()!=='POST')return
      const data=r.postDataJSON()
      if(data.action==='page-bodies'&&!data.prefetch)reads.push(Object.keys(data.pages))
      if(data.action==='commit')writes.push('commit')
    })
    await openImport(tab)
    await action(tab,'引用旧版').click()
    const picker=dialog(tab).getByRole('combobox',{name:'原文版本'})
    await picker.waitFor()
    assert.equal(await picker.evaluate(el=>el.value),origin.id)
    await action(tab,'选择版本').click()
    await dialog(tab).locator('textarea').first().waitFor()
    assert.equal(await dialog(tab).getByRole('textbox',{name:'原始网址'}).inputValue(),sourceURL)
    await tab.keyboard.press('Escape')
    assert.deepEqual(reads,[])
    for(const pass of [0,1]){
      await openImport(tab)
      await file(tab,'books.json',reading(...books.slice(0,4)))
      assert.equal(await inspect(tab).count(),4)
      assert.match(await inspect(tab).first().innerText(),/无需重复/)
      assert.equal(reads.length,1,'redundant reads on pass '+pass)
      assert.deepEqual(new Set(reads[0]),new Set([0,1,2,3].map(i=>snapshot(i).id)))
      await tab.keyboard.press('Escape')
    }

    // The delayed response was authorized when sent. Its contents must
    // never be used once access changes, even if the related tab is gone.
    await tab.evaluate(()=>{
      const send=window.fetch.bind(window)
      const hold=new Promise(resolve=>{window.resumeBookCheck=resolve})
      window.fetch=async(url,init)=>{
        if(!String(url).endsWith('/api/team')||typeof init?.body!=='string'||
           JSON.parse(init.body).action!=='page-bodies')return send(url,init)
        const response=await send(url,init)
        window.bookReadArrived=true
        await hold
        return response
      }
    })
    try{
      await openImport(tab)
      const [chooser]=await Promise.all([tab.waitForEvent('filechooser'),action(tab,'导入书摘').click()])
      await chooser.setFiles({name:'delayed.json',mimeType:'application/json',buffer:Buffer.from(reading(...books.slice(-2)))})
      await tab.waitForFunction(()=>window.bookReadArrived)
      const note=before.notes.find(p=>p.id.startsWith('sn1'+snapshot(4).id.slice(3,35)))
      const changed=tab.waitForResponse(async r=>{
        if(r.url()!==base+'/api/team'||r.request().postDataJSON()?.action!=='sync')return false
        return (await r.json()).access>staged.access
      })
      await grant(note.id,1)
      await changed
      await tab.evaluate(()=>window.resumeBookCheck())
      await tab.waitForFunction(()=>!document.querySelector('.source-import')||document.querySelector('.source-import-status.failure'))
      assert.equal(await inspect(tab).count(),0)
      assert.deepEqual(writes,[])
      const end=await captures(admin)
      assert.deepEqual(end.versions,before.versions)
      assert.deepEqual(end.notes,before.notes)
      assert.deepEqual(errors,[])
    }finally{
      await tab.evaluate(()=>window.resumeBookCheck?.()).catch(()=>{})
      await tab.context().close()
    }
  }))

test('BUG-086: a new web clip citation cannot split the opening column group',async()=>withWorkspace(async(base,browser)=>{
  const {admin,p}=await start(base,browser)
  await article(p)
  await confirm(p)
  const {head,notes:[note]}=await captures(admin)
  for(const i of [0,1])Object.assign(note.blocks[i],{columns:'clipColumns',side:i,columnWidths:[2,1]})
  const {rev,access,versions}=head
  await admin('commit',{since:rev,access,versions,request:randomUUID(),delta:{pages:{[note.id]:note}}})
  await p.reload()
  await waitForEditor(p,note.id)
  await article(p,'新版本','第二条批注')
  await confirm(p)
  const {notes:[next]}=await captures(admin)
  assert.deepEqual(next.blocks.slice(0,2),note.blocks.slice(0,2))
  assert.equal(next.blocks[2].columns,undefined)
  assert.ok(next.blocks.some(b=>b.html==='第二条批注'))
}))
