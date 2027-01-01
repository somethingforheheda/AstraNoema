/** Owner controls for one reusable Bot. Private memory stays out of sidebar state. */
import { btn, confirmAction, div, grow, h, ib, icon, input, span, toast } from '../public/ui.js'
import { cfg, skillHost } from './ai-config'
import { botIdentities } from './ai-settings-state'
import { face } from './agent-ui'
import type { View } from './bot-rooms'
import { chatPage } from './chat'
import { ai, type Data, Issue } from './net'
import { action, badge, button, check, chooser, flex, quiet, row, sub } from './widgets'

type Memory = { id: string; text: string; shared: boolean; source: 'automatic' | 'request' | 'manual'; at: number }
type Profile = {
  version: number
  enabled: boolean
  automatic: boolean
  skills: string[]
  limit: number
  skillLimit: number
  memories: Memory[]
}
type Snapshot = {
  edited: number
  room: string
  limit: number
  recent: { from: string; kind: string; text: string }[]
}
type Tab = 'long' | 'recent' | 'skills'
export type Summaries = Record<string, { version: number; skills: string[]; count: number; enabled: boolean }>

export async function botSummaries(view: View) {
  return (await ai<{ profiles: Summaries }>('room-profiles', {}, view.signal)).profiles
}
export function equip(view: View, bot: string, version: number, skills: string[]) {
  return ai<Profile>('room-profile-save', { bot, expected: version, skills }, view.signal)
}

