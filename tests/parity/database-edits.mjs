import assert from 'node:assert/strict'
import test from 'node:test'
import './picker-concurrency.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { withWorkspace } from './browser.mjs'
import { tableFixture, center } from './database-fixture.mjs'
async function typeCell(p, loc, value) {
  await loc.click()
  await loc.press('F2')
  const input = p.locator('#pop .cell-input')
  await input.fill(value)
  await input.press('Enter')
}
async function dragFill(p, anchor, tip, kind) {
  await anchor.click()
  const start = await center(anchor.locator('.fill-handle'))
  const end = await center(tip)
  await p.mouse.move(...start)
  await p.mouse.down()
  await p.mouse.move(...end, { steps: 9 })
  const before = await p.locator('.db-cell.in-fill-preview').count()
  if (kind === 'escape') await p.keyboard.press('Escape')
  if (kind === 'outside') await p.mouse.move(1050, 830, { steps: 4 })
  if (kind === 'blur') await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  const after = await p.locator('.db-cell.in-fill-preview').count()
  await p.mouse.up()
  return { before, after }
}
const amount = {
  fields: [
    ['score', 'number'],
    ['memo', 'text'],
  ],
  rows: [2, 10, 20, 30, 40, 50].map((score, i) => ({
    score,
    memo: ['hidden', 'seed', 'abc', 'def', 'ghi', 'last'][i],
  })),
  view: { filters: [{ col: 'score', op: 'gte', value: '10' }], sorts: [{ col: 'score', desc: false }] },
}
test('Moving out of a filtered grid does not redirect keyboard input to the first row', async () =>
  withWorkspace(async (base, browser) => {
    const { p, props, cell, changes, errors, save, reload } = await tableFixture(base, browser, amount)
    try {
      assert.equal(await p.locator('.db-row[data-row]').count(), 5)
      const flushed = save()
      await typeCell(p, cell(3, 'score'), '5')
      await flushed
      await cell(3, 'score').waitFor({ state: 'detached' })
      const next = await p.evaluate(() => document.activeElement?.closest('[data-row]')?.dataset.row)
      await p.keyboard.type('888')
      await p.keyboard.press('Enter')
      await delay(490)
      const scores = (await props()).map((x) => x.score)
      assert.ok(!next || next === 'task4')
      assert.deepEqual(scores, [2, 10, 20, 5, 40, 50])
      assert.deepEqual(changes, [['task3']])
      assert.deepEqual(errors, [])
      await reload()
      assert.equal(await cell(1, 'score').innerText(), '10')
    } finally {
      await p.context().close()
    }
  }))
for (const mode of ['escape', 'outside', 'blur', 'commit'])
  test('Grid fill ' + mode, async () =>
    withWorkspace(async (base, browser) => {
      const { p, props, cell, changes, errors, save, reload } = await tableFixture(base, browser, amount)
      try {
        const committed = mode === 'commit' ? save() : null
        const preview = await dragFill(p, cell(1), cell(3), mode)
        if (committed) await committed
        else await delay(510)
        const values = (await props()).map((x) => x.memo)
        assert.equal(preview.before, 2)
        assert.deepEqual(errors, [])
        if (mode === 'commit') {
          assert.deepEqual(changes.flat().sort(), ['task2', 'task3'])
          assert.deepEqual(values, ['hidden', 'seed', 'seed', 'seed', 'ghi', 'last'])
        } else {
          assert.equal(preview.after, 0)
          assert.deepEqual(changes, [])
          assert.deepEqual(
            values,
            amount.rows.map((x) => x.memo),
          )
        }
        await reload()
        assert.equal(await cell(3).innerText(), mode === 'commit' ? 'seed' : 'def')
      } finally {
        await p.context().close()
      }
    }),
  )
