import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import type {Database,NotebookDoc} from '../web/types.js'
import {readZip,writeZip,directoryFiles} from '../public/archive.js'
import {resolveLink,relativePath,prepareMigration,saveMigration,exportEntries,parseCSVRows,parseCSVTable,inferCSVColumnType,formatSafeCSV,parseCSVCellValue} from '../public/migration.js'
import {block,display,delimited,pages,validateDoc,importedCaption,workspace,newPage,createDB,col,row} from '../public/model.js'

const parse=text=>text.split('\n').map(line=>block('text',line))
const path='收集 '+ 'a'.repeat(32)
const table=path+'/文章 '+ 'b'.repeat(32)
const note=table+'/一页 '+ 'c'.repeat(32)
const binary=new Uint8Array([0,13,10,137,254,0,5])
const files=[
  {path:path+'.md',data:'# 收集\n\n内容 **强调**\n\n[文章]('+relativePath(path+'.md',table+'.csv')+')\n\n![封面]('+relativePath(path+'.md',path+'/图.png')+')'},
  {path:table+'.csv',data:'名称,状态\n一页,已读'},
  {path:table+'_all.csv',data:'名称,状态,用时,标签,图片\n一页,已读,1.5,"产品,设计",图.png\n二页,待阅,0,教程,'},
  {path:note+'.md',data:'# 一页\n\n读后感\n\n[回到收集]('+relativePath(note+'.md',path+'.md')+')\n\n[视频](clip.mp4)'},
  {path:path+'/图.png',data:new Blob([binary])},
  {path:table+'/clip.mp4',data:new Blob([binary])},
  {path:'unused.bin',data:'not referenced'},
  {path:'__MACOSX/._test.md',data:'metadata'}
]
const getPlan=async()=>prepareMigration(await readZip(await writeZip(files)),'示例',parse)

test('interoperable ZIP, UTF-8 names and binary checksums',async()=>{
  const pack=await writeZip(files)
  const answer=execFileSync('python3',['-B','-c','import zipfile,sys,io; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; print(len(z.namelist()))'],{input:Buffer.from(await pack.arrayBuffer())})
  assert.equal(Number(answer),files.length)
  const packed=execFileSync('python3',['-B','-c',[
    'import zipfile,sys,io','out=io.BytesIO()',
    'with zipfile.ZipFile(out,"w",compression=zipfile.ZIP_DEFLATED) as z:',
    '    z.writestr("中文 文件.md","测试 "*1000)',
    'sys.stdout.buffer.write(out.getvalue())'].join('\n')])
  const [source]=await readZip(new Blob([packed]))
  assert.equal(source.path,'中文 文件.md')
  assert.equal(await (await source.read()).text(),'测试 '.repeat(1000))
  const altered=new Uint8Array(await pack.arrayBuffer())
  altered[30+new TextEncoder().encode(path+'.md').length]^=1
  await assert.rejects(() =>readZip(new Blob([altered])).then(entries=>entries[0].read()),/校验/)
  await assert.rejects(()=>readZip(pack.slice(0,-5)))
})

test('rejects ambiguous paths, prevents importing external files and supports cancellation',async()=>{
  assert.equal(resolveLink('export/table/row.md','../my%20file.png'),'export/my file.png')
  assert.equal(resolveLink('row.md','../outside.dat'),'')
  assert.equal(resolveLink('row.md','https://site.example/data.tsv'),'')
  assert.equal(resolveLink('row.md','%2e%2e/x'),'')
  await assert.rejects(()=>writeZip([{path:'../file',data:'bad'}]))
  await assert.rejects(()=>writeZip([...files,files[0]]))
  const ac=new AbortController()
  ac.abort()
  await assert.rejects(()=>writeZip(files,null,ac.signal),{name:'AbortError'})
  const [src]=await readZip(await writeZip(files))
  await assert.rejects(()=>src.read(ac.signal),{name:'AbortError'})
  const actual=new File(['# Hello'],'Note.md')
  Object.defineProperty(actual,'webkitRelativePath',{value:'Package/Note.md'})
  const plan=await prepareMigration(directoryFiles([actual]),'demo',parse)
  assert.equal(plan.notes,1)
  assert.equal(plan.root.blocks.length,1)
})

