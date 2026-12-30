import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

async function callApi(base, headers, action, fields = {}) {
  const res = await fetch(base + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, ...fields }),
  })
  assert.equal(res.status, 200, action)
  return { status: res.status, json: await res.json() }
}

async function selectIn(page, selector, needle) {
  // selectionchange is debounced. The previous toolbar can still be visible
  // while the new selection is already in the DOM, especially on a busy runner.
  const previous = await page.evaluateHandle(() => document.querySelector('#format .format-bar'))
  try {
    const selection = await page.evaluate(({ selector, needle }) => {
      const el = document.querySelector(selector)
      if (!el) return
      el.focus({ preventScroll: true })
      const r = document.createRange()
      if (needle === undefined) r.selectNodeContents(el)
      else {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode())) {
          const idx = node.data.indexOf(needle)
          if (idx < 0) continue
          r.setStart(node, idx)
          r.setEnd(node, idx + needle.length)
          break
        }
        if (!node) return
      }
      const s = getSelection()
      s.removeAllRanges()
      s.addRange(r)
      document.dispatchEvent(new Event('selectionchange'))
      return el.closest('.code-block') ? 'code' : 'rich'
    }, { selector, needle })
    assert.ok(selection, `unable to select "${needle ?? 'all'}" inside ${selector}`)
    if (selection === 'rich') {
      await page.waitForFunction(old => {
        const bar = document.querySelector('#format .format-bar')
        return !!bar && bar !== old
      }, previous)
    }
  } finally {
    await previous.dispose()
  }
}

