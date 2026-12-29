import type { Block, Page } from './types.js'
import { S, change, title, viewOwner } from './state.js'
import { btn, copyText, div, grow, h, L, pref, preferences, select } from './ui.js'
import { plain } from './rich.js'
import { flashCopied } from './motion.js'
import { renderDiagram } from './diagram-renderer.js'

// A selection covers the lines it touches, excluding a line that starts at
// its end. Map both endpoints separately, including backwards selections
// and endpoints inside a removed indentation prefix.
export function indentCodeText(text: string, anchor: number, focus: number, outdent: boolean) {
  const start = Math.min(anchor, focus), end = Math.max(anchor, focus)
  if (start === end && !outdent) {
    return { text: text.slice(0, start) + '  ' + text.slice(start), anchor: start + 2, focus: start + 2 }
  }
  const from = start ? text.lastIndexOf('\n', start - 1) + 1 : 0
  const br = text.indexOf('\n', end === start ? end : end - 1)
  const to = br < 0 ? text.length : br
  let at = from, nextAnchor = anchor, nextFocus = focus
  const lines = text.slice(from, to).split('\n').map(line => {
    const remove = outdent ? (line.match(/^(?:[ \u00a0]{1,2}|\t)/)?.[0].length ?? 0) : 0
    const prefix = !outdent && line ? '  ' : ''
    const shift = (pos: number) => pos <= at ? 0 : prefix.length - Math.min(remove, pos - at)
    nextAnchor += shift(anchor)
    nextFocus += shift(focus)
    at += line.length + 1
    return prefix + line.slice(remove)
  })
  const next = text.slice(0, from) + lines.join('\n') + text.slice(to)
  if (next !== text) return { text: next, anchor: nextAnchor, focus: nextFocus }
}

type Mode = 'code' | 'preview' | 'split'

const names = [
  'Plain text', 'Mermaid', 'Typst', 'JavaScript', 'TypeScript', 'Python', 'SQL', 'Shell', 'JSON', 'HTML', 'CSS',
  'Go', 'Java', 'C', 'C++', 'C#', 'Rust', 'Markdown', 'Formula', 'Assembly', 'Bash', 'Clojure', 'Dart',
  'Diff', 'Dockerfile', 'Elixir', 'Erlang', 'F#', 'GraphQL', 'Groovy', 'Haskell', 'INI', 'JSX', 'Julia',
  'Kotlin', 'LaTeX', 'Less', 'Lua', 'Makefile', 'MATLAB', 'Nginx', 'Objective-C', 'Perl', 'PHP',
  'PowerShell', 'Protobuf', 'R', 'Ruby', 'Scala', 'SCSS', 'Solidity', 'Swift', 'TOML', 'TSX', 'Vue',
  'XML', 'YAML', 'Zig',
]
const keywords: Record<string, string> = {
  'Plain text': '纯文本 txt', Mermaid: 'mmd diagram flowchart sequence 流程图 时序图 甘特图 图表',
  Typst: 'typ 技术文档 数学 公式 排版', JavaScript: 'js', TypeScript: 'ts', Python: 'py', Go: 'golang', 'C++': 'cpp', 'C#': 'csharp',
  Markdown: 'md', PowerShell: 'pwsh ps1', Shell: 'sh zsh', YAML: 'yml', Rust: 'rs', Ruby: 'rb',
}
const languages = names.map(name => [name, name, { keywords: keywords[name], icon: 'code', menuOnly: true }])
const isDiagram = (language: unknown) => typeof language === 'string' && /^(mermaid|mmd)$/i.test(language.trim())
const darkTheme = () => document.documentElement.dataset.theme !== 'light'
// A lone <br> inside code is a newline, even though it also represents an empty rich editor.
function codeText(html = ''): string {
  return /&|<(?!br\s*\/?>)/i.test(html) ? plain(html) : html.replace(/<br\s*\/?>/gi, '\n')
}

// Keep the view in this workspace's local UI preferences. Store IDs only, never the source.
function remember(key: string, mode: Mode): void {
  const views = pref.diagramViews
  const next: Record<string, Mode> = views && typeof views === 'object' ? { ...views } : {}
  delete next[key]
  if (mode !== 'split') next[key] = mode
  for (const old of Object.keys(next).slice(0, -128)) delete next[old]
  pref.diagramViews = next
  preferences()
}

