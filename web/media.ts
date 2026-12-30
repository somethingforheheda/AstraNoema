import type {Block,MediaRef,Page} from './types.js'
import type {PosTarget} from './ui.js'
import {S,change,changeSinglePage,typing,title,finishUpload,checkConnection,viewOwner,editablePageTarget} from './state.js'
import {cancelUpload} from './storage.js'
import {safeURL,clamp,importedCaption} from './model.js'
import {placeUploads,uploadEntry,findUploads} from './uploads.js'
import {$,$$,h,div,span,btn,ib,item,note,line,grow,icon,input,pop,pos,modal,dismiss,closeModal,promptEdit,toast,fail,L,stop,download,pickFiles,dragResize,sizeText,focusSoon,isComposingInput} from './ui.js'

import {zoomImage,reveal,animateUI} from './motion.js'
import {setMediaPreloadPolicy,getMediaPreloadPolicy} from './media-preload.js'
import type {MediaPreloadMode,MediaPreloadContext,MediaPreloadPolicy} from './media-preload.js'
import {mountMedia,watchImage,claimLiveMedia,bindMediaState,warmMediaUrl,requestVideoPreview,activateMediaPlayback,retryMedia,isMediaReleased,releaseMediaIn,sweepDetachedMedia} from './media-lifecycle.js'
import type {MediaLoadState} from './media-lifecycle.js'
export type {MediaPreloadMode,MediaPreloadContext,MediaPreloadPolicy}
export {setMediaPreloadPolicy,getMediaPreloadPolicy,releaseMediaIn}
const types={image:['图片','Image','image/*'],video:['视频','Video','video/*'],audio:['音频','Audio','audio/*'],file:['文件','File','']}
type MediaKind=keyof typeof types
type MediaTarget=PosTarget
type PickerOptions={
  onFiles?:(files:File[])=>void|Promise<void>
  tab?:'upload'|'url'
  multiple?:boolean
  align?:'left'|'center'|'right'
  footer?:Node|Node[]
}
type PreviewOptions={alt?:string;thumb?:boolean;eager?:boolean;scopeKey?:string;slotKey?:string}
type ReceiveMedia=(files:MediaRef[])=>void
type UploadJob=ReturnType<typeof uploadEntry>&{
  file:File
  phase:'queued'|'sending'|'failed'
  progress:number
  controller:AbortController
  dock?:HTMLElement|null
  url?:string
  ratio?:number
  error?:string
}
const fileIcon=(k:string)=>k==='file'?'clip':k
const kindName=(k:MediaKind)=>L(...types[k])
function toMediaKind(type:string):MediaKind{
  return type==='image'||type==='video'||type==='audio'||type==='file'?type:'file'
}
export function mediaKind(m:(MediaRef&{type?:string})|null|undefined):MediaKind{
  // Private assets serve SVG as download-only. Keep external image URLs separate.
  if(!m?.url&&(/image\/svg\+xml/i.test(m?.mime||m?.type||'')||/\.svg$/i.test(m?.name||'')))return 'file'
  const type=m?.mime?.split('/')[0]||m?.type?.split('/')[0]
  if(type==='video'||type==='image'||type==='audio')return type
  const source=m?.url||m?.name||''
  const path=source.split(/[?#]/)[0]
  if(/\.(jpe?g|png|webp|gif|bmp|avif|heic|svg)$/i.test(path))return 'image'
  if(/\.(webm|mp4|mov|m4v|ogv)$/i.test(path)||embedURL(source))return 'video'
  if(/\.(mp3|m4a|ogg|wav|aac|flac)$/i.test(path))return 'audio'
  return 'file'
}
export function embedURL(text?:string){
  if(!text||!/^https?:\/\//i.test(text))return ''
  try{
    const u=new URL(text)
    const host=u.hostname.replace(/^www\.|^m\./,'')
    if(['youtube.com','youtu.be','youtube-nocookie.com'].includes(host)){
      const id=host==='youtu.be'?u.pathname.slice(1):u.searchParams.get('v')||u.pathname.match(/^\/(?:embed|shorts)\/([\w-]+)/)?.[1]
      if(id&&/^[\w-]{11}$/.test(id))return 'https://www.youtube-nocookie.com/embed/'+id
    }
    if(['vimeo.com','player.vimeo.com'].includes(host)){
      const id=u.pathname.match(/\/(\d+)(?:\/|$)/)?.[1]
      if(id)return 'https://player.vimeo.com/video/'+id
    }
    if(['bilibili.com','player.bilibili.com'].includes(host)){
      const id=u.pathname.match(/\/(BV\w+)/)?.[1]||u.searchParams.get('bvid')||''
      if(/^BV[A-Za-z0-9]+$/.test(id))return 'https://player.bilibili.com/player.html?bvid='+id+'&autoplay=0'
    }
  }catch{}
  return ''
}
function urlMedia(text:string,kind:MediaKind){
  const url=safeURL(text)
  if(!url)throw Error(L('请输入有效的网址','Enter a valid URL'))
  const u=new URL(url)
  if(kind!=='file'&&u.protocol!=='https:')throw Error(L('嵌入媒体请使用 HTTPS 链接','Use an HTTPS media link'))
  let name=u.hostname
  try{name=decodeURIComponent(u.pathname.split('/').filter(Boolean).at(-1)||name)}catch{}
  const media={url,name,mime:kind==='file'?'application/octet-stream':kind+'/*'}
  if(kind==='file'){const detected=mediaKind(media);if(detected!=='file')media.mime=detected+'/*'}
  return media
}
export function linkMedia(text:string,kind:MediaKind){return urlMedia(text,kind)}
export async function sendFiles(files:readonly File[]|FileList,callback:ReceiveMedia){
  if(!files?.length||!S.store)return
  const abort=new AbortController()
  const progress=h('progress',{max:1,value:0}),text=span('truncate',''),pct=span('meta','')
  const info=div('upload-progress',div('row',icon('upload',16),text,grow(),pct,ib('x',L('取消上传','Cancel upload'),()=>cancelUpload(abort),'tiny',14)),progress)
  const holder=$('.upload-stack')||div('upload-stack')
  if(!holder.isConnected)document.body.append(holder)
  holder.append(info)
  S.uploads=(S.uploads||0)+1
  const result:MediaRef[]=[]
  try{
    for(const file of files){
      if(abort.signal.aborted)break
      text.textContent=(files.length>1?(result.length+1)+'/'+files.length+' · ':'')+file.name
      progress.value=0
      pct.textContent=sizeText(file.size)
      const saved=await S.store.upload(file,(n:number)=>{progress.value=n;pct.textContent=Math.round(n*100)+'%'},abort.signal)
      if(abort.signal.aborted)break
      result.push(saved)
    }
  }catch(e){if(!abort.signal.aborted)fail(e)}
  finally{info.remove();if(!holder.childElementCount)holder.remove();S.uploads--}
  if(result.length)callback(result)
}
const uploadsDisabled=()=>S.store?.config.team&&!S.store.config.upload
const uploadNotice=()=>L('此页面未开放附件上传','File uploads are disabled on this page.')
export function mediaPicker(target:MediaTarget,kind:MediaKind,callback:ReceiveMedia,opts:PickerOptions={}){
  const r=pos(target)
  const receive=(files:File[])=>{
    if(kind==='image'&&!opts.onFiles&&files.some(file=>mediaKind(file)==='file'))
      return toast(L('请选择 PNG、JPEG 或 WebP 等位图。','Choose a raster image such as PNG, JPEG or WebP.'))
    return opts.onFiles?opts.onFiles(files):sendFiles(files,callback)
  }
  const disabled=uploadsDisabled()
  let tab=disabled?'url':opts.tab||'upload'
  function show(){
    const tabItems:readonly ['upload'|'url',string][]=[['upload',L('上传','Upload')],['url',L('嵌入链接','Embed link')]]
    const switcher=div('tabs',
      ...tabItems.filter(([key])=>!disabled||key!=='upload').map(([key,name])=>btn(null,name,()=>{tab=key;show()},'tab-btn '+(tab===key?'selected':''))))
    const body=div('media-picker-body')
    if(disabled)body.append(note(uploadNotice()))
    let focus
    if(tab==='upload'){
      const choose=btn(null,opts.multiple?L('选择文件','Choose files'):L('选择','Choose ')+kindName(kind),async()=>{
        const files=await pickFiles(types[kind][2],opts.multiple)
        if(!files.length)return
        dismiss();await receive(files)
      },'btn primary wide-btn')
      const hint=note(L('或将文件拖到这里','Or drag a file here')+(S.store?.config.maxFile?' · '+sizeText(S.store.config.maxFile):
        S.store?.private?L('。大文件中断后，重选同一文件可续传。','. Re-select an interrupted large file to resume.'):''))
      body.append(choose,hint)
      body.ondragover=e=>{stop(e);body.classList.add('drop-over')}
      body.ondragleave=()=>body.classList.remove('drop-over')
      body.ondrop=e=>{stop(e);dismiss();if(e.dataTransfer)receive([...e.dataTransfer.files].slice(0,opts.multiple?undefined:1))}
    }else{
      const save=()=>{
        try{const media=urlMedia(field.value,kind);dismiss();callback([media])}catch(e){fail(e)}
      }
      const field=input('',L('粘贴链接…','Paste a link…'),null,{onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);save()}}})
      focus=field
      body.append(field,btn(null,L('嵌入','Embed ')+kindName(kind),save,'btn primary wide-btn'))
      if(kind==='video')body.append(note(L('支持视频直链、哔哩哔哩、YouTube 和 Vimeo。','Use a direct video URL, Bilibili, YouTube or Vimeo.')))
    }
    pop(r,[switcher,body,opts.footer],{width:410,focus,align:opts.align||'center'})
  }
  show()
}
export async function saveMedia(m:MediaRef){
  if(m.url){
    const url=safeURL(m.url)
    if(url)window.open(url,'_blank','noopener,noreferrer')
  }else if(m.asset&&S.store){
    const store=S.store, key=m.asset, name=m.name||'attachment'
    const current=viewOwner(), access=S.team?.access
    const valid=()=>current()&&S.team?.access===access&&m.asset===key&&!m.url
    if(store.private&&mediaKind(m)==='file'&&S.team?.cachedFile){
      const cached=await S.team.cachedFile(key)
      if(!valid())return
      if(cached){download(cached.blob,name,cached.signal);return}
    }
    const url=await store.url(m)
    if(valid()&&url)download(url,name)
  }
}
const ASSET_ID_PATTERN=/^[a-z0-9]{10,80}$/i
const SAFE_DATA_IMAGE_PATTERN=/^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i
function syncPosterURL(poster?:string):string{
  if(typeof poster!=='string')return ''
  const raw=poster.trim()
  if(!raw)return ''
  if(/^\/(?!\/)[^\s\\]+$/.test(raw))return raw
  if(SAFE_DATA_IMAGE_PATTERN.test(raw))return raw
  if(/^https?:\/\//i.test(raw))return safeURL(raw)
  return ''
}
async function resolvePosterURL(poster?:string):Promise<string>{
  const direct=syncPosterURL(poster)
  if(direct)return direct
  if(typeof poster!=='string')return ''
  const raw=poster.trim()
  if(ASSET_ID_PATTERN.test(raw)){
    try{return (await S.store?.url({asset:raw}))||''}catch{return ''}
  }
  return ''
}
function makeMediaThumb(kind:'video'|'audio',alt:string,name?:string):HTMLElement{
  const el=div('media-object thumbnail media-'+kind+'-thumb',icon(kind,24),
    name?span('media-thumb-label truncate',name):null)
  el.setAttribute('role','img')
  el.setAttribute('aria-label',alt||kindName(kind))
  return el
}
function makeMediaStage(el:HTMLMediaElement,kind:'video'|'audio',m:MediaRef):HTMLElement{
  const isVideo=kind==='video'
  const label=(isVideo?L('播放视频','Play video'):L('播放音频','Play audio'))+(m.name?' '+m.name:'')
  const trigger=h('button',{
    type:'button',class:isVideo?'media-play-trigger':'media-audio-trigger','aria-label':label,
    onpointerdown:()=>{warmMediaUrl(el)},onclick:(e:MouseEvent)=>{e.stopPropagation();activateMediaPlayback(el)},
  },isVideo?[div('media-play-badge',icon('play',22)),m.name?span('media-play-name truncate',m.name):null]
    :[icon('play',16),span('truncate',m.name||L('播放音频','Play audio'))])
  bindMediaState(el,(state:MediaLoadState,node:HTMLMediaElement,activated:boolean)=>{
    trigger.hidden=state==='ready'||state==='playing'||state==='error'||state==='released'
      ||activated||node.readyState>=1||!node.paused||(!isVideo&&Boolean(node.getAttribute('src')))
  })
  return div(isVideo?'media-stage':'media-stage media-stage-audio',el,trigger)
}
// Share a single reachability check across all failed previews in a long note.
const pendingPreviews=new Map<HTMLElement,{retry:()=>void;label:HTMLElement}>()
let retryTimer:ReturnType<typeof setTimeout>|undefined,retryDelay=1000,reconnectListening=false
function syncReconnectListener():void{
  if(typeof document==='undefined'||typeof document.addEventListener!=='function')return
  if(pendingPreviews.size&&!reconnectListening){
    reconnectListening=true
    document.addEventListener('ink:reconnected',resumePreviews)
  }else if(!pendingPreviews.size&&reconnectListening){
    reconnectListening=false
    document.removeEventListener('ink:reconnected',resumePreviews)
  }
}
function resumePreviews(){
  clearTimeout(retryTimer);retryTimer=undefined;retryDelay=1000
  const jobs=[...pendingPreviews.values()]
  pendingPreviews.clear()
  syncReconnectListener()
  for(const job of jobs)job.retry()
}
function schedulePreviews(){
  syncReconnectListener()
  if(retryTimer||!pendingPreviews.size)return
  retryTimer=setTimeout(async()=>{
    for(const item of pendingPreviews.keys())if(!item.isConnected)pendingPreviews.delete(item)
    if(!pendingPreviews.size){retryTimer=undefined;retryDelay=1000;syncReconnectListener();return}
    if(await checkConnection()){
      resumePreviews()
    }else{
      for(const {label} of pendingPreviews.values())label.textContent=L('连接已断开，等待重连','Waiting for the private connection')
      retryTimer=undefined
      retryDelay=Math.min(12000,retryDelay*2)
      schedulePreviews()
    }
  },retryDelay)
}
export function previewNode(m:MediaRef,kind:MediaKind=mediaKind(m),options:PreviewOptions={}):HTMLElement{
  const alt=options.alt||m.name||''
  const external=kind==='video'&&embedURL(m.url)
  if(external&&!options.thumb){
    // Team disallows third-party frames. Use a normal link without loading a remote player or poster.
    if(S.team){
      const host=new URL(external).hostname
      const site=host==='www.youtube-nocookie.com'?'YouTube':host==='player.vimeo.com'?'Vimeo':L('哔哩哔哩','Bilibili')
      return h('a',{class:'bookmark video-link',href:safeURL(m.url),title:m.name,target:'_blank',rel:'noopener noreferrer',referrerpolicy:'no-referrer'},
        icon('video',21),div('grow',div('truncate bookmark-title',L('在 '+site+' 观看','Watch on '+site)),
          m.name&&div('truncate muted',m.name)),icon('external',16))
    }
    return h('iframe',{class:'video-embed',loading:'lazy',src:external,title:alt,allow:'fullscreen; picture-in-picture; encrypted-media',allowfullscreen:'',referrerpolicy:'no-referrer',sandbox:'allow-scripts allow-same-origin allow-presentation'})
  }
  if(kind==='file'||external)return btn(fileIcon(kind),m.name||L('附件','Attachment'),()=>saveMedia(m).catch(fail),'file-preview')
  if(options.thumb&&(kind==='video'||kind==='audio')){
    const fallback=()=>makeMediaThumb(kind,alt,m.name)
    if(kind==='video'&&m.poster){
      const direct=syncPosterURL(m.poster)
      if(direct||ASSET_ID_PATTERN.test(m.poster.trim())){
        const img=h('img',{alt:alt||L('视频封面','Video poster'),draggable:false,loading:options.eager?'eager':'lazy',decoding:'async',referrerpolicy:'no-referrer'})
        img.className='media-object thumbnail'
        const swap=()=>{if(img.parentNode)img.replaceWith(fallback())}
        img.addEventListener('error',swap,{once:true})
        if(direct)img.src=direct
        else void resolvePosterURL(m.poster).then(url=>{if(!url)swap();else if(img.isConnected||img.parentNode)img.src=url})
        return img
      }
    }
    return fallback()
  }
  const mediaProps={controls:true,preload:'none',playsinline:'','aria-label':alt}
  const node:HTMLImageElement|HTMLMediaElement=kind==='image'
    ?h('img',{alt,draggable:false,loading:options.eager?'eager':'lazy',decoding:'async',referrerpolicy:'no-referrer'})
    :kind==='video'?h('video',mediaProps):h('audio',mediaProps)
  node.className='media-object '+(options.thumb?'thumbnail':'')
  if(!options.thumb&&['image','video'].includes(kind)&&m.ratio!==undefined&&Number.isFinite(m.ratio)&&m.ratio>0)node.style.aspectRatio='auto '+m.ratio
  let attempts=0,card:HTMLElement|null=null
  const loadImage=async()=>{
    try{
      const url=await S.store?.url(m)
      if(!url){unavailable();return}
      node.src=url
      if(m.asset&&!m.url&&S.store?.private&&node instanceof HTMLImageElement)watchImage(node)
    }catch{unavailable()}
  }
  const retry=()=>{
    if(!card)return
    pendingPreviews.delete(card)
    syncReconnectListener()
    if(!card.isConnected)return
    card.replaceWith(node)
    card=null
    if(kind==='image')void loadImage()
    else if(node instanceof HTMLMediaElement)retryMedia(node)
  }
  function unavailable(){
    if(card||!node.parentNode)return
    if(kind!=='image'&&node instanceof HTMLMediaElement&&isMediaReleased(node))return
    const auto=S.store?.private&&m.asset&&!m.url&&attempts++<3
    const label=span('',auto?L('正在重试加载','Retrying preview'):L('预览加载失败','Preview unavailable'))
    const manual=()=>{attempts=0;retry()}
    const replacement:HTMLElement=options.thumb?btn(fileIcon(kind),'',manual,'tiny',L('重新加载','Retry')):
      div('media-error',icon('alert',18),label,
        btn('refresh',L('重试','Retry'),manual,'btn border small'),
        btn('download',L('打开原文件','Open original'),()=>saveMedia(m).catch(fail),'btn border small'))
    card=replacement
    node.replaceWith(card)
    if(auto){pendingPreviews.set(card,{retry,label});schedulePreviews()}
  }
  if(kind==='image'){
    node.addEventListener('error',()=>{if(node.hasAttribute('src'))unavailable()})
    node.addEventListener('load',()=>{attempts=0})
    void loadImage()
    return node
  }
  const mediaEl=node as HTMLMediaElement
  const poster=kind==='video'&&typeof m.poster==='string'?m.poster.trim():''
  mountMedia(mediaEl,m,kind,{
    showPoster:poster?()=>{
      const direct=syncPosterURL(poster)
      if(direct)mediaEl.setAttribute('poster',direct)
      else if(ASSET_ID_PATTERN.test(poster)){
        void resolvePosterURL(poster).then(url=>{if(url&&!isMediaReleased(mediaEl))mediaEl.setAttribute('poster',url)})
      }
    }:undefined,
    eager:Boolean(options.eager),
    scopeKey:options.scopeKey,
    slotKey:options.slotKey,
    isErrorCardActive:()=>Boolean(card&&card.isConnected),
    onUnavailable:unavailable,
    onResetAttempts:()=>{attempts=0},
  })
  return mediaEl
}
export function lightbox(media:MediaRef|MediaRef[],index=0,kind?:MediaKind,origin:Element|null=null){
  const items=Array.isArray(media)?media:[media]
  const m=items[index],type=kind||mediaKind(m)
  const content=previewNode(m,type,{eager:true,scopeKey:'lightbox'})
  let zoom=1,rotation=0,dx=0,dy=0
  const scale=span('zoom-display','100%')
  const draw=()=>{
    const rotated=rotation%180!==0
    const maxX=(rotated?content.offsetHeight:content.offsetWidth)*Math.max(0,zoom-1)/2
    const maxY=(rotated?content.offsetWidth:content.offsetHeight)*Math.max(0,zoom-1)/2
    dx=clamp(dx,-maxX,maxX);dy=clamp(dy,-maxY,maxY)
    content.style.transform='translate('+dx+'px,'+dy+'px) rotate('+rotation+'deg) scale('+zoom+')'
    scale.textContent=Math.round(zoom*100)+'%'
  }
  const zoomBy=(n:number)=>{zoom=clamp(zoom+n,.25,6);if(zoom<=1){dx=dy=0}draw()}
  const navigate=(n:number):void=>lightbox(items,(index+n+items.length)%items.length)
  const imageTools=type==='image'?[ib('minus',L('缩小','Zoom out'),()=>zoomBy(-.25)),btn(null,scale,()=>{zoom=1;dx=dy=0;rotation=0;draw()},'btn small'),ib('plus',L('放大','Zoom in'),()=>zoomBy(.25)),ib('refresh',L('旋转','Rotate'),()=>{rotation+=90;draw()})]:null
  if(type==='image'){
    content.ondblclick=()=>zoomBy(zoom>1?1-zoom:1)
    content.onwheel=e=>{stop(e);zoomBy(e.deltaY<0?.15:-.15)}
    const endPan=()=>{content.onpointermove=null;content.onpointerup=null;content.onpointercancel=null;content.onlostpointercapture=null}
    content.onpointerdown=e=>{
      if(e.button!==0)return
      // Keep pointer-up on the image even at 100%, or a swipe clicks the backdrop.
      content.setPointerCapture?.(e.pointerId)
      if(zoom<=1)return
      const x=e.clientX-dx,y=e.clientY-dy
      content.onpointermove=ev=>{dx=ev.clientX-x;dy=ev.clientY-y;draw()}
      content.onpointerup=endPan
      content.onpointercancel=endPan
      content.onlostpointercapture=endPan
    }
  }
  const onKey=(e: KeyboardEvent)=>{
    if(e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return
    if(type==='image'){
      if(['+','=','-'].includes(e.key)){stop(e);zoomBy(e.key==='-'?-.25:.25);return}
      if(e.key==='0'){stop(e);zoom=1;dx=dy=0;rotation=0;draw();return}
      if(e.key==='r'||e.key==='R'){stop(e);rotation+=90;draw();return}
    }
    if(items.length>1&&['ArrowLeft','ArrowRight'].includes(e.key)){stop(e);navigate(e.key==='ArrowLeft'?-1:1)}
  }
  const stage=div('lightbox-stage',content)
  stage.onclick=e=>{if(e.target===stage)closeModal()}
  const counter=items.length>1?span('meta',`${index+1} / ${items.length}`):null
  const box=modal([div('lightbox-bar',span('truncate',m.name),counter,grow(),imageTools,
      ib(m.url?'external':'download',L('打开原文件','Open original'),()=>saveMedia(m).catch(fail)),
      ib('x',L('关闭','Close'),closeModal)),stage,
    items.length>1?[ib('left',L('上一个','Previous'),()=>navigate(-1),'prev'),ib('right',L('下一个','Next'),()=>navigate(1),'next')]:null
  ],{cls:'lightbox',width:innerWidth,focus:false,title:m.name,close:()=>{document.removeEventListener('keydown',onKey);releaseMediaIn(stage)}})
  document.addEventListener('keydown',onKey)
  if(type==='video'&&content instanceof HTMLMediaElement)requestVideoPreview(content)
  if(type==='image'&&content instanceof HTMLImageElement)zoomImage(box,content,origin)
}
export function fileList(media:MediaRef[]|null|undefined,changeList?:((next:MediaRef[],index:number)=>void)|null){
  const files=media||[]
  return div('file-list',files.map((m,i)=>{
    const kind=mediaKind(m)
    return div('file-row',btn(null,[kind==='image'?previewNode(m,kind,{thumb:true}):icon(fileIcon(kind),18),span('truncate',m.name)],(_e:MouseEvent,t:HTMLButtonElement)=>lightbox(files,i,kind,$('img',t)),'file-name'),grow(),
      ib(m.url?'external':'download',L('下载','Download'),()=>saveMedia(m).catch(fail),'tiny',16),
      changeList?ib('x',L('移除','Remove'),()=>changeList(files.filter((_,j)=>i!==j),i),'tiny',16):null)
  }))
}
export function pickBlockMedia(target:MediaTarget,p:Page,b:Block){
  const locate=()=>{
    const page=S.doc?.pages[p.id],slot=page?.blocks.find(x=>x.id===b.id)
    if(page&&slot&&!page.locked&&slot.type===b.type)return {page,slot}
  }
  mediaPicker(target,toMediaKind(b.type),([file])=>{
    const match=locate()
    if(!match)return
    const {page,slot}=match
    change(title(page),()=>{
      delete slot.upload
      slot.media=file
      if(slot.type!=='file'&&mediaKind(file)!=='file')slot.type=mediaKind(file)
    },true,page,'','page')
  },{onFiles:files=>{
    const match=locate()
    if(match)insertMedia(match.page,match.page.blocks.indexOf(match.slot),files,{target:b.id})
  }})
}
// Resolve the latest block, but never attach an old draft to a different
// image or URL, or silently overwrite a collaborator's edit of the same field.
export function editBlockLabel(p:Page,b:Block,key:'alt'|'href'|'name',heading:string){
  const current=editablePageTarget(p)
  const source=(block:Block)=>block.type==='bookmark'?block.url:block.media?.asset||block.media?.url
  const id=b.id,type=b.type,original=b[key]||'',media=source(b)
  promptEdit(heading,original,input=>{
    const page=current(),target=page?.blocks.find(x=>x.id===id)
    const next=key==='href'?safeURL(input):input
    if(key==='href'&&input.trim()&&!next){
      toast(L('请填写有效的网页链接，或留空移除链接','Enter a valid web address or leave it empty to remove the link.'))
      return false
    }
    if(!page||!target||target.type!==type||source(target)!==media||
       (target[key]||'')!==original&&target[key]!==next){
      toast(L('区块或权限已变化，未保存。输入内容仍在此处。','The block or access changed. Your draft is still here.'))
      return false
    }
    if((target[key]||'')===next)return true
    let applied=false
    change(title(page),()=>{target[key]=next;applied=true},true,page,'','page')
    return applied
  })
}

export function mediaBlock(p:Page,b:Block,locked=false):HTMLElement{
  const m=b.media,kind=m?.asset&&mediaKind(m)==='file'?'file':toMediaKind(b.type)
  if(b.upload)return uploadSlot(p,b,locked,b.upload)
  const replace=(target:MediaTarget)=>pickBlockMedia(target,p,b)
  if(!m)return btn(fileIcon(kind),L('添加','Add ')+kindName(kind),(_e:MouseEvent,t:HTMLButtonElement)=>!locked&&replace(t),'upload-btn')
  const view=div('media-wrap align-'+(b.align||'center'))
  const figure=h('figure',{class:'media-figure media-'+kind,style:{width:clamp(Number(b.width)||100,12,100)+'%'}})
  const following=p.blocks[p.blocks.indexOf(b)+1]
  const generated=p.notionLayout&&importedCaption(b,following)
  const syncCaption=()=>{
    if(!isComposingInput(caption)&&caption.innerText!==b.caption)typing(p,b.id+'caption',()=>b.caption=caption.innerText)
  }
  let caption=h('figcaption',{contenteditable:locked?'false':'plaintext-only','data-placeholder':L('添加说明…','Write a caption…'),
    hidden:!b.caption||!!generated,oninput:syncCaption,oncompositionend:syncCaption,onkeydown:(e:KeyboardEvent)=>{if(!e.isComposing&&e.key==='Enter'&&!e.shiftKey){stop(e);caption.blur()}},
    onblur:()=>{caption.hidden=!caption.innerText}},generated?'':b.caption||'')
  const setLayout=(patch:{width:number}|{align:string})=>{
    if(locked||!view.isConnected||p.locked||p.id!==(S.peekId||S.pageId)||S.team&&!S.team.canEdit(p)||
       !p.blocks.includes(b)||b.media!==m)return false
    let applied=false
    changeSinglePage(p,()=>{Object.assign(b,patch);applied=true})
    if(!applied||S.doc?.pages[p.id]!==p)return false
    if('align' in patch)view.className='media-wrap align-'+patch.align
    else figure.style.width=patch.width+'%'
    if(p.db)S.recordBodyChanged?.(p,true)
    return true
  }
  const menu=(target:HTMLElement)=>{
    pop(target,[
      !locked&&['image','video'].includes(kind)?[div('choices',...['Left','Center','Right'].map((x,i)=>btn('align'+x,[L('靠左','Left'),L('居中','Center'),L('靠右','Right')][i],()=>{
        dismiss()
        const align=x.toLowerCase()
        if((b.align||'center')!==align)setLayout({align})
      },'btn '+((b.align||'center')===x.toLowerCase()?'active':'')))),line()]:null,
      item('maximize',L('查看原件','View original'),()=>lightbox(m,0,kind,$('img',figure))),
      item(m.url?'external':'download',m.url?L('打开链接','Open link'):L('下载','Download'),()=>saveMedia(m).catch(fail)),
      !locked?[item('refresh',L('替换','Replace'),()=>replace(pos(figure))),
        item('text',L('添加说明','Caption'),()=>{
          if(generated==='paragraph'||following?.mediaCaption)return S.focusBlock?.(p,following,'end')
          caption.hidden=false;focusSoon(caption)
        }),
        kind==='image'?item('link',L('添加链接','Add link'),()=>editBlockLabel(p,b,'href',L('图片链接','Image link'))):null,
        kind==='image'?item('pen',L('替代文字','Alt text'),()=>editBlockLabel(p,b,'alt',L('替代文字','Alt text'))):null,
        line(),item('trash',L('删除','Delete'),()=>S.removeBlock?.(p,b),null,'danger')]:null
    ],{align:'right',width:225})
  }
  if(kind==='file'){
    figure.append(btn('clip',[span('truncate',m.name),span('meta',m.size?sizeText(m.size):'')],()=>saveMedia(m).catch(fail),'upload-btn file-link'))
  }else{
    const altText=b.alt||b.caption
    const slotKey=(kind==='video'||kind==='audio')?p.id+'\0'+b.id+'\0'+kind+'\0'+String(m.asset||m.url||''):''
    const live=slotKey?claimLiveMedia(slotKey,p.id):null
    const obj=live||previewNode(m,kind,{alt:altText,scopeKey:p.id+':'+b.id,slotKey})
    if(live){
      live.setAttribute('aria-label',altText||m.name||'')
      if(kind==='video'&&m.ratio!==undefined&&Number.isFinite(m.ratio)&&m.ratio>0)live.style.aspectRatio='auto '+m.ratio
    }
    if(kind==='image')obj.onclick=e=>{
      e.stopPropagation()
      if(safeURL(b.href))window.open(safeURL(b.href),'_blank','noopener,noreferrer')
      else lightbox(m,0,kind,obj)
    }
    if((kind==='video'||kind==='audio')&&obj instanceof HTMLMediaElement)figure.append(makeMediaStage(obj,kind,m))
    else figure.append(obj)
    if(!locked&&kind!=='audio')for(const side of [-1,1]){
      const handle=div('media-handle '+(side===1?'right':'left'))
      handle.onpointerdown=e=>{
        if(e.button!==0||!e.isPrimary)return
        const w=pos(figure).width,container=pos(view).width
        if(!container)return
        const current=editablePageTarget(p)
        const reset=()=>{figure.style.width=clamp(Number(b.width)||100,12,100)+'%'}
        const initial=b.width||100
        let next=initial
        dragResize(e,(dx:number)=>{
          next=dx===0?initial:clamp(Math.round((w+dx*side*((b.align||'center')==='center'?2:1))*100/container),Math.min(100,12000/container),100)
          figure.style.width=next+'%'
        },()=>{
          if(next===initial||!figure.isConnected||current()!==p||!p.blocks.includes(b)||b.media!==m||(b.width||100)!==initial)return reset()
          if(!setLayout({width:next}))reset()
        },reset)
      }
      handle.ondblclick=()=>{if((b.width||100)!==100)setLayout({width:100})}
      figure.append(handle)
    }
  }
  const actions=div('media-tools',kind!=='file'?ib('maximize',L('查看','View'),()=>lightbox(m,0,kind,$('img',figure)),'',16):null,
    ib(m.url?'external':'download',L('打开原文件','Open original'),()=>saveMedia(m).catch(fail),'',16),
    ib('more',L('更多','More'),(_e:MouseEvent,t:HTMLButtonElement)=>menu(t),'',16))
  figure.append(actions,caption);view.append(figure)
  return view
}

const jobs=new Map<string,UploadJob>()
function releaseJob(job:UploadJob,completed=false){
  jobs.delete(job.marker.id)
  if(!completed)job.controller.abort()
  if(!completed)job.dock?.remove()
  if(job.url)URL.revokeObjectURL(job.url)
}
export function reconcileUploads(){
  sweepDetachedMedia()
  for(const card of pendingPreviews.keys())if(!card.isConnected)pendingPreviews.delete(card)
  syncReconnectListener()
  if(!jobs.size)return
  const live=new Set(findUploads(S.doc).map(({b})=>b.upload?.id))
  for(const [id,job] of jobs)if(!live.has(id))releaseJob(job)
  queueMicrotask(()=>{for(const job of jobs.values())if(job.dock)paintUpload(job)})
}
function jobNodes(id:string):HTMLElement[]{
  return $$('.upload-slot').filter(el=>el.dataset.transfer===id)
}
function paintUpload(job:UploadJob){
  const waiting=job.phase==='queued'
  const finalizing=job.progress>=1
  const phase=waiting?L('等待上传','Queued'):finalizing?L('正在保存…','Saving…'):
    S.store?.private?L('正在上传','Uploading'):L('正在保存','Saving')
  const percent=Math.min(99,Math.floor(job.progress*100))+'%'
  const nodes=jobNodes(job.marker.id)
  const visible=nodes.some(el=>{
    const rect=pos(el),frame=pos(el.closest('.scroller')||document.documentElement)
    return rect.bottom>frame.top&&rect.top<frame.bottom
  })
  if(job.dock){
    job.dock.hidden=visible
    nodes.push(job.dock)
  }
  for(const el of nodes){
    const progress=$<HTMLProgressElement>('progress',el)
    if(!progress)continue
    progress.value=job.progress
    const stateEl=$('.transfer-state',el)
    if(stateEl)stateEl.textContent=phase
    const pctEl=$('.transfer-pct',el)
    if(pctEl)pctEl.textContent=waiting||finalizing?'':percent
  }
}
function refreshSlot(p:Page,b:Block,id:string){
  // Only swap the body of this block. Leave the user's current selection, IME and scroll alone.
  for(const slot of jobNodes(id)){
    const el=slot.closest<HTMLElement>('.block')
    if(el?.dataset.bid!==b.id||el.closest<HTMLElement>('[data-doc]')?.dataset.doc!==p.id)continue
    el.classList.remove('b-video','b-image','b-audio','b-file')
    el.classList.add('b-'+b.type)
    const next=mediaBlock(p,b,p.locked)
    el.classList.toggle('uploading',!!b.upload)
    slot.replaceWith(next)
    const media=next.querySelector('video,img,audio')
    if(!media)reveal(next,0,4)
    else media.addEventListener(media.tagName==='IMG'?'load':'loadedmetadata',()=>reveal(media,0,3,270),{once:true})
  }
}
function cancelSlot(p:Page,b:Block){
  if(p.locked||!b.upload)return
  const id=b.upload.id
  const job=jobs.get(id)
  if(job&&p.blocks.includes(b))cancelUpload(job.controller)
  if(!b.media){
    const at=p.blocks.indexOf(b)
    if(at<0)return
    if(p.blocks.length===1||b.columns||p.blocks[at+1]?.type!=='text')return S.removeBlock?.(p,b)
    change(title(p),()=>p.blocks.splice(at,1),false,p,'','page')
    for(const node of jobNodes(id)){
      const row=node.closest<HTMLElement>('.block')
      if(row?.dataset.bid===b.id&&row.closest<HTMLElement>('[data-doc]')?.dataset.doc===p.id)row.remove()
    }
  }else{
    change(title(p),()=>delete b.upload,false,p,'','page')
    refreshSlot(p,b,id)
  }
  reconcileUploads()
}
function uploadSlot(p:Page,b:Block,locked:boolean,{id,name,size}:UploadJob['marker']){
  const job=jobs.get(id)
  const kind=job?.kind||b.type
  const visual=kind==='video'||kind==='image'
  const failed=!job||job.phase==='failed'
  const shell=h('div',{class:'upload-slot align-'+(b.align||'center'),'data-transfer':id})
  const card=h('div',{class:'upload-card'+(visual?' visual':'')+(failed?' failed':''),
    style:{width:clamp(Number(b.width)||100,12,100)+'%'},'aria-busy':String(!failed)})
  if(visual){
    card.style.aspectRatio=String(job?.ratio||16/9)
    card.append(icon(kind,36))
    if(job?.url){
      const onReady=(preview:HTMLElement,ratio:number)=>{
        if(!Number.isFinite(ratio)||ratio<=0||!card.isConnected)return
        const focused=document.activeElement
        const writing=focused&&focused.matches('.rich')&&card.closest('[data-doc]')===focused.closest('[data-doc]')&&
          !!(card.compareDocumentPosition(focused)&Node.DOCUMENT_POSITION_FOLLOWING)
        const y=writing?pos(focused).top:0
        job.ratio=ratio
        card.style.aspectRatio=String(ratio)
        if(writing&&focused){
          const scroll=focused.closest('.scroller')
          if(scroll)scroll.scrollTop+=pos(focused).top-y
        }
        preview.classList.add('ready')
      }
      if(kind==='video'){
        const preview=h('video',{preload:'metadata',muted:true,playsinline:''})
        preview.className='upload-preview'
        preview.draggable=false
        preview.setAttribute('aria-hidden','true')
        preview.addEventListener('loadedmetadata',()=>onReady(preview,preview.videoWidth/preview.videoHeight),{once:true})
        preview.src=job.url
        card.append(preview)
      }else{
        const preview=h('img',{alt:''})
        preview.className='upload-preview'
        preview.draggable=false
        preview.setAttribute('aria-hidden','true')
        preview.addEventListener('load',()=>onReady(preview,preview.naturalWidth/preview.naturalHeight),{once:true})
        preview.src=job.url
        card.append(preview)
      }
    }
  }
  const cancel=locked?null:ib('x',failed?L('移除占位','Remove placeholder'):L('取消上传','Cancel upload'),()=>cancelSlot(p,b),'tiny',16)
  const details=div('upload-details',div('row',icon(fileIcon(kind),17),span('truncate grow',name),span('upload-size',sizeText(size)),cancel))
  if(failed){
    const retry=()=>{if(job)runUpload(job);else pickBlockMedia(card,p,b)}
    details.append(div('row',span('grow upload-reason',job?.error||L('上传中断，请重新选择原文件','Interrupted. Select the original file to resume.')),
      !locked?btn('refresh',job?L('重试','Retry'):L('重新选择','Select file'),retry,'btn small border'):null))
  }else{
    details.append(div('row',span('transfer-state'),h('progress',{max:1,value:job.progress,'aria-label':name}),span('transfer-pct')))
    queueMicrotask(()=>{if(shell.isConnected)paintUpload(job)})
  }
  card.append(details)
  details.addEventListener('mousedown',e=>{if(e.target instanceof Element&&e.target.closest('button'))e.preventDefault()})
  shell.append(card)
  return shell
}
async function runUpload(job:UploadJob){
  const {id,name}=job.marker
  if(!jobs.has(id)||job.phase==='sending'||!S.store)return
  const retry=job.phase==='failed'
  job.phase='sending';job.progress=0
  if(retry)for(const {p,b} of findUploads(S.doc))if(b.upload?.id===id)refreshSlot(p,b,id)
  const cancel=()=>{
    for(const {p,b} of findUploads(S.doc))if(b.upload?.id===id)cancelSlot(p,b)
  }
  const dock=div('upload-progress',div('row',icon('upload',16),span('truncate grow',name),span('transfer-state meta'),span('transfer-pct meta'),
    ib('x',L('取消上传','Cancel upload'),cancel,'tiny',14)),
    h('progress',{max:1,value:0,'aria-label':name}))
  job.dock=dock
  const holder=$('.upload-stack')||div('upload-stack')
  if(!holder.isConnected)document.body.append(holder)
  holder.append(dock)
  const onScroll=()=>paintUpload(job)
  document.addEventListener('scroll',onScroll,true)
  S.uploads=(S.uploads||0)+1
  let updated
  try{
    paintUpload(job)
    const media=await S.store.upload(job.file,(n:number)=>{job.progress=n;paintUpload(job)},job.controller.signal)
    if(!jobs.has(id)||job.controller.signal.aborted)return
    updated=finishUpload(id,{kind:job.kind,media:job.ratio?{...media,ratio:job.ratio}:media})
    releaseJob(job,true)
  }catch(err){
    if(job.controller.signal.aborted)return
    job.phase='failed'
    job.error=err instanceof Error&&err.name==='QuotaExceededError'?L('此浏览器的存储空间不足','Browser storage is full'):(err instanceof Error&&err.message)||L('上传失败','Upload failed')
    for(const {p,b} of findUploads(S.doc))if(b.upload?.id===id)refreshSlot(p,b,id)
  }finally{
    document.removeEventListener('scroll',onScroll,true)
    job.dock=null;S.uploads--
    dock.inert=true
    animateUI(dock,[{opacity:1},{translate:'0 8px',opacity:0}],145,'ease-in',()=>{
      dock.remove();if(!holder.childElementCount)holder.remove()
    })
  }
  for(const {p,b} of updated||[])refreshSlot(p,b,id)
}
export async function insertMedia(p:Page,at:number,files:ArrayLike<File>,opts:{target?:string;before?:boolean}={}){
  if(p.database||p.locked||!files?.length||p!==S.doc?.pages[p.id]||S.status==='conflict')return
  if(uploadsDisabled()){fail(new Error(uploadNotice()));return}
  const anchor=p.blocks[at]
  const target=opts.target||(files.length===1&&anchor&&!anchor.media&&!anchor.upload&&Object.hasOwn(types,anchor.type)?anchor.id:null)
  const batch=Array.from(files,(file):UploadJob=>{
    const kind=target&&anchor?.type==='file'?'file':mediaKind(file)
    return {...uploadEntry(file,kind),file,phase:'queued',progress:0,controller:new AbortController()}
  })
  let line:Block|null|undefined
  change(title(p),()=>{
    line=placeUploads(p,at,batch,{...opts,target})
    for(const job of batch){
      jobs.set(job.marker.id,job)
      if(['video','image'].includes(job.kind))job.url=URL.createObjectURL(job.file)
    }
  },true,p,'','page')
  if(line)S.focusBlock?.(p,line,0)
  for(const job of batch)await runUpload(job)
}
