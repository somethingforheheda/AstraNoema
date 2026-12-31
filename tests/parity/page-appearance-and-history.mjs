// Verify local page appearance toggles (full width, small text, font) + undo/redo,
// canonical color-span displayPlain parity in page menu & version history, and
// record peek modal appearance edits preserving background gallery DOM identity.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function commitDelta(base, headers, delta, versions = { pages: {}, dbs: {} }) {
  const start = await fetch(base + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'sync' }),
  }).then(r => r.json())
  const res = await fetch(base + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'commit',
      since: start.rev,
      access: start.access,
      versions,
      delta,
      request: randomUUID(),
    }),
  })
  assert.equal(res.status, 200)
  return res.json()
}

async function syncDoc(base, headers) {
  const res = await fetch(base + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'sync' }),
  })
  assert.equal(res.status, 200)
  return res.json()
}

async function waitSaved(check, why) {
  const deadline = Date.now() + 8000
  while (!(await check())) {
    assert.ok(Date.now() < deadline, why)
    await delay(50)
  }
}

// An earlier undo can have exactly the same values as the final redo.
// Check the editor's acknowledgement before taking a fresh server snapshot.
async function settled(page) {
  await page.waitForFunction(
    () => /^(已保存到服务器|Saved to server)/.test(document.querySelector('.save-indicator .edit-state')?.dataset.tip || ''),
    undefined, { timeout: 8000 },
  )
}

async function openAppearanceSubmenu(page, opener) {
  await page.locator(opener).click()
  const trigger = page.locator('#pop [aria-label="外观和布局"]')
  await trigger.waitFor()
  await trigger.press('ArrowRight')
  await page.locator('#pop .font-row').waitFor()
}

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

