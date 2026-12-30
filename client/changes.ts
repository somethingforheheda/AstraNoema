import { isRecord } from './values.ts'
import { normalizeColumnGroups } from '../public/model.js'
import type { Block, Data, IDMap } from './net'

type UnknownRecord = Record<string, unknown>


function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

function asTable(value: unknown): UnknownRecord {
  if (!isRecord(value)) throw new TypeError('Invalid table')
  return value
}

export type SoftUndoBlock = UnknownRecord & {
  db?: unknown
  linked?: unknown
}

export type SoftUndoPage = UnknownRecord & {
  id?: string
  db?: unknown
  template?: unknown
  trash?: unknown
  blocks?: readonly SoftUndoBlock[]
}

export type SoftUndoDatabase = UnknownRecord & {
  id?: string
  page?: string
  seq?: unknown
  order?: string[]
  templates?: unknown
  trash?: unknown
  removed?: unknown
}

export type SoftUndoDocument = {
  pages: IDMap<SoftUndoPage>
  dbs: IDMap<SoftUndoDatabase>
}

export type SoftUndoReverse = {
  pages?: IDMap<unknown>
  dbs?: IDMap<unknown>
}

type FilterRule = UnknownRecord & {
  col?: unknown
  op?: unknown
  value?: unknown
  filters?: unknown
}

export type PrivateCopySource = {
  name?: unknown
  home?: unknown
  pages?: unknown
  dbs?: unknown
}

export type RemappedDatabase = UnknownRecord & {
  id: string
  page: string
  order: string[]
  templates: string[]
}

export type RemappedPage = UnknownRecord & {
  id: string
  parent: string | null
  blocks: unknown[]
}

export type PrivateCopyResult = {
  schema: 1
  name: string
  favorites: string[]
  pages: IDMap<RemappedPage>
  dbs: IDMap<RemappedDatabase>
  home: string | undefined
}

