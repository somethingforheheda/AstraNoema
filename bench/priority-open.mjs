// Cold-cache comparison. Shape only the JSON read responses, not static assets.
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { withWorkspace, newOwner, openPage, waitForEditor } from '../tests/parity/browser.mjs'
const repeats=Number(process.env.BN_ROUNDS||3)
const latency=Number(process.env.BN_LATENCY||80),bytesPerMs=Number(process.env.BN_KBPS||2500)
assert.ok(process.env.BOUNDLESS_TEAM_BIN)
await withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  const call=async body=>{
    const res=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify(body)})
    assert.ok(res.ok)
    return res.json()
  }
  let {rev,access}=await call({action:'sync'})
  for(let start=0;start<1200;start+=200){
    const pages={}
    for(let j=start;j<start+200;j++){
      const id='note'+j
      pages[id]={id,title:'观测日志 '+j,props:{},parent:null,updated:1700000000000+j,created:1700000000000,
        blocks:[{type:'text',id:'entry'+j,html:'风向与气压 '+j},
          {type:'text',id:'excerpt'+j,html:'靠近码头的观测记录，每晚整理一页。'.repeat(52)+'专属航标'+j}]}
    }
    rev=(await call({action:'commit',since:rev,access,request:randomUUID(),delta:{pages},versions:{pages:{},dbs:{}}})).rev
  }
  for(let n=0;n<repeats;n++)for(const staged of n%2?[true,false]:[false,true]){
    const tab=await openPage(browser,base,cookie)
    let firstBytes=0,total=0,calls=0,waiting=0
    const errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    await tab.route('**/*',async route=>{
      const request=route.request()
      if(new URL(request.url()).origin!==base){errors.push('non-loopback');return route.abort()}
      if(!request.url().endsWith('/api/team')||request.method()!=='POST')return route.continue()
      const input=request.postDataJSON()
      if(!['sync','page-bodies'].includes(input.action)||typeof input.since==='number')return route.continue()
      if(!staged)delete input.openPages
      const response=await route.fetch({postData:JSON.stringify(input)})
      const buf=await response.body()
      if(input.action==='sync'){
        firstBytes=buf.length
        waiting=JSON.parse(buf).deferredBodies?.length??0
      }else calls++
      total+=buf.length
      await delay(latency+buf.length/bytesPerMs)
      await route.fulfill({response,body:buf})
    })
    const start=performance.now()
    await tab.goto(base+'/#/note870')
    await waitForEditor(tab,'note870')
    const field=tab.locator('#scroll [data-bid="entry870"] [contenteditable=true]')
    await field.waitFor({state:'visible'})
    assert.ok(await field.isEditable())
    const ready=Math.round(performance.now()-start)
    await tab.keyboard.press('Control+k')
    await tab.locator('.search-box').fill('专属航标1198')
    await tab.locator('[data-hit=note1198]').waitFor({state:'visible'})
    const found=Math.round(performance.now()-start)
    assert.equal(waiting>0,staged)
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({n,staged,latency,bytesPerMs,firstBytes,total,waiting,calls,ready,found}))
    await tab.context().close()
  }
})
