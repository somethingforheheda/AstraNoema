// Synthetic only. Use BOUNDLESS_TEAM_BIN and CHROME_PATH as in tests/parity.
// Compare the same four pages before/after, including an identical folded tree.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { withWorkspace, newOwner, openPage, waitForEditor } from '../tests/parity/browser.mjs'

const sizes = { short: 10, open400: 400, open2000: 2000, shut2000: 2000 }
const ids = Object.keys(sizes)
const listKeys = process.argv.includes('--tail-lists')
const burst = process.argv.includes('--tail-burst')
const terminal = process.argv.includes('--tail-typing')
const tail = terminal || listKeys || process.argv.includes('--tail')
const tailBytes = Number(process.env.BOUNDLESS_BENCH_TAIL_BYTES || 65536)
const tailMarks = Number(process.env.BOUNDLESS_BENCH_TAIL_MARKS || 0)
const palette = process.argv.includes('--tail-colors')
assert.ok(!palette || terminal && tailMarks, '--tail-colors needs --tail-typing and a positive mark count')
assert.ok(!burst || terminal, '--tail-burst requires --tail-typing')
if (terminal) {
  assert.ok(Number.isSafeInteger(tailMarks) && tailMarks >= 0)
  assert.ok(!listKeys, 'run tail modes separately')
  assert.ok(Number.isInteger(tailBytes) && tailBytes >= 3 && tailBytes <= 262144)
}
const legacy = process.argv.includes('--legacy')
const count = Number(process.env.BOUNDLESS_BENCH_ROUNDS || 5)
assert.ok(Number.isInteger(count) && count > 0 && count <= 50)
assert.ok(process.env.BOUNDLESS_TEAM_BIN)

// macOS End may scroll the document. Establish and check a real, visible
// caret so a test cannot silently measure the cost of scrolling back.
async function focusEnd(field) {
  await field.evaluate(el => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    el.focus({ preventScroll: true })
    getSelection().collapse(el, el.childNodes.length)
  })
  const box = await field.boundingBox()
  assert.ok(box && box.y >= 0 && box.y + box.height <= field.page().viewportSize().height)
}

// Keep exactly the same visible UTF-8 bytes at every markup density. Leave
// unmarked text between runs and at both ends for a reproducible native caret.
function tailFixture(phrase) {
  const chars = Math.floor(tailBytes / 3)
  const text = phrase.repeat(Math.ceil(chars / phrase.length)).slice(0, chars) + '.'.repeat(tailBytes % 3)
  const parts = tailMarks * 2 + 1
  assert.ok(parts <= text.length, 'tail needs at least two characters per mark plus one')
  let html = ''
  for (let i = 0; i < parts; i++) {
    const value = text.slice(Math.floor(i * text.length / parts), Math.floor((i + 1) * text.length / parts))
    const tag = i % 4 === 1 ? 'b' : 'mark'
    if (!(i % 2)) html += value
    else if (!palette) html += '<' + tag + '>' + value + '</' + tag + '>'
    else {
      const mark = tag === 'b' ? 'red' : 'yellow'
      const mode = tag === 'b' ? 'fg-mark' : 'bg-mark'
      html += '<span data-mark="' + mark + '" class="color-' + mark + ' ' + mode + '">' + value + '</span>'
    }
  }
  return {text, html}
}

