import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const worker = '/bl-TEST1234.js?bn=media-v1'
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../client/', import.meta.url)),
    contents: `
      export { S, activatePage } from '../public/state.js'
      export { watchImage, releaseMediaIn } from '../public/media-lifecycle.js'
      export { startTeamCache, currentGeneration, openDb } from './cache-session'
      export { prepareAssetWorker } from './asset-bridge'
      export { open, stop, repository, workerLease, reviewChanges } from './asset-session'
      export { storageControls, cachedFile } from './asset-client'
    `,
  },
  define: { __BL_MEDIA_WORKER__: JSON.stringify(worker) },
  format: 'iife',
  globalName: 'cache',
  target: 'es2022',
  bundle: true,
  write: false,
})
const script = new Script(bundle.outputFiles[0].text + ';cache', { filename: 'asset-session.js' })
const id = 'a'.repeat(64)

test('a blocked IndexedDB getter leaves online boot usable without an active cache generation', async () => {
  const context = {
    AbortController,
    DOMException,
    URL,
    TextEncoder,
    TextDecoder,
    crypto,
    location: { origin: 'https://cache.invalid', pathname: '/' },
    localStorage: { getItem: () => 'user|unavailable' },
    navigator: {},
    get indexedDB() {
      throw new DOMException('Blocked by browser settings', 'SecurityError')
    },
  }
  context.window = context
  const app = script.runInNewContext(context)
  await app.startTeamCache('user', () => assert.fail('should not reload'))
  assert.equal(await app.openDb(), null)
  assert.equal(app.currentGeneration(), '')
  assert.equal(app.prepareAssetWorker(true), undefined)
  await assert.rejects(app.repository.current('test'), { name: 'InvalidStateError' })
})

test('guest and storage-blocked tabs decline leases immediately under a previous controller', () => {
  const origin = 'https://cache.invalid'
  const platform = {
    AbortController,
    DOMException,
    TextEncoder,
    TextDecoder,
    crypto,
    URL,
    isSecureContext: true,
    location: { origin, pathname: '/' },
  }
  for (const member of [false, true]) {
    const serviceWorker = new EventTarget()
    const controller = { scriptURL: origin + worker }
    serviceWorker.controller = controller
    let installs = 0,
      reads = 0,
      closed = 0
    const replies = []
    serviceWorker.getRegistration = () => {
      installs++
    }
    const context = {
      ...platform,
      navigator: { serviceWorker },
      get indexedDB() {
        reads++
        throw new DOMException('Storage blocked', 'SecurityError')
      },
    }
    const app = script.runInNewContext(context)
    assert.equal(app.prepareAssetWorker(member), undefined)
    assert.equal(reads, member ? 1 : 0)
    app.prepareAssetWorker(member)
    const ask = (source, type = 'bn-media:lease') => {
      const port = { postMessage: (data) => replies.push(data), close: () => closed++ }
      serviceWorker.dispatchEvent(Object.assign(new Event('message'), { source, data: { type }, ports: [port] }))
    }
    ask({ ...controller })
    ask(controller, 'unrelated')
    assert.deepEqual(replies, [])
    ask(controller)
    assert.deepEqual(replies, [null])
    assert.equal(closed, 1)
    assert.equal(installs, 0)
  }
  const app = script.runInNewContext({
    ...platform,
    navigator: {
      get serviceWorker() {
        throw new DOMException('Storage blocked', 'SecurityError')
      },
    },
  })
  assert.equal(app.prepareAssetWorker(true), undefined)
})

