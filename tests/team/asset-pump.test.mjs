import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: "export { createAssetPump } from './asset-pump.ts'; export { PART_SIZE } from './asset-contract.ts'",
    resolveDir: fileURLToPath(new URL('../../client/', import.meta.url)),
  },
  bundle: true,
  write: false,
  format: 'esm',
})
const { createAssetPump, PART_SIZE } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const tick = () => new Promise((resolve) => setImmediate(resolve))
const abort = { name: 'AbortError' }
function bytes(start, end) {
  const data = new Uint8Array(end - start)
  for (let i = 0; i < data.length; i++) data[i] = (start + i) % 251
  return data
}
async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return new Uint8Array(Buffer.concat(chunks))
}

function fixture(ranges = []) {
  const lease = { scope: 'a', access: 1, generation: 'first' }
  const file = { id: 'video', etag: '"v1"', size: 100, kind: 'video' }
  const reads = [],
    writes = [],
    fetched = []
  const repo = {
    async current(scope) {
      return { ...lease, scope }
    },
    async read(_, file, start, end) {
      assert.ok(end - start <= PART_SIZE && end <= file.size && start < end)
      reads.push([start, end])
      for (const [left, right] of ranges) {
        if (left > start) return { hit: false, end: Math.min(end, left) }
        if (right > start) return { hit: true, bytes: bytes(start, Math.min(end, right)) }
      }
      return { hit: false, end }
    },
    async put(_, __, start, data, budget) {
      const end = start + data.length
      writes.push([start, end, budget])
      ranges.push([start, end])
      ranges.sort(([a], [b]) => a - b)
      return true
    },
  }
  const pump = createAssetPump(repo)
  const stream = (options = {}) =>
    pump.stream({
      lease,
      file,
      budget: 10 * PART_SIZE,
      start: 0,
      end: file.size,
      signal: new AbortController().signal,
      async fetchPart(start, end) {
        fetched.push([start, end])
        return bytes(start, end)
      },
      ...options,
    })
  return { lease, file, repo, pump, reads, writes, fetched, stream }
}

// Manually release network requests, including the possibility of a late
// response from a transport that did not observe the abort immediately.
function gate() {
  const calls = []
  function fetchPart(start, end, signal) {
    return new Promise((resolve, reject) => {
      calls.push({ start, end, signal, finish: () => resolve(bytes(start, end)), reject })
    })
  }
  return { calls, fetchPart }
}

test('arbitrary ranges reuse cached islands and fill only gaps, including both partial edges', async () => {
  const { stream, writes, fetched } = fixture([
    [0, 3],
    [8, 11],
    [16, 24],
    [31, 39],
  ])
  const range = { start: 1, end: 29, budget: 1234 }
  assert.deepEqual(await collect(stream(range)), bytes(1, 29))
  assert.deepEqual(fetched, [
    [3, 8],
    [11, 16],
    [24, 29],
  ])
  assert.deepEqual(
    writes,
    fetched.map(([a, b]) => [a, b, 1234]),
  )
  assert.deepEqual(await collect(stream({ ...range, cacheOnly: true })), bytes(1, 29))
  assert.equal(fetched.length, 3)
})

test('a multi-gigabyte stream only requests one part per pull and releases its signal on cancellation', async () => {
  const { stream, file, reads, fetched } = fixture()
  const start = 2 ** 33 + 17,
    end = start + 2 ** 31
  const { signal } = new AbortController()
  const reader = stream({ file: { ...file, size: end }, start, end, signal }).getReader()
  await tick()
  assert.deepEqual(reads, [])
  for (let i = 0; i < 2; i++) {
    const { value } = await reader.read()
    assert.equal(value.length, PART_SIZE)
    assert.equal(value[0], (start + i * PART_SIZE) % 251)
    await tick()
    assert.equal(fetched.length, i + 1)
    assert.deepEqual(fetched[i], [start + i * PART_SIZE, start + (i + 1) * PART_SIZE])
  }
  await reader.cancel()
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  assert.equal(reads.length, 2)
})

