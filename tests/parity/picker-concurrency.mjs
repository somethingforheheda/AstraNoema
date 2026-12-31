// A visible picker may outlive one or more incoming row/database versions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

function fixtures() {
  const page = (id, title, extra = {}) => ({
    id, created: 1, updated: 1, title, parent: null, props: {}, blocks: [], ...extra,
  })
  const block = (id, db, linked = false) => ({
    id, type: 'database', db, linked, html: '',
    views: [{ id: id + '_view', layout: 'table', name: 'Table', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} }],
  })
  const title = { id: 'title', name: 'Title', type: 'title', width: 150, options: [] }
  const options = ['Alpha', 'Beta', 'Gamma'].map(name => ({ name, color: 'blue' }))
  return {
    dbs: {
      source: { id: 'source', page: 'host', title: 'Tickets', order: ['ticket'], seq: 1, templates: [], columns: [
        title, { id: 'tags', name: 'Tags', type: 'multi', options, width: 150 },
        { id: 'project', name: 'Project', type: 'relation', target: 'projects', width: 160, options: [] },
        { id: 'memo', name: 'Memo', type: 'text', width: 120, options: [] },
        { id: 'staff', name: 'Staff', type: 'person', width: 135, options: [] },
      ] },
      projects: { id: 'projects', page: 'target', title: 'Projects', order: ['first'], seq: 1, templates: [], columns: [title] },
    },
    pages: {
      host: page('host', 'Ticket list', { blocks: [block('grid', 'source')] }),
      mirror: page('mirror', 'Dashboard', { blocks: [block('mirror_grid', 'source', true)] }),
      ticket: page('ticket', 'Example', { parent: 'host', db: 'source', num: 1, props: { tags: ['Alpha'] },
        blocks: [{ type: 'text', id: 'content', html: 'Ticket body' }] }),
      target: page('target', 'Project list', { blocks: [block('targets', 'projects')] }),
      first: page('first', 'Original project', { parent: 'target', db: 'projects', num: 1 }),
    },
  }
}

async function run(work) {
  await withWorkspace(async (base, browser) => {
    const { headers, authenticated } = await newOwner(base)
    const url = base + '/api/team'
    const owner = async (action, fields = {}) => {
      const response = await fetch(url, { method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }) })
      assert.equal(response.status, 200, action)
      return response.json()
    }
    const { code } = await owner('invite', { kind: 'member', role: 4 })
    const page = await openPage(browser, base)
    const joined = await page.request.post(url, { headers, data: {
      action: 'join', invite: code, username: 'writer', name: 'Writer', password: randomUUID(),
    } })
    assert.equal(joined.status(), 200)
    const read = async () => (await owner('sync')).doc
    const user = (await (await page.request.post(url, { headers, data: { action: 'sync' } })).json()).user.id
    const grant = (id, role) => owner('grant', { page: id, role, target: user })
    const update = async patch => {
      const { rev, access, versions, doc } = await owner('sync')
      await owner('commit', { since: rev, access, versions, delta: patch(doc), request: randomUUID() })
    }
    await update(fixtures)
    await grant('target', 4)
    await grant('host', 4)
    await grant('mirror', 1)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    page.setDefaultTimeout(8500)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const open = async id => {
      await page.goto(base + '/#/' + id)
      await waitForEditor(page, id)
    }
    const cell = id => page.locator('.db-row[data-row=ticket] .db-cell[data-col="' + id + '"]')
    const option = name => page.locator('#pop .tag-option').filter({ hasText: name })
    const save = async act => {
      const pending = page.waitForResponse(r => r.url() === url && r.request().postDataJSON()?.action === 'commit')
      await act()
      const response = await pending
      assert.equal(response.status(), 200)
      return read()
    }
    const receive = async (patch, predicate) => {
      const ready = page.waitForResponse(async r => r.url() === url && r.request().postDataJSON()?.action === 'sync'
        && predicate((await r.json()).doc))
      await update(patch)
      await ready
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    }
    try {
      await work({ page, open, cell, option, save, receive, read, grant, update, owner })
      assert.deepEqual(errors, [])
    } finally {
      await page.context().close()
    }
  })
}

test('multi-select saves after host and detail replacements, including inside a read-only linked page', async () => {
  await run(async ({ page, open, cell, option, save, receive, read }) => {
    await open('host')
    await cell('tags').click()
    await option('Beta').waitFor()
    await receive(doc => {
      const host = doc.pages.host
      host.blocks.unshift({ id: 'intro', type: 'text', html: 'New intro' })
      return { pages: { host } }
    }, doc => doc?.pages?.host?.blocks[0]?.id === 'intro')
    let doc = await save(() => option('Beta').click())
    assert.deepEqual(doc.pages.ticket.props.tags, ['Alpha', 'Beta'])
    await page.keyboard.press('Escape')
    await open('ticket')
    await page.locator('.row-props[data-record=ticket] .prop-value[aria-label=Tags]').click()
    await option('Gamma').waitFor()
    await receive(doc => {
      const ticket = doc.pages.ticket
      ticket.props.memo = 'Also saved'
      ticket.props.tags = ['Beta']
      return { pages: { ticket } }
    }, doc => doc?.pages?.ticket?.props?.memo === 'Also saved')
    doc = await save(() => option('Gamma').click())
    assert.deepEqual(doc.pages.ticket.props.tags, ['Beta', 'Gamma'])
    assert.equal(doc.pages.ticket.props.memo, 'Also saved')
    await page.keyboard.press('Escape')
    await open('mirror')
    const mirror = (await read()).pages.mirror
    await cell('tags').click()
    doc = await save(() => option('Alpha').click())
    assert.deepEqual(doc.pages.ticket.props.tags, ['Beta', 'Gamma', 'Alpha'])
    assert.deepEqual(doc.pages.mirror, mirror)
    await page.keyboard.press('Escape')
    await cell('staff').click()
    doc = await save(() => page.locator('#pop .item').filter({ hasText: 'Writer' }).click())
    assert.equal(doc.pages.ticket.props.staff.length, 1)
    await cell('project').click()
    doc = await save(() => page.locator('#pop .item').filter({ hasText: 'Original project' }).click())
    assert.deepEqual(doc.pages.ticket.props.project, ['first'])
    assert.deepEqual(doc.pages.mirror, mirror)
  })
})

