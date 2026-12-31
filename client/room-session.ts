/** A room keeps accepting posts while a model is answering a different one. */
import { S } from '../public/state.js'
import { uid } from '../public/model.js'
import { aiFailure, cfg, stream } from './ai-config'
import type { RoomBot, RoomSummary } from './ai-settings-state'
import { chatOwner } from './chat-session'
import { ai, Issue } from './net'
import { isRecord } from './values'

export type Quote = { key: string; name: string; text: string; bot?: string }
export type Message = Quote & {
  at: number
  user?: string
  nonce?: string
  target?: string
  avatar?: string
  summary?: boolean
  turn?: number
  source?: string
  quote?: Quote
}
export type History = { messages: Message[]; before?: number }
export type Bot = RoomBot & { id: string }
export type Room = History &
  RoomSummary & {
    revision: number
    leader: string
    members: string[]
    shared: boolean
    bots: Bot[]
    people: { id: string; name: string; pending: boolean }[]
  }
export type Speech = {
  bot: string
  name: string
  avatar?: string
  source: string
  token: string
  summary: boolean
  turn: number
  text?: string
}
type Change = (Room | { unchanged: true } | (History & { delta: true; edited: number })) & { typing?: Speech }
type Delivery = History & {
  id: string
  edited: number
  intervening?: History
  attempts: number
  answered: boolean
}
export type Intent = { text: string; quote?: Quote; target: string; turns: number; summarize: boolean }
export type Outgoing = {
  intent: Intent
  line: Message
  nonce: string
  version: number
  state: 'posting' | 'waiting' | 'answering' | 'stopped' | 'failed'
  error?: string
  committed?: boolean
  answered?: boolean
  cancelled?: boolean
  outdated?: boolean
  controller?: AbortController
}
type ChangeKind = 'messages' | 'typing' | 'state'
const sessions = new Map<string, RoomSession>()
const seen = new Map<string, number>()

export type Preview = { stamp: number; name: string; user?: string; text: string }

// The list never persists group content. A new login starts with a fresh
// read position, and opening an invitation does not expose a past draft.
export function inboxLine(room: RoomSummary, preview?: Preview) {
  const key = chatOwner().key(room.id)
  const current = sessions.get(key)
  const session = current?.live() ? current : undefined
  const mine = preview?.user === S.team.info.user.id
  const last = seen.get(key)
  if (last === undefined) seen.set(key, room.edited)
  const unread = preview && !mine && last !== undefined && preview.stamp > last
  let prefix = ''
  if (session?.draft) prefix = '草稿'
  else if (session?.busy) prefix = '正在回复'
  else if (session?.outgoing.size) {
    const jobs = [...session.outgoing.values()]
    prefix = jobs.some(job => job.state === 'failed') ? '发送或回复失败' : '已停止'
  }
  const text =
    session?.draft ||
    (preview
      ? (mine ? '我' : preview.name) + '：' + preview.text
      : room.role === 'member'
        ? '群主 ' + room.host
        : '发起讨论')
  return { prefix, text, unread }
}

function historyPacket(value: unknown): value is History & Record<string, unknown> {
  return (
    isRecord(value) &&
    Array.isArray(value.messages) &&
    value.messages.every(
      m =>
        isRecord(m) &&
        typeof m.key === 'string' &&
        typeof m.name === 'string' &&
        typeof m.text === 'string' &&
        typeof m.at === 'number',
    )
  )
}

function speech(value: unknown): value is Speech {
  return (
    isRecord(value) &&
    typeof value.bot === 'string' &&
    typeof value.source === 'string' &&
    typeof value.name === 'string' &&
    typeof value.token === 'string' &&
    typeof value.turn === 'number' &&
    typeof value.summary === 'boolean'
  )
}

export function clearRoomSessions() {
  seen.clear()
  for (const s of sessions.values()) s.close()
}
if (typeof window !== 'undefined') {
  window.addEventListener('bl:end', clearRoomSessions)
  document.addEventListener('bl:clear-chat-drafts', clearRoomSessions)
  document.addEventListener('bl:rooms-off', clearRoomSessions)
}

