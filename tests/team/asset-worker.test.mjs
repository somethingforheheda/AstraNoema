import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Exercise the real worker, HTTP verifier and byte pump together. Replace only
// the two external data sources, IndexedDB and the browser's network transport.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../../workers/asset-worker.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  plugins: [
    {
      name: 'memory-store',
      setup(builder) {
        builder.onLoad({ filter: /asset-db\.ts$/ }, () => ({
          contents: 'export function createAssetRepository() { return globalThis.repo }',
        }))
      },
    },
  ],
})
const worker = new Script(bundle.outputFiles[0].text, { filename: 'asset-worker.js' })
const location = new URL('https://asset.invalid/')
const id = 'c'.repeat(64)
const lease = { scope: 'a'.repeat(64), generation: 'local', access: 7 }
const headers = {
  'X-Boundless-Cache-Scope': lease.scope,
  'X-Boundless-Access': String(lease.access),
  ETag: '"example"',
  'Accept-Ranges': 'bytes',
  'Content-Length': '8',
  'Content-Type': 'video/webm',
  'Cache-Control': 'private, no-cache',
}

function setup({ head = () => new Response(null, { headers }), get, read, handshake, online }) {
  let connected = true
  let current = lease
  const calls = []
  const handlers = {}
  const client = {
    id: 'window',
    type: 'window',
    url: location.href,
    postMessage(message, [port]) {
      assert.equal(message.type, 'bn-media:lease')
      if (handshake)
        return handshake(port, () => {
          connected = false
        })
      port.postMessage({ lease: current, budget: 1024 })
      port.close()
    },
  }
  const self = {
    location,
    clients: {
      async get() {
        return connected ? client : undefined
      },
    },
    addEventListener(type, listener) {
      handlers[type] = listener
    },
  }
  let lookups = 0
  const repo = {
    async current() {
      lookups++
      return current
    },
    async read(_lease, _file, start, end, touch) {
      calls.push('read ' + start)
      return read ? read(start, end, touch) : { hit: false, end }
    },
    async put() {
      calls.push('put')
      return true
    },
    async remove(_lease, asset) {
      calls.push('remove ' + asset)
    },
  }
  async function fetch(url, init) {
    if (url instanceof Request) {
      calls.push('passthrough')
      return online ? online(url, init) : new Response('online')
    }
    if (init.method === 'HEAD') {
      calls.push('HEAD')
      return head(init, client)
    }
    calls.push('GET ' + init.headers.get('Range'))
    return get(init)
  }
  worker.runInNewContext({
    self,
    location,
    repo,
    fetch,
    URL,
    Headers,
    Response,
    Request,
    MessageChannel,
    AbortController,
    DOMException,
    Uint8Array,
    ReadableStream,
    queueMicrotask,
    setTimeout,
    clearTimeout,
  })
  function start(
    next = lease,
    { range = 'bytes=0-99', clientId = client.id, signal, destination = '', preload = false } = {},
  ) {
    current = next
    let response
    const request = new Request(location.origin + '/api/assets/' + id, {
      signal,
      headers: {
        ...(range === null ? {} : { Range: range }),
        ...(preload ? { 'X-Boundless-Preload': '1' } : {}),
        ...(typeof preload === 'string' ? { 'X-Boundless-Preload-Id': preload } : {}),
      },
    })
    Object.defineProperty(request, 'destination', { value: destination })
    handlers.fetch({
      clientId,
      request,
      respondWith(pending) {
        response = pending
      },
    })
    return response
  }
  function cancel(data, source = client.id) {
    handlers.message({ data: { type: 'bn-media:cancel', ...data }, source: { ...client, id: source } })
  }
  // Each browser read must get a live lease before entering the HEAD gate.
  async function entered(count = 2) {
    const until = performance.now() + 3000
    const target = lookups + count
    while (lookups < target) {
      assert.ok(performance.now() < until, 'worker did not finish the lease handshakes')
      await new Promise((done) => setImmediate(done))
    }
  }
  return { calls, start, cancel, entered }
}

