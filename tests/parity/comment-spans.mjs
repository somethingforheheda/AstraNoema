// True editor operations and the two independent discussion projections.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withWorkspace, waitForEditor } from './browser.mjs'
import { note, saved, setup, soon, text } from './collab-fixture.mjs'

const prefix = '📚潮汐时间，第二处'
const target = '潮汐时间'
const source = prefix + target + '。'
const offset = Array.from(prefix).length
const payload = (page, block) => ({ page, block, body: '第二处评论', quote: target, offset })
const items = async (api, page) => (await api('discussion', { page })).items
async function edit(p, bid, at, key = 'Enter') {
  await p.locator('#scroll [data-bid="' + bid + '"] .rich').evaluate((el, at) => {
    el.scrollIntoView({ block: 'center' })
    el.focus()
    getSelection().collapse(el.firstChild, at)
  }, at)
  await Promise.all([saved(p), p.keyboard.press(key)])
}
const highlights = (p, style = 'bl-discussion') => p.evaluate(style =>
  [...(CSS.highlights.get(style) || [])].map(r => [
    r.startContainer.parentElement.closest('[data-bid]').dataset.bid, r.startOffset, r.toString(),
  ]), style)
async function check(p, expected) {
  await soon(async () => JSON.stringify(await highlights(p)) === JSON.stringify(expected),
    'highlights must match the exact paragraph, UTF-16 position and text ' + JSON.stringify(expected))
}
const pane = p => p.locator('[data-pane="comments"]')
async function jump(p, id, expected) {
  if (!(await pane(p).isVisible())) await p.locator('#bar [aria-label="评论"]').click()
  const entry = pane(p).locator('[data-comment="' + id + '"]')
  await entry.locator('.bl-quote').click()
  assert.equal((await entry.innerText()).includes('原选区已更新'), false)
  assert.deepEqual(await highlights(p, 'bl-quote'), expected)
  const row = p.locator('#scroll [data-bid="' + expected[0][0] + '"]')
  await soon(() => row.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return rect.top < innerHeight && rect.bottom > 0
  }), 'the quoted row is on screen')
}
const history = async (p, key) => {
  await p.locator('#scroll .page-title').focus()
  await Promise.all([saved(p), p.keyboard.press(key)])
}

test('2048 paragraphs keep the second occurrence after splitting, joining, undo and redo', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const cases = ['before', 'inside', 'merge']
    const make = kind => {
      const blocks = Array.from({ length: 2048 }, (_, i) => text(kind + i, '段落 ' + i + '。' + '星念写作日记。'.repeat(5)))
      blocks[kind === 'inside' ? 0 : 2047].html = source
      return note(kind, blocks)
    }
    await seed(admin, cases.map(make))
    for (const page of cases) {
      const i = page === 'inside' ? 0 : 2047, bid = page + i
      await grant(page, 2)
      const { id } = await editor('comment', payload(page, bid))
      const reply = await admin('comment', { page, parent: id, body: '跟随原文的回复' })
      const p = await open(page, true)
      try {
        const original = [[bid, prefix.length, target]]
        await check(p, original)
        const merge = page === 'merge'
        await edit(p, bid, merge ? 0 : prefix.length + (page === 'inside' ? 2 : 0), merge ? 'Backspace' : 'Enter')
        const rows = (await admin('sync')).doc.pages[page].blocks
        assert.equal(rows.length, merge ? 2047 : 2049)
        const expected = merge ? [[rows[i - 1].id, rows[i - 1].html.lastIndexOf(target), target]]
          : page === 'before' ? [[rows[i + 1].id, 0, target]]
            : [[bid, prefix.length, '潮汐'], [rows[i + 1].id, 0, '时间']]
        const visible = await items(editor, page)
        assert.equal(visible.find(r => r.id === reply.id)?.bid, expected[0][0])
        const thread = visible.find(r => r.id === id)
        assert.equal(thread.bid, expected[0][0])
        if (page === 'inside') {
          assert.equal(thread.offset, null)
          assert.deepEqual(thread.parts, [
            { bid, offset, length: 2 },
            { bid: rows[1].id, offset: 0, length: 2 },
          ])
        }
        await check(p, expected)
        await p.locator('#scroll').evaluate((el, top) => { el.scrollTop = top ? 0 : el.scrollHeight }, !!i)
        await jump(p, id, expected)
        await p.keyboard.press('Escape')
        await history(p, 'ControlOrMeta+z')
        await check(p, original)
        assert.equal((await items(editor, page)).find(r => r.id === id).offset, offset)
        await history(p, 'ControlOrMeta+Shift+z')
        await check(p, expected)
        const reader = await open(page)
        try {
          await check(reader, expected)
          await jump(reader, id, expected)
          assert.equal(await pane(reader).locator('.bl-reply').count(), 1)
        } finally { await reader.context().close() }
      } finally { await p.context().close() }
    }
  }))

