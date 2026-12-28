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