test('creating from an open relation picker uses the new order and preserves a peer addition', async () => {
  await run(async ({ page, open, cell, receive, save, grant, read }) => {
    await open('host')
    await cell('project').click()
    const input = page.locator('#pop input')
    await input.fill('New project')
    const create = page.locator('#pop .item').filter({ hasText: 'New project' })
    await create.waitFor()
    await receive(doc => {
      const projects = doc.dbs.projects
      projects.seq++
      projects.order.push('peer')
      return { pages: { peer: { ...doc.pages.first, id: 'peer', title: 'Another project', num: projects.seq } }, dbs: { projects } }
    }, doc => !!doc?.pages?.peer)
    const doc = await save(() => create.click())
    const order = doc.dbs.projects.order
    assert.deepEqual(order.slice(0, 2), ['first', 'peer'])
    assert.equal(order.length, 3)
    assert.equal(doc.pages[order[2]].num, 3)
    assert.equal(doc.pages[order[2]].title, 'New project')
    assert.deepEqual(doc.pages.ticket.props.project, [order[2]])
    assert.equal(await page.locator('#dialog .modal').count(), 0)
    await page.keyboard.press('Escape')
    await cell('project').click({ position: { x: 4, y: 4 } })
    await input.fill('Must not be created')
    const old = await page.locator('#pop .item').filter({ hasText: 'Must not be created' }).elementHandle()
    const revoked = page.waitForResponse(async r => r.url().endsWith('/api/team') &&
      r.request().postDataJSON()?.action === 'sync' && (await r.json()).dbRoles?.projects === 1)
    await grant('target', 1)
    await revoked
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    if (await old.evaluate(el => el.isConnected)) await old.click()
    assert.deepEqual((await read()).dbs.projects.order, order)
    assert.equal(await page.locator('#dialog .modal').count(), 0)
  })
})

test('visible tag actions merge peer values and create options on the current schema', async () => {
  await run(async ({ page, open, cell, option, save, receive, read }) => {
    await open('host')
    await cell('tags').click()
    await option('Beta').waitFor()
    await receive(doc => {
      const ticket = doc.pages.ticket
      ticket.props.tags = ['Alpha', 'Gamma', 'Beta']
      return { pages: { ticket } }
    }, doc => doc?.pages?.ticket?.props?.tags?.includes('Gamma'))
    const commits = []
    page.on('request', request => {
      if (request.url().endsWith('/api/team') && request.postDataJSON()?.action === 'commit') commits.push(request)
    })
    // Clicking what was an unchecked option should not reverse the peer's add.
    await option('Beta').click()
    await page.locator('#pop .chosen-tags').getByText('Gamma', { exact: true }).waitFor()
    assert.ok((await page.locator('#pop .chosen-tags').innerText()).includes('Beta'))
    await receive(doc => {
      const source = doc.dbs.source
      source.columns.find(c => c.id === 'tags').options.push({ name: 'Delta', color: 'green' })
      return { dbs: { source } }
    }, doc => doc?.dbs?.source?.columns?.find(c => c.id === 'tags').options.some(o => o.name === 'Delta'))
    const input = page.locator('#pop .tag-input')
    assert.equal(commits.length, 0, 'already-selected tags must not introduce a stale write')
    await input.fill('Epsilon')
    const doc = await save(() => option('Epsilon').click())
    const names = doc.dbs.source.columns.find(c => c.id === 'tags').options.map(o => o.name)
    assert.deepEqual(names, ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'])
    assert.deepEqual(doc.pages.ticket.props.tags, ['Alpha', 'Gamma', 'Beta', 'Epsilon'])
    assert.deepEqual((await read()).pages.ticket.props.tags, doc.pages.ticket.props.tags)
  })
})

test('a content editor can restore an offline row exactly once without touching the schema', async () => {
  await run(async ({ page, open, grant, read }) => {
    await grant('host', 3)
    await open('host')
    const initial = await read()
    const row = page.locator('[data-block=grid] .db-row[data-row=ticket]')
    await row.waitFor()
    // Fail this document's network calls through pagehide, including its
    // last save. Browser routing can detach before that final fetch.
    await page.evaluate(() => {
      const send = window.fetch.bind(window)
      window.fetch = async (url, options) => {
        if (String(url).endsWith('/api/team')) {
          if (JSON.parse(options.body).action === 'commit') document.body.dataset.offlineSave = 'yes'
          throw new TypeError('Failed to fetch')
        }
        return send(url, options)
      }
    })
    await page.locator('[data-block=grid] .new-record').first().click()
    await page.keyboard.insertText('Offline ticket')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.body.dataset.offlineSave === 'yes')
    const recorded = await page.evaluate(async () => {
      const read = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const db = await read(indexedDB.open('boundless-team-cache-v1'))
      try {
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          const edits = await read(db.transaction('drafts').objectStore('drafts').getAll())
          if (edits.some(edit => edit.delta.dbs?.source?.order?.length === 2 &&
              Object.values(edit.delta.pages || {}).some(row => row?.title === 'Offline ticket'))) return true
          await new Promise(requestAnimationFrame)
        }
        return false
      } finally { db.close() }
    })
    assert.equal(recorded, true)
    assert.deepEqual((await read()).dbs.source.order, initial.dbs.source.order)
    await page.reload()
    const restore = page.getByRole('button', { name: '恢复修改', exact: true })
    await restore.waitFor()
    assert.deepEqual((await read()).dbs.source.order, initial.dbs.source.order)
    const saved = page.waitForResponse(r => r.url().endsWith('/api/team') && r.request().postDataJSON()?.action === 'commit')
    await restore.click()
    assert.equal((await saved).status(), 200)
    const restored = await read()
    const order = restored.dbs.source.order
    assert.equal(order.length, 2)
    const added = restored.pages[order.find(id => id !== 'ticket')]
    assert.equal(added.db, 'source')
    assert.equal(added.title, 'Offline ticket')
    assert.deepEqual(restored.dbs.source.columns, initial.dbs.source.columns)
    await page.reload()
    await row.waitFor()
    assert.equal(await restore.count(), 0)
    assert.deepEqual((await read()).dbs.source.order, order)
  })
})

test('parent picker follows remote property edits but keeps a concurrent reassignment', async () => {
  await run(async ({ page, open, update, receive, read, save }) => {
    await update(doc => {
      const db = doc.dbs.source
      db.subitems = true
      db.order.push('sibling')
      const sibling = { ...doc.pages.ticket, id: 'sibling', title: 'Parent candidate', num: ++db.seq, blocks: [] }
      return { pages: { sibling }, dbs: { source: db } }
    })
    await open('ticket')
    const edit = page.locator('.row-props[data-record=ticket] [data-tip="更改父项目"]')
    await edit.click()
    const sibling = page.locator('#pop .item').filter({ hasText: 'Parent candidate' })
    await sibling.waitFor()
    await receive(doc => {
      const ticket = doc.pages.ticket
      ticket.props.memo = 'Peer note'
      return { pages: { ticket } }
    }, doc => doc?.pages?.ticket?.props?.memo === 'Peer note')
    const doc = await save(() => sibling.click())
    assert.equal(doc.pages.ticket.parent, 'sibling')
    assert.equal(doc.pages.ticket.props.memo, 'Peer note')
    await edit.click()
    await sibling.waitFor()
    await receive(doc => {
      const ticket = doc.pages.ticket
      ticket.parent = 'host'
      return { pages: { ticket } }
    }, doc => doc?.pages?.ticket?.parent === 'host')
    await sibling.click()
    await page.getByText('父项目或权限已变化', { exact: false }).first().waitFor()
    assert.equal((await read()).pages.ticket.parent, 'host')
  })
})

