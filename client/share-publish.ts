import { title } from '../public/state.js'
import { accessGuide, entryNotice, liveGuide, routeNotice } from './access-guide'
import { type Option, L, confirmAction, div, h, icon, prettyTime, span } from '../public/ui.js'
import type { Page } from './net'
import { workspaceBase } from './net'
import type { PublicPreviewResponse, ShareActionArgs, SharingResponse } from './member-data'
import { publishPreview } from './publish-preview'
import { action, button, check, chooser, clip, flex, labels, stack, sub } from './widgets'
import './publish-preview.css'

type LinkPolicy = ShareActionArgs['link']
type PublishOptions = {
  page: Page
  meta: SharingResponse
  generalLive: boolean
  back: () => void
  preview: (view: HTMLElement, policy: LinkPolicy) => Promise<PublicPreviewResponse | undefined>
  save: (policy: LinkPolicy) => Promise<void>
}

// This tab renders a local preview only. A reviewed, server-bound scope hash
// is required for creation, management and rotation of a public link.
export function publishPanel({page:p, meta, generalLive, back, preview, save}: PublishOptions) {
  const link = meta.public
  const liveLink = link && link.expires > Date.now() ? link : null
  const live = !!liveLink
  const expires = !!liveLink && liveLink.expires < 253402300799000
  const level = chooser(
    [
      ['1', L('任何人可查看', 'Anyone can view'), { icon: 'eye', description: L('持有链接即可阅读，不能评论或修改', 'Anyone with the link can read') }],
      ['2', L('任何人可评论', 'Anyone can comment'), { icon: 'comment', description: L('持有链接即可阅读、评论和回复', 'Anyone with the link can read and comment') }],
      ['4', L('任何人可编辑', 'Anyone can edit'), { icon: 'pen', description: L('可改正文和获准单元格，不能删除记录、字段或整库', 'Edit content and allowed cells. No record, field or database deletion.') }],
    ],
    liveLink ? liveLink.role : 1,
    () => { uploads.hidden = Number(level.value) !== 4 },
    L('公开访问权限', 'Public access level'),
  )
  const ttl = chooser(
    [
      ...(expires ? [['keep', L('保留截止日期', 'Keep expiration date'), { icon: 'calendar' }]] satisfies Option[] : []),
      ['0', L('永久', 'Never expires'), { icon: 'forever' }],
      ['1', L('一天', '1 day'), { icon: 'clock' }],
      ['7', L('七天', '7 days'), { icon: 'calendar' }],
      ['30', L('三十天', '30 days'), { icon: 'calendar' }],
      ['90', L('九十天', '90 days'), { icon: 'calendar' }],
    ],
    expires ? 'keep' : 0,
    () => {},
    L('链接有效期', 'Link expiration'),
  )
  const settings = div('bl-stack bl-link-settings')
  const children = check(L('包含允许继承的子页面', 'Include inheriting subpages'), !!liveLink?.children)
  const rows = check(L('包含页面中的源数据库记录', 'Include source database records on this page'), !!liveLink?.records)
  const uploads = check(L('允许匿名上传附件', 'Allow anonymous file uploads'), !!liveLink?.uploads)
  const checked = (label: HTMLElement) => !!label.querySelector('input')?.checked
  const guide = liveGuide()
  const policyFor = (rotate = false) => ({
    role: +level.value,
    days: ttl.value === 'keep' ? 0 : +ttl.value,
    keepExpiry: ttl.value === 'keep',
    children: checked(children),
    records: checked(rows),
    uploads: +level.value === 4 && checked(uploads),
    rotate,
  })
  const submit = async (rotate = false) => {
    const policy = policyFor(rotate)
    const { role } = policy
    if (!role) return stopSharing()
    const summary = await preview(settings, policy)
    if (!summary || JSON.stringify(policy) !== JSON.stringify(policyFor(rotate))) return
    const details = [
      L('当前页', 'this page'),
      summary.children ? summary.children + L(' 个子页', ' subpages') : '',
      summary.databases ? summary.databases + L(' 个数据库', ' databases') : '',
      summary.records ? summary.records + L(' 条记录', ' records') : '',
      summary.files ? summary.files + L(' 份附件', ' files') : '',
    ].filter(Boolean)
    const entry = { ...policy, guest: true, heading: L('访客 · ', 'Visitor · ') + labels[role] }
    confirmAction(
      rotate ? L('重置公开链接？', 'Reset public link?') : L('确认公开范围', 'Confirm public scope'),
      stack(
        div('', L('持链接者无需登录即可访问「' + title(p) + '」。范围包括' + details.join('、') + '。',
          'Anyone with the link can open “' + title(p) + '” without signing in. Includes ' + details.join(', ') + '.')),
        accessGuide(p, entry),
        summary.missing ? sub(L(summary.missing + ' 个数据库视图不会显示。', summary.missing + ' database views will not be shown.')) : null,
        policy.children || policy.records ? sub(L('后续新增且符合范围的内容也会公开。', 'Future content matching this scope will also be public.')) : null,
        routeNotice(meta, entry),
        rotate ? div('bl-rights-alert', L('旧发布链接将立即失效。', 'The previous published link will stop working immediately.')) : null,
      ),
      () => save({ ...policy, scopeHash: summary.scopeHash }),
      L('确认', 'Confirm'),
      false,
      back,
    )
  }
  function stopSharing() {
    confirmAction(
      L('停止公开此页？', 'Unpublish this page?'),
      stack(div('', L('此发布链接将立即失效，子页独立发布的链接不受影响。',
        'This published link will stop working. Independently published subpages keep their links.')),
        div('bl-rights-alert', entryNotice(meta, 'published'))),
      () => save({ role: 0 }),
      L('停止公开', 'Unpublish'),
      true,
      back,
    )
  }
  const subtitle = sub()
  const caption = span()
  const summary = h('summary','',caption, icon('down', 14))
  const advanced = h('details', { class:'bl-share-options' }, summary,
    stack(
      div('bl-row bl-access-row', flex(L('访问权限','Permissions')), level),
      div('bl-row bl-access-row', flex(L('有效期', 'Expiration')), ttl),
      children, rows, uploads,
    ))
  uploads.hidden = +level.value !== 4
  function describe() {
    const policy = policyFor()
    const { role } = policy
    const saved = liveLink && liveLink.role === role && !!liveLink.records === policy.records &&
      !!liveLink.children === policy.children && !!liveLink.uploads === policy.uploads &&
      (expires ? policy.keepExpiry : ttl.value === '0')
    const entry = { ...policy, guest: true, heading: (saved
      ? L('当前访客权限 · ', 'Current visitor access · ')
      : L('确认后访客权限 · ', 'Visitor access after confirmation · ')) + labels[role] }
    guide.replaceChildren(accessGuide(p, entry), routeNotice(meta, entry))
    caption.textContent = L('链接选项 · ', 'Link settings · ') + labels[role]
    subtitle.textContent = link && !live
      ? L('原链接已过期。重新发布会生成新链接。', 'The previous link expired. Republish to get a new one.')
      : generalLive
        ? L('尚未发布。共享中的页面链接已开放。', 'Not published. General link access is enabled.')
        : L('尚未发布。确认后将生成公开链接。', 'Not published. Confirm to create a public link.')
  }
  advanced.addEventListener('change', describe)
  describe()
  if (liveLink) {
    settings.append(
      div('bl-publish-live',icon('globe',17),flex(L('已发布到网络','Published to web'))),
      clip(location.origin + workspaceBase + '/s/' + liveLink.code + '/', L('复制公开链接', 'Copy public link')),
      sub(L('当前链接 · ', 'Active link · ') + labels[liveLink.role] +
        (expires ? L(' · 截止 ', ' · Expires ') + prettyTime(liveLink.expires, true) : L(' · 长期有效', ' · Never expires'))),
      advanced, guide,
      div('bl-row bl-publish-actions',
        button(L('停止公开', 'Unpublish'), stopSharing, 'btn danger'),
        button(L('重置链接', 'Reset link'), () => submit(true), 'btn', 'refresh'),
        action(L('保存公开设置', 'Save publish settings'), () => submit()),
      ),
    )
    return settings
  }
  const publish = action(L('发布', 'Publish'), () => submit())
  publish.classList.add('bl-publish-action')
  publish.setAttribute('aria-label', L('发布到网络', 'Publish to web'))
  settings.append(
    div('bl-publish-hero', h('strong', '', L('发布到网络', 'Publish to web')), subtitle),
    publishPreview(p.id), advanced, guide, publish,
  )
  return settings
}
