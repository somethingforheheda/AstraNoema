// Synthetic long-page edits on the disposable Rust lab. Set CHROME_PATH to
// a dedicated headless shell and BOUNDLESS_TEAM_BIN to the local executable.
// Use --legacy only to collect a baseline without requiring retained DOM.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { withWorkspace, newOwner, openPage, waitForEditor } from '../tests/parity/browser.mjs'

const profiles = ['plain', 'many', 'deep', 'nesting', 'columns', 'database', 'lane']
const PAGES = process.env.BOUNDLESS_BENCH_PAGES?.split(',') || profiles
const ROUNDS = Number(process.env.BOUNDLESS_BENCH_ROUNDS || 3)
const width = Number(process.env.BOUNDLESS_BENCH_WIDTH || 1376)
const n = Number(process.env.BOUNDLESS_BENCH_BLOCKS || 2048)
const legacy = process.argv.includes('--legacy')
assert.ok(PAGES.every((id) => profiles.includes(id)))
assert.ok(Number.isInteger(n) && n >= 160 && n <= 8192)
assert.ok(Number.isInteger(ROUNDS) && ROUNDS > 0 && ROUNDS <= 50)
assert.ok(process.env.BOUNDLESS_TEAM_BIN)
const now = Date.now()
const page = (id, title, blocks) => ({ id, title, parent: null, blocks, props: {}, created: now, updated: now })
const sample = '午后的河岸落下第一场雨，窗外的行人停下脚步。'.repeat(3)
const tail = '最末段甲乙丙丁'
const blocksFor = (id) => {
  const blocks = Array.from({ length: n }, (_, i) =>
    i % (id === 'many' ? 4 : 32) === 0
      ? { id: id + 'h' + i, type: 'h2', html: '第 ' + i + ' 节' }
      : { id: id + 't' + i, type: 'text', html: sample + i },
  )
  blocks[n - 1] = { id: id + 'last', type: 'text', html: tail }
  if (id === 'deep' || id === 'nesting') {
    const depths = [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 3, 2, 1, 0, 1, 2, 1, 0]
    for (const [i, depth] of depths.entries())
      blocks[n - 20 + i] = { id: id + 'li' + i, type: 'number', depth, html: '列表 ' + i }
    const at = n - (id === 'deep' ? 8 : 5)
    Object.assign(blocks[at], { id: id + 'last', html: tail })
  }
  if (id === 'columns' || id === 'lane') {
    const at = id === 'columns' ? 107 : n - 7
    for (let i = 0; i < 7; i++)
      Object.assign(blocks[at + i], { columns: 'sides', side: i < 4 ? 0 : 1, columnWidths: [3, 2] })
  }
  if (id === 'database') {
    const view = {
      id: 'current',
      name: '视图',
      layout: 'table',
      filters: [],
      sorts: [],
      hidden: [],
      wrap: {},
      widths: {},
      calc: {},
    }
    blocks[107] = { id: 'dbblock', type: 'database', db: 'db', html: '', views: [view] }
  }
  return blocks
}

