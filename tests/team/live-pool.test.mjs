import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const {outputFiles}=await build({
  entryPoints:['client/live-worker.ts'],bundle:true,write:false,format:'iife',target:'es2022',
})
// Execute the bundled worker's actual message loop with controlled network
// and timers. No responses can be supplied by a subscribing tab.
function group() {
  const sockets=[],out=[],reads=[],timers=new Set()
  const host={name:JSON.stringify(['bl-live-v1','usr','project',3,'lease-1']),close(){}}
  class Socket {
    static OPEN=1
    readyState=1
    constructor(url){this.url=url;sockets.push(this)}
    send(value){out.push(JSON.parse(value))}
    close(){this.readyState=3}
  }
  const fetch=(url,args)=>{
    const {resolve,promise}=Promise.withResolvers()
    reads.push({url,args,resolve})
    return promise
  }
  runInNewContext(outputFiles[0].text,{
    self:host,location:{origin:'https://test.invalid'},WebSocket:Socket,
    fetch,AbortController,crypto,Date,
    setInterval(){},setTimeout(job,ms){const t={job,ms};timers.add(t);return t},clearTimeout(t){timers.delete(t)},
  })
  function run(ms) {
    for(const t of [...timers])if(t.ms<=ms){timers.delete(t);t.job()}
  }
  function tab(){
    const inbox=[]
    const port={postMessage:m=>inbox.push(structuredClone(m)), close(){}}
    host.onconnect({ports:[port]})
    const send=data=>port.onmessage({data})
    return {inbox,send,
      read:(seq,body)=>send({state:'read',text:JSON.stringify(body),seq}),
      signal:(page,block)=>send({state:'signal',text:JSON.stringify({user:'usr',page,block})}),
      answers:()=>inbox.filter(x=>x.state==='answer'),
      frames:()=>inbox.filter(x=>x.state==='frame').map(x=>JSON.parse(x.text)),
    }
  }
  const deliver=value=>sockets[0].onmessage({data:JSON.stringify(value)})
  const a=tab(),b=tab(),c=tab()
  sockets[0].onopen()
  assert.equal(sockets.length,1)
  assert.equal(sockets[0].url,'wss://test.invalid/w/project/live')
  assert.deepEqual(out.shift(),{pool:1,user:'usr',workspace:'project'})
  deliver({pool:1})
  return {a,b,c,sockets,reads,out,run,deliver}
}
const request={action:'sync',since:22,access:3,yProtocol:1}
const finish=()=>new Promise(resolve=>setImmediate(resolve))
const response=()=>new Response('{"doc":{}}',{headers:{'Content-Type':'application/json','X-Boundless-DB-CSS':'a'.repeat(24)}})

test('one authorized request covers a cohort, with no late joins or retained answer',async()=>{
  const {a,b,c,reads,run}=group()
  a.read(1,request)
  b.read(2,request)
  run(20)
  assert.equal(reads.length,1)
  assert.equal(reads[0].url,'https://test.invalid/w/project/api/team')
  assert.equal(reads[0].args.headers['X-Actor'],'usr')
  c.read(3,request)
  run(20)
  assert.equal(reads.length,1)
  assert.equal(c.answers().length,1)
  assert.equal(c.answers()[0].bytes,undefined)
  reads[0].resolve(response())
  await finish()
  for(const t of [a,b]){
    assert.equal(t.answers()[0].style,'a'.repeat(24))
    assert.equal(new TextDecoder().decode(t.answers()[0].bytes),'{"doc":{}}')
  }
  a.read(10,request)
  run(20)
  assert.equal(a.answers()[1].bytes,undefined)
  assert.equal(reads.length,1)
})

test('publications, keyword searches, cold starts and mismatched cursors never enter a read cohort',()=>{
  const {a,b,run,reads}=group()
  const bodies=[
    {action:'commit',since:22,access:3},{action:'sync'},{action:'me'},
    {...request,access:2},{...request,openPages:['pageB']},
    {action:'page-matches',query:'keyword',user:'usr',workspace:'project',access:3,pages:{p:12}},
    {action:'page-bodies',user:'usr',workspace:'second',access:3,pages:{p:12}},
    {action:'page-bodies',user:'another',workspace:'project',access:3,pages:{p:12}},
  ]
  for (const [i,body] of bodies.entries()){a.read(i,body);b.read(i,body)}
  a.read(40,request)
  b.read(40,{...request,since:23})
  run(20)
  assert.equal(reads.length,0)
  for (const t of [a,b])assert.equal(t.answers().length,bodies.length+1)
})
test('cancelling one read preserves an active sibling, while a failed response uses individual revalidation',async()=>{
  const {a,b,c,run,reads}=group()
  const body={action:'page-bodies',user:'usr',workspace:'project',access:3,pages:{p:12}}
  for(const t of [a,b,c])t.read(4,body)
  run(20)
  a.send({state:'cancel',seq:4})
  b.send({state:'bye'})
  reads[0].resolve(response())
  await finish()
  assert.equal(a.answers().length+b.answers().length,0)
  assert.equal(c.answers().length,1)
  assert.equal(c.inbox.at(-2).count,2)
  a.read(5,body)
  c.read(5,body)
  run(20)
  reads[1].resolve(new Response('',{status:403}))
  await finish()
  assert.equal(a.answers().at(-1).bytes,undefined)
  assert.equal(c.answers().at(-1).bytes,undefined)
})
test('presence is delivered only to the owning active channel and the correct visible page',()=>{
  const {a,b,c,run,out,deliver}=group()
  a.signal('p1','x')
  b.signal('p2','y')
  c.signal('p1','z')
  run(30);run(30)
  assert.equal(out.length,3)
  const channels=Object.fromEntries(out.map(({page,channel})=>[channel,page]))
  assert.equal(Object.keys(channels).length,3)
  const packet={events:['sync'],channels,peers:{p1:[{id:'peer1'}],p2:[{id:'peer2'}]}}
  deliver(packet)
  assert.deepEqual(a.frames(),c.frames())
  assert.equal(a.frames()[0].presence[0].id,'peer1')
  assert.equal(b.frames()[0].presence[0].id,'peer2')
  a.signal('p2','next')
  run(30)
  deliver(packet)
  assert.equal(a.frames()[1].presence,undefined)
  assert.deepEqual(a.frames()[1].events,['sync'])
})
