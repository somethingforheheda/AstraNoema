import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { getEventListeners } from 'node:events'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: "export * from './asset-http.ts'; export { PART_SIZE } from './asset-contract.ts'",
    resolveDir: fileURLToPath(new URL('../../client/', import.meta.url)),
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { verifiedAsset, createAssetVerifier, assetId, parseAssetRange, AssetResponseError, PART_SIZE } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const origin = 'https://asset-http.test'
const original = Object.getOwnPropertyDescriptor(globalThis, 'location')
before(() => Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(origin) }))
after(() => {
  if (original) Object.defineProperty(globalThis, 'location', original)
  else delete globalThis.location
})
const id = 'a'.repeat(64),
  url = origin + '/w/synthetic-space/api/assets/' + id
const scope = 'b'.repeat(64),
  lease = { scope, access: 7, generation: 'test' }
const etag = '"immutable-version-1"'
const signal = () => new AbortController().signal
const check =
  (status, denied = false) =>
  (error) =>
    error instanceof AssetResponseError && error.status === status && error.denied === denied

function reply(status, changes = {}, body = null) {
  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Content-Length': '100',
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'X-Boundless-Cache-Scope': scope,
    'X-Boundless-Access': '7',
    'Cache-Control': 'private, no-cache, must-revalidate',
  })
  if (status === 206) {
    headers.set('Content-Length', '4')
    headers.set('Content-Range', 'bytes 4-7/100')
  }
  for (const [k, v] of Object.entries(changes)) v === null ? headers.delete(k) : headers.set(k, v)
  return new Response(body, { status, headers })
}

// No speculative reads: a single pull here means the adapter touched the body.
function source(...chunks) {
  const counts = { pulls: 0, cancelled: 0 }
  const body = new ReadableStream(
    {
      pull(controller) {
        counts.pulls++
        if (chunks.length) controller.enqueue(new Uint8Array(chunks.shift()))
        else controller.close()
      },
      cancel() {
        counts.cancelled++
      },
    },
    { highWaterMark: 0 },
  )
  return { body, counts }
}

test('only same-origin protected member paths reach fetch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply(200))
  assert.equal(assetId(url), id)
  assert.equal(assetId('/api/assets/' + id), id)
  for (const raw of [
    'https://elsewhere.test/api/assets/' + id,
    'https://user@asset-http.test/api/assets/' + id,
    '/s/public/api/assets/' + id,
    '/w/ws/s/public/api/assets/' + id,
    '/api/assets/' + id.slice(1),
    '/api/assets/' + id.toUpperCase(),
    url + '/more',
    url + '?download',
    url + '#player',
    'blob:' + url,
  ]) {
    assert.equal(assetId(raw), undefined)
    await assert.rejects(verifiedAsset(raw, lease, signal()), check(0))
  }
  for (const bad of [
    { ...lease, access: -1 },
    { ...lease, scope: 'invalid' },
  ])
    await assert.rejects(verifiedAsset(url, bad, signal()), check(0, true))
  assert.equal(fetch.mock.callCount(), 0)
})

