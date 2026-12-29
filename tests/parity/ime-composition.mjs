// Only synthetic notes and isolated headless profiles. Chromium performs
// the actual IME mutations. For the missing-end scenarios, hide just the
// requested completion notification, leaving the underlying DOM untouched.
import assert from 'node:assert/strict'
import './markdown-shortcuts.mjs'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { note, text, setup, saved, soon, switchTo } from './collab-fixture.mjs'
import { tableFixture } from './database-fixture.mjs'

const rich = (tab, id) => tab.locator('#scroll [data-bid="' + id + '"] .rich').first()
async function place(field, from, to = from, child) {
  await field.evaluate((element, { from, to, child }) => {
    element.focus()
    const node = (child ? element.querySelector(child) : element).firstChild
    getSelection().setBaseAndExtent(node, from, node, to)
  }, { from, to, child })
}

async function ime(tab, reloadPage) {
  if (reloadPage) {
    await tab.addInitScript(() => {
      window.addEventListener('compositionend', event => {
        if (!window.dropNextEnd) return
        window.dropNextEnd = false
        event.stopImmediatePropagation()
      }, true)
    })
    await tab.reload()
    await waitForEditor(tab, reloadPage)
  }
  const driver = await tab.context().newCDPSession(tab)
  const compose = (value, extra = {}) => driver.send('Input.imeSetComposition',
    { text: value, selectionStart: value.length, selectionEnd: value.length, ...extra })
  const insert = value => driver.send('Input.insertText', { text: value })
  async function lost(value) {
    await tab.evaluate(() => { window.dropNextEnd = true })
    await compose('xing')
    await insert(value)
    assert.equal(await tab.evaluate(() => window.dropNextEnd), false)
  }
  return { compose, insert, lost }
}

async function paper(base, browser, blocks, title = '草稿') {
  const { admin, open, seed } = await setup(base, browser)
  await seed(admin, [{ ...note('paper', blocks), title }, { ...note('other'), title: '青色湖畔' }])
  const tab = await open('paper', true)
  const page = async () => (await admin('sync')).doc.pages.paper
  const content = async () => (await page()).blocks.map(block => block.html)
  return { tab, page, content, admin }
}

test('IME replaces the first marked range once, retains emphasis, and preserves a moved caret', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, content } = await paper(base, browser, [
      text('word', '左边北京右边'), text('bold', '起<strong>红色</strong>终'), text('focus', '东'), text('to', '西方'),
    ])
    const { compose, insert } = await ime(tab)
    await place(rich(tab, 'word'), 4)
    const receipt = saved(tab)
    await compose('sh', { replacementStart: 2, replacementEnd: 4 })
    await compose('shang')
    await insert('上海')
    await receipt
    assert.equal((await content())[0], '左边上海右边')
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+z')])
    assert.equal((await content())[0], '左边北京右边')
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+Shift+z')])
    await place(rich(tab, 'bold'), 0, 2, 'strong')
    await compose('lan')
    await Promise.all([saved(tab), insert('蓝色')])
    assert.equal((await content())[1], '起<strong>蓝色</strong>终')
    await place(rich(tab, 'focus'), 1)
    await compose('天')
    await Promise.all([saved(tab), place(rich(tab, 'to'), 1)])
    assert.deepEqual(await content(), ['左边上海右边', '起<strong>蓝色</strong>终', '东天', '西方'])
    assert.equal(await rich(tab, 'to').evaluate(el => el === document.activeElement && getSelection().anchorOffset === 1), true)
  })
})

