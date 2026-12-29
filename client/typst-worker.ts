// One in-memory document per worker. No URLs, package resolver, document
// cache or file system. The response CSP also prohibits network access.
import init, { TypstCompilerBuilder } from './vendor/typst/compiler.mjs'
import regular from './vendor/typst/LibertinusSerif-Regular.otf.gz'
import bold from './vendor/typst/LibertinusSerif-Bold.otf.gz'
import italic from './vendor/typst/LibertinusSerif-Italic.otf.gz'
import math from './vendor/typst/NewCMMath-Regular.otf.gz'
import chinese from './vendor/typst/kai.ttf.gz'
import coverage from './vendor/typst/kai.cmap.gz'

declare const __BL_TYPST_SHA256__: string

const port = self as unknown as Pick<MessagePort, 'postMessage'>
const main = '/main.typ'

async function unpack(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// The compiler silently substitutes .notdef for uncovered Han characters.
// Inspect source, including comments. Warn conservatively, never rewrite it.
function missingHan(source: string, map: Uint8Array) {
  let line = 1
  for (const character of source) {
    if (character === '\n') line++
    if (!/\p{Unified_Ideograph}/u.test(character)) continue
    const code = character.codePointAt(0)!
    if (code > 65535 || !(map[code >> 3] & (1 << (code & 7)))) return { code, line }
  }
}

// The static server accepts JavaScript files up to 8 MiB. Treat these
// data modules strictly as bytes, never import or evaluate their contents.
function decodePart(buffer: ArrayBuffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > 8 << 20) throw Error()
  const text = new TextDecoder().decode(buffer)
  const prefix = 'export default "', suffix = '";\n'
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) throw Error()
  const raw = atob(text.slice(prefix.length, -suffix.length))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function start(parts: ArrayBuffer[]) {
  if (parts.length !== 2) throw Error()
  const payload = await new Blob(parts.map(decodePart)).arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', payload))
  if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== __BL_TYPST_SHA256__) throw Error()
  await init({ module_or_path: await unpack(new Uint8Array(payload)) })
  const builder = new TypstCompilerBuilder()
  await builder.set_access_model({}, () => 0, () => false, () => undefined, () => undefined)
  await builder.set_package_registry({}, () => undefined)
  for (const face of [regular, bold, italic, math, chinese]) await builder.add_raw_font(await unpack(face))
  const map = await unpack(coverage)
  const compiler = await builder.build()
  self.addEventListener('message', ({ data }: MessageEvent<{ source: string }>) => {
    try {
      const source = data.source
      if (typeof source !== 'string' || source.length > 32768 || !source.trim()) throw Error()
      compiler.add_source(main, source)
      const world = compiler.snapshot('/', main, [])
      try {
        // PDF and structured diagnostics. Never forward the original diagnostic
        // text, which can include source excerpts, filenames or arbitrary strings.
        const { result, hasError, diagnostics } = world.get_artifact(1, 3)
        if (hasError || !result) {
          const error = diagnostics?.find(item => item.severity === 'error')
          const start = /^(\d+):/.exec(error?.range || '')
          const line = start ? Number(start[1]) + 1 : undefined
          const external = /failed to load file|package not found/.test(error?.message || '')
          port.postMessage({ error: external ? 'resource' : 'syntax', line })
        } else if (!result.length || result.length > 4 << 20) {
          port.postMessage({ error: 'limit' })
        } else {
          const bytes = result.byteLength === result.buffer.byteLength ? result.buffer : result.slice().buffer
          port.postMessage({ bytes, missing: missingHan(source, map) }, [bytes])
        }
      } finally {
        world.free()
      }
    } catch {
      port.postMessage({ error: 'compile' })
    } finally {
      compiler.free()
    }
  }, { once: true })
  port.postMessage({ ready: true })
}

self.addEventListener('message', ({ data }: MessageEvent<{ parts: ArrayBuffer[] }>) => {
  void start(data.parts).catch(() => port.postMessage({ error: 'unavailable' }))
}, { once: true })
