import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { ComponentDOM } from './client.test.ts'
import { editorFixture, type SentDelta } from './editor-fixture.ts'

// Exercise the real Team write path. The local transport only acknowledges
// the exact delta it receives, allowing assertions on both the wire and base.
function notebook(ui: ReturnType<typeof editorFixture>) {
  const requests: SentDelta[] = []
  const app = ui.fixture((body) => {
    if (body.action === 'discussion') return { items: [], people: [] }
    assert.equal(body.action, 'commit')
    assert.ok(body.delta)
    assert.equal(body.since, app.S.rev)
    requests.push(body.delta)
    const { pages = {}, dbs = {} } = body.delta
    const rev = body.since + 1
    const fill = <T>(entries: object, fallback: T, active: Readonly<Record<string, T>> = {}) =>
      Object.fromEntries(Object.keys(entries).map((id) => [id, active[id] ?? fallback]))
    return {
      full: false,
      rev,
      commit: rev,
      access: body.access,
      versions: { pages: fill(pages, rev), dbs: fill(dbs, rev) },
      roles: fill(pages, 5, app.info.roles),
      dbRoles: fill(dbs, 5, app.info.dbRoles),
      owners: fill(pages, true),
      areas: fill(pages, 'mine'),
      records: Object.fromEntries(
        Object.values(pages)
          .filter((p) => p.db)
          .map((p) => [p.id, true]),
      ),
      readOnly: fill(dbs, [], app.info.readOnly),
      rules: {},
      aiBlocked: {},
      schemaLocked: {},
      doc: { schema: 1, pages, dbs, name: app.doc.name, home: app.doc.home, favorites: [] },
    }
  }, true)
  const { S, team, doc, info } = app
  // Team.initialize installs the person property before the first server read.
  app.types.person = ['人员', 'Person', 'smile']
  const prepare = () => {
    S.base = structuredClone(doc)
    for (const id of Object.keys(doc.pages)) {
      team.versions.pages[id] = S.rev
      info.roles[id] ??= 5
    }
    for (const id of Object.keys(doc.dbs)) {
      team.versions.dbs[id] = S.rev
      info.dbRoles[id] ??= 5
    }
  }
  const save = async (expected: number) => {
    await team.flush()
    assert.equal(S.status, 'saved')
    assert.equal(requests.length, expected)
    assert.equal(S.rev, 2 + expected)
    return requests.at(-1)
  }
  return { ...app, save, prepare }
}

function table(ui: ReturnType<typeof editorFixture>) {
  const app = notebook(ui)
  const { doc, S, page, col, createDB, row, info } = app
  const tags = col('multi', 'Tags', 140, { options: ['Red', 'Green', 'Blue'].map((name) => ({ name, color: 'gray' })) })
  const owner = col('person', 'Owner'),
    date = col('date', 'Date'),
    count = col('number', 'Count')
  const b = createDB(doc, page, 'Items', [col('title', 'Name'), tags, owner, date, count])
  page.blocks = [b]
  const db = doc.dbs[b.db]
  const first = row(doc, db, 'First', { [tags.id]: ['Red'], [owner.id]: ['ali'] })
  const second = row(doc, db, 'Second', { [tags.id]: ['Green'], [owner.id]: ['bea'] })
  info.people = ['Ali', 'Bea', 'Cee', 'Anon', 'Off'].map((name) => ({
    id: name.toLowerCase(),
    name,
    kind: name === 'Anon' ? 'anonymous' : 'member',
    disabled: name === 'Off',
  }))
  const ctx = { p: page, b, db, v: b.views[0], rows: [first, second], cols: db.columns, root: ui.el('div') }
  S.context = () => ctx
  app.prepare()
  return { ...app, ctx, tags, owner, date, count, db, first, second }
}

