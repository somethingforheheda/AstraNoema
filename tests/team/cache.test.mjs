// Exercise the exact code bundled into the team client, without browser dependencies.
import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['client/team-cache.ts'],
  bundle: true,
  write: false,
  format: 'esm',
})
const { unpackRows, unpackPages, restoreSnapshot } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const makeRow = (id, version) => ({ id, version, value: { id, title: 'Note ' + id } })

test('team cache checks IDs, order and the version of every stored page or database', () => {
  const ids = ['b', 'a']
  const versions = { a: 1, b: 3 }
  const rows = [makeRow('a', 1), makeRow('b', 3)]
  const unpack = (records) => unpackRows(ids, versions, records, 3)
  assert.deepEqual(Object.keys(unpack(rows)), ids)
  for (const bad of [
    [rows[0]],
    [rows[0], rows[0]],
    [rows[0], makeRow('c', 3)],
    [rows[0], makeRow('b', 2)],
    [rows[0], { ...rows[1], value: { id: 'a' } }],
    [{ id: 'a' }, { id: 'b' }],
  ])
    assert.throws(() => unpack(bad))
  assert.throws(() => unpackRows(['a', 'a'], versions, rows, 3))
  assert.throws(() => unpackRows(ids, versions, rows, 2))
})

function state() {
  return {
    rev: 4,
    access: 7,
    pages: { a: { id: 'a', title: 'Before' }, b: { id: 'b' } },
    dbs: { tasks: { id: 'tasks' } },
    versions: { pages: { a: 3, b: 4 }, dbs: { tasks: 1 } },
    info: { roles: { a: 5, b: 5 }, dbRoles: { tasks: 4 } },
  }
}
function changes() {
  return {
    rev: 6,
    access: 7,
    full: false,
    roles: { a: 5 },
    dbRoles: { tasks: 4 },
    doc: { pages: { a: { id: 'a', title: 'After' } }, dbs: { tasks: { id: 'tasks', title: 'Now' } } },
    versions: { pages: { a: 5 }, dbs: { tasks: 6 } },
  }
}
const user = { user: { id: 'owner' }, public: false }
test('hydration applies both maps and the fresh identity but keeps unchanged items', () => {
  const result = restoreSnapshot(state(), changes(), user)
  assert.equal(result.doc.pages.a.title, 'After')
  assert.equal(result.doc.dbs.tasks.title, 'Now')
  assert.equal(result.doc.pages.b.id, 'b')
  assert.equal(result.roles.b, 5)
  assert.equal(result.versions.pages.b, 4)
  assert.equal(result.versions.dbs.tasks, 6)
  assert.equal(result.user.id, 'owner')
})
test('directory headers are disjoint from editable rows and carry an independent page clock', () => {
  const meta = {format:3, rev:4, versions:state().versions, pageOrder:['a','b'],
    directory:[{id:'a',version:3,header:{id:'a',blocks:[]}}]}
  const b = makeRow('b',4)
  let cached
  const entries = unpackPages(meta,[b], rows => { cached = [...rows.keys()] })
  assert.deepEqual(cached,['b'])
  assert.deepEqual(entries.deferredBodies,['a'])
  assert.deepEqual(Object.keys(entries.pages),['a','b'])
  assert.equal(unpackPages({...meta,format:2,directory:undefined},[makeRow('a',3),b]).deferredBodies,undefined)
  for (const patch of [
    m=>{m.format=2},m=>{m.directory=[]},m=>{m.directory[0].version++},
    m=>{m.directory[0].header.blocks=[{id:'text'}]},m=>{m.directory[0].header.db='tasks'},
    m=>{m.directory[0].header.id='b'},m=>{m.directory[0].header.trash=1},
  ]) {
    const bad = structuredClone(meta)
    patch(bad)
    assert.throws(()=>unpackPages(bad,[b]))
  }
  assert.throws(()=>unpackPages(meta,[makeRow('a',3)]))
  assert.throws(()=>unpackPages(meta,[makeRow('a',3),b]))
})

test('warm server increments materialize only changed directory entries', () => {
  const cached = {...state(),deferredBodies:['a','b']}
  const current = restoreSnapshot(cached,changes(),user)
  assert.equal(current.doc.pages.a.title,'After')
  assert.deepEqual(current.deferredBodies,['b'])
  assert.equal(restoreSnapshot({...state(),deferredBodies:['a']},changes(),user).deferredBodies,undefined)
})

