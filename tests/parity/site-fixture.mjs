// Route every request to synthetic, in-memory state. The app entry, login,
// anonymous toolbar, settings, dialogs and network transport are production
// code. Replace the editor mount so no notebooks or sockets are involved.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/test.css"></head>
<body><div id="boot"></div><div id="dialog"></div><div id="pop"></div><div id="format"></div>
<div id="toast"></div><div id="tooltip"></div><script src="/test.js"></script></body></html>`

const mount = `
  import { initUI, pref, preferences } from './public/ui.js'
  import { S } from './public/state.js'
  import { workspace } from './public/model.js'
  import { openSettings } from './client/settings.ts'
  import { team } from './client/team.ts'
  import { config, isPublicPath, workspaceBase } from './client/net.ts'
  pref.reduceMotion = true
  initUI()
  S.doc = workspace()
  S.base = S.doc
  S.team = team
  team.info = {
    user: config.actor, workspace: { id: workspaceBase.slice(3), isPrimary: !workspaceBase },
    public: !!config.public, roles: {}, people: [], canCreate: false,
  }
  team.signal = () => {}
  document.querySelector('#boot').remove()
  window.opened = []
  window.open = (...args) => { window.opened.push(args) }
  if (isPublicPath) {
    document.body.classList.add('bl-anon')
    const bar = document.createElement('div')
    bar.id = 'bar'
    const p = Object.values(S.doc.pages)[0] || {id: 'demo'}
    bar.append(...team.bar(p, target => team.restrictedMenu(p, target, document.createElement('div')), () => {}))
    document.body.append(bar)
  }
  window.app = {
    open: (tab, lang = 'zh', theme = 'dark') => {
      Object.assign(pref, { lang, theme })
      preferences()
      return openSettings(tab)
    },
    switchActor: () => { config.actor = { id: 'other' } },
  }
`
const { outputFiles } = await build({
  stdin: { resolveDir: root, contents: "import './public/base.css'; import './client/entry.ts'" },
  define: { __BOUNDLESS_EDITOR_PARTS__: '[]', __BL_SEARCH_MODULE__: '"/search.js"' },
  bundle: true, write: false, outfile: 'test.js', target: 'es2022', minify: true, external: ['/math.js'],
  plugins: [{
    name: 'isolated-editor',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/workspace$/ }, ({ importer }) => {
        if (importer.endsWith('/client/entry.ts')) return { path: 'mount', namespace: 'fixture' }
      })
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: mount, resolveDir: root }))
    },
  }],
})
const assets = new Map(outputFiles.map(({ path, text }) => ['/' + path.split('/').at(-1), text]))
const origin = 'https://site.invalid'
export const mockImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
export const actor = { id: 'owner', name: 'Sample', kind: 'owner' }

export async function fixture(t, browser) {
  const context = await browser.newContext({ offline: true, reducedMotion: 'reduce', serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(4500)
  const errors = [], calls = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  const state = { mode: {}, post: () => ({ ok: true }) }
  await page.route('**/*', async route => {
    const req = route.request()
    const { pathname, origin: host } = new URL(req.url())
    if (host !== origin) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: html })
    if (assets.has(pathname)) return route.fulfill({
      contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: assets.get(pathname),
    })
    if (pathname === '/boundless.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
    if (pathname.endsWith('/mode.json')) {
      const mode = typeof state.mode === 'function' ? state.mode(pathname) : state.mode
      return route.fulfill({ json: { team: true, ready: true, ...mode } })
    }
    if (req.method() === 'POST' && pathname.includes('/api/')) {
      const { password, ...data } = req.postDataJSON()
      const call = { path: pathname, data, hasPassword: !!password, actor: req.headers()['x-actor'] }
      if (req.headers()['x-boundless'] !== '1') errors.push('Missing app header')
      calls.push(call)
      const reply = await state.post(call)
      if (!page.isClosed()) return route.fulfill({ status: reply.status || 200, json: reply })
      return
    }
    errors.push('Unexpected request ' + pathname)
    return route.abort()
  })
  let n = 0
  const go = async (path, mode) => {
    state.mode = mode
    const url = new URL(path, origin)
    url.search = '?case=' + n++ // force a full navigation even for hash-only test cases
    await page.goto(url.href)
  }
  const button = name => page.getByRole('button', { name, exact: true })
  const field = name => page.locator('input[name="' + name + '"]')
  const signIn = async () => {
    await field('username').fill('fixture')
    await field('password').fill('synthetic-123456')
    await field('password').press('Enter')
  }
  const opened = () => page.waitForFunction(() => !!window.app)
  const open = async (tab = '站点管理', lang = 'zh', theme = 'dark') => {
    await opened()
    await page.evaluate(args => window.app.open(...args), [tab, lang, theme])
  }
  const width = async selector => assert.ok(await page.locator(selector).evaluate(
    el => el.scrollWidth <= el.clientWidth + 1), 'Horizontal overflow at ' + selector)
  return { page, state, calls, go, button, field, signIn, open, opened, width }
}
