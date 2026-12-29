// Real, disposable web and account sessions. No persistent account or network site.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const panel = '#dialog .bl-share-dialog'
const btn = (where, name) => where.getByRole('button', { name, exact: true })
const lastDialog = page => page.locator('#dialog .modal').last()
const allAllowed = node => node.locator('.bl-rights-item').evaluateAll(items =>
  Object.fromEntries(items.map(el => [el.dataset.action, el.dataset.allowed === 'true'])))
const none = { add: false, clear: false, row: false, column: false, block: false, database: false }
const publiclyEditable = { ...none, add: true, clear: true }

async function fixture(base) {
  const { headers, cookie, authenticated } = await newOwner(base)
  async function request(action, data = {}, auth = authenticated) {
    const res = await fetch(base + '/api/team', {
      method: 'POST', headers: auth, body: JSON.stringify({ action, ...data }),
    })
    assert.equal(res.status, 200, action)
    return res
  }
  const post = async (...args) => (await request(...args)).json()
  const { code } = await post('invite', { kind: 'member' })
  const newMember = await request('join', { username: 'sample_reader', name: '小林', password: randomUUID(), invite: code }, headers)
  const member = newMember.headers.getSetCookie()[0].split(';')[0]
  const target = (await post('me', {}, { ...headers, Cookie: member })).user.id
  const grant = (page, role) => post('grant', { page, role, target })
  const share = page => post('sharing', { page })
  async function publish(page, role, options = {}) {
    const args = { page, role, ...options }
    const { scopeHash } = await post('public-preview', args)
    await post('link', { ...args, scopeHash })
    return base + '/s/' + (await share(page)).public.code + '/'
  }
  const before = await post('sync')
  const now = Date.now()
  const note = (id, title, parent = null) => ({ id, title, parent, created: now, updated: now,
    props: {}, blocks: [{ id: id + '_body', type: 'text', html: '原正文' }] })
  const a = note('a', '项目手册 A'), b = note('b', '反馈清单 B', 'a')
  a.blocks.push({ id: 'nested', type: 'page', page: 'b', html: '' })
  const view = { id: 'main', layout: 'table', name: '全部反馈', hidden: [], wrap: {}, widths: {}, calc: {}, filters: [], sorts: [] }
  b.blocks.push({ id: 'source', type: 'database', db: 'feedback', views: [view] })
  const row = { ...note('row', '优化搜索', 'b'), db: 'feedback', num: 1, props: { text: '初始值' } }
  const feedback = { id: 'feedback', page: 'b', title: '问题反馈', templates: [], order: ['row'], seq: 1,
    columns: [{ id: 'title', type: 'title', name: '问题', options: [], width: 180 },
      { id: 'text', type: 'text', name: '说明', options: [], width: 170 }] }
  await post('commit', { since: before.rev, access: before.access, request: randomUUID(), versions: before.versions,
    delta: { pages: { a, b, row }, dbs: { feedback } } })
  return { cookie, member, grant, publish, share, post }
}

async function using(browser, url, id, as, check, width = 1280, lang = 'zh') {
  const page = await openPage(browser, new URL(url).origin, as)
  page.setDefaultTimeout(6800)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width, height: 830 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    if (lang === 'en') await page.addInitScript(() =>
      localStorage.setItem('boundless-appearance', JSON.stringify({ lang: 'en', theme: 'dark' })))
    await page.goto(url)
    await waitForEditor(page, id)
    await check(page)
    assert.deepEqual(errors, [])
  } finally { await page.context().close() }
}

async function shareTab(page, published = false) {
  await page.locator('#bar .bl-share').click()
  const modal = page.locator(panel)
  await modal.locator('.bl-share-main').waitFor()
  if (published) {
    await modal.getByRole('tab').first().press('ArrowRight')
    await modal.locator('.bl-link-settings').waitFor()
  }
  return modal
}

async function capture(page, name) {
  const dir = process.env.BOUNDLESS_ACCESS_SCREENSHOTS
  if (!dir) return
  await page.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled',
    mask: [page.locator('#dialog input[readonly]')], maskColor: '#c9cdd3' })
}

async function assertFits(where) {
  const spilled = await where.evaluate(el => [el, ...el.querySelectorAll('.bl-rights, .bl-rights-grid, .bl-share-body, .bl-rights-note, .bl-access-row')]
    .filter(node => node.scrollWidth > node.clientWidth + 2).map(node => [node.className, node.clientWidth, node.scrollWidth]))
  assert.deepEqual(spilled, [])
}