test('a stale, anonymous, mismatched or partial delta cannot be used to prime a write', () => {
  assert.throws(() => restoreSnapshot(state(), changes(), { ...user, public: true }))
  for (const patch of [
    { full: true },
    { access: 6 },
    { rev: 3 },
    { roles: {} },
    { dbRoles: {} },
    { versions: { pages: {}, dbs: {} } },
    { versions: { pages: { a: 4 }, dbs: { tasks: 6 } } },
    { versions: { pages: { a: 7 }, dbs: { tasks: 6 } } },
    { versions: { pages: { a: 5, b: 5 }, dbs: { tasks: 6 } } },
    { doc: { ...changes().doc, pages: { a: { id: 'b' } } } },
  ])
    assert.throws(() => restoreSnapshot(state(), { ...changes(), ...patch }, user))
})

test('a malformed database increment cannot partially install the incoming pages or advance versions', () => {
  const cached = state()
  const before = structuredClone(cached)
  const bad = changes()
  bad.versions.dbs.tasks = cached.rev
  assert.throws(() => restoreSnapshot(cached, bad, user))
  assert.deepEqual(cached, before)
})

test('only explicit server updates replace cached sidebar metadata on warm reload', () => {
  const old = { version: 1, tabs: [{ id: 'a', name: 'Original', sections: [], shortcuts: [], options: {} }] }
  const fresh = { version: 2, tabs: [{ ...old.tabs[0], name: 'Current' }] }
  const load = (update) => {
    const cached = state()
    cached.info.sidebar = old
    return restoreSnapshot(cached, { ...changes(), ...update }, user).sidebar
  }
  assert.deepEqual(load({}), old)
  assert.deepEqual(load({ sidebar: fresh }), fresh)
  assert.equal(load({ sidebar: null }), undefined)
})

const recoveryBuild = await build({
  entryPoints: ['client/recovery.ts'], bundle: true, write: false, format: 'esm'
})
const { draftOf, planDraft, lifetime } = await import(
  'data:text/javascript;base64,' + Buffer.from(recoveryBuild.outputFiles[0].contents).toString('base64')
)

test('unsent edits require a verified account, current access epoch and unchanged target records', () => {
  const { pages, dbs, versions } = state()
  const doc = { pages, dbs, name: 'Home', favorites: [], home: 'a' }
  const info = { ...user, roles: { a: 5, b: 5 }, dbRoles: {tasks: 4}, schemaLocked: {}, records: {}, aiBlocked: {}, canCreate: true }
  const delta = {pages: {a: {id:'a', title:'Draft A'}}}
  const draft = draftOf(delta, doc, versions, 4, 7, false)
  const plan = (snapshot = draft, current = doc, tags = versions, actor = info) =>
    planDraft(snapshot, current, tags, actor, 8, 7)
  assert.deepEqual(plan(), {status:'ready',delta})
  assert.deepEqual(plan({...draft,needsReview:true}), {status:'review',delta})
  assert.equal(plan({...draft,needsReview:true},{...doc,pages:delta.pages}).status,'current')
  assert.equal(plan({...draft,needsReview:true, access:1}).status,'discard')
  assert.equal(plan({...draft,at:Date.now()-lifetime-1}).status, 'discard')
  assert.equal(plan({...draft,rev:12}).status, 'discard')
  assert.equal(plan({...draft,access:8}).status, 'discard')
  assert.equal(plan(draft,doc,versions,{...info,public:true}).status,'discard')
  assert.equal(plan(draft,doc,versions,{...info,roles:{}}).status,'discard')
  assert.equal(plan(draft,doc,versions,{...info,roles:{a:1}}).status,'review')
  assert.equal(plan(draft,doc,{ ...versions,pages:{a:7,b:4}}).status, 'review')
  assert.equal(plan(draft,doc,{ ...versions,pages:{a:3,b:7}}).status, 'ready')
  assert.equal(plan(draft,{...doc,pages:delta.pages}).status,'current')
  assert.equal(plan(draft,{...doc,pages:{}}).status,'discard')
  assert.equal(plan({...draft,ai:true},doc,versions,{...info,aiBlocked:{a:true}}).status,'discard')
  const added = draftOf({pages:{new:{id:'new',title:'Local'}}},doc,versions,4,7,false)
  assert.equal(plan(added).status,'ready')
  assert.equal(plan(added,doc,versions,{...info,canCreate:false}).status,'discard')
  const schema = draftOf({dbs:{tasks:{id:'tasks',title:'New'}}},doc,versions,4,7,false)
  assert.equal(plan(schema,doc,versions,{...info,schemaLocked:{tasks:true}}).status,'review')
  assert.equal(plan(draftOf({pages:{a:null}},doc,versions,4,7,false)).status,'review')
  assert.equal(plan(draftOf({home:'b'},doc,versions,4,7,false),{...doc,home:'c'}).status,'review')
})

