import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import init, { TypstCompilerBuilder } from '../../client/vendor/typst/compiler.mjs'

const folder = new URL('../../client/vendor/typst/', import.meta.url)
const asset = name => readFile(new URL(name, folder))
const unpack = async name => new Uint8Array(gunzipSync(await asset(name + '.gz')))

test('the pinned Typst bundle carries offline notices and the worker memory ceiling', async () => {
  const notice = (await asset('NOTICE.typst')).toString()
  for (const item of ['Apache License', 'GUST Font License', 'SIL OPEN FONT LICENSE', 'Modified for AstraNoema']) {
    assert.ok(notice.includes(item), item)
  }
  const checks = (await asset('README.md')).toString().matchAll(/^([a-f0-9]{64})  ([A-Za-z0-9.-]+)$/gm)
  const names = new Set()
  for (const [, hash, name] of checks) {
    assert.equal(createHash('sha256').update(await asset(name)).digest('hex'), hash, name)
    names.add(name)
  }
  assert.equal(names.size, 9)
  const binary = await unpack('compiler.wasm')
  assert.equal(WebAssembly.validate(binary), true)
  const { memory } = await init({ module_or_path: binary })
  assert.throws(() => memory.grow(1537 - memory.buffer.byteLength / 65536), RangeError)
})

test('one virtual file compiles locally with Latin, math and Han fonts and no package access', async () => {
  await init({ module_or_path: await unpack('compiler.wasm') })
  const builder = new TypstCompilerBuilder()
  await builder.set_access_model({}, () => 0, () => false, () => undefined, () => undefined)
  await builder.set_package_registry({}, () => undefined)
  for (const name of ['LibertinusSerif-Regular.otf', 'LibertinusSerif-Bold.otf', 'LibertinusSerif-Italic.otf',
    'NewCMMath-Regular.otf', 'kai.ttf']) await builder.add_raw_font(await unpack(name))
  const compiler = await builder.build()
  try {
    function render(source) {
      compiler.add_source('/main.typ', source)
      const world = compiler.snapshot('/', '/main.typ', [])
      try { return world.get_artifact(1, 3) } finally { world.free() }
    }
    const document = render('= 排版\n\n*Table* · _Proof_ · 数学公式\n\n$ integral_0^1 x^2 dif x = 1/3 $')
    assert.equal(Buffer.from(document.result).subarray(0, 5).toString(), '%PDF-')
    assert.ok(document.result.byteLength > 10000)
    for (const text of ['#include "other.typ"', '#import "@preview/missing:0.0.1": *', '#read("private.txt")']) {
      const error = render(text)
      assert.ok(error.hasError)
      assert.ok(!error.result)
    }
  } finally {
    compiler.free()
  }
})
