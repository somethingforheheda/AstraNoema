// Verify slash/plus-menu insertions (heading, divider, callout + emoji),
// single-line heading paste, subtree duplicate, and multi-block toolbar/keyboard
// commands (Cmd+D duplicate, Tab/Shift+Tab indent/outdent, toolbar move up/down)
// patch 2,049-block documents locally with zero full re-render.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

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
  await page.mouse.move(b1.x - 56, b1.y + 4)
  await page.mouse.down()
  await page.mouse.move(b2.x + 80, b2.y + b2.height - 4, { steps: 6 })
  await page.mouse.up()
  await page.locator('.block-toolbar').waitFor()
}

test('2,049-block document patches slash/plus insert, divider, callout+emoji, subtree duplicate and bulk commands locally', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const blocks = [
      { id: 'toc0', type: 'toc', html: '' },
      { id: 'keep_ref', type: 'text', html: '保留节点不变的锚点' },
      { id: 'slash_h2', type: 'text', html: '' },
      { id: 'slash_div', type: 'text', html: '' },
      { id: 'slash_call', type: 'text', html: '' },
      { id: 'paste_h2', type: 'text', html: '' },
      { id: 'plus_anchor', type: 'text', html: '加号锚点' },
      { id: 'sub_root', type: 'bullet', html: '子树根' },
      { id: 'sub_c1', type: 'bullet', html: '子项一', depth: 1 },
      { id: 'sub_c2', type: 'bullet', html: '子项二', depth: 1 },
      { id: 'bulk_0', type: 'text', html: '批量零' },
      { id: 'bulk_1', type: 'text', html: '批量一' },
      { id: 'bulk_2', type: 'text', html: '批量二' },
      { id: 'bulk_3', type: 'text', html: '批量三' },
      { id: 'bulk_after', type: 'text', html: '批量后邻块' },
      ...Array.from({ length: 2034 }, (_, i) => ({
        id: 'pad_' + i,
        type: i % 128 === 0 ? 'h2' : 'text',
        html: i % 128 === 0 ? '节 ' + i : '长文填充段 ' + i,
      })),
    ]
    await seedPages(base, authenticated, {
      slash2049: {
        id: 'slash2049', title: '长文斜杠与批量操作验证', parent: null,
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
      if (new URL(r.request().url()).origin === base) return r.continue()
      externalRequests++
      return r.abort()
    })
    try {
      await page.goto(base + '/#/slash2049')
      await waitForEditor(page, 'slash2049')

      await page.evaluate(() => {
        window.__keep = document.querySelector('#scroll .block[data-bid="keep_ref"]')
        window.__pad2000 = document.querySelector('#scroll .block[data-bid="pad_2000"]')
      })
      const sameNodes = () => page.evaluate(() => ({
        keep: document.querySelector('#scroll .block[data-bid="keep_ref"]') === window.__keep,
        pad: document.querySelector('#scroll .block[data-bid="pad_2000"]') === window.__pad2000,
      }))

      // 1) Slash command /h2 -> local replacement + TOC sync.
      await page.locator('#scroll .block[data-bid="slash_h2"] .rich').click()
      await page.keyboard.type('/h2')
      await page.locator('#pop .item').first().waitFor()
      await page.keyboard.press('Enter')
      await page.keyboard.type('斜杠新建二级标题')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block[data-bid="slash_h2"].b-h2').count(), 1)

      // 2) Slash command /divider -> inserts divider + follow-up text locally.
      await page.locator('#scroll .block[data-bid="slash_div"] .rich').click()
      await page.keyboard.type('/divider')
      await page.locator('#pop .item').first().waitFor()
      await page.keyboard.press('Enter')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block[data-bid="slash_div"].b-divider').count(), 1)

      // 3) Slash command /callout -> inserts callout locally, then change emoji + Undo locally.
      await page.locator('#scroll .block[data-bid="slash_call"] .rich').click()
      await page.keyboard.type('/callout')
      await page.locator('#pop .item').first().waitFor()
      await page.keyboard.press('Enter')
      await page.keyboard.type('本地标注正文')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block[data-bid="slash_call"].b-callout').count(), 1)

      await page.locator('#scroll .block[data-bid="slash_call"] .callout-icon').click()
      await page.locator('#pop .emoji-grid button').first().waitFor()
      const pickedEmoji = await page.locator('#pop .emoji-grid button').nth(2).innerText()
      await page.locator('#pop .emoji-grid button').nth(2).click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal((await page.locator('#scroll .block[data-bid="slash_call"] .callout-icon').innerText()).trim(), pickedEmoji.trim())
      await page.locator('#scroll .block[data-bid="slash_call"] .rich').click()
      await page.keyboard.press(`${modKey}+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal((await page.locator('#scroll .block[data-bid="slash_call"] .callout-icon').innerText()).trim(), '💡')

      // 4) Single-line heading paste into empty text block -> local patch.
      await page.locator('#scroll .block[data-bid="paste_h2"] .rich').evaluate(el => {
        el.focus({ preventScroll: true })
        const dt = new DataTransfer()
        dt.setData('text/plain', '## 粘贴二级标题')
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      })
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block[data-bid="paste_h2"].b-h2').count(), 1)

      // 5) + handle button -> insert todo below anchor locally.
      const plusAnchor = page.locator('#scroll .block[data-bid="plus_anchor"]')
      await plusAnchor.hover()
      await plusAnchor.locator(':scope > .block-handle button[aria-label="添加内容块"]').click()
      await page.locator('#pop .item', { hasText: '待办列表' }).first().click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.ok(await page.locator('#scroll .block.b-todo').count() >= 1)

      // 6) Subtree duplicate via block menu (3-block bullet tree) -> local insert.
      const subRoot = page.locator('#scroll .block[data-bid="sub_root"]')
      await subRoot.hover()
      await subRoot.locator(':scope > .block-handle .grip').click()
      await page.locator('#pop .item', { hasText: '创建副本' }).click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      const subCount = await page.locator('#scroll .block.b-bullet', { hasText: '子项二' }).count()
      assert.equal(subCount, 2, 'subtree duplicate should duplicate root + both indented children')

      // 7) Multi-block marquee -> Cmd+D duplicate, Tab indent, Shift+Tab outdent, toolbar move down & up — all local!
      await marqueeBetween(page, 'bulk_0', 'bulk_3')
      await page.keyboard.press(`${modKey}+d`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block', { hasText: '批量三' }).count(), 2)
      await page.keyboard.press(`${modKey}+z`)
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      assert.equal(await page.locator('#scroll .block', { hasText: '批量三' }).count(), 1)

      await marqueeBetween(page, 'bulk_0', 'bulk_3')
      await page.keyboard.press('Tab')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      const indented = await page.locator('#scroll .block[data-bid="bulk_0"]').evaluate(el => el.style.getPropertyValue('--indent'))
      assert.equal(indented, '25px')
      await page.keyboard.press('Shift+Tab')
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      const outdented = await page.locator('#scroll .block[data-bid="bulk_0"]').evaluate(el => el.style.getPropertyValue('--indent'))
      assert.equal(outdented, '0px')

      await page.locator('.block-toolbar button[aria-label="下移"]').click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })
      const movedDown = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('#scroll .blocks > .block')].map(el => el.dataset.bid)
        return ids.indexOf('bulk_after') < ids.indexOf('bulk_0')
      })
      assert.equal(movedDown, true, 'bulk_0..3 should move below bulk_after')
      await page.locator('.block-toolbar button[aria-label="上移"]').click()
      assert.deepEqual(await sameNodes(), { keep: true, pad: true })

      await waitSaved(async () => {
        const p = (await syncDoc(base, authenticated)).doc.pages.slash2049
        return p.blocks.some(b => b.id === 'slash_h2' && b.type === 'h2') &&
          p.blocks.some(b => b.id === 'slash_div' && b.type === 'divider') &&
          p.blocks.some(b => b.id === 'paste_h2' && b.type === 'h2')
      }, 'local slash and bulk edits should persist to server')

      assert.equal(externalRequests, 0)
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  }))
