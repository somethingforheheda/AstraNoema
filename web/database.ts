import {beginColumnDrag} from './column-drag.js'
import {S,change,typing,title,undo,editing,pageURL} from './state.js'
import {query,visibleCols,groupBy,groupByNested,column,cell,display,calculate,calculateColumn,getCachedColumnAggregate,setCachedColumnAggregate,empty,types,tagTypes,col,clamp,parseCell,setCell,parseDelimited,delimited,row,moveTo,copyPage,clone,trashPage,seedForView,groupValue,readOnly,matches,trashed,uid,recordTree,setRecordParent,ancestors,invalidateDB,consumeCellEdits,needsTableRefresh} from './model.js'
import {getFormulaGraph} from './formula.js'
import {$,$$,h,div,span,append,grow,icon,btn,ib,tag,item,label,line,note,pop,pos,dismiss,hasPop,isModal,modal,modalHead,closeModal,confirmAction,promptText,checkbox,preferences,pref,L,toast,copyText,stop,dragResize,fail,rebindMenu,input} from './ui.js'
import {cellContent,editCell,columnMenu,chooseColumnType,propertySettings,viewChange,recordChange,labelFor,typeIcon,calcMenu,aggLabel,formatNumber,rowProperties,fileDrop,uploadCellFiles,uniqueName} from './properties.js'
import {toolbar,settings,setupViews,openSource,renderRules,recordTemplate} from './views.js'
import {renderLayout,groupLabel,destroyLayout,groupLocked,isRegroup,groupDropInfo,applyRegroup,toastReadOnlyGroup,toastSortOrder} from './layouts.js'
import {viewBefore,viewAfter,touchMove,markEdge,animateUI,moving} from './motion.js'
import {attachFilters,filteredView} from './view-filters.js'
import {AdaptiveVirtualizer,computeColumnMetrics,computeScrollMapping,computeVisibleColumns,toScrollTopForLogical,toVisualTop} from './db-virtual.js'
import {SelectionModel,computeFillSeries,EdgeAutoScroller} from './db-interact.js'

const contexts=new Map()
const controllers=new Map()
const selections=new Map()
const scrollMemory=new Map()
const autoScroller=new EdgeAutoScroller()
let editingCell=null
let rangeDrag=null,fillDrag=null,ignoreNextClick=false

function selectionFor(blockId){
  let m=selections.get(blockId)
  if(!m){m=new SelectionModel();selections.set(blockId,m)}
  return m
}

function baseRowHeight(ctx){
  if(ctx.v.compact)return 29
  if(typeof matchMedia==='function'&&matchMedia('(max-width:680px)').matches)return 45
  return 37
}
function width(ctx,c){return ctx.v.widths[c.id]||c.width||160}
// Reserve enough room to navigate the unfrozen side even when the AI
// sidebar narrows the table, without overwriting the user's saved choice.
const tableTail=72
export function frozenColumns(widths:number[],requested:number,available:number,gutter:number){
  if(requested<1)return 0
  let count=0,used=gutter
  const limit=Math.min(requested,widths.length)
  const budget=available-Math.min(220,Math.max(148,Math.round(available*.32)))
  while(count<limit&&used+widths[count]<=budget)used+=widths[count++]
  return count
}
function requestedFrozenCount(ctx){
  const freezeId=ctx.v.freeze
  if(!freezeId)return 0
  const direct=ctx.cols.findIndex(c=>c.id===freezeId)
  if(direct>=0)return direct+1
  // If the freeze-boundary column is hidden while still in schema, keep
  // visible columns before it frozen rather than dropping all frozen columns.
  const dbCols=ctx.db.columns
  const ordered=ctx.v.columnOrder
    ?[...ctx.v.columnOrder.map(id=>dbCols.find(c=>c.id===id)).filter(Boolean),...dbCols.filter(c=>!ctx.v.columnOrder.includes(c.id))]
    :dbCols
  const fullIdx=ordered.findIndex(c=>c.id===freezeId)
  if(fullIdx<0)return 0
  const visibleIds=new Set(ctx.cols.map(c=>c.id))
  let count=0
  for(let i=0;i<fullIdx;i++)if(visibleIds.has(ordered[i].id))count++
  return count
}