test('Notion-style Markdown and CSV tree joins row pages and only uploads referenced assets',async()=>{
  const plan=await getPlan()
  const {doc,root}=plan
  assert.equal(plan.tables,1)
  assert.equal(plan.rows,2)
  assert.equal(plan.notes,2)
  assert.equal(plan.media.length,2)
  assert.equal(plan.unresolved,0)
  const page=doc.pages[root.blocks[0].page]
  const database=doc.pages[page.blocks.find(b=>b.type==='page').page]
  const db=doc.dbs[database.blocks[0].db]
  const row=doc.pages[db.order[0]]
  assert.equal(page.title,'收集')
  assert.equal(database.title,'文章')
  assert.equal(row.parent,database.id)
  assert.equal(row.title,'一页')
  assert.equal(row.blocks[0].html,'读后感')
  assert.equal(row.blocks[1].page,page.id)
  assert.equal(row.blocks[2].type,'video')
  assert.equal(row.props[db.columns[2].id],1.5)
  assert.deepEqual(row.props[db.columns[3].id],['产品','设计'])
  assert.equal(row.props[db.columns[4].id][0].name,'图.png')
  let writes=0
  await saveMigration(plan,{upload:async f=>{
    assert.deepEqual(new Uint8Array(await f.arrayBuffer()),binary)
    return {asset:'assetkey000'+(++writes)}
  }})
  assert.equal(writes,2)
  assert.equal(row.props[db.columns[4].id][0].asset,page.blocks.find(b=>b.type==='image').media.asset)
  validateDoc(doc)
})

test('readable workspace exports contain Markdown, CSV and exactly one copy of each referenced file',async()=>{
  const plan=await getPlan()
  let serial=0
  await saveMigration(plan,{upload:async f=>({asset:'filekey00000'+(++serial)})})
  const render=(p,opts)=>['# '+p.title,...p.blocks.map(b=>b.media?'!['+b.media.name+']('+opts.media(b.media)+')':b.html)].join('\n')
  const entries=exportEntries(plan.doc,pages(plan.doc),render,display,delimited,async()=>new Blob([binary]))
  assert.equal(entries.filter(e=>e.path.endsWith('.csv')).length,1)
  assert.equal(entries.filter(e=>e.path.startsWith('assets/')).length,2)
  const next=await prepareMigration(await readZip(await writeZip(entries)),'copy',parse)
  assert.equal(next.tables,1)
  assert.equal(next.rows,2)
  assert.equal(next.media.length,2)
  assert.equal(next.unresolved,0)
  validateDoc(next.doc)
})

