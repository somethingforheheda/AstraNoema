import { WorkspaceSearch } from './search'
import { PageQueue } from './page-queue'
import { isRecord } from './values'
import {
  buildCommitBody, emptyDelta, isId, mergeAccess, type Changes, type Commit, type CreateInSpace, type Cursor,
  type FullSnapshot, type Identity, type PresencePeer, type PresenceSignal, type Snapshot,
} from './sync-contract'
import {
  SyncSession, assessSecurityReset, canRetainChat, planTextRecovery, hasVisibleRoleChange,
  verifyWorkspace, type ProfileKind,
} from './sync-session'
import { collectUncommittedSubtree, draftSpaces, independentTextBlock, partitionSpaceCommit, planQueuedSpaceDrafts, queuedCreations } from './sync-teamspace'
import { extractRecoverableInput, pruneRejectedHistory, showRejectedCreateRecovery, showRejectedEditRecovery } from './teamspace-recovery'
import { planPageRebase } from './sync-rebase'
import { membershipAsOf, retryDelay, SyncTransport } from './sync-transport'
import {
  canReplayRecords, captureEdit, continueText, type TextRun, type TextEdit, editDelta, historyUpload, replayEdit,
  type EditScope, type HistoryEntry, type TypingMarks, type UploadResult,
} from './sync-history'
import { applyChanges, caretAfterMerge, cellGrid, conflictChoices, mergeProjection, touchesRestrictedContent, type ConflictChoices, type SyncItem } from './sync-merge'
import { S, editing, resetPageView, syncOwner } from '../public/state.js'
import { NotebookStore, workspaceDelta } from '../public/storage.js'
import { applyUploads } from '../public/uploads.js'
import { validateDoc, clone, same, uid, types, invalidateDB } from '../public/model.js'
import { plain, isBlankStarterPage, offsetOf, pointOffset, editorText, editorMark, restoreEditorMark, caret, fillRich, rememberFieldCaret } from '../public/rich.js'
import { $, pref, toast, fail, dismiss, modal, modalHead, closeModal, div, h, btn, download, isModal, confirmAction, isComposingInput } from '../public/ui.js'
import { renderSidebar, renderBar, sidebarStructureKey } from '../public/navigation.js'
import {
  config,
  bindWorkspace,
  base,
  isPublicPath,
  workspaceBase,
  Issue,
  type Notebook,
  type State,
  type Version,
  type Page,
  type Block,
} from './net'
import { registryFloor, sameCacheAccess } from './cache-access'
import { TeamCache } from './team-cache'
import { synchronizeAssets } from './asset-bridge'
import { draftOf, planDraft, type Recovery } from './recovery'

function shallowDoc(doc: Notebook): Notebook {
  return {
    schema: doc.schema || 1,
    name: doc.name,
    home: doc.home ?? null,
    favorites: [...(doc.favorites || [])],
    pages: { ...(doc.pages || {}) },
    dbs: { ...(doc.dbs || {}) },
  }
}

// Upload handles belong to one tab. Send the rest of the edit now and the
// actual asset when it completes. Only mutate the detached wire snapshot.
function omitLocalUploads(delta: Changes, base: Notebook) {
  for (const [id, page] of Object.entries(delta.pages ?? {})) {
    if (!page?.blocks.some(block => block.upload)) continue
    const original = new Map(base.pages[id]?.blocks.map(block => [block.id, block]))
    page.blocks = page.blocks.filter(block => {
      if (!block.upload) return true
      const before = original.get(block.id)
      if (!before) return false
      if (before.upload) block.upload = clone(before.upload)
      else delete block.upload
      return true
    })
  }
}

const kinds = ['pages', 'dbs'] as const
type Caret = { database: boolean; id: string; block: string; index: number; before: string; range?: ReturnType<typeof editorMark> }
function capture(): Caret | undefined {
  const el = document.activeElement as HTMLElement
  const id = el?.closest<HTMLElement>('[data-doc]')?.dataset.doc
  if (!id || !el.matches('.rich,.page-title,.db-title')) return
  return {
    id,
    database: el.matches('.db-title'),
    block: el.closest<HTMLElement>('[data-bid]')?.dataset.bid || '',
    index: offsetOf(el),
    before: editorText(el),
    range: getSelection()?.isCollapsed === false ? editorMark(el) : undefined,
  }
}
function restore(c?: Caret) {
  if (!c) return
  const el = $(
    '[data-doc="' + c.id + '"] ' + (c.block ? '[data-bid="' + c.block + '"] ' + (c.database ? '.db-title' : '.rich') : '.page-title'),
  )
  if (!el?.isContentEditable) return
  const after = editorText(el)
  if (c.range) {
    const live = document.activeElement === el ? editorMark(el) : undefined
    const { anchor, focus } = c.range
    if (c.before === after && live?.anchor === anchor && live.focus === focus) return
    return restoreEditorMark({ ...c.range,
      anchor: caretAfterMerge(c.before, after, anchor), focus: caretAfterMerge(c.before, after, focus) })
  }
  if (c.before === after && document.activeElement === el && offsetOf(el) === c.index) return
  caret(el, caretAfterMerge(c.before, after, c.index))
}
function readableDraft(doc: SyncItem) {
  if (!Array.isArray(doc.blocks)) return JSON.stringify(doc, null, 2)
  return [
    doc.title,
    ...doc.blocks.map((b: Block) => {
      if (b.type === 'table' && cellGrid(b.cells)) {
        return b.cells.map((row, i) => '第 ' + (i + 1) + ' 行　' +
          row.map((cell, j) => (j + 1) + ' 列　' + plain(cell)).join('　│　')).join('\n')
      }
      return b.html ? plain(b.html) : b.caption || b.media?.name || '[' + b.type + ']'
    }),
    Object.keys(doc.props || {}).length ? JSON.stringify(doc.props, null, 2) : '',
  ].join('\n')
}
// The mounted adapter extends Sync. Compare identity through the session
// fields shared by this base class and its public view.
function isMounted(session: Pick<Sync, 'info' | 'access' | 'ended'>) {
  return S.team === session
}
export class Sync {
  readonly searchIndex = new WorkspaceSearch()
  private readonly session = new SyncSession({
    mounted: () => isMounted(this),
    info: () => this.info,
    cleanup: () => this.cleanupEndedSession(),
  })
  private readonly transport = new SyncTransport(this.session.signal)
  info!: State
  access = 0
  versions: Version = { pages: {}, dbs: {} }
  socket?: import('./live-pool').LiveLink
  online: PresencePeer[] = []
  private readonly undoStack: HistoryEntry[] = []
  private typingRun?: TextRun
  private readonly redoStack: HistoryEntry[] = []
  // Local-only copies are valid just for the current permission projection.
  private readonly rejectedEdits = new Map<string, string>()
  hasRejectedEdit(id: string) {
    return this.rejectedEdits.has(id)
  }
  recoverRejectedEdit(id: string) {
    const text = this.rejectedEdits.get(id)
    if (!text || !this.session.live || !this.info.roles[id] || editing()?.id !== id) return false
    this.rejectedEdits.set(id, '')
    showRejectedEditRecovery(text)
    return true
  }
  nextMeeting?: string
  private dirty = false
  private pending?: { body: Commit; serial: number; acknowledged?: boolean; deferred?: boolean }
  private readonly pendingSpaces = new Map<string, string>()
  private conflictQueue: { k: (typeof kinds)[number]; id: string; values: ConflictChoices }[] = []
  private paused = false
  private busy?: Promise<void>
  private extra = false
  private resumeSocial = false
  private get compose(): boolean { return isComposingInput() }
  private focusTimer = 0
  private timer = 0
  private reason = ''
  private pendingAiWrite = false
  private affected = new Set<string>()
  private fullCheck = false
  private baseShallow = false
  private cache?: TeamCache
  private draftTimer = 0
  private hasDraft = false
  private journalIds = new Set<string>()
  private journalAll = false
  private draftWarning = false
  private recovered?: Recovery

  get ended() { return this.session.ended }
  set ended(value: boolean) { if (value) this.session.end() }

  protected startSearch() {
    if (this.pages && config.bodySearch !== 1) return
    const scope = !this.dirty && !this.pending && !this.paused
      ? this.cache?.searchScope(S.rev, this.access) : undefined
    this.searchIndex.start(scope, !!this.pages)
  }

  private pages?: PageQueue
  private awaitingBodies = false
  bodyPending(id: string) { return this.pages?.has(id) === true }
  // stagedPages v1 only defers independent bodies (projection.rs). A
  // bookmark, embedded database or page link always travels with the head.
  // Don't use this shortcut outside the current access epoch and page clock.
  independentBodyPending(id: string) {
    return config.stagedPages === 1 && this.pages?.tracksVersion(id, this.versions.pages[id]) === true
  }
  waitForPages(ids?: readonly string[]) { return ids ? this.pages?.ensure(ids) : this.pages?.drain() }
  matchPages(query: string, eligible: readonly Page[]) {
    return this.pages?.search(query, new Set(eligible.map(page => page.id)))
  }
  cancelPageSearch() { this.pages?.cancelSearch() }
  importScope() { return this.public || !this.session.live ? undefined : this.cache?.importScope() }
  requestPage(id: string) { this.pages?.prioritize(id) }

