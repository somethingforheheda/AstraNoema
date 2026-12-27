import { title } from '../public/state.js'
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
  link: SharingResponse['public']
  generalLive: boolean
  back: () => void
  preview: (view: HTMLElement, policy: LinkPolicy) => Promise<PublicPreviewResponse | undefined>
  save: (policy: LinkPolicy) => Promise<void>
}

// This tab renders a local preview only. A reviewed, server-bound scope hash
// is required for creation, management and rotation of a public link.
export function publishPanel({page:p, link, generalLive, back, preview, save}: PublishOptions) {
  const liveLink = link && link.expires > Date.now() ? link : null
  const live = !!liveLink
  const expires = !!liveLink && liveLink.expires < 253402300799000
  const level = chooser(
    [
      ['1', L('任何人可查看', 'Anyone can view'), { icon: 'eye', description: L('持有链接即可阅读，不能评论或修改', 'Anyone with the link can read') }],
      ['2', L('任何人可评论', 'Anyone can comment'), { icon: 'comment', description: L('持有链接即可阅读、评论和回复', 'Anyone with the link can read and comment') }],
      ['4', L('任何人可编辑', 'Anyone can edit'), { icon: 'pen', description: L('持有链接即可修改内容和调整顺序', 'Anyone with the link can edit content') }],
    ],
    liveLink ? liveLink.role : 1,
    () => { uploads.hidden = Number(level.value) !== 4; describe() },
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
  const submit = async (rotate = false) => {
    const role = +level.value
    const policy = {
      role,
      days: ttl.value === 'keep' ? 0 : +ttl.value,
      keepExpiry: ttl.value === 'keep',
      children: checked(children),
      records: checked(rows),
      uploads: role === 4 && checked(uploads),
      rotate,
    }
    if (!role) return stopSharing()
    const summary = await preview(settings, policy)
    if (!summary) return
    const details = [
      L('当前页', 'this page'),
      summary.children ? summary.children + L(' 个子页', ' subpages') : '',
      summary.databases ? summary.databases + L(' 个数据库', ' databases') : '',
      summary.records ? summary.records + L(' 条记录', ' records') : '',
      summary.files ? summary.files + L(' 份附件', ' files') : '',
    ].filter(Boolean)
    const actionText = ['', L('查看', 'view'), L('评论', 'comment on'), '', L('编辑', 'edit')][role]
    confirmAction(
      rotate ? L('重置公开链接？', 'Reset public link?') : L('确认公开范围', 'Confirm public scope'),
      L(
        '持有链接的人无需登录即可' +
          actionText +
          '「' +
          title(p) +
          '」。可见范围包括' +
          details.join('、') +
          '。' +
          (summary.missing ? summary.missing + ' 个数据库视图不会显示。' : '') +
          (policy.children || policy.records ? '后续新增且符合范围的内容也会公开。' : '') +
          (policy.uploads ? '访客还可以上传附件。' : '') +
          (rotate ? '旧链接将立即失效。' : ''),
        'Anyone with the link can ' +
          actionText +
          ' "' +
          title(p) +
          '" without signing in. This includes ' +
          details.join(', ') +
          '.' +
          (summary.missing ? ' ' + summary.missing + ' database views will not be shown.' : '') +
          (policy.children || policy.records ? ' Future content matching this scope will also be public.' : '') +
          (policy.uploads ? ' Visitors can also upload attachments.' : '') +
          (rotate ? ' The previous link will stop working immediately.' : ''),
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
      L('持有原链接的访客将无法再用它访问此页。', 'Visitors with the previous link will no longer be able to access this page.') +
        (generalLive ? L('「共享」中的普通页面链接仍可免登录查看。', 'General access via the page link remains active.') : ''),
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
  const note = span()
  function describe() {
    const role = +level.value
    const visibility = role === 4 ? L('编辑', 'edit') : role === 2 ? L('评论', 'comment on') : L('查看', 'view')
    const scope = [
      L('当前页', 'This page'),
      checked(children) && L('可继承的子页','inheriting subpages'),
      checked(rows) && L('源数据库记录','source records'),
      role === 4 && checked(uploads) && L('允许上传','uploads enabled'),
    ].filter(Boolean).join(L('、', ', '))
    caption.textContent = L('链接选项 · ', 'Link settings · ') + labels[role]
    subtitle.textContent = link && !live
      ? L('原链接已过期。重新发布会生成新链接。', 'The previous link expired. Republish to get a new one.')
      : generalLive
        ? L('尚未发布。共享中的页面链接已开放。', 'Not published. General link access is enabled.')
        : L('尚未发布。确认后将生成公开链接。', 'Not published. Confirm to create a public link.')
    note.textContent = L('确认发布后，持有公开链接的任何人无需登录即可' + visibility + '。范围包括' + scope + '。',
      'Anyone with the public link can ' + visibility + ' without signing in. ' + scope + '.')
  }
  advanced.addEventListener('change', describe)
  describe()
  if (liveLink) {
    settings.append(
      div('bl-publish-live',icon('globe',17),flex(L('已发布到网络','Published to web'))),
      clip(location.origin + workspaceBase + '/s/' + liveLink.code + '/', L('复制公开链接', 'Copy public link')),
      sub(L('当前链接 · ', 'Active link · ') + labels[liveLink.role] +
        (expires ? L(' · 截止 ', ' · Expires ') + prettyTime(liveLink.expires, true) : L(' · 长期有效', ' · Never expires'))),
      advanced,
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
    publishPreview(p.id), publish, div('bl-publish-note', icon('info',14), note), advanced,
  )
  return settings
}