const mainId='1'.repeat(32), subId='2'.repeat(32), sourceId='3'.repeat(32), aliasId='4'.repeat(32)
const index='工作区 '+mainId+'.md', topic='工作区/资料 '+subId+'.md'
const dbPath='工作区/资料/收藏 '+sourceId, linked='工作区/资料/无标题 '+aliasId+'.csv'
const article='工作区/资料/收藏/阅读 '+ '5'.repeat(32)+'.md'
const fixture=[
  {path:index,data:'# 工作区\n\n<aside>\n🧭\n\n简介\n</aside>\n\n[资料]('+relativePath(index,topic)+')\n\n其他'},
  {path:topic,data:'# 资料\n\n[收藏]('+relativePath(topic,dbPath+'.csv')+')\n\n[另一个视图]('+relativePath(topic,linked)+')'},
  {path:dbPath+'.csv',data:'标题,类型\n阅读,文章'},
  {path:dbPath+'_all.csv',data:'标题,类型,日期\n阅读,文章,2026年2月1日\n待办,任务,2026年2月2日'},
  {path:linked,data:'标题,类型\n阅读,文章'},
  {path:article,data:'# 阅读\n\n类型: 文章\n日期: 2026年2月1日\n\n第一行\n第二行'}
]
const stage=async entries=>prepareMigration(await readZip(await writeZip(entries)),'外层',parse)
test('workspace ZIP paths distinguish same-name notes from Notion while keeping visible titles and nested links',async()=>{
  const source=workspace()
  const parent=newPage('同名页面',null,{id:'c'.repeat(32)})
  const child=newPage('同名页面',parent.id,{id:'d'.repeat(32)})
  source.pages[parent.id]=parent
  source.pages[child.id]=child
  source.home=parent.id
  const entries=exportEntries(source,pages(source),(p,opts)=>{
    const body=p===parent?'段一\n\n段二\n\n  [同名页面]('+opts.relativePage(child)+')':'子页面正文'
    return '# '+p.title+'\n\n'+body
  },display,delimited,()=>null)
  const {doc}=await stage([...entries,{path:index,data:'# 外部来源\n\n第一行\n第二行'}])
  const notes=Object.values<any>(doc.pages).filter(p=>p.title==='同名页面')
  assert.equal(notes.length,2)
  assert.ok(notes.every(p=>!p.notionLayout))
  const top=notes.find(p=>p.blocks[0].html==='段一')
  assert.deepEqual(top.blocks.map(b=>b.html),['段一','段二',''])
  assert.equal(top.blocks[2].depth,1)
  assert.equal(doc.pages[top.blocks[2].page].parent,top.id)
  const legacy=Object.values<any>(doc.pages).find(p=>p.title==='外部来源')
  assert.equal(legacy.notionLayout,true)
  assert.equal(legacy.blocks[0].html,'第一行<br>第二行')
})
test('Notion duplicate figure captions keep the original paragraph, not a second generated label',async()=>{
  const entries=[{path:index,data:'# 图集\n\n![案例图 1](a.webp)\n\n案例图 1\n\n![image.png](image%201.png)\n\n正文\n\n[视频](clip.mp4)\n\n视频'},
    ...['a.webp','image 1.png','clip.mp4'].map(path=>({path,data:'data'}))]
  const {doc}=await stage(entries)
  const page=Object.values<any>(doc.pages).find(p=>p.title==='图集')
  assert.deepEqual(page.blocks.map(b=>b.caption??b.html),['','案例图 1','','正文','','视频'])
  assert.equal(page.blocks[1].mediaCaption,true)
  assert.equal(page.blocks[3].mediaCaption,undefined)
  assert.equal(page.blocks[0].alt,'案例图 1')
  const legacy={...page.blocks[0],caption:'案例图 1'}
  assert.equal(importedCaption(legacy,page.blocks[1]),'paragraph')
  assert.equal(importedCaption({...legacy,alt:'other'},page.blocks[1]),'')
  assert.equal(importedCaption(legacy,block('text','不同正文')),'')
})
test('Notion ID-free folders join record bodies and open a single real homepage',async()=>{
  const {doc,root,rows,tables,unresolved}=await stage(fixture)
  assert.equal(root.title,'工作区')
  assert.equal(root.parent,null)
  assert.equal(root.blocks[0].emoji,'🧭')
  assert.equal(root.blocks[0].html,'简介')
  assert.equal(tables,1)
  assert.equal(rows,2)
  assert.equal(unresolved,0)
  const sub=doc.pages[root.blocks[1].page]
  assert.equal(sub.title,'资料')
  const db=Object.values<any>(doc.dbs)[0]
  assert.equal(doc.pages[db.page].parent,sub.id)
  assert.equal(sub.blocks[1].db,db.id)
  const record=doc.pages[db.order[0]]
  assert.equal(record.blocks[0].html,'第一行<br>第二行')
  assert.equal(record.props[db.columns[2].id],'2026-02-01')
})
test('layout metadata restores cover, inline data, view settings and independent row order',async()=>{
  const layout={format:'inkstone-layout-v1',pages:{
    [mainId]:{icon:'🧭',full:true,cover:'photo.jpg',columns:[{start:1,split:2,end:3,ratio:55}],callouts:['blue']},
    [sourceId]:{inline:true,recordOrder:['待办','阅读'],schema:{类型:{type:'select',options:[{name:'文章',color:'purple'}]}},
      views:[{type:'table',name:'主页',displayProperties:['标题','类型'],columnWidths:{标题:305},sorts:[{property:'日期',direction:'descending'}]}]},
    [aliasId]:{source:sourceId,inline:true,views:[{type:'table',name:'另一个视图',advancedFilter:{filters:[{property:'类型',operator:'enum_is',value:{value:'文章'}}]}}]}
  }}
  const {doc,root,media}=await stage([...fixture,{path:'inkstone-layout.json',data:JSON.stringify(layout)},{path:'photo.jpg',data:'img'}])
  assert.equal(root.cover,media[0].media)
  assert.equal(root.blocks[0].color,'blue')
  assert.equal(root.blocks[1].columnRatio,55)
  assert.equal(root.blocks[2].side,1)
  const sub=doc.pages[root.blocks[1].page]
  const db=Object.values<any>(doc.dbs)[0]
  assert.equal(db.page,sub.id)
  assert.equal(sub.blocks[0].views[0].widths.title,305)
  assert.equal(sub.blocks[0].views[0].hidden.length,1)
  assert.equal(sub.blocks[1].views[0].filters[0].op,'eq')
  assert.equal(db.columns[1].options[0].color,'purple')
  assert.equal(doc.pages[db.order[0]].title,'待办')
  for(const p of Object.values<any>(doc.pages))if(p.parent)assert.ok(doc.pages[p.parent])
})
test('different CSV data and ambiguous short folders stay separate',async()=>{
  const changed=fixture.map(f=>f.path===linked?{...f,data:'标题,类型\n阅读,其他'}:f)
  const plan=await stage([...changed,{path:'工作区/资料 '+'6'.repeat(32)+'.md',data:'# 资料'}])
  assert.equal(plan.tables,2)
  assert.equal(plan.rows,3)
  assert.equal(Object.values<any>(plan.doc.pages).filter(p=>p.title==='资料').length,2)
})


