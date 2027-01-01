// An isolated Rust service, ordinary browser input, and the fixture model only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, withWorkspace } from './browser.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const text = (root, name) => root.getByText(name, { exact: true })

function conversation(run, { shared = false, peerName = '阿信' } = {}) {
  return withWorkspace(
    async (base, browser) => {
      const owner = await newOwner(base)
      const errors = []
      async function call(headers, api, action, data = {}) {
        const r = await fetch(base + '/api/' + api, {
          method: 'POST',
          headers,
          body: JSON.stringify({ action, ...data }),
        })
        assert.equal(r.status, 200, action)
        return r
      }
      const ai = async (act, data) => (await call(owner.authenticated, 'ai', act, data)).json()
      await ai('provider', {
        name: '本地模型',
        base: 'https://provider.example/v1',
        secret: 'demo-writing',
        models: ['quill'],
        defaults: { agent: { model: 'quill' }, botRooms: true },
      })
      let other
      const humans = []
      if (shared) {
        const { code } = await (await call(owner.authenticated, 'team', 'invite', { kind: 'member' })).json()
        const r = await call(owner.headers, 'team', 'join', {
          invite: code,
          username: 'other',
          password: randomUUID(),
          name: peerName,
        })
        other = r.headers.getSetCookie()[0].split(';')[0]
        const peer = { ...owner.headers, Cookie: other }
        humans.push((await (await call(peer, 'team', 'me')).json()).user.id)
        await call(peer, 'ai', 'prefs', { defaults: { botRooms: true } })
      }
      const room = await ai('room-save', {
        name: '小组',
        members: ['bot-analyst', 'bot-reviewer'],
        leader: 'bot-analyst',
        humans,
      })
      if (other) await call({ ...owner.headers, Cookie: other }, 'ai', 'room-join', { id: room.id })
      const history = () => ai('room-get', { id: room.id })
      async function open(cookie = owner.cookie) {
        const page = await openPage(browser, base, cookie)
        page.setDefaultTimeout(12000)
        page.on('pageerror', error => errors.push(error.message))
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await page.goto(base + '/#/ai/' + room.id)
        const pane = page.locator('.bl-room-chat')
        const box = pane.getByRole('textbox', { name: '群聊消息' })
        const say = async s => {
          await box.fill(s)
          await box.press('Enter')
        }
        await box.waitFor()
        return { page, pane, box, say, btn: name => button(pane, name) }
      }
      await run({ base, ai, room, open, other, history })
      assert.deepEqual(errors, [])
    },
    { mockAI: true },
  )
}

test('group IM delivers rapid posts before any answer and only invites explicit recipients', () =>
  conversation(
    async ({ ai, open, other, history }) => {
      const { page, pane, box, btn } = await open()
      const peer = await open(other)
      const wait = Promise.withResolvers()
      const requests = []
      await page.route('**/api/ai', async route => {
        const data = route.request().postDataJSON()
        if (data.action === 'generate') {
          requests.push(data)
          if (requests.length === 1) await wait.promise
        }
        await route.continue()
      })
      try {
        await box.fill('给个意见，@策划 @审阅 帮忙看看')
        await box.press('Enter')
        await btn('停止').waitFor()
        assert.equal(await box.inputValue(), '')
        assert.ok((await box.isEditable()) && (await btn('发送').isVisible()))
        await text(peer.pane, '给个意见，@策划 @审阅 帮忙看看').waitFor()
        await box.fill('@审')
        await page.getByRole('option', { name: /审阅/ }).waitFor()
        await box.press('Tab')
        assert.equal(await box.inputValue(), '@审阅 ')
        await box.pressSequentially('OK?')
        await btn('发送').click()
        await text(peer.pane, '@审阅 OK?').waitFor()
        await btn('取消排队').waitFor()
        await peer.say('我也补充一句')
        await text(pane, '我也补充一句').waitFor()
        await box.fill('保留这份草稿')
        const first = (await history()).messages
        assert.equal(first.length, 3)
        assert.deepEqual(
          first.map(m => m.target),
          [['bot-analyst', 'bot-reviewer'], 'bot-reviewer', 'human'],
        )
        assert.ok(first.every(m => !('turns' in m) && !('summarize' in m)))
        assert.equal(requests.length, 1)
        await btn('全部群聊').click()
        await page.locator('.bl-room-link').filter({ hasText: '小组' }).click()
        await box.waitFor()
        assert.equal(await box.inputValue(), '保留这份草稿')
        wait.resolve()
        await peer.pane.locator('.bl-room-message').nth(2).waitFor()
        await pane.locator('.bl-room-message').nth(2).waitFor()
        const messages = (await history()).messages
        assert.equal(requests.length, 2)
        assert.deepEqual(
          requests.map(r => r.post),
          first.slice(0, 2).map(m => m.nonce),
        )
        assert.deepEqual(
          messages.slice(3).map(m => m.source),
          [first[0].key, first[0].key, first[1].key],
        )
        assert.equal((await ai('settings')).usage, 3)
        assert.equal(await pane.locator('.bl-room-question').count(), 2)
        assert.equal(await box.inputValue(), '保留这份草稿')
      } finally {
        wait.resolve()
      }
    },
    { shared: true },
  ))

