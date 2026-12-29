import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../../', import.meta.url))
const PW = 'sample-only-local'
const built = await build({
  entryPoints: [path.join(root, 'client/sync-contract.ts')],
  bundle: true,
  write: false,
  format: 'esm',
})
const { decodeSnapshot, identity, mergeAccess } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64')
)

async function startServer() {
  const probe = net.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((r) => probe.close(r))
  const origin = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(path.join(os.tmpdir(), 'boundless-sync-contract-'))
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  for (const k of ['BOUNDLESS_VAULT_KEY', 'BOUNDLESS_AI_URL', 'BOUNDLESS_REMOTE_MCP']) delete env[k]
  const bin = env.BOUNDLESS_TEAM_BIN
  const py = env.PYTHON || 'python3'
  const cmd = bin ? [path.resolve(bin), '--root', root, '--lab'] : [py, '-B', '-m', 'team']
  const child = spawn(cmd[0], [...cmd.slice(1), '--data', dir, '--port', String(port)], {
    env,
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  let err
  child.once('error', (e) => {
    err = e
  })
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill('SIGTERM')
      const t = setTimeout(() => child.kill('SIGKILL'), 8000)
      try {
        await done
      } finally {
        clearTimeout(t)
      }
    }
    await rm(dir, { recursive: true, force: true })
  }
  try {
    for (let i = 0; i < 120; i++, await delay(50)) {
      if (err) throw err
      assert.equal(child.exitCode, null, 'backend exited early')
      const res = await fetch(origin + '/mode.json', { signal: AbortSignal.timeout(1500) }).catch(() => null)
      if (!res?.ok) continue
      if (bin) assert.equal(res.headers.get('x-boundless-engine'), 'rust')
      assert.equal((await res.json()).ready, false)
      return { origin, stop }
    }
    throw new Error('backend unavailable')
  } catch (e) {
    await stop()
    throw e
  }
}

function client(origin) {
  const jar = new Map()
  const req = async (method, p, body, expect = 200) => {
    const headers = { Origin: origin, 'X-Boundless': '1' }
    const ck = [...jar]
      .filter(([, c]) => p.startsWith(c.path))
      .map(([k, c]) => `${k}=${c.value}`)
      .join('; ')
    if (ck) headers.Cookie = ck
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(origin + p, { method, headers, body: body ? JSON.stringify(body) : undefined })
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim())
      const i = pair.indexOf('='),
        name = pair.slice(0, i),
        value = pair.slice(i + 1)
      const cp = attrs.find((a) => /^path=/i.test(a))?.slice(5) || '/'
      if (!value || attrs.some((a) => /^max-age=0$/i.test(a))) jar.delete(name)
      else jar.set(name, { value, path: cp })
    }
    assert.equal(res.status, expect, `${method} ${p} -> ${res.status}`)
    return res.headers.get('content-type')?.includes('json') ? res.json() : res.text()
  }
  const post = (action, body = {}, px = '', expect = 200) =>
    req('POST', px + '/api/team', { action, ...body }, expect)
  const cur = (s) => ({ since: s.rev, access: s.access })
  return {
    get: (p, expect = 200) => req('GET', p, undefined, expect),
    post,
    me: async (px = '') => identity(await post('me', {}, px)),
    full: async (px = '') => decodeSnapshot(await post('sync', {}, px)),
    pull: async (s, px = '') => decodeSnapshot(await post('sync', cur(s), px), cur(s)),
    commit: async (s, delta, extra = {}, px = '') =>
      decodeSnapshot(
        await post('commit', { ...cur(s), versions: s.versions, delta, ...extra }, px),
        cur(s),
        true,
      ),
  }
}

const mkPage = (id, title, parent = null, extra = {}) => ({
  id,
  title,
  parent,
  props: {},
  blocks: [{ id: id + '_b1', type: 'text', html: title }],
  created: 1,
  updated: 1,
  ...extra,
})
const col = (id, type, name) => ({ id, type, name, width: 180, options: [] })

