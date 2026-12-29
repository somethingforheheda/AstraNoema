import { accessGuide, accountNotice, liveGuide } from './access-guide'
import { S, viewOwner } from '../public/state.js'
import { trashed } from '../public/model.js'
import { L, btn, div, h, ib, icon, input, span, toast } from '../public/ui.js'
import { send, type Page, type Person, type Space } from './net'
import type { SharingResponse } from './member-data'
import { avatar, chooser, clean, flex, kinds, labels, levels, personLabel, row, sub, watchSession } from './widgets'
import './share-invite.css'

type Options = {
  page: Page
  selected: string
  meta: SharingResponse
  groups: Space[]
  back: () => void
  invite: () => void
}
type Candidate = {
  id: string
  name: string
  kind: string
  username?: string
  person?: Person
  existing: boolean
}

const fold = (value: string) => value.trim().toLowerCase()
const split = (value: string) => value.split(/[,，]/).map(token => token.trim())
const matches = (candidate: Candidate, text: string, exact = false) => {
  const q = fold(text)
  const check = (s: string) => exact ? fold(s) === q : fold(s).includes(q)
  return check(candidate.name) || !!candidate.username &&
    (check(candidate.username) || (q.startsWith('@') && check('@' + candidate.username)))
}

// Sharing defines the set of eligible people. Only supplement those IDs with
// account names already visible in this workspace. Never look up typed text.
function directory(meta: SharingResponse, groups: Space[], me: string, people: Person[]): Candidate[] {
  const local = new Map(people.map(person => [person.id, person]))
  const existing = (id: string) => id === me || id === meta.owner || Object.hasOwn(meta.grants, id)
  return [
    ...meta.people.filter(p => !p.disabled && p.kind !== 'anonymous' && !local.get(p.id)?.disabled)
      .map(person => ({
        id: person.id, name: person.name, kind: person.kind, person,
        username: person.username || local.get(person.id)?.username, existing: existing(person.id),
      })),
    ...groups.filter(group => group.role > 0)
      .map(({ id, name, kind }) => ({ id, name, kind, existing: existing(id) })),
  ].filter(c => c.id && c.id !== 'members')
}

function detail(candidate: Candidate) {
  const kind = candidate.person ? kinds[candidate.kind]
    : candidate.kind === 'space' ? L('团队空间', 'Teamspace') : L('群组', 'Group')
  return [candidate.username, kind].filter(Boolean).join(' · ')
}

const symbol = (candidate: Candidate) => candidate.person ? avatar(candidate.person)
  : span('bl-invite-group', icon(candidate.kind === 'space' ? 'home' : 'people', 16))
const recipient = (candidate: Candidate) =>
  row(symbol(candidate), flex(div('truncate', candidate.name), div('bl-sub truncate', detail(candidate))))

let nextListId = 0

