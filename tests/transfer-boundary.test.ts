import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readZip, writeZip, directoryFiles } from '../public/archive.js'
import { TransferError } from '../public/backup.js'
import { preflightArchiveSources, sanitizeImportedDoc } from '../public/transfer-checks.js'
import { setupTransfer } from '../public/transfer.js'
import { prepareMigration, saveMigration, exportEntries, resolveLink } from '../public/migration.js'
import { workspace, newPage, block, display, delimited, pages, validateDoc } from '../public/model.js'
import { NotebookStore } from '../public/storage.js'
import { S } from '../public/state.js'

const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const parseLines = (text: string) => text.split('\n').map((line) => block('text', line))

function makeDirFile(content: BlobPart, name: string, relPath: string, type = ''): File {
  const f = new File([content], name, type ? { type } : undefined)
  Object.defineProperty(f, 'webkitRelativePath', { value: relPath })
  return f
}

function makePythonZip(entries: { name: string; data: string | number[]; compress?: boolean }[]): Uint8Array<ArrayBuffer> {
  const script = [
    'import io, json, sys, warnings, zipfile',
    'warnings.simplefilter("ignore")',
    'items = json.loads(sys.stdin.read())',
    'out = io.BytesIO()',
    'with zipfile.ZipFile(out, "w") as z:',
    '    for it in items:',
    '        comp = zipfile.ZIP_DEFLATED if it.get("compress", True) else zipfile.ZIP_STORED',
    '        payload = bytes(it["data"]) if isinstance(it["data"], list) else it["data"].encode("utf-8")',
    '        z.writestr(it["name"], payload, compress_type=comp)',
    'sys.stdout.buffer.write(out.getvalue())',
  ].join('\n')
  return new Uint8Array(execFileSync('python3', ['-B', '-c', script], { input: JSON.stringify(entries) }))
}

// ---------------------------------------------------------------------------
// 1. 重点复查 #1: 损坏/缺失/越界/被清单剔除/编码绝对路径引用绝不错绑到另一同名文件
// ---------------------------------------------------------------------------

test('Boundary #1a: missing, wrong-dir, and manifest-excluded links never basename-fallback to another same-name file', async () => {
  const bytesGood = new Uint8Array([11, 22, 33, 44])
  const bytesDecoyB = new Uint8Array([99, 88, 77, 66])
  const bytesDecoyRoot = new Uint8Array([55, 44, 33, 22])
  const bytesTampered = new Uint8Array([1, 2, 3])
  const bytesPdfDecoy = new Uint8Array([37, 80, 68, 70, 45, 49])

  const manifest = {
    format: 'boundless-layout-v1',
    pages: {
      ['a'.repeat(32)]: { cover: './missing-cover/图.png' },
    },
    assets: {
      'assets/asset0000001-图.png': { name: '图.png', sha256: '0'.repeat(64) }, // tampered!
      'assets/asset0000002-空图.png': '空图.png', // 0-byte empty!
      'assets/asset0000003-图.png': '图.png', // valid file with SAME display name!
    },
    assetHashes: {
      'assets/asset0000003-图.png': sha256(bytesGood),
    },
  }

  const zip = await writeZip([
    { path: 'boundless-layout.json', data: JSON.stringify(manifest) },
    { path: 'assets/asset0000001-图.png', data: bytesTampered },
    { path: 'assets/asset0000002-空图.png', data: new Uint8Array(0) },
    { path: 'assets/asset0000003-图.png', data: bytesGood },
    // Same-name decoys in multiple locations:
    { path: 'assets/图.png', data: bytesDecoyRoot },
    { path: '目录A/图.png', data: bytesDecoyRoot },
    { path: '目录B/图.png', data: bytesDecoyB },
    { path: '目录B/assets/图.png', data: bytesDecoyB },
    { path: '目录B/报告.pdf', data: bytesPdfDecoy },
    { path: '目录B/说明.md', data: '# 目录B说明\n\n无关正文' },
    {
      path: '目录A/笔记 ' + 'a'.repeat(32) + '.md',
      data: [
        '# 目录A笔记',
        '![缺失相对](./assets/图.png)',
        '[缺失子目录](missing/报告.pdf)',
        '![错误父路径](../wrong/图.png)',
        '![清单哈希损坏](../assets/asset0000001-图.png)',
        '![清单空文件](../assets/asset0000002-空图.png)',
        '行内损坏页面引用 [坏说明](../missing/说明.md) 保持原文',
        '![唯一合法引用](../assets/asset0000003-图.png)',
      ].join('\n\n'),
    },
    // CSV with missing local attachment while another dir has same filename
    { path: '目录A/表格.csv', data: '名称,附件\n记录一,图_仅在B.png' },
    { path: '目录B/图_仅在B.png', data: bytesDecoyB },
  ])

  const pre = await preflightArchiveSources(await readZip(zip))
  assert.deepEqual(pre.hashMismatchAssets, ['assets/asset0000001-图.png'])
  assert.deepEqual(pre.emptyManifestAssets, ['assets/asset0000002-空图.png'])

  const plan = await prepareMigration(pre.sources, '防错绑测试', parseLines)
  const san = sanitizeImportedDoc(plan.doc, {
    mode: 'migration',
    pendingMedia: new Set<object>(plan.media.map((m) => m.media)),
    inPlace: true,
  })
  validateDoc(san.doc)

  // ONLY the single valid referenced attachment may enter plan.media
  assert.equal(plan.media.length, 1)
  assert.equal(plan.media[0].src.path, 'assets/asset0000003-图.png')
  assert.deepEqual(new Uint8Array(await (await plan.media[0].src.read()).arrayBuffer()), bytesGood)
  // All 5 broken standalone links must remain unresolved (never mis-bound to decoys)
  assert.equal(plan.unresolved, 5)

  const pageA = Object.values<any>(san.doc.pages).find((p) => p.title === '目录A笔记')
  assert.ok(pageA)
  assert.equal(pageA.cover, undefined, 'missing cover must not bind to same-name decoy')
  const imgBlocks = pageA.blocks.filter((b: any) => b.type === 'image')
  assert.equal(imgBlocks.length, 1)
  assert.equal(imgBlocks[0].media, plan.media[0].media)
  const mentionBlock = pageA.blocks.find((b: any) => String(b.html || '').includes('行内损坏页面引用'))
  assert.ok(mentionBlock)
  assert.ok(!String(mentionBlock.html).includes('data-ref='), 'broken inline page link must not bind to 目录B/说明.md')

  // CSV column must degrade to text instead of binding to 目录B/图_仅在B.png
  const csvDb = Object.values<any>(san.doc.dbs)[0]
  assert.equal(csvDb.columns[1].type, 'text')
})

