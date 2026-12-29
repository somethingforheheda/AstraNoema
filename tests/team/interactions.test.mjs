import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { TextIndex, IncomingLinks } from '../../client/search-core.ts'
import { ChatDrafts, draftKey } from '../../client/chat-drafts.ts'
import { requestScope, readableSource } from '../../client/page-context.ts'
import { ReplyText, earlierMessages, promptFocus } from '../../client/chat-view.ts'

test('search index preserves CJK substrings, offsets, mixed case and backspacing after edits', () => {
  const index = new TextIndex()
  index.set([['a','整理月报 日报'],['b','英文 Daily 日报'],['c','每日 规划']])
  assert.deepEqual(index.search('日'),[['a',5],['b',9],['c',1]])
  assert.deepEqual(index.search('日报'),[['a',5],['b',9]])
  assert.deepEqual(index.search('daily'),[['b',3]])
  assert.deepEqual(index.search('日'),[['a',5],['b',9],['c',1]])
  index.set([['a',null],['b',''],['c','日报']])
  assert.deepEqual(index.search('日报'),[['c',0]])
  assert.deepEqual(index.search(''),[])
})

test('reverse index tracks page links, references, relation edits, removals and distinct IDs', () => {
  const links = new IncomingLinks()
  links.index('a',{blocks:[{page:'b'},{html:'<b data-ref="b"><a href="#/bc">'}]})
  links.index('b',{blocks:[{page:'b'}]})
  links.index('c',{blocks:[],props:{p:['b','d']}},{columns:[{type:'relation',id:'p'}]})
  assert.deepEqual(links.get('b'),['a','c'])
  assert.deepEqual(links.get('bc'),['a'])
  links.index('a',{blocks:[{html:'<a href="#/b">link</a>'}]})
  assert.deepEqual(links.get('b'),['a','c'])
  assert.deepEqual(links.get('bc'),[])
  links.index('c')
  assert.deepEqual(links.get('b'),['a'])
  assert.deepEqual(links.get('d'),[])
  const relation={columns:[{type:'relation',id:'p'}]}
  links.index('c',{props:{p:'bc'}},relation)
  assert.deepEqual(links.get('bc'),['c'])
  assert.deepEqual(links.get('b'),['a'])
  links.index('c',{props:{p:[null,1,'c','d','d']}},relation)
  assert.deepEqual(links.get('bc'),[])
  assert.deepEqual(links.get('d'),['c'])
  assert.deepEqual(links.get('c'),[])
  assert.deepEqual(links.get(1),[])
})

test('incremental AI reply only appends new text, resetting on preview switches and tool steps', () => {
  const chunks=[]
  const out={
    set textContent(value) {
      chunks.push(['reset',value])
      this.firstChild=value?{nodeType:3,appendData:text=>chunks.push(['append',text])}:null
    }
  }
  const progress=new ReplyText()
  progress.push('读',true)
  progress.push('读取',false)
  progress.paint(out)
  progress.push('读取中…',false)
  progress.paint(out)
  progress.paint(out)
  progress.push('',true)
  progress.paint(out)
  progress.push('已完成。',false)
  progress.paint(out)
  progress.push('最终答复',true)
  progress.paint(out)
  assert.deepEqual(chunks,[['reset','读取'],['append','中…'],['reset',''],['reset','已完成。'],['reset','最终答复']])
})

test('history pagination keeps every prompt attached to the right retry action', () => {
  const turns = Array.from({length:501},(_,n)=>({role:n%2?'assistant':'user',text:String(n)}))
  const rendered=[]
  for(let end=turns.length;end>0;){
    let {start,previous}=earlierMessages(turns,end)
    assert.ok(start<end && end-start<=25)
    const rows=turns.slice(start,end)
    for(const row of rows) {
      if(row.role==='user') previous=row.text
      else assert.equal(previous,String(Number(row.text)-1))
    }
    rendered.unshift(...rows)
    end=start
  }
  assert.deepEqual(rendered,turns)
  const sequence = [{role:'user',text:'test'},...Array(30).fill({role:'assistant',text:'reply'})]
  assert.equal(earlierMessages(sequence,sequence.length).previous,'test')
})

globalThis.window = globalThis
globalThis.location = {pathname:'/'}
globalThis.document = {dispatchEvent(){},addEventListener(){},querySelector:()=>null}
Object.defineProperty(globalThis,'localStorage',{value:{getItem:()=>null}})
const app = await build({
  stdin: {
    contents:`export { S } from './public/state.js'
      export { WorkspaceSearch } from './client/search.ts'
      export { sidebarRange, sidebarShift, searchTerm, searchBatch, canPlacePage, pageDropMode } from './public/navigation.js'
      export { bindComposition, isComposingInput } from './public/ui.js'
      export { characterBoundary } from './public/rich.js'
      export { singleHeading, blockShortcutPrefix, singleLineShortcut, slashChoices, bindCommandSearch, canInsertAt, placeBlocks, columnPlacement } from './public/editor.js'
      export { panelPosition } from './public/panels.js'
      export { frozenColumns, cellScrollLeft, reconcileRange } from './public/database.js'
      export { SelectionModel } from './public/db-interact.js'
      export { computeColumnMetrics } from './public/db-virtual.js'
      export { newView } from './public/model.js'
      export { installPaneResize } from './client/panels.ts'
      export { displayPlain } from './public/history.js'
      export { updateCounts, counts } from './client/social.ts'`, resolveDir:process.cwd(),
  },
  define: { __BL_SEARCH_MODULE__: '"/search.js"' },
  loader: { '.css':'empty' }, bundle:true, write:false, format:'esm',
})
const {S,WorkspaceSearch,sidebarRange,sidebarShift,searchTerm,searchBatch,canPlacePage,pageDropMode,bindComposition,isComposingInput,characterBoundary,
  singleHeading,blockShortcutPrefix,singleLineShortcut,slashChoices,bindCommandSearch,canInsertAt,placeBlocks,columnPlacement,panelPosition,updateCounts,counts,
  frozenColumns,cellScrollLeft,reconcileRange,SelectionModel,computeColumnMetrics,newView,installPaneResize,displayPlain}=await import(
  'data:text/javascript;base64,'+Buffer.from(app.outputFiles[0].contents).toString('base64'))

test('sidebar window is bounded and covers the viewport at both mobile and desktop row heights', () => {
  for(const height of [31,38]) for(const visible of [0,500,960,3300]) {
    for(const total of [480,10000]) for(const index of [0,1,89,180,239,total-1,total]) {
      const top = Math.max(0,Math.min(index*height,total*height-visible))
      const {start,end} = sidebarRange(total,top,visible,height)
      assert.ok(start>=0 && start*height<=top)
      assert.ok(end<=total && end*height>=top+visible)
      assert.ok(end-start<=Math.max(120,Math.ceil(visible/height)+80))
      if(index===total) assert.equal(end,total)
    }
  }
})

