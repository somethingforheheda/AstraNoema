import assert from 'node:assert/strict'
import { test } from 'node:test'
import './ime-composition.mjs'
import './block-attributes.mjs'
import './collab-protected-conflict-and-offline-rebase.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { text, note, doc, prose, soon, setup, switchTo, saved, html } from './collab-fixture.mjs'
test(
  'A rejected save does not delete unrelated edits or replay revoked changes',
  { timeout: 90000 },
  async (t) =>
    withWorkspace(async (base, browser) => {
      const { admin, editor, grant, seed, open } = await setup(base, browser)
      const cases = ['plain', 'paragraph', 'shared', 'both', 'downgrade', 'removed']
      for (const kind of cases)
        await t.test(kind, async () => {
          const a = 'a_' + kind,
            b = 'b_' + kind
          const shared = kind === 'shared' || kind === 'both',
            solo = kind === 'downgrade' || kind === 'removed'
          await seed(admin, [note(a), ...(shared ? [note(b)] : [])])
          await grant(a, 4)
          if (!solo) {
            if (shared) await grant(b, 4)
            else await seed(editor, [note(b)])
          }
          const p = await open(a)
          const intercepted = Promise.withResolvers(),
            go = Promise.withResolvers()
          const writes = [],
            alerts = []
          try {
            await p.route('**/api/team', async (route) => {
              const j = route.request().postDataJSON()
              if (j?.action === 'commit') {
                writes.push(Object.keys(j.delta.pages))
                if (writes.length === 1) {
                  intercepted.resolve()
                  await go.promise
                }
              }
              await route.continue().catch(() => {})
            })
            p.on('pageerror', (e) => alerts.push(String(e)))
            const rejected = saved(p, 403)
            await prose(p, a).click()
            await p.keyboard.press('End')
            await p.keyboard.insertText(' Rejected draft')
            await Promise.race([
              intercepted.promise,
              delay(9000, null, { ref: false }).then(() => {
                throw Error('save not dispatched')
              }),
            ])
            assert.deepEqual(writes, [[a]])
            if (!solo) {
              await switchTo(p, b)
              await prose(p, b).click()
              await p.keyboard.press('End')
              if (['paragraph', 'both'].includes(kind)) await p.keyboard.press('Enter')
              await p.keyboard.insertText(' Keep this')
              assert.match(await doc(p, b).innerText(), /Keep this/)
            }
            await grant(a, kind === 'removed' || kind === 'both' ? 0 : 1)
            go.resolve()
            await rejected
            if (solo && kind === 'removed') await doc(p, a).waitFor({ state: 'detached' })
            else if (solo) {
              await p.locator('#dialog .bl-quote').filter({ hasText: 'Rejected draft' }).waitFor()
              assert.equal(await prose(p, a).evaluate((e) => e.isContentEditable), false)
              assert.match(
                await p.locator('.save-indicator .edit-state').first().innerText(),
                /未保存|not saved/i,
              )
              assert.equal(await prose(p, a).textContent(), 'Original')
            } else {
              await soon(async () => /Keep this/.test(await html(editor, b)), 'unrelated draft disappeared')
              assert.deepEqual(writes, [[a], [b]])
            }
            const body = await p.locator('body').innerText()
            assert.equal(await html(admin, a), 'Original')
            assert.equal((await prose(p, b).count()) > 0, !solo)
            assert.equal(
              writes.slice(1).some((ids) => ids.includes(a)),
              false,
            )
            assert.deepEqual(alerts, [])
            if (!solo) {
              const h = await html(editor, b)
              if (kind === 'shared') {
                await switchTo(p, a)
                const warning = p.locator('.save-indicator .edit-state.warn')
                await warning.click()
                await p.locator('#dialog .bl-quote').filter({ hasText: 'Rejected draft' }).waitFor()
                await p.keyboard.press('Escape')
                await switchTo(p, b)
              }
              await p.reload()
              await waitForEditor(p, b)
              assert.match(h, /Keep this/, 'unrelated input must be stored')
              assert.match(await doc(p, b).innerText(), /Keep this/)
            } else if (kind === 'removed') assert.ok(!body.includes('Rejected draft'))
            else {
              await grant(a, 0)
              await doc(p, a).waitFor({ state: 'detached' })
              await p.getByText(/Rejected draft/).waitFor({ state: 'detached' })
            }
          } finally {
            go.resolve()
            await p.context().close()
          }
        })
    }),
)

test('Cross-page shortcut must not change another note in the background', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [note('first'), note('other')])
    const p = await open('first', true)
    try {
      const commits = []
      p.on('request', (r) => {
        if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit')
          commits.push(Object.keys(r.postDataJSON().delta.pages))
      })
      await prose(p, 'first').click()
      await p.keyboard.press('End')
      const done = saved(p)
      await p.keyboard.insertText(' saved')
      await done
      assert.equal(await html(admin, 'first'), 'Original saved')
      await switchTo(p, 'other')
      await p.keyboard.press('ControlOrMeta+z')
      await delay(510)
      const after = await html(admin, 'first')
      const visible = await p.locator('#scroll [data-doc]').first().getAttribute('data-doc')
      assert.equal(visible, 'other')
      assert.equal(after, 'Original saved')
      assert.deepEqual(commits, [['first']])
      await switchTo(p, 'first')
      const undone = saved(p)
      await p.keyboard.press('ControlOrMeta+z')
      await undone
      assert.equal(await html(admin, 'first'), 'Original')
      await switchTo(p, 'other')
      await p.keyboard.press('ControlOrMeta+Shift+z')
      await delay(480)
      assert.equal(await html(admin, 'first'), 'Original')
      await switchTo(p, 'first')
      const redone = saved(p)
      await p.keyboard.press('ControlOrMeta+Shift+z')
      await redone
      assert.equal(await html(admin, 'first'), 'Original saved')
    } finally {
      await p.context().close()
    }
  }))

test('Simple table editor retains the caret after another author inserts a paragraph', async () =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const id = 'matrix'
    await seed(admin, [
      note(id, [
        text('heading', 'Introduction'),
        {
          id: 'sheet',
          type: 'table',
          html: '',
          cells: [
            ['Task', 'Owner'],
            ['ABC', 'Designer'],
          ],
          widths: [220, 180],
          header: true,
        },
      ]),
    ])
    await grant(id, 4)
    const [host, tab] = await Promise.all([open(id, true), open(id)])
    try {
      const cell = doc(tab, id).locator('.simple-edit[data-coord="1-0"]')
      await cell.click()
      await tab.keyboard.press('End')
      const first = saved(tab)
      await tab.keyboard.insertText('1')
      await first
      assert.ok(await cell.evaluate((el) => el === document.activeElement))
      const peer = saved(host)
      await prose(host, id).click()
      await host.keyboard.press('End')
      await host.keyboard.press('Enter')
      await host.keyboard.insertText('Peer note')
      await peer
      await doc(tab, id).getByText('Peer note', { exact: true }).waitFor()
      const focused = await cell.evaluate((el) => el === document.activeElement)
      await tab.keyboard.insertText('2')
      await soon(
        async () =>
          (await editor('sync')).doc.pages[id].blocks.find((x) => x.type === 'table').cells[1][0] ===
          'ABC12',
        'table continuation lost',
      )
      const final = (await editor('sync')).doc.pages[id].blocks.find((x) => x.type === 'table').cells[1][0]
      assert.equal(final, 'ABC12')
      assert.ok(focused)
    } finally {
      await host.context().close()
      await tab.context().close()
    }
  }))

test('Table input after local commands', async (t) =>
  withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const id = 'table_key'
    for (const action of ['undo', 'Backspace', 'Delete', 'redo', 'cut'])
      await t.test(action, async () => {
        const page = id + action
        await seed(admin, [
          note(page, [
            text(page + '_p', 'Introduction'),
            {
              id: page + '_sheet',
              type: 'table',
              html: '',
              cells: [
                ['Task', 'Owner'],
                ['ABC', 'Designer'],
              ],
              widths: [220, 180],
              header: true,
            },
          ]),
        ])
        const p = await open(page, true)
        try {
          const cell = doc(p, page).locator('.simple-edit[data-coord="1-0"]')
          await cell.click()
          await p.keyboard.press('End')
          if (action === 'undo' || action === 'redo') {
            const save = saved(p)
            await p.keyboard.insertText('1')
            await save
            const undone = saved(p)
            await p.keyboard.press('ControlOrMeta+z')
            await undone
            if (action === 'redo') {
              const redone = saved(p)
              await p.keyboard.press('ControlOrMeta+Shift+z')
              await redone
            }
          } else {
            await p.keyboard.press('Shift+ArrowRight')
            assert.equal(await doc(p, page).locator('td.simple-picked').count(), 2)
            await p.keyboard.press(action === 'cut' ? 'ControlOrMeta+x' : action)
          }
          const focus = await p.evaluate(
            () => document.activeElement?.dataset.coord || document.activeElement?.tagName,
          )
          await p.keyboard.insertText('Z')
          await soon(
            async () => (await admin('sync')).doc.pages[page].blocks[1].cells[1][0].includes('Z'),
            'table edit not committed',
          )
          const final = (await admin('sync')).doc.pages[page].blocks[1].cells[1]
          assert.equal(focus, '1-0')
          assert.deepEqual(
            final,
            action === 'undo'
              ? ['ABCZ', 'Designer']
              : action === 'redo'
                ? ['ABC1Z', 'Designer']
                : ['Z', ''],
          )
          await p.reload()
          await waitForEditor(p, page)
          assert.equal(await cell.textContent(), final[0])
        } finally {
          await p.context().close()
        }
      })
  }))