test('Boundary #1b: encoded absolute/scheme links never mis-bind to current-dir same-name file', async () => {
  assert.equal(resolveLink('目录A/笔记.md', '/图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', '\\图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', '%2f图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', '%5c图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', '%2fassets%2f图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', 'file%3a%2f%2f%2f图.png'), '')
  assert.equal(resolveLink('目录A/笔记.md', 'https%3a%2f%2fexample.com%2f图.png'), '')

  const zip = await writeZip([
    { path: '目录A/图.png', data: new Uint8Array([9, 9, 9]) },
    { path: '目录A/笔记.md', data: '# 编码绝对路径\n\n![绝对斜杠](%2f图.png)\n\n![绝对反斜杠](%5c图.png)' },
  ])
  const plan = await prepareMigration((await preflightArchiveSources(await readZip(zip))).sources, '绝对路径测试', parseLines)
  assert.equal(plan.media.length, 0, 'encoded absolute paths must not bind to 目录A/图.png')
  assert.equal(plan.unresolved, 2)
})

test('Boundary #1c: cross-platform assetHashes keys (Windows backslash + NFD vs NFC slash) still enforce SHA-256 exclusion', async () => {
  const nfdKey = 'assets\\asset0000004-cafe\u0301.png'
  const nfcKey = 'assets/asset0000004-caf\u00e9.png'
  const manifest = {
    format: 'boundless-layout-v1',
    pages: {},
    assets: { [nfcKey]: 'café.png' },
    assetHashes: { [nfdKey]: 'f'.repeat(64) },
  }
  const zip = await writeZip([
    { path: 'boundless-layout.json', data: JSON.stringify(manifest) },
    { path: nfcKey, data: new Uint8Array([1, 2, 3]) },
    { path: '目录B/caf\u00e9.png', data: new Uint8Array([9, 9, 9]) },
    { path: '目录A/笔记.md', data: '# 跨平台校验\n\n![篡改](../assets/asset0000004-caf%C3%A9.png)' },
  ])
  const pre = await preflightArchiveSources(await readZip(zip))
  assert.deepEqual(pre.hashMismatchAssets, [nfcKey])
  const plan = await prepareMigration(pre.sources, '跨平台哈希', parseLines)
  assert.equal(plan.media.length, 0)
  assert.equal(plan.unresolved, 1)
})

// ---------------------------------------------------------------------------
// 2. 重点复查 #2: 合法来源上的重名文件、同名目录与同 stem 表格绝不误丢失
// ---------------------------------------------------------------------------

