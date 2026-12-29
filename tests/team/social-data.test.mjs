import assert from 'node:assert/strict'
import test from 'node:test'
import { discussionData, feedData, inboxRows } from '../../client/social-data.ts'

const root = {
  id: 'entry', author: 'user', name: 'Reader', body: 'Message', created: 123, resolved: 0, published: false,
  parent: null, bid: null, quote: null, proposal: null, portrait: null, reactions: {},
}

test('discussion payloads preserve missing, stale and zero offsets, and nullable collaborator photos', () => {
  const anchored = { ...root, id: 'anchored', bid: 'b', quote: 'Text', offset: 0,
    proposal: { text: '', status: 'pending' }, reactions: { like: { count: 3, mine: true } } }
  const stale = { ...anchored, id: 'stale', offset: null, resolved: true }
  const data = discussionData({
    watch: null, people: [{ id: 'p', name: 'Reviewer', portrait: null }], items: [root, anchored, stale],
  })
  assert.equal(data.watch, 'mentions')
  assert.deepEqual(data.people, [{ id: 'p', name: 'Reviewer', kind: '', portrait: undefined }])
  assert.deepEqual(data.items.map(item => item.offset), [undefined, 0, null])
  assert.equal(data.items[1], anchored)
  for (const watch of ['mentions', 'all', 'comments', 'off']) {
    assert.deepEqual(discussionData({ items: [], watch }), { items: [], watch, people: [] })
  }
})

test('incomplete discussion replies and invalid reaction, proposal or subscription data fail before publication', () => {
  for (const bad of [null, {}, { items: [null] }, { items: [], people: [null] }, { items: [], watch: 'extra' }])
    assert.throws(() => discussionData(bad), /讨论/)
  for (const fields of [{ bid: [] }, { offset: -1 }, { offset: '0' }, { resolved: 2 }, { body: {} },
    { proposal: { text: 'ok', status: 'invalid' } }, { reactions: { like: { count: '3', mine: true } } }])
    assert.throws(() => discussionData({ items: [{ ...root, ...fields }] }), /讨论/)
})

test('a split comment requires ordered, nonempty Unicode parts and cannot accept a suggestion', () => {
  const a = { bid: 'a', offset: 8, length: 2 }, b = { bid: 'b', offset: 0, length: 1 }
  const span = { ...root, bid: 'a', quote: '星📚念', offset: null, parts: [a, b] }
  assert.equal(discussionData({ items: [span] }).items[0], span)
  for (const parts of [null, [], [a], [a, a], [b, a], [a, { ...b, offset: 1 }],
    [a, { ...b, length: 0 }], [a, { ...b, length: 2 }], [{ ...a, offset: -1 }, b]]) {
    assert.throws(() => discussionData({ items: [{ ...span, parts }] }), /讨论/)
  }
  for (const fields of [{ offset: 8 }, { proposal: { text: '改写', status: 'pending' } }])
    assert.throws(() => discussionData({ items: [{ ...span, ...fields }] }), /讨论/)
})

test('feed supports chat without a page, null messages and optional reminder ids', () => {
  const notice = { id: 'n', name: 'Automation', pid: null, cid: null, chat: 'chat', kind: 'agent',
    due: null, msg: null, created: 123, seen: 0, archived: false }
  const upcoming = [{ pid: 'p', due: 456, msg: 'Read' }]
  assert.deepEqual(feedData({ inbox: [notice], upcoming }), { inbox: [notice], upcoming })
  assert.deepEqual(feedData({ inbox: [], upcoming: null }), { inbox: [], upcoming: [] })
  for (const fields of [{ chat: {} }, { seen: 'yes' }, { due: 'soon' }, { msg: 2 }])
    assert.throws(() => inboxRows([{ ...notice, ...fields }]), /收件箱/)
  assert.throws(() => feedData({ inbox: [], upcoming: [{ ...upcoming[0], id: 4 }] }), /提醒/)
})
