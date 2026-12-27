// The real drawing engine is only loaded on demand. Online diagrams run in
// a local worker. The single-file edition calls the same embedded renderer.
type Drawing = { svg: string } | { line: number }
type Input = { source: string; dark: boolean }
type Engine = { draw: (input: Input) => Promise<Drawing> }
declare const __BL_DIAGRAM_MODULE__: string | undefined
declare const __BL_OFFLINE_DIAGRAM__: undefined | (() => Engine)

let engine: Engine | undefined
let worker: Worker | undefined
let idle: ReturnType<typeof setTimeout> | undefined
let queue: Promise<void> = Promise.resolve()
const fallbackScript = '/diagram-worker.js'

function release() {
  clearTimeout(idle)
  worker?.terminate()
  worker = undefined
}

function draw(input: Input): Promise<Drawing> {
  if (typeof __BL_OFFLINE_DIAGRAM__ === 'function') {
    engine ??= __BL_OFFLINE_DIAGRAM__()
    return engine.draw(input)
  }
  clearTimeout(idle)
  const url = typeof __BL_DIAGRAM_MODULE__ === 'string' ? __BL_DIAGRAM_MODULE__ : fallbackScript
  const running = worker ??= new Worker(url, { name: 'boundless-mermaid' })
  return new Promise<Drawing>((resolve, reject) => {
    const complete = (drawing?: Drawing) => {
      clearTimeout(timeout)
      running.onmessage = running.onmessageerror = running.onerror = null
      if (!drawing) {
        release()
        reject(new Error('Diagram unavailable'))
        return
      }
      idle = setTimeout(release, 30_000)
      resolve(drawing)
    }
    const timeout = setTimeout(complete, 18_000)
    running.onerror = event => { event.preventDefault(); complete() }
    running.onmessageerror = () => complete()
    running.onmessage = ({ data }: MessageEvent<Drawing>) => complete(data)
    running.postMessage(input)
  })
}

// Pass only static SVG drawing elements through to an inert image. No
// foreign HTML, handlers, stylesheets, external references or embedded images.
const graphics = new Set('svg g line rect circle ellipse path polygon polyline text tspan title desc defs linearGradient radialGradient stop clipPath marker mask pattern use symbol textPath'.split(' '))
const local = /^#[\w.:~-]+$/
function imageSource(svg: string): string {
  if (!svg || svg.length > 4_000_000 || /<!DOCTYPE|<\?xml-stylesheet/i.test(svg)) throw Error('Invalid diagram')
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') throw Error('Invalid diagram')
  for (const node of [root, ...root.querySelectorAll('*')]) {
    if (node.namespaceURI !== root.namespaceURI || !graphics.has(node.localName)) {
      if (node.localName === 'a') node.replaceWith(...node.childNodes)
      else node.remove()
      continue
    }
    for (const attr of Array.from(node.attributes)) {
      const key = attr.localName.toLowerCase(), value = attr.value
      if (/^(on|data-)/.test(key) || key === 'style' || key === 'base' || key === 'src' ||
          (key === 'href' && !local.test(value)) ||
          (/url\s*\(|@import|\\|\/\*/i.test(value) && !/^url\(#[\w.:~-]+\)$/.test(value)))
        node.removeAttributeNode(attr)
    }
  }
  const box = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number)
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) throw Error('Invalid diagram dimensions')
  const scale = Math.min(1, 4096 / Math.max(box[2], box[3]))
  root.setAttribute('width', String(Math.ceil(box[2] * scale)))
  root.setAttribute('height', String(Math.ceil(box[3] * scale)))
  return URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }))
}

export async function renderDiagram(source: string, dark: boolean, signal?: AbortSignal): Promise<string> {
  if (!source.trim() || source.length > 50_000) throw Error('Invalid diagram source')
  const pending = queue.then(() => {
    signal?.throwIfAborted()
    return draw({ source, dark })
  })
  // One in-flight layout per tab. An error in a block must not poison the queue.
  queue = pending.then(() => undefined, () => undefined)
  const result = await pending
  signal?.throwIfAborted()
  if ('line' in result) throw Error(result.line ? 'Diagram error on line ' + result.line : 'Diagram error')
  return imageSource(result.svg)
}
