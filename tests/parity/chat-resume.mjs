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

test('direct chat delegates from plain text and the plus menu, keeps the draft and replays only progress', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const call = async (api, action, fields = {}) => {
      const res = await fetch(base + '/api/' + api, {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
      })
      assert.equal(res.status, 200, action)
      return res.json()
    }
    await call('ai', 'provider', {
      name: 'fake', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
      defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
    })
    const before = await call('team', 'sync')
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(base + '/#/' + before.doc.home)
    await waitForEditor(page, before.doc.home)
    await page.locator('.bl-floating-ai').click()
    const pane = page.locator('[data-pane=chat]')
    const prompt = pane.locator('.bl-prompt[contenteditable=true]')
    await prompt.fill('新建两个子代理，分别分析收益和风险，再汇总。')
    await prompt.press('Enter')
    const summary = pane.getByText('已汇总 2 份独立报告。', { exact: true }).first()
    await summary.waitFor()
    const trace = pane.locator('.bl-trace').first()
    assert.match(await trace.locator('summary').innerText(), /2 个子代理已完成/)
    await trace.locator('summary').click()
    assert.equal(await trace.locator('.bl-trace-row').filter({ hasText: /子代理 \d · .*完成/ }).count(), 2)
    assert.doesNotMatch(await pane.innerText(), /独立报告 ·|分析中|复核中/)
    assert.equal(await pane.locator('.bl-plan').count(), 0)
    await pane.locator('.bl-chat-collapse').click()
    await pane.waitFor({ state: 'detached' })
    await page.locator('.bl-floating-ai').click()
    await summary.waitFor()
    assert.match(await trace.locator('summary').innerText(), /2 个子代理已完成/)
    await page.setViewportSize({ width: 390, height: 844 })
    await prompt.fill('分析这份方案')
    await pane.getByRole('button', { name: '添加上下文', exact: true }).click()
    await page.getByText('子代理协作', { exact: true }).click()
    await page.getByText('3 个子代理', { exact: true }).click()
    assert.match(await prompt.textContent(), /请启动 3 个临时子代理.*分析这份方案/s)
    await prompt.press('Enter')
    await pane.getByText('已汇总 3 份独立报告。', { exact: true }).first().waitFor()
    const last = pane.locator('.bl-trace').last()
    assert.match(await last.locator('summary').innerText(), /3 个子代理已完成/)
    assert.ok(await last.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.equal((await call('team', 'sync')).rev, before.rev)
    assert.deepEqual(errors, [])
    await page.context().close()
  }, { mockAI: true })
})

