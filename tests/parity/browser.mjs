// Disposable Team server and browser profile for the opt-in frontend suites.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { launchIsolated } from '../headless.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

export async function withWorkspace(test, { enableMcp = false, mockAI = false } = {}) {
  const probe = net.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  const url = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(path.join(os.tmpdir(), 'boundless-frontend-'))
  const env = { ...process.env }
  for (const key of ['BOUNDLESS_VAULT_KEY', 'BOUNDLESS_AI_URL', 'BOUNDLESS_REMOTE_MCP']) delete env[key]
  if (enableMcp) env.BOUNDLESS_REMOTE_MCP = '1'
  const bin = env.BOUNDLESS_TEAM_BIN
  const app = bin ? [path.resolve(bin), '--root', root, '--ai-python', env.PYTHON || 'python3'] : [env.PYTHON || 'python3', '-B', '-m', 'team']
  if (mockAI) {
    assert.ok(bin, 'the in-process fake model requires the loopback Rust lab service')
    app.push('--lab')
  }
  const child = spawn(app[0], [...app.slice(1), '--data', dir, '--port', String(port)], {
    env,
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  let browser
  let startupError
  child.once('error', (err) => {
    startupError = err
  })
  try {
    let ready = false
    for (let i = 0; i < 150; i++) {
      if (startupError) throw startupError
      assert.equal(child.exitCode, null, 'test server exited')
      const res = await fetch(url + '/mode.json', { signal: AbortSignal.timeout(1500) }).catch(() => null)
      if (res?.ok) {
        if (bin) assert.equal(res.headers.get('x-boundless-engine'), 'rust')
        const mode = await res.json()
        assert.ok(mode.team && mode.ready === false, 'test service must be empty')
        ready = true
        break
      }
      await delay(100)
    }
    assert.ok(ready, 'test service unavailable')
    browser = await launchIsolated()
    await test(url, browser)
  } finally {
    await browser?.close().catch(() => {})
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 18000)
      try {
        await exited
      } finally {
        clearTimeout(timer)
      }
    }
    await rm(dir, { recursive: true, force: true })
  }
}

export async function newOwner(url) {
  const headers = { 'Content-Type': 'application/json', Origin: url, 'X-Boundless': '1' }
  const res = await fetch(url + '/api/team', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'setup',
      username: 'sample_owner',
      name: 'Sample Owner',
      password: randomUUID(),
    }),
  })
  assert.equal(res.status, 200)
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  return { headers, cookie, authenticated: { ...headers, Cookie: cookie } }
}

export async function openPage(browser, url, cookie) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  if (cookie) {
    const [name, ...value] = cookie.split('=')
    await context.addCookies([{ name, value: value.join('='), url }])
  }
  return context.newPage()
}

export function cacheRecords(page, store) {
  return page.evaluate(async name => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('boundless-team-cache-v1'))
    try {
      return await read(db.transaction(name).objectStore(name).getAll())
    } finally { db.close() }
  }, store)
}

// Await the read itself on every attempt. An asynchronous page predicate can
// return a truthy Promise before the underlying IndexedDB request completes.
export async function waitForReadback(read, matches, message, timeout = 6000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (matches(value)) return value
    assert.ok(Date.now() < deadline, message)
    await delay(50)
  }
}

export function waitForEditor(page, id) {
  return page.waitForFunction(
    (expected) => {
      const title = document.querySelector('#scroll .page-title')
      return (
        document.getElementById('boot')?.hidden &&
        title?.textContent.trim() &&
        (!expected || title.closest('[data-doc]')?.dataset.doc === expected)
      )
    },
    id,
    { timeout: 25000 },
  )
}
