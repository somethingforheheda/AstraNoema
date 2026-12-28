// Recover only the rejected local branch. The caller owns the document and
// history. On access changes it passes only the independently typed words.
import { clone } from '../public/model.js'
import { plain } from '../public/rich.js'
import { $, L, btn, closeModal, copyText, div, download, isModal, modal, modalHead, toast } from '../public/ui.js'
import type { Block, Notebook, Page } from './net'
import type { HistoryEntry } from './sync-history'

function blockHasContent(b: Block): boolean {
  if (b.html && plain(b.html).trim()) return true
  if (b.caption && b.caption.trim()) return true
  if (b.media) return true
  if (
    Array.isArray(b.cells) &&
    b.cells.some((row) => Array.isArray(row) && row.some((cell) => typeof cell === 'string' && plain(cell).trim()))
  ) {
    return true
  }
  return b.type !== 'text'
}
function pageHasUserInput(page: Page): boolean {
  return Boolean(
    page.title.trim() ||
    page.blocks.some(blockHasContent) ||
    Object.keys(page.props || {}).length,
  )
}
function readablePageText(p: Page) {
  const lines: string[] = []
  if (p.title.trim()) lines.push(p.title)
  for (const b of p.blocks) {
    const text = b.html ? plain(b.html) : ''
    if (text.trim()) lines.push(text)
    else if (b.caption?.trim()) lines.push(b.caption)
    else if (b.media?.name) lines.push(b.media.name)
    else if (Array.isArray(b.cells)) {
      const rows = b.cells
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row) => row.map((cell) => (typeof cell === 'string' ? plain(cell) : '')).join('\t'))
        .filter((row) => row.trim())
      if (rows.length) lines.push(rows.join('\n'))
    } else if (b.type !== 'text') lines.push('[' + b.type + ']')
  }
  if (Object.keys(p.props || {}).length) lines.push(JSON.stringify(p.props, null, 2))
  return lines.join('\n')
}
export function extractRecoverableInput(doc: Notebook, rootId: string, pageIds: ReadonlySet<string>) {
  const captured: Page[] = []
  const root = doc.pages[rootId]
  if (root) captured.push(clone(root))
  for (const id of pageIds) {
    if (id !== rootId && doc.pages[id]) captured.push(clone(doc.pages[id]))
  }
  const hasInput = captured.length > 1 || captured.some(pageHasUserInput)
  const text = captured
    .map((p) => readablePageText(p).trim())
    .filter(Boolean)
    .join('\n\n---\n\n')
  return { hasInput, text, pages: captured }
}
function entryTouchesIds(entry: HistoryEntry, pageIds: ReadonlySet<string>, dbIds: ReadonlySet<string>) {
  if (entry.ids?.some((id) => pageIds.has(id))) return true
  for (const delta of [entry.a, entry.b]) {
    if (delta.pages && Object.keys(delta.pages).some((id) => pageIds.has(id))) return true
    if (delta.dbs && Object.keys(delta.dbs).some((id) => dbIds.has(id))) return true
  }
  return false
}

export function pruneRejectedHistory(stack: HistoryEntry[], pageIds: ReadonlySet<string>, dbIds: ReadonlySet<string>) {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (entryTouchesIds(stack[i], pageIds, dbIds)) stack.splice(i, 1)
  }
}

export function showRejectedCreateRecovery(message: string, recoverable: { text: string; pages: Page[] }) {
  const heading = L('未能在团队空间创建页面', 'Could not create page in teamspace')
  const detail = message || L(
    '当前团队空间不可用或没有编辑权限，未创建私人页面。',
    'This teamspace is unavailable or you do not have edit access. No private page was created.',
  )
  const content = recoverable.text || JSON.stringify(recoverable.pages, null, 2)
  const note = L(
    '已保留你刚才输入的内容，未创建私人页面。你可以复制或下载备份。',
    'Your typed content has been preserved and no private page was created. You can copy or download a backup.',
  )
  showRecovery(heading, detail, note, content, 'teamspace-draft.txt')
}

export function showRejectedEditRecovery(content: string) {
  showRecovery(
    L('此页的修改未保存', 'Changes to this page were not saved'),
    L('编辑权限已变化，页面已切换到服务器上的版本。', 'Edit access changed. The server version is now shown.'),
    L('这是刚才修改的文字。请在关闭前复制或下载，关闭后不会保留副本。',
      'Copy or download your edited text before closing. No copy will be kept after you close this window.'),
    content, 'unsaved-edit.txt',
  )
}

function showRecovery(heading: string, detail: string, note: string, content: string, filename: string) {
  if (typeof document.createElement !== 'function' || !$('#dialog')) {
    toast(detail)
    return
  }
  modal(
    [
      modalHead(heading),
      div(
        'modal-body stack',
        div('bl-note', detail),
        div('bl-note', note),
        div('bl-quote', content),
      ),
      div(
        'modal-foot',
        btn('download', L('下载备份', 'Download backup'), () => {
          download(new Blob([content], { type: 'text/plain;charset=utf-8' }), filename)
        }, 'btn border'),
        btn('duplicate', L('复制内容', 'Copy content'), () => {
          void copyText(content)
          toast(L('已复制刚才输入的内容', 'Copied your typed content'))
        }, 'btn border'),
        btn(null, L('知道了', 'Close'), closeModal, 'btn primary'),
      ),
    ],
    { width: 540, title: heading, focus: false, stack: isModal() },
  )
}
