import { L, btn, div, h, input, prettyTime, sizeText, span } from '../public/ui.js'
import { storageAuditPanel } from './storage-audit'
import { actionForm, quotaFields, submitButton } from './site-quota'
import type { ApplyEdit, Overview, SiteUser } from './site-data'

type Search = (query: string, offset: number) => void

function banAction(account: SiteUser, edit: ApplyEdit) {
  const name = account.username
  const banned = !account.banned
  const label = banned ? L('封禁账号', 'Ban account') : L('解除封禁', 'Unban account')
  const confirm = btn(null, banned ? L('确认封禁', 'Confirm ban') : L('确认解封', 'Confirm unban'),
    () => edit(() => ['admin-ban', { user: account.id, banned }]), banned ? 'btn danger-fill' : 'btn primary')
  const cancel = btn(null, L('取消', 'Cancel'), () => {
    notice.hidden = true
    start.hidden = false
    start.focus()
  }, 'btn border')
  const start = btn(null, label, () => {
    start.hidden = true
    notice.hidden = false
    cancel.focus()
  }, banned ? 'btn danger' : 'btn border')
  const notice = div(
    { class: 'bl-tip bl-stack', hidden: true },
    banned
      ? L('封禁 ' + name + ' 后，该账号会退出所有设备，已有数据保留。', 'Ban ' + name + '? Active sessions will end and existing data will be kept.')
      : L('解封后 ' + name + ' 可以重新登录。', 'Allow ' + name + ' to sign in again?'),
    div('bl-row', cancel, confirm),
  )
  return div('', start, notice)
}

function accountEditor(account: SiteUser, self: string, edit: ApplyEdit) {
  const fields = quotaFields(account.quota)
  const form = actionForm(L('调整配额 · ', 'Edit quotas · ') + account.username, () => {
    edit(() => ['admin-quota', { user: account.id, quota: fields.read() }])
  })
  const controls = div('bl-row', submitButton(L('保存账号配额', 'Save account quotas')))
  if (account.customQuota) {
    controls.append(btn(null, L('恢复默认配额', 'Restore default quotas'), () => {
      edit(() => ['admin-quota', { user: account.id, quota: null }])
    }, 'btn border'))
  }
  form.append(
    div('bl-sub', L('创建于 ', 'Created ') + prettyTime(account.created, true) + ' · ' +
      L('未完成上传 ', 'Incomplete uploads ') + sizeText(account.partialBytes)),
    fields.element,
    div('bl-sub', account.customQuota ? L('已单独设置', 'Custom quotas')
      : account.registered ? L('使用注册默认配额', 'Using registration defaults') : L('默认不限额', 'Unlimited by default'),
    L(' · 填 0 表示不限', ' · Use 0 for no limit')),
    controls,
  )
  const editor = div('bl-site-editor bl-stack', storageAuditPanel({ target: account.id }), form)
  if (!account.siteAdmin && account.id !== self) editor.append(banAction(account, edit))
  return editor
}

function accountRow(account: SiteUser, self: string, edit: ApplyEdit) {
  const category = account.siteAdmin ? L('站点管理员', 'Site admin')
    : account.registered ? L('自主注册', 'Self-registered') : L('已有账号', 'Existing account')
  const title = h('summary', '',
    div('bl-site-user',
      div('bl-grow', h('strong', '', account.username), div('bl-sub', account.name, ' · ', category)),
      account.banned && span('bl-badge danger', L('已封禁', 'Banned')),
      div('bl-site-usage', sizeText(account.usedBytes + account.partialBytes), div('bl-sub', L(account.workspaces + ' 个工作区',
        account.workspaces + (account.workspaces === 1 ? ' workspace' : ' workspaces')))),
    ),
  )
  const details = h('details', 'bl-site-account', title)
  details.ontoggle = () => {
    if (details.open && details.childElementCount === 1)
      details.append(accountEditor(account, self, edit))
  }
  return { details, title }
}

export function usersPanel(snapshot: Overview, self: string, query: string, search: Search, edit: ApplyEdit, expanded?: string) {
  const { users, total, offset, limit } = snapshot
  const searchBox = input(query, L('搜索账号或显示名称', 'Search by username or display name'), null, { type: 'search', autocomplete: 'off' })
  const filter = actionForm(L('搜索账号', 'Search accounts'), () => search(searchBox.value.trim(), 0))
  filter.className = 'bl-row bl-site-search'
  filter.append(searchBox, submitButton(L('搜索', 'Search')))
  if (query) filter.append(btn(null, L('清除', 'Clear'), () => search('', 0)))
  const directory = div('bl-site-directory')
  let focus: HTMLElement = searchBox
  for (const account of users) {
    const { details, title } = accountRow(account, self, edit)
    if (expanded === account.id) {
      details.open = true
      focus = title
    }
    directory.append(details)
  }
  if (!users.length) directory.append(div('bl-sub', L('没有匹配的账号', 'No matching accounts')))
  const prev = btn('back', L('上一页', 'Previous'), () => search(query, Math.max(0, offset - limit)), 'btn border')
  const next = btn('arrow', L('下一页', 'Next'), () => search(query, offset + limit), 'btn border')
  prev.disabled = !offset
  next.disabled = offset + limit >= total
  const pager = div('bl-row',
    div('bl-grow bl-sub', users.length ? (offset + 1) + '–' + (offset + users.length) + ' / ' + total : ''),
    prev, next,
  )
  const element = div('bl-set-section',
    div('bl-set-section-title', L('账号管理', 'Accounts'), ' · ', total),
    filter, directory, (total > limit || offset > 0) && pager,
  )
  return { element, focus }
}
