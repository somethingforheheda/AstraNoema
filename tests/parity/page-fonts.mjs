import './page-appearance-and-history.mjs'
import './noop-history-and-peek-margins.mjs'
import { changedPages } from './changed-pages.mjs'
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
  // Keep the submenu focused while preview fonts load, even if it repositions.
  await page.locator('#pop [aria-label="外观和布局"]').press('ArrowRight')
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
      const saved = page.waitForResponse(r => r.url() === base + '/api/team' && changedPages(r.request().postDataJSON())?.typeface?.font === id)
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

test('Page skins follow the theme on this device without changing notes, font or cover', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const post = async (action, args = {}) => {
      const res = await fetch(base + '/api/team', {
        method: 'POST', headers: authenticated, body: JSON.stringify({action, ...args}),
      })
      assert.equal(res.status, 200)
      return res.json()
    }
    const seed = await post('sync')
    const book = {...note('book'), font: 'serif', cover: {url: base + '/boundless.svg'}, position: 32}
    await post('commit', {
      since: seed.rev, access: seed.access, request: randomUUID(), versions: {pages: {}, dbs: {}},
      delta: {pages: {book, second: note('second')}},
    })
    const expected = (await post('sync')).doc.pages
    const first = await openPage(browser, base, cookie)
    const other = await first.context().newPage()
    const writes = [], errors = []
    first.context().on('request', r => {
      if (r.url() === base + '/api/team' && r.postDataJSON()?.action === 'commit') writes.push(r.postDataJSON().delta)
    })
    const settings = p => p.locator('#dialog .bl-settings-modal')
    const open = async p => {
      await p.locator('#sidebar .bl-side-settings').click()
      await settings(p).locator('.bl-settings-nav-btn').filter({hasText:'偏好'}).first().click()
      const options = settings(p).getByRole('radiogroup', {name:'页面皮肤'})
      await options.waitFor({timeout:4000})
      assert.equal(await options.getByRole('radio').count(), 6)
    }
    const mode = async label => {
      await settings(first).getByRole('combobox', {name:'外观主题',exact:true}).click()
      await first.locator('.pick-option').filter({hasText:label}).first().click()
    }
    const read = p => p.evaluate(() => {
      const root = document.documentElement, style = getComputedStyle(root)
      return [root.dataset.skin || '', root.dataset.theme, style.getPropertyValue('--bg').trim(),
        style.getPropertyValue('--side').trim(), style.getPropertyValue('--blue-txt').trim()]
    })
    const wait = (p, skin, theme) => p.waitForFunction(([id, scheme]) => {
      const { skin, theme } = document.documentElement.dataset
      return (skin || '') === id && (!scheme || theme === scheme)
    }, [skin, theme])
    try {
      for (const p of [first, other]) {
        p.setDefaultTimeout(6500)
        p.on('pageerror', e => errors.push(e.message))
        await p.goto(base + '/#/book')
        await waitForEditor(p, 'book')
        assert.equal((await read(p))[0], '')
        await open(p)
      }
      const dialog = settings(first)
      const dimensions = () => first.evaluate(() => {
        const title = document.querySelector('#scroll .page-title')
        return [title.getBoundingClientRect().width, getComputedStyle(title).fontFamily,
          document.querySelector('#scroll .cover img')?.getAttribute('src')]
      })
      const original = await dimensions()
      const colors = new Set()
      for (const [theme,label] of [['light','浅色'], ['dark','深色']]) {
        await mode(label)
        const radios = dialog.getByRole('radio')
        for (const id of ['pine','paper','ocean','iris','apricot','graphite']) {
          const radio = dialog.locator('input[value="'+id+'"]')
          await radio.click()
          await wait(first, id, theme)
          await wait(other, id)
          assert.ok(await settings(other).locator('input[value="'+id+'"]').isChecked())
          assert.equal(await radios.evaluateAll(nodes => nodes.filter(n => n.checked).length), 1)
          colors.add((await read(first)).slice(2).join('/'))
          assert.deepEqual(await dimensions(), original)
        }
      }
      assert.equal(colors.size, 12)
      await mode('使用系统设置')
      await first.emulateMedia({colorScheme:'light'})
      await wait(first, 'graphite', 'light')
      await first.emulateMedia({colorScheme:'dark'})
      await wait(first, 'graphite', 'dark')
      await mode('浅色')
      await first.emulateMedia({colorScheme:'light'})
      await first.emulateMedia({colorScheme:'dark'})
      await wait(first, 'graphite', 'light')
      const high = dialog.getByRole('switch', {name:'高对比度'})
      await high.click()
      assert.equal(await first.locator('html').getAttribute('data-contrast'), 'high')
      assert.equal(await first.locator('#scroll .doc').first().evaluate(d => getComputedStyle(d).backgroundImage), 'none')
      await high.click()
      await first.emulateMedia({forcedColors:'active',reducedMotion:'reduce'})
      await dialog.getByRole('radio', {name:'雾松'}).focus()
      await first.keyboard.press('ArrowRight')
      await wait(first, 'paper', 'light')
      assert.ok(await dialog.getByRole('radio', {name:'宣纸'}).isChecked())
      await first.emulateMedia({forcedColors:'none'})
      for (const width of [320,390,768]) {
        await first.setViewportSize({width, height:750})
        assert.ok(await dialog.locator('.skin-options').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      }
      await first.setViewportSize({width:1280,height:800})
      await first.goto(base + '/#/second')
      await first.reload()
      await waitForEditor(first, 'second')
      await wait(first, 'paper', 'light')
      const ws = await post('workspace-create', {name:'Another space',icon:'🌱'})
      await first.goto(base + '/w/' + ws.id + '/')
      await first.locator('#sidebar .bl-side-settings').waitFor()
      await wait(first, 'paper', 'light')
      await open(first)
      await dialog.getByRole('button', {name:'恢复默认'}).click()
      await wait(other, '')
      assert.equal((await read(first))[0], '')
      assert.equal(await other.evaluate(() => localStorage.getItem('boundless-skin')), null)
      await other.evaluate(() => localStorage.setItem('boundless-skin','not-a-skin'))
      await other.reload()
      await waitForEditor(other, 'book')
      assert.equal((await read(other))[0], '')
      assert.deepEqual((await post('sync')).doc.pages, expected)
      assert.deepEqual(writes, [])
      assert.deepEqual(errors, [])
    } finally {
      await first.context().close()
    }
  })
})