// One isolated tab per case. Keep the real session, settings, HTTP checks
// and byte pump. Replace platform storage and the transfer endpoint.
async function tab(options = {}) {
  const origin = 'https://cache.invalid'
  const platform = new EventTarget(),
    serviceWorker = new EventTarget()
  const swHandle = {
    scriptURL: origin + worker,
    postMessage(msg) {
      options.onMessage?.(msg)
    },
  }
  serviceWorker.controller =
    options.controller === undefined && options.fetch ? swHandle : (options.controller ?? null)
  serviceWorker.getRegistration = async () => undefined
  serviceWorker.register = async () => ({ active: swHandle })
  const keys = new Map([['boundless-team-session', 'user|first']])
  const calls = []
  const db = { lease: null, puts: 0, pins: 0, removes: 0, generation: 0 }
  const context = {
    AbortController,
    DOMException,
    URL,
    TextEncoder,
    TextDecoder,
    Response,
    Headers,
    ReadableStream,
    Uint8Array,
    crypto,
    performance,
    queueMicrotask,
    isSecureContext: true,
    location: { origin, pathname: '/w/demo/' },
    navigator: { serviceWorker, storage: options.storage },
    indexedDB: {},
    setTimeout,
    clearTimeout,
    localStorage: { getItem: (key) => keys.get(key) ?? null, setItem: (key, value) => keys.set(key, value) },
    addEventListener: platform.addEventListener.bind(platform),
    removeEventListener: platform.removeEventListener.bind(platform),
    dispatchEvent: platform.dispatchEvent.bind(platform),
    async fetch(url, init) {
      if (!options.anyUrl) assert.equal(url, origin + '/w/demo/api/assets/' + id)
      const { method } = init
      calls.push(method)
      db.onRequest?.(method, init)
      if (options.fetch) return options.fetch(url, init, db)
      const headers = {
        'X-Boundless-Cache-Scope': db.lease.scope,
        'X-Boundless-Access': '7',
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
        ETag: '"v1"',
      }
      return method === 'HEAD'
        ? new Response(null, { headers })
        : new Response(Uint8Array.of(1, 2, 3, 4), {
            status: 206,
            headers: { ...headers, 'Content-Range': 'bytes 0-3/4' },
          })
    },
  }
  context.window = context
  const app = script.runInNewContext(context)
  const { S, repository } = app
  const page = { id: 'a', blocks: [{ type: 'file', media: { asset: id } }] }
  const team = {
    info: { user: { id: 'user', kind: 'member' }, workspace: { id: 'demo' } },
    access: 7,
    role: () => 5,
  }
  const doc = { pages: { a: page, b: { ...page, id: 'b' } } }
  Object.assign(S, { team, doc, base: structuredClone(doc), rev: 1, pageId: 'a', disconnected: false })
  Object.assign(repository, {
    async activate(scope, access) {
      if (db.blocked) throw new Error('temporary storage failure')
      return (db.lease ??= { scope, access, generation: String(++db.generation) })
    },
    async current() {
      return db.lease
    },
    async observe(lease, source) {
      return lease === db.lease && source.current()
    },
    async usage() {
      return { total: 0, files: 0, pinned: 0 }
    },
    async catalog() {
      return []
    },
    async read(_lease, _file, _start, end) {
      return { hit: false, end }
    },
    async put() {
      db.puts++
      return true
    },
    async pin() {
      db.pins++
      return true
    },
    async remove() {
      db.removes++
    },
  })
  await app.startTeamCache('user', () => {})
  app.prepareAssetWorker(true)
  const control = app.storageControls()
  return {
    app,
    context,
    db,
    S,
    team,
    calls,
    control,
    open: () => app.open(team.access, 'bn-media-active'),
    save: (page = 'a') => control.save(page, new AbortController().signal, () => {}),
  }
}

test('only a verified foreground retry reopens missing media storage', async (t) => {
  const { db, app, control, open, save } = await tab()
  t.after(app.stop)
  db.blocked = true
  await open()
  assert.equal(await app.workerLease(), null)
  db.blocked = false
  await open()
  const previous = (await app.workerLease()).lease
  db.lease = null
  assert.equal(await app.workerLease(), null)
  assert.equal(db.lease, null)
  assert.ok((await control.read()).available)
  assert.notEqual(db.lease.generation, previous.generation)
  await save()
  assert.equal(db.pins, 1)
})

test('manual preload stops at HEAD on source removal, disconnect or lost membership', async () => {
  for (const change of [
    ({ S }) => {
      S.doc.pages.a.blocks = []
      S.editSerial++
    },
    ({ S }) => {
      S.disconnected = true
    },
    ({ team }) => {
      team.info.user.kind = 'guest'
    },
  ]) {
    const h = await tab()
    await h.open()
    h.db.onRequest = () => change(h)
    await assert.rejects(h.save())
    assert.deepEqual(h.calls, ['HEAD'])
    assert.equal(h.db.puts, 0)
    assert.equal(h.db.pins, 0)
  }
})

