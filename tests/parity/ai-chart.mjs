// Run with CHROME_PATH=/path/to/chrome-headless-shell node --test tests/parity/ai-chart.mjs.
// Each case owns a new offline context. Routes below are the only data source.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchIsolated } from '../headless.mjs'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
    contents: `
      import { S } from './public/state.js'
      import { newPage, workspace, block, col, row } from './public/model.js'
      import { initUI, pref } from './public/ui.js'
      import { cfg, picker, aiSettingsPanel } from './client/ai-config'
      import { selected, decoration, writer } from './client/inline'
      import { assistant } from './client/assistant'
      import { previewStage } from './client/draft'
      import { inlineAppend } from './client/append-preview'
      import { richAnswer } from './client/answer'
      import { toMarkdown, toHTML } from './public/transfer.js'
      import { renderLayout } from './public/layouts.js'
      import { settings } from './public/views.js'
      import { createEditorStructure, configureView } from './public/editor-structure.js'
      pref.lang='zh'
      pref.reduceMotion=true
      initUI()
      const page=newPage('合成',null,{id:'p',blocks:[block('text','正文',{id:'first'})]})
      const changes=[]
      const team={
        info:{aiBlocked:{},roles:{p:5},dbRoles:{},schemaLocked:{},user:{id:'writer',kind:'member'},people:[],canCreate:true},
        role:()=>5, canEdit:()=>true, configureDB(){}, columnLocked:()=>false, flush:async()=>{}, public:false,
        change(label,mutate){ changes.push(label);mutate() },
      }
      Object.assign(S,{configureView,doc:{...workspace(),pages:{p:page}},pageId:'p',team,status:'saved',render(){}})
      Object.assign(cfg,{
        providers:[{id:'fake',name:'模拟服务',models:['test-model','speech-model']}],
        defaults:{writing:{provider:'fake',model:'test-model'},audio:{provider:'fake',model:'speech-model'},agent:{provider:'fake',model:'test-model'}},
      })
      function chart(){
        const root=document.querySelector('#main')
        const host=createEditorStructure({focusBlock(){}})
        host.newDatabase(page,page.blocks[0],'chart',{chart:'column',replace:true})
        const b=page.blocks[0],db=S.doc.dbs[b.db],v=b.views[0]
        team.info.dbRoles[db.id]=5
        const ctx={root,p:page,b,db,v,cols:db.columns,rows:[],locked:false,configLocked:false,add(){},open(){}}
        S.context=()=>ctx
        return ctx
      }
      window.app={S,team,page,changes,cfg,block,col,row,chart,picker,aiSettingsPanel,selected,decoration,writer,assistant,
        previewStage,inlineAppend,richAnswer,toMarkdown,toHTML,renderLayout,settings}
    `,
  },
  bundle: true,
  write: false,
  target: 'es2022',
  loader: { '.css': 'empty' },
})
const browser = await launchIsolated()
after(() => browser.close())

const ndjson = (text) => ({
  contentType: 'application/x-ndjson',
  body: JSON.stringify({ text }) + '\n{"finished":{}}',
})
async function fixture(t, respond = () => ({ json: {} })) {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const errors = [],
    calls = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', (err) => errors.push(err.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.href === 'https://notes.test/w/sample/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><main id="main"></main><div id="dialog"></div><div id="pop"></div><div id="format"></div><div id="toast"></div><div id="tooltip"></div>',
      })
    if (
      req.method() !== 'POST' ||
      !['/w/sample/api/ai', '/w/sample/api/transcribe'].includes(url.pathname) ||
      url.host !== 'notes.test'
    ) {
      errors.push('Unexpected network request ' + req.method() + ' ' + req.url())
      return route.abort()
    }
    const body = url.pathname.endsWith('transcribe')
      ? { audio: req.postDataBuffer().toString(), type: req.headers()['content-type'] }
      : req.postDataJSON()
    calls.push(body)
    await route.fulfill(await respond(body))
  })
  await page.goto('https://notes.test/w/sample/')
  await page.addScriptTag({ content: outputFiles[0].text })
  const button = (label) => page.getByRole('button', { name: label, exact: true })
  return { page, calls, button }
}

