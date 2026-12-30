import test from 'node:test'
import assert from 'node:assert/strict'
import {workspace,newPage,createDB,col,row,setCell,copyPage,value,newView,renameOption} from '../public/model.js'
import {rectangle,colorCells} from '../public/cells.js'

function pair(){
  const doc=workspace(), host=newPage('Tasks')
  doc.pages[host.id]=host
  const table=(name,cols=[])=>{
    const b=createDB(doc,host,name,[col('title'),...cols])
    host.blocks.push(b)
    return doc.dbs[b.db]
  }
  const tasks=table('Tasks')
  tasks.subitems=true
  const back=col('relation','Tasks',120,{id:'tasks',target:tasks.id,mirror:'project'})
  const count=col('rollup','Total',120,{rel:'tasks',prop:'title',aggregation:'count'})
  const projects=table('Projects',[back,count])
  const project=col('relation','Project',120,{id:'project',target:projects.id,mirror:'tasks'})
  tasks.columns.push(project)
  const item=row(doc,projects,'Project')
  return {doc,host,tasks,project,back,count,item}
}
test('BUG-001: duplicating a tree updates reverse links and cached rollups',()=>{
  const {doc,tasks,project,count,item}=pair()
  const a=row(doc,tasks,'A'), b=row(doc,tasks,'B',{}, {parent:a.id})
  for(const p of [a,b])setCell(doc,p,project,[item.id])
  assert.equal(value(doc,item,count),2)
  const copy=copyPage(doc,a)
  assert.equal(value(doc,item,count),4)
  assert.deepEqual(item.props.tasks,tasks.order)
  assert.equal(doc.pages[tasks.order[3]].parent,copy.id)
})
test('BUG-002: prune deleted option branches, preserving siblings and unary rules',()=>{
  const {doc,host,tasks}=pair()
  const c=col('select','Priority',120,{id:'priority',options:[{name:'A'},{name:'B'}]})
  tasks.columns.push(c)
  const a={col:c.id,op:'eq',value:'A'}, b={...a,value:'B'}, empty={col:c.id,op:'empty'}
  const v=newView('board','Status',{filters:[{logic:'or',filters:[{...a},{...b}]},empty],colors:[{...a,color:'red'}]})
  host.blocks.find(b=>b.db===tasks.id).views.push(v)
  renameOption(doc,tasks,c,'A','')
  assert.deepEqual(v.filters,[{logic:'or',filters:[b]},empty])
  assert.deepEqual(v.colors,[])
})
test('BUG-007: default color is a no-op on a plain cell',()=>{
  const b={cells:[['A1']]}
  colorCells(b,rectangle(0,0),'')
  assert.deepEqual(b,{cells:[['A1']]})
})
test('BUG-008: an occupied single reverse link cannot accept a second row',()=>{
  const {doc,tasks,project,back,item}=pair()
  back.single=true
  const a=row(doc,tasks,'A'),b=row(doc,tasks,'B')
  for(const p of [a,b])setCell(doc,p,project,[item.id])
  assert.deepEqual(item.props.tasks,[a.id])
  assert.equal(b.props.project,undefined)
})

import {inlineMarkup} from '../public/markdown-inline.js'
import {compileFormula,renameFormulaReferences} from '../public/formula.js'
import {cell,trashPage,query,groupBy,calculateColumn,duplicateTrees,extractTrees,purgePage,pageSearchText} from '../public/model.js'
import {transformAxis} from '../public/cells.js'

test('BUG-014/028: inline Markdown keeps wildcards, math, nested emphasis and code distinct',()=>{
  for(const s of ['公式 2 * 3 * 4 = 24','支持 *.js 和 *.ts 文件'])assert.equal(inlineMarkup(s),s)
  assert.equal(inlineMarkup('**粗体包含 *斜体* 文字**'),'<strong>粗体包含 <em>斜体</em> 文字</strong>')
  assert.equal(inlineMarkup('$x^2$'),'<span data-bl-equation="1">x^2</span>')
  assert.equal(inlineMarkup('`$x^2$`'),'<code>$x^2$</code>')
})

