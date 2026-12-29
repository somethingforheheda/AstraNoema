import { S, title, type NavigationOptions } from '../public/state.js'
import { layouts, types, colors, dayKey, trashed, type ModelColumn } from '../public/model.js'
import { div, h, btn, ib, icon, span, grow } from '../public/ui.js'
import { parseMarkdown, plain } from '../public/rich.js'
import {
  previewModel,
  databaseKey,
  isRecord,
  asString,
  asNumber,
  asStringArray,
  opArgs,
  type DraftOperation,
  type UnknownRecord,
} from './draft-model'
import { paneLive, changePane, enterDraft, exitDraft } from './panels'
import { richAnswer } from './answer'
import { appendTarget, inlineAppend } from './append-preview'
import { partition, tracks } from '../web/page-layout.ts'
import { layoutDescription, layoutOperation, layoutModel, fontNames } from './page-context'
import { reveal } from '../public/motion.js'
import { badge, sub, row, quiet } from './widgets'
import type { Block, Page } from './net'
import type { ChatOperation, ChatPlan } from './chat-requests'

export const tools: Record<string, string> = {
  create_page: '新建页面',
  update_page: '更新页面',
  rewrite_page: '重写整页正文',
  append_markdown: '追加内容',
  edit_block: '编辑段落',
  edit_blocks: '调整页面区块',
  update_block: '修改区块属性',
  update_table: '编辑简单表格',
  format_page: '调整页面排版',
  link_database: '关联数据库视图',
  set_widget: '设置小组件',
  reorder_blocks: '调整区块顺序',
  replace_text: '替换文字',
  create_database: '新建数据库',
  create_record: '新增记录',
  update_record: '修改记录',
  create_view: '创建视图',
  update_view: '调整视图',
  trash_page: '移入回收站',
  add_property: '新增属性',
}

const CHART_LABELS: Record<string, string> = {
  bar: '条形图',
  column: '柱状图',
  line: '折线图',
  donut: '环形图',
}

const DESIGN_KINDS = new Set([
  'text',
  'h1',
  'h2',
  'h3',
  'quote',
  'todo',
  'bullet',
  'number',
  'toggle',
  'code',
  'callout',
  'page',
  'link',
  'database',
  'divider',
])

const DATABASE_TOOLS = new Set([
  'create_database',
  'create_record',
  'update_record',
  'create_view',
  'link_database',
  'update_view',
  'add_property',
])

const UPDATE_BLOCK_KEYS = ['caption', 'alt', 'language', 'emoji', 'closed'] as const

type TableCellPatch = { row: number; column: number; text: string }

function parseTableCells(value: unknown): TableCellPatch[] {
  if (!Array.isArray(value)) return []
  const cells: TableCellPatch[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const rowIdx = asNumber(item.row)
    const colIdx = asNumber(item.column)
    if (rowIdx == null || colIdx == null) continue
    cells.push({ row: rowIdx, column: colIdx, text: asString(item.text) ?? '' })
  }
  return cells
}

function parseAppendRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return []
  const rows: string[][] = []
  for (const item of value) {
    if (!Array.isArray(item)) continue
    rows.push(item.map((cell) => (cell == null ? '' : String(cell))))
  }
  return rows
}

