import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newOwner, openPage, waitForEditor } from './browser.mjs'

export async function tableFixture(base, browser, { fields, rows, view, extraViews = [] }) {
  const { authenticated, cookie } = await newOwner(base)
  const send = async (action, opts = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...opts }),
    })
    assert.equal(r.status, 200, action + ' failed: ' + r.status)
    return r.json()
  }
  const host = 'host',
    id = 'worklog',
    now = Date.now()
  const page = (id, title, blocks) => ({
    id,
    title,
    parent: null,
    blocks,
    props: {},
    created: now,
    updated: now,
  })
  const columns = [['title', 'title'], ...fields].map(([id, type, options = [], settings = {}]) => ({
    id,
    name: id,
    type,
    width: 157,
    ...settings,
    options: options.map((entry) => ({ name: entry, color: 'blue' })),
  }))
  const order = rows.map((_, i) => 'task' + i)
  const config = {
    id: 'table',
    name: 'Review',
    layout: 'table',
    filters: [],
    sorts: [],
    hidden: [],
    wrap: {},
    widths: {},
    calc: {},
    ...view,
  }
  const root = {
    ...page(host, 'Work log', [
      {
        id: 'dbblock',
        type: 'database',
        db: id,
        html: '',
        views: [config, ...extraViews.map((v) => ({ ...config, ...v }))],
      },
    ]),
    full: true,
  }
  const pages = { host: root }
  rows.forEach((props, i) => {
    pages[order[i]] = {
      ...page(order[i], 'Item ' + i, [{ id: 'p' + i, type: 'text', html: '' }]),
      db: id,
      parent: host,
      num: i + 1,
      props,
    }
  })
  const dbs = {
    [id]: { id, page: host, columns, order, seq: rows.length, templates: [], title: 'Work log items' },
  }
  const start = await send('sync')
  await send('commit', {
    since: start.rev,
    access: start.access,
    versions: { pages: {}, dbs: {} },
    delta: { pages, dbs },
    request: randomUUID(),
  })
  const p = await openPage(browser, base, cookie)
  p.setDefaultTimeout(5000)
  await p.emulateMedia({ reducedMotion: 'reduce' })
  const changes = [],
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (r) => {
    if (r.url().endsWith('/api/team') && r.postDataJSON()?.action === 'commit')
      changes.push(Object.keys(r.postDataJSON().delta.pages || {}))
  })
  await p.goto(base + '/#/' + host)
  await waitForEditor(p, host)
  const sync = async () => (await send('sync')).doc
  const props = async () => {
    const doc = await sync()
    return order.map((row) => doc.pages[row]?.props)
  }
  const save = () =>
    p.waitForResponse(
      (r) =>
        r.url().endsWith('/api/team') &&
        r.request().postDataJSON()?.action === 'commit' &&
        r.status() === 200,
      { timeout: 6500 },
    )
  const cell = (i, col = 'memo', repeat = 0) =>
    p.locator('.db-row[data-row="' + order[i] + '"] .db-cell[data-col="' + col + '"]').nth(repeat)
  const reload = async () => {
    await p.reload()
    await waitForEditor(p, host)
  }
  return { p, props, cell, changes, errors, save, sync, reload, send }
}
export const center = async (loc) => {
  await loc.waitFor()
  const box = await loc.boundingBox()
  assert.ok(box && box.height > 1 && box.width > 1)
  return [box.x + box.width / 2, box.y + box.height / 2]
}
