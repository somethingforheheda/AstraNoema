import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { setup, note, text, saved, soon } from './collab-fixture.mjs'
const commit = async (api, delta, options = {}) => {
  const { access, versions, rev } = await api('sync')
  const touched = (k) =>
    Object.fromEntries(
      Object.keys(delta[k] || {})
        .filter((id) => versions[k][id] != null)
        .map((id) => [id, versions[k][id]]),
    )
  return api('commit', {
    since: rev,
    access,
    versions: { pages: touched('pages'), dbs: touched('dbs') },
    request: randomUUID(),
    delta,
    ...options,
  })
}
test('A page still accessible through a teamspace must never be labelled as private', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, open, uid, seed } = await setup(base, browser)
    const { id: space } = await admin('space', {
      name: 'Shared projects',
      kind: 'space',
      visibility: 'private',
      role: 4,
    })
    await admin('membership', { id: space, user: uid, role: 4 })
    const page = 'teamproject',
      child = 'nestedwork'
    await commit(editor, { pages: { [page]: note(page) } }, { createInSpace: { page, space } })
    await commit(editor, { pages: { [child]: { ...note(child), parent: page } } })
    await seed(editor, [note('onlymine')])
    assert.equal((await editor('sync')).areas[page], space)
    const p = await open(page)
    try {
      await editor('leave', { id: space })
      await soon(
        async () => (await p.locator('#bar .bl-page-scope').innerText()).includes('共享'),
        'membership did not refresh',
      )
      await p.reload()
      await waitForEditor(p, page)
      const snap = await editor('sync'),
        other = await admin('sync')
      const privateCount = await p
        .locator('#sidebar [data-section="private"] .side-page[data-page="' + page + '"]')
        .count()
      const scope = await p.locator('#bar .bl-page-scope').innerText()
      await p.locator('#bar .bl-share').click()
      const sheet = p.locator('#dialog .bl-share-dialog')
      await sheet.waitFor()
      const info = await sheet.innerText()
      assert.equal(other.areas[page], space)
      assert.equal(other.doc.pages[page].blocks[0].html, 'Original')
      assert.equal(snap.areas.onlymine, 'mine')
      assert.equal(snap.areas[page], 'shared')
      assert.equal(snap.areas[child], 'shared')
      assert.equal(privateCount, 0)
      assert.doesNotMatch(scope, /私人|Private/i)
      assert.match(info, /团队空间|teamspace/i)
      assert.equal(await p.locator('#sidebar .bl-space[data-space="' + space + '"]').count(), 0)
    } finally {
      await p.context().close()
    }
  }))
test('A content editor can change records only when the database source is unlocked', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, open, grant } = await setup(base, browser)
    const page = 'listowner',
      db = 'projectlog',
      row = 'workitem'
    const v = {
      id: 'reference',
      layout: 'table',
      name: 'Table',
      sorts: [],
      filters: [],
      hidden: [],
      widths: {},
      wrap: {},
      calc: {},
    }
    const host = note(page, [
      text('above', 'Intro'),
      { id: 'sheet', type: 'database', html: '', db, views: [v] },
    ])
    const record = { ...note(row), db, parent: page, num: 1, props: { memo: 'OriginalNote' } }
    const columns = [
      { id: 'title', name: 'Item', type: 'title', width: 180, options: [] },
      { id: 'memo', name: 'Memo', type: 'text', width: 166, options: [] },
    ]
    await commit(admin, {
      pages: { [page]: host, [row]: record },
      dbs: { [db]: { id: db, page, title: 'Work', seq: 1, columns, order: [row], templates: [] } },
    })
    await grant(page, 3)
    const p = await open(page)
    const cell = p.locator('.db-row[data-row="' + row + '"] [data-col="memo"]').first()
    const check = async () => cell.getAttribute('aria-readonly')
    const lock = async (on) => {
      const h = (await admin('sync')).doc.pages[page]
      await commit(admin, { pages: { [page]: { ...h, locked: on, updated: Date.now() } } })
      await soon(async () => (await check()) === String(on), 'source lock not reflected in the live grid')
      await p.reload()
      await waitForEditor(p, page)
    }
    try {
      const previous = await check()
      assert.equal(previous, 'false')
      await cell.press('F2')
      const input = p.locator('#pop .cell-input')
      await input.fill('Confirmed')
      const modified = saved(p)
      await input.press('Enter')
      await modified
      assert.equal((await admin('sync')).doc.pages[row].props.memo, 'Confirmed')
      await lock(true)
      const readOnly = await check()
      const projected = await editor('sync')
      assert.equal(projected.pageLocks[page], true)
      await cell.press('F2')
      const editorOpen = await input.count()
      assert.equal(editorOpen, 0)
      await lock(false)
      const unlocked = await check()
      assert.equal((await admin('sync')).doc.pages[row].props.memo, 'Confirmed')
      assert.equal(readOnly, 'true')
      assert.equal(unlocked, 'false')
      assert.equal((await editor('sync')).pageLocks[page], undefined)
    } finally {
      await p.context().close()
    }
  }))

