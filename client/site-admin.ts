import { L, btn, div, h, sizeText, span } from '../public/ui.js'
import { config, Issue, send } from './net'
import { overview, type Overview, type SiteEdit } from './site-data'
import { policyEditor } from './site-quota'
import { usersPanel } from './site-users'
import './site-admin.css'

const pageSize = 25

async function read(query: string, offset: number) {
  const payload = await send('admin-overview', { query, offset, limit: pageSize }, '/api/site')
  try {
    return overview(payload)
  } catch {
    throw Error(L('站点概览数据不完整，请刷新重试', 'Incomplete site overview. Refresh to try again.'))
  }
}

function usage(stats: Overview['stats']) {
  const figure = (name: string, value: number | string, note: string) =>
    div('', span('bl-sub', name), h('strong', '', value), span('bl-sub', note))
  return div(
    'bl-site-stats',
    figure(L('账号总数', 'Accounts'), stats.users, L(stats.active + ' 个正常', stats.active + ' active')),
    figure(L('已封禁', 'Banned'), stats.banned, L('账号', 'Accounts')),
    figure(L('工作区', 'Workspaces'), stats.workspaces, L('全站', 'Site-wide')),
    figure(L('附件总占用', 'File storage'), sizeText(stats.usedBytes + stats.partialBytes),
      L('上传中 ', 'In progress ') + sizeText(stats.partialBytes)),
  )
}

// All reads and writes belong to one settings tab and one verified account.
// After an acknowledged change, retry only the read if refreshing failed.
export async function sitePanel(live: () => boolean) {
  const owner = config.actor?.id || ''
  const root = div('bl-site-panel bl-stack')
  if (!owner || !live()) return root
  const first = await read('', 0)
  if (!live()) return root
  const message = div({ class: 'bl-sub bl-site-message', role: 'status', 'aria-live': 'polite' })
  const error = div({ class: 'bl-error', role: 'alert', tabindex: -1 })
  const controls = h('fieldset', 'bl-stack bl-site-controls')
  const reload = btn('refresh', L('刷新概览', 'Refresh overview'), () => load(query, offset), 'btn border')
  const stats = div('')
  const settings = div('')
  const users = div('')
  controls.append(stats, settings, users)
  root.append(div('bl-row', div('bl-grow', message, error), reload), controls)
  let query = ''
  let offset = 0
  let busy = false
  let refreshRequired = false
  let policyEditorState: ReturnType<typeof policyEditor> | undefined
  const current = () => root.isConnected && live() && owner === config.actor?.id
  const apply = (edit: () => SiteEdit) => load(query, offset, edit)
  const search = (value: string, start: number) => load(value, start)

  function publish(snapshot: Overview, nextQuery: string, replacePolicy: boolean, expanded?: string) {
    query = nextQuery
    offset = snapshot.offset
    config.registration = snapshot.registration
    stats.replaceChildren(usage(snapshot.stats))
    if (replacePolicy || !policyEditorState || policyEditorState.pristine()) {
      policyEditorState = policyEditor(snapshot, apply)
      settings.replaceChildren(policyEditorState.form)
    }
    const rows = usersPanel(snapshot, owner, query, search, apply, expanded)
    users.replaceChildren(rows.element)
    return rows.focus
  }
  publish(first, '', true)

  async function load(nextQuery: string, start: number, prepare?: () => SiteEdit) {
    if (busy || !current() || (prepare && refreshRequired)) return
    busy = true
    controls.disabled = true
    reload.disabled = true
    root.setAttribute('aria-busy', 'true')
    error.textContent = ''
    message.textContent = prepare ? L('正在保存…', 'Saving…') : L('正在更新…', 'Updating…')
    let focus: HTMLElement | undefined
    let edit: SiteEdit | undefined
    try {
      edit = prepare?.()
      if (edit) {
        const reply = await send(edit[0], edit[1], '/api/site')
        if (!current()) return
        if (reply?.ok !== true) throw Error(L('未确认保存结果，请刷新', 'Save not confirmed. Refresh the overview.'))
        refreshRequired = true
      }
      const snapshot = await read(nextQuery, start)
      if (!current()) return
      const policy = edit?.[0] === 'admin-settings'
      const account = edit && edit[0] !== 'admin-settings' ? edit[1].user : undefined
      const rowsFocus = publish(snapshot, nextQuery, policy || (refreshRequired && !edit), account)
      focus = policy ? reload : rowsFocus
      message.textContent = refreshRequired ? L('已保存', 'Saved') : L('概览已更新', 'Overview updated')
      refreshRequired = false
    } catch (e) {
      if (!current()) return
      if (e instanceof Issue && e.status === 403) {
        controls.replaceChildren()
        reload.hidden = true
        error.textContent = L('当前账号没有站点管理权限。', 'This account cannot administer the site.')
      } else {
        error.textContent = e instanceof Error ? e.message : L('操作失败，请重试', 'Could not complete the request. Try again.')
      }
      message.textContent = refreshRequired
        ? L('已保存。请刷新概览以查看最新数据。', 'Saved. Refresh the overview for updated data.')
        : ''
      focus = error
    } finally {
      busy = false
      if (current()) {
        controls.disabled = refreshRequired
        reload.disabled = false
        root.removeAttribute('aria-busy')
        focus?.focus()
      }
    }
  }
  return root
}
