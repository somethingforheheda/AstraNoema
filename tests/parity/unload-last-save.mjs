// Last-second edits before reload or tab close must survive without waiting
// for debounce timers, while respecting access revocations and deduplication.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { disconnectWrites, note, setup } from './collab-fixture.mjs'
import { waitForEditor, withWorkspace } from './browser.mjs'

async function until(check, why = 'timed out') {
  const deadline = Date.now() + 8000
  while (!(await check())) {
    assert.ok(Date.now() < deadline, why)
    await delay(40)
  }
}

function readDrafts(page) {
  return page.evaluate(async () => {
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await read(indexedDB.open('boundless-team-cache-v1'))
    let idb = []
    try {
      idb = await read(db.transaction('drafts').objectStore('drafts').getAll())
    } finally {
      db.close()
    }
    const spool = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith('bl-draft:')) spool.push(k)
    }
    return { idb: idb.length, spool: spool.length, total: idb.length + spool.length }
  })
}

async function typeFast(page, id, suffix) {
  const rich = page.locator(`#scroll [data-doc="${id}"] .b-text .rich`).first()
  await rich.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(suffix)
}

test('online immediate reload and tab close (<20ms) preserve edits via keepalive and retire duplicate drafts', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [note('fast_reload'), note('fast_close')])

    // 5 consecutive immediate reloads without waiting for 70ms draft / 350ms commit timers
    const tab = await open('fast_reload', true)
    const context = tab.context()
    await context.unrouteAll({ behavior: 'wait' })
    try {
      for (let i = 1; i <= 5; i++) {
        const beforeRev = (await admin('sync')).rev
        const tag = `_R${i}`
        await typeFast(tab, 'fast_reload', tag)
        await tab.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(tab, 'fast_reload')
        await until(async () => {
          const head = await admin('sync')
          return (head.doc.pages.fast_reload?.blocks?.[0]?.html || '').includes(tag)
        }, `reload iter ${i} edit did not reach server`)
        await until(async () => (await readDrafts(tab)).total === 0, `reload iter ${i} duplicate draft was not retired`)
        await delay(150)
        assert.equal(await tab.locator('#dialog .modal').count(), 0, `reload iter ${i} must not show stale recovery modal`)
        const head = await admin('sync')
        assert.equal(head.rev, beforeRev + 1, `reload iter ${i} must commit exactly once (no duplicate commit)`)
        const rendered = await tab.locator('#scroll [data-doc="fast_reload"] .b-text .rich').first().textContent()
        assert.ok(rendered?.includes(tag), `reload iter ${i} rendered text missing ${tag}`)
      }
    } finally {
      await context.close()
    }

    // 5 consecutive immediate tab closes with runBeforeUnload: true
    // Keep a blank sibling tab open so closing the active tab mirrors closing a tab
    // inside a running browser window rather than terminating the whole context.
    const first = await open('fast_close', true)
    const ctx2 = first.context()
    try {
      // Setup uses a browser route to isolate the fixture. An intercepted
      // request dies with its owning tab, unlike a real browser keepalive.
      await ctx2.unrouteAll({ behavior: 'wait' })
      const anchor = await ctx2.newPage()
      await anchor.goto('about:blank')
      let active = first
      for (let i = 1; i <= 5; i++) {
        const beforeRev = (await admin('sync')).rev
        const tag = `_C${i}`
        await typeFast(active, 'fast_close', tag)
        await active.close({ runBeforeUnload: true })
        active = await ctx2.newPage()
        active.on('dialog', d => d.accept())
        await active.goto(base + '/#/fast_close')
        await waitForEditor(active, 'fast_close')
        await until(async () => {
          const head = await admin('sync')
          return (head.doc.pages.fast_close?.blocks?.[0]?.html || '').includes(tag)
        }, `close iter ${i} edit did not reach server`)
        await until(async () => (await readDrafts(active)).total === 0, `close iter ${i} duplicate draft was not retired`)
        await delay(150)
        assert.equal(await active.locator('#dialog .modal').count(), 0, `close iter ${i} must not show stale recovery modal`)
        const head = await admin('sync')
        assert.equal(head.rev, beforeRev + 1, `close iter ${i} must commit exactly once (no duplicate commit)`)
      }
    } finally {
      await ctx2.close()
    }
  }))

