import {S,change,title,undo,canEditStructure} from './state.js'
import {block,blockTrees,blockRemoval,normalizeColumnGroups,duplicateTrees,indentTrees,shiftSelectedBlocks,trashPage,trashDatabase,trashDetachedTable,clamp} from './model.js'
import {$,$$,div,span,btn,ib,line,icon,stop,toast,hasPop,isModal,dismiss,L,copyText,confirmAction,pop} from './ui.js'
import {caret,plain,textHTML,cleanHTML,saveRange,restoreRange,colorList} from './rich.js'
import {toMarkdown} from './transfer.js'

let current=null
const active=()=>current&&S.doc.pages[current.page]
const node=(p,b)=>$('[data-doc="'+p.id+'"] .block[data-bid="'+b.id+'"]')
function selection(p){
  if(current.ids)return p.blocks.filter(b=>current.ids.has(b.id))
  const a=p.blocks.findIndex(b=>current.start===b.id),b=p.blocks.findIndex(b=>current.end===b.id)
  return a<0||b<0?[]:p.blocks.slice(Math.min(a,b),Math.max(a,b)+1)
}
function announce(){
  document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event('bl:selection'))
}
function snapshot(){
  const p=active()
  if(!p)return null
  const ids=selection(p).map(b=>b.id)
  return ids.length?{page:p.id,ids}:null
}
function release(silent=false){
  const selected=!!current
  current=null
  $$('.block-picked').forEach(el=>el.classList.remove('block-picked'))
  $('.block-toolbar')?.remove()
  if(selected&&silent!==true)announce()
}
function markdown(p,items){
  return toMarkdown({...p,title:'',db:null,blocks:items}).split('\n').slice(2).join('\n')
}
// A public or content-only editor must preserve database, page and link
// blocks, including any nested under the selected roots.
const protectedBlock=b=>['database','page','link'].includes(b.type)
export function canEditBlockTree(p,roots){
  return canEditStructure(p)||!blockTrees(p.blocks,roots).some(protectedBlock)
}
export function removeBlocks(p,roots,focus=false){
  if(!roots.length||p.locked||p.database)return
  const plan=blockRemoval(S.doc,p,roots)
  const {items,children:pages,detached,sources}=plan
  if(!items.length||!canEditStructure(p)&&items.some(protectedBlock))return
  // A child on a shared page can depend on the parent for its readers'
  // permissions. Removing a block must not revoke their access.
  const retainParent=()=>!!S.team&&S.team.info.areas?.[p.id]!=='mine'
  const keepParent=retainParent()
  if(S.team&&(pages.some(page=>S.team.role(page)<5)||
    (!keepParent&&detached.some(page=>!S.team.info.canCreate||S.team.role(page)<5)))){
    release()
    return toast(L('需要子页面的完全访问权限才能移除此页面块','Full access to the subpage is required to remove this page block'))
  }
  const eligible=(db,source=false)=>{
    const host=db&&S.doc.pages[db.page]
    if(!host||host.locked||db.locked)return false
    if(!S.team)return true
    const role=S.team.info.dbRoles?.[db.id]??(!S.base?.dbs?.[db.id]?S.team.role(host):0)
    return role>=(source?4:5)&&!S.team.info.schemaLocked?.[db.id]&&S.team.canEdit(host)
  }
  const dbs=sources.filter(b=>eligible(S.doc.dbs[b.db],true))
  const orphans=plan.orphans.filter(db=>eligible(db))
  const retained=sources.length>dbs.length||plan.orphans.length>orphans.length
  const count=dbs.length+orphans.length
  const chosen=new Set(items)
  const run=()=>{
    const live=blockRemoval(S.doc,p,roots)
    if(S.doc.pages[p.id]!==p||p.locked||!canEditBlockTree(p,roots)||retainParent()!==keepParent||orphans.some(d=>!eligible(d))||
      dbs.some(b=>!eligible(S.doc.dbs[b.db],true))||Object.keys(plan).some(k=>
      live[k].length!==plan[k].length||live[k].some((b,i)=>b!==plan[k][i]))){
      release()
      return toast(L('页面已变化，请重新选择','The page changed. Select the blocks again.'))
    }
    release()
    const index=p.blocks.indexOf(items[0])
    change(title(p),()=>{
      for(const page of pages){
        page.removedAt=index
        trashPage(S.doc,page)
      }
      if(!keepParent)for(const page of detached)page.parent=null
      for(const b of dbs)trashDatabase(S.doc,p,b)
      for(const db of orphans)trashDetachedTable(S.doc,db)
      p.blocks=p.blocks.filter(b=>!chosen.has(b))
      normalizeColumnGroups(p.blocks)
      if(!p.blocks.length)p.blocks.push(block())
    },true,p)
    const prev=p.blocks[Math.max(0,index-1)]
    if(focus&&prev&&!prev.html)S.focusBlock(p,prev)
    toast(retained?L('区块已移除，受保护的数据库及记录已保留','Block removed. Protected databases and records are retained.')
      :detached.length&&!pages.length&&!count
      ?keepParent?L('已移除页面块，仍被引用的子页面保留原共享权限','Page block removed. Referenced subpages keep their shared access.')
        :L('已移除页面块，仍被引用的子页面已移到顶层保留','Page block removed. Referenced subpages moved to top level.')
      :L('内容块已删除','Blocks removed'),L('撤销','Undo'),()=>undo())
  }
  if(!pages.length&&!count)return run()
  const detail=[
    pages.length&&L(pages.length+' 个子页面',pages.length+' subpages'),
    count&&L(count+' 个数据库及其记录',count+' databases and their records')
  ].filter(Boolean).join(L('、',' and '))
  const last=orphans.length?L('这是「'+orphans.map(d=>d.title||'未命名数据库').join('」、「')+'」最后可见的引用。','Last visible reference to '+orphans.map(d=>d.title||'Untitled database').join(', ')+'. '):''
  confirmAction(L('删除所选内容？','Remove selected blocks?'),
    last+L(detail+'将移到回收站。仍被引用的页面和数据库会保留'+(detached.length?'，子页面将移出当前父页。':'。'),
      detail+' will move to Trash. Referenced pages and databases will be kept'+(detached.length?' (subpages will be moved to top level).':'.')),
    run,L('移到回收站','Move to trash'),true)
}
function run(p,items,command){
  if(!items.length||p.database)return release()
  const tree=blockTrees(p.blocks,items)
  if(!tree.length)return release()
  const start=p.blocks.indexOf(tree[0]),last=p.blocks.indexOf(tree.at(-1))
  if(start<0||last<0)return release()
  if(command==='copy'){copyText(markdown(p,tree));return}
  if(p.locked)return
  if(command!=='up'&&command!=='down'&&!canEditStructure(p)&&
    (typeof command==='function'?items:tree).some(protectedBlock))return
  if(command==='delete')return removeBlocks(p,items)
  release()
  let after,chosen=items
  change(title(p),()=>{
    if(command==='duplicate'){
      chosen=duplicateTrees(S.doc,p,tree,L(' 副本',' copy'))
      after=[chosen[0],chosen.at(-1)]
    }else if(command==='indent'||command==='outdent'){
      indentTrees(p.blocks,tree,command==='outdent'?-1:1)
      after=[items[0],items.at(-1)]
    }else if(command==='up'||command==='down'){
      shiftSelectedBlocks(p.blocks,items,command==='up'?-1:1)
      after=[items[0],items.at(-1)]
    }else if(typeof command==='function'){
      for(const b of items)command(b)
    }
  },true,p)
  if(after)selectBlocks(p,after[0],after[1],chosen.map(b=>b.id))
}
export function selectBlocks(p,first,last=first,ids=null){
  if(p.database||!first||!last)return
  release(true);
  (document.activeElement as HTMLElement | null)?.blur?.()
  getSelection().removeAllRanges()
  $('#format').replaceChildren()
  current={page:p.id,start:first.id,end:last.id,ids:ids&&new Set(ids)}
  const items=selection(p)
  if(!items.length)return release()
  const picked=new Set(items.map(b=>b.id))
  for(const el of $$('[data-doc="'+p.id+'"] .block[data-bid]'))if(picked.has(el.dataset.bid))el.classList.add('block-picked')
  const editTree=!p.locked&&canEditBlockTree(p,items)
  const bar=div('block-toolbar format-bar',
    span('bulk-count',items.length+L(' 个内容块',' blocks')),
    S.team?.ai?.availableSource(p)?[
      btn('boundlessAI','询问 AI',()=>{
        const panel=$('.bl-pane[data-pane="chat"]')
        if(panel)panel.dispatchEvent(new Event('bl:ask-selection'))
        else S.team.ai.chat().catch(err=>toast(err.message))
      },'btn small','在右侧询问这些区块',16),
      S.team.canEdit(p)?ib('bulb','就地编辑所选文字',()=>S.team.ai.multi(p,items)):null,
    ]:null,
    p.locked||!items.some(b=>['text','h1','h2','h3','todo','bullet','number','toggle','quote','callout','code'].includes(b.type))?null:ib('refresh',L('转换为','Turn into'),(e,t)=>S.convertBlocks?.(p,items,t)),
    !editTree?null:ib('corner',L('移动到','Move to'),()=>S.moveBlocks?.(p,items)),
    !editTree?null:ib('duplicate',L('创建副本','Duplicate'),()=>run(p,items,'duplicate')),
    ib('code',L('复制为 Markdown','Copy as Markdown'),()=>run(p,items,'copy')),
    p.locked?null:[!canEditStructure(p)&&items.some(protectedBlock)?null:ib('palette',L('颜色','Color'),(e,t)=>{
      const first=items[0],same=items.every(b=>b.color===first.color&&!!b.bg===!!first.bg)
      const active=same?{fg:first.bg?'':first.color||'',bg:first.bg?first.color||'':''}:undefined
      pop(t,colorList((color,bg)=>run(p,items,b=>{b.color=color;b.bg=!!color&&bg}),active),
        {width:242,above:true,sheet:true,cls:'palette-pop'})
    }),
    ib('sortUp',L('上移','Move up'),()=>run(p,items,'up')),
    ib('sortDown',L('下移','Move down'),()=>run(p,items,'down')),
    editTree?ib('trash',L('删除','Delete'),()=>run(p,items,'delete')):null],
    ib('x',L('取消选择','Deselect'),release))
  document.body.append(bar)
  const rect=node(p,items[0])?.closest('.scroller')?.getBoundingClientRect()
  if(rect){
    bar.style.left=(rect.left+rect.width/2)+'px'
    bar.style.maxWidth=Math.max(200,rect.width-18)+'px'
  }
  announce()
}
function extend(p,b){
  const first=active()===p?p.blocks.find(x=>x.id===current.start):null
  selectBlocks(p,first||b,b)
}
function editSelection(e){
  const p=active()
  if(!p||isModal()||hasPop()||e.isComposing||e.defaultPrevented||e.target.closest?.('.bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))return
  const items=selection(p)
  if(!items.length)return release()
  const key=e.key,mod=e.ctrlKey||e.metaKey
  if(key==='Escape'){stop(e);release();return}
  if(key==='Enter'){stop(e);release();S.focusBlock(p,items[0]);return}
  if(mod&&key.toLowerCase()==='a'){stop(e);selectBlocks(p,p.blocks[0],p.blocks.at(-1));return}
  if(mod&&e.altKey&&/^Digit[0-8]$/.test(e.code)&&!p.locked){
    const type=['text','h1','h2','h3','todo','bullet','number','toggle','code'][Number(e.code.at(-1))]
    stop(e);S.turnBlocksType?.(p,items,type);return
  }
  if(mod&&key.toLowerCase()==='d'){stop(e);run(p,items,'duplicate');return}
  if(mod&&key.toLowerCase()==='z'){release();return}
  if(['Delete','Backspace'].includes(key)){stop(e);run(p,items,'delete');return}
  if(key==='Tab'){stop(e);run(p,items,e.shiftKey?'outdent':'indent');return}
  if(['ArrowUp','ArrowDown'].includes(key)){
    stop(e)
    const dir=key==='ArrowDown'?1:-1
    if(mod||e.altKey){run(p,items,dir===1?'down':'up');return}
    const visible=new Set(Array.from($$('[data-doc="'+p.id+'"] .block[data-bid]'),el=>el.dataset.bid))
    let idx=p.blocks.findIndex(b=>b.id===current.end)
    if(idx<0)return release()
    do{idx+=dir}while(p.blocks[idx]&&!visible.has(p.blocks[idx].id))
    const next=p.blocks[idx]
    if(!next)return
    if(e.shiftKey)extend(p,next)
    else selectBlocks(p,next)
    node(p,next)?.scrollIntoView({block:'nearest'})
  }
}
export function setupSelection(){
  Object.assign(S,{selectBlocks,releaseBlocks:release,extendBlocks:extend,blockSelection:snapshot})
  document.addEventListener('pointerdown',e=>{
    if((e.target as any).closest('.block-toolbar,#pop,#dialog,.bl-pane,.pick-layer,.bl-floating-ai,.bl-draft-stage'))return
    const el=(e.target as any).closest('.block')
    if(current&&e.shiftKey&&el&&el.closest('[data-doc]')?.dataset.doc===current.page){
      const p=active()
      stop(e);extend(p,p.blocks.find(b=>b.id===el.dataset.bid));return
    }
    if(current)release()
    beginMarquee(e)
  },true)
  document.addEventListener('keydown',editSelection)
  for(const event of ['copy','cut'])document.addEventListener(event,e=>{
    const p=active()
    if(!p||isModal()||hasPop()||(e.target as any).closest?.('.bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))return
    const items=selection(p)
    if(!items.length||!(e as ClipboardEvent).clipboardData)return
    stop(e);(e as ClipboardEvent).clipboardData.setData('text/plain',markdown(p,blockTrees(p.blocks,items)))
    if(event==='cut'&&!p.locked)run(p,items,'delete')
  })
}
// Rectangle coordinates are relative to the scrollable page. In the outside
// gutter a purely vertical drag picks rows too. Inside columns, test both axes.
export function blockHits(rows,x0,y0,x1,y1){
  const t=Math.min(y0,y1),b=Math.max(y0,y1)
  const l=Math.min(x0,x1),r=Math.max(x0,x1)
  const vertical=rows.filter(item=>item.bottom>t&&item.top<b)
  const direct=vertical.filter(item=>item.right>=l&&item.left<=r)
  if(direct.length||!vertical.length)return direct
  let distance=Infinity
  for(const item of vertical)distance=Math.min(distance,Math.max(item.left-r,l-item.right))
  return vertical.filter(item=>Math.max(item.left-r,l-item.right)<=distance+12)
}

let cancelDrag
function beginMarquee(e){
  if(!e.isPrimary||e.button!==0||e.pointerType==='touch'||e.shiftKey||e.metaKey||e.ctrlKey||e.altKey||
     isModal()||hasPop()||S.drag)return
  const origin=e.target,doc=origin.closest('article[data-doc]'),scroller=doc?.closest('.scroller')
  if(!doc||!scroller||origin.closest('input,textarea,select,button:not(.page-link),a,.block-handle,.simple-table,.database,.page-header,.page-title,.cover,.starter,.row-props,.media-tools,.media-handle,video,audio,iframe,.code-head,.bl-inline-writer,.block-comment,.toc,.resize'))return
  const p=S.doc?.pages[doc.dataset.doc]
  if(!p||p.database)return
  const first=origin.closest('.block[data-bid]'),body=doc.querySelector('.blocks')
  if(!body||!body.children.length)return
  const fromText=first&&origin.closest('.rich,.caption,.simple-edit')
  const firstRect=first?.getBoundingClientRect()
  const pointer=e.pointerId,viewport=scroller.getBoundingClientRect(),top=viewport.top
  const x0=e.clientX,y0=e.clientY,base=scroller.scrollTop
  if(!first&&y0<body.getBoundingClientRect().top-32)return
  cancelDrag?.()
  const events=new AbortController(),signal=events.signal
  let x=x0,y=y0,selected=[],rows=[],band,raf=0,started=false,last=0,dirty=true
  const listen=(target,type,fn)=>target.addEventListener(type,fn,{capture:true,signal})
  const localY=sy=>sy-top+scroller.scrollTop
  const anchor=y0-top+base
  function collect(){
    rows=$$('.block[data-bid]',body).flatMap(el=>{
      const r=el.getBoundingClientRect()
      return r.height&&r.width?[{el,id:el.dataset.bid,top:localY(r.top),bottom:localY(r.bottom),left:r.left,right:r.right}]:[]
    })
    dirty=false
  }
  function paint(){
    if(!doc.isConnected||S.doc.pages[p.id]!==p)return finish(false)
    if(dirty)collect()
    const sy=clamp(y,top,viewport.bottom),sx=clamp(x,viewport.left,viewport.right)
    const hits=blockHits(rows,x0,anchor,sx,localY(sy))
    const a=new Set(selected),b=new Set(hits)
    for(const r of selected)if(!b.has(r))r.el.classList.remove('block-picked')
    for(const r of hits)if(!a.has(r))r.el.classList.add('block-picked')
    selected=hits
    const originY=clamp(anchor+top-scroller.scrollTop,top,viewport.bottom)
    Object.assign(band.style,{left:Math.min(x0,sx)+'px',top:Math.min(originY,sy)+'px',
      width:Math.max(2,Math.abs(sx-x0))+'px',height:Math.max(2,Math.abs(sy-originY))+'px'})
  }
  function frame(t){
    raf=0
    if(signal.aborted||!started)return
    const edge=38
    const speed=clamp((y-viewport.bottom+edge)/edge,0,1)-clamp((top+edge-y)/edge,0,1)
    const old=scroller.scrollTop
    if(speed)scroller.scrollTop+=speed*Math.min(32,last?t-last:16)*1.15
    last=t
    paint()
    if(speed&&scroller.scrollTop!==old&&!raf&&!signal.aborted)raf=requestAnimationFrame(frame)
  }
  function refresh(){if(started&&!raf)raf=requestAnimationFrame(frame)}
  function move(ev){
    if(ev.pointerId!==pointer)return
    if(!(ev.buttons&1))return finish(false)
    x=ev.clientX;y=ev.clientY
    if(!started){
      if(Math.hypot(x-x0,y-y0)<5)return
      // Let the browser place a caret and select text until a *different*
      // block is reached. The original down event is never cancelled.
      if(fromText){
        const at=document.elementFromPoint(x,y)?.closest('.block[data-bid]')
        if(at===first||(!at&&y>=firstRect.top-3&&y<=firstRect.bottom+3))return
      }
      if(!doc.isConnected||S.drag)return finish(false)
      if(doc.contains(document.activeElement))(document.activeElement as HTMLElement).blur()
      if(signal.aborted||!doc.isConnected||S.drag)return finish(false)
      getSelection()?.removeAllRanges()
      $('#format').replaceChildren()
      band=div('block-marquee')
      band.setAttribute('aria-hidden','true')
      document.body.append(band)
      started=true
      doc.classList.add('block-sweeping')
      if(ev.isTrusted&&doc.isConnected)try{doc.setPointerCapture(pointer)}catch{}
    }
    if(ev.cancelable)ev.preventDefault()
    refresh()
  }
  function finish(apply){
    if(signal.aborted)return
    events.abort()
    cancelDrag=null
    cancelAnimationFrame(raf)
    if(!started)return
    if(doc.hasPointerCapture(pointer))doc.releasePointerCapture(pointer)
    doc.classList.remove('block-sweeping')
    band?.remove()
    band=null
    for(const r of selected)r.el.classList.remove('block-picked')
    const guard=ev=>{if(ev.detail>0){ev.preventDefault();ev.stopImmediatePropagation()}}
    document.addEventListener('click',guard,{capture:true,once:true})
    setTimeout(()=>document.removeEventListener('click',guard,true),80)
    if(!apply||!doc.isConnected||!selected.length||S.doc.pages[p.id]!==p)return
    const ids=selected.map(item=>item.id)
    const byId=new Map(p.blocks.map(item=>[item.id,item]))
    const [a,b]=y<y0?[ids.at(-1),ids[0]]:[ids[0],ids.at(-1)]
    selectBlocks(p,byId.get(a),byId.get(b),ids)
  }
  cancelDrag=()=>finish(false)
  listen(document,'pointermove',move)
  listen(document,'pointerup',ev=>{
    if(ev.pointerId!==pointer)return
    if(started){x=ev.clientX;y=ev.clientY;paint()}
    finish(true)
  })
  listen(document,'pointercancel',ev=>{if(ev.pointerId===pointer)finish(false)})
  listen(doc,'lostpointercapture',ev=>{if(ev.pointerId===pointer&&ev.target===doc)finish(false)})
  window.addEventListener('blur',cancelDrag,{signal})
  listen(window,'resize',cancelDrag)
  listen(scroller,'scroll',refresh)
  listen(doc,'dragstart',ev=>{
    if(started||origin.closest('.page-link'))ev.preventDefault()
    else finish(false)
  })
  listen(doc,'selectstart',ev=>{if(started)ev.preventDefault()})
  listen(window,'keydown',ev=>{if(started&&ev.key==='Escape'){stop(ev);finish(false)}})
}
