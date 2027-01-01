import { S, editing, title } from '../public/state.js'
import { activeDatabase, newPage, pages, query, trashed, uid, type ModelView } from '../public/model.js'
import { attachFilters, filteredView } from '../public/view-filters.js'
import { appendSidebarPages, markSectionToggle, renderSidebar, search } from '../public/navigation.js'
import {
  btn, confirmAction, div, fail, grow, h, ib, icon, item, L, line, pageIcon, pop, pref, preferences,
  prettyTime, promptText, span, stop, submenu, toast,
} from '../public/ui.js'
import { Issue, send, type Block, type Page, type Space } from './net'
import { watchSession } from './widgets'
import { members, share, makePrivate } from './members'
import { inbox, reminder, unread, refresh as refreshSocial } from './social'
import { cfg } from './ai-config'
import { botIdentities, roomsAvailable } from './ai-settings-state'
import { face } from './agent-ui'
import type { CollectionRule } from '../web/collection-schema.ts'
import { isLayout, type Options, type Tab } from './sidebar-layout'
import { bindTeamSpaceDrop } from './sidebar-space-drop'
import { guardCreateGesture, joinedTeamspaces, startCollab } from './sidebar-collab'
import './sidebar.css'

export type { Layout } from './sidebar-layout'

type Group = 'shortcuts' | 'sections'
type Navigation = {
  recent: Page[]
  favorites: Page[]
  tree: Page[]
  sidePage: (page: Page, section: string, depth?: number, tree?: boolean, parent?: string, one?: boolean) => HTMLElement | HTMLElement[]
  trashView: () => void
}
type Choice = { name: string; glyph: string | HTMLElement | SVGSVGElement; run: () => void }
type Section = {
  name: string
  glyph: string
  pages?: Page[]
  entries?: (() => HTMLElement)[]
  empty?: string
  emptyAction?: (event: MouseEvent) => void
  open?: () => void
  add?: (event: MouseEvent) => void
  addLabel?: string
  tree?: boolean
}
const defaultTab = (id: string, name: string, shortcuts: string[], sections: string[]): Tab =>
  ({ id, name, shortcuts, sections, options: {} })
const presets: Record<string, Tab> = {
  home: defaultTab('home', '主页', ['add', 'chat', 'library', 'database', 'meeting'], ['recent', 'favorite', 'shared', 'private', 'spaces']),
  chat: defaultTab('chat', '对话', ['chat', 'agent'], ['chats', 'agents']),
  agenda: defaultTab('agenda', '日程', ['meeting', 'remind'], ['upcoming', 'meetings']),
}
const presetNames: Record<string, [string, string]> = {
  home: ['主页', 'Home'],
  chat: ['对话', 'Chat'],
  agenda: ['日程', 'Agenda'],
}
function tabLabel(tab: Tab) {
  const pair = presetNames[tab.id]
  if (pair && tab.name === pair[0]) return L(pair[0], pair[1])
  return tab.name
}
const tabIcons: Record<string, string> = { home: 'home', chat: 'comment', agenda: 'calendar' }
const sectionMeta: Record<string, [string, string, string]> = {
  recent: ['最近访问', 'Recents', 'history'], favorite: ['收藏', 'Favorites', 'star'], shared: ['共享', 'Shared', 'people'],
  private: ['私人', 'Private', 'lock'], spaces: ['团队空间', 'Teamspaces', 'group'], chats: ['对话历史', 'Chat history', 'comment'],
  agents: ['代理', 'Agents', 'bulb'], upcoming: ['即将开始的活动', 'Upcoming', 'calendar'], meetings: ['会议记录', 'Meetings', 'audio'],
}
const sectionLabel = (key: string): [string, string] | undefined => {
  const pair = sectionMeta[key]
  return pair ? [L(pair[0], pair[1]), pair[2]] : undefined
}
const memberItems = new Set(['add', 'database', 'private', 'spaces'])
const aiItems = new Set(['chat', 'history', 'meeting', 'agent', 'chats', 'agents'])
const available = (key: string) => (S.team.aiEnabled !== false || !aiItems.has(key)) &&
  (S.team.info.canCreate || !memberItems.has(key))
const unlimitedSections = new Set(['private', 'shared', 'favorite', 'spaces'])
export const defaultSectionLimit = (key: string) => (unlimitedSections.has(key) ? 0 : 10)
const limitOptions = [5, 10, 15, 20, 0]
const limitText = (n: number) => n ? n + L(' 项', ' items') : L('全部', 'All')
let draft: Tab[] | undefined
let pending: Tab[] | undefined
let saving = false
let savingRules = false
let dirty = false
let version = 0
let conflict = false
let ownsSidebar: (() => boolean) | undefined
let access: number | undefined
// A feature tab is session-local. It does not modify or take a slot in
// the user's syncable layout, including already full six-tab layouts.
let roomsSelected = false
const roomsEnabled = () => !draft && !S.team.public && S.team.aiEnabled !== false &&
  S.team.info.canCreate && roomsAvailable()
const roomRoute = () => /^#\/ai\/(rooms(?:-new)?|room-[\w-]+|profile-[\w-]+|skills)(?:\?|$)/.test(location.hash)

// A Team adapter can be reused by another account or workspace. Retire stale
// requests before exposing local edits or letting a new session start a save.
function sidebarSession() {
  if (!ownsSidebar?.()) {
    roomsSelected = roomRoute()
    draft = undefined
    dirty = conflict = false
  } else if (access === S.team.access) return ownsSidebar
  else if (draft) {
    // An access change can hide pins. Keep unrelated edits in the open draft.
    const visible = (key: string) => {
      const p = S.doc.pages[key.split(':')[1]]
      return !!p && !!S.team.role(p) && !trashed(S.doc, p)
    }
    for (const tab of draft) {
      tab.shortcuts = tab.shortcuts.filter(key => !key.startsWith('page:') || visible(key))
      for (const key of tab.sections) if (key.startsWith('view:') && !visible(key)) removeKey(tab, 'sections', key)
    }
  }
  pending = undefined
  saving = savingRules = false
  access = S.team.access
  ownsSidebar = watchSession()
  return ownsSidebar
}

