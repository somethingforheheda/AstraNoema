import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const source = await build({ entryPoints: ['client/y-document.ts'], bundle: true, write: false, format: 'esm' })
const { ActiveDocuments, encodeCommit, expandUpdates } = await import(
  'data:text/javascript;base64,' + Buffer.from(source.outputFiles[0].contents).toString('base64')
)

function page(html) {
  return { id: 'p', title: '标题', blocks: [{ id: 'first', type: 'text', html }] }
}
const versions = rev => ({ pages: { p: rev }, dbs: {} })
function commit(p, rev = 1) {
  return { access: 1, since: rev, versions: versions(rev), delta: { pages: { p } } }
}
function receipt({ base, text, fields }) {
  return {
    full: false, access: 1, versions: versions(base + 1), doc: { pages: {} },
    yjs: { p: { base, fields: fields?.update, text: Object.fromEntries(Object.entries(text).map(([k,e]) => [k,e.update])),
      continued: { 'b:first': text['b:first']?.continue }, retain: { 'b:first': true } } },
  }
}

test('UTF-16 changes preserve both splice boundaries and do not mutate drafts', () => {
  for (const [before, after] of [['a😀尾', 'a🌐尾'], ['x𐀀z', 'x𐐀z'], ['🦉', ''], ['', '中文😀'], ['<b>hi</b>', '<b>嗨</b>']]) {
    const pages = { p: page(before) }
    const body = commit(page(after))
    const patch = encodeCommit(body, pages).yjs.p
    assert.equal(expandUpdates(receipt(patch), pages, versions(1), 1).doc.pages.p.blocks[0].html, after)
    assert.deepEqual(body, commit(page(after)))
    assert.deepEqual(pages.p, page(before))
  }
})

test('insert, remove and reorder transmit only the changed interval and decode the exact page', () => {
  const orig = page('first')
  orig.blocks.push(...Array.from({ length: 2000 }, (_, i) => ({ id: 'b' + i, type: 'text', html: String(i) })))
  for (const op of ['add', 'remove', 'move']) {
    const next = structuredClone(orig)
    next.title += '!'
    next.icon = '🦉'
    if (op === 'add') next.blocks.splice(1000, 0, { id: 'new', type: 'text', html: '' })
    else if (op === 'remove') next.blocks.splice(1000, 3)
    else next.blocks.splice(1000, 0, next.blocks.splice(1003, 1)[0])
    const patch = encodeCommit(commit(next), { p: orig }).yjs.p
    assert.ok(JSON.stringify(patch).length < 1024)
    assert.deepEqual(expandUpdates(receipt(patch), { p: orig }, versions(1), 1).doc.pages.p, next)
  }
})

test('continued text requires a matching native checkpoint, revision and access epoch', () => {
  const cache = new ActiveDocuments()
  const a = page('a'), b = page('ab'), c = page('abc')
  const first = receipt(encodeCommit(commit(b), { p: a }, cache).yjs.p)
  expandUpdates(first, { p: a }, versions(1), 1, cache)
  const patch = encodeCommit(commit(c, 2), { p: b }, cache).yjs.p
  assert.equal(patch.text['b:first'].continue, true)
  assert.throws(() => expandUpdates(receipt(patch), { p: b }, versions(2), 1), /重新同步/)
  assert.throws(() => expandUpdates(receipt(patch), { p: b }, versions(1), 1, cache), /基线/)
  assert.throws(() => expandUpdates(receipt(patch), { p: b }, versions(2), 2, cache), /范围/)
  assert.deepEqual(expandUpdates(receipt(patch), { p: b }, versions(2), 1, cache).doc.pages.p, c)
  assert.equal(cache.read('p', 3, 2), undefined)
  assert.equal(cache.read('p', 3, 1), undefined)
})

test('initial pages, removals and changes without a baseline stay readable by legacy clients', () => {
  for (const body of [commit(page('new')), commit(null), { delta: { name: 'changed' } }])
    assert.equal(encodeCommit(body, {}), body)
})
