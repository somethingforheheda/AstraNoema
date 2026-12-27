// Disposable, same-origin Chromium tabs. All data is synthetic, including the
// decoy draft used to check that clearing media never touches the editor DB.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchIsolated } from '../headless.mjs'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
    contents: `
      import { createAssetRepository } from './client/asset-db'
      import { PART_SIZE } from './client/asset-contract'
      import { createAssetPump } from './client/asset-pump'
      import { scopeHash } from './client/asset-policy'
      import { retireMissingSpaces } from './client/asset-retention'
      const repo = createAssetRepository()
      Object.assign(globalThis, {
        PART_SIZE, repo, pump: createAssetPump(repo), scopeHash, retireMissingSpaces,
        file: (id, size = 8, kind = 'file', etag = '"one"') => ({id, size, kind, etag}),
        read: async (lease, item, start, end) => {
          const value = await repo.read(lease, item, start, end)
          return value.hit ? Array.from(value.bytes) : {gap: value.end}
        },
        request: req => new Promise((resolve, reject) => {
          req.onerror = () => reject(req.error)
          req.onsuccess = () => resolve(req.result)
        }),
      })
    `,
  },
  bundle: true,
  write: false,
  target: 'es2022',
})
const browser = await launchIsolated()
after(() => browser.close())
const origin = 'https://asset-db.test'
async function fixture(t, tabs = 1) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const errors = []
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) =>
    route.request().url() === origin + '/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Media</title>' })
      : route.abort(),
  )
  await context.addInitScript({ content: outputFiles[0].text })
  return Promise.all(
    Array.from({ length: tabs }, async () => {
      const page = await context.newPage()
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(origin)
      return page
    }),
  )
}

test('concurrent tabs count covered bytes once and read only the first contiguous hit or gap', async (t) => {
  const pages = await fixture(t, 2)
  const [a, b] = await Promise.all(pages.map((p) => p.evaluate(() => repo.activate('scope-a', 2))))
  assert.deepEqual(a, b)
  const ok = await Promise.all(
    pages.map((p, i) =>
      p.evaluate(
        ({ a, i }) => {
          const source = new Uint8Array(1024).fill(99)
          source.set([1 + i * 2, 2 + i * 2, 3 + i * 2, 4 + i * 2], 913)
          const saved = repo.put(
            a,
            file('movie', 2 ** 34, 'video'),
            2 ** 33 + PART_SIZE - 3 + i * 2,
            source.subarray(913, 917),
            128,
          )
          source.fill(0)
          return saved
        },
        { a, i },
      ),
    ),
  )
  assert.deepEqual(ok, [true, true])
  await pages[1].reload()
  const result = await pages[1].evaluate(async (lease) => {
    const f = file('movie', 2 ** 34, 'video')
    const from = 2 ** 33 + PART_SIZE - 3
    const part = (i, j) => read(lease, f, from + i, from + j)
    const before = [await part(-3, 8), await part(0, 8), await part(1, 4), await part(6, 8)]
    await repo.put(lease, f, from + 8, Uint8Array.of(9), 128)
    const hole = await part(6, 10)
    await repo.put(lease, f, from + 4, Uint8Array.of(5, 6, 7, 8, 9), 128)
    await repo.put(lease, f, from, Uint8Array.of(1, 2, 3), 128)
    return [before, hole, await part(0, 12), await repo.usage(lease)]
  }, a)
  const from = 2 ** 33 + 512 * 1024 - 3
  assert.deepEqual(result, [
    [{ gap: from }, [1, 2, 3, 4, 5, 6], [2, 3, 4], { gap: from + 8 }],
    { gap: from + 8 },
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    { total: 9, pinned: 0, files: 1, byKind: { image: 0, audio: 0, video: 9, file: 0 } },
  ])
})

test('transferring a whole chunk cannot detach the stored bytes or expose data outside a slice', async (t) => {
  const [page] = await fixture(t)
  const snapshot = await page.evaluate(async () => {
    const lease = await repo.activate('owned', 1)
    const f = file('chunk', PART_SIZE, 'file')
    const data = new Uint8Array(PART_SIZE).fill(37)
    data.set([1, 2, 3, 4], 43)
    const write = repo.put(lease, f, 0, data, PART_SIZE)
    data.fill(0)
    if (!(await write)) throw new Error('Initial write failed')
    const first = await repo.read(lease, f, 0, PART_SIZE)
    const moved = structuredClone(first.bytes, { transfer: [first.bytes.buffer] })
    const slice = await repo.read(lease, f, 43, 47)
    const copy = [...slice.bytes]
    slice.bytes.fill(0)
    const again = await repo.read(lease, f, 0, PART_SIZE)
    return [first.bytes.length, moved[0], moved[44], slice.bytes.buffer.byteLength, copy, again.bytes[44]]
  })
  assert.deepEqual(snapshot, [0, 37, 2, 4, [1, 2, 3, 4], 2])
})

test('complete file slots compose a download and overlapping writes preserve earlier snapshots', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('download', 7)
    const n = PART_SIZE
    const item = file('manual', n + 13)
    const put = (at, bytes) => repo.put(lease, item, at, bytes, 2 * n)
    const fetchFile = () => repo.download(lease, item)
    const available = () => repo.completed(lease, item.id)
    await put(0, new Uint8Array(n - 3).fill(1))
    await put(n + 2, new Uint8Array(11).fill(7))
    const gap = [await available(), await fetchFile()]
    await put(n - 3, Uint8Array.of(2, 3, 4, 5, 6))
    const ready = await available()
    const before = await fetchFile()
    await put(n - 1, Uint8Array.of(8, 9, 10))
    const after = await fetchFile()
    const sample = async (blob) => Array.from(new Uint8Array(await blob.slice(n - 4, n + 4).arrayBuffer()))
    const bad = await repo.download(lease, { ...item, etag: '"unverified"' })
    const interval = await read(lease, item, n - 4, n + 4)
    const bytes = (await repo.usage(lease)).total
    const inFlight = fetchFile()
    await repo.clear(lease.scope)
    return [
      gap,
      ready,
      before.size,
      after.type,
      await sample(before),
      await sample(after),
      bad,
      interval,
      bytes,
      await inFlight,
      await available(),
      await fetchFile(),
    ]
  })
  const newer = [1, 2, 3, 8, 9, 10, 7, 7]
  const size = 512 * 1024 + 13
  assert.deepEqual(result, [
    [false, null],
    true,
    size,
    'application/octet-stream',
    [1, 2, 3, 4, 5, 6, 7, 7],
    newer,
    null,
    newer,
    size,
    null,
    false,
    null,
  ])
})