// A full redraw replaces the article and may also remove a side peek. One observer
// covers these detachments, independent of how many diagrams the page contains.
const mounted = new Map<HTMLElement, () => void>()
let detach: MutationObserver | undefined
function onRemoval(root: HTMLElement, dispose: () => void): void {
  mounted.set(root, dispose)
  if (detach) return
  detach = new MutationObserver(records => {
    if (!records.some(record => record.removedNodes.length)) return
    for (const [element, release] of mounted) {
      if (element.isConnected) continue
      mounted.delete(element)
      release()
    }
    if (!mounted.size) {
      detach?.disconnect()
      detach = undefined
    }
  })
  detach.observe(document.body, { childList: true, subtree: true })
}

interface PreviewOptions {
  root: HTMLElement
  header: HTMLElement
  source: HTMLElement
  editor: HTMLElement
  wrap: HTMLButtonElement
  key: string
  block: Block
  current: () => boolean
  render: typeof renderDiagram
}

function addPreview({ root, header, source, editor, wrap, key, block, current, render }: PreviewOptions): void {
  const saved: unknown = pref.diagramViews?.[key]
  let mode: Mode = saved === 'code' || saved === 'preview' ? saved : 'split'
  const controls: HTMLElement = h('div', { class: 'code-views', role: 'group', 'aria-label': L('图表视图', 'Diagram view') })
  const buttons = new Map<Mode, HTMLButtonElement>()
  const status: HTMLElement = h('div', { class: 'diagram-status', role: 'status' })
  const panel: HTMLElement = h('figure', { class: 'code-preview', 'aria-label': L('图表预览', 'Diagram preview') }, status)
  header.insertBefore(controls, wrap)
  root.append(panel)
  let visible = false, composing = false, showSource = false, version = 0
  let pending: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let shown: { image: HTMLImageElement; url: string } | undefined
  let lastHTML: string | undefined, lastDark: boolean | undefined

  function layout(): void {
    root.dataset.view = mode
    source.hidden = wrap.hidden = mode === 'preview' && !showSource
    panel.hidden = mode === 'code'
    for (const [id, button] of buttons) {
      button.setAttribute('aria-pressed', String(mode === id))
      button.tabIndex = mode === id ? 0 : -1
    }
  }
  function clear(): void {
    version++
    pending?.abort()
    pending = undefined
    clearTimeout(timer)
    if (shown) {
      shown.image.onload = shown.image.onerror = null
      shown.image.remove()
      URL.revokeObjectURL(shown.url)
      shown = undefined
    }
    panel.removeAttribute('aria-busy')
    status.hidden = true
  }
  function fallback(reason: string, retry: boolean): void {
    clear()
    // Keep the same editable node available for corrections, even in preview-only mode.
    showSource = true
    layout()
    status.hidden = false
    status.classList.toggle('diagram-error', retry)
    status.replaceChildren(reason)
    if (retry) status.append(btn('refresh', L('重试', 'Retry'), () => schedule(0, true), 'btn small subtle'))
  }
  function failed(error?: unknown): void {
    const line = error instanceof Error && /\bline\s+(\d{1,6})\b/i.exec(error.message)?.[1]
    const reason = line ? L('请检查 Mermaid 代码的第 ' + line + ' 行。', 'Check line ' + line + ' of the Mermaid source.')
      : L('无法预览 Mermaid 图表。', 'Unable to preview this Mermaid diagram.')
    fallback(reason, true)
  }
  async function draw(ticket: number, html: string, dark: boolean): Promise<void> {
    const valid = () => ticket === version && !composing && current() && isDiagram(block.language) && mode !== 'code' &&
      (block.html || '') === html && darkTheme() === dark
    if (!valid()) return
    try {
      const text = codeText(html)
      if (!text.trim()) return fallback(L('没有可预览的 Mermaid 代码。', 'No Mermaid code to preview.'), false)
      pending = new AbortController()
      const url = await render(text, dark, pending.signal)
      if (!valid()) return URL.revokeObjectURL(url)
      if (!url.startsWith('blob:')) return failed()
      const image = document.createElement('img')
      shown = { image, url }
      image.alt = L('Mermaid 图表', 'Mermaid diagram')
      image.tabIndex = 0
      image.setAttribute('role', 'button')
      image.setAttribute('aria-label', L('缩放 Mermaid 图表', 'Zoom Mermaid diagram'))
      image.setAttribute('aria-pressed', 'false')
      image.title = L('点击放大或还原', 'Click to zoom in or out')
      const zoom = (event: Event) => {
        if (!valid()) return
        event.preventDefault()
        event.stopPropagation()
        image.setAttribute('aria-pressed', String(image.getAttribute('aria-pressed') !== 'true'))
        panel.scrollLeft = panel.scrollTop = 0
      }
      image.addEventListener('click', zoom)
      image.addEventListener('keydown', event => {
        if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) zoom(event)
      })
      image.draggable = false
      image.hidden = true
      image.onload = () => {
        if (!valid()) {
          if (shown?.image === image) clear()
          return
        }
        if (showSource && mode === 'preview' && document.activeElement === editor) mode = 'split'
        showSource = false
        layout()
        image.hidden = false
        status.hidden = true
        panel.removeAttribute('aria-busy')
      }
      image.onerror = () => {
        if (valid()) failed()
        else if (shown?.image === image) clear()
      }
      panel.append(image)
      image.src = url
    } catch (error) {
      if (valid()) failed(error)
    }
  }
  function schedule(delay = 240, force = false): void {
    const html = block.html || '', dark = darkTheme()
    if (!force && html === lastHTML && lastDark === dark) return
    lastHTML = html
    lastDark = dark
    clear()
    if (!visible || composing || mode === 'code' || !current()) return
    status.hidden = false
    status.classList.remove('diagram-error')
    status.textContent = L('正在生成图表…', 'Rendering diagram…')
    panel.setAttribute('aria-busy', 'true')
    const ticket = version
    timer = setTimeout(() => void draw(ticket, html, dark), delay)
  }
  function choose(next: Mode): void {
    if (mode === next || !current()) return
    const wasCode = mode === 'code'
    mode = next
    remember(key, mode)
    layout()
    // Split and preview share the same image. Source-only mode needs no renderer.
    if (wasCode || mode === 'code') schedule(0, true)
  }
  for (const [id, label] of [
    ['code', L('代码', 'Code')], ['preview', L('预览', 'Preview')], ['split', L('拆分', 'Split')],
  ] as const) {
    const button: HTMLButtonElement = btn(null, label, () => choose(id), 'btn small subtle')
    button.dataset.view = id
    button.addEventListener('keydown', event => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!step) return
      event.preventDefault()
      const modes = [...buttons.keys()]
      const next = modes[(modes.indexOf(id) + step + modes.length) % modes.length]!
      choose(next)
      buttons.get(next)?.focus({ preventScroll: true })
    })
    buttons.set(id, button)
    controls.append(button)
  }
  layout()
  queueMicrotask(() => {
    if (!current()) return
    const events = new AbortController(), { signal } = events
    editor.addEventListener('compositionstart', () => { composing = true }, { signal })
    const finish = () => { composing = false; schedule(240, true) }
    editor.addEventListener('compositionend', finish, { signal })
    editor.addEventListener('ink:composition-recovered', finish, { signal })
    editor.addEventListener('input', () => schedule(), { signal })
    // Remote text-only sync uses fillRich without dispatching an input event.
    const edits = new MutationObserver(() => schedule())
    edits.observe(editor, { characterData: true, subtree: true, childList: true })
    edits.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    let viewport: IntersectionObserver | undefined
    const activate = () => {
      if (visible || !current()) return
      visible = true
      viewport?.disconnect()
      schedule(0, true)
    }
    if (typeof IntersectionObserver === 'function') {
      viewport = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) activate()
      }, { rootMargin: '180px' })
      viewport.observe(root)
    } else activate()
    onRemoval(root, () => {
      clear()
      edits.disconnect()
      viewport?.disconnect()
      events.abort()
    })
  })
}

