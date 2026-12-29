// Two synthetic editors in an isolated workspace. Only the request timing is controlled.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { newOwner, openPage, waitForEditor } from './browser.mjs'

const text = (id, html) => ({ id, type: 'text', html })
const note = (id, blocks = [text(id + '_p', 'Original')]) => ({
  id,
  title: 'Page ' + id,
  parent: null,
  props: {},
  blocks,
  created: Date.now(),
  updated: Date.now(),
})
const doc = (tab, id) => tab.locator('#scroll [data-doc="' + id + '"]')
const prose = (tab, id) => doc(tab, id).locator('.b-text .rich').first()
async function soon(check, why) {
  const until = Date.now() + 9000
  while (!(await check())) {
    assert.ok(Date.now() < until, why)
    await delay(50)
  }
}
async function setup(base, browser) {
  const { headers, authenticated, cookie } = await newOwner(base)
  const send = async (h, action, body = {}) => {
    const r = await fetch(base + '/api/team', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ action, ...body }),
    })
    assert.equal(r.status, 200, action + ' ' + r.status)
    return r
  }
  const admin = async (...args) => (await send(authenticated, ...args)).json()
  const { code } = await admin('invite', { kind: 'member', role: 4 })
  const joined = await send(headers, 'join', {
    invite: code,
    name: 'Contributor',
    username: 'qa_editor',
    password: randomUUID(),
  })
  const other = joined.headers.getSetCookie()[0].split(';')[0]
  const editor = async (...args) => (await send({ ...headers, Cookie: other }, ...args)).json()
  const uid = (await editor('sync')).user.id
  const grant = (page, role) => admin('grant', { page, role, target: uid })
  const seed = async (user, notes) => {
    const head = await user('sync')
    await user('commit', {
      since: head.rev,
      access: head.access,
      versions: head.versions,
      request: randomUUID(),
      delta: { pages: Object.fromEntries(notes.map((n) => [n.id, n])) },
    })
  }
  const open = async (id, owner = false) => {
    const p = await openPage(browser, base, owner ? cookie : other)
    p.setDefaultTimeout(10000)
    p.on('dialog', (d) => d.accept())
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p
      .context()
      .route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()))
    await p.goto(base + '/#/' + id)
    await waitForEditor(p, id)
    return p
  }
  return { admin, editor, grant, seed, open, uid }
}
const switchTo = async (tab, id) => {
  await tab
    .locator('#sidebar .side-page[data-page="' + id + '"] .page-open:visible')
    .first()
    .click()
  await waitForEditor(tab, id)
}
const saved = (tab, code = 200) =>
  tab.waitForResponse(
    (r) =>
      r.url().endsWith('/api/team') &&
      r.request().postDataJSON()?.action === 'commit' &&
      r.status() === code,
    { timeout: 10000 },
  )
const html = async (api, id) => (await api('sync')).doc.pages[id]?.blocks.map((b) => b.html).join('|')

// A commit can start in pagehide after Chromium has detached request routing.
// Fail writes in this document only, including its final flush. Reads, caches,
// and the next document's recovery request still use the real transport.
async function disconnectWrites(page) {
  await page.evaluate(() => {
    const send = window.fetch
    window.fetch = (url, options) => {
      if (String(url).endsWith('/api/team') && typeof options?.body === 'string' &&
          JSON.parse(options.body).action === 'commit') {
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      return send.call(window, url, options)
    }
  })
}

export { text, note, doc, prose, soon, setup, switchTo, saved, html, disconnectWrites }
