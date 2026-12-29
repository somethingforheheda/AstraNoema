import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

async function callApi(base, headers, action, fields = {}) {
  const res = await fetch(base + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, ...fields }),
  })
  assert.equal(res.status, 200, action)
  return { status: res.status, json: await res.json() }
}

async function closeAllPop(page) {
  for (let i = 0; i < 4; i++) {
    if ((await page.locator('#pop > *').count()) === 0) break
    await page.keyboard.press('Escape')
    await delay(50)
  }
}

async function toggleFullWidth(page) {
  const trigger = '#peek [aria-label="更多操作"]'
  await page.locator(trigger).click()
  await page.locator('#pop [aria-label="外观和布局"]').press('ArrowRight')
  await page.locator('#pop .font-row').waitFor()
  await page.locator('#pop [role="switch"]', { hasText: '全宽' }).click()
  await delay(80)
  await closeAllPop(page)
}

test('no-op editor commands preserve redo history, caret position and skip spurious commits', { timeout: 60000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const head = (await callApi(base, authenticated, 'sync')).json
    const seed = await callApi(base, authenticated, 'commit', {
      since: head.rev,
      access: head.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      delta: {
        pages: {
          noop_pg: {
            id: 'noop_pg',
            title: '空操作保护测试',
            parent: null,
            props: {},
            created: now,
            updated: now,
            blocks: [
              { id: 'nb0', type: 'text', html: '首行基线' },
              { id: 'nb1', type: 'text', html: '默认颜色段' },
              { id: 'nb2', type: 'callout', html: '标注正文', emoji: '💡' },
              { id: 'nb3', type: 'table', html: '', header: false, first: false, widths: [160, 160], cells: [['', ''], ['', '']] },
              { id: 'nb4', type: 'text', html: '左栏', columns: 'nc1', side: 0, columnWidths: [1, 1] },
              { id: 'nb5', type: 'text', html: '右栏', columns: 'nc1', side: 1, columnWidths: [1, 1] },
            ],
          },
        },
      },
    })
    assert.equal(seed.status, 200)

    const page = await openPage(browser, base, cookie)
    const errors = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await page.goto(base + '/#/noop_pg')
      await waitForEditor(page, 'noop_pg')

      const isCommit = req => req.method() === 'POST' && req.url() === base + '/api/team' && req.postDataJSON().action === 'commit'
      let commitCount = 0
      page.on('request', req => { if (isCommit(req)) commitCount++ })
      const saved = async action => {
        const [response] = await Promise.all([
          page.waitForResponse(r => isCommit(r.request()), { timeout: 8500 }), action(),
        ])
        assert.equal(response.status(), 200)
        await response.finished()
      }

      const ed0 = page.locator('[data-bid="nb0"] .rich')
      await ed0.evaluate(el => { el.focus(); getSelection().collapse(el, el.childNodes.length) })
      await saved(() => page.keyboard.insertText('·可重做'))
      await saved(() => page.keyboard.press(`${modKey}+z`))
      assert.equal(await ed0.textContent(), '首行基线')

      // Place caret at offset 2 and tag the DOM row.
      const placeCaret = () => page.evaluate(() => {
        const row = document.querySelector('[data-bid="nb0"]')
        row.__alive = true
        const ed = row.querySelector('.rich')
        ed.focus({ preventScroll: true })
        const r = document.createRange()
        r.setStart(ed.firstChild, 2)
        r.collapse(true)
        const s = getSelection()
        s.removeAllRanges()
        s.addRange(r)
      })

      const verifyRedoSurvives = async (label, checkCaret, action) => {
        await placeCaret()
        commitCount = 0
        await action()
        await delay(350) // Span two automatic save windows to catch a spurious write.
        assert.equal(commitCount, 0, `${label}: unexpected commit write on no-op`)
        if (checkCaret) {
          const state = await page.evaluate(() => {
            const row = document.querySelector('[data-bid="nb0"]')
            const s = getSelection()
            return {
              sameNode: row?.__alive === true,
              caretOffset: s?.anchorNode?.nodeType === 3 ? s.anchorOffset : -1,
            }
          })
          assert.equal(state.sameNode, true, `${label}: DOM row should stay mounted`)
          assert.equal(state.caretOffset, 2, `${label}: caret should stay at offset 2`)
        }
        await saved(() => page.keyboard.press(`${modKey}+Shift+z`))
        assert.equal(await ed0.textContent(), '首行基线·可重做', `${label}: redo stack was wiped`)
        await saved(() => page.keyboard.press(`${modKey}+z`))
        assert.equal(await ed0.textContent(), '首行基线')
      }

      await verifyRedoSurvives('single Shift+Tab', true, () => page.keyboard.press('Shift+Tab'))
      await verifyRedoSurvives('single Tab on block 0', true, () => page.keyboard.press('Tab'))
      await verifyRedoSurvives('bulk Shift+Tab', false, async () => {
        await page.keyboard.press('Escape')
        await delay(60)
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Escape')
      })
      await verifyRedoSurvives('same default block color', false, async () => {
        const row = page.locator('[data-bid="nb1"]')
        await row.hover()
        await row.locator('.grip').click()
        await page.locator('#pop button', { hasText: '颜色' }).first().press('ArrowRight')
        await page.locator('#pop button', { hasText: '默认' }).first().click()
        await closeAllPop(page)
      })
      await verifyRedoSurvives('same callout emoji', false, async () => {
        await page.locator('[data-bid="nb2"] .callout-icon').click()
        await page.locator('#pop .emoji-btn', { hasText: '💡' }).first().click()
      })
      await verifyRedoSurvives('clear already empty table cell', false, async () => {
        // Open the real context menu away from the row and column handles.
        await page.locator('[data-bid="nb3"] td[data-at="1:1"] .simple-edit').click({ button: 'right' })
        await page.locator('#pop .item', { hasText: '清空内容' }).first().click()
      })
      await verifyRedoSurvives('equal column divider dblclick', false, async () => {
        await page.locator('.columns:has([data-bid="nb4"]) .lane-divider').first().dblclick()
      })

      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})

