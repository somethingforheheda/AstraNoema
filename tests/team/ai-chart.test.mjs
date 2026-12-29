import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Use the same editor instance and transport as the Team client. No network or model.
const root = fileURLToPath(new URL('../../', import.meta.url))
const bundle = await build({
  stdin: {
    resolveDir: root,
    contents: `
      export { S } from './public/state.js'
      export { newPage, block, workspace } from './public/model.js'
      export { slashChoices, chartTypeForQuery } from './public/editor.js'
      export { createEditorStructure } from './public/editor-structure.js'
      export { parseCSV, parseImportedNote, safeFilename } from './public/transfer.js'
      export { cfg, stream, update } from './client/ai-config'
      export { config, readTextResult, send } from './client/net'
      export { applyResult, decoration, slash, emptyChoices, onText } from './client/inline'
    `,
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'App',
  loader: { '.css': 'empty' },
})
const source = bundle.outputFiles[0].text
function workspace(send = () => assert.fail('unexpected request')) {
  const requests = [],
    edits = []
  const globals = {
    crypto,
    structuredClone,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    TextDecoderStream,
    URL,
    AbortController,
    DOMException,
    Event,
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null },
    location: { pathname: '/w/paper' },
    async fetch(url, init) {
      const file = init.body instanceof Blob
      const body = file ? init.body : JSON.parse(init.body)
      requests.push(body)
      if (file) assert.match(url, /^\/w\/paper\/api\/(extract|transcribe)$/)
      else assert.equal(url, '/w/paper/api/ai')
      assert.equal(init.method, 'POST')
      assert.equal(init.headers['X-Boundless'], '1')
      return send(body, init)
    },
  }
  const app = runInNewContext(source + '\nApp', globals)
  globals.document = { querySelector: () => null, querySelectorAll: () => [] }
  const { S } = app,
    p = app.newPage('团队', null, { id: 'root', blocks: [app.block('text', '原文', { id: 'old' })] })
  const team = {
    info: { user: { id: 'writer', name: 'Writer', kind: 'member' }, aiBlocked: {}, dbRoles: {} },
    role: () => 5,
    canEdit: () => true,
    flush: async () => {},
    change(label, mutate) {
      edits.push(label)
      mutate()
    },
  }
  Object.assign(S, { doc: { ...app.workspace(), pages: { root: p } }, pageId: p.id, status: 'saved', team })
  const selection = { page: p.id, blocks: ['old'], types: ['text'], html: ['原文'], text: '原文' }
  return { app, team, p, requests, edits, selection }
}
const chatId = 'f'.repeat(24)
test('settings saves keep their own domain, invalidate old reads and wait for previous writes', async () => {
  const release = []
  const { app, requests } = workspace(() => new Promise(accept => release.push(data => accept(Response.json(data)))))
  const original = {id:'one', name:'existing'}
  app.cfg.chats = [original]
  const read = app.update()
  const reorder = app.update('prefs', {defaults:{order:['b','a']}})
  const save = app.update('skill', {id:'a', prompt:'current'})
  assert.deepEqual(requests.map(r => r.action), ['settings','prefs'])
  release[1]({defaults:{order:['b','a']}, skills:[], chats:[]})
  await reorder
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.at(-1).action, 'skill')
  release[2]({defaults:{order:['a','b']}, skills:[{id:'a',prompt:'current'}], chats:[]})
  await save
  release[0]({defaults:{order:[]}, skills:[], chats:[]})
  await read
  assert.deepEqual(app.cfg.defaults.order, ['b','a'])
  assert.equal(app.cfg.skills[0].prompt, 'current')
  assert.equal(app.cfg.chats[0], original)
})

