import type {Capture,Citation,Reading,Source,SourcePlan} from './source-reader.js'
import type {Page} from './types.js'
import {captureArticle,readHighlights,planSource,previousArticle,sourceByteLimit,sourceKey,sourceRole,sourceURL,sourceConflict} from './source-reader.js'
import {openReceipt} from './import-receipt.js'
import {readUtf8Text} from './transfer-checks.js'
import {S,change,flush,hasPageAccess,sessionOwner} from './state.js'
import {trashed} from './model.js'
import {btn,closeModal,div,field,grow,h,input,L,modal,modalHead,note,pickFiles,select,toast} from './ui.js'

type Preview={source:Source,key:string,before:string,plan:SourcePlan}
type Check=()=>void
const notReady=()=>Error(L('请先确认登录、联网和保存状态，再继续导入。','Check your session, connection and saved changes before continuing.'))
const stale=()=>new DOMException('Cancelled','AbortError')
const sourcePath=()=>JSON.stringify([location.origin,S.team?['team',S.team.info.workspace?.id||'',S.team.info.user.id]:
  [S.store?.private?'server':'browser',window.boundlessPath||'']])
function verifyPage(p:Page,key:string,pending=false){
  const {doc,team}=S
  if(!doc)throw notReady()
  if(trashed(doc,p)||!hasPageAccess(p)||team&&(!team.info.owners[p.id]||team.role(p)!==5||
      team.info.areas[p.id]!=='mine'||!pending&&team.bodyPending?.(p.id)))throw sourceConflict()
  // Imported quotations and notes must never silently reach a reader
  // who was granted access after the user first captured this source.
  if(team&&sourceRole(p.id,key)==='notes'){
    const published=team.info.published as Record<string,number>|undefined
    const outgoing=team.info.outgoing as Record<string,boolean>|undefined
    if(!team.canEdit(p)||outgoing?.[p.id]||(published?.[p.id]||0)>Date.now())
      throw Error(L('批注页已共享或不可编辑。请先核对权限，已保存的批注保持不变。','The notes page is shared or not editable. Check permissions first. Your notes are unchanged.'))
  }
}
function sourcePages(key:string){
  if(!S.doc)throw notReady()
  const pages=Object.values(S.doc.pages).filter(p=>sourceRole(p.id,key))
  for(const p of pages)verifyPage(p,key)
  return pages.sort((a,b)=>a.id.localeCompare(b.id))
}
async function completePages(check:Check,ids?:readonly string[]){
  const ready=S.team?.waitForPages?.(ids)
  if(ready&&!await ready)throw notReady()
  check()
}
// Group only the requested source families. Plan and revalidate each
// document separately after the shared, clock-checked read.
async function readSources(keys:string[],check:Check){
  check()
  if(!S.team?.bodyPending)return
  const wanted=new Map(keys.map(key=>[key.slice(0,32),key]))
  const pending:string[]=[]
  for(const p of Object.values(S.doc!.pages)){
    if(!p.id.startsWith('sv1')&&!p.id.startsWith('sn1'))continue
    const key=wanted.get(p.id.slice(3,35))
    if(!key)continue
    verifyPage(p,key,true)
    if(S.team.bodyPending(p.id))pending.push(p.id)
  }
  for(let i=0;i<pending.length;i+=128)await completePages(check,pending.slice(i,i+128))
}
async function previewSource(source:Source,key:string,check:Check,citation?:Citation):Promise<Preview>{
  check()
  const pages=sourcePages(key),before=JSON.stringify(pages)
  const plan=await planSource(source,key,pages,citation)
  check()
  if(JSON.stringify(sourcePages(key))!==before)throw sourceConflict()
  return {source,key,before,plan}
}

