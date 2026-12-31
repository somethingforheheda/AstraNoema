import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readZip, writeZip, directoryFiles, filePath } from '../public/archive.js'
import { TransferError } from '../public/backup.js'
import {
  classifyTransferError, parseTransferResponse, extractUploadedAssetId, createValidatedUploadStore,
  readExportAsset, validateImportFile, readUtf8Text, preflightArchiveSources, sanitizeImportedDoc,
} from '../public/transfer-checks.js'
import { safeFilename, parseImportedNote, parseCSV, setupTransfer, toMarkdown, toHTML } from '../public/transfer.js'
import { codeSpan, inlineMarkup, encodeTableCell, markdownCells } from '../public/markdown-inline.js'
import { parseMarkdown } from '../public/rich.js'
import { indentCodeText } from '../public/code-block.js'
import { prepareMigration, saveMigration, exportEntries, relativePath } from '../public/migration.js'
import { workspace, newPage, block, createDB, col, row, display, delimited, pages, validateDoc } from '../public/model.js'
import { NotebookStore, validateInkEnvelope } from '../public/storage.js'
import { S } from '../public/state.js'
import type { NotebookDoc } from '../web/types.js'

type TestPage = { title: string; blocks: {type:string; html?:string; media?: {asset?:string}}[] }
function transferFailure(value: unknown): value is Error & {kind: string; status?: number; retryable: boolean} {
  return value instanceof TransferError
}
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const parseLines = (text: string) => text.split('\n').map((line) => block('text', line))

function makeInkBlob(payload: unknown, rawAttachments: (Uint8Array<ArrayBuffer> | string)[] = []): Blob {
  const meta = new Blob([typeof payload === 'string' ? payload : JSON.stringify(payload)])
  const header = 'INKSTONE1\n' + String(meta.size).padStart(10, '0') + '\n'
  return new Blob([header, meta, ...rawAttachments], { type: 'application/octet-stream' })
}

function makeSimpleDocWithAttachment(assetKey = 'assetkey00001') {
  const doc = workspace()
  const p = newPage('主页', null, { id: 'p_home' })
  p.blocks = [
    block('text', '正文'),
    block('image', '', { id: 'b_img', media: { asset: assetKey, name: 'photo.png', mime: 'image/png', size: 4 } }),
  ]
  doc.home = p.id
  doc.pages[p.id] = p
  return doc
}

// ---------------------------------------------------------------------------
// 1. Legitimate ZIP / Markdown / CSV / .ink Regression Preservation
// ---------------------------------------------------------------------------

test('inline code and escaped link targets keep literal punctuation and meaningful spaces', () => {
  for (const sample of ['*.ts', '**/*.md', 'a~~b~~', 'x`y', '`start', 'end`', 'a``b', '  words  ', '  ']) {
    assert.equal(inlineMarkup(codeSpan(sample)), '<code>' + sample + '</code>')
  }
  assert.equal(inlineMarkup('**`a*b*c` and `*`**'), '<strong><code>a*b*c</code> and <code>*</code></strong>')
  assert.equal(inlineMarkup('[a [label]](https://example.invalid/abc_(d(e))?x=1&y=2)'),
    '<a href="https://example.invalid/abc_(d(e))?x=1&amp;y=2">a [label]</a>')
  assert.equal(inlineMarkup('[`1*2*3`](https://example.invalid/file\\)tail)'), '<a href="https://example.invalid/file)tail"><code>1*2*3</code></a>')
  assert.equal(inlineMarkup('unmatched ` and **bold**'), 'unmatched ` and <strong>bold</strong>')
  assert.equal(inlineMarkup('[broken](https://example.invalid/('), '[broken](https://example.invalid/(')
})

test('table cells round trip escapes, adjacent separators and literal break spellings', () => {
  const row = ['before<br>after', 'x<BR />y', 'one\ntwo', 'ab|cd', '', 'a\\|b', 'trail\\', '\\<br>', '**a\nb**']
  const text = '| ' + row.map(encodeTableCell).join(' | ') + ' |'
  assert.deepEqual(markdownCells(text), row)
  assert.deepEqual(markdownCells('| a <BR> b | next |'), ['a \n b', 'next'])
})

test('Markdown joins prose inside paragraphs and keeps structured blocks separate across line endings', () => {
  for (const eol of ['\n', '\r\n', '\r']) {
    const source = [
      '', 'First', 'next', '', ' \t', '', 'Last', '# Header', '- One', '  - Two', '1. Three', '- [x] Done',
      '> Quote', '---', '| H |', '| --- |', '| V |', '![pic](https://example.org/p.png)', 'Tail', 'end', '',
    ].join(eol)
    const blocks = parseMarkdown(source)
    assert.deepEqual(blocks.map(b => b.type), [
      'text', 'text', 'h1', 'bullet', 'bullet', 'number', 'todo', 'quote', 'divider', 'table', 'image', 'text',
    ])
    assert.deepEqual(blocks.filter(b => b.type === 'text').map(b => b.html), ['First<br>next', 'Last', 'Tail<br>end'])
    assert.equal(blocks[4].depth, 1)
    assert.equal(blocks[6].checked, true)
    assert.deepEqual(blocks[9].cells, [['H'], ['V']])
  }
  assert.equal(parseMarkdown('A  \nB\\\nC')[0].html, 'A<br>B<br>C')
  assert.deepEqual(parseMarkdown('A\n___\nB').map(b => b.type), ['text','divider','text'])
  const text = 'one\ntwo\n\nthree'
  for (const mode of ['paste', 'lines']) assert.deepEqual(parseMarkdown(text, mode).map(b => b.html), text.split('\n'))
  assert.deepEqual(parseMarkdown('# Title\n\n' + text, 'paste').map(b => b.html), ['Title', 'one<br>two', 'three'])
})

test('code indentation maps both selection endpoints across blank lines, tabs and partial prefixes', () => {
  const indent = (s: string, a: number, b: number, out = false) => indentCodeText(s, a, b, out)
  assert.deepEqual(indent('ab', 1, 1), { text: 'a  b', anchor: 3, focus: 3 })
  assert.equal(indent('\n  x', 0, 0, true), undefined)
  assert.equal(indent('\n\n', 0, 2), undefined)
  assert.deepEqual(indent('\n😀\n\n汉\nx', 7, 0), { text: '\n  😀\n\n  汉\nx', anchor: 11, focus: 0 })
  assert.deepEqual(indent('  a\n  b', 0, 5, true), { text: 'a\nb', anchor: 0, focus: 2 })
  assert.deepEqual(indent('  a\n  b', 5, 1, true), { text: 'a\nb', anchor: 2, focus: 0 })
  assert.deepEqual(indent('  a\n  b', 1, 1, true), { text: 'a\n  b', anchor: 0, focus: 0 })
  assert.deepEqual(indent('\te\n f\n\u00a0\u00a0g', 9, 0, true), { text: 'e\nf\ng', anchor: 5, focus: 0 })
  assert.deepEqual(indent('ab\ncd', 1, 3), { text: '  ab\ncd', anchor: 3, focus: 5 })
})

test('Markdown ignores empty paragraphs and preserves blank lines and literal markers in fenced code', () => {
  for (const source of ['', '\n', '\r\n \t\r\n\n', '　\r\r']) assert.deepEqual(parseMarkdown(source), [])
  for (const marker of ['```', '~~~']) {
    const other = marker === '~~~' ? '```' : '~~~'
    const body = ['', '  <a>&', '', ' ', marker, other, marker + marker[0] + 'info', '']
    const source = ['', '  ', marker + marker[0] + ' js', ...body, marker.repeat(2), '', ''].join('\r\n')
    const blocks = parseMarkdown(source)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].type, 'code')
    assert.equal(blocks[0].language, 'js')
    assert.equal(blocks[0].html, body.join('<br>').replace('<a>&', '&lt;a&gt;&amp;'))
    assert.equal(parseMarkdown(marker + '\nA\n\nB')[0].html, 'A<br><br>B')
    const indented = parseMarkdown(['  ' + marker + 'rust', '    fn f() {}', '', '  end', '  ' + marker].join('\n'))[0]
    assert.deepEqual([indented.depth, indented.language, indented.html], [1, 'rust', '  fn f() {}<br><br>end'])
    const open = parseMarkdown('\t' + marker + '\n\t  one\n\t two')[0]
    assert.deepEqual([open.depth, open.html], [1, '  one<br> two'])
  }
  assert.deepEqual(parseImportedNote('# Title\n\n  - Nested', 'note.md'), { title: 'Title', body: '  - Nested' })
})

