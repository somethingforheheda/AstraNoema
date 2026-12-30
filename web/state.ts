import type {AppState,Block,Column,Database,NotebookDoc,Page,UploadResult,VersionEntry,DraftEntry,CommitResult} from './types.js'
import type {TypingMarks} from './rich.js'
import {LocalChanges,editHint,snapshotFor,replayDelta,confirmDelta} from './local-edits.js'
import type {LocalEdit,Refresh} from './local-edits.js'
import {workspaceName,clone,same,validateDoc,trashed,pages,invalidateDB} from './model.js'
import {NotebookStore,mergeChanges,validateLocalDoc} from './storage.js'
import {exampleWorkspace} from './seed.js'
import {applyUploads,findUploads} from './uploads.js'
import {L,toast,modal,closeModal,isModal,hasPop,dismiss,btn,div,label,item,fail,modalHead,download,prettyTime,$,h} from './ui.js'

// Web modules can mutate editor controls. Only the workspace owners (this
// module and the team sync adapter) install documents and advance revisions.
type WorkspaceKey = 'doc'|'store'|'team'|'base'|'rev'|'editSerial'|'status'|'error'|'disconnected'|'pageId'|'peekId'|'peekFrom'
type WorkspaceState = AppState<NotebookStore>
type StateView = Omit<WorkspaceState,WorkspaceKey> & Readonly<Pick<WorkspaceState,WorkspaceKey>>
const workspace: WorkspaceState = {
  doc:null,store:null,editSerial:0,rev:0,base:null,pageId:null,peekId:null,peekMode:'side',peekFrom:null,expanded:null,
  render:()=>{},navigate:()=>{},openRow:()=>{},newPage:()=>undefined,search:()=>{},emoji:()=>{},media:()=>{},export:()=>{},
  status:'opening',query:{},rows:new Map(),cell:null,drag:null,month:{},limits:{},showFilters:new Map(),
  collapsed:new Set(),pageLocked:false
}
export const S:StateView=workspace

// The team bundle is a consumer of this module too. Keep its write surface
// separate: mounting cannot advance a cursor, syncing cannot navigate.
export function attachTeam(team:NonNullable<WorkspaceState['team']>){
  workspace.team=team
}
export const syncOwner={
  useStore(store:NotebookStore){workspace.store=store},
  install(doc:NotebookDoc){workspace.doc=doc},
  setBase(doc:NotebookDoc){workspace.base=doc},
  acknowledge(revision:number){workspace.rev=revision},
  noteEdit(){workspace.editSerial++},
  setStatus(value:WorkspaceState['status']){workspace.status=value},
  setOffline(value:boolean){workspace.disconnected=value},
}