test('two contributors can save different table cells and compare a same-cell conflict', { timeout: 50000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, editor, grant, seed, open } = await setup(base, browser)
    for (const conflict of [false, true]) {
      const id = conflict ? 'same_cell' : 'different_cells'
      await seed(admin, [note(id, [{ id: 'grid', type: 'table', widths: [150, 150], cells: [['A', 'B'], ['C', 'D']] }])])
      await grant(id, 4)
      const page = await open(id, true)
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      const entered = Promise.withResolvers(), resume = Promise.withResolvers()
      let hold = true
      await page.route('**/api/team', async route => {
        if (hold && route.request().postDataJSON()?.action === 'commit') {
          hold = false
          entered.resolve()
          await resume.promise
        }
        await route.continue().catch(() => {})
      })
      try {
        const result = saved(page, conflict ? 409 : 200)
        const field = page.locator('.simple-edit[data-coord="0-1"]')
        await field.fill('Local entry')
        await Promise.race([entered.promise, delay(5000, null, { ref: false }).then(() => { throw Error('No local save') })])
        const remote = (await editor('sync')).doc.pages[id]
        remote.blocks[0].cells[1][0] = 'Peer entry'
        if (conflict) remote.blocks[0].cells[0][1] = '<b>Second version</b>'
        await seed(editor, [remote])
        resume.resolve()
        await result
        const modal = page.locator('#dialog .bl-merge')
        if (conflict) {
          await modal.waitFor()
          const local = await modal.locator('.bl-conflict').first().innerText()
          const shared = await modal.locator('.bl-conflict').last().innerText()
          assert.match(local, /第 1 行第 2 列/)
          assert.match(local, /Local entry/)
          assert.match(shared, /Second version/)
          assert.doesNotMatch(shared, /<b>|\[table\]/)
          assert.equal(await modal.getByRole('button', { name: '保留两边内容' }).count(), 0)
          if (process.env.BN_SHOTS) await modal.screenshot({ path: process.env.BN_SHOTS + '/cell-conflict.png' })
          const committed = saved(page)
          await modal.getByRole('button', { name: '采用我的版本' }).click()
          await committed
        }
        assert.equal(await modal.count(), 0)
        const checked = (await admin('sync')).doc.pages[id]
        assert.deepEqual(checked.blocks[0].cells, [['A', 'Local entry'], ['Peer entry', 'D']])
        await page.reload()
        await waitForEditor(page, id)
        assert.equal(await field.innerText(), 'Local entry')
        assert.equal(await page.locator('.simple-edit[data-coord="1-0"]').innerText(), 'Peer entry')
        assert.deepEqual(errors, [])
      } finally {
        resume.resolve()
        await page.context().close()
      }
    }
  })
})

test('an open simple table menu follows a moved table but refuses to delete changed cells', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, editor, grant, seed, open } = await setup(base, browser)
    const id = 'table_menu'
    await seed(admin, [note(id, [{ id: 'grid', type: 'table', header: false, widths: [150, 150], cells: [['A', 'B'], ['C', 'D']] }])])
    await grant(id, 4)
    const page = await open(id)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const tools = page.locator('[data-bid=grid] .simple-tools')
    const choice = name => page.locator('#pop .item, #pop label').filter({ hasText: name }).first()
    try {
      await tools.click({ force: true })
      await choice('标题行').waitFor()
      const before = (await admin('sync')).doc.pages[id]
      before.blocks.unshift(text('added', 'Other paragraph'))
      await seed(admin, [before])
      await page.locator('[data-bid=added]').waitFor()
      await Promise.all([saved(page), choice('标题行').click()])
      const current = (await editor('sync')).doc.pages[id]
      assert.equal(current.blocks[0].html, 'Other paragraph')
      assert.equal(current.blocks[1].header, true)
      // The switch intentionally keeps this menu open. A forced click through
      // it can hit the moved switch itself and undo the just-saved change.
      await page.keyboard.press('Escape')
      await choice('标题行').waitFor({ state: 'detached' })
      await page.mouse.move(4, 4)
      await tools.click()
      await choice('删除表格').waitFor()
      current.blocks[1].cells[0][1] = 'New value'
      await seed(admin, [current])
      await page.locator('[data-bid=grid]').getByText('New value', { exact: true }).waitFor()
      await choice('删除表格').click()
      await page.locator('#toast').getByText(/表格或权限已变化/).waitFor()
      const kept = (await admin('sync')).doc.pages[id].blocks[1]
      assert.equal(kept.cells[0][1], 'New value')
      assert.equal(kept.header, true)
      assert.deepEqual(errors, [])
    } finally { await page.context().close() }
  })
})

test('multiline caret and backwards selections count line breaks on block moves and peer renders', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'multiline'
    const lines = Array.from({ length: 10 }, (_, i) => 'L' + String(i + 1).padStart(2, '0'))
    await seed(admin, [note(id, [
      { ...text('code', lines.join('<br>')), type: 'code', language: 'Plain text' },
      text('body', '第一行<br>🌊第二行<br>保留这行'), text('bottom', 'Last'),
    ])])
    await grant(id, 4)
    const page = await open(id)
    const code = page.locator('#scroll [data-bid=code] .rich')
    const body = page.locator('#scroll [data-bid=body] .rich')
    const end = el => {
      el.focus()
      getSelection().collapse(el, el.childNodes.length)
    }
    async function peerInsert(key) {
      const remote = (await admin('sync')).doc.pages[id]
      remote.blocks.push(text(key, 'Peer paragraph'))
      await seed(admin, [remote])
      await page.locator('#scroll [data-bid="' + key + '"]').waitFor()
    }
    try {
      await code.evaluate(end)
      await Promise.all([saved(page), page.keyboard.press('ControlOrMeta+Shift+ArrowDown')])
      await Promise.all([saved(page), page.keyboard.insertText(' local')])
      assert.equal(await code.innerText(), lines.join('\n') + ' local')
      await peerInsert('peer1')
      await Promise.all([saved(page), page.keyboard.insertText(' after peer')])
      assert.equal(await code.innerText(), lines.join('\n') + ' local after peer')
      await body.evaluate(el => {
        el.focus()
        const node = el.lastChild
        getSelection().setBaseAndExtent(node, node.length, node, 2)
      })
      await peerInsert('peer2')
      assert.deepEqual(await body.evaluate(el => {
        const s = getSelection()
        return [el === document.activeElement, s.toString(), s.anchorOffset > s.focusOffset]
      }), [true, '这行', true])
      await Promise.all([saved(page), page.keyboard.insertText('段落')])
      await page.reload()
      await waitForEditor(page, id)
      assert.equal(await body.innerText(), '第一行\n🌊第二行\n保留段落')
      assert.equal(await code.innerText(), lines.join('\n') + ' local after peer')
    } finally { await page.context().close() }
  })
})

test('paragraph splits and merges preserve a redacted reference on its original block', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const secret = '<a class="mention" data-ref="hidden_page" href="#/hidden_page">Private page</a>'
    const original = 'Before ' + secret + ' after'
    await seed(admin, [note('hidden_page')])
    for (const key of ['Enter', 'Backspace', 'Delete']) {
      const id = 'redacted_' + key, first = id + '_a', second = id + '_b'
      await seed(admin, [note(id, [text(first, 'Start'), text(second, original)])])
      await grant(id, 4)
      const p = await open(id)
      const live = async () => (await admin('sync')).doc.pages[id].blocks
      try {
        const reference = p.locator('[data-bid="' + second + '"] [data-bl-private="0"]')
        await reference.waitFor()
        const field = p.locator('[data-bid="' + (key === 'Delete' ? first : second) + '"] .rich')
        await field.evaluate((el, end) => {
          el.focus()
          getSelection().collapse(el, end ? el.childNodes.length : 0)
        }, key === 'Delete')
        await Promise.all([saved(p), p.keyboard.press(key)])
        const expected = await live()
        assert.equal(expected.length, key === 'Enter' ? 3 : 1)
        assert.equal(expected.at(-1).id, second)
        assert.equal(expected.at(-1).html, (key === 'Enter' ? '' : 'Start') + original)
        assert.equal(await reference.count(), 1)
        await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+z')])
        assert.equal((await live()).at(-1).html, original)
        await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+Shift+z')])
        assert.deepEqual(await live(), expected)
        const projected = (await editor('sync')).doc.pages[id]
        assert.doesNotMatch(JSON.stringify(projected), /hidden_page|Private page/)
        await reference.evaluate(el => {
          const parent = el.closest('.rich')
          parent.focus()
          const r = document.createRange()
          r.selectNode(el)
          const selection = getSelection()
          selection.removeAllRanges()
          selection.addRange(r)
        })
        await p.keyboard.press('Backspace')
        await p.locator('#toast').getByText(/受保护的引用需要保留/).waitFor()
        assert.equal(await reference.count(), 1)
        assert.equal(await p.locator('#dialog .modal').count(), 0)
        assert.deepEqual(await live(), expected)
      } finally { await p.context().close() }
    }
  })
})

