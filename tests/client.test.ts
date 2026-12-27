import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {NotebookStore,collectMedia} from '../public/storage.js'
import {exampleWorkspace} from '../public/seed.js'
import {block,validateDoc} from '../public/model.js'
import {createPreloadQueue,preloadRootMargin,resolvePreloadMode,setMediaPreloadGate} from '../web/media-preload.ts'

const digest=data=>createHash('sha256').update(data).digest('hex')

test('portable browser archive preserves binary attachments, including multiple references to one file',async()=>{
  const files=new Map()
  const original=new NotebookStore()
  const data=new File([new Uint8Array([137,80,78,71,0,240,183,126])],'截图.png',{type:'image/png'})
  const doc=exampleWorkspace()
  const m={asset:'a1234567890',mime:data.type,name:data.name,size:data.size}
  doc.pages.library.cover=m
  doc.pages.library.blocks.push(block('image','',{media:{...m}}))
  original.blob=async key=>{assert.equal(key,m.asset);return data}
  const file=await original.backup(doc)
  const restored=new NotebookStore()
  restored.config={maxFile:0,maxDocument:67108864}
  restored.upload=async blob=>{
    const key=digest(new Uint8Array(await blob.arrayBuffer()))
    files.set(key,blob)
    return {asset:key}
  }
  const next=validateDoc(await restored.importBackup(file))
  assert.equal(files.size,1)
  assert.deepEqual(new Uint8Array(await [...files.values()][0].arrayBuffer()),new Uint8Array(await data.arrayBuffer()))
  assert.equal(collectMedia(next).size,1)
  assert.equal(next.pages.library.blocks.at(-1).media.asset,next.pages.library.cover.asset)
  await assert.rejects(()=>restored.importBackup(file.slice(0,file.size-1)))
  await assert.rejects(()=>restored.importBackup(new Blob(['not-a-backup'])))
})
test('browser uploader resumes from acknowledged chunk, verifies public/private split',async()=>{
  const originalXHR=globalThis.XMLHttpRequest,originalFetch=globalThis.fetch
  const part=32768
  const data=Buffer.alloc(part*5+315,15)
  for(let i=0;i<data.length;i++)data[i]=i%247
  const file=new File([data],'测试视频.mp4',{type:'video/mp4'})
  const uploaded=[]
  let interrupt=true,offset=0,ranges=[],key
  try{
    class Request {
      upload: any; headers: any; path: any; status: any; response: any; onerror: any; onload: any; onloadend: any;
      constructor(){this.upload={};this.headers={}}
      open(verb,path){assert.equal(verb,'PUT');this.path=path}
      setRequestHeader(k,v){this.headers[k]=v}
      async send(blob){
        assert.equal(this.headers['X-Boundless'],'1')
        assert.equal(this.headers['Content-Type'],'video/mp4')
        const range=this.headers['Content-Range']
        ranges.push(range)
        if(interrupt&&offset===part*2){
          interrupt=false;this.onerror();this.onloadend()
          return
        }
        assert.equal(range,'bytes '+offset+'-'+(offset+blob.size-1)+'/'+file.size)
        const chunk=Buffer.from(await blob.arrayBuffer())
        uploaded.push(chunk)
        this.upload.onprogress?.({loaded:chunk.length,total:chunk.length})
        offset+=chunk.length
        this.status=offset===file.size?201:200
        this.response=offset===file.size?{id:digest(Buffer.concat(uploaded)),offset}:{offset}
        this.onload();this.onloadend()
      }
    }
    ;(globalThis as any).XMLHttpRequest=Request
    ;(globalThis as any).fetch=async (path: any)=>{
      assert.match(path,/^\/api\/uploads\/[a-f0-9]{64}$/)
      key=path.split('/').at(-1)
      return new Response(JSON.stringify({offset}))
    }
    const store=new NotebookStore()
    store.private=true;store.config={maxFile:0,partBytes:part}
    await assert.rejects(()=>store.upload(file),/网络中断/)
    let progress=0
    const media=await store.upload(file,f=>progress=f)
    assert.equal(media.asset,digest(data))
    assert.equal(media.mime,'video/mp4')
    assert.equal(progress,1)
    assert.equal(ranges.length,7)
    assert.equal(ranges[2],ranges[3])
    assert.equal(key,digest(Buffer.concat(uploaded.map(b=>Buffer.from(digest(b),'hex')))))
    assert.equal(await store.url(media),'/api/assets/'+media.asset)
  }finally{
    if(originalXHR===undefined)delete globalThis.XMLHttpRequest
    else globalThis.XMLHttpRequest=originalXHR
    globalThis.fetch=originalFetch
  }
})

