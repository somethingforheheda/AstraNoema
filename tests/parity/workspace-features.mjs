// Each scenario owns a fresh loopback server with synthetic notes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withWorkspace } from './browser.mjs'

const desktop = { width: 1360, height: 860 }
const narrow = { width: 360, height: 760 }

async function withTeam(scenario, enableMcp = false) {
  await withWorkspace(async (base, browser) => {
    const errors = []
    const fresh = async viewport => {
      const ctx = await browser.newContext({ locale: 'zh-CN', viewport, serviceWorkers: 'block',
        reducedMotion: 'reduce', acceptDownloads: false })
      ctx.setDefaultTimeout(10000)
      ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)))
      await ctx.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
        errors.push('unexpected external request')
        return route.abort('blockedbyclient')
      })
      await ctx.routeWebSocket('**/*', socket => {
        if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) socket.connectToServer()
        else { errors.push('unexpected external socket'); void socket.close() }
      })
      return ctx
    }
    await scenario(fresh, base)
    assert.deepEqual(errors, [])
  }, { enableMcp })
}

const make = (id, title, text, parent = null) => ({
  id, title, parent, props: {}, icon: '', created: Date.now(), updated: Date.now(),
  blocks: [{ id: id + '_text', type: 'text', html: text }],
})
async function api(ctx, origin, action, args = {}) {
  const res = await ctx.request.post(origin + '/api/team', {
    headers: { Origin: origin, 'X-Boundless': '1' }, data: { action, ...args }, maxRedirects: 0,
  })
  assert.equal(res.status(), 200, action)
  return res.json()
}

async function checkPreferences(p, post, base) {
  // Same account, private page tree and workspace-specific settings.
  const s = await post('sync')
  const parent = make('nav_parent', 'Parent', 'Text')
  const child = make('nav_child', 'Child', 'More text', parent.id)
  await post('commit', { request: randomUUID(), since: s.rev, access: s.access,
    versions: {pages:{},dbs:{}}, delta: {pages:{nav_parent:parent,nav_child:child}} })
  const space = await post('space', { name: 'Team', visibility: 'private' })
  await post('move-space', {page: parent.id, space: space.id})
  await p.goto(base + '/#/nav_parent')
  const tree = p.locator('#sidebar .bl-space[data-space="' + space.id + '"]')
  const root = tree.locator('.side-page[data-page="nav_parent"]')
  const sub = tree.locator('.side-page[data-page="nav_child"]')
  await root.waitFor({state:'visible'})
  if (!await sub.isVisible()) await root.locator('button.side-ico').click()
  await sub.waitFor({state:'visible'})
  const indent = (item) => item.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))
  const offset = await indent(root)
  assert.equal(offset,20)
  assert.ok(await indent(sub) > offset, 'a nested page is indented beyond its parent')
  assert.equal(await p.locator('#sidebar .bl-side-settings').count(), 1)
  assert.ok(await p.locator('#sidebar .bl-side-templates').isVisible())
  await p.locator('#sidebar .bl-side-settings').click()
  const d = p.locator('#dialog .bl-settings-modal')
  await d.waitFor({state:'visible'})
  const labels = await d.locator('.bl-settings-nav-btn .truncate').allInnerTexts()
  for (const name of ['偏好','通用','成员','AI 与模型','公共页面']) assert.ok(labels.includes(name),name)
  await d.getByText('偏好',{exact:true}).first().click()
  const toggles = ['高对比度','每周开始于周一','使用 Enter 键开始新的一行']
  const read = name => d.getByRole('switch',{name,exact:true}).getAttribute('aria-checked')
  const after = []
  for (const name of toggles) {
    const active = await read(name)
    assert.match(active, /^(true|false)$/)
    await d.getByRole('switch',{name,exact:true}).click()
    after.push(active === 'true' ? 'false' : 'true')
  }
  await p.reload()
  await p.locator('#sidebar .bl-side-settings').click()
  await d.getByText('偏好',{exact:true}).first().click()
  assert.deepEqual(await Promise.all(toggles.map(read)), after)
  const ws = await post('workspace-create', {name:'Other',icon:'🌱'})
  await p.goto(base + '/w/' + ws.id + '/')
  await p.locator('#sidebar .bl-side-settings').click()
  await d.locator('.bl-settings-nav-btn').filter({hasText:'MCP'}).click()
  await d.getByText('MCP 连接目前绑定在默认工作空间',{exact:true}).waitFor()
  assert.equal(await d.getByRole('button',{name:'复制配置提示词'}).count(),0)
  await d.getByRole('button',{name:'前往默认工作空间配置 MCP'}).click()
  await p.waitForURL(base + '/**')
  await p.waitForFunction(() => location.pathname === '/' && document.querySelector('#scroll .page-title'))
}

