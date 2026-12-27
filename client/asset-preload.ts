import { startPreload } from './asset-bridge'
import { AssetResponseError } from './asset-http'
import type { AssetFile } from './asset-contract'

const deniedStatuses = new Set([401, 403, 404, 410])
function discardResponse(response: Response) {
  if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
}

// Route manual page preloading through the controlling asset service worker so
// in-flight ranges are deduplicated with concurrent <video>/<audio>/<img> reads
// inside the worker's single AssetPump. Returns false only if the worker did
// not handle the request and the caller should fall back to its local pump.
export async function streamViaWorker(
  url: string,
  file: AssetFile,
  signal: AbortSignal,
  check: () => boolean,
  onBytes: (count: number) => void,
): Promise<boolean> {
  check()
  const pending = startPreload(signal)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'GET',
      signal,
      headers: { 'X-Boundless-Preload': '1', 'X-Boundless-Preload-Id': pending.token },
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new AssetResponseError(0)
  } finally {
    pending.done()
  }
  try {
    check()
  } catch (error) {
    discardResponse(response)
    throw error
  }
  const { status, headers } = response
  if (deniedStatuses.has(status) || response.redirected || (response.url && response.url !== url)) {
    discardResponse(response)
    throw new AssetResponseError(status, true)
  }
  const swServed =
    status === 200 &&
    headers.get('X-Boundless-Media-Stream') === '1' &&
    !headers.has('X-Boundless-Cache-Scope') &&
    !headers.has('X-Boundless-Access')
  if (!swServed) {
    discardResponse(response)
    if (status !== 200 && status !== 204 && status !== 206) throw new AssetResponseError(status)
    return false
  }
  if (headers.get('ETag') !== file.etag || headers.get('Content-Length') !== String(file.size)) {
    discardResponse(response)
    throw new AssetResponseError(status, true)
  }
  if (!response.body) throw new AssetResponseError(status)
  const reader = response.body.getReader()
  const cancelBody = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancelBody, { once: true })
  let seen = 0
  try {
    for (;;) {
      const piece = await reader.read()
      check()
      if (piece.done) break
      if (!(piece.value instanceof Uint8Array) || piece.value.byteLength > file.size - seen)
        throw new AssetResponseError(status)
      seen += piece.value.byteLength
      onBytes(piece.value.byteLength)
    }
    if (seen !== file.size) throw new AssetResponseError(status)
    return true
  } catch (error) {
    cancelBody()
    if (error instanceof AssetResponseError) throw error
    signal.throwIfAborted()
    check()
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new AssetResponseError(status)
  } finally {
    signal.removeEventListener('abort', cancelBody)
    reader.releaseLock()
  }
}