test('backup preview checks the whole manifest before writing a single attachment',async()=>{
  const store=new NotebookStore()
  store.config={maxFile:10,maxDocument:1024}
  const doc={schema:1,home:'p',favorites:[],dbs:{},pages:{p:{id:'p',title:'Note',props:{},blocks:[
    {id:'one',type:'file',media:{asset:'file0000001'}},
    {id:'two',type:'file',media:{asset:'file0000002'}},
    {id:'again',type:'file',media:{asset:'file0000001'}},
  ]}}}
  const entries=[{key:'file0000001',size:1},{key:'file0000002',size:2}]
  function archive(media:any[],bytes='abc'){
    const meta=new Blob([JSON.stringify({format:'inkstone-v1',doc,media})])
    return new Blob(['INKSTONE1\n'+String(meta.size).padStart(10,'0')+'\n',meta,bytes])
  }
  let writes=0
  store.upload=async()=>({asset:'stored00000'+(++writes)})
  const original=archive(entries)
  const prepared=await store.prepareBackup(original)
  assert.equal(prepared.mediaBytes,3)
  assert.equal(prepared.files.length,2)
  for(const malformed of [
    archive([...entries,entries[0]],'abca'),archive(entries,'ab'),archive(entries,'abcd'),
    archive([entries[0]],'a'),archive([entries[0],{...entries[1],size:11}],'abcdefghijkl'),
    archive([entries[0],{...entries[1],key:'other0000000'}]),
    archive([entries[0],{...entries[1],mime:42}]),
  ])await assert.rejects(()=>store.importBackup(malformed))
  assert.equal(writes,0)
  const cancel=new AbortController()
  store.upload=async(_blob,_,signal)=>{
    assert.equal(signal,cancel.signal)
    cancel.abort()
    return {asset:'saved00000'+(++writes)}
  }
  await assert.rejects(()=>store.saveBackup(prepared,undefined,cancel.signal),{name:'AbortError'})
  assert.equal(writes,1)
  assert.deepEqual(prepared.doc,doc)
  store.upload=async()=>({asset:'stored00000'+(++writes)})
  const result=await store.saveBackup(prepared)
  assert.equal(writes,3)
  assert.deepEqual(result.pages.p.blocks.map(b=>b.media.asset),['stored000002','stored000003','stored000002'])
})

test('media preloading limits low-memory and low-core devices without bypassing the network gate',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'navigator')
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,'navigator',original)
    else Reflect.deleteProperty(globalThis,'navigator')
    setMediaPreloadGate(()=>true)
  })
  function check(device:unknown,limit:1|2){
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:device})
    assert.deepEqual(preloadRootMargin(),limit===1?{css:'0px 0px',px:0}:{css:'280px 0px',px:280})
    const started:string[]=[]
    const queue=createPreloadQueue<string>({
      isConnected:()=>true,isQueued:()=>true,isVisibleNow:()=>true,isEager:()=>false,
      resolveMode:()=>resolvePreloadMode({},'video',false),
      onStart:item=>started.push(item),onDequeue(){},onDeferredNone(){assert.fail('unexpected network block')},
    })
    queue.enqueue('first')
    queue.enqueue('second')
    assert.equal(started.length,limit)
    queue.release('first')
    assert.deepEqual(started,['first','second'])
  }
  const blocked=()=>{throw Error('device hint unavailable')}
  for(const device of [undefined,{},{deviceMemory:8,hardwareConcurrency:4},
    {deviceMemory:NaN,hardwareConcurrency:1.5},{deviceMemory:'1',hardwareConcurrency:'2'},
    {deviceMemory:0,hardwareConcurrency:-1},{deviceMemory:Infinity,hardwareConcurrency:0},
    {get deviceMemory(){return blocked()},get hardwareConcurrency(){return blocked()}},
    {deviceMemory:8,get hardwareConcurrency(){return blocked()}},
    {get deviceMemory(){return blocked()},hardwareConcurrency:8},
  ])check(device,2)
  for(const device of [{deviceMemory:2,hardwareConcurrency:8},{deviceMemory:8,hardwareConcurrency:2},
    {deviceMemory:0.5,get hardwareConcurrency(){return blocked()}},
    {get deviceMemory(){return blocked()},hardwareConcurrency:1},
  ])check(device,1)
  setMediaPreloadGate(()=>false)
  assert.equal(resolvePreloadMode({},'video',false),'none')
  assert.equal(resolvePreloadMode({},'audio',true),'none')
})
