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
      export {PageQueue} from './client/page-queue.ts'
      export {config as runtime} from './client/net.ts'
      export {SyncTransport, retryDelay} from './client/sync-transport.ts'
      export {statusText} from './public/state.js'
      export {decodeSnapshot, identity} from './client/sync-contract.ts'
      export {captureEdit, replayEdit} from './client/sync-history.ts'
      export {conflictChoices, mergeProjection, reconcile, touchesRestrictedContent} from './client/sync-merge.ts'
      export {planTextRecovery, rebasableConflictPageIds} from './client/sync-session.ts'
      export {planPageRebase} from './client/sync-rebase.ts'
      export {workspaceDelta} from './public/storage.js'
      export {S, change, typing, finishUpload} from './public/state.js'
      export {sidebarStructureKey} from './public/navigation.js'
      export {setCell, query, cell} from './public/model.js'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
})
const {
  PageQueue, Sync, SyncTransport, retryDelay, runtime, statusText, S, change, typing, finishUpload, sidebarStructureKey, setCell, query, cell, decodeSnapshot, identity,
  captureEdit, replayEdit, conflictChoices, mergeProjection, reconcile, touchesRestrictedContent, planPageRebase, planTextRecovery, rebasableConflictPageIds, workspaceDelta,
} = await import(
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

test('a content editor can undo and redo only authorized records on the actual source page', t => {
  const { team, doc, db, record } = sample()
  t.after(() => { team.ended = true; clearTimeout(team.timer) })
  const source = doc.pages[db.page]
  source.locked = true // A read-only projection of the host, while records remain writable.
  Object.assign(team.info.roles, { [source.id]: 3, [record.id]: 3 })
  team.info.dbRoles[db.id] = 3
  team.info.readOnly[db.id] = ['c_price']
  Object.assign(S, { pageId: source.id, peekId: null, base: structuredClone(doc) })
  const qty = record.props.c_qty, price = record.props.c_price
  const allowed = (redo = false) => team.canReplayRecords(S.doc.pages[source.id], redo)
  assert.equal(team.canEdit(source), false)
  // Grid operations use a workspace delta without touching the host page.
  change('Clear cell', () => { delete record.props.c_qty }, 'db:' + db.id, null)
  assert.equal(allowed(), true)
  assert.equal(allowed(true), false)
  team.info.readOnly[db.id].push('c_qty')
  assert.equal(allowed(), false)
  team.info.readOnly[db.id].pop()
  team.info.roles[source.id] = 2
  assert.equal(allowed(), false)
  team.info.roles[source.id] = 3
  db.page = 'elsewhere'
  assert.equal(allowed(), false)
  db.page = source.id
  record.trash = Date.now()
  assert.equal(allowed(), false)
  delete record.trash
  assert.equal(allowed(), true)
  team.undo(false, true)
  assert.equal(S.doc.pages[record.id].props.c_qty, qty)
  assert.equal(allowed(true), true)
  team.info.roles[record.id] = 1
  assert.equal(allowed(true), false)
  team.info.roles[record.id] = 3
  team.undo(true)
  assert.equal(S.doc.pages[record.id].props.c_qty, undefined)
  assert.equal(S.doc.pages[record.id].props.c_price, price)
  assert.deepEqual(S.doc.pages[source.id], S.base.pages[source.id])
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
  assert.throws(() => decodeSnapshot({...packet,pageLocks:{outside:true}}, cursor), /同步数据/)
  assert.throws(() => decodeSnapshot({...packet,pageLocks:{[record.id]:'yes'}}, cursor), /同步数据/)
  const rule = { person: '@creator', onlyAssigned: true, assigned: 0, columns: { amount: { default: 4, grants: { bob: 0 } } } }
  packet.rules[db.id] = rule
  assert.equal(decodeSnapshot(packet, cursor).rules[db.id].columns.amount.grants.bob, 0)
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
    x => x.rules[db.id].assigned = 5, x => x.rules[db.id].columns = null,
    x => x.rules[db.id].columns.amount.grants.bob = '0',
    x => x.rules[db.id].columns.amount.default = -1, x => x.rules[db.id].person = 3,
    x => x.rules[db.id].onlyAssigned = 'false',
    x => x.rules[db.id].columns.amount.grants = JSON.parse('{"constructor":4}'),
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
  assert.equal(decodeSnapshot({...full, registryAccessFloor: 1}).registryAccessFloor, 1)
  assert.equal(decodeSnapshot({...advance, registryAccessFloor: 1}, cursor).registryAccessFloor, 1)
  assert.equal(identity({...localIdentity(), registryAccessFloor: 1}).registryAccessFloor, undefined)
  for (const registryAccessFloor of [0, null, '1', 0.5, 2, 3, -2]) {
    assert.throws(() => decodeSnapshot({ ...full, registryAccessFloor }), /同步数据/)
    assert.throws(() => decodeSnapshot({ ...advance, registryAccessFloor }, cursor), /同步数据/)
  }
  const child = { ...full.workspace, id: 'child', isPrimary: false, url: '/w/child/' }
  assert.throws(() => decodeSnapshot({ ...full, workspace: child, registryAccessFloor: 1 }), /同步数据/)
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

function pendingResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

test('changing pages during a save keeps the original target and serializes only touched versions', async t => {
  const { doc, team, record, col, edit } = sample()
  Object.assign(team.info, localIdentity())
  team.versions.pages = { [record.id]: 1, unrelated: 1 }
  const wait = pendingResponse()
  const original = globalThis.fetch
  t.after(() => { team.ended = true; globalThis.fetch = original })
  let body
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/team')
    body = JSON.parse(String(init.body))
    return wait.promise
  }
  S.pageId = record.id
  team.nextMeeting = 'meeting-1'
  team.pendingAiWrite = true
  edit(record, col('c_qty'), 917)
  const finished = team.flush()
  assert.equal(body.action, 'commit')
  assert.equal(body.meeting, 'meeting-1')
  assert.equal(body.aiWrite, true)
  assert.deepEqual(body.versions, { pages: { [record.id]: 1 }, dbs: {} })
  assert.deepEqual(Object.keys(body.delta.pages), [record.id])
  S.pageId = doc.home
  wait.resolve(Response.json(syncAck(doc, body, 2)))
  await finished
  assert.equal(S.pageId, doc.home)
  assert.equal(S.base.pages[record.id].props.c_qty, 917)
  assert.equal(S.rev, 2)
  assert.equal(team.pending, undefined)
})

test('a duplicate receipt followed by an outage only retries the original read before sending later typing', async t => {
  const { doc, team, record, col, edit } = sample()
  Object.assign(team.info, localIdentity())
  team.versions.pages = { [record.id]: 1 }
  const original = globalThis.fetch
  t.after(() => { team.ended = true; globalThis.fetch = original })
  const calls = []
  const wait = pendingResponse()
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return wait.promise
    if (calls.length === 2) throw Error('offline')
    if (calls.length === 3) {
      const delta = calls[0].delta
      return Response.json(syncAck(doc, { ...body, delta }, 3))
    }
    return Response.json(syncAck(doc, body, 4))
  }
  edit(record, col('c_qty'), 911)
  const first = team.flush()
  edit(record, col('c_qty'), 912)
  wait.resolve(Response.json({ ...syncAck(doc, calls[0], 2), duplicate: true }))
  await first
  assert.equal(S.status, 'offline')
  assert.equal(team.pending.acknowledged, true)
  assert.equal(S.doc.pages[record.id].props.c_qty, 912)
  await team.flush()
  assert.deepEqual(calls.map(call => call.action), ['commit', 'sync', 'sync', 'commit'])
  assert.deepEqual(calls[1], { since: 1, access: 0, action: 'sync' })
  assert.deepEqual(calls[2], calls[1])
  assert.equal(calls[3].since, 3)
  assert.equal(calls[3].versions.pages[record.id], 3)
  assert.notEqual(calls[3].request, calls[0].request)
  assert.equal(S.base.pages[record.id].props.c_qty, 912)
  assert.equal(S.status, 'saved')
})

test('a workspace or user switch in place retires a late profile and an unacknowledged save together', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  for (const switchUser of [true, false]) {
    const { team, record, doc, edit, col } = sample()
    Object.assign(team.info, localIdentity())
    const profile = pendingResponse(), commit = pendingResponse()
    const requests = []
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init.body))
      requests.push(body)
      return body.action === 'me' ? profile.promise : commit.promise
    }
    try {
      const pending = team.currentIdentity('workspace')
      edit(record, col('c_qty'), 826)
      const saved = team.flush()
      if (switchUser) team.info.user.id = 'new-owner'
      else team.info.workspace.id = 'new-space'
      profile.resolve(switchUser
        ? Response.json(localIdentity('Late'))
        : Response.json({ error: 'expired' }, { status: 401 }))
      commit.resolve(Response.json(syncAck(doc, requests[1], 2)))
      assert.equal(await pending, undefined)
      await saved
      assert.equal(S.rev, 1)
      await team.refresh()
      assert.deepEqual(requests.map(body => body.action), ['me', 'commit'])
      assert.equal(team.role(record), 0)
      assert.equal(await team.connected(), false)
    } finally { team.ended = true }
  }
})