test('group IM retries a lost receipt, a cancelled answer and a failed model without duplicating text', () =>
  conversation(async ({ ai, open, history }) => {
    const { page, pane, say, box, btn } = await open()
    const attempts = []
    let answers = 0
    const held = Promise.withResolvers()
    await page.route('**/api/ai', async route => {
      const data = route.request().postDataJSON()
      if (data.action === 'room-post') {
        attempts.push(data)
        if (attempts.length === 1) {
          // Persist the first message but lose its acknowledgment.
          const response = await route.fetch()
          assert.equal(response.status(), 200)
          return route.abort('failed')
        }
      }
      if (data.action === 'generate') {
        answers++
        if (answers === 1) {
          await held.promise
          return route.abort()
        }
        if (answers === 2) return route.fulfill({ status: 503, json: { error: '稍后再试' } })
      }
      await route.continue()
    })
    try {
      await say('@策划 第一条')
      await btn('重试发送').waitFor()
      await box.fill('另一条草稿')
      await btn('重试发送').click()
      await btn('停止').waitFor()
      assert.equal(attempts[0].nonce, attempts[1].nonce)
      assert.equal(await box.inputValue(), '另一条草稿')
      await say('@审阅 暂不需要回答')
      await btn('取消排队').click()
      await box.fill('只想留这句')
      await btn('停止').click()
      held.resolve()
      const prior = pane.locator('.bl-room-question').first()
      await button(prior, '重新回复').click()
      await text(prior, '稍后再试').waitFor()
      await button(prior, '重试回复').click()
      await text(pane, '已保存 · 本次 1 次模型调用').waitFor()
      assert.equal(answers, 3)
      assert.equal((await ai('settings')).usage, 1)
      assert.equal(await box.inputValue(), '只想留这句')
      assert.equal(await pane.locator('.bl-room-question').count(), 2)
      const messages = (await history()).messages
      assert.equal(messages.length, 3)
      assert.equal(messages.at(-1).source, messages[0].key)
      assert.ok(await box.isEditable())
    } finally {
      held.resolve()
    }
  }))

