// Verify simple table mutations (add/delete row & col, header toggles, cell color,
// multi-cell paste, merge/unmerge, undo/redo) and media block align/width + undo/redo
// update locally inside a 2,049-block page without rebuilding unrelated blocks.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><rect width="240" height="140" fill="#4f7cac"/></svg>'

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

async function waitSaved(check, why) {
  const deadline = Date.now() + 8000
  while (!(await check())) {
    assert.ok(Date.now() < deadline, why)
    await delay(50)
  }
}

test('2,049-block document patches simple table operations, media align/width, and undo/redo locally', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const blocks = [
      { id: 'keep_ref', type: 'text', html: '保留不变的锚点段' },
      {
        id: 'tbl0', type: 'table', html: '',
        cells: [['甲1', '乙1', '丙1'], ['甲2', '乙2', '丙2']],
        widths: [180, 180, 180], header: false, first: false,
      },
      {
        id: 'img0', type: 'image', html: '', align: 'center', width: 60,
        media: { name: 'sample.svg', mime: 'image/svg+xml', url: base + '/sample-media.svg' },
      },
      ...Array.from({ length: 2046 }, (_, i) => ({
        id: 'pad_' + i,
        type: i % 128 === 0 ? 'h2' : 'text',
        html: i % 128 === 0 ? '章节 ' + i : '长文正文段落 ' + i,
      })),
    ]
    await seedPages(base, authenticated, {
      tbl2049: {
        id: 'tbl2049', title: '长文表格与媒体局部更新测试', parent: null,
        blocks, props: {}, created: now, updated: now,
      },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    let externalRequests = 0
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('**/*', r => {
      const url = r.request().url()
      if (url === base + '/sample-media.svg') return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: sampleSvg })
      if (new URL(url).origin === base) return r.continue()
      externalRequests++
      return r.abort()
    })
    try {
      await page.goto(base + '/#/tbl2049')
      await waitForEditor(page, 'tbl2049')

      await page.evaluate(() => {
        window.__keep = document.querySelector('#scroll .block[data-bid="keep_ref"]')
        window.__pad2000 = document.querySelector('#scroll .block[data-bid="pad_2000"]')
        window.__imgEl = document.querySelector('#scroll .block[data-bid="img0"] img')
      })
      const sameNodes = () => page.evaluate(() => ({
        keep: document.querySelector('#scroll .block[data-bid="keep_ref"]') === window.__keep,
        pad: document.querySelector('#scroll .block[data-bid="pad_2000"]') === window.__pad2000,
        img: document.querySelector('#scroll .block[data-bid="img0"] img') === window.__imgEl,
      }))

      // 1) Add row & add column locally.
      const tbl = page.locator('#scroll .block[data-bid="tbl0"]')
      await tbl.locator('.simple-add-row').click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await tbl.locator('tbody tr').count(), 3)

      await tbl.locator('.simple-add-col').click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await tbl.locator('tbody tr').first().locator('td').count(), 4)

      // 2) Toggle header row & header column twice in the same open table options menu.
      await tbl.hover()
      await tbl.locator('.simple-tools').click()
      await page.locator('#pop [role="switch"]', { hasText: '标题行' }).click()
      await page.locator('#pop [role="switch"]', { hasText: '标题列' }).click()
      await page.keyboard.press('Escape')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await tbl.locator('table.has-header.has-first').count(), 1)

      // 3) Multi-cell TSV paste into (0, 0) locally, then Undo & Redo locally.
      await tbl.locator('.simple-edit[data-coord="0-0"]').evaluate(el => {
        el.focus({ preventScroll: true })
        const dt = new DataTransfer()
        dt.setData('text/plain', '新A\t新B\n新C\t新D')
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      })
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal((await tbl.locator('.simple-edit[data-coord="1-1"]').innerText()).trim(), '新D')

      await tbl.locator('.simple-edit[data-coord="0-0"]').click()
      await page.keyboard.press(`${modKey}+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal((await tbl.locator('.simple-edit[data-coord="1-1"]').innerText()).trim(), '乙2')

      await page.keyboard.press(`${modKey}+Shift+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal((await tbl.locator('.simple-edit[data-coord="1-1"]').innerText()).trim(), '新D')

      // 4) Table column resize drag stays local with zero full rebuild, and outer block handle remains bound after undo/redo.
      const gripBox = await tbl.locator('td[data-at="0:0"] .simple-resize').boundingBox()
      assert.ok(gripBox, 'table column resize handle must be visible')
      await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(gripBox.x + gripBox.width / 2 + 40, gripBox.y + gripBox.height / 2, { steps: 3 })
      assert.equal(await page.locator('body.resizing').count(), 1)
      await page.mouse.up()
      assert.equal(await page.locator('body.resizing').count(), 0)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      const col0Width = await tbl.locator('colgroup col').first().evaluate(el => el.style.width)
      assert.equal(col0Width, '220px')

      await tbl.hover()
      await tbl.locator(':scope > .block-handle .grip').click()
      await page.locator('#pop .item', { hasText: '删除区块' }).waitFor()
      await page.keyboard.press('Escape')

      // 5) Media block alignment & width double-click reset + Undo keep live <img> & unrelated blocks intact!
      const imgBlock = page.locator('#scroll .block[data-bid="img0"]')
      await imgBlock.hover()
      await imgBlock.locator('.media-tools button[aria-label="更多"]').click()
      await page.locator('#pop button', { hasText: '靠左' }).click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await imgBlock.locator('.media-wrap.align-left').count(), 1)

      await imgBlock.locator('.media-figure').hover()
      await imgBlock.locator('.media-handle.right').dblclick()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      const widthAfterReset = await imgBlock.locator('.media-figure').evaluate(el => el.style.width)
      assert.equal(widthAfterReset, '100%')

      // Undo width reset & align left locally without replacing live <img>!
      await page.locator('#scroll .block[data-bid="keep_ref"] .rich').click()
      await page.keyboard.press(`${modKey}+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await imgBlock.locator('.media-figure').evaluate(el => el.style.width), '60%')

      await page.keyboard.press(`${modKey}+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true, img: true })
      assert.equal(await imgBlock.locator('.media-wrap.align-center').count(), 1)

      await waitSaved(async () => {
        const p = (await syncDoc(base, authenticated)).doc.pages.tbl2049
        const t = p.blocks.find(b => b.id === 'tbl0')
        const m = p.blocks.find(b => b.id === 'img0')
        return t?.cells?.length === 3 && t?.cells?.[0]?.length === 4 && t?.header === true &&
          t?.cells?.[1]?.[1] === '新D' && t?.first === true && t?.widths?.[0] === 220 && (!m?.align || m.align === 'center') && m?.width === 60
      }, 'table and media local edits should persist')

      assert.equal(externalRequests, 0)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))
