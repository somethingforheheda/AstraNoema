// Two disposable editors, one authorized workspace. IndexedDB may accelerate a
// lookup but can't grant access, represent a draft or become a source of hits.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { withWorkspace, waitForEditor } from './browser.mjs'
import { note, text, setup, soon } from './collab-fixture.mjs'

function inspect(page, id, damage = false) {
  return page.evaluate(async ({ id, damage }) => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await result(indexedDB.open('boundless-team-cache-v1'))
    try {
      const tx = db.transaction(['meta', 'pages'], damage ? 'readwrite' : 'readonly')
      const [meta] = await result(tx.objectStore('meta').getAll())
      if (!meta) return
      const key = meta.scopeKey + '\0' + id
      const store = tx.objectStore('pages')
      const row = await result(store.get(key))
      if (!row) return
      if (damage) await result(store.put({ ...row, positions: 'damaged' }, key))
      return { version: row.version, hint: row.positions, source: row.value.blocks.at(-1)?.html }
    } finally { db.close() }
  }, { id, damage })
}

test('persisted filters verify only live matches and repair independently of drafts and page data', async () => withWorkspace(async (base, browser) => {
  const { admin, editor, grant, seed, open } = await setup(base, browser)
  const row = (i, body) => note('k' + i, [
    text('h' + i, '<b>读书摘录</b>'), text('b' + i, body),
  ])
  const chosen = 'k133'
  const term = '蓝桉纸鸢'
  const changed = '穿过海湾'
  const restricted = '云杉桥'
  const pages = Array.from({ length: 360 }, (_, i) => row(i, i === 133 ? '📚 ' + term + ' v2.4' : '车站标记 ' + i))
  for (let i = 0; i < pages.length; i += 180) await seed(editor, pages.slice(i, i + 180))
  await seed(admin, [row(400, restricted)])
  await grant('k400', 4)
  const first = await open('k12')
  const ctx = first.context()
  const errors = []
  await soon(async () => !!(await inspect(first, chosen))?.hint, 'confirmed cache never became available')
  const metadata = await inspect(first, chosen)
  assert.equal(metadata.hint.includes(term), false)
  assert.ok((await inspect(first, 'k400')).hint)
  await first.close()
  const load = async (storage = 'enabled') => {
    const p = await ctx.newPage()
    p.setDefaultTimeout(10000)
    p.on('pageerror', e => errors.push(e.message))
    await p.addInitScript(storage => {
      window.SharedWorker = undefined
      window.probes = { filters: [], exact: [], verified: [], quota: 0 }
      if (storage === 'blocked') Object.defineProperty(window, 'indexedDB', {
        get() { throw new DOMException('Test browser disallows storage', 'SecurityError') },
      })
      if (storage === 'limited') {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (row,...rest) {
          if (this.name === 'pages' && row.id === 'k133' && row.positions) {
            probes.quota++
            throw new DOMException('Test index quota', 'QuotaExceededError')
          }
          return put.call(this,row,...rest)
        }
      }
      window.Worker = class extends Worker {
        postMessage(message,...args) {
          for (const [id,,filter] of message.rows || []) (filter ? probes.filters : probes.exact).push(id)
          for (const [id] of message.confirm || []) probes.verified.push(id)
          return super.postMessage(message,...args)
        }
      }
    }, storage)
    await p.goto(base + '/#/k12')
    await waitForEditor(p, 'k12')
    return p
  }
  const find = async (p, query, expected) => {
    await p.keyboard.press('ControlOrMeta+k')
    await p.locator('.search-box').fill(query)
    await p.locator('.search-results[aria-busy=false]').waitFor({ state: 'attached' })
    const hits = p.locator('.search-item[data-hit]')
    assert.deepEqual(await hits.evaluateAll(items => items.map(e => e.dataset.hit)), expected)
    if (expected.length) assert.equal(await hits.locator('.search-hit').first().textContent(), query)
    await p.keyboard.press('Escape')
  }
  const warm = await load()
  await find(warm, term, [chosen])
  const warmState = await warm.evaluate(() => probes)
  assert.ok(warmState.filters.includes(chosen))
  assert.deepEqual(warmState.verified, [chosen])
  await find(warm, '📚', [chosen])
  await find(warm, 'v2.4', [chosen])
  await find(warm, '鸢', [chosen])
  await find(warm, restricted, ['k400'])
  await inspect(warm, chosen, true)
  await warm.close()

  const repaired = await load()
  await find(repaired, term, [chosen])
  assert.ok(await repaired.evaluate(() => probes.exact.includes('k133')))
  await soon(async () => (await inspect(repaired, chosen))?.hint === metadata.hint, 'index repair failed')
  await repaired.close()
  const head = await editor('sync')
  const previous = head.doc.pages[chosen]
  const update = { ...previous, blocks: [previous.blocks[0], text('b133', changed)] }
  await editor('commit', {
    since:head.rev, access:head.access, request:randomUUID(),
    versions:{ pages:{[chosen]:head.versions.pages[chosen]}, dbs:{} }, delta:{ pages:{[chosen]:update} },
  })
  const revised = await load()
  await find(revised, term, [])
  await find(revised, changed, [chosen])
  const incremental = await revised.evaluate(() => probes)
  assert.ok(incremental.exact.includes(chosen))
  assert.equal(incremental.filters.includes(chosen), false)
  assert.ok(incremental.filters.length >= 359)
  await soon(async () => (await inspect(revised, chosen))?.version > metadata.version, 'new index never committed')
  await grant('k400', 0)
  await soon(async () => !(await inspect(revised,'k400')), 'permission change must remove both the page and its index')
  await find(revised, restricted, [])
  await find(revised, changed, [chosen])
  await revised.close()
  // A failed derived write must not prevent saving the changed page itself.
  const next = await editor('sync')
  const newer = { ...next.doc.pages[chosen], blocks: [text('b133', changed + '。第 2 稿')] }
  await editor('commit', {
    since:next.rev, access:next.access, request:randomUUID(),
    versions:{ pages:{[chosen]:next.versions.pages[chosen]}, dbs:{} }, delta:{ pages:{[chosen]:newer} },
  })
  const limited = await load('limited')
  await find(limited, '第 2 稿', [chosen])
  await soon(async () => (await inspect(limited, chosen))?.source === newer.blocks[0].html, 'page write without index')
  assert.ok(await limited.evaluate(() => probes.quota > 0))
  assert.equal((await inspect(limited, chosen)).hint, undefined)
  await limited.close()
  const denied = await load('blocked')
  await find(denied, changed, [chosen])
  await find(denied, restricted, [])
  assert.equal((await denied.evaluate(() => probes)).filters.length, 0)
  assert.deepEqual(errors, [])
  await ctx.close()
}))
