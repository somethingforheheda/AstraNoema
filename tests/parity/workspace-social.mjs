// Real-browser behavioral regression suite replacing Iter 7 (Wave 14) and Iter 9 (Wave 16)
// source-regex checks in tests/team/client.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control'

function makePage(id, title, { parent = null, blocks = [], locked = false } = {}) {
  const ts = Date.now()
  return {
    id,
    title,
    parent,
    db: null,
    icon: '',
    cover: null,
    font: 'default',
    full: false,
    small: false,
    locked,
    database: false,
    props: {},
    blocks: blocks.length ? blocks : [{ id: 'b_' + id, type: 'text', html: '' }],
    comments: [],
    created: ts,
    updated: ts,
  }
}

async function apiCall(baseUrl, headers, action, fields = {}, expectStatus = 200, prefix = '') {
  const res = await fetch(baseUrl + prefix + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, ...fields }),
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : {}
  if (expectStatus !== null) {
    assert.equal(res.status, expectStatus, `${action} expected HTTP ${expectStatus}, got ${res.status}: ${text}`)
    return body
  }
  return { status: res.status, body }
}

async function joinUser(baseUrl, headers, { invite, username, name }) {
  const res = await fetch(baseUrl + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'join', invite, username, name, password: randomUUID() }),
  })
  assert.equal(res.status, 200, `join ${username}`)
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  const auth = { ...headers, Cookie: cookie }
  const id = (await apiCall(baseUrl, auth, 'sync')).user.id
  return { cookie, auth, id }
}

async function seedPages(baseUrl, auth, pages, label = 'iter7-iter9 seed') {
  const snap = await apiCall(baseUrl, auth, 'sync')
  const versions = { pages: {}, dbs: {} }
  for (const id of Object.keys(pages)) {
    if (snap.versions?.pages?.[id] != null) versions.pages[id] = snap.versions.pages[id]
  }
  return apiCall(baseUrl, auth, 'commit', {
    since: snap.rev,
    access: snap.access,
    versions,
    delta: { pages },
    request: randomUUID(),
    label,
  })
}

async function waitAction(page, baseUrl, actionName, triggerFn, expectStatus = 200) {
  const pending = page.waitForResponse(
    (r) =>
      r.url().startsWith(baseUrl) &&
      r.url().endsWith('/api/team') &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON()?.action === actionName,
  )
  await triggerFn()
  const res = await pending
  if (expectStatus !== null) {
    assert.equal(res.status(), expectStatus, `${actionName} expected HTTP ${expectStatus}, got ${res.status()}`)
  }
  return res
}

async function pickSectionSubmenu(page, baseUrl, sectionKey, optionsLabel, submenuName, itemName) {
  const sec = page.locator(`#sidebar [data-section="${sectionKey}"]`)
  await sec.locator(`[aria-label="${optionsLabel}"]`).click()
  const rootMenu = page.locator('#pop > .popover').last()
  await rootMenu.waitFor({ state: 'visible' })
  await rootMenu.locator('.submenu-trigger', { hasText: submenuName }).click()
  const subMenu = page.locator('#pop .submenu-pop').last()
  await subMenu.waitFor({ state: 'visible' })
  await waitAction(page, baseUrl, 'sidebar-save', () =>
    subMenu.getByRole('button', { name: itemName, exact: true }).click(),
  )
}

