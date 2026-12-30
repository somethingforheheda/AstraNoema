import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { openPage, waitForEditor } from './browser.mjs'

const png2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGPgqrgDRAwQCgAjDgV51ewFyAAAAABJRU5ErkJggg==',
  'base64',
)
const png3 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAEElEQVR4nGO4oxEAQQxYWAC4Vgv1dJ3IDgAAAABJRU5ErkJggg==',
  'base64',
)
const scopeHash = (wsId, actorId) =>
  createHash('sha256')
    .update('bn-asset-v1\n' + wsId + '\n' + actorId)
    .digest('hex')
export async function membershipChecks({ base, browser, headers, owner, upload, commit, failures }) {
  // Leaving or losing access to workspaces and teamspaces must reclaim their
  // IndexedDB scopes/files/parts while keeping surviving workspaces intact.
  const leavePage = await openPage(browser, base)
  const leaveCtx = leavePage.context()
  leaveCtx.setDefaultTimeout(12000)
  const leaveTraffic = []
  leavePage.on('pageerror', (e) => failures.push(e.message))
  await leaveCtx.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === base) return route.continue()
    failures.push('external request')
    return route.abort()
  })
  await leaveCtx.routeWebSocket('**/*', (socket) => {
    if (new URL(socket.url()).origin === base.replace('http:', 'ws:')) socket.connectToServer()
    else {
      failures.push('external socket')
      void socket.close()
    }
  })
  leaveCtx.on('response', (response) => {
    const req = response.request()
    const id = /\/api\/assets\/([a-f0-9]{64})$/.exec(response.url())?.[1]
    if (!id) return
    leaveTraffic.push({
      id,
      method: req.method(),
      status: response.status(),
      worker: !!req.serviceWorker(),
      marked: req.headers()['x-boundless-asset-cache'] === '1',
      swResponse: response.fromServiceWorker(),
    })
  })
  const leavePost = async (action, data = {}, prefix = '') => {
    const res = await leaveCtx.request.post(base + prefix + '/api/team', { headers, data: { action, ...data } })
    assert.equal(res.status(), 200, action + ' HTTP ' + res.status())
    return res.json()
  }
  const waitScopeRetired = (retiredScope) =>
    leavePage.waitForFunction(
      async (s) => {
        const req = (q) =>
          new Promise((resolve, reject) => {
            q.onsuccess = () => resolve(q.result)
            q.onerror = () => reject(q.error)
          })
        const db = await req(indexedDB.open('boundless-media-v1'))
        try {
          const tx = db.transaction(['scopes', 'files', 'parts'])
          const [scope, files, parts] = await Promise.all([
            req(tx.objectStore('scopes').get(s)),
            req(tx.objectStore('files').getAll()),
            req(tx.objectStore('parts').getAllKeys()),
          ])
          return (
            (!scope || (!scope.generation && scope.total === 0)) &&
            !files.some((f) => f.scope === s) &&
            !parts.some((k) => Array.isArray(k) && k[0] === s)
          )
        } finally {
          db.close()
        }
      },
      retiredScope,
      { polling: 100 },
    )
  const waitScopesCached = (expectedScopes) =>
    leavePage.waitForFunction(
      async (scopes) => {
        const req = (q) =>
          new Promise((resolve, reject) => {
            q.onsuccess = () => resolve(q.result)
            q.onerror = () => reject(q.error)
          })
        const db = await req(indexedDB.open('boundless-media-v1'))
        try {
          const tx = db.transaction(['files', 'parts'])
          const [files, parts] = await Promise.all([
            req(tx.objectStore('files').getAll()),
            req(tx.objectStore('parts').getAllKeys()),
          ])
          return scopes.every(
            (s) => files.some((f) => f.scope === s) && parts.some((k) => Array.isArray(k) && k[0] === s),
          )
        } finally {
          db.close()
        }
      },
      expectedScopes,
      { polling: 100 },
    )
  const inspectScopes = () =>
    leavePage.evaluate(async () => {
      const req = (q) =>
        new Promise((resolve, reject) => {
          q.onsuccess = () => resolve(q.result)
          q.onerror = () => reject(q.error)
        })
      const db = await req(indexedDB.open('boundless-media-v1'))
      try {
        const tx = db.transaction(['scopes', 'files', 'parts'])
        const [scopes, files, parts] = await Promise.all([
          req(tx.objectStore('scopes').getAll()),
          req(tx.objectStore('files').getAll()),
          req(tx.objectStore('parts').getAllKeys()),
        ])
        return {
          scopes: scopes.map((s) => ({ scope: s.scope, generation: s.generation, total: s.total })),
          files: files.map((f) => ({ scope: f.scope, id: f.id, stored: f.stored })),
          parts: parts.map((k) => (Array.isArray(k) ? String(k[0]) : '')),
        }
      } finally {
        db.close()
      }
    })

  const leaver = { username: 'leave_member', password: randomUUID() }
  const { code: leaveCode } = await owner('invite', { kind: 'member', page: 'landing', role: 4 })
  await leavePost('join', { ...leaver, invite: leaveCode, name: 'Leave user' })
  const leaverId = (await leavePost('sync')).user.id
  await owner('grant', { page: 'shared', target: leaverId, role: 4 })
  const wsExt = await leavePost('workspace-create', { name: 'External delete space' })
  const wsUi = await leavePost('workspace-create', { name: 'UI delete space' })
  const prefixExt = '/w/' + wsExt.id
  const prefixUi = '/w/' + wsUi.id
  async function seedChild(prefix, pageId, bytes, name) {
    const up = await leaveCtx.request.post(base + prefix + '/api/assets', {
      headers: { Origin: base, 'X-Boundless': '1', 'Content-Type': 'image/png' },
      data: bytes,
    })
    assert.equal(up.status(), 200)
    const m = { asset: (await up.json()).id, name, mime: 'image/png', size: bytes.length }
    const s = await leavePost('sync', {}, prefix)
    await leavePost(
      'commit',
      {
        request: randomUUID(),
        since: s.rev,
        access: s.access,
        versions: s.versions,
        delta: {
          pages: {
            [pageId]: {
              id: pageId,
              title: name,
              parent: null,
              created: 1,
              updated: 1,
              props: {},
              blocks: [
                { id: pageId + '_t', type: 'text', html: name },
                { id: pageId + '_i', type: 'image', media: m },
              ],
            },
          },
        },
      },
      prefix,
    )
    return m
  }
  const extImg = await seedChild(prefixExt, 'ext_img', png2, 'ext.png')
  const uiImg = await seedChild(prefixUi, 'ui_img', png3, 'ui.png')
  const mainScope = scopeHash('', leaverId)
  const extScope = scopeHash(wsExt.id, leaverId)
  const uiScope = scopeHash(wsUi.id, leaverId)

  await leavePage.goto(base + '/#/shared')
  await waitForEditor(leavePage, 'shared')
  await leavePage.waitForFunction(() => !!navigator.serviceWorker.controller)
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  await leavePage.goto(base + prefixUi + '/#/ui_img')
  await waitForEditor(leavePage, 'ui_img')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 3)
  await leavePage.goto(base + prefixExt + '/#/ext_img')
  await waitForEditor(leavePage, 'ext_img')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 2)
  await waitScopesCached([mainScope, extScope, uiScope])

  // 1. External deletion of wsExt while viewing wsExt denies cached reads and
  //    returning to primary '/' reclaims wsExt while keeping wsUi intact.
  await leavePost('workspace-delete', { confirm: 'External delete space' }, prefixExt)
  assert.equal(
    await leavePage.evaluate(
      async ({ prefix, id }) => (await fetch(prefix + '/api/assets/' + id, { cache: 'no-store' })).status,
      { prefix: prefixExt, id: extImg.asset },
    ),
    404,
  )
  await leavePage.goto(base + '/#/shared')
  await waitForEditor(leavePage, 'shared')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  await waitScopeRetired(extScope)
  await waitScopesCached([mainScope, uiScope])

  // 2. Live demotion to guest while viewing '/' immediately reclaims '/' cache
  //    while leaving surviving secondary workspace wsUi intact.
  await owner('role', { user: leaverId, kind: 'guest' })
  await waitScopeRetired(mainScope)
  let snap = await inspectScopes()
  assert.equal(snap.files.filter((f) => f.scope === uiScope).length, 1)
  assert.equal(snap.parts.filter((s) => s === uiScope).length, 1)

  // 3. Re-promote & re-cache '/', then demote to guest while user reloads wsUi:
  //    wsUi prunes '/' and still serves wsUi's own cached asset with 0 worker GETs.
  await owner('role', { user: leaverId, kind: 'member' })
  await leavePage.goto(base + '/#/shared')
  await waitForEditor(leavePage, 'shared')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  await waitScopesCached([mainScope, uiScope])
  await leavePage.goto(base + prefixUi + '/#/ui_img')
  await waitForEditor(leavePage, 'ui_img')
  await owner('role', { user: leaverId, kind: 'guest' })
  await leavePage.reload()
  await waitForEditor(leavePage, 'ui_img')
  await waitScopeRetired(mainScope)
  const secStart = leaveTraffic.length
  const secFetch = await leavePage.evaluate(
    async ({ prefix, id }) => {
      const r = await fetch(prefix + '/api/assets/' + id, { cache: 'no-store' })
      return { status: r.status, size: (await r.arrayBuffer()).byteLength }
    },
    { prefix: prefixUi, id: uiImg.asset },
  )
  assert.deepEqual(secFetch, { status: 200, size: png3.length })
  const secEvents = leaveTraffic.slice(secStart).filter((e) => e.id === uiImg.asset && e.worker)
  assert.equal(secEvents.filter((e) => e.method === 'GET').length, 0)
  assert.ok(secEvents.some((e) => e.method === 'HEAD' && e.status === 200))

  // 4. Direct session in wsUi + disabled in '/' -> reload wsUi reclaims '/'
  //    from workspaces list while keeping wsUi intact.
  await owner('role', { user: leaverId, kind: 'member' })
  await leavePage.goto(base + '/#/shared')
  await waitForEditor(leavePage, 'shared')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  await waitScopesCached([mainScope, uiScope])
  await leavePost('login', leaver, prefixUi)
  await leavePage.goto(base + prefixUi + '/#/ui_img')
  await waitForEditor(leavePage, 'ui_img')
  await owner('disable', { user: leaverId, disabled: true })
  await leavePage.reload()
  await waitForEditor(leavePage, 'ui_img')
  await waitScopeRetired(mainScope)
  snap = await inspectScopes()
  assert.equal(snap.files.filter((f) => f.scope === uiScope).length, 1)

  // 5. UI workspace deletion ('删除工作空间') while viewing wsUi clears wsUi
  //    cache, redirects to '/', and leaves wsUi assets inaccessible (404).
  await owner('disable', { user: leaverId, disabled: false })
  await leavePost('login', leaver)
  await owner('grant', { page: 'shared', target: leaverId, role: 4 })
  await leavePage.goto(base + prefixUi + '/#/ui_img')
  await waitForEditor(leavePage, 'ui_img')
  await leavePage.locator('#sidebar .bl-side-settings').click()
  await leavePage.getByRole('button', { name: '通用', exact: true }).click()
  await leavePage.getByRole('button', { name: '删除工作空间', exact: true }).click()
  await leavePage.locator('#dialog input').fill('UI delete space')
  await leavePage.getByRole('button', { name: '永久删除', exact: true }).click()
  await leavePage.waitForURL((u) => u.pathname === '/')
  await waitForEditor(leavePage)
  await waitScopeRetired(uiScope)
  assert.equal(
    await leavePage.evaluate(
      async ({ prefix, id }) => (await fetch(prefix + '/api/assets/' + id, { cache: 'no-store' })).status,
      { prefix: prefixUi, id: uiImg.asset },
    ),
    404,
  )

  // 6. Leaving a teamspace ('leave') unpins and reclaims cached teamspace media.
  const spaceImg = await upload(png3, 'space.png', 'image/png')
  const { id: spaceId } = await owner('space', { name: 'Leave space', kind: 'space', visibility: 'open', role: 4 })
  await commit({
    sp_doc: {
      id: 'sp_doc',
      title: 'Space media',
      parent: null,
      created: 1,
      updated: 1,
      props: {},
      blocks: [
        { id: 'sp_t', type: 'text', html: 'Space media' },
        { id: 'sp_i', type: 'image', media: spaceImg },
      ],
    },
  })
  await owner('move-space', { page: 'sp_doc', space: spaceId })
  await leavePost('join-space', { id: spaceId })
  await leavePage.goto('about:blank')
  await leavePage.goto(base + '/#/sp_doc')
  await waitForEditor(leavePage, 'sp_doc')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 3)
  await leavePage.locator('#sidebar .bl-side-settings').click()
  await leavePage.getByRole('button', { name: '存储与缓存', exact: true }).click()
  await leavePage.getByRole('button', { name: '预缓存此页', exact: true }).click()
  await leavePage.getByRole('button', { name: '取消固定 · Space media', exact: true }).waitFor()
  await leavePage.locator('.bl-settings-head').getByRole('button', { name: '关闭', exact: true }).click()
  await leavePost('leave', { id: spaceId })
  await leavePage.waitForFunction(
    async (assetId) => {
      const req = (q) =>
        new Promise((resolve, reject) => {
          q.onsuccess = () => resolve(q.result)
          q.onerror = () => reject(q.error)
        })
      const db = await req(indexedDB.open('boundless-media-v1'))
      try {
        const files = await req(db.transaction(['files']).objectStore('files').getAll())
        return !files.some((f) => f.id === assetId)
      } finally {
        db.close()
      }
    },
    spaceImg.asset,
    { polling: 100 },
  )
  // IDB deletion commits before reconcile() cancels the retired reads.
  // A worker handshake racing that cancellation can reject the first fetch.
  // Never retry a real HTTP response (in particular a stale cache hit).
  const status = await leavePage.evaluate(async id => {
    const read = () => fetch('/api/assets/' + id, { cache: 'no-store' })
    const response = await read().catch(error => {
      if (!(error instanceof TypeError) || error.message !== 'Failed to fetch') throw error
      return read()
    })
    return response.status
  }, spaceImg.asset)
  assert.equal(status, 404)

  // 7. Live disable while viewing '/' triggers 401 -> full media IDB wipe.
  await leavePage.goto(base + '/#/shared')
  await waitForEditor(leavePage, 'shared')
  await leavePage.waitForFunction(() => document.querySelector('#scroll img.media-object')?.naturalWidth === 1)
  await owner('disable', { user: leaverId, disabled: true })
  await leavePage.locator('.bl-gate').waitFor()
  await leavePage.waitForFunction(
    async () => {
      const req = (q) =>
        new Promise((resolve, reject) => {
          q.onsuccess = () => resolve(q.result)
          q.onerror = () => reject(q.error)
        })
      const db = await req(indexedDB.open('boundless-media-v1'))
      try {
        const tx = db.transaction(['scopes', 'files', 'parts'])
        const [scopes, files, parts] = await Promise.all([
          req(tx.objectStore('scopes').getAll()),
          req(tx.objectStore('files').count()),
          req(tx.objectStore('parts').count()),
        ])
        return (
          files === 0 &&
          parts === 0 &&
          scopes.every(
            (s) =>
              Array.isArray(s.scope) &&
              s.scope.length === 1 &&
              Number.isSafeInteger(s.access) &&
              !s.generation &&
              !s.total,
          )
        )
      } finally {
        db.close()
      }
    },
    null,
    { polling: 100 },
  )
  await leaveCtx.close()
}
