import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

const promptText = '给我在这页面加新的子页面'
const pane = (p) => p.locator('[data-pane=chat]')
const card = (p) => pane(p).locator('.bl-plan').last()
const approve = (p) => card(p).getByRole('button', { name: '确认执行', exact: true })
const dismiss = (p) => card(p).getByRole('button', { name: '放弃', exact: true })
const choose = async (p, label) => {
  await pane(p).locator('.bl-review:enabled').click()
  await p.locator('.bl-approval-menu').getByRole('button', { name: label, exact: true }).click()
}
const query = async (p) => {
  const el = pane(p).locator('.bl-prompt[contenteditable=true]')
  await el.fill(promptText)
  await el.press('Enter')
  await approve(p).waitFor({ timeout: 10000 })
}
const jump = async (p, id) => {
  await p
    .locator('#sidebar .side-page[data-page="' + id + '"] .page-open:visible')
    .first()
    .click()
  await waitForEditor(p, id)
}
for (const mode of ['switch', 'discard', 'approve'])
  test(
    'Review existing plan: ' + mode,
    { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 42000 },
    async () =>
      withWorkspace(
        async (base, browser) => {
          const { authenticated, cookie } = await newOwner(base)
          const call = async (api, action, fields = {}) => {
            const result = await fetch(base + '/api/' + api, {
              method: 'POST',
              headers: authenticated,
              body: JSON.stringify({ action, ...fields }),
            })
            assert.equal(result.status, 200, action)
            return result.json()
          }
          await call('ai', 'provider', {
            name: 'fake',
            base: 'https://provider.example/v1',
            secret: 'demo-writing',
            models: ['quill'],
            defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
          })
          const sync = async () => call('team', 'sync')
          const initial = await sync()
          const a = initial.doc.home,
            b = 'other_note'
          const note = {
            id: b,
            title: 'Other note',
            parent: null,
            created: Date.now(),
            updated: Date.now(),
            blocks: [{ id: 'body', type: 'text', html: 'Read only' }],
            props: {},
            locked: true,
          }
          await call('team', 'commit', {
            since: initial.rev,
            versions: { pages: {}, dbs: {} },
            access: initial.access,
            delta: { pages: { [b]: note } },
            request: randomUUID(),
          })
          const children = async (id) =>
            Object.values((await sync()).doc.pages).filter((note) => note.parent === id).length
          const n = await children(a)
          const first = await openPage(browser, base, cookie)
          const errors = [],
            requests = []
          const visit = async (p) => {
            p.setDefaultTimeout(8000)
            await p.emulateMedia({ reducedMotion: 'reduce' })
            p.on('pageerror', (e) => errors.push(e.message))
            p.on('response', (r) => {
              if (r.url().endsWith('/api/ai'))
                requests.push([r.request().postDataJSON()?.action, r.status()])
            })
            await p.goto(base + '/#/' + a)
            await waitForEditor(p, a)
            await p.locator('.bl-floating-ai').click()
          }
          try {
            await visit(first)
            await choose(first, '每次确认')
            await query(first)
            const id = await card(first).getAttribute('data-plan-id')
            assert.ok(id)
            if (mode === 'switch') {
              await choose(first, '只读')
              await approve(first).waitFor({ state: 'hidden' })
              await choose(first, '每次确认')
              await approve(first).waitFor()
              await jump(first, b)
              await pane(first).locator('.bl-review').waitFor()

              assert.ok(await approve(first).isVisible())
              await approve(first).click()
              await card(first).getByText('已执行', { exact: true }).first().waitFor()
              assert.equal(await children(b), 0)
              assert.equal(await children(a), n + 1)
            } else {
              const second = await first.context().newPage()
              await visit(second)
              await pane(second).locator('.bl-head-history').click()
              await second.locator('.bl-history-pop').getByText(promptText, { exact: true }).click()
              await approve(second).waitFor()
              assert.equal(await card(second).getAttribute('data-plan-id'), id)
              await (mode === 'discard' ? dismiss(first) : approve(first)).click()
              await card(first)
                .getByText(mode === 'discard' ? '已放弃' : '已执行', { exact: true })
                .first()
                .waitFor()
              const stale = mode === 'discard' ? approve(second) : dismiss(second)
              if (await stale.isVisible()) await stale.click()
              await card(second)
                .getByText(mode === 'discard' ? '已放弃' : '已执行', { exact: true })
                .first()
                .waitFor()
              assert.ok(
                requests.some(
                  ([name, status]) => status === 409 && (name === 'approve' || name === 'discard'),
                ),
              )
              const visible = await card(second).innerText()

              assert.match(visible, mode === 'discard' ? /已放弃/ : /已执行/)
              assert.equal(await approve(second).count(), 0)
              assert.equal(await children(a), n + Number(mode === 'approve'))
            }
            assert.deepEqual(errors, [])
          } finally {
            await first.context().close()
          }
        },
        { mockAI: true },
      ),
  )

