import { changedPages } from './changed-pages.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

test('newly typed mention on an existing note during revocation', { timeout: 40000 }, async () => withWorkspace(async (base, browser) => {
  const owner = await newOwner(base)
  const request = async (headers, action, data = {}) => {
    const result = await fetch(base + '/api/team', { method: 'POST', headers, body: JSON.stringify({ action, ...data }) })
    assert.equal(result.status, 200, action)
    return result
  }
  const admin = async (...args) => (await request(owner.authenticated, ...args)).json()
  const space = (await admin('space', { name: 'Alpha', visibility: 'private' })).id
  const { code } = await admin('invite', { kind: 'member' })
  const joined = await request(owner.headers, 'join', { username: 'sample_edit', name: 'Editor',
    invite: code, password: randomUUID() })
  const cookie = joined.headers.getSetCookie()[0].split(';')[0]
  const edit = async (...args) => (await request({ ...owner.headers, Cookie: cookie }, ...args)).json()
  const user = (await edit('sync')).user.id
  await admin('membership', { id: space, user, role: 4 })
  const create = async (post, id, title, target) => {
    const head = await post('sync')
    const note = { id, title, parent: null, created: 1, updated: 1, icon: '', props: {},
      blocks: [{ id: id + '_b', type: 'text', html: 'Original body' }] }
    await post('commit', { since: head.rev, access: head.access, versions: head.versions,
      delta: { pages: { [id]: note } }, createInSpace: target })
  }
  await create(admin, 'gone', 'Team page', { page: 'gone', space })
  await create(edit, 'personal', 'My page')
  await create(edit, 'kept', 'Another note')
  const start = await edit('sync')
  assert.equal(start.roles.gone, 4)
  assert.equal(start.roles.personal, 5)
  const page = await openPage(browser, base, cookie)
  const context = page.context()
  context.setDefaultTimeout(5000)
  const received = Promise.withResolvers(), release = Promise.withResolvers()
  const writes = [], statuses = []
  try {
    page.on('dialog', d => d.accept())
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
    await page.goto(base + '/#/personal')
    await waitForEditor(page, 'personal')
    await page.route('**/api/team', async route => {
      const msg = route.request().postDataJSON()
      if (msg.action !== 'commit') return route.continue()
      writes.push(changedPages(msg))
      if (writes.length === 1) {
        received.resolve()
        await release.promise
      }
      if (writes.length > 2) return route.abort()
      const response = await route.fetch()
      statuses.push(response.status())
      await route.fulfill({ response }).catch(() => {})
    })
    await page.locator('#sidebar .bl-space[data-space="' + space + '"] > .bl-row > button.icon-btn').click()
    await received.promise
    await page.locator('#scroll .page-title').fill('Typed root')
    await page.locator('#sidebar .side-page[data-page="personal"] .page-open').first().click()
    await waitForEditor(page, 'personal')
    const body = page.locator('#scroll .blocks .rich').first()
    await body.fill('My words')
    await body.evaluate(el => {
      el.insertAdjacentHTML('beforeend', ' <a href="#/gone">Team page</a> <a href="#/kept">Another note</a> <b>More</b>')
      el.dispatchEvent(new InputEvent('input', { bubbles: true }))
    })
    await admin('membership', { id: space, user, role: 0 })
    const settled = page.waitForResponse(r => r.url() === base + '/api/team' && r.status() === 200 &&
      r.request().postDataJSON()?.action === 'commit' && changedPages(r.request().postDataJSON())?.personal)
    release.resolve()
    await settled
    const head = await edit('sync')
    const accepted = head.doc.pages.personal.blocks[0].html
    const copy = await page.locator('#dialog .bl-quote').allTextContents()
    assert.equal(head.doc.pages.gone, undefined)
    assert.deepEqual(statuses, [403, 200])
    assert.doesNotMatch(JSON.stringify(writes.slice(1)), /Team page|#\/gone/)
    assert.doesNotMatch(accepted + copy.join(''), /Team page|#\/gone/)
    assert.match(accepted, /My words/)
    assert.match(accepted, /#\/kept/)
    assert.match(accepted, /More/)
    assert.match(copy.join(''), /Typed root/)
  } finally { release.resolve(); await context.close() }
}))