test('preload is scoped to the active page and ignores a revoked in-flight GET', async () => {
  const { db, app, team, open, save, calls } = await tab()
  await open()
  await assert.rejects(save('b'))
  const oldVisit = save()
  app.activatePage('b')
  app.activatePage('a')
  await assert.rejects(oldVisit)
  assert.deepEqual(calls, [])
  db.onRequest = (method) => {
    if (method === 'GET') team.role = () => 0
  }
  await assert.rejects(save())
  assert.deepEqual(calls, ['HEAD', 'GET'])
  assert.equal(db.puts, 0)
  assert.equal(db.pins, 0)
})

test('complete downloads revalidate online and retire the object on logout', async (t) => {
  const h = await tab()
  t.after(h.app.stop)
  await h.open()
  const { repository, cachedFile } = h.app
  let downloads = 0
  repository.completed = async () => false
  assert.equal(await cachedFile(id), null)
  assert.deepEqual(h.calls, [])
  repository.completed = async () => true
  repository.download = async (lease, file) => {
    downloads++
    assert.equal(lease, h.db.lease)
    assert.equal(file.etag, '"v1"')
    return new Blob([Uint8Array.of(1, 2, 3, 4)])
  }
  const copy = await cachedFile(id)
  assert.equal(copy.blob.size, 4)
  assert.equal(copy.signal.aborted, false)
  assert.deepEqual(h.calls, ['HEAD'])
  h.S.disconnected = true
  await assert.rejects(cachedFile(id))
  h.S.disconnected = false
  const removed = []
  repository.remove = async (_, asset) => {
    removed.push(asset)
  }
  h.context.fetch = async () => new Response(null, { status: 403 })
  await assert.rejects(cachedFile(id))
  assert.deepEqual(removed, [id])
  assert.equal(downloads, 1)
  h.app.stop()
  assert.equal(copy.signal.aborted, true)
})

test('a page or member change while opening a local download prevents a late result', async (t) => {
  for (const change of [(h) => h.app.activatePage('b'), (h) => h.team.access++]) {
    const h = await tab()
    t.after(h.app.stop)
    await h.open()
    h.app.repository.completed = async () => true
    h.app.repository.download = async () => {
      change(h)
      return new Blob([Uint8Array.of(1, 2, 3, 4)])
    }
    const copy = await h.app.cachedFile(id).catch(() => null)
    assert.equal(copy, null)
    assert.deepEqual(h.calls, ['HEAD'])
  }
})

function installBatch(h, ids) {
  h.S.doc.pages.a.blocks = ids.map((asset) => ({ type: 'file', media: { asset } }))
  h.S.base = structuredClone(h.S.doc)
}

test('pinning checks two files at a time, verifies all files before GET and fetches each ID once', async (t) => {
  const h = await tab()
  t.after(h.app.stop)
  const ids = [...'abcde'].map((letter) => letter.repeat(64))
  installBatch(h, [...ids, ids[1]])
  const request = h.context.fetch
  let active = 0,
    peak = 0
  const checked = [],
    downloads = []
  h.context.fetch = async (url, options) => {
    const key = url.slice(-64)
    if (options.method === 'HEAD') {
      peak = Math.max(++active, peak)
      await new Promise((done) => setImmediate(done))
      active--
      checked.push(key)
    } else {
      assert.equal(checked.length, ids.length)
      downloads.push(key)
    }
    return request(url.slice(0, -64) + id, options)
  }
  await h.open()
  await h.save()
  assert.equal(peak, 2)
  assert.deepEqual(checked.sort(), ids)
  assert.deepEqual(downloads, ids)
  assert.equal(h.db.pins, 1)
})

