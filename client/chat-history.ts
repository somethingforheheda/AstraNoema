import { S } from '../public/state.js'
import {
  btn, closeModal, confirmAction, copyText, dismiss, div, fail, grow, ib, icon, input, item, line, pop,
  promptText, span, stop, toast,
} from '../public/ui.js'
import { cfg, update } from './ai-config'
import { face } from './agent-ui'
import { action, box, flex, row, stack, sub } from './widgets'
import { ChatDrafts } from './chat-drafts'
import { chatOwner } from './chat-session'
import { chatTabKey } from './cache-session'
import type { ChatInput, Persona } from './chat-input'

export const chatDrafts = new ChatDrafts()
// Only a scoped locator survives a reload of this tab. Opening the pane
// always reloads messages and permissions from the authenticated server.
const key = () => chatTabKey(S.team?.info?.workspace?.id)
let last: { scope: string; value: string } | undefined

export function rememberChat(id: string) {
  last = { scope: key(), value: id ? chatOwner().key(id) : '' }
  try {
    if (last.value) sessionStorage.setItem(last.scope, last.value)
    else sessionStorage.removeItem(last.scope)
  } catch { /* A storage-disabled browser can still reopen this pane. */ }
}

export function lastChat() {
  try {
    const scope = key()
    const saved = last?.scope === scope ? last.value : sessionStorage.getItem(scope)
    if (saved) {
      const parsed: unknown = JSON.parse(saved)
      if (Array.isArray(parsed) && typeof parsed[2] === 'string' && chatOwner().key(parsed[2]) === saved)
        return parsed[2] as string
    }
  } catch { /* Missing or malformed tab state starts a fresh conversation. */ }
  return ''
}

if (typeof window !== 'undefined') {
  const clear = () => { rememberChat(''); chatDrafts.clear() }
  window.addEventListener('bl:end', clear)
  document.addEventListener('bl:clear-chat-drafts', clear)
  document.addEventListener('bl:chat-deleted', event => {
    if ((event as CustomEvent).detail === lastChat()) rememberChat('')
  })
}

import type { ChatSummary } from './ai-settings-state'
type OpenChat = (id?: string, restorePending?: boolean) => void

function matches(query = ''): ChatSummary[] {
  const q = query.trim().toLowerCase()
  return cfg.chats.filter((chat: ChatSummary) => !q || (chat.name || '').toLowerCase().includes(q))
}

function manage(chat: ChatSummary, live: () => boolean, redraw: () => void, reopen = redraw) {
  const { id, name, pinned } = chat
  const owner = chatOwner()
  const current = () => owner.current() && live()
  async function edit(args: { name: string } | { pinned: boolean }, done: () => void) {
    if (!current()) return
    await update('edit-chat', { id, ...args })
    if (current()) done()
  }
  async function remove() {
    if (!current()) return
    await update('delete-chat', { id })
    if (!owner.current()) return
    chatDrafts.take(owner.key(id))
    document.dispatchEvent(new CustomEvent('bl:chat-deleted', { detail: id }))
    if (current()) reopen()
  }
  return ib('more', '管理对话', (event: Event, target: HTMLElement) => {
    stop(event)
    if (!current()) return
    pop(target, [
      item('hash', '复制会话 ID', () => copyText(id)),
      item('star', pinned ? '取消置顶' : '置顶', () => edit({ pinned: !pinned }, redraw)),
      item('pen', '重命名', () => promptText('对话名称', name, (value: string) => edit({ name: value }, reopen))),
      item('trash', '删除对话', () =>
        confirmAction('删除这次对话？', '无法从历史记录恢复。', remove, '删除', true)),
    ], { width: 206, align: 'right' })
  })
}

export function historyDialog(open: OpenChat) {
  const owner = chatOwner()
  void update().then(() => {
    if (!owner.current()) return
    const find = input('', '搜索对话', draw)
    const list = stack()
    function visit(id?: string) {
      if (!owner.current()) return
      closeModal()
      open(id)
    }
    function draw() {
      list.replaceChildren()
      for (const chat of matches(find.value)) {
        list.append(row(
          flex(btn(chat.pinned ? 'star' : 'comment', chat.name, () => visit(chat.id), 'item')),
          manage(chat, owner.current, draw, () => historyDialog(open)),
        ))
      }
      if (!list.childElementCount) list.append(sub('暂无对话'))
    }
    draw()
    box('对话历史', [find, list], action('新建对话', () => visit(), 'edit'))
  }).catch(error => { if (owner.current()) fail(error) })
}

