import { type Block, type Notebook, type Page, type Version, Issue, send } from './net'
import { isRecord } from './values'
import { isId } from './sync-contract'
import { retryDelay } from './sync-transport'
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

function temporary(error: unknown) {
  if (error instanceof Issue)
    return [408, 425, 429].includes(error.status) || (error.status >= 500 && error.status !== 501)
  return error instanceof TypeError || error instanceof DOMException &&
    (error.name === 'NetworkError' || error.name === 'TimeoutError')
}
function unsupported(error: unknown) {
  return error instanceof Issue && [400, 404, 405, 422, 501].includes(error.status)
}

// Aborted searches and obsolete navigation never sit through a retry timer.
// Resuming connectivity wakes a parked read without resubmitting a write.
function pause(signal: AbortSignal, ms: number, reconnect = true) {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>(resolve => {
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      if (reconnect) window.removeEventListener?.('online', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, {once:true})
    if (reconnect) window.addEventListener?.('online', finish, {once:true})
  })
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
  private readonly reading = new Map<string, Promise<void>>()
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
      const batch: string[] = []
      for (const id of remaining) {
        if (this.pending.has(id)) batch.push(id)
        else remaining.delete(id)
        if (batch.length === 128) break
      }
      if (!batch.length) return true
      try {
        await this.selected(batch)
        for (const id of batch) if (!this.pending.has(id)) remaining.delete(id)
        conflicts = 0
      } catch (error) {
        if (!this.live()) return this.ready
        if (error instanceof Issue && error.status === 409 && conflicts++ < 3) {
          try { await this.hooks.refresh(); continue } catch { return false }
        }
        if (unsupported(error)) return this.drain()
        return false
      }
    }
    return this.live() || this.ready
  }
  // Share only explicit page-set reads in this queue. A slow prefetch must
  // never hold up opening a page, and navigating away must not cancel imports.
  private async selected(batch: string[]) {
    const jobs = new Set<Promise<void>>()
    const fresh: string[] = []
    for (const id of batch) {
      const job = this.reading.get(id)
      if (job) jobs.add(job)
      else fresh.push(id)
    }
    if (fresh.length) {
      const job = this.loadSelected(fresh).finally(() => {
        for (const id of fresh) this.reading.delete(id)
      })
      for (const id of fresh) this.reading.set(id, job)
      jobs.add(job)
    }
    await Promise.all(jobs)
  }
  private async loadSelected(ids: string[]) {
    const signal = this.selective.signal
    for (let n = 0; this.live() && !signal.aborted; n++) {
      const needed = ids.filter(id => this.pending.has(id))
      if (!needed.length) return
      try {
        await this.fetch(needed, signal)
        return
      } catch (error) {
        if (!temporary(error) || n >= 2) throw error
        await pause(signal, retryDelay(n, 240))
      }
    }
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
        if (error instanceof Issue && error.status === 409) {
          try {
            await this.hooks.refresh()
            if (!n) continue
          } catch { /* keep the selected page active during reconnect */ }
        } else if (!temporary(error)) {
          void this.drain()
          return
        }
        if (!this.live() || signal.aborted || !this.pending.has(id)) return
        if (n === 1) this.hooks.retrying()
        await pause(signal, retryDelay(n, 240))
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
      if (warm && (id === this.foreground?.id || this.reading.has(id))) continue
      ids.push(id)
      if (ids.length >= (warm ? 16 : 2048)) break
    }
    if (!ids.length) return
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
        } else if (!warm || unsupported(error)) {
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
  search(query: string, eligible: ReadonlySet<string>): Promise<Map<string, BodyHit> | 'unavailable' | null> | undefined {
    this.cancelSearch()
    if (!this.onDemand || !query || query.length > 512 || query.includes('\0')) return
    const request = this.searching = new AbortController()
    const signal = request.signal
    return pause(signal, 55, false).then(async () => {
      let conflicts = 0, failures = 0
      while (this.live() && !signal.aborted) {
        try {
          return await this.matches(query, eligible, signal)
        } catch (error) {
          if (signal.aborted || !this.live()) return null
          if (error instanceof Issue && error.status === 409 && conflicts++ < 3) {
            await this.hooks.refresh()
            if (conflicts > 1) await pause(signal, (conflicts - 1) * 200)
            continue
          }
          if (temporary(error) && failures < 2) {
            await pause(signal, retryDelay(failures++, 240))
            continue
          }
          if (!unsupported(error)) return 'unavailable' as const
          // An older service cannot search deferred pages. Only a protocol
          // downgrade requires loading all bodies and searching locally.
          await this.drain()
          break
        }
      }
      return null
    }).catch(() => signal.aborted || !this.live() ? null : 'unavailable' as const)
      .finally(() => { if (this.searching === request) this.searching = undefined })
  }
  private async matches(query: string, eligible: ReadonlySet<string>, parent: AbortSignal) {
    const attempt = new AbortController()
    const signal = attempt.signal
    const cancel = () => attempt.abort()
    parent.addEventListener('abort', cancel, {once:true})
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
    try {
      await Promise.all([read(), read()])
      return this.live() && !signal.aborted ? hits : null
    } finally {
      // If one lane failed, retire its sibling before the next attempt.
      parent.removeEventListener('abort', cancel)
      cancel()
    }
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
    this.reading.clear()
    this.pending.clear()
    this.settle(ok)
  }
}