test('ending a workspace aborts its pending request and ignores a late response', async t => {
  const { doc, team } = sample()
  Object.assign(team.info, localIdentity())
  const wait = pendingResponse()
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  let signal: AbortSignal
  globalThis.fetch = async (_url, init) => {
    signal = init.signal
    return wait.promise
  }
  const pending = team.refresh()
  assert.equal(signal.aborted, false)
  team.ended = true
  assert.equal(signal.aborted, true)
  wait.resolve(Response.json(syncAck(doc, { access: 0 }, 3)))
  await pending
  assert.equal(S.rev, 1)
})

test('presence follows the current permitted page and cannot paint from an old socket or a chat page', t => {
  const { doc, record, team } = sample()
  Object.assign(team.info, localIdentity())
  const original = globalThis.WebSocket
  const sockets = []
  let chat = false, paints = 0
  team.ai = { inChatPage: () => chat }
  team.paint = () => { paints++ }
  globalThis.WebSocket = class {
    closed = false
    constructor(url: string) {
      assert.equal(url, 'wss://example.test/live')
      sockets.push(this)
    }
    close() { this.closed = true }
  } as unknown as typeof WebSocket
  t.after(() => { team.ended = true; globalThis.WebSocket = original })
  const message = (socket, page, peer) => socket.onmessage({
    data: JSON.stringify({ events: ['presence'], page, presence: [peer] }),
  })
  S.pageId = doc.home
  team.connect()
  team.connect()
  assert.equal(sockets[0].closed, true)
  message(sockets[0], doc.home, { id: 'retired' })
  message(sockets[1], record.id, { id: 'other-page' })
  message(sockets[1], doc.home, { id: 'invalid', start: -1 })
  chat = true
  message(sockets[1], doc.home, { id: 'hidden' })
  chat = false
  delete team.info.roles[doc.home]
  message(sockets[1], doc.home, { id: 'revoked' })
  assert.equal(paints, 0)
  team.info.roles[doc.home] = 5
  message(sockets[1], doc.home, { id: 'live', row: 'private', block: '_title', start: 0 })
  assert.equal(paints, 1)
  assert.equal(team.online[0].id, 'live')
  assert.equal(team.online[0].row, undefined)
  assert.equal(team.online[0].start, 0)
})

function twoPages() {
  const page = (id: string) => ({ id, title: id, props: {}, blocks: [{ id: 'text', type: 'text', html: 'base' }] })
  const doc = {
    schema: 1, name: 'Demo', home: 'current', favorites: [], dbs: {},
    pages: { current: page('current'), secondary: page('secondary') },
  }
  const team = new Sync()
  const full = (pages, rev: number, access: number) => ({
    ...syncAck(doc, { delta: { pages }, access }, rev), ...localIdentity(), full: true,
  })
  Object.assign(S, {
    team, doc, rev: 1, status: 'saved', disconnected: false, base: structuredClone(doc),
    pageId: doc.home, peekId: null, render: () => {},
  })
  team.updateInfo(full(doc.pages, 1, 1))
  return { team, doc, full }
}

test('a full permission refresh retires revoked pages, the active peek, edit history and delayed profile reads', async t => {
  const { team, doc, full } = twoPages()
  const original = globalThis.fetch
  t.after(() => { team.ended = true; globalThis.fetch = original; S.peekId = null })
  let retention
  team.resetUI = keep => { retention = keep }
  team.undoStack.push({ group: 'local' })
  team.redoStack.push({ group: 'previous' })
  S.peekId = 'secondary'
  const secondary = doc.pages.secondary
  const profile = pendingResponse()
  const head = full({ current: doc.pages.current }, 2, 2)
  head.roles.current = 1
  globalThis.fetch = async (_url, init) =>
    JSON.parse(String(init.body)).action === 'me' ? profile.promise : Response.json(head)
  const old = team.currentIdentity('portraits')
  await team.refresh()
  assert.equal(team.access, 2)
  assert.equal(retention, false)
  assert.equal(S.peekId, null)
  assert.equal(team.undoStack.length + team.redoStack.length, 0)
  assert.equal(team.role(secondary), 0)
  assert.equal(team.canEdit(doc.pages.current), false)
  assert.equal(S.base.pages.secondary, undefined)
  assert.equal(S.doc.pages.secondary, undefined)
  profile.resolve(Response.json(localIdentity('Retired')))
  assert.equal(await old, undefined)
})

test('an independent server change on a conflicting page is retained when retrying the local title', async t => {
  const { team, doc, full } = twoPages()
  const original = globalThis.fetch
  t.after(() => { team.ended = true; globalThis.fetch = original })
  const server = structuredClone(doc)
  server.pages.current.blocks.push({ id: 'new-block', type: 'text', html: 'peer text' })
  const head = full(server.pages, 2, 1)
  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return Response.json({ error: 'version changed' }, { status: 409 })
    if (body.action === 'sync') return Response.json(head)
    return Response.json(syncAck(doc, body, 3))
  }
  typing(doc.pages.current, 'title', () => { doc.pages.current.title = 'local title' })
  await team.flush()
  assert.deepEqual(calls.map(call => call.action), ['commit', 'sync', 'commit'])
  assert.equal(calls[2].since, 2)
  assert.equal(calls[2].versions.pages.current, 2)
  assert.equal(calls[2].delta.pages.current.title, 'local title')
  assert.equal(calls[2].delta.pages.current.blocks[1].html, 'peer text')
  assert.equal(S.status, 'saved')
})

test('profile reads and full snapshots apply the same metadata checks, incremental packets cannot replace identity', t => {
  const { team, full, doc } = twoPages()
  t.after(() => { team.ended = true })
  const head = full(doc.pages, 2, 1)
  const cursor = { since: 1, access: 1 }
  const delta = syncAck(doc, cursor, 2)
  for (const invalid of [
    { spaces: [{ id: 's', name: 'Missing role' }] },
    { inbox: ['untyped'] },
    { upcoming: [{ pid: 'current', due: 'tomorrow', msg: 'later' }] },
    { notifyPrefs: { mentions: 'false' } },
  ]) {
    assert.throws(() => identity({ ...localIdentity(), ...invalid }), /同步数据/)
    assert.throws(() => decodeSnapshot({ ...head, ...invalid }), /同步数据/)
  }
  for (const identityField of [{ people: [] }, { public: true }, { canCreate: true }, { notifyPrefs: {} }])
    assert.throws(() => decodeSnapshot({ ...delta, ...identityField }, cursor), /同步数据/)
})

test('an unchanged edit preserves the timestamp and history, while a real edit stamps the captured page', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const page = Object.assign(doc.pages.current, { updated: 7 })
  for (const scope of ['page', 'workspace']) {
    const entry = captureEdit(doc, page, scope, false)
    const stack = []
    assert.equal(entry.record(doc, stack, page.id, ''), false)
    assert.equal(page.updated, 7)
    assert.equal(stack.length, 0)
  }
  const edit = captureEdit(doc, page, 'page', false)
  const undo = []
  page.blocks[0].html = 'typed'
  assert.equal(edit.record(doc, undo, page.id, ''), true)
  assert.ok(page.updated > 7)
  assert.equal(undo[0].a.pages.current.updated, 7)
  assert.equal(undo[0].b.pages.current.updated, page.updated)
  page.blocks[0].html = 'changed later'
  assert.equal(undo[0].b.pages.current.blocks[0].html, 'typed')
})

