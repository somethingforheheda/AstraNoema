import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { note, saved, setup, soon, text } from './collab-fixture.mjs'

const article='toggle_mix'
const locations=[0,1024,2041]
const row=(p,i)=>p.locator('#scroll [data-bid="line'+i+'"]')
const marker=(p,i)=>row(p,i).locator('.toggle-marker')
async function seedMixed(base,browser){
  const fixture=await setup(base,browser)
  const {admin}=fixture
  const {rev,access,versions}=await admin('sync')
  const blocks=Array.from({length:2048},(_,i)=>text('line'+i,'星念第 '+i+' 段'))
  for(const i of locations){
    Object.assign(blocks[i],{type:'toggle',closed:true})
    Object.assign(blocks[i+1],{type:'h2',depth:1,html:'章节 '+i})
    Object.assign(blocks[i+2],{type:'number',depth:1})
    Object.assign(blocks[i+3],{type:'number',depth:1})
    Object.assign(blocks[i+4],{type:'toggle',depth:1,closed:true})
    Object.assign(blocks[i+5],{type:'h3',depth:2,html:'小节 '+i})
    Object.assign(blocks[i+6],{depth:1})
  }
  for(let i=1024;i<=1032;i++)Object.assign(blocks[i],{
    columns:'outer',side:i===1032?1:0,columnWidths:[60,40],
    ...(i===1032?{}:{columnPath:[{id:'nested',side:i===1031?1:0,widths:[1,1]}]}),
  })
  blocks[9]={id:'contents',type:'toc',html:''}
  blocks[404]={id:'photo',type:'image',media:{url:base+'/boundless.svg',name:'test.svg',mime:'image/svg+xml'}}
  blocks[1177]={id:'database',type:'database',db:'inline',
    views:[{id:'table',name:'表格',layout:'table',filters:[],sorts:[],hidden:[],widths:{},wrap:{},calc:{}}]}
  const pages={
    [article]:note(article,blocks),
    record:{...note('record',[text('row','记录')]),title:'保留记录',parent:article,db:'inline',num:1},
  }
  const inline={id:'inline',page:article,title:'关联表',order:['record'],seq:1,templates:[],
    columns:[{id:'title',type:'title',name:'名称',width:180,options:[]}]}
  await admin('commit',{since:rev,access,versions,request:randomUUID(),delta:{pages,dbs:{inline}}})
  return fixture
}
async function remember(p){
  await p.locator('#scroll [data-bid="database"] .database').waitFor({state:'attached'})
  await p.locator('#scroll [data-bid="photo"] img').first().waitFor({state:'attached'})
  await p.evaluate(ids=>{
    const select=s=>document.querySelector('#scroll '+s)
    const rows=ids.map(i=>select('[data-bid="line'+i+'"]'))
    window.kept=[...rows,...rows.map(r=>r.querySelector('.rich')),...rows.map(r=>r.querySelector('.toggle-marker')),
      select('.blocks'),select('.database'),select('[data-bid="photo"] img'),select('[data-bid="line1031"]')]
    window.outlineSignals=0
    select('.blocks').addEventListener('ink:outline-sync',()=>window.outlineSignals++)
  },locations)
}
async function backwards(p,i){
  await row(p,i).locator('.rich').evaluate(el=>{
    el.scrollIntoView({block:'center',behavior:'instant'})
    el.focus({preventScroll:true})
    getSelection().setBaseAndExtent(el.firstChild,4,el.firstChild,1)
  })
}
function snapshot(i){
  const body=document.querySelector('#scroll .blocks')
  const row=index=>body.querySelector('[data-bid="line'+index+'"]')
  const field=row(i).querySelector('.rich'),marker=row(i).querySelector('.toggle-marker')
  const selection=getSelection()
  const scroller=document.getElementById('scroll').getBoundingClientRect()
  const rect=marker.getBoundingClientRect()
  return {
    same:window.kept.every(el=>el?.isConnected),
    expanded:marker.getAttribute('aria-expanded')==='true',
    visible:rect.height>0&&rect.bottom>=scroller.top&&rect.top<=scroller.bottom,
    focus:document.activeElement===field,button:document.activeElement===marker,
    backwards:selection.anchorNode===field.firstChild&&selection.focusNode===field.firstChild&&
      selection.anchorOffset===4&&selection.focusOffset===1,
    rows:[1,2,3,4,5,6].filter(n=>row(i+n)),
    hidden:[1,2,3,4,5,6].filter(n=>body.foldedBlocks.has('line'+(i+n))),
    numbers:[2,3].map(n=>row(i+n)?.querySelector('.number-marker')?.textContent),
    signals:window.outlineSignals,
  }
}

