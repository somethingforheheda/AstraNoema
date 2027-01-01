// Real toolbar, pane lifecycle and browser storage. No external model or saved credentials.
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import './pdf-evidence.mjs'
import './room-chat.mjs'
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

test('private Bot rooms opt in, preserve identities across reload and meter only requested voices', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const call = async (api, action, fields = {}) => {
      const r = await fetch(base + '/api/' + api, {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
      })
      assert.equal(r.status, 200, action)
      return r.json()
    }
    await call('ai', 'provider', {
      name: '验收模型', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
      defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
    })
    const rev = (await call('team', 'sync')).rev
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(9000)
    await page.emulateMedia({ reducedMotion:'reduce' })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    const get = name => page.getByText(name, { exact:true })
    const button = name => page.getByRole('button', {name, exact:true})
    const pane = page.locator('.bl-rooms')
    const input = pane.getByRole('textbox', { name:'群聊消息' })
    await page.goto(base + '/#/ai/')
    const plus = button('添加上下文')
    await plus.click()
    assert.equal(await get('AI 群聊').count(), 0)
    await page.keyboard.press('Escape')
    await page.goto(base + '/#/ai/rooms')
    const roomTab = page.locator('#sidebar .bl-room-tab')
    assert.equal(await roomTab.count(), 0)
    await button('前往设置').click()
    await page.getByLabel('开启 AI 群聊').check()
    await button('打开 AI 群聊').waitFor()
    await roomTab.waitFor({ state:'attached' })
    await button('打开 AI 群聊').click()
    await button('新建群聊').click()
    await pane.getByRole('textbox',{name:'群名称'}).fill('产品评审组')
    await button('定制 Bot').click()
    const dialog = page.locator('#dialog')
    await dialog.getByPlaceholder('例如成本顾问').fill('成本顾问')
    await dialog.getByPlaceholder('一句话介绍擅长的任务').fill('估算预算和时间投入')
    await dialog.getByPlaceholder('任务、输出格式和边界').fill('只计算成本，给出可验证的数字。')
    await button('保存 Bot').click()
    await pane.getByText('成本顾问', {exact:true}).first().waitFor()
    await button('创建群聊').click()
    await input.waitFor()
    await input.fill('关于会议，@策划 @审阅 @成本顾问 是否要将每周例会从 40 分钟缩短为 20 分钟？')
    await input.press('Enter')
    await get('已保存 · 本次 3 次模型调用').waitFor()
    assert.equal(await pane.locator('.bl-room-message').count(), 3)
    const url = page.url()
    assert.match(url, /#\/ai\/room-[0-9a-f]{24}$/)
    await page.reload()
    await input.waitFor()
    assert.equal(await pane.locator('.bl-room-message').count(), 3)
    await page.setViewportSize({ width: 390, height: 844 })
    await button('群成员').click()
    await button('点名 成本顾问').click()
    assert.equal(await input.inputValue(),'@成本顾问 ')
    await page.keyboard.insertText('试行前需要多少投入？')
    await button('发送').click()
    await get('已保存 · 本次 1 次模型调用').waitFor()
    const posts = pane.locator('.bl-room-message')
    assert.equal(await posts.count(), 4)
    assert.match(await posts.last().innerText(), /成本顾问/)
    assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const data = await call('ai', 'settings')
    assert.equal(data.chats.length, 0)
    assert.equal(data.rooms.length, 1)
    assert.equal(data.usage, 4)
    assert.equal((await call('team', 'sync')).rev, rev)
    await button('普通对话').click()
    await plus.click()
    await get('AI 群聊').last().click()
    await pane.getByText('产品评审组', {exact:true}).click()
    await input.waitFor()
    assert.equal(await posts.count(), 4)
    await button('AI 群聊设置').click()
    await page.getByLabel('开启 AI 群聊').uncheck()
    await plus.waitFor()
    await roomTab.waitFor({ state:'detached' })
    const closed = await call('ai', 'settings')
    assert.equal(closed.defaults.botRooms, false)
    assert.ok(!closed.rooms)
    assert.deepEqual(errors, [])
    await page.context().close()
  }, { mockAI:true })
})