test('live publish options, confirmation, reopening and both independent stop controls reflect actual scope', { timeout: 65000 },
  () => withWorkspace(async (base, browser) => {
    const { cookie, grant, publish, post, share } = await fixture(base)
    await grant('b', 1)
    await publish('a', 4, { children: true })
    const ordinary = { page: 'b', role: 1, general: true, records: true }
    const { scopeHash } = await post('public-preview', ordinary)
    await post('web-link', { ...ordinary, scopeHash })
    await using(browser, base + '/#/b', 'b', cookie, async page => {
      const modal = await shareTab(page, true)
      const guide = modal.locator('.bl-rights-live')
      await modal.locator('.bl-share-options summary').press('Enter')
      await modal.locator('[aria-label="公开访问权限"]').click()
      await page.getByRole('option', { name: /任何人可编辑/ }).click()
      assert.deepEqual(await allAllowed(guide), none)
      assert.match(await guide.innerText(), /原页链接仍可免登录查看/)
      assert.match(await guide.innerText(), /未包含源记录/)
      await modal.getByRole('checkbox', { name: /源数据库记录/ }).press('Space')
      assert.deepEqual(await allAllowed(guide), publiclyEditable)
      assert.match(await guide.innerText(), /只读成员退出登录/)
      assert.match(await guide.innerText(), /项目手册 A/)
      assert.match(await guide.locator('.bl-rights-line').last().innerText(), /上传附件/)
      await modal.getByRole('checkbox', { name: /允许匿名上传/ }).click()
      assert.match(await guide.locator('.bl-rights-line').first().innerText(), /上传附件/)
      assert.equal((await share('b')).public, null)
      await assertFits(modal)
      await btn(modal, '发布到网络').click()
      const confirm = lastDialog(page)
      await confirm.getByText('确认公开范围', { exact: true }).waitFor()
      assert.deepEqual(await allAllowed(confirm), publiclyEditable)
      await capture(page, 'publish-confirm')
      await btn(confirm, '确认').click()
      await modal.locator('.bl-publish-live').waitFor()
      assert.deepEqual(await allAllowed(guide), publiclyEditable)
      await capture(page, 'published')
      const saved = await share('b')
      assert.ok(saved.public.records && saved.public.uploads && saved.public.role === 4)
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'detached' })
      await shareTab(page, true)
      assert.deepEqual(await allAllowed(guide), publiclyEditable)
      await btn(modal, '停止公开').click()
      await confirm.getByText('停止公开此页？').waitFor()
      assert.match(await confirm.innerText(), /原页链接.*仅查看/)
      assert.match(await confirm.innerText(), /项目手册 A/)
      await btn(confirm, '停止公开').click()
      await modal.locator('.bl-publish-hero').waitFor()
      assert.equal((await share('b')).public, null)
      assert.ok((await share('b')).general)
      await modal.getByRole('tab').first().click()
      await modal.locator('[aria-label="通用访问权限"]').click()
      await page.getByRole('option', { name: /仅限受邀者|仅限已获授权/ }).click()
      await confirm.getByText('关闭链接访问？').waitFor()
      assert.match(await confirm.innerText(), /项目手册 A/)
      const closed = page.waitForResponse(r => r.url().endsWith('/api/team') && r.request().postDataJSON()?.action === 'web-link')
      await btn(confirm, '关闭链接访问').click()
      assert.ok((await closed).ok())
      assert.equal((await share('b')).general, null)
      assert.equal((await share('b')).paths[0].role, 4)
    })
  }))