function tablePreview(
  did: string,
  ops: readonly DraftOperation[],
  tabs: Map<string, number>,
  update: () => void,
  selected?: Set<string>,
) {
  const model = previewModel(S.doc, did, ops, tabs.get(did))
  const { columns, schema, views, idx, active, group, rows, name, total, changes, withContext } = model
  type Item = (typeof rows)[number]
  const omit = (item: Item) => Boolean(item.op && selected && !selected.has(item.key))
  const bar = div('bl-draft-tabs')
  views.forEach((v, index) => {
    const kind = v.layout || 'table'
    const choice = btn(
      kind,
      v.name || layouts[kind]?.[0] || '视图',
      () => {
        tabs.set(did, index)
        update()
      },
      'btn small' + (idx === index ? ' current' : ''),
      '',
      15,
    )
    choice.setAttribute('aria-pressed', String(idx === index))
    bar.append(choice)
  })
  const heading = h('h2', '', icon('table', 22), name)
  const result = div('bl-draft-db', heading, bar)
  const replaced = asNumber(ops.find((op) => op.tool === 'create_database')?.replaced)
  if (replaced != null) result.prepend(sub('将替换原有 ' + replaced + ' 个区块，旧正文可从版本历史恢复。'))
  function property(c: Partial<ModelColumn>, value: string, raw?: unknown): string | Element {
    if (c.type === 'title') return div('bl-draft-title', icon('page', 16), span('', value || '无标题'))
    if (c.type === 'check' && typeof raw === 'boolean') return icon(raw ? 'checkSquare' : 'square', 16)
    if (c.type === 'multi' && Array.isArray(raw))
      return div(
        'bl-row',
        raw.map((v: unknown) => property(c, String(v))),
      )
    if (!value || !c.type || !['status', 'select', 'multi'].includes(c.type)) return value
    const ref = c.options?.findIndex((v) => v.name === value) ?? -1
    const tint = c.options?.[ref]?.color
    const color =
      tint && colors.includes(tint)
        ? tint
        : ['blue', 'yellow', 'green', 'purple', 'orange', 'gray'][Math.max(0, ref) % 6]
    return span('bl-draft-tag color-' + color, value)
  }
  function card(item: Item) {
    return div(
      { class: 'bl-draft-record' + (omit(item) ? ' omitted' : ''), dataset: { draftId: item.key } },
      columns
        .filter((c) => c !== group || active.layout !== 'board' || c.type === 'title')
        .map((c) => property(c, item.fields[c.id] || '', item.raw[c.id])),
    )
  }
  function grouped() {
    const groups = new Map<string, Item[]>()
    if (group) for (const opt of group.options || []) groups.set(opt.name, [])
    for (const item of rows) {
      const raw = group ? item.raw[group.id] : null
      const keys: string[] =
        Array.isArray(raw) && raw.length
          ? raw.map((v) => (v == null ? '' : String(v)))
          : [group ? item.fields[group.id] || '' : '']
      for (const key of keys) {
        const value = key || '未分组'
        let bucket = groups.get(value)
        if (!bucket) {
          bucket = []
          groups.set(value, bucket)
        }
        bucket.push(item)
      }
    }
    if (!groups.size) groups.set('未分组', [])
    return Array.from(groups)
  }
  const idTitle = columns.find((c) => c.type === 'title')?.id || 'title'
  if (active.layout === 'board') {
    result.append(
      div(
        'bl-draft-board',
        grouped().map(([value, cards]) =>
          div(
            'bl-draft-lane',
            row(group ? property(group, value) : value, sub(String(cards.length))),
            cards.map(card),
          ),
        ),
      ),
    )
  } else if (active.layout === 'gallery' || active.layout === 'list') {
    result.append(div('bl-draft-' + active.layout, rows.map(card)))
  } else if (active.layout === 'calendar' || active.layout === 'timeline') {
    const date = active.date || ''
    const dates = rows.map((item) => ({ item, date: String(item.fields[date] || '').slice(0, 10) }))
    const sorted = dates
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))
      .sort((a, b) => a.date.localeCompare(b.date))
    if (active.layout === 'calendar') {
      const month = (sorted[0]?.date || dayKey()).slice(0, 7)
      const [year, m] = month.split('-').map(Number)
      const offset = (new Date(year, m - 1, 1).getDay() + 6) % 7
      const count = new Date(year, m, 0).getDate()
      const days = div(
        'bl-draft-month',
        Array.from('一二三四五六日', (s) => sub(s)),
      )
      for (let pos = 0; pos < offset; pos++) days.append(div(''))
      for (let d = 1; d <= count; d++) {
        const key = month + '-' + String(d).padStart(2, '0')
        const match = sorted.filter((x) => x.date === key)
        days.append(
          div(
            '',
            sub(String(d)),
            match.map(({ item }) => span('truncate', item.fields[idTitle] || '')),
          ),
        )
      }
      result.append(h('h3', '', year + ' 年 ' + m + ' 月'), div('bl-draft-scroll', days))
      const other = sorted.filter((x) => !x.date.startsWith(month))
      if (other.length) result.append(sub('其他月份 · ' + other.length + ' 条'))
    } else {
      const begin = Date.parse(sorted[0]?.date || dayKey())
      const end = Date.parse(sorted.at(-1)?.date || dayKey())
      const line = div('bl-draft-timeline')
      for (const { item, date } of sorted) {
        const offset = (65 * (Date.parse(date) - begin)) / Math.max(86400000, end - begin)
        line.append(
          row(
            sub(date),
            div(
              'bl-draft-line',
              span({ class: 'truncate', style: { marginLeft: offset + '%' } }, item.fields[idTitle] || ''),
            ),
          ),
        )
      }
      result.append(line)
    }
    if (dates.length > sorted.length)
      result.append(sub('未安排日期 · ' + (dates.length - sorted.length) + ' 条'))
  } else if (active.layout === 'chart') {
    const chartKey = active.chart || 'bar'
    const chartLabel = (Object.hasOwn(CHART_LABELS, chartKey) ? CHART_LABELS[chartKey] : '') || '图表'
    const chartValue = active.chartValue
    const items = grouped().map(([title, cards]) => ({
      title,
      value: chartValue
        ? cards.reduce((n, c) => n + (Number(c.raw[chartValue]) || 0), 0)
        : cards.length,
    }))
    const max = Math.max(...items.map((x) => Math.abs(x.value)), 1)
    result.append(
      sub(
        chartLabel +
          ' · ' +
          (schema.find((c) => c.id === active.chartValue)?.name || '计数') +
          (group ? ' · 按' + group.name : ''),
      ),
      active.chart === 'column'
        ? div(
            'bl-draft-columns',
            items.map(({ title, value }) =>
              div(
                'bl-draft-col',
                span('bl-sub', String(value)),
                div(
                  'bl-draft-col-bar',
                  span({ style: { height: Math.max(4, (100 * Math.abs(value)) / max) + '%' } }),
                ),
                span('truncate', title),
              ),
            ),
          )
        : div(
            'bl-draft-chart',
            items.map(({ title, value }) =>
              row(
                span('truncate', title),
                div('bl-draft-line', span({ style: { width: (100 * Math.abs(value)) / max + '%' } })),
                String(value),
              ),
            ),
          ),
    )
  } else if (active.layout === 'form') {
    result.append(
      div(
        'bl-draft-form',
        columns.map((c) =>
          div(
            '',
            sub(c.name),
            div('bl-input-ghost', icon(types[c.type]?.[2] || 'text', 16), types[c.type]?.[0] || '输入内容'),
          ),
        ),
      ),
    )
  } else {
    const table = h(
      'table',
      '',
      h(
        'thead',
        '',
        h(
          'tr',
          '',
          columns.map((c) => h('th', '', row(icon(types[c.type]?.[2] || 'text', 15), c.name))),
        ),
      ),
    )
    const body = h('tbody')
    for (const item of rows) {
      body.append(
        h(
          'tr',
          { class: omit(item) ? 'omitted' : '', dataset: { draftId: item.key } },
          columns.map((c) => h('td', '', property(c, item.fields[c.id] || '', item.raw[c.id]))),
        ),
      )
    }
    table.append(body)
    result.append(div('bl-draft-scroll', table))
  }
  if (active.layout === 'gallery' || active.layout === 'board') {
    const details = [asString(active.cardRatio), active.fit ? '完整显示图片' : '', active.presentation ? '展示模式' : '']
    if (details.some(Boolean)) result.append(sub(details.filter(Boolean).join(' · ')))
  }
  const note = withContext
    ? '此视图有 ' + total + ' 条记录'
    : changes
      ? '本次涉及 ' + changes + ' 条记录'
      : '预览表结构 · ' + columns.length + ' 列'
  result.append(
    sub(
      note +
        (selected ? ' · 选中 ' + selected.size + ' 条' : '') +
        (total > rows.length ? ' · 预览前 ' + rows.length + ' 条' : '') +
        (active.filters?.length ? ' · 已筛选' : '') +
        (active.sorts?.length ? ' · 已排序' : ''),
    ),
  )
  return result
}