test('offline immediate reload and close (<20ms) persist drafts synchronously in IDB and recover cleanly', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [note('off_reload'), note('off_close')])

    // 5 consecutive offline immediate reloads
    const tab = await open('off_reload', true)
    const ctx1 = tab.context()
    try {
      for (let i = 1; i <= 5; i++) {
        await disconnectWrites(tab)
        const tag = `_OR${i}`
        await typeFast(tab, 'off_reload', tag)
        await tab.reload({ waitUntil: 'domcontentloaded' })
        await waitForEditor(tab, 'off_reload')
        const recover = tab.getByRole('button', { name: '恢复修改', exact: true })
        await recover.waitFor({ timeout: 5000 })
        await recover.click()
        await until(async () => {
          const head = await admin('sync')
          return (head.doc.pages.off_reload?.blocks?.[0]?.html || '').includes(tag)
        }, `offline reload iter ${i} recovery failed`)
        await until(async () => (await readDrafts(tab)).total === 0, `offline reload iter ${i} draft not cleared`)
      }
    } finally {
      await ctx1.close()
    }

    // 5 consecutive offline immediate tab closes
    const first = await open('off_close', true)
    const ctx2 = first.context()
    try {
      let active = first
      for (let i = 1; i <= 5; i++) {
        await disconnectWrites(active)
        const tag = `_OC${i}`
        await typeFast(active, 'off_close', tag)
        await active.close({ runBeforeUnload: true })
        active = await ctx2.newPage()
        active.on('dialog', d => d.accept())
        await active.goto(base + '/#/off_close')
        await waitForEditor(active, 'off_close')
        const recover = active.getByRole('button', { name: '恢复修改', exact: true })
        await recover.waitFor({ timeout: 5000 })
        await recover.click()
        await until(async () => {
          const head = await admin('sync')
          return (head.doc.pages.off_close?.blocks?.[0]?.html || '').includes(tag)
        }, `offline close iter ${i} recovery failed`)
        await until(async () => (await readDrafts(active)).total === 0, `offline close iter ${i} draft not cleared`)
      }
    } finally {
      await ctx2.close()
    }
  }))

test('in-flight commit resends exact request ID via keepalive on unload without duplicate server commit', { timeout: 30000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [note('dedup_page')])
    const tab = await open('dedup_page', true)
    const context = tab.context()
    const firstInFlight = Promise.withResolvers()
    const release = Promise.withResolvers()
    const seenRequests = []
    let held = true
    try {
      const beforeRev = (await admin('sync')).rev
      await tab.route('**/api/team', async route => {
        const body = route.request().postDataJSON()
        if (body?.action !== 'commit') return route.continue()
        seenRequests.push(body.request)
        if (held && seenRequests.length === 1) {
          held = false
          const resp = await route.fetch()
          firstInFlight.resolve(resp.status())
          await release.promise
          await route.fulfill({ response: resp }).catch(() => {})
          return
        }
        return route.continue()
      })
      await typeFast(tab, 'dedup_page', '_DEDUP')
      assert.equal(await firstInFlight.promise, 200)
      // Trigger immediate reload while first commit response is still unacknowledged (this.pending set, this.dirty false)
      const reloading = tab.reload({ waitUntil: 'domcontentloaded' })
      await delay(50)
      release.resolve()
      await reloading
      await waitForEditor(tab, 'dedup_page')
      await until(async () => (await readDrafts(tab)).total === 0, 'confirmed dedup draft not retired')
      await delay(150)
      assert.equal(await tab.locator('#dialog .modal').count(), 0, 'no recovery modal after confirmed commit')
      assert.ok(seenRequests.length >= 1, 'at least one commit request sent')
      assert.equal(new Set(seenRequests).size, 1, `all unload retries must reuse the same request UUID: ${seenRequests}`)
      const head = await admin('sync')
      assert.equal(head.rev, beforeRev + 1, 'server must commit exactly once')
      assert.ok(head.doc.pages.dedup_page.blocks[0].html.includes('_DEDUP'))
    } finally {
      release.resolve()
      await context.close()
    }
  }))