test('single byte ranges are half-open internally and clamp oversized ends and suffixes', () => {
  assert.deepEqual(parseAssetRange(null, 10), { start: 0, end: 10, status: 200 })
  for (const [raw, start, end] of [
    ['bytes=0-0', 0, 1],
    ['bytes=6-', 6, 10],
    ['bytes=-4', 6, 10],
    ['bytes=-100', 0, 10],
    ['bytes=9-90', 9, 10],
    ['Bytes=01-004', 1, 5],
    ['bytes=0-9', 0, 10],
  ])
    assert.deepEqual(parseAssetRange(raw, 10), { start, end, status: 206 })
  const large = 2 ** 35
  assert.deepEqual(parseAssetRange('bytes=-7', large), { start: large - 7, end: large, status: 206 })
  for (const raw of [
    '',
    'bytes=',
    'bytes=-',
    'bytes=-0',
    'bytes=4-1',
    'bytes=10-',
    'bytes=1-2,4-5',
    'bytes=1.5-3',
    'items=0-1',
    'bytes=1e3-',
    'bytes=0-9007199254740992',
    'bytes=0-8\nX: a',
  ])
    assert.equal(parseAssetRange(raw, 10), null)
  for (const size of [0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(parseAssetRange(null, size), null)
})

test('verified metadata and exact bytes use independent signals and do not forward identity or cookies', async (t) => {
  const head = new AbortController(),
    part = signal(),
    copy = { ...lease }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push(init.method)
    assert.equal(input, url)
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    assert.equal(init.referrerPolicy, 'no-referrer')
    const headers = Object.fromEntries(new Headers(init.headers))
    const optIn = { 'x-boundless-asset-cache': '1' }
    if (init.method === 'HEAD') {
      assert.equal(init.signal, head.signal)
      assert.deepEqual(headers, optIn)
      return reply(200, { 'Content-Disposition': 'attachment', 'Set-Cookie': 'unused', 'X-Actor': 'unused' })
    }
    assert.equal(init.signal, part)
    assert.deepEqual(headers, { ...optIn, range: 'bytes=4-7', 'if-range': etag })
    return reply(206, { 'Content-Encoding': 'identity' }, source([4], [5, 6], [7]).body)
  })
  const asset = await verifiedAsset(url, copy, head.signal)
  assert.deepEqual(asset.file, { id, etag, size: 100, kind: 'video' })
  assert.equal(asset.headers.get('Content-Disposition'), 'attachment')
  for (const key of ['Set-Cookie', 'X-Boundless-Cache-Scope', 'X-Boundless-Access', 'X-Actor'])
    assert.equal(asset.headers.has(key), false)
  head.abort()
  copy.scope = 'x'
  asset.headers.set('ETag', '"other"')
  asset.file.size = 1
  assert.deepEqual(await asset.fetchPart(4, 8, part), new Uint8Array([4, 5, 6, 7]))
  assert.equal(getEventListeners(part, 'abort').length, 0)
  assert.deepEqual(calls, ['HEAD', 'GET'])
})

test('HEAD requires a full 200 with strong validator, safe size, usable encoding and protected identity', async (t) => {
  let response
  t.mock.method(globalThis, 'fetch', async () => response)
  const read = () => verifiedAsset(url, lease, signal())
  for (const status of [204, 206, 304, 401, 403, 404, 410, 416, 503]) {
    response = reply(status)
    await assert.rejects(read(), check(status, [401, 403, 404, 410].includes(status)))
  }
  for (const changes of [
    { ETag: 'W/"weak"' },
    { ETag: null },
    { ETag: '"one", "two"' },
    { ETag: 'bare' },
    { 'Content-Length': null },
    { 'Content-Length': '0' },
    { 'Content-Length': '1e4' },
    { 'Content-Length': '9007199254740992' },
    { 'Content-Encoding': 'gzip' },
    { 'Accept-Ranges': 'none' },
    { 'Cache-Control': 'private, no-store' },
    { 'Content-Range': 'bytes 0-99/100' },
  ]) {
    response = reply(200, changes)
    await assert.rejects(read(), check(200))
  }
  for (const changes of [
    { 'X-Boundless-Access': null },
    { 'X-Boundless-Access': '8' },
    { 'X-Boundless-Cache-Scope': null },
    { 'X-Boundless-Cache-Scope': 'c'.repeat(64) },
  ]) {
    response = reply(200, changes)
    await assert.rejects(read(), check(200, true))
  }
  for (const [mime, kind] of [
    ['audio/ogg', 'audio'],
    ['Image/PNG; charset=binary', 'image'],
    ['application/pdf', 'file'],
  ]) {
    response = reply(200, { 'Content-Type': mime })
    assert.equal((await read()).file.kind, kind)
  }
})