test('Boundary #2: same-name files in distinct folders, same-name nested dirs, and same-stem CSV+TSV never drop or overwrite', async () => {
  const bytesA = new Uint8Array([1, 1, 1, 1])
  const bytesB = new Uint8Array([2, 2, 2, 2])
  const bytesC = new Uint8Array([3, 3, 3, 3, 3])
  const bytesD = new Uint8Array([4, 4, 4, 4, 4, 4])

  // 2a. ZIP + directoryFiles parity: nested same-name dirs + same-name distinct-content files + repeated reference dedupe
  const zipEntries = [
    { path: '项目甲.md', data: '# 项目甲' },
    { path: '项目甲/周报.md', data: '# 周报\n\n项目甲周报正文\n\n![甲截图](截图.png)' },
    { path: '项目甲/周报/子页.md', data: '# 子页\n\n![甲子图](../截图.png)' },
    { path: '项目甲/截图.png', data: bytesA },
    { path: '项目乙.md', data: '# 项目乙' },
    { path: '项目乙/周报.md', data: '# 周报\n\n项目乙周报正文\n\n![乙截图](截图.png)' },
    { path: '项目乙/周报/子页.md', data: '# 子页\n\n![乙子图](../截图.png)' },
    { path: '项目乙/截图.png', data: bytesB },
    { path: '团队/周报/周报.md', data: '# 团队周报\n\n![团队图](附件.png)' },
    { path: '团队/周报/附件.png', data: bytesC },
    { path: '个人/周报/周报.md', data: '# 个人周报\n\n![个人图](附件.png)' },
    { path: '个人/周报/附件.png', data: bytesD },
    // Single page referencing two same-name files from different folders + repeating one of them
    {
      path: '总览/对比.md',
      data: '# 对比页\n\n![甲一](../项目甲/截图.png)\n\n![甲二复用](../项目甲/截图.png)\n\n![乙](../项目乙/截图.png)',
    },
  ]

  const verifyTree = async (sources: Awaited<ReturnType<typeof readZip>>, label: string) => {
    const pre = await preflightArchiveSources(sources)
    assert.equal(pre.warnings.length, 0, label)
    const plan = await prepareMigration(pre.sources, label, parseLines)
    assert.equal(plan.unresolved, 0, label)
    assert.equal(plan.notes, 9, label)
    // Exactly 4 distinct media files (项目甲/截图.png deduped across 4 refs, none overwritten!)
    assert.equal(plan.media.length, 4, label)

    const uploadedBytes = new Map<string, Uint8Array>()
    let seq = 0
    await saveMigration(plan, {
      upload: async (file: File) => {
        const key = 'assetvalid00' + ++seq
        uploadedBytes.set(key, new Uint8Array(await file.arrayBuffer()))
        return { asset: key }
      },
    })
    assert.equal(seq, 4, label)

    const allPages = Object.values<any>(plan.doc.pages)
    const pA = allPages.find((p) => p.title === '项目甲')
    const pB = allPages.find((p) => p.title === '项目乙')
    const weeklyA = allPages.find((p) => p.title === '周报' && p.parent === pA.id)
    const weeklyB = allPages.find((p) => p.title === '周报' && p.parent === pB.id)
    const childA = allPages.find((p) => p.title === '子页' && p.parent === weeklyA.id)
    const childB = allPages.find((p) => p.title === '子页' && p.parent === weeklyB.id)
    assert.ok(pA && pB && weeklyA && weeklyB && childA && childB, label + ': nested same-name hierarchy intact')

    const compare = allPages.find((p) => p.title === '对比页')
    const compareImgs = compare.blocks.filter((b: any) => b.type === 'image')
    assert.equal(compareImgs.length, 3, label)
    // First two references point to same path -> identical asset key (deduped)
    assert.equal(compareImgs[0].media.asset, compareImgs[1].media.asset, label)
    // Third reference points to 项目乙/截图.png -> DIFFERENT asset key & distinct bytes
    assert.notEqual(compareImgs[0].media.asset, compareImgs[2].media.asset, label)
    assert.deepEqual(uploadedBytes.get(compareImgs[0].media.asset), bytesA, label)
    assert.deepEqual(uploadedBytes.get(compareImgs[2].media.asset), bytesB, label)

    const teamPage = allPages.find((p) => p.title === '团队周报')
    const personalPage = allPages.find((p) => p.title === '个人周报')
    const teamAsset = teamPage.blocks.find((b: any) => b.type === 'image').media.asset
    const personalAsset = personalPage.blocks.find((b: any) => b.type === 'image').media.asset
    assert.notEqual(teamAsset, personalAsset, label)
    assert.deepEqual(uploadedBytes.get(teamAsset), bytesC, label)
    assert.deepEqual(uploadedBytes.get(personalAsset), bytesD, label)
    validateDoc(plan.doc)
    return plan
  }

  // Run via ZIP path
  await verifyTree(await readZip(await writeZip(zipEntries)), 'ZIP同目录重名')

  // Run via directoryFiles path (prefixed with root folder name as real webkitdirectory produces)
  const dirInputs = zipEntries.map((e) =>
    makeDirFile(e.data, e.path.split('/').at(-1)!, '导出根/' + e.path),
  )
  await verifyTree(directoryFiles(dirInputs), '文件夹同目录重名')

  // 2b. Same-directory same-stem .csv + .tsv MUST BOTH survive (never drop .tsv or mis-bind its link to .csv!)
  const notionDb = '归档/任务 ' + 'd'.repeat(32)
  const sameStemZip = await writeZip([
    { path: '财务/月报.csv', data: '名称,收入\n一月收入,100' },
    { path: '财务/月报.tsv', data: '名称\t支出\n一月支出\t50' },
    { path: '财务/总览.md', data: '# 财务总览\n\n[收入表](月报.csv)\n\n[支出表](月报.tsv)' },
    { path: '笔记/说明.md', data: '# 说明MD\n\n正文MD' },
    { path: '笔记/说明.markdown', data: '# 说明MARKDOWN\n\n正文MARKDOWN' },
    { path: '笔记/说明/子页.md', data: '# 歧义子页' },
    { path: '笔记/索引.md', data: '# 索引\n\n[一](说明.md)\n\n[二](说明.markdown)' },
    // Notion _all.csv + .csv pair must STILL deduplicate into 1 DB
    { path: notionDb + '.csv', data: '名称,状态\n任务一,进行中' },
    { path: notionDb + '_all.csv', data: '名称,状态,分数\n任务一,进行中,99' },
  ])
  const sameStemPlan = await prepareMigration(
    (await preflightArchiveSources(await readZip(sameStemZip))).sources,
    '同stem验证',
    parseLines,
  )
  assert.equal(sameStemPlan.tables, 3, '月报.csv, 月报.tsv and Notion DB pair must yield 3 distinct tables')
  assert.equal(Object.keys(sameStemPlan.doc.dbs).length, 3)

  const overview = Object.values<any>(sameStemPlan.doc.pages).find((p) => p.title === '财务总览')
  const overviewLinks = overview.blocks.filter((b: any) => b.type === 'page' || b.type === 'link')
  assert.equal(overviewLinks.length, 2)
  assert.notEqual(
    overviewLinks[0].page,
    overviewLinks[1].page,
    'link to 月报.tsv must NOT be mis-bound to 月报.csv',
  )
  const csvDbPage = sameStemPlan.doc.pages[overviewLinks[0].page]
  const tsvDbPage = sameStemPlan.doc.pages[overviewLinks[1].page]
  const csvDb = sameStemPlan.doc.dbs[csvDbPage.blocks[0].db]
  const tsvDb = sameStemPlan.doc.dbs[tsvDbPage.blocks[0].db]
  assert.equal(sameStemPlan.doc.pages[csvDb.order[0]].title, '一月收入')
  assert.equal(sameStemPlan.doc.pages[tsvDb.order[0]].title, '一月支出')

  // Both .md and .markdown survive with distinct links, and child page does not guess between ambiguous parents
  const idx = Object.values<any>(sameStemPlan.doc.pages).find((p) => p.title === '索引')
  const idxLinks = idx.blocks.filter((b: any) => b.type === 'page' || b.type === 'link')
  assert.equal(idxLinks.length, 2)
  assert.notEqual(idxLinks[0].page, idxLinks[1].page)
  const ambigChild = Object.values<any>(sameStemPlan.doc.pages).find((p) => p.title === '歧义子页')
  assert.equal(ambigChild.parent, sameStemPlan.root.id)
  validateDoc(sameStemPlan.doc)

  // 2c. Full exportEntries -> writeZip -> readZip -> preflight -> prepareMigration round-trip with same-name pages/DBs/assets
  const doc = workspace()
  const dir1 = newPage('同名目录', null, { id: 'dir1' })
  const dir2 = newPage('同名目录', null, { id: 'dir2' })
  const sub1 = newPage('周报', dir1.id, { id: 'sub1' })
  const sub2 = newPage('周报', dir2.id, { id: 'sub2' })
  sub1.blocks = [
    block('image', '', { media: { asset: 'assetround001', name: '截图.png', mime: 'image/png', size: bytesA.length } }),
    block('image', '', { media: { asset: 'assetround001', name: '截图.png', mime: 'image/png', size: bytesA.length } }),
  ]
  sub2.blocks = [
    block('image', '', { media: { asset: 'assetround002', name: '截图.png', mime: 'image/png', size: bytesB.length } }),
  ]
  doc.pages = { dir1, dir2, sub1, sub2 }
  doc.home = dir1.id
  const blobMap: Record<string, Uint8Array<ArrayBuffer>> = { assetround001: bytesA, assetround002: bytesB }
  const exported = exportEntries(
    doc,
    pages(doc),
    (p: any, opts: any) =>
      '# ' +
      p.title +
      '\n\n' +
      p.blocks.map((b: any) => (b.media ? '![' + b.media.name + '](' + opts.media(b.media) + ')' : b.html)).join('\n\n'),
    display,
    delimited,
    async (id: string) => new Blob([blobMap[id]]),
  )
  assert.equal(exported.filter((e) => e.path.startsWith('assets/')).length, 2)
  const rePre = await preflightArchiveSources(await readZip(await writeZip(exported)))
  assert.equal(rePre.warnings.length, 0)
  const rePlan = await prepareMigration(rePre.sources, '回导验证', parseLines)
  assert.equal(rePlan.notes, 4)
  assert.equal(rePlan.media.length, 2)
  assert.equal(rePlan.unresolved, 0)
  assert.deepEqual(rePlan.media.map((m) => m.media.name), ['截图.png', '截图.png'])
  const reBytes = await Promise.all(
    rePlan.media.map(async (m) => Array.from(new Uint8Array(await (await m.src.read()).arrayBuffer()))),
  )
  assert.deepEqual(reBytes.sort(), [Array.from(bytesA), Array.from(bytesB)])
  validateDoc(rePlan.doc)
})

