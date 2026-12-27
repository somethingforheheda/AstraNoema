// End-to-end browser test for .ink backup export, preview cancel, and copy import.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { newOwner, waitForEditor, withWorkspace } from './browser.mjs'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const FILE_BYTES = Buffer.from('Synthetic backup attachment\nSecond line\n')

const collectAssets = (node, out = new Set()) => {
  if (node && typeof node === 'object') {
    if (typeof node.asset === 'string' && node.asset) out.add(node.asset)
    for (const v of Array.isArray(node) ? node : Object.values(node)) collectAssets(v, out)
  }
  return out
}
const mkCol = (id, type, name, extra = {}) => ({ id, type, name, width: 170, options: [], ...extra })
const mkMedia = (asset, name, mime, size) => ({ asset, name, mime, size })
const mkPage = (id, title, parent, blocks, extra = {}) => ({
  id,
  title,
  parent,
  blocks,
  props: {},
  created: Date.now(),
  updated: Date.now(),
  ...extra,
})

await withWorkspace(async (baseUrl, browser) => {
  const { cookie, authenticated: auth } = await newOwner(baseUrl)
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'boundless-backup-e2e-'))
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const eq = cookie.indexOf('=')
  await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), url: baseUrl }])

  const externalReqs = [],
    pageErrors = [],
    uploadReqs = [],
    commitReqs = []
  await context.route('**/*', (route) => {
    const u = route.request().url()
    if (u === baseUrl || u.startsWith(baseUrl + '/') || u.startsWith('blob:') || u.startsWith('data:'))
      return route.continue()
    externalReqs.push(u)
    return route.abort('blockedbyclient')
  })

  const api = async (action, fields = {}) => {
    const r = await fetch(baseUrl + '/api/team', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ action, ...fields }),
    })
    assert.equal(r.status, 200, action)
    return r.json()
  }
  const uploadAsset = async (body, type) => {
    const r = await fetch(baseUrl + '/api/assets', {
      method: 'POST',
      headers: { Origin: baseUrl, 'X-Boundless': '1', Cookie: cookie, 'Content-Type': type },
      body,
    })
    assert.equal(r.status, 200, 'upload ' + type)
    const { id } = await r.json()
    assert.match(id, /^[a-f0-9]{64}$/)
    return id
  }
  const checkAsset = async (id, expected) => {
    const r = await fetch(baseUrl + '/api/assets/' + id, { headers: { Cookie: cookie } })
    assert.equal(r.status, 200, 'GET /api/assets/' + id)
    assert.equal(Buffer.compare(Buffer.from(await r.arrayBuffer()), expected), 0)
  }

  try {
    // 1. Seed synthetic workspace: main page, child page, inline database, records, and attachments.
    const imgAsset = await uploadAsset(PNG, 'image/png')
    const fileAsset = await uploadAsset(FILE_BYTES, 'application/octet-stream')
    const [rootId, childId, dbId, row1Id, row2Id] = ['bk_root', 'bk_child', 'bk_db', 'bk_row_1', 'bk_row_2']
    const init = await api('sync')
    await api('commit', {
      since: init.rev,
      access: init.access,
      versions: { pages: {}, dbs: {} },
      request: randomUUID(),
      label: 'seed',
      delta: {
        home: rootId,
        pages: {
          [rootId]: mkPage(
            rootId,
            'Backup Root Page',
            null,
            [
              {
                id: 'b_intro',
                type: 'text',
                html: `Root intro <a href="#/${childId}" data-ref="${childId}">Backup Child Page</a>`,
              },
              { id: 'b_child', type: 'page', page: childId },
              {
                id: 'b_img',
                type: 'image',
                caption: 'Pixel PNG',
                media: mkMedia(imgAsset, 'pixel.png', 'image/png', PNG.length),
              },
              {
                id: 'b_file',
                type: 'file',
                media: mkMedia(fileAsset, 'report.txt', 'application/octet-stream', FILE_BYTES.length),
              },
              {
                id: 'b_db',
                type: 'database',
                db: dbId,
                views: [
                  {
                    id: 'v_tbl',
                    name: 'Table',
                    layout: 'table',
                    filters: [],
                    sorts: [],
                    hidden: [],
                    widths: {},
                    wrap: {},
                    calc: {},
                  },
                ],
              },
            ],
            { icon: '📦' },
          ),
          [childId]: mkPage(
            childId,
            'Backup Child Page',
            rootId,
            [{ id: 'b_c1', type: 'text', html: 'Child note body' }],
            { icon: '📄' },
          ),
          [row1Id]: mkPage(
            row1Id,
            'Record Alpha',
            rootId,
            [{ id: 'b_r1', type: 'text', html: 'Record Alpha body' }],
            {
              db: dbId,
              num: 1,
              props: {
                note: 'Alpha summary',
                rel: [row2Id],
                attach: [mkMedia(fileAsset, 'spec.bin', 'application/octet-stream', FILE_BYTES.length)],
              },
            },
          ),
          [row2Id]: mkPage(
            row2Id,
            'Record Beta',
            rootId,
            [{ id: 'b_r2', type: 'text', html: 'Record Beta body' }],
            { db: dbId, num: 2, props: { note: 'Beta summary' } },
          ),
        },
        dbs: {
          [dbId]: {
            id: dbId,
            title: 'Backup Records',
            page: rootId,
            seq: 2,
            order: [row1Id, row2Id],
            templates: [],
            columns: [
              mkCol('title', 'title', 'Name'),
              mkCol('note', 'text', 'Note'),
              mkCol('attach', 'file', 'Files'),
              mkCol('rel', 'relation', 'Related', { target: dbId }),
            ],
          },
        },
      },
    })

    const page = await context.newPage()
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('request', (req) => {
      if (!req.url().startsWith(baseUrl)) return
      const { pathname } = new URL(req.url())
      if ((pathname === '/api/assets' && req.method() === 'POST') || pathname.startsWith('/api/uploads/'))
        uploadReqs.push(`${req.method()} ${pathname}`)
      else if (pathname === '/api/team' && req.method() === 'POST' && req.postDataJSON()?.action === 'commit')
        commitReqs.push('commit')
    })

    // 2. Open workspace and export a real .ink backup via Settings -> General.
    await page.goto(baseUrl + '/#/' + rootId)
    await waitForEditor(page, rootId)
    await page.locator('#sidebar .bl-side-settings').click()
    await page.locator('#dialog .bl-settings-nav-btn', { hasText: /^(通用|General)$/ }).click()
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#dialog button', { hasText: /^(导出备份|Export backup)$/ }).click(),
    ])
    assert.ok(dl.suggestedFilename().endsWith('.ink'), 'expected .ink download')
    const inkPath = path.join(tmpDir, 'workspace.ink')
    await dl.saveAs(inkPath)
    assert.equal((await readFile(inkPath)).subarray(0, 10).toString('utf8'), 'INKSTONE1\n')

    const openImportPreview = async (reopen) => {
      if (reopen) await page.locator('#sidebar .bl-side-settings').click()
      await page.locator('#dialog .bl-settings-nav-btn', { hasText: /^(导入|Import)$/ }).click()
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.locator('#dialog button', { hasText: /选择 \.ink 文件|Choose \.ink file/ }).click(),
      ])
      await chooser.setFiles(inkPath)
      const modal = page.locator('#dialog .modal')
      await modal.getByText(/将备份导入个人空间？/).waitFor()
      return modal
    }

    // 3. Preview import and cancel: assert zero uploads/commits and identical server state.
    const beforeCancel = await api('sync')
    const origPageIds = new Set(Object.keys(beforeCancel.doc.pages))
    const origDbIds = new Set(Object.keys(beforeCancel.doc.dbs))
    const origAssets = [...collectAssets(beforeCancel.doc)].sort()
    uploadReqs.length = 0
    commitReqs.length = 0

    const cancelModal = await openImportPreview(false)
    assert.match(
      await cancelModal.innerText(),
      /1\s*(个数据库|databases).*2\s*(条记录|records).*2\s*(个附件|attachments)/s,
    )
    await cancelModal.locator('.modal-foot button', { hasText: /^(取消|Cancel)$/ }).click()
    await page.locator('#dialog .modal').waitFor({ state: 'detached' })
    await page.waitForTimeout(300)

    const afterCancel = await api('sync')
    assert.deepEqual([uploadReqs, commitReqs, afterCancel.rev], [[], [], beforeCancel.rev])
    assert.deepEqual(afterCancel.doc, beforeCancel.doc)
    assert.deepEqual([...collectAssets(afterCancel.doc)].sort(), origAssets)

    // 4. Confirm import, wait for server commit, and hard-reload the page.
    const confirmModal = await openImportPreview(true)
    assert.deepEqual(uploadReqs, [], 'preview must not upload assets')
    const commitDone = page.waitForResponse(
      (r) => r.url() === baseUrl + '/api/team' && r.request().postDataJSON()?.action === 'commit' && r.ok(),
    )
    await confirmModal.locator('.modal-foot button.primary').click()
    await commitDone
    await page.locator('#dialog .modal').waitFor({ state: 'detached' })
    await page.waitForFunction(
      (orig) => {
        const id = document.querySelector('#scroll [data-doc]')?.getAttribute('data-doc')
        return Boolean(id && !orig.includes(id))
      },
      [...origPageIds],
      { timeout: 15000 },
    )
    assert.equal(uploadReqs.length, 2, 'confirmed import must upload both attachments')
    assert.ok(commitReqs.length >= 1, 'confirmed import must commit workspace copy')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForEditor(page)

    // 5. Verify originals preserved, IDs remapped, records & assets readable after reload.
    const after = await api('sync')
    for (const id of origPageIds) assert.deepEqual(after.doc.pages[id], beforeCancel.doc.pages[id])
    for (const id of origDbIds) assert.deepEqual(after.doc.dbs[id], beforeCancel.doc.dbs[id])
    const newPages = Object.values(after.doc.pages).filter((p) => !origPageIds.has(p.id))
    const newDbs = Object.values(after.doc.dbs).filter((d) => !origDbIds.has(d.id))
    assert.deepEqual([newPages.length, newDbs.length], [origPageIds.size, origDbIds.size])

    const [copyRoot, copyChild, copyRow1, copyRow2] = [
      'Backup Root Page',
      'Backup Child Page',
      'Record Alpha',
      'Record Beta',
    ].map((t) => newPages.find((p) => p.title === t))
    const copyDb = newDbs.find((d) => d.title === 'Backup Records')
    assert.ok(copyRoot && copyChild && copyRow1 && copyRow2 && copyDb)
    assert.equal(
      [copyRoot, copyChild, copyRow1, copyRow2].some((p) => origPageIds.has(p.id)) ||
        origDbIds.has(copyDb.id),
      false,
    )

    const intro = copyRoot.blocks.find((b) => b.type === 'text')
    const copyImg = copyRoot.blocks.find((b) => b.type === 'image')?.media?.asset
    const copyFile = copyRoot.blocks.find((b) => b.type === 'file')?.media?.asset
    const copyRowFile = copyRow1.props.attach?.[0]?.asset
    assert.deepEqual(
      [
        copyChild.parent,
        copyRoot.blocks.find((b) => b.type === 'page')?.page,
        Boolean(intro?.html.includes(`#/${copyChild.id}`) && !intro.html.includes(childId)),
        copyRoot.blocks.find((b) => b.type === 'database')?.db,
        copyDb.page,
        copyDb.order,
        copyDb.columns.find((c) => c.id === 'rel')?.target,
        copyRow1.db,
        copyRow1.parent,
        copyRow2.db,
        copyRow2.parent,
        copyRow1.props.rel,
        copyRow1.props.note,
      ],
      [
        copyRoot.id,
        copyChild.id,
        true,
        copyDb.id,
        copyRoot.id,
        [copyRow1.id, copyRow2.id],
        copyDb.id,
        copyDb.id,
        copyRoot.id,
        copyDb.id,
        copyRoot.id,
        [copyRow2.id],
        'Alpha summary',
      ],
    )
    assert.ok(copyImg && copyFile && copyRowFile)
    await Promise.all([
      checkAsset(imgAsset, PNG),
      checkAsset(fileAsset, FILE_BYTES),
      checkAsset(copyImg, PNG),
      checkAsset(copyFile, FILE_BYTES),
      checkAsset(copyRowFile, FILE_BYTES),
    ])

    await waitForEditor(page, copyRoot.id)
    assert.equal(await page.locator('#scroll .page-title').first().textContent(), 'Backup Root Page')
    const row1El = page.locator(`#scroll .db-row[data-row="${copyRow1.id}"]`)
    await row1El.waitFor({ state: 'visible' })
    const row1Text = await row1El.innerText()
    assert.ok(['Record Alpha', 'Alpha summary', 'Record Beta', 'spec.bin'].every((s) => row1Text.includes(s)))
    await page.locator(`#scroll .db-row[data-row="${copyRow2.id}"]`).getByText('Record Beta').waitFor()

    await page.locator('#scroll .media-image img').first().scrollIntoViewIfNeeded()
    await page.waitForFunction(
      (id) => {
        const img = document.querySelector('#scroll .media-image img')
        return Boolean(
          img?.complete && img.naturalWidth === 1 && img.getAttribute('src')?.endsWith('/api/assets/' + id),
        )
      },
      copyImg,
      { timeout: 10000 },
    )
    const [fileDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#scroll .file-link', { hasText: 'report.txt' }).click(),
    ])
    const dlFile = path.join(tmpDir, 'downloaded-report.txt')
    await fileDl.saveAs(dlFile)
    assert.equal(Buffer.compare(await readFile(dlFile), FILE_BYTES), 0)
    assert.equal(await page.locator('#scroll .media-error').count(), 0)

    await page.locator(`#scroll a[data-ref="${copyChild.id}"]`).click()
    await waitForEditor(page, copyChild.id)
    await page.locator('#scroll').getByText('Child note body').waitFor()
    await page.goto(baseUrl + '/#/' + copyRow1.id)
    await waitForEditor(page, copyRow1.id)
    await page.locator('#scroll').getByText('Record Alpha body').waitFor()

    assert.deepEqual([externalReqs, pageErrors], [[], []])
    console.log('Backup export, preview cancel, copy import, reload and asset readability passed')
  } finally {
    await context.close().catch(() => {})
    await rm(tmpDir, { recursive: true, force: true })
  }
})
