// Real extraction, local model, and a new tab with only the saved references.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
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

async function mockOwner(base) {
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
  return { cookie, home }
}

test('a PDF answer opens physical page 3 across an empty page and checks reselected history by bytes',
  { skip: !process.env.BOUNDLESS_TEAM_BIN && 'requires the Rust lab worker' }, async () => {
    await withWorkspace(async (base, browser) => {
      const { cookie, home } = await mockOwner(base)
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
      await page.locator('.bl-pdf-frame canvas').waitFor()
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
      // Readers without workers keep page text and the verified native link.
      await page.evaluate(() => { window.nativeWorker = window.Worker; window.Worker = undefined })
      await inline.click()
      await page.getByText(/当前浏览器无法预览页面/).waitFor()
      assert.equal(await body.innerText(), 'Harbour east')
      assert.match(await link.getAttribute('href'), /#page=3$/)
      assert.equal(await page.locator('.bl-pdf-frame canvas').count(), 0)
      await page.keyboard.press('Escape')
      await page.evaluate(() => { window.Worker = window.nativeWorker })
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
      await other.locator('.bl-pdf-frame canvas').waitFor()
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

// Embed synthetic pixels without a text layer. Page 2 is intentionally blank.
// Use one bundled face for every line. Host fallback fonts can change how
// the OCR engine segments even the adjacent Chinese lines in this scan.
async function scannedFile(tab, mixed = false, width = 1100) {
  const jpeg = await tab.evaluate(async () => {
    const font = await new FontFace('ScanFixture', 'url(/bn-rounded.woff2)').load()
    document.fonts.add(font)
    const canvas = document.createElement('canvas')
    canvas.width = 1100
    canvas.height = 550
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    ctx.font = '50px ScanFixture'
    ctx.fillText('星念测试文件', 85, 170)
    ctx.fillText('长江大桥欢迎您', 85, 390)
    ctx.font = 'bold 48px ScanFixture'
    ctx.fillText('HELLO WORLD 2048', 85, 280)
    return canvas.toDataURL('image/jpeg', 0.96).split(',')[1]
  })
  const bytes = Buffer.from(jpeg, 'base64').toString('latin1')
  const page = content => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 275] ' +
    '/Resources << /Font << /F1 6 0 R >> /XObject << /Scan 7 0 R >> >> /Contents ' + content + ' 0 R >>'
  const stream = (data, dict = '') => '<< ' + dict + ' /Length ' + data.length + ' >>\nstream\n' + data + '\nendstream'
  const scan = 'q 550 0 0 275 0 0 cm /Scan Do Q'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    page(8), page(9), page(10), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(bytes, '/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 ' +
      '/Filter /DCTDecode /Width ' + width + ' /Height 550'),
    stream(mixed ? 'BT /F1 26 Tf 35 180 Td (Native heading) Tj ET' : scan), stream(''), stream(scan),
  ]
  let pdf = '%PDF-1.4\n'
  let xref = 'xref\n0 11\n0000000000 65535 f \n'
  objects.forEach((object, index) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
  })
  pdf += xref + 'trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
  return { name: mixed ? '混合文档.pdf' : '扫描样例.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf, 'latin1') }
}

test('offline rendering and opt-in OCR preserve native pages, byte identity and physical page numbers',
  { skip: !process.env.BOUNDLESS_TEAM_BIN && 'requires the Rust lab worker' }, async () => {
    await withWorkspace(async (base, browser) => {
      const { cookie } = await mockOwner(base)
      const manifest = JSON.parse(await readFile(new URL('../../team/static/chunks.json', import.meta.url), 'utf8'))
      const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 2 })
      const [name, value] = cookie.split('=')
      await context.addCookies([{ name, value, url: base }])
      const page = await context.newPage()
      page.setDefaultTimeout(15000)
      const errors = [], outside = [], sent = [], extracts = []
      const ocrFiles = []
      for (const file of manifest.files) {
        const data = await readFile(new URL('../../team/static/' + file, import.meta.url))
        if (data.subarray(0, 48).toString().startsWith('/*! bl-wasm-worker-v1:ocr */\n')) ocrFiles.push(file)
      }
      assert.equal(ocrFiles.length, 1)
      assert.ok(!manifest.preload.includes(ocrFiles[0]))
      const ocr = '/' + ocrFiles[0]
      page.on('pageerror', error => errors.push(error.message))
      await context.route('**/*', route => {
        const request = route.request()
        const { origin, pathname } = new URL(request.url())
        if (origin !== new URL(base).origin) {
          outside.push(origin)
          return route.abort()
        }
        if (pathname.endsWith('/api/extract')) extracts.push(request.url())
        if (pathname.endsWith('/api/ai') && request.method() === 'POST') {
          const body = request.postDataJSON()
          if (body.action === 'generate') sent.push(body)
        }
        return route.continue()
      })
      // Keep the browser's native workers and control only the failure cases.
      await page.addInitScript(path => {
        window.recognition = { created: 0, live: 0, mode: '' }
        window.Worker = class extends Worker {
          constructor(url, options) {
            const isOCR = new URL(url, location.href).pathname === path
            const state = window.recognition
            if (isOCR && state.mode === 'fail') throw Error('OCR disabled')
            super(url, options)
            if (isOCR) {
              state.created++
              state.live++
              this.terminate = () => { state.live--; super.terminate() }
              if (state.mode === 'hold') this.postMessage = () => {}
            }
          }
        }
      }, ocr)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(base)
      await waitForEditor(page)
      await page.locator('.bl-floating-ai').click()
      const pane = page.locator('[data-pane=chat]')
      await pane.locator('.bl-review:enabled').click()
      await page.locator('.bl-approval-menu').getByRole('button', { name: '只读', exact: true }).click()
      const add = async pdf => {
        await pane.locator('[data-tip="添加上下文"]').click()
        const picker = page.waitForEvent('filechooser')
        await page.getByText('添加文件或照片', { exact: true }).click()
        await (await picker).setFiles(pdf)
        await pane.locator('.bl-file-open:enabled').click()
      }
      const button = name => page.getByRole('button', { name, exact: true })
      const canvas = page.locator('.bl-pdf-frame canvas')
      const transcript = page.locator('.bl-pdf-text')
      const status = page.locator('.bl-pdf-status')
      const mode = value => page.evaluate(value => { window.recognition.mode = value }, value)
      const scan = await scannedFile(page)
      await add(scan)
      await canvas.waitFor()
      assert.equal(await page.evaluate(() => window.recognition.created), 0)
      const first = await canvas.evaluate(c => ({
        w: c.width, h: c.height, css: c.getBoundingClientRect().width, dpi: devicePixelRatio,
      }))
      assert.ok(first.w * first.h <= 3000000 && first.w >= first.css * first.dpi)
      await button('放大').click()
      assert.ok((await canvas.boundingBox()).width > first.css)
      await button('150%').click()
      await mode('fail')
      await button('识别本页').click()
      assert.match(await status.innerText(), /失败/)
      await mode('hold')
      await button('识别本页').click()
      await button('取消识别').click()
      await page.getByText('已取消识别。').waitFor()
      assert.equal(await page.evaluate(() => window.recognition.live), 0)
      await mode('')
      const began = Date.now()
      await button('识别无文字页（3）').click()
      await button('采用识别文字（2 页）').waitFor()
      const candidate = await transcript.innerText()
      console.log('Two scanned pages and one blank page, local OCR ms', Date.now() - began, first)
      assert.match(candidate, /HELLO WORLD 2048/)
      assert.match(candidate.replace(/\s/g, ''), /星念测试文件/)
      assert.match(candidate.replace(/\s/g, ''), /长江大桥欢迎您/)
      assert.equal(await page.evaluate(() => window.recognition.live), 0)
      assert.equal(sent.length, 0)
      if (process.env.BN_SHOTS) await page.screenshot({ path: process.env.BN_SHOTS + '/pdf-scan.png' })
      await button('丢弃').click()
      assert.match(await transcript.innerText(), /没有可提取/)
      await button('完成').click()
      const task = pane.locator('.bl-prompt[contenteditable=true]')
      await task.fill('核对样例第三页')
      assert.match(await pane.locator('.bl-submit:disabled').getAttribute('data-tip'), /请点开扫描件/)
      await task.fill('')
      assert.equal(sent.length, 0)
      await pane.locator('.bl-file-open:enabled').click()
      await button('移除附件').click()

      const mixed = await scannedFile(page, true)
      await add(mixed)
      await canvas.waitFor()
      assert.equal(await transcript.innerText(), 'Native heading')
      assert.equal(await button('识别本页').count(), 0)
      await button('识别无文字页（2）').click()
      await button('采用识别文字（1 页）').waitFor()
      await page.setViewportSize({ width: 390, height: 820 })
      const jump = page.locator('.bl-pdf-jump')
      await jump.fill('3')
      await jump.press('Enter')
      await page.locator('.bl-pdf-frame canvas[aria-label="PDF 原件第 3 页"]').waitFor()
      assert.match(await transcript.innerText(), /HELLO WORLD 2048/)
      if (process.env.BN_SHOTS) await page.screenshot({ path: process.env.BN_SHOTS + '/pdf-scan-mobile.png' })
      assert.ok(await canvas.evaluate(c => c.getBoundingClientRect().right <= innerWidth))
      await button('采用识别文字（1 页）').click()
      assert.match(await transcript.innerText(), /本地 OCR 识别/)
      await button('完成').click()
      await page.setViewportSize({ width: 1300, height: 900 })
      const prompt = pane.locator('.bl-prompt[contenteditable=true]')
      await prompt.fill('核对样例第三页')
      await pane.locator('.bl-submit:enabled').click()
      await pane.locator('.bl-pdf-inline').click()
      assert.match(await transcript.innerText(), /本地 OCR 识别/)
      assert.match(await page.locator('.bl-pdf-original').getAttribute('href'), /#page=3$/)
      assert.equal(sent.length, 1)
      const { selected, pdfFiles } = sent[0]
      const { digest, offset, pageLengths } = pdfFiles[0]
      assert.equal(digest, createHash('sha256').update(mixed.buffer).digest('hex'))
      const body = Array.from(selected).slice(offset).join('')
      assert.match(body, /^Native heading\n\n【本地 OCR 识别/)
      assert.deepEqual(pageLengths, [14, 0, Array.from(body.slice(16)).length])
      assert.ok(!JSON.stringify(sent).includes('data:image'))
      await page.keyboard.press('Escape')
      await canvas.waitFor({ state: 'detached' })

      // A decoded scan over 16 megapixels falls back to the verified original.
      await add(await scannedFile(page, false, 40000))
      await page.getByText(/超出预览限制|无法预览这一页/).waitFor()
      assert.match(await page.locator('.bl-pdf-original').getAttribute('href'), /#page=1$/)
      await button('移除附件').click()
      await add(scan)
      await canvas.waitFor()
      await mode('hold')
      await button('识别本页').click()
      await button('取消识别').waitFor()
      await page.evaluate(() => window.dispatchEvent(new Event('bl:end')))
      await canvas.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.recognition.live), 0)
      assert.equal(extracts.length, 4)
      assert.deepEqual(outside, [])
      assert.deepEqual(errors, [])
      await context.close()
    }, { mockAI: true })
  })
