import {S,change,typing,title,canEditStructure} from './state.js'
import {col,createDB,row,clamp,colors} from './model.js'
import {$,$$,h,div,ib,item,line,toggle,pop,label,L,stop,pos,dragResize,confirmAction,copyText,dismiss,isModal,hasPop,isComposingInput,submenu,closeFlyout,input,note,toast} from './ui.js'
import {cleanHTML,fillRich,plain,caret,textHTML,colorList} from './rich.js'
import {cellKey,rectangle,multipleCells,intersects,eachCell,spanIndex,includeSpans,mergeCells,unmergeCells,colorCells,transformAxis,moveAxisBand,serializeTableRange,parseTableClipboard,pasteTouches} from './cells.js'
import {tableEdit} from './motion.js'
import {showTableAxis,tableHandles} from './table-drag.js'
export function simpleData(rows=3,cols=3){
  return {cells:Array.from({length:rows},()=>Array(cols).fill('')),widths:Array(cols).fill(Math.floor(690/cols)),header:false,first:false}
}
function convert(p,b){
  if(S.doc.pages[p.id]!==p||p.locked||!p.blocks.includes(b)||!canEditStructure(p))return
  change(L('转换为数据库','Turn into database'),()=>{
    const headers=b.header?b.cells[0]:[]
    const cols=b.cells[0].map((x,i)=>col(i?'text':'title',plain(headers[i])||(i?L('列 ','Column ')+(i+1):L('名称','Name')),b.widths[i]))
    const next=createDB(S.doc,p,L('新数据库','New database'),cols)
    const db=S.doc.dbs[next.db]
    for(const cells of b.cells.slice(b.header?1:0)){
      const props={}
      cells.slice(1).forEach((v,i)=>props[cols[i+1].id]=plain(v))
      row(S.doc,db,plain(cells[0]),props)
    }
    p.blocks.splice(p.blocks.indexOf(b),1,next)
  },true,p)
}
// The team server restores these ordinals from the original cell at the same coordinates.
function privateRefs(html:string){
  if(!S.team||!html?.includes('data-bl-private'))return ''
  return Array.from(html.matchAll(/<span\b[^>]*\sdata-bl-private="(\d+)"/gi),m=>m[1]).join(',')
}
function warnProtected(){
  toast(L('受保护的引用需要保留在原单元格，未应用本次操作','Protected references must stay in their original cells. No changes made.'))
}
export function simpleTable(p,b,locked){
  const root=div('simple-table')
  root.dataset.scrollKey='simple:'+p.id+':'+b.id
  const n=b.cells[0].length,m=b.cells.length
  const table=h('table',{class:'simple-grid'+(b.header?' has-header':'')+(b.first?' has-first':'')})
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
  const get=(y,x)=>{
    const region=spans.get(cellKey(y,x))
    return $('.simple-edit[data-coord="'+(region?.top??y)+'-'+(region?.left??x)+'"]',root)
  }
  function focus(y,x,where='all'){
    queueMicrotask(()=>caret($('[data-doc="'+p.id+'"] .block[data-bid="'+b.id+'"] [data-coord="'+y+'-'+x+'"]'),where))
  }
  function insert(axis,index,copy=-1){
    flushActive()
    if(blocked((y,x)=>{
      const i=axis==='row'?y:x
      return i>=index||i===copy
    }))return
    tableEdit(root,axis,'insert',index,copy,()=>change(title(p),()=>transformAxis(b,axis,'insert',index,copy),true,p))
    focus(axis==='row'?index:0,axis==='col'?index:0)
  }
  function remove(axis,index){
    flushActive()
    const row=axis==='row'
    if(blocked((y,x)=>{
      const i=row?y:x
      if(i!==index)return i>index
      // Deleting the first row/column of a span keeps the anchor in place.
      const span=spans.get(cellKey(y,x))
      return !(span&&span.top===y&&span.left===x&&(row?span.bottom>y:span.right>x))
    }))return
    if((row?m:n)===1)return S.removeBlock(p,b)
    tableEdit(root,axis,'delete',index,-1,()=>change(title(p),()=>transformAxis(b,axis,'delete',index),true,p))
  }
  let selection=null,start=null,end=null
  function clearHighlight(){
    for(const td of $$('.simple-picked',root))td.classList.remove('simple-picked')
    selection=start=end=null
  }
  function selectCells(y,x){
    if(!start)start=[y,x]
    end=[y,x];selection=includeSpans(b,rectangle(start[0],start[1],y,x))
    getSelection()?.removeAllRanges()
    for(const td of $$('td',root)){
      const [i,j]=td.dataset.at.split(':').map(Number)
      td.classList.toggle('simple-picked',intersects(selection,rectangle(i,j)))
    }
  }
  function selectedText(r){
    return serializeTableRange(b,r,plain)
  }
  function clearText(r,refocus=false){
    flushActive()
    if(blocked((y,x)=>intersects(r,rectangle(y,x))))return
    change(title(p),()=>eachCell(r,(i,j)=>b.cells[i][j]=''),true,p)
    if(refocus)focus(r.top,r.left)
  }
  function cellMenu(y,x,anchor){
    if(locked)return
    flushActive()
    if(selection&&!intersects(selection,rectangle(y,x)))clearHighlight()
    const r=selection||includeSpans(b,rectangle(y,x))
    const merged=(b.merges||[]).some(span=>intersects(span,r))
    const sameSpan=spans.get(cellKey(y,x))
    const canMerge=multipleCells(r)&&(!sameSpan||Object.keys(r).some(k=>r[k]!==sameSpan[k]))
    function merge(){
      if(blocked((i,j)=>(i!==r.top||j!==r.left)&&intersects(r,rectangle(i,j))))return
      let loss=false
      eachCell(r,(i,j)=>{if((i!==r.top||j!==r.left)&&plain(b.cells[i][j]).trim())loss=true})
      const apply=()=>{change(title(p),()=>mergeCells(b,r),true,p);focus(r.top,r.left,'end')}
      if(!loss)return apply()
      confirmAction(L('合并单元格？','Merge cells?'),L('将保留左上角单元格的内容，清空其余所选单元格。可以撤销。','Keep the top-left cell and clear the other selected values. You can undo this.'),apply,L('合并','Merge'))
    }
    const tint=()=>{
      const current=b.cellColors?.[cellKey(r.top,r.left)]
      const active=multipleCells(r)?undefined:{fg:current?.fg||'',bg:current?.bg||''}
      pop(anchor,colorList((color,bg)=>change(title(p),()=>colorCells(b,r,color,bg),true,p),active),
        {width:242,sheet:true,cls:'palette-pop'})
    }
    pop(anchor,[label((r.bottom-r.top+1)+' × '+(r.right-r.left+1)),
      canMerge?item('table',L('合并单元格','Merge cells'),merge):null,
      merged?item('table',L('取消合并','Unmerge cells'),()=>change(title(p),()=>unmergeCells(b,r),true,p)):null,
      item('palette',L('颜色','Color'),tint),item('duplicate',L('复制所选内容','Copy selection'),()=>copyText(selectedText(r))),
      item('x',L('清空内容','Clear contents'),()=>clearText(r)),line(),
      item('plus',L('在下方插入行','Insert row below'),()=>insert('row',r.bottom+1)),
      item('plus',L('在右侧插入列','Insert column right'),()=>insert('col',r.right+1))],{width:210})
  }
  function begin(e,y,x){
    if(locked||e.button!==0||e.target.closest('button,a,.simple-resize'))return
    if(e.shiftKey&&start){stop(e);selectCells(y,x);return}
    clearHighlight();start=[y,x]
    if(e.pointerType!=='mouse')return
    const controller=new AbortController(),opts={signal:controller.signal}
    window.addEventListener('pointermove',ev=>{
      if(!(ev.buttons&1))return controller.abort()
      const dest=(ev.target as any).closest?.('td[data-at]')
      if(!dest||!table.contains(dest))return
      const [i,j]=dest.dataset.at.split(':').map(Number)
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
    if(e.relatedTarget&&!root.contains(e.relatedTarget)&&!e.relatedTarget.closest?.('#pop,#format,#dialog'))clearHighlight()
  })
  for(const action of ['cut','copy'])root.addEventListener(action,e=>{
    if(!selection||!multipleCells(selection))return
    stop(e)
    if(!root.isConnected||!e.clipboardData||action==='cut'&&(!interactive()||root.classList.contains('axis-dragging')))return
    flushActive()
    e.clipboardData.setData('text/plain',selectedText(selection))
    if(action==='cut')clearText(selection,true)
  })
  function tools(target){
    const whole=fn=>()=>protectedCells.length?warnProtected():fn(p,b)
    pop(target,[toggle(L('标题行','Header row'),b.header,v=>change(title(p),()=>b.header=v,true,p),'table'),
      toggle(L('标题列','Header column'),b.first,v=>change(title(p),()=>b.first=v,true,p),'panel'),
      line(),item('maximize',L('适应页面宽度','Fit to page width'),()=>change(title(p),()=>b.widths.fill(Math.max(70,Math.floor((root.clientWidth-4)/n))),true,p)),
      canEditStructure(p)?item('table',L('转换为数据库','Turn into database'),whole(convert)):null,
      item('duplicate',L('创建副本','Duplicate'),whole(S.duplicateBlock)),
      item('trash',L('删除表格','Delete table'),whole(S.removeBlock),null,'danger')])
  }
  const current=()=>S.doc?.pages[p.id]===p&&p.blocks.includes(b)&&!locked&&!p.locked&&(!S.team||S.team.canEdit(p))
  const interactive=()=>current()&&!isComposingInput()&&!isModal()&&!hasPop()&&!root.closest('.leaving,[inert]')
  // fillRich resolves mention titles and normalizes markup. Only user edits are writes.
  const rendered=new WeakMap<HTMLElement,string>()
  function syncCell(edit,y,x){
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
    if(original!==next)typing(p,b.id+'-'+y+'-'+x,()=>b.cells[y][x]=next)
  }
  function flushActive(){
    const active=document.activeElement as HTMLElement|null
    if(!active?.classList.contains('simple-edit')||isComposingInput(active))return
    if(!root.contains(active))return active.blur()
    const [y,x]=(active.dataset.coord||'').split('-').map(Number)
    if(Number.isInteger(y)&&Number.isInteger(x))syncCell(active,y,x)
  }
  function axisMenu(target,axis,i){
    if(!current()||!root.isConnected)return
    flushActive()
    clearHighlight()
    const row=axis==='row',header=row?'header':'first'
    const range=row?rectangle(i,0,i,n-1):rectangle(0,i,m-1,i)
    const act=fn=>()=>{if(root.isConnected&&current())fn()}
    const choices=[
      i===0?toggle(row?L('标题行','Header row'):L('标题列','Header column'),b[header],v=>{
        dismiss()
        if(root.isConnected&&current())change(title(p),()=>b[header]=v,true,p)
      },row?'table':'panel'):null,
      submenu('paint',L('颜色','Color'),()=>colorList((color,bg)=>{
        if(root.isConnected&&current())change(title(p),()=>colorCells(b,range,color,bg),true,p)
      }),{mobileSheet:true}),
      item(row?'up':'insertLeft',row?L('在上方插入','Insert above'):L('在左侧插入','Insert left'),act(()=>insert(axis,i))),
      item(row?'down':'insertRight',row?L('在下方插入','Insert below'):L('在右侧插入','Insert right'),act(()=>insert(axis,i+1))),
      item('duplicate',row?L('复制行','Duplicate row'):L('复制列','Duplicate column'),act(()=>insert(axis,i+1,i))),
      item('x',L('清空内容','Clear contents'),act(()=>clearText(range))),
      item('trash',row?L('删除行','Delete row'):L('删除列','Delete column'),act(()=>remove(axis,i)),null,'danger')
    ].filter(Boolean)
    const body=div('axis-actions',choices)
    const search=input('',L('搜索操作…','Search actions…'),value=>{
      closeFlyout(false,true)
      const q=value.trim().toLowerCase()
      const matches=choices.filter(node=>node.textContent.toLowerCase().includes(q))
      for(const choice of choices)choice.classList.remove('current')
      if(q)matches[0]?.classList.add('current')
      body.replaceChildren(...(matches.length?matches:[note(L('没有找到操作','No matching actions'))]))
      panel.reposition()
    },{autocomplete:'off'})
    const desktop=matchMedia('(hover:hover)').matches
    if(!desktop)target.focus({preventScroll:true})
    const release=showTableAxis(table,b,target)
    const panel=pop(target,[div('page-menu-search',search),body],
      {width:238,sheet:true,cls:'axis-menu',focus:desktop?search:null,close:release})
  }
  function handle(axis,i){
    const el=ib('grip',axis==='row'?L('行操作','Row actions'):L('列操作','Column actions'),(e,t)=>axisMenu(t,axis,i),'simple-grip '+axis,14)
    el.dataset.track=String(i)
    el.setAttribute('aria-description',axis==='col'?L('第 '+(i+1)+' 列，拖动调整顺序','Column '+(i+1)+', drag to reorder'):L('第 '+(i+1)+' 行，拖动调整顺序','Row '+(i+1)+', drag to reorder'))
    el.classList.add('touch-grip')
    el.setAttribute('aria-haspopup','dialog')
    el.setAttribute('aria-expanded','false')
    el.draggable=false
    el.oncontextmenu=stop
    return el
  }
  function key(event,y,x,el){
    if(event.isComposing||locked||hasPop()||isModal()||root.classList.contains('axis-dragging'))return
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
    if(selection&&['Delete','Backspace'].includes(k)){stop(event);clearText(selection);return}
    if(selection&&k==='Escape'){stop(event);clearHighlight();caret(el);return}
    if(selection&&!['Meta','Control','Shift','Alt'].includes(k)&&!event.metaKey&&!event.ctrlKey)clearHighlight()
    const region=spans.get(cellKey(y,x))
    let yy=y,xx=x
    if(k==='Tab'){
      do{xx+=d;if(xx>=n){xx=0;yy++}else if(xx<0){xx=n-1;yy--}}
      while(yy>=0&&yy<m&&get(yy,xx)===el)
    }
    else if(k==='Enter'&&!event.shiftKey)yy=(region?.bottom??y)+1
    else if(k==='ArrowUp'||k==='ArrowDown')yy=k==='ArrowUp'?y-1:(region?.bottom??y)+1
    else if(['ArrowLeft','ArrowRight'].includes(k)){
      const s=getSelection()
      if(!s.isCollapsed||!s.rangeCount)return
      const r=s.getRangeAt(0).cloneRange()
      r.selectNodeContents(el);r.setEnd(s.anchorNode,s.anchorOffset)
      if(k==='ArrowLeft'&&!r.toString())xx--
      else if(k==='ArrowRight'&&r.toString().length===el.textContent.length)xx=(region?.right??x)+1
      else return
    }else if(k==='Escape'){
      stop(event)
      const panel=el.closest('.peek-panel')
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
  function paste(e,y,x){
    stop(e)
    if(!root.isConnected||!interactive()||root.classList.contains('axis-dragging')||!e.clipboardData)return
    const {types}=e.clipboardData,text=e.clipboardData.getData('text/plain')
    if(!text&&(!types||!Array.from(types).includes('text/plain')))return
    const parsed=parseTableClipboard(text)
    if(parsed.error)return toast(parsed.error==='nul'
      ?L('粘贴内容包含空字符，表格未更改','The clipboard contains a null character. Table unchanged.')
      :L('粘贴内容的引号格式不完整，表格未更改','Check the quotation marks. Table unchanged.'))
    const {rows,cols}=parsed,one=rows.length===1&&cols===1
    const multi=selection&&multipleCells(selection)
    if(multi){y=selection.top;x=selection.left}
    const region=multi&&one?selection:rectangle(y,x,y+rows.length-1,x+cols-1)
    const height=Math.max(m,region.bottom+1),width=Math.max(n,region.right+1)
    const limit=S.team?64<<20:S.store?.config?.maxDocument
    // Even an empty JSON matrix needs two quotes and a delimiter per cell.
    // Count a replicated value once per visible destination, not just once.
    if(limit){
      let copies=1
      if(multi&&one){
        copies=0
        eachCell(region,(i,j)=>{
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
    const touches=box=>pasteTouches(region,rows,one,box)
    if(blocked((i,j)=>touches(spans.get(cellKey(i,j))||rectangle(i,j))))return
    flushActive()
    const serial=S.editSerial,access=S.team?.access
    const apply=()=>{
      if(!root.isConnected||!interactive()||S.editSerial!==serial||S.team?.access!==access)return
      change(title(p),()=>{
        if(one){
          const value=textHTML(rows[0][0])
          eachCell(region,(i,j)=>{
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
      },true,p)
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
      const td=h('td',{'data-at':id,'data-col':x})
      if(region){td.rowSpan=region.bottom-y+1;td.colSpan=region.right-x+1}
      if(colors.includes(tint?.fg))td.style.color='var(--t-'+tint.fg+')'
      if(colors.includes(tint?.bg))td.style.background='color-mix(in srgb,var(--'+tint.bg+(['red','blue'].includes(tint.bg)?'-tag':'')+') 48%,var(--bg))'
      const edit=fillRich(h('div',{class:'simple-edit','data-coord':y+'-'+x,contenteditable:!locked,role:'textbox','aria-label':L('第 '+(y+1)+' 行，第 '+(x+1)+' 列','Row '+(y+1)+', column '+(x+1)),
        onkeydown:e=>key(e,y,x,edit),onpaste:e=>paste(e,y,x),
        onblur:()=>syncCell(edit,y,x),onfocusout:()=>syncCell(edit,y,x),
        oncompositionend:()=>syncCell(edit,y,x),oninput:()=>syncCell(edit,y,x)}),value)
      td.append(edit)
      if(!locked){
        rendered.set(edit,edit.innerHTML)
        td.onpointerdown=e=>begin(e,y,x)
        td.oncontextmenu=e=>{if(!getSelection()?.isCollapsed&&!selection)return;stop(e);cellMenu(y,x,pos(e))}
        const more=ib('more',L('单元格菜单','Cell options'),(e,button)=>cellMenu(y,x,pos(button)),'simple-cell-menu tiny',13)
        more.onpointerdown=e=>e.preventDefault()
        td.append(more)
        if(!y)td.append(handle('col',x))
        if(!x)td.append(handle('row',y))
        const grip=div('simple-resize')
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
          const cancel=dragResize(e,dx=>{
            if(!valid())return cancel()
            next=clamp(Math.round(start+dx),60,950)
            colgroup.children[col].style.width=next+'px'
            table.style.width=(widths.reduce((s,w)=>s+w,0)+next-start)+'px'
          },()=>{
            if(!valid()||next===start)return reset()
            change(title(p),()=>widths[col]=next,false,p)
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
  if(!locked)root.append(ib('more',L('表格选项','Table options'),(e,t)=>tools(t),'simple-tools',16))
  if(!locked)tableHandles(root,table,b,{
    current:interactive,
    prepare(){flushActive();clearHighlight()},
    move(axis,from,end,to){
      flushActive()
      if(blocked((y,x)=>{
        const i=axis==='row'?y:x
        return i>=Math.min(from,to)&&i<=Math.max(end,to+end-from)
      }))return
      tableEdit(root,axis,'move',to,from,()=>change(title(p),()=>moveAxisBand(b,axis,from,end,to),true,p),end-from+1)
    }
  })
  return root
}
