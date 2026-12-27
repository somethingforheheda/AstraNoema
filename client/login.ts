import { L, h, div, btn, field, preferences } from '../public/ui.js'
import { accountName, authForm, authPage, authSubmit, displayName, errorText, password } from './auth-form'
import { send, workspaceBase } from './net'
import { homeVisit, inviteTarget, siteHome, type Registration, type SiteActor } from './site-route'

type LoginOptions = {
  claim?: boolean
  ready?: boolean
  hasPassword?: boolean
  lab?: boolean
  siteActor?: SiteActor
  registration?: Registration
}

type Mode = 'login' | 'join' | 'claim' | 'setup'

function labAccounts(signIn: (username: string) => void) {
  return div(
    'bl-tip',
    h('strong', '', L('本机示例 · 模拟模型', 'Local demo · simulated model')),
    div('bl-sub', L('重启示例服务会清空内容。请勿输入个人资料。', 'Restarting the demo clears its contents. Avoid entering personal data.')),
    div(
      'bl-row',
      btn(null, L('体验林夏 · 所有者', 'Try Lin · Owner'), () => signIn('sample'), 'btn border'),
      btn(null, L('体验陈晨 · 成员', 'Try Chen · Member'), () => signIn('chen'), 'btn border'),
    ),
  )
}

export function login(cfg: LoginOptions) {
  preferences()
  const show = authPage()
  const route = location.hash
  const invite = new URLSearchParams(route.slice(1)).get('join') || ''
  const closed = cfg.registration === 'closed'
  const canRegister = !invite && !cfg.siteActor && cfg.ready && !cfg.claim && cfg.registration === 'open'
  const initial: Mode = cfg.claim ? 'claim' : invite && !closed ? 'join' : cfg.ready ? 'login' : 'setup'

  function render(mode: Mode, notice = '') {
    const signingIn = mode === 'login'
    const current = signingIn || (mode === 'claim' && !!cfg.hasPassword)
    const user = accountName()
    const name = displayName()
    const pass = password(current)
    const remember = h('input', { type: 'checkbox', checked: true })
    const copy = {
      login: [
        L('登录无界笔记', 'Sign in to Boundless'),
        invite ? L('登录后可以确认是否接受邀请。', 'Sign in to review this invitation.')
          : L('使用你的账号和密码继续。', 'Continue with your username and password.'),
        L('登录', 'Sign in'),
      ],
      join: [
        L('接受邀请', 'Accept invitation'),
        L('填写新账号，邀请仅可使用一次。', 'Create a new account with this single-use invitation.'),
        L('加入工作区', 'Join workspace'),
      ],
      claim: [
        L('认领旧工作区', 'Claim your workspace'),
        cfg.hasPassword
          ? L('选一个账号名，并用原工作区密码验证。原有笔记仍然只对你可见。', 'Choose a username and verify your original workspace password. Your notes stay private.')
          : L('原工作区没有设置密码。请在本机创建所有者账号。', 'Create an owner account on this device for the workspace without a password.'),
        L('认领并进入', 'Claim and continue'),
      ],
      setup: [
        L('创建你的工作区', 'Create your workspace'),
        L('第一个账号将成为工作区所有者。', 'The first account will own this workspace.'),
        L('创建并进入', 'Create and continue'),
      ],
    }[mode]
    const form = authForm(async () => {
      const reply = await send(mode, {
        username: user.value, password: pass.value,
        ...(signingIn ? { remember: remember.checked } : { name: name.value }),
        ...(mode === 'join' && { invite }),
      })
      if (!form.isConnected) return
      pass.value = ''
      if (!signingIn) history.replaceState(null, '', workspaceBase + '/')
      if (signingIn && !workspaceBase && homeVisit(location.hash) && siteHome(reply?.redirect))
        location.replace(reply.redirect)
      else location.reload()
    },
    cfg.lab && signingIn && labAccounts((id) => {
      user.value = id
      pass.value = 'boundless-sample'
      remember.checked = false
      form.requestSubmit()
    }),
    field(L('账号', 'Username'), user),
    !signingIn && field(L('显示名称', 'Display name'), name),
    field(current ? signingIn ? L('密码', 'Password') : L('原工作区密码', 'Original password')
      : L('密码 · 至少 12 个字符', 'Password · at least 12 characters'), pass),
    signingIn && h('label', 'bl-inline', remember, L('在此设备上保持登录', 'Stay signed in on this device')),
    authSubmit(copy[2]),
    mode === 'join' && btn(null, L('使用已有账号登录', 'Sign in with an existing account'), () => render('login'), 'btn border'),
    signingIn && invite && !closed && btn(null, L('使用邀请创建账号', 'Create an account with this invitation'), () => render('join'), 'btn border'),
    signingIn && canRegister && btn(null, L('注册账号', 'Create an account'), () => register(form), 'btn border'),
    signingIn && !invite && !canRegister && !closed && div('bl-sub bl-center',
      L('还没有账号？请向管理员或页面所有者索取邀请链接。', 'Need an account? Ask an admin or page owner for an invitation.')),
    signingIn && closed && div('bl-sub bl-center', L('本站已关闭新账号注册。', 'New account registration is closed.')),
    notice && div({ class: 'bl-error', role: 'alert' }, notice),
    )
    show(copy[0], copy[1], form, user)
  }

  async function register(previous?: HTMLElement) {
    if (workspaceBase) return location.assign('/#register')
    try {
      const { registerPage } = await import('./register')
      if (previous && (!previous.isConnected || previous.hasAttribute('aria-busy'))) return
      registerPage(show, () => {
        if (location.hash === '#register') history.replaceState(null, '', '/')
        render('login')
      })
    } catch (e) {
      if (!previous || previous.isConnected) render('login', errorText(e))
    }
  }

  if (canRegister && route === '#register') return register()
  render(initial)
}