export function cellScrollLeft(metrics,index:number,left:number,viewport:number,rowStart=false){
  // Explicit jumps to the start must reveal the adjacent data columns too.
  // Vertical travel inside a frozen cell keeps the horizontal viewport.
  if(rowStart&&index===0)return 0
  if(index<metrics.frozenCount||index>=metrics.count)return left
  const start=metrics.lefts[index],width=metrics.widths[index]
  const room=viewport-metrics.frozenWidth
  const trailing=index===metrics.count-1?metrics.tailWidth:0
  // Reveal both header actions at the last cell, as long as the cell
  // itself fits. On a phone, prefer its contents to the trailing tools.
  const end=start+width+Math.min(trailing,Math.max(0,room-width))
  if(width>room||start<left+metrics.frozenWidth)return Math.max(0,start-metrics.frozenWidth)
  if(end>left+viewport)return Math.max(0,end-viewport)
  return left
}
function gutterWidthFor(ctx){
  const mobile=typeof matchMedia==='function'&&matchMedia('(max-width:680px)').matches
  const compact=mobile&&matchMedia('(hover:hover) and (pointer:fine)').matches
  const toolsW=ctx.locked?0:(mobile?(compact||selected(ctx).size?28:0):70)
  return toolsW+(ctx.v.rowNumbers?(mobile?32:42):0)
}
function selected(ctx){
  if(!S.rows.has(ctx.b.id))S.rows.set(ctx.b.id,new Set())
  return S.rows.get(ctx.b.id)
}
function selectedRows(ctx){
  const set=selected(ctx)
  if(!set.size)return []
  return ctx.rows.filter(p=>set.has(p.id))
}
function selectRow(ctx,p,yes,shift=false){
  if(ctx.locked)return
  const set=selected(ctx)
  const list=ctx.drawn?.length?ctx.drawn:ctx.rows
  if(shift&&ctx.last){
    const a=list.indexOf(ctx.last),b=list.indexOf(p)
    if(a>=0&&b>=0)for(const x of list.slice(Math.min(a,b),Math.max(a,b)+1))yes?set.add(x.id):set.delete(x.id)
  }else if(yes)set.add(p.id);else set.delete(p.id)
  ctx.last=p
  updateSelected(ctx)
}
function updateSelected(ctx){
  const set=selected(ctx),root=ctx.root
  if(ctx.locked)set.clear()
  for(const el of $$('.db-row,.record-list',root)){
    const active=set.has(el.dataset.row)
    el.classList.toggle('selected-row',active)
    const box=$('.row-selector input',el)
    if(box)box.checked=active
  }
  const picked=selectedRows(ctx)
  const wasSelecting=root.classList.contains('selecting-rows')
  root.classList.toggle('selecting-rows',picked.length>0)
  if(wasSelecting!==(picked.length>0)&&typeof matchMedia==='function'&&matchMedia('(max-width:680px)').matches){
    const ctrl=controllers.get(ctx.b.id)
    if(ctrl&&!ctrl.destroyed)ctrl.onWindowResizeBound()
  }
  const bar=$('.bulk-holder',root)
  for(const all of $$('.check-all',root)){
    const tick=$('input',all)
    if(!tick)continue
    tick.checked=picked.length===ctx.rows.length&&ctx.rows.length>0
    tick.indeterminate=picked.length>0&&picked.length<ctx.rows.length
  }
  if(!bar)return
  bar.replaceChildren()
  if(!picked.length)return
  const available=picked.filter(x=>!x.locked)
  const editPropBtn=btn('pen',L('编辑属性','Edit property'),(e,t)=>{
    const r=pos(t)
    if(!available.length)return toast(L('所选记录已锁定','Selected records are locked'))
    pop(r,[label(L('为选中的行设置属性','Set a property for selected rows')),ctx.db.columns.filter(c=>!readOnly.includes(c.type)&&c.type!=='title'&&!S.team?.columnLocked(ctx,c)).map(c=>item(typeIcon(c),c.name,()=>editCell(ctx,available,c,r)))])
  },'btn small')
  editPropBtn.disabled=!available.length
  const copyBtn=ib('code',L('复制表格内容','Copy cells'),()=>copyText(delimited(picked.map(rec=>ctx.cols.map(c=>display(S.doc,rec,c))),'	')),'',16)
  const trashBtn=!S.team?.public?ib('trash',L('移到回收站','Move to trash'),()=>removeRows(ctx,available),'',16):null
  if(trashBtn)trashBtn.disabled=!available.length
  bar.append(div('bulk-bar',span('bulk-count',L('已选 ','')+picked.length+L(' 条',' selected')),
    editPropBtn,copyBtn,!ctx.orderLocked?ib('duplicate',L('复制所选行','Duplicate selected'),()=>duplicateRows(ctx,picked),'',16):null,
    trashBtn,ib('x',L('取消选择','Deselect'),()=>{set.clear();updateSelected(ctx)},'',16)))
}
function duplicateRows(ctx,rows){
  if(ctx.locked||ctx.orderLocked)return
  recordChange(ctx,null,true,()=>{
    const picked=new Set(rows.map(p=>p.id))
    for(const p of rows){
      if(ancestors(S.doc,p.parent).some(a=>picked.has(a.id)))continue
      const next=copyPage(S.doc,p,{title:title(p)+L(' 副本',' copy'),locked:false})
      moveTo(ctx.db.order,next.id,p.id,true)
    }
    invalidateDB(ctx.db)
    selected(ctx).clear()
  })
}
function removeRows(ctx,rows){
  if(ctx.locked||S.team?.public)return
  rows=rows.filter(p=>!p.locked)
  if(!rows.length)return
  viewChange(ctx,()=>{for(const p of rows)trashPage(S.doc,p);selected(ctx).clear();S.cell=null})
  toast(rows.length+L(' 条记录已移到回收站',' pages moved to trash'),L('撤销','Undo'),()=>undo())
}
const foldedKey=(ctx,p)=>'item:'+ctx.v.id+':'+p.id
function parentPicker(ctx,p,r){
  if(ctx.configLocked||p.locked)return
  const choose=next=>{
    dismiss()
    viewChange(ctx,()=>{
      if(!setRecordParent(S.doc,p,next))throw Error(L('无法更改父项目','Unable to change the parent item'))
      if(next)S.collapsed.delete(foldedKey(ctx,next))
    })
    if(S.peekId)S.render()
  }
  const choices=div('menu-scroll')
  const find=input('',L('查找父项目…','Find parent item…'),draw)
  function draw(){
    const q=find.value.toLowerCase()
    const results=ctx.db.order.map(id=>S.doc.pages[id]).filter(x=>x&&!x.locked&&!trashed(S.doc,x)&&
      title(x).toLowerCase().includes(q)&&!ancestors(S.doc,x.id).some(a=>a.id===p.id)).slice(0,80)
    choices.replaceChildren(...results.map(x=>item('page',title(x),()=>choose(x),p.parent===x.id?icon('check',15):null)))
    if(!results.length)choices.append(note(L('没有可选的父项目','No parent items available')))
  }
  draw()
  pop(r,[label(L('更改父项目','Change parent item')),div('pad',find),
    item('arrowUpRight',L('移到顶层','Move to top level'),()=>choose(null),p.parent===ctx.db.page?icon('check',15):null),line(),choices],
    {width:300,focus:find})
}
function subitemTools(ctx,p,r){
  if(ctx.configLocked||p.locked)return null
  return [item('plus',L('添加子项目','Add sub-item'),()=>ctx.add({parent:p,inline:true})),
    item('arrowUpRight',L('更改父项目','Change parent item'),()=>parentPicker(ctx,p,r))]
}
function rowMenu(ctx,p,r){
  const selection=selected(ctx).has(p.id)?selectedRows(ctx):[p]
  pop(r,[item('panelRight',L('侧边打开','Open in side peek'),()=>ctx.open(p,{mode:'side'})),
    item('maximize',L('整页打开','Open as page'),()=>S.navigate(p)),item('link',L('复制链接','Copy link'),()=>copyText(pageURL(p))),
    item('duplicate',L('复制表格内容','Copy cells'),()=>copyText(delimited(selection.map(rec=>ctx.cols.map(c=>display(S.doc,rec,c))),'\t'))),
    !ctx.locked&&!p.locked?item('pen',L('编辑标题','Edit title'),()=>editCell(ctx,p,ctx.db.columns.find(c=>c.type==='title'),r)):null,
    !ctx.locked?[line(),item('checkSquare',selected(ctx).has(p.id)?L('取消选择此行','Deselect row'):L('选择记录','Select row'),()=>ctx.select(p)),
      !ctx.orderLocked?item('plus',L('在下方插入','Insert below'),()=>ctx.add({after:p,inline:true})):null,
      subitemTools(ctx,p,r),
      !ctx.orderLocked?item('duplicate',L('创建副本','Duplicate'),()=>duplicateRows(ctx,selection)):null,
      !p.locked&&!S.team?.public?item('trash',L('移到回收站','Move to trash'),()=>removeRows(ctx,selection),null,'danger'):null]:null],{width:230,sheet:true})
}
export function addRow(ctx,options: any = {}){
  if(!ctx?.db||ctx.locked||ctx.orderLocked)return
  const {db,v}=ctx
  const requested=options.template
  const id=requested===undefined?db.default:typeof requested==='string'?requested:requested?.id
  const template=id&&db.templates.includes(id)?recordTemplate(db,id):null
  if(requested&&!template)return toast(L('模板已不可用，请重新选择','Template unavailable. Choose another template.'))
  let p
  recordChange(ctx,null,true,()=>{
    const name=options.title??template?.title??''
    const props=seedForView(S.doc,db,filteredView(ctx),options.group,options.day,template?.props,name)
    if(options.props)Object.assign(props,clone(options.props))
    if(template){
      p=copyPage(S.doc,template,{title:name,template:false,locked:false,props})
      invalidateDB(db,S.doc)
    }else p=row(S.doc,db,name,props)
    // View seeds and template defaults cannot grant access to protected fields.
    for(const c of db.columns)if(S.team?.columnLocked(ctx,c))delete p.props[c.id]
    const parent=options.parent||(options.after&&S.doc.pages[options.after.parent]?.db===db.id?S.doc.pages[options.after.parent]:null)
    if(parent&&!ctx.configLocked){
      if(!setRecordParent(S.doc,p,parent))throw Error(L('无法更改父项目','Unable to change the parent item'))
      S.collapsed.delete(foldedKey(ctx,parent))
    }
    for(const c of db.columns.filter(x=>x.type==='relation'&&x.mirror))if(p.props[c.id])setCell(S.doc,p,c,p.props[c.id])
    if(options.after){moveTo(db.order,p.id,options.after.id,true);invalidateDB(db)}
    if(!options.keepSearch)delete S.query[ctx.b.id]
    selected(ctx).clear()
  })
  if(!p||S.doc.pages[p.id]!==p)return
  if(options.silent)return p
  const live=contexts.get(ctx.b.id)||ctx
  if(options.inline&&v.layout==='table'){
    const ctrl=controllers.get(ctx.b.id)
    if(ctrl)ctrl.scrollToCell(p.id,'title')
    const target=findCell(ctx.b.id,p.id,'title')
    if(target){
      activateCell(target,false)
      editCell(live,p,column(db,'title'),target,{select:true})
      return p
    }
  }
  live.open(p,{focus:true})
  return p
}
function mounted(id){return $('.database[data-block="'+id+'"]')}
function findCell(id,r,c){return mounted(id)?.querySelector('.db-row[data-row="'+r+'"] .db-cell[data-col="'+c+'"]')}
function getDrawnIndex(ctx,rowId){
  if(ctx.drawnIndex?.has(rowId))return ctx.drawnIndex.get(rowId)
  return ctx.drawn.findIndex(p=>p.id===rowId)
}
// Numeric ranges are meaningful only in the view and order they came from.
// A redraw may retain the same record, but move it to a different position.
export function reconcileRange(sel,active,previous,rows,cols,rowIndex){
  if(!active){sel.clear();return null}
  const row=rowIndex.get(active.p),col=cols.findIndex(c=>c.id===active.c)
  if(row===undefined||col<0){sel.clear();return null}
  const sameOrder=(a,b)=>a.length===b.length&&a.every((x,i)=>x.id===b[i].id)
  if(!previous||!sel.isActive(row,col)||!sameOrder(previous.rows,rows)||!sameOrder(previous.cols,cols)){
    sel.selectSingle(row,col)
    return {block:active.block,p:active.p,c:active.c}
  }
  return active
}
function bounds(ctx){
  const sel=selectionFor(ctx.b.id)
  const rect=sel.primaryRange()
  if(rect)return [rect.left,rect.right,rect.top,rect.bottom]
  if(!S.cell||S.cell.block!==ctx.b.id)return [-1,-1,-1,-1]
  const a=S.cell.anchor||S.cell
  const colIdx=id=>ctx.cols.findIndex(x=>x.id===id)
  const x=colIdx(S.cell.c),xx=colIdx(a.c)
  const y=getDrawnIndex(ctx,S.cell.p),yy=getDrawnIndex(ctx,a.p)
  return [Math.min(x,xx),Math.max(x,xx),Math.min(y,yy),Math.max(y,yy)]
}
function isCellInRange(ctx,rowIdx,colIdx){
  const sel=selectionFor(ctx.b.id)
  if(sel.ranges.length>1||(sel.ranges.length===1&&(sel.ranges[0].top!==sel.ranges[0].bottom||sel.ranges[0].left!==sel.ranges[0].right))){
    return sel.contains(rowIdx,colIdx)
  }
  if(!S.cell||S.cell.block!==ctx.b.id||!S.cell.anchor)return false
  const [x1,x2,y1,y2]=bounds(ctx)
  return x1>=0&&y1>=0&&colIdx>=x1&&colIdx<=x2&&rowIdx>=y1&&rowIdx<=y2
}
function isFillHandleCell(ctx,rowIdx,colIdx){
  if(ctx.locked)return false
  const rect=selectionFor(ctx.b.id).primaryRange()
  if(!rect)return false
  return rowIdx===rect.bottom&&colIdx===rect.right
}
function attachFillHandle(el,ctx){
  el.querySelector('.fill-handle')?.remove()
  if(ctx.locked)return
  const handle=h('span',{class:'fill-handle','aria-label':L('拖动填充序列','Drag to fill series'),'data-tip':L('拖动填充（按住 Alt 递增步长）','Drag to fill (hold Alt to increment)')})
  handle.onpointerdown=e=>{
    stop(e)
    const rect=selectionFor(ctx.b.id).primaryRange()
    if(!rect)return
    fillDrag={block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,source:{...rect},target:{...rect},axis:null,alt:e.altKey}
  }
  el.append(handle)
}
function syncSelectionDOM(ctx){
  if(!ctx)return
  const sel=selectionFor(ctx.b.id)
  const hasMulti=sel.ranges.length>1||(sel.ranges.length===1&&(sel.ranges[0].top!==sel.ranges[0].bottom||sel.ranges[0].left!==sel.ranges[0].right))
  const primary=sel.primaryRange()
  for(const rowEl of $$('.db-row',ctx.root)){
    const y=getDrawnIndex(ctx,rowEl.dataset.row)
    for(const el of $$('.db-cell',rowEl)){
      const x=Number(el.dataset.colIdx)
      const isAct=sel.isActive(y,x)
      el.classList.toggle('focused',isAct)
      el.classList.toggle('in-range',hasMulti&&sel.contains(y,x))
      if(primary&&!ctx.locked&&y===primary.bottom&&x===primary.right)attachFillHandle(el,ctx)
      else el.querySelector('.fill-handle')?.remove()
    }
  }
}
function paintRange(ctx){syncSelectionDOM(ctx)}
function activateCell(el,focus=true,extend=false,addNewRange=false){
  if(!el)return
  const block=el.closest('.database')?.dataset.block
  const p=el.closest('.db-row')?.dataset.row,c=el.dataset.col
  if(!block||!p||!c)return
  const ctx=contexts.get(block)
  if(!ctx)return
  const y=getDrawnIndex(ctx,p),x=Number(el.dataset.colIdx)
  if(y<0||x<0)return
  const sel=selectionFor(block)
  // Clear selection in other databases
  for(const [id,otherSel] of selections)if(id!==block&&otherSel.ranges.length){
    otherSel.clear()
    syncSelectionDOM(contexts.get(id))
  }
  if(addNewRange)sel.addRange(y,x)
  else if(extend)sel.extendTo(y,x)
  else sel.selectSingle(y,x)

  const prev=S.cell
  S.cell={block,p,c}
  if(extend&&prev?.block===block)S.cell.anchor=prev.anchor||{p:prev.p,c:prev.c}
  syncSelectionDOM(ctx)
  if(focus)el.focus({preventScroll:true})
}
function applyFillDrag(drag,altKey){
  const ctx=contexts.get(drag.block)
  // A history, filter or view refresh can replace the drag's coordinate space.
  if(!ctx||ctx.locked||ctx.drawn!==drag.drawn||ctx.cols!==drag.cols)return
  const s=drag.source,t=drag.target
  const sameRect=s.top===t.top&&s.bottom===t.bottom&&s.left===t.left&&s.right===t.right
  if(sameRect)return
  viewChange(ctx,()=>{
    if(drag.axis==='vertical'){
      const reverse=t.top<s.top
      const startRow=reverse?t.top:s.bottom+1
      const endRow=reverse?s.top-1:t.bottom
      const count=endRow-startRow+1
      if(count<=0)return
      for(let x=s.left;x<=s.right;x++){
        const c=ctx.cols[x]
        if(!c||readOnly.includes(c.type)||c.type==='file'||S.team?.columnLocked(ctx,c))continue
        const srcVals=[]
        for(let y=s.top;y<=s.bottom;y++)srcVals.push(cell(S.doc,ctx.drawn[y],c))
        const filled=computeFillSeries(srcVals,count,c.type,{reverse,forceStep:altKey})
        for(let i=0;i<count;i++){
          const targetRow=ctx.drawn[reverse?endRow-i:startRow+i]
          if(targetRow&&!targetRow.locked)setCell(S.doc,targetRow,c,clone(filled[i]))
        }
      }
    }else if(drag.axis==='horizontal'){
      const reverse=t.left<s.left
      const startCol=reverse?t.left:s.right+1
      const endCol=reverse?s.left-1:t.right
      const count=endCol-startCol+1
      if(count<=0)return
      for(let y=s.top;y<=s.bottom;y++){
        const rec=ctx.drawn[y]
        if(!rec||rec.locked)continue
        const srcVals=[]
        for(let x=s.left;x<=s.right;x++)srcVals.push(cell(S.doc,rec,ctx.cols[x]))
        const refCol=ctx.cols[s.left]
        const filled=computeFillSeries(srcVals,count,refCol?.type||'text',{reverse,forceStep:altKey})
        for(let i=0;i<count;i++){
          const destCol=ctx.cols[reverse?endCol-i:startCol+i]
          if(!destCol||readOnly.includes(destCol.type)||destCol.type==='file'||S.team?.columnLocked(ctx,destCol))continue
          const raw=filled[i]
          const val=destCol.type===refCol?.type?clone(raw):parseCell(S.doc,destCol,raw,{add:!ctx.configLocked,people:S.team?.info?.people||[]})
          setCell(S.doc,rec,destCol,val)
        }
      }
    }
    // Publish the expanded range before the redraw. If sorting or filtering
    // moves its cells, the table can reconcile it against the active ID.
    // Keep the keyboard cursor on the cell that still owns DOM focus.
    const sel=selectionFor(ctx.b.id)
    sel.ranges=[{...t}]
    sel.anchor={row:t.top,col:t.left}
  },L('填充单元格','Fill cells'))
  syncSelectionDOM(contexts.get(drag.block))
  toast(L('已填充序列','Filled series'),L('撤销','Undo'),()=>undo())
}
function stepCell(ctx,p,c,dy,dx,extend=false){
  const active=contexts.get(ctx.b.id)||ctx
  const curRow=typeof p==='string'?getDrawnIndex(active,p):getDrawnIndex(active,p.id)
  const curCol=typeof c==='string'?active.cols.findIndex(colItem=>colItem.id===c):active.cols.findIndex(colItem=>colItem.id===c?.id)
  let i=curRow+dy,j=curCol+dx
  if(j>=active.cols.length){i++;j=0}
  if(j<0){i--;j=active.cols.length-1}
  if(i<0||i>=active.drawn.length||j<0||j>=active.cols.length)return
  const targetRow=active.drawn[i],targetCol=active.cols[j]
  const ctrl=controllers.get(active.b.id)
  if(ctrl)ctrl.scrollToCell(targetRow.id,targetCol.id,dx>0&&j===0)
  const el=findCell(active.b.id,targetRow.id,targetCol.id)
  if(el){
    if(!ctrl)el.scrollIntoView({block:'nearest',inline:'nearest'})
    activateCell(el,true,extend)
  }
}
function pasteGrid(ctx,p,c,text){
  if(ctx.locked)return
  let data
  try{data=parseDelimited(text,'\t')}catch(e){fail(e);return}
  if(!data.length)return
  const records=ctx.drawn
  const sel=selectionFor(ctx.b.id)
  const [x1,x2,y1,y2]=bounds(ctx)
  const hasMulti=x1>=0&&y1>=0&&(sel.ranges.length>1||x1!==x2||y1!==y2)
  if(!hasMulti&&p.locked)return
  const start=hasMulti?y1:getDrawnIndex(ctx,p.id)
  const left=hasMulti?x1:ctx.cols.findIndex(prop=>prop.id===c.id)
  if(start<0||left<0)return
  let cols=[...ctx.cols]
  const required=data.reduce((width,r)=>Math.max(width,r.length),0)+left
  const fill=hasMulti&&data.length===1&&data[0].length===1
  // A wholly invalid numeric paste must not create rows or an empty undo step.
  const invalid=(prop,txt)=>prop?.type==='number'&&txt.trim()&&parseCell(S.doc,prop,txt)===''
  let skipAll=data.every(line=>line.every((txt,j)=>invalid(cols[left+j],txt)))
  if(skipAll&&fill)visitSelected(ctx,null,(_,prop)=>{if(prop?.type!=='number')skipAll=false})
  if(skipAll)return toast(L('数字格式无效，已保留原值','Invalid number. Original values kept.'))
  let skipped=0
  viewChange(ctx,()=>{
    const write=(record,prop,txt)=>{
      if(!record||!prop||readOnly.includes(prop.type)||prop.type==='file'||record.locked||S.team?.columnLocked(ctx,prop))return
      const v=parseCell(S.doc,prop,txt,{add:!ctx.configLocked,people:S.team?.info?.people||[]})
      if(prop.type==='number'&&txt.trim()&&v===''){skipped++;return}
      setCell(S.doc,record,prop,v)
    }
    if(fill){
      visitSelected(ctx,null,(record,prop)=>write(record,prop,data[0][0]))
      return
    }
    while(!ctx.configLocked&&cols.length<required){
      const added=col('text',uniqueName(ctx.db,L('文本','Text')))
      ctx.db.columns.push(added);cols.push(added)
    }
    const seed=seedForView(S.doc,ctx.db,filteredView(ctx))
    data.forEach((lineItems,i)=>{
      const record=records[start+i]||row(S.doc,ctx.db,'',clone(seed))
      lineItems.forEach((value,j)=>write(record,cols[left+j],value))
    })
  },L('粘贴表格','Paste cells'))
  const message=skipped
    ?L('已跳过 '+skipped+' 个无效数字，原值不变','Skipped '+skipped+' invalid numeric cells. Original values kept.')
    :L('已粘贴 ','Pasted ')+data.length+L(' 行',' rows')
  toast(message,L('撤销','Undo'),()=>undo())
}
// A single rectangle needs no per-cell coordinate array. The selection model
// deduplicates overlapping multi-area selections for fill and explicit delete.
function visitSelected(ctx,rect,visit){
  if(!rect&&selections.get(ctx.b.id)?.ranges.length>1){
    for(const {row:y,col:x} of selectionFor(ctx.b.id).allSelectedCells())visit(ctx.drawn[y],ctx.cols[x])
    return
  }
  const [left,right,top,bottom]=rect||bounds(ctx)
  if(left<0||top<0||right>=ctx.cols.length||bottom>=ctx.drawn.length)return
  for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)visit(ctx.drawn[y],ctx.cols[x])
}
function clearCells(ctx,rect=null){
  if(S.cell?.block!==ctx.b.id||ctx.locked||contexts.get(ctx.b.id)!==ctx)return
  viewChange(ctx,()=>visitSelected(ctx,rect,(p,c)=>{
    if(!p||p.locked||!c||readOnly.includes(c.type)||S.team?.columnLocked(ctx,c))return
    setCell(S.doc,p,c,['person','relation','multi','file'].includes(c.type)?[]:c.type==='check'?false:'')
  }),L('清空单元格','Clear cells'))
}
// Focus can still be on a cell behind a detail panel. Keep row and cell
// actions in the active pane, including when the panel holds its own table.
function activeTablePane(el){
  return !!S.peekId===!!el?.closest?.('#peek')
}
// An opening picker can leave native focus on the cell for a frame. Do not
// send text, selection shortcuts or clipboard operations through its backdrop.
function coveredCell(el){
  // Focus returns to the source cell as soon as closing starts. It must not
  // receive an edit or cut until the covering panel has actually gone.
  return !activeTablePane(el)||(!S.peekId&&!!$('#peek .peek-overlay.leaving'))||
    hasPop()||isModal()&&!el?.closest?.('#dialog .modal')||!!$('.pick-layer:not(.pick-leaving)')
}
function keydown(e,ctx,p,c,el){
  if(e.isComposing||e.keyCode===229||e.target!==el||coveredCell(el))return
  const arrows={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]}
  if(arrows[e.key]){
    stop(e);stepCell(ctx,p,c,arrows[e.key][0],arrows[e.key][1],e.shiftKey);return
  }
  if(e.key==='Tab'){stop(e);stepCell(ctx,p,c,0,e.shiftKey?-1:1);return}
  if(e.key==='Home'&&(e.metaKey||e.ctrlKey)){
    stop(e)
    const first=ctx.drawn[0],col0=ctx.cols[0]
    if(first&&col0){
      controllers.get(ctx.b.id)?.scrollToCell(first.id,col0.id,true)
      activateCell(findCell(ctx.b.id,first.id,col0.id),true,e.shiftKey)
    }
    return
  }
  if(e.key==='End'&&(e.metaKey||e.ctrlKey)){
    stop(e)
    const last=ctx.drawn[ctx.drawn.length-1],colLast=ctx.cols[ctx.cols.length-1]
    if(last&&colLast){
      controllers.get(ctx.b.id)?.scrollToCell(last.id,colLast.id)
      activateCell(findCell(ctx.b.id,last.id,colLast.id),true,e.shiftKey)
    }
    return
  }
  if(e.key==='PageDown'||e.key==='PageUp'){
    stop(e)
    const step=e.key==='PageDown'?15:-15
    const idx=clamp(getDrawnIndex(ctx,p.id)+step,0,Math.max(0,ctx.drawn.length-1))
    const target=ctx.drawn[idx]
    if(target){
      controllers.get(ctx.b.id)?.scrollToCell(target.id,c.id)
      activateCell(findCell(ctx.b.id,target.id,c.id),true,e.shiftKey)
    }
    return
  }
  if(e.key.toLowerCase()==='a'&&(e.metaKey||e.ctrlKey)&&!e.altKey&&ctx.drawn.length&&ctx.cols.length){
    stop(e)
    selectionFor(ctx.b.id).selectAll(ctx.drawn.length,ctx.cols.length)
    S.cell={block:ctx.b.id,p:p.id,c:c.id,anchor:{p:ctx.drawn[0].id,c:ctx.cols[0].id}}
    syncSelectionDOM(ctx)
    return
  }
  if(e.key==='Escape'){
    stop(e)
    S.cell=null
    selectionFor(ctx.b.id).clear()
    syncSelectionDOM(ctx)
    // Keep keyboard navigation inside this table after leaving a cell.
    ctx.root.focus({preventScroll:true})
    return
  }
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){stop(e);ctx.open(p);return}
  if(e.key===' '&&e.shiftKey){
    stop(e)
    if(!ctx.locked&&!p.locked&&(!S.team||S.team.canEdit(p)))selectRow(ctx,p,!selected(ctx).has(p.id))
    return
  }
  if(e.metaKey||e.ctrlKey||e.altKey||ctx.locked||p.locked)return
  if(['Backspace','Delete'].includes(e.key)){stop(e);clearCells(ctx);return}
  if(['Enter','F2',' '].includes(e.key)){
    stop(e)
    controllers.get(ctx.b.id)?.scrollToCell(p.id,c.id)
    editCell(ctx,p,c,findCell(ctx.b.id,p.id,c.id)||el,{select:e.key==='Enter'})
    return
  }
  if(e.key.length===1&&c.type!=='check'){
    stop(e)
    controllers.get(ctx.b.id)?.scrollToCell(p.id,c.id)
    editCell(ctx,p,c,findCell(ctx.b.id,p.id,c.id)||el,{initial:e.key})
  }
}
function positionColumnElement(el,metrics,x){
  const isFrozen=x<metrics.frozenCount
  el.style.width=metrics.widths[x]+'px'
  el.style.left=metrics.lefts[x]+'px'
  // Virtualized columns can remount after their right-hand neighbors.
  // Sticky cells participate in flex layout. Keep the gutter first and
  // restore column order without moving a focused node in the DOM.
  el.style.order=isFrozen?String(x+1):''
  // The next sticky header must not cover the right half of a resize handle.
  if(el.classList.contains('head-cell'))el.style.zIndex=isFrozen?String(9+metrics.frozenCount-x):''
  el.classList.toggle('frozen',isFrozen)
  el.classList.toggle('freeze-last',isFrozen&&x===metrics.frozenCount-1)
}
function fillCellNode(el: any, ctx: any, p: any, c: any, x: any, tree?: any, metrics?: any, drawnIdx?: any){
  const {v}=ctx
  const wrap=v.wrap[c.id]??v.wrapAll
  const fixed=ctx.locked||p.locked||readOnly.includes(c.type)||!!S.team?.columnLocked(ctx,c)
  const focused=S.cell?.block===ctx.b.id&&S.cell.p===p.id&&S.cell.c===c.id
  const inRange=isCellInRange(ctx,drawnIdx,x)
  el.className='db-cell db-vcell type-'+c.type+(wrap?' wrap':'')+(fixed?' readonly':'')+(focused?' focused':'')+(inRange?' in-range':'')
  el.setAttribute('aria-readonly',String(fixed))
  el.dataset.col=c.id
  el.dataset.colIdx=String(x)
  if(c.type==='file'||el.ondrop)fileDrop(el,ctx,p,c)
  const rawVal=cell(S.doc,p,c)
  const ariaVal=c.type==='person'?(rawVal||[]).map((id: any)=>globalThis.boundlessName?.(id)||id).join(', '):c.type==='relation'?(rawVal||[]).map((id: any)=>S.doc.pages[id]?.title||'').join(', '):rawVal==null?'':Array.isArray(rawVal)?rawVal.join(', '):typeof rawVal==='object'?(rawVal.start?[rawVal.start,rawVal.end].filter(Boolean).join(' → '):rawVal.name||''):String(rawVal)
  el.setAttribute('aria-label',c.name+' '+ariaVal)
  positionColumnElement(el,metrics,x)
  el.replaceChildren()
  append(el,cellContent(ctx,p,c,{hasVal:true,val:rawVal}))
  if(c.type==='title'&&tree){
    const control=tree.count?ib(tree.closed?'right':'down',
      (tree.closed?L('展开子项目','Expand sub-items'):L('收起子项目','Collapse sub-items'))+' · '+tree.count,()=>{
        const key=foldedKey(ctx,p)
        if(tree.closed)S.collapsed.delete(key);else S.collapsed.add(key)
        S.render('db:'+ctx.db.id)
      },'sub-toggle tiny',15):!ctx.configLocked&&!p.locked?
        ib('plus',L('添加子项目','Add sub-item'),()=>ctx.add({parent:p,inline:true}),'sub-toggle sub-leaf tiny',14):span('sub-toggle')
    if(tree.count)control.setAttribute('aria-expanded',String(!tree.closed))
    control.style.marginLeft=Math.min(tree.depth*19,Math.max(0,metrics.widths[x]-114))+'px'
    el.prepend(control)
    if(tree.closed)el.append(span('meta',tree.count))
  }
  if(isFillHandleCell(ctx,drawnIdx,x))attachFillHandle(el,ctx)
}
function makeCellNode(ctx: any, p: any, c: any, x: any, tree?: any, metrics?: any, drawnIdx?: any){
  const el=h('div',{tabindex:0,role:'gridcell'})
  fillCellNode(el,ctx,p,c,x,tree,metrics,drawnIdx)
  el.onclick=e=>{
    if(ignoreNextClick){stop(e);return}
    if((e.target as any).closest('button,input,a,.fill-handle'))return
    const live=contexts.get(ctx.b.id)||ctx
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    if(curCol.type==='title'&&matchMedia('(max-width:680px), (pointer:coarse)').matches&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
      if(selected(live).size)live.select(curRow)
      else live.open(curRow)
      return
    }
    if(e.shiftKey){stop(e);activateCell(el,true,true);return}
    if(e.metaKey||e.ctrlKey){stop(e);activateCell(el,true,false,true);return}
    const wasFocused=el.classList.contains('focused')
    activateCell(el)
    if(live.locked||curRow.locked){if(curCol.type==='title')live.open(curRow);return}
    if(curCol.type==='title'&&(e.target as any).closest('.row-name')&&curRow.title&&!e.altKey){live.open(curRow);return}
    // Single-click selects text/number/url cells (like Excel/Sheets); clicking again or double-clicking or clicking picker cells edits immediately
    if(wasFocused||tagTypes.includes(curCol.type)||['date','check','relation','file','person'].includes(curCol.type)){
      editCell(live,curRow,curCol,el)
    }
  }
  el.ondblclick=e=>{
    if((e.target as any).closest('button,input,a,.fill-handle'))return
    const live=contexts.get(ctx.b.id)||ctx
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    if(live.locked||curRow.locked)return
    activateCell(el)
    editCell(live,curRow,curCol,el)
  }
  el.addEventListener('compositionstart',()=>{
    if(coveredCell(el))return
    const live=contexts.get(ctx.b.id)||ctx
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    if(live.locked||curRow.locked||readOnly.includes(curCol.type)||curCol.type==='check')return
    controllers.get(live.b.id)?.scrollToCell(curRow.id,curCol.id)
    editCell(live,curRow,curCol,findCell(live.b.id,curRow.id,curCol.id)||el,{initial:''})
  })
  el.onfocus=e=>{
    const live=contexts.get(ctx.b.id)||ctx
    if(e.target===el&&!e.relatedTarget?.closest?.('#pop')&&!el.classList.contains('focused')&&!live.shiftSelecting)activateCell(el,false)
  }
  el.onpointerdown=e=>{
    if(e.shiftKey||e.ctrlKey||e.metaKey)e.preventDefault()
    if(e.pointerType==='mouse'&&e.button===0&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!(e.target as any).closest('input,button,a')){
      rangeDrag={el,block:ctx.b.id,x:e.clientX,y:e.clientY,moved:false}
    }
  }
  el.onkeydown=e=>{
    const live=contexts.get(ctx.b.id)||ctx
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    keydown(e,live,curRow,curCol,el)
  }
  el.oncontextmenu=e=>{
    if((e.target as any).closest('a'))return
    const live=contexts.get(ctx.b.id)||ctx
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    const fixed=live.locked||curRow.locked||readOnly.includes(curCol.type)||!!S.team?.columnLocked(live,curCol)
    stop(e);activateCell(el)
    const r=pos(el)
    pop(e,[curCol.type==='title'?item('panelRight',L('打开页面','Open page'),()=>live.open(curRow)):null,
      !live.locked?item('checkSquare',selected(live).has(curRow.id)?L('取消选择此行','Deselect row'):L('选择记录','Select row'),()=>live.select(curRow)):null,
      !fixed?item('pen',L('编辑','Edit'),()=>editCell(live,curRow,curCol,r)):null,
      item('duplicate',L('复制单元格','Copy value'),()=>copyText(display(S.doc,curRow,curCol)),'⌘ C'),
      !fixed?item('x',L('清空','Clear'),()=>clearCells(live)):null,
      line(),item('more',L('行操作','Row actions'),()=>rowMenu(live,curRow,r),icon('right',14))],{width:192})
  }
  el.onpaste=e=>{
    if(e.defaultPrevented||!e.clipboardData||e.target!==el||coveredCell(el))return
    const live=contexts.get(ctx.b.id)
    if(!live||live.locked||!el.isConnected)return
    const curRow=S.doc.pages[el.closest('.db-row')?.dataset.row]||p
    const curCol=column(live.db,el.dataset.col)||c
    const fixed=live.locked||curRow.locked||readOnly.includes(curCol.type)||!!S.team?.columnLocked(live,curCol)
    stop(e)
    if(curCol.type==='file'&&e.clipboardData.files.length){
      if(fixed)return
      uploadCellFiles(live,curRow,curCol,[...e.clipboardData.files])
    }else pasteGrid(live,curRow,curCol,e.clipboardData.getData('text/plain'))
  }
  return el
}
function dragRow(ctx: any, p: any, grip: any, el?: any){
  const liveRow=()=>el?.dataset?.row?S.doc.pages[el.dataset.row]||p:p
  grip.draggable=true
  if(el&&!p.locked)touchMove(grip,el,'row',()=>{const cur=liveRow();if(cur&&!cur.locked)S.drag={type:'dbrow',db:ctx.db.id,row:cur.id}},()=>S.drag=null,el.matches('.record-list')?'.record-list':'.db-row',t=>rowMenu(contexts.get(ctx.b.id)||ctx,liveRow(),t))
  grip.ondragstart=e=>{
    const cur=liveRow()
    if(!cur||cur.locked){e.preventDefault();return}
    e.stopPropagation()
    S.drag={type:'dbrow',db:ctx.db.id,row:cur.id}
    e.dataTransfer.setData('text/plain',title(cur))
    e.dataTransfer.effectAllowed='move'
    if(el)e.dataTransfer.setDragImage(el,10,10)
  }
  grip.ondragend=()=>{S.drag=null;$$('.drop-before,.drop-after,.drop-over',ctx.root).forEach(x=>x.classList.remove('drop-before','drop-after','drop-over'))}
}
// Tables recycle row elements. Resolve the live record, group and view at
// interaction time so controls never act on a previous occupant of the row.
function rowTools(ctx: any, p: any, el: any, groupKey: ()=>string|undefined, subKey?: ()=>string|undefined){
  const live=()=>contexts.get(ctx.b.id)||ctx
  const record=()=>S.doc.pages[el.dataset.row]
  const add=ib('plus',L('在下方插入','Insert below'),()=>{
    const current=live(),after=record()
    if(after)current.add({after,inline:true,group:current.v.group?groupKey():undefined})
  },'row-insert tiny',16)
  const grip=ib('grip',L('拖动排序，点击打开菜单','Drag to reorder, click for options'),(e,t)=>rowMenu(live(),record(),t),'row-grip tiny',16)
  const check=checkbox(selected(ctx).has(p.id),(yes,e)=>selectRow(live(),record(),yes,e.shiftKey||live().shiftSelecting),L('选择记录','Select row'))
  check.addEventListener('click',e=>live().shiftSelecting=e.shiftKey)
  dragRow(ctx,p,grip,el)
  const accepts=()=>S.drag?.type==='dbrow'&&S.drag.db===ctx.db.id&&!live().locked
  const dropInfo=(current,source)=>{
    const key=subKey?.()
    const subCol=key==null?null:column(current.db,current.v.subGroup)
    return groupDropInfo(current,source,column(current.db,current.v.group),groupKey(),subCol,key)
  }
  const below=e=>{const r=pos(el);return e.clientY>=r.top+r.height/2}
  el.ondragover=e=>{
    if(!accepts())return
    const current=live(),source=S.doc.pages[S.drag.row]
    if(!source||source.locked)return
    const sec=el.closest('.card-section')
    if(!e.altKey||current.configLocked||record()?.locked){
      const info=dropInfo(current,source)
      if(info.locked){
        stop(e)
        markEdge(el)
        el.classList.remove('drop-over')
        sec?.classList.remove('drop-over')
        return
      }
      if(info.fixedOrder){
        stop(e)
        markEdge(el)
        if(sec){
          el.classList.remove('drop-over')
          sec.classList.toggle('drop-over',info.regroup)
        }else{
          el.classList.toggle('drop-over',info.regroup)
        }
        return
      }
    }
    stop(e)
    el.classList.remove('drop-over')
    sec?.classList.remove('drop-over')
    markEdge(el,S.drag.row===el.dataset.row?null:below(e)?'after':'before')
  }
  el.ondragleave=e=>{if(!el.contains(e.relatedTarget)){markEdge(el);el.classList.remove('drop-over')}}
  el.ondrop=e=>{
    if(!accepts())return
    stop(e)
    const current=live(),source=S.doc.pages[S.drag.row],target=record()
    const after=el.classList.contains('drop-after')||(!el.classList.contains('drop-before')&&below(e))
    S.drag=null
    markEdge(el)
    el.classList.remove('drop-over')
    el.closest('.card-section')?.classList.remove('drop-over')
    if(!source||source.locked||!target||source===target)return
    if(e.altKey&&!current.configLocked&&!target.locked){
      viewChange(current,()=>{
        if(!setRecordParent(S.doc,source,target))throw Error(L('不能移入自己的子项目','Cannot move into a descendant'))
        S.collapsed.delete(foldedKey(current,target))
      })
      return
    }
    const info=dropInfo(current,source)
    if(info.locked)return toastReadOnlyGroup()
    if(info.fixedOrder&&!info.regroup)return toastSortOrder(current)
    recordChange(current,source,!info.fixedOrder,()=>{
      if(!info.fixedOrder){
        moveTo(current.db.order,source.id,target.id,after)
        invalidateDB(current.db)
      }
      applyRegroup(current,source,info)
    })
  }
  return div('row-tools',ctx.orderLocked?null:add,grip,h('label','row-selector',check))
}
function moveGroup(ctx,p,key,c=column(ctx.db,ctx.v.group)){
  if(!c||p.locked||groupLocked(ctx,c)||!isRegroup(p,c,key))return
  setCell(S.doc,p,c,groupValue(S.doc,c,key))
}