test('a new Bot room can add its first model in place and hand off a reply as an unsent draft', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const call = async (action, fields = {}) => {
      const res = await fetch(base + '/api/ai', {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
      })
      assert.equal(res.status, 200, action)
      return res.json()
    }
    await call('prefs', { defaults:{ botRooms:true } })
    const {id} = await call('room-save', {
      name:'编辑室', members:['bot-reviewer', 'bot-analyst'], leader:'bot-reviewer',
    })
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(10000)
    await page.emulateMedia({reducedMotion:'reduce'})
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const button = name => page.getByRole('button', {name, exact:true})
    await page.goto(base + '/#/ai/' + id)
    const pane = page.locator('.bl-rooms')
    const prompt = pane.getByRole('textbox', {name:'群聊消息'})
    await prompt.fill('没有模型时也可以先把想法放在这里')
    assert.ok(await button('发送').isEnabled())
    const receipt = page.waitForResponse(res=>res.url().endsWith('/api/ai') &&
      res.request().postDataJSON().action==='room-post')
    await prompt.press('Enter')
    assert.equal((await receipt).status(),200)
    assert.equal((await call('room-get',{id})).messages[0].target,'human')
    await prompt.fill('@审阅 核对新的方案')
    assert.ok(await button('发送').isDisabled())
    await button('设置模型').click()
    await button('添加供应商').click()
    await page.getByPlaceholder('输入或选择模型 ID').fill('quill')
    await button('保存设置').click()
    await button('添加供应商').waitFor()
    await page.keyboard.press('Escape')
    await button('设置模型').waitFor({state:'hidden'})
    assert.equal(await prompt.inputValue(), '@审阅 核对新的方案')
    await button('发送').click()
    await pane.getByText('已保存 · 本次 1 次模型调用', {exact:true}).waitFor()
    const sent = await call('room-get', {id})
    assert.equal(sent.messages.length, 3)
    assert.equal(sent.messages[2].bot, 'bot-reviewer')
    await button('带到普通对话草稿').click()
    const draft = page.locator('[data-pane=chat] .bl-prompt[contenteditable=true]')
    await draft.waitFor()
    assert.equal((await draft.innerText()).trim(), sent.messages[2].text)
    const settings = await call('settings')
    assert.equal(settings.usage, 1)
    assert.equal(settings.chats.length, 0)
    assert.deepEqual(errors, [])
    await page.context().close()
  }, {mockAI:true})
})

