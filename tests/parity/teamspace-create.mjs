// Live editor + two real sessions. Hold requests before transmission, never
// substitute server snapshots, ACL decisions or application state.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const row = id => '.side-page[data-page="' + id + '"]'
const title = page => page.locator('#scroll .page-title')
const body = page => page.locator('#scroll .blocks .rich').first()
const current = page => title(page).evaluate(el => el.closest('[data-doc]').dataset.doc)
const newIds = (before, after) => Object.keys(after.doc.pages).filter(id => !before.doc.pages[id])

async function persisted(sync, id, expected, text) {
  const until = Date.now() + 9000
  for (;;) {
    const state = await sync(), note = state.doc.pages[id]
    if (note?.title === expected && (!text || note.blocks.some(b => b.html === text))) return state
    assert.ok(Date.now() < until, 'missing persisted text for ' + expected)
    await delay(60)
  }
}

test('sidebar creation keeps team pages out of Private', { timeout: 50000 }, async t => withWorkspace(async (base, browser) => {
  const owner = await newOwner(base), endpoint = base + '/api/team'
  const post = async (headers, action, fields = {}) => {
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ action, ...fields }) })
    assert.equal(response.status, 200, action)
    return response
  }
  const admin = async (...args) => (await post(owner.authenticated, ...args)).json()
  const space = (await admin('space', { name: 'Design', kind: 'space', visibility: 'private' })).id
  const { code } = await admin('invite', { kind: 'member' })
  const joined = await post(owner.headers, 'join', { invite: code, username: 'sample_writer', name: 'Writer', password: randomUUID() })
  const cookie = joined.headers.getSetCookie()[0].split(';')[0]
  const sync = async () => (await post({ ...owner.headers, Cookie: cookie }, 'sync')).json()
  const user = (await sync()).user.id, original = (await admin('sync')).doc.home
  await admin('membership', { id: space, user, role: 4 })
  await admin('grant', { page: original, target: user, role: 1 })
  const tree = '#sidebar .bl-space[data-space="' + space + '"]'
  const inside = (page, id) => page.locator(tree + ' ' + row(id))
  const errors = [], actions = []
  async function open(token) {
    const page = await openPage(browser, base, token)
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    await page.context().route(url => url.origin !== base, route => route.abort())
    await page.context().routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) return socket.connectToServer()
      void socket.close()
    })
    // Keep the private IDs observed on every DOM update, including a fresh boot.
    await page.addInitScript(() => {
      const seen = window.observedPrivate = new Set()
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('#sidebar [data-section="private"] .side-page[data-page]'))
          seen.add(el.dataset.page)
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-page'] })
    })
    await page.goto(base + '/#/' + original)
    await waitForEditor(page, original)
    return page
  }
  const author = await open(cookie), peer = await open(owner.cookie)
  const add = author.locator(tree + ' > .bl-row > button.icon-btn')
  const toggle = author.locator(tree + ' > .bl-row > .nav-btn')
  const privateRow = id => author.locator('#sidebar [data-section="private"] ' + row(id))
  const noFlash = async (page, id) => assert.ok(!await page.evaluate(id => window.observedPrivate.has(id), id), 'private flash')
  author.on('request', req => {
    if (req.url() === endpoint && req.method() === 'POST') actions.push(req.postDataJSON())
  })

  let prior
  await t.test('private + creates a private page, shared + opens collaboration on a different new page', async () => {
    const head = key => author.locator('#sidebar [data-section="' + key + '"] .side-section-head')
    await head('private').getByRole('button', { name: /添加到「私人」|Add to "Private"/ }).click()
    prior = await current(author)
    assert.notEqual(prior, original)
    await title(author).fill('Personal')
    assert.equal((await persisted(sync, prior, 'Personal')).areas[prior], 'mine')
    await privateRow(prior).waitFor()
    await head('shared').getByRole('button', { name: /开始协作|Start collaborating/ }).click()
    const panel = author.locator('#dialog .bl-share-dialog')
    await panel.locator('.bl-share-main').waitFor()
    const collab = await current(author)
    assert.ok(![prior, original].includes(collab))
    assert.equal(await panel.getAttribute('data-page'), collab)
    assert.equal((await sync()).areas[collab], 'mine')
    assert.equal((await admin('sync')).doc.pages[collab], undefined)
    assert.ok(!actions.some(a => a.createInSpace || ['grant', 'invite', 'move-space'].includes(a.action)))
    await author.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  })

  const cases = ['collapsed + with an unsaved prior edit', 'expanded + after a network interruption', 'permission denied in flight']
  for (const [index, label] of cases.entries()) await t.test(label, async () => {
    const slow = index === 0, retry = index === 1, denied = index === 2
    await privateRow(prior).locator('.page-open').click()
    await waitForEditor(author, prior)
    if (await toggle.getAttribute('aria-expanded') !== String(!slow)) await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), String(!slow))
    const before = await sync(), expected = 'Design ' + index, text = 'Team text ' + index
    const release = Promise.withResolvers(), commits = [], statuses = []
    const intercept = async route => {
      const msg = route.request().postDataJSON()
      if (msg.action !== 'commit') return route.continue()
      commits.push(msg)
      if (commits.length === 1) {
        await release.promise
        if (retry) return route.abort('connectionreset')
      }
      const response = await route.fetch()
      statuses.push(response.status())
      await route.fulfill({ response })
    }
    await author.route(endpoint, intercept)
    try {
      const first = author.waitForRequest(r => r.url() === endpoint && r.postDataJSON()?.action === 'commit')
      if (slow) {
        await body(author).fill('Unsent personal text')
        assert.ok((await first).postDataJSON().delta.pages[prior])
      }
      await add.click()
      const id = await current(author)
      assert.ok(id && !before.doc.pages[id])
      assert.equal(await title(author).evaluate(el => el === document.activeElement), true)
      await author.keyboard.type(expected)
      await author.keyboard.press('Enter')
      await author.keyboard.type(text)
      await first
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      assert.equal(await author.locator('#dialog .bl-share-dialog').count(), 0)
      assert.equal(await title(author).innerText(), expected)
      assert.equal(await body(author).innerText(), text)
      await author.locator('#sidebar [data-section="favorite"] .section-text').click()
      await inside(author, id).waitFor()
      await noFlash(author, id)
      const held = await sync()
      assert.equal(held.doc.pages[id], undefined)
      if (slow) assert.ok(!held.doc.pages[prior].blocks.some(b => b.html === 'Unsent personal text'))
      if (denied) await admin('membership', { id: space, user, role: 1 })
      release.resolve()
      if (denied) {
        const backup = author.locator('#dialog .bl-quote')
        assert.equal(await backup.textContent(), expected + '\n' + text)
        assert.deepEqual(statuses, [403])
        assert.deepEqual(newIds(before, await sync()), [])
        assert.equal((await admin('sync')).doc.pages[id], undefined)
        assert.equal(await add.count(), 0)
        assert.equal(await inside(author, id).count(), 0)
        await noFlash(author, id)
      } else {
        const saved = await persisted(sync, id, expected, text)
        assert.deepEqual(newIds(before, saved), [id])
        assert.equal(saved.areas[id], space)
        assert.equal(saved.areas[prior], 'mine')
        assert.ok(saved.doc.pages[prior].blocks.some(b => b.html === 'Unsent personal text'))
        assert.ok(statuses.length && statuses.every(s => s === 200))
        await inside(peer, id).filter({ hasText: expected }).locator('.page-open').click()
        await waitForEditor(peer, id)
        const visible = await admin('sync')
        assert.equal(visible.areas[id], space)
        assert.equal(visible.doc.pages[prior], undefined)
        for (const page of [author, peer]) {
          await noFlash(page, id)
          await page.reload()
          await waitForEditor(page, id)
          await inside(page, id).waitFor()
          assert.equal(await title(page).innerText(), expected)
          assert.equal(await body(page).innerText(), text)
          await noFlash(page, id)
        }
      }
      const writes = commits.filter(m => m.delta.pages?.[id])
      assert.deepEqual(writes[0]?.createInSpace, { page: id, space })
      assert.equal(writes.filter(m => m.createInSpace).length, retry ? 2 : 1)
      if (retry) {
        assert.ok(writes[0].request)
        assert.deepEqual(writes[1], writes[0], 'retry must reuse the entire atomic request')
      }
      assert.ok(!actions.some(a => a.action === 'move-space'))
    } finally {
      release.resolve()
      await author.unroute(endpoint, intercept)
    }
  })
  assert.deepEqual(errors, [])
}))

test('a new workspace without an AI worker opens without requests to AI', async () => withWorkspace(async (base, browser) => {
  const { cookie, authenticated } = await newOwner(base)
  const mode = await fetch(base + '/mode.json', { headers: authenticated })
  assert.equal((await mode.json()).aiEnabled, false)
  const p = await openPage(browser, base, cookie)
  const requests = []
  p.on('request', r => { if (r.url() === base + '/api/ai') requests.push(r.url()) })
  try {
    await p.goto(base)
    await waitForEditor(p)
    await p.locator('#sidebar .bl-side-settings').click()
    await p.getByText('AI 与模型', { exact: true }).first().click()
    await p.getByText(/此站点未启用 AI/).waitFor()
    assert.equal(await p.locator('.bl-floating-ai, #bl-home-ai, .bl-new-chat').count(), 0)
    assert.deepEqual(requests, [])
  } finally {
    await p.context().close()
  }
}, { enableAI: false }))
