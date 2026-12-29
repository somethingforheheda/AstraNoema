// Disposable notes only, no live accounts or real print jobs.
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'
import { note, text } from './collab-fixture.mjs'

const sample = [
  '#set page(width: 16cm, height: 16cm, margin: 12mm)',
  '#set text(size: 13pt)',
  '= 星念 · 技术文档',
  '中文正文与数学公式可以一起排版。\n',
  '== 一、面积与积分',
  '$ A = integral_0^a x^2 dif x = a^3 / 3 $\n',
  '== 二、线性代数',
  '$ mat(1, 2; 3, 4) times vec(x,y) = vec(x+2y,3x+4y) $\n',
  '*Summary* · _Proof_  #sym.arrow.r  结果保留三位小数。\n',
  '#pagebreak()', '= 星念 · 第二页', '长公式',
  '$ sum_(i=1)^n i^2 = (n (n+1) (2n+1))/6 $',
  '// local-only-typst-canary',
].join('\n')
const block = (id, value, language = 'Typst') => ({
  id, type: 'code', language,
  html: value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>'),
})
const cases = [
  block('good', sample),
  block('rare', '中文正文\n\n罕见字 𪚥。', 'tYpSt'),
  block('syntax', '= 有效标题\n\n#let a = )'),
  block('file', '#include "absent.typ"'),
  block('package', '#import "@preview/absent:0.0.1": *'),
  block('pages', Array.from({ length: 13 }, (_, i) => '分页 ' + (i + 1)).join('\n#pagebreak()\n')),
  block('plain', 'ordinary source', 'Python'), block('latex', '$x^2$', 'LaTeX'),
  block('long', '$ ' + 'x + '.repeat(8200) + 'z $'),
]
async function assets() {
  const folder = new URL('../../team/static/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('chunks.json', folder), 'utf8'))
  const names = [], pieces = []
  for (const file of manifest.files) {
    const bytes = await readFile(new URL(file, folder))
    assert.ok(bytes.byteLength <= 8 << 20)
    const head = bytes.subarray(0, 56).toString('ascii')
    if (head.startsWith('/*! bl-wasm-worker-v1:typst */\n')) names.push('/' + file)
    if (head.startsWith('export default "') && bytes.byteLength > 1 << 20) pieces.push('/' + file)
  }
  assert.equal(names.length, 1)
  assert.equal(pieces.length, 2)
  for (const path of [...names, ...pieces]) assert.ok(!manifest.preload.includes(path.slice(1)))
  return { path: names[0], pieces }
}

function observe() {
  const runs = window.typesetting = []
  window.print = () => { window.printRequested = true }
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(url, options)
      if (options?.name !== 'typst') return
      const run = this.run = { start: performance.now() }
      runs.push(run)
      this.addEventListener('message', event => {
        if (event.data.ready) run.ready = performance.now()
        if (event.data.bytes) {
          run.complete = performance.now()
          run.bytes = event.data.bytes.byteLength
          if (window.holdTypeset) event.stopImmediatePropagation()
        }
      })
    }
    terminate() {
      if (this.run) this.run.stop = performance.now()
      super.terminate()
    }
  }
}

async function fixture(base, browser) {
  const { cookie, authenticated } = await newOwner(base)
  const api = async (action, args = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...args }),
    })
    assert.equal(r.status, 200, action + ' ' + r.status)
    return r.json()
  }
  const snap = await api('sync')
  const paper = note('paper', cases)
  const other = note('other', [text('ordinary', '另一篇正文')])
  await api('commit', { request: randomUUID(), since: snap.rev, access: snap.access,
    versions: snap.versions, delta: { pages: { paper, other } } })
  const info = await assets()
  const requests = [], errors = []
  async function open(isOwner = true, cache = false) {
    const tab = await openPage(browser, base, isOwner ? cookie : undefined)
    tab.setDefaultTimeout(12000)
    await tab.addInitScript(observe)
    tab.on('pageerror', error => errors.push(error.message))
    const allowed = request => {
      const url = new URL(request.url())
      if (['blob:', 'data:'].includes(url.protocol)) return true
      if (url.origin !== base || request.postData()?.includes('local-only-typst-canary')) {
        errors.push('unexpected request')
        return false
      }
      requests.push(url.pathname)
      return true
    }
    // Request interception disables the normal HTTP cache in Chromium.
    if (cache) tab.on('request', allowed)
    else await tab.context().route('**/*', route => allowed(route.request()) ? route.continue() : route.abort())
    await tab.goto(base + '/#/paper', { waitUntil: 'domcontentloaded' })
    await waitForEditor(tab, 'paper')
    return tab
  }
  return { api, open, requests, errors, info }
}