export function shareInvite({ page, selected, meta, groups, back, invite }: Options) {
  const team = S.team, samePage = viewOwner(), session = watchSession(team)
  const all = directory(meta, groups, team.info.user.id, team.info.people)
  const picked = new Map<string, Candidate>()
  const mentions = all.find(c => c.id === selected && !c.existing)
  if (mentions) picked.set(mentions.id, mentions)
  const listId = 'bl-invite-list-' + ++nextListId
  const search = input('', L('邮箱地址/账号或群组，以逗号分隔', 'Email, account or group, separated by commas'), () => suggest(), {
    role: 'combobox', autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
    'aria-label': L('邀请成员与群组，以逗号分隔', 'Invite accounts and groups, separated by commas'),
    'aria-autocomplete': 'list', onkeydown: navigate,
  })
  search.setAttribute('aria-controls', listId)
  search.setAttribute('aria-expanded', 'false')
  const options = div({ class: 'bl-invite-options', role: 'listbox', id: listId, 'aria-label': L('本工作区', 'This workspace') })
  const notice = div({ class: 'bl-sub', role: 'status' })
  const generate = btn('link', L('通过链接邀请', 'Invite by link'), () => {
    if (live()) invite()
  }, 'btn')
  const choices = div({ class: 'bl-invite-choices', hidden: true }, options, notice, generate)
  const tokens = div('bl-invite-tokens')
  const mentionHint = mentions && sub(L('已选中提及的成员。请核对权限后确认邀请。', 'Review access before inviting this person.'))
  const next = btn(null, L('邀请', 'Invite'), review, 'btn primary')
  const entry = div('bl-invite-compose',
    div('bl-invite-line', search, next), tokens, mentionHint, choices,
  )
  const preview = div({ class: 'bl-invite-preview', hidden: true })
  const root = div('bl-share-invite', entry, preview)
  let suggestions: Candidate[] = []
  let active = -1
  function live() {
    const target = S.doc?.pages[page.id]
    return session() && samePage() && root.isConnected && !root.closest('[inert], [hidden]') &&
      !team.public && team.info.canCreate && !!target && !trashed(S.doc, target) && team.role(target) === 5
  }
  function renderTokens() {
    tokens.replaceChildren()
    if (mentionHint) mentionHint.hidden = !picked.has(selected)
    for (const candidate of picked.values()) {
      const remove = ib('x', L('移除 ', 'Remove ') + personLabel(candidate), () => {
        picked.delete(candidate.id)
        renderTokens()
        search.focus()
        suggest()
      }, 'tiny', 14)
      tokens.append(span({ class: 'bl-invite-token', title: detail(candidate) },
        symbol(candidate), span('truncate', candidate.name),
        candidate.username && candidate.username !== candidate.name ? span('bl-sub truncate', candidate.username) : null,
        remove))
    }
  }
  function collapse() {
    choices.hidden = true
    active = -1
    suggestions = []
    search.setAttribute('aria-expanded', 'false')
    search.removeAttribute('aria-activedescendant')
  }
  function choose(candidate: Candidate) {
    if (!live() || candidate.existing || entry.hidden) return
    picked.set(candidate.id, candidate)
    search.value = split(search.value).slice(0, -1).filter(Boolean).join(', ')
    renderTokens()
    search.focus()
    collapse()
  }
  function suggest(message = '') {
    if (!live() || entry.hidden) return
    collapse()
    const query = split(search.value).at(-1) || ''
    const matched = all.filter(c => matches(c, query))
    suggestions = matched.filter(c => !c.existing && !picked.has(c.id)).slice(0, 40)
    options.replaceChildren()
    for (const [index, candidate] of suggestions.entries()) {
      const option = h('button', {
        type: 'button', role: 'option', class: 'bl-invite-option', tabindex: -1,
        id: listId + '-' + index, 'aria-selected': false,
        onmousedown: e => e.preventDefault(), onclick: () => choose(candidate),
      }, recipient(candidate))
      options.append(option)
    }
    const existing = Boolean(query && !suggestions.length && matched.some(c => c.existing && matches(c, query, true)))
    notice.textContent = message || (existing
      ? L('已有访问权限，可在共享列表中调整。', 'Already has access. Use the sharing list to change permissions.')
      : suggestions.length ? '' : L('未加入本工作区？生成一次性链接，私下转交给对方。', 'For someone outside this workspace, send a single-use link privately.'))
    generate.hidden = !!existing
    // Keep controls below the combobox fixed when focus moves to them.
    const body = entry.closest('.bl-share-body')
    if (body) {
      const available = body.getBoundingClientRect().bottom - entry.getBoundingClientRect().bottom - 12
      choices.style.setProperty('--choices-height', Math.max(96, Math.min(252, Math.floor(available))) + 'px')
    }
    choices.hidden = false
    search.setAttribute('aria-expanded', 'true')
  }
  function navigate(e: KeyboardEvent) {
    if (e.key === 'Escape' && !choices.hidden) {
      e.preventDefault()
      e.stopPropagation()
      collapse()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (suggestions[active]) choose(suggestions[active])
      else review()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (choices.hidden) suggest()
      const count = suggestions.length
      if (!count) return
      options.children[active]?.setAttribute('aria-selected', 'false')
      active = e.key === 'ArrowDown' ? (active + 1) % count : active <= 0 ? count - 1 : active - 1
      const option = options.children[active]
      option.setAttribute('aria-selected', 'true')
      search.setAttribute('aria-activedescendant', option.id)
      option.scrollIntoView({ block: 'nearest' })
    }
  }
  function review() {
    if (!live() || entry.hidden) return
    const unresolved: string[] = []
    let ambiguous = false, existing = false
    for (const term of split(search.value).filter(Boolean)) {
      const exact = all.filter(c => matches(c, term, true))
      if (exact.length !== 1) {
        unresolved.push(term)
        ambiguous ||= exact.length > 1
      } else if (exact[0].existing) existing = true
      else picked.set(exact[0].id, exact[0])
    }
    search.value = unresolved.join(', ')
    renderTokens()
    if (unresolved.length || existing || !picked.size) {
      search.focus()
      suggest(ambiguous ? L('有同名对象，请从候选中选择。', 'Several results match. Select one from the list.')
        : unresolved.length ? L('未匹配到本工作区账号或群组。可单独生成一次性链接，由对方登录后接受。', 'No matching local account or group. Create a single-use link for the recipient to accept after signing in.')
          : existing ? L('已跳过已有权限的对象。', 'Accounts with existing access were skipped.') : '')
      if (ambiguous || (existing && !unresolved.length)) generate.hidden = true
      return
    }
    collapse()
    entry.hidden = true
    preview.hidden = false
    const cancel = () => {
      preview.replaceChildren()
      preview.hidden = true
      entry.hidden = false
      search.focus()
      collapse()
    }
    reviewAccess({ page, meta, targets: [...picked.values()], preview, cancel, back, live })
  }
  search.onfocus = () => suggest()
  search.onclick = () => { if (choices.hidden) suggest() }
  entry.addEventListener('focusout', e => {
    if (e.relatedTarget instanceof Node && entry.contains(e.relatedTarget)) return
    collapse()
  })
  renderTokens()
  return root
}

