import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'
import { setup, saved } from './collab-fixture.mjs'

const b=(id,type,html,extra={})=>({id,type,html,...extra})
function sample(id,title,blocks,options={}) {
  return {id,title,blocks,parent:null,props:{},created:Date.now(),updated:Date.now(),...options}
}
const section=(id,html,side)=>b(id,'h2',html,{columns:'lanes',side})
const text=(id,html,side)=>b(id,'text',html,{columns:'lanes',side})
const desk=sample('desk','个人项目与技术笔记',[
  b('guide','callout','写作选题、资料摘录、项目开发，都从这里开始。',{emoji:'💡',color:'blue',bg:true}),
  section('writing','✍️ 写作与素材',0),
  text('drafts','<strong>🗃️  我的文章</strong>',0),
  text('intro','选题、文字草稿与发布记录。',0),
  text('library','<strong>📚  收藏的文章与工具</strong>',0),
  text('topics','资料分类、阅读笔记和参考链接。',0),
  text('work','<strong>🗞️  创作日报</strong>',0),
  text('brief','从每日素材中整理值得分享的想法。',0),
  text('samples','<strong>🧪  模型测评素材</strong>',0),
  text('evaluate','测试案例、提示词和效果复盘。',0),
  section('projects','🛠️ 项目与想法',1),
  text('design','<strong>🛠️  编辑器核心交互</strong>',1),
  text('features','滚动定位、段落跳转与页面目录。',1),
  section('reference','🧰 开发参考',1),
  text('samples2','<strong>📎  开发笔记与设计记录</strong>',1),
  section('channels','🔑 账号渠道',1),
  text('links','<strong>🔑  发布渠道清单</strong>',1),
  b('gap','divider',''),
  b('inspiration','h2','🎨 生图灵感与提示词'),
  b('prompts','text','收集画面构想、构图参考和可复用的提示词。'),
  b('idea1','callout','<strong>画面灵感库</strong><br>收集光影、材质与色彩。',{columns:'ideas',side:0,emoji:'🌄',color:'purple',bg:true}),
  b('idea2','callout','<strong>提示词实验</strong><br>记录构图和生成效果。',{columns:'ideas',side:1,emoji:'🔎',color:'yellow',bg:true}),
],{full:true})
const long=sample('long','长文索引',[
  b('a','h1','<b>第一部分</b>'),
  b('empty','h2','<br>'),
  ...Array.from({length:30},(_,i)=>b('t'+i,'text','第一部分正文 '+i)),
  b('d','h2','第二部分'),
  b('toggle','toggle','收起的章节',{closed:true}),
  b('fold','h3','第三部分',{depth:1}),
  b('passage','text','这一段有一枚「青屿信标」',{depth:1}),
  ...Array.from({length:900},(_,i)=>b('p'+i,'text','第二部分正文 '+i)),
  b('e','h1','第一部分'),
  ...Array.from({length:10},(_,i)=>b('z'+i,'text','末尾 '+i)),
])
const tiny=sample('tiny','短篇',[b('only','h1','只有一个标题')])
test('page outline follows scroll, opens collapsed headings locally, and releases stale lists',async()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  async function call(action,args={}) {
    const response=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...args})})
    const out=await response.json()
    assert.equal(response.status,200,JSON.stringify(out).slice(0,300))
    return out
  }
  const start=await call('sync')
  await call('commit',{since:start.rev,access:start.access,versions:{pages:{},dbs:{}},request:randomUUID(),delta:{pages:{desk,long,tiny}}})
  const saved=await call('sync')
  const p=await openPage(browser,base,cookie)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>{
    if(new URL(route.request().url()).origin===base)return route.continue()
    errors.push('unexpected network request')
    return route.abort()
  })
  p.setDefaultTimeout(4500)
  await p.setViewportSize({width:1240,height:795})
  await p.emulateMedia({reducedMotion:'reduce'})
  await p.addInitScript(()=>localStorage.setItem('boundless-appearance', JSON.stringify({theme:'light'})))
  await p.goto(base+'/#/desk')
  await waitForEditor(p,'desk')
  const rail=p.locator('.outline-rail'), panel=p.locator('.outline-list')
  const rows=p.locator('.outline-row')
  const current=p.locator('.outline-row[aria-current="location"]')
  const show=async()=>{
    const box=await rail.boundingBox()
    assert.ok(box)
    await p.mouse.move(box.x+box.width/2,box.y+12)
    await panel.waitFor({state:'visible'})
  }
  const visit=async id=>{
    await p.locator('#sidebar .side-page[data-page="'+id+'"] .page-open').first().click()
    await waitForEditor(p,id)
  }
  const shot=async name=>{
    if(process.env.BN_OUTLINE_SHOTS)await p.screenshot({path:process.env.BN_OUTLINE_SHOTS+'/'+name+'.png'})
  }
  await rail.waitFor({state:'visible'})
  assert.equal(await rail.locator('i').count(),5)
  assert.equal(await panel.isVisible(),false)
  await p.mouse.move(1,1)
  await p.evaluate(()=>document.fonts.ready)
  await p.locator('#scroll').evaluate(e=>{e.scrollTop=174})
  await shot('outline')
  await show()
  assert.deepEqual(await rows.evaluateAll(xs=>xs.map(x=>x.dataset.heading)),['writing','projects','reference','channels','inspiration'])
  await rows.nth(2).hover()
  await shot('outline-open')
  const rename = async (id,html)=>{
    const current=await call('sync')
    const note=current.doc.pages[id]
    note.blocks.find(b=>b.id==='projects').html=html
    await call('commit',{since:current.rev,access:current.access,request:randomUUID(),
      versions:{pages:{[id]:current.versions.pages[id]},dbs:{}},delta:{pages:{[id]:note}}})
  }
  await rename('desk','同事改名')
  await p.locator('.outline-row[data-heading=projects]').filter({hasText:'同事改名'}).waitFor()
  await rename('desk','')
  await p.waitForFunction(()=>document.querySelectorAll('.outline-rail i').length===4)
  await rename('desk','重新填入')
  await p.locator('.outline-row[data-heading=projects]').filter({hasText:'重新填入'}).waitFor()
  assert.equal(await panel.isVisible(),true)
  await rows.nth(1).click()
  await p.mouse.move(240,100)
  await show()
  assert.equal(await current.getAttribute('data-heading'),'projects')
  await p.mouse.move(240,100)
  await panel.waitFor({state:'hidden'})
  await rail.focus()
  await p.keyboard.press('Enter')
  await p.keyboard.press('End')
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.heading),'inspiration')
  await p.keyboard.press('Escape')
  assert.ok(await rail.evaluate(e=>e===document.activeElement))
  await visit('long')
  assert.equal(await rail.locator('i').count(),4)
  await show()
  assert.equal(await current.textContent(),'第一部分')
  assert.deepEqual(await rows.allTextContents(),['第一部分','第二部分','第三部分','第一部分'])
  await p.locator('[data-heading=fold]').click()
  await p.locator('#scroll [data-bid=fold]').waitFor({state:'visible'})
  assert.ok(await p.locator('#scroll [data-bid=fold]').evaluate(n=>Math.abs(n.getBoundingClientRect().top-document.getElementById('scroll').getBoundingClientRect().top)<120))
  await p.mouse.move(250,160)
  await p.locator('#scroll').evaluate(n=>n.scrollTop=n.scrollHeight)
  await p.waitForFunction(()=>document.querySelector('.outline-rail i:last-child')?.classList.contains('current'))
  await show()
  assert.equal(await current.getAttribute('data-heading'),'e')
  await p.mouse.move(300,210)
  await visit('tiny')
  assert.equal(await rail.count(),0)
  await visit('long')
  assert.equal(await p.locator('#scroll [data-bid=fold]').count(),0)
  const latest=await call('sync')
  assert.equal(latest.rev,saved.rev+3)
  assert.equal(latest.doc.pages.long.blocks.find(b=>b.id==='toggle').closed,true)
  await p.keyboard.press('Control+k')
  await p.locator('.search-box').fill('青屿信标')
  await p.locator('.search-item[data-hit=long]').click()
  await p.locator('#scroll [data-bid=passage].flash').waitFor({state:'visible'})
  assert.equal(new URL(p.url()).hash,'#/long?block=passage')
  assert.equal((await call('sync')).rev,latest.rev)
  await p.reload()
  await waitForEditor(p,'long')
  await p.locator('#scroll [data-bid=passage]').waitFor({state:'visible'})
  await p.keyboard.press('Control+k')
  await p.locator('.search-box').fill('长文索引')
  await p.locator('.search-item[data-hit=long]').click()
  assert.equal(new URL(p.url()).hash,'#/long')
  const heading=p.locator('[data-bid=d] .rich').first()
  await heading.fill('新的小标题')
  await show()
  assert.equal(await rows.nth(1).innerText(),'新的小标题')
  await p.emulateMedia({reducedMotion:'no-preference'})
  await p.evaluate(()=>{
    const target=document.querySelector('#scroll [data-bid=e]')
    const observer=new MutationObserver(()=>{
      if(!target.classList.contains('flash'))return
      observer.disconnect()
      window.firstHighlightTop=target.getBoundingClientRect().top
    })
    observer.observe(target,{attributeFilter:['class']})
  })
  await rows.last().click()
  await p.waitForFunction(()=>Number.isFinite(window.firstHighlightTop))
  assert.ok(await p.evaluate(()=>window.firstHighlightTop<=innerHeight+2&&window.firstHighlightTop>=-2))
  await p.waitForFunction(()=>document.querySelector('#scroll [data-bid=e]').getBoundingClientRect().top<innerHeight-15)
  await p.emulateMedia({reducedMotion:'reduce'})
  await p.mouse.move(20,5)
  await panel.waitFor({state:'hidden'})
  await p.setViewportSize({width:390,height:844})
  await rail.click()
  await panel.waitFor({state:'visible'})
  await shot('outline-narrow')
  await rows.last().click()
  await panel.waitFor({state:'hidden'})
  await p.emulateMedia({media:'print'})
  assert.equal(await rail.isVisible(),false)
  assert.deepEqual(errors,[])
  await p.context().close()
}))