// A large paragraph can be taller than the viewport. Check the collapsed
// range, not the row's bounding box. Never use the user's clipboard or IME.
async function typeAtTail(p, cdp, base, read, fixture, call) {
  const original = await read()
  const target = p.locator('#scroll [data-bid=typing_tail] .rich')
  const {text, html} = fixture
  const info = {tailBytes, tailMarks, palette, htmlBytes:Buffer.byteLength(html)}
  assert.equal(original.length, 2049)
  assert.equal(Buffer.byteLength(text), tailBytes)
  assert.ok(original.at(-1).html === html && await target.innerHTML() === html, 'markup changed during setup')
  assert.equal(await target.locator(palette ? 'span[data-mark]' : 'b,mark').count(), tailMarks)
  if (palette) {
    // A shaping boundary must not move lines, adjacent marks or the final caret.
    const [colored, baseline] = await target.evaluate(el => {
      const marks = el.querySelectorAll('span[data-mark]')
      const end = document.createRange()
      end.setStart(el.lastChild, el.lastChild.length)
      end.collapse(true)
      const box = r => [r.x, r.y, r.width, r.height]
      const positions = () => [
        box(el.getBoundingClientRect()), box(end.getBoundingClientRect()),
        ...[0, Math.floor(marks.length / 2), marks.length - 1].map(i => box(marks[i].getBoundingClientRect())),
      ]
      const actual = positions()
      const style = document.createElement('style')
      style.textContent = '#scroll [data-bid=typing_tail] span[data-mark]{margin-inline:0!important}'
      document.head.append(style)
      try { return [actual, positions()] } finally { style.remove() }
    })
    assert.deepEqual(colored, baseline, 'color marks changed the layout or end caret')
  }
  const observed = await target.evaluate(el => {
    el.scrollIntoView({block:'end', behavior:'instant'})
    el.focus({preventScroll:true})
    const selection = getSelection()
    selection.collapse(el.lastChild, el.lastChild.length)
    const area = document.querySelector('#scroll').getBoundingClientRect()
    const r = selection.getRangeAt(0).getBoundingClientRect()
    window.untouched = document.querySelector('#scroll [data-bid=paragraph100]')
    // Do not wrap DOM prototypes. Measure the real capture-to-bubble span,
    // including the editor's synchronous compositionend handler.
    window.tailTasks = []
    new PerformanceObserver(list => {
      for (const task of list.getEntries()) window.tailTasks.push({start:task.startTime, ms:task.duration})
    }).observe({type:'longtask'})
    let serial = 0
    for (const type of ['keydown','compositionupdate','compositionend']) {
      window.addEventListener(type, e => {
        if (e.target !== el || (type === 'compositionupdate' && !/^[a-z]+$/.test(e.data))) return
        const at = performance.now()
        const item = {type, serial:++serial}
        window.tailFrame = new Promise(resolve => requestAnimationFrame(() => {
          item.first = performance.now() - at
          resolve(item)
        }))
        window.tailSecond = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          resolve(performance.now() - at)
        })))
        window.addEventListener(type, () => {item.sync = performance.now() - at}, {once:true})
      }, true)
    }
    return r.height > 0 && r.top >= area.top && r.bottom <= area.bottom + 1
  })
  assert.ok(observed, 'the last caret must be visible')
  const key = value => () => p.keyboard.press(value)
  const preedit = value => () => cdp.send('Input.imeSetComposition', {
    text:value, selectionStart:value.length, selectionEnd:value.length,
  })
  const commit = value => () => cdp.send('Input.insertText', {text:value})
  const write = r => r.url() === base + '/api/team' && r.request().postDataJSON()?.action === 'commit'
  const receipt = async pending => {
    const response = await pending
    assert.equal(response.status(), 200)
    await response.finished()
    const request = response.request()
    const yjs = !!request.postDataJSON().yjs?.tail?.text?.['b:typing_tail']
    if (!legacy) assert.ok(yjs, 'expected a text delta')
    return {yjs, requestBytes:request.postDataBuffer().length}
  }
  let last = 0
  const step = async (type, action) => {
    const at = performance.now()
    await action()
    const sample = await p.evaluate(() => window.tailFrame)
    const wall = performance.now() - at
    assert.ok(sample && sample.type === type && sample.serial > last, 'missing ' + type)
    if (type === 'compositionend') assert.ok(Number.isFinite(sample.sync), 'missing composition handler span')
    last = sample.serial
    return {first:+sample.first.toFixed(1), wall:+wall.toFixed(1), sync:sample.sync == null ? null : +sample.sync.toFixed(1)}
  }
  const verify = async suffix => {
    const state = await target.evaluate(el => {
      const selection = getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      range.setEnd(selection.focusNode, selection.focusOffset)
      return {
        retained:window.untouched.isConnected,
        focused:document.activeElement === el && selection.isCollapsed && el.contains(selection.focusNode),
        atEnd:range.toString() === el.textContent,
      }
    })
    assert.ok(state.focused && state.atEnd, 'lost the end caret')
    if (!legacy) assert.ok(state.retained, 'recreated an unrelated paragraph')
    assert.ok(await target.textContent() === text + suffix && await target.innerHTML() === html + suffix, 'DOM mismatch')
    const stored = await read()
    assert.deepEqual(stored.slice(0,-1), original.slice(0,-1))
    assert.equal(stored.at(-1).id, 'typing_tail')
    assert.ok(stored.at(-1).html === html + suffix, 'persistence mismatch')
    return state
  }
  const measure = async (run, name, type, action, suffix) => {
    const pending = p.waitForResponse(write)
    const frame = await step(type, action)
    const second = await p.evaluate(() => window.tailSecond)
    const wire = await receipt(pending)
    const state = await verify(suffix)
    console.log(JSON.stringify({type:'tail-typing', run, name, ...info, ...frame, second:+second.toFixed(1), ...wire, ...state}))
  }
  const counters = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))
  const series = async (run, mode) => {
    const pre = [], confirmed = [], writes = []
    const monitor = r => { if (write(r)) writes.push(r) }
    p.on('response', monitor)
    const before = await counters()
    const start = await p.evaluate(()=>performance.now())
    let suffix = ''
    try {
      for (const [input,word] of [['xin','星念'],['hai','海岸'],['fen','风声'],['qin','晴天'],['yun','云层'],['lin','林间']]) {
        for (let i=1; i<=input.length; i++) pre.push(await step('compositionupdate', preedit(input.slice(0,i))))
        const pending = mode === 'settled' ? p.waitForResponse(write) : null
        const frame = await step('compositionend', commit(word))
        confirmed.push({...frame, second:+(await p.evaluate(()=>window.tailSecond)).toFixed(1)})
        suffix += word
        if (pending) await pending
      }
      const end = await p.evaluate(()=>performance.now())
      const after = await counters()
      const delta = {}
      for (const k of ['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration','LayoutCount']) {
        delta[k] = +((after[k]-before[k]) * (k.endsWith('Duration') ? 1000 : 1)).toFixed(2)
      }
      // Let a rapid sequence coalesce naturally. Poll only after timing stops.
      const until = Date.now()+10000
      while ((await read()).at(-1).html !== html + suffix) {
        assert.ok(Date.now()<until, 'burst did not persist')
        await delay(50)
      }
      await verify(suffix)
      const bytes = (await Promise.all(writes.map(receipt))).map(w=>w.requestBytes)
      assert.ok(bytes.length && (mode !== 'settled' || bytes.length===confirmed.length))
      const tasks = await p.evaluate(([from,to]) => window.tailTasks.filter(t=>t.start>=from && t.start<=to).map(t=>t.ms),[start,end])
      console.log(JSON.stringify({type:'tail-burst', run, mode, ...info, pre, confirmed, delta, tasks, bytes}))
    } finally {
      p.off('response', monitor)
    }
    await target.evaluate((el,suffix)=>{
      const node=el.lastChild, end=node.length
      getSelection().setBaseAndExtent(node,end,node,end-suffix.length)
    },suffix)
    assert.equal(await p.evaluate(()=>getSelection().toString()),suffix)
    await measure(run, 'delete-'+mode, 'keydown', key('Backspace'), '')
  }
  for (let run=0; run<count; run++) {
    await measure(run, 'latin', 'keydown', key('a'), 'a')
    await measure(run, 'delete-latin', 'keydown', key('Backspace'), '')
    await step('compositionupdate', preedit('xing'))
    await delay(420)
    assert.ok((await read()).at(-1).html === html, 'the candidate must stay local')
    await measure(run, 'ime', 'compositionend', commit('星'), '星')
    await measure(run, 'delete-han', 'keydown', key('Backspace'), '')
    if (burst) for (const mode of (run%2 ? ['rapid','settled'] : ['settled','rapid'])) await series(run,mode)
  }
  await p.reload()
  await waitForEditor(p,'tail')
  assert.ok(await target.textContent() === text && await target.innerHTML() === html)
  assert.deepEqual(await read(), original)
  if (burst) await checkTail(p, target, original, read, call, key, preedit, commit, write)
}