test('Account settings, concurrent sidebar edits, discussions and equations', async (t) => {
  const pageErrors = []

  await withWorkspace(async (baseUrl, browser) => {
    const { headers, cookie: ownerCookie, authenticated: ownerAuth } = await newOwner(baseUrl)
    const { code: memberInv } = await apiCall(baseUrl, ownerAuth, 'invite', {
      kind: 'member',
      role: 4,
      minutes: 60,
    })
    const member = await joinUser(baseUrl, headers, {
      invite: memberInv,
      username: 'member_iter',
      name: 'Member Iter',
    })

    const guestLobbyId = 'p_iter_guest_lobby'
    const workPageId = 'p_iter_main'
    await seedPages(baseUrl, ownerAuth, {
      [guestLobbyId]: makePage(guestLobbyId, 'Guest Lobby Page'),
      [workPageId]: makePage(workPageId, 'Iter7 Sidebar Host'),
    })
    const { code: guestInv } = await apiCall(baseUrl, ownerAuth, 'invite', {
      page: guestLobbyId,
      kind: 'guest',
      role: 2,
      minutes: 60,
    })
    const guest = await joinUser(baseUrl, headers, {
      invite: guestInv,
      username: 'guest_iter',
      name: 'Guest Iter',
    })

    const withPage = async (cookie, fn) => {
      const page = await openPage(browser, baseUrl, cookie)
      page.setDefaultTimeout(15000)
      page.on('pageerror', (err) => pageErrors.push(err.message))
      try {
        return await fn(page)
      } finally {
        await page.context().close()
      }
    }

    await t.test('two windows resolve sidebar conflicts without fetching the workspace', async () => {
      await withPage(ownerCookie, async (page) => {
        await withPage(ownerCookie, async (peer) => {
          for (const tab of [page, peer]) {
            await tab.goto(baseUrl + '/#/' + workPageId)
            await waitForEditor(tab, workPageId)
          }
          const footer = page.locator('#sidebar .bl-custom-end')
          const choice = name => footer.getByRole('button', { name, exact: true })
          const order = () => page.locator('#sidebar .bl-edit-group').nth(1).locator('.bl-sort-row')
            .evaluateAll(els => els.map(el => el.dataset.sortKey).slice(0, 2))
          const writes = []
          page.on('request', req => {
            if (req.url() !== baseUrl + '/api/team' || req.method() !== 'POST') return
            const { action, version, since } = req.postDataJSON()
            if (action === 'sidebar-save') writes.push(version)
            if (action === 'sync' && !since) writes.push('full sync')
          })
          const conflict = async (limit, version) => {
            await page.locator('#sidebar .bl-customize').click()
            await page.locator('#sidebar [data-sort-key="recent"] .bl-sort-grip').press('ArrowDown')
            assert.deepEqual(await order(), ['favorite', 'recent'])
            await pickSectionSubmenu(peer, baseUrl, 'recent', '最近访问选项', '显示', limit + ' 项')
            const reply = await waitAction(page, baseUrl, 'sidebar-save', () => choice('完成').click(), 409)
            const body = await reply.json()
            assert.equal(body.doc, undefined)
            assert.equal(typeof body.access, 'number')
            assert.equal(body.sidebar.version, version)
            assert.equal(body.sidebar.tabs[0].options.recent.limit, limit)
            await choice('覆盖保存').waitFor()
            assert.deepEqual(await order(), ['favorite', 'recent'])
          }
          await conflict(15, 1)
          await choice('使用最新设置').click()
          await footer.waitFor({ state: 'detached' })
          await page.locator('#sidebar [aria-label="最近访问选项"]').click()
          assert.equal(await page.locator('#pop .submenu-trigger .meta').first().textContent(), '15')
          await page.keyboard.press('Escape')
          assert.deepEqual(writes, [0])
          await conflict(20, 2)
          assert.deepEqual(writes, [0, 1])
          const reply = await waitAction(page, baseUrl, 'sidebar-save', () => choice('覆盖保存').click())
          assert.equal((await reply.json()).version, 3)
          await footer.waitFor({ state: 'detached' })
          assert.deepEqual(writes, [0, 1, 2])
        })
        const { sidebar } = await apiCall(baseUrl, ownerAuth, 'sync')
        assert.equal(sidebar.version, 3)
        assert.deepEqual(sidebar.tabs[0].sections.slice(0, 2), ['favorite', 'recent'])
        await page.reload()
        await waitForEditor(page, workPageId)
        const persisted = await page.locator('#sidebar section.side-section[data-section]')
          .evaluateAll(els => els.map(el => el.dataset.section))
        assert.deepEqual(persisted.slice(0, 2), ['favorite', 'recent'])
      })
    })

    await t.test('sidebar drag grip cleans up cleanly on pointercancel without stuck state', async () => {
      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + workPageId)
        await waitForEditor(page, workPageId)

        await page.locator('#sidebar .bl-customize').click()
        await page.locator('#sidebar .bl-custom-end').waitFor({ state: 'visible' })
        const sectionGroup = page.locator('#sidebar .bl-edit-group').nth(1)
        const readKeys = () =>
          sectionGroup.locator('.bl-sort-row').evaluateAll((els) => els.map((el) => el.dataset.sortKey))

        const initialOrder = await readKeys()
        assert.ok(initialOrder.length >= 3)
        const firstRow = sectionGroup.locator(`.bl-sort-row[data-sort-key="${initialOrder[0]}"]`)
        const thirdRow = sectionGroup.locator(`.bl-sort-row[data-sort-key="${initialOrder[2]}"]`)
        const grip = firstRow.locator('.bl-sort-grip')

        // Record the real browser pointerId on pointerdown so pointercancel targets the live gesture.
        await grip.evaluate((el) => {
          el.addEventListener('pointerdown', (e) => { window.__activePointerId = e.pointerId }, { once: true })
        })
        const gripBox = await grip.boundingBox()
        const targetBox = await thirdRow.boundingBox()
        assert.ok(gripBox && targetBox)

        await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
        await page.mouse.down()
        await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 6 })

        // Verify drag visuals are active before cancellation.
        assert.ok(await firstRow.evaluate((el) => el.classList.contains('bl-dragging')))
        assert.ok(
          await thirdRow.evaluate((el) => el.classList.contains('drop-after') || el.classList.contains('drop-before')),
        )

        // Fire pointercancel on the drag handle and verify immediate cleanup.
        await grip.dispatchEvent('pointercancel', {
          bubbles: true,
          isPrimary: true,
          pointerId: await page.evaluate(() => window.__activePointerId || 1),
        })
        assert.equal(await page.locator('#sidebar .bl-dragging').count(), 0, 'bl-dragging must clear on pointercancel')
        assert.equal(
          await page.locator('#sidebar .drop-before, #sidebar .drop-after').count(),
          0,
          'drop indicators must clear on pointercancel',
        )

        // Subsequent pointer movement and release must NOT revive dragging or reorder rows.
        const secondRow = sectionGroup.locator(`.bl-sort-row[data-sort-key="${initialOrder[1]}"]`)
        const secondBox = await secondRow.boundingBox()
        await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2, { steps: 3 })
        assert.equal(await page.locator('#sidebar .bl-dragging').count(), 0)
        assert.equal(await page.locator('#sidebar .drop-before, #sidebar .drop-after').count(), 0)
        await page.mouse.up()
        assert.deepEqual(await readKeys(), initialOrder, 'cancelled drag must not reorder sections')

        // A subsequent real drag on the same handle must still work cleanly (no stuck handler state).
        const freshGripBox = await grip.boundingBox()
        const freshThirdBox = await thirdRow.boundingBox()
        await page.mouse.move(freshGripBox.x + freshGripBox.width / 2, freshGripBox.y + freshGripBox.height / 2)
        await page.mouse.down()
        await page.mouse.move(freshThirdBox.x + freshThirdBox.width / 2, freshThirdBox.y + freshThirdBox.height / 2, {
          steps: 6,
        })
        await page.mouse.up()
        const reordered = await readKeys()
        assert.notDeepEqual(reordered, initialOrder, 'subsequent normal drag must still reorder')
        assert.equal(reordered[2], initialOrder[0])

        // Cancel customization without saving so later tests start from persisted layout.
        await page.locator('#sidebar .bl-custom-end').getByRole('button', { name: '取消', exact: true }).click()
        await page.locator('#sidebar .bl-custom-end').waitFor({ state: 'detached' })
      })
    })

    await t.test('sidebar section options merge fresh keys without clobbering existing fields', async () => {
      // Seed 6 private pages with unsorted names plus 2 shared pages (mine vs shared-with-me).
      const privateTitles = [
        ['p_opt_z', 'Zeta Page'],
        ['p_opt_a', 'Alpha Page'],
        ['p_opt_m', 'Mu Page'],
        ['p_opt_b', 'Beta Page'],
        ['p_opt_g', 'Gamma Page'],
        ['p_opt_d', 'Delta Page'],
      ]
      const sharedMineId = 'p_opt_shared_mine'
      const sharedOtherId = 'p_opt_shared_other'
      const batch = Object.fromEntries(privateTitles.map(([id, title]) => [id, makePage(id, title)]))
      batch[sharedMineId] = makePage(sharedMineId, 'Shared By Owner')
      await seedPages(baseUrl, ownerAuth, batch)
      await apiCall(baseUrl, ownerAuth, 'grant', { page: sharedMineId, target: member.id, role: 1 })
      await seedPages(baseUrl, member.auth, { [sharedOtherId]: makePage(sharedOtherId, 'Shared By Member') })
      await apiCall(baseUrl, member.auth, 'grant', { page: sharedOtherId, target: (await apiCall(baseUrl, ownerAuth, 'sync')).user.id, role: 1 })

      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + workPageId)
        await waitForEditor(page, workPageId)

        // Update private section limit -> 5, then sort -> title; limit must survive sort update.
        await pickSectionSubmenu(page, baseUrl, 'private', '私人选项', '显示', '5 项')
        assert.equal(await page.locator('#sidebar [data-section="private"] .side-page').count(), 5)
        await pickSectionSubmenu(page, baseUrl, 'private', '私人选项', '排序', '按名称')
        assert.equal(await page.locator('#sidebar [data-section="private"] .side-page').count(), 5)
        const visiblePrivateTitles = await page
          .locator('#sidebar [data-section="private"] .side-page .page-open')
          .evaluateAll((els) => els.map((el) => el.textContent.trim()))
        assert.equal(visiblePrivateTitles.length, 5)
        const expectedSorted = [...visiblePrivateTitles].sort((a, b) => a.localeCompare(b, 'zh'))
        assert.deepEqual(visiblePrivateTitles, expectedSorted)
        assert.ok(visiblePrivateTitles.includes('Alpha Page') && visiblePrivateTitles.includes('Beta Page'))
        assert.ok(!visiblePrivateTitles.includes('Zeta Page'), 'limit 5 with title sort must exclude Zeta Page')

        // Update shared section across all 3 option dimensions (limit + sort + source).
        await pickSectionSubmenu(page, baseUrl, 'shared', '共享选项', '显示', '5 项')
        await pickSectionSubmenu(page, baseUrl, 'shared', '共享选项', '排序', '按名称')
        await pickSectionSubmenu(page, baseUrl, 'shared', '共享选项', '共享来源', '我共享的')

        const sharedBeforeReload = await page.locator('#sidebar [data-section="shared"]').innerText()
        assert.ok(sharedBeforeReload.includes('Shared By Owner'), 'shared-by-me page must stay visible immediately')
        assert.ok(!sharedBeforeReload.includes('Shared By Member'), 'shared-with-me page must filter out immediately')

        // Reload and confirm all merged options persist in both UI and server sync snapshot.
        await page.reload()
        await waitForEditor(page, workPageId)
        assert.equal(await page.locator('#sidebar [data-section="private"] .side-page').count(), 5)
        const sharedText = await page.locator('#sidebar [data-section="shared"]').innerText()
        assert.ok(sharedText.includes('Shared By Owner'), 'shared-by-me page must stay visible')
        assert.ok(!sharedText.includes('Shared By Member'), 'shared-with-me page must be filtered out')

        const homeOpts = (await apiCall(baseUrl, ownerAuth, 'sync')).sidebar.tabs[0].options
        assert.deepEqual(homeOpts.private, { limit: 5, sort: 'title', source: 'all' })
        assert.deepEqual(homeOpts.shared, { limit: 5, sort: 'title', source: 'mine' })
      })
    })

    await t.test('settings hides Import for guests and profile rename refreshes nav immediately', async () => {
      // Guest (canCreate = false) must not see Import tab in Settings modal or search results.
      await withPage(guest.cookie, async (page) => {
        await page.goto(baseUrl + '/#/' + guestLobbyId)
        await waitForEditor(page, guestLobbyId)
        await page.locator('#sidebar .bl-side-settings').click()
        const modal = page.locator('.bl-settings-modal')
        await modal.waitFor({ state: 'visible' })
        const guestTabs = await modal.locator('.bl-settings-nav-btn').allInnerTexts()
        assert.ok(!guestTabs.includes('导入'), `guest must not see Import tab: ${guestTabs}`)
        await modal.locator('.bl-settings-search input').fill('导入')
        await modal.locator('.bl-settings-nav-empty').waitFor({ state: 'visible' })
      })

      // Owner (canCreate = true) sees Import tab, and profile rename immediately refreshes left-nav title.
      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + workPageId)
        await waitForEditor(page, workPageId)
        await page.locator('#sidebar .bl-side-settings').click()
        const modal = page.locator('.bl-settings-modal')
        await modal.waitFor({ state: 'visible' })
        const ownerTabs = await modal.locator('.bl-settings-nav-btn .truncate').allInnerTexts()
        assert.ok(ownerTabs.includes('导入'), 'owner with canCreate must see Import tab')
        assert.equal(ownerTabs[0].trim(), 'Sample Owner')

        // Rename profile while keeping Settings modal open.
        await modal.locator('.bl-settings-nav-btn').first().click()
        await modal.locator('.bl-settings-inner input[aria-label="显示名称"]').fill('Owner Wave14')
        await waitAction(page, baseUrl, 'profile', () =>
          modal.locator('.bl-settings-inner').getByRole('button', { name: '保存', exact: true }).click(),
        )
        await page.waitForFunction(
          () => document.querySelector('.bl-settings-nav-btn .truncate')?.textContent?.trim() === 'Owner Wave14',
        )
        // Search by new profile name inside the same open modal to prove nav entry title itself updated.
        await modal.locator('.bl-settings-search input').fill('Wave14')
        assert.deepEqual(await modal.locator('.bl-settings-nav-btn .truncate').allInnerTexts(), ['Owner Wave14'])

        // Reload and verify persistence across sidebar, reopened Settings modal, and server API.
        await page.reload()
        await waitForEditor(page, workPageId)
        assert.match(await page.locator('#sidebar .bl-self').innerText(), /Owner Wave14/)
        await page.locator('#sidebar .bl-side-settings').click()
        await modal.waitFor({ state: 'visible' })
        assert.equal((await modal.locator('.bl-settings-nav-btn .truncate').first().innerText()).trim(), 'Owner Wave14')
        assert.equal((await apiCall(baseUrl, ownerAuth, 'me')).user.name, 'Owner Wave14')
      })
    })

    await t.test('comment resolve requires non-public canEdit and resolved threads hide reply', async () => {
      const discPageId = 'p_iter9_disc'
      const lockedDiscId = 'p_iter9_locked'
      await seedPages(baseUrl, ownerAuth, {
        [discPageId]: makePage(discPageId, 'Iter9 Discussion Page', {
          blocks: [{ id: 'b_d1', type: 'text', html: 'Discussion target text' }],
        }),
        [lockedDiscId]: makePage(lockedDiscId, 'Iter9 Locked Discussion', {
          locked: true,
          blocks: [{ id: 'b_ld1', type: 'text', html: 'Locked page body' }],
        }),
      })

      // Owner creates a root comment and a reply via real Discussion pane UI.
      let rootCommentId
      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + discPageId)
        await waitForEditor(page, discPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        await pane.waitFor({ state: 'visible' })
        await pane.locator('textarea').last().fill('Owner root thread')
        const postRes = await waitAction(page, baseUrl, 'comment', () =>
          pane.getByRole('button', { name: '发送', exact: true }).click(),
        )
        rootCommentId = (await postRes.json()).id
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Owner root thread' }).waitFor({ state: 'visible' })

        // Add a reply to the root thread.
        await pane.locator('.bl-comments .bl-entry').first().getByRole('button', { name: '回复', exact: true }).click()
        await pane.locator('textarea').last().fill('Owner reply entry')
        await waitAction(page, baseUrl, 'comment', () =>
          pane.getByRole('button', { name: '发送', exact: true }).click(),
        )
        await pane.locator('.bl-comments .bl-reply', { hasText: 'Owner reply entry' }).waitFor({ state: 'visible' })
      })

      // Also seed a comment on the locked page so we can verify Editor cannot resolve when page is locked.
      await apiCall(baseUrl, ownerAuth, 'comment', { page: lockedDiscId, body: 'Locked page root comment' })
      await apiCall(baseUrl, ownerAuth, 'grant', { page: lockedDiscId, target: member.id, role: 4 })

      // Publish a comment-enabled public link (role: 2) for discPageId and post a public comment from visitor 1.
      const preview = await apiCall(baseUrl, ownerAuth, 'public-preview', {
        page: discPageId,
        role: 2,
        children: false,
        records: false,
        uploads: false,
      })
      await apiCall(baseUrl, ownerAuth, 'link', { page: discPageId, role: 2, days: 0, scopeHash: preview.scopeHash })
      const pubCode = (await apiCall(baseUrl, ownerAuth, 'sharing', { page: discPageId })).public.code
      const pubUrl = `${baseUrl}/s/${pubCode}/#/${discPageId}`

      await withPage(null, async (visitor1) => {
        await visitor1.goto(pubUrl)
        await waitForEditor(visitor1, discPageId)
        await visitor1.locator('#bar [aria-label="评论"]').click()
        const pane = visitor1.locator('[data-pane="comments"]')
        await pane.waitFor({ state: 'visible' })
        await pane.locator('textarea').last().fill('Public visitor thread')
        await waitAction(visitor1, baseUrl, 'comment', () =>
          pane.getByRole('button', { name: '发送', exact: true }).click(),
        )
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Public visitor thread' }).waitFor({ state: 'visible' })
      })

      // Second anonymous public visitor (non-author) sees the public thread, can reply, CANNOT resolve.
      await withPage(null, async (visitor2) => {
        await visitor2.goto(pubUrl)
        await waitForEditor(visitor2, discPageId)
        await visitor2.locator('#bar [aria-label="评论"]').click()
        const pane = visitor2.locator('[data-pane="comments"]')
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Public visitor thread' }).waitFor({ state: 'visible' })
        assert.equal(await pane.locator('[aria-label="解决讨论"]').count(), 0, 'public visitor must not see resolve')
        assert.equal(await pane.locator('.bl-comments').getByRole('button', { name: '回复', exact: true }).count(), 1)
      })

      // Viewer (role 1) sees discussion read-only with no resolve or reply controls.
      await apiCall(baseUrl, ownerAuth, 'grant', { page: discPageId, target: member.id, role: 1 })
      await withPage(member.cookie, async (page) => {
        await page.goto(baseUrl + '/#/' + discPageId)
        await waitForEditor(page, discPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Owner root thread' }).waitFor({ state: 'visible' })
        assert.match(await pane.innerText(), /你可以阅读此页的讨论/)
        assert.equal(await pane.locator('[aria-label="解决讨论"]').count(), 0)
        assert.equal(await pane.locator('.bl-comments').getByRole('button', { name: '回复', exact: true }).count(), 0)
      })

      // Commenter (role 2) sees reply buttons on open thread, CANNOT see resolve on Owner's comment (server 403).
      await apiCall(baseUrl, ownerAuth, 'grant', { page: discPageId, target: member.id, role: 2 })
      await withPage(member.cookie, async (page) => {
        await page.goto(baseUrl + '/#/' + discPageId)
        await waitForEditor(page, discPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Owner root thread' }).waitFor({ state: 'visible' })
        assert.equal(await pane.locator('[aria-label="解决讨论"]').count(), 0, 'commenter must not resolve others')
        const rootEntry = pane.locator(`.bl-comments .bl-entry[data-comment="${rootCommentId}"]`)
        const replyEntry = pane.locator('.bl-comments .bl-reply', { hasText: 'Owner reply entry' })
        assert.equal(await rootEntry.getByRole('button', { name: '回复', exact: true }).count(), 1)
        assert.equal(await replyEntry.getByRole('button', { name: '回复', exact: true }).count(), 1)
      })
      const deniedResolve = await apiCall(
        baseUrl,
        member.auth,
        'resolve',
        { page: discPageId, id: rootCommentId, done: true },
        null,
      )
      assert.equal(deniedResolve.status, 403)

      // Editor (role 4) on LOCKED page has canEdit = false -> must NOT see resolve button on Owner's comment.
      await withPage(member.cookie, async (page) => {
        await page.goto(baseUrl + '/#/' + lockedDiscId)
        await waitForEditor(page, lockedDiscId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        await pane.locator('.bl-comments .bl-entry', { hasText: 'Locked page root comment' }).waitFor({ state: 'visible' })
        assert.equal(await pane.locator('[aria-label="解决讨论"]').count(), 0, 'locked page must hide resolve for editor')
      })

      // Editor (role 4) on UNLOCKED page CAN resolve Owner's comment; resolved thread hides Reply on BOTH root & reply.
      await apiCall(baseUrl, ownerAuth, 'grant', { page: discPageId, target: member.id, role: 4 })
      await withPage(member.cookie, async (page) => {
        await page.goto(baseUrl + '/#/' + discPageId)
        await waitForEditor(page, discPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        const rootEntry = pane.locator(`.bl-comments .bl-entry[data-comment="${rootCommentId}"]`)
        await rootEntry.waitFor({ state: 'visible' })
        assert.equal(await rootEntry.locator('[aria-label="解决讨论"]').count(), 1)

        await waitAction(page, baseUrl, 'resolve', () => rootEntry.locator('[aria-label="解决讨论"]').click())
        await rootEntry.waitFor({ state: 'detached' })

        // Switch to Resolved tab -> both root and reply appear, NEITHER has a Reply button.
        await pane.locator('.bl-tabs').getByRole('button', { name: '已解决', exact: true }).click()
        await rootEntry.waitFor({ state: 'visible' })
        await pane.locator('.bl-comments .bl-reply', { hasText: 'Owner reply entry' }).waitFor({ state: 'visible' })
        assert.equal(
          await pane.locator('.bl-comments').getByRole('button', { name: '回复', exact: true }).count(),
          0,
          'reply button must be hidden on resolved root AND its replies',
        )

        // Reload and verify resolved state and hidden Reply button persist.
        await page.reload()
        await waitForEditor(page, discPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        await pane.waitFor({ state: 'visible' })
        await pane.locator('.bl-tabs').getByRole('button', { name: '已解决', exact: true }).click()
        await rootEntry.waitFor({ state: 'visible' })
        await pane.locator('.bl-comments .bl-reply', { hasText: 'Owner reply entry' }).waitFor({ state: 'visible' })
        assert.equal(
          await pane.locator('.bl-comments').getByRole('button', { name: '回复', exact: true }).count(),
          0,
          'reply button must remain hidden after reload',
        )
        const serverDisc = await apiCall(baseUrl, ownerAuth, 'discussion', { page: discPageId })
        assert.equal(serverDisc.items.find((x) => x.id === rootCommentId)?.resolved, 1)
      })
    })

    await t.test('comment composer triggers mention picker on mid-string ASCII @ and full-width ＠', async () => {
      const mentionPageId = 'p_iter9_mention'
      await seedPages(baseUrl, ownerAuth, {
        [mentionPageId]: makePage(mentionPageId, 'Iter9 Mention Page'),
      })
      await apiCall(baseUrl, ownerAuth, 'grant', { page: mentionPageId, target: member.id, role: 2 })

      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + mentionPageId)
        await waitForEditor(page, mentionPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        const pane = page.locator('[data-pane="comments"]')
        await pane.waitFor({ state: 'visible' })
        const composer = pane.locator('textarea').last()

        // Email-like prefix (alphanumeric before @) must NOT trigger mention picker.
        await composer.click()
        await composer.fill('')
        await page.keyboard.type('user@')
        assert.equal(await page.locator('#pop .popover').count(), 0, 'alphanumeric prefix must not trigger mention')

        // Mid-string ASCII '@' triggers real mention picker & inserts persisted mention.
        await composer.fill('请看  后续')
        await composer.evaluate((el) => el.setSelectionRange(3, 3))
        await page.keyboard.insertText('@')
        const asciiPop = page.locator('#pop .popover')
        await asciiPop.waitFor({ state: 'visible' })
        await asciiPop.getByRole('button', { name: 'Member Iter', exact: true }).click()
        assert.equal(await composer.inputValue(), '请看 @Member Iter 后续')
        await waitAction(page, baseUrl, 'comment', () =>
          pane.getByRole('button', { name: '发送', exact: true }).click(),
        )

        // Mid-string full-width '＠' also triggers real mention picker & inserts persisted mention.
        await composer.fill('全角  确认')
        await composer.evaluate((el) => el.setSelectionRange(3, 3))
        await page.keyboard.insertText('＠')
        const fwPop = page.locator('#pop .popover')
        await fwPop.waitFor({ state: 'visible' })
        await fwPop.getByRole('button', { name: 'Member Iter', exact: true }).click()
        assert.equal(await composer.inputValue(), '全角 @Member Iter 确认')
        await waitAction(page, baseUrl, 'comment', () =>
          pane.getByRole('button', { name: '发送', exact: true }).click(),
        )

        // Reload and verify both mention comments persist in DOM, server discussion, and Member inbox.
        await page.reload()
        await waitForEditor(page, mentionPageId)
        await page.locator('#bar [aria-label="评论"]').click()
        await pane.locator('.bl-comments .bl-entry').first().waitFor({ state: 'visible' })
        const texts = await pane.locator('.bl-comments .bl-text').allInnerTexts()
        assert.ok(texts.some((s) => s.includes('请看') && s.includes('@Member Iter')))
        assert.ok(texts.some((s) => s.includes('全角') && s.includes('@Member Iter')))

        const feed = await apiCall(baseUrl, member.auth, 'feed')
        const mentionNotices = feed.inbox.filter((n) => n.pid === mentionPageId && n.kind === 'mention')
        assert.ok(mentionNotices.length >= 2, `expected >= 2 mention notices, got ${mentionNotices.length}`)
      })
    })

    await t.test('avatar save rejects a malformed reply and updates the current account only on a valid receipt', async () => {
      await withPage(ownerCookie, async page => {
        await page.goto(baseUrl + '/#/' + workPageId)
        await waitForEditor(page, workPageId)
        await page.locator('#sidebar .bl-side-settings').click()
        const settings = page.locator('.bl-settings-modal')
        await settings.locator('.bl-settings-nav-btn').first().click()
        await settings.getByRole('button', { name: '更换头像', exact: true }).click()
        const avatar = page.locator('.bl-portrait-dialog')
        await avatar.locator('.bl-look-thumb').nth(2).click()
        const save = avatar.getByRole('button', { name: '保存头像', exact: true })
        const before = (await apiCall(baseUrl, ownerAuth, 'me')).user.portrait
        await page.route('**/api/team', async route => {
          if (route.request().postDataJSON()?.action === 'portrait-save') return route.fulfill({ json: { portrait: {} } })
          return route.continue()
        })
        await waitAction(page, baseUrl, 'portrait-save', () => save.click())
        await page.locator('#toast').getByText('头像保存结果无效，请重试').waitFor()
        assert.ok(await avatar.isVisible())
        assert.equal((await apiCall(baseUrl, ownerAuth, 'me')).user.portrait, before)
        await page.unroute('**/api/team')
        const saved = await waitAction(page, baseUrl, 'portrait-save', () => save.click())
        const key = saved.request().postDataJSON().portrait
        assert.equal((await saved.json()).portrait, key)
        await avatar.waitFor({ state: 'detached' })
        assert.equal((await apiCall(baseUrl, ownerAuth, 'me')).user.portrait, key)
      })
    })

    await t.test('inline equation reads fresh edited source across edits & guards invalid LaTeX', async () => {
      const mathPageId = 'p_iter9_math'
      await seedPages(baseUrl, ownerAuth, {
        [mathPageId]: makePage(mathPageId, 'Iter9 Equations Page', {
          blocks: [{ id: 'b_math_0', type: 'text', html: '' }],
        }),
      })

      await withPage(ownerCookie, async (page) => {
        await page.goto(baseUrl + '/#/' + mathPageId)
        await waitForEditor(page, mathPageId)

        // Insert initial inline equation via slash command menu.
        const rich = page.locator('#scroll [data-bid="b_math_0"] .rich')
        await rich.click()
        await page.keyboard.type('/gongshi')
        const slashPop = page.locator('#pop .slash-menu')
        await slashPop.waitFor({ state: 'visible' })
        await slashPop.locator('.slash-item[data-command="equation"]').click()

        const modal = page.locator('#dialog .modal')
        await modal.waitFor({ state: 'visible' })
        const eqInput = modal.locator('textarea')
        const submitBtn = modal.locator('.modal-foot .btn.primary')
        await eqInput.fill('x^2 + 1')
        await modal.locator('.bl-math-preview math').waitFor({ state: 'attached' })
        await page.waitForFunction(() => !document.querySelector('#dialog .modal-foot .btn.primary')?.disabled)
        await waitAction(page, baseUrl, 'commit', () => submitBtn.click())
        await modal.waitFor({ state: 'detached' })

        const eqSpan = rich.locator('span[data-bl-equation="1"]')
        await eqSpan.waitFor({ state: 'visible' })
        assert.equal(await eqSpan.textContent(), 'x^2 + 1')
        await page.waitForFunction(() => !!document.querySelector('span[data-bl-equation="1"]')?.shadowRoot?.querySelector('math'))

        // First edit: x^2 + 1 -> a^2 + b^2
        await eqSpan.click()
        await modal.waitFor({ state: 'visible' })
        assert.equal(await eqInput.inputValue(), 'x^2 + 1')
        await eqInput.fill('a^2 + b^2')
        await page.waitForFunction(() => !document.querySelector('#dialog .modal-foot .btn.primary')?.disabled)
        await waitAction(page, baseUrl, 'commit', () => submitBtn.click())
        await modal.waitFor({ state: 'detached' })
        assert.equal(await eqSpan.textContent(), 'a^2 + b^2')

        // Second edit in sequence: clicking the equation must load the FRESH source ('a^2 + b^2'), not stale 'x^2 + 1'.
        await eqSpan.click()
        await modal.waitFor({ state: 'visible' })
        assert.equal(await eqInput.inputValue(), 'a^2 + b^2', 'second edit must read fresh edited LaTeX source')
        await eqInput.fill('\\frac{x+1}{y}')
        await page.waitForFunction(() => !document.querySelector('#dialog .modal-foot .btn.primary')?.disabled)
        await waitAction(page, baseUrl, 'commit', () => submitBtn.click())
        await modal.waitFor({ state: 'detached' })
        assert.equal(await eqSpan.textContent(), '\\frac{x+1}{y}')

        // Invalid LaTeX check: displays '公式语法有误：' inline error, disables save, and preserves saved equation.
        await eqSpan.click()
        await modal.waitFor({ state: 'visible' })
        assert.equal(await eqInput.inputValue(), '\\frac{x+1}{y}')
        await eqInput.fill('\\frac{1}{')
        await page.waitForFunction(() =>
          document.querySelector('#dialog .bl-sub')?.textContent?.startsWith('公式语法有误：'),
        )
        assert.equal(await modal.locator('.bl-math-preview math').count(), 0)
        assert.equal(await submitBtn.isDisabled(), true, 'invalid LaTeX must keep submit disabled')
        await eqInput.press(`${MOD_KEY}+Enter`)
        assert.ok(await modal.isVisible(), 'Mod+Enter with invalid LaTeX must not close or corrupt')
        await modal.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click()
        await modal.waitFor({ state: 'detached' })

        // Reload and verify final valid equation persists in DOM, shadow MathML, re-edit modal, and server.
        await page.reload()
        await waitForEditor(page, mathPageId)
        await eqSpan.waitFor({ state: 'visible' })
        assert.equal(await eqSpan.textContent(), '\\frac{x+1}{y}')
        await page.waitForFunction(() => !!document.querySelector('span[data-bl-equation="1"]')?.shadowRoot?.querySelector('math'))
        await eqSpan.click()
        await modal.waitFor({ state: 'visible' })
        assert.equal(await eqInput.inputValue(), '\\frac{x+1}{y}')

        const persistedHtml = (await apiCall(baseUrl, ownerAuth, 'sync')).doc.pages[mathPageId].blocks[0].html
        assert.ok(persistedHtml.includes('data-bl-equation="1"') && persistedHtml.includes('\\frac{x+1}{y}'))
        assert.ok(!persistedHtml.includes('\\frac{1}{'))
      })
    })
  })

  assert.deepEqual(pageErrors, [], `unexpected browser page errors: ${pageErrors.join(' | ')}`)
})

