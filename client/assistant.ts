import { S, title, change, editing, canEditStructure } from '../public/state.js'
import { availableDatabase, availableSource } from './ai-sources'
import { type Option, h, icon, div, span, grow, btn, item, input, toast, fail, closeModal, stop, isComposingInput } from '../public/ui.js'
import { parseCell, setCell, empty, display, column, readOnly, same, clone, type ModelColumn, type ModelDatabase } from '../public/model.js'
import { plain } from '../public/rich.js'
import { functionNames, compileFormula } from '../public/formula.js'
import { type Page, checkAiWrite } from './net'
import { writingAnswer } from './writing-answer'
import { aiFailure, cfg, primeSettings, settings, stream, active, needModel } from './ai-config'
import {
  action,
  button,
  quiet,
  sub,
  stack,
  flex,
  row,
  chooser,
  clean,
  box,
  hide,
  elText,
  check,
} from './widgets'
import { chat, historyChat, chatPage, inChatPage, leaveChatPage, backToNote,
  agents, embed, agentChat, agentEditor, meeting, voice, warmChat } from './features'
import {
  selection,
  currentTextSelection,
  closeInlineWriter,
  multi,
  slash,
  onKey,
  onText,
  blockItems,
  emptyChoices,
  pageItems,
  decoration,
} from './inline'

