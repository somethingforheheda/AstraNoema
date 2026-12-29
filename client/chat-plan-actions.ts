import { S, title, change, viewOwner } from '../public/state.js'
import { toast, confirmAction } from '../public/ui.js'
import { parseMarkdown, plain } from '../public/rich.js'
import { ai, checkAiWrite, Issue, type Page } from './net'
import { clean } from './widgets'
import { availableSource } from './ai-sources'
import { appendTarget } from './append-preview'
import { beginPlanAction, failPlanAction, finishPlanAction, mergePlanState, type Draft, type Stage } from './draft'
import { loadChat, refreshAfter } from './chat-api'
import { chatOwner } from './chat-session'
import { SourceChanged, type ChatPlan } from './chat-requests'

// One action lease per workspace, user and plan. A detached card cannot
// issue a write, but another open card can still consume a verified receipt.
export function planActions(
  plan: ChatPlan, mounted: () => boolean, readOnly: () => boolean,
  conversation?: { history(): string; signal: AbortSignal },
) {
  const owner = chatOwner(), team = S.team
  const isLive = () => owner.current() && mounted()
  const append = appendTarget(plan.operations)
  const shared = plan.audience === 'public' || plan.audience === 'shared'

  // A 409 can mean a real content conflict or a decision from another tab.
  // Only a matching receipt from this conversation may settle the card.
  async function reconcileDecision(error: unknown, pending: () => boolean) {
    if (!conversation || !(error instanceof Issue) || error.status !== 409 || !pending() || !isLive()) return false
    const id = conversation.history(), access = team.access
    if (!id) return false
    const history = await loadChat(id, conversation.signal).catch(() => undefined)
    if (!pending() || !isLive() || team.access !== access || conversation.history() !== id) return false
    const fresh = history?.messages.find(entry => entry.plan?.id === plan.id)?.plan
    if (!fresh?.status || fresh.status === plan.status ||
        !['已执行', '已放弃', '已撤销', '计划已过期'].includes(fresh.status)) return false
    finishPlanAction(plan.id, {
      status: fresh.status, undoUntil: fresh.undoUntil ?? 0,
      selected: fresh.independent ? fresh.operations.flatMap(op => op.record ? [op.record] : []) : undefined,
    })
    return true
  }

  const liveAppendLine = () => {
    if (!append || plan.operations.length !== 1) return null
    const op = plan.operations[0]
    const md = op.arguments?.markdown
    if ((op.blocks && op.blocks.length !== 1) || typeof md !== 'string' || !md || md.length > 2000 || /[\r\n]/.test(md)) return null
    const page = S.doc.pages[append]
    if (!page || page.trash || page.locked || page.db || page.database) return null
    if (!S.team.canEdit(page) || !availableSource(page)) return null
    const idx = page.blocks.findIndex(
      block => block.id === op.block && block.type === 'text' && !block.depth,
    )
    if (idx < 0) return null
    const block = page.blocks[idx]
    const expected = parseMarkdown(md)
    if (expected.length !== 1 || expected[0].type !== 'text' || plain(block.html) !== plain(expected[0].html))
      return null
    if (idx + 1 < page.blocks.length && page.blocks[idx + 1].depth) return null
    return { page, block }
  }

  async function removal() {
    await clean()
    if (!isLive() || plan.status !== '已执行') return
    const line = liveAppendLine()
    const revision: number | undefined = team.versions?.pages[append]
    if (line && revision) return { ...line, revision }
    const page = S.doc.pages[append]
    throw Error(availableSource(page) && team.canEdit(page)
      ? '新增的这一行已有改动或已移除，已保留当前内容'
      : '撤销已过期，请在原页面核对')
  }

  async function approve(selected: Set<string>, saveConsent: boolean, stillCurrent: () => boolean, rememberChat?: string) {
    if (!isLive() || plan.status) return
    if (readOnly()) {
      if (plan.targets?.some(t => !t.new && S.doc.pages[t.id]?.locked)) throw Error('目标页面已锁定，请先解锁')
      throw Error('当前无法写入，请检查目标页面权限和审批方式')
    }
    if (Date.now() >= (plan.expires ?? 0)) {
      finishPlanAction(plan.id, { status: '计划已过期', undoUntil: 0 })
      return
    }
    if (plan.independent && !selected.size) throw Error('请选择至少一条要写入的记录')
    if (!stillCurrent()) throw Error('审批方式已变化，请重新核对计划')
    const pending = beginPlanAction(plan.id, 'approve')
    if (!pending) return
    const picked = plan.independent ? [...selected] : undefined
    const access = team.access
    try {
      await clean()
      if (!pending()) return
      if (!isLive() || plan.status) return failPlanAction(plan.id)
      if (team.access !== access || readOnly() || !stillCurrent()) throw Error('权限已变化，请重新核对计划')
      if (Date.now() >= (plan.expires ?? 0)) return finishPlanAction(plan.id, { status: '计划已过期', undoUntil: 0 })
      const ack = await ai<{ rev: number; undoUntil: number; rememberPage?: string; chatGrant?: string }>('approve', {
        id: plan.id,
        shared,
        rememberChat,
        rememberPage: saveConsent && !!plan.rememberPage && plan.approval !== 'page',
        selected: picked,
      })
      if (!pending()) return
      const synced = await refreshAfter(ack.rev).catch(() => false)
      if (!pending()) return
      finishPlanAction(plan.id, {
        status: '已执行',
        undoUntil: ack.undoUntil,
        rememberPage: saveConsent && ack.rememberPage === plan.rememberPage ? ack.rememberPage : undefined,
        chatGrant: rememberChat && ack.chatGrant === plan.id ? ack.chatGrant : undefined,
        grantChatId: rememberChat,
        audience: plan.audience,
        selected: picked,
      })
      if (isLive() && plan.status === '已执行')
        return synced ? '已写入笔记，可在这条对话中撤销' : '服务器已写入，等待页面重新同步'
    } catch (err) {
      if (await reconcileDecision(err, pending) || !pending()) return
      failPlanAction(plan.id)
      throw err
    }
  }

  const rollback = async (revision?: number) => {
    if (!isLive() || plan.status !== '已执行') return
    const pending = beginPlanAction(plan.id, 'undo')
    if (!pending) return
    const access = team.access
    try {
      await clean()
      if (!pending()) return
      if (!isLive() || plan.status !== '已执行') return failPlanAction(plan.id)
      if (team.access !== access) return failPlanAction(plan.id, '权限已变化，请重新核对计划')
      if (revision !== undefined && (!liveAppendLine() || team.versions.pages[append] !== revision))
        return failPlanAction(plan.id, '页面已变化，请重新核对这一行')
      const receipt =
        revision === undefined
          ? await ai<{ rev: number }>('undo', { id: plan.id })
          : await ai<{ rev: number }>('remove-saved-line', {
              id: plan.id,
              page: append,
              block: plan.operations[0].block,
              revision,
              confirmed: true,
            })
      if (!pending()) return
      const synced = await refreshAfter(receipt.rev).catch(() => false)
      if (!pending()) return
      finishPlanAction(plan.id, { status: '已撤销', undoUntil: 0 })
      if (isLive()) return synced ? '已撤销代理的修改' : '服务器已撤销，等待页面重新同步'
    } catch (error) {
      if (!await reconcileDecision(error, pending) && pending())
        failPlanAction(plan.id, error instanceof Error && error.message || '撤销未完成，请重试')
    }
  }

  async function discard() {
    if (!isLive() || plan.status) return
    const pending = beginPlanAction(plan.id, 'discard')
    if (!pending) return
    try {
      await ai('discard', { id: plan.id })
      if (pending()) finishPlanAction(plan.id, { status: '已放弃', undoUntil: 0 })
    } catch (err) {
      if (await reconcileDecision(err, pending) || !pending()) return
      failPlanAction(plan.id)
      throw err
    }
  }

  return { isLive, shared, append, liveAppendLine, removal, approve, rollback, discard }
}

