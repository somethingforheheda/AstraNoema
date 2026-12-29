import { changedPages } from './changed-pages.mjs'
// Local disposable Team server. Each check gets a fresh browser profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const tableId = 'w6_table', gridId = 'w6_grid', dbId = 'w6_source'
const privateIds = Array.from({ length: 12 }, (_, i) => 'private_' + i)
const sharedIds = Array.from({ length: 12 }, (_, i) => 'shared_' + i)
const note = (id, title, body = '') => ({
  id, title, parent: null, created: Date.now(), updated: Date.now(), props: {},
  blocks: [{ id: 'b_' + id, type: 'text', html: body }],
})
const mainView = pages => pages?.[gridId]?.blocks[0].views[0]
const fullCells = [
  ['Alpha', 'Beta', 'Gamma', 'Delta'],
  ['Echo', 'Foxtrot', 'Golf', 'Hotel'],
  ['India', 'Juliet', 'Kilo', ''],
]

async function send(url, headers, action, fields = {}) {
  const res = await fetch(url + '/api/team', {
    method: 'POST', headers, body: JSON.stringify({ action, ...fields }),
  })
  assert.equal(res.status, 200, action + ' failed with status ' + res.status)
  return res.json()
}

async function member(url, owner, username, name) {
  const { code } = await send(url, owner.authenticated, 'invite', { kind: 'member' })
  const res = await fetch(url + '/api/team', {
    method: 'POST', headers: owner.headers,
    body: JSON.stringify({ action: 'join', username, name, invite: code, password: randomUUID() }),
  })
  assert.equal(res.status, 200, 'join ' + username)
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  const authenticated = { ...owner.headers, Cookie: cookie }
  const { user } = await send(url, authenticated, 'sync')
  return { id: user.id, name, cookie, authenticated }
}

// Use actual decodable images and the ordinary asset upload path.
async function pictures(browser, url, owner) {
  const page = await browser.newPage()
  try {
    const images = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const ctx = canvas.getContext('2d')
      return ['red', 'green', 'blue'].map(color => {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 64, 64)
        return canvas.toDataURL('image/png').split(',')[1]
      })
    })
    return await Promise.all(images.map(async (image, i) => {
      const body = Buffer.from(image, 'base64')
      const res = await fetch(url + '/api/assets', {
        method: 'POST', body, headers: { ...owner.authenticated, 'Content-Type': 'image/png' },
      })
      assert.equal(res.status, 200, 'upload PNG')
      const { id } = await res.json()
      assert.ok(id)
      return { asset: id, name: 'photo-' + (i + 1) + '.png', mime: 'image/png', size: body.length }
    }))
  } finally {
    await page.close()
  }
}

