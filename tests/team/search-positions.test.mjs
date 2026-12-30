import assert from 'node:assert/strict'
import test from 'node:test'
import { TextIndex } from '../../client/search-core.ts'
import { pagePositions } from '../../client/search-cache.ts'
import { decodePositions, encodePositions, openPositions, positionLimit, positionScope, positions } from '../../client/search-positions.ts'

const token = 'user|example'
const scope = positionScope('site|/|user', token, 7)
const encode = (text, id='p', version=4) => encodePositions(scope, id, version, text)
const decode = (data, id='p', version=4) => decodePositions(scope, id, version, data)

test('derived positions are bounded and tied to the saved page, revision, user, lease and access generation', () => {
  const original = '跑步经验与生活 · Q4-2026 直接定位到段落'
  const stored = encode(original)
  assert.ok(stored.length <= original.length * 1.25 + 5)
  assert.equal(stored.includes(original), false)
  assert.equal(openPositions(decode(stored)).bytes, positions(original.toLowerCase()))
  for (const other of [
    positionScope('site|/w/child|user', token, 7),
    positionScope('other|/|user', token, 7),
    positionScope('site|/|user', 'user|renewed', 7),
    positionScope('site|/|another', token, 7),
    positionScope('site|/|user', token, 8),
  ]) assert.equal(decodePositions(other, 'p', 4, stored), undefined)
  for (const bad of [null, {}, [], 'bad', stored.slice(1), stored+'x', stored.slice(0, 8)+'bad'])
    assert.equal(decode(bad), undefined)
  assert.equal(decode(stored, 'other'), undefined)
  assert.equal(decode(stored, 'p', 5), undefined)
  assert.equal(decode(stored, 'p', 4+2**32), undefined)
  assert.equal(encode(''), undefined)
  assert.equal(encode('文'.repeat(positionLimit+1)), undefined)
  assert.equal(encode('İ'.repeat(positionLimit/2+1)), undefined)
})

test('only self-contained confirmed prose contributes positions', () => {
  const page = { id:'p', blocks:[{html:'  <b>第一</b>行  '},{html:'末章',caption:'注释'}] }
  assert.equal(openPositions(decode(pagePositions(scope, page, 4))).bytes, positions('第一行 末章 注释'))
  for (const fields of [
    { db:'source' }, { database:true }, { template:true }, { trash:123 },
    { blocks:[] }, { blocks:[{db:'source',html:'link'}] }, { blocks:[{cells:[['Cell']]}] },
    { blocks:[{html:'<a data-ref="other">Rename me</a>'}] },
    { blocks:[{html:'<span data-bl-private="0">Hidden</span>'}] },
  ]) assert.equal(pagePositions(scope, {...page,...fields}, 4), undefined)
  const hidden={id:'parent',trash:1}
  assert.equal(pagePositions(scope, {...page,parent:'parent'}, 4, {pages:{parent:hidden}}), undefined)
})

function query(index, term, ranked, corpus) {
  const candidates = []
  const direct = index.search(term, ranked, candidates)
  if (!candidates.length) return direct
  assert.deepEqual(direct, [])
  index.set(candidates.map(id=>[id, corpus.get(id) ?? null]))
  return index.search(term, ranked)
}
test('exact, ranked and prefix hits match a complete scan, including Unicode and intentional collisions', () => {
  const corpus = new Map([
    ['a','周末去海边 🚄 评审 评审 评审，第 2 项'],
    ['b','编译 v2.3.4 评审 评审'],
    ['c','周末去海边 🚄 评审'],
    ['d','冬天'.repeat(400)+'评审'],
    ['e','İstanbul ΠΡΟΣ ΟΣ 🙂 ÁB 尾声'],
    ['f',''], ['g','海边 🚄'], ['z','季报AB'],
  ])
  const collision = Array.from({length:12000},(_,i)=>String.fromCharCode(0x4e00+i))
    .find(c=>c!=='周' && positions(c)===positions('周'))
  assert.ok(collision)
  corpus.set('x',collision+'末去海边')
  const reference = new TextIndex()
  reference.set([...corpus])
  for (const mode of [true,false]) {
    const index = new TextIndex()
    index.set([...corpus].map(([id,text]) => text && id !== 'c' ? [id,decode(encode(text,id),id),true] : [id,text]))
    const missing=[]
    assert.deepEqual(index.search('周末',mode,missing), [])
    assert.deepEqual(missing,['a','x'])
    for (const term of ['周','周末','周末去','周末','AB','🚄',' 海','v2.3','2.3.4','评审','评审，','İst','ΟΣ','Á','🙂','🙂 Á','尾','无结果',''])
      assert.deepEqual(query(index, term, mode, corpus), reference.search(term,mode), term)
  }
})

test('a late candidate, removed row or changed draft never contributes stale text to another reader', () => {
  const index = new TextIndex()
  index.set([['p', decode(encode('同一篇文章')), true]])
  const editing = index.fork(true).fork()
  const candidate = []
  editing.search('文章', true, candidate)
  assert.deepEqual(candidate,['p'])
  editing.set([['p','刚输入的文字']])
  assert.deepEqual(editing.search('文章'),[])
  const reader = index.fork(true).fork()
  assert.deepEqual(query(reader, '刚输入', true, new Map()),[])
  assert.deepEqual(query(reader, '文章', true, new Map([['p','同一篇文章']])),[['p',3]])
  assert.deepEqual(query(index.fork(), '文章', true, new Map()),[])
})

test('certified repeated Han units keep exact offsets, ranking and prefix order without refetching every page', () => {
  const docs = [['long','月报'.repeat(8000)],['other','季报'.repeat(40)],['short','月报'.repeat(10)]]
  const ordinary = new TextIndex(), cached = new TextIndex()
  ordinary.set(docs)
  cached.set(docs.map(([id,text])=>[id,decode(encode(text,id),id),true]))
  for (const ranked of [true,false]) {
    for (const term of ['月','月报','报','报月','季报']) {
      const candidates = []
      assert.deepEqual(cached.search(term,ranked,candidates),ordinary.search(term,ranked))
      assert.deepEqual(candidates,[])
    }
  }
  const collision=Array.from({length:8192},(_,i)=>String.fromCharCode(0x4e00+i))
    .find(c=>c!=='月' && positions(c)===positions('月'))
  const tricky = '月报'.repeat(10) + collision.repeat(3) + '季报'
  const filter = new TextIndex()
  filter.set([['p',decode(encode(tricky)),true]])
  const requested = []
  assert.deepEqual(filter.search('月季',true,requested), [])
  assert.deepEqual(requested,['p'])
  assert.deepEqual(query(filter,'月季',true,new Map([['p',tricky]])),[])
})
