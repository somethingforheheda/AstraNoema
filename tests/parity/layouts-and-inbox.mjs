// End-to-end Chromium behavioral suite replacing Wave 7 source-regex assertions:
// person/checkbox board grouping & drag, timeline pointercancel cleanup, person chart & form
// resetters, rich inline-code format state & link popover actions, discussion @-mention people,
// and page-less AI chat inbox notifications.
import './page-layout.mjs'
import './page-outline.mjs'
import './collections.mjs'
import './import-resume.mjs'
import './staged-pages.mjs'
import './shared-index.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const mkCol = (id, type, name, extra = {}) => ({ id, type, name, width: 170, options: [], ...extra })
const mkPage = (id, title, parent, blocks, extra = {}) => ({
  id,
  title,
  parent,
  blocks,
  props: {},
  created: Date.now(),
  updated: Date.now(),
  ...extra,
})
const mkView = (id, name, layout, extra = {}) => ({
  id,
  name,
  layout,
  filters: [],
  sorts: [],
  hidden: [],
  widths: {},
  wrap: {},
  calc: {},
  ...extra,
})

function monthDay(day) {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}-${String(day).padStart(2, '0')}`
}

async function apiClient(baseUrl, auth) {
  return async (action, fields = {}) => {
    const res = await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ action, ...fields }),
    })
    assert.equal(res.status, 200, `${action} returned ${res.status}`)
    return res.json()
  }
}

async function joinMember(baseUrl, ownerApi, username, name) {
  const { code } = await ownerApi('invite', { kind: 'member', role: 4 })
  const headers = { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Boundless': '1' }
  const res = await fetch(baseUrl + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'join', username, name, password: randomUUID(), invite: code }),
  })
  assert.equal(res.status, 200, `join ${username} returned ${res.status}`)
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  const auth = { ...headers, Cookie: cookie }
  const api = await apiClient(baseUrl, auth)
  const me = await api('me')
  return { id: me.user.id, name, cookie, auth, api }
}

async function waitCommit(page, baseUrl, actionFn) {
  const pending = page.waitForResponse(
    (r) =>
      r.url() === baseUrl + '/api/team' &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON()?.action === 'commit',
    { timeout: 15000 },
  )
  await actionFn()
  const res = await pending
  assert.equal(res.status(), 200, 'commit response must succeed')
  return res.json()
}

async function switchView(page, name) {
  const tab = page.locator('.database .db-tabs .view-tab').filter({ hasText: name }).first()
  await tab.waitFor({ state: 'visible', timeout: 10000 })
  if ((await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click()
  }
}

async function dragCardToSection(page, rowId, targetSectionLocator) {
  const card = page.locator(`.database .record-card[data-row="${rowId}"]`).first()
  await card.waitFor({ state: 'visible', timeout: 10000 })
  await targetSectionLocator.waitFor({ state: 'visible', timeout: 10000 })
  const srcHandle = await card.elementHandle()
  const dstHandle = await targetSectionLocator.elementHandle()
  await page.evaluate(
    ([src, dst]) => {
      const dt = new DataTransfer()
      const dstRect = dst.getBoundingClientRect()
      const cx = dstRect.left + dstRect.width / 2
      const cy = dstRect.top + Math.min(dstRect.height / 2, 120)
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
      dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }))
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }))
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }))
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }))
    },
    [srcHandle, dstHandle],
  )
}

test('A reconnected tab picks up database CSS without replacing the editor or losing input', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = await apiClient(base, authenticated)
    const { rev, access } = await api('sync')
    const chart = { id: 'plot', type: 'database', db: 'work', views: [
      mkView('trend', 'Report', 'chart', { chart: 'column', group: 'title', chartValue: 'hours', chartAgg: 'sum' }),
    ] }
    const pages = {
      account: mkPage('account', 'Monthly report', null, [{ id: 'lead', type: 'text', html: 'Original' }, chart]),
      alternate: mkPage('alternate', 'Other note', null, [{ id: 'other', type: 'text', html: 'Example' }]),
      week: mkPage('week', 'Week one', 'account', [], { db: 'work', num: 1, props: { hours: 12 } }),
    }
    const work = { id: 'work', page: 'account', title: 'Monthly totals', columns: [
      mkCol('title', 'title', 'Week'), mkCol('hours', 'number', 'Hours'),
    ], order: ['week'], seq: 1, templates: [] }
    await api('commit', { since: rev, access, versions: { pages: {}, dbs: {} }, request: randomUUID(), delta: { pages, dbs: { work } } })
    const page = await openPage(browser, base, cookie)
    const prior = 'a'.repeat(24)
    const broken = 'b'.repeat(24)
    const stale = '.database.layout-chart>.db-canvas{--overshoot:180px}.column-chart{justify-content:flex-start}'
    const isSync = r => r.url() === base + '/api/team' && r.postDataJSON()?.action === 'sync'
    const styles = []
    let version = prior
    let navigations = 0
    try {
      page.setDefaultTimeout(5500)
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (request.isNavigationRequest()) {
          navigations++
          const response = await route.fetch()
          const body = (await response.text()).replace(/href="\/database\.css[^"]*"/, 'href="/database.css?v=' + prior + '"')
          return route.fulfill({ response, body })
        }
        if (url.pathname === '/database.css') {
          const v = url.searchParams.get('v')
          styles.push(v)
          if (v === broken) return route.abort()
          if (v === prior) {
            const response = await route.fetch()
            return route.fulfill({ response, body: await response.text() + stale })
          }
        }
        if (isSync(request) && version) {
          const response = await route.fetch()
          const headers = { ...response.headers(), 'x-boundless-db-css': version }
          return route.fulfill({ response, headers })
        }
        return route.continue()
      })
      const reveal = async (id) => {
        await page.locator('#sidebar .side-page[data-page="' + id + '"] .page-open').first().click()
        await waitForEditor(page, id)
      }
      const sync = async next => {
        version = next
        const done = page.waitForResponse(r => isSync(r.request()))
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        return (await done).headers()['x-boundless-db-css']
      }
      await page.goto(base + '/#/account')
      await waitForEditor(page, 'account')
      await reveal('alternate')
      await reveal('account')
      const panel = page.locator('#scroll .chart-panel')
      const overflow = () => panel.evaluate(el =>
        el.getBoundingClientRect().right - el.closest('.doc').querySelector('.page-title').getBoundingClientRect().right)
      assert.ok(await overflow() > 100)
      await sync(prior)
      assert.deepEqual(styles, [prior])
      const lead = page.locator('#scroll .b-text .rich').first()
      await lead.click()
      await page.keyboard.press('End')
      await page.keyboard.insertText(' retained')
      const original = await lead.elementHandle()
      const latest = await sync('')
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.column-chart')).justifyContent === 'space-around')
      assert.ok(Math.abs(await overflow()) <= 1)
      assert.match(latest, /^[a-f0-9]{24}$/)
      await sync('')
      assert.deepEqual(styles, [prior, latest])
      const failure = page.waitForEvent('requestfailed', req => req.url().endsWith('?v=' + broken))
      await sync(broken)
      await failure
      await page.waitForFunction(() => document.querySelectorAll('link[href^="/database.css"]').length === 1)
      assert.ok(Math.abs(await overflow()) <= 1, 'failed CSS load must leave the working sheet active')
      await sync(broken)
      await sync('invalid')
      await sync('')
      assert.deepEqual(styles, [prior, latest, broken])
      assert.equal(navigations, 1)
      assert.equal(await original.evaluate(el => el === document.activeElement && el.textContent.includes('retained')), true)
      const saved = page.waitForResponse(r => r.url() === base + '/api/team' && r.request().postDataJSON()?.action === 'commit')
      await page.keyboard.insertText(' text')
      await saved
      assert.match((await api('sync')).doc.pages.account.blocks[0].html, /retained text/)
    } finally {
      await page.context().close()
    }
  })
})

test('Inline calendars and other database views keep the reading column after the sidebar closes', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = await apiClient(base, authenticated)
    const { rev, access } = await api('sync')
    const types = ['calendar', 'timeline', 'gallery', 'board', 'list', 'form', 'table', 'chart']
    const blocks = types.map((layout, i) => ({
      id: 'db' + i, type: 'database', db: 'reports', linked: i !== 0,
      views: [mkView('v' + i, layout, layout, { date: 'when', chart: 'column', group: 'title' })],
    }))
    const report = mkPage('report', 'Weekly planning', null, [
      { id: 'intro', type: 'text', html: 'A short introduction' }, ...blocks,
    ])
    const event = mkPage('edge', 'Scheduled', 'report', [], { db: 'reports', num: 1, props: { when: monthDay(5) } })
    const reports = {
      id: 'reports', title: 'Schedule', page: 'report', order: ['edge'], seq: 1, templates: [],
      columns: [mkCol('title', 'title', 'Title'), mkCol('when', 'date', 'Day'), mkCol('last', 'text', 'Last', { width: 740 })],
    }
    await api('commit', { since: rev, access, versions: { pages: {}, dbs: {} }, request: randomUUID(),
      delta: { pages: { report, edge: event }, dbs: { reports } } })
    const page = await openPage(browser, base, cookie)
    try {
      await page.setViewportSize({ width: 1470, height: 880 })
      await page.goto(base + '/#/report')
      await waitForEditor(page, 'report')
      await page.locator('#scroll .calendar-grid').first().waitFor()
      const bounds = () => page.evaluate(() => {
        const host = document.querySelector('#scroll')
        const side = host.querySelector('.page-title').getBoundingClientRect()
        const mismatch = []
        for (const db of host.querySelectorAll('.database')) {
          const canvas = db.querySelector('.db-canvas')
          const nodes = [db, db.querySelector('.db-toolbar'), canvas, db.querySelector('.calendar-controls')]
          for (const node of nodes.filter(Boolean)) {
            const box = node.getBoundingClientRect()
            if (Math.abs(box.right - side.right) > 1 || (node !== canvas && Math.abs(box.left - side.left) > 1))
              mismatch.push([db.className, node.className, Math.round(box.right - side.right)])
          }
        }
        return { mismatch, count: host.querySelectorAll('.database').length, overflow: host.scrollWidth - host.clientWidth }
      })
      const check = async () => {
        const state = await bounds()
        assert.equal(state.count, types.length)
        assert.deepEqual(state.mismatch, [])
        assert.ok(state.overflow <= 1)
      }
      await check()
      await page.locator('#sidebar .side-close-toggle').first().click()
      await page.mouse.move(1100, 60)
      await page.waitForFunction(() => {
        const scroll = document.querySelector('#scroll')
        return scroll.clientWidth >= innerWidth - 24 && !document.querySelector('#workspace.side-moving') &&
          Math.abs(scroll.getBoundingClientRect().left) < 1
      })
      await check()
      await page.setViewportSize({ width: 390, height: 830 })
      await check()
      const overflow = await page.evaluate(async () => {
        const month = document.querySelector('#scroll .layout-calendar .db-canvas')
        const table = document.querySelector('#scroll .layout-table .db-vscroll')
        const controls = month.querySelector('.calendar-controls')
        const left = controls.getBoundingClientRect().left
        month.scrollLeft = month.scrollWidth
        table.scrollLeft = table.scrollWidth
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
        return [month.scrollLeft, table.scrollLeft, Math.abs(controls.getBoundingClientRect().left - left),
          Math.abs(month.getBoundingClientRect().right - month.querySelector('.calendar-grid').getBoundingClientRect().right)]
      })
      assert.ok(overflow[0] > 0 && overflow[1] > 0 && overflow[2] <= 1 && overflow[3] <= 1, JSON.stringify(overflow))
    } finally {
      await page.context().close()
    }
  })
})

test('Inline charts fit the reading column and keep dense bars and long values accessible', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = await apiClient(base, authenticated)
    const { rev, access } = await api('sync')
    const pages = {}, dbs = {}
    const reports = { weekly: 3, yearly: 16, narrow: 3, donut: 3, line: 3 }
    const groups = ['Development and research across regions', 'Operations', 'Design']
    for (const [id, count] of Object.entries(reports)) {
      const db = id + 'db'
      const legend = id === 'donut' || id === 'line'
      const view = mkView(id + 'view', 'Hours', 'chart', {
        chart: legend ? id : 'column', group: legend ? 'team' : 'title', chartValue: 'hours', chartAgg: 'sum',
      })
      const intro = { id: id + 'intro', type: 'text', html: 'Review' }
      const chart = { id: id + 'chart', type: 'database', db, views: [view] }
      if (id === 'narrow') {
        Object.assign(intro, { columns: 'pair', side: 0, columnRatio: 80 })
        Object.assign(chart, { columns: 'pair', side: 1 })
      }
      pages[id] = mkPage(id, 'Work report', null, [intro, chart], { full: id === 'yearly' })
      const measure = id === 'weekly' ? 'Focus hours' : 'TotalUninterruptedFocusHoursDuringTheCurrentReportingPeriod'
      const columns = [mkCol('title', 'title', 'Week'), mkCol('hours', 'number', measure)]
      if (legend) columns.push(mkCol('team', 'select', 'Team', { options: groups.map(name => ({ name, color: 'green' })) }))
      const order = Array.from({ length: count }, (_, i) => id + 'row' + i)
      order.forEach((key, i) => {
        const props = legend ? { team: groups[i], hours: 98765432.1 + i } : { hours: i + 10 }
        pages[key] = mkPage(key, 'Week ' + (i + 1), id, [], { db, num: i + 1, props })
      })
      dbs[db] = { id: db, page: id, title: 'Trend', columns, order, seq: count, templates: [] }
    }
    await api('commit', { since: rev, access, versions: { pages: {}, dbs: {} }, request: randomUUID(), delta: { pages, dbs } })
    const page = await openPage(browser, base, cookie)
    try {
      for (const id of Object.keys(reports)) {
        await page.goto(base + '/#/' + id)
        await waitForEditor(page, id)
        for (const width of [1470, 375]) {
          await page.setViewportSize({ width, height: 880 })
          const panel = page.locator('#scroll .chart-panel')
          const bounds = await panel.evaluate(el => {
            const { left, right } = el.getBoundingClientRect()
            const frame = el.closest('.column') || el.closest('.doc').querySelector('.page-title')
            const area = frame.getBoundingClientRect()
            return [left - area.left, right - area.right, el.scrollWidth - el.clientWidth]
          })
          assert.ok(bounds.every(n => Math.abs(n) <= 1), id + ' at ' + width + ': ' + bounds)
          if (id === 'donut' || id === 'line') {
            const entries = panel.locator('.legend-item')
            assert.equal(await entries.count(), groups.length)
            assert.ok(await entries.evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1)))
            const labels = panel.locator(id === 'line' ? '.line-chart text' : '.donut-num')
            assert.equal(await labels.count(), id === 'line' ? 5 : 1)
            assert.ok(await labels.evaluateAll(nodes => nodes.every(node => {
              const box = node.getBoundingClientRect()
              const area = node.parentElement.getBoundingClientRect()
              return box.left >= area.left - 1 && box.right <= area.right + 1
            })), 'axis and total stay within the plot')
            await entries.filter({ hasText: groups[0] }).click()
            await page.locator('#pop .popover').first().waitFor()
            assert.match(await page.locator('#pop').innerText(), /Week 1/)
            await page.keyboard.press('Escape')
            continue
          }
          const plot = panel.locator('.column-chart')
          assert.equal(await plot.locator('.col-fill').count(), reports[id])
          const edgeSpace = () => plot.evaluate(el => {
            const box = el.getBoundingClientRect()
            const items = el.querySelectorAll('.col-fill')
            return [
              items[0].getBoundingClientRect().left - box.left,
              box.right - items[items.length - 1].getBoundingClientRect().right,
            ]
          })
          const [first, last] = await edgeSpace()
          if (id === 'weekly') {
            assert.ok(first >= 0 && Math.abs(first - last) <= 1, 'sparse bars should be centered')
          } else if (id === 'yearly' && width === 375) {
            assert.ok(first >= 0 && last < 0)
            await plot.evaluate(el => { el.scrollLeft = el.scrollWidth })
            assert.ok((await edgeSpace())[1] >= 0, 'last bar should be reachable')
          }
        }
      }
    } finally {
      await page.context().close()
    }
  })
})

test('Board, form, timeline, rich links and notifications', async (t) => {
  await withWorkspace(async (baseUrl, browser) => {
    const { cookie, authenticated: ownerAuth } = await newOwner(baseUrl)
    const ownerApi = await apiClient(baseUrl, ownerAuth)
    const ownerMe = await ownerApi('me')
    const ownerId = ownerMe.user.id

    const alice = await joinMember(baseUrl, ownerApi, 'alice_w7', 'Alice Member')
    const bob = await joinMember(baseUrl, ownerApi, 'bob_w7', 'Bob Outside')

    const day05 = monthDay(5)
    const day07 = monthDay(7)
    const day10 = monthDay(10)

    const [mainId, privateId, dbId] = ['w7_main', 'w7_private', 'w7_db']
    const [rOwner, rOwner2, rAlice, rUnassigned] = ['w7_r_owner', 'w7_r_owner2', 'w7_r_alice', 'w7_r_none']

    const init = await ownerApi('sync')
    await ownerApi('commit', {
      since: init.rev,
      access: init.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      label: 'seed-wave7',
      delta: {
        home: mainId,
        pages: {
          [mainId]: mkPage(mainId, 'Wave 7 Hub', null, [
            {
              id: 'b_rich',
              type: 'text',
              html: 'Plain intro and <code>codeToken</code> with <a href="https://example.test/wave7-doc">Wave7 Spec</a>',
            },
            {
              id: 'b_db',
              type: 'database',
              db: dbId,
              views: [
                mkView('v_board_person', 'Person Board', 'board', { group: 'owner', hideEmpty: false }),
                mkView('v_board_check', 'Check Board', 'board', { group: 'done', hideEmpty: false }),
                mkView('v_timeline', 'Timeline', 'timeline', { date: 'due' }),
                mkView('v_chart', 'Person Chart', 'chart', {
                  group: 'owner',
                  chart: 'bar',
                  chartValue: 'points',
                  chartAgg: 'sum',
                  chartSort: 'label_asc',
                }),
                mkView('v_form', 'Intake Form', 'form'),
              ],
            },
          ]),
          [privateId]: mkPage(privateId, 'Owner Private Page', null, [
            { id: 'b_priv', type: 'text', html: 'Private body' },
          ]),
          [rOwner]: mkPage(rOwner, 'Owner Task', mainId, [], {
            db: dbId,
            num: 1,
            props: { owner: [ownerId], done: false, stage: 'Todo', points: 30, due: { start: day05, end: day07 } },
          }),
          [rOwner2]: mkPage(rOwner2, 'Owner Secondary', mainId, [], {
            db: dbId,
            num: 2,
            props: { owner: [ownerId], done: false, stage: 'Todo', points: 25, due: day10 },
          }),
          [rAlice]: mkPage(rAlice, 'Alice Task', mainId, [], {
            db: dbId,
            num: 3,
            props: { owner: [alice.id], done: true, stage: 'Done', points: 45, due: day10 },
          }),
          [rUnassigned]: mkPage(rUnassigned, 'Unassigned Task', mainId, [], {
            db: dbId,
            num: 4,
            props: { owner: [], done: false, stage: 'Todo', points: 10 },
          }),
        },
        dbs: {
          [dbId]: {
            id: dbId,
            title: 'Wave 7 Tracker',
            page: mainId,
            seq: 4,
            order: [rOwner, rOwner2, rAlice, rUnassigned],
            templates: [],
            columns: [
              mkCol('title', 'title', 'Name'),
              mkCol('owner', 'person', 'Assignee'),
              mkCol('done', 'check', 'Done'),
              mkCol('stage', 'select', 'Stage', {
                options: [
                  { name: 'Todo', color: 'gray' },
                  { name: 'Doing', color: 'blue' },
                  { name: 'Done', color: 'green' },
                ],
              }),
              mkCol('points', 'number', 'Points'),
              mkCol('due', 'date', 'Due'),
            ],
          },
        },
      },
    })
    await ownerApi('grant', { page: mainId, target: alice.id, role: 4 })

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    // Keep copy assertions inside this isolated browser profile.
    await context.addInitScript(() => {
      let text = ''
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async value => { text = value }, readText: async () => text },
      })
    })
    const eq = cookie.indexOf('=')
    await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), url: baseUrl }])

    const pageErrors = []
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (err) => pageErrors.push(err.message))

    try {
      await page.goto(baseUrl + '/#/' + mainId)
      await waitForEditor(page, mainId)

      await t.test('1. Person & checkbox board headers render icons/names and persist cross-group drag', async () => {
        await switchView(page, 'Person Board')
        const board = page.locator('.database .cards-view.board')
        await board.waitFor({ state: 'visible' })

        const ownerSection = board.locator('.card-section').filter({ has: page.locator(`.group-label[data-group-key="v_board_person:${ownerId}"]`) })
        const aliceSection = board.locator('.card-section').filter({ has: page.locator(`.group-label[data-group-key="v_board_person:${alice.id}"]`) })

        // Person group headers render person icon + resolved user name (not raw hex ID).
        assert.equal(await ownerSection.locator('.group-label .row svg.i-person').count(), 1)
        assert.match(await ownerSection.locator('.group-label').textContent(), /Sample Owner/)
        assert.doesNotMatch(await ownerSection.locator('.group-label').textContent(), new RegExp(ownerId))

        assert.equal(await aliceSection.locator('.group-label .row svg.i-person').count(), 1)
        assert.match(await aliceSection.locator('.group-label').textContent(), /Alice Member/)
        assert.doesNotMatch(await aliceSection.locator('.group-label').textContent(), new RegExp(alice.id))
        assert.equal(await ownerSection.locator(`.record-card[data-row="${rOwner}"]`).count(), 1)

        // Drag card from Sample Owner group to Alice Member group and verify persistence across reload.
        await waitCommit(page, baseUrl, () => dragCardToSection(page, rOwner, aliceSection))
        assert.equal(await aliceSection.locator(`.record-card[data-row="${rOwner}"]`).count(), 1)

        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(page, mainId)
        await switchView(page, 'Person Board')
        const aliceSectionAfter = page
          .locator('.database .cards-view.board .card-section')
          .filter({ has: page.locator(`.group-label[data-group-key="v_board_person:${alice.id}"]`) })
        await aliceSectionAfter.locator(`.record-card[data-row="${rOwner}"]`).waitFor({ state: 'visible' })
        const syncedPerson = await ownerApi('sync')
        assert.deepEqual(syncedPerson.doc.pages[rOwner].props.owner, [alice.id])

        // Checkbox board renders checkSquare for true and square for false, and persists drag.
        await switchView(page, 'Check Board')
        const trueSection = page
          .locator('.database .cards-view.board .card-section')
          .filter({ has: page.locator('.group-label[data-group-key="v_board_check:true"]') })
        const falseSection = page
          .locator('.database .cards-view.board .card-section')
          .filter({ has: page.locator('.group-label[data-group-key="v_board_check:false"]') })

        assert.equal(await trueSection.locator('.group-label .row svg.i-checkSquare').count(), 1)
        assert.match(await trueSection.locator('.group-label').textContent(), /已勾选|Checked/)
        assert.equal(await falseSection.locator('.group-label .row svg.i-square').count(), 1)
        assert.match(await falseSection.locator('.group-label').textContent(), /未勾选|Unchecked/)
        assert.equal(await trueSection.locator(`.record-card[data-row="${rAlice}"]`).count(), 1)
        assert.equal(await falseSection.locator(`.record-card[data-row="${rUnassigned}"]`).count(), 1)

        await waitCommit(page, baseUrl, () => dragCardToSection(page, rUnassigned, trueSection))
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(page, mainId)
        await switchView(page, 'Check Board')
        const trueSectionAfter = page
          .locator('.database .cards-view.board .card-section')
          .filter({ has: page.locator('.group-label[data-group-key="v_board_check:true"]') })
        await trueSectionAfter.locator(`.record-card[data-row="${rUnassigned}"]`).waitFor({ state: 'visible' })
        const syncedCheck = await ownerApi('sync')
        assert.equal(syncedCheck.doc.pages[rUnassigned].props.done, true)
      })

      await t.test('2. Timeline bar resize cleans up on pointercancel without committing and commits on pointerup', async () => {
        await switchView(page, 'Timeline')
        const bar = page.locator(`.database .time-row[data-row="${rOwner}"] .time-entry`)
        const rightHandle = bar.locator('.time-handle.right')
        await rightHandle.waitFor({ state: 'visible' })
        // Wait for the .db-canvas entrance slide and any CSS transitions to finish before
        // measuring the 7px handle; Playwright's 2-rAF stability check can return while a
        // compositor-driven WAAPI animation is still pending its first frame, or retry into
        // inline:'start' and scroll the handle behind the sticky .time-name column.
        const settledHandleCenter = async () => {
          await rightHandle.evaluate(async (el) => {
            const scope = el.closest('.database') || document.body
            for (let pass = 0; pass < 4; pass++) {
              const running = scope
                .getAnimations({ subtree: true })
                .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
              if (!running.length) break
              await Promise.all(running.map((a) => a.finished.catch(() => {})))
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          })
          await rightHandle.scrollIntoViewIfNeeded()
          const box = await rightHandle.boundingBox()
          assert.ok(box && box.width > 0 && box.height > 0, 'right resize handle must have bounding box')
          const x = box.x + box.width / 2
          const y = box.y + box.height / 2
          const hit = await rightHandle.evaluate((el, pt) => {
            const target = document.elementFromPoint(pt.x, pt.y)
            return target === el || el.contains(target)
          }, { x, y })
          assert.ok(hit, 'right resize handle center must receive pointer events')
          return { x, y }
        }

        const origGridCol = await bar.evaluate((el) => el.style.gridColumn)
        let cancelCommits = 0
        const trackCommit = (req) => {
          if (req.url() === baseUrl + '/api/team' && req.method() === 'POST') {
            try {
              if (req.postDataJSON()?.action === 'commit') cancelCommits++
            } catch {}
          }
        }
        page.on('request', trackCommit)
        let pressed = false
        try {
          const { x: startX, y: startY } = await settledHandleCenter()

          // Real input creates an active primary pointer eligible for capture.
          // Keep its id for the cancellation event the browser API cannot send.
          await rightHandle.evaluate(el => {
            el.addEventListener('pointerdown', ev => { el.dataset.testPointer = String(ev.pointerId) }, {once:true})
          })
          await page.mouse.move(startX, startY)
          await page.mouse.down()
          pressed = true
          await page.mouse.move(startX + 100, startY, { steps: 5 })

          // Preview tooltip and extended span must appear while dragging.
          const tip = bar.locator('.timeline-resize-tip')
          await tip.waitFor({ state: 'visible' })
          const previewGridCol = await bar.evaluate((el) => el.style.gridColumn)
          assert.notEqual(previewGridCol, origGridCol, 'pointermove should preview extended timeline bar')

          // pointercancel removes tooltip, restores original span, and detaches listeners.
          await rightHandle.evaluate(el => {
            const pointerId = Number(el.dataset.testPointer)
            el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, isPrimary: true, pointerId }))
          })
          await page.mouse.move(startX + 220, startY, { steps: 4 })
          await page.mouse.up()
          pressed = false

          assert.equal(await page.locator('.database .timeline-resize-tip').count(), 0)
          assert.equal(await bar.evaluate((el) => el.style.gridColumn), origGridCol)
          assert.equal(cancelCommits, 0, 'pointercancel must never trigger a commit')
        } finally {
          if (pressed) await page.mouse.up().catch(() => {})
          page.off('request', trackCommit)
        }

        const afterCancel = await ownerApi('sync')
        assert.deepEqual(afterCancel.doc.pages[rOwner].props.due, { start: day05, end: day07 })

        // Positive control: normal pointerdown -> pointermove -> pointerup commits and survives reload.
        const { x, y } = await settledHandleCenter()
        await waitCommit(page, baseUrl, async () => {
          let down = false
          try {
            await page.mouse.move(x, y)
            await page.mouse.down()
            down = true
            await page.mouse.move(x + 80, y, { steps: 6 })
            await page.mouse.up()
            down = false
          } finally {
            if (down) await page.mouse.up().catch(() => {})
          }
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(page, mainId)
        const afterResize = await ownerApi('sync')
        assert.equal(afterResize.doc.pages[rOwner].props.due.start, day05)
        assert.ok(afterResize.doc.pages[rOwner].props.due.end > day07, 'completed resize must persist extended end date')
      })

      await t.test('3. Person chart resolves labels/sorting/popover and form resets custom pickers & person fields', async () => {
        await switchView(page, 'Person Chart')
        const bars = page.locator('.database .bar-chart .bar-item')
        await bars.first().waitFor({ state: 'visible' })

        const labels = await bars.locator('.bar-name').allTextContents()
        const values = await bars.locator('.bar-value').allTextContents()
        const aliceIdx = labels.findIndex((t) => t.includes('Alice Member'))
        const ownerIdx = labels.findIndex((t) => t.includes('Sample Owner'))
        assert.ok(aliceIdx >= 0 && ownerIdx >= 0, `expected resolved person labels, got ${JSON.stringify(labels)}`)
        assert.ok(aliceIdx < ownerIdx, `label_asc should sort Alice Member before Sample Owner: ${JSON.stringify(labels)}`)
        assert.equal(await bars.nth(aliceIdx).locator('svg.i-person').count(), 1)
        assert.equal(values[aliceIdx].trim(), '75') // Alice Task (45) + moved Owner Task (30)
        assert.equal(values[ownerIdx].trim(), '25') // Owner Secondary (25)

        // Clicking a person bar opens popover titled with resolved person name (not user ID).
        await bars.nth(aliceIdx).click()
        const popLabel = page.locator('#pop .popover .menu-label').first()
        await popLabel.waitFor({ state: 'visible' })
        assert.equal((await popLabel.textContent()).trim(), 'Alice Member')
        const popText = await page.locator('#pop .popover').textContent()
        assert.match(popText, /Alice Task/)
        assert.match(popText, /Owner Task/)
        await page.keyboard.press('Escape')

        // Form view supports person checkboxes and resets custom select picker via resetters on submit.
        await switchView(page, 'Intake Form')
        const form = page.locator('.database form.data-form')
        await form.waitFor({ state: 'visible' })

        const titleInput = form.locator('input[required]')
        const stagePicker = form.locator('button.picker[aria-label="Stage"]')
        const initialStagePlaceholder = (await stagePicker.locator('.pick-caption').textContent()).trim()
        const aliceCheckbox = form.locator('.form-multi label', { hasText: 'Alice Member' }).locator('input[type="checkbox"]')
        const doneCheckbox = form.locator('input.tick[aria-label="Done"]')
        const pointsInput = form.locator('input[type="number"]')

        assert.equal(await form.locator('.form-multi label', { hasText: 'Alice Member' }).locator('svg.i-person').count(), 1)
        assert.equal(await form.locator('.form-multi label', { hasText: 'Sample Owner' }).locator('svg.i-person').count(), 1)

        await titleInput.fill('Form Record One')
        await stagePicker.click()
        await page.locator('[role="listbox"] [role="option"]', { hasText: 'Doing' }).first().click()
        assert.equal((await stagePicker.locator('.pick-caption').textContent()).trim(), 'Doing')
        await aliceCheckbox.check()
        await doneCheckbox.check()
        await pointsInput.fill('88')

        // A peer updating a different row must not interrupt this form draft.
        const { rev, access, versions, doc } = await alice.api('sync')
        const row = doc.pages[rUnassigned]
        const received = page.waitForResponse(async r => r.url() === baseUrl + '/api/team' &&
          r.request().postDataJSON()?.action === 'sync' && (await r.json()).doc.pages[rUnassigned]?.props.points === 17)
        await alice.api('commit', {
          since: rev, access, versions, request: randomUUID(), label: 'Update another record',
          delta: { pages: { [rUnassigned]: { ...row, props: { ...row.props, points: 17 } } } },
        })
        await received
        assert.equal(await titleInput.inputValue(), 'Form Record One')
        assert.equal((await stagePicker.locator('.pick-caption').textContent()).trim(), 'Doing')
        assert.ok(await aliceCheckbox.isChecked() && await doneCheckbox.isChecked())
        assert.equal(await pointsInput.inputValue(), '88')
        assert.ok(await pointsInput.evaluate(el => document.activeElement === el))

        await waitCommit(page, baseUrl, () => form.locator('button[type="submit"]').click())
        await page.locator('.toast', { hasText: /记录已添加|Page added/ }).first().waitFor({ state: 'visible' })
        await form.locator('.form-feedback.success', { hasText: 'Form Record One' }).waitFor({ state: 'visible' })

        // Verify both native controls and custom picker reset cleanly after submission.
        assert.equal(await titleInput.inputValue(), '')
        assert.equal((await stagePicker.locator('.pick-caption').textContent()).trim(), initialStagePlaceholder)
        assert.equal(await aliceCheckbox.isChecked(), false)
        assert.equal(await doneCheckbox.isChecked(), false)
        assert.equal(await pointsInput.inputValue(), '')

        // Submit a second entry with only a title to confirm zero stale carryover.
        await titleInput.fill('Form Record Two')
        await waitCommit(page, baseUrl, () => form.locator('button[type="submit"]').click())

        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(page, mainId)
        const synced = await ownerApi('sync')
        const records = Object.values(synced.doc.pages).filter((p) => p.db === dbId)
        const rec1 = records.find((p) => p.title === 'Form Record One')
        const rec2 = records.find((p) => p.title === 'Form Record Two')
        assert.ok(rec1 && rec2, 'both submitted form records must persist')
        assert.equal(rec1.props.stage, 'Doing')
        assert.deepEqual(rec1.props.owner, [alice.id])
        assert.equal(rec1.props.done, true)
        assert.equal(rec1.props.points, 88)
        assert.ok(!rec2.props.stage, 'second submission must not inherit stale select value')
        assert.ok(!rec2.props.owner?.length, 'second submission must not inherit stale person value')
        assert.ok(!rec2.props.done, 'second submission must not inherit stale check value')
      })

      await t.test('4. Rich inline code active state (inCode) and rich link Copy/Remove actions persist', async () => {
        const rich = page.locator('#scroll [data-bid="b_rich"] .rich')
        await rich.waitFor({ state: 'visible' })

        const selectSubstring = async (needle) => {
          await rich.evaluate((el, target) => {
            el.focus()
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            let node
            while ((node = walker.nextNode())) {
              const idx = (node.textContent || '').indexOf(target)
              if (idx >= 0) {
                const r = document.createRange()
                r.setStart(node, idx)
                r.setEnd(node, idx + target.length)
                const sel = getSelection()
                sel.removeAllRanges()
                sel.addRange(r)
                return
              }
            }
            throw new Error('text not found: ' + target)
          }, needle)
          await page.locator('#format .format-bar').waitFor({ state: 'visible', timeout: 5000 })
        }

        const codeBtn = page.locator('#format .format-bar button:has(svg.i-code)')

        // Selecting text outside <code> shows inline-code button inactive.
        await selectSubstring('Plain')
        assert.equal(await codeBtn.evaluate((el) => el.classList.contains('blue')), false)

        // Selecting text inside <code> highlights inline-code button as active (inCode).
        await selectSubstring('codeToken')
        await page.waitForFunction(
          () => document.querySelector('#format .format-bar button:has(svg.i-code)')?.classList.contains('blue') === true,
          undefined,
          { timeout: 5000 },
        )

        // Wrap plain word with inline code and ensure it persists.
        await selectSubstring('Plain')
        await waitCommit(page, baseUrl, () => codeBtn.click())
        assert.equal(await rich.locator('code', { hasText: 'Plain' }).count(), 1)

        // Click external link -> popover offers Copy link (copies exact URL) and Remove link (unlinks + persists).
        const link = rich.locator('a[href="https://example.test/wave7-doc"]')
        await link.click()
        const copyItem = page.locator('#pop .popover button:has(svg.i-duplicate)')
        await copyItem.waitFor({ state: 'visible' })
        assert.match(await copyItem.textContent(), /复制链接|Copy link/)
        await copyItem.click()
        await page.locator('.toast', { hasText: /已复制|Copied/ }).first().waitFor({ state: 'visible' })
        const copied = await page.evaluate(() => navigator.clipboard.readText())
        assert.equal(copied, 'https://example.test/wave7-doc')
        assert.equal(await link.count(), 1, 'Copy link must keep the link element intact')

        await link.click()
        const unlinkItem = page.locator('#pop .popover button:has(svg.i-unlink)')
        await unlinkItem.waitFor({ state: 'visible' })
        assert.match(await unlinkItem.textContent(), /移除链接|Remove link/)
        await waitCommit(page, baseUrl, () => unlinkItem.click())

        assert.equal(await rich.locator('a').count(), 0, 'Remove link must unwrap anchor element')
        assert.match(await rich.textContent(), /Wave7 Spec/, 'Remove link must preserve link text')

        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(page, mainId)
        const richAfter = page.locator('#scroll [data-bid="b_rich"] .rich')
        assert.equal(await richAfter.locator('a').count(), 0)
        assert.match(await richAfter.textContent(), /Wave7 Spec/)
        const syncedRich = await ownerApi('sync')
        const htmlAfter = syncedRich.doc.pages[mainId].blocks.find((b) => b.id === 'b_rich').html
        assert.doesNotMatch(htmlAfter, /<a\b/i)
        assert.match(htmlAfter, /Wave7 Spec/)
        assert.match(htmlAfter, /<code>Plain<\/code>/)
      })

      await t.test('5. Discussion @-mentions hydrate data.people and inbox renders page-less AI chat notifications', async () => {
        // Open Discussion pane on shared page -> @ mention menu lists authorized collaborator Alice only.
        const discWait = page.waitForResponse(
          (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'discussion',
        )
        await page.locator('#bar button:has(svg.i-comment)').first().click()
        await discWait
        const commentsPane = page.locator('[data-pane="comments"]')
        await commentsPane.waitFor({ state: 'visible' })

        await commentsPane.locator('button[aria-label="提及成员"]').click()
        const mentionPop = page.locator('#pop .popover')
        await mentionPop.waitFor({ state: 'visible' })
        const mentionText = await mentionPop.textContent()
        assert.match(mentionText, /Alice Member/)
        assert.doesNotMatch(mentionText, /Sample Owner/)
        assert.doesNotMatch(mentionText, /Bob Outside/)

        await mentionPop.locator('button', { hasText: 'Alice Member' }).first().click()
        const draft = commentsPane.locator('textarea').last()
        assert.equal(await draft.inputValue(), '@Alice Member ')
        await draft.fill('@Alice Member 请复核 Wave 7')

        const postComment = page.waitForResponse(
          (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'comment',
        )
        await commentsPane.locator('button', { hasText: '发送' }).click()
        assert.equal((await postComment).status(), 200)
        await commentsPane.locator('.bl-entry', { hasText: '请复核 Wave 7' }).waitFor({ state: 'visible' })

        // Verify persisted discussion & real mention notification delivered to Alice on the server.
        const discServer = await ownerApi('discussion', { page: mainId })
        assert.ok(discServer.items.some((c) => c.body.includes('@Alice Member 请复核 Wave 7')))
        const aliceFeed = await alice.api('feed')
        assert.ok(aliceFeed.inbox.some((n) => n.kind === 'mention' && n.pid === mainId))

        // Alice replies mentioning Owner so Owner has a real page notification in inbox.
        await alice.api('comment', { page: mainId, body: '收到 @Sample Owner' })

        // Verify safe fallback when discussion payload omits data.people on private page.
        await page.goto(baseUrl + '/#/' + privateId)
        await waitForEditor(page, privateId)
        await page.route('**/api/team', async (route) => {
          const req = route.request()
          if (req.method() === 'POST' && req.postDataJSON()?.action === 'discussion') {
            const upstream = await route.fetch()
            const json = await upstream.json()
            delete json.people
            return route.fulfill({ response: upstream, body: JSON.stringify(json) })
          }
          return route.continue()
        })
        const privDiscWait = page.waitForResponse(
          (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'discussion',
        )
        await page.locator('#bar button:has(svg.i-comment)').first().click()
        await privDiscWait
        await page.locator('[data-pane="comments"] button[aria-label="提及成员"]').click()
        await page.locator('#pop .popover', { hasText: '暂无其他协作者' }).waitFor({ state: 'visible' })
        await page.keyboard.press('Escape')
        await page.unroute('**/api/team')

        // Inbox: renders page-less AI chat notification as 'AI 对话通知', keeps real page notices,
        // skips orphaned page-less non-chat entries, and opens the linked chat on click.
        await page.goto(baseUrl + '/#/' + mainId)
        await waitForEditor(page, mainId)

        let aiNoticeSeen = 0
        const inboxActions = []
        await page.route('**/api/team', async (route) => {
          const req = route.request()
          if (req.method() === 'POST') {
            const body = req.postDataJSON()
            if (body?.action === 'inbox' && body.id === 'n_w7_ai_chat') {
              aiNoticeSeen = body.seen === false ? 0 : 1
              inboxActions.push(body)
            }
            if (body?.action === 'feed' || body?.action === 'inbox') {
              const upstream = await route.fetch()
              const json = await upstream.json()
              const synthetic = [
                {
                  id: 'n_w7_ai_chat',
                  pid: '',
                  cid: null,
                  sender: '',
                  name: '自动任务',
                  kind: 'agent',
                  msg: '每日简报 · 运行结果已保存到对话',
                  created: Date.now(),
                  due: 0,
                  seen: aiNoticeSeen,
                  archived: 0,
                  chat: 'chat_w7_digest',
                },
                {
                  id: 'n_w7_orphan',
                  pid: 'missing_page_404',
                  cid: null,
                  sender: alice.id,
                  name: 'Alice Member',
                  kind: 'comment',
                  msg: '应被忽略的孤儿通知',
                  created: Date.now() - 1000,
                  due: 0,
                  seen: 0,
                  archived: 0,
                },
              ]
              json.inbox = [...synthetic, ...(json.inbox || [])]
              return route.fulfill({ response: upstream, body: JSON.stringify(json) })
            }
          }
          return route.continue()
        })
        await page.route('**/api/ai', async (route) => {
          const req = route.request()
          if (req.method() === 'POST' && req.postDataJSON()?.action === 'chat' && req.postDataJSON()?.id === 'chat_w7_digest') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                messages: [
                  { role: 'user', text: '生成今日简报' },
                  { role: 'assistant', text: '今日简报：Wave 7 全部检查通过。' },
                ],
                pageConsent: {},
              }),
            })
          }
          return route.continue()
        })

        const feedWait = page.waitForResponse(
          (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'feed',
        )
        await page.locator('#sidebar .bl-inbox').click()
        await feedWait

        const inboxPane = page.locator('[data-pane="inbox"]')
        await inboxPane.waitFor({ state: 'visible' })

        // Orphaned notice without a valid page or chat must be skipped.
        assert.equal(await inboxPane.locator('.bl-entry', { hasText: '应被忽略的孤儿通知' }).count(), 0)

        // Real page notification shows the page title.
        const pageNotice = inboxPane.locator('.bl-entry', { hasText: '收到 @Sample Owner' })
        await pageNotice.waitFor({ state: 'visible' })
        assert.equal((await pageNotice.locator('strong').textContent()).trim(), 'Wave 7 Hub')

        // Page-less AI chat notification renders with 'AI 对话通知' title and opens its chat on click.
        const aiNotice = inboxPane.locator('.bl-entry', { hasText: '每日简报 · 运行结果已保存到对话' })
        await aiNotice.waitFor({ state: 'visible' })
        assert.equal((await aiNotice.locator('strong').textContent()).trim(), 'AI 对话通知')

        await aiNotice.locator('.bl-feed-link').click()
        const chatPane = page.locator('#main > .bl-chat-page')
        await chatPane.waitFor({ state: 'visible', timeout: 10000 })
        await chatPane.getByText('今日简报：Wave 7 全部检查通过。').waitFor({ state: 'visible', timeout: 10000 })
        assert.equal(await page.evaluate(() => location.hash), '#/ai/chat_w7_digest')
        assert.equal(aiNoticeSeen, 1, 'clicking AI chat notice must mark it seen')
        assert.ok(inboxActions.some((a) => a.id === 'n_w7_ai_chat'))
      })

      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)
    } finally {
      await context.close()
    }
  })
})

test('a live form keeps compatible drafts and drops only unavailable choices before submission', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated } = await newOwner(base)
    const admin = await apiClient(base, authenticated)
    const member = await joinMember(base, admin, 'form_writer', 'Writer')
    const grant = (page, role) => admin('grant', { page, target: member.id, role })
    const update = async patch => {
      const { rev, access, versions, doc } = await admin('sync')
      await admin('commit', { since: rev, access, versions, request: randomUUID(), delta: patch(doc) })
    }
    const host = (id, name, db, layout) => mkPage(id, name, null, [{
      id: 'block_' + id, type: 'database', html: '', db, views: [mkView('view_' + id, name, layout)],
    }])
    const title = mkCol('title', 'title', 'Subject')
    const project = (id, name, num) => mkPage(id, name, 'projects', [], { db: 'projects_db', num })
    await update(() => ({
      pages: {
        intake: host('intake', 'Intake', 'issues', 'form'),
        projects: host('projects', 'Projects', 'projects_db', 'table'),
        alpha: project('alpha', 'Alpha', 1),
        extra: mkPage('extra', 'Separate material', null, [{ id: 'text_extra', type: 'text', html: 'Elsewhere' }]),
      },
      dbs: {
        issues: { id: 'issues', page: 'intake', title: 'Issues', seq: 0, order: [], templates: [], columns: [
          title, mkCol('detail', 'text', 'Details'), mkCol('project', 'relation', 'Project', { target: 'projects_db' }),
        ] },
        projects_db: { id: 'projects_db', page: 'projects', title: 'Projects', seq: 1, order: ['alpha'], templates: [], columns: [title] },
      },
    }))
    await grant('projects', 4)
    await grant('intake', 4)
    const p = await openPage(browser, base, member.cookie)
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    p.setDefaultTimeout(8000)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p.goto(base + '/#/intake')
    await waitForEditor(p, 'intake')
    const form = p.locator('form.data-form')
    const subject = form.locator('input[required]')
    const description = form.locator('textarea')
    const alpha = form.getByRole('checkbox', { name: 'Alpha', exact: true })
    await subject.fill('Keep this title')
    await alpha.check()
    await description.fill('Keep the description')
    const assertDraft = async () => {
      assert.equal(await subject.inputValue(), 'Keep this title')
      assert.equal(await description.inputValue(), 'Keep the description')
      assert.equal(await alpha.isChecked(), true)
    }
    const linked = p.waitForResponse(async r => r.url() === base + '/api/team' &&
      r.request().postDataJSON()?.action === 'sync' && !!(await r.json()).doc?.pages?.extra)
    await grant('extra', 4)
    await linked
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await assertDraft()
    await update(doc => {
      const intake = doc.pages.intake
      intake.blocks.unshift({ id: 'info', type: 'text', html: 'Added by a peer' })
      return { pages: { intake } }
    })
    await p.getByText('Added by a peer', { exact: true }).first().waitFor()
    await assertDraft()
    assert.equal(await description.evaluate(el => document.activeElement === el), true)
    await update(doc => {
      const db = doc.dbs.projects_db
      const pages = {}
      for (let n = 2; n <= 121; n++) {
        const id = 'project_' + n
        db.order.unshift(id)
        pages[id] = project(id, 'Project ' + n, n)
      }
      db.seq = 121
      return { pages, dbs: { projects_db: db } }
    })
    const added = form.getByRole('checkbox', { name: 'Project 121', exact: true })
    await added.waitFor()
    await assertDraft()
    await added.check()
    await update(doc => ({ pages: { alpha: { ...doc.pages.alpha, trash: Date.now(), removedAt: Date.now() } } }))
    await alpha.waitFor({ state: 'detached' })
    await form.locator('.form-error:visible').waitFor()
    assert.equal(await added.isChecked(), true)
    assert.equal(await description.inputValue(), 'Keep the description')
    await waitCommit(p, base, () => form.locator('button[type=submit]').click())
    await form.locator('.form-feedback.success').waitFor()
    const { doc } = await admin('sync')
    const order = doc.dbs.issues.order
    assert.equal(order.length, 1)
    assert.equal(doc.pages[order[0]].title, 'Keep this title')
    assert.equal(doc.pages[order[0]].props.detail, 'Keep the description')
    assert.deepEqual(doc.pages[order[0]].props.project, ['project_121'])
    assert.equal(await added.isChecked(), false)
    assert.equal(await subject.inputValue(), '')
    await subject.fill('This must not transfer to another access scope')
    await grant('intake', 1)
    await form.locator('button[type=submit]:disabled').waitFor()
    assert.equal(await subject.inputValue(), '')
    await grant('intake', 4)
    await form.locator('button[type=submit]:enabled').waitFor()
    assert.equal(await subject.inputValue(), '')
    assert.deepEqual(errors, [])
    await p.context().close()
  })
})

test('signed charts share a zero axis and never turn losses into positive donut sectors', async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const owner = await apiClient(base, authenticated)
    const { rev, access } = await owner('sync')
    const dbs = {}, pages = {}
    const cases = { both: [100, 0, -50, -10000], debit: [-12, -6], small: [0, 0.25, -0.5], none: [0, 0] }
    for (const [id, values] of Object.entries(cases)) {
      const db = 'db_' + id
      const views = ['bar', 'column', 'donut'].map(chart => mkView(id + chart, chart, 'chart', {
        chart, group: 'title', chartValue: 'amount', chartAgg: 'sum',
      }))
      pages[id] = mkPage(id, '收支统计', null, [{ id: 'block_' + id, type: 'database', db, views }])
      const order = values.map((_, i) => id + '_' + i)
      order.forEach((row, i) => {
        pages[row] = mkPage(row, '第 ' + (i + 1) + ' 组', id, [], { db, num: i + 1, props: { amount: values[i] } })
      })
      dbs[db] = { id: db, page: id, title: '月报', seq: values.length, templates: [], order, columns: [
        mkCol('title', 'title', '分组'), mkCol('amount', 'number', '净值'),
      ] }
    }
    await owner('commit', { since: rev, access, versions: { pages: {}, dbs: {} }, request: randomUUID(), delta: { pages, dbs } })
    const page = await openPage(browser, base, cookie)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    page.setDefaultTimeout(6500)
    const panel = page.locator('.chart-panel')
    const chooseChart = async type => {
      const picker = page.locator('.database .mobile-view:visible')
      if (!await picker.count()) return switchView(page, type)
      await picker.click()
      await page.locator('#pop .item').filter({ hasText: type }).first().click()
    }
    for (const [id, values] of Object.entries(cases)) {
      await page.goto(base + '/#/' + id)
      await waitForEditor(page, id)
      await panel.waitFor()
      const low = Math.min(0, ...values), high = Math.max(0, ...values)
      const range = high - low || 1
      for (const type of ['bar', 'column']) {
        await chooseChart(type)
        const prefix = type === 'bar' ? 'bar' : 'col'
        const tracks = panel.locator('.' + prefix + '-space')
        await tracks.first().waitFor()
        for (const width of [1360, 390]) {
          await page.setViewportSize({ width, height: 830 })
          const sizes = await tracks.evaluateAll((elements, horizontal) => elements.map(el => {
            const box = el.getBoundingClientRect(), fill = el.firstElementChild.getBoundingClientRect()
            const value = Number(el.parentElement.querySelector(horizontal ? '.bar-value' : '.col-val').textContent.replaceAll(',', ''))
            const start = horizontal ? fill.left - box.left : box.bottom - fill.bottom
            const available = horizontal ? box.width : box.height
            const length = horizontal ? fill.width : fill.height
            const axis = horizontal ? (value < 0 ? fill.right : fill.left) : (value < 0 ? fill.top : fill.bottom)
            return { start, available, length, axis, value }
          }), type === 'bar')
          assert.equal(sizes.length, values.length)
          for (const { available, start, length, axis, value } of sizes) {
            assert.ok(available > 30 && Number.isFinite(value), JSON.stringify(sizes))
            assert.ok(Math.abs(length - available * Math.abs(value) / range) < 1, JSON.stringify(sizes))
            assert.ok(Math.abs(start - available * (Math.min(0, value) - low) / range) < 1, JSON.stringify(sizes))
            assert.ok(Math.abs(axis - sizes[0].axis) < 1, JSON.stringify(sizes))
          }
          if (process.env.BN_SHOTS && id === 'small')
            await panel.screenshot({ path: process.env.BN_SHOTS + '/signed-' + type + '-' + width + '.png' })
        }
      }
      await chooseChart('donut')
      await panel.locator('.donut').waitFor()
      assert.equal(await panel.locator('.chart-note').count(), low < 0 ? 1 : 0)
      assert.equal(await panel.locator('.donut').evaluate(el => getComputedStyle(el).backgroundImage), 'none')
      assert.equal(await panel.locator('.legend-item').count(), values.length)
      assert.equal(Number((await panel.locator('.donut-num').innerText()).replaceAll(',', '')), values.reduce((a, b) => a + b, 0))
      if (process.env.BN_SHOTS && id === 'small')
        await panel.screenshot({ path: process.env.BN_SHOTS + '/signed-donut-390.png' })
      await panel.locator('.legend-item').first().click()
      await page.locator('#pop .item').first().waitFor()
      await page.keyboard.press('Escape')
    }
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})
