import test from 'node:test'
import assert from 'node:assert/strict'
import {exampleWorkspace} from '../public/seed.js'
import {compileFormula} from '../public/formula.js'
import {mergeChanges,collectMedia} from '../public/storage.js'
import {clockPart,readSpan,resizeSpan,spanValue} from '../public/calendar-range.js'
import {cell,query,col,column,renameOption,removeColumn,groupBy,calculate,parseCell,delimited,parseDelimited,
  setViewGroup,reconcileViewColumn,newView,visibleCols,validateDoc,clone,value,movePage,trashPage,trashDatabase,purgePage,purgeDatabase,restorePage,trashed,copyPage,dayKey,
  safeURL,newPage,createDB,workspace,workspaceName,windowTitle,row,setCell,canMergeBlocks,normalizeColumnGroups,shiftBlockSubtree,splicePastedBlocks,applyMultiDelta,reorderList,pageSearchText,searchTarget,inferType,normalizeDateText,parsePersonCell,personMatcher} from '../public/model.js'
function fixture(){
  const d=validateDoc(exampleWorkspace()),p=d.pages.library,b=p.blocks[1],db=d.dbs[b.db],v=b.views[0]
  return {d,p,b,db,v,first:d.pages[db.order[0]]}
}
test('first screen, view-specific filter and grouping',()=>{
  const {d,b,db,v,first}=fixture()
  const start=query(d,db,b.views[1]).length
  assert.equal(visibleCols(db,v).length,5)
  assert.ok(start>1)
  setCell(d,first,column(db,'state'),'已读')
  assert.equal(query(d,db,b.views[1]).length,start-1)
  assert.equal(query(d,db,v).length,15)
  assert.equal(groupBy(d,query(d,db,v),column(db,'state')).length,4)
  assert.equal(query(d,db,v,'blender').length,1)
  assert.equal(query(d,db,v,'阅读中').length,2)
  v.sorts=[{col:'date',desc:false}]
  assert.equal(query(d,db,v)[0].id,db.order.at(-1))
})
test('options, views and move',()=>{
  const {d,b,db,p,first}=fixture()
  const c=column(db,'state')
  renameOption(d,db,c,'待读','以后看')
  assert.equal(first.props.state,'以后看')
  assert.equal(b.views[1].filters[0].value,'以后看')
  removeColumn(d,db,c)
  assert.equal(b.views[1].filters.length,0)
  assert.equal(first.props.state,undefined)
  assert.equal(movePage(d,d.pages.desk,p.id),false)
  assert.equal(movePage(d,p,null),true)
  assert.equal(p.parent,null)
  trashPage(d,p);assert.ok(trashed(d,first))
  restorePage(d,first);assert.ok(!trashed(d,p))
  purgePage(d,p);assert.equal(d.pages[first.id],undefined)
  assert.ok(!d.dbs[db.id])
  validateDoc(d)
})
test('copy subtrees uses independent pages, rows, IDs and internal relations',()=>{
  const {d,db}=fixture()
  const desk=copyPage(d,d.pages.desk,{title:'copy'})
  const [library,projects]=desk.blocks.filter(b=>b.type==='page').map(b=>d.pages[b.page])
  const db2=d.dbs[library.blocks[1].db],tasks=d.dbs[projects.blocks[0].db]
  assert.notEqual(db.id,db2.id)
  assert.notEqual(db.order[0],db2.order[0])
  assert.equal(tasks.columns.find(c=>c.id==='reading').target,db2.id)
  assert.deepEqual(d.pages[tasks.order[0]].props.reading,[db2.order[0]])
  assert.equal(db2.order.length,db.order.length)
  validateDoc(d)
})
test('formula parser, lazy branches, precedence, functions and isolation',()=>{
  let f=s=>compileFormula(s)(k=>({估时:5,状态:'完成',标签:['A','B']})[k])
  assert.equal(f('if(prop("状态") == "完成", round(估时 * 1.1, 1), 1 / 0)'),5.5)
  assert.equal(f('2 + 3 * 4 ^ 2'),50)
  assert.equal(f('prop("标签").includes("A") and true'),true)
  assert.equal(f('dateBetween("2026-12-03","2026-12-01","days")'),2)
  assert.equal(f('if(1 < 2, "是", "否")'), '是')
  assert.throws(()=>f('constructor("alert(1)")'))
  assert.throws(()=>f('x.toString.constructor()'))
  assert.throws(()=>f('1 / 0'))
  assert.throws(()=>f('10 +'))
})
test('rollups, reverse relations, date and typed cells',()=>{
  let d=workspace(),p=newPage();d.pages[p.id]=p
  const a=d.dbs[createDB(d,p,'A',[col('title'),col('number','n',120,{id:'n'})]).db]
  const b=d.dbs[createDB(d,p,'B',[col('title'),col('relation','rows',140,{id:'rows',target:a.id,mirror:'other'}),
    col('rollup','amount',120,{id:'amount',rel:'rows',prop:'n',aggregation:'sum'})]).db]
  a.columns.push(col('relation','other',110,{id:'other',target:b.id,mirror:'rows'}))
  let x=row(d,a,'x',{n:6}),y=row(d,a,'y',{n:10}),z=row(d,b,'z')
  setCell(d,z,b.columns[1],[x.id,y.id])
  assert.equal(value(d,z,b.columns[2]),16)
  assert.deepEqual(x.props.other,[z.id])
  setCell(d,z,b.columns[1],[y.id])
  assert.deepEqual(x.props.other,[])
  assert.equal(value(d,z,b.columns[2]),10)
  assert.equal(parseCell(d,col('number'),'20%'),.2)
  assert.equal(parseCell(d,col('check'),'已完成'),true)
  assert.deepEqual(parseCell(d,col('date'),'2026-12-01 → 2026-12-03'),{start:'2026-12-01',end:'2026-12-03'})
  assert.equal(calculate([0,2,9,5],'median'),3.5)
  assert.equal(calculate([0,1,'',null],'percent'),'50%')
  assert.equal(calculate([0,1,2],'avg'),1)
  a.columns.push(col('formula','循环',150,{formula:'prop("循环")'}))
  assert.match(cell(d,x,a.columns.at(-1)),/^⚠/)
})
test('CSV/TSV preserves quotes, spaces, trailing blanks and newlines',()=>{
  const x=[['题','正文','金额','空列'],['📖,笔记','a\nb"c','42',''],['test','a\tb','-6.5','']]
  for(const sep of [',','\t'])assert.deepEqual(parseDelimited('\ufeff'+delimited(x,sep)+'\r\n',sep),x)
  assert.equal(delimited([['=1+1',-6,'@SUM()']],',',true),"'=1+1,-6,'@SUM()")
  assert.equal(safeURL('javascript:alert(1)'),'')
  assert.equal(safeURL('example.com'),'https://example.com/')
  assert.equal(safeURL('data:text/html,foo'),'')
})
test('two tab merge never silently overrides conflicting content',()=>{
  const {d}=fixture(),a=clone(d),b=clone(d)
  a.pages.library.title='A';b.pages.library.blocks[0].html='B'
  const merged=mergeChanges(d,a,b)
  assert.deepEqual(merged.conflicts,[])
  assert.equal(merged.doc.pages.library.title,'A')
  assert.equal(merged.doc.pages.library.blocks[0].html,'B')
  b.pages.library.title='other'
  assert.deepEqual(mergeChanges(d,a,b).conflicts,['pages.library.title'])
  const m={asset:'a',mime:'image/png'}
  assert.equal(collectMedia({x:m,y:[m]}).get('a').length,2)
})
test('date-specific creation follows the calendar and timeline after a column changes',async()=>{
  const {seedForView,viewDateColumn}=await import('../public/model.js')
  const {d,db}=fixture()
  const due=col('date','Due'),alternate=col('date','Backup')
  db.columns=[db.columns[0],due,alternate]
  for(const layout of ['calendar','timeline']){
    const v=newView(layout,'Dates',{date:alternate.id})
    const day='2027-01-04'
    const create=()=>seedForView(d,db,v,undefined,day)
    assert.equal(create()[alternate.id],day)
    assert.equal(seedForView(d,db,v)[alternate.id],undefined)
    for(const removed of [undefined,'gone',db.columns[0].id]){
      v.date=removed
      assert.equal(viewDateColumn(db,v),due)
      assert.deepEqual(create(),{[due.id]:day})
    }
  }
  assert.deepEqual(seedForView(d,db,newView('table'),undefined,'2027-01-04'),{})
})
test('calendar boundary edits compare actual times, including imported space separators and offsets',()=>{
  const start='2026-06-10T09:30'
  const shrink=(end:string)=>spanValue(resizeSpan({start,end},'right','2026-06-10'))
  assert.equal(clockPart('2026-06-10 9:30'),'T09:30')
  assert.equal(shrink('2026-06-12'),start)
  assert.deepEqual(shrink('2026-06-12 18:15'),{start,end:'2026-06-10 18:15'})
  assert.deepEqual(shrink('2026-06-12 06:00'),{start,end:'2026-06-11 06:00'})
  assert.deepEqual(resizeSpan({start:start+'+08:00',end:'2026-06-12T03:00Z'},'right','2026-06-10'),
    {start:start+'+08:00',end:'2026-06-10T03:00Z'})
  assert.equal(readSpan({start,end:'2026-06-10T08:30'})?.invalidEnd,true)
  assert.equal(readSpan('2026-02-30'),undefined)
})
test('date ranges stay atomic across tabs but changes to other properties still merge',()=>{
  const {d,first}=fixture(),id=first.id
  const range={start:'2026-06-10',end:'2026-06-15'}
  first.props.due=range
  const a=clone(d),b=clone(d)
  a.pages[id].props.due={...range,start:'2026-06-14'}
  b.pages[id].props.note='独立备注'
  const combined=mergeChanges(d,a,b)
  assert.deepEqual(combined.conflicts,[])
  assert.equal(combined.doc.pages[id].props.note,'独立备注')
  assert.deepEqual(combined.doc.pages[id].props.due,a.pages[id].props.due)
  b.pages[id].props.due={...range,end:'2026-06-12'}
  for(const [mine,theirs] of [[a,b],[b,a]]){
    const result=mergeChanges(d,mine,theirs)
    assert.deepEqual(result.conflicts,['pages.'+id+'.props.due'])
    assert.deepEqual(result.doc.pages[id].props.due,mine.pages[id].props.due)
  }
})
test('merges independent simultaneous appends without duplicated row numbers',()=>{
  const {d,db}=fixture(),a=clone(d),b=clone(d)
  const ra=row(a,a.dbs[db.id],'local'),rb=row(b,b.dbs[db.id],'remote')
  assert.equal(ra.num,rb.num)
  const result=mergeChanges(d,a,b),combined=result.doc.dbs[db.id]
  assert.equal(result.conflicts.length,0)
  assert.equal(combined.order.length,db.order.length+2)
  assert.ok(combined.order.includes(ra.id)&&combined.order.includes(rb.id))
  assert.notEqual(result.doc.pages[ra.id].num,result.doc.pages[rb.id].num)
  assert.equal(result.doc.pages[rb.id].num,rb.num)
})
test('sends only changed pages on ordinary edits and keeps insertion order when moving',async()=>{
  const {workspaceDelta}=await import('../public/storage.js')
  const {d,p}=fixture(),b=clone(d)
  b.pages[p.id].title='changed'
  assert.deepEqual(workspaceDelta(d,b),{pages:{[p.id]:b.pages[p.id]}})
  delete b.pages.guide
  const update=workspaceDelta(d,b)
  assert.equal(update.pages.guide,null)
  assert.deepEqual(update.page_order,Object.keys(b.pages))
})
test('restore of an inline database preserves views, excludes individually deleted rows',async()=>{
  const {trashDatabase,restoreDatabase}=await import('../public/model.js')
  const {d,db,p,b,first}=fixture(),second=d.pages[db.order[1]]
  trashPage(d,first)
  trashDatabase(d,p,b)
  p.blocks.splice(p.blocks.indexOf(b),1)
  assert.ok(db.trash&&second.trash)
  restoreDatabase(d,db)
  assert.deepEqual(p.blocks[1],b)
  assert.ok(first.trash)
  assert.ok(!second.trash&&!db.trash)
  assert.equal(query(d,db,b.views[0]).length,db.order.length-1)
})