test('ZIP import keeps apparent attachment links inside fences literal and a blank note editable', async () => {
  const entries = [
    { path: 'Code.md', data: '# Code\n\n~~~\n\n![literal](sample.png)\n```\n\n~~~\n\n![real](visible.png)\n' },
    { path: 'Empty.md', data: '# Empty\n\n \t\n' },
    { path: 'Paragraphs ' + 'a'.repeat(32) + '.md', data: '# Paragraphs\n\nFirst\nnext\n \t\nLast\n' },
    { path: 'sample.png', data: new Uint8Array([1, 2, 3]) },
    { path: 'visible.png', data: new Uint8Array([4, 5, 6]) },
  ]
  const plan = await prepareMigration(await readZip(await writeZip(entries)), 'Imported', parseMarkdown)
  const notes = Object.values<TestPage>(plan.doc.pages)
  const code = notes.find(p => p.title === 'Code')!
  assert.deepEqual(code.blocks.map(b => b.type), ['code', 'image'])
  assert.equal(code.blocks[0].html, '<br>![literal](sample.png)<br>```<br>')
  assert.equal(plan.media.length, 1)
  assert.equal(plan.media[0].media.name, 'visible.png')
  assert.deepEqual(notes.find(p => p.title === 'Empty')!.blocks.map(b => b.type), ['text'])
  assert.deepEqual(notes.find(p => p.title === 'Paragraphs')!.blocks.map(b => b.html), ['First<br>next', 'Last'])
})

test('legitimate ZIP (Store & Deflate), directoryFiles, Markdown, CSV and .ink round-trip cleanly', async () => {
  const binary = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const entries = [
    { path: '工作区/主页 ' + 'a'.repeat(32) + '.md', data: '# 主页\n\n内容\n\n![图](图.png)' },
    { path: '工作区/图.png', data: new Blob([binary]) },
    { path: 'empty.txt', data: new Uint8Array(0) },
  ]
  const zip = await writeZip(entries)
  const sources = await readZip(zip)
  assert.equal(sources.length, 3)
  assert.equal(await (await sources[2].read()).text(), '')

  const preflight = await preflightArchiveSources(sources)
  assert.equal(preflight.warnings.length, 0)
  const plan = await prepareMigration(preflight.sources, '导出包', parseLines)
  assert.equal(plan.notes, 1)
  assert.equal(plan.media.length, 1)
  let uploaded = 0
  const validatedStore = createValidatedUploadStore({
    upload: async () => ({ asset: 'storedasset0' + ++uploaded }),
  })
  await saveMigration(plan, validatedStore)
  assert.equal(uploaded, 1)
  assert.equal(plan.media[0].media.asset, 'storedasset01')
  validateDoc(plan.doc)

  // Python-generated Deflate ZIP round-trip via readZip
  const deflated = execFileSync('python3', [
    '-B',
    '-c',
    [
      'import zipfile, sys, io',
      'out = io.BytesIO()',
      'with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:',
      '    z.writestr("目录/", "")',
      '    z.writestr("目录/笔记.md", "# 标题\\n\\n" + "正文 " * 200)',
      'sys.stdout.buffer.write(out.getvalue())',
    ].join('\n'),
  ])
  const defSources = await readZip(new Blob([deflated]))
  assert.equal(defSources.length, 1)
  assert.equal(defSources[0].path, '目录/笔记.md')
  assert.equal(await (await defSources[0].read()).text(), '# 标题\n\n' + '正文 '.repeat(200))

  // directoryFiles legitimate import
  const f = new File(['# Folder Note\n\nBody'], 'Note.md', { type: 'text/markdown' })
  Object.defineProperty(f, 'webkitRelativePath', { value: 'Bundle/Note.md' })
  const dirSources = directoryFiles([f])
  assert.equal(dirSources.length, 1)
  assert.equal(dirSources[0].path, 'Bundle/Note.md')
  assert.equal(await (await dirSources[0].read()).text(), '# Folder Note\n\nBody')

  // Legitimate .ink backup with matching sha256 and empty media name
  const bytes = new Uint8Array([1, 2, 3, 4])
  const doc = makeSimpleDocWithAttachment('assetkey00001')
  const ink = makeInkBlob(
    {
      format: 'inkstone-v1',
      doc,
      media: [{ key: 'assetkey00001', size: bytes.length, name: '', mime: 'image/png', sha256: sha256(bytes) }],
    },
    [bytes],
  )
  const verified = await validateInkEnvelope(ink, { maxDocument: 1024 * 1024, maxFile: 1024 })
  assert.equal(verified.mediaCount, 1)
  assert.equal(verified.mediaBytes, 4)

  // Legitimate helpers
  assert.equal(safeFilename('../secret.md'), 'secret.md')
  assert.equal(safeFilename(null, 'Fallback'), 'Fallback')
  assert.deepEqual(parseImportedNote('\ufeff# 标题\n\n第一段', '../../ignored.md'), { title: '标题', body: '第一段' })
  assert.deepEqual(parseImportedNote('正文内容', '../../路径/草稿.md'), { title: '草稿', body: '正文内容' })
  assert.deepEqual(parseCSV('\ufeff名称,分数\n甲,10\n,\n乙,20'), {
    top: ['名称', '分数'],
    rows: [
      ['甲', '10'],
      ['乙', '20'],
    ],
  })
})

// ---------------------------------------------------------------------------
// 2. Cancellation & Zero-Write / Zero-Upload Invariant
// ---------------------------------------------------------------------------

test('AbortSignal cancels readZip, writeZip, directoryFiles, preflight, validateInkEnvelope, uploads and export reads without side effects', async () => {
  const aborted = new AbortController()
  aborted.abort()

  const zip = await writeZip([{ path: 'a.md', data: '# A' }])
  await assert.rejects(() => readZip(zip, aborted.signal), { name: 'AbortError' })
  await assert.rejects(() => writeZip([], null, aborted.signal), { name: 'AbortError' })

  const f = new File(['# Hi'], 'a.md')
  const [dirSrc] = directoryFiles([f])
  await assert.rejects(() => dirSrc.read(aborted.signal), { name: 'AbortError' })

  const zipSources = await readZip(zip)
  await assert.rejects(() => preflightArchiveSources(zipSources, aborted.signal), { name: 'AbortError' })

  const doc = makeSimpleDocWithAttachment('assetkey00001')
  const bytes = new Uint8Array([9, 8, 7, 6])
  const ink = makeInkBlob({ format: 'inkstone-v1', doc, media: [{ key: 'assetkey00001', size: 4, sha256: sha256(bytes) }] }, [bytes])
  await assert.rejects(() => validateInkEnvelope(ink, {}, aborted.signal), { name: 'AbortError' })

  let blobReadCalled = false
  await assert.rejects(
    () =>
      readExportAsset(
        {
          blob: async () => {
            blobReadCalled = true
            return new Blob([bytes])
          },
        },
        'assetkey00001',
        aborted.signal,
      ),
    { name: 'AbortError' },
  )
  assert.equal(blobReadCalled, false)

  // Cancelling a slow/rejecting writeZip loader does not invoke subsequent entries or leave unhandled rejections
  const ac = new AbortController()
  let rejectPending!: (err: Error) => void
  let secondCalled = false
  const job = writeZip(
    [
      {
        path: 'first.bin',
        data: () =>
          new Promise<Blob>((_, reject) => {
            rejectPending = reject
          }),
      },
      {
        path: 'second.bin',
        data: () => {
          secondCalled = true
          return new Blob(['x'])
        },
      },
    ],
    null,
    ac.signal,
  )
  ac.abort()
  await assert.rejects(job, { name: 'AbortError' })
  rejectPending(Error('late failure after abort'))
  await Promise.resolve()
  assert.equal(secondCalled, false)

  // saveMigration cancelled mid-way stops remaining uploads and never mutates workspace
  const plan = await prepareMigration(
    await readZip(
      await writeZip([
        { path: 'note.md', data: '# Note\n\n![1](a.png)\n\n![2](b.png)' },
        { path: 'a.png', data: new Uint8Array([1, 2]) },
        { path: 'b.png', data: new Uint8Array([3, 4]) },
      ]),
    ),
    'Test',
    parseLines,
  )
  const uploadAbort = new AbortController()
  let uploadCalls = 0
  const validatedStore = createValidatedUploadStore({
    upload: async () => {
      uploadCalls++
      uploadAbort.abort()
      return { asset: 'uploaded00001' }
    },
  })
  await assert.rejects(() => saveMigration(plan, validatedStore, uploadAbort.signal), { name: 'AbortError' })
  assert.equal(uploadCalls, 1)
  assert.equal(plan.media[1].media.asset, undefined)
})