test('inline color clearing, partial mark splitting, inline-code toggling, and protected spans work across paragraphs and simple tables', { timeout: 60000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const head = (await callApi(base, authenticated, 'sync')).json
    await callApi(base, authenticated, 'commit', {
      since: head.rev,
      access: head.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      delta: {
        pages: {
          fmt_target: {
            id: 'fmt_target', title: 'Target Page', parent: null, props: {}, created: now, updated: now,
            blocks: [{ id: 'target_body', type: 'text', html: '' }],
          },
          fmt_pg: {
            id: 'fmt_pg',
            title: '行内格式回归',
            parent: null,
            props: {},
            created: now,
            updated: now,
            blocks: [
              { id: 'f_marks', type: 'text', html: 'Alpha <span data-mark="red" class="color-red fg-mark">RedPart</span> <span data-mark="yellow" class="color-yellow bg-mark">BgPart</span> <code>CodeToken</code> PlainWord' },
              { id: 'f_nested', type: 'text', html: '<span data-mark="red" class="color-red fg-mark"><span data-mark="yellow" class="color-yellow bg-mark"><b>Hello World</b></span></span>' },
              { id: 'f_protect', type: 'text', html: '<span data-mark="red" class="color-red fg-mark">Prefix <a href="https://example.test/keep" target="_blank" rel="noopener noreferrer">KeepLink</a> <span data-bl-equation="1" contenteditable="false">x^2</span> Suffix</span>' },
              { id: 'f_ref', type: 'text', html: '<span data-mark="red" class="color-red fg-mark">A <a href="#/fmt_target" class="mention" data-ref="fmt_target">Target Page</a> Z</span>' },
              { id: 'f_back', type: 'text', html: '<b>Alpha</b> <code>Beta</code> Tail' },
              { id: 'f_table', type: 'table', html: '', header: false, first: false, widths: [240, 240], cells: [['<span data-mark="red" class="color-red fg-mark">CellColor</span>', '<code>CellCode</code>']] },
            ],
          },
        },
      },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    const extRequests = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      const u = req.url()
      if (!u.startsWith('http://127.0.0.1:') && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:')) extRequests.push(u)
    })
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const isCommit = req => req.method() === 'POST' && req.url() === base + '/api/team' && req.postDataJSON().action === 'commit'
    let commits = 0
    page.on('request', req => { if (isCommit(req)) commits++ })
    const saved = async action => {
      const [res] = await Promise.all([page.waitForResponse(r => isCommit(r.request()), { timeout: 8500 }), action()])
      assert.equal(res.status(), 200)
      await res.finished()
    }

    try {
      await page.goto(base + '/#/fmt_pg')
      await waitForEditor(page, 'fmt_pg')

      // 1. Clear formatting strips fg-mark and bg-mark cleanly and supports Undo/Redo.
      const clearSelection = async (sel, word) => {
        await selectIn(page, sel, word)
        await page.locator('#format .format-bar button[aria-label="颜色"]').click()
        await page.locator('#pop .palette-reset button').click()
      }
      await saved(() => clearSelection('[data-bid="f_marks"] .rich', 'RedPart'))
      await saved(() => clearSelection('[data-bid="f_marks"] .rich', 'BgPart'))
      const afterClear = await page.locator('[data-bid="f_marks"] .rich').innerHTML()
      assert.doesNotMatch(afterClear, /data-mark="red"|data-mark="yellow"/)
      assert.match(afterClear, /Alpha RedPart BgPart <code>CodeToken<\/code> PlainWord/)

      // Undo restores bg-mark, Redo re-clears it.
      await saved(() => page.keyboard.press(`${modKey}+z`))
      assert.match(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /data-mark="yellow"/)
      await saved(() => page.keyboard.press(`${modKey}+Shift+z`))
      assert.doesNotMatch(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /data-mark="yellow"/)

      // 2. Clearing already-plain text is a no-op and preserves redoStack.
      await saved(() => page.keyboard.press(`${modKey}+z`)) // bg-mark back, redo available
      commits = 0
      await clearSelection('[data-bid="f_marks"] .rich', 'PlainWord')
      await delay(300)
      assert.equal(commits, 0, 'clearing plain text must not commit')
      await saved(() => page.keyboard.press(`${modKey}+Shift+z`)) // redo must still work
      assert.doesNotMatch(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /data-mark="yellow"/)

      // 3. Inline code highlights active on full selection, toggles OFF via toolbar button and Meta+e without nesting.
      await selectIn(page, '[data-bid="f_marks"] .rich', 'CodeToken')
      const codeBtn = page.locator('#format .format-bar button[aria-label^="行内代码"]')
      assert.equal(await codeBtn.evaluate(el => el.classList.contains('blue')), true, 'full <code> selection must mark inline-code button active')
      await saved(() => codeBtn.click())
      assert.doesNotMatch(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /<code>/)
      await page.locator('#format .format-bar button[aria-label^="行内代码"]:not(.blue)').waitFor()
      assert.equal(await codeBtn.evaluate(el => el.classList.contains('blue')), false, 'unwrapped text must clear active state')
      // Toggle back ON via Meta+e, then split partial substring via Meta+e.
      await saved(() => page.keyboard.press(`${modKey}+e`))
      assert.equal(await page.locator('[data-bid="f_marks"] .rich code').count(), 1)
      await selectIn(page, '[data-bid="f_marks"] .rich', 'Token')
      await saved(() => page.keyboard.press(`${modKey}+e`))
      const afterPartialCode = await page.locator('[data-bid="f_marks"] .rich').innerHTML()
      assert.match(afterPartialCode, /<code>Code<\/code>Token/)
      assert.doesNotMatch(afterPartialCode, /<code><code>/)

      // 4. Partial substring clear inside nested fg+bg+bold splits cleanly; changing fg color does not nest fg-mark.
      await saved(() => clearSelection('[data-bid="f_nested"] .rich', 'World'))
      const nestedAfterClear = await page.locator('[data-bid="f_nested"] .rich').innerHTML()
      assert.match(nestedAfterClear, /data-mark="red"/)
      assert.match(nestedAfterClear, /<b>Hello <\/b>/)
      assert.ok(nestedAfterClear.endsWith('World'), `expected plain trailing World, got: ${nestedAfterClear}`)
      // Change "Hello" from red to blue fg -> zero nested fg-mark.
      await selectIn(page, '[data-bid="f_nested"] .rich', 'Hello')
      await page.locator('#format .format-bar button[aria-label="颜色"]').click()
      await saved(() => page.locator('#pop .palette-row[aria-label="蓝色文字"]').click())
      const nestedAfterRecolor = await page.locator('[data-bid="f_nested"] .rich').innerHTML()
      assert.match(nestedAfterRecolor, /data-mark="blue"/)
      assert.equal(await page.locator('[data-bid="f_nested"] .rich span.fg-mark span.fg-mark').count(), 0, 'must not nest fg-mark inside fg-mark')
      assert.match(nestedAfterRecolor, /data-mark="yellow"/, 'changing fg color must preserve bg-mark')

      // 5. Clear formatting preserves external links and inline equations while stripping color marks.
      const links = page.locator('[data-bid="f_protect"] .rich a')
      await selectIn(page, '[data-bid="f_protect"] .rich', 'KeepLink')
      await page.locator('#format .format-bar button[aria-label="颜色"]').click()
      await saved(() => page.locator('#pop .palette-row[aria-label="蓝色文字"]').click())
      assert.deepEqual(await links.allTextContents(), ['KeepLink'], 'no empty link clones at either boundary')
      await selectIn(page, '[data-bid="f_protect"] .rich')
      await page.locator('#format .format-bar button[aria-label="颜色"]').click()
      await saved(() => page.locator('#pop .palette-reset button').click())
      const protectHtml = await page.locator('[data-bid="f_protect"] .rich').innerHTML()
      assert.doesNotMatch(protectHtml, /data-mark="red"/)
      assert.equal(await page.locator('[data-bid="f_protect"] .rich a[href="https://example.test/keep"]').count(), 1)
      assert.equal(await page.locator('[data-bid="f_protect"] .rich span[data-bl-equation="1"]').count(), 1)

      // Formatting part of a reference cannot duplicate the title or break the link on reload.
      const ref = page.locator('[data-bid="f_ref"] .rich')
      await saved(() => clearSelection('[data-bid="f_ref"] .rich', 'arget'))
      assert.equal(await ref.textContent(), 'A Target Page Z')
      assert.equal(await ref.locator('a[data-ref="fmt_target"]').count(), 1)
      assert.equal(await ref.locator('.fg-mark a').count(), 0)

      // A reversed selection spanning existing code and bold text remains reversed after both toggles.
      const mixed = page.locator('[data-bid="f_back"] .rich')
      await mixed.evaluate(el => {
        el.focus()
        getSelection().setBaseAndExtent(el.querySelector('code').firstChild, 3, el.querySelector('b').firstChild, 2)
      })
      const checkBackwards = async () => assert.deepEqual(await mixed.evaluate(el => {
        const s = getSelection(), r = s.getRangeAt(0)
        return [s.toString(), s.anchorNode === r.endContainer && s.anchorOffset === r.endOffset, el.textContent]
      }), ['pha Bet', true, 'Alpha Beta Tail'])
      await saved(() => page.keyboard.press(modKey + '+e'))
      await checkBackwards()
      assert.equal(await mixed.locator('code code').count(), 0)
      await saved(() => page.keyboard.press(modKey + '+e'))
      await checkBackwards()
      assert.equal((await mixed.locator('code').allTextContents()).join(''), 'a')
      await saved(() => page.keyboard.press(modKey + '+z'))
      await checkBackwards()
      assert.equal((await mixed.locator('code').allTextContents()).join(''), 'pha Beta')
      await saved(() => page.keyboard.press(modKey + '+Shift+z'))
      await checkBackwards()
      assert.equal((await mixed.locator('code').allTextContents()).join(''), 'a')
      assert.equal((await mixed.locator('b').allTextContents()).join(''), 'Alpha')

      // 6. Simple table cell color clear + inline code toggle + reload persistence.
      await saved(() => clearSelection('[data-bid="f_table"] .simple-edit[data-coord="0-0"]', 'CellColor'))
      assert.doesNotMatch(await page.locator('[data-bid="f_table"] .simple-edit[data-coord="0-0"]').innerHTML(), /data-mark="red"/)
      await selectIn(page, '[data-bid="f_table"] .simple-edit[data-coord="0-1"]', 'CellCode')
      await saved(() => page.locator('#format .format-bar button[aria-label^="行内代码"]').click())
      assert.doesNotMatch(await page.locator('[data-bid="f_table"] .simple-edit[data-coord="0-1"]').innerHTML(), /<code>/)

      const cell = page.locator('[data-bid="f_table"] .simple-edit[data-coord="0-1"]')
      await selectIn(page, '[data-bid="f_table"] .simple-edit[data-coord="0-1"]', 'CellCode')
      await saved(() => codeBtn.click())
      assert.equal(await cell.innerHTML(), '<code>CellCode</code>')
      await saved(() => page.keyboard.press(modKey + '+z'))
      assert.equal(await cell.innerHTML(), 'CellCode')

      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForEditor(page, 'fmt_pg')
      assert.equal(await ref.textContent(), 'A Target Page Z')
      assert.equal(await ref.locator('a[data-ref="fmt_target"]').count(), 1)
      assert.equal(await mixed.textContent(), 'Alpha Beta Tail')
      assert.doesNotMatch(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /data-mark=/)
      assert.match(await page.locator('[data-bid="f_marks"] .rich').innerHTML(), /<code>Code<\/code>Token/)
      assert.doesNotMatch(await page.locator('[data-bid="f_table"] .simple-edit[data-coord="0-0"]').innerHTML(), /data-mark=/)
      assert.doesNotMatch(await page.locator('[data-bid="f_table"] .simple-edit[data-coord="0-1"]').innerHTML(), /<code>/)

      assert.deepEqual(errors, [])
      assert.deepEqual(extRequests, [])
    } finally {
      await page.context().close()
    }
  })
})

