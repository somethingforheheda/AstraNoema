import { S, type NavigationOptions } from '../public/state.js'
import {
  L,
  btn, closeModal, copyText, dismiss, div, fail, grow, h, ib, icon, item, line, pop, pref, preferences, toast,
} from '../public/ui.js'
import { trashed, uid } from '../public/model.js'
import { sidebarClosed, renderBar } from '../public/navigation.js'
import { chatSettings, settings, update } from './ai-config'
import { chatTransport, loadChat } from './chat-api'
import { chatFeed } from './chat-feed'
import { chatDrafts, historyDialog, lastChat, rememberChat } from './chat-history'
import { ChatInput, type ChatOptions } from './chat-input'
import { ChatSession, chatOwner } from './chat-session'
import { chatToolbar } from './chat-toolbar'
import { openingFocus } from './chat-view'
import { previewStage } from './draft'
import { type Selection, closeInlineWriter, currentSelection } from './inline'
import { Issue, type Page } from './net'
import type { QuickTask } from './page-context'
import { paneLive, changePane, enterPane, installPaneResize } from './panels'
import { hide, quiet, sidebarClosedIfNeeded, sub } from './widgets'

export { sourceChooser } from './chat-picker'

export function historyChat() {
  if (!S.team.public && S.team.aiEnabled !== false) historyDialog(id => chatPage(id))
}

export const inChatPage = () => !!document.querySelector('#main > .bl-chat-page')

// Only the still-mounted conversation that created this pair of history
// entries can resume. No draft or user data is stored in browser history.
const visits = new WeakMap<Element, (id?: string) => boolean>()
function resumeVisit(id?: string) {
  const pane = document.querySelector('[data-pane="chat"]')
  return pane && visits.get(pane)?.(id)
}

export function leaveChatPage() {
  if (inChatPage() && (location.hash.startsWith('#/ai/') || !resumeVisit())) hide()
}

export function backToNote() {
  if (history.state?.chatReturn) history.back()
  else leaveChatPage()
}

export function chatPage(id = '', fromHistory = false, options: ChatOptions = {}) {
  if (S.team.public || S.team.aiEnabled === false) return
  if (fromHistory && resumeVisit(id)) return
  const hash = '#/ai/' + id
  if (!fromHistory && location.hash !== hash) {
    if (inChatPage()) history.replaceState(history.state, '', hash)
    else history.pushState({ boundlessBack: true, chatReturn: location.hash || '#/' }, '', hash)
  }
  if (id === 'rooms' || id === 'rooms-new' || id === 'skills' || id.startsWith('room-') || id.startsWith('profile-')) {
    void roomPage(id.split('?')[0]).catch(fail)
    S.team.refreshSidebar?.('rooms-route')
    return
  }
  if (document.querySelector('#sidebar .bl-room-tab.active')) S.team.refreshSidebar?.('rooms-route')
  void chat(undefined, { ...options, full: true, id }).catch(fail)
}

function chatLayout(full: () => boolean) {
  hide(true)
  sidebarClosedIfNeeded()
  const heading = h('h3', '', L('星念笔记 AI', 'AstraNoema AI'))
  const content = div('bl-pane-body')
  const bottom = div('bl-pane-foot')
  const head = div('')
  const pane = h(
    'section',
    { class: 'bl-pane', 'data-pane': 'chat', 'aria-label': L('星念笔记 AI', 'AstraNoema AI') },
    head,
    content,
    bottom,
  )
  installPaneResize(pane, pref, preferences)
  function place(wide: boolean, tools: HTMLElement[], floating = false) {
    if (wide) {
      closeInlineWriter()
      S.closePeek()
      S.releaseBlocks?.()
      S.rows.clear()
      S.cell = null
      S.team.stopFollowing()
      document.querySelector('#format')?.replaceChildren()
      document.querySelector('#workspace')?.classList.remove('float')
    }
    head.className = wide ? 'bl-chat-top' : 'bl-row bl-chat-side-head'
    const close = ib('expand', wide ? '返回笔记' : '收起面板', wide ? backToNote : hide, 'bl-chat-collapse')
    if (!wide) close.append(icon('minus'))
    head.replaceChildren(
      ...(wide ? [ib('panel', '打开侧边栏', () => sidebarClosed(false), 'bl-chat-nav', 19)] : []),
      heading,
      grow(),
      ...tools,
      close,
    )
    pane.classList.toggle('bl-chat-page', wide)
    pane.classList.toggle('bl-floating', !wide && floating)
    document.querySelector(wide ? '#main' : '#workspace')!.append(pane)
    renderBar()
    S.team.signal()
  }
  pane.addEventListener('bl:closing', () => {
    if (!pane.classList.contains('bl-chat-page')) return
    queueMicrotask(() => {
      if (inChatPage()) return
      if (location.hash.startsWith('#/ai/')) {
        history.replaceState(null, '', S.pageId ? '#/' + S.pageId : '#/')
      }
      if (pane.classList.contains('bl-rooms')) S.team.refreshSidebar?.('rooms-route')
      renderBar()
      S.team.signal()
    })
  })
  return { pane, content, bottom, heading, place, get full() { return full() } }
}

