import type {Block,MediaRef,Page,PageComment,PageCover} from './types.js'
import {S,activeWorkspaceName,change,changeSinglePage,typing,title,editing,locationFor,canEditStructure,canDescribeDatabase,hasPageAccess,viewOwner,sessionOwner,editablePageTarget} from './state.js'
import {windowTitle,block,canMergeBlocks,normalizeColumnGroups,shiftBlockSubtree,splicePastedBlocks,pages,trashed,blockSubtreeEnd,canIndentTrees,indentTrees,newView,createDB,col,uid,clamp,safeURL,same,parseDelimited,importedCaption} from './model.js'
import {$,$$,h,div,span,grow,append,btn,ib,icon,input,toggle,label,item,line,note,checkbox,pageIcon,pop,hasPop,dismiss,pos,modal,modalHead,closeModal,toast,tip,L,stop,dragResize,isComposingInput} from './ui.js'
import {cleanHTML,typedHTML,fillRich,plain,isBlankStarterPage,privateRefs,textHTML,saveRange,restoreRange,insertRich,wrapRange,toggleInlineCode,isFormatInput,dispatchFormatInput,splitAt,caret,editorText,offsetOf,pointOffset,textPoint,inlineMarkdown,parseMarkdown,linkPrompt,setupRich,typingMarks,editorMark,type TypingMarks} from './rich.js'
import {simpleTable} from './simple.js'
import {pageWidget,widgetSettings} from './page-widgets.js'
import {pageFont} from './page-fonts.js'
import {setupSelection,removeBlocks,canEditBlockTree,canArrangeBlocks,canReorderBlocks,readBlockClipboard,copiedHTML,mountedBlocks,rowLookup,listNumber,paragraphNodes,LOCAL_PATCH_MAX} from './blocks.js'
import {blockColorClass,changeBlockAttributes,sameBlockAttributes,replayBlockAttributes,paintPageAppearance} from './blocks.js'
import {mediaBlock,editBlockLabel,mediaPicker,previewNode,lightbox,insertMedia,mediaKind,linkMedia,embedURL} from './media.js'
import {clearSlot,inheritSlot,slotOf,sameLane,partition,resizePair,tracks,setWeights} from './page-layout.js'
import type {LaneGroup} from './page-layout.js'
import type {DatabaseContext} from './database-types.js'
import {moving,animateUI,positions,reorder} from './motion.js'
import {codeBlock,indentCodeText} from './code-block.js'
import {templateGallery} from './templates.js'
import {bindCommandSearch,createEditorCommands} from './editor-commands.js'
import {chartTerms,chartTypeForQuery,columnPlacement,configureView,createEditorStructure,databaseCommand,placeBlocks,structureCommand} from './editor-structure.js'
import type {BlockTypeTuple,CaretTarget,EditorPage,PopTarget} from './editor-structure.js'

interface PageHeaderOptions{
  peek?:boolean
}

type StarterChoice=readonly [string,string,()=>void]

type BlockInputEvent=Event&{
  readonly isComposing?:boolean
  readonly inputType?:string
  readonly data?:string|null
}

const isStarterChoice=(v:unknown):v is StarterChoice=>Array.isArray(v)&&v.length>=3&&typeof v[0]==='string'&&typeof v[1]==='string'&&typeof v[2]==='function'
const isTableBlock=(b:Block):b is Block&{cells:string[][];widths:number[]}=>Array.isArray(b.cells)&&b.cells.length>0&&Array.isArray(b.widths)

