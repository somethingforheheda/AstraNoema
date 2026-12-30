import { changedPages } from './changed-pages.mjs'
// Block editing, permissions and persistence on a fresh workspace.
// 1. Reminder quick preset ("1 小时后"), automatic refresh into sidebar agenda, and cancel/archive persistence
// 2. Relation picker destination creation permission (canCreateInDest) and multi-row bulk relation edit safety
// 3. Multi-block selection turn-into (toolbar + keyboard shortcut) and multi-block move with subtree preservation
// 4. Turn-into-page (child page creation + nested block migration) and inline data-ref mentions/backlinks
// 5. Three-column layout creation (/columns3 -> .columns.columns-3) and reload persistence
import assert from 'node:assert/strict'
import './neon.mjs'
import './toggle-branches.mjs'
import './long-doc-local-edits.mjs'
import './slash-and-bulk-local-edits.mjs'
import './formatting-code-export-board.mjs'
import './table-and-media-local-edits.mjs'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, waitForReadback, withWorkspace } from './browser.mjs'

function makeApi(baseUrl, headers) {
  return async function api(action, fields = {}, expectStatus = 200) {
    const res = await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, ...fields }),
    })
    assert.equal(res.status, expectStatus, `${action} returned ${res.status}`)
    return res.json()
  }
}

async function commitDelta(api, delta, label = 'seed') {
  const st = await api('sync')
  const versions = { pages: {}, dbs: {} }
  for (const id of Object.keys(delta.pages || {})) {
    if (st.versions?.pages?.[id] != null) versions.pages[id] = st.versions.pages[id]
  }
  for (const id of Object.keys(delta.dbs || {})) {
    if (st.versions?.dbs?.[id] != null) versions.dbs[id] = st.versions.dbs[id]
  }
  return api('commit', {
    since: st.rev,
    access: st.access,
    versions,
    delta,
    request: randomUUID(),
    label,
  })
}

async function joinMember(baseUrl, ownerApi, username, name) {
  const { code } = await ownerApi('invite', { kind: 'member' })
  const headers = { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Boundless': '1' }
  const res = await fetch(baseUrl + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'join',
      username,
      name,
      password: randomUUID(),
      invite: code,
    }),
  })
  assert.equal(res.status, 200, 'member join failed')
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  const authed = { ...headers, Cookie: cookie }
  const memberApi = makeApi(baseUrl, authed)
  const sync = await memberApi('sync')
  return { id: sync.user.id, cookie, api: memberApi }
}

function waitTeamAction(page, baseUrl, action, predicate) {
  return page.waitForResponse(
    (r) => {
      if (r.url() !== baseUrl + '/api/team' || !r.ok()) return false
      const body = r.request().postDataJSON()
      if (body?.action !== action) return false
      return predicate ? predicate(body) : true
    },
    { timeout: 15000 },
  )
}

test('Moving past a boundary, deleting after a divider and selecting multiline text keep keyboard control', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = makeApi(base, authenticated)
    const blocks = [
      { id: 'first', type: 'text', html: 'First' },
      { id: 'line', type: 'divider', html: '' },
      { id: 'empty', type: 'text', html: '' },
      { id: 'last', type: 'text', html: '<strong>One</strong><br>Two' },
    ]
    const page = { id: 'keys', title: 'Keys', parent: null, blocks, props: {}, created: Date.now(), updated: Date.now() }
    await commitDelta(api, { pages: { keys: page } })
    const p = await openPage(browser, base, cookie)
    await p.goto(base + '/#/keys')
    await waitForEditor(p, 'keys')
    const rich = id => p.locator('#scroll [data-bid="' + id + '"] .rich')
    await rich('first').click()
    await p.keyboard.press('ControlOrMeta+Shift+ArrowUp')
    assert.ok(await rich('first').evaluate(el => document.activeElement === el))
    await rich('empty').click()
    await p.keyboard.press('Backspace')
    await p.keyboard.type('!')
    assert.equal(await rich('first').textContent(), 'First!')
    await rich('last').click()
    await p.keyboard.press('ControlOrMeta+Shift+ArrowDown')
    assert.ok(await rich('last').evaluate(el => document.activeElement === el))
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.press('ControlOrMeta+a')
    assert.equal(await p.locator('#scroll .block.block-picked').count(), 3)
  })
})

test('Rich suffixes survive pasting a fenced block, divider or Markdown table', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = makeApi(base, authenticated)
    const cases = [
      ['code', '~~~js\nlet a = 2\n~~~', '<strong>右边</strong>'],
      ['divider', 'section\n---', '&amp; &lt;literal&gt;'],
      ['table', '| A | B |\n| --- | --- |\n| x | y |', '<em>尾部 &amp; 文本</em>'],
    ]
    const blocks = cases.map(([id, , suffix]) => ({id, type:'text', html:'左边' + suffix}))
    const page = {id:'paste', title:'Paste', parent:null, blocks, props:{}, created:Date.now(), updated:Date.now()}
    await commitDelta(api, {pages:{paste:page},dbs:{}})
    const p = await openPage(browser, base, cookie)
    try {
      await p.goto(base + '/#/paste')
      await waitForEditor(p, 'paste')
      for (const [id, data] of cases) {
        const editor = p.locator('#scroll [data-bid="' + id + '"] .rich').first()
        const saving = waitTeamAction(p, base, 'commit')
        await editor.evaluate((node, text) => {
          node.focus()
          getSelection().collapse(node.firstChild, 2)
          const clipboardData = new DataTransfer()
          clipboardData.setData('text/plain', text)
          node.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData}))
        }, data)
        await saving
      }
      const after = (await api('sync')).doc.pages.paste.blocks
      await p.reload()
      await waitForEditor(p, 'paste')
      const suffixes = cases.map(([type]) => after[after.findIndex(b => b.type === type)+1])
      assert.deepEqual(suffixes.map(b => b.html), cases.map(c => c[2]))
      for (const b of suffixes) {
        const el = p.locator('#scroll [data-bid="' + b.id + '"] .rich')
        assert.equal(await el.innerHTML(), b.html)
      }
    } finally {
      await p.context().close()
    }
  })
})

