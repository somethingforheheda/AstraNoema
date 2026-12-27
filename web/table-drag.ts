// Column and row moves share one pointer session. Measure the grid once,
// before any translated cells can change which destination is under the mouse.
import {axisPlan} from './cells.js'
import {animateUI,moving} from './motion.js'

type TableBlock = {cells:string[][];widths?:number[]}
type Axis = 'row'|'col'
type Band = {start:number,end:number,lo:number,hi:number}
type Grip = HTMLButtonElement
type Actions = {
  current:()=>boolean
  prepare?:()=>void
  move:(axis:Axis,a:number,b:number,to:number)=>void
}
const coord=(axis:Axis,e:PointerEvent)=>axis==='col'?e.clientX:e.clientY
const indexOf=(button:Grip)=>Number(button.dataset.track)
const dirOf=(button:Grip):Axis=>button.classList.contains('col')?'col':'row'

let activeHot:{root:HTMLElement,clear:()=>void}|null=null
let outsideBound=false
function bindOutsideClear(){
  if(outsideBound||typeof window==='undefined')return
  outsideBound=true
  window.addEventListener('pointerdown',e=>{
    if(!activeHot)return
    const target=e.target as Node|null
    if(!activeHot.root.isConnected||target&&!activeHot.root.contains(target))activeHot.clear()
  },true)
  window.addEventListener('bl:end',()=>activeHot?.clear(),true)
}

export function measure(table:HTMLTableElement,block:TableBlock,axis:Axis):Band[]{
  const col=axis==='col'
  const bounds=table.getBoundingClientRect()
  const tracks=Array.from(table.querySelectorAll(col?'colgroup col':'tbody > tr'))
  const edges=[0]
  for(const [i,track] of tracks.entries()){
    const r=track.getBoundingClientRect()
    const end=col?r.right-bounds.left:r.bottom-bounds.top
    if(!col&&bounds.height>0&&!track.children.length&&r.height===0){
      edges.push(edges[i])
      continue
    }
    // Some engines expose no box for <col>. In that case use the model
    // widths without depending on any translated drop target.
    const fallback=col?(block.widths?.[i]||160):36
    edges.push(end>edges[i]&&(col?r.width:r.height)>0?end:edges[i]+fallback)
  }
  return axisPlan(block,axis).map(({start,end})=>({start,end,lo:edges[start],hi:edges[end+1]}))
}

function frame(table:HTMLTableElement,axis:Axis,band:Band,kind:string){
  const el=document.createElement('div')
  el.className='simple-band '+axis+' '+kind
  el.setAttribute('aria-hidden','true')
  const col=axis==='col'
  el.style[col?'left':'top']=band.lo+'px'
  el.style[col?'width':'height']=(band.hi-band.lo)+'px'
  table.parentElement!.append(el)
  return el
}

// Menus and pointer drags use the same axis outline, independent of the
// cell selection used for clipboard operations.
export function showTableAxis(table:HTMLTableElement,block:TableBlock,button:Grip){
  const axis=dirOf(button),i=indexOf(button)
  const band=measure(table,block,axis).find(r=>r.start<=i&&i<=r.end)
  if(!band)return
  activeHot?.clear()
  const overlay=frame(table,axis,band,'menu-band')
  const root=table.closest('.simple-table')
  root?.classList.add('axis-open')
  return ()=>{
    overlay.remove()
    if(!root?.querySelector('.menu-band'))root?.classList.remove('axis-open')
  }
}

