import { btn, div, L, span } from '../public/ui.js'
import { canRenderPDF, typesetRenderer } from './pdf-render'

declare const __BL_TYPST_WORKER__: string
declare const __BL_TYPST_PARTS__: string

type Session = { source: string; signal: AbortSignal; live: () => boolean }
type Result = {
  ready?: boolean
  bytes?: ArrayBuffer
  error?: 'syntax' | 'resource' | 'compile' | 'limit' | 'timeout' | 'unavailable'
  line?: number
  missing?: { line: number; code: number }
}
type Renderer = Awaited<ReturnType<typeof typesetRenderer>>

// Only immutable compiler bytes may outlive a preview. Chromium can evict
// the large data modules from the HTTP cache even in this tab.
let assets: Blob[] | undefined
window.addEventListener('pagehide', () => { assets = undefined })

async function loadPart(path: string, signal: AbortSignal) {
  if (!/^\/bl-[A-Z0-9]{8}\.js$/.test(path)) throw Error()
  const response = await fetch(path, {
    signal, cache: 'force-cache', mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  })
  if (response.status !== 200 || Number(response.headers.get('content-length')) > 8 << 20) throw Error()
  const bytes = await response.blob()
  if (!bytes.size || bytes.size > 8 << 20) throw Error()
  return bytes
}

function compile({ source, signal, live }: Session): Promise<Result> {
  return new Promise(resolve => {
    const worker = new Worker(__BL_TYPST_WORKER__, { type: 'module', name: 'typst' })
    const setup = new AbortController()
    let timer = setTimeout(() => finish({ error: 'unavailable' }), 30000)
    let sent = false, loaded = assets
    function finish(result: Result) {
      if (setup.signal.aborted) return
      clearTimeout(timer)
      setup.abort()
      worker.terminate()
      signal.removeEventListener('abort', cancel)
      resolve(result)
    }
    const cancel = () => finish({ error: 'unavailable' })
    signal.addEventListener('abort', cancel, { once: true })
    worker.onerror = event => { event.preventDefault(); cancel() }
    worker.onmessageerror = cancel
    worker.onmessage = ({ data }: MessageEvent<Result>) => {
      if (!live()) return cancel()
      if (!data.ready || sent) return finish(data)
      // Network and startup time have a separate budget. A busy compiler
      // cannot yield to its own timers, so terminate it from this thread.
      clearTimeout(timer)
      timer = setTimeout(() => finish({ error: 'timeout' }), 4000)
      sent = true
      assets = loaded
      worker.postMessage({ source })
    }
    async function prepare() {
      loaded ??= await Promise.all(__BL_TYPST_PARTS__.split(',').map(path => loadPart(path, setup.signal)))
      if (!live() || setup.signal.aborted) return cancel()
      const parts = await Promise.all(loaded.map(blob => blob.arrayBuffer()))
      if (!live() || setup.signal.aborted) return cancel()
      worker.postMessage({ parts }, parts)
    }
    void prepare().catch(cancel)
  })
}

function problem(result: Result) {
  const prefix = result.line ? L('第 ' + result.line + ' 行 · ', 'Line ' + result.line + ' · ') : ''
  switch (result.error) {
    case 'syntax': return prefix + L('请检查 Typst 语法。', 'Check the Typst syntax.')
    case 'resource': return prefix + L('本地预览无法读取外部文件或包。', 'Local preview cannot load external files or packages.')
    case 'limit': return L('预览最多 12 页、4 MiB。请拆分文档。', 'Split the document into at most 12 pages and 4 MiB per preview.')
    case 'timeout': return L('排版超过 4 秒，已停止。请拆分文档。', 'Typesetting stopped after 4 seconds. Try a shorter document.')
    case 'compile': return L('本地排版失败，请简化公式或拆分文档。', 'Local typesetting failed. Simplify the formula or split the document.')
    default: return L('未能加载本地预览。请检查网络和浏览器支持。', 'Could not load local preview. Check network and browser support.')
  }
}

// Print only static bitmaps. Never expose PDF actions, scripts, links or a
// navigation URL. Keep ordinary workspace printing independent of this action.
async function printPages(renderer: Renderer, { signal, live }: Session) {
  if (document.querySelector('body > .typst-print')) return
  const sheet = div('typst-print'), urls: string[] = []
  let timer: ReturnType<typeof setTimeout>
  function close() {
    clearTimeout(timer)
    window.removeEventListener('afterprint', close)
    signal.removeEventListener('abort', close)
    sheet.remove()
    for (const url of urls.splice(0)) URL.revokeObjectURL(url)
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    for (let index = 1; index <= renderer.count; index++) {
      const { image } = await renderer.render(index, signal)
      if (!live()) return close()
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 1460 / Math.max(image.width, image.height))
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw Error()
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve))
      canvas.width = canvas.height = 0
      if (!live()) return close()
      if (!blob) throw Error()
      const picture = new Image()
      picture.src = URL.createObjectURL(blob)
      urls.push(picture.src)
      sheet.append(picture)
      await picture.decode()
      if (!live()) return close()
    }
    document.body.append(sheet)
    window.addEventListener('afterprint', close, { once: true })
    timer = setTimeout(close, 60000)
    window.print()
  } catch (error) {
    close()
    throw error
  }
}

