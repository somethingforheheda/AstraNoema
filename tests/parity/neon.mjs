import {newOwner,openPage,withWorkspace,waitForEditor,waitForReadback} from './browser.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'

const page=(id,blocks,extra={})=>({id,parent:null,title:id,blocks,props:{},created:Date.now(),updated:Date.now(),...extra})
const block=(id,html='',extra={})=>({id,type:'text',html,...extra})
const col=(id,type,extra={})=>({id,type,name:id,width:150,options:[],...extra})
const view=(id,layout)=>({id,name:id,layout,sorts:[],filters:[],hidden:[],calc:{},widths:{},wrap:{}})
const source=(id,db,views)=>block(id,'',{type:'database',db,views})
const mod=process.platform==='darwin'?'Meta':'Control'
function check(name,fixture,run,mobile=false){
  test(name,()=>withWorkspace(async(base,browser)=>{
    const {cookie,authenticated}=await newOwner(base)
    async function api(action,data={}){
      const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...data})})
      const body=await r.json()
      assert.equal(r.status,200,action+' '+body.error)
      return body
    }
    async function update(fn){
      const {rev,versions,access,doc}=await api('sync')
      return api('commit',{since:rev,access,versions,delta:fn(doc),request:randomUUID()})
    }
    const {route,delta,usesSkills}=fixture()
    await update(()=>delta)
    let p
    if(mobile){
      const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
      const [name,...chars]=cookie.split('=')
      await context.addCookies([{name,value:chars.join('='),url:base}])
      p=await context.newPage()
    }else p=await openPage(browser,base,cookie)
    p.setDefaultTimeout(12000)
    const errors=[]
    p.on('pageerror',e=>errors.push(e.message))
    await p.emulateMedia({reducedMotion:'reduce'})
    try{
      // Skill items are populated asynchronously, after the document is editable.
      const skills = usesSkills && p.waitForResponse(res =>
        res.url() === base + '/api/ai' && res.request().postDataJSON()?.action === 'settings')
      await p.goto(base+'/#/'+route)
      await waitForEditor(p,route.split('?')[0])
      if(skills) assert.ok((await (await skills).json()).skills.length)
      await run(p,update,async()=>(await api('sync')).doc,api)
      assert.deepEqual(errors,[])
    }finally{await p.context().close()}
  }))
}
function form(){
  const pages={inputs:page('inputs',[source('f','db',[view('intake','form'),view('table','table')])]),
    projects:page('projects',[source('t','dest',[view('pro','table')])])}
  for(const [n,id] of ['Alpha','Beta'].entries())pages[id]=page(id,[block('p'+n)],{parent:'projects',db:'dest',num:n+1})
  const dbs={
    db:{id:'db',title:'Issues',page:'inputs',order:[],seq:0,templates:[],columns:[col('title','title'),col('note','text'),col('val','number'),col('date','date'),col('ready','check'),col('status','select',{options:[{name:'A',color:'blue'}]}),col('target','relation',{target:'dest',single:true})]},
    dest:{id:'dest',title:'Projects',page:'projects',order:['Alpha','Beta'],seq:2,templates:[],columns:[col('title','title')]}}
  return {route:'inputs?block=f&view=intake',delta:{pages,dbs}}
}
check('BUG-003: single relation in a form replaces the earlier choice',form,async p=>{
  const a=p.getByRole('checkbox',{name:'Alpha'}),b=p.getByRole('checkbox',{name:'Beta'})
  await a.check();await b.check()
  assert.equal(await a.isChecked(),false)
  const field=p.locator('form input[required]')
  await field.fill('sample')
  await p.locator('form button[type=submit]').click()
  await p.locator('.form-feedback.success').waitFor()
})
check('BUG-004: native invalid fields block submission without discarding the draft',form,async p=>{
  const field=p.locator('form input[required]'),n=p.locator('form input[type=number]')
  await field.fill('sample')
  await n.pressSequentially('--5')
  assert.equal(await n.evaluate(x=>x.validity.badInput),true)
  await p.locator('form button[type=submit]').click()
  assert.equal(await field.inputValue(),'sample')
  assert.equal(await p.locator('form .form-error:visible').count(),1)
})
check('BUG-010: option updates retain other draft fields',form,async(p,update)=>{
  const field=p.locator('form input[required]')
  await field.fill('sample')
  await p.locator('form textarea').fill('notes')
  await update(doc=>{
    const db=doc.dbs.db
    db.columns.find(c=>c.id==='status').options.push({name:'B',color:'green'})
    return {dbs:{db}}
  })
  await p.waitForTimeout(450)
  await p.locator('form .picker').click()
  await p.getByRole('option',{name:'B',exact:true}).waitFor()
  assert.equal(await field.inputValue(),'sample')
  assert.equal(await p.locator('form textarea').inputValue(),'notes')
})
check('BUG-011: opening a view link and switching survives a refresh',form,async p=>{
  await p.getByRole('tab',{name:'table',exact:true}).click()
  await p.reload()
  await p.getByRole('tab',{name:'table',exact:true,selected:true}).waitFor()
})
const prose=()=>({route:'sample',delta:{pages:{sample:page('sample',[block('intro'),block('grid','',{type:'table',cells:[['one<br>two<br>three','<br>end'],['last<br><br>','d']],widths:[210,210]}),block('end')])}}})
check('BUG-012: typing past Markdown delimiters exits the format',prose,async p=>{
  const line=p.locator('[data-bid="intro"] .rich')
  await line.pressSequentially('**bold** plain')
  assert.equal(await line.locator('strong').innerText(),'bold')
  assert.equal(await line.innerText(),'bold plain')
})
check('BUG-013: arrows navigate hard breaks before leaving a cell',prose,async p=>{
  const a=p.locator('[data-bid="grid"] [data-coord="0-0"]')
  await a.evaluate(el=>{el.focus(); getSelection().collapse(el.firstChild,0)})
  await a.press('ArrowDown')
  assert.equal(await a.evaluate(el=>document.activeElement===el),true)
})

