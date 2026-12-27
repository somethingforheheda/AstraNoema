import { S, editing, title } from '../public/state.js'
import { allowedDatabase, allowedPage, availableDatabase, availableSource, type AgentGrant } from './ai-sources'
import { scopeFor, type BlockPick, type ScopeChoice } from './page-context'
import type { Data, Page } from './net'
import type { Selection } from './inline'
import type { ChatDraft, PromptParts } from './chat-drafts'

export type SourceOptions = {
  wholePage?: string
  pages?: string[]
  dbs?: string[]
  search?: boolean
  layoutOnly?: boolean
}

type Environment = {
  full(): boolean
  agent(): string
  grant(): AgentGrant | undefined
  currentSelection(selection: Selection): boolean
}

export function mentionedPages(parts: PromptParts) {
  return parts.flatMap((part) => typeof part === 'string' ? [] : [part.id])
}

// One scope per composer. Keep source IDs and resolve the live page,
// record permissions and agent grant whenever an action uses its sources.
export class ChatSources {
  private readonly env: Environment
  readonly removed: boolean
  picks: Set<string>
  dbs: Set<string>
  ctx?: Selection
  scope: ScopeChoice
  wholePage: string
  private pinned: BlockPick | null = null
  search: boolean
  layoutOnly: boolean

  constructor(options: SourceOptions, selection: Selection | undefined, env: Environment) {
    this.env = env
    this.ctx = selection
    this.search = !!options.search
    const pages = new Set(options.pages)
    const dbs = new Set(options.dbs)
    this.picks = new Set([...pages].filter(id => availableSource(S.doc.pages[id])))
    this.dbs = new Set([...dbs].filter(availableDatabase))
    this.wholePage = options.wholePage && this.picks.has(options.wholePage) ? options.wholePage : ''
    this.removed = pages.size !== this.picks.size || dbs.size !== this.dbs.size ||
      !!(options.wholePage && !this.wholePage)
    if (this.wholePage) this.picks.delete(this.wholePage)
    // Do not silently substitute the current page when explicit materials disappear.
    this.scope = this.wholePage ? 'page'
      : selection?.text || env.agent() || this.search || dbs.size || this.removed ? 'off' : 'follow'
    this.layoutOnly = !!(this.wholePage && options.layoutOnly)
  }

  get agent() { return this.env.agent() }
  get grant() { return this.env.grant() }
  get agentUnavailable() { return !!this.agent && !this.grant }
  availablePage = (page?: Data) => {
    const grant = this.grant
    return (!this.agent || !!grant) && allowedPage(page, grant)
  }
  availableById = (id: string) => this.availablePage(S.doc.pages[id])
  availableDatabase = (id: string) => {
    const grant = this.grant
    return (!this.agent || !!grant) && allowedDatabase(id, grant)
  }

  permits(agent: string, pages: string[], dbs: string[], origin?: string) {
    const grant = this.grant
    if (this.agent !== agent || (agent && !grant)) return false
    return pages.every(id => allowedPage(S.doc.pages[id], grant)) &&
      dbs.every(id => allowedDatabase(id, grant)) && (!origin || allowedPage(S.doc.pages[origin], grant))
  }

  setChoices(pages: Set<string>, tables: Set<string>) {
    this.picks = pages
    this.dbs = tables
  }

  page(): Page | undefined {
    const page = this.wholePage ? S.doc.pages[this.wholePage] : !this.env.full() ? editing() : undefined
    return this.availablePage(page) ? page : undefined
  }

  blocks(): BlockPick | null {
    return this.pinned || (!this.env.full() && S.blockSelection?.()) || null
  }

  validBlocks(pick: BlockPick) {
    const page: Page = S.doc.pages[pick.page]
    if (!this.availablePage(page) || !pick.ids.length) return false
    const ids = new Set(page.blocks.map(block => block.id))
    return pick.ids.every(id => ids.has(id))
  }