export async function bulkFields(t: TestContext, dom: ComponentDOM) {
  const ui = editorFixture(dom)
  const { el, allNodes, popup, button, textOf } = ui
  await t.test('record history menu rechecks writable fields and grants at click time', async () => {
    const { team, S, page, first, tags, owner, db, save } = table(ui)
    page.locked = true
    S.base = structuredClone(S.doc)
    team.info.roles[page.id] = team.info.roles[first.id] = team.info.dbRoles[db.id] = 3
    team.info.readOnly[db.id] = [owner.id]
    const open = () => team.restrictedMenu(S.doc.pages[page.id], el('button'), el('div'))
    const noHistory = () => {
      open()
      assert.ok(!allNodes(popup).some(n => ['撤销', '重做'].includes(n.getAttribute?.('aria-label'))))
    }
    noHistory()
    team.change('Clear tags', () => { delete first.props[tags.id] }, 'db:' + db.id, null)
    await save(1)
    open()
    const stale = button('撤销', popup)
    team.info.readOnly[db.id] = [owner.id, tags.id]
    stale.click()
    await save(1)
    noHistory()
    team.info.readOnly[db.id] = [owner.id]
    open()
    button('撤销', popup).click()
    const restored = await save(2)
    assert.deepEqual(Object.keys(restored.pages), [first.id])
    assert.deepEqual(restored.pages[first.id].props[tags.id], ['Red'])
    assert.deepEqual(restored.pages[first.id].props[owner.id], ['ali'])
    open()
    const redo = button('重做', popup)
    team.info.roles[first.id] = 1
    redo.click()
    await save(2)
    noHistory()
    team.info.roles[first.id] = 3
    open()
    button('重做', popup).click()
    const cleared = await save(3)
    assert.equal(cleared.pages[first.id].props[tags.id], undefined)
    assert.deepEqual(cleared.pages[first.id].props[owner.id], ['ali'])
  })
  await t.test('adding a tag preserves each row’s choices and a later column lock cancels removal', async () => {
    const { S, tags, db, info, first, second, ctx, editCell, save } = table(ui)
    editCell(ctx, ctx.rows, tags, el('button'))
    const blue = () => allNodes(popup).find((n) => n.classList?.contains('tag-option') && textOf(n) === 'Blue')
    blue().click()
    assert.deepEqual(Array.from(first.props[tags.id]), ['Red', 'Blue'])
    assert.deepEqual(Array.from(second.props[tags.id]), ['Green', 'Blue'])
    const delta = await save(1)
    assert.deepEqual(delta.pages[first.id].props[tags.id], ['Red', 'Blue'])
    assert.deepEqual(S.base.pages[second.id].props[tags.id], ['Green', 'Blue'])
    info.readOnly[db.id] = [tags.id]
    blue().click()
    await save(1)
    assert.deepEqual(Array.from(first.props[tags.id]), ['Red', 'Blue'])
  })
  await t.test('people picker omits disabled and anonymous members and submits per-row changes', async () => {
    const { owner, first, second, ctx, editCell, save } = table(ui)
    editCell(ctx, ctx.rows, owner, el('button'))
    assert.doesNotMatch(textOf(popup), /Anon|Off/)
    button('Cee', popup).click()
    assert.deepEqual(Array.from(first.props[owner.id]), ['ali', 'cee'])
    assert.deepEqual(Array.from(second.props[owner.id]), ['bea', 'cee'])
    editCell(ctx, ctx.rows, owner, el('button'))
    button('Ali', popup).click()
    const delta = await save(1)
    assert.deepEqual(delta.pages[first.id].props[owner.id], ['cee'])
    assert.deepEqual(delta.pages[second.id].props[owner.id], ['bea', 'cee'])
  })
  await t.test('a source permission change while the person picker is open cancels all rows', async () => {
    const { owner, page, info, first, second, ctx, editCell, save } = table(ui)
    editCell(ctx, ctx.rows, owner, el('button'))
    info.roles[page.id] = 1
    button('Cee', popup).click()
    assert.deepEqual(Array.from(first.props[owner.id]), ['ali'])
    assert.deepEqual(Array.from(second.props[owner.id]), ['bea'])
    await save(0)
  })
  await t.test('a real source lock cancels an already-open picker even when records remain unlocked', async () => {
    const { owner, page, info, first, second, ctx, editCell, save } = table(ui)
    editCell(ctx, ctx.rows, owner, el('button'))
    page.locked = true
    info.pageLocks = { [page.id]: true }
    button('Cee', popup).click()
    assert.deepEqual(Array.from(first.props[owner.id]), ['ali'])
    assert.deepEqual(Array.from(second.props[owner.id]), ['bea'])
    await save(0)
  })
  await t.test('an empty timed range submits two 09:00 endpoints for the same day', async () => {
    const { dayKey, date, ctx, first, editCell, save } = table(ui)
    editCell(ctx, first, date, el('button'))
    button('包含时间', popup).click()
    const start = ui.find(popup, 'date-inputs').firstChild
    start.value = ''
    start.dispatchEvent(new Event('input'))
    const at = dayKey() + 'T09:00'
    button('结束日期', popup).click()
    button('完成', popup).click()
    const delta = await save(1)
    assert.deepEqual(delta.pages[first.id].props[date.id], { start: at, end: at })
  })
  await t.test('dragging a tag reorders choices without replacing selected values', async () => {
    const { propertySettings, ctx, tags, first, db, S, save } = table(ui)
    propertySettings(ctx, tags, el('button'))
    const options = allNodes(popup).filter((node) => node.draggable && node.ondragstart)
    assert.equal(options.length, 3)
    options[2].ondragstart(new Event('dragstart'))
    options[0].ondrop(new Event('drop'))
    await save(1)
    assert.deepEqual(
      S.base.dbs[db.id].columns[1].options.map((o: { name: string }) => o.name),
      ['Blue', 'Red', 'Green'],
    )
    assert.deepEqual(Array.from(first.props[tags.id]), ['Red'])
  })
  await t.test('changing a property type removes only rules belonging to that property', async () => {
    const { chooseColumnType, ctx, tags, count, prepare, save } = table(ui)
    ctx.v.colors = [
      { col: tags.id, op: 'eq', value: 'Red' },
      { col: count.id, op: 'gt', value: 1 },
    ]
    prepare()
    chooseColumnType(ctx, el('button'), tags)
    button('文本', popup).click()
    button('更改').click()
    assert.equal(tags.type, 'text')
    assert.deepEqual(
      Array.from(ctx.v.colors, (rule: { col: string }) => rule.col),
      [count.id],
    )
    await save(1)
  })
}

