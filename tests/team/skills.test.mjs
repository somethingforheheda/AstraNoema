import { test } from 'node:test'
import assert from 'node:assert/strict'
import { orderedSkills, asDraft, validateSkill, locations } from '../../client/skill-model.ts'
import { orderWriter } from '../../client/skill-order.ts'

const built = { id: 'proof', name: '校对', builtin: true, options: {}, prompt: '校对原文' }
const mine = { id: 'p', name: '周报', owner: true, prompt: '  第一行  \n\n第二行  ', members: ['writer'],
  options: { skillName: 'updates', page: false, meeting: true } }

test('skill copies preserve Markdown and placement but start private, without the original identity', () => {
  const copy = asDraft(mine, true)
  assert.deepEqual(copy.members, [])
  assert.equal(copy.id, undefined)
  assert.equal(copy.workspace, false)
  assert.equal(copy.prompt, mine.prompt)
  assert.equal(copy.options.skillName, '')
  assert.equal(copy.options.page, false)
  const original = asDraft(mine)
  assert.deepEqual(original.members, mine.members)
  original.members.pop()
  assert.deepEqual(mine.members, ['writer'])
  assert.equal(asDraft({ ...mine, owner: false }).id, undefined)
  assert.equal(asDraft(built).id, undefined)
  assert.equal(locations(mine), '对话 · 会议')
})

test('skill editing keeps indentation and hard breaks, validates the slug and requires instructions', () => {
  assert.equal(validateSkill(mine).prompt, mine.prompt)
  assert.throws(() => validateSkill({ ...mine, name: ' ' }), /填写技能名称/)
  assert.throws(() => validateSkill({ ...mine, prompt: ' \n' }), /填写技能指令/)
  assert.throws(() => validateSkill({ ...mine, prompt: '长'.repeat(6001) }), /6000/)
  for (const slug of ['Upper', 'use--it', 'a'.repeat(65), '-a', 'a-', 'a b'])
    assert.throws(() => validateSkill({ ...mine, options: { skillName: slug } }), /标识/)
})

test('the same saved ordering works for a filtered list, deleted items and a new private skill', () => {
  const rewrite = { ...built, id: 'improve' }
  const entries = [built, rewrite, mine]
  assert.deepEqual(orderedSkills(entries, []), [mine, built, rewrite])
  assert.deepEqual(orderedSkills(entries, ['missing', 'improve', 'proof']), [rewrite, built, mine])
  assert.deepEqual(orderedSkills(entries.slice(1), ['p', 'proof', 'improve']), [mine, rewrite])
  assert.deepEqual(entries, [built, rewrite, mine])
})

test('repeated moves save in series, rollback uses last accepted order, retry remains available', async () => {
  const requests = [], rollbacks = []
  const queue = orderWriter(['a','b','c'], order => new Promise((resolve, reject) => {
    requests.push({ order, resolve, reject })
  }), (order, error) => rollbacks.push([order, error.message]))
  const first = ['b','a','c']
  const last = ['c','b','a']
  const writing = queue.write(first)
  queue.write(['b','c','a'])
  queue.write(last)
  assert.equal(requests.length, 1)
  requests[0].resolve()
  await Promise.resolve()
  assert.deepEqual(requests.map(r=>r.order), [first, last])
  requests[1].reject(Error('保存失败'))
  await writing
  assert.deepEqual(rollbacks, [[first, '保存失败']])
  const retry = queue.write(last)
  requests[2].resolve()
  await retry
  assert.equal(queue.settled(), undefined)
  assert.equal(rollbacks.length, 1)
})