  private startBodies(ids: string[], restored: boolean) {
    const session = this.session
    const user = this.info.user.id, workspace = this.info.workspace?.id ?? '', access = this.access
    const current = () => session.live && this.pages === queue && this.access === access &&
      this.info.user.id === user && (this.info.workspace?.id ?? '') === workspace
    const queue: PageQueue = new PageQueue({user, workspace, access, versions:this.versions}, ids, {
      live: current,
      apply: (id, blocks) => {
        const a = S.doc.pages[id], b = S.base.pages[id]
        if (!a || !b || a.blocks.length || b.blocks.length) throw Error('页面版本已更改')
        // Keep existing sidebar references intact. The next edit must detach
        // the live page from its immutable base, as on a normal warm start.
        a.blocks = blocks
        if (a !== b) b.blocks = clone(blocks)
        if (S.pageId === id || S.peekId === id) this.renderLoaded(id)
      },
      refresh: async () => { await this.refresh() },
      fallback: async () => {
        // Revalidate against the current account. A concurrent commit wins
        // over this read. Never combine a newer edit with a partial base.
        const head = await this.transport.readHead()
        if (!current()) return
        verifyWorkspace(head, user, false, workspace)
        if (this.busy) await this.busy
        if (!current() || this.busy || this.compose || head.rev < S.rev || head.access < this.access) return
        if (this.pending || this.dirty || this.paused) {
          await this.refresh()
          return
        }
        this.apply(head)
      },
      retrying: () => toast('其余页面加载中断，联网后将继续'),
      progress: (ids, draining) => {
        this.searchIndex.invalidate(ids)
        if (!draining) this.scheduleCacheWrite()
      },
      done: () => this.completeBodies(queue),
    }, config.bodySearch === 1)
    this.pages = queue
    queue.start(restored)
  }

  private renderLoaded(id: string) {
    queueMicrotask(() => {
      if (!this.session.live || this.bodyPending(id) || (S.pageId !== id && S.peekId !== id)) return
      if (!document.querySelector('[data-loading-page="'+CSS.escape(id)+'"]')) return
      S.render()
      if (S.pageId === id && !S.peekId) {
        const block = new URLSearchParams(location.hash.split('?')[1]).get('block')
        if (block && isId(block) && S.doc.pages[id]) S.jumpTo(S.doc.pages[id], block)
      }
    })
  }

  private completeBodies(queue: PageQueue) {
    if (this.pages !== queue) return
    this.pages = undefined
    this.awaitingBodies = false
    queueMicrotask(() => {
      if (!this.session.live || this.pages) return
      this.scheduleCacheWrite(true, true)
      this.startSearch()
      void this.checkDrafts().catch(fail)
      document.dispatchEvent(new CustomEvent('ink:pages-ready'))
    })
  }

  private cleanupEndedSession() {
    this.typingRun = undefined
    this.pages?.close()
    this.pages = undefined
    clearTimeout(this.timer)
    this.timer = 0
    clearTimeout(this.draftTimer)
    this.draftTimer = 0
    clearTimeout(this.focusTimer)
    this.focusTimer = 0
    this.pending = undefined
    this.pendingSpaces.clear()
    this.rejectedEdits.clear()
    this.extra = false
    this.conflictQueue = []
    if (typeof this.socket?.close === 'function') this.socket.close()
  }

  private offlineFailures = 0

