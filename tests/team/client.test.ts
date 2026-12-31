import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { exampleWorkspace } from '../../public/seed.js'
import { validateDoc, types, layouts } from '../../public/model.js'
import { icon, iconNames } from '../../public/icons.js'

const bundled = await build({ entryPoints: ['client/changes.ts'], bundle: true, format: 'esm', write: false })
const { softUndo, privateCopy, textDifference, describePageScope } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64')
)

test('a restored backup is a private independent copy with new IDs', () => {
  const original = exampleWorkspace(),
    snap = JSON.stringify(original)
  let n = 0
  const copied = privateCopy(original, () => 'new' + ++n)
  assert.equal(JSON.stringify(original), snap)
  validateDoc({ ...original, ...copied })
  assert.equal(Object.keys(copied.pages).length, Object.keys(original.pages).length)
  for (const p of Object.values<any>(copied.pages)) {
    assert.ok(!original.pages[p.id])
    if (p.parent) assert.ok(copied.pages[p.parent])
    if (p.db) assert.ok(copied.dbs[p.db])
    for (const b of p.blocks) {
      if (b.page) assert.ok(copied.pages[b.page])
      if (b.db) assert.ok(copied.dbs[b.db])
    }
  }
  for (const db of Object.values<any>(copied.dbs)) {
    assert.ok(!original.dbs[db.id] && copied.pages[db.page])
    for (const id of db.order) assert.equal(copied.pages[id].db, db.id)
  }
})
test('undo a saved insertion keeps record identities and sequence numbers for redo', () => {
  const before: any = { pages: {}, dbs: { d: { seq: 8, order: [] } } }
  const after: any = { pages: { p: { id: 'p', db: 'd' } }, dbs: { d: { seq: 9, order: ['p'] } } }
  softUndo(after, before, { pages: { p: null } }, () => true)
  assert.ok(before.pages.p.trash > 0)
  assert.deepEqual(before.dbs.d, after.dbs.d)
  assert.equal(after.pages.p.trash, undefined)
})
test('undo before persistence removes only the local creation', () => {
  const before = { pages: {}, dbs: {} }
  const after = { pages: { p: { id: 'p' } }, dbs: {} }
  softUndo(after, before, { pages: { p: null } }, () => false)
  assert.deepEqual(before, { pages: {}, dbs: {} })
})
test('diff preview preserves both texts including CJK and Unicode emoji', () => {
  for (const [a, b] of [
    ['', '新增'],
    ['蓝鸟计划完成', '白鹭计划完成了'],
    ['🦉☕咖啡', '🦉🌱咖啡馆'],
    ['不变', '不变'],
    ['x'.repeat(4500), 'y'.repeat(9000)],
  ]) {
    const parts = textDifference(a, b)
    assert.equal(
      parts
        .filter((p) => p.style !== 'ins')
        .map((p) => p.text)
        .join(''),
      a,
    )
    assert.equal(
      parts
        .filter((p) => p.style !== 'del')
        .map((p) => p.text)
        .join(''),
      b,
    )
  }
})
test('import remaps links in simple tables and detaches identity and agent bindings', () => {
  let id = 0
  const mention =
    '<span data-person="u1" contenteditable="false">@甲</span> <span data-bl-private="0">无权限的页面</span>'
  const source = {
    pages: {
      a: {
        id: 'a',
        blocks: [
          { type: 'callout', html: mention, agentId: 'agent-1' },
          { type: 'table', cells: [['<a href="#/b">目标</a>', mention]] },
        ],
      },
      b: { id: 'b', blocks: [] },
    },
    dbs: {},
  }
  const copy = privateCopy(source, () => String(++id))
  assert.equal(copy.pages['1'].blocks[1].cells[0][0], '<a href="#/2">目标</a>')
  assert.doesNotMatch(JSON.stringify(copy), /agent-1|data-person|data-bl-private|contenteditable/)
  assert.match(JSON.stringify(copy), /@甲/)
})
test('math is a separate on-demand native MathML renderer', async () => {
  const result = await build({ entryPoints: ['client/math.ts'], bundle: true, format: 'esm', write: false })
  const { renderFormula } = await import(
    'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
  )
  const html = renderFormula(String.raw`\sqrt{2}+\frac{1}{3}`)
  assert.match(html, /<math /)
  assert.match(html, /<msqrt>/)
  assert.match(html, /<mfrac>/)
  assert.throws(() => renderFormula('x'.repeat(2049)))
  assert.throws(() => renderFormula('x^{'))
  let blocked = ''
  try {
    blocked = renderFormula(String.raw`\href{https://demo.example}{test}`)
  } catch {}
  assert.doesNotMatch(blocked, /<a |href=|<img /)
})
const previewBundle = await build({
  entryPoints: ['client/draft-model.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { previewModel } = await import(
  'data:text/javascript;base64,' + Buffer.from(previewBundle.outputFiles[0].contents).toString('base64')
)

test('inline list preview uses the real first view ID and updates it in place', () => {
  const doc = { pages: {}, dbs: {} }
  const view = { id: 'first', layout: 'list', name: '列表' }
  const creation = { tool: 'create_database', target: 'page', database: 'd', arguments: { title: '问题' }, view }
  const preview = previewModel(doc, 'd', [creation])
  assert.equal(preview.active.layout, 'list')
  const update = { tool: 'update_view', database: 'd', arguments: { view_id: 'first' }, view: { ...view, name: '待处理' } }
  const next = previewModel(doc, 'd', [creation, update])
  assert.equal(next.views.length, 1)
  assert.equal(next.active.name, '待处理')
})

test('draft uses database filters, order, hidden columns and status defaults without mutating the document', () => {
  const doc = { pages: {}, dbs: {} }
  const ops: any[] = [
    {
      tool: 'create_database',
      target: 'page',
      database: 'd',
      arguments: { title: '项目' },
      columns: [
        { id: 'title', name: '名称', type: 'title' },
        { id: 'score', name: '分值', type: 'number' },
        {
          id: 'progress',
          name: '进度',
          type: 'status',
          options: [
            { name: '待办', color: 'blue' },
            { name: '完成', color: 'green' },
          ],
        },
      ],
    },
    {
      tool: 'create_view',
      database: 'd',
      arguments: { name: '优先级' },
      view: {
        id: 'v',
        name: '优先级',
        layout: 'board',
        group: 'progress',
        hidden: ['score'],
        sorts: [{ col: 'score', desc: true }],
        filters: [{ col: 'score', op: 'gt', value: '3' }],
      },
    },
    ...[2, 8, 12].map((n) => ({
      tool: 'create_record',
      target: 'r' + n,
      database: 'd',
      arguments: { title: '第' + n + '项', properties: { 分值: n } },
    })),
  ]
  const before = JSON.stringify({ doc, ops })
  const initial = previewModel(doc, 'd', ops)
  assert.equal(initial.rows[0].fields.progress, '待办')
  assert.deepEqual(
    initial.rows.map((x) => x.key),
    ['r2', 'r8', 'r12'],
  )
  const board = previewModel(doc, 'd', ops, 1)
  assert.equal(board.group.name, '进度')
  assert.deepEqual(
    board.columns.map((x) => x.id),
    ['title', 'progress'],
  )
  assert.deepEqual(
    board.rows.map((x) => x.key),
    ['r12', 'r8'],
  )
  assert.equal(JSON.stringify({ doc, ops }), before)
})
test('editing a row in a draft preserves existing values and references, even for multiple partial updates', () => {
  const doc = {
    dbs: {
      d: {
        id: 'd',
        page: 'host',
        title: '任务',
        columns: [
          { id: 'title', name: '标题', type: 'title' },
          { id: 'memo', name: '说明', type: 'text' },
          { id: 'done', name: '完成', type: 'check' },
        ],
        order: ['p', 'q'],
      },
    },
    pages: {
      host: {
        id: 'host',
        blocks: [{ type: 'database', db: 'd', views: [{ id: 'v', layout: 'list', name: '全表' }] }],
      },
      p: { id: 'p', db: 'd', parent: 'host', title: '第一行', props: { memo: '旧值' } },
      q: { id: 'q', db: 'd', parent: 'host', title: '第二行', props: { memo: '保留' } },
    },
  }
  const ops: any[] = [
    { tool: 'update_record', arguments: { page_id: 'p', properties: { memo: '新值' } } },
    { tool: 'update_record', arguments: { page_id: 'p', properties: { 完成: true } } },
  ]
  const original = JSON.stringify(doc)
  let model = previewModel(doc, 'd', ops)
  assert.equal(model.rows.length, 1)
  assert.equal(model.rows[0].fields.title, '第一行')
  assert.equal(model.rows[0].fields.memo, '新值')
  assert.equal(model.rows[0].raw.done, true)
  ops.push({ tool: 'update_view', arguments: { view_id: 'v', name: '列表' } })
  model = previewModel(doc, 'd', ops)
  assert.equal(model.views.length, 1)
  assert.equal(model.active.name, '列表')
  assert.equal(model.active.layout, 'list')
  assert.equal(model.rows.length, 2)
  assert.equal(model.rows[1].fields.memo, '保留')
  const create = [{ tool: 'create_view', view: { id: 'chart', layout: 'chart', name: '趋势' } }]
  const proposed = previewModel(doc, 'd', create)
  assert.deepEqual(proposed.views.map(v => v.id), ['v', 'chart'])
  assert.equal(proposed.active.id, 'chart')
  assert.equal(previewModel(doc, 'd', create, 0).active.id, 'v')
  assert.equal(JSON.stringify(doc), original)
})
test('the historical preview accepts former plans with only page and record ids', () => {
  const model = previewModel(
    { dbs: {}, pages: {} },
    'd',
    [{ tool: 'create_record', record: 'new', arguments: { database_id: 'd', title: '草稿' } }],
    9,
  )
  assert.equal(model.rows[0].fields.title, '草稿')
  assert.equal(model.idx, 0)
  assert.equal(model.changes, 1)
})
const panelBundle = await build({
  entryPoints: ['client/panels.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { paneLive, changePane, exitPane } = await import(
  'data:text/javascript;base64,' + Buffer.from(panelBundle.outputFiles[0].contents).toString('base64')
)

test('resizing long chat history preserves the first visible message without scanning every row', (t) => {
  const old = globalThis.document
  ;(globalThis as any).document = { hidden: true }
  t.after(() => {
    if (old === undefined) delete globalThis.document
    else globalThis.document = old
  })
  let height = 80,
    reads = 0
  const feed = {
    isConnected: true,
    clientHeight: 600,
    scrollTop: 130 * height + 31,
    get scrollHeight() {
      return this.children.length * height
    },
    getBoundingClientRect: () => ({ top: 50 }),
    children: [],
  }
  feed.children = Array.from({ length: 5000 }, (_, i) => ({
    parentElement: feed,
    getBoundingClientRect() {
      reads++
      const top = 50 + i * height - feed.scrollTop
      return { top, bottom: top + height }
    },
  }))
  const pane = { isConnected: true, classList: { contains: () => false }, querySelector: () => feed }
  changePane(pane, () => {
    height = 155
  })
  assert.equal(feed.scrollTop, 130 * 155 + 31)
  assert.ok(reads < 20)
  feed.scrollTop = feed.scrollHeight - feed.clientHeight - 5
  changePane(pane, () => {
    height = 80
  })
  assert.ok(feed.scrollTop >= feed.scrollHeight - feed.clientHeight)
})

test('a closing chat cannot accept responses even while the exit element is still connected', (t) => {
  const old = globalThis.matchMedia
  ;(globalThis as any).matchMedia = () => ({ matches: false })
  t.after(() => {
    if (old === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = old
  })
  let active = true,
    closing = 0
  const pane = {
    isConnected: true,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 414, height: 720 }),
    hasAttribute: (name) => name === 'data-pane' && active,
    removeAttribute: (name) => {
      if (name === 'data-pane') active = false
    },
    dispatchEvent(event) {
      assert.equal(event.type, 'bl:closing')
      assert.equal(this.isConnected, true)
      assert.equal(paneLive(this), false)
      closing++
    },
    remove() {
      this.isConnected = false
    },
  }
  assert.equal(paneLive(pane), true)
  exitPane(pane, true)
  assert.equal(closing, 1)
  assert.equal(pane.isConnected, false)
})
const contextBundle = await build({
  entryPoints: ['client/page-context.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { layoutModel, pageIntent, scopeFor, agentTurn, routineTime } = await import(
  'data:text/javascript;base64,' + Buffer.from(contextBundle.outputFiles[0].contents).toString('base64')
)
const { paneLimits } = await import(
  'data:text/javascript;base64,' + Buffer.from(panelBundle.outputFiles[0].contents).toString('base64')
)
test('current-page hints recognize short references without silently expanding the scope', () => {
  for (const prompt of [
    '整个页面啊',
    '直接设计修改就行',
    '总结一下左边的整个页面',
    '美化这个页面',
    '替我优化当前页',
    'summarize this page',
    '左边的页面',
  ])
    assert.equal(pageIntent(prompt).suggest, true, prompt)
  for (const prompt of [
    '你好',
    '请新建一个笔记页面',
    '不要读取当前页面',
    '只写一首诗',
    '帮我查找另一个页面',
    'Create a new page',
  ])
    assert.equal(pageIntent(prompt).suggest, false, prompt)
  assert.equal(pageIntent('把整个页面重新排版').layout, true)
  assert.equal(pageIntent('怎么美化整个页面').edit, false)
  assert.equal(pageIntent('把这些标题和正文重写一下').layout, false)
})
test('previewing a redesign does not mutate text or touch a linked database', () => {
  const page = {
    id: 'p',
    title: '项目',
    blocks: [
      { id: 'a', type: 'text', html: '<strong>标题</strong>' },
      { id: 'b', type: 'link', page: 'child' },
      { id: 'c', type: 'database', db: 'table', views: [{ name: '全部' }] },
    ],
  }
  const before = structuredClone(page)
  const design = layoutModel(page, [
    {
      tool: 'format_page',
      arguments: {
        page_id: 'p',
        font: 'serif',
        full: true,
        blocks: [{ block_id: 'a', type: 'h2', color: 'blue', background: true }],
        columns: [{ left: ['a'], right: ['b'] }],
      },
    },
    { tool: 'format_page', arguments: { page_id: 'other', small: true } },
  ])
  assert.deepEqual(before, page)
  assert.equal(design.blocks[0].html, before.blocks[0].html)
  assert.equal(design.blocks[0].type, 'h2')
  assert.equal(design.blocks[0].bg, true)
  assert.equal(design.blocks[1].side, 1)
  assert.equal(design.blocks[0].columns, design.blocks[1].columns)
  assert.ok(!design.small)
  assert.deepEqual(design.blocks[2], page.blocks[2])
})
test('right-side panel width limits leave space for writing and respect small screens', () => {
  for (const width of [660, 810, 988, 1135, 1394, 1910]) {
    const { min, max } = paneLimits(width)
    assert.equal(min, 322)
    assert.ok(min <= max && width - max >= 305)
    if (width >= 820) assert.ok(width - paneLimits(width, true).max >= 316)
  }
  assert.deepEqual(paneLimits(860, false, true), { min: 322, max: 808 })
})
test('sidebar follows the page and narrows to the drag selection unless the user asks for the whole page', () => {
  const selection = { page: 'one', ids: ['b1', 'b3'] }
  assert.equal(scopeFor('概括要点', 'one', null, 'follow').id, 'one')
  for (const prompt of [
    '润色这两段',
    '只改所选区块',
    '总结选中的内容',
    '把选中部分改成蓝色，整页不动',
    '解释这部分',
  ])
    assert.deepEqual(scopeFor(prompt, 'one', selection, 'follow').ids, selection.ids, prompt)
  for (const prompt of ['重新设计整个页面', '调整全页的布局', '改一下全文', 'format the whole page'])
    assert.deepEqual(scopeFor(prompt, 'one', selection, 'follow').ids, [], prompt)
  assert.deepEqual(scopeFor('改整页', 'one', selection, 'blocks').ids, selection.ids)
  assert.deepEqual(scopeFor('总结', 'two', selection, 'follow').ids, [])
  assert.equal(scopeFor('改选中的区块', 'two', selection, 'follow').missing, true)
  assert.equal(scopeFor('改选中的区块', 'one', null, 'blocks').missing, true)
  assert.equal(scopeFor('改整页', 'one', selection, 'off').id, '')
  assert.equal(scopeFor('不要发送当前页面', 'one', selection, 'follow').id, '')
  for (const task of ['请总结当前页面', '请深度剖析当前页面', '请把当前页面翻译成英语'])
    assert.equal(scopeFor(task, 'one', null, 'follow').missing, false)
})
test('a literal request prefills a local routine, questions and cancellations do not schedule anything', () => {
  const friday = new Date(2026, 11, 25, 17, 12, 31)
  for (const [text, day, h, m, interval, weekdays] of ([
    ['每周一上午九点汇总这页', 28, 9, 0, 10080, false],
    ['每个工作日早上8点半生成摘要', 28, 8, 30, 1440, true],
    ['每天晚上八点整理这页', 25, 20, 0, 1440, false],
    ['每天 00:10 生成汇报', 26, 0, 10, 1440, false],
    ['每小时检查此页', 25, 18, 0, 60, false],
    ['每周五 17:12 复盘', 32, 17, 12, 10080, false],
    ['每周二八点半汇总进度', 29, 8, 30, 10080, false],
    ['每个星期四二十三点半生成摘要', 31, 23, 30, 10080, false],
    ['每天早上八点检查晚上的任务', 26, 8, 0, 1440, false],
    ['每周工作日零点15分整理记录', 28, 0, 15, 1440, true],
  ] as any[])) {
    const scheduled = routineTime(text, friday)
    assert.equal(scheduled.requested, true, text)
    assert.deepEqual(
      [scheduled.next, scheduled.interval, scheduled.weekdays],
      [new Date(2026, 11, day, h, m).getTime(), interval, weekdays],
      text,
    )
  }
  for (const text of ['请安排任务每月1日9点提醒', '一次性定时任务，明天下午3点提醒', '每隔两天汇总进度']) {
    assert.equal(routineTime(text, friday).needsInterval, true, text)
  }
  assert.equal(routineTime('每小时检查一次进度', friday).needsInterval, false)
  for (const text of [
    '帮我把每周复盘记录整理成表格',
    '请分析每天的销售记录并列出重点',
    '把每天早上9点总结的会议纪要翻译成英文',
    '帮我写一份每周五复盘的模板',
    '怎么安排任务',
    '请暂停每天的提醒',
    '总结一下这页',
    '每天都要写文章吗？',
    '我每周一读书',
    '整理这页',
  ])
    assert.equal(routineTime(text, friday).requested, false, text)
})
test('marquee preserves column boundaries, upward drags and the blank margin', async () => {
  const { blockHits } = await import('../../public/blocks.js')
  const hits = (...rect) =>
    blockHits(
      [
        { id: 'title', left: 50, right: 420, top: 2, bottom: 20 },
        { id: 'left', left: 50, right: 220, top: 22, bottom: 40 },
        { id: 'right', left: 250, right: 420, top: 22, bottom: 40 },
        { id: 'end', left: 50, right: 420, top: 42, bottom: 60 },
      ],
      ...rect,
    ).map((b) => b.id)
  assert.deepEqual(hits(40, 1, 31, 30), ['title', 'left'])
  assert.deepEqual(hits(440, 32, 445, 13), ['title', 'right'])
  assert.deepEqual(hits(44, 21, 430, 41), ['left', 'right'])
  assert.deepEqual(hits(316, 56, 320, 33), ['right', 'end'])
  assert.deepEqual(hits(8, 88, 87, 99), [])
})
test('a stale layout preview cannot duplicate IDs or change a block outside its selection', () => {
  const page = { id: 'p', title: 'Draft', full: false,
    blocks: [{ id: 'a', html: 'first' }, { id: 'b', html: 'second' }, { id: 'c', html: 'last' }] }
  const result = layoutModel(page, [
    { tool: 'reorder_blocks', arguments: { page_id: 'p', block_ids: ['b','b','a'] } },
    { tool: 'format_page', arguments: null },
    { tool: 'format_page', arguments: { page_id: 'p', blocks: 'broken', columns: [{}] } },
    { tool: 'format_page', selection: ['b'], arguments: { page_id: 'p', full: true,
      blocks: [{ block_id: 'c', type: 'h2' }], columns: [{left:['b'],right:['a']}] } },
  ])
  assert.deepEqual(result, page)
  assert.notEqual(result.blocks[0], page.blocks[0])
})

test('a layout preview scoped to a few blocks preserves every other column and record position', () => {
  const page = {
    id: 'p',
    blocks: [
      { id: 'a', columns: 'orig', side: 0 },
      { id: 'b', columns: 'orig', side: 1 },
      { id: 'c' },
      { id: 'd' },
      { id: 'e' },
    ],
  }
  const out = layoutModel(page, [
    { tool: 'reorder_blocks', arguments: { page_id: 'p', block_ids: ['d', 'c'] }, selection: ['c', 'd'] },
    {
      tool: 'format_page',
      arguments: { page_id: 'p', columns: [{ left: ['d'], right: ['c'] }] },
      selection: ['c', 'd'],
    },
  ])
  assert.deepEqual(
    out.blocks.map((b) => b.id),
    ['a', 'b', 'd', 'c', 'e'],
  )
  assert.deepEqual(out.blocks.slice(0, 2), page.blocks.slice(0, 2))
  assert.deepEqual(
    out.blocks.slice(2, 4).map((b) => b.side),
    [0, 1],
  )
  assert.equal(page.blocks[2].columns, undefined)
})

test('all requests use one agent, independent of wording, scope and review choice', () => {
  for (const policy of ['ask', 'review', 'page', 'readonly']) {
    assert.equal(agentTurn(policy).mode, 'agent')
    assert.equal(agentTurn(policy).approval, policy)
    assert.equal(agentTurn(policy).transientReadOnly, undefined)
    for (const turn of [
      agentTurn(policy, 'answer'),
      agentTurn(policy, 'research'),
      agentTurn(policy, '', true),
    ]) {
      assert.equal(turn.mode, 'agent')
      assert.equal(turn.approval, 'readonly')
      assert.equal(turn.transientReadOnly, policy === 'readonly' ? undefined : true)
    }
  }
})

test('a casual styling request narrows the tools without changing the target or widening a selection', () => {
  for (const prompt of [
    '把这个页面做的超级美观规整 直接上手改',
    '帮我弄漂亮些',
    '请让这一页更好看',
    '把版式收拾得清爽一点',
    'Make this page look better',
    '按你的想法重新排版',
    '让左边整体更美观一点',
  ]) {
    assert.equal(pageIntent(prompt).layout, true, prompt)
    const src = scopeFor(prompt, 'doc', { page: 'doc', ids: ['a', 'c'] }, 'blocks')
    assert.equal(src.design, true)
    assert.deepEqual(src.ids, ['a', 'c'])
    assert.equal(scopeFor(prompt, 'doc', null, 'off').id, '')
  }
  for (const prompt of [
    '先不要改页面，给点布局建议',
    '怎么排版才好看？',
    '把标题改成“清爽的布局”',
    '请在页尾加一句话',
    '先帮我美化再重写正文',
    '只是问问如何做得更好看',
    'How do I redesign this page?',
  ]) {
    assert.equal(pageIntent(prompt).layout, false, prompt)
  }
})

const portraitsBuild = await build({
  entryPoints: ['client/portraits.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const art = await import(
  'data:text/javascript;base64,' + Buffer.from(portraitsBuild.outputFiles[0].contents).toString('base64')
)

test('all four avatar libraries are editable, versioned, safe SVG and retain choices on style changes', () => {
  assert.deepEqual(art.styleKeys, ['a', 'b', 'c', 'd'])
  assert.equal(art.encodeLook(art.preset(0))[0], 'a')
  const library = new Set()
  for (const style of art.styleKeys) {
    assert.equal(art.presets[style].length, 64)
    for (const code of art.presets[style]) {
      library.add(code)
      const look = art.decodeLook(code)
      assert.equal(art.encodeLook(look, style, code.endsWith('1')), code)
      for (const other of art.styleKeys) {
        assert.deepEqual(art.decodeLook(art.encodeLook(look, other, true)), look)
      }
      const src = art.portraitUrl(code)
      assert.ok(src.startsWith('data:image/svg+xml;charset=utf-8,'))
      const svg = decodeURIComponent(src.slice(src.indexOf(',') + 1))
      assert.match(svg, /^<svg /)
      assert.doesNotMatch(svg, /<(?:image|text|script|foreignObject)|\bhref=|\bon\w+=|undefined|NaN/i)
    }
    for (const [key, , options] of art.parts) {
      const palette = art.palettes[style][key]
      if (palette) assert.equal(palette.length, options.length)
      assert.throws(() => art.encodeLook({ ...art.preset(0), [key]: options.length }, style))
    }
    // Count actual distinct drawings while keeping the palette and outfit fixed.
    const drawings = new Set()
    const base = { ...art.preset(0), detail: 0 }
    for (let face = 0; face < 4; face++)
      for (let hair = 0; hair < 12; hair++)
        for (let eyes = 0; eyes < 4; eyes++)
          for (let frames = 0; frames < 3; frames++)
            for (let mouth = 0; mouth < 5; mouth++) {
              drawings.add(art.portraitSvg({ ...base, face, hair, eyes, frames, mouth }, style))
            }
    assert.equal(drawings.size, 2880, style)
  }
  assert.equal(library.size, 256)
  for (const invalid of [
    '',
    'gxx',
    'a1:fffffffffff0',
    'a1:00000000000x',
    '<svg onload="x">',
    'https://example.invalid/test',
  ]) {
    assert.equal(art.portraitUrl(invalid), '')
  }
})

test('guest appearance remains consistent across refreshes and varies even for the same base preset', () => {
  const styles = new Set()
  for (let i = 0; i < 256; i++) {
    const key = 'g' + i.toString(16).padStart(2, '0')
    const first = art.resolvePortrait(key + '000001')
    assert.ok(art.decodeLook(first))
    assert.equal(art.resolvePortrait(key + '000001'), first)
    assert.notEqual(art.resolvePortrait(key + '000002'), first)
    styles.add(first[0])
  }
  assert.equal(styles.size, 4)
})

test('functional icons and dynamic database symbols always use SVG paths or circles', () => {
  const known = new Set(iconNames)
  for (const key of [
    ...Object.keys(layouts),
    ...Object.values(types).map((t) => t[2]),
    'boundlessAI',
    'classicAgent',
    'square',
    'collaboration',
    'person',
    'mirror',
    'shuffle',
  ]) {
    assert.ok(known.has(key), key)
  }
  class Element {
    namespaceURI: any; name: any; attributes: Record<string, any>; children: any[];
    constructor(namespaceURI: any, name: any) {
      this.namespaceURI = namespaceURI
      this.name = name
      this.attributes = {}
      this.children = []
    }
    setAttribute(k: string, v: string | number) {
      this.attributes[k] = String(v)
    }
    append(node) {
      this.children.push(node)
    }
  }
  const oldDocument = globalThis.document,
    oldNode = globalThis.Node
  try {
    ;(globalThis as any).Node = Element
    ;(globalThis as any).document = { createElementNS: (ns, name) => new Element(ns, name) }
    for (const key of known as Set<any>) {
      const el = icon(key, 16)
      assert.equal(el.name, 'svg', String(key))
      assert.equal(el.attributes['aria-hidden'], 'true')
      assert.ok(el.children.length > 0)
      for (const item of el.children)
        assert.ok(item.name === 'circle' || (item.name === 'path' && item.attributes.d), String(key))
    }
    for (const size of [16, 22, 24, 28, 33, 36, 46, 64]) {
      const mark = icon('boundlessAI', size)
      assert.equal(mark.attributes['data-mark'], 'dawn')
      assert.equal(mark.attributes.viewBox, '0 0 120 120')
      assert.equal(mark.attributes.width, String(size))
      assert.equal(mark.attributes.height, String(size))
      assert.equal(mark.children[0].attributes.d.match(/M/g).length, 13)
      assert.equal(mark.children.filter((node) => node.name === 'circle').length, 3)
      assert.doesNotMatch(JSON.stringify(mark), /NaN|undefined|<image|foreignObject|portraitUrl/)
    }
    const classic = icon('classicAgent', 22)
    assert.equal(classic.attributes.viewBox, '0 0 24 24')
    assert.equal(classic.attributes['data-mark'], undefined)
    assert.equal(classic.children.length, 1)
  } finally {
    if (oldDocument === undefined) delete globalThis.document
    else globalThis.document = oldDocument
    if (oldNode === undefined) delete globalThis.Node
    else globalThis.Node = oldNode
  }
})

test('whole-page roots include owned embedded databases within permission and record limits', async () => {
  const ctxBundle = await build({
    entryPoints: ['client/page-context.ts'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { ownedDatabasesForPages, expandPageSubtrees } = await import(
    'data:text/javascript;base64,' + Buffer.from(ctxBundle.outputFiles[0].contents).toString('base64')
  )
  const doc = {
    pages: {
      root: {
        id: 'root',
        blocks: [
          { type: 'page', page: 'library' },
          { type: 'page', page: 'blocked' },
        ],
      },
      library: {
        id: 'library',
        parent: 'root',
        blocks: [
          { type: 'text', html: 'intro' },
          { type: 'page', page: 'nested' },
          { type: 'database', db: 'db-owned' },
          { type: 'database', db: 'db-linked', linked: true },
          { type: 'database', db: 'db-other-owner' },
          { type: 'database', db: 'db-huge' },
          { type: 'database', db: 'db-trashed' },
        ],
      },
      nested: {
        id: 'nested',
        parent: 'library',
        blocks: [{ type: 'database', db: 'db-nested' }],
      },
      rec1: { id: 'rec1', parent: 'library', db: 'db-owned', blocks: [] },
      blocked: {
        id: 'blocked',
        parent: 'root',
        blocks: [{ type: 'database', db: 'db-blocked' }],
      },
      other: { id: 'other', blocks: [] },
    },
    dbs: {
      'db-owned': { id: 'db-owned', page: 'library', order: ['rec1'] },
      'db-nested': { id: 'db-nested', page: 'nested', order: ['r2'] },
      'db-linked': { id: 'db-linked', page: 'other', order: ['r3'] },
      'db-other-owner': { id: 'db-other-owner', page: 'other', order: ['r4'] },
      'db-huge': { id: 'db-huge', page: 'library', order: Array.from({ length: 801 }, (_, i) => 'x' + i) },
      'db-trashed': { id: 'db-trashed', page: 'library', trash: true, order: ['r5'] },
      'db-blocked': { id: 'db-blocked', page: 'blocked', order: ['r6'] },
    },
  }
  assert.deepEqual(ownedDatabasesForPages(doc, { blocked: true }, ['library', 'blocked']), ['db-owned'])
  assert.deepEqual(ownedDatabasesForPages(doc, {}, ['library'], ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'], 6), [
    'm1',
    'm2',
    'm3',
    'm4',
    'm5',
    'm6',
  ])
  const expanded = expandPageSubtrees(doc, { blocked: true }, ['root'], ['root'])
  assert.deepEqual(expanded.pages, ['root', 'library', 'nested'])
  assert.deepEqual(expanded.dbs, ['db-owned', 'db-nested'])
})

test('only full page roots expand; manual pages, mentions, blocks and layout never import tables', async () => {
  const out = await build({
    entryPoints: ['client/page-context.ts'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { requestScope, requestsLinkedView } = await import(
    'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64')
  )
  const pages = {},
    dbs = {}
  const add = (id: any, parent?: any) => {
    pages[id] = { id, parent, blocks: [{ type: 'database', db: 't' + id }] }
    dbs['t' + id] = { id: 't' + id, page: id, order: [] }
  }
  add('current')
  add('mentioned')
  add('other', 'mentioned')
  const doc = { pages, dbs }
  for (let i = 0; i < 48; i++) add('child' + i, 'current')
  for (const current of ['current', '']) {
    const x = requestScope(doc, {}, current, false, ['mentioned'], [])
    assert.deepEqual(x.dbs, [])
    assert.deepEqual(x.pages, current ? [current, 'mentioned'] : ['mentioned'])
  }
  for (const s of ['用分栏，放一个菜单关联画廊和时钟', '左栏摆个关联视图', 'Place a linked gallery in this layout'])
    assert.equal(requestsLinkedView(s), true, s)
  for (const s of ['分栏，保留关联画廊', '排版时不要放关联视图', '给时钟分栏', '“放一个菜单关联画廊”这句加粗',
    '怎么放一个关联表格？', 'Do not place a linked view', '仅排版，放一个关联画廊'])
    assert.equal(requestsLinkedView(s), false, s)
  const local = requestScope(doc, {}, 'current', 'owned', ['mentioned'], [])
  assert.deepEqual(local, {pages:['current','mentioned'],dbs:['tcurrent'],omitted:0})
  assert.throws(() => requestScope(doc, {current:true}, 'current', 'owned', [], []), /不可用/)
  const x = requestScope(doc, { child1: true }, 'current', true, ['mentioned'], ['tother'])
  assert.deepEqual(x.pages.slice(0, 2), ['current', 'mentioned'])
  assert.ok(!x.pages.includes('other') && !x.pages.includes('child1'))
  assert.deepEqual(x.dbs.slice(0, 2), ['tother', 'tcurrent'])
  assert.ok(!x.dbs.includes('tmentioned'))
  assert.equal(x.pages.length, 40)
  assert.equal(x.dbs.length, 20)
  assert.ok(x.omitted > 0)
  assert.throws(() => requestScope(doc, {}, 'current', true, Object.keys(pages), []), /40/)
  assert.throws(() => requestScope(doc, {}, 'current', true, [], Object.keys(dbs)), /20/)
  assert.throws(() => requestScope(doc, { mentioned: true }, 'current', false, ['mentioned'], []), /不可用/)
})

test('a single MCP prompt targets the current app without credentials, brand-specific setup or a write probe', async () => {
  const result = await build({ entryPoints: ['client/mcp-setup.ts'], bundle: true, format: 'esm', write: false })
  const { setupPrompt } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
  const url = 'https://notes.example.org:8443/mcp'
  const prompt = setupPrompt(url)
  assert.match(prompt, /识别当前应用/)
  assert.ok(prompt.includes('https://notes.example.org:8443 ') && prompt.includes('拼接 /mcp'))
  assert.ok(!prompt.includes(url))
  assert.match(prompt, /Streamable HTTP.*DCR.*PKCE S256/)
  assert.match(prompt, /新连接的服务名为 astranoema，/)
  assert.match(prompt, /同一地址复用已有配置和授权/)
  assert.doesNotMatch(prompt, /boundless/i)
  assert.match(prompt, /同一客户端.*发起一次 OAuth/)
  assert.match(prompt, /只读调用 workspace_info/)
  assert.doesNotMatch(prompt, /Codex|Claude|Cursor|VS Code|config\.toml|secret_auth_storage|&&/)
  assert.equal(setupPrompt('http://127.0.0.1:8000/mcp'), prompt.replace('https://notes.example.org:8443', 'http://127.0.0.1:8000'))
  for (const bad of [
    'https://user:pass@host/mcp', url + '?token=123', url + '#token', 'https://host/s/key/mcp',
    'http://public.example/mcp', 'https://host/x/../mcp', url + '\n',
  ]) assert.throws(() => setupPrompt(bad))
})


test('switching the share labels leaves the effective role, inherited names and public expiry unchanged', () => {
  const info = {
    areas: { root: 'space', visible: 'shared', hidden: 'mine' },
    spaces: [{ id: 'space', name: '研发组 / Design', kind: 'space' }],
    published: { child: 5000, hidden: 1000 },
  }
  const pages = { child: { parent: 'root' } }
  const snapshot = JSON.stringify({info, pages})
  const en = (_zh, english) => english
  for (const [id, label] of [['hidden', 'Private'], ['visible', 'Shared'], ['root', '研发组 / Design'], ['child', 'Public']]) {
    const zhScope = describePageScope(info, id, 1000, pages)
    const english = describePageScope(info, id, 1000, pages, en)
    assert.equal(english.text, label)
    assert.equal(english.published, zhScope.published)
    assert.equal(english.shareIcon, zhScope.shareIcon)
    if (id === 'root' || id === 'child') assert.ok(english.tip.includes('研发组 / Design'))
  }
  assert.equal(describePageScope(info, 'child', 5000, pages, en).text, '研发组 / Design')
  assert.equal(JSON.stringify({info, pages}), snapshot)
})

test('describePageScope reflects private, shared, team space, and published states accurately', () => {
  const now = 100000
  const info = {
    areas: { p1: 'mine', p2: 'shared', p3: 'sp1', p4: 'mine', p5: 'sp1', p6: 'mine' },
    published: { p4: now + 60000, p5: now + 60000, p6: now - 1000 },
    spaces: [
      { id: 'sp1', name: '研发空间', kind: 'space' },
      { id: 'g1', name: '前端组', kind: 'group' },
    ],
  }
  assert.deepEqual(
    { ...describePageScope(info, 'p1', now) },
    { pillIcon: 'lock', shareIcon: 'lock', text: '私人', tip: '仅自己可见 · 点击共享', published: false },
  )
  assert.deepEqual(
    { ...describePageScope(info, 'p2', now) },
    { pillIcon: 'people', shareIcon: 'people', text: '共享', tip: '已与他人共享 · 点击管理分享', published: false },
  )
  assert.deepEqual(
    { ...describePageScope(info, 'p3', now) },
    { pillIcon: 'home', shareIcon: 'people', text: '研发空间', tip: '所属团队空间：研发空间 · 点击查看权限', published: false },
  )
  const pubPersonal = describePageScope(info, 'p4', now)
  assert.equal(pubPersonal.pillIcon, 'globe')
  assert.equal(pubPersonal.shareIcon, 'globe')
  assert.equal(pubPersonal.text, '已公开')
  assert.equal(pubPersonal.published, true)

  const pubSpace = describePageScope(info, 'p5', now)
  assert.equal(pubSpace.pillIcon, 'globe')
  assert.equal(pubSpace.shareIcon, 'globe')
  assert.equal(pubSpace.text, '已公开')
  assert.equal(pubSpace.published, true)
  assert.match(pubSpace.tip, /研发空间/)

  // Expired public link falls back to private
  const expired = describePageScope(info, 'p6', now)
  assert.equal(expired.pillIcon, 'lock')
  assert.equal(expired.published, false)
})

test('marquee drag does not crash when blurring activeElement inside the document', async () => {
  const { setupSelection } = await import('../../public/blocks.js')
  const { S } = await import('../../public/state.js')

  const makeTarget = () => {
    const listeners = []
    return {
      listeners,
      addEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
        const signal = typeof opts === 'object' ? opts?.signal : undefined
        const entry = { type, fn, capture, once: !!opts?.once }
        listeners.push(entry)
        signal?.addEventListener('abort', () => {
          const i = listeners.indexOf(entry)
          if (i >= 0) listeners.splice(i, 1)
        })
      },
      removeEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
        const i = listeners.findIndex((x) => x.type === type && x.fn === fn && x.capture === capture)
        if (i >= 0) listeners.splice(i, 1)
      },
      dispatch(type, ev, phase = 'both') {
        for (const entry of [...listeners]) {
          if (entry.type !== type) continue
          if (phase === 'capture' && !entry.capture) continue
          if (phase === 'target' && entry.capture) continue
          if (entry.once) this.removeEventListener(entry.type, entry.fn, entry.capture)
          entry.fn(ev)
        }
      },
    }
  }

  const origWin = globalThis.window
  const origDoc = globalThis.document
  const origSel = globalThis.getSelection
  const origRaf = globalThis.requestAnimationFrame
  const origCaf = globalThis.cancelAnimationFrame
  const origTimeout = globalThis.setTimeout
  const timers = []

  const win = makeTarget()
  const docTarget = makeTarget()
  const removedBands = []
  let createdBand = null

  const makeEl = (tag, classes = []): any => {
    const set = new Set(classes)
    const attrs = new Map()
    const target = makeTarget()
    return {
      ...target,
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {},
      children: [],
      isConnected: true,
      scrollTop: 0,
      classList: {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        contains: (c) => set.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, v),
      getAttribute: (k) => attrs.get(k) ?? null,
      replaceChildren() {},
      append(...nodes) {
        this.children.push(...nodes)
      },
      remove() {
        removedBands.push(this)
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      contains: () => false,
      getBoundingClientRect: () => ({ top: 0, bottom: 300, left: 0, right: 600, width: 600, height: 300 }),
      hasPointerCapture: () => false,
      setPointerCapture() {},
      releasePointerCapture() {},
    }
  }

  const scroller = makeEl('div', ['scroller'])
  const docEl = makeEl('article', ['doc'])
  docEl.dataset.doc = 'p1'
  const blocksEl = makeEl('div', ['blocks'])
  const firstBlock = makeEl('div', ['block'])
  firstBlock.dataset.bid = 'b1'
  firstBlock.getBoundingClientRect = () => ({ top: 100, bottom: 128, left: 40, right: 560, width: 520, height: 28 })
  const richEl = makeEl('div', ['rich'])
  blocksEl.children = [firstBlock]
  docEl.querySelector = (sel) => (sel === '.blocks' ? blocksEl : null)
  docEl.closest = (sel) => (sel === '.scroller' ? scroller : null)
  richEl.closest = (sel) => {
    if (sel === 'article[data-doc]') return docEl
    if (sel === '.block[data-bid]') return firstBlock
    if (sel === '.rich,.caption,.simple-edit') return richEl
    return null
  }
  const activeTitle = makeEl('div', ['page-title'])
  activeTitle.blur = () => {
    // Real browsers fire capture-phase blur listeners on window when a descendant blurs.
    win.dispatch('blur', { target: activeTitle }, 'capture')
  }
  docEl.contains = (node) => node === activeTitle || node === richEl

  const formatEl = makeEl('div')
  const popEl = makeEl('div')
  const dialogEl = makeEl('div')
  const bodyEl = makeEl('body')

  ;(globalThis as any).window = win
  ;(globalThis as any).getSelection = () => ({ removeAllRanges() {} })
  globalThis.requestAnimationFrame = () => 1
  globalThis.cancelAnimationFrame = () => {}
  ;(globalThis as any).setTimeout = (fn: any) => { timers.push(fn); return timers.length }
  ;(globalThis as any).document = {
    ...docTarget,
    activeElement: activeTitle,
    body: bodyEl,
    querySelector: (sel) => {
      if (sel === '#format') return formatEl
      if (sel === '#pop') return popEl
      if (sel === '#dialog') return dialogEl
      return null
    },
    querySelectorAll: () => [],
    elementFromPoint: () => null,
    createElement: (tag) => {
      const el = makeEl(tag)
      createdBand = el
      return el
    },
  }

  const prevDoc = S.doc
  S.doc = { pages: { p1: { id: 'p1', blocks: [{ id: 'b1', type: 'text', html: '' }] } } }
  try {
    setupSelection()
    docTarget.dispatch('pointerdown', {
      isPrimary: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      target: richEl,
      clientX: 120,
      clientY: 112,
    })
    assert.doesNotThrow(() => {
      docTarget.dispatch('pointermove', {
        pointerId: 1,
        buttons: 1,
        clientX: 120,
        clientY: 150,
        cancelable: true,
        isTrusted: false,
        preventDefault() {},
      })
    })
    assert.ok(createdBand, 'marquee band created after blur without aborting')
    assert.ok(docEl.classList.contains('block-sweeping'))
    // Only real window blur (target phase, non-capture) should cancel drag
    win.dispatch('blur', { target: win }, 'target')
    assert.equal(removedBands.length, 1)
    assert.equal(removedBands[0], createdBand)
    while (timers.length) timers.shift()()
  } finally {
    S.doc = prevDoc
    globalThis.window = origWin
    globalThis.document = origDoc
    globalThis.getSelection = origSel
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCaf
    globalThis.setTimeout = origTimeout
  }
})


test('describePageScope inherits parent area for newly created unsaved subpages', () => {
  const info = {
    areas: { root: 'sp1', sharedRoot: 'shared' },
    published: {},
    spaces: [{ id: 'sp1', name: '产品空间', kind: 'space' }],
  }
  const pages = {
    root: { parent: null },
    child1: { parent: 'root' },
    child2: { parent: 'child1' },
    sharedRoot: { parent: null },
    sharedChild: { parent: 'sharedRoot' },
  }
  const spaceScope = describePageScope(info, 'child2', 1000, pages)
  assert.equal(spaceScope.pillIcon, 'home')
  assert.equal(spaceScope.shareIcon, 'people')
  assert.equal(spaceScope.text, '产品空间')

  const sharedScope = describePageScope(info, 'sharedChild', 1000, pages)
  assert.equal(sharedScope.pillIcon, 'people')
  assert.equal(sharedScope.text, '共享')
})

test('all icon() calls across web/ and client/ (including ternaries) reference valid icon names', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { parsers } = await import('prettier/plugins/typescript')
  const { printers } = await import('prettier/plugins/estree')
  const valid = new Set<string>(iconNames)
  const position = new Map([
    ['icon', 0], ['ib', 0], ['btn', 0], ['item', 0], ['submenu', 0],
    ['quiet', 2], ['action', 2], ['button', 3],
  ])
  // Inspect actual argument slots. Labels may contain calls, commas or
  // translated text, including strings that happen to look like an icon.
  type Expr = { type: string; loc: { start: { line: number } } } & (
    | { type: 'Literal'; value: unknown }
    | { type: 'ConditionalExpression'; consequent: Expr; alternate: Expr }
    | { type: 'LogicalExpression'; right: Expr }
    | { type: 'TSAsExpression' | 'TSNonNullExpression'; expression: Expr }
    | { type: 'CallExpression'; callee: { type: string; name: string }; arguments: Expr[] }
    | { type: 'Property'; computed: boolean; key: { name: string; value: string }; value: Expr }
  )
  const keys = printers.estree.getVisitorKeys
  assert.ok(keys)
  const ignored = new Set<string>()
  async function references(source: string, filepath: string) {
    const refs: { name: string; line: number }[] = []
    function literal(node?: Expr) {
      if (!node) return
      if (node.type === 'Literal' && typeof node.value === 'string' && /^[\w-]+$/.test(node.value))
        refs.push({ name: node.value, line: node.loc.start.line })
      if (node.type === 'ConditionalExpression') {
        literal(node.consequent)
        literal(node.alternate)
      }
      if (node.type === 'LogicalExpression') literal(node.right)
      if (node.type === 'TSAsExpression' || node.type === 'TSNonNullExpression') literal(node.expression)
    }
    function visit(node: Expr) {
      if (!node) return
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
        const index = position.get(node.callee.name)
        if (index !== undefined) literal(node.arguments[index])
      } else if (node.type === 'Property' && !node.computed && ['glyph', 'icon'].includes(node.key.name ?? node.key.value)) {
        literal(node.value)
      }
      for (const key of keys!(node, ignored)) {
        const child = Reflect.get(node, key)
        if (Array.isArray(child)) child.forEach(visit)
        else visit(child)
      }
    }
    visit(await parsers.typescript.parse(source, { filepath } as import('prettier').ParserOptions))
    return refs
  }
  const sample = [
    "quiet(L('拒绝', 'Decline'), () => set('dismiss', 'other'))",
    "action(L('保存', 'Save'), () => save('test'),",
    "  active ? 'check' : 'missing-icon')",
  ]
  assert.deepEqual(await references(sample.join('\n'), 'test.ts'), [
    { name: 'check', line: 3 },
    { name: 'missing-icon', line: 3 },
  ])
  for (const dir of ['web', 'client']) {
    for (const f of readdirSync(dir).filter(x => x.endsWith('.ts') && x !== 'icons.ts')) {
      const path = dir + '/' + f
      for (const { name, line } of await references(readFileSync(path, 'utf8'), path))
        assert.ok(valid.has(name), `Unknown icon '${name}' at ${path}:${line}`)
    }
  }
})

export type ComponentDOM = ReturnType<typeof componentDOM>
test('widget callbacks and settings keep the active dialog and workspace', async t => {
  const { widgetBehavior } = await import('./widget-behavior.ts')
  await widgetBehavior(t, componentDOM(t))
})

test('settings workspace sync, container-safe team history restore, Cmd+K quick actions, and slash equations are wired', async (t) => {
  const { editorFixture } = await import('./editor-fixture.ts')
  const { fixture, tick, el, dialog, popup, allNodes, textOf, find, button } = editorFixture(componentDOM(t))
  await t.test('a rename refreshes the active workspace and ignores a late identity after a switch', async () => {
    const events: string[] = []
    const { S, team, doc, info, openSettings } = fixture(body => {
      if (body.action === 'workspace-update') events.push(body.name!)
      return {}
    })
    team.flush = async () => events.push('flush')
    team.currentIdentity = async (kind: string) => {
      events.push(kind)
      return { workspace: { ...info.workspace, name: 'Updated' } }
    }
    team.refresh = async () => events.push('refresh')
    S.render = (what: string) => events.push(what)
    await openSettings('通用')
    assert.match(textOf(dialog), /侧边栏左上角/)
    const rename = (name: string) => {
      allNodes(dialog).find(node => node.getAttribute?.('aria-label') === '工作空间名称').value = name
      button('保存').click()
    }
    rename('  Changed  ')
    await tick()
    assert.deepEqual(events, ['flush', 'Changed', 'workspace', 'refresh', 'nav'])
    assert.equal(doc.name, 'Updated')
    assert.equal(S.base.name, 'Updated')
    assert.equal(info.workspace.name, 'Updated')
    let finish: (identity: object) => void
    team.currentIdentity = () => new Promise(resolve => { finish = resolve })
    rename('Previous')
    await tick()
    assert.equal(typeof finish, 'function')
    S.team = { ...team }
    finish({ workspace: { name: 'Stale' } })
    await tick()
    assert.equal(S.doc.name, 'Updated')
    assert.equal(S.base.name, 'Updated')
    assert.equal(events.at(-1), 'Previous')
  })

  await t.test('restore checks access again and preserves current containers, comments and properties', async () => {
    let verified = 0
    const { S, team, page, info } = fixture(body => {
      assert.equal(body.action, 'history')
      if (body.latest) verified++
      return { history: body.rev ? body.rev === 2 ? page : old : [{ rev: 2 }, { rev: 1 }] }
    })
    page.props.note = 'keep'
    page.comments = ['keep']
    page.blocks = [
      { id: 'child', type: 'page', page: 'child' },
      { id: 'db', type: 'database', db: 'db', views: [{ name: 'Live view' }] },
      { id: 'now', type: 'text', html: 'now' },
    ]
    S.base = structuredClone(S.doc)
    const old = { ...page, title: 'Earlier', props: {}, comments: [], blocks: [
      { id: 'before', type: 'text', html: 'then' },
      { id: 'db', type: 'database', db: 'db', views: [{ name: 'Stale view' }] },
      { id: 'gone', type: 'page', page: 'deleted' },
    ] }
    async function restore(revoke = false) {
      await team.history(page)
      find(dialog, 'history-index').children[1].click()
      await tick()
      assert.match(textOf(dialog), /Earlier/)
      button('恢复此版本').click()
      button('恢复').click()
      if (revoke) info.roles[page.id] = 1
      await tick()
    }
    await restore(true)
    assert.equal(page.title, 'Live')
    assert.equal(page.blocks[2].id, 'now')
    info.roles[page.id] = 5
    await restore()
    assert.equal(verified, 2)
    assert.equal(page.title, 'Earlier')
    assert.deepEqual(Array.from(page.blocks, (b: {id: string}) => b.id), ['before', 'db', 'child'])
    assert.equal(page.blocks[1].views[0].name, 'Live view')
    assert.equal(page.props.note, 'keep')
    assert.deepEqual(page.comments, ['keep'])
  })

  await t.test('history leaves the page intact when protected columns cannot be reconstructed', async () => {
    const { S, team, page } = fixture(body => ({
      history: body.rev ? body.rev === 2 ? page : old : [{ rev: 2 }, { rev: 1 }],
    }))
    page.blocks = [
      { id: 'left', type: 'text', html: 'Live column', columns: 'pair', side: 0 },
      { id: 'right', type: 'database', db: 'source', linked: true, columns: 'pair', side: 1 },
    ]
    S.base = structuredClone(S.doc)
    const old = { ...page, title: 'Earlier', blocks: [{ id: 'left', type: 'text', html: 'Earlier column' }] }
    let writes = 0
    team.change = () => { writes++ }
    await team.history(page)
    find(dialog, 'history-index').children[1].click()
    await tick()
    button('恢复此版本').click()
    button('恢复').click()
    await tick()
    assert.equal(writes, 0)
    assert.deepEqual(structuredClone(page), S.base.pages[page.id])
  })

  await t.test('a role-3 record remains editable without becoming a parent for moved pages', () => {
    const { S, team, page, info, newPage, canPlacePage } = fixture()
    const record = newPage('Record')
    record.db = 'data'
    S.doc.pages[record.id] = record
    info.roles[record.id] = 3
    assert.equal(team.canEdit(record), true)
    assert.equal(canPlacePage(page, record), false)
    assert.equal(team.canNew(record), false)
    info.roles[record.id] = 4
    assert.equal(canPlacePage(page, record), true)
    assert.equal(team.canNew(record), true)
    page.parent = record.id
    info.roles[record.id] = 3
    assert.equal(canPlacePage(page, null), false)
    assert.equal(canPlacePage(page, record), false)
  })

  await t.test('command search highlights a runnable action and checks permission before creation', () => {
    const { S, team, info, search, closeModal } = fixture()
    const opened: string[] = []
    S.navigate = (page: {title: string}) => opened.push(page.title)
    team.settings = () => opened.push('settings')
    search('设置')
    const quick = find(dialog, 'search-action')
    assert.ok(allNodes(quick).some(node => node.tagName === 'MARK' && textOf(node) === '设置'))
    quick.click()
    search('Denied')
    info.canCreate = false
    find(dialog, 'search-create').click()
    info.canCreate = true
    search('New task')
    find(dialog, 'search-create').click()
    assert.deepEqual(opened, ['settings', 'New task'])
    search('New task')
    assert.ok(!find(dialog, 'search-create'))
    closeModal()
  })

  await t.test('a directly shared content-only record can use text templates but cannot add databases', () => {
    const { page, info, team, templateGallery, closeModal } = fixture()
    info.roles[page.id] = 3
    info.records[page.id] = true
    assert.ok(team.canEdit(page))
    assert.equal(team.emptyChoices(page).some((row: unknown[]) => row[1] === '用 AI 创建数据库'), false)
    assert.equal(team.slash(page, page.blocks[0], true).some((cmd: {id:string}) => cmd.id === 'build'), false)
    templateGallery(page)
    assert.ok(!button('应用到当前页面').disabled)
    allNodes(dialog).find(node => node.classList?.contains('tpl-item') && textOf(node).includes('项目路线图'))!.click()
    assert.ok(button('应用到当前页面').disabled)
    assert.match(textOf(dialog), /需要页面结构编辑权限/)
    closeModal()
  })

  await t.test('CSV merge distinguishes a content projection from a real host lock', () => {
    const { S, info, page, createDB, setupTransfer } = fixture()
    setupTransfer()
    const b = createDB(S.doc, page)
    page.blocks = [b]
    page.locked = true
    info.roles[page.id] = info.dbRoles[b.db] = 3
    const ctx = {p:page,b,db:S.doc.dbs[b.db]}
    assert.equal(S.canMergeCSV(ctx),true)
    info.pageLocks = {[page.id]:true}
    assert.equal(S.canMergeCSV(ctx),false)
  })

  await t.test('template buttons recheck permission and child pages inherit full width', () => {
    const { S, info, page, pref, templateGallery, createEditorStructure } = fixture()
    templateGallery(page)
    const create = button('创建为新页面')
    const apply = button('应用到当前页面')
    info.canCreate = false
    create.click()
    assert.equal(Object.keys(S.doc.pages).length, 1)
    info.roles[page.id] = 1
    apply.click()
    assert.equal(page.blocks.length, 1)
    info.roles[page.id] = 5
    const latest = structuredClone(page)
    latest.blocks[0].html = 'Unsaved'
    S.doc.pages[page.id] = latest
    apply.click()
    assert.equal(latest.blocks[0].html, 'Unsaved')
    assert.equal(page.blocks.length, 1)
    S.doc.pages[page.id] = page
    apply.click()
    assert.ok(page.blocks.length > 1)
    info.canCreate = true
    pref.defaultFull = true
    pref.open = [page.id]
    S.navigate = (child: {id: string}) => { S.pageId = child.id }
    createEditorStructure({ blockEditable: () => true }).insertKind(page, page.blocks[0], 'page')
    const child = S.doc.pages[S.pageId]
    assert.equal(child.parent, page.id)
    assert.equal(child.full, true)
  })

  await t.test('the guest menu copies Markdown and exports the selected page', () => {
    const { S, team, info, page } = fixture()
    const actions: string[] = []
    S.copyMarkdown = (target: typeof page) => actions.push('copy:' + target.id)
    S.export = (target: typeof page) => actions.push('export:' + target.id)
    info.public = true
    for (const label of ['复制页面内容', '导出页面']) {
      team.restrictedMenu(page, el('button'), el('div'))
      button(label, popup).click()
    }
    assert.deepEqual(actions, ['copy:' + page.id, 'export:' + page.id])
  })

  await t.test('equation placement waits for confirmation and rejects a changed block', async () => {
    const { team, page, renderBlocks, closeModal } = fixture()
    const rich = find(renderBlocks(page), 'rich'), block = page.blocks[0]
    rich.isContentEditable = true
    rich.innerHTML = block.html = '/公式'
    const query = document.querySelector
    const selector = '[data-doc="' + page.id + '"] .block[data-bid="' + block.id + '"] .rich'
    Object.assign(document, {
      querySelector: (s: string) => s === selector ? rich : query(s),
      createRange: () => ({ selectNodeContents: (target: Node) => assert.equal(target, rich) }),
    })
    const equation = team.slash(page, block, true).find((cmd: {id: string}) => cmd.id === 'equation')
    assert.equal(equation.zh, '行内公式')
    equation.run()
    await tick()
    assert.equal(button('插入公式').disabled, true)
    assert.equal(block.html, '/公式')
    closeModal()
    equation.run()
    block.html = 'changed'
    await tick()
    assert.equal(dialog.children.length, 0)
  })

  await t.test('typing a divider consumes the input and leaves a new writing block', () => {
    const { page, renderBlocks, browser, pointOffset } = fixture()
    let rich = find(renderBlocks(page), 'rich')
    const setText = (value: string) => {
      rich.innerHTML = value
      rich.replaceChildren(document.createTextNode(value))
    }
    Object.assign(browser, { getSelection: () => ({
      rangeCount: 1, anchorNode: rich.firstChild, anchorOffset: rich.textContent.length,
      getRangeAt: () => ({ cloneRange: () => ({ selectNodeContents() {}, setEnd() {}, toString: () => rich.textContent }) }),
    }) })
    setText('---')
    assert.equal(pointOffset(rich, rich, 0), 0)
    assert.equal(pointOffset(rich, rich, 3), 3)
    assert.equal(pointOffset(rich, rich.firstChild, 8), 3)
    const input = new Event('input', { cancelable: true })
    rich.dispatchEvent(input)
    assert.equal(input.defaultPrevented, true)
    assert.equal(page.blocks[0].type, 'divider')
    assert.equal(page.blocks[1].type, 'text')
    // The editor can also receive a synthetic input without preventDefault.
    rich = find(renderBlocks(page), 'rich')
    setText('```')
    rich.dispatchEvent({ type: 'input' })
    assert.equal(page.blocks[1].type, 'code')
  })

  await t.test('calendar settings honor an explicit Monday over a Sunday workspace default', () => {
    const { S, page, pref, createDB, newView, col, viewSettings, dismiss } = fixture()
    const table = createDB(S.doc, page, 'Dates', [col('title'), col('date')], [newView('calendar')])
    page.blocks.push(table)
    const v = table.views[0], db = S.doc.dbs[table.db]
    const ctx = { p: page, b: table, db, v, cols: db.columns, rows: [], root: el('div') }
    const sunday = () => {
      viewSettings(ctx, el('button'))
      button('布局', popup).click()
      const value = button('周日为一周开始', popup).getAttribute('aria-checked')
      dismiss()
      return value
    }
    pref.weekStart = 0
    assert.equal(sunday(), 'true')
    v.sunday = false
    assert.equal(sunday(), 'false')
    pref.weekStart = 1
    delete v.sunday
    assert.equal(sunday(), 'false')
  })
})

test('group keys preserve full choices, people and checkbox values without changing options', async () => {
  const { groupBy, groupValue, seedForView } = await import('../../public/model.js')
  const names = ['Legal,Ops', '财务，审计']
  const tags = { id: 'tags', type: 'multi', options: names.map(name => ({ name })) }
  const person = { id: 'owner', type: 'person' }
  const check = { id: 'done', type: 'check' }
  const relation = { id: 'ref', type: 'relation', target: 'other' }
  const db = { id: 'db', columns: [tags, person, check, relation] }
  const doc = { dbs: { other: { page: 'host', order: ['target'] } }, pages: { host: { title: 'Host' }, target: { title: 'Target', db: 'other' } } }
  for (const [column, key, expected] of [
    [tags, names[0], [names[0]]], [tags, names[1], [names[1]]], [tags, '', []],
    [person, 'member', ['member']], [person, '', []], [check, 'true', true], [check, 'false', false],
    [relation, 'target', ['target']],
  ] as const) {
    const props = seedForView(doc, db, { group: column.id, filters: [] }, key)
    assert.deepEqual(props[column.id], expected)
    assert.deepEqual(groupValue(doc, column, key), expected)
    assert.deepEqual(groupBy(doc, [{ props }], column).map(([label]) => label), [key])
  }
  const filters = ['tags', 'owner', 'ref'].map((col, i) => ({
    col, op: 'contains', value: [names[0], 'member', 'target'][i],
  }))
  assert.deepEqual(seedForView(doc, db, { filters }), { tags: [names[0]], owner: ['member'], ref: ['target'] })
  assert.deepEqual(tags.options, names.map(name => ({ name })))
})

test('Iter 3 (Wave 10): bulk tag, person and date editors and property rules', async t => {
  const { bulkFields } = await import('./editor-actions.ts')
  await bulkFields(t, componentDOM(t))
})

test('Iter 4 (Wave 11): duplication, search and an editable empty restore', async t => {
  const { pageActions } = await import('./editor-actions.ts')
  await pageActions(t, componentDOM(t))
})

test('Iter 5 (Wave 12): CSV mapping, import permissions and file ownership', async t => {
  const { importActions } = await import('./editor-actions.ts')
  await importActions(t, componentDOM(t))
})

test('Iter 6 (Wave 13): privateCopy remaps relation view filters/colors, strips foreign person filters & dangling targets; softUndo guards missing indices/blocks', () => {
  let seq = 0
  const src = {
    home: 'p1',
    dbs: {
      d1: {
        id: 'd1', page: 'p1', order: ['r1'], templates: [], seq: 1,
        columns: [
          { id: 'title', type: 'title', name: 'Name', options: [] },
          { id: 'rel', type: 'relation', name: 'Rel', target: 'd1', options: [] },
          { id: 'dangling', type: 'relation', name: 'Gone', target: 'd_missing', mirror: 'm1', options: [] },
          { id: 'per', type: 'person', name: 'Owner', options: [] },
        ],
      },
    },
    pages: {
      p1: {
        id: 'p1', parent: null, title: 'DB', props: {},
        blocks: [{
          id: 'b1', type: 'database', db: 'd1',
          views: [{
            id: 'v1', layout: 'table',
            filters: [
              { col: 'rel', op: 'contains', value: 'r1' },
              { col: 'per', op: 'contains', value: 'foreign_u1' },
              { col: 'per', op: 'empty', value: '' },
              { logic: 'or', filters: [{ col: 'rel', op: 'contains', value: ['r1', 'missing_row'] }] },
            ],
            colors: [
              { col: 'rel', op: 'contains', value: 'r1', color: 'blue' },
              { col: 'per', op: 'contains', value: 'foreign_u1', color: 'red' },
            ],
          }],
        }],
      },
      r1: { id: 'r1', parent: null, db: 'd1', title: 'Row 1', blocks: [], props: { rel: ['r1'], per: ['foreign_u1'] } },
    },
  }
  const copied = privateCopy(src, () => 'cp_' + ++seq)
  const copiedPage: any = Object.values(copied.pages).find((x: any) => x.title === 'DB')
  const copiedRow: any = Object.values(copied.pages).find((x: any) => x.title === 'Row 1')
  const copiedDb: any = Object.values(copied.dbs)[0]
  const v = copiedPage.blocks[0].views[0]
  assert.equal(v.filters.length, 3)
  assert.equal(v.filters[0].value, copiedRow.id)
  assert.equal(v.filters[1].op, 'empty')
  assert.deepEqual(v.filters[2].filters[0].value, [copiedRow.id])
  assert.equal(v.colors.length, 1)
  assert.equal(v.colors[0].value, copiedRow.id)
  assert.equal('target' in copiedDb.columns[2], false)
  assert.equal('mirror' in copiedDb.columns[2], false)

  const after: any = {
    pages: { p1: { id: 'p1', blocks: [] }, r3: { id: 'r3', db: 'd1', blocks: [], props: {} } },
    dbs: { d1: { id: 'd1', page: 'p1', order: ['r1', 'r2'], templates: [], seq: 3 } },
  }
  const before: any = {
    pages: { p1: { id: 'p1', blocks: [] } },
    dbs: { d1: { id: 'd1', page: 'p1', order: ['r1', 'r2'], templates: [], seq: 2 } },
  }
  softUndo(after, before, { pages: { r3: null } }, () => true)
  assert.deepEqual(before.dbs.d1.order, ['r1', 'r2', 'r3'])

  const after2: any = { pages: { p1: { id: 'p1', blocks: [] } }, dbs: { d2: { id: 'd2', page: 'p1', order: [], templates: [] } } }
  const before2: any = { pages: { p1: { id: 'p1', blocks: [] } }, dbs: {} }
  softUndo(after2, before2, { dbs: { d2: null } }, () => true)
  assert.equal(before2.dbs.d2.removed, undefined)
})

test('Iter 8 (Wave 15): previewModel handles flat add_property and filters unknown view columns', async () => {
  const out = await build({
    entryPoints: ['client/draft-model.ts'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { previewModel } = await import(
    'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64')
  )
  const doc = { pages: {}, dbs: {} }
  const flat = previewModel(doc, 'd1', [
    { tool: 'add_property', arguments: { name: 'Score', type: 'number' } },
  ])
  assert.ok(flat.schema.some((c: any) => c.name === 'Score' && c.type === 'number'))

  const viewModel = previewModel(doc, 'd1', [
    { tool: 'create_database', arguments: { title: 'Tasks', columns: [{ name: 'Owner', type: 'person' }] } },
    {
      tool: 'create_view',
      arguments: {
        name: 'Filtered',
        layout: 'table',
        filters: [{ property: 'Ghost', op: 'eq', value: 'x' }],
        sorts: [{ property: 'Ghost', desc: false }],
        hidden: ['Ghost'],
      },
    },
  ], 1)
  assert.deepEqual(viewModel.active.filters, [])
  assert.deepEqual(viewModel.active.sorts, [])
  assert.deepEqual(viewModel.active.hidden, [])
  assert.equal(viewModel.group?.type, 'person')
})

test('both frontend builds enforce strict checking and include their type contracts', async () => {
  const { readFileSync } = await import('node:fs')
  const webCfg = JSON.parse(readFileSync('tsconfig.web.json', 'utf8'))
  const clientCfg = JSON.parse(readFileSync('tsconfig.json', 'utf8'))
  assert.equal(webCfg.compilerOptions.moduleDetection, 'force')
  for (const [cfg, file] of [[webCfg, 'editor.ts'], [clientCfg, 'client.ts']]) {
    assert.equal(cfg.compilerOptions.strict, true)
    for (const flag of ['noUnusedParameters', 'noUnusedLocals'])
      assert.equal(cfg.compilerOptions[flag], true)
    assert.notEqual(cfg.compilerOptions.noImplicitAny, false)
    assert.notEqual(cfg.compilerOptions.skipLibCheck, true)
    assert.ok(cfg.include.includes('tests/typecheck/' + file))
  }
})

test('Iter 10 (Wave 17): UI primitives harden modal focus trap, menu Home/End, promptText async errors, sizeText bounds & panel guard text nodes', async (t) => {
  const globalKeys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'Range',
    'MutationObserver',
    'matchMedia',
    'localStorage',
    'requestAnimationFrame',
    'getComputedStyle',
    'innerWidth',
    'innerHeight',
  ] as const
  const savedGlobals: Record<string, any> = {}
  for (const k of globalKeys) savedGlobals[k] = (globalThis as any)[k]
  t.mock.timers.enable({ apis: ['setTimeout'] })

  t.after(() => {
    t.mock.timers.reset()
    for (const k of globalKeys) {
      if (savedGlobals[k] === undefined) delete (globalThis as any)[k]
      else (globalThis as any)[k] = savedGlobals[k]
    }
  })

  class FakeNode {
    nodeType = 1
    parentElement: any = null
    parentNode: any = null
    children: any[] = []
    get isConnected(): boolean {
      let cur: any = this
      while (cur) {
        if (cur === docRoot) return true
        cur = cur.parentNode || cur.parentElement
      }
      return false
    }
  }

  class FakeText extends FakeNode {
    textContent: string
    constructor(text: string) {
      super()
      this.nodeType = 3
      this.textContent = text
    }
  }

  const splitTopLevel = (sel: string, sep: string): string[] => {
    const out: string[] = []
    let depth = 0
    let quote = ''
    let start = 0
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i]
      if (quote) {
        if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") quote = ch
      else if (ch === '(' || ch === '[') depth++
      else if (ch === ')' || ch === ']') depth--
      else if (depth === 0 && ch === sep) {
        out.push(sel.slice(start, i).trim())
        start = i + 1
      }
    }
    const tail = sel.slice(start).trim()
    if (tail) out.push(tail)
    return out
  }

  const matchCompound = (el: any, compound: string): boolean => {
    if (!(el instanceof FakeElement)) return false
    let rest = compound.trim()
    while (rest.length) {
      if (rest.startsWith(':not(')) {
        let depth = 1
        let i = 5
        for (; i < rest.length && depth > 0; i++) {
          if (rest[i] === '(') depth++
          else if (rest[i] === ')') depth--
        }
        const inner = rest.slice(5, i - 1)
        if (matchSelector(el, inner)) return false
        rest = rest.slice(i)
        continue
      }
      if (rest.startsWith(':disabled')) {
        if (!el.disabled) return false
        rest = rest.slice(9)
        continue
      }
      if (rest.startsWith(':focus-visible')) {
        rest = rest.slice(14)
        continue
      }
      if (rest.startsWith('#')) {
        const m = rest.match(/^#([a-zA-Z0-9_-]+)/)
        if (!m || el.id !== m[1]) return false
        rest = rest.slice(m[0].length)
        continue
      }
      if (rest.startsWith('.')) {
        const m = rest.match(/^\.([a-zA-Z0-9_-]+)/)
        if (!m || !el.classList.contains(m[1])) return false
        rest = rest.slice(m[0].length)
        continue
      }
      if (rest.startsWith('[')) {
        const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/)
        if (!m) return false
        const [, attr, v1, v2, v3] = m
        const expected = v1 ?? v2 ?? v3
        const has = el.hasAttribute(attr)
        if (expected === undefined) {
          if (!has) return false
        } else if (!has || el.getAttribute(attr) !== expected) {
          return false
        }
        rest = rest.slice(m[0].length)
        continue
      }
      const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*)/)
      if (tagMatch) {
        if (el.tagName !== tagMatch[1].toUpperCase()) return false
        rest = rest.slice(tagMatch[0].length)
        continue
      }
      return false
    }
    return true
  }

  const matchComplex = (el: any, complex: string): boolean => {
    const parts: { comb: ' ' | '>'; sel: string }[] = []
    let buf = ''
    let depth = 0
    let quote = ''
    let comb: ' ' | '>' = ' '
    for (let i = 0; i < complex.length; i++) {
      const ch = complex[i]
      if (quote) {
        buf += ch
        if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        buf += ch
      } else if (ch === '(' || ch === '[') {
        depth++
        buf += ch
      } else if (ch === ')' || ch === ']') {
        depth--
        buf += ch
      } else if (depth === 0 && (ch === '>' || /\s/.test(ch))) {
        if (buf.trim()) {
          parts.push({ comb, sel: buf.trim() })
          buf = ''
          comb = ' '
        }
        if (ch === '>') comb = '>'
      } else {
        buf += ch
      }
    }
    if (buf.trim()) parts.push({ comb, sel: buf.trim() })
    if (!parts.length) return false
    if (!matchCompound(el, parts[parts.length - 1].sel)) return false
    let cur = el
    for (let i = parts.length - 1; i > 0; i--) {
      const needComb = parts[i].comb
      const prevSel = parts[i - 1].sel
      if (needComb === '>') {
        cur = cur.parentElement
        if (!cur || !matchCompound(cur, prevSel)) return false
      } else {
        let p = cur.parentElement
        let found = false
        while (p) {
          if (matchCompound(p, prevSel)) {
            cur = p
            found = true
            break
          }
          p = p.parentElement
        }
        if (!found) return false
      }
    }
    return true
  }

  const matchSelector = (el: any, selector: string): boolean =>
    splitTopLevel(selector, ',').some((part) => matchComplex(el, part))

  type Listener = { type: string; fn: (e: any) => void; capture: boolean }

  class FakeElement extends FakeNode {
    tagName: string
    id = ''
    className = ''
    value = ''
    type = ''
    disabled = false
    hidden = false
    inert = false
    offsetHeight = 24
    offsetWidth = 100
    clientWidth = 100
    clientHeight = 24
    scrollHeight = 24
    dataset: Record<string, string> = {}
    attributes: Record<string, string> = {}
    style: Record<string, any> = {
      setProperty(k: string, v: string) {
        this[k] = v
      },
      removeProperty(k: string) {
        delete this[k]
      },
    }
    listeners: Listener[] = []
    _rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } = {
      left: 0,
      top: 0,
      right: 100,
      bottom: 24,
      width: 100,
      height: 24,
    }
    classList: any

    constructor(tag: string) {
      super()
      this.tagName = tag.toUpperCase()
      this.classList = {
        add: (...names: string[]) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean))
          names.forEach((n) => set.add(n))
          this.className = [...set].join(' ')
        },
        remove: (...names: string[]) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean))
          names.forEach((n) => set.delete(n))
          this.className = [...set].join(' ')
        },
        toggle: (name: string, force?: boolean) => {
          const has = this.classList.contains(name)
          const on = force === undefined ? !has : !!force
          if (on) this.classList.add(name)
          else this.classList.remove(name)
          return on
        },
        contains: (name: string) => this.className.split(/\s+/).filter(Boolean).includes(name),
      }
    }

    get tabIndex(): number {
      if (this.hasAttribute('tabindex')) return Number(this.getAttribute('tabindex'))
      if (['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName)) return 0
      if (this.tagName === 'A' && this.hasAttribute('href')) return 0
      return -1
    }

    get firstChild(): any {
      return this.children[0] ?? null
    }
    get firstElementChild(): any {
      return this.children.find((c) => c instanceof FakeElement) ?? null
    }

    setAttribute(k: string, v: string) {
      const val = String(v)
      this.attributes[k] = val
      if (k === 'id') this.id = val
      if (k === 'class') this.className = val
      if (k === 'hidden') this.hidden = true
      if (k === 'inert') this.inert = true
      if (k === 'type') this.type = val
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
        this.dataset[camel] = val
      }
    }
    getAttribute(k: string): string | null {
      if (k === 'hidden' && this.hidden) return ''
      if (k === 'inert' && this.inert) return ''
      if (k === 'class') return this.className
      return k in this.attributes ? this.attributes[k] : null
    }
    hasAttribute(k: string): boolean {
      if (k === 'hidden') return this.hidden || 'hidden' in this.attributes
      if (k === 'inert') return this.inert || 'inert' in this.attributes
      return k in this.attributes
    }
    removeAttribute(k: string) {
      delete this.attributes[k]
      if (k === 'hidden') this.hidden = false
      if (k === 'inert') this.inert = false
    }
    toggleAttribute(k: string, force?: boolean) {
      const on = force === undefined ? !this.hasAttribute(k) : !!force
      if (on) this.setAttribute(k, '')
      else this.removeAttribute(k)
      return on
    }
    append(...nodes: any[]) {
      for (const n of nodes) {
        if (n == null || n === false) continue
        const child = typeof n === 'string' || typeof n === 'number' ? new FakeText(String(n)) : n
        if (child.parentElement) child.remove?.()
        child.parentElement = this
        child.parentNode = this
        this.children.push(child)
      }
    }
    replaceChildren(...nodes: any[]) {
      for (const c of this.children) {
        c.parentElement = null
        c.parentNode = null
      }
      this.children = []
      this.append(...nodes)
    }
    remove() {
      const p = this.parentElement
      if (!p) return
      const idx = p.children.indexOf(this)
      if (idx >= 0) p.children.splice(idx, 1)
      this.parentElement = null
      this.parentNode = null
    }
    contains(node: any): boolean {
      let cur = node
      while (cur) {
        if (cur === this) return true
        cur = cur.parentNode || cur.parentElement
      }
      return false
    }
    matches(sel: string): boolean {
      return matchSelector(this, sel)
    }
    closest(sel: string): any {
      let cur: any = this
      while (cur) {
        if (cur instanceof FakeElement && matchSelector(cur, sel)) return cur
        cur = cur.parentElement
      }
      return null
    }
    querySelectorAll(sel: string): any[] {
      const out: any[] = []
      const walk = (node: any) => {
        for (const c of node.children || []) {
          if (c instanceof FakeElement) {
            if (matchSelector(c, sel)) out.push(c)
            walk(c)
          }
        }
      }
      walk(this)
      return out
    }
    querySelector(sel: string): any {
      return this.querySelectorAll(sel)[0] ?? null
    }
    getBoundingClientRect() {
      return this._rect
    }
    getClientRects() {
      return this.offsetHeight > 0 ? [this._rect] : []
    }
    focus() {
      doc.activeElement = this
    }
    select() {}
    scrollIntoView() {}
    click() {
      this.dispatchEvent(makeEvent('click', { target: this, bubbles: true, cancelable: true }))
    }
    addEventListener(type: string, fn: any, opts?: any) {
      const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
      this.listeners.push({ type, fn, capture })
    }
    removeEventListener(type: string, fn: any, opts?: any) {
      const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
      const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)
      if (idx >= 0) this.listeners.splice(idx, 1)
    }
    dispatchEvent(ev: any) {
      ev.target ||= this
      const chain: any[] = []
      let cur: any = this
      while (cur) {
        chain.push(cur)
        cur = cur.parentElement
      }
      chain.push(doc, win)
      for (const node of [...chain].reverse()) {
        for (const l of [...(node.listeners || [])]) {
          if (l.type === ev.type && l.capture && !ev._stoppedImmediate) l.fn(ev)
        }
      }
      for (const node of chain) {
        if (ev._stopped) break
        for (const l of [...(node.listeners || [])]) {
          if (l.type === ev.type && !l.capture && !ev._stoppedImmediate) l.fn(ev)
        }
        if (!ev.bubbles) break
      }
      return !ev.defaultPrevented
    }
  }

  class FakeHTMLElement extends FakeElement {}
  class FakeHTMLInputElement extends FakeHTMLElement {}
  class FakeRange {}
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const makeEvent = (type: string, init: Record<string, any> = {}) => {
    const ev: any = {
      type,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      _stopped: false,
      _stoppedImmediate: false,
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true
      },
      stopPropagation() {
        this._stopped = true
      },
      stopImmediatePropagation() {
        this._stopped = true
        this._stoppedImmediate = true
      },
      ...init,
    }
    return ev
  }

  const makeTarget = () => {
    const listeners: Listener[] = []
    return {
      listeners,
      addEventListener(type: string, fn: any, opts?: any) {
        const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
        listeners.push({ type, fn, capture })
      },
      removeEventListener(type: string, fn: any, opts?: any) {
        const capture = typeof opts === 'boolean' ? opts : !!opts?.capture
        const idx = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)
        if (idx >= 0) listeners.splice(idx, 1)
      },
      dispatchEvent(ev: any) {
        ev.target ||= this
        for (const l of [...listeners]) {
          if (l.type === ev.type && l.capture && !ev._stoppedImmediate) l.fn(ev)
        }
        if (!ev._stopped) {
          for (const l of [...listeners]) {
            if (l.type === ev.type && !l.capture && !ev._stoppedImmediate) l.fn(ev)
          }
        }
        return !ev.defaultPrevented
      },
    }
  }

  const textOf = (node: any): string => {
    if (!node) return ''
    if (node instanceof FakeText) return node.textContent
    return (node.children || []).map(textOf).join('')
  }

  const docRoot = new FakeHTMLElement('html')
  const body = new FakeHTMLElement('body')
  const dialogHost = new FakeHTMLElement('div')
  dialogHost.setAttribute('id', 'dialog')
  const popHost = new FakeHTMLElement('div')
  popHost.setAttribute('id', 'pop')
  const formatHost = new FakeHTMLElement('div')
  formatHost.setAttribute('id', 'format')
  const toastHost = new FakeHTMLElement('div')
  toastHost.setAttribute('id', 'toast')
  const tooltipHost = new FakeHTMLElement('div')
  tooltipHost.setAttribute('id', 'tooltip')
  tooltipHost.hidden = true
  body.append(dialogHost, popHost, formatHost, toastHost, tooltipHost)
  docRoot.append(body)

  const win: any = Object.assign(makeTarget(), {
    innerWidth: 1024,
    innerHeight: 768,
  })
  const doc: any = Object.assign(makeTarget(), {
    hidden: true,
    documentElement: docRoot,
    body,
    activeElement: body,
    createElement: (tag: string) =>
      tag.toLowerCase() === 'input' ? new FakeHTMLInputElement('input') : new FakeHTMLElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeHTMLElement(tag),
    querySelector: (sel: string) => docRoot.querySelector(sel),
    querySelectorAll: (sel: string) => docRoot.querySelectorAll(sel),
  })

  ;(globalThis as any).Node = FakeNode
  ;(globalThis as any).Element = FakeElement
  ;(globalThis as any).HTMLElement = FakeHTMLElement
  ;(globalThis as any).HTMLInputElement = FakeHTMLInputElement
  ;(globalThis as any).Range = FakeRange
  ;(globalThis as any).MutationObserver = FakeMutationObserver
  ;(globalThis as any).window = win
  ;(globalThis as any).document = doc
  ;(globalThis as any).innerWidth = 1024
  ;(globalThis as any).innerHeight = 768
  ;(globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  ;(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  ;(globalThis as any).requestAnimationFrame = (fn: () => void) => {
    fn()
    return 1
  }
  ;(globalThis as any).getComputedStyle = () => ({ backgroundColor: 'rgba(0,0,0,0.4)' })

  // Bundle isolated fresh module instances of public/ui.js + public/panels.js
  const uiBundle = await build({
    stdin: {
      contents: `export * from './public/ui.js'\nexport { lockPanel } from './public/panels.js'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'esm',
    write: false,
  })
  const ui = await import(
    'data:text/javascript;base64,' + Buffer.from(uiBundle.outputFiles[0].contents).toString('base64')
  )

  ui.initUI()

  // 1. sizeText bounds: non-finite, negative, zero, and ultra-large TiB clamping
  assert.equal(ui.sizeText(NaN), '0 B')
  assert.equal(ui.sizeText(-128), '0 B')
  assert.equal(ui.sizeText(0), '0 B')
  assert.equal(ui.sizeText(Infinity), '0 B')
  assert.equal(ui.sizeText(-Infinity), '0 B')
  assert.equal(ui.sizeText(512), '512 B')
  assert.equal(ui.sizeText(2048), '2.0 KiB')
  assert.equal(ui.sizeText(1024 ** 5), '1024.00 TiB')

  // 2. focusableControls includes links with href, enabled inputs/textareas/buttons and excludes disabled/inert ones
  const formHost = new FakeHTMLElement('div')
  const aValid = new FakeHTMLElement('a')
  aValid.setAttribute('href', '#target')
  const aNoHref = new FakeHTMLElement('a')
  const inpOk = new FakeHTMLInputElement('input')
  const inpDisabled = new FakeHTMLInputElement('input')
  inpDisabled.disabled = true
  const taOk = new FakeHTMLElement('textarea')
  const taDisabled = new FakeHTMLElement('textarea')
  taDisabled.disabled = true
  const btnOk = new FakeHTMLElement('button')
  const btnDisabled = new FakeHTMLElement('button')
  btnDisabled.disabled = true
  const divFocusable = new FakeHTMLElement('div')
  divFocusable.setAttribute('tabindex', '0')
  const divNegativeTab = new FakeHTMLElement('div')
  divNegativeTab.setAttribute('tabindex', '-1')
  formHost.append(aValid, aNoHref, inpOk, inpDisabled, taOk, taDisabled, btnOk, btnDisabled, divFocusable, divNegativeTab)
  body.append(formHost)
  assert.deepEqual(ui.focusableControls(formHost), [aValid, inpOk, taOk, btnOk, divFocusable])
  formHost.remove()

  // 3. Modal Tab focus trap pulls focus back inside when activeElement is outside (!inDialog) and wraps at ends
  const outsideBtn = new FakeHTMLElement('button')
  body.append(outsideBtn)
  const mFirst = new FakeHTMLElement('button')
  const mMid = new FakeHTMLElement('a')
  mMid.setAttribute('href', '#help')
  const mLast = new FakeHTMLElement('textarea')
  ui.modal([mFirst, mMid, mLast], { title: 'Focus Trap', focus: false })

  doc.activeElement = outsideBtn
  const tabFromOutside = makeEvent('keydown', { key: 'Tab', shiftKey: false })
  doc.dispatchEvent(tabFromOutside)
  assert.equal(tabFromOutside.defaultPrevented, true)
  assert.equal(doc.activeElement, mFirst)

  doc.activeElement = outsideBtn
  const shiftTabFromOutside = makeEvent('keydown', { key: 'Tab', shiftKey: true })
  doc.dispatchEvent(shiftTabFromOutside)
  assert.equal(shiftTabFromOutside.defaultPrevented, true)
  assert.equal(doc.activeElement, mLast)

  const wrapForward = makeEvent('keydown', { key: 'Tab', shiftKey: false })
  doc.dispatchEvent(wrapForward)
  assert.equal(wrapForward.defaultPrevented, true)
  assert.equal(doc.activeElement, mFirst)

  const wrapBackward = makeEvent('keydown', { key: 'Tab', shiftKey: true })
  doc.dispatchEvent(wrapBackward)
  assert.equal(wrapBackward.defaultPrevented, true)
  assert.equal(doc.activeElement, mLast)

  ui.closeModal()
  outsideBtn.remove()

  // 4. menuKeys supports Home/End jump to first/last item without hijacking inputs
  const menuRoot = new FakeHTMLElement('div')
  const searchInput = new FakeHTMLInputElement('input')
  const item0 = new FakeHTMLElement('button')
  item0.className = 'item'
  const item1 = new FakeHTMLElement('button')
  item1.className = 'item current'
  const item2 = new FakeHTMLElement('button')
  item2.className = 'item'
  menuRoot.append(searchInput, item0, item1, item2)
  body.append(menuRoot)
  ui.menuKeys(menuRoot)

  const endEv = makeEvent('keydown', { key: 'End', target: item1 })
  item1.dispatchEvent(endEv)
  assert.equal(endEv.defaultPrevented, true)
  assert.equal(item2.classList.contains('current'), true)
  assert.equal(item1.classList.contains('current'), false)
  assert.equal(doc.activeElement, item2)

  const homeEv = makeEvent('keydown', { key: 'Home', target: item2 })
  item2.dispatchEvent(homeEv)
  assert.equal(homeEv.defaultPrevented, true)
  assert.equal(item0.classList.contains('current'), true)
  assert.equal(item2.classList.contains('current'), false)
  assert.equal(doc.activeElement, item0)

  const inputHomeEv = makeEvent('keydown', { key: 'Home', target: searchInput })
  searchInput.dispatchEvent(inputHomeEv)
  assert.equal(inputHomeEv.defaultPrevented, false)
  menuRoot.remove()

  // 5. promptText catches rejected async save() and surfaces toast via fail() without unhandled rejection
  let capturedValue = ''
  ui.promptText('重命名', '新标题', async (v: string) => {
    capturedValue = v
    throw new Error('保存被拒绝')
  })
  const promptInput = dialogHost.querySelector('input')
  assert.ok(promptInput)
  promptInput.value = '异步提交值'
  const enterEv = makeEvent('keydown', { key: 'Enter', target: promptInput })
  promptInput.dispatchEvent(enterEv)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.equal(capturedValue, '异步提交值')
  assert.equal(ui.isModal(), false)
  assert.match(textOf(toastHost), /保存被拒绝/)

  // 6. Tooltip vertical clamping keeps top >= 5px even when tooltip is taller than viewport
  ;(globalThis as any).innerHeight = 40
  ;(globalThis as any).innerWidth = 300
  const tipTrigger = new FakeHTMLElement('button')
  tipTrigger.setAttribute('data-tip', '说明文字\n⌘K')
  tipTrigger._rect = { left: 100, top: 10, right: 140, bottom: 30, width: 40, height: 20 }
  tooltipHost._rect = { left: 0, top: 0, right: 120, bottom: 90, width: 120, height: 90 }
  body.append(tipTrigger)

  tipTrigger.dispatchEvent(makeEvent('pointerover', { target: tipTrigger, pointerType: 'mouse' }))
  t.mock.timers.tick(550)
  assert.equal(tooltipHost.hidden, false)
  assert.equal(tooltipHost.style.top, '5px')
  tipTrigger.remove()

  // 7. lockPanel keydown guard handles Text-node targets safely via parentElement without crashing
  const overlayPanel = new FakeHTMLElement('div')
  const outsideInput = new FakeHTMLInputElement('input')
  const textInInput = new FakeText('abc')
  outsideInput.append(textInInput)
  const outsideButton = new FakeHTMLElement('button')
  const textInButton = new FakeText('点击')
  outsideButton.append(textInButton)
  const outsidePlainDiv = new FakeHTMLElement('div')
  const textInPlainDiv = new FakeText('正文')
  outsidePlainDiv.append(textInPlainDiv)
  body.append(overlayPanel, outsideInput, outsideButton, outsidePlainDiv)

  const releaseLock = ui.lockPanel(overlayPanel)
  try {
    const evInput = makeEvent('keydown', { key: 'ArrowDown', target: textInInput, cancelable: true })
    assert.doesNotThrow(() => win.dispatchEvent(evInput))
    assert.equal(evInput.defaultPrevented, false)

    const evBtn = makeEvent('keydown', { key: ' ', target: textInButton, cancelable: true })
    assert.doesNotThrow(() => win.dispatchEvent(evBtn))
    assert.equal(evBtn.defaultPrevented, false)

    const evDiv = makeEvent('keydown', { key: 'PageDown', target: textInPlainDiv, cancelable: true })
    win.dispatchEvent(evDiv)
    assert.equal(evDiv.defaultPrevented, true)
  } finally {
    releaseLock()
  }

  const afterReleaseEv = makeEvent('keydown', { key: 'PageDown', target: textInPlainDiv, cancelable: true })
  win.dispatchEvent(afterReleaseEv)
  assert.equal(afterReleaseEv.defaultPrevented, false)
  overlayPanel.remove()
  outsideInput.remove()
  outsideButton.remove()
  outsidePlainDiv.remove()
})

test('Sidebar scroll preservation: renderSidebar captures scrollTop before replaceChildren detaches previous list', async (t) => {
  const saved: Record<string, any> = {
    document: globalThis.document,
    window: globalThis.window,
    matchMedia: globalThis.matchMedia,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    Node: globalThis.Node,
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (globalThis as any)[k]
      else (globalThis as any)[k] = v
    }
  })

  class FakeNode {}
  ;(globalThis as any).Node = FakeNode
  function makeEl(tag: string) {
    const el: any = Object.assign(new FakeNode(), {
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      style: { setProperty() {} },
      attributes: {} as Record<string, string>,
      children: [] as any[],
      scrollTop: 0,
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v)
        if (k === 'class') this.className = String(v)
        if (k.startsWith('data-')) {
          const prop = k.slice(5).replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase())
          this.dataset[prop] = String(v)
        }
      },
      getAttribute(k: string) { return this.attributes[k] ?? null },
      removeAttribute(k: string) { delete this.attributes[k] },
      hasAttribute(k: string) { return k in this.attributes },
      toggleAttribute(k: string, force?: boolean) {
        if (force === false) delete this.attributes[k]
        else this.attributes[k] = ''
      },
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() { return false },
      },
      append(...nodes: any[]) {
        for (const n of nodes.flat(Infinity)) {
          if (n == null || n === false) continue
          if (typeof n === 'object') n.parentElement = el
          this.children.push(n)
        }
      },
      replaceChildren(...nodes: any[]) {
        // Simulate real browser behavior: detaching an element resets its scrollTop to 0!
        for (const child of this.children) {
          if (child && typeof child === 'object') {
            child.parentElement = null
            child.scrollTop = 0
          }
        }
        this.children = []
        this.append(...nodes)
      },
      querySelector(sel: string): any {
        const cls = sel.startsWith('.') ? sel.slice(1) : null
        for (const child of this.children) {
          if (!child || typeof child !== 'object') continue
          if (cls && String(child.className || '').split(/\s+/).includes(cls)) return child
          const hit = child.querySelector?.(sel)
          if (hit) return hit
        }
        return null
      },
      querySelectorAll() { return [] },
      getClientRects() { return [] },
      addEventListener() {},
      removeEventListener() {},
    })
    return el
  }

  const sidebarRoot = makeEl('aside')
  const docEl = makeEl('html')
  ;(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  ;(globalThis as any).matchMedia = () => ({ matches: false })
  ;(globalThis as any).location = { origin: 'http://localhost', pathname: '/', hash: '', href: 'http://localhost/' }
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).document = {
    hidden: false,
    documentElement: docEl,
    body: makeEl('body'),
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => Object.assign(new FakeNode(), { nodeType: 3, textContent: text }),
    querySelector: (sel: string) => (sel === '#sidebar' ? sidebarRoot : null),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }

  const { S } = await import('../../public/state.js')
  const { renderSidebar } = await import('../../public/navigation.js')

  const savedDoc = S.doc
  const savedTeam = S.team
  const savedPageId = S.pageId
  t.after(() => {
    S.doc = savedDoc
    S.team = savedTeam
    S.pageId = savedPageId
  })

  S.doc = {
    version: 1,
    workspace: 'Test',
    home: 'p1',
    favorites: [],
    pages: {
      p1: { id: 'p1', title: 'Page 1', parent: null, blocks: [], order: 0 },
      p2: { id: 'p2', title: 'Page 2', parent: null, blocks: [], order: 1 },
    },
    dbs: {},
  }
  S.pageId = 'p1'

  let activeTab = 'home'
  S.team = {
    public: false,
    role: () => 5,
    info: { areas: { p1: 'private', p2: 'private' }, canCreate: true },
    workspaceButton: () => makeEl('button'),
    profileButton: () => makeEl('button'),
    sidebar: () => {
      const list = makeEl('div')
      list.className = 'side-list bl-side-list'
      list.dataset.tab = activeTab
      return { list, tabs: makeEl('div') }
    },
  }

  // Initial render on 'home' tab
  renderSidebar()
  const firstList = sidebarRoot.querySelector('.side-list')
  assert.ok(firstList)
  firstList.scrollTop = 380

  // Clicking another page re-renders sidebar on the same tab -> must keep scrollTop = 380
  S.pageId = 'p2'
  renderSidebar()
  const secondList = sidebarRoot.querySelector('.side-list')
  assert.ok(secondList)
  assert.notEqual(secondList, firstList)
  assert.equal(firstList.scrollTop, 0) // detached list was zeroed by browser
  assert.equal(secondList.scrollTop, 380)

  // Switching to another tab ('chat') -> must reset scrollTop to 0
  activeTab = 'chat'
  renderSidebar()
  const chatList = sidebarRoot.querySelector('.side-list')
  assert.equal(chatList.scrollTop, 0)
  chatList.scrollTop = 23
  activeTab = 'home'
  renderSidebar()
  assert.equal(sidebarRoot.querySelector('.side-list').scrollTop, 380)
  activeTab = 'chat'
  renderSidebar()
  assert.equal(sidebarRoot.querySelector('.side-list').scrollTop, 23)

  // Standalone mode (no S.team, undefined dataset.tab) also preserves scrollTop
  S.team = null
  renderSidebar()
  const localFirst = sidebarRoot.querySelector('.side-list')
  localFirst.scrollTop = 240
  renderSidebar()
  const localSecond = sidebarRoot.querySelector('.side-list')
  assert.equal(localFirst.scrollTop, 0)
  assert.equal(localSecond.scrollTop, 240)
})

test('Wave 19 (AI Native Charts): previewModel maps chart/chart_value/title-group and vertical column chart is supported end-to-end', async () => {
  const draftModelBundle = await build({
    entryPoints: ['client/draft-model.ts'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { previewModel } = await import(
    'data:text/javascript;base64,' + Buffer.from(draftModelBundle.outputFiles[0].contents).toString('base64')
  )
  const doc: any = { pages: {}, dbs: {} }
  const model = previewModel(doc, 'chart_db', [
    {
      tool: 'create_database',
      database: 'chart_db',
      target: 'p1',
      arguments: {
        page_id: 'p1',
        title: '季度营收',
        title_column: '季度',
        layout: 'chart',
        chart: 'column',
        group_by: '季度',
        chart_value: '营收',
        columns: [{ name: '营收', type: 'number' }],
      },
    },
    {
      tool: 'create_record',
      database: 'chart_db',
      target: 'r1',
      arguments: { database_id: 'chart_db', title: 'Q1', properties: { 营收: 120 } },
    },
    {
      tool: 'create_record',
      database: 'chart_db',
      target: 'r2',
      arguments: { database_id: 'chart_db', title: 'Q2', properties: { 营收: 260 } },
    },
  ])
  assert.equal(model.active.layout, 'chart')
  assert.equal(model.active.chart, 'column')
  assert.equal(model.group?.id, 'title')
  assert.equal(model.active.chartValue, 'field-1')
  assert.equal(model.rows.length, 2)

  // Also test create_view streaming preview with chart_value mapping
  const viewModel = previewModel(doc, 'chart_db', [
    {
      tool: 'create_database',
      database: 'chart_db',
      arguments: { title: '季度营收', title_column: '季度', columns: [{ name: '营收', type: 'number' }] },
    },
    {
      tool: 'create_view',
      database: 'chart_db',
      arguments: { database_id: 'chart_db', name: '条形图', layout: 'chart', chart: 'bar', group_by: '季度', chart_value: '营收' },
    },
  ], 1)
  assert.equal(viewModel.active.layout, 'chart')
  assert.equal(viewModel.active.chart, 'bar')
  assert.equal(viewModel.active.chartValue, 'field-1')
  assert.equal(viewModel.group?.id, 'title')

  const { planOption, promptActions } = await import('../../client/chat-view.ts')
  assert.equal(planOption(model.active.chart), '柱状图')
  assert.equal(planOption('line'), '折线图')
  const prompts: string[] = []
  const chart = promptActions(text => prompts.push(text)).find(action => action.icon === 'chart')
  assert.equal(chart?.label, '可视化')
  chart.run()
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /页面图表视图（条形图、柱状图、折线图或环形图）/)
})

function componentDOM(t: import('node:test').TestContext) {
  // Exercise notifications without holding the Node worker open for their dismissal delay.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const saved: Record<string, any> = {
    document: globalThis.document,
    window: globalThis.window,
    matchMedia: globalThis.matchMedia,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    Node: globalThis.Node,
    MutationObserver: globalThis.MutationObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (globalThis as any)[k]
      else (globalThis as any)[k] = v
    }
  })

  class FakeNode {}
  ;(globalThis as any).Node = FakeNode
  function makeEl(tag: string) {
    const el: any = Object.assign(new FakeNode(), {
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      style: { setProperty() {} },
      attributes: {} as Record<string, string>,
      children: [] as any[],
      textContent: '',
      disabled: false,
      isConnected: true,
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v)
        if (k === 'class') this.className = String(v)
        if (k.startsWith('data-')) {
          const prop = k.slice(5).replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase())
          this.dataset[prop] = String(v)
        }
      },
      getAttribute(k: string) { return this.attributes[k] ?? null },
      removeAttribute(k: string) { delete this.attributes[k] },
      hasAttribute(k: string) { return k in this.attributes },
      toggleAttribute(k: string, force?: boolean) {
        if (force === false) delete this.attributes[k]
        else this.attributes[k] = ''
      },
      classList: {
        add(...cls: string[]) { this._el.className = [this._el.className, ...cls].filter(Boolean).join(' ') },
        remove(cls: string) { this._el.className = this._el.className.split(' ').filter((c: string) => c !== cls).join(' ') },
        toggle(cls: string, on: boolean) { if (!on) this.remove(cls); else if (!this.contains(cls)) this.add(cls) },
        contains(c: string) { return this._el.className.split(/\s+/).includes(c) },
        _el: null as any,
      },
      append(...nodes: any[]) {
        for (const n of nodes) {
          if (n == null || n === false) continue
          if (typeof n === 'string' || typeof n === 'number') {
            this.children.push({ nodeType: 3, textContent: String(n) })
          } else {
            n.parentElement = this
            this.children.push(n)
          }
        }
      },
      insertBefore(node: any, before: any) {
        node.parentElement = this
        this.children.splice(this.children.indexOf(before), 0, node)
      },
      replaceWith(node: any) {
        node.parentElement = this.parentElement
        this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1, node)
        this.isConnected = false
      },
      remove() {
        this.isConnected = false
        if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1)
      },
      replaceChildren(...nodes: any[]) { this.children = []; this.append(...nodes) },
      listeners: {} as Record<string, any[]>,
      addEventListener(type: string, fn: any) { (this.listeners[type] ||= []).push(fn) },
      removeEventListener() {},
      dispatchEvent(event: Event) { for (const fn of this.listeners[event.type] || []) fn(event) },
      click() { if (!this.disabled) this.dispatchEvent(new Event('click')) },
      focus() { (document as any).activeElement = this },
      closest() { return null },
      getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 } },
      querySelector(sel: string) {
        return this.children.find((child: any) => sel === '.ic' && child.classList?.contains('ic')) || null
      },
      querySelectorAll() { return [] },
    })
    el.classList._el = el
    return el
  }
  const allNodes = (root: any): any[] => {
    const out: any[] = []
    const walk = (n: any) => {
      if (!n || typeof n !== 'object') return
      out.push(n)
      if (Array.isArray(n.children)) for (const c of n.children) walk(c)
    }
    walk(root)
    return out
  }
  const textOf = (root: any): string =>
    allNodes(root).map((n) => (n.nodeType === 3 ? n.textContent : '')).join('')

  const body = makeEl('body')
  const head = makeEl('head')
  const docEl = makeEl('html')
  const toastEl = makeEl('div')
  ;(globalThis as any).document = {
    documentElement: docEl,
    body,
    head,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (txt: string) => ({ nodeType: 3, textContent: String(txt) }),
    getElementById: (id: string) => id === 'toast' ? toastEl : null,
    querySelector: (sel: string) => sel === '#toast' ? toastEl : null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true },
  }
  ;(globalThis as any).window = { addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 800 }
  ;(globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {} })
  ;(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  ;(globalThis as any).location = { hash: '', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/' }

  return { makeEl, allNodes, textOf }
}

async function diagramDOM(t: import('node:test').TestContext) {
  const { makeEl, allNodes, textOf } = componentDOM(t)
  const { codeBlock } = await import('../../public/code-block.js')
  const { S } = await import('../../public/state.js')
  const { pref } = await import('../../public/ui.js')
  const prev = { doc: S.doc, team: S.team }
  const views = pref.diagramViews, oldTheme = pref.theme, oldLang = pref.lang
  const listeners = new Map<any, Set<Function>>()
  class Watcher {
    callback: Function
    constructor(callback: Function) { this.callback = callback }
    observe(target: any) {
      if (!listeners.has(target)) listeners.set(target, new Set())
      listeners.get(target)!.add(this.callback)
    }
    disconnect() { for (const group of listeners.values()) group.delete(this.callback) }
  }
  const notify = (target: any) => {
    for (const callback of [...(listeners.get(target) || [])]) callback([{ isIntersecting: true, removedNodes: [{}] }])
  }
  ;(globalThis as any).MutationObserver = Watcher
  ;(globalThis as any).IntersectionObserver = Watcher
  const revoked: string[] = [], copied: string[] = []
  t.mock.method(URL, 'revokeObjectURL', (url: string) => revoked.push(url))
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => copied.push(text) } })
  const roots: any[] = [], body = document.body
  t.after(() => {
    for (const root of roots) root.remove()
    notify(body)
    Object.assign(S, prev)
    Object.assign(pref, { diagramViews: views, theme: oldTheme, lang: oldLang })
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else delete (navigator as any).clipboard
  })
  Object.assign(pref, { diagramViews: {}, theme: 'dark', lang: 'zh' })
  const state = { writes: 0, role: 5 }
  S.doc = { pages: {}, dbs: {} }
  S.team = {
    role: () => state.role, canEdit: () => state.role >= 4,
    change(_label: string, apply: () => void) { state.writes++; apply() },
  }
  const requests: { text: string; dark: boolean; resolve(url: string): void; reject(error: Error): void }[] = []
  const render = (text: string, dark: boolean) => new Promise<string>((resolve, reject) => {
    requests.push({ text, dark, resolve, reject })
  })
  const mount = (id = 'page', language = 'mermaid', locked = false, blockId = 'diagram') => {
    const block = { id: blockId, type: 'code', language, html: 'sequenceDiagram<br>participant A' }
    const page = { id, locked, blocks: [block] }
    S.doc.pages[id] = page
    const editor = makeEl('div')
    editor.contentEditable = 'true'
    const root = codeBlock(page, block, editor, render)
    roots.push(root)
    const nodes = () => allNodes(root)
    return {
      root, block, editor, source: editor.parentElement,
      language: nodes().find(n => n.getAttribute?.('role') === 'combobox'),
      button: (label: string) => nodes().find(n => n.tagName === 'BUTTON' && textOf(n) === label),
      status: () => textOf(nodes().find(n => n.getAttribute?.('role') === 'status')),
      image: () => nodes().find(n => n.tagName === 'IMG'),
      remove() { root.remove(); notify(body) },
    }
  }
  return { mount, state, requests, notify, copied, revoked, pref, tick: (ms = 1) => t.mock.timers.tick(ms) }
}

test('Code toolbar searches languages, copies source, wraps lines and rechecks edit access', async t => {
  const { mount, state, copied, requests } = await diagramDOM(t)
  const { matchChoices } = await import('../../public/picker.js')
  const view = mount('first', 'Custom Language')
  assert.equal(view.language.value, 'Custom Language')
  assert.equal(view.button('预览'), undefined)
  const search = (query: string) => matchChoices(view.language.options, query, view.language.selectedIndex)
  assert.ok(search('TS').some(item => item.value === 'TypeScript'))
  assert.equal(search('流程图')[0].value, 'Mermaid')
  view.button('复制').click()
  await Promise.resolve()
  assert.deepEqual(copied, ['sequenceDiagram\nparticipant A'])
  assert.ok(view.button('复制').classList.contains('copied-ok'))
  assert.equal(view.button('换行').getAttribute('aria-pressed'), 'true')
  view.button('换行').click()
  assert.equal(view.button('换行').getAttribute('aria-pressed'), 'false')
  assert.ok(view.source.classList.contains('raw-code'))
  view.language.value = 'Mermaid'
  view.language.dispatchEvent(new Event('change'))
  assert.equal(view.block.language, 'Mermaid')
  assert.equal(view.block.html, 'sequenceDiagram<br>participant A')
  assert.equal(state.writes, 2)
  state.role = 1
  view.language.value = 'SQL'
  view.language.dispatchEvent(new Event('change'))
  assert.equal(view.block.language, 'Mermaid')
  assert.equal(state.writes, 2)
  assert.equal(requests.length, 0)
})

test('Mermaid views are lazy and local to one page and block, including in read-only mode', async t => {
  const { mount, requests, state, notify, revoked, copied, pref, tick } = await diagramDOM(t)
  state.role = 1
  const view = mount('first', 'MERMAID', true)
  const original = structuredClone(view.block)
  await Promise.resolve()
  tick(500)
  assert.equal(requests.length, 0)
  assert.ok(view.language.disabled)
  assert.equal(view.editor.contentEditable, 'false')
  assert.equal(view.button('拆分').getAttribute('aria-pressed'), 'true')
  notify(view.root)
  tick()
  assert.equal(requests[0].text, 'sequenceDiagram\nparticipant A')
  assert.equal(requests[0].dark, true)
  requests[0].resolve('blob:one')
  await Promise.resolve()
  view.image().onload()
  assert.equal(view.image().hidden, false)
  view.image().click()
  assert.equal(view.image().getAttribute('aria-pressed'), 'true')
  view.image().dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }))
  assert.equal(view.image().getAttribute('aria-pressed'), 'false')
  assert.deepEqual(view.block, original)
  const left = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowLeft' })
  view.button('拆分').dispatchEvent(left)
  assert.ok(left.defaultPrevented)
  assert.equal(document.activeElement, view.button('预览'))
  assert.ok(view.source.hidden)
  view.button('复制').click()
  await Promise.resolve()
  assert.deepEqual(copied, [requests[0].text])
  view.button('拆分').click()
  assert.equal(view.source.hidden, false)
  assert.equal(view.image().src, 'blob:one')
  assert.equal(requests.length, 1)
  view.button('换行').click()
  view.button('代码').click()
  assert.equal(view.image(), undefined)
  assert.deepEqual(revoked, ['blob:one'])
  assert.deepEqual(view.block, original)
  assert.equal(state.writes, 0)
  assert.ok(!JSON.stringify(pref.diagramViews).includes('sequenceDiagram'))
  view.remove()
  const reopened = mount('first'), other = mount('second')
  assert.equal(reopened.button('代码').getAttribute('aria-pressed'), 'true')
  assert.equal(other.button('拆分').getAttribute('aria-pressed'), 'true')
  await Promise.resolve()
  notify(reopened.root)
  tick(500)
  assert.equal(requests.length, 1)
  reopened.remove()
  assert.equal(mount('first', 'mmd', true, 'other').button('拆分').getAttribute('aria-pressed'), 'true')
})

test('Mermaid drops stale renders, keeps source on errors and revokes blob URLs on replacement and disposal', async t => {
  const { mount, requests, notify, revoked, tick } = await diagramDOM(t)
  const view = mount()
  await Promise.resolve()
  notify(view.root)
  tick()
  view.button('预览').click()
  for (const value of ['A', 'AB', 'ABC']) {
    view.block.html = value
    view.editor.dispatchEvent(new Event('input'))
    tick(70)
  }
  assert.equal(requests.length, 1)
  requests[0].resolve('blob:obsolete')
  await Promise.resolve()
  assert.deepEqual(revoked, ['blob:obsolete'])
  assert.equal(view.image(), undefined)
  tick(300)
  assert.equal(requests[1].text, 'ABC')
  requests[1].reject(Error('Parse error on line 2 near private content'))
  await Promise.resolve()
  assert.equal(view.source.hidden, false)
  assert.equal(view.block.html, 'ABC')
  assert.match(view.status(), /第 2 行/)
  assert.doesNotMatch(view.status(), /private content/)
  assert.equal(view.image(), undefined)
  view.button('重试').click()
  tick()
  requests[2].resolve('blob:broken')
  await Promise.resolve()
  view.image().onerror()
  assert.equal(view.source.hidden, false)
  view.block.html = 'remote edit'
  notify(view.editor)
  tick(300)
  assert.equal(requests[3].text, 'remote edit')
  requests[3].resolve('blob:remote')
  await Promise.resolve()
  view.image().onload()
  document.documentElement.dataset.theme = 'light'
  notify(document.documentElement)
  tick(300)
  assert.equal(requests[4].dark, false)
  assert.equal(view.image(), undefined)
  view.remove()
  requests[4].resolve('blob:late')
  await Promise.resolve()
  assert.deepEqual(revoked, ['blob:obsolete', 'blob:broken', 'blob:remote', 'blob:late'])
  assert.equal(view.image(), undefined)
})

test('Mermaid waits for composition, rejects non-blob images and releases a displayed diagram on removal', async t => {
  const { mount, requests, notify, revoked, state, tick } = await diagramDOM(t)
  const view = mount()
  view.block.html = ''
  await Promise.resolve()
  notify(view.root)
  tick(300)
  assert.equal(requests.length, 0)
  view.editor.dispatchEvent(new Event('compositionstart'))
  view.block.html = 'flowchart TD<br>A[开始]'
  view.editor.dispatchEvent(new Event('input'))
  tick(500)
  assert.equal(requests.length, 0)
  view.editor.dispatchEvent(new Event('compositionend'))
  tick(300)
  assert.equal(requests[0].text, 'flowchart TD\nA[开始]')
  requests[0].resolve('https://example.invalid/blocked.svg')
  await Promise.resolve()
  assert.equal(view.image(), undefined)
  assert.equal(view.source.hidden, false)
  view.button('重试').click()
  tick()
  requests[1].resolve('blob:mounted')
  await Promise.resolve()
  view.image().onload()
  view.remove()
  assert.deepEqual(revoked, ['blob:mounted'])
  const pending = mount('other')
  await Promise.resolve()
  notify(pending.root)
  tick()
  state.role = 0
  requests[2].resolve('blob:revoked')
  await Promise.resolve()
  assert.equal(pending.image(), undefined)
  assert.deepEqual(revoked, ['blob:mounted', 'blob:revoked'])
})

test('Manual chart UX: slash keywords, configureView defaults, inline controls, and empty-state sample seeding', async (t) => {
  const { allNodes, textOf } = componentDOM(t)
  const { chartTypeForQuery, configureView } = await import('../../public/editor.js')
  const { renderLayout } = await import('../../public/layouts.js')
  const { S } = await import('../../public/state.js')
  const { col, createDB, newPage } = await import('../../public/model.js')

  assert.equal(chartTypeForQuery('柱状图'), 'column')
  assert.equal(chartTypeForQuery('column'), 'column')
  assert.equal(chartTypeForQuery('图表'), 'column')
  assert.equal(chartTypeForQuery(''), 'column')
  assert.equal(chartTypeForQuery('条形图'), 'bar')
  assert.equal(chartTypeForQuery('bar'), 'bar')
  assert.equal(chartTypeForQuery('折线图'), 'line')
  assert.equal(chartTypeForQuery('line'), 'line')
  assert.equal(chartTypeForQuery('环形图'), 'donut')
  assert.equal(chartTypeForQuery('饼图'), 'donut')
  assert.equal(chartTypeForQuery('pie'), 'donut')

  // configureView on a minimal DB adds a select category column and defaults to column chart
  const minimalDb: any = { id: 'db-min', columns: [col('title', '名称')] }
  const minView = configureView(minimalDb, 'chart')
  assert.equal(minView.layout, 'chart')
  assert.equal(minView.chart, 'column')
  assert.equal(minimalDb.columns.length, 2)
  assert.equal(minimalDb.columns[1].type, 'select')
  assert.equal(minimalDb.columns[1].options.length, 3)
  assert.equal(minView.group, minimalDb.columns[1].id)

  // configureView on an existing DB auto-selects existing select & number columns and respects opts.chart
  const salesCat = col('select', '渠道', undefined, { options: [{ name: '线上', color: 'blue' }] })
  const salesNum = col('number', '销售额')
  const existingDb: any = { id: 'db-sales', columns: [col('title', '项目'), salesCat, salesNum] }
  const donutView = configureView(existingDb, 'chart', '环形图', { chart: 'donut' })
  assert.equal(donutView.chart, 'donut')
  assert.equal(donutView.group, salesCat.id)
  assert.equal(donutView.chartValue, salesNum.id)

  // Behavioral test of renderLayout(ctx) for chart: empty state, sample seeding, filtered empty, populated, and locked
  const savedDoc = S.doc
  const savedRender = S.render
  const savedCommit = S.commit
  const savedTeam = S.team
  t.after(() => {
    S.doc = savedDoc
    S.render = savedRender
    S.commit = savedCommit
    S.team = savedTeam
  })
  const savedContext = S.context
  t.after(() => { S.context = savedContext })
  S.team = { info: {readOnly:{}}, change(_label: any, fn: any) { fn() }, columnLocked: () => false, flush: async () => {} }
  const page = newPage('图表测试页')
  S.doc = { schema: 1, name: '无界笔记', home: page.id, pages: { [page.id]: page }, dbs: {}, favorites: [] }
  S.render = () => {}
  S.commit = () => {}
  const catCol = col('select', '分类', undefined, { options: [{ name: '分类 A', color: 'blue' }, { name: '分类 B', color: 'green' }, { name: '分类 C', color: 'orange' }] })
  const valCol = col('number', '数值')
  const dbBlock = createDB(S.doc, page, '示例图表', [col('title', '名称'), catCol, valCol])
  const db = S.doc.dbs[dbBlock.db]
  const chartView = configureView(db, 'chart', '柱状图', { chart: 'column' })
  dbBlock.views = [chartView, { id: 'v-tbl', name: '数据表', layout: 'table', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} }]

  const makeCtx = (rows: any[], extra: Record<string, any> = {}) => ({
    p: page,
    b: dbBlock,
    v: chartView,
    db,
    rows,
    cols: db.columns,
    locked: false,
    configLocked: false,
    add() {},
    open() {},
    ...extra,
  })

  // 1. Truly empty DB shows inline quick controls + 3 onboarding buttons
  const ctx = { ...makeCtx([]), root: { isConnected: true } }
  S.context = (id: string) => id === dbBlock.id ? ctx : null
  const emptyPanel = renderLayout(ctx)
  const emptyNodes = allNodes(emptyPanel)
  assert.ok(emptyNodes.some((n) => n.dataset?.chartControl === 'type'))
  assert.ok(emptyNodes.some((n) => n.dataset?.chartControl === 'group'))
  assert.ok(emptyNodes.some((n) => n.dataset?.chartControl === 'measure'))
  const sampleBtn = emptyNodes.find((n) => n.tagName === 'BUTTON' && textOf(n).includes('填入示例数据'))
  assert.ok(sampleBtn, 'Empty chart should expose sample data button')
  assert.ok(emptyNodes.some((n) => n.tagName === 'BUTTON' && textOf(n).includes('切到数据表录入')))

  // A locked view cannot append samples. A stale button cannot seed after a redraw.
  const noRows = allNodes(renderLayout(makeCtx([], { orderLocked: true })))
  assert.ok(!noRows.some(n => n.tagName === 'BUTTON' && textOf(n).includes('填入示例数据')))
  ctx.root.isConnected = false
  for (const fn of (sampleBtn.listeners.click || [])) fn({ stopPropagation() {} })
  if (typeof sampleBtn.onclick === 'function') sampleBtn.onclick({ stopPropagation() {} })
  assert.equal(db.order.length, 0)
  ctx.root.isConnected = true
  // 2. Clicking "填入示例数据" seeds 3 records with category & numeric values
  for (const fn of (sampleBtn.listeners.click || [])) fn({ stopPropagation() {} })
  if (typeof sampleBtn.onclick === 'function') sampleBtn.onclick({ stopPropagation() {} })
  assert.equal(db.order.length, 3)
  const seededRows = db.order.map((id: string) => S.doc.pages[id])
  assert.deepEqual(seededRows.map((r: any) => r.props[catCol.id]), ['分类 A', '分类 B', '分类 C'])
  assert.deepEqual(seededRows.map((r: any) => r.props[valCol.id]), [120, 185, 95])

  // 3. Filtered-empty view (db has rows, filtered rows = 0) does NOT offer sample seeding
  const filteredPanel = renderLayout(makeCtx([]))
  const filteredNodes = allNodes(filteredPanel)
  assert.ok(textOf(filteredPanel).includes('没有符合条件的记录'))
  assert.ok(!filteredNodes.some((n) => n.className?.includes('chart-empty-actions')))

  // 4. Populated chart renders .column-chart with 3 bars & inline controls; configLocked hides controls
  const populatedPanel = renderLayout(makeCtx(seededRows))
  const popNodes = allNodes(populatedPanel)
  assert.ok(popNodes.some((n) => n.className?.includes('column-chart')))
  assert.equal(popNodes.filter((n) => n.className?.includes('col-item')).length, 3)

  const lockedPanel = renderLayout(makeCtx(seededRows, { configLocked: true }))
  assert.ok(!allNodes(lockedPanel).some((n) => n.className?.includes('chart-controls')))
})

test('the preview uses the proposed record title, including stored plans with null title fields', () => {
  const doc = {
    dbs: {
      d: {
        id: 'd',
        page: 'host',
        title: 'Queue',
        order: ['r'],
        columns: [
          { id: 'title', name: '任务名称', type: 'title' },
          { id: 'memo', name: '说明', type: 'text' },
        ],
      },
    },
    pages: {
      host: {
        id: 'host',
        blocks: [{ type: 'database', db: 'd', views: [{ id: 'table', layout: 'table', name: 'View' }] }],
      },
      r: { id: 'r', db: 'd', parent: 'host', title: 'Before', props: { memo: 'memo' } },
    },
  }
  const update = (
    properties: Record<string, unknown>,
    fields?: Record<string, unknown>,
    title?: string,
  ) => ({
    tool: 'update_record',
    target: 'r',
    database: 'd',
    arguments: { page_id: 'r', properties, title },
    fields,
  })
  for (const [op, expected] of [
    [update({ 任务名称: 'After' }, { title: null }), 'After'],
    [update({ title: 'By id' }, undefined), 'By id'],
    [update({ 任务名称: 'Raw' }, { title: 'Normalized' }), 'Normalized'],
    [update({ 任务名称: null }, { title: '' }), ''],
    [update({ memo: 'Revised' }, undefined, 'Explicit title'), 'Explicit title'],
    [update({ memo: 'Revised' }, undefined), 'Before'],
  ] as const) {
    const preview = previewModel(doc, 'd', [op])
    assert.equal(preview.rows[0].raw.title, expected)
    assert.equal(doc.pages.r.title, 'Before')
  }
})

test('layout preview, slots and resize keep multi-column nesting lossless', async () => {
  const { normalizeColumnGroups, sameBlockSlot } = await import('../../public/model.js')
  const { resizePair, partition, validWeights, validCardRatio } = await import('../../public/page-layout.js')
  const ids = Array.from('abcdefg')
  const page = {
    id: 'p', title: 'café', props: {},
    blocks: ids.map(id => ({id, type:'text', html:id})),
  }
  const layout = {
    page_id: page.id, full:true, showcase:true, cover_preset:3,
    columns:[
      {lanes:[['a','b','c'],['d'],['e'],['f'],['g']],widths:[40,15,15,15,15]},
      {lanes:[['a','b'],['c']],nested:true,widths:[3,2]},
      {lanes:[['a'],['b']],nested:true},
    ],
  }
  const copy = layoutModel(page,[{tool:'format_page', arguments:layout}])
  assert.equal(copy.showcase,true)
  assert.deepEqual(copy.cover,{preset:3})
  assert.equal(copy.blocks[0].columnPath.length,2)
  assert.ok(!sameBlockSlot(copy.blocks[0],copy.blocks[1]))
  const order = []
  function walk(list,depth) {
    partition(list,depth,b=>order.push(b.id),g=>g.lanes.forEach(lane=>walk(lane,depth+1)))
  }
  walk(copy.blocks,0)
  assert.deepEqual(order,ids)
  const remaining = copy.blocks.filter(b => b.id!=='a' && b.id!=='f')
  normalizeColumnGroups(remaining)
  assert.deepEqual(remaining[0].columnWidths,[40,15,15,15])
  assert.equal(remaining[0].columnPath.length,1)
  assert.equal(remaining.at(-1).side,3)
  const innerOnly = remaining.slice(0,2)
  normalizeColumnGroups(innerOnly)
  assert.deepEqual(innerOnly[0].columnWidths,[3,2])
  assert.equal(innerOnly[1].side,1)
  assert.ok(page.blocks.every(block => !Object.hasOwn(block, 'columns')))
  for(const weights of [[38,42,20],[1,1,1,1,1,1],[5,5,30,30,30]]) {
    for(let i=0;i<weights.length-1;i++){
      for(const d of [-1,0,.18,1]){
        const next=resizePair(weights,i,d)
        assert.equal(next.reduce((a,b)=>a+b,0),10000)
        assert.ok(validWeights(next))
      }
    }
  }
  assert.ok(validCardRatio('original') && validCardRatio('16:9'))
  assert.ok(!validCardRatio('0:1') && !validCardRatio('3:99'))
})

test('pending gallery, note and widget IDs survive layout projection without using live media', () => {
  const first = {id:'a',type:'text',html:'Intro'}
  const page = {id:'here', title:'Menu', blocks:[first]}
  const add = (tool, block, args, extra = {}) => ({tool, block, arguments:{page_id:'here',...args}, ...extra})
  const ops = [
    add('link_database','g',{database_id:'db'},{view:{name:'Linked',layout:'gallery'}}),
    add('append_markdown','line',{markdown:'Today',after_block_id:'a'},{blocks:['line']}),
    add('set_widget','w',{kind:'clock'}),
    add('set_widget','w',{block_id:'w',kind:'embed',url:'https://example.org'}),
    add('set_widget','ignored',{page_id:'elsewhere',kind:'calendar'}),
    add('format_page',null,{columns:[{lanes:[['a','line'],['g'],['w']],widths:[38,42,20]}]}),
  ]
  const model = layoutModel(page,ops,() => [{id:'parsed',type:'text',html:'Today'}])
  assert.deepEqual(model.blocks.map(b => [b.id,b.side]), [['a',0],['line',0],['g',1],['w',2]])
  assert.equal(model.blocks[1].html, 'Today')
  assert.equal(model.blocks[2].views[0].name, 'Linked')
  assert.equal(model.blocks[3].kind,'embed')
  assert.ok(!Object.hasOwn(model.blocks[3],'url'))
  assert.equal(layoutModel(model,ops).blocks.length,4)
  assert.deepEqual(page.blocks,[{id:'a',type:'text',html:'Intro'}])
})

test('BUG-026: undo of an imported record drops columns and option names absent from the old schema',()=>{
  const before:any={pages:{},dbs:{d:{seq:1,order:[],columns:[{id:'tags',type:'multi',options:[{name:'A'}]}]}}}
  const after:any={pages:{p:{id:'p',db:'d',props:{tags:['A','B'],extra:'X'}}},dbs:{d:{seq:2,order:['p'],columns:[
    {id:'tags',type:'multi',options:[{name:'A'},{name:'B'}]}, {id:'extra',type:'text'}]}}}
  softUndo(after,before,{pages:{p:null}},()=>true)
  assert.deepEqual(before.pages.p.props,{tags:['A']})
  assert.deepEqual(after.pages.p.props,{tags:['A','B'],extra:'X'})
})

test('BUG-076: private imports compact lanes and restore editing when a dangling link is removed',()=>{
  const source={pages:{
    p:{id:'p',blocks:[{type:'page',id:'a',page:'gone',side:0,columns:'lanes'},{type:'text',id:'b',html:'keep',side:1,columns:'lanes'}]},
    q:{id:'q',blocks:[{id:'c',type:'database',db:'gone'}]}
  },dbs:{}}
  let n=0
  const {pages}=privateCopy(source,()=> 'id'+(++n))
  assert.deepEqual(pages.id1.blocks.map(b=>[b.html,b.columns]),[['keep',undefined]])
  assert.deepEqual(pages.id2.blocks.map(b=>[b.type,b.html]),[['text','']])
})
