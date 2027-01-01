import { S, editing, title } from '../public/state.js'
import {
  L,
  btn, closeModal, div, fail, grow, h, ib, icon, item, line, pop, pref, preferences, span, toast, toggle,
} from '../public/ui.js'
import { cfg, active, settings, picker, skills, effortPicker } from './ai-config'
import { face } from './agent-ui'
import { currentTextSelection, highlightChatSelection } from './inline'
import { availableSource, availableDatabase } from './ai-sources'
import { check, flex, row, sub } from './widgets'
import { refreshPanelContent } from './panels'
import { chatHeading } from './chat-history'
import { sourceChooser } from './chat-picker'
import { promptActions } from './chat-view'
import type { ChatInput, Persona } from './chat-input'
import type { QuickTask } from './page-context'
import type { ChatModel } from './chat-drafts'

export type ChatPane = {
  readonly full: boolean
  pane: HTMLElement
  heading: HTMLElement
  bottom: HTMLElement
  content: HTMLElement
}
type Actions = {
  open(id?: string, restore?: boolean): void
  submit(task?: QuickTask): void
  side(): void
}

export function chatToolbar(view: ChatPane, editor: ChatInput, { open, side, submit }: Actions) {
  const { session, sources, files, field: ask, focus: prompt, policy, locked: lockedApproval,
    persona: activePersona, canDesign, promptWith, schedule } = editor
  const { approval } = session
  const { availablePage } = sources
  const feed = view.content
  const box = div('bl-askbox')
  const chips = div('bl-chiprow'),
    tools = row(),
    info = sub(),
    selectors = row()
  tools.classList.add('bl-compose-actions')
  selectors.classList.add('bl-mode-row')

  const renderHeading = chatHeading(view.heading, editor, open, chooseAgent)
  function chooseAgent(person?: Persona) {
    if (!session.editable) return
    editor.chooseAgent(person)
    draw()
    ask.focus()
  }
  function useDatabaseAgent() {
    if (!session.editable || lockedApproval() || policy() === 'readonly') return
    sources.layoutOnly = false
    promptWith('请创建一个数据库，规划合适的属性和视图。用途和资料如下。')
    draw()
    ask.focus()
  }
  function delegateMenu(target: HTMLElement) {
    if (!session.editable) return
    pop(target, [
      sub('临时子代理只读，按实际模型请求计费'),
      ...[1, 2, 3].map(n => item('people', n + ' 个子代理', () => {
        if (!session.editable) return
        const task = n === 1 ? '独立分析' : '从不同角度分别分析'
        promptWith('请启动 ' + n + ' 个临时子代理，' + task + '以下任务，最后由你汇总。')
      })),
    ], { width: 280, above: true, sheet: true })
  }
  function agentMenu(target: HTMLElement) {
    if (!session.editable || !S.team.info.canCreate) return
    const list = cfg.agents
      .filter((p: Persona) => !p.routine)
      .map((person: Persona) =>
        item(
          face(person.avatar || 'classic', 28),
          flex(h('strong', '', person.name), person.description && sub(person.description)),
          () => chooseAgent(person),
          editor.agent === person.id ? icon('check', 15) : null,
        ),
      )
    const current = activePersona()
    const agentPages = (current?.pages || []).filter((id: string) => availableSource(S.doc.pages[id]))
    const agentDbs = (current?.dbs || []).filter(availableDatabase)
    const count = (current?.owner || current?.fixed) && (agentPages.length + agentDbs.length)
    pop(
      target,
      [
        current?.owner
          ? item('pen', '编辑当前代理', () => S.team.ai.agentEditor(current, chooseAgent))
          : null,
        count
          ? item('book', '添加代理的 ' + count + ' 个来源', () => {
              const next = new Set<string>([...sources.picks, ...agentPages]),
                tables = new Set<string>([...sources.dbs, ...agentDbs])
              sourceChooser(
                next,
                tables,
                (a: Set<string>, b: Set<string>) => {
                  if (!session.editable) return
                  if (!chooseSources(a, b)) return
                  draw()
                  ask.focus()
                },
                undefined,
                false,
                current,
              )
            })
          : null,
        item(face('dawn', 28), L('星念笔记 AI', 'AstraNoema AI'), () => chooseAgent(), !editor.agent ? icon('check', 15) : null),
        ...list,
        item('plus', '新建代理', () => S.team.ai.agentEditor(undefined, chooseAgent)),
        item('settings', '管理代理', () => settings('代理与任务')),
      ],
      { cls: 'bl-agent-menu', align: 'center', width: 280, sheet: true },
    )
  }
  const mark = btn(null, null, (_: Event, t: HTMLElement) => agentMenu(t), 'bl-chat-mark', '选择或自定义代理')
  const greeting = h('h1', '', '今日事，我来帮。')
  const profileSummary = sub()
  function renderIdentity() {
    renderHeading()
    const person = activePersona()
    const appearance = person ? person.avatar || 'classic' : 'dawn'
    const identity = appearance + String(view.full)
    if (mark.dataset.person !== identity) {
      mark.dataset.person = identity
      mark.replaceChildren(face(appearance, view.full ? 64 : 46))
    }
    mark.disabled = session.busy || !S.team.info.canCreate
    greeting.textContent = person?.name || '今日事，我来帮。'
    profileSummary.textContent = person?.description || ''
  }
  const modes = [
    ['readonly', '只读', '只查找和回答，不修改笔记'],
    ['ask', '每次确认', '每次写入前显示预览，等你确认'],
    ['page', '本页已允许', '仅此对话可直接追加或编辑本页文字。切换为每次确认即可关闭。'],
    ['review', '为我审核', '确认一次后，本对话可在明确选中的页面新增子页、追加和编辑文字，含公开页。删除和批量操作仍需确认。'],
  ] as const
  function approvalButton() {
    const current = modes.find(([id]) => id === policy())!
    return btn(
      null,
      view.full
        ? [span('truncate', current[1]), icon('down', 12)]
        : [icon('shield', 17), policy() === 'ask' ? null : span('truncate', current[1])],
      (_: Event, target: HTMLElement) => {
        const menu = div('bl-approval-menu')
        const available = cfg.reviewModes || ['readonly', 'ask']
        for (const [key, name, detail] of modes) {
          if (editor.agent && (key === 'review' || key === 'page')) continue
          if (key === 'page' && approval.audience(sources.consentTarget) === undefined) continue
          const enabled =
            (available.includes(key) || key === 'page') && (!lockedApproval() || key === 'readonly')
          const line = item(
            null,
            div('bl-grow', h('strong', '', name), sub(detail)),
            async () => {
              if (!session.editable || key === policy()) return
              const pid = sources.consentTarget
              const change = editor.chooseApproval(key, pid)
              draw()
              try {
                if (await change && session.editable) ask.focus()
              } catch (error) {
                if (!session.live) return
                draw()
                fail(error)
              }
            },
            key === policy() ? icon('check', 16) : null,
          )
          line.disabled = !enabled
          line.setAttribute('aria-label', name)
          menu.append(line)
        }
        const reason =
          activePersona()?.allowEdits === false
            ? '此代理已设为只读'
            : lockedApproval()
              ? '账号权限只允许读取'
              : editor.agent
                ? '代理写入前需要你确认。'
                : '新对话默认每次确认。审核模式仅在本次对话中生效。'
        pop(target, [menu, sub(reason)], { width: 318, above: true, sheet: true, cls: 'bl-approval-pop' })
      },
      'btn small bl-review' + (!view.full && policy() !== 'ask' ? ' explicit' : ''),
      '代理审批 · ' + current[1],
    )
  }
  const chunks = check('仅检索相关片段', sources.search, (yes: boolean) => {
    if (!session.editable) return
    sources.search = yes
    updateSource()
    warn()
  })
  const scopeNote = () => {
    const src = sources.resolve(ask.value)
    const planned = policy()
    if (editor.quickTask === 'research') return '深度剖析 · 可调用只读子代理核对资料，按实际请求计费'
    if (sources.ctx && !sources.validSelection(sources.ctx)) return '选区已失效，请移除或重新选择'
    if (src.unavailable) return '已附带的页面已不可用，请移除或重新选择'
    if (src.missing) return '请先在左侧拖选区块'
    if (/^请启动 [123] 个临时子代理，/.test(ask.value))
      return '子代理仅在本轮工作 · 按实际模型请求计费'
    if (sources.search && !src.ids.length) return '仅检索相关片段 · 此次只读'
    if (editor.quickTask === 'answer') return '此次只读 · 不会修改笔记'
    if (planned === 'readonly') return '代理只读 · 不会修改笔记'
    if (sources.layoutOnly) return '仅调整排版 · 不改文字 · 确认后应用'
    if (src.ids.length) return '仅处理选中的 ' + src.ids.length + ' 个区块 · 修改前先确认'
    if (planned === 'page' && src.id) return '已允许本次对话编辑此页文字 · 点击盾牌关闭'
    if (planned !== 'review') return '仅使用已选来源 · 所有修改先预览'
    if (editor.agent || editor.skill || sources.ctx?.text || files.names().length)
      return '使用附加材料、技能或自定义代理时，写入前需要确认'
    return approval.chatGrant
      ? '本对话已授权 · 可编辑明确选中的页面，含公开页 · 点击盾牌关闭'
      : '单项私人新增可直接执行 · 确认一次后，可在本对话中继续编辑'
  }
  const warn = () => {
    info.textContent = (active('agent', editor.model) ? '' : '请先选择可用模型 · ') + scopeNote()
  }
  const addChip = (name: string, erase: () => void, glyph?: string) => {
    const b = btn(
      null,
      [glyph ? icon(glyph, 15) : null, span('truncate', name), icon('x', 13)],
      () => {
        if (!session.editable) return
        const restore = prompt.save()
        erase()
        draw()
        restore()
      },
      'btn small bl-chip',
      '移除 ' + name,
    )
    chips.append(b)
  }
  function attachPage(id: string, design = false) {
    if (!editor.attach(id, design)) return false
    draw()
    ask.focus({ preventScroll: true })
    return true
  }

  const sourceControl = btn(null, '', (_e: Event, t: HTMLElement) => sourceMenu(t), 'btn small bl-scope')
  function updateSource() {
    const target = sources.resolve(ask.value)
    const excerpt = sources.scope === 'text' && sources.ctx
    const caption = excerpt ? '选文' : target.unavailable
      ? '来源已失效'
      : target.missing
        ? '未选区块'
        : !target.id
          ? '不附页'
          : target.ids.length
            ? target.ids.length + ' 块'
            : sources.search
              ? '片段'
              : '整页'
    const name = excerpt && sources.validSelection(excerpt) ? title(S.doc.pages[excerpt.page])
      : target.id ? title(S.doc.pages[target.id]) : ''
    const detail = caption + (name ? ' · ' + name : '')
    if (sourceControl.dataset.state === detail) return
    sourceControl.dataset.state = detail
    sourceControl.setAttribute('aria-label', 'AI 范围 · ' + detail)
    sourceControl.setAttribute('aria-haspopup', 'dialog')
    sourceControl.dataset.tip =
      (excerpt ? '仅附带选中文字 · ' + name : target.unavailable
        ? '已附带的页面已不可用，请移除或重新选择'
        : !target.id
          ? '没有随附当前页'
          : target.ids.length
            ? '只发送选中区块 · ' + name
            : '随消息发送整页 · ' + name) + '\n点击切换范围'
    sourceControl.classList.toggle('narrowed', !!excerpt || !!target.ids.length || target.missing || target.unavailable)
    sourceControl.replaceChildren(
      icon(excerpt ? 'quote' : target.ids.length ? 'checkSquare' : target.id ? 'page' : 'minus', 14),
      span('truncate', caption),
      icon('down', 12),
    )
  }
  function sourceMenu(t: HTMLElement) {
    const p = view.full ? sources.page() : editing()
    const page = availablePage(p) ? p : undefined
    const sel = sources.blocks()
    const count = page && sel?.page === page.id ? sel!.ids.length : 0
    const entries = [
      ['follow', '跟随左侧', '选中文字或区块时只附带选区，否则附带整页'],
      ['page', '当前整页', page ? title(page) : '本页不允许 AI 访问'],
      ['blocks', '所选区块', count ? '只处理选中的 ' + count + ' 个区块' : '请在左侧拖动鼠标选择区块'],
      ['off', '不附带页面', '仅发送指令和你添加的材料'],
    ] as const
    pop(
      t,
      [
        ...entries.map(([key, caption, desc]) => {
          const line = item(
            null,
            flex(h('strong', '', caption), sub(desc)),
            () => {
              if (!session.editable) return
              sources.choose(key, page)
              draw()
              ask.focus({ preventScroll: true })
            },
            (sources.scope === 'text' ? sources.ctx ? 'follow' : 'off' : sources.scope) === key ? icon('check', 16) : null,
          )
          line.disabled = (key === 'blocks' && !count) || (key !== 'off' && !page)
          return line
        }),
        line(),
        item('search', '其他页面或数据库', choose),
        sub(
          activePersona()?.fixed
            ? '仅使用授权范围内已选择的来源，不会自动添加子页或数据库。'
            : '整页可按需读取子页和自有数据库。选区、仅排版和 @ 引用不会自动附带其他资料。',
        ),
      ],
      { width: 308, above: true, sheet: true, cls: 'bl-approval-pop bl-scope-pop' },
    )
  }
  function drawPage() {
    if (
      sources.wholePage &&
      sources.scope !== 'off' &&
      (view.full || sources.wholePage !== editing()?.id || !availablePage(S.doc.pages[sources.wholePage]))
    ) {
      addChip(availablePage(S.doc.pages[sources.wholePage]) ? title(S.doc.pages[sources.wholePage]) : '来源已失效', () => sources.detach())
    }
    if (sources.layoutOnly)
      addChip('仅排版', () => {
        sources.layoutOnly = false
      })
    updateSource()
  }
  const searchToggle = chunks.querySelector('input')!
  view.pane.addEventListener('bl:ask-selection', () => {
    if (!session.editable || !sources.selectionChanged(true)) return
    if (view.full) side()
    draw()
    ask.focus({ preventScroll: true })
  })
  view.pane.addEventListener('bl:selection', () => {
    if (view.full || !session.editable) return
    if (sources.selectionChanged()) return draw()
    updateSource()
    warn()
  })
  view.pane.addEventListener('bl:page-change', () => {
    sources.pageChanged()
    draw()
  })
  // Follow the visible note only. Focusing the composer also collapses the
  // browser selection, so a caret in the prompt must not drop the excerpt.
  const listen = { signal: session.signal, capture: true }
  const noteText = '#scroll [data-doc] .rich, #peek [data-doc] .rich'
  let draggingText = false
  const trackText = () => {
    if (draggingText || !session.editable || !sources.followsText) return
    const native = window.getSelection()
    const node = native?.anchorNode || document.activeElement
    const element = node instanceof Element ? node : node?.parentElement
    if (!element?.closest(noteText) || element.closest('.bl-pane, .bl-inline-writer, [hidden], [inert]')) return
    const next = currentTextSelection()
    if ((next || native?.isCollapsed) && sources.textChanged(next)) draw()
  }
  // Cloning a rich paragraph on every mouse move would slow down long selections.
  document.addEventListener('pointerdown', event => {
    draggingText = event.button === 0 && event.target instanceof Element && !!event.target.closest(noteText)
  }, listen)
  const finishDrag = () => {
    if (!draggingText) return
    draggingText = false
    trackText()
  }
  document.addEventListener('pointerup', finishDrag, listen)
  document.addEventListener('pointercancel', finishDrag, listen)
  document.addEventListener('selectionchange', trackText, listen)
  session.signal.addEventListener('abort', () => highlightChatSelection(), { once: true })

  function drawSelection() {
    const sel = sources.ctx
    const valid = !!sel && sources.validSelection(sel)
    highlightChatSelection(valid && !view.full ? sel : undefined)
    if (!sel?.text) return
    const sample = Array.from(sel.text.trim().slice(0, 96).replace(/\s+/g, ' '))
    const excerpt = sample.slice(0, 24).join('') + (sample.length > 24 || sel.text.length > 96 ? '…' : '')
    const preview = btn('quote', valid ? excerpt : '选区已失效', (_, target) => {
      if (!session.editable || sources.ctx !== sel || !sources.validSelection(sel)) return draw()
      pop(target, [
        sub(title(S.doc.pages[sel.page]) + ' · ' + Array.from(sel.text).length + ' 字'),
        div('bl-selection-preview', sel.text),
      ], { width: 320, above: true, sheet: true, cls: 'bl-selection-pop' })
    }, 'btn small bl-selection-open', '查看选中文字', 15)
    preview.setAttribute('aria-label', valid ? '查看选中文字 · ' + excerpt : '选区已失效')
    preview.setAttribute('aria-haspopup', 'dialog')
    const remove = ib('x', '移除选中文字', () => {
      if (!session.editable || sources.ctx !== sel) return
      const restore = prompt.save()
      sources.ctx = undefined
      draw()
      restore()
    }, 'bl-selection-remove', 13)
    chips.append(div('bl-selection-chip', preview, remove))
  }
  function voice() {
    return S.team.ai.voice(session.transcription(ask))
  }
  function sendState() {
    const sendButton = tools.querySelector<HTMLButtonElement>('.bl-submit')
    if (sendButton) {
      sendButton.disabled = !session.ready || !!files.problem() || (!ask.value.trim() && !(sources.ctx?.text && editor.skill))
      sendButton.dataset.tip = files.problem() || '发送消息'
    }
  }
  let lastSourceSig = ''
  let offerReview = false
  function draw() {
    if (!session.live) return
    session.checkAccess()
    const busy = session.busy
    if (ask.disabled !== busy) ask.disabled = busy
    ask.syncRefs()
    lastSourceSig = sources.signature()
    if (!sources.wholePage || policy() === 'readonly') sources.layoutOnly = false
    view.pane.classList.toggle('bl-readonly', policy() === 'readonly')
    for (const card of feed.querySelectorAll('.bl-plan[data-pending-review]'))
      card.dispatchEvent(new Event('bl:plan-access'))
    const offer = policy() === 'review' && !approval.chatGrant
    if (offerReview !== offer) {
      offerReview = offer
      for (const card of feed.querySelectorAll('.bl-plan[data-review-choice]')) {
        card.dispatchEvent(new Event('bl:approval'))
      }
    }
    for (const action of feed.querySelectorAll<HTMLElement>('.bl-hello-page')) {
      action.hidden = !availablePage(editing())
      if (action.dataset.label) {
        const label = action.dataset.label + (sources.ctx?.text ? '选区' : '此页面')
        action.setAttribute('aria-label', label)
        action.querySelector('.truncate')!.textContent = label
      }
    }
    renderIdentity()
    chips.replaceChildren()
    drawPage()
    drawSelection()
    for (const id of sources.picks) if (id !== sources.wholePage) addChip(availablePage(S.doc.pages[id]) ? title(S.doc.pages[id]) : '来源已失效', () => sources.picks.delete(id))
    for (const id of sources.dbs) {
      const name = S.doc.dbs[id]?.title
      addChip(sources.availableDatabase(id) ? typeof name === 'string' && name || '数据库' : '来源已失效', () => sources.dbs.delete(id), 'table')
    }
    if (editor.quickTask)
      addChip(editor.quickTask === 'research' ? '深度剖析' : '本次只读', () => {
        editor.quickTask = ''
      })
    if (editor.skill) addChip(cfg.skills.find(s => s.id === editor.skill)?.name || editor.skill, () => (editor.skill = ''))
    const chooseModel = (v: ChatModel) => {
      if (!session.editable) return
      editor.model = { ...v }
      draw()
    }
    const effort = effortPicker('agent', editor.model, chooseModel)
    const modelPicker = picker('agent', editor.model, chooseModel)
    selectors.replaceChildren(modelPicker)
    selectors.classList.toggle('bl-model-only', !effort)
    if (effort) selectors.append(effort)
    if (!active('agent', editor.model)) selectors.append(ib('settings', '添加模型', () => settings()))
    const add = ib('plus', '添加上下文', (_: unknown, t: HTMLElement) => menu(t), '', 20)
    tools.replaceChildren(
      add,
      approvalButton(),
      ...(!view.full || sources.wholePage ? [sourceControl] : []),
      grow(),
      selectors,
      session.sending
        ? ib('x', '停止生成', (event: MouseEvent, button: HTMLElement) => {
            if (button.isConnected && event.detail < 2) session.stop()
          }, 'bl-stop')
        : ib('arrow', '发送消息', (event: MouseEvent, button: HTMLElement) => {
            if (button.isConnected && event.detail < 2) void submit()
          }, 'bl-submit'),
    )
    chunks.hidden = !sources.search && !sources.picks.size && !sources.dbs.size
    searchToggle.checked = sources.search
    for (const control of view.bottom.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
      'button:not(.bl-stop,.bl-chat-mark,.bl-file-open),select,input',
    )) {
      control.disabled = busy
    }
    files.tray.querySelectorAll<HTMLButtonElement>('.bl-file-open').forEach((b) => {
      b.disabled = busy || !!b.closest('.failed,.reading')
    })
    sendState()
    warn()
    refreshPanelContent(view.pane)
  }
  function chooseSources(pages: Set<string>, dbs: Set<string>) {
    try {
      sources.setChoices(pages, dbs)
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }
  function choose() {
    sourceChooser(
      sources.picks,
      sources.dbs,
      (a: Set<string>, b: Set<string>) => {
        if (!session.editable) return
        if (!chooseSources(a, b)) return
        const current = editing()
        if (!view.full && current && a.has(current.id)) attachPage(current.id)
        draw()
        ask.focus()
      },
      undefined,
      false,
      activePersona(),
    )
  }
  function menu(target: HTMLElement) {
    const current = editing()
    const attach = (design = false) => {
      if (current && editing()?.id === current.id) attachPage(current.id, design)
    }
    pop(
      target,
      [
        current && availablePage(current)
          ? item('page', view.full ? '添加「' + title(current) + '」' : '添加当前页面', () => attach())
          : null,
        current && canDesign(current) ? item('palette', '美化整页', () => attach(true)) : null,
        item('search', '选择笔记或数据库', choose),
        cfg.defaults.botRooms && S.team.info.canCreate
          ? item('people', 'AI 群聊', () => S.team.ai.chatPage('rooms'))
          : null,
        !editor.agent && !sources.layoutOnly && editor.quickTask !== 'research'
          ? item('people', '子代理协作', () => delegateMenu(target))
          : null,
        !lockedApproval() && policy() !== 'readonly'
          ? item('table', '用代理创建数据库', () => useDatabaseAgent())
          : null,
        item('at', '引用页面', () => {
          prompt.resume()
          ask.insertMention()
        }),
        item('audio', '语音输入', voice),
        S.team.info.canCreate ? item('routine', '安排任务', () => schedule()) : null,
        item('clip', '添加文件或照片', files.pick),
        toggle('流式显示代理回复', pref.aiAgentStream !== false, (value: boolean) => {
          pref.aiAgentStream = value
          preferences()
        }),
        item('grid', '使用技能', () => skillsPop(ask)),
        S.team.info.canCreate ? item('bulb', '选择代理', () => agentMenu(ask)) : null,
      ],
      { width: 245, above: true, sheet: true },
    )
  }
  function skillsPop(target: HTMLElement) {
    pop(
      target,
      [
        ...skills('chat').map((s) =>
          item('bulb', s.name, () => {
            if (!session.editable) return
            editor.skill = s.id
            ask.removeSlash()
            draw()
            ask.focus()
          }),
        ),
        item('grid', '技能市场', () => S.team.ai.chatPage('skills')),
        item('plus', '管理技能', () => settings('技能')),
      ],
      { width: 224, above: true, sheet: true },
    )
  }

  function filesChanged() {
    if (!session.live) return
    sendState()
    warn()
  }
  editor.listen(() => submit(), redraw => {
    if (redraw) return draw()
    updateSource()
    filesChanged()
  }, () => skillsPop(ask))

  view.pane.addEventListener('bl:models', draw)
  view.pane.addEventListener('bl:presence', draw)
  let docSyncQueued = false
  const syncDocumentChanges = () => {
    if (docSyncQueued || !session.live) return
    docSyncQueued = true
    queueMicrotask(() => {
      docSyncQueued = false
      if (!session.live) return
      session.checkAccess()
      ask.syncRefs()
      const sig = sources.signature()
      if (sig === lastSourceSig) return
      lastSourceSig = sig
      if (!session.sending && !tools.contains(document.activeElement) && !document.querySelector('#pop > *')) draw()
      else {
        updateSource()
        warn()
      }
    })
  }
  if (typeof MutationObserver !== 'undefined') {
    const docObserver = new MutationObserver(syncDocumentChanges)
    const barEl = document.querySelector('#bar')
    const sideEl = document.querySelector('#sidebar')
    if (barEl) docObserver.observe(barEl, { childList: true })
    if (sideEl) docObserver.observe(sideEl, { childList: true, attributes: true, attributeFilter: ['data-struct-key'] })
    session.signal.addEventListener('abort', () => docObserver.disconnect(), { once: true })
  }
  function composeLayout() {
    selectors.classList.toggle('bl-chat-selectors', view.full)
    tools.classList.toggle('bl-chat-tools', view.full)
    feed.querySelector('.bl-hello')?.remove()
    const blank = !session.id && !feed.children.length
    view.pane.classList.toggle('bl-start', view.full && blank)
    const optionsRow = row(chunks)
    optionsRow.classList.add('bl-chat-options')
    if (view.full) {
      box.replaceChildren(files.tray, chips, ask, tools)
      view.bottom.replaceChildren(
        div('bl-welcome', mark, greeting, profileSummary),
        box,
        optionsRow,
        info,
        div(
          'bl-chat-prompts',
          promptActions(promptWith).map(({ icon, label, run }) => btn(icon, label, run, 'btn', '', 17)),
        ),
      )
    } else {
      box.replaceChildren(files.tray, chips, ask, tools)
      view.bottom.replaceChildren(box, optionsRow, info)
      if (blank) welcomeSide()
    }
    const promptLabel = view.full ? L('询问星念笔记 AI', 'Ask AstraNoema AI') : '询问任何问题，输入 @ 引用页面'
    ask.setAttribute('data-placeholder', promptLabel)
    ask.setAttribute('aria-label', promptLabel)
  }
  function welcomeSide() {
    const use = (command: string, forced: 'answer' | 'research' = 'answer') => {
      if (!session.editable) return
      const p = editing()
      if (!p || !availablePage(p)) return toast('当前页面不可用于 AI')
      const source = sources.resolve('')
      const subset = sources.ctx?.text ? '选中文字' : source.ids.length ? '选中的区块' : '当前页面'
      if (source.unavailable) return toast('已附带的页面已不可用，请移除或重新选择')
      if (source.missing) return toast('请先拖选区块，或切换到当前整页')
      command = command.replace(/(?:当前)?所选(?:内容|材料)/g, subset)
      const run = () => {
        closeModal()
        if (editing()?.id !== p.id || !session.editable) return
        if (!source.id && !sources.ctx?.text && !attachPage(p.id)) return
        editor.quick(command, forced)
        void submit(forced)
      }
      if (ask.value.trim() || files.names().length || sources.picks.size || sources.dbs.size) {
        promptWith(command)
        editor.quickTask = forced
        if (!source.id && !sources.ctx?.text) attachPage(p.id)
        draw()
        return
      }
      run()
    }
    const translate = (_e: Event, t: HTMLElement) => {
      pop(
        t,
        ['英语', '简体中文', '繁体中文', '日语', '韩语', '法语', '德语', '西班牙语'].map((lang) =>
          item('language', lang, () =>
            use('请把所选内容翻译成' + lang + '，按原有顺序保留标题、段落、列表和表格结构，仅返回译文。'),
          ),
        ),
        { width: 213, above: true, sheet: true },
      )
    }
    const pageAction = (glyph: string, verb: string, run: (event: MouseEvent, target: HTMLElement) => void) => {
      const action = btn(glyph, verb + '此页面', run, 'item bl-hello-action bl-hello-page', '', 18)
      action.dataset.label = verb
      return action
    }
    const routine = btn('routine', '安排任务', () => schedule(), 'item bl-hello-action', '', 18)
    routine.append(span('bl-fresh', '新'))
    feed.append(
      div(
        'bl-hello',
        mark,
        greeting,
        S.team.info.canCreate ? routine : null,
        pageAction('summary', '总结', () => use('请总结当前所选内容，概括要点、结论和待办，保留关键数据。')),
        pageAction('language', '翻译', translate),
        btn(
          'analyze',
          '深度剖析',
          () =>
            use(
              '请深度剖析所选材料。先核对结构和关键证据，再分析相互联系、遗漏、风险与可执行的下一步。分别列出有依据的结论和待验证的推断，并标注来源。',
              'research',
            ),
          'item bl-hello-action bl-hello-page',
          '',
          18,
        ),
      ),
    )
  }

  function refresh() {
    if (session.live && !session.sending && !tools.contains(document.activeElement) && !document.querySelector('#pop>*'))
      draw()
  }
  return { composeLayout, draw, choose, agentMenu, renderIdentity, filesChanged, refresh }
}