test('code blocks outdent on Shift+Tab, indent multi-line selections without wiping code, preserve redo on no-op, and block rich-format shortcuts', { timeout: 60000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const head = (await callApi(base, authenticated, 'sync')).json
    await callApi(base, authenticated, 'commit', {
      since: head.rev,
      access: head.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      delta: {
        pages: {
          code_pg: {
            id: 'code_pg',
            title: '代码块缩进回归',
            parent: null,
            props: {},
            created: now,
            updated: now,
            blocks: [
              { id: 'c_edges', type: 'code', html: '<br>  甲🍎<br><br>  乙<br>tail' },
              { id: 'c_blk', type: 'code', language: 'JavaScript', html: '  function demo() {<br>    return 1<br>  }' },
            ],
          },
        },
      },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    const extRequests = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      const u = req.url()
      if (!u.startsWith('http://127.0.0.1:') && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:')) extRequests.push(u)
    })
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const isCommit = req => req.method() === 'POST' && req.url() === base + '/api/team' && req.postDataJSON().action === 'commit'
    let commits = 0
    page.on('request', req => { if (isCommit(req)) commits++ })
    const saved = async action => {
      const [res] = await Promise.all([page.waitForResponse(r => isCommit(r.request()), { timeout: 8500 }), action()])
      assert.equal(res.status(), 200)
      await res.finished()
    }

    try {
      await page.goto(base + '/#/code_pg')
      await waitForEditor(page, 'code_pg')
      const code = page.locator('[data-bid="c_blk"] .rich')

      const edges = page.locator('[data-bid="c_edges"] .rich')
      const original = '<br>  甲🍎<br><br>  乙<br>tail'
      const reduced = '<br>甲🍎<br><br>乙<br>tail'
      await edges.evaluate(el => {
        el.focus()
        getSelection().setBaseAndExtent(el.lastChild, 0, el, 0)
        el.addEventListener('beforeinput', e => e.preventDefault(), { once: true })
      })
      await page.keyboard.press('Tab')
      assert.equal(await edges.innerHTML(), original, 'a cancelled beforeinput must leave code untouched')
      assert.equal(commits, 0)
      await saved(() => page.keyboard.press('Shift+Tab'))
      assert.equal(await edges.innerHTML(), reduced)
      const reverseCode = () => edges.evaluate(el => {
        const s = getSelection()
        return [s.toString().replaceAll('\n', ''), s.focusNode === el && s.focusOffset === 0]
      })
      assert.deepEqual(await reverseCode(), ['甲🍎乙', true])
      await saved(() => page.keyboard.press('Tab'))
      assert.equal(await edges.innerHTML(), original, 'the unselected tail and blank lines are unchanged')
      await saved(() => page.keyboard.press(modKey + '+z'))
      assert.equal(await edges.innerHTML(), reduced)
      assert.deepEqual(await reverseCode(), ['甲🍎乙', true])
      await saved(() => page.keyboard.press(modKey + '+Shift+z'))
      assert.equal(await edges.innerHTML(), original)

      // 1. Collapsed Shift+Tab outdents line 1 from 2 spaces to 0 spaces.
      await code.evaluate(el => {
        el.focus({ preventScroll: true })
        const r = document.createRange()
        r.setStart(el.firstChild, 4)
        r.collapse(true)
        const s = getSelection()
        s.removeAllRanges()
        s.addRange(r)
      })
      await saved(() => page.keyboard.press('Shift+Tab'))
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')

      // 2. Undo + Shift+Tab no-op on unindented line preserves redoStack and sends 0 commits.
      await saved(() => page.keyboard.press(`${modKey}+z`))
      assert.equal(await code.innerHTML(), '  function demo() {<br>    return 1<br>  }')
      await saved(() => page.keyboard.press(`${modKey}+Shift+z`))
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')
      // Create another undoable edit, undo it, then press Shift+Tab at column 0 of line 1 (no-op).
      await saved(() => page.keyboard.press('Tab'))
      await saved(() => page.keyboard.press(`${modKey}+z`))
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')
      commits = 0
      await page.keyboard.press('Shift+Tab')
      await delay(300)
      assert.equal(commits, 0, 'no-op Shift+Tab in code block must not commit')
      await saved(() => page.keyboard.press(`${modKey}+Shift+z`))
      assert.notEqual(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }', 'redo must survive no-op Shift+Tab')
      await saved(() => page.keyboard.press(`${modKey}+z`))

      // 3. Multi-line select all -> Tab indents every line without wiping code; immediate Shift+Tab reverses it.
      await selectIn(page, '[data-bid="c_blk"] .rich')
      await saved(() => page.keyboard.press('Tab'))
      assert.equal(await code.innerHTML(), '  function demo() {<br>      return 1<br>    }')
      await saved(() => page.keyboard.press('Shift+Tab'))
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')

      // 4. Rich formatting shortcuts inside code block must be blocked (no <b>, <i>, <u>, <code>, <a>, <strike>, no link pop).
      await selectIn(page, '[data-bid="c_blk"] .rich', 'demo')
      commits = 0
      for (const chord of [`${modKey}+b`, `${modKey}+i`, `${modKey}+u`, `${modKey}+e`, `${modKey}+k`, `${modKey}+Shift+s`]) {
        await page.keyboard.press(chord)
      }
      await delay(300)
      assert.equal(commits, 0, 'blocked rich shortcuts in code block must not commit')
      assert.equal(await page.locator('#pop > *').count(), 0, 'Cmd+K in code block must not open link popover')
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')

      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForEditor(page, 'code_pg')
      assert.equal(await edges.innerHTML(), original)
      assert.equal(await code.innerHTML(), 'function demo() {<br>    return 1<br>  }')
      assert.deepEqual(errors, [])
      assert.deepEqual(extRequests, [])
    } finally {
      await page.context().close()
    }
  })
})