// Typst is user-initiated even when an untrusted shared page contains code.
// Allow one preview at a time. A new projection, edit or view drops the old
// preview, including any compilation or pagination still in flight.
let closeTypeset: (() => void) | undefined
function addTypeset(root: HTMLElement, header: HTMLElement, wrap: HTMLButtonElement,
    editor: HTMLElement, block: Block, current: () => boolean) {
  const label = L('排版预览', 'Preview')
  const button = btn(null, label, toggle, 'btn small subtle typst-toggle',
    L('在本机排版。首次最多加载约 22 MB', 'Typeset locally. Up to about 22 MB on first use.'))
  button.setAttribute('aria-expanded', 'false')
  header.insertBefore(button, wrap)
  let close: (() => void) | undefined
  function toggle() {
    if (close) return close()
    if (!current() || !S.team?.previewTypst) return
    closeTypeset?.()
    const html = block.html, language = block.language, owner = viewOwner(), access = S.team.access
    const panel = h('figure', { class: 'typst-preview', 'aria-label': L('Typst 排版预览', 'Typst preview'), 'aria-live': 'polite' })
    panel.textContent = L('正在加载预览…', 'Loading preview…')
    const controller = new AbortController(), { signal } = controller
    function live() {
      return !signal.aborted && panel.isConnected && owner() && S.team?.access === access &&
        current() && block.language === language && block.html === html
    }
    function dismiss() {
      if (signal.aborted) return
      controller.abort()
      clearInterval(check)
      edits.disconnect()
      mounted.delete(root)
      if (!mounted.size) {
        detach?.disconnect()
        detach = undefined
      }
      panel.replaceChildren()
      panel.remove()
      button.textContent = label
      button.setAttribute('aria-label', label)
      button.setAttribute('aria-expanded', 'false')
      if (closeTypeset === dismiss) closeTypeset = undefined
      close = undefined
    }
    close = closeTypeset = dismiss
    const edits = new MutationObserver(dismiss)
    edits.observe(editor, { characterData: true, childList: true, subtree: true })
    editor.addEventListener('beforeinput', dismiss, { signal })
    editor.addEventListener('input', dismiss, { signal })
    window.addEventListener('pagehide', dismiss, { signal })
    const check = setInterval(() => { if (!live()) dismiss() }, 400)
    onRemoval(root, dismiss)
    header.after(panel)
    const active = L('关闭预览', 'Close preview')
    button.textContent = active
    button.setAttribute('aria-label', active)
    button.setAttribute('aria-expanded', 'true')
    void S.team.previewTypst(panel, { source: codeText(html), signal, live }).catch(() => {
      if (live()) panel.textContent = L('暂时无法打开排版预览。', 'Preview is currently unavailable.')
    })
  }
}