test('group IM supports Chinese composition, multiline text, emoji, quote menus, @ and compact members', () =>
  conversation(async ({ open, history, ai }) => {
    const { page, box, btn, pane, say } = await open()
    await box.fill('@')
    await page.getByRole('listbox', { name: '点名成员' }).waitFor()
    await box.press('Escape')
    assert.equal(await box.inputValue(), '@')
    assert.equal(await btn('发言设置').count(), 0)
    assert.equal(await page.getByLabel('追加汇总').count(), 0)
    assert.equal(await pane.getByRole('combobox').count(), 0)
    await box.fill('@')
    await box.press('ArrowDown')
    await box.press('Enter')
    assert.equal(await box.inputValue(), '@审阅 ')
    await box.dispatchEvent('compositionstart')
    await box.press('Enter')
    await box.dispatchEvent('compositionend')
    assert.equal(await pane.locator('.bl-room-question').count(), 0)
    await box.fill('@审阅 复核')
    await box.press('Shift+Enter')
    await btn('表情').click()
    const emoji = page.locator('#pop .emoji-btn').first()
    const ch = await emoji.innerText()
    await emoji.click()
    assert.equal(await box.inputValue(), '@审阅 复核\n' + ch)
    await box.press('Enter')
    const answer = pane.locator('.bl-room-message').first()
    await answer.waitFor()
    await answer.locator('.bl-room-bubble').click({ button: 'right' })
    await text(page.locator('#pop'), '引用回复').click()
    await btn('取消引用').click()
    await page.setViewportSize({ width: 360, height: 690 })
    await btn('群成员').click()
    await btn('点名 策划').waitFor()
    await page.keyboard.press('Escape')
    await btn('点名 策划').waitFor({ state: 'hidden' })
    const bubble = answer.locator('.bl-room-bubble')
    const finger = (event, x, y) =>
      bubble.dispatchEvent('pointer' + event, {
        pointerType: 'touch',
        pointerId: 5,
        isPrimary: true,
        clientX: x,
        clientY: y,
      })
    await finger('down', 190, 70)
    await finger('move', 111, 150)
    await finger('up', 111, 154)
    assert.equal(await btn('取消引用').count(), 0)
    await finger('down', 190, 70)
    await finger('move', 110, 73)
    await finger('up', 109, 74)
    await btn('取消引用').click()
    await button(answer, '消息操作').click()
    await text(page.locator('#pop'), '引用回复').click()
    await say('解释一下')
    await pane.locator('.bl-room-message').nth(1).waitFor()
    const messages = (await history()).messages
    assert.equal(messages[2].quote.key, messages[1].key)
    assert.equal(messages[2].target, 'bot-reviewer')
    assert.equal(messages[3].bot, 'bot-reviewer')
    assert.equal((await ai('settings')).usage, 2)
    assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await pane.locator('.bl-room-question .bl-room-reference').click()
    await pane.locator('.bl-room-message.is-highlighted').waitFor()
  }))

test('group IM anchors loaded history and only follows new messages when reading at the bottom', () =>
  conversation(
    async ({ ai, open, history, other, room }) => {
      let { edited } = await history()
      for (let i = 1; i <= 65; i++) {
        const result = await ai('room-post', { id: room.id, expected: edited, prompt: '记录 ' + i })
        edited = result.edited
      }
      const { pane, btn, page } = await open()
      const scroller = pane.locator('.bl-pane-body')
      await scroller.evaluate(el => {
        el.scrollTop = 0
      })
      await btn('回到最新消息').waitFor()
      const anchor = text(pane, '记录 6')
      const before = (await anchor.boundingBox()).y
      await btn('加载更早的消息').click()
      await text(pane, '记录 1').waitFor()
      assert.ok(Math.abs((await anchor.boundingBox()).y - before) < 3)
      assert.equal(await pane.locator('.bl-room-question').count(), 65)
      const peer = await open(other)
      await peer.say('这是新消息')
      await text(pane, '这是新消息').waitFor()
      await btn('1 条新消息').waitFor()
      assert.ok(Math.abs((await anchor.boundingBox()).y - before) < 3)
      await btn('1 条新消息').click()
      await page.waitForFunction(() => {
        const el = document.querySelector('.bl-room-chat .bl-pane-body')
        return el && el.scrollHeight - el.clientHeight - el.scrollTop < 3
      })
      await peer.say('继续发')
      await text(pane, '继续发').waitFor()
      assert.ok(await scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 3))
    },
    { shared: true },
  ))