// ---------------------------------------------------------------------------
// 3. Import Source Validation & Corrupt ZIP / JSON / Encoding Rejection
// ---------------------------------------------------------------------------

test('filePath, directoryFiles and writeZip reject non-string, traversal, control chars and invalid payloads', async () => {
  for (const bad of [
    null,
    undefined,
    123,
    {},
    '',
    '../evil.md',
    'a/../b.md',
    'a/./b.md',
    '/etc/passwd',
    '\\\\server\\share\\a.md',
    'C:\\windows\\a.md',
    'file:a.md',
    'bad\x00name.md',
    'bad\x7fname.md',
    'a'.repeat(4097),
    Array.from({ length: 129 }, (_, i) => 'd' + i).join('/'),
  ]) {
    assert.throws(() => filePath(bad), /无效路径/, String(bad))
  }

  for (const badIter of [null, undefined, 42, {}]) {
    assert.throws(() => directoryFiles(badIter as unknown as Iterable<File>), /列表无效/)
  }
  assert.throws(() => directoryFiles([null as unknown as File]), /无效文件项/)

  const badRel = new File(['x'], 'ok.md')
  Object.defineProperty(badRel, 'webkitRelativePath', { value: '../escape.md' })
  assert.throws(() => directoryFiles([badRel]), /无效路径/)

  const nonStrRel = new File(['x'], 'ok.md')
  Object.defineProperty(nonStrRel, 'webkitRelativePath', { value: 123 })
  assert.throws(() => directoryFiles([nonStrRel]), /无效路径/)

  // writeZip rejects non-array, invalid data, and non-Blob loader returns with accurate errors
  await assert.rejects(() => writeZip(null as unknown as []), /条目列表无效/)
  await assert.rejects(() => writeZip([null as unknown as { path: string; data: string }]), /条目无效/)
  await assert.rejects(() => writeZip([{ path: 'a.md', data: undefined as unknown as string }]), /内容无效/)
  await assert.rejects(() => writeZip([{ path: 'a.md', data: {} as unknown as string }]), /内容无效/)
  await assert.rejects(
    () => writeZip([{ path: 'a.bin', data: (async () => null) as unknown as () => Promise<Blob> }]),
    /导出附件数据无效/,
  )
})

test('readZip rejects truncated, bad-signature, out-of-bounds, encrypted, ZIP64, bad-UTF8, smuggled-header and corrupt-deflate archives', async () => {
  await assert.rejects(() => readZip(null as unknown as Blob), /ZIP/)
  await assert.rejects(() => readZip(new Blob(['short'])), /ZIP/)
  await assert.rejects(() => readZip(new Blob([new Uint8Array(64)])), /ZIP/)

  const validZip = await writeZip([{ path: 'note.md', data: '# Hello World' }])
  const baseBytes = new Uint8Array(await validZip.arrayBuffer())

  // Truncated archive
  await assert.rejects(() => readZip(validZip.slice(0, validZip.size - 3)), /ZIP/)

  // Corrupt central directory signature
  const badCdSig = baseBytes.slice()
  const eocdPos = badCdSig.length - 22
  const cdStart = new DataView(badCdSig.buffer).getUint32(eocdPos + 16, true)
  badCdSig[cdStart] ^= 0xff
  await assert.rejects(() => readZip(new Blob([badCdSig])), /ZIP/)

  // Trailing unaccounted bytes in central directory (n=0 but len>0)
  const badCdCount = baseBytes.slice()
  new DataView(badCdCount.buffer).setUint16(eocdPos + 8, 0, true)
  new DataView(badCdCount.buffer).setUint16(eocdPos + 10, 0, true)
  await assert.rejects(() => readZip(new Blob([badCdCount])), /ZIP/)

  // Multi-disk flag
  const multiDisk = baseBytes.slice()
  new DataView(multiDisk.buffer).setUint16(eocdPos + 4, 1, true)
  await assert.rejects(() => readZip(new Blob([multiDisk])), /多卷/)

  // Encrypted flag in central directory
  const encrypted = baseBytes.slice()
  new DataView(encrypted.buffer).setUint16(cdStart + 8, 1, true)
  await assert.rejects(() => readZip(new Blob([encrypted])), /加密/)

  // ZIP64 local offset = 0xffffffff
  const zip64Local = baseBytes.slice()
  new DataView(zip64Local.buffer).setUint32(cdStart + 42, 0xffffffff, true)
  await assert.rejects(() => readZip(new Blob([zip64Local])), /ZIP64/)

  // Invalid UTF-8 bytes in filename
  const badUtf8Name = baseBytes.slice()
  badUtf8Name[cdStart + 46] = 0xff
  badUtf8Name[cdStart + 47] = 0xfe
  await assert.rejects(() => readZip(new Blob([badUtf8Name])), /UTF-8/)

  // Local file header filename mismatch (ZIP smuggling)
  const smuggled = baseBytes.slice()
  smuggled[30] = 'x'.charCodeAt(0) // local filename becomes "xote.md" while CD says "note.md"
  const [smuggledEntry] = await readZip(new Blob([smuggled]))
  await assert.rejects(() => smuggledEntry.read(), /文件头与目录不一致/)

  // Local file header CRC mismatch vs central directory
  const headerCrcMismatch = baseBytes.slice()
  headerCrcMismatch[14] ^= 0x01
  const [crcMismatchEntry] = await readZip(new Blob([headerCrcMismatch]))
  await assert.rejects(() => crcMismatchEntry.read(), /文件头校验不一致/)

  // Store entry with size !== packed
  const badStoreSize = baseBytes.slice()
  new DataView(badStoreSize.buffer).setUint32(cdStart + 24, 999, true)
  await assert.rejects(() => readZip(new Blob([badStoreSize])), /ZIP/)

  // Corrupted deflate stream rejects with friendly decompression error (not raw TypeError)
  const deflated = execFileSync('python3', [
    '-B',
    '-c',
    [
      'import zipfile, sys, io',
      'out = io.BytesIO()',
      'with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:',
      '    z.writestr("note.md", "hello " * 200)',
      'sys.stdout.buffer.write(out.getvalue())',
    ].join('\n'),
  ])
  const corruptDeflate = new Uint8Array(deflated)
  // Corrupt the deflate stream payload right after local header (30 + 7 bytes for "note.md")
  corruptDeflate[37] = 0xff
  corruptDeflate[38] = 0xff
  corruptDeflate[39] = 0xff
  const [badDeflateEntry] = await readZip(new Blob([corruptDeflate]))
  await assert.rejects(() => badDeflateEntry.read(), /解压失败|校验失败/)
})