test('duplicating from record details preserves the database, subitem parent and unique numbering', async () => {
  await run(async ({ page, open, update, receive, save, read }) => {
    await update(doc => {
      const db = doc.dbs.source
      db.subitems = true
      db.order.push('part')
      const part = { ...doc.pages.ticket, id: 'part', title: 'Step', parent: 'ticket', num: ++db.seq,
        blocks: [{ id: 'custom', type: 'text', html: 'Step body' }] }
      return { pages: { part }, dbs: { source: db } }
    })
    const duplicate = async () => {
      await page.locator('#bar .more-action, #bar button[aria-label="页面选项"], #bar [data-tip*="更多"]').first().click()
      await page.locator('#pop .item', { hasText: '创建副本' }).click()
    }
    await open('ticket')
    const original = await read()
    const first = await save(duplicate)
    const order = first.dbs.source.order
    assert.equal(order.length, 4)
    const copy = first.pages[order[1]]
    assert.equal(copy.db, 'source')
    assert.equal(copy.parent, 'host')
    assert.deepEqual(copy.props, first.pages.ticket.props)
    assert.equal(copy.blocks[0].html, 'Ticket body')
    assert.notEqual(copy.blocks[0].id, first.pages.ticket.blocks[0].id)
    assert.ok(order.some(id => first.pages[id].parent === copy.id))
    assert.deepEqual(first.pages.host, original.pages.host)
    await waitForEditor(page, copy.id)
    await open('part')
    const next = await save(duplicate)
    const copiedPart = next.pages[next.dbs.source.order[next.dbs.source.order.indexOf('part') + 1]]
    assert.equal(copiedPart.parent, 'ticket')
    assert.equal(copiedPart.blocks[0].html, 'Step body')
    assert.equal(next.dbs.source.seq, 5)
    assert.equal(new Set(next.dbs.source.order.map(id => next.pages[id].num)).size, 5)
    await waitForEditor(page, copiedPart.id)
    await receive(doc => ({ dbs: { source: { ...doc.dbs.source, locked: true } } }), doc => doc?.dbs?.source?.locked)
    await duplicate()
    await page.locator('#toast').getByText(/不允许创建副本/).waitFor()
    assert.deepEqual((await read()).dbs.source.order, next.dbs.source.order)
  })
})

test('view settings survive prose edits and protect concurrent visibility and chart choices', async () => {
  await run(async ({ page, open, update, receive, save, read }) => {
    const grid = doc => doc.pages.host.blocks.find(b => b.id === 'grid')
    await update(doc => {
      const views = grid(doc).views
      views.push({ ...views[0], id: 'chart', name: 'Overview', layout: 'chart', group: 'tags', chart: 'bar', chartValue: '' })
      return { pages: { host: doc.pages.host } }
    })
    await open('host')
    const item = text => page.locator('#pop .item').filter({ hasText: text }).first()
    const insert = id => receive(doc => {
      doc.pages.host.blocks.unshift({ id, type: 'text', html: 'Peer paragraph ' + id })
      return { pages: { host: doc.pages.host } }
    }, doc => doc?.pages?.host?.blocks[0]?.id === id)
    await page.locator('[data-block=grid] .view-settings').click()
    await item('属性是否可见').click()
    await item('Memo').waitFor()
    await insert('intro')
    const first = await save(() => item('Memo').click())
    assert.deepEqual(grid(first).views[0].hidden, ['memo'])
    await receive(doc => {
      grid(doc).views[0].hidden = ['staff']
      return { pages: { host: doc.pages.host } }
    }, doc => doc?.pages?.host && grid(doc).views[0].hidden?.includes('staff'))
    await item('Memo').click()
    await page.locator('#toast').getByText(/视图或权限已变化/).waitFor()
    assert.deepEqual(grid(await read()).views[0].hidden, ['staff'])
    await page.locator('[data-block=grid] .view-tab').filter({ hasText: 'Overview' }).click()
    for (const path of ['settings', 'toolbar']) {
      if (path === 'settings') {
        await page.locator('[data-block=grid] .view-settings').click()
        await item('统计值').click()
      } else await page.locator('[data-block=grid] [data-chart-control=measure]').click()
      await item('新建数值列').waitFor()
      await insert(path)
      const current = await save(() => item('新建数值列').click())
      await page.locator('#toast').getByText(/已新建数值列/).first().waitFor()
      const numbers = current.dbs.source.columns.filter(c => c.type === 'number')
      assert.equal(numbers.length, path === 'settings' ? 1 : 2)
      assert.equal(grid(current).views[1].chartValue, numbers.at(-1).id)
      assert.equal(current.pages.host.blocks[0].id, path)
      await page.keyboard.press('Escape')
    }
  })
})

test('Delete does not lower a protected link inside a closed toggle on a content-only record', async () => {
  await run(async ({ page, update, grant, open, read, save }) => {
    await update(doc => {
      const ticket = doc.pages.ticket
      ticket.blocks.push(
        { id: 'fold', type: 'toggle', html: 'Hidden', closed: true },
        { id: 'hidden', type: 'link', page: 'target', depth: 1, html: '' },
      )
      return { pages: { ticket } }
    })
    await grant('host', 3)
    await open('ticket')
    const field = page.locator('[data-bid=content] .rich')
    await field.evaluate(el => {
      el.focus()
      getSelection().collapse(el, el.childNodes.length)
    })
    const before = (await read()).pages.ticket
    await page.keyboard.press('Delete')
    await page.locator('#toast').getByText(/折叠内容包含受保护的区块/).waitFor()
    assert.deepEqual((await read()).pages.ticket, before)
    const after = await save(() => page.keyboard.insertText(' continued'))
    assert.equal(after.pages.ticket.blocks[0].html, 'Ticket body continued')
    assert.deepEqual(after.pages.ticket.blocks.slice(1), before.blocks.slice(1))
  })
})

test('row menu follows a peer redraw and refuses the same command once the record is removed', async () => {
  await run(async ({ page, open, cell, receive, save, read }) => {
    await open('host')
    const menu = async () => {
      await cell('title').hover()
      await page.locator('.db-row[data-row=ticket] .row-grip').click()
    }
    const insert = page.locator('#pop .item').filter({ hasText: /在下方插入|Insert below/ })
    await menu()
    await receive(doc => {
      doc.pages.host.blocks.unshift({ id: 'peer_intro', type: 'text', html: 'Peer intro' })
      return { pages: { host: doc.pages.host } }
    }, doc => doc?.pages.host?.blocks[0].id === 'peer_intro')
    const saved = await save(() => insert.click())
    const {order} = saved.dbs.source
    assert.equal(order.length, 2)
    assert.equal(order[0], 'ticket')
    assert.equal(saved.pages.host.blocks[0].id, 'peer_intro')
    await page.keyboard.press('Escape')
    await menu()
    const commits = []
    page.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') commits.push(r.method())
    })
    await receive(doc => {
      doc.pages.ticket.trash = Date.now()
      return {pages:{ticket:doc.pages.ticket}}
    }, doc => doc && (!doc.pages.ticket || !!doc.pages.ticket.trash))
    await cell('title').waitFor({ state: 'detached' })
    // The host can close the menu itself when the anchor disappears.
    if (await insert.count()) {
      await insert.click()
      await page.locator('.toast').filter({hasText:/行菜单|row menu/i}).waitFor()
    }
    assert.deepEqual(commits, [])
    assert.deepEqual((await read()).dbs.source.order, order)
  })
})