test('summary counts only active top-level threads, dropping previously resolved markers', () => {
  const page = {id:'demo',blocks:[{id:'a'},{id:'b'}]}
  const thread = {id:'t',bid:'b'}
  const result=updateCounts(page,[{bid:'a',resolved:true},thread,{bid:'b',parent:'t'},{id:'u',bid:'b'}])
  assert.equal(result.get('b'),2)
  assert.equal(counts.get('demo/b'),2)
  assert.equal(counts.has('demo/a'),false)
  updateCounts(page,[])
  assert.equal(counts.has('demo/b'),false)
})

test('worker ignores late responses, updates one changed page and clears data after access loss',async()=>{
  const sent=[],listeners={}
  let worker
  globalThis.addEventListener = (name,fn)=>{listeners[name]=fn}
  globalThis.Worker=class {
    constructor(url) {assert.equal(url,'/search.js');worker=this}
    postMessage(message){sent.push(message)}
    terminate(){this.stopped=true}
  }
  S.doc = {dbs:{},pages:Object.fromEntries(Array.from({length:401},(_,i)=>[
    String(i),{id:String(i),blocks:[{html:'季度计划 '+i},{page:'destination'}],title:'Page '+i}
  ]))}
  S.team={public:true, role:()=>5, info:{user:{id:'me'}}}
  const index = new WorkspaceSearch()
  index.start()
  assert.equal(worker,undefined)
  S.team.public=false
  index.start()
  assert.ok(worker)
  try {
    const waitForQuery = async (term, after=0) => {
      for(let i=0;i<100;i++){
        const m=sent.find(m=>m.query===term&&m.id>after)
        if(m)return m.id
        await new Promise(resolve=>setTimeout(resolve,3))
      }
      assert.fail('index never finished')
    }
    const first=index.find('季')
    const id=await waitForQuery('季')
    assert.equal(index.incoming('destination').length,401)
    const second=index.find('季度')
    const latest=await waitForQuery('季度')
    assert.equal(await first,null)
    worker.onmessage({data:{id,rows:[['1',2]]}})
    worker.onmessage({data:{id:latest,rows:[['2',5]]}})
    assert.deepEqual(await second,new Map([['2',5]]))
    sent.length=0
    const third=index.find('季度')
    const initial=await waitForQuery('季度')
    S.doc.pages['2'].blocks=[{html:'更新'}]
    index.invalidate(['2'])
    worker.onmessage({data:{id:initial,rows:[['2',0]]}})
    const next=await waitForQuery('季度',initial)
    worker.onmessage({data:{id:next,rows:[]}})
    assert.deepEqual(await third,new Map())
    assert.deepEqual(sent.filter(m=>m.rows).flatMap(m=>m.rows),[['2','更新']])
    assert.equal(index.incoming('destination').length,400)
    const pending=index.find('季度')
    S.doc.pages={}
    index.invalidate([],true)
    assert.ok(sent.some(m=>m.clear))
    assert.equal(index.incoming('destination'),undefined)
    listeners['bl:end']()
    assert.equal(await pending,null)
    assert.ok(worker.stopped)
    assert.equal(index.find('测试'),undefined)
  } finally { index.stop() }
})

test('search indexes only readable pages and checks access and workspace again on delayed replies',{timeout:3000},async()=>{
  const saved={doc:S.doc,team:S.team,worker:globalThis.Worker,listen:globalThis.addEventListener}
  const blocked=new Set(['p1']), text=new TextIndex(), index=new WorkspaceSearch()
  let send,stopped=false
  globalThis.addEventListener=()=>{}
  globalThis.Worker=class {
    postMessage({rows,id,query}) {
      if (rows) text.set(rows)
      if (query) {
        const hits=text.search(query)
        send(()=>this.onmessage({data:{id,rows:hits}}))
      }
    }
    terminate(){stopped=true}
  }
  S.doc={dbs:{},pages:Object.fromEntries(Array.from({length:350},(_,i)=>[
    'p'+i,{id:'p'+i,title:'Page '+i,blocks:i<3?[{html:'Needle',page:'p4'}]:[]}
  ]))}
  S.team={public:false,role:p=>blocked.has(p.id)?0:1,info:{user:{id:'me'},workspace:{id:'a'}}}
  async function request() {
    const sent=new Promise(resolve=>{send=resolve})
    const result=index.find('needle')
    assert.ok(result)
    return {result,reply:await sent}
  }
  const sources=()=>index.incoming('p4')?.map(p=>p.id)
  try {
    index.start()
    const first=await request()
    assert.deepEqual(text.search('needle'),[['p0',0],['p2',0]])
    assert.deepEqual(sources(),['p0','p2'])
    blocked.add('p0')
    first.reply()
    assert.deepEqual(await first.result,new Map([['p2',0]]))
    assert.deepEqual(sources(),['p2'])
    blocked.delete('p1')
    index.invalidate(['p0','p1'])
    const next=await request()
    next.reply()
    assert.deepEqual(await next.result,new Map([['p1',0],['p2',0]]))
    const previous=await request()
    index.cancel()
    assert.equal(await previous.result,null)
    const pending=await request()
    previous.reply()
    S.team.info.workspace.id='b'
    pending.reply()
    assert.equal(await pending.result,null)
    assert.equal(stopped,true)
    assert.equal(sources(),undefined)
    assert.equal(index.find('needle'),undefined)
  } finally {
    index.stop()
    S.doc=saved.doc; S.team=saved.team
    globalThis.Worker=saved.worker; globalThis.addEventListener=saved.listen
  }
})

test('quoted page search and plain single-line headings are normalized without matching prose or code', () => {
  assert.equal(searchTerm('  "Daily TEST"  '), 'daily test')
  assert.equal(searchTerm('“项目进度 38”'), '项目进度 38')
  assert.equal(searchTerm('"未闭合'), '"未闭合')
  assert.deepEqual(singleHeading('# 标题'), {type:'h1',title:'标题'})
  assert.deepEqual(singleHeading('## 示例 📌'), {type:'h2',title:'示例 📌'})
  assert.deepEqual(singleHeading('###  test'), {type:'h3',title:'test'})
  for(const word of ['### ', '#### too deep', '#x', '  # x', '中间 # 标题', '# a\nb', null])
    assert.equal(singleHeading(word),null)
})

