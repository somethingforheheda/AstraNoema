import { btn, closeModal, div, grow, h, ib, pickFiles, span } from '../public/ui.js'
import { box, quiet, sub } from './widgets'
import { splitPDFPages, type PDFSource, type PDFCitation } from './pdf-evidence'

type Source = { file: File; pages?: string[] }
const label = (doc: number, page: number) => 'PDF ' + doc + ' · 第 ' + page + ' 页'
const marker = /[\[【]\s*PDF\s*(\d{1,3})\s*[:：]\s*(\d{1,3})\s*[\]】]/gi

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
    let page = ref.page, url = '', done = false, serial = 0
    const main = div('bl-pdf-content')
    const actions = div('bl-pdf-nav')
    const title = label(ref.document, ref.page)
    function close() {
      if (done) return
      done = true
      serial++
      if (url) URL.revokeObjectURL(url)
      main.replaceChildren()
      actions.replaceChildren()
      release = undefined
    }
    const dialog = box(title, main, actions, 670, false, close)
    release = () => {
      if (dialog.isConnected && !dialog.closest('[inert]') && dialog.querySelector('.bl-pdf-content')) closeModal()
      close()
    }
    const current = () => !done && live() && dialog.isConnected
    function unavailable(message: string) {
      if (!current()) return
      main.replaceChildren(sub(message))
      actions.replaceChildren(quiet('关闭', () => closeModal()), grow(),
        btn('folder', '选择原 PDF', async () => {
          const request = ++serial
          const [file] = await pickFiles('.pdf').catch(() => [])
          if (file && current() && serial === request) await check({ file })
        }, 'btn primary'))
    }
    function draw(source: Source) {
      if (!current()) return
      const heading = dialog.querySelector('.modal-head h2')
      const currentTitle = label(ref.document, page)
      if (heading) heading.textContent = currentTitle
      dialog.setAttribute('aria-label', currentTitle)
      const entry = source.pages?.[page - 1]
      const origin = h('a', {
        class: 'btn primary bl-pdf-original', href: url + '#page=' + page, target: '_blank',
        rel: 'noopener noreferrer',
      }, '打开 PDF 第 ' + page + ' 页')
      main.replaceChildren(
        div('bl-pdf-title', span('truncate', source.file.name),
          sub(page !== ref.page ? '原引用在第 ' + ref.page + ' 页' : ref.via === 'quote' ? '原句匹配' : '回答标注的页码')),
        entry === undefined ? sub('已核对原文件，可打开对应页查看。') :
          h('div', { class: 'bl-file-extract bl-pdf-text', tabindex: 0, 'aria-label': '第 ' + page + ' 页正文' },
            entry.trim() || '这一页没有可提取的文字。'),
      )
      const turn = (step: number) => {
        if (!current() || page + step < 1 || page + step > ref.count) return
        page += step
        draw(source)
      }
      const back = ib('left', '上一页', () => turn(-1))
      const next = ib('right', '下一页', () => turn(1))
      back.disabled = page <= 1
      next.disabled = page >= ref.count
      actions.replaceChildren(back, span('bl-sub', page + ' / ' + ref.count), next, grow(), origin)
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
        // Bind the actual bytes that were just checked, not a mutable path.
        url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
        retain(key, source)
        draw(source)
      } catch {
        if (serial === request) unavailable('原文件已变更或无法读取，请重新选择当时使用的原件。')
      }
    }
    const stored = files.get(ref.digest)
    if (stored) void check(stored)
    else unavailable('原文件已离开当前对话。请选择当时使用的 PDF，浏览器会在本地核对版本。')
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