test('Iter 5: Chinese datetime/range CSV columns infer as date and subset exportEntries skips unexported DBs & stale order IDs', async () => {
  const plan = await stage([
    {
      path: '工作区/任务 ' + '9'.repeat(32) + '.csv',
      data: '名称,截止时间,排期\n任务1,2026年12月25日 14:30,2026年12月25日 → 2026年12月28日\n任务2,2026年12月26日 9:05,2026年12月27日 → 2026年12月30日'
    }
  ])
  const db = Object.values<any>(plan.doc.dbs)[0]
  assert.deepEqual(db.columns.map(c => c.type), ['title', 'date', 'date'])
  const r1 = plan.doc.pages[db.order[0]]
  const r2 = plan.doc.pages[db.order[1]]
  assert.equal(r1.props[db.columns[1].id], '2026-12-25T14:30')
  assert.deepEqual(r1.props[db.columns[2].id], { start: '2026-12-25', end: '2026-12-28' })
  assert.equal(r2.props[db.columns[1].id], '2026-12-26T09:05')

  const doc = workspace()
  const p1 = newPage('Solo Note', null)
  const dbPage = newPage('External DB', null, { database: true })
  doc.pages[p1.id] = p1
  doc.pages[dbPage.id] = dbPage
  const dbBlock = createDB(doc, dbPage, 'Tasks', [col('title', 'Name'), col('file', 'Files')])
  dbPage.blocks = [dbBlock]
  const dbObj = doc.dbs[dbBlock.db]
  const rec = row(doc, dbObj, 'Row 1')
  dbObj.order.push('stale_missing_id')
  let dbLink = 'unset'
  const subset = exportEntries(doc, [p1], (_p, opts) => { dbLink = opts.database(dbObj); return '# solo' }, display, delimited, () => null)
  assert.equal(subset.length, 1)
  assert.equal(dbLink, '')

  const fakeGhost = { id: 'stale_missing_id', trash: false, title: 'ghost', blocks: [], props: {} }
  const full = exportEntries(doc, [dbPage, rec, fakeGhost], () => '# note', display, delimited, () => null)
  const csvEntry = full.find(e => e.path.endsWith('.csv'))
  assert.ok(csvEntry)
  assert.match(String(csvEntry.data), /Row 1/)
})

test('cancelling a workspace ZIP stops the pending attachment fetch and allows retry',async t=>{
  const {NotebookStore}=await import('../public/storage.js')
  const store=new NotebookStore()
  store.private=true
  const controller=new AbortController()
  let open
  const started=new Promise(resolve=>{open=resolve})
  const loads=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    loads.push(url)
    if(loads.length===1){
      open(init.signal)
      if(!init.signal)throw Error('Expected a cancellation signal')
      return new Promise((_,reject)=>init.signal.addEventListener('abort',
        ()=>reject(new DOMException('Cancelled','AbortError')),{once:true}))
    }
    return new Response(binary)
  })
  const render=(_page,opts)=>opts.media({asset:'filekey000001',name:'sample.bin'})
  const entries=exportEntries({pages:{},dbs:{}},[{id:'a',title:'Note'}],render,null,null,
    (id,signal)=>store.blob(id,signal))
  const run=writeZip(entries,null,controller.signal)
  assert.equal(await started,controller.signal)
  controller.abort()
  await assert.rejects(run,{name:'AbortError'})
  assert.equal(loads.length,1)
  const exported=await readZip(await writeZip(entries))
  assert.equal(loads.length,2)
  const file=exported.find(x=>x.path.startsWith('assets/'))
  assert.deepEqual(new Uint8Array(await (await file.read()).arrayBuffer()),binary)
})