test('BUG-030/031: text across markup stays together and mentions use the visible name',()=>{
  const {host,item,doc}=pair()
  host.blocks=[{type:'text',html:'半<b>月</b>报<br>看<a data-ref="'+item.id+'">Old</a>'}]
  item.title='Fresh'
  assert.equal(pageSearchText(doc,host),'半月报 看Fresh')
})
test('BUG-032/047: trashing the relation target updates search, group, filter and a warm aggregate',()=>{
  const {doc,tasks,project,item}=pair()
  const a=row(doc,tasks,'Row')
  setCell(doc,a,project,[item.id])
  const f=newView('table','Empty',{filters:[{col:'project',op:'empty'}]})
  const v=newView('table','Search')
  assert.equal(calculateColumn(doc,tasks,[a],project,'filled'),1)
  assert.deepEqual(query(doc,tasks,f),[])
  assert.deepEqual(query(doc,tasks,v,'Project'),[a])
  trashPage(doc,item)
  assert.deepEqual(cell(doc,a,project),[])
  assert.deepEqual(query(doc,tasks,v,'Project'),[])
  assert.deepEqual(query(doc,tasks,f),[a])
  assert.equal(groupBy(doc,[a],project)[0][0],'')
  assert.equal(calculateColumn(doc,tasks,[a],project,'filled'),0)
})
test('BUG-033/049: rollups display relation names and deduplicate equal date ranges',()=>{
  const {doc,tasks,project,item}=pair()
  const dates=col('date','Period',100,{id:'period'})
  tasks.columns.push(dates)
  for(const t of ['first','second']){
    const a=row(doc,tasks,t,{period:{start:'2026-12-01',end:'2026-12-10'}})
    setCell(doc,a,project,[item.id])
  }
  const list=(prop,aggregation)=>value(doc,item,col('rollup','List',120,{rel:'tasks',prop,aggregation}))
  assert.deepEqual(list('project','uniqueValues'),['Project'])
  assert.equal(list('period','unique'),1)
  assert.deepEqual(list('period','uniqueValues'),[{start:'2026-12-01',end:'2026-12-10'}])
})
test('BUG-046: all dateBetween units allow singular forms and reject unknown units',()=>{
  const between=unit=>compileFormula('dateBetween("2026-06-01", "2025-01-01", "'+unit+'")')(()=>0)
  for(const unit of ['second','minute','hour','day','week','month','quarter','year'])assert.equal(between(unit),between(unit+'s'))
  assert.equal(between('month'),17)
  assert.throws(()=>between('fortnight'),/日期单位无效/)
})
test('BUG-048: rename follows the referenced table and respects locally bound variables',()=>{
  const {doc,tasks,item}=pair()
  const other=doc.dbs[item.db]
  const rename=(s,target=other)=>renameFormulaReferences(s,doc.dbs,tasks,target,'Price','Unit Price')
  assert.equal(rename('Price + let(Price, 5, Price)',tasks),'prop("Unit Price") + let(Price, 5, Price)')
  assert.equal(rename('Price + Project.map(current.Price + current.prop("Price")).sum()'),
    'Price + Project.map(current.prop("Unit Price") + current.prop("Unit Price")).sum()')
  assert.equal(rename('let(p, first(Project), prop(p, "Price"))'),'let(p, first(Project), prop(p, "Unit Price"))')
  assert.equal(rename('prop("Price")+sum(Project.map(current.Price))',tasks),'prop("Unit Price")+sum(Project.map(current.Price))')
})
test('BUG-059: cloning an axis keeps crossing merges and copies parallel spans',()=>{
  const b={cells:[['a','b',''],['','c','d']],widths:[90,80,120],merges:[rectangle(0,0,1,0),rectangle(0,1,0,2)]}
  transformAxis(b,'row','insert',1,0)
  assert.deepEqual(b.cells[1],['','b',''])
  assert.ok(b.merges.some(r=>r.left===0&&r.bottom===2))
  assert.ok(b.merges.some(r=>r.top===1&&r.left===1&&r.right===2))
  transformAxis(b,'col','insert',1,0)
  assert.ok(b.merges.some(r=>r.left===1&&r.bottom===2))
})
test('BUG-061: duplicates and cross-page moves isolate inner column IDs',()=>{
  const {doc,host}=pair()
  host.blocks=[0,1,2].map(i=>({type:'text',id:'block'+i,html:'',columns:'outer',side:i===2?1:0,
    ...(i<2?{columnPath:[{id:'inner',side:i,widths:[2,3]}]}:{})}))
  const orig=host.blocks.slice()
  const copies=duplicateTrees(doc,host,orig,' copy')
  assert.notEqual(copies[0].columnPath[0].id,'inner')
  assert.equal(copies[0].columnPath[0].id,copies[1].columnPath[0].id)
  extractTrees(host,orig,{blocks:[{columns:'inner',side:1}]})
  assert.notEqual(orig[0].columnPath[0].id,'inner')
  assert.equal(orig[0].columnPath[0].id,orig[1].columnPath[0].id)
})
test('BUG-064: template presets only create a mirror on instantiation',()=>{
  const {doc,tasks,project,item,count}=pair()
  const template=row(doc,tasks,'Default',{},{template:true})
  setCell(doc,template,project,[item.id])
  assert.equal(value(doc,item,count),0)
  const created=copyPage(doc,template,{template:false})
  assert.deepEqual(item.props.tasks,[created.id])
  assert.equal(value(doc,item,count),1)
})
test('BUG-065: purge leaves an editable page and compacts a surviving single lane',()=>{
  for(const empty of [true,false]){
    const {doc,host}=pair(),child=newPage('Child',host.id)
    doc.pages[child.id]=child
    host.blocks=[{type:'page',page:child.id,columns:'layout',side:0}]
    if(!empty)host.blocks.push({type:'text',html:'kept',side:1,columns:'layout'})
    purgePage(doc,child)
    assert.deepEqual(host.blocks.map(b=>[b.type,b.html,b.columns]),[['text',empty?'':'kept',undefined]])
  }
})