// Even a round trip A→B→A invalidates page-local work started on the first A.
let viewGeneration=0
export function setPeek(id:string|null,from:string|null=null){
  const origin=id?from:null
  if(workspace.peekId===id&&workspace.peekFrom===origin)return
  viewGeneration++
  workspace.peekId=id
  workspace.peekFrom=origin
  S.cell=null
}
export function resetPageView(closePeek=true){
  viewGeneration++
  if(closePeek)setPeek(null)
  S.expanded=null;S.cell=null;S.drag=null;S.rows.clear()
}
export function activatePage(id:string|null,closePeek=true){
  resetPageView(closePeek)
  workspace.pageId=id
}
export function page(): Page|undefined {
  return S.pageId ? S.doc?.pages[S.pageId] : undefined
}
export function editing(): Page|undefined {
  return (S.peekId && S.doc?.pages[S.peekId]) || page()
}
export const activeWorkspaceName=(doc=S.doc)=>workspaceName(doc,!S.team?.info?.workspace?.id)
export const title=(p?:Pick<Page,'title'>|null)=>p?.title||L('未命名','Untitled')
export const locked=(p?:Pick<Page,'locked'>|null)=>!!p?.locked
export const canManagePage=(p?:Page|null)=>!S.team||!!p&&!S.team.ended&&!S.team.public&&S.team.role(p)===5
export const canEditStructure=(p?:Page|null)=>!S.team||!!p&&!S.team.ended&&!S.team.public&&S.team.role(p)>=4
type PageLink = Pick<Page,'id'>
// A search, a picker or a backlink menu belongs to one mounted view.
// Edits within that view are allowed, but permissions must be rechecked.
// Duplicating a block, database or template can recursively copy a child
// note. Never let a directory-only page become an empty, writable copy.
export function copyAccess(){
  const team=S.team
  if(!team?.info)return
  const {readOnly,people,public:shared}=team.info
  return {readOnly,people,public:shared,canMirror(page:Page,db:Database,c:Column){
    const source=S.doc?.pages[db.page]
    return !!source&&team.role(source)>=3&&(team.info.dbRoles[db.id]??0)>=3&&
      !(source.locked&&(team.role(source)>=4||team.info.pageLocks?.[source.id]))&&
      team.canEdit(page)&&!team.columnLocked({db},c)
  },requireBody(id:string){
    if(!team.bodyPending?.(id))return
    void team.waitForPages?.([id])
    throw Error(L('正在加载子页面，请稍后重试','Loading a subpage. Try again shortly.'))
  }}
}
export function sessionOwner(){
  const {store,team}=S
  const user=team?.info?.user?.id,space=team?.info?.workspace?.id
  return ()=>store===S.store&&team===S.team&&!team?.ended&&user===team?.info?.user?.id&&
    space===team?.info?.workspace?.id
}
export function viewOwner(){
  const {pageId,peekId}=S
  const current=sessionOwner(),generation=viewGeneration
  return ()=>current()&&generation===viewGeneration&&S.pageId===pageId&&S.peekId===peekId
}
// A peer may replace the page object without leaving the current view.
// Resolve it at submit time, retaining the original view and account.
export function editablePageTarget(p:Page){
  const ownsView=viewOwner(),id=p.id
  return ()=>{
    const {doc,team}=S
    const live=doc?.pages[id]
    if(!ownsView()||!live||live.locked||live.database||trashed(doc,live)||team&&!team.canEdit(live))return
    return live
  }
}
// Optimistic changes can still be rejected. A success message or automatic
// navigation must reflect the acknowledged document in this workspace.
export function afterPageSave(id:string,applied:(page:Page)=>boolean,show:(page:Page)=>void){
  const ownsView=viewOwner()
  const saved=()=>{
    if(!ownsView())return
    const page=S.doc?.pages[id],base=S.base?.pages[id]
    if(page&&applied(page)&&(!S.team||base&&applied(base)))show(page)
  }
  if(S.team)void S.team.flush().then(saved).catch(fail)
  else saved()
}
export function hasPageAccess(p:Page){
  if(!S.team)return true
  if(S.team.ended||!S.doc||!Object.hasOwn(S.doc.pages,p.id))return false
  if(S.team.info.roles[p.id]!=null)return S.team.role(p)>0
  // A new record may open before its first acknowledgement supplies a role.
  if(!S.base?.pages||Object.hasOwn(S.base.pages,p.id))return false
  return S.team.public?!!(p.db&&S.team.info.dbRoles[p.db]>=3):S.team.role(p)>0
}

// A database block stores the projected view of its source. Editing its
// layout or making a new link requires rights on that source as well.
export function canArrangeDatabase(id:string|undefined,source?:Page|null){
  const {doc,team,base}=S
  if(!id||!doc||!Object.hasOwn(doc.dbs,id))return false
  if(!team)return true
  const db=doc.dbs[id]
  if(team.ended||team.public||team.info.schemaLocked?.[id]||db.locked||db.trash||doc.pages[db.page]?.locked)return false
  const role=team.info.dbRoles?.[id]
  if(role!==undefined)return role>=4
  // Only a new database awaiting its first acknowledgement can inherit
  // permissions from the live page that contains its original block.
  return !!(base&&!Object.hasOwn(base.dbs,id)&&source&&doc.pages[db.page]===source&&
    !source.locked&&team.canEdit(source)&&canEditStructure(source)&&
    source.blocks.some(b=>b.type==='database'&&b.db===id&&!b.linked))
}

// A writable record or page does not imply a writable database schema.
export function canDescribeDatabase(page:Page,db:Database){
  const {doc,team,base}=S
  if(!doc||doc.pages[page.id]!==page||doc.dbs[db.id]!==db||page.locked||db.locked||doc.pages[db.page]?.locked)return false
  if(!team)return true
  if(!canEditStructure(page)||team.info.schemaLocked[db.id])return false
  const role=team.info.dbRoles[db.id]
  return role===undefined?!base?.dbs[db.id]:role>=4
}

export function locationFor(p:PageLink,params:Record<string,string>={}){
  return '#/'+p.id+(Object.keys(params).length?'?'+new URLSearchParams(params):'')
}
export function pageURL(p:PageLink,params:Record<string,string>={}){
  return (location.protocol==='file:'?'':location.origin+location.pathname)+locationFor(p,params)
}

