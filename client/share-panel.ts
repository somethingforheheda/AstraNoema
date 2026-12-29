import { S, title } from '../public/state.js'
import { L, btn, closeModal, div, h, ib, icon, modal, span } from '../public/ui.js'
import type { Page } from './net'
import './share-panel.css'

type Panel = {
  page: Page
  initial: string
  share: HTMLElement
  publish?: HTMLElement
  settings: HTMLElement
  copy: HTMLElement
  helpAgent: boolean
  onChange: (tab: string) => void
}

// Use the editor's modal stack for keyboard scope, outside clicks and scroll
// locking, but pin this surface to the Share button rather than the viewport.
function placePanel(panel: HTMLElement, page: Page) {
  const trigger = () => document.querySelector<HTMLElement>(
    S.peekId === page.id ? '#peek .bl-share' : '#bar .bl-share',
  ) ?? document.querySelector<HTMLElement>('#bar .bl-share')
  const anchor = trigger()
  const screen = window.visualViewport
  function place() {
    const b = trigger()?.getBoundingClientRect()
    const vw = screen?.width ?? window.innerWidth, vh = screen?.height ?? window.innerHeight
    const x = screen?.offsetLeft ?? 0, y = screen?.offsetTop ?? 0
    const gutter = vw < 520 ? 8 : 12
    const width = Math.min(458, vw - 2 * gutter)
    const availableRight = x + vw - gutter
    const edge = b?.width ? Math.min(b.right, availableRight) : availableRight
    const top = b?.height && b.bottom >= y && b.bottom < y + vh * .38 ? b.bottom + 7 : y + gutter
    panel.style.width = width + 'px'
    panel.style.left = Math.round(Math.max(x + gutter, edge - width)) + 'px'
    panel.style.top = Math.round(top) + 'px'
    panel.style.maxHeight = Math.max(0, y + vh - top - gutter) + 'px'
  }
  place()
  const origin = anchor?.getAttribute('aria-expanded')
  anchor?.setAttribute('aria-expanded', 'true')
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
  if (anchor) observer?.observe(anchor.closest('#bar') ?? anchor)
  window.addEventListener('resize', place)
  screen?.addEventListener('resize', place)
  screen?.addEventListener('scroll', place)
  return () => {
    observer?.disconnect()
    window.removeEventListener('resize', place)
    screen?.removeEventListener('resize', place)
    screen?.removeEventListener('scroll', place)
    if (origin != null) anchor?.setAttribute('aria-expanded', origin)
    else anchor?.removeAttribute('aria-expanded')
  }
}

function helpContent() {
  const describe = (glyph: string, heading: string, text: string) => div('bl-share-help-row', icon(glyph, 17),
    div('', h('strong', '', heading), div('bl-sub', text)))
  return div('bl-share-help',
    describe('people', L('邀请协作者', 'Invite collaborators'), L(
      '选择本工作区的账号或群组。其他人可以通过一次性邀请链接加入，无需发送邮件。',
      'Choose an account or group in this workspace. Others can join with a single-use invitation link.')),
    describe('link', L('通用访问权限', 'General access'), L(
      '仅限受邀者时，拷贝链接不会增加访问权限。选择网络上的任何人并确认后，持有页面链接的人可免登录查看。',
      'Copying a restricted page link grants no access. Confirm public link access to allow viewing without signing in.')),
    describe('globe', L('发布到网络', 'Publish to web'), L(
      '发布会生成独立的公开链接。可以单独设置访问范围、有效期或停止发布。关闭一种链接不会关闭另一种。',
      'Publishing creates a separate public link with its own scope and expiration. Turning off one link leaves the other unchanged.')),
    describe('shield', L('同时收到邀请和链接', 'Invitation and link'), L(
      '账号已有权限时按账号进入。退出登录后仍可能使用公开链接。限制某个人前，请一并检查原页、发布和上级页面的链接。',
      'Account access takes priority. Signed-out visitors can still use public links. Check the page URL, published links and parent pages before restricting someone.')),
    describe('page', L('从 A 页打开 B 页', 'Opening B from A'), L(
      '沿着允许继承的子页进入 B，沿用 A 的范围。点正文里的 B 独立网址，按 B 那条链接进入。停用一个入口不会关闭其他入口。',
      'An inheriting child B uses the scope of A. A separate URL pasted into A uses the access of that URL. Disabling one route keeps the others.')))
}

