import { L, div, field, h, input } from '../public/ui.js'
import { fromMiB, maxBytes, maxSpaces, MiB, sameQuota, type ApplyEdit, type Overview, type Quota } from './site-data'

export function quotaFields(initial: Quota) {
  const storage = input(initial.storageBytes / MiB, '', null, {
    name: 'storage', type: 'number', min: 0, max: maxBytes / MiB, step: 'any', required: '',
  })
  const file = input(initial.fileBytes / MiB, '', null, {
    name: 'file', type: 'number', min: 0, max: maxBytes / MiB, step: 'any', required: '',
  })
  const workspaces = input(initial.workspaceLimit, '', null, {
    name: 'workspaces', type: 'number', min: 0, max: maxSpaces, step: 1, required: '',
  })

  function read(): Quota {
    try {
      const workspaceLimit = workspaces.valueAsNumber
      if (!Number.isSafeInteger(workspaceLimit) || workspaceLimit < 0 || workspaceLimit > maxSpaces)
        throw new RangeError()
      return {
        storageBytes: fromMiB(storage.valueAsNumber),
        fileBytes: fromMiB(file.valueAsNumber),
        workspaceLimit,
      }
    } catch {
      throw Error(L('请填写有效配额。容量至少为 1 字节，填 0 表示不限。', 'Enter valid quotas. Use at least one byte, or 0 for no limit.'))
    }
  }

  return {
    read,
    element: div(
      'bl-site-quota',
      field(L('总容量 (MiB)', 'Storage (MiB)'), storage),
      field(L('单附件 (MiB)', 'Per file (MiB)'), file),
      field(L('个人工作区数', 'Owned workspaces'), workspaces),
    ),
  }
}

export function actionForm(title: string, onSubmit: () => void) {
  const form = h('form', { class: 'bl-stack', 'aria-label': title })
  form.onsubmit = (event) => {
    event.preventDefault()
    if (form.isConnected) onSubmit()
  }
  return form
}

export function submitButton(label: string) {
  return h('button', { class: 'btn primary', type: 'submit' }, label)
}

export function policyEditor(snapshot: Overview, edit: ApplyEdit) {
  const quotas = quotaFields(snapshot.defaults)
  const settings = actionForm(L('站点注册与默认配额', 'Registration and default quotas'), () => {
    edit(() => {
      const registration = selected()
      const defaults = quotas.read()
      if (sameQuota(defaults, snapshot.defaults)) return ['admin-settings', { registration }]
      if (registration === snapshot.registration) return ['admin-settings', { defaults }]
      return ['admin-settings', { registration, defaults }]
    })
  })
  const modes = [
    ['closed', L('关闭注册', 'Closed'), L('已有账号可登录并接受邀请。', 'Existing accounts can sign in and accept invitations.')],
    ['invite', L('仅邀请', 'Invite only'), L('新账号需要一次性邀请链接。', 'New accounts require a single-use invitation.')],
    ['open', L('开放注册', 'Open'), L('任何人都可注册并获得私人工作区。', 'Anyone can sign up for a private workspace.')],
  ] as const
  const options = modes.map(([value, title, description]) => {
    const radio = h('input', { type: 'radio', name: 'registration', value, checked: value === snapshot.registration })
    const element = h('label', '', radio, title)
    return { radio, element, value, description }
  })
  const selection = () => options.find(({ radio }) => radio.checked)
  const selected = () => selection()?.value ?? snapshot.registration
  const note = div({ class: 'bl-sub', 'aria-live': 'polite' })
  const submit = submitButton(L('保存站点设置', 'Save site settings'))
  const update = () => {
    note.textContent = selection()?.description ?? ''
    try {
      submit.disabled = selected() === snapshot.registration && sameQuota(quotas.read(), snapshot.defaults)
    } catch {
      submit.disabled = false // The browser will report the specific invalid input.
    }
  }
  settings.append(
    h('fieldset', 'bl-site-modes',
      h('legend', 'bl-set-section-title', L('注册方式', 'Registration')),
      div('bl-row', options.map(({ element }) => element)),
      note,
    ),
    div('bl-set-section-title', L('自主注册账号的默认配额', 'Default quotas for self-registered accounts')),
    quotas.element,
    div('bl-sub', L(
      '总容量合计账号名下所有工作区的附件，包括历史版本引用的文件和已上传的分片。单附件上限按完整文件大小计算。',
      'Storage covers all workspaces the account owns, including files retained in history and uploaded parts. The per-file limit applies to the complete file.',
    )),
    div('bl-sub', L('填 0 表示不限。站长和已有账号可单独设置。调低配额会保留已有数据。',
      '0 means unlimited. Site admins and existing accounts have separate quotas. Lowering a quota preserves existing data.')),
    div('bl-row', submit),
  )
  settings.oninput = update
  update()
  return { form: settings, pristine: () => submit.disabled }
}