test('ZIP cancellation during checksum releases the stream and skips subsequent entries',async()=>{
  const ac=new AbortController()
  let ready,cancelled=false,next=false
  const started=new Promise(resolve=>{ready=resolve})
  const slow=new Blob([binary])
  slow.stream=()=>new ReadableStream({pull(){ready()},cancel(){cancelled=true}})
  const zip=writeZip([{path:'first',data:slow},{path:'second',data:()=>{next=true;return slow}}],null,ac.signal)
  await started
  ac.abort()
  await assert.rejects(zip,{name:'AbortError'})
  assert.equal(cancelled,true)
  assert.equal(next,false)
})

test('ZIP releases non-cancellable readers without waiting or fetching the next entry',async()=>{
  const ac=new AbortController()
  let finish,second=false
  const first={path:'first',data:signal=>{
    assert.equal(signal,ac.signal)
    return new Promise(resolve=>{finish=resolve})
  }}
  const job=writeZip([first,{path:'second',data:()=>{second=true;return new Blob()}}],null,ac.signal)
  ac.abort()
  await assert.rejects(job,{name:'AbortError'})
  finish(new Blob([binary]))
  await Promise.resolve()
  assert.equal(second,false)
})

test('a workspace ZIP keeps Markdown and CSV uploads separate from pages and tables',async()=>{
  const doc=workspace()
  const p=newPage('Documents')
  doc.pages[p.id]=p
  doc.home=p.id
  const uploads=[
    {name:'会议.md',asset:'asset0000001',text:'# This is an attachment'},
    {name:'数据.csv',asset:'asset0000002',text:'name,amount\nsource,12'},
    {name:'数据.csv',asset:'asset0000003',text:'name,amount\nother,53'},
  ]
  const render=(_p,opts)=>'# Documents\n\n'+uploads.map(file=>'['+file.name+']('+opts.media(file)+')').join('\n\n')
  const entries=exportEntries(doc,[p],render,null,null,key=>new Blob([uploads.find(f=>f.asset===key).text]))
  const sources=await readZip(await writeZip(entries))
  const plan=await prepareMigration(sources,'Documents',parse)
  assert.equal(plan.notes,1)
  assert.equal(plan.tables,0)
  assert.equal(plan.media.length,3)
  assert.deepEqual(plan.media.map(x=>x.media.name),uploads.map(x=>x.name))
  assert.deepEqual(await Promise.all(plan.media.map(async x=>(await x.src.read()).text())),uploads.map(x=>x.text))
  // Without an application manifest, a folder called "assets" can itself hold notes.
  const ordinary=await prepareMigration([{path:'assets/2025010101-会议.md',size:12,read:async()=>new Blob(['# Ordinary'])}],'External',parse)
  assert.equal(ordinary.notes,1)
})

test('CSV archive preserves multiline fields, identifiers and empty cells through repeated imports',async()=>{
  const input=['名称;编号;长数字;"说明, ""详情""\r\n下一行";备注;金额;启用',
    '甲;00123;9007199254740993;"第一行\r\n第二行"";""";;0;false',
    '乙;00456;123456789012345678;"\r\n首行";"   ";-1e-7;true',
    '丙;00789;987654321012345678;@test;null;1;'].join('\r\n')
  const round=async data=>{
    const {doc}=await stage([{path:'round.csv',data}])
    const db=Object.values<any>(doc.dbs)[0]
    assert.deepEqual(db.columns.map(c=>c.name),['名称','编号','长数字','说明, "详情"\n下一行','备注','金额','启用'])
    const rows=db.order.map(id=>db.columns.slice(1).map(c=>doc.pages[id].props[c.id]))
    assert.deepEqual(rows[0],['00123','9007199254740993','第一行\n第二行";"',undefined,0,false])
    assert.deepEqual(rows[1],['00456','123456789012345678','\n首行','   ',-1e-7,true])
    assert.equal(rows.length,3)
    assert.equal(rows[2][3],'null')
    assert.equal(rows[2][5],undefined)
    return exportEntries(doc,pages(doc),()=>'',display,delimited,()=>null).find(e=>e.path.endsWith('.csv')).data
  }
  const csv=await round(input)
  assert.ok(csv.includes("'@test"))
  assert.equal(await round(csv),csv)
})