test('long paragraphs split, join and replay without rebuilding unrelated editors', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    const id = 'paragraphs'
    const blocks = Array.from({ length: 1000 }, (_, i) => text('para' + i, '正文 ' + i))
    blocks[600].html = '开头🌿结尾'
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    try {
      const left = p.locator('[data-bid=para600] .rich')
      const right = p.locator('[data-bid=para600] + .block .rich')
      await p.locator('[data-bid=para602]').evaluate(el => { window.neighbor = el })
      const current = async () => (await admin('sync')).doc.pages[id].blocks
      const press = async key => {
        await Promise.all([saved(p), p.keyboard.press(key)])
        assert.ok(await p.evaluate(() => window.neighbor.isConnected), key)
      }
      await left.evaluate(el => {
        el.scrollIntoView({ block: 'center' })
        el.focus()
        getSelection().collapse(el.firstChild, 4)
      })
      await press('Enter')
      const split = await current()
      const inserted = split[601].id
      assert.equal(split.length, 1001)
      assert.equal(split[600].html, '开头🌿')
      assert.equal(split[601].html, '结尾')
      assert.ok(await right.evaluate(el => el === document.activeElement && getSelection().focusOffset === 0))
      await press('ControlOrMeta+z')
      assert.equal((await current())[600].html, '开头🌿结尾')
      assert.ok(await left.evaluate(el => el === document.activeElement))
      await press('ControlOrMeta+Shift+z')
      assert.equal((await current())[601].id, inserted)
      assert.equal(await right.textContent(), '结尾')
      const atStart = el => el === document.activeElement && getSelection().isCollapsed &&
        el.contains(getSelection().focusNode) && getSelection().focusOffset === 0
      assert.ok(await right.evaluate(atStart))
      await press('Backspace')
      assert.equal((await current())[600].html, '开头🌿结尾')
      await press('ControlOrMeta+z')
      assert.ok(await right.evaluate(atStart))
      // Home/End scroll the document on macOS. Put the caret exactly at
      // the join point, including both UTF-16 units of the emoji.
      await left.evaluate(el => {
        el.focus()
        getSelection().collapse(el.firstChild, el.firstChild.length)
      })
      assert.equal(await left.evaluate(el => getSelection().focusOffset), 4)
      await press('Delete')
      const joined = await current()
      assert.equal(joined.length, 1000)
      assert.equal(joined[600].html, '开头🌿结尾')
      const neighbor = p.locator('[data-bid=para601] .rich')
      await neighbor.evaluate(el => {
        el.focus()
        getSelection().collapse(el.firstChild, el.textContent.length)
      })
      await Promise.all([saved(p), p.keyboard.insertText('邻段编辑')])
      assert.equal((await current())[601].html, '正文 601邻段编辑')
      await press('ControlOrMeta+z')
      await press('ControlOrMeta+Shift+z')
      assert.equal((await current())[601].html, '正文 601邻段编辑')
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await left.textContent(), '开头🌿结尾')
      assert.equal(await neighbor.textContent(), '正文 601邻段编辑')
      assert.deepEqual(errors, [])
    } finally { await p.context().close() }
  })
})

test('editing at the end of a long note retains the article through deletion, undo and repeated returns', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'tail'
    const blocks = Array.from({ length: 144 }, (_, i) => text('tail_' + i, '正文 ' + i))
    blocks.push({ ...text('quote', '上一块是引文。'), type: 'quote' }, text('end', '终点试写'))
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    const last = p.locator('[data-bid=end] .rich')
    const read = async () => (await admin('sync')).doc.pages[id].blocks
    const original = await read()
    const press = key => () => p.keyboard.press(key)
    const submit = async action => {
      await Promise.all([saved(p), action()])
      assert.ok(await p.evaluate(() => window.canary.isConnected))
    }
    try {
      await p.locator('[data-bid=tail_10]').evaluate(el => { window.canary = el })
      await last.evaluate(el => {
        window.lastHost = el
        el.focus()
        getSelection().collapse(el.firstChild, el.firstChild.length)
      })
      await submit(press('Enter'))
      assert.ok(await last.evaluate(el => el === window.lastHost))
      assert.equal((await read()).at(-1).html, '')
      await submit(press('Backspace'))
      assert.ok(await last.evaluate(el => el === window.lastHost && document.activeElement === el &&
        getSelection().focusNode === el.firstChild && getSelection().focusOffset === el.textContent.length))
      assert.deepEqual(await read(), original)
      await last.evaluate(el => getSelection().collapse(el.firstChild, 2))
      await submit(press('Enter'))
      assert.equal(await last.textContent(), '终点')
      assert.equal((await read()).at(-1).html, '试写')
      await submit(press('Backspace'))
      assert.equal(await last.textContent(), '终点试写')
      assert.deepEqual(await read(), original)
      await last.click()
      await p.keyboard.press('Escape')
      await submit(press('Backspace'))
      assert.equal((await read()).at(-1).id, 'quote')
      await submit(press('ControlOrMeta+z'))
      assert.deepEqual(await read(), original)
      await p.locator('[data-bid=end]').hover()
      await p.locator('[data-bid=end] .grip').click()
      await p.evaluate(() => {
        window.focusedRows = []
        document.addEventListener('focusin', e => {
          const id = e.target.closest('[data-bid]')?.dataset.bid
          if (id) window.focusedRows.push(id)
        })
      })
      await submit(() => p.locator('#pop .item', { hasText: '删除区块' }).click())
      const focused = await p.evaluate(() => window.focusedRows)
      assert.equal(focused.at(-1), 'quote')
      assert.ok(focused.every(id => id === 'end' || id === 'quote'), 'focus briefly jumped to another section')
      await submit(() => p.locator('#toast .toast-link').click())
      assert.deepEqual(await read(), original)
      assert.ok(await last.evaluate(el => {
        const selection = getSelection()
        if (document.activeElement !== el || !selection.isCollapsed || !el.contains(selection.focusNode)) return false
        const range = selection.getRangeAt(0).cloneRange()
        range.setStart(el, 0)
        return range.toString() === el.textContent
      }), 'toast undo should return to the end of the restored paragraph')
      await last.evaluate(el => { el.focus(); getSelection().collapse(el, 0) })
      await submit(press('Backspace'))
      assert.equal((await read()).at(-1).html, '上一块是引文。终点试写')
      await submit(press('ControlOrMeta+z'))
      await submit(() => p.locator('#scroll .page-end').click())
      assert.equal((await read()).length, original.length + 1)
      await submit(press('Backspace'))
      for (let i = 0; i < 5; i++) await p.keyboard.press('Enter')
      await p.keyboard.insertText('尾')
      await soon(async () => (await read()).at(-1).html === '尾', 'tail typing was not committed')
      for (let i = 0; i < 6; i++) await p.keyboard.press('Backspace')
      await soon(async () => (await read()).length === original.length, 'extra empty blocks')
      assert.ok(await p.evaluate(() => window.canary.isConnected))
      assert.ok(await last.evaluate(el => el === document.activeElement))
      await p.reload()
      await waitForEditor(p, id)
      assert.deepEqual(await read(), original)
      assert.equal(await last.textContent(), '终点试写')
    } finally { await p.context().close() }
  })
})

