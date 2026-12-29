import { L, div, h, icon, input, span, type Child } from '../public/ui.js'

export function accountName() {
  return input('', L('输入账号', 'Username'), null, {
    name: 'username', autocomplete: 'username', required: '', maxLength: 48,
    autocapitalize: 'off', spellcheck: false,
  })
}

export function displayName() {
  return input('', L('显示名称', 'Display name'), null, {
    name: 'name', autocomplete: 'nickname', maxlength: 36,
  })
}

export function password(current: boolean) {
  return input('', current ? L('输入密码', 'Password') : L('至少 12 个字符', 'At least 12 characters'), null, {
    type: 'password', name: 'password', required: '', minlength: current ? 1 : 12,
    maxlength: 256, autocomplete: current ? 'current-password' : 'new-password',
  })
}

export function errorText(error: unknown, fallback = L('操作失败，请重试', 'Could not complete the request. Try again.')) {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}

export function authPage() {
  document.title = L('星念笔记 · AstraNoema', 'AstraNoema · 星念笔记')
  const signature = div('bl-signature', '星念笔记', span('', '· AstraNoema'))
  const panel = div('bl-gate')
  const boot = document.querySelector('#boot')
  if (boot) boot.replaceWith(panel)
  else document.body.append(panel)
  return (title: string, intro: string, form: HTMLElement, focus: HTMLElement) => {
    form.classList.add('bl-auth')
    form.prepend(
      div('bl-wordmark', h('img', { src: '/boundless.svg?v=2', width: 42, height: 42, alt: '' })),
      h('h1', '', title),
      div('bl-sub', intro),
    )
    panel.replaceChildren(form, signature)
    panel.scrollTop = 0
    focus.focus({ preventScroll: true })
  }
}

export function authSubmit(label: string) {
  return h('button', { type: 'submit', class: 'btn primary bl-next' }, label, icon('arrow', 17))
}

// Native form validation runs before the submit handler. Disable controls
// during the request so the address, challenge and action stay paired.
export function authForm(run: () => Promise<void>, ...children: Child[]) {
  const alert = div({ class: 'bl-error', role: 'alert' })
  const fields = h('fieldset', 'bl-stack bl-auth-fields', children)
  const form = h('form', 'bl-auth-form', fields, alert)
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (!form.isConnected || fields.disabled) return
    alert.textContent = ''
    form.setAttribute('aria-busy', 'true')
    fields.disabled = true
    try {
      await run()
    } catch (error) {
      if (form.isConnected) alert.textContent = errorText(error)
    } finally {
      fields.disabled = false
      form.removeAttribute('aria-busy')
    }
  }
  return form
}