test('an inline generation previews a narrow request and denies edits revoked during write approval', async (t) => {
  const resume = Promise.withResolvers()
  const { page, calls, button } = await fixture(t, async (body) => {
    if (body.action === 'generate') return ndjson('新摘要')
    await resume.promise
    return { json: {} }
  })
  await page.evaluate(() => {
    const b = app.block('text', '旧摘要', { aiSpec: { kind: 'summary', prompt: '概括' } })
    app.page.blocks.push(b)
    document.querySelector('#main').append(app.decoration(app.page, b))
  })
  await button('生成').click()
  await button('生成预览').click()
  await page.getByText('新摘要', { exact: true }).waitFor()
  assert.deepEqual(calls, [
    {
      provider: 'fake',
      model: 'test-model',
      mode: 'writing',
      originPage: 'p',
      selected: '正文',
      prompt: '概括',
      skill: 'summary',
      action: 'generate',
    },
  ])
  try {
    await Promise.all([
      page.waitForRequest(
        (req) => req.url().endsWith('/api/ai') && req.postDataJSON().action === 'check-ai-write',
      ),
      button('更新区块').click(),
    ])
    await page.evaluate(() => {
      app.team.canEdit = () => false
    })
  } finally {
    resume.resolve()
  }
  await page
    .locator('#toast')
    .getByText(/页面或原文已变化/)
    .waitFor()
  assert.deepEqual(calls[1], { action: 'check-ai-write', pages: ['p'] })
  assert.deepEqual(await page.evaluate(() => [app.page.blocks.at(-1).html, app.changes]), ['旧摘要', []])
})

test('model search can recover from no matches and invalid personal limits never send preferences', async (t) => {
  const { page, calls, button } = await fixture(t)
  await page.evaluate(() =>
    document.querySelector('#main').append(app.picker('writing', undefined, (value) => (window.choice = value))),
  )
  await button('选择模型 · test-model').click()
  const find = page.getByPlaceholder('搜索模型')
  await find.fill('missing')
  await page.getByText('没有匹配的模型').waitFor()
  await find.fill('SPEECH')
  await page.getByText('speech-model', { exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.choice), { provider: 'fake', model: 'speech-model' })
  await page.evaluate(async () => {
    const noop = async () => {}
    const panel = await app.aiSettingsPanel('个人指令', noop, false, noop, noop)
    document.querySelector('#main').replaceChildren(...panel.content, panel.footer)
  })
  const limit = page.getByLabel('24 小时调用上限', { exact: true })
  for (const value of ['-1', '0.5', '100001']) {
    await limit.fill(value)
    await button('保存').click()
    await page
      .locator('#toast')
      .getByText(/请求上限需要/)
      .waitFor()
  }
  await limit.fill('')
  await limit.pressSequentially('--5')
  assert.equal(await limit.evaluate(el=>el.validity.badInput), true)
  await button('保存').click()
  await page.locator('#toast').getByText(/请求上限需要/).last().waitFor()
  assert.deepEqual(calls, [])
  await limit.fill('100000')
  await button('保存').click()
  await page.getByText('个人指令已保存', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'prefs')
  assert.equal(calls[0].defaults.dailyLimit, 100000)
})

test('voice waits for explicit confirmation, retains the audio on failure and delivers a retry once', async (t) => {
  let retry = false
  const { page, calls, button } = await fixture(t, () =>
    retry ? { json: { text: '转写成功' } } : { status: 503, json: { error: '暂时不可用' } },
  )
  await page.evaluate(async () => {
    window.spoken = []
    await app.assistant.voice((text) => spoken.push(text))
  })
  await page
    .locator('#dialog input[type=file]')
    .setInputFiles({ name: 'demo.wav', mimeType: 'audio/wav', buffer: Buffer.from('synthetic-audio') })
  await page.getByText(/仅发送这段音频给 speech-model/).waitFor()
  assert.equal(calls.length, 0)
  await button('确认转写').click()
  await page.getByText(/转写失败，可重试或重录/).waitFor()
  assert.deepEqual(await page.evaluate(() => spoken), [])
  retry = true
  await button('确认转写').click()
  await page.waitForFunction(() => spoken.length === 1)
  assert.deepEqual(await page.evaluate(() => spoken), ['转写成功'])
  assert.deepEqual(calls, Array(2).fill({ audio: 'synthetic-audio', type: 'audio/wav' }))
})