export async function pageActions(t: TestContext, dom: ComponentDOM) {
  const ui = editorFixture(dom)
  const { el, button, dialog, allNodes } = ui
  function copyFixture() {
    const app = notebook(ui)
    const { S, doc, page: parent, newPage, block, setupNav } = app
    const query = document.querySelector
    const shell = new Map(['#workspace', '#sidebar', '#main', '#shade'].map((id) => [id, el('div')]))
    document.querySelector = (s: string) => shell.get(s) || query(s)
    setupNav()
    const child = newPage('Source', parent.id)
    doc.pages[child.id] = child
    parent.blocks = [block('page', '', { page: child.id })]
    const opened: string[] = []
    S.navigate = (p: { id: string }) => opened.push(p.id)
    app.prepare()
    return { ...app, parent, child, opened }
  }
  await t.test('a permitted duplicate links the new child directly after its source', async () => {
    const { S, parent, child, opened, save } = copyFixture()
    S.duplicate(child)
    assert.equal(opened.length, 1)
    const id = opened[0]
    assert.notEqual(id, child.id)
    assert.equal(S.doc.pages[id].parent, parent.id)
    assert.deepEqual(
      Array.from(parent.blocks, (b: { page: string }) => b.page),
      [child.id, id],
    )
    const delta = await save(1)
    assert.equal(delta.pages[id].parent, parent.id)
    assert.ok(delta.pages[parent.id])
  })
  await t.test('losing the parent allows only a separately authorized root copy', async () => {
    const { S, info, parent, child, opened, save } = copyFixture()
    info.roles[parent.id] = 1
    info.canCreate = false
    S.duplicate(child)
    assert.equal(opened.length, 0)
    assert.equal(Object.keys(S.doc.pages).length, 2)
    await save(0)
    info.canCreate = true
    S.duplicate(child)
    assert.equal(opened.length, 1)
    const delta = await save(1)
    assert.equal(delta.pages[opened[0]].parent, null)
    assert.ok(!delta.pages[parent.id])
    assert.equal(parent.blocks.length, 1)
  })
  await t.test('a full-page database cannot receive a child copy', async () => {
    const { S, info, parent, child, opened, save } = copyFixture()
    parent.database = true
    info.canCreate = false
    S.duplicate(child)
    assert.equal(opened.length, 0)
    assert.equal(parent.blocks.length, 1)
    await save(0)
  })
  await t.test('page search finds a body-only match', () => {
    const { page, search } = ui.fixture()
    page.blocks[0].html = 'needle'
    search('needle')
    assert.ok(allNodes(dialog).some((node) => node.dataset?.hit === page.id))
  })
  await t.test('BUG-068: history compacting a stale container also removes the blank column', async () => {
    const { S, page, doc, pageHistory } = ui.fixture()
    const old = structuredClone(doc)
    old.pages[page.id].blocks = [
      { id: 'gone', type: 'page', page: 'gone', columns:'split', side:0 },
      { id: 'kept', type: 'text', html: 'Survived', columns:'split', side:1 },
    ]
    S.team = undefined
    S.store = { history: async () => [{rev:1,edited:1}], load: async () => ({doc:old}) }
    await pageHistory(page)
    button('恢复本页').click()
    button('恢复').click()
    assert.equal(page.blocks.length, 1)
    const first = page.blocks[0]
    assert.deepEqual([first.id, first.columns, first.side], ['kept', undefined, undefined])
  })
  await t.test('BUG-089: restoring history isolates retained containers and restores cover mode', async () => {
    const { S, page, doc, pageHistory } = ui.fixture()
    const old = structuredClone(doc)
    old.pages[page.id].blocks = [0,1].map(side=>({id:'old'+side,type:'text',html:'History',columns:'split',side}))
    old.pages[page.id].coverMode='fit'
    page.coverMode='fill'
    page.blocks=[
      {id:'a',type:'page',page:'new-a',columns:'split',side:1},
      {id:'b',type:'page',page:'new-b',depth:1},
    ]
    S.team=undefined
    S.store={history:async()=>[{rev:1,edited:1}],load:async()=>({doc:old})}
    await pageHistory(page)
    button('恢复本页').click()
    button('恢复').click()
    assert.equal(page.coverMode,'fit')
    assert.equal(page.blocks.length,4)
    assert.equal(page.blocks[0].columns,'split')
    assert.equal(page.blocks[2].columns,undefined)
    assert.equal(page.blocks[3].depth,0)
  })
  await t.test('restoring only discarded containers leaves one editable paragraph', async () => {
    const { S, page, doc, pageHistory } = ui.fixture()
    const old = structuredClone(doc)
    old.pages[page.id].blocks = [{ id: 'gone', type: 'page', page: 'gone' }]
    S.team = undefined
    S.store = { history: async () => [{ rev: 1, edited: 1 }], load: async () => ({ doc: old }) }
    page.blocks[0].html = 'before'
    await pageHistory(page)
    button('恢复本页').click()
    button('恢复').click()
    assert.equal(page.blocks.length, 1)
    assert.equal(page.blocks[0].type, 'text')
    assert.ok(page.blocks[0].id)
    assert.equal(page.blocks[0].html, '')
  })
}