test('unsupported full videos, revoked users and stale validators cancel immediately with zero body pulls', async (t) => {
  let response = reply(200)
  t.mock.method(globalThis, 'fetch', async () => response)
  const { fetchPart } = await verifiedAsset(url, lease, signal())
  for (const [status, changes, denied] of [
    [200, { 'Content-Length': String(2 ** 34) }, false],
    [200, { ETag: '"new"' }, true],
    [401, {}, true],
    [403, {}, true],
    [404, {}, true],
    [410, {}, true],
    [416, {}, false],
    [503, {}, false],
    [206, { 'X-Boundless-Access': '9' }, true],
    [206, { 'X-Boundless-Cache-Scope': null }, true],
    [206, { ETag: null }, true],
    [206, { ETag: 'W/' + etag }, true],
    [206, { ETag: '"new"' }, true],
    [206, { 'Content-Range': 'bytes 4-7/101' }, true],
    [206, { 'Content-Range': 'bytes 3-6/100' }, false],
    [206, { 'Content-Range': null }, false],
    [206, { 'Content-Range': 'bytes 4-7/*' }, false],
    [206, { 'Content-Encoding': 'br' }, false],
    [206, { 'Content-Length': '5' }, false],
    [206, { 'Content-Length': null }, false],
  ]) {
    const { body, counts } = source([1, 2, 3, 4])
    response = reply(status, changes, body)
    await assert.rejects(fetchPart(4, 8, signal()), check(status, denied))
    assert.deepEqual(counts, { pulls: 0, cancelled: 1 })
  }
})

test('short, overlong and failed streams never yield partial bytes', async (t) => {
  let response = reply(200)
  t.mock.method(globalThis, 'fetch', async () => response)
  const { fetchPart } = await verifiedAsset(url, lease, signal())
  for (const chunks of [[], [[1, 2]], [[1, 2, 3, 4, 5]], [[1, 2, 3, 4], [5]]]) {
    const { body, counts } = source(...chunks)
    response = reply(206, {}, body)
    await assert.rejects(fetchPart(4, 8, signal()), check(206))
    if (chunks.flat().length > 4) assert.equal(counts.cancelled, 1)
  }
  response = reply(
    206,
    {},
    new ReadableStream({
      pull(c) {
        c.error(new Error('disconnected'))
      },
    }),
  )
  await assert.rejects(fetchPart(4, 8, signal()), check(206))
  response = reply(206)
  await assert.rejects(fetchPart(4, 8, signal()), check(206))
})

test('abort interrupts a stalled body and oversized ranges fail before issuing GET', async (t) => {
  const started = Promise.withResolvers()
  let cancellations = 0
  const fetch = t.mock.method(globalThis, 'fetch', async (_, { method }) =>
    method === 'HEAD'
      ? reply(200, { 'Content-Length': String(2 ** 34) })
      : reply(
          206,
          { 'Content-Range': 'bytes 4-7/' + 2 ** 34 },
          new ReadableStream(
            {
              pull() {
                started.resolve()
                return new Promise(() => {})
              },
              cancel() {
                cancellations++
              },
            },
            { highWaterMark: 0 },
          ),
        ),
  )
  await assert.rejects(verifiedAsset(url, lease, AbortSignal.abort()), { name: 'AbortError' })
  const { fetchPart } = await verifiedAsset(url, lease, signal())
  for (const [start, end] of [
    [0, PART_SIZE + 1],
    [-1, 1],
    [1, 1],
    [1.2, 3],
    [1, 2 ** 34 + 1],
  ])
    await assert.rejects(fetchPart(start, end, signal()), check(0))
  await assert.rejects(fetchPart(4, 8, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
  const controller = new AbortController()
  const pending = fetchPart(4, 8, controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(cancellations, 1)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('transport failure is distinct from a denied or stale asset', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('offline')
  })
  await assert.rejects(verifiedAsset(url, lease, signal()), check(0))
})

test('only an unscoped no-store HEAD 200 can identify a legacy deployment', async (t) => {
  let response
  t.mock.method(globalThis, 'fetch', async () => response)
  const legacy = {
    'X-Boundless-Cache-Scope': null,
    'X-Boundless-Access': null,
    'Cache-Control': 'private, No-Store',
  }
  for (const [status, changes, denied] of [
    [200, legacy, false],
    [200, { ...legacy, 'Cache-Control': null }, true],
    [200, { ...legacy, 'X-Boundless-Cache-Scope': scope }, true],
    [200, { ...legacy, 'X-Boundless-Access': '7' }, true],
    [200, { ...legacy, 'X-Boundless-Cache-Scope': scope, 'X-Boundless-Access': '8' }, true],
    [401, legacy, true],
    [404, legacy, true],
  ]) {
    response = reply(status, changes)
    await assert.rejects(verifiedAsset(url, lease, signal()), check(status, denied))
  }
  response = reply(200)
  let ready = 0
  const { fetchPart } = await verifiedAsset(url, lease, signal(), () => ready++)
  for (const status of [200, 206]) {
    const { body, counts } = source([1, 2, 3, 4])
    response = reply(status, legacy, body)
    await assert.rejects(fetchPart(4, 8, signal()), check(status, true))
    assert.deepEqual(counts, { pulls: 0, cancelled: 1 })
  }
  assert.equal(ready, 0)
})

test('tail reads clamp to the final byte and never publish incomplete data after validating headers', async (t) => {
  let response = reply(200)
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (init.method === 'GET') assert.equal(init.headers.get('Range'), 'bytes=96-99')
    return response
  })
  const seen = []
  const { file, fetchPart } = await verifiedAsset(url, lease, signal(), (start, end) => seen.push([start, end]))
  const { start, end } = parseAssetRange('bytes=96-999999', file.size)
  const tail = { 'Content-Range': 'bytes 96-99/100' }
  response = reply(206, { ...tail, 'Content-Length': '3' }, source([1, 2, 3]).body)
  await assert.rejects(fetchPart(start, end, signal()), check(206))
  assert.deepEqual(seen, [])
  response = reply(206, tail, source([1, 2, 3]).body)
  await assert.rejects(fetchPart(start, end, signal()), check(206))
  assert.deepEqual(seen, [[96, 100]])
  let first = true
  response = reply(
    206,
    tail,
    new ReadableStream(
      {
        pull(controller) {
          if (first) controller.enqueue(new Uint8Array([1, 2]))
          else controller.error(Error('interrupted'))
          first = false
        },
      },
      { highWaterMark: 0 },
    ),
  )
  await assert.rejects(fetchPart(start, end, signal()), check(206))
  assert.deepEqual(seen, [
    [96, 100],
    [96, 100],
  ])
})