async function setupMcp(fresh, base) {
 const ctx=await fresh(desktop)
 const post=(action,args)=>api(ctx,base,action,args)
 await post('setup',{username:'skill_owner',name:'示例',password:randomUUID()})
 const p=await ctx.newPage()
 const actions=[]
 p.on('request',r=>{if (r.method()==='POST') actions.push(r.postDataJSON()?.action)})
 await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>window.lastCopy=v},configurable:true}))
 await checkPreferences(p,post,base)
 await p.locator('#sidebar .bl-side-settings').click()
 const d=p.locator('#dialog .modal').last()
 await p.locator('#dialog .bl-settings-nav-btn').filter({hasText:'MCP'}).click()
 await d.getByText('连接 AI 客户端',{exact:true}).waitFor()
 const setup=d.locator('.mc-setup')
 const copy=setup.getByRole('button',{name:'复制配置提示词',exact:true})
 let initial
 for (const [width,height] of [[1360,860],[360,760]]) {
   await p.setViewportSize({width,height})
   assert.equal(await setup.getByRole('button').count(),1)
   assert.equal(await setup.locator('select,.bl-select,textarea,[role=combobox],[role=menu]').count(),0)
   const text=await d.innerText()
   assert.ok(!text.includes(base) && !/Codex|Claude|Cursor|自动识别/.test(text))
   assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
   await p.evaluate(()=>window.lastCopy=null)
   await copy.click()
   await p.waitForFunction(()=>window.lastCopy)
   const value=await p.evaluate(()=>window.lastCopy)
   assert.ok(value.includes('识别当前应用') && value.includes(base+' ') && value.includes('拼接 /mcp'))
   assert.ok(value.includes('发起一次 OAuth') && value.includes('只读调用 workspace_info'))
   assert.doesNotMatch(value,/Codex|Claude|Cursor|config\.toml|skill_owner|secret_auth_storage/)
   if(initial) assert.equal(value,initial)
   initial=value
 }
 assert.ok(!actions.some(x=>/^(?:api-create|mcp-restrict|mcp-approve|mcp-disconnect)$/.test(x)))
 console.log('PASS single MCP prompt, same neutral setup in both viewports, no extra controls, account data, raw endpoint or writes')
}