test('immediate offline close on two tabs chains recovery cleanly; revoke and read-only downgrade block unauthorized writes', { timeout: 45000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    await seed(admin, [note('two_a'), note('two_b'), note('sec_revoke'), note('sec_readonly')])
    await grant('sec_revoke', 4)
    await grant('sec_readonly', 4)

    // 1) Two tabs closed immediately offline without waiting for draftTimer
    const t1 = await open('two_a', true)
    const ctx1 = t1.context()
    try {
      const t2 = await ctx1.newPage()
      t2.on('dialog', d => d.accept())
      await t2.goto(base + '/#/two_b')
      await waitForEditor(t2, 'two_b')
      await Promise.all([disconnectWrites(t1), disconnectWrites(t2)])
      await typeFast(t1, 'two_a', '_T1_FAST')
      await t1.close({ runBeforeUnload: true })
      await typeFast(t2, 'two_b', '_T2_FAST')
      await t2.close({ runBeforeUnload: true })

      const t3 = await ctx1.newPage()
      t3.on('dialog', d => d.accept())
      await t3.goto(base + '/#/two_a')
      await waitForEditor(t3, 'two_a')
      const recover = t3.getByRole('button', { name: '恢复修改', exact: true })
      await recover.waitFor({ timeout: 5000 })
      await recover.click()
      await until(async () => (await readDrafts(t3)).spool <= 1 && (await readDrafts(t3)).idb <= 1, 'first chained recovery did not retire')
      await recover.waitFor({ timeout: 5000 })
      await recover.click()
      await until(async () => (await readDrafts(t3)).total === 0, 'second chained recovery did not retire')
      const head = await admin('sync')
      assert.ok(head.doc.pages.two_a.blocks[0].html.includes('_T1_FAST'))
      assert.ok(head.doc.pages.two_b.blocks[0].html.includes('_T2_FAST'))
    } finally {
      await ctx1.close()
    }

    // 2) Revoke (grant=0) before immediate unload + reopen
    const bob1 = await open('sec_revoke', false)
    const ctxBob1 = bob1.context()
    try {
      await disconnectWrites(bob1)
      await typeFast(bob1, 'sec_revoke', '_REVOKED_WRITE')
      await grant('sec_revoke', 0)
      await bob1.close({ runBeforeUnload: true })
      const reopened = await ctxBob1.newPage()
      reopened.on('dialog', d => d.accept())
      await reopened.goto(base + '/')
      await waitForEditor(reopened)
      await until(async () => (await readDrafts(reopened)).total === 0, 'revoked draft must be purged')
      await delay(150)
      assert.equal(await reopened.locator('#dialog .modal').count(), 0)
      assert.equal((await admin('sync')).doc.pages.sec_revoke.blocks[0].html, 'Original')
    } finally {
      await ctxBob1.close()
    }

    // 3) Read-only downgrade (grant=1) before immediate unload + reopen
    const bob2 = await open('sec_readonly', false)
    const ctxBob2 = bob2.context()
    try {
      await disconnectWrites(bob2)
      await typeFast(bob2, 'sec_readonly', '_READONLY_WRITE')
      await grant('sec_readonly', 1)
      await bob2.close({ runBeforeUnload: true })
      const reopened = await ctxBob2.newPage()
      reopened.on('dialog', d => d.accept())
      await reopened.goto(base + '/#/sec_readonly')
      await waitForEditor(reopened, 'sec_readonly')
      await delay(400)
      assert.equal(await reopened.getByRole('button', { name: '恢复修改', exact: true }).count(), 0, 'read-only downgrade must never allow direct replay')
      assert.equal((await admin('sync')).doc.pages.sec_readonly.blocks[0].html, 'Original')
    } finally {
      await ctxBob2.close()
    }
  }))

test('cancelling a close still acknowledges the last save and keeps the next edit', { timeout: 25000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [note('cancel_close')])
    const tab = await open('cancel_close', true)
    try {
      const before = (await admin('sync')).rev
      const received = Promise.withResolvers()
      tab.removeAllListeners('dialog')
      tab.once('dialog', async d => {
        await d.dismiss()
        received.resolve(d.type())
      })
      await typeFast(tab, 'cancel_close', '_ONE')
      await tab.close({ runBeforeUnload: true })
      assert.equal(await received.promise, 'beforeunload')
      await until(async () => (await admin('sync')).rev === before + 1, 'close attempt did not save')
      await until(async () => (await readDrafts(tab)).total === 0, 'cancelled close left a ghost draft')
      await typeFast(tab, 'cancel_close', '_TWO')
      await until(async () => (await admin('sync')).doc.pages.cancel_close.blocks[0].html.endsWith('_ONE_TWO'))
      assert.equal((await admin('sync')).rev, before + 2)
    } finally {
      await tab.context().close()
    }
  }))