async function roomPage(id: string) {
  closeModal()
  dismiss()
  const owner = chatOwner()
  const view = chatLayout(() => true)
  const market = id === 'skills'
  view.heading.textContent = market ? '技能市场' : 'AI 群聊'
  view.pane.classList.add('bl-rooms')
  const close = new AbortController()
  const live = () => !close.signal.aborted && owner.current() && paneLive(view.pane)
  const leave = () => close.abort()
  view.pane.addEventListener('bl:closing', leave, { once: true })
  window.addEventListener('bl:end', leave, { signal: close.signal })
  document.addEventListener('bl:clear-chat-drafts', leave, { signal: close.signal })
  enterPane(view.pane, () => view.place(true, [
    ib('comment', '普通对话', () => chatPage()),
    market
      ? ib('settings', '管理技能', () => settings('技能'))
      : ib('grid', '浏览技能市场', () => chatPage('skills')),
    ...(!market ? [ib('settings', 'AI 群聊设置', () => settings('AI 群聊'))] : []),
  ]))
  view.content.append(sub(market ? '正在打开技能市场…' : '正在打开群聊…'))
  try {
    const [module] = await Promise.all([import('./bot-rooms'), update()])
    if (live()) await module.openRooms({ ...view, live, signal: close.signal }, id)
  } catch (error) {
    if (!live()) return
    view.content.replaceChildren(sub(market ? '无法打开技能市场' : '无法打开群聊'), btn('people', '返回群聊列表', () => chatPage('rooms')))
    fail(error)
  }
}

