import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchIsolated } from '../headless.mjs'
import { actor, fixture, mockImage } from './site-fixture.mjs'

let browser
before(async () => { browser = await launchIsolated(['--host-resolver-rules=MAP * ~NOTFOUND']) })
after(async () => { await browser?.close() })

test('AstraNoema labels follow the existing language preference without changing the login flow', async t => {
  const { page, go, button, field, calls, width } = await fixture(t, browser)
  for (const [lang, size, heading, tagline, title, action] of [
    ['zh', 320, '登录星念笔记', '会思考的工作空间。', '星念笔记 · AstraNoema', '登录'],
    ['zh', 1280, '登录星念笔记', '会思考的工作空间。', '星念笔记 · AstraNoema', '登录'],
    ['en', 320, 'Sign in to AstraNoema', 'A workspace that thinks.', 'AstraNoema · 星念笔记', 'Sign in'],
  ]) {
    await page.setViewportSize({ width: size, height: 700 })
    if (lang === 'en') await page.evaluate(() => localStorage.setItem('boundless-appearance', JSON.stringify({ lang: 'en' })))
    await go('/', { registration: 'open' })
    await button(action).waitFor()
    assert.equal(await page.title(), title)
    assert.equal(await page.locator('h1').innerText(), heading)
    assert.equal(await page.locator('.bl-auth > .bl-sub').innerText(), tagline)
    assert.match(await page.locator('.bl-signature').innerText(), /星念笔记\s*· AstraNoema/)
    assert.equal(await field('username').evaluate(el => document.activeElement === el), true)
    await page.keyboard.press('Tab')
    assert.equal(await field('password').evaluate(el => document.activeElement === el), true)
    await width('.bl-gate')
    await width('.bl-auth')
  }
  assert.deepEqual(calls, [])
})

test('registration policy gates signup, including direct links and invitations', async t => {
  const { page, go, button, field, calls } = await fixture(t, browser)
  for (const registration of [undefined, 'closed', 'invite']) {
    await go('/#register', { registration })
    await button('登录').waitFor()
    assert.equal(await button('注册账号').count(), 0)
  }
  await go('/#join=sample', { registration: 'closed' })
  await button('登录').waitFor()
  assert.equal(await button('加入工作区').count(), 0)
  await go('/#join=sample', { registration: 'invite' })
  await button('加入工作区').waitFor()
  assert.equal(await field('password').getAttribute('autocomplete'), 'new-password')
  await go('/', { registration: 'open', ready: false })
  await button('创建并进入').waitFor()
  await go('/', { registration: 'open', claim: true, hasPassword: true })
  await button('认领并进入').waitFor()
  assert.equal(await field('password').getAttribute('autocomplete'), 'current-password')
  assert.equal(await page.locator('[type=email]').count(), 0)
  assert.deepEqual(calls, [])
})

test('public signup has no share data and leaves the anonymous editor open', async t => {
  const { page, go, button, opened, calls, width } = await fixture(t, browser)
  const guest = { actor: { id: 'visitor', name: 'Guest', kind: 'anonymous' }, public: true }
  await page.setViewportSize({ width: 320, height: 568 })
  for (const registration of ['closed', 'invite', 'open']) {
    await go('/w/example/s/sample/#/doc', { ...guest, registration })
    await opened()
    await button('用我的账号打开').waitFor()
    await width('#bar')
    assert.equal(await button('注册').count(), Number(registration === 'open'))
  }
  await button('注册').click()
  assert.deepEqual(await page.evaluate(() => window.opened), [['/#register', '_blank', 'noopener,noreferrer']])
  await button('更多操作').click()
  await button('注册账号').click()
  assert.equal(await page.evaluate(() => window.opened.length), 2)
  assert.deepEqual(calls, [])
})