async function request(options) {
  const { calls, start } = setup(options)
  return { calls, response: await start() }
}

test('a window gone at handshake timeout cannot start a second transfer after reload', async () => {
  const stale = await request({
    handshake(port, disappear) {
      disappear()
      port.close()
    },
  })
  assert.equal(stale.response.type, 'error')
  assert.deepEqual(stale.calls, [])
  const live = await request({
    handshake(port) {
      port.postMessage(null)
      port.close()
    },
  })
  assert.equal(await live.response.text(), 'online')
  assert.deepEqual(live.calls, ['passthrough'])
})

test('preload distinguishes worker bytes from a legacy passthrough without a second full GET', async () => {
  const intent = { range: null, preload: true }
  const hit = setup({ read: () => ({ hit: true, bytes: new Uint8Array(8) }) })
  const served = await hit.start(lease, intent)
  assert.equal(served.status, 200)
  assert.equal(served.headers.get('X-Boundless-Media-Stream'), '1')
  assert.equal(served.headers.get('X-Boundless-Cache-Scope'), null)
  assert.equal((await served.arrayBuffer()).byteLength, 8)
  assert.deepEqual(hit.calls, ['HEAD', 'read 0'])
  const old = setup({ head: () => new Response(null, { headers: { 'Cache-Control': 'no-store' } }) })
  assert.equal((await old.start(lease, intent)).status, 204)
  assert.deepEqual(old.calls, ['HEAD'])
  const noLease = setup({
    handshake(port) {
      port.postMessage(null)
      port.close()
    },
  })
  assert.equal((await noLease.start(lease, intent)).status, 204)
  assert.deepEqual(noLease.calls, [])
  const denied = setup({ head: () => new Response(null, { status: 403 }) })
  assert.equal((await denied.start(lease, intent)).status, 403)
  assert.deepEqual(denied.calls, ['HEAD', 'remove ' + id])
  const newer = setup({
    head: () =>
      new Response(null, { headers: { ...headers, ETag: '"bn-' + id + '"', 'X-Boundless-Access': '8' } }),
  })
  assert.equal((await newer.start(lease, intent)).status, 409)
  assert.deepEqual(newer.calls, ['HEAD'])
})

test('a newer access epoch may re-read from the server only for the same verified owner and resource', async () => {
  for (const [changes, same] of [
    [{}, true],
    [{ 'X-Boundless-Cache-Scope': 'd'.repeat(64) }, false],
    [{ 'X-Boundless-Access': '6' }, false],
    [{ ETag: '"wrong"' }, false],
    [{ 'X-Boundless-Access': '08' }, false],
    [{ 'Content-Encoding': 'gzip' }, false],
    [{ 'Content-Range': 'bytes 0-7/8' }, false],
  ]) {
    const fresh = { ...headers, ETag: '"bn-' + id + '"', 'X-Boundless-Access': '8', ...changes }
    const f = await request({ head: () => new Response(null, { headers: fresh }) })
    assert.equal(f.response.status, same ? 200 : 403)
    assert.equal(await f.response.text(), same ? 'online' : '')
    assert.deepEqual(f.calls, ['HEAD', same ? 'passthrough' : 'remove ' + id])
  }
})

test('an old tab cannot evict a pin before the updated lease reauthorizes the same asset', async () => {
  const fresh = { ...headers, ETag: '"bn-' + id + '"', 'X-Boundless-Access': '8' }
  let status = 200
  const f = setup({
    head: () => new Response(null, { status, headers: fresh }),
    read: () => ({ hit: true, bytes: new Uint8Array(8).fill(42) }),
  })
  assert.equal(await (await f.start()).text(), 'online')
  assert.deepEqual(f.calls, ['HEAD', 'passthrough'])
  const updated = { ...lease, access: 8, generation: 'renewed' }
  assert.deepEqual(new Uint8Array(await (await f.start(updated)).arrayBuffer()), new Uint8Array(8).fill(42))
  assert.deepEqual(f.calls.slice(2), ['HEAD', 'read 0'])
  for (status of [401, 403, 404, 410]) {
    assert.equal((await f.start(updated)).status, status)
    assert.deepEqual(f.calls.slice(-2), ['HEAD', 'remove ' + id])
  }
})

