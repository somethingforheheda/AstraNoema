import { S, editing, title } from '../public/state.js'
import { allowedDatabase, allowedPage, availableDatabase, availableSource, type AgentGrant } from './ai-sources'
import { requestScope, requestsLinkedView, scopeFor, type BlockPick, type ScopeChoice } from './page-context'
import type { Page } from './net'
import type { Selection } from './inline'
import type { ChatDraft, PromptParts } from './chat-drafts'

export class SourceChanged extends Error {
  constructor() {
    super('页面、选区或权限已变化，请核对后重新发送')
  }
}

function sameIds(expected: string[], actual: string[]) {
  return expected.length === actual.length && expected.every((id, i) => actual[i] === id)
}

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
      : selection?.text && selection.offset !== undefined ? 'text'
      : selection?.text || env.agent() || this.search || dbs.size || this.removed ? 'off' : 'follow'
    this.layoutOnly = !!(this.wholePage && options.layoutOnly)
  }

  get agent() { return this.env.agent() }
  get grant() { return this.env.grant() }
  get agentUnavailable() { return !!this.agent && !this.grant }
  availablePage = (page?: unknown): page is Page => {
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
    if (this.agentUnavailable || ![...pages].every(this.availableById) ||
        ![...tables].every(this.availableDatabase)) throw new SourceChanged()
    this.picks = new Set(pages)
    this.dbs = new Set(tables)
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

  // Freeze the exact material picked before the editor flush. The flush may
  // narrow access or move a subtree, but it must never add a new source.
  capture(task: string, parts: PromptParts) {
    const { agent, grant, ctx: selection, layoutOnly } = this
    const references = mentionedPages(parts)
    const picks = [...this.picks], explicitDbs = [...this.dbs]
    const approved = new Set([...picks, ...references])
    const source = this.resolve(task)
    if (source.unavailable) throw Error('已附带的页面已不可用，请移除或重新选择')
    if (source.missing) throw Error('尚未选中区块，请先在左侧拖选，或切换到整页')
    if (source.id) approved.add(source.id)
    const search = this.search && !source.ids.length
    if (search && !approved.size && !explicitDbs.length) return
    if (selection?.text && !this.validSelection(selection)) throw Error('这段选区已不可用，请移除后再发送')
    if (this.agentUnavailable) throw Error('此代理已停用或不再与你共享，请重新选择')
    if (![...approved].every(this.availableById) || !explicitDbs.every(this.availableDatabase))
      throw Error(grant?.fixed ? '有来源不在当前代理的授权范围内，请移除后再发送' : '来源或权限已变化，请重新选择')
    const target = search ? '' : source.id
    // Only the ordinary whole-page conversation may use an implicit database.
    // For a combined layout + linked view request, keep subpages out of scope.
    const whole = !grant?.fixed && !!target && !source.ids.length && !layoutOnly
    const expand = whole && (source.design
      ? !explicitDbs.length && requestsLinkedView(task) && 'owned'
      : true)
    const scope = () => requestScope(S.doc, S.team.info.aiBlocked, source.id, expand, approved, explicitDbs)
    const { pages, dbs, omitted } = scope()
    const revision = S.rev
    const blockIds = target && source.ids.length ? [...source.ids] : undefined
    const originPage = selection?.page, excerpt = selection?.text
    const origin = {
      selection,
      page: originPage || source.id || editing()?.id,
      parts: task ? structuredClone(parts) : undefined,
    }
    // Moving to a reference after dispatch is fine. Revoking one of the
    // original sources permanently retires this turn, even after a regrant.
    let revoked = false
    const readable = () => {
      revoked ||= !this.permits(agent, pages, dbs, originPage)
      return !revoked
    }
    const validate = (currentParts: PromptParts) => {
      const check = this.resolve(task)
      const text = currentParts.map(part => typeof part === 'string' ? part : '@' + part.name).join('').trim()
      if (!readable() || !sameIds(picks, [...this.picks]) || !sameIds(explicitDbs, [...this.dbs]) ||
          text !== task || !sameIds(references, mentionedPages(currentParts)) ||
          this.ctx !== selection || selection?.page !== originPage || selection?.text !== excerpt ||
          (selection?.text && !this.validSelection(selection)) || check.missing || check.unavailable ||
          (blockIds && !this.validBlocks({ page: source.id, ids: blockIds })) ||
          source.id !== check.id || !sameIds(blockIds || [], check.ids) ||
          (this.search && !check.ids.length) !== search || this.layoutOnly !== layoutOnly) throw new SourceChanged()
      if (revision !== S.rev && (expand || dbs.length)) {
        const allowed = scope()
        if (pages.some(id => !allowed.pages.includes(id)) || dbs.some(id => !allowed.dbs.includes(id)))
          throw new SourceChanged()
      }
    }
    return {
      fields: { pages, dbs, explicitDbs, search, wholePage: target || undefined, blockIds, originPage },
      explicitPages: [...approved].filter(id => pages.includes(id)),
      origin, excerpt, agent, layoutOnly: !!target && layoutOnly, omitted, readable, validate,
    }
  }

  get consentTarget() {
    return this.scope === 'off' || this.scope === 'text' ? '' : this.page()?.id || ''
  }

  readOnly() {
    if (this.agentUnavailable || this.grant?.allowEdits === false) return true
    if ((this.scope === 'off' || this.scope === 'text') && this.ctx?.text && !this.picks.size && !this.dbs.size &&
        (!this.availableById(this.ctx.page) || !S.team.canEdit(S.doc.pages[this.ctx.page]))) return true
    const page = this.scope !== 'off' && this.scope !== 'text' && this.page()
    return page ? !S.team.canEdit(page) : !S.team.info.canCreate
  }

  detach() {
    if (this.scope === 'text') this.ctx = undefined
    this.wholePage = ''
    this.pinned = null
    this.layoutOnly = false
    this.scope = 'off'
  }

  attach(id: string, design = false) {
    if (this.scope === 'text') this.ctx = undefined
    this.wholePage = id
    this.pinned = null
    this.scope = 'page'
    this.picks.delete(id)
    this.search = false
    this.layoutOnly = design
  }

  choose(scope: ScopeChoice, page?: Page) {
    if (scope === 'off') return this.detach()
    if (this.scope === 'text' && this.ctx && scope === 'follow') return
    if (this.scope === 'text') this.ctx = undefined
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
    if (this.scope === 'text') return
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

  // An excerpt never grants whole-page access. Removing the chip leaves
  // the composer unattached, but a fresh selection can still be picked up.
  get followsText() {
    return !this.env.full() && (this.scope === 'follow' || this.scope === 'text') &&
      !this.pinned && !this.wholePage && !this.search && !this.layoutOnly && !this.grant?.fixed
  }

  textChanged(next?: Selection) {
    if (!this.followsText) return false
    const last = this.ctx
    if (!next) {
      if (this.scope !== 'text' || !last) return false
      this.ctx = undefined
      this.scope = 'follow'
      return true
    }
    if (!next.text.trim() || next.offset === undefined || next.page !== editing()?.id ||
        !this.validSelection(next)) return false
    if (last?.page === next.page && last.blocks[0] === next.blocks[0] && last.offset === next.offset &&
        last.text === next.text && last.html[0] === next.html[0]) return false
    this.picks.delete(next.page)
    this.scope = 'text'
    this.ctx = next
    return true
  }

  selectionChanged(explicit = false) {
    const pick = S.blockSelection?.()
    if (!pick || pick.page !== editing()?.id) return false
    if (explicit || this.scope === 'text') {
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
    if (this.scope === 'text' && !this.env.full() && this.ctx?.page !== editing()?.id) {
      this.ctx = undefined
      this.scope = 'follow'
    }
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
        (draft.ctx && (!this.validSelection(draft.ctx) ||
          (draft.scope === 'text' && !this.env.full() && draft.ctx.page !== editing()?.id)))) {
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
      this.readOnly(), this.ctx && this.validSelection(this.ctx),
    ])
  }
}