test('group IM keeps a draft per room, marks new replies and addresses multiple Bot mentions without extra routing', () =>
  conversation(
    async ({ ai, open, history, other }) => {
      await ai('room-save', { name: '第二组', members: ['bot-analyst', 'bot-reviewer'], leader: 'bot-analyst' })
      const { page, pane, box, btn } = await open()
      const peer = await open(other)
      await peer.say('还需要一条补充吗')
      await text(pane, '还需要一条补充吗').waitFor()
      await btn('全部群聊').click()
      await page.locator('.bl-room-link').filter({ hasText: '还需要一条补充吗' }).waitFor()
      await peer.say('补充信息')
      await button(page, '小组，有新消息').click()
      await text(pane, '补充信息').waitFor()
      await pane.locator('.bl-room-person .bl-room-at').last().click()
      assert.equal(await box.inputValue(), '@阿信 ')
      await box.fill('这段话属于小组')
      await btn('全部群聊').click()
      await page.locator('.bl-room-link').filter({ hasText: '[草稿] 这段话属于小组' }).waitFor()
      await button(page, '第二组').click()
      await box.waitFor()
      assert.equal(await box.inputValue(), '')
      await box.fill('别发到其他群')
      await btn('全部群聊').click()
      await button(page, '小组').click()
      assert.equal(await box.inputValue(), '这段话属于小组')
      await box.fill('@策')
      await box.press('Tab')
      await page.keyboard.insertText('@审')
      await box.press('Enter')
      assert.equal(await box.inputValue(), '@策划 @审阅 ')
      await box.press('Enter')
      await text(pane, '已保存 · 本次 2 次模型调用').waitFor()
      const data = (await history()).messages
      assert.deepEqual(
        data.slice(-2).map(m => m.bot),
        ['bot-analyst', 'bot-reviewer'],
      )
      assert.equal((await ai('settings')).usage, 2)
    },
    { shared: true },
  ))

test('group IM preserves unacknowledged text for review when the audience changes', () =>
  conversation(
    async ({ ai, room, history, open }) => {
      const { page, pane, say, box, btn } = await open()
      const blocked = Promise.withResolvers()
      const hold = Promise.withResolvers()
      let posts = 0
      await page.route('**/api/ai', async route => {
        if (route.request().postDataJSON().action === 'room-post') {
          posts++
          blocked.resolve()
          await hold.promise
          return route.abort()
        }
        await route.continue()
      })
      try {
        await say('只想跟原来的成员说')
        await blocked.promise
        await box.fill('新草稿')
        await ai('room-save', {
          id: room.id,
          name: '成员已调整',
          members: ['bot-analyst', 'bot-reviewer'],
          leader: 'bot-analyst',
          expected: (await history()).edited,
          humans: [],
        })
        await text(pane, '群设置已变更，请核对后重新发送').waitFor()
        assert.equal(await btn('重试发送').count(), 0)
        assert.equal(await box.inputValue(), '新草稿')
        assert.equal(await pane.getByRole('combobox').count(), 0)
        assert.equal(await pane.locator('.bl-room-tools .bl-sub').isVisible(), false)
        hold.resolve()
        await btn('重新编辑').click()
        assert.equal(await box.inputValue(), '新草稿\n只想跟原来的成员说')
        assert.equal((await history()).messages.length, 0)
        assert.equal(posts, 1)
        assert.equal((await ai('settings')).usage, 0)
      } finally {
        hold.resolve()
      }
    },
    { shared: true },
  ))