// Exercise the same projection outside the measured windows. The temporary
// owner locks the test page while a marked word is still local.
async function checkTail(p, target, original, read, call, key, preedit, commit, write) {
  const html = original.at(-1).html
  const save = async action => {
    const [reply] = await Promise.all([p.waitForResponse(write), action()])
    assert.equal(reply.status(),200)
    if (!legacy) assert.ok(reply.request().postDataJSON().yjs?.tail)
    return read()
  }
  const atEnd = () => target.evaluate(el => {
    el.scrollIntoView({block:'end',behavior:'instant'})
    el.focus({preventScroll:true})
    getSelection().collapse(el.lastChild,el.lastChild.length)
  })
  await atEnd()
  const replaced = await target.evaluate(el => {
    const sample = el.cloneNode(true)
    const inMark = el.lastElementChild?.firstChild?.length > 1
    const node = root => inMark ? root.lastElementChild.firstChild : root.lastChild
    const end = node(el).length
    getSelection().setBaseAndExtent(node(el),end,node(el),end-1)
    node(sample).replaceData(end-1,1,'测')
    return sample.innerHTML
  })
  await preedit('ce')()
  const changed = await save(commit('测'))
  assert.ok(changed.at(-1).html === replaced && await target.innerHTML() === replaced, 'IME lost formatting')
  assert.deepEqual(await save(key('ControlOrMeta+z')),original)
  assert.deepEqual(await save(key('ControlOrMeta+Shift+z')),changed)
  assert.deepEqual(await save(key('ControlOrMeta+z')),original)
  await atEnd()
  const pasted = await save(() => target.evaluate(el => {
    const data = new DataTransfer()
    data.setData('text/plain','字样')
    data.setData('text/html','<b>字</b><mark>样</mark>')
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  }))
  const appended = html + '<b>字</b><mark>样</mark>'
  assert.ok(pasted.at(-1).html === appended && await target.innerHTML() === appended, 'paste lost formatting')
  assert.deepEqual(await save(key('ControlOrMeta+z')),original)
  await atEnd()
  const split = await save(key('Enter'))
  assert.deepEqual(split.slice(0,-1),original)
  assert.equal(split.at(-1).html,'')
  assert.deepEqual(await save(key('Backspace')),original)
  await atEnd()
  await preedit('lin')()
  assert.ok((await target.textContent()).endsWith('lin'))
  const head = await call('sync')
  assert.deepEqual(head.doc.pages.tail.blocks,original)
  const tail = {...head.doc.pages.tail,locked:true,updated:Date.now()}
  await call('commit',{since:head.rev,access:head.access,request:randomUUID(),
    versions:{pages:{tail:head.versions.pages.tail},dbs:{}},delta:{pages:{tail}}})
  await p.waitForFunction(() => {
    const field = document.querySelector('#scroll [data-bid=typing_tail] .rich')
    return field && !field.isContentEditable
  })
  assert.ok(await target.innerHTML() === html, 'lock retained the marked word')
  await p.reload()
  await waitForEditor(p,'tail')
  assert.ok(await target.innerHTML() === html && await target.evaluate(el => !el.isContentEditable))
  assert.deepEqual(await read(),original)
  console.log(JSON.stringify({type:'tail-checks',tailBytes,tailMarks,palette,selection:true,paste:true,undoRedo:true,
    splitJoin:true,locked:true,reloaded:true}))
}

