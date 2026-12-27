import { S, editing } from '../public/state.js'
import { agentTurn, requestScope, type QuickTask } from './page-context'
import { mentionedPages, type ChatSources } from './chat-sources'
import type { ChatModel, PromptParts } from './chat-drafts'
import type { Data } from './net'

export type Approval = 'readonly' | 'ask' | 'review' | 'page'
type RequestInput = {
  task: string
  parts: PromptParts
  skill: string
  skillName?: string
  quickTask: QuickTask
  files: { text: string[]; images: string[] }
  policy(): Approval
  model(): ChatModel
  prompt(): PromptParts
  stream: boolean
  runId: string
  chat: string
}

export type ChatRequest = ChatModel & ReturnType<typeof agentTurn> & {
  prompt: string
  skill: string
  selected: string
  images: string[]
  agentStream: boolean
  runId: string
  pages: string[]
  blockIds?: string[]
  wholePage?: string
  layoutOnly?: boolean
  dbs: string[]
  explicitDbs: string[]
  search: boolean
  originPage?: string
  remember: true
  chat?: string
  agent?: string
  retryChat?: string
}

export type ChatReply = {
  chat: string
  answer: string
  forgetPage?: string
  plan?: { id?: string; status?: string; revision?: number; operations: Data[] }
}

export class SourceChanged extends Error {
  constructor() {
    super('页面、选区或权限已变化，请核对后重新发送')
  }
}

function sameIds(expected: string[], actual: string[]) {
  return expected.length === actual.length && expected.every((id, i) => actual[i] === id)
}

// Snapshot what the user actually chose. Revalidate this snapshot after the
// editor flush. Rebuilding the request from a later document can widen it.
export function prepareRequest(sources: ChatSources, input: RequestInput) {
  const { task, parts, files } = input
  const references = mentionedPages(parts)
  const picks = [...sources.picks]
  const approved = new Set([...picks, ...references])
  const source = sources.resolve(task)
  if (source.unavailable) throw Error('已附带的页面已不可用，请移除或重新选择')
  if (source.missing) throw Error('尚未选中区块，请先在左侧拖选，或切换到整页')
  if (source.id) approved.add(source.id)
  const search = sources.search && !source.ids.length
  if (search && !approved.size && !sources.dbs.size) return
  const selection = sources.ctx
  if (selection?.text && !sources.validSelection(selection)) throw Error('这段选区已不可用，请移除后再发送')
  const excerpt = selection?.text
  const selected = [excerpt, ...files.text].filter(Boolean).join('\n')
  if (selected.length > 180000) throw Error('所选材料超过 18 万字，请减少文件后再试')
  const turn = agentTurn(input.policy(), input.quickTask, search)
  const { agent, grant } = sources
  if (sources.agentUnavailable) throw Error('此代理已停用或不再与你共享，请重新选择')
  const explicitDbs = [...sources.dbs]
  if (![...approved].every(sources.availableById) || !explicitDbs.every(sources.availableDatabase))
    throw Error(grant?.fixed ? '有来源不在当前代理的授权范围内，请移除后再发送' : '来源或权限已变化，请重新选择')
  const profile = input.model()
  const target = search ? '' : source.id
  const design = !!target && turn.approval !== 'readonly' && sources.layoutOnly
  const expand = !grant?.fixed && !!target && !source.ids.length && !sources.layoutOnly && !source.design
  const scope = () => requestScope(S.doc, S.team.info.aiBlocked, source.id, expand, approved, explicitDbs)
  const { pages, dbs, omitted } = scope()
  const revision = S.rev
  const blockIds = target && source.ids.length ? [...source.ids] : undefined
  const origin = {
    selection,
    page: selection?.page || source.id || editing()?.id,
    parts: task ? structuredClone(parts) : undefined,
  }
  const request: ChatRequest = {
    ...profile,
    ...turn,
    prompt: task || input.skillName || '',
    skill: input.skill,
    selected,
    images: files.images,
    agentStream: input.stream,
    runId: input.runId,
    pages, blockIds, wholePage: target || undefined, layoutOnly: design || undefined,
    dbs, explicitDbs, search, originPage: selection?.page, remember: true,
    chat: input.chat || undefined, agent: agent || undefined,
  }

  // Reading a reference can change the visible page during generation. Only
  // the original sources and their current rights constrain the arriving reply.
  const readable = () => sources.permits(agent, pages, dbs, request.originPage)
  function validate() {
    const check = sources.resolve(task)
    const currentParts = input.prompt()
    const text = currentParts.map(part => typeof part === 'string' ? part : '@' + part.name).join('').trim()
    if (!readable() || (turn.approval !== 'readonly' && input.policy() !== turn.approval) ||
        !sameIds(picks, [...sources.picks]) || !sameIds(explicitDbs, [...sources.dbs]) ||
        text !== task || !sameIds(references, mentionedPages(currentParts)) ||
        sources.ctx !== selection || selection?.page !== request.originPage || selection?.text !== excerpt ||
        (selection?.text && !sources.validSelection(selection)) || check.missing || check.unavailable ||
        (blockIds && !sources.validBlocks({ page: source.id, ids: blockIds })) ||
        source.id !== check.id || !sameIds(blockIds || [], check.ids)) throw new SourceChanged()
    // A readable child may have moved outside the authorized subtree during
    // a save. Compare against the new scope without adding newly seen pages.
    if (revision !== S.rev && (expand || dbs.length)) {
      const allowed = scope()
      if (pages.some(id => !allowed.pages.includes(id)) || dbs.some(id => !allowed.dbs.includes(id)))
        throw new SourceChanged()
    }
  }
  return { request, origin, omitted, validate, readable }
}