test('only the verified primary snapshot can bridge an uninterrupted workspace-removal interval', () => {
  const { pages, dbs, versions } = state()
  const doc = { pages, dbs, name: 'Home', favorites: [], home: 'a' }
  const delta = { pages: { a: { id: 'a', title: 'A draft from an older browser' } } }
  // Older journals know only the original access cursor. No local rewrite.
  const draft = draftOf(delta, doc, versions, 4, 7, false)
  const info = { ...user, workspace: { id: '' }, roles: { a: 5 }, records: {}, registryAccessFloor: 7 }
  const plan = (patch = {}, edit = draft) => planDraft(edit, doc, versions, { ...info, ...patch }, 9, 9).status
  assert.equal(plan(), 'ready')
  assert.equal(draft.access, 7)
  assert.equal(plan({}, { ...draft, access: 8 }), 'ready')
  assert.equal(plan({ roles: { a: 1 } }), 'review')
  assert.equal(plan({ roles: {} }), 'discard')
  assert.equal(plan({ public: true }), 'discard')
  assert.equal(plan({ workspace: { id: 'child' } }), 'discard')
  assert.equal(plan({ workspace: undefined }), 'discard')
  for (const registryAccessFloor of [8, 9, 10, 0, -1, null, '3', undefined, 6.5, NaN]) {
    assert.equal(plan({ registryAccessFloor }), 'discard')
  }
  for (const access of [10, 1, '7', NaN, 7.5]) assert.equal(plan({}, { ...draft, access }), 'discard')
  const cached = state()
  cached.info.registryAccessFloor = 1
  assert.equal(restoreSnapshot(cached, changes(), info).registryAccessFloor, undefined)
  assert.equal(restoreSnapshot(state(), { ...changes(), registryAccessFloor: 5 }, user).registryAccessFloor, 5)
})

test('content editors recover only compatible new database rows, never schema changes or lost permissions', () => {
  const { pages, versions } = state()
  const db = { id: 'tasks', page: 'a', seq: 1, order: ['b'], columns: [{ id: 'title', type: 'title' }] }
  const doc = { pages, dbs: { tasks: db }, name: 'Home', favorites: [], home: 'a' }
  const info = { ...user, roles: { a: 3, b: 3 }, dbRoles: { tasks: 3 }, readOnly: { tasks: ['private'] },
    records: {}, aiBlocked: {}, schemaLocked: { tasks: true }, canCreate: true }
  const create = () => ({
    dbs: { tasks: { ...db, seq: 2, order: ['new', 'b'] } },
    pages: { new: { id: 'new', db: 'tasks', parent: 'a', num: 2, title: 'Draft', props: {} } },
  })
  const plan = (delta, actor = info, current = doc, tags = versions) =>
    planDraft(draftOf(delta, doc, versions, 4, 7, false), current, tags, actor, 8, 7).status
  assert.equal(plan(create()), 'ready')
  // BUG-018: a guest can create records, not root pages.
  assert.equal(plan(create(), { ...info, canCreate:false }), 'ready')
  const concurrent = {...doc, dbs:{tasks:{...db,seq:2,order:['b','peer']}}}
  assert.equal(plan(create(), {...info,canCreate:false}, concurrent), 'review')
  assert.notEqual(plan(create(), { ...info, canCreate:false, dbRoles:{ tasks:1 } }), 'ready')
  assert.equal(plan(create(), { ...info, dbRoles: { tasks: 4 } }), 'ready')
  for (const edit of [
    d => { d.dbs.tasks.columns = [] },
    d => { d.dbs.tasks.seq = 900 },
    d => { d.dbs.tasks.order = ['new'] },
    d => { d.dbs.tasks.order = ['b', 'b'] },
    d => { d.pages.new.props.private = 'not writable' },
    d => { d.pages.new.db = 'different' },
    d => { d.pages.new.num = 1 },
    d => { d.pages.new.parent = 'missing' },
    d => { delete d.pages.new },
  ]) {
    const delta = create()
    edit(delta)
    assert.equal(plan(delta), 'review')
  }
  assert.equal(plan(create(), { ...info, dbRoles: { tasks: 1 } }), 'review')
  assert.equal(plan(create(), { ...info, roles: { ...info.roles, a: 1 } }), 'review')
  assert.equal(plan(create(), info, doc, { ...versions, dbs: { tasks: 6 } }), 'review')
  const locked = { ...doc, pages: { ...pages, a: { ...pages.a, locked: true } } }
  assert.equal(plan(create(), info, locked), 'ready')
  assert.equal(plan(create(), { ...info, pageLocks: { a: true } }, locked), 'review')
  assert.equal(plan(create(), info, { ...doc, dbs: { tasks: { ...db, locked: true } } }), 'review')
})