function currentTabs(): Tab[] {
  sidebarSession()
  const tabs = draft || pending || S.team.info.sidebar?.tabs || Object.values(presets)
  const visible = tabs.filter(tab => available(tab.id))
  return visible.length ? visible : [presets.home]
}
function currentTab(tabs: Tab[]) {
  return tabs.find((tab) => tab.id === pref.sidebarTab) || tabs[0]
}
function chooseTab(id: string) {
  roomsSelected = false
  pref.sidebarTab = id
  preferences()
  renderSidebar()
}
function customize() {
  sidebarSession()
  if (saving || savingRules) return toast(L('正在保存，请稍后再试', 'Saving, please try again shortly'))
  if (!draft) {
    version = S.team.info.sidebar?.version || 0
    conflict = false
    draft = structuredClone(currentTabs())
  }
  renderSidebar()
}
export function customizeSidebar() {
  customize()
}
export function sidebarOverview() {
  const tabs = currentTabs()
  const active = currentTab(tabs)
  return { tabs: tabs.length, names: tabs.map(tabLabel), sections: active.sections.length }
}

// Keep edits local until Done. Direct menu actions save without blocking navigation.
async function save(tabs: Tab[]) {
  const team = S.team, owner = sidebarSession()
  const current = () => owner === ownsSidebar && owner() && team.access === access
  if (!current()) return
  const queued = saving
  saving = true
  pending = tabs
  renderSidebar()
  if (queued) return
  let redraw = !!draft
  let base = draft ? version : team.info.sidebar?.version || 0
  try {
    while (pending) {
      const next: Tab[] = pending
      const saved = await send<unknown>('sidebar-save', { version: base, tabs: next })
      if (!current()) return
      if (!isLayout(saved) || saved.version !== base + 1) throw Error(L('侧边栏保存结果无效，请重试', 'Invalid sidebar save response. Please retry.'))
      if (saved.version >= (team.info.sidebar?.version || 0)) {
        team.info.sidebar = saved
        team.saveCacheMeta?.()
      } else redraw = true
      base = saved.version
      if (next === pending) pending = undefined
      if (next === draft) {
        draft = undefined
        dirty = conflict = false
      }
    }
  } catch (error) {
    if (!current()) return
    if (error instanceof Issue && error.status === 409) {
      // Keep the local draft until the user explicitly adopts or replaces the
      // other window's layout. Older servers omit the conflict snapshot.
      draft = pending
      dirty = true
      version = base
      const { sidebar } = error.data
      conflict = false
      if (error.data.access === access && (sidebar === null || isLayout(sidebar))) {
        conflict = true
        const known = team.info.sidebar?.version || 0
        if (known === base || (sidebar?.version || 0) >= known) {
          team.info.sidebar = sidebar ?? undefined
          team.saveCacheMeta?.()
        }
        version = team.info.sidebar?.version || 0
      }
    }
    pending = undefined
    redraw = true
    fail(error)
  } finally {
    if (current()) {
      saving = false
      if (redraw) renderSidebar()
    }
  }
}
// Rule edits use the same optimistic version as pins. Never retry a stale copy
// over changes from another tab, or acknowledge an old server ignoring rules.
export async function saveCollections(collections: CollectionRule[], base: number) {
  const team = S.team, owner = sidebarSession()
  const current = () => owner === ownsSidebar && owner() && team.access === access
  if (!current() || team.public) return false
  if (draft || saving || savingRules) throw Error(L('请先完成侧边栏编辑', 'Finish editing the sidebar first'))
  const outdated = L('侧边栏已更新，请重新打开集合', 'The sidebar changed. Reopen the collection.')
  if ((team.info.sidebar?.version || 0) !== base) throw Error(outdated)
  savingRules = true
  try {
    const saved = await send<unknown>('sidebar-save', { version: base, tabs: currentTabs(), collections })
    if (!current()) return false
    if (!isLayout(saved) || saved.version !== base + 1 || saved.version < (team.info.sidebar?.version || 0))
      throw Error(outdated)
    team.info.sidebar = saved
    team.saveCacheMeta?.()
    const rules = saved.collections
    if (!rules || rules.length !== collections.length || collections.some((rule, i) =>
      (Object.keys(rule) as (keyof CollectionRule)[]).some(key => rules[i][key] !== rule[key])))
      throw Error(L('服务端未保存动态集合，请重新打开后重试', 'Collection was not saved. Reopen and retry.'))
    return true
  } catch (error) {
    if (!current()) return false
    if (error instanceof Issue && error.status === 409 && error.data.access === access) {
      const { sidebar } = error.data
      if (isLayout(sidebar) && sidebar.version >= (team.info.sidebar?.version || 0)) {
        team.info.sidebar = sidebar
        team.saveCacheMeta?.()
      }
      throw Error(outdated)
    }
    throw error
  } finally {
    if (current()) {
      savingRules = false
      renderSidebar()
    }
  }
}

