import { isRecord } from './values'
import {
  query,
  visibleCols,
  sourceBlock,
  display,
  cell,
  type ModelColumn,
  type ModelDatabase,
  type ModelView,
} from '../public/model.js'
import type { Data, Notebook, Page } from './net'

export type UnknownRecord = Record<string, unknown>

export type DraftOperation = {
  tool: string
  arguments?: UnknownRecord
  [key: string]: unknown
}

export type PreviewRow = {
  key: string
  op: DraftOperation | undefined
  raw: Record<string, unknown>
  fields: Record<string, string>
}

export type PreviewModelResult = {
  columns: ModelColumn[]
  schema: ModelColumn[]
  views: ModelView[]
  idx: number
  active: ModelView
  group: ModelColumn | undefined
  rows: PreviewRow[]
  name: string
  total: number
  changes: number
  withContext: boolean
}

export { isRecord } from './values'

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function opArgs(op: DraftOperation): UnknownRecord {
  return isRecord(op.arguments) ? op.arguments : {}
}

function parseOption(value: unknown): { name: string; color?: string } | null {
  if (typeof value === 'string') return { name: value }
  if (!isRecord(value)) return null
  const name = asString(value.name)
  if (name == null) return null
  const color = asString(value.color)
  return color !== undefined ? { name, color } : { name }
}

function parseSorts(value: unknown): { col: string; desc?: boolean }[] {
  if (!Array.isArray(value)) return []
  const result: { col: string; desc?: boolean }[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const col = asString(item.col)
    if (!col) continue
    const desc = asBoolean(item.desc)
    result.push(desc === undefined ? { col } : { col, desc })
  }
  return result
}

function parseViewPatch(raw: unknown): (Partial<ModelView> & UnknownRecord) | undefined {
  if (!isRecord(raw)) return undefined
  const patch: Partial<ModelView> & UnknownRecord = {}
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined) patch[k] = v
  }
  const setString = (key: 'id' | 'name' | 'layout' | 'group' | 'date' | 'chart' | 'chartValue') => {
    const value = asString(raw[key])
    if (value !== undefined) patch[key] = value
    else delete patch[key]
  }
  setString('id')
  setString('name')
  setString('layout')
  setString('group')
  setString('date')
  setString('chart')
  setString('chartValue')
  if (Array.isArray(raw.hidden)) patch.hidden = asStringArray(raw.hidden)
  else delete patch.hidden
  if (Array.isArray(raw.filters)) patch.filters = raw.filters.filter(isRecord)
  else delete patch.filters
  if (Array.isArray(raw.sorts)) patch.sorts = parseSorts(raw.sorts)
  else delete patch.sorts
  return patch
}

const VIEW_KEYS = new Set([
  'id',
  'name',
  'layout',
  'group',
  'date',
  'chart',
  'chartValue',
  'filters',
  'sorts',
  'hidden',
])

export const databaseKey = (op: DraftOperation): string | undefined =>
  asString(op.database) || asString(opArgs(op).database_id)

