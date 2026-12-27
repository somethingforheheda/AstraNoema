import { generalAccess } from './general-access'
import { openPortraitEditor } from './portrait-editor'
import { openSettings } from './features'
import { S, title, change, undo } from '../public/state.js'
import { clone, normalizeColumnGroups, same, sameBlockSlot, trashed, uid } from '../public/model.js'
import { plain } from '../public/rich.js'
import { animateUI, flashCopied } from '../public/motion.js'
import {
  h,
  icon,
  append,
  div,
  span,
  btn,
  grow,
  line,
  modal,
  modalHead,
  closeModal,
  isModal,
  hasPop,
  field,
  input,
  note,
  toast,
  copyText,
  confirmAction,
  fail,
  prettyTime,
  label,
  L,
} from '../public/ui.js'
import { send, workspaceBase, type Person, type Page, type Block, type Data, type Space } from './net'
import {
  row,
  stack,
  sub,
  flex,
  button,
  action,
  quiet,
  badge,
  person,
  personChoice,
  avatar,
  box,
  tabBox,
  chooser,
  levels,
  labels,
  kinds,
  check,
  clip,
  write,
  clean,
} from './widgets'

// A response belongs only to the form that sent it. An old animation or a
// new dialog for the same page must not receive the result or its error.
async function inDialog<T>(field: HTMLElement, request: () => Promise<T>, valid = () => true) {
  const dialog = field.closest('.modal')
  const current = () => dialog && dialog.contains(field) &&
    dialog === document.querySelector('#dialog > .dim:last-child .modal') && valid()
  if (!current()) return
  try {
    const result = await request()
    if (current()) return result
  } catch (err) {
    if (current()) throw err
  }
}

export function invite(page?: Page, team?: Space) {
  const admin = S.team.admin
  const guestHelp = L(
    '只能访问明确分享的页面和允许继承的子页面。',
    'Can only access explicitly shared pages and inherited subpages.',
  )
  const memberHelp = L(
    '可创建私人笔记，默认无权访问其他人的私人页面。',
    'Can create private notes. Other members’ private pages are inaccessible by default.',
  )
  const mode = chooser(
    page && admin
      ? [
          ['guest', L('仅此页访客', 'Guest for this page'), { icon: 'person', description: L('仅能访问授权的页面和子页面', 'Can only access granted pages and subpages') }],
          ['member', L('工作区成员', 'Workspace member'), { icon: 'people', description: L('可以创建私人笔记，参与团队协作', 'Can create private notes and collaborate') }],
        ]
      : [[page ? 'guest' : 'member', page ? L('页面访客', 'Page guest') : L('工作区成员', 'Workspace member')]],
    page ? 'guest' : 'member',
    () => {
      output.replaceChildren()
      help.textContent = mode.value === 'guest' ? guestHelp : memberHelp
    },
    L('邀请身份', 'Invite role'),
  )
  const help = sub(page ? guestHelp : memberHelp)
  const output = stack()
  const permission = chooser(
    levels(page?.blocks.some((b) => b.type === 'database') ? [1, 2, 3, 4] : [1, 2, 4]),
    page ? 2 : 4,
    () => output.replaceChildren(),
  )
  const ttl = chooser(
    [
      ['60', L('1 小时', '1 hour'), { icon: 'clock' }],
      ['1440', L('24 小时', '24 hours'), { icon: 'clock' }],
      ['10080', L('7 天', '7 days'), { icon: 'calendar' }],
    ],
    1440,
    () => output.replaceChildren(),
    L('有效期', 'Expires in'),
  )
  const create = action(
    L('生成邀请链接', 'Generate invite link'),
    async () => {
      const fields = [mode, permission, ttl]
      const previous = fields.map(field => field.disabled)
      const sent = { kind: mode.value, role: Number(permission.value), minutes: Number(ttl.value) }
      fields.forEach(field => { field.disabled = true })
      let r
      try {
        r = await inDialog(output, () => send('invite', { page: page?.id, team: team?.id, ...sent }))
      } finally {
        fields.forEach((field, i) => { field.disabled = previous[i] })
      }
      if (!r) return
      if (mode.value !== sent.kind || +permission.value !== sent.role || +ttl.value !== sent.minutes) {
        output.replaceChildren(sub(L(
          '已按之前的选项生成邀请。可在成员管理中查看或撤销。',
          'The invitation was created with the previous options. Review or revoke it in Members.',
        )))
        return
      }
      output.replaceChildren(
        clip(location.origin + workspaceBase + '/#join=' + r.code),
        sub(L('一次有效，请通过私密渠道发送。可在成员管理中撤销。', 'Send this single-use link privately. You can revoke it in Members.')),
      )
    },
    'link',
  )
  box(
    page
      ? L('邀请访问「' + title(page) + '」', 'Invite to "' + title(page) + '"')
      : team
        ? L('邀请加入「' + team.name + '」', 'Invite to "' + team.name + '"')
        : L('邀请成员', 'Invite members'),
    [
      row(
        field(L('身份', 'Role'), mode),
        page || team ? field(L('权限', 'Access'), permission) : null,
        field(L('有效期', 'Expires'), ttl),
      ),
      help,
      create,
      output,
    ],
    quiet(
      L('返回', 'Back'),
      () => (page ? share(page) : members()),
      'back',
    ),
  )
}
export function makePrivate(p: Page, access = S.team.access, cancel?: () => void) {
  confirmAction(
    L('将「' + title(p) + '」设为私人页面？', 'Make "' + title(p) + '" private?'),
    L(
      '将移除本页的成员和群组授权，撤销待使用的邀请，并关闭公开链接。' +
        (p.parent ? '本页也将停止继承父页面权限。' : '') +
        '继承本页权限的子页面会随之更新，子页面的独立授权会保留。',
      'Removes member and group grants, revokes pending invites, and turns off the public link.' +
        (p.parent ? ' Also stops inheriting parent access.' : '') +
        ' Inheriting subpages update automatically. Explicit subpage grants remain.',
    ),
    async () => {
      await write('make-private', { page: p.id, access })
      toast(L('已停止共享此页', 'Stopped sharing this page'))
    },
    L('停止共享', 'Stop sharing'),
    true,
    cancel,
  )
}

let pendingShare: { key: string; active: () => boolean; cancel: () => void } | undefined

// Visit and session changes also invalidate sidebar history reads, even on A → B → A.
let historyVisit = 0

export function cancelShareRead() {
  historyVisit++
  pendingShare?.cancel()
}