// ---------------------------------------------------------------------------
// 3. ZIP / Markdown 目录中文与编码边界
// ---------------------------------------------------------------------------

test('Boundary #3: Chinese deep dirs, NFD/NFC, URL-encoding, spaces/parens/#/% filenames and Windows relative paths', async () => {
  const bSpace = new Uint8Array([10, 1])
  const bParen = new Uint8Array([10, 2])
  const bHash = new Uint8Array([10, 3])
  const bPercent = new Uint8Array([10, 4])
  const bNfd = new Uint8Array([10, 5])
  const bWin = new Uint8Array([10, 6])

  const nfdName = 'cafe\u0301-か\u3099-图.png'
  const nfcName = nfdName.normalize('NFC')

  // Build real Deflate ZIP via Python with NFD, deep Chinese paths, spaces, (), #, %, and Windows backslashes
  const rawZip = makePythonZip([
    { name: '知识库/研发部/2026年/中文 目录/方案 终版.png', data: Array.from(bSpace) },
    { name: '知识库/研发部/2026年/目录(一)/架构图(终版).png', data: Array.from(bParen) },
    { name: '知识库/研发部/2026年/第#1章/设计#终版.png', data: Array.from(bHash) },
    { name: '知识库/研发部/2026年/百分比/进度100%完成%AB.png', data: Array.from(bPercent) },
    { name: '知识库/研发部/2026年/规范/' + nfdName, data: Array.from(bNfd) },
    { name: '知识库/共享资源/跨级图.png', data: Array.from(bWin) },
    { name: '知识库/研发部/2026年/参考说明.md', data: '# 参考说明\n\n章节正文' },
    {
      name: '知识库/研发部/2026年/主文档.md',
      data: [
        '# 多编码主文档',
        '![空格编码](%E4%B8%AD%E6%96%87%20%E7%9B%AE%E5%BD%95/%E6%96%B9%E6%A1%88%20%E7%BB%88%E7%89%88.png)',
        '![空格原样](<中文 目录/方案 终版.png>)',
        '![括号原样](目录(一)/架构图(终版).png)',
        '![井号编码](第%231章/设计%23终版.png)',
        '![井号原样](第#1章/设计#终版.png)',
        '![百分号原样](百分比/进度100%完成%AB.png)',
        '![NFD目标NFC链接](规范/' + encodeURIComponent(nfcName) + ')',
        '![Windows反斜杠与跨级](..\\..\\共享资源\\跨级图.png)',
        '[带锚点页内跳转](参考说明.md#第一章)',
        '![越界跳出根](../../../../逃逸.png)',
      ].join('\n\n'),
    },
  ])

  const pre = await preflightArchiveSources(await readZip(new Blob([rawZip])))
  assert.equal(pre.warnings.length, 0)
  const plan = await prepareMigration(pre.sources, '中文边界', parseLines)
  assert.equal(plan.notes, 2)
  // Only the out-of-root ../../../../逃逸.png should remain unresolved; all 6 distinct media files must resolve
  assert.equal(plan.unresolved, 1)
  assert.equal(plan.media.length, 6)

  const mainPage = Object.values<any>(plan.doc.pages).find((p) => p.title === '多编码主文档')
  const refPage = Object.values<any>(plan.doc.pages).find((p) => p.title === '参考说明')
  assert.ok(mainPage && refPage)
  const imgs = mainPage.blocks.filter((b: any) => b.type === 'image')
  // 8 image blocks (space encoded + space angle-bracket + paren + hash encoded + hash literal + percent + nfd + win)
  assert.equal(imgs.length, 8)
  // Both encoded and literal # links resolve to the exact same media entry
  assert.equal(imgs[3].media, imgs[4].media)
  // Anchor link to 参考说明.md#第一章 still resolves to refPage
  assert.ok(mainPage.blocks.some((b: any) => (b.type === 'link' || b.type === 'page') && b.page === refPage.id))
  validateDoc(plan.doc)
})