test('overlapping users share a part, preserve byte order and receive independent buffers', async () => {
  const { stream } = fixture()
  const { calls, fetchPart } = gate()
  const read = (start, end) => collect(stream({ start, end, fetchPart }))
  const a = read(4, 17),
    b = read(4, 17),
    c = read(8, 23),
    d = read(1, 12)
  await tick()
  assert.deepEqual(
    calls.map((r) => [r.start, r.end]),
    [
      [4, 17],
      [1, 4],
    ],
  )
  calls[1].finish()
  await tick()
  calls[0].finish()
  await tick()
  assert.deepEqual(
    calls.map((r) => [r.start, r.end]),
    [
      [4, 17],
      [1, 4],
      [17, 23],
    ],
  )
  calls[2].finish()
  assert.deepEqual(await Promise.all([a, b, c, d]), [bytes(4, 17), bytes(4, 17), bytes(8, 23), bytes(1, 12)])
  const [x, y] = await Promise.all([stream({ end: 1 }).getReader().read(), stream({ end: 1 }).getReader().read()])
  structuredClone(x.value, { transfer: [x.value.buffer] })
  assert.deepEqual(y.value, bytes(0, 1))
})

test('cache boundaries release unrelated overlapping reads and cache-only users never join network', async () => {
  const { stream } = fixture([[5, 19]])
  const { calls, fetchPart } = gate()
  const blocked = collect(stream({ end: 18, fetchPart }))
  const over = collect(stream({ start: 3, end: 14, fetchPart }))
  const cached = collect(stream({ start: 9, end: 14, fetchPart }))
  await tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(await cached, bytes(9, 14))
  await assert.rejects(collect(stream({ start: 1, end: 9, cacheOnly: true, fetchPart })), {
    name: 'NotFoundError',
  })
  calls[0].finish()
  assert.deepEqual(await blocked, bytes(0, 18))
  assert.deepEqual(await over, bytes(3, 14))
  assert.equal(calls.length, 1)
})

test('a subscriber can leave; only losing the last reader aborts a shared request', async () => {
  const { stream, writes } = fixture()
  const { calls, fetchPart } = gate()
  const source = new AbortController()
  const first = stream({ fetchPart, signal: source.signal }).getReader()
  const read = first.read()
  const second = stream({ fetchPart }).getReader()
  const last = second.read()
  await tick()
  source.abort()
  await assert.rejects(read, abort)
  assert.equal(getEventListeners(source.signal, 'abort').length, 0)
  assert.equal(calls[0].signal.aborted, false)
  await second.cancel()
  assert.equal((await last).done, true)
  assert.equal(calls[0].signal.aborted, true)
  const replacement = collect(stream({ fetchPart }))
  await tick()
  calls[0].finish()
  await tick()
  assert.equal(writes.length, 0)
  calls[1].finish()
  assert.deepEqual(await replacement, bytes(0, 100))
  assert.equal(writes.length, 1)
})

test('scope, file revision and cancellation are isolated; queued reads never exceed four active parts', async () => {
  const { stream, lease, file, pump, reads } = fixture()
  const { calls, fetchPart } = gate()
  const read = (opts) => collect(stream({ fetchPart, ...opts }))
  const a = read({}),
    b = read({ lease: { ...lease, scope: 'b' } })
  const c = read({ file: { ...file, etag: '"v2"' } }),
    d = read({ file: { ...file, id: 'different' } })
  const queued = read({ lease: { ...lease, scope: 'queued' } }),
    next = read({ lease: { ...lease, scope: 'next' } })
  await tick()
  assert.equal(calls.length, 4)
  assert.equal(reads.length, 4)
  pump.cancel('queued')
  await assert.rejects(queued, abort)
  pump.cancel('a', file.id)
  await Promise.all([assert.rejects(a, abort), assert.rejects(c, abort)])
  assert.deepEqual(
    calls.slice(0, 4).map((r) => r.signal.aborted),
    [true, false, true, false],
  )
  calls[0].finish()
  await tick()
  assert.equal(calls.length, 5)
  calls[1].finish()
  assert.deepEqual(await b, bytes(0, 100))
  pump.cancel()
  await Promise.all([assert.rejects(d, abort), assert.rejects(next, abort)])
  for (const call of calls.slice(2)) call.finish()
  await tick()
  assert.equal(reads.length, 5)
})

