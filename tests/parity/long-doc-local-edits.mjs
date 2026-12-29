// Verify local DOM patching, 'page' scope, boundary handling and CSS recalc
// bounds across 2,048-block long pages, short pages, 119->120 transitions,
// column-adjacent edits, small-range deletes, drag-and-drop, marquee and side panes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function seedPages(base, headers, pages) {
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
      versions: { pages: {}, dbs: {} },
      delta: { pages },
      request: randomUUID(),
    }),
  })
  assert.equal(res.status, 200)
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

async function waitSaved(page, check, why) {
  const deadline = Date.now() + 8000
  while (!(await check())) {
    assert.ok(Date.now() < deadline, why)
    await delay(50)
  }
}

async function pastePlain(page, bid, text) {
  const field = page.locator(`#scroll .block[data-bid="${bid}"] .rich`)
  await field.evaluate((el, content) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    el.focus({ preventScroll: true })
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
    const dt = new DataTransfer()
    dt.setData('text/plain', content)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
}

async function marqueeBetween(page, startBid, endBid) {
  const startLoc = page.locator(`#scroll .block[data-bid="${startBid}"]`)
  const endLoc = page.locator(`#scroll .block[data-bid="${endBid}"]`)
  await startLoc.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await page.evaluate(() => {
    const s = document.querySelector('#scroll')
    if (s) s.scrollTop = Math.max(0, s.scrollTop - 40)
  })
  const b1 = await startLoc.boundingBox()
  const b2 = await endLoc.boundingBox()
  assert.ok(b1 && b2, 'marquee targets must be visible')
  assert.ok(b1.y >= 48 && b2.y + b2.height <= 900, `marquee targets out of viewport: startY=${b1.y}, endBottom=${b2.y + b2.height}`)
  await page.mouse.move(b1.x - 56, b1.y + 4)
  await page.mouse.down()
  await page.mouse.move(b2.x + 80, b2.y + b2.height - 4, { steps: 6 })
  await page.mouse.up()
}

test('2,048-block long document patches paste, type conversion, keyboard move, drag and 25-block delete locally', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const blocks = [
      { id: 'toc0', type: 'toc', html: '' },
      { id: 'keep_ref', type: 'text', html: '保持节点引用不变' },
      { id: 'h_first', type: 'h2', html: '初始章节' },
      { id: 'paste_slot', type: 'text', html: '粘贴前缀' },
      { id: 'conv_a', type: 'text', html: '转换段落甲' },
      { id: 'conv_b', type: 'text', html: '转换段落乙' },
      { id: 'move_a', type: 'text', html: '上移目标甲' },
      { id: 'move_b', type: 'text', html: '上移目标乙' },
      { id: 'num_1', type: 'number', html: '有序一' },
      { id: 'num_2', type: 'number', html: '有序二' },
      { id: 'drag_src', type: 'text', html: '同页拖拽源块' },
      { id: 'drag_dst', type: 'text', html: '同页拖拽锚点' },
      ...Array.from({ length: 25 }, (_, i) => ({ id: 'del_' + i, type: 'text', html: '待删小块 ' + i })),
      ...Array.from({ length: 2012 }, (_, i) => ({
        id: 'pad_' + i,
        type: i % 64 === 0 ? 'h2' : 'text',
        html: i % 64 === 0 ? '节 ' + i : '长文正文段落 ' + i,
      })),
    ]
    await seedPages(base, authenticated, {
      long2048: { id: 'long2048', title: '长文局部更新验证', parent: null, blocks, props: {}, created: now, updated: now },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('**/*', r => new URL(r.request().url()).origin === base ? r.continue() : r.abort())
    try {
      await page.goto(base + '/#/long2048')
      await waitForEditor(page, 'long2048')
      await page.evaluate(() => {
        window.__keepRef = document.querySelector('#scroll .block[data-bid="keep_ref"]')
      })
      const stillSameRef = () => page.evaluate(() => window.__keepRef === document.querySelector('#scroll .block[data-bid="keep_ref"]'))

      // 1) Multi-block ordinary paste (4 lines -> 3 new blocks inserted locally)
      await pastePlain(page, 'paste_slot', '追加\n粘贴二\n粘贴三\n粘贴四')
      assert.equal(await stillSameRef(), true, 'multi-block plain paste must patch locally on 2,048-block page')
      assert.equal(await page.locator('#scroll .block[data-bid="paste_slot"] .rich').textContent(), '粘贴前缀追加')
      await page.keyboard.press('ControlOrMeta+z')
      assert.equal(await stillSameRef(), true, 'undo multi-block paste must replay locally')
      assert.equal(await page.locator('#scroll .block[data-bid="paste_slot"] .rich').textContent(), '粘贴前缀')
      await page.keyboard.press('ControlOrMeta+Shift+z')
      assert.equal(await stillSameRef(), true, 'redo multi-block paste must replay locally')

      // 2) Single-block type conversion (Cmd+Alt+2 -> h2) updates TOC locally + Undo
      const convA = page.locator('#scroll .block[data-bid="conv_a"] .rich')
      await convA.click()
      await page.keyboard.press('ControlOrMeta+Alt+Digit2')
      assert.equal(await stillSameRef(), true, 'asType to h2 must patch locally')
      assert.equal(await page.locator('#scroll .block[data-bid="conv_a"].b-h2').count(), 1)
      assert.ok((await page.locator('#scroll .toc').textContent()).includes('转换段落甲'), 'TOC must include converted heading')

      // 3) Multi-block type conversion (marquee conv_a..conv_b -> todo via keyboard Ctrl+Alt+4)
      await marqueeBetween(page, 'conv_a', 'conv_b')
      assert.equal(await page.evaluate(() => getSelection()?.isCollapsed ?? true), true, 'marquee must not leave stray text selection')
      await page.keyboard.press('Control+Alt+Digit4')
      assert.equal(await stillSameRef(), true, 'turnBlocksType to todo must patch locally')
      assert.equal(await page.locator('#scroll .block[data-bid="conv_a"].b-todo input.tick').count(), 1)
      assert.equal(await page.locator('#scroll .block[data-bid="conv_b"].b-todo input.tick').count(), 1)
      assert.ok(!(await page.locator('#scroll .toc').textContent()).includes('转换段落甲'), 'TOC must remove heading converted to todo')

      // 4) Keyboard move up/down (Cmd+Shift+ArrowDown on move_a -> swaps with move_b locally)
      const moveA = page.locator('#scroll .block[data-bid="move_a"] .rich')
      await moveA.click()
      await page.keyboard.press('ControlOrMeta+Shift+ArrowDown')
      assert.equal(await stillSameRef(), true, 'Cmd+Shift+ArrowDown must patch locally')
      const orderAfterMove = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('#scroll .blocks > .block[data-bid]')].map(el => el.dataset.bid)
        return [ids.indexOf('move_b'), ids.indexOf('move_a')]
      })
      assert.ok(orderAfterMove[0] < orderAfterMove[1], 'move_a should now sit below move_b')
      await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
      assert.equal(await stillSameRef(), true, 'Cmd+Shift+ArrowUp must patch locally')

      // 5) Same-page drag-and-drop (drag drag_src before num_2 -> splits numbered list & relabels locally!)
      const dragRes = await page.evaluate(() => {
        const src = document.querySelector('#scroll .block[data-bid="drag_src"]')
        const grip = src.querySelector('.grip')
        const dst = document.querySelector('#scroll .block[data-bid="num_2"]')
        const r = dst.getBoundingClientRect()
        const dt = new DataTransfer()
        grip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 80, clientY: r.top + 3 }))
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 80, clientY: r.top + 3 }))
        grip.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }))
        return {
          num1: document.querySelector('#scroll .block[data-bid="num_1"] .number-marker')?.textContent,
          num2: document.querySelector('#scroll .block[data-bid="num_2"] .number-marker')?.textContent,
        }
      })
      assert.equal(await stillSameRef(), true, 'same-page drag-and-drop must patch locally')
      assert.equal(dragRes.num1, '1.')
      assert.equal(dragRes.num2, '1.', 'dropping text block before num_2 must relabel num_2 to 1.')

      // 6) Small-range 25-block delete (marquee del_0..del_24 -> Backspace -> Undo locally!)
      await marqueeBetween(page, 'del_0', 'del_24')
      await page.keyboard.press('Backspace')
      assert.equal(await stillSameRef(), true, 'deleting 25 contiguous blocks must patch locally')
      assert.equal(await page.locator('#scroll .block[data-bid="del_0"]').count(), 0)
      assert.equal(await page.locator('#scroll .block[data-bid="del_24"]').count(), 0)
      await page.keyboard.press('ControlOrMeta+z')
      assert.equal(await stillSameRef(), true, 'undoing 25-block delete must replay locally')
      assert.equal(await page.locator('#scroll .block[data-bid="del_0"]').count(), 1)
      assert.equal(await page.locator('#scroll .block[data-bid="del_24"]').count(), 1)

      // Persist check across reload
      await waitSaved(page, async () => {
        const d = (await syncDoc(base, authenticated)).doc.pages.long2048
        return d.blocks.some(b => b.id === 'conv_a' && b.type === 'todo') &&
          d.blocks.some(b => b.id === 'paste_slot' && b.html === '粘贴前缀追加')
      }, 'local edits did not commit to server')
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForEditor(page, 'long2048')
      assert.equal(await page.locator('#scroll .block[data-bid="conv_a"].b-todo').count(), 1)
      assert.equal(await page.locator('#scroll .block[data-bid="num_2"] .number-marker').textContent(), '1.')
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))