test('the completion hint reads metadata only and the download checks legacy slots and actual coverage', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('legacy', 1)
    const item = file('archive', 4)
    await repo.put(lease, item, 0, Uint8Array.of(1, 2, 3, 4), 16)
    const db = await request(indexedDB.open('boundless-media-v1'))
    const address = [lease.scope, lease.access, lease.generation, item.id, item.etag, 0]
    const store = () => db.transaction('parts', 'readwrite').objectStore('parts')
    const immutable = (await request(store().get(address))) instanceof Blob
    await request(store().put([{ start: 0, bytes: Uint8Array.of(5, 6, 7, 8) }], address))
    let reads = 0
    const originals = new Map()
    for (const method of ['get', 'getAll', 'openCursor']) {
      const original = IDBObjectStore.prototype[method]
      originals.set(method, original)
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name === 'parts') reads++
        return original.apply(this, args)
      }
    }
    let hint
    try {
      hint = await repo.completed(lease, item.id)
    } finally {
      for (const [name, original] of originals) IDBObjectStore.prototype[name] = original
    }
    const snapshot = await repo.download(lease, item)
    const previous = [...new Uint8Array(await snapshot.arrayBuffer())]
    await request(store().delete(address))
    const missing = await repo.download(lease, item)
    db.close()
    return [immutable, hint, reads, previous, missing]
  })
  assert.deepEqual(result, [true, true, 0, [5, 6, 7, 8], null])
})

test('a full download refreshes recency once, respecting a zero budget and a failed metadata write', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('touch', 1)
    const item = file('a', 4)
    const put = (id) => repo.put(lease, file(id, 4), 0, Uint8Array.of(1, 2, 3, 4), 8)
    await put('a')
    await put('b')
    let writes = 0,
      full = true
    const save = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'files') {
        writes++
        if (full) throw new DOMException('Full', 'QuotaExceededError')
      }
      return save.apply(this, args)
    }
    const sizes = []
    try {
      sizes.push((await repo.download(lease, item, false)).size, writes)
      sizes.push((await repo.download(lease, item)).size, writes)
      full = false
      sizes.push((await repo.download(lease, item)).size, writes)
      sizes.push((await repo.download(lease, item)).size, writes)
    } finally {
      IDBObjectStore.prototype.put = save
    }
    await put('c')
    return [sizes, (await repo.catalog(lease)).map((row) => row.file.id)]
  })
  assert.deepEqual(result, [
    [4, 0, 4, 1, 4, 2, 4, 2],
    ['a', 'c'],
  ])
})

test('strong versions, per-scope LRU, retention and removal isolate metadata from payloads', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const a = await repo.activate('scope-a', 1),
      b = await repo.activate('scope-b', 1)
    const x = file('a', 4),
      y = file('aa', 4, 'audio'),
      z = file('a', 4, 'file', '"two"')
    const store = (lease, f, n) => repo.put(lease, f, 0, new Uint8Array(4).fill(n), 8)
    const invalid = [
      await store(a, { ...x, etag: 'W/"old"' }, 0),
      await store(a, { ...x, etag: '' }, 0),
      await repo.put(a, x, 3, Uint8Array.of(1, 2), 8),
      await repo.put(a, file('huge', PART_SIZE + 1), 0, new Uint8Array(PART_SIZE + 1), PART_SIZE + 1),
    ]
    await store(a, x, 1)
    await store(a, y, 2)
    await store(b, x, 3)
    const lookup = (f) => read(a, f, 0, 1)
    const old = [await lookup(z), await lookup(x)]
    // A read-only hit on y must not make it newer than x.
    await repo.read(a, y, 0, 1, false)
    await store(a, z, 4)
    const lru = [await lookup(y), await lookup(x), await lookup(z)]
    await repo.remove(a, 'a')
    const removed = [await lookup(x), await lookup(z), await read(b, x, 0, 1)]
    await store(a, x, 1)
    await store(a, y, 2)
    await repo.pin(a, 'page', [x])
    await repo.retain(a, ['aa'])
    return [invalid, old, lru, removed, await repo.usage(a)]
  })
  assert.deepEqual(result, [
    [false, false, false, false],
    [{ gap: 1 }, [1]],
    [{ gap: 1 }, [1], [4]],
    [{ gap: 1 }, { gap: 1 }, [3]],
    { total: 4, files: 1, pinned: 0, byKind: { image: 0, audio: 4, video: 0, file: 0 } },
  ])
})

test('a stale signout, a retired activation and an earlier source scan cannot erase a later download', async (t) => {
  const [page] = await fixture(t)
  const got = await page.evaluate(async () => {
    const a = await repo.activate('scope', 3)
    const put = (id) => repo.put(a, file(id, 1), 0, Uint8Array.of(8), 4)
    await put('old')
    const catalog = await repo.catalog(a)
    await put('new')
    await repo.retain(
      a,
      [],
      catalog.map((row) => row.file.id),
    )
    let allowed = true
    const clearing = repo.clear(undefined, () => allowed)
    allowed = false
    await clearing
    const ignored = await repo
      .activate('scope', 4, () => false)
      .then(
        () => false,
        () => true,
      )
    const current = await repo.current('scope')
    const files = (await repo.catalog(a)).map((row) => row.file.id)
    await repo.clear(undefined, () => true)
    return { ignored, access: current?.access, files, ended: await repo.current('scope') }
  })
  assert.deepEqual(got, { ignored: true, access: 3, files: ['new'], ended: null })
})