test('typing through dense inline formatting preserves text, breaks and the original link rules', async () => {
  await withWorkspace(async (base, browser) => {
    const color = '<span data-mark="yellow" class="color-yellow bg-mark"><span data-mark="red" class="color-red fg-mark">暖</span>色</span>'
    const prefix = ('<b>图 &amp; 文&nbsp;🌳</b><mark><em>蓝</em>色<br>文字</mark>' + color).repeat(90)
    const tail = '<strong>一&lt;二&gt;零</strong>'
    const body = prefix + tail
    const { tab, content } = await paper(base, browser, [text('formatted', body)])
    const field = rich(tab, 'formatted')
    const { compose, insert } = await ime(tab)
    await place(field, 5, 5, 'strong')
    await compose('xin')
    await delay(340)
    assert.deepEqual(await content(), [body])
    await Promise.all([saved(tab), insert('新')])
    const changed = prefix + '<strong>一&lt;二&gt;零新</strong>'
    assert.deepEqual(await content(), [changed])
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+z')])
    assert.deepEqual(await content(), [body])
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+Shift+z')])
    assert.deepEqual(await content(), [changed])
    // Palette marks with extra attributes must still be normalized, even
    // after hundreds of valid siblings have already been visited.
    await field.evaluate(el => {
      const span = el.querySelector('.fg-mark')
      span.setAttribute('data-temporary', 'drop')
      span.classList.add('unexpected')
      const b = el.lastElementChild
      b.firstChild.appendData('呀')
      getSelection().collapse(b.firstChild, b.firstChild.length)
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '呀' }))
    })
    await soon(async () => (await content())[0] === prefix + '<strong>一&lt;二&gt;零新呀</strong>')
    // Links and style rules still go through the complete normalizer.
    await field.evaluate(el => {
      const link = document.createElement('a')
      link.setAttribute('href', 'https://example.invalid/report')
      link.setAttribute('data-temporary', 'drop')
      link.textContent = '来源'
      const b = el.lastElementChild
      b.before(link)
      b.style.fontWeight = '700'
      b.setAttribute('data-temporary', 'drop')
      b.append(document.createComment('temporary'))
      b.firstChild.appendData('好')
      getSelection().collapse(b.firstChild, b.firstChild.length)
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '好' }))
    })
    await soon(async () => (await content())[0].includes('新呀好'))
    const [persisted] = await content()
    assert.ok(persisted.startsWith(prefix))
    assert.ok(persisted.includes('href="https://example.invalid/report"'))
    assert.ok(persisted.includes('rel="noopener noreferrer"'))
    assert.ok(persisted.includes('font-weight: bold'))
    assert.ok(!persisted.includes('temporary'))
    await tab.reload()
    await waitForEditor(tab, 'paper')
    assert.equal(await field.locator('strong').textContent(), '一<二>零新呀好')
    assert.equal(await field.locator('mark').count(), 90)
    assert.equal(await field.locator('.color-yellow.bg-mark > .color-red.fg-mark').count(), 90)
    assert.deepEqual(await content(), [persisted])
  })
})

test('IME cancellation leaves title, text, undo and revision alone, clearing a marked word is a deletion', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, content, admin } = await paper(base, browser, [text('line', '春夏秋冬')])
    const { compose } = await ime(tab)
    const start = (await admin('sync')).rev
    const writes = []
    tab.on('request', r => { if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') writes.push(1) })
    for (const field of [rich(tab, 'line'), tab.locator('#scroll .page-title').first()]) {
      await place(field, 1)
      await compose('xing')
      await compose('xingnian')
      await compose('')
      await delay(380)
      assert.equal((await admin('sync')).rev, start)
    }
    assert.deepEqual(writes, [])
    await place(rich(tab, 'line'), 1, 3)
    await compose('marked')
    await Promise.all([saved(tab), compose('')])
    assert.equal((await content())[0], '春冬')
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+z')])
    assert.equal((await content())[0], '春夏秋冬')
  })
})

test('Chinese confirmation followed immediately by Enter or Backspace remains a real block edit', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, content } = await paper(base, browser, [text('line', '甲乙'), text('back', '丙丁')])
    const { compose, insert } = await ime(tab)
    await place(rich(tab, 'line'), 1)
    await compose('xing')
    const done = saved(tab)
    await insert('星')
    await tab.keyboard.press('Enter')
    await done
    await soon(async () => (await content()).join('|') === '甲星|乙|丙丁', 'Enter did not split the selected paragraph')
    await place(rich(tab, 'back'), 1)
    await compose('xingnian')
    await insert('星念')
    await tab.keyboard.press('Backspace')
    await soon(async () => (await content()).at(-1) === '丙星丁', 'Backspace did not remove the last committed character')
    await tab.reload()
    await waitForEditor(tab, 'paper')
    assert.equal(await rich(tab, 'back').textContent(), '丙星丁')
  })
})