export function tableHandles(root:HTMLElement,table:HTMLTableElement,block:TableBlock,actions:Actions){
  bindOutsideClear()
  const cols=new Map<number,Grip>(),rows=new Map<number,Grip>()
  for(const g of table.querySelectorAll<Grip>('.simple-grip')){
    const handles=dirOf(g)==='col'?cols:rows
    handles.set(indexOf(g),g)
  }
  let hot:Grip|null=null,pending=false
  const clearHot=()=>highlight()
  function highlight(next?:Grip){
    if(next&&activeHot&&activeHot.root!==root)activeHot.clear()
    if(next===hot)return
    hot?.classList.remove('handle-hot')
    hot=next||null
    hot?.classList.add('handle-hot')
    if(hot)activeHot={root,clear:clearHot}
    else if(activeHot?.root===root)activeHot=null
  }
  function hover(e:PointerEvent){
    if(pending||e.pointerType==='touch'||e.buttons)return
    if(root.classList.contains('axis-open')||!actions.current())return highlight()
    const target=e.target as Element
    const direct=target.closest<Grip>('.simple-grip')
    if(direct)return highlight(direct)
    if(target.closest('.simple-resize,button'))return highlight()
    const td=target.closest<HTMLTableCellElement>('td[data-at]')
    // Interior cells have no axis target. Avoid measuring their layout.
    if(td&&td.parentElement!==table.rows[0]&&td.dataset.col!=='0')return highlight()
    if(td){
      const box=td.getBoundingClientRect()
      if(e.clientX>box.right-29&&e.clientY>box.top+7)return highlight()
    }
    const rect=table.getBoundingClientRect()
    const dx=e.clientX-rect.left,dy=e.clientY-rect.top
    // Only the nearest edge owns the top-left corner. Include the gutter
    // so the grip stays reachable when the pointer leaves the cell.
    const [y,x]=td?.dataset.at!.split(':').map(Number)??[-1,-1]
    const horizontal=dy>=-16&&(dy<=15||y===0&&dy<=26)&&dx>=0&&dx<=rect.width
    const vertical=dx>=-16&&dx<=19&&dy>=0&&dy<=rect.height
    if(horizontal&&(!vertical||Math.abs(dy)<=Math.abs(dx))){
      if(x>=0)return highlight(cols.get(x))
      for(const [,g] of cols){
        const r=g.parentElement?.getBoundingClientRect()
        if(r&&r.width>0&&e.clientX>=r.left&&e.clientX<=r.right)return highlight(g)
      }
      const tracks=table.querySelectorAll('colgroup col')
      for(const [i,g] of cols){
        const r=tracks[i]?.getBoundingClientRect()
        if(r&&r.width>0&&e.clientX>=r.left&&e.clientX<=r.right)return highlight(g)
      }
      for(const band of measure(table,block,'col')){
        if(dx>=band.lo&&dx<=band.hi){
          const g=cols.get(band.start)
          if(g)return highlight(g)
        }
      }
    }else if(vertical){
      if(y>=0)return highlight(rows.get(y))
      for(const [,g] of rows){
        const r=g.parentElement?.getBoundingClientRect()
        if(r&&r.height>0&&e.clientY>=r.top&&e.clientY<=r.bottom)return highlight(g)
      }
      for(const [i,g] of rows){
        const r=table.rows[i]?.getBoundingClientRect()
        if(r&&r.height>0&&e.clientY>=r.top&&e.clientY<=r.bottom)return highlight(g)
      }
    }
    highlight()
  }
  root.addEventListener('pointermove',hover)
  root.addEventListener('pointerover',hover)
  root.addEventListener('pointerleave',e=>{if(!pending&&e.pointerType!=='touch')highlight()})
  root.addEventListener('focusout',e=>{
    if(!pending&&!root.contains(e.relatedTarget as Node))highlight()
  })
  // Changing hit targets between touchstart and click can open the menu
  // on a tap meant only to focus the cell. Expose the grip after that click.
  let touchTarget:Grip|null|undefined=null
  root.addEventListener('click',()=>{
    if(touchTarget?.isConnected)highlight(touchTarget)
    touchTarget=null
  },true)
  root.addEventListener('pointercancel',()=>{touchTarget=null})
  root.addEventListener('pointerdown',e=>{
    touchTarget=null
    const button=(e.target as Element).closest<Grip>('.simple-grip')
    if(pending||e.button!==0||e.isPrimary===false)return
    if(!button){
      if(e.pointerType==='touch'){
        if(!actions.current())return highlight()
        const td=(e.target as Element).closest<HTMLTableCellElement>('td[data-at]')
        if(!td)return highlight()
        const [y,x]=td.dataset.at!.split(':').map(Number)
        const box=td.getBoundingClientRect()
        // Both axes meet in the first cell. Choose the nearest heading edge.
        if(e.clientX>=box.right-28)return highlight()
        const left=e.clientX-box.left,top=e.clientY-box.top
        if(y===0&&(x!==0||left>top))touchTarget=cols.get(x)
        else if(x===0)touchTarget=rows.get(y)
        highlight()
      }
      return
    }
    if(!actions.current())return
    e.stopPropagation()
    e.preventDefault()
    const axis=dirOf(button),col=axis==='col',index=indexOf(button)
    const start=coord(axis,e),pointer=e.pointerId
    const ctrl=new AbortController(),opt={capture:true,signal:ctrl.signal}
    const view=col?root:root.closest<HTMLElement>('.scroller')||root
    const scroll=()=>col?view.scrollLeft:view.scrollTop
    const origin=scroll()
    let session:ReturnType<typeof lift>,point=e,raf=0,lastTime=0
    let detachObserver:MutationObserver|undefined
    let resumeCell:HTMLElement|undefined,caret:Range|undefined
    const original=block.cells
    const current=()=>root.isConnected&&original===block.cells&&actions.current()
    const delta=()=>coord(axis,point)-start+scroll()-origin
    pending=true
    highlight(button)
    if(e.isTrusted)button.setPointerCapture?.(pointer)
    if(typeof MutationObserver==='function'&&root.isConnected){
      detachObserver=new MutationObserver(()=>{if(!root.isConnected)finish(false)})
      for(let node=root.parentNode;node;node=node.parentNode)detachObserver.observe(node,{childList:true})
    }

    function paint(now:number){
      raf=0
      if(!session)return
      if(!current())return finish(false)
      const r=view.getBoundingClientRect()
      const pos=coord(axis,point),low=col?r.left:r.top,high=col?r.right:r.bottom
      const speed=high>low+72?Math.min(1,Math.max(0,(pos-high+36)/36))-Math.min(1,Math.max(0,(low+36-pos)/36)):0
      const before=scroll()
      if(speed){
        const distance=speed*Math.min(32,lastTime?now-lastTime:16)*.64
        if(col)view.scrollLeft+=distance
        else view.scrollTop+=distance
      }
      lastTime=now
      session.preview(delta())
      if(before!==scroll())raf=requestAnimationFrame(paint)
    }
    function move(ev:PointerEvent){
      if(ev.pointerId!==pointer)return
      if(!current()||ev.pointerType==='mouse'&&!(ev.buttons&1))return finish(false)
      point=ev
      if(!session){
        if(Math.abs(delta())<(e.pointerType==='touch'?7:4))return
        actions.prepare?.()
        if(!current())return finish(false)
        const sel=typeof getSelection==='function'?getSelection():null
        const active=document.activeElement as HTMLElement|null
        if(active?.classList.contains('simple-edit')&&root.contains(active)){
          resumeCell=active
          if(sel?.rangeCount&&sel.isCollapsed&&active.contains(sel.anchorNode))caret=sel.getRangeAt(0).cloneRange()
        }
        if(sel?.rangeCount&&root.contains(sel.anchorNode))sel.removeAllRanges()
        const formatBar=document.getElementById?.('format')
        if(formatBar?.firstChild)formatBar.replaceChildren()
        if(active&&active!==button&&root.contains(active))active.blur()
        session=lift(root,table,block,axis,index,button!)
        if(!session)return finish(false)
      }
      ev.preventDefault()
      ev.stopPropagation()
      if(!raf)raf=requestAnimationFrame(paint)
    }
    function finish(apply:boolean){
      if(!pending||ctrl.signal.aborted)return
      pending=false
      ctrl.abort()
      detachObserver?.disconnect()
      detachObserver=undefined
      cancelAnimationFrame(raf)
      if(button!.hasPointerCapture?.(pointer))button!.releasePointerCapture(pointer)
      if(!session&&apply)return
      if(root.isConnected){
        // Consume only the synthetic click following this drag, never a new
        // press, keyboard activation, or the click on a different control.
        const clickGuard=new AbortController()
        const guard={capture:true,signal:clickGuard.signal}
        window.addEventListener('pointerdown',()=>clickGuard.abort(),guard)
        // Escape may be pressed long before release. Keep this guard for
        // that gesture only, until its click or another press.
        window.addEventListener('click',click=>{
          clickGuard.abort()
          if(!click.detail||('pointerId' in click&&click.pointerId!==pointer&&Number(click.pointerId)>0))return
          click.preventDefault()
          click.stopImmediatePropagation()
        },guard)
      }
      if(!session){highlight();return}
      try{
        if(apply&&current()){
          // Pointer capture keeps the event target on the grip even over another table.
          const hit=document.elementFromPoint?.(point.clientX,point.clientY)||point.target as Element
          const other=hit?.closest?.('.simple-table')
          if(other&&other!==root)return
          const rootPeek=root.closest('.peek-panel')
          const hitPeek=hit?.closest?.('.peek-panel')
          if(rootPeek?hitPeek!==rootPeek:!!hit?.closest?.('#peek'))return
          const box=root.getBoundingClientRect()
          if(point.clientX>=box.left-48&&point.clientX<=box.right+48&&point.clientY>=box.top-48&&point.clientY<=box.bottom+48){
            session.preview(delta())
            session.commit(actions.move)
          }
        }
      }finally{
        session.clear()
        highlight()
      }
    }
    view.addEventListener('scroll',()=>{
      if(!session)return
      if(!current())return finish(false)
      session.preview(delta())
    },{passive:true,signal:ctrl.signal})
    window.addEventListener('pointermove',move,opt)
    window.addEventListener('pointerup',ev=>{
      if(ev.pointerId!==pointer)return
      if(!current())return finish(false)
      point=ev
      if(session){ev.stopPropagation();ev.preventDefault()}
      finish(true)
    },opt)
    for(const event of ['pointercancel','lostpointercapture'] as const){
      window.addEventListener(event,(ev:PointerEvent)=>{if(ev.pointerId===pointer)finish(false)},opt)
    }
    window.addEventListener('compositionstart',()=>finish(false),opt)
    window.addEventListener('keydown',ev=>{
      if(!current())return finish(false)
      if(ev.key==='Escape'){
        ev.preventDefault();ev.stopImmediatePropagation()
        finish(false)
        if(resumeCell?.isConnected&&current()&&document.activeElement===document.body){
          resumeCell.focus({preventScroll:true})
          if(caret&&resumeCell.contains(caret.startContainer)){
            const sel=getSelection()
            sel?.removeAllRanges()
            sel?.addRange(caret)
          }
        }
      }
      else if(ev.key==='Tab'||ev.ctrlKey||ev.metaKey)finish(false)
    },opt)
    window.addEventListener('pointerdown',()=>finish(false),opt)
    window.addEventListener('blur',()=>finish(false),{signal:ctrl.signal})
    window.addEventListener('resize',()=>finish(false),opt)
    window.addEventListener('bl:end',()=>finish(false),opt)
    document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(false)},opt)
  })
}

