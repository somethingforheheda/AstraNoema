// Distributable behavior tests for Markdown/ZIP archive roundtrip, .ink backup
// restore, related database integrity, attachments, and role-scoped projections.
// Runs directly under `node --test` with zero external packages.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readZip, writeZip } from '../../public/archive.js'
import { exportEntries, prepareMigration, saveMigration } from '../../public/migration.js'
import { NotebookStore, collectMedia } from '../../public/storage.js'
import {
  workspace,
  newPage,
  block,
  createDB,
  col,
  row,
  cell,
  display,
  delimited,
  query,
  pages,
  validateDoc,
  trashed,
  newView,
  escapeText,
  types,
} from '../../public/model.js'
import { privateCopy, describePageScope } from '../../client/changes.ts'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Minimal DOM-free Markdown renderer & parser matching archive conventions
// (headings, tables, quotes, inline page mentions, links, attachments, depth).
function renderHtmlLinks(html, opts) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (full, label) => {
      const ref = full.match(/data-ref=["']([^"']+)["']/i)?.[1]
        || full.match(/href=["']#\/([^"'?]+)["']/i)?.[1]
      if (ref && opts.relativePage) {
        const dest = opts.doc.pages[ref]
        const rel = dest && opts.relativePage(dest)
        return rel ? `[${label}](${rel})` : label
      }
      const href = full.match(/href=["']([^"']+)["']/i)?.[1]
      return href ? `[${label}](${href})` : label
    })
}

function renderArchiveMarkdown(p, opts) {
  const out = ['# ' + (p.title || 'Untitled')]
  for (const b of p.blocks || []) {
    const pad = '  '.repeat(b.depth || 0)
    let raw = ''
    if (b.type === 'text') raw = renderHtmlLinks(b.html, opts)
    else if (b.type === 'h2') raw = '## ' + renderHtmlLinks(b.html, opts)
    else if (b.type === 'quote') raw = '> ' + renderHtmlLinks(b.html, opts).replaceAll('\n', '\n' + pad + '> ')
    else if (b.type === 'toggle') raw = '- ' + renderHtmlLinks(b.html, opts)
    else if (b.type === 'table') {
      const fmtRow = (r) =>
        '| ' + r.map((v) => renderHtmlLinks(v, opts).replace(/\|/g, '\\|').replaceAll('\n', '<br>')).join(' | ') + ' |'
      raw = [fmtRow(b.cells[0]), fmtRow(b.cells[0].map(() => '---')), ...b.cells.slice(1).map(fmtRow)].join('\n')
    } else if (b.type === 'page' || b.type === 'link') {
      const dest = opts.doc.pages[b.page]
      const href = dest && !trashed(opts.doc, dest) ? opts.relativePage(dest) : ''
      raw = href ? `[${dest.title}](${href})` : ''
    } else if (b.type === 'database') {
      const db = opts.doc.dbs[b.db]
      const href = db && !db.trash && !trashed(opts.doc, opts.doc.pages[db.page]) ? opts.database(db) : ''
      raw = href ? `[${db.title}](${href})` : ''
    } else if (b.media) {
      const prefix = b.type === 'image' ? '!' : ''
      raw = `${prefix}[${b.caption || b.media.name}](${opts.media(b.media)})`
    }
    out.push(pad + raw)
  }
  return out.join('\n\n')
}

function parseArchiveMarkdown(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*\|.+\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const splitRow = (s) =>
        s.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'))
      const cells = [splitRow(line)]
      i++
      while (/^\s*\|.+\|\s*$/.test(lines[i + 1] || '')) cells.push(splitRow(lines[++i]))
      out.push(block('table', '', { cells, widths: cells[0].map(() => 160), header: true }))
      continue
    }
    const depth = Math.min(8, Math.floor((line.match(/^\s*/)[0] || '').replace(/\t/g, '  ').length / 2))
    const trimmed = line.trimStart()
    if (trimmed.startsWith('## ')) out.push(block('h2', '', { html: trimmed.slice(3), depth }))
    else if (/^>\s?/.test(trimmed)) out.push(block('quote', '', { html: trimmed.replace(/^>\s?/, ''), depth }))
    else if (trimmed.startsWith('- ')) out.push(block('bullet', '', { html: trimmed.slice(2), depth }))
    else out.push(block('text', '', { html: trimmed, depth }))
  }
  return out
}

