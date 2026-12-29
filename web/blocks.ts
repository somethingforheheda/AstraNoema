import type {Block,Database,MediaRef,Page,TeamSession,View} from './types.js'
import {S,copyAccess,change,changeSinglePage,title,undo,viewOwner,canEditStructure,canArrangeDatabase} from './state.js'
import {pageFont,pageFonts} from './page-fonts.js'
import {block,blockTrees,blockRemoval,normalizeColumnGroups,duplicateTrees,canIndentTrees,indentTrees,shiftSelectedBlocks,trashPage,trashDatabase,trashDetachedTable,clamp,clone,same,uid,colors,safeURL,sameBlockSlot,newView} from './model.js'
import {$,$$,div,span,btn,ib,stop,toast,hasPop,isModal,L,copyText,confirmAction,pop} from './ui.js'
import {plain,textHTML,cleanHTML,attachmentURL,colorList,privateRefs,isBlankStarterPage} from './rich.js'
import {toMarkdown} from './transfer.js'
import {clearSlot,validWeights,slotOf,MAX_LANES,nestedSlots} from './page-layout.js'
import {widgetTypes,widgetURL} from './page-widgets.js'
import {spanIndex} from './cells.js'


type SelectionState={page:string;start:string;end:string;ids:Set<string>|null}
type BlockColor={color:string;bg:boolean}
type BlockCommand='up'|'down'|'delete'|'copy'|'duplicate'|'indent'|'outdent'|BlockColor
type Removal={items:Block[];children:Page[];detached:Page[];sources:(Block&{db:string})[];orphans:Database[]}
type Extents=Pick<DOMRectReadOnly,'left'|'right'|'top'|'bottom'>
type MarqueeRow=Extents&{id:string;el:HTMLElement}
type PastedBlock=Pick<Block,'id'|'type'|'html'|'depth'|'checked'|'closed'|'emoji'|'language'|'color'|
  'media'|'caption'|'url'|'name'|'cells'|'widths'|'header'|'page'|'db'|'linked'|'views'>&{
  mediaCaption?:boolean;noWrap?:boolean;bg?:boolean;first?:boolean;merges?:Extents[]
  width?:number;align?:string;alt?:string;href?:string;cellColors?:Record<string,{fg?:string;bg?:string}>
  columns?:string;side?:number;columnCount?:number;columnRatio?:number;columnWidths?:number[];columnPath?:Block['columnPath']
  kind?:string;tone?:string;height?:number;hideTitle?:boolean
}

