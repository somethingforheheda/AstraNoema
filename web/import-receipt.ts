// Checkpoints contain opaque IDs and content fingerprints only. The original
// files must be reselected, parsed and validated after a reload.
import {uid} from './model.js'

export type ReceiptScope={db:IDBDatabase,store:string,scope:string,active:()=>boolean}
type Phase='preparing'|'submitted'|'committed'
type Receipt={version:1,fingerprint:string,attempt:string,stamp:string,phase:Phase,root:string,at:number,completed:number,
  source?:string,mapping?:string,output?:string}
type Proof=Pick<Receipt,'mapping'|'output'>
type Item={asset:string,size:number}
const retention=30*86400000
const maxReceipts=20
const validId=(v:unknown)=>typeof v==='string'&&/^[a-z0-9]{1,80}$/i.test(v)
const validHash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
function validReceipt(value:unknown):value is Receipt{
  if(!value||typeof value!=='object')return false
  const r=value as Partial<Receipt>
  return r.version===1&&validHash(r.fingerprint)&&validId(r.attempt)&&validId(r.stamp)&&validId(r.root)&&
    (r.phase==='preparing'||r.phase==='submitted'||r.phase==='committed')&&Number.isSafeInteger(r.at)&&
    [r.source,r.mapping,r.output].every(v=>v===undefined||validHash(v))&&
    typeof r.completed==='number'&&Number.isSafeInteger(r.completed)&&r.completed>=0&&r.completed<65535
}
function abort(){throw new DOMException('已取消','AbortError')}
const enc=new TextEncoder()
async function hash(bytes:BufferSource){
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')
}
export function receiptDigest(value:unknown){
  return hash(enc.encode(JSON.stringify(value)))
}

// Hash bounded slices. A renamed ZIP is the same source, while folder paths
// and individual Markdown names affect page hierarchy and titles.
export async function importFingerprint(
  kind:'zip'|'folder'|'notes'|'csv', files:readonly File[], signal?:AbortSignal,
  progress?:(index:number,count:number,name:string,ratio:number)=>void,
){
  if(!globalThis.crypto?.subtle||!files.length)return
  const list:string[]=[],step=4*1024*1024
  for(const [i,file] of files.entries()){
    if(signal?.aborted)abort()
    const parts:string[]=[]
    for(let start=0;start<file.size;start+=step){
      if(signal?.aborted)abort()
      const end=Math.min(start+step,file.size)
      parts.push(await hash(await file.slice(start,end).arrayBuffer()))
      progress?.(i,files.length,file.name,end/file.size)
    }
    const path=kind==='zip'||kind==='csv'?'':kind==='folder'?file.webkitRelativePath||file.name:file.name
    list.push(await hash(enc.encode(JSON.stringify([path,file.size,parts]))))
  }
  if(signal?.aborted)abort()
  return hash(enc.encode(JSON.stringify([1,kind,list.sort()])))
}
const range=(prefix:string)=>IDBKeyRange.bound(prefix,prefix+'\uffff')
const busy=()=>new Error('另一窗口更新了导入进度，请重新选择文件查看最新状态')