function edit(update: (tab: Tab, tabs: Tab[]) => void) {
  sidebarSession()
  if (savingRules) return toast(L('正在保存动态集合', 'Saving collection'))
  if (draft && saving) return
  const tabs = draft || structuredClone(currentTabs())
  update(currentTab(tabs), tabs)
  if (draft) {
    dirty = true
    renderSidebar()
  } else {
    void save(tabs)
  }
}
function finish() {
  sidebarSession()
  if (saving || !draft) return
  if (dirty) void save(draft)
  else {
    draft = undefined
    renderSidebar()
  }
}
function home() {
  const p = S.doc.home && S.doc.pages[S.doc.home]
  const target = !p || trashed(S.doc, p) ? pages(S.doc, false)[0] : p
  if (target) S.navigate(target)
}
function setReminder() {
  const page = editing()
  if (page) reminder(page)
  else toast(L('请先打开一个页面', 'Open a page first'))
}
function shortcuts(): Record<string, Choice> {
  const ai = S.team.ai
  return {
    add: { name: L('新建页面', 'New page'), glyph: 'edit', run: () => S.newPage() },
    chat: { name: L('新建对话', 'New chat'), glyph: 'comment', run: () => ai.chatPage() },
    library: { name: L('页面库', 'Library'), glyph: 'library', run: () => search('', { library: true }) },
    database: { name: L('新建数据库', 'New database'), glyph: 'table', run: () => S.newPage(null, true) },
    history: { name: L('对话历史', 'Chat history'), glyph: 'history', run: () => ai.historyChat() },
    meeting: { name: L('会议速记', 'Meeting notes'), glyph: 'audio', run: () => {
      const page = editing()
      return page && S.team.canEdit(page) ? ai.meeting(page) : toast(L('请先打开可编辑的页面', 'Open an editable page first'))
    } },
    agent: { name: L('新建代理', 'New agent'), glyph: 'bulb', run: () => ai.agentEditor() },
    remind: { name: L('添加提醒', 'Add reminder'), glyph: 'clock', run: setReminder },
    home: { name: L('打开主页', 'Open home'), glyph: 'home', run: home },
    favorites: { name: L('查看收藏', 'Favorites'), glyph: 'star', run: () => search('', { kind: 'fav' }) },
    templates: { name: L('模板中心', 'Templates'), glyph: 'book', run: () => S.templates?.() },
  }
}
function shortcut(key: string, choices: Record<string, Choice>): Choice | undefined {
  if (!available(key)) return
  if (key.startsWith('page:')) {
    const id = key.slice(5), p = S.doc.pages[id]
    if (p && !trashed(S.doc, p)) return { name: title(p), glyph: pageIcon(p, 18), run: () => {
      const live = S.doc.pages[id]
      if (live && !trashed(S.doc, live) && S.team.role(live)) S.navigate(live)
    } }
  } else return choices[key]
}
function shortcutRow(key: string, choice: Choice) {
  const action = btn(choice.glyph, choice.name, choice.run, 'nav-btn' + (key === 'chat' ? ' bl-new-chat' : ''), '', 18)
  const extra = key === 'chat' ? ib('history', L('对话历史', 'Chat history'), () => S.team.ai.historyChat(), 'tiny')
    : key === 'database' && S.team.aiEnabled !== false ? btn('sparkles', 'AI', () => S.team.ai.build(), 'btn small bl-ai-new', L('AI 创建数据库', 'Create database with AI'), 14) : null
  return div('bl-row bl-shortcut', action, extra)
}
type TableBlock = Block & { db: string; views: unknown[] }
type PinnedView = ModelView & { id: string; name: string }
function tableBlock(b: Block): b is TableBlock {
  return b.type === 'database' && typeof b.db === 'string' && Array.isArray(b.views) && !!activeDatabase(S.doc, b.db)
}
function usableView(view: unknown): view is PinnedView {
  return !!view && typeof view === 'object' && 'id' in view && typeof view.id === 'string' &&
    'name' in view && typeof view.name === 'string' && 'layout' in view && typeof view.layout === 'string'
}
function savedView(key: string) {
  const [, pid, bid, vid] = key.split(':')
  const p = S.doc.pages[pid]
  if (!p || trashed(S.doc, p)) return
  const b = p.blocks.find((block): block is TableBlock => block.id === bid && tableBlock(block))
  const v = b?.views.find((view): view is PinnedView => usableView(view) && view.id === vid)
  if (!b || !v) return
  return { p, b, v, db: S.doc.dbs[b.db] }
}
function sectionInfo(key: string): [string, string] | undefined {
  if (!available(key)) return
  if (key.startsWith('view:')) {
    const ctx = savedView(key)
    if (ctx) return [(ctx.db.title || title(ctx.p)) + ' · ' + ctx.v.name, 'table']
    return
  }
  return sectionLabel(key)
}
function addKey(group: Group, key: string) {
  const tab = currentTab(currentTabs())
  if (tab[group].includes(key)) return toast(L('当前选项卡已包含这一项', 'This tab already includes that item'))
  if (tab[group].length >= 25) return toast(L('每个选项卡最多放置 25 个快捷方式或版块', 'Up to 25 shortcuts or sections per tab'))
  if (key.startsWith('view:') && tab.sections.filter(k => k.startsWith('view:')).length >= 3)
    return toast(L('每个选项卡最多固定三个数据库视图', 'Up to 3 pinned database views per tab'))
  edit(tab => tab[group].push(key))
}
function removeKey(tab: Tab, group: Group, key: string) {
  tab[group] = tab[group].filter(k => k !== key)
  if (group === 'sections') delete tab.options[key]
}
export function pinViewItem(p: Page, b: Block, v: Pick<PinnedView, 'id'>) {
  const key = ['view', p.id, b.id, v.id].join(':')
  const tab = currentTab(currentTabs())
  return tab.sections.includes(key)
    ? item('x', L('从侧边栏移除视图', 'Unpin view from sidebar'), () => edit(tab => removeKey(tab, 'sections', key)))
    : item('pin', L('固定到侧边栏', 'Pin to sidebar'), () => addKey('sections', key))
}
function chooseView() {
  S.pickPage(L('选择数据库所在页面', 'Choose a page with a database'), (p: Page) => {
    const options = p.blocks.filter(tableBlock)
    const views = options.flatMap(b => b.views.filter(usableView).map(v => {
      const key = ['view', p.id, b.id, v.id].join(':')
      const label = (S.doc.dbs[b.db].title || title(p)) + ' · ' + v.name
      return item('table', label, () => addKey('sections', key))
    }))
    pop(null, views, { width: 270, sheet: true })
  }, (p: Page) => p.blocks.some(b => tableBlock(b) && b.views.some(usableView)))
}
function addMenu(target: HTMLElement, tab: Tab, group: Group) {
  const actions = shortcuts()
  const shortcutsGroup = group === 'shortcuts'
  const options = Object.keys(shortcutsGroup ? actions : sectionMeta)
    .filter(key => available(key) && !tab[group].includes(key))
    .map(key => {
      const [name, glyph] = shortcutsGroup ? [actions[key].name, actions[key].glyph] : sectionLabel(key)!
      return item(glyph, name, () => addKey(group, key))
    })
  const pin = shortcutsGroup
    ? item('pageRef', L('添加页面快捷方式', 'Add page shortcut'), () =>
        S.pickPage(L('选择要固定的页面', 'Choose a page to pin'), (p: Page) => addKey('shortcuts', 'page:' + p.id),
          (p: Page) => !tab.shortcuts.includes('page:' + p.id)))
    : item('table', L('固定数据库视图', 'Pin database view'), chooseView)
  pop(target, [options, options.length ? line() : null, pin], { width: 220, sheet: true })
}

