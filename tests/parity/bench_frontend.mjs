// Time to actual title visibility and 12 completed navigations. Network
// figures count decoded /api/team bodies only. Run against synthetic data.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

const args = process.argv.slice(2)
function getArg(name, def) {
  const idx = args.indexOf(name)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def
}

const TOTAL_PAGES = Number(getArg('--pages', '5000'))
const ROOT_PAGES = Number(getArg('--roots', '800'))
const OUT_FILE = getArg('--out', '')
assert.ok(
  Number.isInteger(TOTAL_PAGES) &&
    Number.isInteger(ROOT_PAGES) &&
    ROOT_PAGES >= 13 &&
    TOTAL_PAGES >= ROOT_PAGES + 3,
)
function pct(arr, q) {
  const s = [...arr].sort((a, b) => a - b)
  return Number(s[Math.max(0, Math.min(s.length - 1, Math.ceil(q * s.length) - 1))].toFixed(2))
}

async function seedWorkspace(baseUrl) {
  const { cookie: cookiePair, authenticated: authHdrs } = await newOwner(baseUrl)
  const sync0 = await (
    await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers: authHdrs,
      body: JSON.stringify({ action: 'sync' }),
    })
  ).json()
  let rev = sync0.rev
  const access = sync0.access
  const homeId = sync0.doc.home

  const now = Date.now()
  const rootIds = []
  const allPages = []
  for (let i = 0; i < ROOT_PAGES; i++) {
    const id = 'root_' + String(i).padStart(5, '0')
    rootIds.push(id)
    allPages.push({
      id,
      parent: null,
      title: `根页面 ${String(i + 1).padStart(4, '0')} · 项目文档`,
      created: now - i * 1000,
      updated: now - i * 1000,
      icon: '📄',
      blocks: [
        { id: `b_${id}_0`, type: 'h2', html: `章节概览 ${i + 1}` },
        {
          id: `b_${id}_1`,
          type: 'text',
          html: `这是用于性能基准测试的示例正文内容（第 ${i + 1} 篇）。`.repeat(4),
        },
      ],
      props: {},
    })
  }
  const childCount = Math.max(0, TOTAL_PAGES - ROOT_PAGES)
  for (let i = 0; i < childCount; i++) {
    const parentId = rootIds[i % ROOT_PAGES]
    const id = 'sub_' + String(i).padStart(5, '0')
    allPages.push({
      id,
      parent: parentId,
      title: `子笔记 ${String(i + 1).padStart(5, '0')}`,
      created: now - (ROOT_PAGES + i) * 1000,
      updated: now - (ROOT_PAGES + i) * 1000,
      icon: '',
      blocks: [{ id: `b_${id}_0`, type: 'text', html: `子页面正文内容 ${i + 1}。`.repeat(5) }],
      props: {},
    })
  }

  // Commit in batches of 400
  const batchSize = 400
  for (let off = 0; off < allPages.length; off += batchSize) {
    const batch = {}
    for (const p of allPages.slice(off, off + batchSize)) batch[p.id] = p
    const res = await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers: authHdrs,
      body: JSON.stringify({
        action: 'commit',
        since: rev,
        access,
        versions: { pages: {}, dbs: {} },
        delta: { pages: batch },
        request: 'seed_' + off,
        label: 'seed-' + off,
      }),
    })
    if (!res.ok) throw new Error('seed commit failed: ' + res.status + ' ' + (await res.text()))
    const j = await res.json()
    rev = j.rev
  }
  return { cookiePair, homeId, sampleRootIds: rootIds.slice(0, 15) }
}

await withWorkspace(async (baseUrl, browser) => {
  const start = performance.now()
  const { cookiePair, sampleRootIds } = await seedWorkspace(baseUrl)
  const page = await openPage(browser, baseUrl, cookiePair)
  const seedMs = Math.round(performance.now() - start)
  const observed = []
  page.on('response', (resp) => {
    if (resp.url() !== baseUrl + '/api/team') return
    const data = resp.request().postDataJSON()
    observed.push(
      resp.body().then((body) => ({ action: data.action, since: data.since || 0, bytes: body.length })),
    )
  })
  async function measure(warm) {
    observed.length = 0
    const t0 = performance.now()
    if (warm) await page.reload({ waitUntil: 'domcontentloaded' })
    else await page.goto(baseUrl + '/#/' + sampleRootIds[0], { waitUntil: 'domcontentloaded' })
    await waitForEditor(page, sampleRootIds[0])
    const time_to_visible_ms = Number((performance.now() - t0).toFixed(1))
    await page.waitForTimeout(warm ? 500 : 1200)
    const actions = await Promise.all(observed)
    assert.ok(actions.some((r) => r.action === 'sync'))
    return { time_to_visible_ms, api_team_bytes: actions.reduce((sum, r) => sum + r.bytes, 0), actions }
  }
  const cold_load = await measure(false)
  Object.assign(
    cold_load,
    await page.evaluate(() => ({
      totalDom: document.querySelectorAll('*').length,
      sidebarDom: document.querySelectorAll('#sidebar *').length,
      sidebarRows: document.querySelectorAll('#sidebar .side-page').length,
    })),
  )
  const warm_reload = await measure(true)
  assert.ok(warm_reload.actions.some((r) => r.action === 'sync' && r.since > 0), 'cache did not warm')
  const times = []
  for (const pid of sampleRootIds.slice(1, 13)) {
    const elapsed = await page.evaluate(async (target) => {
      const row = document.querySelector('#sidebar [data-section="private"] [data-page="' + target + '"]')
      if (!row) throw Error('Missing target row ' + target)
      const t = performance.now()
      row.click()
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      do {
        if (performance.now() - t > 5000) throw Error('Navigation did not finish ' + target)
        await frame()
      } while (
        document.querySelector('#scroll [data-doc="' + target + '"] .page-title')?.textContent.trim() !==
        '根页面 ' + String(Number(target.slice(5)) + 1).padStart(4, '0') + ' · 项目文档'
      )
      await frame()
      return performance.now() - t
    }, pid)
    assert.ok(elapsed > 0)
    times.push(elapsed)
  }
  assert.equal(times.length, 12)
  const expanded = await page.evaluate(async (pid) => {
    const btn = document.querySelector(
      '#sidebar [data-section="private"] [data-page="' + pid + '"] .side-ico',
    )
    if (!btn) throw Error('Missing expand button')
    const t = performance.now()
    btn.click()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    if (!document.querySelector('#sidebar [data-parent-id="' + pid + '"]'))
      throw Error('Child row not rendered')
    return performance.now() - t
  }, sampleRootIds[2])
  const result = {
    total_pages: TOTAL_PAGES,
    root_pages: ROOT_PAGES,
    seed_ms: seedMs,
    cold_load,
    warm_reload,
    page_switch_12: {
      samples: times.length,
      p50_ms: pct(times, 0.5),
      p95_ms: pct(times, 0.95),
      max_ms: pct(times, 1),
    },
    sidebar_expand_ms: Number(expanded.toFixed(2)),
  }
  console.log(JSON.stringify(result, null, 2))
  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
    fs.writeFileSync(OUT_FILE, JSON.stringify(result, null, 2))
  }
})