test('recording an edit to a child still timestamps the owning page', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const owner = Object.assign(doc.pages.current, { updated: 5 })
  const edit = captureEdit(doc, owner, 'workspace', false)
  doc.pages.secondary.title = 'new title'
  const undo = []
  assert.equal(edit.record(doc, undo, owner.id, ''), true)
  assert.equal(undo[0].b.pages.secondary.title, 'new title')
  assert.equal(undo[0].a.pages.current.updated, 5)
  assert.equal(undo[0].b.pages.current.updated, owner.updated)
})

test('rolling back a failed child creation restores the parent object and detaches its confirmed baseline', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const parent = doc.pages.current
  const base = { ...doc, pages: { ...doc.pages } }
  const edit = captureEdit(doc, parent, { create: 'child' }, false)
  edit.detach(base)
  parent.blocks[0].html = 'not saved'
  delete doc.pages.current
  Object.assign(doc.pages, { child: { ...parent, id: 'child' } })
  const restored = edit.rollback(doc)
  assert.equal(restored.pages.current, parent)
  assert.equal(restored.pages.child, undefined)
  assert.equal(parent.blocks[0].html, 'base')
  parent.blocks[0].html = 'next edit'
  assert.equal(base.pages.current.blocks[0].html, 'base')
})

test('completing an undone upload only updates the redo entry and schedules no write', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const page = doc.pages.current
  const file = { id: 'async', type: 'file', html: '', upload: { id: 'absent' } }
  change('insert file', () => page.blocks.push(file), false, page)
  team.undo()
  const serial = S.editSerial
  const media = { asset: 'fixture', name: 'example.txt' }
  assert.equal(finishUpload('absent', { kind: 'file', media }).length, 0)
  assert.equal(S.editSerial, serial)
  team.undo(true)
  const restored = S.doc.pages.current.blocks.find(b => b.id === 'async')
  assert.deepEqual(restored.media, media)
  assert.equal(restored.upload, undefined)
})

test('a late upload is replayed through both sides of history, including an insertion with a null inverse', t => {
  let now = 1750000000000
  t.mock.method(Date,'now',() => now)
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const parent = doc.pages.current
  const child = {
    id: 'child', parent: parent.id, title: 'child', props: {},
    blocks: [{ id: 'upload', type: 'file', html: '', upload: { id: 'task' } }],
  }
  change('insert page', () => { Object.assign(doc.pages, { child }) }, false, parent, '', { create: child.id })
  assert.equal(team.undoStack[0].a.pages.child, null)
  typing(child, 'child-title', () => { child.title = 'updated' })
  team.undo()
  const media = { asset: 'fixture', name: 'sample.txt' }
  now += 4000
  finishUpload('task', { kind: 'file', media })
  team.undo(true)
  assert.equal(S.doc.pages.child.title, 'updated')
  assert.deepEqual(S.doc.pages.child.blocks[0].media, media)
  team.undo()
  team.undo()
  assert.equal(S.doc.pages.child, undefined)
  team.undo(true)
  assert.deepEqual(S.doc.pages.child.blocks[0].media, media)
  assert.equal(S.doc.pages.child.blocks[0].upload, undefined)
})

test('revoking one of two undo targets leaves both pages and the history entry untouched', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const parent = doc.pages.current
  change('create child', () => {
    parent.title = 'local parent'
    Object.assign(doc.pages, { child: { id: 'child', parent: parent.id, title: 'New page', blocks: [], props: {} } })
  }, false, parent, '', { create: 'child' })
  team.info.roles.child = 1
  const before = structuredClone(doc)
  const entry = team.undoStack.at(-1), original = structuredClone(entry)
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  assert.deepEqual(doc, before)
  assert.deepEqual(entry, original)
  assert.equal(team.canUndo(false), true)
})

test('a newly read-only column blocks replay of its own edit but leaves independent cells eligible', t => {
  const { team, db, record, col, edit } = sample()
  t.after(() => { team.ended = true })
  const old = record.props.c_qty
  edit(record, col('c_qty'), 719)
  const entry = team.undoStack.at(-1)
  team.info.readOnly[db.id] = ['c_qty']
  assert.throws(() => replayEdit(S.doc, team, entry, false), /访问权限/)
  assert.equal(S.doc.pages[record.id].props.c_qty, 719)
  team.info.readOnly[db.id] = ['unrelated']
  team.undo()
  assert.equal(S.doc.pages[record.id].props.c_qty, old)
})

test('a remote prefix survives undo of a disjoint rich text edit after block reordering', () => {
  const original = 'Left context 🐋 middle original right context'
  const edited = original.replace('original', 'revised')
  const page = text => ({
    id: 'page', title: 'page', props: {},
    blocks: [{ id: 'first', type: 'text', html: text }, { id: 'second', type: 'text', html: 'other' }],
  })
  const live = page('peer ' + edited)
  live.blocks.reverse()
  const result = reconcile({ page: page(edited) }, { page: page(original) }, { page: live })
  assert.equal(result.page.blocks[0].id, 'second')
  assert.equal(result.page.blocks[1].html, 'peer ' + original)
  assert.equal(live.blocks[1].html, 'peer ' + edited)
})

test('the keep-both choice duplicates only the single disputed sentence after its descendants', () => {
  const page = text => ({
    id: 'page', title: 'page', props: {}, blocks: [
      { id: 'parent', type: 'text', html: text },
      { id: 'child', type: 'text', html: 'child', depth: 1 },
      { id: 'sibling', type: 'text', html: 'sibling' },
    ],
  })
  const original = page('original'), mine = page('mine'), theirs = page('theirs')
  const choices = conflictChoices('pages', original, mine, theirs)
  assert.deepEqual(choices.both.blocks.map(block => block.html), ['theirs', 'child', 'mine', 'sibling'])
  assert.equal(choices.both.blocks[0].id, 'parent')
  assert.notEqual(choices.both.blocks[2].id, 'parent')
  assert.equal(mine.blocks.length, 3)
  for (const item of [original, mine, theirs]) Object.assign(item.blocks[0], { media: { asset: 'fixture' } })
  assert.equal(conflictChoices('pages', original, mine, theirs).both, undefined)
})

test('an acknowledged clear of home adopts the returned default without dropping a later local favorite', t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const sent = { home: null }
  S.doc.home = null
  S.doc.favorites = ['current']
  const head = syncAck({ ...doc, home: 'secondary', favorites: [] }, { access: 1 }, 2)
  mergeProjection(S.doc, S.base, head, sent, {
    dirty: true, reset: false, fullSync: false, revoked: new Set(), restricted: new Set(),
  })
  assert.equal(S.doc.home, 'secondary')
  assert.equal(S.base.home, 'secondary')
  assert.deepEqual(S.base.favorites, [])
  assert.deepEqual(S.doc.favorites, ['current'])
})

test('a long-page receipt merges independent text with the same timestamps and ownership as general replay', () => {
  const original = {
    id: 'page', parent: 'parent', title: '笔记', props: {}, created: 1, updated: 100,
    blocks: Array.from({length: 512}, (_, i) => ({
      id: 'line' + i, type: i % 32 ? 'text' : 'h2', html: '第' + i + '段', depth: 0,
    })),
  }
  original.blocks[3].html = '<strong>保持原样</strong>'
  for (const [localTime, remoteTime, expected] of [[100, 90, 90], [80, 100, 80], [130, 110, 130], [80, 90, 90]]) {
    const page = structuredClone(original), peer = structuredClone(original)
    page.blocks[511].html = '星念🌿'
    peer.blocks[509].html = '远端'
    page.updated = localTime
    peer.updated = remoteTime
    const wrap = p => ({schema:1, pages:{page:p}, dbs:{}, home:'page', name:'Demo', favorites:[]})
    const doc = wrap(page), base = wrap(structuredClone(original))
    const head = syncAck(doc, {delta:{pages:{page:peer}}, access:1}, 2)
    const expectedPage = reconcile({item:original}, {item:page}, {item:peer}).item
    const result = mergeProjection(doc, base, head, {pages:{page:original}}, {
      dirty:true, reset:false, fullSync:false, revoked:new Set(), restricted:new Set(), textPage:'page',
    })
    const merged = doc.pages.page
    assert.deepEqual(result.conflicts, [])
    assert.equal(result.affected.get('page'), page)
    assert.deepEqual(merged, expectedPage)
    assert.equal(Object.getPrototypeOf(merged), null)
    assert.equal(merged.updated, expected)
    assert.deepEqual(base.pages.page,peer)
    for (const src of [original,page,peer,base.pages.page]) {
      assert.notEqual(merged,src)
      assert.notEqual(merged.props,src.props)
      assert.notEqual(merged.blocks,src.blocks)
      assert.ok(merged.blocks.every((block, i) => block !== src.blocks[i]))
    }
    merged.blocks[509].html = '合并后的新输入'
    assert.equal(peer.blocks[509].html,'远端')
    assert.equal(base.pages.page.blocks[509].html,'远端')
    assert.equal(page.blocks[509].html,'第509段')
    assert.equal(original.blocks[511].html,'第511段')
  }
})

