import { Sync } from './sync'
import { warmDatabase } from './lazy-database'
import { paintMath } from './equations'
import { privateCopy, describePageScope } from './changes'
import { S, title, editing, pageURL, locationFor, change } from '../public/state.js'
import { flashCopied } from '../public/motion.js'
import {
  h,
  div,
  span,
  ib,
  icon,
  btn,
  item,
  pop,
  line,
  promptText,
  toast,
  fail,
  copyText,
  preferences,
  pref,
  $,
  $$,
} from '../public/ui.js'
import { sidebarClosed } from '../public/navigation.js'
import { uid, workspaceName, trashed } from '../public/model.js'
import { send, config, workspaceBase, type Page, type Person, type Block, type Data, type Snapshot } from './net'
import { avatar, tone, sub, labels, button, box, hide, clean } from './widgets'
import { share, members, historyPage, cancelShareRead } from './members'
import { openSettings, workspaceGlyph, workspaceSwitcherMenu, createWorkspaceDialog } from './features'
import {
  comments,
  reminder,
  refresh,
  counts,
  updateCounts,
  paintQuotes,
  inbox,
  readDiscussion,
  cancelSocialNav,
  clearQuoteHighlights,
  syncDiscussionPane,
  type DiscussionRead,
} from './social'
import { sidebar, pinViewItem, refreshSidebar, customizeSidebar } from './sidebar'
import { assistant } from './assistant'
import { cfg } from './ai-config'
import { label } from '../public/ui.js'
import { plain } from '../public/rich.js'
import type { Selection } from './inline'

function cursorRects(field: HTMLElement, start: number, end: number) {
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  const point = (offset: number): [Node, number] => {
    walker.currentNode = field
    let last: [Node, number] = [field, 0]
    let found: Node | null
    while ((found = walker.nextNode())) {
      const text = found as Text
      if (offset <= text.length) return [text, offset]
      offset -= text.length
      last = [text, text.length]
    }
    return last
  }
  const range = document.createRange()
  const from = point(Math.min(start, end))
  const to = point(Math.max(start, end))
  range.setStart(...from)
  range.setEnd(...to)
  const selection = start === end ? [] : Array.from(range.getClientRects()).filter(rect => rect.height && rect.width)
  range.collapse(end <= start)
  const caret = range.getClientRects()[0]
  if (caret?.height) return { caret, selection }

  const bounds = field.getBoundingClientRect()
  const css = getComputedStyle(field)
  const left = css.direction === 'rtl'
    ? bounds.right - (parseFloat(css.paddingRight) || 0)
    : bounds.left + (parseFloat(css.paddingLeft) || 0)
  const top = bounds.top + (parseFloat(css.paddingTop) || 0)
  const height = Math.min(bounds.bottom - top, parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.2)
  return { caret: new DOMRect(left, top, 0, Math.max(0, height)), selection }
}

