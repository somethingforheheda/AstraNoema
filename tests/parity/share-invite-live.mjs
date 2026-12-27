// A real concurrent edit must not be downgraded by the invite picker.
// This suite owns a new loopback site, browser profile and synthetic users.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

assert.ok(process.env.BOUNDLESS_TEAM_BIN, 'Set the test Rust Team binary')
const button = (page, name) => page.getByRole('button', { name, exact: true })

await withWorkspace(async (base, browser) => {
  const { headers, authenticated, cookie } = await newOwner(base)
  const errors = []
  const endpoint = base + '/api/team'
  const api = async (action, payload = {}, credentials = authenticated) => {
    const response = await fetch(endpoint, {
      method: 'POST', headers: credentials, body: JSON.stringify({ action, ...payload }),
    })
    assert.equal(response.status, 200, action + ' HTTP ' + response.status)
    return response.json()
  }
  for (const username of ['first@example.invalid', 'second', 'third']) {
    const { code } = await api('invite', { kind: 'member' })
    await api('join', { username, name: 'Same name', password: randomUUID(), invite: code }, headers)
  }
  const group = await api('space', { kind: 'group', name: 'Readers', visibility: 'private' })
  const head = await api('sync')
  const id = Object.keys(head.doc.pages)[0]
  const userId = name => head.people.find(p => p.username === name).id
  const a = userId('first@example.invalid'), b = userId('second'), c = userId('third')
  const sharing = () => api('sharing', { page: id })
  assert.deepEqual((await sharing()).grants, {})
  const fresh = async cookie => {
    const page = await openPage(browser, base, cookie)
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.name))
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === base || ['blob:', 'data:'].includes(url.protocol)) return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await page.context().routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) return socket.connectToServer()
      errors.push('Unexpected external socket')
      void socket.close()
    })
    return page
  }
  const page = await fresh(cookie)
  const writes = []
  let raced = false
  await page.route(endpoint, async route => {
    const data = route.request().postDataJSON()
    if (data?.action === 'grant') {
      writes.push({ target: data.target, role: data.role, protected: data.onlyIfAbsent })
      if (!raced && data.target === b) {
        raced = true
        // Another editor grants edit permissions AFTER the UI preflight but
        // BEFORE the queued view-only invitation reaches the server.
        await api('grant', { target: b, page: id, role: 4 })
      }
    }
    return route.continue()
  })
  await page.goto(base + '/#/' + id)
  await waitForEditor(page, id)
  await page.locator('#bar .bl-share').click()
  const entry = page.locator('.bl-invite-line input')
  const owner = page.locator('.bl-share-invite')
  await entry.fill('first@example.invalid, Readers，@second, third')
  await button(owner, '邀请').click()
  assert.equal(await owner.locator('.bl-invite-targets > .bl-row').count(), 4)
  assert.equal(writes.length, 0)
  const conflict = page.waitForResponse(r => r.url() === endpoint &&
    r.request().postDataJSON()?.action === 'grant' && r.request().postDataJSON().target === b)
  await button(owner, '确认邀请').click()
  assert.equal((await conflict).status(), 409)
  await button(owner, '刷新共享列表').waitFor()
  const report = await owner.locator('.bl-invite-review').innerText()
  assert.match(report, /已授权 first@example.invalid、Readers/)
  assert.match(report, /尚未确认 second、third/)
  assert.deepEqual(writes, [a, group.id, b].map(target => ({ target, role: 1, protected: true })))
  const after = await sharing()
  assert.deepEqual(after.grants, { [a]: 1, [group.id]: 1, [b]: 4 })
  assert.equal(after.general, null)
  assert.equal(after.public, null)
  console.log('PASS concurrent 409, exact recipients and persisted grants, no downgrade or public link')

  await button(owner, '刷新共享列表').click()
  await entry.fill('third')
  await button(owner, '邀请').click()
  await owner.getByRole('combobox', { name: '邀请权限' }).click()
  await page.getByRole('option', { name: /可评论/ }).click()
  await button(owner, '确认邀请').click()
  await entry.waitFor()
  assert.deepEqual((await sharing()).grants, { [a]: 1, [group.id]: 1, [b]: 4, [c]: 2 })
  console.log('PASS grant a remaining recipient after refreshing, prior roles intact')

  await entry.fill('outside@example.invalid')
  await button(owner, '邀请').click()
  await button(owner, '通过链接邀请').click()
  const created = page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON()?.action === 'invite')
  await button(page, '生成邀请链接').click()
  const response = await created
  assert.ok(response.ok())
  assert.deepEqual(response.request().postDataJSON(), { action: 'invite', page: id, kind: 'guest', role: 2, minutes: 1440 })
  const link = await page.locator('#dialog input[readonly]').inputValue()
  assert.ok(link.startsWith(base + '/#join='))
  const guest = await fresh()
  await guest.goto(link)
  await guest.locator('input[name=username]').fill('invitee')
  await guest.locator('input[name=password]').fill(randomUUID())
  await button(guest, '加入工作区').click()
  await waitForEditor(guest, id)
  const projection = await guest.context().request.post(endpoint, { headers, data: { action: 'sync' } })
  assert.equal(projection.status(), 200)
  const data = await projection.json()
  assert.equal(data.user.kind, 'guest')
  assert.equal(data.roles[id], 2)
  assert.deepEqual(Object.keys(data.doc.pages), [id])
  assert.equal((await sharing()).hasInvites, false)
  assert.deepEqual(errors, [])
  console.log('PASS one-use invite with no address in request, guest sees only the chosen page')
})