test('a live collaborator sees nested split ranges without losing a comment draft or following a duplicate in another lane', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const lane = (id, html, side, nested) => ({
      ...text(id, html), columns: 'outer', side, columnWidths: [60, 40],
      ...(nested == null ? {} : { columnPath: [{ id: 'inner', side: nested, widths: [1, 1] }] }),
    })
    const page = 'columns'
    await seed(admin, [note(page, [lane('a', source, 0, 0), lane('b', '时间。', 0, 1), lane('c', source, 1)])])
    await grant(page, 2)
    const { id } = await editor('comment', payload(page, 'a'))
    const p = await open(page, true), other = await open(page)
    try {
      await other.locator('#bar [aria-label="评论"]').click()
      const draft = pane(other).locator('textarea').last()
      await draft.fill('未提交的讨论草稿')
      await edit(p, 'a', prefix.length + 2)
      const thread = (await items(editor, page)).find(r => r.id === id)
      assert.equal(thread.parts.length, 2)
      const expected = [['a', prefix.length, '潮汐'], [thread.parts[1].bid, 0, '时间']]
      await check(other, expected)
      await jump(other, id, expected)
      assert.equal(await draft.inputValue(), '未提交的讨论草稿')
      await history(p, 'ControlOrMeta+z')
      await check(other, [['a', prefix.length, target]])
      await history(p, 'ControlOrMeta+Shift+z')
      await check(other, expected)
      assert.equal(await draft.inputValue(), '未提交的讨论草稿')
      const copy = (await admin('sync')).doc.pages[page]
      copy.blocks.splice(1, 1)
      await seed(admin, [copy])
      const stale = (await items(editor, page)).find(r => r.id === id)
      assert.equal(stale.offset, null)
      assert.equal(stale.parts, undefined)
      await pane(other).getByText('原选区已更新，请核对正文', { exact: true }).waitFor()
      assert.equal(await pane(other).locator('[data-comment="' + id + '"] .bl-quote').count(), 0)
      assert.deepEqual(await highlights(other, 'bl-quote'), [])
      assert.deepEqual(await highlights(other), [])
      assert.equal(await draft.inputValue(), '未提交的讨论草稿')
    } finally { await p.context().close(); await other.context().close() }
  }))

test('a client receiving a legacy detached offset never jumps to the first same-named phrase', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const page = 'legacy'
    await seed(admin, [note(page, [text('a', source)])])
    const { id } = await admin('comment', payload(page, 'a'))
    await seed(admin, [note(page, [text('a', prefix + '潮汐'), text('b', '时间。')])])
    const p = await open(page, true)
    try {
      await p.route('**/api/team', async route => {
        if (route.request().postDataJSON()?.action !== 'discussion') return route.continue()
        const response = await route.fetch()
        const json = await response.json()
        for (const row of json.items) delete row.parts
        await route.fulfill({ response, json })
      })
      await p.reload()
      await waitForEditor(p, page)
      await p.locator('#bar [aria-label="评论"]').click()
      await pane(p).getByText('原选区已更新，请核对正文', { exact: true }).waitFor()
      assert.equal(await pane(p).locator('[data-comment="' + id + '"] .bl-quote').count(), 0)
      assert.deepEqual(await highlights(p), [])
      assert.deepEqual(await highlights(p, 'bl-quote'), [])
    } finally { await p.context().close() }
  }))

test('revoking access to just the referenced page clears a collaborator’s open quote and suggestion', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const page = 'publictext', linked = 'privatebook'
    const ref = '<a href="#/' + linked + '">隐私后段</a>'
    await seed(admin, [note(page, [text('a', '开头' + ref)]), { ...note(linked), title: '隐私后段' }])
    await grant(page, 4)
    await grant(linked, 1)
    const params = { page, block: 'a', quote: '开头隐私后段', offset: 0, body: '原有讨论' }
    const { id } = await editor('comment', params)
    await admin('comment', { ...params, replacement: '保密建议', body: '核对' })
    await seed(admin, [note(page, [text('a', '开头'), text('b', ref)])])
    const p = await open(page)
    try {
      const expected = [['a', 0, '开头'], ['b', 0, '隐私后段']]
      await check(p, expected)
      await jump(p, id, expected)
      await grant(linked, 0)
      await soon(async () => (await p.locator('#scroll [data-bid="b"] .rich').textContent()).includes('无权限'),
        'the linked reference must become private')
      await soon(async () => !(await highlights(p)).length && !(await highlights(p, 'bl-quote')).length,
        'both active and clicked highlights must be cleared')
      if (!await pane(p).isVisible()) await p.locator('#bar [aria-label="评论"]').click()
      const entry = pane(p).locator('[data-comment="' + id + '"]')
      await entry.getByText('原有讨论', { exact: true }).waitFor()
      await soon(async () => !(await pane(p).innerText()).includes('隐私后段'), 'the old quotation is hidden')
      assert.equal((await pane(p).innerText()).includes('保密建议'), false)
      assert.equal(await entry.locator('.bl-quote').count(), 0)
      assert.equal((await items(admin, page)).find(r => r.id === id).parts.length, 2)
    } finally { await p.context().close() }
  }))