test('ordinary input, a first Enter, and a keyboard dialog recover after a lost end event without blur', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, content } = await paper(base, browser, [text('line', '甲乙'), text('next', '春雨')])
    const { lost, insert, compose } = await ime(tab, 'paper')
    await place(rich(tab, 'line'), 1)
    await lost('星')
    await insert('X')
    await soon(async () => (await content())[0] === '甲星X乙', 'first plain input did not release the IME')
    assert.ok(await rich(tab, 'line').evaluate(el => el === document.activeElement))
    await place(rich(tab, 'next'), 1)
    await lost('天')
    await Promise.all([saved(tab), tab.keyboard.press('Enter')])
    assert.deepEqual(await content(), ['甲星X乙', '春天', '雨'])
    await place(rich(tab, 'line'), 1)
    await compose('han')
    await tab.keyboard.press('ControlOrMeta+k')
    await tab.keyboard.press('Escape')
    assert.equal(await tab.locator('.search-box').count(), 0)
    await compose('')
    const receipt = saved(tab)
    await lost('蓝')
    await tab.keyboard.press('ControlOrMeta+k')
    const search = tab.locator('.search-box')
    await search.waitFor()
    await lost('青色')
    await insert('湖')
    await tab.locator('.search-item[data-hit=other]').first().waitFor()
    await tab.keyboard.press('Enter')
    await waitForEditor(tab, 'other')
    await receipt
    assert.equal((await content())[0], '甲蓝星X乙')
    await switchTo(tab, 'paper')
    assert.equal(await rich(tab, 'line').textContent(), '甲蓝星X乙')
  })
})

test('a missed completion cannot strand the database editor popover', async () => {
  await withWorkspace(async (base, browser) => {
    const { p, cell, props, save, errors } = await tableFixture(base, browser,
      { fields: [['memo', 'text']], rows: [{ memo: '' }, { memo: '旧值' }] })
    const { lost } = await ime(p, 'host')
    await cell(0).click()
    await cell(0).press('F2')
    const control = p.locator('#pop .cell-input')
    await control.waitFor()
    await lost('星')
    await Promise.all([save(), p.keyboard.press('Enter')])
    assert.equal((await props())[0].memo, '星')
    assert.equal((await props())[1].memo, '旧值')
    assert.deepEqual(errors, [])
  })
})

async function shared(base, browser) {
  const { admin, editor, grant, seed, open, uid } = await setup(base, browser)
  await seed(admin, [note('shared', [text('editing', '甲乙')]), note('neighbor', [text('other', '隔壁正文')])])
  await grant('shared', 4)
  await grant('neighbor', 4)
  const tab = await open('shared')
  const errors = [], writes = []
  tab.on('pageerror', e => errors.push(e.message))
  tab.on('request', r => {
    if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') writes.push(r.postDataJSON())
  })
  const field = rich(tab, 'editing')
  await place(field, 1)
  await field.evaluate(el => {
    window.originalField = el
    window.commits = 0
    window.addEventListener('compositionend', () => { window.commits++ })
  })
  const { compose, insert } = await ime(tab)
  const value = async () => (await admin('sync')).doc.pages.shared.blocks[0].html
  return { tab, admin, editor, seed, grant, uid, field, compose, insert, value, errors, writes }
}