test('Markdown/ZIP roundtrip preserves same-name page refs, table mentions, block structure, and clean deduplicated attachments', async () => {
  const doc = workspace()
  const imgA = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
  const imgB = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6, 5])
  const pdfShared = new TextEncoder().encode('%PDF-1.7 shared-report-bytes')
  const covBytes = new Uint8Array([137, 80, 78, 71, 42, 42, 42])
  const blobs = new Map([
    ['assetimga0000001', imgA],
    ['assetimgb0000002', imgB],
    ['assetpdf00000003', pdfShared],
    ['assetcov00000004', covBytes],
  ])

  const pDup1 = newPage('季度复盘 🚀', null, { icon: '🚀' })
  const pDup2 = newPage('季度复盘 🚀', null, { icon: '🧭' })
  const pChild = newPage('子页·里程碑 📌', pDup1.id)
  const pGrand = newPage('三级子页·复核 🗂️', pChild.id)
  for (const p of [pDup1, pDup2, pChild, pGrand]) doc.pages[p.id] = p
  doc.home = pDup1.id

  const mention = (p) => `<a href="#/${p.id}" class="mention" data-ref="${p.id}">${escapeText(p.title)}</a>`
  pDup1.cover = { asset: 'assetcov00000004', name: '封面.png', mime: 'image/png', size: covBytes.length }
  pDup1.blocks = [
    block('text', '', { html: '独立第一段，交叉引用 ' + mention(pDup2) }),
    block('text', '', { html: '独立第二段，不应与首段合并' }),
    block('table', '', {
      header: true,
      widths: [160, 180],
      cells: [
        ['场景', '目标页'],
        ['同名姐妹页', mention(pDup2) + '<br>' + mention(pChild)],
      ],
    }),
    block('image', '', { media: { asset: 'assetimga0000001', name: '示意图.png', mime: 'image/png', size: imgA.length }, caption: '' }),
    block('toggle', '折叠附件区'),
    block('file', '', {
      depth: 1,
      media: { asset: 'assetpdf00000003', name: '附表.pdf', mime: 'application/pdf', size: pdfShared.length },
      caption: '',
    }),
    block('page', '', { page: pChild.id }),
  ]
  pDup2.blocks = [
    block('quote', '', { html: '引用第一行<br>引用第二行' }),
    block('image', '', {
      media: { asset: 'assetimgb0000002', name: '示意图.png', mime: 'image/png', size: imgB.length },
      caption: '方案B截图说明',
    }),
    block('link', '', { page: pDup1.id }),
  ]
  pChild.blocks = [
    block('text', '', { html: '指向姐妹页 ' + mention(pDup2) }),
    block('file', '', {
      media: { asset: 'assetpdf00000003', name: '附表.pdf', mime: 'application/pdf', size: pdfShared.length },
      caption: '',
    }),
    block('page', '', { page: pGrand.id }),
  ]
  pGrand.blocks = [block('text', '', { html: '三级回链 ' + mention(pDup1) })]

  const entries = exportEntries(doc, pages(doc), renderArchiveMarkdown, display, delimited, (id) => new Blob([blobs.get(id)]))
  assert.ok(entries.some((e) => e.path === 'boundless-layout.json'))
  assert.equal(entries.filter((e) => e.path.startsWith('assets/')).length, 4)

  const zip = await writeZip(entries)
  const plan = await prepareMigration(await readZip(zip), '复盘导入', parseArchiveMarkdown)
  assert.equal(plan.unresolved, 0)
  assert.equal(plan.notes, 4)
  assert.equal(plan.media.length, 4)

  const uploaded = new Map()
  let uploadSeq = 0
  await saveMigration(plan, {
    upload: async (file) => {
      const id = 'upasset' + String(++uploadSeq).padStart(10, '0')
      uploaded.set(id, { name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })
      return { asset: id }
    },
  })
  assert.equal(uploadSeq, 4, 'shared attachment must upload only once')
  validateDoc(plan.doc)

  const importedPages = Object.values(plan.doc.pages)
  const dups = importedPages.filter((p) => p.title === '季度复盘 🚀')
  assert.equal(dups.length, 2)
  assert.ok(dups.every((p) => !p.notionLayout))

  const imp1 = dups.find((p) => p.blocks.some((b) => b.type === 'table'))
  const imp2 = dups.find((p) => p !== imp1)
  const impChild = importedPages.find((p) => p.title === '子页·里程碑 📌')
  const impGrand = importedPages.find((p) => p.title === '三级子页·复核 🗂️')
  assert.equal(impChild.parent, imp1.id)
  assert.equal(impGrand.parent, impChild.id)

  // Consecutive paragraphs stay separate; multi-line quote stays one block; indented attachment keeps depth=1.
  assert.equal(imp1.blocks[0].type, 'text')
  assert.equal(imp1.blocks[1].type, 'text')
  assert.equal(imp1.blocks[1].html, '独立第二段，不应与首段合并')
  assert.equal(imp2.blocks[0].type, 'quote')
  assert.equal(imp2.blocks[0].html, '引用第一行<br>引用第二行')
  const imp1Pdf = imp1.blocks.find((b) => b.type === 'file')
  assert.equal(imp1Pdf.depth, 1)

  // Both prose mentions AND simple table cell mentions rewrite accurately to the distinct same-name page IDs.
  assert.ok(imp1.blocks[0].html.includes(`data-ref="${imp2.id}"`))
  const tableCell = imp1.blocks.find((b) => b.type === 'table').cells[1][1]
  assert.ok(tableCell.includes(`data-ref="${imp2.id}"`))
  assert.ok(tableCell.includes(`data-ref="${impChild.id}"`))
  assert.equal(imp2.blocks.find((b) => b.type === 'link').page, imp1.id)
  assert.ok(impGrand.blocks[0].html.includes(`data-ref="${imp1.id}"`))

  // Clean original filenames (no asset ID prefix), no fabricated captions, isolated bytes for same-name files, shared dedup.
  const imp1Img = imp1.blocks.find((b) => b.type === 'image')
  const imp2Img = imp2.blocks.find((b) => b.type === 'image')
  const childPdf = impChild.blocks.find((b) => b.type === 'file')
  assert.equal(imp1Img.media.name, '示意图.png')
  assert.equal(imp1Img.caption, '')
  assert.equal(imp2Img.media.name, '示意图.png')
  assert.equal(imp2Img.caption, '方案B截图说明')
  assert.equal(imp1Pdf.media.name, '附表.pdf')
  assert.equal(imp1Pdf.caption, '')
  assert.equal(imp1Pdf.media.asset, childPdf.media.asset)
  assert.deepEqual(uploaded.get(imp1Img.media.asset).bytes, imgA)
  assert.deepEqual(uploaded.get(imp2Img.media.asset).bytes, imgB)
  assert.deepEqual(uploaded.get(imp1Pdf.media.asset).bytes, pdfShared)

  // Second ZIP export must NOT compound asset ID prefixes.
  const secondEntries = exportEntries(
    plan.doc,
    pages(plan.doc),
    renderArchiveMarkdown,
    display,
    delimited,
    (id) => new Blob([uploaded.get(id).bytes]),
  )
  const pdfEntry = secondEntries.find((e) => e.path.endsWith('-附表.pdf'))
  assert.ok(pdfEntry)
  assert.equal(pdfEntry.path, `assets/${imp1Pdf.media.asset}-附表.pdf`)

  // External ZIP without boundless-layout.json preserves legitimate prefixed filenames verbatim.
  const extBytes = new TextEncoder().encode('external-pdf-bytes')
  const extZip = await writeZip([
    { path: '外部文档.md', data: '# 外部文档\n\n[报告](2026122601-外部报告.pdf)' },
    { path: '2026122601-外部报告.pdf', data: new Blob([extBytes]) },
  ])
  const extPlan = await prepareMigration(await readZip(extZip), '外部', parseArchiveMarkdown)
  assert.equal(extPlan.media[0].media.name, '2026122601-外部报告.pdf')
})

