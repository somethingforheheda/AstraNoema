import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { test } from 'node:test'
import { withWorkspace } from './browser.mjs'
import { setup, note, text, prose, saved, soon } from './collab-fixture.mjs'

test('Yjs browser and Yrs exchange incremental writes, receipts and peer updates on a long page',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 80000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const id = 'ylong'
    const blocks = [text('first','正文😀起点'), ...Array.from({length: 2000}, (_, i) => text('body'+i, '这段无需发送。'.repeat(16)+i))]
    await seed(admin, [note(id,blocks)])
    await grant(id,4)
    const a = await open(id,true), b = await open(id)
    const errors = []
    a.on('response', async r => {
      if (r.url().endsWith('/api/team') && r.status() >= 400) console.log('rejected', r.status(), await r.text())
    })
    const packets = []
    for (const p of [a,b]) p.on('pageerror', err => errors.push(err.message))
    b.on('response', async r => {
      if (!r.url().endsWith('/api/team') || r.request().postDataJSON()?.action !== 'sync') return
      const data = await r.json().catch(() => null)
      if (data?.yjs?.[id]) packets.push(data)
    })
    const field = prose(a,id)
    async function write(next, label) {
      const waiting = saved(a)
      await field.fill(next)
      const r = await waiting
      const body = r.request().postDataJSON()
      const response = await r.json()
      const upload = Buffer.byteLength(JSON.stringify(body)), download = Buffer.byteLength(JSON.stringify(response))
      console.log(label, {upload, download})
      assert.ok(body.yjs?.[id]?.text?.['b:first']?.update, 'Yjs text update')
      assert.ok(response.yjs?.[id]?.text?.['b:first'], 'Yrs receipt')
      assert.ok(upload < 8192 && download < 8192)
      assert.equal((await admin('sync')).doc.pages[id].blocks[0].html,next)
      await soon(async () => await prose(b,id).textContent() === next, 'peer did not converge')
      return {body, response}
    }
    const initial = await editor('sync')
    const { body, response } = await write('正文😀起点好', 'insert')
    // Playwright can deliver the response body after the peer DOM has painted.
    await soon(() => packets.some(packet => packet.rev === response.rev), 'missing peer Yjs response')
    const duplicate = await a.evaluate(async body => {
      const r = await fetch('/api/team', {method:'POST', headers:{'Content-Type':'application/json','X-Boundless':'1'}, body: JSON.stringify(body)})
      return r.json()
    }, { action: body.action, ...body })
    assert.equal(duplicate.duplicate, true)
    assert.equal(duplicate.commit, response.commit)
    const second = await write('正文😀起点好呀', 'continued insert')
    assert.equal(second.body.yjs[id].text['b:first'].continue, true)
    assert.equal(second.response.yjs[id].continued['b:first'], true)
    assert.equal(second.response.yjs[id].state, undefined)
    // A third editor missed both writes and has only the initial projection.
    const behind = await editor('sync', {yProtocol:1,since:initial.rev,access:initial.access})
    const batch = behind.yjs[id]
    assert.equal(batch.base, initial.versions.pages[id])
    assert.equal(batch.continued, undefined)
    assert.equal(batch.state, undefined)
    const cold = new Y.Doc()
    const leaf = cold.getText('body')
    const actor = cold.clientID
    cold.clientID = 1
    leaf.insert(0, blocks[0].html)
    cold.clientID = actor
    const update = Buffer.from(batch.text['b:first'], 'base64')
    Y.applyUpdate(cold,update)
    Y.applyUpdate(cold,update)
    assert.equal(leaf.toString(), '正文😀起点好呀')
    cold.destroy()
    await write('正文🌐起点好', 'replace')
    await write('正文🌐起点', 'delete')
    await field.click()
    const undo = saved(a)
    await a.keyboard.press('ControlOrMeta+z')
    await undo
    const stored = (await editor('sync')).doc.pages[id]
    assert.equal(stored.blocks.length, blocks.length)
    assert.ok(stored.blocks[0].html !== '正文🌐起点')
    await a.reload()
    await soon(async () => await prose(a,id).textContent() === stored.blocks[0].html, 'reload')
    await prose(a,id).focus()
    await a.keyboard.press('End')
    const split = saved(a)
    await a.keyboard.press('Enter')
    const receipt = await split
    const change = receipt.request().postDataJSON()
    const splice = JSON.parse(change.yjs[id].fields.values.order)
    assert.equal(splice.insert.length, 1)
    assert.equal(splice.remove, 0)
    assert.ok(Buffer.byteLength(JSON.stringify(change)) < 8192)
    assert.ok(Buffer.byteLength(await receipt.body()) < 8192)
    const confirmed = (await admin('sync')).doc.pages[id]
    assert.equal(confirmed.blocks.length, blocks.length + 1)
    assert.equal(confirmed.blocks[1].id, splice.insert[0])
    assert.equal(confirmed.blocks.at(-1).id, blocks.at(-1).id)
    await soon(async () => await b.locator('#scroll [data-bid="' + splice.insert[0] + '"]').count() > 0, 'peer order')
    assert.deepEqual(errors,[])
  }))