for (const mode of ['removed', 'read-only', 'locked', 'disabled', 'logout']) {
  test('pending IME never holds a revoked projection or sends candidate text · ' + mode, async () => {
    await withWorkspace(async (base, browser) => {
      const { tab, admin, editor, seed, grant, uid, field, compose, value, errors, writes } = await shared(base, browser)
      await compose('xing')
      if (mode === 'removed') await grant('shared', 0)
      if (mode === 'read-only') await grant('shared', 1)
      if (mode === 'locked') {
        const page = (await admin('sync')).doc.pages.shared
        await seed(admin, [{ ...page, locked: true, updated: Date.now() }])
      }
      if (mode === 'disabled') await admin('disable', { user: uid, disabled: true })
      if (mode === 'logout') await editor('logout')
      if (mode === 'disabled' || mode === 'logout') await tab.locator('.bl-gate').waitFor()
      if (mode === 'read-only' || mode === 'locked') {
        await soon(async () => !await field.evaluate(el => el.isContentEditable), 'page remained editable')
        assert.equal(await field.textContent(), '甲乙')
      } else await field.waitFor({ state: 'detached' })
      assert.deepEqual(writes, [])
      assert.equal(await value(), '甲乙')
      assert.deepEqual(errors, [])
    })
  })
}

for (const mode of ['revoke neighbor', 'peer edit']) {
  test('keep the candidate window and caret for an unrelated update · ' + mode, async () => {
    await withWorkspace(async (base, browser) => {
      const { tab, field, admin, seed, grant, compose, insert, value, errors, writes } = await shared(base, browser)
      const neighbor = tab.locator('#sidebar [data-page=neighbor]').first()
      await neighbor.waitFor()
      await compose('xing')
      if (mode === 'revoke neighbor') {
        await grant('neighbor', 0)
        await neighbor.waitFor({ state: 'detached' })
      } else {
        const page = (await admin('sync')).doc.pages.shared
        await seed(admin, [{ ...page, updated: Date.now(), blocks: [text('editing', '上甲乙')] }])
        await delay(480)
      }
      assert.ok(await field.evaluate(el => el === window.originalField && el === document.activeElement && window.commits === 0))
      assert.equal(await field.textContent(), '甲xing乙')
      assert.equal(writes.length, 0)
      await Promise.all([saved(tab), insert('星')])
      const final = mode === 'revoke neighbor' ? '甲星乙' : '上甲星乙'
      await soon(async () => await value() === final && await field.innerText() === final, 'candidate or remote edit missing')
      assert.deepEqual(errors, [])
    })
  })
}

for (const before of [true, false]) {
  test('permission changes overtake a delayed ' + (before ? 'request' : 'receipt') + ' during IME', async () => {
    await withWorkspace(async (base, browser) => {
      const { tab, field, grant, compose, insert, value, errors, writes } = await shared(base, browser)
      let release, reached, held = false
      const barrier = new Promise(resolve => { release = resolve })
      const intercepted = new Promise(resolve => { reached = resolve })
      await tab.route('**/api/team', async route => {
        if (held || route.request().postDataJSON()?.action !== 'commit') return route.fallback()
        held = true
        if (before) { reached(); await barrier }
        const response = await route.fetch()
        if (!before) { reached(); await barrier }
        await route.fulfill({ response })
      })
      try {
        await insert('前')
        await Promise.race([intercepted, delay(9000, null, { ref: false }).then(() => { throw Error('missing write') })])
        await compose('xing')
        await grant('shared', 0)
        await field.waitFor({ state: 'detached' })
      } finally { release() }
      await delay(350)
      assert.equal(await field.count(), 0)
      assert.equal(await value(), before ? '甲乙' : '甲前乙')
      assert.equal(writes.length, 1)
      assert.deepEqual(errors, [])
    })
  })
}

test('Mermaid redraws after an interrupted composition', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab } = await paper(base, browser, [
      { id: 'chart', type: 'code', language: 'Mermaid', html: 'flowchart LR<br>A --&gt; B[原]' },
    ])
    const { lost, insert } = await ime(tab, 'paper')
    const figure = tab.locator('[data-bid=chart] .code-preview img')
    await figure.waitFor()
    const previous = await figure.getAttribute('src')
    await rich(tab, 'chart').evaluate(el => {
      el.focus()
      const part = el.lastChild, index = part.data.indexOf('原')
      getSelection().setBaseAndExtent(part, index, part, index + 1)
    })
    await lost('星')
    await insert('念')
    await soon(async () => await figure.count() && await figure.getAttribute('src') !== previous, 'diagram remained in preedit')
  })
})