test('Markdown line-start shortcut helpers cover all prefixes and reject prose, code or multiline', () => {
  assert.deepEqual(blockShortcutPrefix('text', '-'), {type:'bullet'})
  assert.deepEqual(blockShortcutPrefix('text', '*'), {type:'bullet'})
  assert.deepEqual(blockShortcutPrefix('text', '+'), {type:'bullet'})
  assert.deepEqual(blockShortcutPrefix('text', '1.'), {type:'number'})
  assert.deepEqual(blockShortcutPrefix('text', '1)'), {type:'number'})
  assert.deepEqual(blockShortcutPrefix('text', '#'), {type:'h1'})
  assert.deepEqual(blockShortcutPrefix('text', '##'), {type:'h2'})
  assert.deepEqual(blockShortcutPrefix('text', '###'), {type:'h3'})
  assert.deepEqual(blockShortcutPrefix('text', '[]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('text', '[ ]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('text', '[\u00a0]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('text', '[x]'), {type:'todo',checked:true})
  assert.deepEqual(blockShortcutPrefix('text', '- [ ]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('text', '-\u00a0[\u00a0]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('text', '- [x]'), {type:'todo',checked:true})
  assert.deepEqual(blockShortcutPrefix('text', '>'), {type:'toggle'})
  assert.deepEqual(blockShortcutPrefix('text', '"'), {type:'quote'})
  assert.deepEqual(blockShortcutPrefix('text', '|'), {type:'quote'})
  assert.deepEqual(blockShortcutPrefix('text', '!'), {type:'callout',emoji:'💡'})
  assert.deepEqual(blockShortcutPrefix('text', '！'), {type:'callout',emoji:'💡'})
  assert.deepEqual(blockShortcutPrefix('bullet', '[ ]'), {type:'todo',checked:false})
  assert.deepEqual(blockShortcutPrefix('bullet', '[x]'), {type:'todo',checked:true})
  for (const [kind, raw] of [
    ['text', 'foo -'], ['text', 'a-b'], ['text', '--'], ['text', '2.'], ['text', '####'],
    ['text', 'line1\n-'], ['code', '-'], ['h1', '-'], ['bullet', '-'], ['quote', '-'],
  ]) assert.equal(blockShortcutPrefix(kind, raw), null, `${kind}:${raw}`)

  assert.deepEqual(singleLineShortcut('text', '- 列表项'), {type:'bullet',body:'列表项'})
  assert.deepEqual(singleLineShortcut('text', '- [ ] 待办任务'), {type:'todo',checked:false,body:'待办任务'})
  assert.deepEqual(singleLineShortcut('text', '- [x] **已完成**'), {type:'todo',checked:true,body:'**已完成**'})
  assert.deepEqual(singleLineShortcut('text', '1.\u00a0第一项'), {type:'number',body:'第一项'})
  assert.deepEqual(singleLineShortcut('text', '> 折叠内容'), {type:'toggle',body:'折叠内容'})
  assert.deepEqual(singleLineShortcut('text', '" 引用文字'), {type:'quote',body:'引用文字'})
  assert.deepEqual(singleLineShortcut('text', '## 标题二'), {type:'h2',body:'标题二'})
  assert.deepEqual(singleLineShortcut('bullet', '[x] 勾选'), {type:'todo',checked:true,body:'勾选'})
  for (const raw of ['- ', 'a - b', 'foo-bar baz', '#### deep', 'first\n- second', '-'])
    assert.equal(singleLineShortcut('text', raw), null, raw)
})

test('sidebar reveal is minimal and respects visible rows', () => {
  assert.equal(sidebarShift(3,34,380),0)
  assert.equal(sidebarShift(349,380,380),0)
  assert.equal(sidebarShift(-30,1,380),-30)
  assert.equal(sidebarShift(356,387,380),7)
  assert.equal(sidebarShift(30000,30031,400),29631)
})

test('wide-table keyboard navigation keeps the name and exposes both trailing tools', () => {
  const widths=[280,150,135,210,185,150,110]
  assert.equal(newView().freeze,'title')
  assert.equal(newView('table','Unfrozen',{freeze:''}).freeze,'')
  assert.equal(newView('board').freeze,undefined)
  assert.equal(frozenColumns(widths,0,880,70),0)
  assert.equal(frozenColumns(widths,1,660,70),1)
  assert.equal(frozenColumns(widths,3,660,70),1)
  assert.equal(frozenColumns(widths,1,393,70),0)
  assert.equal(frozenColumns(widths,3,1300,70),3)
  const metrics=computeColumnMetrics(widths,1,70,72)
  let offset=0
  for(let i=1;i<widths.length;i++){
    offset=cellScrollLeft(metrics,i,offset,660)
    assert.ok(metrics.lefts[i]>=offset+metrics.frozenWidth)
    assert.ok(metrics.lefts[i]+widths[i]<=offset+660)
  }
  assert.equal(offset+660,metrics.totalWidth)
  assert.equal(cellScrollLeft(metrics,0,offset,660),offset)
  assert.equal(cellScrollLeft(metrics,0,offset,660,true),0)
  assert.equal(cellScrollLeft(metrics,1,offset,660),0)
})

test('splitter keeps focus and accumulates repeated arrows before the next layout', t => {
  const save={document:globalThis.document,ResizeObserver:globalThis.ResizeObserver,innerWidth:globalThis.innerWidth}
  t.after(()=>Object.assign(globalThis,save))
  globalThis.innerWidth=1200
  globalThis.ResizeObserver=class { observe(){} disconnect(){} }
  class Target extends EventTarget {
    classList={contains:()=>false}
    isConnected=true
    style={setProperty:(k,v)=>this[k]=v,removeProperty:k=>delete this[k],getPropertyValue:k=>this[k]||''}
    dataset={}
    setAttribute(k,v){this[k]=v}
    hasAttribute(k){return k==='data-pane'}
    querySelector(){return null}
    querySelectorAll(){return []}
    get offsetWidth(){return parseInt(this['--bl-user-width'])||450}
    getBoundingClientRect(){return {width:this.offsetWidth,height:720,top:0,left:0}}
    remove(){}
  }
  const pane=new Target(),handles=[]
  pane.append=node=>handles.push(node)
  globalThis.document={
    getElementById:id=>id==='workspace'?{clientWidth:1200,classList:{contains:()=>false}}:{offsetWidth:270},
    createElement:()=>new Target(),
  }
  const prefs={}
  installPaneResize(pane,prefs,()=>{})
  pane.dispatchEvent(new Event('bl:geometry'))
  const [splitter,vertical]=handles
  assert.equal(splitter.hidden,false)
  assert.equal(vertical.hidden,true)
  const key=(key,opts={})=>splitter.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key,...opts}))
  for(let i=0;i<5;i++)assert.equal(key('ArrowLeft'),false)
  assert.equal(prefs.aiPaneWidth,530)
  assert.equal(splitter['aria-valuenow'],'530')
  key('ArrowRight',{shiftKey:true})
  assert.equal(prefs.aiPaneWidth,470)
  key('Home')
  assert.equal(prefs.aiPaneWidth,322)
  key('End')
  assert.equal(String(prefs.aiPaneWidth),splitter['aria-valuemax'])
  key('Enter')
  assert.equal(prefs.aiPaneWidth,undefined)
  assert.equal(key('ArrowLeft',{isComposing:true}),true)
  pane.dispatchEvent(new Event('bl:closing'))
})

test('late body matches extend an expanded search without replacing or reordering the selected title', () => {
  const titles=Array.from({length:182},(_,i)=>({id:'d'+i,title:'项目 '+i,updated:1000-i}))
  const extra=[{id:'x',title:'别的页面',updated:3000},{id:'y',title:'内容',updated:6000}]
  const recent=new Map([['d84',0],['y',1],['d120',2]])
  for(const mode of ['edited','title','recent']){
    const batch=searchBatch([...extra,...titles],'项目',recent,mode)
    assert.equal(batch.matches.length,182)
    const before=batch.matches.slice()
    const expanded=before[84]
    const seen=[]
    batch.appendBody(p=>{seen.push(p.id);return 0})
    assert.deepEqual(seen,['x','y'])
    assert.equal(batch.matches.length,184)
    assert.equal(batch.matches[84],expanded)
    for(const [i,m] of before.entries())assert.equal(batch.matches[i],m)
    assert.deepEqual(new Set(batch.matches.slice(-2).map(m=>m.p.id)),new Set(['x','y']))
    batch.appendBody(()=>assert.fail('one response must not duplicate results'))
    assert.equal(batch.matches.length,184)
  }
})
test('prefix and substring titles precede recent body matches and unmatched pages stay absent', () => {
  const pages=[
    {id:'miss',title:'Miss',updated:9},
    {id:'partial',title:'Read ABC',updated:6},
    {id:'body',title:'Monday',updated:8},
    {id:'exact',title:'Abc',updated:1},
    {id:'prefix',title:'ABC notes',updated:2},
  ]
  const batch=searchBatch(pages,'abc',new Map([['body',0],['exact',1],['partial',2]]),'recent')
  assert.equal(batch.exact,true)
  batch.appendBody(p=>p.id==='body'?10:-1)
  assert.deepEqual(batch.matches.map(m=>[m.p.id,m.at]),[['exact',-1],['prefix',-1],['partial',-1],['body',10]])
  const all=searchBatch(pages,'',new Map(),'edited')
  all.appendBody(()=>assert.fail('empty search never looks up body text'))
  assert.deepEqual(all.matches.map(m=>m.p.id),['miss','body','partial','prefix','exact'])
})

test('a candidate confirmation cannot reach app commands or cancel native IME input', () => {
  const listeners={}
  const box={closest:()=>true}, other={closest:()=>true}, cell={closest:()=>null}
  let finished=0
  bindComposition({dispatchEvent(e){assert.equal(e.type,'ink:composition-finished');finished++},addEventListener(name,handler,capture){
    assert.equal(capture,true)
    listeners[name]=handler
  }})
  function blocked(target,props={}){
    let stopped=false
    listeners.keydown({target,key:'Enter',...props,stopPropagation(){stopped=true}})
    return stopped
  }
  assert.equal(blocked(box),false)
  assert.equal(blocked(box,{isComposing:true}),true)
  listeners.compositionstart({target:box})
  assert.equal(isComposingInput(box),true)
  assert.equal(blocked(box,{key:'Escape'}),true)
  assert.equal(blocked(other),false)
  listeners.compositionend({target:box})
  assert.equal(isComposingInput(box),false)
  assert.equal(blocked(box,{keyCode:229,isComposing:false}),true)
  assert.equal(blocked(box),false)
  listeners.compositionstart({target:box})
  listeners.focusout({target:box})
  assert.equal(blocked(box),false)
  assert.equal(blocked(cell,{keyCode:229}),false)
  listeners.compositionend({target:box})
  assert.equal(finished,2)
  listeners.compositionstart({target:box})
  listeners.beforeinput({target:other,inputType:'insertText'})
  listeners.beforeinput({target:box,inputType:'insertCompositionText',isComposing:false})
  listeners.input({target:box,inputType:'insertText',isComposing:true})
  assert.equal(isComposingInput(box),true)
  listeners.beforeinput({target:box,inputType:'insertText',isComposing:false})
  assert.equal(isComposingInput(box),false)
  listeners.compositionend({target:box})
  assert.equal(finished,3)
  listeners.compositionstart({target:box})
  listeners.input({target:box,inputType:'deleteContentBackward',isComposing:false})
  assert.equal(isComposingInput(box),false)
  assert.equal(finished,4)
})

test('every code unit inside a composite character maps to an intact caret or selection edge', () => {
  for (const unit of ['👩‍💻','👍🏽','🇨🇳','🧑🏽‍🚀','👨‍👩‍👧‍👦','e\u0301','\r\n','\u2708\ufe0f','1\ufe0f\u20e3']) {
    const prefix='粗体\n前面 ', text=prefix+unit+' 结尾'
    const start=prefix.length, end=start+unit.length
    assert.equal(characterBoundary(text,start,true),start)
    assert.equal(characterBoundary(text,end),end)
    for (let i=start+1;i<end;i++) {
      assert.equal(characterBoundary(text,i),start,unit+' start')
      assert.equal(characterBoundary(text,i,true),end,unit+' end')
    }
  }
  assert.equal(characterBoundary('好',-2),0)
  assert.equal(characterBoundary('好',40),1)
})

test('block insert menu ranks compact aliases, hides unavailable actions and keeps one copy per search', () => {
  const extras=[{id:'meeting',zh:'AI 会议速记',en:'Meeting notes',aliases:'速记员',group:'ai'}]
  const list=slashChoices('',extras)
  assert.deepEqual(list.map(s=>s.group),['suggestions','basic','database','media','advanced','ai'])
  assert.deepEqual(list[0].rows.map(c=>c.id),['meeting','bookmark','h2','page'])
  assert.deepEqual(list[1].rows.slice(0,4).map(c=>c.zh),['文本','标题 1','标题 2','标题 3'])
  const ids=(q)=>slashChoices(q,extras).flatMap(s=>s.rows.map(c=>c.id))
  for(const q of ['标题 2','标题２','二级标题','h2','##','HeaDing 2'])assert.equal(ids(q)[0],'h2',q)
  assert.equal(ids('page')[0],'page')
  assert.equal(ids('速记员')[0],'meeting')
  assert.equal(ids('饼图')[0],'chart')
  assert.deepEqual(ids('not-a-command'),[])
  const found=ids('标题')
  assert.equal(found.length,new Set(found).size)
  const limited=slashChoices('',[],false,['meeting','gone','quote','quote','page'])
  assert.equal(limited[0].rows[0].id,'quote')
  assert.equal(new Set(limited[0].rows.map(c=>c.id)).size,4)
  assert.ok(!limited.flatMap(s=>s.rows).some(c=>['meeting','gone','page'].includes(c.id)))
})

test('delayed block insertions cannot replace a deleted, edited or inaccessible source', () => {
  const previous={doc:S.doc,team:S.team}
  const target={id:'chosen',type:'text',html:'/bookmark'}
  const tail={id:'last',type:'text',html:'keep me'}
  const page={id:'p',blocks:[target,tail]}
  const source={type:target.type,html:target.html}
  try{
    S.team={canEdit:()=>true}
    S.doc={pages:{p:page}}
    assert.ok(canInsertAt(page,target,source))
    page.blocks.shift()
    assert.equal(canInsertAt(page,target,source),false)
    assert.equal(page.blocks[0],tail)
    page.blocks.unshift({...target})
    assert.equal(canInsertAt(page,target,source),false)
    page.blocks[0]=target
    target.html='a coworker wrote here'
    assert.equal(canInsertAt(page,target,source),false)
    target.html=source.html
    target.type='h1'
    assert.equal(canInsertAt(page,target,source),false)
    target.type=source.type
    S.team.canEdit=()=>false
    assert.equal(canInsertAt(page,target),false)
    S.team=null
    page.locked=true
    assert.equal(canInsertAt(page,target),false)
    page.locked=false
    S.doc.pages.p={...page}
    assert.equal(canInsertAt(page,target),false)
    S.doc=null
    assert.equal(canInsertAt(page,target),false)
  }finally{Object.assign(S,previous)}
})

test('add-block search leaves text editing to the input and waits for the composed value', () => {
  const field=new EventTarget()
  const values=[]
  bindCommandSearch(field,text=>values.push(text),e=>{
    if(e.key!=='ArrowDown')return false
    e.preventDefault()
    return true
  })
  const dispatch=(type,props={})=>field.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),props))
  for(const key of ['h','2','Backspace','Delete','ArrowLeft','ArrowRight',' ']){
    assert.equal(dispatch('keydown',{key}),true,key)
  }
  assert.equal(dispatch('keydown',{key:'v',metaKey:true}),true)
  assert.equal(dispatch('keydown',{key:'ArrowDown'}),false)
  field.value='h'
  dispatch('input')
  field.value='biaoti'
  dispatch('input',{isComposing:true})
  field.value='标题'
  dispatch('compositionend')
  field.value=''
  dispatch('input')
  assert.deepEqual(values,['h','标题',''])
})