test('many highlights stay in the live document and ignore folded or removed text after repaint', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const page = 'indexedcomments'
    const rows = Array.from({ length: 12 }, (_, i) => text('row' + i, source))
    const folded = { ...text('fold', '折叠'), type: 'toggle', closed: true }
    const child = { ...text('hidden', source), depth: 1 }
    await seed(admin, [note(page, [...rows, folded, child, text('tail', '末段')])])
    await grant(page, 4)
    for (const row of [...rows, child]) await admin('comment', payload(page, row.id))
    const expected = rows.map(r => [r.id, prefix.length, target])
    const p = await open(page)
    try {
      await check(p, expected)
      // During transitions a stale copy can precede the real editor.
      await p.evaluate(() => {
        const doc = document.querySelector('#scroll [data-doc="indexedcomments"]')
        const copy = doc.cloneNode(false)
        copy.hidden = true
        copy.id = 'departing-copy'
        for (const id of ['row0', 'row6']) copy.append(doc.querySelector('[data-bid="' + id + '"]').cloneNode(true))
        document.body.prepend(copy)
      })
      await edit(p, 'tail', 2, 'x')
      await check(p, expected)
      assert.equal(await p.evaluate(() => [...CSS.highlights.get('bl-discussion')].every(r =>
        r.startContainer.parentElement.closest('#scroll'))), true)
      await p.evaluate(() => document.getElementById('departing-copy').remove())
      const changed = (await admin('sync')).doc.pages[page]
      changed.blocks.splice(3, 1)
      await seed(admin, [changed])
      await check(p, expected.filter(([id]) => id !== 'row3'))
      await grant(page, 0)
      await soon(async () => !(await highlights(p)).length, 'revoked paragraphs cannot stay highlighted')
    } finally { await p.context().close() }
  }))

test('a visible duplicate keeps its own range beside a private inline link across access changes', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const page = 'duplicate', privatePage = 'privatequote'
    const label = '无权限的页面', secret = '链接里的潮汐时间'
    const ref = '<a href="#/' + privatePage + '">' + secret + '</a>'
    await seed(admin, [note(page, [text('line', ref + source + ref)]), { ...note(privatePage), title: secret }])
    await grant(page, 4)
    const { id } = await editor('comment', { ...payload(page, 'line'), offset: label.length + offset })
    const privateEntry = await admin('comment', {
      ...payload(page, 'line'), offset: '链接里的'.length, body: '另一个讨论', replacement: '敏感建议',
    })
    const reader = await open(page)
    const allowed = [['line', prefix.length, target]]
    const painted = count => reader.evaluate(count => {
      const ranges = [...(CSS.highlights.get('bl-discussion') || [])]
      return ranges.length === count && ranges.every(r =>
        r.startContainer.isConnected && r.startContainer.parentElement?.closest('[data-bid="line"]'))
    }, count)
    try {
      const restricted = async () => {
        const data = await items(editor, page)
        assert.equal(data.find(row => row.id === id).offset, label.length + offset)
        const row = data.find(row => row.id === privateEntry.id)
        assert.equal(row.offset, null)
        assert.equal(row.proposal, null)
        assert.equal(row.quote, '受保护的内容')
        await soon(() => painted(1), 'only the live visible duplicate should be highlighted')
        await check(reader, allowed)
        await jump(reader, id, allowed)
        assert.equal((await pane(reader).innerText()).includes('敏感建议'), false)
      }
      await restricted()
      await grant(privatePage, 1)
      await soon(() => painted(2), 'both selections are now visible')
      assert.equal((await items(editor, page)).find(row => row.id === id).offset, secret.length + offset)
      await grant(privatePage, 0)
      await restricted()
    } finally { await reader.context().close() }
  }))

test('a detached ordinary annotation and its reply survive joining paragraphs without a false highlight', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const page = 'detached'
    await seed(admin, [note(page, [text('left', target), text('right', target)])])
    await grant(page, 4)
    const { id } = await editor('comment', { ...payload(page, 'right'), offset: 0 })
    const reply = await admin('comment', { page, parent: id, body: '回复仍在' })
    const owner = await open(page, true), reader = await open(page)
    try {
      await check(reader, [['right', 0, target]])
      await reader.locator('#bar [aria-label="评论"]').click()
      await pane(reader).locator('textarea').last().fill('保留讨论草稿')
      const ack = saved(owner)
      await owner.locator('#scroll [data-bid="right"] .rich').fill('已经改写')
      await ack
      await check(reader, [])
      await edit(owner, 'right', 0, 'Backspace')
      for (const key of [null, 'ControlOrMeta+z', 'ControlOrMeta+Shift+z']) {
        if (key) await history(owner, key)
        const data = await items(editor, page)
        assert.equal(data.find(row => row.id === id).bid, 'left')
        assert.equal(data.find(row => row.id === id).offset, null)
        assert.equal(data.find(row => row.id === reply.id).bid, 'left')
        await pane(reader).getByText('回复仍在', { exact: true }).waitFor()
        assert.equal(await pane(reader).locator('textarea').last().inputValue(), '保留讨论草稿')
        await check(reader, [])
      }
    } finally { await owner.context().close(); await reader.context().close() }
  }))