test('group IM opens inline suggestions at the real caret and only sends current mentions', () =>
  conversation(
    async ({ ai, open, history }) => {
      const { page, pane, box, btn } = await open()
      const list = pane.getByRole('listbox', { name: '点名成员' })
      const choose = name => list.getByRole('option', { name })
      await box.click()
      await box.press('Shift+Digit2')
      await list.waitFor()
      assert.equal(await list.getByRole('option').count(), 3)
      assert.equal(await list.getByText(/负责人|全员|汇总|自动/).count(), 0)
      await box.press('Escape')
      await box.fill('请看，')
      await box.press('Shift+Digit2')
      await list.waitFor()
      await page.keyboard.insertText('审')
      await choose(/审阅/).click()
      assert.equal(await box.inputValue(), '请看，@审阅 ')
      await page.keyboard.insertText('帮忙核对')
      const post = page.waitForRequest(r => r.url().endsWith('/api/ai') && r.postDataJSON().action === 'room-post')
      await box.press('Enter')
      const sent = (await post).postDataJSON()
      assert.equal(sent.target, 'bot-reviewer')
      assert.ok(!('turns' in sent) && !('summarize' in sent))
      await pane.locator('.bl-room-message').waitFor()
      assert.deepEqual(await pane.locator('.bl-room-question .bl-room-tag').allInnerTexts(), ['@审阅'])
      assert.equal((await history()).messages.at(-1).bot, 'bot-reviewer')
      await box.fill('我想问这个想法怎么样？')
      await box.evaluate(el => el.setSelectionRange(3, 3))
      await box.dispatchEvent('compositionstart')
      await page.keyboard.insertText('＠')
      await box.dispatchEvent('compositionend', { data: '＠' })
      await list.waitFor()
      await box.press('Tab')
      assert.equal(await box.inputValue(), '我想问@策划 这个想法怎么样？')
      await box.evaluate(el => el.setSelectionRange(3, 7))
      await box.press('Backspace')
      assert.equal(await box.inputValue(), '我想问这个想法怎么样？')
      await box.press('Enter')
      await pane
        .locator('.bl-room-question')
        .nth(1)
        .locator('.bl-room-delivery:empty')
        .waitFor({ state: 'attached' })
      assert.equal((await history()).messages.at(-1).target, 'human')
      await box.fill('AI2')
      await box.press('Shift+Digit2')
      await choose(/策划/).click()
      assert.equal(await box.inputValue(), 'AI2 @策划 ')
      // Back across the delimiter and both Chinese characters to the @.
      for (let i = 0; i < 3; i++) await box.press('ArrowLeft')
      await list.waitFor()
      await choose(/审阅/).click()
      await page.keyboard.insertText('确认')
      assert.equal(await box.inputValue(), 'AI2 @审阅 确认')
      await box.fill('联系 lin.test@example.org')
      assert.equal(await list.isVisible(), false)
      await box.fill('麻烦@')
      await list.waitFor()
      await box.press('Escape')
      assert.equal(await list.isVisible(), false)
      await btn('点名成员').click()
      await choose(/阿信/).click()
      assert.equal(await box.inputValue(), '麻烦@阿信 ')
      await page.keyboard.insertText('和@审阅，看看是否可行。')
      await box.press('Enter')
      await pane.locator('.bl-room-message').nth(1).waitFor()
      const data = (await history()).messages
      assert.deepEqual(
        data.map(m => m.target ?? m.bot),
        ['bot-reviewer', 'bot-reviewer', 'human', 'bot-reviewer', 'bot-reviewer'],
      )
      assert.equal((await ai('settings')).usage, 2)
      assert.equal(await pane.locator('.bl-room-question').last().locator('.bl-room-tag').count(), 2)
      await btn('群设置').click()
      assert.equal(await page.getByText(/选择负责人|负责人汇总|按选择顺序发言|自动选人/).count(), 0)
    },
    { shared: true },
  ))

test('group IM compact mention list supports touch selection and a personal opt-in for unaddressed shared text', () =>
  conversation(
    async ({ ai, open, other, history }) => {
      const { page, box, pane, btn, say } = await open()
      await page.setViewportSize({ width: 360, height: 690 })
      const peer = await open(other)
      await box.fill('这条给同事@')
      const list = pane.getByRole('listbox', { name: '点名成员' })
      await list.getByRole('option', { name: /阿信/ }).click()
      await page.keyboard.insertText('看一下')
      await btn('发送').click()
      await text(peer.pane, '这条给同事@阿信 看一下').waitFor()
      assert.equal(await peer.pane.locator('.bl-room-tag').innerText(), '@阿信')
      assert.equal((await ai('settings')).usage, 0)
      await btn('AI 群聊设置').click()
      const opt = page.getByLabel('让 Bot 在多人群里也能主动接我的话')
      await opt.waitFor()
      assert.ok(!(await opt.isChecked()))
      const changed = page.waitForResponse(
        r => r.url().endsWith('/api/ai') && r.request().postDataJSON().action === 'prefs',
      )
      await opt.check()
      assert.equal((await changed).status(), 200)
      await page.keyboard.press('Escape')
      await say('对这个安排有什么建议？')
      await text(pane, '已保存 · 本次 2 次模型调用').waitFor()
      await say('我想再问问@阿信 怎么样')
      await text(peer.pane, '我想再问问@阿信 怎么样').waitFor()
      const messages = (await history()).messages
      assert.equal(messages[1].target, 'natural')
      assert.equal(messages.at(-1).target, 'human')
      assert.equal((await ai('settings')).usage, 2)
      assert.equal(await pane.locator('.bl-room-message').count(), 2)
      assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    },
    { shared: true },
  ))