test('toggles keep the same mixed article, nested lanes and selection through undo and redo',
  {timeout:90000},()=>withWorkspace(async(base,browser)=>{
    const {admin,open}=await seedMixed(base,browser)
    const p=await open(article,true)
    const read=async()=>(await admin('sync')).doc.pages[article].blocks
    try{
      await remember(p)
      const original=await read()
      let signals=0
      for(const i of locations){
        await backwards(p,i)
        const check=async(key,open)=>{
          const [res]=await Promise.all([saved(p),p.keyboard.press(key)])
          assert(res.request().postDataJSON().yjs?.[article])
          const state=await p.evaluate(snapshot,i)
          assert(state.same&&state.backwards&&state.focus&&state.visible,JSON.stringify(state))
          assert.equal(state.expanded,open)
          assert.equal(state.signals,++signals)
          assert.deepEqual(state.rows,open?[1,2,3,4,6]:[])
          assert.deepEqual(state.hidden,open?[5]:[1,2,3,4,5,6])
          if(open)assert.deepEqual(state.numbers,['1.','2.'])
          assert.equal((await read())[i].closed,!open)
        }
        await check(i===1024?'Control+Enter':'Meta+Enter',true)
        await check('ControlOrMeta+z',false)
        await check('ControlOrMeta+Shift+z',true)
        await check('ControlOrMeta+Enter',false)
      }
      assert.deepEqual(await read(),original)
      const click=async i=>Promise.all([saved(p),marker(p,i).click()])
      await click(1024)
      assert((await p.evaluate(snapshot,1024)).button)
      await click(1028)
      await click(1024)
      assert.deepEqual((await p.evaluate(snapshot,1024)).hidden,[1,2,3,4,5,6])
      await click(1024)
      const opened=await p.evaluate(snapshot,1024)
      assert(opened.same&&opened.expanded&&opened.button)
      assert.deepEqual(opened.hidden,[])
      assert.equal(await row(p,1029).locator('..').evaluate(el=>el.classList.contains('column')),true)
      assert.equal(await p.locator('#scroll .lane-divider').count(),2)
      await p.reload()
      await waitForEditor(p,article)
      await row(p,1029).waitFor({state:'attached'})
      assert.equal(await marker(p,1028).getAttribute('aria-expanded'),'true')
    }finally{await p.context().close()}
  }))

test('read-only expansion and nested heading jumps never write or borrow state from another page',
  {timeout:60000},()=>withWorkspace(async(base,browser)=>{
    const {admin,seed,grant,open}=await seedMixed(base,browser)
    await seed(admin,[note('other',[{...text('line0','Another'),type:'toggle',closed:true},{...text('line1','Child'),depth:1}])])
    await grant(article,1)
    await grant('other',1)
    const p=await open(article)
    const writes=[]
    p.on('request',r=>{if(r.url()===base+'/api/team'&&r.postDataJSON()?.action==='commit')writes.push('write')})
    try{
      const original=await admin('sync')
      await remember(p)
      await marker(p,0).click()
      let state=await p.evaluate(snapshot,0)
      assert(state.same&&state.expanded)
      assert.deepEqual(state.hidden,[5])
      assert.equal(await row(p,1).locator('.rich').getAttribute('contenteditable'),'false')
      await marker(p,0).click()
      assert.deepEqual((await p.evaluate(snapshot,0)).rows,[])
      await p.locator('#scroll [data-bid="contents"] .toc-row').filter({hasText:'小节 1024'}).click()
      await row(p,1029).waitFor({state:'attached'})
      state=await p.evaluate(snapshot,1024)
      assert(state.same&&state.expanded)
      assert.deepEqual(state.hidden,[])
      await marker(p,1024).click()
      assert.deepEqual((await p.evaluate(snapshot,1024)).hidden,[1,2,3,4,5,6])
      await marker(p,0).click()
      await p.evaluate(()=>location.hash='#/other')
      await waitForEditor(p,'other')
      assert.equal(await marker(p,0).getAttribute('aria-expanded'),'false')
      await p.goto(base+'/#/'+article)
      await p.reload()
      await waitForEditor(p,article)
      assert.equal(await marker(p,0).getAttribute('aria-expanded'),'false')
      const end=await admin('sync')
      assert.deepEqual(end.doc.pages[article],original.doc.pages[article])
      assert.deepEqual(writes,[])
    }finally{await p.context().close()}
  }))


