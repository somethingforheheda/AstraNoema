import { S, title, sessionOwner } from '../public/state.js'
import { div, icon, input, closeModal, grow, toast } from '../public/ui.js'
import { pages } from '../public/model.js'
import { allowedDatabase, allowedPage, type AgentGrant } from './ai-sources'
import { check, sub, quiet, box, action } from './widgets'
import { sourceHints } from './composer'

export function sourceChooser(
  picks: Set<string>,
  dbs: Set<string>,
  save: (pages: Set<string>, dbs: Set<string>) => void,
  cancel?: () => void,
  ownedOnly = false,
  grant?: AgentGrant,
) {
  const current = sessionOwner()
  let saved = false
  const list = div('bl-sources')
  const next = new Set(picks),
    tables = new Set(dbs)
  const choices: { glyph?: string; title: string; id: string; set: Set<string> }[] = []
  for (const d of Object.values(S.doc.dbs)) {
    if (!allowedDatabase(d.id, grant, ownedOnly)) continue
    choices.push({
      glyph: 'table',
      title: (typeof d.title === 'string' && d.title || title(S.doc.pages[d.page])) + ' · ' + d.order.length + ' 条记录',
      set: tables,
      id: d.id,
    })
  }
  const visiblePages = pages(S.doc).filter(
    p => allowedPage(p, grant) && (!ownedOnly || S.team.role(p) === 5),
  )
  const hints = sourceHints(visiblePages)
  for (const p of visiblePages) {
    const hint = hints.get(p.id)
    choices.push({ title: (typeof p.icon === 'string' ? p.icon : '') + ' ' + title(p) + (hint ? ' · ' + hint : ''), set: next, id: p.id })
  }
  if (ownedOnly || grant?.fixed) {
    for (const set of [next, tables]) {
      const allowed = new Set(choices.filter(entry => entry.set === set).map(entry => entry.id))
      for (const id of set) if (!allowed.has(id)) set.delete(id)
    }
  }
  const draw = (q = '', limit = 100) => {
    list.replaceChildren()
    const matching = choices.filter((x) => x.title.toLowerCase().includes(q.toLowerCase()))
    for (const entry of matching.slice(0, limit)) {
      const { set, id } = entry
      const field = check(entry.title, set.has(id), (on: boolean) => (on ? set.add(id) : set.delete(id)))
      if (entry.glyph) field.querySelector('input')?.after(icon(entry.glyph, 16))
      list.append(field)
    }
    if (!matching.length) list.append(sub('没有可用来源'))
    if (matching.length > limit)
      list.append(quiet('继续显示 · 剩余 ' + (matching.length - limit), () => draw(q, limit + 100)))
  }
  const query = input('', '搜索来源', (value: string) => draw(value))
  draw()
  box(
    ownedOnly ? '选择任务来源' : '选择上下文',
    [
      query,
      sub(
        ownedOnly
          ? '仅列出允许 AI 访问且你有完全访问权限的来源。选择数据库会包含其中可读的记录。'
          : grant?.fixed
            ? '仅列出代理和你都能访问的来源。'
            : '仅包含明确勾选的页面。勾选数据库会包含你有权访问的记录和字段。',
      ),
      list,
    ],
    [
      quiet('清空', () => {
        next.clear()
        tables.clear()
        draw()
      }),
      grow(),
      action('添加', () => {
        // A permission change can arrive while the picker is open.
        if (!current() || ![...next].every(id => {
          const page = S.doc.pages[id]
          return allowedPage(page, grant) && (!ownedOnly || S.team.role(page) === 5)
        }) || ![...tables].every(id => allowedDatabase(id, grant, ownedOnly))) {
          toast('来源或权限已变化，请重新选择')
          return
        }
        saved = true
        closeModal()
        save(next, tables)
      }),
    ],
    465,
    query,
    () => {
      if (!saved) cancel?.()
    },
  )
}
