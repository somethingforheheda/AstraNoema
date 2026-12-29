import { S, editing } from '../public/state.js'
import { flashCopied } from '../public/motion.js'
import { portraitUrl } from './portraits'
import {
  type Child,
  type Option,
  type Picker,
  type ChoiceValue,
  type DialogOptions,
  h,
  icon,
  div,
  span,
  grow,
  ib,
  btn,
  modal,
  modalHead,
  append,
  select,
  input,
  fail,
  copyText,
  L,
} from '../public/ui.js'
import { sidebarClosed } from '../public/navigation.js'
import { clearDepartures, enterPane, exitPane } from './panels'
import { config, send, type Person, type Data } from './net'
// Resolve on read so language switches keep numeric permission IDs intact.
export const labels: Readonly<Record<number, string>> = {
  get 0() { return L('无权限', 'No access') },
  get 1() { return L('仅查看', 'View only') },
  get 2() { return L('可评论', 'Can comment') },
  get 3() { return L('可编辑内容', 'Can edit content') },
  get 4() { return L('可编辑', 'Can edit') },
  get 5() { return L('完全访问', 'Full access') },
}
export const kinds: Record<string, string> = {
  get owner() { return L('所有者', 'Owner') },
  get admin() { return L('管理员', 'Admin') },
  get guest() { return L('访客', 'Guest') },
  get member() { return L('成员', 'Member') },
  get anonymous() { return L('匿名访客', 'Anonymous guest') },
}
type ButtonAction = (button: HTMLButtonElement, event: MouseEvent) => unknown
export const row = (...nodes: Child[]) => div('bl-row', ...nodes)
export const stack = (...nodes: Child[]) => div('bl-stack', ...nodes)
export const sub = (...nodes: Child[]) => div('bl-sub', ...nodes)
export const flex = (...nodes: Child[]) => div('bl-grow', ...nodes)
export const quiet = (txt: string, run: ButtonAction, ic?: string) => button(txt, run, 'btn small', ic)
export const action = (txt: string, run: ButtonAction, ic?: string) => button(txt, run, 'btn primary', ic)
export const badge = (txt: string) => span('bl-badge', txt)
export function button(txt: string, run: ButtonAction, cls = 'btn border', ic?: string) {
  return btn(
    ic || null,
    txt,
    async (event, b) => {
      b.disabled = true
      try {
        await run(b, event)
      } catch (e) {
        fail(e)
      } finally {
        b.disabled = false
      }
    },
    cls,
  )
}
export function personLabel({ name, username }: Pick<Person, 'name' | 'username'>) {
  return username && username !== name ? name + ' (' + username + ')' : name
}

export function person(u: Person) {
  return row(
    avatar(u),
    flex(div('truncate', u.name), sub(u.username ? u.username + ' · ' : '', kinds[u.kind] || '')),
  )
}
export function tone(id: string) {
  let n = 0
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) % 360
  return 'hsl(' + n + ' 47% 49%)'
}
const photoCache = new Map<string, Promise<string>>()
function photoFor(u: Person) {
  const key = [S.team.info.user.id, u.id, u.portrait].join('/')
  const hit = photoCache.get(key)
  if (hit) {
    photoCache.delete(key)
    photoCache.set(key, hit)
    return hit
  }
  const load = send<{ png: string }>('portrait-photo', { user: u.id, portrait: u.portrait, page: editing()?.id })
    .then(({ png }) => 'data:image/png;base64,' + png)
    .catch(() => {
      photoCache.delete(key)
      return ''
    })
  if (photoCache.size >= 16) photoCache.delete(photoCache.keys().next().value!)
  photoCache.set(key, load)
  return load
}

export function avatar(u: Person) {
  const mark = u.portrait || ''
  const label = u.name || L('访客', 'Guest')
  const host = h('span', {
    class: 'bl-avatar',
    style: { '--avatar': tone(u.id) },
    'data-tip': label,
    role: 'img',
    'aria-label': label,
  })
  if (mark === 'collaborator') {
    host.classList.add('bl-peer-icon')
    host.append(icon('collaboration', 18))
    return host
  }
  const art = portraitUrl(mark)
  const image = (src: string) => {
    host.classList.add('bl-avatar-image')
    host.replaceChildren(h('img', { src, alt: '', draggable: false }))
  }
  if (art) image(art)
  else if (u.kind === 'anonymous') {
    host.classList.add('bl-peer-icon')
    host.append(icon('person', 17))
  } else {
    host.textContent = Array.from(label.trim())[0] || ''
    if (/^photo:[a-f0-9]{24}$/.test(mark) && S.team && !S.team.public) {
      void photoFor(u).then((src) => {
        if (src) image(src)
      })
    }
  }
  return host
}