test('a real Range keeps surrounding emphasis without copying equation marks', async (t) => {
  const { page } = await fixture(t)
  const marks = await page.evaluate(() => {
    const el = document.querySelector('#main')
    el.innerHTML = '<strong><span data-bl-equation="1">x+y</span></strong>'
    const node = el.querySelector('span').firstChild
    const range = new Range()
    range.selectNodeContents(node)
    return app.selected(app.page, app.page.blocks, el, range).marks
  })
  assert.equal(marks.length, 1)
  assert.match(marks[0], /^<(strong|b)>BL_TEXT<\/(strong|b)>$/i)
})

test('the chart preview draws grouped totals without changing the editor or requesting a write', async (t) => {
  const { page, calls } = await fixture(t)
  await page.evaluate(() => {
    const pane = document.createElement('section')
    pane.dataset.pane = 'chat'
    document.body.append(pane)
    const stage = app.previewStage(pane, () => {})
    const ops = [
      {
        tool: 'create_database',
        database: 'sales',
        target: 'p',
        arguments: {
          page_id: 'p',
          title: '营收',
          title_column: '季度',
          layout: 'chart',
          chart: 'column',
          group_by: '季度',
          chart_value: '营收',
          columns: [{ name: '营收', type: 'number' }],
        },
      },
    ]
    for (const [index, title, amount] of [
      [1, 'Q1', 120],
      [2, 'Q2', 260],
      [3, 'Q1', 10],
    ])
      ops.push({
        tool: 'create_record',
        database: 'sales',
        target: 'r' + index,
        arguments: { database_id: 'sales', title, properties: { 营收: amount } },
      })
    stage.show({ operations: ops }, true)
  })
  const bars = page.locator('.bl-draft-columns .bl-draft-col')
  await bars.first().waitFor({ state: 'attached' })
  assert.deepEqual(
    await bars.evaluateAll((nodes) =>
      nodes.map((n) => [
        n.lastChild.textContent,
        n.firstChild.textContent,
        n.querySelector('.bl-draft-col-bar span').style.height,
      ]),
    ),
    [
      ['Q1', '130', '50%'],
      ['Q2', '260', '100%'],
    ],
  )
  assert.deepEqual(await page.evaluate(() => [Object.keys(app.S.doc.dbs), app.changes]), [[], []])
  assert.deepEqual(calls, [])
})

test('the writer explains a blocked page before sending anything', async (t) => {
  const { page, calls } = await fixture(t)
  await page.evaluate(() => {
    const selection = app.selected(app.page)
    app.team.info.aiBlocked.p = true
    app.writer(selection, 'summary', '摘要', true)
  })
  await page
    .locator('#toast')
    .getByText(/此页已关闭向第三方模型发送内容/)
    .waitFor()
  assert.deepEqual(calls, [])
})

test('an agent loses its fixed database source grant while the editor is open', async (t) => {
  let replied = false
  const { page, calls, button } = await fixture(t, () => {
    const saved = replied ? { id: 'saved', name: '整理', owner: true } : { id: 'saved' }
    replied = true
    return { json: { id: 'saved', agents: [saved], jobs: [], runs: [] } }
  })
  const id = await page.evaluate(() => {
    const { db } = app.chart()
    app.assistant.agentEditor(
      { name: '整理', instruction: '汇总本周', trigger: 'manual', fixed: true, dbs: [db.id], pages: [] },
      (agent) => (window.saved = agent.id),
    )
    app.team.info.dbRoles[db.id] = 4
    return db.id
  })
  await button('保存代理').click()
  await page
    .locator('#toast')
    .getByText(/请移除受限来源/)
    .waitFor()
  assert.deepEqual(calls, [])
  await page.evaluate((id) => {
    app.team.info.dbRoles[id] = 5
  }, id)
  await button('保存代理').click()
  await page.locator('#toast').getByText(/未收到完整的代理信息/).waitFor()
  assert.equal(await page.evaluate(() => window.saved), undefined)
  await button('保存代理').click()
  await page.waitForFunction(() => window.saved === 'saved')
  assert.equal(calls.length, 2)
  assert.ok(calls[0].requestId)
  assert.deepEqual(calls[1], calls[0])
  assert.equal(calls[0].action, 'agent-save')
  assert.deepEqual(calls[0].dbs, [id])
})