function move(group: Group, key: string, to: number) {
  edit(tab => {
    const list = tab[group]
    const index = list.indexOf(key)
    if (index < 0 || to < 0 || to >= list.length) return
    list.splice(index, 1)
    list.splice(to, 0, key)
  })
}
function moveToTab(group: Group, key: string, destination: Tab) {
  if (destination[group].length >= 25 && !destination[group].includes(key)) return toast(L('目标选项卡已满', 'Target tab is full'))
  if (key.startsWith('view:') && !destination.sections.includes(key) &&
      destination.sections.filter(k => k.startsWith('view:')).length >= 3) return toast(L('目标选项卡已固定三个视图', 'Target tab already has 3 pinned views'))
  edit((current, tabs) => {
    const next = tabs.find(t => t.id === destination.id)!
    if (!next[group].includes(key)) {
      next[group].push(key)
      if (group === 'sections' && current.options[key]) next.options[key] = current.options[key]
    }
    removeKey(current, group, key)
  })
}
function positionMenu(group: Group, key: string, tab: Tab) {
  const index = tab[group].indexOf(key)
  const others = currentTabs().filter(t => t.id !== tab.id)
  const entry = (direction: number) => {
    const button = item(direction < 0 ? 'up' : 'down', direction < 0 ? L('向上移动', 'Move up') : L('向下移动', 'Move down'),
      () => move(group, key, index + direction))
    button.disabled = !tab[group][index + direction]
    return button
  }
  return [
    entry(-1), entry(1),
    others.length ? submenu('corner', L('移至选项卡', 'Move to tab'), () =>
      others.map(dest => item(tabIcons[dest.id] || 'folder', tabLabel(dest), () => moveToTab(group, key, dest)))) : null,
    item('x', group === 'sections' ? L('移除版块', 'Remove section') : L('移除快捷方式', 'Remove shortcut'), () => edit(tab => removeKey(tab, group, key))),
  ]
}
function sectionMenu(target: HTMLElement, tab: Tab, key: string) {
  const options = tab.options[key] || {}
  const set = (next: Options) => edit(t => { t.options[key] = { ...(t.options[key] || {}), ...next } })
  const checked = (on: boolean) => on ? icon('check', 15) : null
  const limit = options.limit ?? defaultSectionLimit(key)
  const count = submenu('hash', L('显示', 'Show'), () =>
    limitOptions.map(n => item(null, limitText(n), () => set({ limit: n }), checked(limit === n))))
  count.insertBefore(span('meta', limit ? String(limit) : L('全部', 'All')), count.lastChild)
  const order = [['default', L('默认顺序', 'Default')], ['edited', L('最后编辑时间', 'Last edited')], ['title', L('按名称', 'Title')]] as const
  const source = [['all', L('全部共享', 'All shared')], ['mine', L('我共享的', 'Shared by me')], ['others', L('与我共享', 'Shared with me')]] as const
  pop(target, [
    count,
    ['shared', 'private', 'favorite', 'meetings'].includes(key) ?
      submenu('sort', L('排序', 'Sort'), () => order.map(([sort, name]) =>
        item(null, name, () => set({ sort }), checked((options.sort || 'default') === sort)))) : null,
    key === 'shared' ? submenu('people', L('共享来源', 'Shared by'), () => source.map(([source, name]) =>
      item(null, name, () => set({ source }), checked((options.source || 'all') === source)))) : null,
    line(), positionMenu('sections', key, tab),
    line(), item('settings', L('自定义侧边栏', 'Customize sidebar'), customize),
  ], { width: 218, sheet: true })
}