test('Transfer follows owned subpages and database records, preserving other authors', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, uid, seed, grant } = await setup(base, browser)
    const view = { id: 'allrows', name: 'All', layout: 'table', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} }
    const parent = note('parent')
    const child = { ...note('child', [{ id: 'sheet', type: 'database', html: '', db: 'tasks', views: [view] }]), parent: parent.id }
    const row = { ...note('record'), parent: child.id, db: 'tasks', num: 1 }
    const columns = [{ id: 'title', name: 'Task', type: 'title', width: 180, options: [] }]
    await commit(admin, {
      pages: { parent, child, record: row },
      dbs: { tasks: { id: 'tasks', title: 'Tasks', page: child.id, seq: 1, order: [row.id], columns, templates: [] } },
    })
    await grant(parent.id, 4)
    await seed(editor, [{ ...note('contribution'), parent: parent.id }])
    await admin('transfer', { page: parent.id, target: uid })
    const received = await editor('sync')
    for (const key of ['parent', 'child', 'record', 'contribution']) assert.equal(received.owners[key], true)
    await editor('make-private', { page: parent.id, access: received.access })
    const previous = await admin('sync')
    for (const key of ['parent', 'child', 'record']) assert.equal(previous.doc.pages[key], undefined)
    await editor('transfer', { page: parent.id, target: previous.user.id })
    const returned = await admin('sync')
    assert.equal(returned.owners.record, true)
  }))

test('A moved page inherits its new space and does not return to the former space when detached', async () =>
  withWorkspace(async (base, browser) => {
    const { admin } = await setup(base, browser)
    const space = async name => (await admin('space', { name, visibility: 'private' })).id
    const a = await space('Source'), b = await space('Destination')
    const moving = note('moving'), folder = note('folder')
    await commit(admin, { pages: { moving, folder } })
    await admin('move-space', { page: moving.id, space: a })
    await admin('move-space', { page: folder.id, space: b })
    await commit(admin, { pages: { moving: { ...moving, parent: folder.id } } })
    assert.equal((await admin('sync')).areas.moving, b)
    assert.equal((await admin('sharing', { page: moving.id })).space, null)
    await commit(admin, { pages: { moving } })
    assert.equal((await admin('sync')).areas.moving, 'mine')
  }))

test('trash restores only writable placements and never edits a read-only referrer on purge', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, grant, open } = await setup(base, browser)
    const parent = note('container', [{ id: 'present', type: 'page', page: 'attached' }])
    const child = id => ({ ...note(id), parent: parent.id, trash: Date.now() })
    const table = (id, db) => ({ id, type: 'database', db, html: '', views: [
      { id: id + '_view', layout: 'table', name: 'Table', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} },
    ] })
    const title = { id: 'title', name: 'Name', type: 'title', options: [] }
    await commit(editor, {
      pages: {
        mine: note('mine', [table('records', 'source')]),
        obsolete: { ...note('obsolete'), db: 'source', parent: 'mine', num: 1 },
      },
      dbs: { source: { id: 'source', page: 'mine', title: 'Source', order: ['obsolete'], templates: [], seq: 1, columns: [title] } },
    })
    await editor('grant', { page: 'mine', target: (await admin('sync')).user.id, role: 1 })
    await commit(admin, {
      pages: {
        container: parent, attached: child('attached'), detached: child('detached'),
        theirs: note('theirs', [table('their_view', 'other')]),
        referrer: { ...note('referrer'), db: 'other', parent: 'theirs', num: 1, props: { links: ['obsolete'] } },
      },
      dbs: { other: { id: 'other', page: 'theirs', title: 'Read only', order: ['referrer'], seq: 1, templates: [],
        columns: [title, { id: 'links', type: 'relation', target: 'source', name: 'Links', options: [] }] } },
    })
    await grant('container', 1)
    await grant('attached', 5)
    await grant('detached', 5)
    await grant('theirs', 1)
    const record = (await editor('sync')).doc.pages.obsolete
    await commit(editor, { pages: { obsolete: { ...record, trash: Date.now() } } })
    const before = await admin('sync')
    const p = await open('mine')
    try {
      const trash = p.locator('#sidebar button').filter({ hasText: '回收站' }).first()
      if (await trash.isVisible()) await trash.click()
      else {
        await p.locator('#sidebar .side-foot button[aria-label="更多"], #sidebar button[aria-label="更多操作"]').last().click()
        await p.locator('#pop .item').filter({ hasText: '回收站' }).first().click()
      }
      const row = id => p.locator('#dialog .trash-row').filter({ hasText: 'Page ' + id })
      await row('detached').waitFor()
      assert.equal(await row('detached').locator('[aria-label="恢复"]').count(), 0)
      await Promise.all([saved(p), row('attached').locator('[aria-label="恢复"]').click()])
      await row('obsolete').locator('[aria-label="永久删除"]').click()
      await Promise.all([saved(p), p.locator('#dialog .modal-foot button').filter({ hasText: '永久删除' }).click()])
      const after = await admin('sync')
      assert.ok(after.doc.pages.detached.trash)
      assert.ok(!after.doc.pages.attached.trash)
      assert.equal(after.versions.pages.container, before.versions.pages.container)
      assert.equal(after.doc.pages.obsolete, undefined)
      assert.equal(after.versions.pages.referrer, before.versions.pages.referrer)
      assert.ok(!after.doc.pages.referrer.props.links?.includes('obsolete'))
    } finally {
      await p.context().close()
    }
  }))
