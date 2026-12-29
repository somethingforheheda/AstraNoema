import { S, viewOwner } from '../public/state.js'
import { trashed } from '../public/model.js'
import { fail, isModal, L, toast } from '../public/ui.js'
import type { Space } from './net'
import { cancelShareRead, share } from './members'
import { clean, watchSession } from './widgets'

export function joinedTeamspaces(spaces: readonly Space[] = []) {
  return spaces.filter(space => space.kind === 'space' && space.role > 0)
}

// Navigation can scroll the list between two clicks at the same physical
// point. The next target might be another page's + or the new backdrop.
export function guardCreateGesture(first: MouseEvent, pending?: AbortSignal) {
  if (!first.detail || first.button !== 0) return
  const { clientX, clientY } = first
  const guard = new AbortController()
  const stopRepeat = (event: MouseEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element) ||
        (!event.detail && event.type !== 'pointerdown')) return
    if (Math.hypot(clientX - event.clientX, clientY - event.clientY) > 6) return guard.abort()
    if (!event.target.closest('#sidebar') && !event.target.matches('#dialog > .dim')) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick'] as const)
    window.addEventListener(type, stopRepeat, { capture: true, signal: guard.signal })
  // Keep the original point safe while the sidebar scrolls to the new
  // page. Moving to another target or scrolling deliberately ends the guard.
  if (pending) {
    const options = { capture: true, signal: guard.signal }
    window.addEventListener('pointermove', e => {
      if (Math.hypot(clientX - e.clientX, clientY - e.clientY) > 6) guard.abort()
    }, options)
    window.addEventListener('wheel', () => guard.abort(), { ...options, passive: true })
  } else {
    // After typing in the new page the next click is intentional, even if
    // scrolling brought a different team's + under the original pointer.
    window.addEventListener('input', event => {
      if (event.isTrusted && event.target instanceof Element &&
          event.target.closest('#scroll [data-doc] [contenteditable]')) guard.abort()
    }, { capture: true, signal: guard.signal })
  }
  setTimeout(() => {
    if (!pending || pending.aborted || guard.signal.aborted) guard.abort()
    else pending.addEventListener('abort', () => guard.abort(), { once: true, signal: guard.signal })
  }, 270)
}

let starting: (() => boolean) | undefined
let waiting: (() => boolean) | undefined

// Saving a page may replace the top bar while its sharing request is pending.
export function showCollabProgress(button: HTMLElement, page: string) {
  if (page !== S.pageId || !waiting?.()) return
  button.setAttribute('aria-busy', 'true')
  button.setAttribute('aria-description', L('正在打开新页的共享面板，按 Esc 取消', 'Opening Share for the new page. Press Esc to cancel.'))
}
let retry: { id: string; current: () => boolean } | undefined

export function forgetCollabRetry() {
  retry = undefined
}

export async function startCollab(event: MouseEvent) {
  if (starting?.() || !S.doc || S.team.ended || S.team.public || !S.team.info.canCreate) return
  // A lost response may be acknowledged by live sync before the next click.
  // Only resume our own creation in the same visit, never an arbitrary page.
  const prior = retry?.current() && retry.id === S.pageId ? S.doc.pages[retry.id] : undefined
  forgetCollabRetry()
  const resume = prior && !trashed(S.doc, prior) && S.team.role(prior) === 5 &&
    (S.team.info.areas[prior.id] ?? 'mine') === 'mine'
  const created = resume ? prior : S.newPage()
  if (!created || S.pageId !== created.id || S.peekId || (!resume && S.base.pages[created.id])) return
  const id = created.id, session = watchSession(), visit = viewOwner()
  const controller = new AbortController()
  guardCreateGesture(event, controller.signal)
  const active = () => !controller.signal.aborted && session() && visit() && S.pageId === id
  starting = active

  // Never move focus away from the new title during a slow save.
  const finish = () => {
    if (waiting === active) {
      const button = document.querySelector<HTMLElement>('#bar .bl-share')
      button?.removeAttribute('aria-busy')
      button?.removeAttribute('aria-description')
      waiting = undefined
    }
    controller.abort()
    if (starting === active) starting = undefined
  }
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && active() && !isModal()) {
      cancelShareRead()
      finish()
    }
  }, { capture: true, signal: controller.signal })
  const timer = setTimeout(() => {
    if (!active() || starting !== active) return
    waiting = active
    const button = document.querySelector<HTMLElement>('#bar .bl-share')
    if (button) showCollabProgress(button, id)
  }, 120)
  try {
    await clean()
    if (!active() || isModal()) return
    const page = S.doc.pages[id]
    if (!page || !S.base.pages[id] || trashed(S.doc, page) || S.team.role(page) !== 5 || !S.team.info.canCreate) return
    await share(page)
  } catch (error) {
    if (!active() || (error instanceof DOMException && error.name === 'AbortError')) return
    if (S.disconnected && S.doc.pages[id]) {
      retry = { id, current: () => session() && visit() }
      toast(L('未收到保存确认。再点「开始协作」会继续处理这页。', 'Save not confirmed. Click Start collaborating to retry this page.'))
    } else fail(error)
  } finally {
    clearTimeout(timer)
    finish()
  }
}