test('Restricted CSV merges preserve literal labels without creating select options',()=>{
  const doc=workspace()
  const c=col('multi','地区',160,{options:[{name:'East, West',color:'gray'}]})
  const labels=structuredClone(c.options)
  assert.deepEqual(parseCSVCellValue(doc,c,'East, West, 上海',{add:false}),['East, West','上海'])
  assert.deepEqual(c.options,labels)
  assert.deepEqual(parseCSVCellValue(doc,c,'East, West, 上海',{add:true}),['East, West','上海'])
  assert.equal(c.options.length,2)
  const safe=formatSafeCSV([['制表与空格','\tcmd'," '=SUM(1,1)"]])
  const parsed=parseCSVRows(safe)
  assert.deepEqual(parsed,[['制表与空格',"'\tcmd"," '=SUM(1,1)"]])
  assert.equal(formatSafeCSV(parseCSVRows(formatSafeCSV(parsed))),safe)
})

test('CSV export escapes spreadsheet formulas once and keeps signed numbers and literal apostrophes',()=>{
  const risky=['=SUM(1,2)','+text','-note','@name','  =1+1','\t@name','\n+1+2','-1e-7+2']
  const literal=['-42','+1','-1e-7','\nline',"'=1+1","''user",'','0','false']
  const csv=formatSafeCSV([[...risky,...literal]])
  const cells=parseCSVRows(csv)
  assert.deepEqual(cells,[[...risky.map(s=>"'"+s),...literal]])
  assert.equal(formatSafeCSV(cells),csv)
  assert.equal(delimited([['=1+1']],'\t'),'=1+1')
})

test('CSV inference keeps identifiers and unrepresentable numbers as text',()=>{
  for(const value of ['00017','9007199254740993','123456789012345678','1e309','1e-500','9007199254740993e0','9e-324']){
    assert.equal(inferCSVColumnType(null,[value]),'text',value)
  }
  assert.equal(inferCSVColumnType(null,['0','-42','-1e-7']),'number')
})

test('CSV keeps literal header delimiters and reserves every explicitly named property',()=>{
  for(const top of [['Note;details'],['Title','Line\tItem']]){
    const rows=[top.map((_,i)=>String(i))]
    assert.deepEqual(parseCSVTable(formatSafeCSV([top,...rows])),{top,rows})
  }
  const duplicate=parseCSVTable('A,A,A 2\n1,2,3,"   "')
  assert.deepEqual(duplicate.top,['A','A 3','A 2','列 4'])
  assert.deepEqual(duplicate.rows,[['1','2','3','   ']])
})

test('CSV inference only converts dates that the date cell can represent in full',()=>{
  for(const value of ['2026-05-05 → unknown','2026-05-05 10:30:45','2026-09-30T21:50:00.000Z','2026-02-31'])
    assert.equal(inferCSVColumnType(null,[value]),'text',value)
  assert.equal(inferCSVColumnType(null,['2026年5月1日 → 2026年5月2日','2026-05-02T14:30']),'date')
})

test('workspace ZIP restores bracketed attachment names and captions without joining adjacent links', async () => {
  const label='[QA] 附件 (1).txt'
  const entries=[
    {path:'Task.md',data:'# Task\n\n['+label+']('+encodeURIComponent(label)+')\n\n![图 [1]](photo.png)\n\n[one](absent) [two](unused.bin)'},
    {path:label,data:'content'}, {path:'photo.png',data:new Blob([binary])}, {path:'unused.bin',data:'not linked'},
  ]
  const plan=await prepareMigration(await readZip(await writeZip(entries)),'QA',parse)
  assert.deepEqual(plan.media.map(m=>m.media.name),[label,'photo.png'])
  const page=plan.doc.pages[plan.root.blocks[0].page]
  assert.equal(page.title,'Task')
  assert.equal(page.blocks[0].type,'file')
  assert.equal(page.blocks[1].caption,'图 [1]')
  assert.equal(page.blocks[2].type,'text')
})

test('workspace ZIP pairs record bodies by file identity even when names collide and files are reordered',async()=>{
  const original=workspace()
  const owner=newPage('Ledger',null,{database:true})
  original.pages[owner.id]=owner
  original.home=owner.id
  const b=createDB(original,owner,'Ledger',[col('title','Custom heading')])
  owner.blocks=[b]
  const names=['same','same','- draft',"'@target",'@target','Untitled','  =note','', '']
  names.forEach((title,i)=>{
    const p=row(original,original.dbs[b.db],title)
    p.blocks=[block('text','entry '+i)]
  })
  const entries=exportEntries(original,pages(original),p=>'# '+(p.title||'未命名')+'\n\n'+p.blocks[0].html,display,delimited,()=>null)
  const {doc}=await stage(entries.reverse())
  const table=Object.values<Database>(doc.dbs)[0]
  const records=table.order.map(id=>doc.pages[id])
  assert.deepEqual(records.map(r=>r.title),names)
  assert.deepEqual(records.map(r=>r.blocks[0].html),names.map((_,i)=>'entry '+i))
})