function designPreview(p: Page, ops: DraftOperation[], compare: boolean) {
  const result = div('bl-draft-note bl-design')
  const proposed = layoutModel(p, ops, parseMarkdown)
  const frame = div('bl-design-body')
  const switcher = div('bl-draft-tabs')
  const change = btn(null, '调整后', () => draw(true), 'btn small')
  const original = btn(null, '原页面', () => draw(false), 'btn small')
  if (compare) switcher.append(change, original)
  switcher.append(grow(), sub(ops.filter(layoutOperation).flatMap(layoutDescription).join(' · ')))
  result.append(switcher, frame)
  function piece(b: UnknownRecord) {
    const type = asString(b.type) || ''
    const kind = DESIGN_KINDS.has(type) ? type : 'object'
    const color = asString(b.color)
    const tint = color && colors.includes(color) ? ' color-' + color + (b.bg ? ' bg-mark' : ' fg-mark') : ''
    const node = div('bl-design-line layout-' + kind + tint)
    const depth = asNumber(b.depth)
    if (depth) node.style.paddingInlineStart = Math.min(5, depth) * 16 + 'px'
    if (kind === 'divider') return node
    if (kind === 'link' || kind === 'page') {
      const pageId = asString(b.page)
      const dest = pageId ? S.doc?.pages?.[pageId] : undefined
      node.append(asString(dest?.icon) || icon('page', 16), span('', dest ? title(dest) : '页面链接'))
    } else if (kind === 'database') {
      const dbId = asString(b.db)
      const table = dbId ? S.doc?.dbs?.[dbId] : undefined
      const firstView = Array.isArray(b.views) && isRecord(b.views[0]) ? b.views[0] : undefined
      node.append(
        icon('table', 17),
        span('', asString(table?.title) || asString(b.name) || '数据库'),
        grow(),
        sub([asString(firstView?.name),asString(firstView?.cardRatio),firstView?.presentation ? '展示模式' : ''].filter(Boolean).join(' · ')),
      )
    } else if (type === 'widget') {
      node.append(icon(b.kind === 'calendar' ? 'calendar' : b.kind === 'clock' ? 'clock' : 'external', 16),
        span('', asString(b.caption) || (b.kind === 'clock' ? '时钟' : b.kind === 'calendar' ? '迷你月历' : '嵌入网页')))
    } else if (kind === 'object') {
      if (type === 'image') {
        const width = asNumber(b.width) ?? 100
        node.style.width = Math.min(100, Math.max(12, width)) + '%'
        node.style.marginInline = b.align === 'left' ? '0 auto' : b.align === 'right' ? 'auto 0' : 'auto'
      }
      const media = isRecord(b.media) ? b.media : undefined
      node.append(
        icon('page', 16),
        span('', asString(b.caption) || asString(b.name) || asString(media?.name) || (type === 'table' ? '表格' : '内容块')),
      )
    } else {
      const mark: Record<string, string | SVGSVGElement> = {
        callout: asString(b.emoji) || icon('bulb', 17),
        todo: icon(b.checked ? 'checkSquare' : 'square', 15),
        toggle: icon('right', 15),
        bullet: icon('bullet', 15),
        number: '1.',
      }
      if (Object.hasOwn(mark, kind)) node.append(span('', mark[kind]))
      node.append(span('', plain(asString(b.html) || '')))
    }
    return node
  }
  function draw(after: boolean) {
    const next: UnknownRecord = after ? proposed : p
    for (const el of [original, change]) {
      el.classList.toggle('current', el === (after ? change : original))
      el.setAttribute('aria-pressed', String(el === (after ? change : original)))
    }
    const font = asString(next.font)
    frame.className =
      'bl-design-body' +
      (next.full ? ' wide' : '') +
      (next.showcase ? ' showcase' : '') +
      (next.small ? ' small' : '') +
      ' font-' +
      (font && Object.hasOwn(fontNames, font) ? font : 'default')
    frame.replaceChildren(
      h('h2', '', asString(next.icon) || icon('page', 22), title({ title: asString(next.title) })),
    )
    if (next.cover) frame.prepend(div('bl-design-cover', icon('image', 18), '页面封面 · ' + (asNumber(next.position) ?? 50) + '%'))
    const nextBlocks = after ? proposed.blocks : p.blocks
    const drawGroup = (items: Block[], parent: HTMLElement, depth: number) => {
      partition(items, depth, b => parent.append(piece(b)), g => {
        const columns = div('bl-design-columns')
        columns.style.gridTemplateColumns = tracks(g.weights)
        for (const lane of g.lanes) {
          const child = div('')
          drawGroup(lane, child, depth + 1)
          columns.append(child)
        }
        parent.append(columns)
      })
    }
    drawGroup(nextBlocks, frame, 0)
    if (frame.isConnected) reveal(frame, 0, 4, 188)
  }
  draw(true)
  return result
}

