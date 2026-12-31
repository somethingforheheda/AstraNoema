import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSelectionController } from '../../public/database-selection.js'
import { TableGridOpsController } from '../../public/database-grid-ops.js'
import { ancestors, restorePage, col, copyPage, createDB, delimited, display, newPage, row, workspace, cell, setCell, parseCell, parseDelimited, trashPage } from '../../public/model.js'

function fixture() {
  const doc = workspace()
  const page = newPage('Scratch')
  doc.pages[page.id] = page
  const cols = [col('title', 'Name'), col('text', 'Notes'), col('text', 'Protected')]
  const b = createDB(doc, page, 'Tasks', cols)
  page.blocks = [b]
  const db = doc.dbs[b.db]
  const rows = ['First', 'Hidden', 'Last'].map(name => row(doc, db, name, { [cols[1].id]: name + ' note' }))
  const chosen = new Map(), classes = new Set()
  const bar = {
    buttons: [],
    replaceChildren() { this.buttons = [] },
    append(children) { this.buttons = children.filter(Boolean) },
  }
  const root = {
    querySelectorAll: () => [],
    querySelector: selector => selector === '.bulk-holder' ? bar : null,
    classList: {
      contains: name => classes.has(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
    },
  }
  const ctx = { p: page, b, db, v: b.views[0], cols, rows, drawn: [rows[2], rows[0]], root }
  const actions = { copied: [], edits: [], options: [], active: null, covered: false }
  function button(_icon, text, run) {
    return { text, disabled: false, click() { if (!this.disabled) run({}, this) } }
  }
  const host = {
    getDoc: () => doc, ancestorsOf: ancestors,
    getRowSelectionMap: () => chosen,
    isPublicTeam: () => false,
    isReadOnlyType: type => type === 'formula',
    canEditPage: p => !p.locked && p !== actions.revoked,
    getContext: id => id === ctx.b.id ? ctx : undefined,
    readCell: cell, writeCell: setCell,
    canSetRelation: (_doc, col, _p, value) => !actions.readOnlyMirror && (!col.single || value.length <= 1),
    cloneValue: structuredClone, getTeamPeople: () => actions.people, seedRowForView: () => actions.seed||{},
    createRow: (doc, db, title, props) => row(doc,db,title,props,{},{
      people:actions.people, readOnly:{[db.id]:[cols[2].id]},
    }),
    parseTsv: text => parseDelimited(text, '\t'), parseCellValue: parseCell, trashPageRow: trashPage,
    canRestorePage: () => actions.full, toast: (message, label) => { actions.toast = [message,label] },
    changeRecords: (_ctx, records, apply) => {
      if (actions.blocked) return false
      actions.mutations = (actions.mutations || 0) + 1
      actions.written = [...records].map(p=>p.id)
      apply()
      return true
    },
    isColumnLocked: (_ctx, c) => c.id === cols[2].id,
    L: (_zh, en) => en,
    displayCell: display,
    formatTsv: rows => delimited(rows, '\t'),
    copyText: text => actions.copied.push(text),
    editPropertyBulk: (_ctx, records, column) => actions.edits.push([records.map(p => p.id), column.id]),
    getPeekId: () => null,
    hasPop: () => actions.covered,
    isModal: () => false,
    getActiveCell: () => actions.active,
    setActiveCell: cell => { actions.active = cell },
    ui: {
      btn: button, ib: button, item: button,
      label: text => text, span: () => null, div: (_cls, ...children) => children,
      typeIcon: c => c.type, pos: () => ({}),
      pop: (_anchor, [, options]) => { actions.options = options },
    },
    stop: e => { e.preventDefault() },
  }
  const selection = new DatabaseSelectionController(host)
  const grid = new TableGridOpsController(selection, host)
  return { ctx, selection, grid, actions, doc, control: name => bar.buttons.find(b => b.text === name) }
}

const people = [
  {id:'h', name:'Harper'}, {id:'s', name:'Sam'},
  {id:'d', name:'Deactivated', disabled:true}, {id:'guest', name:'Visitor', kind:'anonymous'},
]

test('an append strips restricted defaults after row construction and leaves source properties intact', () => {
  const {ctx,grid,selection,actions,doc}=fixture()
  const [titleCol,,ro]=ctx.cols
  Object.assign(ro,{type:'status',options:[{name:'In review'}]})
  const st=col('status','Progress')
  ctx.db.columns.push(st)
  actions.people=people
  actions.seed={[ro.id]:'Approved'}
  const last=ctx.drawn.at(-1)
  last.props[ro.id]='Original'
  selection.selectionFor(ctx.b.id).selectSingle(1,0)
  grid.pasteGrid(ctx,last,titleCol,'Edited\nNew one\nNew two')
  const added=ctx.db.order.slice(3).map(id=>doc.pages[id])
  assert.equal(last.title,'Edited')
  assert.equal(last.props[ro.id],'Original')
  assert.deepEqual(added.map(p=>p.title),['New one','New two'])
  for(const p of added){
    assert.equal(Object.hasOwn(p.props,ro.id),false)
    assert.equal(p.props[st.id],st.options[0].name)
  }
  assert.equal(actions.seed[ro.id],'Approved')
  assert.equal(actions.mutations,1)
})

test('drag skips inactive assignments without opening undo or clearing a populated destination', () => {
  for (const axis of ['vertical','horizontal']) {
    const {ctx,grid,actions}=fixture()
    actions.people=people
    ctx.cols[1].type='person'
    const source=ctx.drawn[0], id=ctx.cols[1].id
    const dest=axis==='vertical'?ctx.drawn[1]:source
    const target=axis==='vertical'?1:ctx.cols.push(col('person','Backup'))-1
    const key=ctx.cols[target].id
    dest.props[key]=['s']
    source.props[id]=['d','guest','absent']
    const drag={block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,axis,
      source:{top:0,bottom:0,left:1,right:1},target:{top:0,bottom:axis==='vertical'?1:0,left:1,right:target}}
    grid.applyFillDrag(drag,false)
    assert.equal(actions.mutations,undefined)
    assert.match(actions.toast[0],/unavailable/)
    assert.deepEqual(dest.props[key],['s'])
    source.props[id]=['h','d','guest','absent']
    grid.applyFillDrag(drag,false)
    assert.deepEqual(source.props[id],['h','d','guest','absent'])
    assert.deepEqual(dest.props[key],['h'])
    assert.equal(actions.mutations,1)
    source.props[id]=[]
    grid.applyFillDrag(drag,false)
    assert.deepEqual(dest.props[key]||[],[])
    assert.equal(actions.mutations,2)
  }
})

test('pasting missing member names keeps assignees and only appends usable rows', () => {
  const {ctx,grid,selection,actions,doc}=fixture()
  actions.people=people
  const prop=ctx.cols[1]
  prop.type='person'
  const first=ctx.drawn[0],last=ctx.drawn[1]
  first.props[prop.id]=['s']
  selection.selectionFor(ctx.b.id).selectSingle(0,1)
  grid.pasteGrid(ctx,first,prop,'Deactivated\nVisitor\nMissing')
  assert.equal(actions.mutations,undefined)
  assert.deepEqual(first.props[prop.id],['s'])
  assert.equal(ctx.db.order.length,3)
  grid.pasteGrid(ctx,first,prop,'Unknown\nHarper\nDeactivated\nSam')
  assert.equal(actions.mutations,1)
  assert.deepEqual(first.props[prop.id],['s'])
  assert.deepEqual(last.props[prop.id],['h'])
  assert.equal(ctx.db.order.length,4)
  assert.deepEqual(doc.pages[ctx.db.order.at(-1)].props[prop.id],['s'])
})

test('record copies, subitems and templates inherit only writable, assignable values', () => {
  const {ctx,doc}=fixture()
  const {db,cols}=ctx
  const [,who,restricted]=cols
  who.type='person'
  const [parent,child]=ctx.drawn
  db.subitems=true
  child.parent=parent.id
  const props={[who.id]:['s','d','guest','unknown'],[restricted.id]:'Source'}
  for (const page of [parent,child]) page.props=structuredClone(props)
  const access={readOnly:{[db.id]:[restricted.id]},people}
  const start=db.order.length
  const result=copyPage(doc,parent,{},true,access)
  const nested=doc.pages[db.order[start+1]]
  assert.equal(nested.parent,result.id)
  assert.deepEqual(result.props,{[who.id]:['s']})
  assert.deepEqual(nested.props,result.props)
  assert.deepEqual(parent.props,props)
  assert.deepEqual(child.props,props)
  const template=row(doc,db,'Template',structuredClone(props),{template:true})
  const fromTemplate=copyPage(doc,template,{template:false},true,access)
  assert.deepEqual(fromTemplate.props,result.props)
  assert.deepEqual(template.props,props)
  const anonymous=copyPage(doc,template,{template:false},true,{...access,public:true})
  assert.deepEqual(anonymous.props,{})
  const local=copyPage(doc,template,{template:false})
  assert.deepEqual(local.props,props)
})

test('clearing only protected or empty cells preserves redo and creates no write', () => {
  const { ctx, grid, actions } = fixture()
  const [first, second] = ctx.drawn
  const text = ctx.cols[1].id
  actions.active = {block:ctx.b.id, p:first.id, c:text}
  grid.clearCells(ctx,[2,2,0,0])
  actions.revoked = first
  grid.clearCells(ctx,[1,1,0,0])
  assert.ok(!actions.mutations)
  assert.equal(first.props[text], 'Last note')
  grid.clearCells(ctx,[1,2,0,1])
  assert.equal(first.props[text], 'Last note')
  assert.equal(second.props[text] || '', '')
  grid.clearCells(ctx,[1,2,0,1])
  assert.equal(actions.mutations, 1)
  ctx.cols[1].type = 'formula'
  actions.revoked = null
  grid.clearCells(ctx,[1,1,0,0])
  assert.equal(actions.mutations, 1)
})

test('linked grid writes only readable, writable targets and skips protected paste columns', () => {
  const {ctx,grid,selection,actions}=fixture()
  const [source,dest]=ctx.drawn, [,note,protectedCol]=ctx.cols
  ctx.p.locked=ctx.configLocked=true
  const drag={block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,axis:'vertical',
    source:{top:0,bottom:0,left:1,right:1},target:{top:0,bottom:1,left:1,right:1}}
  actions.revoked=dest
  grid.applyFillDrag(drag,false)
  assert.equal(actions.mutations,undefined)
  assert.equal(actions.toast,undefined)
  actions.revoked=null
  grid.applyFillDrag(drag,false)
  assert.deepEqual(actions.written,[dest.id])
  assert.equal(dest.props[note.id],source.props[note.id])
  selection.selectionFor(ctx.b.id).selectSingle(0,1)
  grid.pasteGrid(ctx,source,note,'new\tprotected')
  assert.deepEqual(actions.written,[source.id])
  assert.equal(source.props[note.id],'new')
  assert.equal(source.props[protectedCol.id],undefined)
  selection.selectionFor(ctx.b.id).selectSingle(0,2)
  grid.pasteGrid(ctx,source,protectedCol,'protected')
  assert.equal(actions.mutations,2)
  actions.blocked=true
  actions.toast=undefined
  selection.selectionFor(ctx.b.id).selectSingle(0,1)
  grid.pasteGrid(ctx,source,note,'stale')
  assert.equal(actions.toast,undefined)
  assert.equal(source.props[note.id],'new')
})

test('mixed numeric paste keeps the invalid row intact and reports only skipped numeric cells', () => {
  const {ctx,grid,selection,actions}=fixture()
  const [first,second]=ctx.drawn
  const number=ctx.cols[1]
  number.type='number'
  first.props[number.id]=12
  second.props[number.id]=24
  selection.selectionFor(ctx.b.id).selectSingle(0,1)
  grid.pasteGrid(ctx,first,number,'invalid\ninvalid')
  assert.equal(actions.mutations,undefined)
  assert.match(actions.toast[0],/Invalid number/)
  grid.pasteGrid(ctx,first,number,'invalid\n48')
  assert.deepEqual(actions.written,[second.id])
  assert.equal(first.props[number.id],12)
  assert.equal(second.props[number.id],48)
  assert.match(actions.toast[0],/Skipped 1 invalid numeric cell/)
})

test('bulk trash rechecks rows and offers undo only when every deleted row remains restorable', () => {
  for (const full of [false,true]) {
    const {ctx,selection,actions}=fixture()
    const [denied,record]=ctx.drawn
    actions.full=full
    actions.revoked=denied
    selection.removeRows(ctx,[denied])
    assert.equal(actions.mutations,undefined)
    selection.removeRows(ctx,[denied,record])
    assert.deepEqual(actions.written,[record.id])
    assert.equal(denied.trash,undefined)
    assert.ok(record.trash)
    assert.equal(actions.toast[1],full?'Undo':undefined)
  }
})

test('bulk editing respects row and column locks while copy includes every selected row', () => {
  const { ctx, selection, actions, control } = fixture()
  const [locked, , writable] = ctx.rows
  locked.locked = true
  selection.selectRow(ctx, locked, true)
  assert.equal(control('Edit property').disabled, true)
  assert.equal(control('Move to trash').disabled, true)
  selection.selectRow(ctx, writable, true)
  assert.equal(control('Edit property').disabled, false)
  control('Edit property').click()
  assert.deepEqual(actions.options.map(option => option.text), ['Notes'])
  actions.options[0].click()
  assert.deepEqual(actions.edits, [[[writable.id], ctx.cols[1].id]])
  control('Copy cells').click()
  assert.deepEqual(actions.copied, ['First\tFirst note\t\r\nLast\tLast note\t'])
  control('Deselect').click()
  assert.equal(selection.selectedCount(ctx.b.id), 0)
  assert.equal(control('Edit property'), undefined)
})

test('Ctrl+A and Command+A use the drawn row order and leave input to an open menu', () => {
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const { ctx, selection, grid, actions } = fixture()
    const target = {}
    const press = () => {
      const event = { target, key: 'a', [modifier]: true, preventDefault() { this.prevented = true } }
      grid.handleCellKeydown(event, ctx, ctx.drawn[1], ctx.cols[1], target)
      return !!event.prevented
    }
    actions.covered = true
    assert.equal(press(), false)
    assert.equal(actions.active, null)
    actions.covered = false
    assert.equal(press(), true)
    assert.deepEqual(actions.active.anchor, { p: ctx.drawn[0].id, c: ctx.cols[0].id })
    assert.deepEqual(selection.getBounds(ctx), [0, 2, 0, 1])
    const selected = []
    grid.visitSelectedCells(ctx, null, (page, col) => selected.push([page.title, col.name]))
    assert.deepEqual(selected, [
      ['Last', 'Name'], ['Last', 'Notes'], ['Last', 'Protected'],
      ['First', 'Name'], ['First', 'Notes'], ['First', 'Protected'],
    ])
  }
})

