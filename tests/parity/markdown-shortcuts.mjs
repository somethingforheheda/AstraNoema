// End-to-end regressions for Markdown line-start shortcuts across keyboard,
// soft-keyboard / no-keydown insertText, Chinese IME, trailing rich text,
// negative guards (candidates, code, read-only, mid-sentence hyphens) and
// 2,049-block long-document local patching + TOC/outline + list renumbering.
import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { note, setup, soon, text } from './collab-fixture.mjs'

const rich = (p, bid) => p.locator(`#scroll [data-bid="${bid}"] .rich`)

async function saved(p) {
  await p.waitForFunction(() => {
    const btn = document.querySelector('.save-indicator button.edit-state')
    const tip = btn?.dataset?.tip || ''
    const txt = btn?.textContent || ''
    return (tip.includes('已保存到服务器') || tip.includes('Saved to server')) && !txt.includes('正在保存')
  }, null, { timeout: 12000 })
}

async function placeCaret(locator, offset) {
  await locator.evaluate((el, at) => {
    el.focus({ preventScroll: true })
    const s = getSelection()
    const r = document.createRange()
    if (!el.firstChild) {
      r.selectNodeContents(el)
      r.collapse(true)
    } else {
      let rem = at
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = w.nextNode()
      while (node && rem > node.length) {
        rem -= node.length
        node = w.nextNode()
      }
      if (node) r.setStart(node, Math.min(rem, node.length))
      else { r.selectNodeContents(el); r.collapse(false) }
      r.collapse(true)
    }
    s.removeAllRanges()
    s.addRange(r)
  }, offset)
}

async function imeClient(page) {
  const cdp = await page.context().newCDPSession(page)
  return {
    compose: text => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }),
    insert: text => cdp.send('Input.insertText', { text }),
  }
}

async function fence(page, base) {
  const diag = { external: 0, errors: [] }
  page.on('pageerror', e => diag.errors.push(e.message))
  await page.context().route('**/*', r => {
    if (new URL(r.request().url()).origin !== base) { diag.external++; return r.abort() }
    return r.continue()
  })
  return diag
}

test('dash + space converts in place with Enter continuation, empty-Enter exit, Backspace, Undo/Redo and reload', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [{ ...note('md1', [text('b1', '')]), title: 'Markdown 列表首测' }])
    const p = await open('md1', true)
    const diag = await fence(p, base)
    try {
      await rich(p, 'b1').click()
      await p.keyboard.type('- ')
      await soon(async () => (await p.locator('#scroll [data-bid="b1"].b-bullet').count()) === 1, 'b1 did not become bullet')
      const focusedInside = await rich(p, 'b1').evaluate(el => document.activeElement === el && getSelection()?.isCollapsed && el.textContent === '')
      assert.equal(focusedInside, true, 'caret must stay inside empty bullet')

      // Type item 1 -> Enter continues bullet -> type item 2 -> Enter + empty Enter exits back to text
      await p.keyboard.type('第一项')
      await p.keyboard.press('Enter')
      await p.keyboard.type('第二项')
      await p.keyboard.press('Enter')
      await p.keyboard.press('Enter')
      await saved(p)

      let blocks = (await admin('sync')).doc.pages.md1.blocks
      assert.deepEqual(blocks.map(b => [b.type, b.html]), [
        ['bullet', '第一项'],
        ['bullet', '第二项'],
        ['text', ''],
      ])

      // Backspace at offset 0 of bullet #2 exits back to text keeping caret at offset 0
      const b2Id = blocks[1].id
      await placeCaret(rich(p, b2Id), 0)
      await p.keyboard.press('Backspace')
      await soon(async () => (await p.locator(`#scroll [data-bid="${b2Id}"].b-text`).count()) === 1, 'Backspace did not exit bullet')
      const caretAt0 = await rich(p, b2Id).evaluate(el => {
        const s = getSelection()
        return document.activeElement === el && s?.isCollapsed && s.anchorOffset === 0
      })
      assert.equal(caretAt0, true, 'Backspace exit should keep caret at start of text')

      // Undo restores bullet #2; Redo turns it back to text
      await p.keyboard.press('ControlOrMeta+z')
      await soon(async () => (await p.locator(`#scroll [data-bid="${b2Id}"].b-bullet`).count()) === 1, 'Undo did not restore bullet')
      await p.keyboard.press('ControlOrMeta+Shift+z')
      await soon(async () => (await p.locator(`#scroll [data-bid="${b2Id}"].b-text`).count()) === 1, 'Redo did not re-exit bullet')
      await saved(p)

      // Reload persistence
      await p.reload()
      await waitForEditor(p, 'md1')
      blocks = (await admin('sync')).doc.pages.md1.blocks
      assert.deepEqual(blocks.map(b => [b.type, b.html]), [
        ['bullet', '第一项'],
        ['text', '第二项'],
        ['text', ''],
      ])
      assert.equal(diag.external, 0)
      assert.deepEqual(diag.errors, [])
    } finally {
      await p.context().close()
    }
  })
})