function columnAffectsView(ctx,colId){
  const v=filteredView(ctx)
  const depCols=getFormulaGraph(ctx.db).getAffectedColumns(colId)
  const affected=new Set([colId,...depCols])
  if(v.group&&affected.has(v.group))return true
  if(v.subGroup&&affected.has(v.subGroup))return true
  if((v.sorts||[]).some(s=>affected.has(s.col)))return true
  if((v.colors||[]).some(r=>affected.has(r.col)))return true
  const hasFilter=rules=>(rules||[]).some(f=>f.filters?hasFilter(f.filters):affected.has(f.col))
  if(hasFilter(v.filters))return true
  if(S.query[ctx.b.id]?.trim())return true
  return false
}

/**
 * Bidirectional Virtual Table Controller (one independent instance per database block).
 * Manages Fenwick tree dynamic row heights, horizontal column virtualization, frozen columns,
 * node recycling, scroll anchoring, pinned active cell, and fine-grained incremental patching.
 */
class VirtualTableController{
  ctx: any
  virtualizer: any
  flatItems: any[]
  rowIdToFlat: Map<any, any>
  axes: {rows:any[],cols:any[]} | null
  heightCache: Map<any, any>
  pendingMeasurements: Map<any, any>
  observedContents: Map<any, any>
  wrapColumns: any[]
  mounted: Map<any, any>
  rowPool: any[]
  headCells: Map<any, any>
  scrollFrame: number
  measureFrame: number
  summaryToken: number
  summaryFrames: Set<any>
  lastAnchorIndex: number
  lastColKey: string
  metrics: any
  columnMove: ReturnType<typeof beginColumnDrag> | null = null
  previewWidths: Map<string, number>
  resizingColId: string | null
  cancelWidth: (()=>void)|null=null
  wasHidden: boolean
  pendingScrollRestore: {top:number,left:number} | null
  baseHeight: number = 36
  heightSignature: string = ''
  destroyed: boolean
  resizeObs: any
  viewportObs: any
  vscroll: any
  grid: any
  head: any
  body: any
  footer: any
  emptyHint: any
  onScrollBound: any
  onWindowResizeBound: any
  constructor(ctx: any){
    this.ctx=ctx
    this.virtualizer=new AdaptiveVirtualizer(5,14)
    this.flatItems=[]
    this.rowIdToFlat=new Map()
    this.axes=null
    this.heightCache=new Map()
    this.pendingMeasurements=new Map()
    this.observedContents=new Map()
    this.wrapColumns=[]
    this.mounted=new Map() // flatIndex -> {el, itemKey, item, colMap: Map<colIdx, HTMLElement>}
    this.rowPool=[] // recycled data-row DOM entries for zero-churn fast scrolling
    this.headCells=new Map() // colIdx -> HTMLElement
    this.scrollFrame=0
    this.measureFrame=0
    this.summaryToken=0
    this.summaryFrames=new Set()
    this.lastAnchorIndex=0
    this.lastColKey=''
    this.metrics=null
    this.previewWidths=new Map()
    this.resizingColId=null
    this.wasHidden=false
    this.pendingScrollRestore=null
    this.destroyed=false
    this.resizeObs=typeof ResizeObserver==='function'?new ResizeObserver(entries=>this.onResize(entries)):null

    this.vscroll=div('db-vscroll')
    this.grid=h('div',{class:'db-grid db-vgrid',role:'grid'})
    this.head=h('div',{class:'db-head db-vhead',role:'row'})
    this.body=div('db-vbody')
    this.emptyHint=div('db-empty-hint',L('没有符合当前筛选或搜索条件的记录','No pages match the current filters or search'))
    this.emptyHint.hidden=true

    this.grid.append(this.head,this.body,this.emptyHint)
    this.vscroll.append(this.grid)

    this.onScrollBound=()=>{
      if(this.vscroll.isConnected&&this.vscroll.clientWidth>0){
        this.pendingScrollRestore=null
        const mem=scrollMemory.get(this.ctx.b.id)||{top:0,left:0}
        mem.top=this.vscroll.scrollTop
        mem.left=this.vscroll.scrollLeft
        scrollMemory.set(this.ctx.b.id,mem)
      }
      if(!this.scrollFrame){
        this.scrollFrame=requestAnimationFrame(()=>{
          this.scrollFrame=0
          if(!this.destroyed)this.renderWindow()
        })
      }
    }
    this.vscroll.addEventListener('scroll',this.onScrollBound,{passive:true})
    this.onWindowResizeBound=()=>{
      if(this.destroyed)return
      if(!this.vscroll.isConnected||!this.vscroll.clientWidth){
        this.wasHidden=true
        return
      }
      const restoring=this.wasHidden||!!this.pendingScrollRestore
      const saved=this.pendingScrollRestore||(this.wasHidden?scrollMemory.get(this.ctx.b.id):null)
      this.wasHidden=false
      this.pendingScrollRestore=null
      const prevGutter=this.metrics?.gutterWidth??-1
      const prevFrozen=this.metrics?.frozenCount??0
      const prevBase=this.baseHeight
      const active=document.activeElement as HTMLElement
      const cell=active?.matches('.db-cell')&&this.body.contains(active)?active:null
      const rowId=cell?.closest<HTMLElement>('[data-row]')?.dataset.row
      const colId=cell?.dataset.col
      const origin=$('#pop > .popover')?.cellOrigin
      const editor=origin?{block:origin.block,rowId:origin.row,colId:origin.col}:editingCell
      this.computeMetrics()
      // A freeze boundary only changes positioning. Retain the mounted
      // cells so focus, selected ranges and attached editors stay alive.
      if(prevGutter!==this.metrics.gutterWidth||prevBase!==this.baseHeight){
        if(restoring&&saved){
          this.vscroll.scrollTop=saved.top
          this.vscroll.scrollLeft=saved.left
        }
        this.updateData(this.ctx,false)
        reconcileCellPicker(this.ctx)
        // Row-height or gutter changes really do replace the rows. Only
        // restore focus if this exact cell held it before the layout change.
        if(rowId&&colId&&document.activeElement===document.body){
          this.scrollToCell(rowId,colId)
          findCell(this.ctx.b.id,rowId,colId)?.focus({preventScroll:true})
        }else if(editor?.block===this.ctx.b.id){
          // The input owns focus while its row is rebuilt. Keep the anchor
          // visible if its height changed or it is no longer frozen.
          this.scrollToCell(editor.rowId,editor.colId)
        }
        repositionTablePopover(this.ctx)
        return
      }
      this.head.style.width=this.metrics.totalWidth+'px'
      this.body.style.width=this.metrics.totalWidth+'px'
      this.updateLayoutClasses()
      if(restoring&&saved){
        this.vscroll.scrollTop=saved.top
        this.vscroll.scrollLeft=saved.left
      }
      this.clampScroll()
      if(cell&&colId){
        const x=Number(cell.dataset.colIdx)
        this.vscroll.scrollLeft=cellScrollLeft(this.metrics,x,this.vscroll.scrollLeft,this.getViewportSize().vw)
      }else if(editor?.block===this.ctx.b.id&&prevFrozen>this.metrics.frozenCount){
        const ex=this.ctx.cols.findIndex(c=>c.id===editor.colId)
        if(ex>=this.metrics.frozenCount&&ex<prevFrozen){
          this.vscroll.scrollLeft=cellScrollLeft(this.metrics,ex,this.vscroll.scrollLeft,this.getViewportSize().vw)
        }
      }
      this.renderWindow()
      repositionTablePopover(this.ctx)
      if(this.wrapColumns.length)this.measureWrappedRows(this.mounted)
    }
    window.addEventListener('resize',this.onWindowResizeBound,{passive:true})
    window.addEventListener('orientationchange',this.onWindowResizeBound,{passive:true})
    window.addEventListener('bl:layout',this.onWindowResizeBound,{passive:true})
    window.visualViewport?.addEventListener('resize',this.onWindowResizeBound,{passive:true})

    this.viewportObs=typeof ResizeObserver==='function'?new ResizeObserver(this.onWindowResizeBound):null
    this.viewportObs?.observe(this.vscroll)
    this.updateData(ctx,true)
    if(!this.vscroll.isConnected){
      queueMicrotask(()=>{
        if(!this.destroyed&&this.vscroll.isConnected&&this.vscroll.clientWidth>0)this.onWindowResizeBound()
      })
    }
  }