test('createAssetVerifier coalesces only in-flight same-epoch HEADs and never reuses completed auth', async (t) => {
  const verifier = createAssetVerifier()
  let pendingHead = Promise.withResolvers()
  const methods = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    methods.push(init.method)
    if (init.method === 'HEAD') return pendingHead.promise
    return reply(206, {}, source([1, 2, 3, 4]).body)
  })
  const c1 = new AbortController(),
    c2 = new AbortController(),
    c3 = new AbortController()
  const hooks = []
  const p1 = verifier.verify(url, lease, c1.signal, (s, e) => hooks.push(['h1', s, e]))
  const p2 = verifier.verify(url, lease, c2.signal, (s, e) => hooks.push(['h2', s, e]))
  const p3 = verifier.verify(url, { ...lease }, c3.signal, (s, e) => hooks.push(['h3', s, e]))
  assert.deepEqual(methods, ['HEAD'])
  // A sequential request issued immediately inside p1's continuation MUST trigger a fresh HEAD.
  let chained
  const p1Then = p1.then((asset) => {
    pendingHead = Promise.withResolvers()
    chained = verifier.verify(url, lease, signal())
    pendingHead.resolve(reply(200))
    return asset
  })
  pendingHead.resolve(reply(200))
  const [a1, a2, a3] = await Promise.all([p1Then, p2, p3])
  await chained
  assert.deepEqual(methods, ['HEAD', 'HEAD'])
  // Headers and file descriptors must be isolated per waiter.
  a1.headers.set('Content-Length', '1')
  a1.file.size = 1
  assert.equal(a2.headers.get('Content-Length'), '100')
  assert.equal(a2.file.size, 100)
  assert.equal(a3.file.size, 100)
  // Per-caller onPartHeaders hooks must stay isolated.
  await a2.fetchPart(4, 8, signal())
  assert.deepEqual(hooks, [['h2', 4, 8]])
  for (const c of [c1, c2, c3]) assert.equal(getEventListeners(c.signal, 'abort').length, 0)
})