test('covers *, +, 1., [], [x], - [ ], headings, quote, toggle convention, callout and inline formatting', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const ids = ['k_star', 'k_plus', 'k_num', 'k_todo0', 'k_todox', 'k_dash_todo', 'k_h1', 'k_h2', 'k_h3', 'k_quote', 'k_pipe', 'k_toggle', 'k_callout']
    await seed(admin, [{ ...note('md2', ids.map(id => text(id, ''))), title: '全量行首快捷' }])
    const p = await open('md2', true)
    const diag = await fence(p, base)
    try {
      const cases = [
        ['k_star', '* ', 'bullet', undefined, '**星标**'],
        ['k_plus', '+ ', 'bullet', undefined, '*斜体*'],
        ['k_num', '1. ', 'number', undefined, '编号项'],
        ['k_todo0', '[] ', 'todo', false, '待办项'],
        ['k_todox', '[x] ', 'todo', true, '已完成'],
        ['k_dash_todo', '- [ ] ', 'todo', false, '短横待办'], // key-by-key: "- " -> bullet, then "[ ] " -> todo!
        ['k_h1', '# ', 'h1', undefined, '大标题'],
        ['k_h2', '## ', 'h2', undefined, '中标题'],
        ['k_h3', '### ', 'h3', undefined, '小标题'],
        ['k_quote', '" ', 'quote', undefined, '引号引用'],
        ['k_pipe', '| ', 'quote', undefined, '竖线引用'],
        ['k_toggle', '> ', 'toggle', undefined, '保留折叠约定'],
        ['k_callout', '! ', 'callout', undefined, '`inline`'],
      ]
      for (const [id, trigger, expectedType, expectedChecked, body] of cases) {
        await rich(p, id).click()
        await p.keyboard.type(trigger)
        await soon(async () => (await p.locator(`#scroll [data-bid="${id}"].b-${expectedType}`).count()) === 1, `${id} -> ${expectedType}`)
        await p.keyboard.type(body)
        if (expectedChecked !== undefined) {
          const checked = await p.locator(`#scroll [data-bid="${id}"] input[type="checkbox"]`).isChecked()
          assert.equal(checked, expectedChecked, `${id} checked mismatch`)
        }
      }
      await saved(p)
      const byId = Object.fromEntries((await admin('sync')).doc.pages.md2.blocks.map(b => [b.id, b]))
      assert.equal(byId.k_star.html, '<strong>星标</strong>')
      assert.equal(byId.k_plus.html, '<em>斜体</em>')
      assert.equal(byId.k_callout.html, '<code>inline</code>')
      assert.equal(byId.k_toggle.type, 'toggle')
      assert.equal(byId.k_dash_todo.type, 'todo')
      assert.equal(byId.k_dash_todo.checked, false)
      assert.equal(diag.external, 0)
      assert.deepEqual(diag.errors, [])
    } finally {
      await p.context().close()
    }
  })
})