test('a verified workspace list retires departed memberships but ignores missing and stale projections', async (t) => {
  const [page] = await fixture(t)
  await page.evaluate(async () => {
    for (const key of ['', 'shared', 'removed', 'downgraded']) {
      const lease = await repo.activate(await scopeHash(key, 'a'), 5)
      if (!(await repo.put(lease, file('held', 1), 0, Uint8Array.of(99), 128))) throw Error('setup')
    }
  })
  // A new navigation gives the worker a fresh membership projection.
  await page.reload()
  const check = await page.evaluate(async () => {
    const latest = await repo.activate(await scopeHash('just-created', 'a'), 1)
    const cancelled = []
    const members = [
      { id: '', kind: 'admin' },
      { id: 'shared', kind: 'member' },
      { id: 'downgraded', kind: 'guest' },
    ]
    const act = (list, access, member, live = true) =>
      retireMissingSpaces(
        repo,
        list,
        'a',
        '',
        access,
        member,
        () => live,
        (lease) => cancelled.push(lease.scope),
      )
    await act([], 5, true)
    await act(members, 5, true, false)
    const initial = (await repo.partitions()).length
    await act(members, 5, true)
    const state = async () =>
      Promise.all(
        ['', 'shared', 'removed', 'downgraded'].map(
          async (id) => !!(await repo.current(await scopeHash(id, 'a'))),
        ),
      )
    const retained = await state()
    await act(members, 4, false)
    const afterStale = await state()
    await act(members, 6, false)
    return {
      initial,
      retained,
      afterStale,
      afterChange: await state(),
      newest: !!(await repo.current(latest.scope)),
      cancelled: cancelled.length,
    }
  })
  const kept = [true, true, false, false]
  assert.deepEqual(check, {
    initial: 5,
    retained: kept,
    afterStale: kept,
    afterChange: [false, true, false, false],
    newest: true,
    cancelled: 3,
  })
})

test('page pins are independent and failed replacements and budget evictions roll back atomically', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('a', 4)
    const image = file('photo', 6, 'image'),
      partial = file('short'),
      large = file('new', 5)
    const put = (f, n) => repo.put(lease, f, 0, new Uint8Array(n).fill(n), 10)
    const pin = (page, files) => repo.pin(lease, page, files)
    await put(image, 6)
    await put(partial, 4)
    const flags = [await pin('first', [image, image]), await pin('second', [image]), await pin('first', [partial])]
    const rejected = await put(large, 5)
    const survived = [await read(lease, partial, 0, 1), await read(lease, large, 0, 1), await repo.usage(lease)]
    await pin('second', [])
    const kept = await repo.trim(lease, 0)
    await pin('first', [])
    const freed = await repo.trim(lease, 0)
    await put(image, 6)
    await pin('first', [image])
    await repo.remove(lease, image.id)
    await put(image, 6)
    return [flags, rejected, survived, kept, freed, (await repo.usage(lease)).pinned]
  })
  assert.deepEqual(result, [
    [true, true, false],
    false,
    [[4], { gap: 1 }, { total: 10, files: 2, pinned: 6, byKind: { image: 6, audio: 0, video: 0, file: 4 } }],
    6,
    0,
    0,
  ])
})

test('retired leases cannot overwrite, read or evict newer data; clearing media preserves a draft', async (t) => {
  const [first, second] = await fixture(t, 2)
  const lease = await first.evaluate(async () => {
    const open = indexedDB.open('synthetic-editor', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('drafts')
    const db = await request(open)
    await request(db.transaction('drafts', 'readwrite').objectStore('drafts').put('unsaved', 'note'))
    db.close()
    const a = await repo.activate('a', 8)
    await repo.put(a, file('img'), 0, Uint8Array.of(1), 8)
    return a
  })
  const next = await second.evaluate(async () => {
    await repo.clear('a')
    return [await repo.current('a'), await repo.activate('a', 8)]
  })
  assert.equal(next[0], null)
  assert.notEqual(next[1].generation, lease.generation)
  const result = await first.evaluate(
    async ([old, fresh]) => {
      const img = file('img')
      const before = await read(fresh, img, 0, 1)
      await repo.put(fresh, img, 0, Uint8Array.of(2), 8)
      await repo.remove(old, img.id)
      await repo.retain(old, [])
      const stale = [
        await repo.put(old, img, 0, Uint8Array.of(3), 1),
        await repo.pin(old, 'p', []),
        await repo.trim(old, 0),
        await read(old, img, 0, 1),
        (await repo.usage(old)).total,
      ]
      const mutable = { ...old }
      const waiting = repo.put(mutable, img, 0, Uint8Array.of(9), 8)
      Object.assign(mutable, fresh)
      stale.push(await waiting)
      const after = await read(fresh, img, 0, 1)
      const newer = await repo.activate('a', 9)
      const denied = await repo.activate('a', 8).then(
        () => false,
        (e) => e instanceof DOMException,
      )
      await repo.activate('b', 1)
      await repo.clear()
      const db = await request(indexedDB.open('synthetic-editor'))
      const draft = await request(db.transaction('drafts').objectStore('drafts').get('note'))
      db.close()
      return [
        before,
        stale,
        after,
        denied,
        await repo.current('a'),
        await repo.current('b'),
        await repo.put(newer, img, 0, Uint8Array.of(4), 8),
        draft,
      ]
    },
    [lease, next[1]],
  )
  assert.deepEqual(result, [
    { gap: 1 },
    [false, false, 0, { gap: 1 }, 0, false],
    [2],
    true,
    null,
    null,
    false,
    'unsaved',
  ])
})

test('database deletion, blocked opens and connection shutdown retire outstanding generations', async (t) => {
  const [first, second] = await fixture(t, 2)
  const old = await first.evaluate(() => repo.activate('a', 1))
  await second.evaluate(async () => {
    const db = await request(indexedDB.open('boundless-media-v1'))
    const deletion = indexedDB.deleteDatabase('boundless-media-v1')
    await new Promise((resolve) => {
      deletion.onblocked = resolve
    })
    window.unblock = () => {
      db.close()
      return request(deletion)
    }
  })
  const blocked = await second.evaluate(() =>
    repo.current('a').then(
      () => false,
      (e) => e instanceof DOMException,
    ),
  )
  assert.equal(blocked, true)
  await second.evaluate(() => window.unblock())
  const checked = await first.evaluate(async (lease) => {
    if (await repo.current('a')) throw Error('evicted scope was reactivated')
    const next = await repo.activate('a', 1)
    const stale = await repo.put(lease, file('a'), 0, Uint8Array.of(1), 8)
    repo.close()
    return [next.generation !== lease.generation, stale, await repo.put(next, file('a'), 0, Uint8Array.of(1), 8)]
  }, old)
  assert.deepEqual(checked, [true, false, false])
})

test('a browser quota failure rolls back the staged payload and keeps the previous file readable', async (t) => {
  const [page] = await fixture(t)
  const session = await page.context().newCDPSession(page)
  // Set the quota before opening the database. Chromium may otherwise spend
  // the previous quota reservation. Leave room for the catalog, not a part.
  await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 256 * 1024 })
  const lease = await page.evaluate(async () => {
    const lease = await repo.activate('a', 2)
    if (!(await repo.put(lease, file('kept'), 0, Uint8Array.of(17), PART_SIZE))) throw Error('quota setup failed')
    return lease
  })
  const ok = await page.evaluate((lease) => {
    const data = new Uint8Array(PART_SIZE)
    for (let start = 0; start < data.length; start += 65536)
      crypto.getRandomValues(data.subarray(start, start + 65536))
    return repo.put(lease, file('large', PART_SIZE), 0, data, PART_SIZE)
  }, lease)
  assert.equal(ok, false)
  assert.deepEqual(await page.evaluate((lease) => read(lease, file('kept'), 0, 1), lease), [17])
  await session.send('Storage.overrideQuotaForOrigin', { origin })
  const state = await page.evaluate(
    async (lease) => [
      (await repo.usage(lease)).total,
      await read(lease, file('kept'), 0, 1),
      await read(lease, file('large', PART_SIZE), 0, 1),
      await repo.put(lease, file('retry'), 0, Uint8Array.of(24), PART_SIZE),
    ],
    lease,
  )
  assert.deepEqual(state, [1, [17], { gap: 1 }, true])
})