test('combined dashboard request previews staged blocks before saving, limits sources and undoes the plan',
  { skip: !process.env.BOUNDLESS_TEAM_BIN, timeout: 42000 },
  async () => withWorkspace(async (base, browser) => {
    const { authenticated, cookie } = await newOwner(base)
    const call = async (api, action, fields = {}) => {
      const response = await fetch(base + '/api/' + api, {
        method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
      })
      assert.equal(response.status, 200, action)
      return response.json()
    }
    await call('ai', 'provider', {
      name: 'fake', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
      defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
    })
    const sync = () => call('team', 'sync')
    const { rev: since, access } = await sync()
    const note = (id, title, blocks, extra = {}) => ({
      id, title, parent: null, blocks, props: {}, created: Date.now(), updated: Date.now(), ...extra,
    })
    const table = {
      id: 'tea', page: 'book', title: '小馆菜单', order: ['tea1'], seq: 1, templates: [],
      columns: [{ id: 'title', name: '饮品', type: 'title', options: [], width: 180 }],
    }
    const menu = {
      id: 'menu', type: 'database', html: '', db: table.id,
      views: [{ id: 'table', name: '菜单', layout: 'table', filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {} }],
    }
    const pages = {
      book: note('book', '小馆试验台', [menu, { id: 'h', type: 'h2', html: '今日推荐' }]),
      child: note('child', '无关子页', [{ id: 'text', type: 'text', html: '不在此次请求中' }], { parent: 'book' }),
      tea1: note('tea1', '云顶抹茶', [{ id: 'body', type: 'text', html: '' }], { db: 'tea', parent: 'book', num: 1 }),
    }
    await call('team', 'commit', {
      since, access, versions: { pages: {}, dbs: {} }, delta: { pages, dbs: { tea: table } }, request: randomUUID(),
    })
    const before = await sync()
    const p = await openPage(browser, base, cookie)
    const errors = []
    let request
    p.setDefaultTimeout(12000)
    p.on('pageerror', e => errors.push(e.message))
    p.on('request', r => {
      if (r.url().endsWith('/api/ai') && r.method() === 'POST') {
        const body = r.postDataJSON()
        if (body.action === 'generate') request = body
      }
    })
    try {
      await p.goto(base + '/#/book')
      await waitForEditor(p, 'book')
      await p.locator('.bl-floating-ai').click()
      await choose(p, '每次确认')
      const editor = pane(p).locator('.bl-prompt[contenteditable=true]')
      await editor.fill('咖啡手帐分栏演示，放一个菜单关联画廊和时钟，最后排三栏。')
      await editor.press('Enter')
      await approve(p).waitFor()
      assert.deepEqual(request.pages, ['book'])
      assert.deepEqual(request.dbs, ['tea'])
      await card(p).getByText('查看预览', { exact: true }).click()
      const grid = p.locator('.bl-design-columns')
      await grid.waitFor()
      const columns = grid.locator(':scope > div')
      assert.equal(await columns.count(), 3)
      assert.match(await columns.nth(0).innerText(), /今日推荐/)
      assert.match(await columns.nth(1).innerText(), /小馆菜单/)
      assert.match(await columns.nth(2).innerText(), /时钟/)
      await p.locator('.bl-design').getByText('原页面', { exact: true }).click()
      assert.equal(await grid.count(), 0)
      await p.locator('.bl-design').getByText('调整后', { exact: true }).click()
      await grid.waitFor()
      assert.deepEqual((await sync()).doc.pages.book, before.doc.pages.book)
      await approve(p).click()
      await card(p).getByText('已执行', { exact: true }).first().waitFor()
      const saved = await sync()
      const blocks = saved.doc.pages.book.blocks
      assert.deepEqual(blocks.slice(-3).map(x => x.side), [0, 1, 2])
      assert.ok(blocks.at(-2).linked && blocks.at(-2).views[0].presentation && blocks.at(-1).kind === 'clock')
      assert.deepEqual(saved.doc.dbs, before.doc.dbs)
      await p.locator('#scroll .columns-3 .widget-dial').waitFor()
      await p.locator('#scroll .columns-3 .record-card').first().waitFor()
      await card(p).getByRole('button', { name: '撤销修改' }).click()
      await p.getByRole('button', { name: '撤销', exact: true }).last().click()
      await card(p).getByText('已撤销', { exact: true }).first().waitFor()
      assert.deepEqual((await sync()).doc.pages.book.blocks, before.doc.pages.book.blocks)
      assert.deepEqual(errors, [])
    } finally {
      await p.context().close()
    }
  }, { mockAI: true }),
)
