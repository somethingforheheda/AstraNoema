import { S } from '../public/state.js'
import { L, confirmAction, div, field, h, input, line, toast, type Option } from '../public/ui.js'
import { openSettings } from './features'
import { readMembersInfo, type MemberActionArgs, type SpaceActionArgs } from './member-data'
import { invite } from './members'
import { Issue, send, type Person, type Space } from './net'
import {
  action, badge, box, button, chooser, clean, flex, labels, levels, person, personChoice, personLabel,
  quiet, row, stack, sub, watchSession, write,
} from './widgets'
import './teamspace-settings.css'

const kindName = (kind: string) => kind === 'group' ? L('群组', 'Group') : L('团队空间', 'Teamspace')
const joinPolicy = () => ({
  private: [L('仅受邀加入', 'Invite only'), L('仅参与者可见，由管理员添加或邀请。', 'Visible to participants. An admin can add or invite members.')],
  closed: [L('需申请加入', 'Request to join'), L('工作区成员可见，需经管理员批准。', 'Workspace members can request approval to join.')],
  open: [L('可自行加入', 'Self-join'), L('工作区成员可直接加入，无需审批。', 'Workspace members can join without approval.')],
})
const policyFor = (value: string) => {
  const rules = joinPolicy()
  return value === 'open' || value === 'closed' ? rules[value] : rules.private
}

function policyOptions(): Option[] {
  const { private: hidden, closed, open } = joinPolicy()
  return [
    ['private', L('私密 · ', 'Private · ') + hidden[0], { icon: 'lock', description: hidden[1] }],
    ['closed', L('封闭 · ', 'Closed · ') + closed[0], { icon: 'eye', description: closed[1] }],
    ['open', L('开放 · ', 'Open · ') + open[0], { icon: 'globe', description: open[1] }],
  ]
}

// Preserve an existing content-only grant when editing a legacy teamspace.
// Ordinary new membership choices remain view, comment and edit.
const roles = (current: number) => levels(current === 3 ? [1, 2, 3, 4] : [1, 2, 4])
const eligible = (p: Person) => !p.disabled && ['owner', 'admin', 'member'].includes(p.kind)
const available = () => S.team && !S.team.ended && !S.team.public && S.team.info.canCreate && eligible(S.team.info.user)

export function openTeamspaceSettings() {
  if (available()) return openSettings('团队与群组')
}

function accessText(space: Space, self: string) {
  if (!space.role) return space.requested
    ? L('当前状态：已申请加入（待审批）', 'Status: Join request pending')
    : L('当前状态：未加入', 'Status: Not joined')
  return L('我的实际权限：', 'Your actual access: ') + labels[space.role] +
    (space.owner === self ? L('（所有者）', ' (Owner)') : '')
}

type JoinAction = 'request-space' | 'dismiss-space' | 'join-space' | 'leave'
export function teamspaceSettings(raw: unknown, refresh: () => Promise<void>, live: () => boolean) {
  const section = stack()
  if (!live() || !available()) return section
  const self = S.team.info.user.id
  const active = watchSession()
  const current = () => live() && active() && available()
  const { spaces, people } = readMembersInfo(raw)
  // The tab already holds a verified members response for this workspace.
  // Open from that snapshot without a second modal-loading round trip.
  const open = (space?: Space) => {
    if (current() && (!space || space.admin)) editor(space, people)
  }
  async function join<K extends JoinAction>(cmd: K, data: MemberActionArgs[K]) {
    if (!current()) return
    if (cmd === 'join-space') {
      // A membership assigned while this tab was open must not be replaced
      // with the self-join default.
      const latest = readMembersInfo(await send('members')).spaces.find(s => s.id === data.id)
      if (!current()) return
      if (!latest || latest.role || latest.visibility !== 'open') return refresh()
    }
    await write(cmd, data)
    if (current()) await refresh()
  }
  section.append(button(L('创建团队空间或群组', 'Create teamspace or group'), () => open(), 'btn border', 'plus'))
  for (const space of spaces) {
    const { id, role, name, visibility, requested, admin, requests } = space
    const controls = div('bl-space-actions')
    if (admin) {
      const count = requests.length
      controls.append(button(count
        ? L('管理 · ' + count + ' 个申请', 'Manage · ' + count + (count === 1 ? ' request' : ' requests'))
        : L('管理', 'Manage'), () => open(space)))
    }
    if (!role && visibility === 'closed') controls.append(requested
      ? quiet(L('撤回申请', 'Cancel request'), () => join('dismiss-space', { id, user: self }))
      : button(L('申请加入', 'Request to join'), () => join('request-space', { id })))
    if (!role && visibility === 'open')
      controls.append(button(L('加入', 'Join'), () => join('join-space', { id })))
    if (role && space.owner !== self)
      controls.append(quiet(L('退出', 'Leave'), () => join('leave', { id })))
    const card = div('bl-space-card',
      row(flex(h('strong', '', name)), badge(kindName(space.kind)), controls),
      div('bl-space-facts',
        badge(L('加入方式：', 'Join: ') + policyFor(visibility)[0]),
        badge(L('新加入默认权限：', 'New-member default: ') + labels[space.default_role]),
        badge(accessText(space, self)),
      ),
    )
    card.dataset.spaceId = id
    section.append(card)
  }
  return section
}