// ---------------------------------------------------------------------------
// 4. 附件歧义（裸名引用与多目录同名文件）
// ---------------------------------------------------------------------------

test('Boundary #4: bare filename links resolve strictly within current directory and never guess across folders', async () => {
  const bytesA = new Uint8Array([71, 72])
  const bytesB = new Uint8Array([81, 82])
  const bytesOnlyB = new Uint8Array([91, 92])

  const zip = await writeZip([
    { path: 'index.md', data: '# 根目录\n\n![歧义裸名](photo.png)' },
    { path: 'dirA/note.md', data: '# 目录A\n\n![同目录唯一](photo.png)\n\n![跨目录不猜](only-in-b.png)' },
    { path: 'dirB/note.md', data: '# 目录B\n\n![同目录唯一](photo.png)' },
    { path: 'dirA/photo.png', data: bytesA },
    { path: 'dirB/photo.png', data: bytesB },
    { path: 'dirB/only-in-b.png', data: bytesOnlyB },
  ])

  const plan = await prepareMigration((await preflightArchiveSources(await readZip(zip))).sources, '歧义测试', parseLines)
  // Root bare photo.png + dirA bare only-in-b.png MUST remain unresolved
  assert.equal(plan.unresolved, 2)
  assert.equal(plan.media.length, 2)

  const pageRoot = Object.values<any>(plan.doc.pages).find((p) => p.title === '根目录')
  const pageA = Object.values<any>(plan.doc.pages).find((p) => p.title === '目录A')
  const pageB = Object.values<any>(plan.doc.pages).find((p) => p.title === '目录B')
  assert.equal(pageRoot.blocks.filter((b: any) => b.type === 'image').length, 0)
  const imgA = pageA.blocks.filter((b: any) => b.type === 'image')
  const imgB = pageB.blocks.filter((b: any) => b.type === 'image')
  assert.equal(imgA.length, 1)
  assert.equal(imgB.length, 1)
  assert.notEqual(imgA[0].media, imgB[0].media)

  const srcA = plan.media.find((m) => m.media === imgA[0].media)!.src
  const srcB = plan.media.find((m) => m.media === imgB[0].media)!.src
  assert.equal(srcA.path, 'dirA/photo.png')
  assert.equal(srcB.path, 'dirB/photo.png')
  assert.deepEqual(new Uint8Array(await (await srcA.read()).arrayBuffer()), bytesA)
  assert.deepEqual(new Uint8Array(await (await srcB.read()).arrayBuffer()), bytesB)
})

// ---------------------------------------------------------------------------
// 5. 重复文件（同路径/NFC-NFD/斜杠冲突拒绝 vs 不同路径相同字节与大小写合法保留）
// ---------------------------------------------------------------------------

test('Boundary #5: duplicate/normalized-colliding paths reject while distinct paths with identical bytes or case survive', async () => {
  // 5a. Exact duplicate entry path in raw ZIP -> MUST reject
  const dupExact = makePythonZip([
    { name: '目录/笔记.md', data: '# 一' },
    { name: '目录/笔记.md', data: '# 二' },
  ])
  await assert.rejects(() => readZip(new Blob([dupExact])), /重复文件路径/)

  // 5b. NFC vs NFD colliding path in raw ZIP -> MUST reject
  const dupNfcNfd = makePythonZip([
    { name: '目录/caf\u00e9.md', data: '# NFC' },
    { name: '目录/cafe\u0301.md', data: '# NFD' },
  ])
  await assert.rejects(() => readZip(new Blob([dupNfcNfd])), /重复文件路径/)

  // 5c. Slash vs backslash colliding path in raw ZIP -> MUST reject
  const dupSlash = makePythonZip([
    { name: '目录/笔记.md', data: '# 正斜杠' },
    { name: '目录\\笔记.md', data: '# 反斜杠' },
  ])
  await assert.rejects(() => readZip(new Blob([dupSlash])), /重复文件路径/)

  // 5d. directoryFiles duplicate + NFC/NFD collision -> MUST reject
  assert.throws(
    () =>
      directoryFiles([
        makeDirFile('# A', 'caf\u00e9.md', '根/caf\u00e9.md'),
        makeDirFile('# B', 'cafe\u0301.md', '根/cafe\u0301.md'),
      ]),
    /重复文件路径/,
  )

  // 5e. preflightArchiveSources directly given duplicate paths -> MUST reject with corrupt-source
  const fakeSrc = { path: 'dup/a.md', size: 3, read: async () => new Blob(['# A']) }
  await assert.rejects(
    () => preflightArchiveSources([fakeSrc, { ...fakeSrc, path: 'dup\\a.md' }]),
    (err: unknown) => err instanceof Error && err instanceof TransferError && 'kind' in err && err.kind === 'corrupt-source' && /重复文件路径/.test(err.message),
  )

  // 5f. Legitimate distinct paths with identical content bytes + case-distinct paths -> ALL preserved
  const sameLogo = new Uint8Array([137, 80, 78, 71, 42, 42])
  const distinctZip = await writeZip([
    { path: 'Note.md', data: '# 大写Note\n\n![甲](目录甲/徽标.png)' },
    { path: 'note.md', data: '# 小写note\n\n![乙](目录乙/徽标.png)' },
    { path: '目录甲/徽标.png', data: sameLogo },
    { path: '目录乙/徽标.png', data: sameLogo },
  ])
  const plan = await prepareMigration((await preflightArchiveSources(await readZip(distinctZip))).sources, '去重与保留', parseLines)
  assert.equal(plan.notes, 2)
  assert.equal(plan.media.length, 2)
  assert.equal(plan.unresolved, 0)
  assert.deepEqual(plan.media.map((m) => m.src.path).sort(), ['目录甲/徽标.png', '目录乙/徽标.png'].sort())
  validateDoc(plan.doc)
})