async function tailEdits(p, base, read) {
  const last = p.locator('#scroll [data-bid=last] .rich')
  const initial = await read()
  const key = value => () => p.keyboard.press(value)
  const measure = async (run, name, action, delta, event = 'keydown') => {
    await p.evaluate(event => {
      window.untouched = document.querySelector('#scroll [data-bid=paragraph100]')
      window.nextFrame = new Promise(resolve => {
        const start = e => {
          if (['Shift', 'Meta', 'Control'].includes(e.key)) return
          const t = performance.now()
          document.removeEventListener(event, start, true)
          requestAnimationFrame(() => resolve(+(performance.now() - t).toFixed(1)))
        }
        document.addEventListener(event, start, true)
      })
    }, event)
    const ack = p.waitForResponse(r => r.url() === base + '/api/team' && r.request().postDataJSON()?.action === 'commit')
    await action()
    const nextFrame = await p.evaluate(() => window.nextFrame)
    const response = await ack
    assert.equal(response.status(), 200)
    const request = response.request()
    const retained = await p.evaluate(() => window.untouched.isConnected)
    const yjs = !!request.postDataJSON().yjs?.tail
    if (!legacy) assert.ok(retained && yjs, name)
    const current = await read()
    assert.equal(current.length, initial.length + delta, name)
    if (name === 'indent') {
      assert.equal(current.at(-1).depth, 1)
      assert.deepEqual(current.slice(0, -1), initial.slice(0, -1))
    } else if (!delta) assert.deepEqual(current, initial)
    console.log(JSON.stringify({ type: 'tail', run, name, nextFrame, retained, yjs, bytes: request.postDataBuffer().length }))
    return current
  }
  for (let run = 0; run < count; run++) {
    if (listKeys) {
      for (const type of ['bullet', 'todo', 'number']) {
        const id = 'tail_' + type
        await focusEnd(p.locator('#scroll [data-bid="' + id + '"] .rich'))
        const current = await measure(run, type, key('Enter'), 1)
        const added = current[current.findIndex(b => b.id === id) + 1]
        assert.equal(added.type, type)
        assert.ok(!added.checked)
        if (type === 'number') assert.deepEqual(await p.locator('.number-marker').allTextContents(), ['1.', '2.', '3.'])
        await measure(run, 'undo_' + type, key('ControlOrMeta+z'), 0)
      }
      await focusEnd(last)
      await measure(run, 'indent', key('Tab'), 0)
      await measure(run, 'outdent', key('Shift+Tab'), 0)
      const current = await measure(run, 'duplicate', key('ControlOrMeta+d'), 1)
      assert.equal(current.at(-1).html, initial.at(-1).html)
      assert.notEqual(current.at(-1).id, initial.at(-1).id)
      await measure(run, 'undo_duplicate', key('ControlOrMeta+z'), 0)
      continue
    }
    await focusEnd(last)
    await measure(run, 'split', key('Enter'), 1)
    await measure(run, 'join', key('Backspace'), 0)
    await focusEnd(last)
    await p.keyboard.press('Escape')
    await p.locator('.block-toolbar').waitFor()
    await measure(run, 'deleteSelected', key('Backspace'), -1)
    await measure(run, 'undo', key('ControlOrMeta+z'), 0)
    const block = p.locator('#scroll [data-bid=last]')
    await block.hover({ position: { x: 6, y: 10 } })
    await block.locator('.grip').click()
    const remove = p.locator('#pop .item').filter({ hasText: /删除区块|Delete block/ })
    await remove.waitFor()
    await measure(run, 'deleteMenu', () => remove.click(), -1, 'click')
    await measure(run, 'undoMenu', () => p.locator('#toast .toast-link').click(), 0, 'click')
  }
  await p.reload()
  await waitForEditor(p, 'tail')
  assert.equal(await last.textContent(), initial.at(-1).html)
  assert.deepEqual(await read(), initial)
}

