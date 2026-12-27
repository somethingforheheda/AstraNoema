import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, stat, truncate, unlink } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const PW = 'sample-only-local'
const OPT = { 'X-Boundless-Asset-Cache': '1' }
const OPT_CC = 'private, no-cache, must-revalidate'
const OPT_VARY = 'Cookie, X-Boundless-Asset-Cache'
const CACHE_HDRS = ['vary', 'x-boundless-cache-scope', 'x-boundless-access']
const EMPTY = Buffer.alloc(0)

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const scopeOf = (wid, uid) => sha256(`bn-asset-v1\n${wid}\n${uid}`)
const hdrs = (r, ...ks) => ks.map((k) => r.headers.get(k))
const bodyFor = (m, buf) => (m === 'GET' ? buf : EMPTY)

const PNG = Buffer.concat([
  Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
    'hex',
  ),
  Buffer.alloc(1290, 0x5a),
])
const BIN = Buffer.alloc(71817)
for (let i = 0; i < BIN.length; i++) BIN[i] = (i * 31 + (i >> 8) * 17 + 7) & 0xff

async function startServer() {
  const probe = net.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((r) => probe.close(r))
  const origin = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(path.join(os.tmpdir(), 'boundless-asset-contract-'))
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  for (const k of ['BOUNDLESS_VAULT_KEY', 'BOUNDLESS_AI_URL', 'BOUNDLESS_REMOTE_MCP']) delete env[k]
  const bin = env.BOUNDLESS_TEAM_BIN
  const cmd = bin ? [path.resolve(bin), '--root', root, '--lab'] : [env.PYTHON || 'python3', '-B', '-m', 'team']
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
      return { origin, dir, isRust: Boolean(bin), stop }
    }
    throw new Error('backend unavailable')
  } catch (e) {
    await stop()
    throw e
  }
}

