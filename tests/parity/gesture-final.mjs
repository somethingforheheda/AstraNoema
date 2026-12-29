// Release can carry a later position than the last rendered move. Use the
// Chromium input API for trusted down/move/up events with distinct positions.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resizePair } from '../../public/page-layout.js'
import { withWorkspace, waitForEditor } from './browser.mjs'
import { note, saved, setup, soon, text } from './collab-fixture.mjs'

const lane = (id, side, inner) => ({
  ...text(id, id + ' 分栏'),
  columns: 'outer', side, columnWidths: [60, 40],
  ...(inner == null ? {} : { columnPath: [{ id: 'inner', side: inner, widths: [1, 1] }] }),
})
const layout = id => ({ ...note(id, [
  lane('l', 0, 0), lane('r', 0, 1), lane('tail', 1),
  { type: 'table', id: 'sheet', header: false, first: false, widths: [150, 150], html: '', cells: [['北', '南'], ['春', '秋']] },
  text('east', '东边'), text('west', '西边'), text('center', '中心'),
]), full: true })
const inner = '.columns[data-level="1"] .lane-divider'
const outer = '.columns[data-level="0"] > .column > .lane-divider'

async function start(p, selector, dx) {
  const handle = p.locator(selector).first()
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2)
  const span = await handle.evaluate(el => {
    el.addEventListener('pointerdown', event => { el.dataset.testPointer = event.pointerId }, { once: true })
    const grid = el.closest('.columns')
    return grid && Array.from(grid.children).reduce((sum, n) => sum + n.getBoundingClientRect().width, 0)
  })
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y, { steps: 2 })
  assert.ok(await handle.getAttribute('data-test-pointer'))
  return { span, handle, x, y }
}
async function up(p, { x, y }, dx = 0) {
  const session = await p.context().newCDPSession(p)
  try {
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: x + dx, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse',
    })
  } finally {
    await session.detach()
    await p.mouse.up()
  }
  assert.equal(await p.locator('body.resizing,.lane-divider.dragging,.move-preview,.motion-drag').count(), 0)
}
const blocks = async (admin, id) => (await admin('sync')).doc.pages[id].blocks

test('nested dividers, plain tables and sidebar commit the release position once and roll back cancellation', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [layout('resize')])
    const p = await open('resize', true)
    try {
      const initial = await start(p, inner, 66)
      const narrow = resizePair([1, 1], 0, -38 / initial.span)
      await Promise.all([saved(p), up(p, initial, -38)])
      const next = await start(p, outer, 60)
      const wide = resizePair([60, 40], 0, -41 / next.span)
      await Promise.all([saved(p), up(p, next, -41)])
      const table = await start(p, '.simple-resize', 59)
      await Promise.all([saved(p), up(p, table, -27)])
      const rows = await blocks(admin, 'resize')
      assert.deepEqual(rows[0].columnPath[0].widths, narrow)
      assert.deepEqual(rows[0].columnWidths, wide)
      assert.deepEqual(rows[3].widths, [123, 150])
      const width = async () => (await p.locator('#sidebar').boundingBox()).width
      const original = await width()
      const commits = []
      p.on('request', r => { if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') commits.push(r) })
      for (const [selector, cancel] of [[inner, 'blur'], [outer, 'escape'], ['.simple-resize', 'cancel'],
        ['.sidebar-resize', 'escape'], ['.sidebar-resize', 'cancel'], [inner, 'stay']]) {
        const at = await start(p, selector, 43)
        if (cancel === 'escape') await p.keyboard.press('Escape')
        if (cancel === 'blur') await p.evaluate(() => window.dispatchEvent(new Event('blur')))
        if (cancel === 'cancel') await at.handle.evaluate(el =>
          el.dispatchEvent(new PointerEvent('pointercancel', { pointerId: Number(el.dataset.testPointer), bubbles: true })))
        await up(p, at, cancel === 'stay' ? 0 : 32)
        assert.equal(await width(), original)
      }
      const side = await start(p, '.sidebar-resize', 31)
      await up(p, side, -11)
      await p.reload()
      await waitForEditor(p, 'resize')
      assert.equal(await width(), original - 11)
      assert.deepEqual(await blocks(admin, 'resize'), rows)
      assert.equal(commits.length, 0)
    } finally { await p.context().close() }
  }))

test('a partial drag cannot commit after the page or the editor role changes', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open, grant } = await setup(base, browser)
    await seed(admin, [layout('resize'), note('away')])
    await grant('resize', 4)
    await grant('away', 4)
    const p = await open('resize')
    const rows = await blocks(admin, 'resize')
    try {
      const first = await start(p, inner, 44)
      await p.evaluate(() => { location.hash = '#/away' })
      await waitForEditor(p, 'away')
      await up(p, first, 40)
      await p.evaluate(() => { location.hash = '#/resize' })
      await waitForEditor(p, 'resize')
      const second = await start(p, outer, -30)
      await grant('resize', 1)
      await soon(async () => await p.locator(outer).count() === 0, 'the reader no longer has a drag handle')
      await up(p, second, -45)
      assert.deepEqual(await blocks(admin, 'resize'), rows)
      assert.equal(await p.locator('.bl-conflict').count(), 0)
    } finally { await p.context().close() }
  }))

