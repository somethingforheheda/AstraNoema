import {initMotion,retire,cancelRetired,menuIn,modalIn,bindSheet,reveal,surfaceState} from './motion.js'
import {icon} from './icons.js'
import {panelViewport,panelPosition,lockPanel} from './panels.js'
import {makePicker,closePicker} from './picker.js'
import {clamp,colors} from './model.js'
import {startSkin} from './skin.js'
export {icon}

export interface LastColorPref {
  color: string
  background: boolean
}

export interface UIPreferences {
  theme: string
  lang: string
  sidebar: number
  collapsed: boolean
  sections: Record<string, boolean>
  open: string[]
  recent: string[]
  views: Record<string, string>
  width: number
  highContrast: boolean
  weekStart: number
  enterNewline: boolean
  defaultFull: boolean
  defaultSmall: boolean
  reduceMotion?: boolean
  resizedPeek?: boolean
  lastColor?: LastColorPref | null
  sidebarTab?: string
  diagramViews?: Record<string, 'preview'|'code'|'split'>
  viewLabels?: Record<string, string>
  [key: string]: unknown
}

export interface CellOrigin {
  block: string
  db: string
  view: string
  row: string
  col: string
  type: string | null
}

export type ChildNodeInput = unknown

export type ElementAttrValue = string | number | boolean | null | undefined

export type StyleInput = Partial<Record<string, string | number | null | undefined>>

export type TargetedEvent<E extends Event, T extends EventTarget = UIElement> =
  Omit<E, 'target' | 'currentTarget' | 'relatedTarget'> & {
    target: T
    currentTarget: T
    relatedTarget: UIElement | null
  }

export interface UIElementEvent extends Event {
  readonly target: UIElement | null
  readonly currentTarget: UIElement | null
  readonly relatedTarget?: UIElement | null
  readonly clipboardData?: DataTransfer | null
  readonly dataTransfer?: DataTransfer | null
  readonly key?: string
  readonly keyCode?: number
  readonly isComposing?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly shiftKey?: boolean
  readonly altKey?: boolean
  readonly clientX?: number
  readonly clientY?: number
  readonly button?: number
  readonly detail?: number
  readonly pointerType?: string
  readonly pointerId?: number
}

export interface PickerOptionMeta {
  placeholder?: boolean
  group?: string
  description?: string
  keywords?: string
  color?: string
  icon?: string
  menuOnly?: boolean
  avatar?: string | (() => Node)
  tone?: string
}

export type PickerOptionInput =
  | string
  | number
  | readonly (string | number | PickerOptionMeta | null | undefined)[]

export interface PickerConfig {
  label?: string
  empty?: string
  search?: string | boolean
}

export interface PickerOptionItem {
  index: number
  value: string
  text: string
  meta: PickerOptionMeta
}

export interface UIElementBase extends HTMLElement {
  readonly firstElementChild: UIElement | null
  readonly lastElementChild: UIElement | null
  readonly nextElementSibling: UIElement | null
  readonly previousElementSibling: UIElement | null
  readonly parentElement: UIElement | null
  readonly children: HTMLCollectionOf<UIElement>
  bindTrigger?: (next: Element | null) => void
  reposition?: () => void
  cellOrigin?: CellOrigin
  returnImage?: () => boolean
  ruleAnimation?: Animation | null
  src?: string
  loading?: 'eager' | 'lazy'
  decoding?: 'async' | 'sync' | 'auto'
  readonly duration?: number
  currentTime?: number
  readonly paused?: boolean
  contains(other: EventTarget | Node | null): boolean
  closest<K extends keyof HTMLElementTagNameMap>(selector: K): HTMLElementTagNameMap[K] | null
  closest<E extends Element = UIElement>(selectors: string): E | null
  querySelector<K extends keyof HTMLElementTagNameMap>(selectors: K): HTMLElementTagNameMap[K] | null
  querySelector<E extends Element = UIElement>(selectors: string): E | null
  querySelectorAll<K extends keyof HTMLElementTagNameMap>(selectors: K): NodeListOf<HTMLElementTagNameMap[K]>
  querySelectorAll<E extends Element = UIElement>(selectors: string): NodeListOf<E>
  setAttribute(qualifiedName: string, value: string | boolean | number): void
  append(...nodes: readonly unknown[]): void
  replaceChildren(...nodes: readonly unknown[]): void
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: UIElement, ev: TargetedEvent<HTMLElementEventMap[K], UIElement>) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void
  addEventListener(
    type: string,
    listener: ((this: UIElement, ev: UIElementEvent) => unknown) | EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void
}

export interface UIElement extends UIElementBase {
  disabled?: boolean
  checked?: boolean
  indeterminate?: boolean
  readOnly?: boolean
  multiple?: boolean
  value?: string
  type?: string
  name?: string
  placeholder?: string
  href?: string
  alt?: string
  target?: string
  rel?: string
  download?: string
  rows?: number
  min?: string
  accept?: string
  selectedIndex?: number
  options?: readonly PickerOptionItem[]
  readonly files?: FileList | null
  readonly videoWidth?: number
  readonly videoHeight?: number
  readonly naturalWidth?: number
  readonly naturalHeight?: number
  readonly complete?: boolean
  selectionStart?: number | null
  selectionEnd?: number | null
  select?: () => void
  setSelectionRange?: (start: number | null, end: number | null, direction?: 'forward' | 'backward' | 'none') => void
  setRangeText?: (replacement: string, start?: number, end?: number, selectionMode?: SelectionMode) => void
}

export type UIButtonElement = UIElementBase & HTMLButtonElement & {
  selectedIndex?: number
  options?: readonly PickerOptionItem[]
}

export type UIInputElement = UIElementBase & HTMLInputElement
export type UITextAreaElement = UIElementBase & HTMLTextAreaElement
export type UITableElement = UIElementBase & HTMLTableElement
export type UITableCellElement = UIElementBase & HTMLTableCellElement
export type UIProgressElement = UIElementBase & HTMLProgressElement
export type UIImageElement = UIElementBase & HTMLImageElement & {
  readonly videoWidth?: number
  readonly videoHeight?: number
}
export type UIVideoElement = UIElementBase & HTMLVideoElement & {
  readonly naturalWidth?: number
  readonly naturalHeight?: number
}
export type UIAudioElement = UIElementBase & HTMLAudioElement
export type UIFormElement = UIElementBase & HTMLFormElement

export interface UIElementArray extends Array<UIElement> {
  indexOf(searchElement: Node | null, fromIndex?: number): number
  includes(searchElement: Node | null, fromIndex?: number): boolean
  filter(predicate: (value: UIElement, index: number, array: UIElement[]) => unknown, thisArg?: unknown): UIElementArray
}

export type PopoverElement = UIElement
export type ModalElement = UIElement
export type PickerElement = UIButtonElement

type EventHandlerProps = {
  [K in keyof HTMLElementEventMap as `on${K}`]?: ((e: TargetedEvent<HTMLElementEventMap[K], UIElement>) => unknown) | null
}

export type ElementProps<El extends HTMLElement = UIElement> = EventHandlerProps & {
  class?: string | null
  style?: StyleInput | string | null
  dataset?: Record<string, ElementAttrValue> | null
  ref?: ((el: El) => void) | null
  disabled?: boolean | null
  checked?: boolean | null
  selected?: boolean | null
  hidden?: boolean | null
  readOnly?: boolean | null
  multiple?: boolean | null
  autofocus?: boolean | null
  indeterminate?: boolean | null
  controls?: boolean | null
  muted?: boolean | null
  draggable?: boolean | null
  open?: boolean | null
  value?: string | number | null
  [attr: string]: ElementAttrValue | StyleInput | Record<string, ElementAttrValue> | ((el: El) => void) | ((e: never) => unknown)
}

