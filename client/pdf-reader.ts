import { btn, closeModal, div, grow, h, ib, pickFiles, span } from '../public/ui.js'
import { box, quiet, sub } from './widgets'
import { canRecognizePDF, canRenderPDF, pdfRecognizer, pdfRenderer } from './pdf-render'
import { applyPDFScans, splitPDFPages, type PDFMetadata, type PDFSource, type PDFCitation } from './pdf-evidence'

type Source = { file: File; pages?: string[] }
type Attachment = {
  apply(text: string, pageLengths: number[]): boolean
  remove(): void
}
type Reader = {
  signal: AbortSignal
  live(): boolean
  source?: Source
  attachment?: Attachment
  retain?(digest: string, source: Source): void
  closed?(): void
}
const label = (doc: number, page: number) => (doc ? 'PDF ' + doc : 'PDF') + ' · 第 ' + page + ' 页'
const marker = /[\[【]\s*PDF\s*(\d{1,3})\s*[:：]\s*(\d{1,3})\s*[\]】]/gi

export function previewPDF(file: File, text: string, pdf: PDFMetadata, signal: AbortSignal, attachment: Attachment) {
  const pages = splitPDFPages(text, pdf.pageLengths)
  openReader({ digest: pdf.digest, document: 0, page: 1, count: pages.length, via: 'label' }, {
    signal, source: { file, pages }, attachment, live: () => !signal.aborted,
  })
}