test('no-keydown insertText, soft keyboard, Chinese IME confirm + space, trailing rich text and whole-line input', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    await seed(admin, [{
      ...note('md3', [
        text('soft_sep', ''),
        text('soft_nbsp', ''),
        text('ime_space', ''),
        text('ime_away', ''),
        text('away_dst', '落点段'),
        text('whole_todo', ''),
        text('whole_h2', ''),
        text('trail_rich', '<b>重点</b>说明'),
      ]),
      title: '软键盘与中文IME输入',
    }])
    const p = await open('md3', true)
    const diag = await fence(p, base)
    const { compose, insert } = await imeClient(p)
    try {
      // 1) No-keydown insertText('-') then insertText(' ') (soft keyboard / virtual keyboard)
      await rich(p, 'soft_sep').click()
      await insert('-')
      await insert(' ')
      await soon(async () => (await p.locator('#scroll [data-bid="soft_sep"].b-bullet').count()) === 1, 'soft_sep insertText')
      await insert('软键盘条目')

      // 2) No-keydown insertText with NBSP ('1.\u00a0')
      await rich(p, 'soft_nbsp').click()
      await insert('1.\u00a0')
      await soon(async () => (await p.locator('#scroll [data-bid="soft_nbsp"].b-number').count()) === 1, 'soft_nbsp insertText')
      await insert('不换行空格编号')

      // 3) Chinese IME: candidate text '- ' must NOT convert while composing; after confirm '-' + Space converts!
      await rich(p, 'ime_space').click()
      await compose('- ')
      assert.equal(await p.locator('#scroll [data-bid="ime_space"].b-text').count(), 1, 'IME candidate must not trigger conversion')
      await insert('-') // commits '-' cleanly (ends composition)
      assert.equal(await p.locator('#scroll [data-bid="ime_space"].b-text').count(), 1, 'confirmed dash alone must stay text')
      await insert(' ') // Space after IME confirmation
      await soon(async () => (await p.locator('#scroll [data-bid="ime_space"].b-bullet').count()) === 1, 'IME confirm + Space did not convert')
      await insert('中文确认后续')

      // 4) Clicking away while composing '- ' commits literally and keeps focus on destination!
      await rich(p, 'ime_away').click()
      await compose('- ')
      await rich(p, 'away_dst').click()
      await saved(p)
      assert.equal(await p.locator('#scroll [data-bid="ime_away"].b-text').count(), 1, 'click-away IME must not convert')

      // 5) Whole-line single insertText: '- [x] **完成** 任务' and '## 章节 `v2`'
      await rich(p, 'whole_todo').click()
      await insert('- [x] **完成** 任务')
      await soon(async () => (await p.locator('#scroll [data-bid="whole_todo"].b-todo').count()) === 1, 'whole_todo failed')

      await rich(p, 'whole_h2').click()
      await insert('## 章节 `v2`')
      await soon(async () => (await p.locator('#scroll [data-bid="whole_h2"].b-h2').count()) === 1, 'whole_h2 failed')

      // 6) Line start WITH trailing rich HTML ('<b>重点</b>说明'): insert '- ' at offset 0 preserves <b> and puts caret at 0!
      await placeCaret(rich(p, 'trail_rich'), 0)
      await p.keyboard.type('- ')
      await soon(async () => (await p.locator('#scroll [data-bid="trail_rich"].b-bullet').count()) === 1, 'trail_rich did not convert')
      const trailState = await rich(p, 'trail_rich').evaluate(el => ({
        html: el.innerHTML,
        focused: document.activeElement === el,
        offset: getSelection()?.anchorOffset,
      }))
      assert.equal(trailState.html, '<b>重点</b>说明')
      assert.equal(trailState.focused, true)
      assert.equal(trailState.offset, 0)

      await saved(p)
      const byId = Object.fromEntries((await admin('sync')).doc.pages.md3.blocks.map(b => [b.id, b]))
      assert.equal(byId.soft_sep.type, 'bullet')
      assert.equal(byId.soft_sep.html, '软键盘条目')
      assert.equal(byId.soft_nbsp.type, 'number')
      assert.equal(byId.ime_space.type, 'bullet')
      assert.equal(byId.ime_space.html, '中文确认后续')
      assert.equal(byId.ime_away.type, 'text')
      assert.equal(byId.whole_todo.type, 'todo')
      assert.equal(byId.whole_todo.checked, true)
      assert.equal(byId.whole_todo.html, '<strong>完成</strong> 任务')
      assert.equal(byId.whole_h2.type, 'h2')
      assert.equal(byId.whole_h2.html, '章节 <code>v2</code>')
      assert.equal(byId.trail_rich.type, 'bullet')
      assert.equal(byId.trail_rich.html, '<b>重点</b>说明')
      assert.equal(diag.external, 0)
      assert.deepEqual(diag.errors, [])
    } finally {
      await p.context().close()
    }
  })
})

