import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { generateWorkspace, SCENARIOS } from '../../bench/dataset.ts'

// Bundle only the production Sync and state modules. Stub the browser and transport.
;(globalThis as any).window = globalThis
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } })
;(globalThis as any).location = { pathname: '/' }
const surfaces = { '#pop': { firstElementChild: null }, '#tooltip': { hidden: true } }
;(globalThis as any).document = {
  dispatchEvent() {},
  querySelector: (selector) => surfaces[selector] || null,
}
const built = await build({
  stdin: {
    contents: `export {Sync} from './client/sync.ts'
      export {S, change, typing} from './public/state.js'
      export {sidebarStructureKey} from './public/navigation.js'
      export {setCell, query, cell} from './public/model.js'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
})
const { Sync, S, change, typing, sidebarStructureKey, setCell, query, cell } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64')
)

function sample(size = 'daily') {
  const { doc } = generateWorkspace(SCENARIOS[size])
  const team = new Sync()
  Object.assign(S, { team, doc, base: structuredClone(doc), pageId: doc.home, render: () => {} })
  team.info = {
    roles: {},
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
      return Response.json({
        rev: ++rev,
        full: false,
        versions: {
          pages: Object.fromEntries(Object.keys(delta.pages || {}).map((id) => [id, rev])),
          dbs: Object.fromEntries(Object.keys(delta.dbs || {}).map((id) => [id, rev])),
        },
        doc: { ...doc, ...delta, pages: delta.pages || {}, dbs: delta.dbs || {} },
      })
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
    return Response.json({
      rev: 2,
      full: false,
      versions: { pages: {}, dbs: {} },
      doc: { ...body.delta, dbs: {}, home: doc.home, name: doc.name, favorites: doc.favorites },
    })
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
    return Response.json({
      rev: 3 + commits.length, full: false, versions: { pages: { [record.id]: 3 + commits.length }, dbs: {} },
      doc: { pages: body.delta.pages, dbs: {}, home: doc.home, name: doc.name, favorites: [] },
    })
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