test('TXT files keep literal markup and blank lines when imported beside Markdown', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = makeApi(base, authenticated)
    const initial = await api('sync')
    const p = await openPage(browser, base, cookie)
    try {
      await p.goto(base + '/')
      await waitForEditor(p)
      await p.locator('#sidebar [aria-label="工作区工具"]').click()
      await p.locator('#pop button').filter({hasText:'导入'}).first().click()
      const [chooser] = await Promise.all([
        p.waitForEvent('filechooser'),
        p.locator('#dialog button').filter({hasText:'Markdown 或纯文本'}).click(),
      ])
      const lines = ['# Original', '', '  - **留住星号**', '[ ] 待办', '    indent', 'a & b <c>', '~~~', 'const n = 1', '~~~', '']
      const saving = waitTeamAction(p, base, 'commit')
      await chooser.setFiles([
        {name:'Literal.TXT',mimeType:'text/plain',buffer:Buffer.from('\uFEFF'+lines.join('\r\n'))},
        {name:'Format.md',mimeType:'text/markdown',buffer:Buffer.from('# Formatted\n\n- **List**')},
      ])
      await saving
      const added = Object.values((await api('sync')).doc.pages).filter(v => !initial.doc.pages[v.id])
      assert.equal(added.length, 2)
      const md = added.find(page => page.title === 'Formatted')
      assert.equal(md.blocks[0].type, 'bullet')
      assert.equal(md.blocks[0].html, '<strong>List</strong>')
      const txt = added.find(page => page.id !== md.id)
      assert.deepEqual([txt.title,txt.blocks.map(b => b.type)], ['Literal',lines.map(()=>'text')])
      await p.goto(base + '/#/' + txt.id)
      await p.reload()
      await waitForEditor(p, txt.id)
      assert.deepEqual(await p.locator('#scroll .block.b-text .rich').allTextContents(), lines)
    } finally {
      await p.context().close()
    }
  })
})

test('Dropping at a nested block edge keeps the whole branch collapsible', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = makeApi(base, authenticated)
    const blocks = [
      {id:'parent',type:'toggle',html:'Group'},
      {id:'child',type:'text',depth:1,html:'First'},
      {id:'sibling',type:'text',depth:1,html:'Second'},
      {id:'outside',type:'text',html:'Move'},
      {id:'tail',type:'text',html:'End'},
    ]
    const nested = {id:'nested',parent:null,title:'Nested',blocks,props:{},created:Date.now(),updated:Date.now()}
    await commitDelta(api, {pages:{nested},dbs:{}})
    const p = await openPage(browser, base, cookie)
    try {
      await p.goto(base + '/#/nested')
      await waitForEditor(p, 'nested')
      const row = id => p.locator('#scroll .block[data-bid="'+id+'"]')
      const dragToEdge = async (src, dst) => {
        const box = await row(dst).boundingBox()
        const saved = waitTeamAction(p, base, 'commit')
        await row(src).hover()
        await row(src).locator('.grip').dragTo(row(dst), {
          targetPosition:{x:box.width-6,y:box.height-5}, timeout:4500,
        })
        await saved
      }
      await dragToEdge('outside','child')
      const saved = waitTeamAction(p, base, 'commit')
      await row('parent').locator('.toggle-marker').click()
      await saved
      await p.reload()
      await waitForEditor(p, 'nested')
      const closed = (await api('sync')).doc.pages.nested.blocks
      assert.equal(closed[0].closed,true)
      assert.deepEqual(closed.map(b => [b.id,b.depth||0,!!b.columns]), [
        ['parent',0,false],['child',1,false],['outside',1,false],['sibling',1,false],['tail',0,false],
      ])
      assert.deepEqual(await p.locator('#scroll .block[data-bid]:visible').evaluateAll(nodes=>nodes.map(n=>n.dataset.bid)),['parent','tail'])
      await dragToEdge('tail','parent')
      const cols = (await api('sync')).doc.pages.nested.blocks
      assert.ok(cols[0].columns && cols.every(b=>b.columns===cols[0].columns))
      assert.notEqual(cols[0].side,cols.at(-1).side)
    } finally {
      await p.context().close()
    }
  })
})

test('Copying a new inline database while its first save is queued keeps a linked view', async () => {
  await withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const api = makeApi(base, authenticated)
    const blocks = ['start','early','late','unrelated'].map(id=>({id,type:'text',html:''}))
    const host = {id:'host',title:'Host',parent:null,blocks,props:{},created:Date.now(),updated:Date.now()}
    await commitDelta(api, {pages:{host},dbs:{}})
    const p = await openPage(browser, base, cookie)
    try {
      await p.goto(base + '/#/host')
      await waitForEditor(p, 'host')
      await p.waitForFunction(() => !!navigator.serviceWorker.controller)
      // The media service worker can hide both the route and page request
      // events. Hold the first actual database commit before fetch, then
      // observe successful responses from the real server in this document.
      await p.evaluate(() => {
        const send = window.fetch, waiting = Promise.withResolvers()
        const test = window.inlineSave = {release:waiting.resolve, queued:false, receipts:[]}
        window.fetch = async function(url, init) {
          if (!String(url).endsWith('/api/team') || typeof init?.body !== 'string')
            return send.call(window,url,init)
          const body = JSON.parse(init.body)
          if (body.action !== 'commit') return send.call(window,url,init)
          if (!test.queued && Object.keys(body.delta?.dbs || {}).length) {
            test.queued = true
            await waiting.promise
          }
          const response = await send.call(window,url,init)
          if (test.queued) test.receipts.push({status:response.status,body})
          return response
        }
      })
      let index = 0
      const receipt = async () => {
        const record = await p.waitForFunction(i => window.inlineSave.receipts[i],index++,{timeout:15000})
        const {status,body} = await record.jsonValue()
        assert.equal(status,200)
        return body
      }
      const row = id => p.locator('#scroll .block[data-bid="'+id+'"]')
      await row('start').locator('.rich').click()
      await Promise.all([
        p.waitForFunction(() => window.inlineSave.queued,undefined,{timeout:10000}),
        (async () => {
          await row('start').locator('.rich').fill('/database')
          await p.locator('#pop .slash-item.current[data-command="database"]').waitFor({ timeout: 5000 })
          await p.keyboard.press('Enter')
        })(),
      ])
      await row('start').locator('.db-canvas').waitFor()
      await row('start').locator('.db-title:focus').waitFor({ timeout: 5000 })
      await row('start').locator('.db-title').hover()
      await row('start').locator('.grip').click({modifiers:['Shift']})
      const clip = await p.evaluate(() => {
        const clipboardData = new DataTransfer()
        document.body.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData}))
        return Object.fromEntries([...clipboardData.types].map(k=>[k,clipboardData.getData(k)]))
      })
      const paste = async (id, contents=clip) => {
        const el = row(id).locator('.rich')
        await el.click()
        await el.evaluate((node, items)=>{
          const clipboardData = new DataTransfer()
          for(const [k,v] of Object.entries(items))clipboardData.setData(k,v)
          node.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}))
        },contents)
      }
      await paste('early')
      assert.equal(Object.keys((await api('sync')).doc.dbs).length,0,'creation was not held')
      await p.evaluate(() => window.inlineSave.release())
      assert.equal(Object.keys((await receipt()).delta.dbs).length,1)
      assert.ok(changedPages(await receipt())?.host?.blocks?.some(v=>v.type==='database'&&v.linked))
      await paste('late')
      await receipt()
      const mime = 'application/x-boundless-blocks'
      const foreign = {...JSON.parse(clip[mime]),workspace:'elsewhere'}
      await paste('unrelated',{...clip,[mime]:JSON.stringify(foreign)})
      await receipt()
      const stored = (await api('sync')).doc.pages.host.blocks
      assert.equal(stored.at(-1).type,'text')
      assert.ok(!stored.at(-1).db)
      const result = stored.slice(0,-1).filter(b=>b.type==='database'||b.html)
      await p.reload()
      await waitForEditor(p,'host')
      assert.deepEqual(result.map(b=>[b.type,b.db,!!b.linked]),[
        ['database',result[0].db,false],['database',result[0].db,true],['database',result[0].db,true],
      ])
      assert.equal(new Set(result.map(b=>b.views[0].id)).size,3)
      assert.equal(await p.locator('#scroll .block.b-database').count(),3)
    } finally {
      await p.evaluate(() => window.inlineSave?.release()).catch(()=>{})
      await p.context().close()
    }
  })
})

