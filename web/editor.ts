import {S,change,typing,title,page,editing,locationFor,pageURL,locked,canEditStructure} from './state.js'
import {workspaceName,newPage,block,blockTrees,canMergeBlocks,normalizeColumnGroups,shiftBlockSubtree,splicePastedBlocks,pages,children,ancestors,trashed,blockSubtreeEnd,extractTrees,duplicateTrees,indentTrees,movePage,newView,createDB,col,layouts,sourceBlock,dayKey,plusDays,uid,clone,escapeText,clamp,safeURL,moveTo,colors} from './model.js'
import {$,$$,h,div,span,grow,append,btn,ib,icon,input,field,select,toggle,label,item,line,note,checkbox,pageIcon,pop,submenu,closeFlyout,hasPop,dismiss,pos,modal,modalHead,closeModal,confirmAction,promptText,copyText,toast,fail,tip,L,pref,preferences,stop,focusSoon,prettyTime,isComposingInput} from './ui.js'
import {cleanHTML,fillRich,plain,textHTML,saveRange,restoreRange,insertRich,wrapRange,splitAt,caret,offsetOf,inlineMarkdown,parseMarkdown,colorList,linkPrompt,setupRich,typingMarks} from './rich.js'
import {simpleTable,simpleData} from './simple.js'
import {parseDelimited} from './model.js'
import {setupSelection,removeBlocks,canEditBlockTree,readBlockClipboard,copiedHTML} from './blocks.js'
import {importedCaption} from './model.js'
import {mediaBlock,mediaPicker,pickBlockMedia,previewNode,insertMedia,mediaKind,linkMedia,embedURL} from './media.js'