test('signup retries a consumed challenge, preserves input and enters only the returned private workspace', async t => {
  const { page, go, state, button, field, calls, width, opened } = await fixture(t, browser)
  let count = 0
  state.post = ({ data }) => {
    if (data.action === 'challenge') return {
      challengeId: 'q' + (++count), image: mockImage, alternative: '请计算 2 + 3 的结果', expiresAt: Date.now() + 120000,
    }
    if (data.answer !== '5') return { status: 422, error: '请重新作答' }
    state.mode = { actor }
    return { ok: true, redirect: '/w/private/' }
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await go('/', { registration: 'open' })
  await button('注册账号').click()
  await button('使用文字题').click()
  assert.equal(count, 1)
  await width('.bl-gate')
  assert.ok(await page.locator('h1').evaluate(el => el.getBoundingClientRect().top >= 0))
  await field('username').fill('sample')
  await field('name').fill('Sample')
  await field('password').fill('synthetic-123456')
  await field('answer').fill('6')
  await field('answer').press('Enter')
  await page.getByText('请重新作答', { exact: true }).waitFor()
  await page.getByText('请计算 2 + 3 的结果').waitFor()
  assert.equal(count, 2)
  assert.equal(await field('username').inputValue(), 'sample')
  assert.ok(await field('password').evaluate(el => !!el.value))
  assert.equal(await field('answer').inputValue(), '')
  await field('answer').fill('5')
  await button('注册并进入私人工作区').click()
  await opened()
  assert.equal(new URL(page.url()).pathname, '/w/private/')
  assert.equal(calls.length, 4)
  assert.ok(calls.every(({ path, actor }) => path === '/api/site' && !actor))
  assert.deepEqual(calls.at(-1).data, {
    action: 'register', username: 'sample', name: 'Sample', remember: true, challengeId: 'q2', answer: '5',
  })
  assert.ok(calls.at(-1).hasPassword)
  assert.equal(await page.evaluate(() => /synthetic-123456|challengeId/.test(JSON.stringify([localStorage, sessionStorage]))), false)
})

test('site login preserves a child invitation until the user explicitly accepts', async t => {
  const { page, go, state, calls, button, signIn, opened } = await fixture(t, browser)
  const login = { registration: 'open' }
  state.post = ({ data }) => {
    if (data.action === 'login') {
      state.mode = { ...login, siteActor: { id: 'visitor', name: 'Visitor' }, siteHome: '/w/mine/' }
      return { ok: true, redirect: '/w/mine/' }
    }
    state.mode = { actor }
    return { ok: true, redirect: '/w/guest/#/doc' }
  }
  await go('/w/guest/#join=demo', login)
  await button('使用已有账号登录').click()
  assert.equal(new URL(page.url()).pathname, '/w/guest/')
  assert.equal(new URL(page.url()).hash, '#join=demo')
  await signIn()
  await button('使用当前账号接受邀请').waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/team')
  assert.deepEqual(calls[0].data, { username: 'fixture', remember: true, action: 'login' })
  await button('使用当前账号接受邀请').click()
  await opened()
  assert.deepEqual(calls[1], {
    path: '/api/site', actor: 'visitor', hasPassword: false,
    data: { action: 'accept', workspace: 'guest', invite: 'demo' },
  })
  assert.equal(new URL(page.url()).pathname, '/w/guest/')
  assert.equal(new URL(page.url()).hash, '#/doc')
})

test('existing member accepts locally, site home respects explicit pages and guest links', async t => {
  const { page, go, state, calls, button, opened } = await fixture(t, browser)
  const site = { siteActor: actor, siteHome: '/w/mine/', registration: 'open' }
  state.post = () => ({ page: 'doc' })
  await go('/w/guest/#join=local', { actor, ...site })
  await button('使用当前账号接受邀请').click()
  await opened()
  assert.equal(calls[0].path, '/w/guest/api/team')
  assert.equal(calls[0].actor, actor.id)
  assert.equal(new URL(page.url()).pathname, '/w/guest/')
  await go('/', path => path === '/mode.json' ? site : { actor })
  await opened()
  assert.equal(new URL(page.url()).pathname, '/w/mine/')
  await go('/#/page', site)
  await page.getByText('此账号暂无页面访问权限').waitFor()
  assert.equal(await button('申请访问').count(), 0)
  await go('/#/page', path => path === '/mode.json' ? { ...site, guestCode: 'public' }
    : { actor: { id: 'visitor', kind: 'anonymous', name: 'Guest' }, public: true })
  await opened()
  assert.equal(new URL(page.url()).pathname, '/s/public/')
})

const MiB = 1024 ** 2
function adminState(f) {
  const site = {
    registration: 'invite',
    defaults: { storageBytes: 500 * MiB, fileBytes: 100 * MiB, workspaceLimit: 3 },
    stats: { users: 26, active: 26, banned: 0, workspaces: 28, usedBytes: 35 * MiB, partialBytes: 500 },
  }
  const accounts = Array.from({ length: 26 }, (_, i) => ({
    id: i === 0 ? actor.id : 'u' + i,
    username: i === 0 ? 'sample-admin' : 'sample-user-' + i,
    name: 'Sample ' + i, created: 1777777777777, siteAdmin: i === 0, registered: i > 0,
    banned: false, workspaces: 1, usedBytes: i * MiB, partialBytes: i,
    quota: i ? site.defaults : { storageBytes: 0, fileBytes: 0, workspaceLimit: 0 },
    customQuota: false, privateNoteTitle: 'Do not render me',
  }))
  f.state.post = async ({ path, data }) => {
    if (path !== '/api/site') return {}
    if (data.action === 'admin-overview') {
      if (site.nextRead) {
        const respond = site.nextRead
        site.nextRead = null
        const override = await respond()
        if (override) return override
      }
      const { query, offset, limit } = data
      const matches = accounts.filter(account => account.username.includes(query))
      return {
        registration: site.registration, defaults: site.defaults, stats: site.stats,
        total: matches.length, offset, limit, users: matches.slice(offset, offset + limit),
      }
    }
    if (site.reject) {
      site.reject = false
      return { status: 422, error: '请调整配额' }
    }
    if (data.action === 'admin-settings') {
      site.registration = data.registration ?? site.registration
      site.defaults = data.defaults ?? site.defaults
    }
    const user = accounts.find(item => item.id === data.user)
    if (data.action === 'admin-quota') {
      user.customQuota = !!data.quota
      user.quota = data.quota || site.defaults
    }
    if (data.action === 'admin-ban') user.banned = data.banned
    return { ok: true }
  }
  const complete = () => f.page.locator('.bl-site-panel:not([aria-busy])').waitFor()
  const actions = name => f.calls.filter(call => call.data.action === name)
  const row = username => f.page.locator('.bl-site-account').filter({ has: f.page.getByText(username, { exact: true }) })
  return { site, accounts, actions, complete, row }
}

test('site administration is never inferred from workspace ownership or ordinary admin status', async t => {
  const f = await fixture(t, browser)
  for (const [path, siteAdmin, kind] of [['/', false, 'owner'], ['/', false, 'admin'], ['/w/private/', true, 'owner']]) {
    await f.go(path, { actor: { ...actor, kind }, siteAdmin })
    await f.open()
    assert.equal(await f.button('站点管理').count(), 0)
  }
  assert.equal(f.calls.filter(call => call.path === '/api/site').length, 0)
})

test('site policy, exact byte quotas, paging, search and two-step ban round trip via requests', async t => {
  const f = await fixture(t, browser)
  const { site, accounts, actions, complete, row } = adminState(f)
  const { page, button, go, open, field, width } = f
  await go('/', { actor, siteAdmin: true })
  await open('账号')
  assert.equal(actions('admin-overview').length, 0)
  await button('站点管理').click()
  await complete()
  assert.equal(await page.locator('.bl-site-account').count(), 25)
  assert.equal(await page.getByText('Do not render me').count(), 0)
  await width('.bl-site-panel')
  assert.equal(await field('storage').inputValue(), '500')
  assert.equal(await field('file').inputValue(), '100')
  assert.equal(await field('workspaces').inputValue(), '3')
  assert.equal(await button('保存站点设置').isDisabled(), true)
  await page.getByRole('radio', { name: '仅邀请' }).press('ArrowRight')
  assert.ok(await page.getByRole('radio', { name: '开放注册' }).isChecked())
  await button('保存站点设置').click()
  await complete()
  assert.deepEqual(actions('admin-settings').at(-1).data, { action: 'admin-settings', registration: 'open' })
  await field('storage').fill('712')
  await field('file').fill('80')
  await field('workspaces').fill('6')
  site.reject = true
  await button('保存站点设置').click()
  await page.getByText('请调整配额').waitFor()
  assert.equal(await field('storage').inputValue(), '712')
  assert.equal(await field('workspaces').inputValue(), '6')
  await button('保存站点设置').click()
  await complete()
  assert.deepEqual(actions('admin-settings').at(-1).data, {
    action: 'admin-settings', defaults: { storageBytes: 712 * MiB, fileBytes: 80 * MiB, workspaceLimit: 6 },
  })
  await row('sample-admin').locator('summary').click()
  await row('sample-admin').getByRole('button', { name: '保存账号配额' }).waitFor()
  assert.equal(await row('sample-admin').getByRole('button', { name: '封禁账号' }).count(), 0)
  await row('sample-admin').locator('[name=storage]').fill('2048')
  await row('sample-admin').getByRole('button', { name: '保存账号配额' }).click()
  await complete()
  assert.equal(accounts[0].quota.storageBytes, 2048 * MiB)
  assert.equal(site.defaults.storageBytes, 712 * MiB)
  await button('下一页').click()
  await complete()
  await row('sample-user-25').waitFor()
  assert.equal(actions('admin-overview').at(-1).data.offset, 25)
  await page.getByPlaceholder('搜索账号或显示名称').fill('user-5')
  await page.getByPlaceholder('搜索账号或显示名称').press('Enter')
  await complete()
  assert.equal(await page.locator('.bl-site-account').count(), 1)
  const u = row('sample-user-5')
  await u.locator('summary').press('Enter')
  await u.locator('[name=file]').fill('15')
  await u.locator('[name=workspaces]').fill('0')
  await button('保存账号配额').click()
  await complete()
  assert.deepEqual(actions('admin-quota').at(-1).data, {
    action: 'admin-quota', user: 'u5', quota: { storageBytes: 500 * MiB, fileBytes: 15 * MiB, workspaceLimit: 0 },
  })
  await button('恢复默认配额').click()
  await complete()
  assert.deepEqual(actions('admin-quota').at(-1).data, { action: 'admin-quota', user: 'u5', quota: null })
  await button('封禁账号').click()
  assert.equal(actions('admin-ban').length, 0)
  await button('取消').click()
  assert.equal(actions('admin-ban').length, 0)
  await button('封禁账号').click()
  await button('确认封禁').click()
  await complete()
  assert.equal(accounts[5].banned, true)
  await button('解除封禁').click()
  await button('确认解封').click()
  await complete()
  assert.equal(accounts[5].banned, false)
  assert.equal(actions('admin-ban').length, 2)
  assert.ok(f.calls.filter(call => call.path === '/api/site').every(call => call.actor === actor.id))
  await page.setViewportSize({ width: 320, height: 568 })
  for (const target of ['.bl-settings-body', '.bl-site-panel', '.bl-site-editor']) await width(target)
  await open('站点管理', 'en', 'light')
  await button('Save site settings').waitFor()
  await width('.bl-settings-body')
  await width('.bl-site-panel')
})

test('acknowledged changes retry only the read, and a late read cannot replace another tab', async t => {
  const f = await fixture(t, browser)
  const { site, actions, complete } = adminState(f)
  await f.go('/', { actor, siteAdmin: true })
  await f.open()
  await f.page.getByRole('radio', { name: '关闭注册' }).check()
  site.nextRead = () => ({ status: 503, error: '稍后再试' })
  await f.button('保存站点设置').click()
  await f.page.getByText('稍后再试').waitFor()
  assert.ok(await f.button('保存站点设置').isDisabled())
  await f.button('刷新概览').click()
  await complete()
  assert.equal(actions('admin-settings').length, 1)
  assert.equal(await f.page.getByRole('radio', { name: '关闭注册' }).isChecked(), true)
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  site.nextRead = () => { started.resolve(); return waiting.promise }
  await f.button('刷新概览').click()
  await started.promise
  await f.button('偏好').click()
  waiting.resolve({ status: 403, error: '过期的请求' })
  await f.page.locator('.bl-site-panel').waitFor({ state: 'detached' })
  assert.equal(await f.button('偏好').getAttribute('aria-current'), 'page')
  assert.equal(await f.page.getByText('过期的请求').count(), 0)
})

test('an explicitly joined primary workspace remains reachable when the account has a private home', async t => {
  const f = await fixture(t, browser)
  const site = { siteActor: { id: actor.id, name: actor.name }, siteHome: '/w/private/', registration: 'open' }
  f.state.post = () => {
    f.state.mode = path => path === '/mode.json' ? { ...site, actor } : { actor }
    return { ok: true, redirect: '/' }
  }
  await f.go('/#join=primary', site)
  await f.button('使用当前账号接受邀请').click()
  await f.opened()
  assert.equal(new URL(f.page.url()).pathname, '/')
  assert.deepEqual(f.calls[0].data, { action: 'accept', invite: 'primary', workspace: '' })
  await f.go('/w/private/', { actor })
  await f.opened()
  await f.go('/', path => path === '/mode.json' ? { actor, ...site } : { actor })
  await f.opened()
  assert.equal(new URL(f.page.url()).pathname, '/')
})

test('a replacement site account signs out a stale workspace tab without erasing the new cache fence', async t => {
  const f = await fixture(t, browser)
  await f.go('/w/first/', { actor })
  await f.open('账号')
  await f.button('退出登录').waitFor()
  const sibling = await f.page.context().newPage()
  await sibling.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await sibling.goto('https://site.invalid/')
  f.state.mode = { siteActor: { id: 'next', name: actor.name }, siteHome: '/w/next/' }
  await sibling.evaluate(() => localStorage.setItem('boundless-team-session', 'next|fresh'))
  await f.page.getByText('当前账号已退出或已切换').waitFor()
  assert.equal(await f.page.locator('.bl-settings-modal').count(), 0)
  assert.equal(await sibling.evaluate(() => localStorage.getItem('boundless-team-session')), 'next|fresh')
})

test('challenge timeout, rate limiting and cancellation keep the form usable without automatic retries', async t => {
  const f = await fixture(t, browser)
  const { page, state, calls, go, button, field } = f
  let n = 0
  state.post = ({ data }) => {
    if (data.action === 'register') return { status: 429, error: '请稍后再注册' }
    return { challengeId: 'question' + (++n), image: mockImage, alternative: '请计算 4 + 1 的结果',
      expiresAt: Date.now() + (n === 1 ? -1000 : 60000) }
  }
  await go('/#register', { registration: 'open' })
  await button('使用文字题').click()
  await field('username').fill('synthetic')
  await field('password').fill('sample-pass-1234')
  await field('answer').fill('5')
  await button('注册并进入私人工作区').click()
  await page.getByText('题目已过期，请重新作答').waitFor()
  await page.getByText('请计算 4 + 1 的结果').waitFor()
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.data.action === 'challenge'))
  await field('answer').fill('5')
  await button('注册并进入私人工作区').click()
  await page.getByText('请稍后再注册').waitFor()
  assert.ok(await button('注册并进入私人工作区').isDisabled())
  assert.equal(calls.length, 3)
  assert.equal(n, 2)
  const waiting = Promise.withResolvers()
  const sent = Promise.withResolvers()
  state.post = () => { sent.resolve(); return waiting.promise }
  await button('换一题').click()
  await sent.promise
  await button('返回登录').click()
  waiting.resolve({ status: 429, error: '过期的请求' })
  await button('登录').waitFor()
  assert.equal(await page.getByText('过期的请求').count(), 0)
  assert.equal(await field('password').inputValue(), '')
  assert.equal(new URL(page.url()).hash, '')
})