test('cached bytes survive a failed LRU write without a network retry', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('quota', 1)
    const item = file('kept', 4)
    await repo.put(lease, item, 0, Uint8Array.of(7, 8, 9, 10), 4)
    await repo.pin(lease, 'page', [item])
    // Force a recency update by making another file the most recently used.
    await repo.put(lease, file('newer', 1), 0, Uint8Array.of(11), 5)
    // A browser may reject metadata writes even when the quota estimate looks healthy.
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'files' || this.name === 'scopes')
        throw new DOMException('Storage full', 'QuotaExceededError')
      return put.apply(this, args)
    }
    try {
      let requests = 0
      const stream = pump.stream({
        lease,
        file: item,
        start: 1,
        end: 3,
        budget: 5,
        signal: new AbortController().signal,
        async fetchPart() {
          requests++
          return Uint8Array.of(8, 9)
        },
      })
      const bytes = Array.from(new Uint8Array(await new Response(stream).arrayBuffer()))
      const { total, pinned } = await repo.usage(lease)
      return { bytes, requests, total, pinned }
    } finally {
      IDBObjectStore.prototype.put = put
    }
  })
  assert.deepEqual(result, { bytes: [8, 9], requests: 0, total: 5, pinned: 4 })
})

test('hard quota releases one bounded LRU batch and preserves pins across failed retries', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const budget = 64 * 1024 ** 2
    const bytes = new Uint8Array(PART_SIZE).fill(19)
    async function fill(scope, sizes) {
      const lease = await repo.activate(scope, 1)
      for (const [i, size] of sizes.entries()) {
        const item = file(String(i), size * PART_SIZE)
        for (let offset = 0; offset < item.size; offset += PART_SIZE)
          if (!(await repo.put(lease, item, offset, bytes, budget))) throw Error('Setup failed')
        if (i === 0) await repo.pin(lease, 'fixed', [item])
      }
      return lease
    }
    const a = await fill('small', [1, 2, 2, 2, 1, 1, 1])
    const b = await fill('large', Array(9).fill(8))
    // The last committed file is now older by LRU than the other unpinned files.
    for (const i of [1, 2, 3]) await repo.read(a, file(String(i), 2 * PART_SIZE), 0, 1)
    for (const i of [4, 5]) await repo.read(a, file(String(i), PART_SIZE), 0, 1)
    const store = (lease, id) => repo.put(lease, file(id, PART_SIZE), 0, bytes, budget)
    const inspect = async (lease) => {
      const { total, pinned } = await repo.usage(lease)
      const ids = (await repo.catalog(lease)).map((row) => row.file.id).sort()
      return [total / PART_SIZE, pinned / PART_SIZE, ids]
    }
    let full = true
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (full) throw new DOMException('Storage full', 'QuotaExceededError')
      return put.apply(this, args)
    }
    try {
      const failed = [await store(a, 'x'), await store(a, 'y'), await store(b, 'z')]
      const small = await inspect(a)
      const large = await inspect(b)
      full = false
      const recovered = await store(a, 'new')
      full = true
      const retry = await store(a, 'over')
      return { failed, small, large, recovered, retry, after: await inspect(a) }
    } finally {
      IDBObjectStore.prototype.put = put
    }
  })
  assert.deepEqual(result, {
    failed: [false, false, false],
    small: [4, 1, ['0', '4', '5', '6']], // Exactly 60% reclaimed.
    large: [40, 8, ['0', '5', '6', '7', '8']], // Exactly 16 MiB reclaimed.
    recovered: true,
    retry: false,
    after: [5, 1, ['0', '4', '5', '6', 'new']],
  })
})