test('open edit menus follow the original block and refuse to overwrite concurrent changes', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'live_actions'
    await seed(admin, [note(id, [
      text('word', '相同<br>相同'), { ...text('call', '标注'), type: 'callout', emoji: '💡' }, text('source', '待复制'),
    ])])
    await grant(id, 4)
    const p = await open(id)
    try {
      const read = async () => (await admin('sync')).doc.pages[id]
      const peer = async (bid, change = () => {}) => {
        const current = await read()
        change(current.blocks)
        current.blocks.unshift(text(bid, bid))
        await seed(admin, [current])
        await p.locator('[data-bid="' + bid + '"]').waitFor()
      }
      const word = p.locator('[data-bid=word] .rich')
      await word.evaluate(el => {
        el.focus()
        getSelection().setBaseAndExtent(el.lastChild, 2, el.lastChild, 0)
      })
      await p.keyboard.press('ControlOrMeta+k')
      const url = p.locator('#pop input').nth(1)
      await url.fill('https://example.com/live')
      await peer('link_peer')
      await Promise.all([saved(p), url.press('Enter')])
      const linked = (await read()).blocks.find(x => x.id === 'word').html
      assert.match(linked, /^相同<br><a [^>]*example\.com\/live[^>]*>相同<\/a>$/)
      await p.locator('[data-bid=call] .callout-icon').click()
      await peer('emoji_peer', list => { list.find(x => x.id === 'call').html = '同事修改' })
      await Promise.all([saved(p), p.locator('#pop .emoji-btn', { hasText: '🔥' }).first().click()])
      const callout = (await read()).blocks.find(x => x.id === 'call')
      assert.equal(callout.emoji, '🔥')
      assert.equal(callout.html, '同事修改')
      const menu = async () => {
        await p.locator('[data-bid=source]').hover()
        await p.locator('[data-bid=source] .grip').click()
      }
      const item = label => p.locator('#pop .item', {hasText: label}).first()
      await menu()
      await peer('menu_peer')
      await Promise.all([saved(p), item('创建副本').click()])
      assert.equal((await read()).blocks.filter(x => x.html === '待复制').length, 2)
      await menu()
      await peer('edit_peer', list => { list.find(x => x.id === 'source').html = '已更新' })
      await item('删除区块').click()
      await p.locator('#toast').getByText(/区块或权限已变化/).waitFor()
      assert.equal((await read()).blocks.find(x => x.id === 'source').html, '已更新')
      await word.locator('a').click()
      await item('编辑链接').click()
      await url.fill('https://example.com/old')
      await peer('changed', list => { list.find(x => x.id === 'word').html = '被替换的文字' })
      await url.press('Enter')
      await p.locator('#toast').getByText(/选区或权限已变化/).waitFor()
      assert.equal(await url.inputValue(), 'https://example.com/old')
      assert.equal((await read()).blocks.find(x => x.id === 'word').html, '被替换的文字')
    } finally { await p.context().close() }
  })
})

test('a hidden reference cannot be deleted or moved, and a copy contains just its visible label', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'private_actions'
    const original = '内容<a class="mention" data-ref="hidden" href="#/hidden">隐藏原文</a>结尾'
    await seed(admin, [note('hidden'), note(id, [text('protected', original)])])
    await grant(id, 4)
    const p = await open(id)
    try {
      const read = async () => (await admin('sync')).doc.pages[id].blocks
      const row = p.locator('[data-bid=protected]')
      const label = await row.locator('[data-bl-private]').textContent()
      const openMenu = async () => {
        await row.hover()
        await row.locator('.grip').click()
      }
      const item = title => p.locator('#pop .item', {hasText: title}).first()
      const writes = []
      p.on('request', req => {
        if (req.url().endsWith('/api/team') && req.postDataJSON()?.action === 'commit') writes.push(req)
      })
      for (const label of ['删除区块', '移动到', '子页面']) {
        await openMenu()
        if (label === '子页面') await item('转换为').hover()
        await item(label).click()
        await p.locator('#toast').getByText(/受保护的引用需要保留/).waitFor()
        assert.equal(await p.locator('#dialog .modal').count(), 0)
        assert.equal((await read())[0].html, original)
      }
      await openMenu()
      await Promise.all([saved(p), item('创建副本').click()])
      const after = await read()
      assert.equal(after.length, 2)
      assert.equal(after[0].html, original)
      assert.equal(after[1].html, '内容' + label + '结尾')
      assert.equal(writes.length, 1)
      assert.equal(await p.locator('#dialog .modal').count(), 0)
    } finally { await p.context().close() }
  })
})

test('typing in a record on another client refreshes linked content previews without replacing their cards',
  async()=>withWorkspace(async(base,browser)=>{
    const {admin,grant,open}=await setup(base,browser)
    const gallery=(id,linked)=>({id,type:'database',db:'meals',linked,views:[{id:'v'+id,name:'画廊',layout:'gallery',
      preview:'content',calc:{},sorts:[],filters:[],hidden:[],widths:{},wrap:{}}]})
    const home=note('board_home',[gallery('grid',false),gallery('linked',true),text('last','末段文字')])
    const meals={id:'meals',page:home.id,title:'清单',order:['entry1'],seq:1,templates:[],
      columns:[{id:'title',name:'名称',type:'title',options:[],width:180}]}
    const entry={...note('entry1',[text('description','旧内容')]),parent:home.id,db:meals.id,num:1}
    const {rev,access,versions}=await admin('sync')
    await admin('commit',{since:rev,access,versions,request:crypto.randomUUID(),
      delta:{pages:{[home.id]:home,[entry.id]:entry},dbs:{meals}}})
    await grant(home.id,4)
    const writer=await open(entry.id,true)
    const reader=await open(home.id)
    try{
      const excerpts=reader.locator('#scroll .record-card[data-row=entry1] .card-excerpt')
      await excerpts.nth(1).waitFor()
      assert.deepEqual(await excerpts.allTextContents(),['旧内容','旧内容'])
      const last=reader.locator('#scroll [data-bid=last] .rich')
      await last.evaluate(el=>{
        el.focus()
        getSelection().setBaseAndExtent(el.firstChild,3,el.firstChild,1)
        window.liveCards=[el,...document.querySelectorAll('#scroll .record-card[data-row=entry1]')]
      })
      const field=writer.locator('#scroll [data-bid=description] .rich')
      for(const value of ['新内容','再次编辑']){
        await field.evaluate(el=>{el.focus();getSelection().selectAllChildren(el)})
        await Promise.all([saved(writer),writer.keyboard.insertText(value)])
        await soon(async()=>await excerpts.evaluateAll((els,s)=>els.length===2&&els.every(el=>el.textContent===s),value),
          'the visible excerpts did not follow the remote editor')
        assert.ok(await last.evaluate(el=>window.liveCards.every(n=>n.isConnected)&&document.activeElement===el&&
          getSelection().anchorOffset===3&&getSelection().focusOffset===1))
      }
    } finally {
      await writer.context().close()
      await reader.context().close()
    }
  }))

test('a peer sees the caret and reverse selection after hard breaks on the same line', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    const id = 'presence_breaks'
    await seed(admin, [note(id, [text('lines', '第一行<br>第二行<br>ABCDEF')])])
    await grant(id, 4)
    const viewer = await open(id, true)
    const writer = await open(id)
    try {
      const block = viewer.locator('[data-bid=lines]')
      const target = writer.locator('[data-bid=lines] .rich')
      await writer.bringToFront()
      await target.evaluate(el => {
        el.focus()
        getSelection().collapse(el.lastChild, 1)
      })
      const expected = await block.locator('.rich').evaluate(el => {
        const r = document.createRange()
        r.setStart(el.lastChild, 1)
        r.setEnd(el.lastChild, 4)
        const { left, top, width } = r.getBoundingClientRect()
        return { left, top, width }
      })
      const near = (a, b) => Math.abs(a - b) < 2
      const caret = block.locator('.bl-caret')
      await soon(async () => {
        const rect = await caret.boundingBox({ timeout: 600 }).catch(() => null)
        return rect && near(rect.x, expected.left) && near(rect.y, expected.top)
      }, 'remote caret has drifted past B')
      await target.evaluate(el => getSelection().setBaseAndExtent(el.lastChild, 4, el.lastChild, 1))
      const selection = block.locator('.bl-selection-range')
      await selection.waitFor()
      const rect = await selection.boundingBox()
      assert.ok(near(rect.x, expected.left) && near(rect.width, expected.width))
    } finally {
      await writer.context().close()
      await viewer.context().close()
    }
  })
})