let current:SelectionState|null=null
const active=()=>current&&S.doc?.pages[current.page]
const node=(p:Page,b:Block):HTMLElement|null=>$('[data-doc="'+p.id+'"] .block[data-bid="'+b.id+'"]')
function selection(p:Page){
  if(!current)return []
  const {ids,start,end}=current
  if(ids)return p.blocks.filter(b=>ids.has(b.id))
  const a=p.blocks.findIndex(b=>start===b.id),b=p.blocks.findIndex(b=>end===b.id)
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
function release(silent:boolean|Event=false){
  const selected=!!current
  current=null
  $$('.block-picked').forEach(el=>el.classList.remove('block-picked'))
  $('.block-toolbar')?.remove()
  if(selected&&silent!==true)announce()
}
function markdown(p:Page,items:Block[]){
  return toMarkdown({...p,title:'',db:null,blocks:items}).split('\n').slice(2).join('\n')
}
export const BLOCK_CLIP='application/x-boundless-blocks'
const clipRichTypes=new Set(['text','h1','h2','h3','todo','bullet','number','toggle','quote','callout','code'])
const clipMediaTypes=new Set(['image','video','audio','file'])
// Clipboard text alone does not identify a block copy. Only a cut from an
// owned page can keep a team attachment alive through its version history.
let lastOwnedCut:{ticket:string,assets:Set<string>}|null=null
const assetKey=(team:TeamSession,p:Page,key:string)=>JSON.stringify([team.info.user.id,team.info.workspace?.id||'',p.id,key])
const validAsset=(key:unknown):key is string=>typeof key==='string'&&(S.team?/^[a-f0-9]{64}$/:/^[a-z0-9]{10,80}$/i).test(key)
const ownsHistory=(p:Page)=>!!p&&!S.team?.public&&S.team?.info.owners?.[p.id]&&S.team.role(p)===5
export function copiedHTML(value:unknown,sameScope:boolean):string{
  const html=cleanHTML(typeof value==='string'?value:'')
  if(!/data-(?:bl-private|ref|person)=/.test(html))return html
  const box:HTMLElement=div('')
  box.innerHTML=html
  for(const el of box.querySelectorAll<HTMLElement>('[data-bl-private],a[data-ref],[data-person]')){
    if(el.hasAttribute('data-bl-private')||!sameScope||el.dataset.ref&&!Object.hasOwn(S.doc?.pages??{},el.dataset.ref))
      el.replaceWith(el.textContent??'')
  }
  return box.innerHTML
}
// Keep application-specific settings and protected reference markers out of the clipboard.
const clipFields=['type','html','closed','checked','emoji','language','noWrap','color','bg','caption','width','align','alt','href',
  'url','name','cells','widths','header','first','merges','cellColors','page','db','columns','side','columnRatio','columnCount','columnPath','columnWidths','mediaCaption','kind','tone','height','hideTitle'] as const
type SerializedBlock=Partial<Pick<Block,typeof clipFields[number]>> & {label?:string;view?:string;depth?:number;media?:MediaRef}
function clipFieldsOf<T extends object,K extends keyof T>(src:T,fields:readonly K[]){
  const item:Partial<Pick<T,K>>={}
  for(const key of fields)if(Object.hasOwn(src,key))item[key]=src[key]
  return item
}
const printable=(html:string)=>/data-bl-private=/i.test(html)?copiedHTML(html,true):html
function serializeCopiedBlocks(p:Page,tree:Block[],ticket?:string){
  if(!tree.length)return ''
  const selected=new Set(tree),partial=new Set<Block['columns']>()
  for(const x of p.blocks)if(x.columns&&!selected.has(x))partial.add(x.columns)
  let anchor:(ReturnType<typeof slotOf<Block>>&{depth:number})|null=null
  const blocks:SerializedBlock[]=[]
  for(const b of tree){
    const depth=b.depth||0
    if(!anchor||!sameBlockSlot(anchor,b)||depth<=anchor.depth)anchor={...slotOf(b),depth}
    const item:SerializedBlock=clipFieldsOf(b,clipFields)
    if(item.html)item.html=printable(item.html)
    if(b.type==='table'&&b.cells)item.cells=b.cells.map(row=>row.map(printable))
    if(b.media)item.media=clipFieldsOf(b.media,['asset','url','name','mime','size','width','height','ratio'])
    if(b.page)item.label=S.doc?.pages[b.page]?.title
    if(b.db){
      item.label=S.doc?.dbs[b.db]?.title
      item.view=b.views?.[0]?.id
    }
    item.depth=clamp(depth-anchor.depth,0,8)
    if(partial.has(item.columns))clearSlot(item)
    blocks.push(item)
  }
  if(!blocks.length)return ''
  return JSON.stringify({
    v:1,ticket,
    origin:typeof location!=='undefined'?location.origin:'',
    workspace:S.team?.info?.workspace?.id||'',
    user:S.team?.info?.user?.id||'',public:!!S.team?.public,source:p.id,
    private:!!S.store?.private,
    blocks,
  })
}
function writeBlockClipboard(clip:DataTransfer,p:Page,tree:Block[],cut:boolean){
  lastOwnedCut=null
  clip.setData('text/plain',markdown(p,tree))
  const assets=new Set<string>()
  const team=S.team
  if(cut&&team&&ownsHistory(p))for(const b of tree)if(b.media?.asset)assets.add(assetKey(team,p,b.media.asset))
  const ticket=assets.size?uid():undefined
  const raw=serializeCopiedBlocks(p,tree,ticket)
  if(!raw)return false
  try{
    clip.setData(BLOCK_CLIP,raw)
    if(!Array.from(clip.types||[]).includes(BLOCK_CLIP)&&clip.getData?.(BLOCK_CLIP)!==raw)return false
  }catch{return false}
  if(ticket)lastOwnedCut={ticket,assets}
  return true
}
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'
const list=(value:unknown):value is unknown[]=>Array.isArray(value)
const finite=(value:unknown):value is number=>Number.isFinite(value)
const isElement=(value:unknown):value is Element=>!!value&&typeof value==='object'&&'closest' in value&&typeof value.closest==='function'
const isBlurrable=(value:unknown):value is HTMLElement=>!!value&&typeof value==='object'&&'blur' in value&&typeof value.blur==='function'
const isExtents=(value:{top:unknown;left:unknown;bottom:unknown;right:unknown}):value is Extents=>[value.top,value.left,value.bottom,value.right].every(Number.isSafeInteger)
const removalKeys:readonly (keyof Removal)[]=['items','children','detached','sources','orphans']
const color=(value:unknown):value is string=>typeof value==='string'&&colors.includes(value)

export function readBlockClipboard(clip:DataTransfer|null,p:Page|null|undefined){
  if(!clip||!p)return null
  const raw=clip.getData?.(BLOCK_CLIP)
  if(!raw)return null
  let data:unknown
  try{data=JSON.parse(raw)}catch{return null}
  if(!record(data)||data.v!==1||!list(data.blocks)||!data.blocks.length)return null
  const sameScope=data.origin===(typeof location!=='undefined'?location.origin:'')&&
    (data.workspace||'')===(S.team?.info?.workspace?.id||'')&&
    (data.user||'')===(S.team?.info?.user?.id||'')&&!!data.public===!!S.team?.public&&
    !!data.private===!!S.store?.private
  const doc=S.doc
  const source=sameScope&&doc&&typeof data.source==='string'&&Object.hasOwn(doc.pages,data.source)?doc.pages[data.source]:null
  const assets=new Set(source?.blocks.flatMap(b=>b.media?.asset?[b.media.asset]:[]))
  const team=S.team
  const canUseAsset=(key:unknown):key is string=>sameScope&&validAsset(key)&&(!team||!!(
    source&&team.role(source)>0&&(assets.has(key)||lastOwnedCut&&
      data.ticket===lastOwnedCut.ticket&&ownsHistory(source)&&lastOwnedCut.assets.has(assetKey(team,source,key)))))
  let unavailable=false
  const usedIds=new Set((p.blocks||[]).map(x=>x.id))
  const nextId=()=>{let id=uid();while(usedIds.has(id))id=uid();usedIds.add(id);return id}
  const colGroups=new Map<string,string>()
  const out:PastedBlock[]=[]
  for(const rawBlock of data.blocks){
    if(!record(rawBlock)||typeof rawBlock.type!=='string')continue
    const type=rawBlock.type
    const depth=clamp(Math.trunc(Number(rawBlock.depth))||0,0,8)
    let next:PastedBlock|null=null
    if(clipRichTypes.has(type)){
      const html=type==='code'?textHTML(plain(typeof rawBlock.html==='string'?rawBlock.html:'')):copiedHTML(rawBlock.html,sameScope)
      next={id:nextId(),type,html,depth}
      if(type==='text'&&rawBlock.mediaCaption)next.mediaCaption=true
      if(type==='toggle')next.closed=!!rawBlock.closed
      if(type==='todo')next.checked=!!rawBlock.checked
      if(type==='callout')next.emoji=typeof rawBlock.emoji==='string'&&rawBlock.emoji?rawBlock.emoji.slice(0,12):'💡'
      if(type==='code'){
        if(typeof rawBlock.language==='string'&&rawBlock.language)next.language=rawBlock.language.slice(0,40)
        if(rawBlock.noWrap)next.noWrap=true
      }
      if(color(rawBlock.color)){next.color=rawBlock.color;if(rawBlock.bg)next.bg=true}
    }else if(clipMediaTypes.has(type)){
      const src=record(rawBlock.media)?rawBlock.media:null
      let media:MediaRef|null=null
      if(src){
        const m:MediaRef={}
        if(canUseAsset(src.asset))m.asset=src.asset
        else if(!src.asset&&typeof src.url==='string'){
          const url=safeURL(src.url)
          if(url&&(type==='file'||url.startsWith('https:'))&&!attachmentURL(url))m.url=url
        }
        if(m.asset||m.url){
          if(typeof src.name==='string')m.name=src.name.slice(0,300)
          if(typeof src.mime==='string')m.mime=src.mime.slice(0,120)
          if(finite(src.size)&&src.size>=0)m.size=src.size
          if(finite(src.width)&&src.width>0)m.width=src.width
          if(finite(src.height)&&src.height>0)m.height=src.height
          if(finite(src.ratio)&&src.ratio>0)m.ratio=src.ratio
          media=m
        }
      }
      if(!media){
        unavailable=true
        const label=rawBlock.caption||src?.name||L('附件不可用','Attachment unavailable')
        out.push({id:nextId(),type:'text',html:textHTML(String(label)),depth})
        continue
      }
      next={id:nextId(),type,html:'',depth,media}
      if(typeof rawBlock.caption==='string'&&rawBlock.caption)next.caption=rawBlock.caption
      const width=Number(rawBlock.width)
      if(finite(width)&&width>0)next.width=clamp(width,12,100)
      if(typeof rawBlock.align==='string'&&['left','center','right'].includes(rawBlock.align))next.align=rawBlock.align
      if(typeof rawBlock.alt==='string'&&rawBlock.alt)next.alt=rawBlock.alt
      if(typeof rawBlock.href==='string'){const href=safeURL(rawBlock.href);if(href)next.href=href}
    }else if(type==='widget'&&typeof rawBlock.kind==='string'&&widgetTypes.includes(rawBlock.kind)){
      const url=widgetURL(rawBlock.url)
      if(rawBlock.kind!=='embed'||url){
        next={id:nextId(),type,html:'',depth,kind:rawBlock.kind}
        if(rawBlock.kind==='embed')next.url=url
        if(typeof rawBlock.tone==='string'&&['sage','rose','cream','auto'].includes(rawBlock.tone))next.tone=rawBlock.tone
        if(typeof rawBlock.caption==='string')next.caption=rawBlock.caption.slice(0,160)
        if(finite(rawBlock.height))next.height=clamp(rawBlock.height,120,1200)
      }
    }else if(type==='divider'||type==='toc'){
      next={id:nextId(),type,html:'',depth}
    }else if(type==='bookmark'){
      const url=safeURL(rawBlock.url)
      if(url)next={id:nextId(),type,html:'',depth,url,name:typeof rawBlock.name==='string'&&rawBlock.name?rawBlock.name.slice(0,300):new URL(url).hostname}
    }else if(type==='table'){
      if(list(rawBlock.cells)&&rawBlock.cells.length&&list(rawBlock.widths)&&rawBlock.widths.length){
        const cols=rawBlock.widths.length
        const cells=rawBlock.cells.filter((r):r is unknown[]=>list(r)&&r.length===cols).map(r=>r.map(v=>copiedHTML(v,sameScope)))
        if(cells.length){
          next={id:nextId(),type,html:'',depth,cells,widths:rawBlock.widths.map(w=>clamp(Number(w)||160,60,950)),header:!!rawBlock.header}
          if(rawBlock.first)next.first=true
          if(list(rawBlock.merges)){
            const merges=rawBlock.merges.map(value=>{
              const r=record(value)?value:{}
              return {top:r.top,left:r.left,bottom:r.bottom,right:r.right}
            })
            // spanIndex checks integer coordinates, bounds and overlapping spans.
            if(merges.every(isExtents)){try{spanIndex({cells,merges});next.merges=merges}catch{}}
          }
          for(const [key,tint] of Object.entries(record(rawBlock.cellColors)?rawBlock.cellColors:{})){
            if(!record(tint)||!/^\d+:\d+$/.test(key))continue
            const [y,x]=key.split(':').map(Number)
            if(y>=cells.length||x>=cols)continue
            for(const name of ['fg','bg'] as const)if(color(tint[name]))
              ((next.cellColors??={})[key]??={})[name]=tint[name]
          }
        }
      }
    }else if((type==='page'||type==='link')&&sameScope&&canEditStructure(p)&&doc&&typeof rawBlock.page==='string'&&Object.hasOwn(doc.pages,rawBlock.page)){
      next={id:nextId(),type:'link',html:'',depth,page:rawBlock.page}
    }else if(type==='database'&&sameScope&&canEditStructure(p)&&doc&&typeof rawBlock.db==='string'&&Object.hasOwn(doc.dbs,rawBlock.db)&&
      canArrangeDatabase(rawBlock.db,source)){
      const first=record(rawBlock.views)&&rawBlock.views[0]
      const view=rawBlock.view||(record(first)?first.id:undefined)
      const original=source?.blocks.find(b=>b.db===rawBlock.db&&b.views?.[0]?.id===view)
      const views=(original?.views?.length?clone(original.views):[newView()]).map((v:View)=>({...v,id:uid()}))
      next={id:nextId(),type:'database',html:'',depth,db:rawBlock.db,linked:true,views,...(rawBlock.hideTitle?{hideTitle:true}:{})}
    }
    if(!next){
      unavailable=true
      next={id:nextId(),type:'text',html:copiedHTML(rawBlock.html,sameScope)||textHTML(String(rawBlock.label||L('内容不可用','Content unavailable'))),depth}
    }
    if(typeof rawBlock.columns==='string'&&rawBlock.columns){
      let group=colGroups.get(rawBlock.columns)
      if(!group){group=uid();colGroups.set(rawBlock.columns,group)}
      next.columns=group
      next.side=clamp(Math.trunc(Number(rawBlock.side))||0,0,MAX_LANES-1)
      if(validWeights(rawBlock.columnWidths))next.columnWidths=rawBlock.columnWidths
      const levels=nestedSlots({columns:group,columnPath:rawBlock.columnPath as Block['columnPath']})
      if(levels.length)next.columnPath=levels.map(slot=>{
        if(!colGroups.has(slot.id))colGroups.set(slot.id,uid())
        return {id:colGroups.get(slot.id)!,side:slot.side,...(validWeights(slot.widths)?{widths:slot.widths}:{})}
      })
      if(rawBlock.columnCount===2||rawBlock.columnCount===3)next.columnCount=rawBlock.columnCount
      if(Number.isFinite(rawBlock.columnRatio))next.columnRatio=clamp(Number(rawBlock.columnRatio),20,80)
    }
    out.push(next)
  }
  if(!out.length)return null
  if(unavailable)toast(L('部分内容无法直接粘贴，已保留文字说明','Some items were pasted as text'))
  normalizeColumnGroups(out)
  for(const item of out)if(!item.columns)delete item.columnCount
  return out
}
// Page access covers reordering and removing local links. Changing a
// database block's contents or layout also needs access to its source.
const protectedTypes=['database','page','link']
const protectedBlock=(b:Block)=>protectedTypes.includes(b.type)
function fixedBlock(p:Page,b:Block){
  return protectedBlock(b)&&(!canEditStructure(p)||b.type==='database'&&!canArrangeDatabase(b.db,p))
}
export function canArrangeBlocks(p:Page,blocks:readonly Block[]){
  return !S.team||!blocks.some(b=>fixedBlock(p,b))
}
export function canEditBlockTree(p:Page,roots:Block[]){
  return !S.team||canArrangeBlocks(p,blockTrees(p.blocks,roots))
}
export function canRemoveBlockTree(p:Page,roots:Block[]){
  return canEditStructure(p)||!blockTrees(p.blocks,roots).some(protectedBlock)
}
// A content-only writer can move ordinary prose across a protected item.
// The server compares each kind of protected block in its original order.
export function canReorderBlocks(p:Page,ordered:readonly Block[]){
  if(canEditStructure(p))return true
  return protectedTypes.every(type=>{
    const prior=p.blocks.filter(b=>b.type===type)
    let index=0
    return ordered.every(b=>b.type!==type||b===prior[index++])&&index===prior.length
  })
}
// Detaching the last item in a lane can also reformat a protected sibling.
export function canDetachColumns(p:Page,items:readonly Block[],keepRatio=true){
  if(!S.team||!items.some(b=>b.columns))return true
  const affected=new Set(items.map(b=>b.columns).filter(Boolean)),removed=new Set(items)
  const others=p.blocks.filter(b=>b.columns&&affected.has(b.columns)&&!removed.has(b))
  if(canArrangeBlocks(p,others))return true
  const ratios=new Map<NonNullable<Block['columns']>,number>()
  if(keepRatio)for(const b of p.blocks){
    if(b.columns&&typeof b.columnRatio==='number'&&!ratios.has(b.columns))ratios.set(b.columns,b.columnRatio)
  }
  const next=others.map(b=>({...b}))
  normalizeColumnGroups(next,ratios)
  return others.every((b,i)=>!fixedBlock(p,b)||same(b,next[i]))
}
const protectedRef=(b:Block)=>!!(privateRefs(b.html)||b.cells?.some(row=>row.some(cell=>privateRefs(cell))))
export function requiresOriginal(blocks:readonly Block[]):boolean{
  if(!S.team||!blocks.some(protectedRef))return false
  toast(L('受保护的引用需要保留在原区块。可复制可见文字。','Protected references must stay in the original block. You can copy the visible text.'))
  return true
}
// A mounted document can repaint an isolated row or a small column group.
// Redrawing the whole group keeps the resize handles bound to the current rows.
type Mounted = {
  page: Page
  row: (index:number) => HTMLElement|null
  columns: (start:number, end:number) => HTMLElement|null
}
export const mountedBlocks=new WeakMap<HTMLElement,Mounted>()
export function blockColorClass(b:Block){
  return b.color&&colors.includes(b.color)?' color-'+b.color+(b.bg?' bg-mark':' fg-mark'):''
}
// The editor, drag handlers and embedded views retain their original block
// objects. Validate every target before editing any of those objects on replay.
function attributePainter(p:Page,items:Block[]){
  if(p.database||p.id!==(S.peekId||S.pageId))return
  const body=$((S.peekId?'#peek':'#scroll')+' [data-doc="'+p.id+'"] .blocks')
  if(!body||mountedBlocks.get(body)?.page!==p)return
  const rows=items.length>1?new Map($$('.block[data-bid]',body).map(row=>[row.dataset.bid,row])):null
  const paints:(()=>void)[]=[]
  for(const block of items){
    const row:HTMLElement|null|undefined=rows?rows.get(block.id):$('.block[data-bid="'+block.id+'"]',body)
    if(!row||row.closest('.blocks')!==body||!row.classList.contains('b-'+block.type))return
    const old=blockColorClass(block)
    const box=block.type==='todo'?row.querySelector<HTMLInputElement>(':scope > .rich-wrap > .marker > input.tick'):null
    const field=box&&row.querySelector<HTMLElement>(':scope > .rich-wrap > .rich')
    if(block.type==='todo'&&(!box||!field))return
    paints.push(()=>{
      const next=blockColorClass(block)
      if(old!==next){
        if(old)row.classList.remove(...old.trim().split(' '))
        if(next)row.classList.add(...next.trim().split(' '))
      }
      if(box&&field){
        box.checked=!!block.checked
        field.classList.toggle('done',box.checked)
      }
    })
  }
  return ()=>{for(const paint of paints)paint()}
}
export function changeBlockAttributes(p:Page,items:Block[],patch:BlockColor|{checked:boolean}){
  if(!items.length||p.locked||p.database||S.doc?.pages[p.id]!==p||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId||
     S.team&&!S.team.canEdit(p)||!canArrangeBlocks(p,items))return false
  const owned=items.length>1?new Set(p.blocks):null
  if(items.some(b=>!(owned?owned.has(b):p.blocks.includes(b))||'checked' in patch&&b.type!=='todo'))return false
  if(items.every(b=>'checked' in patch
    ? Boolean(b.checked)===Boolean(patch.checked)
    : (b.color||'')===(patch.color||'')&&Boolean(b.color&&b.bg)===Boolean(patch.color&&patch.bg)))return true
  const paint=attributePainter(p,items)
  let changed=false
  const apply=()=>{
    for(const b of items)Object.assign(b,patch)
    changed=true
  }
  if(paint)changeSinglePage(p,apply)
  else change(title(p),apply,true,p,'','page')
  if(!changed||S.doc?.pages[p.id]!==p)return false
  paint?.()
  if(paint&&p.db)S.recordBodyChanged?.(p,true)
  return true
}
const pageFontClasses=pageFonts.map(([id])=>'font-'+id)
export function paintPageAppearance(p:Page):boolean{
  if(p.database||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId)return false
  const scope=p.id===S.peekId?'#peek .peek-overlay:not(.leaving)':'#scroll'
  const article=$(scope+' .doc[data-doc="'+CSS.escape(p.id)+'"]')
  if(!article)return false
  article.classList.toggle('full',Boolean(p.full||p.database))
  article.classList.toggle('compact',Boolean(p.small))
  article.classList.remove(...pageFontClasses)
  article.classList.add('font-'+pageFont(p.font))
  return true
}
export function changePageAppearance(p:Page,mutate:()=>void):void{
  if(!S.doc||S.doc.pages[p.id]!==p||p.locked||p.database||S.team&&(S.team.ended||!S.team.canEdit(p)))return
  const scope=p.id===S.peekId?'#peek .peek-overlay:not(.leaving)':'#scroll'
  const canLocal=p.id===(S.peekId||S.pageId)&&!(S.expanded&&!S.peekId)&&
    Boolean($(scope+' .doc[data-doc="'+CSS.escape(p.id)+'"]'))
  if(!canLocal){
    change(title(p),mutate,true,p,'','page')
    return
  }
  let applied=false
  changeSinglePage(p,()=>{mutate();applied=true})
  if(applied&&S.doc?.pages[p.id]===p){
    if(!paintPageAppearance(p))S.render()
    else if(p.db)S.recordBodyChanged?.(p,true)
  }
}
export function sameBlockAttributes(a:Block,b:Block){
  return a.checked===b.checked&&a.color===b.color&&a.bg===b.bg
}
export function replayBlockAttributes(p:Page,index:number,fresh:Block[],base?:Page){
  if(S.expanded&&!S.peekId)return false
  const rest=({checked,color,bg,...b}:Block)=>b
  const items:Block[]=[],sources:Block[]=[]
  const baseline=new Set(base?.blocks)
  for(const [i,next] of fresh.entries()){
    const b=p.blocks[index+i]
    if(!b||b.id!==next.id||!same(rest(b),rest(next)))return false
    if(sameBlockAttributes(b,next))continue
    if(baseline.has(b)||b.checked!==next.checked&&b.type!=='todo')return false
    items.push(b);sources.push(next)
  }
  if(!items.length||!canArrangeBlocks(p,items))return false
  const paint=attributePainter(p,items)
  if(!paint)return false
  items.forEach((b,i)=>{
    for(const field of ['checked','color','bg'] as const){
      if(!Object.hasOwn(sources[i],field))delete b[field]
      else Object.assign(b,{[field]:sources[i][field]})
    }
  })
  paint()
  return true
}
export const LOCAL_PATCH_MAX=64
const paragraphTypes=new Set(['text','quote','bullet','todo','number','h1','h2','h3','divider','callout'])
export const isPatchableParagraphType=(type:string)=>paragraphTypes.has(type)
const paragraphFields=new Set(['id','type','html','depth','checked','color','bg','emoji'])
const columnFields=new Set(['columns','side','columnRatio','columnCount','columnWidths','columnPath'])
export function canPatchParagraph(b:Block|undefined){
  return !!b&&paragraphTypes.has(b.type)&&!privateRefs(b.html)&&
    Object.keys(b).every(key=>paragraphFields.has(key)||!!b.columns&&typeof b.columns==='string'&&columnFields.has(key))
}
function bodyAnchor(p:Page,body:HTMLElement,target:Block|undefined):HTMLElement|null{
  if(!target)return null
  const el=node(p,target)
  const anchor=target.columns?el?.closest<HTMLElement>('.columns[data-level="0"]')??null:el
  return anchor&&anchor.parentElement===body?anchor:null
}
export function listNumber(blocks:Block[],index:number){
  if(blocks[index]?.type!=='number')return 0
  const depth=blocks[index].depth||0
  let number=1
  for(let i=index-1;i>=0;i--){
    if(!sameBlockSlot(blocks[i],blocks[index]))break
    const prior=blocks[i].depth||0
    if(prior>depth)continue
    if(prior<depth||blocks[i].type!=='number')break
    number++
  }
  return number
}
// Match renderBlocks' per-depth counters, stopping at a top-level reset or
// column boundary. Seed only the levels whose preceding sibling is outside
// the interval. A missing row (e.g. folded descendants) forces a full paint.
function relabel(blocks:Block[],index:number,row:Element|null){
  const counters:(number|undefined)[]=[]
  for(let i=index;i<blocks.length;i++){
    const b=blocks[i], depth=b.depth||0
    if(b.columns||!depth&&b.type!=='number')break
    if(!row||row.getAttribute('data-bid')!==b.id)return false
    counters.length=depth+1
    if(b.type==='number'){
      const marker=row.querySelector<HTMLElement>('.number-marker')
      if(!marker)return false
      const prior=counters[depth]
      const value=prior==null?listNumber(blocks,i):prior+1
      counters[depth]=value
      const label=String(value)+'.'
      if(marker.textContent!==label)marker.textContent=label
    }else counters[depth]=0
    row=row.nextElementSibling
  }
  return true
}
const heading=(el:HTMLElement)=>el.matches('.b-h1,.b-h2,.b-h3')
function columnPatch(view:Mounted,body:HTMLElement,index:number,count:number,items:Block[],group:string){
  const p=view.page
  let start=index,end=index+count
  while(start>0&&p.blocks[start-1].columns===group)start--
  while(end<p.blocks.length&&p.blocks[end].columns===group)end++
  const eligible=(b:Block)=>b.columns===group&&canPatchParagraph(b)
  if(end===start||end-start>48||!p.blocks.slice(start,end).every(eligible)||!items.every(eligible)||
     p.blocks.some((b,i)=>b.columns===group&&(i<start||i>=end)))return
  const grid=node(p,p.blocks[start])?.closest<HTMLElement>('.columns[data-level="0"]')
  if(!grid||grid.parentElement!==body||grid.querySelector('.dragging'))return
  const before=p.blocks[start-1],after=p.blocks[end]
  return ()=>{
    const limit=end+items.length-count
    if(!body.isConnected||grid.parentElement!==body||limit<=start||limit-start>48||
       items.some((b,i)=>p.blocks[index+i]!==b)||
       p.blocks[start-1]!==before||p.blocks[limit]!==after||!p.blocks.slice(start,limit).every(eligible))return false
    const next=view.columns(start,limit)
    if(!next)return false
    const selector='.b-h1,.b-h2,.b-h3'
    const outline=!!grid.querySelector(selector)||!!next.querySelector(selector)
    grid.replaceWith(next)
    if(outline)body.dispatchEvent(new CustomEvent('ink:outline-sync',{bubbles:true}))
    return true
  }
}
export function paragraphNodes(p:Page,index:number,count:number,items:Block[]=[]){
  if(index<0||index+count>p.blocks.length||count>LOCAL_PATCH_MAX||items.length>LOCAL_PATCH_MAX||
     p.locked||p.database||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId)return
  const record=!!p.db
  const ordinary=!record&&!p.notionLayout
  const size=p.blocks.length,proposed=size-count+items.length
  // An imported paragraph may be the previous image's caption.
  if(!proposed||S.team&&!S.team.canEdit(p)||
      p.notionLayout&&(!record&&Math.min(size,proposed)<=1||p.blocks[index-1]?.media))return
  const body=$((S.peekId?'#peek ':'#scroll ')+'[data-doc="'+p.id+'"] .blocks')
  const view=body&&mountedBlocks.get(body)
  if(!body||!view||view.page!==p)return
  const prior=p.blocks.slice(index,index+count)
  if(!prior.every(canPatchParagraph)||!items.every(canPatchParagraph))return
  const group=(prior[0]||items[0])?.columns
  const after=p.blocks[index+count]
  const preserved=p.blocks.length-count
  // Joins and removals can also normalize a malformed column layout elsewhere.
  const otherColumns=count>items.length?p.blocks.filter(b=>b.columns&&b.columns!==group):[]
  const slots=otherColumns.map(slotOf)
  const unchanged=()=>p.blocks.length===preserved+items.length&&
    otherColumns.every((b,i)=>same(slots[i],slotOf(b)))
  const painted=()=>{
    if(ordinary)body.classList.toggle('long-prose',p.blocks.length>=120)
    if(size===1||p.blocks.length===1){
      const sole=p.blocks.length===1,first=p.blocks[0]
      if(first&&canPatchParagraph(first))
        node(p,first)?.querySelector('.rich')?.classList.toggle('first',sole)
      if(ordinary){
        const starter=body.nextElementSibling
        const show=sole&&isBlankStarterPage(p)&&(!S.team||S.team.canEdit(p))
        if(starter instanceof HTMLElement&&starter.classList.contains('starter'))starter.hidden=!show
        else if(show)return false // A newly empty page needs its initial actions.
      }
    }
    if(record)S.recordBodyChanged?.(p,true)
    return true
  }
  if(typeof group==='string'&&group){
    const repaint=columnPatch(view,body,index,count,items,group)
    if(repaint)return ()=>unchanged()&&repaint()&&painted()
    return
  }
  if(prior.some(b=>b.columns)||items.some(b=>b.columns))return
  const anchor=bodyAnchor(p,body,after)
  if(after&&!anchor)return
  const oldDepth=prior[0]?.depth||0
  const previous:HTMLElement[]=[]
  for(const b of prior){
    const el=node(p,b)
    if(!el||el.parentElement!==body)return
    previous.push(el)
  }
  // Enter at the very end and joining an empty final line can leave the
  // preceding editor unchanged. Keep its focus, layout and event handlers.
  const lastText=!after&&prior[0]?.type==='text'&&prior[0]===items[0]&&
    (count===1&&items.length===2||count===2&&items.length===1)?{...prior[0]}:undefined
  return ()=>{
    if(!body.isConnected||items.length>LOCAL_PATCH_MAX||p.blocks[index+items.length]!==after||!unchanged()||
       anchor&&anchor.parentElement!==body||previous.some(el=>el.parentElement!==body))return false
    // A depth change right after a toggle could expose or hide the next row.
    const besideVisibleSibling=!count&&!!anchor&&!after?.columns&&!!after?.depth&&items.every(b=>b.depth===after.depth)
    if((p.blocks[index]?.depth||0)>oldDepth&&!besideVisibleSibling){
      const prev=p.blocks[index-1]
      if(!prev||prev.type==='toggle'||node(p,prev)?.parentElement!==body)return false
    }
    const next:HTMLElement[]=[]
    for(const [i,b] of items.entries()){
      if(p.blocks[index+i]!==b||b.columns||!canPatchParagraph(b))return false
      if(!i&&lastText&&b===prior[0]&&same(b,lastText)){next.push(previous[0]);continue}
      const el=view.row(index+i)
      if(!el)return false
      next.push(el)
    }
    const refreshOutline=previous.some(heading)||next.some(heading)
    if(!relabel(p.blocks,index+items.length,anchor))return false
    if(previous.length){
      for(let i=1;i<previous.length;i++)previous[i].remove()
      if(previous[0]===next[0])previous[0].after(...next.slice(1))
      else previous[0].replaceWith(...next)
    }else for(const el of next)body.insertBefore(el,anchor)
    if(refreshOutline)body.dispatchEvent(new CustomEvent('ink:outline-sync',{bubbles:true}))
    return painted()
  }
}
export function moveParagraphNodes(p:Page,sourceIdx:number,items:Block[],afterDest:Block|undefined){
  if(sourceIdx<0||!items.length||items.length>LOCAL_PATCH_MAX||sourceIdx+items.length>p.blocks.length||
     p.locked||p.database||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId)return
  const record=!!p.db
  if(!record&&p.blocks.length<=1||S.team&&!S.team.canEdit(p)||p.notionLayout)return
  if(items.some((b,i)=>p.blocks[sourceIdx+i]!==b||b.columns||!canPatchParagraph(b)))return
  if(afterDest&&items.includes(afterDest))return
  const body=$((S.peekId?'#peek ':'#scroll ')+'[data-doc="'+p.id+'"] .blocks')
  const view=body&&mountedBlocks.get(body)
  if(!body||!view||view.page!==p)return
  const oldEls:HTMLElement[]=[]
  for(const b of items){
    const el=node(p,b)
    if(!el||el.parentElement!==body)return
    oldEls.push(el)
  }
  const destAnchor=bodyAnchor(p,body,afterDest)
  if(afterDest&&!destAnchor)return
  const oldAfter=p.blocks[sourceIdx+items.length]
  const oldAfterAnchor=bodyAnchor(p,body,oldAfter)
  if(oldAfter&&!oldAfterAnchor)return
  const size=p.blocks.length
  return ()=>{
    if(!body.isConnected||p.blocks.length!==size||destAnchor&&destAnchor.parentElement!==body||
       oldEls.some(el=>el.parentElement!==body))return false
    const finalIdx=p.blocks.indexOf(items[0])
    if(finalIdx<0||finalIdx+items.length>p.blocks.length||
       items.some((b,i)=>p.blocks[finalIdx+i]!==b||b.columns||!canPatchParagraph(b))||
       p.blocks[finalIdx+items.length]!==afterDest)return false
    const prevBlock=p.blocks[finalIdx-1]
    if((items[0].depth||0)>0&&(!prevBlock||prevBlock.type==='toggle'||node(p,prevBlock)?.parentElement!==body))return false
    const next:HTMLElement[]=[]
    for(let i=0;i<items.length;i++){
      const el=view.row(finalIdx+i)
      if(!el)return false
      next.push(el)
    }
    const refreshOutline=oldEls.some(heading)||next.some(heading)
    for(const el of oldEls)el.remove()
    if(destAnchor)destAnchor.before(...next)
    else body.append(...next)
    if(oldAfter&&oldAfterAnchor&&oldAfterAnchor.parentElement===body){
      const oldIdx=p.blocks.indexOf(oldAfter)
      if(oldIdx<0||!relabel(p.blocks,oldIdx,oldAfterAnchor))return false
    }
    if(!relabel(p.blocks,finalIdx+items.length,destAnchor))return false
    if(refreshOutline)body.dispatchEvent(new CustomEvent('ink:outline-sync',{bubbles:true}))
    if(record)S.recordBodyChanged?.(p,true)
    return true
  }
}
// Most key presses only need the adjacent row. When a scan continues
// through folded children, index visible rows once for this action.
export function rowLookup(p:Page){
  let first=true,rows:Map<string,HTMLElement>|undefined
  return (b:Block)=>{
    if(first){
      first=false
      return node(p,b)
    }
    if(!rows){
      rows=new Map()
      for(const el of $$('[data-doc="'+p.id+'"] .block[data-bid]')){
        if(el.dataset.bid)rows.set(el.dataset.bid,el)
      }
    }
    return rows.get(b.id)
  }
}
export function removeBlocks(p:Page,roots:Block[],focus=false){
  if(!roots.length||p.locked||p.database||!S.doc)return
  const plan:Removal=blockRemoval(S.doc,p,roots)
  const {items,children:pages,detached,sources}=plan
  if(!items.length||!canEditStructure(p)&&items.some(protectedBlock)||requiresOriginal(items))return
  if(!canDetachColumns(p,items,false))return toast(L('请保留受保护区块所在的分栏','Keep the columns containing protected blocks.'))
  // A child on a shared page can depend on the parent for its readers'
  // permissions. Removing a block must not revoke their access.
  const retainParent=()=>!!S.team&&S.team.info.areas?.[p.id]!=='mine'
  const keepParent=retainParent()
  const team=S.team
  if(team&&(pages.some(page=>team.role(page)<5)||
    (!keepParent&&detached.some(page=>!team.info.canCreate||team.role(page)<5)))){
    release()
    return toast(L('需要子页面的完全访问权限才能移除此页面块','Full access to the subpage is required to remove this page block'))
  }
  const eligible=(db:Database|undefined,source=false)=>{
    const host=db&&S.doc?.pages[db.page]
    if(!db||!host||host.locked||db.locked)return false
    if(!S.team)return true
    const role=S.team.info.dbRoles?.[db.id]??(!S.base?.dbs?.[db.id]?S.team.role(host):0)
    return role>=(source?4:5)&&!S.team.info.schemaLocked?.[db.id]&&S.team.canEdit(host)
  }
  const dbs=sources.filter(b=>eligible(S.doc?.dbs[b.db],true))
  const orphans=plan.orphans.filter(db=>eligible(db))
  const retained=sources.length>dbs.length||plan.orphans.length>orphans.length
  const count=dbs.length+orphans.length
  const chosen=new Set(items)
  const run=()=>{
    const doc=S.doc
    const live:Removal|null=doc&&blockRemoval(doc,p,roots)
    if(!doc||!live||doc.pages[p.id]!==p||p.locked||S.team&&!S.team.canEdit(p)||!canRemoveBlockTree(p,roots)||
      !canDetachColumns(p,live.items,false)||retainParent()!==keepParent||orphans.some(d=>!eligible(d))||
      dbs.some(b=>!eligible(doc.dbs[b.db],true))||removalKeys.some(k=>
      live[k].length!==plan[k].length||live[k].some((b,i)=>b!==plan[k][i]))){
      release()
      return toast(L('页面已变化，请重新选择','The page changed. Select the blocks again.'))
    }
    if(requiresOriginal(items))return
    release()
    const index=p.blocks.indexOf(items[0])
    const singlePage=!pages.length&&!detached.length&&!sources.length&&!plan.orphans.length&&!dbs.length&&!orphans.length
    const local=singlePage&&items.every((b,i)=>b===p.blocks[index+i])&&paragraphNodes(p,index,items.length)
    let removed=false
    const remove=()=>{
      for(const page of pages){
        page.removedAt=index
        trashPage(doc,page)
      }
      if(!keepParent)for(const page of detached)page.parent=null
      for(const b of dbs)trashDatabase(doc,p,b)
      for(const db of orphans)trashDetachedTable(doc,db)
      p.blocks=p.blocks.filter(b=>!chosen.has(b))
      normalizeColumnGroups(p.blocks)
      if(!p.blocks.length)p.blocks.push(block())
      removed=true
    }
    if(local&&(p.db||p.notionLayout))changeSinglePage(p,remove)
    else change(title(p),remove,!local,p,'',singlePage?'page':'workspace')
    if(!removed||S.doc?.pages[p.id]!==p)return
    if(local&&!local())S.render()
    if(focus){
      const lookup=rowLookup(p)
      const editable=(b:Block)=>{
        const field=lookup(b)?.querySelector<HTMLElement>('.rich,.simple-edit,.db-title')
        return field?.isContentEditable&&!field.closest('[hidden],[inert]')
      }
      let previous:Block|undefined,next:Block|undefined
      for(let i=index-1;i>=0;i--)if(editable(p.blocks[i])){previous=p.blocks[i];break}
      if(!previous)for(let i=index;i<p.blocks.length;i++)if(editable(p.blocks[i])){next=p.blocks[i];break}
      if(previous||next)S.focusBlock?.(p,previous||next,previous?'end':0)
      else $('[data-doc="'+p.id+'"] .page-title')?.focus()
    }
    const owner=viewOwner(),serial=S.editSerial
    const restore=()=>{
      if(!owner()||serial!==S.editSerial)
        return toast(L('页面或编辑记录已变化，请按顺序撤销。','The page or edit history changed. Undo recent edits in order.'))
      // Clicking the toast takes focus away from the editor. Only put it
      // back if this undo actually brings back the deleted paragraph.
      const id=focus&&items.length===1&&canPatchParagraph(items[0])?items[0].id:undefined
      const missing=id&&!S.doc?.pages[p.id]?.blocks.some(b=>b.id===id)
      undo()
      if(!missing||hasPop()||isModal()||(S.peekId||S.pageId)!==p.id)return
      const page=S.doc?.pages[p.id],restored=page?.blocks.find(b=>b.id===id)
      if(page&&!page.locked&&restored&&node(page,restored)?.querySelector<HTMLElement>('.rich')?.isContentEditable)
        S.focusBlock?.(page,restored,'end')
    }
    toast(retained?L('区块已移除，受保护的数据库及记录已保留','Block removed. Protected databases and records are retained.')
      :detached.length&&!pages.length&&!count
      ?keepParent?L('已移除页面块，仍被引用的子页面保留原共享权限','Page block removed. Referenced subpages keep their shared access.')
        :L('已移除页面块，仍被引用的子页面已移到顶层保留','Page block removed. Referenced subpages moved to top level.')
      :L('内容块已删除','Blocks removed'),L('撤销','Undo'),restore)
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
function run(p:Page,items:Block[],command:BlockCommand){
  if(!items.length||p.database)return release()
  const tree:Block[]=blockTrees(p.blocks,items)
  if(!tree.length)return release()
  const tail=tree.at(-1)
  if(!tail)return release()
  const start=p.blocks.indexOf(tree[0]),last=p.blocks.indexOf(tail)
  if(start<0||last<0)return release()
  if(command==='copy'){copyText(markdown(p,tree));return}
  if(p.locked||S.team&&!S.team.canEdit(p))return
  // The toolbar goes away with the selection. Return typing to the nearest
  // visible editor so the next key is not dispatched to the empty document.
  if(command==='delete')return removeBlocks(p,items,true)
  const doc=S.doc
  if(command==='duplicate'&&!doc)return
  let ordered:Block[]|undefined
  if(command==='up'||command==='down'){
    ordered=p.blocks.slice()
    if(!shiftSelectedBlocks(ordered,items,command==='up'?-1:1)||!canReorderBlocks(p,ordered))return
  }else if(!canArrangeBlocks(p,typeof command==='object'?items:tree))return
  if((command==='indent'||command==='outdent')&&!canIndentTrees(p.blocks,tree,command==='outdent'?-1:1))return
  release()
  if(typeof command==='object'){changeBlockAttributes(p,items,command);return}
  let after:[Block,Block|undefined]|undefined,chosen=items
  const contiguous=tree.every((b,i)=>b===p.blocks[start+i])
  const createsExternal=command==='duplicate'&&tree.some(b=>b.type==='page'||b.type==='database')
  let paint:(()=>boolean)|undefined
  const added:Block[]=[]
  if(command==='duplicate'&&doc){
    if(!createsExternal&&contiguous&&!tree.some(b=>b.columns)&&tree.length<=LOCAL_PATCH_MAX&&tree.every(canPatchParagraph))
      paint=paragraphNodes(p,last+1,0,added)
  }else if(command==='indent'||command==='outdent'){
    if(contiguous&&tree.length<=LOCAL_PATCH_MAX)paint=paragraphNodes(p,start,tree.length,tree)
  }else if(ordered&&ordered.length===p.blocks.length){
    let diffStart=0,diffEnd=ordered.length-1
    while(diffStart<=diffEnd&&p.blocks[diffStart]===ordered[diffStart])diffStart++
    while(diffEnd>=diffStart&&p.blocks[diffEnd]===ordered[diffEnd])diffEnd--
    if(diffStart<=diffEnd&&diffEnd-diffStart+1<=LOCAL_PATCH_MAX)
      paint=paragraphNodes(p,diffStart,diffEnd-diffStart+1,ordered.slice(diffStart,diffEnd+1))
  }
  let applied=false
  const mutate=()=>{
    if(command==='duplicate'&&doc){
      chosen=duplicateTrees(doc,p,tree,L(' 副本',' copy'),copyAccess())
      added.push(...chosen)
      after=[chosen[0],chosen.at(-1)]
    }else if(command==='indent'||command==='outdent'){
      indentTrees(p.blocks,tree,command==='outdent'?-1:1)
      after=[items[0],items.at(-1)]
    }else if(ordered){
      p.blocks=ordered
      after=[items[0],items.at(-1)]
    }
    applied=true
  }
  if(paint)changeSinglePage(p,mutate)
  else change(title(p),mutate,true,p,'',createsExternal?'workspace':'page')
  if(paint&&applied&&S.doc?.pages[p.id]===p&&!paint())S.render()
  if(after)selectBlocks(p,after[0],after[1],chosen.map(b=>b.id))
}
export function selectBlocks(p:Page,first:Block|undefined,last=first,ids:Iterable<string>|null=null){
  if(p.database||!first||!last)return
  release(true)
  if(isBlurrable(document.activeElement))document.activeElement.blur()
  getSelection()?.removeAllRanges()
  $('#format')?.replaceChildren()
  current={page:p.id,start:first.id,end:last.id,ids:ids&&new Set(ids)}
  const items=selection(p)
  if(!items.length)return release()
  const picked=new Set(items.map(b=>b.id))
  for(const el of $$('[data-doc="'+p.id+'"] .block[data-bid]'))if(el.dataset.bid&&picked.has(el.dataset.bid))el.classList.add('block-picked')
  const editTree=!p.locked&&canEditBlockTree(p,items)
  const bar=div('block-toolbar format-bar',
    span('bulk-count',items.length+L(' 个内容块',' blocks')),
    S.team?.ai?.availableSource(p)?[
      btn('boundlessAI',L('询问 AI','Ask AI'),()=>{
        const panel=$('.bl-pane[data-pane="chat"]')
        if(panel)panel.dispatchEvent(new Event('bl:ask-selection'))
        else S.team?.ai.chat().catch((err:Error)=>toast(err.message))
      },'btn small',L('在右侧询问这些区块','Ask about these blocks in the side panel'),16),
      S.team.canEdit(p)?ib('bulb',L('就地编辑所选文字','Edit selected text in place'),()=>S.team?.ai.multi(p,items)):null,
    ]:null,
    p.locked||!items.some(b=>['text','h1','h2','h3','todo','bullet','number','toggle','quote','callout','code'].includes(b.type))?null:ib('refresh',L('转换为','Turn into'),(_e:MouseEvent,t:HTMLButtonElement)=>S.convertBlocks?.(p,items,t)),
    !editTree?null:ib('corner',L('移动到','Move to'),()=>S.moveBlocks?.(p,items)),
    !editTree?null:ib('duplicate',L('创建副本','Duplicate'),()=>run(p,items,'duplicate')),
    ib('code',L('复制为 Markdown','Copy as Markdown'),()=>run(p,items,'copy')),
    p.locked?null:[!canArrangeBlocks(p,items)?null:ib('palette',L('颜色','Color'),(_e:MouseEvent,t:HTMLButtonElement)=>{
      const first=items[0],same=items.every(b=>b.color===first.color&&!!b.bg===!!first.bg)
      const active=same?{fg:first.bg?'':first.color||'',bg:first.bg?first.color||'':''}:undefined
      pop(t,colorList((color:string,bg:boolean)=>run(p,items,{color,bg:!!color&&bg}),active),
        {width:242,above:true,sheet:true,cls:'palette-pop'})
    }),
    ib('sortUp',L('上移','Move up'),()=>run(p,items,'up')),
    ib('sortDown',L('下移','Move down'),()=>run(p,items,'down')),
    canRemoveBlockTree(p,items)?ib('trash',L('删除','Delete'),()=>run(p,items,'delete')):null],
    ib('x',L('取消选择','Deselect'),release))
  document.body.append(bar)
  const rect=node(p,items[0])?.closest('.scroller')?.getBoundingClientRect()
  if(rect){
    bar.style.left=(rect.left+rect.width/2)+'px'
    bar.style.maxWidth=Math.max(200,rect.width-18)+'px'
  }
  announce()
}
function extend(p:Page,b:Block|undefined){
  const first=active()===p?p.blocks.find(x=>x.id===current?.start):null
  selectBlocks(p,first||b,b)
}
function editSelection(e:KeyboardEvent){
  const p=active()
  if(!p||isModal()||hasPop()||e.isComposing||e.defaultPrevented||(isElement(e.target)&&e.target.closest('.bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')))return
  const items=selection(p)
  if(!items.length)return release()
  const key=e.key,mod=e.ctrlKey||e.metaKey
  if(key==='Escape'){stop(e);release();return}
  if(key==='Enter'){stop(e);release();S.focusBlock?.(p,items[0]);return}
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
    let idx=p.blocks.findIndex(b=>b.id===current?.end)
    if(idx<0)return release()
    do{idx+=dir}while(p.blocks[idx]&&!visible.has(p.blocks[idx].id))
    const next=p.blocks[idx]
    if(!next)return
    if(e.shiftKey)extend(p,next)
    else selectBlocks(p,next)
    node(p,next)?.scrollIntoView({block:'nearest'})
  }
}
// Preserve originals when paste can only reconstruct a reference or visible text.
function canCutTree(p:Page,tree:Block[]){
  const selected=new Set(tree)
  const remains=S.team&&!ownsHistory(p)?new Set(p.blocks.filter(b=>!selected.has(b)).map(b=>b.media?.asset)):null
  return tree.every(b=>{
    if(b.upload||b.aiSpec||b.agentId||S.team&&protectedRef(b))return false
    if(clipMediaTypes.has(b.type)){
      const {asset,url}=b.media||{}
      if(asset)return validAsset(asset)&&(!remains||remains.has(asset))
      const link=safeURL(url)
      return !!link&&!attachmentURL(link)&&(b.type==='file'||link.startsWith('https:'))
    }
    if(b.type==='bookmark')return !!safeURL(b.url)
    if(b.type==='link')return canEditStructure(p)&&typeof b.page==='string'&&Object.hasOwn(S.doc?.pages??{},b.page)
    return clipRichTypes.has(b.type)||['table','divider','toc'].includes(b.type)
  })
}
export function setupSelection(){
  window.addEventListener('bl:end',()=>{lastOwnedCut=null})
  Object.assign(S,{selectBlocks,releaseBlocks:release,extendBlocks:extend,blockSelection:snapshot})
  document.addEventListener('pointerdown',e=>{
    const target=isElement(e.target)?e.target:null
    if(target?.closest('.block-toolbar,#pop,#dialog,.bl-pane,.pick-layer,.bl-floating-ai,.bl-draft-stage'))return
    const el=target?.closest<HTMLElement>('.block')||null
    if(current&&e.shiftKey&&el&&el.closest<HTMLElement>('[data-doc]')?.dataset.doc===current.page){
      const p=active()
      stop(e);if(p)extend(p,p.blocks.find(b=>b.id===el.dataset.bid));return
    }
    if(current)release()
    beginMarquee(e)
  },true)
  document.addEventListener('keydown',editSelection)
  for(const event of ['copy','cut'] as const)document.addEventListener(event,e=>{
    const p=active()
    if(!p||isModal()||hasPop()||(isElement(e.target)&&e.target.closest('.bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')))return
    const items=selection(p)
    if(!items.length||!e.clipboardData)return
    stop(e)
    const tree:Block[]=blockTrees(p.blocks,items)
    const cut=event==='cut'&&!p.locked
    const remove=cut&&canCutTree(p,tree)
    const copied=writeBlockClipboard(e.clipboardData,p,tree,remove)
    if(cut){
      if(!remove||!copied)return toast(L('部分内容无法完整剪切，已保留原区块','Some items cannot be cut intact. The original blocks were kept.'))
      run(p,items,'delete')
    }
  })
}
// Rectangle coordinates are relative to the scrollable page. In the outside
// gutter a purely vertical drag picks rows too. Inside columns, test both axes.
export function blockHits<T extends Extents>(rows:T[],x0:number,y0:number,x1:number,y1:number){
  const t=Math.min(y0,y1),b=Math.max(y0,y1)
  const l=Math.min(x0,x1),r=Math.max(x0,x1)
  const vertical=rows.filter(item=>item.bottom>t&&item.top<b)
  const direct=vertical.filter(item=>item.right>=l&&item.left<=r)
  if(direct.length||!vertical.length)return direct
  let distance=Infinity
  for(const item of vertical)distance=Math.min(distance,Math.max(item.left-r,l-item.right))
  return vertical.filter(item=>Math.max(item.left-r,l-item.right)<=distance+12)
}

let cancelDrag:(()=>void)|null|undefined
function beginMarquee(e:PointerEvent){
  if(!e.isPrimary||e.button!==0||e.pointerType==='touch'||e.shiftKey||e.metaKey||e.ctrlKey||e.altKey||
     isModal()||hasPop()||S.drag)return
  const origin=isElement(e.target)?e.target:null
  const doc=origin?.closest<HTMLElement>('article[data-doc]')||null,scroller=doc?.closest<HTMLElement>('.scroller')||null
  if(!origin||!doc||!scroller||origin.closest('input,textarea,select,button:not(.page-link),a,.block-handle,.simple-table,.database,.page-header,.page-title,.cover,.starter,.row-props,.media-tools,.media-handle,video,audio,iframe,.code-head,.bl-inline-writer,.block-comment,.toc,.resize,.lane-divider'))return
  const docId=doc.dataset.doc
  const p=docId?S.doc?.pages[docId]:undefined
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
  let x=x0,y=y0,selected:MarqueeRow[]=[],rows:MarqueeRow[]=[],band:HTMLElement|null=null,raf=0,started=false,last=0,dirty=true
  const listen=<K extends keyof GlobalEventHandlersEventMap>(target:GlobalEventHandlers,type:K,fn:(e:GlobalEventHandlersEventMap[K])=>void)=>
    target.addEventListener(type,fn,{capture:true,signal})
  const localY=(sy:number)=>sy-top+scroller.scrollTop
  const anchor=y0-top+base
  const collect=()=>{
    const bodyRect=body.getBoundingClientRect()
    rows=$$('.block[data-bid]',body).flatMap((el:HTMLElement)=>{
      const r=el.getBoundingClientRect(),id=el.dataset.bid
      if(!id||!r.height||!r.width)return []
      const slot=el.closest('.column')?.getBoundingClientRect()||bodyRect
      return [{el,id,top:localY(r.top),bottom:localY(r.bottom),
        left:Math.min(r.left,slot.left),right:Math.max(r.right,slot.right)}]
    })
    dirty=false
  }
  const paint=()=>{
    if(!doc.isConnected||S.doc?.pages[p.id]!==p)return finish(false)
    if(dirty)collect()
    const sy=clamp(y,top,viewport.bottom),sx=clamp(x,viewport.left,viewport.right)
    const hits=blockHits(rows,x0,anchor,sx,localY(sy))
    const a=new Set(selected),b=new Set(hits)
    for(const r of selected)if(!b.has(r))r.el.classList.remove('block-picked')
    for(const r of hits)if(!a.has(r))r.el.classList.add('block-picked')
    selected=hits
    const originY=clamp(anchor+top-scroller.scrollTop,top,viewport.bottom)
    if(band)Object.assign(band.style,{left:Math.min(x0,sx)+'px',top:Math.min(originY,sy)+'px',
      width:Math.max(2,Math.abs(sx-x0))+'px',height:Math.max(2,Math.abs(sy-originY))+'px'})
  }
  const frame=(t:number)=>{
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
  const refresh=()=>{if(started&&!raf)raf=requestAnimationFrame(frame)}
  const move=(ev:PointerEvent)=>{
    if(ev.pointerId!==pointer)return
    if(!(ev.buttons&1))return finish(false)
    x=ev.clientX;y=ev.clientY
    if(!started){
      if(Math.hypot(x-x0,y-y0)<5)return
      // Let the browser place a caret and select text until a *different*
      // block is reached. The original down event is never cancelled.
      if(fromText){
        const at=document.elementFromPoint(x,y)?.closest('.block[data-bid]')
        if(at===first||(!at&&firstRect&&y>=firstRect.top-3&&y<=firstRect.bottom+3))return
      }
      if(!doc.isConnected||S.drag)return finish(false)
      if(isBlurrable(document.activeElement)&&doc.contains(document.activeElement))document.activeElement.blur()
      if(signal.aborted||!doc.isConnected||S.drag)return finish(false)
      getSelection()?.removeAllRanges()
      $('#format')?.replaceChildren()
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
  const finish=(apply:boolean)=>{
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
    const guard=(ev:MouseEvent)=>{if(ev.detail>0){ev.preventDefault();ev.stopImmediatePropagation()}}
    document.addEventListener('click',guard,{capture:true,once:true})
    setTimeout(()=>document.removeEventListener('click',guard,true),80)
    if(!apply||!doc.isConnected||!selected.length||S.doc?.pages[p.id]!==p)return
    const ids=selected.map(item=>item.id)
    const byId=new Map(p.blocks.map(item=>[item.id,item]))
    const firstId=ids[0],lastId=ids[ids.length-1]
    const [a,b]=localY(y)<anchor?[lastId,firstId]:[firstId,lastId]
    selectBlocks(p,a?byId.get(a):undefined,b?byId.get(b):undefined,ids)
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