// CAS the header and write its asset in the same transaction. Even without
// navigator.locks a stale window cannot pass the final pre-commit transition.
export class ImportReceipt {
  private readonly prefix:string
  private readonly header:string
  private readonly assets:string
  private current?:Receipt
  private related?:Receipt
  private readonly source?:string
  private readonly context:ReceiptScope
  private readonly fingerprint:string
  constructor(context:ReceiptScope,fingerprint:string,source?:string){
    this.context=context
    this.fingerprint=fingerprint
    if(source!==undefined&&!validHash(source))throw Error('无法核对导入来源')
    this.source=source
    this.prefix=context.scope+'\0import-v1\0'
    this.header=this.prefix+'m\0'+fingerprint
    this.assets=this.prefix+'a\0'+fingerprint+'\0'
  }
  get previous(){return this.current}
  get sameName(){return this.related}
  private check(){
    if(!this.context.active())abort()
  }
  private run<T>(mode:IDBTransactionMode, key:string, use:(data:unknown,store:IDBObjectStore)=>T){
    this.check()
    const c=this.context
    return new Promise<T>((resolve,reject)=>{
      const tx=c.db.transaction(c.store,mode),table=tx.objectStore(c.store)
      const request=table.get(key)
      let value:T
      tx.onabort=()=>reject(tx.error||new Error('导入进度未能保存，请检查浏览器存储'))
      tx.oncomplete=()=>{try{this.check();resolve(value)}catch(e){reject(e)}}
      request.onsuccess=()=>{
        try{this.check();value=use(request.result,table)}catch(e){reject(e);tx.abort()}
      }
    })
  }
  async read(){
    this.current=await this.run('readwrite',this.header,(raw,table)=>{
      const all=table.getAll(range(this.prefix+'m\0'))
      all.onsuccess=()=>{
        if(!this.context.active()){table.transaction.abort();return}
        const rows=all.result.filter(validReceipt).sort((a,b)=>b.at-a.at)
        for(const [i,r] of rows.entries()){
          if(Date.now()-r.at<=retention&&(i<maxReceipts||r.fingerprint===this.fingerprint)){
            if(!this.related&&this.source&&r.source===this.source&&r.fingerprint!==this.fingerprint&&r.phase!=='preparing')this.related=r
            continue
          }
          table.delete(this.prefix+'m\0'+r.fingerprint)
          table.delete(range(this.prefix+'a\0'+r.fingerprint+'\0'))
        }
      }
      if(raw===undefined)return
      if(!validReceipt(raw)||raw.fingerprint!==this.fingerprint)throw Error('无法核对本地导入回执')
      return Date.now()-raw.at<=retention?raw:undefined
    })
  }
  private async advance(phase:Phase,root:string,asset?:{key:string,item:Item},fresh=false,targets?:readonly string[],proof?:Proof){
    this.current=await this.run('readwrite',this.header,(raw,table)=>{
      const prior=this.current
      if(prior?(!validReceipt(raw)||raw.stamp!==prior.stamp):raw!==undefined)throw busy()
      if(!fresh&&prior?.phase!==(phase==='committed'?'submitted':'preparing'))throw busy()
      if(fresh)table.delete(range(this.assets))
      const next:Receipt={
        version:1,fingerprint:this.fingerprint,attempt:fresh||!prior?uid():prior.attempt,
        stamp:uid(),phase,root,at:Date.now(),completed:fresh?0:prior?.completed||0,
      }
      if(this.source)next.source=this.source
      for(const key of ['mapping','output'] as const){
        const value=proof?.[key]||(!fresh?prior?.[key]:undefined)
        if(value!==undefined){
          if(!validHash(value))throw Error('无法核对导入摘要')
          next[key]=value
        }
      }
      // Keep the input-to-page mapping out of the small header scan.
      // One ordered vector is enough to resolve original files after a move.
      if(targets)table.put({attempt:next.attempt,ids:targets},this.assets+'pages')
      if(asset){
        const req=table.get(asset.key)
        req.onsuccess=()=>{
          if(!this.context.active()){table.transaction.abort();return}
          if(!req.result)next.completed++
          table.put(asset.item,asset.key)
          table.put(next,this.header)
        }
      }else table.put(next,this.header)
      return next
    })
  }
  async prepare(root:string,proof?:Proof){
    await this.advance('preparing',root,undefined,!!proof||this.current?.phase!=='preparing',undefined,proof)
  }
  async submitted(targets:readonly string[]=[]){
    await this.advance('submitted',this.current!.root,undefined,false,targets)
  }
  async targets():Promise<string[]>{
    return this.run('readonly',this.assets+'pages',raw=>{
      const stored=raw as {attempt:string,ids:string[]}|undefined
      if(!stored||stored.attempt!==this.current?.attempt||!Array.isArray(stored.ids)||!stored.ids.every(validId))return []
      return stored.ids
    })
  }
  async committed(){
    // The server acknowledgement already won. If this last metadata write
    // fails, the submitted receipt still points at the same visible page.
    try{await this.advance('committed',this.current!.root)}catch{}
  }
  async upload(path:string,file:File,exists:(id:string)=>Promise<boolean>,send:()=>Promise<{asset:string}>){
    const key=this.assets+await hash(enc.encode(JSON.stringify([path,file.type,file.size])))
    const cached=await this.run('readonly',key,raw=>raw as Item|undefined)
    if(cached&&cached.size===file.size&&validId(cached.asset)&&await exists(cached.asset)){
      this.check()
      return {asset:cached.asset}
    }
    this.check()
    const result=await send()
    await this.advance('preparing',this.current!.root,{key,item:{asset:result.asset,size:file.size}})
    return result
  }
  async exclusive(task:()=>Promise<void>){
    this.check()
    if(!globalThis.navigator?.locks)return task()
    await navigator.locks.request(this.header,{ifAvailable:true},async lock=>{
      if(!lock)throw busy()
      this.check()
      await task()
    })
  }
}

export async function openReceipt(context:ReceiptScope|undefined,fingerprint:string|undefined,source?:string){
  if(!context||!fingerprint)return
  const receipt=new ImportReceipt(context,fingerprint,source)
  await receipt.read()
  return receipt
}