export async function importActions(t: TestContext, dom: ComponentDOM) {
  const ui = editorFixture(dom)
  const { button, allNodes, dialog } = ui
  const csv = 'Count,Name,Owner,Tags\n0,Added,Bea,"Red,Blue"'
  async function preview(app: ReturnType<typeof table>) {
    app.setupTransfer()
    const selected = app.S.mergeCSV(app.ctx)
    const picker = allNodes(document.body).find((n) => n.getAttribute?.('type') === 'file')
    assert.ok(picker)
    picker.files = [new File([csv], 'table.csv', { type: 'text/csv' })]
    picker.onchange()
    await selected
    return button('导入')
  }
  await t.test('matching headers map the title, zero, people and tags before the commit', async () => {
    const app = table(ui)
    const { S, db, count, owner, tags, save } = app
    const apply = await preview(app)
    assert.equal(db.order.length, 2)
    assert.equal(Object.keys(S.doc.pages).length, 3)
    apply.click()
    assert.equal(db.order.length, 3)
    const id = db.order[2]
    const delta = await save(1)
    const created = delta.pages[id]
    assert.equal(created.title, 'Added')
    assert.equal(created.props[count.id], 0)
    assert.deepEqual(created.props[owner.id], ['bea'])
    assert.deepEqual(created.props[tags.id], ['Red', 'Blue'])
    assert.deepEqual(delta.dbs[db.id].order, Array.from(db.order))
    assert.deepEqual(S.base.pages[id].props, created.props)
    assert.equal(dialog.children.length, 0)
  })
  await t.test('a read-only linked view adds source rows without changing the host page', async () => {
    const app = table(ui)
    const { S, ctx, db, page, doc, info, block, newPage, newView, prepare, save } = app
    const host = newPage('Linked')
    const link = block('database', '', { db: db.id, linked: true, views: [newView()] })
    host.blocks = [link]
    host.locked = true
    doc.pages[host.id] = host
    info.roles[host.id] = 1
    S.pageId = host.id
    Object.assign(ctx, { p: host, b: link, v: link.views[0] })
    prepare()
    const before = JSON.stringify(host)
    const apply = await preview(app)
    apply.click()
    const delta = await save(1)
    assert.equal(delta.pages[db.order[2]].db, db.id)
    assert.ok(!delta.pages[host.id] && !delta.pages[page.id])
    assert.equal(JSON.stringify(host), before)
    assert.equal(S.pageId, host.id)
  })
  await t.test('a record contributor can import into a locked source, never its protected column', async () => {
    const app = table(ui)
    const { page, info, db, tags, count, save, prepare } = app
    info.roles[page.id] = 3
    info.dbRoles[db.id] = 3
    info.readOnly[db.id] = [tags.id]
    page.locked = true
    prepare()
    const apply = await preview(app)
    apply.click()
    const delta = await save(1)
    const created = delta.pages[db.order[2]]
    assert.equal(created.title, 'Added')
    assert.equal(created.props[count.id], 0)
    assert.equal(Object.hasOwn(created.props, tags.id), false)
    assert.equal(db.columns.length, 5)
  })
  for (const revoke of ['source', 'column', 'workspace']) {
    await t.test('a changed ' + revoke + ' invalidates an open CSV preview without any write', async () => {
      const app = table(ui)
      const { info, db, tags, page, S, save } = app
      const apply = await preview(app)
      if (revoke === 'source') info.roles[page.id] = 1
      if (revoke === 'column') info.readOnly[db.id] = [tags.id]
      if (revoke === 'workspace') info.workspace.id = 'different'
      const before = JSON.stringify(S.doc)
      apply.click()
      assert.equal(JSON.stringify(S.doc), before)
      await save(0)
    })
  }
  await t.test('a denied Markdown drop writes nothing and a later empty import stays editable', async () => {
    const { S, info, setupTransfer, save } = notebook(ui)
    setupTransfer()
    const file = new File(['# Empty\n'], 'empty.md', { type: 'text/markdown' })
    const pending = S.importDrop([file])
    info.canCreate = false
    await pending
    assert.equal(Object.keys(S.doc.pages).length, 1)
    await save(0)
    info.canCreate = true
    await S.importDrop([file])
    const delta = await save(1)
    const ids = Object.keys(delta.pages)
    assert.equal(ids.length, 1)
    const note = S.base.pages[ids[0]]
    assert.equal(note.title, 'Empty')
    assert.equal(note.blocks.length, 1)
    assert.equal(note.blocks[0].type, 'text')
    assert.equal(note.blocks[0].html, '')
  })
}
