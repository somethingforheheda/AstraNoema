// Lost replies are different from unsent uploads. Keep the first create
// response behind a gate while the actual editor queues its next two edits.
import assert from 'node:assert/strict'
import './unload-last-save.mjs'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { note, setup, disconnectWrites } from './collab-fixture.mjs'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function until(check) {
  const deadline = Date.now() + 6000
  while (!await check()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for draft or committed pages')
    await delay(40)
  }
}

function journals(page) {
  return page.evaluate(async () => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('boundless-team-cache-v1'))
    try {
      const entries = await read(db.transaction('drafts').objectStore('drafts').getAll())
      return entries.map(e => Object.values(e.delta.pages || {}).map(p => p && [p.title, p.blocks[0]?.html]))
    } finally { db.close() }
  })
}

test('teamspace reload after losing a create receipt', { timeout: 45000 }, async t => withWorkspace(async (base, browser) => {
  const owner = await newOwner(base)
  const post = async (headers, action, data = {}) => {
    const result = await fetch(base + '/api/team', { method: 'POST', headers, body: JSON.stringify({ action, ...data }) })
    assert.equal(result.status, 200, action)
    return result
  }
  const admin = async (...args) => (await post(owner.authenticated, ...args)).json()
  const a = (await admin('space', { name: 'Alpha', visibility: 'private' })).id
  const b = (await admin('space', { name: 'Beta', visibility: 'private' })).id
  for (const scenario of ['lost', 'peer', 'revoked']) await t.test(scenario, async () => {
    const { code } = await admin('invite', {kind: 'member'})
    const joined = await post(owner.headers, 'join', { username: 'sample_' + scenario, name: 'Editor',
      invite: code, password: randomUUID() })
    const cookie = joined.headers.getSetCookie()[0].split(';')[0]
    const sync = async () => (await post({...owner.headers, Cookie: cookie}, 'sync')).json()
    const user = (await sync()).user.id
    for (const id of [a, b]) await admin('membership', {id, user, role: 4})
    const page = await openPage(browser, base, cookie)
    const context = page.context()
    context.setDefaultTimeout(6000)
    const received = Promise.withResolvers(), release = Promise.withResolvers()
    const attempts = []
    let blocked = true
    try {
      page.on('dialog', d => d.accept())
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
      await page.goto(base + '/')
      await waitForEditor(page)
      await page.route('**/api/team', async route => {
        const msg = route.request().postDataJSON()
        if (msg.action !== 'commit') return route.continue()
        if (blocked && attempts.length) return route.abort()
        attempts.push(msg.createInSpace?.space)
        if (!blocked) return route.continue()
        const response = await route.fetch()
        received.resolve({status: response.status(), id: msg.createInSpace?.page})
        await release.promise
        await route.abort().catch(() => {})
      })
      const add = id => page.locator('#sidebar .bl-space[data-space="' + id + '"] > .bl-row > button.icon-btn').click()
      const type = async label => {
        await page.locator('#scroll .page-title').fill(label + ' title')
        await page.locator('#scroll .blocks .rich').first().fill(label + ' body')
      }
      await add(a)
      const first = await received.promise
      assert.equal(first.status, 200)
      assert.equal((await sync()).doc.pages[first.id].title, '')
      await type('First')
      await add(b)
      await type('Second')
      await until(async () => (await journals(page)).some(row => row.some(p => p?.[1] === 'Second body')))
      assert.deepEqual(await journals(page), [[['First title','First body'], ['Second title','Second body']]])
      if (scenario === 'peer') {
        const head = await admin('sync')
        const changed = { ...head.doc.pages[first.id], title: 'Peer title' }
        await admin('commit', { since: head.rev, access: head.access, versions: head.versions,
          delta: {pages: {[first.id]: changed}} })
      }
      if (scenario === 'revoked') await admin('membership', {id:a, user, role:0})
      release.resolve()
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('#scroll .page-title').first().waitFor()
      const resume = page.getByRole('button', {name: '恢复修改', exact: true})
      if (scenario === 'revoked') {
        await until(async () => !(await journals(page)).length)
        assert.equal(await page.locator('#dialog .modal').count(), 0)
      } else if (scenario === 'peer') {
        await page.getByRole('button', { name: '下载草稿', exact: true }).waitFor()
        assert.equal(await resume.count(), 0)
        assert.equal((await sync()).doc.pages[first.id].title, 'Peer title')
      } else {
        await resume.waitFor()
        blocked = false
        await resume.click()
        await until(async () => !(await journals(page)).length)
        const head = await sync()
        const last = Object.values(head.doc.pages).find(p => p.title === 'Second title')
        assert.equal(head.areas[first.id], a)
        assert.equal(head.areas[last.id], b)
        assert.equal(head.doc.pages[first.id].title, 'First title')
        assert.equal(head.doc.pages[first.id].blocks[0].html, 'First body')
        assert.equal(last.blocks[0].html, 'Second body')
      }
      assert.deepEqual(attempts, scenario === 'lost' ? [a, b] : [a])
    } finally { release.resolve(); await context.close() }
  })
}))

// A saved recovery must advance to a new prompt, never auto-apply another tab's journal.
test('recovering two closed tabs requires two separate confirmations without reloading', { timeout: 45000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const ids = ['draftA', 'draftB']
    await seed(admin, ids.map(id => note(id)))
    const first = await open(ids[0], true)
    const context = first.context()
    context.setDefaultTimeout(7000)
    const release = Promise.withResolvers()
    try {
      const other = await context.newPage()
      await other.goto(base + '/#/' + ids[1])
      await waitForEditor(other, ids[1])
      await Promise.all([disconnectWrites(first), disconnectWrites(other)])
      for (const [i, page] of [first, other].entries()) {
        await page.locator('#scroll .rich').first().fill('未同步 ' + ids[i])
        await until(async () => (await journals(page)).length === i + 1)
      }
      await Promise.all([first.close(), other.close()])
      const reopened = await context.newPage()
      let writes = 0
      const submitted = Promise.withResolvers()
      await reopened.route('**/api/team', async route => {
        if (route.request().postDataJSON().action !== 'commit') return route.continue()
        if (++writes === 1) {
          submitted.resolve()
          await release.promise
        }
        await route.continue().catch(() => {})
      })
      await reopened.goto(base + '/#/' + ids[0])
      const recover = reopened.getByRole('button', { name: '恢复修改', exact: true })
      const changed = async () => {
        const { doc } = await admin('sync')
        return ids.filter(id => doc.pages[id].blocks[0].html === '未同步 ' + id)
      }
      await recover.click()
      await submitted.promise
      assert.equal(await recover.count(), 0)
      assert.deepEqual(await changed(), [])
      release.resolve()
      await until(async () => (await journals(reopened)).length === 1)
      await recover.waitFor()
      assert.equal(writes, 1)
      assert.equal((await changed()).length, 1)
      await recover.click()
      await until(async () => !(await journals(reopened)).length)
      assert.equal(writes, 2)
      assert.deepEqual(await changed(), ids)
      assert.equal(await recover.count(), 0)
    } finally {
      release.resolve()
      await context.close()
    }
  }))
