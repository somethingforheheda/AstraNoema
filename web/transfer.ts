import {codeSpan, encodeTableCell} from './markdown-inline.js'
import type {Block,Column,Database,MediaRef,NotebookDoc,Page,View} from './types.js'
import type {DirectoryFileLike} from './archive.js'
import {pageFont, type PageFont} from './page-fonts.js'
import {cancelUpload} from './storage.js'
import {S,sessionOwner,viewOwner,activeWorkspaceName,title,change,replaceWorkspace,exportAll,flush,pageURL,hasPageAccess,editablePageTarget,afterPageSave} from './state.js'
import {importFingerprint,openReceipt,receiptDigest} from './import-receipt.js'
import {applyCSV,checkMarkdown,issueLabels,mappingProof,outputProof,planCSV} from './import-plan.js'
import type {Diagnostics} from './import-plan.js'
import type {CsvOrigin} from './migration.js'
import {openSourceImport} from './source-import.js'
import {openCalendarImport} from './calendar-import.js'
import type {ImportReceipt} from './import-receipt.js'
import {clone,block,newPage,types,readOnly,display,visibleCols,delimited,query,trashed,activeDatabase,safeURL,pages,validateDoc,markdownFence,sameBlockSlot,colors} from './model.js'
import {cellKey,spanIndex} from './cells.js'
import {plain,cleanHTML,parseMarkdown} from './rich.js'
import {$,h,div,span,btn,ib,icon,item,field,label,line,note,input,select,toggle,modal,modalHead,closeModal,promptEdit,pickFiles,toast,L,download,fail,grow,copyText,sizeText,pref} from './ui.js'
import {filteredView} from './view-filters.js'
import {typeName} from './properties.js'
import {readZip,writeZip,directoryFiles} from './archive.js'
import {prepareMigration,saveMigration,exportEntries,parseCSVTable,inferCSVColumnType,formatSafeCSV} from './migration.js'
import type {ClassifiedTransferError} from './backup.js'
import {partition,tracks} from './page-layout.js'
import {widgetURL} from './page-widgets.js'
import type {TransferBlock} from './transfer-checks.js'
import {isRecord,isBlob,stopAborted,collectAssetKeys,TransferError} from './backup.js'
import {DEFAULT_TEXT_MAX,validateBackupPlan,classifyTransferError,preflightArchiveSources,sanitizeImportedDoc,isAssetKey,createValidatedUploadStore,readExportAsset,validateImportFile,readUtf8Text} from './transfer-checks.js'
export type {MigrationPlan} from './migration.js'
export interface ExportContext { db: Database; p?: Page; b?: TransferBlock; v: View; cols: Column[]; rows: Page[]; search?: string }
export interface MarkdownOptions { doc?: NotebookDoc; archive?: boolean; relativePage?: (ref: Page) => string; media?: (m: MediaRef) => string; database?: (db: Database) => string }
type TransferPage = Omit<Page, 'db'> & { db?: string | null }
interface CSVMergeContext { p: Page; b: TransferBlock; db: Database }
type TransferProgressCallback = (i: number, total: number, name: string, ratio?: number) => void
type TransferTaskRunner<T> = (signal: AbortSignal, update: TransferProgressCallback) => Promise<T>
interface CSVFieldDraft { name: string; type: string; target: string }
type ExportFormatKey = 'md' | 'html' | 'zip' | 'ink'
const pathPrefix=(): string=>{const v=(globalThis as {boundlessPath?: unknown}).boundlessPath;return typeof v==='string'?v:''}
function reportTransferError(err: unknown): ClassifiedTransferError{
  const info=classifyTransferError(err)
  if(!info.abort)fail(Error(info.message))
  return info
}
const warningNotes=(warnings: string[]): HTMLElement[]=>warnings.length?[...warnings.slice(0,4).map(m=>note('⚠ '+m) as HTMLElement),...(warnings.length>4?[note(L('另有 '+(warnings.length-4)+' 项降级提示。',(warnings.length-4)+' more warnings.')) as HTMLElement]:[])]:[]

