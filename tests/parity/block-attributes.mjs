import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { note, saved, setup, soon, text } from './collab-fixture.mjs'

const article='attribute_mix'
const sample=[0,1024,2047]
async function seedMixed(base, browser) {
  const fixture=await setup(base,browser)
  const {admin}=fixture
  const {rev,access,versions}=await admin('sync')
  const blocks=Array.from({length:2048},(_,i)=>text('line'+i,'星念样稿第 '+i+' 段🌲'))
  for(const i of sample)Object.assign(blocks[i],{type:'todo',checked:false})
  Object.assign(blocks[1],{type:'h2'})
  Object.assign(blocks[6],{type:'number'})
  Object.assign(blocks[1024],{columns:'lanes',side:0,columnWidths:[55,45]})
  Object.assign(blocks[1025],{columns:'lanes',side:1,columnWidths:[55,45]})
  blocks[404]={id:'photo',type:'image',media:{url:base+'/boundless.svg',name:'sample.svg',mime:'image/svg+xml'}}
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
const row=(p,i)=>p.locator('#scroll [data-bid="line'+i+'"]')
async function ready(p){
  await p.locator('#scroll [data-bid="database"] .database').waitFor({state:'attached'})
  await p.locator('#scroll [data-bid="photo"] img').first().waitFor({state:'attached'})
  await p.evaluate(() => {
    const all=['[data-bid="line0"]','[data-bid="line1024"]','[data-bid="line2047"]',
      '[data-bid="photo"] img','[data-bid="database"] .database','.blocks']
    window.preserved=all.map(s=>document.querySelector('#scroll '+s))
    for(const el of window.preserved.slice(0,3))window.preserved.push(el.querySelector('input.tick'),el.querySelector('.rich'))
  })
}
async function backwards(p,i){
  await row(p,i).locator('.rich').evaluate(el=>{
    el.scrollIntoView({block:'center',behavior:'instant'})
    el.focus({preventScroll:true})
    getSelection().setBaseAndExtent(el.firstChild,4,el.firstChild,1)
  })
}
function current(i){
  const el=document.querySelector('#scroll [data-bid="line'+i+'"]')
  const dom=el.querySelector('.rich')
  const sel=getSelection()
  return {
    same:window.preserved.every(el=>el?.isConnected),
    checked:el.querySelector('input.tick').checked, done:dom.classList.contains('done'),
    focus:document.activeElement===dom,
    backwards:sel.anchorNode===dom.firstChild&&sel.focusNode===dom.firstChild&&sel.anchorOffset===4&&sel.focusOffset===1,
    color:Array.from(el.classList).filter(c=>/^(?:color-|bg-mark|fg-mark)/.test(c)).sort(),
  }
}
async function palette(p,i,choice) {
  const grip=row(p,i).locator('.grip')
  await grip.hover()
  await grip.click()
  await p.locator('#pop .submenu-trigger').filter({hasText:'区块颜色'}).hover()
  const button=p.locator('#pop .palette-row[aria-label="'+choice+'"]')
  await button.waitFor()
  return button
}
test('task shortcuts, clicks and block colors preserve backwards selection, media and database rows',
  {timeout:90000},()=>withWorkspace(async(base,browser)=>{
    const {open,admin}=await seedMixed(base,browser)
    const p=await open(article,true)
    try{
      await ready(p)
      const read=async()=>(await admin('sync')).doc.pages[article].blocks
      const before=await read()
      for(const i of sample){
        await backwards(p,i)
        const check=async(action,checked,color=[])=>{
          const [response]=await Promise.all([saved(p),action()])
          assert(response.request().postDataJSON().yjs?.[article])
          assert.deepEqual(await p.evaluate(current,i),{same:true,checked,done:checked,focus:true,backwards:true,color})
          const b=(await read())[i]
          assert.equal(!!b.checked,checked)
          assert.equal(b.html,before[i].html)
          assert.deepEqual(b.color?['color-'+b.color,b.bg?'bg-mark':'fg-mark'].sort():[],color)
        }
        const press=key=>()=>p.keyboard.press(key)
        const undo=press('ControlOrMeta+z'),redo=press('ControlOrMeta+Shift+z')
        await check(press(i===1024?'Control+Enter':'Meta+Enter'),true)
        await check(undo,false)
        await check(redo,true)
        await check(()=>row(p,i).locator('input.tick').click(),false)
        const color=['bg-mark','color-blue']
        const button=await palette(p,i,'蓝色背景')
        await check(()=>button.click(),false,color)
        await check(undo,false)
        await check(redo,false,color)
      }
      const after=await read()
      assert.equal(after.length,before.length)
      assert.deepEqual(after.filter((_,i)=>!sample.includes(i)),before.filter((_,i)=>!sample.includes(i)))
      await p.reload()
      await waitForEditor(p,article)
      await ready(p)
      for(const i of sample)assert.deepEqual((await p.evaluate(current,i)).color,['bg-mark','color-blue'])
    }finally{await p.context().close()}
  }))


test('bulk color only touches selected blocks and restores absent attributes exactly',async()=>
  withWorkspace(async(base,browser)=>{
    const {admin,seed,open}=await setup(base,browser)
    const blocks=Array.from({length:140},(_,i)=>text('line'+i,'第 '+i+' 段'))
    blocks[11].color='red'
    blocks[11].bg=true
    await seed(admin,[note(article,blocks)])
    const read=async()=>(await admin('sync')).doc.pages[article].blocks
    const before=await read()
    const p=await open(article,true)
    try{
      const field=await row(p,11).locator('.rich').elementHandle()
      const bar=p.locator('.block-toolbar')
      for(const i of [3,46]){
        const grip=row(p,i).locator('.grip')
        await grip.hover()
        await grip.click({modifiers:['Shift']})
      }
      await bar.locator('[aria-label="颜色"]').click()
      await Promise.all([saved(p),p.locator('#pop .palette-row[aria-label="绿色文字"]').click()])
      const after=await read()
      for(const [i,b] of after.entries()){
        if(i<3||i>46)assert.deepEqual(b,before[i])
        else assert.deepEqual(b,{...before[i],color:'green',bg:false})
      }
      assert(await field.evaluate(el=>el.isConnected&&!!el.closest('.color-green.fg-mark')))
      await Promise.all([saved(p),p.keyboard.press('ControlOrMeta+z')])
      assert.deepEqual(await read(),before)
      assert(await field.evaluate(el=>el.isConnected&&!!el.closest('.color-red.bg-mark')))
      await Promise.all([saved(p),p.keyboard.press('ControlOrMeta+Shift+z')])
      assert.deepEqual(await read(),after)
      assert(await field.evaluate(el=>el.isConnected&&!!el.closest('.color-green.fg-mark')))
    }finally{await p.context().close()}
  }))

test('a collaborator keeps hidden references and peer text, and stale color controls cannot bypass a downgrade',
  {timeout:60000},()=>withWorkspace(async(base,browser)=>{
    const {admin,editor,seed,open,grant}=await setup(base,browser)
    const html='可见 <a class="mention" data-ref="protected" href="#/protected">隐藏来源</a> 正文'
    const first={...text('line0',html),type:'todo',checked:false}
    await seed(admin,[note('protected'),note(article,[first,text('line1','另一段')])])
    await grant(article,4)
    const read=async()=>(await admin('sync')).doc.pages[article].blocks
    const p=await open(article)
    try{
      const ref=row(p,0).locator('[data-bl-private="0"]')
      await ref.waitFor()
      const hidden=await ref.elementHandle()
      await row(p,0).locator('.rich').focus()
      await Promise.all([saved(p),p.keyboard.press('Control+Enter')])
      assert(await hidden.evaluate(el=>el.isConnected))
      assert.deepEqual((await read())[0],{...first,checked:true})
      const choose=await palette(p,0,'蓝色背景')
      await Promise.all([saved(p),choose.click()])
      assert(await hidden.evaluate(el=>el.isConnected))
      assert.deepEqual((await read())[0],{...first,checked:true,color:'blue',bg:true})
      assert(!JSON.stringify((await editor('sync')).doc.pages[article]).includes('隐藏来源'))
      const parent=(await admin('sync')).doc.pages[article]
      parent.blocks[1].html='另一位编辑者已更新'
      await seed(admin,[parent])
      await row(p,1).getByText('另一位编辑者已更新',{exact:true}).waitFor()
      await row(p,0).locator('.rich').focus()
      await Promise.all([saved(p),p.keyboard.press('ControlOrMeta+z')])
      const updated=await read()
      assert.equal(updated[1].html,'另一位编辑者已更新')
      assert.deepEqual(updated[0],{...first,checked:true})
      await ref.waitFor()
      const button=await (await palette(p,0,'绿色文字')).elementHandle()
      const tick=await row(p,0).locator('input.tick').elementHandle()
      await grant(article,1)
      await soon(async()=>await row(p,0).locator('.rich').getAttribute('contenteditable')==='false','read-only projection')
      await button.evaluate(el=>el.click())
      await tick.evaluate(el=>el.click())
      await delay(340)
      assert.deepEqual(await read(),updated)
      assert(!JSON.stringify((await editor('sync')).doc.pages[article]).includes('隐藏来源'))
    }finally{await p.context().close()}
  }))


test('offline colors and tasks replay one page, preserve other history, and only update the language when it changes',
  {timeout:60000},async()=>{
    const {readFile}=await import('node:fs/promises')
    const {fileURLToPath}=await import('node:url')
    const {build}=await import('esbuild')
    const {launchIsolated}=await import('../headless.mjs')
    const root=fileURLToPath(new URL('../../',import.meta.url))
    const {outputFiles}=await build({
      stdin:{resolveDir:root,contents:`
        import './public/app.js'
        import { S, change, flush } from './public/state.js'
        import { newPage } from './public/model.js'
        import { pref, preferences } from './public/ui.js'
        window.offlineQA={S,change,flush,newPage,pref,preferences}
      `},
      bundle:true,write:false,target:'es2022',external:['/math.js'],
    })
    const origin='http://127.0.0.1'
    const browser=await launchIsolated(['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'])
    try{
      const p=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce'})
      const errors=[]
      p.on('pageerror',e=>errors.push(e.message))
      p.setDefaultTimeout(10000)
      await p.route('**/*',async route=>{
        const {origin:source,pathname}=new URL(route.request().url())
        if(source===origin){
          if(pathname==='/mode.json')return route.fulfill({json:{app:'boundless-notes',mode:'browser'}})
          if(pathname==='/app.js')return route.fulfill({body:outputFiles[0].text,contentType:'text/javascript'})
          if(pathname==='/')return route.fulfill({body:await readFile(root+'public/index.html'),contentType:'text/html; charset=utf-8'})
          if(/^\/(base\.css|editor\.css|database\.css|motion\.css|boundless\.svg|favicon\.ico)$/.test(pathname))
            return route.fulfill({path:root+'public'+pathname})
        }
        return route.abort()
      })
      await p.goto(origin)
      await p.locator('#scroll .page-title').waitFor()
      const locales=await p.evaluate(async id=>{
        const {S,change,flush,newPage,pref,preferences}=window.offlineQA
        const root=document.documentElement
        pref.lang='zh'
        preferences()
        const observer=new MutationObserver(()=>{})
        observer.observe(root,{attributes:true,attributeFilter:['lang']})
        const locales=[]
        for(const lang of ['zh','en','en','zh','zh']){
          pref.lang=lang
          preferences()
          locales.push([root.lang,observer.takeRecords().length])
        }
        observer.disconnect()
        change('Seed',()=>{
          const page=S.doc.pages[id]=newPage('Tasks',null,{id})
          page.blocks=Array.from({length:160},(_,i)=>({id:'line'+i,type:i===159?'todo':'text',html:'路边的星光',checked:false}))
          S.doc.pages.other=newPage('Unchanged',null,{id:'other'})
        },false)
        await flush()
        return locales
      },article)
      assert.deepEqual(locales,[['zh-CN',0],['en',1],['en',0],['zh-CN',1],['zh-CN',0]])
      await p.goto(origin+'/#/'+article)
      await p.reload()
      await waitForEditor(p,article)
      await p.evaluate(()=>{
        const {S}=window.offlineQA
        window.otherBefore=S.doc.pages.other
        window.preserved=Array.from(document.querySelectorAll('#scroll .blocks,#scroll .rich'))
      })
      const read=()=>p.evaluate(async id=>{
        const {S,flush}=window.offlineQA
        await flush()
        const {doc}=await S.store.load()
        return {same:S.doc.pages.other===window.otherBefore,block:doc.pages[id].blocks.at(-1),other:doc.pages.other.title}
      },article)
      await backwards(p,159)
      const check=async(checked,color)=>{
        const live=await p.evaluate(current,159)
        assert(live.same&&live.focus&&live.backwards)
        assert.equal(live.checked,checked)
        assert.equal(live.done,checked)
        const persisted=await read()
        assert.equal(persisted.same,true)
        assert.equal(persisted.block.checked,checked)
        assert.equal(persisted.block.color,color)
        assert.equal(persisted.other,'Unchanged')
      }
      await p.keyboard.press('ControlOrMeta+Enter')
      await check(true)
      const button=await palette(p,159,'红色文字')
      await button.click()
      await check(true,'red')
      await p.keyboard.press('ControlOrMeta+z')
      await check(true)
      await p.keyboard.press('ControlOrMeta+z')
      await check(false)
      await p.keyboard.press('ControlOrMeta+Shift+z')
      await check(true)
      await p.keyboard.press('ControlOrMeta+Shift+z')
      await check(true,'red')
      await p.evaluate(id=>{
        const {S,change}=window.offlineQA
        const page=S.doc.pages[id]
        change('Two pages',()=>{
          page.blocks.at(-1).html='新的正文'
          S.doc.pages.other.title='Changed'
        },true,page)
      },article)
      assert.equal((await read()).other,'Changed')
      await row(p,159).locator('.rich').focus()
      await p.keyboard.press('ControlOrMeta+z')
      const restored=await read()
      assert.equal(restored.other,'Unchanged')
      assert.equal(restored.block.html,'路边的星光')
      assert.equal(restored.block.color,'red')
      await p.reload()
      await waitForEditor(p,article)
      assert.equal(await row(p,159).locator('input.tick').isChecked(),true)
      assert.deepEqual(errors,[])
    }finally{await browser.close()}
  })


test('a composing task ignores an unmarked command event and displaced controls cannot change the old page',
  {timeout:45000},()=>withWorkspace(async(base,browser)=>{
    const {admin,seed,open}=await setup(base,browser)
    const task={...text('line0','任务'),type:'todo',checked:false}
    await seed(admin,[note(article,[task]),note('away')])
    const p=await open(article,true)
    try{
      const read=async()=>(await admin('sync')).doc.pages[article].blocks[0]
      const cdp=await p.context().newCDPSession(p)
      const rich=row(p,0).locator('.rich')
      await rich.evaluate(el=>{
        el.focus()
        getSelection().collapse(el.firstChild,el.firstChild.length)
      })
      const shortcut=el=>el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,ctrlKey:true,key:'Enter'}))
      await cdp.send('Input.imeSetComposition',{text:'xing',selectionStart:4,selectionEnd:4})
      await rich.evaluate(shortcut)
      await delay(270)
      assert.deepEqual(await read(),task)
      await Promise.all([saved(p),cdp.send('Input.insertText',{text:'星'})])
      const final={...task,html:'任务星'}
      assert.deepEqual(await read(),final)
      const oldEditor=await rich.elementHandle(),oldBox=await row(p,0).locator('input.tick').elementHandle()
      await p.evaluate(()=>{location.hash='#/away'})
      await waitForEditor(p,'away')
      await oldEditor.evaluate(shortcut)
      await oldBox.evaluate(el=>{
        el.checked=true
        el.dispatchEvent(new Event('change',{bubbles:true}))
      })
      await delay(330)
      assert.deepEqual(await read(),final)
      assert.equal(await p.locator('#scroll [data-doc="away"]').count(),1)
    }finally{await p.context().close()}
  }))