async function marqueeSelectBlocks(page, firstBid, lastBid) {
  const firstEl = page.locator(`#scroll .block[data-bid="${firstBid}"]`).first()
  const lastEl = page.locator(`#scroll .block[data-bid="${lastBid}"]`).first()
  await firstEl.waitFor({ state: 'visible' })
  await lastEl.waitFor({ state: 'visible' })
  const r1 = await firstEl.boundingBox()
  const r2 = await lastEl.boundingBox()
  assert.ok(r1 && r2, 'blocks must have visible bounding boxes')
  const startX = r1.x + Math.min(24, r1.width * 0.2)
  const startY = r1.y + r1.height * 0.5
  const endX = r2.x + Math.min(180, Math.max(40, r2.width * 0.4))
  const endY = r2.y + r2.height * 0.5
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 4, startY + 8, { steps: 3 })
  await page.mouse.move(endX, endY, { steps: 12 })
  await page.mouse.up()
  await page.locator('.block-toolbar').waitFor({ state: 'visible', timeout: 10000 })
}

async function openCleanPage(browser, baseUrl, cookie, pageErrors) {
  const page = await openPage(browser, baseUrl, cookie)
  page.on('pageerror', (err) => pageErrors.push(err.message))
  return page
}

const mkPage = (id, title, blocks, extra = {}) => ({
  id,
  parent: null,
  title,
  created: Date.now(),
  updated: Date.now(),
  icon: '',
  blocks,
  props: {},
  ...extra,
})

const mkTableView = (id) => ({
  id,
  name: '表格',
  layout: 'table',
  filters: [],
  sorts: [],
  hidden: [],
  widths: {},
  wrap: {},
  calc: {},
})