test('large Y.Text leaves reconnect from the authorized revision without retaining deleted intermediate text',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 45000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, grant, open } = await setup(base, browser)
    const id = 'ylongleaf'
    const prefix = '松林🌿 Résumé。'.repeat(310)
    const initial = note(id, [text('first', prefix + '🌙尾'), text('second', '保留这段')])
    await seed(admin, [initial])
    await grant(id, 4)
    const original = await editor('sync')
    const cursor = { since: original.rev, access: original.access }
    const owner = await open(id, true)
    const field = prose(owner, id)
    async function append(suffix) {
      const saving = saved(owner)
      await field.fill(prefix + suffix)
      const response = await saving
      const wire = response.request().postDataJSON()
      assert.ok(wire.yjs[id].text['b:first'].update)
      assert.equal(wire.yjs[id].text['b:first'].continue, undefined)
      const receipt = await response.json()
      assert.equal(receipt.yjs[id].retain, undefined)
      return { wire, rev: receipt.rev }
    }
    await append('🌙中间删除的临时字样尾')
    await append('🌐尾')
    const {wire, rev} = await append('🌐夏尾')
    const page = (await admin('sync')).doc.pages[id]
    assert.equal(page.blocks[0].html, prefix + '🌐夏尾')
    const replay = await admin('commit', wire)
    assert.ok(replay.duplicate)
    assert.equal(replay.commit, rev)
    const missed = await editor('sync', { ...cursor, yProtocol: 1 })
    const delta = missed.yjs[id]
    assert.equal(delta.base, original.versions.pages[id])
    assert.deepEqual(Object.keys(delta).sort(), ['base', 'fields', 'text'])
    const bytes = Buffer.from(delta.text['b:first'], 'base64')
    assert.ok(bytes.length < 160 && !bytes.includes(Buffer.from('临时字样')))
    const cold = new Y.Doc()
    const leaf = cold.getText('body')
    const actor = cold.clientID
    cold.clientID = 1
    leaf.insert(0, initial.blocks[0].html)
    cold.clientID = actor
    Y.applyUpdate(cold, bytes)
    Y.applyUpdate(cold, bytes)
    assert.equal(leaf.toString(), page.blocks[0].html)
    cold.destroy()
    assert.deepEqual((await editor('sync', cursor)).doc.pages[id], page)
    assert.deepEqual((await admin('history', {page: id, rev: original.versions.pages[id]})).history, initial)
    await grant(id, 0)
    const denied = await editor('sync', { ...cursor, yProtocol: 1 })
    assert.ok(!denied.doc.pages[id] && !denied.yjs?.[id])
    await grant(id, 4)
    const restored = await editor('sync', { ...cursor, yProtocol: 1 })
    assert.ok(!restored.yjs?.[id])
    assert.deepEqual(restored.doc.pages[id], page)
  }))

