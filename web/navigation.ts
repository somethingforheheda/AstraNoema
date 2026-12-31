import {S,copyAccess,activeWorkspaceName,hasPageAccess,viewOwner,afterPageSave,setPeek,change,undo,canUndo,canRedo,title,editing,page,pageURL,canManagePage,canEditStructure,canDescribeDatabase,showHistory,exportAll,flush,statusText,checkConnection} from './state.js'
import {displayPlain,pageHistory} from './history.js'
import {collectionSection,currentCollection,watchCollection} from './collections.js'
import {collectionFilter} from './collection-rules.js'
import type {CollectionRule} from './collection-schema.js'
import {phraseWeight,matchWeight} from './search-rank.js'
import {pageFontPicker} from './font-picker.js'
import {changePageAppearance} from './blocks.js'
import {skinPicker} from './skin.js'
import {recentTracker,moveRecent} from './recents.js'
import {windowTitle,pages,ancestors,children,orderChildren,trashed,referencedTables,blockingDatabase,trashPage,restoreParent,restorePage,restoreDatabase,purgePage,purgeDatabase,movePage,copyPage,moveTo,invalidateDB,newPage,block,createDB,dayKey,pageSearchText,searchTarget} from './model.js'
import {$,$$,h,div,span,btn,ib,grow,line,icon,pageIcon,tip,toggle,input,select,item,label,note,L,pref,preferences,pop,submenu,closeFlyout,dismiss,toast,fail,modal,modalHead,closeModal,confirmAction,promptText,copyText,dragResize,prettyTime,stop,pos,append,isComposingInput,captureFocusHint,restoreFocus,isFocusableVisible,rebindMenuIn,menuAnchoredIn} from './ui.js'
import {AdaptiveVirtualizer,toVisualTop} from './db-virtual.js'

import {setupSideMotion,slideSidebar,pulse,flashCopied,positions,reorder,motionPreference,reveal,animateUI} from './motion.js'
import type {Column,Database,DeferredHit,NotebookDoc,Page,View} from './types.js'

type MenuAnchor=Element|MouseEvent|Pick<DOMRect,'top'|'left'|'right'|'bottom'|'height'|'width'>
type SearchOptions={
  title?:string,library?:boolean,kind?:string,root?:boolean,stack?:boolean,collection?:CollectionRule,
  pick?:(page:Page|null)=>void,allow?:(page:Page)=>boolean
}
type SearchEntry={p:Page,score:number,at:number,index:number,weight:number}
const small=()=>matchMedia('(max-width:760px)').matches
function recent():Page[]{
  const doc=S.doc
  if(!doc)return []
  const ids:string[]=pref.recent
  return ids.map(id=>doc.pages[id]).filter(p=>p&&!p.template&&!trashed(doc,p))
}
export const recordVisit=recentTracker(pref,
  (id:string)=>{const cur=page();return S.pageId===id&&!!cur&&!trashed(S.doc,cur)&&!cur.template},
  (id:string,delayed:boolean)=>{
    preferences()
    if(delayed)moveRecent($('#sidebar .recent-pages'),id)
  })