await withWorkspace(async (base, browser) => {
  const {cookie, authenticated} = await newOwner(base)
  async function call(action, args = {}) {
    const response = await fetch(base+'/api/team', {method:'POST', headers:authenticated,
      body:JSON.stringify({action, ...args})})
    assert.equal(response.status,200)
    return response.json()
  }
  const start = await call('sync')
  const pages = {}
  let fixture
  if (tail) {
    const phrase = '雨过天晴，远处的灯塔亮了起来。'
    const blocks = Array.from({ length: 2048 }, (_, i) => i % 32 === 0
      ? { id: 'heading' + i, type: 'h2', html: '第 ' + (1 + i / 32) + ' 节' }
      : { id: 'paragraph' + i, type: 'text', html: phrase.repeat(4) + i })
    blocks[2046] = { id: 'quote', type: 'quote', html: '上一块是引文。' }
    blocks[2047] = { id: 'last', type: 'text', html: '这是最后一段。' }
    if (terminal) {
      fixture = tailFixture(phrase)
      blocks.push({id:'typing_tail', type:'text', html:fixture.html})
    }
    if (listKeys) {
      blocks[2036] = { id: 'tail_bullet', type: 'bullet', html: '列表末项' }
      blocks[2040] = { id: 'tail_todo', type: 'todo', html: '已经完成', checked: true }
      blocks[2044] = { id: 'tail_first', type: 'number', html: '有序列表首项' }
      blocks[2045] = { id: 'tail_number', type: 'number', html: '有序列表末项' }
      blocks[2047].depth = 0
    }
    pages.tail = { id: 'tail', parent: null, blocks, props: {}, title: '末行测试', created: Date.now(), updated: Date.now() }
  } else for (const id of [...ids,'rest']) {
    const phrase = '雨天的木栈道有一点湿滑，河岸旁停着几辆自行车。'.repeat(4)
    const blocks = [
      {id:id+'top', type:'text', html:'Observation'},
      {id:id+'summary', type:'toggle', html:'Details', closed:id==='shut2000'},
      ...Array.from({length:sizes[id]||1}, (_,i) => ({id:id+'body'+i,type:'text',depth:1,html:phrase+i})),
    ]
    pages[id]={id,parent:null,blocks,props:{},title:'Research '+id,created:Date.now(),updated:Date.now()}
  }
  await call('commit',{since:start.rev,access:start.access,versions:{pages:{},dbs:{}},request:randomUUID(),delta:{pages}})
  const p = await openPage(browser,base,cookie)
  const errors = []
  p.on('pageerror', err => errors.push(err.message))
  await p.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base) return route.continue()
    errors.push(url.origin)
    return route.abort()
  })
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Performance.enable')
  async function style() {
    const {metrics} = await cdp.send('Performance.getMetrics')
    return metrics.find(m=>m.name==='RecalcStyleDuration').value * 1000
  }
  async function visit(id) {
    await p.locator('#sidebar .side-page[data-page="'+id+'"] .page-open').first().click()
    await waitForEditor(p,id)
    await delay(110)
  }
  if (tail) {
    await p.goto(base + '/#/tail')
    await waitForEditor(p, 'tail')
    await p.evaluate(() => document.fonts.ready)
    const read = async () => (await call('sync')).doc.pages.tail.blocks
    if (terminal) await typeAtTail(p, cdp, base, read, fixture, call)
    else await tailEdits(p, base, read)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ type: 'verified', browser: browser.version(), edits: (burst ? 18 : terminal ? 4 : listKeys ? 10 : 6) * count + (burst ? 8 : 0), errors }))
    return
  }
  await p.goto(base+'/#/rest')
  await waitForEditor(p,'rest')
  await delay(1200)
  if (process.argv.includes('--hover')) {
    // Cross the article boundary, since moving between two blocks within
    // it keeps the same data-over-content flag. Record style time only.
    await p.emulateMedia({reducedMotion:'reduce'})
    for (const id of ids) {
      await visit(id)
      const doc = p.locator('#scroll .doc')
      const text = doc.locator('.b-text .rich').first()
      const outside = p.locator('#sidebar .side-page[data-page="rest"] .page-open').first()
      const controls = await doc.locator('button').count()
      await outside.hover()
      for (let run=0; run<count; run++) for (const enter of [true,false]) {
        const before = await style()
        await (enter ? text : outside).hover()
        const active = await doc.evaluate(el => {
          void el.offsetHeight
          return el.hasAttribute('data-over-content')
        })
        assert.equal(active,enter)
        const styleMs = +(await style()-before).toFixed(3)
        console.log(JSON.stringify({type:'hover',id,controls,run,enter,styleMs}))
      }
    }
    assert.deepEqual(errors,[])
    return
  }
  if (process.argv.includes('--typing')) {
    await p.emulateMedia({reducedMotion:'no-preference'})
    await visit('open2000')
    const field = p.locator('#scroll .b-text .rich').first()
    await focusEnd(field)
    await p.evaluate(() => {
      window.timings = []
      addEventListener('input', () => {
        const t = performance.now()
        window.elapsed = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          window.timings.push(+(performance.now() - t).toFixed(1))
          resolve()
        })))
      }, { capture: true })
    })
    const writes = []
    p.on('request', r => {
      if (r.url() === base+'/api/team' && r.postDataJSON()?.action === 'commit')
        writes.push({bytes:r.postDataBuffer().length, yjs:!!r.postDataJSON().yjs})
    })
    const input = '长文连续输入时保持光标位置。'.repeat(3)
    for (const ch of input) {
      await p.keyboard.insertText(ch)
      await p.evaluate(() => window.elapsed)
    }
    const expected = 'Observation'+input
    for (let i=0; i<30; i++) {
      await delay(160)
      if ((await call('sync')).doc.pages.open2000.blocks[0].html === expected) break
    }
    assert.equal((await call('sync')).doc.pages.open2000.blocks[0].html,expected)
    const timings = await p.evaluate(() => window.timings)
    assert.equal(timings.length,input.length)
    assert.ok(writes.length > 0 && (legacy || writes.every(x => x.yjs)))
    assert.equal(await field.evaluate(e=>document.activeElement===e),true)
    assert.deepEqual(errors,[])
    const sorted=[...timings].sort((a,b)=>a-b)
    const percentile=q=>sorted[Math.ceil(sorted.length*q)-1]
    console.log(JSON.stringify({ type:'typing', browser:browser.version(), timings, writes, persisted:true, focused:true,
      p50:percentile(.50),p95:percentile(.95),max:sorted.at(-1),over50:sorted.filter(v=>v>50).length }))
    return
  }
  for (const motion of ['no-preference','reduce']) {
    await p.emulateMedia({reducedMotion:motion})
    await visit('open2000')
    await delay(900)
    const button = p.locator('.save-indicator .edit-state')
    await button.focus()
    for (let i=0;i<30;i++) {
      const before = await style()
      const retained = await button.evaluate(async old => {
        document.dispatchEvent(new CustomEvent('ink:status'))
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        return old.isConnected && old===document.activeElement
      })
      const styleMs = +(await style()-before).toFixed(3)
      if (!legacy) assert.ok(retained)
      console.log(JSON.stringify({type:'status',motion,i,styleMs,retained}))
      if (!retained) await button.focus()
    }
    await visit('rest')
    for (let run=0;run<count;run++) for (let i=0;i<ids.length;i++) {
      const id = ids[(run+i)%ids.length]
      await visit(id)
      const field=p.locator('#scroll .b-text .rich').first()
      await focusEnd(field)
      await p.evaluate(() => {
        window.elapsed = new Promise(resolve => {
          addEventListener('input', () => {
            const t = performance.now()
            requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()-t)))
          }, {capture:true, once:true})
        })
      })
      const done = p.waitForResponse(r=>r.url()===base+'/api/team' && r.request().postDataJSON()?.action==='commit')
      await p.keyboard.insertText('文')
      const response = await done
      assert.equal(response.status(),200)
      const request = response.request()
      const bytes = request.postDataBuffer().length
      const receipt = (await response.body()).length
      const data = request.postDataJSON()
      if (!legacy) {
        assert.ok(data.yjs?.[id]?.text?.['b:'+id+'top']?.update)
        assert.ok(bytes<8192 && receipt<8192)
      }
      const editFrames = await p.evaluate(()=>window.elapsed)
      console.log(JSON.stringify({type:'edit',motion,run,id,editFrames:+editFrames.toFixed(1),bytes,receipt}))
      await visit('rest')
      await delay(100)
    }
  }
  const final = await call('sync')
  for (const id of ids) assert.equal(final.doc.pages[id].blocks[0].html,'Observation'+'文'.repeat(count*2))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({type:'verified',browser:browser.version(),edits:ids.length*count*2,errors}))
})
