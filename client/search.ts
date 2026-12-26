import { pageSearchText, trashed } from '../public/model.js'
import { S } from '../public/state.js'
import { IncomingLinks } from './search-core'

declare const __BL_SEARCH_MODULE__: string
type Result = Map<string, number> | null
type Pending = { id: number; query: string; resolve: (answer: Result) => void }

// Do not copy a large document graph into a worker. Extract rendered text in
// bounded idle slices, and transfer no props, ACLs, files or user credentials.
export class WorkspaceSearch {
  private worker?: Worker
  private links = new IncomingLinks()
  private seq = 0
  private job?: Pending
  private pending = new Set<string>()
  private ticket = 0
  private deadline = 0
  private dirty = true
  private records = false
  private closed = false

  start() {
    if (this.worker || this.closed || typeof __BL_SEARCH_MODULE__ === 'undefined' || typeof Worker === 'undefined' ||
        S.team?.public || Object.keys(S.doc.pages).length < 350) return
    try {
      const worker = this.worker = new Worker(__BL_SEARCH_MODULE__, { type: 'module', name: 'Boundless Search' })
      worker.onmessage = ({data}) => {
        if (this.job?.id === data.id) this.finish(new Map(data.rows))
      }
      worker.onmessageerror = worker.onerror = () => this.stop()
      window.addEventListener('bl:end', () => this.stop(), { once: true })
      window.addEventListener('bl:cache-stop', () => this.stop(), { once: true })
      this.queue()
    } catch { this.stop() }
  }

  private finish(value: Result) {
    clearTimeout(this.deadline)
    const pending = this.job
    this.job = undefined
    pending?.resolve(value)
  }
  stop() {
    this.closed = true
    this.worker?.terminate()
    this.worker = undefined
    this.links = new IncomingLinks()
    this.pending.clear()
    this.finish(null)
  }

  invalidate(ids?: Iterable<string>, reset = false) {
    if (!this.worker) return
    if (reset || !ids) {
      this.links = new IncomingLinks()
      try { this.worker.postMessage({clear: true}) } catch { return this.stop() }
      this.dirty = true
      this.pending.clear()
    } else {
      for (const id of ids) {
        this.pending.add(id)
        // A related title or rollup can change outside this row. Plain
        // tables only need the single edited document.
        if (!this.records && S.doc.pages[id]?.db)
          this.records = Object.values(S.doc.dbs).some((db: any) =>
            db.columns?.some((c: any) => ['relation','formula','rollup'].includes(c.type)))
      }
    }
    // Ignore any response generated against a previous workspace revision.
    if (this.job) this.job.id = ++this.seq
    this.queue()
  }

  private queue() {
    if (this.ticket || this.closed) return
    const run = () => {
      this.ticket = 0
      try { this.slice() } catch { this.stop() }
    }
    if (!this.job && typeof requestIdleCallback === 'function')
      this.ticket = requestIdleCallback(run, { timeout: 120 })
    else this.ticket = window.setTimeout(run, 0)
  }

  private slice() {
    if (!this.worker || this.closed || !S.doc || S.team?.ended) return
    if (this.dirty || this.records) {
      const computed = new Set(Object.values(S.doc.dbs).filter((db: any) =>
        db.columns?.some((c: any) => ['relation','formula','rollup'].includes(c.type))).map((db: any) => db.id))
      for (const id of Object.keys(S.doc.pages))
        if (this.dirty || computed.has(S.doc.pages[id].db)) this.pending.add(id)
      this.dirty = this.records = false
    }
    const start = performance.now()
    const batch: [string, string | null][] = []
    for (const id of this.pending) {
      const p = S.doc.pages[id]
      this.pending.delete(id)
      const live = p && !p.template && !trashed(S.doc, p) ? p : undefined
      this.links.index(id, live, live?.db && S.doc.dbs[live.db])
      batch.push([id, live ? pageSearchText(S.doc, live) : null])
      if (batch.length >= 200 || performance.now() - start >= 4) break
    }
    if (batch.length) this.worker.postMessage({rows: batch})
    if (this.pending.size) this.queue()
    else this.send()
  }

  private send() {
    if (!this.job || !this.worker) return
    const { id, query } = this.job
    try { this.worker.postMessage({ id, query }) } catch { this.stop() }
  }

  incoming(target: string) {
    if (!this.worker || this.dirty || this.records || this.pending.size || S.team?.ended) return
    return this.links.get(target).map(id => S.doc.pages[id]).filter(p => p && !p.template && !trashed(S.doc, p))
  }

  find(query: string): Promise<Result> | undefined {
    if (!this.worker || !query || this.closed) return
    this.finish(null)
    return new Promise<Result>(resolve => {
      this.job = {query, id: ++this.seq, resolve}
      this.deadline = window.setTimeout(() => this.stop(), 6000)
      if (!this.pending.size && !this.dirty && !this.records) this.send()
      else this.queue()
    })
  }
}