test('Markdown/ZIP roundtrip handles related databases, linked views, record bodies, and DB file column attachments', async () => {
  const doc = workspace()
  const sharedBytes = new Uint8Array([137, 80, 78, 71, 7, 7, 7, 7])
  const blobs = new Map([['assetdbfile00001', sharedBytes]])

  const pProj = newPage('项目库宿主')
  const pTask = newPage('任务库宿主')
  const pDash = newPage('关联仪表盘')
  for (const p of [pProj, pTask, pDash]) doc.pages[p.id] = p
  doc.home = pTask.id

  const cBudget = col('number', '预算')
  const projBlk = createDB(doc, pProj, '项目表', [col('title', '项目名'), cBudget])
  pProj.blocks.push(projBlk)
  const dbProj = doc.dbs[projBlk.db]
  const projA = row(doc, dbProj, '项目Alpha', { [cBudget.id]: 120 })
  const projB = row(doc, dbProj, '项目Beta', { [cBudget.id]: 80 })
  const projTrash = row(doc, dbProj, '已删项目', { [cBudget.id]: 999 }, { trash: 1700000000000 })

  const cRel = col('relation', '关联项目', 160, { target: dbProj.id })
  const cRoll = col('rollup', '预算汇总', 140, { rel: cRel.id, prop: cBudget.id, aggregation: 'sum' })
  const cForm = col('formula', '双倍预算', 140, { formula: 'prop("预算汇总") * 2' })
  const cFile = col('file', '方案附件')
  const taskBlk = createDB(doc, pTask, '任务表', [col('title', '任务名'), cRel, cRoll, cForm, cFile])
  pTask.blocks.push(
    taskBlk,
    block('image', '', { media: { asset: 'assetdbfile00001', name: '架构图.png', mime: 'image/png', size: sharedBytes.length } }),
  )
  const dbTask = doc.dbs[taskBlk.db]
  const task1 = row(doc, dbTask, '实现归档往返', {
    [cRel.id]: [projA.id, projB.id, projTrash.id],
    [cFile.id]: [{ asset: 'assetdbfile00001', name: '架构图.png', mime: 'image/png', size: sharedBytes.length }],
  })
  task1.blocks = [
    block('text', '', { html: `关联说明：<a href="#/${projA.id}" class="mention" data-ref="${projA.id}">项目Alpha</a>` }),
  ]

  // Linked view on Ops Dashboard referencing dbTask.
  pDash.blocks = [block('database', '', { db: dbTask.id, linked: true, views: [newView('table', '仪表盘关联视图')] })]

  assert.equal(cell(doc, task1, cRoll), 200)
  assert.equal(cell(doc, task1, cForm), 400)

  const entries = exportEntries(doc, pages(doc), renderArchiveMarkdown, display, delimited, (id) => new Blob([blobs.get(id)]))
  const taskCsv = entries.find((e) => e.path.includes('任务表') && e.path.endsWith('.csv'))
  assert.ok(taskCsv)
  // Relation exports active titles only (omitting trashed target and raw IDs); rollup/formula export computed values.
  assert.ok(taskCsv.data.includes('项目Alpha, 项目Beta'))
  assert.ok(!taskCsv.data.includes('已删项目'))
  assert.ok(!taskCsv.data.includes(projA.id))
  assert.ok(taskCsv.data.includes('200') && taskCsv.data.includes('400'))

  const plan = await prepareMigration(await readZip(await writeZip(entries)), '数据库往返', parseArchiveMarkdown)
  assert.equal(plan.tables, 2)
  assert.equal(plan.unresolved, 0)
  assert.equal(plan.media.length, 1, 'shared page + DB file attachment stays deduplicated')

  let uploads = 0
  await saveMigration(plan, {
    upload: async (file) => {
      assert.equal(file.name, '架构图.png')
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), sharedBytes)
      return { asset: 'dbup000000000' + ++uploads }
    },
  })
  assert.equal(uploads, 1)
  validateDoc(plan.doc)

  const impPages = Object.values(plan.doc.pages)
  const impTaskDb = Object.values(plan.doc.dbs).find((d) => d.title === '任务表')
  const impTaskRow = plan.doc.pages[impTaskDb.order[0]]
  const impProjRowA = impPages.find((p) => p.title === '项目Alpha')
  const impHost = impPages.find((p) => p.title === '任务库宿主')
  const impDash = impPages.find((p) => p.title === '关联仪表盘')

  // Record body is joined back onto its CSV row and its cross-DB inline mention rewrites cleanly.
  assert.equal(impTaskRow.title, '实现归档往返')
  assert.ok(impTaskRow.blocks[0].html.includes(`data-ref="${impProjRowA.id}"`))

  // DB file column is inferred as 'file' and shares the deduplicated asset ID with the host image block.
  const impFileCol = impTaskDb.columns.find((c) => c.name === '方案附件')
  assert.equal(impFileCol.type, 'file')
  assert.equal(impTaskRow.props[impFileCol.id][0].name, '架构图.png')
  assert.equal(impTaskRow.props[impFileCol.id][0].asset, impHost.blocks.find((b) => b.type === 'image').media.asset)

  // Dashboard's linked DB reference becomes a valid link pointing to the imported Task DB page (no duplicate DB).
  const dashLink = impDash.blocks.find((b) => b.type === 'link')
  assert.equal(dashLink.page, impTaskDb.page)
})

