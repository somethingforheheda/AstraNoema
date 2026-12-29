import { changedPages } from './changed-pages.mjs'
// Synthetic full-page and linked databases only. Run with CHROME_PATH and optionally BOUNDLESS_TEAM_BIN.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

function dataset(origin) {
  const pages = {}, dbs = {}
  for (const [id, locked] of [['locked', true], ['restricted', false], ['shared', false]]) {
    const key = 'db_' + id, row = 'a_row_' + id
    // A record can precede its parent in storage and in the server's projection.
    pages[row] = {
      id: row, title: 'First record', parent: id, db: key, num: 1, created: 1, updated: 1, props: { note: 'hello' },
      blocks: [{ id: 'text_' + row, type: 'text', html: 'Record body' }],
    }
    pages[id] = {
      id, title: id, parent: null, created: 2, updated: 2, props: {}, database: true, full: true,
      cover: { url: origin + '/boundless.svg' }, position: 42,
      blocks: [{
        id: 'block_' + id, type: 'database', db: key,
        views: [{
          id: 'view_' + id, name: 'Table', layout: 'table',
          filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {},
        }],
      }],
    }
    dbs[key] = {
      id: key, page: id, title: id, description: 'Original description', locked, order: [row], seq: 1, templates: [],
      columns: [
        { id: 'title', type: 'title', name: 'Name', width: 180, options: [] },
        { id: 'note', type: 'text', name: 'Note', width: 160, options: [] },
      ],
    }
  }
  const db = dbs.db_restricted, first = pages.a_row_restricted
  db.columns.splice(1, 0,
    { id: 'amount', name: 'Amount', type: 'number', width: 110, options: [] },
    { id: 'memo', name: 'Memo', type: 'text', width: 160, options: [] },
  )
  first.props = { amount: 10, memo: 'First', note: 'Protected' }
  for (const [id, num] of [['second', 2], ['fixed', 3]]) {
    pages[id] = {
      ...first, id, num, title: id, locked: id === 'fixed',
      props: { amount: num * 10, memo: id, note: 'Protected' },
      blocks: [{ id: 'text_' + id, type: 'text', html: '' }],
    }
    db.order.push(id)
    db.seq = num
  }
  pages.linked = {
    id: 'linked', title: 'Linked host', parent: null, created: 3, updated: 3, props: {},
    blocks: [
      { id: 'intro', type: 'text', html: 'Read-only prose' },
      { id: 'linked_table', type: 'database', db: db.id, linked: true,
        views: [{ ...pages.restricted.blocks[0].views[0], id: 'linked_view' }] },
    ],
  }
  return { pages, dbs }
}