test('chart settings change type, count and aggregation, and switching a table into a chart supplies defaults', async (t) => {
  const { page, calls } = await fixture(t)
  await page.evaluate(() => {
    const ctx = (window.ctx = app.chart())
    const target = (window.target = document.createElement('button'))
    document.querySelector('#main').append(target)
    app.settings(ctx, target)
  })
  const select = (label) => page.locator('#pop').getByText(label, { exact: true }).click()
  await select('图表类型')
  await select('条形图')
  assert.equal(await page.evaluate(() => ctx.v.chart), 'bar')
  await select('图表类型')
  await select('柱状图')
  assert.equal(await page.evaluate(() => ctx.v.chart), 'column')
  await select('布局')
  const types = page.getByRole('combobox', { name: '图表类型' })
  await types.click()
  assert.equal(await page.getByRole('option', { name: '柱状图' }).getAttribute('aria-selected'), 'true')
  await page.getByRole('option', { name: '条形图' }).click()
  assert.equal(await page.evaluate(() => ctx.v.chart), 'bar')
  await page.evaluate(() => app.settings(ctx, target))
  await select('统计值')
  await select('记录数')
  assert.equal(await page.evaluate(() => ctx.v.chartValue), '')
  await select('统计值')
  await select('求和 · 数值')
  await select('统计值')
  await select('平均值')
  assert.equal(await page.evaluate(() => ctx.v.chartAgg), 'avg')
  await page.evaluate(() => {
    ctx.v = ctx.b.views[1]
    app.settings(ctx, target)
  })
  await select('布局')
  await page.locator('#pop .layout-choice').getByText('图表', { exact: true }).click()
  assert.deepEqual(
    await page.evaluate(() => [
      ctx.v.layout,
      ctx.v.chart,
      ctx.v.group === ctx.db.columns[1].id,
      ctx.v.chartValue === ctx.db.columns[2].id,
    ]),
    ['chart', 'column', true, true],
  )
  await page.evaluate(() => {
    ctx.rows = [app.row(app.S.doc, ctx.db, 'Q1', { [ctx.v.group]: '分类 A', [ctx.v.chartValue]: 120 })]
    ctx.root.replaceChildren(app.renderLayout(ctx))
  })
  await page.locator('#main [data-chart-control=type]').click()
  await select('条形图')
  assert.equal(await page.evaluate(() => ctx.v.chart), 'bar')
  assert.deepEqual(calls, [])
})

test('AI fill rejects ambiguous check values and applies a confirmed boolean only after a write check', async (t) => {
  let answer = '可能'
  const { page, calls, button } = await fixture(t, (body) =>
    body.action === 'generate' ? ndjson(answer) : { json: {} },
  )
  await page.evaluate(() => {
    const ctx = app.chart()
    const done = (window.done = app.col('check', '已完成'))
    ctx.db.columns.push(done)
    const row = (window.row = app.row(app.S.doc, ctx.db, '已完成的记录'))
    ctx.rows = [row]
    app.assistant.databaseTools(ctx).fill(done)
  })
  await button('生成预览').click()
  await page
    .locator('#toast')
    .getByText(/无法用于/)
    .waitFor()
  assert.equal(await button('写入选中项').isDisabled(), true)
  for (const value of ['yes', 'no', '是', '否', '完成', '已完成']) {
    answer = value
    await button('生成预览').click()
    await page.locator('#dialog .bl-success').getByText(value, { exact: true }).waitFor()
    assert.equal(await button('写入选中项').isEnabled(), true)
    assert.equal(await page.evaluate(() => row.props[done.id]), undefined)
  }
  await button('写入选中项').click()
  await page
    .locator('#toast')
    .getByText(/已更新 1 条记录/)
    .waitFor()
  assert.equal(await page.evaluate(() => row.props[done.id]), true)
  assert.deepEqual(calls.at(-1), { action: 'check-ai-write', pages: ['p', await page.evaluate(() => row.id)] })
  assert.equal(calls.filter((call) => call.skill === 'fill').length, 7)
})