function openReader(ref: PDFCitation, options: Reader) {
  const { signal, attachment } = options
  const main = div('bl-pdf-content'), actions = div('bl-pdf-nav')
  const scans = new Map<number, string>()
  const noText = new Set<number>()
  let page = ref.page, url = '', done = false, serial = 0, zoom = 1
  let renderer: ReturnType<typeof pdfRenderer> | undefined
  let drawing: AbortController | undefined, scan: AbortController | undefined
  let canvas: HTMLCanvasElement | undefined
  function clearPage() {
    drawing?.abort()
    if (canvas) canvas.width = canvas.height = 0
    canvas = undefined
  }
  function close() {
    if (done) return
    done = true
    serial++
    signal.removeEventListener('abort', dispose)
    scan?.abort()
    clearPage()
    renderer?.close()
    scans.clear()
    if (url) URL.revokeObjectURL(url)
    main.replaceChildren()
    actions.replaceChildren()
    options.closed?.()
  }
  const dialog = box(label(ref.document, page), main, actions, 720, false, close)
  function dispose() {
    if (dialog.isConnected && !dialog.closest('[inert]') && dialog.contains(main)) closeModal()
    close()
  }
  signal.addEventListener('abort', dispose, { once: true })
  const current = () => !done && options.live() && dialog.isConnected

  function unavailable(message: string) {
    if (!current()) return
    main.replaceChildren(sub(message))
    actions.replaceChildren(quiet('关闭', () => closeModal()), grow(),
      attachment ? quiet('移除附件', () => { closeModal(); attachment.remove() }, 'trash') :
        btn('folder', '选择原 PDF', async () => {
          const request = ++serial
          const [file] = await pickFiles('.pdf').catch(() => [])
          if (file && current() && serial === request) await check({ file })
        }, 'btn primary'))
  }

  function draw(source: Source) {
    if (!current()) return
    clearPage()
    const title = label(ref.document, page)
    const heading = dialog.querySelector('.modal-head h2')
    if (heading) heading.textContent = title
    dialog.setAttribute('aria-label', title)
    const visual = div('bl-pdf-visual')
    const controls = div('bl-pdf-controls')
    const copy = div('bl-pdf-copy')
    const notice = h('div', { class: 'bl-sub bl-pdf-status', role: 'status' })
    const origin = h('a', {
      class: 'btn primary bl-pdf-original', href: url + '#page=' + page, target: '_blank',
      rel: 'noopener noreferrer',
    }, '打开 PDF 第 ' + page + ' 页')
    const go = (number: number) => {
      if (!current() || scan || !Number.isInteger(number) || number < 1 || number > ref.count || page === number) return
      page = number
      draw(source)
    }
    const back = ib('left', '上一页', () => go(page - 1))
    const next = ib('right', '下一页', () => go(page + 1))
    const jump = h('input', {
      type: 'number', class: 'bl-pdf-jump', value: String(page), min: '1', max: String(ref.count),
      'aria-label': '跳转页码', inputmode: 'numeric',
    })
    jump.addEventListener('change', () => { go(Number(jump.value)); jump.value = String(page) })
    jump.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); go(Number(jump.value)); jump.value = String(page) }
    })
    actions.replaceChildren(back, jump, span('bl-sub', '/ ' + ref.count), next, grow(), origin)
    main.replaceChildren(
      div('bl-pdf-title', span('truncate', source.file.name), sub(attachment ? '发送文字，不含图片' :
        page !== ref.page ? '原引用在第 ' + ref.page + ' 页' : ref.via === 'quote' ? '原句匹配' : '回答标注的页码')),
      visual, controls, notice, copy,
    )
    if (attachment) main.append(div('bl-pdf-controls',
      quiet('移除附件', () => { closeModal(); attachment.remove() }, 'trash'), grow(),
      quiet('完成', () => closeModal())))
    function text() {
      const entry = source.pages?.[page - 1]
      const pending = scans.get(page)
      copy.replaceChildren(
        pending ? sub('本地 OCR 识别结果，请核对原件' + (attachment ? ' · 尚未采用' : '')) :
          entry === undefined ? sub('已核对原文件，可打开对应页查看。') : '',
      )
      if (pending || entry !== undefined) copy.append(
        h('div', { class: 'bl-file-extract bl-pdf-text', tabindex: 0, 'aria-label': '第 ' + page + ' 页正文' },
          pending || (entry?.trim() ? entry : '这一页没有可提取的文字。')))
    }
    function buttons() {
      back.disabled = !!scan || page <= 1
      next.disabled = !!scan || page >= ref.count
      jump.disabled = !!scan
      controls.replaceChildren()
      if (scan) {
        controls.append(quiet('取消识别', () => scan?.abort()))
        return
      }
      if (canvas) {
        const fit = (nextZoom: number) => {
          zoom = nextZoom
          buttons()
        }
        canvas.style.maxWidth = zoom * 100 + '%'
        canvas.style.maxHeight = zoom * 42 + 'dvh'
        const minus = quiet('缩小', () => fit(zoom - 0.5))
        const plus = quiet('放大', () => fit(zoom + 0.5))
        minus.disabled = zoom <= 1
        plus.disabled = zoom >= 3
        controls.append(minus, quiet(zoom * 100 + '%', () => fit(1)), plus, grow())
        if (canRecognizePDF()) {
          const missing = (n: number) => !source.pages?.[n - 1]?.trim() && !scans.has(n)
          if (missing(page)) controls.append(quiet('识别本页', () => recognize([page])))
          if (attachment && source.pages) {
            const todo = source.pages.map((_, i) => i + 1).filter(n => missing(n) && !noText.has(n))
            if (todo.length > 1 || todo.length === 1 && todo[0] !== page)
              controls.append(quiet('识别无文字页（' + todo.length + '）', () => recognize(todo)))
          }
        }
      }
      if (attachment && scans.size) {
        controls.append(quiet('丢弃', () => {
          scans.clear()
          notice.textContent = ''
          text()
          buttons()
        }), btn(null, '采用识别文字（' + scans.size + ' 页）', () => {
          try {
            const result = applyPDFScans(source.pages!, scans)
            if (!attachment.apply(result.text, result.pageLengths)) return
            source.pages = result.pages
            scans.clear()
            notice.textContent = '识别文字已加入附件，发送后才会交给模型。'
            text()
            buttons()
          } catch (error) {
            notice.textContent = error instanceof Error ? error.message : '无法采用识别文字'
          }
        }, 'btn small primary'))
      }
    }
    async function recognize(numbers: number[]) {
      if (scan || !current() || !renderer) return
      scan = new AbortController()
      const { signal } = scan
      buttons()
      const before = scans.size
      let used = [...scans.values()].reduce((n, value) => n + Array.from(value).length, 0)
      try {
        const read = pdfRecognizer(signal)
        for (const [i, number] of numbers.entries()) {
          notice.textContent = '正在本机识别第 ' + number + ' 页 · ' + (i + 1) + ' / ' + numbers.length
          const frame = await renderer.render(number, signal)
          const value = frame.blank ? '' : await read(frame.image)
          if (!current() || signal.aborted) break
          if (!value) {
            noText.add(number)
            continue
          }
          used += Array.from(value).length
          if (used >= 170000) {
            notice.textContent = '识别文字超过 17 万字，已停止。请拆分 PDF 后再试。'
            return
          }
          scans.set(number, value)
        }
        notice.textContent = scans.size === before ? '没有识别到文字，可以打开原件核对。' :
          '已识别 ' + (scans.size - before) + ' 页。请对照原件检查识别结果。'
      } catch {
        notice.textContent = '本地识别失败，可重试或将扫描页作为图片添加。'
      } finally {
        if (signal.aborted) notice.textContent = '已取消识别。'
        scan.abort()
        scan = undefined
        if (current()) {
          text()
          buttons()
        }
      }
    }
    text()
    buttons()
    if (!renderer) {
      visual.append(sub('当前浏览器无法预览页面，可打开原 PDF 查看。'))
      return
    }
    drawing = new AbortController()
    const painting = drawing.signal
    visual.append(sub('正在显示原页…'))
    void renderer.render(page, painting).then(({ image: bitmap, blank }) => {
      if (!current() || painting.aborted) return
      const face = document.createElement('canvas')
      face.width = bitmap.width
      face.height = bitmap.height
      face.setAttribute('role', 'img')
      face.setAttribute('aria-label', 'PDF 原件第 ' + page + ' 页')
      const context = face.getContext('2d', { alpha: false })
      if (!context) throw Error()
      context.drawImage(bitmap, 0, 0)
      canvas = face
      visual.replaceChildren(h('div', { class: 'bl-pdf-frame', tabindex: 0 }, face))
      if (blank) visual.append(sub('这页看起来是空白页，部分大图可能超出预览限制。可打开原 PDF 核对。'))
      buttons()
    }).catch(() => {
      if (current() && !painting.aborted)
        visual.replaceChildren(sub('无法预览这一页，可打开原 PDF 查看。'))
    })
  }

  async function check(source: Source) {
    const request = ++serial
    if (!current()) return
    main.replaceChildren(sub('正在核对文件版本…'))
    actions.replaceChildren()
    if (!globalThis.crypto?.subtle)
      return unavailable('当前浏览器无法核对原件，请在 HTTPS 下打开。')
    try {
      if (!source.file.size || source.file.size > 15 << 20) throw Error()
      const bytes = await source.file.arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      if (!current() || serial !== request) return
      const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
      if (key !== ref.digest || source.pages && source.pages.length !== ref.count)
        return unavailable('文件版本不同，这条引用已过期。请选择当时使用的原件。')
      // Bind the original link and worker to the same verified bytes.
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
      options.retain?.(key, source)
      if (canRenderPDF()) {
        try { renderer = pdfRenderer(bytes, ref.count) } catch { /* Text and original still available. */ }
      }
      draw(source)
    } catch {
      if (serial === request) unavailable('原文件已变更或无法读取，请重新选择当时使用的原件。')
    }
  }
  if (options.source) void check(options.source)
  else unavailable('原文件已离开当前对话。请选择当时使用的 PDF，浏览器会在本地核对版本。')
  return dispose
}

