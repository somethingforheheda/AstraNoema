import { S, title } from '../public/state.js'
import { L, confirmAction, pref, stop, toast } from '../public/ui.js'
import { uid } from '../public/model.js'
import { active, cfg, needModel } from './ai-config'
import type { AgentGrant } from './ai-sources'
import { attachFiles } from './attachments'
import { promptField, type PromptField } from './composer'
import { currentSelection, type Selection } from './inline'
import { ai, type Page } from './net'
import { routineTime, type QuickTask } from './page-context'
import { ChatSources, type SourceOptions } from './chat-sources'
import { prepareRequest, type Approval, type ChatPlan } from './chat-requests'
import { promptFocus } from './chat-view'
import type { ChatSession } from './chat-session'
import {
  canRestoreTurn, restoreDraftParts, type ChatDraft, type ChatModel, type PromptParts,
} from './chat-drafts'

export type ChatOptions = SourceOptions & Partial<ChatModel> & {
  id?: string
  full?: boolean
  agent?: string
  restorePending?: boolean
  prompt?: string
}

export type Persona = AgentGrant & Partial<ChatModel> & {
  id: string
  name: string
  owner?: boolean
  avatar?: string
  description?: string
  routine?: boolean
}

const designPrompt = '请美化整页，优化标题层级、留白和配色，适合并排的内容可以分栏。保留原文、链接和数据库。'

type Environment = {
  full(): boolean
  visit(page: Page): void
  filesChanged(): void
}

// The composer owns the live field and the local File objects. A request
// only borrows a snapshot and detaches it after the save barrier succeeds.
export class ChatInput {
  readonly session: ChatSession
  readonly sources: ChatSources
  readonly field: PromptField
  readonly files: ReturnType<typeof attachFiles>
  readonly focus: ReturnType<typeof promptFocus>
  private detached?: Pick<ChatDraft, 'parts' | 'files'> & { at: number }
  private edits = 0
  private prefix = ''
  private personaId: string
  skill = ''
  quickTask: QuickTask = ''
  model?: ChatModel

  constructor(session: ChatSession, pane: HTMLElement, options: ChatOptions, selection: Selection | undefined,
    env: Environment) {
    this.session = session
    this.personaId = options.agent || ''
    if (options.provider)
      this.model = { provider: options.provider, model: options.model || '', reasoningEffort: options.reasoningEffort }
    this.sources = new ChatSources(options, selection, {
      full: env.full, agent: () => this.agent, grant: this.persona, currentSelection,
    })
    if (this.sources.removed) toast('已移除不可用的 AI 来源')
    const ask = this.field = promptField(
      options.prompt || (this.sources.layoutOnly ? designPrompt : ''),
      env.full() ? L('询问星念笔记 AI', 'Ask AstraNoema AI') : '询问任何问题，输入 @ 引用页面',
      page => { if (this.sources.availablePage(page)) env.visit(page) },
      this.sources.availablePage,
    )
    this.focus = promptFocus(ask, () => session.live &&
      !pane.classList.contains('bl-reading-link') && !document.querySelector('#dialog > *'))
    // The pane has lost data-pane by now. Capture before the attachment tray
    // disposes its entries, while still requiring the original owner.
    pane.addEventListener('bl:closing', () => this.park(), { capture: true, once: true })
    this.files = attachFiles(pane, ask, () => session.busy, env.filesChanged, this.focus.resume)
    pane.addEventListener('bl:closing', () => ask.closeMenu(), { once: true })
    ask.addEventListener('input', () => { this.edits++ })
  }

  get agent() { return this.personaId }
  persona = (): Persona | undefined =>
    this.agent ? cfg.agents.find((entry: Persona) => entry.id === this.agent) : undefined
  locked = () => cfg.defaults.approval === 'readonly' || this.sources.readOnly()
  // Follow-page mode determines the next prompt, not the scope of an
  // already issued proposal. Explicit read-only settings still apply.
  planReadOnly(plan: ChatPlan) {
    if (cfg.defaults.approval === 'readonly' || this.session.approval.readonly ||
        this.sources.agentUnavailable || this.sources.grant?.allowEdits === false) return true
    if (!plan.targets?.length) return this.policy() === 'readonly'
    const existing = plan.targets.filter(target => !target.new)
    if (!existing.length) return !S.team.info.canCreate
    return existing.some(({ id }) => !this.sources.availableById(id) || !S.team.canEdit(S.doc.pages[id]))
  }
  policy = () => this.session.approval.policy(this.locked(), this.agent, this.sources.consentTarget)
  canDesign = (page?: Page) => this.sources.availablePage(page) && this.policy() !== 'readonly' && S.team.canEdit(page)

