// A workspace deletion must not sign the account out of its other workspaces.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
async function until(check, message) {
  const deadline = Date.now() + 12000
  do {
    if (await check()) return
    await delay(60)
  } while (Date.now() < deadline)
  assert.fail(message)
}

// Use a separate same-origin page so navigation and a second editor cannot
// accidentally create the very records we are checking for deletion.
function snapshot(probe, spaces, mediaOnly = false) {
  return probe.evaluate(
    async ({ spaces, mediaOnly }) => {
      async function read(name, stores) {
        const request = (q) =>
          new Promise((resolve, reject) => {
            q.onsuccess = () => resolve(q.result)
            q.onerror = () => reject(q.error)
          })
        const db = await request(indexedDB.open(name))
        try {
          const tx = db.transaction(stores)
          return await Promise.all(
            stores.map((k) => {
              const store = tx.objectStore(k)
              return request(k === 'files' || k === 'drafts' ? store.getAll() : store.getAllKeys())
            }),
          )
        } finally {
          db.close()
        }
      }
      const [drafts, meta, pages, dbs] = mediaOnly
        ? [[], [], [], []] // The document transaction is intentionally blocked during the media check.
        : await read('boundless-team-cache-v1', ['drafts', 'meta', 'pages', 'dbs'])
      const [files, parts, scopes] = await read('boundless-media-v1', ['files', 'parts', 'scopes'])
      return spaces.map(({ prefix, actor, scope, id, title, asset }) => {
        const key = location.origin + '|' + (prefix || '/') + '|' + actor
        const inSpace = (k) => k.startsWith(key + '\0')
        const pending = drafts.filter((d) => inSpace(d.key))
        const media = files.filter((f) => f.scope === scope)
        return {
          drafts: pending.length,
          pending: pending.some((d) => d.delta.pages?.[id]?.title === title + ' draft'),
          docs: Number(meta.includes(key)) + pages.filter(inSpace).length + dbs.filter(inSpace).length,
          pinned: media.some((f) => f.id === asset && f.pins.some(([s, p]) => s === scope && p === id)),
          files: media.length,
          bytes: media.reduce((total, f) => total + f.stored, 0),
          parts: parts.filter((k) => k[0] === scope).length,
          active: scopes.includes(scope),
        }
      })
    },
    { spaces, mediaOnly },
  )
}
const retired = (row) =>
  !row.active && !row.files && !row.drafts && !row.docs && !row.pinned && !row.bytes && !row.parts

async function setup(base, browser) {
  const { headers, cookie } = await newOwner(base)
  const probe = await openPage(browser, base, cookie)
  const ctx = probe.context()
  ctx.setDefaultTimeout(12000)
  const errors = []
  probe.on('pageerror', (e) => errors.push(e.message))
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === base) return route.continue()
    errors.push('external request')
    return route.abort()
  })
  await ctx.routeWebSocket('**/*', (ws) => {
    if (new URL(ws.url()).origin === base.replace('http:', 'ws:')) return ws.connectToServer()
    errors.push('external socket')
    void ws.close()
  })
  await probe.goto(base + '/mode.json')
  async function send(prefix, action, body = {}) {
    const response = await ctx.request.post(base + prefix + '/api/team', { headers, data: { action, ...body } })
    assert.equal(response.status(), 200, action)
    return response.json()
  }
  async function commit(prefix, page) {
    const { rev, versions, access } = await send(prefix, 'sync')
    await send(prefix, 'commit', {
      request: randomUUID(),
      since: rev,
      access,
      versions,
      delta: { pages: { [page.id]: page } },
    })
  }
  async function seed(ws, title) {
    const prefix = ws ? '/w/' + ws : ''
    const actor = (await send(prefix, 'sync')).user.id
    const scope = createHash('sha256')
      .update('bn-asset-v1\n' + ws + '\n' + actor)
      .digest('hex')
    const data = Buffer.alloc(8192, title.charCodeAt(0))
    const mime = 'application/octet-stream'
    const upload = await ctx.request.post(base + prefix + '/api/assets', {
      headers: { ...headers, 'Content-Type': mime },
      data,
    })
    assert.equal(upload.status(), 200)
    const asset = (await upload.json()).id
    const media = { asset, mime, name: 'sample.bin', size: data.length }
    const id = 'page_' + title
    const blocks = [
      { id: 'text', type: 'text', html: 'sample' },
      { id: 'file', type: 'file', media },
    ]
    await commit(prefix, { id, title, blocks, parent: null, created: 1, updated: 1, props: {} })
    return { actor, scope, prefix, asset, id, title }
  }
  async function visit({ prefix, id }) {
    const page = await ctx.newPage()
    await page.goto(base + prefix + '/#/' + id)
    await waitForEditor(page, id)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    return page
  }
  return { probe, ctx, errors, send, commit, seed, visit }
}

