// Exercise actual page projections in addition to the role labels. Only a
// fresh loopback service and synthetic accounts participate in this test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const picker = (root, name) => root.getByRole('combobox', { name, exact: true })

await withWorkspace(async (url, browser) => {
  const { headers, cookie, authenticated: owner } = await newOwner(url)
  const endpoint = url + '/api/team'
  const api = async (action, data = {}, auth = owner) => {
    const res = await fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify({ action, ...data }) })
    assert.equal(res.status, 200, action + ' HTTP ' + res.status)
    return res.json()
  }
  const initial = await api('sync')
  const root = Object.keys(initial.doc.pages)[0]
  const joined = async (name, guest = false) => {
    const { code } = await api('invite', guest ? { page: root, kind: 'guest', role: 1 } : { kind: 'member' })
    const res = await fetch(endpoint, {
      method: 'POST', headers,
      body: JSON.stringify({ action: 'join', username: 'user_' + name, name, password: randomUUID(), invite: code }),
    })
    assert.ok(res.ok)
    const cookie = res.headers.getSetCookie()[0].split(';')[0]
    const auth = { ...headers, Cookie: cookie }
    return { auth, cookie, id: (await api('me', {}, auth)).user.id }
  }
  const alice = await joined('Alice'), bob = await joined('Bob'), admin = await joined('Admin')
  const guest = await joined('Visitor', true), disabled = await joined('Inactive')
  await api('role', { user: admin.id, kind: 'admin' })
  await api('disable', { user: disabled.id, disabled: true })
  const card = (page, name) => page.locator('.bl-space-card').filter({ hasText: name })
  const space = async (name, visibility, role, kind = 'space') => (await api('space', { name, visibility, role, kind })).id
  const privateId = await space('Private space', 'private', 1)
  const groupId = await space('Readers', 'private', 1, 'group')
  const closedId = await space('Review', 'closed', 2)
  const legacyId = await space('Legacy', 'closed', 3)
  const current = async id => (await api('members')).spaces.find(sp => sp.id === id)
  const roleOf = async (u, id) => (await api('sync', {}, u.auth)).roles[id] || 0
  await api('membership', { id: privateId, user: alice.id, role: 4 })
  await api('membership', { id: groupId, user: alice.id, role: 1 })
  await api('membership', { id: groupId, user: bob.id, role: 2 })
  await api('membership', { id: legacyId, user: alice.id, role: 3 })
  const doc = id => ({
    id, title: 'Synthetic ' + id, parent: null, props: {}, created: 1, updated: 1,
    blocks: [{ id: id + '_body', type: 'text', html: 'Local sample' }],
  })
  const { rev, access, versions } = await api('sync')
  await api('commit', { request: randomUUID(), since: rev, access, versions,
    delta: { pages: { alpha: doc('alpha'), beta: doc('beta') } } })
  await api('move-space', { page: 'alpha', space: privateId })
  await api('grant', { page: 'beta', target: groupId, role: 4 })
  await api('grant', { page: 'beta', target: bob.id, role: 1 })
  assert.equal(await roleOf(alice, 'alpha'), 4)
  assert.equal(await roleOf(bob, 'alpha'), 0)
  const errors = []
  const view = async cookie => {
    const page = await openPage(browser, url, cookie)
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.name))
    await page.context().route('**/*', route => {
      if (new URL(route.request().url()).origin === url) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.context().routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin === url.replace('http:', 'ws:')) return socket.connectToServer()
      errors.push('Unexpected external socket')
      void socket.close()
    })
    await page.goto(url + '/')
    await waitForEditor(page)
    await page.locator('#sidebar .bl-side-settings').click()
    await page.locator('#dialog .bl-settings-modal').waitFor()
    return page
  }
  const manage = async (page, name) => {
    const tab = button(page, '团队与群组')
    if (await tab.getAttribute('aria-current') !== 'page') await tab.click()
    await card(page, name).getByRole('button', { name: /^管理/ }).click()
    const modal = page.locator('.bl-space-editor')
    await modal.waitFor()
    return modal
  }
  const pick = async (page, label, text) => {
    await picker(page, label).click()
    await page.locator('.pick-list [role=option]').filter({ hasText: text }).first().click()
  }
  const visitor = await view(guest.cookie)
  assert.equal(await button(visitor, '团队与群组').count(), 0)
  const manager = await view(admin.cookie)
  const closed = await manage(manager, 'Review')
  assert.equal(await button(closed, '解散').count(), 0)
  assert.equal(await picker(closed, '移交管理权').count(), 0)
  await button(closed, '返回').click()
  await card(manager, 'Review').waitFor()
  assert.equal(await card(manager, 'Private space').count(), 0)
  const regular = await view(alice.cookie)
  await button(regular, '团队与群组').click()
  await card(regular, 'Private space').waitFor()
  assert.equal(await button(card(regular, 'Private space'), '管理').count(), 0)
  assert.equal(await button(card(regular, 'Review'), '申请加入').count(), 1)
  await button(card(regular, 'Review'), '申请加入').click()
  await card(regular, 'Review').getByText(/已申请加入/).waitFor()
  console.log('PASS guest exclusions, private-space visibility and manager/owner separation')

  const page = await view(cookie)
  const writes = []
  page.on('request', request => {
    if (request.url() !== endpoint || request.method() !== 'POST') return
    const data = request.postDataJSON()
    if (['membership', 'space', 'transfer-space', 'remove-space'].includes(data.action)) writes.push(data)
  })
  const modal = await manage(page, 'Private space')
  const saved = () => page.locator('.bl-space-editor:not([aria-busy])').waitFor()
  const save = async () => {
    await button(modal, '保存').click()
    await page.locator('.bl-settings-modal').waitFor()
  }
  const name = modal.getByPlaceholder('名称', { exact: true })
  await name.fill('Editing draft')
  await pick(page, '新加入默认权限', '可编辑')
  const add = picker(modal, '新添加成员的权限')
  assert.equal(await add.evaluate(el => el.value), '1', 'an unsaved default must not affect membership writes')
  await picker(modal, '选择要添加的成员').click()
  const choices = await page.locator('.pick-list').innerText()
  assert.doesNotMatch(choices, /Visitor|Inactive|Alice/)
  await page.getByRole('option', { name: /Bob/ }).click()
  await button(modal, '添加成员').click()
  await picker(modal, 'Bob 的实际权限').waitFor()
  assert.equal(await name.inputValue(), 'Editing draft')
  assert.equal((await current(privateId)).default_role, 1)
  assert.equal(await roleOf(bob, 'alpha'), 1)
  assert.equal(await roleOf(alice, 'alpha'), 4)
  await save()
  assert.deepEqual(writes.map(x => x.action), ['membership', 'space'])
  assert.equal(writes[0].expectedRole, 0)
  assert.equal((await current(privateId)).default_role, 4)
  assert.equal(await roleOf(bob, 'alpha'), 1)
  assert.equal(await roleOf(alice, 'alpha'), 4)
  console.log('PASS saved and draft defaults, pending name retained, single-person write and page roles')

  await manage(page, 'Review')
  await pick(page, '新加入默认权限', '可编辑')
  await button(modal, '允许（可评论）').click()
  await page.locator('.bl-settings-modal').waitFor()
  assert.equal(writes.at(-1).expectedRole, 0)
  assert.equal((await current(closedId)).users[alice.id], 2)
  assert.equal((await current(closedId)).default_role, 2)
  console.log('PASS approval uses the saved default instead of an unsaved role')

  await manage(page, 'Readers')
  assert.equal(await roleOf(bob, 'beta'), 4)
  await pick(page, 'Bob 的实际权限', '仅查看')
  await saved()
  assert.equal(writes.at(-1).expectedRole, 2)
  assert.equal((await current(groupId)).users[bob.id], 1)
  assert.equal(await roleOf(bob, 'beta'), 4)
  await pick(page, 'Bob 的实际权限', '移出群组')
  await saved()
  assert.equal(writes.at(-1).expectedRole, 1)
  assert.equal(await roleOf(bob, 'beta'), 1)
  assert.equal(await roleOf(alice, 'beta'), 4)
  await button(modal, '返回').click()
  await manage(page, 'Legacy')
  assert.equal(await picker(modal, '新加入默认权限').evaluate(el => el.value), '3')
  assert.equal(await picker(modal, 'Alice 的实际权限').evaluate(el => el.value), '3')
  await name.fill('Legacy recheck')
  await save()
  assert.equal((await current(legacyId)).default_role, 3)
  assert.equal((await current(legacyId)).users[alice.id], 3)
  console.log('PASS group grant vs direct access, removal, legacy content-only permissions preserved')

  await manage(page, 'Editing draft')
  await pick(page, '移交管理权', 'Alice')
  await button(page.locator('.modal').last(), '取消').click()
  await button(modal, '解散').click()
  await button(page.locator('.modal').last(), '取消').click()
  assert.equal(writes.filter(x => ['remove-space', 'transfer-space'].includes(x.action)).length, 0)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await modal.locator('.modal-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1300, height: 820 })
  console.log('PASS narrow editor, transfer and deletion cancelled without a write')

  // Another manager adds the pending selection while the dialog is open.
  await pick(page, '选择要添加的成员', 'Admin')
  await pick(page, '新添加成员的权限', '仅查看')
  const before = writes.length
  await api('membership', { id: privateId, user: admin.id, role: 4 })
  await button(modal, '添加成员').click()
  await saved()
  assert.equal((await current(privateId)).users[admin.id], 4, 'a stale add must not lower existing access')
  assert.equal(writes.length, before)
  assert.deepEqual(errors, [])
  assert.equal((await current(closedId)).default_role, 2)
  console.log('PASS stale membership selection cannot lower a concurrent grant')

  // Place a second real membership edit after the fresh read and before
  // delivery of the browser's removal. The server must check expectedRole.
  let raced = false
  await page.route(endpoint, async route => {
    const request = route.request().postDataJSON()
    if (!raced && request.action === 'membership' && request.user === bob.id && request.role === 0) {
      raced = true
      await api('membership', { id: privateId, user: bob.id, role: 4 })
    }
    return route.continue()
  })
  const staleResponse = page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.action === 'membership')
  await pick(page, 'Bob 的实际权限', '移出空间')
  assert.equal((await staleResponse).status(), 409)
  await saved()
  assert.equal(writes.at(-1).expectedRole, 1)
  assert.equal((await current(privateId)).users[bob.id], 4)
  assert.equal(await roleOf(bob, 'alpha'), 4)
  assert.equal(await picker(modal, 'Bob 的实际权限').evaluate(el => el.value), '4')
  await pick(page, 'Bob 的实际权限', '可评论')
  await saved()
  assert.equal(writes.at(-1).expectedRole, 4)
  assert.equal(await roleOf(bob, 'alpha'), 2)
  console.log('PASS conflict after the preflight, refreshed role, explicit retry and persisted page access')

  // Transfer away the private space in a second session. The retired owner
  // remains an editor, but the open management dialog cannot mutate roles.
  const beforeTransfer = writes.length
  await api('transfer-space', { id: privateId, user: alice.id })
  await pick(page, 'Bob 的实际权限', '移出空间')
  await card(page, 'Editing draft').waitFor()
  assert.equal(writes.length, beforeTransfer)
  assert.equal(await button(card(page, 'Editing draft'), '管理').count(), 0)
  assert.equal(await roleOf(bob, 'alpha'), 2)
  assert.deepEqual(errors, [])
  console.log('PASS lost management rights retire an open editor without a membership write')
})