// ---------------------------------------------------------------------------
// 6. 前端取消与撤权（预览取消、上传中途取消、单/末文件撤权、切空间/canCreate/paused/conflict）
// ---------------------------------------------------------------------------

test('Boundary #6a: saveMigration mid-upload AbortSignal stops remaining uploads and leaves zero partial media.asset binding', async () => {
  const plan = await prepareMigration(
    await readZip(
      await writeZip([
        { path: 'note.md', data: '# 取消原子性\n\n![1](a.png)\n\n![2](b.png)\n\n![3](c.png)' },
        { path: 'a.png', data: new Uint8Array([1, 2]) },
        { path: 'b.png', data: new Uint8Array([3, 4]) },
        { path: 'c.png', data: new Uint8Array([5, 6]) },
      ]),
    ),
    '原子取消',
    parseLines,
  )
  const ac = new AbortController()
  let calls = 0
  await assert.rejects(
    () =>
      saveMigration(
        plan,
        {
          upload: async () => {
            calls++
            ac.abort()
            return { asset: 'uploadedasset0' + calls }
          },
        },
        ac.signal,
      ),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
  assert.equal(plan.media[0].media.asset, undefined, 'cancelled saveMigration must not leave partially bound media.asset')
  assert.equal(plan.media[1].media.asset, undefined)
  assert.equal(plan.media[2].media.asset, undefined)
})

test('Boundary #6b: frontend ZIP/folder import cancel and revocation matrix (preview cancel, mid-upload cancel, bl:end, last-upload upload=false, canCreate=false, workspace switch, paused, conflict)', async () => {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    matchMedia: globalThis.matchMedia,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
  }
  const prevS = {
    doc: S.doc,
    base: S.base,
    store: S.store,
    team: S.team,
    status: S.status,
    rev: S.rev,
    editSerial: S.editSerial,
    uploads: S.uploads,
    navigate: S.navigate,
  }

  let nextPickedFiles: File[] | null = null
  const winListeners = new Map<string, Set<(...args: any[]) => void>>()

  class El {
    children: El[] = []
    parentElement: El | null = null
    className = ''
    tagName: string
    attrs = new Map<string, string>()
    dataset: Record<string, string> = {}
    style: any = { setProperty() {}, removeProperty() {} }
    listeners = new Map<string, any[]>()
    disabled = false
    hidden = false
    inert = false
    value = ''
    files: File[] = []
    onchange: (() => void) | null = null
    oncancel: (() => void) | null = null
    _t = ''
    isConnected = true
    classList = {
      add: (...c: string[]) => {
        this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...c])].join(' ')
      },
      remove: (...c: string[]) => {
        this.className = this.className
          .split(/\s+/)
          .filter((x) => !c.includes(x))
          .join(' ')
      },
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    }
    constructor(tag: string) {
      this.tagName = tag.toUpperCase()
    }
    get textContent(): string {
      return this._t + this.children.map((c) => c.textContent).join('')
    }
    set textContent(v: string) {
      this._t = String(v ?? '')
      this.children = []
    }
    append(...ns: any[]) {
      for (const n of ns)
        if (n instanceof El) {
          n.parentElement = this
          this.children.push(n)
        } else if (n != null) {
          const t = new El('#text')
          t._t = String(n)
          this.children.push(t)
        }
    }
    replaceChildren(...ns: any[]) {
      this._t = ''
      this.children = []
      this.append(...ns)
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
    addEventListener(t: string, f: any) {
      this.listeners.set(t, [...(this.listeners.get(t) || []), f])
    }
    removeEventListener(t: string, f: any) {
      this.listeners.set(
        t,
        (this.listeners.get(t) || []).filter((x) => x !== f),
      )
    }
    click() {
      if (this.tagName === 'INPUT' && this.getAttribute('type') === 'file' && nextPickedFiles !== null) {
        const picked = nextPickedFiles
        nextPickedFiles = null
        this.files = picked
        queueMicrotask(() => this.onchange?.())
        return
      }
      for (const f of this.listeners.get('click') || []) f({ stopPropagation() {}, preventDefault() {} })
    }
    focus() {}
    contains(o: any): boolean {
      return o === this || this.children.some((c) => c.contains(o))
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
    }
    getClientRects() {
      return []
    }
    get firstChild() {
      return this.children[0] || null
    }
    get firstElementChild() {
      return this.children[0] || null
    }
    get childNodes() {
      return this.children
    }
    get content() {
      return { childNodes: this.children }
    }
    set innerHTML(v: string) {
      this.textContent = v
    }
    get innerHTML() {
      return this.textContent
    }
    closest() {
      return null
    }
    matches() {
      return false
    }
    querySelectorAll(sel: string): El[] {
      const o: El[] = []
      const walk = (n: El) => {
        for (const c of n.children) {
          if (
            sel.split(',').some((s) => {
              s = s.trim()
              return s === '.modal'
                ? c.classList.contains('modal')
                : s === 'button'
                  ? c.tagName === 'BUTTON'
                  : s.startsWith('.') && c.classList.contains(s.slice(1))
            })
          )
            o.push(c)
          walk(c)
        }
      }
      walk(this)
      return o
    }
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] || null
    }
  }

  const dlg = new El('div')
  const tst = new El('div')
  const pop = new El('div')
  const tip = new El('div')
  const body = new El('body')
  const docEl = new El('html')
  body.append(dlg, tst, pop, tip)
  docEl.setAttribute('data-still', '')

  const dispatchWinEvent = (type: string) => {
    for (const fn of [...(winListeners.get(type) || [])]) fn({ type })
  }
  const waitTick = (ms = 25) => new Promise((r) => setTimeout(r, ms))
  const findModalBtn = (label: string) =>
    dlg
      .querySelector('.modal')
      ?.querySelectorAll('button')
      .find((b) => b.getAttribute('aria-label') === label)

  try {
    Object.assign(globalThis, {
      Node: El,
      Element: El,
      HTMLElement: El,
      HTMLInputElement: El,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      getComputedStyle: () => ({ borderRadius: '0px', opacity: '1', transform: 'none', backgroundColor: '' }),
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      window: {
        addEventListener(t: string, f: any) {
          if (!winListeners.has(t)) winListeners.set(t, new Set())
          winListeners.get(t)!.add(f)
        },
        removeEventListener(t: string, f: any) {
          winListeners.get(t)?.delete(f)
        },
      },
      document: {
        body,
        documentElement: docEl,
        activeElement: body,
        hidden: false,
        createElement: (t: string) => new El(t),
        createElementNS: (_: string, t: string) => new El(t),
        createTextNode: (t: string) => {
          const n = new El('#text')
          n._t = t
          return n
        },
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => true,
        querySelector: (s: string) =>
          ({
            '#dialog': dlg,
            '#dialog .modal': dlg.querySelector('.modal'),
            '#toast': tst,
            '#pop': pop,
            '#tooltip': tip,
          })[s] ?? null,
        querySelectorAll: () => [],
      },
    })

    setupTransfer()

    const liveDoc = workspace()
    liveDoc.pages.p0 = newPage('原始受保护笔记', null, { id: 'p0' })
    liveDoc.home = 'p0'
    const snap = JSON.stringify(liveDoc)

    let uploadCalls = 0
    let changeCalls = 0
    const store = new NotebookStore()
    store.config = { team: true, upload: true, maxDocument: 1024 * 1024 }
    const makeTeam = () => {
      const t: any = {
        ended: false,
        paused: false,
        public: false,
        info: { user: { id: 'u1' }, workspace: { id: 'w1' }, canCreate: true, upload: true },
        canNew: () => t.info.canCreate,
        connected: async () => true,
        flush: async () => {},
        change: (_label: string, fn: () => void) => {
          changeCalls++
          fn()
        },
      }
      return t
    }

    const resetState = () => {
      uploadCalls = 0
      changeCalls = 0
      for (const b of tst.querySelectorAll('button')) b.click()
      const team = makeTeam()
      Object.assign(S, {
        doc: liveDoc,
        base: structuredClone(liveDoc),
        store,
        team,
        status: 'saved',
        rev: 1,
        editSerial: 0,
        uploads: 0,
        navigate: () => {},
      })
      return team
    }

    const twoFileZip = new File(
      [
        await writeZip([
          { path: '文档.md', data: '# 多图\n\n![1](a.png)\n\n![2](b.png)\n\n![3](c.png)' },
          { path: 'a.png', data: new Uint8Array([1, 2]) },
          { path: 'b.png', data: new Uint8Array([3, 4]) },
          { path: 'c.png', data: new Uint8Array([5, 6]) },
        ]),
      ],
      'multi.zip',
      { type: 'application/zip' },
    )
    const oneFileZip = new File(
      [
        await writeZip([
          { path: '单图.md', data: '# 单图\n\n![1](only.png)' },
          { path: 'only.png', data: new Uint8Array([9, 8, 7]) },
        ]),
      ],
      'single.zip',
      { type: 'application/zip' },
    )
    const folderFiles = [
      makeDirFile('# 目录导入\n\n![1](a.png)\n\n![2](b.png)', 'note.md', '中文文件夹/note.md'),
      makeDirFile(new Uint8Array([1, 2]), 'a.png', '中文文件夹/a.png'),
      makeDirFile(new Uint8Array([3, 4]), 'b.png', '中文文件夹/b.png'),
    ]

    // 1) Folder import preview cancel -> 0 uploads, 0 writes
    resetState()
    store.upload = async () => {
      uploadCalls++
      return { asset: 'a'.repeat(63) + uploadCalls }
    }
    nextPickedFiles = folderFiles
    await S.importKind('folder')
    assert.ok(dlg.querySelector('.modal'), 'folder preview modal should open')
    findModalBtn('取消')!.click()
    await waitTick()
    assert.equal(uploadCalls, 0)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // All referenced attachment sizes are known before the import is offered.
    resetState()
    store.config.maxFile = 2
    await S.importDrop([oneFileZip])
    assert.ok(!dlg.querySelector('.modal'), 'oversized upload should never reach preview')
    assert.equal(uploadCalls, 0)
    assert.equal(changeCalls, 0)
    assert.equal(JSON.stringify(S.doc), snap)
    delete store.config.maxFile

    // Decompression may take more than one frame under parallel test load.
    // Abort at the intended upload boundary, never before the first read.
    async function waitForUploadState(calls: number, active: number) {
      const deadline = Date.now() + 2000
      while ((uploadCalls < calls || S.uploads !== active) && Date.now() < deadline) await waitTick(5)
      assert.equal(uploadCalls, calls)
      assert.equal(S.uploads, active)
    }
    // 2) Mid-upload Cancel button click after 1st attachment -> stops remaining uploads, 0 writes
    resetState()
    let releaseSecond!: () => void
    store.upload = async (_file, _progress, signal) => {
      uploadCalls++
      if (uploadCalls === 1) return { asset: 'b'.repeat(63) + '1' }
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('已取消', 'AbortError')), { once: true })
        releaseSecond = () => resolve({ asset: 'b'.repeat(63) + '2' })
      })
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(2, 1)
    findModalBtn('取消')!.click()
    await waitTick()
    releaseSecond?.()
    await waitForUploadState(2, 0)
    assert.equal(uploadCalls, 2, 'third upload must never start after user cancel')
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 3) Mid-upload bl:end event after 1st upload -> aborts immediately, 0 writes
    resetState()
    store.upload = async (_file, _progress, signal) => {
      uploadCalls++
      if (uploadCalls === 1) return { asset: 'c'.repeat(63) + '1' }
      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('已取消', 'AbortError')), { once: true })
      })
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(2, 1)
    dispatchWinEvent('bl:end')
    await waitForUploadState(2, 0)
    assert.equal(uploadCalls, 2)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 4) Single/last attachment upload where team.info.upload flips false IN-FLIGHT -> MUST NOT write to S.doc!
    const team4 = resetState()
    store.upload = async () => {
      uploadCalls++
      team4.info.upload = false
      return { asset: 'd'.repeat(63) + uploadCalls }
    }
    await S.importDrop([oneFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(1, 0)
    assert.equal(uploadCalls, 1)
    assert.equal(changeCalls, 0, 'upload=false revoked during final attachment upload must block S.doc write')
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 5) Mid-upload canCreate=false revocation after 1st upload -> stops immediately, 0 writes
    const team5 = resetState()
    store.upload = async () => {
      uploadCalls++
      team5.info.canCreate = false
      return { asset: 'e'.repeat(63) + uploadCalls }
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(1, 0)
    assert.equal(uploadCalls, 1)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 6) Mid-upload workspace switch (w1 -> w2) -> stops immediately, 0 writes
    const team6 = resetState()
    store.upload = async () => {
      uploadCalls++
      team6.info.workspace.id = 'w2'
      return { asset: 'f'.repeat(63) + uploadCalls }
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(1, 0)
    assert.equal(uploadCalls, 1)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 7) Mid-upload team.paused=true -> stops immediately, 0 writes
    const team7 = resetState()
    store.upload = async () => {
      uploadCalls++
      team7.paused = true
      return { asset: '1'.repeat(63) + uploadCalls }
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(1, 0)
    assert.equal(uploadCalls, 1)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)

    // 8) Mid-upload S.status='conflict' -> stops immediately, 0 writes, shows conflict message
    resetState()
    store.upload = async () => {
      uploadCalls++
      S.status = 'conflict'
      return { asset: '2'.repeat(63) + uploadCalls }
    }
    await S.importDrop([twoFileZip])
    findModalBtn('导入')!.click()
    await waitForUploadState(1, 0)
    assert.equal(uploadCalls, 1)
    assert.equal(changeCalls, 0)
    assert.equal(S.uploads, 0)
    assert.equal(JSON.stringify(S.doc), snap)
    assert.match(tst.textContent, /保存冲突/)
  } finally {
    for (const b of tst.querySelectorAll('button')) b.click()
    Object.assign(globalThis, prev)
    Object.assign(S, prevS)
  }
})

