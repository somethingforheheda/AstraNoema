// Dedicated headless shell and disposable local Team instance via browser.mjs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'
import { playbackChecks } from './media-playback.mjs'

// Six 32x18 frames of solid color from canvas.captureStream + MediaRecorder (VP8).
const clip = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAALoEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZU' +
    'rmtTrIGTTbuLU6uEH0O2dVOsgcFNu4xTq4QcU7trU6yCAtbsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDlhsjTYCGQ2hyb21lV0GGQ2hyb21lFlSua6mup9eBAXPFh8OsJgnzurODgQFV7oEBhoVW' +
    'X1ZQOOCKsIEguoESU8CBAR9DtnUBAAAAAAACCeeBAKDqob2BAAAAkAIAnQEqIAASAAAHCIWFiJmEiAEkEA7AILKzt9cA/vjQC/9f' +
    'AFPVH//6rH/9Vj/+qx/+qbTUJeAAdaGopqbugQGloVACAJ0BKiAAEgAABwiFhYiZhIgBJBAAPIeeTgD+/7qDAKDPoa6BACEAEQIA' +
    'ABAJIADATp5ZBtyjgL3OAP72E1//aln/2pZ/9qWf9qWf6rxBmesgdaGZppfugQGlktEBAAAQCSAAwADCwX+gAEOAAPuBAKDSobGB' +
    'AGQAEQIAABAJIADAYop8htyjgbcoAP740Avr4Ap6o//qsf/1WP/6rH/6ptNCFvAAdaGZppfugQGlktEBAAAQCSAAwADCwX+gAEOA' +
    'APuBIaDPoa6BAKYA8QEAABAJIADAAPK/oGACCHAA/vYTX//aln/2pZ/9qWf9qWf9wZn1df4AdaGZppfugQGlktEBAAAQCSAAwADC' +
    'wX+gAEOAAPuBZKDRobCBAOkA8QEAABAJIADAAVK/oGAEoIAA/vjQC+vgCnqj/+qx//VY//qsf/qm00IW8AB1oZmml+6BAaWS0QEA' +
    'ABAJIADAAMLBf6AAQ4AA+4GmoM+hroEBLADxAQAAEAkgAMAA8r+gYAIIcAD+9hNf/9qWf/aln/2pZ/2pZ/3BmfV1/gB1oZmml+6B' +
    'AaWS0QEAABAJIADAAMLBf6AAQ4AA+4HpHFO7a427i7OBALeG94EB8YHB',
  'base64',
)
await withWorkspace(async (base, browser) => {
  const { authenticated, cookie } = await newOwner(base)
  const send = async (action, data = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...data }),
    })
    assert.equal(r.status, 200, action)
    return r.json()
  }
  const upload = await fetch(base + '/api/assets', {
    method: 'POST',
    headers: { ...authenticated, 'Content-Type': 'video/webm' },
    body: clip,
  })
  assert.equal(upload.status, 200)
  const media = {
    asset: (await upload.json()).id,
    name: 'colors.webm',
    mime: 'video/webm',
    size: clip.length,
  }
  const asset = base + '/api/assets/' + media.asset
  const { rev: since, access } = await send('sync')
  const note = (id, title, block) => ({
    id,
    title,
    props: {},
    created: 1,
    updated: 1,
    parent: null,
    blocks: [block],
  })
  const external = [
    ['youtube', 'Sample A', 'https://www.youtube.com/watch?v=sample00001&t=35'],
    ['bili', 'Sample B', 'https://www.bilibili.com/video/BV1local0001/?p=3'],
    ['vimeo', 'Sample C', 'https://vimeo.com/123456781'],
  ]
  const start = note('start', 'Start', { id: 'text', type: 'text', html: 'Local browser test' })
  for (const [id, name, url] of external)
    start.blocks.push({ id, type: 'video', media: { name, url, mime: 'video/*' } })
  // A gallery file imported as a plain URL can have no MIME hint. The
  // identifying watch?v= query must survive extension detection.
  start.blocks.push({
    id: 'cards',
    type: 'database',
    db: 'library',
    views: [
      {
        id: 'clips',
        name: 'Clips',
        layout: 'gallery',
        preview: 'source',
        filters: [],
        sorts: [],
        hidden: [],
        widths: {},
        wrap: {},
        calc: {},
      },
    ],
  })
  const poster = '/synthetic-poster.svg'
  const reel = note('below', 'Below the fold', {
    id: 'covered',
    type: 'video',
    media: { ...media, poster },
  })
  reel.blocks.unshift(...Array.from({ length: 70 }, (_, i) => ({ id: 'p' + i, type: 'text', html: 'Line ' + i })))
  await send('commit', {
    since,
    access,
    versions: { pages: {}, dbs: {} },
    request: randomUUID(),
    delta: {
      pages: {
        start,
        movie: note('movie', 'Color reel', { id: 'clip', type: 'video', media }),
        below: reel,
        sample: {
          ...note('sample', 'Imported URL', { id: 'row_text', type: 'text', html: '' }),
          parent: 'start',
          db: 'library',
          num: 1,
          props: { source: [{ url: external[0][2], name: 'Without MIME' }] },
        },
      },
      dbs: {
        library: {
          id: 'library',
          page: 'start',
          title: 'Clips',
          description: '',
          locked: false,
          order: ['sample'],
          seq: 1,
          templates: [],
          columns: [
            { id: 'title', type: 'title', name: 'Name', width: 180, options: [] },
            { id: 'source', type: 'file', name: 'Source', width: 180, options: [] },
          ],
        },
      },
    },
  })

  const page = await openPage(browser, base, cookie)
  const context = page.context()
  context.setDefaultTimeout(12000)
  const requests = [],
    failures = []
  let posters = 0
  let offline = false,
    dropHead = false
  context.on('page', (tab) => tab.on('pageerror', (err) => failures.push(err.message)))
  page.on('pageerror', (err) => failures.push(err.message))
  // Fast throughput alone cannot prove that this is a Wi-Fi connection.
  await context.addInitScript(() =>
    Object.defineProperty(navigator, 'connection', {
      value: Object.assign(new EventTarget(), { effectiveType: '4g', saveData: false }),
    }),
  )
  await context.routeWebSocket('**/*', (ws) => {
    if (new URL(ws.url()).origin === base.replace('http:', 'ws:')) ws.connectToServer()
    else {
      failures.push('external socket')
      void ws.close()
    }
  })
  await context.route('**/*', (route) => {
    const req = route.request()
    if (new URL(req.url()).origin !== base) {
      failures.push('external request')
      return route.abort()
    }
    if (req.url() === base + poster) {
      posters++
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"/>',
      })
    }
    if (req.url() === asset) {
      const marked = req.headers()['x-boundless-asset-cache'] === '1'
      const worker = !!req.serviceWorker()
      requests.push({ worker, marked, method: req.method() })
      if (dropHead && worker && req.method() === 'HEAD') return route.abort('internetdisconnected')
    }
    // Chromium may run the worker on a separate network target.
    if (offline && req.serviceWorker()) return route.abort('internetdisconnected')
    return route.continue()
  })
  const button = (tab, name) => tab.getByRole('button', { name, exact: true })
  const panel = (tab) => tab.locator('#dialog .bl-cache-panel')
  const picker = (tab) => panel(tab).getByRole('combobox', { name: '预加载' })
  async function settings(tab, policy) {
    await tab.locator('#sidebar .bl-side-settings').click()
    const storage = button(tab, '存储与缓存')
    if ((await storage.getAttribute('aria-current')) !== 'page') await storage.click()
    await picker(tab).waitFor()
    if (policy) {
      await picker(tab).click()
      await tab.getByRole('option', { name: policy, exact: true }).click()
      await picker(tab).filter({ hasText: policy }).waitFor()
      await panel(tab).locator('[aria-busy=true]').waitFor({ state: 'detached' })
    }
  }
  async function close(tab) {
    await button(tab.locator('.bl-settings-head'), '关闭').click()
    await panel(tab).waitFor({ state: 'detached' })
  }
  async function visit(tab, id) {
    await tab.goto(base + '/#/' + id)
    await waitForEditor(tab, id)
    await tab.waitForFunction(() => !!navigator.serviceWorker.controller)
  }
  async function disconnect() {
    offline = true
    await context.setOffline(true)
    // Returning to a tab forces a real sync even if an old websocket remains open.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.locator('.edit-state.warn').first().waitFor({ state: 'attached', timeout: 10000 })
  }
  async function reconnect() {
    offline = false
    await context.setOffline(false)
    await page.locator('.edit-state.warn').first().waitFor({ state: 'detached', timeout: 12000 })
  }
  const video = (tab) => tab.locator('#scroll video.media-object')
  async function coldRefresh(policy) {
    requests.length = 0
    await page.reload()
    await waitForEditor(page, 'movie')
    await button(page, '播放视频 colors.webm').waitFor()
    assert.ok(
      await video(page).evaluate((v) => {
        const rect = v.getBoundingClientRect()
        return rect.top < innerHeight && rect.bottom > 0 && v.paused && v.readyState === 0
      }),
      'video should be visible and idle',
    )
    await settings(page)
    assert.ok((await picker(page).textContent()).includes(policy))
    if (policy === '仅 Wi-Fi') assert.match(await panel(page).textContent(), /无法确认 Wi-Fi 连接，仅按需加载/)
    assert.equal(await video(page).evaluate((v) => v.readyState), 0)
    assert.deepEqual(
      requests.filter((r) => r.method === 'GET'),
      [],
      policy + ' downloaded a video on refresh',
    )
  }
  async function clearCache() {
    await button(panel(page), '清理本机缓存').click()
    await button(panel(page), '确认清理').click()
    await panel(page).getByText('已清理本机缓存', { exact: true }).waitFor()
  }
  async function preview(tab) {
    await tab.locator('#scroll [data-bid="clip"] .media-tools button[aria-label="查看"]').click({ force: true })
    const box = tab.locator('#dialog .lightbox')
    await tab.waitForFunction(() => document.querySelector('#dialog .lightbox video')?.videoWidth === 32)
    assert.deepEqual(await box.locator('video').evaluate((v) => [v.controls, v.paused, v.autoplay, v.preload]), [
      true,
      true,
      false,
      'metadata',
    ])
    assert.deepEqual(await video(tab).evaluate((v) => [v.paused, v.readyState, v.hasAttribute('src')]), [
      true,
      0,
      false,
    ])
    await button(box, '关闭').click()
    await box.waitFor({ state: 'hidden' })
  }
  async function play(tab, cold, retry = false) {
    requests.length = 0
    dropHead = retry
    await button(tab, '播放视频 colors.webm').click()
    if (retry) {
      const again = button(tab.locator('#scroll .media-error'), '重试')
      await again.waitFor({ timeout: 6000 })
      assert.deepEqual(requests, [{ worker: true, marked: true, method: 'HEAD' }])
      requests.length = 0
      dropHead = false
      await again.click()
    }
    await tab.waitForFunction(() => {
      const v = document.querySelector('#scroll video.media-object')
      return v?.videoWidth === 32 && v.currentTime > 0
    })
    assert.ok(
      requests.some((r) => r.worker && r.marked && r.method === 'HEAD'),
      'playback needs online authorization',
    )
    const downloads = requests.filter((r) => r.method === 'GET')
    assert.equal(downloads.length > 0, cold)
    assert.ok(
      downloads.every((r) => r.worker && r.marked),
      'unexpected media fallback',
    )
  }
  async function read(tab) {
    return tab.evaluate(async (url) => {
      const res = await fetch(url, { cache: 'no-store' })
      return [...new Uint8Array(await res.arrayBuffer())]
    }, asset)
  }
  async function warmRead(tab) {
    requests.length = 0
    assert.deepEqual(Buffer.from(await read(tab)), clip)
    assert.deepEqual(requests, [{ worker: true, marked: true, method: 'HEAD' }])
  }

  await visit(page, 'start')
  const card = page.locator('[data-bid="cards"] [data-row="sample"] .card-preview')
  assert.equal(await card.locator('.file-preview').textContent(), 'Without MIME')
  assert.equal(await card.locator('iframe,video').count(), 0)
  // Team cannot frame third-party players. Both views must keep working without contacting them.
  for (const [id, name, url] of external) {
    const block = page.locator('#scroll [data-bid="' + id + '"]')
    const link = block.getByRole('link', { name: new RegExp(name) })
    assert.ok(await link.isVisible())
    assert.equal(await link.getAttribute('href'), url)
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.match(await link.getAttribute('rel'), /noreferrer/)
    assert.equal(await block.locator('iframe,video').count(), 0)
  }
  await button(page.locator('#scroll [data-bid="youtube"]'), '查看').click()
  const box = page.locator('#dialog .lightbox')
  assert.equal(await box.getByRole('link', { name: /YouTube/ }).getAttribute('href'), external[0][2])
  assert.equal(await box.locator('iframe,video').count(), 0)
  await button(box, '关闭').click()
  await box.waitFor({ state: 'hidden' })
  assert.deepEqual(failures, [])
  await settings(page, '按需')
  await close(page)
  // Even a native poster can start its own image request on a distant block.
  // Show it near the viewport without opening the movie in on-demand mode.
  await visit(page, 'below')
  const far = video(page)
  await far.waitFor({ state: 'attached' })
  assert.ok(await far.evaluate((v) => v.getBoundingClientRect().top > innerHeight + 280))
  assert.equal(await far.getAttribute('poster'), null)
  assert.equal(posters, 0)
  await disconnect()
  await far.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(posters, 0, 'a placeholder scrolled into view offline must not consume its only poster attempt')
  assert.equal(await far.getAttribute('poster'), null)
  const posterResponse = page.waitForResponse((r) => r.url() === base + poster)
  await reconnect()
  assert.equal((await posterResponse).status(), 200)
  assert.equal(await far.getAttribute('poster'), poster)
  assert.equal(posters, 1)
  assert.equal(requests.length, 0)
  await visit(page, 'movie')
  await coldRefresh('按需')
  await close(page)
  await preview(page)
  // Keep the following first-play check cold after explicitly viewing metadata.
  await settings(page)
  await clearCache()
  await close(page)
  await play(page, true, true)
  await settings(page, '仅 Wi-Fi')
  await clearCache()
  await close(page)
  await coldRefresh('仅 Wi-Fi')
  await close(page)
  await disconnect()
  await settings(page)
  const pin = button(panel(page), '预缓存此页')
  assert.ok(await pin.isDisabled())
  assert.match(await panel(page).textContent(), /联网后可预缓存附件/)
  const focus = await picker(page).elementHandle()
  await focus.focus()
  await reconnect()
  assert.ok(await pin.isEnabled(), 'the open panel must recover without being re-opened')
  assert.doesNotMatch(await panel(page).textContent(), /联网后可预缓存附件/)
  assert.ok(await focus.evaluate((el) => document.activeElement === el))
  await pin.click()
  await button(panel(page), '取消固定 · Color reel').waitFor()
  assert.ok(
    requests.some((r) => r.worker && r.marked && r.method === 'GET'),
    'explicit preload fetched the video through the asset worker',
  )
  await page.close()

  const reader = await context.newPage()
  await visit(reader, 'start')
  await settings(reader)
  await button(panel(reader), '取消固定 · Color reel').waitFor()
  await close(reader)
  await warmRead(reader)
  // A cached attachment must not become a fallback when only its HEAD fails.
  requests.length = 0
  dropHead = true
  await assert.rejects(read(reader), /Failed to fetch/)
  assert.deepEqual(requests, [{ worker: true, marked: true, method: 'HEAD' }])
  dropHead = false
  offline = true
  await context.setOffline(true)
  await reader.waitForFunction(() => !navigator.onLine)
  await assert.rejects(read(reader), /Failed to fetch/)
  await reader.close()
  const reopened = await context.newPage()
  await assert.rejects(reopened.goto(base + '/#/movie'), /ERR_INTERNET_DISCONNECTED/)
  assert.equal(await reopened.locator('[data-doc=movie]').count(), 0)
  offline = false
  await context.setOffline(false)
  await visit(reopened, 'movie')
  await settings(reopened)
  await button(panel(reopened), '取消固定 · Color reel').waitFor()
  await close(reopened)
  await warmRead(reopened)
  await preview(reopened)
  await play(reopened, false)
  await context.close()

  await playbackChecks({
    base,
    browser,
    authenticated,
    cookie,
    send,
    visit,
    settings,
    button,
    panel,
    close,
    failures,
  })
  assert.deepEqual(failures, [])
  console.log('Media policy, pinning, online checks, dynamic network switching and offline reopening passed')
})
