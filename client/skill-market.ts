/** A full-page, workspace-scoped catalog backed by the ordinary skills library. */
import { S } from '../public/state.js'
import { btn, confirmAction, div, fail, grow, h, ib, icon, input, span, toast } from '../public/ui.js'
import { cfg, settings, skillHost } from './ai-config'
import { botIdentities } from './ai-settings-state'
import { face } from './agent-ui'
import { botSummaries, equip, type Summaries } from './bot-profile'
import type { View } from './bot-rooms'
import { chatPage } from './chat'
import { editSkill, importFile, exportFile } from './skill-editor'
import { asDraft, type Skill, type SkillDraft } from './skill-model'
import { action, badge, button, flex, quiet, row, sub } from './widgets'

type Scope = 'all' | 'workspace' | 'own' | 'builtin' | 'equipped'

function visibility(s: Skill) {
  if (s.builtin) return '内置'
  if (s.workspace) return '工作区公开'
  return s.owner && !s.members?.length ? '私密' : '指定成员'
}
function mark(s: Skill) {
  const glyph = s.builtin
    ? (
        {
          proof: 'check',
          translate: 'globe',
          meeting: 'audio',
          formula: 'database',
          summary: 'book',
          todos: 'check',
          explain: 'bulb',
          format: 'text',
        } as Record<string, string>
      )[s.id] || 'sparkles'
    : s.workspace
      ? 'people'
      : s.owner && !s.members?.length
        ? 'lock'
        : 'group'
  return div('bl-market-mark ' + (s.builtin ? 'builtin' : s.workspace ? 'public' : 'private'), icon(glyph, 20))
}