test('2,049-block color page keeps DOM identity on appearance toggle/undo/redo and matches plain() in menu & history', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const colorBlocks = Array.from({ length: 2049 }, (_, i) => ({
      id: 'cb_' + i,
      type: i % 128 === 0 ? 'h2' : 'text',
      html: i % 3 === 0
        ? `前缀 <span data-mark="red" class="color-red fg-mark">红字${i}</span> <b>尾</b>`
        : i % 3 === 1
          ? `<b><span class="color-blue bg-mark" data-mark="blue"><i>蓝底${i}</i></span></b> 段落`
          : `普通行 <code>k${i}</code> <span data-mark="green" class="color-green fg-mark">绿字</span>`,
    }))
    const pages = {
      long_color: {
        id: 'long_color', title: '长文色标与外观测试', parent: null,
        blocks: colorBlocks, props: {}, created: now, updated: now,
      },
    }
    for (let i = 0; i < 1000; i++) {
      pages['ws_' + i] = {
        id: 'ws_' + i, title: '工作区背景页 ' + i, parent: null,
        blocks: [{ id: 'w_' + i, type: 'text', html: '背景文本 ' + i }],
        props: {}, created: now, updated: now,
      }
    }
    await commitDelta(base, authenticated, { pages })
    // Second commit creates a second snapshot in Version History with tricky HTML
    // samples covering canonical palette spans, nesting, entities, links and script stripping.
    const v2Blocks = colorBlocks.slice()
    v2Blocks[0] = { ...v2Blocks[0], html: '修订版首段 <span data-mark="orange" class="color-orange fg-mark">橙标</span>' }
    v2Blocks[1] = { ...v2Blocks[1], html: '<b><span class="color-blue bg-mark" data-mark="blue"><i>嵌套蓝</i></span></b><br>次行' }
    v2Blocks[2] = { ...v2Blocks[2], html: '实体 a &lt; b &amp; c <a href="https://example.com">外链</a>' }
    v2Blocks[3] = { ...v2Blocks[3], html: '<span data-mark="red" class="color-red fg-mark" onclick="evil()">点我</span><script>alert(1)</script>尾' }
    const synced1 = await syncDoc(base, authenticated)
    await commitDelta(
      base,
      authenticated,
      { pages: { long_color: { ...synced1.doc.pages.long_color, blocks: v2Blocks, updated: now + 1000 } } },
      { pages: { long_color: synced1.versions.pages.long_color }, dbs: {} },
    )

    const page = await openPage(browser, base, cookie)
    const errors = []
    let externalRequests = 0
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const resume = Promise.withResolvers()
    let holdUndo = false
    const isCommit = r => r.url() === base + '/api/team' && r.postDataJSON()?.action === 'commit'
    await page.context().route('**/*', async r => {
      if (holdUndo && isCommit(r.request())) await resume.promise
      if (new URL(r.request().url()).origin === base) return r.continue()
      externalRequests++
      return r.abort()
    })
    try {
      await page.goto(base + '/#/long_color')
      await waitForEditor(page, 'long_color')

      // 1) Capture live DOM references before appearance toggles.
      await page.evaluate(() => {
        window.__docEl = document.querySelector('#scroll .doc[data-doc="long_color"]')
        window.__b0 = document.querySelector('#scroll .block[data-bid="cb_0"]')
        window.__b1500 = document.querySelector('#scroll .block[data-bid="cb_1500"]')
      })

      // 3) Toggle Full width, Small text, and Font via page menu without rebuilding the 2,049 blocks.
      await openAppearanceSubmenu(page, '#bar [aria-label="更多操作"]')
      await page.locator('#pop [role="switch"]', { hasText: '全宽' }).click()
      await page.locator('#pop [role="switch"]', { hasText: '小号文本' }).click()
      await page.locator('#pop .font-row .font-serif').click()

      const afterApply = await page.evaluate(() => {
        const doc = document.querySelector('#scroll .doc[data-doc="long_color"]')
        return {
          sameDoc: doc === window.__docEl,
          sameB0: document.querySelector('#scroll .block[data-bid="cb_0"]') === window.__b0,
          sameB1500: document.querySelector('#scroll .block[data-bid="cb_1500"]') === window.__b1500,
          full: doc?.classList.contains('full'),
          compact: doc?.classList.contains('compact'),
          serif: doc?.classList.contains('font-serif'),
        }
      })
      assert.deepEqual(afterApply, {
        sameDoc: true, sameB0: true, sameB1500: true, full: true, compact: true, serif: true,
      })

      await settled(page)
      await waitSaved(async () => {
        const p = (await syncDoc(base, authenticated)).doc.pages.long_color
        return p.full === true && p.small === true && p.font === 'serif'
      }, 'appearance changes should persist to server')

      // 4) Undo font, undo small text, undo full width, then redo full width — all local without rebuilding blocks!
      await page.locator('#scroll .block[data-bid="cb_0"] .rich').click()
      await page.keyboard.press(`${modKey}+z`)
      await page.keyboard.press(`${modKey}+z`)
      await settled(page)
      const matchesRedo = p => p.full === true && !p.small && (!p.font || p.font === 'default')
      const middle = await syncDoc(base, authenticated)
      assert.ok(matchesRedo(middle.doc.pages.long_color))

      // Hold the third undo until the redo is already in the editor. A
      // server-only check would pass here, two commits too early.
      holdUndo = true
      const held = page.waitForRequest(isCommit, { timeout: 8000 })
      await page.keyboard.press(`${modKey}+z`)
      await held
      const afterUndo = await page.evaluate(() => {
        const doc = document.querySelector('#scroll .doc[data-doc="long_color"]')
        return {
          sameDoc: doc === window.__docEl,
          sameB0: document.querySelector('#scroll .block[data-bid="cb_0"]') === window.__b0,
          sameB1500: document.querySelector('#scroll .block[data-bid="cb_1500"]') === window.__b1500,
          full: doc?.classList.contains('full'),
          compact: doc?.classList.contains('compact'),
          defFont: doc?.classList.contains('font-default'),
        }
      })
      assert.deepEqual(afterUndo, {
        sameDoc: true, sameB0: true, sameB1500: true, full: false, compact: false, defFont: true,
      })

      await page.keyboard.press(`${modKey}+Shift+z`)
      const afterRedo = await page.evaluate(() => {
        const doc = document.querySelector('#scroll .doc[data-doc="long_color"]')
        return {
          sameDoc: doc === window.__docEl,
          sameB0: document.querySelector('#scroll .block[data-bid="cb_0"]') === window.__b0,
          sameB1500: document.querySelector('#scroll .block[data-bid="cb_1500"]') === window.__b1500,
          full: doc?.classList.contains('full'),
          compact: doc?.classList.contains('compact'),
        }
      })
      assert.deepEqual(afterRedo, {
        sameDoc: true, sameB0: true, sameB1500: true, full: true, compact: false,
      })

      assert.ok(matchesRedo((await syncDoc(base, authenticated)).doc.pages.long_color))
      assert.match(await page.locator('.save-indicator .edit-state').getAttribute('data-tip'), /正在保存|Saving/)
      holdUndo = false
      resume.resolve()
      await settled(page)
      const final = await syncDoc(base, authenticated)
      assert.ok(final.versions.pages.long_color > middle.versions.pages.long_color)
      assert.ok(matchesRedo(final.doc.pages.long_color), 'undo/redo appearance state should persist')

      await page.reload()
      await waitForEditor(page, 'long_color')
      await page.locator('#scroll .doc[data-doc="long_color"]').waitFor({ state: 'visible' })
      await page.locator('#scroll .doc[data-doc="long_color"] [data-bid="cb_2048"]').waitFor({ state: 'attached' })
      const afterReload = await page.evaluate(() => {
        const doc = document.querySelector('#scroll .doc[data-doc="long_color"]')
        return {
          full: doc?.classList.contains('full'), compact: doc?.classList.contains('compact'),
          defFont: doc?.classList.contains('font-default'), count: doc?.querySelectorAll('.block[data-bid]').length,
        }
      })
      assert.deepEqual(afterReload, { full: true, compact: false, defFont: true, count: 2049 })

      // 5) Page menu character count & Version History preview render exact plain text without raw HTML spans.
      await page.locator('#bar [aria-label="更多操作"]').click()
      // Long pages count in animation-frame slices. Compare the final number
      // against the fixture's visible text rather than matching a placeholder.
      const revised = ['修订版首段 橙标', '嵌套蓝\n次行', '实体 a < b & c 外链', '点我尾']
      const visible = v2Blocks.map((_, i) => revised[i] ?? (
        i % 3 === 0 ? '前缀 红字' + i + ' 尾' : i % 3 === 1 ? '蓝底' + i + ' 段落' : '普通行 k' + i + ' 绿字'
      ))
      const expected = Array.from(visible.join('').replace(/\s/g, '')).length
      const summary = page.locator('#pop .page-menu-meta .meta').filter({ hasText: /^正文 \d+ 字$/ })
      await summary.waitFor({ state: 'visible' })
      assert.equal(await summary.innerText(), '正文 ' + expected + ' 字')
      await page.locator('#pop .item', { hasText: '版本历史' }).click()
      const preview = page.locator('#dialog .history-preview')
      await preview.locator('.version-block').first().waitFor()
      const firstFour = await preview.locator('.version-block').evaluateAll(els =>
        els.slice(0, 4).map(el => el.textContent.trim()))
      assert.deepEqual(firstFour, revised)
      await page.keyboard.press('Escape')

      assert.equal(externalRequests, 0)
      assert.deepEqual(errors, [])
    } finally {
      resume.resolve()
      await page.context().close()
    }
  }))