test('a refused file stops the remaining checks and retires only that file', async (t) => {
  const h = await tab()
  t.after(h.app.stop)
  const ids = [...'abc'].map((letter) => letter.repeat(64))
  installBatch(h, ids)
  const sent = [],
    removed = []
  let aborted = false
  h.app.repository.remove = async (_, key) => {
    removed.push(key)
  }
  h.context.fetch = async (url, { method, signal }) => {
    sent.push([method, url.slice(-64)])
    if (url.endsWith(ids[1])) return new Response(null, { status: 404 })
    signal.addEventListener(
      'abort',
      () => {
        aborted = true
      },
      { once: true },
    )
    await new Promise((done) => setImmediate(done))
    return new Response(null, { status: 403 })
  }
  await h.open()
  await assert.rejects(h.save())
  assert.deepEqual(sent, [
    ['HEAD', ids[0]],
    ['HEAD', ids[1]],
  ])
  assert.deepEqual(removed, [ids[1]])
  assert.equal(aborted, true)
  assert.equal(h.db.pins, 0)
})

test('zero storage budget still grants verified reads, never disconnected ones', async (t) => {
  const { app, db, S, open } = await tab({ storage: { estimate: async () => ({ quota: 0, usage: 4 }) } })
  t.after(app.stop)
  app.repository.usage = async () => ({ total: 4, files: 1, pinned: 4 })
  app.repository.trim = async () => 4
  await open()
  const grant = await app.workerLease()
  assert.equal(grant.budget, 0)
  assert.deepEqual(grant.lease, db.lease)
  S.disconnected = true
  assert.equal(await app.workerLease(), null)
})

test('quota failure advancing access retires only the observed lease while the caller remains current', async () => {
  for (const superseded of [false, true]) {
    const { app, db, team, open } = await tab()
    await open()
    const previous = db.lease
    let observed
    app.repository.activate = async () => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    }
    app.repository.clear = async (scope, current, expected) => {
      observed = [scope, expected]
      if (superseded) team.access++
      if (current()) db.lease = null
    }
    team.access++
    await open()
    assert.deepEqual(observed, [previous.scope, previous])
    assert.equal(db.lease, superseded ? previous : null)
    assert.equal(await app.workerLease(), null)
    app.stop()
  }
})

for (const action of ['observe', 'trim']) {
  test(`storage settings still show and clear existing files when ${action} exceeds quota`, async (t) => {
    const { app, db, control, open } = await tab()
    t.after(app.stop)
    const bytes = action === 'trim' ? 300 * 1024 ** 2 : 4
    let stored = bytes
    const repo = app.repository
    repo.usage = async () => ({ total: stored, files: stored ? 1 : 0, pinned: 0 })
    repo[action] = async () => {
      if (stored) throw new DOMException('Storage full', 'QuotaExceededError')
      return action === 'trim' ? 0 : true
    }
    repo.clear = async (scope, current, expected) => {
      assert.ok(current())
      assert.equal(scope, db.lease.scope)
      assert.deepEqual(expected, db.lease)
      stored = 0
      db.lease = null
    }
    await open()
    const panel = await control.read()
    assert.equal(panel.available, true)
    assert.equal(panel.usage.total, bytes)
    const previous = db.lease.generation
    await control.clear()
    assert.equal((await control.read()).usage.total, 0)
    assert.notEqual(db.lease.generation, previous)
  })
}

test('closing an image preview releases only detached copies of the same unfinished transfer', async (t) => {
  const { app, context } = await tab()
  t.after(app.stop)
  let sweep
  context.document = Object.assign(new EventTarget(), { body: {} })
  context.MutationObserver = class {
    constructor(callback) {
      this.callback = callback
    }
    observe() {
      assert.equal(sweep, undefined)
      sweep = this.callback
    }
    disconnect() {
      sweep = undefined
    }
  }
  class Image extends EventTarget {
    complete = false
    isConnected = true
    src = '/api/assets/' + id
    removeAttribute(name) {
      assert.equal(name, 'src')
      this.src = ''
    }
  }
  const [preview, inline, loaded, failed] = Array.from({ length: 4 }, () => new Image())
  for (const image of [preview, inline, loaded, failed]) app.watchImage(image)
  loaded.complete = true
  loaded.dispatchEvent(new Event('load'))
  failed.dispatchEvent(new Event('error'))
  app.releaseMediaIn({ contains: (node) => node === preview })
  assert.equal(preview.src, '')
  assert.ok(inline.src)
  inline.isConnected = false
  sweep()
  inline.isConnected = true
  await Promise.resolve()
  assert.ok(inline.src)
  inline.isConnected = false
  sweep()
  await Promise.resolve()
  assert.equal(inline.src, '')
  assert.ok(loaded.src && failed.src)
  assert.equal(sweep, undefined)
  for (const image of [preview, inline, loaded, failed])
    for (const type of ['load', 'error']) assert.equal(getEventListeners(image, type).length, 0)
})