export async function skillMarket(view: View) {
  const { pane, heading, content, live, signal } = view
  const host = skillHost(live)
  const enabled = () => cfg.defaults.botRooms === true && !!cfg.roomBots
  const exit = () => chatPage(enabled() ? 'rooms' : '')
  pane.classList.add('bl-market')
  heading.replaceChildren(ib('left', '返回', exit), span('truncate', '技能市场'))
  let summaries: Summaries = {}
  if (enabled()) summaries = await botSummaries(view)
  if (!live()) return
  const bots = enabled() ? botIdentities() : []
  const attached = (id: string) => bots.filter(bot => summaries[bot.id]?.skills.includes(id))
  const root = div('bl-market-root bl-skills')
  content.replaceChildren(root)
  let scope: Scope = 'all',
    query = '',
    scroll = 0
  const editing = (draft: SkillDraft, cancel = showList, warnings?: string[]) => {
    const form = editSkill(
      host,
      draft,
      cancel,
      () => {
        query = ''
        scope = 'own'
        scroll = 0
        showList()
      },
      warnings,
    )
    root.replaceChildren(form)
    content.scrollTop = 0
  }

  function detail(skill: Skill, select = false) {
    const mine = !!skill.owner && !skill.builtin
    const who = skill.builtin ? '星念笔记' : skill.author || '工作区成员'
    const controls = div(
      'bl-skill-bar',
      quiet('返回市场', showList, 'left'),
      grow(),
      quiet('复制为新技能', () => editing(asDraft(skill, true), () => detail(skill)), 'duplicate'),
      mine ? action('编辑技能', () => editing(asDraft(skill), () => detail(skill)), 'pen') : null,
    )
    const title = div(
      'bl-market-detail-title',
      mark(skill),
      flex(
        h('h2', '', skill.name),
        row(
          badge(visibility(skill)),
          sub(who),
          skill.options.skillName ? h('code', '', skill.options.skillName) : null,
        ),
      ),
    )
    const remove = () =>
      confirmAction(
        '删除「' + skill.name + '」？',
        '使用这个技能的 Bot 和工作区成员将无法继续使用它。',
        async () => {
          if (!live()) return
          await host.remove(skill.id)
          if (live()) {
            toast('技能已删除')
            showList()
          }
        },
        '删除',
        true,
      )
    const preview = div(
      'bl-market-instructions',
      row(
        h('strong', '', 'Markdown 指令'),
        grow(),
        quiet('复制 SKILL.md', () => exportFile(skill, true), 'duplicate'),
        quiet('下载', () => exportFile(skill), 'download'),
      ),
      h('pre', 'bl-skill-prompt', skill.prompt),
      skill.options.license && sub('许可证　' + skill.options.license),
      skill.options.compatibility && sub('使用条件　' + skill.options.compatibility),
    )
    const assign = div('bl-market-assign')
    function render() {
      if (!bots.length) {
        assign.replaceChildren(
          sub('开启 AI 群聊后可以给每位 Bot 单独添加技能。'),
          ...(S.team.info.canCreate ? [quiet('群聊设置', () => settings('AI 群聊'), 'settings')] : []),
        )
        return
      }
      assign.replaceChildren(
        h('strong', '', '添加到 Bot'),
        sub(skill.builtin || skill.workspace ? '在这位 Bot 加入的群里按需使用。' : '仅在你的私人群里使用。'),
      )
      const grid = div('bl-market-bots')
      for (const bot of bots) {
        const current = summaries[bot.id]
        const keys = current?.skills || []
        const on = keys.includes(skill.id)
        const toggle = button(
          on ? '已添加' : '添加',
          async () => {
            const skills = on ? keys.filter(id => id !== skill.id) : [...keys, skill.id]
            const saved = await equip(view, bot.id, current?.version ?? 0, skills)
            if (!live()) return
            summaries[bot.id] = {
              version: saved.version,
              enabled: saved.enabled,
              count: saved.memories.length,
              skills: saved.skills,
            }
            render()
            toast(on ? '已从' + bot.name + '移除' : '已添加到' + bot.name)
          },
          on ? 'btn small bl-equipped' : 'btn small border',
          on ? 'check' : 'plus',
        )
        toggle.setAttribute('aria-label', on ? '从' + bot.name + '移除技能' : '添加到' + bot.name)
        toggle.setAttribute('aria-pressed', String(on))
        grid.append(div('bl-market-taker', face(bot.avatar, 31), span('truncate', bot.name), grow(), toggle))
      }
      assign.append(grid)
    }
    render()
    root.replaceChildren(controls, title)
    if (skill.options.description) root.append(div('bl-market-description', skill.options.description))
    root.append(...(select ? [assign, preview] : [preview, assign]))
    if (mine) root.append(button('删除技能', remove, 'btn small danger', 'trash'))
    content.scrollTop = 0
  }

  function showList() {
    if (!live()) return
    const upload = h('input', {
      type: 'file',
      accept: '.md,text/markdown',
      hidden: true,
      'aria-label': '选择 SKILL.md',
    })
    upload.onchange = async () => {
      const file = upload.files?.[0]
      if (!file) return
      upload.value = ''
      try {
        const { draft, warnings } = await importFile(file)
        if (live() && upload.isConnected) editing(draft, showList, warnings)
      } catch (e) {
        if (live()) fail(e)
      }
    }
    const header = div(
      'bl-market-header',
      flex(h('h1', '', '技能市场'), sub('挑选技能，交给合适的 Bot。')),
      row(
        upload,
        button('导入 SKILL.md', () => upload.click(), 'btn border', 'upload'),
        action('新建技能', () => editing(asDraft()), 'plus'),
      ),
    )
    const grid = div('bl-market-grid')
    const tabs = div('bl-bot-tabs')
    const field = input(
      query,
      '搜索技能、用途或作者',
      v => {
        query = v
        render()
      },
      { type: 'search', 'aria-label': '搜索市场技能' },
    )
    const search = div('bl-market-search', icon('search', 17), field)
    const items = host.items()
    function render() {
      const filters: [Scope, string, (s: Skill) => boolean][] = [
        ['all', '全部', () => true],
        ['workspace', '工作区', s => !!s.workspace || (!s.builtin && !s.owner)],
        ['own', '我的', s => !!s.owner && !s.builtin],
        ['builtin', '内置', s => !!s.builtin],
      ]
      if (bots.length) filters.push(['equipped', '已添加', s => !!attached(s.id).length])
      tabs.replaceChildren(
        ...filters.map(([id, label]) => {
          const tab = btn(
            null,
            label,
            () => {
              scope = id
              render()
            },
            'btn',
          )
          tab.setAttribute('aria-pressed', String(scope === id))
          return tab
        }),
      )
      const term = query.trim().toLowerCase()
      const accept = filters.find(([id]) => id === scope)?.[2] || filters[0][2]
      const results = items.filter(
        s =>
          accept(s) &&
          [s.name, s.author, s.options.description, s.options.skillName].some(t =>
            t?.toLowerCase().includes(term),
          ),
      )
      grid.replaceChildren()
      for (const skill of results) {
        const open = (select = false) => {
          scroll = content.scrollTop
          detail(skill, select)
        }
        const owners = attached(skill.id)
        const about = skill.options.description || skill.prompt.slice(0, 130)
        const peek = btn(
          null,
          [
            row(mark(skill), flex(h('strong', 'truncate', skill.name)), badge(visibility(skill))),
            div('bl-market-caption', about),
          ],
          () => open(),
          'bl-market-open',
        )
        peek.setAttribute('aria-label', '查看技能 ' + skill.name)
        const choose = quiet(
          owners.length ? '已添加 ' + owners.length : '添加到 Bot',
          () => open(true),
          owners.length ? 'check' : 'plus',
        )
        choose.setAttribute('aria-label', '为「' + skill.name + '」选择 Bot')
        if (owners.length) choose.classList.add('bl-equipped')
        const footer = row(
          span('truncate', skill.builtin ? '星念笔记' : skill.owner ? '我' : skill.author || '成员'),
          grow(),
          ...(owners.length ? [div('bl-bot-faces', ...owners.slice(0, 3).map(b => face(b.avatar, 21)))] : []),
          bots.length ? choose : quiet('查看', () => open(), 'right'),
        )
        grid.append(div('bl-market-card', peek, footer))
      }
      if (!results.length)
        grid.append(
          div(
            'bl-bot-empty',
            icon('grid', 24),
            h('strong', '', term ? '没有匹配的技能' : '这里还没有技能'),
            term
              ? quiet('清除搜索', () => {
                  field.value = query = ''
                  render()
                })
              : quiet('浏览全部技能', () => {
                  scope = 'all'
                  render()
                }),
          ),
        )
    }
    render()
    root.replaceChildren(header, div('bl-market-tools', tabs, search), grid)
    content.scrollTop = scroll
  }
  showList()
  document.addEventListener(
    'bl:rooms-off',
    () => {
      if (live()) chatPage('skills')
    },
    { signal },
  )
}