  validSelection(ctx: Selection) {
    return this.availableById(ctx.page) && this.env.currentSelection(ctx)
  }

  resolve(task: string) {
    const page = this.page()
    const result = scopeFor(task, page?.id || '', this.blocks(), this.scope)
    // Distinguish a missing range from a revoked page. Neither may expand to a whole page.
    if (this.scope !== 'off' && this.wholePage && !page)
      return { ...result, missing: false, unavailable: true }
    if (this.scope !== 'off' && this.scope !== 'page' && this.pinned &&
        (!page || this.pinned.page !== page.id || !this.validBlocks(this.pinned))) {
      const gone = !this.availableById(this.pinned.page)
      return { ...result, missing: !gone, unavailable: gone }
    }
    return { ...result, unavailable: false }
  }

  get consentTarget() {
    return this.scope === 'off' ? '' : this.page()?.id || ''
  }

  readOnly() {
    if (this.agentUnavailable || this.grant?.allowEdits === false) return true
    if (this.scope === 'off' && this.ctx?.text && !this.picks.size && !this.dbs.size &&
        (!this.availableById(this.ctx.page) || !S.team.canEdit(S.doc.pages[this.ctx.page]))) return true
    const page = this.scope !== 'off' && this.page()
    return page ? !S.team.canEdit(page) : !S.team.info.canCreate
  }

  detach() {
    this.wholePage = ''
    this.pinned = null
    this.layoutOnly = false
    this.scope = 'off'
  }

  attach(id: string, design = false) {
    this.wholePage = id
    this.pinned = null
    this.scope = 'page'
    this.picks.delete(id)
    this.search = false
    this.layoutOnly = design
  }

  choose(scope: ScopeChoice, page?: Data) {
    if (scope === 'off') return this.detach()
    this.scope = scope
    if (scope === 'page' || (scope === 'follow' && !this.env.full())) this.pinned = null
    if (page) {
      this.wholePage = this.env.full() || scope === 'page' || this.pinned ? page.id : ''
      this.picks.delete(page.id)
    }
    this.search = false
    if (scope !== 'page') this.layoutOnly = false
  }

  loadAgent(grant?: AgentGrant) {
    if (!grant?.fixed) return
    this.detach()
    this.ctx = undefined
    this.picks = new Set((grant.pages || []).filter(this.availableById))
    this.dbs = new Set((grant.dbs || []).filter(this.availableDatabase))
    if (this.picks.size === 1) {
      this.wholePage = [...this.picks][0]
      this.picks.clear()
      this.scope = 'page'
    }
  }

  // Switching modes moves the same composer. Freeze the selection before
  // the editor releases it, and restore only an intact range on the same page.
  move(wide: boolean, openSource: boolean) {
    if (wide) {
      if (this.scope !== 'off') {
        this.pinned = this.scope === 'page' ? null : this.blocks()
        this.wholePage = this.pinned?.page || this.wholePage || editing()?.id || ''
      }
      return
    }
    if (openSource) {
      if (!this.wholePage && !this.pinned) this.scope = 'off'
      else if (this.wholePage && !this.pinned && this.scope === 'follow') this.scope = 'page'
    }
    const page: Page | undefined = editing(), pick = this.pinned
    if (!openSource && pick && page?.id === pick.page && !S.blockSelection?.() && this.validBlocks(pick)) {
      const ids = new Set(pick.ids)
      const blocks = page.blocks.filter(b => ids.has(b.id))
      if (blocks.length === pick.ids.length) {
        S.selectBlocks(page, blocks[0], blocks.at(-1), pick.ids)
        this.pinned = null
      }
    }
  }