const fav=(p:Page)=>S.doc?.favorites.includes(p.id)
function favorite(p:Page){
  const adding=!fav(p)
  change(title(p),()=>{
    if(!S.doc)return
    if(!adding)S.doc.favorites=S.doc.favorites.filter(x=>x!==p.id)
    else S.doc.favorites.push(p.id)
  },'nav',null)
  const btnEl=$(S.peekId===p.id?'#peek .favorite-action':'#bar .favorite-action')
  const svg=btnEl?.querySelector('.ic')
  if(adding){
    pulse(svg,true)
    if(btnEl)animateUI(btnEl,[{boxShadow:'0 0 0 0 rgba(232,185,49,.45)'},{boxShadow:'0 0 0 7px rgba(232,185,49,0)'}],340,'ease-out')
  }else if(svg){
    animateUI(svg,[{transform:'scale(.84)'},{transform:'scale(1)'}],180)
  }
}
function newNote(parent:Page|null=null,database=false,kind='',initialTitle=''){
  if(!S.doc||S.team&&!S.team.canNew(parent))return
  const p:Page=newPage(initialTitle,parent?.id||null)
  change(L('新建页面','New page'),()=>{
    if(!S.doc)return
    S.doc.pages[p.id]=p
    if(parent){
      parent.blocks.push(block('page','',{page:p.id}))
      if(!pref.open.includes(parent.id)){pref.open.push(parent.id);preferences()}
    }
    if(database){
      p.database=true;p.full=true
      p.blocks=[createDB(S.doc,p,'')]
    }else{
      if(pref.defaultFull)p.full=true
      if(pref.defaultSmall)p.small=true
    }
    if(kind==='meeting'){
      p.title=dayKey()+' '+L('会议记录','Meeting notes');p.icon='📝'
      p.blocks=[block('h2',L('议题','Agenda')),block('bullet'),block('h2',L('讨论记录','Notes')),block(),block('h2',L('行动项','Action items')),block('todo')]
    }else if(kind==='journal'){
      p.title=dayKey();p.icon='📔'
      p.blocks=[block('h2',L('今天的重点','Focus')),block('todo'),block('h2',L('随想','Thoughts')),block(),block('h2',L('今天的收获','Reflections')),block()]
    }
  },false,parent,'',database?'loaded':{create:p.id})
  if(S.doc.pages[p.id]!==p)return
  S.navigate(p,{focus:true})
  return p
}
// A database is still owned by its host after the source block is removed.
// Show only referrers already visible to this account. The server rechecks
// other accounts' references before it accepts a cascade or permanent purge.
function protectTables(host:Page|null,table:Database|null=null){
  const doc=S.doc
  if(!doc||!host&&!table)return true
  const ids=new Set<string>()
  const kept=referencedTables(doc,host,table,ids)
  if(!kept.length)return false
  const names=kept.map(d=>d.title||L('未命名数据库','Untitled database')).join('、')
  const links=[...ids].map(id=>doc.pages[id]).filter(p=>!trashed(doc,p)&&!p.template)
  const caption=L('数据库仍被引用','Database still in use')
  modal([modalHead(caption),div('modal-body',div('stack',
    note(L('「'+names+'」仍在使用。请先移除关联视图、链接或收藏，再删除。',names+' is still in use. Remove any linked views, links or favorites first.')),
    links.map(p=>item('page',title(p),()=>{
      closeModal()
      const target=S.doc?.pages[p.id]
      if(target&&!trashed(S.doc,target))S.navigate(target)
    })))),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'))],{width:420,title:caption})
  return true
}
function canTrashPage(p:Page){
  return !!p&&!p.locked&&(canManagePage(p)||!!S.team&&!S.team.public&&(p.db||S.team.info.records?.[p.id])&&S.team.canEdit(p))
}
export function trash(p:Page){
  if(!canTrashPage(p)||S.doc?.pages[p.id]!==p||protectTables(p))return
  const parent=p.parent?S.doc.pages[p.parent]:undefined
  const canRestore=canManagePage(p)
  change(L('移到回收站','Move to trash'),()=>{if(S.doc)trashPage(S.doc,p)},false,p)
  if(S.doc?.pages[p.id]!==p||!p.trash)return
  if(S.peekId&&trashed(S.doc,S.doc.pages[S.peekId]))setPeek(null)
  if(trashed(S.doc,page()))S.navigate(!trashed(S.doc,parent)?parent:pages(S.doc,false)[0],{replace:true})
  else S.render()
  const message=L('已移到回收站','Moved to trash')
  if(canRestore)toast(message,L('撤销','Undo'),()=>undo())
  else toast(message)
}
function duplicate(p:Page){
  if(!S.doc)return
  if(S.doc.pages[p.id]!==p||trashed(S.doc,p)){
    return toast(L('页面已变化，请重新选择要复制的页面。','The page changed. Select it again to duplicate it.'))
  }
  if(S.team?.bodyPending){
    const children=new Map<string,string[]>()
    for(const row of Object.values(S.doc.pages)){
      if(!row.parent||row.trash)continue
      let items=children.get(row.parent)
      if(!items)children.set(row.parent,items=[])
      items.push(row.id)
    }
    const branch=new Set([p.id])
    for(const id of branch)for(const child of children.get(id)||[])branch.add(child)
    if(p.parent)branch.add(p.parent)
    const pending=Array.from(branch).filter(id=>S.team?.bodyPending?.(id))
    if(pending.length){
      const current=viewOwner(),rev=S.rev,serial=S.editSerial
      void S.team.waitForPages?.(pending)?.then(ok=>{
        if(!current())return
        if(ok&&S.rev===rev&&S.editSerial===serial&&S.doc?.pages[p.id]===p&&
           pending.every(id=>!S.team?.bodyPending?.(id)))duplicate(p)
        else toast(L('页面已变化或未完全载入，请重新选择','Page changed or could not load. Select it again.'))
      }).catch(fail)
      return
    }
  }
  // A record belongs to its source database even when the detail page
  // was opened directly. Subitems keep their original record parent.
  if(p.db){
    const {doc,team}=S
    const db=doc.dbs[p.db],source=db&&doc.pages[db.page],parent=p.parent?doc.pages[p.parent]:null
    const role=team?.info.dbRoles[p.db]??(team&&(team.public||S.base?.dbs[p.db])?0:5)
    if(!db||!source||!parent||db.trash||trashed(doc,source)||role<(p.template?4:3)||team?.public||
        !(p.template?db.templates:db.order).includes(p.id)||
        db.locked&&(!team||role<5)||source.locked&&(!team||team.role(source)>=4||team.info.pageLocks?.[source.id])||
        parent!==source&&(parent.db!==db.id||parent.locked||team&&team.role(parent)<3)){
      return toast(L('数据库或父项目已锁定，或当前权限不允许创建副本。','Check the database, parent item and your permissions before duplicating.'))
    }
    let created=''
    change(L('创建副本','Duplicate'),()=>{
      const next=copyPage(doc,p,{title:title(p)+L(' 副本',' copy'),locked:false},true,copyAccess())
      created=next.id
      if(!next.template)moveTo(db.order,next.id,p.id,true)
      invalidateDB(db,doc)
    },'db:'+db.id,null,'','loaded')
    if(created)afterPageSave(created,entry=>entry.db===db.id&&entry.parent===parent.id,entry=>S.navigate(entry))
    return
  }
  const rawParent=p.parent?S.doc.pages[p.parent]:null
  const canPlaceInParent=!!rawParent&&!rawParent.locked&&!rawParent.database&&canEditStructure(rawParent)&&(!S.team||S.team.canEdit(rawParent))
  const targetParent=canPlaceInParent?rawParent:null
  if(S.team&&!S.team.canNew(targetParent))return
  let copy:Page|undefined
  change(L('创建副本','Duplicate'),()=>{
    if(!S.doc)return
    const next:Page=copyPage(S.doc,p,{title:title(p)+L(' 副本',' copy'),locked:false,...(targetParent?{}:{parent:null})},true,copyAccess())
    copy=next
    if(targetParent){
      const blocks=targetParent.blocks
      const idx=blocks.findIndex(b=>b.page===p.id)
      blocks.splice(idx<0?blocks.length:idx+1,0,block('page','',{page:next.id}))
    }
  },false,null,'','loaded')
  if(copy)S.navigate(copy)
}
function movablePage(p:Page){
  if(!p||p.db||p.trash||p.locked||S.doc?.pages[p.id]!==p)return false
  const old=p.parent?S.doc.pages[p.parent]:null
  return !old?.locked&&(!S.team||(!S.team.public&&S.team.canEdit(p)&&(!old||S.team.canEdit(old)&&canEditStructure(old))))
}
export function pageDropMode(r:Pick<DOMRect,'top'|'bottom'|'height'>,y:number,canNest:boolean){
  if(!canNest)return y-r.top<r.height/2?'before':'after'
  return y-r.top<7?'before':r.bottom-y<7?'after':'over'
}
export function canPlacePage(p:Page,dest:Page|null){
  if(!movablePage(p))return false
  if(S.team&&(p.parent||null)!==(dest?.id||null)&&S.team.role(p)<5)return false
  if(!dest)return !S.team||S.team.info.canCreate
  return dest===S.doc?.pages[dest.id]&&!dest.locked&&!dest.database&&!trashed(S.doc,dest)
    &&canEditStructure(dest)&&(!S.team||S.team.canEdit(dest))&&!ancestors(S.doc,dest.id).some(a=>a.id===p.id)
}
function chooseParent(p:Page){
  if(!movablePage(p))return
  S.pickPage?.(L('移动到','Move to'),(dest:Page|null)=>{
    if(!canPlacePage(p,dest))return
    change(L('移动页面','Move page'),()=>{if(S.doc)movePage(S.doc,p,dest?.id||null)},true,p)
  },(dest:Page|null)=>canPlacePage(p,dest),!S.team||S.team.info.canCreate)
}
function rename(p:Page,anchor?:MenuAnchor|null){
  const original=p.title||'',name=L('重命名','Rename')
  function save(v:string){
    if(v.trim()===original)return
    const current=S.doc?.pages[p.id]
    if(!current||trashed(S.doc,current)||current.locked||(S.team&&!S.team.canEdit(current)))return
    if((current.title||'')!==original)return toast(L('标题已更新，请重新命名','Title changed. Rename again.'))
    change(title(current),()=>{
      current.title=v.trim()
      const id=current.blocks[0]?.db,db=current.database&&!S.team?.public&&id&&S.doc?.dbs[id]
      if(db&&db.page===current.id&&canDescribeDatabase(current,db))db.title=current.title
    },true,current)
  }
  if(!anchor)return promptText(name,original,save)
  const field=input(original,name,null,{autocomplete:'off',onkeydown:(e:KeyboardEvent)=>{
    if(e.key==='Enter'){stop(e);dismiss('save')}
  }})
  pop(anchor,[pageIcon(p,18),field,ib('check',L('完成','Done'),()=>dismiss('save'))],{
    cls:'side-rename',width:320,focus:field,select:true,arrows:false,
    close:(reason:string)=>{if(reason==='save'||reason==='outside')save(field.value)}
  })
}
function editedTime(stamp:number){
  if(!stamp)return ''
  const minutes=Math.max(0,Math.floor((Date.now()-stamp)/60000))
  const relative=new Intl.RelativeTimeFormat(L('zh-CN','en-US'),{numeric:'auto'})
  if(minutes<1)return L('刚刚','just now')
  if(minutes<60)return relative.format(-minutes,'minute')
  if(minutes<1440)return relative.format(-Math.floor(minutes/60),'hour')
  if(minutes<10080)return relative.format(-Math.floor(minutes/1440),'day')
  return prettyTime(stamp)
}
function* menuText(p:Page){
  for(const b of p.blocks){
    if(b.html)yield displayPlain(b.html)
    if(b.caption)yield b.caption
    for(const row of b.cells||[])for(const value of row)if(value)yield displayPlain(value)
  }
}
function pageMenuMeta(p:Page){
  const last=div('page-menu-date',prettyTime(p.updated,true))
  const summary=span('meta',L('正在统计字数…','Counting characters…'))
  const footer=div('page-menu-meta',span('meta',L('上次编辑日期','Last edited')),
    last,summary)
  const current=viewOwner()
  function update(page:Page){
    if(S.team?.bodyPending?.(page.id)){
      summary.textContent=L('正文尚未载入','Content not loaded')
      return
    }
    const parts=menuText(page),stamp=page.updated,serial=S.editSerial
    let count=0
    function step(){
      const until=performance.now()+3
      do{
        const next=parts.next()
        if(next.done){
          summary.textContent=L('正文 ','Content: ')+count+L(' 字',' characters')
          return
        }
        const compact=next.value.replace(/\s/g,'')
        count+=/[\ud800-\udbff]/.test(compact)?Array.from(compact).length:compact.length
      }while(performance.now()<until)
      requestAnimationFrame(()=>{
        const live=S.doc?.pages[page.id]
        if(!current()||!summary.closest('#pop')||!live||!hasPageAccess(live))return
        if(page===live&&stamp===live.updated&&serial===S.editSerial)step()
        else update(live)
      })
    }
    step()
  }
  update(p)
  if(S.team?.lastEdit)void S.team.lastEdit(p).then((edit:{name?:string,stamp?:number}|null|undefined)=>{
    if(edit?.name&&last.closest('#pop'))last.textContent=edit.name+' · '+prettyTime(edit.stamp||p.updated,true)
  })
  return footer
}
function pageMenu(p:Page,target:MenuAnchor,short=false){
  const footer=pageMenuMeta(p)
  if(S.team?.restrictedMenu(p,target,footer))return
  const r=pos(target)
  const locked=!!p.locked
  const fonts=!short&&!p.database&&!locked?pageFontPicker(p):null
  const actions=(nodes:unknown[])=>nodes.flat(Infinity).filter((n):n is HTMLElement=>n instanceof HTMLElement&&!n.matches('.line'))
  const rowAnchor=()=>{
    const opener=target instanceof MouseEvent?target.target:target
    return opener instanceof Element?opener.closest('.side-page')||r:r
  }
  const renameItems=locked?[]:[item('pen',L('重命名','Rename'),()=>rename(p,short?rowAnchor():null)),item('smile',L('更换图标','Change icon'),()=>S.emoji(p,r))]
  const appearance=actions([fonts?[fonts.row,toggle(L('小号文本','Small text'),p.small,(v:boolean)=>changePageAppearance(p,()=>{p.small=v}),'paragraph'),
      toggle(L('全宽','Full width'),p.full,(v:boolean)=>changePageAppearance(p,()=>{p.full=v}),'maximize'),
      toggle(L('模板排版','Template layout'),p.showcase,(v:boolean)=>change(title(p),()=>p.showcase=v,true,p,'','page'),'gallery')]:null,!short?renameItems:null])
  const ai=short?[]:actions([S.team?.ai.pageItems(p)])
  const collaboration=actions([S.team?.pageItems(p,true)])
  const common=actions([
    item('link',L('复制链接','Copy link'),()=>copyText(pageURL(p)),'⌘ ⇧ L'),
    !short?item('code',L('复制页面内容','Copy page content'),()=>S.copyMarkdown?.(p),'Markdown'):null,
    short?renameItems:null,
    item('duplicate',L('创建副本','Duplicate'),()=>duplicate(p)),
    movablePage(p)&&(!S.team||S.team.role(p)>=5)?item('corner',L('移动到','Move to'),()=>chooseParent(p)):null,
    canManagePage(p)?item('history',L('版本历史','Version history'),()=>{if(S.doc?.pages[p.id]===p&&canManagePage(p))return S.team?S.team.history(p):pageHistory(p)}):null
  ])
  const management=actions([
    !short?item('upload',L('导入','Import'),()=>S.importFiles?.(p)):null,
    item('download',L('导出页面','Export page'),()=>S.export(p)),
    canManagePage(p)?toggle(L('锁定页面','Lock page'),locked,(v:boolean)=>{
      dismiss()
      if(S.doc?.pages[p.id]===p&&canManagePage(p))change(title(p),()=>p.locked=v,true,p,'','page')
    },'lock'):null,
    canTrashPage(p)?item('trash',L('移到回收站','Move to trash'),()=>trash(p),null,'danger'):null
  ])
  const allowUndo=(redo:boolean)=>!locked&&(!S.team||S.team.canEdit(p))||S.team?.canReplayRecords(p,redo)
  const other=actions([
    !short?item('monitor',L('打印或另存为 PDF','Print or save as PDF'),()=>window.print()):null,
    item('star',fav(p)?L('取消收藏','Remove from favorites'):L('添加到收藏','Add to favorites'),()=>favorite(p)),
    !p.db&&S.doc?.home!==p.id?item('home',L('设为主页','Set as home'),()=>change(title(p),()=>{if(S.doc)S.doc.home=p.id},'nav',null)):null,
    !short&&S.store?.private?item('id',L('复制页面 ID','Copy page ID'),()=>copyText(p.id)):null,
    !short&&matchMedia('(max-width:680px)').matches?S.mobilePageActions?.(p,r):null,
    !short?[item('undo',L('撤销','Undo'),()=>undo(false,!!S.team),'⌘ Z',allowUndo(false)&&canUndo()?'':'unavailable'),item('redo',L('重做','Redo'),()=>undo(true,!!S.team),'⌘ ⇧ Z',allowUndo(true)&&canRedo()?'':'unavailable')]:null
  ])
  const body=div('page-menu-actions')
  const searchable=[...common,...appearance,...ai,...collaboration,...management,...other]
  const searchBox=input('',L('搜索操作…','Search actions…'),draw,{autocomplete:'off'})
  const viewHeight=window.visualViewport?.height||innerHeight
  const compact=viewHeight<600,veryCompact=viewHeight<550
  let menu:{reposition?:()=>void}|undefined
  function draw(){
    fonts?.cancel()
    closeFlyout(false,true)
    body.replaceChildren()
    searchable.forEach(node=>node.classList.remove('current'))
    const query=searchBox.value.trim().toLowerCase()
    if(query){
      const matches=searchable.filter(node=>
        [node.textContent,node.dataset.search,node.getAttribute('aria-label')].join(' ').toLowerCase().includes(query))
      append(body,matches.length?matches:note(L('没有找到操作','No matching actions')))
      $('.item:not(:disabled):not(.unavailable):not([aria-disabled="true"])',body)?.classList.add('current')
    }else{
      append(body,common,
        appearance.length||ai.length?[line(),appearance.length?submenu('type',L('外观和布局','Appearance & layout'),()=>appearance,{onClose:fonts?.cancel}):null,
          ai.length?submenu('bulb',L('与 AI 一起使用','Use with AI'),()=>ai):null]:null,
        collaboration.length&&!veryCompact?[line(),compact?submenu('group',L('协作与通知','Collaboration & alerts'),()=>collaboration):collaboration]:null,
        !veryCompact?[line(),management]:null,
        line(),submenu('more',L('更多','More'),()=>veryCompact?[collaboration.length?[collaboration,line()]:null,management,line(),other]:other))
    }
    menu?.reposition?.()
  }
  draw()
  menu=pop(r,[!short?div('page-menu-search',icon('search',15),searchBox):null,body,line(),footer],
    {align:'right',width:290,cls:'page-menu',sheet:true,focus:!short&&!small()?searchBox:null,close:fonts?.cancel})
}
async function signOut(){
  if(S.team)return S.team.logout()
  try{
    await flush()
    if(S.uploads||S.status!=='saved')return toast(L('请等待笔记和附件保存完成。','Wait for notes and uploads to finish saving.'))
    const response=await fetch('/logout',{method:'POST',headers:{'X-Boundless':'1','Content-Type':'application/json'},body:'{}'})
    if(!response.ok)throw Error(L('未能退出登录','Sign out failed'))
    if('BroadcastChannel' in window)new BroadcastChannel('inkstone-logout').postMessage('logout')
    location.replace('/')
  }catch(error){fail(error)}
}
function workspaceMenu(target:MenuAnchor){
  if(S.team&&!S.team.public&&S.team.workspaceMenu)return S.team.workspaceMenu(target)
  if(!S.store||!S.doc)return
  const r=pos(target)
  pop(r,[
    S.team?.accountItems(),label(activeWorkspaceName()),div('workspace-info',icon(S.store.private?'server':'monitor',20),
      div('stack',span('',S.store.private?L('私有工作区','Private workspace'):L('浏览器工作区','Browser workspace')),
        span('note',S.store.config.authenticated?L('通过 HTTPS 保存到服务器','Saved via HTTPS'):S.store.private?L('通过 SSH 保存到服务器','Saved on the server via SSH'):L('仅保存在此浏览器。清除网站数据前请先导出。','Stored here only. Back up before clearing site data.')))),
    S.store.config.authenticated?item('lock',L('退出登录','Sign out'),signOut):null,
    S.team&&!S.team.admin?null:item('pen',L('工作区名称','Workspace name'),()=>promptText(L('工作区名称','Workspace name'),activeWorkspaceName(),(v:string)=>{if(v.trim())change(v,()=>{if(S.doc)S.doc.name=v.trim()},'nav',null)})),
    line(),label(L('外观','Appearance')),div('choices',...[
      ['sun','light',L('浅色','Light')],['moon','dark',L('深色','Dark')],['monitor','system',L('系统','System')]
    ].map(([ic,mode,txt])=>btn(ic,txt,()=>{pref.theme=mode;preferences();workspaceMenu(r)},'btn '+(pref.theme===mode?'active':'')))),
    skinPicker(pref.lang==='en'),
    toggle(L('减少动态效果','Reduce motion'),!!pref.reduceMotion,(on:boolean)=>{pref.reduceMotion=on;preferences();motionPreference(on)}),
    item('language',L('界面语言','Language'),()=>{pref.lang=pref.lang==='zh'?'en':'zh';preferences();S.render()},L('English','简体中文')),
    line(),item('book',L('模板中心','Templates'),()=>S.templates?.()),
    item('upload',L('导入文件或备份','Import files or backup'),()=>S.importFiles?.(page())),
    item('archive',L('导出 Markdown 和附件','Export Markdown & media'),()=>S.exportReadable?.()),
    item('download',L('导出完整备份','Back up workspace'),()=>exportAll().catch(fail)),
    item('code',L('AI 工具与 Markdown','AI tools & Markdown'),()=>S.aiTools?.(editing())),
    canManagePage(editing())?item('history',L('工作区历史版本','Version history'),showHistory):null,item('trash',L('回收站','Trash'),()=>trashView())
  ],{width:281,above:true,sheet:true})
}
function sidebarMore(target:MenuAnchor){
  const canCreate=!S.team||!!S.team.info?.canCreate
  pop(target,[
    item('library',L('页面库','Library'),()=>search('',{library:true})),
    item('book',L('模板中心','Templates'),()=>S.templates?.()),
    canCreate?item('table',L('新建数据库','New database'),()=>newNote(null,true)):null,
    canCreate?item('upload',L('导入','Import'),()=>S.importFiles?.(page())):null,
    item('download',L('导出完整备份','Back up workspace'),()=>exportAll().catch(fail)),
    item('code',L('AI 工具与 Markdown','AI tools & Markdown'),()=>S.aiTools?.(editing())),
    canManagePage(editing())?item('history',L('历史版本','Version history'),showHistory):null,
    canCreate?item('trash',L('回收站','Trash'),()=>trashView()):null
  ],{above:true})
}
function shortcutHelp(){
  const commands=[
    ['⌘ / Ctrl  K',L('全局搜索','Search workspace')],['⌘ / Ctrl  N',L('新建页面（浏览器可能保留此快捷键）','New page (browser may reserve this shortcut)')],
    ['⌘ / Ctrl  \\',L('显示或收起侧栏','Toggle sidebar')],['⌘ / Ctrl  ,',L('打开设置','Open settings')],['⌘ / Ctrl  Z',L('撤销','Undo')],['⌘ / Ctrl  ⇧ Z',L('重做','Redo')],
    ['⌘ / Ctrl  ⇧ L',L('复制页面链接','Copy link')],['/',L('插入内容块','Insert a block')],['@',L('提及页面','Mention a page')],
    ['#  ##  ###',L('加空格变成三级标题','Space to create headings')],['-   1.   []   >',L('加空格创建列表、待办或折叠块','Space for lists, to-dos or toggles')],
    ['Tab / ⇧ Tab',L('缩进或取消缩进','Indent or outdent')],['⌘ / Ctrl  D',L('复制当前块','Duplicate block')],
    ['⌘ B / I / U / K',L('加粗、斜体、下划线、链接','Bold, italic, underline, link')],
    ['⌘ / Ctrl  ↵',L('切换待办或打开数据库行','Toggle to-do or open row')],['Esc',L('退出编辑、关闭弹窗','Stop editing or close')]
  ]
  modal([modalHead(L('快捷键','Keyboard shortcuts')),div('modal-body',commands.map(([k,v])=>div('shortcut-row',span('',v),h('kbd','',k))))],{width:500})
}
// Trash hints wrap at narrow widths. Keep the rows in normal flow, measuring
// their true heights. A focused action stays mounted when scrolling away.
function trashWindow(list:HTMLElement,total:number,make:(index:number)=>HTMLElement,top:number,refresh:()=>void){
  function item(i:number){
    const row=make(i)
    row.dataset.trashIndex=String(i)
    row.setAttribute('role','listitem')
    row.setAttribute('aria-posinset',String(i+1))
    row.setAttribute('aria-setsize',String(total))
    return row
  }
  list.setAttribute('role','list')
  if(total<=48||typeof ResizeObserver==='undefined'){
    list.replaceChildren(...Array.from({length:total},(_,i)=>item(i)))
    list.scrollTop=top
    return
  }
  const host=div('trash-window'),mounted=new Map<number,HTMLElement>()
  const doc=S.doc,access=S.team?.access
  list.tabIndex=0
  Object.assign(host.style,{display:'grid',gridTemplateColumns:'minmax(0,1fr)',overflowAnchor:'none'})
  const virtual=new AdaptiveVirtualizer(6,12)
  virtual.resetUniform(total,64)
  let frame=0,anchor=0,adjust=0
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{
      frame=0
      if(!host.isConnected)return
      if(doc!==S.doc||access!==S.team?.access)return refresh()
      draw(list.scrollTop+adjust)
    })
  }
  const observer=new ResizeObserver(entries=>{
    for(const entry of entries){
      if(entry.target===list){schedule();continue}
      const row=entry.target as HTMLElement,i=Number(row.dataset.trashIndex)
      const height=entry.borderBoxSize?.[0]?.blockSize||row.offsetHeight
      if(!height||mounted.get(i)!==row)continue
      const {delta,scrollAdjust}=virtual.updateHeight(i,height,anchor)
      if(delta){adjust+=scrollAdjust;schedule()}
    }
  })
  function draw(y:number){
    const height=list.clientHeight||520
    const atEnd=list.scrollTop>0&&list.scrollTop+height>=list.scrollHeight-1
    const active=document.activeElement?.closest<HTMLElement>('[data-trash-index]')
    const pinned=active&&host.contains(active)?[Number(active.dataset.trashIndex)]:undefined
    const view=virtual.computeWindow(y,height,performance.now(),pinned)
    const keep=new Set(view.mountedIndices)
    anchor=view.anchorIndex
    for(const [i,row] of mounted){
      if(keep.has(i))continue
      observer.unobserve(row)
      mounted.delete(i)
      row.remove()
    }
    let next:Element|null=host.firstElementChild,offset=0
    for(const i of view.mountedIndices){
      let row=mounted.get(i)
      if(!row){
        row=item(i)
        mounted.set(i,row)
        host.insertBefore(row,next)
        observer.observe(row)
      }else next=row.nextElementSibling
      const gap=Math.max(0,toVisualTop(virtual.tree.offsetOf(i),y,view.mapping)-offset)
      row.style.marginTop=gap+'px'
      offset+=gap+virtual.tree.get(i)
    }
    host.style.paddingBottom=Math.max(0,view.mapping.virtualHeight-offset)+'px'
    if(atEnd)list.scrollTop=list.scrollHeight
    else if(adjust)list.scrollTop=y
    adjust=0
  }
  draw(top)
  list.replaceChildren(host)
  list.scrollTop=top
  // Native animated End aims at the old estimate. More wrapping during
  // that animation can otherwise leave the last rows off screen.
  function jump(event:KeyboardEvent){
    if(event.defaultPrevented||event.isComposing||event.altKey||event.metaKey||event.ctrlKey||
       event.key!=='Home'&&event.key!=='End')return
    event.preventDefault()
    adjust=0
    list.scrollTop=event.key==='Home'?0:list.scrollHeight
  }
  list.addEventListener('keydown',jump)
  list.addEventListener('scroll',schedule,{passive:true})
  observer.observe(list)
  return ()=>{
    list.removeAttribute('tabindex')
    list.removeEventListener('keydown',jump)
    list.removeEventListener('scroll',schedule)
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}
function trashView(initialQuery = '', initialKind = 'all'){
  const list=div('trash-list')
  list.setAttribute('aria-label',L('回收站','Trash'))
  const current=viewOwner()
  const filters=div('trash-filters')
  const foot=div('modal-foot trash-foot')
  let kind=initialKind
  let release:(()=>void)|undefined,previous=''
  const searchBox=input(initialQuery,L('搜索回收站中的页面或数据库…','Search pages or databases in trash…'),render)
  const canRestore=(p:Page)=>{
    const {doc,team}=S
    if(!p||!doc||doc.pages[p.id]!==p||p.locked)return false
    if(!team)return true
    if(!team.canEdit(p)||team.public||team.ended)return false
    return ancestors(doc,p.id).every(a=>{
      if((a.trash||a.removedAt!=null||a.removedSlot)&&!team.canEdit(a))return false
      const parent=restoreParent(doc,a)
      return !parent||team.canEdit(parent)&&canEditStructure(parent)
    })
  }
  const canClean=(p:Page,column?:Column)=>{
    const {doc,team}=S
    if(!team)return true
    if(!doc||team.ended||team.public||!team.canEdit(p))return false
    if(!column)return canEditStructure(p)
    const db=p.db&&doc.dbs[p.db]
    return !!db&&!db.locked&&!doc.pages[db.page]?.locked&&!team.columnLocked({db},column)
  }
  const canRestoreDb=(db:Database)=>S.doc?.dbs[db.id]===db&&!!db.trash&&!!db.removed&&canRestore(S.doc.pages[db.page])&&
    (!S.team||canEditStructure(S.doc.pages[db.page])&&S.team.info.dbRoles?.[db.id]>=(db.locked?5:4))
  function blockedHint(parent:Database|null|undefined,restorable:boolean){
    if(!parent)return restorable?null:div('trash-meta',L('请先解除锁定或取得相关页面和数据库的编辑权限','Unlock the affected pages or databases, or request edit access.'))
    const name=parent.title||L('未命名数据库','Untitled database')
    return div('trash-meta',L('请先恢复上层数据库「'+name+'」','Restore the parent database “'+name+'” first'))
  }
  const canPurgePage=(p:Page)=>!S.team||!p||!!S.team.info?.owners?.[p.id]
  const canPurgeDb=(db:Database)=>!S.team||S.team.info?.dbRoles?.[db.id]===5
  function originOf(p:Page){
    if(p.db&&S.doc?.dbs[p.db])return L('数据库：','Database: ')+(S.doc?.dbs[p.db].title||L('未命名数据库','Untitled database'))
    if(p.parent&&S.doc?.pages[p.parent])return L('原位置：','From: ')+title(S.doc?.pages[p.parent])
    return L('工作区顶层','Workspace root')
  }
  function dbOriginOf(db:Database){
    const host=S.doc?.pages[db.page]
    return host?L('所在页面：','In page: ')+title(host):L('独立数据库','Database')
  }
  function render(){
    const doc=S.doc
    if(!doc||!current()){
      release?.()
      list.replaceChildren()
      filters.replaceChildren()
      foot.replaceChildren()
      return
    }
    const term=searchBox.value.trim().toLowerCase()
    const key=kind+':'+term,top=previous===key?list.scrollTop:0
    previous=key
    release?.()
    release=undefined
    const allDbs=Object.values(doc.dbs).filter((db):db is Database & {trash:number}=>!!db.trash&&!!db.removed).sort((a,b)=>b.trash-a.trash)
    const allPages=Object.values(doc.pages).filter((p):p is Page & {trash:number}=>!!p.trash&&!(p.db&&doc.dbs[p.db]?.trash)).sort((a,b)=>b.trash-a.trash)
    const totalAll=allDbs.length+allPages.length
    const dbs=allDbs.filter(db=>(db.title||L('数据库','Database')).toLowerCase().includes(term)||dbOriginOf(db).toLowerCase().includes(term))
    const found=allPages.filter(p=>title(p).toLowerCase().includes(term)||originOf(p).toLowerCase().includes(term))
    const showDbs=kind==='pages'?[]:dbs
    const showPages=kind==='dbs'?[]:found

    const filterTabs:readonly [string,string,number][]=[
      ['all',L('全部','All'),allDbs.length+allPages.length],
      ['pages',L('页面','Pages'),allPages.length],
      ['dbs',L('数据库','Databases'),allDbs.length],
    ]
    filters.replaceChildren(...filterTabs.map(([id,txt,n])=>{
      const tab=btn(null,txt+' ('+n+')',()=>{
        kind=id;render()
        $('.active',filters)?.focus({preventScroll:true})
      },'btn small trash-chip'+(kind===id?' active':''))
      tab.setAttribute('aria-pressed',String(kind===id))
      return tab
    }))

    const dbRow=(db:typeof showDbs[number])=>{
      const host=doc.pages[db.page]
      const parentTable=blockingDatabase(doc,host)
      const restorable=!parentTable&&canRestoreDb(db)
      const purgeable=canPurgeDb(db)
      return div('trash-row',icon('table',18),
        div('grow',
          div('truncate',db.title||L('未命名数据库','Untitled database')),
          div('trash-meta',span('',dbOriginOf(db)),span('','·'),span('',prettyTime(db.trash,true))),
          blockedHint(parentTable,restorable)),
        restorable?ib('undo',L('恢复数据库','Restore database'),()=>{
          if(!S.doc||!canRestoreDb(db)||blockingDatabase(S.doc,S.doc.pages[db.page]))return render()
          change(L('恢复数据库','Restore database'),()=>S.doc&&restoreDatabase(S.doc,db),true,S.doc.pages[db.page])
          render()
        }):null,
        purgeable?ib('trash',L('永久删除数据库','Delete database permanently'),()=>confirmAction(
          L('永久删除数据库？','Permanently delete database?'),
          (db.title||L('未命名数据库','Untitled database'))+L(' 及其全部记录将被彻底移除，无法恢复。',' and all its records will be removed permanently.'),
          ()=>{if(S.doc?.dbs[db.id]!==db||!db.trash||!canPurgeDb(db)||protectTables(null,db))return
            change(L('永久删除数据库','Delete database permanently'),()=>S.doc&&purgeDatabase(S.doc,db,canClean),true,null);trashView(searchBox.value,kind)},
          L('永久删除','Delete permanently'),true,()=>trashView(searchBox.value,kind)),'danger'):null)
    }
    const pageRow=(p:typeof showPages[number])=>{
      const parentTable=blockingDatabase(doc,p)
      const restorable=!parentTable&&canRestore(p)
      const purgeable=canPurgePage(p)
      return div('trash-row',pageIcon(p),
        div('grow',
          div('truncate',title(p)),
          div('trash-meta',span('',originOf(p)),span('','·'),span('',prettyTime(p.trash,true))),
          blockedHint(parentTable,restorable)),
        restorable?ib('undo',L('恢复','Restore'),()=>{
          if(!S.doc||!canRestore(p)||!p.trash||blockingDatabase(S.doc,p))return render()
          change(L('恢复页面','Restore page'),()=>S.doc&&restorePage(S.doc,p),true,null)
          render()
          afterPageSave(p.id,live=>!live.trash,live=>
            toast(L('已恢复「'+title(live)+'」','Restored "'+title(live)+'"'),L('打开','Open'),()=>{
              const target=S.doc?.pages[p.id]
              if(target&&!trashed(S.doc,target)){closeModal();S.navigate(target)}
            }))
        }):null,
        purgeable?ib('trash',L('永久删除','Delete permanently'),()=>confirmAction(
          L('永久删除页面？','Permanently delete?'),
          title(p)+L(' 及其子页面将从工作区彻底移除。',' and its subpages will be removed permanently.'),
          ()=>{if(S.doc?.pages[p.id]!==p||!p.trash||!canPurgePage(p)||protectTables(p))return
            change(L('永久删除','Delete permanently'),()=>S.doc&&purgePage(S.doc,p,undefined,canClean),true,null);trashView(searchBox.value,kind)},
          L('永久删除','Delete permanently'),true,()=>trashView(searchBox.value,kind)),'danger'):null)
    }

    const shownCount=showDbs.length+showPages.length
    if(!shownCount){
      list.removeAttribute('role')
      list.replaceChildren(div('empty-state',icon('trash',32),
        totalAll?L('没有匹配的回收站项目','No matching items in trash'):L('回收站为空','No pages in trash')))
    }else release=trashWindow(list,shownCount,i=>
      i<showDbs.length?dbRow(showDbs[i]):pageRow(showPages[i-showDbs.length]),top,render)

    const purgeableDbs=allDbs.filter(db=>canPurgeDb(db))
    const purgeablePages=allPages.filter(p=>canPurgePage(p))
    const purgeCount=purgeableDbs.length+purgeablePages.length
    const summaryText=totalAll===shownCount
      ?L('共 '+totalAll+' 项','Total '+totalAll)
      :L('显示 '+shownCount+' / '+totalAll+' 项','Showing '+shownCount+' / '+totalAll)
    const restoreBtn=btn('undo',L('全部恢复','Restore all'),()=>{
      // Restore all filtered results, including offscreen rows. Containers
      // must be restored first, without untrashing a filtered-out database.
      const restorableDbs=showDbs.filter(canRestoreDb).sort((a,b)=>
        ancestors(doc,a.page).length-ancestors(doc,b.page).length)
      const restorablePages=showPages.filter(canRestore)
      let count=0
      change(L('批量恢复','Restore all'),()=>{
        if(!S.doc)return
        for(const db of restorableDbs)if(canRestoreDb(db)&&restoreDatabase(S.doc,db))count++
        for(const p of restorablePages)if(p.trash&&canRestore(p)&&restorePage(S.doc,p))count++
      },true,null)
      if(count)toast(L('已恢复 ','Restored ')+count+L(' 项',' items'))
      render()
    },'btn border')
    restoreBtn.disabled=!showDbs.some(db=>canRestoreDb(db)&&!blockingDatabase(doc,doc.pages[db.page]))&&
      !showPages.some(p=>canRestore(p)&&!blockingDatabase(doc,p))
    const skippedOthers=totalAll-purgeCount
    const emptyBtn=btn('trash',L('清空回收站','Empty trash'),()=>confirmAction(
      L('清空回收站？','Empty trash?'),
      L('将永久删除回收站中属于你的 ','Permanently delete your ')+purgeCount+L(' 项内容（含子页面和数据库），此操作不可撤销。',' items (including subpages and databases). This cannot be undone.')+
      (skippedOthers>0?L('（另有 '+skippedOthers+' 项他人所有的共享内容将被保留）',' ('+skippedOthers+' shared items owned by others will be kept.)'):''),
      ()=>{
        const current=S.doc
        if(!current)return
        if(purgeableDbs.some(db=>current.dbs[db.id]!==db||!db.trash||!canPurgeDb(db)||protectTables(null,db))||
          purgeablePages.some(p=>current.pages[p.id]!==p||!p.trash||!canPurgePage(p)||protectTables(p)))return
        change(L('清空回收站','Empty trash'),()=>{
          for(const db of purgeableDbs)purgeDatabase(current,db,canClean)
          for(const p of purgeablePages)if(current.pages[p.id])purgePage(current,p,undefined,canClean)
        },true,null)
        toast(L('已清空回收站','Trash emptied'))
        trashView(searchBox.value,kind)
      },L('清空回收站','Empty trash'),true,()=>trashView(searchBox.value,kind)),'btn border danger')
    emptyBtn.disabled=purgeCount===0
    foot.replaceChildren(span('meta trash-summary',summaryText),grow(),restoreBtn,emptyBtn)
  }
  render()
  modal([modalHead(L('回收站','Trash')),div('modal-body stack',div('trash-toolbar',searchBox,filters),list),foot],
    {width:620,close:()=>release?.()})
}
export function searchTerm(value:string){
  const term=value.trim()
  const quoted=term.match(/^(?:"(.+)"|“(.+)”)$/)
  return (quoted?(quoted[1]||quoted[2]).trim():term).toLowerCase()
}
// Title matches always rank ahead of body-only hits. Appending the second
// group keeps any expanded batches, focused nodes and keyboard cursor intact.
export function searchBatch(candidates:readonly Page[],q:string,order:ReadonlyMap<string,number>,sort:string){
  const matches:SearchEntry[]=[],remaining:Page[]=[]
  const collator=sort==='title'?new Intl.Collator('zh'):null
  function compare(a:SearchEntry,b:SearchEntry){
    if(a.score!==b.score)return a.score-b.score
    if(sort==='relevance'&&q&&a.weight!==b.weight)return b.weight-a.weight
    if(collator)return collator.compare(title(a.p),title(b.p))
    if(sort==='recent'&&a.index!==b.index)return a.index-b.index
    return b.p.updated-a.p.updated
  }
  const entry=(p:Page,score:number,at=-1,weight=0)=>({p,score,at,weight,index:order.get(p.id)??9999})
  let exact=false
  for(const p of candidates){
    const name=title(p).toLowerCase()
    if(q&&!name.includes(q)){remaining.push(p);continue}
    if(name===q)exact=true
    const weight=sort==='relevance'&&q?(name===q?3:1/(1+name.indexOf(q))+q.length/Math.max(name.length,1)):0
    matches.push(entry(p,q&&!name.startsWith(q)?1:0,-1,weight))
  }
  matches.sort(compare)
  function appendBody(offset:(p:Page)=>number,rank?:(p:Page,at:number)=>number){
    const tail=[]
    for(const p of remaining){
      const at=offset(p)
      if(at>=0)tail.push(entry(p,2,at,rank?.(p,at)))
    }
    remaining.length=0
    for(const result of tail.sort(compare))matches.push(result)
  }
  return {matches,exact,appendBody}
}
function contents(p:Page){
  return S.doc?pageSearchText(S.doc,p):''
}
// Lowercasing can expand a scalar (e.g. İ). Keep relevance offsets in
// folded UTF-16 units and convert only the few visible display ranges.
function sourceOffset(text:string,lower:string,at:number,end=false){
  if(text.length===lower.length)return at
  let units=0,visible=0
  for(const char of text){
    if(units===at)return visible
    units+=char.toLowerCase().length
    if(at<units)return visible+(end?char.length:0)
    visible+=char.length
  }
  return visible
}
function highlightText(source:string, q:string){
  if(!q)return source
  const text=String(source||'')
  const lower=text.toLowerCase(), term=q.toLowerCase()
  const idx=lower.indexOf(term)
  if(idx<0)return text
  const parts: (string|HTMLElement)[]=[]
  let pos=0, found=idx
  while(found>=0&&parts.length<12){
    const start=sourceOffset(text,lower,found)
    const stop=sourceOffset(text,lower,found+term.length,true)
    if(start>pos)parts.push(text.slice(pos,start))
    if(stop>pos)parts.push(h('mark','search-hit',text.slice(Math.max(pos,start),stop)))
    pos=stop
    found=lower.indexOf(term,found+term.length)
  }
  if(pos<text.length)parts.push(text.slice(pos))
  return parts
}
export {hasPageAccess}
export function search(initial='',opts:SearchOptions = {}){
  const belongs=viewOwner(),index=S.team?.searchIndex,team=S.team
  const headline=opts.title|| (opts.library?L('页面库','Library'):L('搜索','Search'))
  const rule=opts.collection
  const allowed=()=>{
    if(!S.doc||rule&&!currentCollection(rule))return []
    const filter=rule?collectionFilter(S.doc,rule):opts.allow
    return pages(S.doc).filter(p=>hasPageAccess(p)&&(!filter||filter(p)))
  }
  let all:Page[]=allowed(), rev=S.rev, edit=S.editSerial, access=S.team?.access||0, sequence=0, waiting=false, openWhenReady=0, drawnKey=''
  const box:HTMLInputElement=input(initial,opts.title||L('搜索页面、内容或快捷操作…','Search pages, content or actions…'),draw,{class:'search-box',autocomplete:'off'})
  const results=div('search-results')
  const askAI=S.team&&!S.team.public&&S.team.aiEnabled!==false&&!opts.pick?
    btn('bulb',L('用 AI 查询所选来源','Ask AI about selected sources'),()=>S.team?.ai.chat(undefined,{prompt:box.value,search:true}),'item search-ai'):null
  const sort=select([['recent',L('最近访问','Recently visited'),{icon:'history',menuOnly:true}],['relevance',L('相关度','Relevance'),{icon:'search',menuOnly:true}],['edited',L('最后编辑','Last edited'),{icon:'clock',menuOnly:true}],['title',L('按名称','Name'),{icon:'type',menuOnly:true}]],opts.library?'edited':'recent',draw,'search-filter',{label:L('结果排序','Sort results')})
  const kind=select([['all',L('全部','All')],['notes',L('页面','Pages')],['db',L('含数据库','Databases')],['row',L('数据库条目','Database pages')],['fav',L('收藏','Favorites')]].filter(([id])=>id!=='fav'||!S.team?.public).map(([id,name],i)=>[id,name,{icon:['grid','page','table','list','star'][i],menuOnly:true}]),opts.kind||'all',draw,'search-filter',{label:L('内容类型','Content type')})
  const order=new Map(recent().map((p,i)=>[p.id,i]))
  const textById=new Map<string,string>()
  const canCreate=!S.team||!!S.team.info?.canCreate
  const quickActions=!opts.pick&&!opts.library?[
    canCreate?{ic:'edit',name:L('新建页面','New page'),hint:'⌘ N',keys:'新建 页面 new page create add',run:()=>newNote()}:null,
    canCreate?{ic:'table',name:L('新建数据库','New database'),hint:'',keys:'新建 数据库 表格 new database table',run:()=>newNote(null,true)}:null,
    !S.team?.public?{ic:'book',name:L('打开模板中心','Open templates'),hint:'',keys:'模板 中心 templates gallery',run:()=>S.templates?.()}:null,
    S.team&&!S.team.public?{ic:'settings',name:L('打开设置','Open settings'),hint:'⌘ ,',keys:'设置 偏好 账号 成员 settings preferences',run:()=>S.team?.settings()}:null,
    S.team&&!S.team.public?{ic:'inbox',name:L('打开收件箱','Open inbox'),hint:'',keys:'收件箱 通知 inbox notifications',run:()=>S.team?.openInbox?.()}:null,
    S.team&&!S.team.public&&canCreate?{ic:'plus',name:L('新建工作空间','New workspace'),hint:'',keys:'新建 工作空间 workspace create',run:()=>S.team?.createWorkspace?.()}:null,
    S.team&&!S.team.public?{ic:'panel',name:L('自定义侧边栏','Customize sidebar'),hint:'',keys:'自定义 侧边栏 sidebar customize',run:()=>S.team?.customizeSidebar?.()}:null,
    {ic:pref.theme==='dark'?'sun':'moon',name:pref.theme==='dark'?L('切换到浅色外观','Switch to light mode'):L('切换到深色外观','Switch to dark mode'),hint:'',keys:'主题 外观 深色 浅色 暗黑 dark light theme appearance',run:()=>{pref.theme=pref.theme==='dark'?'light':'dark';preferences()}},
    canCreate?{ic:'upload',name:L('导入文件','Import files'),hint:'',keys:'导入 import markdown csv zip ink',run:()=>S.importFiles?.(page())}:null,
    page()?{ic:'download',name:L('导出当前页面','Export current page'),hint:'',keys:'导出 export markdown html pdf',run:()=>{const cur=page();if(cur)S.export(cur)}}:null,
    canCreate?{ic:'trash',name:L('打开回收站','Open trash'),hint:'',keys:'回收站 删除 trash deleted restore',run:()=>trashView()}:null,
    {ic:'help',name:L('键盘快捷键','Keyboard shortcuts'),hint:'⌘ ⇧ /',keys:'快捷键 帮助 shortcuts help keyboard',run:()=>shortcutHelp()},
  ].filter(action=>action!==null):[]
  const usable=()=>{
    if(belongs())return true
    if(box.isConnected&&box.closest('.modal')&&!box.closest('[inert]'))closeModal()
    return false
  }
  const stale=()=>rev!==S.rev||edit!==S.editSerial||access!==(S.team?.access||0)
  function matchesKind(p:Page, filter: string, favorites?: Set<string> | null){
    if(filter==='all')return true
    if(filter==='row')return !!p.db
    if(filter==='notes')return !p.db
    if(filter==='db')return p.blocks.some(b=>b.type==='database')
    return favorites?favorites.has(p.id):S.doc?.favorites.includes(p.id)
  }
  function resolveHit(target:Page){
    if(!usable())return null
    const live=S.doc&&Object.hasOwn(S.doc.pages,target.id)?S.doc.pages[target.id]:null
    if(!live||!hasPageAccess(live)){
      toast(L('没有此页权限，或页面已被移除','Page is unavailable or access was revoked'))
      draw(undefined,undefined,true)
      return null
    }
    if(trashed(S.doc,live)){
      toast(L('该页面已移入回收站','This page has been moved to trash'))
      draw(undefined,undefined,true)
      return null
    }
    if(live.template||(opts.allow&&!opts.allow(live))||!matchesKind(live,kind.value)||
      rule&&(!currentCollection(rule)||!S.doc||!collectionFilter(S.doc,rule)(live))){
      toast(L('该页面已不在当前范围内','This page is no longer in the current scope'))
      draw(undefined,undefined,true)
      return null
    }
    return live
  }
  function pauseForComposition(){
    sequence++
    waiting=false
    openWhenReady=0
    drawnKey=''
    S.team?.searchIndex?.cancel?.()
    team?.cancelPageSearch?.()
    results.setAttribute('aria-busy','false')
    results.replaceChildren()
    askAI?.classList.remove('current')
  }
  box.addEventListener('compositionstart',pauseForComposition)
  box.addEventListener('compositionend',()=>draw())
  box.addEventListener('ink:composition-recovered',()=>draw())
  box.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.defaultPrevented||isComposingInput(box))return
    const first=$('.search-item',results)
    // Pointer hover clears the keyboard highlight. Enter in the search box
    // should still open a title, without overriding a deliberate AI choice.
    if(first){
      if((e.key==='Enter'||e.key==='ArrowDown')&&!askAI?.classList.contains('current')&&!$('.current',results)){
        stop(e)
        if(e.key==='Enter')first.click()
        else {first.classList.add('current');first.scrollIntoView({block:'nearest'})}
      }
      return
    }
    if(!waiting)return
    // The AI action may be the only menu entry while the worker searches.
    // Never let the first navigation key implicitly opt into a different action.
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      stop(e)
      openWhenReady=0
    }else if(e.key==='Enter'&&!askAI?.classList.contains('current')){
      stop(e)
      openWhenReady=sequence
    }
  })
  function draw(_value?:string,event?:Event&{isComposing?:boolean},force=false){
    if(!usable())return
    if(event?.isComposing||isComposingInput(box)){
      pauseForComposition()
      return
    }
    const nextKey=[box.value,kind.value,sort.value,S.rev,S.editSerial,S.team?.access||0].join('\0')
    if(!force&&event?.type==='input'&&nextKey===drawnKey&&!stale())return
    drawnKey=nextKey
    const id=++sequence
    waiting=false
    openWhenReady=0
    // The AI action sits outside the replaceable result list but shares its
    // keyboard navigation. A new query must never inherit that action.
    askAI?.classList.remove('current')
    $('.current',results)?.classList.remove('current')
    results.scrollTop=0
    if(force||stale()){
      all=allowed()
      rev=S.rev;edit=S.editSerial;access=S.team?.access||0
      textById.clear()
    }
    const rawQ=box.value.trim(), q=searchTerm(rawQ)
    if(!q)S.team?.searchIndex?.cancel?.()
    const ranked=sort.value==='relevance'
    const filter=kind.value
    const favorites=filter==='fav'?new Set(S.doc?.favorites):null
    const candidates=filter==='all'?all:all.filter(p=>matchesKind(p,filter,favorites))
    team?.cancelPageSearch?.()
    // Unloaded independent notes have no links, databases or unresolved
    // properties. Keep title hits instant and fetch only matching snippets.
    let incomplete=false
    let remote:Map<string,DeferredHit>|null=null
    const query=q&&team?.matchPages?.(q,candidates)
    // A body can arrive between the worker reply and a slower page search.
    // Recheck those pages locally even if the worker started before arrival.
    const missing=query?new Set(candidates.filter(p=>team?.bodyPending?.(p.id)).map(p=>p.id)):undefined
    const bodies=q&&!query?team?.waitForPages?.():undefined
    const work=q&&(query?Promise.all([query,index?.find(q)]).then(([rows,hits])=>{
      incomplete=rows==='unavailable'
      remote=rows==='unavailable'?new Map():rows
      return hits??null
    }):bodies?bodies.then(async ok=>{
      // Wait for indexing to start after the last batch. A superseded query
      // must not cancel the query that replaced it, or inherit its Enter.
      await Promise.resolve()
      if(!ok||id!==sequence||!box.isConnected||!usable()||stale())return null
      return S.team?.searchIndex?.find(q,ranked)??null
    }):S.team?.searchIndex?.find(q,ranked))
    const pendingHit=(p:Page)=>remote&&team?.bodyPending?.(p.id)?remote.get(p.id):undefined
    const batch=searchBatch(candidates,q,order,sort.value)
    const {matches}=batch
    let count=0,limit=80
    const heading=label('')
    const more:HTMLButtonElement=btn(null,L('显示更多','Show more'),()=>{
      limit+=80
      appendRows()
      box.focus({preventScroll:true})
    },'btn subtle search-more')
    more.onkeydown=e=>{if(e.key==='Enter'||e.key===' ')e.stopPropagation()}
    results.replaceChildren()
    if(opts.root&&!q)results.append(item('home',activeWorkspaceName(),()=>{closeModal();opts.pick?.(null)}))
    results.append(more)
    function appendRows(){
      if(matches.length){
        if(!heading.parentNode)results.insertBefore(heading,more)
        const sortLabel=sort.selectedIndex!=null?sort.options?.[sort.selectedIndex]?.text||'':''
        heading.textContent=q?L('页面','Pages')+' · '+matches.length:sortLabel
      }
      const fragment=document.createDocumentFragment()
      while(count<Math.min(limit,matches.length)){
        const {p,at}=matches[count++]
        let detail=pendingHit(p)?.detail||''
        if(at>=0&&!detail){
          const s=textById.get(p.id)??contents(p)
          const visible=sourceOffset(s,s.toLowerCase(),at)
          let start=Math.max(0,visible-20),stop=visible+80
          if(/[\uDC00-\uDFFF]/.test(s.charAt(start)))start++
          if(/[\uDC00-\uDFFF]/.test(s.charAt(stop)))stop--
          detail=(start?'…':'')+s.slice(start,stop)
        }
        const trailParts=ancestors(S.doc,p.id).slice(0,-1).filter(hasPageAccess).map(title)
        if(p.db&&S.doc?.dbs[p.db])trailParts.push(S.doc.dbs[p.db].title||L('未命名数据库','Untitled database'))
        const trail=trailParts.join(' / ')
        const highlighted=detail?highlightText(detail,q):null
        const sub=detail?(trail?[trail,' · ',highlighted]:highlighted):(trail||activeWorkspaceName())
        const row=item(pageIcon(p,20),div('grow',div('truncate result-name',highlightText(title(p),q)),div('truncate result-sub',sub)),
          (e:MouseEvent)=>{
            const live=resolveHit(p)
            if(!live||!S.doc)return
            if(stale()&&pendingHit(live)){
              draw(undefined,undefined,true)
              return
            }
            const hit=at>=0&&!opts.pick?(pendingHit(live)??searchTarget(S.doc,live,q)):{}
            if(!hit&&!title(live).toLowerCase().includes(q)){
              toast(L('内容已更新，搜索结果已刷新','Content changed. Search results refreshed.'))
              draw(undefined,undefined,true)
              return
            }
            const block=hit?.block
            if(!opts.pick&&(e.ctrlKey||e.metaKey)){
              window.open(pageURL(live,block?{block}:{}),'_blank','noopener')
              return
            }
            if(opts.pick&&team?.bodyPending?.(live.id)){
              void team.waitForPages?.([live.id])?.then(ok=>{
                if(id!==sequence||!box.isConnected||!usable())return
                if(!ok||stale()||team.bodyPending?.(live.id))return draw(undefined,undefined,true)
                const verified=resolveHit(live)
                if(verified){closeModal();opts.pick?.(verified)}
              }).catch(fail)
              return
            }
            closeModal()
            if(opts.pick)opts.pick(live);else S.navigate(live,{focusPage:true,block})
          },prettyTime(p.updated),'search-item')
        row.dataset.hit=p.id
        fragment.append(row)
      }
      if(fragment.childNodes.length)results.insertBefore(fragment,more)
      more.hidden=count>=matches.length
    }
    function activateFirst(){
      if(!askAI?.classList.contains('current')&&!$('.current',results))$('.item',results)?.classList.add('current')
    }
    function finish(hits?:Map<string,number>|null){
      const initial=!waiting||!count
      waiting=false
      const weights=ranked&&hits&&!query?new Map(Array.from(hits.keys(),(key,i)=>[key,hits.size-i] as const)):null
      batch.appendBody(p=>{
        if(remote&&team?.bodyPending?.(p.id))return remote.get(p.id)?.at??-1
        if(hits&&!missing?.has(p.id))return hits.get(p.id)??-1
        let text=textById.get(p.id)
        if(text===undefined){text=contents(p);textById.set(p.id,text)}
        return text.toLowerCase().indexOf(q)
      },ranked?(p,at)=>{
        const hit=pendingHit(p)
        if(hit)return matchWeight(hit.length,hit.count,at)
        if(weights)return weights.get(p.id)??0
        const text=textById.get(p.id)??contents(p)
        textById.set(p.id,text)
        return phraseWeight(text.toLowerCase(),q,at)
      }:undefined)
      results.setAttribute('aria-busy','false')
      appendRows()
      const matchedActions=q&&quickActions.length?quickActions.filter(a=>(a.name+' '+a.keys).toLowerCase().includes(q)).slice(0,5):[]
      if(matchedActions.length){
        results.append(label(L('快捷操作','Quick actions')))
        for(const a of matchedActions){
          results.append(item(a.ic,span('truncate',highlightText(a.name,q)),()=>{closeModal();a.run()},a.hint||null,'search-action'))
        }
      }
      if(incomplete){
        // Show the confirmed local matches, but do not act on a queued Enter
        // or offer to create a duplicate based on an incomplete result.
        openWhenReady=0
        const retry=btn(null,L('重试','Retry'),()=>{
          box.focus({preventScroll:true})
          draw(undefined,undefined,true)
        },'btn small subtle search-retry')
        retry.onkeydown=e=>{if(e.key==='Enter'||e.key===' ')e.stopPropagation()}
        results.prepend(h('div',{role:'status',class:'cluster search-partial'},
          span('grow meta',L('部分页面的正文暂时无法搜索','Some pages could not be searched')),retry))
      }
      if(!incomplete&&!matches.length&&!matchedActions.length&&!(opts.root&&!q))results.append(div('empty-state',icon('search',26),L('没有找到匹配的页面','No matching pages')))
      if(!incomplete&&!opts.pick&&!rule&&q&&canCreate&&!batch.exact){
        results.append(item('plus',L('新建页面「'+rawQ+'」','Create page "'+rawQ+'"'),()=>{closeModal();newNote(null,false,'',rawQ)},L('新页面','New'),'search-create'))
      }
      if(initial)activateFirst()
      if(openWhenReady===id)$('.search-item.current',results)?.click()
    }
    if(!work)return finish()
    waiting=true
    results.setAttribute('aria-busy','true')
    appendRows()
    activateFirst()
    const busy=div('menu-label search-busy',L('正在搜索正文…','Searching content…'))
    results.append(busy)
    void work.then(hits=>{
      if(id!==sequence||!box.isConnected||!usable()||searchTerm(box.value)!==q)return
      // Full recovery after a server downgrade replaces the placeholders
      // without necessarily advancing the workspace revision.
      if(stale()||query&&remote===null){
        const open=openWhenReady===id
        draw(undefined,undefined,true)
        if(open&&waiting)openWhenReady=sequence
        else if(open&&usable())$('.search-item.current',results)?.click()
        return
      }
      busy.remove()
      finish(hits)
    })
  }
  draw()
  let unwatch:(()=>void)|undefined
  const panel=modal([div('search-line',icon('search',22),box,ib('x',L('关闭','Close'),closeModal)),
    div('search-options',kind,sort,grow(),span('meta',headline)),
    askAI,results,
    div('search-footer',span('',L('↑↓ 选择　↵ 打开　Esc 关闭','↑↓ Select　↵ Open　Esc Close')),grow(),icon('page',15),activeWorkspaceName())
  ],{cls:'search-modal',width:680,arrows:true,focus:box,title:headline,stack:opts.stack,close:()=>{
    unwatch?.()
    sequence++
    waiting=false
    openWhenReady=0
    index?.cancel?.()
    team?.cancelPageSearch?.()
  }})
  if(rule){
    let day=dayKey()
    unwatch=watchCollection(()=>{
      if(!box.isConnected||!usable())return
      if(!currentCollection(rule)){closeModal();return}
      if(stale()||day!==dayKey()){day=dayKey();draw(undefined,undefined,true)}
    })
  }
  const guard=(event:Event)=>{if(!usable()){event.preventDefault();event.stopImmediatePropagation()}}
  panel.addEventListener('keydown',guard,true)
  panel.addEventListener('click',guard,true)
}
let toggledTree: {id: string, key:string, opened: boolean} | null = null
let activeChildIndex: Map<string, Page[]> | null = null
const SIDEBAR_FLIP_MAX=120
const SIDEBAR_CHUNK=120
// A single navigation context owns these counts. Keep a separate window for
// every tab and section so rebuilding around a folded row never truncates it.
const sidebarWindows=new Map<string,number>()
const observers=new Set<IntersectionObserver>()
const tabPositions=new Map<string,number>()