const find = (tab, id) => tab.locator('#scroll [data-bid="' + id + '"]')
const toggle = (tab, id) => find(tab, id).locator('.typst-toggle').click()
const waitCanvas = (tab, id) => tab.waitForFunction(key => {
  const canvas = document.querySelector('[data-bid="' + key + '"] .typst-sheet canvas')
  return canvas && canvas.width > 500 && canvas.hasAttribute('aria-label')
}, id)
const notice = (tab, id, pattern) => find(tab, id).locator('.typst-preview').filter({ hasText: pattern }).waitFor()

test('Typst opens on request with a local worker, preserves source, and prints both physical pages', async () => {
  await withWorkspace(async (base, browser) => {
    const { api, open, requests, errors, info } = await fixture(base, browser)
    const before = await api('sync')
    const tab = await open()
    const doc = find(tab, 'good')
    await doc.locator('.typst-toggle').waitFor()
    assert.ok([info.path, ...info.pieces].every(path => !requests.includes(path)))
    for (const key of ['plain', 'latex']) assert.equal(await find(tab, key).locator('.typst-toggle').count(), 0)
    await toggle(tab, 'long')
    await notice(tab, 'long', /32,768/)
    assert.equal(await tab.evaluate(() => window.typesetting.length), 0)
    await toggle(tab, 'good')
    await waitCanvas(tab, 'good')
    assert.ok([info.path, ...info.pieces].every(path => requests.includes(path)))
    assert.equal(await tab.locator('.typst-preview').count(), 1)
    assert.match(await doc.locator('.typst-nav').textContent(), /1 \/ 2/)
    const first = await doc.locator('canvas').evaluate(canvas => {
      const context = canvas.getContext('2d')
      const ink = (y, height) => context.getImageData(0, y, canvas.width, height).data.filter((v, i) => !(i % 4) && v < 128).length
      return [ink(120, 170), ink(375, 100), ink(600, 116)]
    })
    assert.ok(first.every(count => count > 200), 'heading, integral and matrix must all contain visible ink')
    const nav = doc.locator('.typst-nav button')
    await nav.nth(1).click()
    await notice(tab, 'good', /2 \/ 2/)
    assert.equal(await nav.nth(1).isDisabled(), true)
    await tab.setViewportSize({ width: 360, height: 790 })
    await nav.nth(2).click()
    assert.ok(await doc.locator('.typst-sheet').evaluate(sheet => sheet.scrollWidth > sheet.clientWidth))
    await nav.nth(2).click()
    assert.ok(await doc.evaluate(root => root.scrollWidth <= root.clientWidth + 2))
    await nav.nth(3).click()
    await tab.waitForFunction(() => window.printRequested)
    assert.equal(await tab.locator('body > .typst-print img').count(), 2)
    await tab.emulateMedia({ media: 'print' })
    assert.equal(await tab.locator('#workspace').isVisible(), false)
    const printed = await tab.pdf({ format: 'A4', printBackground: true })
    assert.equal(printed.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, 2)
    await tab.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    assert.equal(await tab.locator('body > .typst-print').count(), 0)
    await tab.emulateMedia({ media: 'screen' })
    const after = await api('sync')
    assert.deepEqual(after.doc.pages.paper.blocks, before.doc.pages.paper.blocks)
    assert.equal(after.rev, before.rev)
    await toggle(tab, 'good')
    assert.equal(await tab.locator('.typst-preview').count(), 0)
    assert.deepEqual(errors, [])
  })
})

