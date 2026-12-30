import { pageSearchText, trashed } from '../public/model.js'
import type { ModelDatabase } from '../public/model.js'
import type { Page } from './net'
import { S } from '../public/state.js'
import { IncomingLinks, type SearchRow } from './search-core'
import { plainText } from './search-cache'
import type { SearchSnapshot } from './search-positions'

declare const __BL_SEARCH_MODULE__: string
type Result = Map<string, number> | null
type Pending = { id: number; query: string; ranked: boolean; candidates?: string[]; resolve: (answer: Result) => void }

const hasComputed = (db: ModelDatabase) =>
  db.columns?.some(c => c.type === 'relation' || c.type === 'formula' || c.type === 'rollup')
const visible = (page?: Page): page is Page =>
  !!page && !page.template && S.team.role(page) > 0 && !trashed(S.doc, page)
const databaseId = (page?: Page) => typeof page?.db === 'string' ? page.db : undefined

// Do not copy a large document graph into a worker. Extract rendered text in
// bounded idle slices, and transfer no props, ACLs, files or user credentials.
export class WorkspaceSearch {
  private worker?: Worker | MessagePort
  private shared?: SharedWorker
  private phase?: 'opening' | 'build' | 'reuse' | 'published'
  private handshake = 0
  private urgent = false
  private access?: number
  private snapshot?: SearchSnapshot
  private scope?: { team: typeof S.team; user: string; workspace?: string }
  private links = new IncomingLinks()
  private parents = new Map<string, string | null>()
  private children = new Map<string, Set<string>>()
  private trash = new Set<string>()
  private seq = 0
  private job?: Pending
  private pending = new Set<string>()
  private ticket = 0
  private idle = false
  private channel?: MessageChannel
  private channelQueued = false
  private deadline = 0
  private dirty = true
  private records = false
  private closed = false

