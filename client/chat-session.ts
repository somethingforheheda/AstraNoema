import { S } from '../public/state.js'
import { ChatDrafts, ConversationDrafts, draftKey } from './chat-drafts'
import {
  ChatRequests, type Approval, type PreparedRequest, type ChatTransport, type ChatReply, type ReplyDetails, type StreamEvents,
} from './chat-requests'

export type ChatHistory = {
  messages: (ReplyDetails & { role: string; text: string })[]
  pageConsent?: Record<string, string>
  chatGrant?: string | null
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
  private grant?: string
  private readonly offers = new Set<string>()
  private version = 0

  load(history: ChatHistory) {
    this.pages = new Map(Object.entries(history.pageConsent || {}))
    const last = history.messages.at(-1)
    this.grant = history.chatGrant || undefined
    this.mode = last?.readonly && !last.transientReadOnly ? 'readonly' : this.grant && !last?.agent ? 'review' : 'ask'
    this.version++
  }

  get readonly() { return this.mode === 'readonly' }
  get chatGrant() { return this.grant }
  get pendingPlans() { return [...this.offers] }
  trackOffer(id: string) {
    this.offers.add(id)
    return () => { this.offers.delete(id) }
  }
  get reviewing() { return this.mode === 'review' }
  get modeVersion() { return this.version }
  allowChat(revision: string, mountedVersion: number) {
    // A reopened conversation may still be waiting for its approval receipt.
    // Never override a newer choice or a different consent.
    if (this.grant && this.grant !== revision) return
    if (!this.reviewing) {
      if (this.mode !== 'ask' || this.version !== mountedVersion) return
      this.mode = 'review'
    }
    this.grant = revision
    this.version++
  }
  forgetChat() {
    this.grant = undefined
    if (this.reviewing) this.mode = 'ask'
    this.version++
  }
  restoreDraftMode(readonly: boolean) {
    if (readonly) this.mode = 'readonly'
    else if (this.readonly) this.mode = 'ask'
    else return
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
    const grant = this.grant
    const clearChat = next !== 'review' && (!!grant || this.offers.size > 0)
    const clearPage = next !== 'page' && !!page && audience !== undefined
    if (clearChat || clearPage) {
      if (clearChat) this.grant = undefined
      if (clearPage) this.pages.delete(page)
      try {
        await forget()
      } catch (error) {
        if (version !== this.version) return false
        if (clearPage) this.pages.set(page, audience)
        if (clearChat) this.grant = grant
        this.mode = previous
        throw error
      }
    }
    return version === this.version
  }
}

type LoadHistory = (id: string, signal: AbortSignal) => Promise<ChatHistory>
type Opening = { kind: 'retry' } | { kind: 'ready'; history?: ChatHistory; agent?: string }

export type TurnView = StreamEvents & {
  settle?(reply: ChatReply): Promise<string | undefined | void>
  complete(reply: ChatReply, notice?: string | void): void
  interrupt(error: unknown, retry: boolean): void
}

export class ChatSession {
  readonly owner = chatOwner()
  readonly drafts: ConversationDrafts
  readonly approval = new ChatApproval()
  private readonly requests = new ChatRequests(() => this.live && this.ready)
  private readonly lifetime = new AbortController()
  private readonly mounted: () => boolean
  private opened = false
  private opening = false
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
    if (!this.live || this.ready || this.opening) return
    this.opening = true
    try {
      const history = this.id ? await load(this.id, this.signal) : undefined
      if (!this.live) return
      const agent = history?.messages.at(-1)?.agent
      if (agent || this.drafts.peek(this.id)) {
        const refreshed = await settings
        if (!this.live) return
        if (!refreshed) return { kind: 'retry' }
      }
      // Publish identity and permissions together. A failed refresh must not
      // leave a half-open history entry with the old conversation's consent.
      if (history) {
        this.requests.locator = this.id
        this.approval.load(history)
      }
      this.opened = true
      return { kind: 'ready', history, agent: agent || (!this.id ? this.drafts.peek('')?.agent : undefined) }
    } finally {
      this.opening = false
    }
  }

  // Include the post-write refresh in the same turn. A verified server result
  // must never be retried merely because local rendering or refresh failed.
  async submit(turn: PreparedRequest, transport: ChatTransport, present: (live: () => boolean) => TurnView,
    changed: () => void) {
    const run = this.begin()
    if (!run) return
    let view: TurnView | undefined
    let delivered = false
    try {
      changed()
      const reply = await run.send(turn, transport, () => (view = present(run.current)))
      if (!run.current() || !reply || !view) return
      delivered = true
      const notice = view.settle ? await view.settle(reply) : undefined
      // Publish controls and unlock the prompt in the same turn, including for
      // assistive technology that activates the action as soon as it appears.
      if (run.current()) view.complete(reply, notice)
    } catch (error) {
      if (!run.current()) return
      if (!view) throw error
      view.interrupt(error, !delivered)
    } finally {
      run.finish()
      if (this.live) changed()
    }
  }

  begin() {
    const turn = this.requests.begin(reply => {
      this.conversation = reply.chat
      if (reply.forgetPage) this.approval.forget(reply.forgetPage)
      if (reply.plan?.chatRevoked) this.approval.forgetChat()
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