  private markOffline() {
    syncOwner.setOffline(true)
    this.extra = false
    this.saveDraft()
    this.status('offline')
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.refresh(), retryDelay(this.offlineFailures++, 3000))
  }

  private noteWrite(ids?: string[]) {
    this.searchIndex.invalidate(ids)
    if (!ids) this.journalAll = true
    else for (const id of ids) this.journalIds.add(id)
  }

  private queueDraft() {
    if (!this.cache?.valid() || this.draftTimer || !this.session.live) return
    this.draftTimer = window.setTimeout(() => this.saveDraft(), 70)
  }

  private saveDraft(urgent = false) {
    clearTimeout(this.draftTimer)
    this.draftTimer = 0
    if (!this.cache?.valid() || !this.session.live || this.public || (!this.pending && !this.dirty)) return
    // Include the unacknowledged request too. The network may fail after
    // the server has already committed it. Recovery checks for that case.
    const sent = this.pending?.body
    const full = this.journalAll || !this.journalIds.size
    const ids = [...this.journalIds]
    const delta = full
      ? workspaceDelta(S.base, S.doc)
      : editDelta(S.base, S.doc, ids)
    if (S.uploads || this.pages && Object.keys(delta.pages ?? {}).some(id => this.bodyPending(id))) return
    const edit = Object.keys(delta).length
      ? draftOf(
          delta,
          S.base,
          this.versions,
          S.rev,
          this.access,
          this.pendingAiWrite || !!sent?.aiWrite,
          draftSpaces(queuedCreations(delta, this.pendingSpaces, S.base, this.versions)),
        )
      : null
    const root = sent?.createInSpace?.page
    if (root && edit?.createSpaces?.[root] && sent?.delta.pages?.[root]) {
      edit.submittedRoot = sent.delta.pages[root]
    }
    this.hasDraft = !!edit
    const journal = edit && this.paused ? { ...edit, needsReview: true } : edit
    void this.cache.journalWrite(journal, undefined, urgent).then(ok => {
      if (!ok && this.hasDraft && S.disconnected && !this.draftWarning && this.session.live) {
        this.draftWarning = true
        toast('此设备无法保存离线草稿，请保留当前标签页', null, null, 8000)
      }
    })
  }

  private acknowledgeDraft() {
    clearTimeout(this.draftTimer)
    this.draftTimer = 0
    if (this.hasDraft) void this.cache?.journalWrite(null)
    if (this.recovered && this.cache) {
      // A different closed tab may have its own draft. Wait for this exact
      // journal to retire, then recheck access and ask before replaying it.
      const cache = this.cache, epoch = this.session.epoch
      void cache.journalWrite(null, this.recovered).then(ok => {
        if (ok && cache === this.cache && this.session.epoch === epoch) return this.checkDrafts()
      }).catch(fail)
    }
    this.hasDraft = false
    this.journalAll = false
    this.journalIds.clear()
    this.recovered = undefined
  }

  async checkDrafts() {
    const cache = this.cache
    if (!cache?.valid() || this.public || !this.session.live) return
    const epoch = this.session.epoch
    const drafts = await cache.recoverable(this.access, S.rev, registryFloor(this.info))
    for (const edit of drafts) {
      let verifyOnly = false
      if (this.pages) {
        if (!cache.valid() || !this.session.live || this.session.epoch !== epoch || isModal()) return
        // A lost acknowledgement can leave a journal for rows and their
        // database. Verify confirmed targets without loading unrelated notes.
        // Only simple journals can actually be replayed on a partial graph.
        const pages = edit.delta?.pages
        const ids = Object.keys(pages ?? {})
        const dbs = edit.delta?.dbs
        if (!ids.length || !isRecord(pages) || !ids.every(id => isId(id) && S.doc.pages[id] && pages[id]) ||
            Object.keys(edit.delta ?? {}).some(k => k !== 'pages' && k !== 'dbs' && k !== 'page_order') ||
            dbs !== undefined && (!isRecord(dbs) || !Object.keys(dbs).every(id => isId(id) && S.doc.dbs[id] && dbs[id]))) {
          void this.pages.drain()
          return
        }
        verifyOnly = ids.length !== 1 || Object.keys(edit.delta).length !== 1 ||
          !!S.doc.pages[ids[0]].database || !!S.doc.pages[ids[0]].db
        if (!await this.pages.ensure(ids) || ids.some(id => this.bodyPending(id))) return
      }
      if (!cache.valid() || !this.session.live || this.session.epoch !== epoch || this.dirty || this.pending || this.paused || isModal()) return
      const plan = () => planDraft(edit, S.doc, this.versions, this.info, S.rev, this.access)
      let candidate
      try { candidate = plan() } catch { continue }
      if (candidate.status === 'current' || candidate.status === 'discard') {
        void cache.journalWrite(null, edit)
        continue
      }
      if (verifyOnly && this.pages) {
        void this.pages.drain()
        return
      }
      const resume = async () => {
        if (!cache.valid() || !this.session.live || this.paused) return
        const resumeEpoch = this.session.epoch
        await this.refresh()
        const available = await cache.hasDraft(edit)
        if (!cache.valid() || !this.session.live || this.session.epoch !== resumeEpoch || this.paused || !dialog.isConnected || $('#dialog .modal') !== dialog) return
        if (this.dirty || this.pending || S.disconnected) return toast('请在同步完成后重试')
        if (!available) {
          closeModal()
          toast('草稿已被处理或无法读取，请重新检查')
          void this.checkDrafts()
          return
        }
        const next = plan()
        if (next.status !== 'ready') {
          closeModal()
          void this.checkDrafts()
          return
        }
        // Validate a detached candidate before mutating live data.
        const check = shallowDoc(S.doc)
        applyChanges(check, next.delta!)
        try { validateDoc(check) } catch { return toast('草稿无法直接恢复，请先下载备份') }
        closeModal()
        this.recovered = edit
        const restoredSpaces = next.createSpaces ? Object.entries(next.createSpaces) : []
        for (const [pid, sid] of restoredSpaces) this.pendingSpaces.set(pid, sid)
        const target = this.pages && S.doc.pages[Object.keys(next.delta!.pages ?? {})[0]]
        this.change('恢复本机草稿', () => applyChanges(S.doc, next.delta!), true, target, '', target ? 'page' : 'workspace')
        for (const [pid] of restoredSpaces) {
          if (!Object.hasOwn(S.doc.pages, pid)) this.pendingSpaces.delete(pid)
        }
        if (edit.ai) this.pendingAiWrite = true
        if (this.dirty) this.saveDraft()
      }
      const discard = () => confirmAction('丢弃本机草稿？', '已同步的笔记将保持原样。', async () => {
        if (await cache.journalWrite(null, edit)) void this.checkDrafts()
      }, '丢弃草稿', true)
      const count = Object.keys(candidate.delta!.pages ?? {}).length + Object.keys(candidate.delta!.dbs ?? {}).length
      const ready = candidate.status === 'ready'
      const dialog = modal([
        modalHead('发现未同步的修改'),
        div('modal-body stack',
          div('bl-note', new Date(edit.at).toLocaleString() + (count ? ' · ' + count + ' 项内容' : ' · 工作区设置')),
          div('', ready ? '恢复后将同步到当前工作区，共享页的修改也会对协作者可见。' :
            '相关内容已变化，无法直接恢复。可以下载草稿，与当前版本对比。'),
          div('bl-note', '本机草稿最多保留 7 天。退出账号或访问权限变化后会清除。')),
        div('modal-foot',
          btn(null, '丢弃', discard, 'btn danger'),
          btn('download', '下载草稿', () => {
            if (!cache.valid() || !this.session.live) return
            const current = plan()
            if (current.delta) download(new Blob([JSON.stringify(current.delta, null, 2)]), 'astranoema-draft.json')
          }, 'btn border'),
          btn(null, '稍后', closeModal, 'btn border'),
          ready ? btn(null, '恢复修改', () => void resume().catch(fail), 'btn primary') : null),
      ], { width: 510, title: '发现未同步的修改', focus: false })
      return
    }
  }

  private setBaseDoc(doc: Notebook) {
    const large = Object.keys(doc?.pages || {}).length > 400
    this.baseShallow = large
    syncOwner.setBase(large ? shallowDoc(doc) : clone(doc))
  }
  private materializeBase() {
    if (this.baseShallow && S.base) {
      syncOwner.setBase(clone(S.base))
      this.baseShallow = false
    }
  }
  private scheduleCacheWrite(full = false, urgent = false) {
    if (this.pages && config.bodySearch !== 1) return
    this.cache?.schedule(() => !this.session.live || !S.base || this.public ? null : {
      rev: S.rev, access: this.access, doc: S.base, versions: this.versions, info: this.info,
      deferred: this.pages?.missing(),
    }, full, urgent)
  }
  saveCacheMeta() {
    // Sidebar saves do not advance the workspace revision. A warm reload
    // cannot recover a missed layout update from the next incremental sync.
    this.scheduleCacheWrite(false, true)
  }
  private status(value: typeof S.status) {
    syncOwner.setStatus(value)
    document.dispatchEvent(new CustomEvent('ink:status'))
  }
  get admin() {
    return ['owner', 'admin'].includes(this.info.user.kind)
  }
  get public() {
    return this.info.public
  }
  canNew(parent?: Page) {
    const ok = parent ? !this.public && this.role(parent) >= 4 && this.canEdit(parent) : this.info.canCreate
    if (!ok) toast('当前权限无法在这里创建页面')
    return ok
  }
  role(p?: Page) {
    if (!p || !this.session.live || !Object.hasOwn(S.doc.pages, p.id)) return 0
    // A revoked item is removed from both the roles and version maps. Only
    // a live local addition with no confirmed baseline can inherit ownership.
    return this.info.roles[p.id] ?? (this.public || Object.hasOwn(this.versions.pages, p.id) ||
      Object.hasOwn(S.base.pages, p.id) ? 0 : 5)
  }
  canEdit(p: Page) {
    return !this.bodyPending(p.id) && this.role(p) >= (p.db || this.info.records[p.id] ? 3 : 4) && !p.locked
  }
  pageArea(id: string): string | undefined {
    return this.info?.areas?.[id] ?? this.pendingSpaces.get(id)
  }
  protected get hasPendingSpaces(): boolean {
    return this.pendingSpaces.size > 0
  }
  protected pendingSpaceAreas(): Record<string, string> {
    return Object.fromEntries(this.pendingSpaces)
  }
  createPageInSpace(p: Page, spaceId: string, label = '新建团队页面'): boolean {
    if (!S.doc || !this.session.live || this.paused || this.public) return false
    if (!isId(p.id) || !isId(spaceId) || Object.hasOwn(S.doc.pages, p.id)) return false
    this.pendingSpaces.set(p.id, spaceId)
    this.change(label, () => {
      S.doc.pages[p.id] = p
    }, false, undefined, '', { create: p.id })
    if (S.doc.pages[p.id] !== p) {
      this.pendingSpaces.delete(p.id)
      return false
    }
    return true
  }
  async currentIdentity(kind: ProfileKind) {
    if (!this.session.live || !this.info) return
    const current = this.session.watch(kind)
    try {
      const me = await this.transport.readIdentity()
      if (current() && this.session.acceptsIdentity(me)) return me
    } catch (error) {
      if (!current() || this.session.handleAuthError(error)) return
      throw error
    }
  }
  async initialize() {
    if (!this.session.live) return
    const current = this.session.watch('sync')
    const { signal } = this.session
    window.addEventListener('bl:end', () => this.session.end(), { once: true, signal })
    types.person = ['人员', 'Person', 'smile']
    syncOwner.useStore(new NotebookStore())
    S.store.private = true
    S.store.tab = uid()
    S.store.config = config
    const actor = !isPublicPath && !config.public && config.actor?.id
    if (actor) this.cache = new TeamCache(base, actor)
    const fenced = Boolean(this.cache?.valid())
    const expectedWorkspaceId = workspaceBase.slice(3)
    let sync: Promise<[Snapshot, Identity]> | undefined
    const cached = await this.cache?.load(({ rev, access, sidebarVersion }) => {
      if (!current()) return
      sync = Promise.all([this.transport.pull({ since: rev, access, sidebarVersion }), this.transport.readIdentity()])
      // A corrupt local entry will abandon this speculative response.
      void sync.catch(() => {})
    }, config.bodySearch === 1 && config.stagedPages === 1)
    if (!current()) return
    let head: FullSnapshot | undefined
    let restored = false
    if (cached && sync && actor) {
      try {
        const [response, me] = await sync
        if (!current()) return
        verifyWorkspace(me, actor, false, expectedWorkspaceId)
        head = this.transport.restore(cached, response, me)
        restored = !response.full
      } catch (error) {
        if (!current() || this.session.handleAuthError(error)) return
        // Never publish a cache entry without a fresh server identity.
        if (error instanceof Issue) throw error
      }
    }
    if (!head) {
      try {
        const requested = typeof location === 'undefined' ? '' : (location.hash ?? '').split('?')[0].slice(2)
        const openPages = actor && config.stagedPages === 1
          ? [...new Set([requested, ...(pref.recent ?? [])].filter(isId))].slice(0, 8) : []
        head = await this.transport.readHead(actor && config.stagedPages === 1 ? (openPages.length ? openPages : ['~home']) : undefined)
      } catch (error) {
        if (!current() || this.session.handleAuthError(error)) return
        throw error
      }
    }
    if (!current()) return
    verifyWorkspace(head, config.actor?.id, isPublicPath, expectedWorkspaceId)
    if (fenced && !this.cache?.valid()) throw Error('工作区账号已改变')
    if (this.info && (head.rev < S.rev || head.access < this.access)) throw Error('已忽略较早的工作区版本')
    if (actor) bindWorkspace(expectedWorkspaceId)
    const deferred = head.deferredBodies
    delete head.deferredBodies
    syncOwner.install(head.doc)
    this.updateInfo(head)
    this.setBaseDoc(S.doc)
    this.pruneWorkspaces(head)
    synchronizeAssets(head, undefined, membershipAsOf(head))
    this.cache?.beginJournal(S.store.tab)
    if (deferred?.length) this.startBodies(deferred, restored)
    if (!restored || head.rev !== cached?.rev || head.sidebar?.version !== cached?.info.sidebar?.version)
      this.scheduleCacheWrite(!restored, !!cached && !restored)
    this.status('saved')
    document.body.classList.add('bl-team')
    if (this.public) document.body.classList.add('bl-anon')
    if (!this.info.canCreate) document.body.classList.add('bl-limited')
    window.boundlessPerson = (id) => {
      if (!this.session.live || this.public) return
      const entry = this.info.people.find(person => person.id === id)
      if (!entry) return
      const email = entry.email || entry.username || ''
      return { name: entry.name, email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : '' }
    }
    window.boundlessName = (id) => window.boundlessPerson?.(id)?.name || '成员'
    window.addEventListener('beforeunload', (e) => {
      if (this.session.live && (this.dirty || this.pending || S.uploads)) {
        this.saveDraft(true)
        // Chromium can finish closing a tab before pagehide gets a chance
        // to send anything. Start the idempotent save while the page is live.
        this.flushOnUnload()
        e.preventDefault()
        e.returnValue = ''
      }
    }, { signal })
    window.addEventListener('pagehide', () => {
      this.saveDraft(true)
      if (this.public || S.uploads) {
        if (this.dirty) void this.flush()
      } else this.flushOnUnload()
    }, { signal })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.saveDraft()
        void this.flush()
      }
      else void this.refresh()
    }, { signal })
    window.addEventListener('online', () => {
      this.pages?.wake()
      this.transport.online()
      if (S.disconnected) { clearTimeout(this.timer); this.timer = 0 }
      this.offlineFailures = 0
      void this.refresh()
    }, { signal })
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload()
    }, { signal })
    window.addEventListener('ink:composition-finished', () => {
      setTimeout(() => this.refresh(), 50)
    }, { signal })
    for (const ev of ['selectionchange', 'focusin', 'focusout', 'input'])
      document.addEventListener(ev, () => this.signal(), { signal })
    for (const ev of ['focus', 'blur']) window.addEventListener(ev, () => this.signal(), { signal })
  }
  private pruneWorkspaces(head: FullSnapshot) {
    const list = head.workspaces
    void this.cache?.prune(list, () => this.session.live && this.info.workspaces === list, membershipAsOf(head))
  }
  private invalidatePeople() {
    for (const db of Object.values(S.doc.dbs)) {
      if (db.columns.some(c => c.type === 'person')) invalidateDB(db, S.doc)
    }
  }
  updateInfo(data: Snapshot) {
    if (!this.session.live) return
    syncOwner.acknowledge(data.rev)
    if (data.full) {
      if (this.info && !same(this.info.people, data.people)) this.invalidatePeople()
      if (config.sharedLive === 1 && this.access !== data.access && this.socket) {
        const previous = this.socket
        previous.close()
        queueMicrotask(() => {
          if (this.session.live && this.socket === previous) this.connect()
        })
      }
      this.access = data.access
      const { doc: _doc, versions, ...info } = data
      this.versions = versions
      this.info = info
      config.upload = data.upload
    } else {
      for (const k of kinds) Object.assign(this.versions[k], data.versions[k])
      this.info.registryAccessFloor = data.registryAccessFloor
      mergeAccess(this.info, data)
    }
  }
  change(
    label: string,
    fn: () => void,
    refresh: import('../public/state.js').Refresh,
    p?: Page,
    group = '',
    scope: EditScope = 'workspace',
    marks?: TypingMarks,
    typed?: TextEdit,
  ) {
    if (!S.doc || !this.session.live || this.paused) return
    if (p && S.doc.pages[p.id] !== p) return
    if (this.pages && (p && this.pages.has(p.id) || !p && scope === 'workspace')) {
      if (p) this.requestPage(p.id)
      else void this.pages.drain()
      toast('正在载入页面内容，请稍后重试')
      return
    }
    if (
      p &&
      this.role(p) < (p.db || this.info.records[p.id] ? 3 : 4) &&
      !(this.role(p) === 3 && p.blocks.some((b) => b.type === 'database'))
    ) {
      toast('当前页面没有编辑权限')
      return
    }
    const host = S.peekId || S.pageId
    const run = this.typingRun
    this.typingRun = undefined
    const direct = typed && !refresh && scope === 'page' && p && !p.db && !p.database && group
    if (direct && run && run.page === p && run.entry === this.undoStack.at(-1) &&
        run.serial === S.editSerial && S.base.pages[p.id] !== p &&
        continueText(run, typed, host, group, marks)) {
      this.redoStack.length = 0
      this.recordWrite(label, run.entry.ids)
      run.serial = S.editSerial
      this.typingRun = run
      return
    }
    const edit = captureEdit(S.doc, p, scope, refresh)
    if (!edit.ids) this.materializeBase()
    else if (this.baseShallow) edit.detach(S.base)
    try {
      fn()
      if (this.pages && !edit.ids && edit.changedWhere(S.doc, id => this.bodyPending(id))) {
        void this.pages.drain()
        throw Error('其他页面还在加载，请稍后重试')
      }
    } catch (error) {
      if (!this.session.live) return
      syncOwner.install(edit.rollback(S.doc))
      S.render()
      fail(error)
      return
    }
    if (!this.session.live) return
    if (edit.record(S.doc, this.undoStack, host, group, marks)) {
      this.redoStack.length = 0
      this.recordWrite(label, edit.ids)
      const entry = this.undoStack.at(-1)
      if (direct && entry?.b.pages?.[p.id] && entry.ids?.length === 1) {
        const block = 'block' in typed ? typed.block : undefined
        const index = block ? p.blocks.indexOf(block) : -1
        if (!block || index >= 0) this.typingRun = {page:p, entry, block, index, serial:S.editSerial}
      }
    }
    if (refresh) S.render(refresh)
  }
  uploaded(id: string, result: UploadResult, stamp = Date.now(), changed = true) {
    this.typingRun = undefined
    if (!this.session.live) return
    historyUpload(this.undoStack, id, result, stamp)
    historyUpload(this.redoStack, id, result, stamp)
    // A file can finish while the user is comparing the two text versions.
    // Update every candidate that still contains this exact transfer ID.
    for (const { k, values } of this.conflictQueue) {
      if (k !== 'pages') continue
      const done = new Map([[id, result]])
      for (const value of [values.local, values.remote, values.both]) {
        if (!value || !Array.isArray(value.blocks)) continue
        for (const { p } of applyUploads({ pages: { [value.id]: value as Page } }, done)) p.updated = stamp
      }
    }
    if (changed && this.paused && this.conflictQueue.length) {
      this.fullCheck = this.dirty = true
      this.noteWrite()
      return
    }
    if (changed) this.recordWrite('上传附件')
  }
  canUndo(redo: boolean) {
    return this.session.live && !!(redo ? this.redoStack : this.undoStack).length
  }
  canReplayRecords(host: Page, redo: boolean) {
    const entry = (redo ? this.redoStack : this.undoStack).at(-1)
    return this.session.live && canReplayRecords(S.doc, this, host, entry, redo)
  }
  undo(redo = false, keyboard = false) {
    this.typingRun = undefined
    if (!S.doc || !this.session.live || this.paused) return
    dismiss()
    const stack = redo ? this.redoStack : this.undoStack
    const entry = stack.at(-1)
    if (!entry) return
    // A new child's creation belongs to the parent's keyboard history.
    const { pageId } = S
    const current = S.peekId || pageId
    if (keyboard && current && entry.host && entry.host !== current &&
        !Object.hasOwn(entry.a.pages ?? {}, current) && !Object.hasOwn(entry.b.pages ?? {}, current)) {
      toast(redo ? '请回到原页面重做' : '请回到原页面撤销')
      return
    }
    if (keyboard && !redo && !S.peekId && pageId && S.doc.pages[pageId]?.parent) {
      const before = entry.a.pages?.[pageId]
      if (before === null || (before?.trash && !entry.b.pages?.[pageId]?.trash)) return
    }
    if (!entry.ids) this.materializeBase()
    try {
      // Only a single-page replay may reuse the existing article. Access,
      // conflicts and document validity are still checked by replayEdit.
      const prior = current && entry.ids?.length === 1 && entry.ids[0] === current &&
        (!S.peekId || entry.host === current) ? S.doc.pages[current] : undefined
      const { doc, selection } = replayEdit(S.doc, this, entry, redo, this.pending?.body.delta)
      syncOwner.install(doc)
      stack.pop()
      const destination = redo ? this.undoStack : this.redoStack
      destination.push(entry)
      entry.group = ''
      this.recordWrite(redo ? '重做' : '撤销', entry.ids)
      S.render('history', selection, prior)
    } catch (error) {
      fail(error)
    }
  }
  private recordWrite(label: string, ids?: string[]) {
    if (ids) for (const id of ids) this.affected.add(id)
    else this.fullCheck = true
    this.noteWrite(ids)
    this.schedule(label)
  }
  private schedule(label: string) {
    syncOwner.noteEdit()
    this.reason = label || '编辑笔记'
    // A keystroke during the debounce interval can replace the display label.
    if (
      [
        'AI · 替换选区',
        'AI · 插入内容',
        'AI 自动填充',
        '插入 AI 回复',
        '更新 AI 区块',
        '完成会议速记',
      ].includes(label)
    )
      this.pendingAiWrite = true
    this.status('saving')
    const was = this.dirty
    this.dirty = true
    this.queueDraft()
    if (!was || !this.timer) this.timer = window.setTimeout(() => {
      this.timer = 0
      // Do one automatic exchange per window. An explicit flush still drains
      // the queue before navigation, export, or closing a tab.
      if (this.busy) this.extra = true
      else if (this.dirty) void this.run(false)
    }, 155)
  }

  private queuedInput() {
    return this.dirty && !!this.timer && !this.pending && !this.paused && !S.disconnected &&
      !!this.typingRun && this.typingRun.page.blocks.length >= 120
  }

  private syncHint() {
    // A scheduled commit also pulls the current projection. Socket echoes
    // during a typing run must not turn it into one save per keystroke.
    if (this.compose || !this.queuedInput()) void this.refresh()
  }
  private rebaseConflict(was: Notebook, head: FullSnapshot, reset: ReturnType<typeof assessSecurityReset>, sent?: Commit) {
    const result = planPageRebase({
      was, head, base: S.base, versions: this.versions, changes: workspaceDelta(S.base, was),
      pending: this.pendingSpaces, create: sent?.createInSpace,
    })
    if (!result) return false
    const originalFavorites = S.base.favorites
    const { ids, plans, advanced, local } = result
    if (reset.securityReset && plans.some(p => touchesRestrictedContent(p.id, p.live, reset))) return false
    if (local) {
      if (sent?.aiWrite || this.pendingAiWrite || sent?.meeting) return false
      for (const id of local.pages) {
        const page = was.pages[id]
        if (reset.securityReset && touchesRestrictedContent(id, page, reset)) return false
        const parent = page.parent
        if (parent && !local.pages.has(parent) && (reset.revoked.has(parent) ||
            this.info.areas[parent] !== head.areas[parent] || this.info.owners[parent] !== head.owners[parent])) return false
      }
    }
    if (!plans.some(p => p.review)) {
      // An ACL-only 409 can leave the edited page at the same revision.
      // Retry only on a fresh epoch and an identical, still-writable projection.
      // Never replay a relocation, a newly restricted reference or an AI action.
      const samePage = reset.accessChanged && plans.every(({ id, previous, live, server }) =>
        head.versions.pages[id] === this.versions.pages[id] && same(previous, server) &&
        this.info.owners[id] === head.owners[id] &&
        (this.info.areas[id] === head.areas[id] ||
          (this.info.spaces.some(space => space.id === this.info.areas[id] && space.role >= 4) &&
           head.spaces.some(space => space.id === head.areas[id] && space.role >= 4))) &&
        previous.parent === live.parent && previous.db === live.db)
      if ((!advanced && !samePage) || sent?.aiWrite || this.pendingAiWrite || sent?.meeting) return false
      this.paused = false
      this.apply(head)
      if (!this.paused) this.schedule('合并改动')
      return true
    }

    // Restore unconfirmed roots only after the server baseline is installed.
    const spaces = local ? [...this.pendingSpaces].filter(([pid]) => local.pages.has(pid)) : []
    this.noteWrite(local ? [...ids, ...local.pages] : ids)
    this.saveDraft()
    this.dirty = false
    this.paused = false
    const keepChat = canRetainChat({
      head, info: this.info, access: this.access, base: S.base, versions: this.versions, activePageId: editing()?.id,
    })
    syncOwner.install(clone(head.doc))
    this.setBaseDoc(S.doc)
    // Reconcile media against the final document only. Rendering the server
    // baseline in between would cancel uploads on the local branch.
    this.apply(head, {}, true, keepChat, () => {
      if (local) {
        for (const id of local.pages) S.doc.pages[id] = clone(was.pages[id])
        for (const id of local.dbs) S.doc.dbs[id] = clone(was.dbs[id])
        for (const [id, space] of spaces) this.pendingSpaces.set(id, space)
      }
      if (!same(was.favorites, originalFavorites)) {
        const removed = new Set(originalFavorites.filter(id => !was.favorites.includes(id)))
        S.doc.favorites = [...new Set([...head.doc.favorites.filter(id => !removed.has(id)),
          ...was.favorites.filter(id => !originalFavorites.includes(id) && head.roles[id] && !head.doc.pages[id]?.trash)])]
      }
      for (const p of plans) S.doc.pages[p.id] = p.merged
      this.fullCheck = true
    })
    if (!this.session.live) return true
    for (const p of plans) if (p.review) this.queueConflict('pages', p.id, p.previous, p.live, p.server)
    if (this.dirty) this.saveDraft()
    return true
  }

  // A live notification can mean a normal remote edit or access loss. Read
  // only the server projection while an IME owns the DOM. Never send the
  // candidate, update the editor with ordinary text, or wait behind a parked
  // write acknowledgement to remove a revoked projection.
  private checkingComposition?: Promise<void>
  private checkAgain = false
  private checkCompositionAccess() {
    if (this.checkingComposition) {
      this.checkAgain = true
      return this.checkingComposition
    }
    const epoch = this.session.epoch
    const cursor = { since: S.rev, access: this.access }
    const current = () => this.session.live && this.session.epoch === epoch && this.access === cursor.access
    this.checkingComposition = this.transport.pull(cursor).then(async result => {
      if (!current() || !this.compose) return
      // A document lock can arrive as a normal delta without changing the
      // access epoch. Obtain the authoritative full projection before reset.
      const head = !result.full && this.newPageLocks(result).length
        ? await this.transport.pull({ since: 0, access: cursor.access }) : result
      if (current()) this.applyCompositionAccess(head, cursor)
    }).catch(error => {
      if (current() && !this.session.handleAuthError(error)) this.markOffline()
    }).finally(() => {
      this.checkingComposition = undefined
      const rerun = this.checkAgain
      this.checkAgain = false
      if (rerun && this.session.live && this.compose) void this.checkCompositionAccess()
    })
    return this.checkingComposition
  }

  private newPageLocks(data: Snapshot) {
    return Object.keys(data.pageLocks ?? {}).filter(id =>
      data.pageLocks?.[id] && !this.info.pageLocks?.[id] && this.info.roles[id] >= 3)
  }

  private applyCompositionAccess(head: Snapshot, started: Cursor) {
    if (!this.compose || !head.full || !this.session.live || head.rev < S.rev || head.access < this.access ||
        !this.session.acceptsSnapshot(head, started, { since: S.rev, access: this.access }, false)) return
    const reset = assessSecurityReset(head, this.info, this.access, S.base)
    if (!reset.securityReset && !this.newPageLocks(head).length) return
    // A full security reset invalidates older receipts. Reconcile still-
    // writable local work with this head rather than resending an old payload
    // containing a revoked page. Only unchanged, still-readable text can be
    // offered for manual recovery on downgrade.
    const pending = this.pending?.body
    const { rejected } = planTextRecovery(S.doc, S.base, head, this.versions, this.access, this.info,
      pending?.delta ?? {}, this.pendingAiWrite || !!pending?.aiWrite || !!pending?.meeting)
    this.pending = undefined
    this.dirty ||= !!pending
    this.apply(head)
    if (!this.session.live) return
    for (const [id, text] of rejected) this.rejectedEdits.set(id, text)
    if (!this.dirty || this.paused) return
    if (Object.keys(workspaceDelta(S.base, S.doc)).length) {
      this.pendingAiWrite ||= !!pending?.aiWrite
      this.noteWrite()
      this.fullCheck = true
      this.schedule('保留可编辑页面上的修改')
    } else {
      this.dirty = this.fullCheck = false
      this.acknowledgeDraft()
      this.status('saved')
    }
  }

  private prepareDelta(delta: Changes) {
    if (this.fullCheck) Object.assign(delta, workspaceDelta(S.base, S.doc))
    else {
      const changes: Record<string, Page> = {}
      for (const id of this.affected) if (S.doc.pages[id]) changes[id] = S.doc.pages[id]
      delta.pages = changes
    }
    return partitionSpaceCommit(delta, queuedCreations(delta, this.pendingSpaces, S.base, this.versions))
  }

  private flushOnUnload() {
    if (!this.session.live || this.public || this.paused || this.compose || S.uploads) return
    const checkpoint = config.yProtocol === 1 && !this.public
      ? { pages: S.base.pages, versions: this.versions, deferred: this.pages ? (id: string) => this.bodyPending(id) : undefined }
      : undefined
    // If a single commit is already in flight with no newer local edits, resend
    // the exact request ID with keepalive so unload cancellation cannot drop it.
    if (!this.dirty && this.pending && !this.pending.acknowledged) {
      this.transport.keepaliveCommit(this.pending.body, checkpoint)
      return
    }
    // When both an in-flight commit and newer dirty edits exist, leave the full
    // delta to the synchronous IndexedDB draft rather than racing two commits.
    if (!this.dirty || this.pending) return
    const delta: Changes = {}
    const prepared = this.prepareDelta(delta)
    if (prepared.deferred) return
    if (this.pages && Object.keys(delta.pages ?? {}).some(id => this.bodyPending(id))) return
    const sent: Changes = clone(delta)
    if (!Object.keys(sent).length && !this.nextMeeting && !this.pendingAiWrite && !prepared.createInSpace) return
    omitLocalUploads(sent, S.base)
    const data = buildCommitBody({
      cursor: { since: S.rev, access: this.access },
      delta: sent,
      currentVersions: this.versions,
      requestId: uid(),
      reason: this.reason,
      meeting: this.nextMeeting,
      aiWrite: this.pendingAiWrite,
      createInSpace: prepared.createInSpace,
    })
    if (!this.transport.keepaliveCommit(data, checkpoint)) return
    this.nextMeeting = undefined
    this.pendingAiWrite = false
    this.pending = { body: data, serial: S.editSerial, deferred: false }
    // Keep the normal dirty flag and timer. If navigation is cancelled the
    // next exchange must still obtain an acknowledgment for this same ID.
  }

  private async request(pull: boolean) {
    const retry = this.pending
    const dirty = this.dirty || !!retry
    if (this.compose || !this.session.live || this.paused || (!dirty && !pull)) return
    clearTimeout(this.timer)
    this.timer = 0
    const delta: Changes = {}
    let createInSpace: CreateInSpace | undefined
    let deferred = false
    if (dirty && !retry) {
      const prepared = this.prepareDelta(delta)
      createInSpace = prepared.createInSpace
      deferred = prepared.deferred
    }
    if (this.pages && Object.keys(delta.pages ?? {}).some(id => this.bodyPending(id))) {
      toast('等待页面正文加载后再保存')
      if (!this.awaitingBodies) {
        this.awaitingBodies = true
        void this.pages.drain().then(ok => { if (ok && this.session.live) void this.flush() })
      }
      return
    }
    const sent: Changes = retry?.body.delta || clone(delta)
    const cursor = (): Cursor => ({ since: S.rev, access: this.access })
    const started = cursor()
    const from = retry ? { since: retry.body.since, access: retry.body.access } : started
    const isCurrent = this.session.watch('sync')
    let data = retry?.body
    try {
      // Choosing the shared version can leave no local changes. Pull once
      // to acknowledge the draft without creating a spurious history entry.
      if (dirty && !retry && (Object.keys(sent).length || this.nextMeeting || this.pendingAiWrite || createInSpace || deferred)) {
        omitLocalUploads(sent, S.base)
        data = buildCommitBody({
          cursor: from, delta: sent, currentVersions: this.versions, requestId: uid(),
          reason: this.reason, meeting: this.nextMeeting, aiWrite: this.pendingAiWrite, createInSpace,
        })
        this.nextMeeting = undefined
        this.pendingAiWrite = false
        this.pending = { body: data, serial: S.editSerial, deferred }
      }
      this.dirty = (!!retry && retry.serial !== S.editSerial) || Boolean(this.pending?.deferred)
      this.affected.clear()
      this.fullCheck = this.dirty
      const result = await this.transport.exchange(from, this.pending, isCurrent,
        config.yProtocol === 1 && !this.public ? { pages: S.base.pages, versions: this.versions, deferred: this.pages ? id => this.bodyPending(id) : undefined } : undefined)
      if (!result) return
      if (isCurrent()) this.applyCompositionAccess(result, started)
      while (this.compose && isCurrent()) await new Promise(r => setTimeout(r, 45))
      if (!isCurrent() || !this.session.acceptsSnapshot(result, started, cursor(), !!data)) return
      this.apply(result, sent)
      if (!this.session.live) return
      if (this.pending?.body === data) this.pending = undefined
      const reconnected = Boolean(S.disconnected)
      this.offlineFailures = 0
      syncOwner.setOffline(false)
      if (reconnected) document.dispatchEvent(new CustomEvent('ink:reconnected'))
      if (!this.dirty && !this.paused) {
        this.acknowledgeDraft()
        this.status('saved')
      } else if (!this.paused) {
        this.queueDraft()
        this.extra = true
      }
    } catch (e: unknown) {
      if (!isCurrent() || this.session.handleAuthError(e)) return
      const failedCreate = data?.createInSpace
      if (e instanceof Issue && ([400, 403, 409, 413, 422].includes(e.status) || (e.status === 404 && !!failedCreate))) {
        this.pending = undefined
        this.pendingAiWrite ||= !!data?.aiWrite
        this.dirty = true
        this.fullCheck = true
        this.status('conflict')
        // Keep recording input while fetching the current head. Only stop
        // editing once a decision is actually on screen.
        this.saveDraft()
        let head: FullSnapshot
        try {
          head = await this.transport.readHead()
          if (isCurrent()) this.applyCompositionAccess(head, started)
          while (this.compose && isCurrent()) await new Promise(r => setTimeout(r, 45))
          if (!isCurrent() || !this.session.acceptsSnapshot(head, started, cursor(), false)) return
        } catch (headErr: unknown) {
          if (!isCurrent() || this.session.handleAuthError(headErr)) return
          this.markOffline()
          return
        }
        this.paused = true
        const was = clone(S.doc)
        const reset = assessSecurityReset(head, this.info, this.access, S.base)
        const aclChanged = !sameCacheAccess(this.access, head.access, registryFloor(head)) || reset.securityReset
        // A narrower projection still clears chat and revoked items in apply().
        // Keep the conflict choice for edits to another, still-writable page.
        const ordinary = !failedCreate && !this.pendingSpaces.size &&
          !this.public && !this.pendingAiWrite && !data?.meeting
        if (e.status === 409 && (!aclChanged || ordinary) && this.rebaseConflict(was, head, reset, data)) return
        if (failedCreate && !aclChanged) {
          // The server rejected createInSpace atomically (no private page created).
          // Drop the rejected optimistic page while preserving other unsynced drafts
          // and any text the user already typed in the failed teamspace page.
          const rejected = collectUncommittedSubtree(was, S.base, [failedCreate.page])
          const recoverable = extractRecoverableInput(was, failedCreate.page, rejected.pages)
          const hadActiveRejected = Boolean(
            (S.pageId && rejected.pages.has(S.pageId)) || (S.peekId && rejected.pages.has(S.peekId)),
          )
          for (const id of rejected.pages) {
            this.pendingSpaces.delete(id)
            this.journalIds.delete(id)
            delete S.doc.pages[id]
          }
          for (const dbId of rejected.dbs) {
            delete S.doc.dbs[dbId]
          }
          if (S.doc.home && rejected.pages.has(S.doc.home)) S.doc.home = head.doc.home
          if (S.doc.favorites.some((id) => rejected.pages.has(id))) {
            S.doc.favorites = S.doc.favorites.filter((id) => !rejected.pages.has(id))
          }
          pruneRejectedHistory(this.undoStack, rejected.pages, rejected.dbs)
          pruneRejectedHistory(this.redoStack, rejected.pages, rejected.dbs)

          const remainingBeforeApply = workspaceDelta(S.base, S.doc)
          this.dirty = Object.keys(remainingBeforeApply).length > 0
          this.fullCheck = this.dirty
          this.paused = false
          this.apply(head, {}, false)
          if (!this.session.live) return

          const remainingAfterApply = workspaceDelta(S.base, S.doc)
          if (Object.keys(remainingAfterApply).length > 0) {
            this.noteWrite()
            this.fullCheck = true
            if (!this.paused) this.schedule('保留未同步修改')
          } else if (!this.paused) {
            this.dirty = false
            this.fullCheck = false
            this.acknowledgeDraft()
            this.status('saved')
          }
          if (hadActiveRejected && ((S.pageId && !S.doc.pages[S.pageId]) || (S.peekId && !S.doc.pages[S.peekId]))) {
            S.render()
          }
          if (recoverable.hasInput) showRejectedCreateRecovery(e.message, recoverable)
          else toast(e.message)
          return
        }
        const forced = e.status === 403
        const reload = () => {
          this.acknowledgeDraft()
          this.pendingAiWrite = false
          this.dirty = false
          this.paused = false
          syncOwner.install(clone(head.doc))
          this.setBaseDoc(S.doc)
          this.apply(head, {}, true)
          this.status('saved')
          if (!failedCreate) void this.refresh()
        }
        if (forced || aclChanged) {
          const saved = capture()
          const manualOnly = this.pendingAiWrite || !!data?.meeting
          const { carry, rejected } = planTextRecovery(was, S.base, head, this.versions, this.access,
            this.info, data?.delta ?? {}, manualOnly)
          const active = S.pageId
          const queued = planQueuedSpaceDrafts(was, S.base, head, this.versions, this.pendingSpaces,
            failedCreate?.page, manualOnly)
          reload()
          if (!this.session.live) return
          for (const [id, text] of rejected) this.rejectedEdits.set(id, text)
          if (rejected.size) this.status('saved')
          if (Object.keys(carry).length || queued.spaces.size) {
            for (const [id, sid] of queued.spaces) this.pendingSpaces.set(id, sid)
            Object.assign(S.doc.pages, carry, queued.pages)
            this.noteWrite([...Object.keys(carry), ...queued.spaces.keys()])
            this.fullCheck = true
            this.schedule('恢复独立编辑')
            this.saveDraft()
            if (active && queued.spaces.has(active) && S.pageId !== active) S.navigate(S.doc.pages[active], { replace: true })
            else S.render()
            if (saved && carry[saved.id]) restore(saved)
          }
          const visible = S.peekId || S.pageId
          if (queued.text) showRejectedCreateRecovery(e.message, { text: queued.text, pages: [] })
          else if (visible && this.recoverRejectedEdit(visible)) return
          else if (rejected.size) toast('编辑权限已变化，受影响页面的修改未保存')
          else toast(e.message)
          return
        }
        const changes = workspaceDelta(S.base, was)
        this.saveDraft()
        const heading = '需要核对修改'
        let resolved = false
        const review = () => modal(
          [
            div('modal-head', h('h2', '', heading)),
            div('modal-body', e.message, '。可以先导出本次修改。重新载入会丢弃未同步的修改。'),
            div(
              'modal-foot',
              btn('download', '导出修改', () => download(new Blob([JSON.stringify(changes)]), 'astranoema-draft.json'), 'btn border'),
              btn('refresh', '重新载入', () => {
                if (!this.paused || !isCurrent() || resolved) return
                resolved = true
                closeModal()
                reload()
              }, 'btn primary'),
            ),
          ],
          {
            strict: true,
            title: heading,
            cls: 'strict',
            close: () => queueMicrotask(() => {
              if (!resolved && this.paused && isCurrent()) review()
            }),
          },
        )
        review()
        return
      }
      this.fullCheck = true
      this.dirty = dirty || this.dirty
      this.markOffline()
    }
  }
  apply(data: Snapshot, sent: Changes = {}, reset = false, keepChat = false, restoreLocal?: () => void) {
    const run = this.typingRun
    this.typingRun = undefined
    if (!this.session.live) return
    const restoreField = rememberFieldCaret()
    const saved = capture(),
      doc = S.doc,
      old = S.base,
      prevRev = S.rev
    const fresh = data.full
    const protection = assessSecurityReset(data, this.info, this.access, old)
    if (data.full && this.compose) {
      const locked = this.newPageLocks(data)
      for (const id of locked) protection.revoked.add(id)
      if (locked.length) protection.securityReset = true
    }
    const { accessChanged, revoked, restricted, securityReset } = protection
    const fullSync = fresh && (reset || securityReset)
    if (fullSync || accessChanged) this.session.invalidate()
    if (fullSync) {
      this.conflictQueue = []
      this.undoStack.length = 0
      this.redoStack.length = 0
      if (reset) this.dirty = false
      this.fullCheck = this.dirty
      this.affected.clear()
      const peek = S.peekId
      resetPageView(!!peek && (!data.roles[peek] || !data.doc.pages[peek] || !!data.doc.pages[peek].trash))
      dismiss()
      closeModal()
      S.team.resetUI?.(keepChat && !securityReset && !accessChanged)
    }
    // An edit outside this account's projection can advance the workspace
    // revision without changing any visible records. Never bless a stale tree.
    const emptyPull = !reset && !this.public && !this.dirty && !this.pending && data.rev > prevRev &&
      data.access === this.access && !Object.keys(sent).length && emptyDelta(data)
    const sidebar = emptyPull ? $('#sidebar') : null
    const oldKey = sidebar?.dataset?.structKey
    const currentSidebar = oldKey && oldKey === sidebarStructureKey()
    // A reader can gain discussion or table access with no page data change.
    const visibleRoleChange = hasVisibleRoleChange([S.pageId, S.peekId], doc, this.info, data)
    // Qualify the active editor against its old permissions before updating them.
    const id = S.pageId
    const textPage = id && !S.peekId && !this.public && !visibleRoleChange && !data.full &&
      data.access === this.access && sent.pages?.[id] && doc.pages[id] && this.canEdit(doc.pages[id]) &&
      this.info.areas[id] === data.areas?.[id] && this.info.owners[id] === data.owners?.[id] &&
      !this.info.records[id] && !this.info.aiBlocked[id] ? id : undefined
    // A clean incremental pull can reuse the mounted view. An access
    // change or a write acknowledgement must follow its own reconciliation.
    const peer = !fresh && !reset && !restoreLocal && !this.pending && !this.dirty && !this.compose &&
      !this.paused && !this.public && !visibleRoleChange && data.access === this.access && !data.duplicate &&
      !S.peekId && !Object.keys(data.doc.dbs).length && Object.keys(data.doc.pages).every(id =>
        data.roles?.[id] === this.info.roles[id] && data.owners?.[id] === this.info.owners[id] &&
        data.areas?.[id] === this.info.areas[id] && !!data.records?.[id] === !!this.info.records[id] &&
        !!data.aiBlocked?.[id] === !!this.info.aiBlocked[id] && !!data.pageLocks?.[id] === !!this.info.pageLocks?.[id])
    this.updateInfo(data)
    if (accessChanged || fullSync) this.rejectedEdits.clear()
    for (const id of this.rejectedEdits.keys()) {
      if (!this.info.roles[id] || sent.pages?.[id] || data.doc.pages[id]) this.rejectedEdits.delete(id)
    }
    if (data.full) this.pruneWorkspaces(data)
    synchronizeAssets(data, old, membershipAsOf(data))
    const { affected, touchedDbs, conflicts, removed, schemaChanged, metadataChanged } =
      mergeProjection(doc, old, data, sent, { dirty: this.dirty, reset, fullSync, revoked, restricted, textPage })
    let confirmedSpace = false
    if (reset) {
      this.pendingSpaces.clear()
    } else if (this.pendingSpaces.size) {
      for (const id of [...this.pendingSpaces.keys()]) {
        if (
          Object.hasOwn(this.info.areas, id) ||
          Object.hasOwn(this.versions.pages, id) ||
          Object.hasOwn(old.pages, id)
        ) {
          this.pendingSpaces.delete(id)
          confirmedSpace = true
        } else if (fullSync && !Object.hasOwn(doc.pages, id)) {
          this.pendingSpaces.delete(id)
        }
      }
    }
    restoreLocal?.()
    if (conflicts.length) {
      this.status('conflict')
      this.dirty = true
      this.fullCheck = true
      for (const conflict of conflicts)
        this.queueConflict(conflict.kind, conflict.id, conflict.previous, conflict.live, conflict.server)
    }

    let render = visibleRoleChange || accessChanged || removed || schemaChanged
    let nav = fresh || metadataChanged || schemaChanged || confirmedSpace
    const previews = new Map<string, Page[]>()
    for (const [id, live] of affected) {
      const next = doc.pages[id]
      if (live && this.paintText(live, next)) {
        if (live.title !== next.title) {
          nav = true
          if (next.db || (S.pageId && doc.pages[S.pageId]?.blocks.some(block => block.page === id))) render = true
        }
        let headings = false, body = false
        for (let i = 0; i < live.blocks.length; i++) {
          const block = live.blocks[i]
          if (block.html === next.blocks[i].html) continue
          block.html = next.blocks[i].html
          body = true
          if (/^h[123]$/.test(block.type)) headings = true
        }
        // A gallery shows a record's first paragraphs even when its own
        // editor is not mounted. Keep only the already projected page.
        if (body && live.db) {
          const rows = previews.get(live.db)
          if (rows) rows.push(live)
          else previews.set(live.db, [live])
        }
        live.title = next.title
        live.updated = next.updated
        doc.pages[id] = live
        // A folded heading has no DOM node. Update the model before collecting it.
        if (headings) $('[data-doc="' + id + '"]')?.dispatchEvent(new CustomEvent('ink:outline-sync', {bubbles:true}))
      } else {
        nav = true
        if (id === S.pageId || id === S.peekId || next.db) render = true
      }
    }
    if (fullSync || ((!S.pageId || !doc.pages[S.pageId]) && Object.keys(doc.pages).length)) render = true
    // Capture changes before applying server data to both snapshots. Comparing
    // the two after the merge misses schema-only updates and removed records.
    if (fullSync || [...touchedDbs].some((id) => !doc.dbs[id])) {
      for (const db of Object.values(doc.dbs || {})) if (db) invalidateDB(db)
    } else {
      for (const id of touchedDbs) invalidateDB(doc.dbs[id], doc)
    }
    // An unchanged acknowledgement leaves both the live block and its
    // detached undo record intact. Never continue through a remote edit.
    if (run && !this.typingRun && !fresh && !reset && !accessChanged && !render && !affected.size &&
        !conflicts.length && !metadataChanged && doc.pages[run.page.id] === run.page &&
        run.entry === this.undoStack.at(-1) && run.serial === S.editSerial) this.typingRun = run
    if (this.pages) {
      if (fresh) {
        const queue = this.pages
        queue.close(!securityReset && !accessChanged)
        this.completeBodies(queue)
      } else this.pages.replace(Object.keys(data.doc.pages))
    }
    if (fresh || affected.size || touchedDbs.size)
      this.searchIndex.invalidate(affected.keys(), fresh || Object.keys(data.doc.dbs || {}).length > 0)
    // A grant on another page can be revoked while this unchanged text
    // editor still owns the candidate window. Refresh the surrounding chrome
    // without replacing the editor or resetting its native selection.
    const current = S.pageId && doc.pages[S.pageId]
    const keepEditor = fullSync && !reset && !visibleRoleChange && !S.peekId && current &&
      isComposingInput(document.activeElement) && document.activeElement?.matches('.rich, .page-title') &&
      !affected.has(current.id) && !touchesRestrictedContent(current.id, current, { revoked, restricted }) &&
      this.canEdit(current) && !current.db && !current.database && !current.parent &&
      !Object.keys(current.props).length && current.blocks.every(independentTextBlock)
    if (keepEditor) S.render('nav')
    else if (render) {
      const editingPop = !fullSync && document.querySelector('#pop .cell-input')
      const incremental = peer && !removed && !schemaChanged && !metadataChanged && !conflicts.length &&
        current && !current.db && !this.bodyPending(current.id)
      // Changes limited to the properties of unopened records can reuse the
      // existing database refresh, including filters and dependent rollups.
      const properties = incremental && affected.size > 0 && [...affected].every(([id, before]) => {
        const record = doc.pages[id]
        return id !== current.id && before?.db && record?.db === before.db && doc.dbs[before.db] &&
          !record.trash && !record.template && this.role(record) > 0 &&
          same({ ...before, props: null, updated: 0 }, { ...record, props: null, updated: 0 })
      })
      const onlyDbPages =
        (editingPop || properties) &&
        !visibleRoleChange &&
        !accessChanged &&
        affected.size > 0 &&
        [...affected.keys()].every((id) => doc.pages[id]?.db) &&
        !affected.has(S.pageId || '') &&
        !affected.has(S.peekId || '')
      if (onlyDbPages) {
        const dbIds = new Set([...affected.keys()].map((id) => doc.pages[id]?.db).filter(Boolean))
        for (const dbId of dbIds) S.render('db:' + dbId)
      } else {
        const keepPosition = !fullSync && !accessChanged && !visibleRoleChange &&
          (affected.has(S.pageId || '') || affected.has(S.peekId || ''))
        const prior = incremental && !current.database && affected.size === 1 ? affected.get(current.id) : undefined
        S.render(keepPosition ? 'peer' : true, undefined, prior)
      }
    } else if (nav) {
      renderSidebar()
      renderBar()
    } else if (currentSidebar && sidebar.dataset.structKey === oldKey) {
      // Home, favorites or workspace name changes already took the nav path.
      sidebar.dataset.structKey = sidebarStructureKey()
    }
    if (!render) for (const [db, rows] of previews) S.render({ type: 'db', kind: 'peer-body', db, rows })
    if (!keepEditor && (affected.size || render)) {
      restore(saved)
      if (!fullSync && !visibleRoleChange) restoreField?.()
    }
    if (affected.size || render || accessChanged) S.team.refreshPlanAccess?.()
    if (affected.size || render || nav || accessChanged) document.dispatchEvent(new CustomEvent('ink:pages-changed'))
    if (this.online.length && (render || nav || affected.size)) S.team.paint?.()
    // Discussion events missed while disconnected do not advance document
    // revisions. Refresh after applying current access, even for an empty delta.
    const reconnected = this.resumeSocial || S.disconnected
    this.resumeSocial = false
    if (data.full) {
      S.team.updated?.(reconnected || accessChanged)
      void this.cache?.recoverable(this.access, S.rev, registryFloor(this.info))
    } else if (reconnected) S.team.socialEvent?.()
    if (fresh || data.rev !== prevRev) this.scheduleCacheWrite(fresh, fullSync)
  }
  private queueConflict(k: (typeof kinds)[number], id: string, previous: SyncItem, live: SyncItem, server: SyncItem) {
    const values = conflictChoices(k, previous, live, server)
    this.conflictQueue.push({ k, id, values })
    if (this.conflictQueue.length === 1) this.resolveConflict()
  }
  private resolveConflict() {
    this.typingRun = undefined
    const plan = this.conflictQueue[0]
    if (!plan || !this.session.live) return
    const { k, id, values: { local, remote, both, cells, localProtected } } = plan
    this.paused = true
    this.dirty = true
    this.status('conflict')
    const choose = (next: SyncItem) => {
      if (!this.paused || !this.session.live || this.conflictQueue[0] !== plan) return
      this.conflictQueue.shift()
      S.doc[k][id] = clone(next)
      this.fullCheck = true
      this.noteWrite()
      this.paused = !!this.conflictQueue.length
      closeModal()
      this.saveDraft()
      if (this.paused) this.resolveConflict()
      else this.schedule('合并改动')
      S.render()
    }
    let note = '请对比两个版本，选择要保留的内容。你可以先下载草稿。'
    if (cells?.length) note = '有 ' + cells.length + ' 个单元格被同时编辑。其他单元格的改动已合并。'
    else if (both) note = '两边都改了同一段。保留两边会把你的版本放在共享段落及其子项后面。'
    if (localProtected) {
      note = '共享版本含有受保护的引用，无法直接覆盖。'
      if (both && cells?.length) note += '保留两边会保留共享单元格和引用，并把你的文字另起一行放在同一格内。'
      else if (both) note += '保留两边会保留共享段落和引用，并把你的文字放到后面。'
      else note += '请先备份草稿，再采用共享版本。'
    }
    const preview = (p: SyncItem) => {
      const blocks = p.blocks
      if (!cells?.length || !Array.isArray(blocks)) return readableDraft(p)
      const conflicts = cells.map(({ block, row, column }) => {
        const value = blocks[block]?.cells?.[row]?.[column] || ''
        return '区块 ' + (block + 1) + ' · 第 ' + (row + 1) + ' 行第 ' + (column + 1) + ' 列\n' + (plain(value) || '（空白）')
      })
      return conflicts.join('\n\n')
    }
    const heading = '同一处内容有其他修改'
    modal(
      [
        div('modal-head', h('h2', '', heading)),
        div(
          'modal-body',
          div('bl-note', note),
          div(
            'bl-compare',
            ...[local, remote].map((p, i) =>
              div('bl-conflict', i ? '共享版本' : '我的版本', div('bl-quote', preview(p))),
            ),
          ),
        ),
        div(
          'modal-foot',
          btn('download', '备份草稿', () => download(new Blob([readableDraft(local)]), 'astranoema-draft.txt'), 'btn border'),
          both && btn(null, '保留两边内容', () => choose(both), localProtected ? 'btn primary' : 'btn border'),
          btn(null, '采用共享版本', () => choose(remote), localProtected && !both ? 'btn primary' : 'btn border'),
          !localProtected && btn(null, '采用我的版本', () => choose(local), 'btn primary'),
        ),
      ],
      {
        title: heading,
        strict: true,
        cls: 'strict bl-merge',
        width: 760,
        // Closing or replacing a dialog is never a choice of the remote version.
        close: () => queueMicrotask(() => {
          if (this.paused && this.session.live && this.conflictQueue[0] === plan) this.resolveConflict()
        }),
      },
    )
  }
  private paintText(live: Page, next: Page) {
    const stripped = (p: Page) => ({
      ...p,
      title: '',
      updated: 0,
      blocks: p.blocks.map((b) => ({ ...b, html: '' })),
    })
    if (!same(stripped(live), stripped(next))) return false
    const area = $('[data-doc="' + live.id + '"]')
    if (!area) return true
    const body = area.querySelector<HTMLElement & {foldedBlocks?: Set<string>}>('.blocks')
    const starter = body?.nextElementSibling instanceof HTMLElement && body.nextElementSibling.classList.contains('starter')
      ? body.nextElementSibling : null
    const blank = isBlankStarterPage(next) && this.canEdit(next)
    if (blank && !starter) return false
    for (let i = 0; i < live.blocks.length; i++) {
      const b = next.blocks[i]
      if (live.blocks[i].html === b.html) continue
      if (body?.foldedBlocks?.has(b.id)) continue
      const el = $('[data-bid="' + b.id + '"] .rich', area)
      if (!el) return false
      fillRich(el, b.html)
    }
    if (starter) starter.hidden = !blank
    const h = $('.page-title', area)
    if (h && live.title !== next.title) h.textContent = next.title
    return true
  }
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = 0
    if (this.busy) await this.busy
    if (this.dirty && !this.paused && !this.compose && this.session.live) {
      await this.run(false)
      if (!this.awaitingBodies && (this.dirty || this.busy) && !this.paused && !S.disconnected && this.session.live)
        return this.flush()
    }
  }
  async refresh() {
    if (!this.session.live) return
    if (this.compose) return this.checkCompositionAccess()
    if (this.busy) {
      this.extra = true
      return this.busy
    }
    return this.run(true)
  }
  private async run(pull: boolean) {
    if (!this.session.live) return
    if (this.busy) return this.busy
    this.busy = this.request(pull)
    try {
      await this.busy
    } finally {
      this.busy = undefined
      if (this.extra && !this.paused && this.session.live) {
        this.extra = false
        queueMicrotask(() => this.syncHint())
      }
    }
  }
  async connected() {
    await this.refresh()
    return this.session.live && !S.disconnected
  }
  signal() {
    if (this.focusTimer || !this.session.live) return
    this.focusTimer = window.setTimeout(() => {
      this.focusTimer = 0
      if (!this.session.live || !this.info?.user?.id) return
      const c = capture(),
        sel = getSelection()
      const msg: PresenceSignal = {
        user: this.info.user.id,
        page: S.team.ai?.inChatPage?.() ? '' : editing()?.id || '',
      }
      const active = document.activeElement as HTMLElement | null
      if (
        document.hasFocus() && c && c.id === msg.page && active?.isContentEditable &&
        sel?.focusNode && active.contains(sel.anchorNode) && active.contains(sel.focusNode)
      ) {
        msg.block = c.block || '_title'
        msg.start = c.index
        msg.end = sel.isCollapsed ? c.index : pointOffset(active, sel.focusNode, sel.focusOffset)
      }
      const row = active?.closest<HTMLElement>('.db-row[data-row]')?.dataset.row ||
        (active?.closest('#pop .cell-input') ? S.cell?.p : undefined)
      if (row) msg.row = row
      this.transport.sendPresence(this.socket, msg)
    }, 65)
  }
  connect() {
    if (!this.session.live) return
    const previous = this.socket
    const isCurrent = this.session.watch('socket')
    this.socket = this.transport.connectLive({
      isCurrent,
      onOpen: () => {
        if (previous) this.resumeSocial = true
        this.signal()
        void this.refresh()
      },
      onPacket: (packet) => {
        if (packet.events.includes('sync')) this.syncHint()
        if (packet.events.includes('portraits') && !this.public) {
          void this.currentIdentity('portraits')
            .then((me) => {
              if (!me || !isCurrent()) return
              const { user, people } = me
              const changed = this.info.user.portrait !== user.portrait
              this.info.user = user
              if (!same(this.info.people, people)) this.invalidatePeople()
              this.info.people = people
              this.searchIndex.invalidate()
              if (changed) S.render('nav')
              S.team.paint?.()
              S.team.socialEvent?.()
            })
            .catch(() => {})
        }
        if (packet.events.includes('discussion') || packet.events.includes('ping')) S.team.socialEvent?.()
        if (
          packet.presence && packet.page && packet.page === editing()?.id &&
          this.info.roles[packet.page] && !S.team.ai?.inChatPage?.()
        ) {
          const busy = this.online.some((peer) => peer.id !== this.info.user.id)
          this.online = packet.presence
          if (busy !== this.online.some((peer) => peer.id !== this.info.user.id))
            document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event('bl:presence'))
          S.team.paint?.()
        }
      },
      onClose: denied => {
        this.online = []
        document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event('bl:presence'))
        S.team.paint?.()
        // A permission refusal requires a fresh authorized projection. A
        // socket that is still denied must not spin on the network timer.
        const epoch = this.access
        void this.refresh().then(() => {
          if (denied && isCurrent() && this.access !== epoch && !S.disconnected) this.connect()
        })
      },
      onReconnect: () => this.connect(),
    }, this.public || !this.info ? undefined : {
      user: this.info.user.id, workspace: this.info.workspace?.id ?? '', access: this.access,
    })
    previous?.close?.()
  }
}