async function checkSkills(fresh, base) {
 const ctx=await fresh(desktop)
 const post=(action,args)=>api(ctx,base,action,args)
 await post('setup',{username:'skill_owner',name:'示例',password:randomUUID()})
 const p=await ctx.newPage()
 const actions=[]
 p.on('request',r=>{if (r.method()==='POST') actions.push(r.postDataJSON()?.action)})
 await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>window.lastCopy=v},configurable:true}))
 await p.emulateMedia({reducedMotion:'no-preference'})
 await p.goto(base)
 await p.locator('#scroll .page-title').first().waitFor()
 await p.locator('#sidebar .bl-side-settings').click()

 const ai=async(action,data={})=>{
   const r=await ctx.request.post(base+'/api/ai',{data:{action,...data},headers:{Origin:base,'X-Boundless':'1'}})
   assert.equal(r.status(),200);return r.json()
 }
 const d=p.locator('#dialog .modal').last(), root=d.locator('.bl-skills')
 const button=name=>root.getByRole('button',{name,exact:true})
 const open=async()=>{
    await p.locator('#dialog .bl-settings-nav-btn').filter({hasText:/AI 与模型|AI & models/i}).click()
    await p.locator('#dialog').getByText('技能',{exact:true}).first().click()
    await button('新建技能').waitFor()
 }
 await open()
 const rows=root.locator('.bl-skill-row')
 const ids=async()=>await rows.evaluateAll(els=>els.map(el=>el.dataset.skillId))
 const before=await ids()
 assert.ok(before.length===14 && before[0]==='improve')
 const entries=(await ai('settings')).skills
 assert.deepEqual(before,entries.map(s=>s.id))
 // Count real animations when they start, independent of client speed.
 const move = async () => {
   await root.evaluate(el=>{
     el.moves=0
     for(const row of el.querySelectorAll('.bl-skill-row')){
       row.animate=(...args)=>{
         const animation=Element.prototype.animate.apply(row,args)
         if(animation.playState==='running')el.moves++
         return animation
       }
     }
   })
   const committed=p.waitForResponse(res=>res.url()===base+'/api/ai' && res.request().method()==='POST' &&
      res.request().postDataJSON().action==='prefs')
   await button('下移 提升写作').click()
   assert.equal((await committed).status(),200)
   return root.evaluate(el=>el.moves)
 }
 assert.equal(await move(),2)
 assert.deepEqual((await ids()).slice(0,3),['proof','improve','explain'])
 assert.deepEqual((await ai('settings')).defaults.order,await ids())
 await p.emulateMedia({reducedMotion:'reduce'})
 assert.equal(await move(),0)
 assert.deepEqual((await ai('settings')).defaults.order,await ids())
 const savedOrder=await ids()
 await p.reload()
 await p.locator('#scroll .page-title').first().waitFor()
 await p.locator('#sidebar .bl-side-settings').click()
 await open()
 assert.deepEqual(savedOrder,await ids())
 for (const expected of entries) {
   await button('查看技能 '+expected.name).click()
   const text=await root.locator('.bl-skill-prompt').textContent()
   assert.equal(text,expected.prompt)
   assert.equal(await button('编辑').count(),0)
   if(expected.id==='proof'){
     await button('复制 SKILL.md').click()
     await p.waitForFunction(()=>window.lastCopy?.startsWith('---'))
     const copy=await p.evaluate(()=>window.lastCopy)
     assert.ok(copy.includes(text) && copy.includes('name: proof') && !copy.includes('members'))
     await button('复制为新技能').click()
     assert.equal(await root.getByLabel('Markdown 指令',{exact:true}).inputValue(),expected.prompt)
     await button('取消').click()
   }
   await button('技能').click()
 }
 assert.equal(actions.filter(x=>x==='skill').length,0)
 await button('新建技能').click()
 await button('保存技能').click()
 await root.getByText('请填写技能名称',{exact:true}).waitFor()
 const field=n=>root.getByLabel(n,{exact:true})
 await field('技能名称').fill('每周条目')
 await field('技能标识').fill('weekly-list')
 await field('适用场景').fill('从周报提取行动项')
 const prompt='  ## 步骤  \n\n1. 阅读周报  \n2. 标记风险'
 await field('Markdown 指令').fill(prompt)
 await root.getByText('会议',{exact:true}).click()
 await button('SKILL.md').click()
 assert.ok((await field('SKILL.md 源码').inputValue()).includes('name: weekly-list'))
 await button('填写信息').click()
 assert.equal(await field('Markdown 指令').inputValue(),prompt)
 await button('保存技能').click()
 await button('查看技能 每周条目').waitFor()
 const find=async()=>((await ai('settings')).skills.filter(s=>!s.builtin))
 const persisted=await find()
 assert.equal(persisted.length,1)
 assert.equal(persisted[0].prompt,prompt)
 assert.equal(persisted[0].options.meeting,true)
 assert.deepEqual(persisted[0].members,[])
 await button('查看技能 每周条目').click()
 await button('编辑').click()
 await field('技能名称').fill('每周条目更新')
 await button('保存技能').click()
 await button('查看技能 每周条目更新').waitFor()
 assert.equal((await find())[0].id,persisted[0].id)
 const upload=root.locator('input[type=file]')
 const paste=buffer=>upload.setInputFiles({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from(buffer)})
 const file='---\nname: filing\ndescription: 整理条目\nlicense: MIT\n---\n\n## Steps\n\n  **保留格式**  \n'
 await paste(file)
 await field('技能名称').waitFor()
 assert.equal(await field('技能名称').inputValue(),'filing')
 assert.equal((await find()).length,1)
 await button('取消').click()
 assert.equal((await find()).length,1)
 await paste(file)
 await button('保存技能').click()
 await button('查看技能 filing').click()
 assert.equal((await find()).length,2)
 assert.equal((await find()).find(x=>x.name==='filing').options.license,'MIT')
 await button('删除').click()
 await button('确认删除').click()
 await button('新建技能').waitFor()
 assert.equal((await find()).length,1)
 await p.setViewportSize(narrow)
 await button('新建技能').click()
 await button('SKILL.md').click()
 await field('SKILL.md 源码').fill(file.replace('name: filing','name: new-from-raw'))
 assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await button('保存技能').click()
 await button('查看技能 new-from-raw').waitFor()
 assert.equal((await find()).length,2)
 console.log('PASS skills 14 builtins exact, animated + reduced order, reload, draft/file import, copy, create/edit/delete, preserved Markdown, mobile')
}