test('long-page receipts keep overlapping edits, structure and access resets on the general merge semantics', () => {
  function run(kind, textPage) {
    const old = {
      id:'page', title:'笔记', props:{}, updated:1,
      blocks:Array.from({length:512},(_,i) => ({id:'line'+i,type:'text',html:'段落'+i})),
    }
    const wrap = p => ({schema:1, pages:{page:p}, dbs:{}, home:'page', name:'Demo', favorites:[]})
    const doc = wrap(structuredClone(old)), base = wrap(structuredClone(old)), peer = structuredClone(old)
    doc.pages.page.blocks[511].html = '我的末行'
    peer.blocks[509].html = '远端修改'
    if (kind === 'overlap') peer.blocks[511].html = '对方的末行'
    if (kind === 'reorder') peer.blocks.reverse()
    if (kind === 'heading') peer.title = '标题修改'
    if (kind === 'columns') Object.assign(peer.blocks[511], {columns:'side',side:1})
    if (kind === 'locked') Object.assign(peer,{locked:true})
    const head = syncAck(doc, {delta:{pages:{page:peer}}, access:1}, 2)
    const revoked = kind === 'revoked'
    if (revoked) Object.assign(head,{full:true,roles:{page:1},access:2})
    const changes = mergeProjection(doc, base, head, {pages:{page:old}}, {
      dirty:true, reset:false, fullSync:revoked, revoked:new Set(revoked ? ['page'] : []), restricted:new Set(), textPage,
    })
    if (revoked) assert.equal(doc.pages.page.blocks[511].html,'段落511')
    return { changes, doc, base }
  }
  for (const kind of ['overlap','reorder','heading','columns','locked','revoked'])
    assert.deepEqual(run(kind,'page'), run(kind,undefined), kind)
})

test('a stale checkpoint replays disjoint peer and local text before saving again', async t => {
  const { team, doc, full } = twoPages()
  const prior = globalThis.fetch
  t.after(() => { team.ended = true; globalThis.fetch = prior })
  const origin = '首段文字和一个不会重复的长锚点'
  doc.pages.current.blocks[0].html = S.base.pages.current.blocks[0].html = origin
  const remote = structuredClone(doc)
  remote.pages.current.blocks[0].html = '甲' + origin
  const calls = []
  globalThis.fetch = async (_url, init) => {
    const payload = JSON.parse(String(init.body))
    calls.push(payload)
    if (calls.length === 1) return Response.json({error:'stale'}, {status:409})
    if (payload.action === 'sync') return Response.json(full(remote.pages, 33, 2))
    return Response.json(syncAck(doc, payload, 34))
  }
  typing(doc.pages.current, 'text', () => { doc.pages.current.blocks[0].html += '乙' })
  await team.flush()
  assert.deepEqual(calls.map(c => c.action),['commit','sync','commit'])
  assert.equal(calls[2].delta.pages.current.blocks[0].html,'甲'+origin+'乙')
  assert.equal(S.doc.pages.current.blocks[0].html,'甲'+origin+'乙')
  assert.equal(team.conflictQueue.length,0)
})

test('undoing a joined paragraph cannot reattach a peer suffix to the preceding block', t => {
  const {team,doc} = twoPages()
  t.after(() => { team.ended = true })
  const split = structuredClone(doc.pages.current)
  split.blocks.push({id:'tail',type:'text',html:'正文'})
  const joined = structuredClone(doc.pages.current)
  joined.blocks[0].html += '正文'
  const entry = {a:{pages:{current:split}},b:{pages:{current:joined}},ids:['current']}
  doc.pages.current.blocks[0].html = 'base正文·同行结论'
  assert.throws(() => replayEdit(doc,team,entry,false),/已保留共享内容/)
  assert.equal(doc.pages.current.blocks[0].html,'base正文·同行结论')
  assert.equal(doc.pages.current.blocks.length,1)
})

test('offline typing keeps the retry label throughout the debounce window', t => {
  const {team} = twoPages()
  t.after(() => { team.ended = true; S.disconnected = false; S.status = 'saved' })
  S.disconnected = true
  S.status = 'offline'
  const retry = statusText()
  S.status = 'saving'
  assert.equal(statusText(),retry)
  S.disconnected = false
  assert.notEqual(statusText(),retry)
})

for (const scenario of ['legacy', 'still-native', 'wrong-actor', 'other-rejection']) {
  test('protocol renegotiation after rejected Yjs write: ' + scenario, async t => {
    const {team,doc}=twoPages()
    const prior = globalThis.fetch, actor = runtime.actor, protocol = runtime.yProtocol
    const abort = new AbortController()
    t.after(() => {
      abort.abort(); team.ended = true; globalThis.fetch = prior
      runtime.actor = actor; runtime.yProtocol = protocol
    })
    runtime.actor = { id:'writer' }
    runtime.yProtocol = 1
    const body = {request:'same-id',since:1,access:1,label:'write',versions:{pages:{current:1},dbs:{}},
      delta:{pages:{current:{...doc.pages.current,title:'updated'}}}}
    const writes = []
    let probes = 0
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/mode.json')) {
        probes++
        return Response.json({app:'boundless-notes',team:true,public:false,authenticated:true,
          actor:{id:scenario==='wrong-actor'?'new-user':'writer'},yProtocol:scenario==='still-native'?1:undefined})
      }
      const data = JSON.parse(String(init.body))
      writes.push(data)
      if (writes.length===1) return Response.json({error:scenario==='other-rejection'?'无效字段':'ID 不匹配'}, {status:422})
      return Response.json(syncAck(doc,data,2))
    }
    const transport = new SyncTransport(abort.signal)
    const call = transport.exchange({since:1,access:1},{body},()=>true,{pages:doc.pages,versions:body.versions})
    if (scenario === 'legacy') {
      assert.equal((await call).commit,2)
      assert.equal(writes.length,2)
      assert.deepEqual(writes[1],{...body,action:'commit'})
      assert.equal(runtime.yProtocol,undefined)
    } else {
      await assert.rejects(call, { status:422 })
      assert.equal(writes.length,1)
      assert.equal(runtime.yProtocol,1)
    }
    assert.ok(writes[0].yjs.current)
    assert.equal(probes,scenario==='other-rejection'?0:1)
  })
}