  cancelColumnMove(){
    this.columnMove?.cancel()
    if(S.drag?.type==='dbcol'&&S.drag.owner===this)S.drag=null
  }

  cancelRowAnimation(entry){
    const anim=entry.anim
    if(anim){
      entry.anim=null
      anim.cancel()
    }
  }

  runRowAnimation(entry,frames,duration){
    this.cancelRowAnimation(entry)
    let anim: any=null
    anim=animateUI(entry.el,frames,duration,undefined,()=>{
      if(anim&&entry.anim===anim)entry.anim=null
    })||null
    entry.anim=anim
  }

  destroy(){
    this.destroyed=true
    this.cancelWidth?.()
    this.cancelColumnMove()
    if(this.scrollFrame)cancelAnimationFrame(this.scrollFrame)
    if(this.measureFrame)cancelAnimationFrame(this.measureFrame)
    this.summaryToken++
    for(const fid of this.summaryFrames)cancelAnimationFrame(fid)
    this.summaryFrames.clear()
    for(const entry of this.mounted.values())this.cancelRowAnimation(entry)
    this.vscroll.removeEventListener('scroll',this.onScrollBound)
    window.removeEventListener('resize',this.onWindowResizeBound)
    window.removeEventListener('orientationchange',this.onWindowResizeBound)
    window.removeEventListener('bl:layout',this.onWindowResizeBound)
    window.visualViewport?.removeEventListener('resize',this.onWindowResizeBound)
    this.resizeObs?.disconnect()
    this.viewportObs?.disconnect()
    this.pendingMeasurements.clear()
    this.observedContents.clear()
    this.heightCache.clear()
    this.previewWidths.clear()
    this.resizingColId=null
    this.mounted.clear()
    this.rowPool.length=0
    this.headCells.clear()
  }

  clampScroll(){
    if(!this.vscroll.isConnected||!this.vscroll.clientWidth)return
    const {vh,vw}=this.getViewportSize()
    const maxLeft=Math.max(0,this.metrics.totalWidth-vw)
    const nextLeft=clamp(this.vscroll.scrollLeft,0,maxLeft)
    if(nextLeft!==this.vscroll.scrollLeft)this.vscroll.scrollLeft=nextLeft
    const virtualH=computeScrollMapping(this.virtualizer.tree.total,vh).virtualHeight
    const maxTop=Math.max(0,virtualH-vh)
    const nextTop=clamp(this.vscroll.scrollTop,0,maxTop)
    if(nextTop!==this.vscroll.scrollTop)this.vscroll.scrollTop=nextTop
    const mem=scrollMemory.get(this.ctx.b.id)
    if(mem&&(mem.left!==this.vscroll.scrollLeft||mem.top!==this.vscroll.scrollTop)){
      mem.left=this.vscroll.scrollLeft
      mem.top=this.vscroll.scrollTop
    }
  }

  computeMetrics(){
    const ctx=this.ctx
    const widths=ctx.cols.map(c=>this.previewWidths.get(c.id)??width(ctx,c))
    const gutter=gutterWidthFor(ctx)
    const available=this.vscroll.clientWidth
    // In split view recover modest overflow from default widths only. Never
    // persist the adaptation or override explicit column sizing.
    if((ctx.p.database||ctx.expanded)&&available>=560&&!Object.keys(ctx.v.widths).length&&!this.previewWidths.size){
      const total=widths.reduce((sum,w)=>sum+w,0)
      const remaining=available-gutter-tableTail
      if(total>remaining&&remaining>=total*.76){
        const factor=remaining/total
        widths.forEach((w,i)=>{widths[i]=Math.max(Math.min(86,w),Math.floor(w*factor))})
      }
    }
    const requested=requestedFrozenCount(ctx)
    const frozen=frozenColumns(widths,requested,available||ctx.root?.clientWidth||window.innerWidth,gutter)
    this.metrics=computeColumnMetrics(widths,frozen,gutter,tableTail)
    this.baseHeight=baseRowHeight(ctx)
    const styleKey=JSON.stringify([this.baseHeight,!!ctx.v.compact,window.innerWidth,available,ctx.v.showPageIcon!==false])
    this.wrapColumns=[]
    for(let x=0;x<ctx.cols.length;x++){
      const c=ctx.cols[x]
      if(ctx.v.wrap[c.id]??ctx.v.wrapAll){
        this.wrapColumns.push({c,x,signature:JSON.stringify([styleKey,c.id,c.type,this.metrics.widths[x]])})
      }
    }
    this.heightSignature=JSON.stringify(this.wrapColumns.map(w=>w.signature))
    if(!this.wrapColumns.length)this.heightCache.clear()
  }

  wrappedHeightRecord(item){
    const previous=this.heightCache.get(item.key),cells=new Map()
    let height=this.baseHeight
    for(const {c,x,signature:colSignature} of this.wrapColumns){
      const signature=c.type==='title'?colSignature+'|'+JSON.stringify([item.tree?.depth,item.tree?.count,item.tree?.closed]):colSignature
      const text=display(S.doc,item.p,c)
      let cached=previous?.cells.get(c.id)
      if(!cached||cached.signature!==signature||cached.text!==text){
        // Only an estimate: explicit newlines count even in very short strings.
        // The 12-line cap never applies to natural DOM measurements.
        const charsPerLine=Math.max(6,Math.floor((Math.max(60,this.metrics.widths[x])-18)/11))
        let lines=0
        for(const part of text.split(/\r\n?|\n/))lines+=Math.max(1,Math.ceil(part.length/charsPerLine))
        cached={signature,text,height:Math.max(this.baseHeight,Math.min(12,lines)*20+(this.ctx.v.compact?8:16))}
      }
      cells.set(c.id,cached)
      height=Math.max(height,cached.height)
    }
    const record={signature:this.heightSignature,cells,height}
    this.heightCache.set(item.key,record)
    return record
  }

  buildFlatItems(){
    const ctx=this.ctx,{db,v}=ctx
    const prop=column(db,v.group)
    const subProp=prop&&v.subGroup&&v.subGroup!==v.group?column(db,v.subGroup):null
    const buckets=subProp
      ?groupByNested(S.doc,ctx.rows,prop,subProp,v.hideEmpty===false)
      :groupBy(S.doc,ctx.rows,prop,v.hideEmpty===false).map(([key,rows])=>({key,rows,subGroups:undefined}))

    this.footer?.el.remove()
    this.footer=null
    const items=[]
    const drawn=[]
    const drawnIndex=new Map()
    const rowIdToFlat=new Map()
    const nested=db.subitems&&(!v.subitems||v.subitems==='nested')
    const hasSummary=ctx.cols.some(c=>v.calc?.[c.id])
    let rowCounter=0

    const pushRowList=(list: any[], groupKey: string, subKey?: string)=>{
      const visible=nested?recordTree(list,p=>S.collapsed.has(foldedKey(ctx,p))):list
      for(let i=0;i<visible.length;i++){
        const entry=visible[i]
        const p=nested?entry.p:entry
        const dIdx=drawn.length
        drawn.push(p)
        drawnIndex.set(p.id,dIdx)
        const flatIdx=items.length
        rowIdToFlat.set(p.id,flatIdx)
        items.push({kind:'row',key:'r:'+p.id+':'+groupKey+(subKey!==undefined?':'+subKey:''),p,rowNo:rowCounter++,drawnIdx:dIdx,groupKey,subKey,tree:nested?entry:null})
      }
    }

    // The query already includes any requested empty groups. A generic add row
    // must not invent an unassigned group or override a filter's initial value.
    if(!buckets.length&&!ctx.locked&&!ctx.orderLocked)items.push({kind:'add',key:'add'})
    for(const {key,rows,subGroups} of buckets){
      const closed=prop&&S.collapsed.has(v.id+':'+key)
      if(prop){
        items.push({kind:'group',key:'g:'+key,groupKey:key,prop,count:rows.length,closed})
        if(closed)continue
      }
      if(subProp&&subGroups){
        for(const sg of subGroups){
          const subUid='sub:'+v.id+':'+key+':'+sg.key
          const subClosed=S.collapsed.has(subUid)
          items.push({kind:'subgroup',key:'sg:'+key+':'+sg.key,groupKey:key,subKey:sg.key,subUid,prop:subProp,count:sg.rows.length,closed:subClosed})
          if(!subClosed)pushRowList(sg.rows,key,sg.key)
        }
      }else{
        pushRowList(rows,key)
      }
      if(!ctx.locked&&!ctx.orderLocked){
        // Pure visual guides. No blank records in counts, filters, exports or sync.
        if(!db.order.length&&!ctx.p.database&&!ctx.expanded&&!ctx.b.linked&&!prop&&
           !S.query[ctx.b.id]&&!filteredView(ctx).filters.length){
          for(let i=0;i<3;i++)items.push({kind:'guide',key:'guide:'+i})
        }
        items.push({kind:'add',key:'a:'+key,groupKey:key,prop})
      }
      if(hasSummary||(!prop&&!ctx.configLocked)){
        const item={kind:'summary',key:'s:'+key,groupKey:key,rows}
        if(prop){
          if(hasSummary)items.push(item)
        }else{
          // Keep the overall footer outside the recycled rows and in the
          // same horizontal scroll container as the header and cells.
          const el=div('db-vsummary db-vfooter'+(hasSummary?' has-calc':' hover-calc'))
          el.setAttribute('role','row')
          this.footer={el,item,colMap:new Map(),hasCalc:hasSummary}
          if(this.metrics.gutterWidth){
            const gutter=div('db-v-gutter frozen')
            gutter.style.width=this.metrics.gutterWidth+'px'
            el.append(gutter)
          }
          this.grid.append(el)
        }
      }
    }

    ctx.drawn=drawn
    ctx.drawnIndex=drawnIndex
    this.flatItems=items
    this.rowIdToFlat=rowIdToFlat
    const active=S.cell?.block===ctx.b.id?S.cell:null
    const cursor=reconcileRange(selectionFor(ctx.b.id),active,this.axes,drawn,ctx.cols,drawnIndex)
    if(active)S.cell=cursor
    this.axes={rows:drawn,cols:ctx.cols}

    const baseH=baseRowHeight(ctx)
    const heights=new Int32Array(items.length)
    for(let i=0;i<items.length;i++){
      const it=items[i]
      if(it.kind==='group'){heights[i]=44;continue}
      if(it.kind==='subgroup'){heights[i]=36;continue}
      if(it.kind==='guide'){heights[i]=baseH;continue}
      if(it.kind==='add'){heights[i]=35;continue}
      if(it.kind==='summary'){heights[i]=34;continue}
      heights[i]=this.wrapColumns.length?this.wrappedHeightRecord(it).height:baseH
    }
    this.virtualizer.resetHeights(heights)
  }

