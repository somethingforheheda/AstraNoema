import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, withWorkspace, waitForEditor } from './browser.mjs'
import { note, text, soon, saved } from './collab-fixture.mjs'

const native = {skip: !process.env.BOUNDLESS_TEAM_BIN,timeout:55000}
async function prepare(base,browser) {
  const {cookie,authenticated}=await newOwner(base)
  const api=async(action,body={})=>{
    const r=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...body})})
    assert.equal(r.status,200,action)
    return r.json()
  }
  const snap=await api('sync')
  const a=note('a',[text('left','昨夜航行'),text('right','右岸')])
  const b=note('b',[text('other','另一页')])
  await api('commit',{since:snap.rev,access:snap.access,request:randomUUID(),delta:{pages:{a,b}},versions:snap.versions})
  const first=await openPage(browser,base,cookie)
  const context=first.context(),errors=[]
  context.setDefaultTimeout(9000)
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin!==base){errors.push('external request');return route.abort()}
    return route.continue()
  })
  async function visit(page, id='a', mode='normal') {
    page.on('pageerror',err=>errors.push(err.message))
    await page.addInitScript(mode=>{
      const stats=window.liveStats={opened:0,direct:0,size:0,reads:0,shared:0,frames:0,signals:0,observed:[],bad:0}
      window.WebSocket=class extends WebSocket {
        constructor(...args){super(...args);stats.direct++}
      }
      if(mode==='missing')window.SharedWorker=undefined
      else window.SharedWorker=class extends SharedWorker {
        constructor(...args){
          const pooled=args[1]?.name?.startsWith('["bl-live-v1"')
          if(pooled && mode==='blocked')throw Error('Browser rejected a shared worker')
          super(...args)
          if(!pooled)return
          const post=this.port.postMessage.bind(this.port)
          this.port.postMessage=(message,...rest)=>{
            if(message.state==='read'){
              stats.reads++
              if(!['sync','page-bodies'].includes(JSON.parse(message.text).action))stats.bad++
            }
            if(message.state==='signal')stats.signals++
            return post(message,...rest)
          }
          this.port.addEventListener('message',event=>{
            const data=event.data
            if(data.state==='open'){stats.opened++;stats.size=data.count}
            if(data.state==='answer'&&data.bytes)stats.shared++
            if(data.state==='frame'){
              stats.frames++
              const packet=JSON.parse(data.text)
              if(packet.presence){
                stats.observed.push(packet.page)
                if(packet.presence.some(p=>p.row||p.editing_row))stats.bad++
              }
            }
          })
        }
      }
    },mode)
    await page.goto(base+'/#/'+id)
    await waitForEditor(page,id)
    return page
  }
  return {api,first,context,visit,errors}
}
const stats=tab=>tab.evaluate(()=>window.liveStats)
const field=(tab,id)=>tab.locator('#scroll [data-bid="'+id+'"] .rich')
const edited=async(tab,id,value)=>tab.waitForFunction(([id,value])=>
  document.querySelector('#scroll [data-bid="'+id+'"] .rich')?.textContent===value,[id,value])

test('shared live transport retains independent pages, journals and undo, and shares only simultaneous reads',native,
  async()=>withWorkspace(async(base,browser)=>{
  const {api,first,context,visit,errors}=await prepare(base,browser)
  const held=Promise.withResolvers()
  let pause=false
  try{
    await visit(first)
    await soon(async()=>(await stats(first)).opened>0,'live worker did not connect')
    const others=await Promise.all(Array.from({length:7},async(_,i)=>visit(await context.newPage(),i===6?'b':'a')))
    const tabs=[first,...others],other=others.at(-1)
    await soon(async()=>(await Promise.all(tabs.map(stats))).every(t=>t.size===8&&t.signals&&t.frames),
      'tabs did not join one active worker')
    await soon(async()=>(await stats(other)).observed.includes('b'),'different page presence absent')
    const before=await Promise.all(tabs.map(stats))
    assert.equal(before.reduce((s,x)=>s+x.direct,0),0)
    assert.deepEqual([...new Set(before.at(-1).observed)],['b'])
    assert.ok(before.slice(0,-1).every(t=>t.observed.every(page=>page==='a')))
    const prior=await api('sync')
    const peer=structuredClone(prior.doc.pages.a)
    peer.blocks[0].html='已确认的上游'
    await api('commit',{since:prior.rev,access:prior.access,request:randomUUID(),versions:prior.versions,delta:{pages:{a:peer}}})
    await Promise.all(tabs.slice(0,-1).map(tab=>edited(tab,'left','已确认的上游')))
    const joined=await Promise.all(tabs.map(stats))
    const reads=joined.reduce((sum,t,i)=>sum+t.reads-before[i].reads,0)
    const shared=joined.reduce((sum,t,i)=>sum+t.shared-before[i].shared,0)
    assert.ok(shared>=2,JSON.stringify({reads,shared,joined}))
    console.log('concurrent tabs',tabs.length,'increment requests',reads,'shared replies',shared)
    await first.close()
    const [a,b]=others
    await soon(async()=>(await stats(a)).size===7,'leaving a tab did not release its channel')
    await a.route('**/api/team',async route=>{
      if(pause&&route.request().postDataJSON().action==='commit')await held.promise
      return route.continue().catch(()=>{})
    })
    pause=true
    const attempt=a.waitForRequest(r=>r.url().endsWith('/api/team')&&r.postDataJSON()?.action==='commit')
    await field(a,'left').fill('只存在于甲的草稿')
    await attempt
    assert.equal(await field(b,'left').textContent(),'已确认的上游')
    assert.equal((await api('sync')).doc.pages.a.blocks[0].html,'已确认的上游')
    const fromA=saved(a)
    pause=false
    held.resolve()
    await fromA
    await edited(b,'left','只存在于甲的草稿')
    await Promise.all([saved(b),field(b,'right').fill('乙的独立修改')])
    await edited(a,'right','乙的独立修改')
    await field(b,'right').focus()
    await Promise.all([saved(b),b.keyboard.press('ControlOrMeta+z')])
    await edited(a,'right','右岸')
    const current=(await api('sync')).doc.pages
    assert.equal(current.a.blocks[0].html,'只存在于甲的草稿')
    assert.equal(current.a.blocks[1].html,'右岸')
    assert.equal(current.b.blocks[0].html,'另一页')
    assert.ok((await Promise.all(others.map(stats))).every(t=>!t.bad&&!t.direct))
    assert.deepEqual(errors,[])
  }finally{held.resolve();await context.close()}
}))

test('an unavailable shared worker keeps ordinary sockets and signed-in edits working',native,
  async()=>withWorkspace(async(base,browser)=>{
  const {first,context,visit,errors}=await prepare(base,browser)
  try{
    const a=await visit(first,'a','missing'),b=await visit(await context.newPage(),'a','blocked')
    await Promise.all([saved(a),field(a,'left').fill('独立连接')])
    await edited(b,'left','独立连接')
    for(const tab of [a,b]){
      const current=await stats(tab)
      assert.ok(current.direct>=1)
      assert.equal(current.opened,0)
    }
    assert.deepEqual(errors,[])
  }finally{await context.close()}
}))