type LocalHistory=LocalEdit&{singlePage?:true}
const undoStack:LocalHistory[]=[],redoStack:LocalHistory[]=[]
const finishedUploads=new Map<string,UploadResult>()
let groupKey='',groupTime=0
let serial=0,storedSerial=0,saving:Promise<void>|null=null
let saveTimer:ReturnType<typeof setTimeout>|undefined,backupTimer:ReturnType<typeof setTimeout>|undefined
let checking=0,checkSeq=0,paused=false,reason='',retryDelay=1600
let journal=new LocalChanges()
let baseShallow=false
let lifetime=new AbortController()

// A write belongs to the store, even if its user has navigated elsewhere.
// A read that replaces content is also tied to its revision and view.
function localOwner(store:NotebookStore){
  const {signal}=lifetime
  return ()=>!signal.aborted && S.store===store && !S.team
}
function currentView(){
  const {store,team,doc,pageId,peekId,rev,editSerial}=S
  const {signal}=lifetime
  const generation=viewGeneration,access=team?.access
  return ()=>!signal.aborted && !team?.ended && team===S.team && team?.access===access && S.store===store &&
    generation===viewGeneration && S.doc===doc && S.pageId===pageId && S.peekId===peekId && S.rev===rev && S.editSerial===editSerial
}
function setBaseDoc(doc:NotebookDoc,detached=false){
  baseShallow=!detached&&Object.keys(doc.pages).length>400
  workspace.base=detached?doc:baseShallow
    ? {...doc,favorites:[...doc.favorites],pages:{...doc.pages},dbs:{...doc.dbs}}
    : clone(doc)
}
function materializeBase(){
  if(baseShallow&&S.base){
    workspace.base=clone(S.base)
    baseShallow=false
  }
}
const changed=()=>serial!==storedSerial
const setStatus=(status:string,error='')=>{
  workspace.status=status;workspace.error=error
  document.dispatchEvent(new CustomEvent('ink:status'))
}
function connectionStatus(connected:boolean){
  if(!S.store?.private||Boolean(S.disconnected)===!connected)return
  workspace.disconnected=!connected
  document.dispatchEvent(new CustomEvent('ink:status'))
  if(connected)document.dispatchEvent(new CustomEvent('ink:reconnected'))
}
let probe:{store:NotebookStore,promise:Promise<boolean>}|undefined
export function checkConnection():Promise<boolean>{
  if(S.team)return S.team.connected()
  const {store}=S
  if(!store?.private)return Promise.resolve(true)
  if(probe?.store===store)return probe.promise
  const {signal}=lifetime
  const owner=localOwner(store)
  const controller=new AbortController()
  const abort=()=>controller.abort()
  if(signal.aborted)controller.abort()
  else signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,8000)
  const promise=store.revision(controller.signal).then(rev=>{
    if(!owner())return false
    if(!Number.isSafeInteger(rev)||rev<0)throw Error('Invalid revision')
    connectionStatus(true)
    return true
  }).catch(()=>{if(owner())connectionStatus(false);return false}).finally(()=>{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
    if(probe?.promise===promise)probe=undefined
  })
  probe={store,promise}
  return promise
}
export function statusText(){
  if(S.disconnected&&S.status==='saved')return L('私有连接已断开','Private connection lost')
  const labels:Record<string,string>={
    opening:L('打开中…','Opening…'),saving:L('正在保存…','Saving…'),
    saved:S.store?.private?L('已保存到服务器','Saved to server'):L('已保存到此浏览器','Saved in this browser'),
    offline:L('尚未同步，正在重试','Waiting to sync, retrying'),conflict:L('需要合并更改','Resolve changes')
  }
  return labels[S.disconnected&&S.status==='saving'?'offline':S.status]||''
}

export function historySelection(marks:TypingMarks|undefined,redo:boolean){
  if(marks)return redo?{from:marks.before,to:marks.after}:{from:marks.after,to:marks.before}
}
export function continuedInput(last:TypingMarks|undefined,marks:TypingMarks|undefined,inTime:boolean){
  if(last?.session&&last.session===marks?.session)return true
  if(!inTime)return false
  if(!last||!marks)return true
  const a=last.after,b=marks.before
  return a.page===b.page&&a.bid===b.bid&&a.peek===b.peek&&a.anchor===b.anchor&&a.focus===b.focus
}