test('a generated formula must compile before it can replace the current expression', async (t) => {
  let answer = '1+('
  const { page, button, calls } = await fixture(t, () => ndjson(answer))
  await page.evaluate(() => {
    const ctx = app.chart()
    const formula = app.col('formula', '总价')
    ctx.db.columns.push(formula)
    const original = (window.original = document.createElement('textarea'))
    original.value = '1'
    const details = app.assistant.formula(ctx, formula, original, () => {})
    details.open = true
    document.querySelector('#dialog').append(original, details)
  })
  await button('生成 / 修复').click()
  await page.getByText(/公式语法校验未通过/).waitFor()
  assert.equal(await button('采用公式').count(), 0)
  assert.equal(await page.evaluate(() => original.value), '1')
  answer = '1 + 2'
  await button('生成 / 修复').click()
  await button('采用公式').click()
  assert.equal(await page.evaluate(() => original.value), answer)
  assert.deepEqual(
    calls.map((body) => body.skill),
    ['formula', 'formula'],
  )
})

test('offline HTML preserves individual page font choices without referencing remote fonts', async t => {
  const { page } = await fixture(t)
  const files = await page.evaluate(() => {
    const parent = app.page
    const child = app.S.doc.pages.sub = { ...parent, id: 'sub', parent: parent.id, title: '子页' }
    return [['serif', 'mono'], ['kai', 'weibei'], ['default', 'invalid-font-name']].map(([a, b]) => {
      parent.font = a
      child.font = b
      return app.toHTML(parent, true)
    })
  })
  const result = []
  for (const html of files) {
    assert.doesNotMatch(html, /@font-face|@import|invalid-font-name/i)
    await page.setContent(html)
    result.push(await page.locator('article,section.subpage').evaluateAll(els =>
      els.map(el => getComputedStyle(el).fontFamily)))
  }
  assert.match(result[0][0], /Georgia|Songti/)
  assert.match(result[0][1], /Consolas|monospace/)
  assert.match(result[1][0], /Kaiti/i)
  assert.match(result[1][1], /Weibei/i)
  assert.equal(result[2][0], result[2][1])
})

test('Markdown export preserves equation and column boundaries and AI images remain user-opened links', async (t) => {
  const { page, calls } = await fixture(t)
  const out = await page.evaluate(() => {
    const { block, page } = app
    page.blocks = [
      block('text', '前文'),
      block('text', '', { html: '<span data-bl-equation="1">a+b</span>', columns: 'pair', side: 0 }),
      block('table', '', { columns: 'pair', side: 1, widths: [100], cells: [['<b>第一列</b>'], ['值']] }),
      block('text', '', { html: '<a>普通文字</a> 与 <a href="https://example.test/">链接</a>' }),
      block('bookmark', '', { name: '无地址' }),
      block('bookmark', '', { name: '书签', url: 'https://example.test/read' }),
      block('text', '末尾'),
    ]
    const markdown = app.toMarkdown(page)
    const doc = new DOMParser().parseFromString(app.toHTML(page), 'text/html')
    const content = app.richAnswer(
      '![示例](https://images.test/note.png)\n\n![无效](ftp://images.test/image.png)\n\n![旧附件](https://images.test/api/assets/' +
        'a'.repeat(64) +
        ')',
    )
    document.querySelector('#main').append(content)
    return {
      markdown,
      before: doc.querySelector('article .columns')?.previousElementSibling?.textContent,
      cols: Array.from(doc.querySelectorAll('.columns-2 > .col'), (node) => node.textContent),
      richCell: doc.querySelector('table b,table strong')?.textContent,
      end: doc.querySelector('article')?.lastElementChild?.textContent,
      images: content.querySelectorAll('img').length,
      links: Array.from(content.querySelectorAll('a'), (a) => [a.href, a.target, a.rel]),
    }
  })
  assert.equal(out.images, 0)
  assert.deepEqual(out.links, [['https://images.test/note.png', '_blank', 'noopener noreferrer nofollow']])
  assert.match(out.markdown, /\$a\+b\$/)
  assert.ok(out.markdown.includes('普通文字 与 [链接](https://example.test/)'))
  assert.ok(out.markdown.includes('无地址') && !out.markdown.includes('[无地址]'))
  assert.ok(out.markdown.includes('[书签](https://example.test/read)'))
  assert.equal(out.before, '前文')
  assert.deepEqual(
    out.cols.map((text) => text.trim()),
    ['a+b', '第一列值'],
  )
  assert.equal(out.richCell, '第一列')
  assert.equal(out.end, '末尾')
  assert.deepEqual(calls, [])
})