  preserveWhileVisiting(visit: () => void, current: () => boolean) {
    const pick = this.scope === 'blocks' || this.scope === 'follow' ? this.blocks() : null
    const pinned = this.scope === 'page' || (this.env.full() && this.scope !== 'off' && this.wholePage)
      ? this.wholePage : pick?.page
    const design = this.layoutOnly
    visit()
    if (!pinned || !current()) return false
    this.wholePage = pinned
    this.pinned = pick
    this.scope = pick ? 'blocks' : 'page'
    this.layoutOnly = design
    return true
  }

  selectionChanged(explicit = false) {
    const pick: BlockPick | undefined = S.blockSelection?.()
    if (!pick || pick.page !== editing()?.id) return false
    if (explicit) {
      if (!this.availablePage(editing())) return false
      this.ctx = undefined
      this.scope = 'follow'
      this.wholePage = ''
    } else if (this.scope === 'off') return false
    this.pinned = null
    this.search = false
    this.picks.delete(pick.page)
    if (this.wholePage !== pick.page) this.wholePage = ''
    if (this.scope === 'page') this.scope = 'follow'
    this.layoutOnly = false
    return true
  }

  pageChanged() {
    if (this.scope === 'follow' && !this.pinned && !this.env.full()) {
      this.wholePage = ''
      this.layoutOnly = false
    }
  }

  snapshot() {
    const blocks = this.scope === 'follow' || this.scope === 'blocks' ? this.blocks() : null
    return {
      ctx: this.ctx && structuredClone(this.ctx),
      blocks: blocks && structuredClone(blocks),
      scope: blocks ? 'blocks' as const : this.scope,
      wholePage: blocks?.page || this.wholePage,
      picks: [...this.picks], dbs: [...this.dbs], search: this.search, layoutOnly: this.layoutOnly,
    }
  }

  restore(draft: ChatDraft) {
    if (draft.agent !== this.agent || this.agentUnavailable ||
        (draft.wholePage && !this.availableById(draft.wholePage)) ||
        !draft.picks.every(this.availableById) || !mentionedPages(draft.parts).every(this.availableById) ||
        !draft.dbs.every(this.availableDatabase) || (draft.blocks && !this.validBlocks(draft.blocks)) ||
        (draft.ctx && !this.validSelection(draft.ctx))) {
      this.detach()
      this.ctx = undefined
      this.picks.clear()
      this.dbs.clear()
      this.search = false
      return false
    }
    this.ctx = draft.ctx
    this.pinned = draft.blocks
    this.wholePage = draft.wholePage
    this.scope = draft.scope
    this.picks = new Set(draft.picks)
    this.dbs = new Set(draft.dbs)
    this.search = draft.search
    this.layoutOnly = draft.layoutOnly
    return true
  }

  schedule(task: string, parts: PromptParts, hasFiles: boolean) {
    const ids = new Set([...this.picks, ...mentionedPages(parts)])
    const page = this.resolve(task)
    // A selection must never silently become an entire page in a routine.
    if (page.id && !page.ids.length && !page.missing && !page.unavailable) ids.add(page.id)
    const pages = [...ids].filter(id => this.availableById(id) && S.team.role(S.doc.pages[id]) === 5)
    const dbs = [...this.dbs].filter(id =>
      !this.agentUnavailable && allowedDatabase(id, this.grant, true) && this.availableById(S.doc.dbs[id].page),
    )
    return {
      pages, dbs,
      partialSource: !!page.ids.length || page.missing || page.unavailable || !!this.ctx?.text ||
        hasFiles || ids.size > pages.length || dbs.length < this.dbs.size,
    }
  }

  signature() {
    const current = editing()
    const ids = new Set<string>([
      ...(this.wholePage ? [this.wholePage] : []), ...this.picks, ...(current ? [current.id] : []),
    ])
    return JSON.stringify([
      [...ids].map(id => [id, this.availableById(id) ? title(S.doc.pages[id]) : null]),
      [...this.dbs].map(id => [id, this.availableDatabase(id) ? S.doc.dbs[id].title || '' : null]),
      this.readOnly(),
    ])
  }
}