// The server does not permit a single action to erase a persisted page. Turn
// undo of an insertion into a move to Trash. Redo restores the same stable ID.
export function softUndo(
  after: SoftUndoDocument,
  before: SoftUndoDocument,
  reverse: SoftUndoReverse,
  stored: (k: 'pages' | 'dbs', id: string) => boolean,
) {
  const stamp = Date.now()
  const reversePages = reverse.pages
  const made = new Set(
    reversePages ? Object.keys(reversePages).filter((id) => reversePages[id] === null && stored('pages', id)) : [],
  )
  for (const id of made) {
    const p = after.pages[id]
    if (!p) continue
    before.pages[id] = { ...structuredClone(p), trash: stamp }
    const dbId = typeof p.db === 'string' ? p.db : ''
    if (!dbId || !before.dbs[dbId]) continue
    const db = before.dbs[dbId],
      next = after.dbs[dbId]
    // A soft-deleted import must also fit the restored schema. Redo still
    // has the original values in the history entry.
    const props = before.pages[id].props
    if (isRecord(props) && isArray(db.columns) && isArray(next?.columns)) {
      const columns = new Map(db.columns.filter(isRecord).map(c=>[c.id,c]))
      for (const c of next.columns.filter(isRecord)) {
        if (typeof c.id !== 'string' || !Object.hasOwn(props,c.id)) continue
        const previous = columns.get(c.id)
        if (!previous) { delete props[c.id]; continue }
        if (!Array.isArray(previous.options) || !Array.isArray(c.options)) continue
        const allowed = new Set(previous.options.map(o=>o.name))
        const removed = new Set(c.options.map(o=>o.name).filter(name=>!allowed.has(name)))
        const value = props[c.id]
        if (Array.isArray(value)) props[c.id] = value.filter(x=>!removed.has(x))
        else if (removed.has(value)) delete props[c.id]
      }
    }
    // Record numbers are monotonic. Keep the reserved number and original position.
    const dbSeq = typeof db.seq === 'number' && Number.isFinite(db.seq) ? db.seq : 0
    const nextSeq = typeof next?.seq === 'number' && Number.isFinite(next.seq) && next.seq ? next.seq : 0
    db.seq = Math.max(dbSeq, nextSeq)
    const key = p.template ? 'templates' : 'order'
    const currentList = db[key]
    const list = isArray(currentList) ? currentList : (db[key] = [])
    if (!list.includes(id)) {
      const nextList = next?.[key]
      const pos = isArray(nextList) ? nextList.indexOf(id) : -1
      list.splice(pos < 0 ? list.length : pos, 0, id)
    }
  }
  const reverseDbs = reverse.dbs
  if (!reverseDbs) return
  for (const id of Object.keys(reverseDbs)) {
    if (reverseDbs[id] !== null || !stored('dbs', id)) continue
    const afterDb = after.dbs[id]
    if (!afterDb) continue
    const db = (before.dbs[id] = structuredClone(afterDb))
    if (typeof db.page === 'string' && made.has(db.page)) continue
    const hostPage = typeof db.page === 'string' ? after.pages[db.page] : undefined
    const blocks = hostPage?.blocks || []
    const index = blocks.findIndex((b) => b.db === id && !b.linked)
    db.trash = stamp
    if (index >= 0) {
      const order = isArray(db.order) ? db.order : []
      const templates = isArray(db.templates) ? db.templates : []
      db.removed = { block: structuredClone(blocks[index]), index, rows: [...order, ...templates] }
    }
  }
}
// A workspace backup belongs to its source instance. Remap page and database
// identifiers so that importing even the same backup twice creates independent
// personal copies. Block IDs, property IDs and asset hashes are local references.
export function privateCopy(source: PrivateCopySource | Data, fresh: () => string): PrivateCopyResult {
  const sourcePages = asTable(source.pages)
  const sourceDbs = asTable(source.dbs)
  const pages: IDMap<RemappedPage> = {},
    dbs: IDMap<RemappedDatabase> = {}
  const mapping = (table: UnknownRecord) => new Map(Object.keys(table).map((id) => [id, fresh()]))
  const pids = mapping(sourcePages),
    dids = mapping(sourceDbs)
  const list = (ids: readonly unknown[]): string[] => {
    const out: string[] = []
    for (const item of ids) {
      if (typeof item !== 'string') continue
      const next = pids.get(item)
      if (next) out.push(next)
    }
    return out
  }
  const html = (value: string) =>
    value
      .replace(/\s+(?:data-person|data-bl-private|contenteditable)=["'][^"']*["']/gi, '')
      .replace(
        /(href=["']#\/|data-ref=["'])([\w-]+)/g,
        (_: string, k: string, id: string) => k + (pids.get(id) ?? 'unavailable'),
      )
  const colTypes = new Map<string, Map<string, string>>()
  for (const [id, val] of Object.entries(sourceDbs)) {
    const nextId = dids.get(id)
    if (!nextId || !isRecord(val)) continue
    const types = new Map<string, string>()
    if (isArray(val.columns)) {
      for (const col of val.columns) {
        if (isRecord(col) && typeof col.id === 'string' && typeof col.type === 'string') {
          types.set(col.id, col.type)
        }
      }
    }
    colTypes.set(nextId, types)
  }
  const remapRules = (rules: readonly unknown[], typesByCol: Map<string, string>): FilterRule[] => {
    const out: FilterRule[] = []
    for (const f of rules || []) {
      if (!isRecord(f)) continue
      if (isArray(f.filters)) {
        const nested = remapRules(f.filters, typesByCol)
        if (nested.length) out.push({ ...f, filters: nested })
        continue
      }
      const col = typeof f.col === 'string' ? f.col : ''
      const op = typeof f.op === 'string' ? f.op : ''
      const kind = typesByCol.get(col)
      if (kind === 'person') {
        if (op === 'empty' || op === 'notEmpty') out.push(f)
        continue
      }
      if (kind === 'relation' && op !== 'empty' && op !== 'notEmpty') {
        if (isArray(f.value)) {
          const next = list(f.value)
          if (next.length) out.push({ ...f, value: next })
        } else if (typeof f.value === 'string' && f.value) {
          const next = pids.get(f.value)
          if (next) out.push({ ...f, value: next })
        }
        continue
      }
      out.push(f)
    }
    return out
  }
  const remap = (block: unknown): boolean => {
    if (!isRecord(block)) return false
    delete block.agentId
    if (block.type === 'table' && isArray(block.cells)) {
      block.cells = block.cells.map((row) =>
        isArray(row) ? row.map((cell) => (typeof cell === 'string' ? html(cell) : cell)) : row,
      )
    }
    if (typeof block.page === 'string' && block.page) block.page = pids.get(block.page)
    if (typeof block.db === 'string' && block.db) block.db = dids.get(block.db)
    if (typeof block.html === 'string' && block.html) block.html = html(block.html)
    if (block.type === 'database' && typeof block.db === 'string' && block.db && isArray(block.views)) {
      const typesByCol = colTypes.get(block.db) || new Map<string, string>()
      for (const v of block.views) {
        if (!isRecord(v)) continue
        if (isArray(v.filters)) v.filters = remapRules(v.filters, typesByCol)
        if (isArray(v.colors)) v.colors = remapRules(v.colors, typesByCol)
      }
    }
    const type = typeof block.type === 'string' ? block.type : ''
    return !(((type === 'page' || type === 'link') && !block.page) || (type === 'database' && !block.db))
  }
  for (const [id, val] of Object.entries(sourceDbs)) {
    const nextId = dids.get(id)
    if (!nextId || !isRecord(val)) continue
    const d = structuredClone(val)
    const nextPage = typeof d.page === 'string' ? pids.get(d.page) : undefined
    if (!nextPage) throw Error('备份缺少数据库所在页面')
    const order = isArray(d.order) ? list(d.order) : []
    const templates = isArray(d.templates) ? list(d.templates) : []
    if (typeof d.default === 'string' && d.default) d.default = pids.get(d.default)
    if (isArray(d.columns)) {
      for (const col of d.columns) {
        if (!isRecord(col)) continue
        if (typeof col.target === 'string' && col.target) {
          const nextTarget = dids.get(col.target)
          if (nextTarget) col.target = nextTarget
          else {
            delete col.target
            delete col.mirror
            delete col.reverse
          }
        }
      }
    }
    if (isRecord(d.removed)) {
      if (d.removed.block) remap(d.removed.block)
      d.removed.rows = list(isArray(d.removed.rows) ? d.removed.rows : [])
    }
    dbs[nextId] = { ...d, id: nextId, page: nextPage, order, templates }
  }
  for (const [id, val] of Object.entries(sourcePages)) {
    const nextId = pids.get(id)
    if (!nextId || !isRecord(val)) continue
    const p = structuredClone(val)
    const parent = (typeof p.parent === 'string' ? pids.get(p.parent) : undefined) || null
    const blocks = (isArray(p.blocks) ? p.blocks.filter(remap) : []) as Block[]
    normalizeColumnGroups(blocks)
    if (!p.database && !blocks.length) blocks.push({id:fresh(),type:'text',html:''})
    if (typeof p.db === 'string' && p.db) {
      const nextDb = dids.get(p.db)
      if (!nextDb || !dbs[nextDb]) throw Error('备份缺少记录所属的数据库')
      p.db = nextDb
      if (isRecord(p.props)) {
        for (const [colId, colType] of colTypes.get(nextDb) || []) {
          if (colType === 'relation') {
            const raw = p.props[colId]
            if (isArray(raw)) p.props[colId] = list(raw)
            else if (typeof raw === 'string' && raw) p.props[colId] = list([raw])
          }
          // People in another installation cannot be granted access by an imported file.
          if (colType === 'person') delete p.props[colId]
        }
      }
    }
    pages[nextId] = { ...p, id: nextId, parent, blocks }
  }
  // Keep the remapped document valid throughout attachment staging.
  // The destination only adopts pages and databases, never personal favorites.
  const favorites: string[] = []
  const sourceHome = typeof source.home === 'string' ? pids.get(source.home) : undefined
  return {
    schema: 1,
    name: typeof source.name === 'string' ? source.name : '',
    favorites,
    pages,
    dbs,
    home: sourceHome || Object.keys(pages).find((id) => !pages[id].trash && !pages[id].parent),
  }
}
type Token = { style: 'same' | 'ins' | 'del'; text: string }
// Local preview, never a model call. Cap quadratic work on long rewrites.
export function textDifference(before: string, after: string): Token[] {
  const a = Array.from(before),
    b = Array.from(after),
    runs: Token[] = []
  function put(style: Token['style'], text: string) {
    if (!text) return
    const last = runs.at(-1)
    if (last?.style === style) last.text += text
    else runs.push({ style, text })
  }
  let left = 0,
    endA = a.length,
    endB = b.length
  while (left < endA && a[left] === b[left]) left++
  while (endA > left && endB > left && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  put('same', a.slice(0, left).join(''))
  const m = endA - left,
    n = endB - left
  if (m * n > 350000 || !m || !n) {
    put('del', a.slice(left, endA).join(''))
    put('ins', b.slice(left, endB).join(''))
  } else {
    const width = n + 1
    const cost = new Uint32Array((m + 1) * width)
    for (let i = m - 1; i >= 0; i--)
      for (let j = n - 1; j >= 0; j--) {
        const k = i * width + j
        cost[k] = a[left + i] === b[left + j] ? 1 + cost[k + width + 1] : Math.max(cost[k + width], cost[k + 1])
      }
    let i = 0,
      j = 0
    while (i < m || j < n) {
      const k = i * width + j
      if (i < m && j < n && a[left + i] === b[left + j]) {
        put('same', a[left + i++])
        j++
      } else if (i < m && (j === n || cost[k + width] >= cost[k + 1])) put('del', a[left + i++])
      else put('ins', b[left + j++])
    }
  }
  put('same', a.slice(endA).join(''))
  return runs
}


export function describePageScope(
  info: {
    areas?: Record<string, string>
    published?: Record<string, number>
    spaces?: { id: string; name: string; kind: string }[]
  } | null | undefined,
  pageId: string,
  now = Date.now(),
  pages?: Record<string, { parent?: string | null }>,
  label: (zh: string, en: string) => string = zh => zh,
) {
  const published = (info?.published?.[pageId] || 0) > now
  let area = info?.areas?.[pageId]
  if (!area && pages) {
    const seen = new Set<string>()
    let cur: string | null | undefined = pageId
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      if (info?.areas?.[cur]) {
        area = info.areas[cur]
        break
      }
      cur = pages[cur]?.parent
    }
  }
  const space =
    area && area !== 'mine' && area !== 'shared'
      ? info?.spaces?.find((s) => s.id === area && s.kind === 'space')
      : undefined
  if (published) {
    return {
      pillIcon: 'globe',
      shareIcon: 'globe',
      text: label('已公开', 'Public'),
      tip: space
        ? label('已发布到网络（所属团队空间：' + space.name + '）· 点击管理分享', 'Published on the web · ' + space.name + ' · Manage sharing')
        : label('已发布到网络 · 点击管理分享', 'Published on the web · Manage sharing'),
      published: true,
    }
  }
  if (space) {
    return {
      pillIcon: 'home',
      shareIcon: 'people',
      text: space.name,
      tip: label('所属团队空间：' + space.name + ' · 点击查看权限', 'Teamspace · ' + space.name + ' · View permissions'),
      published: false,
    }
  }
  if (area === 'shared') {
    return {
      pillIcon: 'people',
      shareIcon: 'people',
      text: label('共享', 'Shared'),
      tip: label('已与他人共享 · 点击管理分享', 'Shared with others · Manage sharing'),
      published: false,
    }
  }
  return {
    pillIcon: 'lock',
    shareIcon: 'lock',
    text: label('私人', 'Private'),
    tip: label('仅自己可见 · 点击共享', 'Only you can access this page · Share'),
    published: false,
  }
}
