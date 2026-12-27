import {clone,invalidateDB} from './model.js'
import type {Database,NotebookDoc,Page,StorageDirtyHint} from './types.js'
import type {TypingMarks} from './rich.js'

type Originals<T> = Record<string,T|null>
type Delta = {pages:Originals<Page>,dbs:Originals<Database>}
export type EditHint = {pages:readonly Page[],db?:string}
export type LocalEdit = {page:string|null,peek:string|null,marks?:TypingMarks} &
  ({snapshot:string,delta?:never}|{delta:Delta,snapshot?:never})

export interface DatabaseRefresh {
  type?:string
  kind?:string
  db?:string
  rows?:Page[]
  blockId?:string
  colId?:string
  viewId?:string
  width?:number
  delta?:boolean
  multiDelta?:boolean
}
export type Refresh = boolean|string|DatabaseRefresh|null

export function editHint(refresh:Refresh, owner?:Page|null):EditHint|null {
  if(!refresh||typeof refresh!=='object')return null
  const {rows}=refresh
  if((refresh.delta||refresh.multiDelta)&&Array.isArray(rows)&&rows.length>0&&rows.length<=200)
    return {pages:owner&&!rows.includes(owner)?[...rows,owner]:rows}
  if(refresh.type==='db'&&refresh.kind==='col-width'&&refresh.db&&owner)
    return {pages:[owner],db:refresh.db}
  return null
}

function records<T>(items:Record<string,T>,ids:Iterable<string>) {
  const values:Originals<T>={}
  for(const id of ids) values[id]=items[id]?clone(items[id]):null
  return values
}
function restore<T>(items:Record<string,T>,values:Originals<T>) {
  for(const [id,value] of Object.entries(values)) {
    if(value===null)delete items[id]
    else items[id]=value
  }
}

export function snapshotFor(doc:NotebookDoc,hint:EditHint|null,view:Pick<LocalEdit,'page'|'peek'|'marks'>):LocalEdit {
  if(!hint)return {...view,snapshot:JSON.stringify(doc)}
  return {...view,delta:{
    pages:records(doc.pages,hint.pages.map(p=>p.id)),
    dbs:records(doc.dbs,hint.db?[hint.db]:[]),
  }}
}

export function replayDelta(doc:NotebookDoc,delta:Delta) {
  const dbs=new Set(Object.keys(delta.dbs))
  for(const id of Object.keys(delta.pages)) {
    const before=doc.pages[id]?.db,after=delta.pages[id]?.db
    if(before)dbs.add(before)
    if(after)dbs.add(after)
  }
  restore(doc.pages,delta.pages)
  restore(doc.dbs,delta.dbs)
  for(const id of dbs)invalidateDB(doc.dbs[id],doc)
}

// Detach any shared baseline now, but record changes only after the edit
// succeeds. A failed nested edit must not become the next save's first edit.
function stageRecords<T>(live:Record<string,T>,base:Record<string,T>|undefined,
                         before:Map<string,T|null>,ids:readonly string[]){
  const pending=new Map<string,T|null>()
  for(const id of ids){
    if(before.has(id)||pending.has(id))continue
    const item=live[id],original=item?clone(item):null
    if(original&&base&&base!==live&&base[id]===item)base[id]=original
    pending.set(id,original)
  }
  return ()=>{
    for(const [id,item] of pending)if(!before.has(id))before.set(id,item)
  }
}

// Each save takes ownership of one batch. Subsequent edits go to another
// journal, including edits made while the previous full snapshot is saving.
export class LocalChanges {
  private full=false
  private pages=new Map<string,Page|null>()
  private dbs=new Map<string,Database|null>()

  track(doc:NotebookDoc,base:NotebookDoc|null,hint:EditHint|null){
    this.stage(doc,base,hint)()
  }
  stage(doc:NotebookDoc,base:NotebookDoc|null,hint:EditHint|null):()=>void {
    if(!hint)return ()=>{this.full=true}
    const pages=stageRecords(doc.pages,base?.pages,this.pages,hint.pages.map(p=>p.id))
    const dbs=hint.db?stageRecords(doc.dbs,base?.dbs,this.dbs,[hint.db]):null
    return ()=>{pages();dbs?.()}
  }
  invert(doc:NotebookDoc,base:NotebookDoc|null,delta:Delta):Delta {
    const pages=Object.keys(delta.pages),dbs=Object.keys(delta.dbs)
    stageRecords(doc.pages,base?.pages,this.pages,pages)()
    stageRecords(doc.dbs,base?.dbs,this.dbs,dbs)()
    return {pages:records(doc.pages,pages),dbs:records(doc.dbs,dbs)}
  }
  prepare(doc:NotebookDoc,remote:boolean) {
    if(remote||this.full||(!this.pages.size&&!this.dbs.size))return {snapshot:clone(doc)}
    const hint:Required<StorageDirtyHint>={
      changedPages:records(doc.pages,this.pages.keys()),changedDbs:records(doc.dbs,this.dbs.keys()),
      prevPages:Object.fromEntries(this.pages),prevDbs:Object.fromEntries(this.dbs),
    }
    const pages={...doc.pages},dbs={...doc.dbs}
    restore(pages,hint.changedPages)
    restore(dbs,hint.changedDbs)
    return {snapshot:{...doc,favorites:[...doc.favorites],pages,dbs},hint}
  }
  retryAfter(previous:LocalChanges) {
    // For overlapping edits only the earliest pre-save value is authoritative.
    if(previous.full)this.full=true
    for(const [id,p] of previous.pages)this.pages.set(id,p)
    for(const [id,db] of previous.dbs)this.dbs.set(id,db)
  }
}

export function confirmDelta(base:NotebookDoc,hint:Required<StorageDirtyHint>) {
  restore(base.pages,hint.changedPages)
  restore(base.dbs,hint.changedDbs)
}