test('an epoch change queued during a quota failure prevents the old retry', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const old = await repo.activate('rotate', 1)
    const put = IDBObjectStore.prototype.put
    const store = (lease, id) => repo.put(lease, file(id, PART_SIZE), 0, new Uint8Array(PART_SIZE), 8 * PART_SIZE)
    for (const id of ['first', 'second', 'last']) await store(old, id)
    let rotation
    IDBObjectStore.prototype.put = function (...args) {
      if (!rotation && this.name === 'parts') {
        rotation = repo.activate(old.scope, 2)
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
    try {
      const stale = await store(old, 'interrupted')
      const next = await rotation
      const saved = await store(next, 'fresh')
      return [
        stale,
        saved,
        (await repo.current(old.scope)).access,
        (await repo.catalog(next)).map((r) => r.file.id),
      ]
    } finally {
      IDBObjectStore.prototype.put = put
    }
  })
  assert.deepEqual(result, [false, true, 2, ['fresh']])
})

test('the catalog returns scoped metadata and unique pins; a compressed file still costs its logical bytes', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('a', 1),
      other = await repo.activate('b', 1)
    const item = file('zero', PART_SIZE, 'video')
    await repo.put(lease, { ...item, name: 'omit me' }, 0, new Uint8Array(PART_SIZE), PART_SIZE)
    await repo.put(other, file('other'), 0, Uint8Array.of(1), 8)
    await repo.pin(lease, 'page-one', [item, item])
    await repo.pin(lease, 'page-two', [item])
    const trimmed = await repo.trim(lease, 32)
    const written = await repo.put(lease, file('new'), 0, Uint8Array.of(1), 32)
    // Count native IndexedDB calls; leave all operations and results intact.
    let payloadReads = 0
    for (const method of ['get', 'getAll', 'openCursor']) {
      const original = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name === 'parts') payloadReads++
        return original.apply(this, args)
      }
    }
    const list = await repo.catalog(lease)
    await repo.pin(lease, 'page-one', [])
    const remaining = await repo.catalog(lease)
    await repo.clear('a')
    return [trimmed, written, list, remaining[0].pages, await repo.catalog(lease), payloadReads]
  })
  const size = 512 * 1024
  assert.deepEqual(result, [
    size,
    false,
    [
      {
        file: { id: 'zero', size, kind: 'video', etag: '"one"' },
        stored: size,
        pages: ['page-one', 'page-two'],
      },
    ],
    ['page-two'],
    [],
    0,
  ])
})

test('retention crosses metadata batches and an unchanged keep set does not invalidate a pending download', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const lease = await repo.activate('a', 7)
    const ids = Array.from({ length: 280 }, (_, i) => 'f' + String(i).padStart(3, '0'))
    const ok = await Promise.all(ids.map((id, n) => repo.put(lease, file(id), 0, Uint8Array.of(n % 251), 300)))
    const token = (await repo.read(lease, file('extra'), 0, 1)).writeRevision
    await repo.retain(lease, ids)
    const saved = await repo.put(lease, file('extra'), 0, Uint8Array.of(9), 300, token)
    await repo.retain(lease, ['f001', 'f260', 'f279'])
    const list = await repo.catalog(lease)
    const bytes = await Promise.all(list.map((row) => read(lease, row.file, 0, 1)))
    return [ok.every(Boolean), saved, list.map((row) => row.file.id), bytes, (await repo.usage(lease)).total]
  })
  assert.deepEqual(result, [true, true, ['f001', 'f260', 'f279'], [[1], [9], [28]], 3])
})

test(
  'deletion in another tab retires a worker download and all later pulls of its followers',
  { timeout: 12000 },
  async (t) => {
    const [page, owner] = await fixture(t, 2)
    const lease = await owner.evaluate(() => repo.activate('a', 9))
    for (const action of ['remove', 'retain', 'pending', 'clear']) {
      if (action === 'retain') {
        await owner.evaluate(
          (lease) => repo.put(lease, file('movie', PART_SIZE + 1), 3, Uint8Array.of(1), 16),
          lease,
        )
      }
      await page.evaluate(
        async ({ source, lease }) => {
          const run = async (lease) => {
            const fileInfo = file('movie', PART_SIZE + 1)
            let release
            const gate = new Promise((resolve) => {
              release = resolve
            })
            onmessage = () => release()
            const start = async (end) => {
              const stream = pump.stream({
                lease,
                file: fileInfo,
                budget: fileInfo.size,
                start: 0,
                end,
                signal: new AbortController().signal,
                async fetchPart(start, end) {
                  if (!start) postMessage('waiting')
                  await gate
                  return new Uint8Array(end - start).fill(2)
                },
              })
              let count = 0
              try {
                for await (const part of stream) count += part.length
                return count
              } catch (error) {
                return error.name
              }
            }
            const result = await Promise.all([start(3), start(fileInfo.size)])
            repo.close()
            postMessage(result)
          }
          const script = source + '\n(' + run.toString() + ')(' + JSON.stringify(lease) + ')'
          const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
          const worker = new Worker(url)
          URL.revokeObjectURL(url)
          const receive = () =>
            new Promise((resolve, reject) => {
              worker.onmessage = (event) => resolve(event.data)
              worker.onerror = (event) => reject(Error(event.message))
            })
          if ((await receive()) !== 'waiting') throw Error('Worker did not request the first gap')
          window.resume = async () => {
            const reply = receive()
            worker.postMessage('resume')
            try {
              return await reply
            } finally {
              worker.terminate()
            }
          }
        },
        { source: outputFiles[0].text, lease },
      )
      await owner.evaluate(
        async ({ action, lease }) => {
          if (action === 'remove') await repo.remove(lease, 'movie')
          if (action === 'retain') await repo.retain(lease, [])
          if (action === 'pending') {
            // The first part has not yet created a catalog entry. Only the
            // confirmed page delta identifies this lost source across tabs.
            if ((await repo.catalog(lease)).length) throw Error('expected an empty catalog')
            await repo.retain(lease, [], ['movie'], { revision: 10, current: () => true })
          }
          if (action === 'clear') await repo.clear(lease.scope)
        },
        { action, lease },
      )
      const received = await page.evaluate(() => window.resume())
      assert.deepEqual(received, action === 'clear' ? ['AbortError', 'AbortError'] : [3, 512 * 1024 + 1])
      assert.deepEqual(await owner.evaluate((lease) => repo.catalog(lease), lease), [])
      if (action !== 'clear') {
        const refreshed = await owner.evaluate(async (lease) => {
          const f = file('movie', PART_SIZE + 1)
          const stream = pump.stream({
            lease,
            file: f,
            budget: 16,
            start: 0,
            end: 1,
            signal: new AbortController().signal,
            fetchPart: async () => Uint8Array.of(7),
          })
          await stream.getReader().read()
          const hit = await read(lease, f, 0, 1)
          await repo.remove(lease, f.id)
          return hit
        }, lease)
        assert.deepEqual(refreshed, [7])
      }
    }
  },
)

