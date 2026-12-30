import { escapeText, safeURL } from './model.js'

export function codeSpan(text: string): string {
  let size = 1
  for (const run of text.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1)
  const fence = '`'.repeat(size)
  const pad = /^`|`$/.test(text) || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : ''
  return fence + pad + text + pad + fence
}

type Protect = (html: string) => string

function codeTokens(raw: string, protect: Protect): string {
  if (!raw.includes('`')) return raw
  // Match the next run of exactly the same length. Unmatched delimiters
  // stay literal without rescanning the rest of a long document for each run.
  const runs = Array.from(raw.matchAll(/`+/g), m => ({ at: m.index, size: m[0].length, close: -1 }))
  const next = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    runs[i].close = next.get(runs[i].size) ?? -1
    next.set(runs[i].size, i)
  }
  let out = '', start = 0
  for (let i = 0; i < runs.length; i++) {
    const { at, size, close } = runs[i]
    if (close < 0) continue
    let value = raw.slice(at + size, runs[close].at)
    if (value.startsWith(' ') && value.endsWith(' ') && value.trim()) value = value.slice(1, -1)
    out += raw.slice(start, at) + protect('<code>' + escapeText(value) + '</code>')
    start = runs[close].at + size
    i = close
  }
  return out + raw.slice(start)
}

function linkTarget(text: string, start: number) {
  if (!/^https?:\/\//i.test(text.slice(start, start + 8))) return
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (/[\s\0<>]/.test(c)) return
    if (c === '\\' && (text[i + 1] === '(' || text[i + 1] === ')')) { i++; continue }
    if (c === '(') depth++
    if (c !== ')') continue
    if (depth) { depth--; continue }
    const url = safeURL(text.slice(start, i).replace(/\\([()])/g, '$1'))
    if (url) return { end: i, url }
    return
  }
}

// Keep markup out of attribute values and code. Only replace placeholders
// created in this pass. The caller still sanitizes the completed HTML.
export function inlineMarkup(raw: string): string {
  const tokens: string[] = []
  const protect: Protect = html => '\0' + (tokens.push(html) - 1) + '\0'
  const format = (text: string) => escapeText(text)
    .replace(/(^|[^*])\*(?![\s*])([^*]*?[^\s*])\*(?!\*)/g,'$1<em>$2</em>')
    .replace(/\*\*(?!\s)([^*]*?[^\s*])\*\*/g,'<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g,'<s>$1</s>')
    .replace(/\0(\d+)\0/g, (_, i: string) => tokens[Number(i)])
  const text = codeTokens(raw.replaceAll('\0', '\uFFFD'), protect)
    .replace(/(?<![\\$])\$(?![\s$])([^$\n\0]*?[^$\s\0])\$(?![\d$])/g,
      (_, formula: string) => protect('<span data-bl-equation="1">'+escapeText(formula)+'</span>'))
  const brackets: number[] = []
  let out = '', start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && (text[i + 1] === '[' || text[i + 1] === ']')) { i++; continue }
    if (c === '[') brackets.push(i)
    if (c !== ']' || !brackets.length) continue
    const open = brackets.pop()!
    if (text[i + 1] !== '(' || open + 1 === i) continue
    const dest = linkTarget(text, i + 2)
    if (!dest) continue
    const label = format(text.slice(open + 1, i).replace(/\\([\[\]])/g, '$1'))
    out += text.slice(start, open) + protect('<a href="' + escapeText(dest.url) + '">' + label + '</a>')
    i = dest.end
    start = i + 1
    brackets.length = 0
  }
  return format(out + text.slice(start))
}

export function encodeTableCell(text: string): string {
  return text.replace(/\\|\||<br\s*\/?>/gi, '\\$&').replaceAll('\n', '<br>')
}

export function markdownCells(row: string): string[] {
  const text = row.trim().slice(1, -1)
  const fields: string[] = []
  let value = '', start = 0
  for (const m of text.matchAll(/\\(?:[\\|]|<br\s*\/?>)|<br\s*\/?>|\|/gi)) {
    value += text.slice(start, m.index)
    if (m[0] === '|') { fields.push(value); value = '' }
    else value += m[0][0] === '\\' ? m[0].slice(1) : '\n'
    start = m.index + m[0].length
  }
  fields.push(value + text.slice(start))
  return fields.map(x => x.replace(/^[ \t]+|[ \t]+$/g, ''))
}