// Hold both requests until each editor has finished creating a native update
// against the same base. Let the service choose the normal merge/undo policy.
test('Concurrent Yjs edits in the same paragraph and different paragraphs survive history and reload',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 60000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const id = 'yconcurrent'
    await seed(admin, [note(id, [text('one', '共享正文'), text('two', '第二段')])])
    await grant(id, 4)
    const a = await open(id, true), b = await open(id)
    const field = (p, bid) => p.locator('#scroll [data-bid="' + bid + '"] .rich')
    const origin = (await admin('sync')).versions.pages[id]
    for (const which of ['one', 'two']) {
      const gate = Promise.withResolvers()
      const pending = Promise.withResolvers()
      const hold = async route => {
        const data = route.request().postDataJSON()
        if (data.action === 'commit') {
          pending.resolve(data)
          await gate.promise
        }
        await route.continue().catch(() => {})
      }
      await b.route('**/api/team', hold)
      try {
        const peerSaved = saved(b)
        const before = (await admin('sync')).doc.pages[id]
        const left = before.blocks[0].html
        const right = before.blocks[which === 'one' ? 0 : 1].html
        await field(b, which).fill(right + '，乙')
        const waiting = await pending.promise
        assert.ok(waiting.yjs?.[id]?.text['b:' + which])
        const ownerSaved = saved(a)
        await field(a, 'one').fill('甲，' + left)
        const first = (await ownerSaved).request().postDataJSON()
        assert.equal(first.yjs[id].base, waiting.yjs[id].base)
        gate.resolve()
        await peerSaved
        const expected = ['甲，' + left + (which === 'one' ? '，乙' : ''), before.blocks[1].html + (which === 'two' ? '，乙' : '')]
        const result = (await editor('sync')).doc.pages[id].blocks.map(x => x.html)
        assert.deepEqual(result, expected)
        for (const tab of [a, b]) {
          await soon(async () => (await field(tab,'one').textContent()) === expected[0] &&
            (await field(tab,'two').textContent()) === expected[1], 'both editors should converge')
        }
      } finally {
        gate.resolve()
        await b.unroute('**/api/team', hold)
      }
    }
    const history = await admin('history', { page: id, rev: origin })
    assert.equal(history.history.blocks[0].html, '共享正文')
    await b.reload()
    await soon(async () => await field(b,'one').textContent() === '甲，甲，共享正文，乙', 'concurrent reload')
  }))

for (const operation of ['Enter', 'ControlOrMeta+Shift+ArrowDown'])
test('revoking a different page preserves in-flight ' + operation,
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 30000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const id = 'activeedit', other = 'otherview'
    await seed(admin, [note(id, [text('one', '第一段'), text('two', '第二段')]), note(other)])
    await grant(id, 4)
    await grant(other, 4)
    const tab = await open(id)
    let held = false
    await tab.route('**/api/team', async route => {
      if (!held && route.request().postDataJSON()?.action === 'commit') {
        held = true
        await grant(other, 0)
      }
      await route.continue().catch(() => {})
    })
    const stale = saved(tab, 409)
    await prose(tab, id).focus()
    await tab.keyboard.press('End')
    await tab.keyboard.press(operation)
    const initial = (await stale).request().postDataJSON()
    const added = operation === 'Enter' ? JSON.parse(initial.yjs[id].fields.values.order).insert[0] : 'one'
    await soon(async () => {
      const head = await editor('sync')
      return !head.doc.pages[other] && head.doc.pages[id].blocks[1]?.id === added
    }, 'unrelated access change lost an edit')
    await tab.reload()
    await soon(async () => await tab.locator('#scroll [data-bid="' + added + '"]').count() > 0, 'reload after grant change')
  }))

