import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openPage, waitForEditor } from './browser.mjs'

// Three distinct 4.5s 32x18 solid-color VP8 WebM clips with finite duration for
// dynamic network switching, viewport preloading, and playback progress tests.
const longClips = {
  a: Buffer.from(
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAOIEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU' +
      'rmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggNy7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxM' +
      'YXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAsZQAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIu+GNi7SsxY+cgQAitZyDdW5k' +
      'iIEAhoVWX1ZQOIOBASPjg4QO5rKA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMu' +
      'MTAwc3PWY8CLY8WIu+GNi7SsxY9nyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAw' +
      'OjAwOjA0LjUwMDAwMDAwMAAfQ7Z1QcnngQCjvYEAAIDQAgCdASogABIAAEcIhYWIhYSIAgICdaoD+AIIIQg9AP7/TRL//FhX8WFf' +
      'xYV/8WFf/PzO7cX85gCjlYEA+gCxAQABEBAAGAAYWC/0AAhwAKOVgQH0ALEBAAEQEAAYABhYL/QACHAAo5WBAu4AsQEAARAQABgA' +
      'GFgv9AAIcACjlYED6ACxAQABEBAAGAAYWC/0AAhwAKOVgQTiALEBAAEQEAAYABhYL/QACHAAo5WBBdwAsQEAARAQABgAGFgv9AAI' +
      'cACjlYEG1gCxAQABEBAUYABhYL/QACHAAKOVgQfQALEBAAEQEAAYABhYL/QACHAAo5WBCMoAsQEAARAQABgAGFgv9AAIcACjlYEJ' +
      'xACxAQABEBAAGAAYWC/0AAhwAKOVgQq+ALEBAAEQEAAYABhYL/QACHAAo5WBC7gAsQEAARAQABgAGFgv9AAIcACjlYEMsgCxAQAB' +
      'EBAAGAAYWC/0AAhwAKOVgQ2sALEBAAEQEAAYABhYL/QACHAAo5WBDqYAsQEAARAQABgAGFgv9AAIcACjlYEPoACxAQABEBAAGAAY' +
      'WC/0AAhwAKOVgRCaALEBAAEQEAAYABhYL/QACHAAHFO7a5G7j7OBALeK94EB8YIBo/CBAw==',
    'base64',
  ),
  b: Buffer.from(
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAOJEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU' +
      'rmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggNz7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxM' +
      'YXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAsZQAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIWN4XMdKGBYycgQAitZyDdW5k' +
      'iIEAhoVWX1ZQOIOBASPjg4QO5rKA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMu' +
      'MTAwc3PWY8CLY8WIWN4XMdKGBYxnyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAw' +
      'OjAwOjA0LjUwMDAwMDAwMAAfQ7Z1QcrngQCjvoEAAIAQAwCdASogABIAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/v1u8//jmTcw' +
      'xP+Obf/xYTwOKMj/8VEAo5WBAPoAsQEAARAQABgAGFgv9AAIcACjlYEB9ACxAQABEBAAGAAYWC/0AAhwAKOVgQLuALEBAAEQEAAY' +
      'ABhYL/QACHAAo5WBA+gAsQEAARAQABgAGFgv9AAIcACjlYEE4gCxAQABEBAAGAAYWC/0AAhwAKOVgQXcALEBAAEQEAAYABhYL/QA' +
      'CHAAo5WBBtYAsQEAARAQFGAAYWC/0AAhwACjlYEH0ACxAQABEBAAGAAYWC/0AAhwAKOVgQjKALEBAAEQEAAYABhYL/QACHAAo5WB' +
      'CcQAsQEAARAQABgAGFgv9AAIcACjlYEKvgCxAQABEBAAGAAYWC/0AAhwAKOVgQu4ALEBAAEQEAAYABhYL/QACHAAo5WBDLIAsQEA' +
      'ARAQABgAGFgv9AAIcACjlYENrACxAQABEBAAGAAYWC/0AAhwAKOVgQ6mALEBAAEQEAAYABhYL/QACHAAo5WBD6AAsQEAARAQABgA' +
      'GFgv9AAIcACjlYEQmgCxAQABEBAAGAAYWC/0AAhwABxTu2uRu4+zgQC3iveBAfGCAaPwgQM=',
    'base64',
  ),
  c: Buffer.from(
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAOIEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU' +
      'rmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggNy7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxM' +
      'YXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAsZQAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIV+A4q2FU8L6cgQAitZyDdW5k' +
      'iIEAhoVWX1ZQOIOBASPjg4QO5rKA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMu' +
      'MTAwc3PWY8CLY8WIV+A4q2FU8L5nyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAw' +
      'OjAwOjA0LjUwMDAwMDAwMAAfQ7Z1QcnngQCjvYEAAIAQAwCdASogABIAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/v1u8//itYdZ' +
      'xf+K3//TZPFXjP/piwCjlYEA+gCxAQABEBAAGAAYWC/0AAhwAKOVgQH0ALEBAAEQEAAYABhYL/QACHAAo5WBAu4AsQEAARAQABgA' +
      'GFgv9AAIcACjlYED6ACxAQABEBAAGAAYWC/0AAhwAKOVgQTiALEBAAEQEAAYABhYL/QACHAAo5WBBdwAsQEAARAQABgAGFgv9AAI' +
      'cACjlYEG1gCxAQABEBAUYABhYL/QACHAAKOVgQfQALEBAAEQEAAYABhYL/QACHAAo5WBCMoAsQEAARAQABgAGFgv9AAIcACjlYEJ' +
      'xACxAQABEBAAGAAYWC/0AAhwAKOVgQq+ALEBAAEQEAAYABhYL/QACHAAo5WBC7gAsQEAARAQABgAGFgv9AAIcACjlYEMsgCxAQAB' +
      'EBAAGAAYWC/0AAhwAKOVgQ2sALEBAAEQEAAYABhYL/QACHAAo5WBDqYAsQEAARAQABgAGFgv9AAIcACjlYEPoACxAQABEBAAGAAY' +
      'WC/0AAhwAKOVgRCaALEBAAEQEAAYABhYL/QACHAAHFO7a5G7j7OBALeK94EB8YIBo/CBAw==',
    'base64',
  ),
}

