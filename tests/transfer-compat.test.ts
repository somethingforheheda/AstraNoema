import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { readZip, writeZip } from '../public/archive.js'
import { preflightArchiveSources, sanitizeImportedDoc } from '../public/transfer-checks.js'
import { setupTransfer } from '../public/transfer.js'
import { prepareMigration, resolveLink } from '../public/migration.js'
import {
  workspace,
  newPage,
  block,
  createDB,
  col,
  row,
  setRecordParent,
  query,
  validateDoc,
} from '../public/model.js'
import { NotebookStore, validateInkEnvelope } from '../public/storage.js'
import { S } from '../public/state.js'

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const parseMd = (t: string) =>
  t.split('\n').map((l) => {
    const m = l.trim().match(/^!\[([^\]]*)\]\((https:\/\/\S+)\)$/)
    return m ? block('image', '', { media: { name: m[1], url: m[2], mime: 'image/*' } }) : block('text', l)
  })
const makeInk = (payload: unknown, bins: Uint8Array<ArrayBuffer>[] = []) => {
  const meta = new Blob([JSON.stringify(payload)])
  return new Blob(['INKSTONE1\n' + String(meta.size).padStart(10, '0') + '\n', meta, ...bins])
}

test('cross-platform Windows/NFD/Chinese/% paths, wildcard MIME and mixed damaged/valid ZIP attachments', async () => {
  assert.equal(resolveLink('sub/note.md', '..\\assets\\图.png'), 'assets/图.png')
  assert.equal(resolveLink('note.md', '100%完成.png'), '100%完成.png')
  assert.equal(resolveLink('note.md', '%2e%2e/100%.png'), '')
  const good = new Uint8Array([1, 2, 3, 4]),
    nfd = 'cafe\u0301-图.png',
    nfc = nfd.normalize('NFC')
  const manifest = {
    format: 'boundless-layout-v1',
    pages: {},
    assets: {
      'assets\\att-01-会议.md': '原始会议.md',
      [`assets\\asset0000001-${nfd}`]: nfd,
      'assets/asset0000002-bad.png': { name: 'bad.png', sha256: '0'.repeat(64) },
      'assets/asset0000003-zero.png': 'zero.png',
    },
    assetHashes: { [`assets\\asset0000001-${nfd}`]: sha(good) },
  }
  const zip = await writeZip([
    { path: 'boundless-layout.json', data: JSON.stringify(manifest) },
    { path: 'assets\\att-01-会议.md', data: '# 附件正文' },
    { path: `assets\\asset0000001-${nfd}`, data: good },
    { path: 'assets/asset0000002-bad.png', data: new Uint8Array([9, 9]) },
    { path: 'assets/asset0000003-zero.png', data: new Uint8Array(0) },
    {
      path: '目录\\主笔记.md',
      data: `# 主页\n\n正文保留\n\n![NFD](..\\assets\\asset0000001-${encodeURIComponent(nfc)})\n\n[附](../assets/att-01-%E4%BC%9A%E8%AE%AE.md)\n\n![坏](../assets/asset0000002-bad.png)\n\n![空](../assets/asset0000003-zero.png)\n\n![外链](https://cdn.example/photo)`,
    },
  ])
  const pre = await preflightArchiveSources(await readZip(zip))
  assert.deepEqual(pre.hashMismatchAssets, ['assets/asset0000002-bad.png'])
  assert.deepEqual(pre.emptyManifestAssets, ['assets/asset0000003-zero.png'])
  const plan = await prepareMigration(pre.sources, '跨平台', parseMd)
  const san = sanitizeImportedDoc(plan.doc, {
    mode: 'migration',
    pendingMedia: new Set<object>(plan.media.map((m) => m.media)),
    inPlace: true,
  })
  assert.equal(plan.notes, 1)
  assert.deepEqual(plan.media.map((m) => m.media.name).sort(), [nfc, '原始会议.md'])
  const imported: any = Object.values(san.doc.pages).find((p: any) => p.title === '主页')
  assert.equal(
    imported.blocks.find((b: any) => b.media?.url === 'https://cdn.example/photo')?.media?.mime,
    'image/*',
  )
  assert.ok(imported.blocks.some((b: any) => b.html === '正文保留'))
})

