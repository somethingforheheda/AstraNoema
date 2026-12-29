import { active, currentGeneration, livePartition } from './cache-session'
import { bindSharedReads } from './net'

declare const __BL_LIVE_MODULE__: string

export type LiveLink = { readonly readyState: number; close(): void; send(text: string): void }
export type LiveScope = { user: string; workspace: string; access: number }
type Callbacks = {
  valid(): boolean
  open(): void
  message(text: string): void
  close(code: number): void
  fallback(): void
}

// Only initialized tabs participate. A worker report can never bootstrap
// identity, restore a journal or acknowledge a mutation.
export function sharedLink(scope: LiveScope, events: Callbacks): LiveLink | undefined {
  if (typeof __BL_LIVE_MODULE__ !== 'string' || typeof SharedWorker !== 'function') return
  const token = currentGeneration()
  if (!active(token)) return
  const name = JSON.stringify(['bl-live-v1', scope.user, scope.workspace, scope.access, livePartition()])
  let worker: SharedWorker
  try { worker = new SharedWorker(__BL_LIVE_MODULE__, {type:'module',name}) } catch { return }
  const port = worker.port
  const pending = new Map<number, (reply?: Response) => void>()
  let count = 0, seq = 0, state = 0, received = Date.now()
  let unregister: (() => void) | undefined
  const usable = () => active(token) && events.valid()
  const channel: LiveLink = {
    get readyState() { return state },
    close,
    send(text) {
      if (state !== 1 || !usable()) return
      try { port.postMessage({state:'signal',text}) } catch { fallback() }
    },
  }
  function close() {
    if (state === 3) return
    state = 3
    clearTimeout(handshake)
    clearInterval(watchdog)
    unregister?.()
    worker.onerror = port.onmessageerror = port.onmessage = null
    window.removeEventListener('pagehide',close)
    window.removeEventListener('bl:cache-stop',close)
    document.removeEventListener('visibilitychange',check)
    try { port.postMessage({state:'bye'}) } catch { /* already closed */ }
    port.close()
    for (const resolve of pending.values()) resolve()
    pending.clear()
  }
  function fallback() {
    if (state === 3) return
    close()
    if (usable()) events.fallback()
  }
  function check() {
    if (!usable()) return close()
    if (Date.now() - received > 75000) return fallback()
    try { port.postMessage({state:'alive'}) } catch { fallback() }
  }
  const handshake = window.setTimeout(fallback,2500)
  const watchdog = window.setInterval(check,30000)
  window.addEventListener('pagehide',close,{once:true})
  window.addEventListener('bl:cache-stop',close,{once:true})
  document.addEventListener('visibilitychange',check)

  function read(text: string, signal?: AbortSignal) {
    if (state !== 1 || count < 2 || signal?.aborted || !usable() || text.length > 256 * 1024) return
    const request = ++seq
    return new Promise<Response | undefined>((resolve,reject) => {
      const cancel = () => {
        try { port.postMessage({state:'cancel', seq:request}) } catch { /* local cancellation */ }
        finish()
      }
      const timer = window.setTimeout(cancel,17000)
      function finish(reply?: Response) {
        if (!pending.delete(request)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
        if (signal?.aborted) reject(signal.reason)
        else if (!active(token)) reject(new DOMException('Workspace closed','AbortError'))
        else resolve(state === 1 && events.valid() ? reply : undefined)
      }
      pending.set(request,finish)
      signal?.addEventListener('abort',cancel,{once:true})
      try { port.postMessage({state:'read',seq:request,text}) } catch { cancel() }
    })
  }

  worker.onerror = e => { e.preventDefault(); fallback() }
  port.onmessageerror = fallback
  port.onmessage = ({data}) => {
    if (state === 3) return
    if (!usable()) return close()
    received = Date.now()
    if (data?.state === 'open') {
      count = data.count
      if (!state) {
        clearTimeout(handshake)
        state = 1
        unregister = bindSharedReads(read)
        events.open()
      }
    } else if (data?.state === 'frame' && state === 1 && typeof data.text === 'string') {
      events.message(data.text)
    } else if (data?.state === 'ping') {
      check()
    } else if (data?.state === 'answer') {
      const headers = new Headers({'Content-Type':'application/json'})
      if (typeof data.style === 'string' && /^[0-9a-f]{24}$/.test(data.style))
        headers.set('X-Boundless-DB-CSS',data.style)
      pending.get(data.seq)?.(data.bytes instanceof ArrayBuffer ? new Response(data.bytes,{headers}) : undefined)
    } else if (data?.state === 'closed') {
      if (!data.supported && ![1008,4401,4403,4404].includes(data.code)) return fallback()
      close()
      events.close(data.code)
    }
  }
  return channel
}