// Side pages and view buttons share one row height (base.css). Flatten just
// the open branches so a single parent with thousands of children is bounded too.
type SideSlot = { page:Page, depth:number, parent:string, view?:View }
type SidebarRow=HTMLElement|[HTMLElement,SidebarRow[],HTMLElement[]]
type RenderRow=(page:Page,one?:boolean)=>SidebarRow
type AfterChunk=(host:HTMLElement)=>void
type SideTarget = number|'last'|{page:string}
const windowRows=new WeakMap<Element,(list:HTMLElement,target:SideTarget)=>HTMLElement|undefined>()
let sidebarFrames: Array<(list:HTMLElement)=>void> = []
let releaseSidebar: (()=>void)|undefined
let sidebarTargets: Array<(id:string,list:HTMLElement)=>void> = []
export function sidebarShift(top:number,bottom:number,height:number){
  return top<0?top:Math.max(0,bottom-height)
}
// Reveal on intentional navigation only. A sync, tab switch or a collapse
// must not pull the reader away from a different part of the sidebar.
export function revealSidebarPage(id:string,created=false){
  if(S.team?.public||small())return
  const list=$('#sidebar .side-list')
  if(!list?.clientHeight)return
  const bounds=list.getBoundingClientRect()
  const rows=()=>$$('.side-page[data-page="'+CSS.escape(id)+'"]',list)
  const distance=(row:HTMLElement)=>{
    const r=row.getBoundingClientRect()
    return sidebarShift(r.top-bounds.top,r.bottom-bounds.top,list.clientHeight)
  }
  const main=(row:HTMLElement)=>!row.closest('[data-section="recent"],[data-section="favorite"]')
  let found=rows()
  if(!created&&found.some(row=>!distance(row)))return
  if(!found.some(main)){
    for(const reveal of sidebarTargets){
      reveal(id,list)
      found=rows()
      if(found.some(main))break
    }
  }
  const row=found.find(main)||found[0]
  if(row)list.scrollTop+=distance(row)
}
function virtualSidebar(box:HTMLElement,items:readonly Page[],key:string,renderOne:RenderRow,afterChunk:AfterChunk|undefined,tree:boolean){
  const index=activeChildIndex
  if(!index||typeof ResizeObserver==='undefined'||key==='recent')return false
  const limit=SIDEBAR_CHUNK*4
  if(items.length<limit&&(!tree||!pref.open.length||!index.size&&!items.some(p=>p.database)))return false
  const slots: SideSlot[]=[]
  const open=new Set(pref.open)
  const visit=(p:Page,depth=0,parent='')=>{
    slots.push({page:p,depth,parent})
    if(!tree||depth>12||!open.has(p.id))return
    for(const child of index.get(p.id)||[])visit(child,depth+1,p.id)
    if(p.database)for(const view of p.blocks[0]?.views||[])slots.push({page:p,depth,parent:p.id,view})
  }
  for(const p of items)visit(p)
  if(slots.length<limit)return false
  const host=div('side-window')
  const rows=new Map<number,HTMLElement>()
  let height=small()?38:31,from=-1,to=-1
  host.style.position='relative'
  host.style.height=(height*slots.length)+'px'
  box.append(host)
  function update(list:HTMLElement){
    if(!host.isConnected)return
    const dy=list.getBoundingClientRect().top-host.getBoundingClientRect().top
    const size=small()?38:31
    const {start,end}=sidebarRange(slots.length,dy,list.clientHeight,size)
    if(from===start&&to===end&&height===size)return
    if(height!==size){
      height=size
      host.style.height=(height*slots.length)+'px'
      for(const [i,row] of rows)row.style.top=(height*i)+'px'
    }
    from=start;to=end
    // Preserve the source DOM node until dragend, as well as the active
    // control of a keyboard user and the anchor of an open popover.
    for(const [i,row] of rows){
      if(i>=from&&i<to||row.contains(document.activeElement)||
         S.drag?.type==='page'&&S.drag.id===row.dataset.page||menuAnchoredIn(row))continue
      row.remove()
      rows.delete(i)
    }
    const previous=activeChildIndex
    activeChildIndex=index
    try{
      let next:Element|null=host.firstElementChild
      for(let i=from;i<to;i++){
        while(next instanceof HTMLElement&&Number(next.dataset.sideIndex)<i)next=next.nextElementSibling
        const current=rows.get(i)
        if(current){next=current.nextElementSibling;continue}
        const {page:p,depth,parent,view}=slots[i]
        const rendered=view?sideView(p,view,depth):depth?sidePage(p,key,depth,true,parent,true):renderOne(p,true)
        const row=Array.isArray(rendered)?rendered[0]:rendered
        row.dataset.sideIndex=String(i)
        row.style.position='absolute'
        row.style.top=(height*i)+'px'
        host.insertBefore(row,next)
        rows.set(i,row)
      }
      afterChunk?.(host)
    }finally{activeChildIndex=previous}
  }
  sidebarFrames.push(update)
  function reveal(list:HTMLElement,target:SideTarget){
    if(!host.isConnected)return
    const i=typeof target==='number'?target:target==='last'?slots.length-1:
      slots.findIndex(slot=>slot.page.id===target.page&&!slot.view)
    if(i<0||i>=slots.length)return
    const top=host.getBoundingClientRect().top-list.getBoundingClientRect().top+i*height
    list.scrollTop+=sidebarShift(top,top+height,list.clientHeight)
    update(list)
    return rows.get(i)
  }
  windowRows.set(host,reveal)
  if(tree)sidebarTargets.push((id,list)=>{reveal(list,{page:id})})
  return true
}
export function sidebarRange(total:number,top:number,visible:number,height:number){
  // Update in small groups rather than replacing everything on every pixel.
  const count=Math.min(total,Math.max(SIDEBAR_CHUNK,Math.ceil(visible/height)+80))
  const start=Math.min(total-count,Math.max(0,Math.floor((top/height-32)/16)*16))
  return {start,end:start+count}
}
function watchSidebar(list:HTMLElement){
  if(!sidebarFrames.length)return
  const frames=sidebarFrames
  let ticket=0
  function draw(){
    ticket=0
    for(const update of frames)update(list)
  }
  function queue(){
    if(!ticket)ticket=requestAnimationFrame(draw)
  }
  const observer=new ResizeObserver(queue)
  observer.observe(list)
  list.addEventListener('scroll',queue,{passive:true})
  releaseSidebar=()=>{
    observer.disconnect()
    list.removeEventListener('scroll',queue)
    cancelAnimationFrame(ticket)
  }
  draw()
}