test('nested view filters support mixed logic, changes to tags, column removal and seeds',async()=>{
  const {seedForView,activeFilters}=await import('../public/model.js')
  const d=workspace(),p=newPage('Test')
  d.pages[p.id]=p
  const b=createDB(d,p,'Table',[col('title'),col('status','阶段',150,{id:'s'}),col('number','Hours',140,{id:'n'}),col('date','Date',180,{id:'d'})])
  p.blocks=[b]
  const db=d.dbs[b.db]
  row(d,db,'A',{n:10,s:'未开始',d:dayKey()})
  row(d,db,'B',{n:30,s:'未开始'})
  row(d,db,'C',{n:25,s:'已完成'})
  row(d,db,'D',{n:40,s:'进行中'})
  const v=b.views[0]
  v.filters=[{col:'n',op:'gt',value:15},{logic:'or',filters:[{col:'s',op:'eq',value:'未开始'},{col:'s',op:'eq',value:'进行中'}]}]
  const filter=()=>query(d,db,v).map(p=>p.title)
  assert.deepEqual(filter(),['B','D'])
  renameOption(d,db,column(db,'s'),'未开始','待确认')
  assert.deepEqual(filter(),['B','D'])
  assert.deepEqual(seedForView(d,db,v),{s:'待确认'})
  v.filters[1].filters.push({col:'title',op:'contains',value:''})
  v.filters=activeFilters(v.filters)
  assert.deepEqual(filter(),['B','D'])
  validateDoc(d)
  removeColumn(d,db,column(db,'s'))
  assert.equal(v.filters.length,1)
  assert.deepEqual(filter(),['B','C','D'])
  v.filters=[{col:'d',op:'thisWeek'}]
  assert.deepEqual(filter(),['A'])
  v.filters=[{col:'d',op:'thisMonth'}]
  assert.deepEqual(filter(),['A'])
  v.filters=[{col:'d',op:'eq',value:'tomorrow'}]
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(seedForView(d,db,v).d))
})