test('A and B public routes, a pasted standalone B URL and an account restricted only on B never combine roles',
  { timeout: 75000 }, () => withWorkspace(async (base, browser) => {
    const { post, grant, cookie, member, publish } = await fixture(base)
    await grant('b', 1)
    const bUrl = await publish('b', 1)
    const aUrl = await publish('a', 4, { children: true, records: true })
    const state = await post('sync')
    const a = state.doc.pages.a
    a.blocks.push({ id: 'direct', type: 'bookmark', name: 'B 独立网址', url: bUrl })
    await post('commit', { since: state.rev, access: state.access, request: randomUUID(), versions: state.versions, delta: { pages: { a } } })
    const body = page => page.locator('#scroll [data-bid="b_body"] .rich').first()
    const link = page => page.locator('#scroll .b-page .page-link')
    await using(browser, aUrl, 'a', undefined, async page => {
      const pop = page.waitForEvent('popup')
      await page.locator('#scroll .bookmark').click()
      const direct = await pop
      await waitForEditor(direct, 'b')
      assert.equal(new URL(direct.url()).pathname, new URL(bUrl).pathname)
      assert.equal(await body(direct).evaluate(el => el.isContentEditable), false)
      assert.equal(await body(direct).getAttribute('aria-readonly'), 'true')
      await body(direct).click()
      await direct.keyboard.insertText('outside editing')
      assert.equal(await body(direct).innerText(), '原正文')
      await direct.close()
      await link(page).click()
      await waitForEditor(page, 'b')
      assert.equal(new URL(page.url()).pathname, new URL(aUrl).pathname)
      assert.equal(await body(page).evaluate(el => el.isContentEditable), true)
      await page.locator('#bar .bl-visitor-access').click()
      const info = lastDialog(page)
      assert.match(await info.innerText(), /项目手册 A/)
      assert.deepEqual(await allAllowed(info), publiclyEditable)
      await assertFits(info)
      await capture(page, 'via-parent')
    }, 390)
    await using(browser, aUrl, 'a', member, async page => {
      await link(page).click()
      await waitForEditor(page, 'b')
      assert.equal(new URL(page.url()).pathname, '/')
      assert.equal(await body(page).evaluate(el => el.isContentEditable), false)
      await page.locator('#bar .bl-share').click()
      await lastDialog(page).locator('.bl-rights').waitFor()
      assert.match(await lastDialog(page).innerText(), /直接授权/)
    })
    await grant('b', 4)
    await using(browser, bUrl, 'b', member, async page => {
      assert.equal(new URL(page.url()).pathname, '/')
      assert.equal(await body(page).evaluate(el => el.isContentEditable), true)
    })
    await using(browser, aUrl, 'a', cookie, async page => {
      const modal = await shareTab(page, true)
      assert.match(await modal.locator('.bl-rights-live').innerText(), /反馈清单 B.*仅查看/)
      await capture(page, 'parent')
    })
    await publish('a', 1, { children: true })
    await publish('b', 4, { records: true })
    await using(browser, aUrl, 'a', undefined, async page => {
      await link(page).click()
      await waitForEditor(page, 'b')
      assert.equal(await body(page).evaluate(el => el.isContentEditable), false)
      assert.equal(await page.locator('#scroll .database').count(), 0)
    })
    await using(browser, bUrl, 'b', undefined, async page => {
      assert.equal(await body(page).evaluate(el => el.isContentEditable), true)
      await page.locator('#bar .bl-visitor-access').click()
      assert.deepEqual(await allAllowed(lastDialog(page)), publiclyEditable)
    })
  }))

test('invitation levels and the mobile English panel show the same role-specific database limits', { timeout: 52000 },
  () => withWorkspace(async (base, browser) => {
    const { cookie, publish } = await fixture(base)
    await publish('b', 4, { records: true })
    await using(browser, base + '/#/b', 'b', cookie, async page => {
      const modal = await shareTab(page)
      await modal.locator('.bl-invite-line input').fill('sample_reader')
      await modal.locator('.bl-invite-option').first().click()
      await btn(modal, '邀请').click()
      const guide = modal.locator('.bl-invite-review .bl-rights-live')
      await guide.waitFor()
      assert.deepEqual(await allAllowed(guide), none)
      for (const [name, allowed] of [['可评论', none], ['可编辑内容', { ...publiclyEditable, row: true }],
        ['可编辑', Object.fromEntries(Object.keys(none).map(k => [k, true]))], ['完全访问', Object.fromEntries(Object.keys(none).map(k => [k, true]))]]) {
        await modal.locator('[aria-label="邀请权限"]').click()
        await page.getByRole('option').filter({ has: page.getByText(name, { exact: true }) }).click()
        assert.deepEqual(await allAllowed(guide), allowed)
        if (name === '可编辑内容') {
          assert.match(await guide.locator('.bl-rights-line').last().innerText(), /修改页面正文/)
          await capture(page, 'invite')
        }
      }
    })
    await using(browser, base + '/#/b', 'b', cookie, async page => {
      const modal = await shareTab(page, true)
      await modal.locator('.bl-publish-live').waitFor()
      assert.match(await modal.innerText(), /Delete database/)
      assert.deepEqual(await allAllowed(modal), publiclyEditable)
      await assertFits(modal)
      await capture(page, 'mobile-en')
      await modal.locator('.bl-share-options summary').press('Enter')
      await assertFits(modal)
    }, 360, 'en')
  }))