test('Markdown and HTML export preserve nested numbering, indented code fences, and simple-table merges/headers, and board swimlanes collapse columns', { timeout: 60000 }, async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const now = Date.now()
    const head = (await callApi(base, authenticated, 'sync')).json
    const dbId = 'db_swim'
    const extra = Array.from({ length: 17 }, (_, i) => ({
      id: 'task_' + i, title: '需要换行的长标题，确认图标、文字和属性都不会被卡片底部裁掉 ' + i,
      parent: 'swim_pg', db: dbId, props: { c_st: '进行中', c_pr: 'P0' },
      blocks: [{ id: 'body_' + i, type: 'text', html: '' }], created: now, updated: now,
    }))
    await callApi(base, authenticated, 'commit', {
      since: head.rev,
      access: head.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      delta: {
        dbs: {
          [dbId]: {
            id: dbId,
            page: 'swim_pg',
            title: '泳道看板库',
            columns: [
              { id: 'title', type: 'title', name: '名称', width: 200, options: [] },
              { id: 'c_st', type: 'status', name: '状态', width: 130, options: [{ name: '待处理', color: 'red' }, { name: '进行中', color: 'blue' }] },
              { id: 'c_pr', type: 'select', name: '优先级', width: 120, options: [{ name: 'P0', color: 'red' }, { name: 'P1', color: 'orange' }] },
            ],
            order: ['sr1', 'sr2', 'sr3', ...extra.map(p => p.id)],
            templates: [],
            seq: 3 + extra.length,
          },
        },
        pages: {
          ...Object.fromEntries(extra.map(p => [p.id, p])),
          exp_pg: {
            id: 'exp_pg',
            title: '导出回归',
            parent: null,
            props: {},
            created: now,
            updated: now,
            blocks: [
              { id: 'e_n1', type: 'number', html: 'Top One', depth: 0 },
              { id: 'e_n1a', type: 'number', html: 'Sub One', depth: 1 },
              { id: 'e_n1a1', type: 'number', html: 'Deep One', depth: 2 },
              { id: 'e_n1b', type: 'number', html: 'Sub Two', depth: 1 },
              { id: 'e_b1', type: 'bullet', html: 'Child Bullet', depth: 1 },
              { id: 'e_n2', type: 'number', html: 'Top Two', depth: 0 },
              { id: 'col_one', type: 'number', html: 'Left One', columns: 'groupA', side: 0, columnWidths: [1, 1] },
              { id: 'col_two', type: 'number', html: 'Left Two', columns: 'groupA', side: 0, columnWidths: [1, 1] },
              { id: 'col_three', type: 'number', html: 'Right One', columns: 'groupA', side: 1, columnWidths: [1, 1] },
              { id: 'after_cols', type: 'number', html: 'After One' },
              { id: 'e_code', type: 'code', language: 'JavaScript', html: 'const a = 1<br><br>const b = 2', depth: 1 },
              { id: 'e_t1', type: 'table', html: '', depth: 0, header: false, first: true, widths: [160, 160, 160],
                cells: [['MergedTop', '', 'C1'], ['R2A', 'R2B', 'C2']],
                merges: [{ top: 0, left: 0, bottom: 0, right: 1 }],
                cellColors: { '0:0': { bg: 'blue' } } },
              { id: 'e_t2', type: 'table', html: '', depth: 0, header: true, first: false, widths: [160, 160],
                cells: [['SpanHead', 'H2'], ['', 'V2']],
                merges: [{ top: 0, left: 0, bottom: 1, right: 0 }] },
            ],
          },
          swim_pg: {
            id: 'swim_pg',
            title: '泳道看板库',
            parent: null,
            props: {},
            database: true,
            full: true,
            created: now,
            updated: now,
            blocks: [{
              id: 'b_swim',
              type: 'database',
              db: dbId,
              html: '',
              views: [{
                id: 'v_swim', name: '看板', layout: 'board', group: 'c_st', subGroup: 'c_pr',
                filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {}, collapsed: [],
              }],
            }],
          },
          sr1: { id: 'sr1', title: '任务一', parent: 'swim_pg', db: dbId, props: { c_st: '待处理', c_pr: 'P0' }, blocks: [{ id: 'srb1', type: 'text', html: '' }], created: now, updated: now },
          sr2: { id: 'sr2', title: '任务二', parent: 'swim_pg', db: dbId, props: { c_st: '进行中', c_pr: 'P0' }, blocks: [{ id: 'srb2', type: 'text', html: '' }], created: now, updated: now },
          sr3: { id: 'sr3', title: '任务三', parent: 'swim_pg', db: dbId, props: { c_st: '待处理', c_pr: 'P1' }, blocks: [{ id: 'srb3', type: 'text', html: '' }], created: now, updated: now },
        },
      },
    })

    const page = await openPage(browser, base, cookie)
    const errors = []
    const extRequests = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      const u = req.url()
      if (!u.startsWith('http://127.0.0.1:') && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:')) extRequests.push(u)
    })
    await page.setViewportSize({ width: 1376, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })

    try {
      await page.goto(base + '/#/exp_pg')
      await waitForEditor(page, 'exp_pg')
      const liveMarkers = await page.evaluate(() =>
        ['e_n1', 'e_n1a', 'e_n1a1', 'e_n1b', 'e_n2'].map(id => document.querySelector(`[data-bid="${id}"] .number-marker`)?.textContent),
      )
      assert.deepEqual(liveMarkers, ['1.', '1.', '1.', '2.', '2.'])

      // Read the actual files after Chromium has finished each download.
      const download = async html => {
        await page.locator('#bar [aria-label="更多操作"]').click()
        await page.locator('#pop .item', { hasText: '导出页面' }).click()
        if (html) {
          await page.locator('#dialog .export-form button.picker').click()
          await page.locator('[role="option"]', { hasText: 'HTML' }).first().click()
        }
        const [file] = await Promise.all([
          page.waitForEvent('download'),
          page.locator('#dialog .modal button.btn.primary').click(),
        ])
        return readFile(await file.path(), 'utf8')
      }
      const md = await download(false)
      const html = await download(true)
      const exported = await page.evaluate(({ md, html }) => {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const listTexts = Array.from(doc.querySelectorAll('.bullet')).map(el => el.textContent)
        const tables = Array.from(doc.querySelectorAll('table')).map(t => t.outerHTML)
        return { md, listTexts, tables, codeIndent: doc.querySelector('pre').style.marginLeft }
      }, { md, html })
      assert.equal(exported.codeIndent, '20px')
      assert.match(exported.md, /1\. Left One\n2\. Left Two\n1\. Right One\n1\. After One/)
      assert.match(exported.md, /1\. Top One\n  1\. Sub One\n    1\. Deep One\n  2\. Sub Two\n  - Child Bullet\n2\. Top Two/)
      assert.match(exported.md, /  ```JavaScript\n  const a = 1\n\n  const b = 2\n  ```/)
      assert.deepEqual(exported.listTexts, ['1. Top One', '1. Sub One', '1. Deep One', '2. Sub Two', '• Child Bullet', '2. Top Two', '1. Left One', '2. Left Two', '1. Right One', '1. After One'])
      // Table 1: header:false, first:true, colspan=2 on (0,0) with bg color, no <thead>, no phantom empty <td>.
      assert.equal(exported.tables[0], '<table><tbody><tr><th colspan="2" class="t-bg-blue">MergedTop</th><td>C1</td></tr><tr><th>R2A</th><td>R2B</td><td>C2</td></tr></tbody></table>')
      // Table 2: header:true with vertical merge spanning row 0->1 stays inside <tbody> so rowspan="2" is valid HTML.
      assert.equal(exported.tables[1], '<table><tbody><tr><th rowspan="2">SpanHead</th><th>H2</th></tr><tr><td>V2</td></tr></tbody></table>')

      // Board view with subGroup: clicking primary column header folds/unfolds every swimlane column cleanly.
      await page.goto(base + '/#/swim_pg')
      await page.locator('.board-swimlanes').waitFor({ state: 'visible' })
      const column = page.locator('.board-cards-scroll').filter({ has: page.locator('[data-row="sr2"]') })
      const heights = await column.evaluate(el => ({
        scrollable: el.scrollHeight > el.clientHeight,
        cards: el.querySelectorAll('.record-card').length,
        clipped: [...el.querySelectorAll('.record-card')].filter(card => card.scrollHeight > card.clientHeight + 1).length,
      }))
      assert.deepEqual(heights, { scrollable: true, cards: 18, clipped: 0 })
      await page.setViewportSize({ width: 390, height: 205 })
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--vvh') === '205px')
      assert.ok(await column.evaluate(el => el.clientHeight >= 120 && el.scrollHeight > el.clientHeight))
      await page.setViewportSize({ width: 1376, height: 900 })
      const readSwim = () => page.evaluate(() => {
        const heads = Array.from(document.querySelectorAll('.board-lane-headers .board-head-col'))
        const btn0 = heads[0].querySelector('.group-label')
        const lanes = Array.from(document.querySelectorAll('.board-lane .cards-view.board')).map(row => {
          const cols = Array.from(row.querySelectorAll('.card-section'))
          return {
            col0Folded: cols[0].classList.contains('folded'),
            col0Cards: cols[0].querySelectorAll('.record-card').length,
            col1Left: Math.round(cols[1].getBoundingClientRect().left),
          }
        })
        return {
          head0Folded: heads[0].classList.contains('folded'),
          head0Expanded: btn0?.getAttribute('aria-expanded'),
          head1Left: Math.round(heads[1].getBoundingClientRect().left),
          lanes,
        }
      })

      const before = await readSwim()
      assert.equal(before.head0Expanded, 'true')
      assert.equal(before.head0Folded, false)
      assert.deepEqual(before.lanes.map(l => [l.col0Folded, l.col0Cards]), [[false, 1], [false, 1]])

      await page.locator('.board-lane-headers .board-head-col .group-label').first().click()
      await page.locator('.board-lane-headers .board-head-col.folded .group-label[aria-expanded="false"]').waitFor()
      const folded = await readSwim()
      assert.equal(folded.head0Expanded, 'false')
      assert.equal(folded.head0Folded, true)
      assert.deepEqual(folded.lanes.map(l => [l.col0Folded, l.col0Cards]), [[true, 0], [true, 0]])
      for (const l of folded.lanes) {
        assert.ok(Math.abs(l.col1Left - folded.head1Left) <= 1, `swimlane column 1 misaligned: ${l.col1Left} vs ${folded.head1Left}`)
      }

      // Click again to expand back.
      await page.locator('.board-lane-headers .board-head-col .group-label').first().click()
      await page.locator('.board-lane-headers .board-head-col').first().locator('.group-label[aria-expanded="true"]').waitFor()
      const reopened = await readSwim()
      assert.equal(reopened.head0Expanded, 'true')
      assert.equal(reopened.head0Folded, false)
      assert.deepEqual(reopened.lanes.map(l => [l.col0Folded, l.col0Cards]), [[false, 1], [false, 1]])

      assert.deepEqual(errors, [])
      assert.deepEqual(extRequests, [])
    } finally {
      await page.context().close()
    }
  })
})
