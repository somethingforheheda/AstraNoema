import {inlineMarkup, markdownCells} from './markdown-inline.js'
import {S,title,viewOwner} from './state.js'
import {block,escapeText,safeURL,colors,markdownFence,trashed} from './model.js'
import {$,$$,h,div,span,btn,ib,icon,item,input,grow,pos,pop,dismiss,tip,L,pref,preferences,stop,toast,copyText,inputSession,isComposingInput} from './ui.js'
import type {Block,Page} from './types.js'
import type {ElementProps,PosTarget,UIElement} from './ui.js'

export interface EditorMark {
  page: string
  bid: string
  peek: boolean
  descriptionDb?: string
  cell?: {coord: string; rows: number; cols: number}
  previous: string | undefined
  next: string | undefined
  anchor: number
  focus: number
  anchorRight: boolean
  focusRight: boolean
  text: string | undefined
}

export interface TypingMarks {
  before: EditorMark
  after: EditorMark
  session: number
}

export interface ColorListOptions {
  fg?: string | null
  bg?: string | null
  reset?: string
  format?: boolean
}

const basicTags=new Set(['B','I','STRONG','EM','S','DEL','STRIKE','U','CODE','MARK','BR','SUB','SUP','KBD'])
const allowed=new Set([...basicTags,'A','SPAN','FONT'])
const skip=new Set(['SCRIPT','STYLE','META','FORM','BUTTON','OBJECT','SVG','IFRAME','TEMPLATE','LINK','HEAD','IMG','VIDEO','MATH','NOSCRIPT'])
export function cleanHTML(html?: string | null): string {
  if(!html||html==='<br>')return ''
  const template=document.createElement('template')
  template.innerHTML=String(html)
  const out=document.createElement('div')
  function visit(node: Node, parent: HTMLElement, depth=0): void {
    if(depth>50)return
    if(node.nodeType===3){parent.append(document.createTextNode((node as Text).data));return}
    if(node.nodeType!==1)return
    const src=node as HTMLElement
    if(skip.has(src.tagName))return
    const name=src.tagName
    const separate=['P','DIV','LI','TR','H1','H2','H3','BLOCKQUOTE'].includes(name)
    if(separate&&parent.childNodes.length&&parent.lastChild?.nodeName!=='BR')parent.append(h('br'))
    let dst=parent
    if(allowed.has(name)){
      const el=document.createElement(name==='FONT'?'span':name.toLowerCase())
      if(name==='A'){
        let href=src.getAttribute('href')||''
        const local=/^#\/[a-zA-Z0-9_-]+(?:\?[\w=.&%-]*)?$/.test(href)
        if(!local&&/^https?:/i.test(href))href=safeURL(href)
        else if(!local)href=''
        if(href){
          const anchorEl=el as HTMLAnchorElement
          anchorEl.setAttribute('href',href)
          if(local){anchorEl.className='mention';anchorEl.dataset.ref=href.slice(2).split('?')[0]}
          else{anchorEl.target='_blank';anchorEl.rel='noopener noreferrer'}
        }
      }
      const style=src.hasAttribute('style')?src.style:undefined
      const color=src.getAttribute('color')||style?.color||''
      const bg=style?.backgroundColor||''
      const safeColor=(v: string): boolean => /^(?:#[0-9a-fA-F]{3,8}|rgba?\([\d., %]+\)|var\(--t?-[a-z]+\))$/.test(v)
      if(safeColor(color))el.style.color=color
      if(safeColor(bg))el.style.backgroundColor=bg
      if(style&&['bold','600','700','800','900'].includes(style.fontWeight))el.style.fontWeight='bold'
      if(style?.fontStyle==='italic')el.style.fontStyle='italic'
      if(style&&['underline','line-through'].includes(style.textDecorationLine))el.style.textDecorationLine=style.textDecorationLine
      if(S.team&&name==='SPAN'&&src.dataset.blEquation==='1'){
        el.dataset.blEquation='1';el.setAttribute('contenteditable','false')
        el.textContent=src.textContent
        parent.append(el)
        return
      }
      const blPrivate=src.dataset.blPrivate||''
      if(S.team&&name==='SPAN'&&/^\d+$/.test(blPrivate)){
        el.dataset.blPrivate=blPrivate;el.setAttribute('contenteditable','false')
      }
      const person=src.dataset.person||''
      if(S.team&&name==='SPAN'&&/^[a-f0-9]{24}$/.test(person)){
        el.dataset.person=person;el.className='bl-user-mention';el.setAttribute('contenteditable','false')
      }
      const mark=src.dataset.mark||''
      if(name==='SPAN'&&mark&&colors.includes(mark)){
        el.dataset.mark=mark;el.className='color-'+mark+' '+(src.classList.contains('bg-mark')?'bg-mark':'fg-mark')
      }
      if(name==='BR'||name!=='SPAN'&&name!=='FONT'||el.attributes.length){
        parent.append(el);dst=el
      }
    }
    for(const child of src.childNodes)visit(child,dst,depth+1)
  }
  for(const child of template.content.childNodes)visit(child,out)
  const result=out.innerHTML
  return result==='<br>'?'':result
}
// For typing we already have a DOM. Serialize simple formatting and the
// exact marks emitted by the palette. Links, styles, embeds, imports and
// other attributes still pass through the full normalizer.
export function typedHTML(el: HTMLElement): string {
  if(el.childElementCount<32)return cleanHTML(el.innerHTML)
  const chunks:string[]=[]
  function read(parent:Node,depth:number):boolean{
    for(let n=parent.firstChild;n;n=n.nextSibling){
      if(depth>50)return false
      if(n.nodeType===3){
        const data=(n as Text).data
        if(/[\r\0]/.test(data))return false
        chunks.push(/[&<>\u00a0]/.test(data)
          ? data.replace(/&/g,'&amp;').replace(/\u00a0/g,'&nbsp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
          : data)
        continue
      }
      if(n.nodeType!==1)return false
      const tag=n as HTMLElement
      if(tag.namespaceURI!=='http://www.w3.org/1999/xhtml')return false
      if(tag.tagName==='SPAN'){
        const mark=tag.getAttribute('data-mark')
        if(!mark||!colors.includes(mark)||tag.attributes.length!==2)return false
        const mode=tag.className==='color-'+mark+' bg-mark'?'bg-mark':'fg-mark'
        if(tag.className!=='color-'+mark+' '+mode)return false
        chunks.push('<span data-mark="'+mark+'" class="color-'+mark+' '+mode+'">')
        if(!read(tag,depth+1))return false
        chunks.push('</span>')
        continue
      }
      if(tag.hasAttributes()||!basicTags.has(tag.tagName))return false
      if(tag.tagName==='BR'){
        if(tag.firstChild)return false
        chunks.push('<br>')
        continue
      }
      const name=tag.tagName.toLowerCase()
      chunks.push('<'+name+'>')
      if(!read(tag,depth+1))return false
      chunks.push('</'+name+'>')
    }
    return true
  }
  return read(el,0)?chunks.join(''):cleanHTML(el.innerHTML)
}
export function fillRich<T extends HTMLElement>(el: T, html?: string | null): T {
  el.innerHTML=cleanHTML(html)
  if(S.team&&html?.includes('data-bl-equation'))S.team.paintMath(el)
  for(const link of $$<HTMLAnchorElement>('a[data-ref]',el)){
    const ref=link.dataset.ref
    const dest=ref?S.doc?.pages[ref]:undefined
    if(dest){
      link.textContent=title(dest)
      if(dest.icon)link.dataset.icon=dest.icon
    }
  }
  return el
}
// Hidden page and member labels are projected as numbered spans. Saving
// them under a different block or cell cannot restore the original value.
export function privateRefs(html?:string): string {
  if(!S.team||!html?.includes('data-bl-private'))return ''
  return Array.from(html.matchAll(/<span\b[^>]*\sdata-bl-private="(\d+)"/gi),m=>m[1]).join(',')
}
export function plain(html?: string | null): string {
  const el=document.createElement('div')
  el.innerHTML=cleanHTML(html).replace(/<br\s*\/?>/gi,'\n')
  return el.textContent||''
}
// Local edits, remote paints and clicks must all agree about starter actions.
// A projected mention or an equation can have an empty display label.
export function isBlankStarterPage(page: Page): boolean {
  if(page.db||page.database||page.locked||page.blocks.length!==1)return false
  const b=page.blocks[0]
  if(b.type!=='text'||b.columns||b.media||b.upload||b.page||b.db)return false
  const html=b.html
  return !html||html==='<br>'||html.startsWith('<')&&!/<a\b|data-(?:bl-private|bl-equation|person)\b/i.test(html)&&!plain(html)
}
export function textHTML(text?: string | null): string {
  return escapeText(text??'').replace(/\r?\n/g,'<br>')
}
export function inlineMarkdown(text?: string | null): string {
  const raw=text??''
  // Plain text does not need DOM normalization.
  if(!/[$`*~\[\r\0\u00a0&<>"]/.test(raw))return raw
  return cleanHTML(inlineMarkup(raw))
}
// Markdown copied without the structured clipboard has no account or workspace identity.
export const attachmentURL=(url?: string | null): boolean => /\/api\/assets\/[a-f0-9]{64}(?:[?#]|$)/i.test(url||'')
export function parseMarkdown(source: string, mode: 'markdown'|'paste'|'lines'='markdown'): Block[] {
  const lines=source.replace(/\r\n?/g,'\n').split('\n')
  // TXT imports are literal, including indentation, empty lines and fences.
  if(mode==='lines')return lines.map(line=>block('text',line))
  const keepLines=mode==='paste'&&!lines.some(line=>
    /^\s*(?:#{1,6}\s|[-*+]\s|\[[ xX]\]|\d+[.)]\s|>|`{3,}|~{3,}|(?:-{3,}|\*{3,}|_{3,})\s*$|\|.+\|\s*$|!?\[[^\]]*\]\()/.test(line))
  if(!keepLines&&lines.at(-1)==='')lines.pop()
  const result: Block[]=[]
  let code: {marker: string; lang: string; indent: string; depth: number; lines: string[]} | null = null
  let paragraph: Block | null = null
  let breakChars=0
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    // Only consecutive prose at the same indentation can continue a paragraph.
    const previous: Block | null = paragraph
    paragraph=null
    const marker=markdownFence(line,code?.marker)
    if(code){
      if(marker){result.push(block('code','',{language:code.lang,html:textHTML(code.lines.join('\n')),depth:code.depth}));code=null}
      else code.lines.push(code.indent&&line.startsWith(code.indent)?line.slice(code.indent.length):line)
      continue
    }
    if(marker){
      const indent=line.match(/^\s*/)?.[0]||''
      const depth=Math.min(8,Math.floor(indent.replace(/\t/g,'  ').length/2))
      code={marker,lang:line.trim().slice(marker.length).trim()||'Plain text',indent,depth,lines:[]}
      continue
    }
    if(!keepLines&&!line.trim())continue
    if(/^\s*\|.+\|\s*$/.test(line)&&/^\s*\|[\s:|-]+\|\s*$/.test(lines[i+1]||'')){
      const parse=(rowLine: string): string[] => markdownCells(rowLine).map(x=>inlineMarkdown(x).replaceAll('\n','<br>'))
      const cells=[parse(line)];i++
      while(/^\s*\|.+\|\s*$/.test(lines[i+1]||''))cells.push(parse(lines[++i]))
      const n=Math.max(...cells.map(x=>x.length))
      for(const r of cells)while(r.length<n)r.push('')
      result.push(block('table','',{cells,widths:Array(n).fill(160),header:true}));continue
    }
    const depth=Math.min(8,Math.floor((line.match(/^\s*/)?.[0]||'').replace(/\t/g,'  ').length/2))
    const img=line.trim().match(/^!\[([^\]]*)\]\((https:\/\/\S+)\)$/)
    if(img&&attachmentURL(img[2])){result.push(block('text','',{html:textHTML(img[1]||L('附件不可用','Attachment unavailable')),depth}));continue}
    if(img&&safeURL(img[2])){result.push(block('image','',{media:{name:img[1]||'Image',url:safeURL(img[2]),mime:'image/*'},alt:img[1],depth}));continue}
    let txt=line.trimStart(),type='text',checked=false
    const head=txt.match(/^(#{1,6})\s+/)
    if(head){type='h'+Math.min(3,head[1].length);txt=txt.slice(head[0].length)}
    else if(/^([-*+] )?\[[ xX]\](?!\()/.test(txt)){type='todo';checked=/\[[xX]\]/.test(txt);txt=txt.replace(/^([-*+] )?\[[ xX]\]\s*/,'')}
    else if(/^[-*+]\s/.test(txt)){type='bullet';txt=txt.slice(2)}
    else if(/^\d+[.)]\s/.test(txt)){type='number';txt=txt.replace(/^\d+[.)]\s/,'')}
    else if(/^>\s?/.test(txt)){type='quote';txt=txt.replace(/^>\s?/,'')}
    else if(/^(-{3,}|\*{3,}|_{3,})\s*$/.test(txt)){type='divider';txt=''}
    // A hard break and the same continuation prefix keep a second line in
    // its list item or quote. A nested item without the break stays separate.
    let emoji=''
    if(!keepLines&&['quote','bullet','number','todo'].includes(type)){
      const pad=line.slice(0,line.length-line.trimStart().length)
      const prefix=pad+(type==='quote'?'> ':type==='number'?' '.repeat(line.trimStart().length-txt.length):'  ')
      if(type==='quote'&&txt==='[!NOTE]'&&lines[i+1]?.startsWith(prefix)){
        type='callout'
        txt=lines[++i].slice(prefix.length)
        emoji=txt.match(/^((?:\p{Extended_Pictographic}|\p{Regional_Indicator})\S{0,23}) /u)?.[1]||''
        if(emoji)txt=txt.slice(emoji.length+1)
      }
      const continuations:string[]=[]
      while(txt.endsWith('  ')&&lines[i+1]?.startsWith(prefix)){
        continuations.push(txt.slice(0,-2))
        txt=lines[++i].slice(prefix.length)
      }
      if(continuations.length)txt=continuations.join('\n')+'\n'+txt
    }
    const html=inlineMarkdown(txt).replaceAll('\n','<br>')
    const prose=!keepLines&&type==='text'&&!/^(?:!?\[[^\]]*\]\(.+\)|https?:\/\/\S+)\s*$/i.test(txt)
    if(prose&&previous?.depth===depth){
      if(breakChars&&previous.html)previous.html=previous.html.slice(0,-breakChars)
      previous.html=(previous.html||'')+'<br>'+html
      paragraph=previous
    }else{
      const entry: Block=block(type,'',{html,depth,checked})
      if(emoji)entry.emoji=emoji
      result.push(entry)
      if(prose)paragraph=entry
    }
    // Strip Markdown hard-break markers only if the next line continues this paragraph.
    breakChars=0
    if(prose&&txt.endsWith('  '))breakChars=txt.length-txt.trimEnd().length
    else if(prose&&txt.endsWith('\\')){
      let n=0
      while(txt[txt.length-1-n]==='\\')n++
      breakChars=n%2
    }
  }
  if(code)result.push(block('code','',{language:code.lang,html:textHTML(code.lines.join('\n')),depth:code.depth}))
  return result
}
export function offsetOf(el: Element): number {
  const s=getSelection()
  if(!s||!s.rangeCount||!s.anchorNode||!el.contains(s.anchorNode))return 0
  return pointOffset(el,s.anchorNode,s.anchorOffset)
}
const clusters=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null
// A text diff can land between the components of a flag, skin tone or ZWJ
// emoji. Positions are UTF-16 offsets, as required by Range and Selection.
export function characterBoundary(text: string, point: number, forward=false): number {
  if(point<=0)return 0
  if(point>=text.length)return text.length
  if(text.charCodeAt(point-1)<128&&text.charCodeAt(point)<128&&text[point]!=='\n')return point
  if(clusters){
    const part=clusters.segment(text).containing(point)
    if(part&&part.index!==point)return part.index+(forward?part.segment.length:0)
    return point
  }
  // Older engines: keep surrogate pairs, common combining marks and emoji together.
  for(const match of text.matchAll(/\r\n|\p{Regional_Indicator}{2}|.(?:[\p{Mark}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]|\u200D.)*/gsu)){
    if(match.index>=point)break
    if(match.index+match[0].length>point)return match.index+(forward?match[0].length:0)
  }
  return point
}
export function caret(el: HTMLElement | null | undefined, offset: 'end'|'all'|number|string='end'): void {
  if(!el)return
  el.focus({preventScroll:true})
  const range=document.createRange(),s=getSelection()
  if(!s)return
  range.selectNodeContents(el)
  if(offset==='all'){}
  else if(offset==='end')range.collapse(false)
  else{
    const target=characterBoundary(editorText(el),Number(offset)||0)
    const [node,at]=textPoint(el,target)
    range.setStart(node,at);range.collapse(true)
  }
  s.removeAllRanges();s.addRange(range)
  const r=range.getBoundingClientRect()
  const scroller=el.closest('.scroller')
  if(scroller&&r.height){
    const view=pos(scroller)
    if(r.top<view.top+8)scroller.scrollTop-=view.top+40-r.top
    if(r.bottom>view.bottom-22)scroller.scrollTop+=r.bottom-view.bottom+65
  }
}
// DOM nodes are replaced on undo and navigation. A block ID and two text
// offsets survive formatting changes, including selections made backwards.
// Range.toString() and textContent omit hard line breaks. Use the same
// UTF-16 coordinates for capture, clipping, keyboard navigation and restore.
export function editorText(root: Element): string {
  if(!root.firstElementChild||!root.querySelector('br'))return root.textContent||''
  const parts:string[]=[]
  function read(node: Node): void {
    if(node.nodeType===3)parts.push(node.textContent||'')
    else if(node.nodeName==='BR')parts.push('\n')
    else for(const child of node.childNodes)read(child)
  }
  read(root)
  return parts.join('')
}
// textContent excludes hard breaks. Visit only the element descendants of
// preceding wrappers, without creating a selector result for each one.
function inlineBreaks(parent: Element): number {
  let count=0
  for(let child=parent.firstElementChild;child;child=child.nextElementSibling){
    if(child.nodeName==='BR')count++
    else if(child.firstElementChild)count+=inlineBreaks(child)
  }
  return count
}
export function pointOffset(root: Node, node: Node, offset: number): number {
  const width=(n: Node): number => n.nodeType===3?((n as Text).length??n.textContent?.length??0):n.nodeName==='BR'?1:
    (n.textContent||'').length+(n instanceof Element?inlineBreaks(n):0)
  // A saved selection may predate a normalization that shortened this node.
  const length=node.nodeType===3?width(node):0
  let count=node.nodeType===3?Math.min(Math.max(0,offset),length):0
  // A caret in the final text run leaves only its own suffix to subtract.
  // Read the current tree on every call, including during native composition.
  if(root instanceof Element&&root.ownerDocument&&root.firstElementChild&&
     (node.nodeType===3||node===root&&offset>=root.childNodes.length)){
    let tail: Node=node
    while(tail!==root&&!tail.nextSibling&&tail.parentNode)tail=tail.parentNode
    // A transient comment has its own width as a direct sibling, but it is
    // absent from its parent's textContent. Use the general path in that case.
    if(tail===root&&!root.ownerDocument.createTreeWalker(root,NodeFilter.SHOW_COMMENT).nextNode())
      return (root.textContent||'').length+root.getElementsByTagName('br').length-(length-count)
  }
  if(node.nodeType!==3){
    for(let child=node.firstChild,i=0;child&&i<offset;child=child.nextSibling,i++)count+=width(child)
  }
  for(let cursor: Node | null = node;cursor&&cursor!==root;cursor=cursor.parentNode){
    for(let prev=cursor.previousSibling;prev;prev=prev.previousSibling)count+=width(prev)
  }
  return count
}
function tableCell(el:HTMLElement){
  const coord=el.dataset.coord
  const table=el.closest('table')
  if(coord&&/^\d+-\d+$/.test(coord)&&table&&el.matches('.simple-edit'))
    return {coord,rows:table.rows.length,cols:table.rows[0]?.cells.length??0}
}
export function editorMark(el: EventTarget | Element | null = document.activeElement, withText=false): EditorMark | undefined {
  if(!(el instanceof HTMLElement)||!el.isContentEditable)return
  const cell=withText?tableCell(el):undefined
  const descriptionDb=withText?el.dataset.descriptionDb:undefined
  if(!cell&&!descriptionDb&&!el.matches('.rich[contenteditable],.page-title[contenteditable]'))return
  const area=el.closest<HTMLElement>('[data-doc]')
  const s=getSelection()
  if(!area||!area.dataset.doc||!s?.rangeCount||!s.anchorNode||!s.focusNode||!el.contains(s.anchorNode)||!el.contains(s.focusNode))return
  const anchor=pointOffset(el,s.anchorNode,s.anchorOffset)
  const blockEl=el.closest<HTMLElement>('[data-bid]')
  // Structural undo may remove a whole column group or a divider with its trailing line.
  let previous=blockEl?.previousElementSibling as HTMLElement|null
  let next=blockEl?.nextElementSibling as HTMLElement|null
  if(withText&&blockEl){
    const group=blockEl.closest('.columns')
    if(!previous&&group)previous=group.previousElementSibling as HTMLElement|null
    if(!next&&group)next=group.nextElementSibling as HTMLElement|null
    while(previous&&!previous.querySelector('.rich'))previous=previous.previousElementSibling as HTMLElement|null
    while(next&&!next.querySelector('.rich'))next=next.nextElementSibling as HTMLElement|null
  }
  return {page:area.dataset.doc,bid:blockEl?.dataset.bid||'',peek:!!el.closest('#peek'),cell,descriptionDb,
    previous:previous?.dataset.bid||Array.from(previous?.querySelectorAll<HTMLElement>('[data-bid]')||[]).at(-1)?.dataset.bid,
    next:next?.dataset.bid||next?.querySelector<HTMLElement>('[data-bid]')?.dataset.bid,
    anchor,focus:s.isCollapsed?anchor:pointOffset(el,s.focusNode,s.focusOffset),
    anchorRight:s.anchorNode.nodeType===3&&!s.anchorOffset,focusRight:s.focusNode.nodeType===3&&!s.focusOffset,
    text:withText?editorText(el):undefined}
}
// These marks are local history metadata only. They never include the note
// text or live DOM nodes and are discarded with the associated undo record.
const beforeTyping=new WeakMap<EventTarget,{before:EditorMark;session:number}>()
export function typingMarks(el: EventTarget): TypingMarks | undefined {
  const mark=beforeTyping.get(el)
  beforeTyping.delete(el)
  if(!mark)return
  const {before,session}=mark,after=editorMark(el)
  if(after&&before.page===after.page&&before.bid===after.bid&&before.peek===after.peek)return {before,after,session}
}
function shiftedPoint(before: string | null | undefined, after: string, point: number): number {
  if(before==null||before===after)return Math.min(point,after.length)
  let left=0,right=0
  while(left<before.length&&left<after.length&&before[left]===after[left])left++
  while(right<before.length-left&&right<after.length-left&&before[before.length-1-right]===after[after.length-1-right])right++
  if(point<left)return point
  if(point>=before.length-right)return after.length-(before.length-point)
  return left
}
const isAtomicSpan=(node: Node | null | undefined): boolean =>
  node instanceof HTMLElement&&(node.getAttribute('contenteditable')==='false'||node.dataset.blEquation==='1'||!!node.dataset.person||!!node.dataset.blPrivate)