function schedule(label?:string){
  workspace.editSerial=++serial
  reason=label||title(editing())
  if(paused)return
  setStatus('saving')
  clearTimeout(saveTimer)
  saveTimer=setTimeout(flush,440)
  clearTimeout(backupTimer)
  if(S.doc&&Object.keys(S.doc.pages).length<=1000)backupTimer=setTimeout(keepDraft,100)
}
function keepDraft(){
  const {store,doc}=S
  if(!changed()||!doc||!store||S.team||lifetime.signal.aborted||Object.keys(doc.pages).length>1000)return
  store.draft({base:S.rev,doc,label:reason}).catch(()=>{})
}

type EditScope='page'|'workspace'|'loaded'|{create:string|readonly string[]}
export function change(label:string|undefined,fn:()=>void,refresh:Refresh=true,p:Page|null|undefined=editing(),
                       group='',scope:EditScope='workspace',marks?:TypingMarks){
  return applyChange(label,fn,refresh,p,group,scope,marks)
}
// Only for operations that update an existing page in place and paint their
// own changes. A normal 'page' hint still keeps its existing offline history.
export function changeSinglePage(p:Page,fn:()=>void,marks?:TypingMarks){
  return applyChange(title(p),fn,false,p,'','single-page',marks)
}
function applyChange(label:string|undefined,fn:()=>void,refresh:Refresh,p:Page|null|undefined,
                     group:string,scope:EditScope|'single-page',marks?:TypingMarks,rollback?:()=>void,typed?:TypedValue){
  const {doc,team}=S
  if(!doc||team?.ended||(p&&doc.pages[p.id]!==p))return
  const single=scope==='single-page'&&p&&!p.database
  if(scope==='single-page')scope='page'
  const dbId=p?.db
  if(dbId&&p&&(!refresh||typeof refresh!=='object'||refresh.kind!=='cell')){
    const apply=fn,priorTitle=p.title
    fn=()=>{
      apply()
      if(p.title!==priorTitle)invalidateDB(doc.dbs[dbId],doc)
    }
  }
  if(team)return team.change(label||title(p),fn,refresh,p,group,scope,marks,typed)
  if(paused||lifetime.signal.aborted)return
  const hint=single?{pages:[p]}:editHint(refresh,p)
  const now=Date.now(),prior=undoStack.at(-1)
  const continuing=!!(prior&&group&&group===groupKey&&continuedInput(prior.marks,marks,now-groupTime<=1000))
  // A failed continuation rolls back only this edit. Do not pop a user's
  // previous input or invalidate their redo history before the edit succeeds.
  const undoHint=single ? hint : continuing && p && !p.database && scope==='page' ? {pages:[p]}
    : hint && Object.keys(doc.pages).length>400 ? hint : null
  // Only a known single-field continuation can undo its own mutation. The
  // first edit still captures the group's full history and cursor selection.
  const before=continuing&&rollback?rollback:snapshotFor(doc,undoHint,{page:S.pageId,peek:S.peekId,marks})
  if(!hint)materializeBase()
  const commitTrack=journal.stage(doc,S.base,hint)
  try{fn()}catch(err){
    if(typeof before==='function')before()
    else if(before.delta)replayDelta(doc,before.delta)
    else workspace.doc=JSON.parse(before.snapshot)
    S.render();fail(err);console.error(err);return
  }
  // Only changeSinglePage guarantees the entire write set. A database
  // refresh hint may omit a new or modified page that storage must detect.
  if(single&&typeof before!=='function'&&before.delta&&same(before.delta.pages[p.id],doc.pages[p.id]))return
  commitTrack()
  if(continuing&&prior){
    if(prior.marks&&marks)prior.marks={...marks,before:prior.marks.before}
  }else if(typeof before!=='function'){
    undoStack.push(single?{...before,singlePage:true}:before)
    const limit=before.delta?60:Math.max(3,Math.min(80,Math.floor(36_000_000/before.snapshot.length)))
    if(undoStack.length>limit)undoStack.splice(0,undoStack.length-limit)
  }
  groupKey=group;groupTime=now;redoStack.length=0
  if(p&&S.doc?.pages[p.id]===p)p.updated=now
  schedule(label)
  if(refresh)S.render(refresh)
}
type TypedValue = {block:Block,html:string}|{title:string}
export function typing(p:Page,key:string,edit:(()=>void)|TypedValue,scope:EditScope='page',marks?:TypingMarks){
  if(typeof edit==='function')return change(title(p),edit,false,p,key,scope,marks)
  if('block' in edit){
    const {block,html}=edit,previous=block.html
    return applyChange(title(p),()=>{block.html=html},false,p,key,scope,marks,()=>{
      if(previous===undefined)delete block.html
      else block.html=previous
    },edit)
  }
  const previous=p.title
  applyChange(title(p),()=>{p.title=edit.title},false,p,key,scope,marks,()=>{p.title=previous},edit)
}