test('full .ink backup roundtrip with privateCopy preserves relations, rollups, formulas, linked views, and binary assets while stripping foreign identities', async (t) => {
  // Team workspaces register the person column type at startup (client/sync.ts).
  const hadPerson = Object.hasOwn(types, 'person')
  if (!hadPerson) types.person = ['人员', 'Person', 'smile']
  t.after(() => {
    if (!hadPerson) delete types.person
  })
  const doc = workspace()
  const pngA = new Uint8Array([137, 80, 78, 71, 10, 20, 30, 40])
  const pdfB = new TextEncoder().encode('%PDF-1.7 ink-backup-spec')
  const origBlobs = new Map([
    ['origasset0000001', new File([pngA], 'diagram.png', { type: 'image/png' })],
    ['origasset0000002', new File([pdfB], 'spec.pdf', { type: 'application/pdf' })],
  ])

  const pProj = newPage('Projects')
  const pTask = newPage('Tasks')
  const pDash = newPage('Dashboard')
  const pChild = newPage('Subnote', pTask.id)
  for (const p of [pProj, pTask, pDash, pChild]) doc.pages[p.id] = p
  doc.home = pTask.id

  const cBudget = col('number', '预算')
  const projBlk = createDB(doc, pProj, '项目表', [col('title', '项目'), cBudget])
  pProj.blocks.push(projBlk)
  const dbProj = doc.dbs[projBlk.db]
  const proj1 = row(doc, dbProj, 'A项目', { [cBudget.id]: 150 })
  const proj2 = row(doc, dbProj, 'B项目', { [cBudget.id]: 50 })

  const cRel = col('relation', '项目', 160, { target: dbProj.id })
  const cDangling = col('relation', '外部关联', 160, { target: 'unexported_db', mirror: 'm_col' })
  const cRoll = col('rollup', '总预算', 140, { rel: cRel.id, prop: cBudget.id, aggregation: 'sum' })
  const cForm = col('formula', '含税预算', 140, { formula: 'prop("总预算") * 1.1' })
  const cPerson = col('person', '负责人')
  const cFile = col('file', '交付物')
  const taskBlk = createDB(doc, pTask, '任务表', [col('title', '任务'), cRel, cDangling, cRoll, cForm, cPerson, cFile])
  const dbTask = doc.dbs[taskBlk.db]
  const task1 = row(doc, dbTask, '版本核验', {
    [cRel.id]: [proj1.id, proj2.id],
    [cPerson.id]: ['foreign_user_1'],
    [cFile.id]: [{ asset: 'origasset0000002', name: 'spec.pdf', mime: 'application/pdf', size: pdfB.length }],
  })

  pTask.cover = { asset: 'origasset0000001', name: 'diagram.png', mime: 'image/png', size: pngA.length }
  pTask.blocks = [
    block('text', '', {
      html: `<a href="#/${pChild.id}" class="mention" data-ref="${pChild.id}">Subnote</a> <span data-person="foreign_user_1" contenteditable="false">@原同事</span> <span data-bl-private="0" contenteditable="false">无权限的页面</span>`,
      agentId: 'foreign-agent',
    }),
    block('table', '', {
      header: true,
      widths: [160, 160],
      cells: [['Target', `<a href="#/${proj1.id}" class="mention" data-ref="${proj1.id}">A项目</a>`]],
    }),
    block('image', '', { media: { asset: 'origasset0000001', name: 'diagram.png', mime: 'image/png', size: pngA.length } }),
    block('page', '', { page: pChild.id }),
    taskBlk,
  ]
  const linkedView = newView('table', '已关联A项目', {
    filters: [
      { col: cRel.id, op: 'contains', value: proj1.id },
      { col: cPerson.id, op: 'contains', value: 'foreign_user_1' },
    ],
  })
  pDash.blocks = [block('database', '', { db: dbTask.id, linked: true, views: [linkedView] })]

  // Export .ink backup.
  const srcStore = new NotebookStore()
  srcStore.blob = async (key) => origBlobs.get(key)
  const backupBlob = await srcStore.backup(doc)

  // Stage 1: prepareBackup + privateCopy performs ZERO uploads before user confirmation.
  const dstStore = new NotebookStore()
  dstStore.config = { maxFile: 0, maxDocument: 67108864 }
  const savedFiles = new Map()
  dstStore.upload = async (file) => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const key = sha256(bytes)
    savedFiles.set(key, { name: file.name, mime: file.type, bytes })
    return { asset: key }
  }
  const plan = await dstStore.prepareBackup(backupBlob)
  assert.equal(savedFiles.size, 0, 'prepareBackup must not upload any attachment before confirmation')
  assert.equal(plan.files.length, 2)

  let copySeq = 0
  const remapped = privateCopy(plan.doc, () => 'cp_' + String(++copySeq).padStart(10, '0'))
  plan.doc = { schema: 1, name: 'Imported Copy', favorites: [], ...remapped }

  // Stage 2: saveBackup uploads each binary once and rebinds all references cleanly.
  const restored = validateDoc(await dstStore.saveBackup(plan))
  assert.equal(savedFiles.size, 2)
  assert.equal(collectMedia(restored).size, 2)

  const newTaskPage = Object.values(restored.pages).find((p) => p.title === 'Tasks')
  const newChild = Object.values(restored.pages).find((p) => p.title === 'Subnote')
  const newDash = Object.values(restored.pages).find((p) => p.title === 'Dashboard')
  const newProj1 = Object.values(restored.pages).find((p) => p.title === 'A项目')
  const newTaskRow = Object.values(restored.pages).find((p) => p.title === '版本核验')
  const newTaskDb = restored.dbs[newTaskRow.db]
  const newProjDb = restored.dbs[newProj1.db]

  // All IDs remapped cleanly; no foreign identity, private placeholder, or agent binding survives.
  assert.ok(!doc.pages[newTaskPage.id] && !doc.dbs[newTaskDb.id])
  assert.doesNotMatch(JSON.stringify(restored), /foreign_user_1|foreign-agent|data-person|data-bl-private|unexported_db/)
  assert.equal(newChild.parent, newTaskPage.id)
  assert.ok(newTaskPage.blocks[0].html.includes(`data-ref="${newChild.id}"`))
  assert.ok(newTaskPage.blocks[1].cells[0][1].includes(`data-ref="${newProj1.id}"`))

  // Relations, rollup, formula, linked DB view & filters all work live on the restored copy.
  const relCol = newTaskDb.columns.find((c) => c.id === cRel.id)
  const danglingCol = newTaskDb.columns.find((c) => c.id === cDangling.id)
  const rollCol = newTaskDb.columns.find((c) => c.id === cRoll.id)
  const formCol = newTaskDb.columns.find((c) => c.id === cForm.id)
  assert.equal(relCol.target, newProjDb.id)
  assert.equal('target' in danglingCol, false)
  assert.equal('mirror' in danglingCol, false)
  assert.equal(cell(restored, newTaskRow, rollCol), 200)
  assert.ok(Math.abs(cell(restored, newTaskRow, formCol) - 220) < 1e-9)
  assert.equal(newTaskRow.props[cPerson.id], undefined)

  const newDashBlk = newDash.blocks[0]
  assert.equal(newDashBlk.db, newTaskDb.id)
  assert.equal(newDashBlk.views[0].filters.length, 1)
  assert.equal(newDashBlk.views[0].filters[0].value, newProj1.id)
  assert.deepEqual(query(restored, newTaskDb, newDashBlk.views[0]).map((r) => r.id), [newTaskRow.id])

  // Cover, image block, and DB file column attachments are all rebound to exact uploaded bytes.
  assert.equal(newTaskPage.cover.asset, sha256(pngA))
  assert.equal(newTaskPage.blocks[2].media.asset, sha256(pngA))
  assert.equal(newTaskRow.props[cFile.id][0].asset, sha256(pdfB))
  assert.deepEqual(savedFiles.get(sha256(pngA)).bytes, pngA)
  assert.deepEqual(savedFiles.get(sha256(pdfB)).bytes, pdfB)
})