export function textPoint(root: Node, at: number, right=false): [Node,number] {
  const walk=(parent: Node): [Node,number]|null => {
    for(let i=0;i<parent.childNodes.length;i++){
      const node=parent.childNodes[i]
      if(node.nodeType===3){
        const value=node.textContent||''
        if(at<value.length||(at===value.length&&!right)){
          if(at>0&&/[\uD800-\uDBFF]/.test(value[at-1])&&/[\uDC00-\uDFFF]/.test(value[at]))at--
          return [node,at]
        }
        at-=value.length
      }else if(node.nodeName==='BR'){
        if(at===0)return [parent,i]
        at--
      }else if(node.nodeType===1){
        if(isAtomicSpan(node)){
          const len=(node.textContent||'').length
          if(at<len||(at===len&&!right))return [parent,at===0?i:i+1]
          at-=len
          continue
        }
        const hit=walk(node)
        if(hit)return hit
      }
    }
    return null
  }
  return walk(root)||[root,root.childNodes.length]
}
// A peer editing a different paragraph can rebuild the whole document.
// Table cells and full-page descriptions are local editing surfaces.
// Never send their selection as a collaborator's page-title cursor.
export function rememberFieldCaret(): (()=>void)|undefined {
  const el=document.activeElement
  if(!el?.matches?.('.simple-edit,.db-description'))return
  const mark=editorMark(el,true)
  if(mark?.cell||mark?.descriptionDb)return ()=>{if(!el.isConnected)restoreEditorMark(mark)}
}
export function restoreEditorMark(mark: EditorMark | null | undefined, historyEdit=false): void {
  if(!mark||mark.page!==(mark.peek?S.peekId:S.pageId)||isDetachedEditor())return
  const area=$(mark.peek?'#peek [data-doc]':'#scroll [data-doc]')
  if(area?.dataset.doc!==mark.page)return
  const find=(bid: string | undefined): HTMLElement | null => bid?$('[data-bid="'+CSS.escape(bid)+'"] .rich',area):null
  const el=mark.cell?$('[data-bid="'+CSS.escape(mark.bid)+'"] .simple-edit[data-coord="'+mark.cell.coord+'"]',area)
    :mark.descriptionDb?$('.db-description[data-description-db="'+CSS.escape(mark.descriptionDb)+'"]',area)
    :mark.bid?find(mark.bid):$('.page-title',area)
  if(mark.cell&&el){
    const current=tableCell(el)
    if(!current||current.rows!==mark.cell.rows||current.cols!==mark.cell.cols)return
  }
  if(!el&&historyEdit&&!mark.descriptionDb){
    const prior=find(mark.bid)||find(mark.previous),nearby=prior||find(mark.next)
    if(nearby?.isContentEditable)caret(nearby,prior?'end':0)
    return
  }
  if(!el?.isContentEditable||el.closest('[hidden],[inert],[aria-hidden="true"]'))return
  const after=editorText(el)
  if(mark.cell&&!historyEdit&&after!==mark.text)return
  const anchor=shiftedPoint(mark.text,after,mark.anchor)
  const focus=shiftedPoint(mark.text,after,mark.focus)
  const [start,a]=textPoint(el,characterBoundary(after,anchor,anchor>focus),mark.anchorRight)
  const [end,b]=textPoint(el,characterBoundary(after,focus,focus>anchor),mark.focusRight)
  el.focus({preventScroll:true})
  const sel=getSelection()
  if(!sel)return
  sel.setBaseAndExtent(start,a,end,b)
}
function isDetachedEditor(): unknown {
  return $('#dialog')?.firstElementChild||$('#pop')?.firstElementChild||S.team?.ai?.inChatPage?.()||
    document.activeElement?.closest('.bl-pane,.bl-inline-writer,.bl-prompt,textarea,input,select')
}
export function splitAt(el: HTMLElement): [string,string] {
  const s=getSelection()
  const toHTML=(r: Range): string => {const box=div('');box.append(r.cloneContents());return cleanHTML(box.innerHTML)}
  if(!s||!s.rangeCount||!s.anchorNode||!el.contains(s.anchorNode))return [cleanHTML(el.innerHTML),'']
  const r=s.getRangeAt(0),before=document.createRange(),after=document.createRange()
  before.selectNodeContents(el);after.selectNodeContents(el)
  before.setEnd(r.startContainer,r.startOffset);after.setStart(r.endContainer,r.endOffset)
  return [toHTML(before),toHTML(after)]
}
export function insertRich(html?: string | null): void {
  document.execCommand('insertHTML',false,cleanHTML(html))
}
const backwardRanges=new WeakSet<Range>()
export function saveRange(): Range | null {
  const s=getSelection()
  if(!s?.rangeCount)return null
  const r=s.getRangeAt(0).cloneRange()
  if(!r.collapsed&&s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset)backwardRanges.add(r)
  return r
}
export function restoreRange(range: Range | null | undefined): boolean {
  if(!range?.startContainer?.isConnected)return false
  const s=getSelection()
  if(!s)return false
  s.removeAllRanges();s.addRange(range);return true
}
const inlineToken='a[data-ref],[data-bl-private],[data-person],[data-bl-equation],[contenteditable="false"]'
function isProtectedInline(node: Element): boolean {
  return node.tagName==='A'||isAtomicSpan(node)
}
function isClearableFormat(node: HTMLElement): boolean {
  return !isProtectedInline(node)&&((basicTags.has(node.tagName)&&node.tagName!=='BR')||
    node.tagName==='FONT'||(node.tagName==='SPAN'&&(node.hasAttribute('data-mark')||node.hasAttribute('style'))))
}
function hasInlineContent(node: Node): boolean {
  if(node.nodeType===3)return Boolean((node as Text).data.length)
  if(node.nodeType===1){
    const el=node as Element
    if(el.nodeName==='BR'||isProtectedInline(el))return true
  }
  for(const child of node.childNodes)if(hasInlineContent(child))return true
  return false
}
function outermostMatch(el: HTMLElement, node: Node | null, match: (node: HTMLElement) => boolean): HTMLElement | null {
  let top: HTMLElement | null = null
  for(let cur: Node | null = node?.nodeType===1?node:node?.parentNode??null;cur&&cur!==el;cur=cur.parentNode){
    if(cur instanceof HTMLElement&&match(cur))top=cur
  }
  return top
}
function extractSplitRange(el: HTMLElement, startOff: number, endOff: number, match: (node: HTMLElement) => boolean): {range: Range; frag: DocumentFragment} {
  const point=(at:number,start:boolean):[Node,number]=>{
    const [node,off]=textPoint(el,at,start)
    const ref=(node.nodeType===1?node as Element:node.parentElement)?.closest('a')
    // Lifting a boundary at the start or end of a link prevents extractContents
    // from leaving a focusable, empty clone. Interior text remains selectable.
    if(!ref?.parentNode||!el.contains(ref)||pointOffset(el,ref,start?0:ref.childNodes.length)!==at)return [node,off]
    const index=Array.prototype.indexOf.call(ref.parentNode.childNodes,ref)
    return [ref.parentNode,start?index:index+1]
  }
  const splitAtEdge=(at: number, side: 'start'|'end')=>{
    const [ptNode,ptOff]=point(at,side==='start')
    const top=outermostMatch(el,ptNode,match)
    if(!top)return
    const edge=document.createRange()
    if(side==='end'){
      edge.setStart(ptNode,ptOff)
      edge.setEnd(top,top.childNodes.length)
    }else{
      edge.setStart(top,0)
      edge.setEnd(ptNode,ptOff)
    }
    const piece=edge.extractContents()
    if(hasInlineContent(piece)){
      const sibling=top.cloneNode(false) as HTMLElement
      sibling.append(piece)
      if(side==='end')top.after(sibling)
      else top.before(sibling)
    }
  }
  splitAtEdge(endOff,'end')
  splitAtEdge(startOff,'start')
  const r=document.createRange()
  const [sn,sp]=point(startOff,true)
  const [en,ep]=point(endOff,false)
  r.setStart(sn,sp)
  r.setEnd(en,ep)
  // Both outside pieces now live in siblings. Include the matching wrapper
  // itself, even when one edge is inside another style or an entire link.
  const first=outermostMatch(el,sn,match),last=outermostMatch(el,en,match)
  if(first)r.setStartBefore(first)
  if(last)r.setEndAfter(last)
  return {range:r,frag:r.extractContents()}
}
function selectOffsets(el: HTMLElement, startOff: number, endOff: number, backwards: boolean): void {
  const sel=getSelection()
  if(!sel)return
  const [sn,sp]=textPoint(el,startOff,true)
  const [en,ep]=textPoint(el,endOff,false)
  if(backwards)sel.setBaseAndExtent(en,ep,sn,sp)
  else sel.setBaseAndExtent(sn,sp,en,ep)
}
function isRangeInCode(el: HTMLElement, range: Range | null | undefined): boolean {
  if(!range||range.collapsed||!el.contains(range.commonAncestorContainer))return false
  const anc=range.commonAncestorContainer
  const direct=(anc.nodeType===1?(anc as Element):anc.parentElement)?.closest('code')
  if(direct&&el.contains(direct))return true
  if(anc.nodeType===3)return false
  const walker=document.createTreeWalker(anc,NodeFilter.SHOW_TEXT)
  let found=false,node: Node | null
  while((node=walker.nextNode())){
    const text=node as Text
    if(!text.data.length||!range.intersectsNode(text))continue
    const from=text===range.startContainer?range.startOffset:0
    const to=text===range.endContainer?range.endOffset:text.data.length
    if(from>=to)continue
    found=true
    const code=text.parentElement?.closest('code')
    if(!code||!el.contains(code))return false
  }
  return found
}
// Mentions are re-labelled on every render. Splitting one link at a
// formatting boundary would repeat the full title on the next load.
function formatEdge(el: HTMLElement, node: Node, offset: number, end: boolean): number {
  const at=pointOffset(el,node,offset)
  const token=(node.nodeType===1?node as Element:node.parentElement)?.closest(inlineToken)
  if(!token||!el.contains(token))return at
  const first=pointOffset(el,token,0),last=pointOffset(el,token,token.childNodes.length)
  return at>first&&at<last?(end?last:first):at
}
// Some engines erase unsupported InputEvent names (e.g. formatFontName).
// Keep the command boundary independent of the browser's inputType list.
const formatCommands=new WeakSet<Event>()
export function dispatchFormatInput(el: HTMLElement, inputType: string): void {
  const event=new InputEvent('input',{bubbles:true,inputType})
  formatCommands.add(event)
  el.dispatchEvent(event)
}
export function isFormatInput(e: Event & {readonly inputType?:string}): boolean {
  return formatCommands.has(e)||!!e.inputType?.startsWith('format')
}
function editFormat(el: HTMLElement, range: Range, mode: 'clear'|'code'|'fg-mark'|'bg-mark', wrap?: HTMLElement): void {
  if(range.collapsed||!el.isConnected||!el.isContentEditable||isComposingInput(el)||
      !el.contains(range.commonAncestorContainer)||el.closest('.code-block'))return
  const startOff=formatEdge(el,range.startContainer,range.startOffset,false)
  const endOff=formatEdge(el,range.endContainer,range.endOffset,true)
  if(startOff>=endOff)return
  const backwards=backwardRanges.has(range)
  const match=(n: HTMLElement)=>mode==='clear'?isClearableFormat(n):mode==='code'?n.tagName==='CODE':
    n.tagName==='SPAN'&&n.hasAttribute('data-mark')&&n.classList.contains(mode)&&!isAtomicSpan(n)
  if(wrap?.dataset.mark){
    const anc=range.commonAncestorContainer
    const mark=(anc.nodeType===1?anc as Element:anc.parentElement)?.closest<HTMLElement>('span[data-mark].'+mode)
    if(mark?.dataset.mark===wrap.dataset.mark&&!mark.querySelector('span[data-mark].'+mode))return
  }
  if(mode==='clear'&&!outermostMatch(el,range.commonAncestorContainer,match)&&
     !Array.from(range.cloneContents().querySelectorAll<HTMLElement>('*')).some(n=>match(n)||n.matches('a[style]')))return
  selectOffsets(el,startOff,endOff,backwards)
  const inputType=mode==='clear'?'formatRemove':mode==='code'?'formatFontName':mode==='bg-mark'?'formatBackColor':'formatFontColor'
  if(!el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType}))||
      !el.isConnected||!el.isContentEditable)return
  const before=el.innerHTML
  const {range:target,frag}=extractSplitRange(el,startOff,endOff,match)
  for(const n of Array.from(frag.querySelectorAll<HTMLElement>('*')).reverse()){
    if(n.closest('[contenteditable="false"]'))continue
    if(match(n))n.replaceWith(...n.childNodes)
    else if(mode==='clear'&&n.tagName==='A')n.removeAttribute('style')
    else if((mode==='fg-mark'||mode==='bg-mark')&&n.matches('[style],font[color]')){
      n.style.removeProperty(mode==='bg-mark'?'background-color':'color')
      if(mode==='fg-mark')n.removeAttribute('color')
      if(!n.getAttribute('style'))n.removeAttribute('style')
    }
  }
  if(wrap)wrap.append(frag)
  target.insertNode(wrap||frag)
  for(const n of Array.from(el.querySelectorAll<HTMLElement>('span,b,strong,i,em,u,s,strike,del,code,mark,sub,sup,kbd,font')).reverse()){
    if(!n.closest(inlineToken)&&!hasInlineContent(n))n.remove()
  }
  el.normalize()
  if(wrap?.dataset.mark){
    const after=document.createRange()
    after.setStartAfter(wrap);after.collapse(true)
    restoreRange(after)
    formattingEnd.set(el,wrap)
  }else selectOffsets(el,startOff,endOff,backwards)
  if(el.innerHTML!==before)dispatchFormatInput(el,inputType)
  else beforeTyping.delete(el)
}
export function toggleInlineCode(el: HTMLElement, range: Range | null | undefined): void {
  if(range)editFormat(el,range,'code',isRangeInCode(el,range)?undefined:h('code'))
}
// Chromium can place the next insertion back inside the just-closed inline
// element even when the collapsed range is after it. Only own that one edge.
const formattingEnd=new WeakMap<HTMLElement,HTMLElement>()
function typeAfterFormat(el:HTMLElement,e:InputEvent){
  const mark=formattingEnd.get(el)
  if(!mark)return
  formattingEnd.delete(el)
  const s=getSelection()
  if(!e.cancelable||e.inputType!=='insertText'||!e.data||e.isComposing||!s?.isCollapsed||
     !s.anchorNode||!el.contains(mark)||!el.contains(s.anchorNode))return
  const parent=mark.parentNode
  if(!parent||pointOffset(el,s.anchorNode,s.anchorOffset)!==
      pointOffset(el,parent,Array.prototype.indexOf.call(parent.childNodes,mark)+1))return
  e.preventDefault()
  const text=document.createTextNode(e.data)
  mark.after(text)
  s.collapse(text,text.length)
  el.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:e.data,bubbles:true}))
}
export function wrapRange(el: HTMLElement, range: Range | null | undefined, tag: string, attrs: ElementProps = {}, text?: string | null): void {
  if(!range||!restoreRange(range))return
  const wrap=h(tag,attrs)
  if(attrs['data-mark']){
    editFormat(el,range,wrap.classList.contains('bg-mark')?'bg-mark':'fg-mark',wrap)
    return
  }
  if(text!=null){range.deleteContents();wrap.textContent=text}
  else wrap.append(range.extractContents())
  range.insertNode(wrap)
  range.setStartAfter(wrap);range.collapse(true)
  restoreRange(range)
  if(text!=null&&['strong','s','code','em'].includes(tag))formattingEnd.set(el,wrap)
  el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'format'}))
}
function command(el: HTMLElement, range: Range, name: string, value?: string): void {
  if(!restoreRange(range))return
  if(name==='code'){toggleInlineCode(el,range);return}
  if(name==='removeFormat'){editFormat(el,range,'clear');return}
  document.execCommand(name,false,value)
}
// A format-bar trigger disappears when its popover opens. Only Escape
// should restore the original selection, never a successful command.
function returnToSelection(el: HTMLElement, range: Range, p: Page | undefined, b: Block | undefined): ((reason: string) => void) | undefined {
  const selection=getSelection()
  if(!p||!b||!selection?.rangeCount||range.collapsed)return
  const {anchorNode,anchorOffset,focusNode,focusOffset}=selection
  const backwards=anchorNode===range.endContainer&&anchorOffset===range.endOffset
  const html=el.innerHTML,text=range.toString(),source=b.html,kind=b.type
  return (reason: string)=>{
    const active=document.activeElement
    if(reason!=='escape'||(active!==document.body&&active!==el)||isDetachedEditor())return
    if(!el.isConnected||!el.isContentEditable||el.closest('[hidden],[inert],[aria-hidden="true"]')||
       (S.peekId||S.pageId)!==p.id||S.doc?.pages[p.id]!==p||p.locked||p.trash||!p.blocks.includes(b)||
       b.type!==kind||b.html!==source||el.innerHTML!==html||range.collapsed||
       !el.contains(range.commonAncestorContainer)||range.toString()!==text)return
    const current=getSelection()
    if(!current)return
    const node=current.anchorNode
    const owner=node?.nodeType===1?(node as Element):node?.parentElement
    if(current.rangeCount&&(!current.isCollapsed||owner?.closest('[contenteditable]'))&&
       (node!==anchorNode||current.anchorOffset!==anchorOffset||
        current.focusNode!==focusNode||current.focusOffset!==focusOffset))return
    el.focus({preventScroll:true})
    if(document.activeElement!==el)return
    if(backwards)current.setBaseAndExtent(range.endContainer,range.endOffset,range.startContainer,range.startOffset)
    else restoreRange(range)
  }
}
export function linkPrompt(el: HTMLElement, range: Range | null, anchor?: PosTarget, close?: (reason: string) => void): void {
  if(!range)return
  const docId=el.closest<HTMLElement>('[data-doc]')?.dataset.doc
  const p=docId?S.doc?.pages[docId]:undefined
  const bid=el.closest<HTMLElement>('[data-bid]')?.dataset.bid
  const block=p?.blocks.find(x=>x.id===bid)
  if(!anchor&&!close)close=returnToSelection(el,range,p,block)
  const selected=range.toString(),r=anchor||pos(range)
  const startNode=range.startContainer
  const old=(startNode.nodeType===1?(startNode as Element):startNode.parentElement)?.closest('a')||null
  // Range objects are live: replacing the article collapses a saved range
  // into its old parent. Recreate it only over exactly the original markup.
  const ownsView=viewOwner(),peek=!!el.closest('#peek'),markup=el.innerHTML
  const source=block?.html,kind=block?.type,cell=tableCell(el),cells=cell?JSON.stringify(block?.cells):undefined
  const linkIndex=old?[...el.querySelectorAll('a')].indexOf(old):-1
  const start=pointOffset(el,range.startContainer,range.startOffset)
  const end=pointOffset(el,range.endContainer,range.endOffset)
  const right=range.startContainer.nodeType===3&&!range.startOffset
  const resolve=()=>{
    const doc=S.doc,page=docId?doc?.pages[docId]:undefined,b=page?.blocks.find(x=>x.id===bid)
    if(!ownsView()||!doc||!page||!b||!bid||!docId||page.locked||trashed(doc,page)||
       S.team&&!S.team.canEdit(page)||b.type!==kind||b.html!==source||cell&&JSON.stringify(b.cells)!==cells)return
    const area=$(peek?'#peek [data-doc]':'#scroll [data-doc]')
    if(area?.dataset.doc!==docId)return
    const selector=cell?'.simple-edit[data-coord="'+cell.coord+'"]':'.rich'
    const host=$('[data-bid="'+CSS.escape(bid)+'"] '+selector,area)
    if(!host?.isContentEditable||host.innerHTML!==markup||host.closest('[hidden],[inert],[aria-hidden=true]'))return
    const link=linkIndex>=0?host.querySelectorAll('a')[linkIndex]:undefined
    if(old&&!link)return
    const current=document.createRange()
    if(link)current.selectNodeContents(link)
    else{
      current.setStart(...textPoint(host,start,right))
      current.setEnd(...textPoint(host,end))
      if(current.toString()!==selected)return
    }
    return {host,link,current}
  }
  const changed=()=>toast(L('选区或权限已变化，请重新选择文字。','The selection or its permissions changed. Select the text again.'))
  const save=()=>{
    const url=safeURL(urlInput.value)
    if(!url)return toast(L('请输入有效网址','Enter a valid URL'))
    const live=resolve()
    if(!live)return changed()
    const {host,link,current}=live
    dismiss()
    if(link){
      link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=textField.value||url
      host.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'format'}))
    }else wrapRange(host,current,'a',{href:url,target:'_blank',rel:'noopener noreferrer'},textField.value||url)
    host.focus()
  }
  const textField=input(selected||old?.textContent||'',L('显示文字','Text'))
  const urlInput=input(old?.getAttribute('href')||'',L('粘贴网址','Paste link'),null,{onkeydown:e=>{if(e.key==='Enter'){stop(e);save()}}})
  pop(r,[div('pad stack',textField,urlInput,div('row',old&&btn('unlink',L('移除链接','Unlink'),()=>{
    const live=resolve()
    if(!live?.link)return changed()
    dismiss();live.link.replaceWith(...live.link.childNodes)
    live.host.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'format'}))
  },'btn small'),grow(),btn('link',L('完成','Done'),save,'btn primary')))],{focus:urlInput,width:310,close})
}
export function colorList(callback: (color: string, background: boolean) => unknown, {fg,bg,reset=L('默认颜色','Default color'),format=false}: ColorListOptions = {}): UIElement {
  const names=L(['灰色','棕色','橙色','黄色','绿色','蓝色','紫色','粉色','红色'],
    ['Gray','Brown','Orange','Yellow','Green','Blue','Purple','Pink','Red'])
  const name=(color: string): string => names[colors.indexOf(color)]||''
  const caption=(color: string, background: boolean): string => color?(L(name(color)+(background?'背景':'文字'),
    name(color)+(background?' background':' text'))):reset
  const sample=(color: string, background: boolean)=>span({class:'palette-sample'+(color?' color-'+color:'')+(background?' palette-bg':''),'aria-hidden':'true'},
    color?(background?'':'A'):format?icon('clearFormat',17):icon('undo',16))
  const apply=(color: string, background: boolean)=>{
    dismiss()
    if(callback(color,background)!==false&&color){
      pref.lastColor={color,background}
      preferences()
    }
  }
  const recent=pref.lastColor&&colors.includes(pref.lastColor.color)?pref.lastColor:null
  const choice=(color: string, background: boolean)=>{
    const text=caption(color,background)
    const selected=color?(background?bg:fg)===color:!format&&fg===''&&bg===''
    const button=btn(null,[sample(color,background),span('palette-name',text),selected?icon('check',14):null],
      ()=>apply(color,background),'palette-row',text)
    if(color||!format)button.setAttribute('aria-pressed',String(selected))
    return button
  }
  const group=(groupTitle: string, background: boolean)=>div({class:'palette-group',role:'group','aria-label':groupTitle},
    div('palette-label',groupTitle),colors.map(color=>choice(color,background)))
  const recentButton=recent?btn(null,[
    sample(recent.color,recent.background),span('palette-name',caption(recent.color,recent.background)),
  ],()=>apply(recent.color,recent.background),'palette-row',L('上次使用 · ','Last used · ')+caption(recent.color,recent.background)):null
  const palette=div('color-palette',
    recentButton?div('palette-recent',div('palette-label',L('上次使用','Last used')),recentButton):null,
    div('palette-reset',choice('',false)),
    div('palette-colors',
      group(L('文字颜色','Text color'),false),
      group(L('背景颜色','Background color'),true)))
  palette.addEventListener('keydown',(e: KeyboardEvent)=>{
    if(e.isComposing)return
    const step=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0
    if(!step)return
    const list=$$('button',palette),index=e.target instanceof HTMLButtonElement?list.indexOf(e.target):-1
    if(index<0)return
    stop(e)
    const next=list[(index+step+list.length)%list.length]
    next.focus({preventScroll:true})
    next.scrollIntoView({block:'nearest'})
  })
  return palette
}
function selectionUI(): void {
  const root=$('#format')
  if(!root||$('#pop')?.firstChild||$('#dialog')?.firstChild)return
  if(root.firstChild)root.replaceChildren()
  const s=getSelection()
  if(!s||!s.rangeCount||s.isCollapsed||!s.anchorNode||!s.toString().trim())return
  const startNode=s.anchorNode.nodeType===1?(s.anchorNode as Element):s.anchorNode.parentElement
  const el=startNode?.closest<HTMLElement>(S.team?'.rich[contenteditable],.simple-edit[contenteditable=true]':'.rich[contenteditable=true],.simple-edit[contenteditable=true]')
  if(!el||!s.focusNode||!el.contains(s.focusNode)||el.closest('.code-block'))return
  const range=saveRange()
  if(!range)return
  const rect=pos(range)
  const bar=div('format-bar')
  bar.onmousedown=(e: MouseEvent)=>e.preventDefault()
  const pid=el.closest<HTMLElement>('[data-doc]')?.dataset.doc
  const p=pid?S.doc?.pages[pid]:undefined,b=p?.blocks.find(x=>x.id===el.closest<HTMLElement>('[data-bid]')?.dataset.bid)
  const restoreBody=returnToSelection(el,range,p,b)
  if(p&&b&&b.type!=='table')bar.append(btn('paragraph',L('转换','Turn into'),(_e,t)=>{
    const r=pos(t);root.replaceChildren();S.convert?.(p,b,r,restoreBody)
  },'btn small'))
  const inCode=isRangeInCode(el,range)
  for(const [name,caption,key] of [['bold',L('加粗','Bold'),'B'],['italic',L('斜体','Italic'),'I'],['underline',L('下划线','Underline'),'U'],['strikeThrough',L('删除线','Strikethrough'),'⇧ S'],['code',L('行内代码','Inline code'),'E']]){
    const on=name==='code'?inCode:document.queryCommandState(name)
    bar.append(ib(name,tip(caption,'⌘ '+key),()=>command(el,range,name),on?'blue':'',17))
  }
  bar.append(ib('link',tip(L('链接','Link'),'⌘ K'),(_e,t)=>{const r=pos(t);root.replaceChildren();linkPrompt(el,range,r,restoreBody)}),
    ib('palette',L('颜色','Color'),(_e,t)=>{
      const r=pos(t);root.replaceChildren()
      const node=range.startContainer
      const mark=(kind: string): string | undefined => node===range.endContainer?(node.nodeType===1?(node as Element):node.parentElement)?.closest<HTMLElement>('[data-mark].'+kind)?.dataset.mark:undefined
      pop(r,colorList((c,bg)=>{
        if(!el.isConnected||!el.contains(range.commonAncestorContainer))return false
        el.focus({preventScroll:true})
        if(!c){command(el,range,'removeFormat');return}
        wrapRange(el,range,'span',{'data-mark':c,class:'color-'+c+' '+(bg?'bg-mark':'fg-mark')})
      },{fg:mark('fg-mark'),bg:mark('bg-mark'),reset:L('清除格式','Clear formatting'),format:true}),
      {width:242,sheet:true,cls:'palette-pop',close:restoreBody})
    }),
    p&&b&&b.type!=='table'?ib('comment',L('添加评论','Comment'),()=>{root.replaceChildren();S.comments?.(p,b,range.toString())}):null)
  if(S.team?.selectionMenu({root,bar,p,b,el,range,rect,restoreBody})||!el.isContentEditable)return
  if(p&&b)bar.append(ib('more',L('区块操作','Block actions'),(_e,t)=>S.blockMenu?.(p,b,t,{
    selection:b.type==='table'?undefined:{text:range.toString()},
    close:restoreBody
  })))
  root.append(bar)
  const w=pos(bar).width
  bar.style.left=Math.max(5,Math.min(innerWidth-w-5,rect.left+(rect.width-w)/2))+'px'
  bar.style.top=(rect.top>50?rect.top-43:rect.bottom+8)+'px'
}
let richSession: AbortController | undefined
export function setupRich(): void {
  richSession?.abort()
  const controller=richSession=new AbortController()
  const {signal}=controller
  let timer: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
  window.addEventListener('bl:end',()=>controller.abort(),{once:true,signal})
  document.addEventListener('beforeinput',e=>{
    if(!e.target)return
    const session=inputSession(e.target)
    // Later IME edits cover the preedit, not the original marked word.
    if(session&&beforeTyping.get(e.target)?.session===session)return
    const before=editorMark(e.target)
    if(before&&!e.defaultPrevented)beforeTyping.set(e.target,{before,session})
    else beforeTyping.delete(e.target)
    if(e.target instanceof HTMLElement&&!e.defaultPrevented)typeAfterFormat(e.target,e as InputEvent)
  },{signal})
  document.addEventListener('focusout',e=>{if(e.target)beforeTyping.delete(e.target)},{signal})
  document.addEventListener('selectionchange',()=>{clearTimeout(timer);timer=setTimeout(selectionUI,90)},{signal})
  document.addEventListener('scroll',(e: Event)=>{if(e.target instanceof Element&&e.target.closest('.scroller'))$('#format')?.replaceChildren()},{capture:true,signal})
  document.addEventListener('pointerdown',(e: PointerEvent)=>{if(!(e.target instanceof Element&&e.target.closest('#format,#pop')))$('#format')?.replaceChildren()},{capture:true,signal})
  document.addEventListener('click',e=>{
    const a=e.target instanceof Element?e.target.closest('a'):null
    if(!a||!a.closest('.rich,.simple-edit'))return
    const ref=a.dataset.ref
    if(ref&&S.doc?.pages[ref]){
      const href=a.getAttribute('href')||''
      const target=href.startsWith('#/'+ref+'?')?new URLSearchParams(href.slice(ref.length+3)).get('block'):null
      stop(e)
      if(target&&/^[a-zA-Z0-9_-]{1,120}$/.test(target))S.navigate(S.doc.pages[ref],{block:target})
      else S.navigate(S.doc.pages[ref])
      return
    }
    if(a.isContentEditable&&a.href&&safeURL(a.href)){
      stop(e)
      if(e.metaKey||e.ctrlKey)window.open(a.href,'_blank','noopener,noreferrer')
      else pop(a,[item('external',a.href,()=>window.open(a.href,'_blank','noopener,noreferrer')),
        item('duplicate',L('复制链接','Copy link'),()=>copyText(a.href)),
        item('pen',L('编辑链接','Edit link'),()=>{
          const host=a.closest<HTMLElement>('[contenteditable]')
          if(!host)return
          const r=document.createRange()
          r.selectNodeContents(a)
          linkPrompt(host,r,pos(a))
        }),
        item('unlink',L('移除链接','Remove link'),()=>{
          const host=a.closest('[contenteditable]')
          if(!host||!a.isConnected)return
          a.replaceWith(document.createTextNode(a.textContent||''))
          host.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'format'}))
        })],{width:300})
    }
  },{signal})
}