test('sub-items stay with parents across filtering, duplicates, soft deletion and restore',async()=>{
  const {setRecordParent,recordTree}=await import('../public/model.js')
  const doc=workspace(),page=newPage('Project')
  doc.pages[page.id]=page
  const b=createDB(doc,page,'Tasks')
  page.blocks=[b]
  const db=doc.dbs[b.db]
  const a=row(doc,db,'A'),b1=row(doc,db,'B'),a1=row(doc,db,'A1'),a2=row(doc,db,'A2')
  assert.equal(setRecordParent(doc,a1,a),true)
  assert.equal(setRecordParent(doc,a2,a1),true)
  assert.equal(setRecordParent(doc,a,a2),false)
  const visible=()=>query(doc,db,b.views[0])
  assert.deepEqual(recordTree(visible()).map(r=>[r.p.title,r.depth]),[['A',0],['A1',1],['A2',2],['B',0]])
  assert.deepEqual(recordTree(visible(),p=>p===a).map(t=>t.p.title),['A','B'])
  b.views[0].subitems='children'
  assert.deepEqual(visible().map(x=>x.title),['A1','A2'])
  delete b.views[0].subitems
  trashPage(doc,a)
  assert.deepEqual(visible(),[b1])
  restorePage(doc,a)
  const another=copyPage(doc,page)
  const imported=doc.dbs[another.blocks[0].db]
  assert.equal(doc.pages[imported.order[2]].parent,imported.order[0])
  assert.equal(doc.pages[imported.order[3]].parent,imported.order[2])
  const twin=copyPage(doc,a)
  assert.equal(db.order.length,7)
  assert.equal(doc.pages[db.order[5]].parent,twin.id)
  assert.equal(doc.pages[db.order[6]].parent,db.order[5])
  assert.ok(setRecordParent(doc,a2,null))
  assert.equal(a2.parent,page.id)
  db.locked=true
  assert.equal(setRecordParent(doc,a2,a),false)
  validateDoc(doc)
})

test('branding keeps existing workspace data and custom names intact',()=>{
  const product='星念笔记 · AstraNoema'
  assert.equal(workspace().name,product)
  for(const name of ['墨页','无界笔记','星念 · AstraNoema']){
    const legacy=Object.freeze({name})
    assert.equal(workspaceName(legacy),product)
    assert.equal(workspaceName(legacy,false),name)
    assert.equal(legacy.name,name)
  }
  for(const name of ['星念','我的星念','自定义空间'])assert.equal(workspaceName({name}),name)
  assert.equal(windowTitle('新页面',product),'新页面 · 星念笔记 · AstraNoema')
  assert.equal(windowTitle('第一篇','自定义空间'),'第一篇 · 自定义空间 · 星念笔记 · AstraNoema')
  assert.equal(windowTitle('星念笔记 AI','星念笔记'),'星念笔记 AI · 星念笔记')
})

test('delete trees include every hidden descendant once and stop at the next sibling',async()=>{
  const {blockTrees,canMergeBlocks,normalizeColumnGroups,shiftBlockSubtree,splicePastedBlocks,blockRemoval}=await import('../public/model.js')
  const blocks: any[]=[{type:'text'},{type:'toggle',closed:true,depth:1},{type:'toggle',depth:2},
    {type:'text',depth:3},{type:'page',page:'child',depth:2},{type:'database',db:'db',depth:2},
    {type:'text',depth:1},{type:'text'}]
  assert.deepEqual(blockTrees(blocks,[blocks[1],blocks[2]]),blocks.slice(1,6))
  assert.deepEqual(blockTrees(blocks,[blocks[2],blocks[6]]),[blocks[2],blocks[3],blocks[6]])
  const p={id:'hub',blocks},child={id:'child',parent:p.id,blocks:[]}
  const doc: any={pages:{hub:p,child,other:{id:'other',blocks:[]}},dbs:{db:{id:'db',page:'hub',columns:[]}}}
  const plan=()=>blockRemoval(doc,p,[blocks[1]])
  assert.deepEqual(plan().children,[child])
  assert.deepEqual(plan().detached,[])
  assert.deepEqual(plan().sources,[blocks[5]])
  doc.pages.other.blocks=[{type:'text',html:'<a href="#/child?x=1">child</a>'},{type:'database',linked:true,db:'db'}]
  assert.deepEqual(plan().children,[])
  assert.deepEqual(plan().detached,[child])
  assert.deepEqual(plan().sources,[])
  blocks.push({type:'page',page:'child'})
  assert.deepEqual(plan().detached,[])
  blocks.pop()
  doc.pages.other.trash=10
  assert.deepEqual(plan().children,[child])
  assert.deepEqual(plan().detached,[])
  assert.deepEqual(plan().sources,[blocks[5]])
  doc.pages.other.trash=0
  doc.pages.other.blocks=[{type:'link',page:'child'}]
  child.blocks=[{type:'database',db:'db',linked:true}]
  assert.deepEqual(plan().detached,[child])
  assert.deepEqual(plan().sources,[])
  doc.pages.other.blocks=[]
  assert.deepEqual(plan().sources,[blocks[5]])
})

test('purgeDatabase removes trashed database, its rows and linked blocks',()=>{
  const doc=workspace('t')
  const host=newPage('宿主页')
  doc.pages[host.id]=host
  const dbBlock=createDB(doc,host,'任务表',[col('title','名称'),col('status','状态')],[newView('table','表格')])
  host.blocks=[dbBlock]
  const db=doc.dbs[dbBlock.db]
  const r1=row(doc,db,'任务 1')
  const r2=row(doc,db,'任务 2')
  const other=newPage('引用页')
  other.blocks=[{id:'lnk1',type:'database',db:db.id,linked:true,views:[newView('table','视图')]}]
  doc.pages[other.id]=other
  trashDatabase(doc,host,dbBlock)
  host.blocks=[]
  assert.ok(db.trash&&db.removed)
  assert.ok(doc.pages[r1.id]?.trash&&doc.pages[r2.id]?.trash)
  purgeDatabase(doc,db)
  assert.equal(doc.dbs[db.id],undefined)
  assert.equal(doc.pages[r1.id],undefined)
  assert.equal(doc.pages[r2.id],undefined)
  assert.deepEqual(doc.pages[other.id].blocks.map(b=>[b.type,b.html]),[['text','']])
})

test('Iter 1 (Wave 8): shiftBlockSubtree jumps whole sibling subtrees without splitting children', () => {
  const blocks: any[] = [
    { id: 'A', depth: 0 },
    { id: 'B', depth: 0 },
    { id: 'B1', depth: 1 },
    { id: 'B2', depth: 1 },
    { id: 'C', depth: 0 },
  ]
  assert.equal(shiftBlockSubtree(blocks, 0, 1), true)
  assert.deepEqual(blocks.map(x => x.id), ['B', 'B1', 'B2', 'A', 'C'])
  assert.equal(shiftBlockSubtree(blocks, 4, -1), true)
  assert.deepEqual(blocks.map(x => x.id), ['B', 'B1', 'B2', 'C', 'A'])
  assert.equal(shiftBlockSubtree(blocks, 3, -1), true)
  assert.deepEqual(blocks.map(x => x.id), ['C', 'B', 'B1', 'B2', 'A'])
  // Cannot jump across different column sides
  const cols: any[] = [
    { id: 'L', depth: 0, columns: 'g1', side: 0 },
    { id: 'R', depth: 0, columns: 'g1', side: 1 },
  ]
  assert.equal(shiftBlockSubtree(cols, 0, 1), false)
  assert.equal(shiftBlockSubtree(cols, 1, -1), false)
})

