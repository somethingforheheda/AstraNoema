import { S, change, title, canEditStructure } from '../public/state.js'
import {
  L,
  h,
  div,
  span,
  btn,
  ib,
  icon,
  grow,
  item,
  label,
  line,
  pop,
  dismiss,
  submenu,
  stop,
  toast,
  copyText,
  modal,
  closeModal,
} from '../public/ui.js'
import { cleanHTML, fillRich, plain, inlineMarkdown, parseMarkdown, restoreRange } from '../public/rich.js'
import { block, blockSubtreeEnd } from '../public/model.js'
import { availableSource } from './ai-sources'
import { textSelection } from './page-context'
import { send, type Block, type Page, checkAiWrite } from './net'
import { writingAnswer } from './writing-answer'
import {
  row,
  reactions,
  reactionButton,
  sub,
  flex,
  quiet,
  button,
  action,
  box,
  clean,
  elText,
  chooser,
} from './widgets'
import { aiFailure, active, picker, skills, cfg, stream, settings, effortPicker } from './ai-config'
import { comments, mentionQuote } from './social'
import { textDifference } from './changes'
import { face } from './agent-ui'
import { mention } from './mentions'
import { equation } from './equations'

export type Selection = {
  page: string
  blocks: string[]
  html: string[]
  types: string[]
  text: string
  offset?: number
  prefix?: string
  suffix?: string
  all?: boolean
  empty?: boolean
  ai?: string
  marks?: string[]
}
const ranges = new WeakMap<Selection, Range>()
export function highlightChatSelection(sel?: Selection) {
  if (!CSS.highlights || typeof Highlight === 'undefined') return
  const range = sel && ranges.get(sel)
  if (range && !range.collapsed && range.commonAncestorContainer.isConnected)
    CSS.highlights.set('bl-chat-selection', new Highlight(range))
  else CSS.highlights.delete('bl-chat-selection')
}

const supported = ['text', 'todo', 'h1', 'h2', 'h3', 'bullet', 'number', 'quote', 'callout', 'toggle', 'code']
export function selected(p: Page, blocks?: Block[], el?: HTMLElement, range?: Range): Selection {
  const all = blocks === undefined
  const items = (blocks ?? p.blocks).filter((b) => supported.includes(b.type))
  const info: Selection = {
    page: p.id,
    blocks: items.map((b) => b.id),
    html: items.map((b) => b.html || ''),
    types: items.map((b) => b.type),
    text: items.map((b) => plain(b.html)).join('\n'),
    all,
  }
  if (el && range) {
    ranges.set(info, range.cloneRange())
    const a = range.cloneRange(),
      b = range.cloneRange()
    a.selectNodeContents(el)
    a.setEnd(range.startContainer, range.startOffset)
    b.selectNodeContents(el)
    b.setStart(range.endContainer, range.endOffset)
    const html = (r: Range) => {
      const node = div('')
      node.append(r.cloneContents())
      return cleanHTML(node.innerHTML)
    }
    info.prefix = html(a)
    info.suffix = html(b)
    info.text = plain(html(range))
    info.offset = Array.from(plain(info.prefix)).length
    const ancestor = range.commonAncestorContainer
    let node = ancestor instanceof HTMLElement ? ancestor : ancestor.parentElement
    info.marks = []
    while (node && node !== el && el.contains(node)) {
      if (
        ['B', 'I', 'U', 'S', 'STRONG', 'EM', 'CODE', 'MARK', 'SPAN', 'SUP', 'SUB', 'A', 'DEL'].includes(
          node.tagName,
        ) &&
        !node.dataset.person &&
        !node.dataset.ref &&
        !node.dataset.blEquation &&
        !node.dataset.blPrivate
      ) {
        const shell = node.cloneNode(false) as HTMLElement
        shell.textContent = 'BL_TEXT'
        info.marks.unshift(cleanHTML(shell.outerHTML))
      }
      node = node.parentElement
    }
  }
  info.empty = items.length === 1 && !info.text
  return info
}
function liveBlocks(p: Page, sel: Selection) {
  const byId = sel.blocks.length > 1 ? new Map(p.blocks.map((b) => [b.id, b])) : null
  const result: Block[] = []
  for (const [i, id] of sel.blocks.entries()) {
    const b = byId ? byId.get(id) : p.blocks.find(block => block.id === id)
    if (!b || b.type !== sel.types[i] || !supported.includes(b.type) || (b.html || '') !== sel.html[i]) return null
    result.push(b)
  }
  return result
}

export function currentSelection(sel: Selection) {
  const p = S.doc.pages[sel.page]
  return availableSource(p) && !!liveBlocks(p, sel)
}

function blockDepth(b: Block) {
  return typeof b.depth === 'number' && Number.isInteger(b.depth) && b.depth >= 0 ? b.depth : 0
}

function inheritLayout(anchor: Block, items: Block[], replacing: boolean) {
  const depth = blockDepth(anchor)
  for (const b of items) {
    if (typeof anchor.columns === 'string' && anchor.columns) {
      b.columns = anchor.columns
      if (anchor.columnPath) b.columnPath = anchor.columnPath
      if (anchor.columnWidths) b.columnWidths = anchor.columnWidths
      if (typeof anchor.side === 'number') b.side = anchor.side
    }
    if (replacing || depth) b.depth = depth + blockDepth(b)
  }
}

