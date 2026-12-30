import type {Block,NotebookDoc,Page} from './types.js'
import {S,change,flush,title,showHistory,undo} from './state.js'
import {h,div,span,btn,grow,icon,note,modal,modalHead,toast,copyText,confirmAction,fail,L} from './ui.js'
import {clone,block,normalizeColumnGroups,remapLanes} from './model.js'
import {inheritSlot} from './page-layout.js'
import {plain} from './rich.js'
import {animateUI,flashCopied} from './motion.js'

// Read-only text for the menu and history. Only flat, attribute-free
// pairs and canonical palette spans match the canonical editor parser.
const plainSpan=/<span(?: data-mark(?:="[a-z]*")? class="color-[a-z]+ (?:fg|bg)-mark"| class="color-[a-z]+ (?:fg|bg)-mark" data-mark(?:="[a-z]*")?)>([^<]*)<\/span>/g
const plainPair=/<(b|i|strong|em|u|mark|code|s|del|strike|kbd|sup|sub)>([^<]*)<\/\1>|<br[ \t\n\f]*\/?>/gi
export function displayPlain(html?:string|null):string{
  if(!html||html==='<br>')return ''
  if(typeof html==='string'&&!/[&\0\r]/.test(html)){
    if(!html.includes('<'))return html
    let text=html
    for(let pass=0;pass<4&&text.includes('<');pass++){
      const before=text
      if(text.includes('<span'))text=text.replace(plainSpan,'$1')
      text=text.replace(plainPair,(_,tag,body)=>tag?body:'\n')
      if(text===before)break
    }
    if(!text.includes('<')&&text!=='\n')return text
  }
  return plain(html)
}

export function historyPreview(){
  return div({class:'history-preview',tabindex:0,role:'region','aria-label':L('版本预览','Version preview')})
}