test('site refresh updates pristine policies but preserves edits and closes on loss of permission', async t => {
  const f = await fixture(t, browser)
  const { site, complete } = adminState(f)
  await f.go('/', { actor, siteAdmin: true })
  await f.open()
  site.registration = 'closed'
  site.defaults.storageBytes = 780 * MiB
  await f.button('刷新概览').click()
  await complete()
  assert.equal(await f.page.getByRole('radio', { name: '关闭注册' }).isChecked(), true)
  assert.equal(await f.field('storage').inputValue(), '780')
  await f.field('file').fill('88')
  await f.button('刷新概览').click()
  await complete()
  assert.equal(await f.field('file').inputValue(), '88')
  site.nextRead = () => ({ status: 403, error: '无权限' })
  await f.button('刷新概览').click()
  await f.page.getByText('当前账号没有站点管理权限。').waitFor()
  assert.equal(await f.page.locator('.bl-site-account').count(), 0)
  assert.equal(await f.button('保存站点设置').count(), 0)
})

const usageReport = {
  workspaces: 2, storageBytes: 400 * MiB, incompleteWorkspaces: 1,
  usedBytes: 240 * MiB + 1, partialBytes: 10 * MiB,
  currentBytes: 130 * MiB + 1, trashBytes: 50 * MiB, historyBytes: 40 * MiB, unverifiedBytes: 20 * MiB,
  shared: { currentTrashBytes: 4 * MiB, currentHistoryBytes: 7 * MiB, trashHistoryBytes: 3 * MiB,
    sameCategoryBytes: 1 * MiB, allBytes: 5 * MiB },
  privateName: 'Never display this sample',
}

