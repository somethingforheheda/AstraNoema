import { S, title } from '../public/state.js'
import { div, h, icon, btn, toast, fail, grow, confirmAction } from '../public/ui.js'
import { plain } from '../public/rich.js'
import { blockAction, tools as actionNames, mergePlanState, readPlanState, subscribePlan, type Stage, type Draft } from './draft'
import { paneLive } from './panels'
import { quiet, flex, sub, row, badge, check } from './widgets'
import { explainAction } from './chat-plan-details'
import { planActions } from './chat-plan-actions'
import type { ChatPlan } from './chat-requests'

export function planNode(
  plan: ChatPlan,
  stage: Stage,
  draft: Draft = { operations: plan.operations },
  pane: HTMLElement,
  remember: (pid: string, audience: string) => void,
  readonly: () => boolean,
  conversation: { current(): string; history(): string; signal: AbortSignal; remember(revision: string): void; track(id: string): () => void },
) {
  mergePlanState(plan)
  draft.operations = plan.operations
  draft.plan = plan
  draft.status = plan.status || '等待确认'
  const status = h('strong', '', '等待确认')
  const count = badge(plan.operations.length + ' 项修改')
  const el = div('bl-plan', row(status, grow(), count))
  if (plan.id) el.dataset.planId = plan.id
  const selection = new Set<string>()
  const choices = new Map<string, HTMLElement>()
  draft.control = el
  if (plan.independent && !plan.status) draft.selected = selection
  const actions = planActions(plan, () => paneLive(pane) && el.isConnected, readonly, conversation)
  const { append, shared, isLive, liveAppendLine } = actions
  const openPreview = quiet('查看预览', () => { if (isLive()) stage.show(draft, true) }, 'eye')
  const issue = sub()
  issue.setAttribute('role', 'status')
  issue.hidden = true
  el.tabIndex = -1
  el.append(openPreview)
  const manualReason = div('bl-manual-reason', icon('info', 15), plan.reviewReason)
  if (plan.reviewReason) el.append(manualReason)
  if (plan.automatic)
    el.append(
      sub(plan.usedChatConsent ? '已按本次对话授权写入' :
        plan.usedPageConsent ? '已按本次对话的本页授权写入' : '为我审核 · 个人私有内容，已自动新增'),
    )
  if (!plan.status && (plan.expires ?? 0) <= Date.now()) plan.status = '计划已过期'
  const planBtn = (txt: string, run: () => unknown, cls: string, ic?: string) =>
    btn(
      ic || null,
      txt,
      async () => {
        if (!isLive()) return
        try {
          await run()
        } catch (err) {
          if (isLive()) {
            el.dispatchEvent(new Event('bl:plan-access'))
            fail(err)
          }
        } finally {
          if (isLive()) syncState()
        }
      },
      cls,
    )
  for (const op of plan.operations) {
    const target = op.arguments.page_id
    const summary = [
      target && S.doc.pages[target] ? title(S.doc.pages[target]) : '',
      op.arguments.title ||
        op.arguments.name ||
        op.arguments.column?.name ||
        (op.matches ? op.matches + ' 处' : ''),
    ]
      .filter(Boolean)
      .join(' · ')
    const details = h(
      'details',
      { open: plan.operations.length <= 2 && !plan.status },
      h(
        'summary',
        '',
        op.tool === 'edit_blocks' ? blockAction(op) : actionNames[op.tool] || op.tool,
        ' ',
        summary,
      ),
      explainAction(op, plan.operations),
    )
    const id = op.record
    if (plan.independent && !plan.status && id) {
      selection.add(id)
      const tick = check('', true, (on: boolean) => {
        if (readPlanState(plan.id)?.busy || plan.status) return
        if (on) selection.add(id)
        else selection.delete(id)
        stage.update(draft)
        count.textContent = '已选 ' + selection.size + ' / ' + plan.operations.length
        syncState()
      })
      tick.querySelector('input')?.setAttribute('aria-label', '选择 ' + summary)
      const line = row(tick, flex(details))
      choices.set(id, line)
      el.append(line)
    } else el.append(details)
  }
  const permission = div('bl-manual-reason bl-audience-note', icon('info', 15),
    plan.audience === 'public' ? '此页有公开链接，访问者可能看到写入的内容。' : '此页已共享，其他成员可能看到写入的内容。')
  if (shared && plan.status === '已执行') el.append(permission)
  const result = div('bl-actions'),
    hint = sub('写入前将再次核对权限与原文版本。计划 30 分钟后失效。')
  let renderedStatus = ''
  let undoBtn: HTMLButtonElement | null = null
  let preparingRemove = false
  let confirm: HTMLButtonElement | null = null
  let once: HTMLButtonElement | null = null
  let discardBtn: HTMLButtonElement | null = null

  function syncState() {
    const rec = readPlanState(plan.id)
    const busy = !!rec?.busy
    if (confirm) {
      const disabled =
        busy ||
        !!plan.status ||
        !!(plan.independent && !selection.size)
      confirm.disabled = disabled
      if (once) once.disabled = disabled
    }
    if (discardBtn) discardBtn.disabled = busy || !!plan.status
    for (const node of choices.values()) {
      const box = node.querySelector<HTMLInputElement>('input[type="checkbox"]')
      if (box) box.disabled = busy || !!plan.status
    }
    if (undoBtn) undoBtn.disabled = busy || preparingRemove || plan.status !== '已执行'
    if (rec?.issue && plan.status === '已执行') {
      issue.textContent = rec.issue
      issue.hidden = false
    }
  }

  const finished = () => {
    delete el.dataset.pendingReview
    delete el.dataset.reviewChoice
    renderedStatus = plan.status || ''
    draft.status = plan.status
    manualReason.remove()
    hint.remove()
    el.querySelectorAll('details').forEach((d: HTMLDetailsElement) => (d.open = false))
    if (plan.status !== '已执行') permission.remove()
    el.querySelector('.bl-readonly-info')?.remove()
    result.replaceChildren()
    confirm = once = discardBtn = undoBtn = null
    if (plan.status === '已执行' && plan.independent && choices.size) {
      const kept = new Set(plan.operations.map(op => op.record))
      count.textContent = kept.size + ' 项修改'
      for (const [key, node] of choices) {
        if (!kept.has(key)) node.remove()
        else node.querySelector('label')?.remove()
      }
    }
    status.textContent = plan.status || ''
    el.dispatchEvent(new Event('bl:result'))
    el.classList.toggle('bl-plan-done', plan.status === '已执行')
    if (plan.status === '已放弃' || plan.status === '已撤销') stage.cancel(draft)
    else stage.update(draft)
    openPreview.hidden = plan.status === '已放弃' || plan.status === '已撤销'
    if (plan.status === '已执行') {
      if (append) {
        openPreview.querySelector('span.truncate')?.replaceChildren('定位新增内容')
        openPreview.setAttribute('aria-label', '定位新增内容')
      }
      for (const item of plan.targets || []) {
        const page = S.doc.pages[item.id]
        if (page && !page.trash) result.append(quiet(title(page), () => stage.visit(page), 'page'))
      }
      const canOfferRemove = !!liveAppendLine()
      if (plan.undoUntil && (plan.undoUntil > Date.now() || canOfferRemove)) {
        const rollback = async (revision?: number) => {
          issue.hidden = true
          const notice = await actions.rollback(revision)
          if (notice && isLive()) toast(notice)
        }
        const remove = async () => {
          if (preparingRemove || readPlanState(plan.id)?.busy || plan.status !== '已执行') return
          preparingRemove = true
          issue.hidden = true
          syncState()
          let currentLine
          try {
            currentLine = await actions.removal()
          } catch (error) {
            if (!isLive()) return
            issue.textContent = error instanceof Error && error.message || '请等待更改保存完毕'
            issue.hidden = false
            return
          } finally {
            preparingRemove = false
            if (isLive()) syncState()
          }
          if (!currentLine || !isLive() || plan.status !== '已执行') return
          const { revision } = currentLine
          // After the short undo period this is a fresh, explicitly confirmed edit.
          confirmAction(
            '移除当时追加的这一行？',
            div(
              '',
              sub('只移除「' + title(currentLine.page) + '」中未被改动的原句。其他内容都会保留。'),
              div('bl-saved-line', plain(currentLine.block.html)),
            ),
            () => rollback(revision),
            '移除这一行',
            true,
          )
        }
        undoBtn = planBtn(
          plan.undoUntil > Date.now() ? '撤销修改' : '移除追加的一行',
          () => {
            if (readPlanState(plan.id)?.busy || preparingRemove || plan.status !== '已执行') return
            if ((plan.undoUntil ?? 0) <= Date.now()) return remove()
            if (append) return rollback()
            confirmAction(
              '撤销这次代理修改？',
              '只撤销本次计划。新增的页面会移入回收站。如有后续改动，将保留最新内容。',
              () => rollback(),
              '撤销',
            )
          },
          'btn small',
          'undo',
        )
        result.append(undoBtn)
      }
    }
    el.append(result, issue)
    syncState()
  }

  subscribePlan(
    plan.id,
    () => {
      if (!isLive()) return
      const prevStatus = renderedStatus
      const rec = readPlanState(plan.id)
      mergePlanState(plan)
      draft.operations = plan.operations
      if (plan.status === '已执行' && plan.independent) draft.selected = undefined
      if (plan.status && plan.status !== prevStatus) {
        if (plan.status === '已执行') {
          const audience = rec?.audience || plan.audience
          if (rec?.rememberPage && audience) remember(rec.rememberPage, audience)
          if (rec?.chatGrant && rec.grantChatId === conversation.history()) conversation.remember(rec.chatGrant)
          stage.settle(draft)
        }
        finished()
      } else {
        syncState()
      }
    },
    pane,
  )

  if (plan.status) {
    finished()
    return el
  }
  const eligible = !!plan.chatTarget && plan.approval === 'review'
  const pageOnly = !!(plan.rememberPage && plan.approval !== 'page' && plan.approval !== 'review')
  const ordinaryHint = hint.textContent
  let chat = ''
  if (pageOnly) hint.textContent = '记住后，本次对话可继续在此页追加和编辑文字。可在输入框的盾牌菜单关闭。'
  const approve = async (remember: boolean) => {
    const saveChat = (remember && chat) || undefined
    const untrack = saveChat ? conversation.track(plan.id) : undefined
    try {
      const notice = await actions.approve(selection, remember && pageOnly,
        () => !saveChat || conversation.current() === saveChat, saveChat)
      if (notice && isLive()) toast(notice)
    } finally {
      untrack?.()
    }
  }
  const confirmBtn = planBtn(
    pageOnly ? '确认并记住本页' : '确认执行',
    () => approve(!!chat || pageOnly),
    'btn primary',
    'check',
  )
  confirm = confirmBtn
  once = eligible || pageOnly ? planBtn('仅本次', () => approve(false), 'btn small') : null
  if (eligible) {
    // A pending card may outlive a change to the shield menu or another
    // card's confirmation. The displayed action must match the live policy.
    const updateChoice = () => {
      chat = conversation.current()
      const label = chat ? '确认并授权本次对话' : '确认执行'
      confirmBtn.setAttribute('aria-label', label)
      confirmBtn.querySelector('.truncate')?.replaceChildren(label)
      if (once) once.hidden = !chat
      hint.textContent = chat
        ? '确认后，本对话可在你明确选中的页面新增子页、追加和编辑文字，含公开页。可在盾牌菜单关闭。'
        : ordinaryHint
    }
    el.dataset.reviewChoice = ''
    el.addEventListener('bl:approval', updateChoice)
    updateChoice()
  }
  const refreshAccess = () => el.classList.toggle('bl-plan-readonly', readonly())
  el.dataset.pendingReview = ''
  refreshAccess()
  el.addEventListener('bl:plan-access', refreshAccess)
  confirmBtn.classList.add('bl-plan-write')
  once?.classList.add('bl-plan-write')
  const discardControl = planBtn('放弃', actions.discard, 'btn small')
  discardBtn = discardControl
  syncState()
  result.append(confirmBtn)
  if (once) result.append(once)
  result.append(discardControl)
  el.append(hint, div('bl-readonly-info bl-sub', '当前为只读模式'))
  if (shared) el.append(permission)
  el.append(result)
  return el
}
