// Exercise both entry points against actual persisted page and access records.
import './access-paths.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const btn = (scope, name) => scope.getByRole('button', { name, exact: true })
const start = '#sidebar [data-section="shared"] > button'
const ordinary = '#bar .bl-share'
const root = '#dialog .bl-share-dialog'
const card = (page, key, id) => page.locator('#sidebar [data-section="' + key + '"] .side-page[data-page="' + id + '"]')
async function close(page) {
  await page.keyboard.press('Escape')
  await page.locator(root).waitFor({ state: 'detached' })
}
test('collaboration creates a private root and sharing works on that page only', { timeout: 85000 }, async t =>
  withWorkspace(async (base, browser) => {
    const { cookie, authenticated, headers } = await newOwner(base)
    const endpoint = base + '/api/team'
    const api = async (action, data = {}, credentials = authenticated) => {
      const response = await fetch(endpoint, { method: 'POST', headers: credentials, body: JSON.stringify({ action, ...data }) })
      assert.equal(response.status, 200, action)
      return response.json()
    }
    const { code } = await api('invite', { kind: 'member' })
    const joined = await fetch(endpoint, {
      method: 'POST', headers,
      body: JSON.stringify({ action: 'join', username: 'collaborator', password: randomUUID(), name: 'Reader', invite: code }),
    })
    assert.equal(joined.status, 200)
    const readerCookie = joined.headers.getSetCookie()[0].split(';')[0]
    const seed = await api('sync')
    const reader = seed.people.find(u => u.username === 'collaborator')
    const id = 'origin', stamp = Date.now()
    await api('commit', { since: seed.rev, access: seed.access, request: randomUUID(), versions: { pages: {}, dbs: {} },
      delta: { pages: { [id]: { id, parent: null, title: 'Original', props: {}, created: stamp, updated: stamp,
        blocks: [{ id: 'entry', type: 'text', html: 'Existing content' }] } } } })
    const session = async (check, as = cookie, target = id) => {
      const page = await openPage(browser, base, as)
      const actions = [], errors = []
      page.setDefaultTimeout(6500)
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', r => { if (r.method() === 'POST' && r.url() === endpoint) actions.push(r.postDataJSON()) })
      await page.context().route('**/*', r => new URL(r.request().url()).origin === base ? r.continue() : r.abort())
      try {
        await page.goto(base + '/#/' + target)
        await waitForEditor(page, target)
        await check(page, actions)
        assert.deepEqual(errors, [])
      } finally { await page.context().close() }
    }
    const opened = async page => {
      const panel = page.locator(root)
      await panel.locator('.bl-share-main').waitFor()
      return panel
    }
    await t.test('opening Share, Advanced, and a local preview never changes access or creates a page', () =>
      session(async (page, actions) => {
        const before = await api('sync')
        await page.locator(ordinary).click()
        const panel = await opened(page)
        assert.equal(await panel.getAttribute('data-page'), id)
        assert.deepEqual(await panel.getByRole('tab').allTextContents(), ['共享', '发布'])
        await panel.locator('.bl-share-advanced').click()
        await panel.locator('.bl-share-back').click()
        await panel.getByRole('tab', { name: '发布' }).click()
        await panel.locator('.bl-publish-preview').waitFor()
        assert.ok((await panel.locator('.bl-publish-hero').innerText()).includes('未发布'))
        await btn(panel, '发布到网络').click()
        const confirm = page.locator('#dialog .modal').last()
        await confirm.getByText('确认公开范围', { exact: true }).waitFor()
        assert.match(await confirm.innerText(), /当前页/)
        await btn(confirm, '取消').click()
        await page.locator(root + ' .bl-publish-preview').waitFor()
        // The click on top of Private + only closes the panel.
        const rect = await page.locator('#sidebar [data-section="private"] .side-section-head .icon-btn').last().boundingBox()
        assert.ok(rect)
        await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
        await panel.waitFor({ state: 'detached' })
        assert.equal(await page.locator('#scroll [data-doc]').first().getAttribute('data-doc'), id)
        const after = await api('sync')
        assert.equal(after.areas[id], 'mine')
        assert.deepEqual(Object.keys(before.doc.pages).sort(), Object.keys(after.doc.pages).sort())
        assert.equal(actions.filter(a => a.action === 'public-preview' && a.page === id).length, 1)
        assert.equal(actions.filter(a => ['link', 'web-link', 'grant', 'commit'].includes(a.action)).length, 0)
      }))
    await t.test('a slow create shows the new private page, dismissal cancels automatic sharing', () =>
      session(async (page, actions) => {
        const before = await api('sync')
        const hold = Promise.withResolvers()
        const sent = Promise.withResolvers()
        const done = Promise.withResolvers()
        await page.route(endpoint, async route => {
          if (route.request().postDataJSON().action !== 'commit') return route.continue()
          sent.resolve()
          await hold.promise
          try { await route.continue() } finally { done.resolve() }
        })
        const starter = page.locator(start)
        try {
          await starter.filter({ hasText: '开始协作' }).click()
          await Promise.race([sent.promise, page.waitForTimeout(1800)])
          const created = await page.locator('#scroll [data-doc]').first().getAttribute('data-doc')
          assert.ok(created && !(created in before.doc.pages))
          assert.equal(await card(page, 'private', created).count(), 1)
          assert.equal(await card(page, 'shared', created).count(), 0)
          const loading = page.locator('#bar .bl-share[aria-busy="true"]')
          await loading.waitFor({ timeout: 2200 })
          assert.equal(await page.locator(root).count(), 0)
          assert.equal(await page.locator('#scroll .page-title').evaluate(el => el === document.activeElement), true)
          await page.keyboard.type('Still typing')
          await page.keyboard.press('Escape')
          await loading.waitFor({ state: 'detached' })
          const committed = page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON().action === 'commit')
          hold.resolve()
          await done.promise
          assert.equal((await committed).status(), 200)
          await card(page, 'private', created).waitFor()
          await page.waitForTimeout(360)
          assert.equal(await page.locator(root).count(), 0)
          assert.equal(actions.filter(a => a.action === 'sharing' || a.action === 'grant').length, 0)
          const after = await api('sync')
          assert.deepEqual(Object.keys(after.doc.pages).filter(key => !(key in before.doc.pages)), [created])
          assert.equal(after.areas[created], 'mine')
          assert.equal(after.doc.pages[created].title, 'Still typing')
        } finally { hold.resolve() }
      }))
    await t.test('rapid clicks and retry after a lost acknowledgment create only one page', () =>
      session(async (page, actions) => {
        const before = await api('sync')
        let intercepted = false
        await page.route(endpoint, async route => {
          if (route.request().postDataJSON().action !== 'commit' || intercepted) return route.continue()
          intercepted = true
          const result = await route.fetch()
          assert.equal(result.status(), 200)
          await route.fulfill({ status: 500, json: { error: 'lost acknowledgment' } })
        })
        const failed = page.waitForResponse(r => r.url() === endpoint && r.status() === 500)
        await page.locator(start).click({ clickCount: 3, delay: 20 })
        await failed
        await page.waitForTimeout(320)
        const id = await page.locator('#scroll [data-doc]').first().getAttribute('data-doc')
        assert.ok(id && !(id in before.doc.pages))
        assert.equal(await page.locator(root).count(), 0)
        assert.equal(actions.some(a => a.action === 'sharing'), false)
        await page.locator(start).click()
        const panel = await opened(page)
        assert.equal(await panel.getAttribute('data-page'), id)
        const requests = actions.filter(a => a.action === 'commit')
        assert.equal(requests.length, 2)
        assert.ok(requests[0].request)
        assert.equal(requests[1].request, requests[0].request)
        const state = await api('sync')
        assert.deepEqual(Object.keys(state.doc.pages).filter(key => !(key in before.doc.pages)), [id])
        assert.equal(state.areas[id], 'mine')
        await close(page)
      }))
    await t.test('an exiting side peek cannot cancel the new page sharing request or its progress', () =>
      session(async (page, actions) => {
        await page.locator('#sidebar .nav-btn').filter({ hasText: '新建数据库' }).first().click()
        const peek = page.locator('#peek .peek-overlay')
        const row = page.locator('#scroll .db-row').first()
        await page.locator('#scroll .database button').filter({ hasText: /新建/ }).first().click()
        await row.or(peek).first().waitFor()
        if (!await peek.count()) {
          await row.hover()
          await row.locator('.open-row, .row-icon').first().click()
        }
        await peek.waitFor()
        await page.waitForFunction(() => {
          const panel = document.querySelector('#peek .peek-panel')
          return panel && panel.getBoundingClientRect().right <= innerWidth + 1
        })
        const hold = Promise.withResolvers()
        await page.route(endpoint, async route => {
          if (route.request().postDataJSON().action === 'sharing') await hold.promise
          await route.continue()
        })
        const sent = page.waitForRequest(r => r.url() === endpoint && r.postDataJSON()?.action === 'sharing')
        try {
          await page.keyboard.press('Escape')
          await page.locator(start).click()
          const { page: created } = (await sent).postDataJSON()
          await peek.waitFor({ state: 'detached' })
          await page.locator('#bar .bl-share[aria-busy=true]').waitFor()
          hold.resolve()
          const panel = await opened(page)
          assert.equal(await panel.getAttribute('data-page'), created)
          assert.equal((await api('sync')).areas[created], 'mine')
          assert.equal(actions.filter(a => a.action === 'grant').length, 0)
          await close(page)
        } finally { hold.resolve() }
      }))
    await t.test('cancel keeps a new page private, then a confirmed invitation moves it to Shared', () =>
      session(async (page, actions) => {
        const before = await api('sync')
        await page.locator('#scroll .page-title').fill('Unsaved change')
        await page.locator(start).filter({ hasText: '开始协作' }).click()
        const panel = await opened(page)
        const created = await page.locator('#scroll [data-doc]').first().getAttribute('data-doc')
        assert.ok(created && !(created in before.doc.pages))
        assert.equal(await panel.getAttribute('data-page'), created)
        assert.match(await panel.locator('.bl-general-access').innerText(), /仅.*受邀/)
        assert.deepEqual(actions.filter(a => a.action === 'sharing').map(a => a.page), [created])
        await close(page)
        const after = await api('sync')
        assert.equal(after.areas[created], 'mine')
        assert.equal(after.doc.pages[created].parent, null)
        assert.equal(after.doc.pages[id].title, 'Unsaved change')
        assert.deepEqual(before.doc.pages[id].blocks, after.doc.pages[id].blocks)
        assert.equal(after.areas[id], 'mine')
        await page.reload()
        await card(page, 'private', created).waitFor()
        await page.locator(ordinary).click()
        await opened(page)
        await panel.locator('.bl-invite-line input').fill('collaborator')
        await btn(panel, '邀请').click()
        await btn(panel, '确认邀请').waitFor()
        assert.equal(actions.some(a => a.action === 'grant'), false)
        await btn(panel, '确认邀请').click()
        await card(page, 'shared', created).waitFor()
        assert.deepEqual(actions.filter(a => a.action === 'grant').map(a => [a.page, a.target, a.role]), [[created, reader.id, 1]])
        await page.reload()
        await card(page, 'shared', created).waitFor()
        assert.equal(await card(page, 'private', created).count(), 0)
        const shared = await api('sync')
        assert.equal(shared.areas[id], 'mine')
        assert.equal(shared.areas[created], 'shared')
        assert.equal((await api('sharing', { page: created })).grants[reader.id], 1)
        assert.equal(await page.locator('#sidebar [data-section="spaces"]').count(), 0)
        assert.equal(await page.locator('#sidebar [data-section="shared"] .side-section-head button[aria-label="开始协作"]').count(), 1)
      }))
    await t.test('invite suggestions stay anchored and the backdrop does not activate the page', () =>
      session(async (page, actions) => {
        await page.locator(ordinary).click()
        const panel = await opened(page)
        const entry = panel.locator('.bl-invite-line input')
        const options = panel.locator('.bl-invite-choices')
        const advanced = panel.locator('.bl-share-advanced')
        await panel.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))))
        const original = await advanced.boundingBox()
        await entry.click()
        await options.waitFor()
        const shown = await advanced.boundingBox()
        const box = await options.boundingBox()
        assert.ok(box.height > 0)
        await advanced.click()
        const acted = await panel.locator('.bl-share-settings').isVisible()
        assert.equal(actions.some(a => ['link', 'grant', 'web-link'].includes(a.action)), false)
        assert.deepEqual({ moved: Math.round(shown.y - original.y), acted }, { moved: 0, acted: true })
      }))
    await t.test('applying the page AI restriction acknowledges the change after clearing the old dialog', () =>
      session(async page => {
        await page.locator(ordinary).click()
        const panel = await opened(page)
        await panel.locator('.bl-share-advanced').click()
        const toggle = panel.getByRole('checkbox', { name: /禁止内置 AI/ })
        await toggle.check()
        await panel.waitFor({ state: 'detached' })
        assert.equal((await api('sharing', { page: id })).aiPrivate, true)
        await page.locator('#toast').getByText(/AI 权限已更新/).waitFor({ timeout: 1800 })
      }))
    await t.test('a stationary second click during a slow save cannot add a child where the sidebar shifted', async () => {
      const state = await api('sync')
      const fillers = {}
      for (let i = 0; i < 34; i++) {
        const key = 'spacer' + i
        fillers[key] = { ...state.doc.pages[id], id: key, title: key, blocks: [{ id: 'b' + i, type: 'text', html: '' }] }
      }
      await api('commit', { since: state.rev, access: state.access, request: randomUUID(),
        versions: { pages: {}, dbs: {} }, delta: { pages: fillers } })
      await session(async (page, actions) => {
        const before = await api('sync')
        const hold = Promise.withResolvers()
        await page.route(endpoint, async route => {
          if (route.request().postDataJSON().action === 'commit') await hold.promise
          await route.continue()
        })
        const heading = page.locator('#sidebar [data-section="shared"] .side-section-head')
        await page.locator('#sidebar .side-list').evaluate(list => { list.scrollTop = list.scrollHeight })
        await heading.hover()
        const plus = heading.getByRole('button', { name: '开始协作' })
        await plus.hover()
        const box = await plus.boundingBox()
        const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        try {
          await click()
          const first = await page.locator('#scroll [data-doc]').first().getAttribute('data-doc')
          assert.ok(first && !(first in before.doc.pages))
          // Longer than the ordinary double-click guard. The first POST is still on hold.
          await page.waitForTimeout(350)
          await click()
          assert.equal(await page.locator('#scroll [data-doc]').first().getAttribute('data-doc'), first)
          hold.resolve()
          assert.equal(await (await opened(page)).getAttribute('data-page'), first)
          await close(page)
          const after = await api('sync')
          assert.deepEqual(Object.keys(after.doc.pages).filter(k => !(k in before.doc.pages)), [first])
          assert.equal(after.areas[first], 'mine')
          assert.equal(after.doc.pages[first].parent, null)
          assert.equal(actions.filter(a => a.action === 'grant').length, 0)
        } finally { hold.resolve() }
      })
    })
    await t.test('a co-manager can reach the invitation link and sees only editable group controls', async () => {
      const pageId = seed.doc.home
      await api('grant', { page: pageId, target: 'members', role: 5 })
      const invitation = await api('invite', { kind: 'member' })
      await api('join', { username: 'new-reader', password: randomUUID(), invite: invitation.code }, headers)
      await session(async page => {
        for (const [width, query] of [[1280, 'new-reader'], [375, 'no-match']]) {
          await page.setViewportSize({ width, height: 750 })
          await page.locator(ordinary).click()
          const panel = await opened(page)
          await panel.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))))
          const advanced = panel.locator('.bl-share-advanced')
          const before = await advanced.boundingBox()
          await panel.locator('.bl-invite-line input').fill(query)
          const link = btn(panel, '通过链接邀请')
          await link.waitFor()
          // Playwright click() would scroll a clipped action into view.
          const point = await link.evaluate(el => {
            const r = el.getBoundingClientRect()
            const body = el.closest('.bl-share-body').getBoundingClientRect()
            const x = r.x + r.width / 2, y = r.y + r.height / 2
            return { x, y, visible: r.bottom <= body.bottom + 1 && el.contains(document.elementFromPoint(x, y)) }
          })
          assert.ok(point.visible)
          assert.equal(Math.round((await advanced.boundingBox()).y - before.y), 0)
          await page.mouse.click(point.x, point.y)
          await btn(page, '生成邀请链接').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('#dialog .modal').waitFor({ state: 'detached' })
        }
      }, readerCookie, pageId)
      const group = await api('space', { kind: 'group', name: 'Viewers group', visibility: 'open' })
      await api('grant', { page: pageId, target: group.id, role: 2 })
      const check = async editable => session(async (page, actions) => {
        await page.locator(ordinary).click()
        const panel = await opened(page)
        const row = panel.locator('.bl-share-list .bl-row', { hasText: 'Viewers group' })
        assert.match(await row.innerText(), /可评论/)
        assert.equal(await row.locator('button.picker').count(), editable ? 1 : 0)
        assert.equal(actions.filter(a => a.action === 'grant').length, 0)
      }, readerCookie, pageId)
      await check(false)
      await api('membership', { id: group.id, user: reader.id, role: 1 })
      await check(true)
      assert.equal((await api('sharing', { page: pageId })).grants[group.id], 2)
    })
  }))