test('a missing end event cannot strand the inline chat mention picker', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab } = await paper(base, browser, [text('line', '桌面')])
    const { lost, insert } = await ime(tab, 'paper')
    const prompts = []
    tab.on('request', r => {
      if (r.url().endsWith('/api/ai') && r.postDataJSON()?.action === 'ask') prompts.push(1)
    })
    await tab.locator('.bl-floating-ai').click()
    const prompt = tab.locator('[data-pane=chat] .bl-prompt')
    await prompt.click()
    await lost('写')
    await insert(' @青色')
    await tab.locator('.bl-mention-menu').getByText('青色湖畔', { exact: true }).first().waitFor()
    assert.deepEqual(prompts, [])
  })
})

test('cancelled preedit keeps a pending redo, the prior undo and unrelated long-page nodes', async () => {
  await withWorkspace(async (base, browser) => {
    const rows = Array.from({ length: 145 }, (_, i) => text('line' + i, '正文' + i))
    const { tab, content, admin } = await paper(base, browser, [...rows, text('tail', '基线')])
    const { compose, insert } = await ime(tab)
    const field = rich(tab, 'tail')
    await field.scrollIntoViewIfNeeded()
    await place(field, 2)
    await rich(tab, 'line73').evaluate(el => { window.keepParagraph = el })
    const writes = []
    tab.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') writes.push(1)
    })
    const key = async value => Promise.all([saved(tab), tab.keyboard.press(value)])
    await Promise.all([saved(tab), insert('A')])
    await delay(950) // Separate the two edits across the 900 ms typing group.
    await Promise.all([saved(tab), insert('B')])
    await key('ControlOrMeta+z')
    assert.equal((await content()).at(-1), '基线A')
    await delay(950)
    const rev = (await admin('sync')).rev, count = writes.length
    await compose('n')
    await compose('ni')
    await compose('')
    await delay(350)
    assert.equal(writes.length, count)
    assert.equal((await admin('sync')).rev, rev)
    await key('ControlOrMeta+Shift+z')
    assert.equal((await content()).at(-1), '基线AB')
    await key('ControlOrMeta+z')
    assert.equal((await content()).at(-1), '基线A')
    await key('ControlOrMeta+z')
    assert.equal((await content()).at(-1), '基线')
    assert.ok(await rich(tab, 'line73').evaluate(el => el === window.keepParagraph))
  })
})

test('clicking away commits IME markers literally, while keyboard shortcuts still convert them', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, page } = await paper(base, browser, ['dash', 'destination', 'ticks', 'divider', 'code']
      .map(id => text(id, id === 'destination' ? '下一段' : '')))
    const { compose } = await ime(tab)
    const destination = rich(tab, 'destination')
    await destination.evaluate(el => { window.destinationField = el })
    for (const [id, marker] of [['dash', '---'], ['ticks', '```']]) {
      await rich(tab, id).click()
      await compose(marker)
      await Promise.all([saved(tab), destination.click()])
      assert.ok(await destination.evaluate(el => el === window.destinationField && el === document.activeElement))
      const block = (await page()).blocks.find(b => b.id === id)
      assert.equal(block?.type, 'text')
      assert.equal(block.html, marker)
    }
    for (const [id, marker] of [['divider', '---'], ['code', '```']]) {
      await rich(tab, id).click()
      await tab.keyboard.type(marker)
      await soon(async () => (await page()).blocks.some(b => b.id === id && b.type === id), id + ' shortcut')
    }
  })
})

