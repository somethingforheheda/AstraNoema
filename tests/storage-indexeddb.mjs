// Run separately with CHROME_PATH set to a dedicated chrome-headless-shell.
// All requests are fulfilled in memory, in a fresh offline browser context.
import assert from 'node:assert/strict'
import test from 'node:test'
import { launchIsolated } from './headless.mjs'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

test('IndexedDB upgrades, sharded round trips and reverse history use the same record boundaries', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const bundle = await build({
    stdin: {
      contents: "export { NotebookStore } from './web/storage.ts';export { validateDoc } from './web/model.ts';export { initialize, S, change, flush } from './web/state.ts'",
      resolveDir: root,
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'fixture',
    plugins: [
      {
        name: 'compiled-engines',
        setup(build) {
          build.onResolve({ filter: /^\.\/db-(query|formula|interact|virtual)\.js$/ }, ({ path }) => ({
            path: root + 'public/' + path.slice(2),
          }))
        },
      },
    ],
  })
  const browser = await launchIsolated()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === 'https://storage.test/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (url === 'https://storage.test/mode.json')
      return route.fulfill({ json: { app: 'boundless-notes', mode: 'browser' } })
    return route.abort()
  })
  await page.goto('https://storage.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { NotebookStore, validateDoc } = fixture
    const request = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    const expectDoc = async (expected, rev) => {
      const { doc } = await store.load(rev)
      if (JSON.stringify(validateDoc(doc)) !== JSON.stringify(expected))
        throw Error('Round trip changed ' + (rev ?? 'head'))
    }
    const page = (id) => ({
      id,
      title: id,
      props: { custom: { values: [false, 0, null, '原文'] } },
      blocks: [{ id: 'blank', type: 'text', html: '' }],
    })
    const db = (id) => ({
      id,
      columns: [{ id: 'title', type: 'title', name: '名称', options: [] }],
      order: [],
      templates: [],
      extra: ['legacy'],
    })
    const legacy = {
      schema: 1,
      name: '墨页',
      home: 'z',
      favorites: ['z'],
      pages: { z: page('z') },
      dbs: { z: db('z') },
    }
    const open = indexedDB.open('inkstone-workspace-v1', 1)
    open.onupgradeneeded = () => {
      const ws = open.result.createObjectStore('workspace')
      ws.put({ rev: 1, doc: legacy }, 'head')
      ws.put(1, 'rev')
      open.result.createObjectStore('versions').put({ rev: 1, doc: legacy }, 1)
    }
    const original = await request(open)
    original.close()
    const store = await NotebookStore.open()
    const write = (name, key, value) =>
      request(
        value === undefined
          ? store.local.transaction(name, 'readwrite').objectStore(name).delete(key)
          : store.local.transaction(name, 'readwrite').objectStore(name).put(value, key),
      )
    const failures = []
    const mustFail = async (action) => {
      try {
        await action()
      } catch (error) {
        if (!/本地工作区/.test(error.message)) throw error
        failures.push(error.message)
        return
      }
      throw Error('Silently accepted broken storage record')
    }
    const damaged = async (name, key, value, rev) => {
      const old = await store.readStore(name, key)
      await write(name, key, value)
      try {
        await mustFail(() => store.load(rev))
      } finally {
        await write(name, key, old)
      }
    }
    await damaged('workspace', 'head', { rev: 1, doc: { ...legacy, pages: { z: page('other') } } })
    await damaged('versions', 1, { rev: 1, doc: { ...legacy, dbs: { z: db('other') } } }, 1)
    await expectDoc(legacy)
    await expectDoc(legacy, 1)
    const first = structuredClone(legacy)
    first.name = ''
    first.dbs.a = { ...db('a'), page: 'z', title: '工作', seq: 1 }
    for (let i = 0; i < 4096; i++) {
      const id = 'row_' + i
      first.pages[id] = { ...page(id), parent: 'z', created: 0, updated: 1, db: 'a' }
      first.dbs.a.order.push(id)
    }
    const one = await store.commit(1, first, 'large')
    await expectDoc(first)
    await expectDoc(legacy, 1)
    const second = structuredClone(first)
    Object.assign(second, { name: '乙', home: null, favorites: [] })
    delete second.dbs.z
    delete second.pages.z
    second.pages.y = page('y')
    second.pages.row_0.title = 'edited'
    second.dbs.a.title = 'changed'
    second.dbs.b = db('b')
    const two = await store.commit(one.rev, second, 'delta', first)
    const third = structuredClone(second)
    third.pages.y.props = { previous: '保留旧值' }
    third.dbs.a.seq++
    await store.commit(two.rev, third, 'hint', second, {
      changedPages: { y: third.pages.y },
      prevPages: { y: second.pages.y },
      changedDbs: { a: third.dbs.a },
      prevDbs: { a: second.dbs.a },
    })
    await expectDoc(third)
    await expectDoc(second, 3)
    await expectDoc(first, 2)
    const meta = await store.readStore('workspace', 'head-meta')
    await write('workspace', 'head-meta', { sharded: true, rev: 4, pageOrder: ['y'] })
    const fallback = (await store.load()).doc
    if (Object.keys(fallback.pages).length !== 4097 || !fallback.dbs.a) throw Error('Unlisted shards lost')
    await write('workspace', 'head-meta', meta)
    await write('workspace', 'head-meta', { ...meta, rev: 3 })
    await mustFail(() => store.commit(4, legacy, 'cannot overwrite'))
    if ((await store.revision()) !== 4) throw Error('Corrupt index was overwritten')
    await write('workspace', 'head-meta', meta)
    await damaged('workspace', 'head-meta', undefined)
    await damaged('workspace', 'head-meta', { ...meta, rev: 'broken' })
    await damaged('workspace', 'head-meta', { ...meta, favorites: ['y', 12] })
    await damaged('pages', 'y', undefined)
    await damaged('pages', 'y', { ...page('y'), blocks: null })
    await damaged('pages', 'y', page('row_0'))
    await damaged('dbs', 'b', { ...db('b'), order: 42 })
    await damaged('dbs', 'a', undefined)
    const entry = await store.readStore('versions', 4)
    await damaged('versions', 4, { ...entry, undoDelta: {} }, 2)
    await damaged('versions', 4, { ...entry, undoDelta: { prevPages: [] } }, 2)
    await damaged('versions', 4, { ...entry, undoDelta: { prevMeta: { dbIds: ['missing'] } } }, 2)
    for (const change of [
      { prevPages: { y: page('wrong') } },
      { prevPages: { y: 0 } },
      { prevDbs: { a: { ...db('a'), columns: null } } },
      { prevDbs: { a: db('b') } },
      { prevMeta: { favorites: [false] } },
      { prevMeta: { home: 1 } },
      { prevMeta: { pageOrder: ['missing'] } },
    ])
      await damaged('versions', 4, { ...entry, undoDelta: { ...entry.undoDelta, ...change } }, 2)
    await expectDoc(first, 2)
    await expectDoc(third)
    // A bad write must leave the current head and its reverse deltas readable.
    const rejectWrite = async (next, previous, hint) => {
      try {
        await store.commit(4, next, 'bad input', previous, hint)
        throw Error('Accepted a mismatched workspace')
      } catch (error) {
        if (!/本地工作区/.test(error.message)) throw error
      }
      if (await store.revision() !== 4 || await store.readStore('versions', 5)) throw Error('Rejected write advanced head')
      await expectDoc(third)
    }
    const invalid = structuredClone(third)
    invalid.pages.y.props = []
    await rejectWrite(invalid)
    const uncloneable = structuredClone(third)
    uncloneable.pages.y.props.late = () => {}
    try {
      await store.commit(4, uncloneable, 'abort partially queued puts')
      throw Error('Accepted an uncloneable record')
    } catch (error) {
      if (error.name !== 'DataCloneError') throw error
    }
    await expectDoc(third)
    const moved = structuredClone(third)
    delete moved.pages.row_0
    delete moved.dbs.b
    moved.pages.new = page('new')
    moved.dbs.new = db('new')
    moved.pages.y.title = 'after replacement'
    const incomplete = { changedPages: { y: moved.pages.y }, prevPages: { y: third.pages.y } }
    await rejectWrite(moved, moved, incomplete)
    await rejectWrite(moved, undefined, incomplete)
    const saved = await store.commit(4, moved, 'missing additions and deletions', third, incomplete)
    await expectDoc(moved)
    await expectDoc(third, 4)
    const reordered = { ...moved, pages: { new: moved.pages.new, ...moved.pages } }
    const ordered = await store.commit(saved.rev, reordered, 'reorder', moved, {})
    await expectDoc(reordered)
    await expectDoc(moved, saved.rev)
    const repaired = structuredClone(reordered)
    repaired.pages.y.title = 'changed'
    repaired.dbs.new.title = 'now tracked'
    const updated = await store.commit(ordered.rev, repaired, 'incomplete reverse data', reordered,
      { changedPages: { y: repaired.pages.y } })
    await expectDoc(repaired)
    await expectDoc(reordered, ordered.rev)
    // A normal delta must not clone/read the contents of untouched records.
    const single = { ...repaired, pages: { ...repaired.pages, y: { ...repaired.pages.y, title: 'fast' } } }
    const untouched = single.pages.row_2, props = untouched.props
    let visits = 0
    Object.defineProperty(untouched, 'props', { configurable: true, get() { visits++; return props } })
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      visits++
      return getAll.apply(this, args)
    }
    let small
    try {
      small = await store.commit(updated.rev, single, 'one page', repaired,
        { changedPages: { y: single.pages.y }, prevPages: { y: repaired.pages.y } })
    } finally {
      IDBObjectStore.prototype.getAll = getAll
      Object.defineProperty(untouched, 'props', { value: props, writable: true })
    }
    if (visits || small.recoveredBase) throw Error('Scanned untouched bodies on a normal one-page edit')
    await expectDoc(single)
    await expectDoc(first, 2)
    const reverse = (await store.readStore('versions', small.rev)).undoDelta
    if (Object.keys(reverse.prevPages).join() !== 'y' || Object.keys(reverse.prevDbs).length)
      throw Error('Single-page edit widened to unrelated records')
    const partial = { sharded: true, rev: small.rev, pageOrder: ['new'] }
    await write('workspace', 'head-meta', partial)
    const old = (await store.load()).doc
    const next = structuredClone(old)
    next.pages.y.title = 'legacy index'
    await store.commit(small.rev, next, 'repair partial index', old,
      { changedPages: { y: next.pages.y }, prevPages: { y: old.pages.y } })
    await expectDoc(next)
    await expectDoc(old, small.rev)
    // A source tab can save a newer draft in the same millisecond.
    const source = { tab: 'other-tab', base: 1, time: 1234, private: false, doc: legacy }
    const newer = { ...source, doc: { ...legacy, name: 'newer' } }
    await write('drafts', source.tab, newer)
    await store.draft(null, source.tab, source)
    if ((await store.drafts())[0]?.doc.name !== 'newer') throw Error('Deleted a newer draft')
    await store.draft(null, source.tab, newer)
    if ((await store.drafts()).length) throw Error('Matching source draft was not cleared')
    store.local.close()
    // A fallback is also a change of the in-memory baseline. The following
    // ordinary edit must not lose an addition omitted from the preceding hint.
    const { initialize, S, change, flush } = fixture
    await initialize()
    const owner = S.doc.pages.y
    change('partial hint', () => {
      S.doc.pages.omitted = page('omitted')
      S.doc.pages.row_4.title = 'outside hint'
    }, { type: 'db', kind: 'cell', rows: [owner], delta: true }, owner)
    await flush()
    if (!S.base.pages.omitted || S.base.pages.row_4.title !== 'outside hint') throw Error('Stale in-memory baseline')
    const prior = await S.store.load(S.rev - 1)
    if (prior.doc.pages.omitted || prior.doc.pages.row_4.title !== 'row_4') throw Error('Reverse used a shared live object')
    change('following edit', () => { owner.title = 'confirmed' }, true, owner)
    await flush()
    const actual = await S.store.load()
    if (S.status !== 'saved' || JSON.stringify(actual.doc) !== JSON.stringify(S.doc)) throw Error('Subsequent edit lost')
    window.dispatchEvent(new Event('bl:end'))
    S.store.local.close()
    return { rev: meta.rev, rows: first.dbs.a.order.length, rejected: failures.length, final: actual.rev }
  })
  t.diagnostic('Chromium ' + browser.version() + ' ' + JSON.stringify(result))
  assert.deepEqual(result, { rev: 4, rows: 4096, rejected: 21, final: 11 })
})