export function finishUpload(id:string,result:UploadResult){
  if(!S.doc||S.team?.ended||(!S.team&&lifetime.signal.aborted))return []
  finishedUploads.set(id,result)
  if(paused)return []
  if(!S.team&&baseShallow&&findUploads(S.doc,true).some(x=>x.b.upload.id===id))materializeBase()
  const updated=applyUploads(S.doc,new Map([[id,result]]))
  // Use one completion time for the live page and both sides of history.
  // An undone insertion can still carry a pending upload in its redo entry.
  const stamp=Date.now()
  for(const {p} of updated)p.updated=stamp
  if(S.team)S.team.uploaded(id,result,stamp,updated.length>0)
  else if(updated.length){
    journal.track(S.doc,S.base,null)
    schedule(L('上传附件','Upload attachment'))
  }
  return updated
}
export const canUndo=()=>S.team?S.team.canUndo(false):undoStack.length>0
export const canRedo=()=>S.team?S.team.canUndo(true):redoStack.length>0
export function undo(redo=false,keyboard=false){
  if(S.team)return S.team.undo(redo,keyboard)
  const {doc,pageId,peekId}=S
  if(!doc||paused||lifetime.signal.aborted)return
  dismiss()
  const from=redo?redoStack:undoStack,to=redo?undoStack:redoStack
  const saved=from.at(-1)
  if(!saved)return
  const owner=peekId||pageId
  const prior=saved.singlePage&&saved.delta&&owner&&saved.page===pageId&&saved.peek===peekId&&
    saved.delta.pages[owner]&&Object.keys(saved.delta.pages).length===1&&!Object.keys(saved.delta.dbs).length
    ?doc.pages[owner]:undefined
  let restored=doc
  if(saved.delta){
    const delta=journal.invert(doc,S.base,saved.delta)
    to.push({delta,page:pageId,peek:peekId,marks:saved.marks,singlePage:saved.singlePage})
    replayDelta(doc,saved.delta)
  }else{
    restored=JSON.parse(saved.snapshot)
    if(keyboard&&!redo&&!peekId&&pageId&&page()?.parent&&!restored.pages[pageId])return
    materializeBase()
    journal.track(doc,S.base,null)
    to.push(snapshotFor(doc,null,{page:pageId,peek:peekId,marks:saved.marks}))
    workspace.doc=restored
  }
  from.pop()
  if(finishedUploads.size){
    if(saved.delta){
      const scoped:Record<string,Page>={}
      for(const id of Object.keys(saved.delta.pages))if(restored.pages[id])scoped[id]=restored.pages[id]
      applyUploads({pages:scoped},finishedUploads)
    }else applyUploads(restored,finishedUploads)
  }
  const destination=saved.page && !trashed(restored,restored.pages[saved.page]) ? saved.page : pageId
  // A replay in the same mounted document must not clear a neighboring
  // table's selection, or reset a preview's filter and background view.
  const keepView=prior&&owner&&destination===pageId&&(peekId||!S.expanded&&!S.drag)&&
    !trashed(restored,restored.pages[owner])
  if(!keepView){
    activatePage(destination)
    if(saved.peek && !trashed(restored,restored.pages[saved.peek]))setPeek(saved.peek)
  }
  groupKey=''
  const active=page()
  if(active&&!keepView)history.replaceState(null,'',locationFor(active))
  schedule(redo?L('重做','Redo'):L('撤销','Undo'))
  const selection=historySelection(saved.marks,redo)
  if(prior)S.render('history',selection,prior)
  else S.render('history',selection)
}

function acknowledged(result:CommitResult){
  if(result.conflict||typeof result.rev!=='number'||!Number.isSafeInteger(result.rev)||result.rev<0)
    throw Error('Invalid commit revision')
  return result.rev
}

