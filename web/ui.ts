import {initMotion,retire,cancelRetired,menuIn,modalIn,bindSheet,reveal,surfaceState} from './motion.js'
import {icon} from './icons.js'
import {panelViewport,panelPosition,lockPanel} from './panels.js'
import {makePicker,closePicker} from './picker.js'
import {clamp,safeURL,colors} from './model.js'
export {icon}
export const $ = (selector: string, root: any = document): any => root.querySelector(selector)
export const $$ = (selector: string, root: any = document): any[] => Array.from(root.querySelectorAll(selector))
const prefKey=()=>globalThis.boundlessPref||'inkstone-ui'
let cached={},appearance={}
try{cached=JSON.parse(localStorage.getItem(prefKey())||'{}')}catch{}
try{appearance=JSON.parse(localStorage.getItem('boundless-appearance')||'{}')}catch{}
export const pref: Record<string, any> = Object.assign({theme:'dark',lang:'zh',sidebar:270,collapsed:false,sections:{},open:['desk'],recent:['desk','tasks','jot','weekly','journal','guide','media','howtable'],views:{},width:720,highContrast:false,weekStart:1,enterNewline:false,defaultFull:false,defaultSmall:false},cached,appearance)
export const L=(...args: any[]): any => {const [zh, en] = args; return pref.lang==='zh'||en===undefined?zh:en}
export function preferences(){
  try{
    localStorage.setItem(prefKey(),JSON.stringify(pref))
    localStorage.setItem('boundless-appearance',JSON.stringify({
      theme:pref.theme,lang:pref.lang,reduceMotion:!!pref.reduceMotion,
      highContrast:!!pref.highContrast,weekStart:pref.weekStart===0?0:1,
      enterNewline:!!pref.enterNewline,defaultFull:!!pref.defaultFull,defaultSmall:!!pref.defaultSmall
    }))
  }catch{}
  const rootEl=document.documentElement
  const prevTheme=rootEl.dataset.theme||'',prevContrast=rootEl.dataset.contrast||''
  const nextTheme=pref.theme==='system'?(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):pref.theme
  const nextContrast=pref.highContrast?'high':''
  const themeChanged=!!prevTheme&&(prevTheme!==nextTheme||prevContrast!==nextContrast)
  if(themeChanged)rootEl.setAttribute('data-theme-switching','')
  rootEl.dataset.theme=nextTheme
  rootEl.dataset.contrast=nextContrast
  if(themeChanged){
    void rootEl.offsetHeight
    requestAnimationFrame(()=>rootEl.removeAttribute('data-theme-switching'))
  }
  document.documentElement.lang=L('zh-CN','en')
  $('#shade')?.setAttribute('aria-label',L('收起侧边栏','Close sidebar'))
  document.documentElement.style.setProperty('--sidebar',clamp(pref.sidebar,204,480)+'px')
  document.documentElement.style.setProperty('--peek',pref.width===720&&!pref.resizedPeek?'clamp(440px,50vw,1300px)':clamp(pref.width,380,1300)+'px')
}
export function h(tag: string, props?: any, ...kids: any[]): any {
  const e=document.createElement(tag)
  if(typeof props==='string') e.className=props
  else if(props)for(const [key,v] of Object.entries(props)){
    if(v===null||v===undefined)continue
    if(key==='style'&&typeof v==='object'){
      for(const [prop,value] of Object.entries(v)){
        if(prop.startsWith('--'))e.style.setProperty(prop,value)
        else e.style[prop]=value
      }
    }
    else if(key==='dataset')Object.assign(e.dataset,v)
    else if(key==='class')e.className=String(v)
    else if(key.startsWith('on')&&typeof v==='function')e.addEventListener(key.slice(2),v as any)
    else if(key==='ref')(v as any)(e)
    else if(['disabled','checked','selected','hidden','readOnly','multiple','autofocus','value','indeterminate','controls','muted','draggable','open'].includes(key))e[key]=v
    else e.setAttribute(key,String(v))
  }
  append(e,...kids)
  return e
}
export function append(el: any, ...kids: any[]): any {
  for(const k of kids.flat(Infinity))if(k!==undefined&&k!==null&&typeof k!=='boolean')el.append(k instanceof Node?k:String(k))
  return el
}
export const div=(cls: any = '', ...kids: any[]): any => h('div',cls,...kids)
export const span=(cls: any = '', ...kids: any[]): any => h('span',cls,...kids)
export const grow=()=>span('grow')
export const line=()=>h('div','line')
export const label=(text?: any, ...children: any[]): any => div('menu-label',text,...children)
export const note=(t?: any): any => div('muted note',t)
export const tip=(txt?: any, shortcut?: any): string => [txt,shortcut].filter(Boolean).join('\n')
let currentAction=null
export function btn(name: any, text?: any, fn?: any, cls: any = 'btn', tooltip: any = '', size: number = 17): any {
  const aria=(typeof text==='string'&&text)||tooltip.split('\n')[0]||(!text&&typeof name==='string'?name:null)
  const b=h('button',{type:'button',class:cls,'aria-label':aria,'data-tip':tooltip||null,
    onclick:e=>{
      if(b.disabled||b.classList.contains('unavailable')||b.getAttribute('aria-disabled')==='true')return
      e.stopPropagation()
      const prior=currentAction
      currentAction=b
      try{fn?.(e,b)}finally{currentAction=prior}
    }},
    name?icon(name,size):null,typeof text==='string'&&text?span('truncate',text):text)
  return b
}
export const ib=(name: any, title: any, fn?: any, cls: any = '', size: number = 18): any => btn(name,null,fn,'icon-btn '+cls,title,size)
export const item=(name: any, text: any, fn?: any, after?: any, extra: any = ''): any => {
  const keep=extra.includes('keep')
  const unavailable=/\bunavailable\b/.test(extra)
  const el=btn(name,text,(e,b)=>{
    if(b.disabled||b.classList.contains('unavailable')||b.getAttribute('aria-disabled')==='true')return
    const prevOpener=opener,prevHint=openerHint
    if(!keep)dismiss('select')
    fn?.(e,b)
    if(!keep&&(prevOpener||prevHint)&&!hasPop()&&!isModal()&&(!document.activeElement||document.activeElement===document.body||!document.activeElement.isConnected)){
      restoreFocus(prevOpener,prevHint)
    }
  },'item '+extra)
  if(unavailable){
    el.disabled=true
    el.setAttribute('aria-disabled','true')
  }
  if(after)append(el,grow(),typeof after==='string'?span('meta truncate',after):after)
  return el
}
export function toggle(text: any, active: any, fn: any, name: any = null): any {
  const sw=span('switch'+(active?' on':''),span('knob'))
  const b=item(name,text,()=>{
    // A failed save may have restored the previous checked state.
    const next=b.getAttribute('aria-checked')!=='true'
    sw.classList.toggle('on',next)
    b.setAttribute('aria-checked',String(next))
    fn(next)
  },sw,'keep')
  b.setAttribute('role','switch');b.setAttribute('aria-checked',!!active)
  return b
}
export function input(value: any, placeholder: any = '', change?: any, opts: any = {}): any {
  const {onkeydown,oninput,...rest}=opts
  const e=h('input',{class:'input',value:value??'',placeholder,'aria-label':placeholder||null,...rest,
    oninput:event=>{change?.(e.value,event);oninput?.(event)},onkeydown:event=>{if(!isIME(event))onkeydown?.(event)}})
  return e
}
export function select(options: any, value: any, change?: any, cls: any = 'input', config: any = {}): any {
  return makePicker(h,L,options,value,change,cls,config)
}
export function field(title: any, control?: any): any {
  if(control?.matches?.('.picker:not([aria-label])')&&typeof title==='string')control.setAttribute('aria-label',title)
  return h('label','field',span('field-title',title),control)
}
export function tag(name: any, color: any = 'gray', dot: any = false): any {
  const safe=colors.includes(color)?color:'gray'
  return span('tag color-'+safe+(dot?' status':''),dot?span('dot'):null,span('truncate',name))
}
export function pageIcon(p: any, size: number = 18): any {
  if(p?.icon)return h('span',{class:'emoji',style:{fontSize:+(size*.8).toFixed(1)+'px',width:size+'px',height:size+'px'}},p.icon)
  return icon(p?.database?'table':p?.blocks?.some(b=>b.html||b.type!=='text')?'page':'blank',size)
}
export function checkbox(checked: any, fn?: any, aria: any = L('选择','Select'), mixed: any = false): any {
  return h('input',{class:'tick',type:'checkbox',checked:!!checked,indeterminate:mixed,'aria-label':aria,onclick:e=>e.stopPropagation(),onchange:e=>fn(e.target.checked,e)})
}
export const stop=e=>{e.preventDefault();e.stopPropagation()}
// Most callers pass a snapshot from pos() into a submenu. Keep the actual
// opener as well: a second activation must close it before the click handler.
const rectSources=new WeakMap()
// A context menu stays under the pointer even when its row rerenders. Retain
// ownership separately from the element used to position or toggle a menu.
const contextOrigins=new WeakMap<object,Element>()
let contextOrigin:Element|null=null
export function pos(target: any): any {
  if(target instanceof Element||target instanceof Range){
    const rect=target.getBoundingClientRect()
    if(target instanceof Element)rectSources.set(rect,target)
    return rect
  }
  if(target&&target.clientX!=null){
    const r={top:target.clientY,bottom:target.clientY,left:target.clientX,right:target.clientX,width:0,height:0}
    if(target.type==='contextmenu'&&target.target instanceof Element)contextOrigins.set(r,target.target)
    return r
  }
  return target||{top:innerHeight/2,bottom:innerHeight/2,left:innerWidth/2,right:innerWidth/2,width:0,height:0}
}
type FocusHint={
  scope?:'bar'|'peek'|'sidebar'|'dialog'|'scroll'
  menuAction?:string
  table?:{page?:string,db?:string,block?:string}
  aria?:string
  cls?:string
  page?:string
  motionId?:string
  section?:string
  row?:string
  navTab?:boolean
}
type ModalEntry={
  dim:HTMLElement
  box:HTMLElement
  releaseDialog:(()=>void)|null
  afterModal:(()=>void)|null
  busyContent?:HTMLElement
  initialFocus:Element|null
  initialFocusHint:FocusHint|null
  strict:boolean
}
const FOCUSABLE_SEL='button:not(:disabled):not(.unavailable):not([aria-disabled="true"]),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""],[tabindex]:not([tabindex="-1"])'
const MENU_ITEM_SEL='.item:not(:disabled):not(.unavailable):not([aria-disabled="true"])'
const modalStack: ModalEntry[]=[]
let onDismiss=null,anchor=null,releaseMenu=null,opener=null,openerHint: FocusHint|null=null,popOwnsFocus=false
const isIME=(e: any)=>!!(e?.isComposing||e?.keyCode===229||isComposingInput(e?.target))
export function isFocusableVisible(el: any): el is HTMLElement {
  if(typeof HTMLElement==='undefined'||!(el instanceof HTMLElement)||!el.isConnected)return false
  if(el.hidden||(el as any).disabled||(el instanceof HTMLInputElement&&el.type==='hidden')||el.classList.contains('unavailable')||el.getAttribute('aria-disabled')==='true')return false
  if(el.closest('[hidden],[inert],.leaving,[aria-hidden="true"],#workspace.closed:not(.float) #sidebar'))return false
  return el.offsetHeight>0||el.getClientRects().length>0
}
export function focusableControls(root: Element|null|undefined): HTMLElement[] {
  if(!root)return []
  return $$(FOCUSABLE_SEL,root).filter((x: HTMLElement)=>x.tabIndex>=0&&isFocusableVisible(x))
}
function firstMenuEntry(root: Element|null|undefined): HTMLElement|null {
  if(!root)return null
  const found=$$(MENU_ITEM_SEL,root).find((x: HTMLElement)=>isFocusableVisible(x))
  return found||focusableControls(root)[0]||(root instanceof HTMLElement?root:null)
}
export function captureFocusHint(el: any): FocusHint|null {
  if(typeof HTMLElement==='undefined'||!(el instanceof HTMLElement))return null
  const hint: FocusHint={}
  if(el.dataset.menuAction)hint.menuAction=el.dataset.menuAction
  const table=el.closest<HTMLElement>('.database[data-block]')
  if(table)hint.table={page:table.closest<HTMLElement>('[data-doc]')?.dataset.doc,db:table.dataset.db,block:table.dataset.block}
  const aria=el.getAttribute('aria-label')
  if(aria)hint.aria=aria
  if(el.closest('#dialog'))hint.scope='dialog'
  else if(el.closest('#peek'))hint.scope='peek'
  else if(el.closest('#bar'))hint.scope='bar'
  else if(el.closest('#sidebar'))hint.scope='sidebar'
  else if(el.closest('#scroll'))hint.scope='scroll'
  const sideRow=el.closest('.side-page') as HTMLElement|null
  if(sideRow){
    hint.page=sideRow.dataset.page||''
    hint.motionId=sideRow.dataset.motionId||''
    if(el.classList.contains('side-ico'))hint.cls='side-ico'
    else if(el.classList.contains('page-open'))hint.cls='page-open'
  }
  const sec=el.closest('[data-section]') as HTMLElement|null
  if(sec&&el.classList.contains('section-text'))hint.section=sec.dataset.section||''
  if(el.classList.contains('bl-nav-tab'))hint.navTab=true
  const dbRow=el.closest('[data-row]') as HTMLElement|null
  if(dbRow)hint.row=dbRow.dataset.row||''
  return hint
}
function findByHint(root: Element|null, hint: FocusHint): HTMLElement|null {
  if(!root)return null
  if(hint.table){
    const {page,block,db}=hint.table
    const match=(el:HTMLElement)=>el.dataset.block===block&&el.dataset.db===db&&el.closest<HTMLElement>('[data-doc]')?.dataset.doc===page
    if(!root.matches('.database[data-block]')||!match(root as HTMLElement))
      root=$$('.database[data-block]',root).find(match)
    if(!root)return null
  }
  let found: HTMLElement|null=null
  if(hint.motionId){
    const row=root.querySelector('.side-page[data-motion-id="'+CSS.escape(hint.motionId)+'"]')
    if(row){
      if(hint.cls)found=row.querySelector('.'+hint.cls)
      else if(hint.aria)found=Array.from(row.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===hint.aria) as HTMLElement||null
      if(!found)found=row.querySelector('.page-open')
    }
  }
  if(!found&&hint.page){
    const row=root.querySelector('.side-page[data-page="'+CSS.escape(hint.page)+'"]')
    if(row){
      if(hint.cls)found=row.querySelector('.'+hint.cls)
      else if(hint.aria)found=Array.from(row.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===hint.aria) as HTMLElement||null
      if(!found)found=row.querySelector('.page-open')
    }
  }
  if(!found&&hint.section)found=root.querySelector('[data-section="'+CSS.escape(hint.section)+'"] .section-text')
  if(!found&&hint.navTab)found=root.querySelector('.bl-nav-tab.active')
  if(!found&&hint.row){
    const row=root.querySelector('[data-row="'+CSS.escape(hint.row)+'"]')
    if(row)found=row.querySelector('.db-cell,[tabindex],button') as HTMLElement|null
  }
  if(!found&&hint.menuAction)found=$$('[data-menu-action]',root).find(b=>b.dataset.menuAction===hint.menuAction)||null
  if(!found&&hint.aria){
    found=Array.from(root.querySelectorAll('button,[role="button"]')).find(b=>b.getAttribute('aria-label')===hint.aria) as HTMLElement||null
  }
  return isFocusableVisible(found)?found:null
}
export function focusFallback(preferContainer?: Element|null): HTMLElement|null {
  const top=modalStack.at(-1)
  const containers:(Element|null)[]=[
    preferContainer||null,
    top?.box||null,
    $('#peek .peek-overlay:not(.leaving) .peek-panel'),
    $('#bar'),
    $('#scroll'),
    !$('#workspace')?.classList.contains('closed')?$('#sidebar'):null,
  ]
  for(const c of containers){
    if(!c||(c as HTMLElement).closest?.('[inert],.leaving,[hidden],[aria-hidden="true"]'))continue
    const first=focusableControls(c)[0]
    if(first){first.focus({preventScroll:true});return first}
    if(c instanceof HTMLElement&&c.isConnected){
      if(c.tabIndex<0&&!c.hasAttribute('tabindex'))c.setAttribute('tabindex','-1')
      c.focus({preventScroll:true})
      return c
    }
  }
  return null
}
export function restoreFocus(el: any, hint?: FocusHint|null, preferContainer?: Element|null, fallback=true): HTMLElement|null {
  if(isFocusableVisible(el)){
    el.focus({preventScroll:true})
    return el
  }
  if(hint){
    let root: Element|null=null
    if(hint.scope==='dialog')root=modalStack.at(-1)?.box||$('#dialog .modal')
    else if(hint.scope==='peek')root=$('#peek .peek-overlay:not(.leaving) .peek-panel')
    else if(hint.scope==='bar')root=$('#bar')
    else if(hint.scope==='sidebar')root=!$('#workspace')?.classList.contains('closed')||$('#workspace')?.classList.contains('float')?$('#sidebar'):null
    else if(hint.scope==='scroll')root=$('#scroll')
    const relocated=findByHint(root,hint)
    if(relocated){
      relocated.focus({preventScroll:true})
      return relocated
    }
  }
  return fallback?focusFallback(preferContainer):null
}
function isOpener(e){
  return !!opener&&opener.isConnected&&opener.contains(e.target)&&!e.target?.closest?.('#pop,.pick-layer')
}
export function dismiss(reason='close'){
  const popEl=$('#pop')
  const hadFocus=!!(popEl&&document.activeElement&&popEl.contains(document.activeElement))
  closeFlyout(false,true)
  closePicker()
  const cb=onDismiss,trigger=opener,hint=openerHint
  onDismiss=null
  releaseMenu?.();releaseMenu=null;anchor=null;opener=null;contextOrigin=null;openerHint=null;popOwnsFocus=false
  if(reason==='replace')popEl.replaceChildren()
  else retire(popEl,'menu')
  // A live filter can remove its own chip. Give its close handler a chance
  // to return to the surviving filter button before falling back to the bar.
  const restore=(trigger||hint)&&(reason==='escape'||reason==='toggle'||reason==='select'||(reason==='close'&&hadFocus))
  const returned=restore&&restoreFocus(trigger,hint,null,false)
  hideTip()
  cb?.(reason)
  if(restore&&!returned&&!hasPop()&&document.activeElement===document.body)focusFallback()
}
// A name edit may synchronously redraw a database in the interval between
// closing one menu level and opening its child. Never reuse a stale button.
function menuSource(rect){
  const source=rectSources.get(rect)
  if(!source||source.isConnected||!source.dataset.menuAction)return source
  const root=source.closest('.database[data-block]')
  if(!root)return source
  const db=$$('.database[data-block]').find(el=>el.dataset.block===root.dataset.block&&el.dataset.db===root.dataset.db)
  const replacement=db&&$$('[data-menu-action]',db).find(el=>el.dataset.menuAction===source.dataset.menuAction)
  if(!replacement)return source
  rectSources.set(rect,replacement)
  return replacement
}
export function pop(target: any, children: any, opts: any = {}): any {
  const r=pos(target)
  const prior=$('#pop').firstElementChild
  const priorOpener=opener,priorHint=openerHint
  const fromPop=!!(currentAction as any)?.closest?.('#pop')
  const origin=contextOrigins.get(r)||(fromPop?contextOrigin:null)
  const source=menuSource(r)
  const button=source?.closest('button,[role=button],[role=gridcell],[role=columnheader]')||currentAction
  let trigger=button?.isConnected&&!button.closest('#pop,#format')?button:null
  if(!trigger&&fromPop&&priorOpener)trigger=priorOpener
  if(!trigger&&source instanceof Element&&!source.closest('#pop,#format')){
    trigger=source.querySelector?.('.page-open,button,[role=button]')||null
  }
  // Refreshing typeahead results shouldn't run an entrance on every key.
  const updating=prior&&prior.dataset.kind===(opts.cls||'')&&source===anchor&&
    (source?.matches('input,textarea,[contenteditable]')||opts.cls==='slash-menu'||opts.cls==='mention-menu')
  dismiss('replace');cancelRetired('menu')
  $('#format')?.replaceChildren()
  opener=trigger
  openerHint=trigger?captureFocusHint(trigger):(fromPop?priorHint:null)
  anchor=source
  contextOrigin=origin
  const box=div('popover '+(opts.cls||''),children)
  box.dataset.kind=opts.cls||''
  box.setAttribute('role',opts.role||'dialog')
  box.tabIndex=-1
  if(opts.width)box.style.width=opts.width+'px'
  $('#pop').replaceChildren(box)
  const unlock=lockPanel($('#pop'))
  let previousExpanded=trigger?.getAttribute('aria-expanded')
  trigger?.setAttribute('aria-expanded','true')
  onDismiss=opts.close
  let frame=0
  let bounds=r,above=opts.above
  const place=()=>{
    if(!box.isConnected||box!==$('#pop').firstElementChild||innerHeight<=1||innerWidth<=1)return
    const view=panelViewport()
    // Focusing a menu item can hide a hover-only opener while the pointer is down.
    if(anchor?.isConnected&&anchor.getClientRects().length)bounds=anchor.getBoundingClientRect()
    if(opts.anchorRect)bounds=opts.anchorRect()||bounds
    const sheet=opts.sheet&&bindSheet(box,dismiss)
    const limit=Math.max(0,view.height-16)
    const fitRows=height=>{
      if(!opts.minVertical)return
      const room=height-(sheet?50:0)
      box.classList.toggle('menu-compact',room<opts.minVertical)
      box.classList.toggle('menu-tiny',room<opts.minVertical-26)
    }
    const css=box.style
    css.setProperty('--menu-height',Math.floor(limit)+'px')
    if(sheet){
      fitRows(Math.min(limit,innerHeight*.75))
      css.left=css.top=css.maxWidth=''
      css.bottom=Math.max(0,innerHeight-view.top-view.height)+'px'
      flyout?.reposition()
      return
    }
    css.bottom=''
    css.maxWidth=Math.max(0,Math.floor(view.width-16))+'px'
    const beside=opener?.dataset.menuAction==='view-settings'
    const row=opts.alignRow
    const sideOffset=row?.offsetHeight?Math.round((bounds.height-row.offsetHeight)/2-row.offsetTop):0
    const p=panelPosition(bounds,view,box.offsetWidth,box.offsetHeight,{...opts,above,beside,sideOffset,reserve:!!opener})
    if(opts.vertical)above=p.top<bounds.top
    fitRows(p.maxHeight)
    css.setProperty('--menu-height',Math.floor(p.maxHeight)+'px')
    css.left=Math.round(p.left)+'px'
    css.top=Math.round(p.top)+'px'
    flyout?.reposition()
  }
  const adjust=()=>{
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;place()})
  }
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(adjust):null
  observer?.observe(box)
  if(source)observer?.observe(source)
  const viewport=window.visualViewport
  viewport?.addEventListener('resize',adjust)
  viewport?.addEventListener('scroll',adjust)
  const restore=button=>{
    if(!button)return
    if(previousExpanded==null)button.removeAttribute('aria-expanded')
    else button.setAttribute('aria-expanded',previousExpanded)
  }
  // Live filters can replace their own chip, even temporarily removing the
  // last value. Transfer the binding without closing or stealing input focus.
  box.bindTrigger=next=>{
    if(!next?.isConnected||next===opener||box!==$('#pop').firstElementChild)return
    restore(opener)
    if(anchor)observer?.unobserve?.(anchor)
    opener=anchor=next
    contextOrigin=null
    openerHint=captureFocusHint(next)
    rectSources.set(r,next)
    previousExpanded=opener.getAttribute('aria-expanded')
    opener.setAttribute('aria-expanded','true')
    observer?.observe(next)
    adjust()
  }
  releaseMenu=()=>{
    unlock()
    observer?.disconnect()
    cancelAnimationFrame(frame)
    viewport?.removeEventListener('resize',adjust)
    viewport?.removeEventListener('scroll',adjust)
    restore(opener)
  }
  place()
  if(!updating)menuIn(box,bounds)
  const keepTyping=opts.focus===false||(opts.arrows===false&&!opts.focus)||
    (!opts.focus&&!trigger&&source?.matches?.('input,textarea,[contenteditable]')&&document.activeElement===source)
  popOwnsFocus=!keepTyping&&opts.role!=='listbox'&&!/\b(?:slash-menu|mention-menu|bl-typeahead|block-menu)\b/.test(opts.cls||'')
  if(opts.focus){
    focusSoon(opts.focus===true?$('input,textarea,[contenteditable]',box)||firstMenuEntry(box):opts.focus,opts.select)
  }else if(!keepTyping){
    focusSoon(firstMenuEntry(box))
  }
  if(opts.arrows!==false)menuKeys(box,!!opts.active)
  box.reposition=place
  return box
}
export const hasPop=()=>!!$('#pop')?.firstChild
export const menuAnchoredIn=(root:Element)=>!!(root&&(opener&&root.contains(opener)||anchor instanceof Element&&root.contains(anchor)||contextOrigin&&root.contains(contextOrigin)))
// Settings switches can redraw their whole toolbar while the menu stays
// open. Only an explicitly identified action in the same root may take over.
export function rebindMenu(previous,next){
  if(!opener||!previous.contains(opener)||!opener.dataset.menuAction)return
  const replacement=$$('[data-menu-action]',next).find(b=>b.dataset.menuAction===opener.dataset.menuAction)
  if(replacement)$('#pop').firstElementChild?.bindTrigger(replacement)
}
export function rebindMenuIn(container: Element|null|undefined){
  if(!container||!hasPop()||!openerHint)return
  if(opener?.isConnected&&container.contains(opener))return
  const replacement=findByHint(container,openerHint)
  if(replacement)$('#pop').firstElementChild?.bindTrigger?.(replacement)
}
let flyout=null,flyoutId=0
export function closeFlyout(focus=false,immediate=false){
  if(!flyout)return
  const {button,layer,dispose}=flyout
  flyout=null
  dispose()
  button.removeAttribute('aria-controls')
  button.setAttribute('aria-expanded','false')
  if(focus&&button.isConnected)button.focus({preventScroll:true})
  if(!immediate&&!layer.matches('.submenu-sheet-layer')&&!layer.querySelector('.submenu-inline'))retire(layer,'flyout')
  layer.remove()
}
// Database column menus have one level of secondary choices. Hover, click
// and keyboard navigation open the same options. Phones expand them inline.
export function submenu(name: any, text: any, children: any, {mobileSheet=false}: any = {}): any {
  let timer=0
  const clear=()=>clearTimeout(timer)
  const button=btn(name,text,e=>{
    clear()
    if(flyout?.button===button)closeFlyout(true)
    else open(e?.detail===0)
  },'item submenu-trigger')
  button.append(grow(),icon('right',14))
  button.setAttribute('aria-expanded','false')
  button.setAttribute('aria-haspopup','dialog')
  function open(focus){
    clear()
    if(!button.isConnected||!button.closest('#pop'))return
    if(flyout?.button===button){
      if(focus)firstMenuEntry(flyout.panel)?.focus({preventScroll:true})
      return
    }
    closeFlyout(false,true)
    cancelRetired('flyout')
    const root=button.closest('.popover')
    const back=mobileSheet?ib('left',L('返回菜单','Back to menu'),()=>closeFlyout(true),'',16):null
    const header=back?div('submenu-sheet-head',back,span('',text)):null
    const panel=div('',children())
    panel.id='menu-options-'+(++flyoutId)
    panel.setAttribute('role','dialog')
    panel.setAttribute('aria-label',text)
    panel.tabIndex=-1
    button.setAttribute('aria-controls',panel.id)
    button.setAttribute('aria-expanded','true')
    const backdrop=mobileSheet?div('submenu-sheet-backdrop'):null
    if(backdrop)onBackdrop(backdrop,()=>closeFlyout(true))
    const layer=div('submenu-layer',panel)
    let mode='',unlock=null,previousInert
    const releaseSheet=()=>{
      if(!unlock)return
      root.inert=previousInert
      unlock();unlock=null
      backdrop.remove()
      header.remove()
    }
    // Move the existing choices, including the focused control, only when the
    // breakpoint changes. The parent drives placement after its own reflow.
    const reposition=()=>{
      if(flyout?.panel!==panel)return
      if(!button.isConnected||mode&&!panel.isConnected)return closeFlyout()
      const phone=matchMedia('(max-width:680px)').matches
      const next=phone?(mobileSheet?'sheet':'inline'):'popup'
      if(next!==mode){
        clear()
        const active=document.activeElement as HTMLElement
        const inPanel=panel.contains(active)
        const sheet=next==='sheet',inline=next==='inline'
        const focusBack=sheet&&(!mode||root.contains(active))
        mode=next
        releaseSheet()
        layer.classList.toggle('submenu-sheet-layer',sheet)
        panel.classList.toggle('popover',!inline)
        panel.classList.toggle('submenu-pop',!phone)
        panel.classList.toggle('submenu-inline',inline)
        panel.style.left=panel.style.top=panel.style.maxWidth=panel.style.bottom=''
        panel.style.removeProperty('--menu-height')
        const parent=inline?button.parentElement:$('#pop')
        if(layer.parentElement!==parent){
          const before=inline?button.nextSibling:null
          if(layer.isConnected&&parent.moveBefore)parent.moveBefore(layer,before)
          else parent.insertBefore(layer,before)
        }
        if(sheet){
          layer.prepend(backdrop)
          panel.prepend(header)
          previousInert=root.inert
          root.inert=true
          unlock=lockPanel(layer)
        }
        if(mobileSheet)bindSheet(panel,()=>closeFlyout(true),'submenu-sheet')
        if(focusBack)back.focus({preventScroll:true})
        else if(inPanel&&document.activeElement===document.body)
          (active===back?button:active).focus({preventScroll:true})
      }
      if(mode==='inline')return
      const view=panelViewport()
      if(mode==='sheet'){
        const search=root.querySelector('.page-menu-search')?.getBoundingClientRect()
        const reserve=search?clamp(search.bottom-view.top+8,56,Math.max(56,view.height*.3)):56
        panel.style.setProperty('--menu-height',Math.max(0,view.height-reserve)+'px')
        panel.style.bottom=Math.max(0,innerHeight-view.top-view.height)+'px'
        return
      }
      const r=pos(button)
      panel.style.setProperty('--menu-height',Math.max(0,view.height-16)+'px')
      panel.style.maxWidth=Math.max(0,view.width-16)+'px'
      const p=panelPosition(r,view,panel.offsetWidth,panel.offsetHeight,{side:true,gap:4})
      panel.style.left=Math.round(p.left)+'px'
      panel.style.top=Math.round(p.top)+'px'
    }
    root.addEventListener('scroll',reposition)
    flyout={button,panel,layer,reposition,dispose(){
      clear()
      releaseSheet()
      root.removeEventListener('scroll',reposition)
    }}
    reposition()
    if(mode==='inline'){
      reveal(panel,0,-5)
      panel.scrollIntoView({block:'nearest',inline:'nearest'})
    }else if(mode==='sheet'){
      reveal(panel,0,14,180)
    }else{
      menuIn(panel,pos(button))
    }
    panel.onpointerenter=clear
    panel.onpointerleave=leave
    menuKeys(panel)
    panel.onkeydown=e=>{
      if(e.key==='ArrowLeft'&&!isIME(e)&&!(e.target as Element)?.matches?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')){
        stop(e);closeFlyout(true)
      }
    }
    if(focus&&mode!=='sheet')firstMenuEntry(panel)?.focus({preventScroll:true})
  }
  function leave(e){
    clear()
    if(e.pointerType==='mouse'&&flyout?.button===button&&flyout.panel.matches('.submenu-pop'))timer=setTimeout(()=>{
      if(flyout?.button===button&&!flyout.panel.matches(':focus-within'))closeFlyout()
    },205)
  }
  button.onpointerenter=e=>{
    clear()
    if(e.pointerType==='mouse'&&!matchMedia('(max-width:680px)').matches)timer=setTimeout(()=>{
      // A passing pointer must not detach a keyboard-focused sibling panel.
      if(!matchMedia('(max-width:680px)').matches&&!flyout?.panel.contains(document.activeElement))open(false)
    },145)
  }
  button.onpointerleave=leave
  button.onkeydown=e=>{
    if(isIME(e))return
    if(e.key==='ArrowRight'){stop(e);open(true)}
    else if(e.key==='ArrowLeft'&&flyout?.button===button){stop(e);closeFlyout(true)}
  }
  return button
}
export function menuKeys(root,active=false){
  const controls=()=>$$(MENU_ITEM_SEL,root).filter((x: HTMLElement)=>isFocusableVisible(x))
  if(active)controls()[0]?.classList.add('current')
  // A Tab stop owns Enter. Never invoke a previous search hit or an item
  // from a subpanel that has since been hidden.
  root.addEventListener('focusin',e=>{
    if(e.target?.closest?.('button'))$('.current',root)?.classList.remove('current')
  })
  root.addEventListener('pointerover',event=>{
    // Enter in a search field uses its current result, even if the pointer moves.
    if(root.contains(document.activeElement)&&document.activeElement?.matches('input,[contenteditable]'))return
    if(event.pointerType!=='touch'&&event.target?.closest?.('.item'))$('.current',root)?.classList.remove('current')
  })
  root.addEventListener('keydown',event=>{
    if(root.classList.contains('submenu-inline'))return
    if(isIME(event)||event.defaultPrevented||event.target?.matches?.('.picker,textarea,input[type=date],input[type=number]'))return
    const inInput=!!event.target?.matches?.('input,[contenteditable=true],[contenteditable=plaintext-only]')
    const items=controls()
    if(!items.length)return
    const last=$('.current',root)
    if(event.key==='ArrowRight'&&last?.matches?.('.submenu-trigger')&&items.includes(last)){
      if(!inInput||!(event.target as HTMLInputElement).value){
        stop(event)
        last.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:false,cancelable:true}))
        return
      }
    }
    if(!['ArrowUp','ArrowDown','Enter'].includes(event.key)&&!( !inInput && ['Home','End'].includes(event.key) ))return
    if(event.key==='Enter'){
      const focusedItem=!inInput?event.target?.closest?.('.item'):null
      const chosen=last&&items.includes(last)?last:(focusedItem&&items.includes(focusedItem)?focusedItem:null)
      if(chosen){stop(event);chosen.click()}
      return
    }
    stop(event)
    last?.classList.remove('current')
    const idx=items.indexOf(last||event.target?.closest?.('.item'))
    const nextIdx=event.key==='Home'?0:event.key==='End'?items.length-1:idx===-1?(event.key==='ArrowDown'?0:items.length-1):(idx+(event.key==='ArrowDown'?1:items.length-1))%items.length
    const current=items[nextIdx]
    if(!inInput)current.focus({preventScroll:true})
    current.classList.add('current');current.scrollIntoView({block:'nearest'})
  })
}
export const isModal=()=>!!$('#dialog')?.firstChild
// Dialogs may be removed directly on session end or while swapping a view.
// Release their panel locks and close handlers once, including any child prompts.
function pruneModals(end=false){
  if(!modalStack.length)return
  const host=$('#dialog')
  const first=end?0:modalStack.findIndex(({dim,box})=>!host||dim.parentElement!==host||box.parentElement!==dim)
  if(first<0)return
  const lost=modalStack.splice(first).reverse()
  for(const entry of lost){entry.dim.remove();entry.releaseDialog?.()}
  const parent=modalStack.at(-1)
  if(parent){parent.dim.inert=false;parent.dim.removeAttribute('aria-hidden')}
  for(const entry of lost)entry.afterModal?.()
}
const pickerValues=new WeakMap<Element,string>()
export function closeModal(replacing?: any){
  const isReplacing=replacing===true
  pruneModals()
  if(!$('#dialog'))return
  dismiss(isReplacing?'replace':'close')
  const top=modalStack.pop()
  if(!top){
    if($('#dialog')?.firstChild)retire($('#dialog'),'modal')
    return
  }
  top.releaseDialog?.()
  const beneath=modalStack.at(-1)
  if(beneath){
    top.dim.remove()
    beneath.dim.inert=false
    beneath.dim.removeAttribute('aria-hidden')
    if(!isReplacing)restoreFocus(top.initialFocus,top.initialFocusHint,beneath.box)
  }else{
    if(isReplacing)top.dim.remove()
    else retire($('#dialog'),'modal')
    if(!isReplacing)restoreFocus(top.initialFocus,top.initialFocusHint)
  }
  top.afterModal?.()
}
// The backdrop can disappear between presses. Match the position, not the
// target: the second event can land on an SVG inside the newly exposed button.
let pointerKind='mouse'
let lastOutside:{x:number,y:number,kind:string,until:number,down:boolean,fading:boolean,blocked:boolean}|null=null
function rememberOutside(e){
  if(e.detail&&e.button===0)lastOutside={x:e.clientX,y:e.clientY,kind:e.pointerType||pointerKind,
    until:performance.now()+320,down:false,fading:false,blocked:false}
}
function repeatsOutside(e){
  const g=lastOutside
  if(!g)return false
  const down=e.type==='pointerdown'
  const touch=g.kind==='touch'
  if(hasPop()||isModal()||e.button!==0||(!down&&!e.detail)||(e.pointerType||pointerKind)!==g.kind||
    (down&&g.blocked)||(!g.down||down)&&performance.now()>=g.until||
    Math.hypot(e.clientX-g.x,e.clientY-g.y)>(touch?12:5)){
    lastOutside=null
    return false
  }
  if(down){
    g.down=true
    g.fading=!!document.querySelector('.popover.leaving,.dim.leaving')
    return g.fading
  }
  // Touch taps can each report a click count of one. Only treat that as
  // a repeat if this press started while the original overlay was leaving.
  g.down=false
  g.blocked=e.detail>=2||touch&&g.fading
  if(!g.blocked||e.type==='dblclick')lastOutside=null
  return g.blocked
}
// A drag starting inside the panel may also end in a click on its parent.
export function onBackdrop(layer,close){
  let pressed=false
  layer.addEventListener('pointerdown',e=>{
    pressed=e.target===layer
    if(pressed)stop(e)
  },true)
  layer.addEventListener('pointercancel',()=>{pressed=false})
  layer.addEventListener('click',e=>{
    if(pressed&&e.target===layer){
      stop(e)
      if(layer.parentElement===$('#dialog'))rememberOutside(e)
      close()
    }
    pressed=false
  })
}
export function modal(children: any, opts: any = {}): any {
  pruneModals()
  const stack=!!opts.stack&&modalStack.length>0
  const topBefore=modalStack.at(-1)
  const prior=!stack&&topBefore?surfaceState(topBefore.box):null
  let inheritedFocus: Element|null=null
  let inheritedHint: FocusHint|null=null
  if(!stack&&modalStack.length){
    inheritedFocus=modalStack[0].initialFocus
    inheritedHint=modalStack[0].initialFocusHint
    while(modalStack.length)closeModal(true)
  }
  dismiss('close')
  $('#format')?.replaceChildren()
  const savedFocus=stack
    ?(topBefore.box.contains(currentAction)?currentAction:topBefore.box.contains(document.activeElement)?document.activeElement:topBefore.box)
    :(inheritedFocus&&!$('#dialog').contains(inheritedFocus)?inheritedFocus:document.activeElement)
  const savedHint=stack
    ?captureFocusHint(savedFocus)
    :(inheritedFocus&&savedFocus===inheritedFocus?inheritedHint:captureFocusHint(savedFocus))
  const box=h('div',{class:'modal '+(opts.cls||''),role:'dialog','aria-modal':'true','aria-label':opts.title||L('工作区','Workspace'),tabindex:-1},children)
  if(opts.width)box.style.width=opts.width+'px'
  const dim=div('dim',box)
  // Ignore queued activation from a retired dialog or one covered by a new prompt.
  const live=()=>box.parentElement===dim&&dim.isConnected&&dim.parentElement===$('#dialog')&&modalStack.at(-1)?.box===box
  for(const event of ['click','keydown','submit','change','drop'])box.addEventListener(event,e=>{
    if(!live()||e.target.closest?.('[inert]')){e.preventDefault();e.stopImmediatePropagation()}
  },true)
  for(const event of ['focusin','change'])box.addEventListener(event,e=>{
    const field=e.target as HTMLInputElement
    if(field.matches('.picker'))pickerValues.set(field,field.value)
  })
  if(stack)dim.style.zIndex=String(50+modalStack.length)
  if(!opts.strict)onBackdrop(dim,()=>{if(live())closeModal()})
  cancelRetired('modal')
  if(!opts.strict&&!opts.focus&&!opts.cls&&!box.querySelector('input,textarea')){
    box.reposition=()=>bindSheet(box,()=>{if(live())closeModal()})
    box.reposition()
  }
  if(stack&&topBefore){
    topBefore.dim.inert=true
    topBefore.dim.setAttribute('aria-hidden','true')
    $('#dialog').append(dim)
  }else{
    $('#dialog').replaceChildren(dim)
  }
  const release=lockPanel(box)
  const observer=new MutationObserver(()=>pruneModals())
  for(const node of [dim,dim.parentElement,document.body])observer.observe(node,{childList:true})
  modalStack.push({
    dim,
    box,
    releaseDialog:()=>{observer.disconnect();release()},
    afterModal:opts.close||null,
    busyContent:opts.busyContent,
    initialFocus:savedFocus,
    initialFocusHint:savedHint,
    strict:!!opts.strict||/\bstrict\b/.test(opts.cls||''),
  })
  modalIn(dim,box,prior)
  const dest=opts.focus===false?box:opts.focus||$('input,textarea',box)||box
  focusSoon(dest,opts.select)
  if(opts.arrows)menuKeys(box,opts.active)
  return box
}
export const modalHead=(title)=>div('modal-head',h('h2','',title),grow(),ib('x',L('关闭','Close'),()=>closeModal()))
export function confirmAction(title: any, body: any, run: any, ok: any = L('确认','Confirm'), danger: any = false, cancel: any = null): any {
  const parent=modalStack.at(-1),picker=document.activeElement as HTMLInputElement
  const previous=currentAction?undefined:pickerValues.get(picker)
  const restoreChoice=()=>{
    if(previous!==undefined&&parent?.box.contains(picker)){
      picker.value=previous
      pickerValues.set(picker,previous)
    }
  }
  let confirmed=false
  const submit=btn(null,ok,()=>{
    if(confirmed)return
    confirmed=true
    const finishParent=parent&&!parent.strict
    closeModal(finishParent)
    try{
      let task=run()
      // Forms that refresh in place can opt to disable their body during
      // the asynchronous action. The close control stays available.
      const content=parent?.busyContent
      if(content&&task?.finally&&modalStack.at(-1)===parent){
        const prior=content.hasAttribute('inert')
        content.setAttribute('inert','')
        parent.box.setAttribute('aria-busy','true')
        task=task.finally(()=>{
          content.toggleAttribute('inert',prior)
          parent.box.removeAttribute('aria-busy')
        })
      }
      if(task?.catch)task.catch(error=>{
        if(parent&&modalStack.at(-1)===parent)restoreChoice()
        fail(error)
      })
    }finally{
      // A handler can claim its form for refresh by marking it busy before
      // awaiting the write. Its lifetime now also guards late responses.
      if(finishParent&&modalStack.at(-1)===parent){
        if(parent.box.getAttribute('aria-busy')==='true')parent.box.focus({preventScroll:true})
        else closeModal()
      }
    }
  },danger?'btn danger-fill':'btn primary')
  const close=()=>{
    if(confirmed)return
    restoreChoice()
    // A stacked parent survives Escape. Reopening it would also revive it
    // after navigation has deliberately closed both layers.
    if(!parent&&cancel)queueMicrotask(()=>{if(!isModal()&&$('#dialog'))cancel()})
  }
  modal([modalHead(title),div('modal-body',body),div('modal-foot',btn(null,L('取消','Cancel'),()=>closeModal(),'btn border'),submit)],{width:410,title,focus:false,stack:true,close})
}
export function promptText(title: any, initial: any, save: any, placeholder: any = '', multiline: any = false): any {
  const field=multiline?h('textarea',{class:'input',value:initial,rows:5,placeholder}):input(initial,placeholder)
  const go=()=>{const v=field.value;closeModal();const task=save(v);if(task?.catch)task.catch(fail)}
  field.addEventListener('keydown',e=>{if(!isIME(e)&&e.key==='Enter'&&(!multiline||e.metaKey||e.ctrlKey)){stop(e);go()}})
  modal([modalHead(title),div('modal-body',field),div('modal-foot',btn(null,L('取消','Cancel'),()=>closeModal(),'btn border'),btn(null,L('完成','Done'),go,'btn primary'))],{width:420,title,select:true,stack:true})
}
export function focusSoon(e: any, select: any = false): void {
  if(!e)return
  queueMicrotask(()=>{
    // A closing popover can still be connected for its exit animation.
    if(!e.isConnected||e.disabled||e.closest?.('[inert],.leaving,[aria-hidden=true]'))return
    e.focus({preventScroll:true})
    if(select)e.select?.()
  })
}
let toastTimer
export function toast(text: any, action?: any, fn?: any, duration: number = 3200): any {
  clearTimeout(toastTimer)
  const root=$('#toast')
  const close=()=>{retire(root,'toast');clearTimeout(toastTimer)}
  root.replaceChildren(div('toast',span('',text),action&&btn(null,action,()=>{close();fn?.()},'btn toast-link'),ib('x',L('关闭','Close'),close,'',15)))
  cancelRetired('toast');reveal(root.firstElementChild,0,8)
  toastTimer=setTimeout(close,duration)
}
export function fail(err){
  if(err?.name!=='AbortError')toast(err?.name==='QuotaExceededError'?L('浏览器存储空间不足，请导出备份。','Storage is full. Please export a backup.'):err?.message||String(err),null,null,6500)
}
export function download(blob,name){
  const url=typeof blob==='string'?blob:URL.createObjectURL(blob)
  const a=h('a',{href:url,download:name.replace(/[\\/:*?"<>|]/g,'-').slice(0,160),rel:'noopener noreferrer'})
  document.body.append(a);a.click();a.remove()
  if(typeof blob!=='string')setTimeout(()=>URL.revokeObjectURL(url),60000)
}
export function fileInput(accept: any, multiple?: any, directory?: any, finish?: any): any {
  const el=h('input',{type:'file',accept,multiple,hidden:true,webkitdirectory:directory?'':null})
  let active=true
  const done=files=>{
    if(!active)return
    active=false
    el.remove()
    finish(files)
  }
  el.onchange=()=>done([...el.files]);el.oncancel=()=>done([])
  return el
}
export function pickFiles(accept?: any, multiple: any = false, directory: any = false): Promise<File[]> {
  return new Promise(resolve=>{
    const el=fileInput(accept,multiple,directory,resolve)
    document.body.append(el)
    el.click()
  })
}
export async function copyText(text){
  try{await navigator.clipboard.writeText(text)}
  catch{
    const tmp=h('textarea',{style:{position:'fixed',top:'-500px'},value:text}),last=document.activeElement
    document.body.append(tmp);tmp.focus();tmp.select()
    const ok=document.execCommand('copy')
    tmp.remove();(last as HTMLElement | null)?.focus({preventScroll:true})
    if(!ok){promptText(L('复制内容','Copy'),text,()=>{});return}
  }
  toast(L('已复制','Copied'))
}
export function dragResize(event: any, update: any, done?: any, rollback?:()=>void): any {
  stop(event)
  const x=event.clientX,y=event.clientY,id=event.pointerId
  const ctrl=new AbortController()
  const options={signal:ctrl.signal}
  const matches=e=>id==null||e.pointerId==null||e.pointerId===id
  const move=e=>{if(matches(e))update(e.clientX-x,e.clientY-y,e)}
  const finish=(e,cancel=false)=>{
    if(ctrl.signal.aborted||!matches(e))return
    ctrl.abort()
    document.body.classList.remove('resizing')
    if(cancel&&rollback)rollback()
    else done?.(e)
  }
  const abort=()=>finish({},true)
  document.body.classList.add('resizing')
  window.addEventListener('pointermove',move,options)
  window.addEventListener('pointerup',e=>finish(e),options)
  window.addEventListener('pointercancel',e=>finish(e,true),options)
  if(rollback){
    window.addEventListener('blur',abort,options)
    window.addEventListener('pointerdown',abort,{capture:true,...options})
    window.addEventListener('bl:end',abort,options)
    document.addEventListener('visibilitychange',()=>{if(document.hidden)abort()},options)
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();abort()}
    },{capture:true,...options})
  }
  return abort
}
export function prettyTime(stamp: any, clock: any = false): string {
  if(!stamp)return ''
  const d=new Date(stamp)
  return d.toLocaleDateString(L('zh-CN','en-US'),{month:'short',day:'numeric',year:d.getFullYear()!==new Date().getFullYear()?'numeric':undefined,...clock?{hour:'2-digit',minute:'2-digit'}:{}})
}
export function sizeText(n){
  if(!Number.isFinite(n)||n<=0)return '0 B'
  if(n<1024)return Math.round(n)+' B'
  const unit=Math.min(4,Math.floor(Math.log(n)/Math.log(1024)))
  return (n/1024**unit).toFixed(unit>2?2:1)+' '+['B','KiB','MiB','GiB','TiB'][unit]
}
let tipTimer,tipNode
function hideTip(){clearTimeout(tipTimer);$('#tooltip').hidden=true;tipNode=null}
// While a candidate window is open, navigation/commit keys belong to the IME.
// Some engines send the commit Enter after compositionend with only code 229.
let imeTarget:EventTarget|null=null,imeId=0
export const isComposingInput=(target?:EventTarget)=>!!imeTarget&&(!target||imeTarget===target)
export const inputSession=(target:EventTarget)=>isComposingInput(target)?imeId:0
export function bindComposition(root:Window){
  let watcher:MutationObserver|undefined
  const finish=(target:EventTarget)=>{
    if(!target||target!==imeTarget)return
    imeTarget=null
    watcher?.disconnect()
    watcher=undefined
    root.dispatchEvent(new Event('ink:composition-finished'))
  }
  root.addEventListener('compositionstart',e=>{
    finish(imeTarget)
    imeTarget=e.target
    imeId++
    // A navigation or a closing overlay can detach an editor without firing
    // compositionend or blur. Watch only its ancestors while the IME is active.
    const field=e.target as Node
    if(field.isConnected){
      watcher=new MutationObserver(()=>{if(!field.isConnected)finish(field)})
      for(let node=field.parentNode;node;node=node.parentNode)watcher.observe(node,{childList:true})
    }
  },true)
  for(const name of ['compositionend','focusout']){
    root.addEventListener(name,e=>finish(e.target),true)
  }
  root.addEventListener('keydown',e=>{
    if(!(e.isComposing||e.keyCode===229||isComposingInput(e.target)))return
    if(!(e.target as Element)?.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))return
    // Suppress app shortcuts, keeping the browser's native composition intact.
    e.stopPropagation()
  },true)
}
// Escape restores focus to the opener. Keep that focus for keyboard users,
// but let a real pointer movement transfer the visible grip to another
// table, row or pane. No per-row listeners or pointer-time layout reads.
function bindGripInput() {
  const root=document.documentElement
  const group='.simple-grip,.block-handle,.row-tools'
  let keyboard=false
  const set=(next:boolean)=>{
    if(next===keyboard)return
    keyboard=next
    root.toggleAttribute('data-grip-keys',keyboard)
  }
  const focus=(e:FocusEvent)=>{
    const el=e.target
    set(el instanceof Element&&!!el.closest(group)&&el.matches(':focus-visible'))
  }
  const pointer=()=>set(false)
  window.addEventListener('focusin',focus,true)
  window.addEventListener('focusout',pointer,true)
  window.addEventListener('keydown',e=>{
    if(e.target instanceof Element&&e.target.closest(group))set(true)
  },true)
  window.addEventListener('pointermove',pointer,{capture:true,passive:true})
  window.addEventListener('pointerdown',pointer,{capture:true,passive:true})
  window.addEventListener('bl:end',pointer)
}
export function initUI(){
  bindComposition(window)
  bindGripInput()
  window.addEventListener('bl:end',()=>pruneModals(true))
  initMotion(pref)
  preferences()
  matchMedia('(prefers-color-scheme:dark)').addEventListener('change',preferences)
  window.addEventListener('resize',()=>{
    if(isModal())(modalStack.at(-1)?.box||$('#dialog .modal'))?.reposition?.()
    if(hasPop())$('#pop').firstChild.reposition?.()
  })
  // Close on click, after the whole gesture has landed on the backdrop.
  // Catch higher floating controls too, before document selection/drag handlers.
  const outsideMenu=e=>hasPop()&&!e.target?.closest?.('#pop .popover,#pop .submenu-sheet-backdrop,.pick-layer')
  // Tab can leave a block action menu without triggering a pointer event.
  // Its desktop flyout is a sibling of the main panel under #pop.
  window.addEventListener('focusin',e=>{
    if(e.target instanceof Element&&outsideMenu(e)&&$('#pop > .block-menu'))dismiss('outside')
  },true)
  window.addEventListener('pointerdown',e=>{
    hideTip()
    pointerKind=e.pointerType||'mouse'
    if(repeatsOutside(e)){stop(e);return}
    if((e.target as any)?.closest?.('.pick-layer'))return
    if(outsideMenu(e)){stop(e);return}
    if(flyout&&!flyout.button.contains(e.target)&&!flyout.layer.contains(e.target))closeFlyout()
  },true)
  window.addEventListener('pointercancel',()=>{lastOutside=null},true)
  window.addEventListener('dblclick',e=>{if(repeatsOutside(e))stop(e)},true)
  window.addEventListener('click',e=>{
    if(repeatsOutside(e)){stop(e);return}
    if(!outsideMenu(e))return
    const toggle=isOpener(e)
    // Keep keyboard and programmatic activations (e.g. file inputs) intact.
    if(!toggle&&e.target!==$('#pop')&&!e.detail)return
    stop(e)
    if(!toggle)rememberOutside(e)
    dismiss(toggle?'toggle':'outside')
  },true)
  document.addEventListener('scroll',e=>{
    hideTip()
    if(hasPop()&&anchor instanceof Element&&e.target instanceof Element&&e.target.contains(anchor)&&!e.target.closest('#pop'))$('#pop').firstChild.reposition?.()
  },true)
  document.addEventListener('pointerover',e=>{
    const target=(e.target as any).closest?.('[data-tip]')
    if(target===tipNode)return
    hideTip()
    if(!target||e.pointerType==='touch'||!target.dataset.tip)return
    tipNode=target
    tipTimer=setTimeout(()=>{
      if(!target.isConnected)return
      const t=$('#tooltip'),[txt,key]=target.dataset.tip.split('\n')
      t.replaceChildren(span('',txt));if(key)t.append(span('tip-key',key))
      t.hidden=false
      const rect=pos(target),b=pos(t)
      t.style.left=clamp(rect.left+(rect.width-b.width)/2,5,innerWidth-b.width-5)+'px'
      const above=(target.classList.contains('page-emoji')&&rect.top-b.height-7>=5)||rect.bottom+b.height+9>innerHeight
      t.style.top=clamp(above?rect.top-b.height-7:rect.bottom+6,5,Math.max(5,innerHeight-b.height-5))+'px'
    },540)
  })
  document.addEventListener('pointerout',e=>{if(tipNode&&!tipNode.contains(e.relatedTarget))hideTip()})
  function trapTab(e: KeyboardEvent, container: HTMLElement){
    const controls=focusableControls(container)
    if(!controls.length){stop(e);container.focus?.({preventScroll:true});return}
    const active=document.activeElement as HTMLElement|null
    const idx=active?controls.indexOf(active):-1
    const inDialog=idx>=0
    if(!inDialog){stop(e);(e.shiftKey?controls.at(-1):controls[0])?.focus({preventScroll:true})}
    else if(e.shiftKey&&idx===0){stop(e);controls.at(-1)?.focus({preventScroll:true})}
    else if(!e.shiftKey&&idx===controls.length-1){stop(e);controls[0]?.focus({preventScroll:true})}
  }
  document.addEventListener('keydown',e=>{
    hideTip()
    if(isIME(e)||e.defaultPrevented)return
    if(e.key==='Escape'&&(hasPop()||isModal())){
      stop(e)
      if(flyout)closeFlyout(true)
      else if(hasPop())dismiss('escape')
      else{
        const top=modalStack.at(-1)
        if(top?!top.strict&&!top.box.classList.contains('strict'):!$('#dialog .strict'))closeModal()
      }
    }else if(e.key==='Tab'){
      let container: HTMLElement|null=null
      if(flyout&&flyout.panel.contains(document.activeElement)&&!flyout.panel.classList.contains('submenu-inline'))container=flyout.panel
      else if(hasPop()&&popOwnsFocus)container=$('#pop > .popover')
      else if(isModal())container=modalStack.at(-1)?.box||$('#dialog .modal')
      else container=$('#peek .peek-overlay.center:not(.leaving) .peek-panel')
      if(container)trapTab(e,container)
    }
  })
}