test('overlapping cell selections visit each coordinate once without including gaps', () => {
  const { ctx, selection, grid } = fixture()
  const model = selection.selectionFor(ctx.b.id)
  model.selectSingle(0, 0)
  model.extendTo(0, 1)
  model.addRange(0, 1)
  model.extendTo(1, 1)
  model.addRange(1, 2)
  const cells = []
  grid.visitSelectedCells(ctx, null, (page, col) => cells.push(page.title + '/' + col.name))
  assert.deepEqual(cells.sort(), ['First/Notes', 'First/Protected', 'Last/Name', 'Last/Notes'])
})

test('a column drag moves the visible property and leaves hidden fields, the source and other views intact', async () => {
  const {columnOrderForMove} = await import('../../public/column-drag.js')
  const columns=['title','a','hide','b','new'].map(id=>({id}))
  const saved=['title','a','removed','hide','b']
  const view={ columnOrder:saved }
  const sibling={ columnOrder:saved }
  const before=structuredClone({columns,sibling})
  view.columnOrder=columnOrderForMove(columns,saved,'a','b',true)
  assert.deepEqual(view.columnOrder,['title','hide','b','a','new'])
  assert.deepEqual({columns,sibling},before)
  assert.deepEqual(columnOrderForMove(columns,undefined,'new','a',false),['title','new','a','hide','b'])
  assert.deepEqual(columnOrderForMove(columns,['b','a','a'],'title','b',false),['title','b','a','hide','new'])
  for(const [id,target] of [['missing','a'],['a','missing'],['b','b'],['a','title']])
    assert.equal(columnOrderForMove(columns,saved,id,target,true),null)
})