test('validateImportFile, readUtf8Text, parseImportedNote, parseCSV and validateInkEnvelope enforce strict boundaries', async () => {
  // validateImportFile boundaries
  assert.throws(() => validateImportFile(null, 'zip'), /无效的导入文件/)
  assert.throws(() => validateImportFile(new File([], 'empty.zip'), 'zip'), /为空/)
  assert.throws(() => validateImportFile(new File(['abc'], 'wrong.txt'), 'zip'), /扩展名/)
  assert.throws(() => validateImportFile(new File(['abc'], '../evil.ink'), 'ink'), /非法路径/)
  assert.throws(() => validateImportFile(new File(['abc'], 'pic.ink', { type: 'image/png' }), 'ink'), /媒体文件/)
  assert.throws(() => validateImportFile(new File(['abc'], 'doc.md', { type: 'application/pdf' }), 'md'), /不是有效的文本/)
  assert.throws(() => validateImportFile(new File(['abcdef'], 'big.md'), 'md', { maxBytes: 4 }), /超过当前大小限制/)
  assert.doesNotThrow(() => validateImportFile(new File([], 'empty.md', { type: 'text/markdown' }), 'md'))

  const unreadable = new File(['read me'], 'unavailable.md')
  const failure = new DOMException('File no longer available', 'NotReadableError')
  unreadable.arrayBuffer = async () => { throw failure }
  await assert.rejects(() => readUtf8Text(unreadable), err => err === failure)
  unreadable.arrayBuffer = async () => new ArrayBuffer(1)
  await assert.rejects(() => readUtf8Text(unreadable), /读取不完整/)
  // Bad UTF-8 and binary NUL bytes
  const invalidUtf8 = new Blob([new Uint8Array([0xff, 0xfe, 0x80])])
  await assert.rejects(() => readUtf8Text(invalidUtf8, 'bad.md'), /UTF-8/)
  const nulBlob = new Blob([new Uint8Array([65, 0, 66])])
  await assert.rejects(() => readUtf8Text(nulBlob, 'bin.md'), /二进制控制字符/)
  assert.throws(() => parseImportedNote({ not: 'string' }), /文本/)
  assert.throws(() => parseImportedNote('hi\x00there'), /二进制控制字符/)
  assert.throws(() => parseCSV(123), /文本/)
  assert.throws(() => parseCSV('a,b\n1,\x002'), /二进制控制字符/)

  // Corrupt .ink envelopes
  await assert.rejects(() => validateInkEnvelope(null), /\.ink/)
  await assert.rejects(() => validateInkEnvelope(new Blob(['not inkstone'])), /\.ink/)
  await assert.rejects(() => validateInkEnvelope(makeInkBlob('{corrupt json')), /JSON 已损坏/)
  await assert.rejects(() => validateInkEnvelope(makeInkBlob('null')), /备份格式无效/)
  await assert.rejects(() => validateInkEnvelope(makeInkBlob({ format: 'other-v2', doc: workspace(), media: [] })), /备份格式无效/)

  const doc = makeSimpleDocWithAttachment('assetkey00001')
  const bytes = new Uint8Array([1, 2, 3, 4])
  // Missing attachment in media list
  await assert.rejects(() => validateInkEnvelope(makeInkBlob({ format: 'inkstone-v1', doc, media: [] })), /不完整|损坏/)
  // Trailing extra bytes
  await assert.rejects(
    () =>
      validateInkEnvelope(
        makeInkBlob({ format: 'inkstone-v1', doc, media: [{ key: 'assetkey00001', size: 4 }] }, [bytes, 'extra']),
      ),
    /不完整|损坏/,
  )
  // SHA-256 hash mismatch in .ink backup -> MUST REJECT
  await assert.rejects(
    () =>
      validateInkEnvelope(
        makeInkBlob(
          {
            format: 'inkstone-v1',
            doc,
            media: [{ key: 'assetkey00001', size: 4, name: 'photo.png', mime: 'image/png', sha256: '0'.repeat(64) }],
          },
          [bytes],
        ),
      ),
    /哈希不匹配/,
  )
  // Path traversal attachment filename in .ink backup -> MUST REJECT
  await assert.rejects(
    () =>
      validateInkEnvelope(
        makeInkBlob(
          { format: 'inkstone-v1', doc, media: [{ key: 'assetkey00001', size: 4, name: '../evil.png' }] },
          [bytes],
        ),
      ),
    /文件名无效/,
  )
  // Invalid MIME syntax in .ink backup -> MUST REJECT
  await assert.rejects(
    () =>
      validateInkEnvelope(
        makeInkBlob(
          { format: 'inkstone-v1', doc, media: [{ key: 'assetkey00001', size: 4, mime: 'not a mime' }] },
          [bytes],
        ),
      ),
    /MIME/,
  )
})

// ---------------------------------------------------------------------------
// 4. HTTP / Network / Upload / Export Asset Error Response Handling
// ---------------------------------------------------------------------------

test('parseTransferResponse, extractUploadedAssetId, readExportAsset and classifyTransferError handle non-ok, non-JSON, missing ID and network failures accurately', async () => {
  // Non-ok JSON responses
  await assert.rejects(
    () => parseTransferResponse(new Response(JSON.stringify({ message: 'token expired' }), { status: 401, headers: { 'content-type': 'application/json' } })),
    (err: unknown) => transferFailure(err) && err.kind === 'auth' && err.status === 401 && /token expired/.test(err.message),
  )
  await assert.rejects(
    () => parseTransferResponse(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } })),
    (err: unknown) => transferFailure(err) && err.kind === 'permission' && err.status === 403,
  )
  await assert.rejects(
    () => parseTransferResponse(new Response(JSON.stringify({ detail: 'too big' }), { status: 413, headers: { 'content-type': 'application/json' } })),
    (err: unknown) => transferFailure(err) && err.kind === 'limit' && err.status === 413,
  )
  await assert.rejects(
    () => parseTransferResponse(new Response('', { status: 507 })),
    (err: unknown) => transferFailure(err) && err.kind === 'storage' && err.status === 507,
  )

  // Non-ok HTML error body (non-JSON!) -> never throws SyntaxError, does not leak raw HTML tags
  await assert.rejects(
    () =>
      parseTransferResponse(
        new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    (err: unknown) =>
      transferFailure(err) &&
      err.kind === 'http' &&
      err.status === 502 &&
      err.retryable === true &&
      !err.message.includes('<html>'),
  )

  // 200 OK returning non-JSON HTML login page when JSON expected
  await assert.rejects(
    () =>
      parseTransferResponse(new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }), {
        expectJson: true,
        requireId: true,
      }),
    (err: unknown) => transferFailure(err) && err.kind === 'invalid-response' && /非 JSON/.test(err.message),
  )

  // 200 OK JSON missing asset/id -> invalid-response (never swallowed as empty success)
  await assert.rejects(
    () =>
      parseTransferResponse(new Response(JSON.stringify({ ok: true }), { status: 200 }), {
        expectJson: true,
        requireId: true,
      }),
    (err: unknown) => transferFailure(err) && err.kind === 'invalid-response' && /ID/.test(err.message),
  )

  // extractUploadedAssetId & createValidatedUploadStore
  assert.equal(await extractUploadedAssetId({ asset: 'validasset001' }), 'validasset001')
  assert.equal(await extractUploadedAssetId(new Response(JSON.stringify({ id: 'validasset002' }), { status: 201 })), 'validasset002')
  for (const badResp of [null, undefined, {}, { asset: '' }, { asset: 42 }, { asset: '../traversal' }, new Response('error', { status: 500 })]) {
    await assert.rejects(() => extractUploadedAssetId(badResp))
  }

  const failingStore = createValidatedUploadStore({
    upload: async () => ({ ok: true }), // missing asset!
  })
  await assert.rejects(
    () => failingStore.upload(new File(['abc'], 'a.png')),
    (err: unknown) => transferFailure(err) && err.kind === 'invalid-response',
  )

  const networkStore = createValidatedUploadStore({
    upload: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  await assert.rejects(
    () => networkStore.upload(new File(['abc'], 'a.png')),
    (err: unknown) => transferFailure(err) && err.kind === 'network' && err.retryable === true,
  )

  // readExportAsset rejects invalid ID, null/empty blob, non-ok Response
  await assert.rejects(() => readExportAsset({ blob: async () => new Blob(['x']) }, '../bad'), /附件编号无效/)
  await assert.rejects(
    () => readExportAsset({ blob: async () => null }, 'validasset001'),
    (err: unknown) => transferFailure(err) && err.kind === 'invalid-response',
  )
  await assert.rejects(
    () => readExportAsset({ blob: async () => new Blob([]) }, 'validasset001'),
    (err: unknown) => transferFailure(err) && err.kind === 'invalid-response',
  )
  await assert.rejects(
    () => readExportAsset({ blob: async () => new Response('not found', { status: 404 }) }, 'validasset001'),
    (err: unknown) => transferFailure(err) && err.kind === 'http' && err.status === 404,
  )
  const goodBlob = await readExportAsset({ blob: async () => new Response('hello', { status: 200 }) }, 'validasset001')
  assert.equal(await goodBlob.text(), 'hello')

  // classifyTransferError matrix
  assert.equal(classifyTransferError(new DOMException('cancelled', 'AbortError')).abort, true)
  assert.equal(classifyTransferError(new DOMException('full', 'QuotaExceededError')).kind, 'storage')
  assert.equal(classifyTransferError(new SyntaxError('Unexpected token < in JSON')).kind, 'corrupt-source')
  assert.equal(classifyTransferError(Error('读取或保存失败 (503)')).retryable, true)
  assert.equal(classifyTransferError(Error('登录已过期，请重新登录')).kind, 'auth')
})

// ---------------------------------------------------------------------------
// 5. Missing Attachments, Broken Relations & Graceful Degradation
// ---------------------------------------------------------------------------

