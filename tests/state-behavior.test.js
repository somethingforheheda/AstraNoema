import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const uiStub = `export const pref={lang:'en'},L=(z,e)=>e??z,preferences=()=>{},download=()=>{},prettyTime=()=>'', $=()=>null,isModal=()=>globalThis.__u.modalOpen,hasPop=()=>globalThis.__u.popOpen
export const toast=(...a)=>globalThis.__u.toasts.push(a),fail=e=>globalThis.__u.fails.push(e),dismiss=()=>{globalThis.__u.dismissed++},closeModal=()=>{globalThis.__u.modalOpen=false},modal=(...a)=>{globalThis.__u.modals.push(a);globalThis.__u.modalOpen=true}
export const h=(t,p,...k)=>({t,p,k}),div=(...k)=>({k}),span=div,label=div,modalHead=div,btn=(_,t,fn)=>({t,fn}),item=(_,t,fn)=>{globalThis.__u.items.set(t,fn);return{t,fn}}`

const {
  outputFiles: [{ text: code }],
} = await build({
  stdin: {
    contents: `export * from './web/state.ts'\nexport { NotebookStore } from './web/storage.ts'\nexport { newPage, block, createDB, col, row, query } from './web/model.ts'`,
    resolveDir: root,
  },
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [
    {
      name: 'stub',
      setup(b) {
        b.onResolve({ filter: /^\.\/ui\.js$/ }, () => ({ path: 'ui', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: uiStub }))
        b.onResolve({ filter: /^\.\/db-(query|formula|interact|virtual)\.js$/ }, (a) => ({
          path: path.join(root, 'public', a.path.slice(2)),
        }))
      },
    },
  ],
})
const drain = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
let seq = 0

async function setup(t, opts = {}) {
  const saved = Object.fromEntries(
    ['__u', 'document', 'window', 'location', 'history', 'BroadcastChannel'].map((k) => [k, globalThis[k]]),
  )
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 })
  const ui = {
    toasts: [],
    modals: [],
    fails: [],
    items: new Map(),
    modalOpen: false,
    popOpen: false,
    dismissed: 0,
  }
  const nav = { replaced: [], reloads: 0, opened: [], history: [] },
    statuses = [],
    reconnected = [],
    channels = new Map()
  class FakeBC {
    constructor(n) {
      this.n = n
      ;(channels.get(n) || channels.set(n, new Set()).get(n)).add(this)
    }
    postMessage(data) {
      for (const c of channels.get(this.n) || []) if (c !== this) c.onmessage?.({ data })
    }
  }
  const docTarget = Object.assign(new EventTarget(), {
    hidden: false,
    activeElement: null,
    querySelectorAll: () => [],
  })
  docTarget.addEventListener('ink:status', () => statuses.push(m.S.status))
  docTarget.addEventListener('ink:reconnected', () => reconnected.push(true))
  Object.assign(globalThis, {
    __u: ui,
    document: docTarget,
    BroadcastChannel: FakeBC,
    window: Object.assign(new EventTarget(), {
      BroadcastChannel: FakeBC,
      open: (...a) => nav.opened.push(a),
    }),
    location: {
      protocol: 'http:',
      origin: 'http://test',
      pathname: '/',
      replace: (u) => nav.replaced.push(u),
      reload: () => nav.reloads++,
    },
    history: { replaceState: (...a) => nav.history.push(a) },
  })
  t.after(() => {
    t.mock.timers.reset()
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete globalThis[k] : (globalThis[k] = v)
  })
  const m = await import(
    'data:text/javascript;base64,' + Buffer.from(`${code}\n//${++seq}`).toString('base64')
  )
  const a = m.newPage('Alpha', null, { id: 'a' }),
    b = m.newPage('Beta', null, { id: 'b' })
  a.blocks = [m.block('text', 'v0', { id: 'b1' })]
  b.blocks = [m.block('text', 'keep', { id: 'b2' })]
  const doc = { schema: 1, name: 'TestWS', home: 'a', favorites: [], pages: { a, b }, dbs: {} }
  const log = { commits: [], drafts: [], revCalls: 0 },
    renders = []
  const store = {
    private: !!opts.private,
    config: { authenticated: !!opts.auth },
    drafts: async () => [],
    commit: async (base, snap, label, _p, hint) => {
      log.commits.push({ base, snap: structuredClone(snap), label, hint })
      return { rev: base + 1 }
    },
    draft: async (v) => {
      log.drafts.push(v ? structuredClone(v) : null)
    },
    load: async () => ({ rev: 1, doc: structuredClone(doc) }),
    revision: async () => {
      log.revCalls++
      return m.S.rev
    },
  }
  Object.assign(m.S, {
    doc,
    base: structuredClone(doc),
    rev: 1,
    pageId: 'a',
    peekId: null,
    store,
    render: (...r) => renders.push(r),
  })
  return { m, ui, nav, statuses, reconnected, store, log, renders, doc, a, b, FakeBC }
}

