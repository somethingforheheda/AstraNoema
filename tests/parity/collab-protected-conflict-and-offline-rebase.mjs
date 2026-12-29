// Dual-backend collaboration & offline-rebase regressions:
// 1. Conflict resolution with data-bl-private placeholders (keep-both, peer removal,
//    peer addition, and simple table cells) must never hit a 409 dead-end reload modal.
// 2. Live offline reconnect with uncommitted private or child pages alongside a 409
//    conflict on an edited shared page must open the conflict dialog and preserve all pages.
// 3. Blank shared page .starter actions must hide on peer text sync and refuse to wipe
//    non-empty pages.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { waitForEditor, withWorkspace, waitForReadback, cacheRecords } from './browser.mjs'
import { doc, html, note, prose, setup, soon, text } from './collab-fixture.mjs'

// Reconnect only after Chromium has attempted the edit. Reads and the
// collaborator's own writes continue to use the disposable service.
async function pauseWrites(page) {
  let offline = true, attempts = 0
  await page.route('**/api/team', route => {
    if (offline && route.request().postDataJSON()?.action === 'commit') {
      attempts++
      return route.abort('failed')
    }
    return route.continue()
  })
  return {
    attempted: () => soon(() => attempts > 0, 'editor never attempted the offline write'),
    resume: async () => {
      offline = false
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
    },
  }
}

async function enterOfflinePage(page, previous, title, body) {
  await page.waitForFunction(id => {
    const doc = document.querySelector('#scroll [data-doc]')
    return doc?.dataset.doc && doc.dataset.doc !== id && doc.querySelector('.page-title')
  }, previous)
  await page.locator('#scroll .page-title').click()
  await page.keyboard.insertText(title)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText(body)
  await waitForReadback(() => cacheRecords(page, 'drafts'), rows =>
    rows.some(row => Object.values(row.delta?.pages ?? {}).some(p =>
      p?.title === title && p.blocks.some(b => b.html?.includes(body)))), 'new page text did not reach the local journal')
}

async function waitForCommit(page) {
  await page.locator('.save-indicator .edit-state').filter({ hasText: /上次编辑|Last edited/ }).waitFor({ state: 'attached' })
  await waitForReadback(() => cacheRecords(page, 'drafts'), rows => rows.length === 0, 'the resolved draft is still pending')
}

async function replacePrefix(locator, count, replacement, page) {
  await locator.evaluate((el, n) => {
    el.focus()
    const t = el.firstChild
    const r = document.createRange()
    r.setStart(t, 0)
    r.setEnd(t, n)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
  }, count)
  await page.keyboard.insertText(replacement)
}

