import { $, h, span, fail, toast, L } from '../public/ui.js'
import { S } from '../public/state.js'
import type { Data } from './net'

function defaultLogoUrl() {
  return ($('link[rel="icon"][type="image/svg+xml"]') as HTMLLinkElement | null)?.href || '/boundless.svg?v=2'
}

export function workspaceGlyph(ws?: { icon?: string } | null, small = false) {
  const cls = small ? 'bl-ws-badge bl-ws-badge-sm' : 'bl-ws-badge'
  if (ws?.icon) return span(cls, ws.icon)
  const size = small ? 18 : 22
  return span(cls, h('img', { src: defaultLogoUrl(), alt: '', width: size, height: size }))
}

// Keep the controls usable during a slow import. Ignore delayed results after
// a navigation or sign-out. Never replay a click against a different page.
type Settings = typeof import('./settings')
type Chat = typeof import('./chat')
type Tasks = typeof import('./tasks')
let loadId = 0
let loadedChat: Chat | undefined
async function openFeature<T, R>(load: () => Promise<T>, show: (mod: T) => R) {
  const id = ++loadId
  const page = S.pageId
  const pane = S.peekId
  const active = () => id === loadId && !S.team?.ended && page === S.pageId && pane === S.peekId
  let mod
  try {
    mod = await load()
  } catch {
    if (active()) toast(L('暂时无法加载此功能，请检查网络或刷新页面。', 'Unable to load this feature. Check your connection or reload the page.'))
    return
  }
  if (!active()) return
  try { return await show(mod) } catch (err) { if (active()) fail(err) }
}

const preferences = () => import('./settings')
export const openSettings = (...args: Parameters<Settings['openSettings']>) =>
  openFeature(preferences, (m) => m.openSettings(...args))
export const createWorkspaceDialog = () => openFeature(preferences, (m) => m.createWorkspaceDialog())
export const workspaceSwitcherMenu = (target: HTMLElement, above = true) =>
  openFeature(preferences, (m) => { if (target.isConnected) m.workspaceSwitcherMenu(target, above) })

const conversation = async () => (loadedChat ??= await import('./chat'))
export const warmChat = () => { if (!S.team?.public) void conversation().catch(() => {}) }
// Presence runs while typing. Only the direct children of main can be a
// conversation, so do not walk the entire article looking for a missing one.
export const inChatPage = () => Array.from($('#main')?.children ?? []).some(el => el.classList.contains('bl-chat-page'))
export function leaveChatPage() {
  ++loadId
  loadedChat?.leaveChatPage()
}
export const backToNote = () => loadedChat?.backToNote()
export const historyChat = () => openFeature(conversation, (m) => m.historyChat())
export const chatPage = (...args: Parameters<Chat['chatPage']>) => openFeature(conversation, (m) => m.chatPage(...args))
export const chat = (...args: Parameters<Chat['chat']>) => openFeature(conversation, (m) => m.chat(...args))
const tools = () => import('./tasks')
export const agentChat = (id: string) => openFeature(tools, (m) => m.agentChat(id))
export const agentEditor = (...args: Parameters<Tasks['agentEditor']>) => openFeature(tools, (m) => m.agentEditor(...args))
export const meeting = (...args: Parameters<Tasks['meeting']>) => openFeature(tools, (m) => m.meeting(...args))
export const embed = (...args: Parameters<Tasks['embed']>) => openFeature(tools, (m) => m.embed(...args))
export const voice = (...args: Parameters<Tasks['voice']>) => openFeature(tools, (m) => m.voice(...args))
type AgentPanel = ReturnType<Tasks['agents']>
export function agents(): Promise<void>
export function agents(...args: Parameters<Tasks['agents']>): Promise<AgentPanel>
export async function agents(result?: Data, refresh?: Parameters<Tasks['agents']>[1]): Promise<AgentPanel | void> {
  if (!result || !refresh) return openSettings('AI 与模型', { aiTab: '代理与任务' })
  return (await tools()).agents(result, refresh)
}
