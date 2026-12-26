// Exercise the exact code bundled into the team client, without browser dependencies.
import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['client/team-cache.ts'],
  bundle: true,
  write: false,
  format: 'esm',
})
const { unpackRows, restoreSnapshot } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const makeRow = (id, version) => ({ id, version, value: { id, title: 'Note ' + id } })

test('team cache checks IDs, order and the version of every stored page or database', () => {
  const ids = ['b', 'a']
  const versions = { a: 1, b: 3 }
  const rows = [makeRow('a', 1), makeRow('b', 3)]
  const unpack = (records) => unpackRows(ids, versions, records, 3)
  assert.deepEqual(Object.keys(unpack(rows)), ids)
  for (const bad of [
    [rows[0]],
    [rows[0], rows[0]],
    [rows[0], makeRow('c', 3)],
    [rows[0], makeRow('b', 2)],
    [rows[0], { ...rows[1], value: { id: 'a' } }],
    [{ id: 'a' }, { id: 'b' }],
  ])
    assert.throws(() => unpack(bad))
  assert.throws(() => unpackRows(['a', 'a'], versions, rows, 3))
  assert.throws(() => unpackRows(ids, versions, rows, 2))
})

function state() {
  return {
    rev: 4,
    access: 7,
    pages: { a: { id: 'a', title: 'Before' }, b: { id: 'b' } },
    dbs: { tasks: { id: 'tasks' } },
    versions: { pages: { a: 3, b: 4 }, dbs: { tasks: 1 } },
    info: { roles: { a: 5, b: 5 }, dbRoles: { tasks: 4 } },
  }
}
function changes() {
  return {
    rev: 6,
    access: 7,
    full: false,
    roles: { a: 5 },
    dbRoles: { tasks: 4 },
    doc: { pages: { a: { id: 'a', title: 'After' } }, dbs: { tasks: { id: 'tasks', title: 'Now' } } },
    versions: { pages: { a: 5 }, dbs: { tasks: 6 } },
  }
}
const user = { user: { id: 'owner' }, public: false }
test('hydration applies both maps and the fresh identity but keeps unchanged items', () => {
  const result = restoreSnapshot(state(), changes(), user)
  assert.equal(result.doc.pages.a.title, 'After')
  assert.equal(result.doc.dbs.tasks.title, 'Now')
  assert.equal(result.doc.pages.b.id, 'b')
  assert.equal(result.roles.b, 5)
  assert.equal(result.versions.pages.b, 4)
  assert.equal(result.versions.dbs.tasks, 6)
  assert.equal(result.user.id, 'owner')
})
test('a stale, anonymous, mismatched or partial delta cannot be used to prime a write', () => {
  assert.throws(() => restoreSnapshot(state(), changes(), { ...user, public: true }))
  for (const patch of [
    { full: true },
    { access: 6 },
    { rev: 3 },
    { roles: {} },
    { dbRoles: {} },
    { versions: { pages: {}, dbs: {} } },
    { versions: { pages: { a: 4 }, dbs: { tasks: 6 } } },
    { versions: { pages: { a: 7 }, dbs: { tasks: 6 } } },
    { versions: { pages: { a: 5, b: 5 }, dbs: { tasks: 6 } } },
    { doc: { ...changes().doc, pages: { a: { id: 'b' } } } },
  ])
    assert.throws(() => restoreSnapshot(state(), { ...changes(), ...patch }, user))
})