test('an in-flight paragraph stays with the same page after a move between two editable teamspaces',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 30000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, uid } = await setup(base, browser)
    const space = async name => {
      const { id } = await admin('space', { name, visibility: 'private', role: 4, kind: 'space' })
      await admin('membership', { id, user: uid, role: 4 })
      return id
    }
    const from = await space('From')
    const to = await space('To')
    const id = 'movednote'
    await seed(admin, [note(id)])
    await admin('move-space', { page: id, space: from })
    const tab = await open(id)
    let held = false
    await tab.route('**/api/team', async route => {
      if (!held && route.request().postDataJSON()?.action === 'commit') {
        held = true
        await admin('move-space', { page: id, space: to })
      }
      await route.continue().catch(() => {})
    })
    const stale = saved(tab, 409)
    await prose(tab, id).fill('保留这一段')
    await stale
    await soon(async () => {
      const head = await editor('sync')
      return head.areas[id] === to && head.doc.pages[id].blocks[0].html === '保留这一段'
    }, 'page move lost an edit')
    await tab.reload()
    await soon(async () => await prose(tab,id).textContent() === '保留这一段', 'reload after move')
  }))

test('a composing writer can undo and redo beside a peer prefix on a repeated fill-in line',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 45000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, seed, open, grant } = await setup(base, browser)
    const id = 'ime_repeat', original = '终点试写　' + '＿'.repeat(16)
    const prefix = '上游来信🌿　', phrase = '今日傍晚🛶'
    await seed(admin, [note(id, [text('last', original)])])
    await grant(id, 4)
    const a = await open(id, true), b = await open(id)
    const field = prose(a, id), remote = prose(b, id)
    const driver = await a.context().newCDPSession(a)
    const errors = [], writes = []
    for (const p of [a, b]) p.on('pageerror', error => errors.push(error.message))
    a.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') writes.push(r.postDataJSON())
    })
    await field.click()
    await field.evaluate(el => getSelection().collapse(el, el.childNodes.length))
    for (const text of ['jin', 'jintian']) {
      await driver.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    }
    await Promise.all([saved(b), remote.fill(prefix + original)])
    assert.equal(await field.innerText(), original + 'jintian')
    assert.equal(writes.length, 0)
    const both = prefix + original + phrase
    for (const [label, action, expected] of [
      ['compose', () => driver.send('Input.insertText', { text: phrase }), both],
      ['undo', () => a.keyboard.press('ControlOrMeta+z'), prefix + original],
      ['redo', () => a.keyboard.press('ControlOrMeta+Shift+z'), both],
    ]) {
      await Promise.all([saved(a), action()])
      await soon(async () => await field.innerText() === expected && await remote.innerText() === expected, label)
      assert.equal((await admin('sync')).doc.pages[id].blocks[0].html, expected)
      assert.equal(await field.evaluate(el => el === document.activeElement), true)
    }
    assert.equal(writes.length, 3)
    assert.ok(writes.every(data => data.yjs?.[id]))
    for (const p of [a, b]) {
      await p.reload()
      await soon(async () => await prose(p, id).innerText() === both, 'reopen')
    }
    assert.deepEqual(errors, [])
  }))