const save=(p,action='commit')=>p.waitForResponse(r=>r.url().endsWith('/api/team')&&r.request().postDataJSON()?.action===action,{timeout:12000})
async function menu(p,id){
  const b=p.locator('#scroll [data-bid="'+id+'"]')
  await b.hover({position:{x:8,y:12}})
  await b.locator(':scope > .block-handle > .grip').click()
}
const columns=()=>{
  const lane={columns:'outer',side:0,columnWidths:[2,1],columnPath:[{id:'inner',side:0,widths:[1,1]}]}
  return {route:'cols',delta:{pages:{cols:page('cols',[
    block('parent','Parent',lane),block('kid','Nested',{depth:1,...lane}),
    block('next','Sibling',{...lane,columnPath:[{id:'inner',side:1,widths:[1,1]}]}),
    block('last','Other',{columns:'outer',side:1,columnWidths:[2,1]})])}}}
}
check('BUG-005: a new subpage sheds the old column path while its link keeps it',columns,async(p,_update,read)=>{
  await menu(p,'parent')
  await p.locator('#pop .submenu-trigger',{hasText:'转换为'}).click()
  await Promise.all([save(p),p.locator('#pop .item',{hasText:'子页面'}).click()])
  const doc=await read(),link=doc.pages.cols.blocks[0],first=doc.pages[link.page].blocks[0]
  assert.equal(link.columnPath[0].id,'inner')
  assert.equal(first.html,'Nested')
  for(const key of ['columns','side','columnPath','columnWidths'])assert.equal(first[key],undefined)
})
check('BUG-006: a peer edit invalidates the remove-columns action',columns,async(p,update,read)=>{
  await menu(p,'parent')
  await p.locator('#pop .block-menu input').fill('取消分栏')
  const action=p.locator('#pop .item',{hasText:'取消分栏'})
  await action.waitFor()
  await update(doc=>{
    const cols=doc.pages.cols
    cols.blocks[0].html='Changed by peer'
    return {pages:{cols}}
  })
  await p.locator('#scroll [data-bid="parent"] .rich',{hasText:'Changed by peer'}).waitFor()
  if(await action.isVisible())await action.click()
  await p.waitForTimeout(400)
  assert.equal((await read()).pages.cols.blocks[0].columnPath[0].id,'inner')
})

const merged=()=>({route:'gridpage',delta:{pages:{gridpage:page('gridpage',[
  block('starter','Starter',{columns:'lanes',side:0}),
  block('simple','',{columns:'lanes',side:0,depth:1,type:'table',cells:[['A','','C'],['','','D'],['E','F','G']],
    merges:[{top:0,left:0,bottom:1,right:1}],widths:[80,100,120]}),
  block('end','end',{columns:'lanes',side:1})])}}})
