import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
    contents: `
      export { team } from './client/team'
      export { config, send, expire } from './client/net'
      export { S, attachTeam } from './public/state.js'
    `,
  },
  format: 'iife', globalName: 'API', bundle: true, write: false, loader: { '.css': 'empty' },
})

function fixture() {
  const requests = [], visits = [], clears = [], gates = []
  const sync = Promise.withResolvers(), logout = Promise.withResolvers(), opening = Promise.withResolvers()
  let token = 'owner|first', closes = 0
  const globals = {
    crypto, queueMicrotask, structuredClone, AbortController, DOMException, Event, setTimeout, clearTimeout, URL,
    TextEncoder, TextDecoder,
    localStorage: {
      getItem(key) { return key === 'boundless-team-session' ? token : null },
      setItem(key, value) { if (key === 'boundless-team-session') token = value },
    },
    location: { pathname: '/w/main/', replace: path => visits.push(path) },
    async fetch(path, init) {
      const { action } = JSON.parse(init.body)
      requests.push(action)
      assert.equal(path, '/w/main/api/team')
      return action === 'sync' ? sync.promise : logout.promise
    },
    indexedDB: {
      open() {
        const req = {
          result: {
            transaction() {
              const tx = { objectStore: name => ({ clear: () => clears.push(name) }) }
              queueMicrotask(() => tx.oncomplete())
              return tx
            },
          },
        }
        opening.resolve(() => req.onsuccess())
        return req
      },
    },
  }
  const { config, send, expire, team, attachTeam, S } = runInNewContext(bundle.outputFiles[0].text + '\nAPI', globals)
  globals.document = {
    createElement: () => ({ append() {} }),
    body: { replaceChildren() {}, append(el) { gates.push(el.className) } },
  }
  globals.window = Object.assign(new EventTarget(), { setTimeout })
  globals.window.addEventListener('bl:end', () => { team.ended = true }, { once: true })
  config.actor = { id: 'owner' }
  team.info = { user: { id: 'owner' }, workspace: { id: 'main' } }
  team.socket = { close() { closes++ } }
  attachTeam(team)
  S.status = 'saved'
  return {
    team, config, S, send, expire, attachTeam, requests, visits, clears, gates, sync, logout, opening,
    closes: () => closes, token: () => token, switchCache(value) { token = value },
  }
}

const unauthorized = () => Response.json({ error: '请先登录' }, { status: 401 })

test('an acknowledged logout still redirects when a concurrent sync returns 401 during cache rotation', async () => {
  const f = fixture()
  const sync = f.send('sync')
  const exit = f.team.logout()
  f.logout.resolve(Response.json({}))
  const complete = await f.opening.promise
  f.sync.resolve(unauthorized())
  await assert.rejects(sync, { status: 401 })
  assert.deepEqual(f.visits, [])
  complete()
  await exit
  assert.equal(f.team.ended, true)
  assert.equal(f.closes(), 1)
  assert.deepEqual(f.requests, ['sync', 'logout'])
  assert.deepEqual(f.gates, [])
  assert.deepEqual(f.visits, ['/'])
  assert.deepEqual(f.clears, ['meta', 'pages', 'dbs', 'drafts'])
})

test('a pending logout cannot clear or navigate a replacement session, even for the same login ID', async () => {
  for (const id of ['owner', 'another']) {
    const f = fixture()
    const exit = f.team.logout()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.requests, ['logout'])
    f.config.actor = { id }
    f.switchCache('replacement')
    f.logout.resolve(Response.json({}))
    await assert.rejects(exit, { status: 401 })
    assert.equal(f.team.ended, false)
    assert.deepEqual(f.visits, [])
    assert.deepEqual(f.gates, [])
    assert.deepEqual(f.clears, [])
    assert.equal(f.token(), 'replacement')
  }
})

test('a newly mounted account remains usable while the previous cache is closing', async () => {
  const f = fixture()
  const exit = f.team.logout()
  f.logout.resolve(Response.json({}))
  const complete = await f.opening.promise
  f.config.actor = { id: 'next' }
  f.switchCache('next|active')
  complete()
  await assert.rejects(exit, { status: 401 })
  assert.deepEqual(f.visits, [])
  assert.deepEqual(f.gates, [])
  assert.equal(f.token(), 'next|active')
  assert.deepEqual(f.clears, [])
  f.sync.resolve(Response.json({ ok: true }))
  assert.equal((await f.send('sync')).ok, true)
})