function visitWorkspace(hash = '') {
  history.replaceState(null, '', workspaceBase + '/' + hash)
  location.reload()
}

function accountLabel(actor: SiteActor) {
  return actor.username && actor.username !== actor.name
    ? L(actor.name + '（' + actor.username + '）', actor.name + ' (' + actor.username + ')')
    : actor.name
}

export function accept(cfg: { actor?: SiteActor; siteActor?: SiteActor; siteHome?: string }) {
  preferences()
  const actor = cfg.actor && cfg.actor.id !== cfg.siteActor?.id ? cfg.actor : cfg.siteActor
  const invite = new URLSearchParams(location.hash.slice(1)).get('join')
  if (!actor || !invite) return visitWorkspace()
  const submit = authSubmit(L('使用当前账号接受邀请', 'Accept with this account'))
  const form = authForm(async () => {
    if (cfg.actor) {
      const { page } = await send<{ page?: string | null }>('accept', { invite })
      if (form.isConnected) visitWorkspace(page ? '#/' + page : '')
      return
    }
    const workspace = workspaceBase.slice(3)
    const reply = await send('accept', { workspace, invite }, '/api/site')
    if (!form.isConnected) return
    if (reply?.ok !== true || !inviteTarget(reply.redirect, workspace))
      throw Error(L('未收到邀请目标，请刷新后重试', 'Invitation destination missing. Refresh to try again.'))
    // Changing only the fragment does not reload the current login gate.
    history.replaceState(null, '', reply.redirect)
    location.reload()
  }, submit, btn(null, L('返回工作区', 'Back to workspace'), () => {
    if (!cfg.actor) location.replace(siteHome(cfg.siteHome) ? cfg.siteHome : '/')
    else visitWorkspace()
  }, 'btn border'))
  const name = accountLabel(actor)
  authPage()(
    L('接受邀请', 'Accept invitation'),
    L('当前已登录为 ' + name + '。若要使用其他账号，请在无痕窗口打开邀请链接。',
      'Signed in as ' + name + '. Open the invitation in a private window to use another account.'),
    form, submit,
  )
}

type AccessOptions = { home: string; local?: () => void; kind?: string }

function localLogin(open?: () => void) {
  return open && btn(null, L('使用工作区独立账号登录', 'Sign in with a separate workspace account'), open, 'btn border')
}

export function workspaceAccess(actor: SiteActor, { home, local }: AccessOptions) {
  preferences()
  const name = accountLabel(actor)
  const link = h('a', { class: 'btn primary', href: home }, L('前往我的工作区', 'Go to my workspace'))
  authPage()(
    L('此账号暂无工作区访问权限', 'You don’t have access to this workspace'),
    L('当前账号 · ' + name + '。如需加入，请向工作区成员索取邀请链接。',
      'Signed in as ' + name + '. To join, ask a workspace member for an invitation link.'),
    div('bl-stack', link, localLogin(local)), link,
  )
}

export function sharedPageAccess(page: string, actor: SiteActor, { home, local, kind }: AccessOptions) {
  preferences()
  const name = accountLabel(actor)
  const status = div({ class: 'bl-sub', role: 'status' })
  const request = kind && ['owner', 'admin', 'member'].includes(kind)
    ? btn(null, L('申请访问', 'Request access'), async (_: Event, button: HTMLButtonElement) => {
        button.disabled = true
        try {
          await send('request', { page })
          status.textContent = L('如果页面仍然存在，所有者会收到申请。', 'If this page exists, its owner will receive your request.')
        } catch (e) {
          button.disabled = false
          status.textContent = errorText(e, L('申请访问失败，请重试', 'Could not request access. Please try again.'))
        }
      }, 'btn primary')
    : null
  const link = h('a', { class: 'btn border', href: home }, L('前往我的工作区', 'Go to my workspace'))
  authPage()(
    L('此账号暂无页面访问权限', 'You don’t have access to this page'),
    L('当前账号 · ' + name + '。你仍可在原标签页里查看公开分享。',
      'Signed in as ' + name + '. You can still view the public link in its original tab.'),
    div('bl-stack', status, request, link, localLogin(local)), request ?? link,
  )
}
