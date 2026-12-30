import type {EditorCommandsController} from './editor-commands.js'
import type {Block,Page} from './types.js'
import type {RectLike} from './ui.js'
import {S,change,changeSinglePage,typing,title,canEditStructure,viewOwner} from './state.js'
import {col,createDB,row,clamp,colors,same,trashed} from './model.js'
import {$,$$,h,div,ib,item,line,toggle,pop,label,L,stop,pos,dragResize,confirmAction,copyText,dismiss,isModal,hasPop,isComposingInput,submenu,closeFlyout,input,note,toast} from './ui.js'
import {cleanHTML,fillRich,plain,caret,offsetOf,pointOffset,editorText,textHTML,colorList,privateRefs,isFormatInput} from './rich.js'
import {cellKey,rectangle,multipleCells,intersects,eachCell,spanIndex,includeSpans,mergeCells,unmergeCells,colorCells,transformAxis,moveAxisBand,serializeTableRange,parseTableClipboard,pasteTouches} from './cells.js'
import {inheritSlot} from './page-layout.js'
import {tableEdit} from './motion.js'
import {showTableAxis,tableHandles} from './table-drag.js'

type Axis='row'|'col'
type Coord=[number,number]
type CellRange=ReturnType<typeof rectangle>
type TableBlock=Block&{
  cells:string[][]
  widths:number[]
  first?:boolean
  merges?:CellRange[]
  cellColors?:Record<string,{fg?:string;bg?:string}>
}

interface TableActions {
  p:Page
  b:TableBlock
  root:HTMLElement
  current:()=>boolean
  insert:(axis:Axis,index:number,copy?:number)=>void
  remove:(axis:Axis,index:number)=>void
  clearText:(range:CellRange)=>void
}
const mountedTables=new WeakMap<HTMLElement,TableActions>()

