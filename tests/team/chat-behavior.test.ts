import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// Use the real composer, tray, source checks and NDJSON transport together.
// No build output, model, browser profile or global fetch hook is needed.
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { S } from './public/state.js'
      export { cfg } from './client/ai-config'
      export { ChatDrafts } from './client/chat-drafts'
      export { ChatInput } from './client/chat-input'
      export { ChatSession } from './client/chat-session'
      export { chatTransport, loadChat } from './client/chat-api'
      export { planActions } from './client/chat-plan-actions'
      export { mergePlanState, subscribePlan } from './client/draft'
    `,
  },
  bundle: true, write: false, format: 'iife', globalName: 'ChatApp', loader: { '.css': 'empty' },
})
// Keep this script erasable under Node. Only esbuild resolves browser imports
// (including extensions and styles) and all runtime requests stay in this VM.
type ChatReply = { answer: string }
type ChatPlan = { id: string; operations: object[]; audience: string; expires: number; status?: string }
type TurnView = {
  paint(text: string): void
  step(label: string): void
  dispose(): void
  settle(reply: ChatReply): Promise<void>
  complete(reply: ChatReply): void
  interrupt(error: unknown, retry: boolean): void
}
type Field = HTMLElement & {
  value: string
  disabled: boolean
  appendText(text: string): void
  snapshot(): (string | { name: string })[]
  restore(parts: (string | { id: string; name: string })[]): void
  syncRefs(): void
}
type Session = {
  id: string
  busy: boolean
  ready: boolean
  locator: string
  approval: { audience(page: string): string | undefined; choose(mode: string, page: string, revoke: () => Promise<void>): Promise<boolean> }
  open(read: unknown, settings: Promise<boolean>): Promise<{ kind: string } | undefined>
  submit(turn: unknown, transport: unknown, present: () => TurnView, draw: () => void): Promise<void>
  transcription(field: Field): (value: string) => void
  begin(): unknown
  close(): void
  stop(): void
  checkAccess(): void
}
type Editor = {
  field: Field
  focus: { save(): () => void }
  sources: { attach(id: string): void; wholePage: string }
  files: {
    tray: Host
    draft(): { file: File; text?: string }[]
    names(): string[]
    resume(files: { file: File; text: string; pending: boolean }[]): void
  }
  listen(send: () => void, change: () => void, slash: () => void): void
  prepare(): undefined | 'choose' | { turn: unknown; detach(): void; restore(): void; complete(): void }
  resume(agent: string | undefined, history: boolean): void
}
type App = {
  S: { doc: { pages: Record<string, { title: string }> }; pageId: string }
  cfg: { providers: object[]; defaults: object }
  ChatDrafts: new () => object
  ChatSession: new (store: object, id: string, restore: boolean, live: () => boolean) => Session
  ChatInput: new (session: Session, pane: HTMLElement, options: object, selection: undefined, env: object) => Editor
  loadChat: unknown
  chatTransport: unknown
  subscribePlan(id: string, notify: () => void): void
  mergePlanState(plan: ChatPlan): void
  planActions(plan: ChatPlan, live: () => boolean, readonly: () => boolean): {
    approve(selected: Set<string>, remember: boolean, shared: () => boolean): Promise<unknown>
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}

// A small EventTarget-backed contenteditable host. The application owns
// reference tokens, snapshots, input handling and all attachment behavior.
class Host extends EventTarget {
  static TEXT_NODE = 3
  nodeType = 1
  childNodes: Host[] = []
  className = ''
  dataset: Record<string, string> = {}
  attributes = new Map<string, string>()
  classList = { contains: (name: string) => this.className.split(' ').includes(name) }
  isConnected = true
  private text = ''
  get textContent(): string { return this.text + this.childNodes.map(c => c.textContent).join('') }
  set textContent(value: string) { this.text = value; this.childNodes = [] }
  append(...nodes: (Host | string)[]) {
    this.childNodes.push(...nodes.map(node => typeof node === 'string' ? textNode(node) : node))
  }
  replaceChildren(...nodes: Host[]) { this.childNodes = nodes }
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  hasAttribute(name: string) { return this.attributes.has(name) }
  getAttribute(name: string) { return this.attributes.get(name) }
  removeAttribute(name: string) { this.attributes.delete(name) }
  toggleAttribute(name: string, on: boolean) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name) }
  querySelectorAll(selector: string) { return this.childNodes.filter(node => node.className === selector.slice(1)) }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] }
  findLabel(label: string): Host | undefined {
    if (this.attributes.get('aria-label') === label) return this
    for (const child of this.childNodes) {
      const found = child.findLabel(label)
      if (found) return found
    }
  }
  set onkeydown(listener: EventListener) { this.addEventListener('keydown', listener) }
  ownerDocument: { activeElement?: Host } = {}
  focus() {
    this.ownerDocument.activeElement = this
    this.dispatchEvent(new Event('focus'))
  }
}
const textNode = (text: string) => Object.assign(new Host(), { nodeType: Host.TEXT_NODE, textContent: text })
const chatId = 'a'.repeat(24)
const response = (...rows: object[]) => new Response(rows.map(row => JSON.stringify(row)).join('\n'), {
  headers: { 'X-Boundless-Chat-Id': chatId },
})
const nextTick = () => new Promise<void>(resolve => setImmediate(resolve))

type RequestBody = { action: string; prompt?: string; selected?: string; pages?: string[]; runId?: string }
function fixture() {
  const calls: RequestBody[] = []
  const network = {
    send: async (_body: RequestBody, _init: RequestInit): Promise<Response> => assert.fail('unexpected request'),
  }
  const globals = {
    setTimeout, clearTimeout, crypto, TextDecoder, TextEncoder, queueMicrotask, TextDecoderStream, AbortController, DOMException, Event,
    structuredClone, location: { pathname: '/w/demo' }, localStorage: { getItem: () => null },
    async fetch(url: string, init: RequestInit) {
      const body: RequestBody = init.body instanceof File ? { action: 'extract' } : JSON.parse(String(init.body))
      calls.push(body)
      assert.equal(url, body.action === 'extract' ? '/w/demo/api/extract' : '/w/demo/api/ai')
      assert.equal(init.method, 'POST')
      return network.send(body, init)
    },
  }
  const app: App = runInNewContext(bundle.outputFiles[0].text + '\nChatApp', globals)
  Object.assign(globals, {
    Node: Host, HTMLElement: Host, window: new EventTarget(), getSelection: () => null,
    MutationObserver: class { observe() {} },
    document: {
      createElement: () => new Host(), createElementNS: () => new Host(),
      createTextNode: textNode, querySelector: () => null,
      createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    },
  })
  const { S, cfg } = app
  const info = {
    workspace: { id: 'demo' }, user: { id: 'owner' }, dbRoles: {},
    aiBlocked: {} as Record<string, boolean>, canCreate: true,
  }
  const team = { info, role: () => 5, canEdit: () => true, flush: async () => {}, refresh: async () => {}, access: 1 }
  const page = (id: string, title: string) => ({ id, title, blocks: [], props: {} })
  Object.assign(S, {
    team, status: 'saved', pageId: 'a', rev: 1,
    doc: { pages: { a: page('a', 'Alpha'), b: page('b', 'Beta') }, dbs: {} },
  })
  cfg.providers = [{ id: 'demo' }]
  cfg.defaults = { agent: { provider: 'demo', model: 'local' } }
  const store = new app.ChatDrafts()
  function mount(id = '', restore = false) {
    const pane = new Host() as unknown as HTMLElement
    const session = new app.ChatSession(store, id, restore, () => pane.isConnected)
    const editor = new app.ChatInput(session, pane, {}, undefined, {
      full: () => false, visit: () => {}, filesChanged: () => {},
    })
    pane.addEventListener('bl:closing', () => session.close())
    return { session, editor, field: editor.field, pane }
  }
  return { ...app, ...mount(), mount, team, info, network, calls }
}

type Fixture = ReturnType<typeof fixture>
function submit(f: Fixture, events: string[], onComplete?: (reply: ChatReply) => Promise<void>) {
  const { editor, session, chatTransport } = f
  const submission = editor.prepare()
  assert.ok(submission && submission !== 'choose')
  return session.submit(submission.turn, chatTransport, (): TurnView => {
    submission.detach()
    return {
      paint: text => events.push('text ' + text),
      step: label => events.push('step ' + label),
      dispose: () => events.push('disposed'),
      async settle(reply) {
        if (onComplete) await onComplete(reply)
      },
      complete(reply) {
        events.push('done ' + reply.answer)
        submission.complete()
        queueMicrotask(() => {
          if (session.busy || editor.field.disabled) events.push('action locked when rendered')
        })
      },
      interrupt(error, retry) {
        events.push('interrupted ' + String(error))
        if (retry) submission.restore()
      },
    }
  }, () => { editor.field.disabled = session.busy })
}
const enter = (extra: Record<string, boolean> = {}) => Object.assign(new Event('keydown', { cancelable: true }),
  { key: 'Enter', ...extra })

test('composition, dictation and repeated Enter consume one prompt, file and picked reference', async () => {
  const f = fixture()
  const { field, editor, pane, session, network, calls } = f
  let pending: Promise<void> | undefined
  const events: string[] = []
  const flush = deferred<void>()
  f.team.flush = () => flush.promise
  const refresh = deferred<void>()
  editor.listen(() => { pending = submit(f, events, () => refresh.promise) }, () => {}, () => {})
  assert.ok(field.hasAttribute('data-empty'))
  field.appendText('直接追加')
  assert.equal(field.hasAttribute('data-empty'), false)
  field.value = ''
  assert.equal(field.hasAttribute('data-empty'), true)
  field.dispatchEvent(new Event('compositionstart'))
  field.dispatchEvent(enter({ isComposing: true }))
  assert.equal(pending, undefined)
  field.dispatchEvent(new Event('compositionend'))
  await nextTick()
  session.transcription(field)('转写')
  assert.equal(field.hasAttribute('data-empty'), false)
  field.restore([field.value, ' ', { id: 'b', name: 'Beta' }])
  const file = new File(['sample'], 'demo.md')
  pane.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await nextTick()
  assert.equal(editor.files.draft()[0]?.file, file)
  network.send = async () => response(
    { progress: 'reading', activity: { kind: 'read' } }, { text: '一' }, { text: '二' },
    { finished: { chat: chatId, sources: ['b'] } },
  )
  field.dispatchEvent(enter({ repeat: true }))
  assert.equal(pending, undefined)
  field.dispatchEvent(enter())
  field.dispatchEvent(enter())
  assert.equal(session.busy, true)
  assert.equal(calls.length, 0)
  assert.equal(field.value, '转写 @Beta')
  flush.resolve()
  await nextTick()
  assert.equal(session.busy, true)
  assert.equal(session.begin(), undefined)
  field.dispatchEvent(enter())
  assert.equal(field.value, '')
  assert.equal(editor.files.names().length, 0)
  refresh.resolve()
  await pending
  assert.equal(session.busy, false)
  assert.equal(session.id, chatId)
  assert.deepEqual(events, ['step reading', 'text 一', 'text 一二', 'disposed', 'done 一二'])
  assert.deepEqual(calls.map(x => [x.action, x.prompt, x.selected, x.pages]),
    [['generate', '转写 @Beta', '文件 demo.md\nsample', ['a', 'b']]])
})

test('flush never broadens a turn onto a different page, even when both pages remain readable', async () => {
  const f = fixture()
  f.field.value = '保留输入'
  f.team.flush = async () => { f.S.pageId = 'b' }
  await assert.rejects(submit(f, []), /页面、选区或权限已变化/)
  assert.equal(f.field.value, '保留输入')
  assert.equal(f.editor.field.disabled, false)
  assert.equal(f.calls.length, 0)
})

test('revoking a picked page hides its label and suppresses late stream events after a regrant', async () => {
  const f = fixture()
  const { editor, field, info, session, network, S } = f
  const original = { id: 'b', name: 'Beta' }
  field.restore(['问题 ', original])
  const snapshot = field.snapshot()
  S.doc.pages.b.title = 'New title'
  field.syncRefs()
  assert.equal(field.value, '问题 @New title')
  assert.equal(original.name, 'Beta')
  assert.equal((snapshot[1] as { name: string }).name, 'Beta')
  info.aiBlocked.b = true
  field.syncRefs()
  assert.doesNotMatch(field.textContent || '', /New title/)
  assert.throws(() => editor.prepare(), /来源或权限/)
  delete info.aiBlocked.b
  const result = deferred<Response>()
  network.send = () => result.promise
  const events: string[] = []
  const run = submit(f, events)
  await nextTick()
  info.aiBlocked.b = true
  session.checkAccess()
  delete info.aiBlocked.b
  result.resolve(response({ text: 'late' }, { finished: { chat: chatId } }))
  await run
  assert.equal(events.length, 2)
  assert.equal(events[0], 'disposed')
  assert.match(events[1], /页面、选区或权限已变化/)
  assert.equal(session.id, '')
  assert.equal(session.locator, '')
  assert.equal(field.value, '问题 @New title')
})

test('interrupted generation restores only an untouched composer and the exact local File', async () => {
  for (const edited of [false, true]) {
    const f = fixture()
    const file = new File(['abc'], 'memo.md')
    f.editor.files.resume([{ file, text: 'abc', pending: false }])
    f.field.value = '问题'
    const gate = deferred<Response>()
    f.network.send = () => gate.promise
    const events: string[] = []
    const run = submit(f, events)
    await nextTick()
    if (edited) {
      f.field.value = '新输入'
      f.field.dispatchEvent(new Event('input'))
      f.field.value = ''
      f.field.dispatchEvent(new Event('input'))
    }
    f.session.stop()
    gate.resolve(response({ text: 'late' }, { finished: { chat: chatId } }))
    await run
    assert.match(events.join(' '), /AbortError/)
    assert.equal(f.field.value, edited ? '' : '问题')
    assert.equal(f.editor.files.draft()[0]?.file, edited ? undefined : file)
  }
})

test('closing and reopening a blank draft preserves files and the edit target only for the same owner', async () => {
  const f = fixture()
  const file = new File(['example'], 'sample.md')
  f.editor.files.resume([{ file, text: 'example', pending: false }])
  f.field.value = '保留我'
  f.editor.sources.attach('b')
  f.pane.dispatchEvent(new Event('bl:closing'))
  f.info.workspace.id = 'other'
  assert.equal(f.mount('', true).session.ready, true)
  f.info.workspace.id = 'demo'
  const target = f.mount('', true)
  const opened = await target.session.open(f.loadChat, Promise.resolve(true))
  assert.equal(opened?.kind, 'ready')
  target.editor.resume(undefined, false)
  assert.equal(target.field.value, '保留我')
  assert.equal(target.editor.files.draft()[0]?.file, file)
  assert.equal(target.editor.sources.wholePage, 'b')
})

test('opening is single-flight and waits for usable settings before publishing page consent', async () => {
  const f = fixture()
  const { session } = f.mount('saved')
  f.network.send = async () => Response.json({
    messages: [{ role: 'assistant', text: 'ok', agent: 'assistant' }], pageConsent: { a: 'private' },
  })
  const settings = deferred<boolean>()
  const first = session.open(f.loadChat, settings.promise)
  assert.equal(await session.open(f.loadChat, Promise.resolve(true)), undefined)
  await nextTick()
  assert.equal(session.locator, '')
  assert.equal(session.approval.audience('a'), undefined)
  settings.resolve(false)
  assert.equal((await first)?.kind, 'retry')
  assert.equal((await session.open(f.loadChat, Promise.resolve(true)))?.kind, 'ready')
  assert.equal(session.approval.audience('a'), 'private')
  assert.deepEqual(f.calls.map(call => call.action), ['chat', 'chat'])
})

test('a verified write receipt never sends a second generation when display refresh fails', async () => {
  const f = fixture()
  f.field.value = '新增'
  await f.session.approval.choose('review', '', async () => {})
  f.network.send = async body => body.action === 'generate'
    ? response({ progress: 'saving' })
    : Response.json({ applied: true, response: { chat: chatId, answer: '已完成' } })
  const events: string[] = []
  await submit(f, events, async () => { throw Error('refresh') })
  assert.deepEqual(f.calls.map(call => call.action), ['generate', 'review-result'])
  assert.equal(f.calls[0].runId, f.calls[1].runId)
  assert.equal(f.field.value, '')
  assert.equal(f.session.id, chatId)
  assert.match(events.at(-1) || '', /refresh/)
})

test('closed view and switched workspace cannot receive an older transport completion', async () => {
  for (const close of [true, false]) {
    const f = fixture()
    const delayed = deferred<Response>()
    f.network.send = () => delayed.promise
    f.field.value = 'prompt'
    const events: string[] = []
    const run = submit(f, events)
    await nextTick()
    if (close) f.pane.dispatchEvent(new Event('bl:closing'))
    else f.info.workspace.id = 'next workspace'
    delayed.resolve(response({ text: 'late' }, { finished: { chat: chatId } }))
    await run
    assert.deepEqual(events, ['disposed'])
    assert.equal(f.session.id, '')
    assert.equal(f.session.locator, '')
  }
})

test('two cards share one approval request and both consume its receipt', async () => {
  const f = fixture()
  const plan = (): ChatPlan => ({
    id: 'shared', operations: [{ tool: 'append', arguments: { markdown: 'text' } }],
    audience: 'shared', expires: Date.now() + 5000,
  })
  const first = plan(), second = plan()
  const actions = (card: ChatPlan) => {
    f.subscribePlan(card.id, () => f.mergePlanState(card))
    return f.planActions(card, () => true, () => false)
  }
  const a = actions(first), b = actions(second)
  const ready = deferred<Response>()
  f.network.send = () => ready.promise
  const request = a.approve(new Set(), false, () => true)
  await b.approve(new Set(), false, () => true)
  await nextTick()
  assert.equal(f.calls.length, 1)
  ready.resolve(Response.json({ rev: 1, undoUntil: Date.now() + 1000 }))
  await request
  assert.equal(first.status, '已执行')
  assert.equal(second.status, '已执行')
  assert.deepEqual(f.calls.map(row => row.action), ['approve'])
})

test('a stale focus restore cannot take focus after a newer edit or closing', () => {
  const { pane, editor, field } = fixture()
  let focused = 0
  field.addEventListener('focus', () => { focused++ })
  const interrupted = editor.focus.save()
  field.dispatchEvent(new Event('input'))
  interrupted()
  assert.equal(focused, 0)
  const older = editor.focus.save()
  const newest = editor.focus.save()
  older()
  assert.equal(focused, 0)
  newest()
  assert.equal(focused, 1)
  const closed = editor.focus.save()
  pane.dispatchEvent(new Event('bl:closing'))
  closed()
  assert.equal(focused, 1)
})

test('retry and close abort previous document extraction, reopening ignores the old result', async () => {
  const f = fixture()
  const signals: AbortSignal[] = []
  const late = deferred<Response>()
  f.network.send = async (body, request) => {
    assert.equal(body.action, 'extract')
    signals.push(request.signal!)
    if (signals.length === 1) return Response.json({ error: 'failed' }, { status: 422 })
    return signals.length === 2 ? late.promise : Response.json({ text: 'current' })
  }
  const file = new File(['fixture'], 'draft.pdf')
  f.pane.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await nextTick()
  assert.equal(signals[0].aborted, false)
  const retry = f.editor.files.tray.findLabel('重试 draft.pdf')
  assert.ok(retry)
  retry.dispatchEvent(new Event('click'))
  await nextTick()
  assert.equal(signals[0].aborted, true)
  assert.notEqual(signals[1], signals[0])
  assert.equal(signals[1].aborted, false)
  f.pane.dispatchEvent(new Event('bl:closing'))
  assert.equal(signals[1].aborted, true)
  const next = f.mount('', true)
  await next.session.open(f.loadChat, Promise.resolve(true))
  next.editor.resume(undefined, false)
  await nextTick()
  assert.equal(signals.length, 3)
  assert.notEqual(signals[2], signals[1])
  assert.equal(signals[2].aborted, false)
  late.resolve(Response.json({ text: 'late' }))
  await nextTick()
  assert.equal(next.editor.files.draft()[0].text, 'current')
})

test('invalid history or draft packets never publish consent or complete the reply', async () => {
  const f = fixture()
  const { session } = f.mount('saved')
  f.network.send = async () => Response.json({
    messages: [{ role: 'assistant', text: 'old', plan: { id: 'invalid', operations: 'incomplete' } }],
    pageConsent: { a: 'private' },
  })
  await assert.rejects(session.open(f.loadChat, Promise.resolve(true)), /对话记录不完整/)
  assert.equal(session.ready, false)
  assert.equal(session.approval.audience('a'), undefined)
  f.network.send = async () => response(
    { progress: 'draft', activity: { draft: { tool: 'append_markdown' } } },
    { finished: { chat: chatId } },
  )
  f.field.value = '问题'
  const events: string[] = []
  await submit(f, events)
  assert.match(events.join(' '), /无法读取本次进度/)
  assert.equal(f.field.value, '问题')
  assert.equal(f.session.id, '')
})

test('history accepts normalized columns, layout pairs, optional IDs and independent records', async () => {
  const f = fixture()
  const { session } = f.mount('saved')
  const column = { type: 'select', name: '颜色', options: ['蓝'] }
  const operations = [
    { tool: 'create_database', target: 'a', record: null, database: 'd',
      arguments: { title: '项目', columns: [column] },
      columns: [{ ...column, id: 'c', options: [{ name: '蓝', color: 'blue' }] }] },
    { tool: 'format_page', target: 'a', record: null, database: null,
      arguments: { page_id: 'a', columns: [{ left: ['a1'], right: ['a2'] }] } },
    { tool: 'update_table', arguments: { page_id: 'a', block_id: 'b',
      cells: [{ row: 0, column: 0, text: '' }], append_rows: [['一', '二']] } },
  ]
  const records = ['one', 'two'].map(record => ({
    tool: 'create_record', record, arguments: { database_id: 'd', title: record },
  }))
  f.network.send = async () => Response.json({ messages: [
    { role: 'assistant', text: 'created', plan: { id: 'db', operations } },
    { role: 'assistant', text: 'rows', plan: { id: 'add', independent: true, operations: records } },
  ], pageConsent: { a: 'private' } })
  assert.equal((await session.open(f.loadChat, Promise.resolve(true)))?.kind, 'ready')
  assert.equal(session.approval.audience('a'), 'private')
})

test('unreadable change details and ambiguous record IDs cannot publish history or consent', async () => {
  const record = { tool: 'create_record', record: 'row', arguments: { database_id: 'd', title: 'row' } }
  for (const plan of [
    ...[
      { tool: 'append_markdown', arguments: { markdown: ['wrong'] } },
      { tool: 'update_table', arguments: { cells: [{ row: '0', column: 0, text: 'bad' }] } },
      { tool: 'update_table', arguments: { append_rows: [42] } },
      { tool: 'create_database', arguments: { columns: [{ name: '颜色', type: 'select', options: [{}] }] } },
      { tool: 'update_view', arguments: { filters: [null] } },
      { tool: 'format_page', arguments: { columns: [{ left: ['a'], right: null }] } },
    ].map(op => ({ operations: [op] })),
    { independent: true, operations: [record, { ...record, record: null }] },
    { independent: true, operations: [record, record] },
  ]) {
    const f = fixture()
    const { session } = f.mount('saved')
    f.network.send = async () => Response.json({
      messages: [{ role: 'assistant', text: 'old', plan: { id: 'bad', ...plan } }],
      pageConsent: { a: 'private' },
    })
    await assert.rejects(session.open(f.loadChat, Promise.resolve(true)), /对话记录不完整/, JSON.stringify(plan))
    assert.equal(session.ready, false)
    assert.equal(session.approval.audience('a'), undefined)
  }
})

test('a permission change during a card save prevents the write and releases the shared lock', async () => {
  const f = fixture()
  const card: ChatPlan = {
    id: 'saved', operations: [{ tool: 'append_markdown', arguments: { markdown: 'text' } }],
    audience: 'shared', expires: Date.now() + 5000,
  }
  const actions = f.planActions(card, () => true, () => false)
  f.team.flush = async () => { f.team.access++ }
  await assert.rejects(actions.approve(new Set(), false, () => true), /权限已变化/)
  assert.equal(f.calls.length, 0)
  f.team.flush = async () => {}
  f.network.send = async () => Response.json({ rev: 1 })
  await actions.approve(new Set(), false, () => true)
  assert.deepEqual(f.calls.map(row => row.action), ['approve'])
})

test('a short revocation within the save barrier retires that turn even when access returns', async () => {
  const f = fixture()
  f.field.value = '保留指令'
  const gate = deferred<void>()
  f.team.flush = () => gate.promise
  const events: string[] = []
  const pending = submit(f, events)
  f.info.aiBlocked.a = true
  f.session.checkAccess()
  delete f.info.aiBlocked.a
  gate.resolve()
  await pending
  assert.equal(f.field.value, '保留指令')
  assert.equal(f.session.busy, false)
  assert.deepEqual(events, [])
  assert.equal(f.calls.length, 0)
})
