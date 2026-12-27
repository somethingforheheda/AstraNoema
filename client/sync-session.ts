import { same } from '../public/model.js'
import { config, expire, isPublicPath, Issue, type Notebook, type Page, type State, type Version } from './net'
import type { Changes, Cursor, FullSnapshot, Identity, Snapshot } from './sync-contract'

export type ProfileKind = 'portraits' | 'workspace'
type Owner = Pick<Identity, 'user' | 'public' | 'workspace'>

export function verifyWorkspace(info: Owner, actor: string | undefined, guest: boolean, workspace: string) {
  if ((actor && info.user.id !== actor) || info.public !== guest || (info.workspace?.id ?? '') !== workspace)
    throw Error('工作区账号已改变')
}

type Lifecycle = {
  mounted(): boolean
  info(): State | undefined
  cleanup(): void
}

// Ownership, read generations and permission changes gate publication. Page
// navigation only affects presence: a workspace commit can finish on another page.
export class SyncSession {
  private readonly hooks: Lifecycle
  private readonly lifetime = new AbortController()
  private readonly sequence = { sync: 0, portraits: 0, workspace: 0, socket: 0 }
  private generation = 0
  private owner?: { actor?: string; user: string; guest: boolean; workspace?: string }

  constructor(hooks: Lifecycle) {
    this.hooks = hooks
  }

  get signal() { return this.lifetime.signal }
  get ended() { return this.signal.aborted }
  get live() {
    if (this.ended || !this.hooks.mounted()) return false
    const { owner } = this
    if (!owner) return true
    const info = this.hooks.info()
    return owner.actor === config.actor?.id && owner.user === info?.user?.id &&
      owner.guest === info.public && owner.workspace === info.workspace?.id
  }
  get epoch() { return this.generation }

  end() {
    if (this.ended) return
    this.lifetime.abort()
    this.hooks.cleanup()
  }

  invalidate() { this.generation++ }

  // A pending commit must stay with its owner even if a switch mutates
  // the same info object. Long-lived socket callbacks retain no old ACL maps.
  private bindOwner() {
    if (this.owner) return
    const info = this.hooks.info()
    if (info?.user?.id) this.owner = {
      actor: config.actor?.id, user: info.user.id, guest: info.public, workspace: info.workspace?.id,
    }
  }

  watch(kind: ProfileKind | 'sync' | 'socket') {
    this.bindOwner()
    const before = kind === 'portraits' || kind === 'workspace' ? this.hooks.info() : undefined
    const actor = config.actor?.id
    const epoch = this.generation
    const stamp = ++this.sequence[kind]
    return () => {
      if (!this.live || stamp !== this.sequence[kind] || actor !== config.actor?.id) return false
      if (kind !== 'socket' && this.generation !== epoch) return false
      return !before || before === this.hooks.info()
    }
  }

  private expire(message: string, clear: boolean, next: 'retry' | 'primary' | 'reset' = 'retry') {
    this.end()
    expire(message, clear, next)
  }

  // Account-backed reads normally expire in net.receive. Anonymous shares
  // also need to stop when no account actor is configured.
  handleAuthError(error: unknown) {
    if (!this.live || !(error instanceof Issue) || error.data?.error === '账号或密码不正确') return false
    const guest = isPublicPath || this.hooks.info()?.public
    if (error.status !== 401 && !(guest && error.status === 410)) return false
    this.expire(error.message || '登录已过期或分享已结束', !guest)
    return true
  }

  acceptsIdentity(next: Owner) {
    const info = this.hooks.info()
    if (!this.live) return false
    if (info?.user && (info.user.id !== next.user.id || info.public !== next.public ||
        info.workspace?.id !== next.workspace?.id)) {
      this.expire('当前账号或工作区已切换', false, 'reset')
      return false
    }
    return true
  }

  acceptsSnapshot(snap: Snapshot, started: Cursor, current: Cursor, write: boolean) {
    if (!this.live || (snap.full && !this.acceptsIdentity(snap))) return false
    if (snap.rev >= current.since && snap.access >= current.access &&
        (snap.full || snap.access === current.access)) return true
    // Only an overtaken read may be dropped. A stale write must retain
    // its request ID and delta for recovery.
    if (!write && (current.since > started.since || current.access > started.access)) return false
    throw Error('已忽略较早的工作区版本')
  }
}

type Column = { id: string }
type Database = Notebook['dbs'][string]
function lostColumns(before: Database | undefined, after: Database) {
  if (!before?.columns?.length) return false
  const visible = new Set(after.columns.map((column: Column) => column.id))
  return before.columns.some((column: Column) => !visible.has(column.id))
}

export function assessSecurityReset(data: Snapshot, info: State, access: number, base: Notebook) {
  const revoked = new Set<string>(), restricted = new Set<string>()
  if (data.full) {
    for (const [id, role] of Object.entries(info.roles)) {
      if (!data.roles[id] || role > data.roles[id]) revoked.add(id)
    }
    for (const [id, role] of Object.entries(info.dbRoles)) {
      const incoming = data.doc.dbs[id]
      if (!incoming || role > data.dbRoles[id] ||
          data.readOnly[id]?.some(col => !info.readOnly[id]?.includes(col)) ||
          lostColumns(base.dbs[id], incoming)) restricted.add(id)
    }
  }
  const securityReset = data.full && (revoked.size > 0 || restricted.size > 0 ||
    Object.keys(data.aiBlocked).some(id => !info.aiBlocked[id]))
  return { accessChanged: data.full && access !== data.access, revoked, restricted, securityReset }
}