export function blockAction(op: DraftOperation) {
  const actions: Record<string, string> = {
    before: '在上方插入',
    after: '在下方插入',
    replace: '替换区块',
    delete: '删除区块',
    move_before: '移到目标上方',
    move_after: '移到目标下方',
  }
  const action = asString(opArgs(op).action)
  return (action && Object.hasOwn(actions, action) ? actions[action] : '') || tools[op.tool]
}

export function blockName(op: DraftOperation, id: string) {
  const target = asString(op.target)
  const blocks = target ? S.doc?.pages?.[target]?.blocks : undefined
  const b = Array.isArray(blocks) ? blocks.find((item) => item.id === id) : undefined
  if (!b) return '原区块'
  const media = isRecord(b.media) ? b.media : undefined
  const linkPage = asString(b.page)
  const linked = linkPage ? S.doc?.pages?.[linkPage] : undefined
  return (
    plain(b.html || '') ||
    asString(b.caption) ||
    asString(media?.name) ||
    (linked ? title(linked) : '') ||
    b.type
  ).slice(0, 120)
}

function pagePreview(op: DraftOperation) {
  const args = opArgs(op)
  const pid = asString(op.target) || asString(args.page_id)
  const p = pid ? S.doc?.pages?.[pid] : undefined
  const el = div('bl-draft-note')
  const argTitle = asString(args.title)
  const argIcon = asString(args.icon)
  const name = op.tool === 'create_page' ? argTitle : p ? title(p) : argTitle
  el.append(h('h2', '', argIcon || asString(p?.icon) || icon('page', 22), name || '页面'))
  if (op.tool === 'set_widget') {
    el.append(sub(args.kind === 'embed' ? '嵌入网页 · ' + asString(args.url) : args.kind === 'clock' ? '本地时钟' : '迷你月历'))
    if (args.caption) el.append(sub(asString(args.caption) || ''))
  }
  if (op.tool === 'update_page') {
    if (argTitle != null) el.append(h('ins', '', argTitle))
    if (argIcon != null) el.append(sub(argIcon ? '图标 · ' + argIcon : '移除图标'))
  }
  if (op.tool === 'append_markdown' && p) {
    const blocks = Array.isArray(p.blocks) ? p.blocks : []
    const afterBlockId = asString(args.after_block_id)
    const near = afterBlockId
      ? blocks.find((b) => b.id === afterBlockId)
      : lastTextBlock(blocks)
    if (near?.html) el.append(div('bl-nearby', plain(near.html).slice(-220)))
    el.append(sub(afterBlockId ? '插入下方' : '追加到页尾'))
  }
  if (op.tool === 'edit_blocks') {
    const blockIds = asStringArray(args.block_ids)
    const action = asString(args.action) || ''
    const anchorId = asString(args.anchor_id)
    el.append(sub(blockAction(op) + ' · ' + blockIds.length + ' 个区块'))
    for (const id of blockIds) {
      const labelText = blockName(op, id)
      el.append(['delete', 'replace'].includes(action) ? h('del', '', labelText) : div('bl-nearby', labelText))
    }
    if (anchorId) el.append(sub('移动目标 · ' + blockName(op, anchorId)))
  }
  if (op.tool === 'update_block') {
    const blockId = asString(args.block_id) || ''
    el.append(div('bl-nearby', blockName(op, blockId)))
    for (const key of UPDATE_BLOCK_KEYS) {
      const value = args[key]
      if (value != null)
        el.append(h('ins', '', key === 'closed' ? (value ? '收起' : '展开') : asString(value) || '（清空）'))
    }
  }
  const replaced = asNumber(op.replaced)
  if (replaced != null)
    el.append(sub('将替换原有 ' + replaced + ' 个区块，旧正文可从版本历史恢复。'))
  const markdown = asString(args.markdown)
  if (markdown) el.append(div('bl-proposed', richAnswer(markdown)))
  if (op.tool === 'update_table') {
    const blockId = asString(args.block_id)
    const blocks = Array.isArray(p?.blocks) ? p.blocks : []
    const table = blockId ? blocks.find((b) => b.id === blockId) : undefined
    const tableCells = Array.isArray(table?.cells) ? table.cells : undefined
    for (const cell of parseTableCells(args.cells)) {
      el.append(sub('第 ' + (cell.row + 1) + ' 行 · 第 ' + (cell.column + 1) + ' 列'))
      const rowCells = Array.isArray(tableCells?.[cell.row]) ? tableCells[cell.row] : undefined
      const old = asString(rowCells?.[cell.column])
      if (old) el.append(h('del', '', plain(old)))
      el.append(h('ins', '', cell.text || '（清空）'))
    }
    const appendRows = parseAppendRows(args.append_rows)
    if (appendRows.length) {
      el.append(sub('在表格末尾新增 ' + appendRows.length + ' 行'))
      for (const rowItems of appendRows) el.append(h('ins', '', rowItems.join('  |  ')))
    }
  }
  if (op.tool === 'edit_block' || op.tool === 'replace_text') {
    const blockId = asString(args.block_id)
    const blocks = Array.isArray(p?.blocks) ? p.blocks : []
    const old = blockId ? blocks.find((b) => b.id === blockId) : undefined
    const before = asString(args.old) ?? (old ? plain(old.html) : '')
    const matches = asNumber(op.matches)
    const matchedBlocks = Array.isArray(op.blocks) ? op.blocks : []
    if (matches) el.append(sub('替换 ' + matches + ' 处 · 涉及 ' + matchedBlocks.length + ' 个区块'))
    const nextText = asString(args.new) ?? asString(args.text)
    if (before && nextText != null) el.append(h('del', '', before))
    if (nextText != null) el.append(h('ins', '', nextText))
    if (args.checked != null) el.append(sub(args.checked ? '标记为已完成' : '标记为未完成'))
    const blockType = asString(args.type)
    if (blockType) el.append(sub('段落类型 · ' + blockType))
  }
  if (op.tool === 'trash_page') el.append(div('danger', '确认后此页及其子页面会移入回收站'))
  return el
}