test('a rejected settings write frees the queue and a workspace switch cancels deferred work', async () => {
  const release = []
  const { app, team, requests } = workspace(() => new Promise(accept => release.push(accept)))
  team.info.workspace = {id:'main'}
  const bad = app.update('delete-chat', {id:'first'})
  const next = app.update('edit-chat', {id:'other',name:'chosen'})
  release[0](Response.json({error:'missing'}, {status:404}))
  await assert.rejects(bad, {status:404})
  release[1](Response.json({chats:[{id:'other',name:'chosen'}]}))
  await next
  assert.equal(app.cfg.chats[0].name, 'chosen')
  const pending = app.update('prefs', {defaults:{order:['other']}})
  const queued = app.update('delete-skill', {id:'old'})
  team.info.workspace = {id:'another'}
  release[2](Response.json({defaults:{order:['ignored']}}))
  await Promise.all([pending, queued])
  assert.equal(app.cfg.defaults.order, undefined)
  assert.deepEqual(requests.map(r=>r.action), ['delete-chat','edit-chat','prefs'])
})

test('a replaced login cannot publish the previous stream id or expire its successor', async () => {
  for (const status of [200, 401]) {
    let deliver
    const events = []
    const { app } = workspace((_body, init) => {
      assert.equal(init.headers['X-Actor'], 'previous')
      return new Promise(resolve => { deliver = resolve })
    })
    app.config.actor = {id:'previous'}
    const show = text => events.push(text)
    const result = app.stream({}, new AbortController().signal, show, show, show)
    app.config.actor = {id:'current'}
    deliver(new Response('{"text":"late"}\n{"finished":{}}', {
      status, headers: {'X-Boundless-Chat-Id':chatId},
    }))
    await assert.rejects(result, {status:401, message:'账号已切换'})
    assert.deepEqual(events, [])
  }
})

test('an in-flight answer stops on session replacement even for the same account', async () => {
  const events = []
  let write, next
  const painted = new Promise(resolve => { next = resolve })
  const { app } = workspace(() => new Response(new ReadableStream({
    start(sink) { write = data => sink.enqueue(new TextEncoder().encode(data)) }
  })))
  app.config.actor = {id:'owner'}
  const result = app.stream({}, new AbortController().signal, text => { events.push(text); next() })
  write('{"text":"accepted"}\n')
  await painted
  app.config.actor = {id:'owner'}
  write('{"text":"late"}\n{"finished":{}}\n')
  await assert.rejects(result, {status:401, message:'账号已切换'})
  assert.deepEqual(events, ['accepted'])
})

test('file extraction and speech decoding check the original login after reading the body', async () => {
  for (const path of ['/api/extract','/api/transcribe']) {
    let ready, finish
    const reading = new Promise(resolve => { ready = resolve })
    const { app } = workspace(() => ({ok:true, json:()=> new Promise(resolve=>{finish=resolve;ready()})}))
    app.config.actor = {id:'previous'}
    const run = app.readTextResult(path, new Blob(['file']), new AbortController().signal, {})
    await reading
    app.config.actor = {id:'current'}
    finish({text:'late'})
    await assert.rejects(run, {status:401, message:'账号已切换'})
  }
  const { app } = workspace(() => Response.json({ text: null }))
  await assert.rejects(app.readTextResult('/api/extract', new Blob(['pdf']), new AbortController().signal, {}), {status:502})
})

test('a non-object error body keeps the request status and a usable message', async () => {
  const { app } = workspace(() => Response.json(null, {status: 503}))
  await assert.rejects(app.send('settings', {}, '/api/ai'), {status:503, message:'请求未完成，请重试'})
})