test('preflightArchiveSources gracefully degrades corrupted boundless-layout.json and missing/empty/hash-mismatched manifest assets while still rejecting corrupt ZIP or bad text encoding', async () => {
  // 5a. Corrupted JSON boundless-layout.json -> degrades with warning, Markdown still imports!
  const corruptManifestZip = await writeZip([
    { path: 'boundless-layout.json', data: '{not valid json!!!' },
    { path: 'note.md', data: '# 幸存笔记\n\n正文仍在' },
  ])
  const pre1 = await preflightArchiveSources(await readZip(corruptManifestZip))
  assert.equal(pre1.hasManifest, true)
  assert.equal(pre1.invalidManifest, true)
  assert.ok(pre1.warnings.some((w) => w.includes('boundless-layout.json')))
  const plan1 = await prepareMigration(pre1.sources, '恢复导入', parseLines)
  assert.equal(plan1.notes, 1)
  assert.equal(Object.values<TestPage>(plan1.doc.pages).some((p) => p.title === '幸存笔记'), true)

  // 5b. Manifest with missing asset, 0-byte asset, hash-mismatched asset, and valid asset + malformed page layout entry
  const goodBytes = new Uint8Array([10, 20, 30, 40])
  const tamperedBytes = new Uint8Array([99, 98, 97])
  const manifestData = {
    format: 'boundless-layout-v1',
    pages: {
      badpage: 'not-an-object',
      ['a'.repeat(32)]: { icon: '📘', columns: [null, { start: 0, split: 1, end: 2 }], views: 'invalid' },
    },
    assets: {
      'assets/asset0000001-good.png': 'good.png',
      'assets/asset0000002-missing.png': 'missing.png',
      'assets/asset0000003-empty.png': 'empty.png',
      'assets/asset0000004-tampered.png': { name: 'tampered.png', sha256: 'f'.repeat(64) },
    },
    assetHashes: {
      'assets/asset0000001-good.png': sha256(goodBytes),
    },
  }
  const mixedZip = await writeZip([
    { path: 'boundless-layout.json', data: JSON.stringify(manifestData) },
    { path: 'assets/asset0000001-good.png', data: goodBytes },
    { path: 'assets/asset0000003-empty.png', data: new Uint8Array(0) },
    { path: 'assets/asset0000004-tampered.png', data: tamperedBytes },
    {
      path: 'note ' + 'a'.repeat(32) + '.md',
      data: [
        '# 混合附件测试',
        '![有效图](assets/asset0000001-good.png)',
        '![缺失图](assets/asset0000002-missing.png)',
        '![空图](assets/asset0000003-empty.png)',
        '![篡改图](assets/asset0000004-tampered.png)',
      ].join('\n\n'),
    },
  ])
  const pre2 = await preflightArchiveSources(await readZip(mixedZip))
  assert.equal(pre2.invalidManifest, false)
  assert.deepEqual(pre2.missingManifestAssets, ['assets/asset0000002-missing.png'])
  assert.deepEqual(pre2.emptyManifestAssets, ['assets/asset0000003-empty.png'])
  assert.deepEqual(pre2.hashMismatchAssets, ['assets/asset0000004-tampered.png'])
  assert.ok(pre2.warnings.length >= 4)

  // Only the valid asset survives into prepareMigration; tampered/empty/missing assets are never uploaded!
  const plan2 = await prepareMigration(pre2.sources, '混合导入', parseLines)
  assert.equal(plan2.media.length, 1)
  assert.equal(plan2.media[0].media.name, 'good.png')
  assert.equal(plan2.unresolved, 3)

  // 5c. Bad UTF-8 inside a Markdown document in a ZIP MUST still reject during migration read
  const badMdZip = await writeZip([{ path: 'broken.md', data: new Uint8Array([0xff, 0xfe, 0x80]) }])
  const pre3 = await preflightArchiveSources(await readZip(badMdZip))
  await assert.rejects(() => prepareMigration(pre3.sources, '坏编码', parseLines), /UTF-8/)
})

test('malformed optional view lists are skipped without losing valid CSV records, sorts or filters', async () => {
  const id = 'b'.repeat(32)
  const layout = { format: 'inkstone-layout-v1', pages: { [id]: { views: [
    { type: 'table', name: 'Legacy', displayProperties: 'Name', sorts: {}, advancedFilter: { filters: {} } },
    { type: 'table', name: 'Mixed', displayProperties: ['Name', null, 'Type'],
      sorts: [null, { property: 'Name', direction: 'descending' }],
      advancedFilter: { filters: [null, { property: 'Type', operator: 'enum_is', value: { value: 'Book' } }] } },
  ] } } }
  const archive = await writeZip([
    { path: 'Tasks ' + id + '.csv', data: 'Name,Type\nRead,Book' },
    { path: 'inkstone-layout.json', data: JSON.stringify(layout) },
  ])
  const preflight = await preflightArchiveSources(await readZip(archive))
  assert.ok(preflight.warnings.length)
  const plan = await prepareMigration(preflight.sources, 'Import', parseLines)
  const table = plan.doc.pages[plan.root.blocks[0].page].blocks[0]
  const db = plan.doc.dbs[table.db]
  assert.equal(plan.doc.pages[db.order[0]].title, 'Read')
  const [legacy, mixed] = table.views
  assert.deepEqual([legacy.columnOrder, legacy.sorts, legacy.filters], [[], [], []])
  assert.deepEqual(mixed.columnOrder, db.columns.map(c => c.id))
  assert.deepEqual(mixed.sorts, [{ col: 'title', desc: true }])
  assert.deepEqual(mixed.filters, [{ col: db.columns[1].id, op: 'eq', value: 'Book' }])
})

