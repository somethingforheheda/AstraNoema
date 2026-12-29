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
      await embed.locator('.embed-bar button').click()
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