test('retry budget spreads a twenty-tab restart and resets only on stable connections', () => {
  const sockets=[], pending=new Map()
  const globals={WebSocket:globalThis.WebSocket,setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout}
  let n=0
  globalThis.WebSocket=class {constructor(){sockets.push(this)}} as unknown as typeof WebSocket
  globalThis.setTimeout=((fn,ms)=>{pending.set(++n,{fn,ms});return n}) as unknown as typeof setTimeout
  globalThis.clearTimeout=((key)=>{pending.delete(key)}) as typeof clearTimeout
  try {
    assert.equal(retryDelay(0,1600,0),800)
    assert.equal(retryDelay(1,1600,1),3200)
    assert.equal(retryDelay(40,1600,1),60000)
    const buckets=new Map()
    for(let i=0;i<20;i++) {
      let now=0,attempt=0
      while(now<120000) {
        now+=retryDelay(attempt,1600,((i*7+attempt*11)%20)/20)
        const slot=Math.floor(now/1000)
        buckets.set(slot,(buckets.get(slot)||0)+1)
        attempt++
      }
      assert.ok(attempt<=10)
    }
    assert.ok(Math.max(...buckets.values())<20)
    const lifetime=new AbortController(),transport=new SyncTransport(lifetime.signal)
    let again=0,rejected=0
    const open=()=>transport.connectLive({isCurrent:()=>true,onOpen(){},onPacket(){},
      onClose(denied){if(denied)rejected++},onReconnect(){again++}})
    const close=(code=1006)=>sockets.at(-1).onclose({code})
    open();close()
    let [timer]=pending.values()
    assert.ok(timer.ms>=800 && timer.ms<=1600)
    timer.fn()
    assert.equal(again,1)
    open();close()
    ;[timer]=pending.values()
    assert.ok(timer.ms>=1600 && timer.ms<=3200)
    transport.online()
    timer.fn()
    assert.equal(again,2,'online and the old timer cannot both reconnect')
    open();close()
    ;[timer]=pending.values()
    timer.fn()
    const realNow=Date.now
    try {
      let now=realNow()
      Date.now=()=>now
      open();sockets.at(-1).onopen()
      now+=11000
      close()
      ;[timer]=pending.values()
      assert.ok(timer.ms>=800 && timer.ms<=1600)
    } finally {Date.now=realNow}
    open();close(4403)
    transport.online()
    assert.equal(rejected,1)
    assert.equal(pending.size,0)
    assert.equal(again,3)
    open();close()
    ;[timer]=pending.values()
    lifetime.abort()
    timer.fn();transport.online()
    assert.equal(pending.size,0)
    assert.equal(again,3)
  } finally {Object.assign(globalThis,globals)}
})

test('continuous block typing updates one detached undo record and respects new caret positions', t => {
  const {team,doc}=twoPages()
  t.after(()=>{team.ended=true})
  const p=doc.pages.current, b=p.blocks[0]
  const at=n=>({page:p.id,bid:b.id,anchor:n,focus:n})
  typing(p,b.id,{block:b,html:'base甲'},'page',{before:at(4),after:at(5)})
  const after=team.undoStack[0].b.pages.current
  for (const [i,ch] of [...'乙丙丁'].entries())
    typing(p,b.id,{block:b,html:b.html+ch},'page',{before:at(i+5),after:at(i+6)})
  assert.equal(team.undoStack.length,1)
  assert.equal(team.undoStack[0].b.pages.current,after)
  assert.notEqual(after,p)
  assert.equal(after.blocks[0].html,'base甲乙丙丁')
  assert.equal(team.undoStack[0].a.pages.current.blocks[0].html,'base')
  assert.equal(S.base.pages.current.blocks[0].html,'base')
  typing(p,b.id,{block:b,html:'头base甲乙丙丁'},'page',{before:at(0),after:at(1)})
  assert.equal(team.undoStack.length,2)
  team.undo()
  assert.equal(S.doc.pages.current.blocks[0].html,'base甲乙丙丁')
  team.undo()
  assert.equal(S.doc.pages.current.blocks[0].html,'base')
  team.undo(true)
  assert.equal(S.doc.pages.current.blocks[0].html,'base甲乙丙丁')
})

test('a changed block slot or page title cannot corrupt the previous typing checkpoint',t=>{
  const {team,doc}=twoPages()
  t.after(()=>{team.ended=true})
  const p=doc.pages.current, b=p.blocks[0]
  typing(p,'text',{block:b,html:'修改一'})
  const first=team.undoStack[0].b.pages.current
  p.blocks.unshift({id:'peer',type:'text',html:'同行增加'})
  typing(p,'text',{block:b,html:'修改二'})
  assert.equal(first.blocks[0].html,'修改一')
  assert.equal(p.blocks[0].html,'同行增加')
  assert.equal(p.blocks[1].html,'修改二')
  typing(p,'title',{title:'标题'})
  typing(p,'title',{title:'标题二'})
  assert.equal(team.undoStack.at(-1).b.pages.current.title,'标题二')
  assert.equal(team.undoStack.at(-1).a.pages.current.title,'current')
})

test('table conflicts retain independent cells in either choice and identify the exact position', () => {
  const table = (cells, extra = {}) => ({
    id: 'page', title: 'Records', props: {}, blocks: [{ id: 'sheet', type: 'table', cells, ...extra }],
  })
  const base = table([['a', 'b'], ['c', 'd']])
  const local = table([['one', 'b'], ['c', 'last']])
  const peer = table([['a', 'two'], ['c', 'd']])
  assert.deepEqual(reconcile({ item: base }, { item: local }, { item: peer }).item.blocks[0].cells,
    [['one', 'two'], ['c', 'last']])
  const conflict = table([['a', 'two'], ['c', 'other']])
  const result = conflictChoices('pages', base, local, conflict)
  assert.deepEqual(result.cells, [{ block: 0, row: 1, column: 1 }])
  assert.deepEqual(result.local.blocks[0].cells, [['one', 'two'], ['c', 'last']])
  assert.deepEqual(result.remote.blocks[0].cells, [['one', 'two'], ['c', 'other']])
  assert.equal(result.both, undefined)
  assert.equal(base.blocks[0].cells[0][0], 'a')
  assert.throws(() => reconcile({ item: base }, { item: local }, { item: table([['a', 'b']]) }))
  assert.throws(() => reconcile({ item: base }, { item: local }, {
    item: table([['a', 'two'], ['c', 'd']], { merges: [{ top: 0, bottom: 0, left: 0, right: 1 }] }),
  }))
})

test('a concurrent insert loses its obsolete column level while nested widths survive', () => {
  const left = { id: 'left', columns: 'outer', side: 0 }
  const right = { id: 'right', columns: 'outer', side: 1 }
  const base = { item: { blocks: [left, right] } }
  const single = { item: { blocks: [{ id: 'left' }] } }
  const sub = ['d','e'].map((id, side) => ({ id, columns: 'outer', side: 0, columnPath: [{ id: 'nested', side, widths: [2, 1] }] }))
  const more = { item: { blocks: [left, { id: 'next', html: 'keep', columns: 'outer', side: 0, columnRatio: 33 }, ...sub, right] } }
  const merged = reconcile(base, single, more).item.blocks
  assert.deepEqual(merged.map(b => ({ ...b })), [{ id: 'left' }, { id: 'next', html: 'keep' },
    { id: 'd', columns: 'nested', side: 0, columnWidths: [2, 1] }, { id: 'e', columns: 'nested', side: 1, columnWidths: [2, 1] }])
  assert.equal(sub[0].columns, 'outer')
})

test('cross-page undo and redo are atomic when one target has been locked or downgraded', t => {
  const { doc, team } = twoPages()
  t.after(() => { team.ended = true; clearTimeout(team.timer) })
  const { current, secondary } = doc.pages
  change('move', () => {
    current.title = 'Source'
    secondary.title = 'Destination'
  }, true, secondary)
  const entry = team.undoStack.at(-1)
  assert.equal(entry.ids, undefined)
  const original = structuredClone(entry)
  for (const role of [1, 3, 4]) {
    team.info.roles.secondary = role
    Object.assign(secondary, { locked: role === 4 })
    const before = structuredClone(doc)
    assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
    assert.deepEqual(entry, original)
    assert.deepEqual(doc, before)
  }
  Object.assign(secondary, { locked: false })
  const undone = replayEdit(doc, team, entry, false).doc
  assert.equal(undone.pages.current.title, 'current')
  assert.equal(undone.pages.secondary.title, 'secondary')
  S.doc = undone
  undone.pages.current.locked = true
  const before = structuredClone(undone)
  assert.throws(() => replayEdit(undone, team, entry, true), /访问权限/)
  assert.deepEqual(structuredClone(undone), before)
})

test('workspace history verifies changed fields and physical source locks without blocking unrelated rows', t => {
  const { doc, team, db, record } = sample()
  t.after(() => { team.ended = true; clearTimeout(team.timer) })
  const source = doc.pages[db.page], other = doc.pages.r_2
  team.info.dbRoles[db.id] = 3
  team.info.roles[source.id] = 3
  source.locked = true
  other.locked = true
  const old = record.props.c_qty
  change('batch', () => { record.props.c_qty = 721 }, 'db:' + db.id, null)
  const entry = team.undoStack.at(-1)
  assert.equal(entry.ids, undefined)
  team.info.readOnly[db.id] = ['c_qty']
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  team.info.readOnly[db.id] = ['unrelated']
  team.info.pageLocks = { [source.id]: true }
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  team.info.pageLocks = {}
  team.info.dbRoles[db.id] = 0
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  team.info.roles[record.id] = 3
  for (const role of [3, 2]) {
    team.info.dbRoles[db.id] = team.info.roles[source.id] = role
    assert.equal(replayEdit(doc, team, entry, false).doc.pages[record.id].props.c_qty, old)
  }
})

