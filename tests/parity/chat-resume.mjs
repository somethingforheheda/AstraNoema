// Real toolbar, pane lifecycle and browser storage. No external model or saved credentials.
import assert from 'node:assert/strict'
import test from 'node:test'
import './pdf-evidence.mjs'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

test('the floating entry resumes a verified conversation and its unsent draft, but New stays blank', async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie } = await newOwner(base)
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(4500)
    const loads = [], errors = []
    let removed = false
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/api/ai', async route => {
      const request = route.request().postDataJSON()
      if (request.action !== 'chat') return route.continue()
      loads.push(request.id)
      if (removed) return route.fulfill({ status: 403, json: { error: '无权访问或内容已移除' } })
      return route.fulfill({ json: { messages: [
        { role: 'user', text: '这次准备去哪里' },
        { role: 'assistant', text: '去湖边散步' },
      ], pageConsent: {} } })
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(base + '/')
    await waitForEditor(page)
    const open = () => page.locator('.bl-floating-ai').click()
    const pane = page.locator('[data-pane=chat]')
    const prompt = pane.locator('.bl-prompt')
    const answer = pane.getByText('去湖边散步', { exact: true }).first()
    const close = async () => {
      await pane.locator('.bl-chat-collapse').click()
      await pane.waitFor({ state: 'detached' })
    }
    const visit = async () => {
      await page.evaluate(() => { location.hash = '#/ai/synthetic_thread' })
      await answer.waitFor()
    }
    await visit()
    await prompt.fill('草稿不该被发出去')
    await close()
    await open()
    await answer.waitFor()
    assert.equal(await prompt.textContent(), '草稿不该被发出去')
    assert.deepEqual(loads, ['synthetic_thread', 'synthetic_thread'])
    await close()
    await page.reload()
    await waitForEditor(page)
    await open()
    await answer.waitFor()
    assert.equal(await prompt.textContent(), '')
    await pane.getByRole('button', { name: '开启新对话', exact: true }).click()
    await answer.waitFor({ state: 'detached' })
    await close()
    await open()
    await prompt.waitFor()
    assert.equal(await answer.count(), 0)
    assert.equal(loads.length, 3)
    await close()
    await visit()
    await close()
    removed = true
    await open()
    await page.waitForFunction(() => document.querySelector('.bl-prompt[contenteditable=true]') && !document.querySelector('.bl-message'))
    await close()
    await open()
    await prompt.waitFor()
    assert.equal(await answer.count(), 0)
    assert.equal(loads.length, 5)
    assert.deepEqual(errors, [])
    await page.context().close()
  })
})

test('public child pages need one conversation confirmation and a second tab cannot reuse a revoked grant',
  { skip: !process.env.BOUNDLESS_TEAM_BIN && 'requires the Rust lab worker' }, async () => {
    await withWorkspace(async (base, browser) => {
      const { authenticated, cookie } = await newOwner(base)
      const call = async (endpoint, action, fields = {}) => {
        const res = await fetch(base + '/api/' + endpoint, {
          method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
        })
        assert.equal(res.status, 200, action)
        return res.json()
      }
      await call('ai', 'provider', {
        name: 'fake', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
        defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
      })
      const sync = async () => (await call('team', 'sync')).doc
      const initial = await sync()
      const home = initial.home
      await call('team', 'link', { page: home, role: 4 })
      const children = doc => Object.values(doc.pages).filter(p => p.parent === home).length
      const count = children(initial)
      const errors = []
      const page = await openPage(browser, base, cookie)
      const start = async tab => {
        tab.on('pageerror', e => errors.push(e.message))
        tab.setDefaultTimeout(9500)
        await tab.emulateMedia({ reducedMotion: 'reduce' })
        await tab.goto(base + '/#/' + home)
        await waitForEditor(tab, home)
      }
      await start(page)
      const pane = page.locator('[data-pane=chat]')
      const open = () => page.locator('.bl-floating-ai').click()
      const choose = async label => {
        await pane.locator('.bl-review:enabled').click()
        await page.locator('.bl-approval-menu').getByRole('button', { name: label, exact: true }).click()
      }
      const send = async (tab, text) => {
        const prompt = tab.locator('[data-pane=chat] .bl-prompt[contenteditable=true]')
        await prompt.fill(text)
        await prompt.press('Enter')
      }
      await open()
      await choose('为我审核')
      const desktop = page.viewportSize()
      for (const width of [320, 375, 390, 410]) {
        await page.setViewportSize({ width, height: width === 320 ? 667 : 844 })
        const buttons = ['.bl-scope', '.bl-review', '.bl-model', '.bl-submit']
        for (const selector of buttons) {
          const control = pane.locator('.bl-compose-actions ' + selector).first()
          await control.waitFor()
          const rect = await control.boundingBox()
          assert.ok(rect.width >= 24 && rect.x >= 0 && rect.x + rect.width <= width + 1, width + ' ' + selector)
          if (selector === '.bl-submit') assert.ok(Math.abs(rect.width - rect.height) < 1)
          if (selector === '.bl-review' || selector === '.bl-scope') {
            assert.ok(await control.evaluate(el => {
              const r = el.getBoundingClientRect()
              return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
            }), 'the shield and source controls must remain reachable')
          }
        }
      }
      await page.setViewportSize(desktop)
      await send(page, '给我在这页面加新的子页面')
      const pending = pane.locator('.bl-plan:not(.bl-plan-done)').last()
      await pending.locator('.bl-audience-note').waitFor()
      assert.match(await pending.innerText(), /公开链接/)
      assert.equal(await pending.locator('input[type=checkbox]').count(), 0)
      assert.equal(children(await sync()), count)
      await choose('每次确认')
      assert.equal(await pending.getByRole('button', { name: '确认执行', exact: true }).count(), 1)
      assert.equal(await pending.getByRole('button', { name: '确认并授权本次对话' }).count(), 0)
      await choose('为我审核')
      const first = page.waitForResponse(r => r.url().endsWith('/api/ai') && r.request().postDataJSON()?.action === 'approve')
      await pending.getByRole('button', { name: '确认并授权本次对话' }).click()
      const chat = (await first).request().postDataJSON().rememberChat
      assert.ok(chat)
      await pane.locator('.bl-plan-done').waitFor()
      assert.equal(children(await sync()), count + 1)
      await pane.locator('.bl-chat-collapse').click()
      await pane.waitFor({ state: 'detached' })
      await open()
      await pane.locator('.bl-plan-done').waitFor()
      await send(page, '再新建一个子页')
      await pane.getByText('已按本次对话授权写入', { exact: true }).first().waitFor()
      assert.equal(children(await sync()), count + 2)
      const other = await page.context().newPage()
      await start(other)
      await other.locator('.bl-floating-ai').click()
      await other.locator('.bl-head-history').click()
      await other.locator('.bl-history-pop').getByText('给我在这页面加新的子页面', { exact: true }).click()
      await other.locator('.bl-plan-done').nth(1).waitFor()
      const revoked = page.waitForResponse(r => r.url().endsWith('/api/ai') && r.request().postDataJSON()?.action === 'forget-edit')
      await choose('每次确认')
      assert.equal((await revoked).status(), 200)
      await send(other, '再新建一个子页')
      await other.locator('.bl-plan:not(.bl-plan-done) .bl-audience-note').waitFor()
      assert.equal(children(await sync()), count + 2)
      assert.deepEqual(errors, [])
      await page.context().close()
    }, { mockAI: true })
  })