test('adding a sibling keeps folded descendants with their owner and never replaces a structural block', () => {
  for(const type of ['toggle','bookmark','database','divider','page']){
    const parent={id:'p',type,html:'',depth:1,columns:'two',side:1,columnRatio:0.4}
    const child={id:'c',type:'text',depth:2,columns:'two',side:1}
    const grand={id:'g',type:'text',depth:3,columns:'two',side:1}
    const tail={id:'t',type:'text',depth:1}
    const rows=[parent,child,grand,tail]
    const added=[{id:'new',type:'divider'},{id:'blank',type:'text'}]
    assert.ok(placeBlocks(rows,parent,added))
    assert.deepEqual(rows.map(x=>x.id),['p','c','g','new','blank','t'])
    assert.ok(added.every(x=>x.depth===1&&x.side===1&&x.columns==='two'&&x.columnRatio===0.4))
    assert.equal(placeBlocks(rows,{...parent},added),false)
    assert.equal(rows.at(-1),tail)
    const next={id:'h',type:'h2'}
    assert.ok(placeBlocks(rows,added[1],[next],{replace:true}))
    assert.equal(next.id,'blank')
    assert.equal(rows[4],next)
  }
  // A greater depth in another slot does not make a block a descendant.
  const left={id:'l',type:'toggle',depth:1,columns:'cols',side:0}
  for(const next of [{id:'r',depth:2,columns:'cols',side:1},{id:'out',depth:2}]){
    const rows=[left,next]
    assert.ok(placeBlocks(rows,left,[{id:'new',type:'text'}]))
    assert.deepEqual(rows.map(x=>x.id),['l','new',next.id])
    assert.equal(rows[1].side,0)
  }
  const anchor={id:'a',type:'toggle',html:''}
  const items=[{id:'l',columns:'layout',side:0},{id:'r',columns:'layout',side:1}]
  const list=[anchor,{id:'child',depth:1}]
  assert.ok(placeBlocks(list,anchor,items))
  assert.deepEqual(list.map(b=>b.id),['a','child','l','r'])
  assert.equal(items[1].side,1)
})

