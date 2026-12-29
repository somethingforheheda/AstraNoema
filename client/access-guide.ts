import { S } from '../public/state.js'
import { readOnly } from '../public/model.js'
import { div, h, L, span } from '../public/ui.js'
import type { Page, State } from './net'
import type { AccessPreviewResponse, OtherAccessPath, SharingResponse } from './member-data'
import { labels } from './widgets'

// An explanation of one entry, never a grant or a union of visitor and account roles.
type Entry = {
  role: number
  guest?: boolean
  general?: boolean
  children?: boolean
  records?: boolean
  uploads?: boolean
  owner?: boolean
  current?: boolean
  heading?: string
  tables?: AccessPreviewResponse['tables']
}
type Routes = Pick<SharingResponse, 'general' | 'public' | 'paths'>
const list = (items: string[]) => items.filter(Boolean).join(L('、', ', '))
const label = (text: string, body: string) => div('bl-rights-line', h('strong', '', text), span('', body))
const muted = (text: string) => div('bl-rights-note', text)
const routeName = (general?: boolean) => general ? L('原页链接', 'Page link') : L('发布链接', 'Published link')
const active = (link?: { expires: number } | null) => !!link && link.expires > Date.now()
export const publicLevel = (meta: Routes) => active(meta.public) ? meta.public!.role : 0
const via = (meta: Routes) => (meta.paths ?? []).filter(p => p.up && active(p))
export const otherEntry = (meta: Routes) => !!publicLevel(meta) || active(meta.general) || via(meta).length > 0

function pathLabel(path: OtherAccessPath) {
  return L('「' + (path.title || '未命名') + '」', '“' + (path.title || 'Untitled') + '” ') +
    routeName(path.general) + ' · ' + labels[path.role]
}

export function entryNotice(meta: Routes, closing?: 'general' | 'published' | 'grant') {
  const other = [
    closing !== 'general' && active(meta.general) ? routeName(true) + ' · ' + labels[1] : '',
    closing !== 'published' && publicLevel(meta) ? routeName() + ' · ' + labels[publicLevel(meta)] : '',
    ...via(meta).map(pathLabel),
  ].filter(Boolean)
  return [
    closing === 'grant' ? '' : L('已有账号授权继续生效。', 'Account grants still apply.'),
    other.length ? L('仍可通过 ' + list(other) + ' 访问本页。', 'Still accessible via ' + list(other) + '.') : '',
  ].join(L('', ' '))
}

export function accountNotice(meta: Routes, role?: number) {
  const node = div('bl-rights-note')
  node.append(L('已获授权的账号登录后按账号权限访问。个人、群组、工作区和继承授权取较高档，再应用锁定与行列规则。',
    'Signed-in accounts with access use their highest personal, group, workspace or inherited grant, subject to locks and row and field rules.'))
  const paths = via(meta)
  if (paths.length) node.append(div('bl-paths', L('上级入口仍有效 · ', 'Also accessible through '), list(paths.map(pathLabel))))
  const max = Math.max(publicLevel(meta), active(meta.general) ? 1 : 0, ...paths.map(p => p.role))
  if (max && (role === undefined || max > role))
    node.append(guestWarning(max))
  return node
}
function guestWarning(role: number) {
  return div('bl-rights-alert', role === 4
    ? L('只读成员退出登录后，仍可凭可编辑链接修改公开内容。要限制编辑，请先收紧公开链接，再逐人授权。',
        'Viewers can edit via this link when signed out. Restrict public editing before granting individual access.')
    : role === 2
    ? L('持链接者退出登录后仍可评论。', 'Link holders can still comment when signed out.')
    : L('撤销账号授权后，持链接者仍可查看公开内容。', 'Removing account access still leaves public viewing available.'))
}

export function routeNotice(meta: Routes, entry: Entry) {
  const node = div('bl-rights-note')
  const current = publicLevel(meta)
  const upstream = via(meta)
  if (upstream.length) node.append(div('bl-paths',
    L('从上级进入本页时，沿用上级链接权限 · ', 'Entering from a parent uses its link · '), list(upstream.map(pathLabel))))
  if (entry.general && current) node.append(div('bl-paths', L('独立发布链接仍为', 'The separate published link remains ') + labels[current]))
  if (!entry.general && active(meta.general)) node.append(div('bl-paths', L('原页链接仍可免登录查看。', 'The page link remains viewable without signing in.')))
  const children = (meta.paths ?? []).filter(p => !p.up && active(p) &&
    (entry.general ? p.ordinary && entry.records : (!p.children || entry.children) && (!p.records || entry.records)))
  if (children.length) {
    node.append(div('bl-paths', L('从本页进入下列页面时为“' + labels[entry.role] + '”。单独打开时分别为 ',
      'From here, these pages use “' + labels[entry.role] + '”. Their own URLs use '), list(children.map(pathLabel))))
  }
  node.append(L('有本页权限的账号登录后按账号权限访问。访客只用当前链接，权限不叠加。',
    'Account access takes priority. Guests use only this link.'))
  if (!entry.general && current > entry.role)
    node.append(muted(L('确认保存前，当前发布链接仍为“' + labels[current] + '”。',
      'Until saved, the active published link still allows “' + labels[current] + '”.')))
  const max = Math.max(entry.role, entry.general ? current : 0, ...upstream.map(p => p.role))
  if (max >= 2) node.append(guestWarning(max))
  return node
}