test('failed logout, pending uploads and ordinary revocation retain their original behavior', async () => {
  for (const status of [403, 500]) {
    const f = fixture()
    f.logout.resolve(Response.json({ error: 'failure' }, { status }))
    await assert.rejects(f.team.logout(), { status, message: 'failure' })
    assert.equal(f.team.ended, false)
    assert.deepEqual(f.visits, [])
    assert.deepEqual(f.gates, [])
    assert.equal(f.token(), 'owner|first')
  }
  const uploading = fixture()
  uploading.S.uploads = 1
  await assert.rejects(uploading.team.logout(), /附件上传|attachments/)
  assert.deepEqual(uploading.requests, [])
  const revoked = fixture()
  revoked.sync.resolve(unauthorized())
  await assert.rejects(revoked.send('sync'), { status: 401, message: '请先登录' })
  const complete = await revoked.opening.promise
  complete()
  assert.equal(revoked.team.ended, true)
  assert.deepEqual(revoked.gates, ['bl-gate'])
  assert.deepEqual(revoked.visits, [])
})

test('late cleanup cannot navigate a remounted workspace or erase its cache', async () => {
  const f = fixture()
  const exit = f.team.logout()
  f.logout.resolve(Response.json({}))
  const complete = await f.opening.promise
  const next = { info: { user: { id: 'owner' }, workspace: { id: 'other' } }, ended: false }
  f.attachTeam(next)
  f.switchCache('owner|other')
  complete()
  await exit
  assert.equal(next.ended, false)
  assert.deepEqual(f.visits, [])
  assert.deepEqual(f.clears, [])
  assert.equal(f.token(), 'owner|other')
})

test('a rejected logout or invalid success body never becomes a successful sign-out', async () => {
  const f = fixture()
  f.logout.resolve(unauthorized())
  await assert.rejects(f.team.logout(), { status: 401, message: '请先登录' })
  const complete = await f.opening.promise
  complete()
  assert.deepEqual(f.gates, ['bl-gate'])
  assert.deepEqual(f.visits, [])
  const invalid = fixture()
  invalid.logout.resolve(new Response('{'))
  await assert.rejects(invalid.team.logout(), { name: 'SyntaxError' })
  assert.equal(invalid.team.ended, false)
  assert.deepEqual(invalid.visits, [])
  assert.equal(invalid.token(), 'owner|first')
})

test('a workspace mounted before a delayed logout reply keeps its login and cache', async () => {
  const f = fixture()
  const exit = f.team.logout()
  await new Promise(resolve => setImmediate(resolve))
  const next = { info: { user: { id: 'owner' }, workspace: { id: 'new' } }, ended: false }
  f.attachTeam(next)
  f.switchCache('owner|new')
  f.logout.resolve(Response.json({}))
  await exit
  f.sync.resolve(Response.json({ ok: true }))
  assert.equal((await f.send('sync')).ok, true)
  assert.equal(f.token(), 'owner|new')
  assert.equal(next.ended, false)
  assert.deepEqual(f.visits, [])
})

test('only a matching 401 during logout JSON decoding joins the pending cache cleanup', async () => {
  for (const switched of [true, false]) {
    const f = fixture()
    const reading = Promise.withResolvers(), body = Promise.withResolvers()
    const sync = switched ? null : f.send('sync')
    const exit = f.team.logout()
    const reply = Response.json({})
    reply.json = () => { reading.resolve(); return body.promise }
    f.logout.resolve(reply)
    await reading.promise
    if (switched) {
      f.expire('已切换', false)
      body.resolve({})
      await assert.rejects(exit, { status: 401 })
      assert.deepEqual(f.visits, [])
      assert.equal(f.token(), 'owner|first')
    } else {
      f.sync.resolve(unauthorized())
      await assert.rejects(sync, { status: 401 })
      const complete = await f.opening.promise
      body.resolve({})
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(f.visits, [])
      complete()
      await exit
      assert.deepEqual(f.visits, ['/'])
      assert.deepEqual(f.clears, ['meta', 'pages', 'dbs', 'drafts'])
    }
  }
})