test(
  'a queued first request and a stream starting on a hit keep their original write revision',
  { timeout: 12000 },
  async (t) => {
    const [client, other] = await fixture(t, 2)
    const lease = await other.evaluate(() => repo.activate('queue', 1))
    await client.evaluate(async (lease) => {
      let unblock,
        ready,
        count = 0
      const gate = new Promise((resolve) => {
        unblock = resolve
      })
      const started = new Promise((resolve) => {
        ready = resolve
      })
      const reader = (id, end, fetchPart) =>
        pump
          .stream({
            lease,
            file: file(id),
            start: 0,
            end,
            budget: 32,
            signal: new AbortController().signal,
            fetchPart,
          })
          .getReader()
      await repo.put(lease, file('partial'), 0, Uint8Array.of(1), 32)
      const hit = reader('partial', 2, async () => Uint8Array.of(2))
      if ((await hit.read()).value[0] !== 1) throw Error('Expected cached prefix')
      const busy = [1, 2, 3, 4].map((i) =>
        reader('busy-' + i, 1, async () => {
          if (++count === 4) ready()
          await gate
          return Uint8Array.of(i)
        }).read(),
      )
      await started
      const queued = reader('queued', 1, async () => Uint8Array.of(9)).read()
      await repo.current(lease.scope)
      window.finishReads = async () => {
        unblock()
        await Promise.all(busy)
        return [(await queued).value[0], (await hit.read()).value[0]]
      }
    }, lease)
    await other.evaluate(async (lease) => {
      await repo.remove(lease, 'queued')
      await repo.remove(lease, 'partial')
    }, lease)
    assert.deepEqual(await client.evaluate(() => window.finishReads()), [9, 2])
    const ids = await other.evaluate(async (lease) => (await repo.catalog(lease)).map((row) => row.file.id), lease)
    assert.ok(!ids.includes('queued') && !ids.includes('partial'))
  },
)

test('a hard quota still permits trimming unpinned parts and accounting for the next write', async (t) => {
  const [page] = await fixture(t)
  const cdp = await page.context().newCDPSession(page)
  const quota = (quotaSize) => cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize })
  // Bound Chromium's initial reservation. The failed part exhausts it before trim.
  await quota(256 * 1024)
  const lease = await page.evaluate(async () => {
    const lease = await repo.activate('trim', 4)
    for (const id of ['fixed', 'old'])
      if (!(await repo.put(lease, file(id, 1), 0, Uint8Array.of(7), 2))) throw Error('seed failed')
    if (!(await repo.pin(lease, 'page', [file('fixed', 1)]))) throw Error('pin failed')
    return lease
  })
  try {
    await quota(1)
    const result = await page.evaluate(async (lease) => {
      const saved = await repo.put(lease, file('large', PART_SIZE), 0, new Uint8Array(PART_SIZE), PART_SIZE + 2)
      const db = await request(indexedDB.open('boundless-media-v1'))
      try {
        // Prove that even rewriting the same counter aborts the native transaction.
        const tx = db.transaction('scopes', 'readwrite')
        const outcome = new Promise((resolve) => {
          tx.onabort = () => resolve(tx.error?.name)
          tx.oncomplete = () => resolve('committed')
        })
        const scopes = tx.objectStore('scopes')
        scopes.put(await request(scopes.get(lease.scope)))
        const error = await outcome
        const kept = await repo.trim(lease, 0)
        const parts = await request(db.transaction('parts').objectStore('parts').count())
        const peek = (id) => read(lease, file(id, 1), 0, 1)
        return [saved, error, kept, parts, await peek('fixed'), await peek('old')]
      } finally {
        db.close()
      }
    }, lease)
    assert.deepEqual(result, [false, 'QuotaExceededError', 1, 1, [7], { gap: 1 }])
  } finally {
    await quota()
  }
  await page.reload()
  const restored = await page.evaluate(async (lease) => {
    // Exactly enough room for the pinned byte and the next two bytes.
    const saved = await repo.put(lease, file('fresh', 2), 0, Uint8Array.of(8, 9), 3)
    const { total, files, pinned } = await repo.usage(lease)
    return [saved, total, files, pinned, await repo.trim(lease, 3), await read(lease, file('fresh', 2), 0, 2)]
  }, lease)
  assert.deepEqual(restored, [true, 3, 2, 1, 3, [8, 9]])
})
test('an unrelated deletion cannot cancel another file, and expired write history cannot restore old bytes', async (t) => {
  const [reader, owner] = await fixture(t, 2)
  const lease = await reader.evaluate(() => repo.activate('gallery', 17))
  const ticket = (id) =>
    reader.evaluate(async ([lease, id]) => (await repo.read(lease, file(id, 1), 0, 1)).writeRevision, [lease, id])
  const commit = (id, revision) =>
    reader.evaluate(
      ([lease, id, revision]) => repo.put(lease, file(id, 1), 0, Uint8Array.of(42), 127, revision),
      [lease, id, revision],
    )
  const removed = await ticket('gone')
  const live = await ticket('live')
  await owner.evaluate(async (lease) => {
    await repo.remove(lease, 'gone')
    await repo.retain(lease, ['live'], ['gone', 'live', 'earlier'], { revision: 9, current: () => true })
    await repo.remove(lease, 'other')
  }, lease)
  assert.equal(await commit('gone', removed), false)
  assert.equal(await commit('live', live), true)
  const fresh = await ticket('gone')
  assert.equal(await commit('gone', fresh), true)
  const latest = await ticket('later')
  await owner.evaluate(async (lease) => {
    await repo.remove(lease, 'gone')
    for (let n = 0; n < 70; n++) await repo.remove(lease, 'removed' + n)
  }, lease)
  // A stream older than all remaining records must restart. Reading a
  // fresh gap still admits new data and never resurrects a cached hit.
  assert.equal(await commit('later', latest), false)
  assert.equal(await commit('gone', fresh), false)
  assert.equal(await commit('later', await ticket('later')), true)
  assert.deepEqual(
    await owner.evaluate(async (lease) => (await repo.catalog(lease)).map((row) => row.file.id).sort(), lease),
    ['later', 'live'],
  )
})