export async function share(p: Page, selected = '', initial = '共享') {
  // The sidebar can intentionally open another page. Track the current visit
  // separately from the requested target, including a return to the same URL.
  const page = p.id, team = S.team, origin = S.pageId, peek = S.peekId
  const key = JSON.stringify([page, selected, initial])
  if (pendingShare?.key === key && pendingShare.active()) return
  cancelShareRead()
  const controller = new AbortController()
  const observer = new MutationObserver(cancel)
  const task = { key, active, cancel }
  function active(): boolean {
    if (observer.takeRecords().length) cancel()
    const target = S.doc?.pages[page]
    return pendingShare === task && S.team === team && !team.ended &&
      S.pageId === origin && S.peekId === peek && !!target && !trashed(S.doc, target)
  }
  function cancel() {
    if (pendingShare === task) pendingShare = undefined
    observer.disconnect()
    controller.abort()
  }
  pendingShare = task
  // Only observe changes of the dialog or peek itself, not typing within it.
  for (const root of document.querySelectorAll('#dialog, #peek')) observer.observe(root, { childList: true })
  try {
    await openShare(p, selected, initial, active, controller.signal)
  } catch (error) {
    if (active()) fail(error)
  } finally {
    observer.disconnect()
    if (pendingShare === task) pendingShare = undefined
  }
}