export function simpleData(rows=3,cols=3){
  return {cells:Array.from({length:rows},()=>Array<string>(cols).fill('')),widths:Array<number>(cols).fill(Math.floor(690/cols)),header:false,first:false}
}
function convert(p:Page,b:TableBlock){
  const doc=S.doc
  if(!doc||doc.pages[p.id]!==p||p.locked||!p.blocks.includes(b)||!canEditStructure(p))return
  change(L('转换为数据库','Turn into database'),()=>{
    const headers=b.header?b.cells[0]:[]
    const cols=b.cells[0].map((_x,i)=>col(i?'text':'title',plain(headers[i])||(i?L('列 ','Column ')+(i+1):L('名称','Name')),b.widths[i]))
    const next=createDB(doc,p,L('新数据库','New database'),cols)
    inheritSlot(next,b)
    if(b.depth)next.depth=b.depth
    const db=doc.dbs[next.db]
    for(const cells of b.cells.slice(b.header?1:0)){
      const props:Record<string,string>={}
      cells.slice(1).forEach((v,i)=>props[cols[i+1].id]=plain(v))
      row(doc,db,plain(cells[0]),props)
    }
    p.blocks.splice(p.blocks.indexOf(b),1,next)
  },true,p)
}
function warnProtected(){
  toast(L('受保护的引用需要保留在原单元格，未应用本次操作','Protected references must stay in their original cells. No changes made.'))
}
// Keep the outer block mounted. The grid owns the cell and resize handlers,
// so rebuild it on shape changes and keep the already resized grid on release.
function paintCells(p:Page,b:TableBlock,root:HTMLElement,range:CellRange,color:string,bg:boolean){
  const next={cells:b.cells,cellColors:b.cellColors&&structuredClone(b.cellColors)}
  colorCells(next,range,color,bg)
  if(!same(next.cellColors,b.cellColors))editTable(p,b,root,()=>{b.cellColors=next.cellColors})
}
function editTable(p:Page,b:TableBlock,root:HTMLElement,mutate:()=>void,repaint=true){
  if(!root.isConnected||p.locked||S.team&&!S.team.canEdit(p)||!p.blocks.includes(b))return
  const row=root.parentElement
  if(p.database||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId||
     !row?.classList.contains('b-table')||row.dataset.bid!==b.id){
    change(title(p),mutate,repaint,p,'','page')
    return
  }
  let applied=false
  changeSinglePage(p,()=>{mutate();applied=true})
  if(!applied||S.doc?.pages[p.id]!==p)return
  if(repaint){
    S.releaseBlocks?.()
    if(!root.isConnected||root.parentElement!==row)return S.render()
    const left=root.scrollLeft
    const fresh=simpleTable(p,b,Boolean(p.locked||S.team&&!S.team.canEdit(p)))
    root.replaceWith(fresh)
    if(left)fresh.scrollLeft=left
  }
  if(p.db)S.recordBodyChanged?.(p,true)
}
export function simpleTable(p:Page,b:TableBlock,locked:boolean,commands?:EditorCommandsController<Block,Page>){
  const root:HTMLElement=div('simple-table')
  root.dataset.scrollKey='simple:'+p.id+':'+b.id
  const n=b.cells[0].length,m=b.cells.length
  const table:HTMLTableElement=h('table',{class:'simple-grid'+(b.header?' has-header':'')+(b.first?' has-first':'')})
  const colgroup=h('colgroup')
  for(let i=0;i<n;i++)colgroup.append(h('col',{style:{width:b.widths[i]+'px'}}))
  const resize=()=>table.style.width=b.widths.reduce((s,n)=>s+n,0)+'px'
  resize()
  const spans=spanIndex(b)
  const protectedCells:Array<[number,number]>=[]
  function blocked(touches:(y:number,x:number)=>boolean){
    if(!protectedCells.some(([y,x])=>touches(y,x)))return false
    warnProtected()
    return true
  }
  const get=(y:number,x:number):HTMLElement|null=>{
    const region=spans.get(cellKey(y,x))
    return $('.simple-edit[data-coord="'+(region?.top??y)+'-'+(region?.left??x)+'"]',root)
  }
  function focus(y:number,x:number,where:'all'|'end'='all'){
    queueMicrotask(()=>caret($('[data-doc="'+p.id+'"] .block[data-bid="'+b.id+'"] [data-coord="'+y+'-'+x+'"]'),where))
  }
  function insert(axis:Axis,index:number,copy=-1){
    flushActive()
    if(blocked((y,x)=>{
      const i=axis==='row'?y:x
      return i>=index||i===copy
    }))return
    tableEdit(root,axis,'insert',index,copy,()=>editTable(p,b,root,()=>transformAxis(b,axis,'insert',index,copy)))
    focus(axis==='row'?index:0,axis==='col'?index:0)
  }
  function remove(axis:Axis,index:number){
    flushActive()
    const row=axis==='row'
    if(blocked((y,x)=>{
      const i=row?y:x
      if(i!==index)return i>index
      // Deleting the first row/column of a span keeps the anchor in place.
      const span=spans.get(cellKey(y,x))
      return !(span&&span.top===y&&span.left===x&&(row?span.bottom>y:span.right>x))
    }))return
    if((row?m:n)===1)return S.removeBlock?.(p,b)
    tableEdit(root,axis,'delete',index,-1,()=>editTable(p,b,root,()=>transformAxis(b,axis,'delete',index)))
  }
  let selection:CellRange|null=null,start:Coord|null=null,end:Coord|null=null
  function clearHighlight(){
    for(const td of $$('.simple-picked',root))td.classList.remove('simple-picked')
    selection=start=end=null
  }
  function selectCells(y:number,x:number){
    if(!start)start=[y,x]
    end=[y,x];selection=includeSpans(b,rectangle(start[0],start[1],y,x))
    getSelection()?.removeAllRanges()
    for(const td of $$('td',root)){
      const at=td.dataset.at
      if(!at)continue
      const [i,j]=at.split(':').map(Number)
      td.classList.toggle('simple-picked',intersects(selection,rectangle(i,j)))
    }
  }
  function selectedText(r:CellRange){
    return serializeTableRange(b,r,plain)
  }
  function clearText(r:CellRange,refocus=false){
    flushActive()
    if(blocked((y,x)=>intersects(r,rectangle(y,x))))return
    let any=false
    eachCell(r,(i:number,j:number)=>{if(b.cells[i][j])any=true})
    if(any)editTable(p,b,root,()=>eachCell(r,(i:number,j:number)=>b.cells[i][j]=''))
    if(refocus)focus(r.top,r.left)
  }
  // Popovers live outside the editor. After a peer inserts a paragraph the
  // original table can be detached even though the table itself is unchanged.
  // Coordinates have no stable IDs, so never reuse them across table edits.
  function menuAction(){
    const ownsView=viewOwner()
    return (action:(live:TableActions)=>void)=>{
      const mounted=root.isConnected&&current()?root:$$<HTMLElement>('.simple-table').find(el=>
        el.dataset.scrollKey===root.dataset.scrollKey&&!el.closest('.leaving'))
      const live=mounted&&mountedTables.get(mounted)
      if(!ownsView()||!live?.current()||trashed(S.doc,live.p)||live.p.id!==p.id||live.b.id!==b.id||
        live.b!==b&&!same(live.b,b)){
        toast(L('表格或权限已变化，本次未保存。请重新选择。','The table or permissions changed. Select the cells again.'))
        return
      }
      action(live)
    }
  }
  function cellMenu(y:number,x:number,anchor:RectLike){
    if(locked)return
    flushActive()
    if(selection&&!intersects(selection,rectangle(y,x)))clearHighlight()
    const run=menuAction()
    const r:CellRange=selection||includeSpans(b,rectangle(y,x))
    const merged=(b.merges||[]).some(span=>intersects(span,r))
    const sameSpan=spans.get(cellKey(y,x))
    const canMerge=multipleCells(r)&&(!sameSpan||(['top','left','bottom','right'] as const).some(k=>r[k]!==sameSpan[k]))
    function merge(){
      if(blocked((i,j)=>(i!==r.top||j!==r.left)&&intersects(r,rectangle(i,j))))return
      let loss=false
      eachCell(r,(i:number,j:number)=>{if((i!==r.top||j!==r.left)&&plain(b.cells[i][j]).trim())loss=true})
      const apply=()=>run(({p,b,root})=>{editTable(p,b,root,()=>mergeCells(b,r));focus(r.top,r.left,'end')})
      if(!loss)return apply()
      confirmAction(L('合并单元格？','Merge cells?'),L('将保留左上角单元格的内容，清空其余所选单元格。可以撤销。','Keep the top-left cell and clear the other selected values. You can undo this.'),apply,L('合并','Merge'))
    }
    const tint=()=>{
      const current=b.cellColors?.[cellKey(r.top,r.left)]
      const active=multipleCells(r)?undefined:{fg:current?.fg||'',bg:current?.bg||''}
      pop(anchor,colorList((color:string,bg:boolean)=>run(({p,b,root})=>paintCells(p,b,root,r,color,bg)),active),
        {width:242,sheet:true,cls:'palette-pop'})
    }
    pop(anchor,[label((r.bottom-r.top+1)+' × '+(r.right-r.left+1)),
      canMerge?item('table',L('合并单元格','Merge cells'),()=>run(merge)):null,
      merged?item('table',L('取消合并','Unmerge cells'),()=>run(({p,b,root})=>editTable(p,b,root,()=>unmergeCells(b,r)))):null,
      item('palette',L('颜色','Color'),()=>run(tint)),item('duplicate',L('复制所选内容','Copy selection'),()=>run(()=>copyText(selectedText(r)))),
      item('x',L('清空内容','Clear contents'),()=>run(t=>t.clearText(r))),line(),
      item('plus',L('在下方插入行','Insert row below'),()=>run(t=>t.insert('row',r.bottom+1))),
      item('plus',L('在右侧插入列','Insert column right'),()=>run(t=>t.insert('col',r.right+1)))],{width:210})
  }
  function begin(e:PointerEvent,y:number,x:number){
    if(locked||e.button!==0||!(e.target instanceof Element)||e.target.closest('button,a,.simple-resize'))return
    if(e.shiftKey&&start){stop(e);selectCells(y,x);return}
    clearHighlight();start=[y,x]
    if(e.pointerType!=='mouse')return
    const controller=new AbortController(),opts={signal:controller.signal}
    window.addEventListener('pointermove',ev=>{
      if(!(ev.buttons&1))return controller.abort()
      const dest=ev.target instanceof Element?ev.target.closest<HTMLTableCellElement>('td[data-at]'):null
      if(!dest||!table.contains(dest))return
      const at=dest.dataset.at
      if(!at)return
      const [i,j]=at.split(':').map(Number)
      if(!selection&&i===y&&j===x||end&&i===end[0]&&j===end[1])return
      stop(ev);selectCells(i,j)
    },opts)
    const finish=()=>{
      controller.abort()
      if(selection){get(y,x)?.focus({preventScroll:true});getSelection()?.removeAllRanges()}
    }
    window.addEventListener('pointerup',finish,opts)
    window.addEventListener('pointercancel',finish,opts)
    window.addEventListener('blur',finish,opts)
  }
  root.addEventListener('focusout',e=>{
    if(e.relatedTarget instanceof Element&&!root.contains(e.relatedTarget)&&!e.relatedTarget.closest('#pop,#format,#dialog'))clearHighlight()
  })
  for(const action of ['cut','copy'] as const)root.addEventListener(action,e=>{
    if(!selection||!multipleCells(selection))return
    stop(e)
    if(!root.isConnected||!e.clipboardData||action==='cut'&&(!interactive()||root.classList.contains('axis-dragging')))return
    flushActive()
    e.clipboardData.setData('text/plain',selectedText(selection))
    if(action==='cut')clearText(selection,true)
  })
  function tools(target:HTMLButtonElement){
    flushActive()
    const run=menuAction()
    const whole=(fn?: (p:Page,b:TableBlock)=>void)=>()=>run(({p,b})=>protectedCells.length?warnProtected():fn?.(p,b))
    pop(target,[toggle(L('标题行','Header row'),b.header,(v:boolean)=>run(({p,b,root})=>editTable(p,b,root,()=>b.header=v)),'table'),
      toggle(L('标题列','Header column'),b.first,(v:boolean)=>run(({p,b,root})=>editTable(p,b,root,()=>b.first=v)),'panel'),
      line(),item('maximize',L('适应页面宽度','Fit to page width'),()=>run(({p,b,root})=>{
        const target=Math.max(70,Math.floor((root.clientWidth-4)/n))
        if(b.widths.some(w=>w!==target))editTable(p,b,root,()=>b.widths.fill(target))
      })),
      canEditStructure(p)?item('table',L('转换为数据库','Turn into database'),whole(convert)):null,
      item('duplicate',L('创建副本','Duplicate'),whole(S.duplicateBlock)),
      item('trash',L('删除表格','Delete table'),whole(S.removeBlock),null,'danger')])
  }
  const current=()=>S.doc?.pages[p.id]===p&&p.blocks.includes(b)&&!locked&&!p.locked&&(!S.team||S.team.canEdit(p))
  const interactive=()=>current()&&!isComposingInput()&&!isModal()&&!hasPop()&&!root.closest('.leaving,[inert]')
  // fillRich resolves mention titles and normalizes markup. Only user edits are writes.
  const rendered=new WeakMap<HTMLElement,string>()
  function syncCell(edit:HTMLElement,y:number,x:number,format=false){
    if(!edit?.isConnected||!current()||isComposingInput(edit))return
    const html=edit.innerHTML,original=b.cells[y]?.[x]
    if(html===rendered.get(edit)||original==null)return
    const next=cleanHTML(html)
    if(privateRefs(original)!==privateRefs(next)){
      fillRich(edit,original)
      rendered.set(edit,edit.innerHTML)
      return warnProtected()
    }
    rendered.set(edit,html)
    if(original!==next)typing(p,format?'':b.id+'-'+y+'-'+x,()=>b.cells[y][x]=next)
    if(commands&&edit===document.activeElement&&!format){
      const match=editorText(edit).slice(0,offsetOf(edit)).match(/[@＠]([^@＠\s]{0,36})$/)
      if(match)commands.mention(p,b,edit,match)
      else commands.dismissIfFor(edit)
    }
  }
  const isHTMLEl=(v:unknown):v is HTMLElement=>!!v&&typeof v==='object'&&'classList' in v&&'blur' in v&&typeof v.blur==='function'
  function flushActive(){
    const active=document.activeElement
    if(!isHTMLEl(active)||!active.classList.contains('simple-edit')||isComposingInput(active))return
    if(!root.contains(active))return active.blur()
    const [y,x]=(active.dataset.coord||'').split('-').map(Number)
    if(Number.isInteger(y)&&Number.isInteger(x))syncCell(active,y,x)
  }
  function axisMenu(target:HTMLButtonElement,axis:Axis,i:number){
    if(!current()||!root.isConnected)return
    flushActive()
    clearHighlight()
    const row=axis==='row',header=row?'header':'first'
    const range=row?rectangle(i,0,i,n-1):rectangle(0,i,m-1,i)
    const run=menuAction()
    const act=(fn:(t:TableActions)=>void)=>()=>run(fn)
    const choices:HTMLElement[]=[
      ...(i===0?[toggle(row?L('标题行','Header row'):L('标题列','Header column'),b[header],(v:boolean)=>{
        dismiss()
        run(({p,b,root})=>editTable(p,b,root,()=>b[header]=v))
      },row?'table':'panel')]:[]),
      submenu('paint',L('颜色','Color'),()=>colorList((color:string,bg:boolean)=>{
        run(({p,b,root})=>paintCells(p,b,root,range,color,bg))
      }),{mobileSheet:true}),
      item(row?'up':'insertLeft',row?L('在上方插入','Insert above'):L('在左侧插入','Insert left'),act(t=>t.insert(axis,i))),
      item(row?'down':'insertRight',row?L('在下方插入','Insert below'):L('在右侧插入','Insert right'),act(t=>t.insert(axis,i+1))),
      item('duplicate',row?L('复制行','Duplicate row'):L('复制列','Duplicate column'),act(t=>t.insert(axis,i+1,i))),
      item('x',L('清空内容','Clear contents'),act(t=>t.clearText(range))),
      item('trash',row?L('删除行','Delete row'):L('删除列','Delete column'),act(t=>t.remove(axis,i)),null,'danger')
    ]
    const body=div('axis-actions',choices)
    const search=input('',L('搜索操作…','Search actions…'),(value:string)=>{
      closeFlyout(false,true)
      const q=value.trim().toLowerCase()
      const matches=choices.filter(node=>(node.textContent||'').toLowerCase().includes(q))
      for(const choice of choices)choice.classList.remove('current')
      if(q)matches[0]?.classList.add('current')
      body.replaceChildren(...(matches.length?matches:[note(L('没有找到操作','No matching actions'))]))
      panel.reposition?.()
    },{autocomplete:'off'})
    const desktop=matchMedia('(hover:hover)').matches
    if(!desktop)target.focus({preventScroll:true})
    const release=showTableAxis(table,b,target)
    const panel=pop(target,[div('page-menu-search',search),body],
      {width:238,sheet:true,cls:'axis-menu',focus:desktop?search:null,close:release})
  }
  function handle(axis:Axis,i:number){
    const el:HTMLButtonElement=ib('grip',axis==='row'?L('行操作','Row actions'):L('列操作','Column actions'),(_e:MouseEvent,t:HTMLButtonElement)=>axisMenu(t,axis,i),'simple-grip '+axis,14)
    el.dataset.track=String(i)
    el.setAttribute('aria-description',axis==='col'?L('第 '+(i+1)+' 列，拖动调整顺序','Column '+(i+1)+', drag to reorder'):L('第 '+(i+1)+' 行，拖动调整顺序','Row '+(i+1)+', drag to reorder'))
    el.classList.add('touch-grip')
    el.setAttribute('aria-haspopup','dialog')
    el.setAttribute('aria-expanded','false')
    el.draggable=false
    el.oncontextmenu=stop
    return el
  }
  function key(event:KeyboardEvent,y:number,x:number,el:HTMLElement){
    if(event.isComposing||locked||commands?.commandKeys(event,el)||hasPop()||isModal()||root.classList.contains('axis-dragging'))return
    const d=event.shiftKey?-1:1,k=event.key
    if(event.shiftKey&&k==='F10'){stop(event);cellMenu(y,x,pos(el));return}
    if((event.metaKey||event.ctrlKey)&&!event.altKey&&k.toLowerCase()==='a'){
      const s=getSelection()
      const full=!el.textContent||(s?.rangeCount&&s.toString().length>=el.textContent.length)
      if(full){
        stop(event)
        start=[0,0]
        selectCells(m-1,n-1)
        return
      }
    }
    if(event.shiftKey&&k.startsWith('Arrow')){
      stop(event)
      if(!start)start=[y,x]
      const [i,j]=end||[y,x]
      selectCells(clamp(i+(k==='ArrowDown'?1:k==='ArrowUp'?-1:0),0,m-1),clamp(j+(k==='ArrowRight'?1:k==='ArrowLeft'?-1:0),0,n-1))
      return
    }
    if(selection&&['Delete','Backspace'].includes(k)){stop(event);clearText(selection,true);return}
    if(selection&&k==='Escape'){stop(event);clearHighlight();caret(el);return}
    if(selection&&!['Meta','Control','Shift','Alt'].includes(k)&&!event.metaKey&&!event.ctrlKey)clearHighlight()
    const region=spans.get(cellKey(y,x))
    let yy=y,xx=x
    if(k==='Tab'){
      do{xx+=d;if(xx>=n){xx=0;yy++}else if(xx<0){xx=n-1;yy--}}
      while(yy>=0&&yy<m&&get(yy,xx)===el)
    }
    else if(k==='Enter'&&!event.shiftKey)yy=(region?.bottom??y)+1
    else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(k)){
      const s=getSelection()
      if(!s?.isCollapsed||!s.rangeCount||!s.anchorNode)return
      const pos=pointOffset(el,s.anchorNode,s.anchorOffset)
      const content=editorText(el).replace(/\n$/,'')
      if(k==='ArrowLeft'&&pos===0)xx--
      else if(k==='ArrowRight'&&pos>=content.length)xx=(region?.right??x)+1
      else if(k==='ArrowUp'||k==='ArrowDown'){
        const up=k==='ArrowUp'
        if((up?content.slice(0,pos):content.slice(pos)).includes('\n'))return
        const range=s.getRangeAt(0), box=range.getBoundingClientRect()
        const all=range.cloneRange()
        all.selectNodeContents(el)
        const lines=all.getBoundingClientRect()
        if(box.height&&(up?box.top-lines.top:lines.bottom-box.bottom)>box.height/2)return
        yy=up?y-1:(region?.bottom??y)+1
      }else return
    }else if(k==='Escape'){
      stop(event)
      const panel=el.closest<HTMLElement>('.peek-panel')
      el.blur()
      if(panel?.isConnected)panel.focus({preventScroll:true})
      return
    }
    else return
    stop(event)
    if(yy===m&&(k==='Tab'||k==='Enter'))return insert('row',m)
    start=null
    if(get(yy,xx))caret(get(yy,xx),'all')
  }
  function paste(e:ClipboardEvent,y:number,x:number){
    stop(e)
    if(!root.isConnected||!interactive()||root.classList.contains('axis-dragging')||!e.clipboardData)return
    const {types}=e.clipboardData,text=e.clipboardData.getData('text/plain')
    if(!text&&(!types||!Array.from(types).includes('text/plain')))return
    const parsed=parseTableClipboard(text)
    if(parsed.error!==undefined)return toast(parsed.error==='nul'
      ?L('粘贴内容包含空字符，表格未更改','The clipboard contains a null character. Table unchanged.')
      :L('粘贴内容的引号格式不完整，表格未更改','Check the quotation marks. Table unchanged.'))
    const {rows,cols}=parsed,one=rows.length===1&&cols===1
    const multi=selection&&multipleCells(selection)?selection:null
    if(multi){y=multi.top;x=multi.left}
    const region=multi&&one?multi:rectangle(y,x,y+rows.length-1,x+cols-1)
    const height=Math.max(m,region.bottom+1),width=Math.max(n,region.right+1)
    const limit=S.team?64<<20:S.store?.config?.maxDocument
    // Even an empty JSON matrix needs two quotes and a delimiter per cell.
    // Count a replicated value once per visible destination, not just once.
    if(limit){
      let copies=1
      if(multi&&one){
        copies=0
        eachCell(region,(i:number,j:number)=>{
          const span=spans.get(cellKey(i,j))
          if(!span||span.top===i&&span.left===j)copies++
        })
      }
      let size=height*(3*width+2)+1
      if(size<=limit&&size+text.length*6*copies>limit){
        const encoder=new TextEncoder()
        for(const line of rows)for(const value of line){
          size+=copies*(encoder.encode(JSON.stringify(textHTML(value))).length-2)
        }
      }
      if(size>limit)return toast(L('粘贴后表格超过保存上限，未修改表格','Paste exceeds the storage limit. Table unchanged.'))
    }
    if(parsed.plain&&!multi)return document.execCommand('insertText',false,text)
    const touches=(box:CellRange)=>pasteTouches(region,rows,one,box)
    if(blocked((i,j)=>touches(spans.get(cellKey(i,j))||rectangle(i,j))))return
    flushActive()
    const serial=S.editSerial,access=S.team?.access
    const apply=()=>{
      if(!root.isConnected||!interactive()||S.editSerial!==serial||S.team?.access!==access)return
      editTable(p,b,root,()=>{
        if(one){
          const value=textHTML(rows[0][0])
          eachCell(region,(i:number,j:number)=>{
            const span=spans.get(cellKey(i,j))
            if(!span||span.top===i&&span.left===j)b.cells[i][j]=value
          })
          return
        }
        if(b.merges)b.merges=b.merges.filter(span=>!touches(span))
        while(b.widths.length<width)b.widths.push(160)
        while(b.cells.length<height)b.cells.push([])
        for(const line of b.cells)while(line.length<width)line.push('')
        rows.forEach((line,i)=>line.forEach((value,j)=>b.cells[y+i][x+j]=textHTML(value)))
      })
      focus(y,x)
    }
    const added=height*width-m*n
    if(added>5000)return confirmAction(L('扩展普通表格？','Expand simple table?'),
      L('这次粘贴将新增 '+added+' 个单元格，可能需要一些时间。','Pasting adds '+added+' cells and may take a while.'),
      apply,L('继续粘贴','Continue pasting'))
    apply()
  }
  const body=h('tbody')
  b.cells.forEach((r,y)=>{
    const tr=h('tr')
    r.forEach((value,x)=>{
      if(privateRefs(value))protectedCells.push([y,x])
      const id=cellKey(y,x),region=spans.get(id),tint=b.cellColors?.[id]
      if(region&&(region.top!==y||region.left!==x))return
      const td:HTMLTableCellElement=h('td',{'data-at':id,'data-col':x})
      if(region){td.rowSpan=region.bottom-y+1;td.colSpan=region.right-x+1}
      if(tint?.fg&&colors.includes(tint.fg))td.style.color='var(--t-'+tint.fg+')'
      if(tint?.bg&&colors.includes(tint.bg))td.style.background='color-mix(in srgb,var(--'+tint.bg+(['red','blue'].includes(tint.bg)?'-tag':'')+') 48%,var(--bg))'
      const edit:HTMLElement=fillRich(h('div',{class:'simple-edit','data-coord':y+'-'+x,contenteditable:!locked,role:'textbox','aria-label':L('第 '+(y+1)+' 行，第 '+(x+1)+' 列','Row '+(y+1)+', column '+(x+1)),
        onkeydown:(e:KeyboardEvent)=>key(e,y,x,edit),onpaste:(e:ClipboardEvent)=>paste(e,y,x),
        onblur:()=>syncCell(edit,y,x),onfocusout:()=>syncCell(edit,y,x),
        oncompositionend:()=>syncCell(edit,y,x),oninput:(e:InputEvent)=>syncCell(edit,y,x,isFormatInput(e))}),value)
      td.append(edit)
      if(!locked){
        rendered.set(edit,edit.innerHTML)
        td.onpointerdown=e=>begin(e,y,x)
        td.oncontextmenu=e=>{if(!getSelection()?.isCollapsed&&!selection)return;stop(e);cellMenu(y,x,pos(e))}
        const more:HTMLButtonElement=ib('more',L('单元格菜单','Cell options'),(_e:MouseEvent,button:HTMLButtonElement)=>cellMenu(y,x,pos(button)),'simple-cell-menu tiny',13)
        more.onpointerdown=e=>e.preventDefault()
        td.append(more)
        if(!y){
          const end=region?.right??x
          const total=b.widths.slice(x,end+1).reduce((sum,w)=>sum+w,0)
          let left=0
          for(let i=x;i<=end;i++){
            const grip=handle('col',i)
            if(end>x)grip.style.left='calc('+(left+b.widths[i]/2)/total*100+'% - 11px)'
            left+=b.widths[i]
            td.append(grip)
          }
        }
        if(!x)for(let i=y;i<=(region?.bottom??y);i++){
          const grip=handle('row',i)
          if(td.rowSpan>1)grip.style.top='calc('+(i-y+.5)/td.rowSpan*100+'% - 11px)'
          td.append(grip)
        }
        const grip:HTMLElement=div('simple-resize')
        grip.onpointerdown=e=>{
          if(e.button!==0||e.isPrimary===false||!interactive()||!root.isConnected)return
          flushActive()
          const col=region?.right??x,{cells,widths}=b,start=widths[col]
          let next=start
          const valid=()=>root.isConnected&&interactive()&&b.cells===cells&&b.widths===widths&&widths[col]===start
          const reset=()=>{
            if(!root.isConnected)return
            colgroup.children[col].style.width=b.widths[col]+'px'
            resize()
          }
          const cancel=dragResize(e,(dx:number)=>{
            if(!valid())return cancel()
            next=clamp(Math.round(start+dx),60,950)
            colgroup.children[col].style.width=next+'px'
            table.style.width=(widths.reduce((s,w)=>s+w,0)+next-start)+'px'
          },()=>{
            if(!valid()||next===start)return reset()
            editTable(p,b,root,()=>widths[col]=next,false)
            if(widths[col]!==next)reset()
          },reset)
        }
        td.append(grip)
      }
      tr.append(td)
    })
    body.append(tr)
  })
  table.append(colgroup,body)
  root.append(div('simple-inner',table,!locked?ib('plus',L('添加列','Add column'),()=>insert('col',n),'simple-add-col',14):null,
    !locked?ib('plus',L('添加行','Add row'),()=>insert('row',m),'simple-add-row',14):null))
  if(!locked)mountedTables.set(root,{p,b,root,current,insert,remove,clearText})
  if(!locked)root.append(ib('more',L('表格选项','Table options'),(_e:MouseEvent,t:HTMLButtonElement)=>tools(t),'simple-tools',16))
  if(!locked)tableHandles(root,table,b,{
    current:interactive,
    prepare(){flushActive();clearHighlight()},
    move(axis,from,end,to){
      flushActive()
      if(blocked((y,x)=>{
        const i=axis==='row'?y:x
        return i>=Math.min(from,to)&&i<=Math.max(end,to+end-from)
      }))return
      tableEdit(root,axis,'move',to,from,()=>editTable(p,b,root,()=>moveAxisBand(b,axis,from,end,to)),end-from+1)
    }
  })
  return root
}