export function box(
  name: string,
  content: Child,
  footer: Child = null,
  width = 480,
  focus: DialogOptions['focus'] = false,
  close?: () => void,
) {
  return modal([modalHead(name), div('modal-body bl-stack', content), footer && div('modal-foot', footer)], {
    title: name,
    cls: 'bl-modal',
    width,
    focus,
    close,
  })
}

// Keep a read for the lifetime of one dialog. A failed read can be retried.
export function dialogRead<P extends Promise<unknown>>(load: () => P) {
  let cached: P | undefined
  return (refresh = false) => {
    if (refresh || !cached) {
      const pending = load()
      cached = pending
      void pending.catch(() => {
        if (cached === pending) cached = undefined
      })
    }
    return cached
  }
}

export type TabPanel = { content: Child; footer?: Child }
export type TabRefresh = (fresh?: boolean) => Promise<void>

export function tabBox(
  names: string[],
  initial: string,
  title: (tab: string) => string,
  render: (tab: string, refresh: TabRefresh, fresh: boolean) => TabPanel | Promise<TabPanel>,
  className = '',
  tabLabel: (tab: string) => string = (name) => name,
) {
  const active = watchSession()
  let selected = initial,
    revision = 0,
    closed = false
  const head = modalHead(title(initial))
  const content = div('bl-stack bl-tab-content')
  const footer = div('modal-foot')
  footer.hidden = true
  const buttons = names.map((name) =>
    btn(
      null,
      tabLabel(name),
      () => {
        if (selected !== name) void show(name)
      },
      'btn',
    ),
  )
  const dialog = modal([head, div('modal-body bl-stack', div('bl-tabs', buttons), content), footer], {
    title: title(initial),
    cls: 'bl-modal bl-tab-modal ' + className,
    focus: false,
    close: () => (closed = true),
  })

  async function show(tab: string, fresh = false) {
    if (closed || !active()) return
    selected = tab
    const current = ++revision
    const isCurrent = () => !closed && current === revision && active()
    const caption = title(tab)
    head.querySelector('h2')?.replaceChildren(caption)
    dialog.setAttribute('aria-label', caption)
    buttons.forEach((b, i) => {
      b.classList.toggle('active', names[i] === tab)
      b.setAttribute('aria-pressed', String(names[i] === tab))
    })
    footer.hidden = true
    footer.replaceChildren()
    content.scrollTop = 0
    const refresh: TabRefresh = async (force = false) => {
      if (isCurrent()) await show(tab, force)
    }
    try {
      const result = render(tab, refresh, fresh)
      if (isPending(result)) content.replaceChildren(sub(L('正在加载…', 'Loading…')))
      const panel = await result
      if (!isCurrent()) return
      content.replaceChildren()
      append(content, panel.content)
      append(footer, panel.footer)
      footer.hidden = !footer.children.length
    } catch (error) {
      if (!isCurrent()) return
      content.replaceChildren(
        sub(error instanceof Error ? error.message : String(error)),
        button(L('重试', 'Retry'), () => refresh(true)),
      )
    }
  }
  return show(initial)
}
export function personChoice(u: Person, group?: string) {
  return [
    u.id,
    u.name,
    {
      avatar: () => avatar(u),
      tone: tone(u.id),
      group,
      description: [u.username, kinds[u.kind]].filter(Boolean).join(' · '),
    },
  ] as const
}
function isPending(value: unknown): value is PromiseLike<unknown> {
  return value != null && (typeof value === 'object' || typeof value === 'function') &&
    'then' in value && typeof value.then === 'function'
}

export function chooser(
  opts: readonly Option[],
  value: ChoiceValue | undefined | null,
  fn: (value: string) => unknown,
  desc = L('选择权限', 'Select access'),
  search?: string,
): Picker {
  let previous = String(value)
  const node = select(
    opts,
    String(value),
    async (v: string) => {
      const focused = document.activeElement === node
      try {
        const result = fn(v)
        if (isPending(result)) {
          node.disabled = true
          await result
        }
        previous = node.value
      } catch (e) {
        node.value = previous
        fail(e)
      } finally {
        node.disabled = false
        if (focused && node.isConnected && document.activeElement === document.body)
          node.focus({ preventScroll: true })
      }
    },
    'input bl-select',
    { label: desc, search },
  )
  return node
}
const access: readonly [string, string, string][] = [
  ['hidden', '移除这项授权，其他授权仍然有效', 'Remove this grant. Other permissions still apply.'],
  ['eye', '可以阅读内容，不能评论或修改', 'Can read content, cannot comment or edit'],
  ['comment', '可评论和回复，不能修改正文或记录', 'Comment and reply. No page or record edits.'],
  ['table', '可增改和回收获准记录，不能改普通正文或字段', 'Add, edit or trash permitted records. No page or field changes.'],
  ['pen', '可改正文和未受保护的数据库，不能管理共享', 'Edit pages and unprotected databases. No sharing controls.'],
  ['shield', '可编辑并管理共享，公开链接由页面所有者管理', 'Edit and manage sharing. The page owner controls public links.'],
]
export const accessSummary = (role: number) => L(access[role][1], access[role][2])
export const levels = (arr: readonly number[]) =>
  arr.map<Option>((i) => [String(i), labels[i], { icon: access[i][0], description: accessSummary(i) }])
