import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { MiB, maxBytes, maxSpaces, overview, readStorageAudit, fromMiB, sameQuota } from '../../client/site-data.ts'
import { homeVisit, siteHome, inviteTarget } from '../../client/site-route.ts'

const quota = { storageBytes: 500 * MiB, fileBytes: 100 * MiB, workspaceLimit: 3 }
const usage = { workspaces: 2, usedBytes: 888, partialBytes: 55 }
const demo = {
  registration: 'open', defaults: quota,
  stats: { users: 1, active: 1, banned: 0, ...usage },
  total: 1, offset: 0, limit: 25,
  users: [{ id: 'sample', username: 'sample', name: 'Sample', created: 1, registered: true, siteAdmin: false,
    banned: false, customQuota: false, quota, ...usage }],
}

test('site administration projects only account, quota and usage fields', () => {
  const copy = structuredClone(demo)
  copy.users[0].titles = ['synthetic private note']
  copy.users[0].quota.unrelated = true
  copy.defaults.unrelated = true
  copy.stats.content = {}
  copy.secret = 'never copied'
  const result = overview(copy)
  assert.deepEqual(result, demo)
  copy.defaults.storageBytes = 0
  assert.equal(result.defaults.storageBytes, 500 * MiB)
})

test('malformed rows, counters and quotas never enable an account or grant unlimited usage', () => {
  for (const damage of [
    d => { delete d.users[0].banned },
    d => { d.users[0].siteAdmin = 1 },
    d => { d.users[0].quota.fileBytes = -1 },
    d => { d.users.push(d.users[0]) },
    d => { d.limit = 0 },
    d => { d.stats.users = NaN },
    d => { d.users[0].partialBytes = null },
    d => { d.registration = 'all' },
    d => { d.defaults.storageBytes = maxBytes + 1 },
    d => { d.defaults.workspaceLimit = maxSpaces + 1 },
  ]) {
    const copy = structuredClone(demo)
    damage(copy)
    assert.throws(() => overview(copy))
  }
  const upgraded = structuredClone(demo)
  upgraded.users[0].quota = { storageBytes: 0, fileBytes: 0, workspaceLimit: 0 }
  assert.ok(sameQuota(overview(upgraded).users[0].quota, upgraded.users[0].quota))
})

test('MiB controls preserve precise byte quotas and distinguish 0 from invalid input', () => {
  for (const n of [0, 1, 1234567, 500 * MiB, maxBytes - 1, maxBytes]) assert.equal(fromMiB(n / MiB), n)
  for (const n of [NaN, -1, Infinity, 0.1 / MiB, maxBytes / MiB + 1]) assert.throws(() => fromMiB(n))
})

test('only canonical workspace destinations are accepted and explicit routes take precedence', () => {
  assert.ok(siteHome('/w/my-space_1/'))
  for (const candidate of [true, '/', '//other.invalid', '/w/a/#join=other', '/w/a/../', '/w/a%2fb/', '/s/code/'])
    assert.equal(siteHome(candidate), false)
  assert.ok(homeVisit('') && homeVisit('#/') && homeVisit('#register'))
  for (const route of ['#join=demo', '#/page', '#/page?from=share', '#oauth=demo']) assert.equal(homeVisit(route), false)
  assert.ok(inviteTarget('/#/page', ''))
  assert.ok(inviteTarget('/w/guest/#/page', 'guest'))
  assert.ok(inviteTarget('/w/guest/', 'guest'))
  for (const candidate of ['/w/other/', '/w/guest/#join=other', '/#/page', '//other.invalid'])
    assert.equal(inviteTarget(candidate, 'guest'), false)
})

const net = (await build({
  entryPoints: ['client/net.ts'], bundle: true, write: false, format: 'esm',
})).outputFiles[0].text
let n = 0
const load = (pathname, hash = '') => {
  const script = 'const localStorage = {getItem: () => null}; const location = ' + JSON.stringify({ pathname, hash }) + ';' + net
  return import('data:text/javascript;base64,' + Buffer.from(script).toString('base64') + '#' + n++)
}

test('public sessions cannot issue site actions and a site-only identity is not a sign-out', async (t) => {
  const api = await load('/w/example/s/share/')
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  for (const action of ['challenge', 'register', 'admin-overview', 'accept'])
    await assert.rejects(api.send(action, {}, '/api/site'), { status: 403 })
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(api.isLoginScreen({ team: true, ready: true }), true)
  assert.equal(api.isLoginScreen({ team: true, ready: true, siteActor: { id: 'site' } }), false)
})

test('site invitation signs in at root without forwarding the invitation, accepted only with site identity', async (t) => {
  const api = await load('/w/example/', '#join=demo')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    requests.push({ path, data: JSON.parse(init.body), actor: init.headers['X-Actor'] })
    return Response.json({ ok: true })
  })
  api.config.registration = 'invite'
  await api.send('login', { username: 'synthetic' })
  api.config.siteActor = { id: 'site' }
  await api.send('accept', { workspace: 'example', invite: 'demo' }, '/api/site')
  assert.deepEqual(requests, [
    { path: '/api/team', data: { username: 'synthetic', action: 'login' }, actor: undefined },
    { path: '/api/site', data: { workspace: 'example', invite: 'demo', action: 'accept' }, actor: 'site' },
  ])
  const child = await load('/w/example/')
  child.config.registration = 'open'
  await child.send('login')
  assert.equal(requests.at(-1).path, '/w/example/api/team')
})

test('a delayed administration read cannot cross an account replacement', async (t) => {
  const api = await load('/')
  let resolve
  t.mock.method(globalThis, 'fetch', async () => new Promise(done => { resolve = done }))
  api.config.actor = { id: 'first' }
  const pending = api.send('admin-overview', {}, '/api/site')
  api.config.actor = { id: 'other' }
  resolve(Response.json(demo))
  await assert.rejects(pending, { status: 401 })
})

test('storage audit reconciles quota bytes without duplicating shared files or forwarding private fields', () => {
  const data = {
    workspaces: 2, incompleteWorkspaces: 0, storageBytes: 500 * MiB, usedBytes: 100, partialBytes: 10,
    currentBytes: 60, trashBytes: 10, historyBytes: 25, unverifiedBytes: 5,
    shared: { currentTrashBytes: 4, currentHistoryBytes: 30, trashHistoryBytes: 10, sameCategoryBytes: 1, allBytes: 25 },
  }
  assert.deepEqual(readStorageAudit({ ...data, paths: ['not projected'], shared: { ...data.shared, owner: 'hidden' } }), data)
  for (const corrupt of [
    d => { delete d.shared },
    d => { d.partialBytes = -1 },
    d => { d.usedBytes += 10 },
    d => { d.incompleteWorkspaces = 3 },
    d => { d.currentBytes = null },
    d => { d.shared.allBytes = 30 },
    d => { d.shared.trashHistoryBytes = 11 },
    d => { d.shared.sameCategoryBytes = 27 },
    d => { d.partialBytes = Number.MAX_SAFE_INTEGER },
  ]) {
    const sample = structuredClone(data)
    corrupt(sample)
    assert.throws(() => readStorageAudit(sample))
  }
})