test('negative guards: code block, read-only member, mid-sentence hyphens, multiline and Backspace never mis-trigger', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, grant, seed, open } = await setup(base, browser)
    await seed(admin, [
      {
        ...note('md4', [
          { id: 'c1', type: 'code', language: 'js', html: '' },
          text('mid', '普通句中'),
          text('multi', '第一行'),
          text('undo_bs', '- a'),
        ]),
        title: '误触防护测试',
      },
      { ...note('md_ro', [text('ro1', '')]), title: '只读页' },
    ])
    await grant('md_ro', 1) // Bob read-only

    const p = await open('md4', true)
    const bob = await open('md_ro')
    const diagA = await fence(p, base)
    const diagB = await fence(bob, base)
    try {
      // 1) Code block ignores '- ' and '# '
      await rich(p, 'c1').click()
      await p.keyboard.type('- literal\n# heading')
      assert.equal(await p.locator('#scroll [data-bid="c1"].b-code').count(), 1)

      // 2) Mid-sentence hyphen never converts block
      await placeCaret(rich(p, 'mid'), 4)
      await p.keyboard.type(' - 连字符 foo-bar ')
      assert.equal(await p.locator('#scroll [data-bid="mid"].b-text').count(), 1)

      // 3) Second line after Shift+Enter never converts block
      await placeCaret(rich(p, 'multi'), 3)
      await p.keyboard.press('Shift+Enter')
      await p.keyboard.type('- 第二行不是列表')
      assert.equal(await p.locator('#scroll [data-bid="multi"].b-text').count(), 1)

      // 4) Backspace deleting 'a' from '- a' leaves '- ' as literal text (never re-triggers!)
      await placeCaret(rich(p, 'undo_bs'), 3)
      await p.keyboard.press('Backspace')
      await p.waitForTimeout(150)
      assert.equal(await p.locator('#scroll [data-bid="undo_bs"].b-text').count(), 1)
      assert.equal(await rich(p, 'undo_bs').textContent(), '- ')

      // 5) Read-only page cannot be edited or converted
      await waitForEditor(bob, 'md_ro')
      const roEditable = await rich(bob, 'ro1').evaluate(el => el.isContentEditable)
      assert.equal(roEditable, false)
      await rich(bob, 'ro1').click({ force: true })
      await bob.keyboard.type('- ')
      assert.equal(await bob.locator('#scroll [data-bid="ro1"].b-text').count(), 1)

      await saved(p)
      const byId = Object.fromEntries((await admin('sync')).doc.pages.md4.blocks.map(b => [b.id, b]))
      assert.equal(byId.c1.type, 'code')
      assert.equal(byId.mid.type, 'text')
      assert.equal(byId.multi.type, 'text')
      assert.equal(byId.undo_bs.type, 'text')
      assert.equal(diagA.external + diagB.external, 0)
      assert.deepEqual([...diagA.errors, ...diagB.errors], [])
    } finally {
      await p.context().close()
      await bob.context().close()
    }
  })
})