type Review = Pick<Options, 'page' | 'back' | 'meta'> & {
  targets: Candidate[]
  preview: HTMLDivElement
  cancel: () => void
  live: () => boolean
}

function reviewAccess({ page, meta, targets, preview, cancel, back, live }: Review) {
  const team = S.team
  const database = !!page.db || page.blocks.some(b => b.type === 'database')
  const full = targets.every(t => t.kind !== 'guest')
  const roles = [1, 2, ...(database ? [3] : []), 4, ...(full ? [5] : [])]
  const guide = liveGuide()
  const describe = (value: string) => guide.replaceChildren(accessGuide(page, { role: +value }), accountNotice(meta, +value))
  const role = chooser(levels(roles), 1, describe, L('邀请权限', 'Invitation access'))
  describe(role.value)
  const status = div({ class: 'bl-sub', role: 'status', 'aria-live': 'polite' })
  let busy = false
  let stopped = false
  const checks = new AbortController()
  const done = btn(null, L('确认邀请', 'Confirm invitation'), submit, 'btn primary')
  const stop = btn(null, L('取消', 'Cancel'), () => {
    if (!busy) return cancel()
    stopped = true
    checks.abort()
    stop.disabled = true
    status.textContent = L('正在停止后续邀请…', 'Stopping pending invitations…')
  }, 'btn border')
  preview.replaceChildren(
    div('bl-invite-review',
      row(flex(h('strong', '', L('核对邀请对象', 'Review recipients'))), role),
      div('bl-invite-targets', targets.map(recipient)),
      guide, status,
      row(stop, done),
    ),
  )
  role.focus()

  async function submit() {
    if (busy || !live() || !preview.isConnected || preview.hidden) return
    const permission = Number(role.value)
    if (!roles.includes(permission)) return
    busy = true
    done.disabled = role.disabled = true
    const sent: Candidate[] = [], preserved: Candidate[] = []
    let message = ''
    const current = () => live() && preview.isConnected && !preview.hidden && !stopped
    // Returning to this same tab must not resume a cancelled batch.
    const observer = new MutationObserver(records => {
      if (records.some(record => Array.from(record.removedNodes).some(node => node === preview || node.contains(preview)))) {
        stopped = true
        checks.abort()
      }
    })
    observer.observe(preview.closest('#dialog, #pop') || document.body, { childList: true, subtree: true })
    try {
      await clean()
      for (const target of targets) {
        if (!current()) break
        status.textContent = L('正在核对 ', 'Checking ') + target.name
        const fresh = await send<SharingResponse>('sharing', { page: page.id }, undefined, checks.signal)
        if (!current()) break
        const recipient = directory(fresh, team.info.spaces, team.info.user.id, team.info.people)
          .find(item => item.id === target.id)
        if (!recipient || recipient.kind !== target.kind || recipient.name !== target.name ||
          (permission === 3 && !S.doc.pages[page.id].db && !S.doc.pages[page.id].blocks.some(b => b.type === 'database'))) {
          throw Error(L('对象或权限已变化，请重新核对。', 'The recipient or permissions changed. Review the list again.'))
        }
        if (recipient.existing) {
          preserved.push(target)
          continue
        }
        // A concurrent grant between this read and write must never be downgraded.
        if (!current()) break
        // A dispatched grant can already be committed. Only later invitations
        // can still be stopped, and the current result must be accounted for.
        const stopNext = L('停止后续邀请', 'Stop remaining invitations')
        stop.textContent = stopNext
        stop.setAttribute('aria-label', stopNext)
        stop.hidden = target === targets.at(-1)
        await send('grant', { page: page.id, target: target.id, role: permission, onlyIfAbsent: true })
        sent.push(target)
        status.textContent = L('已邀请 ', 'Invited ') + sent.length + ' / ' + targets.length
      }
    } catch (e) {
      if (!(stopped && e instanceof DOMException && e.name === 'AbortError'))
        message = e instanceof Error ? e.message : L('邀请未完成，请重新核对。', 'Invitation incomplete. Check the sharing list.')
    } finally {
      observer.disconnect()
    }
    if (!live() || !preview.isConnected || preview.hidden) return
    if (sent.length) {
      try {
        await team.refresh()
      } catch {
        message ||= L('请刷新共享列表查看最新权限。', 'Refresh the sharing list to see updated permissions.')
      }
    }
    if (!live() || !preview.isConnected || preview.hidden) return
    if (sent.length === targets.length && !message) {
      toast(L('已邀请 ' + sent.length + ' 个对象 · ', 'Invited ' + sent.length + ' · ') + labels[permission])
      back()
      return
    }
    if (stopped && !sent.length && !message) return cancel()
    const unconfirmed = targets.filter(t => !sent.includes(t) && !preserved.includes(t))
    const report = (title: string, items: Candidate[]) => items.length
      ? div('', h('strong', '', title), ' ', items.map(t => t.username || t.name).join(L('、', ', '))) : null
    const reload = btn(null, L('刷新共享列表', 'Refresh sharing list'), () => { if (live()) back() }, 'btn border')
    preview.replaceChildren(div({ class: 'bl-invite-review', role: 'status' },
      report(L('已授权', 'Access granted'), sent),
      report(L('已保留原权限', 'Existing access kept'), preserved),
      report(L('尚未确认', 'Not confirmed'), unconfirmed),
      message && div('bl-error', message), reload,
    ))
    reload.focus()
  }
}