// Parked chats may include references outside the visible page. Compare the
// previous projection before a conflict resolution replaces the baseline.
export function canRetainChat(input: {
  head: FullSnapshot; info: State; access: number; base: Notebook; versions: Version; activePageId?: string
}) {
  const { head, info, access, base, versions, activePageId: page } = input
  if (head.public || info.public || head.access !== access || !info.workspace ||
      head.workspace?.id !== info.workspace.id || head.user.id !== info.user.id ||
      head.user.kind !== info.user.kind || (info.canCreate && !head.canCreate) || (info.upload && !head.upload) ||
      !page || !head.doc.pages[page] || !head.roles[page] || head.aiBlocked[page] || head.doc.pages[page].trash)
    return false
  for (const id of Object.keys(base.pages)) {
    const old = base.pages[id], next = head.doc.pages[id]
    if (!next || (!old.trash && next.trash) || (!old.locked && next.locked) ||
        old.parent !== next.parent || old.db !== next.db || info.areas[id] !== head.areas[id] ||
        info.owners[id] !== head.owners[id] || info.records[id] !== head.records[id]) return false
    if (old.blocks.length !== next.blocks.length || versions.pages[id] !== head.versions.pages[id]) {
      const present = new Set(next.blocks.map(block => block.id))
      if (old.blocks.some(block => !present.has(block.id))) return false
    }
  }
  for (const id of Object.keys(base.dbs)) {
    const old = base.dbs[id], next = head.doc.dbs[id]
    if (!next || (!old.trash && next.trash) || old.page !== next.page ||
        info.schemaLocked[id] !== head.schemaLocked[id] || !same(info.rules[id], head.rules[id]) ||
        !same(info.readOnly[id], head.readOnly[id])) return false
    if ((old.columns.length !== next.columns.length || versions.dbs[id] !== head.versions.dbs[id]) &&
        lostColumns(old, next)) return false
  }
  return true
}

function withoutText(page: Page) {
  return { ...page, title: '', updated: 0, blocks: page.blocks.map(block => ({ ...block, html: '' })) }
}

// The server already filters mentions on read. A queued local edit can still
// contain a rendered label from before another page was revoked. Only remove
// that reference from the retry, leaving the rest of the edited block intact.
function stripRevokedMentions(page: Page, origin: Page, base: Notebook, head: FullSnapshot): Page {
  const blocks = page.blocks.map((block, index) => {
    if (!block.html || block.html === origin.blocks[index]?.html || !/#\/|data-ref=/i.test(block.html)) return block
    const editable = document.createElement('template')
    editable.innerHTML = block.html
    let changed = false
    for (const node of editable.content.querySelectorAll('[data-ref], a[href^="#/"]')) {
      const ref = node.getAttribute('data-ref') || node.getAttribute('href')?.slice(2).split('?')[0]
      if (!ref || !Object.hasOwn(base.pages, ref)) continue
      if (head.doc.pages[ref] && head.roles[ref] > 0) continue
      node.remove()
      changed = true
    }
    return changed ? { ...block, html: editable.innerHTML } : block
  })
  return { ...page, blocks }
}

export function collectCarryablePersonalPages(
  was: Notebook, base: Notebook, head: FullSnapshot, versions: Version, access: number, guest: boolean,
) {
  const carry: Record<string, Page> = {}
  if (head.access === access || guest) return carry
  for (const id of Object.keys(was.pages)) {
    const page = was.pages[id], origin = base.pages[id]
    if (!head.owners[id] || (head.roles[id] ?? 0) < 4 || page.locked || page.trash ||
        head.versions.pages[id] !== versions.pages[id] || !origin ||
        page.db || page.database || same(page, origin) || !same(head.doc.pages[id], origin)) continue
    if (same(withoutText(page), withoutText(origin))) carry[id] = stripRevokedMentions(page, origin, base, head)
  }
  return carry
}

export function hasVisibleRoleChange(
  visible: (string | null)[], doc: Notebook, info: State, data: Snapshot,
) {
  const dbs = new Set(Object.keys(data.dbRoles || {}).filter(id => data.dbRoles?.[id] !== info.dbRoles[id]))
  return visible.some(id => {
    if (!id) return false
    if (data.roles?.[id] != null && data.roles[id] !== info.roles[id]) return true
    const page = doc.pages[id]
    return !!page && dbs.size > 0 && ((!!page.db && dbs.has(page.db)) || page.blocks.some(block => !!block.db && dbs.has(block.db)))
  })
}

export function rebasableConflictPageIds(
  status: number, changes: Changes, was: Notebook, base: Notebook, head: FullSnapshot,
) {
  if (status !== 409 || !changes.pages || Object.keys(changes).length !== 1) return
  const ids = Object.keys(changes.pages)
  if (!ids.length) return
  const eligible = ids.every(id => {
    const remote = head.doc.pages[id], local = was.pages[id]
    return local && base.pages[id] && remote && !remote.locked && !remote.trash && !local.trash &&
      (head.roles[id] ?? 0) >= (remote.db || head.records[id] ? 3 : 4)
  })
  if (eligible) return ids
}
