import { trashed } from '../public/model.js'
import { plain } from '../public/rich.js'
import { canManagePage, S } from '../public/state.js'
import { div, icon, L, span } from '../public/ui.js'
import type { Page } from './net'

const prose = new Set(['text', 'h1', 'h2', 'h3', 'quote', 'bullet', 'todo', 'number', 'callout'])
const formatting = /<\/?(?:b|strong|i|em|u|s|del|strike|mark|code|kbd|sup|sub|span)\s*>/gi

// Use only ordinary top-level prose from the requested page. Never resolve
// mentions, traverse a subpage, inspect record fields or mount a rich editor.
function excerpt(page: Page): HTMLElement[] {
  const lines: HTMLElement[] = []
  for (const b of page.blocks.slice(0, 24)) {
    if (b.depth || b.trash || b.hidden || b.private || b.page || b.db || b.linked || b.media ||
        b.aiSpec || b.agentId || !prose.has(b.type) || typeof b.html !== 'string') continue
    const value = b.html.slice(0, 2048).replace(/<br\s*\/?>/gi, ' ').replace(formatting, '')
    // Unknown markup, attributes and private placeholders disqualify this
    // paragraph. Only entity decoding remains for the shared plain-text reader.
    if (value.includes('<')) continue
    const text = (value.includes('&') ? plain(value) : value).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const cls = /^h[123]$/.test(b.type) ? 'bl-publish-preview-heading' : 'bl-publish-preview-line'
    lines.push(div({ class: cls, dir: 'auto' }, Array.from(text).slice(0, 120).join('')))
    if (lines.length === 3) break
  }
  return lines
}

/** A local, noninteractive snapshot. Publishing and grant checks stay in the share dialog. */
export function publishPreview(pid: string): HTMLElement {
  const doc = S.doc
  const page = doc?.pages[pid]
  if (!page || page.id !== pid || !Object.hasOwn(doc.pages, pid) || !canManagePage(page) ||
      trashed(doc, page) || page.hidden || page.template) return div({ hidden: true })
  const name = Array.from(page.title.trim()).slice(0, 140).join('') || L('未命名', 'Untitled')
  const lines = excerpt(page)
  return div(
    { class: 'bl-publish-preview', role: 'img', 'aria-label': L('页面预览', 'Page preview') + ' · ' + name },
    div('bl-publish-preview-frame',
      div('bl-publish-preview-chrome', span(), span(), span()),
      div('bl-publish-preview-bar',
        span({ class: 'bl-publish-preview-tab', dir: 'auto' }, name),
        icon('search', 12), icon('more', 12),
        span('bl-publish-preview-brand', icon('forever', 13), L('星念笔记', 'AstraNoema')),
      ),
      div('bl-publish-preview-paper' + (lines.length ? '' : ' is-empty'),
        div({ class: 'bl-publish-preview-name', dir: 'auto' }, name), ...lines),
    ),
  )
}