test('row menu refuses a stale insertion after access is reduced', async () => {
  await run(async ({ page, open, cell, grant, read }) => {
    await open('host')
    await cell('title').hover()
    await page.locator('.db-row[data-row=ticket] .row-grip').click()
    const insert = page.locator('#pop .item').filter({hasText:/在下方插入|Insert below/})
    const pending = await insert.elementHandle()
    const writes = []
    page.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') writes.push(r.method())
    })
    const reduced = page.waitForResponse(async r => r.url().endsWith('/api/team') &&
      r.request().postDataJSON()?.action === 'sync' && (await r.json()).dbRoles?.source === 1)
    await grant('host',1)
    await reduced
    await page.evaluate(() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    if (await pending.evaluate(el => el.isConnected)) {
      await pending.click()
      await page.locator('.toast').filter({hasText:/行菜单|row menu/i}).waitFor()
    }
    assert.deepEqual((await read()).dbs.source.order,['ticket'])
    assert.deepEqual(writes,[])
  })
})

test('content permissions keep read-only answers and defaults out of forms and appended rows', async () => {
  await run(async ({ page, update, open, save, read, owner }) => {
    await update(({dbs,pages}) => {
      const db = dbs.source
      db.columns.push({id:'review', name:'Review', type:'status', options:[{name:'Pending', color:'gray'}]})
      const views = pages.host.blocks[0].views
      views.push({...views[0], layout:'form', id:'intake', name:'Intake'})
      return {dbs:{source:db}, pages:{host:pages.host}}
    })
    await owner('rules',{page:'host',db:'source',rules:{columns:{
      memo:{default:1,grants:{}}, review:{default:1,grants:{}},
    }}})
    await open('host')
    await save(() => page.locator('.db-row[data-row=ticket] [data-col=title]').evaluate(el => {
      el.focus()
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain','First title\nSecond title')
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
    }))
    const after = await read()
    assert.deepEqual(after.dbs.source.order.map(id=>after.pages[id].title),['First title','Second title'])
    const appended = after.pages[after.dbs.source.order[1]]
    assert.ok(!Object.hasOwn(appended.props,'review'))
    await page.locator('.view-tab').filter({hasText:'Intake'}).click()
    const form = page.locator('form.data-form')
    await form.waitFor()
    assert.equal(await form.locator('textarea').count(),0)
    assert.equal(await form.locator('.form-field').filter({hasText:'Review'}).count(),0)
    await form.locator('input[required]').fill('Submitted title')
    const data = await save(() => form.locator('button[type=submit]').click())
    const entry = data.pages[data.dbs.source.order.at(-1)]
    assert.equal(entry.title,'Submitted title')
    assert.ok(!Object.hasOwn(entry.props,'review'))
    await form.locator('.form-feedback.success').waitFor()
  })
})

test('chart samples use record permissions and leave member groups unassigned', async () => {
  await run(async ({ page, update, grant, open, save, owner }) => {
    await update(() => {
      const fixture=fixtures(), db=fixture.dbs.projects, host=fixture.pages.target
      Object.assign(host,{id:'samples'})
      Object.assign(host.blocks[0],{id:'sampleChart',db:'example'})
      Object.assign(host.blocks[0].views[0],{id:'chartView',layout:'chart',chart:'bar',group:'who'})
      Object.assign(db,{id:'example',page:host.id,seq:0,order:[]})
      db.columns.push(
        {id:'who',name:'Who',type:'person',options:[]},
        {id:'review',name:'Review',type:'status',options:[{name:'Waiting',color:'gray'}]},
      )
      return {dbs:{example:db},pages:{samples:host}}
    })
    await owner('rules',{page:'samples',db:'example',rules:{columns:{review:{default:1,grants:{}}}}})
    await grant('samples',3)
    await open('samples')
    const seed = page.locator('.chart-empty-actions button').filter({hasText:/填入示例数据|Fill sample data/})
    const result = await save(() => seed.click())
    const rows = result.dbs.example.order
    assert.equal(rows.length,3)
    for(const id of rows){
      assert.equal(result.pages[id].props.who,undefined)
      assert.equal(result.pages[id].props.review,undefined)
    }
    assert.equal(await page.locator('#dialog .modal').count(),0)
  })
})

test('two-way relation writes require access on the reverse field, including when clearing or refreshing the picker', async () => {
  await run(async ({ page, open, cell, update, grant, read, save }) => {
    await update(({dbs})=>{
      const {source,projects}=dbs
      source.columns.find(c=>c.id==='project').mirror='issues'
      projects.columns.push({id:'issues',name:'Issues',type:'relation',target:'source',mirror:'project',options:[]})
      return {dbs:{source,projects}}
    })
    await grant('target',1)
    await open('host')
    const choose = page.locator('#pop .item').filter({hasText:'Original project'})
    const notice = page.locator('#pop').getByText(/双向关联需要|two-way relation requires/i)
    const writes=[]
    page.on('request', r=>{
      if(r.url().endsWith('/api/team') && r.postDataJSON()?.action==='commit') writes.push(r.method())
    })
    await cell('project').click()
    await notice.waitFor()
    assert.equal(await choose.count(),0)
    await page.keyboard.press('Escape')
    assert.equal(writes.length,0)
    const role = async level=>{
      const pending=page.waitForResponse(async r=>r.url().endsWith('/api/team')&&
        r.request().postDataJSON()?.action==='sync' && (await r.json()).dbRoles?.projects===level)
      await grant('target',level)
      await pending
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    }
    await role(4)
    await cell('project').click()
    const old=await choose.elementHandle()
    await role(1)
    if(await old.evaluate(el=>el.isConnected))await old.click()
    await page.keyboard.press('Escape')
    assert.equal(writes.length,0)
    assert.deepEqual((await read()).pages.ticket.props.project||[],[])
    await role(4)
    await cell('project').click()
    const linked=await save(()=>choose.click())
    assert.deepEqual(linked.pages.ticket.props.project,['first'])
    assert.deepEqual(linked.pages.first.props.issues,['ticket'])
    await page.keyboard.press('Escape')
    await role(1)
    await cell('project').focus()
    await page.keyboard.press('Delete')
    await cell('project').click({position:{x:3,y:5}})
    await notice.waitFor()
    assert.equal(await page.locator('#pop .item').count(),0)
    const unchanged=await read()
    assert.equal(writes.length,1)
    assert.deepEqual(unchanged.pages.first.props.issues,['ticket'])
    assert.deepEqual(unchanged.pages.ticket.props.project,['first'])
  })
})

test('a one-way relation can link a readable destination without writing back', async () => {
  await run(async ({ page, open, cell, grant, save, read }) => {
    await grant('target',1)
    await open('host')
    const original=(await read()).pages.first
    await cell('project').click()
    const linked=await save(()=>page.locator('#pop .item').filter({hasText:'Original project'}).click())
    assert.deepEqual(linked.pages.ticket.props.project,['first'])
    assert.deepEqual(linked.pages.first,original)
  })
})