test('an independent edit beneath a closed toggle is visible on expansion, without reusing stale rows',
  {timeout:60000},()=>withWorkspace(async(base,browser)=>{
    const {admin,grant,open,seed}=await seedMixed(base,browser)
    await grant(article,4)
    const p=await open(article)
    const writes=[]
    p.on('request',r=>{if(r.url()===base+'/api/team'&&r.postDataJSON()?.action==='commit')writes.push('write')})
    try{
      await remember(p)
      const read=async()=>(await admin('sync')).doc.pages[article]
      const peer=async title=>{
        const page=await read()
        page.blocks[1025].html=title
        await seed(admin,[page])
        await p.locator('#scroll [data-bid="contents"] .toc-row').filter({hasText:title}).waitFor({state:'attached'})
      }
      await peer('第一次改标题')
      assert.equal(await row(p,1025).count(),0)
      const act=()=>Promise.all([saved(p),marker(p,1024).click()])
      await act()
      assert.equal(await row(p,1025).locator('.rich').textContent(),'第一次改标题')
      await peer('当前展开的标题')
      assert.equal(await row(p,1025).locator('.rich').textContent(),'当前展开的标题')
      await act()
      assert.equal(await row(p,1025).count(),0)
      await peer('再次展开的标题')
      await act()
      assert.equal(await row(p,1025).locator('.rich').textContent(),'再次展开的标题')
      assert((await p.evaluate(snapshot,1024)).same)
      assert.equal(writes.length,3)
      const stale=await marker(p,1024).elementHandle()
      await grant(article,1)
      await soon(async()=>await row(p,1024).locator('.rich').getAttribute('contenteditable')==='false','permission changed')
      await stale.evaluate(el=>el.click())
      await delay(300)
      assert.equal(writes.length,3)
      assert.equal((await read()).blocks[1024].closed,false)
      assert.equal(await marker(p,1024).getAttribute('aria-expanded'),'true')
    }finally{await p.context().close()}
  }))

test('undoing a fold removes an initially absent closed property and leaves the neighboring list numbers intact',
  async()=>withWorkspace(async(base,browser)=>{
    const {admin,seed,open}=await setup(base,browser)
    const list=i=>({...text('line'+i,'编号 '+i),type:'number'})
    const blocks=[list(0),{...text('line1','展开'),type:'toggle'},{...list(2),depth:1},list(3),list(4)]
    await seed(admin,[note(article,blocks)])
    const p=await open(article,true)
    try{
      const grip=await marker(p,1).elementHandle()
      const read=async()=>(await admin('sync')).doc.pages[article].blocks
      await Promise.all([saved(p),marker(p,1).click()])
      assert.equal((await read())[1].closed,true)
      assert.equal(await row(p,2).count(),0)
      await Promise.all([saved(p),p.keyboard.press('ControlOrMeta+z')])
      assert.deepEqual(await read(),blocks)
      assert(await grip.evaluate(el=>el.isConnected&&el.getAttribute('aria-expanded')==='true'))
      assert.deepEqual(await p.locator('#scroll .number-marker').allTextContents(),['1.','1.','1.','2.'])
      await Promise.all([saved(p),p.keyboard.press('ControlOrMeta+Shift+z')])
      assert(await grip.evaluate(el=>el.isConnected&&el.getAttribute('aria-expanded')==='false'))
      assert.deepEqual(await p.locator('#scroll .number-marker').allTextContents(),['1.','1.','2.'])
    }finally{await p.context().close()}
  }))

test('a folded linked table and list remount independently and the outside database stays usable',
  {timeout:60000},()=>withWorkspace(async(base,browser)=>{
    const {admin,open,seed}=await seedMixed(base,browser)
    const initial=await admin('sync')
    const page=initial.doc.pages[article]
    const source=page.blocks[1177]
    Object.assign(page.blocks[1200],{type:'toggle',closed:false})
    for(const [i,layout] of [[1201,'table'],[1202,'list']]){
      page.blocks[i]={...source,id:'line'+i,depth:1,linked:true,
        views:[{...source.views[0],id:'linked'+i,layout}]}
    }
    await seed(admin,[page])
    const p=await open(article,true)
    try{
      await remember(p)
      const outside=p.locator('#scroll [data-bid="database"] .database')
      const inside=row(p,1201).locator('.database')
      const list=row(p,1202).locator('.database')
      const before=await outside.elementHandle()
      const click=async()=>Promise.all([saved(p),marker(p,1200).click()])
      const checkOuter=async()=>{
        assert(await before.evaluate(el=>el.isConnected))
        assert(await p.evaluate(()=>window.kept.every(el=>el.isConnected)))
      }
      for(let n=0;n<2;n++){
        const previous=await inside.elementHandle()
        await inside.locator('.db-row').first().waitFor({state:'attached'})
        await list.waitFor({state:'attached'})
        await click()
        assert.equal(await previous.evaluate(el=>el.isConnected),false)
        assert.equal(await inside.count(),0)
        assert.equal(await list.count(),0)
        await checkOuter()
        await click()
        await inside.waitFor({state:'attached'})
        await list.waitFor({state:'attached'})
        await checkOuter()
        assert.equal(await previous.evaluate(el=>el.isConnected),false)
      }
      const box=inside.locator('.row-tools input').first()
      await box.check()
      assert(await box.isChecked())
      await click()
      await click()
      assert.equal(await box.isChecked(),false)
      await checkOuter()
      const end=await admin('sync')
      assert.deepEqual(end.doc.dbs.inline,initial.doc.dbs.inline)
      assert.deepEqual(end.doc.pages.record,initial.doc.pages.record)
    }finally{await p.context().close()}
  }))