// The gap between rows is a drop target only for the duration of a drag.
async function checkDragGap(p, from) {
  const states = await p.locator('#scroll [data-bid="' + from + '"] .grip').evaluate(async grip => {
    const last = grip.closest('.blocks').lastElementChild
    const gap = () => getComputedStyle(last, '::before').content
    const dataTransfer = new DataTransfer()
    const send = event => grip.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer }))
    const before = gap()
    send('dragstart')
    await new Promise(resolve => requestAnimationFrame(resolve))
    const active = gap()
    send('dragend')
    return [before, active, gap()]
  })
  assert.deepEqual(states, ['none', '""', 'none'])
}

// Synthetic drag events let a single gesture hover the top edge then release
// at the opposite edge without a second dragover in between.
async function drop(p, from, to, mode) {
  const row = id => p.locator('#scroll [data-bid="' + id + '"]')
  await row(to).evaluate(el => el.scrollIntoView({ block: 'center' }))
  await p.evaluate(({ from, to, mode }) => {
    const start = document.querySelector('#scroll [data-bid="' + from + '"] .grip')
    const end = document.querySelector('#scroll [data-bid="' + to + '"]')
    const r = end.getBoundingClientRect(), dt = new DataTransfer()
    const cx = Math.round(r.x + r.width / 2), top = r.top + 2, bottom = r.bottom - 2
    if (mode.startsWith('touch')) {
      const send = (type, y) => start.dispatchEvent(new PointerEvent(type, {
        isPrimary: true, pointerType: 'touch', pointerId: 17, bubbles: true, clientX: cx, clientY: y,
      }))
      send('pointerdown', top + 150)
      send('pointermove', top)
      if (mode === 'touchEscape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      send('pointerup', bottom)
    } else {
      const emit = (type, node, x, y) => node.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y,
      }))
      emit('dragstart', start, cx, top + 150)
      emit('dragover', end, cx, top)
      if (mode === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      emit('drop', end, mode === 'side' ? r.right - 3 : cx, bottom)
      emit('dragend', start, cx, bottom)
    }
  }, { from, to, mode })
  assert.equal(await p.locator('.drop-before,.drop-after,.drop-left,.drop-right,.move-preview,.drag-source').count(), 0)
}

test('drop uses the latest edge and preserves nested lanes, touch cancellation and block history', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const long = note('long', Array.from({ length: 2048 }, (_, i) => text('b' + i, '星念写作日记。'.repeat(5) + i)))
    await seed(admin, [layout('layout'), long])
    const p = await open('layout', true)
    try {
      await checkDragGap(p, 'l')
      await drop(p, 'center', 'east', 'escape')
      await drop(p, 'center', 'east', 'touchEscape')
      await Promise.all([saved(p), drop(p, 'center', 'l', 'nested')])
      let rows = await blocks(admin, 'layout')
      assert.deepEqual(rows.map(b => b.id), ['l', 'center', 'r', 'tail', 'sheet', 'east', 'west'])
      assert.deepEqual(rows[1].columnPath, rows[0].columnPath)
      assert.deepEqual(rows[1].columnWidths, [60, 40])
      await Promise.all([saved(p), drop(p, 'west', 'east', 'side')])
      rows = await blocks(admin, 'layout')
      assert.equal(rows[5].side, 0)
      assert.equal(rows[6].side, 1)
      assert.equal(rows[5].columns, rows[6].columns)
      await p.evaluate(() => { location.hash = '#/long' })
      await waitForEditor(p, 'long')
      await checkDragGap(p, 'b0')
      await Promise.all([saved(p), drop(p, 'b0', 'b2047', 'end')])
      assert.equal((await blocks(admin, 'long')).at(-1).id, 'b0')
      await Promise.all([saved(p), drop(p, 'b0', 'b1', 'touch')])
      assert.deepEqual((await blocks(admin, 'long')).slice(0, 3).map(b => b.id), ['b1', 'b0', 'b2'])
      await p.locator('#scroll .page-title').focus()
      await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+z')])
      assert.equal((await blocks(admin, 'long')).at(-1).id, 'b0')
      await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+Shift+z')])
      assert.deepEqual((await blocks(admin, 'long')).slice(0, 3).map(b => b.id), ['b1', 'b0', 'b2'])
    } finally { await p.context().close() }
  }))

test('a nested marquee uses the release rectangle without selecting the adjacent outer lane', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [layout('nested')])
    const p = await open('nested', true)
    try {
      const coords = async id => {
        const box = await p.locator('#scroll [data-bid="' + id + '"] .rich').boundingBox()
        return { x: Math.round(box.x + 10), y: Math.round(box.y + box.height / 2) }
      }
      const picked = async () => p.locator('#scroll .block-picked').evaluateAll(els => els.map(el => el.dataset.bid))
      const left = await coords('l'), right = await coords('r'), other = await coords('tail')
      const drag = async () => {
        await p.mouse.move(left.x, left.y)
        await p.mouse.down()
        await p.mouse.move(other.x, other.y + 4, { steps: 4 })
        await p.locator('.block-marquee').waitFor()
      }
      await drag()
      await p.keyboard.press('Escape')
      await p.mouse.up()
      assert.deepEqual(await picked(), [])
      await drag()
      await up(p, { x: right.x, y: right.y + 6 })
      assert.deepEqual(await picked(), ['l', 'r'])
      assert.equal(await p.locator('.block-marquee,.block-sweeping').count(), 0)
    } finally { await p.context().close() }
  }))