function build(p?: Page) {
  if (p && (!availableSource(p) || !S.team.canEdit(p) || !canEditStructure(p))) return toast('当前页面不可用于此操作')
  return chat(undefined, {
    prompt: p ? '请在当前页面创建一个数据库，包含' : '请创建一个独立的数据库，包含',
    pages: p ? [p.id] : [],
  })
}
// Both the source database and the page hosting a linked view must allow AI.
function databaseAllowed(ctx: FillContext) {
  return !!ctx.db && S.doc.dbs[ctx.db.id] === ctx.db && availableDatabase(ctx.db.id) && availableSource(ctx.p)
}
function canDesignView(ctx: FillContext) {
  return databaseAllowed(ctx) && !ctx.configLocked && !ctx.locked && !ctx.db.locked &&
    !S.team.info.schemaLocked[ctx.db.id] && (S.team.info.dbRoles[ctx.db.id] ?? 5) >= 4
}
type FillContext = {
  db: ModelDatabase & { locked?: boolean }
  p: Page
  b?: { id: string }
  rows?: Page[]
  locked?: boolean
  configLocked?: boolean
}
function fill(ctx: FillContext, c: ModelColumn) {
  if (!canFill(ctx, c)) return toast('数据库或权限已变化，请重新选择')
  const db = ctx.db,
    source = ctx.rows || db.order.map((id: string) => S.doc.pages[id])
  const pool: Page[] = source.filter(
    (p: Page) => availableSource(p) && p.db === db.id && S.team.canEdit(p),
  )
  const stored = (p: Page): unknown => (c.type === 'title' ? p.title : p.props[c.id])
  const selected = ctx.b && S.rows.get(ctx.b.id)
  const ids = new Set<string>(
    selected?.size
      ? [...selected]
      : pool
          .filter((p) => empty(stored(p)))
          .slice(0, 5)
          .map((p) => p.id),
  )
  const overwrite = check('允许覆盖已有值', false)
  const field = chooser(
    [
      ['title', '标题', { icon: 'type' }],
      ['text', '标题与正文', { icon: 'page' }],
      ...db.columns
        .filter((col) => col.type !== 'file' && col.id !== c.id && col.type !== 'title')
        .map<Option>((col) => ['col:' + col.id, col.name]),
    ],
    'title',
    () => {
      results.clear()
      draw()
    },
    '资料来源',
  )
  const rules: Record<string, string> = {
    ...(c.type === 'title' ? { 标题: '拟一个简洁明确的单行标题，只输出标题本身。' } : {}),
    摘要: '用一句话概括，不超过 50 字。',
    提取要点: '提取三个要点，每行一条。',
    关键词: '提取最多五个关键词。',
    翻译: '将内容翻译成英文。',
    分类: '根据材料选择最匹配的类别。',
    提取数字: '提取最相关的数字，只给出数字。',
    提取日期: '提取日期，格式为 YYYY-MM-DD。',
    判断: '判断是否已完成，只给出 true 或 false。',
    提取: '提取对应的值。',
    自定义: '',
  }
  const defaults: Record<string, string> = {
    title: '标题',
    text: '摘要',
    number: '提取数字',
    date: '提取日期',
    check: '判断',
    select: '分类',
    status: '分类',
    multi: '关键词',
  }
  const initial = defaults[c.type] || '提取'
  const prompt = elText(rules[initial], '填写规则', 2)
  const preset = chooser(
    Object.keys(rules).map((k) => [k, k]),
    initial,
    (k: string) => {
      prompt.value = rules[k]
      results.clear()
      draw()
      if (!prompt.value) prompt.focus()
    },
    '填写模板',
  )
  prompt.oninput = () => {
    preset.value = '自定义'
    results.clear()
    draw()
  }
  const query = input('', '在记录中查找', () => {
    limit = 50
    draw()
  })
  let limit = 50
  const list = div('bl-sources')
  const status = sub()
  type Suggestion = { old: unknown; value: ReturnType<typeof parseCell>; source: string; label: string }
  const results = new Map<string, Suggestion>()
  let running = false,
    closed = false,
    ctrl: AbortController | undefined
  function material(p: Page): string {
    if (field.value === 'title') return title(p)
    if (field.value === 'text') return title(p) + '\n' + p.blocks.map((b) => plain(b.html)).join('\n')
    return display(S.doc, p, column(db, field.value.slice(4)))
  }
  function draw() {
    const y = list.scrollTop
    list.replaceChildren()
    const filtered = pool.filter((p) => title(p).toLowerCase().includes(query.value.toLowerCase().trim()))
    for (const p of filtered.slice(0, limit)) {
      const result = results.get(p.id)
      const value = result?.label ?? (display(S.doc, p, c) || '空')
      list.append(
        row(
          flex(
            check(title(p), ids.has(p.id), (on: boolean) => {
              if (on) ids.add(p.id)
              else ids.delete(p.id)
              summary()
            }),
          ),
          flex(span(result ? 'bl-success' : 'bl-sub', value)),
        ),
      )
    }
    if (filtered.length > limit)
      list.append(
        quiet('显示更多记录', () => {
          limit += 50
          draw()
        }),
      )
    if (!filtered.length) list.append(sub('没有符合条件且可用 AI 的记录。'))
    if (running) list.querySelectorAll('input').forEach((i: HTMLInputElement) => (i.disabled = true))
    list.scrollTop = y
    summary()
  }
  function summary() {
    const n = eligible().length
    const ready = eligible().filter((p) => results.has(p.id)).length
    status.textContent =
      '已选 ' +
      ids.size +
      ' 行 · ' +
      (running ? '生成中 ' + results.size + ' / ' + n : '预计 ' + n + ' 次请求 · 可写入 ' + ready + ' 条')
    submit.disabled = running || !ready
    for (const input of [field, preset, prompt, overwrite.querySelector('input')!]) input.disabled = running
    end.hidden = !running
    all.disabled = clear.disabled = running
  }
  function eligible() {
    return pool.filter((p) => ids.has(p.id) && (overwrite.querySelector('input')?.checked || empty(stored(p))))
  }
  const run = action('生成预览', async () => {
    if (running) return
    const profile = needModel('writing')
    const rows = eligible()
    if (!rows.length) throw Error('请选择记录，非空字段需允许覆盖')
    if (rows.length > 100) throw Error('请分批生成，每批最多 100 行')
    if (!prompt.value.trim()) throw Error('请填写生成规则')
    running = true
    ctrl = new AbortController()
    results.clear()
    draw()
    try {
      const choices = c.options?.map(x => x.name) || []
      for (const p of rows) {
        if (!canFill(ctx, c) || !availableSource(p) || !S.team.canEdit(p))
          throw Error('记录或权限已变化，请重新选择')
        const source = material(p)
        // A peer may change this cell while the response is in flight.
        const old = clone(stored(p))
        const result = await stream(
          {
            ...profile,
            originPage: p.id,
            skill: 'fill',
            mode: 'writing',
            prompt:
              prompt.value +
              ' 目标字段类型 ' +
              c.type +
              (choices.length ? '。仅从以下选项中选择：' + choices.join('、') : '') +
              (c.type === 'multi' ? '。多个选项用英文逗号分隔。' : ''),
            selected: source,
          },
          ctrl.signal,
          () => {},
        )
        const text = writingAnswer(result.answer).trim()
        const raw = c.type === 'title' ? text.replace(/\s*[\r\n]+\s*/g, ' ') : text
        const value = parseCell(S.doc, c, raw, { add: false })
        if (
          empty(value) ||
          (c.type === 'check' && !/^(true|false|1|0|y|n|yes|no|是|否|完成|已完成|未完成|已勾选|未勾选|checked|unchecked|✓|✔|☑|☐)$/i.test(raw)) ||
          (['select', 'multi', 'status'].includes(c.type) && [value].flat().some(x => typeof x !== 'string' || !choices.includes(x)))
        )
          throw Error('模型返回了无法用于「' + c.name + '」的值，请调整填写规则')
        results.set(p.id, { old, value, source, label: raw })
        draw()
      }
    } catch (e) {
      if (aiFailure(e).aborted) toast('已停止，可以核对已生成的部分')
      else throw e
    } finally {
      running = false
      draw()
    }
  })
  function readyRows() {
    return eligible().flatMap(({ id }) => {
      const result = results.get(id)
      return result ? [{ id, result }] : []
    })
  }
  const submit = button('写入选中项', async () => {
    const rows = readyRows()
    if (!rows.length) throw Error('请先生成选中行的预览')
    const current = () => {
      if (closed) return false
      const now = readyRows()
      if (running || now.length !== rows.length || rows.some(({ id, result }, i) => id !== now[i].id || result !== now[i].result))
        throw Error('选中项或预览已变化，请重新确认')
      return true
    }
    await clean()
    if (!current()) return
    await checkAiWrite(db.page, ...rows.map(({ id }) => id))
    if (!current()) return
    const live = S.doc.dbs[db.id]
    if (!canFill(ctx, c) || !same(column(live, c.id), c)) throw Error('字段或权限已更新，请重新生成')
    for (const { id, result } of rows) {
      const target = S.doc.pages[id]
      if (
        !target ||
        !S.team.canEdit(target) ||
        target.db !== db.id ||
        target.trash ||
        !availableSource(target) ||
        S.team.columnLocked(ctx, c) ||
        !same(stored(target), result.old) ||
        result.source !== material(target)
      )
        throw Error('记录已变化，未写入。请重新生成')
    }
    closeModal()
    change(
      'AI 自动填充',
      () =>
        rows.forEach(({ id, result }) => setCell(S.doc, S.doc.pages[id], column(live, c.id), result.value)),
      true,
      S.doc.pages[rows[0].id],
    )
    await clean()
    toast('已更新 ' + rows.length + ' 条记录', '撤销', () => S.team.undo())
  })
  const end = quiet('停止', () => ctrl?.abort())
  const all = quiet('全选', () => {
    pool
      .filter((p) => title(p).toLowerCase().includes(query.value.toLowerCase().trim()))
      .forEach((p) => ids.add(p.id))
    draw()
  })
  const clear = quiet('清空', () => {
    ids.clear()
    draw()
  })
  overwrite.onchange = summary
  draw()
  box(
    'AI 自动填充 · ' + c.name,
    [
      row(flex('仅发送选中行的这个字段'), field),
      row(preset, flex(prompt)),
      pool.length > 12 ? query : null,
      row(overwrite, grow(), all, clear),
      list,
      status,
    ],
    [end, grow(), run, submit],
    560,
    false,
    () => {
      closed = true
      ctrl?.abort()
    },
  )
}
function isColumn(c: Partial<ModelColumn>): c is ModelColumn {
  return typeof c.id === 'string' && typeof c.name === 'string' && typeof c.type === 'string'
}
function canFill(ctx: FillContext, c: Partial<ModelColumn>): c is ModelColumn {
  return (
    isColumn(c) &&
    databaseAllowed(ctx) &&
    !ctx.locked && !ctx.db.locked && (S.team.info.dbRoles[ctx.db.id] ?? 5) >= 3 &&
    !S.team.columnLocked(ctx, c) &&
    !readOnly.includes(c.type) &&
    !['file', 'relation', 'person'].includes(c.type)
  )
}
function columnItems(ctx: FillContext, c: Partial<ModelColumn>) {
  if (!canFill(ctx, c)) return []
  return item('sparkles', 'AI 自动填充', () => fill(ctx, c), icon('right', 14))
}
function databaseTools(ctx: FillContext) {
  const { db } = ctx
  if (!databaseAllowed(ctx) || ctx.locked) return {}
  const columns = db.columns.filter(c => canFill(ctx, c))
  const canAutomate = !ctx.configLocked && S.team.info.canCreate && S.team.info.dbRoles[db.id] === 5
  function automation() {
    const existing = cfg.agents.filter(
      a => a.owner && 'trigger' in a && typeof a.trigger === 'string' && a.trigger !== 'manual' &&
        Array.isArray(a.dbs) && a.dbs.includes(db.id),
    )
    return [
      item('plus', '新建自动化', () => agentEditor({ trigger: 'record', dbs: [db.id] })),
      item('routine', '安排定时任务', () => agentEditor({ trigger: 'schedule', dbs: [db.id] })),
      existing.map(a => item('bolt', a.name, () => agentEditor(a), 'enabled' in a && a.enabled ? '已启用' : '已暂停')),
      item('settings', '管理代理与任务', () => settings('代理与任务')),
    ]
  }
  return {
    columns,
    fill: columns.length ? (c: Partial<ModelColumn>) => canFill(ctx, c) && fill(ctx, c) : undefined,
    automation: canAutomate ? automation : undefined,
  }
}
function formula(ctx: FillContext, c: Pick<ModelColumn, 'id'>, control: HTMLTextAreaElement, draw: () => void) {
  if (!canDesignView(ctx)) return null
  const q = input('', '描述要计算的结果，例如「数量乘以单价」')
  const result = div('bl-text'),
    details = h(
      'details',
      'bl-formula',
      h('summary', '', icon('sparkles', 16), ' 使用 AI 生成、解释或修复公式'),
    )
  const apply = button('采用公式', () => {
    if (!canDesignView(ctx)) return toast('数据库或权限已变化，请重新选择')
    control.value = result.textContent
    draw()
    control.focus()
  })
  apply.hidden = true
  let ctrl: AbortController | undefined
  const stopButton = quiet('停止', () => ctrl?.abort())
  stopButton.hidden = true
  const explainButton = button('解释', () => request(true))
  const fixButton = action('生成 / 修复', () => request())
  const request = async (explain = false) => {
    if (ctrl) return
    if (!canDesignView(ctx)) return toast('数据库或权限已变化，请重新选择')
    const model = active('writing')
    if (!model) throw Error('请先在 AI 与模型中配置模型')
    apply.hidden = true
    const context =
      '可用属性 ' +
      ctx.db.columns
        .filter(x => x.id !== c.id)
        .map(x => x.name)
        .join('、') +
      '\n可用函数 ' +
      functionNames.join('、') +
      '\n当前公式 ' +
      control.value
    ctrl = new AbortController()
    const observing = document.querySelector('#dialog')!
    const observer = new MutationObserver(() => {
      if (!observing.contains(details)) ctrl?.abort()
    })
    observer.observe(observing, { childList: true })
    const before = control.value
    explainButton.disabled = fixButton.disabled = q.disabled = true
    stopButton.hidden = false
    try {
      const answer = await stream(
        {
          ...model,
          originPage: ctx.db.page,
          mode: 'writing',
          skill: explain ? 'explain' : 'formula',
          selected: context,
          prompt: q.value.trim() || (explain ? '解释当前公式' : '修复当前公式'),
        },
        ctrl.signal,
        (t) => (result.textContent = t),
      )
      if (!explain && control.value === before) {
        const raw = writingAnswer(answer.answer).trim().replace(/^```\w*\s*|\s*```$/g, '').replace(/^`([^`\n]+)`$/, '$1').trim()
        result.textContent = raw
        try {
          compileFormula(raw)
          apply.hidden = false
        } catch (err) {
          apply.hidden = true
          result.textContent = raw + '\n\n⚠️ 公式语法校验未通过：' + aiFailure(err).message
        }
      }
    } catch (err) {
      if (!aiFailure(err).aborted) throw err
      result.textContent = '已停止'
    } finally {
      ctrl = undefined
      observer.disconnect()
      stopButton.hidden = true
      explainButton.disabled = fixButton.disabled = q.disabled = false
    }
  }
  control.addEventListener('input', () => (apply.hidden = true))
  q.oninput = () => (apply.hidden = true)
  details.append(
    stack(sub('只发送字段名、函数名和当前公式'), q, row(explainButton, fixButton, stopButton, apply), result),
  )
  return details
}
function databaseItems(ctx: FillContext) {
  if (!databaseAllowed(ctx)) return []
  const ask = (design = false) => {
    if (!databaseAllowed(ctx) || (design && !canDesignView(ctx))) return toast('数据库或权限已变化，请重新选择')
    return chat(undefined, { dbs: [ctx.db.id], prompt: design ? '请为这个数据库设计一个新的视图，用于' : '' })
  }
  return [
    item('bulb', '向 AI 询问这个数据库', () => ask()),
    canDesignView(ctx) ? item('grid', '用 AI 设计视图', () => ask(true)) : null,
  ]
}
function contextChanged() {
  document.querySelectorAll('[data-pane="chat"]').forEach((el) => el.dispatchEvent(new Event('bl:page-change')))
}
function onVisit(p?: Page) {
  closeInlineWriter()
  contextChanged()
  if (!p || !document.body.classList.contains('bl-team')) return
  document.querySelector('#bl-home-ai')?.remove()
  queueMicrotask(() => {
    if (
      !availableSource(p) ||
      S.doc.home !== p.id ||
      S.pageId !== p.id ||
      p.database ||
      document.querySelector('#bl-home-ai')
    )
      return
    const el = btn('bulb', '询问 AI', () => chat(), 'btn small subtle', '添加来源并提问')
    el.id = 'bl-home-ai'
    document.querySelector('#scroll .doc-options')?.append(el)
  })
}
function ready() {
  void primeSettings().catch(fail)
  const openFromPage = () => {
    const sel = currentTextSelection()
    document.querySelector('#format')?.replaceChildren()
    void chat(sel)
  }
  const floating = btn(
    'boundlessAI',
    null,
    () => {
      if (document.querySelector('[data-pane="chat"]')) hide()
      else openFromPage()
    },
    'bl-floating-ai',
    '与 AI 对话',
    36,
  )
  // Keep the live selection through click without keeping a second copy
  // of the user's text when a drag or pointer cancellation aborts the click.
  floating.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.button === 0 && window.getSelection()?.isCollapsed === false) event.preventDefault()
  })
  floating.addEventListener('pointerenter', warmChat, { once: true })
  floating.addEventListener('focus', warmChat, { once: true })
  floating.setAttribute('aria-label', '与 AI 对话')
  document.querySelector('#workspace')!.append(floating)
  document.addEventListener(
    'keydown',
    (e) => {
      const shortcut = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'j'
      if (!shortcut && e.key !== 'Escape') return
      if (e.isComposing || e.keyCode === 229 || isComposingInput(e.target) || e.defaultPrevented) return
      if (document.querySelector('#dialog > *, #pop > *, .pick-layer:not(.pick-leaving)')) return
      const inPeek = S.peekId && e.target instanceof Element && e.target.closest('#peek')
      if (shortcut) {
        if (e.ctrlKey && inPeek) return
        stop(e)
        const field = document.querySelector<HTMLElement>('.bl-pane:not(.bl-reading-link) .bl-prompt')
        if (field) field.focus()
        else openFromPage()
        return
      }
      if (e.key === 'Escape') {
        if (document.querySelector('.simple-table.axis-dragging, .db-vgrid.prop-moving, body.resizing')) return
        if (closeInlineWriter(true)) {
          stop(e)
          return
        }
        const preview = document.querySelector<HTMLButtonElement>(
          '#main > .bl-draft-stage .bl-draft-head button, #workspace .bl-pane > .bl-draft-stage .bl-draft-head button',
        )
        if (preview) {
          stop(e)
          preview.click()
          return
        }
        if (document.querySelector('#format .bl-format')) {
          document.querySelector('#format')?.replaceChildren()
          return
        }
        if (!inPeek && document.querySelector('#workspace .bl-pane')) {
          stop(e)
          if (inChatPage()) backToNote()
          else hide()
        }
      }
    },
    true,
  )
  onVisit(editing())
}
function reset(keepChat = false) {
  closeInlineWriter()
  if (!keepChat) {
    hide(true)
    document.dispatchEvent(new Event('bl:clear-chat-drafts'))
  }
  document.querySelector('#format')?.replaceChildren()
}
export const assistant = {
  ...{
    onText,
    onKey,
    settings,
    chat,
    historyChat,
    chatPage,
    inChatPage,
    leaveChatPage,
    selection,
    blockItems,
    emptyChoices,
    pageItems,
    slash,
    multi,
    decoration,
  },
  availableSource,
  agents,
  embed,
  agentChat,
  agentEditor,
  meeting,
  voice,
  build,
  formula,
  columnItems,
  databaseTools,
  databaseItems,
  ready,
  contextChanged,
  onVisit,
  reset,
}
