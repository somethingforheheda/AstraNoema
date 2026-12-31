// Synthetic loopback server + tests/headless.mjs only. Delay network deliveries,
// never synthesize permission responses or patch internal application state.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'

const row = id => '.side-page[data-page="' + id + '"]'
const tree = id => '#sidebar .bl-space[data-space="' + id + '"]'
const toggle = id => tree(id) + ' > .bl-row .nav-btn'
const mine = id => '#sidebar [data-section="private"] ' + row(id)
const review = page => page.locator('#dialog .modal').filter({ hasText: /移动页面前核对权限|Review access changes before moving/ })
const confirm = page => review(page).getByRole('button', { name: /^(移动页面|Move page)$/ })
async function drag(page, id, space) {
  const outcome = await probe(page, mine(id), await page.locator(tree(space)).elementHandle())
  assert.deepEqual(outcome, { accepted: true, highlight: true, dropped: true })
}
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

function signal() {
  let resolve
  const ready = new Promise(r => { resolve = r })
  return { ready, resolve }
}

// Either delay the upstream request (the server will compute a fresh preview)
// or the downstream response (the browser receives an obsolete revision).
async function held(page, url, action, trigger, change, { beforeSend = false, leaving = false } = {}) {
  const atGate = signal(), release = signal(), done = signal()
  const api = url + '/api/team'
  let hit = false
  const intercept = async route => {
    if (hit || route.request().postDataJSON()?.action !== action) return route.fallback()
    hit = true
    try {
      const saved = beforeSend ? null : await route.fetch()
      atGate.resolve()
      await release.ready
      const response = saved ?? await route.fetch()
      assert.equal(response.status(), 200, action + ' upstream')
      await route.fulfill({ response })
      done.resolve()
    } catch (error) {
      atGate.resolve()
      done.resolve(error)
    }
  }
  await page.route(api, intercept)
  let timeout
  try {
    await trigger()
    await Promise.race([atGate.ready, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('no ' + action + ' request')), 6000)
    })])
    await change()
    const response = !leaving && page.waitForResponse(r => r.url() === api && r.request().postDataJSON()?.action === action)
    release.resolve()
    const error = await done.ready
    if (error) throw error
    if (response) await (await response).finished()
    await frames(page)
  } finally {
    clearTimeout(timeout)
    release.resolve()
    await page.unroute(api, intercept)
  }
}

// Detached targets are exercised deliberately: dragover must consult current
// membership even if an obsolete drop zone still has registered handlers.
async function probe(page, source, box) {
  return page.locator(source).evaluate((from, target) => {
    const dataTransfer = new DataTransfer()
    const fire = (el, type) => !el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    fire(from, 'dragstart')
    const button = target.querySelector('.nav-btn')
    const accepted = fire(button, 'dragover')
    const highlight = target.classList.contains('drop-over')
    const dropped = fire(button, 'drop')
    fire(from, 'dragend')
    return { accepted, highlight, dropped }
  }, box)
}
const rejected = { accepted: false, highlight: false, dropped: false }