await withWorkspace(async (base, browser) => {
  const { cookie, authenticated } = await newOwner(base)
  const call = async (action, fields = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...fields }),
    })
    const out = await r.json()
    if (!r.ok) throw Error(action + ' ' + JSON.stringify(out).slice(0, 230))
    return out
  }
  const pages = Object.fromEntries(PAGES.map((id) => [id, page(id, id, blocksFor(id))]))
  const dbs = {}
  if (pages.database) {
    dbs.db = {
      id: 'db',
      page: 'database',
      title: '样例库',
      order: ['row'],
      seq: 1,
      templates: [],
      columns: [{ id: 'title', type: 'title', name: '标题', width: 180, options: [] }],
    }
    pages.row = {
      ...page('row', '表内条目', [{ id: 'memo', type: 'text', html: '行' }]),
      db: 'db',
      parent: 'database',
      num: 1,
    }
  }
  const start = await call('sync')
  await call('commit', {
    since: start.rev,
    access: start.access,
    versions: { pages: {}, dbs: {} },
    delta: { pages, dbs },
    request: randomUUID(),
  })
  const p = await openPage(browser, base, cookie)
  p.setDefaultTimeout(12500)
  await p.setViewportSize({ width, height: 900 })
  await p.emulateMedia({ reducedMotion: 'reduce' })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.context().route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()))
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Performance.enable')
  const counters = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics')
    return Object.fromEntries(metrics.map((x) => [x.name, x.value]))
  }
  const focus = async (id) => {
    const field = p.locator('#scroll .block[data-bid="' + id + 'last"] .rich')
    await field.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      el.focus({ preventScroll: true })
      getSelection().collapse(el.firstChild, 4)
    })
    const box = await field.boundingBox()
    assert.ok(box && box.y >= 0 && box.y < 900, id + ' caret not visible')
  }
  const view = () =>
    p.evaluate(() =>
      Array.from(document.querySelectorAll('#scroll .blocks .block[data-bid]'))
        .slice(-26)
        .map((x) => [
          x.dataset.bid,
          x.querySelector('.number-marker')?.textContent || '',
          x.querySelector('.rich')?.textContent,
          x.style.getPropertyValue('--indent'),
        ]),
    )
  for (const id of PAGES) {
    const begin = Date.now()
    await p.goto(base + '/#/' + id)
    await waitForEditor(p, id)
    await p.evaluate(() => document.fonts.ready)
    await p
      .locator('#scroll .block[data-bid="' + id + 'last"] .rich')
      .first()
      .waitFor()
    if (id === 'database') await p.locator('.db-row[data-row="row"]').first().waitFor()
    console.log(JSON.stringify({ type: 'start', id, ms: Date.now() - begin, browser: browser.version() }))
    await delay(120)
    const before = await view()
    const initial = (await call('sync')).doc.pages[id].blocks
    for (let run = 0; run < ROUNDS; run++) {
      await focus(id)
      await delay(80)
      const keys = [
        ['split', 'Enter'],
        ['undo', 'ControlOrMeta+z'],
        ['redo', 'ControlOrMeta+Shift+z'],
        ['restore', 'ControlOrMeta+z'],
      ]
      if (!['deep', 'nesting'].includes(id))
        keys.push(
          ['split', 'Enter'],
          ['join', 'Backspace'],
          ['delete', 'Backspace'],
          ['undoDelete', 'ControlOrMeta+z'],
        )
      for (const [name, key] of keys) {
        if (name === 'delete') {
          await p.keyboard.press('Escape')
          await p.locator('.block-toolbar').waitFor()
        }
        const prior = await counters()
        await p.evaluate((id) => {
          const untouched =
            document.querySelector('#scroll .block[data-bid="' + id + 't100"]') ||
            document.querySelector('#scroll .block[data-bid]')
          const db = document.querySelector('#scroll .db-row[data-row="row"]')
          const cols = document.querySelector('#scroll .columns')
          window.result = new Promise((resolve) => {
            const down = (e) => {
              if (['Shift', 'Meta', 'Control'].includes(e.key)) return
              removeEventListener('keydown', down, true)
              const t = performance.now()
              requestAnimationFrame(() => {
                const frame = +(performance.now() - t).toFixed(1)
                requestAnimationFrame(() =>
                  resolve({
                    frame,
                    paint: +(performance.now() - t).toFixed(1),
                    retained: untouched.isConnected,
                    db: db?.isConnected,
                    columns: cols?.isConnected,
                    active: document.activeElement.closest('[data-bid]')?.dataset.bid,
                    caret: getSelection().focusOffset,
                  }),
                )
              })
            }
            addEventListener('keydown', down, true)
          })
        }, id)
        const ack = p.waitForResponse(
          (r) => r.url() === base + '/api/team' && r.request().postDataJSON()?.action === 'commit',
        )
        await p.keyboard.press(key)
        const result = await p.evaluate(() => window.result)
        const metrics = await counters()
        const r = await ack
        assert.equal(r.status(), 200, id + ' ' + name)
        const yjs = !!r.request().postDataJSON().yjs?.[id]
        if (!legacy) {
          assert.ok(result.retained && yjs, id + ' ' + name)
          if (id === 'database') assert.ok(result.db, name)
          if (id === 'columns') assert.ok(result.columns, name)
        }
        console.log(
          JSON.stringify({
            type: 'edit',
            run,
            id,
            name,
            ...result,
            yjs,
            bytes: r.request().postDataBuffer().length,
            style: +((metrics.RecalcStyleDuration - prior.RecalcStyleDuration) * 1000).toFixed(2),
            layout: +((metrics.LayoutDuration - prior.LayoutDuration) * 1000).toFixed(2),
          }),
        )
        const after = await view()
        if (name === 'delete') assert.deepEqual(after.slice(1), before.slice(0, -1), id + ' deleted tail')
        else if (name === 'undoDelete') assert.deepEqual(after, before, id + ' restored tail')
        else if (name === 'undo' || name === 'restore' || name === 'join') {
          assert.deepEqual(after, before, id + ' ' + name)
          assert.equal(result.active, id + 'last')
          assert.equal(result.caret, 4)
        } else {
          const i = after.findIndex((row) => row[0] === id + 'last')
          assert.equal(after[i][2], tail.slice(0, 4), id + ' left')
          assert.equal(after[i + 1][2], tail.slice(4), id + ' right')
          assert.equal(result.active, after[i + 1][0])
          assert.equal(result.caret, 0)
        }
      }
    }
    const after = (await call('sync')).doc.pages[id].blocks
    assert.deepEqual(after, initial, id + ' readback')
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ type: 'ok', count: PAGES.length, blocks: n, rounds: ROUNDS, width }))
})