test('long-note wrapping, find and tail edits survive a delayed save and a peer typing above', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    const id = 'delayed_tail'
    const blocks = Array.from({ length: 2048 }, (_, i) => text('line' + i, 'Paragraph ' + i + ' content'))
    blocks[2046].type = 'quote'
    blocks[2047].html = '试写末行'
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    let release
    const delayed = new Promise(resolve => { release = resolve })
    const errors = []
    p.on('pageerror', error => errors.push(error.message))
    const read = async () => (await admin('sync')).doc.pages[id]
    const tail = p.locator('[data-bid=line2047] .rich')
    const field = index => p.locator('[data-bid=line' + index + '] .rich')
    try {
      // A native range and text search must still reach distant paragraphs.
      assert.ok(await p.evaluate(() => window.find('Paragraph 1751 content')))
      const rangeText = await field(1750).evaluate(el => {
        const range = document.createRange()
        range.setStart(el.firstChild, 0)
        const end = document.querySelector('[data-bid=line1752] .rich')
        range.setEnd(end, end.childNodes.length)
        const selection = getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        const text = selection.getRangeAt(0).toString()
        selection.removeAllRanges()
        return text
      })
      assert.match(rangeText, /1750 content[\s\S]*1751 content[\s\S]*1752 content/)
      // Each paragraph is its own editing host. Test the editor's cross-block
      // clipboard separately, without writing to the system clipboard.
      await field(1750).click()
      await p.keyboard.press('Escape')
      await p.keyboard.press('Shift+ArrowDown')
      await p.keyboard.press('Shift+ArrowDown')
      const copied = await p.evaluate(() => {
        const clipboardData = new DataTransfer()
        document.body.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
        return clipboardData.getData('text/plain')
      })
      assert.match(copied, /1750 content[\s\S]*1751 content[\s\S]*1752 content/)
      await p.keyboard.press('Escape')
      await field(1750).hover()
      const grip = p.locator('[data-bid=line1750] .grip')
      await grip.focus()
      await grip.press('Enter')
      await p.locator('#pop .block-menu').waitFor()
      await p.keyboard.press('Escape')
      const held = request => request.url().endsWith('/api/team') && request.postDataJSON()?.action === 'commit'
      let first = true
      await p.route('**/api/team', async route => {
        if (first && held(route.request())) {
          first = false
          await delayed
        }
        await route.continue()
      })
      await tail.evaluate(el => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        el.focus({ preventScroll: true })
        getSelection().collapse(el.firstChild, el.textContent.length)
      })
      const pending = p.waitForRequest(held)
      await p.keyboard.insertText('。继续')
      await pending
      await p.keyboard.press('Enter')
      await p.keyboard.insertText('移除这段')
      await p.keyboard.press('Escape')
      await p.locator('.block-toolbar').waitFor()
      await p.keyboard.press('Backspace')
      assert.equal(await tail.innerText(), '试写末行。继续')
      assert.ok(await tail.evaluate(el => {
        const caret = getSelection()
        if (document.activeElement !== el || !caret.isCollapsed || !el.contains(caret.focusNode)) return false
        const before = document.createRange()
        before.selectNodeContents(el)
        before.setEnd(caret.focusNode, caret.focusOffset)
        return before.toString() === el.textContent
      }))
      await p.keyboard.press('Enter')
      await p.keyboard.insertText('保留下一段')
      const peer = await read()
      peer.blocks[3].html = '同事的修改'.repeat(60)
      await seed(admin, [peer])
      release()
      await soon(async () => {
        const { blocks } = await read()
        return blocks.length === 2049 && blocks.at(-1).html === '保留下一段' &&
          blocks[2047].html === '试写末行。继续' && blocks[3].html === peer.blocks[3].html
      }, 'typed content and peer change were not both saved')
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await tail.innerText(), '试写末行。继续')
      assert.equal(await p.locator('#scroll .blocks > .block .rich').last().innerText(), '保留下一段')
      assert.equal(await field(3).innerText(), peer.blocks[3].html)
      assert.deepEqual(errors, [])
    } finally {
      release()
      await p.context().close()
    }
  })
})

test('keyboard block removal returns the caret past folded descendants and dividers', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'folded_tail'
    const hidden = Array.from({ length: 2000 }, (_, i) => ({ ...text('hidden' + i, 'child'), depth: 1 }))
    const fold = { ...text('fold', 'Closed section'), type: 'toggle', closed: true }
    await seed(admin, [note(id, [fold, ...hidden, { id: 'line', type: 'divider' }, text('last', 'Outdated')])])
    await grant(id, 4)
    const p = await open(id)
    try {
      await p.locator('[data-bid=last] .rich').press('Escape')
      await p.locator('.block-toolbar').waitFor()
      await Promise.all([saved(p), p.keyboard.press('Delete')])
      const heading = p.locator('[data-bid=fold] .rich')
      assert.ok(await heading.evaluate(el => document.activeElement === el))
      await Promise.all([saved(p), p.keyboard.insertText(' continued')])
      const current = (await admin('sync')).doc.pages[id].blocks
      assert.equal(current[0].html, 'Closed section continued')
      assert.equal(current[0].closed, true)
      assert.equal(current.at(-1).type, 'divider')
      assert.equal(current.length, 2002)
      assert.equal(await p.locator('[data-bid=hidden1999]').count(), 0)
    } finally { await p.context().close() }
  })
})

test('cover display, replacement and icon apply to the same page after peer layout changes', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, open, grant } = await setup(base, browser)
    const id = 'cover_dialog'
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await seed(admin, [{ ...note(id), icon: '📝', position: 50, cover: { url: png, name: 'demo.png', mime: 'image/png' } }])
    await grant(id, 4)
    const p = await open(id)
    const read = async () => (await admin('sync')).doc.pages[id]
    const peer = async (name, change = {}) => {
      const current = await read()
      current.blocks.push(text(name, name))
      await seed(admin, [{ ...current, ...change }])
      await p.locator('[data-bid="' + name + '"]').waitFor()
    }
    const cover = p.locator('#scroll .cover')
    const action = async name => {
      await cover.hover()
      await cover.getByRole('button', { name }).click()
    }
    try {
      await action('调整位置')
      await p.locator('#pop [data-mode=fit]').click()
      await peer('above')
      await Promise.all([saved(p), p.locator('#pop button').filter({ hasText: '保存位置' }).click()])
      assert.equal((await read()).coverMode, 'fit')
      await action('更换封面')
      await peer('middle')
      await Promise.all([saved(p), p.locator('#pop .cover-grid button').nth(2).click()])
      assert.equal((await read()).cover.preset, 2)
      assert.equal((await read()).coverMode, undefined)
      await p.locator('button.page-emoji').first().click()
      await peer('below')
      await Promise.all([saved(p), p.locator('#pop .emoji-btn').filter({ hasText: '🔥' }).first().click()])
      const result = await read()
      assert.equal(result.icon, '🔥')
      assert.deepEqual(result.blocks.slice(-3).map(b => b.id), ['above', 'middle', 'below'])
      await action('更换封面')
      await peer('conflict', { cover: { preset: 4 } })
      await p.locator('#pop .cover-grid button').nth(1).click()
      await p.locator('#toast').getByText(/页面样式或权限已变化/).waitFor()
      assert.equal((await read()).cover.preset, 4)
    } finally { await p.context().close() }
  })
})

test('arrow navigation across a folded section avoids looking up every hidden child', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'arrow_fold'
    const before = Array.from({ length: 1500 }, (_, i) => text('before' + i, 'Line ' + i))
    const hidden = Array.from({ length: 2000 }, (_, i) => ({ ...text('hidden' + i, 'child'), depth: 1 }))
    const fold = { ...text('fold', 'Folded'), type: 'toggle', closed: true }
    await seed(admin, [note(id, [...before, fold, ...hidden, { id: 'line', type: 'divider' }, text('after', 'After')])])
    await grant(id, 4)
    const p = await open(id)
    try {
      const queries = []
      const field = bid => p.locator('[data-bid="' + bid + '"] .rich')
      await field('after').evaluate(el => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        el.focus({ preventScroll: true })
        getSelection().collapse(el.firstChild, 2)
        const find = document.querySelector
        document.querySelector = function (selector) {
          if (selector.includes('.block[data-bid=')) window.rowReads++
          return find.call(this, selector)
        }
      })
      const press = async (key, bid, offset) => {
        await p.evaluate(() => { window.rowReads = 0 })
        await p.keyboard.press(key)
        const result = await p.evaluate(() => {
          const el = document.activeElement
          const range = getSelection().getRangeAt(0).cloneRange()
          range.setStart(el, 0)
          return { reads: window.rowReads, bid: el.closest('[data-bid]')?.dataset.bid, offset: range.toString().length }
        })
        queries.push(result.reads)
        assert.equal(result.bid, bid)
        assert.equal(result.offset, offset)
      }
      await press('ArrowUp', 'fold', 2)
      await press('ArrowDown', 'after', 2)
      await field('after').evaluate(el => getSelection().collapse(el.firstChild, 0))
      await press('ArrowLeft', 'fold', 6)
      await press('ArrowRight', 'after', 0)
      assert.ok(queries.every(n => n < 12), 'per-key block queries ' + queries.join(', '))
      assert.equal(await p.locator('[data-bid=hidden0]').count(), 0)
    } finally { await p.context().close() }
  })
})

test('an older deletion toast cannot undo typing that followed the removal', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'stale_undo'
    await seed(admin, [note(id, [text('one', 'Keep'), text('two', 'Remove')])])
    await grant(id, 4)
    const p = await open(id)
    const first = p.locator('[data-bid=one] .rich')
    try {
      await p.locator('[data-bid=two] .rich').press('Escape')
      await p.locator('.block-toolbar').waitFor()
      await Promise.all([saved(p), p.keyboard.press('Backspace')])
      await Promise.all([saved(p), p.keyboard.insertText(' writing')])
      assert.equal(await first.innerText(), 'Keep writing')
      await p.locator('#toast .toast-link').click()
      assert.equal(await first.innerText(), 'Keep writing')
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await first.innerText(), 'Keep writing')
      assert.equal((await admin('sync')).doc.pages[id].blocks.length, 1)
    } finally { await p.context().close() }
  })
})