test('folded rows do not participate in select all or reappear after expanding', () => {
  const { ctx, selection, control } = fixture()
  selection.selectAllRows(ctx, true)
  assert.equal(selection.selectedCount(ctx.b.id), 2)
  assert.equal(selection.hasSelectedRow(ctx.b.id, ctx.rows[1].id), false)
  ctx.drawn = []
  selection.updateSelected(ctx)
  ctx.drawn = ctx.rows
  selection.updateSelected(ctx)
  assert.equal(selection.selectedCount(ctx.b.id), 0)
  assert.equal(control('Move to trash'), undefined)
})

test('range starts at the clicked occurrence and bulk edits only include distinct rows', () => {
  const { ctx, selection } = fixture()
  const [a,b,c] = ctx.rows
  ctx.drawn = [a,b,a,c]
  selection.selectRow(ctx, a, true, false, 2)
  selection.selectRow(ctx, c, true, true, 3)
  assert.deepEqual(selection.selectedRows(ctx), [a,c])
  ctx.v.layout = 'board'
  selection.updateSelected(ctx)
  assert.equal(selection.selectedCount(ctx.b.id), 0)
})

test('a read-only reverse relation is not cleared, filled, or overwritten by multi-column paste', () => {
  const {ctx,grid,selection,actions}=fixture()
  const [src,dest]=ctx.drawn
  const link=ctx.cols[1]
  Object.assign(link,{type:'relation',mirror:'back',target:'other'})
  actions.active={block:ctx.b.id,p:dest.id,c:link.id}
  actions.readOnlyMirror=true
  src.props[link.id]=['one']
  dest.props[link.id]=['two']
  grid.clearCells(ctx,[1,1,1,1])
  assert.deepEqual(dest.props[link.id],['two'])
  const drag={block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,axis:'vertical',
    source:{top:0,bottom:0,left:1,right:1},target:{top:0,bottom:1,left:1,right:1}}
  grid.applyFillDrag(drag,false)
  assert.deepEqual(dest.props[link.id],['two'])
  assert.equal(actions.mutations,undefined)
  selection.selectionFor(ctx.b.id).selectSingle(1,0)
  grid.pasteGrid(ctx,dest,ctx.cols[0],'Edited\tone')
  assert.equal(dest.title,'Edited')
  assert.deepEqual(dest.props[link.id],['two'])
  assert.equal(actions.mutations,1)
  assert.match(actions.toast[0],/read-only relations/)
})