export function sharePanel(opts: Panel) {
  const share = L('共享', 'Share'), publish = L('发布', 'Publish')
  const dialogTitle = L('共享「' + title(opts.page) + '」', 'Share “' + title(opts.page) + '”')
  const keys = opts.publish ? ['共享','发布'] : ['共享']
  const tabs = div({ class: 'bl-tabs bl-share-tabs', role: 'tablist', 'aria-label': dialogTitle })
  const actions = div('modal-foot bl-share-foot')
  const body = div({ class: 'modal-body bl-tab-content bl-share-body', id: 'bl-sharing-content' })
  const head = div('bl-share-head')
  const label = h('h2', { class: 'bl-share-caption' }, dialogTitle)
  const help = btn('help', L('了解共享', 'Sharing help'), () => show('help', true), 'btn bl-share-help-button', '', 14)
  const back = btn('left', '', () => show(returnTab, true), 'btn bl-share-back', L('返回', 'Back'), 15)
  const close = ib('x', L('关闭', 'Close'), () => closeModal(), 'bl-share-dismiss', 16)
  const advanced = btn('settings', L('高阶', 'Advanced'), () => show('权限设置', true), 'btn bl-share-advanced', '', 16)
  const hint = div('bl-share-hint', btn(null,
    L('在「高阶」中控制 AI 访问权限', 'Manage AI access in Advanced'),
    () => show('权限设置', true), 'btn'), ib('x', L('关闭提示', 'Dismiss tip'), () => { hint.hidden = true }, '', 14))
  const buttons = keys.map((key, i) => {
    const node = btn(null, i ? publish : share, () => show(key), 'btn')
    node.id = 'bl-sharing-tab-' + i
    node.setAttribute('role','tab')
    node.setAttribute('aria-controls', body.id)
    node.addEventListener('keydown', (e) => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      const index = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 :
        (i + (e.key === 'ArrowLeft' ? -1 : 1) + keys.length) % keys.length
      show(keys[index], true)
    })
    tabs.append(node)
    return node
  })
  let selected = '', returnTab = '共享'
  function show(tab: string, focus = false) {
    if (selected === tab) return
    const root = keys.includes(tab)
    selected = tab
    if (root) returnTab = tab
    opts.onChange(tab)
    const name = tab === 'help' ? L('了解共享', 'Sharing help') : L('高阶设置', 'Advanced settings')
    const index = keys.indexOf(tab)
    buttons.forEach((node,i) => {
      node.classList.toggle('active', i === index)
      node.setAttribute('aria-selected', String(i === index))
      node.tabIndex = i === index ? 0 : -1
    })
    if (root) {
      head.replaceChildren(tabs, help, close)
      body.setAttribute('role', 'tabpanel')
      body.removeAttribute('aria-label')
      body.setAttribute('aria-labelledby', buttons[index].id)
    } else {
      head.replaceChildren(back, span('bl-share-heading', name), close)
      body.setAttribute('role', 'group')
      body.removeAttribute('aria-labelledby')
      body.setAttribute('aria-label', name)
    }
    const view = tab === 'help' ? helpContent() : tab === '权限设置' ?
      opts.settings : tab === '发布' && opts.publish ? opts.publish : opts.share
    body.replaceChildren(view)
    body.scrollTop = 0
    if (tab === '共享') {
      actions.replaceChildren(div('bl-share-tools', advanced, opts.copy))
      if (opts.helpAgent) actions.append(hint)
    } else actions.replaceChildren()
    actions.hidden = tab !== '共享'
    if (focus) (root ? buttons[index] : back).focus({preventScroll:true})
  }
  show(keys.includes(opts.initial) || opts.initial === '权限设置' ? opts.initial : '共享')
  const other = S.pageId !== opts.page.id && S.peekId !== opts.page.id
  if (other) label.classList.add('is-other-page')
  let detach: (() => void) | undefined
  const box = modal([label, head, body, actions], {
    title: dialogTitle, cls: 'bl-modal bl-share-dialog', focus: false,
    close: () => { detach?.() },
  })
  box.dataset.page = opts.page.id
  detach = placePanel(box, opts.page)
  return box
}