test('option rename checks the affected locked rows and read-only filters without blocking independent names', async () => {
  await run(async ({ page, open, update, save, read })=>{
    await update(({pages})=>{
      const {mirror,ticket}=pages
      mirror.blocks[0].views[0].filters=[{col:'tags',op:'contains',value:'Beta'}]
      ticket.locked=true
      return {pages:{ticket,mirror}}
    })
    await open('host')
    const rename=async (label,next)=>{
      await page.locator('.head-cell[data-col=tags] .head-name').click()
      await page.locator('#pop .item').filter({hasText:/编辑属性|Edit property/}).first().click()
      await page.locator('#pop .item').filter({hasText:label}).first().click()
      const name=page.locator('#pop .popover input').first()
      await name.fill(next)
      await name.press('Enter')
    }
    const writes=[]
    page.on('request',r=>{
      if(r.url().endsWith('/api/team')&&r.postDataJSON()?.action==='commit')writes.push(r.method())
    })
    for (const tag of ['Alpha','Beta']){
      await rename(tag,tag+' changed')
      await page.locator('.toast').filter({hasText:/仍在使用这个选项|still uses this option/i}).first().waitFor()
      assert.deepEqual(writes,[])
    }
    const state=await save(()=>rename('Gamma','Delta'))
    assert.deepEqual(state.dbs.source.columns.find(c=>c.id==='tags').options.map(v=>v.name),['Alpha','Beta','Delta'])
    assert.deepEqual(state.pages.ticket.props.tags,['Alpha'])
    assert.equal(state.pages.mirror.blocks[0].views[0].filters[0].value,'Beta')
    assert.equal((await read()).pages.ticket.locked,true)
  })
})

test('converting text to people resolves unique members and keeps the original column on incomplete matches', async () => {
  await run(async ({page,open,update,save,read,owner})=>{
    await update(({pages})=>{
      pages.ticket.props.memo='Writer, Missing'
      return {pages:{ticket:pages.ticket}}
    })
    const convert=async()=>{
      await page.locator('.head-cell[data-col=memo] .head-name').click()
      await page.locator('#pop .item').filter({hasText:/更改类型|Change type/}).first().click()
      await page.locator('#pop .item').filter({hasText:/人员|Person/}).first().click()
      await page.locator('#dialog .modal button').filter({hasText:/^更改$|^Change$/}).click()
    }
    await open('host')
    await convert()
    await page.locator('.toast').filter({hasText:/无法唯一匹配|matched uniquely/}).waitFor()
    const kept=await read()
    assert.equal(kept.dbs.source.columns.find(c=>c.id==='memo').type,'text')
    assert.equal(kept.pages.ticket.props.memo,'Writer, Missing')
    await update(({pages})=>{
      pages.ticket.props.memo='Writer'
      return {pages:{ticket:pages.ticket}}
    })
    await page.reload()
    await waitForEditor(page,'host')
    const member=(await owner('sync')).people.find(p=>p.name==='Writer')
    const changed=await save(convert)
    assert.equal(changed.dbs.source.columns.find(c=>c.id==='memo').type,'person')
    assert.deepEqual(changed.pages.ticket.props.memo,[member.id])
  })
})

test('relation setup follows changes in target access and backfills without modifying locked source rows', async () => {
  await run(async ({page,open,grant,update,save,read})=>{
    await update(({pages})=>{
      pages.ticket.props.project=['first']
      pages.ticket.locked=true
      return {pages:{ticket:pages.ticket}}
    })
    const before=(await read()).pages.ticket
    const openSettings=async()=>{
      await page.locator('.head-cell[data-col=project] .head-name').click()
      await page.locator('#pop .item').filter({hasText:/编辑属性|Edit property/}).first().click()
      await page.locator('#pop .picker').first().waitFor()
    }
    const button=page.locator('#pop .item').filter({hasText:/创建双向关联|Add two-way/})
    await open('host')
    await openSettings()
    const old=await button.elementHandle()
    const role=async level=>{
      const pending=page.waitForResponse(async r=>r.url().endsWith('/api/team') &&
        r.request().postDataJSON()?.action==='sync' && (await r.json()).dbRoles?.projects===level)
      await grant('target',level)
      await pending
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    }
    await role(1)
    if(await old.evaluate(el=>el.isConnected))await old.click()
    await page.keyboard.press('Escape')
    await openSettings()
    assert.equal(await button.count(),0)
    assert.equal((await read()).dbs.projects.columns.length,1)
    await page.keyboard.press('Escape')
    await role(5)
    await openSettings()
    const snap=await save(()=>button.click())
    const link=snap.dbs.source.columns.find(c=>c.id==='project')
    assert.equal(snap.dbs.projects.columns.find(c=>c.id===link.mirror)?.mirror,'project')
    assert.deepEqual(snap.pages.first.props[link.mirror],['ticket'])
    assert.deepEqual(snap.pages.ticket,before)
    await page.keyboard.press('Escape')
    await role(1)
    await openSettings()
    assert.equal(await page.locator('#pop button.picker[aria-label="关联到"]').first().isDisabled(),true)
  })
})

test('history preserves live private slots and restricted views, waits for save and supports undo', async () => {
  await run(async ({ page, open, grant, update, read, save }) => {
    const hidden = '<a href="#/private_note">Owner only</a>'
    const cells = (id, text) => ({ id, type: 'table', widths: [120, 120], cells: [['a', text], ['b', 'c']] })
    await update(({ pages: { mirror } }) => {
      const view = mirror.blocks[0]
      mirror.coverMode = 'fit'
      mirror.blocks = [
        { id: 'summary', type: 'toggle', html: 'Earlier', depth: 0 },
        { ...view, depth: 1 },
        cells('old_grid', hidden),
        cells('current_grid', 'Old value'),
        { id: 'same', type: 'text', html: 'Old paragraph' },
      ]
      const private_note = { ...mirror, id: 'private_note', title: 'Owner only', blocks: [] }
      return { pages: { private_note, mirror } }
    })
    await grant('mirror', 5)
    await grant('host', 3)
    await update(({ pages: { mirror } }) => {
      mirror.coverMode = 'fill'
      mirror.blocks = [
        { ...mirror.blocks[0], html: 'Now' },
        { ...mirror.blocks[1], depth: 0 },
        cells('current_grid', hidden),
        { id: 'same', type: 'text', html: 'Current ' + hidden },
        { id: 'extra', type: 'text', html: hidden },
      ]
      return { pages: { mirror } }
    })
    const before = (await read()).pages.mirror
    await open('mirror')
    await page.locator('.topbar button[aria-label="更多操作"], header button[aria-label="更多操作"]').first().click()
    await page.locator('#pop .item').filter({ hasText: '版本历史' }).click()
    await page.locator('#dialog .history-version').nth(1).click()
    await page.locator('#dialog .modal-foot button').filter({ hasText: '恢复此版本' }).click()
    const saved = page.locator('#toast .toast').filter({ hasText: '已恢复页面内容' })
    let release
    const hold = new Promise(resolve => { release = resolve })
    const commit = request => request.url().endsWith('/api/team') && request.postDataJSON()?.action === 'commit'
    await page.route('**/api/team', async route => {
      if (commit(route.request())) await hold
      await route.continue()
    })
    const response = page.waitForResponse(r => commit(r.request()))
    try {
      const request = page.waitForRequest(commit)
      await page.locator('#dialog .modal-foot button').filter({ hasText: /^恢复$/ }).click()
      await request
      assert.equal(await saved.count(), 0)
      assert.deepEqual((await read()).pages.mirror, before)
    } finally {
      release()
    }
    assert.equal((await response).status(), 200)
    await saved.waitFor()
    const after = (await read()).pages.mirror
    assert.equal(after.coverMode, 'fit')
    assert.equal(after.blocks[0].html, 'Earlier')
    assert.deepEqual(after.blocks[1], before.blocks[1])
    assert.equal(after.blocks[2].cells[0][1], '无权限的页面')
    assert.deepEqual(after.blocks.slice(3), before.blocks.slice(2))
    const undone = (await save(() => saved.locator('.toast-link').click())).pages.mirror
    assert.deepEqual(undone.blocks, before.blocks)
    assert.equal(undone.coverMode, 'fill')
  })
})