test('shared Bot rooms sync invitations, free human messages, personal AI calls and removal across two sessions', async () => {
  await withWorkspace(async (base, browser) => {
    const owner = await newOwner(base)
    const call = async (headers, api, action, fields = {}) => {
      const res = await fetch(base + '/api/' + api, {
        method:'POST', headers, body:JSON.stringify({ action, ...fields }),
      })
      assert.equal(res.status, 200, action)
      return res
    }
    const invite = await (await call(owner.authenticated, 'team', 'invite', {kind:'member'})).json()
    const joined = await call(owner.headers, 'team', 'join', {
      invite:invite.code, username:'teammate', name:'陈晨', password:randomUUID(),
    })
    const peer = joined.headers.getSetCookie()[0].split(';')[0]
    const headers = {...owner.headers, Cookie:peer}
    const ai = async (actor, act, data = {}) => (await call(actor, 'ai', act, data)).json()
    for (const h of [owner.authenticated, headers]) await ai(h, 'prefs', {defaults:{botRooms:true}})
    const cost = (await ai(owner.authenticated, 'agent-save', {
      name:'预算员', instruction:'仅限创建者的指令', description:'独立测算', allowEdits:false,
    })).id
    const pages = await Promise.all([openPage(browser, base, owner.cookie), openPage(browser, base, peer)])
    const [alice, bob] = pages
    const errors = []
    await bob.setViewportSize({width:390, height:844})
    await Promise.all(pages.map(async p => {
      p.setDefaultTimeout(13000)
      await p.emulateMedia({reducedMotion:'reduce'})
      p.on('pageerror', err => errors.push(err.message))
      await p.goto(base + '/#/ai/rooms')
      await p.getByText('新建群聊',{exact:true}).waitFor()
    }))
    const btn = (page, name) => page.getByRole('button', {name, exact:true})
    const msg = page => page.getByRole('textbox', {name:'群聊消息'})
    const pane = p => p.locator('.bl-rooms')
    await btn(alice, '新建群聊').click()
    await alice.getByRole('textbox', {name:'群名称'}).fill('三月采购')
    await alice.getByLabel('陈晨', {exact:true}).check()
    await pane(alice).locator('.bl-room-choice', {hasText:'预算员'}).click()
    await alice.getByRole('textbox', {name:'预算员的群内职责'}).fill('核算总价')
    await btn(alice, '创建群聊').click()
    await msg(alice).fill('草稿还没写完')
    await btn(bob, '加入群聊').waitFor()
    assert.equal(await msg(bob).count(), 0)
    await btn(bob, '加入群聊').click()
    await pane(alice).getByText(/2 人 · /).waitFor()
    assert.equal(await msg(alice).inputValue(), '草稿还没写完')
    assert.equal(await btn(bob, '群设置').count(), 0)
    await msg(bob).fill('采购 3 套设备')
    await msg(bob).press('Enter')
    await pane(alice).getByText('采购 3 套设备', {exact:true}).waitFor()
    assert.equal(await msg(alice).inputValue(), '草稿还没写完')
    assert.match(await pane(alice).locator('.bl-room-person').innerText(), /陈晨/)
    await msg(alice).fill('每套 60 元')
    await msg(alice).press('Enter')
    await pane(bob).getByText('每套 60 元',{exact:true}).waitFor()
    assert.equal((await ai(headers,'settings')).usage, 0)
    await ai(headers, 'provider', {
      name:'验收模型', base:'https://provider.example/v1', secret:'demo-research', models:['quill'],
      defaults:{agent:{model:'quill'}},
    })
    await bob.reload()
    await btn(bob, '群成员').click()
    await btn(bob, '点名 预算员').click()
    assert.equal(await msg(bob).inputValue(),'@预算员 ')
    await bob.keyboard.insertText('算总价')
    await msg(bob).press('Enter')
    await pane(bob).getByText('已保存 · 本次 1 次模型调用', {exact:true}).waitFor()
    await pane(alice).locator('.bl-room-message').waitFor()
    assert.equal(await pane(alice).locator('.bl-room-message').count(), 1)
    assert.match(await pane(alice).locator('.bl-room-message').innerText(), /预算员/)
    assert.equal((await ai(headers, 'settings')).usage, 1)
    assert.equal((await ai(owner.authenticated, 'settings')).usage, 0)
    await msg(bob).fill('这条只发给人看')
    await msg(bob).press('Enter')
    await pane(alice).getByText('这条只发给人看', {exact:true}).waitFor()
    assert.equal((await ai(headers, 'settings')).usage, 1)
    assert.ok(await pane(bob).evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const id = bob.url().split('/').at(-1)
    const history = await ai(headers, 'room-get', {id})
    assert.equal(history.messages[3].bot, cost)
    assert.equal(history.messages.length, 5)
    await btn(alice, '群设置').click()
    await alice.getByLabel('陈晨', {exact:true}).uncheck()
    await btn(alice, '保存群设置').click()
    await btn(bob, '新建群聊').waitFor()
    assert.equal(await msg(bob).count(), 0)
    assert.equal(await pane(bob).getByText('采购 3 套设备').count(), 0)
    assert.deepEqual((await ai(headers, 'room-list')).rooms, [])
    // A second invitation into a room with history requires a separate
    // confirmation and never restores the prior membership by itself.
    await btn(alice, '群设置').click()
    await alice.getByLabel('陈晨', {exact:true}).check()
    await alice.getByRole('textbox', {name:'预算员的群内职责'}).fill('核算总价')
    await btn(alice, '保存群设置').click()
    await btn(alice, '确认邀请').waitFor()
    assert.deepEqual((await ai(headers, 'room-list')).rooms, [])
    await btn(alice, '确认邀请').click()
    await msg(alice).waitFor()
    await bob.goto(base + '/#/ai/' + id)
    await btn(bob, '加入群聊').waitFor()
    assert.equal(await pane(bob).getByText('采购 3 套设备').count(), 0)
    await btn(bob, '加入群聊').click()
    await pane(bob).getByText('采购 3 套设备', {exact:true}).waitFor()
    await btn(bob, '群成员').click()
    await btn(bob, '退出群聊').click()
    await bob.locator('#dialog').getByRole('button', {name:'退出',exact:true}).click()
    await btn(bob, '新建群聊').waitFor()
    assert.deepEqual((await ai(headers, 'room-list')).rooms, [])
    await pane(alice).getByText(/1 人 · /).waitFor()
    assert.deepEqual(errors, [])
    await Promise.all(pages.map(p => p.context().close()))
  }, {mockAI:true})
})
