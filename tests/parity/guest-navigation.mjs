import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

async function publication(base) {
  const { cookie, authenticated } = await newOwner(base)
  const post = async (action, data = {}) => {
    const res = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...data }),
    })
    assert.equal(res.status, 200, action)
    return res.json()
  }
  const now = Date.now()
  const note = (id, parent, blocks = [{ id: id + '-copy', type: 'text', html: id + ' body' }]) => ({
    id,
    parent,
    title: id + ' title',
    props: {},
    created: now,
    updated: now,
    blocks,
  })
  const link = (id, page) => ({ id, type: 'page', page, html: '' })
  const view = {
    id: 'primary',
    layout: 'table',
    name: 'All',
    hidden: [],
    wrap: {},
    widths: {},
    calc: {},
    showRules: true,
    filters: [{ col: 'amount', op: 'gte', value: '1' }],
    sorts: [{ col: 'amount', desc: true }],
  }
  const pages = {
    home: note('home', null, [
      link('first', 'topic'),
      { id: 'database', type: 'database', db: 'ledger', views: [view] },
    ]),
    topic: note('topic', 'home', [link('second', 'detail')]),
    detail: note('detail', 'topic'),
    privateItem: note('privateItem', null),
    task: { ...note('task', 'home'), db: 'ledger', num: 1, props: { amount: 8, note: 'informative' } },
  }
  const ledger = {
    id: 'ledger',
    page: 'home',
    title: 'Timeline',
    templates: [],
    order: ['task'],
    seq: 1,
    columns: [
      { id: 'title', name: 'Item', type: 'title', options: [], width: 182 },
      { id: 'amount', name: 'Amount', type: 'number', options: [], width: 150 },
      {
        id: 'note',
        name: 'Note',
        type: 'text',
        description: 'Published field description',
        options: [],
        width: 186,
      },
    ],
  }
  const { rev, access } = await post('sync')
  await post('commit', {
    since: rev,
    access,
    request: randomUUID(),
    versions: { dbs: {}, pages: {} },
    delta: { pages, dbs: { ledger } },
  })
  const options = { page: 'home', role: 1, children: true, records: true, uploads: false }
  const { scopeHash } = await post('public-preview', options)
  await post('link', { ...options, scopeHash })
  const { public: linkInfo } = await post('sharing', { page: 'home' })
  return { cookie, post, url: base + '/s/' + linkInfo.code + '/' }
}

test('Anonymous mobile deep links reach only the shared parent without history loops', async () =>
  withWorkspace(async (base, browser) => {
    const { url } = await publication(base)
    for (const [width, start, steps] of [
      [375, 'detail', ['topic', 'home']],
      [320, 'task', ['home']],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height: 788 },
        hasTouch: true,
        isMobile: true,
      })
      const p = await context.newPage()
      p.setDefaultTimeout(4400)
      const errors = []
      p.on('pageerror', (e) => errors.push(e.message))
      try {
        await p.goto(url + '#/' + start)
        await waitForEditor(p, start)
        const back = p.locator('#bar .mobile-back')
        await back.waitFor()
        for (const id of steps) {
          await back.tap()
          await waitForEditor(p, id)
          assert.equal(new URL(p.url()).hash, '#/' + id)
          assert.equal(await p.getByText('privateItem title').count(), 0)
          assert.equal(new URL(p.url()).pathname, new URL(url).pathname)
        }
        assert.equal(await back.count(), 0)
        const topic = p.locator('#scroll .b-page').first()
        await topic.tap()
        await waitForEditor(p, 'topic')
        await back.tap()
        await waitForEditor(p, 'home')
        assert.deepEqual(errors, [])
      } finally {
        await context.close()
      }
    }
  }))

test('Read-only public rules and column descriptions show only actions a visitor can take', async () =>
  withWorkspace(async (base, browser) => {
    const { url, post, cookie } = await publication(base)
    const before = await post('sync')
    const p = await openPage(browser, base)
    p.setDefaultTimeout(5000)
    try {
      await p.goto(url)
      await waitForEditor(p, 'home')
      const filter = p.locator('.rule-chips .filter-rule')
      const sort = p.locator('.rule-chips .filter-chip:not(.filter-rule)')
      await sort.waitFor()
      assert.ok(await sort.isDisabled())
      assert.ok(await filter.isDisabled())
      const open = (tab, col) => tab.locator('.head-cell[data-col=' + col + '] .head-name').click()
      const info = p.locator('#pop .column-info')
      await open(p, 'amount')
      await p.locator('#pop .column-edit').waitFor()
      assert.equal(await info.count(), 0)
      assert.equal(await p.locator('#pop .column-description').count(), 0)
      await p.keyboard.press('Escape')
      await open(p, 'note')
      await info.click()
      const desc = p.locator('#pop .column-description')
      await desc.waitFor()
      const actual = await desc.inputValue()
      assert.equal(actual, 'Published field description')
      assert.equal(await desc.isEditable(), false)
      assert.equal((await post('sync')).rev, before.rev)
      const own = await openPage(browser, base, cookie)
      try {
        await own.goto(base + '/#/home')
        await waitForEditor(own, 'home')
        assert.equal(await own.locator('.filter-chip:not(.filter-rule)').first().isEnabled(), true)
        await open(own, 'amount')
        await own.locator('#pop .column-info').click()
        assert.equal(await own.locator('#pop .column-description').isEditable(), true)
      } finally {
        await own.context().close()
      }
    } finally {
      await p.context().close()
    }
  }))
