import { build } from 'esbuild'
import { mkdir, readFile, writeFile, readdir, unlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { basename, resolve } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const outdir = resolve(root, 'team/static')
const chunk = /^bl-[A-Z0-9]{8}\.js$/
const index = await build({
  absWorkingDir: root,
  entryPoints: ['client/search-worker.ts'],
  outdir,
  entryNames: 'bl-[hash]',
  bundle: true,
  write: false,
  format: 'esm',
  target: ['es2022', 'safari16.4'],
  minify: true,
})
const liveWorker = (await build({
  absWorkingDir: root, entryPoints: ['client/live-worker.ts'], outdir,
  entryNames: 'bl-[hash]', bundle: true, write: false, format: 'esm',
  target: ['es2022', 'safari16.4'], minify: true,
})).outputFiles[0]
const liveWorkerName = basename(liveWorker.path)
if (!chunk.test(liveWorkerName)) throw Error('Unexpected live worker filename')
const mediaWorker = (await build({
  absWorkingDir: root, entryPoints: ['workers/asset-worker.ts'], outdir,
  entryNames: 'bl-[hash]', bundle: true, write: false, format: 'iife',
  target: ['es2022', 'safari16.4'], minify: true,
})).outputFiles[0]
const mediaWorkerName = basename(mediaWorker.path)
if (!chunk.test(mediaWorkerName)) throw Error('Unexpected media worker filename')
const worker = index.outputFiles[0]
const workerName = basename(worker.path)
if (!chunk.test(workerName)) throw Error('Unexpected worker filename')
// Page rendering and OCR are loaded only on preview and explicit recognition.
async function pdfWorker(name: 'pdf' | 'ocr') {
  const notice = await readFile(resolve(root, 'client/vendor/pdf/NOTICE.' + name), 'utf8')
  const output = (await build({
    absWorkingDir: root, entryPoints: ['client/' + name + '-worker.ts'], outdir,
    entryNames: 'bl-[hash]', bundle: true, write: false, format: 'esm',
    target: ['es2022', 'safari16.4'], minify: true,
    loader: { '.gz': 'binary' }, define: { process: 'undefined' }, external: ['fs', 'crypto'],
    banner: { js: (name === 'ocr' ? '/*! bl-wasm-worker-v1:ocr */\n' : '') + '/*!\n' + notice + '\n*/' },
  })).outputFiles[0]
  if (!chunk.test(basename(output.path))) throw Error('Unexpected ' + name + ' worker filename')
  return output
}
const pdf = await pdfWorker('pdf')
const ocr = await pdfWorker('ocr')
const ocrWorker = basename(ocr.path)
// Keep the compiler behind the explicit preview action. Data chunks are
// never imported as code and are checked again inside the isolated worker.
const wasm = await readFile(resolve(root, 'client/vendor/typst/compiler.wasm.gz'))
const digest = createHash('sha256').update(wasm).digest('hex')
const cut = Math.ceil(wasm.length / 2)
const typstParts = [wasm.subarray(0, cut), wasm.subarray(cut)].map(part => {
  const data = 'export default "' + part.toString('base64') + '";\n'
  if (data.length > 8 << 20) throw Error('Oversized Typst asset')
  const name = 'bl-' + createHash('sha256').update(data).digest('hex').slice(0, 8).toUpperCase() + '.js'
  return { data, name }
})
const typstNotice = await readFile(resolve(root, 'client/vendor/typst/NOTICE.typst'), 'utf8')
const typst = (await build({
  absWorkingDir: root, entryPoints: ['client/typst-worker.ts'], outdir,
  entryNames: 'bl-[hash]', bundle: true, write: false, format: 'esm',
  target: ['es2022', 'safari16.4'], minify: true,
  loader: { '.gz': 'binary' }, define: { __BL_TYPST_SHA256__: JSON.stringify(digest) },
  banner: { js: '/*! bl-wasm-worker-v1:typst */\n/*!\n' + typstNotice + '\n*/' },
})).outputFiles[0]
const typstWorker = basename(typst.path)
if (!chunk.test(typstWorker)) throw Error('Unexpected Typst worker filename')
const diagram = await readFile(resolve(root, 'public/diagram-worker.js'))
const diagramName = 'bl-' + createHash('sha256').update(diagram).digest('hex').slice(0, 8).toUpperCase() + '.js'
const built = await build({
  define: {
    __BL_TYPST_WORKER__: JSON.stringify('/' + typstWorker),
    // Scalar defines stay in the lazy preview chunk. An array define
    // causes esbuild to emit an extra preloaded module for every page.
    __BL_TYPST_PARTS__: JSON.stringify(typstParts.map(part => '/' + part.name).join(',')),
    __BL_PDF_WORKER__: JSON.stringify('/' + basename(pdf.path)),
    __BL_OCR_WORKER__: JSON.stringify('/' + ocrWorker),
    __BL_MEDIA_WORKER__: JSON.stringify('/' + mediaWorkerName + '?bn=media-v1'),
    __BL_LIVE_MODULE__: JSON.stringify('/' + liveWorkerName),
    __BL_SEARCH_MODULE__: JSON.stringify('/' + workerName),
    __BL_DIAGRAM_MODULE__: JSON.stringify('/' + diagramName),
  },
  absWorkingDir: root,
  entryPoints: { team: 'client/entry.ts', math: 'client/math.ts' },
  outdir,
  external: ['/math.js'],
  bundle: true,
  write: false,
  metafile: true,
  splitting: true,
  chunkNames: 'bl-[hash]',
  format: 'esm',
  target: ['es2022', 'safari16.4'],
  legalComments: 'eof',
  minify: true,
  plugins: [{
    name: 'team-database-on-demand',
    setup(builder) {
      builder.onResolve({filter: /^\.\/database\.js$/}, args => {
        if (args.importer === resolve(root, 'public/app.js'))
          return { path: resolve(root, 'client/lazy-database.ts') }
      })
    },
  }],
})

const files = built.metafile.outputs
const parts = Object.keys(files).map(basenameOnly).filter(name => chunk.test(name)).concat(workerName, liveWorkerName, diagramName, mediaWorkerName, basename(pdf.path), ocrWorker, typstWorker, ...typstParts.map(part => part.name)).sort()
function basenameOnly(key: string) { return basename(key) }
function graph(entry: string) {
  const visited = new Set<string>()
  const visit = (key: string) => {
    if (visited.has(key)) return
    visited.add(key)
    for (const dep of files[key].imports)
      if (!dep.external && dep.kind === 'import-statement') visit(dep.path)
  }
  const key = Object.keys(files).find(name => files[name].entryPoint === entry && name.endsWith('.js'))
  if (!key) throw Error('Missing team entry ' + entry)
  visit(key)
  return [...visited]
}
const entry = graph('client/entry.ts')
const editor = graph('client/workspace.ts').filter(k => !entry.includes(k))
// A preview update on a record must not load database layouts for users
// opening an ordinary note. Keep both behind the existing lazy adapter.
for (const key of [...entry, ...editor]) {
  for (const name of ['public/database.js', 'public/layouts.js']) {
    if (name in files[key].inputs) throw Error('Unexpected eager database dependency: ' + name)
  }
}
const preload = entry.map(basenameOnly).filter(name => chunk.test(name)).sort()
const editorParts = editor.map(k => '/' + basename(k)).sort()
if (!editorParts.length || !parts.length || parts.length > 64) throw Error('Unexpected module graph')
const css = files['team/static/team.css']
for (const [name, info] of Object.entries(files)) {
  if (!name.endsWith('.css')) continue
  for (const key of Object.keys(info.inputs)) {
    if (!(key in css.inputs)) throw Error('Missing shared style: ' + key)
  }
}
await mkdir(outdir, {recursive:true})
if (new Set(parts).size !== parts.length) throw Error('Duplicate module filename')
await writeFile(worker.path, worker.contents)
await writeFile(mediaWorker.path, mediaWorker.contents)
await writeFile(liveWorker.path, liveWorker.contents)
await writeFile(pdf.path, pdf.contents)
await writeFile(ocr.path, ocr.contents)
await writeFile(typst.path, typst.contents)
for (const part of typstParts) await writeFile(resolve(outdir, part.name), part.data)
await writeFile(resolve(outdir, diagramName), diagram)
for (const output of built.outputFiles) {
  const name = basename(output.path)
  if (name === 'team.js') {
    if (!output.text.includes('__BOUNDLESS_EDITOR_PARTS__')) throw Error('Missing module preloads')
    await writeFile(output.path, output.text.replace('__BOUNDLESS_EDITOR_PARTS__', JSON.stringify(editorParts)))
  } else if (['team.css','math.js'].includes(name) || chunk.test(name)) {
    await writeFile(output.path, output.contents)
  }
}
// Public and private release readers share the two-field module manifest.
// Check sizes and references locally before starting a deployment.
const refs = new Set<string>()
for (const name of ['team.js','math.js',...parts]) {
  const data = await readFile(resolve(outdir, name))
  if (!data.byteLength || data.byteLength > 8 * 1024 * 1024) throw Error('Unexpected module size: ' + name)
  for (const [ref] of data.toString('latin1').matchAll(/bl-[A-Z0-9]{8}\.js/g)) refs.add(ref)
}
if (refs.size !== parts.length || parts.some(name => !refs.has(name))) throw Error('Unexpected module references')
const manifest = JSON.stringify({ files: parts, preload })+'\n'
if (manifest.length > 8192) throw Error('Oversized team manifest')
await writeFile(resolve(outdir,'chunks.json'), manifest)
// Remove only our obsolete generated chunks. Never ship unrelated files.
for (const name of await readdir(outdir)) {
  if (chunk.test(name) && !parts.includes(name)) await unlink(resolve(outdir,name))
}
const bytes = (names: string[]) => names.reduce((total,k) => total + files[k].bytes,0)
console.log('Team modules',parts.length,'bootstrap',bytes(entry),'editor',bytes(editor),'lazy',bytes(graph('client/chat.ts').filter(k=>!editor.includes(k)&&!entry.includes(k))))