test('reducing an invitation shows other effective paths and leaves inheritance and both public entries alone',
  { timeout: 50000 }, () => withWorkspace(async (base, browser) => {
    const { cookie, member, grant, publish, share } = await fixture(base)
    await grant('a', 2)
    await grant('b', 4)
    await publish('a', 4, { children: true })
    await publish('b', 1)
    await using(browser, base + '/#/b', 'b', cookie, async page => {
      const modal = await shareTab(page)
      const choice = modal.locator('[aria-label="小林 的权限"]')
      const select = async (picker, label) => {
        await picker.click()
        await page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) }).click()
      }
      const confirm = lastDialog(page)
      await select(modal.locator('[aria-label="通用访问权限"]'), '网络上拥有该链接的任何人')
      await confirm.getByText('确认链接访问范围').waitFor()
      assert.deepEqual(await allAllowed(confirm), none)
      assert.match(await confirm.innerText(), /未包含源记录/)
      const records = confirm.getByRole('checkbox', { name: /现有及后续记录/ })
      await records.check()
      await confirm.getByText(/1 条记录/).waitFor()
      assert.doesNotMatch(await confirm.innerText(), /未包含源记录/)
      assert.deepEqual(await allAllowed(confirm), none)
      await btn(confirm, '确认').click()
      await modal.locator('.bl-general-access .bl-rights').waitFor()
      const before = await share('b')
      assert.ok(before.general.records)
      await select(choice, '仅查看')
      await confirm.getByText('调整小林的权限？').waitFor()
      assert.match(await confirm.innerText(), /继承父页面/)
      assert.match(await confirm.innerText(), /调整后账号实际权限 · 可评论/)
      assert.equal(await confirm.locator('.bl-rights').getAttribute('data-level'), '2')
      assert.match(await confirm.innerText(), /只读成员退出登录/)
      assert.match(await confirm.innerText(), /项目手册 A/)
      assert.match(await confirm.innerText(), /原页链接/)
      await capture(page, 'lower-grant')
      await btn(confirm, '取消').click()
      await choice.waitFor()
      assert.equal(await choice.evaluate(el => el.value), '4')
      await select(choice, '仅查看')
      await confirm.getByText('调整小林的权限？').waitFor()
      await btn(confirm, '确认调整').click()
      await page.waitForFunction(() => document.querySelector('#dialog [aria-label="小林 的权限"]')?.value === '1'
        && !document.querySelector('#dialog [aria-busy="true"]'))
      const after = await share('b')
      assert.deepEqual(Object.values(after.grants), [1])
      assert.deepEqual(after.public, before.public)
      assert.deepEqual(after.general, before.general)
      assert.deepEqual(after.paths, before.paths)
    })
    await using(browser, base + '/#/b', 'b', member, async page => {
      await page.locator('#bar .bl-share').click()
      const modal = lastDialog(page)
      await modal.locator('.bl-rights[data-level="2"]').waitFor()
      assert.match(await modal.innerText(), /继承父页面/)
      assert.match(await modal.innerText(), /直接授权/)
      assert.deepEqual(await allAllowed(modal), none)
    })
  }))

test('locks and only-assigned policy limit public create controls without revealing assignment details',
  { timeout: 50000 }, () => withWorkspace(async (base, browser) => {
    const { cookie, publish, post } = await fixture(base)
    const url = await publish('b', 4, { records: true })
    const write = async (kind, id, changes) => {
      const state = await post('sync')
      const item = { ...state.doc[kind][id], ...changes }
      await post('commit', { since: state.rev, access: state.access, versions: state.versions,
        request: randomUUID(), delta: { [kind]: { [id]: item } } })
    }
    const check = async (allowed, pattern) => {
      await using(browser, url, 'b', undefined, async page => {
        await page.locator('#scroll .database').waitFor()
        assert.equal(await page.locator('#scroll .new-record:visible').count(), 0)
        await page.locator('#bar .bl-visitor-access').click()
        const info = lastDialog(page)
        assert.deepEqual(await allAllowed(info), allowed)
        assert.match(await info.innerText(), pattern)
        assert.doesNotMatch(await info.innerText(), /sample_reader|@creator/)
      })
      await using(browser, base + '/#/b', 'b', cookie, async page => {
        const modal = await shareTab(page, true)
        await modal.locator('.bl-publish-live').waitFor()
        assert.deepEqual(await allAllowed(modal), allowed)
      })
    }
    await write('dbs', 'feedback', { locked: true })
    await check({ ...none, clear: true }, /数据库已锁定/)
    await write('dbs', 'feedback', { locked: false })
    await write('pages', 'b', { locked: true })
    await check(none, /页面已锁定/)
    await write('pages', 'b', { locked: false })
    await post('rules', { page: 'b', db: 'feedback', rules: { person: '@creator', onlyAssigned: true, assigned: 3 } })
    await check(none, /仅限被分配者/)
  }))