async function pin(p, space) {
  await p.locator('#sidebar .bl-side-settings').click()
  const modal = p.locator('#dialog .bl-settings-modal')
  await button(modal, '存储与缓存').click()
  await button(modal, '预缓存此页').click()
  await button(modal, '取消固定 · ' + space.title).waitFor()
  await button(modal.locator('.bl-settings-head'), '关闭').click()
  await modal.waitFor({ state: 'hidden' })
}

async function stopCommits(p) {
  await p.evaluate(() => {
    const send = window.fetch.bind(window)
    window.fetch = (url, options) =>
      options?.method === 'POST' &&
      new URL(url, location.href).pathname.endsWith('/api/team') &&
      JSON.parse(options.body).action === 'commit'
        ? Promise.reject(new TypeError('Offline'))
        : send(url, options)
  })
}

async function deletion(base, browser, mode) {
  const { probe, ctx, errors, send, commit, seed, visit } = await setup(base, browser)
  const keep = await send('', 'workspace-create', { name: 'Keep' })
  const remove = await send('', 'workspace-create', { name: 'Remove' })
  const spaces = [await seed('', 'Main'), await seed(keep.id, 'Other'), await seed(remove.id, 'Deleted')]
  const surviving = spaces.slice(0, 2)
  const deleted = spaces[2]
  const inspect = () => snapshot(probe, spaces)
  const serverPage = async ({ prefix, id }) => (await send(prefix, 'sync')).doc.pages[id]
  for (const [i, space] of spaces.entries()) {
    const p = await visit(space)
    await pin(p, space)
    // A service worker can bypass Playwright request routes. A pagehide
    // fetch from a closing tab may then reach the server as another tab goes
    // online. Keep this document's writes offline for its remaining lifetime.
    // None of the editors used for deletion or recovery inherit the stub.
    await stopCommits(p)
    await ctx.setOffline(true)
    await p.locator('#scroll .page-title').fill(space.title + ' draft')
    await until(async () => (await inspect())[i].pending, 'missing offline edit in ' + space.title)
    await p.close()
    await ctx.setOffline(false)
  }

  // Let the old editor fetch an actual update, but postpone delivery until
  // the workspace is gone and the new main document has pruned its cache.
  const old = await visit(deleted)
  await button(old, '稍后').click()
  const release = Promise.withResolvers()
  let held = false,
    delivered = false
  await old.route(base + deleted.prefix + '/api/team', async (route) => {
    if (held || route.request().postDataJSON()?.action !== 'sync') return route.continue()
    const response = await route.fetch()
    const late = response.ok() && (await response.json()).doc.pages[deleted.id]?.title === 'Late'
    if (late) {
      held = true
      await release.promise
    }
    await route.fulfill({ response })
    if (late) delivered = true
  })
  try {
    await commit(deleted.prefix, { ...(await serverPage(deleted)), title: 'Late' })
    await until(() => held, 'old editor did not receive the update')
    await until(async () => (await inspect()).every((row) => row.docs > 0), 'missing initial document cache')
    const before = await inspect()
    for (const row of before) assert.ok(row.pending && row.pinned && row.bytes === 8192 && row.parts === 1)
    for (const space of surviving) assert.equal((await serverPage(space)).title, space.title)
    let main
    if (mode === 'UI') {
      main = await visit(deleted)
      await button(main, '稍后').click()
      await main.locator('#sidebar .bl-side-settings').click()
      await button(main, '通用').click()
      await button(main, '删除工作空间').click()
      await main.locator('#dialog input').fill('Remove')
      await button(main, '永久删除').click()
      await main.waitForURL((u) => u.pathname === '/')
      await waitForEditor(main)
    } else {
      await send(deleted.prefix, 'workspace-delete', { confirm: 'Remove' })
      main = await visit(spaces[0])
    }
    const registry = (await send('', 'sync')).workspaces
    assert.ok(!registry.some((space) => space.id === remove.id) && registry.some((space) => space.id === keep.id))
    await until(async () => retired((await inspect())[2]), 'deleted workspace still has local records')
    release.resolve()
    await until(() => delivered, 'late response not released')
    // Look past the deferred cache write before another workspace can prune
    // away a resurrected row and make the final snapshot pass by accident.
    await delay(500)
    const stale = (await inspect())[2]
    if (!retired(stale)) errors.push('old tab restored records after deletion ' + JSON.stringify(stale))
    for (const [i, space] of surviving.entries()) {
      const p = i === 0 ? main : await visit(space)
      const row = (await inspect())[i]
      if (!row.pending) {
        errors.push(space.title + ': lost draft')
        continue
      }
      const resume = button(p, '恢复修改')
      await resume.waitFor()
      assert.equal((await serverPage(space)).title, space.title, 'draft submitted automatically')
      await resume.click()
      await until(async () => (await serverPage(space)).title === space.title + ' draft', 'restore did not commit')
      await until(async () => !(await inspect())[i].drafts, 'acknowledged draft was not retired')
    }
    const after = await inspect()
    if (!retired(after[2])) errors.push('deleted workspace did not stay empty')
    for (const [i, space] of surviving.entries()) {
      if (!after[i].pinned || after[i].bytes !== before[i].bytes || after[i].parts !== 1)
        errors.push(space.title + ': lost pin')
    }
    assert.deepEqual(errors, [])
  } finally {
    release.resolve()
    await ctx.close()
  }
}

