import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { newOwner, openPage, withWorkspace, waitForEditor } from './browser.mjs'
import { readZip } from '../../public/archive.js'
import { parseCSVRows } from '../../public/migration.js'
const note = (id, title, blocks, extra = {}) => ({
  id,
  title,
  blocks,
  parent: null,
  props: {},
  created: Date.now(),
  updated: Date.now(),
  ...extra,
})
async function transfer(base, browser, pages, dbs = {}, archive = false) {
  const { authenticated, cookie } = await newOwner(base)
  const call = async (action, extra = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST',
      headers: authenticated,
      body: JSON.stringify({ action, ...extra }),
    })
    assert.equal(r.status, 200, action)
    return r.json()
  }
  const first = await call('sync')
  await call('commit', {
    since: first.rev,
    access: first.access,
    request: randomUUID(),
    versions: { pages: {}, dbs: {} },
    delta: { pages, dbs },
  })
  const before = (await call('sync')).doc
  const p = await openPage(browser, base, cookie)
  p.setDefaultTimeout(6500)
  const bad = []
  p.on('pageerror', (e) => bad.push(e.message))
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === base || url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
    bad.push('external request')
    return route.abort()
  })
  try {
    await p.goto(base + '/#/paper')
    await waitForEditor(p, 'paper')
    await p.locator('#bar [aria-label="更多操作"],#bar [aria-label="More actions"]').first().click()
    await p
      .locator('#pop button')
      .filter({ hasText: /导出页面|Export page/ })
      .first()
      .click()
    if (archive) {
      await p.locator('#dialog .picker').first().click()
      await p.locator('.pick-option').filter({ hasText: '.zip' }).first().click()
    }
    const ok = p.locator('#dialog .modal-foot .primary')
    const [file] = await Promise.all([p.waitForEvent('download'), ok.click()])
    const buffer = await readFile(await file.path())
    assert.ok(buffer.length > 0)
    await file.delete()
    await p
      .locator('#sidebar [aria-label="工作区工具"],#sidebar [aria-label="Workspace tools"]')
      .first()
      .click()
    await p
      .locator('#pop button')
      .filter({ hasText: /导入|Import/ })
      .first()
      .click()
    const action = p
      .locator('#dialog button')
      .filter({ hasText: archive ? /^Notion [^)]*\(\.zip\)/ : /Markdown (?:或纯文本|or plain text)/ })
    const [choose] = await Promise.all([p.waitForEvent('filechooser'), action.click()])
    const commit = p.waitForResponse(
      (r) => r.url().endsWith('/api/team') && r.request().postDataJSON()?.action === 'commit',
    )
    await choose.setFiles({
      name: archive ? 'pack.zip' : 'paper.md',
      mimeType: archive ? 'application/zip' : 'text/markdown',
      buffer,
    })
    if (archive) await ok.click()
    const saved = await commit
    assert.equal(saved.status(), 200)
    const doc = (await call('sync')).doc
    const added = Object.values(doc.pages).filter((v) => !before.pages[v.id])
    const restored = added.find((v) => v.title === pages.paper.title)
    assert.ok(restored)
    await p.goto(base + '/#/' + restored.id)
    // The saved archive opens its root. A same-document goto can observe
    // that pushState before the requested child is rendered. Confirm both
    // the actual destination and its persistence after reload.
    await waitForEditor(p, restored.id)
    await p.reload()
    await waitForEditor(p, restored.id)
    assert.deepEqual(bad, [])
    return { doc, added, buffer, before, restored }
  } finally {
    await p.context().close()
  }
}
test('Workspace archive keeps bodies and row identity for escaped and duplicate titles', async () =>
  withWorkspace(async (base, browser) => {
    const names = [
      'Example, "row"',
      '',
      '- important',
      '+region',
      '@team',
      '=demo',
      "'@team",
      'same',
      'same',
      '未命名',
      '',
      '\t',
      '\n- agenda',
      'alpha\nbeta',
    ]
    const notes = ['Normal', '=2+3', '- item', '+region', '@march', "'@march", "'=10+1", "'- item", '+13', '-12', '']
    notes.push('\t', '\n- agenda', 'line one\nline two')
    const order = names.map((_, i) => 'row' + i)
    const pages = {
      paper: note('paper', 'Restore source', [
        {
          id: 'tracking',
          type: 'database',
          db: 'tickets',
          views: [
            {
              id: 'v1',
              name: 'All',
              layout: 'table',
              hidden: [],
              filters: [],
              sorts: [],
              widths: {},
              wrap: {},
              calc: {},
            },
          ],
        },
      ]),
    }
    names.forEach((title, i) => {
      pages[order[i]] = note(order[i], title, [{ id: 'desc' + i, type: 'text', html: 'Body ' + i }], {
        parent: 'paper',
        db: 'tickets',
        num: i + 1,
        props: notes[i] ? { detail: notes[i] } : {},
      })
    })
    const dbs = {
      tickets: {
        id: 'tickets',
        page: 'paper',
        title: 'Tickets',
        columns: [
          { id: 'title', name: '- Topic', type: 'title', width: 183, options: [] },
          { id: 'detail', name: 'Detail', type: 'text', width: 171, options: [] },
          { id: 'amount', name: '=Cost', type: 'text', width: 150, options: [] },
          { id: 'quoted', name: "'=Cost", type: 'text', width: 150, options: [] },
        ],
        order,
        templates: [],
        seq: names.length,
      },
    }
    const { doc, added, buffer, before } = await transfer(base, browser, pages, dbs, true)
    const db = Object.values(doc.dbs).find((d) => !before.dbs[d.id] && d.title === 'Tickets')
    assert.ok(db)
    const titles = [],
      bodies = [],
      fields = []
    const tag = db.columns.find((c) => c.name === 'Detail')
    for (const id of db.order) {
      const row = doc.pages[id]
      titles.push(row.title)
      bodies.push(row.blocks.map((b) => b.html).join('|'))
      fields.push(row.props[tag.id] || '')
    }
    const orphans = added.filter((v) => !v.db && v.blocks.some((b) => b.html?.startsWith('Body ')))
    const packed = await readZip(new Blob([buffer]))
    const csv = packed.find((f) => f.path.includes('Tickets ') && f.path.endsWith('.csv'))
    const matrix = parseCSVRows(await (await csv.read()).text())
    assert.deepEqual(matrix[0], ["'- Topic", 'Detail', "'=Cost", "'=Cost"])
    assert.deepEqual(db.columns.map((c) => c.name), ['- Topic', 'Detail', '=Cost', "'=Cost"])
    assert.equal(matrix[3][0], "'- important")
    assert.equal(matrix[6][0], "'=demo")
    assert.equal(matrix[2][1], "'=2+3")
    assert.equal(matrix[3][1], "'- item")
    // On disk these two values are identical. The archive tracks which one
    // received a protective apostrophe and which came from the user.
    assert.equal(matrix[5][1], "'@march")
    assert.equal(matrix[6][1], "'@march")
    assert.deepEqual(titles, names)
    assert.deepEqual(
      bodies,
      names.map((_, i) => 'Body ' + i),
    )
    assert.deepEqual(fields, notes)
    assert.equal(orphans.length, 0)
  }))