test('protected-ref conflicts resolve cleanly across keep-both, peer removal, peer addition and simple tables', { timeout: 90000 },
  async (t) => withWorkspace(async (base, browser) => {
    const { admin, editor, grant, seed, open } = await setup(base, browser)

    await t.test('keep-both on rich block with data-bl-private preserves server ref and saves collaborator copy', async () => {
      const secId = 'p_sec_keep_both'
      const shId = 'p_sh_keep_both'
      await seed(admin, [
        note(secId, [text(secId + '_p', 'Secret body')]),
        note(shId, [text(shId + '_p', 'ReplaceMe <a href="#/' + secId + '" class="mention" data-ref="' + secId + '">Secret</a> end')]),
      ])
      await grant(shId, 4)
      const tabB = await open(shId, false)
      const errors = [], badAfterChoice = []
      let resolved = false
      tabB.on('pageerror', e => errors.push(String(e)))
      tabB.on('response', r => {
        if (resolved && r.url().endsWith('/api/team') && r.status() >= 400) badAfterChoice.push(r.status())
      })
      try {
        assert.match(await prose(tabB, shId).innerHTML(), /data-bl-private="0"/)
        const network = await pauseWrites(tabB)
        await replacePrefix(prose(tabB, shId), 9, 'BetaWord', tabB)
        await network.attempted()

        const headA = await admin('sync')
        const pageA = structuredClone(headA.doc.pages[shId])
        pageA.blocks[0].html = pageA.blocks[0].html.replace('ReplaceMe', 'AlphaWord')
        pageA.updated = Date.now()
        await admin('commit', {
          since: headA.rev, access: headA.access, versions: headA.versions,
          request: randomUUID(), delta: { pages: { [shId]: pageA } },
        })

        await network.resume()
        const modal = tabB.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        resolved = true
        await modal.getByRole('button', { name: '保留两边内容' }).click()
        await soon(async () => {
          const p = (await admin('sync')).doc.pages[shId]
          return p?.blocks.length === 2 &&
            p.blocks[0].html.includes('AlphaWord') &&
            p.blocks[0].html.includes('data-ref="' + secId + '"') &&
            p.blocks[1].html.includes('BetaWord') &&
            !p.blocks[1].html.includes('data-bl-private')
        }, 'keep-both with data-bl-private did not commit both blocks cleanly')
        assert.equal(await tabB.locator('#dialog .modal').count(), 0, 'must not open dead-end reload modal')
        assert.deepEqual(badAfterChoice, [])
        assert.deepEqual(errors, [])

        await waitForCommit(tabB)
        await tabB.reload()
        await waitForEditor(tabB, shId)
        assert.equal(await doc(tabB, shId).locator('.b-text').count(), 2)
      } finally {
        await tabB.context().close()
      }
    })

    await t.test('adopting local after peer removed data-bl-private saves cleanly without 409', async () => {
      const secId = 'p_sec_removed'
      const shId = 'p_sh_removed'
      await seed(admin, [
        note(secId, [text(secId + '_p', 'Secret body')]),
        note(shId, [text(shId + '_p', 'ReplaceMe <a href="#/' + secId + '" class="mention" data-ref="' + secId + '">Secret</a> tail')]),
      ])
      await grant(shId, 4)
      const tabB = await open(shId, false)
      const errors = [], badAfterChoice = []
      let resolved = false
      tabB.on('pageerror', e => errors.push(String(e)))
      tabB.on('response', r => {
        if (resolved && r.url().endsWith('/api/team') && r.status() >= 400) badAfterChoice.push(r.status())
      })
      try {
        const network = await pauseWrites(tabB)
        await replacePrefix(prose(tabB, shId), 9, 'BetaRemoved', tabB)
        await network.attempted()

        const headA = await admin('sync')
        const pageA = structuredClone(headA.doc.pages[shId])
        pageA.blocks[0].html = 'AlphaRemoved plain tail'
        pageA.updated = Date.now()
        await admin('commit', {
          since: headA.rev, access: headA.access, versions: headA.versions,
          request: randomUUID(), delta: { pages: { [shId]: pageA } },
        })

        await network.resume()
        const modal = tabB.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        resolved = true
        await modal.getByRole('button', { name: '采用我的版本' }).click()
        await soon(async () => {
          const h = await html(admin, shId)
          return h?.includes('BetaRemoved') && !h.includes('data-bl-private')
        }, 'adopting local after peer removed protected ref did not commit')
        assert.equal(await tabB.locator('#dialog .modal').count(), 0)
        assert.deepEqual(badAfterChoice, [])
        assert.deepEqual(errors, [])
      } finally {
        await tabB.context().close()
      }
    })

    await t.test('when peer added data-bl-private, conflict modal blocks invalid overwrite and keeps both cleanly', async () => {
      const secId = 'p_sec_added'
      const shId = 'p_sh_added'
      await seed(admin, [
        note(secId, [text(secId + '_p', 'Secret body')]),
        note(shId, [text(shId + '_p', 'StartWord end')]),
      ])
      await grant(shId, 4)
      const tabB = await open(shId, false)
      const errors = [], badAfterChoice = []
      let resolved = false
      tabB.on('pageerror', e => errors.push(String(e)))
      tabB.on('response', r => {
        if (resolved && r.url().endsWith('/api/team') && r.status() >= 400) badAfterChoice.push(r.status())
      })
      try {
        const network = await pauseWrites(tabB)
        await replacePrefix(prose(tabB, shId), 9, 'BetaAdded', tabB)
        await network.attempted()

        const headA = await admin('sync')
        const pageA = structuredClone(headA.doc.pages[shId])
        pageA.blocks[0].html = 'AlphaAdded <a href="#/' + secId + '" class="mention" data-ref="' + secId + '">Secret</a> end'
        pageA.updated = Date.now()
        await admin('commit', {
          since: headA.rev, access: headA.access, versions: headA.versions,
          request: randomUUID(), delta: { pages: { [shId]: pageA } },
        })

        await network.resume()
        const modal = tabB.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        assert.equal(await modal.getByRole('button', { name: '采用我的版本' }).count(), 0,
          'impossible overwrite of newly added protected ref must be omitted')
        const bothBtn = modal.getByRole('button', { name: '保留两边内容' })
        assert.equal(await bothBtn.count(), 1)
        resolved = true
        await bothBtn.click()
        await soon(async () => {
          const p = (await admin('sync')).doc.pages[shId]
          return p?.blocks.length === 2 &&
            p.blocks[0].html.includes('AlphaAdded') &&
            p.blocks[0].html.includes('data-ref="' + secId + '"') &&
            p.blocks[1].html.includes('BetaAdded')
        }, 'keep-both when peer added protected ref did not commit cleanly')
        assert.equal(await tabB.locator('#dialog .modal').count(), 0)
        assert.deepEqual(badAfterChoice, [])
        assert.deepEqual(errors, [])
      } finally {
        await tabB.context().close()
      }
    })

    await t.test('simple table cell conflict handles peer-removed and peer-added data-bl-private without 409', async () => {
      const secId = 'p_sec_tbl_cell'
      const shRemoved = 'p_sh_tbl_rm'
      const shAdded = 'p_sh_tbl_add'
      await seed(admin, [
        note(secId, [text(secId + '_p', 'Secret table')]),
        note(shRemoved, [{
          id: 'tbl_rm', type: 'table', html: '',
          cells: [['OldVal <a href="#/' + secId + '" class="mention" data-ref="' + secId + '">Secret</a>', 'Keep']],
          widths: [240, 160], header: false, first: false,
        }]),
        note(shAdded, [{
          id: 'tbl_add', type: 'table', html: '',
          cells: [['OldVal', 'Keep']],
          widths: [240, 160], header: false, first: false,
        }]),
      ])
      await grant(shRemoved, 4)
      await grant(shAdded, 4)

      // 1) Peer removed ref in cell (0,0) -> adopting local succeeds
      const tab1 = await open(shRemoved, false)
      try {
        const network = await pauseWrites(tab1)
        await replacePrefix(doc(tab1, shRemoved).locator('.simple-edit[data-coord="0-0"]'), 6, 'BetaCell', tab1)
        await network.attempted()
        const hA = await admin('sync')
        const pA = structuredClone(hA.doc.pages[shRemoved])
        pA.blocks[0].cells[0][0] = 'AlphaCell plain'
        pA.updated = Date.now()
        await admin('commit', {
          since: hA.rev, access: hA.access, versions: hA.versions,
          request: randomUUID(), delta: { pages: { [shRemoved]: pA } },
        })
        await network.resume()
        const modal = tab1.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        await modal.getByRole('button', { name: '采用我的版本' }).click()
        await soon(async () => {
          const cell = (await admin('sync')).doc.pages[shRemoved]?.blocks[0]?.cells?.[0]?.[0]
          return cell?.includes('BetaCell') && !cell.includes('data-bl-private')
        }, 'table cell local adoption after ref removal did not commit')
        assert.equal(await tab1.locator('#dialog .modal').count(), 0)
      } finally {
        await tab1.context().close()
      }

      // 2) Peer added ref in cell (0,0) -> keep both preserves ref and the local line
      const tab2 = await open(shAdded, false)
      try {
        const network = await pauseWrites(tab2)
        await replacePrefix(doc(tab2, shAdded).locator('.simple-edit[data-coord="0-0"]'), 6, 'BetaCell2', tab2)
        await network.attempted()
        const hA = await admin('sync')
        const pA = structuredClone(hA.doc.pages[shAdded])
        pA.blocks[0].cells[0][0] = 'AlphaCell2 <a href="#/' + secId + '" class="mention" data-ref="' + secId + '">Secret</a>'
        pA.updated = Date.now()
        await admin('commit', {
          since: hA.rev, access: hA.access, versions: hA.versions,
          request: randomUUID(), delta: { pages: { [shAdded]: pA } },
        })
        await network.resume()
        const modal = tab2.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        assert.equal(await modal.getByRole('button', { name: '采用我的版本' }).count(), 0)
        assert.equal(await modal.getByRole('button', { name: '采用共享版本' }).count(), 1)
        assert.match(await modal.innerText(), /另起一行/)
        await modal.getByRole('button', { name: '保留两边内容' }).click()
        await soon(async () => {
          const cell = (await admin('sync')).doc.pages[shAdded]?.blocks[0]?.cells?.[0]?.[0]
          return cell?.includes('AlphaCell2') && cell.includes('data-ref="' + secId + '"') && cell.endsWith('<br>BetaCell2')
        }, 'the protected shared cell and the local text must both be saved')
        assert.equal(await tab2.locator('#dialog .modal').count(), 0)
        const view = (await editor('sync')).doc.pages[shAdded].blocks[0].cells[0][0]
        assert.doesNotMatch(view, /Secret|p_sec_tbl_cell/)
        assert.equal(view.match(/data-bl-private/g)?.length, 1)
        assert.ok(view.endsWith('<br>BetaCell2'))
      } finally {
        await tab2.context().close()
      }
    })
  }))