class Team extends Sync {
  history = historyPage
  paintMath = paintMath
  prepareImportCopy(doc: Data) {
    const user = this.info.user.id, workspace = this.info.workspace?.id
    const check = () => {
      if (S.team !== this || this.ended || this.info.user.id !== user || this.info.workspace?.id !== workspace)
        throw Error('当前账号或工作区已切换，请重新选择备份')
      if (this.public || !this.info.canCreate) throw Error('需要成员权限才能导入工作区')
    }
    check()
    // Remap before uploading. Broken database ownership must fail in the preview.
    const copy = privateCopy(doc, uid)
    const pages = Object.keys(copy.pages), dbs = Object.keys(copy.dbs)
    if (!pages.length) throw Error('备份中没有可导入的页面')
    const save = async () => {
      check()
      await clean()
      check()
      if (pages.some(id => S.doc.pages[id]) || dbs.some(id => S.doc.dbs[id]))
        throw Error('工作区内容已变化，请重新选择备份')
      change(
        '导入工作区副本',
        () => {
          Object.assign(S.doc.pages, copy.pages)
          Object.assign(S.doc.dbs, copy.dbs)
        },
        true,
        null,
      )
      await clean()
      check()
      // A rejected commit can reload a clean server snapshot. Saved status
      // alone does not prove that the imported IDs were accepted.
      if (pages.some(id => !S.base?.pages[id]) || dbs.some(id => !S.base?.dbs[id]))
        throw Error('未确认备份已导入，请检查同步状态')
      if (copy.home && S.doc.pages[copy.home]) S.navigate(S.doc.pages[copy.home])
      toast('已将备份导入为个人副本')
    }
    return { doc: copy, save }
  }
  async importCopy(doc: Data) {
    await this.prepareImportCopy(doc).save()
  }
  private collaborators = new Map<string, Person[]>()
  private following = ''
  private followedBlock = ''
  private rosters = new WeakMap<HTMLElement, string>()
  private lastEditCache?: { page: string; revision: number; request: Promise<Data | undefined> }
  private blockEditCache?: { page: string; block: string; revision: number; request: Promise<Data | undefined> }
  private countFlight?: { id: string; access: number; promise: Promise<void> }
  // Only comment jumps use these local reveals. A page visit or access reset retires them.
  commentReveals = new WeakSet<Block>()
  private discussionItems?: { page: string; access: number; items: Data[] }
  private deferredSocial = false
  mentionItems(p: Page, q: string, select: (who: Data) => void) {
    if (this.public) return []
    const match = (s: string) => s.toLowerCase().includes(q)
    const people = (this.collaborators.get(p.id) || []).filter((u) => match(u.name)).slice(0, 7)
    const agents = cfg.agents.filter((a: Data) => match(a.name)).slice(0, 5)
    const extra = []
    if (people.length)
      extra.push(label('页面协作者'), ...people.map((u) => item(avatar(u), u.name, () => select(u))))
    if (q && this.role(p) === 5 && this.info.canCreate) {
      const unshared = this.info.people
        .filter(
          (u) =>
            !u.disabled &&
            u.kind !== 'guest' &&
            u.id !== this.info.user.id &&
            match(u.name) &&
            !people.some((peer) => peer.id === u.id),
        )
        .slice(0, 4)
      if (unshared.length)
        extra.push(
          label('需要先分享页面'),
          ...unshared.map((u) =>
            item(avatar(u), u.name, () => select({ run: () => share(p, u.id) }), '分享…'),
          ),
        )
    }
    const tools = [
      ...agents.map((a: Data) => item('bulb', a.name, () => select({ run: () => this.ai.agentChat(a.id) }))),
      match('ai 询问助手') ? item('bulb', '询问 AI', () => select({ run: () => this.ai.chat() })) : null,
      match('提醒 reminder') ? item('clock', '提醒我', () => select({ run: () => reminder(p) })) : null,
    ].filter(Boolean)
    if (tools.length) extra.push(label('代理与提醒'), ...tools)
    return extra
  }
  comments = comments
  ai = assistant
  accountItems() {
    if (this.public) return []
    return [
      item(avatar(this.info.user), this.info.user.name, () => openSettings('账号')),
      item('settings', '设置', () => openSettings()),
      line(),
    ]
  }
  settings(tab?: string, aiTab?: string) {
    return openSettings(tab, { aiTab })
  }
  workspaceMenu(target: HTMLElement) {
    return workspaceSwitcherMenu(target)
  }
  createWorkspace() {
    return createWorkspaceDialog()
  }
  openInbox() {
    return inbox()
  }
  customizeSidebar() {
    return customizeSidebar()
  }
  workspaceLogo() {
    return workspaceGlyph(this.info?.workspace, true)
  }
  async logout() {
    await clean()
    if (S.uploads) throw Error('请先等待附件上传完成')
    await send('logout')
    this.ended = true
    this.socket?.close()
    location.replace('/')
  }
  ready(requested = '') {
    if (this.public) sidebarClosed(true, true)
    this.connect()
    const stopFollowing = () => {
      if (!this.following) return
      this.following = ''
      this.followedBlock = ''
      this.paint()
    }
    for (const event of ['wheel', 'touchmove', 'beforeinput'])
      document.addEventListener(event, stopFollowing, { passive: true })
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') stopFollowing()
    })
    window.addEventListener('resize', () => this.paint())
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.deferredSocial) this.socialEvent()
    })
    if (!this.public) {
      this.ai.ready()
      this.searchIndex.start()
      void this.checkDrafts().catch(fail)
    }
    if (
      /^[\w-]+$/.test(requested) &&
      !Object.hasOwn(S.doc.pages, requested) &&
      !this.public &&
      !this.ai.inChatPage()
    ) {
      toast(
        '没有此页权限，或页面已被移除',
        '申请访问',
        async () => {
          await send('request', { page: requested })
          toast('如果页面存在，所有者将收到申请')
        },
        7000,
      )
    }
    this.countCurrent()
  }
  updated(refreshSocial = false) {
    document.body.classList.toggle('bl-limited', !this.info.canCreate)
    this.signal()
    if (refreshSocial) this.socialEvent()
    else this.countCurrent()
  }
  warmPage(p: Page) {
    if (!this.ended && this.info.roles[p.id] && !p.trash) warmDatabase(p)
  }
  visit(p: Page) {
    cancelShareRead()
    cancelSocialNav()
    this.commentReveals = new WeakSet<Block>()
    clearQuoteHighlights()
    if (!p || this.discussionItems?.page !== p.id) this.discussionItems = undefined
    this.following = ''
    this.followedBlock = ''
    this.online = []
    this.signal()
    if (document.querySelector('[data-pane="comments"]')) hide()
    this.ai.onVisit?.(p)
    queueMicrotask(() => this.countCurrent())
  }
  resetUI(keepChat = false) {
    cancelShareRead()
    cancelSocialNav()
    this.commentReveals = new WeakSet<Block>()
    // Only an idle chat may survive a routine merge. Closing a running turn
    // still aborts its controller and releases pending proposal previews.
    const chat = keepChat && document.querySelector('#workspace .bl-pane[data-pane="chat"]')
    if (!chat || chat.querySelector('.bl-stop')) hide(true)
    counts.clear()
    this.countFlight = undefined
    this.discussionItems = undefined
    clearQuoteHighlights()
    this.collaborators.clear()
    this.online = []
    this.ai.reset?.(keepChat)
  }
  repaintQuotes() {
    const current = editing()
    if (
      !current ||
      this.ended ||
      !this.discussionItems ||
      this.discussionItems.page !== current.id ||
      this.discussionItems.access !== this.access
    ) {
      return
    }
    paintQuotes(current, this.discussionItems.items)
  }
  change(
    label: string,
    fn: () => void,
    refresh: any,
    p?: Page,
    group = '',
    scope: 'page' | 'workspace' | { create: string } = 'workspace',
    marks?: any,
  ) {
    const active = editing()
    const prevLocked = active?.locked
    super.change(label, fn, refresh, p, group, scope, marks)
    const current = editing()
    if (!current || this.ended) return
    this.repaintQuotes()
    if (active && current.id === active.id && current.locked !== prevLocked) {
      syncDiscussionPane(current.id)
    }
  }
  undo(redo = false, keyboard = false) {
    const active = editing()
    const prevLocked = active?.locked
    super.undo(redo, keyboard)
    const current = editing()
    if (!current || this.ended) return
    this.repaintQuotes()
    if (active && current.id === active.id && current.locked !== prevLocked) {
      syncDiscussionPane(current.id)
    }
  }
  apply(data: Snapshot, sent: Data = {}, reset = false, keepChat = false) {
    const active = editing()
    const activeId = active?.id
    const prevVer = activeId ? this.versions.pages[activeId] : undefined
    const prevLocked = active?.locked
    super.apply(data, sent, reset, keepChat)
    if (this.ended || data.full) return
    const current = editing()
    if (!current || !this.info?.roles[current.id]) return
    const touched =
      Object.hasOwn(data.doc?.pages || {}, current.id) ||
      Object.hasOwn(sent?.pages || {}, current.id) ||
      this.versions.pages[current.id] !== prevVer ||
      (activeId === current.id && current.locked !== prevLocked)
    if (touched) {
      this.repaintQuotes()
      const batch = readDiscussion(current.id)
      void this.countCurrent(batch)
      syncDiscussionPane(current.id, batch)
    }
  }
  async countCurrent(batch?: DiscussionRead) {
    const p = editing()
    if (!p || !this.info || !this.info.roles[p.id] || this.ended) {
      if (!this.ended) clearQuoteHighlights()
      return
    }
    const flight = this.countFlight, access = this.access
    // Collaborators and visible threads can change without a page role downgrade.
    if (batch && (batch.page !== p.id || batch.access !== access)) return
    if (!batch && flight && flight.id === p.id && flight.access === access) return flight.promise
    const run = (batch ?? readDiscussion(p.id)).read.catch(() => null).then(data => {
      const current = editing()
      if (!data || this.ended || this.access !== access || this.countFlight?.promise !== run ||
          current?.id !== p.id || !this.info.roles[p.id]) return
      this.collaborators.set(current.id, data.people)
      this.discussionItems = { page: current.id, access, items: data.items }
      paintQuotes(current, data.items)
      const byBlock = updateCounts(current, data.items)
      const root = $('[data-doc="' + current.id + '"]')
      if (!root) return
      for (const badge of $$('.block-comment', root)) {
        if (!byBlock.has(badge.closest('[data-bid]')?.dataset.bid)) badge.remove()
      }
      if (!byBlock.size) return
      const blocks = new Map<string, Block>(current.blocks.map((b: Block) => [b.id, b]))
      for (const node of $$('[data-bid]', root)) {
        const b = blocks.get(node.dataset.bid)
        if (!b || !byBlock.has(b.id)) continue
        const n = String(byBlock.get(b.id))
        const old = $('.block-comment', node)
        if (old && old.textContent === n) continue
        old?.remove()
        node.append(btn('comment', n, () => comments(S.doc.pages[current.id] || current, b), 'btn small block-comment'))
      }
    }).finally(() => {
      if (this.countFlight?.promise === run) this.countFlight = undefined
    })
    this.countFlight = { id: p.id, access, promise: run }
    return run
  }
  commentCount(p: Page, b: Block) {
    return counts.get(p.id + '/' + b.id)
  }
  socialEvent() {
    if (this.ended) return
    // Background tabs still pull all document and access updates immediately.
    // Only defer inbox and discussion counters until this tab is visible.
    this.deferredSocial = document.hidden
    if (this.deferredSocial) return
    // A single invalidation may update both the badge and the open pane.
    // Never share a response between different notifications.
    const p = editing()
    if (!p || !this.info.roles[p.id]) return void refresh().catch(fail)
    const batch = readDiscussion(p.id)
    void this.countCurrent(batch)
    void refresh(batch).catch(fail)
  }
  sidebar = sidebar
  pinViewItem = pinViewItem
  refreshSidebar = refreshSidebar
  workspaceButton() {
    if (this.public) return this.profileButton()
    const ws = this.info?.workspace
    const name = ws?.name || workspaceName(S.doc)
    return btn(
      null,
      [workspaceGlyph(ws, true), span('truncate', name), icon('down', 13)],
      (_e: Event, target: HTMLElement) => workspaceSwitcherMenu(target, false),
      'btn small bl-ws-top',
      '切换工作空间与设置',
    )
  }
  profileButton() {
    const self = this.info.user
    return btn(
      avatar(self),
      span('truncate', self.name),
      () => this.settings('账号'),
      'btn small bl-self',
      '账号与个人资料',
    )
  }
  profile() {
    return members('账号')
  }
  pageScope(p: Page) {
    return describePageScope(this.info, p.id, Date.now(), S.doc?.pages)
  }
  barScope(p?: Page) {
    if (!p || this.public || !this.info || this.ai.inChatPage()) return null
    const scope = this.pageScope(p)
    return btn(
      scope.pillIcon,
      span('truncate', scope.text),
      () => share(p),
      'btn bl-scope' + (scope.published ? ' bl-scope-public' : ''),
      scope.tip,
      14,
    )
  }
  bar(p: Page, menu: Function, fav: Function) {
    this.signal()
    const r = this.role(p)
    const elements = [div('bl-avatars')]
    if (config.lab)
      elements.unshift(
        btn(
          null,
          '示例',
          () =>
            box('本机示例', [
              sub('这是临时演示数据，使用模拟模型。重启示例服务会清空内容。请勿输入个人资料。'),
              sub(this.public ? '你正在以匿名访客身份访问分享页面。' : '当前账号 · ' + this.info.user.name),
              this.public ? null : button('退出登录', () => this.logout()),
            ]),
          'btn small bl-sample',
          '仅供本地验收',
        ),
      )
    if (r < 4) elements.push(span('bl-permission', labels[r]))
    if (!this.public) {
      const scope = this.pageScope(p)
      elements.push(
        btn(
          scope.shareIcon,
          '分享',
          () => share(p),
          'btn bl-share' + (scope.published ? ' bl-share-public' : ''),
          scope.tip,
          15,
        ),
      )
    }
    elements.push(ib('comment', '评论', () => comments(p)))
    elements.push(ib('link', '复制链接', (_e: Event, t: HTMLElement) => { copyText(pageURL(p)); flashCopied(t) }, 'desktop'))
    if (!this.public)
      elements.push(
        ib(
          'star',
          S.doc.favorites.includes(p.id) ? '取消收藏' : '添加到收藏',
          fav,
          'favorite-action' + (S.doc.favorites.includes(p.id) ? ' fav' : ''),
          19,
        ),
      )
    if (p.locked && r === 5)
      elements.push(ib('lock', '解锁页面', () => change(title(p), () => (p.locked = false), true, p)))
    if (this.public)
      elements.push(
        btn(
          'login',
          '用我的账号打开',
          () => this.openAsAccount(p),
          'btn small bl-open-account',
          '在个人工作区打开，使用账号已有的页面权限和 AI 配置',
          16,
        ),
        btn(
          null,
          avatar(this.info.user),
          () => this.nickname(),
          'btn small bl-guest-badge',
          '设置访客昵称 · ' + this.info.user.name,
        ),
      )
    elements.push(ib('more', '更多操作', (_: unknown, t: HTMLElement) => menu(t)))
    return elements
  }
  openAsAccount(p: Page) {
    // Open a separate, authenticated workspace. Never forward the link code,
    // anonymous session, draft contents, or any model settings to the new tab.
    window.open((workspaceBase || '') + '/' + locationFor(p, { from: 'share' }), '_blank', 'noopener,noreferrer')
  }
  nickname() {
    promptText('访客昵称', this.info.user.name.replace(/^访客·?/, ''), async (name: string) => {
      await send('nickname', { name })
      Object.assign(this.info, await send('me'))
      S.render('nav')
      this.signal()
    })
  }
  paint() {
    const p = editing()
    if (!p || !this.info) return
    const bar = $((S.peekId ? '#peek' : '#bar') + ' .bl-avatars')
    if (!bar) return
    const peers = new Map<string, Data>()
    for (const user of this.online) {
      if (user.id !== this.info.user.id && (user.block || !peers.get(user.id)?.block)) peers.set(user.id, user)
    }
    const users = [...peers.values()]
    if (!users.some((user) => user.id === this.following)) {
      this.following = ''
      this.followedBlock = ''
    }
    // Pointer and text selection packets can arrive many times per second.
    // Keep the buttons, focus and decoded portraits while only cursors move.
    const key = JSON.stringify([
      this.following,
      users.length,
      ...users.slice(0, 10).map((u) => [u.id, u.name, u.portrait]),
    ])
    const updateBar = this.rosters.get(bar) !== key
    if (updateBar) {
      this.rosters.set(bar, key)
      bar.replaceChildren()
    }
    $$('.bl-location').forEach((node: HTMLElement) => node.remove())
    const viewport: HTMLElement | null = $(S.peekId ? '#peek .peek-scroll' : '#scroll')
    const doc = viewport?.querySelector('[data-doc="' + p.id + '"]')
    for (const user of users.slice(0, 10)) {
      const selected = this.following === user.id
      if (updateBar) {
        const follow = () => {
          this.following = selected ? '' : user.id
          this.followedBlock = ''
          if (!selected) toast(user.block
            ? '正在跟随 ' + user.name + ' 的编辑位置，滚动或按 Esc 结束'
            : '已跟随 ' + user.name + '，对方开始编辑时会显示光标')
          this.paint()
        }
        const a = avatar(user as Person)
        const target = btn(
          null,
          a,
          follow,
          'btn bl-follow' + (selected ? ' bl-follow-on' : ''),
          user.name + (selected ? ' · 停止跟随' : ' · 跟随编辑'),
        )
        target.setAttribute('aria-label', (selected ? '停止跟随 ' : '跟随 ') + user.name)
        target.setAttribute('aria-pressed', String(selected))
        bar.append(target)
      }
      if (!doc || !user.block || typeof user.start !== 'number') {
        if (selected) this.followedBlock = ''
        continue
      }
      const isTitle = user.block === '_title'
      const marker = doc.querySelector<HTMLElement>(isTitle ? '.page-header' : '[data-bid="' + user.block + '"]')
      const field = marker?.querySelector<HTMLElement>(isTitle ? '.page-title' : '.rich')
      if (!marker || !field) continue
      const { caret, selection } = cursorRects(field, user.start, user.end ?? user.start)
      if (!caret.height) continue
      const origin = marker.getBoundingClientRect()
      const color = tone(user.id)
      const paintRect = (rect: DOMRect, cls: string, name?: string) => marker.append(
        h('span', {
          class: 'bl-location bl-cursor ' + cls,
          'aria-hidden': 'true',
          style: {
            '--peer': color,
            top: rect.top - origin.top + 'px',
            left: rect.left - origin.left + 'px',
            width: Math.max(rect.width, 2) + 'px',
            height: rect.height + 'px',
          },
        }, name ? span('bl-cursor-name', name) : null),
      )
      for (const rect of selection) paintRect(rect, 'bl-selection-range')
      paintRect(caret, 'bl-caret', user.name)
      if (selected && viewport) {
        const view = viewport.getBoundingClientRect()
        if (this.followedBlock !== user.block || caret.top < view.top + 20 || caret.bottom > view.bottom - 20) {
          this.followedBlock = user.block
          viewport.scrollTo({
            top: viewport.scrollTop + caret.top - view.top - (view.height - caret.height) / 2,
            behavior: pref.reduceMotion ? 'instant' : 'smooth',
          })
        }
      }
    }
    if (updateBar && users.length > 10) bar.append(span('bl-badge', '+' + (users.length - 10)))
  }
  async lastEdit(p: Page) {
    if (this.public || this.role(p) !== 5 || S.status !== 'saved') return
    const revision = this.versions.pages[p.id]
    if (!revision) return
    if (this.lastEditCache?.page === p.id && this.lastEditCache.revision === revision)
      return this.lastEditCache.request
    const request: Promise<Data | undefined> = send('history', { page: p.id, latest: true })
      .then(({ history }) => (history[0]?.rev === revision ? history[0] : undefined))
      .catch(() => {
        if (this.lastEditCache?.request === request) this.lastEditCache = undefined
        return undefined
      })
    this.lastEditCache = { page: p.id, revision, request }
    return request
  }
  async blockLastEdit(p: Page, b: Block) {
    if (this.public || this.role(p) !== 5 || S.status !== 'saved') return
    const revision = this.versions.pages[p.id]
    if (!revision) return
    const cached = this.blockEditCache
    if (cached?.page === p.id && cached.block === b.id && cached.revision === revision) return cached.request
    const request: Promise<Data | undefined> = send('history', { page: p.id, block: b.id })
      .then(({ edit }) => (edit?.pageRev === revision && this.versions.pages[p.id] === revision ? edit : undefined))
      .catch(() => {
        if (this.blockEditCache?.request === request) this.blockEditCache = undefined
        return undefined
      })
    this.blockEditCache = { page: p.id, block: b.id, revision, request }
    return request
  }
  restrictedMenu(p: Page, t: HTMLElement, footer: HTMLElement) {
    if (!this.public && this.role(p) >= 4) return false
    pop(
      t,
      [
        item('link', '复制链接', () => copyText(pageURL(p))),
        item('code', '复制页面内容', () => S.copyMarkdown(p), 'Markdown'),
        item('download', '导出页面', () => S.export(p)),
        item('monitor', '打印或另存为 PDF', () => window.print()),
        line(),
        this.public ? item('person', '用我的账号打开', () => this.openAsAccount(p)) : null,
        this.public ? item('comment', '查看讨论', () => comments(p)) : null,
        this.public ? item('pen', '设置访客昵称', () => this.nickname()) : this.pageItems(p, false),
        item('sun', '切换明暗外观', () => {
          pref.theme = pref.theme === 'dark' ? 'light' : 'dark'
          preferences()
        }),
        line(),
        footer,
      ],
      { width: 230, sheet: true },
    )
    return true
  }
  pageItems(p: Page, short: boolean) {
    if (this.public) return []
    return [
      item('people', '分享与权限', () => share(p)),
      item('comment', this.role(p) < 2 ? '查看讨论' : '讨论与通知', () => comments(p)),
      item('clock', '提醒我', () => reminder(p)),
      !short && this.ai.pageItems(p),
      line(),
    ]
  }
  configureDB(ctx: Data) {
    const role = this.info.dbRoles[ctx.db.id] ?? 5
    // Read-only hosts are projected with locked=true. A linked view stores
    // its layout on the host, but its rows and manual order at the source.
    const hostReadOnly = ctx.b?.linked && this.role(ctx.p) < 4
    if (role < 3) ctx.locked = true
    else if (hostReadOnly || role === 3) {
      const source = S.doc.pages[ctx.db.page]
      ctx.locked = !!source?.locked && this.role(source) >= 4
    }
    // A database lock can protect order without locking editable records.
    ctx.orderLocked = !!ctx.db.locked && role < 5
    if (hostReadOnly || role < 4 || this.public || this.info.schemaLocked[ctx.db.id]) ctx.configLocked = true
  }
  columnLocked(ctx: Data, c: Data) {
    return !!this.info.readOnly[ctx.db.id]?.includes(c.id)
  }
  personPicker(rows: Page[], c: Data, r: DOMRect, cb: Function) {
    const selected = rows[0].props[c.id] || []
    return pop(
      r,
      [
        ...this.info.people
          .filter((u) => !u.disabled && u.kind !== 'anonymous')
          .map((u) => {
            const has = selected.includes(u.id)
            return item(
              avatar(u),
              u.name,
              () => cb(rows.length > 1 ? (has ? { remove: [u.id] } : { add: [u.id] }) : (has ? selected.filter((x: string) => x !== u.id) : [...selected, u.id])),
              has ? icon('check', 15) : null,
            )
          }),
        item('x', '清空', () => cb([])),
      ],
      { sheet: true, width: 236 },
    )
  }
  blockItems(p: Page, b: Block, selection?: Selection) {
    const text = selection?.text || ''
    const quote = text || (typeof b.html === 'string' ? plain(b.html) : '')
    const collaboration = this.role(p) < 2 || trashed(S.doc, p) ? [] : [
      item('comment', '评论', () => comments(p, b, text, '', false, selection?.offset)),
      ...(quote ? [item('pen', '编辑建议', () => comments(p, b, quote, '', true, selection?.offset ?? 0))] : []),
    ]
    return { collaboration, ai: this.public ? [] : this.ai.blockItems(p, b, selection) }
  }
  onText(...args: any[]) {
    return !this.public && this.ai.onText(...args)
  }
  onKey(...args: any[]) {
    return !this.public && this.ai.onKey(...args)
  }
  emptyChoices(p: Page) {
    return this.public ? [] : this.ai.emptyChoices(p)
  }
  selectionMenu(args: Data) {
    return (!this.public || !args.el.isContentEditable) && this.ai.selection(args)
  }
  slash(p: Page, b: Block, typed: boolean) {
    return this.public ? [] : this.ai.slash(p, b, typed)
  }
}
export const team = new Team()