export function safeFilename(name: unknown, fallback = 'Untitled'): string {
  const safeFb=String(fallback||'Untitled').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').replace(/^[.\s]+|[.\s]+$/g,'')||'Untitled'
  const raw=typeof name==='string'?name:''
  const m=raw.match(/^(.*?)(\.[a-zA-Z0-9]{1,12})$/)
  const stem=m?m[1]:raw,ext=m?m[2]:''
  const clean=stem.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').replace(/^[.\s]+|[.\s]+$/g,'')
  return ((clean||safeFb).slice(0,Math.max(1,120-ext.length)))+ext
}
export function parseImportedNote(text: unknown, filename = ''): { title: string; body: string } {
  if(text!=null&&typeof text!=='string')throw new TransferError('corrupt-source',L('笔记内容必须是文本','Note content must be text'))
  const clean=String(text??'').replace(/^\uFEFF/,'')
  if(clean.includes('\u0000'))throw new TransferError('corrupt-source',L('笔记文件包含二进制控制字符，无法导入','Note contains binary null bytes'))
  const safeName=typeof filename==='string'?filename.replaceAll('\\','/').split('/').pop()?.replace(/[\u0000-\u001f\u007f]+/g,'').replace(/\.[^.]+$/,'').replace(/^[.\s]+|[.\s]+$/g,'')||'':''
  const head=/\.txt$/i.test(filename)?null:clean.match(/^# ([^\r\n]+)(?:\r\n?|\n|$)/)
  const title=head?.[1]?.trim()||safeName||'Untitled'
  const body=head?clean.slice(head[0].length).replace(/^(?:[ \t]*(?:\r\n?|\n))+/,''):clean
  return {title,body}
}
function saveText(name: string,text: string,type='text/plain'): void{download(new Blob([text],{type:type+';charset=utf-8'}),safeFilename(name))}
function md(html: string,options?: MarkdownOptions): string{
  if(!html)return ''
  const root=div('')
  root.innerHTML=cleanHTML(html)
  function render(node: Node): string{
    if(node.nodeType===3)return (node as Text).data
    if(node.nodeType!==1)return ''
    const el=node as HTMLElement
    const content: string=Array.from(el.childNodes).map(render).join('')
    switch(el.nodeName){
      case 'B':case 'STRONG':return '**'+content+'**'
      case 'I':case 'EM':return '*'+content+'*'
      case 'S':case 'STRIKE':case 'DEL':return '~~'+content+'~~'
      case 'A':{
        if(el.dataset.ref&&options?.relativePage){
          const ref=options.doc?.pages[el.dataset.ref]
          const path=ref&&options.relativePage(ref)
          return path?'['+content+']('+path+')':content
        }
        const href=el.getAttribute('href')
        return href?'['+content+']('+href.replace(/[()]/g,'\\$&')+')':content
      }
      case 'SPAN':return el.dataset?.blEquation==='1'?'$'+content+'$':content
      case 'BR':return '\n'
      case 'CODE':return codeSpan(content)
      default:return content
    }
  }
  return render(root)
}
function mdTable(rows: readonly (readonly string[])[]): string{
  if(!rows.length)return ''
  const line=(r: readonly string[]): string=>'| '+r.map(v=>encodeTableCell(String(v||''))).join(' | ')+' |'
  return [line(rows[0]),line(rows[0].map(()=>'---')),...rows.slice(1).map(line)].join('\n')
}
function exportCell(doc: NotebookDoc, p: Page, c: Column): string {
  if (c.type === 'check' && p.props?.[c.id] == null) return ''
  if (c?.type === 'relation') {
    const ids = p.props?.[c.id]
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === 'string').map((id) => doc.pages?.[id]).filter((x): x is Page => Boolean(x && !trashed(doc, x))).map((x) => x.title || '').join(', ')
      : ''
  }
  return display(doc, p, c)
}
function matrix(ctx: ExportContext, doc: NotebookDoc | null = S.doc): string[][]{
  if(!doc)return [ctx.cols.map(c=>c.name)]
  return [ctx.cols.map(c=>c.name),...ctx.rows.map(p=>ctx.cols.map(c=>exportCell(doc,p,c)))]
}
function liveContext(ctx: ExportContext): ExportContext{
  const db=S.doc?.dbs?.[ctx?.db?.id]||ctx?.db
  const p=ctx?.p?.id?S.doc?.pages?.[ctx.p.id]||ctx.p:ctx?.p
  const b=(p?.blocks?.find(x=>x.id===ctx?.b?.id) as TransferBlock|undefined)||ctx?.b
  const v=b?.views?.find(x=>x.id===ctx?.v?.id)||ctx?.v||b?.views?.[0]
  if(!db||!v||S.doc?.dbs?.[db.id]!==db)return ctx
  const active=b&&S.context?.(b.id)
  const effective=active&&active.v.id===v.id?filteredView(active):v
  const search=(b&&S.query[b.id])??ctx.search??''
  return {...ctx,db,p,b,v,cols:visibleCols(db,v),rows:query(S.doc,db,effective,search,{lang:pref.lang})}
}
function contextFor(b: TransferBlock): ExportContext|null{
  if(!S.doc||!b.db)return null
  const db=S.doc.dbs[b.db],v=b.views?.[0]
  return db&&v?{db,v,b,cols:visibleCols(db,v),rows:query(S.doc,db,v)}:null
}
function resolveContext(b: TransferBlock): ExportContext|null{
  const live=S.context?.(b.id) as ExportContext|null|undefined
  return live||contextFor(b)
}
// A nested item leaves its parent counter intact. A different column or
// an intervening non-numbered sibling starts a new list.
function listCounter(){
  const nums:number[]=[]
  let previous:TransferBlock|undefined
  return (b:TransferBlock)=>{
    if(previous&&!sameBlockSlot(previous,b))nums.length=0
    previous=b
    const depth=b.depth||0
    nums.length=depth+1
    nums[depth]=b.type==='number'?(nums[depth]||0)+1:0
    return nums[depth]
  }
}
export function toMarkdown(p: TransferPage,options: MarkdownOptions = {}): string{
  const out=['# '+title(p)]
  if(!options.archive)out.push('')
  const doc=options.doc||S.doc
  if(p.db&&doc&&!options.relativePage){
    const record={...p,db:p.db}
    for(const c of doc.dbs[p.db]?.columns.slice(1)||[])out.push('- **'+c.name+'** '+display(doc,record,c))
  }
  const count=listCounter()
  let previousText=false,previousTable=false
  for(const b of p.blocks){
    const txt=md(b.html||'',options),pad='  '.repeat(b.depth||0),itemNum=count(b)
    let raw=txt
    switch(b.type){
      case 'h1':case 'h2':case 'h3':raw='#'.repeat(+b.type.slice(1))+' '+txt;break
      case 'todo':raw='- ['+(b.checked?'x':' ')+'] '+txt;break
      case 'bullet':raw='- '+txt;break
      case 'number':raw=itemNum+'. '+txt;break
      case 'quote':raw='> '+txt;break
      case 'callout':raw='> '+(b.emoji?b.emoji+' ':'')+txt;break
      case 'divider':raw='---';break
      case 'code':{
        const content=b.html==='<br>'?'\n':plain(b.html),language=String(b.language||'')
        let marker=language.includes('`')?'~~~':'```'
        for(const line of content.split('\n')){
          const nested=markdownFence(line,marker)
          if(nested)marker=nested+marker[0]
        }
        raw=marker+language+'\n'+content+'\n'+marker
        break
      }
      case 'page':case 'link':{
        const dest=doc&&b.page?doc.pages[b.page]:undefined
        const href=dest&&doc&&!trashed(doc,dest)?(options.relativePage?options.relativePage(dest):pageURL(dest)):''
        raw=href?'['+title(dest)+']('+href+')':'';break
      }
      case 'widget':{
        const name=b.caption||(b.kind==='clock'?L('时钟','Clock'):b.kind==='calendar'?L('月历','Calendar'):L('嵌入网页','Web embed'))
        const url=b.kind==='embed'?widgetURL(b.url):''
        raw=url?'['+name+']('+url+')':'['+name+']'
        break
      }
      case 'bookmark':{const url=safeURL(b.url);raw=url?'['+(b.name||url)+']('+url+')':(b.name||'');break}
      case 'image':case 'video':case 'audio':case 'file':{
        const m=b.media
        if(m){
          const href=options.media?options.media(m):(m.url?safeURL(m.url):(m.asset?(S.store?.private?location.origin+pathPrefix()+'/api/assets/'+m.asset:'attachment:'+m.asset):''))
          if(href)raw=(b.type==='image'?'!':'')+'['+(b.caption||m.name||b.type)+']('+href+')'
        }
        break
      }
      case 'database':{
        const db=doc&&b.db?doc.dbs[b.db]:undefined
        if(!db||db.trash||!doc||trashed(doc,doc.pages[db.page]))break
        if(options.database){const href=options.database(db);raw=href?'['+(db.title||'Database')+']('+href+')':''}
        else{const ctx=resolveContext(b as TransferBlock);if(ctx)raw='## '+ctx.db.title+'\n\n'+mdTable(matrix(ctx,doc))}
        break
      }
      case 'table':raw=mdTable((b.cells||[]).map(r=>r.map(v=>md(v,options))));break
      case 'toggle':raw='- '+txt;break
    }
    if(b.type==='quote'||b.type==='callout'){
      raw=raw.replaceAll('\n','  \n'+pad+'> ')
      if(b.type==='callout')raw='> [!NOTE]\n'+pad+raw
    }else if(['bullet','number','todo','toggle'].includes(b.type)){
      const indent=b.type==='number'?' '.repeat(String(itemNum).length+2):'  '
      raw=raw.replaceAll('\n','  \n'+pad+indent)
    }else if(b.type==='code'){
      if(pad)raw=raw.replace(/\n(?=[^\n])/g,'\n'+pad)
    }else if((options.archive||b.type==='text')&&b.type!=='table'){
      raw=raw.replaceAll('\n','\n'+pad)
    }
    // A single newline inside a paragraph represents a hard break.
    const paragraph=b.type==='text'&&!!raw.trim()
    if(!options.archive&&((previousText&&paragraph)||(previousTable&&b.type==='table')))out.push('')
    out.push(pad+raw)
    previousText=paragraph
    previousTable=b.type==='table'
  }
  return out.join(options.archive?'\n\n':'\n')
}
function collectSubpages(root: Page,seen: Set<string>=new Set()): Page[]{
  const out: Page[]=[]
  const doc=S.doc
  if(!doc)return out
  seen.add(root.id)
  const children=new Map<string,Page[]>()
  for(const row of Object.values(doc.pages)){
    if(!row?.parent||row.db||row.template||row.trash)continue
    let group=children.get(row.parent)
    if(!group)children.set(row.parent,group=[])
    group.push(row)
  }
  const stack=[...(children.get(root.id)||[])].reverse()
  while(stack.length){
    const child=stack.pop()!
    if(seen.has(child.id)||trashed(doc,child))continue
    seen.add(child.id)
    out.push(child)
    const items=children.get(child.id)
    if(items)for(let i=items.length-1;i>=0;i--)stack.push(items[i])
  }
  return out
}
function escHTML(s: unknown): string{
  return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
function htmlTable(rows: readonly (readonly string[])[]): string{
  if(!rows.length)return ''
  const head='<thead><tr>'+rows[0].map(v=>'<th>'+escHTML(v)+'</th>').join('')+'</tr></thead>'
  const body='<tbody>'+rows.slice(1).map(r=>'<tr>'+r.map(v=>'<td>'+escHTML(v)+'</td>').join('')+'</tr>').join('')+'</tbody>'
  return '<table>'+head+body+'</table>'
}
function htmlSimpleTable(b: TransferBlock): string{
  const rows=b.cells||[]
  if(!rows.length||!rows[0]?.length)return ''
  let spans: ReturnType<typeof spanIndex>=new Map()
  if(b.merges?.length){
    // An invalid merge must not hide any of the underlying cells.
    try{spans=spanIndex({cells:rows,merges:b.merges})}catch{ /* export all cells */ }
  }
  const hasHeader=!!b.header
  const hasFirst=!!b.first
  const headerSpansDown=spans.size&&b.merges?.some(s=>s.top===0&&s.bottom>0)
  const cellMarkup=(y: number, x: number, raw: string): string=>{
    const key=cellKey(y,x),region=spans.get(key)
    if(region&&(region.top!==y||region.left!==x))return ''
    const tag=(hasHeader&&y===0)||(hasFirst&&x===0)?'th':'td'
    const attrs: string[]=[]
    if(region){
      const rs=region.bottom-y+1,cs=region.right-x+1
      if(rs>1)attrs.push('rowspan="'+rs+'"')
      if(cs>1)attrs.push('colspan="'+cs+'"')
    }
    const tint=b.cellColors?.[key]
    const cls: string[]=[]
    if(tint?.fg&&colors.includes(tint.fg))cls.push('t-fg-'+tint.fg)
    if(tint?.bg&&colors.includes(tint.bg))cls.push('t-bg-'+tint.bg)
    if(cls.length)attrs.push('class="'+cls.join(' ')+'"')
    const attrStr=attrs.length?' '+attrs.join(' '):''
    return '<'+tag+attrStr+'>'+cleanHTML(raw||'')+'</'+tag+'>'
  }
  const renderRow=(r: readonly string[], y: number): string=>'<tr>'+r.map((v,x)=>cellMarkup(y,x,v)).join('')+'</tr>'
  if(hasHeader&&!headerSpansDown){
    return '<table><thead>'+renderRow(rows[0],0)+'</thead><tbody>'+rows.slice(1).map((r,i)=>renderRow(r,i+1)).join('')+'</tbody></table>'
  }
  return '<table><tbody>'+rows.map((r,y)=>renderRow(r,y)).join('')+'</tbody></table>'
}
function mediaHref(m?: MediaRef|null): string{
  if(!m)return ''
  if(m.url)return safeURL(m.url)
  if(m.asset&&isAssetKey(m.asset)&&S.store?.private)return location.origin+pathPrefix()+'/api/assets/'+m.asset
  return ''
}
function pageHTMLSection(p: Page, headingTag = 'h1', subIds: Set<string> = new Set()): string{
  const doc=S.doc
  const parts=['<'+headingTag+'>'+(p.icon?escHTML(p.icon)+' ':'')+escHTML(title(p))+'</'+headingTag+'>']
  if(p.db&&doc?.dbs[p.db]){
    const props=(doc.dbs[p.db].columns||[]).slice(1)
      .map(c=>'<li><strong>'+escHTML(c.name)+'</strong>: '+escHTML(display(doc,p,c))+'</li>').join('')
    if(props)parts.push('<ul class="props">'+props+'</ul>')
  }
  const renderBlocks=(blocks: TransferBlock[]): string=>{
    const out: string[]=[]
    const count=listCounter()
    const toggles:number[]=[]
    for(const b of blocks){
      const depth=b.depth||0,itemNum=count(b)
      while(toggles.length&&toggles[toggles.length-1]>=depth){out.push('</details>');toggles.pop()}
      const at=out.length
      const html=cleanHTML(b.html||'')
      const indent=depth?' style="margin-left:'+(depth*20)+'px"':''
      switch(b.type){
        case 'h1':case 'h2':case 'h3':out.push('<'+b.type+indent+'>'+html+'</'+b.type+'>');break
        case 'todo':out.push('<div class="todo"'+indent+'><input type="checkbox" disabled'+(b.checked?' checked':'')+'> <span>'+html+'</span></div>');break
        case 'bullet':out.push('<div class="bullet"'+indent+'>• '+html+'</div>');break
        case 'number':out.push('<div class="bullet"'+indent+'>'+itemNum+'. '+html+'</div>');break
        case 'toggle':out.push('<details class="toggle"'+(b.closed?'':' open')+indent+'><summary>'+html+'</summary>');toggles.push(depth);break
        case 'quote':out.push('<blockquote'+indent+'>'+html+'</blockquote>');break
        case 'callout':out.push('<div class="callout"'+indent+'>'+(b.emoji?'<span>'+escHTML(b.emoji)+'</span> ':'')+html+'</div>');break
        case 'divider':out.push('<hr>');break
        case 'code':out.push('<pre'+indent+'><code>'+escHTML(b.html==='<br>'?'\n':plain(b.html))+'</code></pre>');break
        case 'table':out.push(htmlSimpleTable(b));break
        case 'page':case 'link':{
          const dest=doc&&b.page?doc.pages[b.page]:undefined
          if(dest&&doc&&!trashed(doc,dest)){
            const href=subIds.has(dest.id)?'#sub-'+dest.id:pageURL(dest)
            const label=(dest.icon?escHTML(dest.icon)+' ':'📄 ')+escHTML(title(dest))
            out.push('<p class="page-ref"'+indent+'><a href="'+escHTML(href)+'">'+label+'</a></p>')
          }
          break
        }
        case 'database':{
          const db=doc&&b.db?doc.dbs[b.db]:undefined
          if(!db||db.trash||!doc||trashed(doc,doc.pages[db.page]))break
          const ctx=resolveContext(b)
          if(ctx)out.push('<h3>'+escHTML(ctx.db.title||L('数据库','Database'))+'</h3>'+htmlTable(matrix(ctx,doc)))
          break
        }
        case 'widget':{
          const name=escHTML(b.caption||(b.kind==='clock'?L('时钟','Clock'):b.kind==='calendar'?L('月历','Calendar'):L('嵌入网页','Web embed')))
          const url=b.kind==='embed'?widgetURL(b.url):''
          out.push('<p'+indent+'>'+(url?'<a href="'+escHTML(url)+'">'+name+'</a>':name)+'</p>')
          break
        }
        case 'bookmark':out.push('<p'+indent+'><a href="'+escHTML(safeURL(b.url)||'#')+'">'+escHTML(b.name||b.url)+'</a></p>');break
        case 'image':{
          const src=mediaHref(b.media)
          if(src){
            const cap=b.caption?('<figcaption>'+escHTML(b.caption)+'</figcaption>'):''
            out.push('<figure'+indent+'><img src="'+escHTML(src)+'" alt="'+escHTML(b.caption||b.media?.name||'')+'">'+cap+'</figure>')
          }
          break
        }
        case 'video':case 'audio':case 'file':{
          const src=mediaHref(b.media)
          const name=b.caption||b.media?.name||b.type
          if(src)out.push('<p class="attachment"'+indent+'>📎 <a href="'+escHTML(src)+'">'+escHTML(name)+'</a></p>')
          else if(name)out.push('<p class="attachment"'+indent+'>📎 '+escHTML(name)+'</p>')
          break
        }
        default:if(html)out.push('<p'+indent+'>'+html+'</p>');break
      }
      if(b.color&&colors.includes(b.color)&&out.length>at){
        const cls='color-'+b.color+' '+(b.bg?'bg-mark':'fg-mark')
        out[at]=out[at].replace(/^<([\w]+)( class=")?/,(_,tag,attr)=>'<'+tag+' class="'+cls+(attr?' ':'"'))
      }
    }
    for(const _ of toggles)out.push('</details>')
    return out.join('\n')
  }
  const renderLanes=(blocks:TransferBlock[],depth:number):string=>{
    const out:string[]=[]
    let run:TransferBlock[]=[]
    function flush(){
      if(run.length)out.push(renderBlocks(run))
      run=[]
    }
    partition(blocks,depth,b=>run.push(b),g=>{
      flush()
      const cols=g.lanes.map(lane=>'<div class="col">'+renderLanes(lane,depth+1)+'</div>').join('')
      out.push('<div class="columns columns-'+g.lanes.length+'" style="grid-template-columns:'+tracks(g.weights)+'">'+cols+'</div>')
    })
    flush()
    return out.join('\n')
  }
  parts.push(renderLanes(p.blocks||[],0))
  return parts.join('\n')
}
// Standalone exports may be opened offline. Use installed faces only and
// never interpolate notebook-supplied strings into the stylesheet.
const exportFonts: Record<PageFont, string> = {
  default: 'inherit',
  serif: 'Georgia,"Songti SC",SimSun,"Noto Serif CJK SC",serif',
  mono: '"SFMono-Regular",Consolas,"Liberation Mono",monospace',
  kai: '"Kaiti SC",KaiTi,STKaiti,"LXGW WenKai",serif',
  fangsong: 'STFangsong,FangSong,"Zhuque Fangsong",serif',
  rounded: '"Yuanti SC",YouYuan,"Resource Han Rounded SC",sans-serif',
  hand: '"Hannotate SC","Xiaolai SC",KaiTi,serif',
  xingkai: '"Xingkai SC",STXingkai,"Zhi Mang Xing",KaiTi,serif',
  weibei: '"Weibei SC",STWeibei,"Ma Shan Zheng",KaiTi,serif',
}
export function toHTML(p: Page, includeSubpages = false): string{
  const subs=includeSubpages?collectSubpages(p):[]
  const subIds=new Set<string>(subs.map(x=>x.id))
  const fonts=new Set([p,...subs].map(page=>pageFont(page.font)))
  const fontCSS=[...fonts].map(id=>'.font-'+id+'{font-family:'+exportFonts[id]+'}').join('')
  const sections=['<article class="font-'+pageFont(p.font)+'">'+pageHTMLSection(p,'h1',subIds)+'</article>',
    ...subs.map(sub=>'<section id="sub-'+escHTML(sub.id)+'" class="subpage font-'+pageFont(sub.font)+'">'+pageHTMLSection(sub,'h2',subIds)+'</section>')]
  // Use the editor's light and dark palettes without embedding document CSS.
  const palette=[
    ['gray','#787774','#aaa8a4'],['brown','#9f6b53','#ca9275'],['orange','#d9730d','#ef914d'],
    ['yellow','#bf8c12','#dcae51'],['green','#328566','#72bd96'],['blue','#2376b7','#6eaded'],
    ['purple','#8659b2','#b788e3'],['pink','#b8407a','#df83ad'],['red','#ca453d','#f3726a']
  ]
  const cellCSS=palette.map(([name,light,dark])=>
    '.t-fg-'+name+',.color-'+name+'.fg-mark{color:'+light+'}.t-bg-'+name+',.color-'+name+'.bg-mark{background:'+light+'24}'+
    '@media(prefers-color-scheme:dark){.t-fg-'+name+',.color-'+name+'.fg-mark{color:'+dark+'}.t-bg-'+name+',.color-'+name+'.bg-mark{background:'+dark+'32}}').join('')
  const css=':root{color-scheme:light dark}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:820px;margin:40px auto;padding:0 24px;line-height:1.7;color:#1f2328;background:#fff}h1,h2,h3{line-height:1.3}blockquote{border-left:3px solid #888;margin:12px 0;padding:6px 14px;background:#f6f8fa}.callout{padding:12px 14px;border-radius:8px;background:#f6f8fa;margin:12px 0}pre{padding:12px 14px;border-radius:8px;overflow:auto;background:#f6f8fa}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #d0d7de;padding:7px 10px;text-align:left}th{background:#f6f8fa;font-weight:600}img{max-width:100%;border-radius:8px}figcaption{font-size:13px;color:#666;margin-top:4px}.subpage{margin-top:40px;padding-top:24px;border-top:1px solid #d0d7de}.todo{display:flex;gap:8px;align-items:center;margin:4px 0}.toggle{margin:6px 0}.page-ref a,.attachment a{color:#2f81f7;text-decoration:none}.page-ref a:hover,.attachment a:hover{text-decoration:underline}.columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin:12px 0}.columns-3{grid-template-columns:repeat(3,minmax(0,1fr))}@media(max-width:680px){.columns,.columns-3{grid-template-columns:1fr!important}}span[data-bl-equation="1"]{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 5px;border-radius:4px;background:rgba(128,128,128,.12)}@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#191919}blockquote,.callout,pre{background:#242424}th,td{border-color:#333}th{background:#222}}'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escHTML(title(p))+'</title><style>'+css+cellCSS+fontCSS+'</style></head><body>'+sections.join('\n')+'</body></html>'
}
function toMarkdownBundle(p: Page,includeSubpages=false): string{
  if(!includeSubpages)return toMarkdown(p)
  const subs=collectSubpages(p)
  if(!subs.length)return toMarkdown(p)
  return [toMarkdown(p),...subs.map(sub=>'---\n\n'+toMarkdown(sub))].join('\n\n')
}
function exportCSV(ctx: ExportContext): void{
  if(!activeDatabase(S.doc,ctx.db.id))return toast(L('数据源已移除，无法导出','Data source is unavailable'))
  const live=liveContext(ctx)
  saveText((live.db.title||'Database')+' - '+live.v.name+'.csv','\ufeff'+formatSafeCSV(matrix(live),','),'text/csv')
}
function exportMenu(p: Page): void{
  const current=sessionOwner(),doc=S.doc,access=S.team?.access
  const valid=()=>current()&&S.doc===doc&&S.team?.access===access&&doc?.pages[p.id]===p&&hasPageAccess(p)
  if(!valid())return
  if(S.team?.bodyPending?.(p.id)){
    void S.team.waitForPages?.([p.id])?.then(ok=>{
      if(ok&&valid()&&!S.team?.bodyPending?.(p.id))exportMenu(p)
      else if(current())toast(L('页面已变化，请重新打开','Page changed. Open it again.'))
    }).catch(reportTransferError)
    return
  }
  const dbs=p.blocks.filter((b): b is TransferBlock & {db: string}=>b.type==='database'&&Boolean(activeDatabase(doc,b.db)))
  const subs=collectSubpages(p)
  let fmt='md'
  let includeSubs=false
  const options=[
    ['md',L('Markdown (.md)','Markdown (.md)'),{icon:'page'}],
    ['html',L('HTML 网页 (.html)','HTML (.html)'),{icon:'globe'}],
    ...dbs.map(b=>['csv:'+b.id,'CSV · '+(doc?.dbs[b.db]?.title||title(p))+' (.csv)',{icon:'table'}]),
    ['zip',L('工作区 Markdown、CSV 和附件 (.zip)','Workspace Markdown, CSV & media (.zip)'),{icon:'archive'}],
    ['ink',L('完整工作区备份 (.ink)','Workspace backup (.ink)'),{icon:'download'}],
  ]
  const descEl=note('') as HTMLElement
  const subWrap=div('export-opt-row')
  const refreshUI=(): void=>{
    const tips: Record<ExportFormatKey, string>={
      md:L('包含页面正文、待办和内联表格，适合在其他 Markdown 工具或 AI 中打开。','Includes page text, to-dos and inline tables. Great for Markdown tools or AI.'),
      html:L('生成带排版的独立 HTML 网页文件，可在浏览器直接阅读或打印为 PDF。','Generates a styled standalone HTML page ready for viewing or printing to PDF.'),
      zip:L('导出整个工作区的页面、数据库和上传附件，不含回收站与历史记录。','Exports active workspace pages, databases and media without trash or history.'),
      ink:L('包含全部页面、数据源、视图配置和上传附件，可用于完整恢复工作区。','Full workspace archive including all pages, databases, views and attachments.'),
    }
    const tipText=fmt==='md'||fmt==='html'||fmt==='zip'||fmt==='ink'?tips[fmt]:''
    descEl.textContent=fmt.startsWith('csv:')
      ?L('按当前视图导出数据库表格为 UTF-8 CSV，可直接用 Excel 或 Numbers 打开。','Exports the database table as UTF-8 CSV for Excel or Numbers.')
      :tipText
    const supportsSubs=fmt==='md'||fmt==='html'
    subWrap.hidden=!supportsSubs
    if(supportsSubs){
      const subToggle=toggle(
        L('包含子页面','Include subpages')+(subs.length?L('（共 '+subs.length+' 页）',' ('+subs.length+')'):L('（当前无子页面）',' (none)')),
        subs.length?includeSubs:false,
        (v: boolean)=>{if(subs.length)includeSubs=v},
      ) as HTMLButtonElement
      if(!subs.length){
        subToggle.disabled=true
        subToggle.classList.add('unavailable')
      }
      subWrap.replaceChildren(subToggle)
    }
  }
  const picker=select(options,fmt,(v: string)=>{fmt=v;refreshUI()},'input',{label:L('导出格式','Export format')})
  refreshUI()
  const runExport=async()=>{
    const whole=fmt==='ink'||fmt==='zip'
    const ids=!whole&&includeSubs&&(fmt==='md'||fmt==='html')?[p.id,...subs.map(page=>page.id)]:[p.id]
    const ready=whole?S.team?.waitForPages?.():ids.some(id=>S.team?.bodyPending?.(id))?S.team?.waitForPages?.(ids):undefined
    const rev=S.rev,edit=S.editSerial
    if(ready){
      submit.disabled=true
      picker.disabled=true
      descEl.textContent=L('正在读取导出所需的页面…','Loading the pages to export…')
      const ok=await ready
      if(!submit.isConnected)return
      if(!ok||rev!==S.rev||edit!==S.editSerial||ids.some(id=>S.team?.bodyPending?.(id))||
          whole&&S.team?.waitForPages?.()){
        closeModal()
        return toast(L('内容已变化或加载中断，请重新导出','Content changed or could not load. Export again.'))
      }
    }
    if(!valid())return closeModal()
    closeModal()
    if(fmt==='md'){
      saveText(title(p)+'.md',toMarkdownBundle(p,includeSubs),'text/markdown')
      toast(L('已导出 Markdown','Exported Markdown'))
    }else if(fmt==='html'){
      saveText(title(p)+'.html',toHTML(p,includeSubs),'text/html')
      toast(L('已导出 HTML','Exported HTML'))
    }else if(fmt.startsWith('csv:')){
      const bid=fmt.slice(4)
      const b=dbs.find(x=>x.id===bid)
      const ctx=b?resolveContext(b):null
      if(ctx)exportCSV(ctx)
    }else if(fmt==='zip'){
      void exportReadable()
    }else if(fmt==='ink'){
      void exportAll().catch(reportTransferError)
    }
  }
  const submit=btn('download',L('导出','Export'),()=>void runExport().catch(reportTransferError),'btn primary')
  modal([
    modalHead(L('导出','Export')+' · '+title(p)),
    div('modal-body stack export-form',field(L('导出格式','Export format'),picker),subWrap,descEl),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),submit),
  ],{width:480})
}
function requireImportReady(){
  if(S.team?.waitForPages?.())throw new TransferError('conflict',L('页面还在加载，稍后再导入','Wait for pages to finish loading before importing.'))
}
async function importBackup(file: unknown): Promise<void>{
  try{
    const store=S.store,team=S.team,actor=team?.info.user.id,workspaceId=team?.info.workspace?.id
    if(!store)throw Error(L('工作区尚未就绪，请稍后重试。','Workspace store is not ready.'))
    const changed=()=>Error(L('工作区或内容已更改，请重新选择备份。','The workspace or its contents changed. Select the backup again.'))
    const current=()=>{
      if(S.store!==store||S.team!==team||team?.ended||team?.paused||actor!==team?.info.user.id||workspaceId!==team?.info.workspace?.id)throw changed()
      requireImportReady()
      if(team&&(team.public||!team.info.canCreate))throw Error('需要成员权限才能导入工作区')
    }
    current()
    const validFile=validateImportFile(file,'ink')
    await flush()
    current()
    const original=S.doc,rev=S.rev,serial=S.editSerial
    let hasFiles=false
    function check(transferring=false){
      current()
      if(hasFiles&&team&&!team.info.upload)throw Error('此页面未开放附件上传')
      if(!team&&(original!==S.doc||rev!==S.rev||serial!==S.editSerial))throw changed()
      if(S.status!=='saved'||S.disconnected||(S.uploads||0)>(transferring?1:0))
        throw Error(L('请等待当前修改和附件保存完毕。','Wait for pending changes and uploads to finish.'))
    }
    check()
    const plan=validateBackupPlan(await store.prepareBackup(validFile,undefined,L))
    hasFiles=!!plan.files.length
    check()
    if($('#dialog .modal'))return
    const sanitized=sanitizeImportedDoc(plan.doc,{mode:'backup',inPlace:true,availableAssets:new Set(plan.files.map(e=>e.key))})
    plan.doc=sanitized.doc
    if(plan.files.length&&(sanitized.stats.missingAttachments||sanitized.stats.invalidCovers||sanitized.stats.invalidFileEntries)){
      const live=collectAssetKeys(plan.doc)
      plan.files=plan.files.filter(e=>live.has(e.key))
      plan.mediaBytes=plan.files.reduce((n,e)=>n+e.file.size,0)
      hasFiles=!!plan.files.length
    }
    const copy=team?.prepareImportCopy(plan.doc)
    if(copy)plan.doc=copy.doc
    const docs=Object.values(plan.doc.pages)
    const records=docs.filter(p=>p.db).length,count=docs.length-records,tables=Object.keys(plan.doc.dbs).length
    const amount=sizeText(plan.mediaBytes)
    const summary=L(count+' 个页面、'+tables+' 个数据库、'+records+' 条记录、'+plan.files.length+' 个附件（'+amount+'）',
      count+' pages, '+tables+' databases, '+records+' records, '+plan.files.length+' attachments ('+amount+')')
    const heading=team?'将备份导入个人空间？':L('用备份替换此工作区？','Replace this workspace?')
    const restore=async()=>{
      check()
      const write=async(signal: AbortSignal,update: (i: number,total: number,name: string,ratio?: number)=>void): Promise<NotebookDoc>=>{
        const guard=()=>check(true)
        const checkRev=async()=>{
          const cur: unknown=await store.revision(signal)
          if(typeof cur!=='number'||!Number.isSafeInteger(cur))throw new TransferError('invalid-response',L('工作区版本号响应无效','Invalid revision response'))
          if(cur!==rev)throw changed()
        }
        guard()
        // A second tab can save while the preview or upload dialog is open.
        if(!team)await checkRev()
        const savedDoc: unknown=await store.saveBackup(plan,update,signal,guard)
        if(!isRecord(savedDoc))throw new TransferError('invalid-response',L('保存备份返回数据无效','Invalid backup save response'))
        const restored=validateDoc(savedDoc)
        if(plan.files.length)for(const k of collectAssetKeys(savedDoc))if(!isAssetKey(k))throw new TransferError('invalid-response',L('附件上传后返回了无效的附件 ID','Invalid attachment ID after upload'))
        if(!team&&plan.files.length)await checkRev()
        stopAborted(signal)
        return restored
      }
      const doc=await transferTask(L('正在导入备份','Importing backup'),write)
      check()
      if(copy)return copy.save()
      replaceWorkspace(doc,L('导入备份','Imported backup'))
      const restored=S.doc
      await flush()
      if(!restored||S.store!==store||restored===original||S.doc!==restored||S.status!=='saved'||S.rev<=rev)
        throw Error(L('未确认备份已保存，请检查同步状态。','Could not confirm the restore. Check the save status.'))
      const target=(doc.home?restored.pages[doc.home]:undefined)||pages(restored,false)[0]
      if(target)S.navigate(target)
      if(sanitized.warnings.length)toast(L('备份已导入（已自动清理 '+sanitized.warnings.length+' 项异常引用）','Backup imported with '+sanitized.warnings.length+' warnings.'))
    }
    const submit=btn(null,team?'导入副本':L('替换','Replace'),()=>{
      if($('#dialog .modal')!==dialog||submit.disabled)return
      submit.disabled=true
      closeModal()
      void restore().catch(reportTransferError)
    },team?'btn primary':'btn danger-fill')
    const dialog=modal([modalHead(heading),div('modal-body stack',div('import-origin',validFile.name),div('',summary),
      ...warningNotes(sanitized.warnings),
      note(team?'原有笔记保持不变。人员和共享权限需在导入后重新指定。':
        L('当前内容会保留在工作区历史版本中。也可以先下载一份备份。','The current workspace is kept in version history. You may also download it first.')),
      plan.files.length?note(L('确认后开始写入附件。中途取消会保留已写入的附件。','Files are written after confirmation. Cancelling keeps files already saved.')):null,
      !team?btn('download',L('下载当前备份','Download current backup'),()=>exportAll().catch(reportTransferError),'btn border'):null),
      div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),submit)],{width:430,title:heading,focus:false})
  }catch(e){reportTransferError(e)}
}
function locations(report:Diagnostics,expand=true){
  if(!report.count)return
  const heading=L('需核对 '+report.count+' 项转换',report.count+' conversions to review')
  return h('details',{class:'import-issues',open:expand},h('summary','',heading),
    report.issues.map(item=>{
      const place=[item.path,L('第 '+item.line+' 行','Line '+item.line),item.column?L('第 '+item.column+' 列','Column '+item.column):'']
      return div('import-issue',h('strong','',place.filter(Boolean).join(' · ')),span('',L(...issueLabels[item.kind])),
        item.sample?h('code','',item.sample):null)
    }),
    report.count>report.issues.length?note(L('仅列出前 '+report.issues.length+' 项。','Showing the first '+report.issues.length+' entries.')):null)
}
function sourceList(paths:string[],targets:string[]){
  return h('details','import-sources',h('summary','',L('来源文件','Source files')+' · '+paths.length),
    paths.slice(0,120).map((name,i)=>div('import-source',span('',name),span('',targets[i]||''))),
    paths.length>120?note(L('仅列出前 120 个文件。','Showing the first 120 files.')):null)
}
export function parseCSV(text: unknown,file?: {name?: string}|null,origin?:CsvOrigin): {top: string[];rows: string[][]}{
  if(typeof text!=='string')throw new TransferError('corrupt-source',L('CSV 内容必须是文本','CSV content must be text'))
  if(text.includes('\u0000'))throw new TransferError('corrupt-source',L('CSV 文件包含二进制控制字符，无法导入','CSV contains binary null bytes'))
  return parseCSVTable(text,file?.name||'',L('列 ','Column '),L('表格为空','Empty table'),false,origin)
}
// Merging writes new records and the source DB's index. A linked host
// only provides the entry point; its own layout and timestamp stay untouched.
function canMergeCSV({p,b,db}: CSVMergeContext): boolean{
  const {team,doc}=S,source=doc?.pages[db.page],host=doc?.pages[p.id]
  const block=host?.blocks.find(item=>item.id===b.id)
  if(!doc||!source||!host||doc.dbs[db.id]!==db||db.trash||trashed(doc,source)||trashed(doc,host)||
    block?.type!=='database'||block.db!==db.id||!!block.linked!==!!b.linked||(!block.linked&&source!==host))return false
  if(!team)return !source.locked&&!db.locked
  if(team.ended||team.paused||team.public||team.role(host)<1)return false
  const role=team.info.dbRoles[db.id]??team.role(source)
  // Content-only members get a locked page projection, yet may add records.
  return !team.info.pageLocks?.[source.id]&&(team.canEdit(source)||team.role(source)===3)&&role>=3&&(!db.locked||role===5)
}
function csvSchemaWritable(db?: Database | null): boolean{
  return !db||!S.team||!db.locked&&(S.team.info.dbRoles[db.id]??S.team.role(S.doc?.pages[db.page]))>=4&&
    !S.team.info.schemaLocked[db.id]
}
function csvWritable(db: Database,c?: Column | null): boolean{
  return !!c&&!readOnly.includes(c.type)&&!['relation','file'].includes(c.type)&&
    !S.team?.info.readOnly[db.id]?.includes(c.id)
}
function csvTarget(ctx?: CSVMergeContext|null): ()=>boolean{
  const {team,store,pageId,peekId,doc}=S,user=team?.info.user.id,workspace=team?.info.workspace?.id
  const source=ctx&&doc?.pages[ctx.db.page]
  const shape=ctx&&JSON.stringify(ctx.db)
  // A peer can update the title without advancing its timestamp. Check the
  // acknowledged projection separately from the currently displayed row.
  const rows=ctx?.db.order.map(id=>{
    const p=doc?.pages[id]
    return {id,p,confirmed:S.base?.pages[id],updated:p?.updated,title:p?.title}
  })
  const access=team?.access
  return ()=>{
    if(S.team!==team||S.store!==store||S.doc!==doc||team?.ended||team?.paused||team?.public||
      team?.info.user.id!==user||team?.info.workspace?.id!==workspace)return false
    if(!ctx)return !team||team.info.canCreate&&team.access===access
    return S.pageId===pageId&&S.peekId===peekId&&source===doc?.pages[ctx.db.page]&&canMergeCSV(ctx)&&
      team?.access===access&&shape===JSON.stringify(ctx.db)&&
      !!rows?.every(({id,p,confirmed,updated,title})=>p===doc?.pages[id]&&confirmed===S.base?.pages[id]&&
        updated===p?.updated&&title===p?.title)
  }
}
async function csvDialog(file:File, text:string, ctx:CSVMergeContext|null|undefined, current:()=>boolean){
  const stale=()=>toast(L('工作区、目标数据库或权限已变化，请重新导入。','The workspace, database or permissions changed. Reopen the import.'))
  const initialDoc=S.doc
  if(!current()||!initialDoc)return stale()
  const origin:CsvOrigin={headers:[],heading:1,lines:[],blanks:0}
  const {top,rows}=parseCSV(text,file,origin)
  const db=ctx?.db
  const people=S.team?.info?.people||[]
  const directory=JSON.stringify(people)
  const allowNew=csvSchemaWritable(db)
  const shapes=new Map(db?.columns.map(c=>[c.id,c.type])||[])
  const editableCols=db?db.columns.filter(c=>csvWritable(db,c)):[]
  const titleCol=editableCols.find(c=>c.type==='title')
  const hasExplicitTitleMatch=!!(titleCol&&top.some(name=>name===titleCol.name))
  const claimed=new Set<string>()
  const fields: CSVFieldDraft[]=top.map((name,i)=>{
    const matches=editableCols.filter(c=>c.name===name&&!claimed.has(c.id))
    const known=matches.length===1?matches[0]:undefined
    let target=known?.id||''
    if(matches.length>1)target='skip'
    if(!target&&db?.columns.some(c=>c.name===name&&!csvWritable(db,c)))target='skip'
    if(!target&&!i&&db&&titleCol&&!hasExplicitTitleMatch&&!claimed.has(titleCol.id))target=titleCol.id
    if(!target&&!allowNew)target='skip'
    if(target&&target!=='skip')claimed.add(target)
    const targetCol=target?editableCols.find(c=>c.id===target):null
    const type=targetCol?.type||(!db&&!i?'title':inferCSVColumnType(initialDoc,rows.map(a=>a[i]??'')))
    return {name,type,target}
  })
  const typeMeta: Record<string, string[]>=types
  const typesList=Object.keys(types).filter(t=>!readOnly.includes(t)&&!['relation','file','title',...(people.length?[]:['person'])].includes(t))
  const check=()=>{
    if(!current()||fields.some(f=>f.type==='person'||db?.columns.find(c=>c.id===f.target)?.type==='person')&&
       directory!==JSON.stringify(S.team?.info.people||[])||db&&fields.some(f=>{
      if(!f.target)return !allowNew||!csvSchemaWritable(db)
      if(f.target==='skip')return false
      const col=db.columns.find(c=>c.id===f.target)
      return !col||!editableCols.includes(col)||!csvWritable(db,col)||shapes.get(f.target)!==col.type
    }))throw Error(L('工作区、目标数据库或权限已变化，请重新导入。','The workspace, database or permissions changed. Reopen the import.'))
  }
  const receipt=await importReceipt('csv',[file],check,undefined,undefined,db?.id)
  check()
  const options={people,allowNew,readOnly:db&&S.team?S.team.info.readOnly[db.id]||[]:[]}
  const convert=()=>planCSV(file.name,{top,rows,origin},fields,db,options)
  let plan=convert()
  const firstMapping=receipt?.previous?.mapping?await mappingProof(plan):undefined
  check()
  if(!await confirmNewImport(receipt,check,{mapping:firstMapping,merge:!!db,path:file.name}))return
  check()
  const owns=sessionOwner(),landing=S.pageId,peek=S.peekId
  const controls=div('csv-fields'),summary=div('import-csv-summary')
  const buildSummary=()=>{
    const report=locations(plan)
    const detail=plan.columns.map((c,i)=>div('import-source',
      span('',(i+1)+' · '+(origin.headers[i]||L('空列名','Blank header'))),
      span('',c?c.name+' · '+typeName(c.type):L('跳过','Skip'))))
    summary.replaceChildren(h('details','import-sources',h('summary','',L('原始字段与目标属性','Source and destination fields')+' · '+top.length),...detail))
    if(report)summary.append(report)
  }
  function refresh(){
    if(!current())return stale()
    plan=convert()
    buildSummary()
  }
  const destinations=editableCols.map((c,i)=>[c.id,
    editableCols.some(o=>o!==c&&o.name===c.name)?c.name+' · '+(i+1)+' · '+typeName(c.type):c.name,
    {icon:typeMeta[c.type]?.[2]}])
  function draw(){
    controls.replaceChildren(...fields.map((f,i)=>{
      const name=input(f.name,L('名称','Name'),v=>{f.name=v},{readOnly:!!f.target,onchange:refresh})
      const kind=select((!db&&!i?['title']:typesList).map(k=>[k,typeName(k),{icon:typeMeta[k]?.[2]}]),f.type,
        next=>{f.type=next;refresh()},'input',{label:L('列类型','Column type')+' · '+f.name})
      const mapping=db?select([...(allowNew?[['',L('新建列','New property')]]:[]),['skip',L('跳过','Skip')],...destinations],
        f.target,id=>{f.target=id;draw();refresh()},'input',{label:L('导入到','Import into')+' · '+top[i]}):null
      return div('row',name,mapping,!f.target?kind:null)
    }))
  }
  let busy=false
  async function run(){
    if($('#dialog .modal')!==dialog||busy)return
    const mapped=fields.map(f=>f.target).filter(id=>id&&id!=='skip')
    if(new Set(mapped).size!==mapped.length)return toast(L('请将各列映射到不同的属性','Choose a different property for each column'))
    if(fields.every(f=>f.target==='skip'))return toast(L('请至少导入一列','Choose at least one column'))
    if(db&&!rows.length)return toast(L('没有可追加的记录','No records to append'))
    const live=()=>{
      if($('#dialog .modal')!==dialog)throw new DOMException('Cancelled','AbortError')
      check()
    }
    async function add(){
      live()
      const {host,records}=plan
      const pages=host?[host,...records]:records
      const ids=pages.map(p=>p.id),dbIds=host?[plan.db.id]:[]
      checkImportPages(ids,dbIds)
      if(receipt){
        await flush()
        live()
        if(S.team&&!await S.team.connected()||S.disconnected||S.status!=='saved')
          throw Error(L('请在保存完成后重试','Wait until changes are saved and retry'))
        live()
        const [mapping,output]=await Promise.all([mappingProof(plan),outputProof(pages)])
        live()
        checkImportPages(ids,dbIds)
        await receipt.prepare(ids[0],{mapping,output})
        live()
        await receipt.submitted(ids)
        live()
        checkImportPages(ids,dbIds)
      }
      let applied=false
      change(L('导入 CSV','Import CSV'),()=>{
        applyCSV(S.doc!,plan,db)
        applied=true
      },!!ctx,null,'','loaded')
      if(!applied)return
      closeModal()
      if(receipt||host){
        await flush()
        if(!owns())return
        const confirmed=S.base?.dbs[plan.db.id]
        const order=new Set(confirmed?.order)
        if(S.status!=='saved'||!confirmed||!ids.every(id=>S.base?.pages[id])||records.some(p=>!order.has(p.id)))
          throw Error(L('未确认导入，请核对同步后重选同一文件。','Import unconfirmed. Check sync and reselect this file.'))
        await receipt?.committed()
        if(host&&owns()&&S.pageId===landing&&S.peekId===peek&&S.doc?.pages[host.id]&&hasPageAccess(S.doc.pages[host.id]))
          S.navigate(S.doc.pages[host.id])
      }
      if(owns())toast(L('导入了 '+rows.length+' 条记录','Imported '+rows.length+' records'))
    }
    try{
      live()
      busy=true
      controls.inert=true
      submit.disabled=true
      if(receipt)await receipt.exclusive(add)
      else await add()
    }catch(e){if(owns())reportTransferError(e)}
    finally{busy=false;controls.inert=false;submit.disabled=false}
  }
  draw()
  buildSummary()
  const submit=btn(null,L('导入','Import'),()=>void run(),'btn primary')
  const dialog=modal([modalHead((db?L('合并 CSV','Merge CSV'):L('导入数据库','Import database'))+' · '+rows.length+L(' 行',' rows')),
    div('modal-body stack',div('import-origin',file.name+' → '+(db?.title||L('新数据库','New database'))),
      note(L('第 '+origin.heading+' 行用作列名。检查列类型后导入。','Line '+origin.heading+' contains headers. Check each type before importing.')),
      origin.blanks?note(L('跳过 '+origin.blanks+' 个空行。','Omitting '+origin.blanks+' blank rows.')):null,
      controls,summary,
      !receipt?note(L('当前浏览器无法保留导入回执。','Import receipts are unavailable in this browser.')):null),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),submit)],{width:560})
}
async function chooseCSV(ctx?: CSVMergeContext|null){
  const current=csvTarget(ctx)
  if(!current())return toast(L('当前没有导入权限','Import is not available'))
  const [file]=await pickFiles('.csv,.tsv')
  if(!file)return
  try{
    const maxBytes=Number(S.store?.config?.maxDocument)||DEFAULT_TEXT_MAX
    await csvDialog(file,await readUtf8Text(validateImportFile(file,'csv',{maxBytes}),file.name,maxBytes),ctx,current)
  }catch(e){reportTransferError(e)}
}
// File reads and native pickers can outlive the selected workspace.
function importTarget(){
  const team=S.team,store=S.store,actor=team?.info.user.id,workspace=team?.info.workspace?.id
  const access=team?.access
  const check=()=>{
    if(store!==S.store||team!==S.team||team?.ended||team?.paused||team?.info.user.id!==actor||team?.info.workspace?.id!==workspace)
      throw new DOMException('已取消','AbortError')
    if(team?.access!==access)throw new TransferError('conflict',L('权限已变化，请重新选择文件。','Permissions changed. Select the files again.'))
    if(team?.public)throw Error(L('当前账号没有新建页面权限','You do not have permission to create pages'))
    if(S.team&&!S.team.canNew(null))throw new DOMException('已取消','AbortError')
  }
  check()
  return check
}
async function importReceipt(kind:'zip'|'folder'|'notes'|'csv',files:readonly File[],check:()=>void,
    signal?:AbortSignal,progress?:TransferProgressCallback,target=''){
  const store=S.store,team=S.team
  const context=team?await team.importScope?.():store?.local?{
    db:store.local,store:'workspace',scope:'imports-'+(store.private?'server':'local')+'-'+pathPrefix(),
    active:()=>store===S.store&&!S.team
  }:undefined
  check()
  if(!context)return
  const id=await importFingerprint(kind,files,signal,progress)
  check()
  if(id&&(kind==='notes'||kind==='csv')){
    const source=await receiptDigest([kind,target,files.map(file=>file.name.normalize('NFC')).sort()])
    const fingerprint=kind==='csv'?await receiptDigest([kind,target,/\.tsv$/i.test(files[0].name),id]):id
    check()
    return openReceipt(context,fingerprint,source)
  }
  return openReceipt(context,id)
}

