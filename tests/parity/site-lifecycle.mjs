// This flow starts its own empty Rust service on loopback with synthetic
// accounts. No existing service, profile, password or notebook is used.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withWorkspace, waitForEditor, waitForReadback } from './browser.mjs'

assert.ok(process.env.BOUNDLESS_TEAM_BIN, 'Set the test Rust Team binary')
const button = (host, name) => host.getByRole('button', { name, exact: true })
const account = (username) => ({ username, password: randomUUID() })
const pathname = page => new URL(page.url()).pathname

async function submit(page, action, click) {
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const req = r.request()
      return req.method() === 'POST' && /\/api\/(site|team)$/.test(r.url()) &&
        req.postDataJSON()?.action === action
    }),
    click(),
  ])
  assert.equal(response.status(), 200, action + ' HTTP ' + response.status())
  return response
}

async function editorNote(page, title, body) {
  const base = pathname(page)
  const main = page.locator('#scroll .page-title').first()
  const oldDoc = await main.evaluate(node => node.closest('[data-doc]').dataset.doc)
  await button(page.locator('#sidebar .side-top'), '新建页面').click()
  await page.waitForFunction(old => {
    const node = document.querySelector('#scroll .page-title')
    return node && node.closest('[data-doc]')?.dataset.doc !== old
  }, oldDoc)
  const id = await main.evaluate(node => node.closest('[data-doc]').dataset.doc)
  await main.fill(title)
  const rich = page.locator('#scroll .block .rich[contenteditable=true]').first()
  const receipt = page.waitForResponse(r => {
    if (r.request().method() !== 'POST' || !r.url().endsWith(base + 'api/team')) return false
    const payload = r.request().postDataJSON()
    const note = payload.delta?.pages?.[id]
    return payload.action === 'commit' && note?.title === title && note.blocks.some(block => block.html === body)
  })
  await rich.fill(body)
  assert.equal((await receipt).status(), 200)
  await page.reload()
  await waitForEditor(page, id)
  assert.equal(await main.innerText(), title)
  assert.equal(await rich.innerText(), body)
  return { id, title, body }
}

async function checkCache(page, current, forbidden = []) {
  await waitForReadback(() => page.evaluate(async ({ current, forbidden }) => {
    if (!(await indexedDB.databases()).some(db => db.name === 'boundless-team-cache-v1')) return !current
    const value = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await value(indexedDB.open('boundless-team-cache-v1'))
    try {
      const stores = ['meta', 'pages', 'dbs', 'drafts', 'imports']
      const tx = db.transaction(stores)
      const all = await Promise.all(stores.map(store => value(tx.objectStore(store).getAllKeys())))
      const keys = all.flat()
      const has = id => keys.some(key => key.split('\0')[0].endsWith('|' + id))
      return (current ? has(current) : keys.length === 0) && forbidden.every(id => !has(id))
    } finally { db.close() }
  }, { current, forbidden }), Boolean, 'cache did not reflect the active account')
}

async function fillAccount(page, who) {
  const form = page.locator('form.bl-auth')
  await form.locator('[name=username]').fill(who.username)
  await form.locator('[name=password]').fill(who.password)
  const name = form.locator('[autocomplete=nickname]')
  if (await name.count()) await name.fill('同名样例')
  return form
}

async function register(page, who) {
  await button(page, '注册账号').click()
  // The registration chunk is loaded on demand. Wait for its own form
  // before entering anything into fields also present on the login screen.
  await page.getByRole('heading', { name: '注册星念笔记' }).waitFor()
  const form = await fillAccount(page, who)
  await button(form, '使用文字题').click()
  const question = await form.locator('.bl-challenge-prompt').innerText()
  const parts = question.match(/(\d+)\s*([+＋−-])\s*(\d+)/)
  assert.ok(parts, 'Expected an arithmetic question in accessible text')
  const answer = /[+＋]/.test(parts[2]) ? +parts[1] + +parts[3] : +parts[1] - +parts[3]
  await form.locator('[name=answer]').fill(String(answer))
  assert.deepEqual(await form.evaluate(el => Array.from(el.querySelectorAll('input:invalid')).map(input => input.name)), [])
  await submit(page, 'register', () => button(form, '注册并进入私人工作区').click())
  await waitForEditor(page)
  assert.match(pathname(page), /^\/w\/[\w-]+\/$/)
  return pathname(page)
}

async function openSettings(page) {
  await page.locator('#sidebar .bl-side-settings').click()
  const settings = page.locator('#dialog .bl-settings-modal')
  await settings.waitFor()
  return settings
}
async function logout(page) {
  const modal = await openSettings(page)
  await modal.locator('.bl-settings-nav-btn').first().click()
  await submit(page, 'logout', () => button(modal, '退出登录').click())
  await button(page, '登录').waitFor()
  assert.equal(pathname(page), '/')
  await checkCache(page, null)
}

// An invited member can have no shared pages. A usable empty workspace is
// a valid destination, and its first page can be created by the member.
async function workspaceReady(page) {
  await page.locator('#sidebar .bl-ws-top').waitFor()
  await page.locator('#scroll .page-title, #scroll .empty-state').first().waitFor()
}