test('sanitizeImportedDoc cleans dangling relations, invalid relation/file shapes, missing attachments & broken refs without leaving dirty data', () => {
  const doc = workspace()
  const host = newPage('数据库宿主', null, { id: 'p_host' })
  const notePage = newPage('普通页面', 'p_nonexistent_parent', { id: 'p_note' })
  doc.pages[host.id] = host
  doc.pages[notePage.id] = notePage
  doc.home = 'p_missing_home'
  doc.favorites = ['p_note', 'p_missing_fav', 'p_note']

  const titleCol = col('title', '名称')
  const brokenRelCol = col('relation', '断链关联', 200, { target: 'db_missing', mirror: 'm_old', reverse: 'r_old' })
  const selfRelCol = col('relation', '自关联', 200, { target: '' })
  const brokenRollupCol = col('rollup', '坏汇总', 150, { relation: 'col_missing' })
  const fileCol = col('file', '附件列')

  const dbBlock = createDB(doc, host, '主表', [titleCol, brokenRelCol, selfRelCol, brokenRollupCol, fileCol])
  const db = doc.dbs[dbBlock.db]
  selfRelCol.target = db.id
  dbBlock.views[0].filters = [
    { col: selfRelCol.id, op: 'contains', value: ['r_good', 'r_dead'] },
    { col: selfRelCol.id, op: 'contains', value: 'r_dead_only' },
  ]
  host.blocks = [
    dbBlock,
    block('page', '', { id: 'b_bad_page', page: 'p_gone' }),
    block('database', '', { id: 'b_bad_db', db: 'db_gone', views: [{ id: 'v1', name: 'T', layout: 'table', filters: [], sorts: [], hidden: [] }] }),
  ]

  const rGood = row(doc, db, '有效行', {}, { id: 'r_good' })
  const rDirty = row(doc, db, '脏数据行', {}, { id: 'r_dirty' })
  db.order.push('r_ghost')
  db.default = 'tpl_missing'

  // Illegal relation shapes + dangling IDs + bad file column entries
  rGood.props[selfRelCol.id] = 'not-an-array'
  rDirty.props[selfRelCol.id] = ['r_good', 'r_ghost', 42, 'p_note', 'r_good']
  rDirty.props[fileCol.id] = [
    { asset: 'assetpresent1', name: 'ok.pdf', mime: 'application/pdf', size: 100 },
    { asset: 'assetmissing1', name: 'gone.pdf', mime: 'application/pdf', size: 50 },
    { url: 'javascript:alert(1)', name: 'xss.html' },
    null,
    'corrupt-string',
  ]
  rGood.props[fileCol.id] = 'not-an-array-either'

  // Missing attachment block + broken cover vs valid preset cover
  notePage.cover = { asset: 'assetmissing2', name: 'missing-cover.jpg' }
  host.cover = { preset: 2 }
  notePage.blocks = [
    block('image', '', { id: 'b_miss_img', caption: '架构图', media: { asset: 'assetmissing3', name: 'arch.png' } }),
    block('image', '', { id: 'b_ok_img', caption: '正常图', media: { asset: 'assetpresent1', name: 'ok.png', mime: 'image/png', size: 12 } }),
    block('file', '', { id: 'b_null_media', media: null }),
  ]

  const report = sanitizeImportedDoc(doc, {
    mode: 'backup',
    availableAssets: new Set(['assetpresent1']),
  })
  const clean = report.doc
  validateDoc(clean)

  // Warnings reported cleanly
  assert.ok(report.warnings.length >= 4)
  assert.ok(report.stats.brokenRelations >= 2)
  assert.ok(report.stats.invalidRelationValues >= 2)
  assert.ok(report.stats.invalidFileEntries >= 4)
  assert.ok(report.stats.missingAttachments >= 4)
  assert.equal(report.stats.invalidCovers, 1)

  // Check exact cleaned state
  const cleanDb = clean.dbs[db.id]
  assert.deepEqual(cleanDb.order, ['r_good', 'r_dirty'])
  assert.equal('default' in cleanDb, false)
  const cleanBrokenRel = cleanDb.columns.find((c) => c.id === brokenRelCol.id)!
  assert.equal('target' in cleanBrokenRel, false)
  assert.equal('mirror' in cleanBrokenRel, false)
  assert.equal('reverse' in cleanBrokenRel, false)
  const cleanRollup = cleanDb.columns.find((c) => c.id === brokenRollupCol.id)!
  assert.equal('relation' in cleanRollup, false)

  // Relation props cleaned
  assert.deepEqual(clean.pages.r_good.props[selfRelCol.id], [])
  assert.deepEqual(clean.pages.r_dirty.props[selfRelCol.id], ['r_good'])

  // File column cleaned (only valid present asset survives)
  assert.deepEqual(clean.pages.r_good.props[fileCol.id], [])
  assert.equal(clean.pages.r_dirty.props[fileCol.id].length, 1)
  assert.equal(clean.pages.r_dirty.props[fileCol.id][0].asset, 'assetpresent1')

  // Host blocks & view filters cleaned
  assert.equal(clean.pages.p_host.blocks.length, 1)
  assert.deepEqual(clean.pages.p_host.blocks[0].views![0].filters, [
    { col: selfRelCol.id, op: 'contains', value: ['r_good'] },
  ])
  assert.deepEqual(clean.pages.p_host.cover, { preset: 2 })

  // Note page broken cover removed, missing media blocks degraded to text placeholders, valid media kept
  assert.equal('cover' in clean.pages.p_note, false)
  assert.equal(clean.pages.p_note.parent, null)
  assert.equal(clean.pages.p_note.blocks[0].type, 'text')
  assert.match(clean.pages.p_note.blocks[0].html || '', /缺失附件.*架构图/)
  assert.equal(clean.pages.p_note.blocks[1].type, 'image')
  assert.equal(clean.pages.p_note.blocks[1].media?.asset, 'assetpresent1')
  assert.equal(clean.pages.p_note.blocks[2].type, 'text')
  assert.match(clean.pages.p_note.blocks[2].html || '', /缺失附件/)

  // Home and favorites repaired
  assert.ok(clean.home && clean.pages[clean.home])
  assert.deepEqual(clean.favorites, ['p_note'])

  // Contrast: in backup mode, missing db.page or missing p.db MUST hard-reject!
  const orphanDbDoc = workspace()
  orphanDbDoc.dbs.d1 = { id: 'd1', page: 'p_missing', title: 'Orphan', columns: [col('title', 'Name')], order: [], seq: 0, templates: [] }
  assert.throws(() => sanitizeImportedDoc(orphanDbDoc, { mode: 'backup' }), /缺少数据库所在页面/)

  const orphanRowDoc = workspace()
  orphanRowDoc.pages.r1 = newPage('Orphan Row', null, { id: 'r1', db: 'db_missing' })
  assert.throws(() => sanitizeImportedDoc(orphanRowDoc, { mode: 'backup' }), /缺少记录所属的数据库/)
})

// ---------------------------------------------------------------------------
// 6. End-to-End Transfer Flow: Cancel & Failure Never Write or Upload
// ---------------------------------------------------------------------------