test('group IM distinguishes a Bot and a human with the same display name on both sides', () =>
  conversation(
    async ({ ai, open, other, history }) => {
      const { page, box, pane, say } = await open()
      const peer = await open(other)
      await say('我想问@策划 你觉得呢？')
      await text(peer.pane, '我想问@策划 你觉得呢？').waitFor()
      assert.equal((await ai('settings')).usage, 0)
      await box.fill('再问问@策')
      const list = pane.getByRole('listbox', { name: '点名成员' })
      assert.equal(await list.getByRole('option').count(), 2)
      await list.getByRole('option', { name: /Bot/ }).click()
      assert.equal(await box.inputValue(), '再问问@策划（Bot） ')
      await page.keyboard.insertText('你的意见呢？')
      await box.press('Enter')
      await peer.pane.locator('.bl-room-message').waitFor()
      assert.deepEqual(await peer.pane.locator('.bl-room-tag').allInnerTexts(), ['@策划', '@策划（Bot）'])
      assert.deepEqual(
        (await history()).messages.map(m => m.target ?? m.bot),
        ['human', 'bot-analyst', 'bot-analyst'],
      )
      assert.equal((await ai('settings')).usage, 1)
    },
    { shared: true, peerName: '策划' },
  ))

test('group IM sidebar follows opt-in, shows Bot memory and isolates short context when resetting', () =>
  conversation(async ({ open, ai, history, base, room }) => {
    const { page, box, pane } = await open()
    const side = page.locator('#sidebar')
    const tab = button(side, 'AI 群聊')
    const main = page.locator('#main > .bl-rooms')
    const go = async label => button(main, label).click()
    const profile = bot => ai('room-profile', { bot })
    await tab.waitFor()
    assert.equal(await tab.getAttribute('aria-pressed'), 'true')
    await page.goto(base + '/')
    await tab.waitFor()
    assert.equal(await tab.getAttribute('aria-pressed'), 'false')
    await tab.click()
    await button(main, '新建群聊').waitFor()
    assert.ok(page.url().endsWith('#/ai/rooms'))
    assert.equal(await main.locator('.bl-bot-card').count(), 3)
    await button(side, '打开群聊 小组').click()
    await box.fill('@策划 记住：我的栏目叫晨光')
    await box.press('Enter')
    await text(pane, '策划 已加入长期记忆 · 本次 1 次模型调用').waitFor()
    await box.fill('未发出的稿子')
    await go('策划的记忆与技能')
    await button(main, '清空短期记忆').waitFor()
    assert.equal(await main.locator('.bl-memory-item').count(), 2)
    await go('清空短期记忆')
    await button(page.locator('#dialog'), '清空').click()
    await text(main, '暂无短期记忆').waitFor()
    assert.equal((await history()).messages.length, 2)
    assert.equal((await ai('room-context', { id: room.id, bot: 'bot-reviewer' })).recent.length, 2)
    await go('长期记忆')
    await text(main, '我的栏目叫晨光').waitFor()
    assert.deepEqual((await profile('bot-reviewer')).memories, [])
    await go('编辑记忆')
    await page.getByLabel('记忆内容').fill('栏目改名晨曦')
    await page.getByLabel('在多人群也可使用').check()
    await go('保存记忆')
    await text(main, '栏目改名晨曦').waitFor()
    await page.reload()
    await go('长期记忆')
    await text(main, '栏目改名晨曦').waitFor()
    await go('返回群聊')
    await box.waitFor()
    await box.fill('保留草稿')
    await button(side, '管理 策划').click()
    await go('删除记忆')
    await button(page.locator('#dialog'), '删除').click()
    await text(main, '还没有记忆').waitFor()
    await button(side, '打开群聊 小组').click()
    await box.waitFor()
    assert.equal(await box.inputValue(), '保留草稿')
    assert.equal((await ai('settings')).usage, 1)
  }))

