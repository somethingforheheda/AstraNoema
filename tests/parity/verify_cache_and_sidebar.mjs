// Opt-in regression suite. Use only throwaway fixtures and browser contexts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function stats(page, id) {
  return page.evaluate(async (pageId) => {
    const read = (req) =>
      new Promise((ok, fail) => {
        req.onsuccess = () => ok(req.result)
        req.onerror = () => fail(req.error)
      })
    if (!(await indexedDB.databases()).some((d) => d.name === 'boundless-team-cache-v1'))
      return { scopes: 0, pages: 0, dbs: 0 }
    const db = await read(indexedDB.open('boundless-team-cache-v1'))
    try {
      const tx = db.transaction(['meta', 'pages', 'dbs'])
      const [metadata, rows, dbs] = await Promise.all([
        read(tx.objectStore('meta').getAll()),
        read(tx.objectStore('pages').getAll()),
        read(tx.objectStore('dbs').count()),
      ])
      const row = rows.find((r) => r.id === pageId)
      const meta = metadata.find((m) => m.pageOrder?.includes(pageId))
      return {
        scopes: metadata.length,
        pages: rows.length,
        dbs,
        version: row?.version,
        manifest: meta?.versions.pages[pageId],
        title: row?.value?.title,
      }
    } finally {
      db.close()
    }
  }, id)
}

async function settle(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}
async function checkAnchor(page, id) {
  const row = page.locator('#sidebar [data-section="private"] [data-page="' + id + '"]')
  assert.equal(await row.count(), 1)
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await settle(page)
  const first = await row.boundingBox()
  assert.ok(first && first.y > 0 && first.y < 900)
  for (const opening of [true, false]) {
    await row.locator('.side-ico').click()
    await settle(page)
    const after = await row.boundingBox()
    assert.ok(after && Math.abs(after.y - first.y) <= 2, 'sidebar moved at ' + id)
    const children = page.locator('#sidebar [data-section="private"] [data-parent-id="' + id + '"]')
    assert.equal(await children.count(), opening ? 1 : 0)
  }
}