test('long-note list returns, indent and duplicate preserve other paragraphs, numbers and pending tasks', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'list_tail'
    const blocks = Array.from({ length: 144 }, (_, i) => text('line' + i, 'Line ' + i))
    blocks.push(
      { ...text('list', 'List end'), type: 'bullet' },
      text('gap1', 'Gap'),
      { ...text('task', 'Done'), type: 'todo', checked: true },
      text('gap2', 'Gap'),
      { ...text('num1', 'One'), type: 'number' },
      { ...text('num2', 'Two'), type: 'number' },
      text('end', 'Tail'),
    )
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    const field = bid => p.locator('[data-bid="' + bid + '"] .rich')
    const place = async bid => field(bid).evaluate(el => {
      el.scrollIntoView({block: 'center', behavior: 'instant'})
      el.focus({preventScroll: true})
      getSelection().collapse(el.firstChild, el.textContent.length)
    })
    const read = async () => (await admin('sync')).doc.pages[id].blocks
    const edit = async key => {
      await Promise.all([saved(p), p.keyboard.press(key)])
      assert.ok(await p.evaluate(() => window.untouched.isConnected), key + ' rebuilt the article')
      return read()
    }
    try {
      const original = await read()
      await field('line20').evaluate(el => { window.untouched = el })
      for (const [bid, type] of [['list', 'bullet'], ['task', 'todo'], ['num2', 'number']]) {
        await place(bid)
        const current = await edit('Enter')
        const index = current.findIndex(b => b.id === bid)
        const added = current[index + 1]
        assert.equal(added.type, type)
        assert.ok(await field(added.id).evaluate(el => el === document.activeElement))
        if (type === 'number') assert.deepEqual(await p.locator('.number-marker').allTextContents(), ['1.', '2.', '3.'])
        if (type === 'bullet') {
          assert.equal((await edit('Backspace'))[index + 1].type, 'text')
          assert.equal((await edit('ControlOrMeta+z'))[index + 1].type, 'bullet')
        }
        if (type === 'todo') {
          assert.equal(current[index].checked, true)
          assert.ok(!added.checked)
          assert.equal(await field(added.id).evaluate(el => el.classList.contains('done')), false)
        }
        assert.deepEqual(await edit('ControlOrMeta+z'), original)
      }
      await place('end')
      assert.equal((await edit('Tab')).at(-1).depth, 1)
      assert.equal(await field('end').evaluate(el => el.closest('.block').style.getPropertyValue('--indent')), '25px')
      assert.equal((await edit('Shift+Tab')).at(-1).depth || 0, 0)
      const copied = await edit('ControlOrMeta+d')
      assert.notEqual(copied.at(-1).id, 'end')
      assert.equal(copied.at(-1).html, 'Tail')
      assert.ok(await field(copied.at(-1).id).evaluate(el => document.activeElement === el))
      const result = await edit('ControlOrMeta+z')
      assert.equal(result.length, original.length)
      assert.equal(result.at(-1).id, 'end')
      await p.reload()
      await waitForEditor(p, id)
      assert.deepEqual(await p.locator('.number-marker').allTextContents(), ['1.', '2.'])
      assert.equal(await field('end').innerText(), 'Tail')
    } finally { await p.context().close() }
  })
})

test('undo and redo follow a paragraph split but leave a deliberately moved caret alone', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'redo_split'
    const blocks = Array.from({ length: 144 }, (_, i) => text('before' + i, 'Line ' + i))
    blocks.push(text('split', '左🌿右'))
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    const input = p.locator('[data-bid=split] .rich')
    const cursor = () => p.evaluate(() => {
      const el = document.activeElement
      const range = getSelection().getRangeAt(0).cloneRange()
      range.setStart(el, 0)
      return [el.closest('[data-bid]')?.dataset.bid, range.toString().length]
    })
    const submit = async action => {
      await Promise.all([saved(p), typeof action === 'string' ? p.keyboard.press(action) : action()])
      return (await admin('sync')).doc.pages[id].blocks
    }
    try {
      await input.evaluate(el => { el.focus(); getSelection().collapse(el.firstChild, 3) })
      const split = await submit('Enter')
      const next = split.at(-1).id
      assert.deepEqual(await cursor(), [next, 0])
      await submit(() => p.keyboard.insertText('中'))
      await submit('ControlOrMeta+z')
      await submit('ControlOrMeta+z')
      assert.equal(await input.innerText(), '左🌿右')
      assert.deepEqual(await cursor(), ['split', 3])
      await submit('ControlOrMeta+Shift+z')
      assert.deepEqual(await cursor(), [next, 0])
      await submit('ControlOrMeta+Shift+z')
      assert.deepEqual(await cursor(), [next, 1])
      const edited = await submit(() => p.keyboard.insertText('文'))
      assert.deepEqual(edited.slice(-2).map(b => b.html), ['左🌿', '中文右'])
      for (let i = 0; i < 3; i++) await submit('ControlOrMeta+z')
      await input.evaluate(el => getSelection().collapse(el.firstChild, 0))
      await submit('ControlOrMeta+Shift+z')
      assert.deepEqual(await cursor(), ['split', 0])
    } finally { await p.context().close() }
  })
})

test('partial edits renumber visible siblings, preserve hidden descendants and refresh both heading lists', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'mixed_lists'
    const normal = Array.from({length: 128}, (_, i) => text('intro' + i, 'Paragraph ' + i))
    const hidden = Array.from({length: 100}, (_, i) => ({ ...text('in' + i, 'Child ' + i), depth: 2 }))
    const numbers = Array.from({length: 4}, (_, i) => ({ ...text('num' + i, 'List ' + i), type: 'number' }))
    const blocks = [
      { id: 'toc', type: 'toc', html: '' }, { ...text('head', 'First'), type: 'h1' }, ...normal,
      { ...text('outer', 'Open'), type: 'toggle' },
      { ...text('inner', 'Closed'), type: 'toggle', closed: true, depth: 1 },
      ...hidden, { ...text('sibling', 'Sibling'), depth: 1 },
      { ...text('target', 'Second'), type: 'h2' },
      { ...text('task', 'Check'), type: 'todo' }, ...numbers, text('end', 'End'),
    ]
    await seed(admin, [note(id, blocks)])
    await grant(id, 4)
    const p = await open(id)
    const field = bid => p.locator('#scroll [data-bid="' + bid + '"] .rich')
    const place = async (bid, start = false) => field(bid).evaluate((el, start) => {
      el.scrollIntoView({block: 'center', behavior: 'instant'})
      el.focus({preventScroll: true})
      getSelection().collapse(el.firstChild, start ? 0 : el.textContent.length)
    }, start)
    const edit = async key => {
      await Promise.all([saved(p), p.keyboard.press(key)])
      assert.ok(await p.evaluate(() => window.marker.isConnected), 'rebuilt page on ' + key)
      return (await admin('sync')).doc.pages[id].blocks
    }
    const labels = () => p.locator('#scroll .number-marker').allTextContents()
    const full = ['1.', '2.', '3.', '4.', '5.']
    try {
      await field('intro8').evaluate(el => { window.marker = el })
      await place('task')
      await edit('Enter')
      assert.deepEqual(await labels(), full.slice(0, 4))
      await edit('ControlOrMeta+z')
      await place('num1')
      await edit('Enter')
      assert.deepEqual(await labels(), full)
      await edit('Tab')
      assert.deepEqual(await labels(), ['1.', '2.', '1.', '3.', '4.'])
      await edit('Shift+Tab')
      assert.deepEqual(await labels(), full)
      await edit('ControlOrMeta+z')
      assert.deepEqual(await labels(), ['1.', '2.', '1.', '3.', '4.'])
      await edit('ControlOrMeta+z')
      await edit('ControlOrMeta+z')
      assert.deepEqual(await labels(), full.slice(0, 4))
      await place('inner')
      const nested = await edit('Enter')
      const at = nested.findIndex(b => b.id === 'in99') + 1
      assert.equal(nested[at].depth, 1)
      assert.equal(nested[at + 1].id, 'sibling')
      assert.ok(await field(nested[at].id).evaluate(el => document.activeElement === el))
      assert.equal(await field('in0').count(), 0)
      await edit('ControlOrMeta+z')
      assert.equal(await field('in99').count(), 0)
      await place('target', true)
      const split = await edit('Enter')
      const right = split[split.findIndex(b => b.id === 'target') + 1]
      assert.equal(right.type, 'h2')
      assert.equal(right.html, 'Second')
      const toc = p.locator('#scroll .toc-row')
      assert.deepEqual(await toc.allTextContents(), ['First', 'Second'])
      assert.equal(await toc.last().getAttribute('data-toc-bid'), right.id)
      await p.locator('#page-outline-list').waitFor({state: 'attached'})
      await p.locator('.outline-rail').hover()
      await p.locator('.outline-row[data-heading="' + right.id + '"]').waitFor()
      await p.mouse.move(12, 14)
      await place(right.id, true)
      await edit('ControlOrMeta+z')
      assert.equal(await toc.last().getAttribute('data-toc-bid'), 'target')
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await field('in0').count(), 0)
      assert.deepEqual(await labels(), full.slice(0, 4))
      assert.equal(await toc.last().getAttribute('data-toc-bid'), 'target')
    } finally { await p.context().close() }
  })
})