test('Iter 1 (Wave 8): canMergeBlocks blocks cross-column & code/rich merges; normalizeColumnGroups unwraps 1-column remnants', () => {
  const rich = ['text', 'h1', 'bullet', 'code']
  assert.equal(canMergeBlocks({ type: 'text', columns: 'g', side: 0 }, { type: 'text', columns: 'g', side: 1 }, rich), false)
  assert.equal(canMergeBlocks({ type: 'text', columns: 'g', side: 0 }, { type: 'text', columns: 'g', side: 0 }, rich), true)
  assert.equal(canMergeBlocks({ type: 'code' }, { type: 'text' }, rich), false)
  assert.equal(canMergeBlocks({ type: 'code' }, { type: 'code' }, rich), true)

  const blocks: any[] = [
    { id: 'a', columns: 'g1', side: 0, columnRatio: 50 },
    { id: 'b', columns: 'g2', side: 0 },
    { id: 'c', columns: 'g2', side: 2 },
  ]
  normalizeColumnGroups(blocks)
  assert.equal(blocks[0].columns, undefined)
  assert.equal(blocks[0].side, undefined)
  assert.equal(blocks[1].columns, 'g2')
  assert.equal(blocks[1].side, 0)
  assert.equal(blocks[2].side, 1)
})

test('Iter 1 (Wave 8): splicePastedBlocks preserves text before divider/table/code and after table/divider', () => {
  const rich = ['text', 'h1', 'bullet', 'code']
  const target = { id: 'b0', type: 'text', html: '', depth: 1, columns: 'g1', side: 1 }
  const parsed = [
    { id: 'p1', type: 'divider', html: '', depth: 0 },
    { id: 'p2', type: 'table', cells: [['A']], html: '', depth: 0 },
  ]
  const out = splicePastedBlocks(target, 'Hello ', ' world', parsed, rich)
  assert.equal(out.length, 4)
  assert.equal(out[0].id, 'b0')
  assert.equal(out[0].html, 'Hello ')
  assert.equal(out[0].depth, 1)
  assert.equal(out[1].type, 'divider')
  assert.equal(out[2].type, 'table')
  assert.equal(out[3].type, 'text')
  assert.equal(out[3].html, ' world')
  assert.equal(out[3].columns, 'g1')
  assert.equal(out[3].side, 1)
})

test('Iter 3 (Wave 10): applyMultiDelta preserves per-row items on bulk edit & reorderList is safe on self-drop', () => {
  // Bulk add TagC onto rows with different existing tags
  assert.deepEqual(applyMultiDelta(['TagA'], ['TagC'], []), ['TagA', 'TagC'])
  assert.deepEqual(applyMultiDelta(['TagB'], ['TagC'], []), ['TagB', 'TagC'])
  // Deduplicates primitives and file objects by asset/url
  assert.deepEqual(applyMultiDelta(['TagA'], ['TagA', 'TagC'], []), ['TagA', 'TagC'])
  assert.deepEqual(
    applyMultiDelta([{ asset: 'a1', name: '1.png' }], [{ asset: 'a1', name: '1.png' }, { asset: 'a2', name: '2.png' }], []),
    [{ asset: 'a1', name: '1.png' }, { asset: 'a2', name: '2.png' }],
  )
  // Bulk remove preserves unrelated tags
  assert.deepEqual(applyMultiDelta(['TagA', 'TagB'], [], ['TagA']), ['TagB'])

  // Option reorder self-drop must be a no-op (previously moved A to index -1)
  const opts = [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]
  assert.equal(reorderList(opts, opts[0], opts[0]), false)
  assert.deepEqual(opts.map(o => o.name), ['A', 'B', 'C', 'D'])
  assert.equal(reorderList(opts, opts[2], opts[0]), true)
  assert.deepEqual(opts.map(o => o.name), ['C', 'A', 'B', 'D'])
})

test('Iter 4 (Wave 11): movePage forbids nesting into full-page databases & pageSearchText strips table HTML and indexes bookmarks', () => {
  const doc = validateDoc(exampleWorkspace())
  const dbPage = newPage('Full DB', null, { database: true })
  doc.pages[dbPage.id] = dbPage
  dbPage.blocks = [createDB(doc, dbPage, 'Full DB')]
  const note = newPage('My Note', null)
  doc.pages[note.id] = note

  assert.equal(movePage(doc, note, dbPage.id, null), false)
  assert.equal(note.parent, null)
  assert.equal(dbPage.blocks.length, 1)

  note.blocks = [
    { id: 'b1', type: 'text', html: 'R&amp;D &lt;team&gt;' },
    { id: 'b2', type: 'table', cells: [['<b>BoldCell</b>', '<a href="https://hidden.example">LinkLabel</a>']], widths: [120, 120] },
    { id: 'b3', type: 'bookmark', name: 'Notion API Docs', url: 'https://developers.notion.com' },
  ]
  const txt = pageSearchText(doc, note)
  assert.match(txt, /R&D <team>/)
  assert.match(txt, /BoldCell/)
  assert.match(txt, /LinkLabel/)
  assert.doesNotMatch(txt, /<b>|<a href/)
  assert.match(txt, /Notion API Docs/)
  assert.match(txt, /developers\.notion\.com/)
})

test('person matching prefers IDs, distinguishes homonyms and reports partial conversions', () => {
  const match=personMatcher([
    {id:'p1',name:'同名',email:'one@example.com'},
    {id:'p2',name:'同名',email:'two@example.com'},
    {id:'inactive',name:'前成员',disabled:true},
    {id:'visitor',name:'访客',kind:'anonymous'},
    {id:'p3',name:'p1'},
    {id:'p4',name:'inactive'},
  ])
  assert.deepEqual(match('p1、TWO@example.COM，p1'),{ids:['p1','p2'],unmatched:false})
  assert.deepEqual(match('同名'),{ids:[],unmatched:true})
  assert.deepEqual(match('one@example.com, missing'),{ids:['p1'],unmatched:true})
  assert.deepEqual(match('前成员, inactive, 访客'),{ids:[],unmatched:true})
  assert.deepEqual(match('  '),{ids:[],unmatched:false})
})

test('Iter 5: normalizeDateText, parseCell date/time/range & parsePersonCell', () => {
  const doc = workspace()
  assert.equal(normalizeDateText('2026年12月25日 9:05'), '2026-12-25T09:05')
  assert.equal(normalizeDateText('2026年1月2日 → 2026年1月5日'), '2026-01-02 → 2026-01-05')
  assert.equal(inferType(['2026年12月25日 14:30', '2026年12月26日']), 'date')
  assert.equal(parseCell(doc, { type: 'date' }, '2026-12-25 14:30'), '2026-12-25T14:30')
  assert.equal(parseCell(doc, { type: 'date' }, '2026/1/5 9:05'), '2026-01-05T09:05')
  assert.equal(parseCell(doc, { type: 'date' }, '2026年12月25日 14:30'), '2026-12-25T14:30')
  assert.deepEqual(parseCell(doc, { type: 'date' }, '2026年12月25日 → 2026年12月28日'), { start: '2026-12-25', end: '2026-12-28' })
  assert.equal(parseCell(doc, { type: 'date' }, '2026-02-31'), '')
  for(const separator of [' → ',' 至 ',' ～ ',' - '])
    assert.deepEqual(parseCell(doc,{type:'date'},'2026-12-25'+separator+'2026-12-12'),
      {start:'2026-12-12',end:'2026-12-25'})
  assert.deepEqual(parseCell(doc,{type:'date'},'2026-12-25 19:30 → 2026-12-25 8:30'),
    {start:'2026-12-25T08:30',end:'2026-12-25T19:30'})

  const people = [
    { id: 'u1', name: '王宁', email: 'wn@example.com', role: 'owner' },
    { id: 'u2', name: 'Alice', email: 'alice@example.com', role: 'member' },
    { id: 'anon', name: 'Guest', email: '', role: 'anonymous' },
  ]
  assert.deepEqual(parsePersonCell('王宁，alice@example.com, Guest, 王宁', people), ['u1', 'u2'])
  assert.deepEqual(parseCell(doc, { type: 'person' }, 'Alice, u1', { people }), ['u2', 'u1'])
})