test('a retired lease rejects cache hits, misses and a completed but revoked download', async () => {
  for (const cached of [true, false]) {
    const { stream, repo, fetched } = fixture(cached ? [[0, 100]] : [])
    repo.current = async () => null
    await assert.rejects(collect(stream()), abort)
    assert.deepEqual(fetched, [])
  }
  const { stream, repo, lease, writes } = fixture()
  const { calls, fetchPart } = gate()
  const pending = collect(stream({ fetchPart }))
  await tick()
  repo.current = async () => ({ ...lease, generation: 'replacement' })
  calls[0].finish()
  await assert.rejects(pending, abort)
  assert.deepEqual(writes, [])
})

test('unavailable storage and refused writes use authenticated bytes, never a silent network retry', async () => {
  const unavailable = new DOMException('Storage unavailable', 'InvalidStateError')
  for (const failure of ['read', 'current', 'put', 'quota']) {
    const { stream, repo, fetched } = fixture()
    if (failure === 'quota') repo.put = async () => false
    else
      repo[failure] = async () => {
        throw unavailable
      }
    assert.deepEqual(await collect(stream()), bytes(0, 100))
    await assert.rejects(collect(stream({ cacheOnly: true })))
    assert.deepEqual(fetched, [[0, 100]])
  }
  const { stream, writes } = fixture()
  const failure = new Error('Stale ETag')
  await assert.rejects(
    collect(
      stream({
        fetchPart: async () => {
          throw failure
        },
      }),
    ),
    (error) => error === failure,
  )
  for (const length of [0, 99, 101])
    await assert.rejects(collect(stream({ fetchPart: async () => new Uint8Array(length) })), RangeError)
  assert.deepEqual(writes, [])
})

test('empty and invalid ranges, pre-aborted streams and zero-progress cache replies never start transfers', async () => {
  const { stream, reads, fetched, repo } = fixture()
  assert.deepEqual(await collect(stream({ start: 100, end: 100 })), new Uint8Array())
  for (const [start, end] of [
    [-1, 0],
    [1, 0],
    [0, 101],
    [NaN, 5],
    [1.5, 2],
    [0, Infinity],
  ])
    assert.throws(() => stream({ start, end }), RangeError)
  await assert.rejects(collect(stream({ signal: AbortSignal.abort() })), abort)
  assert.deepEqual(reads, [])
  for (const bad of [
    { hit: false, end: 0 },
    { hit: true, bytes: new Uint8Array() },
    { hit: false, end: 101 },
  ]) {
    repo.read = async () => bad
    await assert.rejects(collect(stream()), RangeError)
  }
  assert.deepEqual(fetched, [])
})

test('retiring four unresponsive requests frees slots for a new account before late replies arrive', async () => {
  const { stream, file, lease, pump, writes } = fixture()
  const { calls, fetchPart } = gate()
  const old = Array.from({ length: 4 }, (_, i) => collect(stream({ file: { ...file, id: String(i) }, fetchPart })))
  const fresh = collect(stream({ lease: { ...lease, scope: 'b' }, fetchPart }))
  await tick()
  pump.cancel(lease.scope)
  await Promise.all(old.map((p) => assert.rejects(p, abort)))
  await tick()
  assert.equal(calls.length, 5)
  calls[4].finish()
  assert.deepEqual(await fresh, bytes(0, file.size))
  for (const call of calls.slice(0, 4)) call.finish()
  await tick()
  assert.equal(writes.length, 1)
})

test('different budgets share the transfer under the lower limit, without crossing account partitions', async () => {
  const { stream, lease, writes } = fixture()
  const { calls, fetchPart } = gate()
  const a = collect(stream({ budget: 1000, fetchPart }))
  const b = collect(stream({ budget: 200, fetchPart }))
  const c = collect(
    stream({ lease: { ...lease, scope: 'b' }, fetchPart: async () => new Uint8Array(100).fill(99) }),
  )
  await tick()
  assert.equal(calls.length, 1)
  calls[0].finish()
  assert.deepEqual(await a, bytes(0, 100))
  assert.deepEqual(await b, bytes(0, 100))
  assert.deepEqual(await c, new Uint8Array(100).fill(99))
  assert.deepEqual(
    writes.map((w) => w[2]).sort((x, y) => x - y),
    [200, 10 * PART_SIZE],
  )
})

