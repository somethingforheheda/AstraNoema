import { S, title, editing, type NavigationOptions } from '../public/state.js'
import { h, div, icon, span, copyText, toast } from '../public/ui.js'
import { trashed } from '../public/model.js'
import { previousTrace, trace } from './trace'
import { mountConversation, replyDisplay } from './chat-view'
import { applyResult, currentSelection } from './inline'
import { appendTarget } from './append-preview'
import { appendAnswer, canAppend, settlePlan } from './chat-plan-actions'
import { pageIntent } from './page-context'
import { richAnswer } from './answer'
import { pdfReader } from './pdf-reader'
import { planNode } from './chat-plans'
import { changePane } from './panels'
import { quiet, sub, stack, row } from './widgets'
import type { Stage, Draft } from './draft'
import { SourceChanged, type PreparedRequest, type ReplyDetails } from './chat-requests'
import type { ChatInput, ChatSubmission } from './chat-input'
import type { TurnView, ChatHistory } from './chat-session'
import type { Page } from './net'

type Actions = {
  visit(page: Page, options?: NavigationOptions): void
  draw(): void
  submit(): void
  accepted(): void
}

export function chatFeed(view: { pane: HTMLElement; content: HTMLElement; readonly full: boolean },
  stage: Stage, editor: ChatInput, { visit, draw, submit, accepted }: Actions) {
  const { content: feed } = view
  const { session } = editor
  const pdfs = pdfReader(session.signal, () => session.live)
  function allowPage(id: string, audience: string) {
    if (!session.live) return
    session.approval.allow(id, audience)
    draw()
  }

  function answerNode(
    entry: ReplyDetails & { text: string }, prior: string, recent = false, draft?: Draft, history?: HTMLElement,
    origin?: PreparedRequest['origin'],
  ) {
    const body = div('bl-message', history || previousTrace(entry, visit))
    if (entry.historyCompacted)
      body.append(sub('长对话已压缩 · 保留开头、近期问答及相关内容，原记录仍可查看'))
    if (entry.historyRestricted) body.append(sub('部分历史涉及受限来源，未发送给模型'))
    if (entry.skippedRecords) body.append(sub('已跳过 ' + entry.skippedRecords + ' 条受保护记录'))
    const prose = richAnswer(entry.text)
    body.append(prose)
    if (entry.pdfCitations?.length) body.append(pdfs.links(prose, entry.pdfCitations))
    if (entry.sources?.length || entry.citations?.length) {
      const refs = div('bl-chiprow')
      const cited = new Set<string>()
      for (const hit of entry.citations || []) {
        const page = S.doc.pages[hit.page]
        if (page && !trashed(S.doc, page) && S.team.role(page) >= 1) {
          refs.append(
            quiet(
              '[' + hit.number + '] ' + title(page),
              () => {
                visit(page, { block: hit.block || undefined })
              },
              'link',
            ),
          )
          cited.add(hit.page)
        }
      }
      for (const id of entry.sources || []) {
        if (cited.has(id)) continue
        const p = S.doc.pages[id]
        if (p && !trashed(S.doc, p) && S.team.role(p) >= 1) refs.append(quiet(title(p), () => visit(p), 'page'))
      }
      if (refs.children.length) {
        const count = refs.children.length
        refs.classList.add('bl-answer-links')
        const summary = h('summary', '', icon('page', 13), span('', '参考页面 · ' + count), icon('right', 12))
        const details = h('details', { class: 'bl-refs' }, summary, refs)
        body.append(details)
      }
    }
    // A pre-upgrade reply may contain only a mockup. Attaching the original
    // page and running the request again requires an explicit user click.
    const original = entry.sources?.length === 1 ? S.doc.pages[entry.sources[0]] : undefined
    if (
      !entry.plan &&
      entry.mode === 'chat' &&
      !entry.readonly &&
      original &&
      editor.canDesign(original) &&
      pageIntent(prior).layout &&
      !/(?:所选|选中|这几块|选区|selection|selected)/i.test(prior)
    ) {
      const retryLayout = quiet(
        '在「' + title(original) + '」生成排版预览',
        () => {
          if (editor.retryLayout(original.id, prior)) submit()
        },
        'palette',
      )
      retryLayout.classList.add('bl-retry-layout', 'bl-requires-write')
      body.append(retryLayout)
    }
    if (entry.plan) {
      const plan = entry.plan
      const markdown = plan.operations[0]?.arguments.markdown
      const modeVersion = session.approval.modeVersion
      const card = planNode(plan, stage, draft, view.pane, allowPage, () => editor.planReadOnly(plan), {
        history: () => session.id,
        signal: session.signal,
        current: () => session.live && editor.policy() === 'review' && !session.approval.chatGrant ? session.id : '',
        track: id => session.approval.trackOffer(id),
        remember: revision => {
          if (!session.live) return
          if (editor.agent || editor.locked()) return
          session.approval.allowChat(revision, modeVersion)
          draw()
        },
      })
      body.append(card)
      // Status text comes from the persisted result, even if a provider anticipated a second approval.
      if (
        plan.operations.length === 1 &&
        typeof markdown === 'string' && appendTarget(plan.operations) &&
        /待(?:确认|审核|批准)|等待.{0,8}(?:确认|审核|批准)|请.{0,6}(?:同意|确认|批准)|(?:确认|批准|审核)后|pending (?:approval|review)|please (?:approve|confirm)/i.test(
          entry.text,
        )
      ) {
        const syncProse = () => {
          if (!['已执行', '已撤销'].includes(plan.status || '')) return
          entry.text = markdown
          prose.replaceChildren(...Array.from(richAnswer(entry.text).childNodes))
        }
        card.addEventListener('bl:result', syncProse)
        syncProse()
      }
    }
    const actions = div(
      'bl-actions',
      quiet('复制', () => copyText(entry.text), 'duplicate'),
    )
    if (prior) actions.append(quiet('重新提问', (button: HTMLElement, event: MouseEvent) => {
      if (button.isConnected && event.detail < 2) editor.recall(prior, origin?.parts)
    }, 'refresh'))
    const writeActions = div('bl-actions bl-requires-write')
    const canApply = () => session.live && body.isConnected && editor.policy() !== 'readonly'
    if (recent && origin?.selection) {
      const chosen = origin.selection
      const p = S.doc.pages[chosen.page]
      if (currentSelection(chosen) && S.team.canEdit(p))
        writeActions.append(
          quiet('替换选区', () => applyResult(chosen, entry.text, 'replace', undefined, canApply)),
          quiet('插入下方', () => applyResult(chosen, entry.text, 'below', undefined, canApply)),
        )
    }
    const appendTo = (page: Page) => appendAnswer(page, entry.text, canApply)
    if (view.full)
      writeActions.append(
        quiet('插入到页面', () => S.pickPage('选择要插入的页面', appendTo, canAppend), 'page'),
      )
    else {
      const id = origin ? origin.page : editing()?.id
      if (id && canAppend(S.doc.pages[id]))
        writeActions.append(quiet('插入页尾', () => appendTo(S.doc.pages[id])))
    }
    actions.append(writeActions)
    body.append(actions)
    return body
  }
  function start(submission: ChatSubmission, current: () => boolean): TurnView {
    const { turn, names } = submission
    const { request, omitted } = turn
    const { wholePage: target, pages, dbs: tables, blockIds, layoutOnly: design } = request
    const sent = () => {
      submission.detach()
      stage.close()
      feed.querySelector('.bl-hello')?.remove()
      view.pane.classList.remove('bl-start')
    }
    if (!session.id || stage.isOpen() || editor.field.offsetHeight > 60) changePane(view.pane, sent)
    else sent()
    const status = sub('正在连接模型…'), out = div('bl-text')
    status.classList.add('bl-chat-status')
    status.setAttribute('role', 'status')
    const draft: Draft = { operations: [] }
    const onLeavePage = () => stage.dismiss(draft)
    view.pane.addEventListener('bl:page-change', onLeavePage)
    const log = trace(request.agent || '', undefined, visit)
    log.root.hidden = true
    const open = quiet('查看生成中的预览', () => { if (current() && turn.readable()) stage.show(draft, true) }, 'eye')
    open.hidden = true
    const progress = stack(log.root, status, open, out)
    progress.classList.add('bl-progress')
    const bubble = div('bl-bubble', request.prompt)
    if (request.textSelection && turn.origin.selection) {
      const excerpt = turn.origin.selection.text.trim().replace(/\s+/g, ' ')
      bubble.prepend(div('bl-attached-names', row(icon('quote', 14), span('truncate', excerpt))))
    }
    if (target)
      bubble.prepend(
        div(
          'bl-attached-names',
          row(
            icon('page', 14),
            span(
              'truncate',
              (blockIds ? blockIds.length + ' 个区块 · ' : design ? '仅排版 · ' : '整页 · ') +
                title(S.doc.pages[target]),
            ),
          ),
        ),
      )
    if (pages.length > (target ? 1 : 0) || tables.length || omitted)
      bubble.append(
        sub(
          '可按需读取 ' + pages.length + ' 页 · ' + tables.length + ' 个数据库' +
          (omitted ? ' · 部分来源超出上限' : ''),
        ),
      )
    if (names.length)
      bubble.prepend(
        div(
          'bl-attached-names',
          ...names.map((name) => row(icon('clip', 14), span('truncate', name))),
        ),
      )
    feed.append(bubble, progress)
    const display = replyDisplay(feed, out, status, () => current() && turn.readable())
    return {
      paint: display.text,
      step(label, event) {
        if (event) {
          log.root.hidden = false
          log.step(event)
          if (event.draft) {
            if (event.index != null && Number.isInteger(event.index) && event.index >= 0 && event.index < draft.operations.length)
              draft.operations[event.index] = event.draft
            else draft.operations.push(event.draft)
            open.hidden = false
            stage.show(draft)
          }
        }
        display.step(label, event?.kind)
      },
      dispose() {
        display.dispose()
        view.pane.removeEventListener('bl:page-change', onLeavePage)
      },
      async settle(response) {
        submission.release()
        accepted()
        if (response.forgetPage || response.plan?.chatRevoked) draw()
        return settlePlan(response.plan, draft, stage, current, turn.readable)
      },
      complete(response, notice) {
        if (!turn.readable()) throw new SourceChanged()
        if (notice) toast(notice)
        log.finish()
        pdfs.remember(submission.pdfs)
        const node = answerNode({ ...response, text: response.answer }, request.prompt, true, draft, log.root, turn.origin)
        const existing = response.plan?.id
          ? feed.querySelector(`.bl-plan[data-plan-id="${CSS.escape(response.plan.id)}"]`)
          : null
        const previous = existing?.closest('.bl-message')
        if (previous) {
          previous.replaceWith(node)
          progress.remove()
        } else progress.replaceWith(node)
        if (response.plan && !['已执行', '已放弃', '已撤销'].includes(response.plan.status || ''))
          stage.update(draft)
        display.scroll()
        submission.complete()
      },
      interrupt(error, retry) {
        submission.release()
        stage.cancel(draft)
        log.finish(true)
        open.hidden = true
        status.classList.remove('bl-chat-status')
        status.hidden = false
        if (draft.operations.length || error instanceof SourceChanged) out.replaceChildren()
        if (error instanceof SourceChanged) log.root.remove()
        const reason = error instanceof Error
          ? error.name === 'AbortError' ? '已停止生成' : error.message
          : String(error)
        status.textContent = reason + (out.textContent ? ' · 以下回复未完成' : '')
        if (retry) submission.restore()
      },
    }
  }

  function mount(history: ChatHistory) {
    const earlier = h('button', { class: 'btn small bl-earlier', type: 'button' }, '显示更早的消息')
    mountConversation(feed, history.messages, (message, prior) =>
      message.role === 'user' ? div('bl-bubble', message.text) : answerNode(message, prior), earlier)
  }

  return { mount, start }
}