test('oversized video slides across 21 GiB seeks without evicting its header, other files or pins', async (t) => {
  const [page] = await fixture(t)
  const actual = await page.evaluate(async () => {
    const lease = await repo.activate('seek', 1)
    const n = PART_SIZE,
      offset = 21 * 1024 ** 3,
      budget = 24 * n
    const movie = file('movie', 25 * 1024 ** 3, 'video')
    const put = (at, b, size = n) => repo.put(lease, movie, at, new Uint8Array(size).fill(b), budget)
    for (const name of ['pinned', 'small']) await repo.put(lease, file(name), 0, new Uint8Array(8), budget)
    await repo.pin(lease, 'page', [file('pinned')])
    const writes = [await put(0, 1), await put(offset, 2), await put(offset + n, 3)]
    writes.push(await put(offset, 4, 1), await put(offset + 2 * n, 5))
    const samples = await Promise.all(
      [0, offset, offset + n, offset + 2 * n].map((at) => read(lease, movie, at, at + 1)),
    )
    const { total, pinned, files } = await repo.usage(lease)
    const ticket = await repo.writeRevision(lease)
    await repo.remove(lease, movie.id)
    const stale = await repo.put(lease, movie, offset, Uint8Array.of(1), budget, ticket)
    return [writes, samples, total, pinned, files, stale, (await repo.usage(lease)).total]
  })
  const n = 512 * 1024
  assert.deepEqual(actual, [
    [true, true, true, true, true],
    [[1], [4], { gap: 21 * 1024 ** 3 + n + 1 }, [5]],
    3 * n + 16,
    8,
    3,
    false,
    16,
  ])
})

test('oversized ranges respect actual room and bypass storage when streaming a larger piece', async (t) => {
  const [page] = await fixture(t)
  const actual = await page.evaluate(async () => {
    const lease = await repo.activate('tight', 3)
    const budget = 32,
      movie = file('movie', 25 * 1024 ** 3),
      start = 21 * 1024 ** 3 - 2
    const write = (at, b, size) => repo.put(lease, movie, at, new Uint8Array(size).fill(b), budget)
    await repo.put(lease, file('small', 28), 0, new Uint8Array(28).fill(9), budget)
    const flags = [await write(start, 1, 4), await write(start + 2, 2, 4), await write(start + 3, 3, 4)]
    const stream = (at, length, cacheOnly) =>
      pump
        .stream({
          lease,
          file: movie,
          budget,
          start: at,
          end: at + length,
          cacheOnly,
          signal: new AbortController().signal,
          fetchPart: async (from, to) => new Uint8Array(to - from).fill(7),
        })
        .getReader()
        .read()
    const online = await stream(0, 5, false)
    const offline = await stream(start + 3, 4, true)
    const tooLarge = await read(lease, movie, 0, 1)
    const small = await read(lease, file('small', 28), 0, 1)
    const full = (await repo.usage(lease)).total
    await repo.remove(lease, movie.id)
    await repo.put(lease, file('extra', 2), 0, Uint8Array.of(8, 8), budget)
    flags.push(await write(0, 4, 3), await write(0, 4, 2))
    const { total, files } = await repo.usage(lease)
    return [flags, Array.from(online.value), Array.from(offline.value), tooLarge, small, full, total, files]
  })
  assert.deepEqual(actual, [
    [true, true, true, false, true],
    [7, 7, 7, 7, 7],
    [3, 3, 3, 3],
    { gap: 1 },
    [9],
    32,
    32,
    3,
  ])
})

test('oversized files tolerate budget changes, pinned old bytes and hundreds of sparse probes', async (t) => {
  const [page] = await fixture(t)
  const actual = await page.evaluate(async () => {
    const lease = await repo.activate('adjust', 3)
    const movie = file('movie', 25 * 1024 ** 3, 'video'),
      start = 21 * 1024 ** 3
    const put = (at, budget, n, size = 1) => repo.put(lease, movie, at, new Uint8Array(size).fill(n), budget)
    const pin = file('pin', 64)
    await repo.put(lease, pin, 0, new Uint8Array(64).fill(4), 128)
    await repo.pin(lease, 'page', [pin])
    const refused = await repo.put(lease, pin, 0, Uint8Array.of(0), 32)
    const stored = await read(lease, pin, 0, 1)
    await put(0, 128, 1)
    await put(start, movie.size + 64, 2, 128)
    await put(start + PART_SIZE, 128, 3, 15)
    const shrunk = (await repo.usage(lease)).total
    // A normal write has no window. Even if all these tiny reads fit by
    // byte count, the next downsize must bound their metadata too.
    await put(start + 2 * PART_SIZE, movie.size + 64, 2)
    for (let i = 0; i < 220; i++) {
      if (!(await put(start + i * PART_SIZE, 1024 ** 3, i))) throw Error('sparse probe refused')
    }
    const latest = start + 219 * PART_SIZE
    const db = await request(indexedDB.open('boundless-media-v1'))
    const count = await request(db.transaction('parts').objectStore('parts').count())
    db.close()
    const { total, pinned } = await repo.usage(lease)
    return [
      refused,
      stored,
      shrunk,
      await read(lease, movie, 0, 1),
      await read(lease, movie, latest, latest + 1),
      count,
      total,
      pinned,
    ]
  })
  const [refused, stored, shrunk, head, last, slots, total, pinned] = actual
  assert.deepEqual([refused, stored, shrunk, head, last, pinned], [false, [4], 80, [1], [219], 64])
  assert.ok(slots <= 131 && total === slots - 1 + pinned)
})