test('full width in side-peek never shrinks content and widens center-peek showcase and notion-layout records', { timeout: 48000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const head = (await callApi(base, authenticated, 'sync')).json
    const seed = await callApi(base, authenticated, 'commit', {
      since: head.rev,
      access: head.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      delta: {
        dbs: {
          pm_db: {
            id: 'pm_db',
            page: 'pm_host',
            title: '弹窗边距库',
            columns: [{ id: 'title', name: '标题', type: 'title', width: 200, options: [] }],
            order: ['pm_norm', 'pm_show', 'pm_nl'],
            seq: 3,
            templates: [],
          },
        },
        pages: {
          pm_host: {
            id: 'pm_host',
            title: '宿主页',
            parent: null,
            database: true,
            props: {},
            created: now,
            updated: now,
            blocks: [{
              id: 'pm_dbb',
              type: 'database',
              db: 'pm_db',
              html: '',
              views: [{ id: 'v1', name: '画廊', layout: 'gallery', preview: 'content', cardSize: 'medium', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} }],
            }],
          },
          pm_norm: { id: 'pm_norm', title: '普通记录', parent: 'pm_host', db: 'pm_db', num: 1, props: {}, created: now, updated: now, blocks: [{ id: 'pnb0', type: 'text', html: '正文' }] },
          pm_show: { id: 'pm_show', title: '展示记录', parent: 'pm_host', db: 'pm_db', num: 2, showcase: true, props: {}, created: now, updated: now, blocks: [{ id: 'psb0', type: 'text', html: '展示正文' }] },
          pm_nl: { id: 'pm_nl', title: '导入记录', parent: 'pm_host', db: 'pm_db', num: 3, notionLayout: true, props: {}, created: now, updated: now, blocks: [{ id: 'pnl0', type: 'text', html: '导入正文' }] },
        },
      },
    })
    assert.equal(seed.status, 200)

    const page = await openPage(browser, base, cookie)
    const errors = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await page.goto(base + '/#/pm_host')
      await page.locator('#scroll .record-card[data-row="pm_norm"]').waitFor()

      const measurePeek = (id) => page.evaluate(docId => {
        const pc = document.querySelector(`#peek .doc[data-doc="${docId}"] > .page-content`)
        const cs = getComputedStyle(pc)
        return { ml: Math.round(parseFloat(cs.marginLeft)), w: Math.round(pc.getBoundingClientRect().width) }
      }, id)

      // A side panel must never get narrower when full width is enabled.
      await page.locator('#scroll .record-card[data-row="pm_norm"]').click()
      await page.locator('#peek .doc[data-doc="pm_norm"]').waitFor()
      for (const width of [688, 780]) {
        await page.evaluate(w => document.querySelector('#peek .peek-panel').style.setProperty('--peek', w + 'px'), width)
        await delay(50)
        const norm = await measurePeek('pm_norm')
        await toggleFullWidth(page)
        const full = await measurePeek('pm_norm')
        await toggleFullWidth(page)
        assert.ok(full.w >= norm.w, `side-peek ${width}px shrank on full width: ${norm.w} -> ${full.w}`)
        assert.equal(full.ml, 48, `side-peek ${width}px full margin expected 48px, got ${full.ml}px`)
      }
      await page.evaluate(() => document.querySelector('#peek .peek-panel').style.removeProperty('--peek'))
      await toggleFullWidth(page)
      await page.setViewportSize({ width: 650, height: 800 })
      assert.equal((await measurePeek('pm_norm')).ml, 26)
      await page.setViewportSize({ width: 1376, height: 900 })
      await page.keyboard.press('Escape')
      await delay(100)

      // 2) Center-peek showcase record (960px) must actually widen when Full width is toggled ON
      await page.locator('#scroll .record-card[data-row="pm_show"]').click()
      await page.locator('#peek .doc[data-doc="pm_show"]').waitFor()
      await page.locator('#peek .peek-mode').click()
      await delay(100)
      await page.setViewportSize({ width: 760, height: 850 })
      const narrow = await measurePeek('pm_show')
      await toggleFullWidth(page)
      assert.ok((await measurePeek('pm_show')).w >= narrow.w)
      await toggleFullWidth(page)
      await page.setViewportSize({ width: 1376, height: 900 })
      const showNorm = await measurePeek('pm_show')
      await toggleFullWidth(page)
      const showFull = await measurePeek('pm_show')
      await toggleFullWidth(page)
      assert.ok(showFull.w > showNorm.w + 80, `center-peek showcase full width should widen: ${showNorm.w} -> ${showFull.w}`)
      await page.keyboard.press('Escape')
      await delay(100)

      // 3) Center-peek notion-layout record (940px) must widen on Full width, and stay 26px on mobile
      await page.locator('#scroll .record-card[data-row="pm_nl"]').click()
      await page.locator('#peek .doc[data-doc="pm_nl"]').waitFor()
      if ((await page.locator('#peek .peek-overlay.center').count()) === 0) {
        await page.locator('#peek .peek-mode').click()
      }
      const nlNorm = await measurePeek('pm_nl')
      await toggleFullWidth(page)
      const nlFull = await measurePeek('pm_nl')
      assert.ok(nlFull.w > nlNorm.w + 100, `center-peek notion-layout full width should widen: ${nlNorm.w} -> ${nlFull.w}`)
      await page.setViewportSize({ width: 390, height: 844 })
      await delay(80)
      const nlMobileFull = await measurePeek('pm_nl')
      assert.equal(nlMobileFull.ml, 26, `mobile notion-layout peek full margin expected 26px, got ${nlMobileFull.ml}px`)

      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
})