test('legacy .ink keys, wildcard MIME, valid relations/rollups/views and sub-item parent-child records survive sanitize', async () => {
  const doc = workspace(),
    host = newPage('宿主', null, { id: 'p_host' }),
    bytes = new Uint8Array([5, 6, 7, 8])
  doc.pages[host.id] = host
  doc.home = host.id
  const dbA = createDB(doc, host, '任务', [
    col('title', '名'),
    col('relation', '双向', 200, { id: 'c_ab' }),
    col('relation', '自关', 200, { id: 'c_self' }),
    col('rollup', '好汇总', 150, { id: 'c_rok', rel: 'c_ab', prop: 'c_num', aggregation: 'sum' }),
    col('rollup', '坏汇总', 150, { id: 'c_rbad', rel: 'c_gone' }),
    col('file', '附件', 180, { id: 'c_file' }),
  ])
  const dbB = createDB(doc, host, '项目', [
    col('title', '名'),
    col('relation', '反向', 200, { id: 'c_ba', target: dbA.db, mirror: 'c_ab' }),
    col('number', '工时', 120, { id: 'c_num' }),
  ])
  const a = doc.dbs[dbA.db],
    b = doc.dbs[dbB.db]
  a.columns[1].target = b.id
  a.columns[1].mirror = 'c_ba'
  a.columns[2].target = a.id
  a.default = ''
  a.subitems = true
  const pb = row(doc, b, '项目甲', { c_num: 3 }, { id: 'r_b1' }),
    pa = row(
      doc,
      a,
      '父任务',
      { c_ab: [pb.id], c_file: [{ asset: 'att-01', name: '旧.png', mime: 'image/*', size: 4 }] },
      { id: 'r_a1' },
    )
  const child = row(doc, a, '子任务', { c_self: [pa.id] }, { id: 'r_a2' }),
    orphanSub = row(doc, a, '断父子项', {}, { id: 'r_a3' })
  setRecordParent(doc, child, pa)
  orphanSub.parent = 'r_missing'
  dbA.views[0].filters = [{ col: 'c_ab', op: 'contains', value: pb.id }]
  dbA.views[0].colors = [{ col: 'c_self', op: 'contains', value: pa.id, color: 'blue' }]
  host.cover = { asset: 'att-01', name: '封.png', mime: 'image/*', size: 4 }
  host.blocks = [
    dbA,
    dbB,
    block('image', '', { id: 'b_leg', media: { asset: 'att-01', name: '旧.png', mime: 'image/*', size: 4 } }),
  ]
  const plan = await validateInkEnvelope(
    makeInk(
      { format: 'inkstone-v1', doc, media: [{ key: 'att-01', size: 4, name: '旧.png', mime: 'image/*' }] },
      [bytes],
    ),
  )
  const rep = sanitizeImportedDoc(plan.doc, {
    mode: 'backup',
    availableAssets: new Set(plan.files.map((f) => f.key)),
  })
  const ca = rep.doc.dbs[a.id]
  assert.equal(ca.columns[1].target, b.id)
  assert.equal(ca.columns[1].mirror, 'c_ba')
  assert.equal(ca.columns[2].target, a.id)
  assert.equal(ca.columns[3].rel, 'c_ab')
  assert.equal('rel' in ca.columns[4], false)
  assert.equal(rep.doc.pages.r_a2.parent, pa.id)
  assert.equal(rep.doc.pages.r_a3.parent, host.id)
  assert.equal(
    query(rep.doc, ca, { ...dbA.views[0], filters: [], subitems: 'parents' }).some(
      (r: any) => r.id === 'r_a3',
    ),
    true,
  )
  assert.deepEqual(rep.doc.pages.r_a1.props.c_ab, [pb.id])
  assert.deepEqual(rep.doc.pages.r_a2.props.c_self, [pa.id])
  assert.deepEqual(rep.doc.pages.p_host.blocks[0].views[0].filters, [
    { col: 'c_ab', op: 'contains', value: pb.id },
  ])
  assert.deepEqual(rep.doc.pages.p_host.blocks[0].views[0].colors, [
    { col: 'c_self', op: 'contains', value: pa.id, color: 'blue' },
  ])
  assert.equal(rep.doc.pages.p_host.cover.asset, 'att-01')
  assert.equal(rep.doc.pages.p_host.blocks[2].type, 'image')
  assert.equal(rep.doc.pages.r_a1.props.c_file[0].mime, 'image/*')
  assert.equal(rep.stats.brokenLinks, 1)
  validateDoc(rep.doc)
})

