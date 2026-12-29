import { TextIndex, type SearchRow } from './search-core'

type Packet = {
  id: number; query?: string; ranked?: boolean; clear?: boolean
  rows?: SearchRow[]
  confirm?: SearchRow[]
  state?: 'open' | 'publish' | 'detach' | 'close' | 'expedite'
}

function answer(index: TextIndex, message: Packet) {
  if (message.rows) index.set(message.rows)
  if (message.confirm) index.set(message.confirm)
  if (message.query) {
    const candidates: string[] = []
    const rows = index.search(message.query, message.ranked === true, candidates)
    return candidates.length ? { id: message.id, candidates } : { id: message.id, rows }
  }
}

// Each named worker represents one confirmed revision in one login and ACL
// generation. Only the first complete crawl may be shared. Private edits are
// copy-on-write for the editing port, including before the initial crawl ends.
function serveShared() {
  let published: TextIndex | undefined
  let producer: MessagePort | undefined
  const waiting = new Set<MessagePort>()
  function release(port: MessagePort) {
    waiting.delete(port)
    if (producer !== port) return
    producer = undefined
    for (const other of waiting) {
      waiting.delete(other)
      connect(other)
      if (!published) break
    }
  }
  function connect(port: MessagePort) {
    if (!published && producer) {
      waiting.add(port)
      return
    }
    if (!published) producer = port
    port.postMessage({state: published ? 'reuse' : 'build'})
  }
  const root = self as unknown as {onconnect: (event: MessageEvent) => void}
  root.onconnect = ({ports}) => {
    const port = ports[0]
    let index: TextIndex | undefined
    let reading = false
    port.onmessage = ({data}: MessageEvent<Packet>) => {
      if (data.state === 'open') return connect(port)
      if (data.state === 'close') {
        release(port)
        port.close()
        return
      }
      if (data.state === 'expedite') {
        producer?.postMessage({state:'expedite'})
        return
      }
      if (data.state === 'publish') {
        if (producer === port) {
          published = index ?? new TextIndex()
          index = published.fork(true)
          reading = true
          release(port)
        }
        return
      }
      if (!index) {
        reading = !!published
        index = published?.fork(true) ?? new TextIndex()
      }
      if (data.state === 'detach' || data.clear) {
        release(port)
        if (data.clear) index = new TextIndex()
        else if (reading) index = index.fork()
        reading = false
        return
      }
      if ((data.rows || data.confirm) && reading) {
        index = index.fork()
        reading = false
      }
      const result = answer(index, data)
      if (result) port.postMessage(result)
    }
    port.onmessageerror = () => release(port)
  }
}

if ('onconnect' in self) serveShared()
else {
  let text = new TextIndex()
  self.onmessage = ({data}: MessageEvent<Packet>) => {
    if (data.clear) text = new TextIndex()
    const result = answer(text, data)
    if (result) self.postMessage(result)
  }
}
