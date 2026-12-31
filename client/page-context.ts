import type { Block, Data, Page } from './net'
import { validWeights, MAX_LANES, MAX_LEVELS } from '../web/page-layout.ts'
import type { ColumnLevel } from '../web/page-layout.ts'
import { pageFonts } from '../web/page-fonts.ts'
import { isRecord, isStringList } from './values.ts'

// Infer the request type only after the visible scope and account policy are known.
export function pageIntent(input: string) {
  const task = input.trim().replace(/\s+/g, ' ')
  const wording = task.replace(/“[^”]{1,2000}”|「[^」]{1,2000}」|"[^"\n]{1,2000}"/g, '“文本”')
  const reference =
    /(?:当前|本|这(?:个|一|整)?|整(?:个|张)?|全|左(?:边|侧|面)(?:的|打开的)?(?:这(?:一|个)?)?|此)(?:笔记)?页(?:面)?|(?:当前|这篇|这条|左边的|左侧的|整个|整篇|这份)(?:笔记|文档)|\b(?:current|entire|whole|this|left)(?:\s+hand)?\s+(?:page|note|document)\b/i
  const style =
    /美化|重新?排版|排版|分栏|设计(?:修改|一下|页面|本页|这页)|页面设计|(?:调整|优化|改进|整理|设计).{0,12}(?:布局|版式|样式|视觉|配色)|\b(?:style|redesign|reformat|layout|restyle)\b/i
  const negative =
    /(?:别|不要|无需|不用|禁止).{0,6}(?:读取|添加|发送|使用|附带|带上|处理)(?:我)?(?:的)?(?:这|当前|本|左|整)|\b(?:do not|don't|without)\b.{0,24}\b(?:page|note)\b/i
  const isNew =
    /(?:创建|新建|新增|生成|新做|做一|建一|另写).{0,12}(?:页面|笔记|网页|文档)|\b(?:create|make|new)\b.{0,14}\b(?:page|note)\b/i
  const edit =
    /修改|改写|重写|编辑|调整|替换|重排|删掉|删除|追加|扩写|优化|润色|改成|改为|更新|添加|\b(?:update|edit|rewrite|revise|modify)\b/i
  const advise =
    /怎么|如何|建议|讲解|教我|告诉我|不用改|不要改|只读|只(?:要|需)?(?:分析|总结|解释)|\b(?:why|how to|explain|suggest|advice)\b/i
  const referenceOnly =
    /^(?:就是|是|指的?是)?(?:整个页面?|全页|这(?:个|一)?页(?:面)?|左(?:边|侧)的?(?:页(?:面)?)?|当前页(?:面)?)(?:啊|呀|吧|呢|嘛)?[！!。.？?]*$/
  // This hint can only narrow a proposal to formatting. Every request still uses the agent.
  const appearance =
    /美观|规整|好看|漂亮|精致|整齐|整洁|清爽|美化|整齐划一|视觉层次|视觉效果|版式|布局|配色|排得|排的|make.{0,45}(?:beautiful|tidy|neater|more polished|look better)/i
  const direct =
    /(?:帮我|替我|给我|麻烦|请|能否|能不能|把|将|让|弄|做|变|改|调|整理|动手|上手|安排|美化|排|优化|直接|来点|一点|点儿|一下|些吧|重做)|\b(?:make|tidy|polish|restyle|redesign|format)\b/i
  const adviceOnly =
    /(?:不要|不用|禁止|别|无需|先不|不想|暂不).{0,6}(?:动手|操作|执行|排版|美化|动页面|改(?:页面|这页|布局|排版|动|$))|只(?:想|是|要|需)?(?:看|讨论|说|问|分析|解释|建议)|只读|(?:怎么|如何|建议|讲解|教我|告诉我|你觉得|为什么|假设|如果|评价|评估)|\b(?:why|how|advice|suggest|explain|do not|don't)\b/i
  const mixed =
    /(?:改写|重写|替换|修改|优化|删除|精简|填充|补充|润色).{0,5}(?:文字|正文|文案|内容|标题)|添加|追加|插入|新建|加一(?:句|行|段|条)|\b(?:add|delete|write|rewrite|insert|append)\b/i
  const layout =
    !adviceOnly.test(wording) &&
    !mixed.test(wording) &&
    (style.test(wording) || (appearance.test(wording) && direct.test(wording)))
  const suggest =
    Boolean(task) &&
    !negative.test(task) &&
    (!isNew.test(task) || /在(?:本|当前|这)页/.test(task)) &&
    (reference.test(task) ||
      referenceOnly.test(task) ||
      (layout && /(?:直接设计修改|帮我美化|重新排版|调整布局|美化一下|优化布局|美化一下左边)/.test(task)))
  return {
    suggest,
    layout,
    edit: !advise.test(task) && (layout || edit.test(task)),
    referenceOnly: referenceOnly.test(task),
  }
}

// A request to place a linked view needs a source even when the rest of
// the request only describes the layout. Never infer it from quoted copy.
export function requestsLinkedView(input: string) {
  const task = input.replace(/“[^”]*”|「[^」]*」|"[^"]*"|\x60[^\x60]*\x60/g, '…')
  if (/(?:不要|不用|不想|不必|无需|不能|别|勿|禁止|只读|仅排版|只排版|建议|如何|怎么|是否|假设|如果)|\b(?:not|never|without|avoid|how|why|don't)\b/i.test(task)) return false
  return /(?:放|摆|加|建|做|插入|创建|新增)[^，。！？\n]{0,16}(?:关联|链接)(?:的)?(?:数据库|数据源|画廊|视图|看板|列表|表格)|\b(?:place|put|create|insert|add)\b.{0,42}\blinked (?:database|view|gallery|board|list|table)\b/i.test(task)
}

type LayoutChange = {
  tool: string
  arguments?: Data
  selection?: unknown
  block?: unknown
  blocks?: unknown
  database?: unknown
  view?: unknown
}
export const layoutOperation = (op: LayoutChange) => op.tool === 'format_page' || op.tool === 'reorder_blocks'
export const fontNames: Record<string, string> = Object.fromEntries(
  pageFonts.map(([id, name], i) => [id, i < 3 ? name + '字体' : name]),
)
export function layoutDescription(op: LayoutChange) {
  const a = op.arguments
  if (!isRecord(a)) return []
  if (op.tool === 'reorder_blocks')
    return isStringList(a.block_ids) ? ['重新排列 ' + a.block_ids.length + ' 个区块'] : []
  const changes: string[] = []
  if (typeof a.showcase === 'boolean') changes.push(a.showcase ? '模板排版' : '常规排版')
  if (isStringList(a.primary_properties)) changes.push(a.primary_properties.length ? '优先显示 ' + a.primary_properties.length + ' 个属性' : '显示全部属性')
  if (typeof a.full === 'boolean') changes.push(a.full ? '全宽显示' : '标准宽度')
  if (typeof a.small === 'boolean') changes.push(a.small ? '小字号' : '标准字号')
  if (typeof a.font === 'string' && Object.hasOwn(fontNames,a.font)) changes.push(fontNames[a.font])
  if (Array.isArray(a.blocks)) changes.push('调整 ' + a.blocks.length + ' 个区块样式')
  if (a.cover_block_id || typeof a.cover_preset === 'number') changes.push('设置页面封面')
  if (a.clear_cover) changes.push('移除封面')
  if (a.cover_mode === 'fit') changes.push('完整显示封面')
  if (a.cover_mode === 'fill') changes.push('封面铺满横幅')
  if (a.cover_mode === 'auto') changes.push('恢复默认横幅')
  if (typeof a.cover_position === 'number') changes.push('封面位置 ' + a.cover_position + '%')
  if (a.clear_card_focus || a.card_focus_x != null || a.card_focus_y != null) changes.push('调整卡片焦点')
  if (Array.isArray(a.columns)) changes.push(a.columns.length ? a.columns.length + ' 组分栏' : '恢复单栏')
  for (const block of Array.isArray(a.blocks) ? a.blocks : []) if (isRecord(block)) {
    if (block.display) changes.push('调整视图外观')
    if (typeof block.href === 'string') changes.push(block.href ? '图片链接 ' + block.href : '移除图片链接')
  }
  return changes
}

export function columnLanes(value: unknown): string[][] | null {
  if (!isRecord(value) || (value.nested != null && typeof value.nested !== 'boolean')) return null
  const lanes = value.lanes ?? [value.left, value.right]
  if (!Array.isArray(lanes) || lanes.length < 2 || lanes.length > MAX_LANES ||
      !lanes.every(l => isStringList(l) && l.length > 0) ||
      (value.lanes != null && ('left' in value || 'right' in value))) return null
  if (value.widths !== undefined && (!validWeights(value.widths) || value.widths.length !== lanes.length)) return null
  return lanes
}

function modelColumns(page: Page, groups: unknown[], selected: Set<string> | null) {
  const positions = new Map(page.blocks.map((b, i) => [b.id, i]))
  const paths = new Map<string, ColumnLevel[]>()
  for (const [index, group] of groups.entries()) {
    const lanes = columnLanes(group)
    if (!lanes || !isRecord(group)) return
    const start = positions.get(lanes[0][0])
    const parent = paths.get(lanes[0][0])
    if (start == null || Boolean(parent) !== Boolean(group.nested) || (parent?.length ?? 0) >= MAX_LEVELS) return
    let at = start
    const widths = validWeights(group.widths) ? group.widths : lanes.map(() => 1)
    for (const [side, ids] of lanes.entries()) {
      const path = [...(parent ?? []), { id: 'draft-' + index, side, widths }]
      for (const id of ids) {
        if (positions.get(id) !== at++ || (selected && !selected.has(id)) || paths.get(id) !== parent) return
        paths.set(id, path)
      }
    }
  }
  for (const block of page.blocks) {
    if (selected && !selected.has(block.id)) continue
    for (const key of ['columns','side','columnRatio','columnCount','columnWidths','columnPath']) delete block[key]
    const path = paths.get(block.id)
    if (!path) continue
    block.columns = path[0].id
    block.side = path[0].side
    block.columnWidths = path[0].widths
    if (path.length > 1) block.columnPath = path.slice(1)
  }
}

// A later format_page may refer to IDs assigned earlier in this plan. Build
// presentation-only blocks in order. A widget preview must never load its URL.
type PreviewParser = (source: string) => Block[]
function pendingBlocks(op: LayoutChange, a: Data, parse?: PreviewParser): Block[] {
  if (op.tool === 'append_markdown' && isStringList(op.blocks) && typeof a.markdown === 'string') {
    const ids = op.blocks
    const parsed = parse?.(a.markdown)
    return ids.map((id, i) => parsed?.length === ids.length
      ? { ...parsed[i], id }
      : { id, type: 'text', html: '新增内容 ' + (i + 1) })
  }
  const id = op.block
  if (typeof id !== 'string' || !id) return []
  if (op.tool === 'set_widget' && typeof a.kind === 'string' && ['clock','calendar','embed'].includes(a.kind))
    return [{ id, type: 'widget', html: '', kind: a.kind, caption: typeof a.caption === 'string' ? a.caption : '' }]
  if (op.tool === 'link_database' || op.tool === 'create_database') {
    const db = op.database ?? a.database_id
    if (typeof db !== 'string') return []
    return [{ id, type: 'database', html: '', db, linked: op.tool === 'link_database',
      name: a.title, views: isRecord(op.view) ? [{ ...op.view }] : [] }]
  }
  return []
}

// Use copies of this page's layout fields. Never reparent live editor nodes.
export function layoutModel(page: Page, changes: readonly LayoutChange[], parse?: PreviewParser) {
  const blocks = page.blocks.map(block => ({ ...block }))
  const lookup = new Map(blocks.map(block => [block.id, block]))
  const model: Page = { ...page, blocks }
  for (const change of changes) {
    const a = change.arguments
    if (!isRecord(a) || a.page_id !== page.id) continue
    if (!layoutOperation(change)) {
      if (change.selection != null) continue
      const incoming = pendingBlocks(change, a, parse)
      if (!incoming.length) continue
      if (change.tool === 'set_widget' && a.block_id === incoming[0].id) {
        const current = lookup.get(incoming[0].id)
        if (current?.type === 'widget') Object.assign(current, incoming[0])
        continue
      }
      // The saved version of a reviewed plan already contains its new blocks.
      if (incoming.some(b => lookup.has(b.id)) || new Set(incoming.map(b => b.id)).size !== incoming.length) continue
      const list = model.blocks
      const after = typeof a.after_block_id === 'string' ? a.after_block_id : ''
      let at = list.length
      if (after) {
        at = list.findIndex(b => b.id === after) + 1
        if (!at) continue
      } else if (list.length === 1 && list[0].type === 'text' && !list[0].html && !list[0].depth &&
        Object.keys(list[0]).every(k => ['id','type','html','depth'].includes(k))) {
        lookup.delete(list[0].id)
        list.pop()
        at = 0
      }
      list.splice(at, 0, ...incoming)
      for (const b of incoming) lookup.set(b.id, b)
      continue
    }
    if (change.selection != null && !isStringList(change.selection)) continue
    const selected = change.selection ? new Set(change.selection) : null
    if (change.tool === 'reorder_blocks') {
      const ids = a.block_ids
      if (!isStringList(ids) || ids.length !== (selected ?? lookup).size || new Set(ids).size !== ids.length ||
          !ids.every(id => (!selected || selected.has(id)) && lookup.has(id))) continue
      let i = 0
      model.blocks = model.blocks.map(block =>
        !selected || selected.has(block.id) ? lookup.get(ids[i++]) ?? block : block)
      continue
    }
    if (!selected) {
      for (const key of ['full', 'small', 'showcase'] as const) if (typeof a[key] === 'boolean') model[key] = a[key]
      if (typeof a.font === 'string' && Object.hasOwn(fontNames,a.font)) model.font = a.font
      if (a.clear_cover) { delete model.cover; delete model.position }
      const image = typeof a.cover_block_id === 'string' ? lookup.get(a.cover_block_id) : undefined
      if (image?.type === 'image' && image.media) { model.cover = image.media; model.position = 50 }
      if (typeof a.cover_preset === 'number') { model.cover = {preset:a.cover_preset}; model.position = 50 }
      if (a.clear_cover || typeof a.cover_preset === 'number' || a.cover_mode === 'auto') delete model.coverMode
      if (a.cover_mode === 'fit' || a.cover_mode === 'fill') model.coverMode = a.cover_mode
      if (model.cover && typeof a.cover_position === 'number') model.position = a.cover_position
      if (a.clear_card_focus) { delete model.cardFocusX; delete model.cardFocusY }
      if (typeof a.card_focus_x === 'number') model.cardFocusX = a.card_focus_x
      if (typeof a.card_focus_y === 'number') model.cardFocusY = a.card_focus_y
    }
    for (const patch of Array.isArray(a.blocks) ? a.blocks : []) {
      if (!isRecord(patch) || typeof patch.block_id !== 'string') continue
      const block = lookup.get(patch.block_id)
      if (!block || (selected && !selected.has(block.id))) continue
      if (typeof patch.type === 'string' && patch.type) block.type = patch.type
      if (typeof patch.closed === 'boolean') block.closed = patch.closed
      if (typeof patch.width === 'number') block.width = patch.width
      if (typeof patch.align === 'string') block.align = patch.align
      if (typeof patch.hide_title === 'boolean') block.hideTitle = patch.hide_title
      const display = patch.display
      if (isRecord(display) && Array.isArray(block.views)) {
        block.views = block.views.map((v, i) => {
          if (!isRecord(v) || (display.view_id ? display.view_id !== v.id : i !== 0)) return v
          const next = {...v}
          for (const key of ['card_ratio','card_size','preview','fit','focus_x','focus_y','presentation','show_toolbar','show_page_icon','show_tabs','show_new','show_card_add','show_edit'])
            if (key in display) next[key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = display[key]
          return next
        })
      }
      if (typeof patch.emoji === 'string' && patch.emoji) block.emoji = patch.emoji
      if (typeof patch.color === 'string' && patch.color) {
        block.color = patch.color === 'default' ? undefined : patch.color
        block.bg = patch.background === true
      } else if (typeof patch.background === 'boolean') block.bg = patch.background
    }
    if (Array.isArray(a.columns)) modelColumns(model, a.columns, selected)
  }
  return model
}
// Ranges are measured in Unicode code points to match the AI worker. The
// editor keeps HTML and surrounding text locally for a possible replacement.
export function textSelection(selection?: { offset?: number; blocks: string[]; text: string }) {
  if (selection?.offset === undefined || !selection.text || selection.blocks.length !== 1) return
  const start = selection.offset
  return { blockId: selection.blocks[0], start, end: start + Array.from(selection.text).length }
}

export type ScopeChoice = 'follow' | 'blocks' | 'page' | 'text' | 'off'
export type BlockPick = { page: string; ids: string[] }
export function scopeFor(prompt: string, page: string, selected: BlockPick | null, choice: ScopeChoice) {
  const ids = selected?.page === page ? selected.ids : []
  const blocks =
    /(?:选中|选择|框选|选取|高亮|这几|这些|所选|圈选|选的).{0,8}(?:区块|块|段落|段|行|文本|部分|内容)|(?:选区|所选)|\b(?:selected|highlighted)\s+(?:blocks?|paragraphs?|text)\b/i.test(
      prompt,
    )
  const whole =
    /(?:整个|整张|整篇|全篇|全部|完整|整个左侧的?)(?:页面?|文章|笔记|文档)|(?:全文|整页|全页)|\b(?:entire|whole|full)\s+(?:page|note|document)\b/i.test(
      prompt,
    )
  const intent = pageIntent(prompt)
  const noPage =
    /(?:不要|禁止|无需|不用|别)(?:再|自动)?(?:发送|读取|引用|添加|带上|附带)(?:这|左|本|整|当前)|(?:don't|do not|without) (?:read|use|include).{0,12}page/i.test(
      prompt,
    )
  if (choice === 'off' || choice === 'text' || !page || noPage) return { id: '', ids: [], missing: false }
  const subset =
    choice === 'blocks' || (choice === 'follow' && (!whole || blocks) && (ids.length > 0 || blocks))
  return { id: page, ids: subset ? ids : [], missing: subset && !ids.length, design: intent.layout }
}
// Conversation capabilities come from the workspace and the shield, never from prompt wording.
export type QuickTask = '' | 'answer' | 'research'
export function agentTurn(policy: string, quick: QuickTask = '', snippets = false) {
  const transient = snippets || !!quick
  return {
    mode: 'agent' as const,
    approval: transient ? 'readonly' : policy,
    transientReadOnly: (transient && policy !== 'readonly') || undefined,
    research: quick === 'research' || undefined,
  }
}

// Both the reminder and agent endpoints use integer milliseconds with an exclusive upper bound.
export const validScheduleTime = (ms: number) => Number.isSafeInteger(ms) && ms > 0 && ms < 253402300799000
export function formatLocalDateTimeInput(ms: number) {
  if (!validScheduleTime(ms)) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    'T' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  )
}

// An explicitly entered wall time may have a second occurrence after a clock
// change. Resolve to it only when the first occurrence has already passed.
function nextOccurrence(dt: Date, now: number) {
  if (dt.getTime() > now) return dt
  const tomorrow = new Date(dt)
  tomorrow.setDate(dt.getDate() + 1)
  const repeat = tomorrow.getTimezoneOffset() - dt.getTimezoneOffset()
  if (repeat > 0) {
    const later = new Date(dt.getTime() + repeat * 60000)
    if (later.getTime() > now && later.getTimezoneOffset() - dt.getTimezoneOffset() === repeat) return later
  }
  return dt
}
export function parseLocalDateTime(value: string, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!m) return NaN
  const [year, month, day, hour, minute, second = 0] = m.slice(1).map(v => Number(v || 0))
  const dt = new Date(year, month - 1, day, hour, minute, second)
  // Reject normalization of invalid dates and missing spring-forward times.
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day ||
      dt.getHours() !== hour || dt.getMinutes() !== minute || dt.getSeconds() !== second) return NaN
  const ms = nextOccurrence(dt, now).getTime()
  return validScheduleTime(ms) ? ms : NaN
}

function parseChineseHour(token: string) {
  if (/^\d+$/.test(token)) return Number(token)
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  }
  if (token === '十') return 10
  if (token.startsWith('十') && token.length === 2 && token[1] in digits) return 10 + digits[token[1]]
  if (token.endsWith('十') && token.length === 2 && token[0] in digits) return digits[token[0]] * 10
  if (token.length === 3 && token[1] === '十' && token[0] in digits && token[2] in digits)
    return digits[token[0]] * 10 + digits[token[2]]
  if (token.length === 1 && token in digits) return digits[token]
  return -1
}

// A literal schedule in a user prompt opens an editable form. The form is
// never submitted by recognition. Dates shown in the form are device local.
export function routineTime(input: string, now = new Date()) {
  const hour = /每(?:个)?小时|every hour/i.test(input)
  const week = /(?:每(?:个)?(?:周|星期)|每礼拜)\s*([一二三四五六日天1234567])?/u.exec(input)
  const english = /every (sunday|monday|tuesday|wednesday|thursday|friday|saturday)/i.exec(input)
  const day = /每(?:天|日|早|晚|周|星期)|工作日|daily|every day/i.test(input)
  const explicit =
    hour || week || english || day || /定时任务|安排任务|定期执行|schedule a (?:task|routine)/i.test(input)
  const clockText = week?.[1] ? input.replace(week[0], ' ') : input
  const match =
    /(?<!\d)(?:(凌晨|午夜|上午|早上|早晨|下午|晚上|中午|傍晚|夜里)\s*)?(\d{1,3}|[零〇一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{1,3})|[点时](半|\d{1,3}分?)?)/.exec(
      clockText,
    )
  const names = ['日', '一', '二', '三', '四', '五', '六']
  let h = match ? parseChineseHour(match[2]) : 9
  const invalidHour = h < 0 || h > 23
  const period = match?.[1] || ''
  const eveningPeriod = /(下午|晚上|傍晚|夜里)/.test(period)
  const morningPeriod = /(凌晨|午夜|上午|早上|早晨|中午)/.test(period)
  if (
    h > 0 &&
    h < 12 &&
    (eveningPeriod ||
      (!morningPeriod && !match && /(下午|晚上|傍晚|夜里|每晚)/.test(input)) ||
      (!morningPeriod && !period && /每晚/.test(input)))
  )
    h += 12
  if (h === 12 && /(凌晨|午夜)/.test(period)) h = 0
  const mins = match?.[3] ? Number(match[3]) : match?.[4] === '半' ? 30 : parseInt(match?.[4] || '0', 10)
  const hasWeekdays = /工作日/.test(input)
  const specificWeek = Boolean(english || week?.[1])
  const weekdays = !hour && hasWeekdays && !specificWeek
  const isWeekly = !hour && !weekdays && Boolean(week || english)
  const localWall = (year: number, month: number, dayNum: number, hourNum: number, minuteNum: number) =>
    nextOccurrence(new Date(year, month, dayNum, hourNum, minuteNum), now.getTime())
  const baseY = now.getFullYear(),
    baseM = now.getMonth(),
    baseD = now.getDate()
  let target: Date
  if (hour) {
    target = new Date(
      now.getTime() + (60 - now.getMinutes()) * 60000 - now.getSeconds() * 1000 - now.getMilliseconds(),
    )
  } else if (isWeekly) {
    const weekday = english
      ? ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(english[1].toLowerCase().slice(0, 3))
      : week?.[1]
        ? /天|日/.test(week[1])
          ? 0
          : (Number(week[1]) || names.indexOf(week[1])) % 7
        : now.getDay()
    const offset = (weekday - now.getDay() + 7) % 7
    target = localWall(baseY, baseM, baseD + offset, h, mins)
    if (target.getTime() <= now.getTime()) target = localWall(baseY, baseM, baseD + offset + 7, h, mins)
  } else {
    let offset = /明天/.test(input) ? 1 : 0
    target = localWall(baseY, baseM, baseD + offset, h, mins)
    if (target.getTime() <= now.getTime()) {
      offset += 1
      target = localWall(baseY, baseM, baseD + offset, h, mins)
    }
    if (weekdays) {
      while ([0, 6].includes(target.getDay())) {
        offset += 1
        target = localWall(baseY, baseM, baseD + offset, h, mins)
      }
    }
  }
  const requested =
    !!explicit &&
    !/不要|别再|删除|取消|暂停|如何|怎么|为什么|什么是|[？?]|停止|\b(?:do not|don't|cancel|stop|pause)\b/i.test(input) &&
    (/定时任务|安排任务|定期执行|提醒我|schedule a (?:task|routine)/i.test(input) ||
      /^(?:请|麻烦|帮我|替我|给我|自动|安排|你|为我|\s)*每(?:天|个?周|日|早|晚|个?小时|个?星期|礼拜|个?工作日)(?!的).{0,18}(?:总结|整理|检查|汇总|复盘|生成|推送|分析|发送|执行|列出|记录|统计|提醒)(?!的|模板)/.test(input) &&
      !/模板|记录整理成|的.{0,8}(?:翻译|改写|整理成)/.test(input))
  // Do not preselect daily for a one-off reminder or a calendar recurrence we can't run.
  const needsInterval =
    (!hour && !isWeekly && !day && !!explicit) ||
    /一次性|仅(?:执行|提醒|发送)一次|只(?:运行|执行|提醒|发送)一次|不重复|每(?:个)?(?:月|季度|年)|每隔?\s*[二两三四五六七八九十\d]+\s*(?:小时|分钟|天|周|月)|\bonce[- ]only\b|\bmonthly\b|\byearly\b/i.test(input)
  const invalid = invalidHour || mins > 59 || (!hour && (target.getHours() !== h || target.getMinutes() !== mins))
  return { requested, next: invalid ? NaN : target.getTime(), interval: hour ? 60 : isWeekly ? 10080 : 1440, weekdays, needsInterval }
}

// A shared root can be visible without its parent. Examine every ancestor
// actually present in this projection and refuse cycles or retired sources.
type SourcePage = {
  id: string
  parent?: string | null
  trash?: number | boolean
  db?: string
  blocks?: readonly {type:string; db?:string; linked?:boolean; page?:string}[]
}
type SourceDocument = {
  pages: Readonly<Record<string, SourcePage>>
  dbs: Readonly<Record<string, {id:string; page:string; trash?:number | boolean; order:readonly string[]}>>
}
type BlockedPages = Readonly<Record<string, boolean>>

export function readableSource(
  doc: Partial<SourceDocument> | undefined,
  blocked: BlockedPages | undefined,
  id: string,
) {
  if (!doc?.pages?.[id]) return false
  const seen = new Set<string>()
  while (id) {
    if (seen.has(id) || blocked?.[id]) return false
    const page = doc.pages[id]
    if (!page) break
    if (page.trash || (page.db && (!doc.dbs?.[page.db] || doc.dbs[page.db].trash))) return false
    seen.add(id)
    id = page.parent ?? ''
  }
  return true
}

export function ownedDatabasesForPages(
  doc: Partial<SourceDocument> | undefined,
  aiBlocked: BlockedPages | undefined,
  pageIds: Iterable<string>,
  existingDbs: Iterable<string> = [],
  limit = 20,
  maxRecords = 800,
): string[] {
  const result = new Set([...existingDbs].slice(0, limit))
  if (!doc?.pages || !doc?.dbs) return [...result]
  for (const pid of pageIds) {
    if (result.size >= limit) break
    const page = doc.pages[pid]
    if (!readableSource(doc, aiBlocked, pid)) continue
    for (const block of page.blocks || []) {
      if (result.size >= limit) break
      if (block?.type !== 'database' || block.linked || typeof block.db !== 'string') continue
      const table = doc.dbs[block.db]
      if (!table || table.trash || table.page !== pid || aiBlocked?.[table.page]) continue
      if ((table.order?.length || 0) > maxRecords) continue
      result.add(table.id || block.db)
    }
  }
  return [...result]
}

export function expandPageSubtrees(
  doc: Partial<SourceDocument> | undefined,
  aiBlocked: BlockedPages | undefined,
  rootPageIds: Iterable<string>,
  existingPages: Iterable<string> = [],
  existingDbs: Iterable<string> = [],
  { pageLimit = 40, dbLimit = 20, maxRecords = 800, descendants = true } = {},
): { pages: string[]; dbs: string[]; omitted: number } {
  const pagesSet = new Set<string>()
  for (const pid of existingPages) {
    if (pagesSet.size >= pageLimit) break
    if (readableSource(doc, aiBlocked, pid)) pagesSet.add(pid)
  }
  const queue: string[] = []
  const visited = new Set<string>()
  for (const pid of rootPageIds) {
    if (!readableSource(doc, aiBlocked, pid)) continue
    if (pagesSet.size < pageLimit) pagesSet.add(pid)
    if (pagesSet.has(pid) && !visited.has(pid)) {
      visited.add(pid)
      queue.push(pid)
    }
  }
  let omitted = 0
  if (descendants && doc?.pages && queue.length) {
    const byParent = new Map<string, string[]>()
    for (const p of Object.values(doc.pages)) {
      if (!p || p.trash || p.db || !p.parent || aiBlocked?.[p.id]) continue
      let list = byParent.get(p.parent)
      if (!list) {
        list = []
        byParent.set(p.parent, list)
      }
      list.push(p.id)
    }
    for (let i = 0; i < queue.length; i++) {
      const pid = queue[i]
      const parent = doc.pages[pid]
      const ordered: string[] = []
      const seen = new Set<string>()
      for (const b of parent?.blocks || []) {
        if (b?.type === 'page' && typeof b.page === 'string' && !seen.has(b.page)) {
          const child = doc.pages[b.page]
          if (child && !child.trash && !child.db && child.parent === pid && !aiBlocked?.[child.id]) {
            seen.add(child.id)
            ordered.push(child.id)
          }
        }
      }
      for (const cid of byParent.get(pid) || []) {
        if (!seen.has(cid)) {
          seen.add(cid)
          ordered.push(cid)
        }
      }
      for (const cid of ordered) {
        if (!pagesSet.has(cid) && pagesSet.size >= pageLimit) {
          omitted++
          continue
        }
        pagesSet.add(cid)
        if (!visited.has(cid)) {
          visited.add(cid)
          queue.push(cid)
        }
      }
    }
  }
  // Only whole-page roots and descendants grant access to owned tables.
  const owned = ownedDatabasesForPages(doc, aiBlocked, visited, existingDbs, Infinity, Infinity)
  const found = owned.filter((id) => (doc?.dbs?.[id]?.order?.length || 0) <= maxRecords)
  omitted += owned.length - found.length
  const dbs = found.slice(0, dbLimit)
  return { pages: [...pagesSet], dbs, omitted: omitted + found.length - dbs.length }
}

// Keep the destination first. Never silently drop a user-selected reference.
export function requestScope(
  doc: SourceDocument,
  blocked: Record<string, boolean>,
  current: string,
  expand: boolean | 'owned',
  references: Iterable<string>,
  databases: Iterable<string>,
) {
  const pages = new Set([...(current ? [current] : []), ...references])
  const dbs = new Set(databases)
  if (pages.size > 40 || dbs.size > 20)
    throw Error('最多可选择 40 个页面（含当前页）和 20 个数据库，请减少引用')
  if ([...pages].some((id) => !readableSource(doc, blocked, id)))
    throw Error('引用的页面已不可用，请重新选择')
  for (const id of dbs) {
    const table = doc.dbs[id]
    if (!table || table.trash || !readableSource(doc, blocked, table.page))
      throw Error('引用的数据库已不可用，请重新选择')
    if (table.order.length > 800) throw Error('单个数据库最多支持 800 条记录，请减少来源')
  }
  return expandPageSubtrees(doc, blocked, current && expand ? [current] : [], pages, dbs, {
    descendants: expand === true,
  })
}