export function roomSession(room: Room) {
  const owner = chatOwner()
  const key = owner.key(room.id)
  for (const s of sessions.values()) if (!s.live()) s.close()
  const previous = sessions.get(key)
  if (previous && previous.room.revision === room.revision) {
    if (room.edited > previous.room.edited) previous.room = room
    return previous
  }
  const session = new RoomSession(room, owner, key)
  if (previous) {
    session.draft = previous.draft
    if (previous.options?.target === 'human' && previous.draft)
      session.options = {
        target: 'human',
        turns: '1',
        summarize: false,
        typed: false,
        quoted: false,
        manual: true,
      }
    // Membership changed while a write was in flight. Never replay it to a
    // changed audience. Keep unacknowledged text available for manual review.
    for (const job of previous.outgoing.values()) {
      if (job.committed || room.messages.some(m => m.nonce === job.nonce && m.user === job.line.user)) continue
      session.outgoing.set(job.nonce, {
        intent: job.intent,
        nonce: job.nonce,
        version: job.version,
        line: { ...job.line, quote: undefined },
        state: 'failed',
        outdated: true,
        error: '群设置已变更，请核对后重新发送',
      })
    }
    previous.close()
  }
  sessions.set(key, session)
  // Only keep unsent text and active deliveries in this login's memory.
  for (const s of sessions.values()) {
    if (sessions.size <= 16) break
    if (s !== session && !s.changed && !s.busy) s.close()
  }
  return session
}

export class RoomSession {
  readonly outgoing = new Map<string, Outgoing>()
  private readonly abort = new AbortController()
  private posts = Promise.resolve()
  private answers = Promise.resolve()
  private local?: Speech
  private remote?: Speech
  private active?: Outgoing
  changed?: (kind: ChangeKind) => void
  draft = ''
  quote?: Quote
  options?: { target: string; turns: string; summarize: boolean; typed: boolean; quoted: boolean; manual: boolean }
  notice = ''

  constructor(
    public room: Room,
    private owner: ReturnType<typeof chatOwner>,
    private key: string,
  ) {}
  live() {
    return !this.abort.signal.aborted && this.owner.current() && cfg.defaults.botRooms === true
  }
  get busy() {
    return [...this.outgoing.values()].some(job => ['posting', 'waiting', 'answering'].includes(job.state))
  }
  markRead() {
    if (!document.hidden && this.live()) seen.set(this.key, this.room.edited)
  }
  get speaking() {
    return this.local || this.remote
  }
  get replying() {
    return this.active
  }
  close() {
    this.changed = undefined
    this.abort.abort()
    this.active?.controller?.abort()
    this.outgoing.clear()
    if (sessions.get(this.key) === this) sessions.delete(this.key)
  }
  detach() {
    this.changed = undefined
    this.remote = undefined
    if (!this.outgoing.size && !this.draft && !this.quote) this.close()
  }

  // Server stamps, not response arrival order, advance the timeline. A poll
  // and a send acknowledgment may include some or all of the same entries.
  private merge(page: History, edited: number) {
    if (edited <= this.room.edited) return
    if (page.before && page.before > this.room.edited) {
      this.room.before = page.before
      this.room.messages = page.messages
    } else {
      const seen = new Set(this.room.messages.map(msg => msg.key))
      for (const msg of page.messages) if (!seen.has(msg.key)) this.room.messages.push(msg)
    }
    this.room.edited = edited
    this.changed?.('messages')
  }
  private accept(payload: unknown) {
    if (
      !historyPacket(payload) ||
      payload.id !== this.room.id ||
      typeof payload.edited !== 'number' ||
      (payload.intervening !== undefined && !historyPacket(payload.intervening))
    )
      throw Error('没有收到完整回执，请重试')
    const prior = payload.intervening
    this.merge(
      { before: prior?.before, messages: [...(prior?.messages || []), ...payload.messages] },
      payload.edited,
    )
  }
  async sync(signal: AbortSignal) {
    const since = this.room.edited
    const update = await ai<Change>(
      'room-get',
      {
        id: this.room.id,
        since,
        live: true,
        listen: true,
        typing: this.remote?.token,
      },
      signal,
    )
    if (signal.aborted || !this.live() || this.room.edited !== since) return
    const old = this.remote
    this.remote = update.typing
    if ('delta' in update) this.merge(update, update.edited)
    else if (!('unchanged' in update)) return update
    if (this.remote?.token !== old?.token) this.changed?.('typing')
  }
  async earlier(signal: AbortSignal) {
    const before = this.room.before
    if (!before) return
    const page = await ai<History>('room-get', { id: this.room.id, before }, signal)
    if (!signal.aborted && this.live() && before === this.room.before) {
      this.room.messages.unshift(...page.messages)
      this.room.before = page.before
    }
  }

