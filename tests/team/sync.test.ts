import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { generateWorkspace, SCENARIOS } from '../../bench/dataset.ts'

// Bundle only the production Sync and state modules. Stub the browser and transport.
;(globalThis as any).window = globalThis
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } })
;(globalThis as any).location = { pathname: '/', origin: 'https://example.test' }
const surfaces = { '#pop': { firstElementChild: null }, '#tooltip': { hidden: true } }
;(globalThis as any).document = {
  dispatchEvent() {},
  querySelector: (selector) => surfaces[selector] || null,
}
const built = await build({
  stdin: {
    contents: `export {Sync} from './client/sync.ts'
      export {decodeSnapshot, identity} from './client/sync-contract.ts'
      export {S, change, typing} from './public/state.js'
      export {sidebarStructureKey} from './public/navigation.js'
      export {setCell, query, cell} from './public/model.js'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
})
const { Sync, S, change, typing, sidebarStructureKey, setCell, query, cell, decodeSnapshot, identity } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64')
)

function syncAck(doc, body, rev) {
  const pages = body.delta?.pages || {}, dbs = body.delta?.dbs || {}
  const map = (items, value) => Object.fromEntries(Object.keys(items).map(k => [k, value]))
  return {
    rev, full: false, access: body.access, ...(body.action === 'commit' ? { commit: rev } : {}),
    versions: { pages: map(pages, rev), dbs: map(dbs, rev) },
    roles: map(pages, 5), areas: map(pages, 'mine'), owners: map(pages, true),
    dbRoles: map(dbs, 5), readOnly: map(dbs, []), rules: {}, schemaLocked: {}, aiBlocked: {},
    records: Object.fromEntries(Object.values<any>(pages).filter(p => p.db).map(p => [p.id, true])),
    doc: { schema: 1, pages, dbs, home: doc.home, name: doc.name, favorites: doc.favorites },
  }
}

function sample(size = 'daily') {
  const { doc } = generateWorkspace(SCENARIOS[size])
  const team = new Sync()
  Object.assign(S, { team, doc, rev: 1, disconnected: false, base: structuredClone(doc), pageId: doc.home, render: () => {} })
  team.info = {
    roles: Object.fromEntries(Object.keys(doc.pages).map(id => [id, 5])),
    records: {},
    readOnly: {},
    areas: {},
    owners: {},
    dbRoles: {},
    rules: {},
    schemaLocked: {},
    aiBlocked: {},
  }
  const db = doc.dbs.bench_main_db,
    record = doc.pages.r_1
  const col = (id) => db.columns.find((c) => c.id === id)
  const edit = (p, c, val, delta = true) =>
    change(
      c.name,
      () => setCell(doc, p, c, val),
      { type: 'db', db: db.id, kind: 'cell', rows: [p], colId: c.id, delta },
      p,
    )
  return { doc, team, db, record, col, edit }
}

test('a read-only host replays only its own still-writable linked records', () => {
  const { doc, team, db, record } = sample()
  const link = {type: 'database', linked: true, db: db.id}
  const host = doc.pages['linked-host'] = { id: 'linked-host', locked: true, blocks: [link] }
  const other = doc.pages['other-host'] = { ...host, id: 'other-host' }
  Object.assign(team.info.roles, { [host.id]: 1, [other.id]: 1, [record.id]: 3 })
  team.info.dbRoles[db.id] = 3
  Object.assign(S, {pageId: host.id, peekId: null})
  try {
    typing(record, record.id + '-title', () => (record.title = 'Edited from the linked view'))
    assert.equal(team.canReplayRecords(host, false), true)
    assert.equal(team.canReplayRecords(other, false), false)
    assert.equal(team.canReplayRecords(host, true), false)
    host.blocks = []
    assert.equal(team.canReplayRecords(host, false), false)
    host.blocks = [link]
    record.locked = true
    assert.equal(team.canReplayRecords(host, false), false)
    record.locked = false
    team.info.roles[record.id] = 1
    assert.equal(team.canReplayRecords(host, false), false)
    team.info.roles[record.id] = 3
    team.info.dbRoles[db.id] = 1
    assert.equal(team.canReplayRecords(host, false), false)
    team.info.dbRoles[db.id] = 3
    team.info.readOnly[db.id] = ['title']
    assert.equal(team.canReplayRecords(host, false), false)
    team.info.readOnly[db.id] = ['unrelated']
    assert.equal(team.canReplayRecords(host, false), true)
    team.undoStack.at(-1).b.name = 'unrelated workspace change'
    assert.equal(team.canReplayRecords(host, false), false)
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
})

for (const linked of [false, true]) {
  test(`team ${linked ? 'linked' : 'inline'} database title typing saves and undoes the whole rename`, async (t) => {
    const { doc, team, db } = sample()
    const host = doc.pages[doc.home]
    host.database = false
    host.title = 'Bug page'
    if (linked) {
      const source = { ...structuredClone(host), id: 'database_source', database: true, title: db.title }
      doc.pages[source.id] = source
      db.page = source.id
    }
    S.base = structuredClone(doc)
    const original = db.title
    let now = Date.now(), rev = 1
    t.mock.method(Date, 'now', () => (now += 10))
    const requests = []
    t.mock.method(globalThis, 'fetch', async (_, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const delta = body.delta
      return Response.json(syncAck(doc, body, ++rev))
    })
    const rename = (value) =>
      typing(S.doc.pages[host.id], 'inline-db-name', () => {
        const current = S.doc.dbs[db.id]
        current.title = value
        if (S.doc.pages[current.page]?.database) S.doc.pages[current.page].title = value
      }, 'workspace')
    try {
      rename('Bug')
      rename('Bug 管理')
      assert.equal(team.undoStack.length, 1, 'continuous title input must remain one undo step')
      assert.equal(team.undoStack[0].a.dbs[db.id].title, original)
      assert.equal(team.undoStack[0].b.dbs[db.id].title, 'Bug 管理')
      await team.flush()
      assert.equal(S.status, 'saved')
      assert.equal(requests.at(-1).delta.dbs[db.id].title, 'Bug 管理')
      if (linked) assert.equal(requests.at(-1).delta.pages[db.page].title, 'Bug 管理')

      team.undo()
      assert.equal(S.doc.dbs[db.id].title, original)
      assert.equal(S.doc.pages[host.id].title, 'Bug page')
      if (linked) assert.equal(S.doc.pages[db.page].title, original)
      await team.flush()
      assert.equal(S.status, 'saved')
      assert.equal(requests.at(-1).delta.dbs[db.id].title, original)
      if (linked) assert.equal(requests.at(-1).delta.pages[db.page].title, original)

      team.undo(true)
      assert.equal(S.doc.dbs[db.id].title, 'Bug 管理')
      assert.equal(S.doc.pages[host.id].title, 'Bug page')
      if (linked) assert.equal(S.doc.pages[db.page].title, 'Bug 管理')
      await team.flush()
      assert.equal(S.status, 'saved')
      assert.equal(requests.at(-1).delta.dbs[db.id].title, 'Bug 管理')
      if (linked) assert.equal(requests.at(-1).delta.pages[db.page].title, 'Bug 管理')
      assert.equal(requests.length, 3)
    } finally {
      team.ended = true
      clearTimeout(team.timer)
    }
  })
}

test('ordinary team typing still snapshots only its own page', () => {
  const { doc, team, record } = sample('medium')
  let unrelatedReads = 0
  const other = doc.pages.r_9000
  Object.defineProperty(doc.pages, 'r_9000', {
    enumerable: true,
    get() {
      unrelatedReads++
      return other
    },
  })
  try {
    typing(record, record.id + '-title', () => (record.title = 'Renamed record'))
    assert.equal(unrelatedReads, 0, 'typing must not traverse unrelated pages')
    assert.equal(team.fullCheck, false)
    assert.deepEqual(Object.keys(team.undoStack[0].b.pages), [record.id])
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
})

test('10k team cell changes keep separate undo steps and send only modified records', async () => {
  const { doc, team, record, col, edit } = sample('medium')
  const before = record.props.c_qty
  const requests = []
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    return Response.json(syncAck(doc, body, 2))
  }
  let unrelatedReads = 0
  const other = doc.pages.r_9000
  Object.defineProperty(doc.pages, 'r_9000', {
    enumerable: true,
    get() {
      unrelatedReads++
      return other
    },
  })
  edit(record, col('c_qty'), 99)
  edit(record, col('c_qty'), 100)
  edit(doc.pages.r_2, col('title'), 'renamed')
  try {
    await team.flush()
    assert.equal(S.status, 'saved')
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
  assert.equal(requests.length, 1)
  assert.deepEqual(Object.keys(requests[0].delta.pages), ['r_1', 'r_2'])
  assert.equal(requests[0].delta.pages.r_1.props.c_qty, 100)
  assert.equal(team.undoStack.length, 3)
  assert.equal(team.undoStack[0].a.pages.r_1.props.c_qty, before)
  assert.equal(team.undoStack[1].a.pages.r_1.props.c_qty, 99)
  assert.equal(unrelatedReads, 0, 'single cell editing must not traverse unrelated pages')
})

test('relation and schema changes still capture other records and schema', () => {
  const { db, team, record, col, edit } = sample()
  edit(record, col('c_rel'), [])
  assert.equal(team.fullCheck, true)
  change(
    'add option',
    () => {
      col('c_status').options.push({ name: 'X' })
      record.props.c_status = 'X'
    },
    { type: 'db', db: db.id, kind: 'cell', rows: [record], colId: 'c_status', delta: false },
    record,
  )
  assert.ok(team.undoStack.at(-1).b.dbs[db.id])
  clearTimeout(team.timer)
})

test('a remote edit refreshes dependent formulas and filtered rows', () => {
  const { doc, team, record, col, db } = sample()
  const target = doc.pages[record.props.c_rel[0]]
  const view = { filters: [{ col: 'c_rollup', op: 'gt', value: 5000 }] }
  const before = cell(doc, record, col('c_score_f'))
  assert.equal(query(doc, db, view).length, 0)
  const next = structuredClone(target)
  next.props.rel_score = 9999
  team.apply({
    full: false,
    rev: 3,
    versions: { pages: {}, dbs: {} },
    doc: { pages: { [next.id]: next }, dbs: {}, home: doc.home, name: doc.name, favorites: doc.favorites },
  })
  assert.ok(query(doc, db, view).includes(record))
  assert.notEqual(cell(doc, record, col('c_score_f')), before)
})

test('full sync adopts remote page order without discarding an unsent local move', () => {
  const { doc, team } = sample()
  S.pageId = 'no-active-page'
  team.updated = () => {}
  const keys = Object.keys(doc.pages)
  const original = doc.pages[keys[0]]
  const remote = structuredClone(doc)
  remote.pages = Object.fromEntries(Object.entries(remote.pages).reverse())
  const payload = { ...team.info, full: true, rev: 2, doc: remote, versions: { pages: {}, dbs: {} } }
  team.apply(payload)
  assert.deepEqual(Object.keys(S.base.pages), [...keys].reverse())
  assert.deepEqual(Object.keys(S.doc.pages), Object.keys(S.base.pages))
  assert.equal(S.doc.pages[keys[0]], original)
  team.dirty = true
  doc.pages = Object.fromEntries(keys.map((id) => [id, doc.pages[id]]))
  team.apply({ ...payload, rev: 3 })
  assert.deepEqual(Object.keys(S.doc.pages), keys)
  assert.deepEqual(Object.keys(S.base.pages), [...keys].reverse())
})

test('large workspace cache never samples unacknowledged typing or cell edits', () => {
  const { doc, team, record, col, edit } = sample('medium')
  team.setBaseDoc(doc)
  const title = record.title
  const other = doc.pages.r_2
  const value = other.props.c_qty
  assert.equal(team.baseShallow, true)
  try {
    typing(record, record.id + '-title', () => (record.title = 'Draft only'))
    edit(other, col('c_qty'), 1234567)
    assert.equal(S.base.pages[record.id].title, title)
    assert.equal(S.base.pages[other.id].props.c_qty, value)
    assert.equal(S.base.pages.r_9000, doc.pages.r_9000)
    assert.equal(doc.pages[record.id].title, 'Draft only')
    assert.equal(other.props.c_qty, 1234567)
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
})

test('undo and redo a single record without walking 10k unrelated pages or clobbering remote fields', async () => {
  const { doc, team, record } = sample('medium')
  team.setBaseDoc(doc)
  const before = record.title
  const other = doc.pages.r_9000
  let scans = 0
  Object.defineProperty(doc.pages, other.id, {
    enumerable: true,
    get() {
      scans++
      return other
    },
  })
  const commits = []
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body)
    commits.push(body.delta)
    return Response.json(syncAck(doc, body, 3 + commits.length))
  }
  try {
    typing(record, 'title', () => (record.title = 'Revision'))
    await team.flush()
    const remote = structuredClone(S.doc.pages[record.id])
    remote.props.c_qty = 193
    S.doc.pages[record.id] = remote
    S.base.pages[record.id] = structuredClone(remote)
    team.undo()
    assert.equal(S.doc.pages[record.id].title, before)
    assert.equal(S.doc.pages[record.id].props.c_qty, 193)
    assert.equal(S.base.pages[record.id].title, 'Revision')
    await team.flush()
    team.undo(true)
    assert.equal(S.doc.pages[record.id].title, 'Revision')
    assert.equal(S.doc.pages[record.id].props.c_qty, 193)
    await team.flush()
    assert.equal(scans, 0)
    assert.equal(commits.length, 3)
    for (const sent of commits) {
      assert.deepEqual(Object.keys(sent), ['pages'])
      assert.deepEqual(Object.keys(sent.pages), [record.id])
    }
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
})

for (const stored of [true, false]) {
  test('new nested page history preserves its parent and the server baseline, stored=' + stored, () => {
    const { doc, team } = sample('daily')
    const parent: any = { id: 'parent', title: 'Parent', props: {}, blocks: [{id:'text',type:'text',html:'Note'}] }
    doc.pages.parent = parent
    team.info.roles.parent = 5
    team.setBaseDoc(doc)
    const p = { id: 'created', parent: parent.id, title: 'Page', props: {}, blocks: [] }
    try {
      change('Add subpage', () => {
        doc.pages[p.id] = p
        parent.blocks.push({id:'link',type:'page',page:p.id})
      }, false, parent, '', {create:p.id})
      assert.equal(S.base.pages.parent.blocks.length, 1)
      assert.equal(S.base.pages.created, undefined)
      assert.equal(team.undoStack.at(-1).a.page_order, undefined)
      if (stored) {
        team.versions.pages.created = 2
        team.info.roles.created = 5
        S.base.pages.created = structuredClone(p)
      }
      S.pageId = p.id
      team.undo(false, true)
      assert.equal(S.doc.pages.created.id, p.id)
      assert.equal(S.doc.pages.parent.blocks[1].page, p.id)
      assert.equal(team.canUndo(false), true)
      S.pageId = parent.id
      team.undo(false, true)
      assert.equal(S.doc.pages.parent.blocks.length, 1)
      if (stored) assert.ok(S.doc.pages.created.trash)
      else assert.equal(S.doc.pages.created, undefined)
      team.undo(true)
      assert.equal(S.doc.pages.created.title, 'Page')
      assert.equal(S.doc.pages.created.trash, undefined)
      S.pageId = p.id
      team.undo(false, true)
      assert.equal(S.doc.pages.created.trash, undefined)
      assert.equal(S.doc.pages.parent.blocks[1].page, p.id)
      assert.equal(team.fullCheck, false)
    } finally {
      team.ended = true
      clearTimeout(team.timer)
    }
  })
}

test('typing groups remember both endpoints, split after caret moves and group a long IME session', (t) => {
  const { team, record } = sample()
  const start = record.title
  const calls = []
  S.render = (mode, selection) => calls.push({ mode, selection })
  const point = (pos) => ({ page: record.id, bid: '', peek: false, anchor: pos, focus: pos })
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const write = (text, a, b, session=0) => {
    const current = S.doc.pages[record.id]
    typing(current, record.id + '-title', () => { current.title = text }, 'page',
      { before: point(a), after: point(b), session })
  }
  try {
    write('等等', 1, 2)
    write('等等等', 2, 3)
    write('先等等等', 0, 1)
    assert.equal(team.undoStack.length, 2)
    team.undo()
    assert.equal(S.doc.pages[record.id].title, '等等等')
    assert.deepEqual(calls.at(-1), { mode: 'history', selection: { from: point(1), to: point(0) } })
    team.undo()
    assert.equal(S.doc.pages[record.id].title, start)
    assert.deepEqual(calls.at(-1).selection, { from: point(3), to: point(1) })
    team.undo(true)
    assert.deepEqual(calls.at(-1).selection, { from: point(1), to: point(3) })
    write('等等等ci', 3, 5, 92)
    clock += 1800
    write('等等等词', 3, 4, 92)
    assert.equal(team.undoStack.length, 2)
    assert.doesNotMatch(JSON.stringify(team.undoStack.at(-1).b), /"(marks|session|anchor|focus)":/)
    team.undo()
    assert.equal(S.doc.pages[record.id].title, '等等等')
    assert.deepEqual(calls.at(-1).selection, { from: point(4), to: point(3) })
  } finally {
    team.ended = true
    clearTimeout(team.timer)
  }
})

test('a partial order acknowledgement updates the baseline while keeping a second local move',()=>{
  const { doc, team } = sample()
  S.pageId = 'no-active-page'
  team.updated = () => {}
  const keys = Object.keys(doc.pages)
  const first = [...keys].reverse()
  const later = [keys[1],keys[0],...keys.slice(2)]
  doc.pages = Object.fromEntries(later.map(id=>[id,doc.pages[id]]))
  const payload = {
    ...team.info, full:false, rev:2, versions:{pages:{},dbs:{}},
    doc:{pages:{},dbs:{},home:doc.home,favorites:doc.favorites,name:doc.name},
  }
  team.dirty=true
  const existing=S.base.pages[keys[0]]
  team.apply(payload,{page_order:first})
  assert.deepEqual(Object.keys(S.base.pages),first)
  assert.equal(S.base.pages[keys[0]],existing)
  assert.deepEqual(Object.keys(S.doc.pages),later)
  team.apply({...payload,rev:3},{page_order:later})
  assert.deepEqual(Object.keys(S.base.pages),later)
  assert.deepEqual(Object.keys(S.doc.pages),later)
})

test('an empty pull advances only a current sidebar key and cannot hide real changes', () => {
  const { doc, team, record, db } = sample('small')
  const priorRev = S.rev, priorSerial = S.editSerial
  team.access = 7
  S.rev = 10
  const root = { dataset: { structKey: sidebarStructureKey() } }
  surfaces['#sidebar'] = root
  const pull = (extra = {}, sent = {}) => team.apply({
    full: false, rev: S.rev + 1, access: 7, versions: { pages: {}, dbs: {} },
    doc: { pages: {}, dbs: {}, home: doc.home, name: doc.name, favorites: doc.favorites },
    ...extra,
  }, sent)
  const reject = (run) => {
    const key = root.dataset.structKey = sidebarStructureKey()
    run()
    assert.equal(root.dataset.structKey, key)
    assert.notEqual(root.dataset.structKey, sidebarStructureKey())
  }
  try {
    const initial = root.dataset.structKey
    pull()
    assert.notEqual(root.dataset.structKey, initial)
    assert.equal(root.dataset.structKey, sidebarStructureKey())
    pull({ roles: {}, areas: {}, readOnly: {} })
    assert.equal(root.dataset.structKey, sidebarStructureKey())

    reject(() => { S.editSerial++; pull() })
    const stale = root.dataset.structKey
    pull()
    assert.equal(root.dataset.structKey, stale, 'a second empty pull must not repair an obsolete tree')
    reject(() => pull({ access: 8 }))
    reject(() => pull({ roles: { [record.id]: 1 } }))
    reject(() => pull({ areas: { [record.id]: 'shared' } }))
    reject(() => pull({ readOnly: { [db.id]: ['title'] } }))
    reject(() => pull({ sidebar: { version: 12 } }))
    reject(() => pull({ versions: { pages: { [record.id]: S.rev + 1 }, dbs: {} } }))
    reject(() => pull({}, { page_order: Object.keys(doc.pages) }))
    for (const [kind, item] of [['pages', record], ['dbs', db]]) {
      const incoming = { pages: {}, dbs: {}, home: doc.home, name: doc.name, favorites: doc.favorites }
      incoming[kind][item.id] = structuredClone(item)
      reject(() => pull({ doc: incoming }))
    }
    team.dirty = true
    reject(() => pull())
  } finally {
    delete surfaces['#sidebar']
    S.rev = priorRev
    S.editSerial = priorSerial
  }
})


function localIdentity(name = 'Owner') {
  const user = {id: 'owner', kind: 'owner', name}
  return {
    user, people: [user], spaces: [], inbox: [], upload: true,
    share: null, public: false, canCreate: true,
    workspace: {id: '', isPrimary: true, url: '/', name: 'Demo', members: 1},
  }
}

test('sync checks permission maps, item IDs and revisions before publishing any object', () => {
  const { doc, record, db } = sample()
  const cursor = {since: 1, access: 2}
  const packet = syncAck(doc, {delta: {pages: {[record.id]:record}, dbs:{[db.id]:db}}, ...cursor}, 4)
  assert.equal(decodeSnapshot(packet, cursor), packet)
  const blank = syncAck(doc, {...cursor}, 2)
  const {doc: empty, versions} = blank
  const advance = {doc:empty, versions, rev:2, access:2, full:false}
  assert.equal(decodeSnapshot(advance, cursor), advance)
  assert.throws(() => decodeSnapshot(packet))
  assert.throws(() => decodeSnapshot(packet, cursor, true))
  for (const corrupt of [
    x => x.rev = 0, x => x.access = 3,
    x => x.rev = Number.MAX_SAFE_INTEGER + 1,
    x => delete x.roles[record.id], x => delete x.dbRoles[db.id],
    x => x.versions.pages[record.id] = 1, x => x.versions.pages[record.id] = 5,
    x => delete x.versions.dbs[db.id], x => x.versions.pages.other = 1,
    x => x.owners[record.id] = 'false', x => x.areas[record.id] = 'constructor',
    x => x.roles[record.id] = 0, x => x.roles[record.id] = 6, x => x.dbRoles[db.id] = 3.5,
    x => x.doc.dbs[db.id].id = 'wrong', x => x.doc.pages[record.id].id = 'wrong',
    x => x.aiBlocked = JSON.parse('{"__proto__":true}'), x => x.rules = [],
    x => x.readOnly[db.id] = 'all', x => x.user = {id: 'other'},
    x => x.workspace = {id: 'other'}, x => x.doc.favorites = ['constructor'],
  ]) {
    const broken = structuredClone(packet)
    corrupt(broken)
    assert.throws(() => decodeSnapshot(broken, cursor), /同步数据/)
  }
  const full = {...packet, ...localIdentity(), full:true,
    doc: {...packet.doc, home:record.id, favorites:[record.id]}}
  assert.equal(decodeSnapshot(full), full)
  assert.throws(() => decodeSnapshot({...full, share:{children:true, records:true}}))
  assert.throws(() => decodeSnapshot({...full, workspace:{...full.workspace, url:'//elsewhere.invalid'}}))
  assert.equal(identity({...localIdentity(), roles:{a:5}}).roles, undefined)
})

test('invalid or stale commit packets retain the exact pending request and local edits through recovery', async () => {
  const { doc, team, record, col, edit } = sample()
  const requests = []
  team.updated = team.socialEvent = () => {}
  const original = globalThis.fetch
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    const ack = syncAck(doc, body, 2)
    if (requests.length === 1) delete ack.roles[record.id]
    if (requests.length === 2) ack.rev = 0
    return Response.json(ack)
  }
  try {
    edit(record, col('c_qty'), 91)
    for (let n = 0; n < 2; ++n) {
      await team.flush()
      assert.equal(S.status, 'offline')
      assert.equal(S.rev, 1)
      assert.equal(S.doc.pages[record.id].props.c_qty, 91)
      assert.equal(team.pending.body.request, requests[0].request)
    }
    await team.flush()
    assert.equal(S.status, 'saved')
    assert.equal(S.rev, 2)
    assert.equal(team.pending, undefined)
    assert.equal(requests.length, 3)
    assert.deepEqual(requests[0], requests[1])
    assert.deepEqual(requests[0], requests[2])
  } finally {
    team.ended = true
    clearTimeout(team.timer)
    globalThis.fetch = original
  }
})

test('a saved item without permissions is read-only, sparse flags clear only for returned objects', () => {
  const {doc, team, record, db} = sample()
  delete team.info.roles[record.id]
  assert.equal(team.role(record), 0, 'confirmed baseline without permission')
  team.versions.pages[record.id] = 1
  assert.equal(team.role(record), 0)
  assert.equal(team.canEdit(record), false)
  team.info.aiBlocked = {[record.id]:true, other:true}
  team.info.schemaLocked = {[db.id]:true}
  team.info.rules = {[db.id]:{old:true}}
  team.updateInfo(syncAck(doc, {delta: {pages:{[record.id]:record}, dbs:{[db.id]:db}}, access:0}, 2))
  assert.deepEqual(team.info.aiBlocked, {other:true})
  assert.deepEqual(team.info.schemaLocked,{})
  assert.deepEqual(team.info.rules,{})
  assert.equal(team.canEdit(record), true)
})

test('closing a previous socket and late profile reads cannot overwrite newer workspace state', async () => {
  const { team } = sample()
  Object.assign(team.info, localIdentity())
  const sockets = [], pending = []
  const original = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch }
  globalThis.WebSocket = class Mock { constructor() { sockets.push(this) } } as unknown as typeof WebSocket
  globalThis.fetch = async () => new Promise<Response>(r => pending.push(name => r(Response.json(localIdentity(name)))))
  team.paint = team.socialEvent = () => {}
  let refreshes = 0
  team.refresh = () => refreshes++
  const message = (socket, events) => socket.onmessage({data:JSON.stringify({events})})
  const tick = () => new Promise(resolve => setImmediate(resolve))
  try {
    team.connect()
    message(sockets[0], ['portraits'])
    team.connect()
    const peer = {id:'second'}
    team.online = [peer]
    sockets[0].onclose()
    message(sockets[0], ['sync'])
    assert.deepEqual(team.online, [peer])
    assert.equal(refreshes, 0)
    message(sockets[1], ['portraits'])
    message(sockets[1], ['portraits'])
    pending[2]('Fresh')
    await tick()
    pending[0]('Before reconnect')
    pending[1]('Older')
    await tick()
    assert.equal(team.info.user.name, 'Fresh')
    message(sockets[1], ['portraits'])
    team.info = {...team.info, ...localIdentity('After permission update')}
    pending[3]('Before permission update')
    await tick()
    assert.equal(team.info.user.name, 'After permission update')
    message(sockets[1], ['sync'])
    assert.equal(refreshes, 1)
  } finally {
    team.ended = true
    Object.assign(globalThis, original)
  }
})

test('revoked page handles and old sessions cannot acquire the new-page fallback', () => {
  const { doc, team, record } = sample()
  let calls = 0
  const edit = () => team.change('stale edit', () => { calls++ }, false, record)
  assert.equal(team.canEdit(record), true)
  delete team.info.roles[record.id]
  delete team.versions.pages[record.id]
  delete S.base.pages[record.id]
  delete doc.pages[record.id]
  assert.equal(team.role(record), 0)
  edit()
  doc.pages[record.id] = structuredClone(record)
  assert.equal(team.role(doc.pages[record.id]), 5, 'actual unsaved local addition')
  edit()
  assert.equal(calls, 0, 'stale reference cannot edit a new object with the same ID')
  team.info.public = true
  assert.equal(team.canEdit(doc.pages[record.id]), false)
  team.info.public = false
  team.info.roles[record.id] = 5
  S.team = new Sync()
  assert.equal(team.role(doc.pages[record.id]), 0)
  team.change('old tab', () => { calls++ }, false, doc.pages[record.id])
  assert.equal(calls, 0)
})
