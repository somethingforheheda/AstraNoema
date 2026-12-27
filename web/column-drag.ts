// Preview only mounted cells. Drop is a single edit of the current view's column order.
import {animateUI,moving} from './motion.js'

import {moveTo} from './model.js'

/** Move one column in the view, keeping hidden columns and appending any
 * fields created since this view last saved its order. Invalid drops do not write. */
export function columnOrderForMove(columns:readonly {id:string}[],previous:readonly string[]|undefined,
  id:string,target:string,after:boolean):string[]|null {
  const valid=new Set(columns.map(c=>c.id))
  if(id===target||!valid.has(id)||!valid.has(target))return null
  const order=Array.from(new Set([...(previous||[]).filter(key=>valid.has(key)),...valid]))
  const before=order.indexOf(id)
  moveTo(order,id,target,after)
  return order[before]===id?null:order
}

type Grid = {
  head: HTMLElement, grid: HTMLElement, vscroll: HTMLElement,
  metrics: {lefts:number[],widths:number[],gutterWidth:number,frozenWidth:number,frozenCount:number}
}
type Operations = {
  valid:()=>boolean,
  release:()=>void,
  commit:(index:number)=>void,
  mounted:()=>HTMLElement|undefined
}

const trackLeft=(m:Grid['metrics'],i:number,scroll:number)=>m.lefts[i]-(i<m.frozenCount?0:scroll)

// Work from the original, unanimated tracks. Scrolled columns can be
// completely behind a sticky header while sharing the same screen X.
export function columnPreview(m:Grid['metrics'],from:number,scroll:number,wanted:number,pointer:number,
  previous=from,pinned=from<m.frozenCount){
  const width=m.widths[from],last=m.lefts.length-1
  const limit=trackLeft(m,last,scroll)+m.widths[last]-width
  const x=Math.max(m.gutterWidth,Math.min(wanted,limit))
  const offset=x-trackLeft(m,from,scroll)
  const split=m.frozenCount>0&&scroll>0
  if(split)pinned=pointer<m.frozenWidth+(pinned?3:-3)
  const lo=split&&!pinned?m.frozenCount:0
  const hi=split&&pinned?m.frozenCount:last+1
  let target=Math.min(hi,Math.max(lo-1,from))
  const dir=from>=hi?-1:from<lo?1:offset>0?1:-1
  while(target+dir>=lo&&target+dir<hi){
    const i=target+dir
    const boundary=trackLeft(m,i,scroll)+m.widths[i]/2
    const crossed=(i-previous)*dir<=0
    if(((dir>0?x+width:x)-boundary)*dir<(crossed?-3:3))break
    target=i
  }
  return {target,offset,pinned}
}

function positions(grid:HTMLElement) {
  const left=new Map<string,number>()
  for(const el of grid.querySelectorAll<HTMLElement>('.head-cell[data-col]'))
    left.set(el.dataset.col!,el.getBoundingClientRect().left)
  return left
}

function settle(grid:HTMLElement|undefined,previous:Map<string,number>){
  if(!grid?.isConnected||!previous)return
  const next=positions(grid)
  for(const el of grid.querySelectorAll<HTMLElement>('.db-vcell[data-col]')){
    const id=el.dataset.col!
    const from=previous.get(id),to=next.get(id)
    // A horizontal scroll can mount a different set of tracks before drop.
    if(from===undefined||to===undefined)continue
    const dx=from-to
    if(Math.abs(dx)>.5)animateUI(el,[{translate:dx+'px'},{translate:'0px'}],165)
  }
}