export type Draft = {
  operations: ChatOperation[]
  status?: string
  selected?: Set<string>
  control?: HTMLElement
  plan?: ChatPlan
}

export type PlanAction = 'approve' | 'discard' | 'undo'
export type PlanRecord = {
  busy?: PlanAction
  status?: string
  undoUntil?: number
  rememberPage?: string
  chatGrant?: string
  grantChatId?: string
  audience?: string
  selected?: string[]
  issue?: string
}

const PLAN_RANK: Record<string, number> = {
  '': 0,
  计划已过期: 1,
  已执行: 2,
  已放弃: 3,
  已撤销: 4,
}
const planRank = (status?: string) => (status && Object.hasOwn(PLAN_RANK, status) ? PLAN_RANK[status] : 0)
const planRecords = new Map<string, PlanRecord>()
const planListeners = new Map<string, Set<() => void>>()

function clearPlanStates() {
  planRecords.clear()
  planListeners.clear()
}
if (typeof window !== 'undefined') {
  window.addEventListener('bl:end', clearPlanStates)
  if (typeof document !== 'undefined') document.addEventListener('bl:clear-chat-drafts', clearPlanStates)
}

function planKey(id: string) {
  return JSON.stringify([S.team?.info?.workspace?.id, S.team?.info?.user?.id, id])
}