async function conflict(store:NotebookStore,owner:()=>boolean){
  const head=await store.load()
  if(!owner())return
  const theirs=head.doc
  if(!theirs||!S.doc||!S.base)throw Error('无法读取最新版本')
  const mine=clone(S.doc)
  const merged=mergeChanges(S.base,mine,theirs)
  const install=(result:NotebookDoc)=>{
    workspace.doc=result
    workspace.rev=head.rev
    setBaseDoc(theirs)
    journal=new LocalChanges()
    resetPageView(false)
  }
  if(!merged.conflicts.length){
    install(merged.doc)
    applyUploads(merged.doc,finishedUploads)
    journal.track(merged.doc,S.base,null)
    clearHistory()
    S.render()
    schedule(L('合并改动','Merged changes'))
    return
  }
  paused=true
  setStatus('conflict')
  await store.draft({base:S.rev,doc:mine,label:reason}).catch(()=>{})
  if(!owner())return
  const choose=async (action:'mine'|'theirs'|'export')=>{
    if(!owner()||!paused)return
    if(action==='export'){await exportAll(mine);return}
    const resolved=action==='mine'?merged.doc:clone(theirs)
    install(resolved)
    paused=false
    let dropDraft=false
    if(action==='mine'){
      journal.track(resolved,S.base,null)
      schedule(L('处理版本冲突','Resolved conflict'))
    }else{
      storedSerial=serial
      setStatus('saved')
      dropDraft=true
    }
    if(applyUploads(resolved,finishedUploads).length){
      journal.track(resolved,S.base,null)
      schedule(L('上传附件','Upload attachment'))
      dropDraft=false
    }
    clearHistory()
    closeModal();S.render()
    if(dropDraft)await store.draft(null).catch(fail)
  }
  modal([div('modal-head',h('h2','',L('同一处内容在别处被修改','This content also changed elsewhere'))),
    div('modal-body',L('请选择保留哪个版本。可以先下载当前草稿，另一个版本仍可在历史记录中找到。','Choose a version to keep. Download a draft first if needed.'),
      div('spacer'),item('download',L('导出我的草稿','Export my draft'),()=>choose('export').catch(fail)),
      item('history',L('使用最新保存的版本','Use latest saved version'),()=>choose('theirs')),
      item('edit',L('冲突处保留我的修改','Keep my edits for conflicting fields'),()=>choose('mine')))],
      {width:470,strict:true,cls:'strict'})
}

export async function flush():Promise<void>{
  if(S.team)return S.team.flush()
  clearTimeout(saveTimer)
  const {doc,store,rev,base}=S
  if(!store||!doc||!changed()||paused)return
  const owner=localOwner(store)
  if(saving){
    await saving
    if(owner()&&changed()&&!paused&&S.status!=='offline')await flush()
    return
  }
  const target=serial,batch=journal
  const {snapshot,hint}=batch.prepare(doc,store.private)
  journal=new LocalChanges()
  const write=async ()=>{
    try{
      const result=await store.commit(rev,snapshot,reason,base,hint)
      if(!owner())return
      if(result.conflict){
        journal.retryAfter(batch)
        await conflict(store,owner)
        return
      }
      workspace.rev=acknowledged(result)
      if(result.recoveredBase)setBaseDoc(result.recoveredBase,true)
      else if(hint&&S.base&&S.base.pages!==S.doc?.pages)confirmDelta(S.base,hint)
      else if(!hint)setBaseDoc(snapshot,true)
      storedSerial=target
      retryDelay=1600
      connectionStatus(true)
      if(!changed()){
        setStatus('saved')
        store.draft(null).catch(()=>{})
      }
    }catch(err){
      if(!owner())return
      journal.retryAfter(batch)
      setStatus('offline',err instanceof Error?err.message:String(err))
      keepDraft()
      clearTimeout(saveTimer)
      saveTimer=setTimeout(flush,retryDelay)
      retryDelay=Math.min(retryDelay*2,22000)
    }
  }
  const task=write()
  saving=task
  try{await task}finally{
    if(saving===task)saving=null
    if(owner()&&changed()&&S.status==='saving'){
      clearTimeout(saveTimer)
      saveTimer=setTimeout(flush,180)
    }
  }
}
function clearHistory(){
  undoStack.length=0;redoStack.length=0;groupKey='';S.cell=null;S.rows.clear()
  if(!paused)finishedUploads.clear()
}
function canReload() {
  return !S.team && S.store && S.doc && !document.hidden && !changed() && !saving && !paused &&
    !S.uploads && !isModal() && !hasPop() &&
    !document.activeElement?.matches('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]') &&
    ![...document.querySelectorAll<HTMLMediaElement>('video,audio')].some(e=>!e.paused)
}