test('oversized quota failure cannot trigger any LRU pressure retry or lose the previous window', async (t) => {
  const [page] = await fixture(t)
  const actual = await page.evaluate(async () => {
    const lease = await repo.activate('pressure', 3)
    const n = PART_SIZE,
      budget = n * 8,
      movie = file('movie', 25 * 1024 ** 3)
    const data = new Uint8Array(n).fill(3)
    for (const id of ['first', 'second', 'last']) await repo.put(lease, file(id, n), 0, data, budget)
    await repo.put(lease, movie, 0, data, budget)
    const original = IDBObjectStore.prototype.put
    let attempts = 0
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'parts') {
        attempts++
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return original.apply(this, args)
    }
    try {
      const saved = await repo.put(lease, movie, 21 * 1024 ** 3, data, budget)
      const { total, files } = await repo.usage(lease)
      return [saved, attempts, total / n, files, await read(lease, movie, 0, 1)]
    } finally {
      IDBObjectStore.prototype.put = original
    }
  })
  assert.deepEqual(actual, [false, 1, 4, 4, [3]])
})

test('a primary directory refresh keeps physical ranges once, but stale leases and real permission changes retire them', async (t) => {
  const [page, other] = await fixture(t, 2)
  const original = await page.evaluate(async () => {
    const lease = await repo.activate('main', 7)
    const asset = file('cover', 4, 'image')
    await repo.put(lease, asset, 0, Uint8Array.of(1, 2, 3, 4), 32)
    await repo.pin(lease, 'page', [asset])
    return lease
  })
  const result = await other.evaluate(async () => {
    const first = await repo.activate('main', 9, () => true, 7)
    const movie = file('movie', 8, 'video')
    await repo.put(first, movie, 2, Uint8Array.of(5, 6), 32)
    const second = await repo.activate('main', 10, () => true, 7)
    const db = await request(indexedDB.open('boundless-media-v1'))
    const tx = db.transaction(['parts', 'scopes'])
    const [keys, marker] = await Promise.all([
      request(tx.objectStore('parts').getAllKeys()),
      request(tx.objectStore('scopes').get('main')),
    ])
    db.close()
    return {
      bytes: await read(second, movie, 2, 4),
      usage: await repo.usage(second),
      physical: keys.map((k) => k[1]),
      // A previous tab cannot acquire the new cursor and invent a second physical prefix.
      legacyCompatible: !!marker.generation || marker.access <= Number.MAX_SAFE_INTEGER,
      access: (await repo.partitions()).map((v) => v.lease.access),
    }
  })
  assert.deepEqual(result, {
    bytes: [5, 6],
    usage: { total: 6, pinned: 4, files: 2, byKind: { image: 4, audio: 0, video: 2, file: 0 } },
    physical: [7, 7],
    legacyCompatible: false,
    access: [10],
  })
  const checks = await page.evaluate(async (old) => {
    const image = file('cover', 4, 'image')
    const stale = await repo.read(old, image, 0, 4)
    const rejected = await repo.put(old, image, 0, Uint8Array.of(1), 32)
    await repo.remove(old, image.id)
    const fallback = await repo.activate('main', 8).then(() => false, () => true)
    const same = await repo.current('main')
    const bytes = await read(same, image, 0, 4)
    const mixed = await repo.activate('main', 12, () => true, 11)
    return [stale.hit, rejected, fallback, bytes, (await repo.usage(mixed)).total,
      mixed.generation !== same.generation, (await repo.catalog(mixed)).length]
  }, original)
  assert.deepEqual(checks, [false, false, true, [1, 2, 3, 4], 0, true, 0])
})

test('partial page pins retain the skipped IDs only for the matching page and version', async (t) => {
  const [page] = await fixture(t)
  const result = await page.evaluate(async () => {
    const scope = await repo.activate('partial', 1)
    const x = file('file-x', 1)
    const y = file('file-y', 1)
    for (const item of [x, y]) await repo.put(scope, item, 0, Uint8Array.of(8), 32)
    const pin = (page, files, skipped) => repo.pin(scope, page, files, undefined, skipped)
    const witnesses = async () => (await repo.catalog(scope)).flatMap((row) =>
      (row.skippedByPage ?? []).map(([page, skipped]) => [row.file.id, page, skipped]))
    const flags = [
      await pin('one', [x, y, x], ['huge']),
      await pin('two', [x], ['other']),
      await pin('one', [x, { ...x, size: 8 }], []),
      await pin('one', [x], [x.id]),
      await pin('one', [], ['huge']),
    ]
    const before = await witnesses()
    await pin('one', [y, x], ['moved'])
    const moved = await witnesses()
    await pin('one', [x, y], [])
    const complete = await witnesses()
    await pin('two', [], [])
    const after = await witnesses()
    return { flags, before, moved, complete, after, pinned: (await repo.usage(scope)).pinned }
  })
  assert.deepEqual(result, {
    flags: [true, true, false, false, false],
    before: [['file-x', 'one', ['huge']], ['file-x', 'two', ['other']]],
    moved: [['file-x', 'two', ['other']], ['file-y', 'one', ['moved']]],
    complete: [['file-x', 'two', ['other']]],
    after: [],
    pinned: 2,
  })
})