function notifyPlan(key: string) {
  const listeners = planListeners.get(key)
  if (!listeners) return
  for (const fn of [...listeners]) fn()
}

export function readPlanState(id?: string): PlanRecord | undefined {
  return id ? planRecords.get(planKey(id)) : undefined
}

// The originating request can outlive its panel. Only its own live record
// may finish an action, even after a reset and another request for the same ID.
export function beginPlanAction(id: string, action: PlanAction) {
  if (!id || !S.team || S.team.ended) return
  const key = planKey(id),
    team = S.team
  const record = planRecords.get(key) || {}
  if (record.busy) return
  if (action === 'undo' ? record.status !== '已执行' : record.status && record.status !== '等待确认') return
  const pending = { ...record, busy: action, issue: undefined }
  planRecords.set(key, pending)
  notifyPlan(key)
  return () => S.team === team && !team.ended && key === planKey(id) && planRecords.get(key) === pending
}

export function finishPlanAction(id: string, patch: Partial<PlanRecord>) {
  if (!id) return
  const key = planKey(id)
  const prev = planRecords.get(key) || {}
  // A newer history response can arrive while the original receipt is in flight.
  if (patch.status && planRank(prev.status) > planRank(patch.status)) patch = {}
  planRecords.set(key, { ...prev, ...patch, busy: undefined, issue: undefined })
  notifyPlan(key)
}

export function failPlanAction(id: string, issue?: string) {
  if (!id) return
  const key = planKey(id)
  const prev = planRecords.get(key) || {}
  planRecords.set(key, { ...prev, busy: undefined, issue })
  notifyPlan(key)
}

export function mergePlanState(plan?: ChatPlan) {
  if (!plan?.id) return
  const key = planKey(plan.id)
  const saved = planRecords.get(key)
  const incomingStatus = plan.status || ''
  const savedStatus = saved?.status || ''
  const incomingRank = planRank(incomingStatus)
  const savedRank = planRank(savedStatus)
  if (saved && savedRank > incomingRank) {
    plan.status = saved.status
    if (saved.undoUntil !== undefined) plan.undoUntil = saved.undoUntil
    if (saved.status === '已执行' && plan.independent && saved.selected?.length) {
      const keep = new Set(saved.selected)
      const ops = Array.isArray(plan.operations) ? plan.operations : []
      const offered = new Set(
        ops.map((op) => asString(op.record)).filter((id): id is string => Boolean(id)),
      )
      plan.operations = ops.filter((op) => {
        const recordId = asString(op.record)
        return recordId != null && keep.has(recordId)
      })
      plan.targets = (plan.targets || []).filter((t) => !offered.has(t.id) || keep.has(t.id))
    }
  } else if (incomingRank > savedRank) {
    const record = saved || {}
    record.status = incomingStatus
    record.undoUntil = plan.undoUntil ?? record.undoUntil
    planRecords.set(key, record)
    notifyPlan(key)
  }
}

export function subscribePlan(id: string, fn: () => void, pane?: HTMLElement) {
  if (!id) return () => {}
  const key = planKey(id)
  let set = planListeners.get(key)
  if (!set) {
    set = new Set()
    planListeners.set(key, set)
  }
  set.add(fn)
  const dispose = () => {
    set?.delete(fn)
    if (set && !set.size && planListeners.get(key) === set) planListeners.delete(key)
  }
  pane?.addEventListener('bl:closing', dispose, { once: true })
  return dispose
}

