import { h, div, field, input, btn, grow, toast, download, copyText } from '../public/ui.js'
import { action, button, check, quiet, sub } from './widgets'
import { ai } from './net'
import { asDraft, surfaces, validateSkill } from './skill-model'
import type { SkillDraft, SkillFile, SkillHost, Surface } from './skill-model'

const parse = (source: string) => ai<SkillFile & { warnings?: string[] }>('skill-import', { source })
async function serialize({ name, prompt, options }: SkillFile) {
  const result = await ai<{ source: string }>('skill-export', { skillFile: { name, prompt, options } })
  return result.source
}

export async function exportFile(skill: SkillFile, copy = false) {
  const source = await serialize(skill)
  if (copy) return copyText(source)
  download(new Blob([source], { type: 'text/markdown;charset=utf-8' }), 'SKILL.md')
}

export async function importFile(file: File) {
  if (file.size > 64 * 1024) throw Error('SKILL.md 文件不能超过 64 KiB')
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  const { warnings, ...content } = await parse(source)
  return { draft: { ...asDraft(), ...content }, warnings }
}

function skillFields(draft: SkillDraft) {
  const { options } = draft
  const text = (name: string, value: string, placeholder: string, rows: number) =>
    h('textarea', { class: 'input', rows, value, placeholder, 'aria-label': name }) as HTMLTextAreaElement
  const name = input(draft.name, '例如，每周进展', null, { 'aria-label': '技能名称' })
  const slug = input(options.skillName, '留空自动生成', null, { 'aria-label': '技能标识', spellcheck: false })
  const desc = text('适用场景', options.description ?? '', '例如，汇总本周项目进展，标出延误和待决事项', 2)
  const prompt = text('Markdown 指令', draft.prompt, '## 步骤\n说明需要读取的内容和处理步骤。\n\n## 输出格式\n写下预期结构、限制或示例。', 9)
  prompt.classList.add('bl-skill-code')
  const license = input(options.license, '可选', null, { 'aria-label': '许可证' })
  const compatibility = input(options.compatibility, '例如，需要会议转录稿', null, { 'aria-label': '使用条件' })
  const positions = (Object.keys(surfaces) as Surface[]).map(key =>
    check(surfaces[key], options[key] ?? key !== 'meeting', (on: boolean) => { options[key] = on }))
  return {
    element: div('bl-skill-fields',
      div('bl-skill-pair', field('技能名称', name), field('技能标识', slug)),
      field('适用场景', desc), field('Markdown 指令', prompt),
      div('bl-skill-choices', sub('显示位置'), positions),
      h('details', 'bl-skill-more', h('summary', '', '可选信息'),
        div('bl-skill-pair', field('许可证', license), field('使用条件', compatibility))),
    ),
    read(): SkillFile {
      return validateSkill({
        name: name.value, prompt: prompt.value, options: {
          ...options, skillName: slug.value, description: desc.value,
          license: license.value, compatibility: compatibility.value,
        },
      })
    },
  }
}

function sharing(host: SkillHost, draft: SkillDraft) {
  const selected = new Set(draft.members)
  const people = host.people
  const panel = div('bl-skill-choices')
  const info = sub()
  const note = h('span', {class:'bl-skill-save-note truncate', 'aria-live':'polite'})
  let scope = host.canPublish && (draft.workspace ?? !draft.id) ? 'workspace' :
    selected.size ? 'members' : 'private'
  const recipients = div('bl-skill-choices')
  for (const id of new Set([...people.map(p => p.id), ...selected])) {
    const person = people.find(p => p.id === id)
    recipients.append(check(person?.name || '成员已不可用', selected.has(id), yes => {
      if (yes) selected.add(id)
      else selected.delete(id)
    }))
  }
  const choices = [
    ['workspace', '工作区公开', '当前工作区的所有成员都可以查看、使用和复制技能内容。'],
    ['private', '私密', '仅自己可见。私密技能不会带进多人群。'],
    ['members', '指定成员', '仅自己和下方选中的成员可以查看、使用和复制技能内容。'],
  ]
  function draw() {
    panel.replaceChildren()
    for (const [value, name, note] of choices) {
      if (value === 'members' && !recipients.childElementCount) continue
      const option = btn(null, name, () => { scope = value; draw() }, 'btn small')
      option.setAttribute('aria-pressed', String(scope === value))
      panel.append(option)
      if (scope === value) info.textContent = note
    }
    recipients.hidden = scope !== 'members'
    note.textContent = scope === 'workspace' ? '公开至工作区' : scope === 'members' ? '分享给指定成员' : '仅自己可见'
  }
  draw()
  return {
    note,
    element: host.canPublish ? div('bl-skill-access', h('strong', '', '可见范围'), panel, info, recipients) : sub('仅自己可用'),
    read() {
      if (scope === 'members' && !selected.size) throw Error('请选择共享成员，或切换为私密')
      return { workspace: scope === 'workspace', members: scope === 'members' ? [...selected] : [] }
    },
  }
}