test('1. manual editing: typing coalescing, db invalidation, debounced flush, mid-flight edit & rollback', async (t) => {
  const { m, ui, statuses, store, log, renders, a } = await setup(t)
  const pt = (pos) => ({ page: 'a', bid: 'b1', peek: false, anchor: pos, focus: pos })
  m.typing(
    a,
    'b1',
    () => {
      a.blocks[0].html = 'v1'
    },
    'page',
    { before: pt(0), after: pt(2) },
  )
  assert.deepEqual([m.S.editSerial, m.S.status, renders.length, a.updated], [1, 'saving', 0, Date.now()])
  t.mock.timers.tick(50)
  m.typing(
    a,
    'b1',
    () => {
      a.blocks[0].html = 'v12'
    },
    'page',
    { before: pt(2), after: pt(3) },
  ) // coalesces
  t.mock.timers.tick(50)
  m.typing(
    a,
    'b1',
    () => {
      a.blocks[0].html = 'Xv12'
    },
    'page',
    { before: pt(0), after: pt(1) },
  ) // caret jump splits
  assert.deepEqual([log.drafts.length, log.commits.length], [0, 0]) // debounced
  t.mock.timers.tick(100)
  await drain()
  assert.deepEqual([log.drafts.length, log.commits.length], [1, 0]) // 100ms draft only
  t.mock.timers.tick(340)
  await drain() // 440ms commit fires
  assert.deepEqual([log.commits.length, m.S.rev, m.S.status, log.drafts.at(-1)], [1, 2, 'saved', null])
  m.undo(false)
  assert.equal(m.S.doc.pages.a.blocks[0].html, 'v12')
  m.undo(false)
  assert.deepEqual(
    [m.S.doc.pages.a.blocks[0].html, renders.at(-1)],
    ['v0', ['history', { from: pt(3), to: pt(0) }]],
  )
  m.undo(true)
  m.undo(true)
  assert.equal(m.S.doc.pages.a.blocks[0].html, 'Xv12')
  await m.flush()
  const dbBlock = m.createDB(m.S.doc, m.S.doc.pages.a, 'Tasks', [
    m.col('title', 'Name'),
    m.col('text', 'Note'),
  ])
  m.S.doc.pages.a.blocks.push(dbBlock)
  const db = m.S.doc.dbs[dbBlock.db],
    rec = m.row(m.S.doc, db, 'Row1')
  assert.equal(m.query(m.S.doc, db, dbBlock.views[0], 'Row2').length, 0)
  let release
  store.commit = (base, snap, label, _p, hint) =>
    new Promise((r) => {
      log.commits.push({ base, snap: structuredClone(snap), label, hint })
      release = () => r({ rev: base + 1 })
    })
  m.change(
    'rename',
    () => {
      rec.title = 'Row2'
    },
    true,
    rec,
  )
  assert.deepEqual([m.query(m.S.doc, db, dbBlock.views[0], 'Row2').length, renders.at(-1)[0]], [1, true])
  t.mock.timers.tick(440)
  await drain()
  m.typing(m.S.doc.pages.a, 'b1', () => {
    m.S.doc.pages.a.blocks[0].html = 'mid-flight'
  })
  assert.equal(log.commits.at(-1).snap.pages.a.blocks[0].html, 'Xv12') // committed snapshot immutable
  release()
  await drain()
  assert.equal(m.S.status, 'saving')
  t.mock.timers.tick(180)
  await drain()
  release()
  await drain()
  assert.deepEqual([m.S.status, m.S.base.pages.a.blocks[0].html], ['saved', 'mid-flight'])
  store.commit = async (base, snap, label, _p, hint) => {
    log.commits.push({ base, snap: structuredClone(snap), label, hint })
    return { rev: base + 1 }
  }
  m.change(
    'cell',
    () => {
      rec.props[db.columns[1].id] = 'ok'
    },
    { type: 'db', db: db.id, kind: 'cell', rows: [rec], delta: true },
    rec,
  )
  await m.flush()
  assert.ok(log.commits.at(-1).hint?.changedPages?.[rec.id])
  assert.equal(m.S.base.pages[rec.id].props[db.columns[1].id], 'ok')
  t.mock.method(console, 'error', () => {})
  const beforeSerial = m.S.editSerial
  m.change('bad', () => {
    m.S.doc.pages.a.blocks[0].html = 'corrupt'
    throw new Error('fail-op')
  })
  assert.deepEqual(
    [m.S.doc.pages.a.blocks[0].html, m.S.editSerial, ui.fails.length, statuses.includes('saving')],
    ['mid-flight', beforeSerial, 1, true],
  )
})