test('a landscape keyboard leaves room for commands without moving the menu on each filter', () => {
  for(const [width,height,minVertical] of [[844,180,126],[1024,290,170],[740,210,126]]){
    const view={top:0,left:0,width,height}
    for(const x of [32,width-45]){
      const r={left:x,right:x+9,width:9,top:height/2-10,bottom:height/2+10}
      const menu=panelPosition(r,view,326,368,{vertical:true,minVertical})
      assert.ok(menu.left+326<=r.left-5||menu.left>=r.right+5)
      assert.equal(menu.maxHeight,height-16)
      assert.equal(panelPosition(r,view,326,49,{vertical:true,minVertical}).left,menu.left)
      assert.ok(menu.top>=8&&menu.top+menu.maxHeight<=height-8)
    }
  }
  const r={left:150,right:157,width:7,top:80,bottom:100}
  const view={left:0,top:0,width:315,height:180}
  for(const height of [368,52]){
    const menu=panelPosition(r,view,326,height,{vertical:true,minVertical:126})
    assert.equal(menu.maxHeight,67)
    assert.equal(menu.left,8)
    assert.ok(menu.top>=r.bottom+5)
  }
})

test('a compact command menu stays above or below its text even with room at the side', () => {
  for(const [width,height] of [[1440,900],[850,510],[390,430],[315,291]]){
    for(const top of [32,Math.floor(height/2),height-45]){
      for(const left of [10,width-38]){
        const view={top:0,left:0,width,height},r={top,left,right:left+6,bottom:top+21}
        const m=panelPosition(r,view,326,368,{vertical:true})
        assert.equal(m.left,Math.min(left,width-8-Math.min(326,width-16)))
        assert.ok(m.top>=8)
        const bottom=m.top+Math.min(368,m.maxHeight)
        assert.ok(bottom<=height-8)
        assert.ok(bottom<=top-5||m.top>=r.bottom+5)
        if(m.top<top&&top>=140){
          const short=panelPosition(r,view,326,92,{vertical:true,above:true})
          assert.equal(short.top,top-97)
        }
      }
    }
  }
})

