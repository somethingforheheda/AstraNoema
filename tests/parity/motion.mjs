// Run after build:engine and build:team. No server, credentials, internet or system clipboard.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root, entryPoints: ['tests/parity/motion-fixture.mjs'], bundle: true,
  write: false, target: 'es2022', loader: { '.css':'empty' }, external:['/math.js'],
})
const local = 'http://127.0.0.1'
const assets = new Map([['/app.js',outputFiles[0].text]])
for (const file of ['index.html','base.css','editor.css','database.css','motion.css','boundless.svg','favicon.ico']) {
  assets.set('/'+file,await readFile(root+'public/'+file))
}
assets.set('/team.css',await readFile(root+'team/static/team.css'))
assets.set('/',assets.get('/index.html').toString().replace('</head>','<link rel="stylesheet" href="/team.css"></head>'))
const browser = await launchIsolated(['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'])
try {
  const ctx = await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1440,height:920},reducedMotion:'no-preference'})
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',async route=>{
    const u = new URL(route.request().url())
    if (u.origin===local) {
      // Settings prefetches read-only panels. No other operations are expected.
      if(u.pathname==='/api/team' && ['members','mcp-connections','public-links','activity'].includes(route.request().postDataJSON()?.action))return route.fulfill({json:{}})
      if(u.pathname==='/api/ai' && route.request().postDataJSON()?.action==='settings')return route.fulfill({json:{}})
      if(u.pathname==='/mode.json')return route.fulfill({json:{app:'boundless-notes',mode:'browser'}})
      const body=assets.get(u.pathname)
      if(body) return route.fulfill({body,contentType:u.pathname==='/'?'text/html; charset=utf-8':u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.js')?'text/javascript':u.pathname.endsWith('.svg')?'image/svg+xml':'image/x-icon'})
    }
    errors.push('Unexpected request '+u.pathname)
    return route.abort()
  })
  page.setDefaultTimeout(5500)
  await page.goto(local+'/',{waitUntil:'domcontentloaded'})
  await page.waitForSelector('#scroll .page-title')
  await page.evaluate(()=>window.qa.seed())
  await page.waitForSelector('#scroll .db-row')
  const hoverEffects = async (selector,child)=>{
    const target=page.locator(selector).first()
    await target.hover()
    const effect=await target.locator(child).first().evaluate(el=>getComputedStyle(el).animationName)
    assert.notEqual(effect,'none',child+' must animate when hovered')
  }
  await hoverEffects('.side-page.tree','.side-actions')
  assert.equal(await page.locator('.side-list[data-over-item]').count(),1)
  await hoverEffects('.db-row .type-title','.open-row')
  assert.equal(await page.locator('.side-list[data-over-item]').count(),0)
  assert.equal(await page.locator('#scroll .database[data-over-row]').count(),1)
  assert.equal(await page.locator('#scroll .doc[data-over-content]').count(),1)
  // Checked rows keep their checkbox, while pointer or keyboard ownership
  // moves the insert and drag controls together to the active row.
  const rows=page.locator('#scroll .db-row')
  const current=rows.first().locator('.row-tools')
  const next=rows.nth(1).locator('.row-tools')
  const state=tools=>tools.evaluate(bar=>{
    window.qa.end(bar)
    return [bar,...bar.querySelectorAll('button')].map(el=>Number(getComputedStyle(el).opacity))
  })
  assert.deepEqual(await state(current),[1,1,1])
  assert.deepEqual(await state(next),[0,0,0])
  await current.locator('input').check()
  await rows.nth(1).locator('.type-title').hover()
  assert.deepEqual(await state(current),[1,0,0])
  assert.equal(await current.locator('input').isChecked(),true)
  assert.deepEqual(await state(next),[1,1,1])
  await current.locator('.row-grip').press('Shift')
  assert.deepEqual(await state(current),[1,1,1])
  assert.deepEqual((await state(next)).slice(1),[0,0])
  await current.locator('input').uncheck()
  assert.deepEqual(await state(current),[1,1,1])
  const emoji=page.locator('#scroll .page-emoji')
  await emoji.hover()
  assert.equal(await page.locator('.database[data-over-row]').count(),0)
  assert.ok(await emoji.evaluate(el=>{window.qa.end(el);return +getComputedStyle(el).scale>1}))
  await page.mouse.move(1,1)
  for (const group of ['peeks','charts','surfaces','editor','groups','panes','revisions','sidebarAndSettings']) {
    await page.evaluate(name=>window.qa[name](),group)
    console.log('PASS motion',group)
  }
  const slashColor = await page.evaluate(()=>window.qa.controls())
  const control=sel=>page.locator('#stage '+sel)
  const point=async sel=>{
    await control(sel).hover()
    return control(sel).evaluate(el=>{
      const {end,css,matrix,q}=window.qa
      end(el)
      const icon=q('.ic,.bl-mini-ai',el)||el, m=matrix(icon), s=css(el)
      return {tilt:m.b,x:m.m41,y:m.m42,scale:+s.scale,shadow:s.boxShadow,color:css(icon).color,shift:s.translate}
    })
  }
  for(const selector of ['.btn.primary','.danger-fill']) {
    assert.notEqual((await point(selector)).shadow,'none')
    await page.mouse.down()
    assert.ok(await control(selector).evaluate(el=>{window.qa.end(el);return +getComputedStyle(el).scale<1}))
    await page.mouse.up()
  }
  assert.ok((await point('.bl-ai-new')).tilt>0)
  const floating=await point('.bl-floating-ai')
  assert.ok(floating.tilt<0 && floating.scale>1 && floating.shift.includes('-') && floating.shadow!=='none')
  assert.ok((await point('.bl-submit')).y<0)
  assert.ok((await point('.modal-head button')).tilt>.9)
  assert.ok((await point('.bl-ai-edit')).tilt>0)
  assert.ok((await point('.submenu-trigger')).x>0)
  assert.notEqual((await point('.slash-item')).color,slashColor)
  assert.ok((await point('.record-card')).shift.includes('-'))
  await hoverEffects('#stage .record-card','.card-actions')
  await point('.new-split button')
  await page.mouse.down()
  assert.ok(await control('.new-split').evaluate(el=>{window.qa.end(el);return +getComputedStyle(el).scale<1}))
  await page.mouse.up()
  const drop=control('.dropdown')
  await drop.press('Enter')
  assert.ok(await drop.evaluate(el=>{window.qa.end(el);return window.qa.matrix(el.querySelector('svg')).a<-.9}))
  const sw=control('[role=switch]')
  await sw.hover()
  const knob=()=>sw.evaluate(el=>{window.qa.end(el);return el.querySelector('.knob').offsetWidth})
  const normal=await knob()
  await page.mouse.down()
  assert.ok(await knob()>normal)
  await page.mouse.up()
  const still=()=>page.evaluate(()=>{
    const {motion,q}=window.qa, button=q('#stage .dropdown')
    motion.pulse(button)
    return !motion.moving() && !button.getAnimations().length && getComputedStyle(button).transitionDuration==='0s'
  })
  assert.equal(await still(),true)
  await sw.press('Space')
  assert.equal(await page.evaluate(()=>window.qa.motion.moving()),true)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.waitForFunction(()=>document.documentElement.hasAttribute('data-still'))
  assert.equal(await still(),true)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.waitForFunction(()=>window.qa.motion.moving())
  assert.equal(await page.evaluate(()=>{document.documentElement.setAttribute('data-still','');return window.qa.motion.moving()}),false)
  assert.deepEqual(errors,[])
  console.log('PASS motion mouse, keyboard, switch, theme and reduced-motion recovery')
} finally {await browser.close()}