for (const mode of ['first group', 'second group', 'series'])
  test(mode + ': a grouped record has distinct visual positions and one persistent value', async () =>
    withWorkspace(async (base, browser) => {
      const rows = [
        { score: 1, tags: ['alpha'], memo: 'hidden' },
        { score: 11, tags: ['alpha', 'beta'], memo: 'initial' },
        { score: 13, tags: ['alpha'], memo: 'read' },
        { score: 17, tags: ['alpha'], memo: 'protected' },
        { score: 23, tags: ['beta'], memo: 'elsewhere' },
      ]
      const { p, props, cell, changes, errors, save, reload } = await tableFixture(base, browser, {
        fields: [...amount.fields, ['tags', 'multi', ['alpha', 'beta']]],
        rows,
        view: { filters: amount.view.filters, group: 'tags' },
      })
      try {
        await cell(1, 'memo', 1).waitFor()
        const visible = await p
          .locator('.db-row[data-row]')
          .evaluateAll((rows) => rows.map((x) => x.dataset.row))
        assert.deepEqual(visible, ['task1', 'task2', 'task3', 'task1', 'task4'])
        if (mode === 'series') {
          const src = cell(1, 'score', 0)
          const dst = cell(4, 'score')
          await p.keyboard.down('Alt')
          const fillSaved = save()
          await dragFill(p, src, dst, 'commit')
          await p.keyboard.up('Alt')
          await fillSaved
          const values = (await props()).map((r) => r.score)
          assert.deepEqual(values, [1, 11, 12, 13, 14])
          assert.deepEqual(changes.flat().sort(), ['task2', 'task3', 'task4'])
          assert.deepEqual(errors, [])
        } else if (mode === 'second group') {
          const active = () =>
            p.evaluate(() => [
              document.activeElement?.closest('[data-row]')?.dataset.row,
              Array.from(document.querySelectorAll('.db-row[data-row]')).findIndex((el) =>
                el.contains(document.activeElement),
              ),
            ])
          await cell(1, 'memo', 1).click()
          const initial = await active()
          await p.keyboard.press('ArrowUp')
          const up = await active()
          await p.keyboard.press('ArrowDown')
          const down = await active()
          await p.keyboard.press('ArrowDown')
          const last = await active()
          const saved = save()
          await typeCell(p, cell(1, 'memo', 1), 'updated')
          await saved
          const copies = await p.locator('[data-row=task1] .db-cell[data-col=memo]').allInnerTexts()
          assert.deepEqual(await active(), ['task4', 4])
          changes.length = 0
          const fillSaved = save()
          const preview = await dragFill(p, cell(1, 'memo', 1), cell(4), 'commit')
          await fillSaved
          const values = (await props()).map((r) => r.memo)
          assert.deepEqual(
            [initial, up, down, last],
            [
              ['task1', 3],
              ['task3', 2],
              ['task1', 3],
              ['task4', 4],
            ],
          )
          assert.deepEqual(copies, ['updated', 'updated'])
          assert.equal(preview.before, 1)
          assert.deepEqual(changes, [['task4']])
          assert.deepEqual(values, ['hidden', 'updated', 'read', 'protected', 'updated'])
          assert.deepEqual(errors, [])
        } else {
          const saved = save()
          await typeCell(p, cell(1), 'merged')
          await saved
          const copies = await p.locator('[data-row=task1] .db-cell[data-col=memo]').allInnerTexts()
          changes.length = 0
          const fillSaved = save()
          const preview = await dragFill(p, cell(1), cell(2), 'commit')
          await fillSaved
          const values = (await props()).map((r) => r.memo)
          assert.deepEqual(copies, ['merged', 'merged'])
          assert.equal(preview.before, 1)
          assert.deepEqual(changes, [['task2']])
          assert.deepEqual(values, ['hidden', 'merged', 'merged', 'protected', 'elsewhere'])
          assert.deepEqual(errors, [])
        }
        await reload()
        assert.equal(await cell(3).innerText(), 'protected')
        if (mode === 'series') {
          assert.equal(await cell(1, 'score', 1).innerText(), '11')
          assert.equal(await cell(4, 'score').innerText(), '14')
        } else {
          assert.equal(await cell(1, 'memo', 1).innerText(), mode === 'first group' ? 'merged' : 'updated')
        }
        assert.deepEqual(errors, [])
      } finally {
        await p.context().close()
      }
    }),
  )

test('column grouping clears the subgroup on promotion and removal', async () =>
  withWorkspace(async (base, browser) => {
    const { p, sync, save, errors } = await tableFixture(base, browser, {
      fields: ['status', 'priority', 'category'].map(id => [id, 'select', ['A']]),
      rows: [{ status: 'A', priority: 'A', category: 'A' }],
      view: { group: 'status', subGroup: 'priority' },
    })
    try {
      const change = async (col, remove = false) => {
        await p.locator('.head-cell[data-col="' + col + '"] .head-name').click()
        await p.locator('#pop .submenu-trigger').filter({ hasText: /^(群组|Group)$/ }).click()
        const choose = p.locator('.submenu-layer .item').filter({ hasText: remove ? /取消分组|Remove grouping/ : /按「|Group by “/ })
        await Promise.all([save(), choose.click()])
        const view = (await sync()).pages.host.blocks[0].views[0]
        assert.equal(view.group, remove ? '' : col)
        assert.equal(view.subGroup, undefined)
      }
      await change('priority')
      await change('priority', true)
      await change('category')
      assert.deepEqual(errors, [])
    } finally {
      await p.close()
    }
  }))