type ApplyMode = 'replace' | 'insert' | 'below' | 'suggest' | 'refresh'
export async function applyResult(
  sel: Selection,
  result: string,
  mode: ApplyMode,
  dismissWriter: () => void = () => {},
  isCurrent: () => boolean = () => true,
) {
  if (!isCurrent()) return
  await clean()
  if (!isCurrent()) return
  if (!currentSelection(sel)) throw Error('原文或权限已变化，请重新选择后再试。')
  if (mode !== 'suggest') await checkAiWrite(sel.page)
  if (!isCurrent()) return
  const p: Page = S.doc.pages[sel.page]
  if (!availableSource(p) || !(mode === 'suggest' ? S.team.role(p) >= 2 : S.team.canEdit(p))) throw Error('这页当前不可编辑')
  const items = liveBlocks(p, sel)
  if (!items) throw Error('原文已更新，请重新选择后再试。')
  if (!items.length) throw Error('未找到可编辑的文本')
  const first = items[0],
    last = items.at(-1)!
  const start = p.blocks.indexOf(first)
  const formatted = parseMarkdown(result)
  if (!formatted.length) throw Error('生成结果为空')
  if (mode === 'replace' && items.length > 1 && !items.every((b, i) => b === p.blocks[start + i]))
    throw Error('选区内还有其他内容，请改为插入下方')
  if (mode === 'suggest') {
    const body = 'AI 修改建议'
    await (
      await import('./net')
    ).send('comment', {
      page: p.id,
      ...(items.length === 1 ? mentionQuote(first, sel.text, sel.offset) : { quote: sel.text, offset: sel.offset }),
      block: first.id,
      body,
      replacement: result,
    })
    dismissWriter()
    toast('已提交修改建议')
    return
  }
  dismissWriter()
  change(
    'AI · ' + (mode === 'replace' ? '替换选区' : '插入内容'),
    () => {
      if (mode === 'replace' && sel.prefix !== undefined) {
        let html = inlineMarkdown(result).replaceAll('\n', '<br>')
        for (const mark of [...(sel.marks || [])].reverse()) html = mark.replace('BL_TEXT', () => html)
        first.html = cleanHTML(sel.prefix + html + sel.suffix)
      } else if (mode === 'replace' && items.length === 1 && formatted.length === 1 && !sel.empty && formatted[0].type === 'text') {
        first.html = formatted[0].html
      } else if (mode === 'replace') {
        Object.assign(formatted[0], { id: first.id })
        if (typeof first.columnRatio === 'number') formatted[0].columnRatio = first.columnRatio
        if (typeof first.columnCount === 'number') formatted[0].columnCount = first.columnCount
        inheritLayout(first, formatted, true)
        p.blocks.splice(start, items.length, ...formatted)
      } else if (mode === 'refresh' && sel.ai) {
        const target = p.blocks.find((b) => b.id === sel.ai)
        if (target) target.html = inlineMarkdown(result).replaceAll('\n', '<br>')
      } else {
        inheritLayout(last, formatted, false)
        p.blocks.splice(blockSubtreeEnd(p.blocks, p.blocks.indexOf(last)), 0, ...formatted)
      }
    },
    true,
    p,
  )
  await clean()
  toast('内容已保存', '撤销', () => S.team.undo())
}
function skillName(id: string) {
  return cfg.skills.find(x => x.id === id)?.name || '使用 AI 编辑'
}