test('sync-contract validates live me/sync/commit responses and permission boundaries', async (t) => {
  const srv = await startServer()
  t.after(() => srv.stop())
  const [owner, member, guest, anon, solo, wsAnon] = Array.from({ length: 6 }, () => client(srv.origin))
  await owner.post('setup', { username: 'owner', name: 'Owner', password: PW })
  const oInit = await owner.full()
  await t.test('a warm reload reconciles sidebar versions without transferring unchanged documents', async () => {
    const cursor = { since: oInit.rev, access: oInit.access }
    const tabs = [{ id: 'init', name: 'Home', shortcuts: ['library'], sections: ['private'] }]
    const saved = await owner.post('sidebar-save', { version: 0, tabs })
    const fetchLayout = async (sidebarVersion) =>
      decodeSnapshot(await owner.post('sync', { ...cursor, sidebarVersion }), cursor)
    const restored = await fetchLayout(0)
    assert.equal(restored.full, false)
    assert.equal(restored.rev, cursor.since)
    assert.deepEqual(restored.doc.pages, {})
    assert.deepEqual(restored.sidebar, saved)
    assert.equal('sidebar' in (await fetchLayout(saved.version)), false)
    assert.equal('sidebar' in (await owner.pull(oInit)), false)
    const stale = await owner.post('sidebar-save', { version: 0, tabs }, '', 409)
    assert.deepEqual(stale.sidebar, saved)
    assert.equal(stale.access, cursor.access)
    assert.equal('doc' in stale, false)
  })
  const hostId = 'shared_host',
    privId = 'owner_priv',
    dbId = 'inline_db',
    rowId = 'db_row_1'
  const db = {
    id: dbId,
    title: 'Tasks',
    page: hostId,
    seq: 1,
    order: [rowId],
    templates: [],
    columns: [
      col('title', 'title', 'Name'),
      col('note', 'text', 'Note'),
      col('assignee', 'person', 'Assignee'),
    ],
  }
  const host = mkPage(hostId, 'Shared Host', null, {
    blocks: [
      { id: 'host_b1', type: 'text', html: 'Intro' },
      {
        id: 'host_db',
        type: 'database',
        db: dbId,
        views: [
          {
            id: 'v1',
            name: 'Table',
            layout: 'table',
            filters: [],
            sorts: [],
            hidden: [],
            widths: {},
            wrap: {},
            calc: {},
          },
        ],
      },
    ],
  })
  const row = mkPage(rowId, 'Row One', hostId, {
    db: dbId,
    num: 1,
    props: { note: 'locked-val', assignee: [oInit.user.id] },
  })
  await owner.commit(oInit, {
    // A child may have been created before the page it is moved into.
    pages: { [privId]: mkPage(privId, 'Private'), [rowId]: row, [hostId]: host },
    dbs: { [dbId]: db },
  })
  await owner.post('rules', {
    page: hostId,
    db: dbId,
    rules: { person: null, onlyAssigned: false, assigned: 3, columns: { note: { default: 1, grants: {} } } },
  })
  await owner.post('ai-policy', { page: hostId, deny: true })
  const join = async (c, username, inv) => {
    await c.post('join', {
      username,
      name: username,
      password: PW,
      invite: (await owner.post('invite', inv)).code,
    })
    return c.me()
  }
  const ownerEdit = async (id, patch, px = '') => {
    const h = await owner.full(px)
    return owner.commit(h, { pages: { [id]: { ...h.doc.pages[id], ...patch } } }, {}, px)
  }
  const openShare = async (c, page, opts, px = '') => {
    await owner.post('link', { page, ...opts }, px)
    const sp = px + '/s/' + (await owner.post('sharing', { page }, px)).public.code
    await c.get(sp + '/')
    return sp
  }

  let gHead, pHead, sharePath, wsPrefix, wHead
  await t.test('1. member: full sync, commit receipt, duplicate replay and incremental sync', async () => {
    const mMe = await join(member, 'alice', { kind: 'member', role: 4 })
    await owner.post('grant', { page: hostId, target: mMe.user.id, role: 4 })
    const oHead = await owner.full(),
      mHead = await member.full()
    assert.deepEqual(
      [
        mMe.user.kind,
        mMe.canCreate,
        mMe.workspace.isPrimary,
        Boolean(oHead.rules[dbId] && oHead.outgoing[hostId] && oHead.aiBlocked[hostId]),
      ],
      ['member', true, true, true],
    )
    assert.deepEqual(
      [
        privId in mHead.doc.pages,
        mHead.roles[hostId],
        mHead.dbRoles[dbId],
        mHead.records[rowId],
        mHead.schemaLocked[dbId],
        mHead.readOnly[dbId],
      ],
      [false, 4, 4, true, true, ['note']],
    )
    const edited = { ...mHead.doc.pages[hostId], title: 'Member Edited' }
    const ack = await member.commit(
      mHead,
      { pages: { [hostId]: edited } },
      { request: 'req_m1', label: 'edit' },
    )
    const dup = await member.commit(
      mHead,
      { pages: { [hostId]: edited } },
      { request: 'req_m1', label: 'edit' },
    )
    assert.deepEqual(
      [ack.full, dup.duplicate, dup.commit, (await member.pull(ack)).roles],
      [false, true, ack.commit, undefined],
    )
    await ownerEdit(privId, { title: 'Private Edited' })
    const oInc = await owner.pull(oHead)
    oHead.aiBlocked[privId] = true
    mergeAccess(oHead, oInc)
    assert.deepEqual(
      [oInc.full, oInc.doc.pages[hostId].title, oHead.aiBlocked[hostId], privId in oHead.aiBlocked],
      [false, 'Member Edited', true, false],
    )
  })
  await t.test('2. registered guest: granted page me, sync, commit and incremental pull', async () => {
    const gMe = await join(guest, 'bob', { kind: 'guest', page: hostId, role: 4 })
    gHead = await guest.full()
    assert.deepEqual(
      [
        gMe.user.kind,
        gMe.canCreate,
        gMe.spaces,
        gMe.people.length,
        privId in gHead.doc.pages,
        gHead.roles[hostId],
        gHead.dbRoles[dbId],
      ],
      ['guest', false, [], 1, false, 4, 4],
    )
    const gPage = structuredClone(gHead.doc.pages[hostId])
    gPage.blocks[0].html = 'Guest Edited'
    const gAck = await guest.commit(gHead, { pages: { [hostId]: gPage } }, { request: 'req_g1' })
    await ownerEdit(hostId, { title: 'Owner Update' })
    gHead = await guest.pull(gAck)
    assert.deepEqual([gAck.full, gHead.full, gHead.doc.pages[hostId].title], [false, false, 'Owner Update'])
  })
  await t.test('3. public share: anonymous me, sync, person readOnly and commit', async () => {
    sharePath = await openShare(anon, hostId, { role: 4, records: true, children: true })
    const pMe = await anon.me(sharePath)
    pHead = await anon.full(sharePath)
    assert.equal(pHead.doc.home, hostId, 'open the shared database page, not its first record')
    assert.deepEqual(
      [
        pMe.public,
        pMe.share,
        pMe.workspaces,
        pHead.outgoing,
        pHead.published,
        pHead.schemaLocked[dbId],
        [...pHead.readOnly[dbId]].sort(),
      ],
      [true, { records: true, children: true, general: false, noCreate: [] }, undefined, undefined, undefined, true, ['assignee', 'note']],
    )
    assert.deepEqual(pHead.share, pMe.share)
    const pPage = structuredClone(pHead.doc.pages[hostId])
    pPage.blocks[0].html = 'Public Edit'
    pHead = await anon.commit(pHead, { pages: { [hostId]: pPage } }, {}, sharePath)
    assert.equal(pHead.full, false)
  })
  await t.test('4. secondary workspace (/w/<wid>): me, sync, commit and public share', async () => {
    wsPrefix = '/w/' + (await owner.post('workspace-create', { name: 'Secondary', icon: 'S' })).id
    const wMe = await owner.me(wsPrefix)
    wHead = await owner.full(wsPrefix)
    const pid = wHead.doc.home
    const wAck = await owner.commit(
      wHead,
      { pages: { [pid]: { ...wHead.doc.pages[pid], title: 'Sub Edited' } } },
      {},
      wsPrefix,
    )
    const wIdle = await owner.pull(wAck, wsPrefix)
    const wShare = await openShare(wsAnon, pid, { role: 1, records: false, children: false }, wsPrefix)
    assert.deepEqual(
      [
        wMe.workspace.isPrimary,
        wMe.workspace.url,
        wMe.workspaces.length,
        wHead.doc.name,
        hostId in wHead.doc.pages,
        wAck.full,
        wIdle.roles,
        (await wsAnon.me(wShare)).workspace.url,
        (await wsAnon.full(wShare)).roles[pid],
      ],
      [false, wsPrefix + '/', 2, 'Secondary', false, false, undefined, wsPrefix + '/', 1],
    )
    await owner.post('link', { page: pid, role: 0 }, wsPrefix)
    wHead = await owner.full(wsPrefix)
  })
  await t.test('5. empty workspace: trash, purge all pages and verify full/incremental sync', async () => {
    const pid = wHead.doc.home
    const trashed = await owner.commit(
      wHead,
      { pages: { [pid]: { ...wHead.doc.pages[pid], trash: 123 } } },
      {},
      wsPrefix,
    )
    const purged = await owner.commit(trashed, { pages: { [pid]: null } }, {}, wsPrefix)
    const emptyFull = await owner.full(wsPrefix)
    assert.deepEqual(
      [
        trashed.full,
        trashed.doc.home,
        purged.full,
        purged.doc.pages,
        emptyFull.roles,
        (await owner.pull(emptyFull, wsPrefix)).full,
      ],
      [true, null, true, {}, {}, false],
    )
  })
  await t.test('6. standalone record without host page: records/dbRoles/commit incremental map', async () => {
    assert.equal((await join(solo, 'solo', { kind: 'guest', page: rowId, role: 3 })).user.kind, 'guest')
    const sHead = await solo.full(),
      sRow = sHead.doc.pages[rowId]
    assert.deepEqual(
      [
        Object.keys(sHead.doc.pages),
        sHead.doc.dbs,
        sHead.dbRoles,
        sHead.readOnly,
        sHead.schemaLocked,
        sHead.roles[rowId],
        sHead.records[rowId],
        sRow.db,
        sRow.parent,
        sRow.locked,
      ],
      [[rowId], {}, {}, {}, {}, 3, true, undefined, null, undefined],
    )
    const sAck = await solo.commit(sHead, { pages: { [rowId]: { ...sRow, title: 'Solo Row' } } })
    assert.deepEqual(
      [sAck.full, sAck.records[rowId], sAck.dbRoles, (await owner.full()).doc.pages[rowId].props.note],
      [false, true, {}, 'locked-val'],
    )
  })
  await t.test('7. public read-only, incremental map and permission downgrade (4 -> 1 -> 0)', async () => {
    await owner.post('link', { page: hostId, role: 1, records: true, children: false })
    const pRo = await anon.pull(pHead, sharePath)
    assert.equal(pRo.doc.home, hostId)
    await ownerEdit(hostId, { title: 'RO Inc' })
    const pRoInc = await anon.pull(pRo, sharePath)
    await owner.post('link', { page: hostId, role: 1, records: false, children: false })
    const pNoDb = await anon.pull(pRoInc, sharePath)
    await owner.post('link', { page: hostId, role: 0 })
    await anon.post('sync', {}, sharePath, 410)
    assert.deepEqual(
      [
        pRo.full,
        pRo.access > pHead.access,
        pRo.roles[hostId],
        pRo.doc.pages[hostId].locked,
        pRo.dbRoles[dbId],
        pRo.schemaLocked[dbId],
        pRoInc.full,
        pRoInc.roles[hostId],
        pNoDb.full,
        pNoDb.doc.dbs,
      ],
      [true, true, 1, true, 1, true, false, 1, true, {}],
    )
    const gId = (await guest.me()).user.id
    await owner.post('grant', { page: hostId, target: gId, role: 1 })
    const gDown1 = await guest.pull(gHead)
    await ownerEdit(hostId, { title: 'Guest RO Inc' })
    const gDown1Inc = await guest.pull(gDown1)
    mergeAccess(gDown1, gDown1Inc)
    await owner.post('grant', { page: hostId, target: gId, role: 0 })
    const gDown0 = await guest.pull(gDown1Inc)
    assert.deepEqual(
      [
        gDown1.full,
        gDown1.access > gHead.access,
        gDown1.roles[hostId],
        gDown1.doc.pages[hostId].locked,
        gDown1.dbRoles[dbId],
        gDown1.schemaLocked[dbId],
        gDown1Inc.full,
        gDown0.full,
        gDown0.access > gDown1Inc.access,
        gDown0.doc.pages,
        gDown0.doc.home,
      ],
      [true, true, 1, true, 1, true, false, true, true, {}, null],
    )
  })
})