export function codeBlock(page: Page, block: Block, editor: HTMLElement, render = renderDiagram): HTMLElement {
  const root: HTMLElement = div('code-block')
  const current = () => root.isConnected && S.doc?.pages[page.id] === page && page.blocks.includes(block) &&
    block.type === 'code' && (!S.team || !S.team.ended && S.team.role(page) >= 1)
  const writable = () => !page.locked && (!S.team || !S.team.paused && S.team.canEdit(page))
  const raw = typeof block.language === 'string' && block.language.trim() ? block.language : 'Plain text'
  const normalized = raw.trim().toLowerCase()
  const known = names.find(name => name.toLowerCase() === normalized)
  const language: HTMLButtonElement = select(
    known ? languages : [[raw, raw], ...languages], known || raw,
    (name: string) => {
      if (!current() || !writable() || !names.includes(name)) {
        language.value = known || raw
        return
      }
      change(title(page), () => { block.language = name }, true, page, '', 'page')
      S.focusBlock?.(page, block)
    },
    'btn small subtle code-lang', { label: L('代码语言', 'Code language'), search: L('搜索语言…', 'Find a language…') },
  )
  if (!writable()) {
    language.disabled = true
    editor.contentEditable = 'false'
    editor.setAttribute('aria-readonly', 'true')
  }
  const source: HTMLElement = div('code-source', editor)
  let noWrap = !!block.noWrap
  const wrap: HTMLButtonElement = btn('wrap', L('换行', 'Wrap'), () => {
    if (!current()) return
    if (writable()) {
      change(title(page), () => { block.noWrap = !block.noWrap }, false, page, '', 'page')
      noWrap = !!block.noWrap
    } else noWrap = !noWrap
    applyWrap()
  }, 'btn small subtle code-wrap')
  function applyWrap(): void {
    source.classList.toggle('raw-code', noWrap)
    wrap.classList.toggle('active', !noWrap)
    wrap.setAttribute('aria-pressed', String(!noWrap))
  }
  applyWrap()
  const copy: HTMLButtonElement = btn('duplicate', L('复制', 'Copy'), () => {
    if (!current()) return
    void copyText(codeText(block.html))
    flashCopied(copy)
  }, 'btn small subtle code-copy')
  const header: HTMLElement = div('code-head', language, wrap, copy)
  root.append(header, source)
  if (isDiagram(raw)) addPreview({
    root, header, source, editor, wrap, key: JSON.stringify([page.id, block.id]), block, current, render,
  })
  if (normalized === 'typst' && S.team?.previewTypst) addTypeset(root, header, wrap, editor, block, current)
  header.insertBefore(grow(), wrap)
  return root
}
