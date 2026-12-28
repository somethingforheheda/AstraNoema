import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const families = ['kai', 'fangsong', 'rounded', 'hand', 'xingkai', 'weibei']
const text = '一盏灯，一本书，窗外是雨。 Ag 23'
const body = '#scroll .b-text .rich'
const preview = '#pop .font-row'
const note = id => ({
  id, title: '字体试排', parent: null, props: {}, created: Date.now(), updated: Date.now(),
  blocks: [{ type: 'text', id: 'words' + id, html: text }],
})

async function openMenu(page) {
  await page.locator('#bar [aria-label="更多操作"]').click()
  await page.locator('#pop [aria-label="外观和布局"]').click()
  await page.locator(preview).waitFor()
}

async function browserFonts(page) {
  const session = await page.context().newCDPSession(page)
  await session.send('DOM.enable')
  await session.send('CSS.enable')
  // Exercise the same resource path as a machine without Chinese system fonts.
  await session.send('CSS.setLocalFontsEnabled', { enabled: false })
  return async selector => {
    await page.waitForFunction(sel => {
      const name = getComputedStyle(document.querySelector(sel)).fontFamily.split(',')[0]
      return [...document.fonts].some(f => f.family === name && f.status === 'loaded')
    }, selector)
    // Chrome may report FontFace.loaded before the fallback run has been repainted.
    const end = Date.now() + 5000
    let runs
    do {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))
      const { root } = await session.send('DOM.getDocument')
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector })
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
      runs = fonts.filter(font => font.glyphCount > 0)
      if (runs.some(f => f.isCustomFont)) break
    } while (Date.now() < end)
    return runs
  }
}

test('font trial is ephemeral and saved page faces work without native fonts', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = async (action, data = {}) => {
      const result = await fetch(base + '/api/team', {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...data }),
      })
      assert.equal(result.status, 200, action)
      return result.json()
    }
    const seed = await api('sync')
    await api('commit', {
      access: seed.access, since: seed.rev, request: randomUUID(), versions: { pages: {}, dbs: {} },
      delta: { pages: { typeface: note('typeface'), untouched: note('untouched') } },
    })
    const page = await openPage(browser, base, cookie)
    const fonts = await browserFonts(page)
    const errors = [], requests = [], commits = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => {
      if (r.resourceType() === 'font') requests.push(r.url())
      if (r.url() === base + '/api/team' && r.postDataJSON()?.action === 'commit') commits.push(r.postDataJSON().delta)
    })
    page.setDefaultTimeout(7000)
    await page.goto(base + '/#/typeface')
    await waitForEditor(page, 'typeface')
    const initial = await page.locator(body).evaluate(el => getComputedStyle(el).fontFamily)
    assert.deepEqual(requests, [])
    await openMenu(page)
    assert.equal(await page.locator(preview + ' button').count(), 9)
    await page.waitForFunction(() => [...document.fonts].filter(f => f.family.endsWith('-sample') && f.status === 'loaded').length === 6)
    assert.deepEqual(requests.map(s => s.slice(base.length)).sort(), families.map(id => '/bn-' + id + '-sample.woff2').sort())
    const name = id => preview + ' .font-' + id
    await page.hover(name('rounded'))
    await page.waitForFunction(sel => getComputedStyle(document.querySelector(sel)).fontFamily.includes('bn-rounded'), body)
    assert.ok((await fonts(body)).some(face => face.isCustomFont && face.familyName.includes('Boundless Rounded')))
    await page.keyboard.press('Escape')
    assert.equal(await page.locator(body).evaluate(el => getComputedStyle(el).fontFamily), initial)
    assert.equal(commits.length, 0)
    assert.equal((await api('sync')).doc.pages.typeface.font, undefined)
    if (await page.locator('#pop .page-menu').count()) await page.keyboard.press('Escape')
    for (const id of [...families, 'serif', 'mono', 'default']) {
      await openMenu(page)
      const saved = page.waitForResponse(r => r.url() === base + '/api/team' && r.request().postDataJSON()?.delta?.pages?.typeface?.font === id)
      await page.locator(name(id)).click()
      assert.equal((await saved).status(), 200)
      const current = (await api('sync')).doc.pages
      assert.equal(current.typeface.font, id)
      assert.equal(current.untouched.font, undefined)
      assert.equal(current.typeface.blocks[0].html, text)
      await page.reload()
      await waitForEditor(page, 'typeface')
      assert.equal(await page.locator('#scroll .doc.font-' + id).count(), 1)
      if (families.includes(id)) {
        const used = await fonts(body)
        assert.ok(used.some(f => f.isCustomFont && f.familyName.toLowerCase() === 'boundless ' + id && f.glyphCount >= 12),
          JSON.stringify(used))
      }
    }
    assert.ok(requests.every(addr => addr.startsWith(base + '/bn-')))
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})