test('a fresh online GET must still honor late denial and the same workspace window', async () => {
  const fresh = { ...headers, ETag: '"bn-' + id + '"', 'X-Boundless-Access': '8' }
  for (const status of [401, 403, 404, 410, 503]) {
    const f = await request({
      head: () => new Response(null, { headers: fresh }),
      online: () => new Response(null, { status }),
    })
    assert.equal(f.response.status, status)
    assert.deepEqual(f.calls, ['HEAD', 'passthrough', ...(status === 503 ? [] : ['remove ' + id])])
  }
  const moved = await request({
    head(_init, client) {
      client.url = location.origin + '/s/anonymous/'
      return new Response(null, { headers: fresh })
    },
  })
  assert.equal(moved.response.type, 'error')
  assert.deepEqual(moved.calls, ['HEAD'])
})

test('access may advance between HEAD and GET only for a verified matching range', async () => {
  const old = { ...headers, ETag: '"bn-' + id + '"' }
  for (const changes of [{}, { ETag: '"other"' }, { 'Content-Range': 'bytes 0-7/9' }, { 'Content-Length': '7' }]) {
    const fresh = { ...old, 'X-Boundless-Access': '8', 'Content-Range': 'bytes 0-7/8', ...changes }
    const f = await request({
      head: () => new Response(null, { headers: old }),
      get: () => new Response(new Uint8Array(8), { status: 206, headers: fresh }),
    })
    const same = !Object.keys(changes).length
    assert.equal(await f.response.text(), same ? 'online' : '')
    assert.equal(f.response.status, same ? 200 : 403)
    assert.deepEqual(f.calls, ['HEAD', 'read 0', 'GET bytes=0-7', same ? 'passthrough' : 'remove ' + id])
  }
})

test('a newer authorized range after the first cached bytes stops the old stream without splicing or removing them', async () => {
  const old = { ...headers, ETag: '"bn-' + id + '"' }
  const fresh = { ...old, 'X-Boundless-Access': '8', 'Content-Range': 'bytes 2-7/8', 'Content-Length': '6' }
  const f = await request({
    head: () => new Response(null, { headers: old }),
    read: (start, end) => (start ? { hit: false, end } : { hit: true, bytes: Uint8Array.of(1, 2) }),
    get: () => new Response(new Uint8Array(6), { status: 206, headers: fresh }),
  })
  const reader = f.response.body.getReader()
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1, 2))
  await assert.rejects(reader.read())
  assert.deepEqual(f.calls, ['HEAD', 'read 0', 'read 2', 'GET bytes=2-7'])
})

test('only legacy no-store HEAD without either identity header can bypass verification', async () => {
  const legacy = { 'Cache-Control': 'private, no-store' }
  const old = await request({ head: () => new Response(null, { headers: legacy }) })
  assert.equal(await old.response.text(), 'online')
  assert.deepEqual(old.calls, ['HEAD', 'passthrough'])
  const broken = await request({
    head: () =>
      new Response(null, {
        headers: { ...legacy, 'X-Boundless-Cache-Scope': lease.scope },
      }),
  })
  assert.equal(broken.response.status, 403)
  assert.deepEqual(broken.calls, ['HEAD', 'remove ' + id])
})

test('a malformed first 206 or failed GET never triggers an unchecked retry', async () => {
  for (const [status, expected] of [
    [206, 0],
    [403, 403],
    [503, 503],
  ]) {
    const { response, calls } = await request({
      get: () => new Response(null, { status, headers: { ...headers, 'Content-Range': 'bytes 1-7/8' } }),
    })
    assert.equal(response.status, expected)
    assert.deepEqual(calls, ['HEAD', 'read 0', 'GET bytes=0-7', ...(status === 403 ? ['remove ' + id] : [])])
  }
})