export function chatHeading(heading: HTMLElement, editor: ChatInput, open: OpenChat,
  chooseAgent: (person?: Persona) => void) {
  const { session } = editor
  const current = () => session.live
  const name = () => session.id
    ? cfg.chats.find((c: ChatSummary) => c.id === session.id)?.name || ''
    : ''

  function historyMenu(target: HTMLElement) {
    const find = input('', '搜索历史对话', drawList)
    const list = div('bl-options')
    const visit = (id?: string, restore = false) => {
      dismiss()
      if (!session.live || id === session.id) return
      if (restore) session.drafts.swap(session.id)
      open(id, restore)
    }
    function drawList() {
      list.replaceChildren()
      const q = find.value.trim()
      if (!q && session.drafts.hasBlank)
        list.append(item('pen', '恢复未发送草稿', () => visit(undefined, true)))
      for (const entry of matches(q)) {
        const selected = entry.id === session.id
        list.append(row(
          flex(btn(entry.pinned ? 'star' : 'comment', [
            span('truncate', entry.name || '未命名对话'),
            grow(),
            selected ? icon('check', 15) : null,
          ], () => visit(entry.id), 'item' + (selected ? ' selected' : ''))),
          manage(entry, current, () => {
            if (entry.id === session.id) draw()
            drawList()
          }),
        ))
      }
      if (!list.childElementCount) list.append(sub(q ? '没有匹配的历史对话' : '暂无历史对话'))
    }
    drawList()
    pop(target, [
      find, list, line(), item('edit', '开启新对话', () => visit()),
    ], { width: 300, focus: find, sheet: true, cls: 'bl-history-pop' })
    void update().then(() => {
      if (session.live && list.isConnected) drawList()
    }).catch(error => { if (session.live && list.isConnected) fail(error) })
  }

  function renameChatPop(target: HTMLElement) {
    // Titles belong to the known conversation ID and can be edited while its history loads.
    if (!session.live || session.sending) return
    const id = session.id
    if (!id) return toast('首条消息送达后可修改标题')
    const previous = name()
    let committed = false
    const field = input(previous, '输入对话标题', undefined, { maxlength: 80 })
    const commit = async () => {
      if (committed || !session.live || session.id !== id) return
      committed = true
      const next = field.value.trim()
      if (!next || next === previous) return
      try {
        await update('edit-chat', { id, name: next })
        if (session.live && session.id === id) draw()
      } catch (error) {
        if (session.live) fail(error)
      }
    }
    field.onkeydown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Enter') {
        event.preventDefault()
        void commit()
        dismiss()
      } else if (event.key === 'Escape') {
        committed = true
        dismiss()
      }
    }
    pop(target, [field], { width: 276, focus: field, cls: 'bl-rename-pop', close: () => { void commit() } })
    queueMicrotask(() => {
      if (!session.live || !field.isConnected) return
      field.focus({ preventScroll: true })
      field.select()
    })
  }

  // A delayed settings refresh must preserve a focused button or open menu.
  const avatar = btn(null, null, () => {
    if (!session.editable || !S.team.info.canCreate) return
    const person = editor.persona()
    S.team.ai.agentEditor(person?.owner ? person : undefined, chooseAgent)
  }, 'bl-head-avatar')
  const label = span('truncate')
  const title = btn(null, label, (_: Event, target: HTMLElement) => renameChatPop(target), 'btn bl-head-title')
  const history = ib('down', '展开历史会话', (_: Event, target: HTMLElement) => historyMenu(target), 'bl-head-history', 14)
  heading.replaceChildren(div('bl-head-group', avatar, title, history))
  function draw() {
    const person = editor.persona()
    const appearance = person ? person.avatar || 'classic' : 'dawn'
    if (avatar.dataset.person !== appearance) {
      avatar.dataset.person = appearance
      avatar.replaceChildren(face(appearance, 22))
    }
    avatar.disabled = session.busy || !S.team.info.canCreate
    label.textContent = name() || person?.name || '新的 AI 对话'
    avatar.dataset.tip = person?.owner ? '编辑当前代理' : '新建或编辑代理'
    avatar.setAttribute('aria-label', avatar.dataset.tip)
    title.dataset.tip = session.id ? '修改当前对话标题' : '首条消息送达后可修改标题'
    title.setAttribute('aria-label', title.dataset.tip)
    title.disabled = history.disabled = session.sending
  }
  return draw
}
