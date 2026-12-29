// One worker per active account, workspace, access epoch, local lease and
// protocol version. It owns the network requests. Ports never supply replies
// and no completed sync, note, query or draft is retained for a later reader.
import { isRecord } from './values'
import { isId } from './sync-contract'

type Tab = { channel: string; page: string; port: MessagePort; lastSeen: number; pending: Set<number> }
type Waiter = { tab: Tab; seq: number }
type Read = { waiters: Waiter[]; timer: number }
type Scope = { user: string; workspace: string; access: number }
const host = self as unknown as { name: string; onconnect: (event: MessageEvent) => void; close(): void }
const MAX_TABS = 16
const tabs = new Set<Tab>()
const queued = new Map<string, Read>()
const signals = new Map<Tab, string>()
const requests = new Set<AbortController>()
let flushing = 0
let ready = false
let stopped = false

function scopeFromName(): Scope {
  const input: unknown = JSON.parse(host.name)
  if (!Array.isArray(input) || input.length !== 5) throw Error()
  const [version, user, workspace, access, lease] = input
  if (version !== 'bl-live-v1' || !isId(user) || (workspace !== '' && !isId(workspace)) ||
      !Number.isSafeInteger(access) || access < 0 || typeof lease !== 'string' || !lease) throw Error()
  return { user, workspace, access }
}

const scope = scopeFromName()
const base = location.origin + (scope.workspace ? '/w/' + scope.workspace : '')
const socket = new WebSocket(base.replace(/^http/, 'ws') + '/live')
const send = (payload: object) => {
  if (!stopped && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload))
}
socket.onopen = () => send({ pool: 1, user: scope.user, workspace: scope.workspace })
socket.onclose = event => stop(event.code)

function stop(code = 0) {
  if (stopped) return
  stopped = true
  for (const batch of queued.values()) clearTimeout(batch.timer)
  queued.clear()
  for (const controller of requests) controller.abort()
  clearTimeout(flushing)
  signals.clear()
  for (const tab of tabs) {
    tab.port.postMessage({ state: 'closed', code, supported: ready })
    tab.port.close()
  }
  tabs.clear()
  socket.close()
  host.close()
}
function announce() {
  for (const tab of tabs) tab.port.postMessage({ state:'open', count:tabs.size })
}
function leave(tab: Tab) {
  if (!tabs.delete(tab)) return
  tab.port.close()
  signals.delete(tab)
  tab.pending.clear()
  if (!tabs.size) return stop()
  if (ready) {
    send({ user: scope.user, channel: tab.channel, leave: true })
    announce()
  }
}

// Coalesce cursor movement per tab fairly, below the existing socket limit.
function flushSignal() {
  flushing = 0
  if (!signals.size || !ready || stopped) return
  const [tab, text] = signals.entries().next().value!
  signals.delete(tab)
  if (tabs.has(tab)) {
    const { page, block, row, start, end } = JSON.parse(text)
    tab.page = page
    send({ user: scope.user, channel: tab.channel, page, block, row, start, end })
  }
  flushing = setTimeout(flushSignal, 22)
}

socket.onmessage = ({ data }) => {
  if (stopped || typeof data !== 'string') return
  let value
  try { value = JSON.parse(data) } catch { return stop() }
  if (!ready) {
    if (value?.pool !== 1) return stop()
    ready = true
    return announce()
  }
  if (!Array.isArray(value?.events)) return stop()
  for (const tab of tabs) {
    const page = value.channels?.[tab.channel]
    const presence = page && page === tab.page && value.peers?.[page]
    const packet = Array.isArray(presence) ? { events: value.events, page, presence } : { events: value.events }
    tab.port.postMessage({ state: 'frame', text: JSON.stringify(packet) })
  }
}