test('record peek modal toggles appearance and undo/redo locally while keeping background gallery cards mounted', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    await commitDelta(base, authenticated, {
      dbs: {
        db1: {
          id: 'db1', page: 'dbhost', title: '画廊测试库',
          columns: [{ id: 'title', name: '名称', type: 'title', width: 170, options: [] }],
          order: ['rec1'], seq: 1, templates: [],
        },
      },
      pages: {
        dbhost: {
          id: 'dbhost', title: '画廊宿主页', parent: null, database: true,
          blocks: [{
            id: 'db_blk', type: 'database', db: 'db1', html: '',
            views: [{
              id: 'v1', name: '画廊', layout: 'gallery',
              preview: 'content', cardSize: 'medium',
              filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {},
            }],
          }],
          props: {}, created: now, updated: now,
        },
        rec1: {
          id: 'rec1', title: '卡片一', parent: 'dbhost', db: 'db1', num: 1,
          blocks: [{ id: 'rb0', type: 'text', html: '记录正文 <span data-mark="red" class="color-red fg-mark">重点</span>' }],
          props: {}, created: now, updated: now,
        },
      },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    let externalRequests = 0
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('**/*', r => {
      if (new URL(r.request().url()).origin === base) return r.continue()
      externalRequests++
      return r.abort()
    })
    try {
      await page.goto(base + '/#/dbhost')
      const card = page.locator('#scroll .record-card[data-row="rec1"]')
      await card.waitFor()
      await page.evaluate(() => {
        window.__bgCard = document.querySelector('#scroll .record-card[data-row="rec1"]')
      })

      await card.click()
      const peekDoc = page.locator('#peek .doc[data-doc="rec1"]')
      await peekDoc.waitFor()
      await page.evaluate(() => {
        window.__peekDoc = document.querySelector('#peek .doc[data-doc="rec1"]')
        window.__peekBlock = document.querySelector('#peek .block[data-bid="rb0"]')
      })

      await openAppearanceSubmenu(page, '#peek [aria-label="更多操作"]')
      await page.locator('#pop [role="switch"]', { hasText: '全宽' }).click()
      await page.locator('#pop [role="switch"]', { hasText: '小号文本' }).click()
      await page.locator('#pop .font-row .font-mono').click()

      const afterPeekApply = await page.evaluate(() => {
        const doc = document.querySelector('#peek .doc[data-doc="rec1"]')
        return {
          sameBgCard: document.querySelector('#scroll .record-card[data-row="rec1"]') === window.__bgCard,
          samePeekDoc: doc === window.__peekDoc,
          samePeekBlock: document.querySelector('#peek .block[data-bid="rb0"]') === window.__peekBlock,
          full: doc?.classList.contains('full'),
          compact: doc?.classList.contains('compact'),
          mono: doc?.classList.contains('font-mono'),
        }
      })
      assert.deepEqual(afterPeekApply, {
        sameBgCard: true, samePeekDoc: true, samePeekBlock: true, full: true, compact: true, mono: true,
      })

      await page.locator('#peek .block[data-bid="rb0"] .rich').click()
      await page.keyboard.press(`${modKey}+z`)
      const afterPeekUndo = await page.evaluate(() => {
        const doc = document.querySelector('#peek .doc[data-doc="rec1"]')
        return {
          sameBgCard: document.querySelector('#scroll .record-card[data-row="rec1"]') === window.__bgCard,
          samePeekDoc: doc === window.__peekDoc,
          samePeekBlock: document.querySelector('#peek .block[data-bid="rb0"]') === window.__peekBlock,
          defFont: doc?.classList.contains('font-default'),
          full: doc?.classList.contains('full'),
        }
      })
      assert.deepEqual(afterPeekUndo, {
        sameBgCard: true, samePeekDoc: true, samePeekBlock: true, defFont: true, full: true,
      })

      assert.equal(externalRequests, 0)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))