test('Typst reports line, unavailable resources, missing Han glyphs, limits and an unresponsive compiler', async () => {
  await withWorkspace(async (base, browser) => {
    const { open, errors } = await fixture(base, browser)
    const tab = await open()
    for (const [id, pattern] of [
      ['syntax', /第 3 行|Line 3/], ['file', /外部文件|external files/], ['package', /外部文件|external files/],
      ['pages', /12 页|12 pages/], ['rare', /U\+2A6A5/],
    ]) {
      await toggle(tab, id)
      await notice(tab, id, pattern)
      if (id === 'rare') await waitCanvas(tab, id)
      else assert.equal(await find(tab, id).locator('canvas').count(), 0)
    }
    await tab.evaluate(() => { window.holdTypeset = true })
    await toggle(tab, 'good')
    await notice(tab, 'good', /4 秒|4 seconds/)
    const run = await tab.evaluate(() => window.typesetting.at(-1))
    assert.ok(run.complete && run.stop - run.ready >= 3900 && run.stop - run.ready < 8000)
    assert.equal(await tab.locator('.typst-sheet').count(), 0)
    assert.deepEqual(errors, [])
  })
})

test('Typst discards stale work after input, navigation or revocation of a guest projection', async () => {
  await withWorkspace(async (base, browser) => {
    const { open, api, errors } = await fixture(base, browser)
    const tab = await open()
    await toggle(tab, 'good')
    await waitCanvas(tab, 'good')
    await find(tab, 'good').locator('.rich').evaluate(editor => editor.dispatchEvent(new InputEvent('beforeinput')))
    assert.equal(await tab.locator('.typst-preview').count(), 0)
    await tab.evaluate(() => { window.holdTypeset = true })
    await toggle(tab, 'good')
    await tab.waitForFunction(() => window.typesetting.at(-1)?.complete)
    await tab.evaluate(() => { location.hash = '#/other' })
    await waitForEditor(tab, 'other')
    await tab.waitForFunction(() => window.typesetting.at(-1)?.stop)
    assert.equal(await tab.locator('.typst-preview').count(), 0)
    const state = await api('sharing', { page: 'paper' })
    const preview = await api('public-preview', { page: 'paper', general: true, role: 1 })
    await api('web-link', { page: 'paper', role: 1, access: state.access, scopeHash: preview.scopeHash })
    const guest = await open(false)
    assert.equal(await find(guest, 'good').locator('.rich').evaluate(el => el.isContentEditable), false)
    await toggle(guest, 'good')
    await waitCanvas(guest, 'good')
    await api('web-link', { page: 'paper', role: 0, access: (await api('sync')).access })
    await guest.locator('.typst-preview').waitFor({ state: 'detached' })
    assert.equal(await guest.locator('.typst-sheet').count(), 0)
    assert.deepEqual(errors, [])
  })
})

test('Typst ignores damaged compiler assets and retries without caching bad bytes', async () => {
  await withWorkspace(async (base, browser) => {
    const { open, info, errors } = await fixture(base, browser)
    const tab = await open()
    await tab.route(base + info.pieces[0], route => route.fulfill({
      contentType: 'text/javascript', body: 'export default "AAAA";\n',
    }), { times: 1 })
    await toggle(tab, 'good')
    await notice(tab, 'good', /未能加载本地预览|Could not load local preview/)
    assert.equal(await tab.evaluate(() => window.typesetting.at(-1)?.ready), undefined)
    assert.equal(await tab.locator('.typst-sheet').count(), 0)
    await toggle(tab, 'good')
    await toggle(tab, 'good')
    await waitCanvas(tab, 'good')
    assert.deepEqual(errors, [])
  })
})

test('Typst can reopen on the same page offline after the first preview', async () => {
  await withWorkspace(async (base, browser) => {
    const { open, info, requests, errors } = await fixture(base, browser)
    const tab = await open(true, true)
    await toggle(tab, 'good')
    await waitCanvas(tab, 'good')
    await toggle(tab, 'good')
    await tab.context().setOffline(true)
    try {
      await toggle(tab, 'good')
      await waitCanvas(tab, 'good')
      const nav = find(tab, 'good').locator('.typst-nav button')
      await nav.nth(1).click()
      await notice(tab, 'good', /2 \/ 2/)
      assert.equal(await tab.evaluate(() => window.typesetting.length), 2)
      for (const part of info.pieces) assert.equal(requests.filter(path => path === part).length, 1)
      assert.deepEqual(errors, [])
    } finally {
      await tab.context().setOffline(false)
    }
  })
})