check('BUG-058/060: merged headers retain all handles and conversion preserves indentation and lane',merged,async(p,_update,read)=>{
  const grid=p.locator('#scroll [data-bid="simple"]')
  for(const axis of ['row','col']){
    const grips=grid.locator('.simple-grip.'+axis)
    await grips.first().waitFor({state:'attached'})
    assert.equal(await grips.count(),3)
    await grips.nth(1).evaluate(el=>el.click())
    await p.locator('#pop .axis-menu').waitFor()
    await p.keyboard.press('Escape')
  }
  await grid.locator('.simple-tools').evaluate(el=>el.click())
  await Promise.all([save(p),p.locator('#pop .item',{hasText:'转换为数据库'}).click()])
  const saved=(await read()).pages.gridpage.blocks[1]
  assert.deepEqual([saved.type,saved.depth,saved.columns,saved.side],['database',1,'lanes',0])
})
const reporting=()=>{
  const {delta}=form(), {pages,dbs}=delta, db=dbs.db
  const today=new Date(),d=today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0')+'-'+String(today.getDate()).padStart(2,'0')
  const list=view('list','list')
  const timing={...view('timeline','timeline'),date:'date',colors:[{col:'status',op:'eq',value:'A',color:'red'}]}
  const chart={...view('chart','chart'),chart:'donut',chartValue:'val',chartAgg:'avg',group:'status'}
  pages.inputs.blocks[0].views=[list,timing,chart]
  db.columns.find(c=>c.id==='status').options.push({name:'B',color:'green'})
  for(const [i,n] of [10,20,60].entries()){
    const id='entry'+i
    pages[id]=page(id,[block('row'+i)],{parent:'inputs',db:'db',num:i+1,props:{val:n,date:d,status:i===2?'B':'A'}})
    db.order.push(id)
  }
  db.seq=3
  return {route:'inputs?block=f&view=list',delta}
}
check('BUG-035/036: IME defers list filtering and updates retain the active search field',reporting,async(p,update)=>{
  await p.locator('.database .search-action').first().click()
  const field=p.locator('.db-search input')
  await field.focus()
  await field.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
    el.value='entry1'
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}))
  })
  await p.waitForTimeout(140)
  assert.ok(await p.locator('.database [data-row="entry2"]').count())
  await field.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})))
  await p.locator('.database [data-row="entry2"]').waitFor({state:'hidden'})
  await field.evaluate(el=>el.setSelectionRange(1,4))
  await update(doc=>({pages:{entry1:{...doc.pages.entry1,title:'entry1 peer'}}}))
  await p.locator('.database [data-row="entry1"]',{hasText:'peer'}).waitFor()
  assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),[true,'entry1',1,4])
})
check('BUG-045/050/051: contiguous timeline, colored rows and weighted overall donut average',reporting,async p=>{
  await p.getByRole('tab',{name:'timeline',exact:true}).click()
  for(const [unit,step] of [['日',1],['周',7]]){
    await p.locator('.timeline-scales').getByText(unit,{exact:true}).click()
    await p.locator('.calendar-controls').getByText('今天',{exact:true}).click()
    await p.locator('.time-row.color-red .time-entry').first().waitFor()
    const index=()=>p.locator('.time-day').evaluateAll(items=>items.findIndex(node=>node.classList.contains('current-day')))
    const before=await index()
    assert.ok(before>=step)
    await p.locator('.calendar-controls [aria-label="下一周期"]').click()
    assert.equal(await index(),before-step)
  }
  await p.getByRole('tab',{name:'chart',exact:true}).click()
  assert.equal(await p.locator('.donut-num').innerText(),'30')
  assert.match(await p.locator('.donut-core').innerText(),/平均值/)
})
const selectAll=el=>{
  el.focus()
  const r=document.createRange()
  r.selectNodeContents(el)
  const s=getSelection()
  s.removeAllRanges()
  s.addRange(r)
}
check('BUG-038: a simple cell does not offer an unsupported quoted comment',prose,async p=>{
  await p.locator('[data-coord="0-0"]').evaluate(selectAll)
  await p.locator('.format-bar').first().waitFor()
  assert.equal(await p.locator('.format-bar [aria-label*="评论"]').count(),0)
})
const mention=()=>({route:'reader',delta:{pages:{
  reader:page('reader',[block('line','📚 参看 <a href="#/dest" class="mention" data-ref="dest">Old</a> 说明')]),
  dest:page('dest',[block('text')],{title:'Old'})}}})
check('BUG-039: renaming a mention keeps highlights and new comments valid across the changed name',mention,async(p,update,_read,api)=>{
  const quote='📚 参看 Old 说明'
  await api('comment',{page:'reader',block:'line',quote,offset:0,body:'before'})
  await update(doc=>({pages:{dest:{...doc.pages.dest,title:'New long name'}}}))
  await p.reload()
  const rich=p.locator('#scroll [data-bid="line"] .rich')
  await rich.getByText('New long name').waitFor()
  await p.waitForFunction(()=>[...(CSS.highlights.get('bl-discussion')||[])].some(r=>r.toString().includes('New long name')),null,{timeout:6000})
  await rich.evaluate(selectAll)
  await p.locator('.format-bar [aria-label="评论"]').click()
  const pane=p.locator('[data-pane="comments"]')
  await pane.locator('textarea:visible').last().fill('after')
  const [res]=await Promise.all([save(p,'comment'),pane.getByRole('button',{name:'发送',exact:true}).click()])
  assert.equal(res.status(),200)
  assert.equal(res.request().postDataJSON().quote,quote)
})