// Compare with the original midpoints, not with the animated hit boxes. The
// band follows the pointer and only the bands between source and slot slide.
function lift(root:HTMLElement,table:HTMLTableElement,block:TableBlock,axis:Axis,i:number,button:Grip){
  const col=axis==='col',plan=measure(table,block,axis)
  const initial=plan.findIndex(b=>b.start<=i&&i<=b.end)
  if(initial<0)return
  const source=plan[initial],size=source.hi-source.lo
  if(!size)return
  const cells=plan.map(()=>[] as HTMLElement[])
  const lookup=Array<number>()
  for(const [j,band] of plan.entries()){
    for(let k=band.start;k<=band.end;k++)lookup[k]=j
  }
  for(const td of table.querySelectorAll<HTMLElement>('td[data-at]')){
    const at=col?Number(td.dataset.col):(td.parentElement as HTMLTableRowElement).rowIndex
    cells[lookup[at]].push(td)
  }
  const outline=frame(table,axis,source,'lift-band')
  const slot=frame(table,axis,source,'slot-band')
  const inner=table.parentElement!
  let target=initial
  const step=(x:number)=>col?'translate3d('+x+'px,0,0)':'translate3d(0,'+x+'px,0)'
  const before=plan[0].lo-source.lo,after=plan[plan.length-1].hi-source.hi
  const motion=moving()
  root.classList.add('axis-dragging')
  if(motion)root.classList.add('axis-sliding')
  root.dataset.axis=axis
  button.classList.add('handle-lift')
  for(const td of cells[initial])td.classList.add('axis-lift')
  let offset=0
  function preview(dx:number){
    dx=Math.max(before,Math.min(after,dx))
    if(offset===dx)return
    offset=dx
    inner.style.setProperty('--axis-lift',step(dx))
    let next=initial
    const edge=dx>0?source.hi+dx:source.lo+dx
    const direction=dx>0?1:-1
    while(plan[next+direction]){
      const j=next+direction,r=plan[j]
      const crossed=direction*(j-target)<=0
      if((edge-(r.lo+r.hi)/2)*direction<(crossed?-3:3))break
      next=j
    }
    if(next===target)return
    for(let j=Math.min(next,target);j<=Math.max(next,target);j++){
      if(j===initial)continue
      const shift=(j>initial&&j<=next)?-size:(j<initial&&j>=next)?size:0
      for(const td of cells[j]){
        td.classList.add('axis-slide')
        td.style.setProperty('--axis-offset',step(shift))
      }
    }
    target=next
    slot.style.transform=step(next<initial?plan[next].lo-source.lo:plan[next].hi-source.hi)
  }
  function clear(){
    // A successful move already animates through tableEdit on the new DOM.
    // On cancellation, return visible cells from their actual mid-slide positions.
    if(root.isConnected&&motion&&table.querySelectorAll('td').length<=500){
      const returning=Array.from(table.querySelectorAll<HTMLElement>('.axis-lift,.axis-slide'),td=>({
        td,transform:getComputedStyle(td).transform
      }))
      for(const {td,transform} of returning){
        if(transform&&transform!=='none')animateUI(td,[{transform,zIndex:td.classList.contains('axis-lift')?3:1},{transform:'translate3d(0,0,0)',zIndex:1}],165)
      }
    }
    outline.remove()
    slot.remove()
    button.classList.remove('handle-lift')
    root.classList.remove('axis-dragging','axis-sliding')
    delete root.dataset.axis
    inner.style.removeProperty('--axis-lift')
    for(const group of cells)for(const td of group){
      td.classList.remove('axis-slide','axis-lift')
      td.style.removeProperty('--axis-offset')
    }
  }
  return {preview,clear,commit(move:Actions['move']){
    if(target===initial)return
    const sizeInCells=source.end-source.start+1
    const at=target<initial?plan[target].start:plan[target].end-sizeInCells+1
    move(axis,source.start,source.end,at)
  }}
}