await withWorkspace(async (origin, browser) => {
  const { headers, cookie, authenticated } = await newOwner(origin)
  const endpoint = origin + '/api/team'
  async function owner(action, body = {}) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...body }),
    })
    assert.equal(response.status, 200, action + ' failed: HTTP ' + response.status)
    return response.json()
  }
  const { rev: since, access } = await owner('sync')
  await owner('commit', {
    since,
    access,
    versions: { pages: {}, dbs: {} },
    delta: dataset(origin),
    request: randomUUID(),
    label: 'DB fixture',
  })
  const failures = []
  async function visit(tab, path, id, row = 'a_row_' + id) {
    tab.setDefaultTimeout(9000)
    tab.on('pageerror', (err) => failures.push(err.message))
    tab.on('response', (r) => {
      if (r.url().endsWith('/api/team') && r.status() >= 400)
        failures.push([r.request().postDataJSON()?.action, r.status()])
    })
    await tab.goto(origin + path)
    await waitForEditor(tab, id)
    const root = tab.locator('#scroll [data-doc="' + id + '"]')
    await root
      .locator('.db-row[data-row="' + row + '"]')
      .first()
      .waitFor({ state: 'attached' })
    return { root, title: root.locator('.page-title'), description: root.locator('.db-description') }
  }
  async function save(tab, edit) {
    const [reply] = await Promise.all([
      tab.waitForResponse((r) => r.url().endsWith('/api/team') && r.request().postDataJSON()?.action === 'commit'),
      edit(),
    ])
    assert.equal(reply.status(), 200, 'commit failed: HTTP ' + reply.status())
    await reply.finished()
    const body = reply.request().postDataJSON()
    return { ...body.delta, pages: changedPages(body) }
  }
  function editable(el) {
    return el.evaluate((node) => node.isContentEditable)
  }
  async function verify(id, title, name, description = 'Original description', position = 42) {
    const { doc } = await owner('sync')
    const p = doc.pages[id],
      db = doc.dbs['db_' + id]
    assert.deepEqual([p.title, db.title, db.description, p.position], [title, name, description, position])
  }

  // A level-4 member may edit the host while database structure stays protected
  // either by the lock or by a column rule on an otherwise unlocked database.
  await owner('grant', { page: 'restricted', target: 'members', role: 4 })
  await owner('rules', {
    page: 'restricted',
    db: 'db_restricted',
    rules: { columns: { note: { default: 1, grants: {} } } },
  })
  const member = await openPage(browser, origin)
  const invite = await owner('invite', { kind: 'member', role: 4, page: 'locked' })
  const joined = await member.request.post(endpoint, {
    headers,
    data: { action: 'join', invite: invite.code, username: 'editor', name: 'Editor', password: randomUUID() },
  })
  assert.equal(joined.status(), 200)
  async function memberState() {
    const reply = await member.request.post(endpoint, { headers, data: { action: 'sync' } })
    assert.equal(reply.status(), 200)
    return reply.json()
  }
  const state = await memberState()
  assert.equal(state.schemaLocked.db_restricted, true)
  assert.equal(state.doc.dbs.db_restricted.locked, false)
  for (const id of ['locked', 'restricted']) {
    assert.equal(state.roles[id], 4)
    const tab = await member.context().newPage()
    const view = await visit(tab, '/#/' + id, id)
    assert.equal(await editable(view.title), true)
    assert.equal(await editable(view.description), false)
    assert.equal(await view.root.locator('.col-resize,.head-name[draggable=true]').count(), 0)
    if (id === 'locked') assert.equal(await view.root.locator('.add-row').count(), 0)
    const next = 'Renamed ' + id
    const changed = await save(tab, () => view.title.fill(next))
    assert.equal(changed.dbs?.['db_' + id], undefined)
    assert.ok(changed.pages[id])
    assert.equal((await owner('sync')).doc.pages[id].title, next)
    await verify(id, next, id)
    // The sidebar, like the header, may edit the page title without
    // changing a locked database or a schema the user cannot configure.
    const row = tab.locator('#sidebar .side-page[data-page="' + id + '"]').first()
    await row.hover()
    await row.locator('.side-actions button[aria-label="更多操作"]').click()
    await tab.locator('#pop .item').filter({ hasText: '重命名' }).first().click()
    const name = tab.locator('#pop .side-rename input')
    await name.fill('Side ' + id)
    const sidebar = await save(tab, () => name.press('Enter'))
    assert.ok(sidebar.pages[id])
    assert.equal(sidebar.dbs?.['db_' + id], undefined)
    await verify(id, 'Side ' + id, id)
    await tab.close()
  }

  // One member visits a view-only host, then the source page as a content editor and finally a viewer.
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const first = 'a_row_restricted'
  const original = (await owner('sync')).doc
  const cell = (tab, row, col) => tab.locator(`#scroll .db-row[data-row="${row}"] .db-cell[data-col="${col}"]`)
  const focused = async (target) => {
    assert.ok(await target.evaluate(el => document.activeElement === el && el.classList.contains('focused')))
    assert.equal(await target.page().locator('#pop .text-cell-pop').count(), 0)
  }
  const recordWrite = async (tab, row, edit, amount, memo) => {
    const delta = await save(tab, edit)
    assert.deepEqual(Object.keys(delta.pages), [row])
    assert.deepEqual(Object.keys(delta.dbs || {}), [])
    const { doc } = await owner('sync')
    const props = doc.pages[row].props
    assert.deepEqual([props.amount, props.memo ?? '', props.note], [amount, memo, 'Protected'])
    assert.deepEqual(doc.pages.linked, original.pages.linked)
    assert.deepEqual(doc.pages.restricted, original.pages.restricted)
    assert.deepEqual(doc.pages.fixed, original.pages.fixed)
    assert.deepEqual(doc.dbs.db_restricted, original.dbs.db_restricted)
    assert.equal((await cell(tab, row, 'memo').textContent()).trim(), memo)
    assert.equal((await cell(tab, row, 'amount').textContent()).trim(), String(amount))
  }
  const historyMenu = async (tab, action) => {
    await tab.locator('#bar').getByRole('button', { name: /^(更多操作|Actions)$/ }).click()
    const popup = tab.locator('#pop')
    await popup.locator('.item').first().waitFor()
    if (action) return popup.getByRole('button', { name: action }).click()
    assert.equal(await popup.getByRole('button', { name: /^(撤销|重做|Undo|Redo)$/ }).count(), 0)
    await tab.keyboard.press('Escape')
  }

  const recordTab = async () => {
    const tab = await member.context().newPage()
    let commits = 0
    tab.on('request', request => {
      if (request.url() === endpoint && request.postDataJSON()?.action === 'commit') commits++
    })
    return { tab, writes: () => commits }
  }

  await owner('grant', { page: 'linked', target: 'members', role: 1 })
  const { tab: editor, writes: linkedWrites } = await recordTab()
  const linked = await visit(editor, '/#/linked', 'linked', first)
  const access4 = await memberState()
  assert.deepEqual([access4.roles.linked, access4.dbRoles.db_restricted], [1, 4])
  assert.equal(await editable(linked.root.locator('[data-bid="intro"] .rich')), false)
  assert.equal(await linked.root.locator('.col-resize,.head-name[draggable=true]').count(), 0)
  const amount = cell(editor, first, 'amount')
  await amount.click()
  await focused(amount)
  const handle = await amount.locator('.fill-handle').boundingBox()
  const end = await cell(editor, 'second', 'amount').boundingBox()
  assert.ok(handle && end)
  await recordWrite(editor, 'second', async () => {
    await editor.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 6 })
    await editor.mouse.up()
  }, 10, 'second')
  await recordWrite(editor, 'second', () => editor.keyboard.press(mod + '+z'), 20, 'second')

  const memo = cell(editor, 'second', 'memo')
  await memo.click()
  await focused(memo)
  await recordWrite(editor, 'second', () => memo.evaluate(el => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'Pasted\tForbidden')
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }), 20, 'Pasted')
  // Paste leaves the cell selected. A second click would open the text editor.
  await focused(memo)
  await recordWrite(editor, 'second', () => editor.keyboard.press('Backspace'), 20, '')
  await recordWrite(editor, 'second', () => editor.keyboard.press(mod + '+z'), 20, 'Pasted')

  const second = linked.root.locator('.db-row[data-row="second"]')
  await second.hover()
  await second.locator('.row-selector input').check()
  const trash = editor.locator('.bulk-bar').getByRole('button', { name: /移到回收站|Move to trash/ })
  const removed = await save(editor, () => trash.click())
  assert.deepEqual(Object.keys(removed.pages), ['second'])
  assert.ok(removed.pages.second.trash)
  await second.waitFor({ state: 'detached' })
  assert.equal(await editor.locator('#toast .toast-link').count(), 0)
  assert.equal((await memberState()).doc.pages.second, undefined)
  const afterTrash = linkedWrites()
  await historyMenu(editor)
  await editor.keyboard.press(mod + '+z')
  await editor.keyboard.press(mod + '+s')
  assert.ok((await owner('sync')).doc.pages.second.trash)
  assert.equal(linkedWrites(), afterTrash, 'Trash must not be restored by an editor')
  await editor.close()

  await owner('grant', { page: 'restricted', target: 'members', role: 3 })
  const { tab: content, writes: sourceWrites } = await recordTab()
  const source = await visit(content, '/#/restricted', 'restricted')
  const access3 = await memberState()
  assert.equal(access3.roles.restricted, 3)
  assert.ok(access3.readOnly.db_restricted.includes('note'))
  assert.equal(await editable(source.title), false)
  assert.equal(await source.root.locator('.col-resize,.head-name[draggable=true]').count(), 0)
  const target = cell(content, first, 'memo')
  await target.click()
  await focused(target)
  await target.click()
  const input = content.locator('#pop .text-cell-pop .cell-input')
  assert.equal(await input.inputValue(), 'First')
  await input.press('Escape')
  await input.waitFor({ state: 'detached' })
  await cell(content, first, 'note').click()
  await content.keyboard.press('Delete')
  await cell(content, 'fixed', 'memo').click()
  await content.keyboard.press('Delete')
  await content.keyboard.press(mod + '+s')
  assert.equal(sourceWrites(), 0)
  await target.click()
  await focused(target)
  await recordWrite(content, first, () => content.keyboard.press('Delete'), 10, '')
  await recordWrite(content, first, () => historyMenu(content, /^(撤销|Undo)$/), 10, 'First')
  await recordWrite(content, first, () => historyMenu(content, /^(重做|Redo)$/), 10, '')
  await recordWrite(content, first, () => content.keyboard.press(mod + '+z'), 10, 'First')

  // Revoke while the source tab still has a redo entry. The live projection must stop offering it.
  await owner('grant', { page: 'restricted', target: 'members', role: 1 })
  await source.root.locator(`.db-row[data-row="${first}"] .db-cell[data-col="memo"].readonly`).waitFor()
  assert.equal((await memberState()).dbRoles.db_restricted, 1)
  const beforeDenied = sourceWrites()
  await historyMenu(content)
  await target.click()
  await content.keyboard.press('Delete')
  await content.keyboard.press(mod + '+Shift+z')
  await content.keyboard.press(mod + '+s')
  assert.equal((await target.textContent()).trim(), 'First')
  assert.deepEqual((await owner('sync')).doc.pages[first].props, original.pages[first].props)
  assert.equal(sourceWrites(), beforeDenied, 'Revoked edits must not issue commits')
  await content.close()
  await member.context().close()

  for (const role of [1, 4]) {
    const options = { page: 'shared', role, records: true, children: false }
    const { scopeHash } = await owner('public-preview', options)
    await owner('link', { ...options, scopeHash })
    const { public: link } = await owner('sharing', { page: 'shared' })
    const tab = await openPage(browser, origin)
    // No fragment: the database must be selected even when the earliest page is one of its records.
    const shared = await visit(tab, '/s/' + link.code + '/', 'shared')
    assert.equal(await editable(shared.title), role === 4)
    assert.equal(await editable(shared.description), false)
    assert.equal(await shared.root.locator('.cover').count(), 1)
    assert.equal(await shared.root.locator('.cover-actions button').count(), 0)
    if (role === 4) {
      const delta = await save(tab, () => shared.title.fill('Visitor title'))
      assert.equal(delta.dbs?.db_shared, undefined)
    }
    await verify('shared', role === 4 ? 'Visitor title' : 'shared', 'shared')
    await tab.context().close()
  }

  const full = await openPage(browser, origin, cookie)
  const view = await visit(full, '/#/shared', 'shared')
  assert.equal(await editable(view.description), true)
  await save(full, () => view.title.fill('Owner title'))
  await save(full, () => view.description.fill('Saved description'))
  await view.root.locator('.cover').hover()
  await view.root.getByRole('button', { name: /调整位置|Reposition/ }).click()
  await full.locator('#pop input[type=range]').press('ArrowRight')
  await save(full, () => full.getByRole('button', { name: /保存位置|Save position/ }).click())
  await verify('shared', 'Owner title', 'Owner title', 'Saved description', 43)
  await full.reload()
  await waitForEditor(full, 'shared')
  assert.equal(await view.title.textContent(), 'Owner title')
  assert.equal(await view.description.textContent(), 'Saved description')
  assert.match(await view.root.locator('.cover img').evaluate((node) => node.style.objectPosition), /43%/)
  await full.context().close()
  assert.deepEqual(failures, [])
  console.log(
    'Full-page database ownership, shared landing, locks, linked record history, revocation, title, description and cover persisted without rejected writes',
  )
})
