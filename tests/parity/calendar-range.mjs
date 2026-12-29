import { changedPages } from './changed-pages.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function fixture(base, browser, large = false) {
  const { authenticated, cookie } = await newOwner(base)
  const api = async (action, data = {}) => {
    const res = await fetch(base + '/api/team', {
      method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...data }),
    })
    assert.equal(res.status, 200, action)
    return res.json()
  }
  const page = await openPage(browser, base, cookie)
  page.setDefaultTimeout(6500)
  const { prefix, mon } = await page.evaluate(() => {
    const now = new Date()
    now.setDate(8)
    const mon = 8 + (8 - now.getDay()) % 7
    return { prefix: now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-', mon }
  })
  const key = n => prefix + String(mon + n).padStart(2, '0')
  const common = { created: Date.now(), updated: Date.now(), blocks: [], props: {} }
  const view = { id: 'monthView', name: '日历', date: 'due', layout: 'calendar', sunday: false,
    sorts: [], filters: [], hidden: [], widths: {}, calc: {}, wrap: {} }
  const pages = {
    trip: { ...common, id: 'trip', title: '出行计划', parent: null, blocks: [
      { id: 'itinerary', type: 'database', db: 'dates', views: [view] },
    ] },
  }
  const order = []
  const task = (id, title, due, locked = false) => {
    order.push(id)
    pages[id] = { ...common, id, title, parent: 'trip', db: 'dates', num: order.length, locked,
      props: { due, backup: key(-2) } }
  }
  task('photo', '拍照', key(1))
  task('stay', '山间小住', { start: key(0), end: key(2) })
  task('train', '夜行列车', { start: key(5) + 'T20:00', end: key(7) + 'T09:30' })
  task('fixed', '锁定行程', key(3), true)
  task('bad', '待核对旧行程', { start: key(5), end: key(4) })
  for (let i = 0; i < 6; i++) task('crowd' + i, '活动 ' + i, key(9))
  const columns = [['title', 'title', '行程'], ['due', 'date', '日期'], ['backup', 'date', '备用']].map(
    ([id, type, name]) => ({ id, type, name, width: 160, options: [] }))
  const dbs = { dates: { id: 'dates', title: '旅行日历', page: 'trip', columns, seq: order.length, order, templates: [] } }
  const init = await api('sync')
  await api('commit', { since: init.rev, access: init.access, versions: { pages: {}, dbs: {} },
    request: randomUUID(), delta: { pages, dbs } })
  if (large) {
    for (let i = 0; i < 1000; i += 200) {
      const docs = Object.fromEntries(Array.from({ length: 200 }, (_, j) => {
        const id = 'library' + (i + j)
        return [id, { ...common, id, parent: null, title: id, blocks: [
          { id: id + 'b', type: 'text', html: '独立笔记，保留正文。'.repeat(30) + id },
        ] }]
      }))
      const head = await api('sync', { openPages: ['trip'] })
      await api('commit', { since: head.rev, access: head.access, versions: { pages: {}, dbs: {} },
        request: randomUUID(), delta: { pages: docs } })
    }
    const partial = await api('sync', { openPages: ['trip'] })
    assert.ok(partial.deferredBodies.includes('library999'))
  }
  const commits = [], errors = [], reads = []
  page.on('request', r => {
    if (r.url() !== base + '/api/team' || r.method() !== 'POST') return
    const data = r.postDataJSON()
    if (data.action === 'commit') commits.push(data.delta)
    if (data.action === 'page-bodies') reads.push(...Object.keys(data.pages))
  })
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(base + '/#/trip')
  await waitForEditor(page, 'trip')
  await page.locator('.calendar-grid').waitFor()
  const card = id => page.locator('.calendar-grid .record-calendar[data-row="' + id + '"]')
  const day = n => page.locator('.month-cell[data-day="' + key(n) + '"]')
  const state = async () => (await api('sync')).doc.pages
  const startDrag = async (id, edge, n) => {
    const source = edge ? card(id).locator('.calendar-resize.' + edge) : card(id).first()
    await source.hover()
    const a = await source.boundingBox(), b = await day(n).boundingBox()
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height - 12, { steps: 14 })
  }
  const save = async (id, edge, n, expected) => {
    const before = commits.length
    await startDrag(id, edge, n)
    assert.equal(commits.length, before, 'pointer motion must not save intermediate dates')
    const saved = page.waitForResponse(r => r.url() === base + '/api/team' &&
      changedPages(r.request().postDataJSON())?.[id]?.props?.due)
    await page.mouse.up()
    assert.equal((await saved).status(), 200)
    const current = await state()
    assert.deepEqual(current[id].props.due, expected)
    assert.equal(current[id].props.backup, key(-2), 'must change only the displayed date property')
    assert.equal(commits.length, before + 1)
    assert.deepEqual(Object.keys(commits.at(-1).pages), [id])
  }
  return { page, card, day, key, save, startDrag, state, errors, commits, api, reads }
}

