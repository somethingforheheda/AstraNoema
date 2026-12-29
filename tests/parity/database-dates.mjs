import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { withWorkspace } from './browser.mjs'
import { tableFixture, center } from './database-fixture.mjs'

for (const layout of ['calendar', 'timeline'])
  test('New ' + layout + ' record after removing the original date column', async () =>
    withWorkspace(async (base, browser) => {
      const { p, sync, errors, save, reload } = await tableFixture(base, browser, {
        fields: [['due', 'date']],
        rows: [{}],
        view: { name: 'Rows' },
        extraViews: [{ id: 'days', name: 'Plan', layout, date: 'due' }],
      })
      try {
        const waitSave = async (loc) => Promise.all([save(), loc.click()])
        await p.locator('.db-head .db-tail button').first().click()
        await waitSave(p.locator('#pop .item').filter({ hasText: /^(日期|Date)$/ }))
        await p.keyboard.press('Escape')
        const alternate = (await sync()).dbs.worklog.columns.find(
          (c) => c.type === 'date' && c.id !== 'due',
        )
        assert.ok(alternate)
        await p.locator('.head-cell[data-col="due"] .head-name').click()
        await p
          .locator('#pop .item')
          .filter({ hasText: /删除属性|Delete property/ })
          .click()
        await waitSave(p.locator('#dialog .modal-foot button').filter({ hasText: /删除|Delete/ }))
        assert.ok(!(await sync()).dbs.worklog.columns.some((c) => c.id === 'due'))
        const select = p.locator('.view-tab').filter({ hasText: 'Plan' })
        await select.click()
        const calendar = layout === 'calendar'
        const target = calendar
          ? p.locator('.month-cell:not(.adjacent)').nth(10)
          : p.locator('.time-day').nth(10)
        await target.hover()
        const chosen = await target.getAttribute(calendar ? 'data-day' : 'data-tip')
        assert.ok(chosen && chosen.endsWith('-11'), chosen)
        await waitSave(calendar ? target.locator('.date-number button') : target)
        const d = await sync()
        assert.equal(d.dbs.worklog.order.length, 2)
        const id = d.dbs.worklog.order.find((r) => r !== 'task0')
        const value = d.pages[id].props[alternate.id]
        assert.equal(value, chosen)
        assert.deepEqual(errors, [])
        await reload()
        if (await p.locator('.db-head').count()) await select.click()
        const event = p.locator(
          (calendar ? '.record-calendar' : '.time-row') +
            '[data-row="' +
            id +
            '"]' +
            (calendar ? '' : ' .time-entry'),
        )
        await event.waitFor()
        if (calendar) assert.equal(await event.getAttribute('data-start'), chosen)
        else assert.equal(await event.evaluate((b) => b.style.gridColumnStart), '12')
      } finally {
        await p.context().close()
      }
    }),
  )

const month = new Date()
const key = (n) =>
  month.getFullYear() +
  '-' +
  String(month.getMonth() + 1).padStart(2, '0') +
  '-' +
  String(n).padStart(2, '0')
