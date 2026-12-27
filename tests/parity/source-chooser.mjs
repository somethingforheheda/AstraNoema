// The input helper supplies the event as a second argument. A draw callback
// must not interpret it as the page limit after the first keystroke.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const { outputFiles } = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import { sourceChooser } from './client/chat-picker.ts'
      import { S } from './public/state.js'
      import { initUI, pref } from './public/ui.js'
      import { workspace, newPage, createDB } from './public/model.js'
      pref.reduceMotion = true
      initUI()
      S.doc = workspace()
      const add = (id, name) => S.doc.pages[id] = newPage(name, null, { id })
      const host = add('host', 'Project dashboard')
      const table = createDB(S.doc, host, 'Quarterly reports')
      host.blocks = [table]
      for (let i = 0; i < 108; i++) add('p' + i, 'Project ' + i)
      add('blocked', 'Project confidential')
      S.team = {
        public: false, ended: false, role: () => 5,
        info: { aiBlocked: { blocked: true }, dbRoles: { [table.db]: 5 } },
      }
      window.app = { S, db: table.db }
      sourceChooser(new Set(), new Set(), (pages, tables) => {
        window.app.saved = { pages: [...pages], tables: [...tables] }
      })
    `,
  },
  bundle: true,
  write: false,
  target: 'es2022',
})
const browser = await launchIsolated()
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => route.abort())
  await page.setContent('<div id="dialog"></div><div id="pop"></div><div id="format"></div><div id="toast"></div><div id="tooltip"></div>')
  await page.addScriptTag({ content: outputFiles[0].text })
  const input = page.getByPlaceholder('搜索来源')
  const options = page.locator('.bl-sources label')
  assert.equal(await options.count(), 100)
  await input.fill('project 107')
  assert.equal(await options.count(), 1)
  assert.equal((await options.first().textContent()).trim(), 'Project 107')
  await options.first().getByRole('checkbox').check()
  await input.fill('REPORTS')
  assert.equal(await options.count(), 1)
  await options.first().getByRole('checkbox').check()
  await input.fill('confidential')
  assert.equal(await options.count(), 0)
  assert.match(await page.locator('.bl-sources').textContent(), /没有可用来源/)
  await input.fill('project')
  assert.equal(await options.count(), 100)
  await page.getByRole('button', { name: /继续显示/ }).click()
  assert.equal(await options.count(), 109)
  assert.equal(await options.last().getByRole('checkbox').isChecked(), true)
  await page.getByRole('button', { name: '添加', exact: true }).click()
  const { saved, db } = await page.evaluate(() => ({ saved: window.app.saved, db: window.app.db }))
  assert.deepEqual(saved, { pages: ['p107'], tables: [db] })
  assert.deepEqual(errors, [])
  console.log('Source search passed for pages, databases, permissions, pagination and retained selections')
} finally {
  await browser.close()
}