test('Block workflows and persisted page structure', async (t) => {
  await withWorkspace(async (baseUrl, browser) => {
    const { cookie: ownerCookie, authenticated: ownerAuth } = await newOwner(baseUrl)
    const ownerApi = makeApi(baseUrl, ownerAuth)
    const pageErrors = []

    await t.test(
      'reminders: "1 小时后" preset sets +1h due time, auto-refreshes sidebar agenda, and agenda cancel archives persistently',
      async () => {
        const pid = 'w5_remind_page'
        await commitDelta(ownerApi, {
          pages: {
            [pid]: mkPage(pid, 'Wave5 提醒测试页', [{ id: 'w5_rem_b0', type: 'text', html: '提醒正文' }]),
          },
        })

        const page = await openCleanPage(browser, baseUrl, ownerCookie, pageErrors)
        try {
          await page.goto(`${baseUrl}/#/${pid}`)
          await waitForEditor(page, pid)

          // Switch sidebar to "日程" tab
          await page.locator('#sidebar .bl-nav-tab[aria-label="日程"]').click()
          const upcoming = page.locator('#sidebar [data-section="upcoming"]')
          await upcoming.waitFor({ state: 'visible' })
          assert.equal(await upcoming.locator('.bl-agenda-item').count(), 0)

          // Open reminder modal via agenda shortcut "添加提醒"
          await page.locator('#sidebar .bl-shortcut button', { hasText: '添加提醒' }).click()
          const modal = page.locator('#dialog .modal')
          await modal.waitFor({ state: 'visible' })

          const dueInput = modal.locator('input[type="datetime-local"]')
          const oneHourBtn = modal.locator('button', { hasText: '1 小时后' })
          const tomorrowBtn = modal.locator('button', { hasText: '明天 9:00' })
          await oneHourBtn.waitFor({ state: 'visible' })

          // Change preset away first, then click "1 小时后" to prove the preset button itself updates the schedule
          await tomorrowBtn.click()
          const tomorrowVal = await dueInput.inputValue()
          const beforeClickMs = Date.now()
          await oneHourBtn.click()
          const oneHourVal = await dueInput.inputValue()
          assert.notEqual(oneHourVal, tomorrowVal, '"1 小时后" preset must update datetime input')
          const parsedDueMs = new Date(oneHourVal).getTime()
          assert.ok(
            Math.abs(parsedDueMs - (beforeClickMs + 3600000)) < 120000,
            `expected ~1h ahead, got ${oneHourVal}`,
          )

          const reminderText = '一小时后评审架构方案'
          await modal.locator('textarea').fill(reminderText)

          // Submit reminder and verify BOTH reminder write and automatic feed refresh happen
          const [remRes, feedRes] = await Promise.all([
            waitTeamAction(page, baseUrl, 'reminder'),
            waitTeamAction(page, baseUrl, 'feed'),
            modal.locator('button', { hasText: '设置提醒' }).click(),
          ])
          assert.equal(remRes.status(), 200)
          assert.equal(feedRes.status(), 200)
          await modal.waitFor({ state: 'hidden' })

          // Immediate UI refresh without page reload
          const agendaItem = upcoming.locator('.bl-agenda-item', { hasText: reminderText })
          await agendaItem.waitFor({ state: 'visible', timeout: 10000 })
          assert.equal(await agendaItem.locator('.bl-agenda-cancel').count(), 1)

          // Verify server persistence
          const feedAfterSet = await ownerApi('feed')
          const saved = (feedAfterSet.upcoming || []).find(
            (u) => u.pid === pid && u.msg === reminderText,
          )
          assert.ok(saved && saved.id, 'reminder must persist in server feed.upcoming')
          assert.ok(
            saved.due > beforeClickMs + 50 * 60_000 && saved.due < beforeClickMs + 70 * 60_000,
            `persisted due time must be ~1h ahead, got ${saved.due - beforeClickMs}ms`,
          )

          // Survives full reload
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, pid)
          const reloadedItem = page.locator('#sidebar [data-section="upcoming"] .bl-agenda-item', {
            hasText: reminderText,
          })
          await reloadedItem.waitFor({ state: 'visible', timeout: 10000 })

          // Click agenda cancel button -> must send inbox { id, archive: true } and auto-refresh
          await reloadedItem.hover()
          let cancelPayload = null
          const cancelResPromise = page.waitForResponse((r) => {
            if (r.url() !== baseUrl + '/api/team') return false
            const body = r.request().postDataJSON()
            if (body?.action === 'inbox') {
              cancelPayload = body
              return true
            }
            return false
          })
          const refreshAfterCancelPromise = waitTeamAction(page, baseUrl, 'feed')
          await reloadedItem.locator('.bl-agenda-cancel').click()
          const [cancelRes, feedAfterCancelRes] = await Promise.all([
            cancelResPromise,
            refreshAfterCancelPromise,
          ])
          assert.equal(cancelRes.status(), 200)
          assert.equal(feedAfterCancelRes.status(), 200)
          assert.equal(cancelPayload?.id, saved.id)
          assert.equal(cancelPayload?.archive, true)

          // Immediately removed from sidebar agenda without reload
          await reloadedItem.waitFor({ state: 'detached', timeout: 10000 })

          // Server feed & full reload confirm persisted cancellation
          const feedFinal = await ownerApi('feed')
          assert.ok(
            !(feedFinal.upcoming || []).some((u) => u.id === saved.id),
            'cancelled reminder must be removed from server feed.upcoming',
          )
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, pid)
          assert.equal(
            await page
              .locator('#sidebar [data-section="upcoming"] .bl-agenda-item', {
                hasText: reminderText,
              })
              .count(),
            0,
          )
        } finally {
          await page.context().close()
        }
      },
    )

    await t.test(
      'relations: picker respects canCreateInDest (role & db lock) and bulk edit preserves each row existing links on link, create-and-link, and unlink',
      async () => {
        const destDbId = 'w5_dest_db'
        const destHostId = 'w5_dest_host'
        const srcDbId = 'w5_src_db'
        const srcHostId = 'w5_src_host'
        const t1 = 'w5_t1'
        const t2 = 'w5_t2'
        const t3 = 'w5_t3'
        const r1 = 'w5_r1'
        const r2 = 'w5_r2'
        const r3 = 'w5_r3'
        const relColId = 'w5_rel_col'

        const mkRow = (id, parent, db, num, title, props = {}) =>
          mkPage(id, title, [{ id: `${id}_b`, type: 'text', html: '' }], { parent, db, num, props })

        await commitDelta(ownerApi, {
          dbs: {
            [destDbId]: {
              id: destDbId,
              page: destHostId,
              title: '目标项目库',
              columns: [{ id: 'title', name: '项目名称', type: 'title', width: 200, options: [] }],
              order: [t1, t2, t3],
              templates: [],
              seq: 3,
            },
            [srcDbId]: {
              id: srcDbId,
              page: srcHostId,
              title: '任务总表',
              columns: [
                { id: 'title', name: '任务名称', type: 'title', width: 180, options: [] },
                { id: relColId, name: '关联项目', type: 'relation', target: destDbId, width: 260, options: [] },
              ],
              order: [r1, r2, r3],
              templates: [],
              seq: 3,
            },
          },
          pages: {
            [destHostId]: mkPage(
              destHostId,
              '目标项目库',
              [{ id: 'w5_dest_blk', type: 'database', db: destDbId, views: [mkTableView('w5_dest_v1')] }],
              { database: true },
            ),
            [t1]: mkRow(t1, destHostId, destDbId, 1, '项目 Alpha'),
            [t2]: mkRow(t2, destHostId, destDbId, 2, '项目 Beta'),
            [t3]: mkRow(t3, destHostId, destDbId, 3, '项目 Gamma'),
            [srcHostId]: mkPage(
              srcHostId,
              '任务总表',
              [{ id: 'w5_src_blk', type: 'database', db: srcDbId, views: [mkTableView('w5_src_v1')] }],
              { database: true },
            ),
            [r1]: mkRow(r1, srcHostId, srcDbId, 1, '任务一', { [relColId]: [t1] }),
            [r2]: mkRow(r2, srcHostId, srcDbId, 2, '任务二', { [relColId]: [t2] }),
            [r3]: mkRow(r3, srcHostId, srcDbId, 3, '任务三', {}),
          },
        })

        // Member with edit permission (role=4) on source DB, read-only (role=1 < 3) on destination DB
        const member = await joinMember(baseUrl, ownerApi, 'w5_rel_member', 'Rel Member')
        await ownerApi('grant', { page: srcHostId, target: member.id, role: 4 })
        await ownerApi('grant', { page: destHostId, target: member.id, role: 1 })

        // Part A: Read-only member on dest DB cannot see "新建 <term>" in relation picker
        const memberPage = await openCleanPage(browser, baseUrl, member.cookie, pageErrors)
        try {
          await memberPage.goto(`${baseUrl}/#/${srcHostId}`)
          await waitForEditor(memberPage, srcHostId)
          const r1RelCell = memberPage.locator(`.db-row[data-row="${r1}"] .db-cell[data-col="${relColId}"]`)
          await r1RelCell.waitFor({ state: 'visible' })
          await r1RelCell.click()
          const pop = memberPage.locator('#pop > .popover')
          await pop.waitFor({ state: 'visible' })
          // Can still read existing destination records
          await pop.locator('.item', { hasText: '项目 Gamma' }).waitFor({ state: 'visible' })
          // Typing a brand-new record name must NOT expose "新建 ..." because dbRoles[destDbId] < 3
          await pop.locator('input').fill('成员越权新建项')
          await pop.locator('.item', { hasText: '项目 Gamma' }).waitFor({state: 'hidden'})
          assert.equal(
            await pop.locator('.item', { hasText: '新建 成员越权新建项' }).count(),
            0,
            'read-only dest DB member must not be offered Create in relation picker',
          )
        } finally {
          await memberPage.context().close()
        }

        // Part B: Owner when dest DB itself is locked (dest.locked = true) also cannot create in dest
        const stBeforeLock = await ownerApi('sync')
        await commitDelta(
          ownerApi,
          { dbs: { [destDbId]: { ...stBeforeLock.doc.dbs[destDbId], locked: true } } },
          'lock-dest-db',
        )

        const page = await openCleanPage(browser, baseUrl, ownerCookie, pageErrors)
        try {
          await page.goto(`${baseUrl}/#/${srcHostId}`)
          await waitForEditor(page, srcHostId)
          const r1Cell = page.locator(`.db-row[data-row="${r1}"] .db-cell[data-col="${relColId}"]`)
          await r1Cell.waitFor({ state: 'visible' })
          await r1Cell.click()
          const pop = page.locator('#pop > .popover')
          await pop.waitFor({ state: 'visible' })
          await pop.locator('input').fill('锁库禁止新建')
          await pop.locator('.item', { hasText: '项目 Gamma' }).waitFor({state: 'hidden'})
          assert.equal(
            await pop.locator('.item', { hasText: '新建 锁库禁止新建' }).count(),
            0,
            'locked destination DB must hide Create option even for owner',
          )
          await page.keyboard.press('Escape')

          // Unlock destination DB, then lock destination host page (dest.locked=false, pages[dest.page].locked=true)
          const stLocked = await ownerApi('sync')
          await commitDelta(
            ownerApi,
            {
              dbs: { [destDbId]: { ...stLocked.doc.dbs[destDbId], locked: false } },
              pages: { [destHostId]: { ...stLocked.doc.pages[destHostId], locked: true } },
            },
            'lock-dest-page',
          )
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, srcHostId)
          await page.locator(`.db-row[data-row="${r1}"] .db-cell[data-col="${relColId}"]`).click()
          const hostLockedPop = page.locator('#pop > .popover')
          await hostLockedPop.waitFor({ state: 'visible' })
          await hostLockedPop.locator('input').fill('锁页禁止新建')
          await hostLockedPop.locator('.item', { hasText: '项目 Gamma' }).waitFor({state: 'hidden'})
          assert.equal(
            await hostLockedPop.locator('.item', { hasText: '新建 锁页禁止新建' }).count(),
            0,
            'locked destination host page must hide Create option even when dest.locked is false',
          )
          await page.keyboard.press('Escape')

          // Unlock destination host page and reload
          const stHostLocked = await ownerApi('sync')
          await commitDelta(
            ownerApi,
            { pages: { [destHostId]: { ...stHostLocked.doc.pages[destHostId], locked: false } } },
            'unlock-dest-page',
          )
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, srcHostId)

          // Part C: Multi-row bulk relation edit (select r1 [t1], r2 [t2], and r3 empty props {})
          const selectAllThreeRows = async () => {
            for (const rid of [r1, r2, r3]) {
              const rowEl = page.locator(`.db-row[data-row="${rid}"]`)
              await rowEl.hover()
              const box = rowEl.locator('.row-selector input')
              if (!(await box.isChecked())) await box.click({ force: true })
            }
            const bulkBar = page.locator('.bulk-bar')
            await bulkBar.waitFor({ state: 'visible' })
            assert.match(await bulkBar.locator('.bulk-count').textContent(), /3/)
            return bulkBar
          }

          const bulkBar = await selectAllThreeRows()
          await bulkBar.locator('button', { hasText: '编辑属性' }).click()
          const propPop = page.locator('#pop > .popover')
          await propPop.waitFor({ state: 'visible' })
          await propPop.locator('.item', { hasText: '关联项目' }).click()

          const relPop = page.locator('#pop > .popover')
          await relPop.waitFor({ state: 'visible' })

          // C1: Bulk-link existing "项目 Gamma" -> preserves t1 on r1, t2 on r2, initializes [] on r3
          await Promise.all([
            waitTeamAction(page, baseUrl, 'commit'),
            relPop.locator('.item', { hasText: '项目 Gamma' }).click(),
          ])
          const afterGamma = await ownerApi('sync')
          assert.deepEqual(afterGamma.doc.pages[r1].props[relColId], [t1, t3])
          assert.deepEqual(afterGamma.doc.pages[r2].props[relColId], [t2, t3])
          assert.deepEqual(afterGamma.doc.pages[r3].props[relColId], [t3])

          // C2: Bulk create-and-link NEW record "项目 Delta" via "新建 项目 Delta"
          // Directly verifies canCreateInDest === true and per-row existing preservation (cell(S.doc, rec, c) || [])
          await relPop.locator('input').fill('项目 Delta')
          const createItem = relPop.locator('.item', { hasText: '新建 项目 Delta' })
          await createItem.waitFor({ state: 'visible' })
          await Promise.all([waitTeamAction(page, baseUrl, 'commit'), createItem.click()])
          await page.keyboard.press('Escape')

          const afterDelta = await ownerApi('sync')
          const deltaPage = Object.values(afterDelta.doc.pages).find(
            (p) => p.db === destDbId && p.title === '项目 Delta',
          )
          assert.ok(deltaPage, 'newly created destination record "项目 Delta" must persist in dest DB')
          assert.deepEqual(afterDelta.doc.pages[r1].props[relColId], [t1, t3, deltaPage.id])
          assert.deepEqual(afterDelta.doc.pages[r2].props[relColId], [t2, t3, deltaPage.id])
          assert.deepEqual(afterDelta.doc.pages[r3].props[relColId], [t3, deltaPage.id])

          // Full reload verifies rendered cells preserve independent existing links + new bulk links
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, srcHostId)
          const r1Text = await page.locator(`.db-row[data-row="${r1}"] .db-cell[data-col="${relColId}"]`).textContent()
          const r2Text = await page.locator(`.db-row[data-row="${r2}"] .db-cell[data-col="${relColId}"]`).textContent()
          const r3Text = await page.locator(`.db-row[data-row="${r3}"] .db-cell[data-col="${relColId}"]`).textContent()
          assert.ok(r1Text.includes('项目 Alpha') && r1Text.includes('项目 Gamma') && r1Text.includes('项目 Delta'))
          assert.ok(!r1Text.includes('项目 Beta'))
          assert.ok(r2Text.includes('项目 Beta') && r2Text.includes('项目 Gamma') && r2Text.includes('项目 Delta'))
          assert.ok(!r2Text.includes('项目 Alpha'))
          assert.ok(r3Text.includes('项目 Gamma') && r3Text.includes('项目 Delta'))
          assert.ok(!r3Text.includes('项目 Alpha') && !r3Text.includes('项目 Beta'))

          // C3: Bulk-remove "项目 Alpha" (present on r1 only) must leave r2 and r3 untouched
          const bulkBar2 = await selectAllThreeRows()
          await bulkBar2.locator('button', { hasText: '编辑属性' }).click()
          await page.locator('#pop > .popover .item', { hasText: '关联项目' }).click()
          const relPop2 = page.locator('#pop > .popover')
          await relPop2.waitFor({ state: 'visible' })
          await Promise.all([
            waitTeamAction(page, baseUrl, 'commit'),
            relPop2.locator('.item', { hasText: '项目 Alpha' }).click(),
          ])
          const afterRemove = await ownerApi('sync')
          assert.deepEqual(afterRemove.doc.pages[r1].props[relColId], [t3, deltaPage.id])
          assert.deepEqual(afterRemove.doc.pages[r2].props[relColId], [t2, t3, deltaPage.id])
          assert.deepEqual(afterRemove.doc.pages[r3].props[relColId], [t3, deltaPage.id])
        } finally {
          await page.context().close()
        }
      },
    )

    await t.test(
      'multi-block selection: toolbar convertBlocks, keyboard turnBlocksType, and moveBlocks preserve structure & persist',
      async () => {
        const srcId = 'w5_multi_src'
        const destId = 'w5_multi_dest'
        await commitDelta(ownerApi, {
          pages: {
            [srcId]: mkPage(srcId, '多块操作源页', [
              { id: 'w5_mb1', type: 'text', html: '块一：待转换' },
              { id: 'w5_mb2', type: 'text', html: '块二：同步转换' },
              { id: 'w5_mb3', type: 'divider', html: '' },
              { id: 'w5_mb4', type: 'text', html: '块四：父节点', depth: 0 },
              { id: 'w5_mb5', type: 'text', html: '块五：缩进子节点', depth: 1 },
              { id: 'w5_mb6', type: 'text', html: '块六：留在原页', depth: 0 },
            ]),
            [destId]: mkPage(destId, '多块移动目标页', [{ id: 'w5_md1', type: 'text', html: '目标页原有内容' }]),
          },
        })

        const page = await openCleanPage(browser, baseUrl, ownerCookie, pageErrors)
        try {
          await page.goto(`${baseUrl}/#/${srcId}`)
          await waitForEditor(page, srcId)

          // 1. Toolbar convertBlocks -> turnBlocksType ('todo') on b1..b2
          await marqueeSelectBlocks(page, 'w5_mb1', 'w5_mb2')
          assert.match(await page.locator('.block-toolbar .bulk-count').textContent(), /2/)
          await page.locator('.block-toolbar button[aria-label="转换为"]').click()
          const convPop = page.locator('#pop > .popover')
          await convPop.waitFor({ state: 'visible' })
          await Promise.all([
            waitTeamAction(page, baseUrl, 'commit'),
            convPop.locator('.item', { hasText: '待办列表' }).click(),
          ])

          const stAfterTodo = await ownerApi('sync')
          const bAfterTodo = stAfterTodo.doc.pages[srcId].blocks
          assert.equal(bAfterTodo[0].type, 'todo')
          assert.equal(bAfterTodo[0].checked, false)
          assert.equal(bAfterTodo[0].html, '块一：待转换')
          assert.equal(bAfterTodo[1].type, 'todo')
          assert.equal(bAfterTodo[1].checked, false)
          assert.equal(bAfterTodo[1].html, '块二：同步转换')
          assert.equal(bAfterTodo[5].type, 'text')

          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, srcId)
          assert.equal(await page.locator('#scroll .block[data-bid="w5_mb1"] input[type="checkbox"]').count(), 1)
          assert.equal(await page.locator('#scroll .block[data-bid="w5_mb2"] input[type="checkbox"]').count(), 1)

          // 2. Keyboard shortcut turnBlocksType (Ctrl+Alt+Digit2 -> h2) on mixed selection [b1, b2, divider b3]
          await marqueeSelectBlocks(page, 'w5_mb1', 'w5_mb3')
          assert.match(await page.locator('.block-toolbar .bulk-count').textContent(), /3/)
          await Promise.all([
            waitTeamAction(page, baseUrl, 'commit'),
            page.keyboard.press('Control+Alt+Digit2'),
          ])

          const stAfterH2 = await ownerApi('sync')
          const bAfterH2 = stAfterH2.doc.pages[srcId].blocks
          assert.equal(bAfterH2[0].type, 'h2')
          assert.equal(bAfterH2[1].type, 'h2')
          assert.equal(bAfterH2[2].type, 'divider', 'non-rich block must stay untouched')

          // 3. Multi-block moveBlocks on [b2, b3, b4 (depth 0), b5 (depth 1)] to destId
          await marqueeSelectBlocks(page, 'w5_mb2', 'w5_mb5')
          assert.match(await page.locator('.block-toolbar .bulk-count').textContent(), /4/)
          await page.locator('.block-toolbar button[aria-label="移动到"]').click()
          const picker = page.locator('#dialog .modal')
          await picker.waitFor({ state: 'visible' })
          await picker.locator('input').fill('多块移动目标页')
          const targetItem = picker.locator('.item', { hasText: '多块移动目标页' }).first()
          await targetItem.waitFor({ state: 'visible' })
          await Promise.all([waitTeamAction(page, baseUrl, 'commit'), targetItem.click()])

          const stAfterMove = await ownerApi('sync')
          const srcBlocks = stAfterMove.doc.pages[srcId].blocks
          const destBlocks = stAfterMove.doc.pages[destId].blocks
          assert.deepEqual(
            srcBlocks.map((b) => b.id),
            ['w5_mb1', 'w5_mb6'],
            'moved blocks must be removed from source page',
          )
          assert.deepEqual(
            destBlocks.map((b) => ({ id: b.id, type: b.type, depth: b.depth || 0 })),
            [
              { id: 'w5_md1', type: 'text', depth: 0 },
              { id: 'w5_mb2', type: 'h2', depth: 0 },
              { id: 'w5_mb3', type: 'divider', depth: 0 },
              { id: 'w5_mb4', type: 'text', depth: 0 },
              { id: 'w5_mb5', type: 'text', depth: 1 },
            ],
            'moved blocks must arrive in order with nested depth preserved',
          )

          // Verify reload persistence on destination page
          await page.goto(`${baseUrl}/#/${destId}`)
          await waitForEditor(page, destId)
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, destId)
          assert.equal(await page.locator('#scroll .block.b-h2[data-bid="w5_mb2"]').textContent(), '块二：同步转换')
          assert.equal(await page.locator('#scroll .block[data-bid="w5_mb4"]').textContent(), '块四：父节点')
          assert.equal(await page.locator('#scroll .block[data-bid="w5_mb5"]').textContent(), '块五：缩进子节点')
        } finally {
          await page.context().close()
        }
      },
    )

    await t.test(
      'turnIntoPage migrates nested subtree into a child page and data-ref mentions drive navigation & backlinks',
      async () => {
        const parentId = 'w5_tip_parent'
        const targetId = 'w5_ref_target'
        const longerTargetId = 'w5_ref_target_longer'
        const pureRefId = 'w5_ref_pure'
        const decoyRefId = 'w5_ref_decoy'
        const mentionSrcId = 'w5_ref_source'

        await commitDelta(ownerApi, {
          pages: {
            [parentId]: mkPage(parentId, '转子页面父页', [
              { id: 'w5_tip_head', type: 'h2', html: '专题策划子页', depth: 0 },
              { id: 'w5_tip_c1', type: 'text', html: '子页第一段内容', depth: 1 },
              { id: 'w5_tip_c2', type: 'bullet', html: '子页二级要点', depth: 2 },
              { id: 'w5_tip_keep', type: 'text', html: '留在父页的后续段落', depth: 0 },
            ]),
            [targetId]: mkPage(targetId, '反向链接目标页', [{ id: 'w5_rt_b0', type: 'text', html: '目标页正文' }]),
            [longerTargetId]: mkPage(longerTargetId, '反向链接干扰页', [
              { id: 'w5_rtl_b0', type: 'text', html: '干扰页正文' },
            ]),
            [pureRefId]: mkPage(pureRefId, '纯属性引用来源页', [
              { id: 'w5_rp_b0', type: 'text', html: `引用 <a class="mention" data-ref="${targetId}">纯属性引用</a>` },
            ]),
            [decoyRefId]: mkPage(decoyRefId, '前缀干扰来源页', [
              {
                id: 'w5_rd_b0',
                type: 'text',
                html: `干扰 <a href="#/${longerTargetId}" class="mention" data-ref="${longerTargetId}">干扰页</a>`,
              },
            ]),
            [mentionSrcId]: mkPage(mentionSrcId, '提及来源页', [{ id: 'w5_rs_b0', type: 'text', html: '' }]),
          },
        })

        const page = await openCleanPage(browser, baseUrl, ownerCookie, pageErrors)
        try {
          // Part A: turnIntoPage via block menu -> 转换为 -> 子页面
          await page.goto(`${baseUrl}/#/${parentId}`)
          await waitForEditor(page, parentId)
          const headBlock = page.locator('#scroll .block[data-bid="w5_tip_head"]')
          await headBlock.hover()
          await headBlock.locator('.block-handle .grip').click()
          await page.locator('#pop .submenu-trigger', { hasText: '转换为' }).click()
          const pageOption = page.locator('#pop .item', { hasText: '子页面' })
          await pageOption.waitFor({ state: 'visible' })
          await Promise.all([waitTeamAction(page, baseUrl, 'commit'), pageOption.click()])

          // Verify parent replaced head+subtree with page block & created child page on server
          const stAfterTurn = await ownerApi('sync')
          const parentDoc = stAfterTurn.doc.pages[parentId]
          assert.equal(parentDoc.blocks.length, 2)
          assert.equal(parentDoc.blocks[0].type, 'page')
          const childId = parentDoc.blocks[0].page
          assert.ok(childId, 'page link block must reference created child page ID')
          assert.equal(parentDoc.blocks[1].id, 'w5_tip_keep')

          const childDoc = stAfterTurn.doc.pages[childId]
          assert.ok(childDoc, 'child page must persist in server doc')
          assert.equal(childDoc.parent, parentId)
          assert.equal(childDoc.title, '专题策划子页')
          assert.deepEqual(
            childDoc.blocks.map((b) => ({ type: b.type, html: b.html, depth: b.depth || 0 })),
            [
              { type: 'text', html: '子页第一段内容', depth: 0 },
              { type: 'bullet', html: '子页二级要点', depth: 1 },
            ],
            'nested blocks must migrate into child page with normalized depths',
          )

          // Reload parent and navigate into child page via the persisted page block
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, parentId)
          await page.locator('#scroll .page-link', { hasText: '专题策划子页' }).click()
          await waitForEditor(page, childId)
          assert.equal(await page.locator('#scroll .page-title').textContent(), '专题策划子页')
          assert.ok((await page.locator('#scroll .blocks').textContent()).includes('子页第一段内容'))
          assert.ok((await page.locator('#scroll .blocks').textContent()).includes('子页二级要点'))

          // Part B: Inline @ mention produces data-ref, persists, navigates, and powers backlinks
          await page.goto(`${baseUrl}/#/${mentionSrcId}`)
          await waitForEditor(page, mentionSrcId)
          const srcRich = page.locator('#scroll .block[data-bid="w5_rs_b0"] .rich')
          await srcRich.click()
          await page.keyboard.type('查看 @反向链接目标页')
          const mentionChoice = page.locator('#pop .item', { hasText: '反向链接目标页' }).first()
          await mentionChoice.waitFor({ state: 'visible', timeout: 10000 })
          await Promise.all([
            waitTeamAction(page, baseUrl, 'commit', (body) =>
              JSON.stringify(changedPages(body)?.[mentionSrcId]?.blocks || '').includes(
                `data-ref=\\"${targetId}\\"`,
              ),
            ),
            mentionChoice.click(),
          ])

          const mentionLink = page.locator(
            `#scroll .block[data-bid="w5_rs_b0"] a.mention[data-ref="${targetId}"]`,
          )
          await mentionLink.waitFor({ state: 'visible' })

          // Confirm data-ref persisted on server
          const stAfterMention = await ownerApi('sync')
          assert.ok(
            stAfterMention.doc.pages[mentionSrcId].blocks[0].html.includes(`data-ref="${targetId}"`),
            'inline mention must persist data-ref attribute on server',
          )

          // Reload source page, then click the persisted data-ref mention to navigate to target
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, mentionSrcId)
          await page
            .locator(`#scroll .block[data-bid="w5_rs_b0"] a.mention[data-ref="${targetId}"]`)
            .click()
          await waitForEditor(page, targetId)

          // Target page backlinks must recognize BOTH the @ mention AND pure data-ref (without #/), while ignoring prefix decoy
          const checkBacklinks = async () => {
            const backBtn = page.locator('#scroll .doc-options button', { hasText: '2 个反向链接' })
            await backBtn.waitFor({ state: 'visible', timeout: 10000 })
            await backBtn.click()
            const pop = page.locator('#pop > .popover')
            await pop.waitFor({ state: 'visible' })
            assert.equal(await pop.locator('.item', { hasText: '提及来源页' }).count(), 1)
            assert.equal(await pop.locator('.item', { hasText: '纯属性引用来源页' }).count(), 1)
            assert.equal(
              await pop.locator('.item', { hasText: '前缀干扰来源页' }).count(),
              0,
              'prefix-colliding page ID must not match as backlink',
            )
            await page.keyboard.press('Escape')
          }

          await checkBacklinks()
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, targetId)
          await checkBacklinks()
        } finally {
          await page.context().close()
        }
      },
    )

    await t.test(
      '3-columns: slash command /columns3 renders .columns.columns-3 with 3 columns and persists across reload',
      async () => {
        const pid = 'w5_cols3_page'
        await commitDelta(ownerApi, {
          pages: { [pid]: mkPage(pid, '三栏排版测试页', [{ id: 'w5_c3_b0', type: 'text', html: '' }]) },
        })

        const page = await openCleanPage(browser, baseUrl, ownerCookie, pageErrors)
        try {
          await page.goto(`${baseUrl}/#/${pid}`)
          await waitForEditor(page, pid)

          const rich = page.locator('#scroll .block[data-bid="w5_c3_b0"] .rich')
          await rich.click()
          await page.keyboard.type('/columns3')
          const cols3Choice = page.locator('#pop .item', { hasText: '三栏' }).first()
          await cols3Choice.waitFor({ state: 'visible', timeout: 10000 })
          await Promise.all([waitTeamAction(page, baseUrl, 'commit'), cols3Choice.click()])

          const grid = page.locator('#scroll .columns.columns-3')
          await grid.waitFor({ state: 'visible', timeout: 10000 })
          assert.equal(await grid.locator(':scope > .column').count(), 3)

          const texts = ['左栏内容', '中栏内容', '右栏内容']
          const savedColumn = (side, text) => waitForReadback(
            () => ownerApi('sync'),
            state => state.doc.pages[pid]?.blocks.some(b => b.columns && b.side === side && b.html === text),
            'column ' + side + ' was not saved', 15000,
          )
          for (let i = 0; i < 3; i++) {
            const colRich = grid.locator(':scope > .column').nth(i).locator('.rich').first()
            await colRich.click()
            // A Yjs commit may contain only an inserted fragment. Exercise
            // two separate commits in the first column, even on a fast host.
            if (i === 0) {
              await page.keyboard.type(texts[i].slice(0, 2))
              await savedColumn(i, texts[i].slice(0, 2))
              await page.keyboard.type(texts[i].slice(2))
            } else await page.keyboard.type(texts[i])
            await savedColumn(i, texts[i])
          }

          // Verify server persisted 3 blocks sharing one column group with side 0, 1, 2
          const stCols = await ownerApi('sync')
          const colBlocks = stCols.doc.pages[pid].blocks.filter((b) => b.columns)
          assert.equal(colBlocks.length, 3)
          assert.equal(new Set(colBlocks.map((b) => b.columns)).size, 1)
          assert.deepEqual(
            colBlocks.map((b) => ({ side: b.side, html: b.html })),
            [
              { side: 0, html: '左栏内容' },
              { side: 1, html: '中栏内容' },
              { side: 2, html: '右栏内容' },
            ],
          )

          // Full reload preserves .columns.columns-3 and all 3 columns' content
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForEditor(page, pid)
          const reloadedGrid = page.locator('#scroll .columns.columns-3')
          await reloadedGrid.waitFor({ state: 'visible', timeout: 10000 })
          assert.equal(await reloadedGrid.locator(':scope > .column').count(), 3)
          for (let i = 0; i < 3; i++) {
            assert.equal(
              (await reloadedGrid.locator(':scope > .column').nth(i).locator('.rich').first().textContent()).trim(),
              texts[i],
            )
          }
        } finally {
          await page.context().close()
        }
      },
    )

    assert.deepEqual(pageErrors, [], 'no uncaught browser errors expected during Wave 5 flows')
  })
})

