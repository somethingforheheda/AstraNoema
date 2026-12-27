// Run against a disposable loopback Team site. The service worker, storage,
// editor, permissions, logout and workspace transitions are all real.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'
import { membershipChecks } from './media-membership.mjs'

const chunk = 512 * 1024
const pdf = Buffer.alloc(chunk + 257)
for (let i = 0; i < pdf.length; i++) pdf[i] = (i * 11 + Math.floor(i / 13)) % 251
pdf.write('%PDF-1.7\n')
pdf.write('\n%%EOF', pdf.length - 6)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const script = /^\/bl-[A-Z0-9]{8}\.js\?bn=media-v1$/

await withWorkspace(async (base, browser) => {
  const { headers, authenticated } = await newOwner(base)
  const endpoint = base + '/api/team'
  const owner = async (action, body = {}) => {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...body }),
    })
    assert.equal(r.status, 200, action + ' HTTP ' + r.status)
    return r.json()
  }
  async function upload(bytes, name, mime) {
    const r = await fetch(base + '/api/assets', {
      method: 'POST',
      headers: { ...authenticated, 'Content-Type': mime },
      body: bytes,
    })
    assert.equal(r.status, 200, name)
    return { asset: (await r.json()).id, name, mime, size: bytes.length }
  }
  const image = await upload(png, 'pixel.png', 'image/png')
  const file = await upload(pdf, 'sliced.pdf', 'application/pdf')
  const note = (id, title, ...media) => ({
    id,
    title,
    parent: null,
    created: 1,
    updated: 1,
    props: {},
    blocks: [
      { id: id + '_text', type: 'text', html: 'Local fixture' },
      ...media.map((m, i) => ({
        id: id + '_' + i,
        type: m === image ? 'image' : 'file',
        media: m,
      })),
    ],
  })
  async function commit(pages) {
    const { rev, access, versions } = await owner('sync')
    await owner('commit', { request: randomUUID(), since: rev, access, versions, delta: { pages } })
  }
  await commit({
    landing: note('landing', 'Landing'),
    shelf: note('shelf', 'Asset shelf', image, file),
    shared: note('shared', 'Shared pixel', image),
  })
  const page = await openPage(browser, base)
  const context = page.context()
  context.setDefaultTimeout(12000)
  const failures = [],
    traffic = []
  page.on('pageerror', (e) => failures.push(e.message))
  let holdSync
  await context.route('**/*', async (route) => {
    const req = route.request()
    if (holdSync && req.url() === endpoint && req.postDataJSON()?.action === 'sync') await holdSync.promise
    if (new URL(req.url()).origin === base) return route.continue()
    failures.push('external request')
    return route.abort()
  })
  await context.routeWebSocket('**/*', (socket) => {
    if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) socket.connectToServer()
    else {
      failures.push('external socket')
      void socket.close()
    }
  })
  // Count the worker's origin requests, separately from intercepted renderer
  // responses and explicit foreground page preloads.
  context.on('response', (response) => {
    const req = response.request()
    const id = /\/api\/assets\/([a-f0-9]{64})$/.exec(response.url())?.[1]
    if (!id) return
    const worker = req.serviceWorker()
    traffic.push({
      id,
      method: req.method(),
      status: response.status(),
      worker: !!worker,
      marked: req.headers()['x-boundless-asset-cache'] === '1',
      swResponse: response.fromServiceWorker(),
      bytes: Number(response.headers()['content-length']),
    })
  })
  const post = async (action, data = {}) => {
    const res = await context.request.post(endpoint, { headers, data: { action, ...data } })
    assert.equal(res.status(), 200, action + ' HTTP ' + res.status())
    return res.json()
  }
  const member = { username: 'cache_member', password: randomUUID() }
  const other = { username: 'cache_other', password: randomUUID() }
  async function invite(account, name, join, grant = { kind: 'member', page: 'landing', role: 4 }) {
    const { code } = await owner('invite', grant)
    const data = { ...account, invite: code, name }
    if (join) return post('join', data)
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...data, action: 'join' }),
    })
    assert.equal(res.status, 200)
  }
  await invite(other, 'Other user', false)
  await invite(member, 'Cache user', true)
  const { user, workspace } = await post('sync')
  const actor = user.id
  assert.equal(user.kind, 'member')
  for (const id of ['shelf', 'shared']) await owner('grant', { page: id, target: actor, role: 4 })
  const second = await post('workspace-create', { name: 'Separate space' })

  const settings = page.locator('#dialog .bl-settings-modal')
  const panel = settings.locator('.bl-cache-panel')
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const toggle = panel.getByRole('switch', { name: '附件缓存' })
  async function openStorage() {
    await page.locator('#sidebar .bl-side-settings').click()
    const tab = button('存储与缓存')
    if ((await tab.getAttribute('aria-current')) !== 'page') await tab.click()
    await toggle.waitFor()
  }
  async function closeSettings() {
    await settings.locator('.bl-settings-head').getByRole('button', { name: '关闭' }).click()
    await settings.waitFor({ state: 'hidden' })
  }
  async function visit(id) {
    await page.goto(base + '/#/' + id)
    await waitForEditor(page, id)
  }
  async function ready() {
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const url = new URL(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL))
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), base + '/')
    assert.equal(url.origin, base)
    assert.match(url.pathname + url.search, script)
  }
  const pixel = () =>
    page.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  async function pin() {
    await button('预缓存此页').click()
    await button('取消固定 · Asset shelf').waitFor()
  }
  async function switchTo(name, pathname) {
    await page.locator('.bl-ws-top').click()
    await page.locator('.bl-ws-item').filter({ hasText: name }).click()
    await page.waitForURL((url) => url.pathname === pathname)
    await waitForEditor(page)
    await ready()
  }
  async function logout() {
    await page.locator('#sidebar .bl-side-settings').click()
    await settings.locator('.bl-settings-nav-btn').first().click()
    const receipt = page.waitForResponse(
      (r) => r.url() === endpoint && r.request().postDataJSON()?.action === 'logout',
    )
    await button('退出登录').click()
    assert.equal((await receipt).status(), 200)
    // The sign-in form and the expired-session notice share the same outer shell.
    await page.locator('.bl-auth input[name=username]').waitFor()
    assert.equal(await page.getByRole('button', { name: '重新打开', exact: true }).count(), 0)
  }
  async function login(who) {
    await page.locator('.bl-auth input[name=username]').fill(who.username)
    await page.locator('.bl-auth input[name=password]').fill(who.password)
    await page.locator('.bl-auth button[type=submit]').click()
    await waitForEditor(page)
    await ready()
  }
  // Read only the synthetic media partition. A zero-byte claim requires the
  // stored parts themselves to be gone, not just a hidden UI count.
  async function stored(files, bytes, pinned = 0) {
    await page.waitForFunction(
      async (expected) => {
        const req = (q) =>
          new Promise((resolve, reject) => {
            q.onsuccess = () => resolve(q.result)
            q.onerror = () => reject(q.error)
          })
        if (!(await indexedDB.databases()).some((d) => d.name === 'boundless-media-v1'))
          return expected.files === 0
        const db = await req(indexedDB.open('boundless-media-v1'))
        try {
          const tx = db.transaction(['files', 'parts'])
          const [files, count] = await Promise.all([
            req(tx.objectStore('files').getAll()),
            req(tx.objectStore('parts').count()),
          ])
          return (
            files.length === expected.files &&
            files.reduce((sum, f) => sum + f.stored, 0) === expected.bytes &&
            files.filter((f) => f.pins.length).length === expected.pinned &&
            (expected.bytes ? count > 0 : count === 0)
          )
        } finally {
          db.close()
        }
      },
      { files, bytes, pinned },
      { polling: 100 },
    )
  }
  const path = (media) => '/api/assets/' + media.asset
  async function read(media, range, prefix = '') {
    const start = traffic.length
    const result = await page.evaluate(
      async ({ url, range }) => {
        const r = await fetch(url, { cache: 'no-store', headers: range ? { Range: 'bytes=' + range } : {} })
        const body = await r.arrayBuffer()
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
        return {
          status: r.status,
          size: body.byteLength,
          digest: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''),
        }
      },
      { url: prefix + path(media), range },
    )
    const events = traffic.slice(start).filter((r) => r.id === media.asset)
    return { ...result, events, range }
  }
  function checkTraffic(events, expectedBytes) {
    const network = events.filter((e) => e.worker)
    assert.ok(
      events.some((e) => e.swResponse),
      'renderer must receive a worker response',
    )
    assert.ok(
      network.some((e) => e.marked && e.method === 'HEAD' && e.status === 200),
      JSON.stringify(network),
    )
    const downloads = network.filter((e) => e.method === 'GET')
    assert.ok(downloads.every((e) => e.marked && e.status === 206))
    assert.equal(
      downloads.reduce((n, e) => n + e.bytes, 0),
      expectedBytes,
    )
  }
  function checkRead(result, expected, cold) {
    assert.deepEqual(
      [result.status, result.size, result.digest],
      [result.range ? 206 : 200, expected.length, digest(expected)],
    )
    checkTraffic(result.events, cold ? expected.length : 0)
  }
  async function denied(media, prefix) {
    const response = await read(media, '', prefix)
    assert.ok([403, 404].includes(response.status))
    assert.equal(response.size, 0)
    assert.ok(response.events.some((e) => e.swResponse))
    assert.ok(
      response.events.some((e) => e.worker && e.marked && e.method === 'HEAD' && e.status === response.status),
    )
    assert.ok(!response.events.some((e) => e.worker && e.method === 'GET'))
  }
  const range = chunk - 17 + '-' + (chunk + 28)
  const expected = pdf.subarray(chunk - 17, chunk + 29)
  const slice = () => read(file, range)
  await visit('landing')
  await ready()
  await openStorage()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  assert.match(await panel.textContent(), /2 GiB/)
  await closeSettings()
  const imageTraffic = (start) => traffic.slice(start).filter((e) => e.id === image.asset)
  const initial = traffic.length
  await visit('shelf')
  await pixel()
  await stored(1, png.length)
  checkTraffic(imageTraffic(initial), png.length)
  checkRead(await slice(), expected, true)
  checkRead(await slice(), expected, false)
  const refreshing = traffic.length
  await page.reload()
  await waitForEditor(page, 'shelf')
  await ready()
  await pixel()
  checkTraffic(imageTraffic(refreshing), 0)
  checkRead(await slice(), expected, false)
  await openStorage()
  await pin()
  await stored(2, pdf.length + png.length, 2)
  await closeSettings()
  const saving = traffic.length
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#scroll .file-link').filter({ hasText: file.name }).click(),
  ])
  assert.equal(new URL(download.url()).protocol, 'blob:')
  assert.equal(download.suggestedFilename(), file.name)
  const checks = traffic.slice(saving).filter((e) => e.id === file.asset && e.marked)
  assert.deepEqual(
    checks.map((e) => [e.method, e.status]),
    [['HEAD', 200]],
  )
  const saved = createHash('sha256')
  for await (const part of await download.createReadStream()) saved.update(part)
  assert.equal(saved.digest('hex'), digest(pdf))
  assert.equal(await download.failure(), null)
  await download.delete()
  await openStorage()
  await button('取消固定 · Asset shelf').click()
  await stored(2, pdf.length + png.length)
  const beforePin = traffic.length
  await pin()
  assert.equal(traffic.slice(beforePin).filter((e) => e.marked && e.method === 'GET').length, 0)
  await button('清理本机缓存').click()
  await button('确认清理').click()
  await panel.locator('[aria-busy=true]').waitFor({ state: 'detached' })
  await stored(0, 0)
  assert.ok((await owner('sync')).doc.pages.shelf.blocks.some((b) => b.media?.asset === file.asset))
  checkRead(await slice(), expected, true)
  await toggle.click()
  await button('关闭并清理').click()
  await panel.locator('[role=switch][aria-checked=false]').waitFor()
  await stored(0, 0)
  await page.reload()
  await waitForEditor(page, 'shelf')
  await pixel()
  await openStorage()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await stored(0, 0)
  await toggle.click()
  await pin()
  await closeSettings()
  await switchTo('Separate space', '/w/' + second.id + '/')
  await openStorage()
  assert.match(await panel.textContent(), /^0 B/)
  await closeSettings()
  await denied(file, '/w/' + second.id)
  await switchTo(workspace.name, '/')
  await openStorage()
  await button('取消固定 · Asset shelf').waitFor()
  await closeSettings()
  checkRead(await slice(), expected, false)
  await logout()
  await stored(0, 0)
  await login(other)
  await denied(image)
  await stored(0, 0)
  await logout()
  await login(member)
  await visit('shelf')
  await pixel()
  checkRead(await slice(), expected, true)
  await openStorage()
  await pin()
  await closeSettings()
  await stored(2, pdf.length + png.length, 2)
  await commit({ shelf: note('shelf', 'Shelf without files') })
  await page.getByText('Shelf without files', { exact: true }).first().waitFor()
  await stored(1, png.length)
  checkRead(await read(image), png, false)
  await visit('shared')
  await pixel()
  // Removing an unrelated grant advances the access epoch. The server still
  // permits this image. Fetch a live copy, never bytes from the old partition.
  holdSync = Promise.withResolvers()
  try {
    await owner('grant', { page: 'shelf', target: actor, role: 0 })
    const live = await read(image)
    assert.equal(live.status, 200)
    assert.equal(live.size, png.length)
    assert.equal(live.digest, createHash('sha256').update(png).digest('hex'))
    assert.ok(live.events.some((e) => e.worker && e.marked && e.method === 'HEAD' && e.status === 200))
    assert.ok(live.events.some((e) => e.worker && e.method === 'GET' && e.status === 200))
  } finally {
    holdSync.resolve()
    holdSync = undefined
  }
  await page.reload()
  await waitForEditor(page, 'shared')
  await pixel()
  await stored(1, png.length)
  // Delay the next editor sync only. The worker must refuse the previously
  // cached pixel as soon as the server revokes access, before the UI updates.
  holdSync = Promise.withResolvers()
  try {
    await owner('grant', { page: 'shared', target: actor, role: 0 })
    await stored(1, png.length)
    await denied(image)
    await stored(0, 0)
  } finally {
    holdSync.resolve()
    holdSync = undefined
  }
  await page.locator('#scroll [data-doc=shared]').waitFor({ state: 'detached' })
  // An invited guest can still see the image after a member has installed
  // a worker, but does not participate in the member's caching protocol.
  await logout()
  const guest = { username: 'cache_guest', password: randomUUID() }
  await invite(guest, 'Read-only guest', false, { kind: 'guest', page: 'shared', role: 1 })
  await login(guest)
  assert.equal((await post('sync')).user.kind, 'guest')
  await visit('shared')
  await pixel()
  const guestRead = await read(image)
  assert.equal(guestRead.status, 200)
  assert.equal(guestRead.digest, createHash('sha256').update(png).digest('hex'))
  assert.ok(guestRead.events.some((e) => e.method === 'GET' && !e.marked && e.status === 200))
  assert.ok(guestRead.events.every((e) => !e.marked))
  await stored(0, 0)
  const source = (await owner('sync')).doc.pages
  assert.equal(source.shelf.title, 'Shelf without files')
  assert.equal(source.shared.blocks[1].media.asset, image.asset)
  await context.close()

  await membershipChecks({ base, browser, headers, owner, upload, commit, failures })
  assert.deepEqual(failures, [])
  const origin = traffic.filter((e) => e.worker && e.marked)
  const gets = origin.filter((e) => e.method === 'GET')
  console.log('Media cache passed', {
    workerHeads: origin.length - gets.length,
    workerGets: gets.length,
    workerBytes: gets.reduce((total, row) => total + row.bytes, 0),
    denied: origin.filter((e) => e.status >= 400).length,
  })
})