async function seed(browser, url) {
  const owner = await newOwner(url)
  const api = (action, data) => send(url, owner.authenticated, action, data)
  const alice = await member(url, owner, 'alice_w6', 'Alice Lin')
  const bob = await member(url, owner, 'bob_w6', 'Bob Chen')
  const dave = await member(url, owner, 'dave_w6', 'Disabled Dave')
  const photos = await pictures(browser, url, owner)
  const state = await api('sync')
  const pages = {}
  for (const id of [...privateIds, ...sharedIds]) pages[id] = note(id, id, 'Body of ' + id)
  pages[tableId] = note(tableId, 'Table')
  pages[tableId].blocks = [{
    type: 'table', id: 'simple', html: '', header: false, first: false,
    widths: fullCells[0].map(() => 150), cells: fullCells,
  }]

  const col = (id, name, type, extra) => ({ id, name, type, width: 130, options: [], ...extra })
  const columns = [
    col('name', '任务', 'title', { width: 180 }),
    col('person', '负责人', 'person', { width: 160 }),
    col('priority', '优先级', 'select', { options: [{ name: 'P0', color: 'red' }] }),
    col('note', '备注', 'text'), col('files', '附件', 'file', { width: 240 }),
    col('tags', '标签', 'multi'), col('related', '关联记录', 'relation', { target: dbId }),
    // Many real columns force the property list to scroll at the default viewport.
    ...Array.from({ length: 22 }, (_, i) => col('extra_' + i, '扩展列 ' + i, 'text')),
  ]
  const columnOrder = ['name', 'note', 'person', 'priority', ...columns.slice(4).map(c => c.id)]
  const view = (id, name, filters = []) => ({
    id, name, layout: 'table', filters, sorts: [], hidden: [], widths: {}, wrap: {}, calc: {}, columnOrder,
  })
  pages[gridId] = { ...note(gridId, 'Workspace tasks'), full: true }
  pages[gridId].blocks.unshift({
    type: 'database', id: 'grid', db: dbId,
    views: [view('main', '主视图'), view('legacy', '历史成员视图', [
      { col: 'person', op: 'contains', value: dave.id },
    ])],
  })
  const order = ['owner', 'alice', 'bob', 'dave', 'none']
  const people = [state.user.id, alice.id, bob.id, dave.id]
  order.forEach((id, i) => {
    const props = { person: people[i] ? [people[i]] : [], note: id, priority: 'P0' }
    if (i < 2) props.files = i ? photos.slice(0, 1) : photos
    pages[id] = { ...note(id, id), parent: gridId, db: dbId, num: i + 1, props }
  })
  const db = { id: dbId, title: 'Tasks', page: gridId, order, seq: order.length, templates: [], columns }
  await api('commit', {
    since: state.rev, access: state.access, versions: { pages: {}, dbs: {} },
    request: randomUUID(), label: 'Wave 6 fixtures', delta: { pages, dbs: { [dbId]: db }, favorites: privateIds },
  })
  for (const id of sharedIds) await api('grant', { page: id, target: alice.id, role: 1 })
  for (let i = 0; i < 11; i++) await api('space', { name: 'Space ' + i, kind: 'space', visibility: 'private' })
  await api('disable', { user: dave.id, disabled: true })
  return { owner, alice, bob, dave, order, columnOrder }
}

// A previous write can finish during the next click. Match the intended delta.
async function saved(page, action, interact, accepts = () => true) {
  const [response] = await Promise.all([
    page.waitForResponse(res => {
      if (res.url() !== new URL('/api/team', page.url()).href || res.request().method() !== 'POST') return false
      const body = res.request().postDataJSON()
      return body.action === action && accepts(changedPages(body))
    }),
    interact(),
  ])
  assert.equal(response.status(), 200, action + ' failed with status ' + response.status())
  return response.json()
}

async function reload(page, id) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForEditor(page, id)
}

// Measure actual rendered text. Reading the DOM alone would miss an opaque overlay.
async function textPixels(cell) {
  const png = await cell.screenshot({ animations: 'disabled' })
  return cell.evaluate(async (_, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const { width, height } = image
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(image, 0, 0)
    image.close()
    // Skip the focus border, caret and menu button. Compare against the padding color.
    const data = ctx.getImageData(5, 5, width - 38, height - 10).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(...[0, 1, 2].map(c => Math.abs(data[i + c] - data[c]))) > 90) count++
    }
    return count
  }, png.toString('base64'))
}

async function rangeSelection(page, sync) {
  const table = page.locator('#scroll [data-bid="simple"]')
  const cell = coord => table.locator('[data-coord="' + coord + '"]')
  const center = async coord => {
    const b = await cell(coord).boundingBox()
    return [b.x + b.width / 2, b.y + b.height / 2]
  }
  for (const [theme, first, last] of [['light', '2-2', '0-0'], ['dark', '0-0', '2-2']]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    const baseline = await textPixels(cell('1-1'))
    assert.ok(baseline > 30)
    await page.mouse.move(...await center(first))
    await page.mouse.down()
    await page.mouse.move(...await center(last), { steps: 10 })
    const during = await textPixels(cell('1-1'))
    await page.mouse.up()
    assert.equal(await table.locator('td.simple-picked').count(), 9)
    const selected = await textPixels(cell('1-1'))
    const copied = await cell(first).evaluate(el => {
      const clipboardData = new DataTransfer()
      el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
      return clipboardData.getData('text/plain')
    })
    assert.equal(copied, fullCells.map(r => r.slice(0, 3).join('\t')).join('\r\n'))
    await page.keyboard.press('Escape')
    assert.equal(await table.locator('td.simple-picked').count(), 0)
    assert.deepEqual((await sync()).doc.pages[tableId].blocks[0].cells, fullCells)
    assert.ok(Math.min(during, selected) >= baseline * 0.8, theme + ' selection obscured text')
  }
}