test('createAssetVerifier isolates coalescing by url, scope, access and generation', async (t) => {
  const verifier = createAssetVerifier()
  const heads = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const gate = Promise.withResolvers()
    heads.push({ input, init, gate })
    return gate.promise
  })
  const otherUrl = origin + '/api/assets/' + id
  const otherScope = 'c'.repeat(64)
  const calls = [
    verifier.verify(url, lease, signal()),
    verifier.verify(otherUrl, lease, signal()),
    verifier.verify(url, { ...lease, scope: otherScope }, signal()),
    verifier.verify(url, { ...lease, access: lease.access + 1 }, signal()),
    verifier.verify(url, { ...lease, generation: 'next' }, signal()),
  ]
  assert.equal(heads.length, 5)
  await assert.rejects(verifier.verify(url, { ...lease, generation: '' }, signal()), check(0, true))
  assert.equal(heads.length, 5)
  heads[0].gate.resolve(reply(200))
  heads[1].gate.resolve(reply(200))
  heads[2].gate.resolve(reply(200, { 'X-Boundless-Cache-Scope': otherScope }))
  heads[3].gate.resolve(reply(200, { 'X-Boundless-Access': String(lease.access + 1) }))
  heads[4].gate.resolve(reply(200))
  const resolved = await Promise.all(calls)
  assert.equal(resolved.length, 5)
})

test('createAssetVerifier cancels waiters independently and aborts upstream HEAD only when last waiter leaves', async (t) => {
  const verifier = createAssetVerifier()
  const upstream = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const gate = Promise.withResolvers()
    upstream.push({ signal: init.signal, gate })
    init.signal.addEventListener('abort', () => gate.reject(init.signal.reason), { once: true })
    return gate.promise
  })
  // Pre-aborted caller never starts an upstream HEAD.
  await assert.rejects(verifier.verify(url, lease, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(upstream.length, 0)

  // Partial cancellations keep the shared upstream HEAD alive for remaining and late-joining waiters.
  const a = new AbortController(),
    b = new AbortController(),
    c = new AbortController()
  const pa = verifier.verify(url, lease, a.signal)
  const pb = verifier.verify(url, lease, b.signal)
  assert.equal(upstream.length, 1)
  a.abort()
  await assert.rejects(pa, { name: 'AbortError' })
  assert.equal(upstream[0].signal.aborted, false)
  assert.equal(getEventListeners(a.signal, 'abort').length, 0)
  const pc = verifier.verify(url, lease, c.signal)
  assert.equal(upstream.length, 1)
  b.abort()
  await assert.rejects(pb, { name: 'AbortError' })
  assert.equal(upstream[0].signal.aborted, false)
  assert.equal(getEventListeners(b.signal, 'abort').length, 0)
  upstream[0].gate.resolve(reply(200))
  assert.equal((await pc).file.size, 100)
  assert.equal(getEventListeners(c.signal, 'abort').length, 0)

  // Aborting the final remaining waiter immediately aborts the upstream HEAD and unblocks fresh attempts.
  const d = new AbortController(),
    e = new AbortController()
  const pd = verifier.verify(url, lease, d.signal)
  const pe = verifier.verify(url, lease, e.signal)
  assert.equal(upstream.length, 2)
  d.abort()
  await assert.rejects(pd, { name: 'AbortError' })
  assert.equal(upstream[1].signal.aborted, false)
  e.abort()
  await assert.rejects(pe, { name: 'AbortError' })
  assert.equal(upstream[1].signal.aborted, true)
  const pf = verifier.verify(url, lease, signal())
  assert.equal(upstream.length, 3)
  upstream[2].gate.resolve(reply(200))
  assert.equal((await pf).file.size, 100)
})

test('createAssetVerifier delivers denials and legacy no-store errors to every waiter without caching failures', async (t) => {
  const verifier = createAssetVerifier()
  let gate = Promise.withResolvers()
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => {
    count++
    return gate.promise
  })
  const d1 = verifier.verify(url, lease, signal())
  const d2 = verifier.verify(url, lease, signal())
  assert.equal(count, 1)
  gate.resolve(reply(404))
  await assert.rejects(d1, check(404, true))
  await assert.rejects(d2, check(404, true))

  gate = Promise.withResolvers()
  const l1 = verifier.verify(url, lease, signal())
  const l2 = verifier.verify(url, lease, signal())
  assert.equal(count, 2)
  gate.resolve(
    reply(200, {
      'X-Boundless-Cache-Scope': null,
      'X-Boundless-Access': null,
      'Cache-Control': 'private, no-store',
    }),
  )
  await assert.rejects(l1, check(200, false))
  await assert.rejects(l2, check(200, false))
})