test('undo a join at the original right paragraph, redo at the text boundary', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, grant, open } = await setup(base, browser)
    const id = 'undo_join'
    await seed(admin, [note(id, [text('left', '左句'), text('right', '右句')])])
    await grant(id, 4)
    const p = await open(id)
    const right = p.locator('[data-bid=right] .rich')
    const press = async key => { await Promise.all([saved(p), p.keyboard.press(key)]) }
    try {
      await right.evaluate(el => { el.focus(); getSelection().collapse(el.firstChild, 0) })
      await press('Backspace')
      await press('ControlOrMeta+z')
      assert.ok(await right.evaluate(el => document.activeElement === el && getSelection().focusOffset === 0))
      await press('ControlOrMeta+Shift+z')
      await Promise.all([saved(p), p.keyboard.insertText('。')])
      assert.equal((await admin('sync')).doc.pages[id].blocks[0].html, '左句。右句')
    } finally { await p.context().close() }
  })
})

// A column divider captures the full set of rows, and table cells retain
// their own state. Exercise both controls after unrelated local edits.
test('nested lists and small columns patch locally without displacing the surrounding article or database', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, open } = await setup(base, browser)
    const id = 'complex_tail'
    const numbered = (name, depth = 0) => ({ ...text(name, name), type: 'number', depth })
    const lane = (name, side) => ({ ...text(name, '栏内🌱段落'), columns: 'two', side, columnWidths: [3, 2] })
    const view = {
      id: 'main', name: '表格', layout: 'table', filters: [], sorts: [], hidden: [], calc: {}, widths: {}, wrap: {},
    }
    const blocks = [
      { ...text('first', '开头'), type: 'h2' },
      ...Array.from({ length: 145 }, (_, i) => text('line' + i, '正文' + i)),
      { ...text('source', ''), type: 'database', db: 'table', views: [view] },
      lane('left', 0), lane('right', 1),
      { ...text('section', '层级'), type: 'h2' },
      numbered('a'), numbered('ab', 1), numbered('abc', 2), numbered('ad', 1), numbered('ade', 2),
      numbered('b'), text('end', '末行测试'),
    ]
    const row = { ...note('item'), parent: id, db: 'table', num: 1, props: { memo: '保留' } }
    const db = {
      id: 'table', page: id, title: '项目表', seq: 1, order: ['item'], templates: [],
      columns: ['title', 'memo'].map(key => ({
        id: key, name: key, type: key === 'title' ? key : 'text', width: 135, options: [],
      })),
    }
    const start = await admin('sync')
    await admin('commit', {
      since: start.rev, access: start.access, versions: start.versions,
      delta: { pages: { [id]: note(id, blocks), item: row }, dbs: { table: db } },
    })
    const p = await open(id, true)
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    const read = async () => (await admin('sync')).doc.pages[id].blocks
    const original = await read()
    const cell = p.locator('#scroll [data-row=item] [data-col=memo]')
    const field = bid => p.locator('#scroll [data-bid="' + bid + '"] .rich')
    const numbers = () => p.locator('#scroll .number-marker').allTextContents()
    const focus = async (bid, at = null) => field(bid).evaluate((el, at) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      el.focus({ preventScroll: true })
      getSelection().collapse(el.firstChild, at ?? el.textContent.length)
    }, at)
    const edit = async key => {
      await Promise.all([saved(p), p.keyboard.press(key)])
      assert.ok(await p.evaluate(() => window.untouched.every(node => node.isConnected)), key)
    }
    try {
      await cell.waitFor()
      await p.evaluate(() => {
        window.untouched = [document.querySelector('[data-bid=line73]'), document.querySelector('[data-row=item]')]
      })
      assert.deepEqual(await numbers(), ['1.', '1.', '1.', '2.', '1.', '2.'])
      await focus('a')
      await edit('Enter')
      assert.deepEqual(await numbers(), ['1.', '2.', '1.', '1.', '2.', '1.', '3.'])
      await edit('ControlOrMeta+z')
      await edit('ControlOrMeta+Shift+z')
      await edit('ControlOrMeta+z')
      await focus('ad')
      await edit('Tab')
      assert.deepEqual(await numbers(), ['1.', '1.', '1.', '2.', '1.', '2.'])
      assert.deepEqual((await read()).filter(b => ['ad', 'ade'].includes(b.id)).map(b => b.depth), [2, 3])
      await edit('ControlOrMeta+z')
      await focus('abc')
      await edit('Enter')
      assert.deepEqual(await numbers(), ['1.', '1.', '1.', '2.', '2.', '1.', '2.'])
      await edit('ControlOrMeta+z')
      await focus('end')
      await p.keyboard.press('Escape')
      await edit('Backspace')
      await edit('ControlOrMeta+z')
      assert.deepEqual(await read(), original)
      await focus('end')
      const cdp = await p.context().newCDPSession(p)
      const committed = saved(p)
      for (const value of ['x', 'xi', 'xing'])
        await cdp.send('Input.imeSetComposition', { text: value, selectionStart: value.length, selectionEnd: value.length })
      await cdp.send('Input.insertText', { text: '星' })
      await committed
      assert.equal(await field('end').textContent(), '末行测试星')
      await edit('ControlOrMeta+z')
      await focus('left', 4)
      await edit('Enter')
      const next = await read()
      const left = next.findIndex(row => row.id === 'left')
      const added = next[left + 1]
      assert.equal(added.side, 0)
      assert.equal(added.columns, 'two')
      assert.equal(added.html, '段落')
      await edit('Backspace')
      assert.deepEqual(await read(), original)
      await edit('ControlOrMeta+z')
      assert.equal(await field(added.id).textContent(), '段落')
      await edit('ControlOrMeta+Shift+z')
      assert.deepEqual(await read(), original)
      // Removing the last item in one lane normalizes its sibling. This
      // crosses the isolated-group boundary and must still repaint correctly.
      await focus('left')
      await p.keyboard.press('Escape')
      await Promise.all([saved(p), p.keyboard.press('Backspace')])
      assert.equal(await p.locator('#scroll .columns').count(), 0)
      assert.equal((await read()).find(b => b.id === 'right').columns, undefined)
      await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+z')])
      assert.deepEqual(await read(), original)
      await cell.evaluate(node => { window.untouched = [node] })
      await focus('left', 4)
      await edit('Enter')
      const divider = p.locator('#scroll .lane-divider')
      await Promise.all([saved(p), divider.press('ArrowRight')])
      const updated = (await read()).filter(b => b.columns === 'two')
      assert.equal(updated.length, 3)
      assert.ok(updated.every(b => b.columnWidths[0] > b.columnWidths[1] && b.columnWidths[0] !== 3))
      await focus('end', 2)
      await cell.evaluate(node => { window.untouched = [node] })
      await edit('Enter')
      await cell.click()
      await cell.press('F2')
      const input = p.locator('#pop .cell-input')
      await input.fill('已编辑')
      await Promise.all([saved(p), input.press('Enter')])
      assert.equal((await admin('sync')).doc.pages.item.props.memo, '已编辑')
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await field('end').textContent(), '末行')
      assert.deepEqual(await numbers(), ['1.', '1.', '1.', '2.', '1.', '2.'])
      assert.deepEqual(errors, [])
    } finally { await p.context().close() }
  })
})


