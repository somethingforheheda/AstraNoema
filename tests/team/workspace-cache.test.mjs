import assert from 'node:assert/strict'
import test from 'node:test'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const origin = 'https://workspace.invalid'
const worker = '/bl-TEST1234.js?bn=media-v1'
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../client/', import.meta.url)),
    contents: `
      export { send, config, bindWorkspace, expire } from './net'
      export { startTeamCache, TeamCache } from './team-cache'
      export { currentGeneration, cachedWorkspaceScopes, retireWorkspaceScope, watchTabSession, workspaceLogin } from './cache-session'
      export { scopeHash } from './asset-policy'
    `,
  },
  define: { __BL_MEDIA_WORKER__: JSON.stringify(worker) },
  format: 'iife', globalName: 'API', bundle: true, write: false,
})
const script = new Script(bundle.outputFiles[0].text + ';API')

// Separate JS contexts share only the origin's storage and service worker.
// Deliver storage events manually to exercise the race before a tab wakes up.
function browser(workerGone = false) {
  const storage = new Map([['boundless-team-session', 'owner|one'], ['bn-media-active', '1']])
  const removed = [], messages = [], changes = [], puts = []
  let full = false, onPut
  function request(result) {
    const req = { result }
    queueMicrotask(() => req.onsuccess())
    return req
  }
  const db = {
    close() {},
    transaction() {
      const queued = []
      let aborted = false
      const tx = {
        abort() { aborted = true },
        objectStore: (name) => ({
          get: (scope) => request({ scope, access: 4, generation: 'lease' }),
          delete: (key) => removed.push([name, structuredClone(key)]),
          clear: () => removed.push([name, '*']),
          put(_, key) {
            const op = {}
            queued.push(key)
            queueMicrotask(() => {
              onPut?.()
              op.onsuccess?.()
            })
            return op
          },
          getAllKeys: () => request([]),
        }),
      }
      setImmediate(() => {
        if (aborted) return tx.onabort?.()
        puts.push(...queued)
        tx.oncomplete?.()
      })
      return tx
    },
  }
  async function tab(id, reply = () => Response.json({ ok: true }), verified = id, timeOrigin = 1, mode) {
    const window = Object.assign(new EventTarget(), { setTimeout })
    const base = id ? '/w/' + id : ''
    const events = []
    const session = new Map()
    for (const name of ['bl:end', 'bl:cache-stop']) window.addEventListener(name, () => events.push(name))
    const api = script.runInNewContext({
      window, crypto, Event, TextEncoder, performance: { timeOrigin }, setTimeout, clearTimeout,
      location: { origin, pathname: base + '/' },
      document: { body: { replaceChildren() {}, append() {} }, createElement: () => ({ append() {} }) },
      navigator: { serviceWorker: { controller: {
        scriptURL: origin + worker,
        postMessage(m) {
          if (workerGone) throw new DOMException('worker replaced', 'InvalidStateError')
          messages.push(m)
        },
      } } },
      sessionStorage: {
        get length() { return session.size },
        key: index => [...session.keys()][index] ?? null,
        getItem: key => session.get(key) ?? null,
        setItem: (key, value) => session.set(key, value),
        removeItem: key => session.delete(key),
      },
      localStorage: {
        get length() { return storage.size },
        key: (index) => [...storage.keys()][index] ?? null,
        getItem: (key) => storage.get(key) ?? null,
        setItem(key, value) {
          if (full) throw new DOMException('full', 'QuotaExceededError')
          storage.set(key, value)
          changes.push(key)
        },
        removeItem(key) { storage.delete(key); changes.push(key) },
      },
      indexedDB: { open: () => request(db) },
      IDBKeyRange: { bound: (lower, upper) => ({ lower, upper }) },
      fetch: reply,
    })
    const login = api.workspaceLogin(id)
    if (mode) await mode
    api.config.actor = { id: 'owner' }
    const started = await api.startTeamCache('owner', (deleted) => {
      if (deleted) api.expire('deleted', false, 'primary')
    }, login)
    if (started !== false) api.bindWorkspace(verified)
    const cache = new api.TeamCache(base, 'owner')
    cache.beginJournal('tab')
    const notify = () => changes.forEach((key) => window.dispatchEvent(Object.assign(new Event('storage'), { key })))
    const signal = type => window.dispatchEvent(Object.assign(new Event(type), { key: 'boundless-team-session' }))
    return { ...api, cache, events, notify, session, signal }
  }
  return { tab, storage, removed, messages, puts, fill() { full = true }, beforeCommit(fn) { onPut = fn } }
}