export async function chat(sel?: Selection, options: ChatOptions = {}) {
  if (S.team.public || S.team.aiEnabled === false) return
  if (sel && !currentSelection(sel)) return toast('原文或权限已变化，请重新选择')
  // Explicit New (id: ''), history links and dedicated inline tasks own
  // their own destination. Only the generic AI entry resumes the last thread.
  const resume = !sel && !Object.keys(options).length
  const requested = resume ? lastChat() : options.id || ''
  if (!resume && options.id === '') rememberChat('')
  closeModal()
  dismiss()
  let full = !!options.full
  // Reserve the requested draft before chatLayout closes the previous pane.
  const session = new ChatSession(chatDrafts, requested, resume || !!options.restorePending, () => paneLive(view.pane))
  const refresh = chatSettings().then(() => true, error => {
    if (session.live) fail(error)
    return false
  })
  const switching = !!document.querySelector('[data-pane="chat"]')
  const view = chatLayout(() => full)
  if (switching) S.releaseBlocks?.()
  const closeSession = () => session.close()
  const listening = { signal: session.signal }
  window.addEventListener('bl:end', closeSession, listening)
  document.addEventListener('bl:clear-chat-drafts', closeSession, listening)
  document.addEventListener('bl:chat-deleted', (event) => {
    if ((event as CustomEvent).detail !== session.id || !session.live) return
    session.close()
    if (full) chatPage()
    else void chat(undefined, { id: '' }).catch(fail)
  }, listening)
  function setViewMode(mode: 'side' | 'float' | 'full') {
    if (mode === 'full') {
      if (!full) movePane(true)
      else prompt.resume()
      return
    }
    const wantFloat = mode === 'float'
    pref.aiFloat = wantFloat
    preferences()
    if (full) {
      movePane(false, false, wantFloat)
      return
    }
    const restore = prompt.save()
    if (view.pane.classList.contains('bl-floating') !== wantFloat) {
      changePane(view.pane, () => {
        stage.close()
        view.pane.classList.toggle('bl-floating', wantFloat)
      })
    }
    restore()
  }
  function moreMenu(target: HTMLElement) {
    const isFloating = !full && view.pane.classList.contains('bl-floating')
    const wideScreen = matchMedia('(min-width:981px)').matches
    const copyItem = item(
      'hash',
      '复制会话 ID',
      () => {
        if (!session.locator) return toast('首条消息送达后就能复制会话 ID')
        void copyText(session.locator)
      },
      null,
      'bl-copy-chat-id',
    )
    copyItem.setAttribute('aria-disabled', String(!session.locator))
    pop(
      target,
      [
        copyItem,
        line(),
        ...(wideScreen
          ? [
              item(
                'panelRight',
                '侧边栏',
                () => setViewMode('side'),
                !full && !isFloating ? icon('check', 15) : null,
              ),
              item('gallery', '浮动', () => setViewMode('float'), isFloating ? icon('check', 15) : null),
              item('maximize', '全屏', () => setViewMode('full'), full ? icon('check', 15) : null),
              line(),
            ]
          : []),
        S.team.info.canCreate ? item('bulb', '选择代理', () => agentMenu(target)) : null,
        item('settings', '模型与设置', () => settings()),
      ],
      { width: 204, align: 'right', sheet: true },
    )
  }
  function arrange(floating = pref.aiFloat === true) {
    const toolbar = [
      ib('edit', '开启新对话', () => open()),
      ib('more', '更多选项', (_: Event, t: HTMLElement) => moreMenu(t), 'bl-chat-more'),
    ]
    view.place(full, toolbar, floating)
  }
  enterPane(view.pane, () => arrange())
  // Move the existing nodes. Draft text, file handles and the active request stay in this tab.
  function movePane(wide: boolean, openSource = false, floatAfter = false) {
    if (!session.live || full === wide) return
    const restore = prompt.save()
    sources.move(wide, openSource)
    dismiss()
    changePane(view.pane, () => {
      stage.close()
      if (wide) {
        const hash = '#/ai/' + session.id
        if (location.hash !== hash) {
          const state = { boundlessBack: true, chatReturn: location.hash || '#/' }
          if (history.state?.chatDocked) history.replaceState(state, '', hash)
          else history.pushState(state, '', hash)
        }
      } else if (!openSource) {
        const noteHash = S.pageId ? '#/' + S.pageId : '#/'
        const back = history.state?.chatReturn
        history.replaceState(
          { chatDocked: true },
          '',
          back && back.split('?')[0] === noteHash ? back : noteHash,
        )
      }
      full = wide
      arrange(floatAfter)
      composeLayout()
      draw()
      if (!openSource) restore()
    })
  }
  const visitKey = uid()
  const markVisit = () => history.replaceState({ ...history.state, chatVisit: visitKey }, '')
  function viewSource(page: Page, opts?: NavigationOptions) {
    const linked = full && !page.template
    if (linked) markVisit()
    if (full) movePane(false, !page.template)
    S.navigate(page, opts)
    if (linked && session.live) markVisit()
  }
  visits.set(view.pane, (id) => {
    const wide = id !== undefined
    if (wide === full || (wide && id !== session.id) || history.state?.chatVisit !== visitKey ||
        !session.live) return false
    if (wide) leaveReading()
    movePane(wide, !wide)
    if (!wide) readOnMobile()
    return true
  })
  function visit(page: unknown, opts?: NavigationOptions) {
    if (!session.live) return
    const id = page && typeof page === 'object' && 'id' in page ? page.id : undefined
    const live = typeof id === 'string' && Object.hasOwn(S.doc.pages, id) ? S.doc.pages[id] : undefined
    if (!live || trashed(S.doc, live) || S.team.role(live) < 1) return toast('该页面已移除或不再可见')
    if (matchMedia('(min-width:981px)').matches) {
      if (full) return viewSource(live, opts)
      if (view.pane.classList.contains('bl-floating'))
        changePane(view.pane, () => view.pane.classList.remove('bl-floating'))
    } else if (!full) hide()
    S.navigate(live, opts)
  }
  const stage = previewStage(view.pane, visit)
  const editor = new ChatInput(session, view.pane, options, sel, {
    full: () => full, visit: openMention, filesChanged: () => toolbar.filesChanged(),
  })
  view.pane.addEventListener('bl:closing', closeSession, listening)
  const { sources, field: ask, focus: prompt } = editor
  const { availablePage } = sources
  function openMention(page: Page) {
    if (!session.editable) return
    if (!availablePage(page)) return toast('此引用已不可用')
    if (sources.preserveWhileVisiting(() => viewSource(page), () => session.live)) draw()
    if (session.live) readOnMobile()
  }
  let restoreLink: HTMLElement | undefined
  function leaveReading() {
    view.pane.classList.remove('bl-reading-link')
    restoreLink?.remove()
    restoreLink = undefined
  }
  view.pane.addEventListener('bl:closing', leaveReading, { once: true })
  function readOnMobile() {
    if (matchMedia('(max-width:980px)').matches && !restoreLink?.isConnected) {
      view.pane.classList.add('bl-reading-link')
      const back = btn(
        'boundlessAI',
        '返回 AI 对话',
        () => {
          if (!back.isConnected || !session.live) return
          leaveReading()
          view.pane.dispatchEvent(new Event('bl:geometry'))
          prompt.resume()
        },
        'btn bl-restore-chat',
      )
      document.querySelector('#workspace')!.append(back)
      restoreLink = back
    }
  }

  function open(id = '', restorePending = false) {
    if (!session.live) return
    if (full) chatPage(id, false, { restorePending })
    else void chat(undefined, { id, restorePending }).catch(fail)
  }
  const toolbar = chatToolbar(view, editor, { open, submit, side: () => movePane(false) })
  const { draw, composeLayout, agentMenu } = toolbar
  const messages = chatFeed(view, stage, editor, {
    visit, draw, submit,
    accepted() {
      if (session.live) rememberChat(session.id)
      if (full) history.replaceState(history.state, '', '#/ai/' + session.id)
      void update().then(() => {
        if (session.live) toolbar.renderIdentity()
      }).catch(() => {})
    },
  })
  async function submit(forced?: QuickTask, direct = false) {
    try {
      const submission = editor.prepare(forced, direct ? undefined : () => { void submit(undefined, true) })
      if (!submission) return
      if (submission === 'choose') return toolbar.choose()
      await session.submit(submission.turn, chatTransport, current => messages.start(submission, current), draw)
    } catch (error) {
      if (session.live) fail(error)
    }
  }

  composeLayout()
  draw()
  void refresh.then(toolbar.refresh)
  const feed = view.content
  let focusOnOpen = true
  if (!session.ready) {
    const finishOpening = openingFocus(view.pane)
    const loading = session.id ? sub('正在打开对话…') : null
    if (loading) feed.append(loading)
    try {
      const opened = await session.open(loadChat, refresh)
      if (!opened || !session.live) return
      loading?.remove()
      if (opened.kind === 'retry') {
        feed.append(quiet('重试', () => {
          if (session.live) return chat(sel, resume ? {} : { ...options, full })
        }, 'refresh'))
        return
      }
      editor.resume(opened.agent, !!opened.history)
      draw()
      if (opened.history) {
        messages.mount(opened.history)
        if (session.live) rememberChat(session.id)
      }
    } catch (error) {
      if (session.live) {
        if (resume && requested && error instanceof Issue && [403, 404, 410].includes(error.status)) {
          if (lastChat() === requested) rememberChat('')
          chatDrafts.take(session.owner.key(requested))
          return chat(undefined, { id: '' })
        }
        if (loading) loading.textContent = '无法打开这段对话'
        if (requested) feed.append(quiet('重试', () => {
          if (session.live) return chat(sel, resume ? {} : { ...options, full })
        }, 'refresh'))
        feed.append(quiet('新建对话', () => open(), 'edit'))
        fail(error)
      }
      return
    } finally {
      focusOnOpen = finishOpening()
    }
  }
  if (!session.live || !focusOnOpen || document.hidden || document.querySelector('#dialog > *, #pop > *')) return
  if (options.search && !sources.picks.size && !sources.dbs.size) toolbar.choose()
  else if (!matchMedia('(pointer:coarse)').matches) ask.focus({ preventScroll: true })
}