async function openShare(p: Page, selected: string, initial: string, activeRead: () => boolean, signal: AbortSignal) {
  await clean()
  if (!activeRead()) return
  p = S.doc.pages[p.id]
  const copyPage = (web = false) => button(web ? L('复制链接', 'Copy link') : L('复制内部链接', 'Copy internal link'), (b: HTMLElement) => { copyText(location.origin + workspaceBase + '/#/' + p.id); flashCopied(b) }, 'btn border', 'link')
  if (S.team.role(p) < 5 || !S.team.info.canCreate) {
    const access = await send('my-access', { page: p.id }, undefined, signal)
    if (!activeRead()) return
    p = S.doc.pages[p.id]
    box(L('共享「' + title(p) + '」', 'Share "' + title(p) + '"'), [
      row(avatar(S.team.info.user), flex(S.team.info.user.name + L('（我）', ' (You)')), badge(labels[access.role])),
      ...access.why.map(([why, level]: [string, number]) => row(flex(why), labels[level])),
      sub(L('内部链接仅供已获得权限的账号使用。', 'Internal links only work for accounts with access.')),
    ], [
      access.role < 4 ? access.pending ? badge(L('已申请编辑权限', 'Edit access requested')) : action(
        L('申请编辑权限', 'Request edit access'),
        async (button: HTMLElement) => {
          if (!await inDialog(button, () => send('request', { page: p.id, edit: true }))) return
          closeModal()
          toast(L('已向页面所有者申请编辑权限', 'Requested edit access from page owner'))
        },
      ) : null,
      copyPage(),
    ])
    return
  }
  const page = p.id,
    meta = await send('sharing', { page }, undefined, signal)
  if (!activeRead()) return
  p = S.doc.pages[page]
  if (S.team.role(p) < 5 || !S.team.info.canCreate) return
  const own = S.team.info.owners[page]
  const link = meta.public
  const people: Person[] = meta.people
  const owners = people.filter((x) => x.id === meta.owner)
  const groups: Space[] = S.team.info.spaces
  const all = [
    ...people.filter((u) => u.id !== meta.owner).map((u) => personChoice(u, L('成员与访客', 'Members & guests'))),
    ...groups
      .filter((g) => g.role)
      .map(
        (g) =>
          [
            g.id,
            g.name,
            {
              group: L('团队与群组', 'Teamspaces & groups'),
              icon: g.kind === 'space' ? 'home' : 'people',
              description: g.kind === 'space' ? L('团队空间', 'Teamspace') : L('群组', 'Group'),
            },
          ] as const,
      ),
  ]
  let active = initial
  const back = () => {
    if (S.doc.pages[page]) void share(S.doc.pages[page], '', active)
  }
  const set = async (cmd: string, args: Data) => {
    const dialog = document.querySelector<HTMLElement>('#dialog .bl-share-dialog')
    const controls = dialog?.querySelectorAll<HTMLElement>('.modal-body, .modal-foot')
    controls?.forEach(el => { el.inert = true })
    dialog?.setAttribute('aria-busy', 'true')
    try {
      await write(cmd, { page, ...args })
      if (dialog && !dialog.closest('#dialog')) return
      if (S.doc.pages[page] && S.team.role(p) === 5) await share(S.doc.pages[page], '', active)
      else closeModal()
    } finally {
      controls?.forEach(el => { el.inert = false })
      dialog?.removeAttribute('aria-busy')
    }
  }
  const canRecord = !!p.blocks.find((b) => b.type === 'database')
  const opts = (full = false, remove = false) =>
    levels([...(remove ? [0] : []), 1, 2, ...(canRecord ? [3] : []), 4, ...(full ? [5] : [])])
  // Guests who request access through an inherited grant can also appear
  // in the new-grant picker. They have the same ceiling as existing guests.
  const allowFull = (id: string) => people.find(u => u.id === id)?.kind !== 'guest'
  const permissionFor = (id: string, value = '1') => {
    const full = allowFull(id)
    return chooser(opts(full), !full && value === '5' ? '1' : value, () => {})
  }
  let permission = permissionFor(selected)
  const lookup = chooser(
    [['', L('选择成员、群组或团队', 'Select member, group, or teamspace'), { placeholder: true, icon: 'people' }], ...all.filter(x => !meta.grants[x[0]])],
    selected,
    (id: string) => {
      const next = permissionFor(id, permission.value)
      permission.replaceWith(next)
      permission = next
      grant.disabled = !id
    },
    L('成员与群组', 'Members & groups'),
    L('搜索成员、群组或团队…', 'Search members, groups, or teamspaces…'),
  )
  const grant = action(
    L('添加', 'Add'),
    () => {
      if (!lookup.value) throw Error(L('请先选成员或群组', 'Select a member or group first'))
      return set('grant', { target: lookup.value, role: +permission.value })
    },
  )
  grant.disabled = !lookup.value
  const list = div('bl-stack bl-share-list')
  for (const u of owners) list.append(row(avatar(u), flex(u.name), badge(L('页面所有者', 'Page owner'))))
  for (const [id, role] of Object.entries(meta.grants)) {
    if (id === 'members') continue
    const u = people.find((x) => x.id === id)
    const t = u?.name || all.find((x) => x[0] === id)?.[1] || L('团队', 'Team')
    list.append(
      row(
        flex(u ? person(u) : t),
        chooser(
          opts(allowFull(id), true),
          role,
          (v: string) => set('grant', { target: id, role: +v }),
          L(t + ' 的权限', 'Access for ' + t),
        ),
      ),
    )
  }
  for (const id of meta.requests) {
    const u = people.find((x) => x.id === id)
    const edit = meta.editRequests.includes(id)
    if (u)
      list.prepend(
        row(
          flex(person(u)),
          badge(edit ? L('申请编辑', 'Edit request') : L('申请访问', 'Access request')),
          quiet(
            L('拒绝', 'Decline'),
            () => set('dismiss-request', { target: id }),
          ),
          button(edit ? L('允许编辑', 'Allow edit') : L('允许查看', 'Allow view'), () => set('grant', { target: id, role: edit ? 4 : 1 })),
        ),
      )
  }
  const everyone = chooser(
    [['0', L('无额外授权', 'No extra access'), { icon: 'lock', description: L('按个人、群组和继承权限访问', 'Access by individual, group, and inherited grants') }], ...opts(true)],
    meta.grants.members || 0,
    (v: string) => {
      const role = Number(v)
      if (!role) return set('grant', { target: 'members', role })
      confirmAction(
        L('授权给工作区全体成员？', 'Grant access to everyone in the workspace?'),
        L(
          '所有当前和以后加入的成员都将获得「' + title(p) + '」的' + labels[role] + '权限。访客需单独邀请。',
          'Set permissions for all current and future members of this workspace to “' + labels[role] + '” on “' + title(p) + '”. Invite guests separately.',
        ),
        () => set('grant', { target: 'members', role }),
        L('确认授权', 'Grant access'),
        false,
        back,
      )
    },
    L('工作区全体成员的权限', 'Workspace members access'),
  )
  const common = stack()
  const publish = stack()
  let publicRevision = 0
  publish.addEventListener('change', () => { publicRevision++ })
  const generalLive = meta.general?.expires > Date.now()
  const general = own ? generalAccess({
    page: p, grant: meta.general, access: meta.access,
    alsoPublished: link?.expires > Date.now(),
    grantedToWorkspace: !!(meta.grants.members || meta.space),
    preview: (field, records) => {
      const revision = ++publicRevision
      const current = () => revision === publicRevision
      return inDialog(field, async () => {
        await clean()
        if (current() && field.isConnected)
          return send('public-preview', { page, role: 1, children: false, records, uploads: false, general: true })
      }, current)
    },
    save: args => set('web-link', args),
  }) : null
  if (p.parent && !p.db && own)
    common.append(check(L('继承父页面的访问权限', 'Inherit parent page access'), meta.inherit, (on: boolean) => set('inherit', { on })))
  if (own && !p.parent && !p.db && groups.some((g) => g.kind === 'space' && g.role >= 4)) {
    common.append(
      row(
        flex(L('页面归属', 'Page location')),
        chooser(
          [
            ['', L('个人空间', 'Private'), { icon: 'lock' }],
            ...groups
              .filter((g) => g.kind === 'space' && g.role >= 4)
              .map((g) => [g.id, g.name, { icon: 'home' }]),
          ],
          meta.space || '',
          async (space: string) => {
            const check = await send('move-preview', { page, space })
            box(
              L('移动页面前核对权限', 'Review access changes before moving'),
              [
                sub(L('下面是当前页面的变化。继承权限的子页会随之更新。', 'Changes for this page are shown below. Inheriting subpages update accordingly.')),
                ...check.changes.map((x: Data) =>
                  row(flex(x.name), badge(labels[x.old]), icon('arrow', 15), badge(labels[x.role])),
                ),
                check.changes.length ? null : sub(L('其他成员的访问权限保持不变。', 'Access for other members remains unchanged.')),
              ],
              [
                quiet(
                  L('返回', 'Back'),
                  back,
                ),
                action(
                  L('移动页面', 'Move page'),
                  () => set('move-space', { space, access: check.access }),
                ),
              ],
            )
          },
          L('归属空间', 'Teamspace'),
        ),
      ),
    )
  }
  if (canRecord)
    for (const b of p.blocks.filter((b) => b.type === 'database' && S.team.info.dbRoles[b.db] === 5)) {
      const origin = S.doc.pages[S.doc.dbs[b.db]?.page]
      if (origin)
        common.append(
          button(
            L('记录与属性权限 · ', 'Record & property access · ') + (S.doc.dbs[b.db]?.title || L('数据库', 'Database')),
            () => rules(origin, b.db),
            'btn border',
            'table',
          ),
        )
    }
  if (own) {
    common.append(
      check(L('禁止内置 AI 发送此页及子页内容', 'Block built-in AI from sending this page & subpages'), !!meta.aiPrivate, (deny: boolean) =>
        set('ai-policy', { deny }),
      ),
      sub(L('限制从文档、来源选择器及自动任务发起的模型请求。', 'Restricts model requests from editor, source picker, and automations.')),
    )
    const live = link && link.expires > Date.now()
    const expires = live && link.expires < 253402300799000
    const level = chooser(
      [
        ['0', L('不公开', 'Not public'), { icon: 'lock', description: L('仅已获授权的账号可以访问', 'Only authorized accounts can access') }],
        ['1', L('任何人可查看', 'Anyone can view'), { icon: 'eye', description: L('持有链接即可阅读，不能评论或修改', 'Anyone with the link can read') }],
        ['2', L('任何人可评论', 'Anyone can comment'), { icon: 'comment', description: L('持有链接即可阅读、评论和回复', 'Anyone with the link can read and comment') }],
        ['4', L('任何人可编辑', 'Anyone can edit'), { icon: 'pen', description: L('持有链接即可修改内容和调整顺序', 'Anyone with the link can edit content') }],
      ],
      live ? link.role : 0,
      () => draw(),
      L('公开访问权限', 'Public access level'),
    )
    const ttl = chooser(
      [
        ...(expires ? [['keep', L('保留截止日期', 'Keep expiration date'), { icon: 'calendar' }]] : []),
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
    const children = check(L('包含允许继承的子页面', 'Include inheriting subpages'), !!link?.children)
    const rows = check(L('包含页面中的源数据库记录', 'Include source database records on this page'), !!link?.records)
    const uploads = check(L('允许匿名上传附件', 'Allow anonymous file uploads'), !!link?.uploads)
    const checked = (label: HTMLElement) => label.querySelector('input')!.checked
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
      const revision = ++publicRevision
      const current = () => revision === publicRevision
      const summary = await inDialog(settings, async () => {
        await clean()
        if (current() && settings.isConnected) return send('public-preview', { page, ...policy })
      }, current)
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
        () => set('link', { ...policy, scopeHash: summary.scopeHash }),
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
        () => set('link', { role: 0 }),
        L('停止公开', 'Unpublish'),
        true,
        back,
      )
    }
    function draw() {
      settings.replaceChildren()
      if (live) {
        settings.append(
          clip(location.origin + workspaceBase + '/s/' + link.code + '/', L('复制公开链接', 'Copy public link')),
          sub(
            L('当前链接 · ', 'Active link · ') +
              labels[link.role] +
              (expires ? L(' · 截止 ', ' · Expires ') + prettyTime(link.expires, true) : L(' · 长期有效', ' · Never expires')),
          ),
        )
      } else if (!+level.value) {
        settings.append(
          div(
            'bl-publish-hero',
            div('bl-publish-art', icon('globe', 24)),
            h('strong', '', L('发布到网络', 'Publish to web')),
            sub(
              link
                ? L(
                    '原公开链接已过期。重新发布后，持有新链接的人无需登录即可查看「' + title(p) + '」。',
                    'The previous public link expired. Republishing creates a new link so anyone can view "' + title(p) + '" without signing in.',
                  )
                : L(
                    '生成公开链接，持有链接的人无需登录即可查看「' + title(p) + '」，可随时调整权限或停止公开。',
                    'Create a public link so anyone can view "' + title(p) + '" without signing in. You can change access or unpublish anytime.',
                  ),
            ),
            div(
              'bl-publish-points',
              div('bl-publish-point', icon('eye', 14), h('span', '', L('默认仅可查看，也可在上方切换评论或编辑权限', 'View-only by default. Allow comments or editing above.'))),
              div('bl-publish-point', icon('clock', 14), h('span', '', L('支持设置有效期，以及是否包含子页面和数据库记录', 'Set expiration and whether to include subpages and database records'))),
              div('bl-publish-point', icon('shield', 14), h('span', '', L('正式公开前会先核对可见范围，随时可停止公开', 'Review access before publishing. Unpublish anytime.'))),
            ),
            action(
              L('发布到网络', 'Publish to web'),
              () => {
                level.value = '1'
                draw()
                return submit()
              },
            ),
          ),
        )
      } else if (link) settings.append(sub(L('链接已过期。重新开启会生成新链接。', 'Link expired. Enabling again generates a new link.')))
      if (+level.value) {
        const advanced = h('details', { class: 'bl-share-options', open: !live },
          h('summary', '', L('链接选项', 'Link options')),
          stack(
            div('bl-row bl-access-row', flex(L('有效期', 'Expiration')), ttl),
            children,
            rows,
            +level.value === 4 ? uploads : null,
          ))
        settings.append(advanced, sub(L('持有公开链接的人无需登录即可访问。', 'Anyone with the public link can access without signing in.')))
      }
      if (+level.value || live)
        settings.append(
          row(
            live ? button(L('停止公开', 'Unpublish'), stopSharing, 'btn danger') : null,
            live && +level.value ? quiet(
              L('重置链接', 'Reset link'),
              () => submit(true),
              'refresh',
            ) : null,
            grow(),
            +level.value ? action(
              live ? L('保存公开设置', 'Save publish settings') : L('开启公开分享', 'Publish link'),
              () => submit(),
            ) : null,
          ),
        )
    }
    publish.append(div('bl-row bl-access-row', icon('globe', 18), flex(L('公开链接', 'Public link')), level), settings)
    draw()
  }
  if (own && people.some((u) => u.kind !== 'guest' && u.id !== meta.owner)) {
    const select = chooser(
      [
        ['', L('移交页面给…', 'Transfer page to…'), { placeholder: true, icon: 'person' }],
        ...people.filter((u) => u.id !== meta.owner && u.kind !== 'guest').map((u) => personChoice(u)),
      ],
      '',
      () => {},
      L('移交给', 'Transfer to'),
      L('搜索成员…', 'Search members…'),
    )
    common.append(
      row(
        select,
        quiet(
          L('移交', 'Transfer'),
          () => {
            if (select.value)
              confirmAction(
                L('移交页面', 'Transfer page'),
                L('对方将获得页面所有权，当前公开链接会关闭。', 'The recipient will become the page owner and the current public link will be disabled.'),
                () => set('transfer', { target: select.value }),
                L('确认移交', 'Transfer'),
                false,
                back,
              )
          },
        ),
      ),
    )
  }
  const preview = chooser(
    [
      ['', L('以成员身份预览可见范围…', 'Preview access as a member…'), { placeholder: true, icon: 'eye' }],
      ...people.filter((u) => u.id !== S.team.info.user.id).map((u) => personChoice(u)),
    ],
    '',
    async (target: string) => {
      if (!target) return
      const result = await send('preview', { page, target })
      const schema = result.tables.map((t: Data) =>
        stack(
          h('strong', '', t.title || L('数据库', 'Database')),
          sub(t.rows + L(' 条可见记录', ' visible records')),
          row(...t.columns.map((c: Data) => badge(c.name + (c.edit ? '' : L(' · 只读', ' · Read-only'))))),
          sub(t.samples.join(L('、', ', '))),
        ),
      )
      box(
        L(result.name + ' 的可见范围', 'Visible scope for ' + result.name),
        [
          row(flex(title(p)), badge(labels[result.role])),
          ...result.why.map(([reason, level]: [string, number]) => row(flex(reason), labels[level])),
          result.role
            ? sub(L('可见子页面 ' + result.childCount + ' 个', result.childCount + ' visible subpages'))
            : sub(L('此人当前不能访问该页面', 'This member cannot currently access this page')),
          ...schema,
        ],
        quiet(
          L('返回分享', 'Back to share'),
          back,
        ),
      )
    },
    L('预览成员的访问权限', 'Preview member access'),
    L('搜索成员…', 'Search members…'),
  )
  const names = ['共享']
  if (own) names.push('发布')
  if (people.length > 1) common.prepend(preview)
  if (common.childElementCount) names.push('权限设置')
  const shareTabLabel = (tab: string) =>
    tab === '共享' ? L('共享', 'Share') : tab === '发布' ? L('发布', 'Publish') : tab === '权限设置' ? L('权限设置', 'Permissions') : tab
  await tabBox(
    names,
    names.includes(initial) ? initial : '共享',
    () => L('分享「' + title(p) + '」', 'Share "' + title(p) + '"'),
    (tab) => {
      if (active !== tab) publicRevision++
      active = tab
      if (tab === '发布') return { content: publish }
      if (tab === '权限设置') return { content: common }
      return { content: [
        selected ? sub(L('这位成员暂时看不到本页。点击「添加」后才会授予访问权限，之后可在正文中提及。', 'This member cannot see this page yet. Click "Add" to grant access before mentioning them.')) : null,
        div('bl-invite-row', lookup, permission, grant),
        row(
          quiet(
            L('邀请新账号', 'Invite new account'),
            () => invite(p),
            'plus',
          ),
          grow(),
          badge(L('一次性邀请链接', 'One-time invite link')),
        ),
        div('bl-section', L('有权访问的人员和群组', 'People & groups with access')),
        list,
        line(),
        general,
        div('bl-row bl-access-row', icon('people', 18), flex(L('工作区全体成员', 'Everyone in workspace')), everyone),
        p.parent && meta.inherit ? sub(L('同时继承父页面的访问权限', 'Also inherits access from parent page')) : null,
        meta.space ? sub(L('可通过所属团队空间获得访问权限', 'Accessible through its teamspace')) : null,
        link?.expires > Date.now() ? row(
          icon('globe', 17),
          flex(L('已公开 · ', 'Public · ') + labels[link.role]),
          quiet(
            L('管理链接', 'Manage link'),
            () => share(p, '', '发布'),
          ),
        ) : null,
      ], footer: [
        own && !meta.space && !p.db && (
          Object.keys(meta.grants).length ||
          generalLive || link?.expires > Date.now() ||
          meta.hasInvites ||
          (p.parent && meta.inherit && S.team.info.areas[page] && S.team.info.areas[page] !== 'mine')
        ) ?
          button(L('停止共享', 'Stop sharing'), () => makePrivate(p, meta.access, back), 'btn danger') : null,
        grow(), copyPage(generalLive),
      ] }
    },
    'bl-share-dialog',
    shareTabLabel,
  )
}
function rules(p: Page, id: string) {
  const d = S.doc.dbs[id]
  const cfg = structuredClone(S.team.info.rules[id] || { columns: {} })
  const fields = d.columns.filter((c: Data) => c.type === 'person')
  const who = chooser(
    [['', L('不按人员限制', 'No person restriction')], ['@creator', L('按记录创建者', 'By record creator')], ...fields.map((c: Data) => [c.id, c.name])],
    cfg.person || '',
    () => {},
    L('按人员列分配', 'Assign by person column'),
  )
  const assigned = chooser(levels([1, 2, 3, 4]), cfg.assigned || 3, () => {})
  const only = check(L('只让普通成员看到分配给自己的记录', 'Show members only records assigned to them'), cfg.onlyAssigned)
  const cols = stack()
  for (const c of d.columns.filter((c: Data) => c.type !== 'title')) {
    const rule = (cfg.columns[c.id] ??= { default: 4, grants: {} })
    const options = [
      ['0', L('隐藏', 'Hidden'), { icon: 'hidden' }],
      ['1', L('只读', 'Read-only'), { icon: 'eye' }],
      ['4', L('可修改', 'Editable'), { icon: 'pen' }],
    ]
    const users = div('bl-stack')
    const ex = chooser(
      [
        ['', L('添加例外…', 'Add exception…'), { placeholder: true, icon: 'person' }],
        ...S.team.info.people.map((u: Person) => personChoice(u)),
      ],
      '',
      (id: string) => {
        if (id) {
          rule.grants[id] = 4
          ex.value = ''
          draw()
        }
      },
      L('添加 ' + c.name + ' 的例外', 'Add exception for ' + c.name),
      L('搜索成员…', 'Search members…'),
    )
    function draw() {
      users.replaceChildren()
      for (const [id, v] of Object.entries(rule.grants)) {
        users.append(
          row(
            flex(window.boundlessName(id)),
            chooser(options, v, (value: string) => (rule.grants[id] = +value)),
            quiet(
              L('移除', 'Remove'),
              () => {
                delete rule.grants[id]
                draw()
              },
            ),
          ),
        )
      }
    }
    draw()
    cols.append(
      row(
        flex(c.name),
        chooser(options, rule.default, (v: string) => (rule.default = +v), L(c.name + ' 默认权限', 'Default access for ' + c.name)),
        ex,
      ),
      users,
    )
  }
  box(
    L('记录与属性访问权限', 'Record & property access'),
    [
      sub(L('当前数据库的完全访问者可见所有内容。个人例外和其他授权取更宽的权限。', 'Users with full access see everything. Personal exceptions and other grants use the broader permission.')),
      stack(
        row(who, assigned),
        only,
        sub(
          fields.length
            ? L('人员列用于分配权限时，仅完全访问者可以改动该列。', 'When a person column controls access, only users with full access can edit it.')
            : L('新建「人员」属性后，也可以按负责人分配记录。', 'Add a "Person" property to assign records by owner.'),
        ),
      ),
      line(),
      cols,
    ],
    action(
      L('保存权限', 'Save access'),
      async () => {
        await write('rules', {
          page: p.id,
          db: id,
          rules: {
            ...cfg,
            person: who.value,
            assigned: +assigned.value,
            onlyAssigned: !!who.value && only.querySelector('input').checked,
          },
        })
        closeModal()
        toast(L('已更新数据库权限', 'Database access updated'))
      },
    ),
    555,
  )
}
export function members(tab?: string, pendingName?: string) {
  return openSettings(tab, { pendingName })
}

