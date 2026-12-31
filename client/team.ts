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
  L,
  $,
  $$,
} from '../public/ui.js'
import { sidebarClosed } from '../public/navigation.js'
import { uid, productName, workspaceName, trashed } from '../public/model.js'
import { isRecord, isStringList } from './values'
import type { PresencePeer } from './sync-contract'
import type { DiscussionEntry } from './social-data'
import { viewOwner } from '../public/state.js'
import { accessGuide } from './access-guide'
import { send, base, config, workspaceBase, type Page, type Person, type Block, type Data, type Snapshot } from './net'
import { avatar, tone, sub, labels, button, box, hide, clean } from './widgets'
import { share, members, historyPage, cancelShareRead } from './members'
import { forgetCollabRetry, showCollabProgress } from './sidebar-collab'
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
import { sidebar, pinViewItem, refreshSidebar, customizeSidebar, saveCollections } from './sidebar'
import { assistant } from './assistant'
import { cfg } from './ai-config'
import { label } from '../public/ui.js'
import { plain, textPoint } from '../public/rich.js'
import type { Selection } from './inline'

function openRegistration() {
  // Never forward a share code, anonymous identity or editing state.
  window.open('/#register', '_blank', 'noopener,noreferrer')
}

function cursorRects(field: HTMLElement, start: number, end: number) {
  const range = document.createRange()
  const from = textPoint(field, Math.min(start, end))
  const to = start === end ? from : textPoint(field, Math.max(start, end))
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

type EditRequest = {
  page: string
  block?: string
  revision: number
  access: number
  request: Promise<Data | undefined>
}

class Team extends Sync {
  async previewTypst(panel: HTMLElement, session: { source: string; signal: AbortSignal; live: () => boolean }) {
    if (!session.live()) return
    const preview = await import('./typst-preview')
    if (session.live()) await preview.previewTypst(panel, session)
  }
  async cachedFile(id: string) {
    if (this.public || this.ended || !['member', 'admin', 'owner'].includes(this.info.user.kind)) return null
    const module = await import('./asset-client').catch(() => null)
    return module?.cachedFile(id) ?? null
  }
  history = historyPage
  paintMath = paintMath
  prepareImportCopy(doc: Data) {
    const user = this.info.user.id, workspace = this.info.workspace?.id
    const check = () => {
      if (S.team !== this || this.ended || this.info.user.id !== user || this.info.workspace?.id !== workspace)
        throw Error(L('当前账号或工作区已切换，请重新选择备份', 'Your account or workspace changed. Choose the backup again.'))
      if (this.public || !this.info.canCreate) throw Error(L('需要成员权限才能导入工作区', 'Only members can import a workspace.'))
    }
    check()
    // Remap before uploading. Broken database ownership must fail in the preview.
    const copy = privateCopy(doc, uid)
    const pages = Object.keys(copy.pages), dbs = Object.keys(copy.dbs)
    if (!pages.length) throw Error(L('备份中没有可导入的页面', 'The backup contains no pages to import.'))
    const save = async () => {
      check()
      await clean()
      check()
      if (pages.some(id => S.doc.pages[id]) || dbs.some(id => S.doc.dbs[id]))
        throw Error(L('工作区内容已变化，请重新选择备份', 'The workspace changed. Choose the backup again.'))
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
        throw Error(L('未确认备份已导入，请检查同步状态', 'Import unconfirmed. Check your sync status.'))
      if (copy.home && S.doc.pages[copy.home]) S.navigate(S.doc.pages[copy.home])
      toast(L('已将备份导入为个人副本', 'Backup imported as a private copy.'))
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
  private lastEditCache?: EditRequest
  private blockEditCache?: EditRequest
  private countFlight?: { id: string; access: number; promise: Promise<void> }
  // Only comment jumps use these local reveals. A page visit or access reset retires them.
  commentReveals = new WeakSet<Block>()
  private discussionItems?: { page: string; access: number; items: DiscussionEntry[] }
  private deferredSocial = false
  mentionItems(p: Page, q: string, select: (who: Data) => void) {
    if (this.public) return []
    const match = (s: string) => s.toLowerCase().includes(q)
    const people = (this.collaborators.get(p.id) || []).filter((u) => match(u.name)).slice(0, 7)
    const agents = cfg.agents.filter(a => match(a.name)).slice(0, 5)
    const extra = []
    if (people.length)
      extra.push(label(L('页面协作者', 'Page collaborators')), ...people.map((u) => item(avatar(u), u.name, () => select(u))))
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
          label(L('需要先分享页面', 'Share the page first')),
          ...unshared.map((u) =>
            item(avatar(u), u.name, () => select({ run: () => share(p, u.id) }), L('分享…', 'Share…')),
          ),
        )
    }
    const tools = [
      ...agents.map(a => item('bulb', a.name, () => select({ run: () => this.ai.agentChat(a.id) }))),
      this.aiEnabled && match('ai 询问助手 ask assistant') ? item('bulb', L('询问 AI', 'Ask AI'), () => select({ run: () => this.ai.chat() })) : null,
      match('提醒 reminder') ? item('clock', L('提醒我', 'Remind me'), () => select({ run: () => reminder(p) })) : null,
    ].filter(Boolean)
    if (tools.length) extra.push(label(L('代理与提醒', 'Agents and reminders')), ...tools)
    return extra
  }
  comments = comments
  get aiEnabled() { return !this.public && config.aiEnabled !== false }
  async readCalendarFeed(url: string, signal: AbortSignal) {
    const reply = await send<{ text: string }>('read', { url }, '/api/calendar', signal)
    return reply.text
  }
  ai = assistant
  accountItems() {
    if (this.public) return []
    return [
      item(avatar(this.info.user), this.info.user.name, () => openSettings('账号')),
      item('settings', L('设置', 'Settings'), () => openSettings()),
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
    if (S.team !== this || this.ended) return
    const owner = config.actor, user = this.info.user.id, workspace = this.info.workspace?.id
    const mounted = () => S.team === this && config.actor === owner && this.info.user.id === user &&
      this.info.workspace?.id === workspace
    await clean()
    if (!mounted() || this.ended) return
    if (S.uploads) throw Error(L('请先等待附件上传完成', 'Wait for the attachments to finish uploading.'))
    await send('logout', {}, '/api/team', undefined, mounted)
    if (!mounted()) return
    this.ended = true
    location.replace('/')
  }
  stopFollowing() {
    if (!this.following) return
    this.following = ''
    this.followedBlock = ''
    this.paint()
  }
  ready(requested = '') {
    if (this.public) sidebarClosed(true, true)
    this.connect()
    const stopFollowing = () => this.stopFollowing()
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
      if (this.aiEnabled) this.ai.ready()
      this.startSearch()
      void this.checkDrafts().catch(fail)
    }
    if (
      /^[\w-]+$/.test(requested) &&
      !Object.hasOwn(S.doc.pages, requested) &&
      !this.public &&
      !this.ai.inChatPage()
    ) {
      const canRequest = this.info.canCreate && ['owner', 'admin', 'member'].includes(this.info.user.kind)
      toast(
        L('没有此页权限，或页面已被移除', 'You don’t have access, or this page was removed.'),
        canRequest ? L('申请访问', 'Request access') : null,
        canRequest ? async () => {
          await send('request', { page: requested })
          toast(L('如果页面存在，所有者将收到申请', 'If this page exists, its owner will receive your request.'))
        } : null,
        7000,
      )
    }
    this.countCurrent()
  }
  refreshPlanAccess() {
    for (const card of document.querySelectorAll('.bl-plan[data-pending-review]'))
      card.dispatchEvent(new Event('bl:plan-access'))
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
    forgetCollabRetry()
    cancelSocialNav()
    this.commentReveals = new WeakSet<Block>()
    clearQuoteHighlights()
    if (!p || this.discussionItems?.page !== p.id) this.discussionItems = undefined
    this.following = ''
    this.followedBlock = ''
    this.online = []
    this.signal()
    const pane = document.querySelector('#workspace .bl-pane')
    const paneKind = pane?.getAttribute('data-pane')
    if (paneKind === 'comments' || ((paneKind === 'inbox' || paneKind === 'chat') && matchMedia('(max-width: 980px)').matches)) {
      hide()
    }
    this.ai.onVisit?.(p)
    queueMicrotask(() => this.countCurrent())
  }
  resetUI(keepChat = false) {
    cancelShareRead()
    forgetCollabRetry()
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
    refresh: import('../public/state.js').Refresh,
    p?: Page,
    group = '',
    scope: import('./sync-history').EditScope = 'workspace',
    marks?: import('./sync-history').TypingMarks,
    typed?: import('./sync-history').TextEdit,
  ) {
    const active = editing()
    const prevLocked = active?.locked
    super.change(label, fn, refresh, p, group, scope, marks, typed)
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
  apply(data: Snapshot, sent: Data = {}, reset = false, keepChat = false, restoreLocal?: () => void) {
    const active = editing()
    const activeId = active?.id
    const prevVer = activeId ? this.versions.pages[activeId] : undefined
    const prevLocked = active?.locked
    super.apply(data, sent, reset, keepChat, restoreLocal)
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
        const id = badge.closest<HTMLElement>('[data-bid]')?.dataset.bid
        if (!id || !byBlock.has(id)) badge.remove()
      }
      if (!byBlock.size) return
      const blocks = new Map<string, Block>(current.blocks.map((b: Block) => [b.id, b]))
      for (const node of $$('[data-bid]', root)) {
        const b = node.dataset.bid && blocks.get(node.dataset.bid)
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
  saveCollections = saveCollections
  pinViewItem = pinViewItem
  refreshSidebar = refreshSidebar
  workspaceButton() {
    if (this.public) return this.profileButton()
    const ws = this.info?.workspace
    const name = ws?.name || workspaceName(S.doc, !ws?.id)
    const label = !ws?.id && name === productName ? L('星念笔记', 'AstraNoema') : name
    return btn(
      null,
      [workspaceGlyph(ws, true), span({ class: 'truncate', title: name }, label), icon('down', 13)],
      (_e: Event, target: HTMLElement) => workspaceSwitcherMenu(target, false),
      'btn small bl-ws-top',
      L('切换工作空间与设置', 'Switch workspaces and open settings'),
    )
  }
  profileButton() {
    const self = this.info.user
    return btn(
      avatar(self),
      span('truncate', self.name),
      () => this.settings('账号'),
      'btn small bl-self',
      L('账号与个人资料', 'Account and profile'),
    )
  }
  profile() {
    return members('账号')
  }
  pageScope(p: Page) {
    const info = this.hasPendingSpaces
      ? { ...this.info, areas: { ...this.pendingSpaceAreas(), ...this.info.areas } }
      : this.info
    return describePageScope(info, p.id, Date.now(), S.doc?.pages, L)
  }
  barScope(p?: Page) {
    if (!p || this.public || !this.info || this.ai.inChatPage()) return null
    const scope = this.pageScope(p)
    return btn(
      scope.pillIcon,
      span('truncate', scope.text),
      () => share(p),
      'btn bl-page-scope' + (scope.published ? ' bl-scope-public' : ''),
      scope.tip,
      14,
    )
  }
  bar(p: Page, menu: (target: HTMLElement) => void, fav: () => void) {
    this.signal()
    const r = this.role(p)
    const elements: HTMLElement[] = [div('bl-avatars')]
    if (config.lab)
      elements.unshift(
        btn(
          null,
          L('示例', 'Demo'),
          () =>
            box(L('本机示例', 'Local demo'), [
              sub(L('这是临时演示数据，使用模拟模型。重启示例服务会清空内容。请勿输入个人资料。', 'This demo uses sample data and a simulated model. Restarting the demo clears it. Avoid entering personal information.')),
              sub(this.public ? L('你正在以匿名访客身份访问分享页面。', 'You are viewing a shared page as a guest.') : L('当前账号 · ', 'Account · ') + this.info.user.name),
              this.public ? null : button(L('退出登录', 'Log out'), () => this.logout()),
            ]),
          'btn small bl-sample',
          L('仅供本地验收', 'For local testing only'),
        ),
      )
    if (this.public) {
      const visitor = btn('globe', L('访客 · ', 'Guest · ') + labels[r], () => {
        const page = S.doc?.pages[p.id]
        const scope = this.info.share
        if (!page || !this.role(page) || this.ended || !scope) return
        const root = S.doc.home && S.doc.pages[S.doc.home]
        const via = scope.general ? L('原页链接', 'Page link') : L('发布链接', 'Published link')
        const through = root && root.id !== p.id
          ? L('从「' + title(root) + '」进入 · ', 'Via “' + title(root) + '” · ') : ''
        box(L('当前访问权限', 'Current access'), [
          div('bl-rights-identity', through + via + L(' · 访客', ' · Guest')),
          accessGuide(page, { role: this.role(page), guest: true, current: true, ...scope,
            uploads: this.info.upload, heading: labels[this.role(page)] }),
          sub(L('本次访问只使用当前链接。单独打开其他发布网址时，按那条链接重新核对权限。',
            'Only this link applies here. Opening a separate published URL checks that link independently.')),
        ])
      }, 'btn small bl-visitor-access')
      visitor.setAttribute('aria-haspopup', 'dialog')
      elements.push(visitor)
    } else if (r < 4) elements.push(span('bl-permission', labels[r]))
    if (!this.public) {
      const scope = this.pageScope(p)
      const trigger = btn(scope.shareIcon, L('共享', 'Share'), () => share(p),
        'btn bl-share' + (scope.published ? ' bl-share-public' : ''), scope.tip, 15)
      trigger.setAttribute('aria-haspopup', 'dialog')
      showCollabProgress(trigger, p.id)
      elements.push(trigger)
    }
    elements.push(ib('comment', L('评论', 'Comments'), () => comments(p)))
    elements.push(ib('link', L('复制链接', 'Copy link'), (_e: Event, t: HTMLElement) => { copyText(pageURL(p)); flashCopied(t) }, 'desktop'))
    if (!this.public)
      elements.push(
        ib(
          'star',
          S.doc.favorites.includes(p.id) ? L('取消收藏', 'Remove from favorites') : L('添加到收藏', 'Add to favorites'),
          fav,
          'favorite-action' + (S.doc.favorites.includes(p.id) ? ' fav' : ''),
          19,
        ),
      )
    if (p.locked && r === 5)
      elements.push(ib('lock', L('解锁页面', 'Unlock page'), () => change(title(p), () => (p.locked = false), true, p)))
    if (this.public && config.registration === 'open')
      elements.push(btn('plus', L('注册', 'Sign up'), openRegistration, 'btn small primary bl-public-register',
        L('创建独立的私人工作区', 'Create your own private workspace'), 15))
    if (this.public)
      elements.push(
        btn(
          'login',
          L('用我的账号打开', 'Open with my account'),
          () => this.openAsAccount(p),
          'btn small bl-open-account',
          L('在个人工作区打开，使用账号已有的页面权限和 AI 配置', 'Open in your workspace with your account’s page permissions and AI settings'),
          16,
        ),
        btn(
          null,
          avatar(this.info.user),
          () => this.nickname(),
          'btn small bl-guest-badge',
          L('设置访客昵称 · ', 'Set guest name · ') + this.info.user.name,
        ),
      )
    elements.push(ib('more', L('更多操作', 'Actions'), (_: unknown, t: HTMLElement) => menu(t)))
    return elements
  }
  // The account may have access to B without access to the public root A.
  // Direct loads already consult mode.json. Apply the same choice on internal
  // navigation, before mounting an editable visitor view of the destination.
  private routeCheck = 0
  preferAccount(id: string, hash: string, resume: () => void) {
    const check = ++this.routeCheck
    if (!this.public || !config.checkAccount || !S.pageId || id === S.pageId || id === S.peekId) return false
    const visit = viewOwner()
    const current = () => check === this.routeCheck && visit() && !this.ended
    void (async () => {
      const res = await fetch(base + '/mode.json?' + new URLSearchParams({ page: id }), { cache: 'no-store' })
      if (!current()) return
      if (!res.ok) {
        await this.refresh()
        if (current()) throw Error(L('无法核对目标页权限', 'Could not verify page access'))
        return
      }
      const mode = await res.json()
      if (!current()) return
      if (mode.accountPage !== id) return resume()
      await this.flush()
      if (!current()) return
      if (S.status !== 'saved' || S.uploads) {
        toast(L('请先保存当前页面再切换到账号', 'Save this page before switching to your account'))
        return
      }
      location.assign(workspaceBase + '/' + hash)
    })().catch(error => { if (current()) fail(error) })
    return true
  }
  openAsAccount(p: Page) {
    // Open a separate, authenticated workspace. Never forward the link code,
    // anonymous session, draft contents, or any model settings to the new tab.
    window.open((workspaceBase || '') + '/' + locationFor(p, { from: 'share' }), '_blank', 'noopener,noreferrer')
  }
  nickname() {
    promptText(L('访客昵称', 'Guest name'), this.info.user.name.replace(/^访客·?/, ''), async (name: string) => {
      await send('nickname', { name })
      const me = await this.currentIdentity('portraits')
      if (!me) return
      this.info.user = me.user
      this.info.people = me.people
      S.render('nav')
      this.signal()
    })
  }
  paint() {
    const p = editing()
    if (!p || !this.info) return
    const bar = $((S.peekId ? '#peek' : '#bar') + ' .bl-avatars')
    if (!bar) return
    const peers = new Map<string, PresencePeer>()
    for (const user of this.online) {
      if (user.id !== this.info.user.id && (user.block || !peers.get(user.id)?.block)) peers.set(user.id, user)
    }
    const users = [...peers.values()].map(user => ({ ...user, name: user.name || L('协作者', 'Collaborator') }))
    if (!users.some((user) => user.id === this.following)) {
      this.following = ''
      this.followedBlock = ''
    }
    // Pointer and text selection packets can arrive many times per second.
    // Keep the buttons, focus and decoded portraits while only cursors move.
    const visible = users.slice(0, 10)
    const key = JSON.stringify([
      this.following,
      users.length,
      ...visible.map((u) => [u.id, u.name, u.portrait]),
    ])
    const updateBar = this.rosters.get(bar) !== key
    if (updateBar) {
      this.rosters.set(bar, key)
      bar.replaceChildren()
      for (const user of visible) {
        const selected = this.following === user.id
        const follow = () => {
          this.following = selected ? '' : user.id
          this.followedBlock = ''
          if (!selected) toast(user.block
            ? L('正在跟随 ' + user.name + ' 的编辑位置，滚动或按 Esc 结束', 'Following ' + user.name + '. Scroll or press Esc to stop.')
            : L('已跟随 ' + user.name + '，对方开始编辑时会显示光标', 'Following ' + user.name + '. Their cursor will appear when they start editing.'))
          this.paint()
        }
        const a = avatar({ id: user.id, name: user.name, portrait: user.portrait ?? undefined, kind: '' })
        const target = btn(
          null,
          a,
          follow,
          'btn bl-follow' + (selected ? ' bl-follow-on' : ''),
          user.name + (selected ? L(' · 停止跟随', ' · Stop following') : L(' · 跟随编辑', ' · Follow edits')),
        )
        target.setAttribute('aria-label', (selected ? L('停止跟随 ', 'Stop following ') : L('跟随 ', 'Follow ')) + user.name)
        target.setAttribute('aria-pressed', String(selected))
        bar.append(target)
      }
      if (users.length > 10) bar.append(span('bl-badge', '+' + (users.length - 10)))
    } else if (!users.length) return

    // The overlays are absolutely positioned outside the editable fields.
    // Read every range before changing any overlay, so one peer's marker
    // cannot force another layout for the next peer in this same packet.
    const viewport: HTMLElement | null = $(S.peekId ? '#peek .peek-scroll' : '#scroll')
    const doc = viewport?.querySelector('[data-doc="' + p.id + '"]')
    const overlays: [HTMLElement, HTMLElement][] = []
    for (const user of visible) {
      const selected = this.following === user.id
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
      const paintRect = (rect: DOMRect, cls: string, name?: string) => overlays.push([
        marker, h('span', {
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
      ])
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
    // A partially visible avatar can be selected after scrolling the roster.
    // Reveal its outline without moving the document or the adjacent actions.
    if (updateBar && this.following && bar.scrollWidth > bar.clientWidth) {
      const active = bar.querySelector('.bl-follow-on')
      if (active) {
        const bounds = bar.getBoundingClientRect(), face = active.getBoundingClientRect()
        const inset = parseFloat(getComputedStyle(bar).paddingInlineStart)
        if (face.left < bounds.left + inset) bar.scrollLeft += Math.floor(face.left - bounds.left - inset)
        else if (face.right > bounds.right - inset) bar.scrollLeft += Math.ceil(face.right - bounds.right + inset)
      }
    }
    $$('.bl-location').forEach((node: HTMLElement) => node.remove())
    for (const [marker, overlay] of overlays) marker.append(overlay)
  }
  lastEdit(p: Page) {
    return this.latestEditor(p)
  }
  blockLastEdit(p: Page, b: Block) {
    return this.latestEditor(p, b.id)
  }
  private async latestEditor(p: Page, block?: string) {
    const revision = this.versions.pages[p.id]
    const access = this.access
    if (!revision || this.ended || this.public || this.role(p) !== 5 || S.status !== 'saved') return
    const current = viewOwner()
    const key = block ? 'blockEditCache' : 'lastEditCache'
    let cached = this[key]
    if (cached?.page !== p.id || cached.block !== block || cached.revision !== revision || cached.access !== access) {
      const args = block ? { page: p.id, block } : { page: p.id, latest: true }
      const request = send('history', args).then(data => {
        const edit: unknown = block ? data.edit : Array.isArray(data.history) ? data.history[0] : undefined
        if (!isRecord(edit) || edit[block ? 'pageRev' : 'rev'] !== revision) return
        if (edit.name != null && typeof edit.name !== 'string') return
        if (edit.stamp != null && typeof edit.stamp !== 'number') return
        return edit
      }).catch(() => {
        if (this[key]?.request === request) this[key] = undefined
        return undefined
      })
      cached = this[key] = { page: p.id, block, revision, access, request }
    }
    const edit = await cached.request
    const page = S.doc?.pages[p.id]
    if (edit && current() && this[key] === cached && !this.ended && this.access === access &&
        this.versions.pages[p.id] === revision && page && this.role(page) === 5 && S.status === 'saved' &&
        (!block || page.blocks.some(item => item.id === block))) return edit
  }
  restrictedMenu(p: Page, t: HTMLElement, footer: HTMLElement) {
    if (!this.public && this.role(p) >= 4) return false
    const canReplay = (redo: boolean) => !this.public && editing() === p && this.canReplayRecords(p, redo)
    const replay = (redo: boolean) => {
      if (canReplay(redo)) this.undo(redo)
    }
    pop(
      t,
      [
        item('link', L('复制链接', 'Copy link'), () => copyText(pageURL(p))),
        item('code', L('复制页面内容', 'Copy page content'), () => S.copyMarkdown(p), 'Markdown'),
        item('download', L('导出页面', 'Export page'), () => S.export(p)),
        item('monitor', L('打印或另存为 PDF', 'Print or save as PDF'), () => window.print()),
        canReplay(false) && item('undo', L('撤销', 'Undo'), () => replay(false), '⌘ Z'),
        canReplay(true) && item('redo', L('重做', 'Redo'), () => replay(true), '⌘ ⇧ Z'),
        line(),
        this.public ? item('person', L('用我的账号打开', 'Open with my account'), () => this.openAsAccount(p)) : null,
        this.public && config.registration === 'open' ? item('plus', L('注册账号', 'Create an account'), openRegistration) : null,
        this.public ? item('comment', L('查看讨论', 'View discussion'), () => comments(p)) : null,
        this.public ? item('pen', L('设置访客昵称', 'Set guest name'), () => this.nickname()) : this.pageItems(p, false),
        item('sun', L('切换明暗外观', 'Toggle light and dark modes'), () => {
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
      item('people', L('分享与权限', 'Sharing and permissions'), () => share(p)),
      item('comment', this.role(p) < 2 ? L('查看讨论', 'View discussion') : L('讨论与通知', 'Discussion and notifications'), () => comments(p)),
      item('clock', L('提醒我', 'Remind me'), () => reminder(p)),
      !short && this.ai.pageItems(p),
      line(),
    ]
  }
  configureDB(ctx: {
    db: { id: string; page: string; locked?: boolean }
    b: Pick<Block, 'linked'>; p: Page
    locked?: boolean; orderLocked?: boolean; configLocked?: boolean
  }) {
    const role = this.info.dbRoles[ctx.db.id] ?? (this.public || this.versions.dbs[ctx.db.id] ? 0 : 5)
    // Read-only hosts are projected with locked=true. A linked view stores
    // its layout on the host, but its rows and manual order at the source.
    const hostReadOnly = ctx.b?.linked && this.role(ctx.p) < 4
    if (role < 3) ctx.locked = true
    else if (hostReadOnly || role === 3) {
      const source = S.doc.pages[ctx.db.page]
      ctx.locked = !!source?.locked && (this.role(source) >= 4 || !!this.info.pageLocks?.[source.id])
    }
    // A database lock can protect order without locking editable records.
    ctx.orderLocked = !!ctx.db.locked && role < 5 || !!this.info.share?.noCreate?.includes(ctx.db.id)
    if (hostReadOnly || role < 4 || this.public || this.info.schemaLocked[ctx.db.id]) ctx.configLocked = true
  }
  columnLocked(ctx: { db: { id: string } }, c: { id: string }) {
    return !!this.info.readOnly[ctx.db.id]?.includes(c.id)
  }
  personPicker(rows: Page[], c: {id:string}, r: DOMRect, cb: (change: string[] | {add:string[]} | {remove:string[]}) => unknown) {
    const ids = rows[0]?.props[c.id]
    const selected = isStringList(ids) ? ids : []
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
              // Apply only the clicked membership to the latest record.
              () => cb(has ? { remove: [u.id] } : { add: [u.id] }),
              has ? icon('check', 15) : null,
            )
          }),
        item('x', L('清空', 'Clear'), () => cb([])),
      ],
      { sheet: true, width: 236 },
    )
  }
  blockItems(p: Page, b: Block, selection?: Selection) {
    const text = selection?.text || ''
    const quote = text || (typeof b.html === 'string' ? plain(b.html) : '')
    const collaboration = this.role(p) < 2 || trashed(S.doc, p) ? [] : [
      item('comment', L('评论', 'Comment'), () => comments(p, b, text, '', false, selection?.offset)),
      ...(quote ? [item('pen', L('编辑建议', 'Suggest an edit'), () => comments(p, b, quote, '', true, selection?.offset ?? 0))] : []),
    ]
    return { collaboration, ai: this.public ? [] : this.ai.blockItems(p, b, selection) }
  }
  onText(...args: Parameters<typeof assistant.onText>) {
    return !this.public && this.ai.onText(...args)
  }
  onKey(...args: Parameters<typeof assistant.onKey>) {
    return !this.public && this.ai.onKey(...args)
  }
  emptyChoices(p: Page) {
    return this.public ? [] : this.ai.emptyChoices(p)
  }
  selectionMenu(args: Parameters<typeof assistant.selection>[0]) {
    return (!this.public || !args.el.isContentEditable) && this.ai.selection(args)
  }
  slash(p: Page, b: Block, typed: boolean) {
    return this.public ? [] : this.ai.slash(p, b, typed)
  }
}
export const team = new Team()