function shareable(text: string) {
  if (text.length > 256 * 1024) return false
  let m: unknown
  try { m = JSON.parse(text) } catch { return false }
  if (!isRecord(m) || m.access !== scope.access) return false
  const valid = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
  const only = (keys: string[]) => Object.keys(m).every(k => keys.includes(k))
  if (m.action === 'sync') {
    return only(['action', 'since', 'access', 'sidebarVersion', 'yProtocol']) && valid(m.since) &&
      (m.sidebarVersion === undefined || m.sidebarVersion === 0 || valid(m.sidebarVersion)) &&
      (m.yProtocol === undefined || m.yProtocol === 1)
  }
  if (m.action !== 'page-bodies' || !only(['action','user','workspace','access','pages','prefetch']) ||
      m.user !== scope.user || m.workspace !== scope.workspace || !isRecord(m.pages) ||
      (m.prefetch !== undefined && m.prefetch !== true)) return false
  const pages = Object.entries(m.pages)
  return pages.length > 0 && pages.length <= 2048 && pages.every(([id,v]) => isId(id) && valid(v))
}

function reply({tab,seq}: Waiter, bytes?: ArrayBuffer, style?: string | null) {
  if (!stopped && tabs.has(tab) && tab.pending.delete(seq)) {
    tab.port.postMessage({state:'answer', seq, bytes, style})
  }
}
async function read(text: string, batch: Read) {
  // Seal the list BEFORE sending. A tab joining after authorization can
  // never observe a response that predates its own request.
  queued.delete(text)
  const waiting = batch.waiters.filter(({tab,seq}) => tabs.has(tab) && tab.pending.has(seq))
  if (new Set(waiting.map(w => w.tab)).size < 2 || requests.size >= 4) {
    for (const waiter of waiting) reply(waiter)
    return
  }
  const controller = new AbortController()
  requests.add(controller)
  const timeout = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetch(base + '/api/team', {
      method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', body:text,
      signal:controller.signal,
      headers: { 'Content-Type':'application/json', 'X-Boundless':'1', 'X-Actor':scope.user },
    })
    if (response.status === 200 && response.headers.get('content-type')?.startsWith('application/json') &&
        Number(response.headers.get('content-length')) <= 8 * 1024 * 1024) {
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength <= 8 * 1024 * 1024)
        for (const waiter of waiting) reply(waiter, bytes, response.headers.get('x-boundless-db-css'))
    }
  } catch { /* Transport errors and revocations run the tab's normal path. */ }
  finally {
    clearTimeout(timeout)
    requests.delete(controller)
    for (const waiter of waiting) reply(waiter)
  }
}

function dispatch(tab: Tab, message: unknown) {
  if (stopped || !tabs.has(tab) || !isRecord(message)) return
  tab.lastSeen = Date.now()
  if (message.state === 'bye') return leave(tab)
  if (!ready) return
  const text = message.text
  if (message.state === 'signal' && typeof text === 'string' && text.length < 1800) {
    let m
    try { m = JSON.parse(text) } catch { return }
    if (m?.user !== scope.user || !(m.page === '' || isId(m.page))) return
    signals.set(tab, text)
    if (!flushing) flushSignal()
    return
  }
  const seq = message.seq
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) return
  if (message.state === 'cancel') { tab.pending.delete(seq); return }
  if (message.state !== 'read' || typeof text !== 'string' || tab.pending.has(seq)) return
  const waiter = {tab,seq}
  tab.pending.add(seq)
  if (tabs.size < 2 || tab.pending.size > 6 || !shareable(text)) return reply(waiter)
  const batch = queued.get(text)
  if (batch) batch.waiters.push(waiter)
  else {
    const request = {waiters:[waiter], timer:0}
    request.timer = setTimeout(() => void read(text,request), 18)
    queued.set(text,request)
  }
}

host.onconnect = event => {
  const port = event.ports[0]
  if (stopped || tabs.size >= MAX_TABS) {
    port.postMessage({ state:'closed', supported:false, code:0 })
    port.close()
    return
  }
  const tab: Tab = { port, channel: crypto.randomUUID(), page:'', lastSeen:Date.now(), pending:new Set() }
  tabs.add(tab)
  port.onmessage = e => dispatch(tab,e.data)
  port.onmessageerror = () => leave(tab)
  if (ready) announce()
}

// pagehide releases the slot immediately. Retire a crashed renderer even if
// its port is never explicitly closed. Frozen clients reconnect on resume.
setInterval(() => {
  for (const tab of tabs) {
    if (Date.now() - tab.lastSeen > 130000) leave(tab)
    else tab.port.postMessage({ state:'ping' })
  }
}, 30000)