  async chooseApproval(next: Approval, page: string) {
    const { session, sources, agent } = this
    if (!session.editable || page !== sources.consentTarget || (next !== 'readonly' && this.locked()) ||
        (agent && (next === 'page' || next === 'review')) ||
        (next === 'page' && session.approval.audience(page) === undefined)) return false
    const pendingPlans = session.approval.pendingPlans
    const conversation = next !== 'review' && (!!session.approval.chatGrant || pendingPlans.length > 0)
    return session.approval.choose(next, page, async () => {
      if (session.id) await ai('forget-edit', {
        chat: session.id, page: next === 'page' ? undefined : page, conversation,
        pendingPlans: conversation && pendingPlans.length ? pendingPlans : undefined,
      })
    })
  }

  private setModel(person?: Persona) {
    this.model = person?.provider
      ? { provider: person.provider, model: person.model || '', reasoningEffort: person.reasoningEffort }
      : undefined
  }

  chooseAgent(person?: Persona) {
    if (!this.session.editable) return
    this.sources.layoutOnly = false
    this.personaId = person?.id || ''
    this.sources.loadAgent(person)
    this.session.approval.changingAgent()
    this.setModel(person)
  }

  private park() {
    const { session, sources, field, files, quickTask, skill, agent, model } = this
    if (!session.ready || !session.owner.current()) return
    const pending = this.detached
    const restore = pending && canRestoreTurn(pending.at, this.edits, field.value, files.names().length)
    const saved = session.drafts.park(session.id, {
      ...sources.snapshot(),
      parts: restore ? pending.parts : field.snapshot(),
      files: restore ? pending.files : files.draft(),
      quickTask, skill, agent, model, readonly: session.approval.readonly,
    }, () => active('agent'))
    if (!saved) toast('附件和草稿合计超过 64 MiB，无法暂存这份草稿')
  }

  resume(agent: string | undefined, history: boolean) {
    const { session, sources } = this
    if (!session.editable) return
    if (agent) {
      const person: Persona | undefined = cfg.agents.find((entry: Persona) => entry.id === agent)
      // Do not substitute a different agent if the previous grant vanished.
      this.personaId = agent
      if (person && history) {
        sources.loadAgent(person)
        if (person.owner && person.provider) this.setModel(person)
      }
    }
    session.drafts.restore(session.id, draft => this.resumeDraft(draft))
  }

  private resumeDraft(draft: ChatDraft) {
    // Keep the chosen provider even when only the typed text can be recovered.
    if (draft.model) this.model = draft.model
    this.session.approval.restoreDraftMode(draft.readonly)
    const allowed = this.sources.restore(draft)
    this.field.restore(restoreDraftParts(draft.parts, id => title(S.doc.pages[id]), !allowed).parts)
    if (!allowed) return toast('草稿的来源已变化，请重新选择材料')
    this.quickTask = draft.quickTask
    this.skill = draft.skill && cfg.skills.some(s => s.id === draft.skill) ? draft.skill : ''
    this.files.resume(draft.files)
  }

