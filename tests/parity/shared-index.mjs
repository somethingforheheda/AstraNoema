import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

test('only confirmed text is shared across tabs, including after the first editor closes', async()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  const call=async body=>{
    const result=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify(body)})
    assert.equal(result.status,200)
    return result.json()
  }
  let {rev,access}=await call({action:'sync'})
  for(let n=0;n<400;n+=200){
    const pages={}
    for(let j=n;j<n+200;j++) {
      const id='q'+j
      pages[id]={id,title:'阅读札记 '+j,props:{},parent:null,blocks:[{id:'b'+j,type:'text',html:'小站台前的水杉树 '+j}],created:1700000000000,updated:1700000000000+j}
    }
    rev=(await call({action:'commit',request:randomUUID(),since:rev,access,delta:{pages},versions:{pages:{},dbs:{}}})).rev
  }
  const a=await openPage(browser,base,cookie)
  const ctx=a.context(), errors=[]
  await ctx.route('**/*',route=>{
    if(new URL(route.request().url()).origin===base)return route.continue()
    errors.push('unexpected request')
    return route.abort()
  })
  async function start(page,dedicated=false) {
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(7000)
    await page.addInitScript(dedicated=>{
      window.stats={shared:0,seed:0,reuse:0,rows:0,private:0,queries:0}
      const track=m=>{
        if(m.rows)stats.rows+=m.rows.length
        if(m.query)stats.queries++
        if(m.state==='detach')stats.private++
      }
      if(dedicated)window.SharedWorker=undefined
      else {
        window.SharedWorker=class extends SharedWorker {
          constructor(...args) {
            super(...args)
            stats.shared++
            const post=this.port.postMessage.bind(this.port)
            this.port.postMessage=(data,...rest)=>{track(data);post(data,...rest)}
            this.port.addEventListener('message',e=>{
              if(e.data.state==='build')stats.seed++
              if(e.data.state==='reuse')stats.reuse++
            })
          }
        }
      }
      window.Worker=class extends Worker {
        postMessage(m,...e){track(m);return super.postMessage(m,...e)}
      }
    },dedicated)
    await page.goto(base+'/#/q133')
    await waitForEditor(page,'q133')
    return page
  }
  const lookup=async (page,term,expected)=>{
    await page.keyboard.press('Control+k')
    await page.locator('.search-box').fill(term)
    await page.locator('.search-results[aria-busy=false]').waitFor({state:'attached'})
    assert.equal(await page.locator('[data-hit=q133]').count(),expected)
    await page.keyboard.press('Escape')
  }
  const stats=p=>p.evaluate(()=>window.stats)
  await start(a)
  await lookup(a,'水杉树 133',1)
  const initial=await stats(a)
  assert.equal(initial.rows,401,JSON.stringify(initial))
  assert.equal(initial.seed,1,JSON.stringify(initial))
  const tabs=[a]
  for(const n of [3,8]){
    const added=await Promise.all(Array.from({length:n-tabs.length},async()=>start(await ctx.newPage())))
    await Promise.all(added.map(t=>lookup(t,'水杉树 133',1)))
    tabs.push(...added)
    const data=await Promise.all(tabs.map(stats))
    console.log(n,'tabs index rows',data.map(x=>x.rows))
    assert.equal(data.reduce((total,x)=>total+x.rows,0),401)
    assert.equal(data.reduce((total,x)=>total+x.reuse,0),n-1)
  }
  const b=tabs[1],c=tabs[2]
  await a.close()
  let resume
  const paused=new Promise(r=>{resume=r})
  await b.route('**/api/team',async route=>{
    if(route.request().postDataJSON()?.action==='commit')await paused
    await route.continue().catch(()=>{})
  })
  try {
    await b.locator('[data-bid=b133] .rich').fill('未保存的独立草稿')
    await lookup(b,'独立草稿',1)
    await lookup(c,'独立草稿',0)
    await lookup(c,'水杉树 133',1)
    assert.equal((await stats(b)).private,1)
    assert.equal((await stats(c)).rows,0)
    const fallback=await start(await ctx.newPage(),true)
    await lookup(fallback,'水杉树 133',1)
    assert.equal((await stats(fallback)).shared,0)
    assert.equal((await stats(fallback)).rows,401)
    await fallback.close()
  } finally {resume()}
  await c.waitForFunction(()=>document.querySelector('[data-bid=b133] .rich')?.textContent==='未保存的独立草稿')
  await lookup(c,'独立草稿',1)
  assert.deepEqual(errors,[])
  await ctx.close()
}))
