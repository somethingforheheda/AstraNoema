import { type Block, type Notebook, type Page, type Version, Issue, send } from './net'
import { isRecord } from './values'
import { isId } from './sync-contract'
import { validateDoc } from '../public/model.js'

type BodyHit = { at: number; length: number; count: number; detail: string; block: string }
function validHit(hit: unknown, query: string): hit is BodyHit {
  return isRecord(hit) && isId(hit.block) && typeof hit.detail === 'string' && hit.detail.length <= 104 &&
    typeof hit.at === 'number' && Number.isSafeInteger(hit.at) && hit.at >= 0 &&
    typeof hit.length === 'number' && Number.isSafeInteger(hit.length) && hit.length >= hit.at + query.length &&
    typeof hit.count === 'number' && Number.isSafeInteger(hit.count) && hit.count >= 1 && hit.count <= 12
}
type Directory = {
  user: string; workspace: string; access: number; versions: Version
}
type Hooks = {
  live(): boolean
  apply(id: string, blocks: Block[]): void
  refresh(): Promise<void>
  fallback(): Promise<void>
  progress(ids: string[], draining: boolean): void
  done(): void
  retrying(): void
}

// Directory entries remain read-only until their bodies arrive. Each task
// is bound to the session, workspace, access epoch and original page clocks.
export class PageQueue {
  private readonly pending = new Map<string, number>()
  private readonly owner: Omit<Directory, 'versions'>
  private readonly hooks: Hooks
  private closed = false
  private background?: AbortController
  private foreground?: {id: string; controller: AbortController}
  private timeout = 0
  private attempts = 0
  private searching?: AbortController
  private readonly selective = new AbortController()
  private warming = false
  private draining = false
  private settle!: (ok: boolean) => void
  readonly ready = new Promise<boolean>(resolve => { this.settle = resolve })

  constructor(directory: Directory, ids: string[], hooks: Hooks, private readonly onDemand = false) {
    const {user, workspace, access, versions} = directory
    this.owner = {user, workspace, access}
    this.hooks = hooks
    for (const id of ids) this.pending.set(id, versions.pages[id])
  }
  start(restored = false) {
    if (this.onDemand) {
      if (restored) return
      // A small first batch covers common adjacent navigation. Large reads
      // are reserved for explicit workspace operations and legacy clients.
      this.warming = true
      this.wake(120)
    } else void this.drain()
  }
  drain() {
    this.draining = true
    this.wake()
    return this.ready
  }
  has(id: string) { return this.pending.has(id) }
  tracksVersion(id: string, version: number) {
    return this.live() && Number.isSafeInteger(version) && version > 0 && this.pending.get(id) === version
  }
  missing() { return new Set(this.pending.keys()) }

  // Draft recovery, source imports and explicit page sets must not cancel
  // navigation, nor pull thousands of unrelated pages on a warm reload.
  async ensure(ids: readonly string[]): Promise<boolean> {
    let conflicts = 0
    const remaining = new Set(ids.filter(id => this.pending.has(id)))
    while (this.live() && remaining.size) {
      const batch = Array.from(remaining).filter(id => this.pending.has(id)).slice(0, 128)
      if (!batch.length) return true
      try {
        await this.fetch(batch, this.selective.signal)
        for (const id of batch) if (!this.pending.has(id)) remaining.delete(id)
        conflicts = 0
      } catch (error) {
        if (!this.live()) return this.ready
        if (error instanceof Issue && error.status === 409 && conflicts++ < 3) {
          try { await this.hooks.refresh(); continue } catch { return false }
        }
        if (error instanceof Issue && [400, 404, 422].includes(error.status)) return this.drain()
        return false
      }
    }
    return this.live() || this.ready
  }
  private live() { return !this.closed && this.hooks.live() }

