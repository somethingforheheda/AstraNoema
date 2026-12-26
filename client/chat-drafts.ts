import type { Selection } from './inline'
import type { BlockPick, ScopeChoice, QuickTask } from './page-context'
import type { attachFiles } from './attachments'
import type { promptField } from './composer'

export type PromptParts = ReturnType<ReturnType<typeof promptField>['snapshot']>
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
  model?: { provider: string; model: string; reasoningEffort?: string }
  readonly: boolean
}

// Keep raw File handles in the originating tab. No keys, consent, approvals,
// serialized editor nodes or attachment data belong in browser storage.
export function draftKey(workspace: string | undefined, user: string, id: string) {
  return JSON.stringify([workspace, user, id])
}

export class ChatDrafts {
  private drafts = new Map<string, { value: ChatDraft; size: number }>()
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

  // Keep the incoming draft in the same budget while the outgoing blank
  // conversation parks its own input. A cancelled restore can try again.
  reserve(key: string, incoming: string) {
    const pending = this.drafts.get(incoming)
    if (pending) return pending.value
    const saved = this.drafts.get(key)
    if (!saved) return
    this.drafts.delete(key)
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

  put(key: string, value: ChatDraft) {
    this.take(key)
    const { files, ...metadata } = value
    const size = JSON.stringify(metadata).length * 2 + files.reduce(
      (n, item) => n + item.file.size + (item.text?.length || 0) * 2, 0,
    )
    if (size > this.maxBytes) return false
    while (this.drafts.size && (this.drafts.size >= this.limit || this.total + size > this.maxBytes)) {
      this.take(this.drafts.keys().next().value!)
    }
    this.drafts.set(key, { value, size })
    this.total += size
    return true
  }

  clear() {
    this.drafts.clear()
    this.total = 0
  }
}