test('database schema replay respects a new database lock and reduced schema rights', t => {
  const { team, doc, db } = sample()
  t.after(() => { team.ended = true; clearTimeout(team.timer) })
  const old = db.title
  change('rename', () => { db.title = 'After' }, 'db:' + db.id, null)
  const entry = team.undoStack.at(-1)
  team.info.dbRoles[db.id] = 4
  db.locked = true
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  db.locked = false
  team.info.schemaLocked[db.id] = true
  assert.throws(() => replayEdit(doc, team, entry, false), /访问权限/)
  team.info.schemaLocked[db.id] = false
  assert.equal(replayEdit(doc, team, entry, false).doc.dbs[db.id].title, old)
})

test('undo and redo at repeated edges preserve a unique full paragraph and a peer edit at the other end', () => {
  const replay = (from, to, current) => reconcile({ html: from }, { html: to }, { html: current }).html
  const blank = '＿'.repeat(16)
  for (const text of ['试写🌿' + blank, '<b>试写</b>' + blank, 'x' + 'a'.repeat(4000)]) {
    const peer = '甲在开头写字　', word = '乙在结尾写字🛶'
    const undone = replay(text + word, text, peer + text + word)
    assert.equal(undone, peer + text)
    assert.equal(replay(text, text + word, undone), peer + text + word)
    assert.equal(replay(text, text.slice(0, -2), peer + text), peer + text.slice(0, -2))
  }
  const head = blank + '行尾🛶'
  assert.equal(replay(head, '🌿' + head, head + '同事补充'), '🌿' + head + '同事补充')
})

test('repeated fragments cannot choose between duplicate paragraphs or replay over the same edge', () => {
  const base = '终点 ' + '＿'.repeat(15)
  const replay = current => reconcile({ html: base }, { html: base + '乙' }, { html: current })
  for (const other of [base + base, base + '，' + base, base + '甲', base.slice(0,-2) + '甲', '甲' + base + '丙']) {
    assert.throws(() => replay(other), /已保留共享内容/)
  }
  const run = '＿'.repeat(18)
  assert.throws(() => reconcile({ title: run }, { title: run + '乙' }, { title: '＿' + run }), /已保留共享内容/)
})

test('a peer replacing one copy of a repeated anchor cannot redirect an edit to the survivor', () => {
  for (const repeated of ['＿', 'a', '🌊', 'e\u0301', '👩🏽‍💻']) {
    const many = repeated.repeat(16), one = repeated.repeat(Math.ceil(10 / repeated.length))
    for (const [base, local, peer] of [
      ['行尾' + many, '行尾' + many + '本地', '行尾' + one + '他人'],
      [many + '行首', '本地' + many + '行首', '他人' + one + '行首'],
    ]) {
      assert.throws(() => reconcile({ html: base }, { html: local }, { html: peer }), /已保留共享内容/)
      assert.throws(() => reconcile({ title: base }, { title: local }, { title: peer }), /已保留共享内容/)
    }
  }
})

test('a long-page receipt preserves a typing run without mutating its submitted snapshot', async t => {
  const { team, doc } = twoPages()
  t.after(() => { team.ended = true })
  const p = doc.pages.current
  p.blocks = Array.from({ length: 200 }, (_, i) => ({ id: 'b' + i, type: 'text', html: 'base' }))
  S.base = structuredClone(doc)
  const block = p.blocks.at(-1)
  const type = html => typing(p, block.id, {block, html})
  const calls = []
  const receipt = pendingResponse()
  team.transport.exchange = async (_cursor, request) => {
    const body = request.body
    calls.push(body)
    if (calls.length === 1) await receipt.promise
    return syncAck(doc, body, 1 + calls.length)
  }
  type('first')
  const run = team.typingRun
  assert.ok(run)
  team.syncHint()
  assert.equal(calls.length, 0)
  const scheduled = team.run(false)
  assert.equal(calls.length, 1)
  type('second')
  team.syncHint()
  assert.equal(calls[0].delta.pages.current.blocks.at(-1).html, 'first')
  receipt.resolve(new Response())
  await scheduled
  await Promise.resolve()
  assert.equal(calls.length, 1, 'an echo waits for the scheduled write')
  assert.equal(S.base.pages.current.blocks.at(-1).html, 'first')
  assert.equal(team.typingRun, run)
  type('third')
  await team.flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].delta.pages.current.blocks.at(-1).html, 'third')
  assert.equal(S.base.pages.current.blocks.at(-1).html, 'third')
  assert.equal(run.entry.a.pages.current.blocks.at(-1).html, 'base')
  assert.equal(run.entry.b.pages.current.blocks.at(-1).html, 'third')
  assert.equal(team.undoStack.length, 1)
  const remote = structuredClone(p)
  remote.blocks[0].html = 'peer'
  team.apply(syncAck(doc, {delta:{pages:{current:remote}},access:team.access}, 4))
  assert.equal(team.typingRun, undefined)
  assert.equal(doc.pages.current.blocks[0].html, 'peer')
  type('fourth')
  assert.notEqual(team.typingRun, run)
  await team.flush()
  assert.equal(calls[2].delta.pages.current.blocks[0].html, 'peer')
})

function stagedQueue(t, fetch, overrides = {}) {
  const ids = ['a', 'b', 'c', 'other']
  const owner = {user:'me', workspace:'here', access:7}
  const versions = {pages:Object.fromEntries(ids.map(id => [id, 13])), dbs:{}}
  const seen = [], applied = [], progress = []
  let fallback = 0
  const queue = new PageQueue({...owner, versions}, ids, {
    live: () => true, done() {}, retrying() {}, async refresh() {},
    apply: (id, blocks) => { applied.push([id,blocks[0].html]) },
    async fallback() { fallback++ },
    progress: loaded => progress.push(loaded),
    ...overrides,
  }, true)
  const reply = pages => Response.json({...owner,blocks: Object.fromEntries(
    Object.keys(pages).map(id=>[id, [{id:id+'_line', type:'text', html:'saved '+id}]])
  )})
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const data = JSON.parse(init.body)
    seen.push(data)
    return fetch(data, init.signal, reply)
  })
  t.after(() => queue.close())
  return {queue, seen, applied, progress, fallback:()=>fallback, owner}
}

test('overlapping page sets share only pending IDs and still collect a truncated reply', async t => {
  const gates = [pendingResponse(),pendingResponse()]
  const {queue, seen, applied} = stagedQueue(t, (req, _, reply) => {
    const index = seen.length - 1
    return gates[index]?.promise ?? reply(req.pages)
  })
  const one = queue.ensure(['a','a','b'])
  const two = queue.ensure(['b','c'])
  const three = queue.ensure(['b'])
  const requested = seen.map(row=>row.pages)
  // The server may cap a reply before the last requested ID.
  const blocks = id => [{id:id+'_line',type:'text',html:'saved '+id}]
  const respond = (i,id)=>gates[i].resolve(Response.json({
    user:'me', workspace:'here', access:7, blocks:{[id]:blocks(id)},
  }))
  respond(1,'c')
  respond(0,'a')
  assert.deepEqual(await Promise.all([one,two,three]), [true,true,true])
  assert.deepEqual(requested,[{a:13,b:13},{c:13}])
  assert.deepEqual(seen.map(row=>row.pages),[{a:13,b:13},{c:13},{b:13}])
  assert.deepEqual(applied.sort(),[['a','saved a'],['b','saved b'],['c','saved c']])
  assert.deepEqual([...queue.missing()],['other'])
})

