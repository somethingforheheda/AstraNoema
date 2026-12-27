import { S } from '../public/state.js'
import { div } from '../public/ui.js'
import { richAnswer } from './answer'
import { paneLive } from './panels'
import type { Draft } from './draft'

type Append = {
  target: string
  arguments: { markdown: string }
  block?: string
  blocks?: string[]
}

// A plan can contain other tools, inserts at an anchor or an incomplete
// streaming proposal. Only complete appends to one page belong beside its blocks.
function appends(ops: readonly Record<string, unknown>[]) {
  const target = ops[0]?.target
  if (typeof target !== 'string' || !target) return
  if (ops.every((op): op is Append => {
    const args = op?.arguments
    return op?.tool === 'append_markdown' && op.target === target &&
      !!args && typeof args === 'object' && 'markdown' in args &&
      typeof args.markdown === 'string' && !!args.markdown &&
      (!('after_block_id' in args) || args.after_block_id == null || args.after_block_id === '') &&
      (op.block === undefined || typeof op.block === 'string') &&
      (op.blocks === undefined || (Array.isArray(op.blocks) && op.blocks.every(id => typeof id === 'string')))
  })) return ops
}
export function appendTarget(ops: readonly Record<string, unknown>[]) {
  return appends(ops)?.[0].target ?? ''
}

function blocks(pid: string) {
  const page = Array.from(document.querySelectorAll<HTMLElement>('.doc[data-doc]'))
    .reverse()
    .find((el) => el.dataset.doc === pid)
  return page?.querySelector<HTMLElement>(':scope > .page-content > .blocks')
}

function scrollTo(node: HTMLElement) {
  node.scrollIntoView({
    block: 'nearest',
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  })
}

function previewKey(ops: readonly Append[]) {
  return ops.map((op) => [op.target, op.block || '', op.arguments.markdown].join('\u001f')).join('\u001e')
}

// Preview nodes live beside the rendered blocks. They never enter the editable document,
// undo stack, collaboration stream or the page text that is sent to the model.
export function inlineAppend(pane: HTMLElement) {
  let current: Draft | undefined
  let observer: MutationObserver | undefined
  let host: HTMLElement | undefined
  let animation = 0
  let shown = ''
  function clear() {
    observer?.disconnect()
    observer = undefined
    if (animation) cancelAnimationFrame(animation)
    animation = 0
    host?.remove()
    host = undefined
    current = undefined
    shown = ''
  }
  function draw(reveal: boolean, ops = current && appends(current.operations)) {
    if (!current || !ops || !paneLive(pane)) return clear()
    const pid = ops[0].target
    const page = S.doc.pages[pid]
    const root = blocks(pid)
    if (!root || !page || page.trash || current.plan?.status || pane.classList.contains('bl-chat-page'))
      return clear()
    if (ops.some((op) => op.block && page.blocks.some((b) => b.id === op.block))) return clear()
    const key = previewKey(ops)
    if (host?.parentNode === root && shown === key) {
      if (reveal) scrollTo(host)
      return
    }
    host?.remove()
    const preview = document.createElement('div')
    preview.className = 'bl-inline-append'
    preview.setAttribute('aria-label', 'AI 新增内容，待确认')
    preview.contentEditable = 'false'
    const marker = div('bl-insert-content')
    for (const op of ops) marker.append(richAnswer(op.arguments.markdown))
    preview.append(marker)
    const last = page.blocks.at(-1)
    const empty = last?.type === 'text' && !last.html && !last.columns
    const anchor =
      empty && root.lastElementChild?.getAttribute('data-bid') === last.id ? root.lastElementChild : null
    root.insertBefore(preview, anchor)
    shown = key
    host = preview
    if (reveal) {
      animation = requestAnimationFrame(() => {
        animation = 0
        if (preview.isConnected) scrollTo(preview)
      })
    }
  }
  function show(draft: Draft, manual: boolean) {
    const ops = appends(draft.operations)
    if (!ops || !paneLive(pane) || pane.classList.contains('bl-chat-page')) return false
    const pid = ops[0].target
    if (!blocks(pid)) return false
    const first = current !== draft
    if (first) {
      clear()
      current = draft
      const container = blocks(pid)?.closest('.scroller, #scroll, #main')
      if (container) {
        observer = new MutationObserver(() => {
          if (host && !host.isConnected) draw(false)
        })
        observer.observe(container, { childList: true, subtree: true })
      }
    }
    draw(first || manual || shown !== previewKey(ops), ops)
    return !!host
  }
  function saved(draft: Draft, reveal = false) {
    if (current === draft) clear()
    if (!paneLive(pane)) return false
    const ops = appends(draft.operations)
    if (!ops || pane.classList.contains('bl-chat-page')) return false
    const root = blocks(ops[0].target)
    if (!root) return false
    const ids = new Set(ops.flatMap(op => op.blocks?.length ? op.blocks : op.block ? [op.block] : []))
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.block[data-bid]')).filter((el) =>
      !!el.dataset.bid && ids.has(el.dataset.bid),
    )
    if (!rows.length) return false
    for (const el of rows) {
      el.classList.add('bl-insert-saved')
      setTimeout(() => el.classList.remove('bl-insert-saved'), 1600)
    }
    if (reveal) scrollTo(rows[0])
    return true
  }
  return { show, clear, saved, active: (draft?: Draft) => !!current && (!draft || current === draft) }
}
