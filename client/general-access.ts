import { accessGuide, entryNotice, liveGuide, routeNotice } from './access-guide'
import type { SharingResponse } from './member-data'
import { title } from '../public/state.js'
import { type Option, confirmAction, div, fail, h, icon, L, prettyTime } from '../public/ui.js'
import { type Data, type Page } from './net'
import { check, chooser, flex, quiet, row, stack, sub } from './widgets'

export interface GeneralGrant {
  expires: number
  records: number | boolean
}
interface GeneralOptions {
  page: Page
  grant: GeneralGrant | null
  access: number
  meta: SharingResponse
  grantedToWorkspace: boolean
  preview: (field: HTMLElement, records: boolean) => Promise<Data | undefined>
  save: (policy: Data) => Promise<void>
}

// A page URL stays the same. The independent grant only permits guest reads.
export function generalAccess({ page, grant, access, meta, grantedToWorkspace, preview, save }: GeneralOptions) {
  const live = !!grant && grant.expires > Date.now()
  const label = L('通用访问权限', 'General access')
  const people = chooser([
    ['restricted', grantedToWorkspace ? L('仅限已获授权的账号', 'Only accounts with access') : L('仅限受邀者访问', 'Only people invited'),
      { icon: 'lock', description: L('保留已有的成员与群组权限', 'Keep existing member and group permissions') }],
    ['web', L('网络上拥有该链接的任何人', 'Anyone on the web with the link'),
      { icon: 'globe', description: L('无需登录，仅可查看', 'View without signing in') }],
  ], live ? 'web' : 'restricted', (value: string) => {
    // The field reflects saved access, including while the preview is loading
    // or if the user cancels, navigates, or loses permission.
    people.value = live ? 'web' : 'restricted'
    if (value === people.value) return
    return value === 'web' ? configure(people) : turnOff()
  }, label)
  const group = div('bl-general-access', div('bl-section', label),
    div('bl-row bl-access-row', flex(people), live ? quiet(L('仅查看', 'View only'), configure, 'settings') : null))
  if (live) group.append(sub(L('持有页面链接即可免登录查看', 'Anyone with the page link can view without signing in') +
    (grant.records ? L(' · 含记录', ' · Includes records') : '') +
    (grant.expires < 253402300799000 ? ' · ' + prettyTime(grant.expires, true) : '')))
  const entry = (records: boolean) => ({ guest: true, general: true, role: 1, records })
  if (live) group.append(accessGuide(page, entry(!!grant.records)))
  else group.append(sub((grant ? L('原页链接已过期。', 'Page link expired. ') : '') +
    L('拷贝原页链接不会增加权限，只有已获授权的账号可以打开。', 'Copying the page URL grants nothing. Only accounts with existing access can open it.')))
  return group

  function turnOff() {
    confirmAction(
      L('关闭链接访问？', 'Turn off link access?'),
      stack(div('', L('原页链接将仅供已有权限的账号使用。', 'Only accounts with access can use the original URL.')),
        div('bl-rights-alert', entryNotice(meta, 'general'))),
      () => save({ role: 0, access }),
      L('关闭链接访问', 'Turn off link access'), true,
    )
  }

  async function configure(field: HTMLElement) {
    const keep = live && !!grant && grant.expires < 253402300799000
    const days = chooser([
      ...(keep ? [['keep', L('保留截止日期', 'Keep expiration date')]] satisfies Option[] : []),
      ['0', L('长期有效', 'Never expires')], ['1', L('一天', '1 day')], ['7', L('七天', '7 days')],
      ['30', L('三十天', '30 days')], ['90', L('九十天', '90 days')],
    ], keep ? 'keep' : '0', () => {}, L('链接有效期', 'Link expiration'))
    const include = live && !!grant?.records
    let summary = await preview(field, include)
    if (!summary) return
    const scope = sub(), guide = liveGuide()
    const describe = () => {
      const current = entry(!!records.querySelector('input')?.checked)
      guide.replaceChildren(accessGuide(page, current), routeNotice(meta, current))
      scope.textContent = summary ? [
        L('当前页，不含子页面', 'This page without subpages'),
        summary.files ? summary.files + L(' 份附件', ' files') : '',
        summary.records ? summary.records + L(' 条记录', ' records') : '',
        summary.missing ? summary.missing + L(' 个数据库视图不显示', ' database views hidden') : '',
      ].filter(Boolean).join(' · ') : L('正在核对分享范围…', 'Checking access…')
    }
    const records = check(L('包含本页源数据库的现有及后续记录', 'Include current and future records in source databases on this page'), include, async (value: boolean) => {
      const field = records.querySelector('input')!
      const submit = records.closest('.modal')?.querySelector('.modal-foot .primary') as HTMLButtonElement | null
      field.disabled = true
      if (submit) submit.disabled = true
      const last = summary
      summary = undefined
      describe()
      try {
        summary = await preview(records, value)
      } catch (error) {
        summary = last
        field.checked = !value
        fail(error)
      } finally {
        field.disabled = false
        if (submit) submit.disabled = !summary
        describe()
      }
    })
    describe()
    const body = stack(
      h('div', '', L('持有「' + title(page) + '」页面链接的任何人，包括以前收到链接的人，均可免登录查看。', 'Anyone with a link to “' + title(page) + '”, including links shared earlier, can view without signing in.')),
      row(icon('eye', 16), flex(L('仅查看', 'View only')), days),
      include || page.blocks.some(b => b.type === 'database' && !b.linked) ? records : null,
      scope, guide,
    )
    confirmAction(L('确认链接访问范围', 'Confirm link access'), body, () => {
      if (!summary?.scopeHash) throw Error(L('分享范围仍在核对，请重试', 'Access is still being checked. Try again.'))
      return save({ role: 1, access, scopeHash: summary.scopeHash, days: days.value === 'keep' ? 0 : Number(days.value),
        keepExpiry: days.value === 'keep', children: false, records: !!records.querySelector('input')?.checked, uploads: false })
    })
  }
}
