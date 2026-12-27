import * as Y from 'yjs'
import { WorkspaceSearch } from './search'
import {
  accessKeys as syncInfoFields, decodeSnapshot, identity, mergeAccess,
  type Changes, type Commit, type Cursor, type FullSnapshot, type Identity,
} from './sync-contract'
import { softUndo } from './changes'
import { S, editing, continuedInput, historySelection, resetPageView } from '../public/state.js'
import { NotebookStore, workspaceDelta, mergeChanges } from '../public/storage.js'
import { validateDoc, clone, same, uid, types, invalidateDB, blockSubtreeEnd } from '../public/model.js'
import { applyUploads } from '../public/uploads.js'
import { plain, offsetOf, caret, fillRich } from '../public/rich.js'
import { $, toast, fail, dismiss, modal, modalHead, closeModal, div, h, btn, download, isModal, confirmAction, isComposingInput } from '../public/ui.js'
import { renderSidebar, renderBar, sidebarStructureKey } from '../public/navigation.js'
import {
  send,
  expire,
  config,
  base,
  isPublicPath,
  workspaceBase,
  Issue,
  type State,
  type Data,
  type Snapshot,
  type Version,
  type Page,
  type Block,
} from './net'
import { TeamCache, restoreSnapshot } from './team-cache'
import { draftOf, planDraft, type Recovery } from './recovery'

function shallowDoc(doc: Data) {
  return {
    schema: doc.schema || 1,
    name: doc.name,
    home: doc.home ?? null,
    favorites: [...(doc.favorites || [])],
    pages: { ...(doc.pages || {}) },
    dbs: { ...(doc.dbs || {}) },
  }
}

const kinds = ['pages', 'dbs'] as const
const deltaFields = new Set<string>(['doc', 'versions', 'full', 'rev', 'access', ...syncInfoFields])
type TypingMarks = { before: Data; after: Data; session?: number }
type Pack = { a: Data; b: Data; host?: string; group: string; time: number; ids?: string[]; marks?: TypingMarks }

// Keep a bounded undo entry for changes that explicitly declare their entire
// write set. A partial list of IDs never implies a workspace reorder.
function selectedPages(doc: Data, ids: string[]) {
  const pages: Data = {}
  for (const id of ids) if (doc.pages[id]) pages[id] = doc.pages[id]
  return { pages, dbs: {} }
}
function pagePatch(before: Data, after: Data) {
  const delta = inverse(before, after)
  delete delta.page_order
  return delta
}
type Caret = { id: string; block: string; index: number; before: string }
function capture(): Caret | undefined {
  const el = document.activeElement as HTMLElement
  const id = el?.closest<HTMLElement>('[data-doc]')?.dataset.doc
  if (!id || !el.matches('.rich,.page-title')) return
  return {
    id,
    block: el.closest<HTMLElement>('[data-bid]')?.dataset.bid || '',
    index: offsetOf(el),
    before: el.textContent || '',
  }
}
function minimalDiff(a: string, b: string) {
  let l = 0,
    r = 0
  while (l < a.length && a[l] === b[l]) l++
  while (r < a.length - l && r < b.length - l && a[a.length - r - 1] === b[b.length - r - 1]) r++
  if (l && /[\ud800-\udbff]/.test(a[l - 1])) l--
  if (r && /[\udc00-\udfff]/.test(a[a.length - r])) r--
  return { l, r }
}
// A prefix and a suffix can arrive in the same update. Prefer a unique
// unchanged context around the caret over replacing the whole middle.
function nearbyOffset(before: string, after: string, pos: number) {
  const start = Math.max(0, pos - 10)
  const context = before.slice(start, pos + 10)
  if (!context || before.indexOf(context) !== start || before.lastIndexOf(context) !== start) return
  const index = after.indexOf(context)
  if (index >= 0 && index === after.lastIndexOf(context)) return index + pos - start
}
function restore(c?: Caret) {
  if (!c) return
  const el = $(
    '[data-doc="' + c.id + '"] ' + (c.block ? '[data-bid="' + c.block + '"] .rich' : '.page-title'),
  )
  if (!el) return
  const after = el.textContent || ''
  if (c.before === after && document.activeElement === el && offsetOf(el) === c.index) return
  const anchored = nearbyOffset(c.before, after, c.index)
  if (anchored !== undefined) return caret(el, anchored)
  const doc = new Y.Doc(),
    t = doc.getText('body')
  t.insert(0, c.before)
  const rel = Y.createRelativePositionFromTypeIndex(t, c.index, -1)
  const { l, r } = minimalDiff(c.before, after)
  t.delete(l, c.before.length - l - r)
  t.insert(l, after.slice(l, after.length - r))
  const next = Y.createAbsolutePositionFromRelativePosition(rel, doc)?.index ?? c.index
  doc.destroy()
  caret(el, next)
}
// History positions refer to the text captured when the user typed. Move
// both endpoints past independent edits without changing the saved marks.
function rebaseMark(mark: Data, original: Data, live: Data) {
  const field = (doc: Data) => {
    const page = doc.pages[mark.page]
    return mark.bid ? page?.blocks.find((b: Block) => b.id === mark.bid)?.html : page?.title
  }
  const a = field(original), b = field(live)
  if (a === b || typeof a !== 'string' || typeof b !== 'string') return mark
  const before = mark.bid ? plain(a) : a
  const after = mark.bid ? plain(b) : b
  const { l, r } = minimalDiff(before, after)
  const shift = (pos: number) => {
    const anchored = nearbyOffset(before, after, pos)
    if (anchored !== undefined) return anchored
    return pos < l ? pos : pos >= before.length - r ? pos + after.length - before.length : l
  }
  return { ...mark, anchor: shift(mark.anchor), focus: shift(mark.focus) }
}
function readableDraft(doc: Data) {
  if (!doc?.blocks) return JSON.stringify(doc, null, 2)
  return [
    doc.title,
    ...doc.blocks.map((b: Block) =>
      b.html ? plain(b.html) : b.caption || b.media?.name || '[' + b.type + ']',
    ),
    Object.keys(doc.props || {}).length ? JSON.stringify(doc.props, null, 2) : '',
  ].join('\n')
}
function patch(obj: Data, delta: Data) {
  for (const [k, v] of Object.entries(delta)) {
    if (k === 'pages' || k === 'dbs') {
      for (const [id, d] of Object.entries(v)) {
        if (d === null) delete obj[k][id]
        else obj[k][id] = clone(d)
      }
    } else if (k === 'page_order') {
      obj.pages = Object.fromEntries(
        [...new Set([...v, ...Object.keys(obj.pages)])]
          .filter((id) => Object.hasOwn(obj.pages, id))
          .map((id) => [id, obj.pages[id]]),
      )
    } else obj[k] = clone(v)
  }
}
function inverse(old: Data, next: Data) {
  const delta = workspaceDelta(old, next)
  return clone(delta)
}
function copyRecord(old: Data, next: Data) {
  for (const k in old) if (!(k in next)) delete old[k]
  Object.assign(old, next)
}
// Undo uses only the local edit, and refuses to overwrite a changed region.
function rebaseText(from: string, to: string, current: string) {
  const { l, r } = minimalDiff(from, to)
  const removed = from.slice(l, from.length - r),
    added = to.slice(l, to.length - r)
  const right = from.slice(from.length - r, from.length - r + 10),
    left = from.slice(Math.max(0, l - 10), l)
  const match = left + removed + right,
    offset = current.indexOf(match)
  if (!match || offset < 0 || current.lastIndexOf(match) !== offset) return
  return current.slice(0, offset) + left + added + right + current.slice(offset + match.length)
}
function reconcile(from: Data, to: Data, cur: Data, throwOnConflict = true, unresolved?: Set<string>): Data {
  const result = mergeChanges(from, to, cur)
  if (result.conflicts.length) {
    for (const path of result.conflicts) {
      const keys = path.split('.')
      const field = keys.pop()
      const at = (o: Data) =>
        keys.reduce(
          (v: any, k: string) =>
            k === 'items' && Array.isArray(v) ? Object.fromEntries(v.map((b) => [b.id, b])) : v?.[k],
          o,
        )
      if (field === 'html' || field === 'title') {
        const values = [from, to, cur].map(at).map((x) => x?.[field])
        if (values.every((s) => typeof s === 'string')) {
          const replacement = rebaseText(values[0], values[1], values[2])
          if (replacement !== undefined) {
            at(result.doc)[field] = replacement
            continue
          }
        }
      }
      if (throwOnConflict) throw Error('其他人也改动了这里，已保留共享内容。')
      unresolved?.add(path)
    }
  }
  return result.doc
}