const widgets=()=>({route:'widgets',delta:{pages:{widgets:page('widgets',[
  block('clock','',{type:'widget',kind:'clock',tone:'auto',height:400}),
  block('head','Headline',{type:'toggle',closed:true}),
  block('body','content',{depth:1})])}}})
check('BUG-040: invalid widget height retains the open form and prior value',widgets,async(p,_update,read)=>{
  await p.locator('#scroll .widget-edit').evaluate(el=>el.click())
  const h=p.locator('#dialog input[type=number]')
  await h.fill('')
  await h.pressSequentially('--5')
  await p.locator('#dialog .modal .primary').last().click()
  await p.locator('#toast').getByText(/高度需要/).first().waitFor()
  assert.equal(await h.isVisible(),true)
  assert.equal((await read()).pages.widgets.blocks[0].height,400)
})
check('BUG-016: turning a closed toggle into text clears its hidden state',widgets,async(p,_update,read)=>{
  await menu(p,'head')
  await p.locator('#pop .submenu-trigger',{hasText:'转换为'}).click()
  await Promise.all([save(p),p.locator('#pop .item',{hasText:/^文本$/}).first().click()])
  const b=(await read()).pages.widgets.blocks.find(b=>b.id==='head')
  assert.equal(b.type,'text')
  assert.ok(!b.closed)
})
check('BUG-021/024: touch table tools and drawer dismissal work on a phone',prose,async p=>{
  await p.locator('[data-coord="0-0"]').tap()
  for(const sel of ['.simple-tools','td:first-child .simple-cell-menu','.simple-add-col','.simple-add-row']){
    const tool=p.locator(sel).first()
    await p.waitForFunction(s=>{
      const el=document.querySelector(s)
      return el&&getComputedStyle(el).pointerEvents!=='none'&&+getComputedStyle(el).opacity>0
    },sel,{timeout:3000})
    assert.ok(await tool.isVisible(),sel)
  }
  await p.locator('#bar .side-open-toggle').tap()
  await p.locator('#sidebar .bl-side-settings').tap()
  await p.locator('#dialog .bl-settings-modal').waitFor()
  assert.ok(await p.locator('#workspace.closed').count())
},true)
const gallery=()=>{
  const sample=reporting()
  sample.delta.pages.inputs.blocks[0].views=[view('gallery','gallery')]
  sample.route='inputs'
  return sample
}
check('BUG-023: gallery card menu remains reachable on touch screens',gallery,async p=>{
  const actions=p.locator('#scroll .record-card .card-actions').first()
  await actions.waitFor()
  assert.ok(await actions.evaluate(el=>+getComputedStyle(el).opacity>0&&getComputedStyle(el).pointerEvents!=='none'))
},true)
async function download(p,format){
  await p.locator('#bar [aria-label="更多操作"]').click()
  await p.locator('#pop .item',{hasText:'导出页面'}).click()
  await p.locator('#dialog .export-form button.picker').click()
  await p.locator('[role="option"]',{hasText:format}).first().click()
  const [file]=await Promise.all([p.waitForEvent('download'),p.locator('#dialog .modal button.btn.primary').click()])
  return readFile(await file.path(),'utf8')
}
check('BUG-025: CSV exports only the searched records',reporting,async p=>{
  await p.locator('.database .search-action').first().click()
  await p.locator('.db-search input').fill('entry1')
  await p.locator('.database [data-row="entry2"]').waitFor({state:'hidden'})
  const csv=await download(p,'CSV ·')
  assert.match(csv,/entry1/)
  assert.doesNotMatch(csv,/entry[02]/)
})
const colors=()=>({route:'paint',delta:{pages:{paint:page('paint',[
  block('a','<span data-mark="blue" class="color-blue fg-mark">Blue</span>',{color:'yellow',bg:true}),
  block('b','Outer',{type:'toggle'}),block('c','Inner',{type:'toggle',depth:1,closed:true}),
  block('d','Text inside',{depth:2}),block('e','Next')])}}})