test('2,049-block long document converts shortcuts locally, relabels numbered lists and updates TOC/outline without full re-render', async () => {
  await withWorkspace(async (base, browser) => {
    const { admin, seed, open } = await setup(base, browser)
    const blocks = [
      { id: 'toc0', type: 'toc', html: '' },
      { id: 'h_init', type: 'h1', html: '初始大纲' },
      ...Array.from({ length: 2042 }, (_, i) => text('p_' + i, '长文常规段落 ' + i)),
      text('keep_ref', '不变参照段'),
      text('t_bullet', ''),
      text('t_num', ''),
      { id: 'n_after', type: 'number', html: '后续编号项' },
      text('t_head', '待升标题'),
    ]
    assert.equal(blocks.length, 2049)
    await seed(admin, [{ ...note('md_long', blocks), title: '2049块长文快捷输入' }])
    const p = await open('md_long', true)
    const diag = await fence(p, base)
    try {
      await rich(p, 'keep_ref').scrollIntoViewIfNeeded()
      await rich(p, 'keep_ref').evaluate(el => { window.__keepRow = el.closest('[data-bid]') })

      // 1) '- ' -> bullet locally (untouched sibling node stays identical!)
      await rich(p, 't_bullet').click()
      await p.keyboard.type('- 本地列表')
      await soon(async () => (await p.locator('#scroll [data-bid="t_bullet"].b-bullet').count()) === 1, 'long bullet')
      assert.equal(await p.evaluate(() => document.querySelector('#scroll [data-bid="keep_ref"]') === window.__keepRow), true, 'bullet caused full re-render')

      // 2) '1. ' -> number right before n_after -> n_after relabels 1. -> 2. locally!
      assert.equal(await p.locator('#scroll [data-bid="n_after"] .number-marker').textContent(), '1.')
      await rich(p, 't_num').click()
      await p.keyboard.type('1. 首项编号')
      await soon(async () => (await p.locator('#scroll [data-bid="t_num"].b-number').count()) === 1, 'long number')
      assert.equal(await p.locator('#scroll [data-bid="t_num"] .number-marker').textContent(), '1.')
      assert.equal(await p.locator('#scroll [data-bid="n_after"] .number-marker').textContent(), '2.')
      assert.equal(await p.evaluate(() => document.querySelector('#scroll [data-bid="keep_ref"]') === window.__keepRow), true, 'number caused full re-render')

      // 3) '## ' before trailing text -> h2 locally + TOC immediately includes '待升标题'!
      await placeCaret(rich(p, 't_head'), 0)
      await p.keyboard.type('## ')
      await soon(async () => (await p.locator('#scroll [data-bid="t_head"].b-h2').count()) === 1, 'long heading')
      assert.equal(await p.evaluate(() => document.querySelector('#scroll [data-bid="keep_ref"]') === window.__keepRow), true, 'heading caused full re-render')
      const tocTexts = await p.locator('#scroll [data-bid="toc0"] .toc-row').allInnerTexts()
      assert.ok(tocTexts.includes('待升标题'), `TOC did not update locally: ${JSON.stringify(tocTexts)}`)

      // 4) Undo heading -> returns to text locally & removes from TOC without full re-render!
      await p.keyboard.press('ControlOrMeta+z')
      await soon(async () => (await p.locator('#scroll [data-bid="t_head"].b-text').count()) === 1, 'long heading undo')
      assert.equal(await p.evaluate(() => document.querySelector('#scroll [data-bid="keep_ref"]') === window.__keepRow), true, 'heading undo caused full re-render')
      const tocAfterUndo = await p.locator('#scroll [data-bid="toc0"] .toc-row').allInnerTexts()
      assert.ok(!tocAfterUndo.includes('待升标题'), `TOC stale after undo: ${JSON.stringify(tocAfterUndo)}`)

      await saved(p)
      assert.equal(diag.external, 0)
      assert.deepEqual(diag.errors, [])
    } finally {
      await p.context().close()
    }
  })
})
