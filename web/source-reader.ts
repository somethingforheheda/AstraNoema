// Local input only. Keep source paragraphs, citation targets and personal
// annotations separate. Only escaped text is ever sent to the editor.
import type {Block,Page} from './types.js'
import {block,blockSubtreeEnd,newPage,parseDelimited,uid} from './model.js'
import {parseMarkdown,plain,textHTML} from './rich.js'
import {L} from './ui.js'

export const sourceByteLimit=2*1024*1024
export type Passage={
  key:string
  type:string
  text:string
  location?:string
  highlighted?:string
  note?:string
}
export type Source={
  kind:'article'|'highlights'
  title:string
  url:string
  identifier?:string
  author?:string
  parts:Passage[]
}
export type Reading={sources:Source[],warnings:string[]}
export type Capture={source:Source,warnings:string[]}
export type Citation={index:number,copy:boolean,note:string}
type Row=Record<string,unknown>
type PassageBlock={part:Passage,body:Block}

const encoder=new TextEncoder()
const trim=(s:string)=>s.replace(/\r\n?/g,'\n').trim()
const oneLine=(s:string)=>s.replace(/\s+/g,' ').trim()
const limit=()=>Error(L('一次最多读取 2 MB、5,000 个段落和 100 个来源。请分批导入。','Import up to 2 MB, 5,000 passages and 100 sources at a time.'))
const invalid=()=>Error(L('摘录格式不完整。请检查出处、摘录正文与位置。','Check the source, highlight text and location.'))
function bounded(s:string,max=512){
  if(!s||s.length>max||s.includes('\0'))throw invalid()
  return s
}
function sourceText(raw:string,tsv=false){
  if(raw.length>sourceByteLimit||encoder.encode(raw).length>sourceByteLimit)throw limit()
  const text=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  if(!tsv)return bounded(text.trim(),sourceByteLimit)
  // A terminal tab is a real column separator, even just before CRLF.
  // Remove surrounding whitespace only up to the first/last cell boundary.
  let first=0,last=text.length
  while(first<last&&text[first]!=='\t'&&!text[first].trim())first++
  while(last>first&&text[last-1]!=='\t'&&!text[last-1].trim())last--
  return bounded(text.slice(first,last),sourceByteLimit)
}
function validURL(s:string){
  try{
    if(s.length>4096||!/^https?:\/\//i.test(s)||/[\u0000-\u0020\\]/.test(s))return ''
    const u=new URL(s)
    if(u.username||u.password)return ''
    return u.href.length<=4096?u.href:''
  }catch{return ''}
}
export function sourceURL(url:string){
  const value=validURL(url.trim())
  if(!value)throw Error(L('请填写原始网址，使用 http 或 https 且不含账号密码。','Enter an HTTP or HTTPS source URL without credentials.'))
  return value
}

function htmlCapture(raw:string):Capture{
  // Template contents have no browsing context. Never insert an input node,
  // fetch an image, honor a base URL or pass external markup to cleanHTML.
  const tpl=document.createElement('template')
  tpl.innerHTML=raw
  const doc=tpl.content
  const first=doc.querySelector('article')||doc.querySelector('main')||doc
  const candidate=doc.querySelector('link[rel~="canonical"]')?.getAttribute('href')||
    doc.querySelector('meta[property="og:url"]')?.getAttribute('content')||raw.match(/^SourceURL:(https?:\/\/[^\s]+)/im)?.[1]||''
  const url=validURL(candidate.trim())
  const parts:Passage[]=[]
  const ignore=new Set(['SCRIPT','NOSCRIPT','TITLE','STYLE','TEMPLATE','OBJECT','EMBED','SVG','CANVAS','IFRAME','FORM','BUTTON','INPUT','SELECT','TEXTAREA','OPTION','NAV','ASIDE','FOOTER','AUDIO','VIDEO','IMG','MATH','PICTURE','HEAD','META','LINK','BASE'])
  const blocks=new Set(['P','DIV','SECTION','ARTICLE','MAIN','HEADER','FIGURE','FIGCAPTION','PRE','ADDRESS','LI','OL','UL','DL','DT','DD','TABLE','TR','BLOCKQUOTE','H1','H2','H3','H4','H5','H6','HR'])
  let buffer='',nodes=0
  function take(type:string){
    const text=trim(buffer).replace(/[ \t]+/g,' ')
    buffer=''
    if(!text)return
    if(parts.length>=5000)throw limit()
    parts.push({key:String(parts.length+1),type,text})
  }
  function collect(parent:Node,type:string,depth:number){
    if(depth>96)throw limit()
    for(const child of Array.from(parent.childNodes)){
      if(++nodes>100000)throw limit()
      if(child.nodeType===3){buffer+=(child.nodeValue||'').replace(/\s+/g,' ');continue}
      if(child.nodeType!==1)continue
      const el=child as Element,name=el.tagName.toUpperCase()
      if(ignore.has(name)||el.hasAttribute('hidden')||el.getAttribute('aria-hidden')==='true')continue
      if(name==='BR'){buffer+='\n';continue}
      if(name==='TD'||name==='TH')buffer+=' '
      const isBlock=blocks.has(name)
      const kind=/^H[1-6]$/.test(name)?'h'+Math.min(3,Number(name[1])):name==='BLOCKQUOTE'?'quote':name==='LI'?'bullet':type
      if(isBlock)take(type)
      collect(el,kind,depth+1)
      if(isBlock)take(kind)
    }
  }
  collect(first,'text',0)
  take('text')
  const title=oneLine(doc.querySelector('title')?.textContent||parts.find(p=>p.type==='h1')?.text||'')
  const warnings=[L('HTML 仅保留文字、标题、列表和引文。不会加载网页、图片或附件。','HTML keeps text, headings, lists and quotes. No pages, images or attachments are fetched.')]
  if(first!==doc)warnings.push(L('只提取文章主体，请核对段落。','Only the main article is included. Check the passages.'))
  return {source:{title,url,kind:'article',parts},warnings}
}

export function captureArticle(input:string,format:'html'|'markdown'|'text'):Capture{
  const raw=sourceText(input)
  if(format==='html')return htmlCapture(raw)
  const parts:Passage[]=[]
  function add(type:string,text:string){
    const clean=trim(text)
    if(!clean)return
    if(parts.length>=5000)throw limit()
    parts.push({type,key:String(parts.length+1),text:clean})
  }
  const warnings:string[]=[]
  if(format==='markdown'){
    // Avoid allocating a rectangular table for highly ragged imported data.
    if(raw.split('\n').length>16000||raw.split('|').length>2048)throw limit()
    for(const b of parseMarkdown(raw)){
      if(b.type==='table'){
        for(const row of b.cells||[])add('text',row.map(c=>plain(c)).join(' · '))
      }else if(b.type==='image')add('text',b.alt||'')
      else if(b.type==='todo')add('bullet',(b.checked?'☑ ':'☐ ')+plain(b.html))
      else if(b.type!=='divider')add(b.type==='code'||b.type==='callout'?'text':b.type,plain(b.html))
    }
    warnings.push(L('Markdown 仅保留文字、标题、列表和引文。表格按行转为文字，省略样式、链接目标和附件。','Markdown keeps text, headings, lists and quotes. Tables become text rows. Styles, link targets and attachments are omitted.'))
  }else{
    for(const line of raw.split('\n'))add('text',line)
  }
  return {source:{kind:'article',title:parts.find(p=>p.type==='h1')?.text||'',url:'',parts},warnings}
}

function object(value:unknown):Row{
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid()
  return value as Row
}
function field(row:Row,...keys:string[]){
  for(const k of keys){
    const v=row[k]
    if(v==null||v==='')continue
    if(typeof v==='number'&&Number.isSafeInteger(v))return String(v)
    if(typeof v!=='string')throw invalid()
    return trim(v)
  }
  return ''
}
function csvRows(text:string,delimiter:string):Row[]{
  if(text.split(delimiter).length>120000)throw limit()
  const [names,...rows]=parseDelimited(text,delimiter)
  const keys=names.map(n=>oneLine(n).toLowerCase().replace(/[ -]+/g,'_'))
  if(keys.length>100||new Set(keys).size!==keys.length)throw invalid()
  return rows.filter(v=>v.some(x=>x.trim())).map(row=>{
    if(row.length!==keys.length)throw invalid()
    return Object.fromEntries(keys.map((key,i)=>[key,row[i]]))
  })
}

// Readwise export JSON, flat JSON and CSV/TSV. We never store an API token,
// pagination URL or cursor. Earlier files can safely be submitted again.
export function readHighlights(input:string,format:'json'|'csv'|'tsv'):Reading{
  const text=sourceText(input,format==='tsv'),warnings=new Set<string>()
  let rows:unknown[]
  if(format==='json'){
    let parsed:unknown
    try{parsed=JSON.parse(text)}catch{throw Error(L('无法读取 JSON 文件。','Cannot read the JSON file.'))}
    if(Array.isArray(parsed))rows=parsed
    else{
      const doc=object(parsed)
      const list=doc.results??doc.items??[doc]
      if(!Array.isArray(list))throw invalid()
      rows=list
      if(doc.nextPageCursor||doc.next||doc.next_cursor)warnings.add(L('还有下一批摘录。导入下一份导出文件即可继续。','More highlights are available. Import the next export to continue.'))
    }
  }else rows=csvRows(text,format==='csv'?',':'\t')
  const books=new Map<string,{source:Source,passages:Map<string,Passage>}>()
  let count=0
  for(const r of rows){
    const book=object(r)
    if(book.is_deleted===true||book.deleted===true){warnings.add(deletedWarning());continue}
    const entries=book.highlights??[book]
    if(!Array.isArray(entries))throw invalid()
    for(const entry of entries){
      const row=object(entry)
      if(row.is_deleted===true||row.deleted===true){warnings.add(deletedWarning());continue}
      if(++count>5000)throw limit()
      const title=bounded(oneLine(field(book,'title','book_title','book','书名','标题')))
      const author=oneLine(field(book,'author','book_author','作者'))
      if(author)bounded(author)
      const rawURL=field(book,'source_url','url','网址','原文链接')
      const url=rawURL?sourceURL(rawURL):''
      const identifier=field(book,'sourceId','source_id','user_book_id','book_id','isbn','asin','amazon_book_id','来源编号')||
        (book.highlights?field(book,'id'):'')
      if(identifier)bounded(identifier)
      if(!identifier&&!url&&!author)throw Error(L('请提供来源编号、网址或书名与作者，避免同名书目混淆。','Provide a source ID, URL or title and author to distinguish similar books.'))
      if(!identifier&&!url)warnings.add(L('部分来源按书名和作者识别。请核对同名书目。','Some sources are identified by title and author. Check for duplicate names.'))
      const identity=identifier?'id:'+identifier:url?'url:'+url:JSON.stringify([title,author])
      let group=books.get(identity)
      if(!group){
        if(books.size>=100)throw limit()
        group={source:{kind:'highlights',identifier,title,author,url,parts:[]},passages:new Map()}
        books.set(identity,group)
      }else if(group.source.title!==title||group.source.author!==author||group.source.url!==url)throw invalid()
      const body=bounded(field(row,'text','highlight','摘录','原文'),100000)
      const loc=oneLine(field(row,'location','page','position','位置','页码'))
      if(loc)bounded(loc)
      const mark=field(row,'highlightId','highlight_id','id','摘录编号')
      const key=mark?'id:'+bounded(mark):loc?'location:'+bounded(loc):'text:'+body
      if(!mark&&!loc)warnings.add(L('部分摘录没有编号或位置。相同文字只导入一次，改字将新增一条。','Some highlights have no ID or location. Identical text imports once. Corrections add a new item.'))
      const note=field(row,'note','annotation','笔记','批注')
      const highlighted=oneLine(field(row,'highlighted_at','highlightedAt','date','摘录时间'))
      if(note)bounded(note,100000)
      if(highlighted)bounded(highlighted,100)
      const part:Passage={type:'quote',key,text:body,location:loc,highlighted,note}
      const seen=group.passages.get(key)
      if(seen){
        if(JSON.stringify(seen)!==JSON.stringify(part))throw Error(L('同一位置有多条不同摘录，请添加唯一的摘录编号或分别导入。','Different highlights share a location. Supply distinct IDs or import in separate batches.'))
        continue
      }
      group.passages.set(key,part)
      group.source.parts.push(part)
    }
  }
  if(!books.size)throw invalid()
  warnings.add(L('保留书目、摘录、位置、原始时间和批注。颜色、标签和其他字段不会导入。','Keeps book details, highlights, locations, dates and notes. Colors, tags and other fields are omitted.'))
  return {sources:Array.from(books.values(),g=>g.source),warnings:[...warnings]}
}
function deletedWarning(){
  return L('已跳过来源中标记为删除的内容，本地摘录将保留。','Deleted items are skipped. Previous highlights are kept.')
}

export type SourcePlan={
  insertAt:number
  notebook:Page
  snapshot?:Page
  opening:{page:string,block:string}
  additions:number
  corrections:number
  citations:number
  seen:number
}
export const sourceConflict=()=>Error(L(
  '原文或批注页发生变化。请核对权限、页面位置和回收站，再重新预览。',
  'A source or notes page changed. Check permissions, page location and trash, then preview again.',
))
async function digest(value:unknown){
  if(!globalThis.crypto?.subtle)throw Error(L('需要 HTTPS 或本机环境才能核对来源。','Use HTTPS or localhost to verify sources.'))
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

export function sourceKey(scope:string,source:Source){
  const identity=source.identifier?['id',source.identifier]:source.url?['url',sourceURL(source.url)]:['book',source.author,source.title]
  return digest(['reading-v1',scope,source.kind,identity])
}
export function sourceRole(id:string,key:string){
  // The prefix finds candidates across devices. A random suffix keeps their
  // page IDs independent. A matching prefix alone never authorizes a write.
  const token=key.slice(0,32)
  return id.startsWith('sn1'+token)?'notes':id.startsWith('sv1'+token)?'version':null
}
// Rebuild a web capture from its visible, already hydrated version. It
// must still resolve to that exact snapshot before the new citation saves.
export function previousArticle(page:Page):Capture{
  const [link,meta,...body]=page.blocks
  if(!page.locked||link?.type!=='bookmark'||!link.url||!link.name||!meta?.id.startsWith('scmeta')||
     !body.length||body.some(b=>!b.id.startsWith('scpara')))throw sourceConflict()
  const parts=body.map((b,i)=>({key:String(i+1),type:b.type,text:plain(b.html)}))
  return {source:{kind:'article',title:link.name,url:link.url,parts},warnings:[]}
}
async function preparePassages(key:string,source:Source){
  const rows:PassageBlock[]=[]
  for(let i=0;i<source.parts.length;i+=64){
    rows.push(...await Promise.all(source.parts.slice(i,i+64).map(async part=>{
      const identity=await digest([key,part.key])
      const value=await digest([identity,part.type,part.text,part.location||''])
      const id='scpara'+identity.slice(0,32)+value.slice(0,32)
      const text=part.location?part.location+' · '+part.text:part.text
      return {part,body:block(part.type,'',{id,html:textHTML(text)})}
    })))
  }
  return rows
}
// Only standard page and block fields participate in the wire format. The
// seal detects accidental edits, not permissions. A renamed snapshot is
// still the same source. The lock and the body are checked independently.
function snapshotDigest(key:string,notebook:string,id:string,blocks:Block[]){
  return digest([key,notebook,id,blocks.map((b,i)=>[i===1?'':b.id,b.type,b.html||'',b.url||'',b.name||'',b.emoji||''])])
}
function linkTarget(b:Block){
  const match=b.html?.match(/<a\s[^<>]*?\bhref=["']#\/([a-z0-9]+)\?block=(scpara[a-f0-9]{64})["']/)
  if(!match)throw sourceConflict()
  return {page:match[1],block:match[2]}
}
type Target={page:Page,body:Block}
type Index={first:Map<string,Target>,versions:Map<string,Page>,cited:Set<string>,known:Set<string>}

async function verifyVersions(key:string,notebook:Page,versions:Page[]):Promise<Index>{
  const first=new Map<string,Target>(),byHash=new Map<string,Page>()
  const known=new Set<string>(),cited=new Set<string>()
  const referenced=new Set<string>()
  const blocks=new Map<string,Set<string>>()
  for(const version of versions){
    const [link,meta,...body]=version.blocks
    if(!version.locked||!link||!meta||!body.length||!/^sclink[a-f0-9]{64}$/.test(link.id)||
        meta.id!=='scmeta'+await snapshotDigest(key,notebook.id,version.id,version.blocks))throw sourceConflict()
    if(byHash.has(link.id))throw sourceConflict()
    byHash.set(link.id,version)
    const ids=new Set<string>()
    blocks.set(version.id,ids)
    for(const b of body){
      if(!/^scpara[a-f0-9]{64}$/.test(b.id)||ids.has(b.id))throw sourceConflict()
      ids.add(b.id)
      first.set(b.id,{page:version,body:b})
      known.add(b.id.slice(0,38))
    }
  }
  for(const b of notebook.blocks){
    if(!/^sccite[a-f0-9]{64}$/.test(b.id))continue
    const link=linkTarget(b)
    if(!blocks.get(link.page)?.has(link.block))throw sourceConflict()
    referenced.add(link.page)
    cited.add(link.page+'/'+link.block)
  }
  if(referenced.size!==versions.length)throw sourceConflict()
  return {first,known,cited,versions:byHash}
}

async function versionPage(source:Source,key:string,notebook:string,sequence:number,rows:PassageBlock[],hash:string):Promise<Page>{
  const id='sv1'+key.slice(0,32)+uid()
  const title=source.title+' · v'+sequence
  const label=[source.title,source.author,source.identifier].filter(Boolean).join(' · ')
  const link=source.url?block('bookmark','',{id:'sclink'+hash,url:sourceURL(source.url),name:label}):
    block('text',label,{id:'sclink'+hash})
  const stamp=new Date().toISOString()
  const meta=block('callout','v'+sequence+' · '+stamp+' · '+hash.slice(0,12),{emoji:source.kind==='article'?'🕓':'📚'})
  const blocks=[link,meta,...rows.map(row=>row.body)]
  meta.id='scmeta'+await snapshotDigest(key,notebook,id,blocks)
  return newPage(title,null,{id,icon:source.kind==='article'?'📄':'📖',locked:true,blocks})
}

// Snapshots are append-only. An article revision stores the complete new
// body. Highlight revisions only store new or corrected highlights.
// Re-importing an old export is a no-op even after a later correction.
export async function planSource(source:Source,key:string,pages:Page[],citation?:Citation):Promise<SourcePlan>{
  if(!source.parts.length)throw Error(L('请提供至少一段正文。','Include at least one passage.'))
  if(source.kind==='article')sourceURL(source.url)
  bounded(source.title)
  const notes=pages.filter(p=>sourceRole(p.id,key)==='notes')
  const versions=pages.filter(p=>sourceRole(p.id,key)==='version')
  if(notes.length>1||!!notes.length!==!!versions.length||notes.length+versions.length!==pages.length||
    pages.some(p=>p.parent||p.db||p.database||p.template||p.trash))throw sourceConflict()
  const id=notes[0]?.id||'sn1'+key.slice(0,32)+uid()
  const stamp='sclog'+await digest([key,id])
  if(notes[0]&&(notes[0].locked||notes[0].blocks[0]?.id!==stamp))throw sourceConflict()
  const notebook=notes[0]||newPage(source.title+L(' · 批注',' · Notes'),null,{id,icon:'✍️',blocks:[
    block('callout',L('点击段落链接可查看对应版本的原文。下方可以自由批注。','Open a citation to read that version. Add your own notes below.'),{id:stamp,emoji:'🔖'}),
  ]})
  const old=await verifyVersions(key,notebook,versions)
  const parts=await preparePassages(key,source)
  const article=source.kind==='article'
  const selected=citation?.index??0
  if(!parts[selected])throw invalid()
  const changed=article?parts:parts.filter(row=>!old.first.has(row.body.id))
  const versionHash=await digest(changed.map(row=>row.body.id))
  const prior=article?old.versions.get('sclink'+versionHash):undefined
  const snapshot=!prior&&changed.length?await versionPage(source,key,id,versions.length+1,changed,versionHash):undefined
  const corrections=snapshot?changed.filter(row=>old.known.has(row.body.id.slice(0,38))).length:0
  const sections:Block[]=[]
  let opening:{page:string,block:string}|undefined
  let citations=0
  const ids=new Set(notebook.blocks.map(b=>b.id))
  for(const row of article?[parts[selected]]:parts){
    const target=article?prior||snapshot:old.first.get(row.body.id)?.page||snapshot
    if(!target)throw sourceConflict()
    const bid=row.body.id
    const note=article?citation?.note.trim()||'':row.part.note||''
    const copy=article?!!citation?.copy:true
    const link=target.id+'/'+bid
    opening??={page:target.id,block:bid}
    // A reading service may change the annotation independently of the
    // passage. Keep the local note and avoid duplicating the same quote.
    const cid='sccite'+await digest([id,link,article?note:'',copy])
    if(ids.has(cid)||!copy&&!note&&old.cited.has(link))continue
    const location=article?L('第 '+(selected+1)+' 段','Paragraph '+(selected+1)):row.part.location||''
    const caption=[location,row.part.highlighted].filter(Boolean).join(' · ')
    const html='<a href="#/'+target.id+'?block='+bid+'" class="mention" data-ref="'+target.id+'">'+
      textHTML(target.title)+'</a>'+(caption?' · '+textHTML(caption):'')
    sections.push(block('text','',{id:cid,html}))
    if(copy)sections.push(block('quote','',{html:textHTML(row.part.text)}))
    sections.push(block('text','',{html:textHTML(note)}))
    citations++
  }
  if(!opening)throw invalid()
  // Reuse every personal block, including manually inserted and edited text.
  const {blocks}=notebook
  let insertAt=blockSubtreeEnd(blocks,0)
  if(blocks[0].columns)while(blocks[insertAt]?.columns===blocks[0].columns)insertAt=blockSubtreeEnd(blocks,insertAt)
  const result=sections.length?{...notebook,blocks:[...blocks.slice(0,insertAt),...sections,...blocks.slice(insertAt)]}:notebook
  return {notebook:result,insertAt,snapshot,opening,citations,corrections,
    additions:snapshot?changed.length-corrections:0,seen:snapshot?parts.length-changed.length:parts.length}
}
