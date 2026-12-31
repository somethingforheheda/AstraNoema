import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const block = (id, type, extra = {}) => ({ id, type, html: '', ...extra })
const p = (id, title, blocks, extra = {}) => ({
  id,
  title,
  blocks,
  props: {},
  created: Date.now(),
  updated: Date.now(),
  parent: null,
  ...extra,
})
const view = (id, extra = {}) => ({
  id,
  layout: 'gallery',
  name: '首页',
  filters: [],
  sorts: [],
  widths: {},
  wrap: {},
  calc: {},
  hidden: [],
  ...extra,
})
const inner = (side) => ({
  columns: 'outer',
  side: 0,
  columnWidths: [38, 42, 20],
  columnPath: [{ id: 'inner', side, widths: [1, 2] }],
})
const image = { name: 'drink.svg', url: 'https://cafe.example/drink.svg' }
const gallery = (id, extra) => block(id, 'database', { db: 'drinks', views: [view('view' + id, extra)] })
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520"><rect width="800" height="520" fill="#edf2df"/><path d="M265 34h270l-34 446H300z" fill="#5f7f4a"/></svg>'

async function fixture(base, browser, configure) {
  const { cookie, authenticated } = await newOwner(base)
  const api = async (action, payload = {}) => {
    const res = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...payload }),
    })
    assert.equal(
      res.status,
      200,
      await res
        .clone()
        .text()
        .then((s) => s.substring(0, 200)),
    )
    return res.json()
  }
  const { rev, access } = await api('sync')
  const blocks = [
    block('a', 'h2', { html: '今日推荐', color: 'brown', bg: true, ...inner(0) }),
    block('b', 'text', { html: '周末实验', ...inner(1) }),
    block('c', 'widget', { columns: 'outer', side: 1, columnWidths: [38, 42, 20], kind: 'clock' }),
    block('d', 'widget', {
      columns: 'outer',
      side: 2,
      columnWidths: [38, 42, 20],
      kind: 'calendar',
      tone: 'sage',
    }),
    gallery('menu', {
      cardRatio: '16:9',
      cardSize: 'small',
      presentation: true,
      focusX: 20,
      focusY: 60,
      peek: 'center',
      showPageIcon: false,
    }),
    {
      ...gallery('linked', { cardRatio: 'original', preview: 'cover', fit: true, showCardAdd: false }),
      linked: true,
    },
    block('external', 'widget', { kind: 'embed', url: 'https://widget.example/view' }),
    block('empty', 'text'),
  ]
  const pages = { cafe: p('cafe', '咖啡手帐', blocks, { full: true, cover: image, icon: '☕' }) }
  const db = {
    id: 'drinks',
    page: 'cafe',
    title: '小馆菜单',
    columns: [{ id: 'title', name: '饮品', type: 'title', options: [], width: 180 }],
    order: [],
    seq: 6,
    templates: [],
  }
  for (let i = 0; i < 6; i++) {
    const id = 'drink' + i
    db.order.push(id)
    pages[id] = p(id, '配方 ' + i, [block('art' + i, 'image', { media: image })], {
      db: 'drinks',
      parent: 'cafe',
      num: i + 1,
      cover: image,
    })
  }
  configure?.(pages, db)
  await api('commit', {
    since: rev,
    access,
    versions: { pages: {}, dbs: {} },
    request: randomUUID(),
    delta: { pages, dbs: { drinks: db } },
  })
  const page = await openPage(browser, base, cookie)
  const errors = [],
    loads = []
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.route('https://cafe.example/**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: svg }),
  )
  await page.route('https://widget.example/**', (route) => {
    loads.push(route.request().url())
    return route.fulfill({ contentType: 'text/html', body: '<h1>Widget example</h1>' })
  })
  await page.goto(base + '/#/cafe')
  await waitForEditor(page, 'cafe')
  return { page, api, errors, loads }
}
async function saved(page, action) {
  const reply = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/team') &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON()?.action === 'commit',
  )
  await action()
  assert.equal((await reply).status(), 200)
}