test('short pages (<120), 119->120->119 boundary, and blocks adjacent to columns patch locally', { timeout: 45000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const shortBlocks = [
      { id: 's_keep', type: 'text', html: '短页锚点' },
      { id: 's_edit', type: 'text', html: '短页编辑行' },
      { id: 's_before_col', type: 'text', html: '分栏前段落' },
      { id: 'c_left', type: 'text', html: '左栏内容', columns: 'grp1', side: 0, columnWidths: [1, 1] },
      { id: 'c_right', type: 'text', html: '右栏内容', columns: 'grp1', side: 1, columnWidths: [1, 1] },
      { id: 's_after_col', type: 'text', html: '分栏后段落' },
    ]
    const boundaryBlocks = Array.from({ length: 119 }, (_, i) => ({
      id: 'b_' + i,
      type: 'text',
      html: '边界段 ' + i,
    }))
    await seedPages(base, authenticated, {
      short_pg: { id: 'short_pg', title: '短页与分栏邻接', parent: null, blocks: shortBlocks, props: {}, created: now, updated: now },
      bound_pg: { id: 'bound_pg', title: '119到120边界', parent: null, blocks: boundaryBlocks, props: {}, created: now, updated: now },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('**/*', r => new URL(r.request().url()).origin === base ? r.continue() : r.abort())
    try {
      // A) Short page + adjacent-to-columns local patching
      await page.goto(base + '/#/short_pg')
      await waitForEditor(page, 'short_pg')
      await page.evaluate(() => {
        window.__sKeep = document.querySelector('#scroll .block[data-bid="s_keep"]')
        window.__colGrid = document.querySelector('#scroll .columns[data-level="0"]')
      })
      const intact = () => page.evaluate(() => ({
        keep: window.__sKeep === document.querySelector('#scroll .block[data-bid="s_keep"]'),
        grid: window.__colGrid === document.querySelector('#scroll .columns[data-level="0"]'),
      }))

      // Split & undo on block right BEFORE .columns (after?.columns!)
      const beforeCol = page.locator('#scroll .block[data-bid="s_before_col"] .rich')
      await beforeCol.click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.keyboard.insertText('紧邻分栏新段')
      assert.deepEqual(await intact(), { keep: true, grid: true }, 'Enter right before .columns must keep column grid & sibling DOM intact')

      // Convert s_before_col to h2 right before .columns
      await beforeCol.click()
      await page.keyboard.press('ControlOrMeta+Alt+Digit2')
      assert.deepEqual(await intact(), { keep: true, grid: true }, 'converting block right before .columns must keep column grid intact')

      // Paste multi-block on short page
      await pastePlain(page, 's_edit', 'A\n短页粘贴段')
      assert.deepEqual(await intact(), { keep: true, grid: true }, 'multi-block paste on short page must patch locally')

      // Delete s_edit on short page + Undo
      await marqueeBetween(page, 's_edit', 's_edit')
      await page.keyboard.press('Backspace')
      assert.deepEqual(await intact(), { keep: true, grid: true }, 'delete on short page must patch locally')
      await page.keyboard.press('ControlOrMeta+z')
      assert.deepEqual(await intact(), { keep: true, grid: true }, 'undo delete on short page must replay locally')

      // B) 119 -> 120 -> 119 boundary with .long-prose toggle and zero full re-render
      await page.goto(base + '/#/bound_pg')
      await waitForEditor(page, 'bound_pg')
      assert.equal(await page.locator('#scroll .blocks.long-prose').count(), 0, '119 blocks must not have long-prose')
      await page.evaluate(() => {
        window.__bKeep = document.querySelector('#scroll .block[data-bid="b_0"]')
      })
      const b118 = page.locator('#scroll .block[data-bid="b_118"] .rich')
      await b118.scrollIntoViewIfNeeded()
      await b118.click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      assert.equal(await page.evaluate(() => window.__bKeep === document.querySelector('#scroll .block[data-bid="b_0"]')), true,
        '119->120 Enter must patch locally without full re-render')
      assert.equal(await page.locator('#scroll .blocks.long-prose').count(), 1, '120 blocks must enable long-prose')
      await page.keyboard.press('ControlOrMeta+z')
      assert.equal(await page.evaluate(() => window.__bKeep === document.querySelector('#scroll .block[data-bid="b_0"]')), true,
        '120->119 Undo must replay locally without full re-render')
      assert.equal(await page.locator('#scroll .blocks.long-prose').count(), 0, '119 blocks after undo must remove long-prose')
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))

test('2,049-block marquee, drag hit areas and comment pane retain layout and report style recalculation', { timeout: 45000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const blocks = Array.from({ length: 2049 }, (_, i) => ({
      id: 'p_' + i,
      type: i % 32 === 0 ? 'h2' : 'text',
      html: i % 32 === 0 ? '章节 ' + i : '午后的河岸落下第一场雨，窗外的行人停下脚步。' + i,
    }))
    await seedPages(base, authenticated, {
      perf_pg: { id: 'perf_pg', title: '长文样式性能验证', parent: null, blocks, props: {}, created: now, updated: now },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('**/*', r => new URL(r.request().url()).origin === base ? r.continue() : r.abort())
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const snap = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
    const measureRecalc = async (fn) => {
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      const a = await snap()
      await fn()
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      const b = await snap()
      return +((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000).toFixed(1)
    }

    try {
      await page.goto(base + '/#/perf_pg')
      await waitForEditor(page, 'perf_pg')

      // 1) Marquee selection RecalcStyle (was 289.7 ms before fix)
      const marqueeRecalc = await measureRecalc(() => marqueeBetween(page, 'p_2', 'p_11'))
      assert.equal(await page.locator('.block-marquee').count(), 0)
      assert.ok(await page.locator('#scroll .block-picked').count() >= 2)
      await page.keyboard.press('Escape')

      // 2) Drag-and-drop RecalcStyle (was 195 ms before fix) + ::before drag gap active during drag
      const dragRecalc = await measureRecalc(() => page.evaluate(async () => {
        const src = document.querySelector('#scroll .block[data-bid="p_3"]')
        const grip = src.querySelector('.grip')
        const dst = document.querySelector('#scroll .block[data-bid="p_6"]')
        const r = dst.getBoundingClientRect()
        const dt = new DataTransfer()
        grip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (!src.closest('.blocks.bl-dragging') || getComputedStyle(dst, '::before').content === 'none')
          throw Error('drag hit area missing')
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 80, clientY: r.top + 3 }))
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 80, clientY: r.top + 3 }))
        grip.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }))
      }))
      assert.equal(await page.locator('#scroll .blocks.bl-dragging').count(), 0)
      assert.equal(await page.locator('#scroll [data-bid="p_3"] + [data-bid="p_6"]').count(), 1)

      // 3) Comment side-pane open RecalcStyle (was 150.9–162.7 ms before fix) & layout margin intact
      const paneRecalc = await measureRecalc(async () => {
        await page.locator('#bar button[aria-label*="评论"], #bar button[data-tip*="评论"], #bar button[title*="评论"], #bar .bl-comments-btn').first().click()
        await page.locator('#workspace .bl-pane').first().waitFor({ state: 'visible' })
      })
      const marginLeft = await page.evaluate(() => getComputedStyle(document.querySelector('#scroll .page-content')).marginLeft)
      assert.equal(marginLeft, '56px', 'page-content margin-inline must still narrow to 56px below 820px')
      // Check behavior on every runner. Enforce time budgets on an isolated host.
      console.info('2,049-block RecalcStyle ms', { marqueeRecalc, dragRecalc, paneRecalc })
      if (process.env.BOUNDLESS_CHECK_EDITOR_TIMING === '1') {
        assert.ok(marqueeRecalc < 40)
        assert.ok(dragRecalc < 65)
        assert.ok(paneRecalc < 70)
      }
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))