export function check(txt: string, value: boolean, run: (checked: boolean) => unknown = () => {}) {
  const field = h('input', { type: 'checkbox', checked: value })
  field.onchange = async () => {
    try {
      await run(field.checked)
    } catch (e) {
      field.checked = !field.checked
      fail(e)
    }
  }
  return h('label', 'bl-inline', field, txt)
}
export function clip(value: string, caption = L('复制链接', 'Copy link')) {
  const out = input(value, caption, null, { readOnly: true })
  out.onclick = () => out.select()
  return row(
    flex(out),
    button(caption, (b: HTMLElement) => { copyText(value); flashCopied(b) }, 'btn border', 'link'),
  )
}
// The same Team adapter may acquire a new user or workspace between awaits.
export function watchSession(team = S.team) {
  const login = config.actor, actor = login?.id
  const user = team.info.user.id, workspace = team.info.workspace?.id
  return () => S.team === team && !team.ended && config.actor === login && config.actor?.id === actor &&
    team.info.user.id === user && team.info.workspace?.id === workspace
}
function requireSession(active: () => boolean) {
  if (!active()) throw new DOMException(L('会话已切换', 'Session changed'), 'AbortError')
}
async function flushSession(team: typeof S.team, active: () => boolean) {
  await team.flush()
  requireSession(active)
  if (S.status !== 'saved') throw Error(L('请等待更改保存完毕', 'Wait for changes to finish saving'))
}
export function clean() {
  return flushSession(S.team, watchSession())
}
export async function write(cmd: string, data: Data = {}) {
  const team = S.team, active = watchSession(team)
  await flushSession(team, active)
  requireSession(active)
  const result = await send(cmd, data)
  requireSession(active)
  await team.refresh()
  requireSession(active)
  return result
}
export const elText = (s: string, hint: string, rows = 4) =>
  h('textarea', { class: 'input bl-area', rows, placeholder: hint, 'aria-label': hint, value: s })
export function layout(track: string, caption: string, tools: readonly Child[] = []) {
  hide(true)
  sidebarClosedIfNeeded()
  const heading = h('h3', '', caption)
  const content = div('bl-pane-body')
  const bottom = div('bl-pane-foot')
  const pane = h(
    'aside',
    { class: 'bl-pane', 'data-pane': track },
    row(heading, grow(), ...tools, ib('x', L('关闭面板', 'Close panel'), hide)),
    content,
    bottom,
  )
  enterPane(pane, () => document.querySelector('#workspace')!.append(pane))
  return { pane, content, bottom, heading }
}
export const hide = (instant: boolean | Event = false) => {
  clearDepartures()
  const previous = document.querySelector<HTMLElement>('#workspace .bl-pane')
  if (previous) exitPane(previous, instant === true)
}
export function sidebarClosedIfNeeded() {
  if (matchMedia('(max-width:760px)').matches) sidebarClosed(true)
}

const responses: Record<string, [string, string, string]> = {
  '👍': ['thumbs', '赞同', 'Approve'],
  '❤️': ['heart', '喜欢', 'Love'],
  '🎉': ['cheer', '庆祝', 'Celebrate'],
  '👀': ['lens', '关注', 'Watching'],
  '👏': ['clap', '鼓掌', 'Clap'],
  '😊': ['smile', '微笑', 'Smile'],
  '✅': ['checkSquare', '完成', 'Done'],
}
export const reactions = Object.keys(responses)
export function reactionButton(value: string, run: ButtonAction, count?: number, mine = false) {
  const [glyph, zh, en] = responses[value] || ['smile', '回应', 'React']
  const label = L(zh, en)
  const control = button(
    count ? String(count) : '',
    run,
    count ? 'btn small border bl-response' : 'btn bl-response',
    glyph,
  )
  control.setAttribute('aria-label', count ? label + ' · ' + count : label)
  control.dataset.tip = label
  if (count) control.setAttribute('aria-pressed', String(mine))
  return control
}