import {mediaKind} from '../public/media.js'
test('BUG-037: download-only SVG uploads are files while normal image uploads remain images',()=>{
  assert.equal(mediaKind({mime:'image/svg+xml',name:'test.svg',asset:'a'}),'file')
  assert.equal(mediaKind({name:'sample.SVG',asset:'a'}),'file')
  assert.equal(mediaKind({name:'image.png',asset:'a',mime:'image/png'}),'image')
})

import {restorePage,mirrorOccupied} from '../public/model.js'
test('BUG-077: a warm query follows the source database and its ancestor into and out of trash',()=>{
  const {doc,host,tasks}=pair()
  const note=newPage('Parent')
  doc.pages[note.id]=note
  host.parent=note.id
  row(doc,tasks,'Project')
  const v=newView('table','Search')
  const count=()=>query(doc,tasks,v).length
  assert.equal(count(),1)
  for(const target of [tasks,host,note]){
    target.trash=123
    assert.equal(count(),0)
    delete target.trash
    assert.equal(count(),1)
  }
})
test('BUG-081: a retired single link can be claimed without a second owner on restore',()=>{
  const {doc,tasks,project,back,item}=pair()
  back.single=true
  const old=row(doc,tasks,'Old'),next=row(doc,tasks,'Next')
  setCell(doc,old,project,[item.id])
  trashPage(doc,old)
  assert.equal(mirrorOccupied(doc,project,item.id,next.id),false)
  setCell(doc,next,project,[item.id])
  assert.deepEqual(item.props.tasks,[next.id])
  restorePage(doc,old)
  assert.deepEqual(cell(doc,old,project),[])
  assert.deepEqual(item.props.tasks,[next.id])
  assert.equal(mirrorOccupied(doc,project,item.id,old.id),true)
})

test('BUG-088: restoring an ancestor respects reclaimed mirrors across its entire subtree',()=>{
  const {doc,tasks,project,back,item}=pair()
  back.single=true
  const parent=row(doc,tasks,'Parent'),child=row(doc,tasks,'Child',{},{parent:parent.id})
  const grand=row(doc,tasks,'Grandchild',{},{parent:child.id})
  const next=row(doc,tasks,'Live')
  setCell(doc,grand,project,[item.id])
  trashPage(doc,parent)
  setCell(doc,next,project,[item.id])
  restorePage(doc,parent)
  assert.deepEqual(cell(doc,grand,project),[])
  assert.deepEqual(cell(doc,next,project),[item.id])
  assert.deepEqual(cell(doc,item,back),[next.id])
})

import {removeColumn,reconcileViewColumn} from '../public/model.js'
test('BUG-095: property changes clear only incompatible bindings and remove linked references on deletion',()=>{
  const {doc,host,tasks}=pair()
  const cover=col('file','Cover',180,{id:'preview_file'})
  tasks.columns.push(cover)
  const v=newView('gallery','Linked',{preview:cover.id,chartValue:'amount',chartAgg:'avg',group:'status',subGroup:'status',date:'date'})
  host.blocks.push({id:'linked',type:'database',db:tasks.id,linked:true,views:[v]})
  reconcileViewColumn(v,'amount','formula')
  assert.equal(v.chartAgg,'avg')
  reconcileViewColumn(v,'amount','text')
  reconcileViewColumn(v,'status','file')
  reconcileViewColumn(v,'date','number')
  assert.equal(v.preview,cover.id)
  for(const field of ['group','subGroup','date','chartValue','chartAgg'])assert.ok(!(field in v))
  removeColumn(doc,tasks,cover)
  assert.ok(!('preview' in v))
})