type ConflictChoices = { local: Data; remote: Data; both?: Data }

function conflictChoices(k: string, previous: Data, live: Data, server: Data): ConflictChoices {
  const whole = { local: live, remote: server }
  if (k !== 'pages' || live.database || server.database) return whole
  const base = { item: previous }, mine = { item: live }, theirs = { item: server }
  const unresolved = new Set<string>()
  const local = reconcile(base, mine, theirs, false, unresolved).item
  if (!unresolved.size) return { local, remote: local }

  // Duplicate only unresolved rich text. References, attachment ownership and
  // competing structural edits require an explicit choice between versions.
  if (Array.isArray(local.blocks) && Array.isArray(server.blocks)) {
    const peer = new Map<string, Block>(server.blocks.map((b: Block) => [b.id, b]))
    const ids = new Set(local.blocks.map((b: Block) => b.id))
    const remote = { ...local, blocks: [...local.blocks] }
    const both = { ...local, blocks: [...local.blocks] }
    const rich = ['text', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'quote', 'callout', 'code']
    // Walking backwards puts child copies inside the original subtree before
    // inserting the parent's sibling. Existing comments keep their shared ID.
    for (let i = local.blocks.length - 1; i >= 0; i--) {
      const b: Block = local.blocks[i], shared = peer.get(b.id)
      const path = 'item.blocks.items.' + b.id + '.html'
      if (!unresolved.has(path) || shared?.type !== b.type || !rich.includes(b.type) ||
          b.db || b.page || b.media || b.linked || b.views || b.cells ||
          typeof b.html !== 'string' || typeof shared.html !== 'string') continue
      unresolved.delete(path)
      remote.blocks[i] = both.blocks[i] = { ...b, html: shared.html }
      let id = uid()
      while (ids.has(id)) id = uid()
      ids.add(id)
      both.blocks.splice(blockSubtreeEnd(both.blocks, i), 0, { ...b, id })
    }
    if (!unresolved.size) return { local, remote, both }
  }
  return whole
}

export class Sync {
  readonly searchIndex = new WorkspaceSearch()
  info!: State
  access = 0
  versions: Version = { pages: {}, dbs: {} }
  socket?: WebSocket
  ended = false
  online: Data[] = []
  private undoStack: Pack[] = []
  private redoStack: Pack[] = []
  nextMeeting?: string
  private dirty = false
  private pending?: { body: Commit; serial: number; acknowledged?: boolean }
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

  private noteWrite(ids?: string[]) {
    this.searchIndex.invalidate(ids)
    if (!ids) this.journalAll = true
    else for (const id of ids) this.journalIds.add(id)
  }

  private queueDraft() {
    if (!this.cache?.valid() || this.draftTimer || this.ended) return
    this.draftTimer = window.setTimeout(() => this.saveDraft(), 70)
  }

  private saveDraft() {
    clearTimeout(this.draftTimer)
    this.draftTimer = 0
    if (!this.cache?.valid() || this.ended || this.public || (!this.pending && !this.dirty)) return
    // Include the unacknowledged request too. The network may fail after
    // the server has already committed it. Recovery checks for that case.
    const sent = this.pending?.body
    const full = this.journalAll || !this.journalIds.size
    const ids = [...this.journalIds]
    const delta = full
      ? workspaceDelta(S.base, S.doc)
      : pagePatch(selectedPages(S.base, ids), selectedPages(S.doc, ids))
    if (S.uploads) return
    const edit = Object.keys(delta).length
      ? draftOf(delta, S.base, this.versions, S.rev, this.access, this.pendingAiWrite || !!sent?.aiWrite)
      : null
    this.hasDraft = !!edit
    const journal = edit && this.paused ? { ...edit, needsReview: true } : edit
    void this.cache.journalWrite(journal).then(ok => {
      if (!ok && this.hasDraft && S.disconnected && !this.draftWarning && !this.ended) {
        this.draftWarning = true
        toast('此设备无法保存离线草稿，请保留当前标签页', null, null, 8000)
      }
    })
  }

  private acknowledgeDraft() {
    clearTimeout(this.draftTimer)
    this.draftTimer = 0
    if (this.hasDraft) void this.cache?.journalWrite(null)
    if (this.recovered) void this.cache?.journalWrite(null, this.recovered)
    this.hasDraft = false
    this.journalAll = false
    this.journalIds.clear()
    this.recovered = undefined
  }