for (const [race, generating, closing] of [
  ['a peer edit while generating', true, false],
  ['closing during approval', false, true],
  ['changing the selection during approval', false, false],
]) {
  test('AI fill keeps the record intact after ' + race, async (t) => {
    const gate = Promise.withResolvers()
    const pause = generating ? 'generate' : 'check-ai-write'
    const { page, button } = await fixture(t, async (body) => {
      if (body.action === pause) await gate.promise
      return body.action === 'generate' ? ndjson('120') : { json: {} }
    })
    await page.evaluate(() => {
      const ctx = app.chart()
      const column = ctx.db.columns.find((c) => c.type === 'number')
      const record = app.row(app.S.doc, ctx.db, 'Example row', { [column.id]: 12 })
      window.target = record.props
      window.key = column.id
      ctx.rows = [record]
      app.S.rows.set(ctx.b.id, new Set([record.id]))
      app.assistant.databaseTools(ctx).fill(column)
    })
    await page.getByRole('checkbox', { name: '允许覆盖已有值' }).check()
    if (!generating) {
      await button('生成预览').click()
      await page.locator('#dialog .bl-success').waitFor()
    }
    const submit = await button('写入选中项').elementHandle()
    const matches = (r) => r.url().endsWith('/api/ai') && r.postDataJSON().action === pause
    const finished = page.waitForEvent('requestfinished', matches)
    try {
      await Promise.all([page.waitForRequest(matches), button(generating ? '生成预览' : '写入选中项').click()])
      if (generating)
        await page.evaluate(() => {
          window.target[window.key] = 33
        })
      else if (closing) await page.locator('#dialog .modal-head button').click()
      else await page.getByRole('checkbox', { name: 'Example row' }).uncheck()
    } finally {
      gate.resolve()
    }
    await finished
    if (generating) {
      await page.locator('#dialog .bl-success').waitFor()
      await button('写入选中项').click()
      await page
        .locator('#toast')
        .getByText(/已更新|记录已变化/)
        .waitFor()
    }
    await page.waitForFunction((button) => !button.disabled, submit)
    assert.deepEqual(await page.evaluate(() => [window.target[window.key], app.changes.includes('AI 自动填充')]), [
      generating ? 33 : 12,
      false,
    ])
    if (generating) {
      await button('生成预览').click()
      await page.locator('#dialog .bl-success').waitFor()
      await button('写入选中项').click()
      await page
        .locator('#toast')
        .getByText(/已更新 1 条记录/)
        .waitFor()
      assert.equal(await page.evaluate(() => window.target[window.key]), 120)
    }
  })
}

test('inline writing restores the prompt and stays usable when a transport rejects without an Error', async (t) => {
  const { page, calls } = await fixture(t, () => ndjson('重试成功'))
  await page.evaluate(() => {
    const next = window.fetch
    window.fetch = async () => {
      window.fetch = next
      throw null
    }
    app.writer(app.selected(app.page), 'summary', '保留提示', true)
  })
  await page
    .locator('#dialog [role=status]')
    .getByText(/请求未完成/)
    .waitFor()
  const field = page.locator('#dialog .bl-writer textarea')
  assert.equal(await field.inputValue(), '保留提示')
  await field.press('Enter')
  await page.getByText('重试成功', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].prompt, '保留提示')
  assert.deepEqual(await page.evaluate(() => [app.page.blocks[0].html, app.changes]), ['正文', []])
})