test('Iter 6: mergeChanges reports conflicts on opposite concurrent block reorders and preserves one-sided reorder', () => {
  const base = workspace()
  const p = newPage('Page', null)
  const b1 = { id: 'b1', type: 'text', html: 'A' }
  const b2 = { id: 'b2', type: 'text', html: 'B' }
  const b3 = { id: 'b3', type: 'text', html: 'C' }
  p.blocks = [b1, b2, b3]
  base.pages[p.id] = p

  const mine = clone(base)
  mine.pages[p.id].blocks = [b2, b1, b3]
  const theirs = clone(base)
  theirs.pages[p.id].blocks = [b3, b2, b1]
  const conflicting = mergeChanges(base, mine, theirs)
  assert.ok(conflicting.conflicts.some(c => c.endsWith('.blocks')))

  // One-sided reorder + concurrent append on the other side stays conflict-free
  const onlyRemoteReorder = clone(base)
  onlyRemoteReorder.pages[p.id].blocks = [b2, b1, b3]
  const localAppend = clone(base)
  localAppend.pages[p.id].blocks = [b1, b2, b3, { id: 'b4', type: 'text', html: 'D' }]
  const clean = mergeChanges(base, localAppend, onlyRemoteReorder)
  assert.deepEqual(clean.conflicts, [])
  assert.deepEqual(clean.doc.pages[p.id].blocks.map(b => b.id), ['b2', 'b1', 'b3', 'b4'])
})

test('block merge keeps the first anchor of repeated IDs, insertions, surviving edits and conflict order', () => {
  const base = workspace()
  base.pages.paper = newPage('Paper', null, { id: 'paper' })
  const version = (ids: string) => {
    const d = clone(base)
    d.pages.paper.blocks = [...ids].map(id => ({ id, type: 'text', html: id }))
    return d
  }
  const local = version('acd'), remote = version('dbxyac')
  local.pages.paper.blocks[1].html = '本地修改'
  remote.pages.paper.blocks[0].html = '远端修改'
  const merged = mergeChanges(version('abcd'), local, remote)
  assert.deepEqual(merged.conflicts, [])
  assert.deepEqual(merged.doc.pages.paper.blocks.map(b => b.html), ['远端修改', 'x', 'y', 'a', '本地修改'])
  // Repeats in a historical order must not disappear or move an insertion to the last identical ID.
  const repeated = mergeChanges(version('ab'), version('bbaba'), version('zaaybx'))
  assert.deepEqual(repeated.conflicts, ['pages.paper.blocks'])
  assert.equal(repeated.doc.pages.paper.blocks.map(b => b.id).join(''), 'zbxbayba')
})

test('merging a removed outer lane keeps both nested lanes and an independent edit', () => {
  const base = workspace()
  base.pages.paper = newPage('Paper', null, { id: 'paper', blocks: [
    ...[0, 1].map(side => ({
      id: 'left' + side, type: 'text' as const, html: 'nested' + side, columns: 'outer', side: 0,
      columnWidths: [3, 1], columnPath: [{ id: 'inner', side, widths: [1, 2] }],
    })),
    { id: 'right', type: 'text', html: 'other', columns: 'outer', side: 1, columnWidths: [3, 1] },
  ] })
  const local = clone(base), remote = clone(base)
  local.pages.paper.blocks[1].html = '改'
  remote.pages.paper.blocks.pop()
  const result = mergeChanges(base, local, remote)
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(result.doc.pages.paper.blocks.map(b => [b.id, b.html, b.columns, b.side, b.columnWidths, b.columnPath]), [
    ['left0', 'nested0', 'inner', 0, [1, 2], undefined],
    ['left1', '改', 'inner', 1, [1, 2], undefined],
  ])
  assert.equal(base.pages.paper.blocks[0].columns, 'outer')
})

test('an independent tail edit survives a long contiguous insert without reordering its siblings', () => {
  const base = workspace()
  const rows = Array.from({ length: 2049 }, (_, i) => ({ id: 'old' + i, type: 'text' as const, html: String(i) }))
  const list = Array.from({ length: 2048 }, (_, i) => ({ id: 'new' + i, type: 'bullet' as const, html: String(i) }))
  base.pages.paper = newPage('Paper', null, { id: 'paper', blocks: rows })
  const local = clone(base), remote = clone(base)
  local.pages.paper.blocks.splice(1024, 0, ...list)
  remote.pages.paper.blocks.at(-1)!.html = '末行'
  const result = mergeChanges(base, local, remote)
  assert.deepEqual(result.conflicts, [])
  const merged = result.doc.pages.paper.blocks
  assert.deepEqual(merged.map(b => b.id), local.pages.paper.blocks.map(b => b.id))
  assert.equal(merged.at(-1)!.html, '末行')
})

test('merging ordered IDs preserves runs after a removed predecessor, repeats and conflicts', () => {
  const combine = (initial: string[], local: string[], remote: string[]) => {
    const doc = workspace()
    const result = mergeChanges(
      {...doc,favorites:initial},
      {...doc,favorites:local},
      {...doc,favorites:remote},
    )
    return [result.doc.favorites,result.conflicts]
  }
  assert.deepEqual(combine(['a','b','c'],['a','b','x','y','c'],['a','c','z']),
    [['x','y','a','c','z'],[]])
  assert.deepEqual(combine(['a','b'],['a','x','x','y','b'],['a','z','z','b']),
    [['a','x','y','z','z','b'],[]])
  assert.deepEqual(combine(['a','b','c'],['b','a','c'],['c','b','a']),
    [['b','a','c'],['favorites']])
  assert.deepEqual(combine([],['one','two'],['three','four']),
    [['one','two','three','four'],[]])
  const many = Array.from({length:10000},(_,i)=>'page'+i)
  const inserts = Array.from({length:2500},(_,i)=>'insert'+i)
  const merged = combine(many,[many[0],...inserts,...many.slice(1)],[...many,'end'])
  assert.deepEqual(merged,[[many[0],...inserts,...many.slice(1),'end'],[]])
})