await withWorkspace(async (baseUrl, browser) => {
  const { cookie, authenticated: auth } = await newOwner(baseUrl)
  async function api(action, fields = {}) {
    const response = await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ action, ...fields }),
    })
    assert.equal(response.status, 200, action)
    return response.json()
  }
  const initial = await api('sync')
  // Seed 260 root pages + 260 children = 520 pages
  const now = Date.now()
  const rootIds = []
  const batch = {}
  for (let i = 0; i < 260; i++) {
    const id = 'vroot_' + String(i).padStart(4, '0')
    rootIds.push(id)
    batch[id] = {
      id,
      parent: null,
      title: `验证根页面 ${String(i + 1).padStart(3, '0')}`,
      created: now - i * 1000,
      updated: now - i * 1000,
      icon: '📄',
      blocks: [{ id: `b_${id}_0`, type: 'text', html: `正文内容 ${i + 1}。`.repeat(4) }],
      props: {},
    }
  }
  for (let i = 0; i < 260; i++) {
    const id = 'vsub_' + String(i).padStart(4, '0')
    batch[id] = {
      id,
      parent: rootIds[i],
      title: `验证子页面 ${String(i + 1).padStart(3, '0')}`,
      created: now - (300 + i) * 1000,
      updated: now - (300 + i) * 1000,
      icon: '',
      blocks: [{ id: `b_${id}_0`, type: 'text', html: `子页面内容 ${i + 1}` }],
      props: {},
    }
  }

  await api('commit', {
    since: initial.rev,
    access: initial.access,
    versions: { pages: {}, dbs: {} },
    delta: { pages: batch },
    request: randomUUID(),
    label: 'seed',
  })
  const [a, b] = rootIds
  await api('link', { page: a, role: 1 })
  const code = (await api('sharing', { page: a })).public.code
  const publicPage = await openPage(browser, baseUrl)
  await publicPage.goto(baseUrl + '/s/' + code + '/#/' + a)
  await waitForEditor(publicPage, a)
  await publicPage.waitForTimeout(400)
  assert.equal((await stats(publicPage)).scopes, 0)
  await publicPage.context().close()
  await api('link', { page: a, role: 0 })
  const url = baseUrl + '/#/' + a
  const page = await openPage(browser, baseUrl, cookie)
  const title = page.locator('#scroll .page-title').first()
  const syncs = []
  page.on('response', async (r) => {
    if (r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'sync') {
      const bytes = await r.body().catch(() => null)
      if (bytes && r.ok()) syncs.push({ full: JSON.parse(bytes.toString()).full, bytes: bytes.length })
    }
  })
  await page.goto(url)
  await waitForEditor(page, a)
  await page.waitForTimeout(700)
  const cold = syncs[0]
  assert.equal(cold.full, true)
  const first = await stats(page, a)
  assert.ok(first.pages >= 520 && first.scopes === 1)
  assert.equal(first.title, batch[a].title)
  const reload = async () => {
    syncs.length = 0
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForEditor(page, a)
    await page.waitForTimeout(350)
  }
  await reload()
  assert.equal(syncs[0].full, false)
  assert.ok(syncs[0].bytes < cold.bytes * 0.05)
  console.log('Cold write, warm delta and public isolation passed')

  const rows = page.locator('#sidebar [data-section="private"] .side-page')
  assert.equal(await rows.count(), 120)
  // The first visit may replace the empty Recents section.
  await page.locator('#sidebar [data-section="private"] [data-page="' + rootIds[14] + '"]').click()
  await waitForEditor(page, rootIds[14])
  const scroller = await page.locator('#sidebar .side-list').elementHandle()
  for (const pid of rootIds.slice(15, 17)) {
    await page.locator('#sidebar [data-section="private"] [data-page="' + pid + '"]').click()
    await waitForEditor(page, pid)
  }
  assert.ok(await scroller.evaluate((el) => el === document.querySelector('#sidebar .side-list')))
  assert.equal(await page.locator('.recent-pages .side-page').first().getAttribute('data-page'), rootIds[16])
  const rename = async (id, name) => {
    const state = await api('sync')
    const p = { ...state.doc.pages[id], title: name, updated: Date.now() }
    return api('commit', {
      since: state.rev,
      access: state.access,
      versions: { pages: { [id]: state.versions.pages[id] }, dbs: {} },
      delta: { pages: { [id]: p } },
      request: randomUUID(),
      label: 'remote',
    })
  }
  for (const pos of [120, 180, 240]) {
    if ((await rows.count()) <= pos)
      await page.locator('#sidebar [data-section="private"] .side-load-more').evaluate((el) => el.click())
    const id = rootIds[pos]
    await checkAnchor(page, id)
    const row = page.locator('#sidebar [data-section="private"] [data-page="' + id + '"]')
    const before = await row.boundingBox()
    const name = 'Updated entry ' + (pos + 1)
    await rename(id, name)
    await row.getByText(name, { exact: true }).waitFor()
    await settle(page)
    assert.ok(Math.abs((await row.boundingBox()).y - before.y) <= 2, 'rename moved row ' + id)
  }
  console.log('Sidebar navigation and second/third batches passed')

  await page.goto(url)
  await reload()
  const waitTitle = (tab, name) =>
    tab.waitForFunction((s) => document.querySelector('#scroll .page-title')?.textContent === s, name)
  // Lose one cache transaction. A subsequent unrelated write must not
  // stamp the old title with a newer version.
  await page.evaluate(() => {
    const tx = IDBDatabase.prototype.transaction
    window.misses = 0
    IDBDatabase.prototype.transaction = function (stores, mode, ...opts) {
      if (this.name === 'boundless-team-cache-v1' && mode === 'readwrite' && !window.misses++) {
        throw new DOMException('test write failure', 'QuotaExceededError')
      }
      return tx.call(this, stores, mode, ...opts)
    }
  })
  await rename(a, 'Updated A')
  await waitTitle(page, 'Updated A')
  await page.waitForFunction(() => window.misses > 0)
  await rename(b, 'Updated B')
  await page.waitForTimeout(570)
  const after = await stats(page, a)
  assert.equal(after.title, 'Updated A')
  assert.equal(after.manifest, after.version)
  await reload()
  assert.equal(await title.textContent(), 'Updated A')
  const acknowledged = page.waitForResponse(
    (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'commit',
  )
  await page.locator('#scroll [data-bid="b_vroot_0000_0"] .rich').first().fill('Body only')
  assert.ok((await acknowledged).ok())
  const final = (await api('sync')).doc.pages[a]
  assert.equal(final.title, 'Updated A')
  assert.equal(final.blocks[0].html, 'Body only')
  console.log('Failed transaction, next delta and body-only edit passed')

  // A real but delayed full reply is allowed to arrive after a newer tab saved.
  const fast = await openPage(browser, baseUrl, cookie)
  const slow = await fast.context().newPage()
  const captured = Promise.withResolvers(),
    release = Promise.withResolvers()
  let seen = false
  await slow.route('**/api/team', async (route) => {
    if (route.request().postDataJSON().action !== 'sync') return route.continue()
    if (seen) return route.abort()
    seen = true
    const response = await route.fetch()
    captured.resolve()
    await release.promise
    return route.fulfill({ response })
  })
  try {
    await slow.goto(url, { waitUntil: 'commit' })
    await Promise.race([
      captured.promise,
      new Promise((_, reject) => setTimeout(() => reject(Error('missing initial sync')), 7000).unref()),
    ])
    await rename(a, 'Fresh A')
    await fast.goto(url)
    await waitTitle(fast, 'Fresh A')
    await fast.waitForTimeout(500)
    assert.equal((await stats(fast, a)).title, 'Fresh A')
    release.resolve()
    await waitForEditor(slow, a)
    await slow.waitForTimeout(500)
    assert.equal((await stats(fast, a)).title, 'Fresh A')
    await slow.close()
    await rename(b, 'Fresh B')
    await fast.waitForTimeout(600)
    await fast.reload()
    await waitForEditor(fast, a)
    assert.equal(await fast.locator('#scroll .page-title').first().textContent(), 'Fresh A')
  } finally {
    release.resolve()
    await fast.context().close()
  }
  console.log('Two-tab ordering passed')

  // A cold expired session cannot leave earlier account data in the browser.
  const other = await openPage(browser, baseUrl, cookie)
  const isolated = other.context()
  await other.goto(url)
  await waitForEditor(other, a)
  await other.waitForTimeout(550)
  assert.ok((await stats(other)).pages >= 520)
  await other.close()
  await isolated.clearCookies()
  const loggedOut = await isolated.newPage()
  await loggedOut.goto(baseUrl)
  await loggedOut.waitForSelector('.bl-gate')
  assert.equal((await stats(loggedOut)).pages, 0)
  await isolated.close()
  const created = await api('workspace-create', { name: 'Other workspace', icon: '📚' })
  const workspace = created.workspace?.id || created.id
  assert.ok(workspace)
  const secondary = await page.context().newPage()
  await secondary.goto(baseUrl + '/w/' + workspace + '/')
  await waitForEditor(secondary)
  await secondary.waitForTimeout(650)
  assert.equal((await stats(secondary)).scopes, 2)
  await secondary.locator('#sidebar .bl-ws-top').click()
  await secondary.getByText('退出登录', { exact: true }).first().click()
  await secondary.waitForSelector('.bl-gate')
  await page.waitForSelector('.bl-gate')
  await page.waitForTimeout(400)
  const cleared = await stats(secondary)
  assert.equal(cleared.scopes + cleared.pages + cleared.dbs, 0)
  console.log('Expired session and cross-workspace logout passed')
})
