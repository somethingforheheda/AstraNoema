import { accessGuide, accountNotice, entryNotice, liveGuide, otherEntry, publicLevel } from './access-guide'
import { generalAccess } from './general-access'
import {
  readActivityEntries, readMembersInfo, type ActivityInfo, type MembersInfo,
  type InviteResponse, type MyAccessResponse, type SharingResponse, type HistoryRevision,
  type PublicPreviewResponse, type MovePreviewResponse, type AccessPreviewResponse,
  type ShareActionArgs, type MemberActionArgs,
} from './member-data'
import { openPortraitEditor } from './portrait-editor'
import { openSettings } from './features'
import { S, title, viewOwner } from '../public/state.js'
import { trashed } from '../public/model.js'
import { flashCopied } from '../public/motion.js'
import {
  type Option,
  h,
  icon,
  div,
  line,
  closeModal,
  isModal,
  hasPop,
  field,
  input,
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
  personLabel,
  avatar,
  box,
  chooser,
  levels,
  accessSummary,
  labels,
  kinds,
  check,
  clip,
  write,
  watchSession,
  clean,
} from './widgets'

export type { MemberInvite, MemberSession, MembersInfo, ActivityEntry, ActivityInfo } from './member-data'

type DatabaseBlock = Block & { type: 'database'; db: string }

const isDatabaseBlock = (b: Block): b is DatabaseBlock =>
  b.type === 'database' && typeof b.db === 'string' && b.db.length > 0

const dbTitle = (dbId: string): string => {
  const value = S.doc.dbs[dbId]?.title
  return typeof value === 'string' && value ? value : L('数据库', 'Database')
}

const reasonLabel = (reason: string): string =>
  ({
    '页面所有者': L('页面所有者', 'Page owner'),
    '继承父页面': L('继承父页面', 'Inherited from parent page'),
    '所属团队空间': L('所属团队空间', 'Teamspace access'),
    '直接授权': L('直接授权', 'Direct grant'),
    '工作区全体成员': L('工作区全体成员', 'Everyone in workspace'),
    '群组或团队授权': L('群组或团队授权', 'Group or teamspace grant'),
    '记录分配': L('记录分配', 'Assigned record'),
  })[reason] ?? reason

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