import {touchMove,moving,markEdge,animateUI,flashCopied} from './motion.js'
import {templateGallery} from './templates.js'
const blockTypes={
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
  date:['calendar','今天的日期','Today','插入今天的日期','today 今天'],
}
const richTypes=['text','h1','h2','h3','todo','bullet','number','toggle','quote','callout','code']
const lists=['bullet','number','todo']
const mediaTypes=['image','video','audio','file']
const placeholders={h1:['一级标题','Heading 1'],h2:['二级标题','Heading 2'],h3:['三级标题','Heading 3'],todo:['待办','To-do'],bullet:['列表','List'],number:['列表','List'],toggle:['折叠列表','Toggle'],quote:['引用','Quote'],callout:['写点什么…','Callout'],code:['输入代码…','Type code…']}
const byId=(p,id)=>p.blocks.find(b=>b.id===id)
const element=(p,b)=>$('[data-doc="'+p.id+'"] .block[data-bid="'+(b?.id||b)+'"]')
let slash=null
function subtree(p,b){
  const i=p.blocks.indexOf(b)
  if(i<0)return []
  return p.blocks.slice(i,blockSubtreeEnd(p.blocks,i))
}
export function focusBlock(p: any, b: any, at: any = 'end'){
  queueMicrotask(()=>{
    const target=element(p,b)
    if(!target)return
    const field=$('.rich,.simple-edit,.db-title',target)
    if(!field){target.scrollIntoView({block:'nearest'});return}
    caret(field,at)
    if(!field.textContent)field.scrollIntoView({block:'nearest'})
  })
}
function addText(p,idx,depth=0){
  const next=block('text','',{depth})
  change(title(p),()=>p.blocks.splice(idx,0,next),true,p)
  focusBlock(p,next)
}
function removeBlock(p,b){
  removeBlocks(p,[b],true)
}
const blockEditable=(p,b)=>S.doc?.pages[p.id]===p&&p.blocks.includes(b)&&!p.locked&&!p.database&&(!S.team||S.team.canEdit(p))
function duplicateBlock(p,b){
  if(!blockEditable(p,b)||!canEditBlockTree(p,[b]))return
  let copy
  change(title(p),()=>{
    copy=duplicateTrees(S.doc,p,subtree(p,b),L(' 副本',' copy'))[0]
  },true,p)
  focusBlock(p,copy)
}
function moveBlocks(p,roots){
  const list=roots.filter(b=>blockEditable(p,b))
  if(!list.length)return
  if(!canEditBlockTree(p,list))return
  const run=blockTrees(p.blocks,list)
  const canMoveTo=(dest,batch)=>dest&&S.doc.pages[dest.id]===dest&&!dest.locked&&!dest.database&&dest.id!==p.id&&
    (!S.team||S.team.canEdit(dest))&&(canEditStructure(dest)||!batch.some(x=>structureCommand(x.type)))&&!ancestors(S.doc,dest.id).some(x=>
      batch.some(y=>y.type==='page'&&y.page===x.id||y.type==='database'&&!y.linked&&y.db===x.db))
  S.pickPage(L('移动到','Move to'),dest=>{
    if(!list.every(b=>blockEditable(p,b))||!canEditBlockTree(p,list))return
    const liveRun=blockTrees(p.blocks,list)
    if(!liveRun.length||!canMoveTo(dest,liveRun))return
    S.releaseBlocks?.()
    change(title(dest),()=>{
      extractTrees(p,liveRun,dest)
      for(const x of liveRun){
        if(x.type==='page'&&S.doc.pages[x.page]?.parent===p.id)S.doc.pages[x.page].parent=dest.id
        if(x.type==='database'&&!x.linked){
          const db=S.doc.dbs[x.db]
          if(db?.page===p.id){
            for(const id of [...db.order,...db.templates])if(S.doc.pages[id]?.parent===db.page)S.doc.pages[id].parent=dest.id
            db.page=dest.id
          }
        }
      }
      for(const b of liveRun)dest.blocks.push(b)
      p.updated=Date.now()
    },true,dest)
    toast(L('已移动到「','Moved to “')+title(dest)+L('」','”'),L('打开','Open'),()=>S.navigate(dest))
  },dest=>canMoveTo(dest,run))
}
function moveBlock(p,b){moveBlocks(p,[b])}
function turnIntoPage(p,b){
  if(!blockEditable(p,b)||!richTypes.includes(b.type)||!canEditStructure(p))return
  if(S.team&&!S.team.canNew(p))return
  const run=subtree(p,b)
  const baseDepth=b.depth||0
  const child=newPage(plain(b.html).trim(),p.id)
  if(pref.defaultFull)child.full=true
  if(pref.defaultSmall)child.small=true
  const nested=run.slice(1)
  change(L('转换为子页面','Turn into page'),()=>{
    S.doc.pages[child.id]=child
    if(nested.length){
      child.blocks=nested.map(x=>{
        const copy={...x,depth:Math.max(0,(x.depth||0)-baseDepth-1)}
        delete copy.columns;delete copy.side
        if(copy.type==='page'&&S.doc.pages[copy.page])S.doc.pages[copy.page].parent=child.id
        if(copy.type==='database'&&!copy.linked&&S.doc.dbs[copy.db]){
          const db=S.doc.dbs[copy.db]
          for(const id of [...db.order,...db.templates])if(S.doc.pages[id]?.parent===db.page)S.doc.pages[id].parent=child.id
          db.page=child.id
        }
        return copy
      })
    }
    const linkBlock=block('page','',{page:child.id,depth:baseDepth,...(b.columns?{columns:b.columns,side:b.side}:{})})
    p.blocks.splice(p.blocks.indexOf(b),run.length,linkBlock)
    if(!pref.open.includes(p.id)){pref.open.push(p.id);preferences()}
  },true,p)
  toast(L('已转换为子页面','Turned into page'),L('打开','Open'),()=>S.navigate(child,{focus:true}))
}
function asType(p,b,type){
  if(!richTypes.includes(type)||b.type===type||!blockEditable(p,b))return
  change(title(p),()=>{b.type=type;if(type==='todo')b.checked=false;if(type==='callout')b.emoji=b.emoji||'💡'},true,p)
  focusBlock(p,b)
}
function turnBlocksType(p,items,type){
  if(!richTypes.includes(type))return
  const targets=items.filter(b=>blockEditable(p,b)&&richTypes.includes(b.type)&&b.type!==type)
  if(!targets.length)return
  change(title(p),()=>{
    for(const b of targets){
      b.type=type
      if(type==='todo')b.checked=false
      if(type==='callout')b.emoji=b.emoji||'💡'
    }
  },true,p)
}
function typeActions(p,b){
  return [
    ...richTypes.map(type=>{
      const [ic,zh,en]=blockTypes[type]
      return item(ic,L(zh,en),()=>asType(p,b,type),b.type===type?icon('check',16):null)
    }),
    ...(canEditStructure(p)?[line(),item('addPage',L('子页面','Page'),()=>turnIntoPage(p,b),'⌘ ⌥ 9')]:[]),
  ]
}
function convert(p,b,target,close?: (reason:string)=>void){
  pop(target,[label(L('转换为','Turn into')),typeActions(p,b)],{width:228,close})
}
function convertBlocks(p,items,target){
  const rich=items.filter(b=>richTypes.includes(b.type))
  if(!rich.length)return
  const uniform=rich.every(b=>b.type===rich[0].type)?rich[0].type:''
  pop(target,[label(L('批量转换为','Turn into')),...richTypes.map(type=>{
    const [ic,zh,en]=blockTypes[type]
    return item(ic,L(zh,en),()=>turnBlocksType(p,items,type),uniform===type?icon('check',16):null)
  })],{width:218,above:true,sheet:true})
}
function blockMenu(p,b,target,options: any = {}){
  const editable=blockEditable(p,b)
  const editTree=editable&&canEditBlockTree(p,[b])
  const text=plain(b.html||'')||(b.cells||[]).flat().map(plain).join(' ')
  const quoted=options.selection
  const team=S.team?.blockItems(p,b,quoted)
  const kind=blockTypes[b.type]
  const presentation=editable&&richTypes.includes(b.type)?[
    submenu('refresh',L('转换为','Turn into'),()=>typeActions(p,b)),
    submenu('palette',L('区块颜色','Block color'),()=>colorList((c,bg)=>{
      if(!blockEditable(p,b))return false
      change(title(p),()=>{b.color=c;b.bg=!!c&&bg},true,p)
    },{fg:b.bg?'':b.color||'',bg:b.bg?b.color||'':''}),{mobileSheet:true}),
  ]:[]
  const docWidth=editable&&element(p,b)?.closest('.doc')?.clientWidth
  const compact=matchMedia('(max-width:680px), (hover:none), (pointer:coarse)').matches||docWidth>0&&docWidth<=600
  const editingActions=[
    editable&&compact?item('plus',L('添加内容块','Add a block'),()=>{
      const grip=element(p,b)?.querySelector(':scope > .block-handle > .grip')
      if(grip?.isConnected&&blockEditable(p,b))slashMenu(p,b,grip)
    }):null,
    item('link',L('复制区块链接','Copy block link'),()=>copyText(pageURL(p,{block:b.id}))),
    editTree?item('duplicate',L('创建副本','Duplicate'),()=>duplicateBlock(p,b)):null,
    editTree?item('corner',L('移动到','Move to'),()=>moveBlock(p,b)):null,
    editTree?item('trash',L('删除区块','Delete block'),()=>{if(blockEditable(p,b))removeBlock(p,b)},null,'danger'):null,
  ].filter(Boolean)
  const collaboration=team?.collaboration??[item('comment',L('添加评论','Comment'),()=>comments(p,b,quoted?.text))]
  const ai=team?.ai??[]
  const extra=[
    ...(options.format??[]),
    !p.database?item('checkSquare',L('选择内容块','Select block'),()=>S.selectBlocks(p,b)):null,
    S.store.private?item('id',L('复制内容块 ID','Copy block ID'),()=>copyText(b.id)):null,
    editable&&b.columns?item('text',L('取消分栏','Remove columns'),()=>{
      if(blockEditable(p,b))change(title(p),()=>{for(const x of p.blocks)if(x.columns===b.columns){delete x.columns;delete x.side}},true,p)
    }):null,
  ].filter(Boolean)
  const groups=[presentation,editingActions,collaboration,ai].filter(items=>items.length)
  const actions=[...groups.flat(),...extra]
  const body=div('block-menu-actions')
  const searchBox=input('',L('搜索区块操作…','Search block actions…'),draw,{autocomplete:'off'})
  const meta=div('block-menu-meta')
  const activity=span('block-menu-date')
  const locale=L('zh-CN','en-US')
  const chars=[...text.replace(/\s/g,'')].length
  const words=Intl.Segmenter?[...new Intl.Segmenter(locale,{granularity:'word'}).segment(text)].filter(x=>x.isWordLike).length:
    text.trim().split(/\s+/).filter(Boolean).length
  if(chars)meta.append(span('',L(words+' 个词 · '+chars+' 个字符',words+' words · '+chars+' characters')))
  if(S.team?.blockLastEdit&&S.team.role(p)===5&&!S.team.public){
    const edit=div('block-menu-edit',span('',L('区块上次编辑','Block last edited')),activity)
    edit.hidden=true
    meta.prepend(edit)
    void S.team.blockLastEdit(p,b).then(info=>{
      if(!info||!activity.closest('#pop'))return
      activity.textContent=[info.name,prettyTime(info.stamp,true)].filter(Boolean).join(' · ')
      edit.hidden=false
      menu?.reposition()
    })
  }
  let menu
  function draw(){
    closeFlyout(false,true)
    body.replaceChildren()
    actions.forEach(node=>node.classList.remove('current'))
    const q=searchBox.value.trim().toLocaleLowerCase(locale)
    if(q){
      const matches=actions.filter(node=>node.textContent.toLocaleLowerCase(locale).includes(q))
      append(body,matches.length?matches:note(L('没有找到操作','No matching actions')))
      matches[0]?.classList.add('current')
    }else{
      groups.forEach((items,i)=>append(body,i?line():null,items))
      if(extra.length)append(body,line(),submenu('more',L('更多区块选项','More block options'),()=>extra))
    }
    menu?.reposition()
  }
  draw()
  menu=pop(target,[
    div('block-menu-head',kind?icon(kind[0],15):icon('paragraph',15),span('',kind?L(kind[1],kind[2]):L('区块操作','Block actions'))),
    div('page-menu-search',icon('search',15),searchBox),
    body,
    meta,
  ],{width:278,align:'right',sheet:true,cls:'block-menu',focus:innerWidth>680?searchBox:null,close:options.close})
  menu.setAttribute('aria-label',L('区块操作','Block actions'))
}
// Link and bookmark pickers can finish after their original block changed.
export function canInsertAt(p,b,source?:{type:string,html?:string}){
  return blockEditable(p,b)&&(!source||b.type===source.type&&b.html===source.html)
}
// Grids occupy contiguous top-level runs. The menu and the edit use the
// same boundary. A null result keeps ordinary paragraph replacement rules.
export function columnPlacement(blocks,b,index=blocks.indexOf(b)):{kind:'columns'|'tree'|'block',at:number}|null{
  if(index<0||blocks[index]!==b)return null
  let at=index+1
  if(b.columns){
    while(at<blocks.length&&blocks[at].columns===b.columns)at++
    return {kind:'columns',at}
  }
  while(at<blocks.length&&!blocks[at].columns&&(blocks[at].depth||0)>0)at++
  if(b.depth||at>index+1)return {kind:'tree',at}
  if(b.type==='toggle'||b.aiSpec||b.agentId)return {kind:'block',at}
  return null
}
// A new sibling follows the entire subtree. A bookmark or a database
// can have no HTML at all and still contain data.
export function placeBlocks(blocks,b,items,opts: any = {}){
  const index=blocks.indexOf(b)
  if(index<0||!items.length)return false
  const grid=items.length>1&&items[0].columns&&items.every(node=>node.columns===items[0].columns)
  const placement=grid&&columnPlacement(blocks,b,index)
  if(placement){
    if(opts.replace)b.html=''
    for(const node of items)node.depth=0
    blocks.splice(placement.at,0,...items)
    opts.onInserted?.()
    return true
  }
  const depth=b.depth||0
  const after=blockSubtreeEnd(blocks,index)
  const replace=opts.replace||(!opts.below&&b.type==='text'&&after===index+1&&!plain(b.html))
  for(const node of items){
    node.depth=depth
    if(b.columns&&!node.columns){
      node.columns=b.columns
      node.side=b.side
      if(b.columnRatio!=null)node.columnRatio=b.columnRatio
    }
  }
  if(replace&&items[0].type!=='page')items[0].id=b.id
  blocks.splice(replace?index:after,replace?1:0,...items)
  opts.onInserted?.()
  return true
}
function putBlock(p,b,next,opts: any = {}){
  if(structureCommand(next.type)&&!canEditStructure(p))return
  if(!canInsertAt(p,b,opts.source)){
    toast(L('请重新选择插入位置','Choose an insertion point again'))
    return
  }
  const tail=opts.followText?block():null
  change(opts.label||title(p),()=>{
    if(!placeBlocks(p.blocks,b,tail?[next,tail]:[next],opts))return
    if(!richTypes.includes(next.type)&&p.blocks.at(-1)===next)p.blocks.push(block())
  },true,p)
  focusBlock(p,tail||next,opts.select?'all':'end')
  return next
}
const chartTypeNames={bar:['条形图','Horizontal bar'],column:['柱状图','Vertical bar'],line:['折线图','Line chart'],donut:['环形图','Donut chart']}
// Search and insertion share the same chart aliases.
const chartTerms={
  bar:['条形图','长条图','横条图','tiaoxingtu','changtiaotu','hengtiaotu','barchart','horizontalbar'],
  column:['柱状图','zhuzhuangtu','zzt','columnchart','verticalbar'],
  line:['折线图','曲线图','zhexiantu','quxiantu','zxt','linechart'],
  donut:['环形图','饼图','圆饼图','huanxingtu','bingtu','yuanbingtu','hxt','donutchart','piechart'],
}
export function chartTypeForQuery(q: any = ''): 'bar'|'column'|'line'|'donut'{
  const raw=String(q||'').normalize('NFKC').toLowerCase().trim()
  const s=commandQuery(raw)
  if(s.length>=2&&!'chart'.startsWith(s)){
    for(const kind of Object.keys(chartTerms) as (keyof typeof chartTerms)[]){
      if(chartTerms[kind].some(term=>term.startsWith(s)))return kind
    }
  }
  if(s.includes('折线')||s.includes('曲线')||/\bline\b/.test(raw))return 'line'
  if(s.includes('环形')||s.includes('饼')||/\b(donut|pie)\b/.test(raw))return 'donut'
  if(s.includes('条形')||s.includes('横')||/\bbar\b/.test(raw))return 'bar'
  return 'column'
}
function chartCategoryColumn(){
  return col('select',L('分类','Category'),undefined,{options:[
    {name:L('分类 A','Category A'),color:'blue'},
    {name:L('分类 B','Category B'),color:'green'},
    {name:L('分类 C','Category C'),color:'orange'},
  ]})
}
export function configureView(db: any, layout: any, name?: any, opts: any = {}){
  const v=newView(layout,name||L(...layouts[layout]))
  if(['board','chart'].includes(layout)){
    let group=db.columns.find(c=>c.type==='status')||db.columns.find(c=>['select','multi','check','relation'].includes(c.type))
    if(!group){group=layout==='chart'?chartCategoryColumn():col('status',L('状态','Status'));db.columns.push(group)}
    v.group=group.id
    if(layout==='board')v.hidden=[group.id]
  }
  if(layout==='chart'){
    v.chart=['bar','column','line','donut'].includes(opts?.chart)?opts.chart:'column'
    const measure=db.columns.find(c=>['number','formula','rollup'].includes(c.type))
    if(measure)v.chartValue=measure.id
  }
  if(['calendar','timeline'].includes(layout)){
    let date=db.columns.find(c=>c.type==='date')
    if(!date){date=col('date',L('日期','Date'));db.columns.push(date)}
    v.date=date.id
  }
  return v
}
function newDatabase(p,b,type,opts: any = {}){
  const layout=type==='database'?'table':type
  let next
  change(title(p),()=>{
    const columns=layout==='chart'
      ?[col('title',L('名称','Name')),chartCategoryColumn(),col('number',L('数值','Value'))]
      :[col('title',L('名称','Name')),col('multi',L('标签','Tags'))]
    if(layout==='board')columns.splice(1,0,col('status',L('状态','Status')))
    next=createDB(S.doc,p,'',columns)
    const db=S.doc.dbs[next.db]
    if(layout==='chart'){
      const kind=['bar','column','line','donut'].includes(opts.chart)?opts.chart:'column'
      next.views=[configureView(db,'chart',L(...chartTypeNames[kind]),{chart:kind}),newView('table',L('数据表','Table'))]
    }else{
      next.views=[configureView(db,layout)]
    }
    placeBlocks(p.blocks,b,[next],opts)
    if(p.blocks.at(-1)===next)p.blocks.push(block())
  },true,p)
  focusBlock(p,next)
}
function linkDatabase(p,b,opts: any = {}){
  const dbs=Object.values(S.doc.dbs).filter(db=>!db.trash&&!trashed(S.doc,S.doc.pages[db.page]))
  modal([modalHead(L('选择数据源','Select a data source')),div('modal-body',dbs.length?dbs.map(db=>item('table',db.title||title(S.doc.pages[db.page]),()=>{
    closeModal()
    const view=clone(sourceBlock(S.doc,db)?.views[0]||newView())
    view.id=uid();putBlock(p,b,block('database','',{db:db.id,linked:true,views:[view]}),opts)
  },title(S.doc.pages[db.page]))):note(L('请先新建一个数据库。','Create a database first.')))],{width:470})
}
const databaseCommand=type=>type==='database'||Object.hasOwn(layouts,type)&&type!=='table'
const structureCommand=type=>databaseCommand(type)||['linked','link','page'].includes(type)
function insertKind(p,b,type,opts: any = {}){
  dismiss()
  if(!blockEditable(p,b)||structureCommand(type)&&!canEditStructure(p))return
  if(databaseCommand(type))return newDatabase(p,b,type,opts)
  if(type==='linked')return linkDatabase(p,b,opts)
  if(type==='link')return S.pickPage(L('链接到页面','Link to page'),target=>putBlock(p,b,block('link','',{page:target.id}),opts),dest=>dest.id!==p.id)
  if(type==='page'){
    if(S.team&&!S.team.canNew(p))return
    const child=newPage('',p.id)
    if(pref.defaultFull)child.full=true
    if(pref.defaultSmall)child.small=true
    change(title(p),()=>{
      S.doc.pages[child.id]=child
      placeBlocks(p.blocks,b,[block('page','',{page:child.id})],opts)
      if(!pref.open.includes(p.id)){pref.open.push(p.id);preferences()}
    },false,p)
    S.navigate(child,{focus:true});return
  }
  if(type==='columns'||type==='columns3'){
    const count=type==='columns3'?3:2
    const group=uid(),created=Array.from({length:count},(_,side)=>block('text','',{columns:group,side}))
    change(title(p),()=>{
      placeBlocks(p.blocks,b,created,opts)
    },true,p)
    focusBlock(p,created[0]);return
  }
  if(type==='bookmark'&&!opts.url){
    return promptText(L('添加网页书签','Add web bookmark'),'',value=>{
      const url=safeURL(value)
      if(url)putBlock(p,b,block('bookmark','',{url,name:new URL(url).hostname}),opts)
    },'https://')
  }
  const next=type==='date'?block('text',dayKey()):block(type,'',type==='table'?simpleData():type==='callout'?{emoji:'💡'}:type==='bookmark'?{url:opts.url,name:new URL(opts.url).hostname}:opts.media?{media:opts.media}:{})
  putBlock(p,b,next,{...opts,followText:type==='divider'||type==='toc'})
  if(mediaTypes.includes(type)&&!opts.media){
    queueMicrotask(()=>{
      const el=element(p,next)
      if(!el)return
      pickBlockMedia(el,p,next)
    })
  }
}
type SlashChoice={
  id:string,icon:string,zh:string,en:string,aliases:string,group:string,
  shortcut?:string,run?:(onInserted:()=>void)=>void
}
const slashShortcuts={h1:'#',h2:'##',h3:'###',todo:'[]',bullet:'-',number:'1.',toggle:'>',quote:'"',callout:'!',divider:'---',code:'```'}
const slashNames={h1:'标题 1',h2:'标题 2',h3:'标题 3',page:'页面'}
const slashGroups={
  suggestions:['建议','Suggestions'],basic:['基本区块','Basic blocks'],database:['数据库','Databases'],
  media:['媒体','Media'],advanced:['高级区块','Advanced blocks'],ai:['AI','AI']
}
const builtins:SlashChoice[]=Object.entries(blockTypes).map(([id,[icon,zh,en,hint,other]])=>{
  const group=(databaseCommand(id)||id==='linked')?'database':
    mediaTypes.includes(id)||id==='bookmark'?'media':['toc','columns','columns3','date','link','code'].includes(id)?'advanced':'basic'
  return {id,icon:id==='page'?'page':icon,zh:slashNames[id]||zh,en,aliases:[zh,hint,other].join(' '),group,shortcut:slashShortcuts[id]}
})
const commandTerm=(text:string)=>text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,'')
// Fold just the characters used by command names. Editor content stays untouched.
const commandChars:Record<string,string>={
  標:'标',題:'题',級:'级',碼:'码',辦:'办',無:'无',摺:'折',疊:'叠',註:'注',簡:'简',單:'单',
  數:'数',據:'据',庫:'库',資:'资',關:'关',聯:'联',圖:'图',條:'条',線:'线',環:'环',餅:'饼',
  狀:'状',長:'长',橫:'横',圓:'圆',視:'视',頻:'频',訊:'讯',書:'书',籤:'签',簽:'签',網:'网',
  連:'连',結:'结',鏈:'链',錄:'录',兩:'两',欄:'栏',頁:'页',時:'时',間:'间',畫:'画',曆:'历',
  會:'会',議:'议',總:'总',寫:'写',區:'区',塊:'块',員:'员',記:'记',內:'内',學:'学',話:'话',
}
function commandQuery(text:string){
  return commandTerm(text).normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[\u3400-\u9fff]/g,ch=>commandChars[ch]||ch)
}
// Prefix-only readings let a slash menu stay open while the word is typed.
// Keys refer to existing choices, including any permitted team-only actions.
const commandPrefixes:Record<string,string[]>={
  text:['wenben','wb','duanluo','dl','plainparagraph'],
  h1:['biaoti1','bt1','yijibiaoti','yjbt','dabiaoti'],
  h2:['biaoti2','bt2','erjibiaoti','ejbt','zhongbiaoti'],
  h3:['biaoti3','bt3','sanjibiaoti','sjbt','xiaobiaoti'],
  page:['yemian','ym','ziyemian','zym'],todo:['daibanliebiao','db','renwu','todolist'],
  bullet:['wuxuliebiao','wxlb'],number:['youxuliebiao','yxlb'],
  toggle:['zhedieliebiao','zd'],quote:['yinyong','yy'],callout:['biaozhu','bz'],
  divider:['fengexian','fgx'],table:['biaoge','bg','jiandanbiaoge','jdbg'],
  database:['资料库','shujuku','sjk','ziliaoku','zlk'],linked:['guanlianshujuku','gl','linkeddatabase'],
  board:['kanban','kb'],gallery:['hualang','hl'],list:['liebiao','lb'],
  calendar:['rili','rl'],timeline:['shijianxian','sjx'],form:['biaodan','bd'],
  chart:['tubiao','tb',...Object.values(chartTerms).flat()],
  image:['tupian','tp'],video:['影片','视讯','shipin','sp','yingpian'],audio:['音讯','yinpin','yp'],
  file:['wenjian','wj','fujian'],bookmark:['shuqian','sq','wangyeshuqian'],
  code:['程式码','daima','dm','chengshima'],link:['连结','lianjie','lj'],toc:['mulu','ml'],
  columns:['fenlan','fl','lianglan','ll'],columns3:['fenlan','fl','sanlan','sl'],
  date:['riqi','rq','jintian','jt'],equation:['gongshi','gs','hangneigongshi'],
  ai:['xiezuo','xz'],summarize:['zongjie','zj','zhaiyao','zy'],meeting:['huiyi','hy','suji'],
  todos:['tiqudaiban'],block:['zidingyi'],agent:['daili','zhushou'],build:['jianku'],
}
const recentCommands:string[]=[] // Only command names, scoped to this tab.
// Undo can replace the page and block objects. Remember only their IDs.
const literalSlashes=new Set<string>()
const slashKey=(p,b)=>p.id+'\0'+b.id
function markLiteralSlash(p,b){
  const key=slashKey(p,b)
  literalSlashes.delete(key)
  if(literalSlashes.size>=512)literalSlashes.delete(literalSlashes.values().next().value)
  literalSlashes.add(key)
}
function isLiteralSlash(e,p,b,text){
  if(!literalSlashes.size)return false
  const key=slashKey(p,b)
  if(!literalSlashes.has(key))return false
  // Backspacing a query to "/" retains the literal. Replacing the whole
  // selection with a fresh slash starts another command.
  const fresh=text.length===1&&e.data===text&&(e.type==='compositionend'||e.inputType?.startsWith('insert'))
  if(/^[/／]/.test(text)&&!fresh)return true
  literalSlashes.delete(key)
  return false
}
function rememberCommand(id:string){
  const at=recentCommands.indexOf(id)
  if(at>=0)recentCommands.splice(at,1)
  recentCommands.unshift(id)
  recentCommands.length=Math.min(recentCommands.length,4)
}
export function slashChoices(filter:string,extras:SlashChoice[]=[],allowStructure=true,recent:string[]=[]){
  const choices=[...builtins,...extras].filter(c=>allowStructure||!structureCommand(c.id))
  const q=commandQuery(filter)
  if(q){
    const rank=(c:SlashChoice)=>{
      if(q==='ai')return c.group==='ai'?(c.id==='ai'?0:1):4
      const names=[c.id,c.zh,c.en,c.shortcut||''].map(commandTerm)
      if(names.includes(q))return 0
      if(names.some(name=>name.startsWith(q)))return 1
      if(names.some(name=>name.includes(q)))return 2
      // Spaces separate independent aliases. Never match the end of one
      // alias plus the beginning of the next (e.g. "donut pie" matching "tp").
      if(c.aliases.split(/\s+/).some(word=>commandTerm(word).includes(q)))return 3
      return commandPrefixes[c.id]?.some(word=>word.startsWith(q))?3:4
    }
    const rows=choices.map(c=>({c,rank:rank(c)})).filter(row=>row.rank<4)
      .sort((a,b)=>a.rank-b.rank).map(row=>row.c)
    return rows.length?[{group:'matches',rows}]:[]
  }
  const lookup=new Map(choices.map(c=>[c.id,c]))
  const suggested:SlashChoice[]=[]
  for(const id of new Set([...recent,'meeting','bookmark','h2','page','todo','table','bullet'])){
    const c=lookup.get(id)
    if(c)suggested.push(c)
    if(suggested.length===4)break
  }
  return Object.keys(slashGroups).map(group=>({
    group,rows:group==='suggestions'?suggested:choices.filter(c=>c.group===group)
  })).filter(g=>g.rows.length)
}
export function bindCommandSearch(field:HTMLInputElement,update:(text:string)=>void,keyboard:(e:KeyboardEvent)=>boolean){
  field.addEventListener('input',e=>{if(!(e as InputEvent).isComposing)update(field.value)})
  field.addEventListener('compositionend',()=>update(field.value))
  // A false return means the editor did not handle the key. An onkeydown
  // property would also cancel native typing, editing and clipboard shortcuts.
  field.addEventListener('keydown',keyboard)
}
// The accepting key can still be held when focus enters a new block or
// dialog. Ignore only its auto-repeat. Release on keyup, focus loss or
// a new press if the platform missed keyup during a focus transition.
function guardSlashAccept(key:string){
  const clear=()=>{
    window.removeEventListener('keydown',guard,true)
    window.removeEventListener('keyup',release,true)
    window.removeEventListener('blur',clear)
  }
  const release=(e:KeyboardEvent)=>{if(e.key===key)clear()}
  const guard=(e:KeyboardEvent)=>{
    if(e.key!==key)return
    if(!e.repeat)return clear()
    if(!e.isComposing&&e.keyCode!==229&&!isComposingInput(e.target))stop(e)
  }
  window.addEventListener('keydown',guard,true)
  window.addEventListener('keyup',release,true)
  window.addEventListener('blur',clear)
}
function slashAnchor(el){
  const text=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode()
  if(!text?.textContent)return
  // Anchor the menu to the slash, not to the width of a full paragraph.
  const range=document.createRange()
  range.setStart(text,0)
  range.setEnd(text,1)
  const rect=range.getBoundingClientRect()
  if(rect.height)return rect
}
function slashMenu(p,b,target,filter='',fromTyping=false){
  if(fromTyping&&slash?.el===target&&slash.update&&slash.box.isConnected){
    slash.update(filter)
    return
  }
  const lookup=fromTyping?null:input('',L('输入以搜索','Type to search'),null,{autocomplete:'off'})
  const field=lookup||target
  const extras=(S.team?.slash(p,b,fromTyping)??[]).filter(c=>c.id!=='equation'||richTypes.includes(b.type)&&b.type!=='code')
  const choices=value=>slashChoices(value,extras,canEditStructure(p),recentCommands)
  const list=h('div',{id:'block-choices',class:'slash-items',role:'listbox','aria-label':L('插入区块','Insert block')})
  const close=()=>{
    dismiss('escape')
    if(fromTyping&&target.isConnected)target.focus({preventScroll:true})
  }
  const footer=btn(null,[span('',L('关闭菜单','Close menu')),grow(),span('slash-key','esc')],close,'slash-close')
  let box,query=filter,buttons=[],active=null
  const fade=()=>list.classList.toggle('has-more',list.scrollTop+list.clientHeight+1<list.scrollHeight)
  const sizeWatch=typeof ResizeObserver==='function'?new ResizeObserver(fade):null
  list.onscroll=fade
  function activate(node,scroll=false){
    if(!node||node===active)return
    active?.classList.remove('current')
    active?.setAttribute('aria-selected','false')
    active=node
    active.classList.add('current')
    active.setAttribute('aria-selected','true')
    field.setAttribute('aria-activedescendant',active.id)
    if(scroll)active.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  // A command belongs to one block. Retiring menus can outlive that block,
  // and pressing a navigation key can leave the query before the next input.
  const live=()=>box&&box===document.querySelector('#pop > .slash-menu')
  const leftQuery=()=>fromTyping&&document.activeElement===target&&
    (!getSelection()?.isCollapsed||offsetOf(target)!==target.textContent.length)
  function checkSelection(){
    if(live()&&!isComposingInput(target)&&leftQuery())dismiss()
  }
  function checkFocus(e){
    if(live()&&!target.contains(e.target)&&!box.contains(e.target))dismiss()
  }
  function execute(c:SlashChoice,chosen:HTMLElement){
    if(!live()||!list.contains(chosen)||isComposingInput(field))return
    dismiss()
    if(!target.isConnected||!blockEditable(p,b)||leftQuery())return
    if(fromTyping&&(!/^[\/／]/.test(target.textContent)||target.textContent.slice(1)!==query))return
    if(fromTyping)markLiteralSlash(p,b)
    // A picker can be cancelled or its source can become stale. Only a
    // successful insertion should displace one of the four recent choices.
    const onInserted=()=>{
      if(fromTyping)literalSlashes.delete(slashKey(p,b))
      rememberCommand(c.id)
    }
    if(c.run)return c.run(onInserted)
    const opts:any={replace:fromTyping,below:!fromTyping&&!!plain(b.html),onInserted}
    if(fromTyping)opts.source={type:b.type,html:b.html}
    if(c.id==='chart')opts.chart=chartTypeForQuery(query)
    insertKind(p,b,c.id,opts)
  }
  function populate(groups){
    const nodes=document.createDocumentFragment()
    // The current block format supports one level of columns. State the
    // destination before the user chooses a layout inside a tree or grid.
    const destination=groups.some(g=>g.rows.some(c=>c.id==='columns'||c.id==='columns3'))
      ?columnPlacement(p.blocks,b):null
    const locationHint=!destination?'':destination.kind==='columns'
      ?L('在当前分栏下方','Below these columns')
      :destination.kind==='tree'?L('在整组内容下方','Below this group'):L('在当前块下方','Below this block')
    buttons=[]
    active=null
    field.removeAttribute('aria-activedescendant')
    for(const {group,rows} of groups){
      const title=group==='matches'?'':L(...slashGroups[group])
      const section=h('div',{class:'slash-group',role:'group','data-group':group,'aria-label':title||null})
      if(title)section.append(label(title))
      for(const c of rows){
        const name=c.id==='meeting'&&group==='suggestions'?L('速记员','Meeting notes'):L(c.zh,c.en)
        const glyph=icon(c.icon,18)
        glyph.classList.add('block-type-icon')
        const where=locationHint&&(c.id==='columns'||c.id==='columns3')?span('slash-location truncate',locationHint):null
        const suffix=where||(c.shortcut?span('slash-key',c.shortcut):null)
        const choice=item(glyph,name,(_e,node)=>execute(c,node),suffix,'slash-item keep')
        choice.dataset.command=c.id
        choice.id='block-choice-'+buttons.length
        if(where){
          where.id=choice.id+'-destination'
          choice.setAttribute('aria-describedby',where.id)
        }
        choice.setAttribute('role','option')
        choice.setAttribute('aria-selected','false')
        choice.tabIndex=-1
        buttons.push(choice)
        section.append(choice)
      }
      nodes.append(section)
    }
    if(!buttons.length)nodes.append(div('slash-empty',L('没有匹配的区块','No matching blocks')))
    list.replaceChildren(nodes)
    list.scrollTop=0
    activate(buttons[0])
  }
  function hint(){
    if(fromTyping&&!query&&/^[\/／]$/.test(target.textContent))target.dataset.slashHint=L('输入以搜索','Type to search')
    else delete target.dataset.slashHint
  }
  function update(value){
    if(value===query){hint();return}
    query=value
    const groups=choices(value)
    if(!groups.length&&fromTyping){dismiss();return}
    hint()
    populate(groups)
    box.reposition()
    fade()
  }
  function keyboard(e){
    if(!live()||e.isComposing||e.keyCode===229)return false
    if(leftQuery()){dismiss();return false}
    if(e.key==='Escape'){stop(e);close();return true}
    if(!buttons.length)return false
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      stop(e)
      const next=(buttons.indexOf(active)+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length
      activate(buttons[next],true)
    }else if(e.key==='Enter'||e.key==='Tab'&&fromTyping&&!e.shiftKey){
      stop(e)
      // An IME commit or the key that opened the menu can still repeat.
      if(!e.repeat&&active){
        guardSlashAccept(e.key)
        active.click()
      }
    }else return false
    return true
  }
  const initial=choices(query)
  if(!initial.length&&fromTyping){dismiss();return}
  const nodes=[]
  if(lookup){
    nodes.push(div('slash-search',icon('search',17),lookup))
    bindCommandSearch(lookup,update,keyboard)
  }
  nodes.push(list,footer)
  list.onpointermove=e=>{
    if(e.pointerType!=='touch')activate(e.target.closest('.slash-item'))
  }
  // Keep the original range and input focus when a mouse chooses a row.
  for(const el of [list,footer])el.onmousedown=e=>{if(e.target.closest('button'))e.preventDefault()}
  populate(initial)
  box=pop(target,nodes,{sheet:!fromTyping,cls:'slash-menu',width:326,focus:lookup,arrows:false,
    vertical:true,minVertical:fromTyping?126:170,anchorRect:fromTyping?()=>slashAnchor(target):undefined,
    close:reason=>{
      if(reason==='escape'&&(fromTyping||/^[\/／]/.test(plain(b.html))))markLiteralSlash(p,b)
      document.removeEventListener('focusin',checkFocus,true)
      document.removeEventListener('selectionchange',checkSelection)
      sizeWatch?.disconnect()
      delete target.dataset.slashHint
      field.removeAttribute('aria-activedescendant')
      field.removeAttribute('aria-controls')
      if(slash?.box===box)slash=null
    }})
  document.addEventListener('focusin',checkFocus,true)
  if(fromTyping)document.addEventListener('selectionchange',checkSelection)
  sizeWatch?.observe(list)
  fade()
  box.setAttribute('aria-label',L('插入区块','Insert block'))
  field.setAttribute('aria-controls',list.id)
  if(active)field.setAttribute('aria-activedescendant',active.id)
  hint()
  if(fromTyping)slash={el:target,box,keyboard,update}
}
function mention(p,b,el,match){
  const q=match[1].toLowerCase()
  const targets=pages(S.doc).filter(t=>t.id!==p.id&&title(t).toLowerCase().includes(q)).slice(0,16)
  const extra=S.team?.mentionItems(p,q,who=>{
    if(!el.isConnected||!range.startContainer.isConnected)return
    el.focus()
    if(who.id){
      wrapRange(el,range,'span',{'data-person':who.id,class:'bl-user-mention',contenteditable:'false'},'@'+who.name)
      document.execCommand('insertText',false,' ')
    }else{
      restoreRange(range)
      document.execCommand('delete')
      who.run()
    }
  })||[]
  if(!targets.length&&!extra.length){dismiss();return}
  const range=saveRange()
  if(!range||range.startContainer.nodeType!==3||range.startOffset<match[0].length)return
  range.setStart(range.startContainer,range.startOffset-match[0].length)
  const list=targets.map(dest=>item(pageIcon(dest),title(dest),()=>{
    el.focus()
    wrapRange(el,range,'a',{href:locationFor(dest),'data-ref':dest.id,class:'mention'},title(dest))
    document.execCommand('insertText',false,' ')
  }))
  const box=pop(pos(range),[extra,targets.length?label(L('提及页面','Mention a page')):null,list],{width:310,close:()=>{slash=null},arrows:false})
  $('.item',box)?.classList.add('current');slash={el,box}
}
function commandKeys(e,el){
  if(!slash||slash.el!==el||!hasPop())return false
  if(slash.keyboard)return slash.keyboard(e)
  const items=$$('.item',slash.box),chosen=$('.current',slash.box)||items[0]
  if(['ArrowDown','ArrowUp'].includes(e.key)){
    stop(e);const i=items.indexOf(chosen)
    chosen?.classList.remove('current')
    const next=items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length]
    next?.classList.add('current');next?.scrollIntoView({block:'nearest'})
  }else if(['Enter','Tab'].includes(e.key)&&chosen){stop(e);chosen.click()}
  else if(e.key==='Escape'){stop(e);dismiss('escape')}
  else return false
  return true
}
// Some IMEs and accessibility tools commit an entire line as a single input.
export function singleHeading(text){
  const match=typeof text==='string'&&/^(#{1,3})[ \t]+(\S[^\n\r]*)$/.exec(text)
  return match?{type:'h'+match[1].length,title:match[2]}:null
}
function editInput(e,p,b,el){
  if(el.dataset.slashHint)delete el.dataset.slashHint
  const marks=typingMarks(el)
  const html=cleanHTML(el.innerHTML)
  const heading=!e.isComposing&&e.inputType==='insertText'&&b.type==='text'&&!b.html&&
    e.data===el.textContent&&!el.children.length&&singleHeading(e.data)
  if(heading){
    change(title(p),()=>{b.type=heading.type;b.html=textHTML(heading.title)},true,p,'','page')
    focusBlock(p,b)
    return
  }
  if(e.type!=='compositionend'||html!==b.html)typing(p,b.id,()=>{
    if(p.notionLayout&&b.type==='text'&&!b.mediaCaption){
      const prior=p.blocks[p.blocks.indexOf(b)-1]
      if(importedCaption(prior,b)==='paragraph'){
        prior.caption=''
        b.mediaCaption=true
      }
    }
    b.html=html
  },'page',marks)
  // A late IME commit still updates its original block, never the new menu.
  if(e.isComposing||b.type==='code'||e.type==='compositionend'&&el!==document.activeElement)return
  if(S.team?.onText(p,b,el))return
  const text=el.textContent||'',at=offsetOf(el)
  if(!isLiteralSlash(e,p,b,text)&&at===text.length&&/^[/／][^/／\n]{0,25}$/.test(text)){
    slashMenu(p,b,el,text.slice(1),true)
    return
  }
  const match=text.slice(0,at).match(/[@＠]([^@＠\s]{0,36})$/)
  if(match){mention(p,b,el,match);return}
  if(slash?.el===el)dismiss()
  if(at===text.length&&b.type==='text'&&['---','```'].includes(text)){
    e?.preventDefault?.()
    insertKind(p,b,text==='---'?'divider':'code',{replace:true})
    return
  }
  if(at===text.length&&e.inputType==='insertText'&&/[*~`]$/.test(text)&&getSelection()?.anchorNode?.nodeType===3){
    const token=text.match(/(\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|`([^`\n]+)`|(?<!\*)\*([^*\s](?:[^*\n]*[^*\s])?)\*)$/)
    if(token){
      const r=saveRange()
      if(r&&r.startOffset>=token[0].length){
        const tag=token[2]?'strong':token[3]?'s':token[4]?'code':'em'
        r.setStart(r.startContainer,r.startOffset-token[0].length)
        wrapRange(el,r,tag,{},token[2]||token[3]||token[4]||token[5])
      }
    }
  }
}
function indentBlocks(p,b,direction){
  if(!canEditBlockTree(p,[b]))return
  const run=subtree(p,b)
  change(title(p),()=>indentTrees(p.blocks,run,direction),true,p)
  focusBlock(p,b)
}
function neighbor(p,b,direction){
  let i=p.blocks.indexOf(b)+direction
  while(i>=0&&i<p.blocks.length){
    const next=p.blocks[i]
    if(element(p,next)&&richTypes.includes(next.type))return next
    i+=direction
  }
}
function blockKey(e,p,b,el){
  if(S.team?.onKey(e,p,b,el))return
  if(e.isComposing||e.keyCode===229||p.locked||commandKeys(e,el))return
  const key=e.key,mod=e.metaKey||e.ctrlKey,selection=getSelection()
  const index=p.blocks.indexOf(b),offset=offsetOf(el),text=el.textContent||''
  const collapsed=selection.isCollapsed
  if(mod&&!e.altKey){
    const lower=key.toLowerCase()
    if(lower==='a'&&!collapsed&&selection.toString()===text&&text){
      stop(e);S.selectBlocks(p,p.blocks[0],p.blocks.at(-1));return
    }
    if(lower==='d'){stop(e);duplicateBlock(p,b);return}
    if(lower==='k'&&!collapsed){stop(e);linkPrompt(el,saveRange());return}
    if(lower==='e'&&!collapsed){stop(e);wrapRange(el,saveRange(),'code');return}
    if(lower==='s'&&e.shiftKey){stop(e);document.execCommand('strikeThrough');return}
    if(key==='Enter'&&['todo','toggle'].includes(b.type)){
      stop(e)
      if(b.type==='toggle')markClosed(p,b)
      else change(title(p),()=>b.checked=!b.checked,true,p)
      focusBlock(p,b,offset);return
    }
    if(e.shiftKey&&['ArrowUp','ArrowDown'].includes(key)){
      stop(e)
      let moved=false
      change(title(p),()=>{moved=shiftBlockSubtree(p.blocks,index,key==='ArrowUp'?-1:1)},true,p)
      if(moved)focusBlock(p,b,offset)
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
  if(key===' '&&b.type==='text'&&collapsed&&offset===text.length){
    const kind=({'#':'h1','##':'h2','###':'h3','-':'bullet','*':'bullet','+':'bullet','1.':'number','1)':'number','[]':'todo','[ ]':'todo','[x]':'todo','[X]':'todo','>':'toggle','"':'quote','|':'quote','！':'callout','!':'callout'})[text]
    if(typeof kind==='string'){
      stop(e);change(title(p),()=>{b.type=kind;b.html='';if(kind==='todo')b.checked=text==='[x]'||text==='[X]';if(kind==='callout'&&!b.emoji)b.emoji='💡'},true,p);focusBlock(p,b);return
    }
  }
  if(key==='Tab'){
    stop(e)
    if(b.type==='code')document.execCommand('insertText',false,'  ')
    else indentBlocks(p,b,e.shiftKey?-1:1)
    return
  }
  if(key==='Enter'){
    stop(e)
    if(e.shiftKey||b.type==='code'&&!mod){document.execCommand('insertLineBreak');return}
    if(!text&&((b.depth||0)>0||[...lists,'quote','toggle','callout'].includes(b.type))){
      if(b.depth)indentBlocks(p,b,-1)
      else asType(p,b,'text')
      return
    }
    const [before,after]=splitAt(el)
    const nested=b.type==='toggle'&&!b.closed&&(b.depth||0)<8
    const next=block(lists.includes(b.type)?b.type:'text','',{html:after,depth:(b.depth||0)+Number(nested)})
    if(b.columns){next.columns=b.columns;next.side=b.side}
    const at=b.type==='toggle'&&b.closed?index+subtree(p,b).length:index+1
    change(title(p),()=>{
      b.html=before
      if(!before&&after&&/^h[123]$/.test(b.type)){next.type=b.type;b.type='text'}
      p.blocks.splice(at,0,next)
    },true,p)
    focusBlock(p,next,0);return
  }
  if(key==='Backspace'&&collapsed&&offset===0&&!mod&&!e.altKey){
    if(el.innerHTML.includes('<br>')&&text.length&&selection.anchorNode!==el.firstChild&&selection.anchorNode!==el)return
    stop(e)
    if(b.type!=='text'){asType(p,b,'text');return}
    if(b.depth){indentBlocks(p,b,-1);return}
    const prev=p.blocks[index-1]
    if(prev&&canMergeBlocks(prev,b,richTypes)&&element(p,prev)){
      const old=plain(prev.html).length
      change(title(p),()=>{prev.html+=b.html;p.blocks.splice(index,1);normalizeColumnGroups(p.blocks)},true,p)
      focusBlock(p,prev,old)
    }else if(prev&&!text&&blockSubtreeEnd(p.blocks,index)===index+1&&(!b.columns||p.blocks.some(x=>x!==b&&x.columns===b.columns&&(x.side||0)===(b.side||0)))){removeBlock(p,b)}
    else if(!prev)caret($('[data-doc="'+p.id+'"] .page-title'))
    return
  }
  if(key==='Delete'&&collapsed&&offset===text.length&&!mod){
    const next=p.blocks[index+1]
    if(next&&canMergeBlocks(b,next,richTypes)&&element(p,next)){
      stop(e)
      change(title(p),()=>{
        if(next.type==='toggle'&&next.closed){
          for(const child of subtree(p,next).slice(1))child.depth=Math.max(0,(child.depth||0)-1)
        }
        b.html+=next.html
        p.blocks.splice(index+1,1)
        normalizeColumnGroups(p.blocks)
      },true,p)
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
  if(key==='Escape'){stop(e);S.selectBlocks(p,b)}
}
function pasteBlock(e,p,b,el){
  if(p.locked)return
  stop(e)
  const clip=e.clipboardData
  if(clip.files?.length){insertMedia(p,p.blocks.indexOf(b),[...clip.files]);return}
  const markdown=clip.getData('text/markdown')
  const text=clip.getData('text/plain')||markdown||'',pastedHTML=clip.getData('text/html')
  const html=/data-bl-private=/i.test(pastedHTML)?copiedHTML(pastedHTML,true):pastedHTML
  if(b.type==='code'){document.execCommand('insertText',false,text);return}
  const copied=readBlockClipboard(clip,p)
  if(copied){
    const [before,after]=splitAt(el)
    const toggle=b.type==='toggle'
    const base=(b.depth||0)+Number(toggle&&!b.closed)
    // A protected reference must stay with its original block ID on save.
    const retained=!toggle&&!before&&after?after:before
    const markers=html=>html?.match(/data-bl-private=/gi)?.length||0
    if(markers(b.html)!==markers(retained))return toast(L('请在受保护的引用后粘贴','Paste after the protected reference'))
    const leafEmpty=!toggle&&b.type==='text'&&!before&&!after&&subtree(p,b).length===1
    const keepGrid=leafEmpty&&!b.columns&&base===0
    for(const x of copied){
      if(!keepGrid){delete x.columns;delete x.side;delete x.columnRatio;delete x.columnCount}
      x.depth=clamp(base+(x.depth||0),0,8)
      if(b.columns){x.columns=b.columns;x.side=b.side}
    }
    const tail=after?block('text','',{html:after,depth:base,...(b.columns?{columns:b.columns,side:b.side}:{})}):null
    change(title(p),()=>{
      const idx=p.blocks.indexOf(b)
      if(idx<0)return
      if(leafEmpty){
        p.blocks.splice(idx,1,...copied)
      }else if(toggle){
        b.html=before
        const at=b.closed?idx+subtree(p,b).length:idx+1
        p.blocks.splice(at,0,...copied,...(tail?[tail]:[]))
      }else if(!before&&after){
        b.html=after
        p.blocks.splice(idx,0,...copied)
      }else{
        b.html=before
        const at=idx+subtree(p,b).length
        p.blocks.splice(at,0,...copied,...(tail?[tail]:[]))
      }
      normalizeColumnGroups(p.blocks)
    },true,p)
    const last=tail||copied.at(-1)
    if(last)focusBlock(p,last,richTypes.includes(last.type)?(tail?0:'end'):0)
    return
  }
  let pastedTable
  if(!el.textContent&&text.includes('\t')&&(text.includes('\n')||/<table[\s>]/i.test(html))){
    try{
      const cells=parseDelimited(text,'\t').map(r=>r.map(textHTML))
      const n=cells.reduce((max,r)=>Math.max(max,r.length),0)
      if(n>1&&cells.length){
        for(const r of cells)while(r.length<n)r.push('')
        pastedTable=block('table','',{cells,widths:Array(n).fill(clamp(Math.floor(690/n),120,260)),header:true})
        if(b.type!=='toggle'){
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
      change(title(p),()=>{b.type=heading.type;b.html=inlineMarkdown(heading.title)},true,p,'','page')
      focusBlock(p,b)
    }else if(html){insertRich(html);if(S.team&&html.includes('data-bl-equation'))S.team.paintMath(el)}
    else if(!el.textContent&&/^(#{1,3} |[-*] |>\s|```|!\[[^\]]*\]\(https:\/\/)/.test(text)){
      const entries=parseMarkdown(text)
      if(entries[0])putBlock(p,b,entries[0],{replace:true})
    }else document.execCommand('insertText',false,text)
    return
  }
  const [before,after]=splitAt(el)
  const parsed=pastedTable?[pastedTable]:parseMarkdown(markdown||text,markdown?'markdown':'paste')
  if(!parsed.length)return
  const blocks=splicePastedBlocks(b,before,after,parsed,richTypes)
  change(title(p),()=>{
    const idx=p.blocks.indexOf(b)
    if(b.type==='toggle'&&b.closed&&blocks.length>1){
      const runLen=subtree(p,b).length
      p.blocks=p.blocks.slice(0,idx).concat(blocks[0],p.blocks.slice(idx+1,idx+runLen),blocks.slice(1),p.blocks.slice(idx+runLen))
    }else{
      p.blocks=p.blocks.slice(0,idx).concat(blocks,p.blocks.slice(idx+1))
    }
  },true,p)
  const last=blocks.at(-1)
  const at=after?Math.max(0,plain(last.html).length-plain(after).length):'end'
  focusBlock(p,last,richTypes.includes(last.type)?at:0)
}
function editable(p,b,first=false){
  const placeholder=placeholders[b.type]?L(...placeholders[b.type]):L('输入「/」使用命令','Type ‘/’ for commands')
  const el=fillRich(h('div',{class:'rich'+(first?' first':'')+(b.checked&&b.type==='todo'?' done':''),
    contenteditable:!p.locked,role:'textbox','aria-multiline':'true','aria-label':placeholder,
    'data-placeholder':p.locked?'':placeholder,spellcheck:b.type!=='code',dir:'auto',
    oncompositionstart:()=>{delete el.dataset.slashHint},
    oninput:e=>editInput(e,p,b,el),oncompositionend:e=>{if(el.isConnected)editInput(e,p,b,el)},
    onkeydown:e=>blockKey(e,p,b,el),onpaste:e=>pasteBlock(e,p,b,el),onblur:()=>{if(!el.textContent&&el.innerHTML==='<br>')el.replaceChildren()}
  }),b.html)
  return el
}
// A reading override belongs to this block instance, outside snapshots, undo
// and saves. Different pages may legitimately contain the same block ID.
const readingToggles=new WeakMap<object,boolean>()
const readingOnly=p=>p.locked||S.team&&!S.team.canEdit(p)
function toggleClosed(p,b){
  if(S.team?.commentReveals?.has(b))return false
  if(readingOnly(p))return readingToggles.get(b)??!!b.closed
  readingToggles.delete(b)
  return !!b.closed
}
function markClosed(p,b,trigger?: HTMLElement){
  if(trigger&&!trigger.isConnected||S.doc.pages[p.id]!==p||!p.blocks.includes(b)||S.team&&S.team.role(p)<1)return
  const host=trigger?.closest('#peek,#scroll')||document
  const refocus=(readingOnly(p)||S.team?.commentReveals?.has(b))&&trigger===document.activeElement
  const opened=toggleClosed(p,b)
  if(S.team?.commentReveals?.delete(b)){
    S.render()
    S.team.repaintQuotes?.()
  }else if(readingOnly(p)){
    readingToggles.set(b,!opened)
    S.render()
  }else change(title(p),()=>b.closed=!opened,true,p)
  const marker=$('[data-doc="'+CSS.escape(p.id)+'"] .block[data-bid="'+CSS.escape(b.id)+'"] .toggle-marker',host)
  if(refocus&&document.activeElement===document.body&&S.doc.pages[p.id]===p&&(!S.team||S.team.role(p)>=1))
    marker?.focus({preventScroll:true})
  const svg=marker?.querySelector('svg')
  if(svg)animateUI(svg,[{rotate:opened?'-90deg':'90deg'},{rotate:'0deg'}],170)
}
function renderRich(p,b,i,num){
  const el=editable(p,b,!i&&p.blocks.length===1)
  if(b.type==='todo'){
    const box=checkbox(b.checked,yes=>{if(p.locked)return;change(title(p),()=>{b.checked=yes;el.classList.toggle('done',yes)},false,p)},L('完成待办','Complete to-do'))
    box.disabled=!!p.locked
    return div('rich-wrap',span('marker',box),el)
  }
  if(b.type==='bullet')return div('rich-wrap',span('marker bullet-marker',icon(['bullet','bulletRing','bulletSquare'][(b.depth||0)%3],16)),el)
  if(b.type==='number')return div('rich-wrap',span('marker number-marker',num+'.'),el)
  if(b.type==='toggle'){
    const closed=toggleClosed(p,b)
    const marker=btn(closed?'right':'down',null,(_,t)=>markClosed(p,b,t),'marker toggle-marker',L('折叠或展开','Toggle'),15)
    marker.setAttribute('aria-expanded',String(!closed))
    return div('rich-wrap',marker,el)
  }
  if(b.type==='callout')return div('callout-wrap',btn(null,b.emoji==='✦'&&(b.aiSpec||b.agentId)?icon('sparkles',18):b.emoji||icon('bulb',18),(e,t)=>{if(!p.locked)emojiPicker(t,x=>change(title(p),()=>b.emoji=x,true,p))},'callout-icon'),el)
  if(b.type==='code'){
    const lang=btn(null,[span('truncate',b.language||'Plain text'),icon('down',12)],(e,t)=>!p.locked&&pop(t,['Plain text','JavaScript','TypeScript','Python','SQL','Shell','JSON','HTML','CSS','Go','Java','C','C++','Rust','Markdown','Formula'].map(name=>item('code',name,()=>change(title(p),()=>b.language=name,true,p)))), 'btn small subtle code-lang')
    const wrapBtn=btn('wrap',L('换行','Wrap'),()=>{if(!p.locked)change(title(p),()=>b.noWrap=!b.noWrap,true,p)},'btn small subtle'+(b.noWrap?'':' active'))
    wrapBtn.setAttribute('aria-pressed',String(!b.noWrap))
    const copyBtn=btn('duplicate',L('复制','Copy'),(_e,t)=>{copyText(plain(b.html));flashCopied(t)},'btn small subtle code-copy')
    return div('code-block',div('code-head',lang,grow(),wrapBtn,copyBtn),div(b.noWrap?'raw-code':'',el))
  }
  return el
}
function dragBlock(p,b,el,grip){
  if(grip){
    grip.draggable=true
    touchMove(grip,el,'block',()=>{dismiss();S.drag={type:'block',page:p.id,id:b.id}},()=>S.drag=null,'.block[data-bid]',t=>blockMenu(p,b,t))
    grip.ondragstart=e=>{
      e.stopPropagation();dismiss()
      const drag=S.drag={type:'block',page:p.id,id:b.id}
      e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',plain(b.html)||b.type)
      e.dataTransfer.setDragImage(el,12,10)
      requestAnimationFrame(()=>{if(S.drag===drag&&el.isConnected)el.classList.add('drag-source')})
    }
    grip.ondragend=()=>{
      S.drag=null;el.classList.remove('drag-source')
      $$('.drop-before,.drop-after,.drop-left,.drop-right').forEach(n=>n.classList.remove('drop-before','drop-after','drop-left','drop-right'))
    }
  }
  if(p.database)return
  const clear=()=>markEdge(el)
  el.ondragover=e=>{
    const file=e.dataTransfer.types.includes('Files')
    if(!file&&(S.drag?.type!=='block'||S.drag.page!==p.id||S.drag.id===b.id))return
    stop(e)
    const r=pos(el)
    const side=!file&&!b.columns&&b.type!=='database'&&(e.clientX<r.left+26?'left':e.clientX>r.right-30?'right':'')
    markEdge(el,side||(e.clientY<r.top+r.height/2?'before':'after'))
    e.dataTransfer.dropEffect=file?'copy':'move'
  }
  el.ondragleave=e=>{if(!el.contains(e.relatedTarget))clear()}
  el.ondrop=e=>{
    const before=el.classList.contains('drop-before'),side=el.classList.contains('drop-left')?'left':el.classList.contains('drop-right')?'right':''
    clear()
    if(e.dataTransfer?.files.length){
      stop(e);insertMedia(p,p.blocks.indexOf(b),[...e.dataTransfer.files],{before});return
    }
    if(S.drag?.type!=='block'||p.id!==S.drag.page)return
    stop(e)
    const source=byId(p,S.drag.id);S.drag=null
    if(!source||!blockEditable(p,b))return
    const items=subtree(p,source)
    if(items.includes(b))return
    const shift=(b.depth||0)-(source.depth||0)
    if(items.some(x=>(x.depth||0)+shift>8)){
      toast(L('此处缩进过深，已保留原位置','Too deeply nested. Blocks left in place.'))
      return
    }
    change(title(p),()=>{
      const ratios=new Map<string,number>()
      for(const x of p.blocks)if(x.columns&&Number.isFinite(x.columnRatio)&&!ratios.has(x.columns))ratios.set(x.columns,x.columnRatio)
      p.blocks.splice(p.blocks.indexOf(source),items.length)
      const targetRun=subtree(p,b)
      const group=side?uid():b.columns
      if(side){
        for(const t of targetRun){t.columns=group;t.side=side==='left'?1:0}
      }
      for(const x of items){
        x.depth=(x.depth||0)+shift
        delete x.columnRatio
        if(group){x.columns=group;x.side=side?1-b.side:b.side}
        else{delete x.columns;delete x.side}
      }
      const targetIdx=p.blocks.indexOf(b)
      const insertAt=side
        ?(side==='right'?targetIdx+targetRun.length:targetIdx)
        :(before?targetIdx:targetIdx+targetRun.length)
      p.blocks=p.blocks.slice(0,insertAt).concat(items,p.blocks.slice(insertAt))
      normalizeColumnGroups(p.blocks,ratios)
    },true,p)
  }
}
function blockContents(p,b,i,num){
  if(richTypes.includes(b.type))return renderRich(p,b,i,num)
  if(b.type==='divider')return div('divider-block',h('hr'))
  if(b.type==='table')return simpleTable(p,b,!!readingOnly(p))
  if(b.type==='database')return S.database(p,b)
  if(mediaTypes.includes(b.type))return mediaBlock(p,b,p.locked)
  if(['page','link'].includes(b.type)){
    const dest=S.doc.pages[b.page]
    if(!dest||trashed(S.doc,dest))return b.type==='page'?null:span('muted',L('页面已移除','Page removed'))
    const link=btn(pageIcon(dest,20),[span('page-link-name',title(dest)),b.type==='link'?icon('arrowUpRight',14):null],()=>S.navigate(dest),'page-link')
    link.oncontextmenu=e=>{stop(e);S.pageMenu(dest,e,true)}
    return link
  }
  if(b.type==='bookmark'){
    const url=safeURL(b.url)
    const link=h('a',{class:'bookmark',href:url||null,target:'_blank',rel:'noopener noreferrer'},
      icon('link',21),div('grow',div('truncate bookmark-title',b.name||url),div('truncate muted',url)),icon('external',16))
    if(!p.locked)link.oncontextmenu=e=>{stop(e);promptText(L('书签名称','Bookmark name'),b.name||'',v=>change(title(p),()=>b.name=v,true,p))}
    return link
  }
  if(b.type==='toc'){
    const heads=p.blocks.filter(x=>/^h[123]$/.test(x.type)&&x.html)
    return div('toc',heads.length?heads.map(x=>h('button',{class:'toc-row',style:{paddingLeft:12*(Number(x.type.at(-1))-1)+'px'},onclick:()=>jumpTo(p,x.id)},plain(x.html))):span('muted',L('页面标题会自动显示在这里','Headings will appear here')))
  }
  return fillRich(div('rich'),b.html)
}
function renderBlock(p,b,i,num){
  const body=blockContents(p,b,i,num)
  if(!body)return null
  const el=h('div',{class:'block b-'+b.type+(colors.includes(b.color)?' color-'+b.color+(b.bg?' bg-mark':' fg-mark'):''),
    'data-bid':b.id,style:{'--indent':(b.depth||0)*25+'px'}})
  el.style.setProperty('--indent',(b.depth||0)*25+'px')
  if(b.mediaCaption||p.notionLayout&&importedCaption(p.blocks[i-1],b)==='paragraph')el.classList.add('media-caption')
  if(!p.locked){
    const grip=ib('grip',tip(L('拖动排序','Drag to move'),L('点击查看操作','Click for menu')),(e,t)=>e.shiftKey?S.extendBlocks(p,b):blockMenu(p,b,t),'tiny grip',18)
    const handle=div('block-handle',ib('plus',L('添加内容块','Add a block'),(e,t)=>slashMenu(p,b,t),'tiny',17),grip)
    el.append(handle)
    dragBlock(p,b,el,grip)
  }
  el.append(body)
  const decoration=S.team?.ai.decoration(p,b)
  if(decoration)el.append(decoration)
  const count=S.team?.commentCount(p,b)||p.comments?.filter(c=>c.block===b.id&&!c.resolved).length
  if(count)el.append(btn('comment',String(count),()=>comments(p,b),'btn small block-comment'))
  return el
}
export function renderBlocks(p){
  const root=div('blocks')
  let closedDepth=-1,closedSlot='',group=null,columns=null
  const counters=[]
  p.blocks.forEach((b,i)=>{
    const depth=b.depth||0
    const slot=(b.columns||'')+':'+(b.columns?(b.side||0):0)
    if(closedDepth!==-1&&slot===closedSlot&&depth>closedDepth)return
    closedDepth=b.type==='toggle'&&toggleClosed(p,b)?depth:-1
    closedSlot=closedDepth!==-1?slot:''
    counters.length=depth+1
    counters[depth]=b.type==='number'?(counters[depth]||0)+1:0
    const el=renderBlock(p,b,i,counters[depth]);if(!el)return
    if(b.columns){
      if(group!==b.columns){
        group=b.columns
        let maxSide=1,ratioHint=b.columnRatio
        for(let j=i;j<p.blocks.length&&p.blocks[j].columns===group;j++){
          maxSide=Math.max(maxSide,p.blocks[j].side||0)
          if(!Number.isFinite(ratioHint))ratioHint=p.blocks[j].columnRatio
        }
        const count=Math.min(3,Math.max(2,maxSide+1))
        columns=div('columns'+(count===3?' columns-3':''),...Array.from({length:count},()=>div('column')))
        if(count===2&&Number.isFinite(ratioHint)){
          const ratio=Math.min(80,Math.max(20,ratioHint))
          columns.style.gridTemplateColumns='minmax(0,'+ratio+'fr) minmax(0,'+(100-ratio)+'fr)'
        }
        root.append(columns)
      }
      columns.children[clamp(b.side||0,0,columns.children.length-1)].append(el)
    }else{group=null;columns=null;root.append(el)}
  })
  return root
}
export function jumpTo(p,id,reveal?: WeakSet<object>){
  let target=element(p,id)
  if(!target&&byId(p,id)){
    for(const b of p.blocks)if(b.type==='toggle'&&toggleClosed(p,b)&&subtree(p,b).some(x=>x.id===id)){
      if(reveal)reveal.add(b)
      else if(readingOnly(p))readingToggles.set(b,false)
      else b.closed=false
    }
    S.render();target=element(p,id)
  }
  if(!target)return
  target.scrollIntoView({behavior:moving()?'smooth':'instant',block:'center'})
  target.classList.add('flash')
  setTimeout(()=>target.classList.remove('flash'),1600)
}
function comments(p: any, b?: any, quote?: any){
  if(S.team)return S.team.comments(p,b,quote)
  const text=h('textarea',{class:'input',placeholder:L('添加评论…','Add a comment…'),rows:3})
  const list=div('comments-list')
  let resolved=false
  const draw=()=>{
    const entries=(p.comments||[]).filter(c=>(!b||b.id===c.block)&&!!c.resolved===resolved)
    list.replaceChildren(...entries.map(c=>div('comment',
      div('row',span('workspace-logo','B'),span('grow',workspaceName(S.doc)),span('meta',new Date(c.time).toLocaleString()),
        ib(c.resolved?'undo':'check',c.resolved?L('重新打开','Reopen'):L('解决','Resolve'),()=>{change(title(p),()=>c.resolved=!c.resolved,true,p);draw()},'tiny'),
        ib('trash',L('删除','Delete'),()=>{change(title(p),()=>p.comments=p.comments.filter(x=>x!==c),true,p);draw()},'tiny')),
      c.block?btn(null,c.quote||plain(byId(p,c.block)?.html)||L('关联内容块','Linked block'),()=>{closeModal();jumpTo(p,c.block)},'btn small muted'):null,
      div('comment-body',c.text))))
    if(!entries.length)list.append(note(L('这里还没有评论。','No comments here yet.')))
  }
  const submit=()=>{
    if(!text.value.trim())return
    change(title(p),()=>{p.comments??=[];p.comments.push({id:uid(),block:b?.id||null,quote,text:text.value.trim(),time:Date.now()})},true,p)
    text.value='';resolved=false;draw()
  }
  text.onkeydown=e=>{if(!e.isComposing&&(e.metaKey||e.ctrlKey)&&e.key==='Enter'){stop(e);submit()}}
  draw()
  modal([modalHead(L('评论','Comments')),div('modal-body stack',
    toggle(L('显示已解决的评论','Show resolved'),false,v=>{resolved=v;draw()}),list,quote?div('muted',quote):null,text),
    div('modal-foot',btn('comment',L('发送','Send'),submit,'btn primary'))],{width:500,focus:text})
}
const emojiList=[
  ['常用','Frequently used','📚 📝 📌 📖 📒 🧭 ✍️ 📎 🎯 💡 ⭐️ 🔖 ✅ 🔥 🌱 🗓️ ✨ 🗂️ 📁 🗒️ 🗃️ 🏷️ 📋 📅 🏠'],
  ['工作与创作','Work & creativity','💼 🛠️ ⚙️ 🧪 🔬 📐 🧩 🎨 📷 🎬 🎞️ 🎥 🎧 🎹 🎼 🎤 🧵 🌐 💻 🖥️ 📱 📡 🖊️ 📣 🔗 📊 📈 🗺️ 🚀 🛰️ ⏰ 🕰️ 🏆 📦 🗄️ 🗳️'],
  ['生活','Life','☕️ 🫖 🍵 🍊 🍎 🍋 🍓 🥐 🍰 🥑 🍷 🎂 ⚽️ 🎾 🏀 🎮 🚴 🧘 🎓 🧢 🕶️ 🛋️ 🏡 💌 🐈 🐕 🐋 🐼 🐥 🐙 🦊 🦋 🐝 🦄 🐾'],
  ['自然','Nature','🌞 🌙 🌏 🌈 🌤️ 🌧️ ❄️ ⚡️ 🌊 🌿 🍀 🌸 🌷 🌻 🌹 🌵 🍁 🪷 🌳 🌴 🥥 🍄 ⛰️ 🗻 🏔️ 🌋 🏖️ 🌉 🌌 🪐 💫 ☄️'],
  ['表情与符号','Smileys & symbols','😀 😂 🥰 😎 🤩 🥳 🧐 🤔 🤓 😴 🥹 😍 👋 👍 👏 🙏 💪 ❤️ 🧡 💛 💚 💙 💜 🖤 ⭕️ ❗️ ❓ 🚩 🟢 🟡 🔵 🟣 🔴 ⚫️ 🔳 1️⃣ 2️⃣ 3️⃣']
]
function emojiPicker(target,apply,removable=false){
  const custom=input('',L('粘贴表情或输入文字','Paste emoji or type text'),v=>{
    const q=v.trim().toLowerCase()
    for(const [i,node] of [...grid.children].entries())node.hidden=q&&!emojiList[i].join(' ').toLowerCase().includes(q)
  },{maxlength:12,onkeydown:e=>{if(e.key==='Enter'&&custom.value.trim()){stop(e);dismiss();apply(custom.value.trim())}}})
  const grid=div('emoji-grid',emojiList.map(([zh,en,s])=>div('',label(L(zh,en)),div('emoji-row',s.split(' ').map(ch=>btn(null,ch,()=>{dismiss();apply(ch)},'emoji-btn'))))))
  pop(target,[div('row pad',custom,removable?btn(null,L('移除','Remove'),()=>{dismiss();apply('')},'btn subtle'):null),grid],
    {width:346,focus:custom,arrows:false})
}
const canStylePage=p=>!p.locked&&(!S.team||!S.team.public&&S.team.canEdit(p))
function emoji(p,target){
  if(!canStylePage(p))return
  emojiPicker(target,value=>{
    if(S.doc.pages[p.id]===p&&canStylePage(p))change(title(p),()=>p.icon=value,true,p)
  },true)
}
const covers=['#34554e','#7b5360','#354560','#b89560','#58545d','#8d5541',
  'linear-gradient(130deg,#f5cf9b,#e58d70 53%,#af4e67)','linear-gradient(150deg,#dce5de,#729b9d 52%,#254252)',
  'linear-gradient(100deg,#6b5a86,#b098aa 50%,#e3cdbf)','linear-gradient(120deg,#203e3f,#3f7069,#a1ae89)',
  'linear-gradient(35deg,#19232a,#3e576d 60%,#b29a8c)','linear-gradient(160deg,#eae3da,#bfb5a9 45%,#75695e)']
function coverMenu(p,target){
  if(!canStylePage(p))return
  const r=pos(target)
  const save=v=>{
    if(S.doc.pages[p.id]!==p||!canStylePage(p))return
    dismiss();change(title(p),()=>{p.cover=v;p.position=50},true,p)
  }
  pop(r,[div('row pad',btn('upload',L('上传图片','Upload image'),()=>mediaPicker(r,'image',([m])=>save(m)),'btn'),
    btn('link',L('链接','Link'),()=>mediaPicker(r,'image',([m])=>save(m),{tab:'url'}),'btn'),grow(),
    p.cover?btn(null,L('移除','Remove'),()=>save(null),'btn subtle'):null),
    line(),label(L('颜色','Color')),div('cover-grid',covers.map((bg,i)=>h('button',{style:{background:bg},'aria-label':L('封面 ','Cover ')+(i+1),onclick:()=>save({preset:i})})))],{width:378})
}
export function coverView(p,mini=false){
  if(!p.cover)return null
  const wrap=div(mini?'mini-cover':'cover')
  if(p.cover.preset!=null)wrap.style.background=covers[p.cover.preset]||covers[0]
  else{
    const node=previewNode(p.cover,'image',{eager:!mini})
    node.style.objectPosition='center '+(p.position??50)+'%'
    wrap.append(node)
  }
  if(!mini&&!p.locked){
    const adjust=()=>{
      const control=input(p.position??50,'',v=>{const img=$('img',wrap);if(img)img.style.objectPosition='center '+v+'%'},{type:'range',min:0,max:100})
      pop(pos(wrap),[label(L('垂直位置','Vertical position')),control,btn(null,L('保存位置','Save position'),()=>{
        dismiss();change(title(p),()=>p.position=Number(control.value),true,p)
      },'btn primary wide-btn')],{align:'center'})
    }
    const replace=canStylePage(p)?btn(null,L('更换封面','Change cover'),(e,b)=>coverMenu(p,b),'btn small'):null
    if(replace||p.cover.preset==null)wrap.append(div('cover-actions',replace,p.cover.preset==null?btn(null,L('调整位置','Reposition'),adjust,'btn small'):null))
  }
  return wrap
}
function backlinks(p){
  const indexed=S.team?.searchIndex?.incoming(p.id)
  if(indexed)return indexed
  return pages(S.doc).filter(other=>{
    if(other.id===p.id)return false
    if(other.blocks.some(b=>b.page===p.id||b.html?.includes('#/'+p.id)&&[...b.html.matchAll(/#\/([\w-]+)/g)].some(hit=>hit[1]===p.id)||b.html?.includes('data-ref="'+p.id+'"')))return true
    return S.doc.dbs[other.db]?.columns.some(c=>c.type==='relation'&&other.props[c.id]?.includes(p.id))
  })
}
const commentLabel=p=>S.team&&S.team.role(p)<2?L('查看评论','View comments'):L('添加评论','Add comment')
function mobilePageActions(p,r){
  const back=backlinks(p)
  return [
    back.length?item('arrowUpRight',back.length+L(' 个反向链接',' backlinks'),()=>pop(r,[
      label(L('链接到此页面','Links to this page')),
      back.map(dest=>item(pageIcon(dest),title(dest),()=>S.navigate(dest)))
    ],{sheet:true})):null,
    canStylePage(p)&&!p.cover?item('image',L('添加封面','Add cover'),()=>coverMenu(p,r)):null,
    !S.team?item('comment',commentLabel(p),()=>comments(p)):null
  ]
}
export function pageHeader(p,options: any = {}){
  const root=div('page-header')
  if(p.icon)root.append(canStylePage(p)?btn(null,p.icon,(e,t)=>emoji(p,t),'page-emoji',L('更换图标','Change icon')):span('page-emoji',p.icon))
  const back=backlinks(p)
  const buttons=div('doc-options',
    back.length?btn('arrowUpRight',back.length+L(' 个反向链接',' backlinks'),(e,b)=>pop(b,[label(L('链接到此页面','Links to this page')),back.map(dest=>item(pageIcon(dest),title(dest),()=>S.navigate(dest)))]),'btn small subtle'):null,
    canStylePage(p)&&!p.icon?btn('smile',L('添加图标','Add icon'),(e,t)=>emoji(p,t),'btn small subtle'):null,
    canStylePage(p)&&!p.cover?btn('image',L('添加封面','Add cover'),(e,t)=>coverMenu(p,t),'btn small subtle'):null,
    btn('comment',commentLabel(p),()=>comments(p),'btn small subtle'))
  const placeholder=p.database?L('新数据库','New database'):L('未命名','New page')
  const titleEl=h('h1',{class:'page-title',role:'textbox','aria-label':L('页面标题','Page title'),dir:'auto',contenteditable:p.locked?'false':'plaintext-only','data-placeholder':placeholder,
    oninput:()=>{
      typing(p,p.id+'-title',()=>{
        p.title=titleEl.textContent.replace(/[\r\n]/g,'')
        if(p.database&&!S.team?.public&&S.doc.dbs[p.blocks[0]?.db])S.doc.dbs[p.blocks[0].db].title=p.title
      },'page',typingMarks(titleEl))
      $$('[data-page="'+p.id+'"] .page-open>.truncate').forEach(x=>{x.textContent=title(p);x.parentElement.setAttribute('aria-label',title(p))})
      if(p.id===S.pageId){document.title=title(p)+' · '+workspaceName(S.doc);const last=$('.breadcrumb .crumb:last-child .truncate');if(last){last.textContent=title(p);last.parentElement.setAttribute('aria-label',title(p))}}
    },onblur:()=>{if(!titleEl.textContent)titleEl.replaceChildren()},
    onkeydown:e=>{
      if(p.locked||e.isComposing||e.keyCode===229||!['Enter','ArrowDown'].includes(e.key))return
      stop(e)
      const first=p.blocks[0]
      if(p.database){S.addRow(p,first);return}
      if(first&&richTypes.includes(first.type)){focusBlock(p,first,0);return}
      addText(p,0)
    },
    onpaste:e=>{
      stop(e)
      if(p.locked||!titleEl.isConnected||S.doc.pages[p.id]!==p)return
      const clip=e.clipboardData
      if(clip.files.length){
        if(!p.database)insertMedia(p,0,[...clip.files],{before:true})
        return
      }
      const markdown=clip.getData('text/markdown')
      const text=clip.getData('text/plain')||markdown||''
      if(p.database){
        // The first block owns the database. Keep every pasted title line in the title.
        const lines=text.split(/[\r\n\u2028\u2029]+/)
        const name=lines.length>1?lines.map(line=>line.trim()).filter(Boolean).join(' '):text
        if(name)document.execCommand('insertText',false,name)
        return
      }
      const [first,...tail]=(markdown||text).split(/\r\n?|\n/)
      document.execCommand('insertText',false,first)
      if(tail.length){
        const more=parseMarkdown(tail.join('\n'),markdown||/^#{1,6}\s/.test(first)?'markdown':'paste')
        if(!more.length)return
        change(title(p),()=>p.blocks.unshift(...more),true,p);focusBlock(p,more.at(-1))
      }
    }},p.title)
  root.append(buttons,titleEl)
  const db=p.database&&S.doc.dbs[p.blocks[0]?.db]
  if(db?.description){
    root.append(h('div',{class:'db-description',contenteditable:p.locked||db.locked?'false':'plaintext-only',
      oninput:e=>typing(p,db.id+'-description',()=>db.description=e.target.innerText)},db.description))
  }
  const existing=p.comments?.filter(c=>!c.resolved&&!c.block)
  if(existing?.length)root.append(btn('comment',existing.length+L(' 条评论',' comments'),()=>comments(p),'btn small subtle'))
  return root
}
function emptyPageOptions(p){
  const choices=[
    ...(S.team?.emptyChoices(p)||[]),
    ...(canEditStructure(p)?[['table',L('数据库','Database'),()=>{
      if(S.doc.pages[p.id]!==p||p.locked||!canEditStructure(p))return
      change(title(p),()=>{
        p.database=true;p.full=true;p.blocks=[createDB(S.doc,p,p.title,[col('title',L('名称','Name')),col('multi',L('标签','Tags'))],[newView('table',L('表格','Table'))])]
      },true,p)
    }]]:[]),
    ['image',L('图片','Image'),()=>insertKind(p,p.blocks[0],'image')],
    ['video',L('视频','Video'),()=>insertKind(p,p.blocks[0],'video')],
    ...(!S.team?.public?[
      ['upload',L('导入','Import'),()=>S.importFiles(p)],
      ['book',L('模板中心','Templates'),()=>templateGallery(p)]
    ]:[])
  ]
  return div('starter',label(L('开始使用','Get started with')),div('cluster',choices.map(([ic,text,fn])=>btn(ic,text,fn,'btn starter-btn'))))
}
export function documentView(p,peek=false){
  const root=h('article',{class:'doc'+(p.columnLayout?' column-layout':'')+(p.full||p.database?' full':'')+(p.small?' compact':'')+(p.icon?' with-icon':'')+
    (p.cover?' with-cover':'')+(p.database?' full-db':'')+(p.locked?' locked':'')+(peek?' peek-doc':'')+' font-'+(p.font||'default'),'data-doc':p.id})
  const header=pageHeader(p,{peek})
  if(p.notionLayout)root.classList.add('notion-layout')
  const content=div('page-content',header)
  if(p.template)content.prepend(div('template-banner',icon('page'),L('正在编辑数据库模板','Editing a database template')))
  const db=S.doc.dbs[p.db]
  if(db){
    root.classList.add('record-doc')
    content.append(S.rowProperties(p,db))
    if(p.notionLayout)content.append(div('record-discussion',span('',L('讨论','Discussion')),
      btn('comment',commentLabel(p),()=>comments(p),'btn subtle')))
  }
  const body=renderBlocks(p)
  content.append(body)
  if(!p.db&&!p.database&&!p.locked&&p.blocks.length===1&&p.blocks[0].type==='text'&&!plain(p.blocks[0].html)){
    const choices=emptyPageOptions(p)
    body.addEventListener('input',()=>{choices.hidden=!!$('.rich',body)?.textContent})
    content.append(choices)
  }
  const end=h('div',{class:'page-end',onclick:()=>{
    if(p.database||p.locked)return
    const b=p.blocks.at(-1)
    if(b?.type==='text'&&!plain(b.html)&&!b.columns&&element(p,b))focusBlock(p,b)
    else addText(p,p.blocks.length)
  }})
  append(root,coverView(p),content,end)
  if(p.database){
    // File cells handle accepted drops first. Cancel any unhandled file gesture
    // so the browser cannot open it in place of the database.
    root.ondragover=root.ondrop=e=>{
      if(!e.dataTransfer?.types?.includes('Files')&&!e.dataTransfer?.files?.length)return
      stop(e)
      e.dataTransfer.dropEffect='none'
    }
  }else if(!p.locked){
    root.ondragover=e=>{if(e.dataTransfer.types.includes('Files')){stop(e);e.dataTransfer.dropEffect='copy'}}
    root.ondrop=e=>{if(e.dataTransfer?.files.length){stop(e);insertMedia(p,p.blocks.length-1,[...e.dataTransfer.files])}}
  }
  return root
}
export function setupEditor(){
  setupRich()
  setupSelection()
  Object.assign(S,{convert,convertBlocks,turnBlocksType,moveBlocks,blockMenu,insertKind,putBlock,removeBlock,duplicateBlock,emoji,emojiPicker,comments,focusBlock,coverView,jumpTo,configureView,mobilePageActions,templates:templateGallery})
  document.addEventListener('paste',e=>{
    if(e.defaultPrevented||(e.target as any).closest('input,textarea,[contenteditable],#dialog,#pop,.db-cell,.bl-pane,.bl-inline-writer'))return
    const p=editing()
    if(!p||p.database||p.locked||S.cell)return
    if(e.clipboardData?.files?.length){stop(e);insertMedia(p,p.blocks.length-1,[...e.clipboardData.files]);return}
    const copied=readBlockClipboard(e.clipboardData,p)
    if(!copied)return
    stop(e)
    const picked=S.blockSelection?.()
    const anchor=picked?.page===p.id&&picked.ids?.length?byId(p,picked.ids.at(-1)):null
    S.releaseBlocks?.()
    change(title(p),()=>{
      if(anchor&&p.blocks.includes(anchor)){
        const idx=p.blocks.indexOf(anchor),after=blockSubtreeEnd(p.blocks,idx),depth=anchor.depth||0
        if(depth||anchor.columns){
          for(const x of copied){
            delete x.columns;delete x.side;delete x.columnRatio;delete x.columnCount
            x.depth=clamp(depth+(x.depth||0),0,8)
            if(anchor.columns){x.columns=anchor.columns;x.side=anchor.side}
          }
        }
        p.blocks.splice(after,0,...copied)
      }else if(p.blocks.length===1&&p.blocks[0].type==='text'&&!plain(p.blocks[0].html)&&!p.blocks[0].columns){
        p.blocks.splice(0,1,...copied)
      }else{
        p.blocks.push(...copied)
      }
      normalizeColumnGroups(p.blocks)
    },true,p)
    const last=copied.at(-1)
    if(last)focusBlock(p,last)
  })
}
