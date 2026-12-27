import { div, h, icon, copyText } from '../public/ui.js'
import { parseMarkdown, plain, cleanHTML } from '../public/rich.js'
import { quiet, row, flex } from './widgets'

function tableRows(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every((row: unknown) =>
    Array.isArray(row) && row.every(cell => typeof cell === 'string'))
}

/** Preview only. Model markdown may describe a URL, never fetch it automatically. */
export function richAnswer(source: string) {
  const root = div('bl-prose')
  const content = (tag: keyof HTMLElementTagNameMap, html: string) => {
    const el = h(tag)
    el.innerHTML = cleanHTML(html)
    return el
  }
  let index = 0
  for (const part of parseMarkdown(source)) {
    const kind = part.type
    if (kind !== 'number') index = 0
    if (kind === 'divider') {
      root.append(h('hr'))
      continue
    }
    if (kind === 'table' && tableRows(part.cells)) {
      const table = h('table')
      for (const [i, record] of part.cells.entries()) {
        table.append(
          h(
            'tr',
            '',
            record.map(value => content(i === 0 ? 'th' : 'td', value)),
          ),
        )
      }
      root.append(div('bl-prose-table', table))
      continue
    }
    if (kind === 'image') {
      const media = part.media
      const url = media && typeof media === 'object' && 'url' in media && typeof media.url === 'string' ? media.url : ''
      const alt = typeof part.alt === 'string' ? part.alt : ''
      let parsed: URL | null = null
      try {
        const candidate = new URL(url)
        if (candidate.protocol === 'http:' || candidate.protocol === 'https:') parsed = candidate
      } catch (error) {
        if (!(error instanceof TypeError)) throw error
      }
      if (parsed) {
        root.append(
          h(
            'a',
            { href: parsed.href, target: '_blank', rel: 'noopener noreferrer nofollow' },
            '查看图片 · ' + (alt || parsed.host),
          ),
        )
      } else {
        root.append(h('p', '', '图片 · ' + (alt || url || '无效链接')))
      }
      continue
    }
    if (kind === 'code') {
      const code = plain(part.html)
      root.append(
        div(
          'bl-prose-code',
          row(
            flex(typeof part.language === 'string' && part.language || '代码'),
            quiet('复制代码', () => copyText(code), 'duplicate'),
          ),
          h('pre', '', h('code', '', code)),
        ),
      )
      continue
    }
    if (!part.html) continue
    const element = content(
      kind === 'h1' || kind === 'h2' || kind === 'h3' ? kind : kind === 'quote' ? 'blockquote' : 'p',
      part.html,
    )
    if (['number', 'todo', 'bullet'].includes(kind)) {
      element.className = 'bl-prose-item'
      if (kind === 'number') element.dataset.marker = String(++index) + '.'
      else {
        const glyph = icon(kind === 'todo' ? (part.checked ? 'checkSquare' : 'square') : 'bullet', 16)
        glyph.classList.add('bl-prose-marker')
        element.prepend(glyph)
      }
      element.style.marginInlineStart = Math.min(typeof part.depth === 'number' ? part.depth : 0, 4) * 12 + 'px'
    }
    root.append(element)
  }
  return root
}