test('moving selections respects parents, intact columns, relative order and depth limits',async()=>{
  const {shiftSelectedBlocks,indentTrees,blockTrees,extractTrees}=await import('../public/model.js')
  const p={id:'p'},a={id:'a',depth:1},b={id:'b',depth:1}
  const left={id:'l',columns:'grid',side:0},right={id:'r',columns:'grid',side:1}
  const q={id:'q'},blocks=[p,a,b,left,right,q]
  assert.equal(shiftSelectedBlocks(blocks,[a,b],1),false)
  assert.equal(shiftSelectedBlocks([p,a,b,q],[a,q],-1),false)
  assert.equal(shiftSelectedBlocks(blocks,[left,right],1),true)
  assert.deepEqual(blocks.map(x=>x.id),['p','a','b','q','l','r'])
  assert.equal(indentTrees(blocks,[right],1),false)
  const deep=[{depth:0},{depth:0},{depth:8}]
  assert.equal(indentTrees(deep,deep.slice(1),1),false)
  assert.deepEqual(deep.map(b=>b.depth),[0,0,8])
  const page={blocks:[p,a,{depth:2},b,left,right,q]}
  const tree=blockTrees(page.blocks,[a,left,right])
  extractTrees(page,tree,{blocks:[{columns:'grid'}]})
  assert.notEqual(tree[2].columns,'grid')
  assert.equal(tree[2].columns,tree[3].columns)
  assert.deepEqual(tree.map(x=>x.depth||0),[0,1,0,0])
  assert.deepEqual(tree.slice(2).map(x=>x.side),[0,1])
  assert.deepEqual(page.blocks,[p,b,q])
})

test('duplicated blocks retain their original parent and remap only internal references',async()=>{
  const {duplicateTrees,blockTrees}=await import('../public/model.js')
  const {d,p}=fixture()
  const child=newPage('Child',p.id)
  d.pages[child.id]=child
  const nested={id:'nested',type:'text',depth:1}
  const toggle={id:'folded',type:'toggle',closed:true}
  p.blocks.push(nested,toggle,{id:'link',type:'link',depth:1,page:child.id},
    {id:'sub',type:'page',depth:1,page:child.id},{id:'outside',type:'link',depth:1,page:'desk'})
  const original=p.blocks.slice()
  const copies=duplicateTrees(d,p,blockTrees(p.blocks,[nested,toggle]),' copy')
  assert.equal(p.blocks.indexOf(copies[0]),p.blocks.indexOf(nested)+1)
  assert.equal(p.blocks.indexOf(copies[1]),p.blocks.indexOf(original.at(-1))+1)
  assert.notEqual(copies[2].page,child.id)
  assert.equal(copies[2].page,copies[3].page)
  assert.equal(d.pages[copies[2].page].parent,p.id)
  assert.equal(copies[4].page,'desk')
  assert.equal(original.at(-3).page,child.id)
})

test('a closed toggle keeps its identity before pasted headings or tables',()=>{
  const toggle={id:'t',type:'toggle',closed:true,depth:1,columns:'g',side:1}
  for(const first of [{type:'h2',html:'heading'},{type:'table',cells:[['1','2']]}]){
    const next=splicePastedBlocks(toggle,'a','b',[first,{type:'text',html:'tail',depth:1}],['text','toggle','h2'])
    assert.deepEqual(next[0],{...toggle,html:'a'})
    assert.equal(next[1].type,first.type)
    assert.equal(next[1].depth,1)
    assert.equal(next[2].html,'tailb')
    assert.ok(next.every(x=>x.columns==='g'&&x.side===1))
  }
})

test('copying a database keeps templates, children, filters, mentions and relations in the correct database',()=>{
  const doc=workspace(),p=newPage('Tasks')
  doc.pages[p.id]=p
  const src=createDB(doc,p),db=doc.dbs[src.db]
  p.blocks=[src]
  const people=createDB(doc,p),peopleDB=doc.dbs[people.db]
  const person=row(doc,peopleDB,'Owner')
  db.subitems=true
  const own=col('relation','Task',120,{target:db.id})
  const outside=col('relation','Owner',120,{target:peopleDB.id,mirror:'backlink'})
  db.columns.push(own,outside)
  const parent=row(doc,db,'Parent')
  row(doc,db,'Child',{[own.id]:[parent.id],[outside.id]:[person.id]},{parent:parent.id})
  const removed=row(doc,db,'Removed')
  row(doc,db,'Hidden',{}, {parent:removed.id})
  trashPage(doc,removed)
  db.default=row(doc,db,'Template',{}, {template:true}).id
  src.views[0].filters=[{filters:[{col:own.id,op:'contains',value:parent.id}]}]
  const anchor='<a href="#/'+parent.id+'" data-ref="'+parent.id+'">Parent</a>'
  const remote='<a href="https://example.invalid/#/'+parent.id+'">External</a>'
  p.blocks.push({id:'txt',type:'text',html:anchor+remote},{id:'table',type:'table',cells:[[anchor]]})
  const copied=copyPage(doc,p)
  const copy=doc.dbs[copied.blocks[0].db]
  assert.equal(copy.order.length,2)
  assert.equal(copy.default,copy.templates[0])
  assert.notEqual(copy.default,db.default)
  const [newParent,newChild]=copy.order
  assert.equal(doc.pages[newChild].parent,newParent)
  assert.deepEqual(doc.pages[newChild].props[own.id],[newParent])
  assert.deepEqual(doc.pages[newChild].props[outside.id],[person.id])
  assert.equal(column(copy,outside.id).mirror,undefined)
  assert.equal(outside.mirror,'backlink')
  assert.equal(copied.blocks[0].views[0].filters[0].filters[0].value,newParent)
  assert.equal(copied.blocks[1].html,anchor.replaceAll(parent.id,newParent)+remote)
  assert.equal(copied.blocks[2].cells[0][0],anchor.replaceAll(parent.id,newParent))
  assert.equal(p.blocks[1].html,anchor+remote)
})

test('sidebar moves keep existing block anchors, prose and mixed column slots intact',async()=>{
  const {children}=await import('../public/model.js')
  const doc=workspace(),left=newPage('A'),right=newPage('B')
  const first=newPage('First',left.id),last=newPage('Last',left.id)
  const nested=newPage('Nested',first.id)
  for(const p of [right,last,left,nested,first])doc.pages[p.id]=p
  const link=(id,child,side)=>({id,type:'page',page:child.id,columns:'pair',side,depth:side})
  const body={id:'body',type:'text',html:'keep'}
  left.blocks=[link('early',first,0),body,link('late',last,1)]
  const ids=()=>children(doc,left.id).map(p=>p.id)
  const before=structuredClone(left.blocks)
  assert.deepEqual(ids(),[first.id,last.id])
  assert.equal(movePage(doc,first,left.id,last.id),true)
  assert.deepEqual(left.blocks,before)
  assert.equal(movePage(doc,last,left.id,first.id),true)
  assert.deepEqual(left.blocks,[link('late',last,0),body,link('early',first,1)])
  assert.deepEqual(ids(),[last.id,first.id])
  assert.equal(movePage(doc,first,nested.id),false)
  left.locked=true
  assert.equal(movePage(doc,first,right.id),false)
  left.locked=false
  assert.equal(movePage(doc,first,right.id),true)
  assert.deepEqual(ids(),[last.id])
  assert.equal(nested.parent,first.id)
  assert.equal(right.blocks.at(-1).page,first.id)
  assert.equal(right.blocks.at(-1).columns,undefined)
  assert.equal(left.blocks[0].columns,undefined)
  assert.equal(left.blocks[1],body)
})

