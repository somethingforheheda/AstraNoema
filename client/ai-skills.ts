import { h, span, div, grow, btn, ib, input, icon, fail, toast } from '../public/ui.js'
import { action, badge, button, quiet, sub } from './widgets'
import { asDraft, locations, orderedSkills } from './skill-model'
import type { Skill, SkillDraft, SkillHost } from './skill-model'
import { animateMove, orderWriter } from './skill-order'
import { editSkill, exportFile, importFile } from './skill-editor'

function origin(s: Skill) {
  if (s.builtin) return '内置'
  if (s.workspace) return s.owner ? '工作区公开' : (s.author || '工作区') + ' · 公开'
  if (!s.owner) return s.author ? s.author + ' 分享' : '共享'
  return s.members?.length ? '共享给 ' + s.members.length + ' 人' : '个人'
}

export function skillsLibrary(host: SkillHost) {
  const root = div('bl-skills') as HTMLElement
  const results = div('bl-skill-list') as HTMLElement
  const alive = () => root.isConnected && host.active()
  let phrase = ''
  let position = 0
  let items = host.items()
  const queue = orderWriter(items.map(s => s.id), host.reorder, (ids, error) => {
    items = orderedSkills(items, ids)
    if (results.isConnected) draw()
    if (alive()) fail(error)
  })
  function show(panel: HTMLElement, scroll = 0) {
    root.replaceChildren(panel)
    const outer = root.closest('.bl-settings-body, .modal-body')
    if (outer) outer.scrollTop = scroll
  }
  function start(draft: SkillDraft, cancel = list, warnings?: string[]) {
    show(editSkill(host, draft, cancel, () => {
      items = host.items()
      phrase = ''
      position = 0
      list()
    }, warnings))
  }
  async function whenReady(run: () => void) {
    await queue.settled()
    if (!alive() || !results.isConnected) return
    position = root.closest('.bl-settings-body, .modal-body')?.scrollTop ?? 0
    run()
  }
  function detail(skill: Skill) {
    const back = () => detail(skill)
    const editable = !!skill.owner && !skill.builtin
    const confirm = div('bl-skill-bar')
    const remove = () => {
      confirm.replaceChildren(
        span('bl-skill-error', '删除后，共享成员也将无法使用这个技能。'), grow(),
        quiet('取消', () => confirm.replaceChildren()),
        button('确认删除', async () => {
          await host.remove(skill.id)
          if (!alive() || !confirm.isConnected) return
          items = host.items()
          toast('技能已删除')
          list()
        }, 'btn danger'),
      )
    }
    const { skillName, description, license, compatibility } = skill.options
    show(div('bl-skill-fields',
      div('bl-skill-bar',
        quiet('技能', list, 'left'), grow(),
        quiet('复制为新技能', () => start(asDraft(skill, true), back), 'duplicate'),
        editable && action('编辑', () => start(asDraft(skill), back), 'edit')),
      h('h3', '', skill.name),
      div('bl-skill-choices', badge(origin(skill)), skillName && h('code', '', skillName), sub(locations(skill))),
      description && div('bl-skill-text', description),
      h('strong', '', 'Markdown 指令'),
      h('pre', 'bl-skill-prompt', skill.prompt),
      license && sub('许可证　' + license), compatibility && sub('使用条件　' + compatibility),
      div('bl-skill-bar',
        quiet('复制 SKILL.md', () => exportFile(skill, true), 'duplicate'),
        quiet('下载', () => exportFile(skill), 'download'), grow(),
        editable && button('删除', remove, 'btn small danger', 'trash')),
      confirm,
    ))
  }
  function draw() {
    const query = phrase.trim().toLowerCase()
    const visible = !query ? items : items.filter(s =>
      [s.name, s.options.skillName, s.options.description, s.author].some(v => v?.toLowerCase().includes(query)))
    results.replaceChildren()
    const nodes = new Map<string, HTMLElement>()
    const updateArrows = () => {
      items.forEach((item, index) => {
        const el = nodes.get(item.id)
        if (!el) return
        const [up, down] = el.querySelectorAll<HTMLButtonElement>('.icon-btn')
        up.disabled = !index
        down.disabled = index === items.length - 1
      })
    }
    function move(skill: Skill, by: number) {
      const i = items.indexOf(skill)
      const j = i + by
      if (query || !items[j] || !alive()) return
      const from = nodes.get(skill.id)!
      const target = nodes.get(items[j].id)!
      animateMove(results, () => {
        const other = items[j]
        items[j] = skill
        items[i] = other
        if (by > 0) from.before(target)
        else from.after(target)
        updateArrows()
      })
      void queue.write(items.map(s => s.id))
    }
    for (const skill of visible) {
      const open = btn(null,
        [icon(skill.builtin ? 'sparkles' : 'text', 17), div('bl-skill-caption', span('truncate', skill.name),
          skill.options.description && sub(skill.options.description))],
        () => whenReady(() => detail(skill)), 'bl-skill-open')
      open.setAttribute('aria-label', '查看技能 ' + skill.name)
      const el = div('bl-skill-row', open, span('bl-skill-origin truncate', origin(skill)),
        !query && ib('up', '上移 ' + skill.name, () => move(skill, -1), '', 16),
        !query && ib('down', '下移 ' + skill.name, () => move(skill, 1), '', 16))
      el.dataset.skillId = skill.id
      nodes.set(skill.id, el)
      results.append(el)
    }
    if (!visible.length) results.append(sub(query ? '没有匹配的技能' : '还没有技能'))
    if (!query) updateArrows()
  }
  function list() {
    const search = input(phrase, '搜索技能', (next: string) => { phrase = next; draw() }, { type: 'search' })
    const upload = h('input', { type: 'file', accept: '.md,text/markdown', hidden: true }) as HTMLInputElement
    upload.onchange = async () => {
      const file = upload.files?.[0]
      if (!file) return
      upload.value = ''
      try {
        const { draft, warnings } = await importFile(file)
        if (upload.isConnected) await whenReady(() => start(draft, list, warnings))
      } catch (err) {
        if (upload.isConnected) fail(err)
      }
    }
    draw()
    show(div('bl-skill-fields',
      div('bl-skill-bar bl-skill-tools', search, grow(), upload,
        quiet('导入 SKILL.md', () => upload.click(), 'upload'),
        action('新建技能', () => whenReady(() => start(asDraft())), 'plus')),
      results,
    ), position)
  }
  list()
  return { content: [root] }
}