test('inline and floating outlines track folded changes without displacing a long-page reader',async()=>withWorkspace(async(base,browser)=>{
  const {admin,grant,seed,open}=await setup(base,browser)
  const id='reader'
  const blocks=[
    b('contents','toc',''),b('start','h1','开篇'),b('folded','toggle','附录',{closed:true}),
    b('inner','h2','旧标题',{depth:1}),b('hidden','text','旧段落',{depth:1}),
    ...Array.from({length:990},(_,i)=>b('p'+i,'text','段落 '+i)),b('other','toc','')
  ]
  await seed(admin,[sample(id,'千段阅读',blocks)])
  await grant(id,4)
  const p=await open(id)
  try {
    const peer=async edit=>{
      const current=(await admin('sync')).doc.pages[id]
      edit(current.blocks)
      await seed(admin,[current])
    }
    const rail=p.locator('.outline-rail')
    const rows=p.locator('[data-bid=contents] .toc-row')
    const anchor=p.locator('[data-bid=p601]')
    const savedTitle=saved(p)
    await p.locator('[data-bid=start] .rich').fill('第一部分')
    await savedTitle
    assert.deepEqual(await rows.allTextContents(),['第一部分','旧标题'])
    await anchor.evaluate(el=>{window.readerBlock=el})
    await peer(list=>{
      list.find(x=>x.id==='inner').html='<strong>新标题</strong>'
      list.find(x=>x.id==='hidden').html='新段落'
    })
    await p.locator('[data-bid=other] .toc-row').filter({hasText:'新标题'}).waitFor()
    assert.deepEqual(await rows.allTextContents(),['第一部分','新标题'])
    assert.equal(await p.evaluate(()=>window.readerBlock.isConnected),true)
    assert.equal(await p.locator('[data-bid=inner]').count(),0)
    await rail.click()
    assert.deepEqual(await p.locator('.outline-row').allTextContents(),['第一部分','新标题'])
    await p.keyboard.press('Escape')
    await peer(list=>{list.find(x=>x.id==='inner').html=''})
    await p.waitForFunction(()=>!document.querySelector('.outline-rail'))
    assert.deepEqual(await rows.allTextContents(),['第一部分'])
    await anchor.evaluate(el=>el.scrollIntoView({block:'center'}))
    const top=()=>anchor.evaluate(el=>el.getBoundingClientRect().top)
    const initial=await top()
    await peer(list=>list.splice(5,0,...Array.from({length:5},(_,i)=>b('new'+i,'text','前置段落'))))
    await p.locator('[data-bid=new4]').waitFor()
    assert.ok(Math.abs(await top()-initial)<2)
    await peer(list=>list.splice(5,5))
    await p.locator('[data-bid=new4]').waitFor({state:'detached'})
    assert.ok(Math.abs(await top()-initial)<2)
    await peer(list=>{list.find(x=>x.id==='inner').html='恢复章节'})
    await rows.filter({hasText:'恢复章节'}).click()
    assert.equal(await p.locator('[data-bid=hidden] .rich').textContent(),'新段落')
    assert.equal((await admin('sync')).doc.pages[id].blocks[2].closed,true)
  } finally { await p.context().close() }
}))