export type PreparedRequest = NonNullable<ReturnType<typeof prepareRequest>>
export type StreamEvents = {
  paint(text: string, fresh: boolean): void
  step(label: string, event?: Data): void
  dispose(): void
}

export type ChatTransport = {
  flush(): Promise<void>
  stream(request: ChatRequest, signal: AbortSignal, paint: StreamEvents['paint'],
    step: StreamEvents['step'], identify: (id: string) => void): Promise<ChatReply>
  receipt(runId: string, signal: AbortSignal): Promise<{ applied?: boolean; response?: ChatReply }>
}

type ActiveStream = {
  signal: AbortSignal
  current(): boolean
  turn: PreparedRequest
  transport: ChatTransport
  events: StreamEvents
}

export class ChatRequests {
  private uncertain?: { id: string; key: string }
  private active?: AbortController
  private lookup?: AbortController
  private readable?: () => boolean
  private readonly live: () => boolean
  locator = ''

  constructor(live: () => boolean) {
    this.live = live
  }

  get sending() { return !!this.active }
  stop() { this.active?.abort() }
  checkAccess() {
    if (this.readable && !this.readable()) this.stop()
  }
  close() {
    this.stop()
    this.lookup?.abort()
  }

  // The same request stays active through flush, streaming, receipt recovery
  // and the final notebook refresh. Reject a second click at every stage.
  begin(accept: (reply: ChatReply) => void) {
    if (this.sending || !this.live()) return
    const controller = this.active = new AbortController()
    const current = () => this.active === controller && this.live()
    const { signal } = controller
    let started = false
    const send = async (turn: PreparedRequest, transport: ChatTransport, start: () => StreamEvents) => {
      if (started || !current() || signal.aborted) return
      started = true
      await transport.flush()
      if (!current() || signal.aborted) return
      turn.validate()
      const events = start()
      this.readable = turn.readable
      try {
        const reply = await this.receive({ signal, current, turn, transport, events })
        if (!reply || !current()) return
        if (!turn.readable()) throw new SourceChanged()
        if (!reply.chat || (turn.request.chat && turn.request.chat !== reply.chat))
          throw Error('对话已变化，请重新打开')
        this.uncertain = undefined
        this.locator = reply.chat
        accept(reply)
        return reply
      } finally {
        if (this.active === controller) this.readable = undefined
        events.dispose()
      }
    }
    return {
      current, send,
      finish: () => { if (this.active === controller) this.active = undefined },
    }
  }

  private async receive({ signal, current, turn, transport, events }: ActiveStream) {
    const { request, readable } = turn
    const signature = ['review', 'page'].includes(request.approval)
      ? JSON.stringify({ ...request, runId: undefined })
      : ''
    if (signature && this.uncertain?.key === signature) request.runId = this.uncertain.id
    if (signature) this.uncertain = { id: request.runId, key: signature }
    if (!request.chat && this.locator) request.retryChat = this.locator
    let hasDraft = false, streaming = true
    const accepting = () => streaming && current() && !signal.aborted
    try {
      const response = await transport.stream(
        request, signal,
        (text, fresh) => { if (accepting()) events.paint(text, fresh) },
        (label, event) => {
          if (!accepting()) return
          if (!readable()) throw new SourceChanged()
          if (event?.draft) hasDraft = true
          events.step(label, event)
        },
        id => { if (accepting()) this.locator = id },
      )
      if (signal.aborted) throw new DOMException('已停止生成', 'AbortError')
      return response
    } catch (error) {
      streaming = false
      if (!current()) return
      if (!readable()) throw new SourceChanged()
      if (!signature) throw error
      const receipt = await this.recover(request.runId, transport)
      if (!current()) return
      if (!readable()) throw new SourceChanged()
      if (receipt?.response) return receipt.response
      if (receipt?.applied) throw Error('这项新增已处理，对话记录已移除。请检查笔记')
      if (!receipt && hasDraft) throw Error('暂时无法核对写入状态。请联网后查看对话历史')
      throw error
    } finally {
      streaming = false
    }
  }

  // A stop can race a committed write. Recover its receipt without replaying
  // generation. Leaving the session also cancels this independent read.
  private async recover(id: string, transport: ChatTransport) {
    const lookup = this.lookup = new AbortController()
    const timer = setTimeout(() => lookup.abort(), 5000)
    try {
      return await transport.receipt(id, lookup.signal)
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      if (this.lookup === lookup) this.lookup = undefined
    }
  }
}