test('manual preload delegates body reads to the controlling worker without opt-in header and validates metadata', async () => {
  const getHeaders = []
  const beforeHeaders = Promise.withResolvers()
  let mode = 'ok'
  let cancelled = 0
  const started = Promise.withResolvers()
  const h = await tab({
    fetch(_url, init, db) {
      const head = {
        'X-Boundless-Cache-Scope': db.lease.scope,
        'X-Boundless-Access': '7',
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
        ETag: '"v1"',
      }
      if (init.method === 'HEAD') return new Response(null, { headers: head })
      getHeaders.push(new Headers(init.headers))
      if (mode === 'opening') {
        beforeHeaders.resolve()
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      }
      const swHeaders = {
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Boundless-Media-Stream': '1',
        ETag: mode === 'etag' ? '"v2"' : '"v1"',
      }
      if (mode === 'denied') return new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } })
      if (mode === 'stall') {
        const body = new ReadableStream(
          {
            pull() {
              started.resolve()
              return new Promise(() => {})
            },
            cancel() {
              cancelled++
            },
          },
          { highWaterMark: 0 },
        )
        return new Response(body, { status: 200, headers: swHeaders })
      }
      return new Response(Uint8Array.of(1, 2, 3, 4), { status: 200, headers: swHeaders })
    },
  })
  await h.open()
  const progress = []
  await h.control.save('a', new AbortController().signal, (n, t) => progress.push([n, t]))
  assert.deepEqual(h.calls, ['HEAD', 'GET'])
  assert.equal(getHeaders[0].has('X-Boundless-Asset-Cache'), false)
  assert.equal(getHeaders[0].has('If-Range'), false)
  assert.equal(h.db.puts, 0)
  assert.equal(h.db.pins, 1)
  assert.deepEqual(progress, [
    [0, 4],
    [4, 4],
  ])

  mode = 'etag'
  await assert.rejects(h.save())
  assert.equal(h.db.pins, 1)

  mode = 'denied'
  await assert.rejects(h.save())
  assert.equal(h.db.pins, 1)

  mode = 'stall'
  const abort = new AbortController()
  const pending = h.control.save('a', abort.signal, () => {})
  await started.promise
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(cancelled, 1)

  const service = h.context.navigator.serviceWorker
  const posted = []
  service.controller.postMessage = (message) => posted.push(message)
  mode = 'opening'
  const current = new AbortController()
  const opening = h.control.save('a', current.signal, () => {})
  await beforeHeaders.promise
  const attempts = getHeaders.map((headers) => headers.get('X-Boundless-Preload-Id'))
  assert.ok(attempts.every(Boolean))
  assert.equal(new Set(attempts).size, attempts.length)
  current.abort()
  await assert.rejects(opening, { name: 'AbortError' })
  assert.deepEqual(
    posted.map((m) => [m.type, m.token]),
    [['bn-media:cancel-preload', attempts.at(-1)]],
  )
  // A delayed handshake from a request cancelled before the worker woke up.
  const replies = []
  service.dispatchEvent(
    Object.assign(new Event('message'), {
      source: service.controller,
      data: { type: 'bn-media:lease', preload: attempts.at(-1) },
      ports: [{ postMessage: (data) => replies.push(data), close() {} }],
    }),
  )
  assert.deepEqual(replies, [null])

  const uncontrolled = await tab({ controller: null })
  await uncontrolled.open()
  await uncontrolled.save()
  assert.deepEqual(uncontrolled.calls, ['HEAD', 'GET'])
  assert.equal(uncontrolled.db.puts, 1)
  assert.equal(uncontrolled.db.pins, 1)
})