test('board rejects an occupied single reverse relation without highlighting or creating a row', async () =>
  withWorkspace(async (base, browser) => {
    const rows = [{ next: ['task1'] }, { prev: ['task0'] }, {}]
    const { p, props, changes, errors } = await tableFixture(base, browser, {
      fields: [
        ['next', 'relation', [], { target: 'worklog', mirror: 'prev' }],
        ['prev', 'relation', [], { target: 'worklog', mirror: 'next', single: true }],
      ],
      rows, view: { layout: 'board', group: 'next' },
    })
    try {
      const busy = p.locator('.card-section').filter({ has: p.locator('.group-label[data-group-key="table:task1"]') })
      await busy.locator('.record-card').waitFor()
      assert.equal(await busy.locator('.card-add, .group-heading .icon-btn').count(), 0)
      assert.equal(await p.locator('.card-add').count(), 1)
      const source = p.locator('.record-card[data-row="task2"]')
      const dataTransfer = await p.evaluateHandle(() => new DataTransfer())
      await source.dispatchEvent('dragstart', { dataTransfer })
      await busy.dispatchEvent('dragover', { dataTransfer })
      assert.ok(!(await busy.evaluate(el => el.classList.contains('drop-over'))))
      await busy.dispatchEvent('drop', { dataTransfer })
      await p.locator('.toast', { hasText: /已有记录占用|one allowed record/ }).waitFor()
      await source.dispatchEvent('dragend', { dataTransfer })
      assert.deepEqual(await props(), rows)
      assert.deepEqual(changes, [])
      assert.deepEqual(errors, [])
    } finally {
      await p.close()
    }
  }))

test('database search matches the rendered date, money, percentage and calculation error', async () =>
  withWorkspace(async (base, browser) => {
    const { p, cell, errors } = await tableFixture(base, browser, {
      fields: [
        ['due', 'date', [], { dateFormat: 'long' }],
        ['cost', 'number', [], { format: 'CNY' }],
        ['rate', 'number', [], { format: 'percent' }],
        ['total', 'formula', [], { formula: '1 / prop("rate")' }],
      ],
      rows: [
        { due: '2026-06-15', cost: 12345, rate: 0.5 },
        { due: '2026-06-16', cost: 30, rate: 0 },
      ],
    })
    try {
      const samples = []
      for (const [index, column] of [[0, 'due'], [0, 'cost'], [0, 'rate'], [1, 'total']]) {
        samples.push([index, (await cell(index, column).innerText()).trim()])
      }
      assert.deepEqual(samples.map(([, label]) => label), ['2026年6月15日', '¥12,345.00', '50%', '计算结果无效'])
      await p.locator('.database .search-action').first().click()
      const field = p.locator('.db-search input')
      for (const [index, text] of samples) {
        await field.fill('no-results')
        await cell(index, 'cost').waitFor({ state: 'hidden' })
        await field.fill(text)
        await cell(index, 'cost').waitFor()
        assert.equal(await cell(1 - index, 'cost').count(), 0, text)
      }
      assert.deepEqual(errors, [])
    } finally {
      await p.close()
    }
  }))

test('formula cells and previews render only the selected marks, with plain searchable text', async () =>
  withWorkspace(async (base, browser) => {
    const formula = 'style(match(prop("note"), "[0-9]+").first(), "b", "red", "yellow_background") + " 号"'
    const { p, cell, errors, reload } = await tableFixture(base, browser, {
      fields: [['note', 'text'], ['result', 'formula', [], { formula }]],
      rows: [{ note: '项目42' }, { note: '项目71' }],
    })
    try {
      const result = cell(0, 'result')
      assert.equal(await result.innerText(), '42 号')
      assert.equal(await result.locator('.color-red strong').textContent(), '42')
      assert.equal(await result.locator('.color-yellow.bg-mark').textContent(), '42')
      assert.equal(await result.getAttribute('aria-label'), 'result 42 号')
      await p.locator('.head-cell[data-col=result] .head-name').first().click()
      await p.locator('#pop .item').filter({hasText:'编辑属性'}).first().click()
      await p.locator('#pop .item').filter({hasText:'编辑公式'}).first().click()
      const draft = p.locator('#dialog .formula-textarea')
      await draft.fill('style("<em>只显示原文</em>", "c", "blue")')
      const preview = p.locator('#dialog .formula-result')
      assert.equal(await preview.locator('code').textContent(), '<em>只显示原文</em>')
      assert.equal(await preview.locator('em').count(), 0)
      await p.keyboard.press('Escape')
      await reload()
      await p.locator('.database .search-action').first().click()
      await p.locator('.db-search input').fill('42 号')
      await cell(1, 'result').waitFor({state:'hidden'})
      assert.equal(await result.innerText(), '42 号')
      assert.deepEqual(errors, [])
    } finally {
      await p.context().close()
    }
  }))