test('end-to-end importBackup preview cancel and corrupt drop leave S.doc untouched with zero uploads', async () => {
  // Minimal DOM mock sufficient for ui.modal / ui.toast / transfer.importBackup
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevNode = globalThis.Node
  const prevElem = globalThis.Element
  const prevHtmlElem = globalThis.HTMLElement
  const prevHtmlInput = globalThis.HTMLInputElement
  const prevS = { doc: S.doc, store: S.store, team: S.team, status: S.status, rev: S.rev, editSerial: S.editSerial, uploads: S.uploads }

  class FakeNode {
    children: FakeNode[] = []
    parentElement: FakeElement | null = null
    _text = ''
    isConnected = true
    get textContent(): string {
      return this._text + this.children.map((c) => c.textContent).join('')
    }
    set textContent(v: string) {
      this._text = String(v ?? '')
      this.children = []
    }
  }
  class FakeElement extends FakeNode {
    tagName: string
    className = ''
    attrs = new Map<string, string>()
    dataset: Record<string, string> = {}
    style: Record<string, unknown> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void } = {
      setProperty() {},
      removeProperty() {},
    }
    listeners = new Map<string, ((e?: unknown) => void)[]>()
    disabled = false
    hidden = false
    inert = false
    value = ''
    classList = {
      add: (...cls: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean))
        for (const c of cls) set.add(c)
        this.className = [...set].join(' ')
      },
      remove: (...cls: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean))
        for (const c of cls) set.delete(c)
        this.className = [...set].join(' ')
      },
      contains: (c: string) => this.className.split(/\s+/).includes(c),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined ? !this.classList.contains(c) : force) this.classList.add(c)
        else this.classList.remove(c)
      },
    }
    constructor(tag: string) {
      super()
      this.tagName = tag.toUpperCase()
    }
    append(...nodes: unknown[]) {
      for (const n of nodes) {
        if (n instanceof FakeNode) {
          n.parentElement = this
          this.children.push(n)
        } else if (n !== null && n !== undefined) {
          const t = new FakeNode()
          t._text = String(n)
          this.children.push(t)
        }
      }
    }
    replaceChildren(...nodes: unknown[]) {
      this._text = ''
      this.children = []
      this.append(...nodes)
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this)
        this.parentElement = null
      }
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v))
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null
    }
    removeAttribute(k: string) {
      this.attrs.delete(k)
    }
    hasAttribute(k: string) {
      return this.attrs.has(k)
    }
    addEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type) || []
      list.push(fn)
      this.listeners.set(type, list)
    }
    removeEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type) || []
      this.listeners.set(type, list.filter((x) => x !== fn))
    }
    click() {
      for (const fn of this.listeners.get('click') || []) fn({ stopPropagation() {}, preventDefault() {} })
    }
    focus() {}
    contains(other: unknown): boolean {
      if (other === this) return true
      for (const child of this.children) {
        if (child === other) return true
        if (child instanceof FakeElement && child.contains(other)) return true
      }
      return false
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
    }
    getClientRects() {
      return []
    }
    set innerHTML(v: string) {
      this.textContent = v
    }
    get innerHTML() {
      return this.textContent
    }
    get content() {
      return { childNodes: this.children }
    }
    get childNodes() {
      return this.children
    }
    closest() {
      return null
    }
    matches() {
      return false
    }
    get firstChild() {
      return this.children[0] || null
    }
    get firstElementChild() {
      return this.children.find((x) => x instanceof FakeElement) || null
    }
    querySelector(sel: string): FakeElement | null {
      const all = this.querySelectorAll(sel)
      return all[0] || null
    }
    querySelectorAll(sel: string): FakeElement[] {
      const out: FakeElement[] = []
      const parts = sel.split(',').map((s) => s.trim())
      const matchOne = (el: FakeElement, s: string): boolean => {
        if (s === '.modal') return el.classList.contains('modal')
        if (s === 'button') return el.tagName === 'BUTTON'
        if (s === 'input' || s === 'textarea') return el.tagName === s.toUpperCase()
        if (s.startsWith('.')) return el.classList.contains(s.slice(1))
        return false
      }
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (child instanceof FakeElement) {
            if (parts.some((p) => matchOne(child, p))) out.push(child)
            walk(child)
          }
        }
      }
      walk(this)
      return out
    }
  }

  const dialogRoot = new FakeElement('div')
  const toastRoot = new FakeElement('div')
  const popRoot = new FakeElement('div')
  const tooltipRoot = new FakeElement('div')
  const body = new FakeElement('body')
  body.append(dialogRoot, toastRoot, popRoot, tooltipRoot)

  const fakeDocument = {
    body,
    documentElement: new FakeElement('html'),
    activeElement: body,
    hidden: false,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (t: string) => {
      const n = new FakeNode()
      n.textContent = t
      return n
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    querySelector: (sel: string) => {
      if (sel === '#dialog') return dialogRoot
      if (sel === '#dialog .modal') return dialogRoot.querySelector('.modal')
      if (sel === '#toast') return toastRoot
      if (sel === '#pop') return popRoot
      if (sel === '#tooltip') return tooltipRoot
      return null
    },
    querySelectorAll: () => [],
  }
  fakeDocument.documentElement.setAttribute('data-still', '')
  const fakeMatchMedia = () => ({ matches: false, addEventListener() {} })
  const fakeWindow = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: fakeMatchMedia,
  }
  const prevMatchMedia = globalThis.matchMedia
  const prevGetComputedStyle = globalThis.getComputedStyle
  const prevMutationObserver = globalThis.MutationObserver
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  try {
    ;(globalThis as unknown as Record<string, unknown>).Node = FakeNode
    ;(globalThis as unknown as Record<string, unknown>).Element = FakeElement
    ;(globalThis as unknown as Record<string, unknown>).HTMLElement = FakeElement
    ;(globalThis as unknown as Record<string, unknown>).HTMLInputElement = FakeElement
    ;(globalThis as unknown as Record<string, unknown>).document = fakeDocument
    ;(globalThis as unknown as Record<string, unknown>).window = fakeWindow
    ;(globalThis as unknown as Record<string, unknown>).matchMedia = fakeMatchMedia
    ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = () => ({
      borderRadius: '0px',
      opacity: '1',
      transform: 'none',
      backgroundColor: '',
    })
    ;(globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMutationObserver

    setupTransfer()
    const origDoc = workspace()
    const p0 = newPage('现有笔记', null, { id: 'p_existing' })
    origDoc.home = p0.id
    origDoc.pages[p0.id] = p0
    const origSnapshot = JSON.stringify(origDoc)

    let uploadCalls = 0
    let commitCalls = 0
    const store = new NotebookStore()
    store.config = { maxDocument: 1024 * 1024, maxFile: 1024 * 1024 }
    store.upload = async () => {
      uploadCalls++
      return { asset: 'uploaded00001' }
    }
    store.commit = async () => {
      commitCalls++
      return { rev: 2 }
    }
    store.revision = async () => 1

    S.doc = origDoc
    S.store = store
    S.team = null
    S.status = 'saved'
    S.rev = 1
    S.editSerial = 0
    S.uploads = 0

    // 1) Drop a valid .ink backup -> preview modal opens -> user clicks Cancel -> ZERO writes & ZERO uploads!
    const backupDoc = makeSimpleDocWithAttachment('assetkey00001')
    const rawBytes = new Uint8Array([7, 8, 9, 10])
    const backupFile = new File(
      [makeInkBlob({ format: 'inkstone-v1', doc: backupDoc, media: [{ key: 'assetkey00001', size: 4, name: 'photo.png', mime: 'image/png' }] }, [rawBytes])],
      'backup.ink',
      { type: 'application/octet-stream' },
    )
    await S.importDrop([backupFile])
    const modalEl = dialogRoot.querySelector('.modal')
    assert.ok(modalEl, 'preview modal should open before writing')
    assert.equal(uploadCalls, 0)
    assert.equal(commitCalls, 0)
    assert.equal(JSON.stringify(S.doc), origSnapshot)

    // Click the Cancel button in the preview modal
    const cancelBtn = modalEl.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === '取消')
    assert.ok(cancelBtn, 'cancel button should exist')
    cancelBtn.click()
    assert.equal(uploadCalls, 0)
    assert.equal(commitCalls, 0)
    assert.equal(JSON.stringify(S.doc), origSnapshot)

    // 2) Drop a corrupted .ink backup -> rejected with toast, ZERO writes & ZERO uploads!
    const badInk = new File([makeInkBlob('{corrupt')], 'bad.ink')
    await S.importDrop([badInk])
    assert.equal(uploadCalls, 0)
    assert.equal(commitCalls, 0)
    assert.equal(JSON.stringify(S.doc), origSnapshot)
    assert.match(toastRoot.textContent, /JSON 已损坏/)

    // A valid envelope with an unreadable local page must not even offer Replace.
    const broken = makeSimpleDocWithAttachment('assetkey00001')
    broken.pages.p_home.props = []
    const malformedPage = new File([makeInkBlob({
      format: 'inkstone-v1', doc: broken, media: [{ key: 'assetkey00001', size: 4 }],
    }, [rawBytes])], 'broken.ink')
    await S.importDrop([malformedPage])
    assert.equal(dialogRoot.querySelector('.modal'), null)
    assert.equal(uploadCalls, 0)
    assert.equal(commitCalls, 0)
    assert.equal(JSON.stringify(S.doc), origSnapshot)

    // 3) Drop a bad UTF-8 .md file -> rejected cleanly, ZERO writes!
    const badMd = new File([new Uint8Array([0xff, 0xfe, 0x80])], 'corrupt.md', { type: 'text/markdown' })
    await S.importDrop([badMd])
    assert.equal(uploadCalls, 0)
    assert.equal(commitCalls, 0)
    assert.equal(JSON.stringify(S.doc), origSnapshot)
    assert.match(toastRoot.textContent, /UTF-8/)

    // 4) Drop a ZIP whose upload returns invalid response (missing asset ID) -> confirm -> upload fails, S.doc stays untouched!
    const zipWithMedia = await writeZip([
      { path: 'boundless-layout.json', data: '{corrupt-manifest' },
      { path: 'doc.md', data: '# 导入页\n\n![图](pic.png)' },
      { path: 'pic.png', data: new Uint8Array([1, 2, 3, 4]) },
    ])
    store.upload = async () => {
      uploadCalls++
      return { ok: true } as unknown as { asset: string }
    }
    const zipFile = new File([zipWithMedia], 'export.zip', { type: 'application/zip' })
    await S.importDrop([zipFile])
    const zipModal = dialogRoot.querySelector('.modal')
    assert.ok(zipModal, 'ZIP preview modal should open even when boundless-layout.json is corrupted')
    assert.match(zipModal.textContent, /boundless-layout\.json/, 'preview dialog should show manifest degradation warning')
    assert.equal(uploadCalls, 0, 'preview must not pre-upload attachments')
    assert.equal(JSON.stringify(S.doc), origSnapshot)

    const buttons = zipModal.querySelectorAll('button')
    const confirmBtn = buttons.find((b) => b.getAttribute('aria-label') === '导入')
    assert.ok(confirmBtn, 'import confirm button should exist')
    confirmBtn.click()
    // Wait for async save() microtasks to settle
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(uploadCalls, 1)
    assert.equal(commitCalls, 0, 'failed upload must not commit document')
    assert.equal(JSON.stringify(S.doc), origSnapshot, 'failed upload must leave S.doc untouched')
    assert.match(toastRoot.textContent, /缺少合法的附件 ID/)

    // 5) Retry the same ZIP (with degraded manifest) when upload returns valid asset ID -> commits cleanly!
    store.upload = async () => {
      uploadCalls++
      return { asset: 'uploadedok0001' }
    }
    store.draft = async () => {}
    S.navigate = () => {}
    await S.importDrop([zipFile])
    const zipModal2 = dialogRoot.querySelector('.modal')
    assert.ok(zipModal2)
    const confirmBtn2 = zipModal2.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === '导入')
    assert.ok(confirmBtn2)
    confirmBtn2.click()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(uploadCalls, 2)
    assert.equal(commitCalls, 1)
    const importedPage = Object.values<TestPage>(S.doc.pages).find((p) => p.title === '导入页')
    assert.ok(importedPage, 'valid notes should be imported after degraded manifest')
    const imgBlock = importedPage.blocks.find((b) => b.type === 'image')
    assert.equal(imgBlock?.media?.asset, 'uploadedok0001')

    // 6) Dropping a mixed set of notes keeps .txt line breaks separate from Markdown paragraphs.
    const lines = 'one\ntwo\n\nthree'
    await S.importDrop([new File([lines], 'Paragraphs.md'), new File([lines], 'Lines.txt'), new File([], 'Empty.md')])
    const notes = Object.values<TestPage>(S.doc.pages)
    assert.deepEqual(notes.find(p => p.title === 'Paragraphs')!.blocks.map(b => b.html), ['one<br>two', 'three'])
    assert.deepEqual(notes.find(p => p.title === 'Lines')!.blocks.map(b => b.html), lines.split('\n'))
    assert.deepEqual(notes.find(p => p.title === 'Empty')!.blocks.map(b => b.html), [''])
    assert.equal(uploadCalls, 2)
    assert.equal(commitCalls, 2)
  } finally {
    for (const b of toastRoot.querySelectorAll('button')) b.click()
    ;(globalThis as unknown as Record<string, unknown>).document = prevDoc
    ;(globalThis as unknown as Record<string, unknown>).window = prevWin
    ;(globalThis as unknown as Record<string, unknown>).matchMedia = prevMatchMedia
    ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = prevGetComputedStyle
    ;(globalThis as unknown as Record<string, unknown>).Node = prevNode
    ;(globalThis as unknown as Record<string, unknown>).Element = prevElem
    ;(globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlElem
    ;(globalThis as unknown as Record<string, unknown>).HTMLInputElement = prevHtmlInput
    ;(globalThis as unknown as Record<string, unknown>).MutationObserver = prevMutationObserver
    Object.assign(S, prevS)
  }
})