test('manual preload verifies every file via HEAD before fetching any body', async () => {
  const id2 = 'b'.repeat(64)
  const seen = []
  const h = await tab({
    anyUrl: true,
    fetch(url, init, db) {
      const asset = url.slice(-64)
      seen.push([init.method, asset])
      if (asset === id2 && init.method === 'HEAD') return new Response(null, { status: 404 })
      const head = {
        'X-Boundless-Cache-Scope': db.lease.scope,
        'X-Boundless-Access': '7',
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
        ETag: '"v1"',
      }
      return init.method === 'HEAD'
        ? new Response(null, { headers: head })
        : new Response(Uint8Array.of(1, 2, 3, 4), {
            status: 200,
            headers: {
              'Content-Length': '4',
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
              'X-Boundless-Media-Stream': '1',
              ETag: '"v1"',
            },
          })
    },
  })
  h.S.doc.pages.a.blocks.push({ type: 'file', media: { asset: id2 } })
  await h.open()
  await assert.rejects(h.save())
  assert.deepEqual(seen, [
    ['HEAD', id],
    ['HEAD', id2],
  ])
  assert.equal(h.db.pins, 0)
  assert.equal(h.db.removes, 1)
})

test('pagehide cancels only the outgoing manual preload before its last chunk can pin the page', async (t) => {
  const started = Promise.withResolvers()
  let stream,
    cancelled = false
  const h = await tab({
    fetch(_url, init, db) {
      const headers = { 'Content-Length': '4', 'Accept-Ranges': 'bytes', ETag: '"v1"' }
      if (init.method === 'HEAD') {
        return new Response(null, {
          headers: { ...headers, 'X-Boundless-Access': '7', 'X-Boundless-Cache-Scope': db.lease.scope },
        })
      }
      const body = new ReadableStream(
        {
          pull(controller) {
            stream = controller
            started.resolve()
            return new Promise(() => {})
          },
          cancel() {
            cancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      return new Response(body, { headers: { ...headers, 'X-Boundless-Media-Stream': '1' } })
    },
  })
  t.after(h.app.stop)
  await h.open()
  const task = h.save()
  await started.promise
  h.context.dispatchEvent(new Event('pagehide'))
  if (!cancelled) {
    stream.enqueue(Uint8Array.of(1, 2, 3, 4))
    stream.close()
  }
  const outcome = await task.then(
    () => 'completed',
    (error) => error.name,
  )
  assert.deepEqual([outcome, cancelled, h.db.pins], ['AbortError', true, 0])
  assert.deepEqual((await h.app.workerLease()).lease, h.db.lease)
})

test(
  'source cleanup covers pending first ranges, nested trash and other visible references',
  { timeout: 5000 },
  async (t) => {
    const sent = [],
      fences = []
    const stopped = Promise.withResolvers()
    const h = await tab({
      fetch() {
        throw Error('cleanup should not fetch anything')
      },
      onMessage(msg) {
        if (msg.type !== 'bn-media:cancel' || !msg.id) return
        sent.push(msg.id)
        if (sent.length === 2) stopped.resolve()
      },
    })
    t.after(h.app.stop)
    await h.open()
    const shared = 'b'.repeat(64)
    const nested = 'c'.repeat(64)
    const file = (asset) => ({ type: 'file', media: { asset } })
    const previous = { id: 'a', blocks: [file(id), file(shared)] }
    const folder = { id: 'folder', blocks: [] }
    // The surviving reference is intentionally encountered before its
    // counterpart in a trashed descendant. No part has committed yet.
    h.S.base = {
      pages: {
        a: { id: 'a', blocks: [] },
        b: { id: 'b', blocks: [file(shared)] },
        folder: { ...folder, trash: 1 },
        child: { id: 'child', parent: 'folder', blocks: [file(nested), file(shared)] },
      },
    }
    h.S.rev = 12
    h.S.doc = structuredClone(h.S.base)
    h.app.repository.retain = async (lease, keep, observed, source) => {
      fences.push([lease.generation, [...keep], [...observed].sort(), source.revision, source.current()])
    }
    h.app.reviewChanges([previous, folder])
    await stopped.promise
    assert.deepEqual(fences, [[h.db.lease.generation, [shared], [id, shared, nested].sort(), 12, true]])
    assert.deepEqual(sent.sort(), [id, nested].sort())
  },
)