  // Foreground requests use their own lane. Switching tabs or navigating
  // repeatedly cancels only the obsolete read, never a save or a complete workspace read.
  prioritize(id: string) {
    if (!this.live() || this.foreground?.id === id) return
    this.foreground?.controller.abort()
    this.foreground = undefined
    if (!this.pending.has(id)) return
    const job = this.foreground = { id, controller: new AbortController() }
    void this.loadCurrent(id, job.controller.signal).finally(() => {
      if (this.foreground === job) this.foreground = undefined
    })
  }
  private async loadCurrent(id: string, signal: AbortSignal) {
    for (let n = 0; this.live() && !signal.aborted && this.pending.has(id); n++) {
      try {
        await this.fetch([id], signal)
        return
      } catch (error) {
        if (!this.live() || signal.aborted) return
        if (error instanceof Issue && error.status === 409 && n < 3) {
          try { await this.hooks.refresh(); continue } catch { /* reconnect below */ }
        }
        void this.drain()
        return
      }
    }
  }
  wake(delay = 0) {
    if (!this.live() || this.background || (!this.warming && !this.draining)) return
    clearTimeout(this.timeout)
    this.timeout = window.setTimeout(() => this.step(), delay)
  }
  private async step() {
    if (!this.live() || this.background || (!this.warming && !this.draining)) return
    if (!this.pending.size) return this.finish()
    const warm = this.warming && !this.draining
    this.warming = false
    const ids: string[] = []
    for (const id of this.pending.keys()) {
      ids.push(id)
      if (ids.length >= (warm ? 16 : 2048)) break
    }
    const request = this.background = new AbortController()
    let delay = 0
    try {
      await this.fetch(ids, request.signal, warm)
      this.attempts = 0
    } catch (error) {
      if (!this.live() || request.signal.aborted) return
      // A newer peer revision supersedes a staged read. On protocol downgrade
      // or repeated failure, request the original complete snapshot.
      this.attempts++
      try {
        if (error instanceof Issue && error.status === 409) {
          // A busy peer can advance a different page on each round. Rebase
          // the directory; never turn simple version races into a full pull.
          await this.hooks.refresh()
        } else if (!warm || error instanceof Issue && [400, 404, 422].includes(error.status)) {
          await this.hooks.fallback()
        }
      } catch {
        if (this.live() && this.attempts === 1) this.hooks.retrying()
      }
      delay = Math.min(30000, 600 * 2 ** Math.min(6, this.attempts - 1))
    } finally {
      if (this.background === request) this.background = undefined
      if (this.live()) this.wake(delay)
    }
  }
  // Only query clocks still missing in this session. The server projects each
  // page again. A match is display data, never a page or an editing baseline.
  cancelSearch() {
    this.searching?.abort()
    this.searching = undefined
  }
  search(query: string, eligible: ReadonlySet<string>): Promise<Map<string, BodyHit> | null> | undefined {
    this.cancelSearch()
    if (!this.onDemand || !query || query.length > 512 || query.includes('\0')) return
    const request = this.searching = new AbortController()
    const signal = request.signal
    return new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 55)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, {once:true})
    }).then(async () => {
      for (let attempt = 0; this.live() && !signal.aborted; attempt++) {
        try {
          return await this.matches(query, eligible, signal)
        } catch (error) {
          if (signal.aborted || !this.live()) return null
          if (error instanceof Issue && error.status === 409 && attempt < 3) {
            await this.hooks.refresh()
            if (attempt > 0) await new Promise(resolve => setTimeout(resolve, Math.min(1000, attempt * 200)))
            continue
          }
          // The server may have rolled back since /mode.json. Let the
          // original fully local search run after its documents are ready.
          await this.drain()
          break
        }
      }
      return null
    }).catch(async () => {
      if (!signal.aborted && this.live()) await this.drain()
      return null
    }).finally(() => { if (this.searching === request) this.searching = undefined })
  }
  private async matches(query: string, eligible: ReadonlySet<string>, signal: AbortSignal) {
    const ids = Array.from(this.pending.keys()).filter(id => eligible.has(id))
    const hits = new Map<string, BodyHit>()
    let cursor = 0
    const read = async () => {
      while (cursor < ids.length && this.live() && !signal.aborted) {
        const start = cursor
        // Keep both lanes similarly sized and allow at most two trips for
        // the common 10k-page case. Responses have a separate byte budget.
        cursor += Math.min(8192, ids.length > 4096 ? Math.ceil(ids.length / 2) : ids.length)
        let batch = ids.slice(start, cursor)
        while (batch.length && this.live() && !signal.aborted) {
          const pages = Object.fromEntries(batch.filter(id => this.pending.has(id))
            .map(id => [id, this.pending.get(id)!]))
          const keys = Object.keys(pages)
          if (!keys.length) break
          const result = await send<unknown>('page-matches', {...this.owner, pages, query}, undefined, signal)
          if (!this.live() || signal.aborted) return
          if (!this.owns(result) || !isRecord(result.matches) ||
              typeof result.through !== 'string' || !Object.hasOwn(pages, result.through))
            throw Error('页面检索结果不完整')
          const last = keys.indexOf(result.through)
          const inspected = new Set(keys.slice(0, last + 1))
          for (const [id, hit] of Object.entries(result.matches)) {
            if (!inspected.has(id) || !validHit(hit, query)) throw Error('页面检索位置无效')
            if (this.pending.get(id) === pages[id]) hits.set(id, hit)
          }
          // A JS object sorts numeric IDs first, so advance in the exact
          // serialized key order rather than the directory's original order.
          batch = keys.slice(last + 1)
        }
      }
    }
    // At most two read transactions in flight, even for a very large space.
    await Promise.all([read(), read()])
    return this.live() && !signal.aborted ? hits : null
  }
  private owns(result: unknown): result is Record<string, unknown> {
    return isRecord(result) && result.user === this.owner.user &&
      result.workspace === this.owner.workspace && result.access === this.owner.access
  }
  private async fetch(ids: string[], signal: AbortSignal, prefetch = false) {
    const pages = Object.fromEntries(ids.map(id => [id, this.pending.get(id)]))
    const result = await send<unknown>('page-bodies', {...this.owner, pages, ...(prefetch ? {prefetch:true} : {})}, undefined, signal)
    if (!this.live() || signal.aborted) return
    if (!this.owns(result) || !isRecord(result.blocks) || (!prefetch && !Object.keys(result.blocks).length))
      throw Error('工作区已变化')
    const subset: Record<string, Page> = {}
    for (const [id, blocks] of Object.entries(result.blocks)) {
      if (!Object.hasOwn(pages, id) || !Array.isArray(blocks) || !blocks.length)
        throw Error('页面内容不完整')
      if (this.pending.get(id) !== pages[id]) continue
      subset[id] = {id, title:'', props:{}, blocks}
    }
    const doc: Notebook = {schema:1, home:null, name:'', favorites:[], pages:subset, dbs:{}}
    validateDoc(doc)
    for (const {id, blocks} of Object.values(subset)) {
      if (!this.live() || signal.aborted) return
      if (this.pending.has(id)) {
        this.hooks.apply(id, blocks)
        this.pending.delete(id)
      }
    }
    const changed = Object.keys(subset)
    if (changed.length && this.onDemand) this.hooks.progress(changed, this.draining || !this.pending.size)
    if (!this.pending.size) this.finish()
  }
  // A regular sync has supplied complete objects for these IDs.
  replace(ids: Iterable<string>) {
    for (const id of ids) this.pending.delete(id)
    if (!this.pending.size) this.finish()
  }
  private finish() {
    if (!this.live()) return
    this.close(true)
    this.hooks.done()
  }
  close(ok = false) {
    if (this.closed) return
    this.closed = true
    this.cancelSearch()
    clearTimeout(this.timeout)
    this.foreground?.controller.abort()
    this.background?.abort()
    this.selective.abort()
    this.pending.clear()
    this.settle(ok)
  }
}