test('a long first paragraph keeps its editor through return and join, and an empty note keeps its starter', { timeout: 40000 },
  () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const long = '分段前保留富文本。'.repeat(2300) + '<b>末尾</b>'
    const note = (id, html) => ({ id, title: id, parent: null, created: now, updated: now,
      props: {}, blocks: [{ id: id + '_first', html, type: 'text' }] })
    await seedPages(base, authenticated, { long: note('long', long), blank: note('blank', '') })
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(5000)
    try {
      await page.goto(base + '/#/long')
      await waitForEditor(page, 'long')
      const rich = page.locator('#scroll .blocks .b-text .rich')
      await rich.evaluate(el => {
        window.originalField = el
        el.focus()
        const r = new Range()
        r.selectNodeContents(el)
        r.collapse(false)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(r)
      })
      await page.keyboard.press('Enter')
      assert.equal(await rich.count(), 2)
      assert.equal(await rich.first().evaluate(el => el === window.originalField && !el.classList.contains('first')), true)
      assert.equal(await rich.last().evaluate(el => el === document.activeElement), true)
      await page.keyboard.press('Backspace')
      assert.equal(await rich.count(), 1)
      assert.equal(await rich.first().evaluate(el => el === window.originalField && el.classList.contains('first')), true)
      assert.equal(await rich.first().innerHTML(), long)
      await page.goto(base + '/#/blank')
      await waitForEditor(page, 'blank')
      const starter = page.locator('#scroll .starter')
      await starter.waitFor()
      await rich.first().click()
      await page.keyboard.press('Enter')
      assert.equal(await rich.count(), 2)
      assert.equal(await starter.isVisible(), false)
      await page.keyboard.press('Backspace')
      assert.equal(await rich.count(), 1)
      await starter.waitFor()
      await page.keyboard.insertText('写好一段')
      assert.equal(await starter.isVisible(), false)
      await rich.first().evaluate(el => {
        getSelection().collapse(el.firstChild, 0)
        const data = new DataTransfer()
        data.setData('application/x-boundless-blocks', JSON.stringify({ v: 1, blocks: [
          { id: 'old1', type: 'text', html: '第一段' }, { id: 'old2', type: 'text', html: '第二段' },
        ] }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      })
      assert.deepEqual(await rich.allTextContents(), ['第一段', '第二段', '写好一段'])
      assert.equal(await rich.last().evaluate(el => document.activeElement === el && getSelection().anchorOffset === 0), true)
      await waitSaved(page, async () => (await syncDoc(base, authenticated)).doc.pages.blank.blocks.length === 3, 'missing paste')
      await page.reload()
      await waitForEditor(page, 'blank')
      assert.deepEqual(await rich.allTextContents(), ['第一段', '第二段', '写好一段'])
      assert.equal(await starter.isVisible(), false)
    } finally { await page.context().close() }
  }))