async function checkOtherTab(){
  if(checking||!canReload())return
  const {store,rev}=S
  if(!store)return
  const valid=currentView()
  const current=()=>valid()&&canReload()
  const token=++checkSeq
  checking=token
  try{
    if(S.disconnected&&!await checkConnection())return
    if(!current())return
    const latest=await store.revision()
    if(!current())return
    if(!Number.isSafeInteger(latest)||latest<0)throw Error('Invalid revision')
    connectionStatus(true)
    if(latest<=rev)return
    const head=await store.load()
    if(!current()||!head?.doc||!Number.isSafeInteger(head.rev)||head.rev<latest)return
    workspace.doc=validateDoc(head.doc)
    workspace.rev=head.rev
    setBaseDoc(workspace.doc)
    journal=new LocalChanges()
    resetPageView(false)
    clearHistory();S.render();toast(L('已载入其他窗口的修改','Loaded changes from another window'))
  }catch{if(current())connectionStatus(false)}finally{if(checking===token)checking=0}
}

function disposeLocal(){
  lifetime.abort()
  clearTimeout(saveTimer)
  clearTimeout(backupTimer)
  probe=undefined
  checking=0
}
function watchLocal(store:NotebookStore){
  const {signal}=lifetime
  const owner=localOwner(store)
  const run=(fn:()=>void)=>()=>{if(owner())fn()}
  if(store.config.authenticated){
    if('BroadcastChannel' in window){
      const channel=new BroadcastChannel('inkstone-logout')
      channel.onmessage=run(()=>{if(!changed()&&!S.uploads)location.replace('/')})
      signal.addEventListener('abort',()=>channel.close?.(),{once:true})
    }
    window.addEventListener('pageshow',e=>{if(owner()&&e.persisted)location.reload()},{signal})
    document.addEventListener('ink:login-required',run(()=>{
      if(!changed()&&!S.uploads)location.reload()
      else toast(L('登录已过期，请在新标签页重新登录','Sign in again in another tab'),L('登录','Sign in'),run(()=>window.open('/','_blank','noopener')),10000)
    }),{signal})
  }
  window.addEventListener('beforeunload',e=>{
    if(!owner())return
    if($('#pop .cell-input')||$('#pop .date-pop'))dismiss()
    if(changed()||S.uploads){keepDraft();void flush();e.preventDefault();e.returnValue=''}
  },{signal})
  window.addEventListener('pagehide',run(()=>{keepDraft();void flush()}),{signal})
  window.addEventListener('online',run(()=>{void checkConnection();void flush()}),{signal})
  document.addEventListener('visibilitychange',run(()=>document.hidden?flush():checkOtherTab()),{signal})
  window.addEventListener('focus',run(checkOtherTab),{signal})
  const interval=setInterval(run(checkOtherTab),12000)
  signal.addEventListener('abort',()=>clearInterval(interval),{once:true})
}

export async function initialize(){
  if(S.team)return S.team.initialize()
  if(changed()||saving)throw Error(L('尚有未保存的修改','Unsaved changes'))
  disposeLocal()
  lifetime=new AbortController()
  const {signal}=lifetime
  window.addEventListener('bl:end',disposeLocal,{once:true,signal})
  const store=await NotebookStore.open()
  if(signal.aborted||S.team)return
  workspace.store=store
  const owner=localOwner(store)
  let head=await store.load()
  if(!owner())return
  if(!head.doc){
    const sample=exampleWorkspace()
    const saved=await store.commit(0,sample,L('初始工作区','Initial workspace'))
    if(!owner())return
    head=saved.conflict?await store.load():{doc:sample,rev:acknowledged(saved)}
  }
  if(!owner())return
  workspace.doc=validateDoc(head.doc)
  setBaseDoc(workspace.doc)
  workspace.rev=head.rev
  journal=new LocalChanges()
  paused=false
  workspace.disconnected=false
  clearHistory()
  setStatus('saved')
  watchLocal(store)
  const valid=currentView()
  const rawDrafts=await store.drafts().catch(()=>[])
  if(!valid())return
  const drafts=rawDrafts.filter(x=>!same(x.doc,S.doc))
  if(drafts.length){
    const timer=setTimeout(()=>{
      if(owner()&&!changed())toast(L('发现尚未同步的草稿','Unsynced drafts found'),L('查看','Review'),showHistory,9000)
    },700)
    signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
  }
}