test('several live cursors preserve local composition, caret geometry, follow mode and access boundaries', async () =>
  withWorkspace(async (base, browser) => {
    const { headers, cookie, authenticated } = await newOwner(base)
    const admin = (action, fields) => apiCall(base, authenticated, action, fields)
    const owner = { cookie, id: (await admin('me')).user.id }
    const page = 'shared_cursors'
    const blocks = [
      { id: 'local', type: 'text', html: '本地' },
      { id: 'line', type: 'text', html: '前行<br>ABCDE' },
      { id: 'other', type: 'text', html: '另一位同伴' },
      {
        id: 'masked',
        type: 'text',
        html: '引文<a class="mention" data-ref="hidden" href="#/hidden">保密标题</a>末尾',
      },
    ]
    await seedPages(base, authenticated, {
      [page]: makePage(page, '多人光标', { blocks }),
      hidden: makePage('hidden', '保密标题'),
    })
    async function add(username) {
      const { code } = await admin('invite', { kind: 'member', role: 4 })
      const user = await joinUser(base, headers, { invite: code, username, name: username })
      await admin('grant', { page, target: user.id, role: 4 })
      return user
    }
    const local = await add('writer'),
      guest = await add('partner')
    // Independent live connections keep their selections while the active
    // browser owns the IME. The server projects both through the page grant.
    async function sender(user) {
      const tab = await openPage(browser, base, user.cookie)
      await tab.goto(base + '/mode.json')
      await tab.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const socket = (window.sender = new WebSocket(location.origin.replace(/^http/, 'ws') + '/live'))
            socket.onopen = () => resolve()
            socket.onerror = () => reject(Error('local presence unavailable'))
          }),
      )
      return (block, start, end = start) =>
        tab.evaluate((packet) => window.sender.send(JSON.stringify(packet)), {
          page,
          user: user.id,
          block,
          start,
          end,
        })
    }
    const first = await sender(owner),
      second = await sender(guest)
    const p = await openPage(browser, base, local.cookie)
    await p.goto(base + '/#/' + page)
    await waitForEditor(p, page)
    await p.evaluate(() => document.fonts.ready)
    const line = p.locator('#scroll [data-bid=line]')
    const field = p.locator('#scroll [data-bid=local] .rich')
    await first('line', 7, 4)
    await second('other', 1)
    await p.waitForFunction(() => document.querySelectorAll('#scroll .bl-caret').length === 2)
    await line.locator('.bl-selection-range').waitFor()
    const offsets = await line.evaluate((row) => {
      const text = row.querySelector('.rich').lastChild
      const r = document.createRange()
      r.setStart(text, 1)
      r.setEnd(text, 4)
      const expected = r.getBoundingClientRect()
      const caret = row.querySelector('.bl-caret').getBoundingClientRect()
      const selected = row.querySelector('.bl-selection-range').getBoundingClientRect()
      return [caret.left - expected.left, caret.top - expected.top, selected.width - expected.width]
    })
    assert.ok(
      offsets.every((v) => Math.abs(v) < 2),
      String(offsets),
    )
    const follow = p.locator('.bl-follow[aria-label*="partner"]')
    await follow.click()
    assert.equal(await follow.getAttribute('aria-pressed'), 'true')
    await field.evaluate((el) => {
      el.focus()
      getSelection().collapse(el.firstChild, 2)
    })
    const driver = await p.context().newCDPSession(p)
    await driver.send('Input.imeSetComposition', { text: 'xing', selectionStart: 4, selectionEnd: 4 })
    await first('masked', 9)
    await second('other', 3, 0)
    await p.locator('#scroll [data-bid=masked] .bl-caret').waitFor()
    await p.locator('#scroll [data-bid=other] .bl-selection-range').waitFor()
    assert.equal(await follow.getAttribute('aria-pressed'), 'false')
    assert.equal(await field.evaluate((el) => document.activeElement === el && el.textContent === '本地xing'), true)
    assert.ok(!(await p.locator('#scroll').innerHTML()).includes('保密标题'))
    async function persisted(value, run) {
      await run()
      const until = Date.now() + 8000
      while ((await admin('sync')).doc.pages[page].blocks[0].html !== value) {
        assert.ok(Date.now() < until, 'local edit was not persisted')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(await field.textContent(), value)
    }
    await persisted('本地星', () => driver.send('Input.insertText', { text: '星' }))
    await persisted('本地', () => p.keyboard.press('ControlOrMeta+z'))
    await persisted('本地星', () => p.keyboard.press('ControlOrMeta+Shift+z'))
    await admin('grant', { page, target: guest.id, role: 0 })
    await follow.waitFor({ state: 'detached' })
    await p.locator('#scroll [data-bid=other] .bl-location').first().waitFor({ state: 'detached' })
    await first('line', 3)
    await line.locator('.bl-caret').waitFor()
    assert.equal(await p.locator('#scroll .bl-caret').count(), 1)
    assert.equal(await p.locator('#scroll .bl-selection-range').count(), 0)
    const result = (await admin('sync')).doc.pages[page].blocks
    assert.equal(result[0].html, '本地星')
    assert.equal(result[3].html, blocks[3].html)
  }))