export async function previewTypst(panel: HTMLElement, session: Session) {
  const { signal, live, source } = session
  if (!live()) return
  if (!source.trim()) return void (panel.textContent = L('请先输入 Typst 源码。', 'Enter some Typst source first.'))
  if (source.length > 32768) return void (panel.textContent = L('预览上限为 32,768 个字符，请拆分源码。', 'Split the source into blocks of up to 32,768 characters.'))
  if (!canRenderPDF() || typeof DecompressionStream !== 'function' || !globalThis.crypto?.subtle ||
      typeof WebAssembly !== 'object' || typeof __BL_TYPST_WORKER__ !== 'string') {
    panel.textContent = L('当前浏览器无法运行本地 Typst 预览。', 'This browser does not support local Typst preview.')
    return
  }
  panel.textContent = L('正在加载本地排版引擎…', 'Loading the local typesetter…')
  const result = await compile(session)
  if (!live()) return
  if (!result.bytes) return void (panel.textContent = problem(result))
  panel.textContent = L('正在生成预览…', 'Preparing preview…')
  let renderer: Renderer
  try {
    renderer = await typesetRenderer(result.bytes, signal)
  } catch (error) {
    if (live()) panel.textContent = problem({ error: error instanceof RangeError ? 'limit' : 'compile' })
    return
  }
  if (!live()) return renderer.close()
  const previous = btn(null, L('上一页', 'Previous'), () => void show(page - 1), 'btn small subtle')
  const next = btn(null, L('下一页', 'Next'), () => void show(page + 1), 'btn small subtle')
  const counter = span({ role: 'status' })
  const print = btn('monitor', L('打印文档', 'Print document'), async () => {
    if (busy || !live()) return
    controls(true)
    counter.textContent = L('准备打印…', 'Preparing…')
    try { await printPages(renderer, session) }
    catch { if (live()) warning.textContent = L('打印预览生成失败。', 'Unable to prepare print preview.') }
    finally { if (live()) controls(false) }
  }, 'btn small subtle')
  const canvas = document.createElement('canvas')
  const viewport = div('typst-sheet', canvas)
  const zoom = btn(null, L('放大', 'Zoom in'), () => {
    if (!live()) return
    const large = viewport.classList.toggle('enlarged')
    const text = large ? L('适应宽度', 'Fit width') : L('放大', 'Zoom in')
    zoom.setAttribute('aria-label', text)
    zoom.textContent = text
    viewport.scrollLeft = large ? (viewport.scrollWidth - viewport.clientWidth) / 2 : 0
  }, 'btn small subtle')
  const warning = div('typst-warning')
  const missing = result.missing
  if (missing) {
    const code = 'U+' + missing.code.toString(16).toUpperCase()
    warning.textContent = L('第 ' + missing.line + ' 行含字体未覆盖的字 ' + code + '，预览可能缺字。',
      'A character on line ' + missing.line + ' (' + code + ') may not display in the bundled fonts.')
  }
  let page = 1, busy = false
  function controls(working: boolean) {
    busy = working
    previous.disabled = busy || page === 1
    next.disabled = busy || page === renderer.count
    print.disabled = zoom.disabled = busy
    counter.textContent = page + ' / ' + renderer.count
  }
  function close() {
    renderer.close()
    canvas.width = canvas.height = 0
  }
  async function show(index: number) {
    if (!live() || busy || index < 1 || index > renderer.count) return
    controls(true)
    try {
      const { image } = await renderer.render(index, signal)
      if (!live()) return close()
      const context = canvas.getContext('2d')
      if (!context) throw Error()
      canvas.width = image.width
      canvas.height = image.height
      context.drawImage(image, 0, 0)
      viewport.scrollTop = 0
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
      page = index
      canvas.setAttribute('aria-label', L('第 ' + page + ' 页', 'Page ' + page))
      controls(false)
    } catch {
      close()
      if (live()) panel.textContent = problem({ error: 'compile' })
    }
  }
  signal.addEventListener('abort', close, { once: true })
  canvas.setAttribute('role', 'img')
  viewport.tabIndex = 0
  viewport.setAttribute('aria-label', L('文档页，可滚动查看', 'Document page, scroll to view'))
  panel.replaceChildren(div('typst-nav', previous, counter, next, zoom, print), warning, viewport)
  await show(1)
}