test('chat commands restore the parked prompt range and scroll only when returning to a live field', () => {
  let enabled=true, ranges=0
  class Prompt extends EventTarget {
    ownerDocument={activeElement:this}
    isConnected=true
    disabled=false
    cursor=7
    scrollTop=65
    capture() {
      const cursor=this.cursor
      return ()=>{this.cursor=cursor;ranges++}
    }
    blur(){
      this.dispatchEvent(new Event('blur'))
      this.ownerDocument.activeElement=null
      this.cursor=-1
      this.scrollTop=0
    }
    focus(opts){
      assert.deepEqual(opts,{preventScroll:true})
      this.ownerDocument.activeElement=this
      this.dispatchEvent(new Event('focus'))
    }
  }
  const prompt=new Prompt(), focus=promptFocus(prompt,()=>enabled)
  prompt.blur()
  assert.equal(ranges,0)
  focus.resume()
  assert.equal(prompt.cursor,7)
  assert.equal(prompt.scrollTop,65)
  const restore=focus.save()
  prompt.blur()
  enabled=false
  restore()
  assert.equal(prompt.ownerDocument.activeElement,null)
  enabled=true
  prompt.disabled=true
  focus.resume()
  assert.equal(ranges,1)
  prompt.disabled=false
  prompt.isConnected=false
  focus.resume()
  assert.equal(ranges,1)
  prompt.isConnected=true
  prompt.cursor=12
  prompt.scrollTop=9
  prompt.dispatchEvent(new Event('input'))
  focus.resume()
  assert.equal(prompt.cursor,12)
  assert.equal(prompt.scrollTop,9)
  assert.equal(ranges,2)
})

test('ranges cannot follow numeric offsets across reorder, hidden columns or new controllers',()=>{
  const rows=['a','b','c'].map(id=>({id})),cols=['price','memo'].map(id=>({id}))
  const before={rows,cols},current={block:'tasks',p:'b',c:'memo',anchor:{p:'a',c:'price'}}
  const compact={block:'tasks',p:'b',c:'memo'}
  for(const [prev,order,shown,expected] of [
    [before,rows,cols,'range'],
    [before,rows.slice().reverse(),cols,'single'],
    [before,[rows[1],rows[2]],cols,'single'],
    [before,rows,cols.slice().reverse(),'single'],
    [before,rows,cols.slice(0,1),'none'],
    [before,[rows[0],rows[2]],cols,'none'],
    [null,rows,cols,'single'],
  ]){
    const sel=new SelectionModel()
    sel.selectSingle(0,0);sel.extendTo(1,1)
    const index=new Map(order.map((r,i)=>[r.id,i]))
    const result=reconcileRange(sel,current,prev,order,shown,index)
    if(expected==='none'){
      assert.equal(result,null)
      assert.deepEqual(sel.ranges,[])
    }else{
      assert.deepEqual(result,expected==='single'?compact:current)
      assert.equal(sel.allSelectedCells().length,expected==='single'?1:4)
      assert.ok(sel.isActive(index.get('b'),shown.findIndex(c=>c.id==='memo')))
    }
  }
})

test('sidebar drops respect row edges, destination kind, permission changes and the source parent lock',()=>{
  const bounds={top:80,bottom:111,height:31}
  assert.deepEqual([80,96,110].map(y=>pageDropMode(bounds,y,true)),['before','over','after'])
  assert.deepEqual([80,96,110].map(y=>pageDropMode(bounds,y,false)),['before','after','after'])
  const doc=S.doc,team=S.team
  const source={id:'folder',parent:'parent'},parent={id:'parent'},dest={id:'other'}
  const nested={id:'nested',parent:'folder'},db={id:'db',database:true}
  try{
    S.doc={pages:{parent,folder:source,other:dest,nested,db}}
    S.team={canEdit:p=>!p.locked,role:()=>5,info:{canCreate:true}}
    assert.equal(canPlacePage(source,dest),true)
    assert.equal(canPlacePage(source,null),true)
    assert.equal(canPlacePage(source,db),false)
    assert.equal(canPlacePage(source,nested),false)
    parent.locked=true
    assert.equal(canPlacePage(source,dest),false)
    parent.locked=false
    S.team.role=()=>4
    assert.equal(canPlacePage(source,dest),false)
    assert.equal(canPlacePage(source,parent),true)
    S.team.public=true
    assert.equal(canPlacePage(source,parent),false)
  }finally{
    S.doc=doc
    S.team=team
  }
})

test('only the original owner, workspace and chat can resume an in-memory draft', () => {
  const drafts = new ChatDrafts()
  const id = draftKey('first', 'owner', 'chat')
  const draft = { parts: ['sample', { id: 'p1', name: 'same name' }], files: [] }
  assert.equal(drafts.put(id, draft), true)
  for (const other of [
    draftKey('other', 'owner', 'chat'), draftKey('first', 'guest', 'chat'),
    draftKey('first', 'owner', 'other'), draftKey('first', 'owner', ''),
  ]) assert.equal(drafts.take(other), undefined)
  assert.deepEqual(drafts.take(id), draft)
  assert.equal(drafts.take(id), undefined)
  drafts.put(id, draft)
  drafts.clear()
  assert.equal(drafts.has(id), false)
})

test('new blank drafts outrank interrupted restores without losing the reserved attachment or crossing owners', () => {
  const drafts = new ChatDrafts(2, 1024)
  const key = draftKey('', 'owner', '')
  const pending = key + ':pending'
  const draft = (text) => ({
    parts: [text],
    files: [{ file: new File([text], 'same.txt', { lastModified: 8 }), text }],
  })
  const first = draft('first')
  const newer = draft('later')
  drafts.put(key, first)
  assert.equal(drafts.reserve(key, pending), first)
  for (const other of [draftKey('other', 'owner', ''), draftKey('', 'peer', ''), draftKey('', 'owner', 'chat')]) {
    assert.equal(drafts.reserve(other, other + ':pending'), undefined)
  }
  drafts.put(key, newer)
  assert.equal(drafts.reserve(key, pending), newer)
  assert.equal(drafts.take(pending, first), undefined, 'an old completion cannot consume a later draft')
  assert.equal(drafts.reserve(key, pending), newer, 'retry should not rotate the drafts')
  assert.equal(drafts.take(pending, newer).files[0].file, newer.files[0].file)
  assert.equal(drafts.reserve(key, pending), first)
  assert.equal(drafts.peek(pending).files[0].text, 'first')
  drafts.clear()
  assert.equal(drafts.reserve(key, pending), undefined)
})

