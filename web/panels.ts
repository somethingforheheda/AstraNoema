// Menus use the visible viewport, including zoom and the on-screen keyboard.
export function panelViewport(){
  const v=window.visualViewport
  return {left:v?.offsetLeft||0,top:v?.offsetTop||0,width:v?.width||innerWidth,height:v?.height||innerHeight}
}
type PanelOptions={
  align?: 'left'|'right'|'center'
  gap?:number; sideOffset?:number; minVertical?:number; x?:number; y?:number
  vertical?:boolean; side?:boolean; beside?:boolean; over?:boolean; above?:boolean; reserve?:boolean
}
const fit=(x:number,min:number,max:number)=>Math.max(min,Math.min(x,max))
export function panelPosition(r:Pick<DOMRectReadOnly,'left'|'right'|'top'|'bottom'|'width'>,
  view:ReturnType<typeof panelViewport>,width:number,height:number,opts:PanelOptions = {}){
  const pad=8,gap=opts.gap??5
  const minX=view.left+pad,minY=view.top+pad
  const right=view.left+view.width-pad,bottom=view.top+view.height-pad
  const maxWidth=Math.max(0,right-minX)
  width=Math.min(width,maxWidth)
  let maxHeight=Math.max(0,bottom-minY)
  const roomBelow=bottom-r.bottom-gap,roomAbove=r.top-gap-minY
  const leftFits=r.left-gap-width>=minX,rightFits=r.right+gap+width<=right
  const available=Math.max(roomBelow,roomAbove)
  const oversize=height>available
  // Keep normal typing menus vertical. In a short keyboard viewport even
  // one row can be hidden by the fixed controls, so use the side if it fits.
  const cramped=!!opts.vertical&&!!opts.minVertical&&available<opts.minVertical
  const side=!!opts.side||!!opts.beside&&rightFits||
    (!opts.over&&(cramped||!opts.vertical&&oversize)&&(leftFits||rightFits))
  let left=opts.align==='right'?r.right-width:opts.align==='center'?r.left+(r.width-width)/2:r.left
  let top=r.bottom+gap
  if(side){
    left=rightFits&&(!leftFits||opts.side||opts.beside||opts.align!=='right')?r.right+gap:r.left-width-gap
    top=r.top+(opts.sideOffset||0)
  }else if(opts.over)top=r.top
  else{
    // If there isn't room beside a wide control keep the trigger reachable.
    if(cramped||oversize&&(opts.vertical||opts.reserve&&available>=132))maxHeight=Math.min(maxHeight,Math.max(0,available))
    if(opts.above&&height<=roomAbove||height>roomBelow&&roomAbove>roomBelow)
      top=r.top-Math.min(height,maxHeight)-gap
  }
  return {
    left:fit(left+(opts.x||0),minX,right-width),
    top:fit(top+(opts.y||0),minY,bottom-Math.min(maxHeight,height)),
    maxWidth,maxHeight
  }
}

// Only the foremost surface owns scroll input. A picker may be on top of a
// menu on top of a dialog. Closing any one must leave the others in control.
const panels:HTMLElement[]=[]
const frozen=new Set<HTMLElement>()
type PanelInput=(WheelEvent|TouchEvent|KeyboardEvent)&{
  touches?:TouchList; key?:string; isComposing?:boolean
}
function guard(event:PanelInput){
  const front=panels.at(-1)
  if(!front||event.ctrlKey||event.metaKey||(event.touches?.length??0)>1||!event.cancelable)return
  const target=event.target
  if(target instanceof Node&&front.contains(target))return
  if(event.type==='keydown'){
    if(event.isComposing||!['PageUp','PageDown','Home','End','ArrowUp','ArrowDown',' '].includes(event.key??''))return
    const el=target instanceof Element?target:target instanceof Node?target.parentElement:null
    if(el?.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')||
        event.key===' '&&el?.closest?.('button,[role=button]'))return
  }
  event.preventDefault()
}
const guarded=['wheel','touchmove','keydown'] as const
export function lockPanel(panel:HTMLElement){
  if(!panels.length){
    for(const type of guarded)window.addEventListener(type,guard,{capture:true,passive:false})
    // Preserve a non-overlay scrollbar's gutter while freezing native scrolling.
    const nodes=document.querySelectorAll<HTMLElement>('.scroller,.side-list,.peek-scroll,.bl-draft-body,.bl-pane-body')
    const active=Array.from(nodes).filter(el=>!panel.contains(el)&&el.scrollHeight>el.clientHeight)
    for(const el of active){
      el.dataset.panelLock=el.offsetWidth>el.clientWidth?'gutter':'overlay'
      frozen.add(el)
    }
  }
  panels.push(panel)
  return ()=>{
    const i=panels.indexOf(panel)
    if(i<0)return
    panels.splice(i,1)
    if(panels.length)return
    for(const type of guarded)window.removeEventListener(type,guard,true)
    for(const el of frozen)delete el.dataset.panelLock
    frozen.clear()
  }
}