// File handles and page text live only in this mounted chat. History entries
// retain the content digest and page number so a reselected copy can be checked.
export function pdfReader(signal: AbortSignal, live: () => boolean) {
  const files = new Map<string, Source>()
  let release: (() => void) | undefined
  signal?.addEventListener('abort', () => {
    files.clear()
    release?.()
  }, { once: true })

  function retain(digest: string, source: Source) {
    files.delete(digest)
    files.set(digest, source)
    if (files.size > 8) files.delete(files.keys().next().value!)
  }

  function remember(inputs: readonly PDFSource[]) {
    if (!live() || !inputs?.length) return
    const names = new Set(inputs.map(d => d.file.name))
    for (const [key, old] of files) if (names.has(old.file.name)) files.delete(key)
    for (const entry of inputs) {
      retain(entry.digest, { file: entry.file, pages: splitPDFPages(entry.text, entry.pageLengths) })
    }
  }

  function reader(ref: PDFCitation) {
    if (!live()) return
    release?.()
    release = openReader(ref, {
      signal, live, source: files.get(ref.digest), retain,
      closed() { release = undefined },
    })
  }

  function links(prose: HTMLElement, citations: PDFCitation[]) {
    const byKey = new Map(citations.map(r => [r.document + ':' + r.page, r]))
    const nodes: Text[] = []
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('a,code,pre,button') && /pdf/i.test(node.textContent || ''))
        nodes.push(node as Text)
    }
    for (const text of nodes) {
      const parts = document.createDocumentFragment()
      let from = 0
      for (const match of text.data.matchAll(marker)) {
        const ref = byKey.get(Number(match[1]) + ':' + Number(match[2]))
        if (!ref) continue
        const index = match.index!
        parts.append(text.data.slice(from, index),
          btn(null, label(ref.document, ref.page), () => reader(ref), 'bl-pdf-inline', '查看 PDF 原文'))
        from = index + match[0].length
      }
      if (from) {
        parts.append(text.data.slice(from))
        text.replaceWith(parts)
      }
    }
    return div('bl-chiprow bl-pdf-links', citations.map(ref =>
      quiet(label(ref.document, ref.page), () => reader(ref), 'page')))
  }
  return { links, remember }
}
