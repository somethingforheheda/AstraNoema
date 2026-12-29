import { S } from '../public/state.js'
import { div, span } from '../public/ui.js'
import { types, layouts, sourceBlock } from '../public/model.js'
import { plain } from '../public/rich.js'
import { blockAction, blockName } from './draft'
import { layoutOperation, layoutDescription } from './page-context'
import { planOption } from './chat-view'
import { row, badge, flex } from './widgets'
import type { ChatColumn, ChatOperation } from './chat-requests'
import { chatColumn } from './chat-api'

const blockLabels: Record<string, string> = {
  text: '普通文本', bullet: '无序列表', number: '有序列表', todo: '待办', quote: '引用',
  h1: '一级标题', h2: '二级标题', h3: '三级标题', code: '代码',
}

export function explainAction(op: ChatOperation, operations: ChatOperation[]) {
  const opPage = (id: string) =>
    S.doc.pages[id]?.title ||
    operations.find((p) => p.target === id && p.arguments.title)?.arguments.title ||
    '未命名页面'
  const did = op.database || op.arguments.database_id
  const db = did ? S.doc.dbs[did] : undefined
  const created = operations.find((p) => p.database === did && p.tool === 'create_database')
  const fields: ChatColumn[] = [...(created?.columns || db?.columns || [])]
  for (const entry of operations) {
    if (entry.tool !== 'add_property' || entry.database !== did) continue
    const col = entry.column ?? entry.arguments.column
    if (col) fields.push(col)
  }
  const field = (name: string) => fields.find(c => c.id === name)?.name || name
  const view = (id: string) =>
    (db && sourceBlock(S.doc, db)?.views?.find(v => v.id === id)?.name) || op.view?.name || '来源视图'
  const operators: Record<string, string> = {
    eq: '等于',
    neq: '不等于',
    contains: '包含',
    excludes: '不包含',
    starts: '开头是',
    ends: '结尾是',
    gt: '大于',
    gte: '大于等于',
    lt: '小于',
    lte: '小于等于',
    empty: '为空',
    notEmpty: '不为空',
    checked: '已勾选',
    unchecked: '未勾选',
    thisWeek: '本周',
    thisMonth: '本月',
    lastMonth: '上个月',
    next7: '未来七天',
    last7: '最近七天',
  }

  const args = op.arguments
  const labels: Record<string, string> = {
    title: '名称',
    icon: '图标',
    page_id: '目标页',
    parent_id: '父页面',
    block_id: '目标块',
    caption: '说明',
    alt: '替代文字',
    language: '代码语言',
    emoji: '图标',
    closed: '折叠',
    database_id: '目标数据库',
    properties: '属性值',
    markdown: '内容',
    text: '内容',
    old: '原文',
    new: '替换为',
    layout: '布局',
    name: '名称',
    title_column: '标题栏',
    view_id: '目标视图',
    group_by: '分组',
    date_column: '日期列',
    parent_record_id: '父记录',
    after_block_id: '插入位置',
    checked: '完成状态',
    type: '段落类型',
    all: '全部匹配',
    hidden: '隐藏字段',
    kind: '组件', tone: '配色', height: '高度', url: '网页地址',
    preview: '卡片预览', card_size: '卡片大小', card_ratio: '图片比例',
    focus_x: '水平焦点', focus_y: '垂直焦点', presentation: '展示模式',
    show_toolbar: '工具栏', show_tabs: '视图标签', show_new: '新建按钮',
    show_card_add: '新建占位卡', show_edit: '编辑操作', show_page_icon: '页面图标',
    hide_title: '隐藏标题', fit: '完整显示图片',
    peek: '打开方式',
    wrap_all: '自动换行',
    subitems: '子项',
    logic: '筛选条件',
    chart: '图表',
    chart_value: '汇总字段',
    filters: '筛选',
    sorts: '排序',
  }
  const body = div('bl-plan-table')
  const add = (a: string, b: unknown, c: unknown = '') =>
    body.append(row(span('bl-sub', a), flex(String(b ?? '')), c ? badge(String(c)) : null))
  if (op.tool === 'edit_blocks') {
    add('操作', blockAction(op))
    add('涉及区块', (args.block_ids || []).map(id => blockName(op, id)).join(' · '))
    if (args.anchor_id) add('移动目标', blockName(op, String(args.anchor_id)))
    if (args.markdown) add('新内容', args.markdown)
    return body
  }
  if (op.replaced != null)
    add('整页替换', '将替换原有 ' + op.replaced + ' 个区块，旧正文可从版本历史恢复。子页面和源数据库保留。')
  if (layoutOperation(op)) {
    add('版式', layoutDescription(op).join(' · '))
    add('原文', '保留文字和附件')
    return body
  }
  if (op.tool === 'update_table') {
    for (const cell of args.cells || [])
      add('第 ' + (cell.row + 1) + ' 行，第 ' + (cell.column + 1) + ' 列', cell.text || '（清空）')
    for (const r of args.append_rows || []) add('新增行', r.join(' | '))
    return body
  }
  function column(col: ChatColumn) {
    const options = col.options?.map(item => typeof item === 'string' ? item : item.name)
    add(types[col.type]?.[0] || col.type, col.name, options?.join('、') || col.formula)
  }
  if (op.tool === 'create_database') add('标题', args.title_column || '名称')
  for (const [key, value] of Object.entries(args)) {
    if (key === 'replace_body') continue
    if (key === 'columns' && Array.isArray(value)) {
      for (const col of value) if (chatColumn(col)) column(col)
      continue
    }
    if (key === 'column' && args.column) {
      column(args.column)
      continue
    }
    if (key === 'title_column' || (key === 'title' && args.title)) continue
    if (key === 'filters' && args.filters) {
      for (const f of args.filters)
        add(labels.filters, field(f.property) + ' · ' + [operators[f.op] || f.op, f.value].filter(Boolean).join(' '))
      if (!args.filters.length) add(labels.filters, '清空')
      continue
    }
    if (key === 'sorts' && args.sorts) {
      for (const sort of args.sorts) add(labels.sorts, field(sort.property) + ' · ' + (sort.desc ? '降序' : '升序'))
      if (!args.sorts.length) add(labels.sorts, '清空')
      continue
    }
    if (key === 'properties' && args.properties) {
      for (const [id, v] of Object.entries(args.properties))
        add(field(id), Array.isArray(v) ? v.join('、') : typeof v === 'object' ? JSON.stringify(v) : v)
      continue
    }
    let display = value
    const text = typeof value === 'string' ? value : ''
    if (['page_id', 'parent_id', 'parent_record_id'].includes(key)) display = value ? opPage(text) : '顶层'
    if (key === 'database_id') display = db?.title || created?.arguments.title || '目标数据库'
    if (key === 'view_id') display = view(text)
    if (key === 'hidden' && args.hidden) display = args.hidden.map(field).join('、') || '无'
    if (['group_by', 'date_column', 'chart_value'].includes(key)) display = value ? field(text) : '无'
    if (['peek', 'subitems', 'logic', 'chart'].includes(key)) display = planOption(text)
    if (key === 'type') display = blockLabels[text] || value
    if (key === 'block_id' || key === 'after_block_id') {
      const page = args.page_id && Object.hasOwn(S.doc.pages, args.page_id) ? S.doc.pages[args.page_id] : undefined
      const source = page?.blocks.find(b => b.id === value)
      display = source ? plain(source.html) || '空白区块' : '所选区块'
    }
    if (typeof value === 'boolean') display = value ? '是' : '否'
    if (key === 'title' && !value) display = '清空'
    if (key === 'layout') display = layouts[text]?.[0] || value
    if (typeof display === 'object') display = JSON.stringify(display)
    add(labels[key] || key, display)
  }
  return body
}