test('a short page with a long formatted tail preserves the visible caret through IME, return, empty join and history',
  { timeout: 60000 }, () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const id = 'oversized_last'
    const body = '星念长段测试Mix🌲。'.repeat(2150)
    const markup = '<strong>前缀</strong><br>' + body
    const rows = Array.from({ length: 9 }, (_, i) => text('before' + i, '保留段落 ' + i))
    await seed(admin, [note(id, [...rows, text('large', markup)])])
    const read = async () => (await admin('sync')).doc.pages[id].blocks
    const p = await open(id, true)
    try {
      const large = p.locator('#scroll [data-bid="large"] .rich')
      const cdp = await p.context().newCDPSession(p)
      const end = () => large.evaluate(el => {
        el.scrollIntoView({ block: 'end', behavior: 'instant' })
        el.focus({ preventScroll: true })
        getSelection().collapse(el.lastChild, el.lastChild.length)
      })
      await end()
      for (const input of ['xing', 'xingnian'])
        await cdp.send('Input.imeSetComposition', { text: input, selectionStart: input.length, selectionEnd: input.length })
      await delay(350)
      assert.equal((await read()).at(-1).html, markup, 'the candidate cannot be saved as committed text')
      await Promise.all([saved(p), cdp.send('Input.insertText', { text: '星念' })])
      const expected = await read()
      assert.deepEqual(expected.slice(0, -1), rows)
      assert.equal(expected.at(-1).html, markup + '星念')
      await large.evaluate(el => {
        window.longEditor = el
        window.unrelated = document.querySelector('#scroll [data-bid="before3"]')
      })
      const check = async empty => p.evaluate(empty => {
        const el = document.activeElement, sel = getSelection()
        if (!window.longEditor.isConnected || !window.unrelated.isConnected || !el.matches('.rich') ||
            !sel.isCollapsed || !el.contains(sel.focusNode)) return false
        if (empty ? !!el.textContent : el !== window.longEditor) return false
        const r = empty ? el.getBoundingClientRect() : sel.getRangeAt(0).getBoundingClientRect()
        const v = document.getElementById('scroll').getBoundingClientRect()
        return r.height > 0 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1 &&
          (empty ? sel.focusOffset === 0 : sel.focusNode === el.lastChild && sel.focusOffset === el.lastChild.length)
      }, empty)
      await end()
      await Promise.all([saved(p), p.keyboard.press('Enter')])
      assert(await check(true), 'only the new last row is added and focused')
      assert.deepEqual((await read()).slice(0, -1), expected)
      await Promise.all([saved(p), p.keyboard.press('Backspace')])
      assert(await check(false), 'the unchanged formatted editor and its visible end survive the join')
      assert.deepEqual(await read(), expected)
      await p.locator('#scroll .page-title').focus()
      await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+z')])
      const split = await read()
      assert.equal(split.length, expected.length + 1)
      assert.deepEqual(split.slice(0, -1), expected)
      assert.equal(split.at(-1).html, '')
      await Promise.all([saved(p), p.keyboard.press('ControlOrMeta+Shift+z')])
      assert.deepEqual(await read(), expected)
      await p.reload()
      await waitForEditor(p, id)
      assert.equal(await large.locator('strong').textContent(), '前缀')
      assert.equal(await large.locator('br').count(), 1)
      assert.equal(await large.textContent(), '前缀' + body + '星念')
    } finally { await p.context().close() }
  }))

test('return and empty join preserve the first-row placeholder and long-prose boundaries',
  { timeout: 45000 }, () => withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const cases = [1, 119]
    await seed(admin, cases.map(n => note('threshold_' + n,
      Array.from({ length: n }, (_, i) => text('row_' + i, '段落 ' + i)))))
    for (const n of cases) {
      const id = 'threshold_' + n
      const p = await open(id, true)
      try {
        const entries = p.locator('#scroll .blocks > .b-text .rich')
        const check = async count => {
          assert.equal(await entries.count(), count)
          assert.equal(await entries.first().evaluate(el => el.classList.contains('first')), count === 1)
          assert.equal(await p.locator('#scroll .blocks.long-prose').count(), count >= 120 ? 1 : 0)
        }
        await check(n)
        await entries.last().evaluate(el => {
          el.focus()
          getSelection().collapse(el.lastChild, el.lastChild.length)
        })
        await Promise.all([saved(p), p.keyboard.press('Enter')])
        await check(n + 1)
        await Promise.all([saved(p), p.keyboard.press('Backspace')])
        await check(n)
        assert.equal(await entries.last().textContent(), '段落 ' + (n - 1))
      } finally { await p.context().close() }
    }
  }))

test('ordinary peer edits retain selection, images and table scroll while projected totals and access stay current',
  {timeout:60000}, () => withWorkspace(async (base, browser) => {
    const {admin, editor, grant, open} = await setup(base, browser)
    const id = 'peer_article'
    const blocks = Array.from({length:180}, (_,i)=>text('line'+i, '协作记录 '+i))
    Object.assign(blocks[3], {type:'todo', checked:false})
    blocks[10] = {id:'photo',type:'image',media:{url:base+'/boundless.svg',name:'示意.svg',mime:'image/svg+xml'}}
    blocks[11] = text('masked','受限 <a class="mention" data-ref="private_page" href="#/private_page">私有标题</a>')
    const view = {id:'by_score',name:'清单',layout:'table',calc:{score:'sum'},sorts:[{col:'score',desc:false}],
      filters:[],hidden:[],widths:{},wrap:{}}
    blocks[12] = {id:'grid',type:'database',db:'work',views:[view]}
    const work = {id:'work',page:id,title:'任务',order:['task1','task2'],seq:2,templates:[],columns:[
      {id:'title',name:'名称',type:'title',width:180,options:[]},
      {id:'score',name:'分数',type:'number',width:150,options:[]},
    ]}
    const task = n=>({...note('task'+n),db:work.id,parent:id,num:n,props:{score:n*10}})
    const pages = {[id]:note(id,blocks),private_page:note('private_page'),task1:task(1),task2:task(2)}
    const {rev,access,versions} = await admin('sync')
    await admin('commit',{since:rev,access,versions,request:crypto.randomUUID(),delta:{pages,dbs:{work}}})
    await grant(id,4)
    const writer = await open(id,true)
    const reader = await open(id)
    const errors = []
    for(const tab of [reader,writer])tab.on('pageerror',e=>errors.push(e.message))
    const field = (tab,i)=>tab.locator('#scroll [data-bid=line'+i+'] .rich')
    const cell = tab=>tab.locator('#scroll .db-row[data-row=task1] .db-cell[data-col=score]')
    const tail = field(reader,179)
    try {
      await cell(reader).waitFor({state:'attached'})
      await reader.locator('#scroll [data-bid=masked] [data-bl-private]').waitFor({state:'attached'})
      await tail.evaluate(el=>{
        el.scrollIntoView({block:'center',behavior:'instant'})
        el.focus({preventScroll:true})
        getSelection().setBaseAndExtent(el.firstChild,4,el.firstChild,1)
        window.peerNodes=[el,...['.doc','.blocks','[data-bid=line1]','[data-bid=masked] [data-bl-private]',
          '[data-bid=photo] img','.database','.db-vscroll'].map(s=>document.querySelector('#scroll '+s))]
      })
      const changed = async (action,ready)=>{
        await Promise.all([saved(writer),action()])
        await ready()
        assert.ok(await tail.evaluate(el=>{
          const sel=getSelection()
          return el===document.activeElement&&window.peerNodes.every(n=>n?.isConnected)&&
            sel.anchorNode===el.firstChild&&sel.focusNode===el.firstChild&&sel.anchorOffset===4&&sel.focusOffset===1
        }))
      }
      const shows = s=>()=>reader.locator('#scroll '+s).waitFor({state:'attached'})
      const key = k=>()=>writer.keyboard.press(k)
      await changed(()=>writer.locator('#scroll [data-bid=line3] input.tick').click(),shows('[data-bid=line3] .rich.done'))
      const grip = writer.locator('#scroll [data-bid=line3] .grip')
      await grip.hover()
      await grip.click()
      await writer.locator('#pop .submenu-trigger').filter({hasText:'区块颜色'}).hover()
      await changed(()=>writer.locator('#pop .palette-row[aria-label="蓝色背景"]').click(),shows('[data-bid=line3].color-blue.bg-mark'))
      await field(writer,4).focus()
      await changed(key('Tab'),()=>reader.waitForFunction(()=>
        document.querySelector('#scroll [data-bid=line4]').style.getPropertyValue('--indent')==='25px'))
      await field(writer,7).evaluate(el=>{el.focus();getSelection().collapse(el.firstChild,el.firstChild.length)})
      const size = n=>()=>reader.waitForFunction(count=>document.querySelectorAll('#scroll .blocks>.block').length===count,n)
      await changed(key('Enter'),size(181))
      await changed(key('Backspace'),size(180))
      await cell(writer).click()
      await cell(writer).press('F2')
      const input=writer.locator('#pop .cell-input')
      await input.fill('37')
      await changed(()=>input.press('Enter'),()=>soon(async()=>await cell(reader).innerText()==='37','peer property'))
      assert.match(await reader.locator('#scroll .db-vfooter').innerText(),/57/)
      assert.equal(await reader.locator('#scroll .db-row[data-row]').first().getAttribute('data-row'),'task2')
      await Promise.all([saved(reader),reader.keyboard.insertText('共写')])
      await soon(async()=>(await field(writer,179).textContent()).includes('共写'),'peer selection')
      const live = (await admin('sync')).doc.pages[id]
      assert.equal(live.blocks[11].html,blocks[11].html)
      assert.doesNotMatch(JSON.stringify((await editor('sync')).doc.pages[id]),/private_page|私有标题/)
      await grant(id,1)
      await reader.waitForFunction(()=>!document.querySelector('#scroll [data-bid=line179] .rich')?.isContentEditable)
      assert.ok(await tail.evaluate(el=>!el.isContentEditable&&!window.peerNodes[0].isConnected))
      assert.deepEqual(errors,[])
    } finally {
      await reader.context().close()
      await writer.context().close()
    }
  }))