test('link picker and block operations respect the source even when the host is fully editable', async () => {
  await run(async ({ page, open, update, grant, read, save }) => {
    await update(({ pages: { mirror } }) => {
      mirror.blocks = [
        { id: 'intro', type: 'text', html: 'Original' },
        { id: 'fold', type: 'toggle', html: 'Parent' },
        { ...mirror.blocks[0], depth: 1 },
        { id: 'blank', type: 'text', html: '' },
      ]
      return { pages: { mirror } }
    })
    await grant('mirror', 5)
    await grant('host', 3)
    await open('mirror')
    const view = page.locator('[data-bid=mirror_grid]')
    await view.hover({ position: { x: 2, y: 2 } })
    await view.locator(':scope > .block-handle .grip').click()
    const menu = page.locator('#pop .block-menu-actions .item')
    await menu.filter({ hasText: '删除区块' }).waitFor()
    assert.equal(await menu.filter({ hasText: /创建副本|移动到/ }).count(), 0)
    await page.keyboard.press('Escape')
    await page.locator('[data-bid=fold] .rich').press('Tab')
    await page.locator('[data-bid=blank] .rich').click()
    await page.keyboard.insertText('/关联数据库')
    await page.locator('#pop .item').filter({ hasText: '关联数据库视图' }).click()
    const sources = page.locator('#dialog .modal .item')
    await sources.filter({ hasText: 'Projects' }).waitFor()
    assert.equal(await sources.filter({ hasText: 'Tickets' }).count(), 0)
    // The selected source loses its structure permission with the picker open.
    const changed = page.waitForResponse(async r => r.url().endsWith('/api/team') &&
      r.request().postDataJSON()?.action === 'sync' && (await r.json()).dbRoles?.projects === 3)
    await grant('target', 3)
    await changed
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const choice = sources.filter({ hasText: 'Projects' })
    if (await choice.isVisible()) {
      await choice.click()
      await page.locator('#toast').getByText(/权限已变化/).waitFor()
    }
    await page.keyboard.press('Escape')
    const current = (await read()).pages.mirror
    assert.equal(current.blocks[2].depth, 1)
    assert.deepEqual(current.blocks.filter(b => b.type === 'database').map(b => b.db), ['source'])
    await view.hover({ position: { x: 2, y: 2 } })
    await view.locator(':scope > .block-handle .grip').click()
    const removed = await save(() => menu.filter({ hasText: '删除区块' }).click())
    assert.ok(!removed.pages.mirror.blocks.some(b => b.db === 'source'))
    assert.equal(removed.dbs.source.trash, undefined)
    assert.equal(removed.pages.host.blocks[0].db, 'source')
  })
})

test('a content-only writer may move paragraphs but cannot reorder nested links or split their columns', async () => {
  await run(async ({ page, open, grant, update, save, read }) => {
    await update(({ pages: { ticket } }) => {
      ticket.blocks.push(
        { id: 'link', type: 'link', page: 'target', html: '' },
        { id: 'first', type: 'toggle', html: 'First' },
        { id: 'a', depth: 1, type: 'link', page: 'target', html: '' },
        { id: 'second', type: 'toggle', html: 'Second' },
        { id: 'b', depth: 1, type: 'link', page: 'target', html: '' },
      )
      return { pages: { ticket } }
    })
    await grant('host', 3)
    await open('ticket')
    const ids = () => page.locator('#scroll .block[data-bid]').evaluateAll(els => els.map(el => el.dataset.bid))
    const original = await ids()
    const attempts = []
    page.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') attempts.push(r.method())
    })
    const first = page.locator('[data-bid=first] .rich')
    await first.press('Meta+Shift+ArrowDown')
    assert.deepEqual(await ids(), original)
    await first.press('Escape')
    await page.locator('.block-toolbar [aria-label="下移"]').click()
    assert.deepEqual(await ids(), original)
    await page.keyboard.press('Escape')
    await page.locator('[data-bid=content] .grip').evaluate(grip => {
      const target = document.querySelector('[data-bid=link]')
      const rect = target.getBoundingClientRect()
      const init = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: rect.left + 4, clientY: rect.top + 10 }
      grip.dispatchEvent(new DragEvent('dragstart', init))
      target.dispatchEvent(new DragEvent('dragover', init))
      target.dispatchEvent(new DragEvent('drop', init))
      grip.dispatchEvent(new DragEvent('dragend', init))
    })
    await page.locator('#toast').getByText(/已保留原位置/).waitFor()
    assert.equal(await page.locator('#scroll .columns').count(), 0)
    assert.deepEqual((await read()).pages.ticket.blocks.map(b => b.id), original)
    assert.deepEqual(attempts, [])
    const permitted = await save(() => page.locator('[data-bid=content] .rich').press('Meta+Shift+ArrowDown'))
    assert.deepEqual(permitted.pages.ticket.blocks.map(b => b.id), ['link', 'content', 'first', 'a', 'second', 'b'])
  })
})

test('formula drafts follow new rows but cannot replace a concurrent formula or a retyped input', async () => {
  await run(async ({ page, open, update, receive, save, read }) => {
    await update(({ dbs: { source } }) => {
      source.columns.push({ id: 'score', name: 'Score', type: 'formula', formula: '1 + 1', options: [] })
      return { dbs: { source } }
    })
    await open('host')
    const draft = page.locator('#dialog .formula-textarea')
    const edit = async value => {
      await page.locator('.head-cell[data-col=score] .head-name').first().click()
      await page.locator('#pop .item').filter({ hasText: '编辑属性' }).first().click()
      await page.locator('#pop .item').filter({ hasText: '编辑公式' }).first().click()
      await draft.fill(value)
    }
    const score = doc => doc.dbs.source.columns.find(c => c.id === 'score')
    await edit('2 + 2')
    await receive(doc => {
      const db = doc.dbs.source
      db.order.push('other')
      db.seq++
      return { pages: { other: { ...doc.pages.ticket, id: 'other', num: db.seq, title: 'Other' } }, dbs: { source: db } }
    }, doc => doc?.dbs?.source?.order.includes('other'))
    const result = await save(() => draft.press('Control+Enter'))
    assert.deepEqual(result.dbs.source.order, ['ticket', 'other'])
    assert.equal(score(result).formula, '2 + 2')
    const attempts = []
    page.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') attempts.push(r.method())
    })
    await edit('3 + 3')
    await receive(doc => {
      score(doc).formula = '6 * 7'
      return { dbs: { source: doc.dbs.source } }
    }, doc => doc?.dbs?.source && score(doc).formula === '6 * 7')
    await page.locator('#dialog .modal-foot .primary').click()
    await page.locator('#toast').getByText(/请先复制草稿/).waitFor()
    assert.equal(await draft.inputValue(), '3 + 3')
    assert.equal(score(await read()).formula, '6 * 7')
    await page.locator('#dialog .modal-foot .border').click()
    await edit('prop("Memo")')
    await receive(doc => {
      doc.dbs.source.columns.find(c => c.id === 'memo').type = 'number'
      return { dbs: { source: doc.dbs.source } }
    }, doc => doc?.dbs?.source?.columns.some(c => c.id === 'memo' && c.type === 'number'))
    await draft.press('Control+Enter')
    assert.equal(await draft.inputValue(), 'prop("Memo")')
    assert.equal(score(await read()).formula, '6 * 7')
    assert.deepEqual(attempts, [])
  })
})