test('shared selected reads cannot survive an access change or replace a fresher body', async t => {
  const gate = pendingResponse()
  const {queue, seen, applied, owner} = stagedQueue(t, () => gate.promise)
  const one = queue.ensure(['a','b'])
  const two = queue.ensure(['b'])
  queue.replace(['a'])
  queue.close()
  gate.resolve(Response.json({...owner,blocks:{b:[{id:'old',type:'text',html:'old'}]}}))
  assert.deepEqual(await Promise.all([one,two]),[false,false])
  assert.equal(seen.length,1)
  assert.deepEqual(applied,[])
})

test('a failed selected read can be retried and an obsolete page cannot publish its reply', async t => {
  const stale = pendingResponse()
  const {queue, seen, applied} = stagedQueue(t, (req, signal, reply) => {
    if (seen.length === 1) return Response.json({error:'permission changed'}, {status:403})
    if (req.pages.a) return stale.promise
    return reply(req.pages)
  })
  assert.equal(await queue.ensure(['b']),false)
  assert.equal(await queue.ensure(['b']),true)
  queue.prioritize('a')
  queue.prioritize('c')
  stale.resolve(Response.json({user:'me',workspace:'here',access:7,blocks:{a:[{id:'old',type:'text',html:'old'}]}}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(applied,[['b','saved b'],['c','saved c']])
  assert.deepEqual([...queue.missing()],['a','other'])
})

test('switching pages cancels a pending transient retry and never starts a workspace drain', async t => {
  const {queue, seen, applied, fallback} = stagedQueue(t, (req, signal, reply) =>
    req.pages.a?Response.json({error:'temporarily busy'},{status:503}):reply(req.pages))
  queue.prioritize('a')
  await new Promise(resolve=>setImmediate(resolve))
  queue.prioritize('b')
  await new Promise(resolve=>setTimeout(resolve,400))
  assert.deepEqual(seen.map(row=>row.pages),[{a:13},{b:13}])
  assert.deepEqual(applied,[['b','saved b']])
  assert.equal(fallback(),0)
})

test('one interrupted search reports partial coverage, can retry, and never hydrates other pages', async t => {
  let online = false
  const {queue, seen, owner, applied, fallback} = stagedQueue(t, (req, signal, reply) => {
    if(req.action==='page-bodies')return reply(req.pages)
    if(!online)throw new TypeError('Failed to fetch')
    return Response.json({...owner,through:'a',matches:{a:{block:'a_line',at:1,count:1,length:8,detail:'a渡口'}}})
  })
  const eligible = new Set(['a'])
  assert.equal(await queue.search('渡口',eligible),'unavailable')
  assert.equal(seen.length,3)
  online = true
  const result = await queue.search('渡口',eligible)
  assert.equal(result.get('a').block,'a_line')
  assert.deepEqual(seen.map(row=>row.pages),Array.from({length:4},()=>({a:13})))
  assert.deepEqual(applied,[])
  assert.equal(fallback(),0)
})

test('cancelling a failed search interrupts its backoff without replaying it', async t => {
  const {queue, seen} = stagedQueue(t, (req, signal, reply) =>
    req.action==='page-bodies'?reply(req.pages):Response.json({}, {status:429}))
  const search = queue.search('first',new Set(['a']))
  await new Promise(resolve=>setTimeout(resolve,80))
  queue.cancelSearch()
  assert.equal(await search,null)
  await new Promise(resolve=>setTimeout(resolve,350))
  assert.equal(seen.length,1)
  assert.equal(seen[0].action,'page-matches')
})

test('a server without matching support still completes an explicit local fallback', async t => {
  const {queue, seen, applied} = stagedQueue(t,(req, signal, reply)=>
    req.action==='page-matches'?Response.json({}, {status:422}):reply(req.pages))
  assert.equal(await queue.search('渡口',new Set(['a'])),null)
  assert.deepEqual(seen.map(row=>row.action),['page-matches','page-bodies'])
  assert.equal(applied.length,4)
  assert.equal(await queue.ready,true)
})

test('conflictChoices aligns data-bl-private placeholders across keep-both, peer removal, peer addition and table cells', () => {
  const priv = '<span data-bl-private="0" contenteditable="false">无权限的页面</span>'
  const page = html => ({
    id: 'page', title: 'Shared', props: {}, blocks: [{ id: 'b1', type: 'text', html }],
  })
  // 1) Both sides keep the same protected ref -> keep-both flattens only the newly duplicated copy.
  const sameRef = conflictChoices('pages', page('Old ' + priv + ' end'), page('Mine ' + priv + ' end'), page('Theirs ' + priv + ' end'))
  assert.equal(sameRef.localProtected, undefined)
  assert.equal(sameRef.local.blocks[0].html, 'Mine ' + priv + ' end')
  assert.equal(sameRef.both.blocks.length, 2)
  assert.equal(sameRef.both.blocks[0].id, 'b1')
  assert.equal(sameRef.both.blocks[0].html, 'Theirs ' + priv + ' end')
  assert.notEqual(sameRef.both.blocks[1].id, 'b1')
  assert.equal(sameRef.both.blocks[1].html, 'Mine 无权限的页面 end')
  assert.equal(/data-bl-private/i.test(sameRef.both.blocks[1].html), false)

  // 2) Peer removed the protected ref -> local flattens stale placeholder so adopting local can save cleanly.
  const removedRef = conflictChoices('pages', page('Old ' + priv + ' end'), page('Mine ' + priv + ' end'), page('Theirs plain end'))
  assert.equal(removedRef.localProtected, undefined)
  assert.equal(removedRef.local.blocks[0].html, 'Mine 无权限的页面 end')
  assert.equal(removedRef.both.blocks[0].html, 'Theirs plain end')
  assert.equal(removedRef.both.blocks[1].html, 'Mine 无权限的页面 end')

  // 3) Peer added a protected ref -> local cannot overwrite original block; keep-both stays valid.
  const addedRef = conflictChoices('pages', page('Old end'), page('Mine end'), page('Theirs ' + priv + ' end'))
  assert.equal(addedRef.localProtected, true)
  assert.equal(addedRef.both.blocks[0].id, 'b1')
  assert.equal(addedRef.both.blocks[0].html, 'Theirs ' + priv + ' end')
  assert.equal(addedRef.both.blocks[1].html, 'Mine end')

  // 4) Table cells: peer removed ref -> local cell flattened; peer added ref -> localProtected flagged.
  const tbl = cell => ({ id: 'page', title: 'Table', props: {}, blocks: [{ id: 't1', type: 'table', cells: [[cell, 'ok']] }] })
  const tblRemoved = conflictChoices('pages', tbl('Old ' + priv), tbl('Mine ' + priv), tbl('Theirs plain'))
  assert.equal(tblRemoved.localProtected, undefined)
  assert.equal(tblRemoved.local.blocks[0].cells[0][0], 'Mine 无权限的页面')
  const tblAdded = conflictChoices('pages', tbl('Old'), tbl('Mine'), tbl('Theirs ' + priv))
  assert.equal(tblAdded.localProtected, true)
  assert.deepEqual(tblAdded.both.blocks[0].cells[0], ['Theirs ' + priv + '<br>Mine', 'ok'])
  assert.deepEqual(tblAdded.remote.blocks[0].cells[0], ['Theirs ' + priv, 'ok'])
  const literal = 'Tutorial data-bl-private="3" and <b>markup</b>'
  const mixed = conflictChoices('pages', page('Before ' + priv), page(literal + ' ' + priv), page('Other'))
  assert.equal(mixed.local.blocks[0].html, literal + ' 无权限的页面')
  assert.equal(mixed.both.blocks[1].html, literal + ' 无权限的页面')
  const addedRow = tbl('Theirs')
  addedRow.blocks[0].cells.push(['new', priv])
  const differentShape = conflictChoices('pages', tbl('Old'), tbl('Mine'), addedRow)
  assert.equal(differentShape.localProtected, true)
  assert.deepEqual(differentShape.remote, addedRow)
})

test('new table drafts check revoked page references in each cell', () => {
  const page = { id:'p', blocks:[{id:'t',type:'table',cells:[['plain','<a href="#/gone?block=c">link</a>']]}] }
  const policy = { revoked:new Set(['other']), restricted:new Set() }
  assert.equal(touchesRestrictedContent('p', page, policy), false)
  policy.revoked.add('gone')
  assert.equal(touchesRestrictedContent('p', page, policy), true)
})

test('planPageRebase preserves uncommitted private and child pages alongside a 409-conflicting edited page and fences permissions', () => {
  const makePage = (id: string, html: string, parent: string | null = null): Record<string, any> => ({
    id, title: id, parent, props: {}, blocks: [{ id: id + '_b', type: 'text', html }],
  })
  const baseDoc: { schema: number; name: string; home: string; favorites: string[]; pages: Record<string, any>; dbs: Record<string, any> } = {
    schema: 1, name: 'W', home: 'sh', favorites: [], pages: { sh: makePage('sh', 'Origin tail') }, dbs: {},
  }
  const wasDoc = structuredClone(baseDoc)
  wasDoc.pages.sh.blocks[0].html = 'Mine tail'
  wasDoc.pages.priv = makePage('priv', 'Offline private note')
  wasDoc.pages.child = makePage('child', 'Offline child note', 'sh')
  const headDoc = structuredClone(baseDoc)
  headDoc.pages.sh.blocks[0].html = 'Theirs tail'
  const makeHead = (overrides = {}) => ({
    rev: 2, access: 1, full: true, public: false, canCreate: true,
    user: { id: 'u1', name: 'U', kind: 'member' }, people: [], spaces: [],
    doc: headDoc, versions: { pages: { sh: 2 }, dbs: {} },
    roles: { sh: 4 }, areas: { sh: 'shared' }, owners: { sh: false },
    dbRoles: {}, readOnly: {}, rules: {}, schemaLocked: {}, aiBlocked: {}, records: {},
    ...overrides,
  })
  const versions = { pages: { sh: 1 }, dbs: {} }
  const changes = workspaceDelta(baseDoc, wasDoc)
  assert.ok(changes.page_order, 'adding new pages introduces page_order in workspaceDelta')

  const ok = planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead(), versions, changes, pending: new Map() })
  assert.ok(ok, 'should rebase conflicting sh while preserving uncommitted priv and child')
  assert.deepEqual(ok.ids, ['sh'])
  assert.equal(ok.plans[0].review, true)
  assert.deepEqual([...ok.local.pages].sort(), ['child', 'priv'])

  // Refuse when top-level creation is disallowed, parent is locked/downgraded, or existing order changed.
  assert.equal(planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead({ canCreate: false }), versions, changes, pending: new Map() }), undefined)
  assert.equal(planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead({ roles: { sh: 3 } }), versions, changes, pending: new Map() }), undefined)
  const lockedHead = structuredClone(headDoc)
  lockedHead.pages.sh.locked = true
  assert.equal(planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead({ doc: lockedHead }), versions, changes, pending: new Map() }), undefined)
  // Refuse when no existing page advanced on the server (avoids retry loop on non-version 409).
  assert.equal(planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead({ versions: { pages: { sh: 1 }, dbs: {} } }), versions, changes, pending: new Map() }), undefined)

  const attempt = (overrides = {}, edits = changes) =>
    planPageRebase({ was: wasDoc, base: baseDoc, head: makeHead(overrides), versions, changes: edits, pending: new Map() })
  const moved = structuredClone(headDoc)
  moved.pages.sh.parent = 'other_workspace_root'
  assert.equal(attempt({ doc: moved }), undefined)
  assert.equal(attempt({ public: true }), undefined)
  assert.equal(attempt({ versions: { pages: { sh:2, priv:1 }, dbs:{} } }), undefined)
  assert.equal(attempt({}, { ...changes, page_order:['priv','sh','sh','child'] }), undefined)
  assert.equal(attempt({}, { ...changes, name:'different' }), undefined)
  const nested = structuredClone(wasDoc)
  nested.pages.grand = makePage('grand','Three levels','child')
  const branch = planPageRebase({was:nested,base:baseDoc,head:makeHead(),versions,
    changes:workspaceDelta(baseDoc,nested),pending:new Map()})
  assert.deepEqual([...branch.local.pages].sort(), ['child','grand','priv'])
})