export function invite(page?: Page, team?: Space, meta?: SharingResponse) {
  const visit = viewOwner(), session = watchSession()
  const valid = () => session() && (!page || (visit() && !!S.doc?.pages[page.id] &&
    !trashed(S.doc, S.doc.pages[page.id]) && S.team.role(S.doc.pages[page.id]) === 5 && S.team.info.canCreate))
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
  const guide = liveGuide()
  const explain = () => {
    output.replaceChildren()
    if (!page) return
    const role = Number(permission.value)
    guide.replaceChildren(accessGuide(page, { role }))
    if (meta) guide.append(accountNotice(meta, role))
  }
  const permission = chooser(
    levels(team?.default_role === 3 || page?.db || page?.blocks.some((b) => b.type === 'database') ? [1, 2, 3, 4] : [1, 2, 4]),
    page ? 2 : team?.default_role || 4,
    explain,
  )
  explain()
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
      if (!valid()) return
      const fields = [mode, permission, ttl]
      const previous = fields.map(field => field.disabled)
      const sent = { kind: mode.value, role: Number(permission.value), minutes: Number(ttl.value) }
      fields.forEach(field => { field.disabled = true })
      let r: InviteResponse | undefined
      try {
        r = await inDialog(output, () => send<InviteResponse>('invite', { page: page?.id, team: team?.id, ...sent }), valid)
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
      help, page ? guide : null,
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
      '将移除本页的账号和群组授权，撤销待使用的邀请，同时关闭原页通用访问和独立发布链接。' +
        (p.parent ? '本页也将停止继承父页面权限。' : '') +
        '子页独立授权和单独发布的链接会保留。',
      'Removes member and group grants, revokes pending invites, and turns off both general access and the published link.' +
        (p.parent ? ' Also stops inheriting parent access.' : '') +
        ' Independent subpage grants and published links remain.',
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
  if (!p?.id || !S.team || S.team.ended) return
  const page = p.id, team = S.team, origin = S.pageId, peek = S.peekId
  const session = watchSession(team), access = team.access
  const key = JSON.stringify([page, selected, initial])
  if (pendingShare?.key === key && pendingShare.active()) return
  cancelShareRead()
  const controller = new AbortController()
  // Closing a peek navigates immediately, then its inert overlay leaves
  // after the exit animation. Only that exact removal belongs to the past.
  const leaving = !peek && document.querySelector('#peek > .peek-overlay.leaving')
  function changed(records: MutationRecord[]) {
    if (records.some(r => !leaving || r.addedNodes.length || r.removedNodes.length !== 1 ||
        r.removedNodes[0] !== leaving)) cancel()
  }
  const observer = new MutationObserver(changed)
  const task = { key, active, cancel }
  function active(): boolean {
    changed(observer.takeRecords())
    const target = S.doc?.pages[page]
    return pendingShare === task && session() && team.access === access &&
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
  const copyPage = () => button(L('复制页面链接', 'Copy page link'), (b: HTMLElement) => { copyText(location.origin + workspaceBase + '/#/' + p.id); flashCopied(b) }, 'btn border', 'link')
  if (S.team.role(p) < 5 || !S.team.info.canCreate) {
    const access = await send<MyAccessResponse>('my-access', { page: p.id }, undefined, signal)
    if (!activeRead()) return
    p = S.doc.pages[p.id]
    box(L('共享「' + title(p) + '」', 'Share "' + title(p) + '"'), [
      row(avatar(S.team.info.user), flex(S.team.info.user.name + L('（我）', ' (You)')), badge(labels[access.role])),
      ...access.why.map(([why, level]) => row(flex(reasonLabel(why)), labels[level])),
      accessGuide(p, { role: access.role, current: true, heading: L('当前账号权限', 'Current account access') }),
      sub(L('账号权限由个人、群组、工作区和继承授权共同决定。公开链接不会提升账号权限。若已开启通用访问，持原页链接的访客可查看公开范围内的内容。',
        'Personal, group, workspace and inherited grants determine your access. Public links do not upgrade it. With general access enabled, visitors can read the shared scope at the page URL.')),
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
  const session = watchSession(), visit = viewOwner()
  const page = p.id
  const [meta, { shareInvite }, { sharePanel }, { publishPanel }] = await Promise.all([
    send<SharingResponse>('sharing', { page }, undefined, signal),
    import('./share-invite'), import('./share-panel'), import('./share-publish'),
  ])
  if (!activeRead()) return
  p = S.doc.pages[page]
  if (S.team.role(p) < 5 || !S.team.info.canCreate) return
  const own = S.team.info.owners[page]
  const link = meta.public
  // Sharing lists omit account names. Resolve only IDs already present in
  // the current workspace, without querying the site's account directory.
  const localPeople = new Map(S.team.info.people.filter(u => !u.disabled).map(u => [u.id, u]))
  const people: Person[] = meta.people.map((u) =>
    u.username ? u : { ...u, username: localPeople.get(u.id)?.username },
  )
  const owners = people.filter((x) => x.id === meta.owner)
  const groups: Space[] = S.team.info.spaces
  // A co-manager can read a listed group's name without having joined it.
  // Invite choices below continue to require membership.
  const listedGroups = new Map(groups.map(g => [g.id, g]))
  let active = initial
  const back = () => {
    const latest = S.doc?.pages[page]
    if (latest && session() && visit()) void share(latest, '', active)
  }
  const set = async <K extends keyof ShareActionArgs>(cmd: K, args: ShareActionArgs[K]) => {
    if (!visit() || !session() || !S.doc.pages[page] || S.team.role(S.doc.pages[page]) !== 5) return
    const origin = S.pageId
    const dialog = document.querySelector<HTMLElement>('#dialog .bl-share-dialog')
    const controls = dialog?.querySelectorAll<HTMLElement>('.modal-body, .modal-foot')
    controls?.forEach(el => { el.inert = true })
    dialog?.setAttribute('aria-busy', 'true')
    try {
      await write(cmd, { page, ...args })
      // Blocking AI clears the old dialog and chat. Acknowledge only the
      // completed write in the originating account and view.
      if (cmd === 'ai-policy' && session() && S.pageId === origin && S.doc?.pages[page] &&
          S.team.role(S.doc.pages[page]) === 5) toast(L('此页及子页的 AI 权限已更新', 'AI access updated for this page and its subpages'))
      if (!visit() || !session() || (dialog && !dialog.closest('#dialog'))) return
      const latest = S.doc?.pages[page]
      if (latest && S.team.role(latest) === 5) await share(latest, '', active)
      else closeModal()
    } finally {
      controls?.forEach(el => { el.inert = false })
      dialog?.removeAttribute('aria-busy')
    }
  }
  const canRecord = !!p.db || !!S.team.info.records?.[page] || p.blocks.some(b => b.type === 'database')
  const opts = (full = false, remove = false) =>
    levels([...(remove ? [0] : []), 1, 2, ...(canRecord ? [3] : []), 4, ...(full ? [5] : [])])
  // Guests who request access through an inherited grant can also appear
  // in the new-grant picker. They have the same ceiling as existing guests.
  const allowFull = (id: string) => people.find(u => u.id === id)?.kind !== 'guest'
  const invitation = shareInvite({ page: p, selected, meta, groups, back, invite: () => invite(p, undefined, meta) })
  const grant = async (target: string, name: string, role: number, field?: HTMLElement) => {
    const previous = +meta.grants[target] || 0
    if (role === previous) return
    // The picker represents saved access while the preview is loading, after
    // cancellation, and if the authorization changed before confirmation.
    if (field instanceof HTMLButtonElement) field.value = String(previous)
    const lower = role < previous
    const source = field && people.some(u => u.id === target)
    const actual = source ? await inDialog(field, () =>
      send<AccessPreviewResponse>('preview', { page, target, proposedRole: role })) : undefined
    if (source && !actual) return
    if (actual?.access !== undefined && actual.access !== meta.access) {
      back()
      return toast(L('权限已变化，请重新核对', 'Access changed. Review it again.'))
    }
    const effective = actual?.afterRole ?? role
    const others = actual?.why.filter(([why]) => why !== '直接授权') ?? []
    confirmAction(
      L('调整' + name + '的权限？', 'Change access for ' + name + '?'),
      stack(
        div('', name + ' · ' + labels[previous] + ' → ' + (role ? labels[role] : L('移除此授权', 'Remove this grant'))),
        actual ? sub(L('当前有效权限 · ', 'Current effective access · ') + labels[actual.role]) : null,
        ...others.map(([why, level]) => row(flex(reasonLabel(why)), labels[level])),
        accessGuide(p, { role: effective, heading: actual?.afterRole !== undefined
          ? L('调整后账号实际权限 · ', 'Effective account access after change · ') + labels[effective]
          : L('本项授权范围', 'This grant') }),
        accountNotice(meta, effective),
        lower && (otherEntry(meta) || !actual) ? div('bl-rights-note',
          !actual ? L('其他个人、群组或继承授权仍可能提供更高权限。', 'Other grants may still provide more access.') : '',
          entryNotice(meta, 'grant')) : null,
      ),
      () => set('grant', { target, role, expectedAccess: meta.access }), L('确认调整', 'Confirm change'), !role, back,
    )
  }
  const list = div('bl-stack bl-share-list')
  for (const u of owners) {
    const name = u.name + (u.id === S.team.info.user.id ? L('（你）', ' (You)') : '')
    list.append(row(avatar(u), flex(div('truncate', name),
      sub(u.username && u.username !== u.name ? u.username : L('页面所有者', 'Page owner'))),
      div('bl-owner-access', labels[5])))
  }
  for (const [id, role] of Object.entries(meta.grants)) {
    if (id === 'members' || (typeof role !== 'number' && typeof role !== 'string')) continue
    const u = people.find((x) => x.id === id)
    const group = listedGroups.get(id)
    const t = u?.name || group?.name || L('团队', 'Team')
    // A grant is visible to page managers even if its group isn't in
    // their membership scope. Match the invitation picker and the server.
    const editable = !!u || (group?.role ?? 0) > 0
    const access: HTMLElement = editable
      ? chooser(
          opts(allowFull(id), true),
          role,
          (v: string) => grant(id, t, +v, access),
          L(t + ' 的权限', 'Access for ' + t),
        )
      : div({ class: 'bl-owner-access', title: L('仅已加入该团队的页面管理者可调整', 'Only page managers in this team can change access') }, labels[+role])
    list.append(row(flex(u ? person(u) : t), access), div('bl-grant-caption',
      u ? L('个人授权 · ', 'Direct grant · ') : L('群组授权 · ', 'Group grant · '), accessSummary(+role)))
  }
  for (const id of meta.requests) {
    const u = people.find((x) => x.id === id)
    const edit = meta.editRequests.includes(id)
    if (u)
      list.prepend(
        div('bl-row bl-share-request',
          flex(person(u)),
          badge(edit ? L('申请编辑', 'Edit request') : L('申请访问', 'Access request')),
          div('bl-request-actions',
            quiet(L('拒绝', 'Decline'), () => set('dismiss-request', { target: id })),
            button(edit ? L('允许编辑', 'Allow edit') : L('允许查看', 'Allow view'),
              () => set('grant', { target: id, role: edit ? 4 : 1 })),
          ),
        ),
      )
  }
  const everyone = chooser(
    [['0', L('无额外授权', 'No extra access'), { icon: 'lock', description: L('按个人、群组和继承权限访问', 'Access by individual, group, and inherited grants') }], ...opts(true)],
    meta.grants.members || 0,
    (v: string) => grant('members', L('工作区全体成员（含以后加入的成员）', 'All current and future members'), +v, everyone),
    L('工作区全体成员的权限', 'Workspace members access'),
  )
  const common = stack()
  let publish: HTMLElement | undefined
  let publicRevision = 0
  const generalLive = !!meta.general && meta.general.expires > Date.now()
  const general = own ? generalAccess({
    page: p, grant: meta.general, access: meta.access,
    meta,
    grantedToWorkspace: !!(meta.grants.members || meta.space),
    preview: (field, records) => {
      const revision = ++publicRevision
      const current = () => revision === publicRevision
      return inDialog(field, async () => {
        await clean()
        if (current() && field.isConnected)
          return send<PublicPreviewResponse>('public-preview', { page, role: 1, children: false, records, uploads: false, general: true })
      }, current)
    },
    save: args => set('web-link', args),
  }) : null
  if (p.parent && !p.db && own) {
    common.append(check(L('继承父页面的访问权限', 'Inherit parent page access'), meta.inherit, (on: boolean) => set('inherit', { on })),
      sub(L('开启后，允许包含子页的上级发布链接也能访问本页。关闭继承会切断这些入口，保留本页的直接授权和独立链接。',
        'Inheritance also admits parent links that include children. Turning it off keeps direct grants and this page’s own links.')))
  }
  const destinations = groups.filter(g => g.kind === 'space' && g.role >= 4)
  if (own && !p.parent && !p.db && (meta.space || destinations.length)) {
    common.append(
      row(
        flex(L('页面归属', 'Page location')),
        chooser(
          [
            ['', L('个人空间', 'Private'), { icon: 'lock' }],
            ...(meta.space && !destinations.some(g => g.id === meta.space)
              ? [[meta.space, meta.spaceName || groups.find(g => g.id === meta.space)?.name || L('原团队空间', 'Current teamspace'), { icon: 'home' }] as Option]
              : []),
            ...destinations.map<Option>((g) => [g.id, g.name, { icon: 'home' }]),
          ],
          meta.space || '',
          async (space: string) => {
            const check = await inDialog(common, () => send<MovePreviewResponse>('move-preview', { page, space }))
            if (!check) return
            box(
              L('移动页面前核对权限', 'Review access changes before moving'),
              [
                sub(L('下面是当前页面的变化。继承权限的子页会随之更新。', 'Changes for this page are shown below. Inheriting subpages update accordingly.')),
                ...check.changes.map((x) =>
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
    for (const b of p.blocks.filter((b): b is DatabaseBlock => isDatabaseBlock(b) && S.team.info.dbRoles[b.db] === 5)) {
      const origin = S.doc.pages[S.doc.dbs[b.db]?.page]
      if (origin)
        common.append(
          button(
            L('记录与属性权限 · ', 'Record & property access · ') + dbTitle(b.db),
            () => rules(origin, b.db, origin.id === p.id ? people : undefined),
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
    publish = publishPanel({
      page: p, meta, generalLive, back, save: args => set('link',args),
      preview: (field,policy) => {
        const revision = ++publicRevision
        const current = () => revision === publicRevision && visit() && session() && active === '发布'
        return inDialog(field, async () => {
          await clean()
          if (current() && field.isConnected)
            return send<PublicPreviewResponse>('public-preview', { page, ...policy })
        }, current)
      },
    })
    publish.addEventListener('change', () => { publicRevision++ })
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
            const target = people.find((u) => u.id === select.value)
            if (target) {
              const who = personLabel(target)
              confirmAction(
                L('移交页面', 'Transfer page'),
                L(who + ' 将接收此页面及你在其下拥有的子页面和数据库记录。这些页面的公开链接会关闭。', who + ' will own this page and its subpages and database records that you own. Their public links will close.'),
                () => set('transfer', { target: target.id }),
                L('确认移交', 'Transfer'),
                false,
                back,
              )
            }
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
      const result = await inDialog(preview, () => send<AccessPreviewResponse>('preview', { page, target }))
      if (!result) return
      const schema = result.tables.map((t) =>
        stack(
          h('strong', '', t.title || L('数据库', 'Database')),
          sub([t.linked ? L('关联视图', 'Linked view') : L('源数据库', 'Source database'),
            t.role ? labels[t.role] : '', t.rows + L(' 条可见记录', ' visible records'),
            t.edit ? L('可修改获准记录', 'Can edit permitted rows') : L('无可修改的现有记录', 'No editable existing rows'),
            t.add ? L('可新增', 'Can add') : L('不能新增', 'Cannot add')].filter(Boolean).join(' · ')),
          row(...t.columns.map((c) => badge(c.name + (c.edit ? '' : L(' · 只读', ' · Read-only'))))),
          sub(t.samples.join(L('、', ', '))),
        ),
      )
      const chosen = people.find((u) => u.id === target)
      const previewName = personLabel({ name: result.name, username: chosen?.username })
      box(
        L(previewName + ' 的可见范围', 'Visible scope for ' + previewName),
        [
          row(flex(title(p)), badge(labels[result.role])),
          ...result.why.map(([reason, level]) => row(flex(reasonLabel(reason)), labels[level])),
          result.role
            ? sub(L('可见子页面 ' + result.childCount + ' 个', result.childCount + ' visible subpages'))
            : sub(L('这个账号没有本页的内部权限。', 'This account has no internal access to this page.')),
          accessGuide(p, { role: result.role, owner: target === meta.owner, tables: result.tables }),
          accountNotice(meta, result.role),
          ...schema,
        ],
        quiet(
          L('返回共享', 'Back to share'),
          back,
        ),
      )
    },
    L('预览成员的访问权限', 'Preview member access'),
    L('搜索成员…', 'Search members…'),
  )
  if (people.length > 1) common.prepend(preview)
  common.prepend(div('bl-row bl-access-row', icon('people', 18), flex(L('工作区全体成员', 'Everyone in workspace')), everyone),
    sub(meta.grants.members ? accessSummary(meta.grants.members) : L('个人、群组和继承权限仍有效。', 'Direct, group and inherited grants still apply.')))
  const stopSharing = own && !meta.space && !p.db && (
          Object.keys(meta.grants).length ||
          generalLive || (!!link && link.expires > Date.now()) ||
          meta.hasInvites ||
          (p.parent && meta.inherit && S.team.info.areas[page] && S.team.info.areas[page] !== 'mine')
        ) ?
          button(L('停止共享', 'Stop sharing'), () => makePrivate(p, meta.access, back), 'btn danger') : null
  if (stopSharing) common.append(stopSharing)
  const reasons = [...new Set((meta.why ?? []).map(([why]) => reasonLabel(why)))]
  const identity = L('当前账号 · ', 'Your account · ') + labels[5] +
    (reasons.length ? ' · ' + reasons.join(' / ') : '')
  const shared = div('bl-share-main',
    invitation,
    div('bl-grant-summary', div('bl-rights-identity', identity),
      p.locked ? sub(L('当前页已锁定，编辑前需解锁。', 'Unlock the page before editing.')) : null,
      sub(own ? L('可编辑、管理邀请与公开链接。', 'Can edit and manage invitations and public links.') :
        L('可编辑和管理共享，只有页面所有者能管理公开链接。', 'Can edit and share. Only the page owner manages public links.'))),
    list,
    general,
    p.parent && meta.inherit ? sub(L('同时继承父页面的访问权限', 'Also inherits access from parent page')) : null,
    meta.space ? sub(L('可通过所属团队空间获得访问权限', 'Accessible through its teamspace')) : null,
    publicLevel(meta) && link ? row(
      icon('globe', 17),
      flex(L('已公开 · ', 'Public · ') + labels[link.role]),
      quiet(L('管理链接', 'Manage link'), () => share(p, '', '发布')),
    ) : null,
    accountNotice(meta),
  )
  const copy = button(L('拷贝链接', 'Copy link'), (b) => {
    copyText(location.origin + workspaceBase + '/#/' + p.id)
    flashCopied(b)
  }, 'btn border', 'link')
  common.classList.add('bl-share-settings')
  sharePanel({
    page: p, initial, share: shared, publish, settings: common, copy, helpAgent: !!own,
    onChange: (tab) => {
      if (active !== tab) publicRevision++
      active = tab
    },
  })
}
function rules(p: Page, id: string, pagePeople?: Person[]) {
  if (!pagePeople) {
    void send<SharingResponse>('sharing', { page: p.id })
      .then((meta) => { if (meta && S.doc?.dbs[id]) rules(p, id, meta.people) })
      .catch(() => { if (S.doc?.dbs[id]) rules(p, id, []) })
    return
  }
  const d = S.doc?.dbs[id]
  if (!d) return
  const allPeople = new Map<string, Person>()
  for (const u of S.team.info.people) allPeople.set(u.id, u)
  for (const u of pagePeople) {
    const local = allPeople.get(u.id)
    allPeople.set(u.id, u.username ? u : { ...u, username: local?.username })
  }
  const activePeople = [...allPeople.values()].filter((u) => !u.disabled)
  const cfg = structuredClone(S.team.info.rules[id] ?? { person: null, columns: {}, assigned: 3, onlyAssigned: false })
  const fields = d.columns.filter((c) => c.type === 'person')
  const who = chooser(
    [['', L('不按人员限制', 'No person restriction')], ['@creator', L('按记录创建者', 'By record creator')], ...fields.map<Option>((c) => [c.id, c.name])],
    cfg.person || '',
    () => {},
    L('按人员列分配', 'Assign by person column'),
  )
  const assigned = chooser(levels(cfg.assigned === 0 ? [0, 1, 2, 3, 4] : [1, 2, 3, 4]), cfg.assigned, () => {})
  const only = check(L('只让普通成员看到分配给自己的记录', 'Show members only records assigned to them'), cfg.onlyAssigned)
  const cols = stack()
  for (const c of d.columns.filter((c) => c.type !== 'title')) {
    const rule = (cfg.columns[c.id] ??= { default: 4, grants: {} })
    const options: Option[] = [
      ['0', L('隐藏', 'Hidden'), { icon: 'hidden' }],
      ['1', L('只读', 'Read-only'), { icon: 'eye' }],
      ['4', L('可修改', 'Editable'), { icon: 'pen' }],
    ]
    const users = div('bl-stack')
    const ex = chooser(
      [
        ['', L('添加例外…', 'Add exception…'), { placeholder: true, icon: 'person' }],
        ...activePeople.map((u: Person) => personChoice(u)),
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
            flex(allPeople.get(id)?.name || window.boundlessName(id)),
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
      async (button) => {
        const dialog = button.closest('.modal')
        await write('rules', {
          page: p.id,
          db: id,
          rules: {
            ...cfg,
            columns: Object.fromEntries(Object.entries(cfg.columns).filter(([, rule]) =>
              rule.default !== 4 || Object.keys(rule.grants).length)),
            person: who.value,
            assigned: +assigned.value,
            onlyAssigned: !!who.value && !!only.querySelector('input')?.checked,
          },
        })
        if (dialog && dialog === document.querySelector('#dialog > .dim:last-child .modal')) closeModal()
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
  rawInfo: MembersInfo | Data,
  rawExtra: ActivityInfo | Data,
  pendingName?: string,
  onDone?: () => Promise<void>,
) {
  const info = readMembersInfo(rawInfo)
  const entries = readActivityEntries(rawExtra)
  const t = S.team
  const content = stack()
  const again = async <K extends keyof MemberActionArgs>(cmd: K, m: MemberActionArgs[K]) => {
    await write(cmd, m)
    if (onDone) await onDone()
    else await members(tab)
  }
  const people: Person[] = info.people
  const self = people.find((person) => person.id === t.info.user.id) || t.info.user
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
    const actions: Record<string, string> = {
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
    for (const e of entries)
      content.append(
        row(flex(e.name + ' · ' + (actions[e.action] || e.action)), sub(prettyTime(e.stamp, true))),
      )
  }
  if (!content.children.length) content.append(sub(L('暂无记录', 'No records yet')))
  return { content }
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
  let revisions: HistoryRevision[]
  let view: typeof import('./page-history')
  try {
    // The view is only needed for history. Both loads belong to this visit.
    const [data, module] = await Promise.all([
      send<{ history: HistoryRevision[] }>('history', { page: id }, undefined, controller.signal),
      import('./page-history'),
    ])
    if (superseded() || !readable()) return
    view = module
    revisions = data.history || []
    p = S.doc.pages[id]
  } catch (err) {
    if (!superseded()) fail(err)
    return
  } finally {
    observer.disconnect()
  }
  return view.showPageHistory({ page: p, version, revisions, current, readable, reopen: historyPage })
}
