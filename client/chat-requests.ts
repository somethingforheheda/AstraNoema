import { describePDFs, type PDFInput, type PDFCitation, type PDFSource } from './pdf-evidence'
import { agentTurn, textSelection, type QuickTask } from './page-context'
import { SourceChanged, type ChatSources } from './chat-sources'
import type { ChatModel, PromptParts } from './chat-drafts'

export type Approval = 'readonly' | 'ask' | 'review' | 'page'
type RequestInput = {
  chatGrant?: string
  task: string
  parts: PromptParts
  skill: string
  skillName?: string
  quickTask: QuickTask
  files: { text: string[]; images: string[]; pdfs?: PDFSource[] }
  policy(): Approval
  model(): ChatModel
  prompt(): PromptParts
  stream: boolean
  runId: string
  chat: string
}

export type ChatRequest = ChatModel & ReturnType<typeof agentTurn> & {
  chatGrant?: string
  explicitPages?: string[]
  prompt: string
  skill: string
  selected: string
  textSelection?: ReturnType<typeof textSelection>
  pdfFiles?: PDFInput[]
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

// Arguments are supplied by a tool. The separate column(s) on the operation
// are server-normalized and can carry generated IDs and colored options.
export type ChatColumn = {
  id?: string
  type: string
  name: string
  options?: (string | { name: string })[]
  formula?: string
}
export type ChatOperation = {
  tool: string
  target?: string | null
  record?: string | null
  database?: string | null
  block?: string
  blocks?: string[]
  selection?: string[]
  matches?: number
  replaced?: number
  column?: ChatColumn
  columns?: ChatColumn[]
  view?: { name?: string }
  arguments: Record<string, unknown> & {
    page_id?: string
    database_id?: string
    title?: string
    name?: string
    markdown?: string
    block_ids?: string[]
    column?: ChatColumn
    cells?: { row: number; column: number; text: string }[]
    append_rows?: string[][]
    filters?: { property: string; op: string; value?: string }[]
    sorts?: { property: string; desc?: boolean }[]
    hidden?: string[]
    properties?: Record<string, unknown>
  }
}
export type ChatActivity = {
  kind?: string
  index?: number
  draft?: ChatOperation
  pages?: string[]
  dbs?: string[]
}

export type ChatPlan = {
  id: string
  operations: ChatOperation[]
  targets?: { id: string; new?: boolean }[]
  status?: string
  revision?: number
  expires?: number
  undoUntil?: number
  independent?: boolean
  automatic?: boolean
  usedPageConsent?: boolean
  chatTarget?: string | null
  usedChatConsent?: boolean
  chatRevoked?: boolean
  rememberPage?: string | null
  approval?: Approval
  audience?: string
  reviewReason?: string
}

export type ReplyDetails = {
  pdfCitations?: PDFCitation[]
  sources?: string[]
  citations?: { page: string; block?: string; number: number }[]
  activity?: ChatActivity[]
  historyCompacted?: boolean
  historyRestricted?: boolean
  skippedRecords?: number
  plan?: ChatPlan | null
  mode?: string
  agent?: string | null
  readonly?: boolean
  transientReadOnly?: boolean
}
export type ChatReply = ReplyDetails & { chat: string; answer: string; forgetPage?: string }

export { SourceChanged }

export function prepareRequest(sources: ChatSources, input: RequestInput) {
  const snapshot = sources.capture(input.task, input.parts)
  if (!snapshot) return
  const { fields, origin, omitted, readable } = snapshot
  const selected = [snapshot.excerpt, ...input.files.text].filter(Boolean).join('\n')
  if (selected.length > 180000) throw Error('所选材料超过 18 万字，请减少文件后再试')
  const pdfFiles = describePDFs(snapshot.excerpt || '', input.files.text, input.files.pdfs)
  const turn = agentTurn(input.policy(), input.quickTask, fields.search)
  const request: ChatRequest = {
    ...input.model(),
    ...turn,
    ...fields,
    ...(turn.approval === 'review' ? {
      explicitPages: snapshot.explicitPages, chatGrant: input.chat ? input.chatGrant : undefined,
    } : {}),
    prompt: input.task || input.skillName || '',
    skill: input.skill,
    selected,
    textSelection: textSelection(origin.selection),
    ...(pdfFiles ? { pdfFiles } : {}),
    images: [...input.files.images],
    agentStream: input.stream,
    runId: input.runId,
    layoutOnly: (turn.approval !== 'readonly' && snapshot.layoutOnly) || undefined,
    remember: true,
    chat: input.chat || undefined,
    agent: snapshot.agent || undefined,
  }
  const validate = () => {
    snapshot.validate(input.prompt())
    if (turn.approval !== 'readonly' && input.policy() !== turn.approval) throw new SourceChanged()
  }
  return { request, origin, omitted, validate, readable }
}

export type PreparedRequest = NonNullable<ReturnType<typeof prepareRequest>>
export type StreamEvents = {
  paint(text: string, fresh: boolean): void
  step(label: string, event?: ChatActivity): void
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
      // Keep the source lease through the notebook refresh too, even after
      // the reader closes. A transient revocation must retire this turn.
      this.readable = turn.readable
      await transport.flush()
      if (!current() || signal.aborted) return
      turn.validate()
      const events = start()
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
        events.dispose()
      }
    }
    return {
      current, send,
      finish: () => {
        if (this.active !== controller) return
        this.readable = undefined
        this.active = undefined
      },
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
    const accepting = () => {
      if (!streaming || !current() || signal.aborted) return false
      if (!readable()) throw new SourceChanged()
      return true
    }
    try {
      const response = await transport.stream(
        request, signal,
        (text, fresh) => { if (accepting()) events.paint(text, fresh) },
        (label, event) => {
          if (!accepting()) return
          if (event?.draft) hasDraft = true
          events.step(label, event)
        },
        id => { if (accepting() && (!request.chat || request.chat === id)) this.locator = id },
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
