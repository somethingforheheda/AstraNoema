import { L, h, div, btn, field, input } from '../public/ui.js'
import { accountName, authForm, authSubmit, displayName, errorText, password, type authPage } from './auth-form'
import { Issue, send } from './net'
import { siteHome } from './site-route'

type Challenge = { challengeId: string; image: string; alternative: string; expiresAt: number }

// The picture and the text describe the same one-use challenge. Never
// persist an answer or issue another request just to switch formats.
function challengeField(submit: HTMLButtonElement) {
  const prompt = div({ class: 'bl-challenge-prompt', 'aria-live': 'polite' })
  const answer = input('', L('输入答案', 'Answer'), null, {
    name: 'answer', autocomplete: 'off', inputmode: 'numeric', required: '', maxlength: 12, spellcheck: false,
  })
  const failure = div({ class: 'bl-error', role: 'alert' })
  answer.pattern = '[0-9]+'
  let task: Challenge | undefined
  let request: AbortController | undefined
  let asText = false
  const swap = btn(null, '', () => {
    asText = !asText
    draw()
  }, 'btn blue')
  const refresh = btn('refresh', L('换一题', 'New challenge'), () => load(true), 'btn')
  const root = div(
    'bl-challenge',
    div('bl-row', h('strong', '', L('人机验证', 'Human verification')), swap, refresh),
    prompt, failure, answer,
  )
  function draw() {
    const item = task
    swap.hidden = !item
    submit.disabled = answer.disabled = !item
    if (!item) return
    const label = asText ? L('使用图片题', 'Show image') : L('使用文字题', 'Show text')
    swap.textContent = label
    swap.setAttribute('aria-label', label)
    if (asText) {
      prompt.replaceChildren(item.alternative)
      answer.setAttribute('aria-label', L('输入答案', 'Answer') + ' · ' + item.alternative)
    } else {
      const image = h('img', { src: item.image, alt: L('验证题目，可切换为文字题', 'Challenge. Text version available.') })
      image.onerror = () => {
        if (image.isConnected && task === item) {
          asText = true
          draw()
          swap.hidden = true
        }
      }
      prompt.replaceChildren(image)
      answer.setAttribute('aria-label', L('输入答案', 'Answer'))
    }
  }
  async function load(focus = false) {
    if (!root.isConnected || request) return
    task = undefined
    refresh.disabled = true
    answer.value = ''
    failure.textContent = ''
    prompt.textContent = L('正在加载题目…', 'Loading challenge…')
    draw()
    const pending = request = new AbortController()
    try {
      const item = await send<Challenge>('challenge', {}, '/api/site', pending.signal)
      if (pending.signal.aborted || !root.isConnected) return
      if (!item || typeof item.challengeId !== 'string' || !item.challengeId ||
          typeof item.image !== 'string' || !item.image.startsWith('data:image/png;base64,') ||
          typeof item.alternative !== 'string' || !item.alternative ||
          !Number.isSafeInteger(item.expiresAt)) throw Error(L('题目不可用，请换一题', 'Challenge unavailable. Request a new one.'))
      task = item
      draw()
      if (focus) answer.focus()
    } catch (e) {
      if (!pending.signal.aborted && root.isConnected) {
        prompt.replaceChildren()
        failure.textContent = errorText(e)
      }
    } finally {
      refresh.disabled = false
      request = undefined
    }
  }
  return {
    root, load,
    cancel: () => request?.abort(),
    read() {
      if (!task) throw Error(L('请先加载验证题目', 'Load a challenge first.'))
      if (task.expiresAt <= Date.now()) throw Error(L('题目已过期，请重新作答', 'Challenge expired. Please try again.'))
      return { challengeId: task.challengeId, answer: answer.value.trim() }
    },
    invalidate() {
      task = undefined
      answer.value = ''
      prompt.replaceChildren()
      draw()
    },
  }
}

export function registerPage(show: ReturnType<typeof authPage>, back: () => void) {
  const user = accountName()
  const name = displayName()
  const pass = password(false)
  const remember = h('input', { type: 'checkbox', checked: true })
  const submit = authSubmit(L('注册并进入私人工作区', 'Create my private workspace'))
  const challenge = challengeField(submit)
  const form = authForm(async () => {
    try {
      const reply = await send('register', {
        username: user.value.trim(), password: pass.value, name: name.value.trim(),
        remember: remember.checked, ...challenge.read(),
      }, '/api/site')
      if (!form.isConnected) return
      if (reply?.ok !== true || !siteHome(reply.redirect))
        throw Error(L('未收到私人工作区地址，请返回登录', 'Workspace address missing. Return to sign in.'))
      pass.value = ''
      location.replace(reply.redirect)
    } catch (e) {
      if (!form.isConnected) return
      challenge.invalidate()
      if (!(e instanceof Issue && (e.status === 429 || e.status === 403))) void challenge.load()
      throw e
    }
  },
  field(L('账号', 'Username'), user),
  field(L('显示名称（可选）', 'Display name (optional)'), name),
  field(L('密码 · 至少 12 个字符', 'Password · at least 12 characters'), pass),
  challenge.root,
  h('label', 'bl-inline', remember, L('在此设备上保持登录', 'Stay signed in on this device')),
  submit,
  btn(null, L('返回登录', 'Back to sign in'), () => { challenge.cancel(); back() }, 'btn border'),
  )
  show(
    L('注册星念笔记', 'Create an AstraNoema account'),
    L('注册后将创建独立的私人工作区。使用 AI 时，请在设置中添加自己的 API Key。',
      'You’ll get your own private workspace. Add your own API key in Settings to use AI.'),
    form, user,
  )
  void challenge.load()
}
