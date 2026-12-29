import { type Block, type Notebook, type Page, type Version, Issue, send } from './net'
import { isRecord } from './values'
import { validateDoc } from '../public/model.js'

type Directory = {
  user: string; workspace: string; access: number; versions: Version
}
type Hooks = {
  live(): boolean
  apply(id: string, blocks: Block[]): void
  refresh(): Promise<void>
  fallback(): Promise<void>
  done(): void
  retrying(): void
}

// A directory has no durable meaning without every visible page. Each task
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
  private settle!: (ok: boolean) => void
  readonly ready = new Promise<boolean>(resolve => { this.settle = resolve })

  constructor(directory: Directory, ids: string[], hooks: Hooks) {
    const {user, workspace, access, versions} = directory
    this.owner = {user, workspace, access}
    this.hooks = hooks
    for (const id of ids) this.pending.set(id, versions.pages[id])
  }
  has(id: string) { return this.pending.has(id) }
  private live() { return !this.closed && this.hooks.live() }

  // Foreground requests use their own lane. Switching tabs or navigating
  // repeatedly cancels only the obsolete read, never a save or the crawler.
  prioritize(id: string) {
    if (!this.live() || this.foreground?.id === id) return
    this.foreground?.controller.abort()
    this.foreground = undefined
    if (!this.pending.has(id)) return
    const job = this.foreground = { id, controller: new AbortController() }
    void this.fetch([id], job.controller.signal).catch(() => {
      if (!job.controller.signal.aborted && this.live()) this.wake()
    }).finally(() => {
      if (this.foreground === job) this.foreground = undefined
    })
  }
  wake(delay = 0) {
    if (!this.live() || this.background) return
    clearTimeout(this.timeout)
    this.timeout = window.setTimeout(() => this.step(), delay)
  }
  private async step() {
    if (!this.live() || this.background) return
    if (!this.pending.size) return this.finish()
    const ids: string[] = []
    for (const id of this.pending.keys()) {
      ids.push(id)
      if (ids.length >= 2048) break
    }
    const request = this.background = new AbortController()
    let delay = 0
    try {
      await this.fetch(ids, request.signal)
      this.attempts = 0
    } catch (error) {
      if (!this.live() || request.signal.aborted) return
      // A newer peer revision supersedes a staged read. On protocol downgrade
      // or repeated failure, request the original complete snapshot.
      this.attempts++
      try {
        if (error instanceof Issue && error.status === 409 && this.attempts === 1) {
          await this.hooks.refresh()
        } else {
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
  private async fetch(ids: string[], signal: AbortSignal) {
    const pages = Object.fromEntries(ids.map(id => [id, this.pending.get(id)]))
    const result = await send<unknown>('page-bodies', {...this.owner, pages}, undefined, signal)
    if (!this.live() || signal.aborted) return
    if (!isRecord(result) || result.user !== this.owner.user || result.workspace !== this.owner.workspace ||
      result.access !== this.owner.access || !isRecord(result.blocks) || !Object.keys(result.blocks).length)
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
    clearTimeout(this.timeout)
    this.foreground?.controller.abort()
    this.background?.abort()
    this.pending.clear()
    this.settle(ok)
  }
}