test('duplicating a child still persists the new page as well as the parent block', { timeout: 35000 },
  () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const note = { parent: null, created: now, updated: now, props: {} }
    await seedPages(base, authenticated, {
      book: { ...note, id: 'book', title: '项目', blocks: [
        { id: 'part', type: 'page', page: 'chapter', html: '' },
        { id: 'body', type: 'text', html: '结尾' },
      ] },
      chapter: { ...note, id: 'chapter', title: '章节', parent: 'book',
        blocks: [{ id: 'paragraph', type: 'text', html: '章节内容' }] },
    })
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(6000)
    try {
      await page.goto(base + '/#/book')
      await waitForEditor(page, 'book')
      const source = page.locator('#scroll [data-bid="part"]')
      await source.hover()
      await source.locator('.grip').click()
      await page.locator('#pop .item', { hasText: '创建副本' }).first().click()
      await waitSaved(page, async () => {
        const { doc } = await syncDoc(base, authenticated)
        const copy = doc.pages.book.blocks.find(b => b.type === 'page' && b.page !== 'chapter')
        return copy && doc.pages[copy.page]?.parent === 'book' && doc.pages[copy.page].blocks[0].html === '章节内容'
      }, 'duplicating a page must include the whole change')
      await page.reload()
      await waitForEditor(page, 'book')
      assert.equal(await page.locator('#scroll .b-page').count(), 2)
    } finally { await page.context().close() }
  }))
