import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

Object.defineProperty(globalThis, 'location', {
  value: { pathname: '/', origin: 'http://127.0.0.1' },
  configurable: true,
})
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: () => null, setItem: () => {} },
  configurable: true,
})

const bundled = await build({
  entryPoints: ['client/sidebar-space-drop.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { canMovePageToSpace, countSubpages } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64')
)

const page = (id, extra = {}) => ({
  id,
  parent: null,
  title: id,
  blocks: [],
  props: {},
  ...extra,
})

const space = (id, extra = {}) => ({
  id,
  name: 'Space ' + id,
  role: 4,
  kind: 'space',
  visibility: 'private',
  default_role: 4,
  owner: 'u1',
  admin: false,
  users: {},
  requests: [],
  requested: false,
  ...extra,
})

const baseInput = () => ({
  page: page('p1'),
  space: space('s1'),
  canCreate: true,
  isPublic: false,
  isEnded: false,
  isOwner: true,
  pageRole: 5,
  isTrashed: false,
  currentArea: 'mine',
})

test('canMovePageToSpace allows owned root pages into editable teamspaces from private, shared or another space', () => {
  assert.equal(canMovePageToSpace(baseInput()), true)
  assert.equal(canMovePageToSpace({ ...baseInput(), currentArea: undefined }), true)
  assert.equal(canMovePageToSpace({ ...baseInput(), currentArea: 'shared' }), true)
  assert.equal(canMovePageToSpace({ ...baseInput(), currentArea: 's_other' }), true)
  assert.equal(canMovePageToSpace({ ...baseInput(), space: space('s1', { role: 5 }) }), true)
})

test('canMovePageToSpace rejects unauthorized, non-root, db-row, trashed, group, guest and same-space drops', () => {
  assert.equal(canMovePageToSpace({ ...baseInput(), page: undefined }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), space: undefined }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), space: space('s1', { role: 1 }) }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), space: space('s1', { role: 3 }) }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), space: space('g1', { kind: 'group', role: 5 }) }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), isOwner: false }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), pageRole: 4 }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), canCreate: false }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), isPublic: true }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), isEnded: true }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), page: page('child', { parent: 'p1' }) }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), page: page('row1', { db: 'db1' }) }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), isTrashed: true }), false)
  assert.equal(canMovePageToSpace({ ...baseInput(), currentArea: 's1' }), false)
})

test('countSubpages counts nested non-database descendants and tolerates parent cycles', () => {
  const all = [
    page('root'),
    page('c1', { parent: 'root' }),
    page('c2', { parent: 'root' }),
    page('g1', { parent: 'c1' }),
    page('row', { parent: 'root', db: 'db1' }),
    page('other'),
    page('other_child', { parent: 'other' }),
  ]
  assert.equal(countSubpages(all, 'root'), 3)
  assert.equal(countSubpages(all, 'other'), 1)
  assert.equal(countSubpages(all, 'c2'), 0)

  const cyclic = [
    page('a', { parent: 'b' }),
    page('b', { parent: 'a' }),
  ]
  assert.equal(countSubpages(cyclic, 'a'), 1)
})