test('gate and failed-boot tabs discard prior login state even without an editor or IndexedDB', async () => {
  const lookup = 'boundless-team-session'
  let current = 'owner|one'
  const local = new Map()
  const marker = 'bl-edit:' + origin + '|/w/mine|owner'
  const filter = 'boundless:filters:1:["/w/mine","owner","page"]'
  const play = 'play:boundless-view-mine-owner:file'
  const chat = 'bl:last-chat:v1:mine'
  const tab = () => {
    const window = new EventTarget()
    const api = script.runInNewContext({
      window, location: { origin, pathname: '/' }, Event, setTimeout, clearTimeout, crypto,
      localStorage: { getItem: key => key === lookup ? current : null },
      sessionStorage: {
        get length() { return local.size },
        key: n => [...local.keys()][n] ?? null,
        getItem: key => local.get(key) ?? null,
        setItem: (key, value) => local.set(key, value),
        removeItem: key => local.delete(key),
      },
    })
    api.watchTabSession()
    return {
      visit: user => api.startTeamCache(user, () => assert.fail('unexpected login change')),
      event: type => window.dispatchEvent(Object.assign(new Event(type), { key: lookup })),
    }
  }
  for (const signal of ['storage', 'pageshow', 'navigation']) {
    current = 'owner|one'
    local.clear()
    local.set('unrelated', 'keep')
    local.set('boundless:filters:1:["former","db"]', 'obsolete')
    local.set('bl-edit:' + origin + '|/w/other|former', 'obsolete')
    local.set('play:boundless-view-former:file', 'obsolete')
    local.set('bl:last-chat:v1', JSON.stringify(['', 'former', 'stale']))
    local.set(chat, JSON.stringify(['mine', 'owner', 'conversation']))
    for (const key of [marker, filter, play]) local.set(key, 'saved')
    await tab().visit('owner')
    assert.equal(local.has('bl:last-chat:v1'), false)
    assert.equal(JSON.parse(local.get(chat))[2], 'conversation')
    assert.ok(![...local.values()].includes('obsolete'))
    const inactive = tab()
    inactive.event('pageshow')
    for (const key of [marker, filter, play]) assert.equal(local.get(key), 'saved')
    current = 'other|two'
    if (signal === 'navigation') tab()
    else inactive.event(signal)
    assert.deepEqual([...local], [['unrelated', 'keep']])
  }

  // localStorage can remain unchanged across accounts when there is no IDB.
  current = 'owner|one'
  await tab().visit('owner')
  local.set(filter, 'old account')
  await tab().visit('other')
  assert.equal(local.has(filter), false)
  assert.equal(local.get('unrelated'), 'keep')
})

test('another login clears only this tab’s session data before an offline recheck, including a resumed tab', async () => {
  for (const signal of ['storage', 'pageshow']) {
    const { tab, storage, removed, puts } = browser()
    const view = await tab('mine', () => { throw new TypeError('offline') })
    const filter = 'boundless:filters:1:["/w/mine","owner","table"]'
    view.session.set(filter, 'private filter')
    view.session.set('play:boundless-view-mine-owner:file', '9')
    view.session.set('unrelated', 'keep')
    // A delayed event for the same login is harmless.
    view.signal(signal)
    assert.equal(view.session.get(filter), 'private filter')
    assert.ok(view.cache.valid())
    storage.set('boundless-team-session', 'new-user|two')
    view.signal(signal)
    assert.deepEqual([...view.session], [['unrelated', 'keep']])
    assert.deepEqual(view.events, ['bl:cache-stop'])
    assert.equal(await view.cache.journalWrite({ at: 42 }), false)
    assert.deepEqual(puts, [])
    assert.deepEqual(removed, [])
    assert.equal(storage.get('boundless-team-session'), 'new-user|two')
  }
})