test('team .ink import succeeds and mid-upload permission drop in ZIP import aborts with zero further uploads/writes', async () => {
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
      this.attrs.set(k, v)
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
    removeEventListener() {}
    click() {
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
      const o: El[] = [],
        w = (n: El) => {
          for (const c of n.children) {
            if (
              sel
                .split(',')
                .some(
                  (s) => (
                    (s = s.trim()),
                    s === '.modal'
                      ? c.classList.contains('modal')
                      : s === 'button'
                        ? c.tagName === 'BUTTON'
                        : s.startsWith('.') && c.classList.contains(s.slice(1))
                  ),
                )
            )
              o.push(c)
            w(c)
          }
        }
      w(this)
      return o
    }
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] || null
    }
  }
  const dlg = new El('div'),
    tst = new El('div'),
    pop = new El('div'),
    tip = new El('div'),
    body = new El('body'),
    docEl = new El('html')
  body.append(dlg, tst, pop, tip)
  docEl.setAttribute('data-still', '')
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
      window: { addEventListener() {}, removeEventListener() {} },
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
    const { privateCopy } = await import(
      'data:text/javascript;base64,' +
        Buffer.from(
          (await build({ entryPoints: ['client/changes.ts'], bundle: true, format: 'esm', write: false }))
            .outputFiles[0].contents,
        ).toString('base64')
    )
    const liveDoc = workspace()
    liveDoc.pages.p0 = newPage('现有', null, { id: 'p0' })
    liveDoc.home = 'p0'
    const store = new NotebookStore()
    store.config = { team: true, upload: true, maxDocument: 1024 * 1024 }
    let uploads = 0,
      savedCopies = 0,
      idSeq = 0
    store.upload = async () => ({ asset: 'a'.repeat(63) + ++uploads })
    const team: any = {
      ended: false,
      paused: false,
      public: false,
      info: { user: { id: 'u1' }, workspace: { id: 'w1' }, canCreate: true, upload: true },
      canNew: () => team.info.canCreate,
      connected: async () => true,
      flush: async () => {},
      change: (_l: string, fn: () => void) => fn(),
      prepareImportCopy: (d: any) => {
        const copy = privateCopy(d, () => 'cp' + ++idSeq)
        return {
          doc: copy,
          save: async () => {
            savedCopies++
            Object.assign(S.doc!.pages, copy.pages)
            Object.assign(S.doc!.dbs, copy.dbs)
          },
        }
      },
    }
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
    const bDoc = workspace(),
      bp = newPage('团队备份', null, { id: 'bp1' })
    bp.blocks = [
      block('image', '', {
        id: 'bi1',
        media: { asset: 'att-01', name: '图.png', mime: 'image/png', size: 4 },
      }),
    ]
    bDoc.pages.bp1 = bp
    bDoc.home = 'bp1'
    await S.importDrop([
      new File(
        [
          makeInk(
            {
              format: 'inkstone-v1',
              doc: bDoc,
              media: [{ key: 'att-01', size: 4, name: '图.png', mime: 'image/png' }],
            },
            [new Uint8Array([1, 2, 3, 4])],
          ),
        ],
        'team.ink',
      ),
    ])
    dlg
      .querySelector('.modal')!
      .querySelectorAll('button')
      .find((b) => b.getAttribute('aria-label') === '导入副本')!
      .click()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(savedCopies, 1)
    assert.equal(
      (Object.values(S.doc!.pages).find((p: any) => p.title === '团队备份') as any)?.blocks[0]?.media?.asset,
      'a'.repeat(63) + '1',
    )
    const beforeZip = JSON.stringify(S.doc)
    uploads = 0
    store.upload = async () => {
      uploads++
      team.info.upload = false
      return { asset: 'b'.repeat(63) + uploads }
    }
    const z = await writeZip([
      { path: 'n.md', data: '# 新\n\n![1](a.png)\n\n![2](b.png)' },
      { path: 'a.png', data: new Uint8Array([1, 2]) },
      { path: 'b.png', data: new Uint8Array([3, 4]) },
    ])
    await S.importDrop([new File([z], 'two.zip', { type: 'application/zip' })])
    dlg
      .querySelector('.modal')!
      .querySelectorAll('button')
      .find((b) => b.getAttribute('aria-label') === '导入')!
      .click()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(uploads, 1)
    assert.equal(JSON.stringify(S.doc), beforeZip)
    team.info.upload = true
    uploads = 0
    await S.importDrop([
      new File(
        [
          makeInk(
            {
              format: 'inkstone-v1',
              doc: bDoc,
              media: [{ key: 'att-01', size: 4, name: '图.png', mime: 'image/png' }],
            },
            [new Uint8Array([1, 2, 3, 4])],
          ),
        ],
        'switch.ink',
      ),
    ])
    team.info.workspace.id = 'w2'
    dlg
      .querySelector('.modal')!
      .querySelectorAll('button')
      .find((b) => b.getAttribute('aria-label') === '导入副本')!
      .click()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(uploads, 0)
    assert.equal(savedCopies, 1)
    assert.equal(JSON.stringify(S.doc), beforeZip)
  } finally {
    for (const b of tst.querySelectorAll('button')) b.click()
    Object.assign(globalThis, prev)
    Object.assign(S, prevS)
  }
})