export function appendSidebarPages(box:HTMLElement,items:readonly Page[],key:string,renderOne:RenderRow,afterChunk?:AfterChunk,tree=false){
  if(virtualSidebar(box,items,key,renderOne,afterChunk,tree))return
  if(items.length<=SIDEBAR_CHUNK){
    for(const item of items)append(box,renderOne(item))
    afterChunk?.(box)
    return
  }
  const scope=JSON.stringify([S.store?.tab,pref.sidebarTab,key])
  let shown=0,observer:IntersectionObserver|undefined
  const index=activeChildIndex
  const more=btn('more','',()=>add(SIDEBAR_CHUNK),'nav-btn dim-text side-load-more','',15)
  function add(count:number){
    const end=Math.min(items.length,shown+count)
    const frag=document.createDocumentFragment(),previous=activeChildIndex
    activeChildIndex=index
    try{
      for(;shown<end;shown++)append(frag,renderOne(items[shown]))
    }finally{activeChildIndex=previous}
    sidebarWindows.set(scope,shown)
    more.remove()
    box.append(frag)
    afterChunk?.(box)
    if(shown<items.length){
      const left=items.length-shown
      more.textContent=L('显示更多（剩余 '+left+' 项）','Show more ('+left+' left)')
      more.setAttribute('aria-label',more.textContent)
      box.append(more)
    }else if(observer){
      observer.disconnect()
      observers.delete(observer)
    }
  }
  add(Math.max(sidebarWindows.get(scope)||0,SIDEBAR_CHUNK))
  if(tree&&shown<items.length)sidebarTargets.push(id=>{
    if(!more.isConnected)return
    const path=new Set(ancestors(S.doc,id).map(p=>p.id))
    const at=items.findIndex(p=>path.has(p.id))
    if(at>=shown)add(at+1-shown)
  })
  if(shown<items.length&&typeof IntersectionObserver!=='undefined'){
    // Observe only after the list is attached, using that list as the viewport.
    queueMicrotask(()=>{
      if(!more.isConnected)return
      observer=new IntersectionObserver(entries=>{
        if(more.isConnected&&entries.some(e=>e.isIntersecting))add(SIDEBAR_CHUNK)
      },{root:more.closest('.side-list'),rootMargin:'0px 0px 200px'})
      observers.add(observer)
      observer.observe(more)
    })
  }
}

