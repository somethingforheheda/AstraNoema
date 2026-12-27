import { S } from '../public/state.js'
import { ChatDrafts, ConversationDrafts, draftKey } from './chat-drafts'
import { ChatRequests, type Approval } from './chat-requests'

export type ChatHistory = {
  messages: {
    role: string
    text: string
    agent?: string
    readonly?: boolean
    transientReadOnly?: boolean
  }[]
  pageConsent?: Record<string, string>
}

// Capture identifiers, not the mutable info object. A newly mounted team
// with identical identifiers cannot adopt the previous session's callbacks.
export function chatOwner() {
  const team = S.team
  const workspace: string | undefined = team.info.workspace?.id
  const user: string = team.info.user.id
  const current = () => S.team === team && !team.ended && !team.public &&
    team.info.workspace?.id === workspace && team.info.user.id === user
  return { current, key: (id: string) => draftKey(workspace, user, id) }
}

export class ChatApproval {
  private pages = new Map<string, string>()
  private mode: Exclude<Approval, 'page'> = 'ask'
  private version = 0

  load(history: ChatHistory) {
    this.pages = new Map(Object.entries(history.pageConsent || {}))
    const last = history.messages.at(-1)
    this.mode = last?.readonly && !last.transientReadOnly ? 'readonly' : 'ask'
    this.version++
  }

  get readonly() { return this.mode === 'readonly' }
  restoreReadOnly() {
    this.mode = 'readonly'
    this.version++
  }
  changingAgent() {
    if (this.mode === 'review') this.mode = 'ask'
    this.version++
  }
  audience(id: string) { return this.pages.get(id) }
  allow(id: string, audience: string) {
    this.pages.set(id, audience)
    this.mode = 'ask'
    this.version++
  }
  forget(id: string) {
    this.pages.delete(id)
    this.version++
  }
  policy(locked: boolean, agent: string, page: string): Approval {
    if (locked) return 'readonly'
    if (this.mode === 'ask' && !agent && this.pages.has(page)) return 'page'
    return this.mode
  }

  // Revoke locally before the next turn. A failed request can roll back its
  // own choice only while a later decision has not superseded it.
  async choose(next: Approval, page: string, forget: () => Promise<unknown>) {
    const previous = this.mode
    const version = ++this.version
    this.mode = next === 'page' ? 'ask' : next
    const audience = this.pages.get(page)
    if (next !== 'page' && page && audience !== undefined) {
      this.pages.delete(page)
      try {
        await forget()
      } catch (error) {
        if (version !== this.version) return false
        this.pages.set(page, audience)
        this.mode = previous
        throw error
      }
    }
    return version === this.version
  }
}

type LoadHistory = (id: string, signal: AbortSignal) => Promise<ChatHistory>
type Opening = { kind: 'retry' } | { kind: 'ready'; history?: ChatHistory; agent?: string }

export class ChatSession {
  readonly owner = chatOwner()
  readonly drafts: ConversationDrafts
  readonly approval = new ChatApproval()
  private readonly requests = new ChatRequests(() => this.live && this.ready)
  private readonly lifetime = new AbortController()
  private readonly mounted: () => boolean
  private opened = false
  private conversation: string
  private sequence = 0

  constructor(store: ChatDrafts, id: string, restore: boolean, mounted: () => boolean) {
    this.mounted = mounted
    this.conversation = id
    this.drafts = new ConversationDrafts(store, this.owner.key, !id && restore)
    this.opened = !id && !this.drafts.peek('')
  }

  get id() { return this.conversation }
  get locator() { return this.requests.locator }
  get signal() { return this.lifetime.signal }
  get live() { return !this.signal.aborted && this.owner.current() && this.mounted() }
  get ready() { return this.opened && !this.signal.aborted }
  get sending() { return this.requests.sending }
  get busy() { return !this.ready || this.sending }
  get editable() { return this.live && !this.busy }

  stop() { this.requests.stop() }
  checkAccess() { this.requests.checkAccess() }

  close() {
    this.lifetime.abort()
    this.requests.close()
  }

  async open(load: LoadHistory, settings: Promise<boolean>): Promise<Opening | undefined> {
    if (!this.live || this.ready) return
    let history: ChatHistory | undefined
    if (this.id) {
      history = await load(this.id, this.signal)
      if (!this.live) return
      this.requests.locator = this.id
      this.approval.load(history)
    }
    const agent = history?.messages.at(-1)?.agent
    if (agent || this.drafts.peek(this.id)) {
      const refreshed = await settings
      if (!this.live) return
      if (!refreshed) return { kind: 'retry' }
    }
    this.opened = true
    return { kind: 'ready', history, agent: agent || (!this.id ? this.drafts.peek('')?.agent : undefined) }
  }

  begin() {
    const turn = this.requests.begin(reply => {
      this.conversation = reply.chat
      if (reply.forgetPage) this.approval.forget(reply.forgetPage)
    })
    if (turn) this.sequence++
    return turn
  }

  transcription(field: HTMLElement & { disabled: boolean; appendText(text: string): void }) {
    const sequence = this.sequence
    return (text: string) => {
      if (!text || !this.editable || field.disabled || sequence !== this.sequence) return
      field.appendText(text)
      field.dispatchEvent(new Event('input'))
    }
  }
}