test('team moves check the entire subtree and report success only after the destination is saved', async () => {
  await withWorkspace(async (base, browser) => {
    const { cookie, authenticated } = await newOwner(base)
    const admin = makeApi(base, authenticated)
    const editor = await joinMember(base, admin, 'block_writer', 'Writer')
    const grid = { id: 'grid', type: 'database', db: 'tasks', views: [mkTableView('list')], depth: 1 }
    await commitDelta(admin, {
      dbs: { tasks: { id: 'tasks', title: 'Tasks', page: 'source', columns: [
        { id: 'title', name: 'Name', type: 'title', options: [] },
      ], order: [], templates: [], seq: 0 } },
      pages: {
        source: mkPage('source', 'Original', [
          { id: 'section', type: 'toggle', html: 'Group', closed: false, depth: 0 }, grid,
          { id: 'child_link', type: 'page', page: 'child', depth: 0 },
          { id: 'paragraph', type: 'text', html: 'Keep this here', depth: 0 },
        ]),
        child: mkPage('child', 'Nested page', [], { parent: 'source' }),
        destination: mkPage('destination', 'Destination', [{ id: 'intro', type: 'text', html: 'Intro' }]),
      },
    })
    for (const id of ['source', 'destination']) await admin('grant', { page: id, target: editor.id, role: 4 })
    const original = (await admin('sync')).doc
    const errors = [], requests = []
    const open = async cookie => {
      const page = await openCleanPage(browser, base, cookie, errors)
      page.setDefaultTimeout(7500)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      page.on('request', request => {
        if (request.url() === base + '/api/team' && request.postDataJSON()?.action === 'commit') requests.push(request)
      })
      await page.goto(base + '/#/source')
      await waitForEditor(page, 'source')
      return page
    }
    const menu = async (page, id) => {
      const block = page.locator('#scroll .block[data-bid="' + id + '"]')
      await block.hover({ position: { x: 8, y: 12 } })
      await block.locator(':scope > .block-handle > .grip').click()
    }
    const owner = await open(cookie), writer = await open(editor.cookie)
    try {
      for (const [page, id] of [[owner, 'grid'], [owner, 'section'], [writer, 'child_link']]) {
        await menu(page, id)
        if (id === 'section') {
          await page.locator('#pop .submenu-trigger', { hasText: '转换为' }).click()
          await page.locator('#pop .item', { hasText: '子页面' }).click()
        } else await page.locator('#pop .item', { hasText: '移动到' }).click()
        await page.locator('#toast').getByText(id === 'child_link' ? /完全访问权限/ : /内嵌数据库需保留/).first().waitFor()
        assert.equal(await page.locator('#dialog .modal').count(), 0)
        assert.doesNotMatch(await page.locator('#toast').innerText(), /已移动到|已转换为/)
      }
      assert.deepEqual((await admin('sync')).doc, original)
      assert.equal(requests.length, 0)
      await menu(owner, 'child_link')
      await owner.locator('#pop .item', { hasText: '移动到' }).click()
      const dialog = owner.locator('#dialog .modal')
      await dialog.locator('input').fill('Destination')
      const gate = Promise.withResolvers()
      await owner.route('**/api/team', async route => {
        if (route.request().postDataJSON()?.action === 'commit') await gate.promise
        await route.continue().catch(() => {})
      })
      const submitted = owner.waitForRequest(r => r.url() === base + '/api/team' && r.postDataJSON()?.action === 'commit')
      const persisted = waitTeamAction(owner, base, 'commit')
      try {
        await dialog.locator('.item', { hasText: 'Destination' }).first().click()
        await submitted
        assert.doesNotMatch(await owner.locator('#toast').innerText(), /已移动到/)
      } finally { gate.resolve() }
      await persisted
      await owner.locator('#toast').getByText(/已移动到/).waitFor()
      const latest = (await admin('sync')).doc
      assert.equal(latest.pages.child.parent, 'destination')
      assert.equal(latest.pages.destination.blocks.at(-1).page, 'child')
      assert.equal(latest.dbs.tasks.page, 'source')
      assert.equal(requests.length, 1)
      assert.deepEqual(errors, [])
    } finally {
      await owner.context().close()
      await writer.context().close()
    }
  })
})