export function memberPanel(
  tab: string,
  info: Data,
  extra: Data,
  pendingName?: string,
  onDone?: () => Promise<void>,
) {
  const t = S.team
  const content = stack()
  const again = async (cmd: string, m: Data) => {
    await write(cmd, m)
    if (onDone) await onDone()
    else await members(tab)
  }
  const self = info.people?.find((person: Person) => person.id === t.info.user.id) || t.info.user
  const people: Person[] = info.people || []
  if (tab === '成员') {
    content.append(
      row(
        flex(sub(L('按邀请加入 · ' + people.length + ' 个账号', 'Invite-only · ' + people.length + (people.length === 1 ? ' account' : ' accounts')))),
        t.admin ? action(
          L('邀请成员', 'Invite members'),
          () => invite(),
          'plus',
        ) : null,
      ),
    )
    for (const u of people) {
      const el = row(flex(person(u)))
      if (u.id === self.id) el.append(badge(L('我', 'You')))
      if (u.disabled) el.append(badge(L('已停用', 'Disabled')))
      if (self.kind === 'owner' && u.id !== self.id) {
        el.append(
          chooser(
            [
              ['admin', L('管理员', 'Admin'), { icon: 'shield' }],
              ['member', L('成员', 'Member'), { icon: 'people' }],
              ['guest', L('访客', 'Guest'), { icon: 'person' }],
            ],
            u.kind,
            (kind: string) =>
              confirmAction(
                L('变更身份', 'Change role'),
                L(u.name + ' 将成为' + kinds[kind] + '。', u.name + ' will become ' + kinds[kind] + '.'),
                () => again('role', { user: u.id, kind }),
                L('确认', 'Confirm'),
              ),
            L(u.name + ' 的身份', 'Role for ' + u.name),
          ),
        )
      }
      if (
        t.admin &&
        u.id !== self.id &&
        u.kind !== 'owner' &&
        (self.kind === 'owner' || u.kind !== 'admin')
      ) {
        el.append(
          quiet(
            u.disabled ? L('恢复', 'Restore') : L('停用', 'Disable'),
            () =>
              confirmAction(
                L('更改账号状态', 'Change account status'),
                u.disabled
                  ? L('恢复账号访问权限。', 'Restore access for this account.')
                  : L('将立即结束此账号的会话。', 'This immediately signs out all active sessions for this account.'),
                () => again('disable', { user: u.id, disabled: !u.disabled }),
                L('确认', 'Confirm'),
              ),
          ),
        )
      }
      content.append(el)
    }
    if (info.invites.length) content.append(line(), label(L('有效邀请', 'Active invites')))
    for (const inv of info.invites)
      content.append(
        row(
          flex(kinds[inv.kind] + ' · ' + labels[inv.role], sub(L('截至 ', 'Expires ') + prettyTime(inv.expires, true))),
          quiet(
            L('撤回', 'Revoke'),
            () => again('revoke-invite', { id: inv.id }),
          ),
        ),
      )
  } else if (tab === '团队与群组') {
    if (t.info.canCreate)
      content.append(button(L('创建团队空间或群组', 'Create teamspace or group'), () => spaceEditor(undefined, people), 'btn border', 'plus'))
    const visNames: Record<string, string> = {
      private: L('私密', 'Private'),
      open: L('开放', 'Open'),
      closed: L('申请加入', 'Request to join'),
    }
    for (const sp of info.spaces as Space[]) {
      const node = row(
        flex(
          sp.name,
          sub(
            (sp.kind === 'group' ? L('群组', 'Group') : L('团队空间', 'Teamspace')) +
              ' · ' +
              (visNames[sp.visibility] || sp.visibility),
          ),
        ),
      )
      if (sp.admin)
        node.append(
          button(
            sp.requests.length
              ? L('管理 · ' + sp.requests.length + ' 个申请', 'Manage · ' + sp.requests.length + ' requests')
              : L('管理', 'Manage'),
            () => spaceEditor(sp, people),
          ),
        )
      if (!sp.role && sp.visibility === 'closed')
        node.append(
          sp.requested
            ? quiet(
                L('撤回申请', 'Cancel request'),
                () => again('dismiss-space', { id: sp.id, user: self.id }),
              )
            : button(L('申请加入', 'Request to join'), () => again('request-space', { id: sp.id })),
        )
      if (!sp.role && sp.visibility === 'open')
        node.append(button(L('加入', 'Join'), () => again('join-space', { id: sp.id })))
      if (sp.role && sp.owner !== self.id)
        node.append(
          quiet(
            L('退出', 'Leave'),
            () => again('leave', { id: sp.id }),
          ),
        )
      content.append(node)
    }
  } else if (tab === '账号') {
    const name = input(pendingName ?? self.name, L('显示名称', 'Display name'), null, { maxlength: 36 })
    const pw = input('', L('当前密码', 'Current password'), null, { type: 'password', autocomplete: 'current-password' })
    const next = input('', L('新密码，至少 12 个字符', 'New password, at least 12 characters'), null, { type: 'password', autocomplete: 'new-password' })
    const openPortrait = () =>
      openPortraitEditor(self, () => void members('账号', name.value === self.name ? undefined : name.value))
    content.append(
      row(
        h(
          'button',
          {
            class: 'btn bl-profile-picture',
            type: 'button',
            'aria-label': L('编辑头像', 'Edit avatar'),
            onclick: openPortrait,
          },
          avatar(self),
        ),
        flex(h('strong', '', L('头像', 'Avatar')), sub(L('挑选一个角色、自由搭配或上传照片', 'Pick a character, customize a portrait, or upload a photo'))),
        button(L('更换头像', 'Change avatar'), openPortrait, 'btn border', 'pen'),
      ),
      line(),
      row(
        flex(field(L('显示名称', 'Display name'), name)),
        button(L('保存', 'Save'), () => again('profile', { name: name.value })),
      ),
      line(),
      h(
        'details',
        'bl-form-section',
        h('summary', '', L('修改密码', 'Change password')),
        stack(
          field(L('当前密码', 'Current password'), pw),
          field(L('新密码', 'New password'), next),
          button(L('修改密码并退出其他设备', 'Update password & sign out other devices'), async () => {
            await send('password', { old: pw.value, password: next.value })
            location.reload()
          }),
        ),
      ),
      line(),
      button(L('退出登录', 'Sign out'), () => t.logout(), 'btn danger', 'external'),
    )
  } else if (tab === '设备') {
    for (const item of info.sessions) {
      content.append(
        row(
          flex(div('bl-clamp', item.agent || L('未知设备', 'Unknown device')), sub(prettyTime(item.issued, true))),
          item.current ? badge(L('当前设备', 'Current device')) : button(L('注销', 'Sign out'), () => again('revoke-session', { id: item.id })),
        ),
      )
    }
  } else if (tab === '活动') {
    const actions: Data = {
      'ai-policy': L('调整页面 AI 权限', 'Updated page AI policy'),
      'ai-approve': L('确认代理操作', 'Approved agent action'),
      'ai-undo': L('撤销代理操作', 'Undid agent action'),
      accept: L('接受邀请', 'Accepted invite'),
      'request-space': L('申请加入团队', 'Requested to join teamspace'),
      'dismiss-space': L('处理加入申请', 'Reviewed join request'),
      'transfer-space': L('移交团队', 'Transferred teamspace'),
      'remove-space': L('解散团队', 'Deleted teamspace'),
      'api-create': L('创建个人令牌', 'Created API token'),
      invite: L('创建邀请', 'Created invite'),
      link: L('调整公开链接', 'Updated public link'),
      'web-link': L('更改通用访问权限', 'Updated general access'),
      membership: L('调整团队成员', 'Updated teamspace membership'),
      role: L('更改身份', 'Changed member role'),
      disable: L('更改成员状态', 'Changed account status'),
      grant: L('调整页面授权', 'Updated page access'),
      rules: L('调整数据库权限', 'Updated database permissions'),
      transfer: L('移交页面', 'Transferred page'),
      profile: L('更新资料', 'Updated profile'),
      'portrait-save': L('更换头像', 'Updated avatar'),
      inherit: L('更改继承', 'Changed inheritance'),
      'move-space': L('移动空间', 'Moved teamspace'),
      leave: L('退出空间', 'Left teamspace'),
      join: L('加入空间', 'Joined teamspace'),
    }
    for (const e of extra.entries)
      content.append(
        row(flex(e.name + ' · ' + (actions[e.action] || e.action)), sub(prettyTime(e.stamp, true))),
      )
  }
  if (!content.children.length) content.append(sub(L('暂无记录', 'No records yet')))
  return { content }
}
function spaceEditor(sp: Space | undefined, people: Person[]) {
  const kind = chooser(
    [
      ['space', L('团队空间', 'Teamspace'), { icon: 'home' }],
      ['group', L('群组', 'Group'), { icon: 'people' }],
    ],
    sp?.kind || 'space',
    () => {},
    L('类型', 'Type'),
  )
  const name = input(sp?.name || '', L('名称', 'Name'))
  const visibility = chooser(
    [
      ['private', L('私密', 'Private'), { icon: 'lock', description: L('仅参与者可见', 'Visible only to members') }],
      ['closed', L('可见', 'Closed'), { icon: 'eye', description: L('需要申请加入', 'Requires approval to join') }],
      ['open', L('开放', 'Open'), { icon: 'globe', description: L('工作区成员可直接加入', 'Any workspace member can join') }],
    ],
    sp?.visibility || 'private',
    () => {},
    L('加入方式', 'Visibility'),
  )
  const def = chooser(levels([1, 2, 4]), sp?.default_role || 4, () => {}, L('新成员默认权限', 'Default member access'))
  const rows = stack()
  if (sp) {
    const refresh = async (cmd: string, data: Data = {}) => {
      await write(cmd, { id: sp.id, ...data })
      await members('团队与群组')
    }
    for (const id of sp.requests) {
      const pending = people.find((u) => u.id === id)
      if (pending)
        rows.append(
          row(
            flex(person(pending)),
            badge(L('申请加入', 'Requested')),
            quiet(
              L('拒绝', 'Decline'),
              () => refresh('dismiss-space', { user: id }),
            ),
            action(
              L('允许', 'Approve'),
              () => refresh('membership', { user: id, role: sp.default_role }),
            ),
          ),
        )
    }
    for (const u of people.filter((u) => !u.disabled && u.kind !== 'guest' && u.id !== sp.owner)) {
      rows.append(
        row(
          flex(person(u)),
          chooser(
            levels([0, 1, 2, 4]),
            sp.users[u.id] || 0,
            async (role: string) => {
              await write('membership', { id: sp.id, user: u.id, role: +role })
              toast(L('已修改成员权限', 'Member access updated'))
            },
            L(u.name + ' 的权限', 'Access for ' + u.name),
          ),
        ),
      )
    }
    if (S.team.admin) rows.append(button(L('通过邀请链接添加新成员', 'Add new member via invite link'), () => invite(undefined, sp)))
    if (sp.owner === S.team.info.user.id) {
      const targets = people.filter((u) => u.id !== sp.owner && sp.users[u.id] && !u.disabled)
      if (targets.length)
        rows.append(
          chooser(
            [
              ['', L('移交管理权…', 'Transfer ownership…'), { placeholder: true, icon: 'person' }],
              ...targets.map((u) => personChoice(u)),
            ],
            '',
            (id: string) => {
              if (id)
                confirmAction(
                  L('移交管理权', 'Transfer ownership'),
                  L('此成员将管理空间的设置和成员。', 'This member will manage settings and membership.'),
                  () => refresh('transfer-space', { user: id }),
                  L('移交', 'Transfer'),
                )
            },
            L('移交管理权', 'Transfer ownership'),
            L('搜索成员…', 'Search members…'),
          ),
        )
      rows.append(
        quiet(
          L('解散', 'Delete'),
          () =>
            confirmAction(
              L('解散' + sp.name + '？', 'Delete "' + sp.name + '"?'),
              L('空间内页面保留在各自所有者的个人空间。通过此空间或群组获得的权限会被撤回。', 'Pages remain in their owners’ private spaces. Access granted via this teamspace or group will be revoked.'),
              () => refresh('remove-space'),
              L('解散', 'Delete'),
              true,
            ),
          'trash',
        ),
      )
    }
  }
  box(
    sp ? L('管理' + sp.name, 'Manage ' + sp.name) : L('创建团队空间或群组', 'Create teamspace or group'),
    [
      row(sp ? null : field(L('类型', 'Type'), kind), flex(field(L('名称', 'Name'), name))),
      row(field(L('可见性', 'Visibility'), visibility), field(L('默认权限', 'Default access'), def)),
      sub(L('团队空间可以放置共享页面。群组用于一次性分配页面权限。', 'Teamspaces hold shared pages. Groups let you grant page access all at once.')),
      rows,
    ],
    [
      quiet(
        L('返回', 'Back'),
        () => members('团队与群组'),
      ),
      action(
        L('保存', 'Save'),
        async () => {
          await write('space', {
            id: sp?.id,
            name: name.value,
            visibility: visibility.value,
            kind: sp?.kind || kind.value,
            role: +def.value,
          })
          await members('团队与群组')
        },
      ),
    ],
    560,
  )
}
function historyBlockText(b: any) {
  if (b.type === 'database') return '▦ ' + (S.doc.dbs[b.db]?.title || L('数据库', 'Database'))
  if (b.type === 'page' || b.type === 'link') return '↗ ' + (S.doc.pages[b.page]?.title || L('子页面', 'Subpage'))
  if (b.type === 'divider') return '────────'
  if (b.type === 'table') return (b.cells || []).map((r: string[]) => r.map(plain).join('  │  ')).join('\n')
  if (b.media) return '⧉ ' + (b.media.name || L('附件', 'Attachment')) + (b.caption ? ' · ' + b.caption : '')
  if (b.type === 'bookmark') return b.name || b.url || L('网页书签', 'Web bookmark')
  const prefix = b.type === 'todo' ? (b.checked ? '✓ ' : '□ ') : b.type === 'bullet' ? '• ' : b.type === 'quote' ? '▎' : ''
  return prefix + plain(b.html || '')
}
function historyBlockLine(b: any, text: string) {
  if (b.type === 'divider') return h('hr')
  const name =
    b.type === 'database'
      ? 'table'
      : ['page', 'link'].includes(b.type)
        ? 'arrowUpRight'
        : b.media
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
function restoredBlocks(current: Block[], history: Block[]) {
  const container = (b: Block) => b.type === 'database' || b.type === 'page'
  const stillPresent = new Map(current.filter(container).map((b) => [b.id, b]))
  const used = new Set(stillPresent.keys())
  const next: Block[] = []
  const ratios = new Map<string, number>()
  const ancestors: number[] = []
  let previous: Block | undefined
  for (const slot of history) {
    // A removed parent ends its previous sibling's subtree even when it
    // contributes no block. Count only retained ancestors in the same column.
    if (!sameBlockSlot(previous, slot)) ancestors.length = 0
    const depth = slot.depth || 0
    while (ancestors.length && ancestors.at(-1)! >= depth) ancestors.pop()
    previous = slot
    if (slot.columns && Number.isFinite(slot.columnRatio) && !ratios.has(slot.columns))
      ratios.set(slot.columns, slot.columnRatio)
    let block: Block
    if (container(slot)) {
      const match = stillPresent.get(slot.id)
      if (!match || match.type !== slot.type || match.db !== slot.db || match.page !== slot.page) continue
      stillPresent.delete(slot.id)
      // Restore the historical position, never the historical view or source.
      block = clone(match)
      for (const key of ['depth', 'columns', 'side', 'columnRatio', 'columnCount']) {
        if (Object.hasOwn(slot, key)) block[key] = slot[key]
        else delete block[key]
      }
    } else {
      block = clone(slot)
      // An older paragraph may have been converted to a live subpage in place.
      while (used.has(block.id)) block.id = uid()
      used.add(block.id)
    }
    if (depth !== ancestors.length) block.depth = ancestors.length
    ancestors.push(depth)
    next.push(block)
  }
  normalizeColumnGroups(next, ratios)
  // These live containers have no slot in the restored tree. Keep complete
  // columns together, but never let them complete a historical column group.
  const extras = Array.from(stillPresent.values(), (b): Block => clone(b))
  const oldGroups = new Set(next.map((b) => b.columns).filter(Boolean))
  const renamed = new Map<string, string>()
  for (const b of extras) {
    if (b.depth) b.depth = 0
    if (b.columns && oldGroups.has(b.columns)) {
      if (!renamed.has(b.columns)) renamed.set(b.columns, uid())
      b.columns = renamed.get(b.columns)
    }
  }
  normalizeColumnGroups(extras)
  for (const b of [...next, ...extras]) if (!b.columns) {
    delete b.side
    delete b.columnRatio
    delete b.columnCount
  }
  return next.concat(extras)
}
function restoreTeamPageSafe(live: Page, old: Data) {
  const nextBlocks = restoredBlocks(live.blocks || [], old.blocks || [])
  change(
    '恢复页面版本',
    () => {
      for (const k of ['title', 'icon', 'cover', 'position', 'small', 'full', 'font']) {
        if (Object.hasOwn(old, k)) (live as any)[k] = clone(old[k])
        else delete (live as any)[k]
      }
      if (!live.database) live.blocks = nextBlocks.length ? nextBlocks : [{ id: live.blocks?.[0]?.id || 'b1', type: 'text', html: '' }]
      if (live.database && S.doc.dbs[live.blocks[0]?.db]) S.doc.dbs[live.blocks[0].db].title = live.title
    },
    true,
    live,
  )
  toast(L('已恢复页面内容', 'Page restored'), L('撤销', 'Undo'), () => undo())
}
export async function historyPage(p: Page) {
  const team = S.team, id = p?.id
  if (!id || !team || team.public || team.ended || team.info.roles[id] !== 5)
    return toast(L('页面历史仅向完全访问者开放', 'Version history requires full access'))
  if (isModal() || hasPop()) return
  cancelShareRead()
  const visit = historyVisit, origin = S.pageId, peek = S.peekId
  const access = team.access, user = team.info.user.id, workspace = team.info.workspace?.id
  const version = team.versions.pages[id]
  const current = () => historyVisit === visit && S.team === team && !team.ended && !team.public &&
    team.access === access && team.info.user.id === user && team.info.workspace?.id === workspace &&
    S.pageId === origin && S.peekId === peek
  const showing = (panel: HTMLElement) => document.querySelector('#dialog .modal') === panel
  function readable(): Page | undefined {
    const live = S.doc?.pages[id]
    if (current() && team.info.roles[id] === 5 && live && !trashed(S.doc, live)) return live
  }
  if (!readable()) return

  // Listing and previewing only read saved versions. Never flush an editor draft here.
  const controller = new AbortController()
  const observer = new MutationObserver(() => controller.abort())
  for (const root of document.querySelectorAll('#dialog, #peek, #pop')) observer.observe(root, { childList: true })
  const superseded = () => controller.signal.aborted || observer.takeRecords().length || !current()
  let revisions: Data[]
  try {
    const data = await send('history', { page: id }, undefined, controller.signal)
    if (superseded() || !readable()) return
    revisions = data.history || []
    p = S.doc.pages[id]
  } catch (err) {
    if (!superseded()) fail(err)
    return
  } finally {
    observer.disconnect()
  }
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

  function confirmRestore(old: Data) {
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
        const result = await send('history', { page: id, latest: true })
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
      div('modal-body', L('将恢复标题、封面、排版和正文内容，并保留当前已有的子页面、内联数据库、属性和评论。恢复前的内容仍可在版本历史中查看。', 'Restores title, cover, layout, and body content while keeping existing subpages, inline databases, properties, and comments. Previous content remains in version history.')),
      div('modal-foot', btn(null, L('取消', 'Cancel'), () => { if (showing(prompt)) closeModal() }, 'btn border'), submit),
    ], {
      width: 410, title: heading, focus: false,
      close: () => {
        if (!confirmed) queueMicrotask(() => {
          const live = readable()
          if (live && !isModal() && !hasPop()) void historyPage(live)
        })
      },
    })
  }

  async function pick(r: Data, el: HTMLElement) {
    if (!active() || !readable()) return
    const token = ++seq
    const selected = () => token === seq && active() && !!readable()
    const switching = !!preview.querySelector('.version-title')
    for (const other of Array.from(list.children) as Element[]) other.classList.toggle('selected', other === el)
    footer.replaceChildren()
    if (switching) preview.style.opacity = '0.6'
    else preview.replaceChildren(note(L('正在读取版本内容…', 'Loading version…')))
    preview.setAttribute('aria-busy', 'true')
    try {
      const { history: old } = await send('history', { page: id, rev: r.rev })
      if (!selected()) return
      if (old?.id !== id) throw Error(L('历史版本不可用，请重新加载', 'Version unavailable, please reload'))
      preview.style.opacity = ''
      preview.removeAttribute('aria-busy')
      const entries = (old.blocks || []).map((b: any) => ({ b, text: historyBlockText(b) }))
      const meta = (r.name ? r.name + ' · ' : '') + prettyTime(r.stamp, true) + ' · v' + r.rev + (r.label ? ' · ' + r.label : '')
      preview.replaceChildren(
        span('muted', meta),
        h('h2', 'version-title', old.icon || '', old.title || L('无标题', 'Untitled')),
        ...entries.map((x: any) => div('version-block kind-' + x.b.type, historyBlockLine(x.b, x.text))),
      )
      preview.scrollTop = 0
      if (switching) animateUI(preview, [{ opacity: 0.55, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], 165)
      const live = S.doc.pages[id]
      const canRestore = !live.locked && !live.database && r.rev !== latestRev
      append(
        footer,
        btn('duplicate', L('复制纯文本', 'Copy plain text'), (_e: Event, t: HTMLElement) => {
          if (!selected()) return
          copyText([old.title || L('无标题', 'Untitled'), ...entries.map((x: any) => x.text)].join('\n'))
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
        preview.replaceChildren(note((err as Error)?.message || L('读取版本失败', 'Failed to load version')))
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
  await pick(revisions[0], list.firstChild as HTMLElement)
}