const body = (id, type, html, extra = {}) => ({ id, type, html, ...extra })
for (const archive of [false, true]) {
  test('Inline code and links round trip through ' + (archive ? 'ZIP' : 'Markdown'), async () =>
    withWorkspace(async (base, browser) => {
      const samples = [
        '*.ts',
        '*.js',
        'a * b * c',
        'x**2+y**2',
        'a~~b~~',
        'a ` b',
        '`two`',
        '``',
        ' a ',
        '<span>',
      ]
      const code = samples
        .map((s) => '<code>' + s.replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</code>')
        .join(' and ')
      const links = [
        'https://example.invalid/context_(change_(log))',
        'https://example.invalid/docs/*x*/read?a=1&amp;b=2',
        'https://example.invalid/note)part',
        'https://example.invalid/(part',
      ]
      const html = links.map((href, i) => '<a href="' + href + '">link [' + i + ']</a>').join(', ')
      const paper = note('paper', 'Markdown formatting', [
        body('code', 'text', code),
        body('links', 'text', html),
        body('tail', 'text', '<strong>real</strong> <em>format</em>'),
      ])
      const { restored, before } = await transfer(base, browser, { paper }, {}, archive)
      const after = restored.blocks.map((b) => b.html)
      assert.equal(after[0], before.pages.paper.blocks[0].html)
      assert.deepEqual(
        Array.from(after[1].matchAll(/<a [^>]*href="([^"]+)"/g), (m) => m[1]),
        links,
      )
      assert.equal(after[2], '<strong>real</strong> <em>format</em>')
    }),
  )
  test(
    'Multiline quotes, list items and separate tables survive ' + (archive ? 'ZIP' : 'Markdown'),
    async () =>
      withWorkspace(async (base, browser) => {
        const table = { widths: [160, 160], header: true }
        const blocks = [
          body('q', 'quote', 'Quote<br>continued'),
          body('note', 'callout', 'Note<br>more', { emoji: '💡' }),
          body('parent', 'bullet', 'Parent'),
          body('list', 'bullet', 'Nested<br><br>detail', { depth: 1 }),
          body('num', 'number', 'One<br>again'),
          body('todo', 'todo', 'Done<br>follow up', { checked: true }),
          body('t1', 'table', '', {
            ...table,
            cells: [
              ['A', 'B'],
              ['x &lt;br&gt; y', '<strong>a<br>b</strong>'],
            ],
          }),
          body('t2', 'table', '', {
            ...table,
            cells: [
              ['X', 'Y'],
              ['a|b', 'xx<br>yy'],
            ],
          }),
        ]
        const paper = note('paper', 'Mixed content', blocks)
        const { restored } = await transfer(base, browser, { paper }, {}, archive)
        const structure = (b) => [
          b.type,
          b.depth || 0,
          b.html || '',
          b.emoji || '',
          b.checked || false,
          b.cells || null,
        ]
        assert.deepEqual(restored.blocks.map(structure), blocks.map(structure))
      }),
  )
}