test('only a newly unreachable table follows its final visible link to Trash',async()=>{
  const {blockRemoval,trashDetachedTable,restoreDatabase,referencedTables}=await import('../public/model.js')
  const d=workspace('t')
  const host=newPage('Host'),other=newPage('Links'),extra=newPage('Spare')
  for(const p of [host,other,extra])d.pages[p.id]=p
  const source=createDB(d,host,'Tasks'),db=d.dbs[source.db],record=row(d,db,'A')
  const spare=createDB(d,extra,'Already detached')
  const link={...clone(source),linked:true,id:'view-1'}
  host.blocks=[source]
  other.blocks=[link]
  assert.deepEqual(blockRemoval(d,host,[source]).sources,[])
  host.blocks=[]
  assert.deepEqual(referencedTables(d,host),[db])
  const plan=()=>blockRemoval(d,other,[link]).orphans
  assert.deepEqual(plan(),[db])
  d.favorites=[record.id]
  assert.deepEqual(plan(),[])
  d.favorites=[]
  d.home=record.id
  assert.deepEqual(plan(),[])
  d.home=null
  const paths=[
    {type:'link',page:record.id},
    {type:'text',html:'<a href="#/'+record.id+'">Task</a>'},
    {type:'table',cells:[['<span data-ref="'+record.id+'">Task</span>']]},
  ]
  for(const path of paths){
    other.blocks=[link,path]
    assert.deepEqual(plan(),[])
    other.blocks=[path]
    assert.deepEqual(blockRemoval(d,other,[path]).orphans,[db])
  }
  other.blocks=[]
  trashDetachedTable(d,db)
  assert.ok(db.trash&&d.pages[record.id].trash)
  assert.equal(d.dbs[spare.db].trash,undefined)
  restoreDatabase(d,db)
  assert.equal(host.blocks.at(-1).db,db.id)
  assert.equal(host.blocks.at(-1).linked,undefined)
  assert.equal(d.pages[record.id].trash,undefined)
})

test('cross-database relations and explicit database pages stay live when a linked view goes away',async()=>{
  const {blockRemoval,referencedTables}=await import('../public/model.js')
  const d=workspace('demo'),host=newPage('Host'),peer=newPage('Peer'),ref=newPage('Ref')
  for(const page of [host,peer,ref])d.pages[page.id]=page
  const src=createDB(d,host),db=d.dbs[src.db],link={...src,id:'linked',linked:true}
  const other=createDB(d,peer)
  peer.blocks=[other]
  ref.blocks=[link]
  const rel=col('relation','Connection',140,{target:db.id})
  d.dbs[other.db].columns.push(rel)
  assert.deepEqual(blockRemoval(d,ref,[link]).orphans,[])
  const inbound=new Set()
  assert.deepEqual(referencedTables(d,host,null,inbound),[db])
  assert.deepEqual(inbound,new Set([ref.id,peer.id]))
  d.dbs[other.db].columns.pop()
  assert.deepEqual(blockRemoval(d,ref,[link]).orphans,[db])
  host.database=src.db
  assert.deepEqual(blockRemoval(d,ref,[link]).orphans,[])
  delete host.database
  host.blocks=[src]
  assert.deepEqual(blockRemoval(d,ref,[link]).orphans,[])
  ref.blocks=[]
  assert.deepEqual(referencedTables(d,host),[])
})

test('restoring a nested table uses its original parent when present, otherwise keeps unrelated folds intact',async()=>{
  const {block,restoreDatabase}=await import('../public/model.js')
  for(const sameParent of [true,false]){
    const d=workspace('demo'),p=newPage('Host')
    d.pages[p.id]=p
    const toggle=block('toggle','Group',{closed:true})
    const b={...createDB(d,p),depth:1},db=d.dbs[b.db]
    const sibling=block('text','Other',{depth:1}),second=block('toggle','Group',{closed:true})
    p.blocks=[toggle,b,sibling]
    trashDatabase(d,p,b)
    p.blocks=[sameParent?toggle:second,sibling]
    restoreDatabase(d,db)
    const restored=p.blocks.find(item=>item.id===b.id)
    assert.equal(restored.depth||0,sameParent?1:0)
    assert.equal(p.blocks.indexOf(restored),sameParent?1:2)
    assert.equal(sibling.depth,1)
  }
})


test('an external view of a detached nested table keeps the row that owns it live',async()=>{
  const {block,blockRemoval,referencedTables}=await import('../public/model.js')
  for(const outside of ['view','record','note','none']){
    const d=workspace('nested'),host=newPage('Alpha'),gamma=newPage('Gamma')
    for(const p of [host,gamma])d.pages[p.id]=p
    const source=createDB(d,host,'Projects'),outer=d.dbs[source.db],project=row(d,outer,'Project')
    const nested=createDB(d,project,'Tasks'),inner=d.dbs[nested.db],task=row(d,inner,'Task')
    const note=newPage('Task notes',task.id)
    d.pages[note.id]=note
    task.blocks=[block('page','',{page:note.id})]
    project.blocks=[block('text','Project body')]
    const link=(id)=>({...clone(nested),id,linked:true,views:[newView()]})
    const group=block('toggle','Source group',{closed:true}),tail=block('text','Sibling')
    host.blocks=[group,{...source,depth:1},{...link('nested-view'),depth:1},tail]
    if(outside==='view')gamma.blocks=[link('gamma-view')]
    if(outside==='record')gamma.blocks=[block('link','',{page:task.id})]
    if(outside==='note')gamma.blocks=[block('text','',{html:'<a href="#/'+note.id+'">detail</a>'})]
    const plan=blockRemoval(d,host,[group])
    assert.deepEqual(plan.items,host.blocks.slice(0,3))
    assert.deepEqual(plan.sources,outside==='none'?[host.blocks[1]]:[],outside)
    assert.deepEqual(plan.orphans,outside==='none'?[inner]:[],outside)
    const refs=new Set()
    assert.deepEqual(new Set(referencedTables(d,host,null,refs)),outside==='none'?new Set():new Set([inner,outer]))
    assert.deepEqual(refs,outside==='none'?new Set():new Set([gamma.id]))
  }
})

test('a cycle of linked tables needs an incoming root to survive removal',async()=>{
  const {block,blockRemoval,referencedTables}=await import('../public/model.js')
  const d=workspace('cycle'),host=newPage('Host'),peer=newPage('Peer')
  for(const p of [host,peer])d.pages[p.id]=p
  const a=createDB(d,host,'A'),b=createDB(d,host,'B')
  d.dbs[a.db].columns.push(col('relation','To B',140,{target:b.db}))
  d.dbs[b.db].columns.push(col('relation','To A',140,{target:a.db}))
  const group=block('toggle','Group')
  host.blocks=[group,{...a,depth:1},{...b,depth:1}]
  const plan=()=>blockRemoval(d,host,[group])
  assert.deepEqual(plan().sources,host.blocks.slice(1))
  assert.deepEqual(referencedTables(d,host),[])
  peer.blocks=[{...clone(a),id:'outside',linked:true,views:[newView()]}]
  assert.deepEqual(plan().sources,[])
  assert.deepEqual(new Set(referencedTables(d,host)),new Set([d.dbs[a.db],d.dbs[b.db]]))
  peer.trash=123
  assert.deepEqual(plan().sources,host.blocks.slice(1))
})