test('a non-text writing result restores the original prompt and a text retry stays a preview', async t => {
  let retry = false
  const { page, calls } = await fixture(t, () => retry ? ndjson('重试后可用') : {
    contentType: 'application/x-ndjson', body: '{"finished":{"answer":{"text":"意外对象"}}}',
  })
  await page.evaluate(() => app.writer(app.selected(app.page), 'summary', '保留提示', true))
  const field = page.locator('#dialog .bl-writer textarea')
  await page.getByRole('button', { name: /^(发送|继续修改)$/ }).waitFor()
  assert.equal(await field.inputValue(), '保留提示')
  assert.equal(await page.getByRole('button', { name: '替换选区' }).count(), 0)
  assert.match(await page.locator('#dialog [role=status]').innerText(), /未返回有效文本/)
  retry = true
  await field.press('Enter')
  await page.getByText('重试后可用', { exact: true }).waitFor()
  assert.deepEqual(calls.map(r => [r.action, r.prompt]), [['generate', '保留提示'], ['generate', '保留提示']])
  assert.deepEqual(await page.evaluate(() => [app.page.blocks[0].html, app.changes]), ['正文', []])
})

test('only complete, unanchored appends to one page render inline and mark the saved blocks', async t => {
  const { page, calls } = await fixture(t)
  const result = await page.evaluate(() => {
    const main = document.querySelector('#main')
    main.innerHTML = '<div class="doc" data-doc="p"><div class="page-content"><div class="blocks"></div></div></div><aside data-pane></aside>'
    const pane = app.inlineAppend(main.querySelector('aside'))
    const op = { tool: 'append_markdown', target: 'p', arguments: { markdown: '新段落' }, block: 'a', blocks: ['a','b'] }
    const invalid = [{ arguments: null }, { arguments: { markdown: 42 } }, { blocks: [42] },
      { arguments: { markdown: '有锚点', after_block_id: 'first' } }, { target: 'other' }, { tool: 'update_page' }]
    const rejected = invalid.every(change => !pane.show({ operations: [op, { ...op, ...change }] }, false))
    const draft = { operations: [op] }
    const visible = pane.show(draft, false)
    const text = main.querySelector('.bl-inline-append')?.textContent
    main.querySelector('.blocks').insertAdjacentHTML('beforeend', '<i class="block" data-bid="a"></i><i class="block" data-bid="b"></i>')
    const saved = pane.saved(draft)
    return [rejected, visible, text, saved, main.querySelectorAll('.bl-insert-saved').length,
      main.querySelectorAll('.bl-inline-append').length, app.page.blocks.map(b => b.html), app.changes]
  })
  assert.deepEqual(result, [true, true, '新段落', true, 2, 0, ['正文'], []])
  assert.deepEqual(calls, [])
})

test('BUG-053: saving a shared agent prunes only unavailable readers and editors',async t=>{
  const {page,button,calls}=await fixture(t,()=>({json:{id:'a',agents:[{id:'a',name:'Agent',owner:true}],jobs:[],runs:[]}}))
  await page.evaluate(()=>{
    app.team.info.people=[{id:'valid',kind:'member',name:'V'},{id:'gone',kind:'guest',name:'G'}]
    app.assistant.agentEditor({id:'a',name:'Agent',instruction:'Draft',trigger:'manual',members:['valid','gone'],editors:['valid','gone']},()=>{})
  })
  await Promise.all([page.waitForResponse(res=>res.url().endsWith('/api/ai')),button('保存代理').click()])
  assert.deepEqual(calls[0].members,['valid'])
  assert.deepEqual(calls[0].editors,['valid'])
})
test('BUG-057: tasks with a missing provider require a model before enabling',async t=>{
  const {page,button,calls}=await fixture(t)
  await page.evaluate(()=>app.assistant.agentEditor({id:'a',name:'Routine',instruction:'Draft',trigger:'schedule',
    provider:'deleted',model:'old',routine:true,enabled:false,interval:1440,next:Date.now()+86400000,pages:['p']}))
  await page.getByText('启用自动运行',{exact:false}).first().click()
  await button('保存并启用').click()
  await page.locator('#toast').getByText(/请先选择可用模型/).waitFor()
  assert.deepEqual(calls,[])
})
