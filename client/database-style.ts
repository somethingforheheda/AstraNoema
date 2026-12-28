// Page switches keep the same document. A successful sync (including the
// one after reconnect) tells an already open tab which CSS the server serves.
// Only replace this stylesheet. Reloading the document could lose local work.
let sent = 0
let seen = 0
let pending: HTMLLinkElement | undefined
let failed = ''
let retryAfter = 0

export function watchDatabaseStyle() {
  const request = ++sent
  return (response: Response) => {
    if (request < seen || typeof document === 'undefined') return
    seen = request
    const version = response.headers?.get?.('x-boundless-db-css')
    if (!version || !/^[0-9a-f]{24}$/.test(version)) return
    const current = document.head.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="/database.css?"]')
    if (!current) return
    const href = '/database.css?v=' + version
    if (pending?.getAttribute('href') === href) return
    pending?.remove()
    pending = undefined
    if (current.getAttribute('href') === href || (failed === href && Date.now() < retryAfter)) return
    const next = current.cloneNode(false) as HTMLLinkElement
    pending = next
    next.media = 'not all'
    next.href = href
    next.onload = () => {
      if (pending !== next) return
      pending = undefined
      if (!current.isConnected || !next.sheet) {
        next.remove()
        return
      }
      failed = ''
      next.media = current.media
      current.remove()
    }
    next.onerror = () => {
      if (pending !== next) return
      pending = undefined
      failed = href
      retryAfter = Date.now() + 30_000
      next.remove()
    }
    current.after(next)
  }
}