// A handle owns just its own gesture. The rest of the list still scrolls on touch.
function grip(group: Group, key: string, name: string, tab: Tab) {
  const handle: HTMLButtonElement = ib('grip', L('调整「' + name + '」顺序', 'Reorder "' + name + '"'), null, 'tiny bl-sort-grip')
  handle.onkeydown = event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
    stop(event)
    const index = tab[group].indexOf(key)
    move(group, key, index + (event.key === 'ArrowUp' ? -1 : 1))
    document.querySelector<HTMLElement>('#sidebar [data-sort-key="' + key + '"] .bl-sort-grip')?.focus()
  }
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    const row = handle.closest<HTMLElement>('[data-sort-key]')!
    const list = row.parentElement!
    let dest: HTMLElement | undefined
    const clear = () => {
      dest?.classList.remove('drop-before', 'drop-after')
      dest = undefined
      row.classList.remove('bl-dragging')
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = null
    }
    handle.setPointerCapture(event.pointerId)
    handle.onpointermove = e => {
      if (Math.abs(e.clientY - event.clientY) < 4 && !dest) return
      row.classList.add('bl-dragging')
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-sort-key]')
      dest?.classList.remove('drop-before', 'drop-after')
      dest = target && target.parentElement === list && target !== row ? target : undefined
      if (dest) dest.classList.add(tab[group].indexOf(dest.dataset.sortKey!) < tab[group].indexOf(key) ? 'drop-before' : 'drop-after')
    }
    handle.onpointercancel = clear
    handle.onlostpointercapture = clear
    handle.onpointerup = () => {
      const targetDest = dest
      clear()
      if (targetDest) move(group, key, tab[group].indexOf(targetDest.dataset.sortKey!))
    }
  }
  return handle
}
function editGroup(tab: Tab, group: Group) {
  const choices = shortcuts()
  const children = tab[group].map(key => {
    const meta = group === 'sections' ? sectionInfo(key) ??
      (key.startsWith('view:') ? [L('视图不可用，可移除', 'Unavailable view · remove'), 'table'] as const : null) : null
    const choice = group === 'shortcuts' ? shortcut(key, choices) : null
    if (!meta && !choice) return null
    const name = choice?.name || meta![0]
    const glyph = choice?.glyph || meta![1]
    return h('div', { class: 'bl-sort-row', 'data-sort-key': key },
      grip(group, key, name, tab), typeof glyph === 'string' ? icon(glyph, 17) : glyph, span('truncate', name),
      grow(), ib('more', L('管理「' + name + '」', 'Manage "' + name + '"'), (_: Event, t: HTMLElement) =>
        pop(t, positionMenu(group, key, tab), { width: 205, sheet: true }), 'tiny'),
      ib('minus', L('移除「' + name + '」', 'Remove "' + name + '"'), () => edit(t => removeKey(t, group, key)), 'tiny'))
  })
  return div('bl-edit-group', children, btn('plus', group === 'sections' ? L('添加版块', 'Add section') : L('添加快捷方式', 'Add shortcut'),
    (_: Event, t: HTMLElement) => addMenu(t, tab, group), 'nav-btn dim-text'))
}

function addTab(target: HTMLElement) {
  const tabs = currentTabs()
  if (tabs.length >= 6) return toast(L('最多可以添加六个选项卡', 'Up to 6 tabs allowed'))
  const create = (next: Tab) => {
    edit((_, tabs) => tabs.push(structuredClone(next)))
    chooseTab(next.id)
  }
  pop(target, [
    ...Object.values(presets).filter(p => available(p.id) && !tabs.some(tab => tab.id === p.id))
      .map(p => item(tabIcons[p.id], tabLabel(p), () => create(p))),
    item('plus', L('新建选项卡', 'New tab'), () => promptText(L('新建选项卡', 'New tab'), '', (name: string) => {
      if (name.trim()) create(defaultTab(uid(), name.trim().slice(0, 32), [], []))
    }, L('选项卡名称', 'Tab name'))),
  ], { width: 200, sheet: true })
}
function tabMenu(tab: Tab, target: HTMLElement | MouseEvent) {
  const tabs = currentTabs()
  const index = tabs.indexOf(tab)
  const displayName = tabLabel(tab)
  const shift = (direction: number) => edit((_, tabs) => {
    tabs.splice(index + direction, 0, ...tabs.splice(index, 1))
  })
  pop(target, [
    tab.id === 'home' ? item('home', L('打开主页', 'Open home'), home) : null,
    !draft ? item('settings', L('自定义侧边栏', 'Customize sidebar'), customize) : null,
    item('pen', L('重命名选项卡', 'Rename tab'), () => promptText(L('重命名选项卡', 'Rename tab'), displayName, (name: string) => {
      const next = name.trim().slice(0, 32)
      if (next && next !== displayName) edit(t => { t.name = next })
    })),
    index > 0 ? item('left', L('向左移动', 'Move left'), () => shift(-1)) : null,
    index < tabs.length - 1 ? item('right', L('向右移动', 'Move right'), () => shift(1)) : null,
    line(),
    item('refresh', L('重置选项卡', 'Reset tab'), () => confirmAction(L('重置「' + displayName + '」？', 'Reset "' + displayName + '"?'),
      L('快捷方式和版块将恢复为初始设置。', 'Shortcuts and sections will be restored to defaults.'), () => edit((t, all) => {
        all[index] = structuredClone(presets[t.id] || defaultTab(t.id, t.name, [], []))
      }), L('重置', 'Reset'))),
    tabs.length > 1 ? item('trash', L('删除选项卡', 'Delete tab'), () =>
      confirmAction(L('删除「' + displayName + '」？', 'Delete "' + displayName + '"?'), L('只移除该选项卡的布局，所有笔记仍可从页面库打开。', 'Only this tab layout is removed. All notes remain in the library.'),
        () => edit((_, all) => all.splice(index, 1)), L('删除选项卡', 'Delete tab'), true), null, 'danger') : null,
  ], { width: 219, sheet: true })
}
function tabStrip(tab: Tab, rooms: boolean) {
  const tabs = currentTabs()
  const buttons = tabs.map(t => {
    const active = !rooms && t === tab
    const name = tabLabel(t)
    const node = btn(tabIcons[t.id] || 'folder', active ? name : null,
      (_: Event, trigger: HTMLElement) => active ? tabMenu(t, trigger) : chooseTab(t.id),
      'bl-nav-tab' + (active ? ' active' : ''), name, 17)
    node.setAttribute('aria-label', name)
    node.setAttribute('aria-pressed', String(active))
    node.oncontextmenu = (e: MouseEvent) => {
      stop(e)
      if (!active) chooseTab(t.id)
      tabMenu(t, e)
    }
    return node
  })
  if (roomsEnabled()) {
    const label = L('AI 群聊', 'AI groups')
    const node = btn('people', span('truncate', label), () => S.team.ai.chatPage('rooms'),
      'bl-nav-tab bl-room-tab' + (rooms ? ' active' : ''), label, 17)
    node.setAttribute('aria-label', label)
    node.setAttribute('aria-pressed', String(rooms))
    const chat = tabs.findIndex(t => t.id === 'chat')
    buttons.splice(chat < 0 ? 1 : chat + 1, 0, node)
  }
  return div('bl-side-tabs' + (buttons.length > 4 ? ' crowded' : ''), buttons,
    draft && tabs.length < 6 ? ib('plus', L('添加选项卡', 'Add tab'), (_: Event, b: HTMLElement) => addTab(b), 'tiny') : null)
}