test('workspace deletion fences sleeping editors and deletes only the verified document, journal and media ranges', async () => {
  const { tab, storage, removed, messages, puts } = browser()
  const owner = await tab('x'), asleep = await tab('x'), main = await tab(''), neighbour = await tab('xy')
  const mode = Promise.withResolvers()
  const opening = tab('x', undefined, 'x', 1, mode.promise)
  const widget = 'bn-embed-pref:' + origin + '|/w/x|owner'
  const other = 'bn-embed-pref:' + origin + '|/w/xy|owner'
  storage.set(widget, 'current')
  storage.set(other, 'neighbour')
  await owner.send('workspace-delete', { confirm: 'Test' })
  assert.equal(storage.has(widget), false)
  assert.equal(storage.get(other), 'neighbour')
  assert.equal(storage.get('boundless-team-session'), 'owner|one')
  assert.equal(storage.get('bn-media-active'), '1')
  const scope = await owner.scopeHash('x', 'owner')
  const key = origin + '|/w/x|owner'
  const docs = { lower: key + '\0', upper: key + '\0\uffff' }
  const media = { lower: [scope], upper: [scope, []] }
  assert.deepEqual(removed, [
    ['meta', key], ['pages', docs], ['dbs', docs], ['drafts', docs], ['imports', docs],
    ['files', media], ['parts', media], ['scopes', scope], ['scopes', [scope, 'lease']],
  ])
  assert.deepEqual(messages.map(m => [m.type, m.scope, m.lease?.generation]), [['bn-media:cancel', scope, 'lease']])
  assert.equal(await asleep.cache.journalWrite({ at: 1 }), false)
  assert.deepEqual(puts, [])
  assert.deepEqual(asleep.events, [])
  for (const view of [asleep, neighbour, main]) view.notify()
  mode.resolve()
  for (const view of [owner, asleep, await opening]) {
    assert.deepEqual(view.events.sort(), ['bl:cache-stop', 'bl:end'])
    assert.equal(view.cache.valid(), false)
    await assert.rejects(view.send('sync'), { status: 401 })
  }
  for (const view of [neighbour, main]) {
    assert.deepEqual(view.events, [])
    assert.equal(await view.cache.journalWrite({ at: 2 }), true)
  }
  assert.deepEqual(puts, [origin + '|/w/xy|owner\0tab', origin + '|/|owner\0tab'])
  storage.set('boundless-team-session', 'owner|two')
  assert.equal((await tab('x')).cache.valid(), true)
})

test('only verified workspace disappearance ends a remote editor; ordinary API failures keep drafts', async () => {
  for (const [action, status, error, gone] of [
    ['sync', 404, '工作空间不存在', true],
    ['me', 403, '工作空间不存在', true],
    ['commit', 403, '无权编辑', false],
    ['sync', 404, '页面不存在', false],
    ['sync', 503, '工作空间不存在', false],
    ['preview', 404, '工作空间不存在', false],
    ['workspace-delete', 422, '名称不匹配', false],
    ['workspace-delete', 200, '未确认', false],
  ]) {
    const { tab, removed } = browser(gone)
    const editor = await tab('x', () => Response.json({ error }, { status }))
    await assert.rejects(editor.send(action), { status: status === 200 ? 502 : status })
    assert.equal(editor.cache.valid(), !gone)
    assert.equal(removed.some(([name]) => name === 'drafts'), gone)
    assert.equal(removed.some(([name]) => name === 'files'), gone)
    assert.equal(editor.events.includes('bl:end'), gone)
  }
})