test('storage audit is manual and separate from the local cache, with no target supplied for self', async t => {
  const f = await fixture(t, browser)
  const { go, page, open, state, button, calls, width } = f
  const requests = () => calls.filter(call => call.path === '/api/site')
  const local = { ...actor, kind: 'member' }
  await go('/w/private/', { actor: local })
  await open('存储与缓存')
  assert.equal(await button('查看附件明细').count(), 0)
  await go('/w/private/', { actor: local, siteActor: local })
  state.post = ({ path }) => path === '/api/site' ? usageReport : {}
  await open('存储与缓存')
  assert.equal(requests().length, 0)
  await button('查看附件明细').click()
  const report = page.locator('.bl-storage-report')
  await report.waitFor()
  assert.equal(requests().length, 1)
  assert.deepEqual(requests()[0].data, { action: 'storage-audit' })
  assert.equal(requests()[0].actor, local.id)
  assert.equal(requests()[0].path, '/api/site')
  assert.match(await report.textContent(), /250.0 MiB.*400.0 MiB/)
  assert.doesNotMatch(await report.textContent(), /Never display/)
  assert.match(await report.textContent(), /其中多处引用 20.0 MiB/)
  await report.locator('summary').click()
  await report.getByRole('checkbox', { name: '精确到字节' }).check()
  assert.match(await report.textContent(), /136,314,881 B/)
  assert.match(await report.textContent(), /三类共有5,242,880 B/)
  assert.equal(requests().length, 1)
  await page.setViewportSize({ width: 320, height: 650 })
  for (const selector of ['.bl-settings-body', '.bl-storage-audit', '.bl-storage-report']) await width(selector)
  state.post = ({ path }) => path === '/api/site' ? { ...usageReport, usedBytes: 1 } : {}
  await button('刷新附件明细').click()
  await page.getByText('未能核对附件用量，请重试。').waitFor()
  assert.equal(await report.count(), 0)
  await open('存储与缓存', 'en', 'light')
  state.post = ({ path }) => path === '/api/site' ? usageReport : {}
  await button('View storage details').click()
  await report.waitFor()
  assert.match(await report.textContent(), /2 workspaces/)
  await width('.bl-storage-report')
  const pending = Promise.withResolvers(), started = Promise.withResolvers()
  state.post = ({ path }) => { if (path !== '/api/site') return {}; started.resolve(); return pending.promise }
  await button('Refresh storage details').click()
  await started.promise
  await page.evaluate(() => window.app.switchActor())
  pending.resolve(usageReport)
  await page.waitForFunction(() => document.querySelector('.bl-storage-audit [role=status]')?.textContent === '')
  assert.equal(await report.count(), 0)
})

test('storage audit requires deliberate admin action and carries only the selected account ID', async t => {
  const f = await fixture(t, browser)
  const { complete, row, actions } = adminState(f)
  const previous = f.state.post
  f.state.post = call => call.data.action === 'admin-storage-audit' ? usageReport : previous(call)
  await f.go('/', { actor, siteAdmin: true })
  await f.open()
  await complete()
  const account = row('sample-user-5')
  await account.locator('summary').press('Enter')
  assert.equal(actions('admin-storage-audit').length, 0)
  await account.getByRole('button', { name: '查看附件明细' }).click()
  await account.locator('.bl-storage-report').waitFor()
  assert.deepEqual(actions('admin-storage-audit')[0].data, { action: 'admin-storage-audit', user: 'u5' })
  assert.equal(actions('admin-storage-audit')[0].actor, actor.id)
  assert.equal(actions('admin-quota').length, 0)
  await f.page.setViewportSize({ width: 320, height: 650 })
  for (const selector of ['.bl-site-panel', '.bl-site-editor', '.bl-storage-report']) await f.width(selector)
})