async function commitSource(preview:Preview,check:Check){
  const {key,before,plan:{notebook,snapshot,citations,insertAt}}=preview
  const assertCurrent=()=>{
    check()
    if(S.status!=='saved'||S.disconnected)throw notReady()
    const pages=sourcePages(key)
    if(JSON.stringify(pages)!==before)throw sourceConflict()
    if(snapshot&&Object.hasOwn(S.doc!.pages,snapshot.id))throw sourceConflict()
    return pages
  }
  const store=S.store,team=S.team
  const scope=team?await team.importScope?.():store?.local?{
    db:store.local,store:'workspace',scope:sourcePath(),active:()=>store===S.store&&!S.team,
  }:undefined
  assertCurrent()
  // Keep the small checkpoint collection independent from ZIP receipts. The
  // notebook and snapshot IDs remain the durable mapping after cache eviction.
  const receipt=await openReceipt(scope&&{...scope,scope:scope.scope+'\0source-v1'},key)
  const apply=async()=>{
    const prior=receipt?.previous
    if(prior&&prior.phase!=='preparing'){
      const ids=await receipt!.targets()
      const pages=assertCurrent()
      if(prior.root!==notebook.id||!ids.length||ids.some(id=>!pages.some(p=>p.id===id)))throw sourceConflict()
    }
    const pages=assertCurrent()
    if(!citations&&!snapshot){
      if(prior?.phase==='submitted')await receipt?.committed()
      return
    }
    const existing=pages.find(p=>p.id===notebook.id)
    if(!existing&&Object.hasOwn(S.doc!.pages,notebook.id))throw sourceConflict()
    await receipt?.prepare(notebook.id)
    assertCurrent()
    const added=[...(existing?[]:[notebook.id]),...(snapshot?[snapshot.id]:[])]
    const scope=!S.doc!.home?'workspace':added.length?{create:added}:'page'
    let applied=false
    change(L('剪藏与批注','Capture source and notes'),()=>{
      const doc=S.doc!
      const live=doc.pages[notebook.id]
      if(live){
        // Only prepend new entries. Preserve title, layout, inline changes,
        // comments and the identity of every existing annotation block.
        const count=notebook.blocks.length-live.blocks.length
        live.blocks.splice(insertAt,0,...notebook.blocks.slice(insertAt,insertAt+count))
      }else doc.pages[notebook.id]=notebook
      if(snapshot)doc.pages[snapshot.id]=snapshot
      if(!doc.home)doc.home=notebook.id
      applied=true
    },false,existing||null,'',scope)
    if(!applied)throw notReady()
    const ids=[notebook.id,...pages.filter(p=>p.id!==notebook.id).map(p=>p.id),...(snapshot?[snapshot.id]:[])]
    try{await receipt?.submitted(ids)}finally{await flush()}
    check()
    const confirmed=S.base?.pages[notebook.id]
    const savedIds=new Set(confirmed?.blocks.map(b=>b.id))
    if(S.status!=='saved'||!confirmed||snapshot&&!S.base?.pages[snapshot.id]||
       notebook.blocks.some(b=>b.id.startsWith('sccite')&&!savedIds.has(b.id)))throw notReady()
    await receipt?.committed()
  }
  if(receipt)await receipt.exclusive(apply)
  else await apply()
}

function summary(p:Preview){
  const {snapshot,citations,corrections,additions,seen}=p.plan
  if(!snapshot&&!citations)return L('已保存，无需重复导入','Already saved')
  if(!snapshot)return L('复用原文，新增 '+citations+' 条引用','Reuse source and add '+citations+' citations')
  if(p.source.kind==='article')return L('保存 '+p.source.parts.length+' 段原文','Save '+p.source.parts.length+' source paragraphs')
  return L('新增 '+additions+' 条，订正 '+corrections+' 条，已有 '+seen+' 条',additions+' new, '+corrections+' corrected, '+seen+' existing')
}
function textarea(label:string,placeholder:string,rows:number){
  const control=document.createElement('textarea')
  control.setAttribute('aria-label',label)
  return Object.assign(control,{className:'input',placeholder,rows})
}
function openPage(id:string,block?:string){
  const doc=S.doc,live=doc?.pages[id]
  if(!doc||!live||trashed(doc,live)||!hasPageAccess(live))throw sourceConflict()
  S.navigate(live,{block})
}