export function editSkill(host: SkillHost, draft: SkillDraft, cancel: () => void, done: () => void, warnings?: string[]) {
  const form = document.createElement('fieldset')
  form.className = 'bl-skill-fields'
  const body = div('bl-skill-edit-body')
  const warning = h('div', { role: 'status', class: 'bl-sub' }, warnings?.join(' '))
  const error = h('div', { role: 'alert', class: 'bl-skill-error' })
  const share = sharing(host, draft)
  const raw = h('textarea', { class: 'input bl-skill-code', rows: 16, spellcheck: false, 'aria-label': 'SKILL.md 源码' }) as HTMLTextAreaElement
  let fields = skillFields(draft)
  let source = false
  let switching = false
  let acknowledged = ''
  const run = async (fn: () => Promise<void>) => {
    if (switching || !host.active() || !form.isConnected) return
    switching = form.disabled = true
    error.textContent = ''
    try {
      await fn()
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : '请检查技能内容'
    } finally {
      switching = form.disabled = false
    }
  }
  const valid = () => host.active() && form.isConnected
  const read = async () => {
    if (!source) return fields.read()
    const { warnings, ...file } = await parse(raw.value)
    if (warnings?.length && raw.value !== acknowledged) {
      acknowledged = raw.value
      warning.textContent = warnings.join(' ')
      throw Error('请检查以上提示，确认后再次保存')
    }
    return file
  }
  const select = (next: boolean) => run(async () => {
    if (next === source) return
    if (next) {
      const empty = Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type="checkbox"]), textarea'))
        .every(el => !el.value)
      raw.value = empty ? '---\nname: \ndescription: \n---\n\n## 步骤\n\n## 输出格式\n' : await serialize(fields.read())
    } else {
      const { warnings, ...file } = await parse(raw.value)
      warning.textContent = warnings?.join(' ') ?? ''
      fields = skillFields({ ...draft, ...file })
    }
    if (!valid()) return
    source = next
    render()
  })
  const fill = btn(null, '填写信息', () => select(false))
  const code = btn(null, 'SKILL.md', () => select(true))
  function render() {
    fill.setAttribute('aria-pressed', String(!source))
    code.setAttribute('aria-pressed', String(source))
    body.replaceChildren(source
      ? div('bl-skill-fields', sub('文件顶部填写 YAML 名称和描述，下方用 Markdown 编写指令。仅支持文本，不运行脚本。'), raw)
      : fields.element)
  }
  const save = action('保存技能', () => run(async () => {
    const data = await read()
    if (!valid()) return
    await host.save({ ...data, id: draft.id, expected: draft.expected, ...share.read() })
    if (valid()) {
      toast('技能已保存')
      done()
    }
  }))
  form.append(
    div('bl-skill-bar', button('返回', cancel, 'btn small', 'left'), h('strong', '', draft.id ? '编辑技能' : '新建技能'),
      grow(), div('bl-skill-tabs', fill, code)),
    share.element, warning, body, error,
    div('bl-skill-bar bl-skill-foot', share.note, grow(), quiet('取消', cancel), save),
  )
  render()
  return form
}