test('dashboard layout, gallery controls, widgets, responsive rendering and persistence', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors, loads } = await fixture(base, browser)
    try {
      const grid = page.locator('#scroll .columns-3')
      const widths = () =>
        grid
          .locator(':scope > .column')
          .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().width))
      const before = await widths()
      assert.equal(before.length, 3)
      assert.ok(Math.abs(before[0] / before[2] - 1.9) < 0.02)
      assert.equal(await grid.locator('.columns-2 > .column').count(), 2)
      const divider = grid.locator(':scope > .column > .lane-divider').first()
      await divider.scrollIntoViewIfNeeded()
      const at = await divider.boundingBox()
      await page.mouse.move(at.x + 6, at.y + at.height / 2)
      await page.mouse.down()
      await page.mouse.move(at.x + 56, at.y + at.height / 2, { steps: 4 })
      assert.ok((await widths())[0] > before[0] + 40)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.deepEqual(await widths(), before)
      await saved(page, async () => {
        await page.mouse.move(at.x + 6, at.y + at.height / 2)
        await page.mouse.down()
        await page.mouse.move(at.x + 56, at.y + at.height / 2, { steps: 4 })
        await page.mouse.up()
      })
      const resized = await widths()
      assert.ok(resized[0] > before[0] + 40 && Math.abs(resized[2] - before[2]) < 1)
      await page.reload()
      await waitForEditor(page, 'cafe')
      assert.deepEqual(await widths(), resized)
      const menu = page.locator('#scroll .database[data-block="menu"]')
      await menu.locator('.record-card').first().waitFor()
      assert.equal(await menu.locator('.record-card').count(), 6)
      assert.equal(await menu.locator('.card-add,.new-split,.db-tabs,.db-title,.card-actions').count(), 0)
      assert.equal(await menu.locator('.view-settings').count(), 1)
      const cardRows = () => menu.locator('.record-card').evaluateAll((cards) => {
        const rows = new Map()
        for (const el of cards) {
          const y = Math.round(el.getBoundingClientRect().top)
          rows.set(y, (rows.get(y) || 0) + 1)
        }
        return [...rows.values()]
      })
      const expectRows = async (width, counts) => {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForFunction(
          (n) => getComputedStyle(document.querySelector('[data-block="menu"] .cards')).gridTemplateColumns.split(' ').length === n,
          counts[0],
          { timeout: 5000 },
        )
        assert.deepEqual(await cardRows(), counts)
      }
      await expectRows(1440, [6])
      await expectRows(1280, [6])
      await expectRows(390, [2, 2, 2])
      assert.ok((await page.locator('#scroll .cover').first().boundingBox()).height <= 150)
      await expectRows(1440, [6])
      const preview = menu.locator('.card-preview').first()
      const size = await preview.boundingBox()
      assert.ok(Math.abs(size.width / size.height - 16 / 9) < 0.03)
      assert.equal(
        await preview.locator('img').evaluate((n) => getComputedStyle(n).objectPosition),
        '20% 60%',
      )
      const linked = page.locator('#scroll .database[data-block="linked"]')
      const original = linked.locator('.card-preview').first()
      await original.scrollIntoViewIfNeeded()
      await page.waitForFunction(
        () => document.querySelector('[data-block="linked"] .card-preview img')?.naturalWidth === 800,
      )
      const natural = await original.boundingBox()
      assert.ok(Math.abs(natural.width / natural.height - 800 / 520) < 0.03)
      assert.equal(await original.locator('img').evaluate((n) => getComputedStyle(n).objectFit), 'contain')
      assert.equal(await grid.locator('.widget-dial i').count(), 60)
      assert.equal(await grid.locator('[aria-current=date]').count(), 1)
      const embed = page.locator('#scroll .widget-embed')
      assert.deepEqual(loads, [])
      await embed.locator('.widget-load').click()
      const frame = embed.locator('iframe')
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts')
      assert.equal(await frame.getAttribute('referrerpolicy'), 'no-referrer')
      await page.frameLocator('#scroll .widget-embed iframe').locator('h1').waitFor()
      assert.deepEqual(loads, ['https://widget.example/view'])
      await embed.getByRole('button', { name:'关闭网页', exact:true }).click()
      assert.equal(await frame.count(), 0)
      await menu.hover()
      await menu.locator('.view-settings').click()
      await page.locator('#pop .item', { hasText: '布局' }).first().click()
      const present = page.getByRole('switch', { name: '展示模式', exact: true })
      await saved(page, () => present.click())
      await page.keyboard.press('Escape')
      await menu.locator('.new-split').waitFor()
      assert.equal(await menu.locator('.card-add').count(), 1)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('#scroll .columns-3')).display === 'block',
      )
      assert.equal(await grid.locator('.column > .lane-divider:visible').count(), 0)
      assert.ok(await page.locator('#scroll').evaluate((e) => e.scrollWidth <= e.clientWidth + 2))
      assert.equal((await api('sync')).doc.pages.cafe.blocks[4].views[0].presentation, false)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

const embedURL = 'https://widget.example/view?layout=pink#focus'
const automatic = (root) => root.getByRole('button', { name: '在此设备自动加载', exact: true })
const openedWidget = (root) => root.frameLocator('iframe').getByRole('heading', { name: 'Widget example' })
function timerLayout(pages) {
  const timer = block('timer', 'widget', {
    kind: 'embed', url: embedURL, height: 473, tone: 'rose', columns: 'pair', side: 1, columnWidths: [50, 50],
  })
  pages.cafe.blocks = [
    block('first', 'text', { html: '开始工作', columns: 'pair', side: 0, columnWidths: [50, 50] }),
    timer, block('copy', 'widget', { kind: 'embed', url: embedURL }), gallery('menu'),
  ]
  pages.second = p('second', '另一个页面', [{ ...timer, columns: undefined, side: undefined, columnWidths: undefined }])
}
async function editWidget(page, field, value) {
  const widget = page.locator('#scroll .block[data-bid="timer"] .page-widget')
  await widget.hover()
  await widget.getByRole('button', { name: '小组件设置' }).click()
  await page.locator('#dialog .widget-form input' + field).fill(value)
  await saved(page, () => page.locator('#dialog .widget-form .primary').click())
}