test('Markdown, bookmark and image prompts resolve live targets and retain drafts after a conflicting edit', async () => {
  await run(async ({ page, open, update, receive, read, save }) => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await update(({ pages: { ticket } }) => {
      ticket.blocks.push(
        { id: 'site', type: 'bookmark', name: 'Old', url: 'https://example.com/' },
        { id: 'image', type: 'image', media: { url: png, mime: 'image/png', name: 'pixel.png' }, alt: 'Old' },
      )
      return { pages: { ticket } }
    })
    await open('ticket')
    const peer = async (id, patch = () => {}) => receive(({ pages: { ticket } }) => {
      ticket.blocks.unshift({ id, type: 'text', html: id })
      patch(ticket)
      return { pages: { ticket } }
    }, doc => doc?.pages?.ticket?.blocks[0].id === id)
    const block = (record, id) => record.blocks.find(b => b.id === id)
    const tools = async () => {
      await page.locator('button[aria-label="工作区工具"]').first().click()
      await page.locator('#pop .item').filter({ hasText: 'AI 工具与 Markdown' }).first().click()
      await page.locator('#dialog .item').filter({ hasText: '将 Markdown 追加到本页' }).first().click()
    }
    const imageField = async label => {
      await page.locator('[data-bid=image] .media-figure').hover()
      await page.locator('[data-bid=image] .media-tools button').last().click()
      await page.locator('#pop .item').filter({ hasText: label }).first().click()
    }
    const field = page.locator('#dialog .modal input:visible').first()
    const draft = page.locator('#dialog .modal textarea:visible').first()
    await tools()
    await draft.fill('## New heading')
    await peer('peer1')
    const appended = await save(() => draft.press('Control+Enter'))
    assert.equal(appended.pages.ticket.blocks[0].id, 'peer1')
    assert.equal(appended.pages.ticket.blocks.at(-1).html, 'New heading')
    if (await page.locator('#dialog .modal').count()) await page.keyboard.press('Escape')
    await imageField('替代文字')
    await field.fill('My alt')
    await peer('peer2')
    const alt = await save(() => field.press('Enter'))
    assert.equal(block(alt.pages.ticket, 'image').alt, 'My alt')
    await imageField('添加链接')
    await field.fill('example.org/kept')
    await peer('peer3')
    const linked = await save(() => field.press('Enter'))
    assert.equal(block(linked.pages.ticket, 'image').href, 'https://example.org/kept')
    await page.locator('[data-bid=site] a.bookmark').click({ button: 'right' })
    await field.fill('My title')
    await peer('peer4', ticket => { block(ticket, 'site').name = 'Their title' })
    await field.press('Enter')
    await page.locator('#toast').getByText(/输入内容仍在此处/).waitFor()
    assert.equal(await field.inputValue(), 'My title')
    assert.equal(block((await read()).pages.ticket, 'site').name, 'Their title')
    await page.keyboard.press('Escape')
    await imageField('替代文字')
    await field.fill('Draft for old image')
    await peer('peer5', ticket => { ticket.blocks = ticket.blocks.filter(b => b.id !== 'image') })
    await field.press('Enter')
    assert.equal(await field.inputValue(), 'Draft for old image')
    assert.ok(!block((await read()).pages.ticket, 'image'))
    await page.keyboard.press('Escape')
    await tools()
    await draft.fill('Do not lose this text')
    await peer('peer6', ticket => { ticket.locked = true })
    await draft.press('Control+Enter')
    assert.equal(await draft.inputValue(), 'Do not lose this text')
    const latest = (await read()).pages.ticket
    assert.equal(latest.blocks[0].id, 'peer6')
    assert.equal(latest.blocks.at(-1).html, 'New heading')
  })
})

test('property controls edit fresh columns after peer rows and refuse a changed setting or rollup source', async () => {
  await run(async ({ page, open, update, receive, read, save }) => {
    const col = (doc, id) => doc.dbs.source.columns.find(c => c.id === id)
    await update(doc => {
      col(doc, 'memo').type = 'number'
      doc.dbs.source.columns.push(
        { id: 'date', type: 'date', name: 'Date', options: [] },
        { id: 'roll', type: 'rollup', name: 'Totals', options: [] },
      )
      return { dbs: { source: doc.dbs.source } }
    })
    await open('host')
    const openProperty = async id => {
      await page.locator('.head-cell[data-col="' + id + '"] .head-name').first().click()
      await page.locator('#pop .item').filter({ hasText: '编辑属性' }).first().click()
      await page.locator('#pop input[aria-label="属性名称"]').waitFor()
    }
    const choose = async (name, value) => {
      await page.locator('#pop button.picker[aria-label="' + name + '"]').first().click()
      await page.locator('[role=option]').filter({ hasText: value }).first().click()
    }
    const peer = (id, patch = () => {}) => receive(doc => {
      const db = doc.dbs.source
      db.order.push(id)
      db.seq++
      patch(doc)
      return { pages: { [id]: { ...doc.pages.ticket, id, title: id, num: db.seq } }, dbs: { source: db } }
    }, doc => doc?.dbs?.source?.order.includes(id))
    await openProperty('memo')
    await peer('row1')
    const format = await save(() => choose('数字格式', '¥ CNY'))
    assert.equal(col(format, 'memo').format, 'CNY')
    assert.ok(format.dbs.source.order.includes('row1'))
    const style = await save(() => choose('显示为', '进度条'))
    assert.equal(col(style, 'memo').style, 'bar')
    const maximum = page.locator('#pop input[type=number]')
    await maximum.waitFor()
    await peer('row2')
    await maximum.fill('240')
    const max = await save(() => maximum.press('Tab'))
    assert.equal(col(max, 'memo').max, 240)
    assert.equal(col(max, 'memo').format, 'CNY')
    await page.keyboard.press('Escape')
    await openProperty('date')
    await peer('row3')
    const date = await save(() => choose('日期格式', 'YYYY-MM-DD'))
    assert.equal(col(date, 'date').dateFormat, 'short')
    await page.keyboard.press('Escape')
    await openProperty('roll')
    await peer('row4')
    const roll = await save(() => choose('关联', 'Project'))
    assert.equal(col(roll, 'roll').rel, 'project')
    const input = page.locator('#pop button.picker[aria-label="目标属性"]')
    await input.waitFor()
    await peer('row5')
    const prop = await save(() => choose('目标属性', 'Title'))
    assert.equal(col(prop, 'roll').prop, 'title')
    await page.keyboard.press('Escape')
    await openProperty('date')
    await peer('row6', doc => { col(doc, 'date').dateFormat = 'relative' })
    const commits = []
    page.on('request', r => {
      if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit') commits.push(r.method())
    })
    const stale = page.locator('#toast').getByText(/属性或权限已变化/)
    await choose('日期格式', '完整日期')
    await stale.waitFor()
    assert.equal(col(await read(), 'date').dateFormat, 'relative')
    await page.keyboard.press('Escape')
    await openProperty('roll')
    await peer('row7', doc => { col(doc, 'project').target = 'source' })
    await choose('计算方式', /不为空|非空|原始值|显示原始/)
    await stale.waitFor()
    const latest = await read()
    assert.equal(col(latest, 'roll').aggregation, 'count')
    assert.equal(col(latest, 'project').target, 'source')
    assert.deepEqual(commits, [])
  })
})