test('zero budget revalidates the hit and streams only the gap without updating LRU or saving bytes', async () => {
  const touches = []
  const { response, calls } = await request({
    handshake(port) {
      port.postMessage({ lease, budget: 0 })
      port.close()
    },
    read(start, end, touch) {
      touches.push(touch)
      return start ? { hit: false, end } : { hit: true, bytes: Uint8Array.of(1, 2) }
    },
    get: () =>
      new Response(Uint8Array.of(3, 4, 5, 6, 7, 8), {
        status: 206,
        headers: { ...headers, 'Content-Range': 'bytes 2-7/8', 'Content-Length': '6' },
      }),
  })
  assert.equal(response.status, 206)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))
  assert.deepEqual(calls, ['HEAD', 'read 0', 'read 2', 'GET bytes=2-7'])
  assert.deepEqual(touches, [false, false])
})

test('a short 206 stops delivery at the last complete piece and never splices in a cached tail', async () => {
  const { response, calls } = await request({
    read(start) {
      if (start === 0) return { hit: true, bytes: Uint8Array.of(1, 2) }
      if (start === 2) return { hit: false, end: 5 }
      return { hit: true, bytes: Uint8Array.of(6, 7, 8) }
    },
    get: () =>
      new Response(Uint8Array.of(3, 4), {
        status: 206,
        headers: { ...headers, 'Content-Range': 'bytes 2-4/8', 'Content-Length': '3' },
      }),
  })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('Content-Range'), 'bytes 0-7/8')
  const reader = response.body.getReader()
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1, 2))
  await assert.rejects(reader.read(), { name: 'AssetResponseError', status: 206 })
  assert.deepEqual(calls, ['HEAD', 'read 0', 'read 2', 'GET bytes=2-4'])
})

function pendingBody(head) {
  let deliver
  const fixture = setup({
    head,
    get() {
      const stream = new ReadableStream({
        start(controller) {
          deliver = () => {
            controller.enqueue(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))
            controller.close()
          }
        },
      })
      return new Response(stream, {
        status: 206,
        headers: { ...headers, 'Content-Range': 'bytes 0-7/8' },
      })
    },
  })
  return { ...fixture, finish: () => deliver() }
}

test('a late denial aborts only the retired lease, never its replacement on the same asset', async () => {
  const sent = Promise.withResolvers(),
    oldHead = Promise.withResolvers()
  let first = true
  const f = pendingBody(() => {
    if (!first) return new Response(null, { headers })
    first = false
    sent.resolve()
    return oldHead.promise
  })
  const old = f.start({ ...lease, generation: 'retired' })
  await sent.promise
  const response = await f.start()
  assert.equal(response.status, 206)
  oldHead.resolve(new Response(null, { status: 403 }))
  assert.equal((await old).status, 403)
  f.finish()
  assert.equal((await response.arrayBuffer()).byteLength, 8)
  assert.deepEqual(f.calls, ['HEAD', 'HEAD', 'read 0', 'GET bytes=0-7', 'remove ' + id, 'put'])
})

test('retiring a media preload leaves a simultaneous direct transfer of the same file intact', async () => {
  const f = pendingBody()
  const direct = await f.start()
  const media = await f.start(lease, { destination: 'video' })
  f.cancel({ id, mediaOnly: true }, 'other-tab')
  f.cancel({ id, mediaOnly: true })
  await assert.rejects(media.arrayBuffer(), { name: 'AbortError' })
  f.finish()
  assert.equal((await direct.arrayBuffer()).byteLength, 8)
  assert.equal(f.calls.filter((call) => call.startsWith('GET ')).length, 1)
})