  listen(submit: () => void, changed: (redraw: boolean) => void, slash: () => void) {
    const { field, session } = this
    field.addEventListener('input', event => {
      if ((event as InputEvent).isComposing || !session.editable) return
      const previous = this.quickTask
      if (!field.value.startsWith(this.prefix)) {
        this.prefix = ''
        this.quickTask = ''
      }
      if (!field.value.trim()) this.quickTask = ''
      changed(previous !== this.quickTask)
      if (field.value === '/') slash()
    }, { signal: session.signal })
    field.onkeydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Enter' || !session.editable || field.disabled) return
      const sendKey = pref.enterNewline ? event.metaKey || event.ctrlKey : !event.shiftKey
      if (!sendKey) return
      stop(event)
      if (!event.repeat) submit()
    }
  }

  promptWith = (instruction: string) => {
    if (!this.session.editable) return
    const previous = this.prefix
    this.prefix = instruction + '\n'
    this.field.replaceLead(previous, this.prefix)
    this.field.dispatchEvent(new Event('input'))
    this.field.focus()
    this.field.atEnd()
  }

  attach(id: string, design = false) {
    if (!this.session.editable) return false
    const page = S.doc.pages[id]
    if (!this.sources.availablePage(page)) {
      toast('这个页面已禁止 AI 访问或不可用')
      return false
    }
    if (design && !this.canDesign(page)) {
      toast('当前页面或代理仅可读取')
      return false
    }
    this.sources.attach(id, design)
    if (design && !this.field.value.trim()) this.promptWith(designPrompt)
    return true
  }

  quick(command: string, forced: QuickTask) {
    if (!this.session.editable) return
    this.quickTask = forced
    this.prefix = ''
    this.field.value = command
    this.field.dispatchEvent(new Event('input'))
  }

  retryLayout(id: string, prior: string) {
    if (!this.session.editable) return false
    const { field, files, sources } = this
    if (field.value.trim() || files.names().length || sources.picks.size || sources.dbs.size || this.skill ||
        sources.ctx?.text || this.agent || (sources.wholePage && sources.wholePage !== id) || this.quickTask) {
      toast('请先处理当前草稿和附加材料，再重试排版')
      return false
    }
    if (!this.canDesign(S.doc.pages[id])) {
      toast('当前页不可编辑或已关闭 AI')
      return false
    }
    this.quick(prior, '')
    return this.attach(id, true)
  }

  // History strings and citations alone cannot create a page token.
  private restorePrompt(parts: PromptParts) {
    const restored = restoreDraftParts(parts, id => {
      const page = S.doc.pages[id]
      return this.sources.availablePage(page) && !page.template ? title(page) : undefined
    })
    this.field.restore(restored.parts)
    this.field.atEnd()
    if (restored.removed) toast('部分页面引用已失效，仅保留文字，请重新核对来源')
    return restored.removed
  }

  recall(message: string, parts: PromptParts = [message]) {
    const { field, session } = this
    if (!session.editable || field.disabled) return
    const at = this.edits
    const put = () => {
      if (!session.editable || field.disabled || this.edits !== at) return
      const removed = this.restorePrompt(parts)
      field.dispatchEvent(new Event('input'))
      field.focus()
      field.atEnd()
      if (!removed) toast('已放回指令，请核对模型和附加材料后发送')
    }
    const count = this.files.names().length
    if (count || (field.value.trim() && JSON.stringify(field.snapshot()) !== JSON.stringify(parts)))
      confirmAction('替换输入框里的草稿？', count
        ? '当前的 ' + count + ' 个附件会保留，并随下次提问发送。'
        : '保留当前选择的资料和模型，只替换指令。', put, '替换')
    else put()
  }

  schedule = () => this.openSchedule()

  private openSchedule(sendOnce?: () => void) {
    if (!this.session.editable) return
    if (!S.team.info.canCreate) return toast('定时任务仅限成员使用')
    const text = this.field.value.trim()
    const timing = routineTime(text)
    S.team.ai.agentEditor({
      ...active('agent', this.model),
      name: text ? Array.from(text.replace(/\s+/g, ' ')).slice(0, 45).join('') : '',
      instruction: text,
      trigger: 'schedule',
      next: timing.next,
      weekdays: timing.weekdays,
      interval: timing.interval,
      needsInterval: timing.needsInterval,
      enabled: false,
      ...this.sources.schedule(text, this.field.snapshot(), !!this.files.names().length),
    }, undefined, sendOnce)
  }

  prepare(forced: QuickTask = this.quickTask, sendOnce?: () => void) {
    const { session, field, files, sources, skill } = this
    if (!session.editable || field.disabled) return
    if (files.problem()) {
      toast(files.problem())
      return
    }
    const task = field.value.trim()
    if (sendOnce && !forced && !this.quickTask && S.team.info.canCreate && routineTime(task).requested) {
      const edits = this.edits
      this.openSchedule(() => {
        if (session.live && this.edits === edits && field.value.trim() === task) sendOnce()
      })
      return
    }
    if (!task && !(sources.ctx?.text && skill)) return field.focus()
    const parts = field.snapshot()
    const batch = files.snapshot()
    const turn = prepareRequest(sources, {
      task, parts, skill, skillName: cfg.skills.find(s => s.id === skill)?.name,
      quickTask: forced, files: batch, policy: this.policy, model: () => needModel('agent', this.model),
      prompt: field.snapshot, stream: pref.aiAgentStream !== false, runId: uid(), chat: session.id,
      chatGrant: session.approval.chatGrant,
    })
    if (!turn) return 'choose' as const
    if (turn.omitted)
      toast('已达范围上限，仅包含 ' + turn.request.pages.length + ' 页和 ' + turn.request.dbs.length + ' 个数据库')
    const submittedAt = this.edits
    return {
      turn, names: batch.names, pdfs: batch.pdfs,
      detach: () => {
        this.detached = { at: submittedAt, parts, files: files.draft() }
        batch.detach()
        if (field.value.trim() === task && this.edits === submittedAt) {
          field.value = ''
          field.closeMenu()
          this.prefix = ''
        }
      },
      release: () => { this.detached = undefined },
      restore: () => {
        if (!session.live || !canRestoreTurn(submittedAt, this.edits, field.value, files.names().length)) return
        this.restorePrompt(parts)
        batch.restore()
      },
      complete: () => {
        if (!session.live || this.edits !== submittedAt) return
        this.skill = ''
        this.quickTask = ''
        if (turn.request.textSelection && sources.ctx === turn.origin.selection) sources.ctx = undefined
        sources.layoutOnly = false
      },
    }
  }
}

export type ChatSubmission = Exclude<ReturnType<ChatInput['prepare']>, void | 'choose'>