  start(snapshot?: SearchSnapshot, partial = false) {
    if (this.worker || this.closed || typeof __BL_SEARCH_MODULE__ === 'undefined' || typeof Worker === 'undefined' ||
        !S.doc || !S.team || S.team.public || S.team.ended || Object.keys(S.doc.pages).length < 350) return
    try {
      this.snapshot = snapshot
      this.access = snapshot ? S.team.access : undefined
      // Two partially hydrated views at the same revision may have different
      // sets of loaded pages. Their workers must never publish a full index.
      if (snapshot && !partial && typeof SharedWorker === 'function') {
        try {
          this.shared = new SharedWorker(__BL_SEARCH_MODULE__, { type: 'module', name: snapshot.name })
          this.phase = 'opening'
        } catch { this.shared = undefined }
      }
      const worker = this.worker = this.shared?.port ?? new Worker(__BL_SEARCH_MODULE__, { type: 'module', name: 'AstraNoema Search' })
      this.scope = {team: S.team, user: S.team.info.user.id, workspace: S.team.info.workspace?.id}
      worker.onmessage = ({data}: MessageEvent<unknown>) => {
        if (this.currentWorker() !== worker) return
        if (this.shared && data && typeof data === 'object' && 'state' in data) {
          if (data.state === 'expedite' && this.phase === 'build') {
            this.urgent = true
            this.queue()
          } else if (this.phase === 'opening' && (data.state === 'build' || data.state === 'reuse')) {
            clearTimeout(this.handshake)
            this.phase = data.state
            this.queue()
          }
          return
        }
        if (!this.job) return
        if (!data || typeof data !== 'object' || !('id' in data)) return this.stop()
        if (this.job.id !== data.id) return
        if ('candidates' in data) {
          if (this.job.candidates || !Array.isArray(data.candidates) || !data.candidates.length) return this.stop()
          // Only extract current plaintext for the candidate pages. The
          // worker forks its private map before accepting these rows.
          this.job.candidates = data.candidates
          this.queue()
          return
        }
        if (!('rows' in data) || !Array.isArray(data.rows)) return this.stop()
        const matches = new Map<string, number>()
        for (const pair of data.rows) {
          if (!Array.isArray(pair) || pair.length !== 2) return this.stop()
          const [id, offset]: unknown[] = pair
          if (typeof id !== 'string' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return this.stop()
          if (visible(S.doc.pages[id])) matches.set(id, offset)
        }
        this.finish(matches)
      }
      const failed = () => {
        if (worker !== this.worker) return
        if (this.shared) this.privateWorker()
        else this.stop()
      }
      worker.onmessageerror = failed
      if (this.shared) this.shared.onerror = failed
      else (worker as Worker).onerror = failed
      window.addEventListener('bl:end', this.shutdown, { once: true })
      window.addEventListener('bl:cache-stop', this.shutdown, { once: true })
      if (this.shared) {
        window.addEventListener('pagehide', this.shutdown, {once:true})
        this.handshake = window.setTimeout(failed, 2500)
        worker.postMessage({state:'open'})
      } else this.queue()
    } catch { if (this.shared) this.privateWorker(); else this.stop() }
  }

  private readonly shutdown = () => this.stop()

  private release() {
    clearTimeout(this.handshake)
    if (this.shared) {
      const port = this.shared.port
      port.onmessage = port.onmessageerror = null
      this.shared.onerror = null
      try { port.postMessage({state:'close'}) } catch { /* worker already gone */ }
      port.close()
    } else (this.worker as Worker | undefined)?.terminate()
    this.worker = this.shared = this.phase = undefined
    this.snapshot = this.access = undefined
    this.urgent = false
  }

  private privateWorker() {
    this.release()
    if (this.job) {
      this.job.id = ++this.seq
      this.job.candidates = undefined
    }
    this.clearTicket()
    this.pending.clear()
    this.clearTree()
    this.links = new IncomingLinks()
    this.dirty = true
    this.start()
    if (!this.worker) this.finish(null)
    else if (this.job) this.armDeadline()
    return this.worker
  }

  // A replacement session may have the same page IDs as the previous one.
  private currentWorker() {
    const scope = this.scope
    if (!this.worker) return
    if (!scope || scope.team !== S.team || !S.doc || S.team.ended || S.team.public ||
        scope.user !== S.team.info.user.id || scope.workspace !== S.team.info.workspace?.id) {
      this.stop()
      return
    }
    if (this.access !== undefined && this.access !== S.team.access) return this.privateWorker()
    return this.worker
  }

  private clearTree() {
    this.parents.clear()
    this.children.clear()
    this.trash.clear()
  }

  // Track even hidden descendants. A restore may arrive while the initial
  // idle walk has indexed the children but has not yet reached their parent.
  private track(id: string, page: Page | undefined) {
    const before = this.parents.get(id)
    const parent = page ? page.parent || null : undefined
    const trash = !!page?.trash
    if (before === parent && trash === this.trash.has(id)) return false
    if (before !== parent) {
      if (before) {
        const siblings = this.children.get(before)
        siblings?.delete(id)
        if (!siblings?.size) this.children.delete(before)
      }
      if (parent) {
        const siblings = this.children.get(parent)
        if (siblings) siblings.add(id)
        else this.children.set(parent, new Set([id]))
      }
      if (parent !== undefined) this.parents.set(id, parent)
      else this.parents.delete(id)
    }
    if (trash) this.trash.add(id)
    else this.trash.delete(id)
    return true
  }

  private clearTicket() {
    this.channelQueued = false
    if (!this.ticket) return
    if (this.idle && typeof cancelIdleCallback === 'function') cancelIdleCallback(this.ticket)
    else clearTimeout(this.ticket)
    this.ticket = 0
    this.idle = false
  }

  private armDeadline() {
    clearTimeout(this.deadline)
    if (this.job) this.deadline = window.setTimeout(() => this.stop(), 6000)
  }

  private finish(value: Result) {
    clearTimeout(this.deadline)
    const pending = this.job
    this.job = undefined
    pending?.resolve(value)
  }
  cancel() {
    this.finish(null)
  }
  stop() {
    this.closed = true
    this.clearTicket()
    if (this.channel) {
      this.channel.port1.onmessage = null
      this.channel.port1.close()
      this.channel.port2.close()
      this.channel = undefined
    }
    this.release()
    this.scope = undefined
    this.links = new IncomingLinks()
    this.clearTree()
    this.pending.clear()
    this.finish(null)
  }

  invalidate(ids?: Iterable<string>, reset = false) {
    const worker = this.currentWorker()
    if (!worker) return
    this.snapshot = undefined
    if (this.phase === 'opening') {
      this.privateWorker()
      return
    }
    if (this.phase) {
      // Fence the port before the first local edit, even if the initial
      // crawl is incomplete. No unacknowledged content can be published.
      try { worker.postMessage({state:'detach'}) } catch { this.privateWorker(); return }
      this.phase = undefined
      this.urgent = false
    }
    if (reset || !ids) {
      this.links = new IncomingLinks()
      this.clearTree()
      try { worker.postMessage({clear: true}) } catch { return this.stop() }
      this.dirty = true
      this.pending.clear()
    } else {
      const changed = new Set<string>()
      let records = false
      for (const id of ids) {
        this.pending.add(id)
        for (const source of this.links.get(id)) this.pending.add(source)
        const page = S.doc.pages[id]
        if (!this.dirty && this.track(id, page) && this.children.has(id)) changed.add(id)
        if (databaseId(page)) records = true
      }
      // Only a move or trash change can affect descendant visibility.
      // Appending to a Set during iteration visits each descendant once.
      for (const parent of changed) {
        for (const id of this.children.get(parent) || []) {
          this.pending.add(id)
          changed.add(id)
        }
      }
      if (records && !this.records) this.records = Object.values(S.doc.dbs).some(hasComputed)
    }
    // Ignore responses generated against a previous workspace revision.
    if (this.job) {
      this.job.id = ++this.seq
      this.job.candidates = undefined
      this.armDeadline()
    }
    this.queue()
  }

  private queue() {
    if (this.closed) return
    if (this.phase === 'opening') {
      if (this.job) this.worker?.postMessage({state:'expedite'})
      return
    }
    const priority = this.job || this.urgent
    if (this.ticket || this.channelQueued) {
      if (priority && this.idle) this.clearTicket()
      else return
    }
    const run = () => {
      this.ticket = 0
      this.idle = false
      this.channelQueued = false
      try { this.slice() } catch { this.stop() }
    }
    if (!priority && typeof requestIdleCallback === 'function') {
      this.idle = true
      this.ticket = requestIdleCallback(run, { timeout: 120 })
    } else if (priority && typeof MessageChannel !== 'undefined') {
      if (!this.channel) this.channel = new MessageChannel()
      this.channel.port1.onmessage = () => {
        if (!this.channelQueued || this.closed) return
        run()
      }
      this.channelQueued = true
      this.channel.port2.postMessage(0)
    } else {
      this.idle = false
      this.ticket = window.setTimeout(run, 0)
    }
  }

  private slice() {
    const worker = this.currentWorker()
    if (!worker) return
    // Candidate verification is a query-local operation. Superseded searches
    // simply drop any remaining work; they never delay a replacement query.
    const candidates = this.job?.candidates
    if (candidates?.length) {
      const start = performance.now()
      const confirm: SearchRow[] = []
      while (candidates.length) {
        const id = candidates.pop()
        if (typeof id !== 'string' || !Object.hasOwn(S.doc.pages, id)) return this.stop()
        const page = S.doc.pages[id]
        confirm.push([id, visible(page) ? pageSearchText(S.doc, page) : null])
        if (confirm.length >= 1500 || performance.now() - start >= 6) break
      }
      worker.postMessage({confirm})
      this.armDeadline()
      if (candidates.length) this.queue()
      else this.send()
      return
    }
    if (this.dirty || this.records) {
      const computed = new Set(Object.values(S.doc.dbs).filter(hasComputed).map(db => db.id))
      for (const id of Object.keys(S.doc.pages))
        if (this.dirty || computed.has(databaseId(S.doc.pages[id]) ?? '')) this.pending.add(id)
      this.dirty = this.records = false
    }
    const start = performance.now()
    const batch: SearchRow[] = []
    let processed = 0
    const maxRows = this.job || this.urgent ? 1500 : 200
    // Yield between foreground batches too, so a second query or cancellation
    // can pre-empt a long initial crawl without waiting for clamped timers.
    const maxMs = this.job || this.urgent ? 8 : 4
    for (const id of this.pending) {
      const p = S.doc.pages[id]
      this.pending.delete(id)
      const live = visible(p) ? p : undefined
      const db = databaseId(live)
      this.track(id, p)
      this.links.index(id, live, db ? S.doc.dbs[db] : undefined)
      if (this.phase !== 'reuse' && !S.team.bodyPending?.(id)) {
        const plain = live && plainText(live)
        if (plain !== undefined) batch.push([id, plain])
        else {
          const hint = live && this.snapshot?.read(live, S.team.versions.pages[id])
          batch.push(hint ? [id, hint, true] : [id, live ? pageSearchText(S.doc, live) : null])
        }
      }
      if (++processed >= maxRows || performance.now() - start >= maxMs) break
    }
    if (batch.length) worker.postMessage({rows: batch})
    if (this.pending.size) {
      if (this.job) this.armDeadline()
      this.queue()
    } else {
      this.snapshot = undefined
      if (this.phase === 'build') {
        worker.postMessage({state:'publish'})
        this.phase = 'published'
        this.urgent = false
      }
      this.send()
    }
  }

  private send() {
    const worker = this.currentWorker()
    if (!this.job || !worker) return
    const { id, query, ranked } = this.job
    this.armDeadline()
    try { worker.postMessage({ id, query, ranked }) } catch { this.stop() }
  }

  incoming(target: string) {
    if (!this.currentWorker() || this.dirty || this.records || this.pending.size) return
    return this.links.get(target).map(id => S.doc.pages[id]).filter(visible)
  }

  find(query: string, ranked = false): Promise<Result> | undefined {
    if (!this.currentWorker() || !query) return
    this.finish(null)
    return new Promise<Result>(resolve => {
      this.job = {query, ranked, id: ++this.seq, resolve}
      this.armDeadline()
      if (!this.pending.size && !this.dirty && !this.records) {
        this.clearTicket()
        this.send()
      }
      else this.queue()
    })
  }
}