  async checkDrafts() {
    const cache = this.cache
    if (!cache?.valid() || this.public || this.ended) return
    const drafts = await cache.recoverable(this.access, S.rev)
    for (const edit of drafts) {
      if (!cache.valid() || this.ended || this.dirty || this.pending || this.paused || isModal()) return
      const plan = () => planDraft(edit, S.doc, this.versions, this.info, S.rev, this.access)
      let candidate
      try { candidate = plan() } catch { continue }
      if (candidate.status === 'current' || candidate.status === 'discard') {
        void cache.journalWrite(null, edit)
        continue
      }
      const resume = async () => {
        if (!cache.valid() || this.ended || this.paused) return
        await this.refresh()
        if (!cache.valid() || this.ended || this.paused || !dialog.isConnected || $('#dialog .modal') !== dialog) return
        if (this.dirty || this.pending || S.disconnected) return toast('请在同步完成后重试')
        const next = plan()
        if (next.status !== 'ready') {
          closeModal()
          void this.checkDrafts()
          return
        }
        // Validate a detached candidate before mutating live data.
        const check = shallowDoc(S.doc)
        patch(check, next.delta!)
        try { validateDoc(check) } catch { return toast('草稿无法直接恢复，请先下载备份') }
        closeModal()
        this.recovered = edit
        this.change('恢复本机草稿', () => patch(S.doc, next.delta!), true)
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
            if (!cache.valid() || this.ended) return
            const current = plan()
            if (current.delta) download(new Blob([JSON.stringify(current.delta, null, 2)]), 'boundless-draft.json')
          }, 'btn border'),
          btn(null, '稍后', closeModal, 'btn border'),
          ready ? btn(null, '恢复修改', () => void resume().catch(fail), 'btn primary') : null),
      ], { width: 510, title: '发现未同步的修改', focus: false })
      return
    }
  }

  private setBaseDoc(doc: Data) {
    const large = Object.keys(doc?.pages || {}).length > 400
    this.baseShallow = large
    S.base = large ? shallowDoc(doc) : clone(doc)
  }
  private materializeBase() {
    if (this.baseShallow && S.base) {
      S.base = clone(S.base)
      this.baseShallow = false
    }
  }
  private scheduleCacheWrite(full = false, urgent = false) {
    this.cache?.schedule(() => this.ended || !S.base || this.public ? null : {
      rev: S.rev, access: this.access, doc: S.base, versions: this.versions, info: this.info,
    }, full, urgent)
  }
  saveCacheMeta() {
    this.scheduleCacheWrite()
  }
  private status(value: string) {
    S.status = value
    document.dispatchEvent(new CustomEvent('ink:status'))
  }
  get admin() {
    return ['owner', 'admin'].includes(this.info.user.kind)
  }
  get public() {
    return this.info.public
  }
  canNew(parent?: Page) {
    const ok = parent ? !this.public && this.canEdit(parent) : this.info.canCreate
    if (!ok) toast('当前权限无法在这里创建页面')
    return ok
  }
  role(p?: Page) {
    if (!p || this.ended || S.team !== this || !Object.hasOwn(S.doc.pages, p.id)) return 0
    // A revoked item is removed from both the roles and version maps. Only
    // a live local addition with no confirmed baseline can inherit ownership.
    return this.info.roles[p.id] ?? (this.public || Object.hasOwn(this.versions.pages, p.id) ||
      Object.hasOwn(S.base.pages, p.id) ? 0 : 5)
  }
  canEdit(p: Page) {
    return this.role(p) >= (p.db || this.info.records[p.id] ? 3 : 4) && !p.locked
  }
  private profileRequest = { portraits: 0, workspace: 0 }
  async currentIdentity(kind: 'portraits' | 'workspace') {
    const stamp = ++this.profileRequest[kind], before = this.info
    const me = identity(await send<unknown>('me'))
    if (this.ended || S.team !== this || before !== this.info || stamp !== this.profileRequest[kind]) return
    if (me.user.id !== before.user.id || me.public !== before.public ||
        me.workspace?.id !== before.workspace?.id) {
      expire('当前账号或工作区已切换', false)
      return
    }
    return me
  }
  private async readHead() {
    const head = decodeSnapshot(await send<unknown>('sync'))
    validateDoc(head.doc)
    if (this.info && (head.rev < S.rev || head.access < this.access)) throw Error('已忽略较早的工作区版本')
    return head
  }
  private async pull(cursor: Cursor) {
    const snap = decodeSnapshot(await send<unknown>('sync', cursor), cursor)
    validateDoc(snap.doc)
    return snap
  }
  private async commit(body: Commit) {
    const snap = decodeSnapshot(await send<unknown>('commit', body), body, true)
    validateDoc(snap.doc)
    return snap
  }
  async initialize() {
    types.person = ['人员', 'Person', 'smile']
    S.store = new NotebookStore()
    S.store.private = true
    S.store.tab = uid()
    S.store.config = config
    const actor = !isPublicPath && !config.public && config.actor?.id
    if (actor) this.cache = new TeamCache(base, actor)
    const fenced = this.cache?.valid()
    let sync: Promise<[Snapshot, Identity]> | undefined
    const cached = await this.cache?.load(({rev, access}) => {
      sync = Promise.all([this.pull({ since: rev, access }), send<unknown>('me').then(identity)])
      // A corrupt local entry will abandon this speculative response.
      void sync.catch(() => {})
    })
    let head: FullSnapshot | undefined
    let restored = false
    if (cached && sync) {
      try {
        const [response, me] = await sync
        if (me.user.id !== actor || me.public || (me.workspace?.id ?? '') !== workspaceBase.slice(3))
          throw Error('工作区账号已改变')
        if (response.full) head = response
        else {
          const hydrated = decodeSnapshot(restoreSnapshot(cached, response, me))
          validateDoc(hydrated.doc)
          head = hydrated
          restored = true
        }
      } catch (error) {
        // Never publish a cache entry without a fresh server identity.
        if (error instanceof Issue) throw error
      }
    }
    head ??= await this.readHead()
    if (this.ended || S.team !== this) return
    if ((config.actor?.id && head.user.id !== config.actor.id) || head.public !== isPublicPath ||
        (head.workspace && head.workspace.id !== workspaceBase.slice(3)) ||
        (fenced && !this.cache?.valid())) throw Error('工作区账号已改变')
    S.doc = head.doc
    this.updateInfo(head)
    this.setBaseDoc(S.doc)
    this.cache?.beginJournal(S.store.tab)
    void this.cache?.prune(head.workspaces)
    if (!restored || head.rev !== cached?.rev)
      this.scheduleCacheWrite(!restored, !!cached && !restored)
    this.status('saved')
    document.body.classList.add('bl-team')
    if (this.public) document.body.classList.add('bl-anon')
    if (!this.info.canCreate) document.body.classList.add('bl-limited')
    window.boundlessName = (id) => this.info.people.find((p) => p.id === id)?.name || '成员'
    window.addEventListener('bl:end', () => {
      this.ended = true
      this.socket?.close()
    })
    window.addEventListener('beforeunload', (e) => {
      if (this.dirty || this.pending || S.uploads) {
        this.saveDraft()
        e.preventDefault()
        e.returnValue = ''
      }
    })
    window.addEventListener('pagehide', () => {
      this.saveDraft()
      if (this.dirty) void this.flush()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.saveDraft()
        void this.flush()
      }
      else void this.refresh()
    })
    window.addEventListener('online', () => void this.refresh())
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload()
    })
    window.addEventListener('ink:composition-finished', () => {
      setTimeout(() => this.refresh(), 50)
    })
    for (const ev of ['selectionchange', 'focusin', 'focusout', 'input'])
      document.addEventListener(ev, () => this.signal())
    for (const ev of ['focus', 'blur']) window.addEventListener(ev, () => this.signal())
  }
  updateInfo(data: Snapshot) {
    S.rev = data.rev
    if (data.full) {
      this.access = data.access
      this.versions = data.versions
      this.info = { ...data }
      for (const k of ['doc', 'versions']) delete (this.info as Data)[k]
      config.upload = data.upload
    } else {
      for (const k of kinds) Object.assign(this.versions[k], data.versions[k])
      mergeAccess(this.info, data)
    }
  }
  change(
    label: string,
    fn: () => void,
    refresh: any,
    p?: Page,
    group = '',
    scope: 'page' | 'workspace' | { create: string } = 'workspace',
    marks?: TypingMarks,
  ) {
    if (!S.doc || this.ended || S.team !== this || this.paused) return
    if (p && S.doc.pages[p.id] !== p) return
    if (
      p &&
      this.role(p) < (p.db || this.info.records[p.id] ? 3 : 4) &&
      !(this.role(p) === 3 && p.blocks.some((b) => b.type === 'database'))
    ) {
      toast('当前页面没有编辑权限')
      return
    }
    // Only page-scoped typing and plain cell edits have a one-record write set.
    // A grouped database rename also changes the database and possibly its source page.
    const cellOnly =
      !!p &&
      refresh?.type === 'db' &&
      refresh.kind === 'cell' &&
      refresh.delta === true &&
      refresh.rows?.length === 1 &&
      refresh.rows[0] === p &&
      p.db === refresh.db &&
      S.doc.dbs[p.db]?.columns.some((c: Data) => c.id === refresh.colId && c.type !== 'relation')
    const single = !!((scope === 'page' || cellOnly) && p && !p.database && p === S.doc.pages[p.id])
    const create = typeof scope === 'object' && scope?.create && !S.doc.pages[scope.create]
      && (!p || (!p.database && p === S.doc.pages[p.id])) ? scope.create : ''
    const ids = single ? [p!.id] : create ? (p ? [p.id, create] : [create]) : undefined
    const host = S.peekId || S.pageId
    const before = clone(ids ? selectedPages(S.doc, ids) : S.doc)
    if (ids) {
      if (p && this.baseShallow && S.base?.pages?.[p.id] === p) S.base.pages[p.id] = before.pages[p.id]
    } else {
      this.materializeBase()
    }
    try {
      fn()
    } catch (err) {
      if (ids) {
        if (p) copyRecord(p, clone(before.pages[p.id]))
        if (create) delete S.doc.pages[create]
      } else S.doc = before
      S.render()
      fail(err)
      return
    }
    if (p && S.doc.pages[p.id] === p) p.updated = Date.now()
    const after = ids ? selectedPages(S.doc, ids) : S.doc
    const diff = ids ? pagePatch : inverse
    const a = diff(after, before),
      b = diff(before, after)
    if (Object.keys(b).length) {
      const at = Date.now(),
        last = this.undoStack.at(-1)
      if (kinds.some((k) => Object.values(b[k] || {}).some((v) => v === null))) {
        // Permanent purges are intentionally irreversible, including via a stale undo stack.
        this.undoStack = []
      } else if (
        group &&
        last?.group === group &&
        last.host === host &&
        continuedInput(last.marks, marks, at - last.time < 900) &&
        same(last.ids, ids) &&
        // A sync or merged acknowledgement can change data between keystrokes.
        // Join only contiguous snapshots of the complete write set, including databases.
        same(last.b, a)
      ) {
        last.b = b
        last.time = at
        if (last.marks && marks) last.marks = { ...marks, before: last.marks.before }
      } else this.undoStack.push({ a, b, host, group, time: at, ids, marks })
      if (this.undoStack.length > 70) this.undoStack.shift()
      this.redoStack = []
      if (ids) {
        for (const id of ids) this.affected.add(id)
      } else this.fullCheck = true
      this.noteWrite(ids)
      this.schedule(label)
    }
    if (refresh) S.render(refresh)
  }
  uploaded(id: string, result: Data) {
    for (const stack of [this.undoStack, this.redoStack])
      for (const entry of stack)
        for (const data of [entry.a, entry.b]) {
          if (data.pages)
            applyUploads(
              { pages: Object.fromEntries(Object.entries(data.pages).filter((x) => x[1])) },
              new Map([[id, result]]),
            )
        }
    this.fullCheck = true
    this.noteWrite()
    this.schedule('上传附件')
  }
  canUndo(redo: boolean) {
    return !!(redo ? this.redoStack : this.undoStack).length
  }
  // A locked projection can contain a linked table whose records are writable.
  // History must stay on its originating host and target only that live table.
  canReplayRecords(host: Page, redo: boolean) {
    const entry = (redo ? this.redoStack : this.undoStack).at(-1)
    if (!entry || entry.host !== host.id || S.doc.pages[host.id] !== host || !this.role(host) ||
        host.trash || host.locked && this.role(host) >= 4) return false
    const {a, b} = entry
    if ([...Object.keys(a), ...Object.keys(b)].some(k => !['pages', 'dbs', 'page_order'].includes(k))) return false
    const rows = new Set([...Object.keys(a.pages || {}), ...Object.keys(b.pages || {})])
    const sources = new Set([...Object.keys(a.dbs || {}), ...Object.keys(b.dbs || {})])
    for (const id of rows) {
      const record = S.doc.pages[id], prev = a.pages?.[id], next = b.pages?.[id]
      const db = prev?.db || next?.db
      if (!db || prev && prev.db !== db || next && next.db !== db || id === host.id) return false
      if (record ? record.db !== db || !this.canEdit(record) : !redo || prev || this.versions.pages[id]) return false
      if (this.info.roles[id] === 0 || (this.versions.pages[id] && this.info.roles[id] == null)) return false
      for (const col of this.info.readOnly[db] || []) {
        const value = (p?: Page) => col === 'title' ? p?.title : p?.props?.[col]
        if (!same(value(prev), value(next))) return false
      }
      sources.add(db)
    }
    if (sources.size !== 1) return false
    const [id] = sources, db = S.doc.dbs[id], role = this.info.dbRoles[id] ?? 0
    if (!db || db.trash || role < 3 || !host.blocks.some(block => block.type === 'database' && block.linked && block.db === id)) return false
    const source = S.doc.pages[db.page]
    if (source?.locked && this.role(source) >= 4) return false
    if (a.dbs?.[id] || b.dbs?.[id]) {
      // Undoing a saved insertion moves its row to Trash. The source keeps
      // its order and counter, so the inverse can omit the unchanged database.
      if (!a.dbs?.[id] && b.dbs?.[id]) return rows.size > 0 && same(db, b.dbs[id])
      if (db.locked && role < 5 || !a.dbs?.[id] || !b.dbs?.[id]) return false
      // Reordering and creating rows can change order and the row counter, never schema.
      const shape = (d: Data) => ({...d, order: [], seq: 0})
      if (!same(shape(a.dbs[id]), shape(b.dbs[id]))) return false
    }
    return true
  }
  undo(redo = false, keyboard = false) {
    if (this.paused) return
    dismiss()
    const stack = redo ? this.redoStack : this.undoStack
    const e = stack.at(-1)
    if (!e) return
    // Inside a new child there is nothing local to undo yet. Its creation
    // remains on the parent's stack, available when the user returns there.
    const before = e.a.pages?.[S.pageId]
    if (keyboard && !redo && !S.peekId && S.doc.pages[S.pageId]?.parent &&
        (before === null || (before?.trash && !e.b.pages?.[S.pageId]?.trash))) return
    if (!e.ids) this.materializeBase()
    const current = e.ids ? selectedPages(S.doc, e.ids) : S.doc
    const expected = clone(current),
      desired = clone(current)
    patch(expected, redo ? e.a : e.b)
    patch(desired, redo ? e.b : e.a)
    try {
      if (!redo)
        for (const kind of kinds)
          for (const id in e.a[kind]) {
            if (e.a[kind][id] === null && !same(expected[kind][id], S.doc[kind][id])) {
              throw Error('新增内容已被更新，无法直接撤销')
            }
          }
      if (!redo)
        softUndo(
          expected,
          desired,
          e.a,
          (kind, key) => !!(this.versions[kind][key] || this.pending?.body.delta[kind]?.[key]),
        )
      const result = reconcile(expected, desired, current)
      const selection = historySelection(e.marks, redo)
      if (selection) {
        selection.from = rebaseMark(selection.from, expected, current)
        selection.to = rebaseMark(selection.to, desired, result)
      }
      if (e.ids) {
        // Merge and validate all touched records before publishing any of them.
        validateDoc({ schema: 1, favorites: [], ...result })
        for (const id of e.ids) {
          const page = current.pages[id]
          if (this.info.roles[id] === 0 || (page && !this.canEdit(page))) throw Error('访问权限已变化')
          if (!page && result.pages[id] && this.versions.pages[id]) throw Error('页面已从工作区移除')
        }
        if (!redo) e.a = pagePatch(expected, desired)
        for (const id of e.ids) {
          const page = result.pages[id]
          if (page) S.doc.pages[id] = page
          else delete S.doc.pages[id]
          this.affected.add(id)
          if (page?.db) invalidateDB(S.doc.dbs[page.db], S.doc)
        }
      } else {
        for (const k of kinds)
          for (const id in result[k]) if (this.info.roles[id] === 0) throw Error('访问权限已变化')
        S.doc = validateDoc(result)
        if (!redo) e.a = inverse(expected, desired)
        this.fullCheck = true
      }
      stack.pop()
      ;(redo ? this.undoStack : this.redoStack).push(e)
      e.group = ''
      this.noteWrite(e.ids)
      this.schedule(redo ? '重做' : '撤销')
      S.render('history', selection)
    } catch (err) {
      fail(err)
    }
  }
  private schedule(label: string) {
    S.editSerial++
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
    if (!was || !this.timer) this.timer = window.setTimeout(() => this.flush(), 155)
  }
  private acceptsSnapshot(snap: Snapshot) {
    if (this.ended) return false
    if (S.team !== this) return false
    if (snap.full && (snap.user.id !== this.info.user.id || snap.public !== this.public ||
        snap.workspace?.id !== this.info.workspace?.id)) {
      expire('当前账号或工作区已切换', false)
      return false
    }
    if (snap.rev < S.rev || snap.access < this.access || (!snap.full && snap.access !== this.access))
      throw Error('已忽略较早的工作区版本')
    return true
  }
  private canRetainChat(head: FullSnapshot) {
    const active = editing()?.id
    if (!head.full || head.public || this.public || head.access !== this.access ||
        !this.info.workspace || head.workspace?.id !== this.info.workspace.id ||
        head.user?.id !== this.info.user.id || head.user.kind !== this.info.user.kind ||
        (this.info.canCreate && !head.canCreate) || (this.info.upload && !head.upload) ||
        !active || !head.doc.pages[active] || !head.roles[active] || head.aiBlocked[active] || head.doc.pages[active].trash) return false
    // Check the previous projection BEFORE the merge installs its new base.
    // Parked chats can reference pages and databases outside the current page.
    for (const id in S.base.pages) {
      const old = S.base.pages[id], next = head.doc.pages[id]
      if (!next || (!old.trash && next.trash) || (!old.locked && next.locked) ||
          old.parent !== next.parent || old.db !== next.db ||
          this.info.areas[id] !== head.areas[id] || this.info.owners[id] !== head.owners[id] ||
          this.info.records[id] !== head.records[id]) return false
      if (old.blocks.length !== next.blocks.length || this.versions.pages[id] !== head.versions.pages[id]) {
        const present = new Set(next.blocks.map(b => b.id))
        if (old.blocks.some((b: Block) => !present.has(b.id))) return false
      }
    }
    for (const id in S.base.dbs) {
      const old = S.base.dbs[id], next = head.doc.dbs[id]
      if (!next || (!old.trash && next.trash) || next.page !== old.page ||
          this.info.schemaLocked[id] !== head.schemaLocked[id] ||
          !same(this.info.rules[id], head.rules[id]) || !same(this.info.readOnly[id], head.readOnly[id])) return false
      if (old.columns.length !== next.columns.length || this.versions.dbs[id] !== head.versions.dbs[id]) {
        const visible = new Set(next.columns.map((c: Data) => c.id))
        if (old.columns.some((c: Data) => !visible.has(c.id))) return false
      }
    }
    return true
  }
  private async request(pull: boolean) {
    const retry = this.pending
    const dirty = this.dirty || !!retry
    if (this.compose || this.ended || this.paused || (!dirty && !pull)) return
    this.timer = 0
    const delta: Data = {}
    if (dirty && !retry) {
      if (this.fullCheck) Object.assign(delta, workspaceDelta(S.base, S.doc))
      else {
        const changes: Data = {}
        for (const id of this.affected) if (S.doc.pages[id]) changes[id] = S.doc.pages[id]
        delta.pages = changes
      }
    }
    const sent: Changes = retry?.body.delta || clone(delta)
    const versions: Version = { pages: {}, dbs: {} }
    for (const k of kinds)
      for (const id in sent[k] || {}) if (this.versions[k][id]) versions[k][id] = this.versions[k][id]
    const cursor: Cursor = { since: retry?.body.since ?? S.rev, access: retry?.body.access ?? this.access }
    if (dirty && !retry) {
      const body: Commit = { ...cursor, versions, delta: sent, request: uid(), label: this.reason.slice(0, 320) }
      if (this.nextMeeting) {
        body.meeting = this.nextMeeting
        this.nextMeeting = undefined
      }
      if (this.pendingAiWrite) {
        body.aiWrite = true
        this.pendingAiWrite = false
      }
      this.pending = { body, serial: S.editSerial }
    }
    const data = this.pending?.body
    this.dirty = !!retry && retry.serial !== S.editSerial
    this.affected.clear()
    this.fullCheck = this.dirty
    try {
      // A cached acknowledgement can predate peer edits. Read from the original
      // revision before publishing it or sending any typing queued during the outage.
      const receipt = retry?.acknowledged ? null : data ? await this.commit(data) : await this.pull(cursor)
      if (this.ended || S.team !== this) return
      let snap: Snapshot
      if (!receipt || (receipt.duplicate && receipt.rev === receipt.commit)) {
        if (this.pending) this.pending.acknowledged = true
        snap = await this.pull(cursor)
      } else snap = receipt
      while (this.compose && !this.ended) await new Promise((r) => setTimeout(r, 45))
      if (!this.acceptsSnapshot(snap)) return
      this.apply(snap, sent)
      this.pending = undefined
      if (S.disconnected) document.dispatchEvent(new CustomEvent('ink:reconnected'))
      S.disconnected = false
      if (!this.dirty && !this.paused) {
        this.acknowledgeDraft()
        this.status('saved')
      } else if (!this.paused) {
        this.queueDraft()
        this.extra = true
      }
    } catch (e: any) {
      if (this.ended) return
      if (e.status === 403 || e.status === 422 || e.status === 409 || e.status === 400 || e.status === 413) {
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
          head = await this.readHead()
        } catch {
          if (this.ended) return
          S.disconnected = true
          this.extra = false
          this.saveDraft()
          this.status('offline')
          clearTimeout(this.timer)
          this.timer = window.setTimeout(() => this.refresh(), 3000)
          return
        }
        if (!this.acceptsSnapshot(head)) return
        while (this.compose && !this.ended) await new Promise((r) => setTimeout(r, 45))
        if (this.ended) return
        this.paused = true
        const was = clone(S.doc)
        const forced = e.status === 403
        const reload = () => {
          this.acknowledgeDraft()
          this.pendingAiWrite = false
          this.dirty = false
          this.paused = false
          S.doc = clone(head.doc)
          this.setBaseDoc(S.doc)
          this.apply(head, {}, true)
          this.undoStack = []
          this.redoStack = []
          this.status('saved')
          void this.refresh()
        }
        if (forced || head.access !== this.access) {
          // Remove revoked content immediately. Independently typed personal text on
          // another page can safely resume when its original revision is unchanged.
          const carry: Data = {}
          if (head.access !== this.access && !this.public) {
            for (const id in was.pages) {
              if (
                !head.owners[id] ||
                head.versions.pages[id] !== this.versions.pages[id] ||
                !S.base.pages[id]
              )
                continue
              const p = was.pages[id],
                origin = S.base.pages[id]
              if (p.db || p.database || same(p, origin) || !same(head.doc.pages[id], origin)) continue
              const strip = (v: Page) => ({
                ...v,
                title: '',
                updated: 0,
                blocks: v.blocks.map((b) => ({ ...b, html: '' })),
              })
              if (same(strip(p), strip(origin))) carry[id] = p
            }
          }
          reload()
          if (Object.keys(carry).length) {
            Object.assign(S.doc.pages, carry)
            this.noteWrite(Object.keys(carry))
            this.fullCheck = true
            this.schedule('恢复独立编辑')
            S.render()
          }
          toast(e.message)
          return
        }
        const changes = workspaceDelta(S.base, was)
        const ids = Object.keys(changes.pages || {})
        // A rejected batch is atomic. Rebase independent page edits against
        // the new head, then ask about each conflicting page before retrying.
        if (
          e.status === 409 && ids.length && Object.keys(changes).every((k) => k === 'pages') &&
          ids.every((id) => {
            const remote = head.doc.pages[id]
            return was.pages[id] && S.base.pages[id] && remote && !remote.locked && !remote.trash && !was.pages[id].trash &&
              head.roles[id] >= (remote.db || head.records[id] ? 3 : 4)
          })
        ) {
          const plans = ids.map((id) => {
            const previous = S.base.pages[id], live = was.pages[id], server = head.doc.pages[id]
            const result = mergeChanges({ page: previous }, { page: live }, { page: server })
            return { id, previous, live, server, merged: result.doc.page,
              review: result.conflicts.length > 0 }
          })
          // A missing historical revision can also produce a 409 without an
          // overlapping edit. Retry only after the affected version advanced.
          if (
            !plans.some((p) => p.review) && !data?.aiWrite && !this.pendingAiWrite && !data?.meeting &&
            ids.some((id) => head.versions.pages[id] > this.versions.pages[id])
          ) {
            this.paused = false
            this.apply(head)
            if (!this.paused) this.schedule('合并改动')
            return
          }
          if (plans.some((p) => p.review)) {
            this.noteWrite(ids)
            this.saveDraft()
            this.dirty = false
            this.paused = false
            const keepChat = this.canRetainChat(head)
            S.doc = clone(head.doc)
            this.setBaseDoc(S.doc)
            this.apply(head, {}, true, keepChat)
            for (const p of plans) S.doc.pages[p.id] = p.merged
            this.fullCheck = true
            S.render()
            for (const p of plans)
              if (p.review) this.queueConflict('pages', p.id, p.previous, p.live, p.server)
            return
          }
        }
        this.saveDraft()
        const heading = '需要核对修改'
        let resolved = false
        const review = () => modal(
          [
            div('modal-head', h('h2', '', heading)),
            div('modal-body', e.message, '。可以先导出本次修改。重新载入会丢弃未同步的修改。'),
            div(
              'modal-foot',
              btn(
                'download',
                '导出修改',
                () => download(new Blob([JSON.stringify(changes)]), 'boundless-draft.json'),
                'btn border',
              ),
              btn(
                'refresh',
                '重新载入',
                () => {
                  if (!this.paused || this.ended || resolved) return
                  resolved = true
                  closeModal()
                  reload()
                },
                'btn primary',
              ),
            ),
          ],
          {
            strict: true,
            title: heading,
            cls: 'strict',
            close: () => queueMicrotask(() => {
              if (!resolved && this.paused && !this.ended) review()
            }),
          },
        )
        review()
        return
      }
      this.fullCheck = true
      this.dirty = dirty || this.dirty
      S.disconnected = true
      this.saveDraft()
      this.status('offline')
      this.extra = false
      clearTimeout(this.timer)
      this.timer = window.setTimeout(() => this.refresh(), 3000)
    }
  }
  apply(data: Snapshot, sent: Data = {}, reset = false, keepChat = false) {
    const saved = capture(),
      doc = S.doc,
      old = S.base,
      prevRev = S.rev
    const affected = new Set<string>()
    const touchedDbs = new Set<string>()
    const fresh = data.full
    const accessChanged = fresh && this.access !== data.access
    const revoked = new Set<string>(),
      restricted = new Set<string>()
    if (fresh) {
      for (const [id, role] of Object.entries(this.info.roles))
        if (!data.roles[id] || role > data.roles[id]) revoked.add(id)
      for (const [id, role] of Object.entries(this.info.dbRoles)) {
        const incoming = data.doc.dbs[id]
        if (
          !incoming ||
          role > data.dbRoles[id] ||
          data.readOnly[id]?.some((c) => !this.info.readOnly[id]?.includes(c)) ||
          old.dbs[id]?.columns.some((column: Data) => !incoming.columns.some((c: Data) => c.id === column.id))
        )
          restricted.add(id)
      }
    }
    const securityReset = fresh && (Object.keys(data.aiBlocked).some((key) => !this.info.aiBlocked[key]) ||
      revoked.size > 0 || restricted.size > 0)
    const fullSync = fresh && (reset || securityReset)
    if (fullSync) {
      this.conflictQueue = []
      this.undoStack = []
      this.redoStack = []
      if (reset) this.dirty = false
      this.fullCheck = this.dirty
      this.affected.clear()
      resetPageView(!!S.peekId && (!data.roles[S.peekId] || !data.doc.pages[S.peekId] || !!data.doc.pages[S.peekId].trash))
      dismiss()
      closeModal()
      S.team.resetUI(keepChat && !securityReset && !accessChanged)
    }
    // An edit outside this account's projection can advance the workspace
    // revision without changing any visible records. Never bless a stale tree.
    const emptyPull =
      fresh === false && !reset && !this.public && !this.dirty && !this.pending &&
      data.rev > prevRev && data.access === this.access && !Object.keys(sent).length &&
      kinds.every(k => !Object.keys(data.doc[k]).length && !Object.keys(data.versions[k]).length) &&
      Object.keys(data).every(k => deltaFields.has(k)) &&
      syncInfoFields.every(k => !Object.keys(data[k] || {}).length)
    const sidebar = emptyPull ? $('#sidebar') : null
    const oldKey = sidebar?.dataset?.structKey
    const currentSidebar = oldKey && oldKey === sidebarStructureKey()
    // A reader can gain discussion or table access with no page data change.
    const visibleRoleChange = [S.pageId, S.peekId].some((id) => {
      if (!id) return false
      if (data.roles?.[id] != null && data.roles[id] !== this.info.roles[id]) return true
      const p = doc.pages[id]
      return p && Object.keys(data.dbRoles || {}).some((db) => data.dbRoles?.[db] !== this.info.dbRoles[db] &&
        (p.db === db || p.blocks.some((b: Block) => b.db === db)))
    })
    this.updateInfo(data)
    let render = visibleRoleChange,
      nav = fresh
    for (const k of kinds) {
      const incoming = data.doc[k] as Data
      const before = old[k]
      if (fresh) {
        for (const id of Object.keys(before)) {
          if (id in incoming) continue
          if (k === 'dbs') touchedDbs.add(id)
          else if (doc.pages[id]?.db) touchedDbs.add(doc.pages[id].db)
          delete before[id]
          delete doc[k][id]
          render = true
        }
      }
      for (const [id, server] of Object.entries(incoming)) {
        const previous = sent[k]?.[id] || before[id]
        before[id] = clone(server)
        const live = doc[k][id]
        const resetItem =
          fullSync &&
          (reset ||
            revoked.has(id) ||
            restricted.has(id) ||
            restricted.has(live?.db) ||
            live?.blocks?.some((b: Block) => restricted.has(b.db) || revoked.has(b.page)))
        if (!resetItem && same(server, previous) && live) continue
        if (same(live, server)) continue
        let next = server
        if (!resetItem && previous && live && !same(previous, live)) {
          try {
            next = reconcile({ item: previous }, { item: live }, { item: server }).item
          } catch {
            this.status('conflict')
            this.dirty = true
            this.fullCheck = true
            this.queueConflict(k, id, previous, live, server)
            continue
          }
        }
        if (k === 'pages') {
          affected.add(id)
          if (live?.db) touchedDbs.add(live.db)
          if (next?.db) touchedDbs.add(next.db)
        } else if (k === 'dbs') touchedDbs.add(id)
        if (k === 'pages' && live && next && this.paintText(doc.pages[id], next)) {
          if (live.title !== next.title) {
            nav = true
            if (next.db || S.doc.pages[S.pageId]?.blocks.some((b: Block) => b.page === id)) render = true
          }
          for (let i = 0; i < live.blocks.length; i++) live.blocks[i].html = next.blocks[i].html
          live.title = next.title
          live.updated = next.updated
        } else {
          doc[k][id] = next
          nav = true
          if (k === 'dbs' || id === S.pageId || id === S.peekId || next?.db) render = true
        }
      }
      if (fresh && k === 'pages') {
        // Use the same order in the editor and its confirmed baseline. Otherwise
        // a later unrelated edit could send the old sidebar order back as a move.
        const ids = Object.keys(incoming)
        const ordered: Data = {}
        for (const id of ids) ordered[id] = before[id]
        old.pages = ordered
        if (!this.dirty && ids.length === Object.keys(doc.pages).length) {
          doc.pages = Object.fromEntries(ids.map((id) => [id, doc.pages[id]]))
        }
      } else if (k === 'pages' && Array.isArray(sent.page_order) && sent.page_order.length) {
        // The server may acknowledge a reorder without a full snapshot. Advance
        // the confirmed order only and preserve newly arrived or unsent changes.
        patch(old, { page_order: sent.page_order })
      }
    }
    const updateMeta = <K extends 'home' | 'favorites' | 'name'>(key: K) => {
      if (fullSync || same(doc[key], sent[key] ?? old[key]) || !this.dirty) {
        if (!same(doc[key], data.doc[key])) nav = true
        doc[key] = clone(data.doc[key])
      }
      old[key] = clone(data.doc[key])
    }
    updateMeta('home')
    updateMeta('favorites')
    updateMeta('name')
    if (fullSync || (!doc.pages[S.pageId] && Object.keys(doc.pages).length)) render = true
    // Capture changes before applying server data to both snapshots. Comparing
    // the two after the merge misses schema-only updates and removed records.
    if (fullSync || [...touchedDbs].some((id) => !doc.dbs[id])) {
      for (const db of Object.values(doc.dbs || {})) if (db) invalidateDB(db)
    } else {
      for (const id of touchedDbs) invalidateDB(doc.dbs[id], doc)
    }
    if (fresh || affected.size || touchedDbs.size)
      this.searchIndex.invalidate(affected, fresh || Object.keys(data.doc.dbs || {}).length > 0)
    if (render) {
      const editingPop = !fullSync && document.querySelector('#pop .cell-input')
      const onlyDbPages =
        editingPop &&
        !visibleRoleChange &&
        affected.size > 0 &&
        [...affected].every((id) => doc.pages[id]?.db) &&
        !affected.has(S.pageId || '') &&
        !affected.has(S.peekId || '')
      if (onlyDbPages) {
        const dbIds = new Set([...affected].map((id) => doc.pages[id]?.db).filter(Boolean))
        for (const dbId of dbIds) S.render('db:' + dbId)
      } else {
        S.render()
      }
    } else if (nav) {
      renderSidebar()
      renderBar()
    } else if (currentSidebar && sidebar.dataset.structKey === oldKey) {
      // Home, favorites or workspace name changes already took the nav path.
      sidebar.dataset.structKey = sidebarStructureKey()
    }
    if (affected.size || render) restore(saved)
    if (this.online.length && (render || nav || affected.size)) S.team.paint()
    // Discussion events missed while disconnected do not advance document
    // revisions. Refresh after applying current access, even for an empty delta.
    const reconnected = this.resumeSocial || S.disconnected
    this.resumeSocial = false
    if (fresh) {
      S.team.updated(reconnected || accessChanged)
      void this.cache?.prune(data.workspaces)
      void this.cache?.recoverable(this.access, S.rev)
    } else if (reconnected) S.team.socialEvent()
    if (fresh || data.rev !== prevRev) this.scheduleCacheWrite(fresh, fullSync)
  }
  private queueConflict(k: (typeof kinds)[number], id: string, previous: Data, live: Data, server: Data) {
    const values = conflictChoices(k, previous, live, server)
    this.conflictQueue.push({ k, id, values })
    if (this.conflictQueue.length === 1) this.resolveConflict()
  }
  private resolveConflict() {
    const plan = this.conflictQueue[0]
    if (!plan || this.ended) return
    const { k, id, values: { local, remote, both } } = plan
    this.paused = true
    this.dirty = true
    this.status('conflict')
    const choose = (next: Data) => {
      if (!this.paused || this.ended || this.conflictQueue[0] !== plan) return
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
    const note = both
      ? '两边都改了同一段。保留两边会把你的版本放在共享段落及其子项后面。'
      : '请对比两个版本，选择要保留的内容。你可以先下载草稿。'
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
              div('bl-conflict', i ? '共享版本' : '我的版本', div('bl-quote', readableDraft(p))),
            ),
          ),
        ),
        div(
          'modal-foot',
          btn('download', '备份草稿', () => download(new Blob([readableDraft(local)]), 'boundless-draft.txt'), 'btn border'),
          both && btn(null, '保留两边内容', () => choose(both), 'btn border'),
          btn(null, '采用共享版本', () => choose(remote), 'btn border'),
          btn(null, '采用我的版本', () => choose(local), 'btn primary'),
        ),
      ],
      {
        title: heading,
        strict: true,
        cls: 'strict bl-merge',
        width: 760,
        // Closing or replacing a dialog is never a choice of the remote version.
        close: () => queueMicrotask(() => {
          if (this.paused && !this.ended && this.conflictQueue[0] === plan) this.resolveConflict()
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
    for (let i = 0; i < live.blocks.length; i++) {
      const b = next.blocks[i]
      if (live.blocks[i].html === b.html) continue
      const el = $('[data-bid="' + b.id + '"] .rich', area)
      if (!el) return false
      fillRich(el, b.html)
    }
    const h = $('.page-title', area)
    if (h && live.title !== next.title) h.textContent = next.title
    return true
  }
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = 0
    if (this.busy) await this.busy
    if (this.dirty && !this.paused && !this.compose && !this.ended) {
      await this.run(false)
      if (this.dirty && !this.paused && !S.disconnected) return this.flush()
    }
  }
  async refresh() {
    if (this.busy) {
      this.extra = true
      return this.busy
    }
    return this.run(true)
  }
  private async run(pull: boolean) {
    if (this.busy) return this.busy
    this.busy = this.request(pull)
    try {
      await this.busy
    } finally {
      this.busy = undefined
      if (this.extra && !this.paused && !this.ended) {
        this.extra = false
        queueMicrotask(() => void this.refresh())
      }
    }
  }
  async connected() {
    await this.refresh()
    return !S.disconnected
  }
  signal() {
    if (this.focusTimer) return
    this.focusTimer = window.setTimeout(() => {
      this.focusTimer = 0
      if (this.socket?.readyState !== 1 || this.ended) return
      const c = capture(),
        sel = getSelection()
      const msg: Data = { user: this.info.user.id, page: S.team.ai.inChatPage() ? '' : editing()?.id || '' }
      const active = document.activeElement as HTMLElement | null
      if (
        document.hasFocus() && c && c.id === msg.page && active?.isContentEditable &&
        sel?.focusNode && active.contains(sel.anchorNode) && active.contains(sel.focusNode)
      ) {
        const range = document.createRange()
        range.selectNodeContents(active)
        range.setEnd(sel.focusNode, sel.focusOffset)
        Object.assign(msg, { block: c.block || '_title', start: c.index, end: range.toString().length })
      }
      const row = active?.closest<HTMLElement>('.db-row[data-row]')?.dataset.row
      if (row || (active?.closest('#pop .cell-input') && S.cell?.p)) msg.row = row || S.cell.p
      this.socket.send(JSON.stringify(msg))
    }, 65)
  }
  connect() {
    if (this.ended) return
    const reconnecting = !!this.socket
    const socket = (this.socket = new WebSocket(location.origin.replace(/^http/, 'ws') + base + '/live'))
    socket.onopen = () => {
      if (this.ended || this.socket !== socket) return
      if (reconnecting) this.resumeSocial = true
      this.signal()
      void this.refresh()
    }
    socket.onmessage = (e) => {
      if (this.ended || this.socket !== socket || S.team !== this) return
      let packet: Data
      try {
        packet = JSON.parse(e.data)
      } catch {
        return
      }
      if (!Array.isArray(packet?.events)) return
      if (packet.events.includes('sync')) void this.refresh()
      if (packet.events.includes('portraits') && !this.public) {
        void this.currentIdentity('portraits')
          .then((me) => {
            if (!me || this.socket !== socket || this.ended || S.team !== this) return
            const { user, people } = me
            const changed = this.info.user.portrait !== user.portrait
            this.info.user = user
            this.info.people = people
            this.searchIndex.invalidate()
            if (changed) S.render('nav')
            S.team.paint()
            S.team.socialEvent()
          })
          .catch(() => {})
      }
      if (packet.events.includes('discussion') || packet.events.includes('ping')) S.team.socialEvent()
      if (Array.isArray(packet.presence) && packet.presence.every((p: unknown) => !!p && typeof p === 'object') && packet.page === editing()?.id) {
        const busy = this.online.some((peer) => peer.id !== this.info.user.id)
        this.online = packet.presence
        if (busy !== this.online.some((peer) => peer.id !== this.info.user.id))
          document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event('bl:presence'))
        S.team.paint()
      }
    }
    socket.onclose = () => {
      if (this.ended || this.socket !== socket || S.team !== this) return
      this.online = []
      document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event('bl:presence'))
      S.team.paint()
      void this.refresh()
      window.setTimeout(() => {
        if (!this.ended && this.socket === socket && S.team === this) this.connect()
      }, 2200)
    }
  }
}