test('widget settings survive a peer insertion but keep the draft when the same widget changes', async () => {
  await run(async ({ page, open, receive, update, read, save }) => {
    await update(({ pages: { ticket } }) => {
      ticket.blocks.push({ id: 'clock', type: 'widget', kind: 'clock', tone: 'cream', caption: 'Clock' })
      return { pages: { ticket } }
    })
    await open('ticket')
    const clock = doc => doc.pages.ticket.blocks.find(b => b.id === 'clock')
    const edit = async value => {
      await page.locator('[data-bid=clock]').hover()
      await page.locator('[data-bid=clock] [aria-label="小组件设置"]').click()
      await caption.fill(value)
    }
    const caption = page.locator('#dialog .widget-form input[maxlength="160"]')
    const apply = page.locator('#dialog .widget-form .primary')
    await edit('New caption')
    await receive(doc => {
      doc.pages.ticket.blocks.unshift({ id: 'first', type: 'text', html: 'Another paragraph' })
      return { pages: { ticket: doc.pages.ticket } }
    }, doc => doc?.pages?.ticket?.blocks[0].id === 'first')
    const current = await save(() => apply.click())
    assert.equal(clock(current).caption, 'New caption')
    assert.equal(current.pages.ticket.blocks[0].id, 'first')
    await edit('Local draft')
    await receive(doc => {
      clock(doc).caption = 'Peer caption'
      return { pages: { ticket: doc.pages.ticket } }
    }, doc => doc?.pages?.ticket && clock(doc)?.caption === 'Peer caption')
    await apply.click()
    await page.locator('#toast').getByText(/小组件或权限已变化/).waitFor()
    assert.equal(await caption.inputValue(), 'Local draft')
    assert.equal(clock(await read()).caption, 'Peer caption')
  })
})

test('database description keeps its caret and reversed selection across peer row additions', async () => {
  await run(async ({ page, open, save, receive, update, grant, read }) => {
    await update(({ pages: { host }, dbs: { source } }) => {
      host.database = true
      host.full = true
      source.description = '开头🌱中间结尾'
      return { pages: { host }, dbs: { source } }
    })
    await grant('host', 5)
    await open('host')
    const description = page.locator('#scroll .db-description')
    const range = async (anchor, focus) => description.evaluate((el, [a, f]) => {
      el.focus()
      getSelection().setBaseAndExtent(el.firstChild, a, el.firstChild, f)
    }, [anchor, focus])
    const add = async id => {
      await receive(({ dbs: { source } }) => {
        source.order.push(id)
        const row = { id, title: id, db: source.id, parent: 'host', num: ++source.seq, props: {}, blocks: [], created: 1, updated: 1 }
        return { pages: { [id]: row }, dbs: { source } }
      }, doc => doc?.pages?.[id]?.id === id)
      await page.locator('.db-row[data-row="' + id + '"]').waitFor()
    }
    await range(4, 4)
    const first = await save(() => page.keyboard.insertText('甲'))
    assert.equal(first.dbs.source.description, '开头🌱甲中间结尾')
    await add('added1')
    assert.ok(await description.evaluate(el => document.activeElement === el), 'description lost focus')
    const second = await save(() => page.keyboard.insertText('乙'))
    assert.equal(second.dbs.source.description, '开头🌱甲乙中间结尾')
    await range(8, 6)
    await add('added2')
    assert.deepEqual(await description.evaluate(el => {
      const s = getSelection()
      return [el === document.activeElement, s.toString(), s.anchorOffset, s.focusOffset]
    }), [true, '中间', 8, 6])
    const third = await save(() => page.keyboard.insertText('正文'))
    assert.equal(third.dbs.source.description, '开头🌱甲乙正文结尾')
    await page.keyboard.press('ControlOrMeta+a')
    await save(() => page.keyboard.press('Backspace'))
    await add('added3')
    assert.ok(await page.evaluate(() => document.activeElement.matches('.db-description')), 'empty description lost focus')
    const replaced = await save(() => page.keyboard.insertText('重写说明'))
    assert.equal(replaced.dbs.source.description, '重写说明')
    await receive(({ dbs: { source } }) => {
      source.locked = true
      return { dbs: { source } }
    }, doc => doc?.dbs?.source?.locked)
    assert.equal(await description.evaluate(el => el.isContentEditable), false)
    assert.equal(await description.evaluate(el => document.activeElement === el), false)
    await page.keyboard.insertText('不应写入')
    const doc = await read()
    assert.equal(doc.dbs.source.description, '重写说明')
    assert.equal(doc.pages.host.title, first.pages.host.title)
  })
})

test('people formulas read the live directory while preserving the stored member IDs', async () => {
  await run(async ({ owner, update, page, cell, open, read }) => {
    const { people } = await owner('sync')
    const writer = people.find(p => p.name === 'Writer')
    await update(({ dbs: { source }, pages: { ticket } }) => {
      source.columns = [source.columns[0], source.columns.find(c => c.id === 'staff'),
        { id: 'display', name: 'Display', type: 'formula', width: 190, options: [],
          formula: 'prop("Staff").map(current.name()).join(", ")' },
        { id: 'address', name: 'Address', type: 'formula', width: 190, options: [],
          formula: 'if(empty(prop("Staff").first().email()), "未提供", "有邮箱")' }]
      ticket.props = { staff: [writer.id] }
      return { pages: { ticket }, dbs: { source } }
    })
    await open('host')
    assert.equal(await cell('display').innerText(), 'Writer')
    assert.equal(await cell('address').innerText(), '未提供')
    assert.deepEqual((await read()).pages.ticket.props.staff, [writer.id])
    await page.reload()
    await waitForEditor(page, 'host')
    assert.equal(await cell('display').innerText(), 'Writer')
  })
})