test('auto-load is private to this page, widget and exact URL, survives reload and can be revoked', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors, loads } = await fixture(base, browser, timerLayout)
    try {
      const timer = page.locator('#scroll [data-bid=timer] .widget-embed')
      const frame = timer.locator('iframe')
      const copy = page.locator('#scroll [data-bid=copy] .widget-embed')
      const state = await api('sync')
      assert.deepEqual(loads, [])
      await automatic(timer).click()
      await openedWidget(timer).waitFor()
      assert.ok(await timer.getByRole('checkbox', { name: '自动加载' }).isChecked())
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts')
      assert.equal(await frame.getAttribute('referrerpolicy'), 'no-referrer')
      assert.equal(await frame.getAttribute('credentialless'), '')
      await page.setViewportSize({ width: 375, height: 812 })
      assert.ok(await timer.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (await page.evaluate(() => CSS.supports('zoom', 'calc(100cqw / 440px)'))) {
        assert.ok(await openedWidget(timer).evaluate(el => el.ownerDocument.documentElement.clientWidth >= 420))
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      const stored = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('bn-embed-pref:')))
      assert.equal(stored.length, 1)
      assert.doesNotMatch(JSON.stringify(stored), /widget\.example|layout=pink|#focus/)
      assert.match(stored[0][1], /^\["[a-f0-9]{64}"\]$/)
      await page.reload()
      await waitForEditor(page, 'cafe')
      await openedWidget(timer).waitFor()
      assert.equal(await copy.locator('iframe').count(), 0)
      assert.equal(loads.length, 2)
      assert.deepEqual((await api('sync')).doc.pages.cafe, state.doc.pages.cafe)

      await page.goto(base + '/#/second')
      await waitForEditor(page, 'second')
      await automatic(timer).waitFor()
      assert.equal(await frame.count(), 0)
      await page.goto(base + '/#/cafe')
      await waitForEditor(page, 'cafe')
      await openedWidget(timer).waitFor()
      assert.equal(loads.length, 3)
      await timer.getByRole('button', { name: '重新加载网页' }).click()
      await openedWidget(timer).waitFor()
      assert.equal(loads.length, 4)
      await timer.getByRole('button', { name: '关闭网页并取消自动加载' }).click()
      await page.reload()
      await waitForEditor(page, 'cafe')
      await automatic(timer).waitFor()
      assert.equal(await frame.count(), 0)
      assert.equal(loads.length, 4)

      await timer.locator('.widget-load').click()
      await openedWidget(timer).waitFor()
      await timer.getByRole('checkbox').check()
      await editWidget(page, '[type=url]', embedURL.replace('pink', 'blue'))
      await automatic(timer).waitFor()
      assert.equal(await frame.count(), 0)
      await page.reload()
      await waitForEditor(page, 'cafe')
      await automatic(timer).waitFor()
      assert.equal(loads.length, 5, 'a query change on the same host needs new consent')
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('an active widget survives a same-page redraw, but load once does not opt into future visits', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, errors, loads } = await fixture(base, browser, timerLayout)
    try {
      const timer = page.locator('#scroll [data-bid=timer] .widget-embed')
      await timer.locator('.widget-load').click()
      const body = openedWidget(timer)
      await body.waitFor()
      const supportsMove = await page.evaluate(() => typeof Element.prototype.moveBefore === 'function')
      await body.evaluate(el => { el.dataset.elapsed = '42' })
      await editWidget(page, '[maxlength="160"]', '专注计时')
      await body.waitFor()
      assert.equal(await timer.locator('iframe').getAttribute('title'), '专注计时')
      if (supportsMove) {
        assert.equal(await body.getAttribute('data-elapsed'), '42')
        assert.equal(loads.length, 1)
      }
      await page.evaluate(() => Object.defineProperty(Element.prototype, 'moveBefore', { value: undefined, configurable: true }))
      const before = loads.length
      await editWidget(page, '[maxlength="160"]', '测试回退')
      await body.waitFor()
      assert.equal(loads.length, before + 1)
      await page.reload()
      await waitForEditor(page, 'cafe')
      await automatic(timer).waitFor()
      assert.equal(await timer.locator('iframe').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('another tab can revoke auto-load and anonymous links always require a click', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors } = await fixture(base, browser, timerLayout)
    const guest = await browser.newPage()
    const tab = await page.context().newPage()
    try {
      const timer = (p) => p.locator('#scroll [data-bid=timer] .widget-embed')
      await page.goto(base + '/#/second')
      await waitForEditor(page, 'second')
      await automatic(timer(page)).click()
      await openedWidget(timer(page)).waitFor()
      const saved = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('bn-embed-pref:')))
      assert.equal(saved.length, 1)
      await tab.route('https://widget.example/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Widget example</h1>' }))
      await tab.goto(base + '/#/second')
      await openedWidget(timer(tab)).waitFor()
      await timer(tab).getByRole('checkbox').uncheck()
      await page.waitForFunction(() => document.querySelector('.embed-auto input')?.checked === false)
      assert.equal(await timer(tab).locator('iframe').count(), 1)
      await page.reload()
      await waitForEditor(page, 'second')
      await automatic(timer(page)).waitFor()
      assert.equal(await timer(page).locator('iframe').count(), 0)
      const share = { page: 'second', role: 1 }
      const { scopeHash } = await api('public-preview', share)
      await api('link', { ...share, scopeHash })
      const code = (await api('sharing', { page: 'second' })).public.code
      let requests = 0
      await guest.addInitScript(entries => {
        if (window === window.top) for (const [key, value] of entries) localStorage.setItem(key, value)
      }, saved)
      await guest.route('https://widget.example/**', route => {
        requests++
        return route.fulfill({ contentType: 'text/html', body: '<h1>Widget example</h1>' })
      })
      await guest.goto(base + '/s/' + code + '/#/second')
      await waitForEditor(guest, 'second')
      await timer(guest).locator('.widget-load').waitFor()
      assert.equal(await automatic(timer(guest)).count(), 0)
      assert.equal(requests, 0)
      await timer(guest).locator('.widget-load').click()
      await openedWidget(timer(guest)).waitFor()
      assert.equal(requests, 1)
      assert.equal(await timer(guest).getByRole('checkbox').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await guest.context().close()
      await page.context().close()
    }
  })
})