for (const mode of ['UI', 'API']) {
  test(mode + ' workspace deletion preserves other drafts and pins and rejects late writes', () =>
    withWorkspace((base, browser) => deletion(base, browser, mode)),
  )
}

// Hold a real database transaction until explicitly released. Seeing the first
// success, not just opening the connection, tells us that the lock is ours.
async function holdMetadata(probe) {
  await probe.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('boundless-team-cache-v1')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('meta', 'readwrite')
          const store = tx.objectStore('meta')
          let release = false
          const finished = new Promise((done) => {
            tx.oncomplete = () => {
              db.close()
              done(release)
            }
            tx.onabort = () => {
              db.close()
              done(false)
              reject(tx.error)
            }
          })
          window.unlockMetadata = () => {
            release = true
            return finished
          }
          const tick = () => {
            if (!release) store.get('barrier').onsuccess = tick
          }
          store.get('barrier').onsuccess = () => {
            tick()
            resolve()
          }
        }
      }),
  )
  return () => probe.evaluate(() => window.unlockMetadata())
}

async function deletionDuringWrite(base, browser) {
  const { probe, ctx, errors, send, seed, visit } = await setup(base, browser)
  const childResponses = Promise.withResolvers()
  const deletionAck = Promise.withResolvers()
  let unlock
  try {
    const home = await seed('', 'Main')
    const main = await visit(home)
    await pin(main, home)
    const remove = await send('', 'workspace-create', { name: 'Remove' })
    const target = await seed(remove.id, 'Deleted')
    const editor = await visit(target)
    await pin(editor, target)
    const owner = await visit(target)
    const spaces = [home, target]
    await stopCommits(editor)
    await editor.locator('#scroll .page-title').fill(target.title + ' draft')
    await until(async () => {
      const [a, b] = await snapshot(probe, spaces)
      return a.pinned && b.pending && b.docs && b.pinned
    }, 'expected both pins and the unsaved edit')

    // Only Main can learn about this deletion. The API reply to the initiator
    // and the other child tab's own sync arrive after the directory changes.
    let acknowledged = false
    for (const tab of [editor, owner]) {
      await tab.route(base + target.prefix + '/api/team', async (route) => {
        if (route.request().postDataJSON().action !== 'workspace-delete') {
          await childResponses.promise
          return route.continue().catch(() => {})
        }
        const response = await route.fetch()
        acknowledged = response.ok() && (await response.json()).ok === true
        await deletionAck.promise
        await route.fulfill({ response })
      })
    }
    await owner.locator('#sidebar .bl-side-settings').click()
    await button(owner, '通用').click()
    await button(owner, '删除工作空间').click()
    await owner.locator('#dialog input').fill('Remove')
    unlock = await holdMetadata(probe)
    const directory = main.waitForResponse(async (res) => {
      if (res.url() !== base + '/api/team' || res.status() !== 200) return false
      const message = await res.json()
      return message.full && message.workspaces?.every((w) => w.id !== remove.id)
    })
    await button(owner, '永久删除').click()
    await directory
    await until(() => acknowledged, 'missing acknowledgement from the server')
    for (const tab of [editor, owner]) await button(tab, '返回主工作空间').waitFor({ timeout: 4000 })
    await until(async () => {
      const [a, b] = await snapshot(probe, spaces, true)
      return a.pinned && !b.active && !b.files && !b.parts
    }, 'expected child media to retire before the document transaction completes')
    assert.equal(await editor.locator('#sidebar .bl-side-settings, #scroll .page-title').count(), 0)
    assert.equal(await unlock(), true)
    unlock = undefined
    await until(async () => retired((await snapshot(probe, spaces))[1]), 'stale draft after prune')
    deletionAck.resolve()
    await owner.waitForURL((url) => url.pathname === '/')
    await waitForEditor(owner)
    childResponses.resolve()
    await editor.close()
    const [a, b] = await snapshot(probe, spaces)
    assert.ok(retired(b), 'closing a retired editor restored a draft or media partition')
    assert.ok(a.pinned && a.bytes === 8192 && a.parts === 1)
    assert.deepEqual(errors, [])
  } finally {
    deletionAck.resolve()
    childResponses.resolve()
    await unlock?.()
    await ctx.close()
  }
}

test('workspace deletion fences delayed writers and still returns the initiator to the main workspace', () =>
  withWorkspace(deletionDuringWrite))
