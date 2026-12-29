import { isRecord } from './values.ts'

export type PDFMetadata = { digest: string; pageLengths: number[] }
export type PDFSource = PDFMetadata & { slot: number; file: File; text: string }
export type PDFInput = PDFMetadata & { offset: number }
export type PDFCitation = {
  digest: string
  document: number
  page: number
  count: number
  via: 'label' | 'quote'
}

const fingerprint = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const validPage = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 300

export function isPDFCitation(v: unknown): v is PDFCitation {
  return isRecord(v) && fingerprint(v.digest) && validPage(v.page) && validPage(v.count) &&
    v.page <= v.count && validPage(v.document) && v.document <= 99 && (v.via === 'label' || v.via === 'quote')
}

export function readPDFMetadata(data: unknown, text: string): PDFMetadata | undefined {
  if (data === undefined) return // A previous server may only return unpaginated text.
  if (isRecord(data) && fingerprint(data.digest) && Array.isArray(data.pageLengths) &&
      validPage(data.pageLengths.length) && data.pageLengths.every(n => Number.isSafeInteger(n) && n >= 0 && n < 170000)) {
    const metadata = { digest: data.digest, pageLengths: data.pageLengths as number[] }
    splitPDFPages(text, metadata.pageLengths)
    return metadata
  }
  throw Error('未收到有效的 PDF 页码信息，请重新添加文件')
}

export function emptyPDF(data: unknown) {
  if (!isRecord(data) || !fingerprint(data.digest) || !Array.isArray(data.pageLengths) ||
      !validPage(data.pageLengths.length) || !data.pageLengths.every(n => n === 0)) return
  return {
    pdf: { digest: data.digest, pageLengths: data.pageLengths as number[] },
    text: '\n'.repeat(data.pageLengths.length - 1),
  }
}

// Keep the OCR qualifier in the actual page text seen by the user and the
// model. Existing extracted text, physical page numbers and byte digest stay put.
export function applyPDFScans(pages: readonly string[], scans: ReadonlyMap<number, string>) {
  const result = pages.slice()
  for (const [page, text] of scans) {
    if (!validPage(page) || page > pages.length || pages[page - 1].trim() || !text.trim() || text.includes('\0'))
      throw Error('识别页与原文件不匹配')
    result[page - 1] = '【本地 OCR 识别，可能有误，请核对原件】\n' + text.trim()
  }
  const pageLengths = result.map(text => Array.from(text).length)
  if (pageLengths.reduce((total, size) => total + size, 0) >= 170000)
    throw Error('识别后文字超过 17 万字，请拆分 PDF 或减少页数')
  return { pages: result, text: result.join('\n'), pageLengths }
}

// Python counts code points. A surrogate pair must not shift a later page.
export function splitPDFPages(text: string, lengths: number[]) {
  const chars = Array.from(text)
  let pos = 0
  const pages = lengths.map((length, i) => {
    if (i && chars[pos++] !== '\n') throw Error('PDF 页码与正文不符')
    const start = pos
    pos += length
    if (pos > chars.length) throw Error('PDF 正文不完整')
    return chars.slice(start, pos).join('')
  })
  if (pos !== chars.length) throw Error('PDF 页码与正文不符')
  return pages
}

// Send each file's text once in the existing selected field. File objects,
// local paths, and rendered previews never enter the wire request.
export function describePDFs(excerpt: string, texts: string[], sources?: readonly PDFSource[]): PDFInput[] | undefined {
  if (!sources?.length) return
  if (sources.length > 99) throw Error('单次最多引用 99 份 PDF')
  const bySlot = new Map(sources.map(s => [s.slot, s]))
  let start = excerpt ? Array.from(excerpt).length + 1 : 0
  const result: PDFInput[] = []
  for (const [i, text] of texts.entries()) {
    const source = bySlot.get(i)
    const length = Array.from(text).length
    if (source) {
      if (!text.endsWith(source.text)) throw Error('PDF 附件已变化，请重新添加')
      const bodySize = source.pageLengths.reduce((n, size) => n + size, source.pageLengths.length - 1)
      result.push({ digest: source.digest, offset: start + length - bodySize, pageLengths: source.pageLengths.slice() })
    }
    start += length + 1
  }
  if (result.length !== sources.length) throw Error('PDF 附件已变化，请重新添加')
  return result
}