test('Table, lightbox and sidebar interactions across reloads', async t => {
  await withWorkspace(async (url, browser) => {
    const { owner, alice, bob, dave, order, columnOrder } = await seed(browser, url)
    const sync = (account = owner) => send(url, account.authenticated, 'sync')
    const scenario = (name, id, verify, account = owner) => t.test(name, async () => {
      const page = await openPage(browser, url, account.cookie)
      const errors = []
      try {
        page.setDefaultTimeout(9000)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => {
          const req = new URL(route.request().url())
          if (req.origin === url || ['data:', 'blob:'].includes(req.protocol)) return route.continue()
          errors.push('Unexpected request ' + req.pathname)
          return route.abort()
        })
        await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
        await page.goto(url + '/#/' + id)
        await waitForEditor(page, id)
        if (id === gridId) await page.locator('#scroll .db-row').first().waitFor()
        await verify(page)
        assert.deepEqual(errors, [])
      } finally {
        await page.context().close()
      }
    })

    await scenario('opening and reloading a page keeps navigation focus without a frame around the document', gridId, async page => {
      const checkFocus = async () => {
        const doc = page.locator('#scroll > [data-doc]')
        assert.ok(await doc.evaluate(el => el === document.activeElement && !el.isContentEditable))
        assert.equal(await doc.evaluate(el => getComputedStyle(el).outlineStyle), 'none')
      }
      await checkFocus()
      await reload(page, gridId)
      await checkFocus()
      await page.keyboard.press('Tab')
      assert.ok(await page.evaluate(() => {
        const el = document.activeElement
        return el.matches('button:focus-visible') && getComputedStyle(el).outlineStyle !== 'none'
      }), 'keyboard focus must still be visible on the next control')
    })

    await scenario('sidebar limits, inline expansion and immediate reload', privateIds[0], async page => {
      const section = key => page.locator('#sidebar [data-section="' + key + '"]')
      const personal = section('private')
      const total = await personal.locator('.side-page').count()
      assert.ok(total >= privateIds.length)
      for (const [key, selector, count] of [
        ['private', '.side-page', total], ['shared', '.side-page', 12],
        ['favorite', '.side-page', 12], ['spaces', '.bl-space', 11],
      ]) {
        assert.equal(await section(key).locator(selector).count(), count, key)
        assert.equal(await section(key).getByRole('button', { name: /展开全部|查看全部/ }).count(), 0)
      }
      for (const id of privateIds) {
        await personal.locator('[data-page="' + id + '"] .page-open').click()
        await waitForEditor(page, id)
      }
      const recent = section('recent')
      assert.equal(await recent.locator('.side-page').count(), 10)
      await reload(page, privateIds.at(-1))
      assert.equal(await recent.locator('.side-page').count(), 10)
      const all = await recent.getByRole('button', { name: /查看全部/ }).innerText()
      assert.ok(Number(all.match(/\d+/)?.[0]) >= privateIds.length, all)

      const limitOf = layout => layout.tabs[0].options.private.limit
      const expand = personal.getByRole('button', { name: '展开全部 ' + total + ' 项' })
      const check = async (limit, click) => {
        const result = await saved(page, 'sidebar-save', click)
        assert.equal(limitOf(result), limit)
        assert.equal(await personal.locator('.side-page').count(), limit || total)
        assert.equal(await expand.count(), limit ? 1 : 0)
        // Do not wait for cache internals. A successful save must survive immediate reload.
        await reload(page, privateIds.at(-1))
        assert.equal(await personal.locator('.side-page').count(), limit || total)
        assert.equal(await expand.count(), limit ? 1 : 0)
        assert.equal(limitOf((await sync()).sidebar), limit)
      }
      await personal.getByRole('button', { name: '私人选项' }).click()
      const menu = page.locator('#pop .submenu-trigger', { hasText: '显示' })
      assert.match(await menu.innerText(), /全部/)
      await menu.click()
      await check(5, () => page.locator('#pop .submenu-pop .item', { hasText: /^5 项$/ }).click())
      await check(0, () => expand.click())
    })

    await scenario('create a template from a read-only page without changing it', sharedIds[0], async page => {
      const before = (await sync()).doc.pages[sharedIds[0]]
      assert.equal((await sync(alice)).roles[sharedIds[0]], 1)
      assert.equal(await page.locator('#scroll .page-title').getAttribute('contenteditable'), 'false')
      await page.locator('#sidebar .bl-side-templates').click()
      await page.locator('#dialog .tpl-item', { hasText: '项目路线图' }).click()
      await saved(page, 'commit', () => page.locator('#dialog .tpl-preview-foot button', { hasText: '使用此模板' }).click(),
        pages => Object.values(pages ?? {}).some(p => p?.title?.includes('项目路线图')))
      const title = page.locator('#scroll .page-title', { hasText: '项目路线图' })
      await title.waitFor()
      const id = await page.locator('#scroll [data-doc]').first().getAttribute('data-doc')
      assert.ok(id && id !== sharedIds[0])
      assert.doesNotMatch(await page.locator('#toast').innerText(), /没有编辑权限/)
      const rows = page.locator('#scroll .database [data-row]')
      await rows.first().waitFor()
      assert.equal(await rows.count(), 3)
      await reload(page, id)
      await title.waitFor()
      await rows.first().waitFor()
      assert.equal(await rows.count(), 3)
      const { doc } = await sync(alice)
      const block = doc.pages[id].blocks.find(b => b.type === 'database')
      assert.equal(doc.dbs[block.db].order.length, 3)
      assert.deepEqual((await sync()).doc.pages[sharedIds[0]], before)
    }, alice)

    await scenario('lightbox keys, wraparound and ending a pan on cancel or capture loss', gridId, async page => {
      const lightbox = page.locator('#dialog .modal.lightbox')
      const image = lightbox.locator('img.media-object')
      const counter = lightbox.locator('.lightbox-bar .meta')
      const open = row => page.locator('#scroll [data-row="' + row + '"] .file-chip').first().click()
      const close = async () => {
        await page.keyboard.press('Escape')
        await lightbox.waitFor({ state: 'detached' })
      }
      await open('owner')
      for (const [key, index] of [
        [null, 1], ['ArrowRight', 2], ['ArrowRight', 3], ['ArrowRight', 1], ['ArrowLeft', 3], ['ArrowRight', 1],
      ]) {
        if (key) await page.keyboard.press(key)
        assert.equal(await counter.innerText(), index + ' / 3')
        assert.equal(await lightbox.locator('.lightbox-bar .truncate').first().innerText(), 'photo-' + index + '.png')
        assert.equal(await image.evaluate(async el => { await el.decode(); return el.naturalWidth }), 64)
      }

      // Compare effective transforms, independent of CSS shorthand or whitespace.
      const transform = () => image.evaluate(el => {
        const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
        return [m.a, m.b, m.c, m.d, m.e, m.f].map(v => Number(v.toFixed(2)) || 0)
      })
      const zoom = lightbox.locator('.zoom-display')
      assert.equal(await zoom.innerText(), '100%')
      await page.keyboard.press('=')
      assert.equal(await zoom.innerText(), '125%')
      assert.deepEqual(await transform(), [1.25, 0, 0, 1.25, 0, 0])
      await page.keyboard.press('-')
      assert.equal(await zoom.innerText(), '100%')
      await page.keyboard.press('r')
      assert.deepEqual(await transform(), [0, 1, -1, 0, 0, 0])
      await page.keyboard.press('0')
      assert.deepEqual(await transform(), [1, 0, 0, 1, 0, 0])

      const originalBox = await image.boundingBox()
      const startX = originalBox.x + originalBox.width / 2, startY = originalBox.y + originalBox.height / 2
      await page.mouse.move(startX, startY)
      await page.mouse.down()
      await page.mouse.move(startX + 250, startY + 200)
      await page.mouse.up()
      assert.deepEqual(await transform(), [1, 0, 0, 1, 0, 0], 'unzoomed images stay centered')
      for (const event of ['pointercancel', 'lostpointercapture']) {
        await page.keyboard.press('0')
        await image.dblclick()
        assert.equal(await zoom.innerText(), '200%')
        const box = await image.boundingBox()
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2)
        const [dx, dy] = (await transform()).slice(4)
        await image.evaluate((el, event) => {
          window.drag = {}
          el.addEventListener('pointerdown', e => { window.drag.id = e.pointerId }, { once: true })
          el.addEventListener(event, e => { window.drag.ended = e.pointerId === window.drag.id }, { once: true })
        }, event)
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 30, y + 20)
        const moved = await transform()
        assert.deepEqual(moved.slice(4), [dx + 30, dy + 20])
        await image.evaluate((el, event) => {
          const pointerId = window.drag.id
          if (!el.hasPointerCapture(pointerId)) throw Error('Pan never acquired pointer capture')
          if (event === 'pointercancel') el.dispatchEvent(new PointerEvent(event, { pointerId, bubbles: true }))
          else el.releasePointerCapture(pointerId)
          el.addEventListener('pointermove', () => { window.drag.overImage = true }, { once: true })
        }, event)
        // Move *inside* the translated image with the mouse still down. A stale handler would run.
        await page.mouse.move(x + 36, y + 24)
        assert.ok(await page.evaluate(() => window.drag.ended && window.drag.overImage), event)
        assert.deepEqual(await transform(), moved, event + ' must end panning')
        await page.mouse.up()
      }

      await close()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowLeft')
      assert.equal(await lightbox.count(), 0)
      const text = page.locator('#scroll [data-bid="b_' + gridId + '"] .rich')
      await text.click()
      await saved(page, 'commit', () => page.keyboard.type('=-0r'),
        pages => pages?.[gridId]?.blocks.some(b => b.html?.includes('=-0r')))
      assert.equal(await text.textContent(), '=-0r')
      await open('alice')
      await image.waitFor()
      assert.equal(await counter.count(), 0)
      await close()
    })

    await scenario('filter operators, people, private choices and publishing a shared filter', gridId, async page => {
      const grid = page.locator('#scroll .database')
      const filter = grid.locator('.filter-action')
      const chip = grid.locator('.rule-chips .filter-rule').first()
      const popup = page.locator('#pop .quick-pop')
      const operator = popup.locator('.quick-operator')
      const options = page.locator('.pick-layer:not(.pick-leaving) .pick-option')
      const choice = name => popup.getByRole('checkbox', { name, exact: true })
      const rows = async expected => assert.deepEqual(await grid.locator('[data-row] .row-name').allTextContents(), expected)
      const selectFilter = async name => {
        await filter.click()
        await page.locator('#pop .item', { hasText: name }).click()
        await popup.waitFor()
      }
      const filterOption = async name => {
        await chip.click()
        await popup.getByRole('button', { name: '筛选选项' }).click()
        await popup.locator('.quick-options .item', { hasText: name }).click()
      }
      await rows(order)
      for (const name of ['标签', '关联记录', '负责人']) {
        await selectFilter(name)
        await operator.click()
        await options.first().waitFor()
        assert.deepEqual((await options.allTextContents()).map(s => s.trim()), ['包含', '不包含', '为空', '不为空'], name)
        await page.keyboard.press('Escape')
        if (name !== '负责人') await page.keyboard.press('Escape')
      }
      const labels = () => popup.getByRole('checkbox').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))
      assert.deepEqual((await labels()).sort(), [alice.name, bob.name, 'Sample Owner'].sort())
      const search = popup.getByPlaceholder('搜索成员…')
      await search.fill('Alice')
      assert.deepEqual(await labels(), [alice.name])
      await search.fill('')
      await choice(alice.name).click()
      await rows(['alice'])
      assert.match(await chip.innerText(), /Alice Lin/)
      assert.ok(!(await chip.innerText()).includes(alice.id))
      await grid.locator('.filter-reset').waitFor()
      await grid.locator('.filter-publish').waitFor()
      assert.deepEqual(mainView((await sync()).doc.pages).filters, [])

      await choice(bob.name).click()
      await rows(['alice', 'bob'])
      assert.match(await chip.innerText(), /Alice Lin、Bob Chen/)
      for (const [name, matches] of [
        ['不包含', ['owner', 'dave', 'none']], ['为空', ['none']],
        ['不为空', order.slice(0, 4)], ['包含', ['alice', 'bob']],
      ]) {
        await operator.click()
        await options.filter({ hasText: new RegExp('^' + name + '$') }).click()
        await rows(matches)
        if (name === '不包含') assert.match(await chip.innerText(), /不包含.*Alice Lin、Bob Chen/)
      }
      await page.keyboard.press('Escape')
      await grid.locator('.filter-reset').click()
      await rows(order)

      const publish = accept => saved(page, 'commit', () => grid.locator('.filter-publish').click(),
        pages => accept(mainView(pages)?.filters))
      await selectFilter('负责人')
      await choice(alice.name).click()
      await page.keyboard.press('Escape')
      await publish(filters => filters?.[0]?.value === alice.id)
      assert.deepEqual(mainView((await sync()).doc.pages).filters, [{ col: 'person', op: 'contains', value: alice.id }])
      await reload(page, gridId)
      await grid.locator('[data-row]').first().waitFor()
      await rows(['alice'])
      assert.match(await filter.getAttribute('data-tip'), /负责人 · Alice Lin/)
      await filter.click()
      assert.match(await chip.innerText(), /负责人 · Alice Lin/)
      await filterOption('添加到高级筛选')
      const advanced = await page.locator('#pop .rules-pop .rule').first().innerText()
      assert.ok(advanced.includes(alice.name) && !advanced.includes(alice.id), advanced)
      await page.keyboard.press('Escape')

      await grid.locator('.view-tab[data-view="legacy"]').click()
      await rows(['dave'])
      await filter.click()
      assert.match(await chip.innerText(), /负责人 · Disabled Dave/)
      await chip.click()
      assert.equal(await choice(dave.name).getAttribute('aria-checked'), 'true')
      await page.keyboard.press('Escape')
      await grid.locator('.view-tab[data-view="main"]').click()
      if (!(await chip.count())) await filter.click()
      await filterOption('删除筛选')
      await publish(filters => filters?.length === 0)
      assert.deepEqual(mainView((await sync()).doc.pages).filters, [])
      await rows(order)
    })

    await scenario('visibility menu retains its scroll position and honors saved column order', gridId, async page => {
      const grid = page.locator('#scroll .database')
      const menu = page.locator('#pop .popover')
      const list = menu.locator('.menu-scroll')
      const item = name => list.locator('.item', { hasText: new RegExp('^' + name + '$') })
      const settings = async name => {
        await grid.locator('.view-settings').click()
        await page.locator('#pop .item', { hasText: name }).click()
        await list.locator('.item').first().waitFor()
      }
      await settings('属性是否可见')
      const original = await menu.elementHandle()
      const checkMenu = async () => assert.ok(await original.evaluate(el => el.isConnected && el === document.querySelector('#pop .popover')))
      const names = (await list.locator('.item').allTextContents()).map(s => s.trim())
      assert.deepEqual(names.slice(0, 5), ['任务', '备注', '负责人', '优先级', '附件'])

      await list.evaluate(el => { el.scrollTop = el.scrollHeight })
      const scroll = () => list.evaluate(el => el.scrollTop)
      assert.ok(await scroll() > 20, 'The list should overflow before toggling a property')
      await saved(page, 'commit', async () => {
        for (const name of ['扩展列 20', '扩展列 21']) {
          const toggle = item(name)
          await toggle.scrollIntoViewIfNeeded()
          const before = await scroll()
          await toggle.click()
          await checkMenu()
          assert.ok(Math.abs((await scroll()) - before) <= 2, 'Toggling ' + name + ' moved the list')
        }
      }, pages => mainView(pages)?.hidden?.includes('extra_21'))
      assert.deepEqual(mainView((await sync()).doc.pages).hidden, ['extra_20', 'extra_21'])

      const headers = grid.locator('.head-cell[data-col]')
      const ids = () => headers.evaluateAll(nodes => nodes.map(el => el.dataset.col))
      await menu.getByRole('button', { name: '全部隐藏' }).click()
      await checkMenu()
      assert.deepEqual(await ids(), ['name'])
      await menu.getByRole('button', { name: '全部显示' }).click()
      await checkMenu()
      assert.deepEqual((await ids()).slice(0, 5), columnOrder.slice(0, 5))

      // A slower "hide all" response can arrive after this click and also contains note.
      await saved(page, 'commit', () => item('备注').click(), pages => {
        const hidden = mainView(pages)?.hidden
        return hidden?.length === 1 && hidden[0] === 'note'
      })
      const view = mainView((await sync()).doc.pages)
      assert.deepEqual(view.hidden, ['note'])
      assert.deepEqual(view.columnOrder, columnOrder)
      await page.keyboard.press('Escape')
      await reload(page, gridId)
      await headers.first().waitFor()
      assert.deepEqual((await ids()).slice(0, 4), ['name', 'person', 'priority', 'files'])
      assert.ok(!(await ids()).includes('note'))

      // Edit mode replaces the list. Visibility mode above keeps it open.
      await settings('编辑属性')
      const edit = await menu.elementHandle()
      await item('优先级').click()
      assert.equal(await menu.locator('input[aria-label="属性名称"]').inputValue(), '优先级')
      assert.equal(await edit.evaluate(el => el.isConnected), false)
    })

    await scenario('dragging a range preserves visible text, TSV and stored values in both themes',
      tableId, page => rangeSelection(page, sync))

    await scenario('two-step select all and bulk edits on a non-square simple table', tableId, async page => {
      const table = page.locator('#scroll [data-bid="simple"]')
      const at = coord => table.locator('.simple-edit[data-coord="' + coord + '"]')
      const selected = () => table.locator('td.simple-picked').evaluateAll(cells => cells.map(el => el.dataset.at))
      const all = fullCells.flatMap((row, y) => row.map((_, x) => y + ':' + x))
      const select = mod + '+a'
      await at('0-0').click()
      await page.keyboard.press(select)
      assert.equal(await page.evaluate(() => getSelection().toString()), 'Alpha')
      assert.deepEqual(await selected(), [])
      await page.keyboard.press(select)
      assert.deepEqual(await selected(), all)
      await page.keyboard.press('Escape')
      assert.deepEqual(await selected(), [])

      // Real shifted input generates uppercase A. An empty cell selects the table on the first press.
      await at('2-3').click()
      await page.keyboard.press(mod + '+Shift+A')
      assert.deepEqual(await selected(), all)
      const verifyEdit = async (value, action) => {
        const expected = fullCells.map(row => row.map(() => value))
        await saved(page, 'commit', action, pages => pages?.[tableId]?.blocks[0].cells[0][0] === value)
        const cells = table.locator('.simple-edit')
        assert.deepEqual(await cells.allTextContents(), expected.flat())
        assert.deepEqual((await sync()).doc.pages[tableId].blocks[0].cells, expected)
        await reload(page, tableId)
        assert.deepEqual(await cells.allTextContents(), expected.flat())
      }
      await verifyEdit('', () => page.keyboard.press('Backspace'))
      const middle = at('1-1')
      await middle.click()
      await page.keyboard.press(select)
      assert.deepEqual(await selected(), all)
      await verifyEdit('BulkFilled', () => middle.evaluate(el => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', 'BulkFilled')
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      }))
    })
  })
})