async function checkCharts(fresh,base){
 const ctx=await fresh(desktop)
 const post=(action,args)=>api(ctx,base,action,args)
 await post('setup',{username:'diagram_owner',name:'示例',password:randomUUID()})
 const snap=await post('sync')
 const chart=make('diagram','流程与验收','普通段落')
 const encode=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>')
 for(const [key,txt] of Object.entries({flow:'flowchart LR\nA[选择通用访问权限] --> B{已授权?}\n B -->|是| C[只读展示]\n B -->|否| D[请求访问]',seq:'sequenceDiagram\n participant A as 写作者\n participant B as 编辑器\n A->>B: 输入\n B-->>A: 自动保存',bad:'graph TD\n A[',pie:'pie title 示例\n "A" : 42\n "B" : 58'}))chart.blocks.push({id:key,type:'code',language:'Mermaid',html:encode(txt)})
 await post('commit',{request:randomUUID(),since:snap.rev,access:snap.access,versions:{pages:{},dbs:{}},delta:{pages:{diagram:chart}}})
 const p=await ctx.newPage()
 const workerPaths=[],badRequests=[]
 p.on('worker',w=>workerPaths.push(new URL(w.url()).pathname))
 p.on('response',r=>{if(r.status()>=400)badRequests.push([r.status(),new URL(r.url()).pathname,r.request().postDataJSON()?.action])})
 const find=(id)=>p.locator('#scroll [data-bid="'+id+'"]')
 const preview=id=>find(id).locator('.code-preview img')
 const rendered=async id=>{
  await find(id).scrollIntoViewIfNeeded()
  await preview(id).waitFor({timeout:12000})
  assert.ok(await preview(id).evaluate(i=>i.naturalWidth>6&&i.naturalHeight>6&&i.src.startsWith('blob:')))
 }
 await p.goto(base+'/#/diagram',{waitUntil:'domcontentloaded'})
 await p.locator('#scroll .page-title').filter({hasText:'流程与验收'}).waitFor()
 const flow=find('flow')
 await rendered('flow')
 assert.ok(await flow.locator('.rich').isVisible())
 const choose=async v=>flow.locator('.code-views button').filter({hasText:v}).click()
 await choose('预览');assert.ok(!await flow.locator('.rich').isVisible())
 await choose('代码');assert.equal(await preview('flow').count(),0)
 await choose('拆分');await rendered('flow')
 await rendered('seq');await rendered('pie')
 await find('bad').scrollIntoViewIfNeeded()
 await find('bad').locator('.diagram-error').waitFor()
 assert.ok((await find('bad').locator('.diagram-error').textContent()).includes('2'))
 await find('bad').locator('.rich').fill('flowchart LR\nA --> B')
 await rendered('bad')
 await p.setViewportSize(narrow);await flow.scrollIntoViewIfNeeded()
 await preview('flow').click()
 await p.waitForFunction(()=>{const el=document.querySelector('#scroll [data-bid=flow] .code-preview');return el && el.scrollWidth>el.clientWidth+40})
 assert.ok(await preview('flow').evaluate(el=>el.getBoundingClientRect().left>=0))
 await preview('flow').press('Enter')
 assert.equal(await preview('flow').getAttribute('aria-pressed'),'false')
 const state=await post('sharing',{page:'diagram'})
 const pr=await post('public-preview',{page:'diagram',general:true,role:1})
 await post('web-link',{page:'diagram',role:1,access:state.access,scopeHash:pr.scopeHash})
 const guest=await fresh(narrow);const read=await guest.newPage()
 await read.goto(base+'/#/diagram')
 await read.locator('#scroll [data-bid=flow] .code-preview img').waitFor()
 assert.equal(await read.locator('#scroll [data-bid=flow] .rich').evaluate(el=>el.isContentEditable),false)
 const actual=await post('sync')
 assert.ok(actual.doc.pages.diagram.blocks.find(b=>b.id==='bad').html.includes('B'))
 assert.deepEqual(badRequests,[])
 console.log('PASS flowchart sequence pie, split/source/preview, line number, typing, guest preview, saved source')
 assert.ok(workerPaths.length > 0)
}

await withTeam(setupMcp, true)
await withTeam(checkSkills)
await withTeam(checkCharts)