// Sidebar entry points do not have the verified members projection yet.
// Resolve by ID in the current workspace. Membership alone is not admin.
export async function manageTeamspace(id?: string, live: () => boolean = () => true) {
  if (!live() || !available()) return
  if (id === undefined) return editor(undefined, [])
  const active = watchSession()
  const { spaces, people } = readMembersInfo(await send('members'))
  if (!live() || !active() || !available()) return
  const space = spaces.find(s => s.id === id)
  if (!space?.admin) throw Error(L('当前无法管理此空间，请刷新后重试', 'You cannot manage this space. Refresh to try again.'))
  return editor(space, people)
}

type Edit =
  | { action: 'space'; data: { id?: string; kind: string; name: string; visibility: string; role: number } }
  | { [K in keyof SpaceActionArgs]: { action: K; data: SpaceActionArgs[K] } }[keyof SpaceActionArgs]
type Update = (edit: Edit, stay?: boolean) => Promise<void>

function editor(space: Space | undefined, people: Person[]) {
  const team = S.team, active = watchSession(team)
  let busy = false, closed = false
  const valid = () => !closed && active() && available() && dialog.isConnected
  const kind = chooser([
    ['space', L('团队空间', 'Teamspace'), { icon: 'home' }],
    ['group', L('群组', 'Group'), { icon: 'people' }],
  ], space?.kind || 'space', describe, L('类型', 'Type'))
  const name = input(space?.name || '', L('名称', 'Name'), null, { maxlength: 70 })
  const visibility = chooser(policyOptions(), space?.visibility || 'private', describe, L('加入方式', 'Join policy'))
  const saved = space?.default_role || 4
  const defaultRole = chooser(roles(saved), saved, describe, L('新加入默认权限', 'Default role for new members'))
  const note = div({ class: 'bl-space-policy-note', 'aria-live': 'polite' })
  const rows = stack()
  const roster = () => space ? people.filter(p => eligible(p) && p.id !== space?.owner && space?.users[p.id]) : []

  function describe() {
    const selected = +defaultRole.value
    const edited = space && selected !== saved
    const count = roster().length + 1
    const scope = space ? L(
      (edited ? '新加入默认权限已调整为' : '新加入默认权限为') + '「' + labels[selected] +
        '」。保存后仅对后续加入生效，不会修改下方 ' + count + ' 位已有成员的实际权限。',
      'The default for future members is ' + labels[selected] + ' after saving. Existing members keep their access.',
    ) : L(
      '默认权限仅授予后续自行加入或获批加入的成员。创建后可逐人设置权限。',
      'The default applies to future self-joins and approvals. Individual roles can be changed after creation.',
    )
    note.replaceChildren(
      div('', h('strong', '', L('可否自行加入', 'Join policy')), ' · ', policyFor(visibility.value)[1]),
      div(edited ? 'blue' : '', scope),
      sub(kind.value === 'group'
        ? L('群组用于一次性分配页面权限。具体页面的访问级别由该页共享设置决定。',
          'Groups let you share a page with multiple people. The page’s sharing settings determine access.')
        : L('团队空间可存放共享页面。页面的单独授权仍然有效。', 'Teamspaces hold shared pages. Individual page grants still apply.')),
    )
  }
  function render() {
    describe()
    if (!space) return
    rows.replaceChildren()
    memberControls(rows, space, people, roster(), update)
  }
  async function reconcile(result: ReturnType<typeof readMembersInfo>, stale: boolean) {
    if (!valid() || !space) return
    const next = result.spaces.find(s => s.id === space?.id)
    if (!next?.admin || next.owner !== space.owner || next.default_role !== saved) {
      await openTeamspaceSettings()
      return
    }
    space = next
    people = result.people
    render()
    toast(stale ? L('成员权限已变化，请核对最新列表', 'Member access changed. Review the updated list.')
      : L('已更新成员权限', 'Member access updated'))
  }
  async function update(edit: Edit, stay = false) {
    if (busy || !valid()) return
    busy = true
    const controls = dialog.querySelectorAll<HTMLElement>('.modal-body,.modal-foot')
    controls.forEach(control => { control.inert = true })
    dialog.setAttribute('aria-busy', 'true')
    let acknowledged = false
    try {
      await clean()
      if (!valid()) return
      if (space && edit.action === 'membership') {
        const result = readMembersInfo(await send('members'))
        if (!valid()) return
        const next = result.spaces.find(s => s.id === space?.id)
        const { user, expectedRole } = edit.data
        if (!next?.admin || next.owner !== space.owner || next.default_role !== saved ||
            (next.users[user] ?? 0) !== expectedRole ||
            (space.requests.includes(user) && !next.requests.includes(user)) ||
            !result.people.some(p => p.id === user && eligible(p))) {
          await reconcile(result, true)
          return
        }
      }
      const data = edit.action === 'space' ? edit.data : { ...edit.data, id: space?.id }
      await send(edit.action, data)
      acknowledged = true
      if (!active()) return
      await team.refresh()
      if (!valid()) return
      if (!stay || !space) {
        await openTeamspaceSettings()
        return
      }
      // Only replace the membership section, retaining the unsaved name and
      // policy above. Reconcile with the authoritative roster, including any
      // requests that were resolved by the membership change.
      await reconcile(readMembersInfo(await send('members')), false)
    } catch (e) {
      if (!valid()) return
      if (acknowledged) {
        toast(L('更改已保存，请重新打开以查看最新权限。', 'Changes saved. Reopen to see the latest access.'))
      } else if (edit.action === 'membership' && e instanceof Issue && e.status === 409) {
        await reconcile(readMembersInfo(await send('members')), true)
      } else throw e
    } finally {
      busy = false
      controls.forEach(control => { control.inert = false })
      dialog.removeAttribute('aria-busy')
    }
  }
  const save = () => update({ action: 'space', data: {
    id: space?.id, kind: space?.kind || kind.value, name: name.value.trim(),
    visibility: visibility.value, role: +defaultRole.value,
  } })
  const dialog = box(
    space ? L('管理' + space.name, 'Manage ' + space.name) : L('创建团队空间或群组', 'Create teamspace or group'),
    [
      div('bl-space-fields', space ? badge(kindName(space.kind)) : field(L('类型', 'Type'), kind), field(L('名称', 'Name'), name)),
      div('bl-space-fields', field(L('加入方式', 'Join policy'), visibility), field(L('新加入默认权限', 'Default role for new members'), defaultRole)),
      note, rows,
    ],
    [quiet(L('返回', 'Back'), openTeamspaceSettings), action(L('保存', 'Save'), save)],
    580, false, () => { closed = true },
  )
  dialog.classList.add('bl-space-editor')
  render()
}