test('blocked preferences fall back to one-time loading without breaking the embed', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, errors, loads } = await fixture(base, browser, timerLayout)
    try {
      const timer = page.locator('#scroll [data-bid=timer] .widget-embed')
      await page.evaluate(() => {
        const set = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith('bn-embed-pref:')) throw new DOMException('full', 'QuotaExceededError')
          return set.call(this, key, value)
        }
      })
      await automatic(timer).click()
      await openedWidget(timer).waitFor()
      assert.equal(await timer.getByRole('checkbox').isChecked(), false)
      await page.getByText('浏览器无法保存自动加载设置', { exact: true }).waitFor()
      await page.reload()
      await waitForEditor(page, 'cafe')
      await automatic(timer).waitFor()
      assert.equal(loads.length, 1)
      assert.equal(await timer.locator('iframe').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('nested menu and slash commands create editable blocks with persistent positions', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors } = await fixture(base, browser)
    try {
      const first = page.locator('#scroll .block[data-bid="a"]')
      await first.hover()
      await first.locator('.grip').click()
      const nest = page.locator('#pop .item', { hasText: '嵌套分栏' }).first()
      await nest.hover()
      await page.locator('#pop .item', { hasText: /^3 栏/ }).first().click()
      const nested = page.locator('.columns[data-level="2"]')
      await nested.waitFor()
      assert.equal(await nested.locator(':scope > .column').count(), 3)
      assert.equal(await first.locator('.rich').innerText(), '今日推荐')
      const blank = page.locator('#scroll [data-bid="empty"] .rich')
      await blank.click()
      await page.keyboard.type('/columns6')
      await page.locator('#pop .item', { hasText: '六栏' }).first().click()
      const six = page.locator('#scroll .columns-6')
      await six.waitFor()
      assert.equal(await six.locator(':scope > .column').count(), 6)
      await six.locator('.rich').first().click()
      await page.keyboard.type('/clock')
      await page.locator('#pop .item', { hasText: '时钟' }).first().click()
      await six.locator('.widget-dial').waitFor()
      await six.locator('.widget-edit').click()
      await page.getByPlaceholder('可选', { exact: true }).fill('吧台')
      await saved(page, () => page.locator('.widget-form .btn.primary').click())
      await page.reload()
      await waitForEditor(page, 'cafe')
      await six.locator('.widget-dial').waitFor()
      assert.equal(await six.locator('.media-caption').innerText(), '吧台')
      const data = (await api('sync')).doc.pages.cafe
      assert.equal(data.blocks[0].columnPath.length, 2)
      assert.equal(data.blocks[0].html, '今日推荐')
      assert.equal(data.blocks.at(-1).side, 5)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('narrow dashboard lanes keep calendar controls, list fields and clock marks within their blocks', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, errors } = await fixture(base, browser, (pages, db) => {
      const column = side => ({ columns: 'dashboard', side, columnWidths: [38, 42, 20] })
      db.columns.push(
        { id: 'category', name: '归类', type: 'text', width: 110, options: [] },
        { id: 'state', name: '余量', type: 'text', width: 110, options: [] },
        { id: 'restock', name: '已备好', type: 'check', width: 80, options: [] },
      )
      for (const id of db.order) pages[id].props = { category: '咖啡', state: '需要补货', restock: true }
      pages.cafe.blocks = [
        { ...gallery('list', { layout: 'list', presentation: true }), ...column(0) },
        block('middle', 'text', { html: '实验', ...column(1) }),
        block('clock', 'widget', { kind: 'clock', ...column(2) }),
        block('month', 'widget', { kind: 'calendar', ...column(2) }),
      ]
    })
    try {
      const grid = page.locator('#scroll .columns-3')
      const calendar = grid.locator('.mini-month')
      await calendar.waitFor()
      // The calendar can paint before the linked records have loaded.
      await grid.locator('.record-list').first().locator('.card-prop').nth(2).waitFor()
      const month = calendar.locator('.calendar-today')
      const label = await month.innerText()
      for (const width of [1440, 1120, 880, 680, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const overflow = await grid.locator('.widget-body,.mini-month,.mini-month-grid,.card-fields').evaluateAll(
          nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        )
        assert.deepEqual(overflow, [], 'no hidden content at ' + width)
        assert.equal(await grid.locator('.widget-dial i').count(), 60)
        assert.equal(await grid.locator('.record-list').first().locator('.card-prop').count(), 3)
        if (width === 880) {
          const lastDay = calendar.locator('.mini-month-grid span').last()
          const next = calendar.getByRole('button', { name: '下个月' })
          for (const control of [lastDay, next]) {
            const box = await control.boundingBox()
            const outline = await calendar.boundingBox()
            assert.ok(box.x + box.width <= outline.x + outline.width + 1)
          }
          await next.click()
          assert.notEqual(await month.innerText(), label)
          await month.click()
          assert.equal(await month.innerText(), label)
        }
      }
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('windowed lists reflow fields and keep neighbouring rows separate across resizes', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, errors } = await fixture(base, browser, (pages, db) => {
      db.columns.push(
        { id: 'category', name: '归类', type: 'text', width: 110, options: [] },
        { id: 'stock', name: '状态', type: 'text', width: 110, options: [] },
        { id: 'due', name: '补货日期', type: 'date', width: 120, options: [] },
      )
      db.seq = 60
      const now = new Date()
      const due = new Date(now.getFullYear(), now.getMonth(), 15).toISOString().slice(0, 10)
      db.order = Array.from({ length: db.seq }, (_, i) => {
        const id = 'drink' + i
        pages[id] = p(id, '需要完整展示的饮品配方和采购注意事项 ' + i, [block('body' + i, 'text')], {
          db: db.id, parent: 'cafe', num: i + 1,
          props: { category: '咖啡豆与牛奶', stock: '周末前需要补货', due },
        })
        return id
      })
      pages.cafe.blocks = [
        { ...gallery('stockList', { layout: 'list' }), columns: 'pair', side: 0, columnWidths: [1, 2] },
        block('aside', 'text', { html: '备注', columns: 'pair', side: 1, columnWidths: [1, 2] }),
        { ...gallery('stockTime', { layout: 'timeline', date: 'due' }), linked: true },
      ]
    })
    try {
      await page.locator('.list-vscroll .record-list').first().waitFor()
      await page.locator('.timeline-vbody .time-row').first().waitFor()
      for (const width of [1120, 390, 1440]) {
        await page.setViewportSize({ width, height: 840 })
        await page.waitForFunction(() => {
          for (const body of document.querySelectorAll('.vlayout-body')) {
            const rows = [...body.children].map(row => row.getBoundingClientRect()).sort((a, b) => a.top - b.top)
            if (rows.length < 2 || rows.some((row, i) => i && row.top < rows[i-1].bottom - 0.5)) return false
          }
          const fields = [...document.querySelectorAll('.list-vscroll .card-fields')]
          return fields.length && fields.every(el => el.children.length === 3 && el.scrollWidth <= el.clientWidth + 1)
        })
      }
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('an interactive gallery aligns its caption, view tab and reader tools with the cards', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors } = await fixture(base, browser, (pages, db) => {
      pages.cafe.showcase = true
      pages.drink0.blocks = [
        block('first', 'h1', { html: '材料' }),
        ...Array.from({ length: 32 }, (_, i) => block('line' + i, 'text', { html: '内容 ' + i })),
        block('last', 'h2', { html: '品鉴笔记' }),
      ]
      const right = { columns: 'season', side: 1, columnWidths: [3, 5] }
      const controls = {
        presentation: true,
        showTabs: true,
        showToolbar: true,
        showPageIcon: true,
        preview: 'cover',
        cardRatio: '16:9',
        peek: 'center',
        name: 'Recipe Gallery',
        filters: [{ col: 'picked', op: 'checked', value: '' }],
      }
      db.columns.push(
        { id: 'picked', name: '今日', type: 'check', width: 120, options: [] },
        { id: 'note', name: '备注', type: 'text', width: 200, options: [] },
      )
      for (const [i, key] of db.order.entries()) {
        Object.assign(pages[key], {
          showcase: true,
          primaryProperties: ['picked'],
          props: { picked: i < 2, note: '配方' },
        })
      }
      pages.cafe.blocks = [
        block('copy', 'text', { columns: 'season', side: 0, columnWidths: [3, 5], html: '备料' }),
        block('heading', 'h1', { ...right, color: 'yellow', bg: true, html: '当季特调' }),
        block('caption', 'text', { ...right, html: '<em>季节限定</em>' }),
        { ...gallery('featured', controls), ...right, linked: true, hideTitle: true },
        gallery('src', { ...controls, filters: [], name: '全部' }),
      ]
    })
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 1462, height: 920 })
      await page.locator('#sidebar .side-close-toggle').click()
      const linked = page.locator('#scroll .database[data-block="featured"]')
      const zone = linked.locator('.db-toolbar')
      const tab = zone.getByRole('tab', { name: 'Recipe Gallery' })
      const cards = linked.locator('.record-card')
      await tab.waitFor()
      await page.waitForFunction(() => document.querySelector('#scroll .doc')?.clientWidth === 1462)
      const left = await page.locator('[data-bid="caption"] .rich').boundingBox()
      const top = await page.locator('[data-bid="heading"]').boundingBox()
      const first = await cards.first().boundingBox(),
        label = await tab.boundingBox()
      assert.ok(
        Math.abs(label.x - left.x) < 1 && Math.abs(label.x - first.x) < 1,
        JSON.stringify({ label, left, first }),
      )
      assert.ok(
        Math.abs(label.y - top.y - 93) < 2 && Math.abs(first.y - label.y - 52) < 2,
        JSON.stringify({ first, label, top }),
      )
      assert.equal(await zone.locator('.db-actions>button:visible').count(), 3)
      assert.equal(await cards.count(), 2)
      await zone.locator('.filter-action.blue').click()
      await zone.locator('.filter-rule').waitFor()
      const expanded = await cards.first().boundingBox()
      assert.ok(Math.abs(expanded.y - label.y - 101) < 3, JSON.stringify({ expanded, label }))
      await zone.locator('.filter-action').click()
      await zone.locator('.sort-action').click()
      await page.getByText('排序依据', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await zone.locator('.search-action').click()
      const search = zone.locator('.db-search input')
      const filter = await zone.locator('.filter-action').boundingBox()
      const sort = await zone.locator('.sort-action').boundingBox()
      const input = await search.boundingBox()
      assert.ok(filter.x < sort.x && sort.x < input.x && Math.abs(sort.y - input.y) < 3)
      await search.fill('配方 1')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-block="featured"] .record-card').length === 1,
      )
      assert.match(await cards.first().innerText(), /配方 1/)
      await search.press('Escape')
      await tab.click()
      await page.getByText('前往数据源', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await cards.first().click()
      const panel = page.locator('.peek-panel')
      const outline = panel.locator('.outline-rail')
      assert.equal(await outline.getAttribute('aria-controls'), 'peek-outline-list')
      await outline.click()
      await panel.locator('[data-heading="last"]').click()
      await page.waitForFunction(() => document.querySelector('.peek-scroll').scrollTop > 160)
      await panel.locator('.secondary-props summary').click()
      assert.equal(await panel.locator('.prop-pair:visible').count(), 2)
      await saved(page, () => panel.locator('.prop-value[aria-label="今日"]').click())
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-block="featured"] .record-card').length === 1,
      )
      assert.equal((await api('sync')).doc.pages.drink0.props.picked, false)
      assert.equal(await page.locator('#peek-outline-list').count(), 0)
      assert.equal(await page.locator('[data-block="src"] .record-card').count(), 6)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('locked template galleries allow ephemeral sorting without changing the source or sharing drafts', async () => {
  await withWorkspace(async (base, browser) => {
    const { page, api, errors } = await fixture(base, browser, (pages, db) => {
      pages.cafe.showcase = true
      pages.cafe.locked = true
      pages.cafe.blocks = [
        gallery('browse', { presentation: true, showTabs: true, showToolbar: true, peek: 'center' }),
      ]
      db.locked = true
    })
    try {
      const original = (await api('sync')).doc
      const section = page.locator('[data-block="browse"]')
      const sort = section.locator('.sort-action')
      await sort.click()
      await page.getByText('排序依据', { exact: true }).waitFor()
      await page.locator('.menu-scroll .item').filter({ hasText: '饮品' }).click()
      await page.getByRole('button', { name: '完成', exact: true }).last().click()
      await section.locator('.filter-reset').waitFor()
      assert.equal(await section.locator('.filter-publish').count(), 0)
      assert.equal(await section.locator('.new-split').count(), 0)
      await section.locator('.filter-reset').click()
      await section.locator('.filter-reset').waitFor({ state: 'hidden' })
      assert.deepEqual((await api('sync')).doc, original)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('record covers fill the banner by default, keep the gallery crop independent and allow fitting the original', async () => {
  await withWorkspace(async (base, browser) => {
    const {page, api, errors} = await fixture(base, browser, (pages) => {
      pages.drink0.icon = '🍋'
      pages.drink1.position = 23
      pages.drink2.showcase = true
      pages.drink2.coverMode = 'fit'
    })
    try {
      const cover = page.locator('#scroll .doc > .cover')
      const image = cover.locator('img')
      const fit = (locator) => locator.evaluate((node) => getComputedStyle(node).objectFit)
      const mode = async (name) => {
        await cover.hover()
        await cover.getByRole('button', {name:'调整位置'}).click()
        await page.locator('#pop').getByRole('button', {name, exact:true}).click()
      }
      const save = () => saved(page, () => page.locator('#pop').getByRole('button', {name:'保存位置'}).click())
      const tile = page.locator('[data-block="menu"] .record-card').first()
      const thumb = tile.locator('.card-preview img')
      assert.equal(await fit(image), 'cover')
      assert.equal(await fit(thumb), 'cover')
      const filled = async (img) => {
        await img.evaluate((el) => el.decode())
        const metrics = await img.evaluate(el => {
          const r = el.getBoundingClientRect()
          const page = el.closest('.doc').getBoundingClientRect()
          return {
            fit: getComputedStyle(el).objectFit,
            width: r.width,
            height: r.height,
            edges: Math.abs(page.left - r.left) + Math.abs(page.right - r.right),
          }
        })
        assert.equal(metrics.fit, 'cover')
        assert.ok(metrics.edges < 2, JSON.stringify(metrics))
        assert.ok(metrics.height > Math.min(0.52 * metrics.width, 250), JSON.stringify(metrics))
      }
      await tile.click()
      const detail = page.locator('#peek .peek-panel .doc > .cover img')
      await detail.waitFor()
      await filled(detail)
      await detail.press('Enter')
      await page.locator('.lightbox-stage img').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.lightbox-stage').waitFor({state:'hidden'})
      assert.ok(await detail.isVisible())
      await page.keyboard.press('Escape')
      await detail.waitFor({state:'hidden'})
      await page.goto(base + '/#/drink0')
      await waitForEditor(page, 'drink0')
      await filled(image)
      await mode('完整显示')
      assert.equal(await fit(image), 'scale-down')
      await page.keyboard.press('Escape')
      await page.locator('#pop .cover-choices').waitFor({state:'hidden'})
      await filled(image)
      assert.equal((await api('sync')).doc.pages.drink0.coverMode, undefined)
      await mode('完整显示')
      await save()
      assert.equal((await api('sync')).doc.pages.drink0.coverMode, 'fit')
      await page.reload()
      await waitForEditor(page, 'drink0')
      assert.equal(await fit(image), 'scale-down')
      await page.setViewportSize({width:390,height:820})
      await image.evaluate((img) => img.decode())
      const ok = await image.evaluate(img => {
        const rect = img.getBoundingClientRect()
        const icon = img.closest('.doc').querySelector('.page-emoji').getBoundingClientRect()
        return Math.abs(rect.width / rect.height - img.naturalWidth/img.naturalHeight) < 0.02 &&
          rect.width <= img.naturalWidth && rect.bottom <= icon.top + 1
      })
      assert.ok(ok)
      await mode('铺满横幅')
      await save()
      assert.equal((await api('sync')).doc.pages.drink0.coverMode, 'fill')
      await page.reload()
      await waitForEditor(page, 'drink0')
      await filled(image)
      await page.goto(base + '/#/drink2')
      await waitForEditor(page, 'drink2')
      assert.equal(await fit(image), 'scale-down')
      await page.goto(base + '/#/drink1')
      await waitForEditor(page, 'drink1')
      await filled(image)
      assert.match(await image.evaluate(el => el.style.objectPosition), /23%/)
      await page.goto(base + '/#/cafe')
      await waitForEditor(page, 'cafe')
      assert.equal(await fit(thumb), 'cover')
      assert.equal(await fit(page.locator('[data-block="linked"] .card-preview img').first()), 'contain')
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('record paragraphs keep a mounted gallery and update only the matching content previews', async () => {
  await withWorkspace(async (base, browser) => {
    const {page, api, errors} = await fixture(base, browser, pages => {
      const rows=Array.from({length:38}, (_,i)=>block('line'+i,'text',{html:'咖啡 '+i}))
      Object.assign(pages.drink0,{notionLayout:true,blocks:rows})
      const view=(id,preview,peek)=>({...gallery(id,{preview,peek,cardSize:'small'}),...(id==='source'?{}:{linked:true})})
      pages.cafe.blocks=[view('one','content','side'),view('two','content','side'),view('source','cover','center')]
    })
    try {
      await page.emulateMedia({reducedMotion:'reduce'})
      await page.setViewportSize({width:1350,height:770})
      const card=id=>page.locator('#scroll .database[data-block="'+id+'"] .record-card[data-row="drink0"]')
      const field=id=>page.locator('#peek [data-bid="'+id+'"] .rich')
      const commit=key=>saved(page,()=>page.keyboard.press(key))
      const previews=()=>page.locator('#scroll [data-row="drink0"] .card-excerpt').evaluateAll(nodes=>
        nodes.map(el=>Array.from(el.children,n=>n.textContent)))
      const close=()=>page.locator('#peek .peek-close,#peek .peek-close-x').click()
      const first=Array.from({length:5},(_,i)=>'咖啡 '+i)
      const remember=async(id,offset)=>{
        await field(id).evaluate((el,offset)=>{
          el.scrollIntoView({block:'center',behavior:'instant'})
          el.focus({preventScroll:true})
          getSelection().collapse(el.firstChild,offset)
          const nodes=selectors=>selectors.map(s=>document.querySelector(s))
          window.frameNodes=nodes(['#scroll .database','#scroll [data-row="drink0"]',
            '#scroll [data-block="source"] [data-row="drink0"] img',
            '#peek .peek-panel','#peek [data-doc="drink0"]','#peek [data-bid="line8"]'])
          window.positions=nodes(['#scroll','#peek .peek-scroll']).map(el=>[el,el.scrollTop])
        },offset)
      }
      const retained=async(inside=true)=>assert.ok(await page.evaluate(inside=>
        window.frameNodes.slice(0,inside?6:3).every(n=>n?.isConnected)&&
        window.positions.slice(0,inside?2:1).every(([el,top])=>el.isConnected&&el.scrollTop===top),inside))
      await card('source').click()
      await remember('line37',5)
      assert.ok(await page.evaluate(()=>window.positions.every(([,n])=>n>0)))
      await commit('Enter')
      await retained()
      assert.equal(await page.locator('#peek .blocks>.block').count(),39)
      assert.ok(await page.locator('#peek .block:last-child .rich').evaluate(el=>el===document.activeElement))
      await commit('ControlOrMeta+z')
      await retained()
      assert.ok(await field('line37').evaluate(el=>el===document.activeElement&&getSelection().focusOffset===5))
      await commit('ControlOrMeta+Shift+z')
      await retained()
      await commit('Backspace')
      await retained()
      assert.equal((await api('sync')).doc.pages.drink0.blocks.length,38)
      await close()
      await retained(false)
      await card('one').click()
      await remember('line1',2)
      await commit('Enter')
      await retained()
      const split=['咖啡 0','咖啡',' 1','咖啡 2','咖啡 3']
      assert.deepEqual(await previews(),[split,split])
      await commit('Backspace')
      await retained()
      assert.deepEqual(await previews(),[first,first])
      const cdp=await page.context().newCDPSession(page)
      await cdp.send('Input.imeSetComposition',{text:'dou',selectionStart:3,selectionEnd:3})
      assert.match(await field('line1').textContent(),/dou/)
      assert.deepEqual(await previews(),[first,first])
      await saved(page,()=>cdp.send('Input.insertText',{text:'豆'}))
      const composed=[...first]
      composed[1]='咖啡豆 1'
      assert.deepEqual(await previews(),[composed,composed])
      await commit('ControlOrMeta+z')
      await retained()
      assert.deepEqual(await previews(),[first,first])
      await close()
      await retained(false)
      assert.deepEqual(errors,[])
    } finally {
      await page.close()
    }
  })
})

test('template edits, last-edited sorting and a remote lock do not reuse stale gallery state', async ()=>{
  await withWorkspace(async(base,browser)=>{
    const {page,api,errors}=await fixture(base,browser,(pages,db)=>{
      db.templates=['sample']
      pages.sample=p('sample','示例',[block('only','text',{html:'第一行'})],{db:db.id,parent:'cafe',template:true})
      pages.drink0.blocks=[block('a1','text',{html:'本页'})]
      pages.cafe.blocks=[gallery('menu',{preview:'content',peek:'side'})]
    })
    try {
      await page.emulateMedia({reducedMotion:'reduce'})
      const root=page.locator('#scroll [data-block="menu"]')
      const close=()=>page.locator('#peek .peek-close,#peek .peek-close-x').click()
      const edit=async id=>{
        const field=page.locator('#peek [data-bid="'+id+'"] .rich')
        await field.evaluate(el=>{
          el.focus()
          getSelection().collapse(el.firstChild,el.firstChild.length)
          window.gallery=document.querySelector('#scroll .database')
        })
        await saved(page,()=>page.keyboard.press('Enter'))
      }
      const change=async fn=>{
        const {doc,rev,access,versions}=await api('sync')
        const delta=fn(doc)
        await api('commit',{since:rev,access,versions,request:randomUUID(),delta})
      }
      await root.locator('.new-arrow').click()
      await page.locator('#pop button[data-template="sample"]').last().click()
      await page.getByText('编辑模板',{exact:true}).click()
      await page.locator('#peek .template-banner').waitFor()
      await edit('only')
      assert.ok(await page.evaluate(()=>window.gallery.isConnected))
      assert.equal(await page.locator('#peek .rich.first').count(),0)
      await saved(page,()=>page.keyboard.press('ControlOrMeta+z'))
      assert.equal(await page.locator('#peek .rich.first').count(),1)
      await saved(page,()=>page.keyboard.press('ControlOrMeta+Shift+z'))
      await close()
      const {doc}=await api('sync')
      assert.equal(doc.pages.sample.blocks.length,2)
      assert.deepEqual(doc.dbs.drinks.templates,['sample'])
      assert.equal(doc.pages.drink0.blocks.length,1)
      await change(doc=>{
        doc.dbs.drinks.columns.push({id:'stamp',name:'更新',type:'updated',options:[],width:150})
        doc.pages.cafe.blocks[0].views[0].sorts=[{col:'stamp',desc:true}]
        doc.pages.drink0.updated=Date.now()-86400000
        return {pages:{cafe:doc.pages.cafe,drink0:doc.pages.drink0},dbs:{drinks:doc.dbs.drinks}}
      })
      const row=root.locator('.record-card[data-row="drink0"]')
      await root.locator('.record-card[data-row="drink0"]:last-of-type').waitFor()
      await row.click()
      await edit('a1')
      await close()
      assert.equal(await root.locator('.record-card').first().getAttribute('data-row'),'drink0')
      await row.click()
      await page.locator('#peek [data-bid=a1] .rich[contenteditable=true]').waitFor()
      await change(doc=>({pages:{drink0:{...doc.pages.drink0,locked:true,updated:Date.now()}}}))
      await page.locator('#peek [data-bid=a1] .rich[contenteditable=false]').waitFor()
      assert.equal((await api('sync')).doc.pages.drink0.blocks.length,2)
      assert.deepEqual(errors,[])
    } finally {
      await page.close()
    }
  })
})