export async function botProfile(view: View, key: string) {
  const { signal, live, content } = view
  const bot = botIdentities().find(b => b.id === key)
  if (!bot) {
    content.replaceChildren(
      sub('这个 Bot 已不存在'),
      quiet('返回群聊', () => chatPage('rooms'), 'left'),
    )
    return
  }
  const args = new URLSearchParams(location.hash.split('?')[1])
  const origin = cfg.rooms?.find(r => r.id === args.get('room') && r.role === 'owner')
  let room = origin?.id
  let tab: Tab = args.get('tab') === 'skills' ? 'skills' : origin ? 'recent' : 'long'
  let profile = await ai<Profile>('room-profile', { bot: key }, signal)
  if (!live()) return
  view.pane.classList.add('bl-bot-profile')
  view.heading.replaceChildren(
    ib('left', '返回群聊', () => chatPage(origin?.id || 'rooms')),
    span('truncate', '记忆与技能'),
  )
  const title = div(
    'bl-bot-heading',
    face(bot.avatar, 56),
    flex(h('h2', '', bot.name), sub(bot.description || '自定义 Bot')),
  )
  const tabs = div('bl-bot-tabs')
  const warning = div({ class: 'bl-profile-warning', role: 'status' })
  const body = div('bl-bot-body')
  content.replaceChildren(title, tabs, warning, body)
  let revision = 0
  let saving = false
  let filter = ''
  async function save(patch: Data) {
    if (!live() || saving) return
    saving = true
    body.inert = tabs.inert = true
    const opened = revision
    try {
      profile = await ai<Profile>('room-profile-save', { bot: key, expected: profile.version, ...patch }, signal)
      if (live() && opened === revision) draw()
    } catch (e) {
      if (live() && e instanceof Issue && e.status === 409) {
        warning.replaceChildren(
          sub('这位 Bot 已有新设置或记忆，请保留输入后重新加载。'),
          quiet('重新加载', () => chatPage(location.hash.slice('#/ai/'.length)), 'refresh'),
        )
      } else if (live()) throw e
    } finally {
      saving = false
      body.inert = tabs.inert = false
    }
  }
  function start(entry?: Memory, seed = '') {
    const area = h('textarea', {
      rows: 4,
      class: 'input',
      value: entry?.text ?? seed,
      placeholder: '例如，周报只写三点，先说结论。',
      'aria-label': '记忆内容',
      maxLength: 500,
    })
    let shared = entry?.shared ?? !seed
    const permission = check('在多人群也可使用', shared, v => {
      shared = v
    })
    const submit = action('保存记忆', () => {
      if (!area.value.trim()) {
        area.focus()
        return toast('请填写记忆内容')
      }
      return save({ remember: { id: entry?.id, text: area.value.trim(), shared } })
    })
    body.replaceChildren(
      div(
        'bl-memory-editor',
        h('strong', '', entry ? '编辑长期记忆' : '添加长期记忆'),
        area,
        permission,
        sub('勾选后，这条记忆可用于这个 Bot 加入的所有群，可能发送到其他成员选择的模型。'),
        row(grow(), quiet('取消', draw), submit),
      ),
    )
    area.focus()
  }
  function longTerm() {
    const facts = profile.memories
    const controls = div(
      'bl-profile-options',
      check('使用长期记忆', profile.enabled, value => save({ enabled: value })),
      sub('跟随这位 Bot，换群、改名或删除群聊后仍保留。关闭会暂停记忆的读取与自动写入。'),
    )
    if (profile.enabled)
      controls.append(
        check('自动记住私人群里的偏好和长期约定', profile.automatic, value => save({ automatic: value })),
        sub('也可以直接对它说「记住……」。私人群中记下的内容默认仅用于私人群。'),
      )
    const add = button('添加记忆', () => start(), 'btn small border', 'plus')
    add.disabled = facts.length >= profile.limit
    const head = row(h('strong', '', '长期记忆'), sub(facts.length + ' / ' + profile.limit), grow(), add)
    body.replaceChildren(controls, head)
    if (add.disabled) body.append(sub('长期记忆已满。整理后可以继续添加，不会自动删除旧记忆。'))
    if (!facts.length) {
      body.append(
        div(
          'bl-bot-empty',
          icon('book', 25),
          h('strong', '', '还没有记忆'),
          sub('试着告诉它「记住，我的项目代号是海棠」。'),
        ),
      )
      return
    }
    const list = div('bl-memory-list')
    for (const fact of [...facts].reverse()) {
      const edit = ib('pen', '编辑记忆', () => start(fact), 'tiny', 15)
      const forget = ib(
        'trash',
        '删除记忆',
        () =>
          confirmAction(
            '删除这条记忆？',
            '删除后这位 Bot 不再使用它，原消息会保留。',
            () => save({ forget: fact.id }),
            '删除',
            true,
          ),
        'tiny',
        15,
      )
      const source = { request: '对话中记住', automatic: '自动记住', manual: '手动保存' }[fact.source]
      list.append(
        div(
          'bl-memory-item',
          row(
            badge(fact.shared ? '所有群' : '仅私人群'),
            sub(source + ' · ' + new Date(fact.at).toLocaleDateString()),
            grow(),
            edit,
            forget,
          ),
          div('bl-memory-text', fact.text),
        ),
      )
    }
    body.append(
      list,
      button(
        '清空长期记忆',
        () =>
          confirmAction(
            '清空这位 Bot 的所有长期记忆？',
            '已保存的长期记忆会全部删除。群内聊天记录和其他 Bot 不受影响。',
            () => save({ clear: true }),
            '清空',
            true,
          ),
        'btn small danger',
        'trash',
      ),
    )
  }
  async function shortTerm(token: number) {
    const active = () => live() && token === revision
    const { rooms } = await ai<{ rooms: { id: string; name: string }[] }>(
      'room-profile-rooms',
      { bot: key },
      signal,
    )
    if (!active()) return
    if (!rooms.length) {
      body.replaceChildren(
        div(
          'bl-bot-empty',
          icon('people', 25),
          h('strong', '', '还没有加入群聊'),
          sub('加入群聊后，这里会显示它能参考的近期对话。'),
          quiet('发起群聊', () => chatPage('rooms-new'), 'plus'),
        ),
      )
      return
    }
    const id = rooms.find(r => r.id === room)?.id || rooms[0].id
    room = id
    const list = div('bl-memory-list')
    const choose = chooser(
      rooms.map(r => [r.id, r.name]),
      id,
      v => {
        room = v
        draw()
      },
      '短期记忆所在群聊',
    )
    const top = row(flex(choose))
    const snap = await ai<Snapshot>('room-context', { bot: key, id }, signal)
    if (!active()) return
    const clear = button(
      '清空短期记忆',
      () =>
        confirmAction(
          '清空本群的短期记忆？',
          '仅这位 Bot 从下一条消息重新了解本群。原消息、长期记忆和其他 Bot 保持不变。',
          async () => {
            if (!active()) return
            await ai('room-context-clear', { bot: key, id, expected: snap.edited }, signal)
            if (active()) draw()
          },
          '清空',
          true,
        ),
      'btn small border',
      'trash',
    )
    clear.disabled = !snap.recent.length
    top.append(clear)
    body.replaceChildren(
      top,
      sub('仅用于本群，最多参考最近 ' + snap.limit + ' 条消息。这里显示当前能参考的内容。'),
      list,
    )
    if (!snap.recent.length) list.append(div('bl-bot-empty', sub('暂无短期记忆')))
    for (const m of [...snap.recent].reverse()) {
      const keep = quiet(
        '存为长期记忆',
        () => {
          tab = 'long'
          draw()
          start(undefined, m.text.slice(0, 500))
        },
        'plus',
      )
      list.append(
        div(
          'bl-memory-item',
          row(h('strong', 'truncate', m.from), m.kind === 'bot' ? badge('Bot') : null, grow(), keep),
          div('bl-memory-text', m.text),
        ),
      )
    }
  }
  function skills() {
    const all = skillHost(live).items()
    const selected = profile.skills
    const search = input(
      filter,
      '搜索技能',
      v => {
        filter = v
        render()
      },
      { type: 'search', 'aria-label': '搜索可用技能' },
    )
    const list = div('bl-skill-equip')
    const heading = row(
      h('strong', '', '已添加 ' + selected.length + ' / ' + profile.skillLimit),
      grow(),
      quiet('逛技能市场', () => chatPage('skills'), 'grid'),
    )
    function render() {
      list.replaceChildren()
      const q = filter.trim().toLowerCase()
      const items = all.filter(s =>
        [s.name, s.options.description, s.options.skillName].some(x => x?.toLowerCase().includes(q)),
      )
      items.sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)))
      for (const skill of items) {
        const on = selected.includes(skill.id)
        const toggle = button(
          on ? '移除' : '添加',
          () =>
            save({
              skills: on ? selected.filter(k => k !== skill.id) : [...selected, skill.id],
            }),
          on ? 'btn small bl-equipped' : 'btn border small',
          on ? 'check' : 'plus',
        )
        toggle.setAttribute('aria-label', (on ? '移除技能 ' : '添加技能 ') + skill.name)
        toggle.setAttribute('aria-pressed', String(on))
        toggle.disabled = !on && selected.length >= profile.skillLimit
        list.append(
          div(
            'bl-equipped-row',
            flex(
              row(
                h('strong', 'truncate', skill.name),
                badge(skill.builtin || skill.workspace ? '所有群' : '仅私人群'),
              ),
              sub(skill.options.description || skill.prompt.slice(0, 100)),
            ),
            toggle,
          ),
        )
      }
      if (!items.length) list.append(sub('没有匹配的技能'))
    }
    render()
    body.replaceChildren(
      heading,
      sub('添加后仅这位 Bot 按需使用。多人群只使用内置技能和工作区公开的技能。'),
      search,
      list,
    )
  }
  function draw() {
    if (!live()) return
    const token = ++revision
    const choices: [Tab, string][] = [
      ['long', '长期记忆'],
      ['recent', '群内短期记忆'],
      ['skills', '技能'],
    ]
    tabs.replaceChildren(
      ...choices.map(([id, label]) => {
        const control = btn(
          null,
          label,
          () => {
            if (id !== tab) {
              tab = id
              draw()
            }
          },
          'btn',
        )
        control.setAttribute('aria-pressed', String(tab === id))
        return control
      }),
    )
    if (tab === 'long') longTerm()
    else if (tab === 'skills') skills()
    else {
      body.replaceChildren(sub('正在读取本群记忆…'))
      void shortTerm(token).catch(() => {
        if (live() && token === revision)
          body.replaceChildren(sub('无法读取群内记忆'), quiet('重试', draw, 'refresh'))
      })
    }
  }
  draw()
}
