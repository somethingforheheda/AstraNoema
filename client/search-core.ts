import { phraseWeight } from '../public/search-rank.js'
import { exactTerm, openPositions, positions, positionLimit } from './search-positions.ts'

export type SearchRow = readonly [id: string, text: string | null, positionsOnly?: true]
type Indexed = string | ReturnType<typeof openPositions>

// Documents stay in this worker's memory for the lifetime of the workspace.
// Substring matching works equally for single Han characters and longer terms.
export class TextIndex {
  private text = new Map<string, Indexed>()
  private last?: { query: string; result: [string, number][] }

  // Share only the immutable rows. Each port owns its last query and
  // prefix matches, and detaches the map before writing any private row.
  fork(shareRows = false) {
    const index = new TextIndex()
    index.text = shareRows ? this.text : new Map(this.text)
    return index
  }

  set(rows: readonly SearchRow[]) {
    this.last = undefined
    for (const [id, value, filter] of rows) {
      if (value === null || !value.length) this.text.delete(id)
      else this.text.set(id, filter ? openPositions(value) : value.toLowerCase())
    }
  }
  search(query: string, ranked = false, candidates?: string[]): [string, number][] {
    const q = query.toLowerCase()
    const result: [string, number][] = []
    if (!q) return result
    let probe: string | undefined
    const visit = (id: string, text: Indexed) => {
      if (typeof text !== 'string') {
        if (q.length > positionLimit) return
        const at = text.bytes.indexOf(probe ??= positions(q))
        if (at < 0) return
        if (exactTerm(text.known,q)) return void result.push([id,at])
        if (!candidates) throw Error('Search requires live page text')
        candidates.push(id)
        return
      }
      const pos = text.indexOf(q)
      if (pos >= 0) result.push([id, pos])
    }
    if (this.last && q.startsWith(this.last.query)) {
      for (const [id] of this.last.result) {
        const text = this.text.get(id)
        if (text !== undefined) visit(id, text)
      }
    } else this.text.forEach((text, id) => visit(id, text))
    // A partial result must never become a prefix cache entry.
    if (candidates?.length) return []
    this.last = {query: q, result}
    if (!ranked || result.length < 2) return result
    // Keep the prefix cache in insertion order when switching sort modes.
    const weights = new Map(result.map(([id, at]) => {
      const src = this.text.get(id)!
      return [id, typeof src === 'string' ? phraseWeight(src, q, at) : phraseWeight(src.bytes, probe!, at)]
    }))
    return result.slice().sort((a, b) => weights.get(b[0])! - weights.get(a[0])!)
  }
}

type LinkPage = {
  readonly blocks?: readonly { readonly page?: string; readonly html?: string; readonly cells?: readonly (readonly string[])[] }[]
  readonly props?: Readonly<Record<string, unknown>>
}
type LinkDatabase = { readonly columns?: readonly { readonly type: string; readonly id: string }[] }

// A reverse link map can be maintained during the same idle walk as the
// search text. Keep only IDs here, so that callers resolve live pages and
// recheck their visibility at the point of use.
export class IncomingLinks {
  private from = new Map<string, Set<string>>()
  private to = new Map<string, Set<string>>()
  private position = new Map<string, number>()
  private next = 0

  index(id: string, page?: LinkPage, db?: LinkDatabase) {
    for (const target of this.from.get(id) || []) {
      const sources = this.to.get(target)
      sources?.delete(id)
      if (!sources?.size) this.to.delete(target)
    }
    this.from.delete(id)
    if (!page) {
      this.position.delete(id)
      return
    }
    if (!this.position.has(id)) this.position.set(id, this.next++)
    const add = (target: unknown) => {
      if (typeof target !== 'string' || !target || target === id) return
      const targets = this.from.get(id)
      if (targets) targets.add(target)
      else this.from.set(id, new Set([target]))
      const sources = this.to.get(target)
      if (sources) sources.add(id)
      else this.to.set(target, new Set([id]))
    }
    for (const b of page.blocks || []) {
      if (b.page) add(b.page)
      for (const html of [b.html, ...(b.cells?.flat() || [])]) {
        if (typeof html === 'string' && (html.includes('#/') || html.includes('data-ref=')))
          for (const hit of html.matchAll(/(?:#\/|data-ref=["'])([\w-]+)/g)) add(hit[1])
      }
    }
    for (const col of db?.columns || []) {
      if (col.type !== 'relation') continue
      const ids = page.props?.[col.id]
      if (Array.isArray(ids)) ids.forEach(add)
      else add(ids) // Older single relations may store one ID.
    }
  }
  get(target: string) {
    return [...(this.to.get(target) || [])].sort((a,b) => (this.position.get(a) ?? 0) - (this.position.get(b) ?? 0))
  }
}