  send(intent: Intent) {
    if (!this.live()) return
    const nonce = uid()
    const user = S.team.info.user
    const line = {
      nonce,
      user: user.id,
      name: user.name,
      at: Date.now(),
      key: 'pending-' + nonce,
      text: intent.text,
      quote: intent.quote,
      target: intent.target,
    }
    const job: Outgoing = { intent, nonce, line, version: this.room.edited, state: 'posting' }
    this.outgoing.set(nonce, job)
    this.submit(job)
  }
  dismiss(job: Outgoing) {
    if (this.outgoing.get(job.nonce) !== job || !['failed', 'stopped'].includes(job.state)) return
    this.outgoing.delete(job.nonce)
    this.update()
  }
  retry(job: Outgoing) {
    if (
      this.outgoing.get(job.nonce) !== job ||
      job.outdated ||
      job.answered ||
      !['failed', 'stopped'].includes(job.state)
    )
      return
    this.submit(job)
  }
  private submit(job: Outgoing) {
    job.state = 'posting'
    job.error = undefined
    job.cancelled = false
    this.notice = ''
    this.changed?.('state')
    // Preserve the order of rapid Enter presses over a slow connection. Only
    // the short text receipts are serialized here, never the AI responses.
    this.posts = this.posts.then(async () => {
      if (!this.live()) return
      const { intent, nonce } = job
      const ctrl = new AbortController()
      const stop = () => ctrl.abort()
      this.abort.signal.addEventListener('abort', stop, { once: true })
      const timer = window.setTimeout(stop, 15000)
      try {
        const saved = await ai<Delivery>(
          'room-post',
          {
            id: this.room.id,
            expected: job.version,
            nonce,
            prompt: intent.text,
            quote: intent.quote?.key,
            target: intent.target,
            turns: intent.turns,
            summarize: intent.summarize,
          },
          ctrl.signal,
        )
        if (!this.live()) return
        this.accept(saved)
        job.committed = true
        if (intent.target === 'human' || saved.answered) {
          this.outgoing.delete(nonce)
        } else if (job.cancelled) {
          job.state = 'stopped'
        } else {
          job.state = 'waiting'
          this.answers = this.answers.then(() => this.answer(job, saved.attempts + 1))
        }
      } catch (err) {
        if (!this.live()) return
        job.state = 'failed'
        job.error = ctrl.signal.aborted
          ? '发送超时'
          : err instanceof TypeError
            ? '连接中断，未确认送达'
            : aiFailure(err).message
      } finally {
        clearTimeout(timer)
        this.abort.signal.removeEventListener('abort', stop)
        this.update()
      }
    })
  }
  stop(job: Outgoing) {
    if (!this.live() || this.outgoing.get(job.nonce) !== job) return
    job.cancelled = true
    if (job.state === 'waiting') job.state = 'stopped'
    job.controller?.abort()
    this.changed?.('state')
  }
  private async answer(job: Outgoing, attempt: number) {
    if (!this.live() || job.cancelled || job.state !== 'waiting') return
    const ctrl = (job.controller = new AbortController())
    this.active = job
    job.state = 'answering'
    this.changed?.('state')
    const current = () => this.live() && !ctrl.signal.aborted && this.active === job
    try {
      const result = await stream(
        { mode: 'room', room: this.room.id, post: job.nonce, attempt },
        ctrl.signal,
        () => {},
        (_label, event) => {
          if (!current() || !event) return
          if (event.phase === 'start' && speech(event)) {
            job.state = 'answering'
            this.local = event
            this.changed?.('typing')
          } else if (event.phase === 'delta' && this.local && typeof event.delta === 'string') {
            this.local.text = (this.local.text || '') + event.delta
            this.changed?.('typing')
          } else if (event.phase === 'posted') {
            job.answered = true
            this.remote = this.local = undefined
            this.accept(event.saved)
            this.changed?.('typing')
          } else if (event.phase === 'queued') {
            job.state = 'waiting'
            this.changed?.('state')
          }
        },
      )
      if (!current()) return
      if (result.id !== this.room.id || typeof result.calls !== 'number') throw Error('回复未完成')
      this.notice = '已保存 · 本次 ' + result.calls + ' 次模型调用'
      this.outgoing.delete(job.nonce)
    } catch (err) {
      if (!this.live()) return
      const failure = aiFailure(err)
      job.state = ctrl.signal.aborted || failure.aborted ? 'stopped' : 'failed'
      job.error =
        err instanceof Issue && err.status === 409
          ? '群聊已更新，请核对消息'
          : err instanceof TypeError
            ? '连接中断，未收到完整回复'
            : failure.message
    } finally {
      if (ctrl.signal.aborted && this.live()) job.state = 'stopped'
      this.active = job.controller = this.remote = this.local = undefined
      this.update()
    }
  }
  private update() {
    if (!this.live()) return
    this.changed?.('state')
    if (!this.changed && !this.busy && !this.draft && !this.quote) this.close()
  }
}