const pageArea = (id: string) => S.team.pageArea?.(id) ?? S.team.info.areas[id]

function newTeamPage(space: Space) {
  if (!S.doc || S.team.ended || S.team.public) return
  if (!S.team.canNew()) return
  const liveSpace = S.team.info.spaces.find((item: Space) => item.id === space.id && item.kind === 'space')
  if (!liveSpace || liveSpace.role < 4) {
    toast(L('当前权限无法在此团队空间创建页面', 'You cannot create pages in this teamspace'))
    return
  }
  const p = newPage('')
  if (pref.defaultFull) p.full = true
  if (pref.defaultSmall) p.small = true
  const key = 'team-' + liveSpace.id
  const wasClosed = !!pref.sections[key]
  if (!S.team.createPageInSpace(p, liveSpace.id)) return
  if (wasClosed) {
    markSectionToggle('space', liveSpace.id, true)
    pref.sections[key] = false
    preferences()
  }
  S.navigate(S.doc.pages[p.id], { focus: true })
}
function markPublished(box: HTMLElement) {
  const published = S.team.info.published
  if (!published) return
  const now = Date.now()
  const tip = L('已发布到网络', 'Published to web')
  for (const entry of box.querySelectorAll<HTMLElement>('.side-page[data-page]')) {
    if (published[entry.dataset.page!] > now && !entry.querySelector('.bl-share-mark')) {
      entry.querySelector('.page-open')?.append(h('span', { class: 'bl-share-mark', 'data-tip': tip,
        'aria-label': tip }, icon('globe', 13)))
    }
  }
}
function teamSpace(space: Space, nav: Navigation) {
  const key = 'team-' + space.id
  const closed = pref.sections[key]
  const contents = nav.tree.filter(p => pageArea(p.id) === space.id)
  const toggle = btn(closed ? 'right' : 'down', space.name, () => {
    markSectionToggle('space', space.id, !!closed)
    pref.sections[key] = !closed
    preferences()
    renderSidebar()
  }, 'nav-btn', '', 14)
  toggle.setAttribute('aria-expanded', String(!closed))
  const box = h('div', { class: 'bl-space', 'data-space': space.id }, div('bl-row', toggle,
    space.role >= 4 ? ib('plus', L('在 ' + space.name + ' 新建页面', 'New page in ' + space.name), (event: MouseEvent) => { guardCreateGesture(event); newTeamPage(space) }, 'tiny') : null))
  bindTeamSpaceDrop(box, space)
  if (!closed) {
    if (contents.length) {
      appendSidebarPages(box, contents, key, (p: Page, one?: boolean) => nav.sidePage(p, key, 0, true, '', one), markPublished, true)
    } else {
      box.append(div('side-empty', L('暂无共享页面', 'No shared pages')))
    }
  }
  return box
}
function sharedPages(nav: Navigation, options: Options) {
  const { owners } = S.team.info
  return nav.tree.filter(p => {
    if (pageArea(p.id) !== 'shared') return false
    if (options.source === 'mine') return owners[p.id]
    if (options.source === 'others') return !owners[p.id]
    return true
  })
}
function openView(ctx: { p: Page; b: Block; v: PinnedView }) {
  pref.views[ctx.b.id] = ctx.v.id
  preferences()
  S.navigate(ctx.p, { block: ctx.b.id })
}
function sectionData(key: string, nav: Navigation, options: Options): Section | undefined {
  const info = sectionInfo(key)
  if (!info) return
  const [name, glyph] = info
  const section: Section = { name, glyph }
  const ai = S.team.ai
  const state = S.team.info
  switch (key) {
    case 'recent':
      section.pages = nav.recent
      break
    case 'favorite':
      section.pages = nav.favorites
      section.empty = L('点击页面右上角的星标即可收藏', 'Star a page in the top bar to save it here')
      break
    case 'shared': {
      section.pages = sharedPages(nav, options)
      section.tree = true
      if (state.canCreate && !S.team.public && !S.team.ended) {
        const collabLabel = L('开始协作', 'Start collaborating')
        const runCollab = (event: MouseEvent) => { void startCollab(event) }
        section.add = runCollab
        section.addLabel = collabLabel
        if (options.source !== 'others') {
          section.empty = collabLabel
          section.emptyAction = runCollab
        } else {
          section.empty = L('暂无共享页面', 'No shared pages')
        }
      } else {
        section.empty = L('暂无共享页面', 'No shared pages')
      }
      break
    }
    case 'private':
      section.pages = nav.tree.filter(p => {
        const area = pageArea(p.id)
        return !area || area === 'mine'
      })
      section.tree = true
      section.add = () => S.newPage()
      break
    case 'spaces': {
      const joined = joinedTeamspaces(state.spaces)
      if (!joined.length) return
      section.open = () => members('团队与群组')
      section.entries = joined.map((space: Space) => () => teamSpace(space, nav))
      break
    }
    case 'chats':
      section.open = () => ai.historyChat()
      section.add = () => ai.chatPage()
      section.entries = cfg.chats.map(c => () =>
        btn(c.pinned ? 'star' : 'comment', c.name || L('新对话', 'New chat'), () => ai.chatPage(c.id), 'nav-btn'))
      break
    case 'agents':
      section.open = () => ai.agents()
      section.add = () => ai.agentEditor()
      section.entries = cfg.agents.map(a => () => btn('bulb', a.name, () => ai.agentChat(a.id), 'nav-btn'))
      break
    case 'upcoming': {
      const active = watchSession()
      section.add = setReminder
      const now = Date.now()
      section.entries = (state.upcoming || []).filter(a => a.due > now && !trashed(S.doc, S.doc.pages[a.pid]))
        .map(a => () => {
          const id = 'id' in a && typeof a.id === 'string' ? a.id : undefined
          const open = () => {
            const page = S.doc.pages[a.pid]
            if (active() && page && !trashed(S.doc, page) && S.team.role(page)) S.navigate(page)
          }
          const cancel = async () => {
            if (!id || !active()) return
            try {
              await send('inbox', { id, archive: true })
              if (!active()) return
              await refreshSocial()
              if (active()) toast(L('已取消提醒', 'Reminder cancelled'))
            } catch (err) {
              if (active()) fail(err)
            }
          }
          const openBtn = btn('clock', div('bl-agenda-copy', div('truncate', a.msg || title(S.doc.pages[a.pid])),
            div('truncate', prettyTime(a.due, true))), open, 'nav-btn bl-agenda-row')
          const wrap = div('bl-agenda-item', openBtn,
            id ? ib('x', L('取消提醒', 'Cancel reminder'), () => void cancel(), 'tiny bl-agenda-cancel', 14) : null)
          wrap.oncontextmenu = (e: MouseEvent) => {
            stop(e)
            pop(e, [
              item('arrowUpRight', L('打开页面', 'Open page'), open),
              id ? item('trash', L('取消提醒', 'Cancel reminder'), () => void cancel(), null, 'danger') : null,
            ], { width: 170 })
          }
          return wrap
        })
      section.empty = L('在当前页面添加提醒', 'Add a reminder on this page')
      section.emptyAction = setReminder
      break
    }
    case 'meetings':
      section.pages = pages(S.doc, false).filter((p: Page) =>
        /会议记录|会议纪要|会议速记|meeting notes/i.test(p.title) || p.blocks.some(b => b.type === 'h2' && /会议纪要|会议速记|meeting notes/i.test(b.html)))
      section.add = state.canCreate ? () => S.newPage(null, false, 'meeting') : undefined
      break
    default: {
      const ctx = savedView(key)
      if (!ctx) return
      const view = { ...ctx, configLocked: !!state.schemaLocked[ctx.db.id] }
      attachFilters(view, state.user.id)
      section.pages = query(S.doc, ctx.db, filteredView(view))
      section.open = () => openView(ctx)
    }
  }
  if (section.pages && options.sort === 'edited') {
    section.pages = [...section.pages].sort((a, b) =>
      typeof a.updated === 'number' && typeof b.updated === 'number' ? b.updated - a.updated : 0)
  }
  if (section.pages && options.sort === 'title') {
    // Sort before applying the user's limit. Changing the display language must
    // not replace the first pages, including those without a stored title.
    const keyOf = (p: Page) => p.title || '未命名'
    section.pages = [...section.pages].sort((a, b) => keyOf(a).localeCompare(keyOf(b), 'zh'))
  }
  if (section.pages && !section.open) {
    section.open = () => {
      const ids = new Set(section.pages!.map(p => p.id))
      search('', { title: section.name, allow: (p: Page) => ids.has(p.id) })
    }
  }
  return section
}
function sectionDrop(header: HTMLElement, key: string) {
  const source = () => {
    const p = S.drag?.type === 'page' && S.doc.pages[S.drag.id]
    if (!p || p.parent || p.db || !S.team.info.owners[p.id]) return
    const area = S.team.info.areas[p.id]
    if (key === 'private' && area === 'shared' || key === 'shared' && area === 'mine') return p
  }
  header.ondragover = e => {
    if (!source()) return
    stop(e)
    header.classList.add('drop-over')
  }
  header.ondragleave = () => header.classList.remove('drop-over')
  header.ondrop = e => {
    header.classList.remove('drop-over')
    const p = source()
    if (!p) return
    stop(e)
    S.drag = null
    if (key === 'private') makePrivate(p)
    else void share(p).catch(fail)
  }
}
function showSection(tab: Tab, key: string, nav: Navigation) {
  const options = tab.options[key] || {}
  const data = sectionData(key, nav, options)
  if (!data) return
  const { name, open, add, addLabel } = data
  const limit = options.limit ?? defaultSectionLimit(key)
  const fold = tab.id === 'home' ? key : tab.id + ':' + key
  const closed = pref.sections[fold] || false
  const toggle = btn(null, [span('truncate', name), icon(closed ? 'right' : 'down', 13)], () => {
    markSectionToggle('section', key, !!closed)
    pref.sections[fold] = !closed
    preferences()
    renderSidebar()
  }, 'section-text')
  toggle.setAttribute('aria-label', name)
  toggle.setAttribute('aria-expanded', String(!closed))
  const head = div('side-section-head', toggle, grow(),
    open ? ib('arrowUpRight', L('打开「' + name + '」', 'Open "' + name + '"'), open, 'tiny', 15) : null,
    ib('more', L(name + '选项', name + ' options'), (_: Event, t: HTMLElement) => sectionMenu(t, tab, key), 'tiny', 16),
    add ? ib('plus', addLabel || L('添加到「' + name + '」', 'Add to "' + name + '"'), add, 'tiny', 16) : null)
  if (key === 'private' || key === 'shared') sectionDrop(head, key)
  const node = h('section', { class: 'side-section', 'data-section': key, 'aria-label': name }, head)
  if (closed) return node
  const count = data.pages?.length ?? data.entries?.length ?? 0
  if (!count) {
    if (data.empty && data.emptyAction) node.append(btn('plus', data.empty, data.emptyAction, 'nav-btn dim-text', '', 15))
    else node.append(div('side-empty', data.empty || L('暂无' + name, 'No items in ' + name)))
    return node
  }
  const body = div(key === 'recent' ? 'recent-pages' : 'bl-section-rows')
  if (key === 'recent') body.dataset.limit = String(limit || 10)
  if (data.pages) {
    const items = limit ? data.pages.slice(0, limit) : data.pages
    const renderOne = (p: Page, one?: boolean) => {
      const row = nav.sidePage(p, key, 0, !!data.tree, '', one)
      if (key === 'shared') {
        const entry = Array.isArray(row) ? row[0] : row
        const owner = S.team.info.owners[p.id]
        const published = (S.team.info.published?.[p.id] ?? 0) > Date.now()
        const label = owner ? (published ? L('已发布到网络', 'Published to web') : L('我共享的', 'Shared by me')) : L('与我共享', 'Shared with me')
        entry.querySelector('.page-open')?.append(h('span', { class: 'bl-share-mark', 'data-tip': label,
          'aria-label': label }, icon(published ? 'globe' : owner ? 'people' : 'arrowUpRight', 13)))
      }
      return row
    }
    appendSidebarPages(body, items, key, renderOne, undefined, !!data.tree)
  } else for (const row of data.entries!.slice(0, limit || count)) body.append(row())
  node.append(body)
  if (limit && count > limit) {
    const expandInline = unlimitedSections.has(key)
    node.append(btn('more', (expandInline ? L('展开全部 ', 'Expand all ') : L('查看全部 ', 'View all ')) + count + L(' 项', ' items'),
      expandInline
        ? () => { edit(tab => { tab.options[key] = { ...options, limit: 0 } }) }
        : (open || (() => { edit(tab => { tab.options[key] = { ...options, limit: 0 } }) })),
      'nav-btn dim-text', '', 15))
  }
  return node
}