test('calendar move saves the first edit without draining 1,000 deferred note bodies',
  { skip: !process.env.BOUNDLESS_TEAM_BIN }, async () => withWorkspace(async (base, browser) => {
    const { page, key, save, reads, state, commits, errors } = await fixture(base, browser, true)
    const before = await state()
    await save('photo', '', 3, key(3))
    const after = await state()
    assert.ok(reads.length <= 16, 'unrelated body reads: ' + reads.length)
    assert.deepEqual(Object.keys(commits[0].pages), ['photo'])
    for (let i = 0; i < 1000; i++) assert.deepEqual(after['library' + i], before['library' + i])
    assert.deepEqual(errors, [])
    await page.context().close()
  }))

test('open calendar overflow follows peer edits, keeps the focused row and dismisses when no events are hidden', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, day, key, api, errors, commits } = await fixture(base, browser)
    const more = day(9).locator('.calendar-more'), menu = page.locator('#pop .popover')
    const peer = async patches => {
      const head = await api('sync')
      const pages = Object.fromEntries(Object.entries(patches).map(([id, patch]) =>
        [id, { ...head.doc.pages[id], ...patch }]))
      await api('commit', { since: head.rev, access: head.access, versions: head.versions,
        request: randomUUID(), delta: { pages } })
    }
    await more.click()
    const last = menu.getByRole('button', { name: '活动 5', exact: true })
    await last.focus()
    await peer({ crowd4: { trash: Date.now(), removedAt: Date.now() }, crowd5: { title: '林间晚餐' } })
    await more.filter({ hasText: '+1' }).waitFor()
    const renamed = menu.getByRole('button', { name: '林间晚餐', exact: true })
    await renamed.waitFor()
    assert.equal(await menu.getByRole('button').count(), 1)
    assert.equal(await more.getAttribute('aria-expanded'), 'true')
    assert.ok(await renamed.evaluate(el => document.activeElement === el))
    await peer({ crowd5: { title: '傍晚散步' } })
    const current = menu.getByRole('button', { name: '傍晚散步', exact: true })
    await current.waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await more.evaluate(el => document.activeElement === el))
    await more.click()
    await current.waitFor()
    await current.click()
    await page.locator('#peek [data-doc="crowd5"]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#peek [data-doc="crowd5"]').waitFor({ state: 'detached' })
    await more.click()
    await current.waitFor()
    await peer({ crowd5: { props: { due: key(11) } } })
    await more.waitFor({ state: 'detached' })
    await menu.waitFor({ state: 'detached' })
    assert.equal(await page.locator('#peek .peek-panel').count(), 0)
    assert.deepEqual(commits, [])
    assert.deepEqual(errors, [])
  })
})