async function confirmNewImport(receipt:ImportReceipt|undefined,check:()=>void,info?:{path:string,mapping?:string,merge?:boolean}){
  const prior=receipt?.previous||receipt?.sameName
  if(!receipt||!prior||prior.phase==='preparing')return true
  const different=!receipt.previous
  const known=different?[]:await receipt.targets()
  check()
  if(info&&S.team){
    if(!await S.team.connected())throw Error(L('请先恢复连接，核对上次导入。','Reconnect to verify the last import.'))
    check()
    const ready=S.team.waitForPages?.(known.filter(id=>S.team?.bodyPending?.(id)))
    if(ready&&!await ready)throw Error(L('导入的页面还在加载。','Imported pages are still loading.'))
  }
  check()
  const target=(id:string)=>{
    const doc=S.doc
    const p=doc&&Object.hasOwn(doc.pages,id)&&doc.pages[id]
    return p&&!p.template&&!trashed(doc,p)&&hasPageAccess(p)?p:null
  }
  const available=[...new Set(known)].filter(id=>target(id))
  const existing=target(prior.root)||target(available[0])
  const incomplete=!different&&(!known.length||available.length!==new Set(known).size||!target(prior.root))
  const edited=!different&&!incomplete&&prior.output&&prior.output!==await outputProof(known.map(id=>target(id)!))
  const remapped=!!(info?.mapping&&prior.mapping&&info.mapping!==prior.mapping)
  check()
  // If the acknowledgement was lost, compare against the confirmed
  // projection before promoting the local receipt. Never resend a write.
  if(!different&&prior.phase==='submitted'&&prior.output&&!incomplete&&!edited&&known.every(id=>S.base?.pages[id])){
    if(prior.output===await outputProof(known.map(id=>S.base!.pages[id])))await receipt.committed()
    check()
  }
  const heading=different?L('同名文件内容已变化','Same filename, different contents'):existing?L('已导入这批文件','Already imported'):
    prior.phase==='submitted'?L('上次提交还需核对','Check the previous import'):L('上次导入的页面已不可用','Previous import unavailable')
  return new Promise<boolean>(resolve=>{
    const open=existing&&btn(null,L('打开原页','Open page'),()=>{
      try{
        check()
        const live=target(existing.id)
        closeModal()
        if(live)S.navigate(live)
        else toast(L('页面已移除或权限已变化','Page unavailable or access changed'))
      }catch(e){reportTransferError(e)}
    },'btn primary')
    modal([modalHead(heading),div('modal-body',
      info?div('import-origin',info.path):null,
      different?note(L('同名文件曾经导入。请核对版本，原有内容会保留。','A file with this name was imported before. Check the version. Existing content will be kept.')):null,
      incomplete?note(L('上次导入的部分记录或回执不可用。请先检查权限、回收站和保存状态。','Some earlier records or receipts are missing. Check access, trash and sync.')):null,
      edited?note(L('导入后的内容或位置已变化，打开原页可核对后续编辑。','The imported content or its location changed. Open the original to review edits.')):null,
      remapped?note(L('当前默认字段映射与上次不同。','The current default mapping differs from the last import.')):null,
      info?.merge?note(L('再次追加会创建新的记录，不会替换已有记录。','Appending again creates new records and keeps the existing ones.')):null,
      existing?(!different&&!edited&&!incomplete?note(L('已找到上次导入的内容，打开原页即可查看。','Open the original to review your earlier import.')):null):
      note(L('请先确认同步状态和回收站。另存一份会创建新的独立页面。','Check sync and trash first. Saving a copy creates new pages.'))),
      div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn subtle'),grow(),
        btn(null,info?.merge?L('再追加一份','Append another copy'):L('另存一份','Import another copy'),()=>{resolve(true);closeModal()},'btn border'),open)],
    {width:420,title:heading,cls:'import-replay',close:()=>resolve(false)})
  })
}