test('a child 401 with a live primary ends only the affected tab and leaves local journals recoverable', async () => {
  const { tab, removed } = browser()
  const editor = await tab('x', (path) => path === '/mode.json'
    ? Response.json({ team: true, actor: { id: 'owner' } })
    : Response.json({ error: '请重新登录' }, { status: 401 }))
  const sibling = await tab('x')
  await assert.rejects(editor.send('sync'), { status: 401 })
  assert.equal(editor.cache.valid(), false)
  assert.deepEqual(editor.events, ['bl:cache-stop', 'bl:end'])
  sibling.notify()
  assert.equal(await sibling.cache.journalWrite({ at: 2 }), true)
  assert.deepEqual(removed, [])
})

test('a fresh directory can retire a pending child before its first IDB write, including at localStorage quota', async () => {
  for (const full of [false, true]) {
    const { tab, puts, fill } = browser()
    const old = await tab(''), child = await tab('x')
    const main = await tab('', undefined, '', Date.now() + 1)
    const token = main.currentGeneration(), scope = origin + '|/w/x|owner'
    assert.deepEqual([...old.cachedWorkspaceScopes(token)], [])
    assert.deepEqual([...main.cachedWorkspaceScopes(token)], [scope])
    assert.equal(old.retireWorkspaceScope(scope, token, 1), false)
    assert.equal(main.retireWorkspaceScope(origin + '|/|owner', token), false)
    assert.equal(main.retireWorkspaceScope(origin + '|/w/x|another', token), false)
    assert.equal(main.retireWorkspaceScope(scope, 'owner|old'), false)
    assert.equal(child.cache.valid(), true)
    if (full) fill()
    assert.equal(main.retireWorkspaceScope(scope, token), true)
    assert.equal(await child.cache.journalWrite({ at: 1 }), false)
    assert.deepEqual(puts, [])
    child.notify()
    assert.deepEqual(child.events, ['bl:cache-stop', 'bl:end'])
    assert.equal(main.cache.valid(), true)
  }
})

test('a fresh invitation renews the workspace without reopening the old writer or a stale mode response', async () => {
  const { tab, removed } = browser()
  const delayed = Promise.withResolvers()
  const old = await tab('x', () => delayed.promise), primary = await tab('')
  const deletion = old.send('workspace-delete')
  const mode = Promise.withResolvers()
  const opening = tab('x', undefined, 'x', 1, mode.promise)
  const scope = origin + '|/w/x|owner'
  assert.equal(primary.retireWorkspaceScope(scope, primary.currentGeneration()), true)
  const first = await tab('x'), second = await tab('x')
  mode.resolve()
  delayed.resolve(Response.json({ ok: true }))
  await deletion
  assert.equal((await opening).cache.valid(), false)
  assert.equal(old.cache.valid(), false)
  assert.deepEqual(removed, [])
  for (const view of [first, second]) {
    view.notify()
    assert.equal(await view.cache.journalWrite({ at: 3 }), true)
  }
})

test('a URL alone, a mismatched identity or a delayed response for an old login cannot remove a workspace', async () => {
  const { tab, storage, removed } = browser()
  for (const [id, verified] of [['', ''], ['x', 'other']]) {
    const editor = await tab(id, () => assert.fail('unverified deletion'), verified)
    await assert.rejects(editor.send('workspace-delete'), { status: 409 })
  }
  const wait = Promise.withResolvers()
  const editor = await tab('x', () => wait.promise)
  const deletion = editor.send('workspace-delete')
  storage.set('boundless-team-session', 'owner|new')
  wait.resolve(Response.json({ ok: true }))
  await assert.rejects(deletion, { status: 401 })
  assert.deepEqual(removed, [])
  assert.equal((await tab('x')).cache.valid(), true)
})

test('membership loss fences pending editors before any storage transaction can complete', async () => {
  const { tab } = browser()
  const main = await tab(''), x = await tab('x'), y = await tab('y')
  const list = [{ id: '' }, { id: 'y' }]
  await main.cache.prune(list, () => false, Infinity)
  assert.equal(x.cache.valid(), true)
  const pruning = main.cache.prune(list, () => true, Infinity)
  assert.equal(x.cache.valid(), false)
  assert.equal(y.cache.valid(), true)
  await pruning
  assert.equal(await y.cache.journalWrite({ at: 1 }), true)
})