test('offline reconnect with uncommitted private or child pages rebases a 409 shared conflict without data loss', { timeout: 90000 },
  async (t) => withWorkspace(async (base, browser) => {
    const { admin, editor, grant, seed, open } = await setup(base, browser)

    await t.test('uncommitted private page survives a 409 conflict on a shared page', async () => {
      const shId = 'p_sh_rebase_priv'
      await seed(admin, [note(shId, [text(shId + '_b1', 'SharedWord tail')])])
      await grant(shId, 4)
      const tabB = await open(shId, false)
      const errors = []
      tabB.on('pageerror', e => errors.push(String(e)))
      try {
        const network = await pauseWrites(tabB)
        await replacePrefix(prose(tabB, shId), 10, 'BetaWord', tabB)
        await network.attempted()
        await tabB.locator('#sidebar button[aria-label="新建页面"], #sidebar .new-page, #sidebar button:has-text("新建页面")').first().click()
        await enterOfflinePage(tabB, shId, 'Offline Private Survivor', 'Important offline private content')

        const hA = await admin('sync')
        const pA = structuredClone(hA.doc.pages[shId])
        pA.blocks[0].html = 'AlphaWord tail'
        pA.updated = Date.now()
        await admin('commit', {
          since: hA.rev, access: hA.access, versions: hA.versions,
          request: randomUUID(), delta: { pages: { [shId]: pA } },
        })

        await network.resume()
        const modal = tabB.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        assert.match(await modal.innerText(), /同一处内容有其他修改/, 'must open normal conflict modal, not reload dead-end')
        await modal.getByRole('button', { name: '保留两边内容' }).click()

        await soon(async () => {
          const pages = (await editor('sync')).doc.pages
          const sh = pages[shId]
          const priv = Object.values(pages).find(p => p.title === 'Offline Private Survivor')
          return sh?.blocks.length === 2 &&
            sh.blocks[0].html.includes('AlphaWord') &&
            sh.blocks[1].html.includes('BetaWord') &&
            priv?.blocks.some(b => (b.html || '').includes('Important offline private content'))
        }, 'both merged shared page and offline private page must commit to server')
        assert.equal(await tabB.locator('#dialog .modal').count(), 0)
        assert.deepEqual(errors, [])

        await waitForCommit(tabB)
        await tabB.reload()
        await waitForEditor(tabB)
        const afterReload = (await editor('sync')).doc.pages
        assert.ok(Object.values(afterReload).some(p => p.title === 'Offline Private Survivor' && !p.parent))
        assert.ok(!Object.values((await admin('sync')).doc.pages).some(p => p.title === 'Offline Private Survivor'),
          'the other writer must not receive the private note')
      } finally {
        await tabB.context().close()
      }
    })

    await t.test('uncommitted child page under a shared page survives a 409 conflict on its parent', async () => {
      const shId = 'p_sh_rebase_child'
      await seed(admin, [note(shId, [text(shId + '_b1', 'ConflictWord tail')])])
      await grant(shId, 4)
      const tabB = await open(shId, false)
      const errors = []
      tabB.on('pageerror', e => errors.push(String(e)))
      try {
        const network = await pauseWrites(tabB)
        await replacePrefix(prose(tabB, shId), 12, 'BetaChild', tabB)
        await network.attempted()
        const shRow = tabB.locator('#sidebar .side-page[data-page="' + shId + '"]').first()
        await shRow.hover()
        await shRow.locator('button[aria-label="添加子页面"], button[title*="子页面"]').first().click()
        await enterOfflinePage(tabB, shId, 'Offline Child Survivor', 'Child body preserved across parent 409')

        const hA = await admin('sync')
        const pA = structuredClone(hA.doc.pages[shId])
        pA.blocks[0].html = 'AlphaChild tail'
        pA.updated = Date.now()
        await admin('commit', {
          since: hA.rev, access: hA.access, versions: hA.versions,
          request: randomUUID(), delta: { pages: { [shId]: pA } },
        })

        await network.resume()
        const modal = tabB.locator('#dialog .modal')
        await modal.waitFor({ timeout: 10000 })
        assert.match(await modal.innerText(), /同一处内容有其他修改/)
        await modal.getByRole('button', { name: '保留两边内容' }).click()

        await soon(async () => {
          const pages = (await admin('sync')).doc.pages
          const sh = pages[shId]
          const child = Object.values(pages).find(p => p.title === 'Offline Child Survivor' && p.parent === shId)
          return !!child &&
            child.blocks.some(b => (b.html || '').includes('Child body preserved across parent 409')) &&
            sh?.blocks.some(b => b.html?.includes('AlphaChild')) &&
            sh?.blocks.some(b => b.html?.includes('BetaChild')) &&
            sh?.blocks.some(b => b.type === 'page' && b.page === child.id)
        }, 'both merged parent and offline child page must commit to server')
        assert.equal(await tabB.locator('#dialog .modal').count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await tabB.context().close()
      }
    })
  }))

test('blank shared page starter hides on peer text update, reappears when cleared, and refuses to overwrite content', { timeout: 60000 },
  async () => withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    const bp = 'p_blank_starter_sync'
    await seed(admin, [note(bp, [text(bp + '_p', '')])])
    await grant(bp, 4)
    const tabB = await open(bp, false)
    const errors = []
    tabB.on('pageerror', e => errors.push(String(e)))
    try {
      const starter = tabB.locator('#scroll .starter')
      assert.equal(await starter.isVisible(), true)

      // 1) Peer types into block 0 -> .starter must hide automatically
      const h1 = await admin('sync')
      const p1 = structuredClone(h1.doc.pages[bp])
      p1.blocks[0].html = 'Important content from peer'
      p1.updated = Date.now()
      await admin('commit', {
        since: h1.rev, access: h1.access, versions: h1.versions,
        request: randomUUID(), delta: { pages: { [bp]: p1 } },
      })
      await soon(async () => (await prose(tabB, bp).textContent()) === 'Important content from peer', 'peer text did not arrive')
      assert.equal(await starter.isVisible(), false, '.starter must hide when peer populates blank page')

      // 2) Simulate the stale, still-visible control, then click the actual button.
      const stale = starter.getByRole('button', { name: '数据库', exact: true })
      await starter.evaluate(node => { node.hidden = false })
      await stale.click()
      await soon(async () => !await starter.isVisible(), 'a stale click should dismiss the starter')
      assert.equal(await tabB.locator('#scroll .database').count(), 0)
      const afterRace = (await admin('sync')).doc.pages[bp]
      assert.ok(!afterRace.database, 'stale starter click must not turn non-empty page into database')
      assert.equal(afterRace.blocks[0].html, 'Important content from peer')

      // 3) Peer clears block 0 back to empty -> .starter reappears
      const h2 = await admin('sync')
      const p2 = structuredClone(h2.doc.pages[bp])
      p2.blocks[0].html = ''
      p2.updated = Date.now()
      await admin('commit', {
        since: h2.rev, access: h2.access, versions: h2.versions,
        request: randomUUID(), delta: { pages: { [bp]: p2 } },
      })
      await soon(async () => (await prose(tabB, bp).textContent()) === '', 'peer clear did not arrive')
      await starter.waitFor()
      assert.equal(await starter.isVisible(), true, '.starter must reappear when single block becomes empty')
      // A working action on a genuinely empty page must remain available.
      await stale.click()
      await soon(async () => !!(await admin('sync')).doc.pages[bp].database, 'could not create a database on an empty page')
      await waitForCommit(tabB)
      await tabB.reload()
      await waitForEditor(tabB, bp)
      assert.equal(await starter.count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await tabB.context().close()
    }
  }))