// File reads, IDB receipts, body hydration and saves can all outlive the
// dialog. Every async completion is scoped to this view of this account.
export function openSourceImport(file?:File){
  const owns=sessionOwner(),access=S.team?.access
  if(S.team&&(S.team.public||!S.team.canNew(null)))return
  const caption=L('网页剪藏与读书摘录','Web clips and highlights')
  const body=div('modal-body source-import-body'),footer=div('modal-foot')
  const status=div({class:'source-import-status',role:'status','aria-live':'polite'})
  const url=input('','https://…',null,{type:'url',maxlength:4096,'aria-label':L('原始网址','Source URL')})
  const heading=input('',L('未填写时使用网站名称','Defaults to the site name'),null,{maxlength:512,'aria-label':L('标题','Title')})
  const content=textarea(L('正文','Article text'),L('粘贴网页正文或选中的文字','Paste an article or a selection'),5)
  const comment=textarea(L('个人批注','Personal note'),L('写下你的想法，可留空','Add an optional note'),2)
  const citation=input('1',L('段落编号','Paragraph'),null,{type:'number',min:1,step:1})
  const copy=h('input',{type:'checkbox'})
  const selected=div('source-import-passage')
  const example=div('source-import-selection',field(L('引用第几段','Cite paragraph'),citation),selected)
  const edit=div('source-import-form')
  let busy=false,cancelled=false,capture:Capture|undefined,previousId=''
  const dialog=modal([modalHead(caption),body,footer],{title:caption,cls:'source-import',width:552,focus:url,close:()=>{cancelled=true}})
  function check(){
    if(cancelled||!dialog.isConnected||!owns())throw stale()
    if(!S.doc||S.team&&(S.team.access!==access||S.team.paused||S.team.public||!S.team.info.canCreate))throw notReady()
  }
  function message(text:string,error=false){
    status.textContent=text
    status.classList.toggle('failure',error)
  }
  async function task(run:()=>Promise<void>){
    if(busy)return
    try{
      check()
      busy=true
      body.inert=true
      footer.querySelectorAll('button').forEach(b=>{b.disabled=true})
      message(L('正在核对来源…','Checking sources…'))
      await run()
      if(!cancelled)message('')
    }catch(e){
      if(cancelled||!dialog.isConnected||!owns())return
      message(e instanceof Error?e.message:L('请检查文件并重试。','Check the file and retry.'),true)
    }finally{
      busy=false
      body.inert=false
      footer.querySelectorAll('button').forEach(b=>{b.disabled=false})
    }
  }
  function refreshSelection(){
    const parts=capture?.source.parts
    const list=parts?parts.map(b=>b.text):content.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)
    example.hidden=!list.length
    citation.max=String(list.length)
    selected.textContent=list[Number(citation.value)-1]?.slice(0,500)||L('请检查段落编号','Check paragraph number')
  }
  function showCapture(result:Capture,fallback='',replace=false){
    if(!result.source.parts.length)throw invalidSource()
    previousId=''
    capture=result
    if(replace||!url.value)url.value=result.source.url
    if(replace||!heading.value)heading.value=result.source.title||fallback
    content.value=result.source.parts.map(p=>p.text).join('\n\n')
    citation.value=String(Math.max(0,result.source.parts.findIndex(p=>!/^h[1-3]$/.test(p.type)))+1)
    refreshSelection()
  }
  function invalidSource(){return Error(L('未识别到正文，请粘贴文字或选择完整的文章。','No article text found. Paste text or select a complete article.'))}
  content.oninput=()=>{capture=undefined;previousId='';refreshSelection()}
  url.oninput=()=>{previousId=''}
  function selectByCaret(){
    if(!content.value.trim())return
    const before=content.value.slice(0,content.selectionStart)
    if(capture){
      let pos=0
      for(const [i,p] of capture.source.parts.entries()){
        pos+=p.text.length
        if(before.length<=pos){citation.value=String(i+1);break}
        pos+=2
      }
    }else citation.value=String(content.value.slice(0,content.selectionStart+1).split(/\r?\n/).filter(v=>v.trim()).length||1)
    refreshSelection()
  }
  content.onclick=content.onselect=selectByCaret
  citation.oninput=refreshSelection
  content.onpaste=e=>{
    if(content.value&&!(content.selectionStart===0&&content.selectionEnd===content.value.length))return
    const markup=e.clipboardData?.getData('text/html')
    if(!markup)return
    try{
      const result=captureArticle(markup,'html')
      if(!result.source.parts.length)return
      e.preventDefault()
      showCapture(result)
    }catch(e){message(e instanceof Error?e.message:invalidSource().message,true)}
  }

  async function versions(){
    // A web version starts with a bookmark. A pending independent body at
    // this exact version cannot be a web clip. Unknown protocols hydrate
    // pending candidates before inspection, even if the user renamed them.
    const visible=(p:Page)=>/^sv1[a-f0-9]{32}/.test(p.id)&&p.locked&&!trashed(S.doc!,p)&&
      hasPageAccess(p)&&(!S.team||S.team.info.owners[p.id])
    const pending=Object.values(S.doc!.pages).filter(p=>visible(p)&&S.team?.bodyPending?.(p.id)&&
      !S.team.independentBodyPending?.(p.id)).map(p=>p.id)
    if(pending.length)await completePages(check,pending)
    const current=S.pageId||''
    const family=current.match(/^s[nv]1([a-f0-9]{32})/)?.[1]
    const related=(id:string)=>Number(!!family&&id.startsWith('sv1'+family))
    const list=Object.values(S.doc!.pages).filter(p=>visible(p)&&p.blocks[0]?.type==='bookmark'&&p.blocks[1]?.emoji==='🕓')
      .sort((a,b)=>related(b.id)-related(a.id)||b.created-a.created)
    if(!list.length)throw Error(L('还没有可引用的网页原文。','No web clips available yet.'))
    const excerpt=div('source-import-passage')
    const show=(id:string)=>{excerpt.textContent=list.find(p=>p.id===id)?.blocks[0]?.url||''}
    const initial=list.find(p=>p.id===current)?.id||list[0].id
    const picker=select(list.map(p=>[p.id,p.title]),initial,show)
    show(initial)
    body.replaceChildren(field(L('原文版本','Source version'),picker),excerpt,
      note(L('选好版本后，点击正文中的段落即可引用。','Choose a version, then click a passage to cite it.')))
    footer.replaceChildren(status,grow(),btn(null,L('返回','Back'),form,'btn border'),
      btn(null,L('选择版本','Use version'),()=>task(async()=>{
        const p=S.doc?.pages[picker.value]
        if(!p||!hasPageAccess(p))throw sourceConflict()
        const article=previousArticle(p)
        const key=await sourceKey(sourcePath(),article.source)
        await readSources([key],check)
        if(sourceRole(p.id,key)!=='version'||!sourcePages(key).includes(p))throw sourceConflict()
        showCapture(article,'',true)
        previousId=p.id
        form()
      }),'btn primary'))
  }
  function form(){
    const load=(accept:string)=>task(async()=>{
      const [file]=await pickFiles(accept)
      check()
      if(file)await readFile(file)
    })
    edit.replaceChildren(
      div('source-import-files',
        btn('upload',L('打开文章文件','Open article'),()=>load('.htm,.html,.md,.markdown,.txt'),'btn border'),
        btn('book',L('导入书摘','Import highlights'),()=>load('.json,.csv,.tsv'),'btn border'),
        Object.keys(S.doc?.pages||{}).some(id=>/^sv1[a-f0-9]{32}/.test(id))?
          btn('history',L('引用旧版','Cite a version'),()=>task(versions),'btn border'):null),
      note(L('文章支持 HTML、Markdown 和 TXT。书摘支持 Readwise JSON、CSV 和 TSV。','Open HTML, Markdown or TXT articles, or Readwise JSON, CSV and TSV highlights.')),
      field(L('原始网址','Source URL'),url),field(L('标题','Title'),heading),field(L('正文','Article text'),content),
      example,h('label','source-import-copy',copy,L('同时摘录这一段到批注页','Copy this paragraph to the notes page')),
      field(L('个人批注','Personal note'),comment))
    body.replaceChildren(edit)
    refreshSelection()
    footer.replaceChildren(status,grow(),btn(null,L('取消','Cancel'),closeModal,'btn border'),
      btn(null,L('预览剪藏','Preview clip'),()=>task(async()=>{
        const original=sourceURL(url.value)
        if(!content.value.trim())throw invalidSource()
        const doc=capture||captureArticle(content.value,'text')
        const source={...doc.source,url:original,title:heading.value.trim()||new URL(original).hostname}
        const index=Number(citation.value)-1
        if(!Number.isInteger(index)||!source.parts[index])throw Error(L('请检查段落编号。','Check the paragraph number.'))
        await preview({sources:[source],warnings:doc.warnings},{index,note:comment.value,copy:copy.checked})
      }),'btn primary'))
    body.scrollTop=0
  }
  async function readFile(input:File){
    check()
    const raw=await readUtf8Text(input,input.name,sourceByteLimit)
    check()
    const ext=input.name.split('.').pop()?.toLowerCase()
    if(ext==='json'||ext==='csv'||ext==='tsv')return preview(readHighlights(raw,ext))
    if(!ext||!['htm','html','md','markdown','txt'].includes(ext))throw invalidSource()
    const format=ext==='html'||ext==='htm'?'html':ext==='txt'?'text':'markdown'
    showCapture(captureArticle(raw,format),input.name.replace(/\.[^.]+$/,''),true)
  }
  async function preview(reading:Reading,reference?:Citation){
    const list:Preview[]=[]
    const path=sourcePath()
    const keys=await Promise.all(reading.sources.map(source=>sourceKey(path,source)))
    await readSources(keys,check)
    for(const [i,source] of reading.sources.entries())list.push(await previewSource(source,keys[i],check,reference))
    check()
    if(reference&&previousId&&list[0].plan.opening.page!==previousId)throw sourceConflict()
    const writes=list.filter(row=>row.plan.citations||row.plan.snapshot).length
    const items=list.map(row=>{
      const {source,plan}=row
      const card=div('source-import-card',h('strong','',plan.snapshot?.title||plan.notebook.title),
        div('source-import-summary',summary(row)),note([source.author,source.url||source.identifier].filter(Boolean).join(' · ')))
      const part=source.parts[reference?.index||0]
      card.append(div('source-import-passage',part.text.slice(0,750)))
      if(reference?.note||part.note)card.append(note(L('批注','Note')+' · '+(reference?.note||part.note||'').slice(0,500)))
      if(!plan.snapshot)card.append(btn('link',L('打开原文段落','Open cited paragraph'),()=>{
        try{check();openPage(plan.opening.page,plan.opening.block)}catch(e){message(sourceConflict().message,true)}
      },'btn subtle'))
      return card
    })
    body.replaceChildren(h('strong','',L('确认导入','Review import')),
      note(L('原文单独保存为锁定页面。更新会保留旧版和已有批注。','Sources are saved on separate locked pages. Updates keep earlier versions and notes.')),
      ...items,...reading.warnings.map(t=>note(t)),
      note(reference?reference.copy?L('批注页将包含所选段落的文字。','The notes page will include the selected text.'):
        L('批注页只保留段落链接与个人批注。','Your notes will include a passage link and personal annotation.'):
        L('每个来源单独保存，批注页将包含摘录文字。中断后选择同一文件可继续。','Each source is saved separately. Notes include highlight text. Reselect this file to resume.')))
    body.scrollTop=0
    footer.replaceChildren(status,grow(),btn(null,L('返回','Back'),()=>{message('');form()},'btn border'),
      btn(null,writes?L('确认导入','Import'):L('打开批注','Open notes'),()=>task(async()=>{
        // The first-ever note also initializes home. Other imports are
        // limited to verified pages from this particular source family.
        if(!S.doc?.home)await completePages(check)
        await flush()
        check()
        if(S.team&&!await S.team.connected())throw notReady()
        check()
        let done=0
        for(const row of list){
          message(L('正在保存 ','Saving ')+(done+1)+' / '+list.length)
          await commitSource(row,check)
          check()
          done++
          if(done<list.length)await new Promise<void>(resolve=>setTimeout(resolve,0))
        }
        check()
        openPage((list.find(row=>row.plan.citations)||list[0]).plan.notebook.id)
        if(writes)toast(L('已保存 '+writes+' 个来源','Saved '+writes+' sources'))
      }),'btn primary'))
  }
  form()
  if(file)void task(()=>readFile(file))
}