export function beginColumnDrag(event:PointerEvent,button:HTMLButtonElement,grid:Grid,from:number,ops:Operations){
  if(event.pointerType==='touch'||event.button!==0||event.isPrimary===false||event.ctrlKey||event.metaKey||from<0)return
  const {vscroll,metrics:m}=grid
  const ctrl=new AbortController(),capture={capture:true,signal:ctrl.signal}
  const pointer=event.pointerId
  const width=m.widths[from]
  const start=trackLeft(m,from,vscroll.scrollLeft),enabled=button.draggable
  const anchor=event.clientX-vscroll.getBoundingClientRect().left
  let active=false,to=from,latest=event,frame=0,last=0,inFrozen=from<m.frozenCount
  button.draggable=false
  const current=()=>vscroll.isConnected&&grid.metrics===m&&ops.valid()
  // Pin the dragged property even if a horizontal scroll replaces header nodes.
  function mount(){
    if(!active)return
    for(const el of grid.grid.querySelectorAll<HTMLElement>('.db-vcell[data-col-idx]')){
      const i=Number(el.dataset.colIdx)
      el.classList.toggle('prop-lift',i===from)
      el.classList.toggle('prop-left',from<i&&i<=to)
      el.classList.toggle('prop-right',from>i&&i>=to)
    }
  }
  function preview(){
    const dx=latest.clientX-event.clientX
    const next=columnPreview(m,from,vscroll.scrollLeft,start+dx,anchor+dx,to,inFrozen)
    grid.grid.style.setProperty('--prop-offset',next.offset+'px')
    inFrozen=next.pinned
    const target=next.target
    if(target!==to){to=target;mount()}
  }
  function paint(time:number){
    frame=0
    if(!current())return finish(false)
    const r=vscroll.getBoundingClientRect()
    const low=r.left+m.frozenWidth
    const x=latest.clientX
    const velocity=x>r.right-30?Math.min(1,(x-r.right+30)/30):
      (x<low+30&&(!m.frozenCount||x>=low-4))?-Math.min(1,(low+30-x)/30):0
    const prior=vscroll.scrollLeft
    if(velocity)vscroll.scrollLeft+=velocity*Math.min(32,last?time-last:16)*.65
    last=time
    preview()
    if(prior!==vscroll.scrollLeft)frame=requestAnimationFrame(paint)
  }
  function finish(released:boolean){
    if(ctrl.signal.aborted)return
    ctrl.abort()
    cancelAnimationFrame(frame)
    button.draggable=enabled
    if(vscroll.hasPointerCapture?.(pointer))vscroll.releasePointerCapture(pointer)
    ops.release()
    if(!active)return
    const suppress=new AbortController()
    const until={capture:true,signal:suppress.signal}
    window.addEventListener('pointerdown',()=>suppress.abort(),until)
    window.addEventListener('click',click=>{
      suppress.abort()
      if(!click.detail||('pointerId' in click&&Number(click.pointerId)>0&&click.pointerId!==pointer))return
      click.preventDefault()
      click.stopImmediatePropagation()
    },until)
    setTimeout(()=>suppress.abort(),400)
    const r=vscroll.getBoundingClientRect()
    const {clientX:x,clientY:y}=latest
    const el=document.elementFromPoint?.(x,y)
    const within=x>=r.left-20&&x<=r.right+20&&y>=r.top-20&&y<=r.bottom+10&&
      (!el||el.closest('.peek-panel')===vscroll.closest('.peek-panel')&&
      (!el.closest('.database')||el.closest('.database')===vscroll.closest('.database'))&&
      (!el.closest('.db-vscroll')||el.closest('.db-vscroll')===vscroll))
    const apply=released&&within&&current()
    if(apply)preview()
    const before=grid.grid.isConnected&&moving()?positions(grid.grid):null
    active=false
    grid.grid.classList.remove('prop-moving','prop-sliding')
    grid.grid.style.removeProperty('--prop-offset')
    grid.grid.style.removeProperty('--prop-width')
    for(const el of grid.grid.querySelectorAll('.prop-lift,.prop-right,.prop-left'))
      el.classList.remove('prop-lift','prop-right','prop-left')
    if(apply&&from!==to)ops.commit(to)
    if(before)settle(ops.mounted(),before)
  }
  const cancel=()=>finish(false)
  window.addEventListener('pointermove',e=>{
    if(e.pointerId!==pointer)return
    if(!current()||!(e.buttons&1))return cancel()
    latest=e
    if(!active){
      if(Math.abs(e.clientX-event.clientX)<4)return
      active=true
      if(e.isTrusted)vscroll.setPointerCapture?.(pointer)
      grid.grid.classList.add('prop-moving')
      if(moving())grid.grid.classList.add('prop-sliding')
      grid.grid.style.setProperty('--prop-width',width+'px')
      mount()
    }
    e.preventDefault()
    e.stopPropagation()
    if(!frame)frame=requestAnimationFrame(paint)
  },capture)
  window.addEventListener('pointerup',e=>{
    if(e.pointerId!==pointer)return
    latest=e
    if(active){e.preventDefault();e.stopPropagation()}
    finish(true)
  },capture)
  window.addEventListener('pointercancel',e=>{if(e.pointerId===pointer)cancel()},capture)
  vscroll.addEventListener('lostpointercapture',e=>{if(e.pointerId===pointer)cancel()},capture)
  vscroll.addEventListener('scroll',()=>{if(active&&current())preview()},{passive:true,signal:ctrl.signal})
  window.addEventListener('keydown',e=>{
    if(active&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation()}
    cancel()
  },capture)
  window.addEventListener('pointerdown',cancel,capture)
  window.addEventListener('blur',cancel,{signal:ctrl.signal})
  window.addEventListener('resize',cancel,capture)
  window.addEventListener('bl:end',cancel,capture)
  window.addEventListener('compositionstart',cancel,capture)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()},capture)
  return {from,mount,cancel}
}