test('an explicit draft swap can retry the requested draft while parking the outgoing blank', () => {
  const drafts = new ChatDrafts(2, 1024)
  const first = { parts: ['first'], files: [] }
  const outgoing = { parts: ['second'], files: [{ file: { size: 600 } }] }
  drafts.put('owner', first)
  drafts.reserve('owner', 'incoming')
  drafts.put('owner', outgoing, true)
  assert.equal(drafts.reserve('owner', 'incoming'), first)
  assert.equal(drafts.put('owner', { parts: [], files: [{ file: { size: 1100 } }] }), false)
  assert.equal(drafts.take('incoming', first), first)
  assert.equal(drafts.reserve('owner', 'incoming'), outgoing)
  assert.equal(drafts.take('incoming', outgoing), outgoing)
  assert.equal(drafts.put('other', { parts: [], files: [{ file: { size: 950 } }] }), true)
})

test('draft budgets count file handles, extracted text and prompt data and release space on replacement', () => {
  const light = { parts: [], files: [] }
  const image = (size, text = '') => ({ parts: [], files: [{ file: { size }, text }] })
  const drafts = new ChatDrafts(2, 1024)
  assert.equal(drafts.put('a', image(720)), true)
  drafts.put('b', light)
  drafts.put('a', light)
  drafts.put('c', image(720))
  assert.equal(drafts.has('a'), true)
  assert.equal(drafts.has('b'), false)
  assert.equal(drafts.put('a', image(160, '字'.repeat(130))), true)
  assert.equal(drafts.has('c'), false)
  assert.equal(drafts.put('too-large', image(1025)), false)
  assert.equal(drafts.put('text', { parts: ['x'.repeat(600)], files: [] }), false)
  drafts.clear()
  assert.equal(drafts.put('d', image(950)), true)
})

test('AI sources respect parent and database changes in a projected document', () => {
  const doc = {
    pages: {
      a: { id: 'a', blocks: [] },
      b: { id: 'b', parent: 'a', blocks: [{ type: 'database', db: 't' }] },
      child: { id: 'child', parent: 'b', db: 't', blocks: [] },
      direct: { id: 'direct', parent: 'not-in-snapshot', blocks: [] },
    },
    dbs: { t: { page: 'b', order: ['child'] } },
  }
  const pages = (id) => requestScope(doc, {}, '', false, [id], []).pages
  const dbs = () => requestScope(doc, {}, '', false, [], ['t']).dbs
  assert.deepEqual(pages('direct'), ['direct'])
  assert.deepEqual(pages('child'), ['child'])
  assert.deepEqual(dbs(), ['t'])
  assert.equal(readableSource(doc, { a: true }, 'child'), false)
  doc.pages.a.trash = true
  assert.throws(() => pages('b'), /不可用/)
  assert.throws(() => dbs(), /不可用/)
  delete doc.pages.a.trash
  doc.dbs.t.trash = true
  assert.throws(() => pages('child'), /不可用/)
  delete doc.dbs.t.trash
  doc.pages.a.parent = 'b'
  assert.throws(() => pages('child'), /不可用/)
  assert.throws(() => dbs(), /不可用/)
})

test('search treats aliases as separate terms and preserves keyboard and English ranking',()=>{
  const extra={id:'meeting',zh:'AI 会议速记',en:'AI Meeting Notes',aliases:'会议记录 速记员 录音 meeting notes',group:'ai'}
  const ids=q=>slashChoices(q,[extra]).flatMap(g=>g.rows.map(c=>c.id))
  assert.deepEqual(ids('tp'),['image'])
  for(const [q,wrong] of [['np','text'],['rc','chart'],['tp','chart'],['本普','text'],['员录','meeting'],['音m','meeting']]){
    assert.ok(!ids(q).includes(wrong),q)
  }
  assert.deepEqual(ids('表格'),['database','table'])
  assert.deepEqual(ids('table'),['table','database','toc'])
  assert.deepEqual(ids('标题２'),['h2'])
  assert.deepEqual(ids('標題 ２'),['h2'])
  for(const [q,id] of [
    ['plain paragraph','text'],['linked database','linked'],['HeaDing 2','h2'],['大标题','h1'],
    ['普通段落','text'],['##','h2'],['[]','todo'],['---','divider'],['1.','number'],['速記員','meeting'],
  ])assert.equal(ids(q)[0],id,q)
})

test('traditional names and pinyin prefixes select only available block commands',()=>{
  const extras=[
    ['meeting','AI 会议速记'],['summarize','AI 摘要区块'],['todos','提取待办区块'],
    ['block','自定义 AI 区块'],['agent','添加代理对话'],['ai','使用 AI 写作'],['build','用 AI 创建数据库'],
    ['equation','行内公式'],
  ].map(([id,zh])=>({id,zh,en:id,aliases:id==='summarize'?'总结 概要':'',group:id==='equation'?'advanced':'ai'}))
  const ids=(q,choices=extras,page=true)=>slashChoices(q,choices,page).flatMap(g=>g.rows.map(c=>c.id))
  assert.deepEqual(ids('ＡＩ'),['ai','meeting','summarize','todos','block','agent','build'])
  assert.deepEqual(ids('bt'),['h1','h2','h3'])
  assert.deepEqual(ids('biāo tí ２'),['h2'])
  for(const [q,id] of [
    ['biaoti2','h2'],['二級標題','h2'],['標題','h1'],['程式碼','code'],['摺疊','toggle'],['折疊','toggle'],
    ['待辦','todo'],['關聯','linked'],['資料庫','database'],['數據庫','database'],['連結','link'],
    ['簡單表格','table'],['兩欄','columns'],['三欄','columns3'],['目錄','toc'],['書籤','bookmark'],
    ['會議','meeting'],['總結','summarize'],['寫作','ai'],['db','todo'],['DAIMA','code'],['bg','table'],
    ['shujuku','database'],['sjk','database'],['fl','columns'],['lianglan','columns'],['sanlan','columns3'],
    ['mulu','toc'],['gongshi','equation'],['gs','equation'],['rq','date'],['jintian','date'],['huiyi','meeting'],
  ]){
    const hits=ids(q)
    assert.equal(hits[0],id,q)
    assert.equal(new Set(hits).size,hits.length,q)
    for(let i=1;i<q.length;i++)assert.ok(ids(q.slice(0,i)).length,q.slice(0,i))
  }
  for(const q of ['ym','yemian','頁面'])assert.ok(!ids(q,extras,false).includes('page'))
  for(const q of ['ai','會議','huiyi','zongjie','gongshi'])assert.deepEqual(ids(q,[]),[],q)
})