test('IME undo restores a backward UTF-16 selection after nested breaks without scanning each sibling', async () => {
  await withWorkspace(async (base, browser) => {
    const prefix = '行<strong>星<br><i>念🌱</i></strong>'.repeat(80) + '<br>'
    const body = prefix + '尾🌿叶'
    const { tab, content } = await paper(base, browser, [text('marked', body)])
    const field = rich(tab, 'marked')
    const { compose, insert } = await ime(tab)
    await field.evaluate(el => {
      window.breakScans = 0
      for (const child of el.querySelectorAll('strong')) {
        child.querySelectorAll = function (selector) {
          if (selector === 'br') window.breakScans++
          return Element.prototype.querySelectorAll.call(this, selector)
        }
      }
      el.focus()
      getSelection().setBaseAndExtent(el.lastChild, 4, el.lastChild, 1)
    })
    await compose('yu')
    await Promise.all([saved(tab), insert('雨')])
    assert.deepEqual(await content(), [prefix + '尾雨'])
    await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+z')])
    assert.deepEqual(await content(), [body])
    assert.deepEqual(await field.evaluate(el => {
      const s = getSelection()
      return [s.anchorNode === el.lastChild, s.anchorOffset, s.focusOffset, s.toString()]
    }), [true, 4, 1, '🌿叶'])
    assert.equal(await tab.evaluate(() => window.breakScans), 0)
  })
})

test('plain insertion after a bare compositionstart restores the next Enter command', async () => {
  await withWorkspace(async (base, browser) => {
    const { tab, content } = await paper(base, browser, [text('line', '甲乙')])
    await place(rich(tab, 'line'), 1)
    await rich(tab, 'line').evaluate(el => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    await tab.keyboard.insertText('x')
    await tab.keyboard.press('Enter')
    await soon(async () => (await content()).join('|') === '甲x|乙', 'compositionstart left the field locked')
  })
})

test('Markdown markers at the start of existing paragraphs preserve their suffix and put the caret before it',
  async () => withWorkspace(async (base, browser) => {
    const link = '<a href="https://example.invalid/note" target="_blank" rel="noopener noreferrer">参考</a>'
    const body = '原有<strong>加粗</strong><br>' + link + '🌱'
    const { tab, page } = await paper(base, browser, [
      text('line', ''), text('styled', body), text('title', '旧标题'), text('mid', '段中'), text('task', '任务'),
    ])
    try {
      const get = async id => (await page()).blocks.find(b => b.id === id)
      const marker = async (id, prefix, type) => {
        const field = rich(tab, id)
        await place(field, 0)
        await tab.keyboard.type(prefix)
        await Promise.all([saved(tab), tab.keyboard.press('Space')])
        await soon(async () => (await get(id)).type === type, 'expected ' + type + ' for ' + id)
        assert.ok(await field.evaluate(el => {
          const s = getSelection(), r = document.createRange()
          if (document.activeElement !== el || !s.isCollapsed || !el.contains(s.anchorNode)) return false
          r.selectNodeContents(el)
          r.setEnd(s.anchorNode, s.anchorOffset)
          return !r.toString()
        }))
      }
      await rich(tab, 'line').click()
      await Promise.all([saved(tab), tab.keyboard.insertText('已经写好的内容')])
      await marker('line', '-', 'bullet')
      assert.equal((await get('line')).html, '已经写好的内容')
      await Promise.all([saved(tab), tab.keyboard.insertText('保留')])
      assert.equal((await get('line')).html, '保留已经写好的内容')
      await marker('styled', '-', 'bullet')
      assert.equal((await get('styled')).html, body)
      await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+z')])
      assert.equal((await get('styled')).type, 'text')
      assert.equal((await get('styled')).html, '-' + body)
      await Promise.all([saved(tab), tab.keyboard.press('ControlOrMeta+Shift+z')])
      assert.equal((await get('styled')).type, 'bullet')
      await marker('title', '##', 'h2')
      await marker('task', '[x]', 'todo')
      assert.ok((await get('task')).checked)
      await place(rich(tab, 'mid'), 1)
      await Promise.all([saved(tab), tab.keyboard.type('- ')])
      assert.equal((await get('mid')).type, 'text')
      await tab.reload()
      await waitForEditor(tab, 'paper')
      assert.equal(await tab.locator('#scroll [data-bid=styled].b-bullet .rich').innerHTML(), body)
      assert.equal(await rich(tab, 'title').textContent(), '旧标题')
      assert.equal(await rich(tab, 'task').textContent(), '任务')
    } finally { await tab.context().close() }
  }))
