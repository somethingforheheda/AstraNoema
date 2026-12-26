import {S,title,change,replaceWorkspace,exportAll,flush,pageURL} from './state.js'
import {workspaceName,clone,workspace,uid,col,createDB,block,newPage,row,types,readOnly,display,dayKey,visibleCols,delimited,setCell,query,trashed,safeURL,pages} from './model.js'
import {plain,cleanHTML,parseMarkdown} from './rich.js'
import {$,h,div,span,append,btn,ib,icon,item,field,label,line,note,input,select,toggle,modal,modalHead,closeModal,confirmAction,promptText,pickFiles,toast,L,download,fail,grow,copyText,sizeText,pref} from './ui.js'
import {uniqueName,typeName} from './properties.js'
import {readZip,writeZip,directoryFiles} from './archive.js'
import {prepareMigration,saveMigration,exportEntries,parseCSVTable,inferCSVColumnType,parseCSVCellValue,formatSafeCSV} from './migration.js'

export function safeFilename(name: any, fallback = 'Untitled'): string {
  const raw=String(name||'')
  const m=raw.match(/^(.*?)(\.[a-zA-Z0-9]{1,12})$/)
  const stem=m?m[1]:raw,ext=m?m[2]:''
  const clean=stem.replace(/[\u0000-\u001f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().replace(/^\.+|\.+$/g,'')
  return ((clean||fallback).slice(0,Math.max(1,120-ext.length)))+ext
}
export function parseImportedNote(text: any, filename = ''): { title: string; body: string } {
  const clean=String(text??'').replace(/^\uFEFF/,'')
  const head=clean.match(/^# ([^\r\n]+)(?:\r?\n|$)/)
  const title=head?.[1]?.trim()||filename.replace(/\.[^.]+$/,'')||'Untitled'
  const body=head?clean.slice(head[0].length).trimStart():clean
  return {title,body}
}
function saveText(name,text,type='text/plain'){download(new Blob([text],{type:type+';charset=utf-8'}),safeFilename(name))}
function md(html,options){
  const root=div('')
  root.innerHTML=cleanHTML(html)
  function render(el){
    if(el.nodeType===3)return el.data
    const content=Array.from(el.childNodes).map(render).join('')
    switch(el.nodeName){
      case 'B':case 'STRONG':return '**'+content+'**'
      case 'I':case 'EM':return '*'+content+'*'
      case 'S':case 'STRIKE':case 'DEL':return '~~'+content+'~~'
      case 'A':{
        if(el.dataset.ref&&options?.relativePage){
          const ref=options.doc.pages[el.dataset.ref]
          const path=ref&&options.relativePage(ref)
          return path?'['+content+']('+path+')':content
        }
        const href=el.getAttribute('href');return href?'['+content+']('+href+')':content
      }
      case 'SPAN':return el.dataset?.blEquation==='1'?'$'+content+'$':content
      case 'BR':return '\n'
      case 'CODE':return '`'+content+'`'
      default:return content
    }
  }
  return render(root)
}
function mdTable(rows){
  if(!rows.length)return ''
  const line=r=>'| '+r.map(v=>String(v||'').replace(/\|/g,'\\|').replaceAll('\n','<br>')).join(' | ')+' |'
  return [line(rows[0]),line(rows[0].map(()=>'---')),...rows.slice(1).map(line)].join('\n')
}
function exportCell(doc: any, p: any, c: any): string {
  if (c.type === 'check' && p.props[c.id] == null) return ''
  if (c?.type === 'relation') {
    const ids = p.props?.[c.id]
    return Array.isArray(ids)
      ? ids.map((id: string) => doc.pages[id]).filter((x: any) => x && !trashed(doc, x)).map((x: any) => x.title || '').join(', ')
      : ''
  }
  return display(doc, p, c)
}
function matrix(ctx){
  return [ctx.cols.map(c=>c.name),...ctx.rows.map(p=>ctx.cols.map(c=>exportCell(S.doc,p,c)))]
}
function liveContext(ctx){
  const db=S.doc?.dbs?.[ctx?.db?.id]||ctx?.db
  const p=ctx?.p?.id?S.doc?.pages?.[ctx.p.id]||ctx.p:ctx?.p
  const b=p?.blocks?.find((x: any)=>x.id===ctx?.b?.id)||ctx?.b
  const v=b?.views?.find((x: any)=>x.id===ctx?.v?.id)||ctx?.v||b?.views?.[0]
  if(!db||!v||S.doc?.dbs?.[db.id]!==db)return ctx
  return {...ctx,db,p,b,v,cols:visibleCols(db,v),rows:query(S.doc,db,v,ctx?.search||'')}
}
function contextFor(b){
  const db=S.doc.dbs[b.db],v=b.views[0]
  return {db,v,b,cols:visibleCols(db,v),rows:query(S.doc,db,v)}
}
export function toMarkdown(p,options: any = {}){
  const out=['# '+title(p)]
  if(!options.archive)out.push('')
  const doc=options.doc||S.doc
  if(p.db&&!options.relativePage)for(const c of doc.dbs[p.db]?.columns.slice(1)||[])out.push('- **'+c.name+'** '+display(doc,p,c))
  let n=0
  for(const b of p.blocks){
    const txt=md(b.html||'',options),pad='  '.repeat(b.depth||0)
    if(b.type!=='number')n=0
    let raw=txt
    switch(b.type){
      case 'h1':case 'h2':case 'h3':raw='#'.repeat(+b.type.slice(1))+' '+txt;break
      case 'todo':raw='- ['+(b.checked?'x':' ')+'] '+txt;break
      case 'bullet':raw='- '+txt;break
      case 'number':raw=(++n)+'. '+txt;break
      case 'quote':case 'callout':raw='> '+(b.emoji?b.emoji+' ':'')+txt;break
      case 'divider':raw='---';break
      case 'code':raw='```'+(b.language||'')+'\n'+plain(b.html)+'\n```';break
      case 'page':case 'link':{
        const dest=doc.pages[b.page]
        const href=dest&&!trashed(doc,dest)?(options.relativePage?options.relativePage(dest):pageURL(dest)):''
        raw=href?'['+title(dest)+']('+href+')':'';break
      }
      case 'bookmark':raw=b.url?'['+(b.name||b.url)+']('+b.url+')':(b.name||'');break
      case 'image':case 'video':case 'audio':case 'file':{
        const m=b.media
        if(m)raw=(b.type==='image'?'!':'')+'['+(b.caption||m.name)+']('+(options.media?options.media(m):m.url||(S.store.private?location.origin+(globalThis.boundlessPath||'')+'/api/assets/'+m.asset:'attachment:'+m.asset))+')'
        break
      }
      case 'database':{
        const db=doc.dbs[b.db]
        if(!db||db.trash||trashed(doc,doc.pages[db.page]))break
        if(options.database){const href=options.database(db);raw=href?'['+(db.title||'Database')+']('+href+')':''}
        else{const ctx=S.context(b.id)||contextFor(b);raw='## '+ctx.db.title+'\n\n'+mdTable(matrix(ctx))}
        break
      }
      case 'table':raw=mdTable(b.cells.map(r=>r.map(v=>md(v,options))));break
      case 'toggle':raw='- '+txt;break
    }
    if(options.archive&&b.type!=='code'&&b.type!=='table'){
      const prefix=b.type==='quote'||b.type==='callout'?'> ':''
      raw=raw.replaceAll('\n','\n'+pad+prefix)
    }
    out.push(pad+raw)
  }
  return out.join(options.archive?'\n\n':'\n')
}
function collectSubpages(root,seen=new Set()){
  const out=[]
  seen.add(root.id)
  const visit=parent=>{
    const direct=Object.values(S.doc.pages)
      .filter(x=>x&&!x.db&&!x.template&&!trashed(S.doc,x)&&x.parent===parent.id&&!seen.has(x.id))
    for(const child of direct){
      seen.add(child.id)
      out.push(child)
      visit(child)
    }
  }
  visit(root)
  return out
}
function escHTML(s){
  return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
function htmlTable(rows, rawHTML = false){
  if(!rows.length)return ''
  const fmt=v=>rawHTML?cleanHTML(v||''):escHTML(v)
  const head='<thead><tr>'+rows[0].map(v=>'<th>'+fmt(v)+'</th>').join('')+'</tr></thead>'
  const body='<tbody>'+rows.slice(1).map(r=>'<tr>'+r.map(v=>'<td>'+fmt(v)+'</td>').join('')+'</tr>').join('')+'</tbody>'
  return '<table>'+head+body+'</table>'
}
function mediaHref(m: any){
  if(!m)return ''
  if(m.url)return safeURL(m.url)||m.url
  if(m.asset&&S.store?.private)return location.origin+(globalThis.boundlessPath||'')+'/api/assets/'+m.asset
  return ''
}
function pageHTMLSection(p: any, headingTag = 'h1', subIds: Set<string> = new Set()){
  const parts=['<'+headingTag+'>'+(p.icon?escHTML(p.icon)+' ':'')+escHTML(title(p))+'</'+headingTag+'>']
  if(p.db&&S.doc.dbs[p.db]){
    const props=(S.doc.dbs[p.db].columns||[]).slice(1)
      .map(c=>'<li><strong>'+escHTML(c.name)+'</strong>: '+escHTML(display(S.doc,p,c))+'</li>').join('')
    if(props)parts.push('<ul class="props">'+props+'</ul>')
  }
  const renderBlocks=(blocks: any[])=>{
    const out: string[]=[]
    let numIdx=0
    for(const b of blocks){
      if(b.type!=='number')numIdx=0
      const html=cleanHTML(b.html||'')
      const indent=b.depth?' style="margin-left:'+(b.depth*20)+'px"':''
      switch(b.type){
        case 'h1':case 'h2':case 'h3':out.push('<'+b.type+indent+'>'+html+'</'+b.type+'>');break
        case 'todo':out.push('<div class="todo"'+indent+'><input type="checkbox" disabled'+(b.checked?' checked':'')+'> <span>'+html+'</span></div>');break
        case 'bullet':out.push('<div class="bullet"'+indent+'>• '+html+'</div>');break
        case 'number':out.push('<div class="bullet"'+indent+'>'+(++numIdx)+'. '+html+'</div>');break
        case 'toggle':out.push('<details open class="toggle"'+indent+'><summary>'+html+'</summary></details>');break
        case 'quote':out.push('<blockquote'+indent+'>'+html+'</blockquote>');break
        case 'callout':out.push('<div class="callout"'+indent+'>'+(b.emoji?'<span>'+escHTML(b.emoji)+'</span> ':'')+html+'</div>');break
        case 'divider':out.push('<hr>');break
        case 'code':out.push('<pre><code>'+escHTML(plain(b.html||''))+'</code></pre>');break
        case 'table':out.push(htmlTable(b.cells||[],true));break
        case 'page':case 'link':{
          const dest=S.doc.pages[b.page]
          if(dest&&!trashed(S.doc,dest)){
            const href=subIds.has(dest.id)?'#sub-'+dest.id:pageURL(dest)
            const label=(dest.icon?escHTML(dest.icon)+' ':'📄 ')+escHTML(title(dest))
            out.push('<p class="page-ref"'+indent+'><a href="'+escHTML(href)+'">'+label+'</a></p>')
          }
          break
        }
        case 'database':{
          const db=S.doc.dbs[b.db]
          if(!db||db.trash||trashed(S.doc,S.doc.pages[db.page]))break
          const ctx=S.context(b.id)||contextFor(b)
          out.push('<h3>'+escHTML(ctx.db.title||L('数据库','Database'))+'</h3>'+htmlTable(matrix(ctx)))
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
    }
    return out.join('\n')
  }
  const allBlocks=p.blocks||[]
  let run: any[]=[]
  const flushRun=()=>{
    if(!run.length)return
    const rendered=renderBlocks(run)
    if(rendered)parts.push(rendered)
    run=[]
  }
  for(let i=0;i<allBlocks.length;i++){
    const b=allBlocks[i]
    if(b.columns){
      flushRun()
      const groupId=b.columns,group=[b]
      while(allBlocks[i+1]?.columns===groupId)group.push(allBlocks[++i])
      const count=Math.max(2,Math.min(3,Math.max(...group.map((x: any)=>x.side||0))+1))
      const cols=Array.from({length:count},(_,side)=>'<div class="col">'+renderBlocks(group.filter((x: any)=>(x.side||0)===side))+'</div>').join('')
      parts.push('<div class="columns columns-'+count+'">'+cols+'</div>')
    }else run.push(b)
  }
  flushRun()
  return parts.join('\n')
}
export function toHTML(p: any, includeSubpages = false){
  const subs=includeSubpages?collectSubpages(p):[]
  const subIds=new Set<string>(subs.map((x: any)=>x.id))
  const sections=['<article>'+pageHTMLSection(p,'h1',subIds)+'</article>',
    ...subs.map((sub: any)=>'<section id="sub-'+escHTML(sub.id)+'" class="subpage">'+pageHTMLSection(sub,'h2',subIds)+'</section>')]
  const css=':root{color-scheme:light dark}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:820px;margin:40px auto;padding:0 24px;line-height:1.7;color:#1f2328;background:#fff}@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#191919}blockquote,.callout,pre{background:#242424}th,td{border-color:#333}}h1,h2,h3{line-height:1.3}blockquote{border-left:3px solid #888;margin:12px 0;padding:6px 14px;background:#f6f8fa}.callout{padding:12px 14px;border-radius:8px;background:#f6f8fa;margin:12px 0}pre{padding:12px 14px;border-radius:8px;overflow:auto;background:#f6f8fa}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #d0d7de;padding:7px 10px;text-align:left}img{max-width:100%;border-radius:8px}figcaption{font-size:13px;color:#666;margin-top:4px}.subpage{margin-top:40px;padding-top:24px;border-top:1px solid #d0d7de}.todo{display:flex;gap:8px;align-items:center;margin:4px 0}.toggle{margin:6px 0}.page-ref a,.attachment a{color:#2f81f7;text-decoration:none}.page-ref a:hover,.attachment a:hover{text-decoration:underline}.columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin:12px 0}.columns-3{grid-template-columns:repeat(3,minmax(0,1fr))}@media(max-width:680px){.columns,.columns-3{grid-template-columns:1fr}}span[data-bl-equation="1"]{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 5px;border-radius:4px;background:rgba(128,128,128,.12)}'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escHTML(title(p))+'</title><style>'+css+'</style></head><body>'+sections.join('\n')+'</body></html>'
}
function toMarkdownBundle(p,includeSubpages=false){
  if(!includeSubpages)return toMarkdown(p)
  const subs=collectSubpages(p)
  if(!subs.length)return toMarkdown(p)
  return [toMarkdown(p),...subs.map(sub=>'---\n\n'+toMarkdown(sub))].join('\n\n')
}
function exportCSV(ctx){
  const live=liveContext(ctx)
  saveText((live.db.title||'Database')+' - '+live.v.name+'.csv','\ufeff'+formatSafeCSV(matrix(live),','),'text/csv')
}
function exportMenu(p){
  const dbs=p.blocks.filter(b=>b.type==='database'&&S.doc.dbs[b.db])
  const subs=collectSubpages(p)
  let fmt='md'
  let includeSubs=false
  const options=[
    ['md',L('Markdown (.md)','Markdown (.md)'),{icon:'page'}],
    ['html',L('HTML 网页 (.html)','HTML (.html)'),{icon:'globe'}],
    ...dbs.map(b=>['csv:'+b.id,'CSV · '+(S.doc.dbs[b.db].title||title(p))+' (.csv)',{icon:'table'}]),
    ['zip',L('工作区 Markdown、CSV 和附件 (.zip)','Workspace Markdown, CSV & media (.zip)'),{icon:'archive'}],
    ['ink',L('完整工作区备份 (.ink)','Workspace backup (.ink)'),{icon:'download'}],
  ]
  const descEl=note('')
  const subWrap=div('export-opt-row')
  const refreshUI=()=>{
    const tips={
      md:L('包含页面正文、待办和内联表格，适合在其他 Markdown 工具或 AI 中打开。','Includes page text, to-dos and inline tables. Great for Markdown tools or AI.'),
      html:L('生成带排版的独立 HTML 网页文件，可在浏览器直接阅读或打印为 PDF。','Generates a styled standalone HTML page ready for viewing or printing to PDF.'),
      zip:L('导出整个工作区的页面、数据库和上传附件，不含回收站与历史记录。','Exports active workspace pages, databases and media without trash or history.'),
      ink:L('包含全部页面、数据源、视图配置和上传附件，可用于完整恢复工作区。','Full workspace archive including all pages, databases, views and attachments.'),
    }
    descEl.textContent=fmt.startsWith('csv:')
      ?L('按当前视图导出数据库表格为 UTF-8 CSV，可直接用 Excel 或 Numbers 打开。','Exports the database table as UTF-8 CSV for Excel or Numbers.')
      :tips[fmt]||''
    const supportsSubs=fmt==='md'||fmt==='html'
    subWrap.hidden=!supportsSubs
    if(supportsSubs){
      const subToggle=toggle(
        L('包含子页面','Include subpages')+(subs.length?L('（共 '+subs.length+' 页）',' ('+subs.length+')'):L('（当前无子页面）',' (none)')),
        subs.length?includeSubs:false,
        v=>{if(subs.length)includeSubs=v},
      )
      if(!subs.length){
        subToggle.disabled=true
        subToggle.classList.add('unavailable')
      }
      subWrap.replaceChildren(subToggle)
    }
  }
  const picker=select(options,fmt,v=>{fmt=v;refreshUI()},'input',{label:L('导出格式','Export format')})
  refreshUI()
  const runExport=()=>{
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
      if(b)exportCSV(S.context(b.id)||contextFor(b))
    }else if(fmt==='zip'){
      void exportReadable()
    }else if(fmt==='ink'){
      void exportAll().catch(fail)
    }
  }
  modal([
    modalHead(L('导出','Export')+' · '+title(p)),
    div('modal-body stack export-form',field(L('导出格式','Export format'),picker),subWrap,descEl),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),btn('download',L('导出','Export'),runExport,'btn primary')),
  ],{width:480})
}
async function importBackup(file){
  try{
    const store=S.store,team=S.team,actor=team?.info.user.id,workspaceId=team?.info.workspace?.id
    const changed=()=>Error(L('工作区或内容已更改，请重新选择备份。','The workspace or its contents changed. Select the backup again.'))
    const current=()=>{
      if(S.store!==store||S.team!==team||team?.ended||actor!==team?.info.user.id||workspaceId!==team?.info.workspace?.id)throw changed()
      if(team&&(team.public||!team.info.canCreate))throw Error('需要成员权限才能导入工作区')
    }
    current()
    await flush()
    current()
    const original=S.doc,rev=S.rev,serial=S.editSerial
    let hasFiles=false
    function check(transferring=false){
      current()
      if(hasFiles&&team&&!team.info.upload)throw Error('此页面未开放附件上传')
      if(!team&&(original!==S.doc||rev!==S.rev||serial!==S.editSerial))throw changed()
      if(S.status!=='saved'||S.disconnected||S.uploads>(transferring?1:0))
        throw Error(L('请等待当前修改和附件保存完毕。','Wait for pending changes and uploads to finish.'))
    }
    check()
    const plan=await store.prepareBackup(file)
    hasFiles=!!plan.files.length
    check()
    if($('#dialog .modal'))return
    const copy=team?.prepareImportCopy(plan.doc)
    if(copy)plan.doc=copy.doc
    const docs=Object.values<any>(plan.doc.pages)
    const records=docs.filter(p=>p.db).length,count=docs.length-records,tables=Object.keys(plan.doc.dbs).length
    const amount=sizeText(plan.mediaBytes)
    const summary=L(count+' 个页面、'+tables+' 个数据库、'+records+' 条记录、'+plan.files.length+' 个附件（'+amount+'）',
      count+' pages, '+tables+' databases, '+records+' records, '+plan.files.length+' attachments ('+amount+')')
    const heading=team?'将备份导入个人空间？':L('用备份替换此工作区？','Replace this workspace?')
    const restore=async()=>{
      check()
      const write=async(signal,update)=>{
        const guard=()=>check(true)
        guard()
        // A second tab can save while the preview or upload dialog is open.
        if(!team&&await store.revision(signal)!==rev)throw changed()
        const doc=await store.saveBackup(plan,update,signal,guard)
        if(!team&&plan.files.length&&await store.revision(signal)!==rev)throw changed()
        if(signal.aborted)throw new DOMException('已取消','AbortError')
        return doc
      }
      const doc=await transferTask(L('正在导入备份','Importing backup'),write)
      check()
      if(copy)return copy.save()
      replaceWorkspace(doc,L('导入备份','Imported backup'))
      const restored=S.doc
      await flush()
      if(S.store!==store||restored===original||S.doc!==restored||S.status!=='saved'||S.rev<=rev)
        throw Error(L('未确认备份已保存，请检查同步状态。','Could not confirm the restore. Check the save status.'))
      const target=restored.pages[doc.home]||pages(restored,false)[0]
      if(target)S.navigate(target)
    }
    const submit=btn(null,team?'导入副本':L('替换','Replace'),()=>{
      if($('#dialog .modal')!==dialog||submit.disabled)return
      submit.disabled=true
      closeModal()
      void restore().catch(fail)
    },team?'btn primary':'btn danger-fill')
    const dialog=modal([modalHead(heading),div('modal-body stack',div('',summary),
      note(team?'原有笔记保持不变。人员和共享权限需在导入后重新指定。':
        L('当前内容会保留在工作区历史版本中。也可以先下载一份备份。','The current workspace is kept in version history. You may also download it first.')),
      plan.files.length?note(L('确认后开始写入附件。中途取消会保留已写入的附件。','Files are written after confirmation. Cancelling keeps files already saved.')):null,
      !team?btn('download',L('下载当前备份','Download current backup'),()=>exportAll().catch(fail),'btn border'):null),
      div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),submit)],{width:430,title:heading,focus:false})
  }catch(e){fail(e)}
}
export function parseCSV(text,file){
  const parsed=parseCSVTable(text,file?.name||'',L('列 ','Column '),L('表格为空','Empty table'))
  return {top:parsed.top,rows:parsed.rows.filter(r=>r.some(v=>String(v||'').trim()))}
}
// Merging writes new records and the source DB's index. A linked host
// only provides the entry point; its own layout and timestamp stay untouched.
function canMergeCSV({p,b,db}){
  const {team,doc}=S,source=doc?.pages[db.page],host=doc?.pages[p.id]
  const block=host?.blocks.find(item=>item.id===b.id)
  if(!source||doc.dbs[db.id]!==db||db.trash||trashed(doc,source)||trashed(doc,host)||
    block?.type!=='database'||block.db!==db.id||!!block.linked!==!!b.linked||(!block.linked&&source!==host))return false
  if(!team)return !source.locked&&!db.locked
  if(team.ended||team.paused||team.public||team.role(host)<1)return false
  const role=team.info.dbRoles[db.id]??team.role(source)
  // Content-only members get a locked page projection, yet may add records.
  return (team.canEdit(source)||team.role(source)===3)&&role>=3&&(!db.locked||role===5)
}
function csvSchemaWritable(db){
  return !db||!S.team||!db.locked&&(S.team.info.dbRoles[db.id]??S.team.role(S.doc.pages[db.page]))>=4&&
    !S.team.info.schemaLocked[db.id]
}
function csvWritable(db,c){
  return !!c&&!readOnly.includes(c.type)&&!['relation','file'].includes(c.type)&&
    !S.team?.info.readOnly[db.id]?.includes(c.id)
}
function csvTarget(ctx?: any){
  const {team,store,pageId,peekId,doc}=S,user=team?.info.user.id,workspace=team?.info.workspace?.id
  const source=ctx&&doc.pages[ctx.db.page]
  return ()=>{
    if(S.team!==team||S.store!==store||S.doc!==doc||team?.ended||team?.paused||team?.public||
      team?.info.user.id!==user||team?.info.workspace?.id!==workspace)return false
    if(!ctx)return !team||team.info.canCreate
    return S.pageId===pageId&&S.peekId===peekId&&source===doc.pages[ctx.db.page]&&canMergeCSV(ctx)
  }
}
function csvDialog(file: any, text: any, ctx: any, current: ()=>boolean){
  const stale=()=>toast(L('工作区、目标数据库或权限已变化，请重新导入。','The workspace, database or permissions changed. Reopen the import.'))
  if(!current())return stale()
  const {top,rows}=parseCSV(text,file)
  const db=ctx?.db
  const people=S.team?.info?.people||[]
  const allowNew=csvSchemaWritable(db)
  const shapes=new Map(db?.columns.map(c=>[c.id,c.type])||[])
  const editableCols=db?db.columns.filter(c=>csvWritable(db,c)):[]
  const titleCol=editableCols.find(c=>c.type==='title')
  const hasExplicitTitleMatch=!!(titleCol&&top.some(name=>name===titleCol.name))
  const claimed=new Set<string>()
  const fields=top.map((name,i)=>{
    const known=editableCols.find(c=>c.name===name&&!claimed.has(c.id))
    let target=known?.id||''
    if(!target&&db?.columns.some(c=>c.name===name&&!csvWritable(db,c)))target='skip'
    if(!target&&!i&&db&&titleCol&&!hasExplicitTitleMatch&&!claimed.has(titleCol.id))target=titleCol.id
    if(!target&&!allowNew)target='skip'
    if(target&&target!=='skip')claimed.add(target)
    const targetCol=target?editableCols.find(c=>c.id===target):null
    const type=targetCol?.type||(!db&&!i?'title':inferCSVColumnType(S.doc,rows.map(a=>a[i]??'')))
    return {name,type,target}
  })
  const typesList=Object.keys(types).filter(t=>!readOnly.includes(t)&&!['relation','file','title',...(people.length?[]:['person'])].includes(t))
  const controls=div('csv-fields')
  function draw(){
    controls.replaceChildren(...fields.map((f,i)=>{
      const name=input(f.name,L('名称','Name'),v=>f.name=v)
      const kind=select((!db&&!i?['title']:typesList).map(k=>[k,typeName(k),{icon:types[k]?.[2]}]),f.type,next=>f.type=next,'input',{label:L('列类型','Column type')+' · '+f.name})
      const mapping=db?select([...(allowNew?[['',L('新建列','New property')]]:[]),['skip',L('跳过','Skip')],...editableCols.map(c=>[c.id,c.name,{icon:types[c.type]?.[2]}])],f.target,id=>{f.target=id;draw()},'input',{label:L('导入到','Import into')+' · '+f.name}):null
      return div('row',name,mapping,!f.target?kind:null)
    }))
  }
  function run(){
    if($('#dialog .modal')!==dialog)return
    if(!current())return stale()
    const add=allowNew&&csvSchemaWritable(db)
    if(db&&fields.some(f=>{
      if(!f.target)return !add
      if(f.target==='skip')return false
      const col=db.columns.find(c=>c.id===f.target)
      return !editableCols.includes(col)||!csvWritable(db,col)||shapes.get(f.target)!==col.type
    }))return stale()
    const mapped=fields.map(f=>f.target).filter(id=>id&&id!=='skip')
    if(new Set(mapped).size!==mapped.length)return toast(L('请将各列映射到不同的属性','Choose a different property for each column'))
    if(fields.every(f=>f.target==='skip'))return toast(L('请至少导入一列','Choose at least one column'))
    let target,applied=false
    change(L('导入 CSV','Import CSV'),()=>{
      let table=db
      if(!table){
        target=newPage(file.name.replace(/\.[^.]*$/,''),null,{database:true,full:true})
        S.doc.pages[target.id]=target
        const block=createDB(S.doc,target,target.title,[])
        target.blocks=[block];table=S.doc.dbs[block.db]
      }
      const mapping=fields.map((f,i)=>{
        if(f.target==='skip')return null
        if(f.target)return table.columns.find(c=>c.id===f.target)
        const newCol=col(!db&&!i?'title':f.type==='title'?'text':f.type,uniqueName(table,f.name||top[i]))
        table.columns.push(newCol);return newCol
      })
      const protectedIds=db&&S.team?S.team.info.readOnly[db.id]||[]:[]
      for(const cells of rows){
        const p=row(S.doc,table)
        for(const id of protectedIds)delete p.props[id]
        cells.forEach((v,i)=>{
          if(!mapping[i])return
          setCell(S.doc,p,mapping[i],parseCSVCellValue(S.doc,mapping[i],v,{people:S.team?.info.people||[],add}))
        })
      }
      applied=true
    },!!ctx,null)
    if(!applied)return
    closeModal()
    if(target)S.navigate(target)
    toast(L('导入了 ','Imported ')+rows.length+L(' 条记录',' pages'))
  }
  draw()
  const dialog=modal([modalHead((db?L('合并 CSV','Merge CSV'):L('导入数据库','Import database'))+' · '+rows.length+L(' 行',' rows')),
    div('modal-body stack',note(L('第一行用作列名。检查列类型后导入。','First row is used for headers. Check each type before importing.')),controls),
    div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),btn(null,L('导入','Import'),run,'btn primary'))],{width:540})
}
async function chooseCSV(ctx?: any){
  const current=csvTarget(ctx)
  if(!current())return toast(L('当前没有导入权限','Import is not available'))
  const [file]=await pickFiles('.csv,.tsv')
  if(!file)return
  try{csvDialog(file,await file.text(),ctx,current)}catch(e){fail(e)}
}
// File reads and native pickers can outlive the selected workspace.
function importTarget(){
  const team=S.team,store=S.store,actor=team?.info.user.id,workspace=team?.info.workspace?.id
  const check=()=>{
    if(store!==S.store||team!==S.team||team?.ended||team?.info.user.id!==actor||team?.info.workspace?.id!==workspace)
      throw new DOMException('已取消','AbortError')
    if(team?.public)throw Error(L('当前账号没有新建页面权限','You do not have permission to create pages'))
    if(S.team&&!S.team.canNew(null))throw new DOMException('已取消','AbortError')
  }
  check()
  return check
}
async function filesToNotes(files){
  const check=importTarget()
  const notes=await Promise.all(files.map(async file=>{
    const parsed=parseImportedNote(await file.text(),file.name)
    const p=newPage(parsed.title,null,{full:!!pref.defaultFull,small:!!pref.defaultSmall})
    p.blocks=parseMarkdown(parsed.body)
    if(!p.blocks.length)p.blocks=[block()]
    return p
  }))
  if(!notes.length)return
  check()
  change(L('导入笔记','Import notes'),()=>{
    for(const p of notes)S.doc.pages[p.id]=p
    if(!S.doc.home)S.doc.home=notes[0].id
  },false,null)
  S.navigate(notes[0])
  await flush()
}
async function transferTask(caption,run){
  const controller=new AbortController(),progress=h('progress',{class:'transfer-meter',max:1,value:0})
  const count=span('meta',''),current=span('truncate grow','')
  let active=true
  const abort=()=>{if(active)controller.abort()}
  const cancel=btn(null,L('取消','Cancel'),()=>{abort();cancel.disabled=true},'btn border')
  const dlg=modal([div('modal-head',h('h2','',caption)),div('modal-body stack',div('row',current,count),progress),
    div('modal-foot',cancel)],{width:440,title:caption,strict:true,cls:'strict',focus:false,close:abort})
  const update=(i,total,name,ratio=0)=>{
    progress.value=(i+ratio)/Math.max(total,1);count.textContent=(i+1)+' / '+total
    current.textContent=name
  }
  S.uploads=(S.uploads||0)+1
  window.addEventListener('bl:end',abort)
  try{
    const result=await run(controller.signal,update)
    if(controller.signal.aborted)throw new DOMException('已取消','AbortError')
    return result
  }
  finally{
    active=false
    window.removeEventListener('bl:end',abort)
    S.uploads--
    if($('#dialog .modal')===dlg)closeModal()
  }
}
async function exportReadable(){
  try{
    const doc=clone(S.doc)
    const entries=exportEntries(doc,pages(doc),toMarkdown,display,delimited,(id,signal)=>S.store.blob(id,signal))
    if(!entries.length)return toast(L('没有可导出的页面','No pages to export'))
    const zip=await transferTask(L('正在打包 Markdown 和附件','Exporting Markdown & attachments'),
      (signal,update)=>writeZip(entries,update,signal))
    download(zip,safeFilename(workspaceName(doc)+'-'+new Date().toISOString().slice(0,10)+'.zip','workspace.zip'))
    toast(L('已打包 ','Packed ')+entries.length+L(' 个文件',' files'))
  }catch(e){fail(e)}
}
async function importExported(folder: any = false, presetFiles: any = null){
  closeModal()
  try{
    const check=importTarget()
    const chosen=presetFiles||await pickFiles(folder?'':'.zip',folder,folder)
    if(!chosen.length)return
    check()
    const label=folder?(chosen[0] as any).webkitRelativePath.split('/')[0]:chosen[0].name.replace(/\.zip$/i,'')
    const plan=await transferTask(L('正在读取笔记和表格','Reading notes and tables'),async(signal,update)=>{
      const src=folder?directoryFiles(chosen):await readZip(chosen[0])
      return prepareMigration(src,label,parseMarkdown,signal,(i,total,name)=>update(i-1,total,name,1))
    })
    check()
    const name=input(plan.root.title,L('导入页面名称','Import page title'))
    const max=S.store.config.maxDocument
    if(max&&new Blob([JSON.stringify(S.doc),JSON.stringify(plan.doc)]).size>max-1024){
      throw Error(L('文字和表格超过当前工作区容量，请拆成几次导入或调整元数据上限。','The combined notes exceed the workspace metadata limit. Adjust the limit or reduce the selection.'))
    }
    const save=async()=>{
      if($('#dialog .modal')!==dialog)return
      closeModal()
      try{
        check()
        plan.root.title=name.value.trim()||plan.root.title
        if(plan.media.length)await transferTask(L('导入引用的附件','Importing referenced files'),
          (signal,update)=>saveMigration(plan,S.store,signal,update))
        check()
        if(S.status==='conflict')throw Error(L('请先处理保存冲突','Resolve save conflicts first'))
        change(L('导入工作区','Import pages'),()=>{
          Object.assign(S.doc.pages,plan.doc.pages);Object.assign(S.doc.dbs,plan.doc.dbs)
          if(!S.doc.home)S.doc.home=plan.root.id
        },false,null)
        S.navigate(plan.root);await flush()
        check()
        if(S.status!=='saved'||!S.base?.pages[plan.root.id])
          throw Error(L('尚未确认导入，请检查同步状态','Import not confirmed. Check your sync status.'))
        toast(L('已添加到新页面，可撤销本次导入','Added as a new page. You can undo this import.'))
      }catch(e){fail(e)}
    }
    const rows=[[L('Markdown 文件','Markdown files'),plan.notes],[L('数据库','Databases'),plan.tables],
      [L('记录','Records'),plan.rows],[L('引用的附件','Referenced files'),plan.media.length+' · '+sizeText(plan.mediaBytes)]]
    const dialog=modal([modalHead(L('导入为新页面','Import as new page')),div('modal-body stack',
      field(L('页面名称','Page title'),name),line(),
      rows.map(([key,n])=>div('row',span('',key),grow(),span('meta',n))),
      plan.root.columnLayout?note(L('已读取分栏布局、页面图标和数据库视图。','Column layout, icons and database views loaded.')):
        plan.notes>1?note(L('按目录还原页面层级。普通 Markdown 导出不包含原始封面、分栏和视图设置。','Folders restore the page hierarchy. Plain Markdown omits cover, column and view settings.')):null,
      plan.unresolved?note(plan.unresolved+L(' 个本地链接找不到文件，将保留原文。',' unresolved local links will remain as text.')):null,
      line(),note(S.store.private?L('点击「导入」后，页面和引用的文件会保存到私有服务器。','Import saves the pages and referenced files on your private server.'):
        L('页面和引用的文件会保存在当前浏览器中。','Pages and referenced files will be saved in this browser.'))),
      div('modal-foot',btn(null,L('取消','Cancel'),closeModal,'btn border'),btn(null,L('导入','Import'),save,'btn primary'))],{width:460,focus:name})
  }catch(e){fail(e)}
}
async function handleDroppedFiles(fileList: any){
  const files: File[] = Array.from(fileList||[])
  if(!files.length)return
  const zip=files.find(f=>/\.zip$/i.test(f.name))
  if(zip){await importExported(false,[zip]);return}
  const ink=files.find(f=>/\.ink$/i.test(f.name))
  if(ink){closeModal();await importBackup(ink);return}
  const csv=files.find(f=>/\.(csv|tsv)$/i.test(f.name))
  if(csv){closeModal();const current=csvTarget();try{csvDialog(csv,await csv.text(),null,current)}catch(e){fail(e)};return}
  const docs=files.filter(f=>/\.(md|markdown|txt)$/i.test(f.name))
  if(docs.length){closeModal();try{await filesToNotes(docs)}catch(e){fail(e)};return}
  toast(L('暂不支持该文件格式，请拖入 .md、.csv、.zip 或 .ink 文件','Unsupported file type. Drop .md, .csv, .zip or .ink files.'))
}
function importMenu(){
  const choose=async(type,many,fn)=>{
    closeModal()
    try{const files=await pickFiles(type,many);if(files.length)await fn(files)}catch(e){fail(e)}
  }
  const dropzone=h('button',{
    type:'button',
    class:'import-dropzone',
    onclick:async()=>{try{const files=await pickFiles('.md,.markdown,.txt,.csv,.tsv,.zip,.ink',true);if(files.length)await handleDroppedFiles(files)}catch(e){fail(e)}},
    ondragenter:e=>{e.preventDefault();dropzone.classList.add('drag-over')},
    ondragover:e=>{e.preventDefault();dropzone.classList.add('drag-over')},
    ondragleave:e=>{if(e.target===dropzone)dropzone.classList.remove('drag-over')},
    ondrop:e=>{e.preventDefault();dropzone.classList.remove('drag-over');void handleDroppedFiles(e.dataTransfer?.files)},
  },
    div('import-dropzone-title',icon('upload',18),span('',L('拖拽文件到此处，或点击选择文件','Drop files here, or click to browse'))),
    div('meta',L('自动识别 .md / .txt、.csv / .tsv、Notion .zip 与 .ink 备份','Auto-detects .md/.txt, .csv/.tsv, Notion .zip & .ink backups')),
  )
  modal([modalHead(L('导入','Import')),div('modal-body',
    dropzone,line(),
    item('archive',L('Notion 导出包 (.zip)','Notion export (.zip)'),()=>importExported()),
    item('upload',L('导入已解压的文件夹','Import an extracted folder'),()=>importExported(true)),
    note(L('请选择 Markdown & CSV 格式。会在新页面中还原层级、表格和引用的附件。导入前可查看数量。','Use Markdown & CSV. Preview the pages, tables and linked files before adding them under a new page.')),line(),
    item('page',L('Markdown 或纯文本','Markdown or plain text'),()=>choose('.md,.markdown,.txt',true,filesToNotes)),note(L('每个文件创建一个独立页面。','Each file becomes its own page.')),line(),
    item('table','CSV / TSV',()=>{closeModal();chooseCSV()}),note(L('导入为新的数据库。','Import as a new database.')),line(),
    item('archive',L('恢复 .ink 工作区备份','Restore .ink backup'),()=>choose('.ink',false,([file])=>importBackup(file))),
    note(S.team?'将备份导入为个人副本，确认后开始写入。':L('恢复备份会替换整个工作区，导入前会再次确认。','Restore replaces the workspace after confirmation.')))],{width:440})
}
async function importKind(kind: string){
  const choose=async(type: string, many: boolean, fn: any)=>{
    try{const files=await pickFiles(type,many);if(files.length)await fn(files)}catch(e){fail(e)}
  }
  if(kind==='zip')return importExported(false)
  if(kind==='folder')return importExported(true)
  if(kind==='md')return choose('.md,.markdown,.txt',true,filesToNotes)
  if(kind==='csv')return chooseCSV()
  if(kind==='ink')return choose('.ink',false,([file]: File[])=>importBackup(file))
  if(kind==='any')return choose('.md,.markdown,.txt,.csv,.tsv,.zip,.ink',true,handleDroppedFiles)
}
export function setupTransfer(){
  Object.assign(S,{export:exportMenu,exportCSV,exportReadable,toHTML,importFiles:importMenu,importDrop:handleDroppedFiles,importKind,canMergeCSV,mergeCSV:chooseCSV,copyMarkdown:p=>copyText(toMarkdown(p)),aiTools})
}

function aiTools(p){
  const hasServer=S.store.private
  const cli='python3 boundless.py'+(location.port&&location.port!=='18644'?' --port '+location.port:'')
  const example=(cmd,hint)=>div('tool-example',span('meta',hint),div('row',h('code','grow',cmd),ib('duplicate',L('复制','Copy'),()=>copyText(cmd),'tiny',16)))
  const db=p?.db||p?.blocks.find(b=>b.type==='database')?.db
  modal([modalHead(L('AI 工具与 Markdown','AI tools & Markdown')),div('modal-body stack',
    p?[item('duplicate',L('复制本页为 Markdown','Copy page as Markdown'),()=>S.copyMarkdown(p)),
      !p.database&&!p.locked?item('plus',L('将 Markdown 追加到本页','Append Markdown to page'),()=>{
        promptText(L('追加 Markdown','Append Markdown'),'',v=>{
          if(!v.trim())return
          const blocks=parseMarkdown(v)
          change(title(p),()=>{
            const last=p.blocks.at(-1)
            if(last?.type==='text'&&!last.html&&!last.columns)p.blocks.pop()
            p.blocks.push(...blocks)
          },true,p)
          S.jumpTo(p,blocks[0].id)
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
