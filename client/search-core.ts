// Documents stay in this worker's memory for the lifetime of the workspace.
// Substring matching works equally for single Han characters and longer terms.
export class TextIndex {
  private text = new Map<string, string>()
  private last?: { query: string; result: [string, number][] }

  set(rows: [string, string | null][]) {
    this.last = undefined
    for (const [id, value] of rows) {
      if (value === null || !value.length) this.text.delete(id)
      else this.text.set(id, value.toLowerCase())
    }
  }
  search(query: string): [string, number][] {
    const q = query.toLowerCase()
    const result: [string, number][] = []
    if (!q) return result
    const visit = (id: string, text: string) => {
      const pos = text.indexOf(q)
      if (pos >= 0) result.push([id, pos])
    }
    if (this.last && q.startsWith(this.last.query)) {
      for (const [id] of this.last.result) visit(id, this.text.get(id)!)
    } else this.text.forEach((text, id) => visit(id, text))
    this.last = {query: q, result}
    return result
  }
}

// A reverse link map can be maintained during the same idle walk as the
// search text. Keep only IDs here, so that callers resolve live pages and
// recheck their visibility at the point of use.
export class IncomingLinks {
  private from = new Map<string, Set<string>>()
  private to = new Map<string, Set<string>>()
  private position = new Map<string, number>()
  private next = 0

  index(id: string, page?: any, db?: any) {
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
    const add = (target: string) => {
      if (!target || target === id) return
      if (!this.from.has(id)) this.from.set(id, new Set())
      if (!this.to.has(target)) this.to.set(target, new Set())
      this.from.get(id)!.add(target)
      this.to.get(target)!.add(id)
    }
    for (const b of page.blocks || []) {
      if (b.page) add(b.page)
      if (b.html) for (const hit of b.html.matchAll(/(?:#\/|data-ref=")([\w-]+)/g)) add(hit[1])
    }
    for (const col of db?.columns || []) {
      if (col.type !== 'relation') continue
      const ids = page.props?.[col.id]
      if (Array.isArray(ids)) ids.forEach(add)
    }
  }
  get(target: string) {
    return [...(this.to.get(target) || [])].sort((a,b) => this.position.get(a)! - this.position.get(b)!)
  }
}