test('typing in one of 205 headings updates the existing outline rows and preserves the caret',async()=>withWorkspace(async(base,browser)=>{
  const {admin,seed,open}=await setup(base,browser)
  const id='indexTyping'
  const list=Array.from({length:2048},(_,i)=>b('r'+i,i%10===1?'h2':'text','第 '+i+' 段'))
  list[0]=b('before','toc','')
  list[2047]=b('after','toc','')
  await seed(admin,[sample(id,'长文目录',list)])
  const p=await open(id,true)
  try{
    const field=p.locator('#scroll [data-bid=r1021] .rich')
    const rows=p.locator('#scroll .toc-row')
    const links=p.locator('#scroll [data-toc-bid=r1021]')
    const rail=p.locator('.outline-rail')
    await rail.click()
    assert.equal(await rows.count(),410)
    await p.keyboard.press('Escape')
    await field.evaluate(el=>{
      el.scrollIntoView({block:'center'})
      el.focus({preventScroll:true})
      getSelection().collapse(el.firstChild,el.textContent.length)
      window.kept=[el,...document.querySelectorAll('.toc-row,.outline-row,.outline-rail i')]
    })
    const changed=saved(p)
    const ending='春夏秋冬晨昏晴雨'
    for(const letter of ending)await p.keyboard.insertText(letter)
    await changed
    const label='第 1021 段'+ending
    assert.deepEqual(await links.allTextContents(),[label,label])
    const panel=p.locator('.outline-row[data-heading=r1021]')
    assert.equal(await panel.count(),1)
    assert.equal(await panel.textContent(),label)
    assert.equal(await panel.getAttribute('title'),label)
    assert.ok(await field.evaluate(el=>el===document.activeElement&&getSelection().anchorNode===el.firstChild&&
      getSelection().anchorOffset===el.textContent.length&&window.kept.every(node=>node.isConnected)))
    await Promise.all([saved(p),field.fill('')])
    assert.equal(await rows.count(),408)
    await Promise.all([saved(p),field.fill('回到湖岸')])
    assert.deepEqual(await links.allTextContents(),['回到湖岸','回到湖岸'])
    await rail.click()
    await panel.click()
    assert.ok(await field.evaluate(el=>el.getBoundingClientRect().top>=0&&el.getBoundingClientRect().top<innerHeight))
    assert.equal((await admin('sync')).doc.pages[id].blocks[1021].html,'回到湖岸')
  }finally{await p.context().close()}
}))