const blockTypes:Readonly<Record<string,BlockTypeTuple>>={
  text:['paragraph','文本','Text','普通段落','plain paragraph'],
  h1:['h1','一级标题','Heading 1','大标题','h1 #'],
  h2:['h2','二级标题','Heading 2','中标题','h2 ##'],
  h3:['h3','三级标题','Heading 3','小标题','h3 ###'],
  page:['addPage','子页面','Page','创建一个嵌套页面','subpage'],
  todo:['checkSquare','待办列表','To-do list','记录并勾选任务','check checklist []'],
  bullet:['list','无序列表','Bulleted list','用圆点分隔条目','bullet -'],
  number:['number','有序列表','Numbered list','自动编号','number 1.'],
  toggle:['right','折叠列表','Toggle list','展开或收起子内容','toggle >'],
  quote:['quote','引用','Quote','突出一段话','quote'],
  callout:['bulb','标注','Callout','带图标的提示框','callout'],
  divider:['divider','分割线','Divider','分隔内容','line ---'],
  table:['table','简单表格','Simple table','自由编辑行和列','table 表格'],
  database:['table','表格视图 · 数据库','Table view · Database','用属性、视图和筛选管理记录','database table view inline 内嵌 表格'],
  board:['board','看板视图','Board view','按状态分组并拖动卡片','board kanban'],
  gallery:['gallery','画廊视图','Gallery view','展示图片与卡片','gallery'],
  list:['list','列表视图','List view','紧凑的数据库列表','list view'],
  calendar:['calendar','日历视图','Calendar view','按日期排列记录','calendar'],
  timeline:['timeline','时间线视图','Timeline view','展示跨天计划','timeline'],
  chart:['chart','图表视图','Chart view','柱状图、条形图、折线图或环形图','chart 图表 柱状图 条形图 折线图 环形图 饼图 bar column line donut pie'],
  form:['form','表单视图','Form view','通过表单录入数据库','form'],
  linked:['arrowUpRight','关联数据库视图','Linked view of database','在这里显示另一个数据库','linked database'],
  image:['image','图片','Image','上传或嵌入图片','photo image'],
  video:['video','视频','Video','上传或嵌入视频','movie mp4 video'],
  audio:['audio','音频','Audio','插入音频播放器','music mp3'],
  file:['clip','文件','File','上传一个附件','attachment file'],
  bookmark:['link','网页书签','Web bookmark','保存网页入口','url bookmark'],
  code:['code','代码','Code','插入等宽代码块','code'],
  link:['arrowUpRight','链接到页面','Link to page','引用工作区中的页面','link to page'],
  toc:['list','目录','Table of contents','自动收集当前页标题','toc'],
  columns:['panel','两栏','2 columns','并排排版','columns 2col 两栏 分栏'],
  columns3:['panel','三栏','3 columns','三列并排排版','columns3 3col 三栏 分栏'],
  columns4:['panel','四栏','4 columns','四列并排排版','columns4 4col 四栏 分栏'],
  columns5:['panel','五栏','5 columns','五列并排排版','columns5 5col 五栏 分栏'],
  columns6:['panel','六栏','6 columns','六列并排排版','columns6 6col 六栏 分栏'],
  clock:['clock','时钟','Clock','本地模拟时钟','时间 挂钟 clock widget'],
  month:['calendar','迷你月历','Mini calendar','小型月历与今日标记','日历 月份 month widget'],
  embed:['external','嵌入网页','Embed web page','点击加载外部网页小组件','网页 嵌入 embed widget'],
  date:['calendar','今天的日期','Today','插入今天的日期','today 今天'],
}
const richTypes:string[]=['text','h1','h2','h3','todo','bullet','number','toggle','quote','callout','code']
const lists:readonly string[]=['bullet','number','todo']
const mediaTypes:readonly string[]=['image','video','audio','file']
const placeholders:Readonly<Record<string,readonly [string,string]>>={h1:['一级标题','Heading 1'],h2:['二级标题','Heading 2'],h3:['三级标题','Heading 3'],todo:['待办','To-do'],bullet:['列表','List'],number:['列表','List'],toggle:['折叠列表','Toggle'],quote:['引用','Quote'],callout:['写点什么…','Callout'],code:['输入代码…','Type code…']}
const byId=(p:EditorPage,id:string|undefined):Block|undefined=>id?p.blocks.find(b=>b.id===id):undefined
const element=(p:EditorPage,b:Block|string|null|undefined):HTMLElement|null=>b?$('[data-doc="'+p.id+'"] .block[data-bid="'+(typeof b==='string'?b:b.id)+'"]'):null
function subtree(p:EditorPage,b:Block):Block[]{
  const i=p.blocks.indexOf(b)
  if(i<0)return []
  return p.blocks.slice(i,blockSubtreeEnd(p.blocks,i))
}
export function focusBlock(p:EditorPage,b:Block|string|null|undefined,at:CaretTarget='end'):void{
  queueMicrotask(()=>{
    const target=element(p,b)
    if(!target)return
    const field:HTMLElement|null=$('.rich,.simple-edit,.db-title',target)
    if(!field){
      const pending=$('.bl-db-loading',target)
      if(pending){pending.tabIndex=-1;pending.focus({preventScroll:true})}
      target.scrollIntoView({block:'nearest'})
      return
    }
    if(field.closest('.code-source[hidden]')){
      $('.code-views [aria-pressed="true"]',target)?.focus({preventScroll:true})
      target.scrollIntoView({block:'nearest'})
      return
    }
    caret(field,at)
    if(!field.textContent)field.scrollIntoView({block:'nearest'})
  })
}
function addText(p:EditorPage,idx:number,depth=0):void{
  const next:Block=block('text','',{depth})
  editParagraphs(p,idx,0,[next],()=>p.blocks.splice(idx,0,next))
  focusBlock(p,next)
}
function removeBlock(p:EditorPage,b:Block):void{
  removeBlocks(p,[b],true)
}
const blockEditable=(p:EditorPage,b:Block):boolean=>S.doc?.pages[p.id]===p&&p.blocks.includes(b)&&!p.locked&&!p.database&&(!S.team||S.team.canEdit(p))
const editorStructure=createEditorStructure({
  blockTypes,
  richTypes,
  mediaTypes,
  byId,
  element,
  subtree,
  blockEditable,
  focusBlock,
  removeBlock,
  duplicateLeaf:(p,b,copy)=>{
    const items=[b]
    editParagraphs(p,p.blocks.indexOf(b),1,items,()=>{
      const added=copy()
      if(added)items.push(added)
    },undefined,b.type==='page'||b.type==='database'?'workspace':'page')
  },
  openSlashMenu:(p,b,anchor)=>editorCommands.slashMenu(p,b,anchor),
  openComments:(p,b,quote)=>comments(p,b,quote),
})
const {duplicateBlock,moveBlocks,turnIntoPage,asType,turnBlocksType,convert,convertBlocks,blockMenu,putBlock,insertKind,dragBlock}=editorStructure
export function canInsertAt(p:EditorPage,b:Block,source?:{type:string;html?:string}):boolean{
  return editorStructure.canInsertAt(p,b,source)
}
const editorCommands=createEditorCommands<Block,EditorPage>({
  blockTypes,
  mediaTypes,
  extraPrefixes:{chart:Object.values(chartTerms).flat()},
  isDatabaseCommand:databaseCommand,
  isStructureCommand:structureCommand,
  canEditStructure,
  blockEditable,
  columnPlacement,
  resolveChartType:chartTypeForQuery,
  insertKind,
  getSlashExtras:(p,b,fromTyping)=>(S.team?.slash(p,b,fromTyping)??[]).filter(c=>c.id!=='equation'||richTypes.includes(b.type)&&b.type!=='code'),
  getMentionPages:(p,q)=>S.doc?pages(S.doc).filter(t=>t.id!==p.id&&title(t).toLowerCase().includes(q)):[],
  getMentionItems:(p,q,select)=>S.team?.mentionItems(p,q,select)||[],
  title,
  locationFor,
  pageIcon,
  plain,
  offsetOf,
  saveRange,
  restoreRange,
  wrapRange,
  isComposingInput:target=>isComposingInput(target??undefined),
  stop,
  L,
  h,
  div,
  span,
  grow,
  icon,
  input,
  label,
  btn,
  item,
  pop,
  hasPop,
  dismiss,
  pos,
  querySelector:(selector,root)=>$(selector,root),
  querySelectorAll:<T extends Element=HTMLElement>(selector:string,root:ParentNode=document):T[]=>Array.from(root.querySelectorAll<T>(selector)),
})
export const slashChoices=editorCommands.slashChoices
export {bindCommandSearch,chartTypeForQuery,columnPlacement,configureView,placeBlocks}
export interface BlockShortcut{
  type:string
  checked?:boolean
  emoji?:string
}
const textShortcuts:Readonly<Record<string,BlockShortcut>>={
  '#':{type:'h1'},'##':{type:'h2'},'###':{type:'h3'},
  '-':{type:'bullet'},'*':{type:'bullet'},'+':{type:'bullet'},
  '1.':{type:'number'},'1)':{type:'number'},
  '>':{type:'toggle'},'"':{type:'quote'},'|':{type:'quote'},
  '!':{type:'callout',emoji:'💡'},'！':{type:'callout',emoji:'💡'},
}
export function blockShortcutPrefix(blockType:string,prefix:unknown):BlockShortcut|null{
  if(typeof prefix!=='string'||!prefix||prefix.length>5||/[\r\n]/.test(prefix))return null
  const normalized=prefix.replaceAll('\u00a0',' ')
  if(blockType==='text'&&Object.hasOwn(textShortcuts,normalized))return textShortcuts[normalized]
  const task=/^([-*+] )?\[([ xX]?)\]$/.exec(normalized)
  if(!task||blockType!=='text'&&(blockType!=='bullet'||task[1]))return null
  return {type:'todo',checked:/[xX]/.test(task[2])}
}
export function singleLineShortcut(blockType:string,text:unknown):(BlockShortcut&{body:string})|null{
  if(typeof text!=='string'||!text||/[\r\n]/.test(text))return null
  const normalized=text.replaceAll('\u00a0',' ')
  const m=/^(#{1,3}|[-*+]\s+\[[ xX]?\]|\[[ xX]?\]|1[.)]|[-*+>"|!！])[ \t]+(\S.*)$/.exec(normalized)
  if(!m)return null
  const prefix=m[1].replace(/\s+/g,' ')
  const matched=blockShortcutPrefix(blockType,prefix)
  return matched?{...matched,body:text.slice(-m[2].length)}:null
}
// Some IMEs and accessibility tools commit an entire line as a single input.
export function singleHeading(text:unknown):{type:string;title:string}|null{
  const match=typeof text==='string'&&/^(#{1,3})[ \t]+(\S[^\n\r]*)$/.exec(text)
  return match?{type:'h'+match[1].length,title:match[2]}:null
}
function applyBlockShortcut(
  p:EditorPage,b:Block,el:HTMLElement,shortcut:BlockShortcut,nextHtml:string,
  caretAt:CaretTarget,beforeMark?:ReturnType<typeof editorMark>,
):boolean{
  if(p.locked||!blockEditable(p,b))return false
  if(privateRefs(b.html)!==privateRefs(nextHtml))return false
  const index=p.blocks.indexOf(b)
  if(index<0)return false
  const before=beforeMark??editorMark(el)
  const targetOffset=caretAt==='end'?plain(nextHtml).length:Number(caretAt)||0
  const marks:TypingMarks|undefined=before&&before.bid===b.id?{
    before,
    after:{...before,previous:undefined,next:undefined,anchor:targetOffset,focus:targetOffset,anchorRight:false,focusRight:false},
    session:0,
  }:undefined
  const mutate=()=>{
    b.type=shortcut.type
    b.html=nextHtml
    if(shortcut.type==='todo')b.checked=!!shortcut.checked
    else delete b.checked
    if(shortcut.type==='callout')b.emoji=b.emoji||shortcut.emoji||'💡'
  }
  if(shortcut.type==='toggle')change(title(p),mutate,true,p,'','page',marks)
  else editParagraphs(p,index,1,[b],mutate,marks,p.db||p.notionLayout?'workspace':'page')
  focusBlock(p,b,caretAt)
  return true
}
function warnReference(){
  toast(L('受保护的引用需要保留在原区块，请在引用前后编辑。','Keep protected references in the original block. Edit the text around them.'))
}
function editInput(e:BlockInputEvent,p:EditorPage,b:Block,el:HTMLElement):void{
  if(el.dataset.slashHint)delete el.dataset.slashHint
  // The browser owns marked text. Keep it out of history, local drafts and
  // remote writes until the composition has ended or an ordinary edit resumes.
  if(isComposingInput(el)&&(e.isComposing||/composition/i.test(e.inputType||'')))return
  const settled=e.type==='compositionend'||e.type==='ink:composition-recovered'
  const marks=typingMarks(el)
  const typed=settled||e.inputType==='insertText'||e.inputType==='deleteContentBackward'||e.inputType==='deleteContentForward'
  let html=typed?typedHTML(el):cleanHTML(el.innerHTML)
  const existing=privateRefs(b.html),incoming=privateRefs(html)
  if(!existing&&incoming){
    // A foreign slot has no backing reference on this block. Drop that
    // placeholder alone, retaining user input and ordinary local links.
    if(e.isComposing)return
    for(const foreign of el.querySelectorAll('span[data-bl-private]'))foreign.remove()
    html=cleanHTML(el.innerHTML)
    toast(L('已跳过其他区块的受保护引用','Skipped protected references from another block.'))
  }else if(existing!==incoming){
    if(e.isComposing)return
    const at=marks?.before.anchor??offsetOf(el)
    fillRich(el,b.html)
    if(document.activeElement===el)caret(el,at)
    warnReference()
    return
  }
  // Never replace the block during composition or on compositionend: a pointer
  // click confirms pending IME text before focus moves to the clicked target.
  // Ordinary keystrokes must not trigger a second scan of a long paragraph.
  if(!settled&&!e.isComposing&&e.inputType==='insertText'&&(b.type==='text'||b.type==='bullet')&&
     (e.data==null||/[ \u00a0]$/.test(e.data)||!b.html&&e.data.length>1)&&!isComposingInput(el)){
    const sel=getSelection()
    if(sel?.isCollapsed&&sel.anchorNode&&el.contains(sel.anchorNode)){
      const at=offsetOf(el)
      if(!b.html&&!el.children.length&&at===el.textContent?.length){
        const whole=singleLineShortcut(b.type,el.textContent)
        if(whole&&applyBlockShortcut(p,b,el,whole,inlineMarkdown(whole.body),'end',marks?.before))return
      }
      if(at>=2&&at<=6){
        const before=editorText(el).slice(0,at)
        const shortcut=/[ \u00a0]$/.test(before)&&blockShortcutPrefix(b.type,before.slice(0,-1))
        if(shortcut&&applyBlockShortcut(p,b,el,shortcut,splitAt(el)[1],0,marks?.before))return
      }
    }
  }
  if(settled&&html===(b.html||''))return
  const serial=S.editSerial
  // Explicit formatting commands are independent undo steps, including
  // consecutive indent / outdent operations with the same selection.
  const group=isFormatInput(e)?'':b.id
  const prior=p.notionLayout&&b.type==='text'&&!b.mediaCaption?p.blocks[p.blocks.indexOf(b)-1]:undefined
  if(prior&&importedCaption(prior,b)==='paragraph'){
    typing(p,group,()=>{prior.caption='';b.mediaCaption=true;b.html=html},'page',marks)
  }else typing(p,group,{block:b,html},'page',marks)
  if(p.db&&serial!==S.editSerial&&!e.isComposing)S.recordBodyChanged?.(p)
  if(!e.bubbles&&/^h[123]$/.test(b.type))el.dispatchEvent(new CustomEvent('ink:outline-sync',{bubbles:true}))
  // A late IME commit still updates its original block, never the new menu.
  if(e.isComposing||b.type==='code'||settled&&el!==document.activeElement)return
  if(S.team?.onText(p,b,el))return
  const text=editorText(el),at=offsetOf(el)
  if(!editorCommands.isLiteralSlash(e,p,b,text)&&at===text.length&&/^[/／][^/／\n]{0,25}$/.test(text)){
    editorCommands.slashMenu(p,b,el,text.slice(1),true)
    return
  }
  const match=text.slice(0,at).match(/[@＠]([^@＠\s]{0,36})$/)
  if(match){editorCommands.mention(p,b,el,match);return}
  editorCommands.dismissIfFor(el)
  // A pointer can confirm IME text before focus reaches the next block.
  // Replacing the current block during that click would remove its target.
  if(!settled&&at===text.length&&b.type==='text'&&['---','```'].includes(text)){
    e?.preventDefault?.()
    insertKind(p,b,text==='---'?'divider':'code',{replace:true})
    return
  }
  if(!settled&&e.inputType==='insertText'&&getSelection()?.isCollapsed&&getSelection()?.anchorNode?.nodeType===3){
    const head=text.slice(0,at)
    if(/[*~`]$/.test(head)){
      const token=head.match(/(\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|`([^`\n]+)`|(?<!\*)\*([^*\s](?:[^*\n]*[^*\s])?)\*)$/)
      if(token){
        const r=saveRange()
        if(r&&r.startOffset>=token[0].length){
          const tag=token[2]?'strong':token[3]?'s':token[4]?'code':'em'
          r.setStart(r.startContainer,r.startOffset-token[0].length)
          wrapRange(el,r,tag,{},token[2]||token[3]||token[4]||token[5]||'')
        }
      }
    }
  }
}
function indentCodeBlock(el: HTMLElement, text: string, outdent: boolean): void {
  const s=getSelection()
  if(!el.isConnected||!el.isContentEditable||isComposingInput(el)||
     !s?.anchorNode||!s.focusNode||!el.contains(s.anchorNode)||!el.contains(s.focusNode))return
  // A pasted reference must never be flattened into its displayed label.
  if(el.querySelector('a,[contenteditable="false"],[data-bl-private],[data-person],[data-bl-equation]')){
    warnReference()
    return
  }
  const anchor=pointOffset(el,s.anchorNode,s.anchorOffset)
  const focus=s.isCollapsed?anchor:pointOffset(el,s.focusNode,s.focusOffset)
  const res=indentCodeText(text,anchor,focus,outdent)
  if(!res)return
  const inputType=outdent?'formatOutdent':'formatIndent'
  if(!el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType}))||
     !el.isConnected||!el.isContentEditable)return
  el.innerHTML=textHTML(res.text)
  const [sn,sp]=textPoint(el,res.anchor,res.anchor>res.focus)
  const [en,ep]=textPoint(el,res.focus,res.focus>res.anchor)
  s.setBaseAndExtent(sn,sp,en,ep)
  dispatchFormatInput(el,inputType)
}
function indentBlocks(p:EditorPage,b:Block,direction:-1|1):void{
  if(!canEditBlockTree(p,[b]))return
  const run=subtree(p,b)
  if(!canIndentTrees(p.blocks,run,direction))return
  const apply=()=>indentTrees(p.blocks,run,direction)
  editParagraphs(p,p.blocks.indexOf(b),run.length,run,apply)
  focusBlock(p,b)
}
function neighbor(p:EditorPage,b:Block,direction:-1|1):Block|undefined{
  const lookup=rowLookup(p)
  let i=p.blocks.indexOf(b)+direction
  while(i>=0&&i<p.blocks.length){
    const next=p.blocks[i]
    if(richTypes.includes(next.type)&&lookup(next))return next
    i+=direction
  }
}
// Joining into the previous block normally removes the right block ID.
// A protected reference must stay in that ID. Only replace a plain,
// unannotated left paragraph when doing the join in reverse.
function joinProtected(p:EditorPage,left:Block,right:Block): boolean {
  if(!privateRefs(right.html))return false
  const index=p.blocks.indexOf(left)
  if(left.type!=='text'||right.type!=='text'||left.depth||right.depth||left.columns||right.columns||
    privateRefs(left.html)||p.comments?.some(comment=>comment.block===left.id)||
    Object.keys(left).some(key=>!['id','type','html','depth'].includes(key))||
    index<0||p.blocks[index+1]!==right){
    warnReference()
    return true
  }
  const at=plain(left.html).length
  change(title(p),()=>{
    right.html=(left.html||'')+(right.html||'')
    p.blocks.splice(index,1)
  },true,p,'','page')
  focusBlock(p,right,at)
  return true
}
// Keep unaffected editor nodes and closures alive through ordinary edits.
function editParagraphs(p:EditorPage,index:number,count:number,items:Block[],apply:()=>void,marks?:TypingMarks,fallback:'workspace'|'page'='page'){
  const paint=paragraphNodes(p,index,count,items)
  if(!paint)return change(title(p),apply,true,p,'',fallback,marks)
  let applied=false
  const update=()=>{apply();applied=true}
  if(p.db||p.notionLayout)changeSinglePage(p,update,marks)
  else change(title(p),update,false,p,'','page',marks)
  if(applied&&S.doc?.pages[p.id]===p){
    S.releaseBlocks?.()
    if(!paint())S.render()
  }
}
// The surrounding rows and page metadata have already been compared. Keep
// table handlers bound to the new block and media playback on the live node.
function repaintTableOrMedia(p:EditorPage,index:number,next:Block,base?:Page):boolean{
  if(p.database||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId)return false
  const scope=S.peekId?'#peek .peek-overlay:not(.leaving)':'#scroll'
  const body=$(scope+' [data-doc="'+CSS.escape(p.id)+'"] .blocks')
  const view=body&&mountedBlocks.get(body)
  if(!body||view?.page!==p)return false
  const prior=p.blocks[index]
  const row=body.querySelector<HTMLElement>('.block[data-bid="'+CSS.escape(prior.id)+'"]')
  if(!row)return false
  if(prior.type==='table'){
    const table=row.querySelector<HTMLElement>(':scope > .simple-table')
    if(!table||row.parentElement!==body||prior.columns||next.columns||!isTableBlock(next)||
       prior.depth!==next.depth||!sameBlockAttributes(prior,next))return false
    const left=table.scrollLeft
    p.blocks[index]=next
    const replacement=view.row(index)
    const fresh=replacement?.querySelector<HTMLElement>(':scope > .simple-table')
    if(!replacement||!fresh){p.blocks[index]=prior;return false}
    row.replaceWith(replacement)
    if(left)fresh.scrollLeft=left
    return true
  }
  if(base?.blocks.includes(prior)||!same({...prior,align:undefined,width:undefined},{...next,align:undefined,width:undefined}))return false
  const wrap=row.querySelector<HTMLElement>(':scope > .media-wrap')
  const fig=wrap?.querySelector<HTMLElement>(':scope > .media-figure')
  if(!wrap||!fig)return false
  for(const field of ['align','width'] as const){
    if(Object.hasOwn(next,field))Object.assign(prior,{[field]:next[field]})
    else delete prior[field]
  }
  wrap.className='media-wrap align-'+(prior.align||'center')
  fig.style.width=clamp(Number(prior.width)||100,12,100)+'%'
  return true
}
// Replay produces a detached page. Retain the mounted page only when all
// metadata and all blocks outside one small interval match it exactly.
export function repaintParagraphHistory(prior:EditorPage):boolean{
  const doc=S.doc,next=doc?.pages[prior.id],base=S.base?.pages[prior.id]
  if(!doc||!next||next===prior||base===prior||base?.blocks===prior.blocks||
     readingOnly(next)||next.trash)return false
  const withoutAppearance=(p:EditorPage)=>({...p,updated:0,blocks:[],small:undefined,full:undefined,font:undefined})
  if(!same(withoutAppearance(prior),withoutAppearance(next)))return false
  const styleChanged=prior.small!==next.small||prior.full!==next.full||prior.font!==next.font
  if(styleChanged){
    if(!same(prior.blocks,next.blocks)||!paintPageAppearance(next))return false
    for(const key of ['small','full','font'] as const){
      if(Object.hasOwn(next,key))Object.assign(prior,{[key]:next[key]})
      else delete prior[key]
    }
    prior.updated=next.updated
    doc.pages[prior.id]=prior
    if(prior.db)S.recordBodyChanged?.(prior,true)
    return true
  }
  const old=prior.blocks,fresh=next.blocks,limit=Math.min(old.length,fresh.length)
  let index=0,tail=0
  const matches=(a:Block,b:Block)=>a.id===b.id&&a.html===b.html&&a.type===b.type&&a.depth===b.depth&&a.emoji===b.emoji&&
    sameBlockAttributes(a,b)&&(a.type!=='table'||same(a,b))&&a.align===b.align&&a.width===b.width
  while(index<limit&&matches(old[index],fresh[index]))index++
  while(tail<limit-index&&matches(old[old.length-1-tail],fresh[fresh.length-1-tail]))tail++
  const remove=old.length-index-tail,add=fresh.length-index-tail
  if(!remove&&!add)return replayToggleHistory(prior,next,base)
  const attributes=remove===add&&old[index].id===fresh[index].id&&old[index].type===fresh[index].type&&
    old[index].html===fresh[index].html&&old[index].depth===fresh[index].depth&&old[index].emoji===fresh[index].emoji&&
    old[index].align===fresh[index].align&&old[index].width===fresh[index].width&&!sameBlockAttributes(old[index],fresh[index])
  if(!attributes&&Math.max(remove,add)>LOCAL_PATCH_MAX)return false
  const changed=fresh.slice(index,index+add)
  if(!same(old.slice(0,index),fresh.slice(0,index))||
     !same(old.slice(index+remove),fresh.slice(index+add)))return false
  if(remove===1&&add===1&&old[index].id===fresh[index].id&&old[index].type===fresh[index].type&&
     (old[index].type==='table'||mediaTypes.includes(old[index].type))&&
     repaintTableOrMedia(prior,index,fresh[index],base)){
    prior.updated=next.updated
    doc.pages[prior.id]=prior
    S.releaseBlocks?.()
    if(prior.db)S.recordBodyChanged?.(prior,true)
    return true
  }
  if(attributes){
    if(!replayBlockAttributes(prior,index,changed,base))return false
    prior.updated=next.updated
    doc.pages[prior.id]=prior
    S.releaseBlocks?.()
    if(prior.db)S.recordBodyChanged?.(prior,true)
    return true
  }
  const paint=paragraphNodes(prior,index,remove,changed)
  if(!paint)return false
  old.splice(index,remove,...changed)
  prior.updated=next.updated
  doc.pages[prior.id]=prior
  S.releaseBlocks?.()
  return paint()
}
// These local history marks never go over the wire. Enter and Backspace
// can transfer the caret to a different editing host.
function paragraphMarks(el:HTMLElement,source:Block,target:Block,offset:number):TypingMarks|undefined{
  const before=editorMark(el)
  if(!before||before.bid!==source.id)return
  return {
    before,
    after:{...before,bid:target.id,previous:undefined,next:undefined,
      anchor:offset,focus:offset,anchorRight:false,focusRight:false},
    session:0,
  }
}
function exitListOrQuote(p:EditorPage,b:Block,index:number,at:CaretTarget='end'){
  if(!['quote',...lists,'h1','h2','h3'].includes(b.type)||!blockEditable(p,b))return asType(p,b,'text')
  editParagraphs(p,index,1,[b],()=>{b.type='text';delete b.checked;delete b.closed})
  focusBlock(p,b,at)
}
// Empty editors have no native selection to signal the second Select All.
const emptySelection=new WeakSet<HTMLElement>()
function blockKey(e:KeyboardEvent,p:EditorPage,b:Block,el:HTMLElement):void{
  if(S.team?.onKey(e,p,b,el))return
  if(e.isComposing||e.keyCode===229||p.locked||editorCommands.commandKeys(e,el))return
  const key=e.key,mod=e.metaKey||e.ctrlKey,selection=getSelection()
  const index=p.blocks.indexOf(b),offset=offsetOf(el),text=editorText(el)
  const collapsed=Boolean(selection?.isCollapsed)
  if(mod&&!e.altKey&&key.toLowerCase()==='a'&&!text){
    stop(e)
    if(emptySelection.delete(el))S.selectBlocks?.(p,p.blocks[0],p.blocks.at(-1))
    else emptySelection.add(el)
    return
  }
  if(key!=='Control'&&key!=='Meta')emptySelection.delete(el)
  if(mod&&!e.altKey){
    const lower=key.toLowerCase()
    if(lower==='a'&&!collapsed&&selection?.rangeCount&&selection.getRangeAt(0).toString()===el.textContent&&el.textContent){
      stop(e);S.selectBlocks?.(p,p.blocks[0],p.blocks.at(-1));return
    }
    if(lower==='d'){stop(e);duplicateBlock(p,b);return}
    if(b.type==='code'){
      if(['b','i','u','e','k'].includes(lower)||(lower==='s'&&e.shiftKey)){stop(e);return}
    }else{
      if(lower==='k'&&!collapsed){stop(e);linkPrompt(el,saveRange());return}
      if(lower==='e'&&!collapsed){stop(e);toggleInlineCode(el,saveRange());return}
      if(lower==='s'&&e.shiftKey){stop(e);document.execCommand('strikeThrough');return}
    }
    if(key==='Enter'&&['todo','toggle'].includes(b.type)){
      if(!el.isConnected||isComposingInput(el))return
      stop(e)
      if(b.type==='todo'){
        changeBlockAttributes(p,[b],{checked:!b.checked})
        return
      }
      if(!markClosed(p,b))focusBlock(p,b,offset)
      return
    }
    if(e.shiftKey&&['ArrowUp','ArrowDown'].includes(key)){
      stop(e)
      const ordered=p.blocks.slice()
      if(!shiftBlockSubtree(ordered,index,key==='ArrowUp'?-1:1)||!canReorderBlocks(p,ordered))return
      let lo=0,hi=ordered.length
      while(lo<hi&&p.blocks[lo]===ordered[lo])lo++
      while(hi>lo&&p.blocks[hi-1]===ordered[hi-1])hi--
      if(lo<hi)editParagraphs(p,lo,hi-lo,ordered.slice(lo,hi),()=>{p.blocks=ordered},undefined,'page')
      focusBlock(p,b,offset)
      return
    }
  }
  if(mod&&e.altKey&&/^Digit[0-9]$/.test(e.code)){
    const type=['text','h1','h2','h3','todo','bullet','number','toggle','code','page'][Number(e.code.at(-1))]
    stop(e)
    if(type==='page')turnIntoPage(p,b)
    else asType(p,b,type)
    return
  }
  if(key===' '&&!mod&&!e.altKey&&collapsed&&offset>0&&offset<=5&&(b.type==='text'||b.type==='bullet')&&!isComposingInput(el)){
    const shortcut=blockShortcutPrefix(b.type,text.slice(0,offset))
    if(shortcut){
      const [,after]=splitAt(el)
      if(applyBlockShortcut(p,b,el,shortcut,after,0)){stop(e);return}
    }
  }
  if(key==='Tab'){
    stop(e)
    if(b.type==='code'){
      if(blockEditable(p,b))indentCodeBlock(el,text,e.shiftKey)
    }
    else indentBlocks(p,b,e.shiftKey?-1:1)
    return
  }
  if(key==='Enter'){
    stop(e)
    if(e.shiftKey||b.type==='code'&&!mod){document.execCommand('insertLineBreak');return}
    if(!text&&((b.depth||0)>0||[...lists,'quote','toggle','callout'].includes(b.type))){
      if(b.depth)indentBlocks(p,b,-1)
      else exitListOrQuote(p,b,index)
      return
    }
    const [before,after]=splitAt(el)
    const refs=privateRefs(b.html)
    if(refs&&refs!==privateRefs(before)){
      // Insert on the left instead of transferring the right-hand references
      // to a new block. Never divide or discard a protected group.
      if(b.type!=='text'||b.columns||privateRefs(before)||privateRefs(after)!==refs){warnReference();return}
      const left=block('text','',{html:before,depth:b.depth||0})
      change(title(p),()=>{b.html=after;p.blocks.splice(index,0,left)},true,p,'','page')
      focusBlock(p,b,0)
      return
    }
    const nested=b.type==='toggle'&&!b.closed&&(b.depth||0)<8
    const next:Block=block(lists.includes(b.type)?b.type:'text','',{html:after,depth:(b.depth||0)+Number(nested)})
    if(b.columns)inheritSlot(next,b)
    const at=b.type==='toggle'&&b.closed?index+subtree(p,b).length:index+1
    const marks=paragraphMarks(el,b,next,0)
    // A return after a closed toggle only inserts a sibling. Leave its
    // hidden descendants and the toggle's own DOM state untouched.
    if(b.type==='toggle'&&b.closed&&!after&&!refs&&before===b.html){
      editParagraphs(p,at,0,[next],()=>p.blocks.splice(at,0,next),marks)
      focusBlock(p,next,0)
      return
    }
    editParagraphs(p,index,1,[b,next],()=>{
      b.html=before
      if(!before&&after&&/^h[123]$/.test(b.type)){next.type=b.type;b.type='text'}
      p.blocks.splice(at,0,next)
    },marks)
    focusBlock(p,next,0);return
  }
  if(key==='Backspace'&&collapsed&&offset===0&&!mod&&!e.altKey){
    stop(e)
    if(b.type!=='text'){exitListOrQuote(p,b,index,0);return}
    if(b.depth){indentBlocks(p,b,-1);return}
    const prev=p.blocks[index-1]
    if(prev&&canMergeBlocks(prev,b,richTypes)&&element(p,prev)){
      if(joinProtected(p,prev,b))return
      const old=plain(prev.html).length
      editParagraphs(p,index-1,2,[prev],()=>{
        prev.html=(prev.html||'')+(b.html||'')
        p.blocks.splice(index,1)
        normalizeColumnGroups(p.blocks)
      },paragraphMarks(el,b,prev,old))
      focusBlock(p,prev,old)
    }else if(prev&&!text&&blockSubtreeEnd(p.blocks,index)===index+1&&(!b.columns||p.blocks.some(x=>x!==b&&sameLane(x,b)))){removeBlock(p,b)}
    else if(!prev)caret($('[data-doc="'+p.id+'"] .page-title'))
    return
  }
  if(key==='Delete'&&collapsed&&offset===text.length&&!mod){
    const next=p.blocks[index+1]
    if(next&&canMergeBlocks(b,next,richTypes)&&element(p,next)){
      stop(e)
      if(next.type==='toggle'&&next.closed&&!canEditBlockTree(p,[next])){
        toast(L('折叠内容包含受保护的区块，无法合并。','This toggle contains protected blocks and cannot be merged.'))
        return
      }
      if(joinProtected(p,b,next))return
      editParagraphs(p,index,2,[b],()=>{
        if(next.type==='toggle'&&next.closed){
          for(const child of subtree(p,next).slice(1))child.depth=Math.max(0,(child.depth||0)-1)
        }
        b.html=(b.html||'')+(next.html||'')
        p.blocks.splice(index+1,1)
        normalizeColumnGroups(p.blocks)
      })
      focusBlock(p,b,offset)
    }
    return
  }
  if(!mod&&!e.shiftKey&&!e.altKey&&collapsed&&['ArrowUp','ArrowDown','ArrowRight','ArrowLeft'].includes(key)){
    const down=key==='ArrowDown'||key==='ArrowRight',side=key==='ArrowLeft'||key==='ArrowRight'
    const range=saveRange(),rect=range&&pos(range),outer=pos(el)
    if(side&&(down?offset<text.length:offset>0))return
    if(!side&&rect?.height&&(down?outer.bottom-rect.bottom:rect.top-outer.top)>parseFloat(getComputedStyle(el).lineHeight)*.82)return
    const next=neighbor(p,b,down?1:-1)
    if(next){stop(e);focusBlock(p,next,side?(down?0:'end'):Math.min(offset,plain(next.html).length))}
    else if(!down&&!index){stop(e);caret($('[data-doc="'+p.id+'"] .page-title'),'end')}
    return
  }
  if(key==='Escape'){stop(e);S.selectBlocks?.(p,b)}
}
function pasteBlock(e:ClipboardEvent,p:EditorPage,b:Block,el:HTMLElement):void{
  if(p.locked)return
  stop(e)
  const clip=e.clipboardData
  if(!clip)return
  if(clip.files?.length){insertMedia(p,p.blocks.indexOf(b),[...clip.files]);return}
  const markdown=clip.getData('text/markdown')
  const text=clip.getData('text/plain')||markdown||'',pastedHTML=clip.getData('text/html')
  const html=/data-bl-private=/i.test(pastedHTML)?copiedHTML(pastedHTML,true):pastedHTML
  if(b.type==='code'){document.execCommand('insertText',false,text);return}
  const copied:Block[]|null=readBlockClipboard(clip,p)
  if(copied){
    const [before,after]=splitAt(el)
    const toggle=b.type==='toggle'
    const base=(b.depth||0)+Number(toggle&&!b.closed)
    // A protected reference must stay with its original block ID on save.
    const retained=!toggle&&!before&&after?after:before
    if(privateRefs(b.html)!==privateRefs(retained)){toast(L('请在受保护的引用后粘贴','Paste after the protected reference'));return}
    const leafEmpty=!toggle&&b.type==='text'&&!before&&!after&&subtree(p,b).length===1
    const keepGrid=leafEmpty&&!b.columns&&base===0
    for(const x of copied){
      if(!keepGrid){clearSlot(x)}
      x.depth=clamp(base+(x.depth||0),0,8)
      if(b.columns)inheritSlot(x,b)
    }
    const prepend=!toggle&&!before&&!!after
    const tail:Block|null=after&&!prepend?block('text','',{html:after,depth:base,...slotOf(b)}):null
    const startIdx=p.blocks.indexOf(b)
    const canLocal=!toggle&&startIdx>=0&&!b.columns&&!copied.some(x=>x.columns)&&subtree(p,b).length===1
    const nextItems=leafEmpty?copied:prepend?[...copied,b]:[b,...copied,...(tail?[tail]:[])]
    const applyCopied=()=>{
      const idx=p.blocks.indexOf(b)
      if(idx<0)return
      if(leafEmpty){
        p.blocks.splice(idx,1,...copied)
      }else if(toggle){
        b.html=before
        const at=b.closed?idx+subtree(p,b).length:idx+1
        p.blocks.splice(at,0,...copied,...(tail?[tail]:[]))
      }else if(prepend){
        b.html=after
        p.blocks.splice(idx,0,...copied)
      }else{
        b.html=before
        const at=idx+subtree(p,b).length
        p.blocks.splice(at,0,...copied,...(tail?[tail]:[]))
      }
      normalizeColumnGroups(p.blocks)
    }
    if(canLocal)editParagraphs(p,startIdx,1,nextItems,applyCopied,undefined,'page')
    else change(title(p),applyCopied,true,p,'','page')
    const last=prepend?b:tail||copied.at(-1)
    if(last)focusBlock(p,last,richTypes.includes(last.type)&&!tail&&!prepend?'end':0)
    return
  }
  let pastedTable:Block|undefined
  if(!el.textContent&&text.includes('\t')&&(text.includes('\n')||/<table[\s>]/i.test(html))){
    try{
      const cells:string[][]=parseDelimited(text,'\t').map((r:string[])=>r.map(textHTML))
      const n=cells.reduce((max,r)=>Math.max(max,r.length),0)
      if(n>1&&cells.length){
        for(const r of cells)while(r.length<n)r.push('')
        pastedTable=block('table','',{cells,widths:Array(n).fill(clamp(Math.floor(690/n),120,260)),header:true})
        if(b.type!=='toggle'&&pastedTable){
          putBlock(p,b,pastedTable,{replace:true})
          return
        }
      }
    }catch{}
  }
  const url=/^https?:\/\/[^\s]+$/i.test(text)&&safeURL(text)
  if(url){
    const sel=saveRange()
    if(!sel)return
    if(!sel.collapsed){wrapRange(el,sel,'a',{href:url,target:'_blank',rel:'noopener noreferrer'});return}
    const startEmpty=!el.textContent&&b.type!=='toggle'
    wrapRange(el,sel,'a',{href:url,target:'_blank',rel:'noopener noreferrer'},text)
    if(startEmpty){
      const kind=embedURL(url)?'video':mediaKind({url})
      pop(el,[label(L('粘贴为','Paste as')),item('link',L('网址','URL'),()=>{}),
        item('book',L('创建书签','Create bookmark'),()=>insertKind(p,b,'bookmark',{replace:true,url})),
        kind!=='file'&&url.startsWith('https:')?item(kind,L('嵌入媒体','Embed media'),()=>insertKind(p,b,kind,{replace:true,media:linkMedia(url,kind)})):null])
    }
    return
  }
  const toggleMarkdown=b.type==='toggle'&&!el.textContent&&/^(?:#{1,6}\s+|[-*+]\s+|>\s?|```|(?:-{3,}|\*{3,})$)/.test(text)
  if(!pastedTable&&!toggleMarkdown&&!text.includes('\n')&&!text.includes('\r')){
    // A plain heading copied from a web page often carries an HTML wrapper.
    // Keep explicit rich formatting, links and code intact.
    const heading=b.type==='text'&&!el.textContent&&singleHeading(text)
    if(heading&&(!html||cleanHTML(html)===textHTML(text))){
      editParagraphs(p,p.blocks.indexOf(b),1,[b],()=>{b.type=heading.type;b.html=inlineMarkdown(heading.title)})
      focusBlock(p,b)
    }else if(html){insertRich(html);if(S.team&&html.includes('data-bl-equation'))S.team.paintMath(el)}
    else if(!el.textContent&&/^(#{1,3} |[-*] |>\s|```|!\[[^\]]*\]\(https:\/\/)/.test(text)){
      const entries=parseMarkdown(text)
      if(entries[0])putBlock(p,b,entries[0],{replace:true})
    }else document.execCommand('insertText',false,text)
    return
  }
  const [before,after]=splitAt(el)
  const parsed:Block[]=pastedTable?[pastedTable]:parseMarkdown(markdown||text,markdown?'markdown':'paste')
  if(!parsed.length)return
  const blocks:Block[]=splicePastedBlocks(b,before,after,parsed,richTypes)
  if(privateRefs(b.html)!==privateRefs(blocks.find(x=>x.id===b.id)?.html)){warnReference();return}
  const startIdx=p.blocks.indexOf(b)
  const splitClosed=b.type==='toggle'&&b.closed&&blocks.length>1
  const applyPaste=()=>{
    const idx=p.blocks.indexOf(b)
    if(idx<0)return
    if(b.type==='toggle'&&b.closed&&blocks.length>1){
      const runLen=subtree(p,b).length
      p.blocks=p.blocks.slice(0,idx).concat(blocks[0],p.blocks.slice(idx+1,idx+runLen),blocks.slice(1),p.blocks.slice(idx+runLen))
    }else{
      p.blocks=p.blocks.slice(0,idx).concat(blocks,p.blocks.slice(idx+1))
    }
  }
  if(!splitClosed&&startIdx>=0)editParagraphs(p,startIdx,1,blocks,applyPaste,undefined,'page')
  else change(title(p),applyPaste,true,p,'','page')
  const last=blocks.at(-1)
  if(!last)return
  const at:CaretTarget=after?Math.max(0,plain(last.html).length-plain(after).length):'end'
  focusBlock(p,last,richTypes.includes(last.type)?at:0)
}
function editable(p:EditorPage,b:Block,first=false):HTMLElement{
  function settle(e:Event){
    el.removeEventListener('ink:composition-recovered',settle)
    if(el.isConnected&&S.doc?.pages[p.id]===p&&!p.locked)editInput(e,p,b,el)
  }
  const hint=placeholders[b.type]
  const placeholder=hint?L(hint[0],hint[1]):L('输入「/」使用命令','Type ‘/’ for commands')
  const el:HTMLElement=fillRich(h('div',{class:'rich'+(first?' first':'')+(b.checked&&b.type==='todo'?' done':''),
    contenteditable:!p.locked,role:'textbox','aria-readonly':p.locked?'true':null,'aria-multiline':'true','aria-label':placeholder,
    'data-placeholder':p.locked?'':placeholder,spellcheck:b.type!=='code',dir:'auto',
    oncompositionstart:()=>{
      delete el.dataset.slashHint
      el.addEventListener('ink:composition-recovered',settle,{once:true})
    },
    oninput:(e:BlockInputEvent)=>editInput(e,p,b,el),oncompositionend:settle,
    onpointerdown:()=>{emptySelection.delete(el)},
    onkeydown:(e:KeyboardEvent)=>blockKey(e,p,b,el),onpaste:(e:ClipboardEvent)=>pasteBlock(e,p,b,el),
    onblur:()=>{emptySelection.delete(el);if(!el.textContent&&el.innerHTML==='<br>')el.replaceChildren()}
  }),b.html)
  return el
}
// A reading override belongs to this block instance, outside snapshots, undo
// and saves. Different pages may legitimately contain the same block ID.
const readingToggles=new WeakMap<Block,boolean>()
const readingOnly=(p:EditorPage):boolean=>Boolean(p.locked||S.team&&!S.team.canEdit(p))
// Navigating to a collapsed heading must not change the saved document.
let jumpReveals=new WeakSet<Block>()
export function resetJumpReveals(){jumpReveals=new WeakSet<Block>()}
function toggleClosed(p:EditorPage,b:Block):boolean{
  if(jumpReveals.has(b))return false
  if(S.team?.commentReveals?.has(b))return false
  if(readingOnly(p))return readingToggles.get(b)??!!b.closed
  readingToggles.delete(b)
  return !!b.closed
}
// A toggle only owns the consecutive deeper rows in its own column. Its
// neighbors and all their mounted editors, views and grips stay in place.
function paintToggle(p:EditorPage,b:Block):boolean{
  if(S.doc?.pages[p.id]!==p||p.id!==(S.peekId||S.pageId)||S.expanded&&!S.peekId||
     S.team&&S.team.role(p)<1||p.database)return false
  const body=$<HTMLElement&{foldedBlocks?:Set<string>}>(
    (S.peekId?'#peek':'#scroll')+' [data-doc="'+CSS.escape(p.id)+'"] .blocks')
  if(!body?.foldedBlocks||mountedBlocks.get(body)?.page!==p)return false
  const row=$<HTMLElement>('.b-toggle[data-bid="'+CSS.escape(b.id)+'"]',body)
  const marker=row?.querySelector<HTMLButtonElement>(':scope > .rich-wrap > .toggle-marker')
  const index=p.blocks.indexOf(b)
  if(!row||!marker||row.closest('.blocks')!==body||index<0||
     row.parentElement!==body&&!row.parentElement?.classList.contains('column'))return false
  const closed=toggleClosed(p,b)
  if(marker.getAttribute('aria-expanded')===String(!closed))return true
  const children=p.blocks.slice(index+1,blockSubtreeEnd(p.blocks,index))
  const before=p.blocks.length<=650?positions(body,'.block[data-bid]','bid'):null
  const folded=body.foldedBlocks
  if(closed){
    let current:Element|null=row.nextElementSibling
    const visible:Element[]=[]
    const releases:Array<()=>boolean>=[]
    for(const child of children){
      if(folded.has(child.id))continue
      if(!current||current.getAttribute('data-bid')!==child.id)return false
      if(child.type==='database'){
        const ctx:DatabaseContext|undefined=S.context?.(child.id)
        if(!ctx?.releaseDetached||ctx.p!==p||ctx.b!==child||ctx.root.parentElement!==current||
           !child.db||S.doc.dbs[child.db]!==ctx.db||ctx.access!==S.team?.access||
           ctx.v.layout==='form'||ctx.root.contains(document.activeElement))return false
        releases.push(ctx.releaseDetached)
      }
      visible.push(current)
      current=current.nextElementSibling
    }
    const losingFocus=visible.some(el=>el.contains(document.activeElement))
    for(const el of visible)el.remove()
    for(const release of releases)if(!release())return false
    for(const child of children)folded.add(child.id)
    if(losingFocus)marker.focus({preventScroll:true})
  }else{
    if(!children.every(child=>folded.has(child.id)&&
        (child.type!=='database'||child.db&&S.doc?.dbs[child.db]&&!S.context?.(child.id))))return false
    const {elements,foldedBlocks}=visibleBlockRows(p,children,index+1)
    const fragment=document.createDocumentFragment()
    for(const el of elements.values())fragment.append(el)
    row.after(fragment)
    for(const child of children)if(!foldedBlocks.has(child.id))folded.delete(child.id)
  }
  marker.replaceChildren(icon(closed?'right':'down',15))
  marker.setAttribute('aria-expanded',String(!closed))
  S.releaseBlocks?.()
  body.dispatchEvent(new CustomEvent('ink:outline-sync',{bubbles:true}))
  if(before)reorder(before,body,'.block[data-bid]','bid',212)
  return true
}
// The normal paragraph comparison ignores closed. Reuse the existing
// objects only if toggling this single field explains the entire replay.
function replayToggleHistory(p:EditorPage,next:EditorPage,base?:Page):boolean{
  const index=p.blocks.findIndex((b,i)=>b.type==='toggle'&&b.closed!==next.blocks[i].closed)
  const b=p.blocks[index],doc=S.doc
  if(!b||!doc||base?.blocks.includes(b))return false
  const source=next.blocks[index]
  const update=(target:Block)=>{
    if(Object.hasOwn(source,'closed'))target.closed=source.closed
    else delete target.closed
  }
  const expected=p.blocks.slice()
  expected[index]={...b}
  update(expected[index])
  if(!same(expected,next.blocks))return false
  update(b)
  jumpReveals.delete(b)
  S.team?.commentReveals?.delete(b)
  p.updated=next.updated
  doc.pages[p.id]=p
  const local=paintToggle(p,b)
  if(local&&p.db)S.recordBodyChanged?.(p,true)
  return local
}
function markClosed(p:EditorPage,b:Block,trigger?:HTMLElement):boolean{
  if(trigger&&!trigger.isConnected||isComposingInput()||S.doc?.pages[p.id]!==p||p.id!==(S.peekId||S.pageId)||
     !p.blocks.includes(b)||S.team&&S.team.role(p)<1)return true
  const host=trigger?.closest('#peek,#scroll')||document
  const refocus=trigger===document.activeElement
  const opened=toggleClosed(p,b)
  if(!opened){
    const start=p.blocks.indexOf(b),end=blockSubtreeEnd(p.blocks,start)
    for(let i=start+1;i<end;i++)jumpReveals.delete(p.blocks[i])
  }
  if(jumpReveals.has(b)||S.team?.commentReveals?.has(b)){
    jumpReveals.delete(b)
    S.team?.commentReveals?.delete(b)
  }else if(readingOnly(p)){
    readingToggles.set(b,!opened)
  }else{
    let applied=false
    changeSinglePage(p,()=>{b.closed=!opened;applied=true})
    if(!applied||S.doc?.pages[p.id]!==p)return true
    if(p.db)S.recordBodyChanged?.(p,true)
  }
  const local=paintToggle(p,b)
  if(!local)S.render()
  S.team?.repaintQuotes?.()
  const marker=$('[data-doc="'+CSS.escape(p.id)+'"] .block[data-bid="'+CSS.escape(b.id)+'"] .toggle-marker',host)
  if(refocus&&document.activeElement===document.body&&S.doc?.pages[p.id]===p&&(!S.team||S.team.role(p)>=1))
    marker?.focus({preventScroll:true})
  const svg=marker?.querySelector('svg')
  if(svg)animateUI(svg,[{rotate:opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
  return local
}
function renderRich(p:EditorPage,b:Block,i:number,num:number):HTMLElement{
  const el=editable(p,b,!i&&p.blocks.length===1)
  if(b.type==='todo'){
    const box:HTMLInputElement=checkbox(b.checked,(checked:boolean)=>{
      if(!box.isConnected||!changeBlockAttributes(p,[b],{checked}))box.checked=!!b.checked
    },L('完成待办','Complete to-do'))
    box.onmousedown=e=>{
      if(e.button===0&&document.activeElement===el&&!isComposingInput(el))e.preventDefault()
    }
    box.disabled=!!p.locked
    return div('rich-wrap',span('marker',box),el)
  }
  if(b.type==='bullet')return div('rich-wrap',span('marker bullet-marker',icon(['bullet','bulletRing','bulletSquare'][(b.depth||0)%3],16)),el)
  if(b.type==='number')return div('rich-wrap',span('marker number-marker',num+'.'),el)
  if(b.type==='toggle'){
    const closed=toggleClosed(p,b)
    const marker:HTMLButtonElement=btn(closed?'right':'down',null,(_:MouseEvent,t:HTMLElement)=>markClosed(p,b,t),'marker toggle-marker',L('折叠或展开','Toggle'),15)
    marker.setAttribute('aria-expanded',String(!closed))
    return div('rich-wrap',marker,el)
  }
  if(b.type==='callout')return div('callout-wrap',btn(null,b.emoji==='✦'&&(b.aiSpec||b.agentId)?icon('sparkles',18):b.emoji||icon('bulb',18),(_e:MouseEvent,t:HTMLElement)=>{
    if(!blockEditable(p,b))return
    const ownsView=viewOwner(),before=b.emoji
    emojiPicker(t,(x:string)=>{
      const doc=S.doc,page=doc?.pages[p.id],target=page&&byId(page,b.id)
      if(!ownsView()||!doc||!page||!target||trashed(doc,page)||target.type!=='callout'||target.emoji!==before||
         !blockEditable(page,target)||!element(page,target))return toast(L('标注或权限已变化，请重新选择。','The callout or its permissions changed. Select it again.'))
      if(x===target.emoji)return
      editParagraphs(page,page.blocks.indexOf(target),1,[target],()=>{target.emoji=x})
    })
  },'callout-icon'),el)
  if(b.type==='code')return codeBlock(p,b,el)
  return el
}
function blockContents(p:EditorPage,b:Block,i:number,num:number):Node|null{
  if(richTypes.includes(b.type))return renderRich(p,b,i,num)
  if(b.type==='divider')return div('divider-block',h('hr'))
  if(b.type==='table')return isTableBlock(b)?simpleTable(p,b,!!readingOnly(p),editorCommands):null
  if(b.type==='database'){
    const node=S.database?.(p,b)
    return node instanceof Node?node:null
  }
  if(mediaTypes.includes(b.type))return mediaBlock(p,b,p.locked)
  if(['page','link'].includes(b.type)){
    const doc=S.doc
    const dest=doc&&b.page?doc.pages[b.page]:undefined
    if(!doc||!dest||trashed(doc,dest))return b.type==='page'?null:span('muted',L('页面已移除','Page removed'))
    const link:HTMLButtonElement=btn(pageIcon(dest,20),[span('page-link-name',title(dest)),b.type==='link'?icon('arrowUpRight',14):null],()=>S.navigate(dest),'page-link')
    link.oncontextmenu=(e:MouseEvent)=>{stop(e);S.pageMenu?.(dest,e,true)}
    return link
  }
  if(b.type==='widget')return pageWidget(p.id,b,p.locked?undefined:()=>{
    const current=editablePageTarget(p)
    const settings=(item:Partial<Block>)=>[item.kind,item.tone,item.url,item.caption,item.height]
    const original=settings(b)
    widgetSettings(b,next=>{
      const live=current(),target=live&&byId(live,b.id)
      if(!live||!target||target.type!=='widget'||!same(original,settings(target))){
        toast(L('小组件或权限已变化，未保存。输入内容仍在此处。','The widget or access changed. Your draft is still here.'))
        return false
      }
      if(same(original,settings(next)))return true
      let applied=false
      change(title(live),()=>{
        delete target.url;delete target.caption;delete target.height
        Object.assign(target,next)
        applied=true
      },true,live,'','page')
      return applied
    })
  })
  if(b.type==='bookmark'){
    const url=safeURL(b.url)
    const link:HTMLElement=h('a',{class:'bookmark',href:url||null,target:'_blank',rel:'noopener noreferrer'},
      icon('link',21),div('grow',div('truncate bookmark-title',b.name||url),div('truncate muted',url)),icon('external',16))
    if(!p.locked)link.oncontextmenu=(e:MouseEvent)=>{stop(e);editBlockLabel(p,b,'name',L('书签名称','Bookmark name'))}
    return link
  }
  if(b.type==='toc')return div('toc',span('muted',L('页面标题会自动显示在这里','Headings will appear here')))
  return fillRich(div('rich'),b.html)
}
function renderBlock(p:EditorPage,b:Block,i:number,num:number):HTMLElement|null{
  const body=blockContents(p,b,i,num)
  if(!body)return null
  const el:HTMLElement=h('div',{class:'block b-'+b.type+blockColorClass(b),
    'data-bid':b.id,style:{'--indent':(b.depth||0)*25+'px'}})
  el.style.setProperty('--indent',(b.depth||0)*25+'px')
  if(b.mediaCaption||p.notionLayout&&importedCaption(p.blocks[i-1],b)==='paragraph')el.classList.add('media-caption')
  if(!p.locked){
    const grip:HTMLButtonElement=ib('grip',tip(L('拖动排序','Drag to move'),L('点击查看操作','Click for menu')),(e:MouseEvent,t:HTMLElement)=>e.shiftKey?S.extendBlocks?.(p,b):blockMenu(p,b,t),'tiny grip',18)
    const handle:HTMLElement=div('block-handle',ib('plus',L('添加内容块','Add a block'),(_e:MouseEvent,t:HTMLElement)=>editorCommands.slashMenu(p,b,t),'tiny',17),grip)
    if(b.type==='table')handle.classList.add('table-handle')
    el.append(handle)
    dragBlock(p,b,el,grip)
  }
  if(b.upload)el.classList.add('uploading')
  if(p.showcase&&b.type==='text')el.classList.add('showcase-text')
  el.append(body)
  const decoration=S.team?.ai.decoration(p,b)
  if(decoration instanceof Node)el.append(decoration)
  const count=S.team?.commentCount(p,b)||p.comments?.filter(c=>c.block===b.id&&!c.resolved).length
  if(count)el.append(btn('comment',String(count),()=>comments(p,b),'btn small block-comment'))
  return el
}
// Drag changes only the live tracks. Pointer-up or keyboard edits commit once.
function laneDivider(p:EditorPage,grid:HTMLElement,g:LaneGroup<Block>,index:number){
  const handle=document.createElement('div')
  handle.className='lane-divider'
  handle.tabIndex=0
  handle.role='separator'
  handle.setAttribute('aria-orientation','vertical')
  handle.setAttribute('aria-label',L('调整第 '+(index+1)+' 栏宽度','Resize column '+(index+1)))
  handle.title=L('拖动或按方向键调整，双击均分','Drag or use arrows to resize. Double-click to equalize.')
  const show=(weights:number[])=>{
    grid.style.gridTemplateColumns=tracks(weights)
    const percent=Math.round(weights[index]/weights.reduce((a,b)=>a+b,0)*100)
    handle.setAttribute('aria-valuenow',String(percent))
    handle.dataset.value=percent+'%'
  }
  show(g.weights)
  const commit=(weights:number[])=>{
    if(!grid.isConnected||!blockEditable(p,g.items[0])||!canEditStructure(p)||!canArrangeBlocks(p,g.items))return
    const at=p.blocks.indexOf(g.items[0])
    if(g.items.some((b,i)=>p.blocks[at+i]!==b))return
    const sumA=g.weights.reduce((a,b)=>a+b,0),sumB=weights.reduce((a,b)=>a+b,0)
    if(sumA>0&&sumB>0&&g.weights.length===weights.length&&g.weights.every((w,i)=>Math.abs(w/sumA-weights[i]/sumB)<1e-6))return
    change(title(p),()=>{for(const b of g.items)setWeights(b,g.depth,weights)},true,p,'','page')
  }
  handle.ondblclick=e=>{stop(e);commit(g.weights.map(()=>1))}
  handle.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','Home'].includes(e.key))return
    stop(e)
    const id=g.items[0].id
    commit(e.key==='Home'?g.weights.map(()=>1):resizePair(g.weights,index,(e.key==='ArrowLeft'?-1:1)*(e.shiftKey ? 0.05 : 0.01)))
    const gridNow=element(p,id)?.closest('.columns')
    let target=gridNow
    while(target&&Number(target.getAttribute('data-level'))>g.depth)target=target.parentElement?.closest('.columns')??null
    target?.querySelectorAll<HTMLElement>(':scope > .column > .lane-divider')[index]?.focus({preventScroll:true})
  }
  handle.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return
    const width=Array.from(grid.children).reduce((sum,n)=>sum+n.getBoundingClientRect().width,0)
    if(!width)return
    const current=editablePageTarget(p)
    const pointer=e.pointerId
    if(e.isTrusted)handle.setPointerCapture(pointer)
    handle.classList.add('dragging')
    let next=g.weights
    const reset=()=>{
      if(handle.hasPointerCapture(pointer))handle.releasePointerCapture(pointer)
      handle.classList.remove('dragging')
      show(g.weights)
    }
    dragResize(e,dx=>{
      next=Math.abs(dx)<1?g.weights:resizePair(g.weights,index,dx/width)
      show(next)
    },()=>{
      reset()
      if(next!==g.weights&&current()===p)commit(next)
    },reset)
  }
  return handle
}
export function renderBlocks(p:EditorPage):HTMLElement{
  const root=renderBlockRange(p,p.blocks,0)
  mountedBlocks.set(root,{
    page:p,
    row:i=>renderBlock(p,p.blocks[i],i,listNumber(p.blocks,i)),
    columns:(start,end)=>{
      const group=renderBlockRange(p,p.blocks.slice(start,end),start)
      return group.childElementCount===1?group.querySelector<HTMLElement>(':scope > .columns'):null
    },
  })
  return root
}
function visibleBlockRows(p:EditorPage,items:Block[],first:number){
  // Only these missing nodes can safely skip a peer's text-only paint.
  const foldedBlocks=new Set<string>()
  let closed:Block|undefined
  const counters:number[]=[]
  const elements=new Map<Block,HTMLElement>()
  items.forEach((b,offset)=>{
    const i=first+offset
    const depth=b.depth||0
    if(closed&&sameLane(b,closed)&&depth>(closed.depth||0)){
      foldedBlocks.add(b.id)
      return
    }
    closed=b.type==='toggle'&&toggleClosed(p,b)?b:undefined
    if(i&&!sameLane(b,p.blocks[i-1]))counters.length=0
    counters.length=depth+1
    counters[depth]=b.type==='number'?(counters[depth]||0)+1:0
    const el=renderBlock(p,b,i,counters[depth])
    if(el)elements.set(b,el)
  })
  return {foldedBlocks,elements}
}
function renderBlockRange(p:EditorPage,items:Block[],first:number):HTMLElement{
  const {foldedBlocks,elements}=visibleBlockRows(p,items,first)
  const root=Object.assign(div('blocks'),{foldedBlocks})
  if(p.blocks.length>=120&&!p.db&&!p.database&&!p.notionLayout)root.classList.add('long-prose')
  function draw(items:Block[],parent:HTMLElement,depth:number){
    partition(items,depth,b=>{
      const el=elements.get(b)
      if(el)parent.append(el)
    },group=>{
      const grid=div('columns columns-'+group.lanes.length)
      grid.dataset.level=String(depth)
      grid.style.gridTemplateColumns=tracks(group.weights)
      const resizable=!p.locked&&canEditStructure(p)&&canArrangeBlocks(p,group.items)
      group.lanes.forEach((lane,i)=>{
        const column=div('column')
        draw(lane,column,depth+1)
        grid.append(column)
        if(i<group.lanes.length-1&&resizable)
          column.append(laneDivider(p,grid,group,i))
      })
      parent.append(grid)
    })
  }
  draw(items,root,0)
  return root
}
// A jump through thousands of blocks can take most of the highlight's
// lifetime. Start its clock when the destination actually enters the viewport.
let cancelHighlight:(()=>void)|undefined
function highlightJump(target:HTMLElement,smooth:boolean){
  cancelHighlight?.()
  let observer:IntersectionObserver|undefined,timer=0
  const clear=()=>{
    clearTimeout(timer)
    observer?.disconnect()
    target.classList.remove('flash')
    if(cancelHighlight===clear)cancelHighlight=undefined
  }
  cancelHighlight=clear
  const paint=()=>{
    if(cancelHighlight!==clear)return
    observer?.disconnect()
    clearTimeout(timer)
    target.classList.add('flash')
    timer=window.setTimeout(clear,1650)
  }
  if(!smooth||typeof IntersectionObserver==='undefined')return paint()
  observer=new IntersectionObserver(entries=>{
    if(entries.some(entry=>entry.isIntersecting))paint()
  })
  observer.observe(target)
  timer=window.setTimeout(clear,4000)
}
export function jumpTo(p:EditorPage,id:string,reveal?:WeakSet<object>,align:ScrollLogicalPosition='center'):void{
  let target=element(p,id)
  if(!target){
    const index=p.blocks.findIndex(b=>b.id===id)
    if(index<0)return
    const overrides=reveal||jumpReveals
    let outer:Block|undefined
    for(let i=0;i<index;i++){
      const b=p.blocks[i]
      if(b.type!=='toggle'||!toggleClosed(p,b)||blockSubtreeEnd(p.blocks,i)<=index)continue
      outer??=b
      overrides.add(b)
    }
    if(!outer||!paintToggle(p,outer))S.render()
    if(!reveal)S.team?.repaintQuotes?.()
    target=element(p,id)
  }
  if(!target)return
  const smooth=moving()
  target.scrollIntoView({behavior:smooth?'smooth':'instant',block:align})
  if(align==='start')target.dispatchEvent(new CustomEvent('ink:outline-jump',{bubbles:true,detail:id}))
  highlightJump(target,smooth)
}
function comments(p:EditorPage,b?:Block|null,quote?:string):unknown{
  if(S.team)return S.team.comments(p,b,quote)
  const text=h('textarea',{class:'input',placeholder:L('添加评论…','Add a comment…'),rows:3})
  const list:HTMLElement=div('comments-list')
  let resolved=false
  const draw=():void=>{
    const entries=(p.comments||[]).filter((c:PageComment)=>(!b||b.id===c.block)&&!!c.resolved===resolved)
    list.replaceChildren(...entries.map((c:PageComment)=>div('comment',
      div('row',span('workspace-logo','星'),span('grow',activeWorkspaceName()),span('meta',new Date(c.time).toLocaleString()),
        ib(c.resolved?'undo':'check',c.resolved?L('重新打开','Reopen'):L('解决','Resolve'),()=>{change(title(p),()=>c.resolved=!c.resolved,true,p,'','page');draw()},'tiny'),
        ib('trash',L('删除','Delete'),()=>{change(title(p),()=>p.comments=(p.comments||[]).filter((x:PageComment)=>x!==c),true,p,'','page');draw()},'tiny')),
      c.block?btn(null,c.quote||plain(byId(p,c.block)?.html)||L('关联内容块','Linked block'),()=>{closeModal();if(c.block)jumpTo(p,c.block)},'btn small muted'):null,
      div('comment-body',c.text))))
    if(!entries.length)list.append(note(L('这里还没有评论。','No comments here yet.')))
  }
  const submit=():void=>{
    const body=(text.value||'').trim()
    if(!body)return
    change(title(p),()=>{p.comments??=[];p.comments.push({id:uid(),block:b?.id||null,quote,text:body,time:Date.now()})},true,p,'','page')
    text.value='';resolved=false;draw()
  }
  text.onkeydown=(e:KeyboardEvent)=>{if(!e.isComposing&&(e.metaKey||e.ctrlKey)&&e.key==='Enter'){stop(e);submit()}}
  draw()
  modal([modalHead(L('评论','Comments')),div('modal-body stack',
    toggle(L('显示已解决的评论','Show resolved'),false,(v:boolean)=>{resolved=v;draw()}),list,quote?div('muted',quote):null,text),
    div('modal-foot',btn('comment',L('发送','Send'),submit,'btn primary'))],{width:500,focus:text})
}
const emojiList:readonly (readonly [string,string,string])[]=[
  ['常用','Frequently used','📚 📝 📌 📖 📒 🧭 ✍️ 📎 🎯 💡 ⭐️ 🔖 ✅ 🔥 🌱 🗓️ ✨ 🗂️ 📁 🗒️ 🗃️ 🏷️ 📋 📅 🏠'],
  ['工作与创作','Work & creativity','💼 🛠️ ⚙️ 🧪 🔬 📐 🧩 🎨 📷 🎬 🎞️ 🎥 🎧 🎹 🎼 🎤 🧵 🌐 💻 🖥️ 📱 📡 🖊️ 📣 🔗 📊 📈 🗺️ 🚀 🛰️ ⏰ 🕰️ 🏆 📦 🗄️ 🗳️'],
  ['生活','Life','☕️ 🫖 🍵 🍊 🍎 🍋 🍓 🥐 🍰 🥑 🍷 🎂 ⚽️ 🎾 🏀 🎮 🚴 🧘 🎓 🧢 🕶️ 🛋️ 🏡 💌 🐈 🐕 🐋 🐼 🐥 🐙 🦊 🦋 🐝 🦄 🐾'],
  ['自然','Nature','🌞 🌙 🌏 🌈 🌤️ 🌧️ ❄️ ⚡️ 🌊 🌿 🍀 🌸 🌷 🌻 🌹 🌵 🍁 🪷 🌳 🌴 🥥 🍄 ⛰️ 🗻 🏔️ 🌋 🏖️ 🌉 🌌 🪐 💫 ☄️'],
  ['表情与符号','Smileys & symbols','😀 😂 🥰 😎 🤩 🥳 🧐 🤔 🤓 😴 🥹 😍 👋 👍 👏 🙏 💪 ❤️ 🧡 💛 💚 💙 💜 🖤 ⭕️ ❗️ ❓ 🚩 🟢 🟡 🔵 🟣 🔴 ⚫️ 🔳 1️⃣ 2️⃣ 3️⃣']
]
function emojiPicker(target:PopTarget,apply:(value:string)=>void,removable=false):void{
  const custom:HTMLInputElement=input('',L('粘贴表情或输入文字','Paste emoji or type text'),(v:string)=>{
    const q=v.trim().toLowerCase()
    for(const [i,node] of [...grid.children].entries())if(node instanceof HTMLElement)node.hidden=Boolean(q&&!emojiList[i].join(' ').toLowerCase().includes(q))
  },{maxlength:12,onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'&&custom.value.trim()){stop(e);dismiss();apply(custom.value.trim())}}})
  const grid:HTMLElement=div('emoji-grid',emojiList.map(([zh,en,s])=>div('',label(L(zh,en)),div('emoji-row',s.split(' ').map(ch=>btn(null,ch,()=>{dismiss();apply(ch)},'emoji-btn'))))))
  pop(target,[div('row pad',custom,removable?btn(null,L('移除','Remove'),()=>{dismiss();apply('')},'btn subtle'):null),grid],
    {width:346,focus:custom,arrows:false})
}
const canStylePage=(p:EditorPage):boolean=>!p.locked&&(!S.team||!S.team.public&&S.team.canEdit(p))
// A content edit may replace the page while a style picker remains open.
// Apply to that live page only if the same setting has not also changed.
function styleTarget(p:EditorPage,field:'icon'|'cover'){
  const ownsView=viewOwner()
  const value=(page:Page)=>field==='icon'?page.icon:[page.cover,page.coverMode,page.position]
  const initial=structuredClone(value(p))
  return (notify=true)=>{
    const live=S.doc?.pages[p.id]
    if(!ownsView())return
    if(live&&!trashed(S.doc,live)&&canStylePage(live)&&same(value(live),initial))return live
    if(notify)toast(L('页面样式或权限已变化，请重新选择。','The page style or access changed. Choose again.'))
  }
}
function emoji(p:EditorPage,target:PopTarget):void{
  if(!canStylePage(p))return
  const current=styleTarget(p,'icon')
  emojiPicker(target,(value:string)=>{
    const live=current()
    if(live&&live.icon!==value)change(title(live),()=>live.icon=value,true,live,'','page')
  },true)
}
const covers:readonly string[]=['#34554e','#7b5360','#354560','#b89560','#58545d','#8d5541',
  'linear-gradient(130deg,#f5cf9b,#e58d70 53%,#af4e67)','linear-gradient(150deg,#dce5de,#729b9d 52%,#254252)',
  'linear-gradient(100deg,#6b5a86,#b098aa 50%,#e3cdbf)','linear-gradient(120deg,#203e3f,#3f7069,#a1ae89)',
  'linear-gradient(35deg,#19232a,#3e576d 60%,#b29a8c)','linear-gradient(160deg,#eae3da,#bfb5a9 45%,#75695e)']
function coverMenu(p:EditorPage,target:PopTarget):void{
  if(!canStylePage(p))return
  const r=pos(target)
  const pickerTarget:DOMRectReadOnly=typeof DOMRectReadOnly==='function'&&r instanceof DOMRectReadOnly
    ?r
    :{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height,x:r.left,y:r.top,
      toJSON:()=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height,x:r.left,y:r.top})}
  const current=styleTarget(p,'cover')
  const save=(v:PageCover|null):void=>{
    const live=current()
    if(!live)return
    dismiss();change(title(live),()=>{live.cover=v;live.position=50;if(!v||v.preset!=null)delete live.coverMode},true,live,'','page')
  }
  pop(r,[div('row pad',btn('upload',L('上传图片','Upload image'),()=>mediaPicker(pickerTarget,'image',([m]:MediaRef[])=>{if(m)save(m)}),'btn'),
    btn('link',L('链接','Link'),()=>mediaPicker(pickerTarget,'image',([m]:MediaRef[])=>{if(m)save(m)},{tab:'url'}),'btn'),grow(),
    p.cover?btn(null,L('移除','Remove'),()=>save(null),'btn subtle'):null),
    line(),label(L('颜色','Color')),div('cover-grid',covers.map((bg,i)=>h('button',{style:{background:bg},'aria-label':L('封面 ','Cover ')+(i+1),onclick:()=>save({preset:i})})))],{width:378})
}
// Opening a record uses its own banner. A gallery's framing stays on the card.
function coverTone(wrap:HTMLElement,img:HTMLImageElement):void{
  // Sample a single colour only from local images. External images keep the
  // neutral page background, without another fetch or a cross-origin canvas.
  if(!wrap.classList.contains('cover-fit')||!img.naturalWidth||wrap.style.getPropertyValue('--cover-tone'))return
  if(!img.src.startsWith('blob:')&&!img.src.startsWith(location.origin+'/'))return
  const sample=document.createElement('canvas')
  sample.width=sample.height=1
  const ctx=sample.getContext('2d')
  if(!ctx)return
  try{
    ctx.drawImage(img,0,0,1,1)
    const [r,g,b,a]=ctx.getImageData(0,0,1,1).data
    if(a>32)wrap.style.setProperty('--cover-tone','rgb('+r+' '+g+' '+b+')')
  }catch{/* A redirected asset may be cross-origin. */}
}
function adjustCover(p:EditorPage,wrap:HTMLElement,button:HTMLElement):void{
  let mode=p.coverMode
  const current=styleTarget(p,'cover')
  const container=wrap.closest('#scroll,#peek')
  const show=(fit:boolean,position:number)=>{
    const banner=wrap.isConnected?wrap:current(false)&&container?.querySelector<HTMLElement>('[data-doc="'+p.id+'"] > .cover')
    if(!banner)return
    banner.classList.toggle('cover-fit',fit)
    const img=banner.querySelector('img')
    if(img){
      img.style.objectPosition='center '+position+'%'
      if(fit)coverTone(banner,img)
    }
  }
  const text=L('垂直位置','Vertical position')
  const slider=input(p.position??50,text,(v:string)=>show(false,Number(v)),{type:'range',min:0,max:100})
  const controls=div('cover-vertical',label(text),slider)
  const choices=div('cover-choices')
  const sync=()=>{
    const fit=mode==='fit'
    for(const child of choices.children)child.setAttribute('aria-pressed',String(child.getAttribute('data-mode')===(mode||'fill')))
    controls.hidden=fit
    slider.disabled=fit
    show(fit,Number(slider.value))
  }
  const options=[['fill',L('铺满横幅','Fill banner')],['fit',L('完整显示','Fit image')]] as const
  for(const [value,name] of options){
    const b=btn(null,name,()=>{mode=value;sync()},'btn small')
    b.dataset.mode=value
    choices.append(b)
  }
  sync()
  pop(pos(button),[label(L('封面显示','Page cover')),choices,controls,btn(null,L('保存位置','Save position'),()=>{
    const live=current()
    if(!live)return
    dismiss()
    change(title(live),()=>{
      if(mode!=='fit')live.position=Number(slider.value)
      if(mode)live.coverMode=mode
      else delete live.coverMode
    },true,live,'','page')
  },'btn primary wide-btn')],{width:292,align:'center',close:()=>show(p.coverMode==='fit',p.position??50)})
}
export function coverView(p:EditorPage,mini=false):HTMLElement|null{
  const cover=p.cover
  if(!cover||cover.asset&&mediaKind(cover)==='file')return null
  const wrap:HTMLElement=div(mini?'mini-cover':'cover')
  if(cover.preset!=null)wrap.style.background=covers[cover.preset]||covers[0]
  else{
    const node=previewNode(cover,'image',{eager:!mini})
    node.style.objectPosition='center '+(p.position??50)+'%'
    if(!mini&&node instanceof HTMLImageElement){
      if(p.db)wrap.classList.add('record-cover')
      wrap.classList.toggle('cover-fit',p.coverMode==='fit')
      node.addEventListener('load',()=>coverTone(wrap,node))
      node.setAttribute('role','button')
      node.setAttribute('aria-label',L('查看完整封面','View full cover'))
      node.tabIndex=0
      node.onclick=e=>{stop(e);lightbox(cover,0,'image',node)}
      node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){stop(e);node.click()}}
    }
    wrap.append(node)
  }
  if(!mini&&canStylePage(p)){
    const replace=btn(null,L('更换封面','Change cover'),(_e:MouseEvent,b:HTMLElement)=>coverMenu(p,b),'btn small')
    const adjust=btn(null,L('调整位置','Reposition'),(_e:MouseEvent,b:HTMLElement)=>adjustCover(p,wrap,b),'btn small')
    wrap.append(div('cover-actions',replace,cover.preset==null?adjust:null))
  }
  return wrap
}
function backlinks(p:EditorPage):Page[]{
  const doc=S.doc
  if(!doc||doc.pages[p.id]!==p||!hasPageAccess(p))return []
  const indexed=S.team?.searchIndex?.incoming(p.id)
  if(indexed)return indexed.filter(other=>doc.pages[other.id]===other&&hasPageAccess(other))
  return pages(doc).filter(other=>{
    if(other.id===p.id||!hasPageAccess(other))return false
    const refers=(html?:string)=>!!html&&(html.includes('#/'+p.id)||html.includes('data-ref='))&&
      [...html.matchAll(/(?:#\/|data-ref=["'])([\w-]+)/g)].some(hit=>hit[1]===p.id)
    if(other.blocks.some(b=>b.page===p.id||refers(b.html)||b.cells?.some(row=>row.some(refers))))return true
    const db=other.db?doc.dbs[other.db]:undefined
    return Boolean(db?.columns.some(c=>{
      if(c.type!=='relation')return false
      const val=other.props[c.id]
      return Array.isArray(val)?val.includes(p.id):val===p.id
    }))
  })
}
function backlinkMenu(p:EditorPage){
  // The page header stays mounted while peek panels come and go. Bind the
  // menu to the active view only when the user actually opens it.
  const session=sessionOwner()
  return ()=>{
    if(!session())return []
    const current=viewOwner()
    return backlinks(p).map(dest=>item(pageIcon(dest),title(dest),()=>{
      const live=S.doc?.pages[dest.id]
      if(current()&&live&&hasPageAccess(live))S.navigate(live)
    }))
  }
}
const commentLabel=(p:EditorPage):string=>S.team&&S.team.role(p)<2?L('查看评论','View comments'):L('添加评论','Add comment')
function mobilePageActions(p:EditorPage,r:PopTarget):(HTMLElement|null)[]{
  const back=backlinks(p),links=backlinkMenu(p)
  return [
    back.length?item('arrowUpRight',back.length+L(' 个反向链接',' backlinks'),()=>pop(r,[
      label(L('链接到此页面','Links to this page')),
      links()
    ],{sheet:true})):null,
    canStylePage(p)&&!p.cover?item('image',L('添加封面','Add cover'),()=>coverMenu(p,r)):null,
    !S.team?item('comment',commentLabel(p),()=>comments(p)):null
  ]
}
export function pageHeader(p:EditorPage,_options:PageHeaderOptions={}):HTMLElement{
  const root:HTMLElement=div('page-header')
  if(p.icon)root.append(canStylePage(p)?btn(null,p.icon,(_e:MouseEvent,t:HTMLElement)=>emoji(p,t),'page-emoji',L('更换图标','Change icon')):span('page-emoji',p.icon))
  const back=backlinks(p),links=backlinkMenu(p)
  const buttons:HTMLElement=div('doc-options',
    back.length?btn('arrowUpRight',back.length+L(' 个反向链接',' backlinks'),(_e:MouseEvent,b:HTMLElement)=>pop(b,[label(L('链接到此页面','Links to this page')),links()]),'btn small subtle'):null,
    canStylePage(p)&&!p.icon?btn('smile',L('添加图标','Add icon'),(_e:MouseEvent,t:HTMLElement)=>emoji(p,t),'btn small subtle'):null,
    canStylePage(p)&&!p.cover?btn('image',L('添加封面','Add cover'),(_e:MouseEvent,t:HTMLElement)=>coverMenu(p,t),'btn small subtle'):null,
    btn('comment',commentLabel(p),()=>comments(p),'btn small subtle'))
  const placeholder=p.database?L('新数据库','New database'):L('未命名','New page')
  function syncTitle(){
    if(!titleEl.isConnected||p.locked||S.doc?.pages[p.id]!==p||isComposingInput(titleEl))return
    const next=(titleEl.textContent||'').replace(/[\r\n]/g,'')
    const marks=typingMarks(titleEl)
    if(next===p.title)return
    const dbId=p.blocks[0]?.db
    const db=p.database&&dbId?S.doc?.dbs[dbId]:undefined
    const rename=db&&db.page===p.id&&canDescribeDatabase(p,db)
    typing(p,p.id+'-title',rename?()=>{p.title=next;db.title=next}:{title:next},'page',marks)
    $$('[data-page="'+p.id+'"] .page-open>.truncate').forEach((x:Element)=>{x.textContent=title(p);x.parentElement?.setAttribute('aria-label',title(p))})
    if(p.id===S.pageId){document.title=windowTitle(title(p),activeWorkspaceName());const last:Element|null=$('.breadcrumb .crumb:last-child .truncate');if(last){last.textContent=title(p);last.parentElement?.setAttribute('aria-label',title(p))}}
  }
  const titleEl:HTMLElement=h('h1',{class:'page-title',role:'textbox','aria-readonly':p.locked?'true':null,'aria-label':L('页面标题','Page title'),dir:'auto',contenteditable:p.locked?'false':'plaintext-only','data-placeholder':placeholder,
    oninput:syncTitle,oncompositionend:syncTitle,onblur:()=>{if(!titleEl.textContent)titleEl.replaceChildren()},
    onkeydown:(e:KeyboardEvent)=>{
      if(p.locked||e.isComposing||e.keyCode===229||!['Enter','ArrowDown'].includes(e.key))return
      stop(e)
      const first=p.blocks[0]
      if(p.database){S.addRow?.(p,first);return}
      if(first&&richTypes.includes(first.type)){focusBlock(p,first,0);return}
      addText(p,0)
    },
    onpaste:(e:ClipboardEvent)=>{
      stop(e)
      if(p.locked||!titleEl.isConnected||S.doc?.pages[p.id]!==p)return
      const clip=e.clipboardData
      if(!clip)return
      if(clip.files.length){
        if(!p.database)insertMedia(p,0,[...clip.files],{before:true})
        return
      }
      const markdown=clip.getData('text/markdown')
      const text=clip.getData('text/plain')||markdown||''
      if(p.database){
        // The first block owns the database. Keep every pasted title line in the title.
        const lines=text.split(/[\r\n\u2028\u2029]+/)
        const name=lines.length>1?lines.map((line:string)=>line.trim()).filter(Boolean).join(' '):text
        if(name)document.execCommand('insertText',false,name)
        return
      }
      const [first,...tail]=(markdown||text).split(/\r\n?|\n/)
      document.execCommand('insertText',false,first)
      if(tail.length){
        const more:Block[]=parseMarkdown(tail.join('\n'),markdown||/^#{1,6}\s/.test(first)?'markdown':'paste')
        if(!more.length)return
        change(title(p),()=>p.blocks.unshift(...more),true,p,'','page');focusBlock(p,more.at(-1))
      }
    }},p.title)
  titleEl.addEventListener('ink:composition-recovered',syncTitle)
  root.append(buttons,titleEl)
  const dbId=p.blocks[0]?.db
  const db=p.database&&dbId?S.doc?.dbs[dbId]:undefined
  if(db?.description){
    const editable=()=>db.page===p.id&&canDescribeDatabase(p,db)
    const sync=(e:Event)=>{
      const target=e.target
      if(!(target instanceof HTMLElement)||isComposingInput(target)||target.innerText===db.description)return
      if(!editable()){target.textContent=db.description||'';return}
      typing(p,db.id+'-description',()=>db.description=target.innerText,'workspace')
    }
    root.append(h('div',{class:'db-description','data-description-db':db.id,contenteditable:editable()?'plaintext-only':'false',
      oninput:sync,oncompositionend:sync},db.description))
  }
  const existing=p.comments?.filter(c=>!c.resolved&&!c.block)
  if(existing?.length)root.append(btn('comment',existing.length+L(' 条评论',' comments'),()=>comments(p),'btn small subtle'))
  return root
}
function emptyPageOptions(p:EditorPage):HTMLElement{
  const teamChoices:StarterChoice[]=(S.team?.emptyChoices(p)||[]).filter(isStarterChoice)
  const choices:StarterChoice[]=[
    ...teamChoices,
    ...(canEditStructure(p)?[['table',L('数据库','Database'),()=>{
      const doc=S.doc
      if(!doc||!canEditStructure(p))return
      change(title(p),()=>{
        p.database=true;p.full=true;p.blocks=[createDB(doc,p,p.title,[col('title',L('名称','Name')),col('multi',L('标签','Tags'))],[newView('table',L('表格','Table'))])]
      },true,p)
    }] as const]:[]),
    ['image',L('图片','Image'),()=>insertKind(p,p.blocks[0],'image')],
    ['video',L('视频','Video'),()=>insertKind(p,p.blocks[0],'video')],
    ...(!S.team?.public?[
      ['upload',L('导入','Import'),()=>S.importFiles?.(p)] as const,
      ['book',L('模板中心','Templates'),()=>templateGallery(p)] as const
    ]:[])
  ]
  // A pointer press or an old keyboard shortcut can outlive a peer update.
  // Check the current document and any in-progress text at activation time.
  const activate=(fn:()=>void)=>{
    if(!choicesEl.isConnected||S.doc?.pages[p.id]!==p||S.team&&!S.team.canEdit(p))return
    const body=choicesEl.previousElementSibling
    const field=body?.querySelector<HTMLElement>('.rich')
    if(!isBlankStarterPage(p)||field&&(isComposingInput(field)||field.textContent)){
      choicesEl.hidden=true
      toast(L('页面已有内容，已保留正文','Page content has changed. Your text was kept.'))
      return
    }
    fn()
  }
  const choicesEl:HTMLElement=div('starter',label(L('开始使用','Get started with')),
    div('cluster',choices.map(([ic,text,fn])=>btn(ic,text,()=>activate(fn),'btn starter-btn'))))
  return choicesEl
}
export function documentView(p:EditorPage,peek=false):HTMLElement{
  if(S.team?.bodyPending?.(p.id)){
    S.team.requestPage?.(p.id)
    return h('article',{class:'doc loading-doc','data-doc':p.id,'data-loading-page':p.id,'aria-busy':'true'},
      div('page-content',div('page-title',title(p)),
        div('muted',L('正在加载页面内容…','Loading page…')),
        div('loading-lines',span(''),span(''),span(''))))
  }
  if(!peek)S.team?.requestPage?.(p.id)
  const root:HTMLElement=h('article',{class:'doc'+(p.columnLayout?' column-layout':'')+(p.full||p.database?' full':'')+(p.small?' compact':'')+(p.icon?' with-icon':'')+
    (p.cover?' with-cover':'')+(p.database?' full-db':'')+(p.locked?' locked':'')+(peek?' peek-doc':'')+' font-'+pageFont(p.font),'data-doc':p.id})
  const header=pageHeader(p,{peek})
  if(p.notionLayout)root.classList.add('notion-layout')
  if(p.showcase)root.classList.add('showcase')
  const content:HTMLElement=div('page-content',header)
  if(p.template)content.prepend(div('template-banner',icon('page'),L('正在编辑数据库模板','Editing a database template')))
  const db=p.db?S.doc?.dbs[p.db]:undefined
  if(db){
    root.classList.add('record-doc')
    const propsNode=S.rowProperties?.(p,db)
    if(propsNode instanceof Node)content.append(propsNode)
    if(p.notionLayout)content.append(div('record-discussion',span('',L('讨论','Discussion')),
      btn('comment',commentLabel(p),()=>comments(p),'btn subtle')))
  }
  const body=renderBlocks(p)
  content.append(body)
  if(isBlankStarterPage(p)&&!readingOnly(p)){
    const choices=emptyPageOptions(p)
    body.addEventListener('input',()=>{
      choices.hidden=!!$('.rich',body)?.textContent||!isBlankStarterPage(p)
    })
    content.append(choices)
  }
  const end:HTMLElement=h('div',{class:'page-end',onclick:()=>{
    if(p.database||p.locked)return
    const b=p.blocks.at(-1)
    if(b?.type==='text'&&!plain(b.html)&&!b.columns&&element(p,b))focusBlock(p,b)
    else addText(p,p.blocks.length)
  }})
  append(root,coverView(p),content,end)
  if(p.database){
    // File cells handle accepted drops first. Cancel any unhandled file gesture
    // so the browser cannot open it in place of the database.
    root.ondragover=root.ondrop=(e:DragEvent)=>{
      const dt=e.dataTransfer
      if(!dt?.types?.includes('Files')&&!dt?.files?.length)return
      stop(e)
      dt.dropEffect='none'
    }
  }else if(!p.locked){
    root.ondragover=(e:DragEvent)=>{if(e.dataTransfer?.types.includes('Files')){stop(e);e.dataTransfer.dropEffect='copy'}}
    root.ondrop=(e:DragEvent)=>{if(e.dataTransfer?.files.length){stop(e);insertMedia(p,p.blocks.length-1,[...e.dataTransfer.files])}}
  }
  return root
}
export function setupEditor():void{
  setupRich()
  setupSelection()
  Object.assign(S,{convert,convertBlocks,turnBlocksType,moveBlocks,blockMenu,insertKind,putBlock,removeBlock,duplicateBlock,emoji,emojiPicker,comments,focusBlock,coverView,jumpTo,configureView,mobilePageActions,templates:templateGallery})
  document.addEventListener('paste',(e:ClipboardEvent)=>{
    if(e.defaultPrevented||(e.target instanceof Element&&e.target.closest('input,textarea,[contenteditable],#dialog,#pop,.db-cell,.bl-pane,.bl-inline-writer')))return
    const p:EditorPage|undefined=editing()
    if(!p||p.database||p.locked||S.cell)return
    if(e.clipboardData?.files?.length){stop(e);insertMedia(p,p.blocks.length-1,[...e.clipboardData.files]);return}
    const copied:Block[]|null=readBlockClipboard(e.clipboardData,p)
    if(!copied)return
    stop(e)
    const picked=S.blockSelection?.()
    const anchor=picked&&picked.page===p.id&&picked.ids.length?byId(p,picked.ids.at(-1)):null
    S.releaseBlocks?.()
    const anchorIdx=anchor&&p.blocks.includes(anchor)?blockSubtreeEnd(p.blocks,p.blocks.indexOf(anchor)):-1
    const canLocalPaste=!copied.some(x=>x.columns)&&(
      anchorIdx>=0&&!anchor?.columns&&!(anchor?.depth)||
      anchorIdx<0&&p.blocks.length>1
    )
    const pasteAt=anchorIdx>=0?anchorIdx:p.blocks.length
    const applyDocPaste=()=>{
      if(anchor&&p.blocks.includes(anchor)){
        const idx=p.blocks.indexOf(anchor),after=blockSubtreeEnd(p.blocks,idx),depth=anchor.depth||0
        const selected=new Set(picked?.ids)
        const whole=anchor.columns&&p.blocks.every(x=>x.columns!==anchor.columns||selected.has(x.id))
        if(!whole&&(depth||anchor.columns)){
          for(const x of copied){
            clearSlot(x)
            x.depth=clamp(depth+(x.depth||0),0,8)
            if(anchor.columns)inheritSlot(x,anchor)
          }
        }
        p.blocks.splice(after,0,...copied)
      }else if(p.blocks.length===1&&p.blocks[0].type==='text'&&!plain(p.blocks[0].html)&&!p.blocks[0].columns){
        p.blocks.splice(0,1,...copied)
      }else{
        p.blocks.push(...copied)
      }
      normalizeColumnGroups(p.blocks)
    }
    if(canLocalPaste)editParagraphs(p,pasteAt,0,copied,applyDocPaste,undefined,'page')
    else change(title(p),applyDocPaste,true,p,'','page')
    const last=copied.at(-1)
    if(last)focusBlock(p,last)
  })
}
