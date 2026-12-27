// Exercise the real settings dialog with an in-memory attachment controller.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const { outputFiles } = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import './public/base.css'
      import './client/team.css'
      import { openSettings } from './client/settings'
      import { initUI, pref, preferences, closeModal } from './public/ui.js'
      import { S } from './public/state.js'
      import { workspace } from './public/model.js'
      window.fetch = async () => Response.json({})
      pref.reduceMotion = true
      initUI()
      S.doc = workspace()
      const MiB = 1024 * 1024
      const state = {
        available: true, settings: { enabled: true, limit: 2048 * MiB, preload: 'auto' },
        budget: 1024 * MiB, network: 'unknown',
        usage: { total: 256 * MiB, files: 4, pinned: 0, byKind: { image: 32 * MiB, audio: 16 * MiB, video: 200 * MiB, file: 8 * MiB } },
        pages: [], current: { id: 'local', title: 'Project files' },
      }
      const calls = []
      const listeners = new Set()
      class Connection extends EventTarget {
        type = 'unknown'
        addEventListener(name, listener, options) {
          super.addEventListener(name, listener, options)
          if (name !== 'change') return
          listeners.add(listener)
          options?.signal?.addEventListener('abort', () => listeners.delete(listener), { once: true })
        }
        removeEventListener(name, listener, options) {
          super.removeEventListener(name, listener, options)
          if (name === 'change') listeners.delete(listener)
        }
      }
      Object.defineProperty(navigator, 'connection', { value: new Connection() })
      const app = window.app = {
        state, calls, listeners, S, closeModal,
        open(kind = 'member', primary = true, lang = 'zh', theme = 'light') {
          Object.assign(pref, { lang, theme })
          preferences()
          S.team = { info: { user: { id: 'user', name: 'Example', kind }, workspace: { id: primary ? 'main' : 'other', isPrimary: primary } } }
          return openSettings('存储与缓存')
        },
      }
      const reset = () => {
        state.pages = []
        state.usage = { total: 0, files: 0, pinned: 0, byKind: { image: 0, audio: 0, video: 0, file: 0 } }
      }
      app.reset = reset
      window.control = {
        offline: () => !!app.offline,
        async read() {
          if (app.holdRead) {
            app.holdRead = false
            await new Promise((resolve) => { app.release = resolve })
          }
          if (app.failRead) { app.failRead = false; throw Error('read failed') }
          return structuredClone(state)
        },
        async configure(settings) {
          calls.push(['configure', settings])
          if (app.failSettings) { app.failSettings = false; throw Error('settings failed') }
          state.settings = settings
          if (!settings.enabled) reset()
        },
        async clear() { calls.push(['clear']); reset() },
        async remove(id) {
          calls.push(['remove', id])
          state.pages = state.pages.filter(page => page.id !== id)
          state.usage.pinned = 0
        },
        save(id, signal, progress) {
          calls.push(['save', id])
          app.progress = progress
          progress(MiB, 4 * MiB)
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => { calls.push(['abort']); reject(signal.reason) }, { once: true })
            app.finish = (skipped = 0) => {
              if (signal.aborted) return
              state.pages = [{ ...state.current, bytes: 4 * MiB, pinned: 2, skipped }]
              state.usage.pinned = 4 * MiB
              resolve()
            }
          })
        },
      }
    `,
  },
  bundle: true,
  write: false,
  target: 'es2022',
  outfile: 'settings.js',
  plugins: [
    {
      name: 'cache-controller',
      setup(build) {
        build.onResolve({ filter: /^\.\/asset-client$/ }, ({ importer }) => {
          if (importer.endsWith('settings.ts')) return { path: 'mock', namespace: 'cache' }
        })
        build.onLoad({ filter: /.*/, namespace: 'cache' }, () => ({
          contents: 'export function storageControls() { return window.control }',
        }))
      },
    },
  ],
})
const browser = await launchIsolated()
try {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    errors.push(route.request().url())
    return route.abort()
  })
  await page.setContent(
    '<div id="dialog"></div><div id="pop"></div><div id="format"></div><div id="toast"></div><div id="tooltip"></div>',
  )
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = (name) => page.getByRole('combobox', { name, exact: true })
  const panel = page.locator('.bl-cache-panel')
  const calls = () => page.evaluate(() => window.app.calls)
  const subscriptions = () => page.evaluate(() => window.app.listeners.size)
  const changeNetwork = (type) =>
    page.evaluate((type) => {
      navigator.connection.type = type
      navigator.connection.dispatchEvent(new Event('change'))
    }, type)
  const syncOffline = (value) =>
    page.evaluate((offline) => {
      window.app.offline = offline
      document.dispatchEvent(new CustomEvent(offline ? 'ink:status' : 'ink:reconnected'))
    }, value)
  const open = (...args) => page.evaluate((args) => window.app.open(...args), args)
  const pick = async (name, option) => {
    await picker(name).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  await open('guest')
  assert.equal(await button('存储与缓存').count(), 0)
  assert.equal(await panel.count(), 0)
  await open()
  assert.equal(await button('存储与缓存').getAttribute('aria-current'), 'page')
  assert.match(await panel.textContent(), /256 MiB.*1 GiB/)
  for (const item of ['图片32 MiB', '音频16 MiB', '视频200 MiB', '其他8 MiB'])
    assert.ok((await panel.textContent()).includes(item))
  const enabled = page.getByRole('switch', { name: '附件缓存' })
  assert.equal(await enabled.getAttribute('aria-checked'), 'true')
  assert.match(await panel.textContent(), /打开时仍需联网验证权限/)
  assert.match(await picker('容量上限').textContent(), /2 GiB/)
  const refresh = button('刷新缓存用量')
  await picker('容量上限').click()
  assert.deepEqual(
    (await page.getByRole('option').allTextContents()).map((s) => s.trim()),
    ['256 MiB', '512 MiB', '1 GiB', '2 GiB', '5 GiB', '10 GiB'],
  )
  await page.getByRole('option', { name: '5 GiB', exact: true }).click()
  await pick('预加载', '仅 Wi-Fi')
  assert.match(await panel.textContent(), /无法确认 Wi-Fi 连接，仅按需加载/)
  assert.deepEqual((await calls()).at(-1), ['configure', { enabled: true, limit: 5 * 1024 ** 3, preload: 'wifi' }])
  await picker('预加载').focus()
  await syncOffline(true)
  assert.ok(await button('预缓存此页').isDisabled())
  assert.match(await panel.textContent(), /联网后可预缓存附件/)
  await syncOffline(false)
  assert.ok(await button('预缓存此页').isEnabled())
  assert.doesNotMatch(await panel.textContent(), /联网后可预缓存附件/)
  await changeNetwork('cellular')
  assert.match(await panel.textContent(), /当前未连接 Wi-Fi，仅按需加载/)
  assert.ok(await picker('预加载').evaluate((el) => document.activeElement === el))
  await button('预缓存此页').click()
  await changeNetwork('wifi')
  assert.match(await panel.textContent(), /已连接 Wi-Fi/)
  assert.ok(await button('取消').evaluate((el) => document.activeElement === el))
  assert.equal(await panel.getByRole('progressbar').evaluate((el) => el.value / el.max), 0.25)
  await changeNetwork('unknown')
  assert.match(await panel.textContent(), /无法确认 Wi-Fi 连接，仅按需加载/)
  await button('取消').click()
  assert.equal(await subscriptions(), 1)
  await page.evaluate(() => {
    window.app.failSettings = true
  })
  await pick('预加载', '按需')
  assert.equal(await panel.getByRole('alert').textContent(), 'settings failed')
  assert.match(await picker('预加载').textContent(), /仅 Wi-Fi/)
  await pick('预加载', '按需')
  assert.match(await picker('预加载').textContent(), /按需/)
  await button('预缓存此页').click()
  assert.equal(await panel.getByRole('progressbar').evaluate((el) => el.value / el.max), 0.25)
  assert.equal(await button('预缓存此页').isDisabled(), true)
  assert.ok(await refresh.isDisabled())
  assert.equal(await button('清理本机缓存').isDisabled(), true)
  assert.equal(await enabled.isDisabled(), true)
  await button('取消').click()
  assert.deepEqual((await calls()).slice(-2), [['save', 'local'], ['abort']])
  await button('预缓存此页').click()
  await page.evaluate(() => window.app.finish())
  assert.match(await panel.textContent(), /已固定 4 MiB/)
  assert.equal(await panel.getByRole('status').textContent(), '此页的附件已固定')
  await button('更新预缓存').click()
  await page.evaluate(() => window.app.finish(1))
  assert.equal(await panel.getByRole('status').textContent(), '已固定 2 项，跳过 1 项超大附件。')
  await refresh.click()
  assert.match(await panel.textContent(), /2 项已固定，1 项超大附件按需加载。/)
  await button('取消固定 · Project files').click()
  assert.deepEqual((await calls()).at(-1), ['remove', 'local'])
  assert.doesNotMatch(await panel.textContent(), /超大附件/)
  await button('预缓存此页').click()
  await page.evaluate(() => {
    window.app.finish(1)
    window.app.state.pages = []
    window.app.state.usage.pinned = 0
  })
  assert.match(await panel.getByRole('alert').textContent(), /未确认固定状态/)
  await button('清理本机缓存').click()
  assert.ok(await refresh.isDisabled())
  await syncOffline(true)
  await syncOffline(false)
  assert.ok(await button('预缓存此页').isDisabled())
  assert.match(await panel.textContent(), /原附件和未同步草稿会保留/)
  await button('取消').click()
  assert.equal((await calls()).filter(([name]) => name === 'clear').length, 0)
  await button('清理本机缓存').click()
  await page.evaluate(() => {
    window.app.failRead = true
  })
  await button('确认清理').click()
  assert.equal(await panel.getByRole('alert').textContent(), 'read failed')
  await button('重试').click()
  assert.equal((await calls()).filter(([name]) => name === 'clear').length, 1)
  assert.equal(await button('清理本机缓存').isDisabled(), true)
  // A second tab pinned, then cleared the same page while this dialog stayed open.
  const prior = await calls()
  await page.evaluate(() => {
    const { state } = window.app
    state.usage.files = 1
    state.usage.total = state.usage.pinned = state.usage.byKind.video = 1024
    state.pages = [{ ...state.current, bytes: 1024, pinned: 1, skipped: 0 }]
    window.app.holdRead = true
  })
  await refresh.focus()
  await page.keyboard.press('Enter')
  assert.ok(await refresh.isDisabled())
  assert.ok(await enabled.isDisabled())
  assert.ok(await button('预缓存此页').isDisabled())
  assert.doesNotMatch(await panel.textContent(), /已刷新/)
  await page.evaluate(() => window.app.release())
  assert.equal(await panel.getByRole('status').textContent(), '缓存用量已刷新 · 1 KiB')
  assert.ok(await refresh.evaluate((el) => document.activeElement === el))
  assert.ok(await button('更新预缓存').isEnabled())
  assert.ok((await panel.textContent()).includes('视频1 KiB'))
  await page.evaluate(() => window.app.reset())
  await refresh.click()
  assert.equal(await panel.getByRole('status').textContent(), '缓存用量已刷新 · 0 B')
  assert.ok(await button('清理本机缓存').isDisabled())
  assert.equal(await button('取消固定 · Project files').count(), 0)
  assert.deepEqual(await calls(), prior)
  await enabled.click()
  await button('关闭并清理').click()
  assert.equal(await enabled.getAttribute('aria-checked'), 'false')
  assert.equal(await button('预缓存此页').isDisabled(), true)
  await enabled.click()
  await button('预缓存此页').click()
  await button('偏好').click()
  assert.deepEqual((await calls()).at(-1), ['abort'])
  await page.evaluate(() => window.app.progress(42, 50))
  assert.equal(await panel.count(), 0)
  assert.equal(await subscriptions(), 0)
  await open()
  assert.equal(await subscriptions(), 1)
  await page.evaluate(() => window.app.closeModal())
  await panel.waitFor({ state: 'detached' })
  assert.equal(await subscriptions(), 0)
  await page.setViewportSize({ width: 360, height: 700 })
  await page.evaluate(() => {
    window.app.state.available = false
  })
  await open('owner', false, 'en', 'dark')
  assert.equal(await button('Preload page').count(), 0)
  assert.equal(await button('Retry').isEnabled(), true)
  await page.evaluate(() => {
    window.app.state.available = true
    window.app.state.current.unavailable = 'No permission'
  })
  await open('member', false, 'en', 'dark')
  assert.equal(await button('Preload page').isDisabled(), true)
  assert.match(await panel.textContent(), /No permission/)
  assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.evaluate(() => {
    delete window.app.state.current.unavailable
  })
  await open('admin', false, 'en', 'dark')
  await button('Preload page').click()
  await page.evaluate(() => window.app.finish(1))
  assert.equal(await panel.getByRole('status').textContent(), 'Pinned 2. Skipped 1 over the limit.')
  await page.evaluate(() => {
    window.app.state.current = { id: 'other', title: 'Another page' }
  })
  await button('Refresh cache usage').click()
  assert.match(await panel.textContent(), /2 pinned. 1 over the limit and available on demand./)
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Unpin · Project files').click()
  await button('Preload page').click()
  await page.evaluate(() => {
    window.app.S.team.info.user.id = 'another'
    document.dispatchEvent(new Event('ink:status'))
  })
  assert.deepEqual((await calls()).at(-1), ['abort'])
  assert.equal(await panel.getByRole('button').count(), 0)
  assert.doesNotMatch(await panel.textContent(), /Project files/)
  assert.deepEqual(errors, [])
  console.log(
    'Storage settings passed for access, defaults, policies, rollback, progress, unpinning, cleanup and invalidation',
  )
} finally {
  await browser.close()
}