test('BUG-009: linked content editors replay reciprocal rows atomically, including both column locks', t => {
  const { team, doc, db, record } = sample()
  t.after(() => { team.ended = true; clearTimeout(team.timer) })
  const host = doc.pages['view-host'] = { id:'view-host', title:'Linked', props:{}, locked:true,
    blocks:[{id:'view',type:'database',linked:true,db:db.id,views:[{id:'table',layout:'table',filters:[],hidden:[],sorts:[]}]}] }
  const source = doc.pages[db.page]
  const other = doc.pages.other = {...source, id:'other', blocks:[], locked:true}
  const target = doc.pages.project = {id:'project', title:'Project', parent:other.id, db:'projects', props:{}, blocks:[]}
  doc.dbs.projects = {id:'projects',page:other.id,templates:[],columns:[
    {id:'title',name:'Title',type:'title',options:[]},
    {id:'tasks',name:'Tasks',type:'relation',options:[],target:db.id,mirror:'project'}],order:[target.id]}
  const relation = {id:'project',name:'Project',options:[],type:'relation',target:'projects',mirror:'tasks'}
  db.columns.push(relation)
  source.locked = true
  Object.assign(team.info.roles, {[host.id]:1,[source.id]:3,[record.id]:3,other:3,project:3})
  Object.assign(team.info.dbRoles,{[db.id]:3,projects:3})
  Object.assign(S, {pageId:host.id,peekId:null,base:structuredClone(doc)})
  change('Link rows', () => setCell(doc, record, relation, [target.id]), 'db:'+db.id, null)
  assert.deepEqual(doc.pages[target.id].props.tasks,[record.id])
  assert.ok(team.canReplayRecords(host,false))
  team.info.readOnly.projects=['tasks']
  assert.equal(team.canReplayRecords(host,false),false)
  team.info.readOnly.projects=[]
  team.undo(false,true)
  assert.equal(S.doc.pages.project.props.tasks,undefined)
  assert.equal(S.doc.pages[record.id].props.project,undefined)
  team.undo(true)
  assert.deepEqual(S.doc.pages.project.props.tasks,[record.id])
})

test('BUG-017: either choice keeps independent properties and text when titles and fields conflict',()=>{
  const base={id:'p',title:'Base',props:{cost:1},blocks:[{id:'b',type:'text',html:'text'}]}
  const mine={...base,title:'Me',props:{cost:2,amount:3}}
  const peer={...base,title:'Peer',props:{cost:3,size:4},blocks:[{...base.blocks[0],html:'new'}]}
  const {local,remote}=conflictChoices('pages',base,mine,peer)
  for (const [p,title,cost] of [[local,'Me',2],[remote,'Peer',3]]){
    assert.equal(p.title,title)
    assert.deepEqual({...p.props},{cost,amount:3,size:4})
    assert.equal(p.blocks[0].html,'new')
  }
})

test('BUG-019/020: favorite changes do not block conflict resolution and an owner retains trashed drafts',()=>{
  const p={id:'p',title:'Base',props:{},blocks:[]}
  const base={pages:{p},favorites:[]}, was={pages:{p:{...p,title:'Offline'}},favorites:['p']}
  const head={user:{id:'owner'},doc:structuredClone(base),roles:{p:5},records:{}}
  assert.deepEqual(rebasableConflictPageIds(409,was,was,base,head),['p'])
  Object.assign(head.doc.pages.p,{trash:123})
  const {rejected}=planTextRecovery(was,base,head,{},1,head,was,false)
  assert.equal(rejected.get('p'),'Offline')
  head.roles.p=0
  assert.equal(planTextRecovery(was,base,head,{},1,head,was,false).rejected.size,0)
})

test('BUG-090: icon and callout conflicts preserve the independent paragraphs from both writers',()=>{
  const page=(glyph,a,b)=>({id:'p',title:'Shared',icon:glyph,props:{},blocks:[
    {id:'call',type:'callout',html:'Note',emoji:glyph},
    {id:'a',type:'text',html:a}, {id:'b',type:'text',html:b}]})
  const {local,remote}=conflictChoices('pages',page('💡','A','B'),page('🔥','A','Bob'),page('⭐','Alice','B'))
  for(const [choice,glyph] of [[local,'🔥'],[remote,'⭐']]){
    assert.equal(choice.icon,glyph)
    assert.equal(choice.blocks[0].emoji,glyph)
    assert.deepEqual(choice.blocks.map(b=>b.html),['Note','Alice','Bob'])
  }
})
