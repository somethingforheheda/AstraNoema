import { S, title, change, undo, afterPageSave, canArrangeDatabase, viewOwner } from '../public/state.js'
import { clone, normalizeColumnGroups, same, sameBlockSlot, uid, visibleLabel } from '../public/model.js'
import { plain } from '../public/rich.js'
import { animateUI, flashCopied } from '../public/motion.js'
import {
  h, icon, append, div, span, btn, grow, modal, modalHead, closeModal, isModal, hasPop,
  note, toast, copyText, fail, prettyTime, L,
} from '../public/ui.js'
import { send, type Page, type Block } from './net'
import { badge, box, sub } from './widgets'
import { isRecord } from './values'
import type { HistoryRevision } from './member-data'

const nonEmptyString = (value: unknown): string => (typeof value === 'string' ? value : '')

function historyBlockText(b: Block): string {
  if (b.type === 'database') {
    const title = typeof b.db === 'string' ? S.doc.dbs[b.db]?.title : undefined
    return '▦ ' + (nonEmptyString(title) || L('数据库', 'Database'))
  }
  if (b.type === 'page' || b.type === 'link')
    return '↗ ' + ((typeof b.page === 'string' && S.doc.pages[b.page]?.title) || L('子页面', 'Subpage'))
  if (b.type === 'divider') return '────────'
  if (b.type === 'table') {
    const rows = Array.isArray(b.cells) ? b.cells.filter((r): r is unknown[] => Array.isArray(r)) : []
    return rows.map((r) => r.map((cell) => plain(typeof cell === 'string' ? cell : null)).join('  │  ')).join('\n')
  }
  if (isRecord(b.media)) {
    const mediaName = nonEmptyString(b.media.name) || L('附件', 'Attachment')
    const caption = nonEmptyString(b.caption)
    return '⧉ ' + mediaName + (caption ? ' · ' + caption : '')
  }
  if (b.type === 'bookmark') return nonEmptyString(b.name) || nonEmptyString(b.url) || L('网页书签', 'Web bookmark')
  const prefix = b.type === 'todo' ? (b.checked ? '✓ ' : '□ ') : b.type === 'bullet' ? '• ' : b.type === 'quote' ? '▎' : ''
  return prefix + plain(b.html || '')
}
function historyBlockLine(b: Block, text: string) {
  if (b.type === 'divider') return h('hr')
  const name =
    b.type === 'database'
      ? 'table'
      : ['page', 'link'].includes(b.type)
        ? 'arrowUpRight'
        : isRecord(b.media)
          ? 'clip'
          : b.type === 'todo'
            ? b.checked
              ? 'checkSquare'
              : 'square'
            : b.type === 'bullet'
              ? 'bullet'
              : b.type === 'quote'
                ? 'quote'
                : null
  return name ? [icon(name, 16), ' ', text.slice(b.type === 'quote' ? 1 : 2)] : text
}
// A private marker indexes an invisible value in a specific live block or
// table cell. It cannot be transferred from the old version to the new one.
function hasPrivateSlot(b: Block) {
  const projected = (s: unknown) => typeof s === 'string' && visibleLabel(s) !== s
  return projected(b.html) || (b.type === 'table' && Array.isArray(b.cells) &&
    b.cells.some(row => Array.isArray(row) && row.some(projected)))
}
function historyCopy(b: Block): Block {
  const copy = clone(b)
  if (copy.html) copy.html = visibleLabel(copy.html)
  if (copy.type === 'table' && Array.isArray(copy.cells))
    copy.cells = copy.cells.map(row => Array.isArray(row) ? row.map(visibleLabel) : row)
  return copy
}
function restoredBlocks(current: Block[], history: Block[]) {
  const container = (b: Block) => b.type === 'database' || b.type === 'page'
  const protectedIds = new Set(current.filter(hasPrivateSlot).map(b => b.id))
  const stillPresent = new Map(current.filter(b => container(b) || protectedIds.has(b.id)).map(b => [b.id, b]))
  const fixed = new Map(current.filter(b => b.type === 'database' && !canArrangeDatabase(b.db)).map(b => [b.id, b]))
  const used = new Set(stillPresent.keys())
  const next: Block[] = []
  const ratios = new Map<string, number>()
  const ancestors: number[] = []
  let previous: Block | undefined
  for (const slot of history) {
    // A removed parent ends its previous sibling's subtree even when it
    // contributes no block. Count only retained ancestors in the same column.
    if (!sameBlockSlot(previous, slot)) ancestors.length = 0
    const depth = typeof slot.depth === 'number' && Number.isFinite(slot.depth) ? slot.depth : 0
    while (ancestors.length) {
      const last = ancestors[ancestors.length - 1]
      if (last < depth) break
      ancestors.pop()
    }
    previous = slot
    if (
      typeof slot.columns === 'string' &&
      slot.columns &&
      typeof slot.columnRatio === 'number' &&
      Number.isFinite(slot.columnRatio) &&
      !ratios.has(slot.columns)
    )
      ratios.set(slot.columns, slot.columnRatio)
    let block: Block
    const match = stillPresent.get(slot.id)
    if (match && protectedIds.has(slot.id)) {
      // Retain the whole block, including the original cell coordinates.
      block = clone(match)
      stillPresent.delete(slot.id)
    } else if (container(slot)) {
      if (!match || match.type !== slot.type || match.db !== slot.db || match.page !== slot.page) continue
      stillPresent.delete(slot.id)
      block = clone(match)
    } else {
      block = historyCopy(slot)
      // An older paragraph may have been converted to a live subpage in place.
      while (used.has(block.id)) block.id = uid()
      used.add(block.id)
    }
    if (!fixed.has(block.id)) {
      if (match && block.id === match.id) {
        // Restore the historical position, never the historical view or source.
        for (const key of ['depth', 'columns', 'side', 'columnRatio', 'columnCount', 'columnPath', 'columnWidths']) {
          if (Object.hasOwn(slot, key)) block[key] = clone(slot[key])
          else delete block[key]
        }
      }
      if (depth !== ancestors.length) block.depth = ancestors.length
    }
    ancestors.push(depth)
    next.push(block)
  }
  normalizeColumnGroups(next, ratios)
  // These retained blocks have no slot in the restored tree. Keep complete
  // columns together, but never let them complete a historical column group.
  const extras = Array.from(stillPresent.values(), (b): Block => clone(b))
  const oldGroups = new Set<string>()
  for (const b of next) if (typeof b.columns === 'string' && b.columns) oldGroups.add(b.columns)
  const renamed = new Map<string, string>()
  for (const b of extras) {
    if (fixed.has(b.id)) {
      if (typeof b.columns === 'string' && oldGroups.has(b.columns)) return
      continue
    }
    if (b.depth) b.depth = 0
    if (typeof b.columns === 'string' && b.columns && oldGroups.has(b.columns)) {
      let nextGroup = renamed.get(b.columns)
      if (!nextGroup) {
        nextGroup = uid()
        renamed.set(b.columns, nextGroup)
      }
      b.columns = nextGroup
    }
  }
  normalizeColumnGroups(extras)
  for (const b of [...next, ...extras]) if (!b.columns) {
    delete b.side
    delete b.columnRatio
    delete b.columnCount
    delete b.columnPath
    delete b.columnWidths
  }
  const result = next.concat(extras)
  if (fixed.size) {
    let prev: Block | undefined, prevDepth = 0
    for (const b of result) {
      const keep = fixed.get(b.id)
      const max = sameBlockSlot(prev, b) ? prevDepth + 1 : 0
      let depth = typeof b.depth === 'number' ? b.depth : 0
      // Stop before changing anything if preserving an uneditable source
      // would create an invalid indentation level or split its current columns.
      if (keep && (!same(b, keep) || depth > max)) return
      if (depth > max) b.depth = depth = max
      prev = b
      prevDepth = depth
    }
  }
  return result
}
const pageFields = ['title', 'icon', 'cover', 'coverMode', 'position', 'small', 'full', 'font'] as const
function restoreTeamPageSafe(live: Page, old: Page) {
  const nextBlocks = restoredBlocks(live.blocks || [], old.blocks || [])
  if (!nextBlocks) {
    toast(L('受保护的数据库无法保留当前排版，页面未修改', 'Cannot preserve the protected database layout. Page unchanged.'))
    return
  }
  const restored = (p: Page) => [p.blocks, ...pageFields.map(k => p[k])]
  const blocks = nextBlocks.length ? nextBlocks : [{ id: live.blocks?.[0]?.id || 'b1', type: 'text', html: '' }]
  const wanted = restored({ ...old, blocks })
  const matches = (p: Page) => same(restored(p), wanted)
  if (matches(live)) return toast(L('可恢复的内容与当前页面相同', 'Restorable content already matches this page.'))
  change(
    '恢复页面版本',
    () => {
      for (const key of pageFields) {
        if (Object.hasOwn(old, key)) Reflect.set(live, key, clone(old[key]))
        else Reflect.deleteProperty(live, key)
      }
      live.blocks = clone(blocks)
    },
    true,
    live,
  )
  const serial = S.editSerial, ownsView = viewOwner()
  const current = () => ownsView() && S.editSerial === serial && S.doc.pages[live.id]
  afterPageSave(live.id, matches, () => {
    if (!current()) return
    toast(L('已恢复页面内容', 'Page restored'), L('撤销', 'Undo'), () => {
      const page = current()
      if (page && matches(page)) undo()
    })
  })
}