test('group IM marketplace imports private Markdown, publishes workspace skills and equips one Bot at a time', () =>
  conversation(
    async ({ open, other, ai }) => {
      const { page } = await open()
      const peer = await open(other)
      const main = page.locator('#main > .bl-rooms')
      const go = async label => button(main, label).click()
      const visit = async page => {
        await button(page.locator('#sidebar'), '技能市场').click()
        await page.locator('.bl-market-grid').waitFor()
        assert.ok(page.url().endsWith('#/ai/skills'))
      }
      const profile = bot => ai('room-profile', { bot })
      await visit(page)
      const field = name => main.getByLabel(name, { exact: true })
      await go('新建技能')
      assert.equal(await button(main, '工作区公开').getAttribute('aria-pressed'), 'true')
      await field('技能名称').fill('市集招牌')
      await field('适用场景').fill('撰写活动口号')
      await field('Markdown 指令').fill('用十二个字描述活动。')
      await go('保存技能')
      await go('为「市集招牌」选择 Bot')
      await go('添加到策划')
      await button(main, '从策划移除技能').waitFor()
      await go('返回市场')
      await main.locator('input[type=file]').setInputFiles({
        name: 'SKILL.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('---\nname: personal-weekly\ndescription: 编写我的周报\n---\n\n使用三个短句。'),
      })
      await button(main, '工作区公开').waitFor()
      assert.equal(await button(main, '工作区公开').getAttribute('aria-pressed'), 'true')
      assert.equal((await ai('settings')).skills.filter(x => !x.builtin).length, 1)
      await go('私密')
      await main.getByText('仅自己可见', { exact: true }).waitFor()
      await go('保存技能')
      await button(main, '查看技能 personal-weekly').waitFor()
      const items = (await ai('settings')).skills.filter(x => !x.builtin)
      assert.equal(items.length, 2)
      const id = items.find(x => x.name === '市集招牌').id
      assert.equal(items.find(x => x.id === id).workspace, true)
      assert.equal(items.find(x => x.id !== id).workspace, false)
      assert.deepEqual((await profile('bot-analyst')).skills, [id])
      assert.deepEqual((await profile('bot-reviewer')).skills, [])
      await visit(peer.page)
      const guest = peer.page.locator('#main > .bl-market')
      await button(guest, '查看技能 市集招牌').waitFor()
      assert.equal(await button(guest, '查看技能 personal-weekly').count(), 0)
      await button(guest, '查看技能 市集招牌').click()
      assert.equal(await button(guest, '编辑技能').count(), 0)
      await page.reload()
      await go('已添加')
      assert.equal(await main.locator('.bl-market-card').count(), 1)
      await go('查看技能 市集招牌')
      await go('编辑技能')
      await go('私密')
      await go('保存技能')
      await button(main, '查看技能 市集招牌').waitFor()
      await peer.page.reload()
      await guest.locator('.bl-market-grid').waitFor()
      assert.equal(await button(guest, '查看技能 市集招牌').count(), 0)
      await button(page.locator('#sidebar'), '管理 策划').click()
      await go('技能')
      await go('移除技能 市集招牌')
      await button(main, '添加技能 市集招牌').waitFor()
      assert.deepEqual((await profile('bot-analyst')).skills, [])
      await page.setViewportSize({ width: 360, height: 690 })
      await go('逛技能市场')
      await go('新建技能')
      const pos = await button(main, '私密').boundingBox()
      assert.ok(pos.y > 0 && pos.y + pos.height < 600)
      assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      assert.equal((await ai('settings')).usage, 0)
    },
    { shared: true },
  ))