test('2. cross-page undo/redo restores target page, focus marks, peek, upload & guards child deletion', async (t) => {
  const { m, nav, renders, a } = await setup(t)
  const pt = (page, bid, peek, pos) => ({ page, bid, peek, anchor: pos, focus: pos })
  const mA = { before: pt('a', 'b1', false, 0), after: pt('a', 'b1', false, 4) }
  m.typing(
    a,
    'b1',
    () => {
      a.blocks[0].html = 'edit'
    },
    'page',
    mA,
  )
  m.S.pageId = 'b'
  m.S.rows.set('k', 1)
  m.S.cell = { p: 'b' }
  m.undo(false)
  assert.deepEqual(
    [m.S.doc.pages.a.blocks[0].html, m.S.doc.pages.b.blocks[0].html, m.S.pageId, nav.history.at(-1)[2]],
    ['v0', 'keep', 'a', '#/a'],
  )
  assert.deepEqual([m.S.rows.size, m.S.cell, m.canRedo(), m.canUndo()], [0, null, true, false])
  assert.deepEqual(renders.at(-1), ['history', { from: mA.after, to: mA.before }])
  const r1 = m.newPage('Row', 'a', { id: 'r1' })
  r1.blocks = [m.block('text', 'r0', { id: 'rb1' })]
  m.S.doc.pages.r1 = r1
  m.S.peekId = 'r1'
  const mPeek = { before: pt('r1', 'rb1', true, 1), after: pt('r1', 'rb1', true, 5) }
  m.typing(
    r1,
    'rb1',
    () => {
      r1.blocks[0].html = 'r-edit'
    },
    'page',
    mPeek,
  )
  assert.equal(m.canRedo(), false)
  m.undo(false)
  assert.deepEqual(
    [m.S.doc.pages.r1.blocks[0].html, m.S.peekId, renders.at(-1)],
    ['r0', 'r1', ['history', { from: mPeek.after, to: mPeek.before }]],
  )
  m.undo(true)
  assert.deepEqual(
    [m.S.doc.pages.r1.blocks[0].html, m.S.peekId, renders.at(-1)],
    ['r-edit', 'r1', ['history', { from: mPeek.before, to: mPeek.after }]],
  )
  m.S.peekId = null
  m.change('new child', () => {
    m.S.doc.pages.c1 = m.newPage('Child', 'a', { id: 'c1' })
  })
  m.S.pageId = 'c1'
  m.undo(false, true)
  assert.ok(m.S.doc.pages.c1)
  assert.equal(m.S.pageId, 'c1') // child-delete guard
  m.S.pageId = 'a'
  m.undo(false, true)
  assert.equal(m.S.doc.pages.c1, undefined)
  m.S.doc.pages.a.blocks.push(
    m.block('image', '', { id: 'img1', upload: { id: 'u1', name: 'p.png', size: 3 } }),
  )
  m.change('caption', () => {
    m.S.doc.pages.a.blocks[0].html = 'after-up'
  })
  assert.equal(m.finishUpload('u1', { kind: 'image', media: { asset: 'asset123456' } }).length, 1)
  m.undo(false)
  assert.deepEqual(
    [m.S.doc.pages.a.blocks[0].html, m.S.doc.pages.a.blocks[1].media?.asset],
    ['v0', 'asset123456'],
  )
  m.change('trash b', () => {
    m.S.doc.pages.b.trash = Date.now()
  })
  m.S.pageId = 'b'
  m.change('edit b', () => {
    m.S.doc.pages.b.title = 'T'
  })
  m.S.pageId = 'a'
  m.undo(false)
  assert.equal(m.S.pageId, 'a') // trashed target not re-entered
})

