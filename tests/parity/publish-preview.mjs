// Exercise the actual preview and shared UI helpers with no live web origin.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const bundle = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import { attachTeam, syncOwner } from './public/state.js'
      import { pref } from './public/ui.js'
      import { publishPreview } from './client/publish-preview.ts'
      globalThis.drawPreview = ({title = '', blocks = [], role = 5, trash = false, ended = false,
        publicView = false, lang = 'zh', theme = 'dark', missing = false}) => {
        const current = {id:'current', title, blocks, trash}
        const pages = missing ? {} : {current}
        Object.defineProperty(pages, 'child', { get() { throw Error('Read a child page') } })
        for (const field of ['props','comments','cover']) {
          Object.defineProperty(current, field, {get() { throw Error('Read private metadata') }})
        }
        syncOwner.install({ pages })
        attachTeam({role: () => role, public: publicView, ended})
        pref.lang = lang
        document.documentElement.dataset.theme = theme
        document.querySelector('main').replaceChildren(publishPreview('current'))
      }
    `,
  },
  bundle: true, write: false, target: 'es2022',
})
const styles = await Promise.all(['public/base.css', 'client/publish-preview.css']
  .map(name => readFile(join(root, name), 'utf8')))
const browser = await launchIsolated(['--host-resolver-rules=MAP * ~NOTFOUND'])
after(() => browser.close())

async function fixture(t, width = 490) {
  const context = await browser.newContext({
    viewport: { width, height: 300 }, deviceScaleFactor: 2, offline: true, serviceWorkers: 'block',
  })
  const errors = [], requests = []
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [])
  })
  await context.route('**/*', route => route.abort())
  const page = await context.newPage()
  page.on('request', r => requests.push(r.resourceType()))
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<!doctype html><meta charset="utf-8"><main></main>')
  await page.addStyleTag({ content: styles.join('\n') +
    'body{padding:16px} main{width:458px;max-width:100%;padding:20px;background:var(--pop);border-radius:12px}' })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  return page
}

async function render(page, data, snapshot) {
  const result = await page.evaluate(input => {
    drawPreview(input)
    const root = document.querySelector('main')
    const frame = root.querySelector('.bl-publish-preview')
    const name = root.querySelector('.bl-publish-preview-name')
    const rect = frame?.getBoundingClientRect()
    return {
      name: name?.textContent, text: root.textContent, height: rect?.height, width: rect?.width,
      overflow: root.scrollWidth > root.clientWidth || document.body.scrollWidth > innerWidth,
      lines: [...root.querySelectorAll('.bl-publish-preview-line,.bl-publish-preview-heading')]
        .map(node => node.textContent),
      active: root.querySelectorAll('button,a,input,iframe,video,img,audio,script,style,[onclick],[tabindex],[contenteditable]').length,
      color: name && getComputedStyle(name).color,
    }
  }, data)
  if (snapshot && process.env.BOUNDLESS_PREVIEW_SNAPSHOTS) {
    await page.screenshot({path: join(process.env.BOUNDLESS_PREVIEW_SNAPSHOTS, snapshot + '.png')})
  }
  return result
}

test('uses the requested page and top-level prose only, without actions or network', async t => {
  const page = await fixture(t)
  const { name, text, height, width, lines, active } = await render(page, {
    title: '山谷观测手记',
    blocks: [
      { type: 'h2', html: '<strong>周五的清晨</strong>' },
      { type: 'text', html: '晨雾散去，<b>远处</b>的松林露出了轮廓。' },
      { type: 'page', page: 'child', html: 'HIDDEN child' },
      { type: 'database', html: 'HIDDEN database' },
      { type: 'image', media: {name: 'HIDDEN file'} },
      { type: 'text', html: '<a href="#/child">HIDDEN link</a>' },
      { type: 'text', html: '<span data-bl-private="2">HIDDEN private</span>' },
      { type: 'text', html: '<span data-person="sample">HIDDEN person</span>' },
      { type: 'toggle', closed: true, html: 'HIDDEN toggle' },
      { type: 'text', depth: 1, html: 'HIDDEN folded' },
      { type: 'text', hidden: true, html: 'HIDDEN hidden' },
      { type: 'text', trash: 1, html: 'HIDDEN trash' },
      { type: 'text', html: '<img src="https://synthetic.invalid/pixel">HIDDEN remote' },
      { type: 'text', html: '光照 &amp; 温度<br>均已记录。' },
      { type: 'text', html: 'HIDDEN beyond preview' },
    ],
  }, 'publish-dark')
  assert.equal(name, '山谷观测手记')
  assert.equal(height, 220)
  assert.equal(width, 418)
  assert.equal(active, 0)
  assert.deepEqual(lines, ['周五的清晨', '晨雾散去，远处的松林露出了轮廓。', '光照 & 温度 均已记录。'])
  assert.doesNotMatch(text, /HIDDEN/)
})

test('empty pages, language changes and access loss never retain the previous title', async t => {
  const page = await fixture(t)
  const dark = await render(page, { title: '  ' }, 'publish-empty')
  assert.equal(dark.name, '未命名')
  assert.deepEqual(dark.lines, [])
  const light = await render(page, { lang: 'en', theme: 'light' })
  assert.equal(light.name, 'Untitled')
  assert.notEqual(light.color, dark.color)
  for (const state of [{ role: 0 }, { role: 4 }, { ended: true }, { missing: true }, { trash: true }, { publicView: true }]) {
    assert.equal((await render(page, { ...state, title: 'HIDDEN', blocks: [{type:'text',html:'HIDDEN'}] })).text, '')
  }
})

test('long titles and literal markup stay within a narrow sheet', async t => {
  const page = await fixture(t, 320)
  const title = '雨后，沿着河岸向北行走的第三十七天'
  const view = await render(page, {
    theme: 'light', title, blocks: [{ type: 'text', html: '沿岸的树叶沾着雨水，脚下的石阶映出一小片天空。' }],
  }, 'publish-narrow')
  assert.equal(view.name, title)
  assert.equal(view.height, 220)
  assert.equal(view.width, 248)
  assert.equal(view.overflow, false)
  const tag = '<img src="https://synthetic.invalid/title">'
  const literal = await render(page, {
    title: tag, blocks: [{ type: 'text', html: '&lt;img src=x&gt;' }, { type: 'text', html: 'a'.repeat(10000) }],
  })
  assert.equal(literal.name, tag)
  assert.equal(literal.active, 0)
  assert.equal(literal.overflow, false)
  assert.equal(literal.lines[0], '<img src=x>')
  assert.equal(literal.lines[1].length, 120)
})
