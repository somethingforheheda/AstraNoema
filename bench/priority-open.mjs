// Cold-cache comparison. Shape only the JSON read responses, not static assets.
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { withWorkspace, newOwner, openPage, waitForEditor } from '../tests/parity/browser.mjs'
const repeats=Number(process.env.BN_ROUNDS||3)
const scale=Number(process.env.BN_PAGES||1200)
assert.ok(Number.isInteger(scale)&&scale>=1000&&scale<=20000)
const target=scale-2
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
  for(let start=0;start<scale;start+=200){
    const pages={}
    for(let j=start;j<Math.min(scale,start+200);j++){
      const id='note'+j
      pages[id]={id,title:'观测日志 '+j,props:{},parent:null,updated:1700000000000+j,created:1700000000000,
        blocks:[{type:'text',id:'entry'+j,html:'风向与气压 '+j},
          {type:'text',id:'excerpt'+j,html:'靠近码头的观测记录，每晚整理一页。'.repeat(52)+'专属航标'+j}]}
    }
    rev=(await call({action:'commit',since:rev,access,request:randomUUID(),delta:{pages},versions:{pages:{},dbs:{}}})).rev
  }
  for(let n=0;n<repeats;n++)for(const mode of n%2?['demand','eager','full']:['full','eager','demand']){
    const staged=mode!=='full'
    const tab=await openPage(browser,base,cookie)
    let firstBytes=0,total=0,calls=0,waiting=0,searches=0,upload=0,notes=0
    const errors=[]
    tab.on('pageerror',e=>errors.push(e.message))
    await tab.route('**/*',async route=>{
      const request=route.request()
      if(new URL(request.url()).origin!==base){errors.push('non-loopback');return route.abort()}
      if(mode==='eager'&&request.url().endsWith('/mode.json')){
        const response=await route.fetch()
        const config=await response.json()
        delete config.bodySearch
        return route.fulfill({response,json:config})
      }
      if(!request.url().endsWith('/api/team')||request.method()!=='POST')return route.continue()
      const input=request.postDataJSON()
      if(!['sync','page-bodies','page-matches'].includes(input.action)||typeof input.since==='number')return route.continue()
      if(!staged)delete input.openPages
      const sendBytes=Buffer.byteLength(JSON.stringify(input))
      upload+=sendBytes
      const response=await route.fetch({postData:JSON.stringify(input)})
      const buf=await response.body()
      if(input.action==='sync'){
        firstBytes=buf.length
        waiting=JSON.parse(buf).deferredBodies?.length??0
      }else if(input.action==='page-matches')searches++
      else {calls++;notes+=Object.keys(JSON.parse(buf).blocks).length}
      total+=buf.length
      await delay(latency+(buf.length+sendBytes)/bytesPerMs)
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
    await tab.locator('.search-box').fill('专属航标'+target)
    const item=tab.locator('[data-hit=note'+target+']')
    await item.waitFor({state:'visible',timeout:90000})
    const found=Math.round(performance.now()-start)
    assert.equal(waiting>0,staged)
    if(mode==='demand')assert.ok(searches>0&&notes<=16)
    const summary={n,mode,scale,staged,latency,bytesPerMs,firstBytes,total,upload,waiting,calls,notes,searches,ready,found,searchMs:found-ready}
    await item.click()
    await tab.locator('#scroll [data-bid=excerpt'+target+'] .rich').waitFor({state:'visible'})
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({...summary,opened:Math.round(performance.now()-start),afterOpen:total}))
    await tab.context().close()
  }
})