export async function playbackChecks({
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
}) {
  // Dynamic network switching, visible playback progress, mid-load cancel/recovery,
  // per-block progress isolation, and reconnect wake-up on a multi-video page.
  const uploadClip = async (buf, name) => {
    const r = await fetch(base + '/api/assets', {
      method: 'POST',
      headers: { ...authenticated, 'Content-Type': 'video/webm' },
      body: buf,
    })
    assert.equal(r.status, 200, name)
    return { asset: (await r.json()).id, name, mime: 'video/webm', size: buf.length }
  }
  const [mediaA, mediaB, mediaC] = await Promise.all([
    uploadClip(longClips.a, 'v1.webm'),
    uploadClip(longClips.b, 'v2.webm'),
    uploadClip(longClips.c, 'v3.webm'),
  ])
  const spacers = (prefix, count) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}_${i}`,
      type: 'text',
      html: `Spacer ${prefix} #${i} keeping offscreen videos below the preload rootMargin.`,
    }))
  const latest = await send('sync')
  await send('commit', {
    since: latest.rev,
    access: latest.access,
    versions: latest.versions,
    request: randomUUID(),
    delta: {
      pages: {
        reel: {
          id: 'reel',
          title: 'Long reel',
          props: {},
          created: 1,
          updated: 1,
          parent: null,
          blocks: [
            { id: 'v1', type: 'video', media: mediaA },
            { id: 'note', type: 'text', html: 'Initial note' },
            ...spacers('sp1', 65),
            { id: 'v2', type: 'video', media: mediaB },
            { id: 'v1_dup', type: 'video', media: { ...mediaA, name: 'v1-dup.webm' } },
            ...spacers('sp2', 65),
            { id: 'v3', type: 'video', media: mediaC },
          ],
        },
      },
    },
  })

  const dyn = await openPage(browser, base, cookie)
  const dynCtx = dyn.context()
  dynCtx.setDefaultTimeout(12000)
  const dynReqs = []
  let slowAssetId = null,
    slowGate = null,
    dropApi = false
  dyn.on('pageerror', (err) => failures.push(err.message))
  await dynCtx.addInitScript(() => {
    const conn = Object.assign(new EventTarget(), { type: 'wifi', effectiveType: '4g', saveData: false })
    Object.defineProperty(navigator, 'connection', { value: conn, configurable: true })
    window.__setNet = (patch) => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete conn[k]
        else conn[k] = v
      }
      conn.dispatchEvent(new Event('change'))
    }
  })
  await dynCtx.routeWebSocket('**/*', (ws) => {
    if (new URL(ws.url()).origin === base.replace('http:', 'ws:')) ws.connectToServer()
    else {
      failures.push('external socket')
      void ws.close()
    }
  })
  await dynCtx.route('**/*', async (route) => {
    const req = route.request()
    if (new URL(req.url()).origin !== base) {
      failures.push('external request')
      return route.abort()
    }
    if (dropApi && req.url().includes('/api/')) return route.abort('internetdisconnected')
    const hit = /\/api\/assets\/([a-f0-9]{64})$/.exec(req.url())
    if (hit) {
      dynReqs.push({ id: hit[1], method: req.method(), worker: !!req.serviceWorker() })
      if (slowAssetId === hit[1] && slowGate && req.method() === 'GET') await slowGate.promise
    }
    return route.continue()
  })
  const blockVideo = (bid) =>
    dyn.evaluate((id) => {
      const box = document.querySelector(`[data-bid="${id}"]`)
      const v = box?.querySelector('video.media-object')
      return {
        state: v?.dataset.mediaState,
        readyState: v?.readyState ?? 0,
        paused: v?.paused ?? true,
        ended: v?.ended ?? false,
        currentTime: v?.currentTime ?? 0,
        duration: v?.duration ?? NaN,
        errorCard: !!box?.querySelector('.media-error'),
      }
    }, bid)
  const setNet = (patch) => dyn.evaluate((p) => window.__setNet(p), patch)
  const scrollBlock = (bid, block = 'center') =>
    dyn.evaluate(
      ([id, pos]) => document.querySelector(`[data-bid="${id}"]`)?.scrollIntoView({ block: pos }),
      [bid, block],
    )
  const countAssetReqs = (id, method) =>
    dynReqs.filter((r) => r.id === id && (!method || r.method === method)).length

  await visit(dyn, 'start')
  await settings(dyn, '仅 Wi-Fi')
  await close(dyn)
  dynReqs.length = 0
  await visit(dyn, 'reel')
  await dyn.waitForFunction(() => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    return v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration >= 4
  })
  await dyn.waitForTimeout(250)
  assert.equal((await blockVideo('v2')).readyState, 0)
  assert.equal((await blockVideo('v3')).readyState, 0)
  assert.equal(countAssetReqs(mediaB.asset), 0)
  assert.equal(countAssetReqs(mediaC.asset), 0)

  // Start v1 playing past 1.6s, then dynamically switch across cellular/unknown/saveData/2g.
  await dyn.evaluate(() => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    v.muted = true
    return v.play()
  })
  await dyn.waitForFunction(() => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    return v && !v.paused && v.currentTime >= 1.6
  })
  const beforeSwitch = (await blockVideo('v1')).currentTime
  dynReqs.length = 0
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: false })
  await scrollBlock('v2')
  for (const patch of [
    null,
    { type: undefined, effectiveType: '4g', saveData: false },
    { type: 'wifi', effectiveType: '4g', saveData: true },
    { type: 'wifi', effectiveType: '2g', saveData: false },
  ]) {
    if (patch) await setNet(patch)
    await dyn.waitForTimeout(250)
    const v2 = await blockVideo('v2')
    assert.equal(v2.state, 'idle')
    assert.equal(v2.readyState, 0)
    assert.equal(countAssetReqs(mediaB.asset), 0)
  }
  const v1DuringBlocked = await blockVideo('v1')
  assert.equal(v1DuringBlocked.paused, false)
  assert.equal(v1DuringBlocked.errorCard, false)
  assert.ok(v1DuringBlocked.currentTime > beforeSwitch, 'active video must keep advancing across network switches')

  // Switching back to Wi-Fi/4g immediately preloads visible v2 without interrupting v1 or touching offscreen v3.
  await setNet({ type: 'wifi', effectiveType: '4g', saveData: false })
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v2"] video.media-object')?.readyState >= 1)
  const v1AfterRestore = await blockVideo('v1')
  assert.equal(v1AfterRestore.errorCard, false)
  assert.ok(v1AfterRestore.currentTime >= v1DuringBlocked.currentTime)
  assert.equal((await blockVideo('v3')).readyState, 0)
  assert.equal(countAssetReqs(mediaC.asset), 0)

  // Mid-load wifi -> cellular cancellation rolls back cleanly to idle (no error card) and recovers on wifi.
  await settings(dyn)
  await button(panel(dyn), '清理本机缓存').click()
  await button(panel(dyn), '确认清理').click()
  await panel(dyn).getByText('已清理本机缓存', { exact: true }).waitFor()
  await close(dyn)
  await dyn.evaluate(() => {
    location.hash = '#/start'
  })
  await waitForEditor(dyn, 'start')
  await dyn.evaluate(() => {
    location.hash = '#/reel'
  })
  await waitForEditor(dyn, 'reel')
  slowAssetId = mediaB.asset
  slowGate = Promise.withResolvers()
  await scrollBlock('v2')
  await dyn.waitForFunction(
    () => document.querySelector('[data-bid="v2"] video.media-object')?.dataset.mediaState === 'loading',
  )
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: false })
  await dyn.waitForFunction(
    () => document.querySelector('[data-bid="v2"] video.media-object')?.dataset.mediaState === 'idle',
  )
  const v2Cancelled = await blockVideo('v2')
  assert.equal(v2Cancelled.readyState, 0)
  assert.equal(v2Cancelled.errorCard, false)
  slowGate.resolve()
  slowAssetId = null
  slowGate = null
  await setNet({ type: 'wifi', effectiveType: '4g', saveData: false })
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v2"] video.media-object')?.readyState >= 1)
  assert.equal((await blockVideo('v2')).errorCard, false)

  // Save visible playback progress > 1.8s, switch to start -> cellular -> return to reel:
  // v1 stays idle on cellular, restores progress on wifi (and does not leak to v1_dup),
  // and also restores progress when directly clicked to play from idle on cellular.
  await scrollBlock('v1', 'start')
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v1"] video.media-object')?.readyState >= 1)
  await dyn.evaluate(async () => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    v.muted = true
    v.currentTime = 1.8
    await v.play()
  })
  await dyn.waitForFunction(() => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    return v && !v.paused && v.currentTime >= 2.0
  })
  await dyn.evaluate(() => {
    location.hash = '#/start'
  })
  await waitForEditor(dyn, 'start')
  dynReqs.length = 0
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: false })
  await dyn.evaluate(() => {
    location.hash = '#/reel'
  })
  await waitForEditor(dyn, 'reel')
  await dyn.waitForTimeout(300)
  assert.equal((await blockVideo('v1')).readyState, 0)
  assert.equal(countAssetReqs(mediaA.asset, 'GET'), 0)
  await setNet({ type: 'wifi', effectiveType: '4g', saveData: false })
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v1"] video.media-object')?.readyState >= 1)
  assert.ok((await blockVideo('v1')).currentTime >= 1.7, 'v1 must restore saved playback progress')
  await scrollBlock('v1_dup')
  await dyn.waitForFunction(
    () => document.querySelector('[data-bid="v1_dup"] video.media-object')?.readyState >= 1,
  )
  assert.equal(
    (await blockVideo('v1_dup')).currentTime,
    0,
    'sibling block sharing asset must not inherit progress',
  )

  await dyn.evaluate(() => {
    location.hash = '#/start'
  })
  await waitForEditor(dyn, 'start')
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: false })
  await dyn.evaluate(() => {
    location.hash = '#/reel'
  })
  await waitForEditor(dyn, 'reel')
  await dyn.waitForTimeout(250)
  assert.equal((await blockVideo('v1')).readyState, 0)
  await dyn.evaluate(() => {
    document.querySelector('[data-bid="v1"] video.media-object').muted = true
  })
  await dyn.locator('[data-bid="v1"] button.media-play-trigger').click()
  await dyn.waitForFunction(() => {
    const v = document.querySelector('[data-bid="v1"] video.media-object')
    return v && v.readyState >= 2 && !v.paused
  })
  assert.ok(
    (await blockVideo('v1')).currentTime >= 1.7,
    'direct click-to-play from idle must resume saved progress',
  )

  // Collaborative remote edit while playing must preserve live playback via claimLiveMedia.
  const snapForEdit = await send('sync')
  const editedReel = structuredClone(snapForEdit.doc.pages.reel)
  editedReel.blocks[1].html = 'Remote update while playing'
  await send('commit', {
    since: snapForEdit.rev,
    access: snapForEdit.access,
    versions: snapForEdit.versions,
    request: randomUUID(),
    delta: { pages: { reel: editedReel } },
  })
  await dyn.getByText('Remote update while playing', { exact: true }).waitFor()
  const v1AfterRemoteEdit = await blockVideo('v1')
  assert.equal(v1AfterRemoteEdit.paused, false)
  assert.ok(v1AfterRemoteEdit.currentTime >= 1.7)

  // Under '自动', 2g and saveData keep scrolled-in v3 at 0 requests; returning to 4g preloads v3.
  await settings(dyn, '自动')
  await close(dyn)
  dynReqs.length = 0
  await setNet({ type: 'cellular', effectiveType: '2g', saveData: false })
  await scrollBlock('v3')
  await dyn.waitForTimeout(300)
  assert.equal((await blockVideo('v3')).readyState, 0)
  assert.equal(countAssetReqs(mediaC.asset), 0)
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: true })
  await dyn.waitForTimeout(250)
  assert.equal((await blockVideo('v3')).readyState, 0)
  assert.equal(countAssetReqs(mediaC.asset), 0)
  await setNet({ type: 'cellular', effectiveType: '4g', saveData: false })
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v3"] video.media-object')?.readyState >= 1)

  // Offline disconnect -> scroll v2 into visible area (idle, 0 requests) -> online reconnect
  // must wake visible media preload once sync clears S.disconnected and emits ink:reconnected.
  await dyn.evaluate(() => {
    location.hash = '#/start'
  })
  await waitForEditor(dyn, 'start')
  await dyn.evaluate(() => {
    location.hash = '#/reel'
  })
  await waitForEditor(dyn, 'reel')
  await scrollBlock('v1', 'start')
  await dyn.waitForFunction(() => document.querySelector('[data-bid="v1"] video.media-object')?.readyState >= 1)
  dropApi = true
  await dyn.evaluate(() => window.dispatchEvent(new Event('online')))
  await dyn.waitForTimeout(350)
  dynReqs.length = 0
  await scrollBlock('v2')
  await dyn.waitForTimeout(350)
  assert.equal((await blockVideo('v2')).readyState, 0)
  assert.equal(countAssetReqs(mediaB.asset), 0)
  dropApi = false
  await dyn.evaluate(() => window.dispatchEvent(new Event('online')))
  await dyn.waitForFunction(
    () => document.querySelector('[data-bid="v2"] video.media-object')?.readyState >= 1,
    null,
    {
      timeout: 6000,
    },
  )
  await dynCtx.close()
}