test('adding a second two-way link does not stamp a retained read-only row', () => {
  const {ctx,doc}=fixture()
  const [source,first,second]=ctx.rows
  const link=ctx.cols[1]
  Object.assign(link,{type:'relation',mirror:'back',target:ctx.db.id})
  first.props.back=[source.id]
  first.updated=123
  first.locked=true
  source.props[link.id]=[first.id]
  const before=structuredClone(first)
  setCell(doc,source,link,[first.id,second.id])
  assert.deepEqual(first,before)
  assert.deepEqual(second.props.back,[source.id])
  setCell(doc,source,link,[first.id])
  assert.deepEqual(first,before)
  assert.deepEqual(second.props.back,[])
})

test('BUG-083: locked schemas filter invalid options for both paste and fill without clearing existing values',()=>{
  for(const type of ['select','status','multi']){
    const {ctx,grid,selection,actions}=fixture()
    ctx.configLocked=true
    const [first,second]=ctx.drawn, c=ctx.cols[1]
    c.type=type
    c.options=[{name:'Open'},{name:'Done'}]
    const previous=type==='multi'?['Open']:'Open'
    first.props[c.id]=previous
    selection.selectionFor(ctx.b.id).selectSingle(0,1)
    grid.pasteGrid(ctx,first,c,'Unknown')
    assert.equal(actions.mutations,undefined)
    assert.deepEqual(first.props[c.id],previous)
    grid.pasteGrid(ctx,first,c,type==='multi'?'Done,Unknown':'Done')
    assert.deepEqual(first.props[c.id],type==='multi'?['Done']:'Done')
    first.props[c.id]=type==='multi'?['Legacy']:'Legacy'
    second.props[c.id]=previous
    grid.applyFillDrag({block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,axis:'vertical',
      source:{top:0,bottom:0,left:1,right:1},target:{top:0,bottom:1,left:1,right:1}},false)
    assert.deepEqual(second.props[c.id],previous)
    assert.equal(c.options.length,2)
  }
})
test('BUG-084/085: invalid dates, trashed rows and multi-target single links are skipped before writing',()=>{
  const {ctx,grid,selection,actions,doc}=fixture()
  const [first]=ctx.drawn,c=ctx.cols[1]
  selection.selectionFor(ctx.b.id).selectSingle(0,1)
  c.type='date'
  first.props[c.id]='2026-05-01'
  grid.pasteGrid(ctx,first,c,'not a date')
  assert.equal(first.props[c.id],'2026-05-01')
  assert.match(actions.toast[0],/Invalid option or date/)
  const linked=createDB(doc,ctx.p,'Projects',[col('title','Name')])
  const db=doc.dbs[linked.db], a=row(doc,db,'A'), b=row(doc,db,'B'), retired=row(doc,db,'Old')
  trashPage(doc,retired)
  Object.assign(c,{type:'relation',single:true,target:db.id})
  first.props[c.id]=[a.id]
  for(const txt of ['Old','A,B']){
    grid.pasteGrid(ctx,first,c,txt)
    assert.deepEqual(first.props[c.id],[a.id])
    assert.equal(actions.mutations,undefined)
  }
  grid.pasteGrid(ctx,first,c,'B')
  assert.deepEqual(first.props[c.id],[b.id])
})

