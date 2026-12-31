// TZ=Asia/Shanghai node --expose-gc bench/database-search.mjs [baseline.mjs]
// For a paired comparison, save public/db-query.js as baseline.mjs before rebuilding.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { cell, col, createDB, display, newPage, query, trashed, workspace } from '../public/model.js'

const baseline = process.argv[2] && await import(pathToFileURL(process.argv[2]).href)
const queries = ['未命中词', '999999998', '¥11.50', '2026年6月15日']
const rounds = 7
const results = []
function fixture(count) {
  const doc = workspace(), host = newPage('Overview')
  doc.pages[host.id] = host
  const columns = [col('title'), col('number', 'Price', 128, { format: 'CNY' }), col('number', 'Count'),
    col('date', 'Due', 128, { dateFormat: 'long' }), col('created', 'Created'),
    col('formula', 'Total', 128, { formula: 'prop("Price") * prop("Count")' })]
  const db = doc.dbs[createDB(doc, host, 'Test', columns).db]
  for (let i = 0; i < count; i++) {
    const id = 'r' + i, created = 1778607045000 + i * 1000
    doc.pages[id] = { id, title: '任务 ' + i, db: db.id, parent: host.id, created, updated: created,
      props: { [columns[1].id]: i * 11.5, [columns[2].id]: i % 8, [columns[3].id]: '2026-06-15' } }
    db.order.push(id)
  }
  assert.equal(cell(doc, doc.pages.r3, columns[5]), 103.5)
  return { doc, db }
}

function probe(count, term, before) {
  const { doc, db } = fixture(count)
  const run = before
    ? search => baseline.queryDatabase(doc, db, {}, { cell, display, trashed }, { search })
    : search => query(doc, db, {}, search)
  run('') // Build the row index, but do not prime any search or label cache.
  globalThis.gc?.()
  const start = performance.now()
  const rows = run(term)
  const ms = performance.now() - start
  if (term === '¥11.50') assert.deepEqual(rows.map(p => p.id), ['r1'])
  else if (term === '2026年6月15日') assert.deepEqual(rows.map(p => p.id), db.order)
  else assert.equal(rows.length, 0)
  return ms
}

for (const count of [10000, 50000]) {
  for (const term of queries) {
    const samples = { before: [], current: [] }
    for (let i = 0; i <= rounds; i++) {
      for (const before of baseline ? [i % 2 === 0, i % 2 !== 0] : [false]) {
        const ms = probe(i ? count : 1000, term, before)
        if (i) samples[before ? 'before' : 'current'].push(+ms.toFixed(2))
      }
    }
    const median = data => data.slice().sort((a, b) => a - b)[rounds >> 1]
    results.push({ count, term, beforeMs: median(samples.before), currentMs: median(samples.current), samples })
  }
}
console.log(JSON.stringify({ node: process.version, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  rounds, gc: !!globalThis.gc, results }, null, 2))