function roomSidebar(list: HTMLElement) {
  const open = (id: string) => S.team.ai.chatPage(id)
  const current = location.hash.split('?')[0]
  function link(id: string, label: string, glyph: string | HTMLElement, aria = label) {
    const mark = typeof glyph === 'string' ? icon(glyph, 17) : glyph
    const button = btn(null, [mark, span('truncate', label)], () => open(id), 'nav-btn bl-room-shortcut')
    button.setAttribute('aria-label', aria)
    if (current === '#/ai/' + id) button.setAttribute('aria-current', 'page')
    return button
  }
  const root = h('section', { 'data-section': 'rooms', 'aria-label': L('群聊导航', 'Group navigation') })
  root.append(
    link('rooms', L('群聊首页', 'All groups'), 'people'),
    link('rooms-new', L('发起群聊', 'Start a group'), 'plus'),
    link('skills', L('技能市场', 'Skill marketplace'), 'grid'),
  )
  const title = (text: string) => div('bl-room-side-label', text)
  const groups = cfg.rooms || []
  root.append(title(L('我的群聊', 'My groups')))
  for (const room of groups) {
    const node = link(room.id, room.name, 'people', L('打开群聊 ', 'Open group ') + room.name)
    if (room.role === 'invited') node.append(span('bl-room-side-invite', L('邀请', 'Invite')))
    root.append(node)
  }
  if (!groups.length) root.append(div('side-empty', L('暂无群聊', 'No groups yet')))
  root.append(title(L('我的 Bot', 'My Bots')))
  for (const bot of botIdentities())
    root.append(link('profile-' + bot.id, bot.name, face(bot.avatar, 22), L('管理 ', 'Manage ') + bot.name))
  list.append(root)
}