function client(origin, isRust) {
  const jar = new Map()
  const raw = async (method, p, { headers = {}, body, expect } = {}) => {
    const reqHeaders = { Origin: origin, 'X-Boundless': '1', ...headers }
    const ck = [...jar]
      .filter(([, c]) => p.startsWith(c.path))
      .map(([k, c]) => `${k}=${c.value}`)
      .join('; ')
    if (ck) reqHeaders.Cookie = ck
    const res = await fetch(origin + p, { method, headers: reqHeaders, body })
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';').map((s) => s.trim())
      const i = pair.indexOf('='),
        name = pair.slice(0, i),
        value = pair.slice(i + 1)
      const cp = attrs.find((a) => /^path=/i.test(a))?.slice(5) || '/'
      if (!value || attrs.some((a) => /^max-age=0$/i.test(a))) jar.delete(name)
      else jar.set(name, { value, path: cp })
    }
    if (isRust) assert.equal(res.headers.get('x-boundless-engine'), 'rust')
    if (expect !== undefined) assert.equal(res.status, expect, `${method} ${p} -> ${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    return {
      headers: res.headers,
      buf,
      text: () => buf.toString('utf8'),
      json: () => JSON.parse(buf.toString('utf8')),
    }
  }
  const post = async (action, body = {}, px = '', expect = 200) =>
    (
      await raw('POST', px + '/api/team', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...body }),
        expect,
      })
    ).json()
  const upload = async (bytes, mime, px = '') => {
    const { id } = (
      await raw('POST', px + '/api/assets', { headers: { 'Content-Type': mime }, body: bytes, expect: 200 })
    ).json()
    assert.equal(id, sha256(bytes))
    return id
  }
  const attach = (s, pid, blocks, px = '') =>
    post(
      'commit',
      {
        since: s.rev,
        access: s.access,
        versions: s.versions,
        delta: { pages: { [pid]: { ...s.doc.pages[pid], blocks: [...s.doc.pages[pid].blocks, ...blocks] } } },
      },
      px,
    )
  return { raw, post, upload, attach, cookies: () => [...jar.values()].map((c) => c.value).filter(Boolean) }
}

const assertPlain = (r, etag) =>
  assert.deepEqual(hdrs(r, 'etag', 'cache-control', ...CACHE_HDRS), [etag, 'no-store', null, null, null])

function assertOptIn(r, { etag, scope, access, secrets = [] }) {
  assert.deepEqual(hdrs(r, 'etag', 'cache-control', 'vary', 'x-boundless-cache-scope', 'x-boundless-access'), [
    etag,
    OPT_CC,
    OPT_VARY,
    scope,
    String(access),
  ])
  const joined = [...r.headers.values()].join('\n')
  for (const s of secrets) assert.equal(joined.includes(s), false, 'leaked secret in headers')
}

function assertNoCache(r, forbid = []) {
  assert.deepEqual(hdrs(r, 'cache-control', 'etag', 'content-range', ...CACHE_HDRS), [
    'no-store',
    null,
    null,
    null,
    null,
    null,
  ])
  const joined = [...r.headers.values()].join('\n'),
    body = r.text()
  for (const tok of forbid) {
    assert.equal(joined.includes(tok), false, `leaked ${tok} in headers`)
    assert.equal(body.includes(tok), false, `leaked ${tok} in body`)
  }
}

async function checkRejected(cli, url, headers, expect, forbid) {
  for (const m of ['GET', 'HEAD']) assertNoCache(await cli.raw(m, url, { headers, expect }), forbid)
}

test('asset-contract validates HTTP caching, conditional, Range, scope, share and disk guards', async (t) => {
  const srv = await startServer()
  t.after(() => srv.stop())
  const [owner, member, guest, anon] = Array.from({ length: 4 }, () => client(srv.origin, srv.isRust))
  const join = async (c, username, inv) => {
    await c.post('join', {
      username,
      name: username,
      password: PW,
      invite: (await owner.post('invite', inv)).code,
    })
    return (await c.post('me')).user.id
  }

  await owner.post('setup', { username: 'owner_acct', name: 'Owner', password: PW })
  const oInit = await owner.post('sync'),
    ownerId = oInit.user.id,
    homeId = oInit.doc.home
  const pngId = await owner.upload(PNG, 'image/png')
  const binId = await owner.upload(BIN, 'application/octet-stream')
  await owner.attach(oInit, homeId, [
    { id: 'b_png', type: 'image', asset: pngId },
    { id: 'b_bin', type: 'file', asset: binId },
  ])
  const memberId = await join(member, 'member_acct', { kind: 'member', role: 1 })
  await owner.post('grant', { page: homeId, target: memberId, role: 1 })

  const pngTag = `"bn-${pngId}"`,
    binTag = `"bn-${binId}"`
  const ownerScope = scopeOf('', ownerId),
    memberScope = scopeOf('', memberId)
  const pngUrl = `/api/assets/${pngId}`,
    binUrl = `/api/assets/${binId}`

  await t.test('1. member normal vs opt-in cache headers and content-disposition', async () => {
    for (const [cli, uid, uname] of [
      [owner, ownerId, 'owner_acct'],
      [member, memberId, 'member_acct'],
    ]) {
      const access = (await cli.post('sync')).access,
        scope = scopeOf('', uid),
        secrets = [uname, ...cli.cookies()]
      for (const [url, buf, tag, mime, disp] of [
        [pngUrl, PNG, pngTag, 'image/png', null],
        [binUrl, BIN, binTag, 'application/octet-stream', 'attachment'],
      ]) {
        for (const m of ['GET', 'HEAD']) {
          const r = await cli.raw(m, url, { expect: 200 })
          assertPlain(r, tag)
          assert.deepEqual(hdrs(r, 'accept-ranges', 'content-type', 'content-disposition', 'content-length'), [
            'bytes',
            mime,
            disp,
            String(buf.length),
          ])
          assert.equal(r.buf.equals(bodyFor(m, buf)), true)
          const ro = await cli.raw(m, url, { headers: OPT, expect: 200 })
          assertOptIn(ro, { etag: tag, scope, access, secrets })
          assert.equal(ro.headers.get('content-disposition'), disp)
          assert.equal(ro.buf.equals(bodyFor(m, buf)), true)
        }
      }
      for (const bad of ['0', 'true']) {
        assertPlain(
          await cli.raw('GET', pngUrl, { headers: { 'X-Boundless-Asset-Cache': bad }, expect: 200 }),
          pngTag,
        )
      }
    }
  })

  await t.test('2. RFC 9110 If-None-Match on GET and HEAD with Range precedence', async () => {
    const access = (await member.post('sync')).access
    for (const m of ['GET', 'HEAD']) {
      for (const inm of [binTag, `W/${binTag}`, `"a,b", W/${binTag}`, '*']) {
        const r = await member.raw(m, binUrl, {
          headers: { ...OPT, 'If-None-Match': inm, Range: 'bytes=999999-' },
          expect: 304,
        })
        assertOptIn(r, { etag: binTag, scope: memberScope, access })
        assert.deepEqual([r.buf.length, ...hdrs(r, 'content-length', 'content-range')], [0, null, null])
      }
      const p304 = await member.raw(m, binUrl, {
        headers: { 'If-None-Match': binTag, Range: 'bytes=0-15' },
        expect: 304,
      })
      assertPlain(p304, binTag)
      assert.deepEqual([p304.buf.length, ...hdrs(p304, 'content-length', 'content-range')], [0, null, null])
      for (const miss of [`w/${binTag}`, `"bn-${'0'.repeat(64)}"`, '"*"']) {
        const r200 = await member.raw(m, binUrl, { headers: { 'If-None-Match': miss }, expect: 200 })
        assertPlain(r200, binTag)
        assert.equal(r200.buf.equals(bodyFor(m, BIN)), true)
      }
    }
  })

  await t.test('3. Range and If-Range semantics (206, 200 fallback, 416)', async () => {
    const access = (await member.post('sync')).access
    for (const [m, rng, a, b] of [
      ['GET', 'bytes=0-15', 0, 15],
      ['GET', 'ByTeS=6-17', 6, 17],
      ['HEAD', 'bytes=0-15', 0, 15],
      ['GET', 'bytes=100-', 100, BIN.length - 1],
      ['GET', 'bytes=-16', BIN.length - 16, BIN.length - 1],
    ]) {
      const r = await member.raw(m, binUrl, { headers: { ...OPT, Range: rng, 'If-Range': binTag }, expect: 206 })
      assertOptIn(r, { etag: binTag, scope: memberScope, access })
      assert.deepEqual(hdrs(r, 'content-range', 'content-length'), [
        `bytes ${a}-${b}/${BIN.length}`,
        String(b - a + 1),
      ])
      assert.equal(r.buf.equals(bodyFor(m, BIN.subarray(a, b + 1))), true)
    }
    for (const badIr of [`W/${binTag}`, `"bn-${'f'.repeat(64)}"`, 'Wed, 21 Oct 2015 07:28:00 GMT']) {
      const r = await member.raw('GET', binUrl, {
        headers: { ...OPT, Range: 'bytes=0-15', 'If-Range': badIr },
        expect: 200,
      })
      assertOptIn(r, { etag: binTag, scope: memberScope, access })
      assert.deepEqual(
        [...hdrs(r, 'content-range', 'content-length'), r.buf.equals(BIN)],
        [null, String(BIN.length), true],
      )
    }
    for (const badRange of ['bytes=-0', `bytes=${BIN.length}-`, 'bytes=0-1, 2-3']) {
      const r = await member.raw('GET', binUrl, { headers: { ...OPT, Range: badRange }, expect: 416 })
      assert.deepEqual(
        [r.buf.length, ...hdrs(r, 'content-range', 'cache-control', 'etag', ...CACHE_HDRS)],
        [0, `bytes */${BIN.length}`, 'no-store', null, null, null, null],
      )
    }
  })

  await t.test('4. cross-account scope isolation, X-Actor guard and secondary workspace', async () => {
    assert.notEqual(ownerScope, memberScope)
    await checkRejected(
      member,
      binUrl,
      { ...OPT, 'X-Actor': ownerId, 'If-None-Match': '*', Range: 'bytes=0-15' },
      401,
      [binTag, binId, memberScope, String(BIN.length)],
    )
    await member.raw('GET', binUrl, { headers: { 'X-Actor': memberId, 'If-None-Match': binTag }, expect: 304 })

    const wid = (await owner.post('workspace-create', { name: 'Secondary', icon: 'S' })).id,
      ws = '/w/' + wid
    const secInit = await owner.post('sync', {}, ws)
    const secId = await owner.upload(PNG, 'image/png', ws)
    await owner.attach(secInit, secInit.doc.home, [{ id: 'b_sec', type: 'image', asset: secId }], ws)
    const secSync = await owner.post('sync', {}, ws),
      secScope = scopeOf(wid, ownerId),
      secTag = `"bn-${secId}"`
    assert.notEqual(secScope, ownerScope)
    assertOptIn(await owner.raw('GET', `${ws}/api/assets/${secId}`, { headers: OPT, expect: 200 }), {
      etag: secTag,
      scope: secScope,
      access: secSync.access,
    })
    assertOptIn(
      await owner.raw('GET', `${ws}/api/assets/${secId}`, {
        headers: { ...OPT, 'If-None-Match': secTag },
        expect: 304,
      }),
      { etag: secTag, scope: secScope, access: secSync.access },
    )
  })

  await t.test('5. public share link and registered guest stay strictly no-store', async () => {
    await owner.post('link', { page: homeId, role: 1 })
    const pub = '/s/' + (await owner.post('sharing', { page: homeId })).public.code
    await anon.raw('GET', pub + '/', { expect: 200 })
    await join(guest, 'guest_acct', { kind: 'guest', page: homeId, role: 1 })
    for (const [cli, px] of [
      [anon, pub],
      [guest, ''],
    ]) {
      const url = px + binUrl
      for (const m of ['GET', 'HEAD']) {
        for (const inm of [binTag, '*']) {
          const r = await cli.raw(m, url, { headers: { ...OPT, 'If-None-Match': inm }, expect: 200 })
          assertNoCache(r, [binTag])
          assert.equal(r.buf.equals(bodyFor(m, BIN)), true)
        }
      }
      const rIr = await cli.raw('GET', url, {
        headers: { ...OPT, Range: 'bytes=0-15', 'If-Range': binTag },
        expect: 200,
      })
      assertNoCache(rIr, [binTag])
      assert.equal(rIr.buf.equals(BIN), true)
      const r206 = await cli.raw('GET', url, { headers: { ...OPT, Range: 'bytes=0-15' }, expect: 206 })
      assert.deepEqual(
        [...hdrs(r206, 'cache-control', 'etag', ...CACHE_HDRS), r206.buf.equals(BIN.subarray(0, 16))],
        ['no-store', null, null, null, null, true],
      )
    }
  })

  await t.test('6. access generation lockstep and post-revocation zero-leak 404', async () => {
    const before = (await member.post('sync')).access
    await owner.post('space', { name: 'Bump', visibility: 'private' })
    const bumped = (await member.post('sync')).access
    assert.equal(bumped > before, true)
    assertOptIn(await member.raw('GET', binUrl, { headers: { ...OPT, 'If-None-Match': binTag }, expect: 304 }), {
      etag: binTag,
      scope: memberScope,
      access: bumped,
    })
    await owner.post('grant', { page: homeId, target: memberId, role: 0 })
    const after = (await owner.post('sync')).access
    assert.equal(after > bumped, true)
    assertOptIn(await owner.raw('HEAD', binUrl, { headers: OPT, expect: 200 }), {
      etag: binTag,
      scope: ownerScope,
      access: after,
    })
    for (const inm of [binTag, '*']) {
      await checkRejected(
        member,
        binUrl,
        { ...OPT, 'If-None-Match': inm, Range: 'bytes=0-15', 'If-Range': binTag },
        404,
        [binTag, binId, memberScope, String(BIN.length)],
      )
    }
  })

  await t.test('7. truncated and missing disk file rejected with zero-leak 404', async () => {
    const diskFile = path.join(srv.dir, 'files', 'images', `${pngId}.png`)
    assert.equal((await stat(diskFile)).size, PNG.length)
    await owner.raw('HEAD', pngUrl, { headers: { ...OPT, 'If-None-Match': '*' }, expect: 304 })
    for (const corrupt of [() => truncate(diskFile, PNG.length - 1), () => unlink(diskFile)]) {
      await corrupt()
      for (const inm of ['*', pngTag]) {
        await checkRejected(owner, pngUrl, { ...OPT, 'If-None-Match': inm, Range: 'bytes=0-3' }, 404, [
          pngTag,
          pngId,
          ownerScope,
          String(PNG.length),
        ])
      }
    }
  })
})