test('restoring a nested database cannot strand it in an outer database still in Trash',async()=>{
  const {block,restoreDatabase,referencedTables}=await import('../public/model.js')
  const d=workspace('nested restore'),host=newPage('Alpha')
  d.pages[host.id]=host
  const source=createDB(d,host,'Outer'),outer=d.dbs[source.db],parent=row(d,outer,'Parent')
  const nested=createDB(d,parent,'Inner'),inner=d.dbs[nested.db],task=row(d,inner,'Task')
  host.blocks=[source]
  parent.blocks=[nested]
  trashDatabase(d,parent,nested)
  parent.blocks=[block()]
  trashDatabase(d,host,source)
  host.blocks=[block()]
  restoreDatabase(d,inner)
  // Restoring the ancestry or requiring the outer restore first are both safe.
  if(inner.trash){
    assert.ok(outer.trash&&parent.trash&&task.trash)
    restoreDatabase(d,outer)
    restoreDatabase(d,inner)
  }
  assert.ok(!outer.trash&&!parent.trash&&!inner.trash&&!task.trash)
  assert.ok(host.blocks.some(b=>b.db===outer.id&&!b.linked))
  assert.ok(parent.blocks.some(b=>b.db===inner.id&&!b.linked))
  assert.equal(task.parent,parent.id)
  assert.equal(referencedTables(d,host).length,0)
})

test('numeric cells validate complete currency, grouped decimal and percentage inputs',()=>{
  const parse=(raw,format='plain')=>parseCell(null,{type:'number',format},raw)
  const samples=[
    ['US$12.50',12.5],['-CN¥10.25',-10.25],['JP¥1,234',1234],['£56.75',56.75],['€34.50',34.5],
    [' ￥１２，３４５．６７ ',12345.67],['－￥５．５０',-5.5],['USD\u00a0-1,234.56',-1234.56],
    ['+1,000,000.25',1000000.25],['.25',.25],['1e-7',1e-7],['19.9%',.199],['-19.9%',-.199],
    ['−２０．５％',-.205],['1.25e-1%',.00125],['0.199',.199],['-0',0],['-0%',0],['-¥0.00',0],
  ]
  for(const [text,value] of samples)assert.equal(parse(text),value,String(text))
  assert.equal(parse('19.9','percent'),19.9,'plain clipboard values already use the stored scale')
  for(const input of [
    '', ' ', '$','¥','￥','€','£','US$','%','%%','1%2','20%%','¥10%','1$2','3¥4','10€','--5','-£-5',
    '$¥123','EUR €5','1,2,3','1,,234','1,23.40','1,2345','1234,567','1.2,345','￥１２，３４','12 34',
    '.',',','NaN','Infinity','0x10','0b11','2e','1e999','1e-999','10元','12abc',
  ])assert.equal(parse(input),'',input)
})

test('table currency and percentage display round-trips in both languages and hides negative zero',async()=>{
  const {formatNumber}=await import('../public/properties.js')
  const {pref}=await import('../public/ui.js')
  const lang=pref.lang
  try{
    for(const locale of ['zh','en']){
      pref.lang=locale
      for(const format of ['plain','comma','CNY','USD','EUR','JPY','GBP','percent']){
        const c={type:'number',format}
        assert.equal(formatNumber(-0,c),formatNumber(0,c),format)
        if(format!=='plain'){
          assert.equal(formatNumber(-1e-8,c),formatNumber(0,c),format)
          assert.notEqual(formatNumber(-.0001,c),formatNumber(0,c),format)
        }
        for(const value of [-1234.5678,0,12.5,.199,-.199]){
          const text=formatNumber(value,c)
          assert.equal(parseCell(null,c,text),value,locale+' '+format+' '+text)
        }
      }
    }
  }finally{pref.lang=lang}
})

test('search resolves the live block boundary with normalized spacing and single-pass entities', () => {
  const doc = workspace()
  const p = newPage('Test')
  p.blocks = [
    {id:'first',type:'text',html:'İstanbul &amp;lt;beta&amp;gt; 🙂'},
    {id:'second',type:'text',html:'O&#x27;Brien<br>海　边'},
    {id:'empty',type:'text',html:'<br>'},
    {id:'grid',type:'table',cells:[['<strong>格子甲</strong>', '新词']]},
    {id:'bookmark',type:'bookmark',name:'站点乙',url:'https://example.test/'},
  ]
  assert.equal(pageSearchText(doc,p),"İstanbul &lt;beta&gt; 🙂 O'Brien 海 边 格子甲 新词 站点乙 https://example.test/")
  assert.equal(searchTarget(doc,p,'<beta>'),null)
  assert.deepEqual(searchTarget(doc,p,'&lt;beta&gt;'),{block:'first'})
  assert.deepEqual(searchTarget(doc,p,"o'brien"),{block:'second'})
  assert.deepEqual(searchTarget(doc,p,'边 格子甲'),{block:'second'})
  assert.deepEqual(searchTarget(doc,p,'新词'),{block:'grid'})
  assert.deepEqual(searchTarget(doc,p,'example.test'),{block:'bookmark'})
  p.blocks.reverse()
  assert.deepEqual(searchTarget(doc,p,'海 边'),{block:'second'})
  for (const space of ['\t','\n','　','\u00a0','\u202f','\u2028','&nbsp;']) {
    p.blocks=[{id:'solo',type:'text',html:' 甲'+space+'乙 '}]
    assert.equal(pageSearchText(doc,p),'甲 乙')
    p.blocks.push({id:'tail',type:'text',html:''})
    assert.equal(pageSearchText(doc,p),'甲 乙')
  }
})

test('purging a record cleans only permitted incoming relations',()=>{
  const d=workspace(),host=newPage()
  d.pages[host.id]=host
  const source=d.dbs[createDB(d,host,'A',[col('title')]).db]
  const db=d.dbs[createDB(d,host,'B',[col('title'),
    col('relation','Writable',120,{id:'yes',target:source.id}),
    col('relation','Locked',120,{id:'no',target:source.id})]).db]
  const a=row(d,source,'a'),b=row(d,source,'b')
  const links=[a.id,b.id]
  const editable=row(d,db,'Editable',{yes:[...links],no:[...links]})
  const locked=row(d,db,'Read only',{yes:[...links],no:[...links]})
  const snapshot=clone(locked)
  purgePage(d,a,undefined,(p,c)=>p===editable&&c?.id==='yes')
  assert.deepEqual(editable.props.yes,[b.id])
  assert.deepEqual(editable.props.no,links)
  assert.deepEqual(locked,snapshot)
  assert.deepEqual(source.order,[b.id])
})

test('changing or removing the primary group cannot revive a stale subgroup', () => {
  const v = newView('table','Tasks',{group:'status',subGroup:'priority'})
  setViewGroup(v,'category')
  assert.equal(v.subGroup,'priority')
  setViewGroup(v,'priority')
  assert.equal(v.group,'priority')
  assert.ok(!('subGroup' in v))
  v.subGroup='status'
  setViewGroup(v,'')
  setViewGroup(v,'category')
  assert.ok(!('subGroup' in v))
  for(const type of [undefined,'file']){
    v.group='status'
    v.subGroup='priority'
    reconcileViewColumn(v,'status',type)
    assert.ok(!('group' in v)&&!('subGroup' in v))
  }
})