check('BUG-027: HTML contains real inline and block colors with nested disclosure boundaries',colors,async p=>{
  const html=await download(p,'HTML')
  assert.match(html,/\.color-blue\.fg-mark\{color:/)
  assert.match(html,/\.color-yellow\.bg-mark\{background:/)
  const state=await p.evaluate(html=>{
    const doc=new DOMParser().parseFromString(html,'text/html')
    const inner=doc.querySelector('details details')
    return [doc.querySelector('.color-yellow .color-blue')?.textContent,inner?.open,inner?.textContent.includes('Text inside'),doc.querySelector('details')?.textContent.includes('Next')]
  },html)
  assert.deepEqual(state,['Blue',false,true,false])
})
check('BUG-034: links inside a simple table count as backlinks',()=>{
  const data=prose()
  data.delta.pages.sample.blocks[1].cells[0][0]='<a href="#/target" data-ref="target" class="mention">Target</a>'
  data.delta.pages.target=page('target',[block('content','Target')])
  data.route='target'
  return data
},async p=>{await p.locator('#scroll').getByText('1 个反向链接').first().waitFor()})

check('BUG-063: collapsing the outer toggle retires temporary nested TOC reveals',()=>({
  route:'outline',delta:{pages:{outline:page('outline',[
    block('contents','',{type:'toc'}),block('outer','outer',{type:'toggle',closed:true}),
    block('inner','inner',{type:'toggle',depth:1,closed:true}),block('section','Section',{type:'h2',depth:2})])}}
}),async p=>{
  const marker=id=>p.locator('[data-bid="'+id+'"] .toggle-marker')
  await p.locator('.toc-row',{hasText:'Section'}).first().click()
  await p.locator('.block[data-bid="section"]').waitFor()
  await marker('outer').click()
  await marker('inner').waitFor({state:'hidden'})
  await marker('outer').click()
  await marker('inner').waitFor()
  assert.equal(await marker('inner').getAttribute('aria-expanded'),'false')
})
check('BUG-015: a slow composition in a database description is one undo step',()=>{
  const data=reporting()
  data.delta.pages.inputs.database=true
  data.delta.dbs.db.description='before'
  return data
},async p=>{
  const desc=p.locator('.db-description')
  await desc.focus()
  await desc.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
    el.textContent='before wen'
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}))
  })
  await p.waitForTimeout(1350)
  const saved=save(p)
  await desc.evaluate(el=>{
    el.textContent='before 文'
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
    el.dispatchEvent(new InputEvent('input',{bubbles:true}))
  })
  await saved
  await p.keyboard.press(mod+'+z')
  await p.waitForFunction(()=>document.querySelector('.db-description')?.innerText==='before',null,{timeout:3500})
})
check('BUG-022: touch holds reach block commands on a database, code, bookmark and table of contents',()=>{
  const data=reporting()
  data.delta.pages.inputs.blocks.push(block('snippet','example',{type:'code'}),block('site','Bookmark',{type:'bookmark',url:'https://example.test'}),
    block('outline','',{type:'toc'}),block('heading','Title',{type:'h2'}))
  return data
},async p=>{
  for(const selector of ['.database .db-title','.code-block .rich','.bookmark','.toc-row']){
    const node=p.locator('#scroll '+selector).first()
    await node.scrollIntoViewIfNeeded()
    await node.evaluate(async el=>{
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      const box=el.getBoundingClientRect(),t=new Touch({identifier:1,target:el,clientX:box.x+8,clientY:box.y+8})
      el.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[t],changedTouches:[t]}))
      await new Promise(r=>setTimeout(r,530))
      el.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[],changedTouches:[t]}))
    })
    assert.match(await p.locator('#pop').innerText(),/删除区块/,selector)
    await p.keyboard.press('Escape')
    await p.locator('#pop .block-menu').waitFor({state:'hidden'})
  }
},true)

check('BUG-071: a table cell offers page mentions and keeps them after saving',()=>{
  const data=prose()
  data.delta.pages.ref=page('ref',[block('reftext')],{title:'Cell destination'})
  return data
},async(p,_update,read)=>{
  const line=p.locator('[data-coord="1-1"]')
  await line.click()
  await line.press('End')
  await line.pressSequentially('@Cell')
  await p.locator('#pop .item',{hasText:'Cell destination'}).first().click()
  await line.locator('a[data-ref="ref"]').waitFor()
  await waitForReadback(read,doc=>doc.pages.sample.blocks[1].cells[1][1].includes('data-ref="ref"'),'Mention did not persist')
})

