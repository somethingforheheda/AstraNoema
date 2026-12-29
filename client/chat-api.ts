import { isPDFCitation } from './pdf-evidence'
import { columnLanes } from './page-context'
import { isRecord as record } from './values'
import { S } from '../public/state.js'
import { ai } from './net'
import { stream } from './ai-config'
import { clean } from './widgets'
import { chatOwner, type ChatHistory } from './chat-session'
import type { ChatActivity, ChatColumn, ChatOperation, ChatPlan, ChatReply, ChatTransport, ReplyDetails } from './chat-requests'


function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function optionalText(value: unknown) {
  return value === undefined || typeof value === 'string'
}
function index(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function optionalList(value: unknown, valid: (entry: unknown) => boolean) {
  return value === undefined || Array.isArray(value) && value.every(valid)
}
export function chatColumn(value: unknown): value is ChatColumn {
  return record(value) && typeof value.name === 'string' && typeof value.type === 'string' &&
    optionalText(value.id) && optionalText(value.formula) &&
    optionalList(value.options, item => typeof item === 'string' || record(item) && typeof item.name === 'string')
}

function operation(value: unknown): value is ChatOperation {
  if (!record(value) || typeof value.tool !== 'string' || !value.tool || !record(value.arguments)) return false
  const args = value.arguments
  if (value.tool === 'append_markdown' && typeof args.markdown !== 'string') return false
  if (['reorder_blocks', 'edit_blocks'].includes(value.tool) && !strings(args.block_ids)) return false
  // Column layouts are ordered lanes of block IDs.
  if (value.tool === 'create_database' && !optionalList(args.columns, chatColumn)) return false
  if (value.tool === 'format_page' && (
    !optionalList(args.columns, group => columnLanes(group) !== null) ||
    !optionalList(args.blocks, block => record(block) && typeof block.block_id === 'string')
  )) return false
  return [value.target, value.record, value.database].every(id => id == null || typeof id === 'string') &&
    [value.block, args.page_id, args.database_id, args.title, args.name, args.markdown].every(optionalText) &&
    [value.matches, value.replaced].every(n => n === undefined || index(n)) &&
    [value.blocks, value.selection, args.block_ids, args.hidden].every(ids => ids === undefined || strings(ids)) &&
    [value.column, args.column].every(col => col === undefined || chatColumn(col)) &&
    optionalList(value.columns, chatColumn) &&
    (value.view === undefined || record(value.view) && optionalText(value.view.name)) &&
    (args.properties === undefined || record(args.properties)) &&
    optionalList(args.cells, cell => record(cell) && index(cell.row) && index(cell.column) && typeof cell.text === 'string') &&
    optionalList(args.append_rows, strings) &&
    optionalList(args.filters, f => record(f) && typeof f.property === 'string' &&
      typeof f.op === 'string' && optionalText(f.value)) &&
    optionalList(args.sorts, s => record(s) && typeof s.property === 'string' &&
      (s.desc === undefined || typeof s.desc === 'boolean'))
}

function activity(value: unknown): value is ChatActivity {
  return record(value) && (value.kind == null || typeof value.kind === 'string') &&
    (value.index == null || Number.isInteger(value.index)) && (value.draft == null || operation(value.draft)) &&
    (value.pages == null || strings(value.pages)) && (value.dbs == null || strings(value.dbs)) &&
    optionalList(value.items, item => record(item) && typeof item.name === 'string' && typeof item.status === 'string')
}

function audience(value: unknown) {
  return value === 'private' || value === 'shared' || value === 'public'
}

function plan(value: unknown): value is ChatPlan {
  if (!record(value) || typeof value.id !== 'string' || !value.id ||
      !Array.isArray(value.operations) || !value.operations.every(operation)) return false
  if (value.independent) {
    const seen = new Set<string>()
    for (const op of value.operations) {
      if (op.tool !== 'create_record' || !op.record || seen.has(op.record)) return false
      seen.add(op.record)
    }
  }
  const { targets, status, reviewReason, rememberPage, approval } = value
  return (targets == null || (Array.isArray(targets) && targets.every(t => record(t) &&
    typeof t.id === 'string' && (t.new === undefined || typeof t.new === 'boolean')))) &&
    (status == null || typeof status === 'string') &&
    (reviewReason == null || typeof reviewReason === 'string') &&
    (rememberPage == null || typeof rememberPage === 'string') &&
    (value.chatTarget == null || typeof value.chatTarget === 'string') &&
    (value.audience == null || audience(value.audience)) &&
    (approval == null || (typeof approval === 'string' && ['ask', 'readonly', 'review', 'page'].includes(approval))) &&
    [value.revision, value.expires, value.undoUntil].every(n => n == null || Number.isSafeInteger(n)) &&
    [value.independent, value.automatic, value.usedPageConsent, value.usedChatConsent, value.chatRevoked]
      .every(flag => flag == null || typeof flag === 'boolean')
}

function details(value: Record<string, unknown>): value is Record<string, unknown> & ReplyDetails {
  const { sources, citations, readonly, transientReadOnly, agent, skippedRecords, mode } = value
  return (sources == null || strings(sources)) &&
    (value.pdfCitations == null || (Array.isArray(value.pdfCitations) && value.pdfCitations.length <= 32 && value.pdfCitations.every(isPDFCitation))) &&
    (citations == null || (Array.isArray(citations) && citations.every(hit =>
      record(hit) && typeof hit.page === 'string' && Number.isSafeInteger(hit.number) &&
      (hit.block == null || typeof hit.block === 'string')))) &&
    (value.activity == null || (Array.isArray(value.activity) && value.activity.every(activity))) &&
    (agent == null || typeof agent === 'string') && (mode == null || typeof mode === 'string') &&
    (skippedRecords == null || Number.isSafeInteger(skippedRecords)) &&
    [readonly, transientReadOnly, value.historyCompacted, value.historyRestricted]
      .every(flag => flag == null || typeof flag === 'boolean') &&
    (value.plan == null || plan(value.plan))
}

function isReply(value: unknown): value is ChatReply {
  return record(value) && typeof value.chat === 'string' && !!value.chat && typeof value.answer === 'string' &&
    (value.forgetPage == null || typeof value.forgetPage === 'string') && details(value)
}

function isHistory(value: unknown): value is ChatHistory {
  if (!record(value) || !Array.isArray(value.messages)) return false
  if (value.chatGrant != null && typeof value.chatGrant !== 'string') return false
  const consent = value.pageConsent
  if (consent != null && (!record(consent) || !Object.values(consent).every(audience))) return false
  return value.messages.every(message => record(message) &&
    (message.role === 'user' || message.role === 'assistant') && typeof message.text === 'string' && details(message))
}

export async function loadChat(id: string, signal: AbortSignal) {
  const history = await ai<unknown>('chat', { id }, signal)
  if (!isHistory(history)) throw Error('对话记录不完整，请重新打开')
  return history
}

// Decode both the normal stream and the recovery receipt at the same boundary.
// An interrupted response never supplies a usable plan or page permission.
export const chatTransport: ChatTransport = {
  flush: clean,
  async stream(request, signal, paint, step, identify) {
    const result: unknown = await stream(request, signal, paint, (label, event) => {
      if (typeof label !== 'string' || (event != null && !activity(event))) throw Error('无法读取本次进度')
      step(label, event)
    }, identify)
    if (!isReply(result)) throw Error('本次响应中断，未收到完整结果')
    return result
  },
  async receipt(runId, signal) {
    const result = await ai<unknown>('review-result', { runId }, signal)
    if (!record(result) || typeof result.applied !== 'boolean') throw Error('无法读取写入结果')
    if (!result.applied || result.response == null) return { applied: result.applied }
    if (!isReply(result.response)) throw Error('写入回执不完整')
    return { applied: true, response: result.response }
  },
}

export async function refreshAfter(revision?: number) {
  const team = S.team, owner = chatOwner()
  await team.refresh()
  if (!owner.current()) return false
  // A WebSocket refresh may still have been reading the revision from before this write.
  if (revision && S.rev < revision && !S.disconnected) await team.refresh()
  return owner.current() && !S.disconnected && !(revision && S.rev < revision)
}
