// Real extraction, local model, and a new tab with only the saved references.
import assert from 'node:assert/strict'
import test from 'node:test'
import { newOwner, openPage, waitForEditor, withWorkspace } from './browser.mjs'

function file(last = 'Harbour east') {
  const page = contents => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] ' +
    '/Resources << /Font << /F1 6 0 R >> >> /Contents ' + contents + ' 0 R >>'
  const stream = text => {
    const data = text ? 'BT /F1 16 Tf 35 200 Td (' + text + ') Tj ET' : ''
    return '<< /Length ' + data.length + ' >>\nstream\n' + data + '\nendstream'
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    page(7), page(8), page(9), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('Page one'), stream(''), stream(last),
  ]
  let pdf = '%PDF-1.4\n'
  let xref = 'xref\n0 10\n0000000000 65535 f \n'
  objects.forEach((object, index) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
  })
  pdf += xref + 'trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
  return { name: '航线.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) }
}

test('a PDF answer opens physical page 3 across an empty page and checks reselected history by bytes',
  { skip: !process.env.BOUNDLESS_TEAM_BIN && 'requires the Rust lab worker' }, async () => {
    await withWorkspace(async (base, browser) => {
      const { authenticated, cookie } = await newOwner(base)
      const call = async (endpoint, action, fields = {}) => {
        const res = await fetch(base + '/api/' + endpoint, {
          method: 'POST', headers: authenticated, body: JSON.stringify({ action, ...fields }),
        })
        assert.equal(res.status, 200, action)
        return res.json()
      }
      await call('ai', 'provider', {
        name: 'fake', base: 'https://provider.example/v1', secret: 'demo-writing', models: ['quill'],
        defaults: { chat: { model: 'quill' }, agent: { model: 'quill' } },
      })
      const home = (await call('team', 'sync')).doc.home
      const errors = [], external = []
      let extracts = 0
      const page = await openPage(browser, base, cookie)
      const start = async tab => {
        tab.on('pageerror', e => errors.push(e.message))
        tab.on('request', req => {
          if (req.url().endsWith('/api/extract')) extracts++
        })
        tab.setDefaultTimeout(8500)
        await tab.route('**/*', route => {
          const url = new URL(route.request().url())
          if (!/^https?:$/.test(url.protocol) || url.origin === new URL(base).origin) return route.continue()
          external.push(url.origin)
          return route.abort()
        })
        await tab.emulateMedia({ reducedMotion: 'reduce' })
        await tab.goto(base + '/#/' + home)
        await waitForEditor(tab, home)
        await tab.locator('.bl-floating-ai').click()
      }
      const choose = async (tab, button, pdf) => {
        const picker = tab.waitForEvent('filechooser')
        await button.click()
        await (await picker).setFiles(pdf)
      }
      // An encoded NUL in a PDF text run must not fail later, on send.
      const original = file('Har\\000bour east')
      const question = '核对样例第三页'
      // The app's connect-src deliberately excludes blob: fetches. Observe browser
      // object lifetimes without relaxing that policy or bypassing the real APIs.
      await page.addInitScript(() => {
        const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL)
        window.pdfURLs = new Map()
        URL.createObjectURL = value => {
          const href = create(value)
          if (value.type === 'application/pdf') window.pdfURLs.set(href, value)
          return href
        }
        URL.revokeObjectURL = href => {
          window.pdfURLs.delete(href)
          revoke(href)
        }
      })
      await start(page)
      const pane = page.locator('[data-pane=chat]')
      await pane.locator('.bl-review:enabled').click()
      await page.locator('.bl-approval-menu').getByRole('button', { name: '只读', exact: true }).click()
      await pane.locator('[data-tip="添加上下文"]').click()
      await choose(page, page.getByText('添加文件或照片', { exact: true }), original)
      await pane.locator('.bl-file-open:enabled').waitFor()
      const prompt = pane.locator('.bl-prompt[contenteditable=true]')
      await prompt.fill(question)
      await pane.locator('.bl-submit:enabled').waitFor()
      await prompt.press('Enter')
      const inline = pane.locator('.bl-pdf-inline')
      await inline.waitFor()
      assert.equal(await inline.innerText(), 'PDF 1 · 第 3 页')
      await inline.click()
      const body = page.locator('.bl-pdf-text')
      assert.equal(await body.innerText(), 'Harbour east')
      const link = page.locator('a.bl-pdf-original')
      const url = await link.getAttribute('href')
      assert.match(url, /^blob:.+#page=3$/)
      assert.equal(await link.evaluate(a => window.pdfURLs.get(a.href.split('#')[0]).text()), original.buffer.toString())
      if (process.env.BN_SHOTS) await page.screenshot({ path: process.env.BN_SHOTS + '/pdf-local.png' })
      await page.locator('.bl-pdf-nav [data-tip="上一页"]').click()
      assert.match(await body.innerText(), /没有可提取的文字/)
      assert.match(await link.getAttribute('href'), /#page=2$/)
      assert.equal(await page.locator('.modal-head h2').innerText(), 'PDF 1 · 第 2 页')
      await page.locator('.bl-pdf-nav [data-tip="下一页"]').click()
      assert.equal(await body.innerText(), 'Harbour east')
      await page.keyboard.press('Escape')
      await body.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(href => window.pdfURLs.has(href.split('#')[0]), url), false)
      const other = await page.context().newPage()
      await start(other)
      await other.locator('.bl-head-history').click()
      await other.locator('.bl-history-pop').getByText(question, { exact: true }).click()
      await other.locator('.bl-pdf-links button').click()
      const select = other.getByRole('button', { name: '选择原 PDF' })
      const wrong = file('Har\\000bour west')
      assert.equal(wrong.buffer.length, original.buffer.length)
      await choose(other, select, wrong)
      await other.getByText(/文件版本不同/).waitFor()
      assert.equal(await other.locator('.bl-pdf-original').count(), 0)
      await other.setViewportSize({ width: 390, height: 820 })
      await choose(other, select, original)
      const verified = other.locator('.bl-pdf-original')
      await verified.waitFor()
      assert.match(await verified.getAttribute('href'), /^blob:.+#page=3$/)
      const bounds = await verified.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390)
      if (process.env.BN_SHOTS) await other.screenshot({ path: process.env.BN_SHOTS + '/pdf-history.png' })
      assert.equal(extracts, 1)
      assert.deepEqual(errors, [])
      assert.deepEqual(external, [])
      await page.context().close()
    }, { mockAI: true })
  })