function sidebarAnchor(list:HTMLElement|null){
  if(!list?.scrollTop||!list.getBoundingClientRect)return
  const rect=list.getBoundingClientRect()
  let row=toggledTree&&list.querySelector<HTMLElement>('[data-motion-id="'+CSS.escape(toggledTree.key)+'"]')
  if(!row&&rect.width&&rect.height&&document.elementsFromPoint){
    const stack=document.elementsFromPoint(rect.left+rect.width/2,rect.top+Math.min(50,rect.height/2))
    row=stack.find((item):item is HTMLElement=>item.classList.contains('side-page')&&list.contains(item))||null
  }
  if(!row)return
  const top=row.getBoundingClientRect().top
  if(top<rect.top-40||top>rect.bottom)return
  return {id:row.dataset.motionId,offset:top-rect.top}
}
function restoreSidebarScroll(list:HTMLElement,top:number,anchor:ReturnType<typeof sidebarAnchor>|null){
  if(!top)return
  list.scrollTop=top
  if(!anchor?.id)return
  const row=list.querySelector('[data-motion-id="'+CSS.escape(anchor.id)+'"]')
  if(!row)return
  const target=list.scrollTop+row.getBoundingClientRect().top-list.getBoundingClientRect().top-anchor.offset
  // The bottom edge can clamp scrollTop before the anchor is restored.
  // Compensate only for that missing space and release it on scrolling up.
  const gap=Math.ceil(target+list.clientHeight-list.scrollHeight)
  if(gap>0){
    const pad=div('side-tail-space')
    pad.setAttribute('aria-hidden','true')
    pad.style.height=gap+'px'
    list.append(pad)
    const trim=()=>{
      const needed=Math.ceil(list.scrollTop+list.clientHeight-list.scrollHeight+pad.offsetHeight)
      if(needed<=0){list.removeEventListener('scroll',trim);pad.remove()}
      else if(needed<pad.offsetHeight)pad.style.height=needed+'px'
    }
    list.addEventListener('scroll',trim,{passive:true})
  }
  list.scrollTop=target
}

