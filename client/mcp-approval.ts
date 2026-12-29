import { div, h, icon, span } from '../public/ui.js'
import { sub } from './widgets'

type ApprovalMode = 'review' | 'ask' | 'trusted'

const modes = {
  review: { label: '版本校验', summary: '版本一致时直接写入已授权内容，含批量操作、删除和公开页。版本变化时需重新读取。' },
  ask: { label: '每次确认', summary: '每次写入前都由你确认。' },
  trusted: { label: '免审批 · 完全信任', summary: '直接执行授权范围内的操作，包括删除和批量修改。' },
} as const

export function normalizeApproval(value: unknown): ApprovalMode {
  return value === 'ask' || value === 'trusted' ? value : 'review'
}

export function hasWriteRights(rights: Iterable<string>): boolean {
  for (const right of rights) if (['create', 'update', 'upload', 'delete'].includes(right)) return true
  return false
}

export function approvalBadge(mode: ApprovalMode) {
  return h(
    'span',
    {
      class: 'bl-badge' + (mode === 'trusted' ? ' mc-badge-trusted' : ''),
      'data-approval-badge': mode,
    },
    modes[mode].label,
  )
}

export function approvalSummary(mode: ApprovalMode) {
  return h(
    'div',
    { class: 'bl-sub mc-link-approval', 'data-approval-mode': mode },
    mode === 'trusted' ? '共享页和公开页的修改也会直接生效。' : modes[mode].summary,
  )
}

let approvalSeq = 0

export function approvalGroup(initial: unknown, canWrite: () => boolean, editing: boolean) {
  const name = 'mc-approval-' + ++approvalSeq
  const previous = normalizeApproval(initial)
  let mode = previous
  const group = h('div', {
    class: 'mc-approval-group',
    role: 'radiogroup',
    'aria-label': '审批模式',
    'data-approval-group': 'true',
  })
  const warning = h(
    'div',
    { class: 'mc-approval-warning', role: 'alert', 'data-trusted-warning': 'true' },
    icon('alert', 16),
    span('', '共享页和公开页的修改也会直接生效。请仅为信任的应用开启。'),
  )
  const note = h('div', {
    class: 'bl-sub mc-approval-note',
    'aria-live': 'polite',
    'data-approval-note': 'true',
  })
  const entries = (Object.keys(modes) as ApprovalMode[]).map((value) => {
    const opt = modes[value]
    const radio = h('input', {
      type: 'radio',
      name,
      value,
      'aria-label': opt.label,
      onchange: () => {
        if (radio.checked) mode = value
        sync()
      },
    }) as HTMLInputElement
    const label = h(
      'label',
      {
        class: 'mc-approval-option' + (value === 'trusted' ? ' is-danger' : ''),
        'data-approval-option': value,
      },
      radio,
      div('mc-approval-copy', span('mc-approval-title', opt.label), sub(opt.summary)),
    )
    group.append(label)
    return { value, radio, label }
  })
  function sync() {
    const writable = canWrite()
    if (!writable && mode === 'trusted') mode = 'review'
    for (const { value, radio, label } of entries) {
      radio.disabled = !writable && value === 'trusted'
      radio.checked = mode === value
      label.classList.toggle('is-selected', radio.checked)
      label.classList.toggle('is-disabled', radio.disabled)
    }
    warning.hidden = mode !== 'trusted'
    const hints = []
    if (!writable) hints.push('只读连接无法开启免审批。')
    if (editing && mode !== previous) hints.push('保存后，这个连接之前的待确认请求将失效。')
    note.textContent = hints.join('')
    note.hidden = !hints.length
  }
  sync()
  return {
    el: div('mc-approval-section', h('strong', '', '审批模式'), group, note, warning),
    sync,
    value(): ApprovalMode {
      sync()
      return mode
    },
  }
}