const results = []
await withWorkspace(async (url, browser) => {
  const owner = await newOwner(url)
  const call = async (who, action, fields = {}) => {
    const res = await fetch(url + '/api/team', { method: 'POST', headers: who.authenticated,
      body: JSON.stringify({ action, ...fields }) })
    assert.equal(res.status, 200, action)
    return res.json()
  }
  async function member(username, name) {
    const { code } = await call(owner, 'invite', { kind: 'member' })
    const res = await fetch(url + '/api/team', { method: 'POST', headers: owner.headers,
      body: JSON.stringify({ action: 'join', invite: code, username, name, password: randomUUID() }) })
    assert.equal(res.status, 200, 'join')
    const cookie = res.headers.getSetCookie()[0].split(';')[0]
    const who = { authenticated: { ...owner.headers, Cookie: cookie }, cookie }
    return { ...who, id: (await call(who, 'sync')).user.id }
  }
  const edit = await member('sample_editor', 'Dawn Editor')
  const read = await member('sample_reader', 'Lane Reader')
  const space = async name => (await call(owner, 'space', { name, kind: 'space', visibility: 'private' })).id
  const add = (id, user, role) => call(owner, 'membership', { id, user: user.id, role })
  const target = await space('Project Beta'), other = await space('Project Alpha')
  await add(target, edit, 4)
  await add(target, read, 1)
  await add(other, read, 4)
  const workspace = (await call(owner, 'workspace-create', { name: 'Separate Workspace' })).id
  async function seed(who, ids) {
    const { rev, access } = await call(who, 'sync')
    const pages = {}
    for (const id of ids) pages[id] = {
      id, title: 'Sample ' + id, parent: id === 'leaf' ? 'bundle' : null, created: 1, updated: 1, props: {},
      blocks: [{ id: 'b_' + id, type: 'text', html: 'Disposable text' }],
    }
    await call(who, 'commit', { request: randomUUID(), since: rev, access,
      versions: { pages: {}, dbs: {} }, delta: { pages } })
  }
  await seed(owner, ['home', 'next', 'cancel', 'bundle', 'leaf', 'moved', 'stale', 'still', 'late', 'grant', 'lag'])
  await seed(edit, ['edit_home', 'edit_note'])
  await seed(read, ['read_home', 'read_note'])
  await call(owner, 'grant', { page: 'grant', target: edit.id, role: 5 })

  async function check(name, who, run) {
    const page = await openPage(browser, url, who.cookie)
    const errors = [], previews = [], moves = []
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.name))
    page.on('request', req => {
      if (!req.url().endsWith('/api/team') || req.method() !== 'POST') return
      const { action, page, space, access } = req.postDataJSON()
      if (action === 'move-preview') previews.push({ page, space })
      if (action === 'move-space') moves.push({ page, space, access })
    })
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      // Only intercept off-site requests here. Native same-origin requests can
      // be cancelled during a page switch while a move response is held.
      await page.context().route(target => target.origin !== url, route => {
        errors.push('external request')
        return route.abort()
      })
      await page.context().routeWebSocket('**/*', socket => {
        if (new URL(socket.url()).origin === url.replace('http:', 'ws:')) return socket.connectToServer()
        errors.push('external socket')
        void socket.close()
      })
      const home = who === owner ? 'home' : who === edit ? 'edit_home' : 'read_home'
      await page.goto(url + '/#/' + home)
      await waitForEditor(page, home)
      await page.locator(toggle(target)).waitFor()
      await run(page, previews, moves)
      assert.deepEqual(errors, [])
      results.push({ name, ok: true, previews: previews.length, moves: moves.length })
    } catch (error) {
      results.push({ name, ok: false, previews: previews.length, moves: moves.length, error: error.message.slice(0, 420) })
    } finally {
      console.log(JSON.stringify(results.at(-1)))
      await page.context().close()
    }
  }

  await check('cancel + Escape persist private', owner, async (page, previews, moves) => {
    for (const key of ['Cancel', 'Escape']) {
      await drag(page, 'cancel', target)
      await review(page).waitFor()
      if (key === 'Escape') await page.keyboard.press('Escape')
      else await review(page).getByRole('button', { name: /^(取消|Cancel)$/ }).click()
      await review(page).waitFor({ state: 'detached' })
    }
    await page.reload()
    await waitForEditor(page, 'home')
    await page.locator(mine('cancel')).waitFor()
    assert.equal((await call(owner, 'sync')).areas.cancel, 'mine')
    assert.equal(previews.length, 2)
    assert.deepEqual(moves, [])
  })

  await check('access preview, child inheritance, confirmation + reload', owner, async (page, previews, moves) => {
    const expected = await call(owner, 'move-preview', { page: 'bundle', space: target })
    assert.equal((await call(edit, 'sync')).roles.bundle, undefined)
    const button = page.locator(toggle(target))
    if (await button.getAttribute('aria-expanded') === 'true') await button.click()
    // Exercise the native browser path as well as the deterministic event probes.
    await page.locator(mine('bundle')).dragTo(button)
    const text = await review(page).innerText()
    for (const re of [/Sample bundle/, /Project Beta/, /1 个子页|1 subpage/]) assert.match(text, re)
    for (const [name, role] of [['Dawn Editor', /可编辑|Can edit/], ['Lane Reader', /仅查看|View only/]]) {
      const badges = await review(page).locator('.bl-row').filter({ hasText: name }).locator('.bl-badge').allTextContents()
      assert.match(badges[0], /无权限|No access/)
      assert.match(badges[1], role)
    }
    assert.deepEqual(moves, [])
    await confirm(page).click()
    await review(page).waitFor({ state: 'detached' })
    const moved = page.locator(tree(target) + ' ' + row('bundle'))
    await moved.waitFor()
    assert.equal(await button.getAttribute('aria-expanded'), 'true')
    await page.reload()
    await waitForEditor(page, 'home')
    await moved.waitFor()
    assert.deepEqual(previews, [{ page: 'bundle', space: target }])
    assert.deepEqual(moves, [{ page: 'bundle', space: target, access: expected.access }])
    const persisted = await call(owner, 'sync')
    assert.equal(persisted.areas.bundle, target)
    assert.equal(persisted.doc.pages.leaf.parent, 'bundle')
    assert.ok(persisted.owners.bundle)
    for (const [user, role] of [[edit, 4], [read, 1]]) {
      const { roles } = await call(user, 'sync')
      assert.equal(roles.bundle, role)
      assert.equal(roles.leaf, role)
    }
  })

  await check('view-only destination rejected', read, async (page, previews, moves) => {
    assert.deepEqual(await probe(page, mine('read_note'), await page.locator(tree(target)).elementHandle()), rejected)
    await frames(page)
    assert.deepEqual([...previews, ...moves], [])
    assert.equal((await call(read, 'sync')).areas.read_note, 'mine')
  })

  await check('full access without ownership rejected', edit, async (page, previews, moves) => {
    const state = await call(edit, 'sync')
    assert.equal(state.roles.grant, 5)
    assert.ok(!state.owners.grant)
    const source = '#sidebar [data-section="shared"] ' + row('grant')
    assert.equal(await page.locator(source).getAttribute('draggable'), 'true')
    assert.deepEqual(await probe(page, source, await page.locator(tree(target)).elementHandle()), rejected)
    await frames(page)
    assert.deepEqual([...previews, ...moves], [])
  })

  await check('move across teamspaces shows both increased and reduced access', owner, async (page, previews, moves) => {
    const source = page.locator(tree(target) + ' ' + row('bundle'))
    assert.deepEqual(await probe(page, tree(target) + ' ' + row('bundle'), await page.locator(tree(target)).elementHandle()), rejected)
    await source.dragTo(page.locator(toggle(other)))
    await review(page).waitFor()
    const badges = name => review(page).locator('.bl-row').filter({ hasText: name }).locator('.bl-badge').allTextContents()
    const lost = await badges('Dawn Editor'), changed = await badges('Lane Reader')
    assert.match(lost[0], /可编辑|Can edit/)
    assert.match(lost[1], /无权限|No access/)
    assert.match(changed[0], /仅查看|View only/)
    assert.match(changed[1], /可编辑|Can edit/)
    await confirm(page).click()
    await page.locator(tree(other) + ' ' + row('bundle')).waitFor()
    assert.equal(previews.length, 1)
    assert.equal(moves.length, 1)
    assert.equal((await call(edit, 'sync')).roles.leaf, undefined)
    assert.equal((await call(read, 'sync')).roles.leaf, 4)
  })

  for (const [id, beforeSend] of [['moved', true], ['stale', false]]) {
    await check('concurrent move ' + (beforeSend ? 'before preview computation' : 'after preview computation'), owner, async (page, _, moves) => {
      await held(page, url, 'move-preview', () => drag(page, id, target), async () => {
        await call(owner, 'move-space', { page: id, space: other })
        await page.locator(tree(other) + ' ' + row(id)).waitFor()
      }, { beforeSend })
      const stale = await review(page).count()
      if (stale) {
        await confirm(page).click()
        await review(page).waitFor({ state: 'detached' })
      }
      const area = (await call(owner, 'sync')).areas[id]
      assert.deepEqual({ stale, moveRequests: moves.length, preserved: area === other }, { stale: 0, moveRequests: 0, preserved: true })
    })
  }

  await check('page A to B and back during preview', owner, async (page, _, moves) => {
    await held(page, url, 'move-preview', () => drag(page, 'still', target), async () => {
      for (const id of ['next', 'home']) {
        await page.locator(mine(id) + ' .page-open').click()
        await waitForEditor(page, id)
      }
    })
    assert.equal(await review(page).count(), 0, 'late preview on revisited page')
    assert.equal(moves.length, 0)
    assert.equal((await call(owner, 'sync')).areas.still, 'mine')
  })

  await check('preview cannot replace a newly opened settings dialog', owner, async (page, _, moves) => {
    await held(page, url, 'move-preview', () => drag(page, 'still', target), async () => {
      await page.locator('#sidebar .bl-side-settings').click()
      await page.locator('#dialog .bl-settings-modal').waitFor()
    })
    assert.equal(await page.locator('#dialog .bl-settings-modal').count(), 1)
    assert.equal(await review(page).count(), 0)
    assert.equal(moves.length, 0)
  })

  await check('preview newer than local permissions, delayed sync', owner, async (page, _, moves) => {
    const release = signal()
    try {
      await held(page, url, 'move-preview', () => drag(page, 'lag', target), async () => {
        await page.route(url + '/api/team', async route => {
          if (route.request().postDataJSON()?.action === 'sync') await release.ready
          return route.fallback()
        })
        await call(owner, 'move-space', { page: 'lag', space: other })
        await page.locator(mine('lag')).waitFor()
      }, { beforeSend: true })
      assert.equal(await review(page).count(), 0, 'cannot accept a preview for a newer source')
      assert.equal(moves.length, 0)
      assert.equal((await call(owner, 'sync')).areas.lag, other)
    } finally {
      release.resolve()
    }
  })

  await check('switch workspace during preview', owner, async (page, _, moves) => {
    await held(page, url, 'move-preview', () => drag(page, 'still', target), async () => {
      await page.locator('#sidebar .bl-ws-top').click()
      await page.locator('#pop .bl-ws-item').filter({ hasText: 'Separate Workspace' }).click()
      await page.waitForURL(u => u.pathname === '/w/' + workspace + '/')
      await page.locator('#sidebar .bl-ws-top').waitFor()
    }, { leaving: true })
    assert.equal(await review(page).count(), 0)
    assert.equal(moves.length, 0)
    assert.equal(await page.locator('#sidebar ' + row('still')).count(), 0)
    assert.equal((await call(owner, 'sync')).areas.still, 'mine')
  })

  await check('other member access changed during preview', owner, async (page, _, moves) => {
    const old = await page.locator(tree(target)).elementHandle()
    await held(page, url, 'move-preview', () => drag(page, 'still', target), async () => {
      await add(target, read, 2)
      await old.waitForElementState('hidden')
      await page.locator(toggle(target)).waitFor()
    })
    assert.equal(await review(page).count(), 0, 'old member list must not appear')
    assert.equal(moves.length, 0)
  })

  await check('source moved after preview was displayed', owner, async (page, _, moves) => {
    await drag(page, 'late', target)
    await review(page).waitFor()
    await call(owner, 'move-space', { page: 'late', space: other })
    await page.locator(tree(other) + ' ' + row('late')).waitFor()
    if (await review(page).count()) await confirm(page).click()
    await review(page).waitFor({ state: 'detached' })
    assert.equal((await call(owner, 'sync')).areas.late, other)
    assert.equal(moves.length, 0, 'do not post an invalid move')
  })

  await check('confirmation response after switching page', owner, async (page, _, moves) => {
    const button = page.locator(toggle(target))
    if (await button.getAttribute('aria-expanded') === 'true') await button.click()
    await drag(page, 'cancel', target)
    await review(page).waitFor()
    await held(page, url, 'move-space', () => confirm(page).click(), async () => {
      await page.goto(url + '/#/next')
      await waitForEditor(page, 'next')
    })
    assert.equal((await call(owner, 'sync')).areas.cancel, target)
    assert.equal(moves.length, 1)
    assert.equal(await button.getAttribute('aria-expanded'), 'false', 'late response changed the new view')
    assert.equal(await review(page).count(), 0)
    await waitForEditor(page, 'next')
  })

  await check('target role revoked before preview delivery', edit, async (page, _, moves) => {
    const create = page.locator(tree(target) + ' > .bl-row .tiny')
    await create.waitFor({ state: 'attached' })
    await held(page, url, 'move-preview', () => drag(page, 'edit_note', target), async () => {
      await add(target, edit, 1)
      await create.waitFor({ state: 'detached' })
    })
    assert.equal(await review(page).count(), 0)
    assert.equal(moves.length, 0)
    assert.equal((await call(edit, 'sync')).areas.edit_note, 'mine')
  })
  await add(target, edit, 4)
  await check('target role revoked after preview, before confirmation', edit, async (page, _, moves) => {
    const create = page.locator(tree(target) + ' > .bl-row .tiny')
    await create.waitFor({ state: 'attached' })
    await drag(page, 'edit_note', target)
    await review(page).waitFor()
    await add(target, edit, 1)
    await create.waitFor({ state: 'detached' })
    if (await review(page).count()) await confirm(page).click()
    await review(page).waitFor({ state: 'detached' })
    assert.equal((await call(edit, 'sync')).areas.edit_note, 'mine')
    assert.equal(moves.length, 0, 'do not post an invalid move')
  })

  const gone = await space('Temporary Destination')
  await check('target deleted during preview', owner, async (page, _, moves) => {
    await held(page, url, 'move-preview', () => drag(page, 'still', gone), async () => {
      await call(owner, 'remove-space', { id: gone })
      await page.locator(tree(gone)).waitFor({ state: 'detached' })
    })
    assert.equal(await review(page).count(), 0)
    assert.equal(moves.length, 0)
    assert.equal((await call(owner, 'sync')).areas.still, 'mine')
  })
  const removed = await space('Old Destination')
  await check('obsolete target cannot accept a dragover after removal', owner, async (page, previews, moves) => {
    const old = await page.locator(tree(removed)).elementHandle()
    await call(owner, 'remove-space', { id: removed })
    await page.locator(tree(removed)).waitFor({ state: 'detached' })
    assert.deepEqual(await probe(page, mine('still'), old), rejected)
    assert.deepEqual([...previews, ...moves], [])
  })
})
assert.equal(results.filter(test => !test.ok).length, 0, 'failed teamspace drag checks')