// Use the explicit lock map: the read projection also marks an ordinary page
// locked for content-only users even when its source records are editable.
function sourceActions(page: Page, entry: Entry, info: State, id: string, locked: boolean) {
  const db = S.doc?.dbs[id]
  const { guest, role } = entry
  const assigned = guest && (entry.current ? info.share?.noCreate?.includes(id)
    : !!info.rules?.[id]?.person && info.rules[id].onlyAssigned)
  const allowed = !guest || entry.records
  const editor = !!allowed && !locked && role >= 3 && !assigned && !db?.trash
  const tablePreview = entry.tables?.find(t => t.source === id)
  const change = tablePreview?.add ?? (editor && (!db?.locked || role === 5))
  const protectedSchema = role < 5 && !!(info.rules?.[id] || info.schemaLocked?.[id])
  const schema = change && !guest && role >= 4 && !protectedSchema && !db?.locked
  const restricted = entry.current ? info.readOnly?.[id] ?? [] : []
  const writable = db?.columns.some(c => !readOnly.includes(c.type) && !(guest && c.type === 'person') &&
    !restricted.includes(c.id) && (!guest || (info.rules?.[id]?.columns?.[c.id]?.default ?? 4) >= 3))
  const editorCells = tablePreview ? tablePreview.columns.some(c => c.edit) : editor && writable !== false
  const canTrash = !guest && (tablePreview?.edit ?? editor)
  const whole = page.database ? role === 5 && !locked : schema
  const block = !page.database && !guest && role >= 4 && !locked
  const notes = []
  if (!allowed) notes.push(L('未包含源记录，访客无法查看或编辑这些记录。', 'Source records are excluded. Visitors cannot view or edit them.'))
  else if (assigned) notes.push(L('仅限被分配者，访客不能查看或新增记录。', 'Assignees only. Visitors cannot view or add records.'))
  else if (role >= 3) {
    if (db?.locked) notes.push(role === 5
      ? L('数据库已锁定，先解锁再改结构。', 'Unlock the database to change its structure.')
      : L('数据库已锁定，不能新增或调整顺序。', 'Database locked. No additions or reordering.'))
    if (protectedSchema && !guest && role >= 4) notes.push(L('记录或字段受保护，不能改结构或回收整库。', 'Protected rows or fields prevent schema changes and database removal.'))
    if (editorCells) notes.push(L('只能修改或清空未锁定记录的可写值。', 'Only writable cells in unlocked records can be changed or cleared.'))
    if (guest && db?.columns.some(c => c.type === 'person')) notes.push(L('访客不能修改人员字段。', 'Visitors cannot change people fields.'))
    if (!guest && page.database) notes.push(L('整页数据库需完全访问才能回收。', 'Trashing a full-page database requires full access.'))
    if (whole) notes.push(L('仍被引用的库会保留。', 'Referenced databases are retained.'))
  }
  const actions = [
    ['add', L('新增记录', 'Add a record'), change],
    ['clear', L('清空单元格', 'Clear a cell'), editorCells],
    ['row', L('删除整条记录', 'Delete a record'), canTrash],
    ['column', L('删除字段列', 'Delete a field'), schema],
    ['block', L('移除源数据库块', 'Remove source block'), block],
    ['database', L('删除整个数据库', 'Delete database'), whole],
  ] as const
  const table = div({ class: 'bl-rights-grid', role: 'list' })
  table.dataset.source = id
  for (const [key, name, ok] of actions) {
    const item = div({ class: 'bl-rights-item', role: 'listitem' },
      span('', name), h('b', '', ok ? L('可以', 'Yes') : L('不能', 'No')))
    item.dataset.action = key
    item.dataset.allowed = String(!!ok)
    table.append(item)
  }
  if (whole || canTrash) notes.push(L('删除指移入回收站。永久删除另需权限。', 'Deletion moves items to trash. Permanent deletion requires separate rights.'))
  return div('bl-rights-source',
    page.blocks.filter(b => b.type === 'database' && !b.linked).length > 1
      ? h('strong', '', typeof db?.title === 'string' && db.title || L('源数据库', 'Source database')) : null,
    table, notes.length ? muted(notes.join(L('', ' '))) : null)
}