check('BUG-056: removing a skill command repaints inline math and its click handler',()=>{
  const data=prose()
  data.delta.pages.sample.blocks[0].html='Before <span data-bl-equation="1" contenteditable="false">x^2</span> after '
  return {...data,usesSkills:true}
},async p=>{
  const line=p.locator('#scroll [data-bid="intro"] .rich')
  await line.evaluate(el=>{
    el.focus()
    getSelection().collapse(el.lastChild,el.lastChild.length)
  })
  await p.keyboard.type('/skill')
  await p.locator('#pop .item').first().click()
  await p.waitForFunction(()=>{
    const el=document.querySelector('[data-bid="intro"] .rich')
    return !el.textContent.includes('/skill')&&el.querySelector('[data-bl-equation]')?.shadowRoot?.querySelector('math')
  },null,{timeout:5000})
  await p.keyboard.press('Escape')
  await line.locator('[data-bl-equation]').evaluate(el=>el.click())
  await p.locator('#dialog').getByText('行内公式',{exact:true}).first().waitFor()
})
check('BUG-070: a deleted pinned view can be removed from sidebar customization',reporting,async(p,_update,_read,api)=>{
  const key='view:inputs:f:deleted_view'
  const layout={id:'home',name:'Home',shortcuts:[],sections:['private',key],options:{}}
  await api('sidebar-save',{version:0,tabs:[layout]})
  await p.reload()
  await p.locator('#sidebar .bl-customize').click()
  const line=p.locator('#sidebar [data-sort-key="'+key+'"]')
  await line.locator('[aria-label^="移除"]').click()
  const [res]=await Promise.all([save(p,'sidebar-save'),p.locator('#sidebar').getByRole('button',{name:'完成',exact:true}).click()])
  assert.equal(res.status(),200)
  assert.deepEqual((await res.json()).tabs[0].sections,['private'])
})

check('BUG-077/078: linked views of trashed sources are unavailable in sidebar and CSV export',()=>{
  const fixture=reporting()
  fixture.delta.pages.linked=page('linked',[{...source('linkeddb','db',[view('linkedview','table')]),linked:true}])
  fixture.route='linked'
  return fixture
},async(p,update,_read,api)=>{
  await api('sidebar-save',{version:0,tabs:[{id:'home',name:'Home',sections:['view:linked:linkeddb:linkedview'],shortcuts:[]}]})
  await p.reload()
  await p.locator('#sidebar').getByText(/Issues · linkedview/).first().waitFor()
  const link=p.url()
  await p.goto('about:blank')
  await update(doc=>({pages:{linked:{...doc.pages.linked,trash:Date.now()}}}))
  await update(doc=>({pages:{inputs:{...doc.pages.inputs,trash:Date.now()}}}))
  await update(doc=>{
    const linked=doc.pages.linked
    delete linked.trash
    return {pages:{linked}}
  })
  await p.goto(link)
  await waitForEditor(p,'linked')
  await p.locator('#scroll').getByText(/数据源已移至回收站/).first().waitFor()
  assert.equal(await p.locator('#sidebar').getByText(/Issues · linkedview/).count(),0)
  await p.locator('#bar [aria-label="更多操作"]').click()
  await p.locator('#pop .item',{hasText:'导出页面'}).click()
  await p.locator('#dialog .export-form button.picker').click()
  await p.locator('[role="option"]',{hasText:'HTML'}).first().waitFor()
  assert.equal(await p.locator('[role="option"]',{hasText:'CSV · Issues'}).count(),0)
})

function maintenance(){
  const data=reporting()
  data.delta.pages.inputs.blocks[0].views.unshift(view('grid','table'))
  data.route='inputs?block=f&view=grid'
  return data
}

check('BUG-093: making a relation reciprocal skips deleted sources and destinations',maintenance,async(p,update,read)=>{
  await update(({pages})=>{
    pages.entry0.props.target=['Alpha']
    pages.entry1.props.target=['Beta']
    pages.entry2.props.target=['Beta']
    return {pages:{entry0:pages.entry0,entry1:pages.entry1,entry2:pages.entry2}}
  })
  await update(({pages})=>({pages:{Alpha:{...pages.Alpha,trash:Date.now()},entry1:{...pages.entry1,trash:Date.now()}}}))
  await p.reload()
  await p.locator('.head-cell[data-col=target] .head-name').click()
  await p.locator('#pop .item',{hasText:'编辑属性'}).first().click()
  const [res]=await Promise.all([save(p),p.locator('#pop .item',{hasText:'创建双向关联'}).first().click()])
  assert.equal(res.status(),200)
  const doc=await read()
  const key=doc.dbs.db.columns.find(c=>c.id==='target').mirror
  assert.ok(key)
  assert.deepEqual(doc.pages.Beta.props[key],['entry2'])
  assert.equal(doc.pages.Alpha.props[key],undefined)
})
check('BUG-094: an unmatched name in trash does not block conversion to people',maintenance,async(p,update,read,api)=>{
  const uid=(await api('me')).user.id
  await update(({pages})=>{
    pages.entry0.props.note=uid
    pages.entry1.props.note='unmatchable former user'
    return {pages:{entry0:pages.entry0,entry1:pages.entry1}}
  })
  await update(({pages})=>({pages:{entry1:{...pages.entry1,trash:Date.now()}}}))
  await p.reload()
  await p.locator('.head-cell[data-col=note] .head-name').click()
  await p.locator('#pop .item',{hasText:'更改类型'}).first().click()
  await p.locator('#pop .item',{hasText:'人员'}).first().click()
  const [res]=await Promise.all([save(p),p.locator('#dialog .modal button',{hasText:/^更改$/}).click()])
  assert.equal(res.status(),200)
  const doc=await read()
  assert.equal(doc.dbs.db.columns.find(c=>c.id==='note').type,'person')
  assert.deepEqual(doc.pages.entry0.props.note,[uid])
})