export async function exportAll(doc=S.doc){
  const {store,team}=S
  const {signal}=lifetime
  if(!store||!doc||team?.ended||(!team&&signal.aborted))return
  const valid=currentView()
  const ready=team?.waitForPages?.()
  if(ready){
    toast(L('正在读取备份所需的页面…','Loading all pages for backup…'))
    if(!await ready||!valid()||team?.waitForPages?.())
      return toast(L('内容已变化或未加载完，请重新备份','Content changed or is unavailable. Back up again.'))
  }
  const result=await store.backup(clone(doc),(n,total)=>{
    if(valid())toast(L('正在打包附件 ','Packing files ')+(n+1)+' / '+total)
  })
  if(S.store!==store||S.team!==team||team?.ended||(!team&&signal.aborted))return
  if(team&&!valid())return toast(L('权限或内容已变化，请重新导出','Access or content changed, please export again'))
  download(result,activeWorkspaceName(doc)+'-'+new Date().toISOString().slice(0,10)+'.ink')
  toast(L('备份已导出，包含页面和附件','Exported pages and media'))
}
export function replaceWorkspace(input:unknown,label?:string){
  const doc=validateDoc(input)
  if(S.team)return S.team.importCopy(doc)
  if(paused)return
  validateLocalDoc(doc)
  dismiss();closeModal()
  change(label,()=>{
    workspace.doc=clone(doc)
    const keep=S.pageId&&!trashed(doc,doc.pages[S.pageId])?S.pageId:null
    activatePage(keep||doc.home||pages(doc,false)[0]?.id||null)
  },true,null)
  const active=page()
  if(active)history.replaceState(null,'',locationFor(active))
  void flush()
}
let historyRequest=0
export async function showHistory(){
  const {team,store}=S
  if(team)return canManagePage(editing())?team.history(editing()):undefined
  if(!store)return
  const owner=localOwner(store),generation=viewGeneration,token=++historyRequest
  const current=()=>owner()&&viewGeneration===generation&&token===historyRequest
  const opening=$('#dialog .modal')
  const available=()=>{
    const dialog=$('#dialog .modal')
    return current()&&(!dialog||dialog===opening)
  }
  try{
    await flush()
    if(!available()||paused)return
    const valid=currentView()
    const list=await store.history()
    if(!available()||!valid())return
    const rawDrafts=await store.drafts()
    if(!available()||!valid())return
    const drafts=rawDrafts.filter(d=>!same(d.doc,S.doc))
    let request=0,browsing=true
    const preview=async (m:VersionEntry|DraftEntry)=>{
      if(!browsing||!current()||!valid())return
      const id=++request
      const selected=()=>browsing&&current()&&valid()&&id===request
      let doc:NotebookDoc|null
      try{doc='doc' in m?m.doc:(await store.load(m.rev)).doc}
      catch(error){if(selected())fail(error);return}
      if(!selected())return
      if(!doc)throw Error(L('无法读取此版本','Version unavailable'))
      if('tab' in m)validateLocalDoc(doc)
      const items=pages(doc,false)
      let open=true
      const run=async ()=>{
        if(!open||!current()||!valid()||id!==request)return toast(L('工作区已变化，请重新打开历史版本','Workspace changed, reopen history'))
        const before=S.rev
        replaceWorkspace(doc,L('恢复版本','Restored version'))
        if(!('tab' in m))return
        const restored=S.doc,target=serial
        await flush()
        if(owner()&&S.doc===restored&&serial===target&&storedSerial===target&&S.status==='saved'&&S.rev>before)
          await store.draft(null,m.tab,m)
      }
      modal([modalHead(L('恢复整个工作区','Restore entire workspace')),
        div('modal-body',prettyTime('edited' in m?m.edited:m.time,true)+' · '+items.length+L(' 个页面',' pages'),
          div('preview-history',items.slice(0,12).map(p=>div('preview-item',p.icon||'　',title(p)))),
          L('此操作会替换当前工作区。还原前的内容仍可在历史版本中找到。','This replaces the workspace. The prior version remains in history.')),
        div('modal-foot',btn('back',L('返回','Back'),showHistory),btn('download',L('导出','Export'),()=>exportAll(doc).catch(fail),'btn border'),btn(null,L('恢复','Restore'),()=>run().catch(fail),'btn primary'))],{width:510,close:()=>{open=false}})
    }
    modal([modalHead(L('工作区历史版本','Version history')),div('modal-body stack',
      drafts.length?label(L('未同步的草稿','Unsynced drafts')):null,
      drafts.map(d=>item('edit',d.label||L('草稿','Draft'),()=>preview(d).catch(fail),prettyTime(d.time,true))),
      label(L('自动保存的版本','Saved versions')),
      list.map(m=>item(m.rev===S.rev?'check':'history',m.label||'#'+m.rev,()=>preview(m).catch(fail),prettyTime(m.edited,true)+' · v'+m.rev)))],{width:520,close:()=>{browsing=false}})
  }catch(err){if(available())fail(err)}
}
