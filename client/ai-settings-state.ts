import { S } from '../public/state.js'
import { ai, type Data } from './net'
import type { Persona } from './chat-input'
import type { ChatModel } from './chat-drafts'
import type { Skill, SkillDraft } from './skill-model'

export type ChatSummary = { id: string; name: string; pinned?: boolean | 0 | 1; edited?: number }
export type RoomSummary = {id:string; name:string; owner:string; host:string; role:'owner' | 'member' | 'invited'; edited:number}
export type RoomBot = {name: string; avatar?: string; description?: string}
export type BotIdentity = RoomBot & { id: string; custom?: Persona }

export function botIdentities(): BotIdentity[] {
  const builtins = Object.entries(cfg.roomBots || {}).map(([id, profile]) => ({ ...profile, id }))
  const custom = cfg.agents.filter(a => a.owner && 'trigger' in a && a.trigger === 'manual' && !a.routine)
  return [...builtins, ...custom.map(a => ({ ...a, custom: a }))]
}

type Defaults = Record<string, unknown> & {
  botRooms?: boolean
  sharedRoomReplies?: boolean
  agent?: ChatModel
  chat?: ChatModel
  dailyLimit?: number
  instructions?: string
  approval?: string
  order?: string[]
}
type Settings = {
  providers: {id: string; name: string; models: string[]}[]
  defaults: Defaults
  skills: Skill[]
  chats: ChatSummary[]
  rooms?: RoomSummary[]
  roomBots?: Record<string, RoomBot>
  agents: Persona[]
  reviewModes?: string[]
  usage?: number
}
type Edit =
  | ['edit-chat', {id: string} & ({name: string} | {pinned: boolean})]
  | ['delete-chat' | 'delete-skill' | 'delete-provider', {id: string}]
  | ['skill', SkillDraft]
  | ['prefs', {defaults: Defaults}]
  | ['provider', {models: string[]; defaults: Defaults} & Data]

export const cfg: Settings = { providers: [], defaults: {}, skills: [], chats: [], agents: [] }

// The workspace and a deep-linked conversation can share one initial read.
let roomOwner: (() => boolean) | undefined
export const roomsAvailable = () => !!roomOwner?.() && cfg.defaults.botRooms === true && !!cfg.roomBots
let startup: Promise<void> | undefined
let generation = 0
let pending: Promise<void> | undefined

export function primeSettings() {
  const first = startup = update()
  const release = () => { if (startup === first) startup = undefined }
  void first.then(() => window.setTimeout(release, 1500), release)
  return first
}
export const chatSettings = () => startup ?? update()

// All write routes respond with the entire settings document. Keep unrelated
// domains intact, including an agent list refreshed by a different dialog.
function publish(action: 'settings' | Edit[0], data: Settings, agents: Persona[]) {
  const roomsEnabled = roomsAvailable()
  if (action === 'settings' || action === 'prefs' || action === 'provider' || action === 'delete-provider') {
    const current = S.team, user = current?.info?.user?.id, workspace = current?.info?.workspace?.id
    roomOwner = () => S.team === current && !current?.ended && user === current?.info?.user?.id &&
      workspace === current?.info?.workspace?.id
    cfg.rooms = data.rooms
    cfg.roomBots = data.roomBots
  }
  switch (action) {
    case 'settings':
      if (cfg.agents === agents) cfg.agents = data.agents
      cfg.reviewModes = data.reviewModes
      cfg.usage = data.usage
      cfg.skills = data.skills
      cfg.chats = data.chats
      cfg.providers = data.providers
      cfg.defaults = data.defaults
      break
    case 'edit-chat':
    case 'delete-chat':
      cfg.chats = data.chats
      break
    case 'skill':
    case 'delete-skill':
      cfg.skills = data.skills
      break
    case 'prefs':
      cfg.defaults = data.defaults
      break
    case 'provider':
    case 'delete-provider':
      cfg.providers = data.providers
      cfg.defaults = data.defaults
      break
  }
  if (roomsEnabled && !cfg.defaults.botRooms && typeof document !== 'undefined' && document.dispatchEvent)
    document.dispatchEvent(new Event('bl:rooms-off'))
  S.team?.refreshSidebar?.('chats', 'agents', 'rooms', ...(roomsEnabled !== roomsAvailable() ? ['rooms-enabled'] : []))
  if (action !== 'settings' && action !== 'edit-chat' && action !== 'delete-chat') {
    document.querySelectorAll('[data-pane="chat"]').forEach(el => el.dispatchEvent(new Event('bl:models')))
  }
}

// Keep the server's mutation order and discard reads superseded by a write.
// A failed save is reported to its caller and never blocks later changes.
export function update(...change: [] | Edit): Promise<void> {
  startup = undefined
  const [action = 'settings', payload] = change
  const team = S.team, owner = team?.info?.user?.id, workspace = team?.info?.workspace?.id
  const live = () => team === S.team && !team?.ended && owner === team?.info?.user?.id &&
    workspace === team?.info?.workspace?.id
  const id = ++generation
  const before = pending
  async function run() {
    if (before) await before
    if (!live() || (action === 'settings' && id !== generation)) return
    const agents = cfg.agents
    const result = await ai<Settings>(action, { ...payload })
    if (!live() || (action === 'settings' && id !== generation)) return
    publish(action, result, agents)
  }
  const request = run()
  if (action !== 'settings') {
    const done = pending = request.catch(() => {})
    void done.then(() => { if (pending === done) pending = undefined })
  }
  return request
}