// Keep all selectable text and block boundaries in the document. The
// browser can skip layout of distant groups until scrolling or native find.
export function historyBody<T extends {type:string}>(blocks:readonly T[],textOf:(b:T)=>string,line:(b:T,text:string)=>unknown){
  const content=document.createDocumentFragment(),text:string[]=[]
  const size=32
  // Leave at least two groups at their natural height so End and thumb
  // dragging can reach the real last line, even with many wrapped lines.
  const boundary='contentVisibility' in document.documentElement.style
    ?Math.max(0,Math.floor(blocks.length/size)-2)*size:0
  let parent:HTMLElement|DocumentFragment=content
  for(const [i,b] of blocks.entries()){
    if(i===boundary)parent=content
    else if(i<boundary&&i%size===0){
      parent=div('version-group')
      parent.style.contentVisibility='auto'
      parent.style.containIntrinsicBlockSize='auto '+size*3.5+'em'
      content.append(parent)
    }
    const value=textOf(b)
    text.push(value)
    const row=div('version-block kind-'+b.type,line(b,value))
    if(boundary&&i<=boundary&&i%size===0)row.style.marginBlockStart='0'
    parent.append(row)
  }
  return {content,text}
}
function previewText(doc:NotebookDoc,b:Block):string{
  if(b.type==='database')return '▦ '+((b.db&&doc.dbs[b.db]?.title)||L('数据库','Database'))
  if(b.type==='page'||b.type==='link')return '↗ '+title(b.page?doc.pages[b.page]:undefined)
  if(b.type==='divider')return '────────'
  if(b.type==='table')return (b.cells??[]).map(r=>r.map(displayPlain).join('  │  ')).join('\n')
  if(b.media)return '⧉ '+(b.media.name||'')+(b.caption?' · '+b.caption:'')
  if(b.type==='bookmark')return b.url||''
  const prefix=b.type==='todo'?(b.checked?'✓ ':'□ '):b.type==='bullet'?'• ':b.type==='quote'?'▎':''
  return prefix+displayPlain(b.html)
}
function previewLine(b:Block,text:string){
  if(b.type==='divider')return h('hr')
  const name=b.type==='database'?'table':['page','link'].includes(b.type)?'arrowUpRight':
    b.media?'clip':b.type==='todo'?(b.checked?'checkSquare':'square'):
    b.type==='bullet'?'bullet':b.type==='quote'?'quote':null
  return name?[icon(name,16),' ',text.slice(b.type==='quote'?1:2)]:text
}
function restoreContent(p:Page,old:Page){
  const container=(b:Block)=>b.type==='database'||b.type==='page'
  const stillPresent=new Map(p.blocks.filter(container).map(b=>[b.id,b]))
  const next:Block[]=[]
  for(const b of old.blocks){
    if(container(b)){
      const match=stillPresent.get(b.id)
      if(match&&b.type===match.type&&b.db===match.db&&b.page===match.page){
        const copy=clone(match)
        inheritSlot(copy,b)
        copy.depth=b.depth||0
        next.push(copy)
        stillPresent.delete(b.id)
      }
    }else next.push(clone(b))
  }
  normalizeColumnGroups(next)
  // Newly added subpages and tables do not belong to historical folds or lanes.
  const extras=Array.from(stillPresent.values(),b=>clone(b))
  const used=new Set(next.map(b=>b.columns).filter(Boolean)),renamed=new Map()
  for(const b of extras){
    if(b.depth)b.depth=0
    if(b.columns&&used.has(b.columns))remapLanes(b,renamed)
  }
  normalizeColumnGroups(extras)
  next.push(...extras)
  if(!next.length)next.push(block())
  change(L('恢复页面 · ','Restored page · ')+title(old),()=>{
    function restoreKey<K extends keyof Page>(k:K){
      if(Object.hasOwn(old,k))p[k]=clone(old[k]);else delete p[k]
    }
    for(const k of ['title','icon','cover','coverMode','position','small','full','font'] as const)restoreKey(k)
    if(!p.database)p.blocks=next
    const dbId=p.database&&p.blocks[0]?.db
    const db=dbId&&S.doc?.dbs[dbId]
    if(db)db.title=p.title
  },true,p)
  toast(L('已恢复页面','Page restored'),L('撤销','Undo'),()=>undo())
}
export async function pageHistory(p:Page){
  try{
    await flush()
    if(!S.store)return
    const store=S.store
    const versions=await store.history()
    const list=div('history-index'),preview=historyPreview(),footer=div('modal-foot')
    if(!versions.length)return toast(L('尚无历史版本','No history yet'))
    let sequence=0
    async function pick(v:typeof versions[number],el:Element){
      const token=++sequence
      const switching=preview.childElementCount>0&&!preview.firstElementChild?.classList.contains('empty-note')
      for(const other of list.children)other.classList.toggle('selected',other===el)
      if(switching){
        preview.style.opacity='0.6'
        preview.setAttribute('aria-busy','true')
      }else{
        preview.replaceChildren(note(L('正在读取…','Loading…')))
        footer.replaceChildren()
      }
      const {doc}=await store.load(v.rev)
      if(token!==sequence)return
      preview.style.opacity=''
      preview.removeAttribute('aria-busy')
      const old:Page|undefined=doc?.pages[p.id]
      if(!doc||!old){
        preview.replaceChildren(note(L('此时还没有这个页面。','This page did not exist yet.')))
        footer.replaceChildren()
        return
      }
      const {content,text}=historyBody(old.blocks,b=>previewText(doc,b),previewLine)
      const time=new Date(v.edited).toLocaleString(L('zh-CN','en-US'))
      preview.replaceChildren(span('muted',time+' · v'+v.rev),h('h2','version-title',old.icon||'',title(old)),
        content)
      preview.scrollTop=0
      if(switching)animateUI(preview,[{opacity:0.55,translate:'0 4px'},{opacity:1,translate:'0 0'}],165)
      footer.replaceChildren()
      footer.append(btn('duplicate',L('复制纯文本','Copy text'),(_e:MouseEvent,t:HTMLButtonElement)=>{copyText([title(old),...text].join('\n'));flashCopied(t)},'btn subtle'),
        grow(),btn(null,L('工作区版本','Workspace history'),showHistory,'btn border'))
      if(!p.locked&&v.rev!==S.rev&&!p.database){
        footer.append(btn(null,L('恢复本页','Restore page'),()=>confirmAction(L('恢复这一页？','Restore this page?'),
          L('恢复标题、封面、正文和媒体。保留现有的子页面、数据库、属性值和评论。','Restore the title, cover, blocks and media. Existing subpages, databases, property values and comments are kept.'),
          ()=>restoreContent(p,old),L('恢复','Restore')),'btn primary'))
      }
    }
    for(const v of versions){
      const time=new Date(v.edited).toLocaleString(L('zh-CN','en-US'),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})
      const el:HTMLButtonElement=btn(null,[span('truncate',time),span('truncate meta','v'+v.rev+' · '+(v.label||''))],(_e:MouseEvent,b:HTMLButtonElement)=>{void pick(v,b).catch(fail)},'history-version')
      list.append(el)
    }
    modal([modalHead(L('页面历史','Page history')),div('history-browser',list,preview),footer],{width:850})
    const first=list.firstElementChild
    if(first)await pick(versions[0],first)
  }catch(err){fail(err)}
}
