// Offline editor with an in-memory team. Delay only delivery of real search worker replies.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'
import { waitForEditor } from './browser.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const entry = `
  import { S, syncOwner, attachTeam } from './public/state.js'
  import { workspace, newPage, block, createDB, col, row } from './public/model.js'
  import { WorkspaceSearch } from './client/search.ts'
  const doc = workspace()
  doc.home = 'home'
  const add = (id, name, body = 'sample') => doc.pages[id] = newPage(name, null, {id, blocks:[block('text',body)]})
  add('home','Welcome')
  add('hidden','Withdraw')
  add('target','Target')
  add('target-long','Separate page')
  const host=add('table','Records'), link=col('relation','Related')
  const table=createDB(doc,host,'Links',[col('title'),link])
  host.blocks=[table]
  row(doc,doc.dbs[table.db],'Current source',{[link.id]:'target'},{id:'source'})
  row(doc,doc.dbs[table.db],'Prefix only',{[link.id]:'target-long'})
  add('body','Private','uniqueNeedle')
  add('allowed','Allowed','normalNeedle')
  for (let i=0; i<350; i++) add('p'+i,'Page '+i)
  const roles = Object.fromEntries(Object.keys(doc.pages).map(id=>[id,1]))
  const replies=[], picked=[], opened=[]
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', e=>{
        e.stopImmediatePropagation()
        replies.push(()=>this.onmessage(e))
      })
    }
  }
  attachTeam({
    info:{roles, user:{id:'me'}, workspace:{id:'a'}, dbRoles:{}, areas:{}, canCreate:false},
    public:false, access:1, role:p=>roles[p.id]??0, canEdit:()=>false,
    initialize(){syncOwner.install(doc); syncOwner.setBase(structuredClone(doc))},
    ready(){opened.length=0;this.searchIndex.start()},
    searchIndex:new WorkspaceSearch(), visit:p=>opened.push(p?.id),
    ai:{inChatPage:()=>false, leaveChatPage(){}, decoration(){}},
    bar:()=>[], sidebar(){}, profileButton:()=>document.createElement('button'), paint(){}, commentCount:()=>0,
  })
  window.qa = {S,doc,roles,replies,picked,opened}
  import('./public/app.js')
`
const opts = { absWorkingDir:root, bundle:true, write:false, target:'es2022' }
const [app, worker] = await Promise.all([
  build({...opts, stdin:{contents:entry, resolveDir:root}, define:{__BL_SEARCH_MODULE__:'"/search-worker.js"'}}),
  build({...opts, entryPoints:['client/search-worker.ts']}),
])
const assets = new Map([['/app.js',app.outputFiles[0].text],['/search-worker.js',worker.outputFiles[0].text]])
for (const name of ['index.html','base.css','database.css','editor.css','motion.css','favicon.ico','boundless.svg'])
  assets.set(name==='index.html'?'/':'/'+name,await readFile(root+'public/'+name))
const origin = 'http://127.0.0.1'
const browser = await launchIsolated()
try {
  const context = await browser.newContext({offline:true,serviceWorkers:'block',reducedMotion:'reduce'})
  const errors = []
  await context.route('**/*', route=>{
    const url = new URL(route.request().url()), path=url.pathname
    const body = url.origin===origin && assets.get(path)
    if (body) return route.fulfill({body,contentType:path==='/'?'text/html; charset=utf-8':path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'image/svg+xml'})
    errors.push('Unexpected request '+path)
    return route.abort()
  })
  const page = await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.goto(origin)
  await waitForEditor(page,'home')
  const box = page.locator('.search-box')
  const dismissed = () => box.waitFor({state:'detached'})
  const hit = id => page.locator('.search-item[data-hit="'+id+'"]')
  const ask = term => page.evaluate(q=>qa.S.search(q),term)
  const reply = async () => {
    await page.waitForFunction(()=>qa.replies.length>0)
    await page.evaluate(()=>qa.replies.shift()())
  }
  const revoke = id => page.evaluate(id=>{qa.roles[id]=0;qa.S.team.access++},id)
  const opened = () => page.evaluate(()=>qa.opened)

  await ask('Withdraw')
  await reply()
  await revoke('hidden')
  await hit('hidden').click()
  await reply()
  assert.equal(await hit('hidden').count(),0)
  await page.keyboard.press('Escape')
  await dismissed()

  // A queued Enter must follow the same search, page and access revision.
  await ask('uniqueNeedle')
  await box.press('Enter')
  await revoke('body')
  await reply()
  await reply() // the access revision triggers a fresh search
  assert.equal(await hit('body').count(),0)
  assert.deepEqual(await opened(),[])
  await page.keyboard.press('Escape')
  await dismissed()

  await ask('normalNeedle')
  await box.press('Enter')
  await page.evaluate(()=>qa.S.navigate(qa.doc.pages.target))
  await reply()
  await dismissed()
  assert.deepEqual(await opened(),['target'])
  await ask('normalNeedle')
  await box.press('Enter')
  await reply()
  await dismissed()
  assert.deepEqual(await opened(),['target','allowed'])

  const pickTarget = () => page.evaluate(()=>qa.S.search('Target',{pick:p=>qa.picked.push(p.title)}))
  await pickTarget()
  await page.evaluate(()=>qa.S.render()) // unchanged view keeps its picker
  await reply()
  await page.evaluate(()=>{qa.doc.pages.target={...qa.doc.pages.target,title:'Target updated'}})
  await hit('target').click()
  await dismissed()
  assert.deepEqual(await page.evaluate(()=>qa.picked),['Target updated'])

  await ask('normalNeedle')
  await box.press('Enter')
  await page.waitForFunction(()=>qa.replies.length>0)
  await page.evaluate(()=>{qa.S.team.info.workspace.id='b'})
  await reply()
  await dismissed()
  assert.deepEqual(await opened(),['target','allowed'])
  await pickTarget()
  await page.evaluate(()=>{qa.S.team.info.user.id='other'})
  await hit('target').click()
  await dismissed()
  assert.deepEqual(await page.evaluate(()=>qa.picked),['Target updated'])

  // No worker. Keep one readable source so an empty menu cannot pass.
  await page.evaluate(()=>{
    const {S,doc}=qa
    S.team.searchIndex.stop()
    doc.pages.hidden.blocks[0].page='target'
    S.navigate(doc.pages.target)
  })
  const back = page.locator('#scroll .doc-options button').filter({hasText:/反向链接|backlinks/})
  const checkSources = async () => {
    await back.click()
    const names = await page.locator('#pop').innerText()
    assert.match(names,/Current source/)
    assert.doesNotMatch(names,/Withdraw|Prefix only/)
    await page.keyboard.press('Escape')
  }
  assert.match(await back.innerText(),/^1\s/)
  await checkSources()
  await page.evaluate(()=>{qa.roles.hidden=1;qa.S.team.access++;qa.S.render()})
  assert.match(await back.innerText(),/^2\s/)
  await revoke('hidden')
  await page.evaluate(()=>{delete qa.doc.pages.hidden})
  await checkSources()
  await back.click()
  await revoke('source')
  await page.locator('#pop .item').filter({hasText:'Current source'}).click()
  assert.deepEqual(await opened(),['target','allowed','target'])
  assert.deepEqual(errors,[])
  console.log('Search passed for page changes, delayed Enter, revocation, identity changes and live backlinks')
} finally {
  await browser.close()
}
