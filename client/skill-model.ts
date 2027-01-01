import type { Person } from './net'

export const surfaces = { page: '页面', chat: '对话', meeting: '会议' }
export type Surface = keyof typeof surfaces
export type SkillOptions = Partial<Record<Surface, boolean>> & {
  skillName?: string
  description?: string
  license?: string
  compatibility?: string
}
export interface SkillFile {
  name: string
  prompt: string
  options: SkillOptions
}
export interface Skill extends SkillFile {
  id: string
  owner?: boolean
  builtin?: boolean
  author?: string
  workspace?: boolean
  edited?: number
  members?: string[]
}
export interface SkillDraft extends SkillFile {
  id?: string
  expected?: number
  workspace?: boolean
  members: string[]
}
export interface SkillHost {
  items(): Skill[]
  people: Person[]
  canPublish?: boolean
  active(): boolean
  reorder(order: string[]): Promise<void>
  save(data: SkillDraft): Promise<void>
  remove(id: string): Promise<void>
}

export const quick = ['improve', 'proof', 'explain', 'format']
const special: Record<string, string> = {
  meeting: '会议', todos: '选区 · 会议', fill: '数据库', formula: '公式',
  summary: '选区', shorten: '选区', longer: '选区', continue: '选区', translate: '选区', tone: '写作',
}
export const locations = (skill: Skill) =>
  skill.builtin ? special[skill.id] || '页面 · 对话'
    : (Object.keys(surfaces) as Surface[]).filter(k => skill.options[k] ?? k !== 'meeting')
        .map(k => surfaces[k]).join(' · ') || '已隐藏'

export function orderedSkills(items: readonly Skill[], priority: readonly string[]) {
  // Unpinned personal skills precede built-ins; retain server order within each section.
  const rank = new Map(priority.map((id, i) => [id, i]))
  const index = (item: Skill) => rank.get(item.id) ?? (priority.length + Number(!!item.builtin))
  return [...items].sort((a, b) => index(a) - index(b))
}

export function asDraft(skill?: Skill, duplicate = false): SkillDraft {
  const own = skill?.owner && !skill.builtin && !duplicate
  const name = skill?.name ?? ''
  return {
    id: own ? skill.id : undefined,
    ...(own ? { workspace: skill.workspace === true, expected: skill.edited } : {}),
    ...(duplicate && skill && !skill.builtin && !skill.workspace ? { workspace: false } : {}),
    name: duplicate ? Array.from(name).slice(0, 65).join('') + ' 副本' : name,
    prompt: skill?.prompt ?? '',
    options: {
      page: true, chat: true, meeting: false, ...skill?.options,
      ...(duplicate ? { skillName: '' } : {}),
    },
    members: own ? [...(skill.members ?? [])] : [],
  }
}

export function validateSkill(file: SkillFile): SkillFile {
  const name = file.name.trim()
  const slug = file.options.skillName?.trim() ?? ''
  const description = file.options.description?.trim() ?? ''
  if (!name) throw Error('请填写技能名称')
  if (Array.from(name).length > 70) throw Error('技能名称最多 70 个字')
  if (slug && (slug.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)))
    throw Error('技能标识请用小写英文字母、数字和单个连接符，最多 64 个字符')
  if (Array.from(description).length > 1024) throw Error('适用场景最多 1024 个字')
  if (!file.prompt.trim()) throw Error('请填写技能指令')
  if (Array.from(file.prompt).length > 6000) throw Error('技能指令最多 6000 个字')
  return { name, prompt: file.prompt, options: { ...file.options, skillName: slug, description: description || name } }
}