check('form choices and rollup settings exclude trashed records and their containers',()=>{
  const data=form()
  const {dbs,pages}=data.delta
  dbs.dest.subitems=true
  pages.Nested=page('Nested',[block('nestedtext')],{parent:'Alpha',db:'dest',num:3})
  dbs.dest.order.push('Nested')
  dbs.dest.seq=3
  pages.retired=page('retired',[source('otherblock','retireddb',[view('oldtable','table')])])
  pages.oldrow=page('oldrow',[block('oldtext')],{parent:'retired',db:'retireddb',num:1})
  dbs.retireddb={id:'retireddb',title:'Retired',page:'retired',order:['oldrow'],seq:1,templates:[],
    columns:[col('title','title'),col('budget','number')]}
  dbs.db.columns.splice(1,0,col('prior','relation',{target:'retireddb'}),
    col('summary','rollup',{rel:'prior',prop:'budget',aggregation:'count'}))
  // Model a saved layout whose old target host is already in the trash.
  pages.retired.trash=Date.now()
  pages.Alpha.trash=Date.now()
  return data
},async(p,_update,read)=>{
  await p.getByRole('checkbox',{name:'Beta'}).check()
  for(const name of ['Nested','Alpha','oldrow'])assert.equal(await p.locator('form').getByRole('checkbox',{name,exact:true}).count(),0,name)
  await p.locator('form input[required]').fill('Valid')
  await Promise.all([save(p),p.locator('form button[type=submit]').click()])
  const doc=await read()
  assert.deepEqual(doc.pages[doc.dbs.db.order[0]].props.target,['Beta'])
  await p.getByRole('tab',{name:'table',exact:true}).click()
  await p.locator('.head-cell[data-col=summary] .head-name').click()
  await p.locator('#pop .item',{hasText:'编辑属性'}).first().click()
  await p.locator('#pop').getByText(/原关联不可用/).waitFor()
  assert.equal(await p.locator('#pop').getByText('budget').count(),0)
  await p.locator('#pop .picker').first().click()
  await p.getByRole('option',{name:'target',exact:true}).waitFor()
  assert.equal(await p.getByRole('option',{name:'prior',exact:true}).count(),0)
})

test('AI-disabled workspaces hide chat routes, search, and a stored chat tab',()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  const res=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({
    action:'sidebar-save',version:0,tabs:[{id:'chat',name:'对话',shortcuts:['chat'],sections:['chats']}]
  })})
  assert.equal(res.status,200)
  const p=await openPage(browser,base,cookie)
  const requests=[],errors=[]
  p.on('request',r=>{if(r.url().endsWith('/api/ai'))requests.push(r.url())})
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(base+'/#/ai/')
  await p.locator('#sidebar .bl-customize').waitFor()
  assert.equal(await p.locator('[data-pane="chat"],.bl-chat-page,.bl-nav-tab[aria-label="对话"]').count(),0)
  assert.ok(!p.url().includes('#/ai/'))
  await p.keyboard.press(mod+'+k')
  await p.locator('.search-box').waitFor()
  assert.equal(await p.locator('.search-ai').count(),0)
  await p.keyboard.press('Escape')
  await p.locator('#sidebar .bl-customize').click()
  await p.locator('#sidebar [aria-label="添加选项卡"]').click()
  await p.locator('#pop').getByText('新建选项卡',{exact:true}).waitFor()
  assert.equal(await p.locator('#pop').getByText('对话',{exact:true}).count(),0)
  assert.deepEqual(requests,[])
  assert.deepEqual(errors,[])
},{enableAI:false}))