test('bulk trash applies only to selected roots, including a grandchild picked first',()=>{
  const {ctx,selection,doc,actions}=fixture()
  const [a,b,c]=ctx.rows
  ctx.db.subitems=true
  b.parent=a.id
  c.parent=b.id
  selection.removeRows(ctx,[c,a,b])
  assert.deepEqual(actions.written,[a.id])
  assert.ok(a.trash)
  assert.equal(b.trash,undefined)
  assert.equal(c.trash,undefined)
  assert.equal(restorePage(doc,a),true)
  assert.equal(ctx.rows.filter(p=>p.trash).length,0)
})

test('one-way row copies and templates keep only active records from the target database',()=>{
  const {ctx,doc}=fixture()
  const host=newPage('Destination')
  doc.pages[host.id]=host
  const db=doc.dbs[createDB(doc,host).db]
  const target=row(doc,db,'Keep'),gone=row(doc,db,'Gone')
  const child=row(doc,db,'Child',{},{parent:gone.id})
  const template=row(doc,db,'Template',{},{template:true})
  trashPage(doc,gone)
  const c=ctx.cols[1]
  Object.assign(c,{type:'relation',target:db.id})
  const ids=[target.id,gone.id,child.id,template.id,ctx.rows[2].id,'missing']
  for(const isTemplate of [false,true]){
    const original=row(doc,ctx.db,'Source',{[c.id]:ids},{template:isTemplate})
    assert.deepEqual(copyPage(doc,original,{template:false}).props[c.id],[target.id])
    host.trash=Date.now()
    assert.equal(copyPage(doc,original,{template:false}).props[c.id],undefined)
    delete host.trash
    db.trash=Date.now()
    assert.equal(copyPage(doc,original,{template:false}).props[c.id],undefined)
    delete db.trash
    assert.deepEqual(original.props[c.id],ids)
  }
})