type HistoryView = {
  page: Page
  version: number
  revisions: HistoryRevision[]
  current: () => boolean
  readable: () => Page | undefined
  reopen: (page: Page) => void
}
export async function showPageHistory({ page: p, version, revisions, current, readable, reopen }: HistoryView) {
  const { id } = p, team = S.team
  const showing = (panel: HTMLElement) => document.querySelector('#dialog .modal') === panel
  if (!revisions.length) {
    box(
      L('版本历史 · ', 'Version history · ') + title(p),
      [div('empty-state', icon('history', 30), sub(L('此页面尚无已保存的历史版本', 'No saved versions yet')))],
      null,
      460,
    )
    return
  }
  const list = div('history-index')
  const preview = div('history-preview')
  const footer = div('modal-foot')
  const latestRev = revisions[0]?.rev
  let seq = 0

  const updated = L('页面已更新，请重新打开版本历史核对后再恢复', 'Page updated. Reopen version history before restoring.')
  function restorable(): Page | undefined {
    const live = readable()
    if (!live || live.locked || live.database) toast(L('页面已锁定、已移除或权限已变化，无法恢复', 'Cannot restore because the page is locked, removed, or its permissions changed.'))
    else if (!version || version !== latestRev || team.versions.pages[id] !== version)
      toast(updated)
    else if (S.status !== 'saved' || !same(live, S.base?.pages[id]))
      toast(L('有尚未保存的修改，请在保存完成后重新打开版本历史', 'Unsaved changes pending. Reopen version history after saving.'))
    else return live
  }

  function confirmRestore(old: Page) {
    if (!restorable()) return closeModal()
    const heading = L('恢复此版本？', 'Restore this version?')
    // Keep this particular confirmation open during verification so it can be
    // cancelled. A detached button must never close a different dialog.
    let confirmed = false
    const active = () => current() && showing(prompt)
    const submit = btn(null, L('恢复', 'Restore'), async () => {
      if (!active() || !restorable()) return
      submit.disabled = true
      try {
        // This also rechecks full access on the server before a delayed sync can arrive.
        const result = await send<{ history: HistoryRevision[] }>('history', { page: id, latest: true })
        if (!active()) return
        if (result.history?.[0]?.rev !== version) return toast(updated)
        confirmed = true
        closeModal()
        if (!current() || isModal()) return
        const live = restorable()
        if (live) restoreTeamPageSafe(live, old)
      } catch (err) {
        if (active() || (confirmed && current())) fail(err)
      } finally {
        submit.disabled = false
      }
    }, 'btn primary')
    const prompt = modal([
      modalHead(heading),
      div('modal-body', L('将恢复标题、封面、排版和正文内容，并保留现有子页面、数据库、属性、评论和含受保护引用的区块。历史版本中已失效的私密引用只保留可见文字。恢复前的内容仍可在版本历史中查看。', 'Restores title, cover, layout, and body content while keeping current subpages, databases, properties, comments and blocks containing protected references. Old private references are kept as visible text only. Previous content remains in version history.')),
      div('modal-foot', btn(null, L('取消', 'Cancel'), () => { if (showing(prompt)) closeModal() }, 'btn border'), submit),
    ], {
      width: 410, title: heading, focus: false,
      close: () => {
        if (!confirmed) queueMicrotask(() => {
          const live = readable()
          if (live && !isModal() && !hasPop()) reopen(live)
        })
      },
    })
  }

  async function pick(r: HistoryRevision, el: HTMLElement) {
    if (!active() || !readable()) return
    const token = ++seq
    const selected = () => token === seq && active() && !!readable()
    const switching = !!preview.querySelector('.version-title')
    for (const other of list.children) other.classList.toggle('selected', other === el)
    footer.replaceChildren()
    if (switching) preview.style.opacity = '0.6'
    else preview.replaceChildren(note(L('正在读取版本内容…', 'Loading version…')))
    preview.setAttribute('aria-busy', 'true')
    try {
      const { history: old } = await send<{ history: Page | null }>('history', { page: id, rev: r.rev })
      if (!selected()) return
      if (old?.id !== id) throw Error(L('历史版本不可用，请重新加载', 'Version unavailable, please reload'))
      preview.style.opacity = ''
      preview.removeAttribute('aria-busy')
      const entries = (old.blocks || []).map(b => ({ b, text: historyBlockText(b) }))
      const meta = (r.name ? r.name + ' · ' : '') + prettyTime(r.stamp, true) + ' · v' + r.rev + (r.label ? ' · ' + r.label : '')
      preview.replaceChildren(
        span('muted', meta),
        h('h2', 'version-title', nonEmptyString(old.icon), old.title || L('无标题', 'Untitled')),
        ...entries.map(x => div('version-block kind-' + x.b.type, historyBlockLine(x.b, x.text))),
      )
      preview.scrollTop = 0
      if (switching) animateUI(preview, [{ opacity: 0.55, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], 165)
      const live = S.doc.pages[id]
      const canRestore = !live.locked && !live.database && r.rev !== latestRev
      append(
        footer,
        btn('duplicate', L('复制纯文本', 'Copy plain text'), (_e: Event, t: HTMLElement) => {
          if (!selected()) return
          copyText([old.title || L('无标题', 'Untitled'), ...entries.map(x => x.text)].join('\n'))
          flashCopied(t)
        }, 'btn subtle'),
        grow(),
        r.rev === latestRev ? badge(L('当前最新版本', 'Latest version')) : null,
        canRestore
          ? btn('undo', L('恢复此版本', 'Restore version'), () => {
              if (token === seq && active()) confirmRestore(old)
            }, 'btn primary')
          : null,
      )
    } catch (err) {
      if (selected()) {
        preview.style.opacity = ''
        preview.removeAttribute('aria-busy')
        const message = err && typeof err === 'object' && 'message' in err ? err.message : err
        preview.replaceChildren(note(typeof message === 'string' && message.trim() ? message : L('读取版本失败', 'Failed to load version')))
        footer.replaceChildren()
      }
    }
  }

  for (const r of revisions) {
    const el = btn(
      null,
      [
        div('row', span('truncate', prettyTime(r.stamp, true)), grow(), badge('v' + r.rev)),
        span('truncate meta', (r.name || L('成员', 'Member')) + ' · ' + (r.label || L('修改页面', 'Edited page'))),
      ],
      () => void pick(r, el),
      'history-version',
    )
    list.append(el)
  }
  const dialog = modal([modalHead(L('版本历史 · ', 'Version history · ') + title(p)), div('history-browser', list, preview), footer], { width: 860 })
  const active = () => current() && showing(dialog)
  const first = list.firstElementChild
  if (first instanceof HTMLElement) await pick(revisions[0], first)
}