export function refreshSidebar(...keys: string[]) {
  const routing = keys.includes('rooms-route') || keys.includes('rooms-enabled')
  if (routing) roomsSelected = roomsEnabled() && roomRoute()
  if (!draft && S.doc && (routing || keys.some(key => document.querySelector('#sidebar [data-section="' + key + '"]'))))
    renderSidebar()
}
export function sidebar(nav: Navigation) {
  const tab = currentTab(currentTabs())
  const list: HTMLElement = div('side-list bl-side-list')
  const rooms = roomsSelected && roomsEnabled()
  list.dataset.tab = rooms ? 'ai-rooms' : tab.id + (draft ? ':edit' : '')
  if (!draft && !rooms && (tab.id === 'home' || tab.shortcuts.includes('library'))) list.dataset.collections = 'true'
  let footer
  if (draft) {
    list.append(editGroup(tab, 'shortcuts'), editGroup(tab, 'sections'))
    const submit = conflict ? L('覆盖保存', 'Overwrite') : L('完成', 'Done')
    const done = btn(null, saving ? L('正在保存…', 'Saving…') : submit, finish, 'btn primary')
    done.disabled = saving
    footer = div('bl-custom-end', btn(null, conflict ? L('使用最新设置', 'Use latest') : L('取消', 'Cancel'), () => {
      if (saving) return
      draft = undefined
      dirty = false
      renderSidebar()
    }, 'btn subtle'), done)
  } else {
    if (rooms) roomSidebar(list)
    const choices = shortcuts()
    for (const key of rooms ? [] : tab.shortcuts) {
      const choice = shortcut(key, choices)
      if (choice) list.append(shortcutRow(key, choice))
    }
    for (const key of rooms ? [] : tab.sections) {
      const section = showSection(tab, key, nav)
      if (section) list.append(section)
    }
    if (!list.children.length) list.append(btn('plus', L('添加快捷方式或版块', 'Add shortcut or section'), customize, 'nav-btn dim-text'))
    list.append(h('div', { class: 'bl-side-utility', 'data-section': '__utility' },
      btn('book', L('模板中心', 'Templates'), () => S.templates?.(), 'nav-btn bl-side-templates', '', 18),
      btn('settings', L('设置', 'Settings'), () => members(), 'nav-btn bl-side-settings', L('设置 · ⌘,', 'Settings · ⌘,'), 18),
      S.team.info.canCreate ? btn('trash', L('回收站', 'Trash'), nav.trashView, 'nav-btn bl-side-trash') : null,
      btn('panel', L('自定义侧边栏', 'Customize sidebar'), customize, 'nav-btn bl-customize', '', 17)))
    list.oncontextmenu = e => {
      if (e.defaultPrevented || (e.target as Element).closest('button,.side-page')) return
      stop(e)
      pop(e, [item('settings', L('自定义侧边栏', 'Customize sidebar'), customize)], { width: 200 })
    }
  }
  return {
    tabs: tabStrip(tab, rooms), list, footer,
    inbox: btn('inbox', h('span', { id: 'bl-unread' }, unread()), () => inbox(), 'icon-btn bl-inbox', L('收件箱', 'Inbox'), 18),
  }
}