test('monthly calendar spans lanes, resizes either end, cancels cleanly and saves the record', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, card, day, key, save, startDrag, state, errors, commits } = await fixture(base, browser)
    assert.equal(await card('stay').count(), 1, 'a three-day record should be one card')
    const slot = await day(0).boundingBox()
    const stay = await card('stay').boundingBox(), photo = await card('photo').boundingBox()
    assert.ok(stay.width > 2.8 * slot.width && stay.width <= 3 * slot.width)
    assert.ok(stay.y + stay.height <= photo.y || photo.y + photo.height <= stay.y)
    assert.equal(await card('fixed').locator('.calendar-resize').count(), 0)
    assert.equal(await card('train').count(), 2, 'cross-week cards split on the week boundary')
    assert.equal(await card('train').locator('.calendar-resize').count(), 2)
    assert.match(await day(9).innerText(), /\+2/)
    await startDrag('photo', 'right', 3)
    await page.locator('.calendar-ghost').first().waitFor()
    assert.equal((await state()).photo.props.due, key(1))
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert.equal(await page.locator('.calendar-ghost').count(), 0)
    assert.equal(commits.length, 0)
    for (const edge of ['left', 'right']) {
      // Releasing on the same card after an inward drag used to click the card.
      const grip = card('stay').locator('.calendar-resize.' + edge)
      await grip.hover()
      const rect = await card('stay').boundingBox()
      await page.mouse.down()
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 6 })
      await page.locator('.calendar-ghost').first().waitFor()
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.equal(await page.locator('#peek .peek-panel').count(), 0)
      assert.equal(commits.length, 0)
    }
    await save('photo', 'right', 3, { start: key(1), end: key(3) })
    await save('photo', 'left', 0, { start: key(0), end: key(3) })
    await save('photo', 'left', 3, key(3))
    await save('photo', 'left', 1, { start: key(1), end: key(3) })
    await save('photo', '', 4, { start: key(3), end: key(5) })
    await save('train', 'right', 8, { start: key(5) + 'T20:00', end: key(8) + 'T09:30' })
    await page.reload()
    await waitForEditor(page, 'trip')
    await card('photo').waitFor()
    const restored = await card('photo').boundingBox(), thursday = await day(3).boundingBox()
    assert.ok(Math.abs(restored.x - thursday.x) < 9 && restored.width > 2.8 * thursday.width)
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})

test('calendar controls stay in reach after horizontal scroll and interrupted adjustments never save', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, card, commits, errors, startDrag, key, state } = await fixture(base, browser)
    await page.setViewportSize({ width: 320, height: 667 })
    const canvas = page.locator('.db-canvas').first()
    const today = canvas.getByRole('button', { name: '今天', exact: true })
    await canvas.evaluate(el => { el.scrollLeft = el.scrollWidth })
    assert.ok(await canvas.evaluate(el => el.scrollLeft > 100))
    for (const side of ['right', 'left']) {
      if (side === 'left') await canvas.evaluate(el => { el.scrollLeft = 0 })
      const rect = await today.boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 320, 'Today must be visible on both ends')
    }
    await page.setViewportSize({ width: 1280, height: 900 })
    await startDrag('photo', 'right', 3)
    await page.locator('.calendar-resize-tip').waitFor()
    // Keep the native pointer captured past the shared tooltip delay.
    await page.waitForTimeout(620)
    assert.equal(await page.locator('#tooltip:visible').count(), 0, 'only show the proposed dates')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert.equal(await page.locator('.calendar-resize-tip').count(), 0)
    assert.equal(await card('bad').count(), 1, 'a reversed range must remain accessible at the valid start')
    assert.equal(await card('bad').locator('.calendar-resize').count(), 0)
    assert.deepEqual((await state()).bad.props.due, { start: key(5), end: key(4) })
    assert.equal(commits.length, 0)
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})

test('calendar keyboard adjustments keep focus on the edited edge and both overnight times', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, card, key, state, errors } = await fixture(base, browser)
    const edge = card('train').locator('.calendar-resize.right')
    await edge.focus()
    for (const [arrow, end] of [['ArrowLeft', 6], ['ArrowRight', 7]]) {
      const saved = page.waitForResponse(r => r.url() === base + '/api/team' &&
        changedPages(r.request().postDataJSON())?.train?.props?.due)
      await page.keyboard.press(arrow)
      assert.equal((await saved).status(), 200)
      assert.deepEqual((await state()).train.props.due, { start: key(5) + 'T20:00', end: key(end) + 'T09:30' })
      assert.ok(await edge.evaluate(el => document.activeElement === el), 'a second keypress should adjust the same edge')
    }
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})