function checkImportPages(ids:string[],dbs:string[]=[]){
  if(!S.doc||ids.some(id=>Object.hasOwn(S.doc!.pages,id))||dbs.some(id=>Object.hasOwn(S.doc!.dbs,id)))
    throw new TransferError('conflict',L('导入目标已变化，请重新选择文件','Import target changed. Select the files again.'))
  if(S.status==='conflict')throw new TransferError('conflict',L('请先处理保存冲突','Resolve save conflicts first'))
}
async function filesToNotes(files: readonly File[]){
  const check=importTarget()
  const owns=sessionOwner(),landing=S.pageId,peek=S.peekId
  if(!Array.isArray(files)||!files.length)return
  const maxDoc=Number(S.store?.config?.maxDocument)||0,maxSingle=maxDoc||DEFAULT_TEXT_MAX
  let totalBytes=0
  const validated=files.map(file=>{
    const v=validateImportFile(file,'md',{maxBytes:maxSingle})
    if(maxDoc&&(totalBytes+=v.size)>maxDoc)throw new TransferError('limit',L('所选文件总大小超过工作区容量限制','Selected files exceed workspace size limit'))
    return v
  })
  const report:Diagnostics={count:0,issues:[]}
  const first=new Set<string>(),repeated=new Set<string>()
  for(const file of files){
    if(first.has(file.name))repeated.add(file.name)
    first.add(file.name)
  }
  const names=files.map((file,i)=>repeated.has(file.name)?file.name+' · #'+(i+1):file.name)
  const notes=await Promise.all(validated.map(async(file,i)=>{
    const source=await readUtf8Text(file,file.name||'',maxSingle)
    const parsed=parseImportedNote(source,file.name||'')
    if(!/\.txt$/i.test(file.name||''))checkMarkdown(report,names[i],source,parsed.body)
    const p=newPage(parsed.title,null,{full:!!pref.defaultFull,small:!!pref.defaultSmall}) as Page
    p.blocks=parseMarkdown(parsed.body,/\.txt$/i.test(file.name||'')?'lines':'markdown')
    if(!p.blocks.length)p.blocks=[block()]
    return p
  }))
  if(!notes.length)return
  const receipt=await importReceipt('notes',files,check)
  check()
  if(!await confirmNewImport(receipt,check,{path:files.length===1?names[0]:L(files.length+' 个文件',files.length+' files')}))return
  check()
  const titles=notes.map(p=>p.title)
  const details=()=>div('modal-body stack',sourceList(names,titles),locations(report))
  if(report.count){
    const confirmed=await new Promise<boolean>(resolve=>{
      modal([modalHead(L('核对笔记转换','Review note conversion')),details(),div('modal-foot',
        btn(null,L('取消','Cancel'),closeModal,'btn border'),
        btn(null,L('确认导入','Import'),()=>{resolve(true);closeModal()},'btn primary'))],
      {width:520,cls:'import-notes',close:()=>resolve(false)})
    })
    if(!confirmed)return
  }
  const sorted=notes.map((p,i)=>({name:files[i].name,p})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(r=>r.p)
  const proof=receipt?await outputProof(sorted):undefined
  check()
  const add=async()=>{
    check()
    const ids=notes.map(n=>n.id)
    if(receipt){
      await flush()
      check()
      if(S.team&&!await S.team.connected()||S.disconnected||S.status!=='saved')
        throw Error(L('请在保存完成后重试','Wait until changes are saved and retry'))
      check()
    }
    checkImportPages(ids)
    await receipt?.prepare(notes[0].id,{output:proof})
    check()
    await receipt?.submitted(sorted.map(p=>p.id))
    check()
    checkImportPages(ids)
    // Stand-alone text files create roots. No contents of an unrelated
    // deferred page or implicit links in the open note are part of the edit.
    const scope=S.doc?.home?{create:ids}:'loaded'
    change(L('导入笔记','Import notes'),()=>{
      const doc=S.doc
      if(!doc)return
      for(const p of notes)doc.pages[p.id]=p
      if(!doc.home)doc.home=notes[0].id
    },false,null,'',scope)
    if(!ids.every(id=>S.doc?.pages[id]))return
    await flush()
    check()
    if(S.status!=='saved'||!ids.every(id=>S.base?.pages[id]))
      throw Error(L('未确认导入，请核对同步后重选同一文件。','Import unconfirmed. Check sync and reselect this file.'))
    await receipt?.committed()
    check()
    const target=S.doc?.pages[notes[0].id]
    if(target&&S.pageId===landing&&S.peekId===peek&&hasPageAccess(target)&&!trashed(S.doc,target))S.navigate(target)
    if(owns()&&S.status==='saved')toast(L('已导入 '+notes.length+' 页','Imported '+notes.length+' pages'),L('查看来源','View sources'),()=>{
      if(owns()&&ids.every(id=>S.doc?.pages[id]&&hasPageAccess(S.doc.pages[id])&&!trashed(S.doc,S.doc.pages[id])))
        modal([modalHead(L('导入来源','Import sources')),details()],{width:520})
    },5200)
  }
  if(receipt)await receipt.exclusive(add)
  else await add()
}
async function transferTask<T>(caption: string,run: TransferTaskRunner<T>): Promise<T>{
  const controller=new AbortController(),progress=h('progress',{class:'transfer-meter',max:1,value:0}) as HTMLProgressElement
  const count=span('meta','') as HTMLSpanElement,current=span('truncate grow','') as HTMLSpanElement
  let active=true
  const abort=(): void=>{if(active)controller.abort()}
  const cancel=btn(null,L('取消','Cancel'),()=>{if(active)cancelUpload(controller);cancel.disabled=true},'btn border') as HTMLButtonElement
  const dlg=modal([div('modal-head',h('h2','',caption)),div('modal-body stack',div('row',current,count),progress),
    div('modal-foot',cancel)],{width:440,title:caption,strict:true,cls:'strict',focus:false,close:abort}) as HTMLElement
  const update: TransferProgressCallback=(i,total,name,ratio=0)=>{
    progress.value=(i+ratio)/Math.max(total,1);count.textContent=(i+1)+' / '+total
    current.textContent=name
  }
  S.uploads=(S.uploads||0)+1
  if(typeof window!=='undefined')window.addEventListener('bl:end',abort)
  try{
    const result=await run(controller.signal,update)
    stopAborted(controller.signal)
    return result
  }catch(err){stopAborted(controller.signal);throw err}
  finally{
    active=false
    if(typeof window!=='undefined')window.removeEventListener('bl:end',abort)
    S.uploads=Math.max(0,(S.uploads||1)-1)
    if($('#dialog .modal')===dlg)closeModal()
  }
}
async function exportReadable(): Promise<void>{
  if(S.team?.waitForPages?.())return toast(L('页面还在加载，稍后可以导出','Please wait for pages to load before exporting.'))
  try{
    if(!S.doc)return
    const store=S.store
    if(!store)throw new TransferError('unknown',L('当前存储不支持读取附件','Storage cannot read attachments'))
    const doc=clone(S.doc) as NotebookDoc
    const entries=exportEntries(doc,pages(doc),toMarkdown,display,delimited,(id,signal)=>readExportAsset(store,id,signal))
    if(!entries.length)return toast(L('没有可导出的页面','No pages to export'))
    const zip=await transferTask(L('正在打包 Markdown 和附件','Exporting Markdown & attachments'),
      (signal,update)=>writeZip(entries,update,signal))
    download(zip,safeFilename(activeWorkspaceName(doc)+'-'+new Date().toISOString().slice(0,10)+'.zip','workspace.zip'))
    toast(L('已打包 ','Packed ')+entries.length+L(' 个文件',' files'))
  }catch(e){reportTransferError(e)}
}
async function importExported(folder = false, presetFiles: File[] | null = null): Promise<void>{
  closeModal()
  try{
    // Parsing, diagnostics and duplicate detection use the selected files
    // and directory only. A full workspace is required before the first
    // upload and throughout the eventual write.
    const current=importTarget()
    let applying=false
    const check=()=>{
      current()
      if(applying)requireImportReady()
    }
    const chosen: File[]=presetFiles??await pickFiles(folder?'':'.zip',folder,folder)
    if(!Array.isArray(chosen)||!chosen.length)return
    check()
    if(!folder)validateImportFile(chosen[0],'zip')
    else if(!chosen.every(f=>isBlob(f)))throw new TransferError('corrupt-source',L('文件夹包含无效文件项','Folder contains an invalid file'))
    const rawLabel=folder?String((chosen[0] as DirectoryFileLike).webkitRelativePath||chosen[0].name||'').split('/')[0]:String(chosen[0].name||'').replace(/\.zip$/i,'')
    const label=safeFilename(rawLabel,L('导入的笔记','Imported notes'))
    const {plan,warnings,receipt}=await transferTask(L('正在读取笔记和表格','Reading notes and tables'),async(signal,update)=>{
      const rawSrc=folder?directoryFiles(chosen as DirectoryFileLike[]):await readZip(chosen[0],signal)
      const pre=await preflightArchiveSources(rawSrc,signal)
      const p=await prepareMigration(pre.sources,label,parseMarkdown,signal,(i,total,name)=>update(i-1,total,name,1))
      const san=sanitizeImportedDoc(p.doc,{mode:'migration',pendingMedia:new Set<object>(p.media.map(m=>m.media)),inPlace:true})
      const receipt=await importReceipt(folder?'folder':'zip',chosen,check,signal,update)
      return {plan:p,warnings:[...pre.warnings,...san.warnings],receipt}
    })
    check()
    if(!await confirmNewImport(receipt,check))return
    check()
    const resume=receipt?.previous?.phase==='preparing'?receipt.previous:null
    const name=input(plan.root.title,L('导入页面名称','Import page title')) as HTMLInputElement
    const maxFile=S.store?.config?.maxFile
    if(maxFile&&maxFile>0&&plan.media.some(item=>item.src.size>maxFile))
      throw new TransferError('limit',L('导入的附件超过单文件大小限制','An imported attachment exceeds the file size limit'))
    const capacity=()=>{
      const max=S.store?.config?.maxDocument
      if(max&&new Blob([JSON.stringify(S.doc),JSON.stringify(plan.doc)]).size>max-1024)
        throw new TransferError('limit',L('文字和表格超过当前工作区容量，请拆成几次导入或调整元数据上限。','The combined notes exceed the workspace metadata limit. Adjust the limit or reduce the selection.'))
    }
    capacity()
    const add=async()=>{
        check()
        const origin=viewOwner(),initialHash=globalThis.location?.hash
        plan.root.title=name.value.trim()||plan.root.title
        capacity()
        const free=()=>checkImportPages(Object.keys(plan.doc.pages),Object.keys(plan.doc.dbs))
        free()
        await receipt?.prepare(plan.root.id)
        check()
        if(plan.media.length){
          if(S.team&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
          const baseStore=S.store
          if(!baseStore||typeof baseStore.upload!=='function')throw new TransferError('unknown',L('当前存储未提供附件上传能力','Storage does not support uploads'))
          const uploadStore=createValidatedUploadStore({
            upload:(file,progress,signal)=>{
              check()
              if(S.team&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
              if(S.status==='conflict')throw new TransferError('conflict',L('请先处理保存冲突','Resolve save conflicts first'))
              return baseStore.upload(file,progress,signal)
            }
          })
          await transferTask(L('导入引用的附件','Importing referenced files'),
            (signal,update)=>saveMigration(plan,{
              upload:async(file,progress,abort,source)=>{
                check()
                if(S.team&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
                const send=()=>uploadStore.upload(file,progress,abort)
                if(!receipt||!source)return send()
                return receipt.upload(source.src.path,file,id=>{
                  check()
                  return baseStore.hasUpload(id,file.size,abort)
                },send)
              }
            },signal,update))
          for(const m of plan.media)if(!isAssetKey(m.media.asset))throw new TransferError('invalid-response',L('附件上传未返回有效的附件 ID，已取消写入','Upload missing valid asset ID'))
        }
        check()
        if(plan.media.length&&S.team&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
        capacity()
        free()
        await receipt?.submitted(plan.sourcePages)
        check()
        free()
        if(plan.media.length&&S.team&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
        change(L('导入工作区','Import pages'),()=>{
          const doc=S.doc
          if(!doc)return
          Object.assign(doc.pages,plan.doc.pages);Object.assign(doc.dbs,plan.doc.dbs)
          if(!doc.home)doc.home=plan.root.id
        },false,null)
        if(!S.doc?.pages[plan.root.id])throw new TransferError('conflict',L('内容已变化，请重新核对导入。','Content changed. Check the import again.'))
        await flush()
        check()
        if(S.status!=='saved'||!S.base?.pages[plan.root.id])
          throw Error(L('尚未确认导入，请检查同步状态','Import not confirmed. Check your sync status.'))
        await receipt?.committed()
        check()
        const target=S.doc.pages[plan.root.id]
        if(origin()&&initialHash===globalThis.location?.hash&&!$('#dialog .modal')&&
           target&&!trashed(S.doc,target)&&hasPageAccess(target))S.navigate(target)
        toast(warnings.length?L('已添加到新页面（含 '+warnings.length+' 项降级提示，可撤销本次导入）','Added with '+warnings.length+' warnings.'):L('已添加到新页面，可撤销本次导入','Added as a new page. You can undo this import.'))
    }
    const labelSave=resume?L('继续导入','Resume import'):L('导入','Import')
    const save=async()=>{
      const visible=()=>$('#dialog .modal')===dialog
      if(!visible()||submit.disabled)return
      submit.disabled=true
      name.disabled=true
      try{
        current()
        if(S.team){
          submit.textContent=L('正在核对…','Checking…')
          const connected=await S.team.connected()
          if(!visible())return
          current()
          if(!connected||S.disconnected)throw new TransferError('conflict',L('请联网后再导入。','Reconnect before importing.'))
          if(plan.media.length&&!S.team.info.upload)throw new TransferError('permission','此页面未开放附件上传')
          const ready=S.team.waitForPages?.()
          if(ready){
            submit.textContent=L('正在载入页面…','Loading pages…')
            const complete=await ready
            if(!visible())return
            current()
            const refreshed=complete&&await S.team.connected()
            if(!visible())return
            current()
            if(!refreshed||S.disconnected)throw new TransferError('conflict',L('页面未加载完成，请重试。','Some pages are unavailable. Retry.'))
          }
        }
        applying=true
        check()
        closeModal()
        if(receipt)await receipt.exclusive(add)
        else await add()
      }catch(e){
        const info=classifyTransferError(e)
        if(receipt?.previous?.phase==='preparing'&&receipt.previous.completed){
          toast((info.abort?'':info.message+' ')+L('进度已保留，重新选择相同的文件即可继续','Select the same files to resume'),null,null,6000)
        }else if(!info.abort)fail(Error(info.message))
      }finally{
        if(visible()){
          applying=false
          submit.disabled=false
          name.disabled=false
          submit.textContent=labelSave
        }
      }
    }
    const submit=btn(null,labelSave,save,'btn primary')
    const rows=[[L('Markdown 文件','Markdown files'),plan.notes],[L('数据库','Databases'),plan.tables],
      [L('记录','Records'),plan.rows],[L('引用的附件','Referenced files'),plan.media.length+' · '+sizeText(plan.mediaBytes)]]
    const dialog=modal([modalHead(resume?L('继续上次导入','Resume import'):L('导入为新页面','Import as new page')),div('modal-body stack',
      resume?note(L('上次已上传 '+resume.completed+' 个附件。将核对已上传的文件，继续剩余部分。',resume.completed+' files uploaded. We will check them before resuming.')):null,
      !receipt?note(L('当前浏览器无法保留导入进度。','Import progress is unavailable in this browser.')):
        !resume&&plan.media.length?note(L('如果上传中断，请在本浏览器重新选择同一批文件继续。','If interrupted, reselect the same files in this browser to resume.')):null,
      field(L('页面名称','Page title'),name),line(),
      rows.map(([key,n])=>div('row',span('',key),grow(),span('meta',n))),
      plan.sourcePaths&&plan.sourcePages?sourceList(plan.sourcePaths,plan.sourcePages.map(id=>plan.doc.pages[id]?.title||'')):null,
      plan.sourceFields?.length?h('details','import-sources import-archive-fields',
        h('summary','',L('原始字段与目标属性','Source and destination fields')+' · '+plan.fieldCount),
        plan.sourceFields.map(field=>div('import-source',
          span('',field.path+' · '+field.column+' · '+(field.source||L('空列名','Blank header'))),
          span('',field.name+' · '+typeName(field.type)))),
        (plan.fieldCount||0)>120?note(L('仅列出前 120 个字段。','Showing the first 120 fields.')):null):null,
      plan.sourceWarnings?.length?locations({issues:plan.sourceWarnings,count:plan.warningCount||plan.sourceWarnings.length}):null,
      plan.root.columnLayout?note(L('已读取分栏布局、页面图标和数据库视图。','Column layout, icons and database views loaded.')):
        plan.notes>1?note(L('按目录还原页面层级。普通 Markdown 导出不包含原始封面、分栏和视图设置。','Folders restore the page hierarchy. Plain Markdown omits cover, column and view settings.')):null,
      plan.unresolved?note(plan.unresolved+L(' 个本地链接找不到文件，将保留原文。',' unresolved local links will remain as text.')):null,
      plan.separateRecordNotes?note(plan.separateRecordNotes+L(' 份正文无法区分对应的同名记录，将保留为独立页面。',' record notes have ambiguous titles and will be kept as separate pages.')):null,
      ...warningNotes(warnings),
      line(),note(S.store?.private?L('点击「导入」后，页面和引用的文件会保存到私有服务器。','Import saves the pages and referenced files on your private server.'):
        L('页面和引用的文件会保存在当前浏览器中。','Pages and referenced files will be saved in this browser.'))),
      div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),submit)],{width:460,focus:name})
  }catch(e){reportTransferError(e)}
}
async function handleDroppedFiles(fileList: FileList|readonly File[]|null|undefined){
  if(!fileList||(typeof (fileList as {length?: unknown}).length!=='number'&&typeof (fileList as Iterable<File>)[Symbol.iterator]!=='function'))return
  const files=Array.from(fileList).filter((f): f is File=>isBlob(f)&&typeof (f as {name?: unknown}).name==='string')
  if(!files.length)return
  if(files.length===1&&/\.(html?|json)$/i.test(files[0].name)){openSourceImport(files[0]);return}
  if(files.length===1&&/\.ics$/i.test(files[0].name)){openCalendarImport(files[0]);return}
  const zip=files.find(f=>/\.zip$/i.test(f.name))
  if(zip){await importExported(false,[zip]);return}
  const ink=files.find(f=>/\.ink$/i.test(f.name))
  if(ink){closeModal();await importBackup(ink);return}
  const csv=files.find(f=>/\.(csv|tsv)$/i.test(f.name))
  if(csv){closeModal();const current=csvTarget();try{const maxBytes=Number(S.store?.config?.maxDocument)||DEFAULT_TEXT_MAX;await csvDialog(csv,await readUtf8Text(validateImportFile(csv,'csv',{maxBytes}),csv.name,maxBytes),null,current)}catch(e){reportTransferError(e)};return}
  const docs=files.filter(f=>/\.(md|markdown|txt)$/i.test(f.name))
  if(docs.length){closeModal();try{await filesToNotes(docs)}catch(e){reportTransferError(e)};return}
  toast(L('请拖入笔记、表格、单个 .ics 日历或备份文件。','Drop notes, a table, a single .ics calendar or a backup.'))
}
function importMenu(): void{
  const choose=async(type: string,many: boolean,fn: (files: File[])=>Promise<void>|void): Promise<void>=>{
    closeModal()
    try{const files=await pickFiles(type,many);if(files.length)await fn(files)}catch(e){fail(e)}
  }
  const dropzone=h('button',{
    type:'button',
    class:'import-dropzone',
    onclick:async()=>{try{const files=await pickFiles('.md,.markdown,.txt,.csv,.tsv,.zip,.ink,.html,.htm,.json,.ics',true);if(files.length)await handleDroppedFiles(files)}catch(e){fail(e)}},
    ondragenter:(e: DragEvent)=>{e.preventDefault();dropzone.classList.add('drag-over')},
    ondragover:(e: DragEvent)=>{e.preventDefault();dropzone.classList.add('drag-over')},
    ondragleave:(e: DragEvent)=>{if(e.target===dropzone)dropzone.classList.remove('drag-over')},
    ondrop:(e: DragEvent)=>{e.preventDefault();dropzone.classList.remove('drag-over');void handleDroppedFiles(e.dataTransfer?.files)},
  },
    div('import-dropzone-title',icon('upload',18),span('',L('拖拽文件到此处，或点击选择文件','Drop files here, or click to browse'))),
    div('meta',L('支持文章、表格、.ics 日历、Notion .zip 与 .ink 备份','Articles, tables, .ics calendars, Notion .zip and .ink backups')),
  ) as HTMLButtonElement
  modal([modalHead(L('导入','Import')),div('modal-body',
    dropzone,line(),
    item('book',L('网页剪藏与读书摘录','Web clips and highlights'),()=>openSourceImport()),
    note(L('粘贴正文或导入文章与书摘，保留来源和个人批注。','Paste an article or import highlights with sources and personal notes.')),line(),
    item('calendar',L('只读日历同步','Read-only calendar sync'),()=>openCalendarImport()),
    note(L('从 .ics 文件创建或更新独立的私有日历。','Create or update a private calendar from an .ics file.')),line(),
    item('archive',L('Notion 导出包 (.zip)','Notion export (.zip)'),()=>importExported()),
    item('upload',L('导入已解压的文件夹','Import an extracted folder'),()=>importExported(true)),
    note(L('请选择 Markdown & CSV 格式。会在新页面中还原层级、表格和引用的附件。导入前可查看数量。','Use Markdown & CSV. Preview the pages, tables and linked files before adding them under a new page.')),line(),
    item('page',L('Markdown 或纯文本','Markdown or plain text'),()=>choose('.md,.markdown,.txt',true,filesToNotes)),note(L('每个文件创建一个独立页面。','Each file becomes its own page.')),line(),
    item('table','CSV / TSV',()=>{closeModal();chooseCSV()}),note(L('导入为新的数据库。','Import as a new database.')),line(),
    item('archive',L('恢复 .ink 工作区备份','Restore .ink backup'),()=>choose('.ink',false,([file]: File[])=>importBackup(file))),
    note(S.team?'将备份导入为个人副本，确认后开始写入。':L('恢复备份会替换整个工作区，导入前会再次确认。','Restore replaces the workspace after confirmation.')))],{width:440})
}
async function importKind(kind: string): Promise<void>{
  const choose=async(type: string, many: boolean, fn: (files: File[])=>Promise<void>|void)=>{
    try{const files=await pickFiles(type,many);if(files.length)await fn(files)}catch(e){reportTransferError(e)}
  }
  if(kind==='source')return openSourceImport()
  if(kind==='calendar')return openCalendarImport()
  if(kind==='zip')return importExported(false)
  if(kind==='folder')return importExported(true)
  if(kind==='md')return choose('.md,.markdown,.txt',true,filesToNotes)
  if(kind==='csv')return chooseCSV()
  if(kind==='ink')return choose('.ink',false,([file]: File[])=>importBackup(file))
  if(kind==='any')return choose('.md,.markdown,.txt,.csv,.tsv,.zip,.ink,.html,.htm,.json,.ics',true,handleDroppedFiles)
}
export function setupTransfer(): void{
  Object.assign(S,{export:exportMenu,exportCSV,exportReadable,toHTML,importFiles:importMenu,importDrop:handleDroppedFiles,importKind,canMergeCSV,mergeCSV:chooseCSV,copyMarkdown:(p: TransferPage)=>copyText(toMarkdown(p)),aiTools})
}

function aiTools(p?: Page | null): void{
  const hasServer=Boolean(S.store?.private)
  const cli='python3 boundless.py'+(location.port&&location.port!=='18644'?' --port '+location.port:'')
  const example=(cmd: string,hint: string): HTMLElement=>div('tool-example',span('meta',hint),div('row',h('code','grow',cmd),ib('duplicate',L('复制','Copy'),()=>copyText(cmd),'tiny',16))) as HTMLElement
  const db=p?.db||p?.blocks.find(b=>b.type==='database')?.db
  modal([modalHead(L('AI 工具与 Markdown','AI tools & Markdown')),div('modal-body stack',
    p?[item('duplicate',L('复制本页为 Markdown','Copy page as Markdown'),()=>S.copyMarkdown?.(p)),
      !p.database&&!p.locked?item('plus',L('将 Markdown 追加到本页','Append Markdown to page'),()=>{
        const current=editablePageTarget(p)
        promptEdit(L('追加 Markdown','Append Markdown'),'',(v: string)=>{
          const live=current()
          if(!live){
            toast(L('页面或权限已变化，未追加。输入内容仍在此处。','The page or access changed. Your draft is still here.'))
            return false
          }
          const blocks=parseMarkdown(v) as Block[]
          if(!blocks.length)return false
          let applied=false
          change(title(live),()=>{
            const last=live.blocks.at(-1)
            if(last?.type==='text'&&!last.html&&!last.columns)live.blocks.pop()
            live.blocks.push(...blocks)
            applied=true
          },true,live)
          if(applied)afterPageSave(live.id,page=>page.blocks.some(b=>b.id===blocks[0].id),page=>S.jumpTo?.(page,blocks[0].id))
          return applied
        },L('粘贴 AI 整理好的 Markdown 内容','Paste Markdown here'),true)
      }):null]:null,
    item('upload',L('从文件导入笔记','Import notes from files'),importMenu),
    line(),label(L('连接外部 AI 助手','Connect an external AI assistant')),
    hasServer?[
      note(L('在源代码目录运行。AI 可通过 MCP 搜索、读取和编辑笔记。只读命令仅提供查询工具。','Run in the source directory. MCP provides note tools to AI clients. Read-only mode exposes queries only.')),
      example(cli+' --read-only mcp',L('只读 MCP','Read-only MCP')),
      example(cli+' mcp',L('可编辑 MCP','Read and write MCP')),
      p?example(cli+' get '+p.id,L('读取当前页面和块 ID','Read this page and its block IDs')):null,
      db?example(cli+' query '+db,L('读取数据库','Query database')):null,
      example(cli+' openapi',L('导出接口定义','Export API schema')),
      note(L('编辑已有内容时请传入最新版本号。删除的页面会进入回收站。','Use the current revision to edit existing content. Deleted pages go to Trash.'))
    ]:note(L('此入口的数据留在浏览器中。可复制 Markdown 给 AI，或导出完整备份并在私有入口导入后使用 MCP。','Notes stay in this browser. Copy Markdown into your AI client, or transfer a backup to the private server to use MCP.'))
  )],{width:560})
}