  updateLayoutClasses(){
    const ctx=this.ctx,{v,db}=ctx
    this.grid.className='db-grid db-vgrid'+(v.lines===false?' borderless':'')+(v.compact?' compact-rows':'')
    this.grid.style.setProperty('--db-add-inset',this.metrics.gutterWidth+'px')
    this.grid.setAttribute('aria-label',db.title||title(ctx.p))
    const fullPage=!!(ctx.p.database||ctx.expanded)
    const inlineVirtual=!fullPage&&(this.flatItems.length>40||ctx.cols.length>12)
    this.vscroll.classList.toggle('full-vscroll',fullPage)
    this.vscroll.classList.toggle('inline-vscroll',inlineVirtual)
    this.vscroll.classList.toggle('natural-vscroll',!fullPage&&!inlineVirtual)
  }

  updateData(ctx,restoreScroll=false){
    this.cancelColumnMove()
    // Snapshot visible item positions for bounded, interruptible FLIP motion on sort/filter/group transitions
    const canAnimate=!restoreScroll&&moving()&&this.mounted.size>0&&this.mounted.size<=120
    const beforePos=canAnimate?new Map():null
    const prevFlatLen=this.flatItems.length
    if(beforePos){
      const scrollTop=this.vscroll.scrollTop
      const mapping=this.virtualizer.computeWindow(scrollTop,this.getViewportSize().vh,performance.now()).mapping
      for(const [idx,entry] of this.mounted){
        if(entry.item.kind==='row'||entry.item.kind==='group'){
          const y=Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx),scrollTop,mapping))
          beforePos.set(entry.itemKey,y)
        }
      }
    }

    this.ctx=ctx
    this.computeMetrics()
    this.buildFlatItems()
    this.updateLayoutClasses()
    this.emptyHint.hidden=!(ctx.rows.length===0&&(filteredView(ctx).filters.length||S.query[ctx.b.id]))

    // Clear stale mounted rows whose keys no longer match (keep container & scroll intact)
    this.summaryToken++
    for(const fid of this.summaryFrames)cancelAnimationFrame(fid)
    this.summaryFrames.clear()
    for(const [idx,entry] of this.mounted){
      this.unobserveRow(entry)
      this.cancelRowAnimation(entry)
      entry.el.remove()
    }
    this.mounted.clear()
    this.rowPool.length=0
    this.head.replaceChildren()
    this.headCells.clear()
    this.lastColKey=''

    this.head.style.width=this.metrics.totalWidth+'px'
    this.body.style.width=this.metrics.totalWidth+'px'

    if(restoreScroll){
      const mem=scrollMemory.get(ctx.b.id)
      if(mem){
        this.vscroll.scrollTop=mem.top
        this.vscroll.scrollLeft=mem.left
        this.pendingScrollRestore=this.vscroll.isConnected&&this.vscroll.clientWidth>0?null:{top:mem.top,left:mem.left}
      }
    }
    this.clampScroll()
    this.renderWindow()

    // Apply bounded, interruptible FLIP transition only to mounted viewport rows
    if(beforePos&&beforePos.size){
      const vh=this.getViewportSize().vh
      const scrollTop=this.vscroll.scrollTop
      const mapping=this.virtualizer.computeWindow(scrollTop,vh,performance.now()).mapping
      let animated=0,openedDown=false
      const structuralChange=this.flatItems.length!==prevFlatLen
      const fresh=[]
      for(const [idx,entry] of this.mounted){
        if(animated>=36)break
        if(entry.item.kind!=='row'&&entry.item.kind!=='group'&&entry.item.kind!=='add')continue
        const newY=Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx),scrollTop,mapping))
        const oldY=beforePos.get(entry.itemKey)
        if(oldY!==undefined){
          const dy=oldY-newY
          if(dy<-8)openedDown=true
          if(Math.abs(dy)>=2&&Math.abs(dy)<=vh*1.15){
            this.runRowAnimation(entry,[{transform:'translate3d(0,'+oldY+'px,0)'},{transform:'translate3d(0,'+newY+'px,0)'}],225)
            animated++
          }
        }else if(structuralChange&&fresh.length<24){
          fresh.push({entry,newY})
        }
      }
      fresh.forEach(({entry,newY},i)=>{
        if(openedDown){
          const stagger=Math.min(i,5)*15
          this.runRowAnimation(entry,[
            {opacity:0,transform:'translate3d(0,'+(newY-6)+'px,0)'},
            {opacity:0,offset:0.3,transform:'translate3d(0,'+(newY-4)+'px,0)'},
            {opacity:1,transform:'translate3d(0,'+newY+'px,0)'}
          ],220+stagger)
        }else{
          this.runRowAnimation(entry,[{opacity:0.45,transform:'translate3d(0,'+(newY+5)+'px,0)'},{opacity:1,transform:'translate3d(0,'+newY+'px,0)'}],175)
        }
      })
    }
  }

  getViewportSize(){
    const fullPage=!!(this.ctx.p.database||this.ctx.expanded)
    const height=this.vscroll.clientHeight||(fullPage?Math.max(480,(window.innerHeight||900)-160):Math.min(680,Math.max(320,this.virtualizer.tree.total+36)))
    const vh=Math.max(1,height-36-(this.footer?.hasCalc?40:0))
    const vw=this.vscroll.clientWidth||this.ctx.root?.clientWidth||window.innerWidth||1200
    return {vh,vw}
  }

  getPinnedIndices(){
    const pinnedRows=[],pinnedCols=[]
    const pin=(rowId,colId)=>{
      if(rowId){
        const rIdx=this.rowIdToFlat.get(rowId)
        if(rIdx!==undefined)pinnedRows.push(rIdx)
      }
      if(colId){
        const cIdx=this.ctx.cols.findIndex(c=>c.id===colId)
        if(cIdx>=0)pinnedCols.push(cIdx)
      }
    }
    if(editingCell&&editingCell.block===this.ctx.b.id)pin(editingCell.rowId,editingCell.colId)
    if(S.cell&&S.cell.block===this.ctx.b.id)pin(S.cell.p,S.cell.c)
    const origin=$('#pop > .popover')?.cellOrigin
    if(origin&&origin.block===this.ctx.b.id)pin(origin.row,origin.col)
    if(this.resizingColId)pin(null,this.resizingColId)
    if(this.columnMove)pinnedCols.push(this.columnMove.from)
    return {pinnedRows,pinnedCols}
  }

  renderHeader(visibleCols){
    const ctx=this.ctx,{v,cols,rows}=ctx,metrics=this.metrics
    const colKey=visibleCols.mountedIndices.join(',')+'|'+metrics.frozenCount+'|'+metrics.gutterWidth+'|'+ctx.locked+'|'+ctx.configLocked+'|'+JSON.stringify(filteredView(ctx).sorts)
    if(colKey===this.lastColKey){
      for(const [x,el] of this.headCells)positionColumnElement(el,metrics,x)
      const tail=$('.db-tail',this.head)
      if(tail)tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
      return
    }
    this.lastColKey=colKey
    this.head.replaceChildren()
    this.headCells.clear()

    // Sticky left gutter in header (select-all + row-no)
    if(!ctx.locked||v.rowNumbers){
      const gutter=div('db-v-gutter frozen')
      gutter.style.width=metrics.gutterWidth+'px'
      if(!ctx.locked){
        const picked=selected(ctx).size
        const boxes=checkbox(picked===rows.length&&rows.length>0,yes=>{
          S.rows.set(ctx.b.id,new Set(yes?ctx.rows.map(x=>x.id):[]));updateSelected(ctx)
        },L('选择所有行','Select all rows'))
        if(picked>0&&picked<rows.length)boxes.indeterminate=true
        gutter.append(span('row-tools check-all',boxes))
      }
      if(v.rowNumbers)gutter.append(span('row-no','#'))
      this.head.append(gutter)
    }

    for(const x of visibleCols.mountedIndices){
      const c=cols[x]
      const el=h('div',{class:'head-cell db-vcell','data-col':c.id,'data-col-idx':String(x),role:'columnheader'})
      const name=btn(typeIcon(c,16),c.name,(e,t)=>columnMenu(ctx,c,el),'head-name')
      name.setAttribute('aria-haspopup','dialog')
      name.dataset.menuAction='column:'+c.id
      if(c.description)name.dataset.tip=c.description
      if(x===metrics.frozenCount-1){
        name.append(icon('pin',13))
        name.dataset.tip=[c.description,L('已冻结 · 点击调整','Frozen · Click to adjust')].filter(Boolean).join('\n')
      }
      const sort=filteredView(ctx).sorts.find(s=>s.col===c.id)
      if(sort){
        el.setAttribute('aria-sort',sort.desc?'descending':'ascending')
        name.append(icon(sort.desc?'sortDown':'sortUp',14))
      }
      el.append(name)
      if(!ctx.configLocked){
        const validLayout=()=>{
          const live=this.ctx,{p,b,db}=live
          if(this.destroyed||!this.vscroll.isConnected||live.v!==v||live.configLocked||p.locked||db.locked||db.trash||
            S.doc?.pages[p.id]!==p||S.doc.dbs[db.id]!==db||S.doc.pages[db.page]?.locked||
            !p.blocks.includes(b)||v!==(b.views.find(view=>view.id===pref.views[b.id])||b.views[0]))return false
          if(S.team){
            const check={db,p,b,configLocked:false}
            S.team.configureDB(check)
            if(check.configLocked||!S.team.canEdit(p))return false
          }
          return true
        }
        const size=div('col-resize')
        size.onpointerdown=e=>{
          if(e.button!==0||this.resizingColId||this.columnMove||!validLayout())return
          const {p,b,v,db,cols,configLocked}=this.ctx
          const colIdx=cols.findIndex(colItem=>colItem.id===c.id)
          if(colIdx<0||configLocked)return
          const start=this.metrics.widths[colIdx],saved=v.widths[c.id]
          let next=start
          const valid=()=>validLayout()&&this.ctx.p===p&&this.ctx.b===b&&this.ctx.db===db&&this.ctx.v===v&&
            v.widths[c.id]===saved&&
            this.ctx.cols.some(col=>col.id===c.id)
          const reset=()=>{
            this.cancelWidth=null
            this.resizingColId=null
            this.previewWidths.delete(c.id)
          }
          const rollback=()=>{
            reset()
            if(!this.destroyed&&this.vscroll.isConnected)this.patchColumnWidth(c.id,start,false)
          }
          this.resizingColId=c.id
          this.cancelWidth=dragResize(e,dx=>{
            if(!valid())return this.cancelWidth?.()
            next=clamp(Math.round(start+dx),64,1080)
            this.patchColumnWidth(c.id,next,true)
          },()=>{
            if(!valid()||next===start)return rollback()
            reset()
            change(db.title||title(p),()=>v.widths[c.id]=next,{type:'db',db:db.id,blockId:b.id,viewId:v.id,kind:'col-width',colId:c.id,width:next},p)
            if(!this.destroyed&&this.ctx.v.widths[c.id]!==next)this.patchColumnWidth(c.id,start,false)
          },rollback)
        }
        size.ondblclick=e=>{
          stop(e)
          if(!validLayout())return
          const liveCtx=this.ctx
          let canvas=null
          try{canvas=document.createElement('canvas').getContext?.('2d')||null}catch{}
          if(canvas)canvas.font='14px '+(getComputedStyle(el).fontFamily||'sans-serif')
          const measure=str=>{
            if(canvas)return canvas.measureText(str).width
            let total=0
            for(const ch of str)total+=ch.charCodeAt(0)>255?14:8.2
            return total
          }
          const max=Math.max(measure(c.name)+25,...liveCtx.rows.slice(0,800).map(p=>measure(display(S.doc,p,c))))
          const nextW=clamp(Math.ceil(max+(c.type==='title'?66:34)),82,650)
          const colIdx=liveCtx.cols.findIndex(colItem=>colItem.id===c.id)
          if(colIdx>=0&&nextW===this.metrics.widths[colIdx]&&liveCtx.v.widths[c.id]===nextW)return
          change(liveCtx.db.title||title(liveCtx.p),()=>liveCtx.v.widths[c.id]=nextW,{type:'db',db:liveCtx.db.id,blockId:liveCtx.b.id,viewId:liveCtx.v.id,kind:'col-width',colId:c.id,width:nextW},liveCtx.p)
        }
        const active=()=>!this.resizingColId&&validLayout()&&!coveredCell(this.vscroll)
        const reorder=(id,target,after)=>{
          if(!active()||id===target)return
          const cur=this.ctx
          const ids=cur.db.columns.map(prop=>prop.id)
          if(!ids.includes(id)||!ids.includes(target))return
          const order=(v.columnOrder||[]).filter(key=>ids.includes(key))
          for(const key of ids)if(!order.includes(key))order.push(key)
          const before=order.slice()
          moveTo(order,id,target,after)
          if(!before.some((key,i)=>key!==order[i]))return
          viewChange(cur,()=>v.columnOrder=order)
          // If the drop crossed the pin boundary the saved scroll offset can
          // now put the moved column under a sticky cell. Keep it in view.
          const next=controllers.get(cur.b.id)
          if(next&&!next.destroyed&&next.ctx.v===v&&next.ctx.p===cur.p){
            const index=next.ctx.cols.findIndex(col=>col.id===id)
            const sc=next.vscroll
            const left=cellScrollLeft(next.metrics,index,sc.scrollLeft,sc.clientWidth)
            if(sc.scrollLeft!==left){
              sc.scrollLeft=left
              next.renderWindow()
            }
          }
        }
        name.draggable=true
        name.setAttribute('aria-description',L('单击设置属性，拖动调整列顺序','Click for property options or drag to reorder'))
        name.onpointerdown=e=>{
          if(this.columnMove||!active())return
          this.columnMove=beginColumnDrag(e,name,this,x,{
            valid:active,
            release:()=>{this.columnMove=null},
            mounted:()=>controllers.get(ctx.b.id)?.grid,
            commit:to=>reorder(c.id,cols[to].id,to>x)
          })||null
        }
        // Keep native drag events for clients without a pointer session.
        name.ondragstart=e=>{
          if(!active()||this.columnMove)return stop(e)
          e.stopPropagation();S.drag={type:'dbcol',block:ctx.b.id,col:c,view:v.id,owner:this,source:name}
          e.dataTransfer.setData('text/plain',c.name);e.dataTransfer.effectAllowed='move'
        }
        name.ondragend=()=>{
          if(S.drag?.source===name)S.drag=null
          this.headCells.forEach(cellEl=>cellEl.classList.remove('before','after'))
        }
        const accepts=d=>d?.type==='dbcol'&&d.owner===this&&d.source?.isConnected&&
          d.block===ctx.b.id&&d.view===v.id&&d.col.id!==c.id&&active()
        el.ondragover=e=>{
          if(!accepts(S.drag))return
          stop(e);el.classList.remove('before','after')
          el.classList.add(e.clientX>pos(el).left+pos(el).width/2?'after':'before')
        }
        el.ondragleave=e=>{if(!el.contains(e.relatedTarget))el.classList.remove('before','after')}
        el.ondrop=e=>{
          const d=S.drag,after=el.classList.contains('after')
          this.headCells.forEach(cellEl=>cellEl.classList.remove('before','after'))
          if(!accepts(d))return
          stop(e);S.drag=null
          reorder(d.col.id,c.id,after)
        }
        el.append(size)
      }
      positionColumnElement(el,metrics,x)
      this.headCells.set(x,el)
      this.head.append(el)
    }

    const tail=div('db-tail db-vcell',
      !ctx.configLocked?ib('plus',L('添加属性','Add property'),(e,t)=>chooseColumnType(ctx,t),'',17):null,
      ib('more',L('更多属性设置','More options'),(e,t)=>ctx.configLocked?settings(ctx,t):S.properties(ctx,t),'',17))
    tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
    tail.style.width=metrics.tailWidth+'px'
    this.head.append(tail)
  }

  mountRowItem(flatIdx,item,visibleCols){
    const ctx=this.ctx,{v,db}=ctx,metrics=this.metrics
    if(item.kind==='group'){
      const el=div('db-vitem db-vgroup')
      const groupUid=v.id+':'+item.groupKey
      const lbl=btn(item.closed?'right':'down',[groupLabel(ctx,item.prop,item.groupKey),span('group-count',String(item.count))],()=>{
        const opened=!!item.closed
        if(item.closed)S.collapsed.delete(groupUid);else S.collapsed.add(groupUid)
        S.render('db:'+db.id)
        const svg=ctx.root?.querySelector('.group-label[data-group-key="'+CSS.escape(groupUid)+'"] > svg:first-child')
        if(svg)animateUI(svg,[{rotate:opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
      },'btn group-label','',14)
      lbl.dataset.groupKey=groupUid
      lbl.setAttribute('aria-expanded',String(!item.closed))
      el.append(div('group-heading',lbl,!ctx.locked&&!ctx.orderLocked?ib('plus',L('在此组新建','New page in group'),()=>ctx.add({group:item.groupKey,inline:true}),'tiny',16):null))
      if(!ctx.locked&&item.prop){
        el.ondragover=e=>{
          if(S.drag?.type!=='dbrow'||S.drag.db!==db.id)return
          const liveCtx=contexts.get(ctx.b.id)||ctx,source=S.doc.pages[S.drag.row]
          if(!source||source.locked)return
          stop(e)
          const regroup=isRegroup(source,item.prop,item.groupKey)
          el.classList.toggle('drop-over',regroup&&!groupLocked(liveCtx,item.prop))
        }
        el.ondragleave=e=>{if(!el.contains(e.relatedTarget))el.classList.remove('drop-over')}
        el.ondrop=e=>{
          if(S.drag?.type!=='dbrow'||S.drag.db!==db.id)return
          stop(e);el.classList.remove('drop-over')
          const liveCtx=contexts.get(ctx.b.id)||ctx,source=S.doc.pages[S.drag.row];S.drag=null
          if(!source||source.locked)return
          if(!isRegroup(source,item.prop,item.groupKey))return
          if(groupLocked(liveCtx,item.prop))return toastReadOnlyGroup()
          recordChange(liveCtx,source,false,()=>moveGroup(liveCtx,source,item.groupKey))
        }
      }
      return {el,itemKey:item.key,item,colMap:null}
    }
    if(item.kind==='subgroup'){
      const el=div('db-vitem db-vsubgroup')
      const lbl=btn(item.closed?'right':'down',[groupLabel(ctx,item.prop,item.subKey),span('group-count',String(item.count))],()=>{
        if(item.closed)S.collapsed.delete(item.subUid);else S.collapsed.add(item.subUid)
        S.render('db:'+db.id)
      },'btn group-label sub-group-label','',13)
      lbl.dataset.groupKey=item.subUid
      lbl.setAttribute('aria-expanded',String(!item.closed))
      el.append(div('group-heading sub-heading',lbl))
      return {el,itemKey:item.key,item,colMap:null}
    }
    if(item.kind==='guide'){
      const el=btn(null,null,()=>ctx.add({inline:true}),'db-vitem db-guide',L('新建页面','New page'))
      el.tabIndex=-1
      if(metrics.gutterWidth){
        const gutter=span('db-v-gutter')
        gutter.style.width=metrics.gutterWidth+'px'
        el.append(gutter)
      }
      const entry={el,itemKey:item.key,item,colMap:new Map()}
      this.syncRowColumns(entry,visibleCols)
      return entry
    }
    if(item.kind==='add'){
      const el=div('db-vitem db-vadd',btn('plus',L('新建页面','New page'),()=>ctx.add({group:item.prop?item.groupKey:undefined,inline:true}),'btn add-row'))
      return {el,itemKey:item.key,item,colMap:null}
    }
    if(item.kind==='summary'){
      const el=div('db-vitem db-vsummary')
      const colMap=new Map()
      if(metrics.gutterWidth){
        const gutter=div('db-v-gutter frozen')
        gutter.style.width=metrics.gutterWidth+'px'
        el.append(gutter)
      }
      this.syncSummaryCells(el,colMap,item,visibleCols)
      return {el,itemKey:item.key,item,colMap}
    }

    // Data row (recycle pooled DOM node when available for 60 FPS fast scroll)
    const {p,rowNo,drawnIdx,groupKey,tree}=item
    const color=(v.colors||[]).find(rule=>matches(S.doc,p,column(db,rule.col),rule))
    const pooled=this.rowPool.length?this.rowPool.pop():null
    if(pooled){
      const el=pooled.el
      el.className='db-row db-vitem db-vrow'+(selected(ctx).has(p.id)?' selected-row':'')+(color?' tinted color-'+color.color:'')
      el.dataset.row=p.id
      el.dataset.flatIdx=String(flatIdx)
      if(tree)el.setAttribute('aria-level',String(tree.depth+1))
      else el.removeAttribute('aria-level')
      if(pooled.rowNoEl)pooled.rowNoEl.textContent=String(rowNo+1)
      if(pooled.checkEl)pooled.checkEl.checked=selected(ctx).has(p.id)
      pooled.itemKey=item.key
      pooled.item=item
      // Reuse existing cells in colMap and only add/remove columns that differ
      const wanted=new Set(visibleCols.mountedIndices)
      for(const [x,node] of pooled.colMap){
        if(!wanted.has(x)){node.remove();pooled.colMap.delete(x)}
        else fillCellNode(node,ctx,p,ctx.cols[x],x,tree,metrics,drawnIdx)
      }
      for(const x of visibleCols.mountedIndices){
        if(!pooled.colMap.has(x)){
          const cellEl=makeCellNode(ctx,p,ctx.cols[x],x,tree,metrics,drawnIdx)
          pooled.colMap.set(x,cellEl)
          el.append(cellEl)
        }
      }
      if(pooled.tailEl){
        pooled.tailEl.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
        pooled.tailEl.style.width=metrics.tailWidth+'px'
      }
      return pooled
    }
    const el=h('div',{
      class:'db-row db-vitem db-vrow'+(selected(ctx).has(p.id)?' selected-row':'')+(color?' tinted color-'+color.color:''),
      role:'row','data-row':p.id,'data-flat-idx':String(flatIdx),'aria-level':tree?tree.depth+1:null,
    })
    let checkEl=null,rowNoEl=null
    // Even with a zero-width touch gutter, attach the hold gesture to the row.
    if(metrics.gutterWidth||!ctx.locked){
      const gutter=div('db-v-gutter frozen')
      gutter.style.width=metrics.gutterWidth+'px'
      if(!ctx.locked){
        const liveItem=()=>this.flatItems[Number(el.dataset.flatIdx)]
        const tools=rowTools(ctx,p,el,()=>liveItem()?.groupKey,()=>liveItem()?.subKey)
        checkEl=$('.row-selector input',tools)
        gutter.append(tools)
      }
      if(v.rowNumbers){rowNoEl=span('row-no',String(rowNo+1));gutter.append(rowNoEl)}
      el.append(gutter)
    }

    const colMap=new Map()
    for(const x of visibleCols.mountedIndices){
      const c=ctx.cols[x]
      const cellEl=makeCellNode(ctx,p,c,x,tree,metrics,drawnIdx)
      colMap.set(x,cellEl)
      el.append(cellEl)
    }
    const tailEl=div('db-tail db-vcell')
    tailEl.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
    tailEl.style.width=metrics.tailWidth+'px'
    el.append(tailEl)

    return {el,itemKey:item.key,item,colMap,checkEl,rowNoEl,tailEl}
  }

  syncRowColumns(entry,visibleCols){
    const ctx=this.ctx,metrics=this.metrics
    const {el,item,colMap}=entry
    if(!colMap)return
    if(item.kind==='summary'){
      this.syncSummaryCells(el,colMap,item,visibleCols)
      return
    }
    const wanted=new Set(visibleCols.mountedIndices)
    for(const [x,node] of colMap){
      if(!wanted.has(x)){
        this.unobserveCell(entry,node)
        node.remove()
        colMap.delete(x)
      }else{
        positionColumnElement(node,metrics,x)
      }
    }
    for(const x of visibleCols.mountedIndices){
      if(!colMap.has(x)){
        if(item.kind==='guide'){
          const mark=span('db-vcell')
          positionColumnElement(mark,metrics,x)
          colMap.set(x,mark)
          el.append(mark)
          continue
        }
        const cellEl=makeCellNode(ctx,item.p,ctx.cols[x],x,item.tree,metrics,item.drawnIdx)
        colMap.set(x,cellEl)
        el.append(cellEl)
        this.observeCell(entry,cellEl)
        if(cellEl.classList.contains('wrap'))entry.measureDirty=true
      }
    }
    const tail=$('.db-tail',el)
    if(tail)tail.style.left=(metrics.totalWidth-metrics.tailWidth)+'px'
  }

  syncSummaryCells(el,colMap,item,visibleCols){
    const ctx=this.ctx,metrics=this.metrics
    const showHoverCalc=el.classList.contains('db-vfooter')&&!ctx.configLocked
    const visible=visibleCols.mountedIndices.filter(x=>showHoverCalc||x<metrics.frozenCount||ctx.v.calc?.[ctx.cols[x].id])
    const wanted=new Set(visible)
    for(const [x,node] of colMap){
      if(!wanted.has(x)){node.remove();colMap.delete(x)}
      else positionColumnElement(node,metrics,x)
    }
    for(const x of visible){
      if(colMap.has(x))continue
      const c=ctx.cols[x]
      const mode=ctx.v.calc?.[c.id]
      let node
      if(mode)node=this.buildSummaryCell(c,x,item.rows,mode)
      else if(showHoverCalc){
        node=btn(null,span('agg-prompt',L('计算','Calculate'),icon('down',12)),(e,t)=>calcMenu(ctx,c,t),'calc-cell calc-empty db-vcell')
        node.setAttribute('aria-label',c.name+' · '+L('计算','Calculate'))
        node.dataset.col=c.id;node.dataset.colIdx=String(x)
      }else{
        node=div('db-vcell')
        node.dataset.col=c.id;node.dataset.colIdx=String(x)
      }
      positionColumnElement(node,metrics,x)
      colMap.set(x,node)
      el.append(node)
    }
  }

  buildSummaryCell(c: any, x: any, rows: any, mode: any){
    const ctx=this.ctx
    const lbl=aggLabel(mode)
    let val=null,deferred=false
    if(rows.length>4000){
      const cached=getCachedColumnAggregate(ctx.db,rows,c,mode)
      if(cached.hit)val=cached.value
      else deferred=true
    }else{
      val=calculateColumn(S.doc,ctx.db,rows,c,mode)
    }
    const valEl=span('agg-value',deferred?'…':typeof val==='number'?formatNumber(val,['sum','avg','median','min','max','range'].includes(mode)?c:null):String(val))
    const el=btn(null,[span('agg-label',lbl),valEl],(e,t)=>calcMenu(ctx,c,t),'calc-cell db-vcell')
    el.dataset.col=c.id
    el.dataset.colIdx=String(x)
    el.disabled=ctx.configLocked
    el.setAttribute('aria-label',c.name+' · '+lbl+' '+valEl.textContent)
    valEl.setAttribute('aria-live','polite')
    if(deferred)this.scheduleSummaryCalc(valEl,c,mode,rows)
    return el
  }

  scheduleSummaryCalc(valEl,c,mode,rows){
    const token=this.summaryToken,db=this.ctx.db,doc=S.doc
    const vals=new Array(rows.length)
    let cursor=0
    const step=()=>{
      if(this.destroyed||this.summaryToken!==token||!valEl.isConnected)return
      const t0=performance.now()
      while(cursor<rows.length&&performance.now()-t0<3.5){
        const end=Math.min(rows.length,cursor+400)
        for(;cursor<end;cursor++)vals[cursor]=cell(doc,rows[cursor],c)
      }
      if(cursor<rows.length){
        const fid=requestAnimationFrame(()=>{this.summaryFrames.delete(fid);step()})
        this.summaryFrames.add(fid)
        return
      }
      const res=calculate(vals,mode)
      setCachedColumnAggregate(db,rows,c,mode,res)
      if(!this.destroyed&&this.summaryToken===token&&valEl.isConnected){
        valEl.textContent=typeof res==='number'?formatNumber(res,['sum','avg','median','min','max','range'].includes(mode)?c:null):String(res)
        valEl.parentElement.setAttribute('aria-label',c.name+' · '+aggLabel(mode)+' '+valEl.textContent)
      }
    }
    const fid=requestAnimationFrame(()=>{this.summaryFrames.delete(fid);step()})
    this.summaryFrames.add(fid)
  }

  renderWindow(){
    if(this.destroyed)return
    if(this.vscroll.isConnected&&this.vscroll.clientWidth>0)this.clampScroll()
    const {vh,vw}=this.getViewportSize()
    const scrollTop=this.vscroll.scrollTop
    const scrollLeft=this.vscroll.scrollLeft
    const {pinnedRows,pinnedCols}=this.getPinnedIndices()
    const win=this.virtualizer.computeWindow(scrollTop,vh,performance.now(),pinnedRows)
    const visCols=computeVisibleColumns(this.metrics,scrollLeft,vw,2,pinnedCols)

    this.lastAnchorIndex=win.anchorIndex
    this.body.classList.toggle('db-compressed',win.mapping.compressed)
    this.body.style.height=Math.max(0,win.mapping.virtualHeight)+'px'
    this.renderHeader(visCols)
    if(this.footer){
      const {el,colMap,item}=this.footer
      el.style.width=this.metrics.totalWidth+'px'
      this.syncSummaryCells(el,colMap,item,visCols)
    }

    const wanted=new Set(win.mountedIndices)
    for(const [idx,entry] of this.mounted){
      if(!wanted.has(idx)){
        this.unobserveRow(entry)
        this.cancelRowAnimation(entry)
        entry.el.remove()
        this.mounted.delete(idx)
        if(entry.item.kind==='row'&&this.rowPool.length<48){
          this.rowPool.push(entry)
        }
      }
    }

    const wrapAny=this.wrapColumns.length>0
    const frag=document.createDocumentFragment()
    const toMeasure=[]
    for(const idx of win.mountedIndices){
      const item=this.flatItems[idx]
      if(!item)continue
      let entry=this.mounted.get(idx)
      if(!entry){
        entry=this.mountRowItem(idx,item,visCols)
        this.mounted.set(idx,entry)
        frag.append(entry.el)
        if(wrapAny&&item.kind==='row'){
          for(const node of entry.colMap.values())this.observeCell(entry,node)
          entry.measureDirty=true
        }
      }else{
        this.syncRowColumns(entry,visCols)
      }
      if(wrapAny&&item.kind==='row'&&(entry.measureDirty||entry.heightSignature!==this.heightSignature))toMeasure.push([idx,entry])
      const logicalY=this.virtualizer.tree.offsetOf(idx)
      const visualY=toVisualTop(logicalY,scrollTop,win.mapping)
      entry.el.style.transform='translate3d(0,'+Math.round(visualY)+'px,0)'
      entry.el.style.height=this.virtualizer.tree.get(idx)+'px'
    }
    if(frag.childNodes.length)this.body.append(frag)
    this.columnMove?.mount()
    if(toMeasure.length||this.pendingMeasurements.size)this.measureWrappedRows(toMeasure)
  }

  measureWrappedRows(pairs){
    for(const [idx,entry] of pairs){
      if(entry.item.kind==='row'&&this.wrapColumns.length)this.pendingMeasurements.set(idx,entry)
    }
    if(this.destroyed||this.measureFrame||!this.pendingMeasurements.size)return
    this.measureFrame=requestAnimationFrame(()=>{
      this.measureFrame=0
      this.flushWrappedRows()
    })
  }

  flushWrappedRows(){
    // Construction happens before insertion. Hidden/detached tables keep their
    // estimates until a viewport resize/render can request a valid measurement.
    if(this.destroyed||!this.vscroll.isConnected||!this.vscroll.clientWidth||!this.vscroll.clientHeight)return
    const pairs=[]
    for(const [idx,entry] of this.pendingMeasurements){
      if(this.mounted.get(idx)!==entry){this.pendingMeasurements.delete(idx);continue}
      if(!entry.el.isConnected)continue
      const box=entry.el.getClientRects()[0]
      if(box&&box.width>0&&box.height>0){
        pairs.push([idx,entry])
        this.pendingMeasurements.delete(idx)
      }
    }
    if(!pairs.length)return
    let totalAdjust=0,changed=false
    // Relax all wrapped cells before reading any border boxes. In particular,
    // sticky/frozen cells must not stretch back to the assigned row height.
    for(const [,entry] of pairs)entry.el.classList.add('db-measuring')
    try{
      for(const [idx,entry] of pairs){
        const record=this.wrappedHeightRecord(entry.item)
        const border=parseFloat(getComputedStyle(entry.el).borderBottomWidth)||0
        for(const [x,node] of entry.colMap){
          if(!node.classList.contains('wrap'))continue
          const box=node.getBoundingClientRect()
          if(box.width<=0||box.height<=0)continue
          const cached=record.cells.get(this.ctx.cols[x].id)
          if(cached)cached.height=Math.ceil(box.height+border)
        }
        // Include offscreen columns (measured or estimated); horizontal
        // virtualization must never let a short column erase a taller one.
        let height=this.baseHeight
        for(const cached of record.cells.values())height=Math.max(height,cached.height)
        record.height=height
        entry.measureDirty=false
        entry.heightSignature=this.heightSignature
        const {delta,scrollAdjust}=this.virtualizer.updateHeight(idx,height,this.lastAnchorIndex)
        if(delta!==0){changed=true;totalAdjust+=scrollAdjust}
      }
    }finally{
      for(const [,entry] of pairs)entry.el.classList.remove('db-measuring')
    }
    if(changed){
      if(totalAdjust!==0)this.vscroll.scrollTop+=totalAdjust
      // Only new/dirty rows are queued by renderWindow, so a height update
      // cannot schedule another measurement of itself indefinitely.
      this.renderWindow()
    }
  }

  observeCell(entry,node){
    if(!this.resizeObs||!node.classList.contains('wrap'))return
    const targets=[...node.children].filter(child=>!child.matches('.open-row,.fill-handle'))
    if(!entry.observedCells)entry.observedCells=new Map()
    entry.observedCells.set(node,targets)
    for(const target of targets){
      this.observedContents.set(target,{entry,width:-1,height:-1})
      this.resizeObs.observe(target)
    }
  }

  unobserveCell(entry,node){
    const targets=entry.observedCells?.get(node)
    if(!targets)return
    for(const target of targets){
      this.resizeObs?.unobserve(target)
      this.observedContents.delete(target)
    }
    entry.observedCells.delete(node)
  }

  unobserveRow(entry){
    if(entry.observedCells)for(const node of entry.observedCells.keys())this.unobserveCell(entry,node)
    const idx=Number(entry.el.dataset.flatIdx)
    if(this.pendingMeasurements.get(idx)===entry)this.pendingMeasurements.delete(idx)
  }

  onResize(entries){
    if(this.destroyed)return
    const pairs=[]
    for(const rec of entries){
      const observed=this.observedContents.get(rec.target)
      if(!observed)continue
      const {width,height}=rec.contentRect
      if(observed.width===width&&observed.height===height)continue
      observed.width=width;observed.height=height
      const entry=observed.entry,idx=Number(entry.el.dataset.flatIdx)
      if(this.mounted.get(idx)===entry)pairs.push([idx,entry])
    }
    this.measureWrappedRows(pairs)
  }

  scrollToCell(rowId,colId,rowStart=false){
    const flatIdx=this.rowIdToFlat.get(rowId)
    if(flatIdx===undefined)return
    const {vh,vw}=this.getViewportSize()
    const mapping=this.virtualizer.computeWindow(this.vscroll.scrollTop,vh,performance.now()).mapping
    const rowTop=this.virtualizer.tree.offsetOf(flatIdx)
    const rowH=this.virtualizer.tree.get(flatIdx)
    const logicalCur=mapping.compressed?this.vscroll.scrollTop*mapping.scale:this.vscroll.scrollTop
    if(rowTop<logicalCur){
      this.vscroll.scrollTop=toScrollTopForLogical(rowTop,vh,mapping)
    }else if(rowTop+rowH>logicalCur+vh){
      this.vscroll.scrollTop=toScrollTopForLogical(rowTop+rowH-vh+8,vh,mapping)
    }
    const cIdx=this.ctx.cols.findIndex(c=>c.id===colId)
    this.vscroll.scrollLeft=cellScrollLeft(this.metrics,cIdx,this.vscroll.scrollLeft,vw,rowStart)
    this.renderWindow()
  }

  /**
   * Fine-grained column width update: zero row rebuilds.
   * During active pointer drag (`preview=true`), updates ephemeral preview widths
   * without mutating S.doc / S.base so undo diffs and server sync stay intact.
   */
  patchColumnWidth(colId,nextWidth,preview=false){
    const ctx=this.ctx
    const x=ctx.cols.findIndex(c=>c.id===colId)
    if(x<0)return
    if(preview)this.previewWidths.set(colId,nextWidth)
    else this.previewWidths.delete(colId)
    this.computeMetrics()
    this.head.style.width=this.metrics.totalWidth+'px'
    this.body.style.width=this.metrics.totalWidth+'px'
    for(const [ci,el] of this.headCells)positionColumnElement(el,this.metrics,ci)
    if(this.footer){
      this.footer.el.style.width=this.metrics.totalWidth+'px'
      for(const [ci,node] of this.footer.colMap)positionColumnElement(node,this.metrics,ci)
    }
    const headTail=$('.db-tail',this.head)
    if(headTail)headTail.style.left=(this.metrics.totalWidth-this.metrics.tailWidth)+'px'
    for(const entry of this.mounted.values()){
      if(!entry.colMap)continue
      for(const [ci,node] of entry.colMap)positionColumnElement(node,this.metrics,ci)
      const tail=$('.db-tail',entry.el)
      if(tail)tail.style.left=(this.metrics.totalWidth-this.metrics.tailWidth)+'px'
    }
    this.clampScroll()
    this.renderWindow()
    repositionTablePopover(ctx)
  }

  /**
   * Fine-grained cell patch: updates only affected cells + dependent formulas + summary cells.
   * Returns true if handled in-place without rebuilding rows.
   */
  patchCells(rows,colId){
    const ctx=this.ctx
    if(columnAffectsView(ctx,colId))return false
    const depCols=new Set([colId,...getFormulaGraph(ctx.db).getAffectedColumns(colId)])
    const changedColIndices=new Set<number>()
    ctx.cols.forEach((c,idx)=>{
      if(depCols.has(c.id))changedColIndices.add(idx)
    })
    const wrapAffected=this.wrapColumns.some(({c})=>depCols.has(c.id))
    const toMeasure=[]
    let totalAdjust=0,heightsChanged=false
    for(const p of rows){
      const flatIdx=this.rowIdToFlat.get(p.id)
      if(flatIdx===undefined)continue
      const item=this.flatItems[flatIdx]
      item.p=p
      const entry=this.mounted.get(flatIdx)
      if(wrapAffected){
        const cached=this.heightCache.get(item.key)
        for(const id of depCols)cached?.cells.delete(id)
        if(entry){entry.measureDirty=true;toMeasure.push([flatIdx,entry])}
        else{
          const {delta,scrollAdjust}=this.virtualizer.updateHeight(flatIdx,this.wrappedHeightRecord(item).height,this.lastAnchorIndex)
          if(delta!==0){heightsChanged=true;totalAdjust+=scrollAdjust}
        }
      }
      if(!entry||!entry.colMap)continue
      for(const x of changedColIndices){
        const node=entry.colMap.get(x)
        if(node){
          this.unobserveCell(entry,node)
          fillCellNode(node,ctx,p,ctx.cols[x],x,entry.item.tree,this.metrics,entry.item.drawnIdx)
          this.observeCell(entry,node)
        }
      }
    }
    // Include the sticky footer, even when the edited row scrolls out of view.
    const summaries=this.footer?[this.footer]:this.mounted.values()
    for(const entry of summaries){
      if(entry.item.kind!=='summary'||!entry.colMap)continue
      for(const x of changedColIndices){
        const c=ctx.cols[x]
        const mode=ctx.v.calc?.[c.id]
        if(!mode)continue
        const oldNode=entry.colMap.get(x)
        if(!oldNode)continue
        const fresh=this.buildSummaryCell(c,x,entry.item.rows,mode)
        positionColumnElement(fresh,this.metrics,x)
        oldNode.replaceWith(fresh)
        entry.colMap.set(x,fresh)
      }
    }
    if(totalAdjust!==0)this.vscroll.scrollTop+=totalAdjust
    if(heightsChanged)this.renderWindow()
    if(toMeasure.length)this.measureWrappedRows(toMeasure)
    return true
  }
}

function databaseTitle(ctx){
  const {db,b,p}=ctx
  if(p.database&&!ctx.expanded||b.hideTitle&&!ctx.expanded)return null
  const canEdit=!ctx.configLocked
  const name=h('div',{class:'db-title',contenteditable:canEdit?'plaintext-only':'false',role:'textbox','aria-label':L('数据库名称','Database title'),'data-placeholder':L('新数据库','New database'),
    oninput:()=>typing(p,b.id+'-db-name',()=>{
      db.title=name.textContent.replace(/\n/g,'')
      if(S.doc.pages[db.page]?.database)S.doc.pages[db.page].title=db.title
    },'workspace'),
    onkeydown:e=>{if(e.key==='Enter'&&!e.isComposing){stop(e);name.blur();if(!ctx.locked&&!ctx.orderLocked&&!db.order.length)ctx.add({inline:true})}},
    onblur:()=>{if(!name.textContent)name.replaceChildren()}},db.title)
  const tools=ib('more',L('数据库操作','Database options'),(e,t)=>settings(ctx,t),'db-name-more tiny')
  tools.dataset.menuAction='db-title'
  tools.append(icon('down',18))
  return div('db-title-row',b.linked?ib('arrowUpRight',L('前往数据源','Open source'),()=>openSource(ctx),'tiny'):null,name,db.locked?icon('lock',17):null,tools)
}
function databaseHeading(ctx){
  const name=databaseTitle(ctx)
  const single=!!name&&!ctx.expanded&&ctx.b.views.length===1
  ctx.root.classList.toggle('single-toolbar',single)
  if(single)return [toolbar(ctx,name)]
  return [name,toolbar(ctx)].filter(Boolean)
}
function repositionTablePopover(ctx){
  const panel=$('#pop > .popover')
  if(!panel)return
  const origin=panel.cellOrigin
  const isEditing=editingCell&&editingCell.block===ctx.b.id&&panel.classList.contains('text-cell-pop')
  if((origin&&origin.block===ctx.b.id)||isEditing){
    const rowId=origin?origin.row:editingCell.rowId
    const colId=origin?origin.col:editingCell.colId
    const el=findCell(ctx.b.id,rowId,colId)
    if(el)panel.bindTrigger?.(el)
    panel.reposition?.()
  }
}
function reconcileCellPicker(ctx){
  const panel=$('#pop > .popover')
  if(!panel)return
  const from=panel.cellOrigin||(editingCell&&editingCell.block===ctx.b.id&&panel.classList.contains('text-cell-pop')
    ?{block:editingCell.block,db:ctx.db.id,view:ctx.v.id,row:editingCell.rowId,col:editingCell.colId,type:null}:null)
  if(!from||from.block!==ctx.b.id)return
  const c=ctx.cols.find(col=>col.id===from.col)
  if(ctx.db.id!==from.db||ctx.v.id!==from.view||ctx.v.layout!=='table'||
      !ctx.drawnIndex.has(from.row)||!c||(from.type&&c.type!==from.type)||ctx.locked||
      S.doc.pages[from.row]?.locked||S.team?.columnLocked(ctx,c)){
    dismiss('escape')
    return
  }
  // Missing DOM is normal during virtualization. Rebind only a mounted
  // replacement. A filter, hidden column or changed view cancels the draft.
  const bind=()=>{
    const el=findCell(from.block,from.row,from.col)
    if(el)panel.bindTrigger?.(el)
    else panel.reposition?.()
  }
  if(ctx.root.isConnected)bind()
  else queueMicrotask(bind)
}
function redrawRows(ctx){
  ctx.rows=query(S.doc,ctx.db,filteredView(ctx),S.query[ctx.b.id]||'')
  ctx.drawn=ctx.rows
  ctx.drawnIndex=new Map(ctx.rows.map((p,i)=>[p.id,i]))
  const view=$('.db-canvas',ctx.root)
  if(!view)return
  if(ctx.v.layout==='table'){
    destroyLayout(ctx.b.id)
    let ctrl=controllers.get(ctx.b.id)
    if(ctrl&&!ctrl.destroyed&&view.contains(ctrl.vscroll)){
      ctrl.updateData(ctx,false)
    }else{
      ctrl?.destroy()
      ctrl=new VirtualTableController(ctx)
      controllers.set(ctx.b.id,ctrl)
      view.replaceChildren(ctrl.vscroll)
    }
  }else{
    controllers.get(ctx.b.id)?.destroy()
    controllers.delete(ctx.b.id)
    destroyLayout(ctx.b.id)
    const x=view.scrollLeft
    view.replaceChildren(renderLayout(ctx))
    view.scrollLeft=x
  }
  updateSelected(ctx)
  reconcileCellPicker(ctx)
}
function buildContext(p: any, b: any, v: any, db: any, root: any, expanded?: any){
  const ctx: any={p,b,v,db,root,expanded,cols:visibleCols(db,v),locked:!!(p.locked||S.doc.pages[db.page]?.locked),
    configLocked:!!(db.locked||p.locked||S.doc.pages[db.page]?.locked),
    revision:S.rev,serial:S.editSerial,access:S.team?.access}
  S.team?.configureDB(ctx)
  attachFilters(ctx,S.team&&!S.team.public?S.team.info.user.id:'')
  ctx.open=(record,options: any = {})=>S.openRow(record,{ctx,mode:v.peek||'side',...options})
  ctx.add=options=>addRow(ctx,options)
  ctx.menu=(rec,r)=>rowMenu(ctx,rec,r)
  ctx.move=(rec,k,c?)=>moveGroup(ctx,rec,k,c)
  ctx.drag=(rec,t)=>dragRow(ctx,rec,t)
  ctx.rowTools=(rec,el,key)=>rowTools(ctx,rec,el,()=>key)
  ctx.select=rec=>selectRow(ctx,rec,!selected(ctx).has(rec.id))
  return ctx
}
export function renderDatabase(p,b,expanded=false){
  const db=S.doc.dbs[b.db]
  if(!db||db.trash||trashed(S.doc,S.doc.pages[db.page]))return div('missing-db',icon('table'),L('数据源已移至回收站','Data source removed'))
  const v=b.views.find(x=>x.id===pref.views[b.id])||b.views[0]
  const root=h('section',{class:'database layout-'+v.layout+(expanded?' expanded':''),tabindex:-1,'data-block':b.id,'data-db':db.id})
  const ctx=buildContext(p,b,v,db,root,expanded)

  const prior=contexts.get(b.id)
  if(prior&&prior.expanded!==expanded&&prior.root.closest('#scroll')&&prior.root.isConnected&&
    v.layout==='table'&&['p','b','v','db','revision','serial','access','locked','configLocked'].every(k=>prior[k]===ctx[k])&&
    !prior.root.querySelector('video,audio,iframe,.db-cell:focus-within')){
    prior.expanded=expanded
    const live=prior.root
    live.classList.toggle('expanded',expanded)
    $(':scope > .db-title-row',live)?.remove()
    $(':scope > .db-toolbar',live).replaceWith(...databaseHeading(prior))
    for(const el of $$('.db-cell.focused,.db-cell.in-range',live))el.classList.remove('focused','in-range')
    if(live.classList.contains('selecting-rows')||S.rows.get(b.id)?.size)updateSelected(prior)
    const ctrl=controllers.get(b.id)
    if(ctrl){ctrl.updateLayoutClasses();ctrl.onWindowResizeBound()}
    return live
  }

  contexts.set(b.id,ctx)
  append(root,databaseHeading(ctx),div('bulk-holder'),h('div',{class:'db-canvas','data-scroll-key':b.id}))
  redrawRows(ctx)
  return root
}
export function refreshDatabase(id,hint=null){
  refreshOneDatabase(id,hint)
  // A second database on this page can show a rollup of the edited record.
  const visible=new Set([...contexts.values()].filter(ctx=>ctx.root.isConnected).map(ctx=>ctx.db.id))
  for(const other of visible)if(other!==id&&needsTableRefresh(other))refreshOneDatabase(other)
}
function refreshOneDatabase(id,hint=null){
  const autoEdits=consumeCellEdits(id)
  if(autoEdits==='full')hint=null
  if(!hint&&autoEdits&&autoEdits!=='full'&&autoEdits.cols.size===1){
    hint={kind:'cell',rows:[...autoEdits.rows],colId:[...autoEdits.cols][0]}
  }
  const focus=document.activeElement,old=focus?.closest?.('.db-cell')
  for(const root of $$('.database[data-db="'+id+'"]')){
    const blockId=root.dataset.block
    const prevCtx=contexts.get(blockId)
    if(!prevCtx)continue
    const current=S.doc.pages[prevCtx.p.id],b=current?.blocks.find(x=>x.id===blockId)
    if(!b)continue
    const db=S.doc.dbs[b.db]
    if(!db||db.trash){
      controllers.get(blockId)?.destroy()
      controllers.delete(blockId)
      destroyLayout(blockId)
      root.replaceWith(renderDatabase(current,b,prevCtx.expanded))
      continue
    }
    const v=b.views.find(x=>x.id===pref.views[b.id])||b.views[0]
    const ctrl=controllers.get(blockId)

    // Fast path 1: column width patch (zero row rebuild)
    if(hint?.kind==='col-width'){
      if(hint.blockId&&hint.blockId!==blockId)continue
      if(ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&(!hint.viewId||hint.viewId===v.id)){
        prevCtx.p=current;prevCtx.b=b;prevCtx.v=v;prevCtx.db=db;prevCtx.revision=S.rev;prevCtx.serial=S.editSerial
        ctrl.patchColumnWidth(hint.colId,hint.width,false)
        continue
      }
    }

    // Fast path 2: single/multi cell edit patch (zero full rebuild when sort/filter/group unaffected)
    if(hint?.kind==='cell'&&ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&
      prevCtx.cols.length===visibleCols(db,v).length){
      prevCtx.revision=S.rev;prevCtx.serial=S.editSerial
      if(ctrl.patchCells(hint.rows,hint.colId)){
        updateSelected(prevCtx)
        continue
      }
    }

    // Fast path 3: in-place virtual table refresh (keeps scroll container, scrollTop/Left, active editor & focus)
    if(ctrl&&!ctrl.destroyed&&v.layout==='table'&&prevCtx.v.id===v.id&&prevCtx.v.layout==='table'&&root.contains(ctrl.vscroll)){
      const nextCtx=buildContext(current,b,v,db,root,prevCtx.expanded)
      contexts.set(blockId,nextCtx)
      // Refresh toolbar if title/rules changed, without destroying .db-canvas / .db-vscroll
      const oldBar=$(':scope > .db-toolbar',root)
      const oldTitle=$(':scope > .db-title-row',root)
      const active=document.activeElement
      const search=oldBar&&$('.db-search input',oldBar)
      const editingTitle=active?.matches('.db-title')&&(oldTitle?.contains(active)||oldBar?.contains(active))
      // Preserve only the field in use. Buttons must not pin an obsolete
      // toolbar, and an open/close request must change its structure.
      const sameFields=!!search===(S.query[b.id]!=null)
      const sameView=['p','b','v','db','filterUser','access','configLocked'].every(key=>prevCtx[key]===nextCtx[key])
      const keepInput=sameView&&sameFields&&(editingTitle||search&&search===active)
      if(keepInput&&oldBar){
        renderRules(nextCtx,oldBar)
      }else if(!sameFields||!editingCell||editingCell.block!==blockId){
        const hadSingle=root.classList.contains('single-toolbar')
        oldTitle?.remove()
        const heading=databaseHeading(nextCtx)
        if(oldBar)oldBar.replaceWith(...heading)
        else if(hadSingle)root.prepend(...heading)
      }
      redrawRows(nextCtx)
      continue
    }

    // Fallback: view layout switched or non-table layout -> full mount with motion transition
    const x=$('.db-canvas',root).scrollLeft,tabs=$('.db-tabs',root)?.scrollLeft||0
    const previous=viewBefore(root)
    ctrl?.destroy()
    controllers.delete(blockId)
    destroyLayout(blockId)
    const next=renderDatabase(current,b,prevCtx.expanded)
    root.replaceWith(next)
    rebindMenu(root,next)
    if($('.db-canvas',next))$('.db-canvas',next).scrollLeft=x
    if($('.db-tabs',next))$('.db-tabs',next).scrollLeft=tabs
    viewAfter(previous,next)
  }
  for(const group of $$('.row-props[data-props="'+id+'"]')){
    const p=S.doc.pages[group.dataset.record]
    if(p)group.replaceWith(rowProperties(p,S.doc.dbs[id]))
  }
  if(old&&S.cell&&!editingCell)findCell(S.cell.block,S.cell.p,S.cell.c)?.focus({preventScroll:true})
}
export function setupDB(){
  setupViews()
  document.addEventListener('pointermove',e=>{
    if(fillDrag&&(e.buttons&1)){
      const ctrl=controllers.get(fillDrag.block)
      const ctx=contexts.get(fillDrag.block)
      if(!ctx)return
      autoScroller.update(ctrl?.vscroll||null,e.clientX,e.clientY)
      const target=document.elementFromPoint(e.clientX,e.clientY)?.closest?.('.db-cell') as any
      if(!target||target.closest('.database')?.dataset.block!==fillDrag.block)return
      const r=getDrawnIndex(ctx,target.closest('.db-row')?.dataset.row)
      const c=Number(target.dataset.colIdx)
      if(r<0||c<0)return
      const s=fillDrag.source
      const dy=r<s.top?s.top-r:r>s.bottom?r-s.bottom:0
      const dx=c<s.left?s.left-c:c>s.right?c-s.right:0
      if(dy>=dx&&dy>0){
        fillDrag.axis='vertical'
        fillDrag.target={top:Math.min(s.top,r),bottom:Math.max(s.bottom,r),left:s.left,right:s.right}
      }else if(dx>0){
        fillDrag.axis='horizontal'
        fillDrag.target={top:s.top,bottom:s.bottom,left:Math.min(s.left,c),right:Math.max(s.right,c)}
      }else{
        fillDrag.axis=null
        fillDrag.target={...s}
      }
      const t=fillDrag.target
      for(const rowEl of $$('.db-row',ctx.root)){
        const ry=getDrawnIndex(ctx,rowEl.dataset.row)
        for(const cellEl of $$('.db-cell',rowEl)){
          const cx=Number(cellEl.dataset.colIdx)
          const inPreview=ry>=t.top&&ry<=t.bottom&&cx>=t.left&&cx<=t.right&&!(ry>=s.top&&ry<=s.bottom&&cx>=s.left&&cx<=s.right)
          cellEl.classList.toggle('in-fill-preview',inPreview)
        }
      }
      return
    }
    if(!rangeDrag||!(e.buttons&1)||hasPop())return
    if(!rangeDrag.moved&&Math.hypot(e.clientX-rangeDrag.x,e.clientY-rangeDrag.y)<5)return
    const ctrl=controllers.get(rangeDrag.block)
    autoScroller.update(ctrl?.vscroll||null,e.clientX,e.clientY)
    const target=document.elementFromPoint(e.clientX,e.clientY)?.closest?.('.db-cell') as any
    if(!target||target.closest('.database')?.dataset.block!==rangeDrag.block)return
    if(!rangeDrag.moved){
      if(target===rangeDrag.el)return
      rangeDrag.moved=true
      activateCell(rangeDrag.el,true)
    }
    if(!target.classList.contains('focused'))activateCell(target,true,true)
  })
  function endDrag(e){
    autoScroller.stop()
    if(fillDrag){
      const drag=fillDrag;fillDrag=null
      $$('.db-cell.in-fill-preview').forEach(x=>x.classList.remove('in-fill-preview'))
      if(e.type!=='pointercancel'){
        applyFillDrag(drag,!!e.altKey)
        ignoreNextClick=true;setTimeout(()=>ignoreNextClick=false,0)
      }
    }
    if(rangeDrag?.moved){ignoreNextClick=true;setTimeout(()=>ignoreNextClick=false,0)}
    rangeDrag=null
  }
  document.addEventListener('dragover',e=>{
    if(S.drag?.type!=='dbrow')return
    const vscroll=(e.target as any)?.closest?.('.db-vscroll')
    if(vscroll)autoScroller.update(vscroll,e.clientX,e.clientY)
  })
  document.addEventListener('dragend',()=>autoScroller.stop(),true)
  document.addEventListener('drop',()=>autoScroller.stop(),true)
  window.addEventListener('pointerup',endDrag)
  window.addEventListener('pointercancel',endDrag)
  Object.assign(S,{database:renderDatabase,redrawRows,stepCell,pasteGrid,rowProperties,parentPicker,
    setEditingCell:info=>{editingCell=info},
    context:id=>contexts.get(id),
    tableController:id=>controllers.get(id),
    clearContexts:keep=>{
      const ctx=keep&&contexts.get(keep)
      for(const [id,ctrl] of controllers){
        if(id!==keep){ctrl.destroy();controllers.delete(id)}
      }
      for(const id of [...selections.keys()]){
        if(id!==keep)selections.delete(id)
      }
      if(S.cell&&S.cell.block!==keep)S.cell=null
      if(!keep)destroyLayout()
      else{
        for(const id of contexts.keys())if(id!==keep)destroyLayout(id)
      }
      contexts.clear()
      if(ctx)contexts.set(keep,ctx)
    },
    addRow:(p,b)=>{const ctx=contexts.get(b.id);if(ctx)addRow(ctx)}})
  document.addEventListener('pointerdown',e=>{
    if(!activeTablePane(e.target)||(e.target as Element).closest?.('.db-cell,#pop,.bulk-bar,.row-tools,.fill-handle'))return
    S.cell=null
    for(const [id,sel] of selections){
      if(sel.ranges.length){sel.clear();syncSelectionDOM(contexts.get(id))}
    }
    $$('.db-cell.focused,.in-range').forEach(x=>x.classList.remove('focused','in-range'))
    for(const [id,selection] of S.rows){
      if(!selection.size||!activeTablePane(contexts.get(id)?.root)||
        (e.target as Element).closest?.('.database')?.getAttribute('data-block')===id)continue
      selection.clear();if(contexts.has(id))updateSelected(contexts.get(id))
    }
  },true)
  function clipboard(e,cut){
    const el=document.activeElement
    if(!e.clipboardData||e.defaultPrevented||!S.cell||!el?.classList.contains('db-cell')||coveredCell(el))return
    if(el.closest('.database')?.getAttribute('data-block')!==S.cell.block||
      el.closest('.db-row')?.getAttribute('data-row')!==S.cell.p||el.getAttribute('data-col')!==S.cell.c)return
    const ctx=contexts.get(S.cell.block)
    if(!ctx)return
    const [x1,x2,y1,y2]=bounds(ctx)
    if(x1<0||y1<0||x2>=ctx.cols.length||y2>=ctx.drawn.length)return
    const values=ctx.drawn.slice(y1,y2+1).map(p=>ctx.cols.slice(x1,x2+1).map(c=>display(S.doc,p,c)))
    stop(e);e.clipboardData.setData('text/plain',delimited(values,'\t'))
    const multiple=selectionFor(ctx.b.id).ranges.length>1
    if(cut)clearCells(ctx,[x1,x2,y1,y2])
    if(multiple)toast(L('仅复制最后一个选区，其他区域已保留','Only the last range was copied. Other cells were left intact.'))
  }
  document.addEventListener('copy',e=>clipboard(e,false))
  document.addEventListener('cut',e=>clipboard(e,true))
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'&&e.key!=='Delete'&&e.key!=='Backspace')return
    const target=e.target as Element
    if(e.defaultPrevented||e.isComposing||e.keyCode===229||coveredCell(target)||
      target.closest?.('textarea,.picker,[contenteditable=true],[contenteditable=plaintext-only],#dialog')||
      (target.matches?.('input')&&!target.matches('.row-selector input')))return
    // There may be a valid selection in every inline database. A key sent to
    // the body or an unrelated toolbar never authorizes acting on any of them.
    const table=target.closest?.<HTMLElement>('.database')
    if(!table?.isConnected)return
    const ctx=contexts.get(table.dataset.block)
    if(!ctx||ctx.root!==table||!S.rows.get(ctx.b.id)?.size)return
    if(e.key==='Escape'){stop(e);selected(ctx).clear();updateSelected(ctx)}
    if(e.key==='Delete'||e.key==='Backspace'){stop(e);removeRows(ctx,selectedRows(ctx))}
  })
}
