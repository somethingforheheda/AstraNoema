// A 403 for one in-flight edit must not silently delete independent text
// created later. The first request is suspended *before* it reaches the server.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

test('queued teamspace drafts during revocation', { timeout: 60000 }, async t => withWorkspace(async (base, browser) => {
  const owner = await newOwner(base)
  const request = async (headers, action, data = {}) => {
    const result = await fetch(base + '/api/team', { method: 'POST', headers, body: JSON.stringify({ action, ...data }) })
    assert.equal(result.status, 200, action)
    return result
  }
  const admin = async (...args) => (await request(owner.authenticated, ...args)).json()
  const original = (await admin('sync')).doc.home
  const a = (await admin('space', { name: 'Alpha', visibility: 'private' })).id
  const b = (await admin('space', { name: 'Beta', visibility: 'private' })).id
  for (const denied of ['P', 'PA', 'PAB', 'A', 'AB', 'P_mixed']) await t.test(denied, async () => {
    const { code } = await admin('invite', { kind: 'member' })
    const joined = await request(owner.headers, 'join', { username: 'sample_' + denied.toLowerCase(), name: 'Editor',
      invite: code, password: randomUUID() })
    const cookie = joined.headers.getSetCookie()[0].split(';')[0]
    const sync = async () => (await request({ ...owner.headers, Cookie: cookie }, 'sync')).json()
    const user = (await sync()).user.id
    for (const id of [a, b]) await admin('membership', { id, user, role: 4 })
    await admin('grant', { page: original, target: user, role: 4 })
    const before = await sync()
    const page = await openPage(browser, base, cookie)
    const context = page.context()
    context.setDefaultTimeout(6000)
    const received = Promise.withResolvers(), release = Promise.withResolvers()
    const attempts = [], results = [], ids = []
    const prior = denied.includes('P')
    const spaces = [[a, 'A'], [b, 'B']]
    const backupOnly = label => denied.includes(label) || (denied === 'P_mixed' && label === 'A')
    const kept = spaces.filter(([, label]) => !backupOnly(label))
    try {
      page.on('dialog', d => d.accept())
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
      await page.goto(base + '/#/' + original)
      await waitForEditor(page, original)
      await page.route('**/api/team', async route => {
        const msg = route.request().postDataJSON()
        if (msg.action !== 'commit') return route.continue()
        attempts.push(msg.createInSpace?.space)
        if (attempts.length === 1) {
          received.resolve()
          await release.promise
        }
        const response = await route.fetch()
        results.push(response.status())
        await route.fulfill({ response }).catch(() => {})
      })
      const title = page.locator('#scroll .page-title')
      if (prior) {
        await title.fill('Revoked edit')
        await received.promise
      }
      for (const [space, label] of spaces) {
        await page.locator('#sidebar .bl-space[data-space="' + space + '"] > .bl-row > button.icon-btn').click()
        if (!prior && space === a) await received.promise
        ids.push(await title.evaluate(el => el.closest('[data-doc]').dataset.doc))
        await title.fill(label + ' title')
        const body = page.locator('#scroll .blocks .rich').first()
        await body.fill(label + ' body')
        if (denied === 'P_mixed' && label === 'A') await body.evaluate((el, id) => {
          el.insertAdjacentHTML('beforeend', '<a href="#/' + id + '">Old page label</a>' +
            '<span data-bl-private="1234">Protected detail</span><span data-person="111111111111111111111111">Member</span>')
          el.dispatchEvent(new InputEvent('input', { bubbles: true }))
          if (!el.querySelector('a') || el.querySelector('[data-bl-private]') || !el.textContent.startsWith('A body'))
            throw Error('A foreign slot must not discard the editable part of the draft')
        }, original)
      }
      if (prior) await admin('grant', { page: original, target: user, role: 0 })
      for (const [id, label] of spaces) if (denied.includes(label)) await admin('membership', { id, user, role: 0 })
      release.resolve()
      const stop = Date.now() + 3500
      while (Date.now() < stop && results.length <= kept.length) await delay(30)
      await delay(280) // Include any debounced follow-up.
      assert.deepEqual(results, [403, ...kept.map(() => 200)])
      assert.deepEqual(attempts, [prior ? undefined : a, ...kept.map(([id]) => id)])
      const head = await sync()
      assert.equal(Boolean(head.doc.pages[original]), !prior)
      const added = Object.keys(head.doc.pages).filter(id => !before.doc.pages[id])
      assert.deepEqual(added.sort(), ids.filter((_, i) => !backupOnly(spaces[i][1])).sort())
      const backup = await page.locator('#dialog .bl-quote').allTextContents()
      const expected = []
      for (const [index, [space, label]] of spaces.entries()) {
        const id = ids[index]
        if (backupOnly(label)) expected.push(label + ' title\n' + label + ' body')
        else {
          assert.equal(head.areas[id], space)
          assert.equal(head.doc.pages[id].title, label + ' title')
          assert.equal(head.doc.pages[id].blocks[0].html, label + ' body')
        }
      }
      assert.deepEqual(backup, expected.length ? [expected.join('\n\n---\n\n')] : [])
      if (prior) assert.equal(await page.getByText('Revoked edit', { exact: true }).count(), 0)
      if (!backupOnly('B')) assert.equal(await title.evaluate(el => el.closest('[data-doc]').dataset.doc), ids[1])
    } finally { release.resolve(); await context.close() }
  })
}))
