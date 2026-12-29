declare const __BL_PDF_WORKER__: string
declare const __BL_OCR_WORKER__: string

export function canRenderPDF() {
  return typeof __BL_PDF_WORKER__ === 'string' && typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' && typeof ImageBitmap === 'function' &&
    typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function'
}

export function canRecognizePDF() {
  return canRenderPDF() && typeof __BL_OCR_WORKER__ === 'string' &&
    typeof globalThis.crypto?.subtle === 'object' && typeof DecompressionStream === 'function' &&
    typeof createImageBitmap === 'function' && typeof OffscreenCanvas.prototype.convertToBlob === 'function' &&
    typeof WebAssembly === 'object'
}

// One in-flight request per worker. Ignore PDF.js's transport handshake, and
// settle even when a browser blocks the script or a dialog closes mid-request.
function workerPort(path: string) {
  const worker = new Worker(path, { type: 'module' })
  let id = 0, closed = false
  let pending: ((message?: { result?: unknown; failed?: boolean }) => void) | undefined
  function close() {
    if (closed) return
    closed = true
    worker.terminate()
    pending?.()
  }
  worker.onmessage = ({ data }) => {
    if (data?.id === id && pending) pending(data)
    else if (data?.result?.image instanceof ImageBitmap) data.result.image.close()
  }
  worker.onerror = event => {
    event.preventDefault()
    close()
  }
  worker.onmessageerror = close
  return {
    close,
    send<T>(message: object, transfer: Transferable[], wait: number, signal: AbortSignal) {
      return new Promise<T>((resolve, reject) => {
        if (signal.aborted || closed || pending) return reject(Error())
        const timer = setTimeout(close, wait)
        const cancel = () => { if (!closed) worker.postMessage({ cancel: id }) }
        signal.addEventListener('abort', cancel, { once: true })
        pending = reply => {
          pending = undefined
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          if (!reply || reply.failed) reject(Error())
          else resolve(reply.result as T)
        }
        try {
          worker.postMessage({ ...message, id: ++id }, transfer)
        } catch { close() }
      })
    },
  }
}

export function pdfRenderer(verified: ArrayBuffer, count: number) {
  return frames(workerPort(__BL_PDF_WORKER__), count, verified)
}

export async function typesetRenderer(bytes: ArrayBuffer, signal: AbortSignal) {
  const worker = workerPort(__BL_PDF_WORKER__)
  signal.addEventListener('abort', worker.close, { once: true })
  try {
    const count = await worker.send<number>({ bytes, preview: true }, [bytes], 15000, signal)
    if (signal.aborted || !Number.isInteger(count) || count < 1) throw Error()
    if (count > 12) throw RangeError()
    return { count, ...frames(worker, count) }
  } catch (error) {
    worker.close()
    throw error
  } finally {
    signal.removeEventListener('abort', worker.close)
  }
}

function frames(worker: ReturnType<typeof workerPort>, count: number, verified?: ArrayBuffer) {
  type Frame = { image: ImageBitmap; blank: boolean }
  const cache = new Map<number, Frame>()
  let closed = false, first = true
  let queue = Promise.resolve()

  async function image(page: number, signal: AbortSignal) {
    if (closed || signal.aborted) throw Error()
    const hit = cache.get(page)
    if (hit) return hit
    const bytes = first ? verified : undefined
    first = false
    const frame = await worker.send<Frame>({ bytes, count, page }, bytes ? [bytes] : [], 20000, signal)
    if (closed || signal.aborted) {
      frame.image.close()
      throw Error()
    }
    // Keep only this page and the most recently visited adjacent page.
    for (const [key, old] of cache) {
      if (Math.abs(key - page) !== 1) {
        old.image.close()
        cache.delete(key)
      }
    }
    cache.set(page, frame)
    return frame
  }
  function render(page: number, signal: AbortSignal) {
    const job = queue.then(() => image(page, signal))
    queue = job.then(() => {}, () => {})
    return job
  }
  function close() {
    closed = true
    worker.close()
    for (const frame of cache.values()) frame.image.close()
    cache.clear()
  }
  return { render, close }
}

export function pdfRecognizer(signal: AbortSignal) {
  const worker = workerPort(__BL_OCR_WORKER__)
  signal.addEventListener('abort', worker.close, { once: true })
  return async (source: ImageBitmap) => {
    const image = await createImageBitmap(source)
    try {
      return await worker.send<string>({ image }, [image], 45000, signal)
    } finally {
      image.close()
    }
  }
}
