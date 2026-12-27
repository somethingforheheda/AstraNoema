import assert from 'node:assert/strict'
import test from 'node:test'
import { SUMMARY_DEFER_THRESHOLD, TableSummaryManager, hasActiveSummary } from '../../public/database-summary.js'
import { col, createDB, newPage, row, workspace } from '../../public/model.js'
import { formatNumber } from '../../public/properties.js'

// The production controller and formatters run against a small DOM and frame queue.
function fixture(t) {
  class Element extends EventTarget {
    children = []
    dataset = {}
    style = {}
    attributes = new Map()
    isConnected = true
    setAttribute(key, value) { this.attributes.set(key, String(value)) }
    getAttribute(key) { return this.attributes.get(key) }
    get textContent() { return this.children.map(v => typeof v === 'string' ? v : v.textContent).join('') }
    set textContent(text) { this.children = [text] }
    append(...nodes) {
      for (const node of nodes) {
        if (node instanceof Element) node.parentElement = this
        this.children.push(node)
      }
    }
    replaceWith(next) {
      const siblings = this.parentElement.children
      siblings[siblings.indexOf(this)] = next
      next.parentElement = this.parentElement
      this.isConnected = false
    }
  }
  const frames = new Map()
  let seq = 0
  const globals = {
    Node: Element,
    document: { createElement: () => new Element() },
    requestAnimationFrame: callback => { frames.set(++seq, callback); return seq },
    cancelAnimationFrame: id => frames.delete(id),
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
    globalThis[key] = value
  }
  const doc = workspace(), page = newPage('Scratch')
  doc.pages[page.id] = page
  const amount = col('number', 'Amount', 120, { format: 'USD' })
  const cols = [col('title', 'Name'), amount, col('text', 'Unused')]
  const b = createDB(doc, page, 'Sales', cols)
  page.blocks = [b]
  const db = doc.dbs[b.db], v = b.views[0]
  const rows = [3, 4].map(n => row(doc, db, String(n), { [amount.id]: n }))
  const ctx = { db, v, cols, configLocked: true }
  const manager = new TableSummaryManager(() => {})
  t.after(() => manager.destroy())
  return { manager, doc, ctx, rows, amount, frames }
}

test('only configured visible columns have controls and filtered-empty counts remain visible', t => {
  const { manager, doc, ctx, amount } = fixture(t)
  ctx.v.calc = { hidden: 'count', [amount.id]: 'none' }
  assert.equal(hasActiveSummary(ctx.cols, ctx.v), false)
  ctx.v.calc[amount.id] = 'count'
  assert.equal(hasActiveSummary(ctx.cols, ctx.v), true)
  const metrics = { frozenCount: 0, gutterWidth: 0, totalWidth: 600 }
  const footer = manager.createFooter({ kind: 'summary', rows: [] }, metrics)
  manager.syncFooter(footer, ctx, doc, metrics, { mountedIndices: [0, 1, 2] })
  assert.deepEqual([...footer.colMap.keys()], [1])
  assert.ok(footer.colMap.get(1).textContent.endsWith('0'))
  delete ctx.v.calc[amount.id]
  assert.equal(hasActiveSummary(ctx.cols, ctx.v), false)
})

test('switching a mounted summary from sum to count updates value, label and number format', t => {
  const { manager, doc, ctx, rows, amount } = fixture(t)
  const metrics = { frozenCount: 1, gutterWidth: 0, totalWidth: 600 }
  const visible = { mountedIndices: [0, 1, 2] }
  const footer = manager.createFooter({ kind: 'summary', rows }, metrics)
  const update = mode => {
    ctx.v.calc[amount.id] = mode
    manager.syncFooter(footer, ctx, doc, metrics, visible)
    return footer.colMap.get(1)
  }
  const sum = update('sum')
  assert.deepEqual([...footer.colMap.keys()], [0, 1])
  assert.equal(sum.disabled, true)
  assert.notEqual(formatNumber(7, amount), '7')
  assert.ok(sum.textContent.endsWith(formatNumber(7, amount)))
  assert.ok(sum.getAttribute('aria-label').endsWith(formatNumber(7, amount)))
  const count = update('count')
  assert.ok(count.textContent.endsWith('2'))
  assert.ok(count.getAttribute('aria-label').endsWith(' 2'))
  assert.equal(sum.isConnected, false)
})

test('large summaries publish the requested result and discard work after teardown', t => {
  const { manager, doc, ctx, rows, amount, frames } = fixture(t)
  const many = Array.from({ length: SUMMARY_DEFER_THRESHOLD + 1 }, () => rows[0])
  const button = manager.buildCell(doc, ctx, amount, 1, many, 'sum')
  assert.ok(button.textContent.endsWith('…'))
  for (let i = 0; i < 50 && frames.size; i++) {
    const pending = [...frames.values()]
    frames.clear()
    for (const frame of pending) frame()
  }
  assert.ok(button.textContent.endsWith(formatNumber(many.length * 3, amount)))
  const cancelled = manager.buildCell(doc, ctx, amount, 1, many, 'avg')
  const pending = [...frames.values()]
  assert.ok(pending.length)
  manager.destroy()
  assert.equal(frames.size, 0)
  for (const frame of pending) frame()
  assert.ok(cancelled.textContent.endsWith('…'))
})