test('A peer edit in a delayed Yjs receipt preserves new typing and a pasted list at the end of a long page',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 60000 },
  () => withWorkspace(async (base, browser) => {
    const { admin, editor, seed, open, grant } = await setup(base, browser)
    const id = 'tailmerge'
    const blocks = Array.from({ length: 2048 }, (_, i) =>
      ({ ...text('line' + i, '第' + i + '段'), type: i % 32 === 0 ? 'h2' : 'text' }))
    await seed(admin, [note(id, [...blocks, text('last', '末行')])])
    await grant(id, 4)
    const owner = await open(id, true), writer = await open(id)
    const field = (tab, bid) => tab.locator('#scroll [data-bid="' + bid + '"] .rich')
    const tail = field(writer, 'last')
    const neighbor = field(owner, 'line2046')
    const errors = []
    for (const tab of [owner, writer]) tab.on('pageerror', e => errors.push(e.message))
    const list = Array.from({ length: 128 }, (_, i) => '校验项' + i)
    for (const paste of [false, true]) {
      // A media service worker can hide Playwright request events. Gate the
      // real first commit before fetch and check both receipts and server state.
      await writer.evaluate(id => {
        const fetch = window.fetch, gate = Promise.withResolvers()
        const probe = window.tailProbe = { release:gate.resolve, restore:() => { window.fetch = fetch }, receipts:[] }
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/api/team') || typeof init?.body !== 'string')
            return fetch.call(window,url,init)
          const body = JSON.parse(init.body)
          if (body.action !== 'commit') return fetch.call(window,url,init)
          if (!probe.first && body.yjs?.[id]?.text?.['b:last']) {
            probe.first = { base:body.yjs[id].base }
            await gate.promise
          }
          const response = await fetch.call(window,url,init)
          probe.receipts.push(response.status)
          return response
        }
      }, id)
      try {
        await tail.evaluate(el => {
          el.scrollIntoView({block:'center'})
          el.focus()
          getSelection().collapse(el.firstChild, el.textContent.length)
        })
        const before = paste ? '末行甲乙' : '末行'
        await writer.keyboard.insertText(paste ? '丙' : '甲')
        await writer.waitForFunction(() => !!window.tailProbe.first)
        const first = await writer.evaluate(() => window.tailProbe.first)
        assert.equal((await admin('sync')).versions.pages[id],first.base)
        // The receipt will include a peer change while this editor has unsent work.
        if (paste) {
          await writer.keyboard.press('Enter')
          await writer.evaluate(values => {
            const clipboardData = new DataTransfer()
            clipboardData.setData('text/plain', values.map(s => '- ' + s).join('\n'))
            document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles:true, cancelable:true }))
          }, list)
        } else await writer.keyboard.insertText('乙')
        const remote = paste ? '同伴二' : '同伴一'
        await neighbor.fill(remote)
        await soon(async () => (await admin('sync')).doc.pages[id].blocks[2046].html === remote, 'peer save')
        const held = (await admin('sync')).doc.pages[id].blocks
        assert.equal(held.length,2049)
        assert.equal(held.at(-1).html,before)
        await writer.evaluate(() => window.tailProbe.release())
        await writer.waitForFunction(() => window.tailProbe.receipts.length >= 2)
        assert.deepEqual(await writer.evaluate(() => window.tailProbe.receipts),[200,200])
        const expected = paste ? '末行甲乙丙' : '末行甲乙'
        await soon(async () => {
          const rows = (await editor('sync')).doc.pages[id].blocks
          return rows[2046].html === remote && rows[2048].html === expected &&
            rows.length === 2049 + (paste ? list.length : 0)
        }, 'the queued work and the peer edit must both persist')
        const rows = (await admin('sync')).doc.pages[id].blocks
        assert.equal(new Set(rows.map(b => b.id)).size, rows.length)
        assert.deepEqual(rows.slice(2049).map(b => b.html),paste ? list : [])
        for (const tab of [owner, writer]) {
          await soon(async () => (await field(tab,'line2046').textContent()) === remote &&
            (await field(tab,'last').textContent()) === expected, 'both editors should converge')
          if (paste) await field(tab, rows.at(-1).id).waitFor({state:'attached'})
        }
      } finally {
        await writer.evaluate(() => { window.tailProbe.release(); window.tailProbe.restore() }).catch(() => {})
      }
    }
    await writer.reload()
    await tail.waitFor({state:'attached'})
    assert.equal(await tail.textContent(),'末行甲乙丙')
    assert.deepEqual(await writer.locator('#scroll .b-bullet .rich').allTextContents(), list)
    assert.deepEqual(errors,[])
  }))
