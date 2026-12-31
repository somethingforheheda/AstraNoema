import test from 'node:test'
import './chat-behavior.test.ts'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { ChatDrafts, canRestoreTurn, restoreDraftParts } from '../../client/chat-drafts.ts'
import { openingFocus } from '../../client/chat-view.ts'

// One module graph for the real editor state, source permissions and session.
// The transport below is local. No external model or persisted data is used.
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true })
const app = await build({
  stdin: {
    contents: `export { S } from './public/state.js'
      export { ChatApproval, ChatSession } from './client/chat-session.ts'
      export { ChatSources } from './client/chat-sources.ts'
      export { prepareRequest, SourceChanged } from './client/chat-requests.ts'`,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'esm',
})
const { S, ChatApproval, ChatSession, ChatSources, prepareRequest, SourceChanged } = await import(
  'data:text/javascript;base64,' + Buffer.from(app.outputFiles[0].contents).toString('base64')
)
const model = { provider: 'local', model: 'example', reasoningEffort: 'high' }
const ref = { id: 'b', name: 'Beta' }

function fixture(options = {}, selection) {
  const page = (id, title, parent) => ({
    id, title, parent, blocks: [{ id: id + '1', type: 'text', html: 'fixture' }],
  })
  const pages = {
    a: page('a', 'Alpha'), b: page('b', 'Beta'), child: page('child', 'Nested', 'a'),
    record: { ...page('record', 'Row', 'a'), db: 'table' },
  }
  pages.a.blocks.push({ type: 'database', id: 'a2', db: 'table' })
  const info = { user: { id: 'demo' }, workspace: { id: 'w1' }, aiBlocked: {}, dbRoles: { table: 5 }, canCreate: true }
  S.team = { info, role: p => p.role ?? 5, canEdit: p => !p.locked && (p.role ?? 5) >= 3 }
  S.pageId = 'a'
  S.doc = { pages, dbs: { table: { id: 'table', page: 'a', order: ['record'] } } }
  const state = { full: false, agent: '', selected: null, mounted: true, current: true }
  S.blockSelection = () => state.selected
  const sources = new ChatSources(options, selection, {
    full: () => state.full, agent: () => state.agent, grant: () => state.grant, currentSelection: () => state.current,
  })
  const store = new ChatDrafts()
  const session = (id = '', restore = false) => new ChatSession(store, id, restore, () => state.mounted)
  const input = {
    task: '询问 @Beta', parts: ['询问 ', { ...ref }], skill: '', quickTask: '',
    files: { text: [], images: [] }, stream: true, runId: 'first-run', chat: '',
    prompt: () => input.parts, model: () => model, policy: () => sources.readOnly() ? 'readonly' : 'ask',
  }
  const prepare = () => prepareRequest(sources, input)
  return { state, pages, info, input, sources, prepare, session, store }
}

const unexpected = () => assert.fail('unexpected transport request')
function transport(overrides = {}) {
  return { flush: async () => {}, receipt: unexpected, stream: unexpected, ...overrides }
}
function display(events = []) {
  return () => ({
    paint: (s, fresh) => events.push(['text', s, fresh]),
    step: (s, event) => events.push(['step', s, event]),
    dispose: () => events.push(['disposed']),
  })
}

test('failed forget restores the original audience and mode, but never undoes a later choice', async () => {
  const approval = new ChatApproval()
  approval.allow('a', 'shared')
  const policy = () => approval.policy(false, '', 'a')
  assert.equal(policy(), 'page')
  assert.equal(approval.policy(false, 'agent', 'a'), 'ask')
  assert.equal(approval.policy(true, '', 'a'), 'readonly')
  const gate = Promise.withResolvers()
  const pending = approval.choose('readonly', 'a', () => gate.promise)
  assert.equal(policy(), 'readonly')
  assert.equal(approval.audience('a'), undefined)
  gate.reject(Error('offline'))
  await assert.rejects(pending, /offline/)
  assert.equal(approval.audience('a'), 'shared')
  assert.equal(policy(), 'page')
  const later = Promise.withResolvers()
  const stale = approval.choose('ask', 'a', () => later.promise)
  await approval.choose('readonly', 'a', unexpected)
  later.reject(Error('late'))
  assert.equal(await stale, false)
  assert.equal(policy(), 'readonly')
  assert.equal(approval.audience('a'), undefined)
})

test('voice appends once to the same editable prompt and cannot arrive after another turn', () => {
  const { session, state } = fixture()
  const active = session()
  const field = new EventTarget()
  const text = []
  field.appendText = value => text.push(value)
  field.addEventListener('input', () => text.push('input'))
  const write = active.transcription(field)
  write('')
  write('ok')
  field.disabled = true
  write('disabled')
  field.disabled = false
  state.mounted = false
  write('leaving pane')
  state.mounted = true
  const run = active.begin()
  write('busy')
  assert.equal(active.begin(), undefined)
  run.finish()
  write('late')
  active.close()
  active.transcription(field)('closed')
  assert.deepEqual(text, ['ok', 'input'])
})

test('history and settings must both belong to the live pane before a reserved draft is consumed', async () => {
  for (const invalidate of [
    (f, chat) => chat.close(),
    f => { f.info.workspace.id = 'other' },
    f => { f.info.user.id = 'other' },
    () => { S.team = { ...S.team } },
    () => { S.team.ended = true },
    f => { f.state.mounted = false },
  ]) {
    const f = fixture()
    const chat = f.session('history')
    const key = chat.owner.key('history')
    const draft = { parts: ['keep'], files: [] }
    f.store.put(key, draft)
    const settings = Promise.withResolvers()
    const opening = chat.open(async id => {
      assert.equal(id, 'history')
      return { messages: [{ role: 'assistant', text: 'old', readonly: true, transientReadOnly: true }] }
    }, settings.promise)
    await Promise.resolve()
    assert.equal(chat.editable, false)
    assert.equal(chat.approval.readonly, false)
    invalidate(f, chat)
    settings.resolve(true)
    assert.equal(await opening, undefined)
    assert.equal(chat.begin(), undefined)
    assert.equal(f.store.peek(key), draft)
  }
  const f = fixture()
  const chat = f.session('old')
  const gate = Promise.withResolvers()
  const open = chat.open(() => gate.promise, Promise.resolve(true))
  chat.close()
  assert.ok(chat.signal.aborted)
  gate.resolve({ messages: [], pageConsent: { a: 'private' } })
  assert.equal(await open, undefined)
  assert.equal(chat.approval.audience('a'), undefined)
  assert.equal(chat.locator, '')
})

test('opening waits preserve an intervening keyboard, pointer, modal, navigation or tab focus action', () => {
  const pane = new EventTarget()
  const doc = pane.ownerDocument = new EventTarget()
  const win = doc.defaultView = new EventTarget()
  for (const [target, name] of [
    [doc, 'focusin'], [doc, 'pointerdown'], [doc, 'input'], [doc, 'keydown'], [doc, 'click'],
    [doc, 'visibilitychange'], [win, 'blur'], [win, 'bl:end'], [pane, 'bl:page-change'], [pane, 'bl:closing'],
  ]) {
    const done = openingFocus(pane)
    target.dispatchEvent(new Event(name))
    assert.equal(done(), false, name)
  }
  const passive = openingFocus(pane)
  assert.equal(passive(), true)
  doc.dispatchEvent(new Event('input'))
  assert.equal(passive(), true, 'listeners detached after opening')
})

test('selection, picked references, files and the original model survive a draft swap, without consent', async () => {
  const excerpt = { page: 'a', text: 'first', blocks: ['a1'] }
  const f = fixture({}, excerpt)
  const blank = f.session()
  const file = new File(['payload'], 'sample.txt')
  const parts = ['hello ', { ...ref }]
  const draft = {
    ...f.sources.snapshot(), parts, files: [{ file, text: 'payload' }],
    quickTask: '', skill: '', agent: '', readonly: true,
  }
  assert.ok(blank.drafts.park('', draft, () => ({ ...model, secret: 'omit' })))
  parts[1].name = 'later title'
  excerpt.text = 'later edit'
  const waiting = f.session('', true)
  assert.deepEqual(await waiting.open(unexpected, Promise.resolve(false)), { kind: 'retry' })
  assert.equal(waiting.ready, false)
  waiting.close()
  const restored = f.session('', true)
  assert.equal((await restored.open(unexpected, Promise.resolve(true))).kind, 'ready')
  restored.drafts.restore('', saved => {
    assert.equal(saved.files[0].file, file)
    assert.equal(saved.ctx.text, 'first')
    assert.deepEqual(saved.model, model)
    assert.deepEqual(saved.parts, ['hello ', ref])
    assert.equal(f.sources.restore(saved), true)
    f.info.aiBlocked.b = true
    assert.equal(f.sources.restore(saved), false)
    assert.equal(f.sources.ctx, undefined)
    assert.equal(f.sources.scope, 'off')
    assert.deepEqual(restoreDraftParts(saved.parts, unexpected, true).parts, ['hello '])
  })
  assert.equal(restored.drafts.hasBlank, false)
  assert.equal(restored.approval.audience('a'), undefined)
})

test('retry refreshes references by ID, while obsolete mentions and literal @ text stay inert', () => {
  const parts = ['@Beta ', ref]
  assert.deepEqual(restoreDraftParts(parts, id => id === 'b' ? 'renamed' : undefined),
    { parts: ['@Beta ', { id: 'b', name: 'renamed' }], removed: false })
  assert.deepEqual(restoreDraftParts(parts, () => undefined), { parts: ['@Beta ', '@Beta'], removed: true })
  assert.equal(canRestoreTurn(1, 1, ' \n', 0), true)
  assert.equal(canRestoreTurn(1, 2, '', 0), false)
  assert.equal(canRestoreTurn(1, 1, 'new', 0), false)
  assert.equal(canRestoreTurn(1, 1, '', 1), false)
})

test('text context stays narrow on full screen, revalidates on flush and respects explicit scope changes', () => {
  const { sources, state, pages, info, prepare, input } = fixture()
  const excerpt = { page: 'a', blocks: ['a1'], text: '春🐱', html: ['早春🐱晚'], types: ['text'], offset: 1 }
  input.task = '解释选中文字'
  input.parts = [input.task]
  input.files.text = ['附件']
  assert.ok(sources.textChanged(excerpt))
  assert.equal(sources.consentTarget, '')
  const turn = prepare()
  assert.deepEqual(turn.request.textSelection, { blockId: 'a1', start: 1, end: 3 })
  assert.equal(turn.request.selected, '春🐱\n附件')
  assert.equal(turn.request.originPage, 'a')
  assert.deepEqual(turn.request.pages, [])
  assert.deepEqual(turn.request.dbs, [])
  assert.equal(turn.request.wholePage, undefined)
  assert.equal(turn.request.blockIds, undefined)
  assert.ok(!JSON.stringify(turn.request).includes('早春'))
  assert.deepEqual(sources.schedule(input.task, input.parts, false).pages, [])
  sources.move(true, false)
  state.full = true
  turn.validate()
  assert.equal(sources.textChanged({ ...excerpt, offset: 2 }), false)
  assert.equal(prepare().request.wholePage, undefined)
  state.full = false
  sources.move(false, false)
  state.current = false
  assert.throws(turn.validate, SourceChanged)
  assert.throws(prepare, /选区已不可用/)
  state.current = true
  sources.textChanged({ ...excerpt, offset: 2 })
  assert.throws(turn.validate, SourceChanged)
  info.aiBlocked.a = true
  assert.throws(prepare, /选区已不可用/)
  info.aiBlocked.a = false
  sources.choose('page', pages.a)
  assert.equal(sources.ctx, undefined)
  assert.equal(sources.textChanged(excerpt), false)
  assert.equal(prepare().request.wholePage, 'a')
  sources.choose('off')
  assert.equal(sources.textChanged(excerpt), false)
  assert.equal(prepare().request.originPage, undefined)
})

test('block picks, navigation and fixed agent sources do not inherit a live text selection', () => {
  const { sources, state, input, prepare } = fixture()
  const excerpt = { page: 'a', blocks: ['a1'], text: 'fi', html: ['fixture'], types: ['text'], offset: 0 }
  input.task = '分析'
  input.parts = [input.task]
  assert.ok(sources.textChanged(excerpt))
  state.selected = { page: 'a', ids: ['a1'] }
  assert.ok(sources.selectionChanged())
  assert.equal(sources.ctx, undefined)
  assert.deepEqual(prepare().request.blockIds, ['a1'])
  state.selected = null
  sources.textChanged(excerpt)
  S.pageId = 'b'
  sources.pageChanged()
  assert.equal(sources.ctx, undefined)
  assert.equal(prepare().request.selected, '')
  assert.equal(sources.textChanged(excerpt), false)
  S.pageId = 'a'
  sources.textChanged(excerpt)
  state.agent = 'fixed'
  state.grant = { fixed: true, pages: ['b'] }
  sources.loadAgent(state.grant)
  assert.equal(sources.textChanged(excerpt), false)
  assert.equal(sources.ctx, undefined)
  assert.deepEqual(prepare().request.pages, ['b'])
})

test('a block range and a picker-issued mention define a narrow request in every pane mode', () => {
  const { state, sources, prepare, input } = fixture()
  state.selected = { page: 'a', ids: ['a1'] }
  input.files = { text: ['文件 sample.txt\nfixture'], images: ['data:image/png;base64,AA=='] }
  sources.move(true, false)
  state.full = true
  state.selected = null
  const turn = prepare()
  assert.deepEqual(JSON.parse(JSON.stringify(turn.request)), {
    ...model, mode: 'agent', approval: 'ask', prompt: '询问 @Beta', skill: '',
    selected: '文件 sample.txt\nfixture', images: input.files.images, agentStream: true, runId: 'first-run',
    pages: ['a', 'b'], blockIds: ['a1'], wholePage: 'a', dbs: [], explicitDbs: [], search: false, remember: true,
  })
  assert.equal(turn.origin.page, 'a')
  sources.preserveWhileVisiting(() => {
    sources.move(false, true)
    state.full = false
    S.pageId = 'b'
  }, () => true)
  turn.validate()
  assert.deepEqual(prepare().request.blockIds, ['a1'])
  assert.equal(sources.schedule(input.task, input.parts, false).partialSource, true)
  assert.deepEqual(sources.schedule(input.task, input.parts, false).pages, ['b'])
  S.doc.pages.a.blocks.shift()
  assert.throws(prepare, /尚未选中区块/)
})

test('whole pages expand, layout and fixed grants do not, and search is transiently read only', () => {
  const { sources, prepare, state, input } = fixture()
  assert.deepEqual(prepare().request.pages, ['a', 'b', 'child'])
  assert.deepEqual(prepare().request.dbs, ['table'])
  assert.deepEqual(prepare().request.explicitDbs, [])
  sources.attach('a', true)
  assert.equal(prepare().request.layoutOnly, true)
  assert.deepEqual(prepare().request.pages, ['a', 'b'])
  sources.search = true
  assert.equal(prepare().request.wholePage, undefined)
  assert.equal(prepare().request.approval, 'readonly')
  assert.equal(prepare().request.transientReadOnly, true)
  sources.search = false
  state.agent = 'helper'
  state.grant = { fixed: true, pages: ['a'], dbs: ['table'] }
  sources.loadAgent(state.grant)
  assert.throws(prepare, /授权范围/)
  input.parts = ['plain @Beta']
  const request = prepare().request
  assert.deepEqual(request.pages, ['a'])
  assert.deepEqual(request.explicitDbs, ['table'])
  assert.equal(sources.availableById('record'), true)
  assert.equal(request.agent, 'helper')
  input.quickTask = 'research'
  assert.equal(prepare().request.research, true)
  assert.equal(prepare().request.approval, 'readonly')
  state.grant = undefined
  assert.throws(prepare, /不可用|已停用/)
})

test('blocked explicit sources never fall back to the editing page and read-only selections retain their origin', () => {
  const { prepare, sources, input } = fixture({ pages: ['gone'], wholePage: 'gone', dbs: ['gone'] })
  input.parts = ['literal @Beta']
  assert.equal(sources.removed, true)
  assert.deepEqual(prepare().request.pages, [])
  assert.deepEqual(prepare().request.dbs, [])
  assert.equal(prepare().request.wholePage, undefined)
  sources.search = true
  assert.equal(prepare(), undefined)
  const excerpt = fixture({}, { page: 'a', text: 'selected' })
  excerpt.pages.a.role = 1
  const turn = excerpt.prepare()
  assert.equal(turn.request.approval, 'readonly')
  assert.equal(turn.request.selected, 'selected')
  assert.equal(turn.request.originPage, 'a')
  assert.equal(turn.request.wholePage, undefined)
  assert.deepEqual(turn.request.pages, ['b'])
  excerpt.input.files.text = ['x'.repeat(180000)]
  assert.throws(excerpt.prepare, /18 万字/)
})

test('flush rechecks live permissions, attachment IDs and immutable selections before detaching the draft', async () => {
  for (const [name, change] of [
    ['target', f => { S.pageId = 'b' }],
    ['block', f => { f.state.selected.ids[0] = 'a2' }],
    ['mention', f => { f.input.parts[1].id = 'child' }],
    ['rename', f => { f.input.parts[1].name = 'another title' }],
    ['write', f => { f.pages.a.role = 1 }],
    ['read', f => { f.pages.b.role = 0 }],
    ['retired', f => { f.pages.b.trash = true }],
  ]) {
    const f = fixture()
    f.state.selected = { page: 'a', ids: ['a1'] }
    const run = f.session().begin()
    const prepared = f.prepare()
    const pending = run.send(prepared, transport({ flush: async () => change(f) }), unexpected)
    await assert.rejects(pending, SourceChanged, name)
    run.finish()
  }
  const excerpt = fixture({}, { page: 'a', text: 'original' })
  const prepared = excerpt.prepare()
  excerpt.state.current = false
  assert.throws(() => prepared.validate(), SourceChanged)
  for (const revoke of [
    f => { f.info.aiBlocked.a = true },
    f => { f.info.dbRoles.table = 0 },
    f => { f.state.grant.dbs = [] },
    f => { f.state.grant = undefined },
  ]) {
    const f = fixture({ dbs: ['table'] })
    f.state.agent = 'fixed'
    f.state.grant = { fixed: true, pages: ['b'], dbs: ['table'] }
    const prepared = f.prepare()
    revoke(f)
    assert.throws(() => prepared.validate(), SourceChanged)
    assert.equal(prepared.readable(), false)
  }
})

test('stopping or closing during flush leaves the prompt and never starts generation', async () => {
  for (const action of ['stop', 'close']) {
    const f = fixture()
    const chat = f.session()
    const run = chat.begin()
    const gate = Promise.withResolvers()
    const pending = run.send(f.prepare(), transport({ flush: () => gate.promise }), unexpected)
    chat[action]()
    gate.resolve()
    assert.equal(await pending, undefined)
    run.finish()
    assert.equal(chat.editable, action === 'stop')
  }
})

test('retired streams cannot draw steps, remember a chat ID, fetch a receipt or deliver an old reply', async () => {
  for (const close of [
    chat => chat.close(),
    () => { S.team.info.user.id = 'other' },
    () => { S.team.info.workspace.id = 'other' },
    () => { S.team = { ...S.team } },
  ]) {
    const f = fixture()
    const chat = f.session()
    f.input.policy = () => 'review'
    const run = chat.begin()
    const events = []
    let checks = 0
    const result = await run.send(f.prepare(), transport({
      async stream(_request, signal, paint, step, identify) {
        paint('initial', true)
        close(chat)
        if (chat.signal.aborted) assert.ok(signal.aborted)
        paint('late', false)
        step('late step', { kind: 'draft', draft: {} })
        identify('wrong')
        return { chat: 'wrong', answer: 'old' }
      },
      async receipt() { checks++ },
    }), display(events))
    assert.equal(result, undefined)
    assert.equal(checks, 0)
    assert.deepEqual(events, [['text', 'initial', true], ['disposed']])
    assert.equal(chat.locator, '')
    assert.equal(chat.id, '')
    run.finish()
  }
})

test('a request has one stream, stale callbacks retire before refresh, and reading another page preserves origin', async () => {
  const f = fixture()
  const chat = f.session()
  chat.approval.allow('a', 'private')
  const run = chat.begin()
  const events = [], request = f.prepare()
  let late
  const reply = { chat: 'new-chat', answer: 'ok', forgetPage: 'a' }
  const network = transport({
    async stream(body, signal, paint, step, identify) {
      assert.deepEqual(body.pages, ['a', 'b', 'child'])
      assert.equal(signal.aborted, false)
      S.pageId = 'b'
      identify('new-chat')
      assert.equal(chat.locator, 'new-chat')
      step('working', { kind: 'read' })
      paint('reply', true)
      late = () => { identify('other'); paint('late', false); step('late') }
      return reply
    },
  })
  assert.equal(await run.send(request, network, display(events)), reply)
  late()
  assert.equal(await run.send(request, network, unexpected), undefined)
  assert.equal(chat.begin(), undefined)
  assert.equal(chat.id, 'new-chat')
  assert.equal(chat.locator, 'new-chat')
  assert.equal(chat.approval.audience('a'), undefined)
  assert.equal(request.origin.page, 'a')
  assert.deepEqual(events, [['step', 'working', { kind: 'read' }], ['text', 'reply', true], ['disposed']])
  run.finish()
  assert.ok(chat.editable)
})

test('a revoked inherited source suppresses a late preview and final reply, even with an active pane', async () => {
  for (const emitStep of [false, true]) {
    const f = fixture({ pages: ['child'] })
    const chat = f.session()
    const run = chat.begin()
    const events = []
    await assert.rejects(run.send(f.prepare(), transport({
      async stream(body, signal, paint, step) {
        f.info.aiBlocked.a = true
        if (emitStep) step('late', { kind: 'draft', draft: {} })
        return { chat: 'stale', answer: 'discard' }
      },
    }), display(events)), SourceChanged)
    assert.equal(chat.id, '')
    assert.deepEqual(events, [['disposed']])
    run.finish()
  }
})

test('only an identical automatic-write retry reuses its runId, preserving the interrupted first chat', async () => {
  for (const modified of [false, true]) {
    const f = fixture()
    f.input.policy = () => 'review'
    const chat = f.session()
    const first = chat.begin()
    const checks = []
    await assert.rejects(first.send(f.prepare(), transport({
      async stream(body, signal, paint, step, identify) {
        identify('provisional')
        throw Error('lost packet')
      },
      async receipt(id) { checks.push(id); return { applied: false } },
    }), display()), /lost packet/)
    first.finish()
    assert.equal(chat.id, '')
    assert.equal(chat.locator, 'provisional')
    f.input.runId = 'second-run'
    if (modified) f.input.files.text = ['other material']
    const next = chat.begin()
    const result = await next.send(f.prepare(), transport({
      async stream(body) {
        assert.equal(body.runId, modified ? 'second-run' : 'first-run')
        assert.equal(body.chat, undefined)
        assert.equal(body.retryChat, 'provisional')
        return { chat: 'provisional', answer: 'ok' }
      },
    }), display())
    assert.equal(result.answer, 'ok')
    assert.deepEqual(checks, ['first-run'])
    next.finish()
  }
})

test('a stop checks the automatic-write receipt once, while closing during recovery rejects the answer', async () => {
  for (const close of [false, true]) {
    const f = fixture()
    f.input.policy = () => 'page'
    const chat = f.session()
    const run = chat.begin()
    const calls = []
    const response = { chat: 'saved-chat', answer: 'committed', plan: { status: '已执行', operations: [] } }
    const result = await run.send(f.prepare(), transport({
      async stream(body, signal) {
        calls.push('stream')
        chat.stop()
        assert.equal(signal.aborted, true)
        return { chat: 'late', answer: 'discard' }
      },
      async receipt(id, signal) {
        calls.push(id)
        assert.equal(signal.aborted, false)
        if (close) chat.close()
        assert.equal(signal.aborted, close)
        return { applied: true, response }
      },
    }), display())
    assert.deepEqual(calls, ['stream', 'first-run'])
    assert.equal(result, close ? undefined : response)
    assert.equal(chat.id, close ? '' : 'saved-chat')
    run.finish()
  }
})

test('an unavailable receipt cannot present an automatic write as a normal retry', async () => {
  for (const applied of [true, false]) {
    const f = fixture()
    f.input.policy = () => 'review'
    const run = f.session().begin()
    await assert.rejects(run.send(f.prepare(), transport({
      async stream(body, signal, paint, step) {
        step('preview', { kind: 'draft', draft: {} })
        throw Error('interrupted')
      },
      async receipt() {
        if (applied) return { applied: true }
        throw Error('offline')
      },
    }), display()), applied ? /已处理/ : /无法核对写入状态/)
    run.finish()
  }
})

test('a changed revision cannot widen an approved subtree or keep a child that has moved elsewhere', () => {
  const { pages, prepare } = fixture()
  S.rev = 1
  const turn = prepare()
  pages.extra = { id: 'extra', parent: 'a', blocks: [] }
  S.rev++
  turn.validate()
  assert.deepEqual(turn.request.pages, ['a', 'b', 'child'])
  pages.child.parent = 'b'
  S.rev++
  assert.throws(() => turn.validate(), SourceChanged)
})

test('confirmed database sources and their rows lose access together when the grant disappears', () => {
  const { sources, info, pages } = fixture()
  delete info.dbRoles.table
  // Unsaved local tables have no server role yet.
  S.team.versions = { dbs: {} }
  assert.equal(sources.availableDatabase('table'), true)
  S.team.versions.dbs.table = 1
  assert.equal(sources.availableDatabase('table'), false)
  assert.equal(sources.availableById('record'), false)
  info.dbRoles.table = 1
  assert.equal(sources.availableById('record'), true)
  assert.equal(sources.availablePage({ ...pages.record }), false)
  pages.record.db = ['table']
  assert.equal(sources.availableById('record'), false)
})

test('routine sources require a full database grant even when its parent is owned', () => {
  const { sources, info } = fixture({ dbs: ['table'] })
  const schedule = () => sources.schedule('question', ['plain'], false)
  assert.deepEqual(schedule(), { pages: [], dbs: ['table'], partialSource: false })
  info.dbRoles.table = 1
  assert.equal(sources.availableDatabase('table'), true, 'ordinary chat can still read')
  assert.deepEqual(schedule(), { pages: [], dbs: [], partialSource: true })
})

test('a live document permission update cancels a stalled stream before its next packet', async () => {
  const f = fixture()
  const chat = f.session()
  const run = chat.begin()
  const started = Promise.withResolvers()
  const events = []
  const pending = run.send(f.prepare(), transport({
    async stream(body, signal) {
      started.resolve(signal)
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    },
  }), display(events))
  const signal = await started.promise
  chat.checkAccess()
  assert.equal(signal.aborted, false)
  f.info.aiBlocked.a = true
  chat.checkAccess()
  assert.equal(signal.aborted, true)
  await assert.rejects(pending, SourceChanged)
  assert.deepEqual(events, [['disposed']])
  assert.equal(chat.id, '')
  run.finish()
})

test('a pending conversation receipt may restore review only before a newer decision', async () => {
  const approval = new ChatApproval()
  approval.load({ messages: [] })
  approval.allowChat('receipt', approval.modeVersion)
  assert.equal(approval.reviewing, true)
  assert.equal(approval.chatGrant, 'receipt')
  const version = approval.modeVersion
  await approval.choose('ask', '', async () => {})
  approval.allowChat('receipt', version)
  assert.equal(approval.chatGrant, undefined)
  assert.equal(approval.reviewing, false)
})

test('a draft can leave read-only history without overriding a mandatory restriction', () => {
  const approval = new ChatApproval()
  approval.load({ messages: [{ role: 'assistant', text: 'ok', readonly: true }] })
  approval.restoreDraftMode(false)
  assert.equal(approval.policy(false, '', ''), 'ask')
  assert.equal(approval.policy(true, '', ''), 'readonly')
})