export type IconInput = string | Node | null | undefined | false
export type ButtonAction = ((e: MouseEvent, b: UIButtonElement) => unknown) | ((arg?: never) => unknown)

export interface PageIconLike {
  icon?: string | null
  database?: boolean
  blocks?: ReadonlyArray<{ html?: string; type?: string }> | null
}

export interface RectLike {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export type PosTarget =
  | Element
  | Range
  | MouseEvent
  | PointerEvent
  | Touch
  | RectLike
  | { clientX: number; clientY: number; type?: string; target?: EventTarget | null }
  | null
  | undefined

export interface PopOptions {
  cls?: string
  role?: string
  width?: number
  close?: (reason: string) => unknown
  above?: boolean
  vertical?: boolean
  side?: boolean
  over?: boolean
  align?: 'left' | 'right' | 'center'
  x?: number
  y?: number
  gap?: number
  sheet?: boolean
  minVertical?: number
  alignRow?: HTMLElement | null
  anchorRect?: () => RectLike | null | undefined
  focus?: boolean | HTMLElement | null
  select?: boolean
  arrows?: boolean
  active?: boolean
}

export interface ModalOptions {
  cls?: string
  title?: string
  width?: number
  stack?: boolean
  strict?: boolean
  close?: () => unknown
  busyContent?: HTMLElement
  focus?: boolean | HTMLElement | null
  select?: boolean
  arrows?: boolean
  active?: boolean
}

interface CatchableTask {
  catch?: (onRejected: (error: unknown) => unknown) => unknown
  finally?: (onFinally: () => void) => CatchableTask
}

interface FlyoutState {
  button: UIButtonElement
  panel: UIElement
  layer: UIElement
  reposition: () => void
  dispose: () => void
}

export function $<T extends Element = UIElement>(selector: string, root: ParentNode | null = document): T | null {
  return (root ? root.querySelector(selector) : null) as T | null
}

export function $$<T extends Element = UIElement>(selector: string, root: ParentNode | null = document): T extends UIElement ? UIElementArray : T[] {
  return (root ? Array.from(root.querySelectorAll(selector)) : []) as T extends UIElement ? UIElementArray : T[]
}

const prefKey=()=>globalThis.boundlessPref||'inkstone-ui'
let cached: Partial<UIPreferences>={},appearance: Partial<UIPreferences>={}
try{cached=JSON.parse(localStorage.getItem(prefKey())||'{}') as Partial<UIPreferences>}catch{}
try{appearance=JSON.parse(localStorage.getItem('boundless-appearance')||'{}') as Partial<UIPreferences>}catch{}
export const pref: UIPreferences = Object.assign({theme:'dark',lang:'zh',sidebar:270,collapsed:false,sections:{},open:['desk'],recent:['desk','tasks','jot','weekly','journal','guide','media','howtable'],views:{},width:720,highContrast:false,weekStart:1,enterNewline:false,defaultFull:false,defaultSmall:false},cached,appearance)

export function L(zh: string, en?: string): string
export function L(...pair: readonly string[]): string
export function L<T, U = T>(zh: T, en?: U): T | U
export function L<T>(...args: readonly T[]): T
export function L<T>(...args: readonly T[]): T {
  const [zh, en] = args
  return pref.lang==='zh'||en===undefined?zh:en
}

export function preferences(): void {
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
  // Even writing the same language can invalidate the entire text layout.
  const lang=L('zh-CN','en')
  if(rootEl.lang!==lang)rootEl.lang=lang
  $('#shade')?.setAttribute('aria-label',L('收起侧边栏','Close sidebar'))
  document.documentElement.style.setProperty('--sidebar',clamp(pref.sidebar,204,480)+'px')
  document.documentElement.style.setProperty('--peek',pref.width===720&&!pref.resizedPeek?'clamp(440px,50vw,1300px)':clamp(pref.width,380,1300)+'px')
}

const DOM_PROPS=new Set(['disabled','checked','selected','hidden','readOnly','multiple','autofocus','value','indeterminate','controls','muted','draggable','open'])

export function h(tag: 'button', props?: ElementProps<UIButtonElement> | string | null, ...kids: ChildNodeInput[]): UIButtonElement
export function h(tag: 'input', props?: ElementProps<UIInputElement> | string | null, ...kids: ChildNodeInput[]): UIInputElement
export function h(tag: 'table', props?: ElementProps<UITableElement> | string | null, ...kids: ChildNodeInput[]): UITableElement
export function h(tag: 'td' | 'th', props?: ElementProps<UITableCellElement> | string | null, ...kids: ChildNodeInput[]): UITableCellElement
export function h(tag: 'progress', props?: ElementProps<UIProgressElement> | string | null, ...kids: ChildNodeInput[]): UIProgressElement
export function h(tag: 'img', props?: ElementProps<UIImageElement> | string | null, ...kids: ChildNodeInput[]): UIImageElement
export function h(tag: 'video', props?: ElementProps<UIVideoElement> | string | null, ...kids: ChildNodeInput[]): UIVideoElement
export function h(tag: 'audio', props?: ElementProps<UIAudioElement> | string | null, ...kids: ChildNodeInput[]): UIAudioElement
export function h(tag: 'form', props?: ElementProps<UIFormElement> | string | null, ...kids: ChildNodeInput[]): UIFormElement
export function h(tag: string, props?: ElementProps<UIElement> | string | null, ...kids: ChildNodeInput[]): UIElement
export function h(tag: string, props?: ElementProps<never> | string | null, ...kids: ChildNodeInput[]): HTMLElement {
  const e=document.createElement(tag) as UIElement
  if(typeof props==='string') e.className=props
  else if(props)for(const [key,v] of Object.entries(props)){
    if(v===null||v===undefined)continue
    if(key==='style'&&typeof v==='object'){
      for(const [prop,value] of Object.entries(v as StyleInput)){
        if(value===null||value===undefined)continue
        if(prop.startsWith('--'))e.style.setProperty(prop,String(value))
        else Reflect.set(e.style,prop,String(value))
      }
    }
    else if(key==='dataset')Object.assign(e.dataset,v)
    else if(key==='class')e.className=String(v)
    else if(key.startsWith('on')&&typeof v==='function')e.addEventListener(key.slice(2),v as EventListener)
    else if(key==='ref'&&typeof v==='function')(v as (el: UIElement)=>void)(e)
    else if(DOM_PROPS.has(key))Reflect.set(e,key,v)
    else e.setAttribute(key,String(v))
  }
  append(e,...kids)
  return e
}

function appendKids(el: Element | DocumentFragment, kids: readonly unknown[]): void {
  for(const k of kids){
    if(Array.isArray(k))appendKids(el,k)
    else if(k!==undefined&&k!==null&&typeof k!=='boolean')el.append(k instanceof Node?k:String(k))
  }
}

export function append<T extends Element | DocumentFragment>(el: T, ...kids: ChildNodeInput[]): T {
  appendKids(el,kids)
  return el
}

export const div=(cls: ElementProps<UIElement> | string | null = '', ...kids: ChildNodeInput[]): UIElement => h('div',cls,...kids)
export const span=(cls: ElementProps<UIElement> | string | null = '', ...kids: ChildNodeInput[]): UIElement => h('span',cls,...kids)
export const grow=(): UIElement => span('grow')
export const line=(): UIElement => h('div','line')
export const label=(text?: ChildNodeInput, ...children: ChildNodeInput[]): UIElement => div('menu-label',text,...children)
export const note=(t?: ChildNodeInput): UIElement => div('muted note',t)
export const tip=(txt?: string | null, shortcut?: string | null): string => [txt,shortcut].filter(Boolean).join('\n')

let currentAction: UIButtonElement | null = null
export function btn(name: IconInput, text?: ChildNodeInput, fn?: ((e: MouseEvent, b: UIButtonElement) => unknown) | null, cls?: string, tooltip?: string | null, size?: number): UIButtonElement
export function btn(name: IconInput, text?: ChildNodeInput, fn?: ButtonAction | null, cls?: string, tooltip?: string | null, size?: number): UIButtonElement
export function btn(name: IconInput, text?: ChildNodeInput, fn?: ButtonAction | null, cls = 'btn', tooltip: string | null = '', size = 17): UIButtonElement {
  const tipText=tooltip||''
  const aria=(typeof text==='string'&&text)||tipText.split('\n')[0]||(!text&&typeof name==='string'?name:null)
  const b=h('button',{type:'button',class:cls,'aria-label':aria,'data-tip':tipText||null,
    onclick:e=>{
      if(b.disabled||b.classList.contains('unavailable')||b.getAttribute('aria-disabled')==='true')return
      e.stopPropagation()
      const prior=currentAction
      currentAction=b
      try{(fn as ((ev: MouseEvent, btnEl: UIButtonElement) => unknown) | null | undefined)?.(e,b)}finally{currentAction=prior}
    }},
    name?icon(name,size):null,typeof text==='string'&&text?span('truncate',text):text)
  return b
}
export function ib(name: IconInput, title: string | null | undefined, fn?: ((e: MouseEvent, b: UIButtonElement) => unknown) | null, cls?: string, size?: number): UIButtonElement
export function ib(name: IconInput, title: string | null | undefined, fn?: ButtonAction | null, cls?: string, size?: number): UIButtonElement
export function ib(name: IconInput, title: string | null | undefined, fn?: ButtonAction | null, cls = '', size = 18): UIButtonElement {
  return btn(name,null,fn,'icon-btn '+cls,title||'',size)
}
export function item(name: IconInput, text: ChildNodeInput, fn?: ((e: MouseEvent, b: UIButtonElement) => unknown) | null, after?: ChildNodeInput, extra?: string): UIButtonElement
export function item(name: IconInput, text: ChildNodeInput, fn?: ButtonAction | null, after?: ChildNodeInput, extra?: string): UIButtonElement
export function item(name: IconInput, text: ChildNodeInput, fn?: ButtonAction | null, after?: ChildNodeInput, extra = ''): UIButtonElement {
  const keep=extra.includes('keep')
  const unavailable=/\bunavailable\b/.test(extra)
  const el=btn(name,text,(e,b)=>{
    if(b.disabled||b.classList.contains('unavailable')||b.getAttribute('aria-disabled')==='true')return
    const prevOpener=opener,prevHint=openerHint
    if(!keep)dismiss('select')
    ;(fn as ((ev: MouseEvent, btnEl: UIButtonElement) => unknown) | null | undefined)?.(e,b)
    if(keep||!prevOpener&&!prevHint)return
    const restore=()=>{
      const active=document.activeElement
      if(!hasPop()&&!isModal()&&(!active||active===document.body||!active.isConnected))restoreFocus(prevOpener,prevHint)
    }
    // Removing a block queues the new caret. Let it win over a fallback
    // focus on a handle that has just been removed.
    if(prevHint?.handle&&!prevOpener?.isConnected)queueMicrotask(restore)
    else restore()
  },'item '+extra)
  if(unavailable){
    el.disabled=true
    el.setAttribute('aria-disabled','true')
  }
  if(after)append(el,grow(),typeof after==='string'?span('meta truncate',after):after)
  return el
}
export function toggle(text: ChildNodeInput, active: unknown, fn: (next: boolean) => unknown, name: IconInput = null): UIButtonElement {
  const sw=span('switch'+(active?' on':''),span('knob'))
  const b=item(name,text,()=>{
    // A failed save may have restored the previous checked state.
    const next=b.getAttribute('aria-checked')!=='true'
    sw.classList.toggle('on',next)
    b.setAttribute('aria-checked',String(next))
    fn(next)
  },sw,'keep')
  b.setAttribute('role','switch');b.setAttribute('aria-checked',String(!!active))
  return b
}
export function input(value: unknown, placeholder = '', change?: ((value: string, event: Event) => unknown) | null, opts: ElementProps<UIInputElement> = {}): UIInputElement {
  const {onkeydown,oninput,...rest}=opts
  const e=h('input',{class:'input',value:value==null?'':String(value),placeholder,'aria-label':placeholder||null,...rest,
    oninput:event=>{change?.(e.value,event);oninput?.(event)},onkeydown:event=>{if(!isIME(event))onkeydown?.(event)}})
  return e
}
export function select(options: readonly PickerOptionInput[], value: unknown, change?: ((value: string) => unknown) | null, cls = 'input', config: PickerConfig = {}): UIButtonElement {
  return makePicker(h,L,options,value,change??undefined,cls,config)
}
export function field(title: ChildNodeInput, control?: ChildNodeInput): UIElement {
  const ctrl=control&&typeof control==='object'?(control as {matches?: (sel: string) => boolean; setAttribute?: (name: string, value: string) => void}):null
  if(ctrl?.matches?.('.picker:not([aria-label])')&&typeof title==='string')ctrl.setAttribute?.('aria-label',title)
  return h('label','field',span('field-title',title),control)
}
export function tag(name: ChildNodeInput, color: string | null | undefined = 'gray', dot = false): UIElement {
  const safe=color&&colors.includes(color)?color:'gray'
  return span('tag color-'+safe+(dot?' status':''),dot?span('dot'):null,span('truncate',name))
}
export function pageIcon(p?: PageIconLike | null, size = 18): UIElement | SVGSVGElement | Node {
  if(p?.icon)return h('span',{class:'emoji',style:{fontSize:+(size*.8).toFixed(1)+'px',width:size+'px',height:size+'px'}},p.icon)
  return icon(p?.database?'table':p?.blocks?.some(b=>b.html||b.type!=='text')?'page':'blank',size)
}
export function checkbox(checked: unknown, fn?: ((checked: boolean, e: Event & { shiftKey?: boolean }) => unknown) | null, aria: string = L('选择','Select'), mixed = false): UIInputElement {
  return h('input',{class:'tick',type:'checkbox',checked:!!checked,indeterminate:!!mixed,'aria-label':aria,onclick:e=>e.stopPropagation(),onchange:e=>fn?.(!!e.target.checked,e as Event & { shiftKey?: boolean })})
}
export const stop=(e: Event): void => {e.preventDefault();e.stopPropagation()}
// Most callers pass a snapshot from pos() into a submenu. Keep the actual
// opener as well: a second activation must close it before the click handler.
const rectSources=new WeakMap<RectLike,Element>()
// A context menu stays under the pointer even when its row rerenders. Retain
// ownership separately from the element used to position or toggle a menu.
const contextOrigins=new WeakMap<object,Element>()
let contextOrigin:Element|null=null
export function pos(target?: PosTarget): RectLike {
  if(target instanceof Element||target instanceof Range){
    const rect=target.getBoundingClientRect()
    if(target instanceof Element)rectSources.set(rect,target)
    return rect
  }
  if(target&&'clientX' in target&&target.clientX!=null){
    const r: RectLike={top:target.clientY,bottom:target.clientY,left:target.clientX,right:target.clientX,width:0,height:0}
    if('type' in target&&target.type==='contextmenu'&&target.target instanceof Element)contextOrigins.set(r,target.target)
    return r
  }
  return (target as RectLike | null | undefined)||{top:innerHeight/2,bottom:innerHeight/2,left:innerWidth/2,right:innerWidth/2,width:0,height:0}
}
export type FocusHint={
  scope?:'bar'|'peek'|'sidebar'|'dialog'|'scroll'
  menuAction?:string
  table?:{page?:string,db?:string,block?:string}
  handle?:{page:string,block:string,grip:boolean}
  aria?:string
  cls?:string
  page?:string
  motionId?:string
  section?:string
  row?:string
  navTab?:boolean
}
type ModalEntry={
  dim:UIElement
  box:ModalElement
  releaseDialog:(()=>void)|null
  afterModal:(()=>unknown)|null
  busyContent?:HTMLElement
  initialFocus:Element|null
  initialFocusHint:FocusHint|null
  strict:boolean
}
const FOCUSABLE_SEL='button:not(:disabled):not(.unavailable):not([aria-disabled="true"]),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""],[tabindex]:not([tabindex="-1"])'
const MENU_ITEM_SEL='.item:not(:disabled):not(.unavailable):not([aria-disabled="true"])'
const modalStack: ModalEntry[]=[]
let onDismiss: ((reason: string) => unknown) | null = null
let anchor: Element | null = null
let releaseMenu: (() => void) | null = null
let opener: HTMLElement | null = null
let openerHint: FocusHint | null = null
let popOwnsFocus = false
const isIME=(e: KeyboardEvent | null | undefined): boolean => !!(e?.isComposing||e?.keyCode===229||isComposingInput(e?.target))
export function isFocusableVisible(el: unknown): el is HTMLElement {
  if(typeof HTMLElement==='undefined'||!(el instanceof HTMLElement)||!el.isConnected)return false
  if(el.hidden||('disabled' in el&&Boolean((el as {disabled?: boolean}).disabled))||(el instanceof HTMLInputElement&&el.type==='hidden')||el.classList.contains('unavailable')||el.getAttribute('aria-disabled')==='true')return false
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
export function captureFocusHint(el: unknown): FocusHint|null {
  if(typeof HTMLElement==='undefined'||!(el instanceof HTMLElement))return null
  const hint: FocusHint={}
  if(el.dataset.menuAction)hint.menuAction=el.dataset.menuAction
  if(el.parentElement?.classList.contains('block-handle')){
    const page=el.closest<HTMLElement>('[data-doc]')?.dataset.doc
    const block=el.closest<HTMLElement>('[data-bid]')?.dataset.bid
    if(page&&block)hint.handle={page,block,grip:el.classList.contains('grip')}
  }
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
  if(hint.handle){
    const {page,block,grip}=hint.handle
    const row='[data-doc="'+CSS.escape(page)+'"] .block[data-bid="'+CSS.escape(block)+'"]'
    const button=root.querySelector(row+' > .block-handle > button'+(grip?'.grip':':not(.grip)'))
    return isFocusableVisible(button)?button:null
  }
  if(hint.table){
    const {page,block,db}=hint.table
    const match=(el:HTMLElement)=>el.dataset.block===block&&el.dataset.db===db&&el.closest<HTMLElement>('[data-doc]')?.dataset.doc===page
    if(!root.matches('.database[data-block]')||!match(root as HTMLElement))
      root=$$('.database[data-block]',root).find(match)||null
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
export function restoreFocus(el: unknown, hint?: FocusHint|null, preferContainer?: Element|null, fallback=true): HTMLElement|null {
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
function isOpener(e: Event): boolean {
  return !!opener&&opener.isConnected&&e.target instanceof Node&&opener.contains(e.target)&&!(e.target instanceof Element&&e.target.closest('#pop,.pick-layer'))
}
export function dismiss(reason='close'): void {
  const popEl=$('#pop')
  const hadFocus=!!(popEl&&document.activeElement&&popEl.contains(document.activeElement))
  closeFlyout(false,true)
  closePicker()
  const cb=onDismiss,trigger=opener,hint=openerHint
  onDismiss=null
  releaseMenu?.();releaseMenu=null;anchor=null;opener=null;contextOrigin=null;openerHint=null;popOwnsFocus=false
  if(popEl){
    if(reason==='replace')popEl.replaceChildren()
    else retire(popEl,'menu')
  }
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
function menuSource(rect: RectLike): Element | undefined {
  const source=rectSources.get(rect)
  if(!source||source.isConnected||!(source instanceof HTMLElement)||!source.dataset.menuAction)return source
  const root=source.closest<HTMLElement>('.database[data-block]')
  if(!root)return source
  const db=$$('.database[data-block]').find(el=>el.dataset.block===root.dataset.block&&el.dataset.db===root.dataset.db)
  const replacement=db&&$$('[data-menu-action]',db).find(el=>el.dataset.menuAction===source.dataset.menuAction)
  if(!replacement)return source
  rectSources.set(rect,replacement)
  return replacement
}
export function pop(target: PosTarget, children: ChildNodeInput, opts: PopOptions = {}): PopoverElement {
  const r=pos(target)
  const popHost=$('#pop')
  const prior=popHost?.firstElementChild||null
  const priorOpener=opener,priorHint=openerHint
  const fromPop=!!currentAction?.closest('#pop')
  const origin=contextOrigins.get(r)||(fromPop?contextOrigin:null)
  const source=menuSource(r)||null
  const button=source?.closest<HTMLElement>('button,[role=button],[role=gridcell],[role=columnheader]')||currentAction
  let trigger: HTMLElement | null = button?.isConnected&&!button.closest('#pop,#format')?button:null
  if(!trigger&&fromPop&&priorOpener)trigger=priorOpener
  if(!trigger&&source instanceof Element&&!source.closest('#pop,#format')){
    trigger=source.querySelector<HTMLElement>('.page-open,button,[role=button]')||null
  }
  // Refreshing typeahead results shouldn't run an entrance on every key.
  const updating=!!prior&&prior.dataset.kind===(opts.cls||'')&&source===anchor&&
    (source?.matches('input,textarea,[contenteditable]')||opts.cls==='slash-menu'||opts.cls==='mention-menu')
  dismiss('replace');cancelRetired('menu')
  $('#format')?.replaceChildren()
  opener=trigger
  openerHint=trigger?captureFocusHint(trigger):(fromPop?priorHint:null)
  anchor=source
  contextOrigin=origin
  const box: PopoverElement = div('popover '+(opts.cls||''),children)
  box.dataset.kind=opts.cls||''
  box.setAttribute('role',opts.role||'dialog')
  box.tabIndex=-1
  if(opts.width)box.style.width=opts.width+'px'
  popHost?.replaceChildren(box)
  const unlock=popHost?lockPanel(popHost):()=>{}
  let previousExpanded=trigger?.getAttribute('aria-expanded')
  trigger?.setAttribute('aria-expanded','true')
  onDismiss=opts.close||null
  let frame=0
  let bounds=r,above=opts.above
  const place=(): void => {
    if(!box.isConnected||box!==$('#pop')?.firstElementChild||innerHeight<=1||innerWidth<=1)return
    const view=panelViewport()
    // Focusing a menu item can hide a hover-only opener while the pointer is down.
    if(anchor?.isConnected&&anchor.getClientRects().length)bounds=anchor.getBoundingClientRect()
    if(opts.anchorRect)bounds=opts.anchorRect()||bounds
    const sheet=opts.sheet&&bindSheet(box,dismiss)
    const limit=Math.max(0,view.height-16)
    const fitRows=(height: number): void => {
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
  const adjust=(): void => {
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;place()})
  }
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(adjust):null
  observer?.observe(box)
  if(source)observer?.observe(source)
  const viewport=window.visualViewport
  viewport?.addEventListener('resize',adjust)
  viewport?.addEventListener('scroll',adjust)
  const restore=(buttonEl: HTMLElement | null): void => {
    if(!buttonEl)return
    if(previousExpanded==null)buttonEl.removeAttribute('aria-expanded')
    else buttonEl.setAttribute('aria-expanded',previousExpanded)
  }
  // Live filters can replace their own chip, even temporarily removing the
  // last value. Transfer the binding without closing or stealing input focus.
  box.bindTrigger=(next: Element | null): void => {
    if(!(next instanceof HTMLElement)||!next.isConnected||next===opener||box!==$('#pop')?.firstElementChild)return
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
    (!opts.focus&&!trigger&&source?.matches('input,textarea,[contenteditable]')&&document.activeElement===source)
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
export const hasPop=(): boolean => !!$('#pop')?.firstChild
export const menuAnchoredIn=(root: Element | null | undefined): boolean => !!(root&&(opener&&root.contains(opener)||anchor instanceof Element&&root.contains(anchor)||contextOrigin&&root.contains(contextOrigin)))
// Settings switches can redraw their whole toolbar while the menu stays
// open. Only an explicitly identified action in the same root may take over.
export function rebindMenu(previous: Element, next: Element): void {
  if(!opener||!previous.contains(opener)||!opener.dataset.menuAction)return
  const replacement=$$('[data-menu-action]',next).find(b=>b.dataset.menuAction===opener?.dataset.menuAction)
  if(replacement)$('#pop')?.firstElementChild?.bindTrigger?.(replacement)
}
export function rebindMenuIn(container: Element|null|undefined): void {
  if(!container||!hasPop()||!openerHint)return
  if(opener?.isConnected&&container.contains(opener))return
  const replacement=findByHint(container,openerHint)
  if(replacement)$('#pop')?.firstElementChild?.bindTrigger?.(replacement)
}
let flyout: FlyoutState | null = null,flyoutId=0
export function closeFlyout(focus=false,immediate=false): void {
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
export function submenu(name: IconInput, text: string, children: () => ChildNodeInput, {mobileSheet=false,onClose}: {mobileSheet?: boolean; onClose?: () => void} = {}): UIButtonElement {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear=()=>clearTimeout(timer)
  const button=btn(name,text,(e: MouseEvent)=>{
    clear()
    if(flyout?.button===button)closeFlyout(true)
    else open(e?.detail===0)
  },'item submenu-trigger')
  button.append(grow(),icon('right',14))
  button.setAttribute('aria-expanded','false')
  button.setAttribute('aria-haspopup','dialog')
  function open(focus: boolean): void {
    clear()
    if(!button.isConnected||!button.closest('#pop'))return
    if(flyout?.button===button){
      if(focus)firstMenuEntry(flyout.panel)?.focus({preventScroll:true})
      return
    }
    closeFlyout(false,true)
    cancelRetired('flyout')
    const root=button.closest<HTMLElement>('.popover')
    if(!root)return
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
    let mode='',unlock: (() => void) | null = null,previousInert=false
    const releaseSheet=()=>{
      if(!unlock)return
      root.inert=previousInert
      unlock();unlock=null
      backdrop?.remove()
      header?.remove()
    }
    // Move the existing choices, including the focused control, only when the
    // breakpoint changes. The parent drives placement after its own reflow.
    const reposition=(): void => {
      if(flyout?.panel!==panel)return
      if(!button.isConnected||mode&&!panel.isConnected)return closeFlyout()
      const phone=matchMedia('(max-width:680px)').matches
      const next=phone?(mobileSheet?'sheet':'inline'):'popup'
      if(next!==mode){
        clear()
        const active=document.activeElement as HTMLElement | null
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
        if(parent&&layer.parentElement!==parent){
          const before=inline?button.nextSibling:null
          if(layer.isConnected&&parent.moveBefore)parent.moveBefore(layer,before)
          else parent.insertBefore(layer,before)
        }
        if(sheet&&backdrop&&header){
          layer.prepend(backdrop)
          panel.prepend(header)
          previousInert=root.inert
          root.inert=true
          unlock=lockPanel(layer)
        }
        if(mobileSheet)bindSheet(panel,()=>closeFlyout(true),'submenu-sheet')
        if(focusBack)back?.focus({preventScroll:true})
        else if(inPanel&&document.activeElement===document.body)
          (active===back?button:active)?.focus({preventScroll:true})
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
      onClose?.()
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
    panel.onkeydown=(e: KeyboardEvent)=>{
      if(e.key==='ArrowLeft'&&!isIME(e)&&!(e.target instanceof Element&&e.target.matches('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))){
        stop(e);closeFlyout(true)
      }
    }
    if(focus&&mode!=='sheet')firstMenuEntry(panel)?.focus({preventScroll:true})
  }
  function leave(e: PointerEvent): void {
    clear()
    if(e.pointerType==='mouse'&&flyout?.button===button&&flyout.panel.matches('.submenu-pop'))timer=setTimeout(()=>{
      if(flyout?.button===button&&!flyout.panel.matches(':focus-within'))closeFlyout()
    },205)
  }
  button.onpointerenter=(e: PointerEvent)=>{
    clear()
    if(e.pointerType==='mouse'&&!matchMedia('(max-width:680px)').matches)timer=setTimeout(()=>{
      // A passing pointer must not detach a keyboard-focused sibling panel.
      if(!matchMedia('(max-width:680px)').matches&&!flyout?.panel.contains(document.activeElement))open(false)
    },145)
  }
  button.onpointerleave=leave
  button.onkeydown=(e: KeyboardEvent)=>{
    if(isIME(e))return
    if(e.key==='ArrowRight'){stop(e);open(true)}
    else if(e.key==='ArrowLeft'&&flyout?.button===button){stop(e);closeFlyout(true)}
  }
  return button
}
export function menuKeys(root: HTMLElement, active=false): void {
  const controls=()=>$$(MENU_ITEM_SEL,root).filter((x: HTMLElement)=>isFocusableVisible(x))
  if(active)controls()[0]?.classList.add('current')
  // A Tab stop owns Enter. Never invoke a previous search hit or an item
  // from a subpanel that has since been hidden.
  root.addEventListener('focusin',(e: FocusEvent)=>{
    if(e.target instanceof Element&&e.target.closest('button'))$('.current',root)?.classList.remove('current')
  })
  root.addEventListener('pointerover',(event: PointerEvent)=>{
    // Enter in a search field uses its current result, even if the pointer moves.
    if(root.contains(document.activeElement)&&document.activeElement?.matches('input,[contenteditable]'))return
    if(event.pointerType!=='touch'&&event.target instanceof Element&&event.target.closest('.item'))$('.current',root)?.classList.remove('current')
  })
  root.addEventListener('keydown',(event: KeyboardEvent)=>{
    if(root.classList.contains('submenu-inline'))return
    const target=event.target instanceof Element?event.target:null
    if(isIME(event)||event.defaultPrevented||target?.matches('.picker,textarea,input[type=date],input[type=number]'))return
    const inInput=!!target?.matches('input,[contenteditable=true],[contenteditable=plaintext-only]')
    const items=controls()
    if(!items.length)return
    const last=$('.current',root)
    if(event.key==='ArrowRight'&&last?.matches('.submenu-trigger')&&items.includes(last)){
      if(!inInput||!(event.target as HTMLInputElement).value){
        stop(event)
        last.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:false,cancelable:true}))
        return
      }
    }
    if(!['ArrowUp','ArrowDown','Enter'].includes(event.key)&&!( !inInput && ['Home','End'].includes(event.key) ))return
    if(event.key==='Enter'){
      const focusedItem=!inInput?target?.closest<HTMLElement>('.item')||null:null
      const chosen=last&&items.includes(last)?last:(focusedItem&&items.includes(focusedItem)?focusedItem:null)
      if(chosen){stop(event);chosen.click()}
      return
    }
    stop(event)
    last?.classList.remove('current')
    const itemTarget=last||target?.closest<HTMLElement>('.item')||null
    const idx=itemTarget?items.indexOf(itemTarget):-1
    const nextIdx=event.key==='Home'?0:event.key==='End'?items.length-1:idx===-1?(event.key==='ArrowDown'?0:items.length-1):(idx+(event.key==='ArrowDown'?1:items.length-1))%items.length
    const current=items[nextIdx]
    if(!inInput)current.focus({preventScroll:true})
    current.classList.add('current');current.scrollIntoView({block:'nearest'})
  })
}
export const isModal=(): boolean => !!$('#dialog')?.firstChild
// Dialogs may be removed directly on session end or while swapping a view.
// Release their panel locks and close handlers once, including any child prompts.
function pruneModals(end=false): void {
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
export function closeModal(replacing?: unknown): void {
  const isReplacing=replacing===true
  pruneModals()
  const host=$('#dialog')
  if(!host)return
  dismiss(isReplacing?'replace':'close')
  const top=modalStack.pop()
  if(!top){
    if(host.firstChild)retire(host,'modal')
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
    else retire(host,'modal')
    if(!isReplacing)restoreFocus(top.initialFocus,top.initialFocusHint)
  }
  top.afterModal?.()
}
// The backdrop can disappear between presses. Match the position, not the
// target: the second event can land on an SVG inside the newly exposed button.
let pointerKind='mouse'
let lastOutside:{x:number,y:number,kind:string,until:number,down:boolean,fading:boolean,blocked:boolean}|null=null
function rememberOutside(e: MouseEvent | PointerEvent): void {
  if(e.detail&&e.button===0)lastOutside={x:e.clientX,y:e.clientY,kind:('pointerType' in e&&e.pointerType)||pointerKind,
    until:performance.now()+320,down:false,fading:false,blocked:false}
}
function repeatsOutside(e: MouseEvent | PointerEvent): boolean {
  const g=lastOutside
  if(!g)return false
  const down=e.type==='pointerdown'
  const touch=g.kind==='touch'
  if(hasPop()||isModal()||e.button!==0||(!down&&!e.detail)||(('pointerType' in e&&e.pointerType)||pointerKind)!==g.kind||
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
export function onBackdrop(layer: Element, close: () => void): void {
  let pressed=false
  layer.addEventListener('pointerdown',(e: Event)=>{
    pressed=e.target===layer
    if(pressed)stop(e)
  },true)
  layer.addEventListener('pointercancel',()=>{pressed=false})
  layer.addEventListener('click',(e: Event)=>{
    if(pressed&&e.target===layer){
      stop(e)
      if(layer.parentElement===$('#dialog')&&e instanceof MouseEvent)rememberOutside(e)
      close()
    }
    pressed=false
  })
}
export function modal(children: ChildNodeInput, opts: ModalOptions = {}): ModalElement {
  pruneModals()
  if(!modalStack.length&&window.matchMedia?.('(max-width:760px)').matches)
    document.dispatchEvent(new Event('ink:modal-open'))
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
  const savedFocus=stack&&topBefore
    ?(currentAction&&topBefore.box.contains(currentAction)?currentAction:topBefore.box.contains(document.activeElement)?document.activeElement:topBefore.box)
    :(inheritedFocus&&!$('#dialog')?.contains(inheritedFocus)?inheritedFocus:document.activeElement)
  const savedHint=stack
    ?captureFocusHint(savedFocus)
    :(inheritedFocus&&savedFocus===inheritedFocus?inheritedHint:captureFocusHint(savedFocus))
  const box: ModalElement = h('div',{class:'modal '+(opts.cls||''),role:'dialog','aria-modal':'true','aria-label':opts.title||L('工作区','Workspace'),tabindex:-1},children)
  if(opts.width)box.style.width=opts.width+'px'
  const dim=div('dim',box)
  // Ignore queued activation from a retired dialog or one covered by a new prompt.
  const live=()=>box.parentElement===dim&&dim.isConnected&&dim.parentElement===$('#dialog')&&modalStack.at(-1)?.box===box
  for(const event of ['click','keydown','submit','change','drop'])box.addEventListener(event,(e: Event)=>{
    if(!live()||(e.target instanceof Element&&e.target.closest('[inert]'))){e.preventDefault();e.stopImmediatePropagation()}
  },true)
  for(const event of ['focusin','change'])box.addEventListener(event,(e: Event)=>{
    const fieldEl=e.target
    if(fieldEl instanceof HTMLElement&&fieldEl.matches('.picker')&&'value' in fieldEl)pickerValues.set(fieldEl,String((fieldEl as PickerElement).value))
  })
  if(stack)dim.style.zIndex=String(50+modalStack.length)
  if(!opts.strict)onBackdrop(dim,()=>{if(live())closeModal()})
  cancelRetired('modal')
  // A checkbox in a stacked scope confirmation does not summon the keyboard.
  const fields=stack&&opts.focus===false?'input:not([type="checkbox"]),textarea':'input,textarea'
  if(!opts.strict&&!opts.focus&&!opts.cls&&!box.querySelector(fields)){
    box.reposition=()=>bindSheet(box,()=>{if(live())closeModal()})
    box.reposition()
  }
  const dialogHost=$('#dialog')
  if(stack&&topBefore){
    topBefore.dim.inert=true
    topBefore.dim.setAttribute('aria-hidden','true')
    dialogHost?.append(dim)
  }else{
    dialogHost?.replaceChildren(dim)
  }
  const release=lockPanel(box)
  const observer=new MutationObserver(()=>pruneModals())
  for(const node of [dim,dim.parentElement,document.body])if(node)observer.observe(node,{childList:true})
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
  const dest: HTMLElement = opts.focus===false?box:opts.focus===true?$('input,textarea',box)||box:opts.focus||$('input,textarea',box)||box
  focusSoon(dest,opts.select)
  if(opts.arrows)menuKeys(box,opts.active)
  return box
}
export const modalHead=(title: ChildNodeInput): UIElement => div('modal-head',h('h2','',title),grow(),ib('x',L('关闭','Close'),()=>closeModal()))
export function confirmAction(title: string, body: ChildNodeInput, run: () => unknown, ok: string = L('确认','Confirm'), danger = false, cancel: (() => unknown) | null = null): void {
  const parent=modalStack.at(-1),picker=document.activeElement as PickerElement | HTMLInputElement | null
  const previous=currentAction||!picker?undefined:pickerValues.get(picker)
  const restoreChoice=()=>{
    if(previous!==undefined&&picker&&parent?.box.contains(picker)){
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
      const raw=run()
      let task=raw&&typeof raw==='object'?(raw as CatchableTask):null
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
      if(task?.catch)task.catch((error: unknown)=>{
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
function textDialog(title:string,initial:string,submit:(value:string)=>void,placeholder:string,multiline:boolean){
  const field: UIElement = multiline?h('textarea',{class:'input',value:initial,rows:5,placeholder}):input(initial,placeholder)
  const go=()=>submit(field.value||'')
  field.addEventListener('keydown',(e: KeyboardEvent)=>{if(!isIME(e)&&e.key==='Enter'&&(!multiline||e.metaKey||e.ctrlKey)){stop(e);go()}})
  modal([modalHead(title),div('modal-body',field),div('modal-foot',btn(null,L('取消','Cancel'),()=>closeModal(),'btn border'),btn(null,L('完成','Done'),go,'btn primary'))],{width:420,title,select:true,stack:true})
}
export function promptText(title: string, initial: string, onSave: (value: string) => unknown, placeholder = '', multiline = false): void {
  textDialog(title,initial,v=>{
    closeModal()
    const result=onSave(v)
    const task=result&&typeof result==='object'?(result as CatchableTask):null
    if(task?.catch)task.catch(fail)
  },placeholder,multiline)
}
// Editable drafts stay available for copying or retrying after a peer change.
// A handler that opens another dialog must never close that new dialog.
export function promptEdit(title:string,initial:string,apply:(value:string)=>boolean,placeholder='',multiline=false){
  textDialog(title,initial,v=>{
    const active=modalStack.at(-1)
    if(active&&apply(v)&&modalStack.at(-1)===active)closeModal()
  },placeholder,multiline)
}
export function focusSoon(e: HTMLElement | null | undefined, select = false): void {
  if(!e)return
  queueMicrotask(()=>{
    // A closing popover can still be connected for its exit animation.
    if(!e.isConnected||('disabled' in e&&Boolean((e as {disabled?: boolean}).disabled))||e.closest('[inert],.leaving,[aria-hidden=true]'))return
    e.focus({preventScroll:true})
    if(select&&'select' in e&&typeof (e as HTMLInputElement).select==='function')(e as HTMLInputElement).select()
  })
}
let toastTimer: ReturnType<typeof setTimeout> | undefined
export function toast(text: ChildNodeInput, action?: ChildNodeInput, fn?: (() => unknown) | null, duration = 3200): void {
  clearTimeout(toastTimer)
  const root=$('#toast')
  if(!root)return
  const close=()=>{retire(root,'toast');clearTimeout(toastTimer)}
  root.replaceChildren(div('toast',span('',text),action&&btn(null,action,()=>{close();fn?.()},'btn toast-link'),ib('x',L('关闭','Close'),close,'',15)))
  cancelRetired('toast');reveal(root.firstElementChild,0,8)
  toastTimer=setTimeout(close,duration)
}
export function fail(err: unknown): void {
  const e=err&&typeof err==='object'?(err as {name?: unknown; message?: unknown}):null
  if(e?.name!=='AbortError')toast(e?.name==='QuotaExceededError'?L('浏览器存储空间不足，请导出备份。','Storage is full. Please export a backup.'):(typeof e?.message==='string'&&e.message)||String(err),null,null,6500)
}
export function download(blob: Blob | MediaSource | string, name: string, signal?: AbortSignal): void {
  if(signal?.aborted)return
  const url=typeof blob==='string'?blob:URL.createObjectURL(blob)
  const a=h('a',{href:url,download:name.replace(/[\\/:*?"<>|]/g,'-').slice(0,160),rel:'noopener noreferrer'})
  if(typeof blob!=='string'){
    const release=()=>{
      clearTimeout(timer)
      signal?.removeEventListener('abort',release)
      URL.revokeObjectURL(url)
    }
    const timer=setTimeout(release,60000)
    signal?.addEventListener('abort',release,{once:true})
  }
  document.body.append(a)
  try{a.click()}finally{a.remove()}
}
export function fileInput(accept?: string | null, multiple = false, directory = false, finish?: (files: File[]) => void): UIInputElement {
  const el=h('input',{type:'file',accept:accept??null,multiple,hidden:true,webkitdirectory:directory?'':null})
  let active=true
  const done=(files: File[])=>{
    if(!active)return
    active=false
    el.remove()
    finish?.(files)
  }
  el.onchange=()=>done([...(el.files||[])]);el.oncancel=()=>done([])
  return el
}
export function pickFiles(accept?: string | null, multiple = false, directory = false): Promise<File[]> {
  return new Promise(resolve=>{
    const el=fileInput(accept,multiple,directory,resolve)
    document.body.append(el)
    el.click()
  })
}
export async function copyText(text: string): Promise<void> {
  try{await navigator.clipboard.writeText(text)}
  catch{
    const tmp=h('textarea',{style:{position:'fixed',top:'-500px'},value:text}),last=document.activeElement
    document.body.append(tmp);tmp.focus();tmp.select?.()
    const ok=document.execCommand('copy')
    tmp.remove();(last as HTMLElement | null)?.focus({preventScroll:true})
    if(!ok){promptText(L('复制内容','Copy'),text,()=>{});return}
  }
  toast(L('已复制','Copied'))
}
export function dragResize(event: PointerEvent | MouseEvent, update: (dx: number, dy: number, e: PointerEvent) => unknown, done?: ((e: PointerEvent | Record<string, never>) => unknown) | null, rollback?: () => void): () => void {
  stop(event)
  const x=event.clientX,y=event.clientY,id='pointerId' in event?event.pointerId:undefined
  const handle=event.currentTarget instanceof Element?event.currentTarget:null
  const ctrl=new AbortController()
  const options={signal:ctrl.signal,capture:true}
  const matches=(e: {pointerId?: number})=>id==null||e.pointerId==null||e.pointerId===id
  let lastX=x,lastY=y,moved=false
  const move=(e:PointerEvent)=>{
    if(!matches(e)||ctrl.signal.aborted)return
    if(handle&&!handle.isConnected)return abort()
    if(e.clientX===lastX&&e.clientY===lastY)return
    if(!moved){moved=true;document.body.classList.add('resizing')}
    lastX=e.clientX;lastY=e.clientY
    update(lastX-x,lastY-y,e)
  }
  const finish=(e?:PointerEvent)=>{
    if(ctrl.signal.aborted)return
    ctrl.abort()
    document.body.classList.remove('resizing')
    if(e)done?.(e)
    else rollback?.()
  }
  const abort=()=>finish()
  window.addEventListener('pointermove',move,options)
  // Browsers can coalesce the last move. The release is authoritative, and
  // an update may itself abort if permissions or the active view changed.
  window.addEventListener('pointerup',e=>{
    if(!matches(e))return
    move(e)
    finish(e)
  },options)
  window.addEventListener('pointercancel',e=>{if(matches(e))abort()},options)
  window.addEventListener('lostpointercapture',e=>{if(matches(e)&&e.target===handle)abort()},options)
  window.addEventListener('blur',abort,{signal:ctrl.signal})
  window.addEventListener('pointerdown',abort,options)
  window.addEventListener('bl:end',abort,options)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)abort()},options)
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();abort()}
  },options)
  return abort
}
export function prettyTime(stamp: number | string | Date | null | undefined, clock = false): string {
  if(!stamp)return ''
  const d=new Date(stamp)
  return d.toLocaleDateString(L('zh-CN','en-US'),{month:'short',day:'numeric',year:d.getFullYear()!==new Date().getFullYear()?'numeric':undefined,...clock?{hour:'2-digit',minute:'2-digit'}:{}})
}
export function sizeText(n: number): string {
  if(!Number.isFinite(n)||n<=0)return '0 B'
  if(n<1024)return Math.round(n)+' B'
  const unit=Math.min(4,Math.floor(Math.log(n)/Math.log(1024)))
  return (n/1024**unit).toFixed(unit>2?2:1)+' '+['B','KiB','MiB','GiB','TiB'][unit]
}
let tipTimer: ReturnType<typeof setTimeout> | undefined,tipNode: HTMLElement | null = null
function hideTip(): void {
  clearTimeout(tipTimer)
  const t=$('#tooltip')
  if(t&&!t.hidden)t.hidden=true
  tipNode=null
}
// While a candidate window is open, navigation/commit keys belong to the IME.
// Some engines send the commit Enter after compositionend with only code 229.
let imeTarget:EventTarget|null=null,imeId=0
export const isComposingInput=(target?:EventTarget|null): boolean => !!imeTarget&&(!target||imeTarget===target)
export const inputSession=(target:EventTarget|null): number => isComposingInput(target)?imeId:0
export function bindComposition(root:Window): void {
  let watcher:MutationObserver|undefined
  let sawPreedit=false
  const finish=(target:EventTarget|null,recovered=true)=>{
    if(!target||target!==imeTarget)return
    imeTarget=null
    sawPreedit=false
    watcher?.disconnect()
    watcher=undefined
    if(recovered&&(target as Node).isConnected)target.dispatchEvent(new Event('ink:composition-recovered'))
    root.dispatchEvent(new Event('ink:composition-finished'))
  }
  root.addEventListener('compositionstart',e=>{
    finish(imeTarget)
    imeTarget=e.target
    imeId++
    // A navigation or a closing overlay can detach an editor without firing
    // compositionend or blur. Watch only its ancestors while the IME is active.
    const field=e.target as Node | null
    if(field?.isConnected){
      watcher=new MutationObserver(()=>{if(!field.isConnected)finish(field)})
      for(let node=field.parentNode;node;node=node.parentNode)watcher.observe(node,{childList:true})
    }
  },true)
  for(const name of ['compositionend','focusout']){
    root.addEventListener(name,e=>finish(e.target,name!=='compositionend'),true)
  }
  // Some IMEs close their candidate window without delivering compositionend.
  // A plain edit in the same field is authoritative. Final composition input
  // can lack isComposing, so leave its composition-specific types alone.
  const input=(e:InputEvent)=>{
    if(!imeTarget||e.target!==imeTarget)return
    if(e.isComposing||/composition/i.test(e.inputType)){
      if(e.isTrusted&&e.isComposing)sawPreedit=true
    }else if(e.inputType)finish(e.target)
  }
  root.addEventListener('beforeinput',input,true)
  root.addEventListener('input',e=>input(e as InputEvent),true)
  root.addEventListener('keydown',e=>{
    // A real keyboard can go straight from an IME edit to Enter or Backspace
    // without a plain beforeinput. Recover before the block command runs.
    if(sawPreedit&&e.isTrusted&&e.isComposing===false&&e.keyCode&&e.keyCode!==229&&
       !['Shift','Alt','Control','Meta','Dead','Process','Unidentified'].includes(e.key))finish(e.target)
    if(!(e.isComposing||e.keyCode===229||isComposingInput(e.target)))return
    const target=e.target&&typeof e.target==='object'?(e.target as {closest?: (sel: string) => unknown}):null
    if(!target?.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]'))return
    // Suppress app shortcuts, keeping the browser's native composition intact.
    e.stopPropagation()
  },true)
}
// Escape restores focus to the opener. Keep that focus for keyboard users,
// but let a real pointer movement transfer the visible grip to another
// table, row or pane. No per-row listeners or pointer-time layout reads.
function bindGripInput(): void {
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
// Chromium can invalidate a whole article on a hover change even when the
// relational hover rule belongs to a different panel. Keep the same scopes,
// but only change a flag when the pointer crosses a scope boundary.
function bindControlScopes(){
  const active=new Map<string,Element>()
  function set(key:string,node:Element|null|undefined){
    const old=active.get(key)
    if(node===old)return
    old?.removeAttribute(key)
    if(node){
      node.setAttribute(key,'')
      active.set(key,node)
    }else active.delete(key)
  }
  function clear(){
    for(const [key,node] of active)node.removeAttribute(key)
    active.clear()
  }
  const signal=new AbortController()
  window.addEventListener('pointerover',event=>{
    if(event.pointerType==='touch'||!(event.target instanceof Element))return clear()
    const node=event.target
    const block=node.closest('.block')
    const part=block||node.closest('.cover,.page-header')
    const row=node.closest('.db-row,.record-list,.record-card,.record-calendar')
    set('data-over-content',part?.closest('.doc'))
    set('data-over-row',row?.closest('.database'))
    set('data-over-child',block?.parentElement?.closest('.block'))
    set('data-over-grid',node.closest('.simple-table,.db-canvas')?.closest('.block'))
    set('data-over-item',node.closest('.side-page,.bl-skill-option')?.closest('.side-list,.bl-skill-menu'))
  },{capture:true,passive:true,signal:signal.signal})
  window.addEventListener('pointerout',event=>{
    if(!event.relatedTarget)clear()
  },{capture:true,passive:true,signal:signal.signal})
  window.addEventListener('bl:end',()=>{signal.abort();clear()},{once:true})
}
export function initUI(): void {
  startSkin()
  bindComposition(window)
  bindGripInput()
  bindControlScopes()
  window.addEventListener('bl:end',()=>pruneModals(true))
  initMotion(pref)
  preferences()
  matchMedia('(prefers-color-scheme:dark)').addEventListener('change',preferences)
  window.addEventListener('resize',()=>{
    if(isModal())(modalStack.at(-1)?.box||$('#dialog .modal'))?.reposition?.()
    if(hasPop())$('#pop')?.firstElementChild?.reposition?.()
  })
  // Close on click, after the whole gesture has landed on the backdrop.
  // Catch higher floating controls too, before document selection/drag handlers.
  const outsideMenu=(e: Event)=>hasPop()&&!(e.target instanceof Element&&e.target.closest('#pop .popover,#pop .submenu-sheet-backdrop,.pick-layer'))
  // Tab can leave a block action menu without triggering a pointer event.
  // Its desktop flyout is a sibling of the main panel under #pop.
  window.addEventListener('focusin',e=>{
    if(e.target instanceof Element&&outsideMenu(e)&&$('#pop > .block-menu'))dismiss('outside')
  },true)
  window.addEventListener('pointerdown',e=>{
    hideTip()
    pointerKind=e.pointerType||'mouse'
    if(repeatsOutside(e)){stop(e);return}
    if(e.target instanceof Element&&e.target.closest('.pick-layer'))return
    if(outsideMenu(e)){stop(e);return}
    if(flyout&&e.target instanceof Node&&!flyout.button.contains(e.target)&&!flyout.layer.contains(e.target))closeFlyout()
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
    if(hasPop()&&anchor instanceof Element&&e.target instanceof Element&&e.target.contains(anchor)&&!e.target.closest('#pop'))$('#pop')?.firstElementChild?.reposition?.()
  },true)
  document.addEventListener('pointerover',e=>{
    const target=e.target instanceof Element?e.target.closest<HTMLElement>('[data-tip]'):null
    if(target===tipNode)return
    hideTip()
    if(!target||e.pointerType==='touch'||!target.dataset.tip)return
    tipNode=target
    tipTimer=setTimeout(()=>{
      if(!target.isConnected||!target.dataset.tip)return
      const t=$('#tooltip')
      if(!t)return
      const [txt,key]=target.dataset.tip.split('\n')
      t.replaceChildren(span('',txt));if(key)t.append(span('tip-key',key))
      t.hidden=false
      const rect=pos(target),b=pos(t)
      t.style.left=clamp(rect.left+(rect.width-b.width)/2,5,innerWidth-b.width-5)+'px'
      const above=(target.classList.contains('page-emoji')&&rect.top-b.height-7>=5)||rect.bottom+b.height+9>innerHeight
      t.style.top=clamp(above?rect.top-b.height-7:rect.bottom+6,5,Math.max(5,innerHeight-b.height-5))+'px'
    },540)
  })
  document.addEventListener('pointerout',e=>{if(tipNode&&(!(e.relatedTarget instanceof Node)||!tipNode.contains(e.relatedTarget)))hideTip()})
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