test('a queued draft cannot recreate the journal after another tab retires its workspace', async () => {
  const { tab, beforeCommit, puts } = browser()
  const main = await tab(''), child = await tab('x')
  beforeCommit(() => main.retireWorkspaceScope(origin + '|/w/x|owner', main.currentGeneration()))
  assert.equal(await child.cache.journalWrite({ at: 1 }), false)
  assert.deepEqual(puts, [])
  beforeCommit(null)
  assert.equal(await main.cache.journalWrite({ at: 2 }), true)
  assert.deepEqual(puts, [origin + '|/|owner\0tab'])
})

test('only the acknowledged deletion returns after the same workspace has already closed', async () => {
  for (const scenario of ['confirmed', 'wrong reply', 'sign out', 'different login', 'sync', 'actor', 'cancelled']) {
    const { tab, storage, removed } = browser()
    const delayed = Promise.withResolvers()
    const controller = new AbortController()
    const child = await tab('x', () => delayed.promise)
    const primary = await tab('')
    const request = child.send(scenario === 'sync' ? 'sync' : 'workspace-delete', {}, '/api/team', controller.signal)
    if (scenario === 'sign out') child.expire('已退出', false)
    else {
      await primary.cache.prune([{ id: '' }], () => true, Infinity)
      child.notify()
    }
    if (scenario === 'actor') child.config.actor = { id: 'other' }
    if (scenario === 'different login') storage.set('boundless-team-session', 'owner|next')
    if (scenario === 'cancelled') controller.abort()
    const previous = removed.length
    delayed.resolve(Response.json({ ok: scenario !== 'wrong reply' }))
    if (scenario === 'confirmed') assert.equal((await request).ok, true)
    else if (scenario === 'cancelled') await assert.rejects(request, { name: 'AbortError' })
    else await assert.rejects(request, { status: scenario === 'wrong reply' ? 502 : 401 })
    assert.equal(removed.length, previous)
    assert.equal(child.events.filter((e) => e === 'bl:end').length, 1)
    await assert.rejects(child.send('workspace-delete'), { status: scenario === 'actor' ? 409 : 401 })
  }
})

test('only urgent edits are mirrored and a finished IDB write retires only its own snapshot', async () => {
  const { tab, storage, fill } = browser()
  const { cache } = await tab('x')
  const key = 'bl-draft:' + origin + '|/w/x|owner\0tab'
  const ordinary = cache.journalWrite({ at: 1 })
  assert.equal(storage.has(key), false)
  assert.equal(await ordinary, true)
  const first = cache.journalWrite({ at: 2, delta: 'old' }, undefined, true)
  const next = cache.journalWrite({ at: 2, delta: 'new' }, undefined, true)
  assert.equal(JSON.parse(storage.get(key)).delta, 'new')
  assert.equal(await first, true)
  assert.equal(JSON.parse(storage.get(key)).delta, 'new')
  assert.equal(await next, true)
  assert.equal(storage.has(key), false)
  fill()
  assert.equal(await cache.journalWrite({ at: 3 }, undefined, true), true)
  assert.equal(storage.has(key), false)
})

test('retiring a workspace clears its unload copy even before IDB opens or commits', async () => {
  const { tab, storage } = browser()
  const child = await tab('x'), main = await tab('')
  const scope = origin + '|/w/x|owner'
  const key = 'bl-draft:' + scope + '\0tab'
  const writing = child.cache.journalWrite({ at: 2 }, undefined, true)
  assert.equal(storage.has(key), true)
  assert.equal(main.retireWorkspaceScope(scope, main.currentGeneration()), true)
  assert.equal(storage.has(key), false)
  await writing
  assert.equal(await child.cache.journalWrite({ at: 3 }, undefined, true), false)
  assert.equal(storage.has(key), false)
})