export function previewStage(pane: HTMLElement, visit: (page: Page, options?: NavigationOptions) => void) {
  const main = document.querySelector<HTMLElement>('#main')
  const isFull = () => pane.classList.contains('bl-chat-page')
  const stage: HTMLElement = h('section', { class: 'bl-draft-stage', 'aria-label': 'AI 修改预览' })
  const body: HTMLElement = div('bl-draft-body scroller')
  const label = span('bl-draft-label')
  const inline = inlineAppend(pane)
  const modes = new Map<string, number>()
  const footer = div('bl-draft-footer')
  let current: Draft | undefined
  const dismissed = new WeakSet<Draft>()
  let frame = 0
  let returnFocus: HTMLElement | undefined
  const disabled = new Set<HTMLElement>()
  function enableChat() {
    for (const el of disabled) el.inert = false
    disabled.clear()
  }
  const isOpen = () =>
    stage.isConnected && (stage.parentElement === pane || (main != null && stage.parentElement === main))
  const single = () =>
    !main ||
    main.clientWidth < (isFull() ? 820 : 316) ||
    (!isFull() && (matchMedia('(max-width:980px)').matches || pane.classList.contains('bl-floating')))
  const close = (instant = false) => {
    inline.clear()
    if (current) dismissed.add(current)
    cancelAnimationFrame(frame)
    frame = 0
    const detach = () => {
      exitDraft(stage, instant)
      enableChat()
      pane.classList.remove('bl-preview-open')
      pane.dispatchEvent(new Event('bl:geometry'))
    }
    if (!isOpen()) {
      if (instant) detach()
      return
    }
    if (instant || stage.parentElement === pane) detach()
    else changePane(pane, detach)
  }
  function returnToChat() {
    close()
    if (current?.control?.isConnected) {
      current.control.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      ;(current.control.querySelector<HTMLButtonElement>('button:not([hidden])') || current.control).focus({
        preventScroll: true,
      })
    } else if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    else pane.querySelector<HTMLElement>('.bl-prompt')?.focus({ preventScroll: true })
    returnFocus = undefined
  }
  stage.append(
    div('bl-draft-head', icon('eye', 17), label, grow(), ib('x', '关闭预览', returnToChat)),
    body,
    footer,
  )
  function place() {
    const parent = single() || !main ? pane : main
    if (stage.parentElement === parent) return
    const first = !isOpen()
    const attach = () => {
      if (parent === pane) {
        if (document.activeElement instanceof HTMLElement && pane.contains(document.activeElement))
          returnFocus = document.activeElement
        for (const el of pane.children)
          if (el instanceof HTMLElement && !el.inert) {
            el.inert = true
            disabled.add(el)
          }
      } else enableChat()
      parent.append(stage)
      pane.classList.add('bl-preview-open')
      pane.dispatchEvent(new Event('bl:geometry'))
      if (first) enterDraft(stage, parent === pane)
      if (parent === pane) stage.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    }
    if (!first || parent === pane) attach()
    else changePane(pane, attach)
  }
  const pageVisible = (p?: Page) =>
    Boolean(p && S.doc && !trashed(S.doc, p) && (!S.team || S.team.role(p) >= 1))
  function render() {
    if (!current || !isOpen()) return
    if (!paneLive(pane)) {
      close(true)
      return
    }
    const ops = current.operations
    const offset = body.scrollTop
    const left = Array.from(body.querySelectorAll<HTMLElement>('.bl-draft-scroll,.bl-draft-board')).map(
      (el) => el.scrollLeft,
    )
    const previous = new Set(
      Array.from(body.querySelectorAll<HTMLElement>('[data-draft-id]')).map((x) => x.dataset.draftId),
    )
    const doc = div('bl-draft-doc')
    const tables = new Set<string>()
    const designs = new Set<string>()
    const status = current.plan?.status || current.status || '正在生成'
    label.textContent =
      status === '已执行' ? '已写入 · 修改记录' : status === '正在生成' ? '正在生成预览…' : status + ' · 预览'
    for (const op of ops) {
      if (layoutOperation(op)) {
        const target = asString(op.target) || asString(opArgs(op).page_id) || ''
        if (designs.has(target)) continue
        designs.add(target)
        const p = target ? S.doc?.pages?.[target] : undefined
        if (!p || !pageVisible(p)) doc.append(sub('页面不存在或不可见'))
        else
          doc.append(
            designPreview(
              p,
              ops.filter(
                (x) => (asString(x.target) || asString(opArgs(x).page_id) || '') === target,
              ),
              status === '等待确认',
            ),
          )
        continue
      }
      const did = databaseKey(op)
      if (did && DATABASE_TOOLS.has(op.tool)) {
        if (tables.has(did)) continue
        tables.add(did)
        doc.append(
          tablePreview(
            did,
            ops.filter((item) => databaseKey(item) === did),
            modes,
            render,
            current.selected,
          ),
        )
      } else doc.append(pagePreview(op))
    }
    body.replaceChildren(doc)
    body.scrollTop = offset
    body
      .querySelectorAll<HTMLElement>('.bl-draft-scroll,.bl-draft-board')
      .forEach((el, i) => (el.scrollLeft = left[i] || 0))
    for (const el of body.querySelectorAll<HTMLElement>('[data-draft-id]')) {
      if (!previous.has(el.dataset.draftId)) el.classList.add('new')
    }
    const hint =
      status === '已执行' ? '已保存到笔记' : status === '已撤销' ? '已撤销本次修改' : '尚未写入笔记'
    footer.replaceChildren(badge(hint), grow())
    if (status === '已执行' && ops.length) {
      const first = ops[0]
      const dbId = databaseKey(first)
      const pid =
        (dbId ? S.doc?.dbs?.[dbId]?.page : undefined) || asString(first.target) || asString(opArgs(first).page_id)
      const targetPage = pid ? S.doc?.pages?.[pid] : undefined
      if (pid && targetPage && pageVisible(targetPage))
        footer.append(quiet('打开页面', () => {
          const live = S.doc?.pages?.[pid]
          if (live) visit(live)
        }, 'arrowUpRight'))
    }
    footer.append(quiet(status === '等待确认' ? '核对操作' : '返回对话', returnToChat, 'comment'))
  }
  function show(draft: Draft, manual = false) {
    if (!paneLive(pane) || !draft.operations.length) return
    const state = draft.plan?.status || draft.status
    if (state === '已放弃' || state === '已撤销') {
      if (current === draft) close(true)
      return
    }
    // Late streaming chunks must not displace a preview the user just opened.
    if (
      !manual &&
      (dismissed.has(draft) ||
        (!isOpen() && single()) ||
        (current && current !== draft && (isOpen() || inline.active())))
    )
      return
    const pid = appendTarget(draft.operations)
    if (pid && draft.plan?.status === '已执行') {
      if (current === draft) close(true)
      const savedPage = S.doc?.pages?.[pid]
      if (manual && !inline.saved(draft, true) && savedPage)
        visit(savedPage, { block: asString(draft.operations[0]?.block) })
      return
    }
    if (current !== draft) {
      if (pid && isOpen() && !isFull() && !single()) close(true)
      inline.clear()
      modes.clear()
      body.replaceChildren()
      current = draft
    }
    if (manual) dismissed.delete(draft)
    if (pid && !isFull() && !single() && inline.show(draft, manual)) return
    inline.clear()
    place()
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        render()
      })
  }
  const resize = new ResizeObserver(() => {
    if (isOpen() && innerWidth > 1 && innerHeight > 1 && (!main || main.clientWidth > 1)) place()
  })
  if (main) resize.observe(main)
  resize.observe(pane)
  const onPageChange = () => close(true)
  const dispose = () => {
    resize.disconnect()
    pane.removeEventListener('bl:page-change', onPageChange)
    if (typeof window !== 'undefined') window.removeEventListener('bl:end', dispose)
    close(true)
  }
  pane.addEventListener('bl:closing', dispose, { once: true })
  if (typeof window !== 'undefined') window.addEventListener('bl:end', dispose, { once: true })
  pane.addEventListener('bl:page-change', onPageChange)
  return {
    show,
    close,
    dismiss: (draft: Draft) => {
      dismissed.add(draft)
      if (current === draft) close(true)
    },
    isOpen: () => isOpen() || inline.active(),
    visit,
    settle: (draft: Draft) => {
      if (!paneLive(pane)) return
      if (current && current !== draft && (isOpen() || inline.active())) return
      const added = appendTarget(draft.operations)
      const present = inline.active(draft)
      if (current === draft) close(true)
      if (added) inline.saved(draft, !present)
    },
    update: (draft: Draft) => {
      if (!paneLive(pane)) return
      if (current === draft && (isOpen() || inline.active(draft))) {
        const state = draft.plan?.status || draft.status
        if (state === '已放弃' || state === '已撤销') {
          close(true)
          return
        }
        if (appendTarget(draft.operations) && draft.plan?.status === '已执行') {
          close(true)
          return
        }
        if (isOpen() && (!appendTarget(draft.operations) || isFull() || single())) {
          cancelAnimationFrame(frame)
          frame = 0
          render()
          return
        }
        show(draft)
      }
    },
    cancel: (draft: Draft) => {
      if (!paneLive(pane)) return
      if (current === draft) close()
    },
  }
}
export type Stage = ReturnType<typeof previewStage>

function lastTextBlock(blocks: readonly Block[]) {
  for (let i = blocks.length - 1; i >= 0; --i) if (blocks[i].html) return blocks[i]
}