let inlineSession: ((restore: boolean) => void) | undefined
export function closeInlineWriter(restore = false) {
  if (!inlineSession) return false
  inlineSession(restore)
  return true
}
function anchorFor(sel: Selection) {
  if (sel.all || !sel.blocks.length) return null
  const expr =
    '[data-doc="' + CSS.escape(sel.page) + '"] .block[data-bid="' + CSS.escape(sel.blocks.at(-1)!) + '"]'
  return document.querySelector<HTMLElement>('#peek ' + expr) || document.querySelector<HTMLElement>(expr)
}
function showInline(
  sel: Selection,
  panel: HTMLElement,
  ask: HTMLTextAreaElement,
  initial: HTMLElement,
  abort: () => void,
) {
  let anchor = initial
  const touched = new Set<HTMLElement>()
  function clearHighlight() {
    CSS.highlights?.delete('bl-writing')
    for (const node of touched) node.classList.remove('bl-writing-source')
    touched.clear()
  }
  function mount() {
    clearHighlight()
    anchor.after(panel)
    panel.style.setProperty('--ai-indent', anchor.style.getPropertyValue('--indent') || '0px')
    const range = ranges.get(sel)
    if (
      range &&
      !range.collapsed &&
      range.commonAncestorContainer.isConnected &&
      'highlights' in CSS &&
      typeof Highlight !== 'undefined'
    )
      CSS.highlights.set('bl-writing', new Highlight(range))
    else if (sel.text) {
      const page = anchor.closest('[data-doc]')
      for (const bid of sel.blocks) {
        const node = page?.querySelector<HTMLElement>('.block[data-bid="' + CSS.escape(bid) + '"]')
        if (node) {
          node.classList.add('bl-writing-source')
          touched.add(node)
        }
      }
    }
  }
  const observer = new MutationObserver(() => {
    if (panel.isConnected) return
    const next = anchorFor(sel)
    if (!next || !availableSource(S.doc.pages[sel.page])) return dispose(false)
    anchor = next
    mount()
  })
  function dispose(restore = false) {
    if (inlineSession !== dispose) return
    inlineSession = undefined
    observer.disconnect()
    abort()
    clearHighlight()
    panel.remove()
    if (restore && anchor.isConnected) {
      const range = ranges.get(sel)
      const rich = anchor.querySelector<HTMLElement>('.rich')
      if (range && !range.collapsed && range.commonAncestorContainer.isConnected) {
        const cursor = range.cloneRange()
        cursor.collapse(false)
        rich?.focus({ preventScroll: true })
        restoreRange(cursor)
      } else rich?.focus({ preventScroll: true })
    }
  }
  inlineSession = dispose
  mount()
  document.querySelector('#format')?.replaceChildren()
  document.getSelection()?.removeAllRanges()
  const root = document.querySelector('#workspace')!
  observer.observe(root, { childList: true, subtree: true })
  if (!root.contains(panel) && document.querySelector('#peek'))
    observer.observe(document.querySelector('#peek')!, { childList: true, subtree: true })
  ask.focus({ preventScroll: true })
  requestAnimationFrame(() => {
    if (panel.isConnected) panel.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  return dispose
}

export function writer(sel: Selection, skill = '', instruction = '', auto = false) {
  const p: Page = S.doc.pages[sel.page]
  if (!p) return
  if (S.team.info.aiBlocked[p.id]) return toast('此页已关闭向第三方模型发送内容')
  if (!currentSelection(sel)) return toast('原文或权限已变化，请重新选择')
  if (!S.team.canEdit(p)) return void S.team.ai.chat(sel, { prompt: instruction })
  if (!active('writing')) return void settings()
  closeInlineWriter()
  const anchor = anchorFor(sel)
  const original = div('bl-quote', sel.text)
  original.hidden = !sel.text
  const preview = div('bl-preview bl-answer')
  preview.hidden = true
  const ask: HTMLTextAreaElement = elText(
    instruction,
    sel.empty
      ? '你想写什么？'
      : anchor
        ? skill
          ? skillName(skill) + ' · 添加要求，或直接发送'
          : '让 AI 编辑选区，输入 @ 引用页面'
        : '描述想怎样修改，或选择一项技能',
    anchor ? 1 : 2,
  )
  const scope = sel.empty
    ? '只发送你的指令'
    : '仅发送' + (sel.all ? '本页所选文本' : '选区') + ' · ' + Array.from(sel.text).length + ' 字'
  const status = sub(scope)
  status.setAttribute('role', 'status')
  const panel = h('section', { class: 'bl-inline-writer', 'aria-label': '使用 AI 编辑' })
  let dismissWriter: (restore?: boolean) => void = () => closeModal()
  const openChat = () => {
    if (controller) return
    const prompt = (output ? '根据这份草稿继续修改：\n' + output + '\n' : '') + ask.value
    dismissWriter()
    void S.team.ai.chat(sel, {
      prompt,
      pages: [...references],
    })
  }
  const choices = div('bl-chiprow'),
    actions = div('bl-actions'),
    toolbar = row()
  const live = () => ask.isConnected && (!anchor || (S.peekId || S.pageId) === sel.page)
  let generation = 0
  let controller: AbortController | undefined,
    output = '',
    model = active('writing'),
    done = false,
    current = skill,
    previous = ''

  function resizeField() {
    if (!anchor) return
    ask.style.height = 'auto'
    ask.style.height = Math.min(148, Math.max(26, ask.scrollHeight)) + 'px'
  }
  const references = new Set<string>()
  const refBar = div('bl-chiprow bl-writer-refs')
  function showRefs(refresh = true) {
    refBar.replaceChildren()
    for (const id of references) {
      const chip = btn(
        'page',
        title(S.doc.pages[id]),
        () => {
          if (controller) return
          references.delete(id)
          showRefs()
          ask.focus()
        },
        'btn small bl-chip',
        '移除参考页面',
      )
      chip.append(icon('x', 13))
      chip.setAttribute('aria-label', '移除参考页面 · ' + title(S.doc.pages[id]))
      chip.disabled = !!controller
      refBar.append(chip)
    }
    if (refresh && !done && !controller)
      status.textContent = references.size
        ? (sel.empty ? '你的指令' : '选区 ' + Array.from(sel.text).length + ' 字') +
          ' · ' +
          references.size +
          ' 个参考页面'
        : scope
  }
  function addReference(typed = false) {
    if (controller) return
    mention(
      ask,
      references,
      (id) => {
        if (references.size >= 40) return toast('最多引用 40 个页面')
        references.add(id)
        showRefs()
      },
      typed,
    )
  }
  function showSkills(target: HTMLElement) {
    if (controller) return
    const commands = presets.map((s) =>
      item('bulb', s.name, () => {
        ask.value = ask.value.replace(/[\/／]$/, '')
        void generate(s.id, Boolean(output))
      }),
    )
    if (sel.text)
      commands.push(
        ...[
          ['translate', '翻译', '翻译成英文'],
          ['tone', '调整语气', '改为简练、自然的口吻'],
        ].map(([id, name, cmd]) =>
          item('language', name, () => {
            current = id
            ask.value = cmd
            ask.focus()
            resizeField()
          }),
        ),
      )
    else
      for (const text of ['起草一份项目计划', '帮我列一份大纲', '根据参考页面提炼重点'])
        commands.push(
          item('pen', text, () => {
            ask.value = text
            ask.focus()
            resizeField()
          }),
        )
    pop(target, [label('技能'), commands, line(), item('settings', '管理技能', () => settings('技能'))], {
      width: 226,
      sheet: true,
    })
  }
  const inlineControls = (select: HTMLButtonElement, busy: boolean, effort: HTMLButtonElement | null) => {
    const reference = ib('at', '添加参考页面', () => addReference())
    const commands = ib('grid', '选择写作技能', (_: Event, t: HTMLElement) => showSkills(t))
    const more = ib('more', '更多写作选项', (_: Event, t: HTMLElement) => {
      pop(
        t,
        [
          label('写作模型'),
          select,
          ...(effort ? [label('思考强度'), effort] : []),
          line(),
          item('panelRight', '在对话中打开', openChat),
          item('x', '放弃', () => dismissWriter(true)),
        ],
        { width: 228, sheet: true, cls: 'bl-writer-options' },
      )
    })
    const submit = busy
      ? ib('x', '停止生成', (e: MouseEvent, b: HTMLElement) => {
          if (b.isConnected && e.detail < 2) controller?.abort()
        }, 'bl-stop')
      : ib(
          'arrow',
          output ? '继续修改' : '发送写作指令',
          (e: MouseEvent, b: HTMLElement) => {
            if (b.isConnected && e.detail < 2) void generate(current, Boolean(output))
          },
          'bl-submit',
        )
    for (const el of [reference, commands, more]) el.disabled = busy
    toolbar.replaceChildren(reference, commands, more, submit)
    ask.disabled = busy
    showRefs(false)
  }

  function controls(busy = false) {
    const chooseModel = (v: import('./chat-drafts').ChatModel) => {
      model = v
      controls()
    }
    const select = picker('writing', model, chooseModel)
    const effort = effortPicker('writing', model, chooseModel)
    if (effort) effort.disabled = busy
    select.disabled = busy
    select.setAttribute('aria-label', '写作模型 · ' + (model?.model || '未配置'))
    if (anchor) inlineControls(select, busy, effort)
    else
      toolbar.replaceChildren(
        select,
        ...(effort ? [effort] : []),
        grow(),
        busy
          ? button('停止', () => controller?.abort(), 'btn border', 'x')
          : action(output ? '继续修改' : '发送', () => generate(current, Boolean(output)), 'arrow'),
      )
    actions.replaceChildren()
    if (done && output && !busy) {
      // A pending write check may finish after this writer was closed or
      // a different revision was requested. Apply only the approved result.
      const revision = generation, result = output
      const apply = (mode: ApplyMode) => applyResult(sel, result, mode, dismissWriter,
        () => live() && done && !controller && revision === generation)
      const editable = S.team.canEdit(p)
      if (sel.text && current !== 'explain' && output !== sel.text) {
        let showing = false
        const diff = quiet('查看差异', () => {
          showing = !showing
          diff.querySelector('span')?.replaceChildren(showing ? '只看结果' : '查看差异')
          preview.classList.toggle('bl-diff', showing)
          if (showing)
            preview.replaceChildren(
              ...textDifference(sel.text, output).map((part) =>
                part.style === 'same' ? document.createTextNode(part.text) : h(part.style, '', part.text),
              ),
            )
          else preview.textContent = output
          preview.scrollTop = 0
        })
        actions.append(diff)
      }
      if (editable) {
        if (current !== 'explain' && (!sel.all || sel.blocks.length === p.blocks.length))
          actions.append(
            action(
              sel.empty ? '插入' : '替换选区',
              () => apply('replace'),
              'check',
            ),
          )
        if (!sel.empty)
          actions.append(
            button('插入下方', () => apply('below'), 'btn border', 'down'),
          )
      }
      if (S.team.role(p) >= 2 && sel.text && sel.blocks.length === 1)
        actions.append(quiet('作为建议', () => apply('suggest')))
      actions.append(
        quiet('复制', () => copyText(output), 'duplicate'),
        quiet('重试', () => generate(current, false, true), 'refresh'),
        quiet('放弃', () => dismissWriter(true)),
      )
    }
    choices.hidden = busy || done
  }
  async function generate(which: string, follow = false, retry = false) {
    if (controller || !live()) return
    if ((!which || (follow && which === current)) && !ask.value.trim() && !retry) {
      ask.focus()
      return
    }
    const question = retry ? previous : ask.value.trim()
    const prompt =
      follow && !retry ? '根据上一次的草稿继续修改：\n' + output + '\n新要求：' + question : question
    if (!prompt && !sel.text) {
      ask.focus()
      return
    }
    const saved = { output, previous, current, input: ask.value }
    generation++
    previous = prompt
    current = which
    done = false
    output = ''
    controller = new AbortController()
    controls(true)
    status.textContent = '正在生成…'
    preview.hidden = false
    preview.textContent = ''
    preview.classList.remove('bl-diff')
    preview.classList.add('bl-thinking')
    // Retrying the last request does not consume a newly typed follow-up.
    if (!retry) ask.value = ''
    resizeField()
    try {
      await clean()
      if (controller.signal.aborted || !live()) throw new DOMException('已停止', 'AbortError')
      if (!currentSelection(sel) || [...references].some((id) => !availableSource(S.doc.pages[id])))
        throw Error('原文或参考页面已变化，请核对后再发送')
      const response = await stream(
        {
          ...model,
          originPage: p.id,
          mode: 'writing',
          skill: which,
          prompt,
          selected: sel.text,
          textSelection: textSelection(sel),
          pages: [...references],
        },
        controller.signal,
        (full) => {
          preview.classList.remove('bl-thinking')
          preview.textContent = full
          preview.scrollTop = preview.scrollHeight
        },
      )
      if (controller.signal.aborted || !live()) throw new DOMException('已停止', 'AbortError')
      output = writingAnswer(response.answer)
      preview.textContent = output
      preview.scrollTop = 0
      done = true
      status.textContent = skillName(which) + ' · ' + Array.from(output).length + ' 字'
      ask.placeholder = '继续修改或提出新要求'
    } catch (error) {
      const failure = aiFailure(error)
      status.textContent = failure.aborted ? '已停止，未修改原文' : failure.message
      output = saved.output
      previous = saved.previous
      current = saved.current
      done = !!output
      preview.hidden = !done
      preview.textContent = output
      ask.value = saved.input
    } finally {
      preview.classList.remove('bl-thinking')
      controller = undefined
      controls()
      resizeField()
      if (anchor && panel.isConnected) {
        if (
          !document.activeElement ||
          document.activeElement === document.body ||
          panel.contains(document.activeElement)
        )
          ask.focus({ preventScroll: true })
        if (done && panel.getBoundingClientRect().top >= 0)
          panel.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
  }
  const presets = sel.text
    ? [
        ...skills(),
        ...cfg.skills.filter(s =>
          ['summary', 'shorten', 'longer', 'todos', 'continue'].includes(s.id),
        ),
      ]
    : []
  choices.append(...presets.map((s) => button(s.name, () => generate(s.id), 'btn border small')))
  if (sel.text)
    choices.append(
      quiet('翻译', () => {
        ask.value = '翻译成英文'
        current = 'translate'
        ask.focus()
      }),
      quiet('调整语气', () => {
        ask.value = '改为简练、自然的口吻'
        current = 'tone'
        ask.focus()
      }),
    )
  if (anchor)
    ask.oninput = (e: Event) => {
      const event = e as InputEvent
      resizeField()
      if (event.isComposing) return
      if (event.data === '@' || event.data === '＠') addReference(true)
      if (ask.value === '/' || ask.value === '／') showSkills(ask)
    }
  ask.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      stop(e)
      if (!e.repeat) void generate(current, Boolean(output))
    }
  }
  controls()
  if (anchor) {
    const cancel = ib('x', '关闭写作框', () => dismissWriter(true), 'bl-writer-close')
    const prompt = div(
      'bl-inline-input',
      btn(null, face('dawn', 24), openChat, 'bl-inline-face', '在对话中打开'),
      ask,
      toolbar,
    )
    panel.append(refBar, preview, actions, prompt, div('bl-inline-status', status, grow(), cancel))
    dismissWriter = showInline(sel, panel, ask, anchor, () => controller?.abort())
    resizeField()
    if (auto) void generate(skill)
    return
  }
  const head = row(
    span('bl-spark', icon('sparkles', 21)),
    flex(h('strong', '', skillName(skill))),
    ib('panelRight', '在对话中打开', openChat),
    ib('x', '放弃', closeModal),
  )
  modal([div('bl-stack bl-writer', head, original, preview, status, actions, choices, ask, toolbar)], {
    width: 560,
    cls: 'bl-modal',
    focus: ask,
    title: '使用 AI 编辑',
    close: () => controller?.abort(),
  })
  if (auto) void generate(skill)
}
// Capture only a selection inside the visible document. Ranges from the
// composer, page titles, other panels or stale documents are never attached.
export function currentTextSelection(): Selection | undefined {
  const s = window.getSelection()
  if (!s || s.isCollapsed || !s.rangeCount || S.team.public) return
  const range = s.getRangeAt(0)
  const node = range.commonAncestorContainer
  const el = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.rich')
  if (!el?.isConnected || !el.closest('#scroll,#peek') || el.closest('[inert],[hidden],[aria-hidden=true]')) return
  const id = el.closest<HTMLElement>('[data-doc]')?.dataset.doc
  if (!id || id !== (S.peekId || S.pageId) || !availableSource(S.doc.pages[id])) return
  const p: Page = S.doc.pages[id]
  const bid = el.closest<HTMLElement>('[data-bid]')?.dataset.bid
  const b = p?.blocks?.find((item) => item.id === bid)
  if (!p || !b || !supported.includes(b.type) || p.trash || S.team.role(p) < 1) return
  const selection = selected(p, [b], el, range)
  if (selection.text.trim()) return selection
}

type SelectionMenu = {
  root: HTMLElement
  bar: HTMLElement
  p?: Page
  b?: Block
  el: HTMLElement
  range: Range
  rect: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'width'>
  restoreBody?: (reason: string) => void
}
function placeSelection(root: HTMLElement, tools: HTMLElement, el: HTMLElement, rect: SelectionMenu['rect']) {
  const bounds = el.closest('.scroller')?.getBoundingClientRect()
  const vv = window.visualViewport
  const screenLeft = (vv?.offsetLeft || 0) + 6
  const screenTop = (vv?.offsetTop || 0) + 6
  const screenRight = screenLeft + (vv?.width || innerWidth) - 12
  const screenBottom = screenTop + (vv?.height || innerHeight) - 12
  const left = bounds?.width ? Math.max(screenLeft, bounds.left + 6) : screenLeft
  const right = bounds?.width ? Math.min(screenRight, bounds.right - 6) : screenRight
  const upper = bounds?.height ? Math.max(screenTop, bounds.top + 4) : screenTop
  const lower = bounds?.height ? Math.min(screenBottom, bounds.bottom - 4) : screenBottom
  tools.style.maxWidth = Math.max(0, right - left) + 'px'
  root.append(tools)
  const width = tools.offsetWidth, height = tools.offsetHeight
  const above = rect.top - height - 7
  const below = rect.bottom + 7
  const top = above >= upper || (below + height > lower && rect.top - upper > lower - rect.bottom) ? above : below
  tools.style.left = Math.max(left, Math.min(right - width, rect.left + (rect.width - width) / 2)) + 'px'
  tools.style.top = Math.max(upper, Math.min(lower - height, top)) + 'px'
}

export function selection({ root, bar, p, b, el, range, rect, restoreBody }: SelectionMenu) {
  if (!p || !b || !supported.includes(b.type)) return false
  if (!el.isContentEditable) {
    const canComment = S.team.role(p) >= 2
    const sel = selected(p, [b], el, range)
    const open = (suggest = false) => {
      root.replaceChildren()
      comments(p, b, sel.text, '', suggest, sel.offset)
    }
    const node = div(
      'format-bar',
      ib('duplicate', '复制选区', () => copyText(sel.text)),
      canComment ? btn('comment', '评论', () => open(), 'btn small') : null,
      canComment ? btn('pen', '建议编辑', () => open(true), 'btn small') : null,
      !availableSource(p)
        ? null
        : btn(
            'bulb',
            '询问 AI',
            () => {
              root.replaceChildren()
              writer(sel)
            },
            'btn small',
          ),
      ib('more', '区块操作', (_: unknown, target: HTMLElement) => S.blockMenu(p, b, target, { selection: sel })),
    )
    node.onmousedown = (e: MouseEvent) => e.preventDefault()
    placeSelection(root, node, el, rect)
    return true
  }
  const sel = selected(p, [b], el, range)
  if (!sel.text) return false
  const [first, bold, italic, underline, strike, code, link, color] = bar.children
  if (!color) return false
  const reset = () => root.replaceChildren()
  const cmd = (name: string) => {
    reset()
    if (!el.isConnected) return
    el.focus({ preventScroll: true })
    if (restoreRange(range)) document.execCommand(name)
  }
  color.replaceChildren(icon('font', 17))
  color.classList.add('bl-font')
  const more = ib('more', '区块操作', (_: unknown, target: HTMLElement) =>
    S.blockMenu(p, b, target, {
      selection: sel,
      close: restoreBody,
      format: [
        item('duplicate', '复制选区', () => copyText(sel.text)),
        item('clearFormat', '清除格式', () => cmd('removeFormat')),
        item('equation', '行内公式', () => equation(el, range, sel.text)),
        item('superscript', '上标', () => cmd('superscript')),
        item('subscript', '下标', () => cmd('subscript')),
        item('unlink', '移除链接', () => cmd('unlink')),
      ],
    }),
  )
  const aiAllowed = availableSource(p) && S.team.canEdit(p)
  const skillPicker = (_: MouseEvent, trigger: HTMLElement) => {
    const options = skills().map((skill) =>
      div(
        'bl-skill-option',
        item(null, skill.name, () => writer(sel, skill.id, '', true)),
        ib('pen', '自定义要求 · ' + skill.name, () => {
          dismiss()
          writer(sel, skill.id)
        }, 'tiny', 15),
      ),
    )
    pop(trigger, [
      item('boundlessAI', L('问星念笔记 AI', 'Ask AstraNoema AI'), () => S.team.ai.chat(sel)),
      options.length ? [line(), label('技能'), div('bl-skill-menu', options)] : null,
      line(),
      item('settings', '管理技能', () => settings('技能')),
    ], { cls: 'bl-selection-skills', width: 230, sheet: true, close: restoreBody })
  }
  const aiEdit = aiAllowed ? [
    btn(null, [span('bl-mini-ai', icon('sparkles', 14)), span('', 'AI 编辑')], () => {
      reset()
      writer(sel)
    }, 'btn small bl-ai-edit', '使用 AI 编辑'),
    ib('down', 'AI 技能', skillPicker, 'bl-skill-picker', 14),
    span('bl-format-divider'),
  ] : null
  const reaction = ib('smile', '添加表情回应', (_: unknown, t: HTMLElement) =>
    pop(
      t,
      row(
        ...reactions.slice(0, 6).map((key) =>
          reactionButton(key, async () => {
            dismiss()
            reset()
            await clean()
            await send('comment', { page: p.id, block: b.id, ...mentionQuote(b, sel.text, sel.offset), body: key })
            toast('已添加回应')
          }),
        ),
      ),
      { width: 262, close: restoreBody },
    ),
  )
  const tools = div(
    'format-bar bl-format bl-format-row',
    aiEdit,
    first,
    span('bl-format-divider'),
    bold, italic, underline, strike, code, link, color,
    span('bl-format-divider'),
    ib('comment', '评论', () => {
      reset()
      comments(p, b, sel.text, '', false, sel.offset)
    }),
    reaction,
    more,
  )
  tools.setAttribute('role', 'group')
  tools.setAttribute('aria-label', '选区操作')
  const name = first.querySelector('.truncate')
  first.removeAttribute('data-tip')
  first.className = 'btn small bl-text-type'
  first.append(icon('down', 13))
  if (name) {
    const labels: Record<string, string> = {
      text: '普通文本', h1: '一级标题', h2: '二级标题', h3: '三级标题',
      bullet: '无序列表', number: '有序列表', callout: '标注', todo: '待办',
    }
    name.textContent = labels[b.type] || '转换'
  }
  tools.onmousedown = (e: MouseEvent) => e.preventDefault()
  placeSelection(root, tools, el, rect)
  return true
}
export function blockItems(p: Page, b: Block, selection?: Selection) {
  if (!supported.includes(b.type) || !availableSource(p)) return []
  const source = selection ?? selected(p, [b])
  const ask = item('boundlessAI', L('问星念笔记 AI', 'Ask AstraNoema AI'), () => S.team.ai.chat(source))
  if (!S.team.canEdit(p)) return [ask]
  const availableSkills = skills()
  return [
    ask,
    item('pen', '使用 AI 编辑', () => writer(source)),
    availableSkills.length
      ? submenu('grid', '技能', () =>
          availableSkills.map((s) => item('bulb', s.name, () => writer(source, s.id, '', true))),
        )
      : null,
  ].filter(Boolean)
}
export function multi(p: Page, items: Block[]) {
  if (!availableSource(p) || !S.team.canEdit(p)) return toast('此页当前不可使用 AI 编辑')
  if (!items.some((b) => supported.includes(b.type))) return toast('请选择文字内容')
  const sel = selected(p, items)
  S.releaseBlocks()
  writer(sel)
}
export function pageItems(p: Page) {
  if (!availableSource(p)) return []
  const canDesign = () => S.team.canEdit(p) && S.team.info.canCreate && cfg.defaults.approval !== 'readonly'
  const ask = (prompt = '', layoutOnly = false) => {
    if (!availableSource(p) || (layoutOnly && !canDesign())) return toast('当前页面不可用于此操作')
    return S.team.ai.chat(undefined, { wholePage: p.id, pages: [p.id], prompt, layoutOnly })
  }
  const read = (skill: string, instruction: string) =>
    S.team.canEdit(p) ? writer(selected(p), skill, instruction) : ask(instruction || '请总结此页面')
  return [
    item('bulb', '用 AI 总结本页', () => read('summary', '')),
    item('language', '翻译此页面', () => read('translate', '翻译成英文')),
    item('panelRight', '向 AI 询问此页', () => ask()),
    canDesign() ? item('palette', '美化整页', () => ask('', true)) : null,
    S.team.canEdit(p) ? item('plus', '添加 AI 区块', () => aiBlock(p)) : null,
  ]
}
function aiBlock(p: Page, b?: Block, initial = 'summary', placement: Parameters<typeof S.putBlock>[3] = {}) {
  const allowed = () => availableSource(p) && S.team.canEdit(p)
  if (!allowed()) return toast('页面或权限已变化，无法插入 AI 区块')
  const kind = chooser(
    [
      ['summary', '本页摘要', { icon: 'text' }],
      ['todos', '提取待办', { icon: 'checkSquare' }],
      ['custom', '自定义', { icon: 'pen' }],
    ],
    initial,
    () => {},
    'AI 区块类型',
  )
  const prompt = elText('', '自定义生成要求', 3)
  box(
    '添加 AI 区块',
    [kind, prompt, sub('每次点击生成时会展示要发送的页面文本，可先预览再更新。')],
    action('插入区块', () => {
      const target = block('callout', '点击「生成」更新内容', {
        emoji: '✦',
        aiSpec: { kind: kind.value, prompt: prompt.value },
      })
      closeModal()
      if (!allowed()) return toast('页面或权限已变化，无法插入 AI 区块')
      if (b) S.putBlock(p, b, target, { ...placement, label: '添加 AI 区块' })
      else change('添加 AI 区块', () => p.blocks.push(target), true, p)
    }),
  )
}
function isWritingSpec(value: unknown): value is { kind: string; prompt?: string } {
  return !!value && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string' &&
    (!('prompt' in value) || typeof value.prompt === 'string')
}
export function decoration(p: Page, b: Block) {
  if ((!b.aiSpec && !b.agentId) || !availableSource(p)) return null
  const { agentId, aiSpec } = b
  if (typeof agentId === 'string' && agentId)
    return button('与嵌入的代理对话', () => S.team.ai.agentChat(agentId), 'btn border small', 'comment')
  if (agentId || !isWritingSpec(aiSpec) || !S.team.canEdit(p)) return null
  return button(
    '生成',
    async () => {
      if (!availableSource(p) || !S.team.canEdit(p)) return toast('原文或权限已变化，请重新选择')
      if (!active('writing')) return settings()
      const body = (page: Page) =>
        page.blocks.filter((x) => !x.aiSpec && !x.agentId && supported.includes(x.type))
      const sel = selected(p, body(p))
      const { id, type, html: before } = b
      const content = div('bl-preview')
      content.hidden = true
      const spec = { ...aiSpec }
      const prompt = elText(spec.prompt || '', '说明想提取的内容', 2)
      let ctrl: AbortController | undefined
      let closed = false
      let preview: { prompt: string; answer: string } | undefined
      function current() {
        if (closed || ctrl?.signal.aborted) throw new DOMException('已停止生成', 'AbortError')
        const live: Page = S.doc.pages[p.id]
        if ((S.peekId || S.pageId) !== p.id || !currentSelection(sel) || !S.team.canEdit(live))
          throw Error('页面或原文已变化，请重新打开区块')
        // A page summary also depends on newly inserted paragraphs and their order.
        const items = body(live)
        if (items.length !== sel.blocks.length || items.some((x, i) => x.id !== sel.blocks[i]))
          throw Error('原文已变化，请重新打开区块')
        const target = live.blocks.find((x) => x.id === id)
        const liveSpec = target?.aiSpec
        if (!target || !isWritingSpec(liveSpec) || target.agentId || target.type !== type || target.html !== before ||
          liveSpec.kind !== spec.kind || liveSpec.prompt !== spec.prompt)
          throw Error('区块已变化，请重新打开区块')
        return { live, target, liveSpec }
      }
      const cancel = quiet('停止', () => ctrl?.abort())
      cancel.hidden = true
      prompt.oninput = () => (submit.disabled = true)
      const run = action('生成预览', async () => {
        if (ctrl || closed) return
        if (!sel.text.trim() && !prompt.value.trim())
          throw Error(spec.kind === 'custom' ? '请填写生成要求' : '当前页面还没有可供 AI 处理的正文内容')
        const instruction = prompt.value
        ctrl = new AbortController()
        preview = undefined
        submit.disabled = true
        cancel.hidden = false
        prompt.disabled = true
        content.hidden = false
        content.textContent = ''
        try {
          await clean()
          current()
          const result = await stream(
            {
              ...active('writing'),
              mode: 'writing',
              originPage: p.id,
              selected: sel.text,
              prompt: instruction,
              skill: spec.kind === 'custom' ? '' : spec.kind,
            },
            ctrl.signal,
            (full) => {
              if (!closed && !ctrl?.signal.aborted) content.textContent = full
            },
          )
          current()
          if (prompt.value !== instruction) return
          preview = { prompt: instruction, answer: writingAnswer(result.answer) }
          submit.disabled = false
          content.textContent = preview.answer
        } catch (err) {
          if (!aiFailure(err).aborted) throw err
          content.textContent = '已停止生成，原区块保持不变'
        } finally {
          ctrl = undefined
          cancel.hidden = true
          prompt.disabled = false
        }
      })
      const submit = button('更新区块', async () => {
        const approved = preview
        if (!approved || ctrl || closed || approved.prompt !== prompt.value) return
        run.disabled = prompt.disabled = true
        try {
          await clean()
          current()
          await checkAiWrite(p.id)
          const { live, target, liveSpec } = current()
          closeModal()
          change(
            '更新 AI 区块',
            () => {
              liveSpec.prompt = approved.prompt
              target.html = inlineMarkdown(approved.answer).replaceAll('\n', '<br>')
            },
            true,
            live,
          )
        } finally {
          run.disabled = prompt.disabled = false
        }
      })
      submit.disabled = true
      box(
        '更新 AI 区块',
        [sub('将发送以下内容 · ' + sel.text.length + ' 字'), div('bl-quote', sel.text), prompt, content],
        [cancel, grow(), submit, run],
        480,
        false,
        () => {
          closed = true
          ctrl?.abort()
        },
      )
    },
    'btn small bl-block-action',
    'refresh',
  )
}
export function onKey(e: KeyboardEvent, p: Page, b: Block, el: HTMLElement) {
  if (e.isComposing || e.keyCode === 229 || !S.team.canEdit(p) || b.type === 'code') return false
  if (
    e.key === ' ' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey &&
    !(el.textContent || '').length && availableSource(p)
  ) {
    stop(e)
    writer(selected(p, [b]))
    return true
  }
  return false
}
export function onText(p: Page, b: Block, el: HTMLElement) {
  // Only one non-line-break character before the longest suffix (/skill)
  // matters. Trying a greedy prefix at every offset stalled long paragraphs.
  const suffix = (el.textContent || '').slice(-7)
  if (!/.[\/／](?:skill|技能)$/i.test(suffix) || !availableSource(p) || !S.team.canEdit(p)) return false
  const cut = suffix.endsWith('技能') ? 3 : 6
  pop(
    el,
    skills().map((s) =>
      item('bulb', s.name, () => {
        if (!availableSource(p) || !S.team.canEdit(p) || !p.blocks.includes(b)) return
        removeCommand(p, b, el, cut)
        writer(selected(p, [b]), s.id, '', true)
      }),
    ),
    { width: 222, above: true },
  )
  return true
}
function removeCommand(p: Page, b: Block, el: HTMLElement, cut: number) {
  const tmp = div('')
  tmp.innerHTML = cleanHTML(el.innerHTML)
  const walk = document.createTreeWalker(tmp, NodeFilter.SHOW_TEXT)
  const nodes: Node[] = []
  while (walk.nextNode()) nodes.push(walk.currentNode)
  for (const n of nodes.reverse()) {
    const s = n.textContent || ''
    n.textContent = s.slice(0, Math.max(0, s.length - cut))
    cut -= s.length
    if (cut <= 0) break
  }
  change('移除命令', () => (b.html = cleanHTML(tmp.innerHTML)), false, p)
  fillRich(el, b.html)
}
// The editor lays out and filters all commands together. Team-only actions
// keep their permission checks and side effects here.
const commands = [
  ['ai', '使用 AI 写作', 'Write with AI', 'pen', '写作 write'],
  ['summarize', 'AI 摘要区块', 'AI summary', 'summary', '总结 概要 summary'],
  ['todos', '提取待办区块', 'Extract action items', 'checkSquare', '任务 todos'],
  ['block', '自定义 AI 区块', 'Custom AI block', 'sparkles', 'custom'],
  ['agent', '添加代理对话', 'Agent chat', 'comment', '对话 助手 chat'],
  ['meeting', 'AI 会议速记', 'AI Meeting Notes', 'meetingNotes', '会议记录 速记员 录音 meeting notes'],
  ['build', '用 AI 创建数据库', 'Build a database with AI', 'database', '建库'],
]
const mathCommands = [['equation', '行内公式', 'Inline equation', 'equation', 'formula latex math 数学 公式']]
export function slash(p: Page, b: Block, typed: boolean) {
  const choose = (id: string, onInserted?: () => void) => {
    if (!S.team.canEdit(p) || S.doc.pages[p.id] !== p || !p.blocks.includes(b)) return
    if (id !== 'equation' && !availableSource(p)) return
    if (id === 'build' && !canEditStructure(p)) return
    // Keep the original block until the insertion dialog is confirmed.
    const placement = { replace: typed, source: { type: b.type, html: b.html }, onInserted }
    if (id === 'agent') return S.team.ai.embed(p, b, placement)
    if (id === 'summarize' || id === 'todos' || id === 'block')
      return aiBlock(p, b, id === 'todos' ? 'todos' : id === 'block' ? 'custom' : 'summary', placement)
    if (id === 'equation') {
      return queueMicrotask(() => {
        if (S.doc.pages[p.id] !== p || !p.blocks.includes(b) || b.html !== placement.source.html) return
        const el = document.querySelector<HTMLElement>(
          '[data-doc="' + p.id + '"] .block[data-bid="' + b.id + '"] .rich',
        )
        if (!el?.isContentEditable) return
        el.focus()
        const range = document.createRange()
        range.selectNodeContents(el)
        // Keep a typed slash intact until the dialog replaces its range.
        if (!typed) range.collapse(false)
        equation(el, range, '', undefined, onInserted)
      })
    }
    if (typed) change('输入 AI 命令', () => (b.html = ''), true, p)
    if (id === 'ai') writer(selected(p, [b]))
    else if (id === 'meeting') S.team.ai.meeting(p)
    else if (id === 'build') S.team.ai.build(p)
    onInserted?.()
  }
  const available = availableSource(p) && S.team.canEdit(p) ? [...mathCommands, ...commands] : mathCommands
  return available.filter(([id]) => id !== 'build' || canEditStructure(p)).map(([id, zh, en, icon, aliases]) => ({
    id, zh, en, icon, aliases, group: id === 'equation' ? 'advanced' : 'ai', run: (onInserted?: () => void) => choose(id, onInserted),
  }))
}
export const emptyChoices = (p: Page) => !availableSource(p) || !S.team.canEdit(p) ? [] : [
  ['bulb', '使用 AI 写作', () => writer(selected(p, [p.blocks[0]]))],
  ...(canEditStructure(p) ? [['table', '用 AI 创建数据库', () => S.team.ai.build(p)]] : []),
]