// Project the proposed operations only. This does not call change(), setCell() or the sync layer.
export function previewModel(
  doc: Pick<Notebook, 'pages' | 'dbs'> | null | undefined,
  did: string,
  ops: readonly DraftOperation[],
  tab?: number,
): PreviewModelResult {
  const docPages = doc?.pages || {}
  const docDbs = doc?.dbs || {}
  const safeDoc: Pick<Notebook, 'pages' | 'dbs'> = { pages: docPages, dbs: docDbs }
  const current = docDbs[did]
  const creation = ops.find((op) => op.tool === 'create_database')
  const base = creation && isRecord(creation.arguments) ? creation.arguments : undefined
  const creationColumns = Array.isArray(creation?.columns) ? creation.columns : undefined
  const baseColumns = Array.isArray(base?.columns) ? base.columns : []
  const cols: readonly unknown[] =
    creationColumns ||
    (base
      ? [{ id: 'title', type: 'title', name: asString(base.title_column) || '名称' }, ...baseColumns]
      : current?.columns || [{ id: 'title', type: 'title', name: '名称' }])
  const columns: ModelColumn[] = []
  const append = (col: unknown) => {
    if (!isRecord(col)) return
    const type = asString(col.type)
    const name = asString(col.name)
    if (!type || name == null) return
    const rawId = asString(col.id)
    if (!columns.some((c) => (Boolean(rawId) && c.id === rawId) || c.name === name)) {
      const { target: rawTarget, ...rest } = col
      const target = asString(rawTarget)
      const options = (Array.isArray(col.options) ? col.options : [])
        .map(parseOption)
        .filter((x): x is { name: string; color?: string } => x !== null)
      const next: ModelColumn = {
        ...rest,
        type,
        name,
        id: rawId || 'field-' + columns.length,
        ...(target !== undefined ? { target } : {}),
        options,
      }
      columns.push(next)
    }
  }
  cols.forEach(append)
  const page = asString(creation?.target) || current?.page || 'draft'
  const dbTitle = asString(base?.title) || asString(current?.title) || '数据库'
  const dbOrder: string[] = []
  const db: ModelDatabase & Data = {
    ...current,
    id: did,
    title: dbTitle,
    page,
    columns,
    order: dbOrder,
  }
  const copy: Pick<Notebook, 'pages' | 'dbs'> = {
    ...(doc || {}),
    pages: { ...docPages },
    dbs: { ...docDbs, [did]: db },
  }
  const columnId = (key?: string) => (key ? columns.find((c) => c.id === key || c.name === key)?.id : undefined)
  const mainView: ModelView = { name: '表格', layout: 'table', hidden: [], filters: [], sorts: [] }
  const creationPatch = parseViewPatch(creation?.view)
  const baseLayout = asString(base?.layout)
  const firstView: ModelView = creationPatch
    ? { ...mainView, ...creationPatch, layout: creationPatch.layout || mainView.layout }
    : baseLayout
      ? {
          ...mainView,
          layout: baseLayout,
          chart: asString(base?.chart),
          group: columnId(asString(base?.group_by)),
          date: columnId(asString(base?.date_column)),
          chartValue: columnId(asString(base?.chart_value)),
        }
      : { ...mainView }
  const changesViews = ops.some(op => op.tool === 'create_view' || op.tool === 'update_view' || op.tool === 'link_database')
  const source = !creation && current && changesViews ? sourceBlock(safeDoc, current)?.views : undefined
  const views: ModelView[] = (source || []).map(view => ({ ...mainView, ...parseViewPatch(view) }))
  if (!views.length && (creation || !changesViews)) views.push(firstView)
  let proposedTab: number | undefined
  const records = new Map<string, DraftOperation>()
  for (const op of ops) {
    const a = opArgs(op)
    if (op.tool === 'add_property') {
      const prop = op.column || a.column || (a.name && a.type ? a : null)
      if (prop) append(prop)
    }
    if (op.tool === 'create_view' || op.tool === 'update_view' || op.tool === 'link_database') {
      const viewId = asString(a.view_id)
      const existing = viewId ? views.find(v => v.id === viewId) : undefined
      const opViewPatch = parseViewPatch(op.view)
      let nextView: ModelView
      if (opViewPatch) {
        nextView = {
          ...mainView, ...existing, ...opViewPatch,
          id: opViewPatch.id || viewId,
          layout: opViewPatch.layout || existing?.layout || mainView.layout,
        }
      } else {
        const extraArgs: UnknownRecord = {}
        for (const [k, v] of Object.entries(a)) {
          if (v !== undefined && !VIEW_KEYS.has(k)) extraArgs[k] = v
        }
        const filters = Array.isArray(a.filters)
          ? a.filters
              .filter(isRecord)
              .map((f) => {
                const col = columnId(asString(f.property))
                return col ? { ...f, col } : null
              })
              .filter((f): f is UnknownRecord & { col: string } => f !== null)
          : existing?.filters || []
        const sorts = Array.isArray(a.sorts)
          ? a.sorts
              .filter(isRecord)
              .map((f) => {
                const col = columnId(asString(f.property))
                if (!col) return null
                const desc = asBoolean(f.desc)
                return desc === undefined ? { col } : { col, desc }
              })
              .filter((f): f is { col: string; desc?: boolean } => f !== null)
          : existing?.sorts || []
        const hidden = Array.isArray(a.hidden)
          ? a.hidden.map((k) => columnId(asString(k))).filter((id): id is string => Boolean(id))
          : existing?.hidden || []
        const resolvedId = asString(a.id) ?? existing?.id
        nextView = {
          ...mainView,
          ...existing,
          ...extraArgs,
          ...(resolvedId ? { id: resolvedId } : {}),
          name: asString(a.name) ?? existing?.name ?? mainView.name,
          layout: asString(a.layout) || existing?.layout || mainView.layout,
          group: a.group_by === '' ? undefined : columnId(asString(a.group_by)) || existing?.group,
          date: columnId(asString(a.date_column)) || existing?.date,
          chart: asString(a.chart) || existing?.chart,
          chartValue: a.chart_value === '' ? undefined : columnId(asString(a.chart_value)) || existing?.chartValue,
          filters,
          sorts,
          hidden,
        }
      }
      const i = views.findIndex((v) => Boolean(v.id) && v.id === nextView.id)
      const index = i < 0 ? views.length : i
      views[index] = nextView
      if (!creation) proposedTab ??= index
    }
    if (op.tool !== 'create_record' && op.tool !== 'update_record') continue
    const key = asString(op.target) || asString(a.page_id) || asString(op.record)
    if (!key) continue
    const p: Page | undefined = copy.pages[key]
    const props: UnknownRecord = isRecord(p?.props) ? { ...p.props } : {}
    const incoming = isRecord(a.properties) ? a.properties : {}
    const fields = isRecord(op.fields) ? op.fields : undefined
    let rowTitle = asString(a.title) ?? p?.title ?? ''
    for (const col of columns) {
      if (col.type === 'title') {
        // Stored plans used to carry null for the title field. Property
        // updates are applied after the explicit title by the record writer.
        const key = Object.hasOwn(incoming, col.id) ? col.id : col.name
        const proposed = Object.hasOwn(incoming, key) ? incoming[key] : undefined
        rowTitle = asString(fields?.[col.id]) ?? (proposed === null ? '' : asString(proposed) ?? rowTitle)
        continue
      }
      if (fields && Object.hasOwn(fields, col.id)) props[col.id] = fields[col.id]
      else if (Object.hasOwn(incoming, col.id)) props[col.id] = incoming[col.id]
      else if (Object.hasOwn(incoming, col.name)) props[col.id] = incoming[col.name]
      else if (!p && col.type === 'status' && col.options?.length) props[col.id] = col.options[0].name
    }
    const parent = Object.hasOwn(a, 'parent_record_id') ? asString(a.parent_record_id) || page : p?.parent || page
    copy.pages[key] = {
      ...p,
      id: key,
      db: did,
      parent,
      title: rowTitle,
      blocks: Array.isArray(p?.blocks) ? p.blocks : [],
      props,
      trash: false,
      template: false,
    }
    records.set(key, op)
  }
  const safeTab = tab !== undefined && Number.isFinite(tab) ? Math.trunc(tab) : proposedTab ?? 0
  const idx = Math.min(Math.max(safeTab, 0), views.length - 1),
    active = views[idx]
  // Show existing records only in view/structure previews. A record-only plan focuses on its exact changes.
  const withContext = !base && (changesViews || !records.size)
  const order = new Set<string>(withContext ? current?.order : [])
  for (const id of records.keys()) order.add(id)
  db.order = [...order]
  const result = query(copy, db, active)
  const visible: ModelColumn[] = visibleCols(db, active)
  const group =
    columns.find((c) => c.id === active.group) ||
    (!ops.some((op) => {
      const view = isRecord(op.view) ? op.view : undefined
      return (Boolean(active.id) && asString(view?.id) === active.id) || opArgs(op).group_by === ''
    }) &&
      (columns.find((c) => ['status', 'select', 'person'].includes(c.type)) ||
        (active.layout === 'chart' ? columns[0] : undefined)))
  const rows: PreviewRow[] = result.slice(0, 100).map((p) => {
    const raw: Record<string, unknown> = Object.create(null)
    const fields: Record<string, string> = Object.create(null)
    for (const c of columns) {
      raw[c.id] = cell(copy, p, c)
      fields[c.id] = display(copy, p, c)
    }
    return { key: p.id, op: records.get(p.id), raw, fields }
  })
  return {
    columns: visible,
    schema: columns,
    views,
    idx,
    active,
    group: group || undefined,
    rows,
    name: dbTitle,
    total: result.length,
    changes: records.size,
    withContext,
  }
}