test('targeted cancellations check lease identity and keep legacy commands local to the sender', async () => {
  const f = pendingBody()
  const response = await f.start()
  const target = { scope: lease.scope, id }
  f.cancel({ ...target, lease: { ...lease, generation: 'retired' } })
  f.cancel({ ...target, lease: { ...lease, access: lease.access - 1 } })
  f.cancel({ ...target, lease: { ...lease, generation: '' } })
  f.cancel(target, 'older-tab')
  f.finish()
  assert.equal((await response.arrayBuffer()).byteLength, 8)
  for (const [message, sender] of [
    [target, 'window'],
    [{ ...target, lease }, 'other-tab'],
    [{}, 'other-tab'],
  ]) {
    const active = await f.start()
    f.cancel(message, sender)
    await assert.rejects(active.arrayBuffer(), { name: 'AbortError' })
  }
})

test('worker coalesces simultaneous same-lease HEADs with isolated headers, independent cancel and no post-settlement reuse', async () => {
  const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
  let headGate = Promise.withResolvers()
  const headSignals = []
  const f = setup({
    head(init) {
      headSignals.push(init.signal)
      return headGate.promise
    },
    read(start, end) {
      return { hit: true, bytes: bytes.slice(start, end) }
    },
  })
  // Two concurrent range reads on the same lease coalesce into 1 HEAD with independent headers.
  const r1 = f.start(lease, { range: 'bytes=0-3' })
  const r2 = f.start(lease, { range: 'bytes=4-7' })
  await f.entered()
  assert.deepEqual(f.calls, ['HEAD'])
  headGate.resolve(new Response(null, { headers }))
  const [res1, res2] = await Promise.all([r1, r2])
  assert.equal(res1.status, 206)
  assert.equal(res1.headers.get('Content-Range'), 'bytes 0-3/8')
  assert.equal(res1.headers.get('Content-Length'), '4')
  assert.deepEqual(new Uint8Array(await res1.arrayBuffer()), Uint8Array.of(1, 2, 3, 4))
  assert.equal(res2.status, 206)
  assert.equal(res2.headers.get('Content-Range'), 'bytes 4-7/8')
  assert.equal(res2.headers.get('Content-Length'), '4')
  assert.deepEqual(new Uint8Array(await res2.arrayBuffer()), Uint8Array.of(5, 6, 7, 8))

  // A sequential visit immediately after settlement MUST send a brand-new HEAD.
  headGate = Promise.withResolvers()
  const r3 = f.start(lease, { range: null })
  await f.entered(1)
  assert.equal(f.calls.filter((c) => c === 'HEAD').length, 2)
  headGate.resolve(new Response(null, { headers }))
  const res3 = await r3
  assert.equal(res3.status, 200)
  assert.equal(res3.headers.get('Content-Length'), '8')
  assert.deepEqual(new Uint8Array(await res3.arrayBuffer()), bytes)

  // Partial cancel keeps the shared HEAD alive for the survivor; cancelling both aborts upstream HEAD.
  headGate = Promise.withResolvers()
  const c1 = new AbortController(),
    c2 = new AbortController()
  const p1 = f.start(lease, { range: 'bytes=0-3', signal: c1.signal })
  const p2 = f.start(lease, { range: 'bytes=4-7', signal: c2.signal })
  await f.entered()
  assert.equal(headSignals.length, 3)
  c1.abort()
  assert.equal((await p1).status, 0)
  assert.equal(headSignals[2].aborted, false)
  headGate.resolve(new Response(null, { headers }))
  assert.equal((await p2).status, 206)

  headGate = Promise.withResolvers()
  const c3 = new AbortController(),
    c4 = new AbortController()
  const p3 = f.start(lease, { range: 'bytes=0-3', signal: c3.signal })
  const p4 = f.start(lease, { range: 'bytes=4-7', signal: c4.signal })
  await f.entered()
  assert.equal(headSignals.length, 4)
  c3.abort()
  assert.equal(headSignals[3].aborted, false)
  c4.abort()
  assert.equal(headSignals[3].aborted, true)
  assert.equal((await p3).status, 0)
  assert.equal((await p4).status, 0)
})

