import type { Selection } from './inline'
import type { BlockPick, ScopeChoice, QuickTask } from './page-context'
import type { attachFiles } from './attachments'
import type { promptField } from './composer'

export type PromptParts = ReturnType<ReturnType<typeof promptField>['snapshot']>
export type ChatModel = { provider: string; model: string; reasoningEffort?: string }
export type ChatDraft = {
  parts: PromptParts
  files: ReturnType<ReturnType<typeof attachFiles>['draft']>
  ctx?: Selection
  blocks: BlockPick | null
  scope: ScopeChoice
  wholePage: string
  picks: string[]
  dbs: string[]
  search: boolean
  layoutOnly: boolean
  quickTask: QuickTask
  skill: string
  agent: string
  model?: ChatModel
  readonly: boolean
}

// Keep raw File handles in the originating tab. No keys, consent, approvals,
// serialized editor nodes or attachment data belong in browser storage.
export function draftKey(workspace: string | undefined, user: string, id: string) {
  return JSON.stringify([workspace, user, id])
}

export class ChatDrafts {
  private drafts = new Map<string, { value: ChatDraft; size: number; fallback: boolean }>()
  private total = 0
  private readonly limit: number
  private readonly maxBytes: number

  constructor(limit = 20, maxBytes = 64 * 1024 * 1024) {
    this.limit = limit
    this.maxBytes = maxBytes
  }

  has(key: string) {
    return this.drafts.has(key)
  }

  peek(key: string) {
    return this.drafts.get(key)?.value
  }

  // A fresh blank draft outranks an interrupted restore. Keep the older one
  // available for a later swap, without copying files or charging them twice.
  reserve(key: string, incoming: string) {
    const pending = this.drafts.get(incoming)
    const saved = this.drafts.get(key)
    if (!saved || (pending && saved.fallback)) return pending?.value
    this.drafts.delete(key)
    if (pending) {
      this.drafts.delete(incoming)
      this.drafts.set(key, { ...pending, fallback: true })
    }
    this.drafts.set(incoming, saved)
    return saved.value
  }

  take(key: string, expected?: ChatDraft) {
    const saved = this.drafts.get(key)
    if (!saved || (expected && expected !== saved.value)) return
    this.drafts.delete(key)
    this.total -= saved.size
    return saved.value
  }

  put(key: string, value: ChatDraft, fallback = false) {
    const { files, ...metadata } = value
    const size = JSON.stringify(metadata).length * 2 + files.reduce(
      (n, item) => n + item.file.size + (item.text?.length || 0) * 2, 0,
    )
    if (size > this.maxBytes) return false
    this.take(key)
    while (this.drafts.size && (this.drafts.size >= this.limit || this.total + size > this.maxBytes)) {
      this.take(this.drafts.keys().next().value!)
    }
    this.drafts.set(key, { value, size, fallback })
    this.total += size
    return true
  }

  clear() {
    this.drafts.clear()
    this.total = 0
  }
}

type DraftInput = Omit<ChatDraft, 'model'> & { model?: ChatModel | null }

// The old pane closes synchronously while its replacement is mounted. Reserve
// the requested blank first so that closing the old pane can park a second draft.
export class ConversationDrafts {
  private readonly store: ChatDrafts
  private readonly key: (id: string) => string
  private readonly pending: string
  private reserved?: ChatDraft
  private swapping = false

  constructor(store: ChatDrafts, key: (id: string) => string, restorePending: boolean) {
    this.store = store
    this.key = key
    this.pending = key('') + ':pending'
    if (restorePending) this.reserved = store.reserve(key(''), this.pending)
  }

  get hasBlank() {
    return this.store.has(this.key('')) || this.store.has(this.pending)
  }

  swap(id: string) {
    this.swapping = !id
  }

  peek(id: string) {
    if (id) return this.store.peek(this.key(id))
    return this.reserved && this.store.peek(this.pending) === this.reserved ? this.reserved : undefined
  }

  restore(id: string, apply: (draft: ChatDraft) => void) {
    const saved = this.peek(id)
    this.reserved = undefined
    if (saved) {
      apply(saved)
      this.store.take(id ? this.key(id) : this.pending, saved)
    }
  }

  park(id: string, input: DraftInput, defaultModel: () => ChatModel | null) {
    const { files, parts, ctx, picks, dbs, blocks, wholePage, scope } = input
    const hasInput = files.length > 0 || parts.some(part => typeof part !== 'string' || part.trim())
    const hasSource = ctx?.text || picks.length || dbs.length || blocks || wholePage || scope !== 'follow'
    if (!hasInput && (!id || !hasSource)) return true
    const profile = input.model || (hasInput ? defaultModel() : null)
    const model = profile ? {
      provider: profile.provider, model: profile.model, reasoningEffort: profile.reasoningEffort,
    } : undefined
    return this.store.put(this.key(id), { ...input, parts: structuredClone(parts), model }, this.swapping)
  }
}

export function restoreDraftParts(
  parts: PromptParts, sourceTitle: (id: string) => string | undefined, textOnly = false,
) {
  let removed = false
  const restored: PromptParts = []
  for (const part of parts) {
    if (typeof part === 'string') restored.push(part)
    else if (!textOnly) {
      const name = sourceTitle(part.id)
      if (name === undefined) {
        removed = true
        restored.push('@' + part.name)
      } else restored.push({ id: part.id, name })
    } else removed = true
  }
  return { parts: restored, removed }
}

// Browser whitespace alone is not an edit. An intervening input (even a
// subsequent deletion) or a new attachment belongs to the next turn.
export function canRestoreTurn(sent: number, edited: number, text: string, fileCount: number) {
  return sent === edited && !text.trim() && fileCount === 0
}