test('3. team delegation hooks & read-only / conflict-paused write rejection', async (t) => {
  const { m, ui, store, log, a } = await setup(t)
  const calls = []
  let role = 4,
    isPublic = false,
    tUndo = false,
    tRedo = false
  m.S.team = {
    get public() {
      return isPublic
    },
    role: () => role,
    change: (...x) => calls.push(['change', x[0]]),
    undo: (r, k) => calls.push(['undo', r, k]),
    canUndo: (r) => (r ? tRedo : tUndo),
    flush: async () => calls.push(['flush']),
    initialize: async () => calls.push(['init']),
    connected: async () => (calls.push(['conn']), true),
    uploaded: (id) => calls.push(['up', id]),
    importCopy: (d) => calls.push(['import', d.name]),
    history: (p) => (calls.push(['hist', p.id]), 'ok'),
  }
  a.blocks.push(m.block('image', '', { upload: { id: 'tu1', name: 't.png', size: 2 } }))
  m.change(
    'ro-edit',
    () => {
      a.title = 'mutated'
    },
    true,
    a,
  )
  m.typing(a, 'k', () => {
    a.title = 'mutated'
  })
  m.undo(false, true)
  await m.flush()
  await m.initialize()
  await m.checkConnection()
  assert.equal(m.finishUpload('tu1', { kind: 'image', media: { asset: 'teamasset12' } }).length, 1)
  assert.deepEqual([a.title, m.S.editSerial, log.commits.length], ['Alpha', 0, 0])
  tUndo = true
  assert.deepEqual([m.canUndo(), m.canRedo()], [true, false])
  assert.throws(() => m.replaceWorkspace({ schema: 1, pages: null })) // validateDoc runs before importCopy
  m.replaceWorkspace({ schema: 1, name: 'Imp', home: 'a', favorites: [], pages: { a }, dbs: {} })
  assert.deepEqual(
    [m.locked({ locked: true }), m.canEditStructure(a), m.canManagePage(a), await m.showHistory()],
    [true, true, false, undefined],
  )
  role = 3
  assert.deepEqual([m.canEditStructure(a), m.canManagePage(null)], [false, false])
  role = 5
  isPublic = true
  assert.deepEqual(
    [m.canManagePage(a), m.canEditStructure(a), await m.showHistory()],
    [false, false, undefined],
  )
  isPublic = false
  assert.deepEqual([m.canManagePage(a), await m.showHistory()], [true, 'ok'])
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['change', 'change', 'undo', 'flush', 'init', 'conn', 'up', 'import', 'hist'],
  )
  m.S.team = null
  const remote = structuredClone(m.S.doc)
  remote.pages.a.title = 'Remote'
  store.commit = async () => ({ conflict: true })
  store.load = async () => ({ rev: 2, doc: remote })
  m.change('local', () => {
    m.S.doc.pages.a.title = 'Local'
  })
  await m.flush()
  const serialAtPause = m.S.editSerial
  assert.deepEqual([m.S.status, ui.modalOpen], ['conflict', true])
  m.change('blocked', () => {
    m.S.doc.pages.a.title = 'Blocked'
  })
  m.undo(false)
  assert.deepEqual(m.finishUpload('u2', { kind: 'image', media: { asset: 'a1234567890' } }), [])
  assert.deepEqual([m.S.doc.pages.a.title, m.S.editSerial], ['Local', serialAtPause])
  await ui.items.get('Use latest saved version')()
  assert.deepEqual(
    [m.S.status, m.S.doc.pages.a.title, m.canUndo(), ui.modalOpen],
    ['saved', 'Remote', false, false],
  )
})