test('the open AI pane follows a text selection without attaching the rest of the note', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const call = async (api, action, fields = {}) => {
      const response = await fetch(base + '/api/' + api, {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
      })
      assert.equal(response.status, 200, action)
      return response.json()
    }
    await call('ai', 'provider', {
      name: 'fake', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
      defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
    })
    const start = await call('team', 'sync'), now = Date.now()
    const note = (id, html) => ({
      id, title: '手记', parent: null, props: {}, created: now, updated: now,
      blocks: [{ id: 'intro', type: 'text', html }, { id: 'rest', type: 'text', html: '未选中的其他段落' }],
    })
    await call('team', 'commit', {
      since: start.rev, access: start.access, versions: { pages: {}, dbs: {} }, request: 'text-selection-fixture',
      delta: { pages: { garden: note('garden', '前言🐱<strong>春天</strong>来了，春天来了。'), next: note('next', '第二页') }, dbs: {} },
    })
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(6500)
    const errors = [], requests = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => {
      if (r.url().endsWith('/api/ai') && r.postDataJSON()?.action === 'generate') requests.push(r.postDataJSON())
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(base + '/#/garden')
    await waitForEditor(page, 'garden')
    const pane = page.locator('[data-pane=chat]')
    const prompt = pane.locator('.bl-prompt[contenteditable=true]')
    const chip = pane.locator('.bl-selection-chip')
    const block = page.locator('#scroll [data-bid=intro] .rich').first()
    const select = async which => {
      await block.evaluate((el, which) => {
        el.focus()
        const first = el.querySelector('strong').firstChild, tail = el.lastChild
        if (which === 'first') getSelection().setBaseAndExtent(tail, 2, first, 0)
        else if (which === 'second') getSelection().setBaseAndExtent(tail, 3, tail, 7)
        else getSelection().collapse(tail, 1)
      }, which)
    }
    await page.locator('.bl-floating-ai').click()
    await prompt.fill('帮我解释这段话')
    await select('first')
    await chip.waitFor()
    assert.match(await chip.textContent(), /春天来了/)
    assert.equal(await pane.locator('.bl-scope').innerText(), '选文')
    assert.equal(await pane.getByRole('button', { name: '总结选区' }).count(), 1)
    await prompt.click()
    assert.ok(await page.evaluate(() => !CSS.highlights || CSS.highlights.has('bl-chat-selection')))
    await chip.locator('button').first().click()
    assert.equal(await page.locator('.bl-selection-preview').innerText(), '春天来了')
    await page.keyboard.press('Escape')
    await pane.getByRole('button', { name: '移除选中文字' }).click()
    await chip.waitFor({ state: 'detached' })
    assert.equal(await prompt.innerText(), '帮我解释这段话')
    assert.equal(await pane.locator('.bl-scope').innerText(), '不附页')
    assert.ok(await page.evaluate(() => !CSS.highlights?.has('bl-chat-selection')))
    const rect = await block.locator('strong').boundingBox()
    const y = rect.y + rect.height / 2
    await page.mouse.move(rect.x + 1, y)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width - 1, y, { steps: 6 })
    await page.mouse.up()
    await chip.waitFor()
    assert.equal(await chip.textContent(), '春天')
    await select('caret')
    await chip.waitFor({ state: 'detached' })
    await select('second')
    await chip.waitFor()
    await prompt.click()
    assert.equal(requests.length, 0)
    const sent = page.waitForResponse(r => r.url().endsWith('/api/ai') && r.request().postDataJSON()?.action === 'generate')
    await prompt.press('Enter')
    assert.equal((await sent).status(), 200)
    assert.equal(requests.length, 1)
    const request = requests[0]
    assert.equal(request.originPage, 'garden')
    assert.equal(request.selected, '春天来了')
    assert.deepEqual(request.textSelection, { blockId: 'intro', start: 8, end: 12 })
    assert.deepEqual(request.pages, [])
    assert.deepEqual(request.dbs, [])
    assert.equal(request.wholePage, undefined)
    assert.equal(request.blockIds, undefined)
    assert.doesNotMatch(JSON.stringify(request), /前言|其他段落|<strong>/)
    const replace = pane.getByRole('button', { name: '替换选区', exact: true })
    await replace.waitFor()
    await chip.waitFor({ state: 'detached' })
    assert.equal(await pane.locator('.bl-bubble .bl-attached-names').textContent(), '春天来了')
    const replacement = await pane.locator('.bl-message .bl-prose').first().textContent()
    assert.ok(replacement)
    await replace.click()
    await page.waitForFunction(
      expected => document.querySelector('#scroll [data-bid=intro] .rich')?.textContent === expected,
      '前言🐱春天来了，' + replacement + '。',
    )
    assert.equal(await block.locator('strong').textContent(), '春天')
    await pane.locator('.bl-chat-collapse').click()
    await pane.waitFor({ state: 'detached' })
    // Selecting first and then opening the pane uses the same narrow scope.
    await select('first')
    await page.locator('.bl-floating-ai').click()
    await chip.waitFor()
    const quick = page.waitForRequest(r => r.url().endsWith('/api/ai') && r.postDataJSON()?.action === 'generate')
    await pane.getByRole('button', { name: '总结选区' }).click()
    const summary = (await quick).postDataJSON()
    assert.match(summary.prompt, /总结选中文字/)
    assert.equal(summary.selected, '春天来了')
    assert.deepEqual(summary.textSelection, { blockId: 'intro', start: 3, end: 7 })
    assert.deepEqual(summary.pages, [])
    assert.equal(summary.wholePage, undefined)
    await chip.waitFor({ state: 'detached' })
    await select('first')
    await chip.waitFor()
    await page.evaluate(() => { location.hash = '#/next' })
    await waitForEditor(page, 'next')
    await chip.waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    await page.context().close()
  }, { mockAI: true })
})