test('column rule exception picker hides disabled users and includes shared guests',()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  async function call(headers,action,data={}){
    const r=await fetch(base+'/api/team',{method:'POST',headers,body:JSON.stringify({action,...data})})
    const body=await r.json()
    assert.equal(r.status,200,action+' '+body.error)
    return body
  }
  async function joinAs(invite,username,name){
    const r=await fetch(base+'/api/team',{method:'POST',headers:{'content-type':'application/json',origin:base,'x-boundless':'1'},
      body:JSON.stringify({action:'join',invite,username,name,password:'sample-only-local'})})
    assert.equal(r.status,200)
    const setCookie=r.headers.get('set-cookie').split(';')[0]
    return {cookie:setCookie,authenticated:{'content-type':'application/json',origin:base,'x-boundless':'1',cookie:setCookie}}
  }
  const peerInv=await call(authenticated,'invite',{kind:'member',role:4})
  const peer=await joinAs(peerInv.code,'member110','Member110')
  const disabledInv=await call(authenticated,'invite',{kind:'member',role:4})
  const disabled=await joinAs(disabledInv.code,'disabled110','Disabled110')
  const disabledId=(await call(disabled.authenticated,'me')).user.id
  await call(authenticated,'disable',{user:disabledId,disabled:true})

  const ownerSync=await call(authenticated,'sync')
  await call(authenticated,'commit',{since:ownerSync.rev,access:ownerSync.access,versions:ownerSync.versions,request:randomUUID(),delta:{
    pages:{adminhost:page('adminhost',[source('admindb','admindb',[view('v1','table')])])},
    dbs:{admindb:{id:'admindb',title:'AdminDB',page:'adminhost',order:[],seq:0,templates:[],columns:[col('title','title'),col('secret','text')]}},
  }})
  const peerSync=await call(peer.authenticated,'sync')
  await call(peer.authenticated,'commit',{since:peerSync.rev,access:peerSync.access,versions:peerSync.versions,request:randomUUID(),delta:{
    pages:{peerhost:page('peerhost',[source('peerdb','peerdb',[view('v2','table')])])},
    dbs:{peerdb:{id:'peerdb',title:'PeerDB',page:'peerhost',order:[],seq:0,templates:[],columns:[col('title','title'),col('note','text')]}},
  }})
  const guestInv=await call(peer.authenticated,'invite',{kind:'guest',page:'peerhost',role:4})
  const guest=await joinAs(guestInv.code,'guest110','Guest110')
  const guestId=(await call(guest.authenticated,'me')).user.id

  // 1) Admin opens column rules: disabled account must not appear in the exception picker.
  const adminPage=await openPage(browser,base,cookie)
  const errors=[]
  adminPage.on('pageerror',e=>errors.push(e.message))
  try{
    await adminPage.goto(base+'/#/adminhost')
    await waitForEditor(adminPage,'adminhost')
    await adminPage.locator('#bar .bl-share').click()
    await adminPage.locator('#dialog .bl-share-advanced').click()
    await adminPage.getByRole('button',{name:/记录与属性权限/}).click()
    await adminPage.locator('#dialog .modal button',{hasText:'添加例外…'}).click()
    await adminPage.getByRole('option',{name:/Member110/}).waitFor()
    assert.equal(await adminPage.getByRole('option',{name:/Disabled110/}).count(),0)
  }finally{await adminPage.context().close()}

  // 2) Non-admin DB owner opens column rules: active shared guest appears, displays real name, and saves.
  const memberPage=await openPage(browser,base,peer.cookie)
  memberPage.on('pageerror',e=>errors.push(e.message))
  try{
    await memberPage.goto(base+'/#/peerhost')
    await waitForEditor(memberPage,'peerhost')
    await memberPage.locator('#bar .bl-share').click()
    await memberPage.locator('#dialog .bl-share-advanced').click()
    await memberPage.getByRole('button',{name:/记录与属性权限/}).click()
    await memberPage.locator('#dialog .modal button',{hasText:'添加例外…'}).click()
    await memberPage.getByRole('option',{name:/Guest110/}).click()
    await memberPage.locator('#dialog .modal .bl-grow',{hasText:/^Guest110$/}).waitFor()
    await memberPage.getByRole('button',{name:'保存权限',exact:true}).click()
    await memberPage.locator('.toast').getByText('已更新数据库权限').waitFor()
    assert.equal((await call(peer.authenticated,'sync')).rules.peerdb.columns.note.grants[guestId],4)
  }finally{await memberPage.context().close()}
  assert.deepEqual(errors,[])
},{enableAI:false}))