test('4. expired session, cross-tab logout & late async response safety', async (t) => {
  const { m, ui, nav, reconnected, store, log, doc, FakeBC } = await setup(t, { private: true, auth: true })
  let revNow = 1,
    loadDeferred = null,
    headDoc = structuredClone(doc)
  store.revision = async () => {
    log.revCalls++
    return revNow
  }
  store.load = () =>
    loadDeferred
      ? new Promise((r) => {
          loadDeferred = r
        })
      : Promise.resolve({ rev: revNow, doc: structuredClone(headDoc) })
  m.NotebookStore.open = async () => store
  await m.initialize()
  new FakeBC('inkstone-logout').postMessage('logout')
  document.dispatchEvent(new CustomEvent('ink:login-required'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  assert.deepEqual([nav.replaced, nav.reloads], [['/'], 2])
  m.S.uploads = 1
  new FakeBC('inkstone-logout').postMessage('logout')
  document.dispatchEvent(new CustomEvent('ink:login-required'))
  assert.deepEqual([nav.replaced.length, nav.reloads, ui.toasts.length], [1, 2, 1])
  m.S.uploads = 0
  m.change('dirty', () => {
    m.S.doc.pages.a.title = 'Unsaved'
  })
  new FakeBC('inkstone-logout').postMessage('logout')
  document.dispatchEvent(new CustomEvent('ink:login-required'))
  assert.deepEqual([nav.replaced.length, nav.reloads, ui.toasts.length], [1, 2, 2])
  ui.toasts.at(-1)[2]()
  assert.deepEqual(nav.opened[0], ['/', '_blank', 'noopener'])
  await m.flush()
  assert.deepEqual([m.S.status, m.S.rev], ['saved', 2])
  revNow = 3
  loadDeferred = true
  window.dispatchEvent(new Event('focus'))
  await drain()
  m.change('local-win', () => {
    m.S.doc.pages.a.title = 'LocalWins'
  })
  const stale = structuredClone(headDoc)
  stale.pages.a.title = 'StaleOtherTab'
  loadDeferred({ rev: 3, doc: stale })
  loadDeferred = null
  await drain()
  assert.deepEqual([m.S.doc.pages.a.title, m.S.rev, m.canUndo()], ['LocalWins', 2, true])
  await m.flush()
  revNow = 4
  headDoc.pages.a.title = 'RemoteRev4'
  t.mock.timers.tick(12000)
  await drain()
  assert.deepEqual([m.S.doc.pages.a.title, m.S.rev, m.canUndo()], ['RemoteRev4', 4, false])
  log.revCalls = 0
  store.revision = async () => {
    log.revCalls++
    return 'bad'
  }
  const [r1, r2] = await Promise.all([m.checkConnection(), m.checkConnection()])
  assert.deepEqual(
    [r1, r2, log.revCalls, m.S.disconnected, m.statusText()],
    [false, false, 1, true, 'Private connection lost'],
  )
  store.revision = async () => 4
  assert.equal(await m.checkConnection(), true)
  assert.deepEqual([m.S.disconnected, reconnected.length], [false, 1])
  let attempts = 0
  store.commit = async () => {
    attempts++
    throw new Error('401 expired')
  }
  m.change('offline-edit', () => {
    m.S.doc.pages.a.title = 'RetryMe'
  })
  await m.flush()
  assert.deepEqual([m.S.status, m.S.error, attempts], ['offline', '401 expired', 1])
  t.mock.timers.tick(1600)
  await drain()
  assert.equal(attempts, 2)
  t.mock.timers.tick(1600)
  await drain()
  assert.equal(attempts, 2)
  t.mock.timers.tick(1600)
  await drain()
  assert.equal(attempts, 3)
})

test('delayed cross-tab reads cannot roll back saved typing, focus another page or restore a revoked session', async (t) => {
  const { m, store, doc, renders } = await setup(t, { private: true })
  m.NotebookStore.open = async () => store
  await m.initialize()
  let resolveRead
  let nextRev = 3
  store.revision = async () => nextRev
  store.load = () =>
    new Promise((resolve) => {
      resolveRead = resolve
    })
  const start = async () => {
    resolveRead = null
    window.dispatchEvent(new Event('focus'))
    await drain()
    assert.equal(typeof resolveRead, 'function')
  }
  const deliver = async (rev) => {
    const stale = structuredClone(doc)
    stale.pages.a.title = 'obsolete response'
    resolveRead({ rev, doc: stale })
    await drain()
    assert.notEqual(m.S.doc.pages.a.title, 'obsolete response')
  }
  await start()
  m.change('saved', () => {
    m.S.doc.pages.a.title = 'my edit'
  })
  await m.flush()
  assert.equal(m.S.status, 'saved')
  await deliver(3)
  assert.equal(m.S.doc.pages.a.title, 'my edit')
  await start()
  Object.assign(m.S, { peekId: 'a', peekFrom: 'db', expanded: {}, cell: {}, drag: {} })
  m.S.rows.set('old', new Set(['a']))
  m.activatePage('b')
  await deliver(3)
  assert.deepEqual(
    [m.S.pageId, m.S.peekId, m.S.peekFrom, m.S.expanded, m.S.cell, m.S.drag, m.S.rows.size],
    ['b', null, null, null, null, null, 0],
  )
  await start()
  await deliver(1)
  assert.equal(m.S.rev, 2)
  await start()
  const rendersBeforeSwitch = renders.length
  m.S.store = { ...store }
  await deliver(3)
  assert.equal(renders.length, rendersBeforeSwitch)
})

test('closing the version list prevents a slow preview or its error from reopening the dialog', async t => {
  const { m, store, ui, doc, log } = await setup(t)
  store.history = async () => [{rev: 1, label: 'earlier', edited: 1}]
  for (const abort of [false, true]) {
    let complete
    store.load = () => new Promise((resolve, reject) => {
      complete = () => abort ? reject(Error('late error')) : resolve({doc: structuredClone(doc), rev: 1})
    })
    await m.showHistory()
    const opened = ui.modals.length
    const preview = ui.items.get('earlier')()
    ui.modals.at(-1)[1].close()
    ui.modalOpen = false
    complete()
    await preview
    assert.equal(ui.modals.length, opened)
    assert.deepEqual(ui.fails, [])
  }
  assert.deepEqual(log.commits, [])
})

test('a newer history request wins even when an earlier result arrives last', async t => {
  const { m, store, ui } = await setup(t)
  let complete
  store.history = () => new Promise(resolve => { complete = resolve })
  const first = m.showHistory()
  await drain()
  store.history = async () => [{rev: 1, label: 'new', edited: 1}]
  await m.showHistory()
  complete([{rev: 1, label: 'old', edited: 1}])
  await first
  assert.ok(ui.items.has('new'))
  assert.ok(!ui.items.has('old'))
  assert.equal(ui.modals.length, 1)
  await ui.items.get('new')()
  assert.equal(ui.modals.length, 2)
})

test('a failed workspace mutation cannot widen a pending row delta or leave a changed page', async t => {
  const { m, a, b, log, ui } = await setup(t)
  t.mock.method(console, 'error', () => {})
  m.change('one row', () => { a.props.qty = 4 }, {type:'db',kind:'cell',rows:[a],delta:true}, a)
  m.change('invalid', () => { b.title = 'uncommitted'; throw Error('stop') }, true, b)
  await m.flush()
  assert.equal(ui.fails.length, 1)
  assert.equal(log.commits.length, 1)
  const { snap, hint } = log.commits[0]
  assert.equal(snap.pages.b.title, 'Beta')
  assert.deepEqual(Object.keys(hint.changedPages), ['a'])
  assert.equal(hint.changedPages.a.props.qty, 4)
})

test('a failed grouped keystroke preserves earlier text and the previous undo point', async t => {
  const { m, a, ui, log } = await setup(t)
  t.mock.method(console, 'error', () => {})
  m.typing(a, 'line', () => { a.blocks[0].html = 'first' })
  m.typing(a, 'line', () => {
    a.blocks[0].html = 'must-not-survive'
    throw Error('invalid input')
  })
  assert.equal(ui.fails.length, 1)
  assert.equal(m.page().blocks[0].html, 'first')
  assert.equal(m.canUndo(), true)
  await m.flush()
  assert.equal(log.commits.at(-1).snap.pages.a.blocks[0].html, 'first')
  m.undo()
  assert.equal(m.page().blocks[0].html, 'v0')
  assert.equal(m.canUndo(), false)
  m.undo(true)
  assert.equal(m.page().blocks[0].html, 'first')
})

test('edits while a complete snapshot is saving are included in the next delta even after a page switch', async t => {
  const { m, store, a, b } = await setup(t)
  const sent = []
  let finish
  store.commit = (rev, _doc, _label, _base, hint) => new Promise(resolve => {
    sent.push({rev, hint: structuredClone(hint)})
    finish = () => resolve({rev: rev + 1})
  })
  m.change('initial', () => { a.title = 'caption' }, true, a)
  const first = m.flush()
  const edit = (p, value) => m.change('cell', () => { p.props.qty = value },
    {type:'db', kind:'cell', rows:[p], delta:true}, p)
  edit(a, 11)
  m.activatePage(b.id)
  finish()
  await first
  assert.equal(m.S.pageId, 'b')
  assert.equal(m.S.status, 'saving')
  assert.equal(m.S.rev, 2)
  edit(b, 22)
  const second = m.flush()
  assert.equal(sent[1].rev, 2)
  assert.deepEqual(Object.keys(sent[1].hint.changedPages), ['a','b'])
  assert.equal(sent[1].hint.changedPages.a.props.qty, 11)
  assert.equal(sent[1].hint.changedPages.b.props.qty, 22)
  finish()
  await second
  assert.deepEqual([m.S.base.pages.a.props.qty, m.S.base.pages.b.props.qty], [11,22])
  assert.equal(m.S.status, 'saved')
})

test('retry over the same cell retains the earliest baseline and saves the last value', async t => {
  const {m, store, a} = await setup(t)
  const edit = value => m.change('cell', () => { a.props.qty = value },
    {type:'db', kind:'cell', rows:[a], delta:true}, a)
  let rejectFirst
  store.commit = () => new Promise((_, reject) => { rejectFirst=reject })
  edit(1)
  const first = m.flush()
  edit(3)
  rejectFirst(Error('simulated disconnect'))
  await first
  assert.equal(m.S.status, 'offline')
  let last
  store.commit = async (rev, _doc, _label, _base, hint) => {
    last = structuredClone(hint)
    return {rev:rev+1}
  }
  await m.flush()
  assert.equal(last.prevPages.a.props.qty, undefined)
  assert.equal(last.changedPages.a.props.qty, 3)
  assert.equal(m.S.base.pages.a.props.qty, 3)
})

test('stale store responses and a page round trip cannot replace or acknowledge newer content', async t => {
  const {m, store, doc, renders} = await setup(t, {private:true})
  m.NotebookStore.open = async () => store
  await m.initialize()
  let deliver
  store.revision = async () => 2
  store.load = () => new Promise(resolve => {deliver=resolve})
  const stale=structuredClone(doc)
  stale.pages.a.title = 'old result'
  window.dispatchEvent(new Event('focus'))
  await drain()
  m.activatePage('b')
  m.activatePage('a')
  deliver({rev:2, doc:stale})
  await drain()
  assert.notEqual(m.page().title, 'old result')
  assert.equal(renders.length,0)
  let ack
  store.commit = () => new Promise(resolve => {ack=resolve})
  m.change('local', () => {m.page().title='changed'})
  const pending=m.flush()
  m.S.store={...store}
  m.S.doc=structuredClone(doc)
  m.S.rev=72
  m.S.status='opening'
  ack({rev:2})
  await pending
  assert.deepEqual([m.S.rev,m.S.status,m.page().title],[72,'opening','Alpha'])
})

test('a stale connection probe cannot mark the next store as disconnected', async t => {
  const {m,store,reconnected}=await setup(t,{private:true})
  let rejectProbe
  store.revision = () => new Promise((_,reject)=>{rejectProbe=reject})
  const pending=m.checkConnection()
  m.S.store={...store,revision:async()=>6}
  const next=m.checkConnection()
  rejectProbe(Error('old network'))
  assert.equal(await next,true)
  assert.equal(await pending,false)
  assert.equal(Boolean(m.S.disconnected),false)
  assert.equal(reconnected.length,0)
})

test('an unchanged local page command preserves redo, the timestamp and the save queue', async t => {
  const { m, a, log } = await setup(t)
  m.changeSinglePage(a, () => { a.blocks[0].html = 'a real edit' })
  await m.flush()
  m.undo()
  await m.flush()
  const page = m.page()
  const serial = m.S.editSerial, stamp = page.updated
  const writes = [log.drafts.length, log.commits.length]
  assert.equal(m.canRedo(), true)
  t.mock.timers.tick(5)
  m.changeSinglePage(page, () => { page.blocks[0].html = 'v0' })
  await m.flush()
  assert.deepEqual([m.S.editSerial, page.updated], [serial, stamp])
  assert.deepEqual([log.drafts.length, log.commits.length], writes)
  assert.equal(m.canUndo(), false)
  assert.equal(m.canRedo(), true)
  m.undo(true)
  assert.equal(m.page().blocks[0].html, 'a real edit')
})

test('grouped text and title input does not revisit unrelated blocks between checkpoints', async t => {
  const {m, a, log, renders} = await setup(t)
  const b = a.blocks[0]
  for (let i = 1; i < 2000; i++) a.blocks.push(m.block('text', 'unchanged', {id: 'block-' + i}))
  let reads = 0
  Object.defineProperty(a.blocks.at(-1), 'html', {
    enumerable: true,
    get() { reads++; return 'tail' },
  })
  const point = n => ({page: a.id, bid: b.id, peek: false, anchor: n, focus: n})
  const input = n => m.typing(a, b.id, {block: b, html: 'v' + n}, 'page', {before: point(n - 1), after: point(n)})
  input(1)
  const first = reads
  for (let i = 2; i <= 32; i++) input(i)
  assert.equal(reads, first)
  assert.equal(b.html, 'v32')
  m.typing(a, 'title', {title: 'first'})
  const title = reads
  for (let i = 2; i <= 32; i++) m.typing(a, 'title', {title: 'title ' + i})
  assert.equal(reads, title)
  await m.flush()
  assert.equal(log.commits.length, 1)
  const saved = log.commits[0].snap.pages.a
  assert.deepEqual([saved.title, saved.blocks[0].html, saved.blocks.at(-1).html], ['title 32', 'v32', 'tail'])
  m.undo()
  assert.deepEqual([m.page().title, m.page().blocks[0].html], ['Alpha', 'v32'])
  m.undo()
  assert.equal(m.page().blocks[0].html, 'v0')
  assert.deepEqual(renders.at(-1), ['history', {from: point(32), to: point(0)}])
  assert.equal(m.canUndo(), false)
  m.undo(true)
  m.undo(true)
  assert.deepEqual([m.page().title, m.page().blocks[0].html], ['title 32', 'v32'])
})

test('a failed field update rolls back just that input and can continue the same undo group', async t => {
  const {m, a, ui} = await setup(t)
  t.mock.method(console, 'error', () => {})
  const b = a.blocks[0]
  let value = b.html
  Object.defineProperty(b, 'html', {
    enumerable: true,
    get() { return value },
    set(html) {
      value = html
      if (html === 'rejected') throw Error('invalid text')
    },
  })
  const type = html => m.typing(a, b.id, {block: b, html})
  type('one')
  type('rejected')
  assert.deepEqual([m.page().blocks[0].html, m.S.editSerial, ui.fails.length], ['one', 1, 1])
  type('two')
  assert.equal(m.page().blocks[0].html, 'two')
  m.undo()
  assert.deepEqual([m.page().blocks[0].html, m.canUndo()], ['v0', false])
  m.undo(true)
  assert.equal(m.page().blocks[0].html, 'two')
})


test('unreadable records cannot replace the live workspace or consume a saved draft', async t => {
  const { m, store, ui, doc, log } = await setup(t)
  const bad = structuredClone(doc), before = m.S.status
  bad.pages.a.props = []
  assert.throws(() => m.replaceWorkspace(bad), /本地工作区/)
  store.history = async () => []
  store.drafts = async () => [{ tab: 'other', time: 10, label: 'broken', doc: bad }]
  await m.showHistory()
  await ui.items.get('broken')()
  assert.match(ui.fails.at(-1).message, /本地工作区/)
  assert.equal(m.S.doc, doc)
  assert.equal(m.S.status, before)
  assert.equal(log.commits.length + log.drafts.length, 0)
})

for (const result of ['saved', 'offline', 'rejected', 'unchanged revision']) {
  test('draft cleanup waits for the exact restore receipt: ' + result, async t => {
    const { m, store, ui, doc } = await setup(t, { private: result === 'offline' })
    const draft = { tab: 'other', time: 10, base: 1, label: 'draft', doc: { ...doc, name: 'Restored' } }
    const removed = [], gate = Promise.withResolvers()
    store.history = async () => []
    store.drafts = async () => [draft]
    store.draft = async (value, tab, expected) => {
      if (tab === draft.tab) removed.push([value, expected])
    }
    store.commit = () => gate.promise
    await m.showHistory()
    await ui.items.get('draft')()
    const restore = ui.modals.at(-1)[0].at(-1).k.find(item => item.t === 'Restore')
    const pending = restore.fn()
    assert.equal(m.S.doc.name, 'Restored')
    assert.deepEqual(removed, [])
    if (result === 'saved' || result === 'unchanged revision') gate.resolve({ rev: result === 'saved' ? 2 : 1 })
    else gate.reject(Error(result))
    await pending
    if (result === 'offline' || result === 'rejected') assert.equal(m.S.status, 'offline')
    assert.deepEqual(removed, result === 'saved' ? [[null, draft]] : [])
  })
}