function buildChildIndex(doc:NotebookDoc){
  const map=new Map<string, Page[]>()
  const areas=S.team?.info?.areas
  const all=Object.values(doc.pages)
  for(let i=0;i<all.length;i++){
    const child=all[i]
    if(!child||child.db||child.trash||child.template||!child.parent)continue
    if(areas&&areas[child.id]&&areas[child.id]!==areas[child.parent])continue
    let list=map.get(child.parent)
    if(!list){list=[];map.set(child.parent,list)}
    list.push(child)
  }
  for(const [pid,list] of map)if(list.length>1)map.set(pid,orderChildren(doc.pages[pid],list))
  return map
}
function sidePage(p:Page,section:string,depth=0,tree=section==='tree',parentKey='',one=false):SidebarRow{
  const isOpen=pref.open.includes(p.id)
  const sub=tree?(activeChildIndex?activeChildIndex.get(p.id)||[]:S.doc?children(S.doc,p.id).filter(child=>!S.team||!S.team.info.areas[child.id]||
    S.team.info.areas[child.id]===S.team.info.areas[p.id]):[]):[]
  const viewList=p.database?p.blocks[0]?.views||[]:[]
  const expandable=tree&&depth<=12&&(sub.length>0||viewList.length>0)
  const go=()=>S.navigate(p,{fromRecents:section==='recent'})
  let warmTimer:number|undefined
  const warm=()=>{
    if(!S.team?.warmPage||S.pageId===p.id||(globalThis.navigator as Navigator&{connection?:{saveData?:boolean}})?.connection?.saveData)return
    clearTimeout(warmTimer)
    warmTimer=setTimeout(()=>{
      if(row.isConnected&&S.doc?.pages[p.id]===p)S.team?.warmPage?.(p)
    },90)
  }
  const arrow=expandable
    ?btn(null,[span('normal-icon',pageIcon(p,18)),span('hover-arrow',icon(isOpen?'down':'right',14))],()=>{
      toggledTree={id:p.id,key:section+':'+p.id,opened:!isOpen}
      pref.open=isOpen?pref.open.filter((id:string)=>id!==p.id):[...pref.open,p.id]
      preferences();renderSidebar()
    },'side-ico',L('展开或收起','Toggle'))
    :h('span',{class:'side-ico','aria-hidden':'true'},pageIcon(p,18))
  if(expandable)arrow.setAttribute('aria-expanded',String(isOpen))
  const openBtn=btn(null,title(p),go,'page-open')
  if(S.pageId===p.id&&!S.expanded)openBtn.setAttribute('aria-current','page')
  const canAddSub=!p.locked&&!p.database&&canEditStructure(p)&&(!S.team||S.team.canEdit(p))
  const movable=tree&&movablePage(p)
  const clearDrop=()=>row.classList.remove('drop-before','drop-after','drop-over')
  const dropSource=()=>{
    if(!tree||S.drag?.type!=='page'||!S.drag.id||p.db||S.doc?.pages[p.id]!==p||p.id===S.drag.id)return null
    return S.doc.pages[S.drag.id]
  }
  const row:HTMLElement=h('div',{class:'side-page'+(S.pageId===p.id&&!S.expanded?' active':'')+(expandable?' tree':''),style:{paddingLeft:'calc(var(--side-indent, 8px) + '+(depth*18)+'px)'},
    onpointerenter:warm,onpointerleave:()=>clearTimeout(warmTimer),
    draggable:movable,'data-page':p.id,'data-parent-id':parentKey||null,'data-motion-id':section+':'+p.id,oncontextmenu:(e:MouseEvent)=>{stop(e);pageMenu(p,e,true)},onclick:go,
    ondragstart:(e:DragEvent)=>{if(!e.dataTransfer||!movable||!movablePage(p)){e.preventDefault();return}S.drag={type:'page',id:p.id};e.dataTransfer.setData('text/plain',pageURL(p));e.dataTransfer.effectAllowed='move'},
    ondragend:()=>{S.drag=null;$$('.side-page.drop-before,.side-page.drop-after,.side-page.drop-over').forEach(el=>el.classList.remove('drop-before','drop-after','drop-over'))},
    ondragover:(e:DragEvent)=>{
      const source=dropSource()
      if(!source){clearDrop();return}
      const r=pos(row),canNest=!p.database&&!p.locked&&canEditStructure(p)&&(!S.team||S.team.canEdit(p))
      const mode=pageDropMode(r,e.clientY,canNest)
      const dest=mode==='over'?p:(p.parent?S.doc?.pages[p.parent]||null:null)
      if(!canPlacePage(source,dest)){clearDrop();return}
      stop(e)
      if(!row.classList.contains('drop-'+mode)){clearDrop();row.classList.add('drop-'+mode)}
    },
    ondragleave:(e:DragEvent)=>{if(!(e.relatedTarget instanceof Node)||!row.contains(e.relatedTarget))clearDrop()},
    ondrop:(e:DragEvent)=>{
      const mode=row.classList.contains('drop-before')?'before':row.classList.contains('drop-after')?'after':row.classList.contains('drop-over')?'over':''
      const source=dropSource()
      clearDrop()
      if(!source||!mode)return
      stop(e);S.drag=null
      const dest=mode==='over'?p:(p.parent?S.doc?.pages[p.parent]||null:null)
      if(!canPlacePage(source,dest))return
      change(L('移动页面','Move page'),()=>{
        if(!S.doc)return
        if(!movePage(S.doc,source,mode==='over'?p.id:p.parent,mode==='over'?null:p.id,mode==='after'))return
        if(mode==='over'&&!pref.open.includes(p.id))pref.open.push(p.id)
        preferences()
      },true,source)
    }},
    arrow,openBtn,
    div('side-actions',ib('more',L('更多操作','Actions'),(_e:MouseEvent,b:HTMLButtonElement)=>pageMenu(p,b,true),'tiny',16),
      canAddSub?ib('plus',L('添加子页面','Add subpage'),()=>newNote(p),'tiny',16):null))
  if(one||!expandable||!isOpen)return row
  return [row,sub.map(child=>sidePage(child,section,depth+1,true,p.id)),
    viewList.map(v=>sideView(p,v,depth))]
}
function sideView(p:Page,v:View,depth:number):HTMLButtonElement{
  return h('button',{class:'nav-btn','data-parent-id':p.id,style:{paddingLeft:'calc(var(--side-indent, 8px) + '+(22+depth*18)+'px)'},onclick:()=>{
    pref.views[p.blocks[0].id]=v.id;preferences();S.navigate(p)
  }},icon('bullet',15),v.name)
}
let toggledSection: {kind:'section'|'space',key:string,opened:boolean}|null=null
export function markSectionToggle(kind:'section'|'space',key:string,opened:boolean){
  toggledSection={kind,key,opened}
}
function section(id:string,text:string,items:SidebarRow|SidebarRow[],actions:HTMLElement[]=[]){
  const shut=pref.sections[id]
  const toggleBtn=btn(null,[span('truncate',text),icon(shut?'right':'down',12)],()=>{markSectionToggle('section',id,!!shut);pref.sections[id]=!shut;preferences();renderSidebar()},'section-text')
  toggleBtn.setAttribute('aria-expanded',String(!shut))
  return h('div',{class:'side-section','data-section':id},div('side-section-head',toggleBtn,grow(),actions),shut?null:items)
}
export function sidebarClosed(value:boolean,instant=false){
  clearTimeout(S.hoverTimer)
  const closed=!!(S.team?.public||value)
  const side=$('#sidebar')
  const hadSidePop=menuAnchoredIn(side)
  const wasInSidebar=side?.contains(document.activeElement)||hadSidePop&&$('#pop')?.contains(document.activeElement)
  const wasOnOpenToggle=!!(document.activeElement instanceof Element&&document.activeElement.closest('#bar .side-open-toggle'))
  slideSidebar(closed,small(),instant)
  if(side){
    side.inert=closed
    if(closed)side.setAttribute('aria-hidden','true')
    else side.removeAttribute('aria-hidden')
  }
  if(closed&&hadSidePop)dismiss('close')
  if(!small()&&!S.team?.public){pref.collapsed=value;preferences()}
  renderBar()
  if(closed&&(wasInSidebar||(side&&side.contains(document.activeElement)))){
    restoreFocus($('#bar .side-open-toggle'),{scope:'bar'},$('#bar'))
  }else if(!closed&&wasOnOpenToggle){
    const target=$('#sidebar .side-close-toggle')||$('#sidebar .side-search')||$('#sidebar .side-page.active .page-open')
    restoreFocus(target,{scope:'sidebar'},side)
  }
}
export function sidebarStructureKey(){
  if(!S.doc)return ''
  return [
    S.rev,
    S.editSerial,
    S.team?.access||0,
    pref.sidebarTab||'',
    pref.open.join(','),
    JSON.stringify(pref.sections||{}),
    pref.lang||'',
    S.doc.name||'',
    (S.doc.favorites||[]).join(','),
    S.team?.info?.sidebar?.version||0,
    S.team?.info?.user?.portrait||'',
  ].join('|')
}
export function syncSidebarActive(){
  const root=$('#sidebar')
  if(!S.doc||!root||S.team?.public)return false
  const key=sidebarStructureKey()
  if(!key||root.dataset.structKey!==key)return false
  if(!root.querySelector('.side-list'))return false
  const versions=$('.side-history',root)
  if(versions)versions.hidden=!canManagePage(page())
  const recentSec=root.querySelector('[data-section="recent"]')
  const recentList=recentSec?.querySelector<HTMLElement>('.recent-pages')||null
  const newest=pref.recent[0]
  if(recentSec&&!pref.sections[pref.sidebarTab&&pref.sidebarTab!=='home'?pref.sidebarTab+':recent':'recent']){
    if(newest&&!recentList&&S.doc.pages[newest]&&!trashed(S.doc,S.doc.pages[newest]))return false
    if(newest&&recentList&&recentList.firstElementChild?.getAttribute('data-page')!==newest){
      const existing=recentList.querySelector('.side-page[data-page="'+CSS.escape(newest)+'"]')
      if(existing){
        moveRecent(recentList,newest)
      }else{
        const targetPage=S.doc.pages[newest]
        if(targetPage&&!targetPage.template&&!trashed(S.doc,targetPage)){
          const row=sidePage(targetPage,'recent',0,false)
          recentList.prepend(Array.isArray(row)?row[0]:row)
          const cap=Number(recentList.dataset.limit)||10
          while(recentList.children.length>cap)recentList.lastElementChild?.remove()
        }
      }
    }
  }
  const targetId=S.expanded?null:S.pageId
  for(const row of $$('#sidebar .side-page.active')){
    if(row.dataset.page!==targetId){
      row.classList.remove('active')
      row.querySelector('.page-open')?.removeAttribute('aria-current')
    }
  }
  if(targetId){
    for(const row of $$('#sidebar .side-page[data-page="'+CSS.escape(targetId)+'"]')){
      row.classList.add('active')
      row.querySelector('.page-open')?.setAttribute('aria-current','page')
    }
  }
  return true
}
export function renderSidebar(){
  const root=$('#sidebar'),previous=$('.side-list',root)
  const sidebarVisible=!$('#workspace')?.classList.contains('closed')||$('#workspace')?.classList.contains('float')
  const savedFocus=sidebarVisible&&root&&document.activeElement&&root.contains(document.activeElement)?captureFocusHint(document.activeElement):null
  for(const observer of observers)observer.disconnect()
  observers.clear()
  releaseSidebar?.()
  releaseSidebar=undefined
  sidebarFrames=[]
  sidebarTargets=[]
  if(!root)return
  if(S.team?.public){root.replaceChildren();delete root.dataset.structKey;return}
  const doc=S.doc
  if(!doc)return
  const prevTab=previous?.dataset.tab,prevScroll=previous?.scrollTop||0
  const sectionEvent=toggledSection;toggledSection=null
  const anchor=sectionEvent?null:sidebarAnchor(previous)
  if(previous)tabPositions.set(prevTab||'',prevScroll)
  const prevRowCount=root.querySelectorAll('.side-page').length
  const allowFlip=prevRowCount<=SIDEBAR_FLIP_MAX
  const oldRows=sectionEvent||!allowFlip?null:positions(root,'.side-page','motionId')
  const oldSections=sectionEvent?positions(root,'[data-section]','section'):null
  const oldSpaces=sectionEvent?.kind==='space'?positions(root,'.bl-space[data-space]','space'):null
  const size:HTMLElement=div('sidebar-resize')
  size.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return
    const start=pref.sidebar
    const show=(value:number)=>document.documentElement.style.setProperty('--sidebar',value+'px')
    let next=start
    dragResize(e,dx=>{
      next=Math.round(Math.min(480,Math.max(204,start+dx)))
      show(next)
    },()=>{
      if(pref.sidebar!==start)return show(pref.sidebar)
      if(next!==start){pref.sidebar=next;preferences()}
    },()=>show(pref.sidebar))
  }
  const favorites=doc.favorites.map(id=>doc.pages[id]).filter(p=>!trashed(doc,p))
  const recentPages=recent()
  const areas=S.team?.info.areas
  activeChildIndex=buildChildIndex(doc)
  const tree=areas?Object.values(doc.pages).filter(p=>!p.db&&!p.template&&!p.trash&&
    (!p.parent||areas[p.id]&&areas[p.parent]&&areas[p.id]!==areas[p.parent]&&!trashed(doc,p))):children(doc,null)
  const custom=S.team?.sidebar({recent:recentPages,favorites,tree,sidePage,trashView:()=>trashView()})
  function renderChunkedTree(items:Page[]){
    const box=div('side-tree-rows')
    appendSidebarPages(box,items,'tree',(p,one)=>sidePage(p,'tree',0,true,'',one),undefined,true)
    return box
  }
  const collections=()=>collectionSection({
    open:r=>search('',{library:true,title:r.name,collection:r}),
    pick:accept=>search('',{title:L('选择上级页面','Choose a parent page'),pick:accept,stack:true}),
    section,redraw:renderSidebar
  })
  const list=custom?.list||div('side-list',
    btn('edit',L('新建页面','New page'),()=>newNote(),'nav-btn','',19),
    btn('table',L('新建数据库','New database'),()=>newNote(null,true),'nav-btn','',19),
    btn('library',L('页面库','Library'),()=>search('',{library:true}),'nav-btn','',19),
    !S.team?.public?collections():null,
    section('recent',L('最近访问','Recents'),[h('div',{class:'recent-pages','data-limit':'9'},recentPages.slice(0,9).map(p=>sidePage(p,'recent'))),btn('more',L('查看全部','View all'),()=>search(),'nav-btn dim-text')]),
    section('favorite',L('收藏','Favorites'),favorites.length?favorites.map(p=>sidePage(p,'favorite')):div('side-empty',L('点击页面右上角的星标收藏','Star a page to add it here'))),
    section('private',L('我的页面','Private'),renderChunkedTree(tree),[ib('plus',L('新建页面','New page'),()=>newNote(),'tiny')]),
    div('spacer'),btn('trash',L('回收站','Trash'),()=>trashView(),'nav-btn'))
  activeChildIndex=null
  if(custom&&!S.team?.public&&list.dataset.collections==='true')
    list.insertBefore(collections(),list.querySelector(':scope > .side-section,:scope > .bl-side-utility'))
  const versions=ib('history',L('版本记录','Version history'),showHistory,'side-history',19)
  versions.hidden=!canManagePage(page())
  root.replaceChildren(...[
    div('side-top',ib('panel',tip(L('收起侧边栏','Close sidebar'),'⌘ \\'),()=>sidebarClosed(true),'side-close-toggle',19),S.team?.workspaceButton?S.team.workspaceButton():S.team?.profileButton(),grow(),custom?.inbox,versions,(!S.team||S.team.info?.canCreate)?ib('edit',L('新建页面','New page'),()=>newNote(),'',19):null),
    btn(null,[L('搜索','Search'),grow(),h('kbd','','⌘K')],()=>search(),'side-search'),
    custom?.tabs||div('side-mode',btn('home',L('主页','Home'),()=>{
      const current=S.doc
      if(!current)return
      const home=current.home&&current.pages[current.home]
      S.navigate(home&&!trashed(current,home)?home:pages(current,false)[0])
    },'btn','',19),
      ib('library',L('页面库','Library'),()=>search('',{library:true})),ib('star',L('收藏','Favorites'),()=>search('',{kind:'fav'}))),
    list,
    custom?.footer,
    div('side-bottom',
      S.team&&!S.team.public
        ?S.team.profileButton()
        :btn(null,[S.team?.workspaceLogo?.()||h('img',{class:'workspace-logo',src:$('link[rel="icon"][type="image/svg+xml"]')?.href||'/boundless.svg?v=2',alt:'',width:20,height:20}),span('truncate',activeWorkspaceName()),icon('down',13)],(_e:MouseEvent,b:HTMLButtonElement)=>workspaceMenu(b),'btn'),
      ib('help',L('帮助和快捷键','Help & shortcuts'),shortcutHelp),ib('grid',L('工作区工具','Workspace tools'),(_e:MouseEvent,b:HTMLButtonElement)=>sidebarMore(b))),size].filter(Boolean))
  root.dataset.structKey=sidebarStructureKey()
  const offset=tabPositions.get(list.dataset.tab||'')||0
  if(previous&&offset)list.scrollTop=offset
  watchSidebar(list)
  if(previous)restoreSidebarScroll(list,offset,prevTab===list.dataset.tab?anchor:null)
  if(previous&&prevTab&&list.dataset.tab&&prevTab!==list.dataset.tab){
    const tabs=[...root.querySelectorAll('.bl-nav-tab')]
    const activeTab=root.querySelector('.bl-nav-tab.active')
    const prevIdx=Number(previous.dataset.tabIdx??-1)
    const nextIdx=activeTab?tabs.indexOf(activeTab):-1
    if(nextIdx>=0)list.dataset.tabIdx=String(nextIdx)
    const dir=prevIdx>=0&&nextIdx>=0&&nextIdx!==prevIdx?(nextIdx>prevIdx?1:-1):1
    if(activeTab){
      activeTab.style.transformOrigin=dir>0?'left center':'right center'
      animateUI(activeTab,[{opacity:.72,transform:'scaleX(.84)'},{opacity:1,transform:'scaleX(1)'}],185)
    }
    animateUI(list,[{opacity:.62,translate:(dir*8)+'px 0'},{opacity:1,translate:'0 0'}],185)
  }else if(list.dataset.tab){
    const tabs=[...root.querySelectorAll('.bl-nav-tab')]
    const activeTab=root.querySelector('.bl-nav-tab.active')
    const idx=activeTab?tabs.indexOf(activeTab):-1
    if(idx>=0)list.dataset.tabIdx=String(idx)
  }
  if(sectionEvent){
    reorder(oldSections,root,'[data-section]','section',215)
    if(oldSpaces)reorder(oldSpaces,root,'.bl-space[data-space]','space',215)
    const sel=sectionEvent.kind==='space'
      ?'.bl-space[data-space="'+CSS.escape(sectionEvent.key)+'"]'
      :'[data-section="'+CSS.escape(sectionEvent.key)+'"]'
    const box=root.querySelector(sel)
    const chevron=box?.querySelector(sectionEvent.kind==='space'?':scope > .bl-row > .nav-btn > svg:first-child':':scope > .side-section-head .section-text svg')
    if(chevron)animateUI(chevron,[{rotate:sectionEvent.opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
    if(sectionEvent.opened&&box){
      const revealTargets=sectionEvent.kind==='space'
        ?[...box.children].slice(1,9)
        :[...box.querySelectorAll(':scope > .bl-section-rows, :scope > .recent-pages, :scope > .side-empty, :scope > .nav-btn')]
      revealTargets.forEach((node,idx)=>animateUI(node,[
        {opacity:0,translate:'0 -6px'},
        {opacity:0,offset:.24,translate:'0 -4px'},
        {opacity:1,translate:'0 0'}
      ],205+Math.min(idx,4)*14))
    }
  }else if(oldRows&&root.querySelectorAll('.side-page').length<=SIDEBAR_FLIP_MAX){
    reorder(oldRows,root,'.side-page','motionId',245)
  }
  const treeEvent=toggledTree;toggledTree=null
  if(treeEvent){
    const parentRow=root.querySelector('.side-page[data-motion-id="'+CSS.escape(treeEvent.key)+'"]')
    const arrowSvg=parentRow?.querySelector('.hover-arrow svg')
    if(arrowSvg)animateUI(arrowSvg,[{rotate:treeEvent.opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
    if(treeEvent.opened){
      const kids=[...root.querySelectorAll('[data-parent-id="'+CSS.escape(treeEvent.id)+'"]')].slice(0,8)
      kids.forEach((child,idx)=>animateUI(child,[{opacity:.25,translate:'0 -5px'},{opacity:1,translate:'0 0'}],165+idx*16))
    }
  }
  rebindMenuIn(root)
  if(savedFocus)restoreFocus(null,savedFocus,root)
}
export function topActions(p:Page|null|undefined){
  if(!p)return []
  if(S.team)return S.team.bar(p,(t:MenuAnchor)=>pageMenu(p,t),()=>favorite(p))
  return [p.locked?ib('lock',L('解锁页面','Unlock page'),()=>change(title(p),()=>p.locked=false,true,p)):null,
    ib('comment',L('评论','Comments'),()=>S.comments?.(p),'desktop'),ib('link',L('复制链接','Copy link'),(_e:MouseEvent,t:HTMLButtonElement)=>{copyText(pageURL(p));flashCopied(t)}),
    ib('star',fav(p)?L('取消收藏','Unfavorite'):L('收藏','Favorite'),()=>favorite(p),'favorite-action'+(fav(p)?' fav':''),19),
    ib('more',L('更多操作','Actions'),(_e:MouseEvent,b:HTMLButtonElement)=>pageMenu(p,b),'',19)]
}
export function syncWindowTitle(p=page(),chat=!!S.team?.ai.inChatPage()){
  const next=windowTitle(chat?L('星念笔记 AI','AstraNoema AI'):title(p),activeWorkspaceName())
  if(document.title!==next)document.title=next
}
export function renderBar(){
  const p=page()
  const trail=ancestors(S.doc,p?.id)
  const crumbs=div('breadcrumb')
  trail.forEach((x,i)=>{
    if(i>0&&i<trail.length-2)return
    if(i)crumbs.append(span('sep','/'))
    if(i===trail.length-2&&i>1)crumbs.append(ib('more',L('上级页面','Ancestors'),(_e:MouseEvent,b:HTMLButtonElement)=>pop(b,trail.slice(1,-2).map(a=>item(pageIcon(a),title(a),()=>S.navigate(a)))))),crumbs.append(span('sep','/'))
    crumbs.append(btn(pageIcon(x,16),title(x),()=>{if(i===trail.length-1&&!x.locked&&!S.expanded&&(!S.team||S.team.canEdit(x)))rename(x);else S.navigate(x)},'btn crumb'))
  })
  const db=S.expanded?.db&&S.doc?.dbs[S.expanded.db]
  if(db)crumbs.append(span('sep','/'),btn('table',db.title||L('数据库','Database'),()=>S.navigate(p),'btn crumb'))
  const toggle=ib('panel',tip(L('打开侧边栏','Open sidebar'),'⌘ \\'),()=>sidebarClosed(false),'side-open-toggle',19)
  toggle.onpointerenter=()=>{
    if(!small()&&$('#workspace')?.classList.contains('closed'))S.hoverTimer=setTimeout(()=>{
      const ws=$('#workspace')
      if(toggle.isConnected&&ws&&!ws.classList.contains('side-moving')){
        ws.classList.add('float')
        const side=$('#sidebar')
        if(side){side.inert=false;side.removeAttribute('aria-hidden')}
      }
    },270)
  }
  toggle.onpointerleave=()=>clearTimeout(S.hoverTimer)
  const indicator=div('save-indicator')
  // The narrow public view has no sidebar or ancestor crumbs. A direct link
  // also has no in-app history, so step up inside the same published tree.
  const parent=S.expanded?p:(S.team?.public?trail.at(-2):undefined)
  const back=history.state?.boundlessBack?ib('left',L('返回','Back'),()=>history.back(),'mobile-back'):
    parent&&hasPageAccess(parent)&&!trashed(S.doc,parent)?
      ib('left',S.expanded?L('返回页面','Back to page'):L('返回上级页面','Back to parent'),()=>{
        if(page()!==p||!hasPageAccess(parent)||trashed(S.doc,parent))return
        if(parent===p?S.expanded:S.team?.public)S.navigate(parent,{replace:true})
      },'mobile-back'):null
  const bar=$('#bar')
  const hadBarFocus=!!(bar&&document.activeElement&&bar.contains(document.activeElement))
  const wasOpenToggle=!!(document.activeElement instanceof Element&&document.activeElement.closest('.side-open-toggle'))
  const barHint=hadBarFocus&&!wasOpenToggle?captureFocusHint(document.activeElement):null
  const ws=$('#workspace')
  bar?.replaceChildren(...[back,!S.team?.public&&ws?.classList.contains('closed')?toggle:null,crumbs,S.team?.barScope?.(p),grow(),indicator,...topActions(p)].filter(Boolean))
  updateStatus()
  S.team?.paint()
  syncWindowTitle(p)
  if(bar)rebindMenuIn(bar)
  if(barHint&&bar)restoreFocus(null,barHint,bar)
}
function saveWarning(){
  return S.disconnected||['offline','conflict'].includes(S.status)
}
function rejectedPage(){
  const p=editing()
  return p&&S.status==='saved'&&S.team?.hasRejectedEdit?.(p.id)?p:undefined
}
function openStatus(_e:MouseEvent,b:HTMLButtonElement){
  const rejected=rejectedPage()
  if(rejected){
    if(S.team?.recoverRejectedEdit?.(rejected.id))return
    pop(b,[note(L('编辑权限已变化，当前显示服务器上的版本。','Edit access changed. The server version is shown.'))],{align:'right'})
    return
  }
  const warn=saveWarning()
  pop(b,[label(statusText()),S.error?note(S.error):null,
    S.disconnected&&S.store?.config.authenticated?note(L('请检查网络或重新登录。','Check the connection or sign in again.')):
    S.disconnected?note(L('请检查 SSH 连接。连接恢复后会自动重试加载附件。','Check the SSH tunnel. Attachments retry on reconnect.')):note(S.store?.private?L('仅此私有入口访问服务器数据。','Your workspace is saved through SSH.'):L('仅保存在当前浏览器。请定期导出备份。','Stored in this browser. Back up regularly.')),line(),
    warn?item('refresh',L('立即重试','Retry now'),()=>{checkConnection();flush()}):null,item('download',L('导出备份','Back up'),()=>exportAll().catch(fail)),canManagePage(editing())?item('history',L('历史版本','Version history'),showHistory):null],{align:'right'})
}
function updateStatus(){
  const root=$('.save-indicator')
  if(!root||!S.doc)return
  const p=page(),rejected=rejectedPage(),warn=!!rejected||saveWarning()
  const name=rejected?L('此页的修改未保存','Changes to this page were not saved'):
    !warn&&S.status==='saved'&&p?.updated?L('上次编辑 ','Last edited ')+editedTime(p.updated):statusText()
  const hint=rejected?name:[statusText(),prettyTime(p?.updated,true)].filter(Boolean).join('\n')
  // A child-list mutation here invalidates :has() selectors across a long document.
  // Keep the button and its text node while the bar is mounted, including during retries.
  const status=root.querySelector<HTMLButtonElement>('button.edit-state')
  if(!status){
    root.append(btn(null,name,openStatus,'btn edit-state'+(warn?' warn':''),hint))
    return
  }
  const text=status.querySelector('.truncate')?.firstChild
  if(text&&text.nodeValue!==name)text.nodeValue=name
  if(status.getAttribute('aria-label')!==name)status.setAttribute('aria-label',name)
  if(status.dataset.tip!==hint)status.dataset.tip=hint
  if(status.classList.contains('warn')!==warn){
    status.classList.toggle('warn',warn)
    reveal(status,0,-3,155)
  }
}
function closeDrawerForModal(){
  if(small()&&$('#workspace:not(.closed)'))sidebarClosed(true,true)
}
export function setupNav(){
  document.addEventListener('ink:modal-open',closeDrawerForModal)
  window.addEventListener('bl:end',()=>document.removeEventListener('ink:modal-open',closeDrawerForModal),{once:true})
  Object.assign(S,{search,newPage:newNote,trash,duplicate,pageMenu,rename,favorite,shortcuts:shortcutHelp,workspaceMenu,
    pickPage:(headline:string,pick:SearchOptions['pick'],allow:SearchOptions['allow'],root=false)=>search('',{title:headline,pick,allow,root})})
  const initClosed=!!S.team?.public||pref.collapsed||small()
  $('#workspace')?.classList.toggle('closed',initClosed)
  const side=$('#sidebar')
  if(side){
    side.inert=initClosed
    if(initClosed)side.setAttribute('aria-hidden','true')
    else side.removeAttribute('aria-hidden')
    side.addEventListener('keydown',(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||e.keyCode===229||isComposingInput(e.target??undefined)||e.metaKey||e.ctrlKey||e.altKey)return
      const target=e.target instanceof Element?e.target:null
      if(!target||target.matches('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))return
      const row=target.closest<HTMLElement>('.side-page,button.nav-btn[data-parent-id]')
      if(!row||target.closest('.side-actions'))return
      const key=e.key
      if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','Home','End'].includes(key))return
      const list=row.closest<HTMLElement>('.side-list')
      if(!list)return
      const focusTarget=(el: HTMLElement)=>el.matches('.side-page')?el.querySelector<HTMLElement>('.page-open'):el
      const rows=$$('.side-page,button.nav-btn[data-parent-id]',list).filter((el: HTMLElement)=>isFocusableVisible(focusTarget(el)))
      const idx=rows.indexOf(row)
      if(idx<0)return
      // A retained focused row can be far outside the current virtual window.
      const locate=(el:HTMLElement,at:SideTarget)=>{
        const host=el.closest('.side-window')
        return host?windowRows.get(host)?.(list,at):undefined
      }
      const slot=Number(row.dataset.sideIndex)
      if(key==='ArrowDown'||key==='ArrowUp'||key==='Home'||key==='End'){
        stop(e)
        const nextIdx=key==='Home'?0:key==='End'?rows.length-1:key==='ArrowDown'?Math.min(rows.length-1,idx+1):Math.max(0,idx-1)
        const next=rows[nextIdx]
        const mounted=key==='Home'||key==='End'?locate(next,key==='Home'?0:'last'):
          locate(row,slot+(key==='ArrowDown'?1:-1))
        const dest=focusTarget(mounted||next)
        dest?.focus({preventScroll:true})
        dest?.scrollIntoView({block:'nearest'})
        return
      }
      const toggleBtn=row.matches('.side-page')?row.querySelector<HTMLButtonElement>('button.side-ico'):null
      const expanded=toggleBtn?.getAttribute('aria-expanded')==='true'
      const scope=row.closest('[data-section]')||list
      if(key==='ArrowRight'&&toggleBtn){
        stop(e)
        if(!expanded){
          toggleBtn.click()
        }else{
          const pid=row.dataset.page
          const child=pid?locate(row,slot+1)||$$('[data-parent-id="'+CSS.escape(pid)+'"]',scope).find((el: HTMLElement)=>isFocusableVisible(focusTarget(el))):null
          const dest=child?focusTarget(child):null
          dest?.focus({preventScroll:true})
          dest?.scrollIntoView({block:'nearest'})
        }
        return
      }
      if(key==='ArrowLeft'){
        if(toggleBtn&&expanded){
          stop(e)
          toggleBtn.click()
          return
        }
        const parentId=row.dataset.parentId
        if(parentId){
          const parentRow=locate(row,{page:parentId})||scope.querySelector<HTMLElement>('.side-page[data-page="'+CSS.escape(parentId)+'"]')
          const dest=parentRow?focusTarget(parentRow):null
          if(dest&&isFocusableVisible(dest)){
            stop(e)
            dest.focus({preventScroll:true})
            dest.scrollIntoView({block:'nearest'})
          }
        }
      }
    })
  }
  setupSideMotion(()=>sidebarClosed(true))
  const shade=$('#shade')
  if(shade)shade.onclick=()=>sidebarClosed(true)
  if(side)side.onpointerleave=()=>{
    const ws=$('#workspace')
    if(!ws?.classList.contains('float'))return
    ws.classList.remove('float')
    if(ws.classList.contains('closed')){
      const s=$('#sidebar')
      const hadFocus=!!(s&&document.activeElement&&s.contains(document.activeElement))
      if(s){s.inert=true;s.setAttribute('aria-hidden','true')}
      if(hadFocus)restoreFocus($('#bar .side-open-toggle'),{scope:'bar'},$('#bar'))
    }
  }
  document.addEventListener('ink:status',updateStatus)
  matchMedia('(max-width:760px)').addEventListener('change',()=>sidebarClosed(small()||pref.collapsed,true))
}