function memberControls(rows: HTMLElement, space: Space, people: Person[], members: Person[], update: Update) {
  const { owner, default_role: saved, kind, requests } = space
  const membership = (user: string, role: number, stay = true) =>
    update({ action: 'membership', data: { user, role, expectedRole: space.users[user] ?? 0 } }, stay)
  const pending = people.filter(p => eligible(p) && requests.includes(p.id) && !space.users[p.id])
  if (pending.length) {
    rows.append(line(), div('bl-section', L('待审批加入申请', 'Pending join requests')),
      sub(L('审批按已保存的默认权限执行。', 'Approvals use the saved default role.')))
    for (const p of pending) rows.append(row(
      flex(person(p)),
      quiet(L('拒绝', 'Decline'), () => update({ action: 'dismiss-space', data: { user: p.id } })),
      action(L('允许（' + labels[saved] + '）', 'Approve (' + labels[saved] + ')'), () => membership(p.id, saved, false)),
    ))
  }

  const list = stack()
  list.dataset.spaceSection = 'existing-members'
  const ownerUser = people.find(p => p.id === owner)
  const ownerRow = row(
    flex(ownerUser ? person(ownerUser) : L('所有者', 'Owner')),
    badge(kind === 'group' ? L('群组所有者', 'Group owner') : L('空间所有者', 'Space owner')),
    badge(labels[5]),
  )
  ownerRow.dataset.memberId = owner
  ownerRow.dataset.memberRole = '5'
  list.append(ownerRow)
  for (const p of members) {
    const role = space.users[p.id]
    const picker = chooser([
      ['0', kind === 'group' ? L('移出群组', 'Remove from group') : L('移出空间', 'Remove from space'), { icon: 'hidden' }],
      ...roles(role),
    ], role, value => membership(p.id, +value), L(p.name + ' 的实际权限', 'Actual access for ' + p.name))
    const member = row(flex(person(p)), picker)
    member.dataset.memberId = p.id
    member.dataset.memberRole = String(role)
    list.append(member)
  }
  rows.append(
    line(), row(div('bl-section', L('已有成员实际权限', 'Existing members’ actual access')), badge(String(members.length + 1))),
    sub(L('单独修改成员权限立即生效。', 'Individual role changes take effect immediately.')), list,
  )

  const choices = people.filter(p => eligible(p) && p.id !== owner && !space.users[p.id] && !requests.includes(p.id))
  rows.append(line(), div('bl-section', L('添加工作区成员', 'Add workspace members')))
  if (choices.length) {
    const picker = chooser([
      ['', L('选择成员…', 'Select a member…'), { placeholder: true, icon: 'person' }],
      ...choices.map(p => personChoice(p)),
    ], '', id => { add.disabled = !id }, L('选择要添加的成员', 'Select member to add'), L('搜索成员…', 'Search members…'))
    const access = chooser(roles(saved), saved, () => {}, L('新添加成员的权限', 'Access for added member'))
    const add = action(L('添加成员', 'Add member'), () => {
      if (picker.value) return membership(picker.value, +access.value)
    })
    add.disabled = true
    rows.append(div('bl-space-add-row', picker, access, add),
      sub(L('本次按所选权限直接加入，初始值为已保存的默认权限。', 'This role applies immediately. It starts at the saved default.')))
  } else rows.append(sub(L('暂无可添加的成员', 'No other members available')))
  if (S.team.admin)
    rows.append(button(L('通过邀请链接添加新成员', 'Add new member via invite link'), () => invite(undefined, space)))
  const orphan = S.team.info.user.kind === 'owner' && ownerUser && !eligible(ownerUser)
  if (owner !== S.team.info.user.id && !orphan) return

  rows.append(line())
  if (members.length) {
    rows.append(chooser([
      ['', L('移交管理权…', 'Transfer ownership…'), { placeholder: true, icon: 'person' }],
      ...members.map(p => personChoice(p)),
    ], '', id => {
      const target = members.find(p => p.id === id)
      if (target) {
        const who = personLabel(target)
        confirmAction(
          L('移交管理权', 'Transfer ownership'),
          orphan ? L(who + ' 将成为新的所有者。', who + ' will become the new owner.') :
          L(who + ' 将成为所有者，原所有者保留编辑权限。', who + ' will become the owner. You will retain edit access.'),
          () => update({ action: 'transfer-space', data: { user: id } }), L('移交', 'Transfer'))
      }
    }, L('移交管理权', 'Transfer ownership'), L('搜索成员…', 'Search members…')))
  }
  rows.append(button(L('解散', 'Delete'), () => confirmAction(
    L('解散' + space.name + '？', 'Delete "' + space.name + '"?'),
    L('空间内页面保留在各自所有者的个人空间。通过此空间或群组获得的权限会被撤回。',
      'Pages stay in their owners’ private spaces. Access granted by this teamspace or group will be revoked.'),
    () => update({ action: 'remove-space', data: {} }), L('解散', 'Delete'), true,
  ), 'btn danger', 'trash'))
}