test('many intersecting reads fetch each missing byte once', async () => {
  const cached = [
    [8, 13],
    [76, 114],
    [234, 347],
    [411, 500],
  ]
  const { stream, file } = fixture([...cached])
  const expected = new Uint8Array(512),
    actual = new Uint8Array(512)
  let active = 0,
    peak = 0
  const fetchPart = async (start, end) => {
    peak = Math.max(peak, ++active)
    await tick()
    for (let i = start; i < end; i++) actual[i]++
    active--
    return bytes(start, end)
  }
  const readers = Array.from({ length: 48 }, (_, i) => {
    const start = (i * 67) % 490,
      end = Math.min(512, start + 3 + ((i * 19) % 110))
    expected.fill(1, start, end)
    return collect(stream({ file: { ...file, size: 512 }, start, end, fetchPart })).then((value) =>
      assert.deepEqual(value, bytes(start, end)),
    )
  })
  for (const [start, end] of cached) expected.fill(0, start, end)
  await Promise.all(readers)
  assert.deepEqual(actual, expected)
  assert.ok(peak > 1 && peak <= 4)
})

test('retired grants and legacy tab cancellations leave other readers of the new grant intact', async () => {
  const { pump, lease, file, stream } = fixture()
  const { calls, fetchPart } = gate()
  const retired = { ...lease }
  const old = collect(stream({ fetchPart }))
  await tick()
  lease.generation = 'replacement'
  const current = Promise.allSettled([collect(stream({ fetchPart, clientId: 'current' }))])
  const other = collect(stream({ fetchPart, clientId: 'other' }))
  await tick()
  assert.equal(calls.length, 2)
  pump.cancel(lease.scope, file.id, { lease: retired })
  await assert.rejects(old, abort)
  assert.equal(calls[0].signal.aborted, true)
  pump.cancel(lease.scope, file.id, { clientId: 'other' })
  await assert.rejects(other, abort)
  assert.equal(calls[1].signal.aborted, false)
  calls[0].finish()
  calls[1].finish()
  assert.deepEqual(await current, [{ status: 'fulfilled', value: bytes(0, file.size) }])
})

test('only an opening video miss uses a shorter first part and rejoins the regular grid', async () => {
  const first = 192 * 1024
  const end = 2 * PART_SIZE + 17
  const { stream, file, fetched } = fixture()
  const options = { file: { ...file, size: end }, media: true, end }
  const reader = stream(options).getReader()
  assert.deepEqual((await reader.read()).value, bytes(0, first))
  await tick()
  assert.deepEqual(fetched, [[0, first]])
  for (const [start, stop] of [
    [first, PART_SIZE],
    [PART_SIZE, 2 * PART_SIZE],
    [2 * PART_SIZE, end],
  ])
    assert.deepEqual((await reader.read()).value, bytes(start, stop))
  assert.ok((await reader.read()).done)
  assert.equal(fetched.length, 4)
  assert.deepEqual(await collect(stream(options)), bytes(0, end))
  assert.equal(fetched.length, 4)
  for (const variant of [{ media: false }, { file: { ...file, size: end, kind: 'audio' } }, { start: 17 }]) {
    const probe = fixture()
    const next = probe.stream({ ...options, ...variant }).getReader()
    const start = variant.start ?? 0
    assert.deepEqual((await next.read()).value, bytes(start, start + PART_SIZE))
    await next.cancel()
  }
})

test('a late overlapping reader does not download an abandoned video prefix', async () => {
  const { stream, file, fetched, repo } = fixture()
  const pending = Promise.withResolvers()
  const original = repo.current
  repo.current = async (scope) => {
    await pending.promise
    return original(scope)
  }
  const end = PART_SIZE + 13
  const request = { file: { ...file, size: end }, end, media: true }
  const reader = stream(request).getReader()
  const first = reader.read()
  const sibling = collect(stream({ ...request, start: PART_SIZE - 1 }))
  await tick()
  await reader.cancel()
  pending.resolve()
  assert.ok((await first).done)
  assert.deepEqual(await sibling, bytes(PART_SIZE - 1, end))
  assert.deepEqual(fetched, [[PART_SIZE - 1, end]])
})

test('a truncated video opener cannot publish or cache partial data', async () => {
  const { file, stream, writes } = fixture()
  const end = 2 * PART_SIZE
  const request = { media: true, end, file: { ...file, size: end } }
  const reader = stream({ ...request, fetchPart: async (a, b) => bytes(a, b - 1) }).getReader()
  await assert.rejects(reader.read(), RangeError)
  assert.deepEqual(writes, [])
})