const dateAt = (x, y) => ({ start: key(x) + 'T09:00', end: key(y) + 'T17:00' })
const due = {
  fields: [['due', 'date']],
  rows: [{ due: dateAt(5, 7) }, { due: { start: key(3), end: key(12) } }],
  view: { layout: 'timeline', date: 'due' },
}
async function shift(p, index, edge, days, abort = '') {
  const row = p.locator('.time-row[data-row=task' + index + ']')
  const track = row.locator('.time-track'),
    bar = row.locator('.time-entry')
  const target = edge ? bar.locator('.time-handle.' + edge) : bar
  const [x, y] = await center(target)
  const width = (await track.boundingBox()).width / (await p.locator('.time-day').count())
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + width * days, y, { steps: 9 })
  const tip = p.locator('.timeline-resize-tip')
  const shown = await tip.count()
  if (abort === 'Escape') await p.keyboard.press('Escape')
  if (abort === 'blur') await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  if (abort === 'outside') await p.mouse.move(8, 8)
  const last = await tip.count()
  const endWidth = (await track.boundingBox()).width / (await p.locator('.time-day').count())
  await p.mouse.up()
  assert.ok(Math.abs(endWidth - width) < 0.5, 'a one-day bar must not change the scale')
  return { shown, last, width }
}
for (const [mode, edge, delta, expected] of [
  ['Escape', 'right', 2, dateAt(5, 7)],
  ['outside', 'left', 1, dateAt(5, 7)],
  ['blur', 'right', 1, dateAt(5, 7)],
  ['right', 'right', -2, dateAt(5, 5)],
  ['left', 'left', 2, dateAt(7, 7)],
  ['move', '', 1, { start: key(4), end: key(13) }],
  ['away', '', 8, { start: key(11), end: key(20) }],
  ['resize', 'right', 2, dateAt(5, 9)],
  ['wide', 'right', 2, dateAt(5, 9)],
  ['earlier', '', -1, { start: key(2), end: key(11) }],
])
  test('Timeline ' + mode, async () =>
    withWorkspace(async (base, browser) => {
      const { p, props, changes, errors, reload, save } = await tableFixture(base, browser, due)
      try {
        const i = edge ? 0 : 1,
          abort = ['outside', 'Escape', 'blur'].includes(mode)
        if (mode === 'wide') await p.setViewportSize({ width: 2600, height: 900 })
        const pending = abort ? null : save()
        const preview = await shift(p, i, edge, delta, mode)
        if (pending) await pending
        else await delay(600)
        const actual = (await props())[i].due
        assert.deepEqual(actual, expected)
        assert.deepEqual(changes, abort ? [] : [['task' + i]])
        if (edge) assert.equal(preview.shown, 1)
        if (abort && mode !== 'outside') assert.equal(preview.last, 0)
        assert.deepEqual(errors, [])
        assert.equal(await p.locator('.timeline-resize-tip').count(), 0)
        await reload()
        const bar = p.locator('.time-row[data-row=task' + i + '] .time-entry')
        await bar.waitFor()
        const ends = await bar.evaluate((b) => [
          Number(b.style.gridColumnStart),
          Number(b.style.gridColumnEnd),
        ])
        assert.deepEqual(ends, [
          Number(expected.start.slice(8, 10)) + 1,
          Number(expected.end.slice(8, 10)) + 2,
        ])
      } finally {
        await p.context().close()
      }
    }),
  )

test('range endpoints stay editable and a missing bulk target is never silently ignored',async()=>withWorkspace(async(base,browser)=>{
  const { p, props, cell, changes, errors, save, reload, send }=await tableFixture(base,browser,{
    fields:[['due','date']],
    rows:[{due:{start:'2026-12-13',end:'2026-12-16'}},{due:'2026-12-18'}],
  })
  p.setDefaultTimeout(5500)
  await cell(0,'due').click()
  const picker=p.locator('#pop .date-pop')
  await picker.locator('.date-inputs input').first().fill('')
  const pending=save()
  await picker.getByText('完成',{exact:true}).click()
  await pending
  await reload()
  assert.equal((await props())[0].due,'2026-12-16')
  for(const id of ['task0','task1'])
    await p.locator('.db-row[data-row="'+id+'"] .row-selector input').click({force:true})
  await p.locator('.bulk-bar button',{hasText:'编辑属性'}).click()
  await p.locator('#pop .item',{hasText:'due'}).click()
  await picker.waitFor()
  const s=await send('sync')
  const peer={...s.doc.pages.task1,trash:Date.now(),removedAt:Date.now()}
  await send('commit',{since:s.rev,access:s.access,request:randomUUID(),
    versions:{pages:{task1:s.versions.pages.task1},dbs:{}},delta:{pages:{task1:peer}}})
  await p.locator('.db-row[data-row=task1]').waitFor({state:'detached'})
  const before=changes.length
  await picker.locator('.day[data-tip="2026-12-26"]').click()
  await p.locator('#toast',{hasText:'所选记录已变更'}).waitFor()
  assert.equal(changes.length,before)
  assert.equal((await props())[0].due,'2026-12-16')
  assert.deepEqual(errors,[])
}))