// A reply can be inserted later, and may outlive its original page. Resolve
// the current page after every asynchronous save and permission check.
export function canAppend(page?: Page) {
  return !!page && availableSource(page) && !page.database && !page.locked && S.team.canEdit(page)
}

export function appendAnswer(page: Page, text: string, mounted: () => boolean) {
  const owner = viewOwner()
  const current = () => owner() && mounted()
  if (!current()) return
  if (!canAppend(page)) return toast('此页不可编辑')
  const id = page.id
  confirmAction(
    '插入「' + title(page) + '」？',
    '将在该页面末尾增加回复内容。能查看这页的人也能看到回复。',
    async () => {
      if (!current()) return
      await clean()
      if (!current()) return
      if (!canAppend(S.doc.pages[id])) return toast('此页不可编辑')
      await checkAiWrite(id)
      if (!current()) return
      const target = S.doc.pages[id]
      if (!canAppend(target)) return toast('此页不可编辑')
      const blocks = parseMarkdown(text)
      if (!blocks.length) return toast('生成结果为空')
      change('插入 AI 回复', () => target.blocks.push(...blocks), true, target)
    },
    '插入',
  )
}

// A history read can already have consumed a later status. Merge before
// deciding whether this preview needs a notebook refresh or cancellation.
export async function settlePlan(plan: ChatPlan | null | undefined, draft: Draft, stage: Stage,
  current: () => boolean, readable: () => boolean) {
  if (plan) {
    mergePlanState(plan)
    draft.operations = plan.operations
    draft.plan = plan
    draft.status = plan.status || '等待确认'
  }
  if (plan?.status === '已执行') {
    stage.update(draft)
    const synced = await refreshAfter(plan.revision).catch(() => false)
    if (!current()) return
    if (!readable()) throw new SourceChanged()
    stage.settle(draft)
    return synced ? '已写入笔记，可在这条对话中撤销' : '服务器已写入，等待页面重新同步'
  }
  if (!plan || plan.status === '已放弃' || plan.status === '已撤销') stage.cancel(draft)
}