test('projected subset export and role scope indicators never leak inaccessible pages, databases, or expired share state', async () => {
  const doc = workspace()
  const shared = newPage('公开协作页')
  const hidden = newPage('内部机密页')
  const hiddenDbHost = newPage('财务私有库')
  for (const p of [shared, hidden, hiddenDbHost]) doc.pages[p.id] = p
  const hiddenDbBlk = createDB(doc, hiddenDbHost, '薪酬表', [col('title', '员工')])
  hiddenDbHost.blocks.push(hiddenDbBlk)
  const hiddenDb = doc.dbs[hiddenDbBlk.db]
  row(doc, hiddenDb, '机密条目')

  shared.blocks = [
    block('text', '', { html: `正文含不可见链接 <a href="#/${hidden.id}" class="mention" data-ref="${hidden.id}">内部机密页</a>` }),
    block('database', '', { db: hiddenDb.id, linked: true, views: [newView()] }),
  ]

  // Exporting only the actor's visible subset [shared] must omit hidden page links and hidden DB CSVs.
  const entries = exportEntries(doc, [shared], renderArchiveMarkdown, display, delimited, () => null)
  assert.equal(entries.length, 1)
  assert.ok(!entries.some((e) => e.path.endsWith('.csv')))
  assert.ok(!entries[0].data.includes(hidden.id))
  assert.ok(!entries[0].data.includes('薪酬表'))
  assert.ok(!entries[0].data.includes('机密条目'))

  // Scope description stays consistent across private, shared, teamspace, active public, and expired public links.
  const now = 1700000000000
  const spaces = [{ id: 'sp1', name: '研发空间', kind: 'space' }]
  const pageGraph = { root: { parent: null }, child: { parent: 'root' } }
  const activePub = describePageScope(
    { areas: { root: 'sp1' }, published: { root: now + 60_000 }, spaces },
    'root',
    now,
    pageGraph,
  )
  assert.equal(activePub.published, true)
  assert.equal(activePub.text, '已公开')

  const expiredPub = describePageScope(
    { areas: { root: 'sp1' }, published: { root: now - 1 }, spaces },
    'root',
    now,
    pageGraph,
  )
  assert.equal(expiredPub.published, false)
  assert.equal(expiredPub.text, '研发空间')

  const inheritedChild = describePageScope({ areas: { root: 'shared' }, published: {}, spaces }, 'child', now, pageGraph)
  assert.equal(inheritedChild.text, '共享')

  const privateRoot = describePageScope({ areas: { root: 'mine' }, published: {}, spaces }, 'root', now, pageGraph)
  assert.equal(privateRoot.text, '私人')
})