test('Wave 18: AI receives progress, preview resets and final text across UTF-8 packet boundaries', async () => {
  const trace = []
  const { app, requests } = workspace((_body, init) => {
    assert.equal(init.signal, ctrl.signal)
    return new Response(
      new ReadableStream({
        start(out) {
          const packets = [
            { progress: '分析', activity: { kind: 'start' } },
            { preview: { answerDelta: '暂' } },
            { preview: { answerDelta: '存' } },
            { preview: { answerDelta: '重置', fresh: true } },
            { text: '第一段' },
            { text: '第二段' },
            { finished: { chat: chatId, sources: [] } },
          ]
          const bytes = new TextEncoder().encode('\r\n' + packets.map((p) => JSON.stringify(p)).join('\r\n   \n'))
          for (let i = 0; i < bytes.length; i += 2) out.enqueue(bytes.subarray(i, i + 2))
          out.close()
        },
      }),
      { headers: { 'X-Boundless-Chat-Id': chatId, 'Content-Type': 'application/x-ndjson' } },
    )
  })
  const ctrl = new AbortController()
  const result = await app.stream(
    { mode: 'writing', prompt: '测试' },
    ctrl.signal,
    (text, fresh) => trace.push([text, fresh]),
    (label, activity) => trace.push([label, activity.kind]),
    (id) => trace.push(id),
  )
  assert.deepEqual(requests, [{ mode: 'writing', prompt: '测试', action: 'generate' }])
  assert.deepEqual(trace, [
    chatId,
    ['分析', 'start'],
    ['暂', true],
    ['暂存', false],
    ['重置', true],
    ['第一段', true],
    ['第一段第二段', false],
  ])
  assert.equal(result.answer, '第一段第二段')
  assert.equal(result.chat, chatId)
  assert.deepEqual(structuredClone(result.sources), [])
})
test('a partial answer, server error and disconnected stream cannot be mistaken for completion', async () => {
  for (const [reply, reason, expected = []] of [
    [() => new Response('{"text":"片段"}\n'), /响应中断/, ['片段']],
    [() => new Response('{"error":"模型忙"}'), /模型忙/],
    [() => Response.json({ error: '没有权限' }, { status: 403 }), /没有权限/],
    [
      () =>
        new Response(
          new ReadableStream({
            pull(out) {
              out.error(Error('连接断开'))
            },
          }),
        ),
      /连接断开/,
    ],
  ]) {
    const { app, requests } = workspace(reply)
    const seen = []
    await assert.rejects(
      app.stream({ mode: 'chat' }, new AbortController().signal, (text) => seen.push(text)),
      reason,
    )
    assert.equal(requests.length, 1)
    assert.deepEqual(seen, expected)
  }
})
test('inline skill shortcuts require a preceding character on the same line, even on long paragraphs', () => {
  const { app, team, p, requests } = workspace()
  let matched = false
  team.canEdit = () => {
    matched = true
    return false
  }
  const check = (textContent, expected) => {
    matched = false
    assert.equal(app.onText(p, p.blocks[0], { textContent }), false)
    assert.equal(matched, expected, JSON.stringify(textContent.slice(-16)))
  }
  for (const command of ['/skill', '／SKiLl', '/技能', '／技能']) {
    for (const prefix of ['', '甲\r', '甲\n', '甲\r\n', '甲\u2028', '甲\u2029']) check(prefix + command, false)
    for (const prefix of ['字', '🌊', '甲\n乙', '星念笔记', '段'.repeat(22000)]) check(prefix + command, true)
    for (const extra of [' ', 's', '\n']) check('甲' + command + extra, false)
  }
  check('段'.repeat(22000), false)
  team.info.aiBlocked = { root: true }
  check('星念笔记/skill', false)
  assert.deepEqual(requests, [])
})
test('blocked pages and their descendants keep math commands but cannot send inline AI content', async () => {
  const { app, team, p, requests, selection } = workspace()
  const b = p.blocks[0]
  assert.ok(app.slash(p, b, false).some((c) => c.id === 'ai'))
  for (const id of ['root', 'parent']) {
    p.parent = 'parent'
    app.S.doc.pages.parent = app.newPage('', null, { id: 'parent' })
    team.info.aiBlocked = { [id]: true }
    const choices = app.slash(p, b, false)
    assert.equal(choices.length, 1)
    assert.equal(choices[0].id, 'equation')
    assert.match(choices[0].zh, /行内公式/)
    assert.equal(app.emptyChoices(p).length, 0)
    assert.equal(app.decoration(p, { aiSpec: { kind: 'summary' } }), null)
    await assert.rejects(app.applyResult(selection, '新文', 'replace'), /权限已变化/)
  }
  assert.deepEqual(requests, [])
  assert.equal(b.html, '原文')
})
test(
  'an inline write rechecks permissions and the text after its pending server acknowledgement',
  { timeout: 3000 },
  async () => {
    for (const change of ['blocked', 'role', 'text', 'server']) {
      const reached = Promise.withResolvers(),
        ack = Promise.withResolvers()
      const { app, team, p, requests, edits, selection } = workspace(() => {
        reached.resolve()
        return ack.promise
      })
      const pending = app.applyResult(selection, '新文', 'replace')
      await reached.promise
      assert.deepEqual(requests, [{ pages: ['root'], action: 'check-ai-write' }])
      if (change === 'blocked') team.info.aiBlocked.root = true
      if (change === 'role') team.canEdit = () => false
      if (change === 'text') p.blocks[0].html = '来自另一窗口'
      ack.resolve(change === 'server' ? Response.json({ error: '禁止写入' }, { status: 403 }) : Response.json({}))
      await assert.rejects(pending, /不可编辑|原文已更新|禁止写入/)
      assert.deepEqual(edits, [])
      assert.equal(p.blocks[0].html, change === 'text' ? '来自另一窗口' : '原文')
    }
  },
)
test('Markdown replacement keeps structured blocks, identity and proportions while insertion inherits its column', async () => {
  const { app, p, selection, requests, edits } = workspace(() => Response.json({}))
  const original = p.blocks[0]
  Object.assign(original, { columns: 'pair', side: 1, depth: 2, columnRatio: 0.6, columnCount: 2 })
  await app.applyResult(selection, '纯文本', 'replace')
  assert.equal(original, p.blocks[0])
  assert.equal(original.html, '纯文本')
  selection.html = ['纯文本']
  selection.text = '纯文本'
  await app.applyResult(selection, '# 标题', 'replace')
  const title = p.blocks[0]
  assert.equal(title.id, 'old')
  assert.equal(title.type, 'h1')
  assert.equal(title.columnRatio, 0.6)
  assert.equal(title.columnCount, 2)
  await app.applyResult(
    { ...selection, types: ['h1'], html: ['标题'], text: '标题' },
    '- [x] 完成\n- 记录',
    'insert',
  )
  assert.deepEqual(
    Array.from(p.blocks, (b) => [b.type, b.depth, b.columns, b.side]),
    [
      ['h1', 2, 'pair', 1],
      ['todo', 2, 'pair', 1],
      ['bullet', 2, 'pair', 1],
    ],
  )
  assert.equal(p.blocks[1].checked, true)
  assert.equal(edits.length, 3)
  assert.equal(requests.length, 3)
})
test('slash aliases create the requested chart and an editable table on the same database', () => {
  const { app, p, edits } = workspace()
  let focus
  const editor = app.createEditorStructure({
    focusBlock(_page, block) {
      focus = block
    },
  })
  for (const [kind, aliases] of Object.entries({
    column: ['柱状图', 'column'],
    bar: ['条形图', 'bar'],
    line: ['折线图', 'line'],
    donut: ['环形图', '饼图', 'donut', 'pie'],
  })) {
    for (const query of aliases) {
      assert.ok(
        app.slashChoices(query).some((group) => group.rows.some((c) => c.id === 'chart')),
        query,
      )
      assert.equal(app.chartTypeForQuery(query), kind)
    }
    const source = p.blocks.at(-1)
    editor.newDatabase(p, source, 'chart', { chart: app.chartTypeForQuery(aliases[0]), replace: true })
    assert.ok(p.blocks.includes(focus))
    const db = app.S.doc.dbs[focus.db]
    assert.equal(db.page, p.id)
    assert.deepEqual(
      Array.from(focus.views, (v) => v.layout),
      ['chart', 'table'],
    )
    const [view, table] = focus.views
    assert.equal(view.chart, kind)
    assert.equal(db.columns.find((c) => c.id === view.group)?.type, 'select')
    assert.equal(db.columns.find((c) => c.id === view.chartValue)?.type, 'number')
    assert.notEqual(view.id, table.id)
  }
  assert.equal(edits.length, 4)
})

test('Markdown and CSV imports strip the BOM, preserve zero and skip blank rows', () => {
  const { app } = workspace()
  const note = app.parseImportedNote('\ufeff# 标题\r\n\r\n第一段', 'ignored.md')
  assert.deepEqual({ ...note }, { title: '标题', body: '第一段' })
  assert.equal(app.safeFilename('../目录/草稿?.md'), '目录 草稿.md')
  const data = app.parseCSV('\ufeff项目,数量\r\n  ,   \r\n铅笔,0\r\n,\r\n')
  assert.deepEqual(structuredClone(data), { top: ['项目', '数量'], rows: [['铅笔', '0']] })
})