async function switchTo(page, path, name) {
  await page.locator('#sidebar .bl-ws-top').click()
  const item = page.locator('#pop .bl-ws-item:not(:has(.bl-ws-check))').filter({ hasText: name })
  await item.click()
  await page.waitForURL(url => url.pathname === path)
  await workspaceReady(page)
}

await withWorkspace(async (base, browser) => {
  const errors = []
  async function fresh() {
    const ctx = await browser.newContext({
      locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1320, height: 860 },
    })
    ctx.setDefaultTimeout(14000)
    ctx.on('page', page => page.on('pageerror', error => errors.push(error.name)))
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await ctx.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) return socket.connectToServer()
      errors.push('Unexpected external socket')
      void socket.close()
    })
    const page = await ctx.newPage()
    await page.goto(base + '/')
    assert.equal(await page.locator('meta[name="apple-mobile-web-app-title"]').getAttribute('content'), '星念笔记')
    return page
  }
  async function api(page, action, data = {}, path = pathname(page)) {
    assert.ok(path === '/' || /^\/w\/[\w-]+\/$/.test(path))
    const response = await page.context().request.post(base + path + 'api/team', {
      headers: { Origin: base, 'X-Boundless': '1' }, data: { action, ...data }, maxRedirects: 0,
    })
    assert.equal(response.status(), 200, action + ' HTTP ' + response.status())
    return response.json()
  }
  const checkSnapshot = async (page, note, otherNotes) => {
    const head = await api(page, 'sync')
    assert.equal(head.doc.pages[note.id]?.title, note.title)
    assert.ok(head.doc.pages[note.id].blocks.some(block => block.html === note.body))
    for (const other of otherNotes) {
      assert.equal(Object.hasOwn(head.doc.pages, other.id), false)
      assert.ok(!JSON.stringify(head).includes(other.title) && !JSON.stringify(head).includes(other.body))
      assert.equal(await page.getByText(other.title, { exact: true }).count(), 0)
    }
    return head
  }
  const first = account('private_one'), second = account('private_two')
  const owner = await fresh()
  const setup = await fillAccount(owner, account('site_manager'))
  await submit(owner, 'setup', () => setup.locator('button[type=submit]').click())
  await waitForEditor(owner)
  const original = await editorNote(owner, 'Owner fixture', 'Only the owner sees this')
  const manager = await openSettings(owner)
  await button(manager, '站点管理').click()
  const admin = manager.locator('.bl-site-panel:not([aria-busy])')
  const setPolicy = async name => {
    await admin.getByRole('radio', { name, exact: true }).check()
    await submit(owner, 'admin-settings', () => button(admin, '保存站点设置').click())
    await admin.waitFor()
    assert.ok(await admin.getByRole('radio', { name, exact: true }).isChecked())
  }
  assert.ok(await admin.getByRole('radio', { name: '仅邀请' }).isChecked())
  await setPolicy('开放注册')
  console.log('PASS empty-site setup, owner edit and UI policy change')

  const member = await fresh()
  const pathA = await register(member, first)
  const noteA = await editorNote(member, 'Private fixture A', 'Only the first account sees this')
  // A signed-in primary owner still needs an invitation. Independent local
  // accounts remain an explicit alternative on pre-registry workspaces.
  const primary = await owner.context().newPage()
  await primary.goto(base + pathA)
  await primary.getByText('此账号暂无工作区访问权限').waitFor()
  assert.equal(await primary.locator('input[name=username], #scroll .page-title').count(), 0)
  assert.equal(await primary.getByRole('link', { name: '前往我的工作区' }).getAttribute('href'), '/')
  await button(primary, '使用工作区独立账号登录').click()
  await primary.locator('.bl-gate input[name=username]').waitFor()
  await primary.close()
  const a = await checkSnapshot(member, noteA, [original])
  assert.equal(a.user.kind, 'owner')
  assert.deepEqual(a.people.map(user => user.id), [a.user.id])
  assert.deepEqual(a.workspaces.map(ws => ws.url), [pathA])
  const snapshot = await checkSnapshot(owner, original, [noteA])
  assert.ok(snapshot.people.every(user => user.id !== a.user.id))
  await checkCache(member, a.user.id)
  const spectator = await member.context().newPage()
  await spectator.goto(base + pathA + '#/' + noteA.id)
  await waitForEditor(spectator, noteA.id)
  const preferences = await openSettings(spectator)
  assert.equal(await button(preferences, '站点管理').count(), 0)
  await logout(member)
  await spectator.locator('.bl-gate').waitFor()
  assert.equal(await spectator.locator('#scroll .page-title, .bl-settings-modal').count(), 0)
  console.log('PASS private owner, persisted note, separate directories and two-tab sign-out')

  const pathB = await register(member, second)
  const noteB = await editorNote(member, 'Private fixture B', 'Only the second account sees this')
  const b = await checkSnapshot(member, noteB, [noteA, original])
  assert.notEqual(pathA, pathB)
  assert.notEqual(a.user.id, b.user.id)
  assert.equal(a.user.name, b.user.name)
  assert.deepEqual(b.people.map(user => user.id), [b.user.id])
  assert.deepEqual(b.workspaces.map(ws => ws.url), [pathB])
  await checkCache(member, b.user.id, [a.user.id])
  assert.equal(await spectator.locator('#scroll .page-title').count(), 0)
  await spectator.close()
  // Reopening another account's bare workspace URL must not loop through
  // sign-in or offer to join it. The current session still owns its home.
  const foreign = await member.context().newPage()
  const attempts = []
  foreign.on('request', r => { if (r.method() === 'POST') attempts.push(new URL(r.url()).pathname) })
  await foreign.goto(base + pathA, { waitUntil: 'domcontentloaded' })
  await foreign.locator('.bl-gate h1').waitFor()
  assert.equal(await foreign.locator('.bl-gate input[name=username], #scroll .page-title').count(), 0)
  assert.equal(await button(foreign, '申请访问').count(), 0)
  assert.deepEqual(attempts, [])
  const home = foreign.getByRole('link', { name: '前往我的工作区' })
  assert.equal(await home.getAttribute('href'), pathB)
  assert.ok((await foreign.locator('.bl-gate').innerText()).includes(second.username))
  await foreign.goto(base + '/#/' + original.id)
  await foreign.getByText('此账号暂无页面访问权限').waitFor()
  assert.equal(await home.getAttribute('href'), pathB)
  assert.equal(await button(foreign, '使用工作区独立账号登录').count(), 0)
  await home.click()
  await waitForEditor(foreign)
  assert.equal(pathname(foreign), pathB)
  await checkSnapshot(foreign, noteB, [noteA, original])
  await foreign.close()
  await logout(member)
  await setPolicy('关闭注册')
  await member.reload()
  await button(member, '登录').waitFor()
  assert.equal(await button(member, '注册账号').count(), 0)
  const signIn = async () => {
    const form = await fillAccount(member, first)
    await submit(member, 'login', () => button(form, '登录').click())
    await waitForEditor(member)
    assert.equal(pathname(member), pathA)
    await checkSnapshot(member, noteA, [noteB, original])
    await checkCache(member, a.user.id, [b.user.id])
  }
  await signIn()
  console.log('PASS same display name, different account and workspace, distinct local cache, closed sign-in')

  // Joining the actual primary workspace must remain an explicit choice.
  const invitation = await api(owner, 'invite', { kind: 'member' })
  const gate = await member.context().newPage()
  await gate.goto(base + '/#join=' + invitation.code)
  await button(gate, '使用当前账号接受邀请').waitFor()
  assert.ok((await gate.locator('.bl-gate').innerText()).includes(first.username))
  assert.deepEqual((await api(member, 'sync')).workspaces.map(ws => ws.url), [pathA])
  await submit(gate, 'accept', () => button(gate, '使用当前账号接受邀请').click())
  await workspaceReady(gate)
  assert.equal(pathname(gate), '/')
  const joined = await api(gate, 'sync')
  assert.equal(joined.user.id, a.user.id)
  assert.equal(joined.user.kind, 'member')
  assert.ok(!Object.hasOwn(joined.doc.pages, original.id))
  assert.ok(!Object.hasOwn(joined.doc.pages, noteA.id))
  assert.deepEqual(joined.workspaces.map(ws => ws.url).sort(), ['/', pathA])
  await switchTo(gate, pathA, a.workspace.name)
  await switchTo(gate, '/', joined.workspace.name)
  console.log('PASS primary invitation, no automatic membership, explicit two-way switching')

  await submit(owner, 'admin-overview', () => button(admin, '刷新概览').click())
  const target = admin.locator('.bl-site-account').filter({ has: owner.getByText(first.username, { exact: true }) })
  await target.locator('summary').click()
  assert.equal(await admin.getByText(noteA.title).count(), 0)
  assert.equal(await admin.getByText(noteB.body).count(), 0)
  await button(target, '封禁账号').click()
  await submit(owner, 'admin-ban', () => button(target, '确认封禁').click())
  for (const path of [pathA, '/']) {
    const r = await member.context().request.post(base + path + 'api/team', {
      headers: { Origin: base, 'X-Boundless': '1', 'X-Actor': a.user.id }, data: { action: 'sync' },
    })
    assert.ok([401, 403].includes(r.status()), 'Old session survived site ban')
  }
  await Promise.all([member, gate].map(tab => tab.locator('.bl-gate').waitFor()))
  for (const tab of [member, gate]) assert.equal(await tab.locator('#scroll .page-title').count(), 0)
  await checkCache(member, null)
  await button(target, '解除封禁').click()
  await submit(owner, 'admin-ban', () => button(target, '确认解封').click())
  await member.goto(base + '/')
  await signIn()
  await checkSnapshot(owner, original, [noteA, noteB])
  assert.equal(await gate.locator('#scroll .page-title').count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS real two-workspace revocation, cache cleanup and private edit after sign-in')
})