// ---------------------------------------------------------------------------
// 7. Standalone Build & Existing Team Client Source Contract Compatibility
// ---------------------------------------------------------------------------

test('real .ink round-trip rejects unreadable records before upload and fills missing v1 timestamps and sequence only on success', async () => {
  const doc = makeSimpleDocWithAttachment('att-01')
  const host = doc.pages.p_home
  const table = createDB(doc, host, 'Tasks', [col('title'), col('status')])
  host.blocks.push(table)
  const db = doc.dbs[table.db]
  const record = row(doc, db, 'Task')
  record.num = 45
  const store = new NotebookStore()
  store.config = {}
  store.blob = async () => new Blob(['data'])
  let uploads = 0
  store.upload = async () => ({ asset: 'uploaded000' + ++uploads })

  const badCopies = [
    { ...host, props: [] }, { ...host, props: 'lost' }, { ...host, created: 'yesterday' },
    { ...host, blocks: [...host.blocks, host.blocks[0]] },
    { ...host, blocks: [{ ...host.blocks[0], html: {} }, ...host.blocks.slice(1)] },
  ]
  for (const page of badCopies) {
    const archive = await store.backup({ ...doc, pages: { ...doc.pages, [host.id]: page } })
    await assert.rejects(store.importBackup(archive), { kind: 'corrupt-source' })
  }
  for (const columns of [db.columns.concat(db.columns[1]), [db.columns[0], { ...db.columns[1], options: [null] }]]) {
    const archive = await store.backup({ ...doc, dbs: { [db.id]: { ...db, columns } } })
    await assert.rejects(store.importBackup(archive), { kind: 'corrupt-source' })
  }
  assert.equal(uploads, 0)

  delete host.created
  delete record.created
  delete record.updated
  delete db.seq
  const plan = await store.prepareBackup(await store.backup(doc))
  assert.deepEqual(plan.doc, doc)
  const restored = await store.saveBackup(plan)
  assert.equal(uploads, 1)
  assert.equal(restored.pages.p_home.created, host.updated)
  assert.equal(restored.pages[record.id].updated, 0)
  assert.equal(row(restored, restored.dbs[db.id], 'Next').num, 46)
  assert.equal(restored.pages.p_home.blocks[1].media.asset, 'uploaded0001')
})

test('HTML, Markdown, and ZIP exports omit non-HTTP/HTTPS media and bookmark URLs', () => {
  const doc = workspace()
  const p = newPage('导出链接校验', null, { id: 'p_url_export' })
  p.blocks = [
    block('bookmark', '', { id: 'b_bm_bad', name: '无效书签', url: 'javascript:alert(1)' }),
    block('bookmark', '', { id: 'b_bm_ok', name: '有效书签', url: 'https://example.com/docs' }),
    block('file', '', { id: 'b_file_bad', caption: '附件A', media: { name: 'a.pdf', url: 'javascript:alert(2)' } }),
    block('file', '', { id: 'b_file_ok', caption: '附件B', media: { name: 'b.pdf', url: 'https://example.com/b.pdf' } }),
    block('image', '', { id: 'b_img_bad', caption: '图A', media: { name: 'a.png', url: 'data:text/html,<b>x</b>' } }),
    block('image', '', { id: 'b_img_ok', caption: '图B', media: { name: 'b.png', url: 'https://example.com/b.png' } }),
    block('video', '', { id: 'b_vid_bad', caption: '视频A', media: { name: 'a.mp4', url: 'vbscript:msgbox(1)' } }),
  ]
  doc.home = p.id
  doc.pages[p.id] = p

  const prevDoc = S.doc
  S.doc = doc
  try {
    const html = toHTML(p)
    assert.ok(!/javascript:|vbscript:|data:text\/html/i.test(html), 'HTML export must not emit disallowed URL protocols')
    assert.ok(html.includes('href="https://example.com/docs"'))
    assert.ok(html.includes('href="https://example.com/b.pdf"'))
    assert.ok(html.includes('src="https://example.com/b.png"'))
    assert.ok(html.includes('📎 附件A'))
    assert.ok(!html.includes('alt="图A"'))

    const markdown = toMarkdown(p, { doc })
    assert.ok(!/javascript:|vbscript:|data:text\/html/i.test(markdown), 'Markdown export must not emit disallowed URL protocols')
    assert.ok(markdown.includes('[有效书签](https://example.com/docs)'))
    assert.ok(markdown.includes('[附件B](https://example.com/b.pdf)'))
    assert.ok(markdown.includes('![图B](https://example.com/b.png)'))
    assert.ok(markdown.includes('无效书签'))

    const archive = exportEntries(doc, pages(doc), (page, opts) => toMarkdown(page, opts))
    const note = archive.find((e) => e.path.endsWith('.md'))
    assert.ok(note && typeof note.data === 'string')
    assert.ok(!/javascript:|vbscript:|data:text\/html/i.test(note.data), 'Readable archive export must not emit disallowed URL protocols')
    assert.ok(note.data.includes('https://example.com/b.pdf'))
  } finally {
    S.doc = prevDoc
  }
})

test('ZIP migration leaves code alone and resolves formatted page mentions in prose and cells', async () => {
  const link = '[目标页](目标页.md)'
  const bold = '[**目标页**](目标页.md)'
  const example = codeSpan(link)
  const packed = await writeZip([
    {path: '目标页.md', data: '# 目标页\n\n正文'},
    {path: '主页面.md', data: '# 主页面\n\n示例 ' + example + '，见 ' + bold + '\n\n' + bold +
      '\n\n| ' + example + ' | ' + bold + ' |\n| --- | --- |'},
  ])
  const {doc} = await prepareMigration(await readZip(packed),'导出包',source => [
    source.startsWith('|')
      ? block('table','',{widths:[160,160],cells:[markdownCells(source.split('\n')[0]).map(inlineMarkup)]})
      : block('text','',{html:inlineMarkup(source)}),
  ])
  const notes = Object.values((doc as NotebookDoc).pages)
  const target = notes.find(p => p.title === '目标页')!
  const main = notes.find(p => p.title === '主页面')!
  const anchor = '<a href="#/' + target.id + '" class="mention" data-ref="' + target.id + '"><strong>目标页</strong></a>'
  assert.equal(main.blocks[0].html, '示例 <code>' + link + '</code>，见 ' + anchor)
  assert.equal(main.blocks[1].html, anchor)
  assert.deepEqual(main.blocks[2].cells, [['<code>' + link + '</code>', anchor]])
})

test('standalone HTML merges toggle and color classes in either open state', () => {
  const doc = workspace(), p = newPage('Toggles')
  p.blocks = [false, true].map(closed => block('toggle','',{closed,color:'red',bg:true}))
  doc.pages[p.id] = p
  doc.home = p.id
  const previous = S.doc
  S.doc = doc
  try {
    const tags = toHTML(p).match(/<details\b[^>]*>/g)
    assert.deepEqual(tags, ['<details class="color-red bg-mark toggle" open>', '<details class="color-red bg-mark toggle">'])
  } finally {
    S.doc = previous
  }
})