test('older workspace CSV guards are matched to their own Markdown, with ordinary imports unchanged',async()=>{
  const ledger='Ledger boundless-'+'a'.repeat(32)
  const entries=[
    {path:ledger+'.csv',data:"Title,Tag\n'+one,1\n'@two,2\n,3\n未命名,4\n'=literal,5"},
    ...['+one','@two','未命名','未命名',"'=literal"].map((title,i)=>({
      path:ledger+'/'+(i===2?'Untitled':title)+' boundless-'+String(i).repeat(32)+'.md',
      data:'# '+title+'\n\nRead '+i,
    })),
    {path:'Other.csv',data:"Title,Tag\n'+external,12\n,\n"},
  ]
  const {doc}=await stage(entries)
  const records=title=>Object.values<Database>(doc.dbs).find(d=>d.title===title).order.map(id=>doc.pages[id])
  const restored=records('Ledger')
  assert.deepEqual(restored.map(p=>p.title),['+one','@two','','未命名',"'=literal"])
  assert.deepEqual(restored.map(p=>p.blocks[0].html),['Read 0','Read 1','Read 2','Read 3','Read 4'])
  assert.deepEqual(records('Other').map(p=>p.title),["'+external"])
})

test('ZIP restores only proven CSV guards, even across repeated round trips, preserving standalone files',async()=>{
  const doc=workspace()
  const owner=newPage('Sheet',null,{database:true})
  doc.pages[owner.id]=owner
  doc.home=owner.id
  const note=col('text','Memo')
  const b=createDB(doc,owner,'Sheet',[col('title','Name'),note])
  owner.blocks=[b]
  const samples=['normal','=SUM(1,2)','- text','+86 123','@someone',"'@someone","'=SUM(1,2)","''words",'-42','0','  +line\nnext']
  const guarded=samples.map((s,i)=>[1,2,3,4,10].includes(i)?"'"+s:s)
  for(const [i,value] of samples.entries()){
    const p=row(doc,doc.dbs[b.db],'Record '+i,{[note.id]:value})
    p.blocks=[block('text','body '+i)]
  }
  const exportSheet=d=>exportEntries(d,pages(d),p=>'# '+p.title+'\n\n'+p.blocks[0].html,display,delimited,()=>null)
  const read=async entries=>{
    const {doc}=await stage(entries)
    const db=Object.values<Database>(doc.dbs)[0]
    return {doc,values:db.order.map(id=>doc.pages[id].props[db.columns[1].id])}
  }
  const entries=exportSheet(doc)
  const csv=entries.find(f=>f.path.endsWith('.csv'))
  assert.deepEqual(parseCSVRows(csv.data).slice(1).map(r=>r[1]),guarded)
  const once=await read(entries)
  assert.deepEqual(once.values,samples)
  assert.deepEqual((await read(exportSheet(once.doc))).values,samples)
  assert.deepEqual((await read(entries.filter(e=>e.path!=='boundless-layout.json'))).values,guarded)
  // If a spreadsheet has been edited outside the app, its row positions can
  // no longer establish which apostrophes were added during the export.
  const edited=entries.map(e=>e===csv?{...e,data:String(e.data).replace('normal','changed')}:e)
  assert.deepEqual((await read(edited)).values,['changed',...guarded.slice(1)])
})

