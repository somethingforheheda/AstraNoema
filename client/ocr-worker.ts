// A single explicit recognition run owns this worker. Its WebAssembly and
// language data are bundled. There is no URL loader, storage or network access.
import create from './vendor/pdf/tesseract-core-lstm.cjs'
import core from './vendor/pdf/tesseract-core-lstm.wasm.gz'
import zh from './vendor/pdf/chi_sim.traineddata.gz'
import en from './vendor/pdf/eng.traineddata.gz'

async function unpack(bytes: Uint8Array<ArrayBuffer>) {
  const body = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(body).arrayBuffer())
}

async function load() {
  const mod = await create({ wasmBinary: await unpack(core), print() {}, printErr() {} })
  mod.FS.writeFile('chi_sim.traineddata', await unpack(zh))
  mod.FS.writeFile('eng.traineddata', await unpack(en))
  const api = new mod.TessBaseAPI()
  if (api.Init(null, 'chi_sim+eng', 1) !== 0) throw Error()
  api.SetVariable('tessedit_pageseg_mode', '3')
  mod.FS.unlink('chi_sim.traineddata')
  mod.FS.unlink('eng.traineddata')
  return { api, fs: mod.FS }
}

let engine: ReturnType<typeof load> | undefined
async function recognize(image: ImageBitmap) {
  const { width, height } = image
  if (!width || !height || width > 3072 || height > 3072 || width * height > 3_000_000) throw Error()
  const result = await read(image)
  // Very large glyphs (slides and cropped scans) can be misread as several
  // letters. Retry once at half resolution only for low-confidence results.
  if (result.confidence < 80 && result.text && width * height > 1_500_000) {
    const small = await createImageBitmap(image, {
      resizeWidth: Math.ceil(width / 2), resizeHeight: Math.ceil(height / 2), resizeQuality: 'high',
    })
    try {
      const retry = await read(small)
      if (retry.text && retry.confidence > result.confidence) return retry.text
    } finally { small.close() }
  }
  return result.text
}

async function read(image: ImageBitmap) {
  const { width, height } = image
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw Error()
  context.drawImage(image, 0, 0)
  const png = await canvas.convertToBlob({ type: 'image/png' })
  canvas.width = canvas.height = 0
  const { api, fs } = await (engine ??= load())
  fs.writeFile('/input', new Uint8Array(await png.arrayBuffer()))
  try {
    if (api.SetImageFile(1, 0) !== 0 || api.Recognize(null) !== 0) throw Error()
    const text = api.GetUTF8Text().replaceAll('\0', '').trim()
    if (text.length > 340000 || Array.from(text).length >= 170000) throw Error()
    return { text, confidence: api.MeanTextConf() }
  } finally {
    api.Clear()
    fs.unlink('/input')
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<{ id: number; image: ImageBitmap }>) => {
  try {
    self.postMessage({ id: data.id, result: await recognize(data.image) })
  } catch {
    self.postMessage({ id: data.id, failed: true })
  } finally {
    data.image?.close()
  }
})