export function accessGuide(page: Page, entry: Entry) {
  const info: State = S.team.info
  const { role, guest, records, children, uploads } = entry
  const owner = entry.owner && role === 5
  const locked = !!info.pageLocks?.[page.id] || (!!page.locked && (!entry.current || role >= 4))
  const record = !!page.db || !!info.records?.[page.id]
  const blocks = page.blocks.filter(b => b.type === 'database')
  const sources = [...new Set(blocks.filter(b => b.db && !b.linked).map(b => b.db!))]
  const hasLinked = blocks.some(b => b.linked)
  const ordinary = !page.database
  const allow: string[] = [], deny: string[] = []
  const node = div('bl-rights')
  node.dataset.level = String(role)
  node.dataset.identity = guest ? 'guest' : 'account'
  if (entry.heading) node.append(h('strong', 'bl-rights-heading', entry.heading))
  if (!role) {
    node.append(muted(L('此项不再提供访问权限，其他授权和链接单独生效。', 'This grant provides no access. Other grants and links still apply.')))
    return node
  }
  const edit = !locked && role >= (record ? 3 : 4)
  const editRows = !locked && role >= 3 && sources.length > 0 && (!guest || records)
  const add = (ok: boolean | undefined, action: string) => (ok ? allow : deny).push(action)
  allow.push(L('查看内容和可见附件', 'View content and shared files'))
  add(role >= 2, L('评论和回复', 'Comment and reply'))
  if (ordinary) add(edit, record ? L('修改记录正文', 'Edit record content') : L('修改页面正文', 'Edit page content'))
  else add(edit, L('修改页面标题', 'Edit page title'))
  if (record) add(edit && !guest, L('回收本条记录', 'Trash this record'))
  if (editRows && role === 3) allow.push(L('编辑获准记录', 'Edit permitted records'))
  if (!guest && ordinary && role >= 4 && !locked) allow.push(L('创建子页', 'Create subpages'))
  else if (guest) deny.push(L('创建或删除子页', 'Create or delete subpages'))
  const canUpload = guest ? role === 4 && uploads : role >= 3 && (edit || editRows)
  add(canUpload, L('上传附件', 'Upload files'))
  add(role === 5, L('管理共享', 'Manage sharing'))
  if (role === 5) add(owner, L('管理公开链接', 'Manage public links'))
  if (guest && role === 4 && (sources.length || records)) deny.push(L('增删改字段', 'Add, remove or edit fields'))
  if (locked) node.append(div('bl-rights-alert', role === 5
    ? L('页面已锁定，先解锁再编辑。', 'Page locked. Unlock it before editing.')
    : L('页面已锁定，无法修改正文或源库单元格。', 'Page locked. Page content and source cells are read-only.')))
  node.append(label(L('能做', 'Can'), list(allow)))
  if (deny.length) node.append(label(L('不能做', 'Cannot'), list(deny)))
  for (const id of sources) node.append(sourceActions(page, entry, info, id, locked))
  if (record) node.append(muted(L('记录正文与字段分开授权。修改字段还要有源库和该列的权限。', 'Record content and fields are separate. Field changes also require source and column access.')))
  if (guest) node.append(muted([
    children ? L('包括允许继承的子页。', 'Includes inheriting subpages.') : L('不含普通子页。', 'Excludes subpages.'),
    records ? L('仅含范围内源库的获准记录。', 'Includes permitted source records.') : !sources.length ? L('不含源库记录。', 'Source records excluded.') : '',
  ].join(L('', ' '))))
  else if (page.blocks.some(b => b.type === 'page')) node.append(muted(L('子页只在开启继承时沿用本授权。', 'Only inheriting subpages receive this grant.')))
  if (hasLinked) node.append(muted(guest
    ? L('关联视图不额外公开源库。源库须在当前链接范围内。', 'Linked views grant no access to sources outside this link.')
    : L('关联视图不授予源库权限。查看或修改记录取决于源库授权。', 'Linked views grant no source access. Source permissions govern the records.')))
  if (guest && (children || page.blocks.some(b => b.type === 'link' || b.type === 'page' || b.html?.includes('/s/') || typeof b.url === 'string' && b.url.includes('/s/'))))
    node.append(muted(L('站内引用不会扩大范围。正文里粘贴的独立公开网址按目标链接权限打开。',
      'Internal references grant no extra access. A pasted public URL opens under its own permissions.')))
  return node
}

export function liveGuide() {
  const node = div({ class: 'bl-rights-live', 'aria-live': 'polite' })
  node.setAttribute('aria-atomic', 'true')
  return node
}