test('pasting reserves single reverse links before appending records',()=>{
  for(const start of [0,1]){
    const {ctx,doc,grid,selection,actions}=fixture()
    const c=ctx.cols[1]
    const back=col('relation','Back',150,{target:ctx.db.id,mirror:c.id,single:true})
    const db=doc.dbs[createDB(doc,ctx.p,'Projects',[col('title'),back]).db]
    const a=row(doc,db,'A'),b=row(doc,db,'B')
    Object.assign(c,{type:'relation',target:db.id,mirror:back.id})
    for(const p of ctx.rows)delete p.props[c.id]
    selection.selectionFor(ctx.b.id).selectSingle(start,1)
    grid.pasteGrid(ctx,ctx.drawn[start],c,'A\nA\nA\nB')
    assert.deepEqual(a.props[back.id],[ctx.drawn[start].id])
    assert.equal(ctx.db.order.length,4)
    assert.deepEqual(b.props[back.id],[ctx.db.order.at(-1)])
    assert.match(actions.toast[0],/conflicts \(2\)/)
    if(!start)assert.equal(ctx.drawn[1].props[c.id],undefined)
  }
})

test('horizontal fill validates relation destinations, registers options and preserves invalid numbers',()=>{
  const {ctx,grid,doc,actions}=fixture()
  const p=ctx.drawn[0]
  const src=ctx.cols[1], dest=col('relation','Other')
  ctx.cols.push(dest)
  const drag=()=>grid.applyFillDrag({block:ctx.b.id,drawn:ctx.drawn,cols:ctx.cols,axis:'horizontal',
    source:{top:0,bottom:0,left:1,right:1},target:{top:0,bottom:0,left:1,right:3}},false)
  Object.assign(src,{type:'relation',target:ctx.db.id})
  dest.target=createDB(doc,ctx.p).db
  const other=row(doc,doc.dbs[dest.target],'Existing')
  p.props[src.id]=[ctx.rows[1].id]
  p.props[dest.id]=[other.id]
  drag()
  assert.deepEqual(p.props[dest.id],[other.id])
  assert.match(actions.toast[0],/Relation/)
  src.type='text'
  dest.type='number'
  p.props[src.id]='not a number'
  p.props[dest.id]=500
  drag()
  assert.equal(p.props[dest.id],500)
  assert.equal(actions.mutations,undefined)
  for(const type of ['select','status','multi']){
    src.type=dest.type=type
    src.options=[{name:'A,B'}]
    dest.options=[{name:'B'}]
    p.props[src.id]=type==='multi'?['A,B']:'A,B'
    p.props[dest.id]=type==='multi'?['B']:'B'
    ctx.configLocked=true
    drag()
    assert.deepEqual(p.props[dest.id],type==='multi'?['B']:'B')
    ctx.configLocked=false
    drag()
    assert.deepEqual(p.props[dest.id],p.props[src.id])
    assert.deepEqual(dest.options.map(x=>x.name),['B','A,B'])
  }
})