test('BUG-091: a guest can recover a new subpage only under the editable shared parent',()=>{
  const {pages,dbs,versions}=state()
  const doc={pages,dbs,name:'Home',favorites:[],home:'a'}
  const child={id:'c',title:'Draft',parent:'a',blocks:[],props:{}}
  const delta={pages:{c:child,a:{...pages.a,blocks:[{id:'link',type:'page',page:'c'}]}}}
  const draft=draftOf(delta,doc,versions,4,7,false)
  const review=role=>planDraft(draft,doc,versions,{...user,roles:{a:role},canCreate:false,records:{}},4,7)
  assert.equal(review(4).status,'ready')
  assert.equal(review(1).status,'discard')
  delete child.parent
  assert.equal(review(4).status,'discard')
})

test('BUG-092: nested guest drafts and inline databases must trace back to a currently editable host',()=>{
  const {pages,dbs,versions}=state()
  const doc={pages,dbs,name:'Home',favorites:[],home:'a'}
  const delta={pages:{
    a:{...pages.a,blocks:[{id:'link',type:'page',page:'sub'}]},
    sub:{id:'sub',parent:'a',blocks:[{id:'child',type:'page',page:'nested'}]},
    nested:{id:'nested',parent:'sub',blocks:[{id:'grid',type:'database',db:'inline'}]},
    row:{id:'row',parent:'nested',db:'inline',props:{}}
  },dbs:{inline:{id:'inline',page:'nested',order:['row'],seq:1}}}
  const check=(edit,role=4)=>planDraft(draftOf(edit,doc,versions,4,7,false),doc,versions,
    {...user,roles:{a:role},records:{},canCreate:false},4,7).status
  assert.equal(check(delta),'ready')
  assert.equal(check(delta,1),'discard')
  const detached=structuredClone(delta)
  detached.pages.sub.parent='nested'
  assert.equal(check(detached),'discard')
  const inline={pages:{a:{...pages.a,blocks:delta.pages.nested.blocks}},dbs:{inline:{id:'inline',page:'a',order:[],seq:0}}}
  assert.equal(check(inline),'ready')
  inline.dbs.inline.page='missing'
  assert.equal(check(inline),'discard')
})

test('offline guest insert chains can include new parent rows in shared and new inline databases', () => {
  const {pages, versions}=state()
  const db={id:'tasks',page:'a',subitems:true,seq:0,order:[]}
  const doc={pages,dbs:{tasks:db},name:'Home',favorites:[],home:'a'}
  const info={...user,roles:{a:3},dbRoles:{tasks:3},canCreate:false,schemaLocked:{tasks:true},records:{}}
  const delta={pages:{
    third:{id:'third',parent:'second',db:'tasks',num:3,props:{}},
    first:{id:'first',parent:'a',db:'tasks',num:1,props:{}},
    second:{id:'second',parent:'first',db:'tasks',num:2,props:{}}
  },dbs:{tasks:{...db,seq:3,order:['first','second','third']}}}
  const check=(batch,base=doc,actor=info)=>{
    const tags=base.dbs.tasks?versions:{...versions,dbs:{}}
    return planDraft(draftOf(batch,base,tags,4,7,false),base,tags,actor,4,7)
  }
  assert.deepEqual(check(delta),{status:'ready',delta})
  for(const change of [r=>r.parent='third', r=>r.parent='missing', r=>r.db='elsewhere',
    r=>r.trash=123, r=>r.template=true]) {
    const invalid=structuredClone(delta)
    change(invalid.pages.first)
    assert.equal(check(invalid).status,'discard')
  }
  const inline={...delta,pages:{...delta.pages,a:{...pages.a,blocks:[{id:'grid',type:'database',db:'tasks'}]}}}
  assert.equal(check(inline,{...doc,dbs:{}},{...info,roles:{a:4}}).status,'ready')
  assert.equal(check(inline,{...doc,dbs:{}}).status,'discard')
})