test('chart aliases select matching chart types after normalization',async()=>{
  const {chartTypeForQuery}=await import('../../public/editor.js')
  const types={
    bar:['條形圖','長條圖','tiaoxingtu','tiáo xíng tú','bar chart'],
    column:['圖表','柱狀圖','zhuzhuangtu','vertical bar'],
    line:['折線圖','曲線圖','zhexiantu','zxt','line chart'],
    donut:['環形圖','餅圖','huanxingtu','bingtu','donut chart','pie chart'],
  }
  for(const [type,terms] of Object.entries(types))for(const q of terms){
    assert.equal(slashChoices(q)[0]?.rows[0]?.id,'chart',q)
    assert.equal(chartTypeForQuery(q),type,q)
  }
  assert.equal(chartTypeForQuery('ch'),'column')
  assert.equal(chartTypeForQuery('timeline'),'column')
})



test('inserting columns preserves the source grid, its ratio and all column IDs',()=>{
  for(const count of [2,3])for(const side of [0,1,2])for(const typed of [true,false]){
    const columns='original'
    const anchor={id:'anchor',type:'text',html:typed?'/columns':'keep this',columns,side}
    const rows=[{id:'before'},...[0,1,2].map(i=>i===side?anchor:{id:'old'+i,columns,side:i,html:'kept'}),
      {id:'tail',columns:'neighbor',side:0},{id:'end',columns:'neighbor',side:1}]
    rows[1].columnRatio=38
    const original=structuredClone(rows)
    if(typed)original[1+side].html=''
    const inserted=Array.from({length:count},(_,side)=>({id:'added'+side,type:'text',columns:'new',side}))
    assert.deepEqual(columnPlacement(rows,anchor),{kind:'columns',at:4})
    assert.ok(placeBlocks(rows,anchor,inserted,{replace:typed,below:!typed}))
    assert.deepEqual(rows.slice(0,4),original.slice(0,4))
    assert.deepEqual(rows.slice(4+count),original.slice(4))
    assert.deepEqual(rows.slice(4,4+count),Array.from({length:count},(_,side)=>({
      id:'added'+side,type:'text',columns:'new',side,depth:0,
    })))
  }
})

test('a new grid follows the complete outer tree and never takes a toggle or child ID',()=>{
  for(const index of [0,1,2,3,4])for(const typed of [true,false]){
    const rows=[
      {id:'root',type:'toggle',closed:false,html:'heading'},
      {id:'parent',type:'text',depth:1,html:'parent'},
      {id:'source',type:'text',depth:2,html:'leaf'},
      {id:'nested',type:'toggle',closed:true,depth:1,html:'folded'},
      {id:'child',type:'text',depth:2,html:'hidden'},
      {id:'next',type:'text',html:'next root'},
    ]
    if(typed)rows[index].html='/columns3'
    const before=structuredClone(rows)
    if(typed)before[index].html=''
    const inserted=[0,1,2].map(side=>({id:'new'+side,side,columns:'new'}))
    assert.deepEqual(columnPlacement(rows,rows[index]),{kind:'tree',at:5})
    assert.ok(placeBlocks(rows,rows[index],inserted,{replace:typed,below:!typed}))
    assert.deepEqual(rows.map(x=>x.id),['root','parent','source','nested','child','new0','new1','new2','next'])
    assert.deepEqual(rows.filter(x=>!x.columns),before)
    assert.ok(inserted.every(x=>x.depth===0))
  }
  const target={id:'single',type:'text',html:'/columns'}
  const rows=[target,{id:'after'}]
  const layout=[{id:'a',columns:'g',side:0},{id:'b',columns:'g',side:1}]
  assert.equal(columnPlacement(rows,target),null)
  assert.equal(columnPlacement(rows,{...target}),null)
  for(const extra of [{type:'toggle'}, {type:'callout',aiSpec:{kind:'summary'}}, {type:'callout',agentId:'agent'}]){
    const owner={...target,...extra}
    assert.deepEqual(columnPlacement([owner],owner),{kind:'block',at:1})
  }
  assert.ok(placeBlocks(rows,target,layout,{replace:true}))
  assert.deepEqual(rows.map(x=>x.id),['single','b','after'])
})

test('relevance uses frequency, length and position while keeping exact titles and original prefix order', () => {
  const index = new TextIndex()
  index.set([['long','日常'.repeat(1500)+'年报'],['short','年报'],['focus','年报 年报'],['none','日常']])
  assert.deepEqual(index.search('年报',true),[['focus',0],['short',0],['long',3000]])
  assert.deepEqual(index.search('年报'),[['long',3000],['short',0],['focus',0]])
  const pages=['年报稿件','年报','我的年报','上年总结','年度总结'].map((title,i)=>({id:'p'+i,title,updated:i}))
  const batch=searchBatch(pages,'年报',new Map(),'relevance')
  batch.appendBody(()=>0,p=>p.id==='p3'?2:1)
  assert.deepEqual(batch.matches.map(m=>m.p.id),['p1','p0','p2','p3','p4'])
})

test('displayPlain fast-paths canonical palette spans and nested inline marks without DOM fallback', () => {
  assert.equal(displayPlain(''), '')
  assert.equal(displayPlain('<br>'), '')
  assert.equal(displayPlain('普通文本 a > b'), '普通文本 a > b')
  assert.equal(displayPlain('前 <b>加粗</b> <i>斜体</i> <code>x</code> <mark>高亮</mark> 后'), '前 加粗 斜体 x 高亮 后')
  assert.equal(displayPlain('<span data-mark="red" class="color-red fg-mark">红字</span>'), '红字')
  assert.equal(displayPlain('<span class="color-blue bg-mark" data-mark="blue">蓝底</span>'), '蓝底')
  assert.equal(displayPlain('<span data-mark="" class="color-green fg-mark">空标</span>'), '空标')
  assert.equal(
    displayPlain('头 <b><span data-mark="orange" class="color-orange fg-mark"><i>嵌套</i></span></b><br>二行'),
    '头 嵌套\n二行',
  )
  assert.equal(
    displayPlain('<span data-mark="purple" class="color-purple bg-mark"><b>粗紫</b></span> 与 <s>删</s>'),
    '粗紫 与 删',
  )
  // Entities, bare newline wrapper, links, scripts and unexpected attributes must fall back to plain().
  for (const fallbackCase of [
    'a &lt; b',
    '<b><br></b>',
    '<a href="https://example.com">链接</a>',
    '<span data-mark="red" class="color-red fg-mark" onclick="evil()">点我</span>',
    '<script>alert(1)</script>正文',
  ]) {
    assert.throws(() => displayPlain(fallbackCase), /createElement/, fallbackCase)
  }
})