function casesZIP(titles:string[],headers=['Title','Memo']){
  const source=workspace()
  const owner=newPage('Sheet',null,{database:true})
  source.pages[owner.id]=owner
  source.home=owner.id
  const columns=headers.map((name,i)=>col(i?'text':'title',name))
  const b=createDB(source,owner,'Sheet',columns)
  owner.blocks=[b]
  titles.forEach((title,i)=>{
    const p=row(source,source.dbs[b.db],title,{[columns[1].id]:title==='word'?'=tag':'tag'+i})
    p.blocks=[block('text','body'+i)]
  })
  return exportEntries(source,pages(source),p=>'# '+(p.title||'未命名')+'\n\n'+p.blocks[0].html,display,delimited,()=>null)
}
async function readCasesZIP(entries: ReturnType<typeof exportEntries>){
  const plan=await stage(entries)
  const doc:NotebookDoc=plan.doc,db=Object.values(doc.dbs)[0]
  return {headers:db.columns.map(c=>c.name),separate:plan.separateRecordNotes,rows:db.order.map(id=>{
    const p=doc.pages[id]
    return [p.title,p.props[db.columns[1].id],p.blocks.map(b=>b.html).join('|')]
  }),extra:Object.values(doc.pages).filter(p=>!p.db&&!p.database&&p.id!==doc.home).map(p=>[p.title,p.blocks.map(b=>b.html).join('|')])}
}
test('workspace ZIP handles header collisions', async()=>{
  const headers=['- 队列','@主持', "'@主持",'+hours','=B1','- cost',"'- cost",' =tag']
  for(const titles of [['Task'],[]]){
    const entries=casesZIP(titles,headers)
    const csv=entries.find(e=>e.path.endsWith('.csv'))!
    const first=parseCSVRows(csv.data)[0]
    assert.deepEqual(first.slice(1,3),["'@主持","'@主持"])
    const result=await readCasesZIP(entries)
    assert.deepEqual(result.headers,headers)
    const plain=await readCasesZIP(entries.filter(e=>e.path!=='boundless-layout.json'))
    assert.deepEqual(plain.headers.slice(1,3),["'@主持","'@主持 2"])
  }
})
test('workspace ZIP handles whitespace headings',async()=>{
  const titles=['\t','  ','\r=1','\n- agenda','alpha\nbeta','  +one',"'@me"]
  const result=await readCasesZIP(casesZIP(titles).reverse())
  assert.deepEqual(result.rows,titles.map((s,i)=>[s.replace(/\r/g,'\n'),'tag'+i,'body'+i]))
  assert.deepEqual(result.extra,[])
})
for (const kind of ['no-index','external-edit'])test('workspace ZIP handles legacy spaces '+kind,async()=>{
  const titles=['pa','  =task','\t=2','\t@memo',' +7','\t12','word']
  let entries=casesZIP(titles)
  if(kind==='no-index')entries=entries.filter(e=>e.path!=='boundless-layout.json')
  else entries=entries.map(e=>e.path.endsWith('.csv')?{...e,data:String(e.data).replace('tag0','changed')}:e)
  const result=await readCasesZIP(entries.reverse())
  assert.deepEqual(result.rows,titles.map((s,i)=>[s,s==='word'?"'=tag":kind==='external-edit'&&!i?'changed':'tag'+i,'body'+i]))
  assert.deepEqual(result.extra,[])
})
test('workspace ZIP handles literal Untitled before localized unnamed placeholder',async()=>{
  const titles=['','Untitled','未命名']
  const result=await readCasesZIP(casesZIP(titles).filter(e=>e.path!=='boundless-layout.json').reverse())
  assert.deepEqual(result.rows,titles.map((s,i)=>[s,'tag'+i,'body'+i]))
  assert.deepEqual(result.extra,[])
})
test('workspace ZIP handles old ambiguous guard',async()=>{
  const titles=['@ticket',"'@ticket"]
  const entries=casesZIP(titles)
  const bare=entries.filter(e=>e.path!=='boundless-layout.json')
  const before=await readCasesZIP(bare)
  const reversed=await readCasesZIP([...bare].reverse())
  const intact=await readCasesZIP([...entries].reverse())
  assert.deepEqual(intact.rows,titles.map((s,i)=>[s,'tag'+i,'body'+i]))
  for(const result of [before,reversed]){
    assert.equal(result.separate,2)
    assert.deepEqual(result.rows,[["'@ticket","tag0",""],["'@ticket","tag1",""]])
    assert.deepEqual(result.extra.sort(),[["'@ticket","body1"],["@ticket","body0"]].sort())
  }
})

for(const label of ['北京，上海','AI, ML'])test('BUG-029/087: ZIP preserves multi-select option '+label,async()=>{
  const source=workspace()
  const host=newPage('Tags')
  source.pages[host.id]=host
  source.home=host.id
  const labels=[label,'Other']
  const multi=col('multi','Labels',160,{id:'labels',options:labels.map(name=>({name,color:'red'}))})
  const grid=createDB(source,host,'Data',[col('title','Name'),multi])
  host.blocks=[grid]
  row(source,source.dbs[grid.db],'Row',{labels})
  const entries=exportEntries(source,pages(source),p=>'# '+p.title,display,delimited,()=>null)
  const {doc}=await stage(entries)
  const db=Object.values<any>(doc.dbs)[0], column=db.columns.find(c=>c.name==='Labels')
  assert.equal(column.type,'multi')
  assert.deepEqual(doc.pages[db.order[0]].props[column.id],labels)
})