test('worker coalesced HEAD preserves legacy no-store fallback and 404 denial for all concurrent callers', async () => {
  let headGate = Promise.withResolvers()
  const legacy = { 'Cache-Control': 'private, no-store' }
  const f = setup({
    head: () => headGate.promise,
  })
  const l1 = f.start()
  const l2 = f.start()
  await f.entered()
  assert.deepEqual(f.calls, ['HEAD'])
  headGate.resolve(new Response(null, { headers: legacy }))
  const [lr1, lr2] = await Promise.all([l1, l2])
  assert.equal(await lr1.text(), 'online')
  assert.equal(await lr2.text(), 'online')
  assert.deepEqual(f.calls, ['HEAD', 'passthrough', 'passthrough'])

  headGate = Promise.withResolvers()
  const d1 = f.start()
  const d2 = f.start()
  await f.entered()
  assert.equal(f.calls.filter((c) => c === 'HEAD').length, 2)
  headGate.resolve(new Response(null, { status: 404 }))
  const [dr1, dr2] = await Promise.all([d1, d2])
  assert.equal(dr1.status, 404)
  assert.equal(dr2.status, 404)
  assert.ok(f.calls.includes('remove ' + id))
})

test('a delayed preload cancellation is scoped to the originating window and attempt', async () => {
  const gate = Promise.withResolvers()
  const f = setup({
    head(init) {
      assert.equal(init.headers.has('X-Boundless-Preload-Id'), false)
      return gate.promise
    },
    get(init) {
      assert.equal(init.headers.has('X-Boundless-Preload-Id'), false)
      return new Response(new Uint8Array(8), {
        status: 206,
        headers: { ...headers, 'Content-Range': 'bytes 0-7/8' },
      })
    },
  })
  const cancel = { type: 'bn-media:cancel-preload', token: 'first' }
  const old = f.start(lease, { preload: 'first' })
  const retry = f.start(lease, { preload: 'next' })
  const other = f.start(lease, { preload: 'first', clientId: 'other-window' })
  const direct = f.start()
  await f.entered(4)
  f.cancel(cancel)
  assert.equal((await old).type, 'error')
  f.cancel(cancel)
  gate.resolve(new Response(null, { headers }))
  for (const response of await Promise.all([retry, other, direct]))
    assert.equal((await response.arrayBuffer()).byteLength, 8)
  assert.equal(f.calls.filter((call) => call === 'HEAD').length, 1)
  assert.equal(f.calls.filter((call) => call.startsWith('GET ')).length, 1)
})

for (const phase of ['HEAD', 'GET']) {
  test('cancelling a sole preload while waiting for ' + phase + ' headers stops its transport', async () => {
    const started = Promise.withResolvers()
    const pending = Promise.withResolvers()
    const wait = ({ signal }) => {
      started.resolve(signal)
      return pending.promise
    }
    const f = setup(phase === 'HEAD' ? { head: wait } : { get: wait })
    const request = f.start(lease, { preload: 'one' })
    const signal = await started.promise
    f.cancel({ type: 'bn-media:cancel-preload', token: 'one' })
    assert.ok(signal.aborted)
    pending.resolve(new Response(null, { headers }))
    assert.equal((await request).type, 'error')
    assert.deepEqual(f.calls, phase === 'HEAD' ? ['HEAD'] : ['HEAD', 'read 0', 'GET bytes=0-7'])
  })
}

test('a tab removed during preload authorization may lose its final cancellation message', async () => {
  const gate = Promise.withResolvers()
  let disappear
  const f = setup({
    handshake(port, close) {
      disappear = close
      port.postMessage({ lease, budget: 1024 })
      port.close()
    },
    head: () => gate.promise,
  })
  const request = f.start(lease, { preload: 'reload' })
  await f.entered(1)
  disappear()
  gate.resolve(new Response(null, { headers }))
  assert.equal((await request).type, 'error')
  assert.deepEqual(f.calls, ['HEAD'])
})
