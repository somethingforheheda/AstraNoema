import { L, btn, div, h, sizeText, span } from '../public/ui.js'
import { config, Issue, send } from './net'
import { readStorageAudit } from './site-data'

type Report = ReturnType<typeof readStorageAudit>
type Part = [string, number, string?]

function breakdown(report: Report) {
  const { currentBytes, trashBytes, historyBytes, partialBytes, unverifiedBytes, shared } = report
  const used = report.usedBytes + partialBytes
  const limit = report.storageBytes
  const categories: Part[] = [
    [L('当前正文', 'Current pages'), currentBytes, 'bl-storage-current'],
    [L('回收站', 'Trash'), trashBytes, 'bl-storage-trash'],
    [L('仅历史版本', 'History only'), historyBytes, 'bl-storage-history'],
    [L('未完成上传', 'Incomplete uploads'), partialBytes, 'bl-storage-upload'],
    [L('待核实', 'Unverified'), unverifiedBytes, 'bl-storage-unknown'],
  ]
  const overlap: Part[] = [
    [L('同类多页', 'Multiple pages in one category'), shared.sameCategoryBytes],
    [L('正文与回收站', 'Current and trash'), shared.currentTrashBytes],
    [L('正文与历史', 'Current and history'), shared.currentHistoryBytes],
    [L('回收站与历史', 'Trash and history'), shared.trashHistoryBytes],
    [L('三类共有', 'All three'), shared.allBytes],
  ]
  const sharedBytes = overlap.reduce((sum, [, bytes]) => sum + bytes, 0)
  const exact = h('input', { type: 'checkbox' })
  const labels: [HTMLElement, number][] = []
  const amount = (n: number) => {
    const label = h('strong', '', sizeText(n))
    labels.push([label, n])
    return label
  }
  exact.onchange = () => {
    for (const [label, n] of labels) label.textContent = exact.checked ? n.toLocaleString() + ' B' : sizeText(n)
  }
  const rows = (items: Part[]) => items.map(([label, bytes, style = '']) =>
    div('bl-storage-line ' + style, span('', label), amount(bytes)))
  const bar = div({ class: 'bl-storage-meter', 'aria-hidden': true })
  for (const [, bytes, style] of categories)
    bar.append(span({ class: style, style: { width: (100 * bytes / Math.max(1, used, limit)) + '%' } }))

  return div('bl-storage-report',
    div('bl-storage-line',
      div('', L('已用 ', 'Used '), amount(used), ' / ', limit ? amount(limit) : L('不限', 'Unlimited')),
      h('label', '', exact, L('精确到字节', 'Show bytes'))),
    bar, ...rows(categories),
    div('bl-set-row-desc', L(
      report.workspaces + ' 个工作区。相同内容在每个工作区只计一次，按正文、回收站、历史的顺序归类。',
      report.workspaces + (report.workspaces === 1 ? ' workspace. ' : ' workspaces. ') +
        'Identical files count once per workspace, first under current pages, then trash, then history.',
    )),
    report.incompleteWorkspaces > 0 && div('bl-tip', L(
      report.incompleteWorkspaces + ' 个工作区的文件或引用索引需要核实。已保留配额记录的用量。',
      'File or reference checks are incomplete in ' + report.incompleteWorkspaces +
        (report.incompleteWorkspaces === 1 ? ' workspace.' : ' workspaces.') + ' Usage follows the quota ledger.',
    )),
    unverifiedBytes > 0 && div('bl-set-row-desc', L(
      '待核实包括未关联页面的附件，以及暂时无法核对的用量。',
      'Unverified usage includes unlinked files and bytes that could not be reconciled.',
    )),
    h('details', 'bl-storage-shared',
      h('summary', '', L('其中多处引用 ', 'Shared within a workspace '), amount(sharedBytes)),
      ...rows(overlap),
      div('bl-set-row-desc', L('上述共享占用已计入总量。', 'These bytes are already included in the total.'))),
  )
}

// Site API only. A workspace member can ask about their own stores, and only
// the existing site admin panel supplies a target user. Never scan on open.
export function storageAuditPanel({ target, live }: { target?: string; live?: () => boolean }) {
  const actor = config.actor
  const account = config.siteActor
  const output = div({ role: 'status', 'aria-live': 'polite' })
  const label = span('truncate', L('查看附件明细', 'View storage details'))
  const button = btn(null, label, () => void load(), 'btn border')
  const root = div('bl-storage-audit',
    div('bl-storage-line',
      div('bl-set-row-copy',
        div('bl-set-row-title', L('账号附件存储', 'Account file storage')),
        div('bl-set-row-desc', L(
          '统计此账号名下工作区的服务端用量，加入他人的工作区不计入。',
          'Server storage in workspaces this account owns. Joined workspaces are excluded.',
        ))),
      button),
    output)
  const current = () => root.isConnected && (!live || live()) && actor === config.actor &&
    account === config.siteActor && !!actor && !config.public &&
    (target ? config.siteAdmin === true : actor.id === account?.id)
  async function load() {
    if (button.disabled || !current()) return
    button.disabled = true
    output.textContent = L('正在核对附件引用…', 'Checking file references…')
    try {
      const value = target ? await send('admin-storage-audit', { user: target }, '/api/site')
        : await send('storage-audit', {}, '/api/site')
      if (!current()) return
      output.replaceChildren(breakdown(readStorageAudit(value)))
      label.textContent = L('刷新附件明细', 'Refresh storage details')
    } catch (error) {
      if (!current()) return
      output.textContent = error instanceof Issue && error.status === 403
        ? L('无权查看附件明细。', 'You cannot view this storage report.')
        : L('未能核对附件用量，请重试。', 'Could not verify storage usage. Please retry.')
    } finally {
      if (current()) button.disabled = false
      else output.replaceChildren()
    }
  }
  return root
}