test('Matching hash aliases are accepted and conflicting declarations exclude the attachment in either order', async () => {
  const key = 'assets/asset0000004-café.png'
  const alias = key.replace('/', '\\').normalize('NFD')
  const data = new Uint8Array([9, 8, 7])
  const ok = sha256(data)
  const bad = '0'.repeat(64)
  for (const [a, b, inline, valid] of [
    [ok, ok.toUpperCase(), ok, true], [ok, bad, ok, false], [bad, ok, ok, false], [ok, ok, bad, false],
  ] as const) {
    const manifest = {
      format: 'boundless-layout-v1',
      pages: {},
      assets: { [key]: { name: 'café.png', sha256: inline } },
      assetHashes: { [key]: a, [alias]: b },
    }
    const zip = await writeZip([
      { path: 'boundless-layout.json', data: JSON.stringify(manifest) },
      { path: key, data },
      { path: 'note.md', data: '![图片](assets/asset0000004-caf%C3%A9.png)' },
    ])
    const pre = await preflightArchiveSources(await readZip(zip))
    assert.deepEqual(pre.hashMismatchAssets, valid ? [] : [key])
    assert.equal((await prepareMigration(pre.sources, 'attachments', parseLines)).media.length, Number(valid))
  }
})

test('Cancellation while reading a file prevents even the first upload', async () => {
  const ac = new AbortController()
  const media = { name: 'a.png', mime: 'image/png' }
  const src = { size: 3, async read() { ac.abort(); return new Blob(['abc']) } }
  const store = { upload() { assert.fail('upload after cancellation') } }
  await assert.rejects(saveMigration({ media: [{ media, src }] }, store, ac.signal), { name: 'AbortError' })
  assert.equal('asset' in media, false)
})

test('a damaged second ZIP attachment rejects the whole import before the first upload', async () => {
  const zip = await writeZip([
    { path: 'note.md', data: '# Note\n\n[a](a.txt)\n\n[b](b.txt)' },
    { path: 'a.txt', data: 'first attachment' },
    { path: 'b.txt', data: 'last attachment' },
  ])
  const bytes = Buffer.from(await zip.arrayBuffer())
  const offset = bytes.indexOf('last attachment')
  assert.ok(offset > 0)
  bytes[offset] ^= 1
  const pre = await preflightArchiveSources(await readZip(new Blob([bytes])))
  const plan = await prepareMigration(pre.sources, 'QA', parseLines)
  assert.equal(plan.media.length, 2)
  let writes = 0
  await assert.rejects(saveMigration(plan, {
    async upload() { writes++; return { asset: 'asset0000001' } },
  }), /文件校验失败/)
  assert.equal(writes, 0)
  assert.ok(plan.media.every(entry => !entry.media.asset))
})
