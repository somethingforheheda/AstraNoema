// Both PDF.js components run inside this dedicated module worker. Their local
// MessageHandler pair keeps parsing, font loading and painting off the UI thread.
import { getDocument } from './vendor/pdf/pdf.min.mjs'
import './vendor/pdf/pdf.worker.min.mjs'
import packedMaps from './vendor/pdf/cmaps.json.gz'

const port = self as unknown as Pick<MessagePort, 'postMessage'>
type Request = { id: number; page: number; count: number; bytes?: ArrayBuffer }
type DocumentHandle = Awaited<ReturnType<typeof getDocument>['promise']>
let pdf: DocumentHandle | undefined
let rendering: { cancel(): void } | undefined
let cancelled = 0

// Some oversized images are omitted by PDF.js even in strict mode. Avoid
// presenting an all-white preview as proof that the source page is empty.
function appearsBlank(canvas: OffscreenCanvas) {
  const sample = new OffscreenCanvas(96, 96).getContext('2d', { willReadFrequently: true })
  if (!sample) return false
  sample.imageSmoothingQuality = 'high'
  sample.drawImage(canvas, 0, 0, 96, 96)
  return sample.getImageData(0, 0, 96, 96).data.every(channel => channel === 255)
}

// No document URL, remote fonts or CMap fetches. Decode the bundled CJK
// character maps only if an embedded font actually references one of them.
class LocalMaps {
  private maps?: Promise<Record<string, string>>
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    if (kind !== 'cMapUrl') throw Error()
    this.maps ??= new Response(
      new Blob([packedMaps]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).json()
    const maps = await this.maps
    if (!Object.hasOwn(maps, filename)) throw Error()
    return Uint8Array.from(atob(maps[filename]), c => c.charCodeAt(0))
  }
}

async function open(bytes: ArrayBuffer) {
  if (pdf || !bytes.byteLength || bytes.byteLength > 15 << 20) throw Error()
  pdf = await getDocument({
    data: bytes,
    ownerDocument: {
      fonts: (self as unknown as { fonts: FontFaceSet }).fonts,
      createElement(name: string) {
        if (name !== 'canvas') throw Error()
        return new OffscreenCanvas(1, 1)
      },
    },
    BinaryDataFactory: LocalMaps, useWorkerFetch: false, useWasm: false, isEvalSupported: false,
    disableRange: true, disableStream: true, disableAutoFetch: true, enableXfa: false, verbosity: 0,
    stopAtErrors: true, maxImageSize: 16 << 20, canvasMaxAreaInBytes: 32 << 20,
  }).promise
  return pdf.numPages
}

async function render({ id, bytes, page, count }: Request) {
  if (!Number.isInteger(count) || count < 1 || count > 300 ||
      !Number.isInteger(page) || page < 1 || page > count) throw Error()
  if (bytes) await open(bytes)
  if (!pdf || pdf.numPages !== count || cancelled === id) throw Error()
  const source = await pdf.getPage(page)
  try {
    if (cancelled === id) throw Error()
    const { width, height } = source.getViewport({ scale: 1 })
    if (!Number.isFinite(width * height) || width <= 0 || height <= 0) throw Error()
    // A portrait A4 page is about 1440 × 2040 pixels. Keep high DPI text
    // readable while bounding a bitmap to 12 MiB regardless of the PDF units.
    const scale = Math.min(3072 / Math.max(width, height), Math.sqrt(3_000_000 / (width * height)))
    const viewport = source.getViewport({ scale })
    const w = Math.floor(viewport.width), h = Math.floor(viewport.height)
    if (w < 1 || h < 1 || w > 3072 || h > 3072 || w * h > 3_000_000) throw Error()
    const canvas = new OffscreenCanvas(w, h)
    const task = source.render({ canvas, viewport, annotationMode: 0 })
    rendering = task
    await task.promise
    if (cancelled === id) throw Error()
    return { blank: appearsBlank(canvas), image: canvas.transferToImageBitmap() }
  } finally {
    rendering = undefined
    source.cleanup()
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<Request & { cancel?: number; preview?: boolean }>) => {
  if (data.cancel) {
    cancelled = data.cancel
    rendering?.cancel()
    return
  }
  try {
    if (data.preview) {
      // A generated in-memory PDF has no saved attachment metadata. Establish
      // its physical page count once, before accepting any rendering request.
      if (!data.bytes || data.bytes.byteLength > 4 << 20) throw Error()
      const result = await open(data.bytes)
      port.postMessage({ id: data.id, result })
      return
    }
    const result = await render(data)
    port.postMessage({ id: data.id, result }, [result.image])
  } catch {
    port.postMessage({ id: data.id, failed: true })
  }
})
