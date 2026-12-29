import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

// Minimal deterministic DOM harness for testing real bundled team sidebar + sync modules.
class FakeClassList {
  constructor(node) {
    this.node = node
    this.set = new Set()
  }
  _sync() {
    this.node._attrs.class = [...this.set].join(' ')
  }
  add(...names) {
    for (const n of names) for (const part of String(n || '').split(/\s+/)) if (part) this.set.add(part)
    this._sync()
  }
  remove(...names) {
    for (const n of names) for (const part of String(n || '').split(/\s+/)) if (part) this.set.delete(part)
    this._sync()
  }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force)
    if (on) this.set.add(name)
    else this.set.delete(name)
    this._sync()
    return on
  }
  contains(name) {
    return this.set.has(name)
  }
}

function makeEl(tag) {
  const listeners = new Map()
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    children: [],
    parentElement: null,
    _attrs: {},
    style: { setProperty() {} },
    dataset: new Proxy({}, {
      get(_t, prop) {
        const key = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
        return node._attrs[key]
      },
      set(_t, prop, value) {
        const key = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
        if (value == null) delete node._attrs[key]
        else node._attrs[key] = String(value)
        return true
      },
      deleteProperty(_t, prop) {
        const key = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
        delete node._attrs[key]
        return true
      },
    }),
    _text: '',
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent ?? '').join('')
      return this._text
    },
    set textContent(value) {
      this.children = []
      this._text = String(value ?? '')
    },
    get innerHTML() {
      return this.textContent
    },
    set innerHTML(value) {
      const str = String(value ?? '')
      this.textContent = str
      if (this.tagName === 'TEMPLATE') {
        this.content = {
          childNodes: str ? [{ nodeType: 3, data: str, textContent: str }] : [],
          textContent: str,
        }
      }
    },
    get className() {
      return this._attrs.class || ''
    },
    set className(value) {
      this.classList.set.clear()
      this.classList.add(value)
    },
    get firstElementChild() {
      return this.children.find((c) => c.nodeType === 1) || null
    },
    get firstChild() {
      return this.children[0] || null
    },
    get lastChild() {
      return this.children[this.children.length - 1] || null
    },
    get childNodes() {
      return this.children
    },
    get parentNode() {
      return this.parentElement
    },
    get isConnected() {
      let cur = this
      while (cur) {
        if (cur === rootDoc) return true
        cur = cur.parentElement
      }
      return false
    },
    setAttribute(name, value) {
      if (name === 'class') this.className = value
      else this._attrs[name] = String(value)
    },
    getAttribute(name) {
      return Object.hasOwn(this._attrs, name) ? this._attrs[name] : null
    },
    hasAttribute(name) {
      return Object.hasOwn(this._attrs, name)
    },
    removeAttribute(name) {
      delete this._attrs[name]
    },
    append(...items) {
      for (const item of items) {
        if (item == null || item === false) continue
        if (typeof item === 'string' || typeof item === 'number') {
          this.children.push({ nodeType: 3, textContent: String(item), parentElement: this, children: [] })
          continue
        }
        if (item.tagName === '#FRAGMENT') {
          this.append(...item.children)
          item.children = []
          continue
        }
        if (item.parentElement) item.remove()
        item.parentElement = this
        this.children.push(item)
      }
    },
    prepend(...items) {
      const added = []
      for (const item of items) {
        if (item == null || item === false) continue
        if (item.parentElement) item.remove()
        item.parentElement = this
        added.push(item)
      }
      this.children.unshift(...added)
    },
    insertBefore(child, ref) {
      if (child.parentElement) child.remove()
      child.parentElement = this
      const idx = ref ? this.children.indexOf(ref) : -1
      if (idx < 0) this.children.push(child)
      else this.children.splice(idx, 0, child)
      return child
    },
    replaceChildren(...items) {
      for (const c of this.children) c.parentElement = null
      this.children = []
      this._text = ''
      this.append(...items)
    },
    remove() {
      if (!this.parentElement) return
      const idx = this.parentElement.children.indexOf(this)
      if (idx >= 0) this.parentElement.children.splice(idx, 1)
      this.parentElement = null
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event)
      return true
    },
    click() {
      const ev = { type: 'click', target: this, preventDefault() {}, stopPropagation() {} }
      if (typeof this.onclick === 'function') this.onclick(ev)
      this.dispatchEvent(ev)
    },
    focus() {
      globalThis.document.activeElement = this
    },
    contains(target) {
      let cur = target
      while (cur) {
        if (cur === this) return true
        cur = cur.parentElement
      }
      return false
    },
    matches(selector) {
      return matchesSimple(this, selector)
    },
    closest(selector) {
      let cur = this
      while (cur && cur.nodeType === 1) {
        if (matchesSimple(cur, selector)) return cur
        cur = cur.parentElement
      }
      return null
    },
    querySelector(selector) {
      return queryAll(this, selector)[0] || null
    },
    querySelectorAll(selector) {
      return queryAll(this, selector)
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 100, bottom: 30, width: 100, height: 30 }
    },
    getClientRects() {
      return [this.getBoundingClientRect()]
    },
  }
  node.classList = new FakeClassList(node)
  return node
}

function matchesSingle(node, selector) {
  if (!node || node.nodeType !== 1) return false
  const parts = selector.trim()
  if (!parts) return false
  let rest = parts
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/)
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  while (rest.length) {
    if (rest.startsWith('#')) {
      const m = rest.match(/^#([\w-]+)/)
      if (!m || node._attrs.id !== m[1]) return false
      rest = rest.slice(m[0].length)
    } else if (rest.startsWith('.')) {
      const m = rest.match(/^\.([\w-]+)/)
      if (!m || !node.classList.contains(m[1])) return false
      rest = rest.slice(m[0].length)
    } else if (rest.startsWith('[')) {
      const m = rest.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/)
      if (!m) return false
      const attr = node._attrs[m[1]]
      if (m[2] !== undefined ? attr !== m[2] : attr === undefined) return false
      rest = rest.slice(m[0].length)
    } else {
      return false
    }
  }
  return true
}

function matchesSimple(node, selector) {
  for (const branch of selector.split(',')) {
    const tokens = branch.trim().match(/(?:\[[^\]]*\]|[^\s])+/g) || []
    let cur = node
    let ok = matchesSingle(cur, tokens[tokens.length - 1])
    for (let i = tokens.length - 2; ok && i >= 0; i--) {
      if (tokens[i] === '>') continue
      cur = cur.parentElement
      while (cur && !matchesSingle(cur, tokens[i])) cur = cur.parentElement
      if (!cur) ok = false
    }
    if (ok) return true
  }
  return false
}

function walk(root, out = []) {
  for (const child of root.children || []) {
    if (child.nodeType === 1) {
      out.push(child)
      walk(child, out)
    }
  }
  return out
}

function queryAll(root, selector) {
  return walk(root).filter((n) => matchesSimple(n, selector))
}

const rootDoc = makeEl('html')
const bodyEl = makeEl('body')
const dialogEl = makeEl('div')
dialogEl.setAttribute('id', 'dialog')
const popEl = makeEl('div')
popEl.setAttribute('id', 'pop')
const toastEl = makeEl('div')
toastEl.setAttribute('id', 'toast')
const tooltipEl = makeEl('div')
tooltipEl.setAttribute('id', 'tooltip')
tooltipEl.hidden = true
bodyEl.append(dialogEl, popEl, toastEl, tooltipEl)
rootDoc.append(bodyEl)

const storage = new Map()
const copiedTexts = []
const downloadedBlobs = []

const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, delay, ...args) => {
  const handle = realSetTimeout(fn, delay, ...args)
  if (typeof delay === 'number' && delay >= 1000) handle.unref?.()
  return handle
}
globalThis.window = globalThis
globalThis.addEventListener = () => {}
globalThis.removeEventListener = () => {}
globalThis.history = { state: null, back() {}, pushState() {}, replaceState() {} }
globalThis.requestAnimationFrame = (fn) => {
  fn(Date.now())
  return 0
}
globalThis.cancelAnimationFrame = () => {}
globalThis.getComputedStyle = () => ({})
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
  takeRecords() { return [] }
}
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  configurable: true,
})
globalThis.location = { pathname: '/', hash: '', origin: 'https://example.test', protocol: 'https:' }
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} })
globalThis.HTMLElement = Object
globalThis.Element = Object
globalThis.Node = Object
globalThis.SVGSVGElement = Object
const tagClass = (tag) => ({ [Symbol.hasInstance]: (node) => node?.tagName === tag })
globalThis.HTMLInputElement = tagClass('INPUT')
globalThis.HTMLButtonElement = tagClass('BUTTON')
globalThis.HTMLSelectElement = tagClass('SELECT')
globalThis.HTMLTextAreaElement = tagClass('TEXTAREA')
globalThis.HTMLAnchorElement = tagClass('A')
globalThis.URL.createObjectURL = (blob) => {
  downloadedBlobs.push(blob)
  return 'blob:mock-' + downloadedBlobs.length
}
globalThis.URL.revokeObjectURL = () => {}
Object.defineProperty(globalThis, 'navigator', {
  value: {
    clipboard: {
      writeText: async (text) => {
        copiedTexts.push(text)
      },
    },
  },
  configurable: true,
})
globalThis.document = {
  documentElement: rootDoc,
  body: bodyEl,
  activeElement: bodyEl,
  hidden: false,
  title: '',
  createElement: makeEl,
  createElementNS: (_ns, tag) => makeEl(tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t), children: [] }),
  createDocumentFragment: () => makeEl('#fragment'),
  querySelector: (sel) => queryAll(rootDoc, sel)[0] || null,
  querySelectorAll: (sel) => queryAll(rootDoc, sel),
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
}
globalThis.CSS = { escape: (v) => String(v) }

const built = await build({
  stdin: {
    contents: `
      export { team } from './client/team.ts'
      export { Sync } from './client/sync.ts'
      export { sidebar } from './client/sidebar.ts'
      export { buildCommitBody } from './client/sync-contract.ts'
      export { draftOf, planDraft } from './client/recovery.ts'
      export { S, change, typing } from './public/state.js'
      export { pref, closeModal, isModal } from './public/ui.js'
      export { newPage } from './public/model.js'
    `,
    resolveDir: process.cwd(),
  },
  define: {
    __BL_SEARCH_MODULE__: '"/search.js"',
    __BL_MEDIA_WORKER__: '"/media.js"',
    __BL_DIAGRAM_MODULE__: '"/diagram.js"',
  },
  external: ['/math.js'],
  loader: { '.css': 'empty' },
  bundle: true,
  write: false,
  format: 'esm',
})
const {
  Sync, team, sidebar, buildCommitBody, draftOf, planDraft, S, typing, pref, closeModal, isModal, newPage,
} = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'))

function makeSpace(id, name, role = 4) {
  return {
    id, name, role, kind: 'space', visibility: 'open', default_role: 4,
    owner: 'owner', admin: true, users: { owner: role }, requests: [], requested: false,
  }
}

function makeIdentity(spaces = [makeSpace('sp_eng', '研发空间', 4), makeSpace('sp_design', '设计空间', 4)]) {
  const user = { id: 'owner', kind: 'owner', name: 'Owner' }
  return {
    user,
    people: [user],
    spaces,
    inbox: [],
    upload: true,
    share: null,
    public: false,
    canCreate: true,
    workspace: { id: '', isPrimary: true, url: '/', name: 'Demo', members: 1 },
  }
}

function makePage(id, title = id, html = 'base text', parent = null) {
  return {
    id,
    title,
    parent,
    created: 1,
    updated: 1,
    icon: '',
    props: {},
    blocks: [{ id: id + '_b1', type: 'text', html }],
  }
}

function makeDoc(pagesMap) {
  const firstId = Object.keys(pagesMap)[0] || null
  return {
    schema: 1,
    name: 'Demo',
    home: firstId,
    favorites: [],
    pages: pagesMap,
    dbs: {},
  }
}

function makeFullSnapshot(doc, { rev = 1, access = 1, spaces, areas, roles, owners, versions, canCreate = true } = {}) {
  const ids = Object.keys(doc.pages)
  const idMap = (val) => Object.fromEntries(ids.map((id) => [id, val]))
  return {
    ...makeIdentity(spaces),
    canCreate,
    full: true,
    rev,
    access,
    doc: structuredClone(doc),
    versions: {
      pages: versions?.pages || idMap(rev),
      dbs: versions?.dbs || {},
    },
    roles: roles || idMap(5),
    areas: areas || idMap('mine'),
    owners: owners || idMap(true),
    dbRoles: {},
    readOnly: {},
    rules: {},
    schemaLocked: {},
    aiBlocked: {},
    records: {},
  }
}

function makeCommitAck(doc, body, rev, areasOverride = {}, isSync = false) {
  const pages = body.delta?.pages || {}
  const dbs = body.delta?.dbs || {}
  const pageIds = Object.keys(pages)
  const dbIds = Object.keys(dbs)
  const mapIds = (ids, fn) => Object.fromEntries(ids.map((id) => [id, fn(id)]))
  return {
    rev,
    full: false,
    access: body.access,
    ...(isSync ? {} : { commit: rev }),
    versions: { pages: mapIds(pageIds, () => rev), dbs: mapIds(dbIds, () => rev) },
    roles: mapIds(pageIds, () => 5),
    areas: mapIds(pageIds, (id) => areasOverride[id] || (body.createInSpace?.page === id ? body.createInSpace.space : 'mine')),
    owners: mapIds(pageIds, () => true),
    dbRoles: mapIds(dbIds, () => 5),
    readOnly: mapIds(dbIds, () => []),
    rules: {},
    schemaLocked: {},
    aiBlocked: {},
    records: {},
    doc: { schema: 1, pages: structuredClone(pages), dbs: structuredClone(dbs), home: doc.home, name: doc.name, favorites: doc.favorites },
  }
}

function mountSyncFixture(opts = {}) {
  dialogEl.replaceChildren()
  popEl.replaceChildren()
  toastEl.replaceChildren()
  copiedTexts.length = 0
  downloadedBlobs.length = 0
  pref.sections = {}
  pref.sidebarTab = 'home'
  pref.defaultFull = false
  pref.defaultSmall = false

  const p0 = makePage('p0', 'Existing Note', 'original body')
  const doc = makeDoc({ p0 })
  const sync = opts.useTeam ? team : new Sync()
  if (opts.useTeam) {
    // Reset singleton team session state cleanly for this test.
    sync.ended = false
  }
  const spaces = opts.spaces || [makeSpace('sp_eng', '研发空间', 4), makeSpace('sp_design', '设计空间', 4)]
  const head = makeFullSnapshot(doc, { rev: 1, access: 1, spaces })
  const navCalls = []
  const renderCalls = []
  Object.assign(S, {
    team: sync,
    doc,
    base: structuredClone(doc),
    rev: 1,
    status: 'saved',
    disconnected: false,
    pageId: 'p0',
    peekId: null,
    render: (mode) => renderCalls.push(mode),
    navigate: (page, options) => {
      navCalls.push({ page, options })
      S.pageId = page?.id || null
    },
  })
  sync.updateInfo(head)
  sync.updated = () => {}
  sync.paint = () => {}
  sync.socialEvent = () => {}
  sync.resetUI = () => {}
  if (!opts.useTeam) {
    sync.ai = {
      inChatPage: () => false,
      chatPage: () => {},
      historyChat: () => {},
      agentEditor: () => {},
      agentChat: () => {},
      agents: () => {},
      meeting: () => {},
      build: () => {},
    }
    sync.sidebar = (nav) => sidebar(nav)
    sync.profileButton = () => makeEl('button')
    sync.workspaceButton = () => makeEl('button')
    sync.bar = () => []
    sync.barScope = () => null
  }
  return { sync, doc, p0, spaces, head, navCalls, renderCalls }
}

function renderSidebarView(doc) {
  const nav = {
    recent: [],
    favorites: [],
    tree: Object.values(doc.pages).filter((p) => !p.db && !p.template && !p.trash && !p.parent),
    sidePage: (p, section) => {
      const row = makeEl('div')
      row.className = 'side-page'
      row.setAttribute('data-page', p.id)
      row.setAttribute('data-section-key', section)
      const open = makeEl('button')
      open.className = 'page-open'
      open.textContent = p.title || '未命名'
      row.append(open)
      return row
    },
    trashView: () => {},
  }
  return sidebar(nav)
}

function pendingResponse() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

test('clicking teamspace + immediately expands collapsed space, opens and focuses new title, with zero frames in Private', (t) => {
  const { sync, doc, navCalls } = mountSyncFixture()
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
  })
  // Start with the engineering teamspace collapsed!
  pref.sections['team-sp_eng'] = true
  let networkCalls = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    networkCalls++
    throw Error('no network needed for synchronous open')
  }
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  // Render initial sidebar and locate the collapsed teamspace + button.
  const before = renderSidebarView(doc)
  const beforeSpace = before.list.querySelector('.bl-space[data-space="sp_eng"]')
  assert.ok(beforeSpace, 'sp_eng teamspace row must render')
  assert.equal(beforeSpace.querySelector('.nav-btn').getAttribute('aria-expanded'), 'false')
  const plusBtn = beforeSpace.querySelector('button[aria-label="在 研发空间 新建页面"]')
  assert.ok(plusBtn, 'sp_eng + button must render for role >= 4')

  const sidebarSnapshots = []
  S.navigate = (page, options) => {
    navCalls.push({ page, options })
    S.pageId = page?.id || null
    // Immediately render sidebar during navigate just like web/app.ts does on frame 0!
    sidebarSnapshots.push(renderSidebarView(S.doc))
  }

  plusBtn.click()

  // Strictly synchronous: zero network requests fired yet.
  assert.equal(networkCalls, 0)
  assert.equal(navCalls.length, 1)
  const created = navCalls[0].page
  assert.ok(created && created.id && S.doc.pages[created.id] === created)
  assert.deepEqual(navCalls[0].options, { focus: true }, 'must focus .page-title immediately')
  assert.equal(pref.sections['team-sp_eng'], false, 'collapsed teamspace must expand immediately')

  // Frame 0 sidebar assertions: inside sp_eng, ZERO appearances in Private!
  const frame0 = sidebarSnapshots[0].list
  const privateSec = frame0.querySelector('[data-section="private"]')
  const spaceBox = frame0.querySelector('.bl-space[data-space="sp_eng"]')
  assert.equal(spaceBox.querySelector('.nav-btn').getAttribute('aria-expanded'), 'true')
  assert.ok(spaceBox.querySelector(`.side-page[data-page="${created.id}"]`), 'new page must render inside sp_eng on frame 0')
  assert.equal(privateSec.querySelector(`.side-page[data-page="${created.id}"]`), null, 'new page must NEVER appear in Private')

  // Server-confirmed info.areas must remain clean (unpolluted for TeamCache), while pageArea resolves to sp_eng.
  assert.equal(Object.hasOwn(sync.info.areas, created.id), false)
  assert.equal(sync.pageArea(created.id), 'sp_eng')

  // Even if an unrelated full snapshot arrives BEFORE commit finishes, page stays in sp_eng and NEVER flashes to Private!
  const remoteFull = makeFullSnapshot(makeDoc({ p0: S.base.pages.p0 }), { rev: 2, access: 1 })
  sync.apply(remoteFull)
  assert.equal(sync.pageArea(created.id), 'sp_eng')
  const afterFull = renderSidebarView(S.doc).list
  assert.ok(afterFull.querySelector(`.bl-space[data-space="sp_eng"] .side-page[data-page="${created.id}"]`))
  assert.equal(afterFull.querySelector(`[data-section="private"] .side-page[data-page="${created.id}"]`), null)
})

test('atomic commit carries createInSpace, preserves prior page draft and immediate in-flight typing, with zero move-space calls', async (t) => {
  const { sync, doc, p0 } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  // Unsynced draft on existing page P0 before clicking teamspace +.
  typing(p0, 'p0-title', () => {
    p0.title = 'Unsynced P0 Draft'
  })

  const created = newPage('')
  assert.equal(sync.createPageInSpace(created, 'sp_eng', '新建团队页面'), true)
  // Immediate fast typing on new teamspace page before debounce flush.
  typing(created, created.id + '-title', () => {
    created.title = 'Team Spec v1'
  })
  typing(created, created.id + '-b1', () => {
    created.blocks[0].html = 'Before flush body'
  })

  const calls = []
  const firstCommit = pendingResponse()
  let rev = 1
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return firstCommit.promise
    return Response.json(makeCommitAck(doc, body, ++rev, { [created.id]: 'sp_eng' }))
  }

  const flushPromise = sync.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'commit')
  assert.deepEqual(calls[0].createInSpace, { page: created.id, space: 'sp_eng' })
  assert.equal(calls[0].delta.pages.p0.title, 'Unsynced P0 Draft')
  assert.equal(calls[0].delta.pages[created.id].title, 'Team Spec v1')
  assert.equal(calls[0].versions.pages.p0, 1)
  assert.equal(calls[0].versions.pages[created.id], undefined)

  // Keep typing on the new page WHILE Commit #1 is in-flight!
  typing(S.doc.pages[created.id], created.id + '-title', () => {
    S.doc.pages[created.id].title = 'Team Spec v2'
  })
  typing(S.doc.pages[created.id], created.id + '-b1', () => {
    S.doc.pages[created.id].blocks[0].html = 'Typed while in flight'
  })

  // Resolve Commit #1 with server confirmation placing created page in sp_eng.
  firstCommit.resolve(Response.json(makeCommitAck(doc, calls[0], ++rev, { [created.id]: 'sp_eng' })))
  await flushPromise

  assert.equal(calls.some((c) => c.action === 'move-space'), false, 'must never fall back to move-space')
  assert.equal(calls.length, 2, 'follow-up typing must flush cleanly in a second commit')
  assert.equal(calls[1].createInSpace, undefined, 'follow-up commit must not re-send createInSpace')
  assert.equal(calls[1].versions.pages[created.id], 2)
  assert.equal(calls[1].delta.pages[created.id].title, 'Team Spec v2')
  assert.equal(calls[1].delta.pages[created.id].blocks[0].html, 'Typed while in flight')
  assert.equal(S.status, 'saved')
  assert.equal(sync.info.areas[created.id], 'sp_eng')
  assert.equal(S.base.pages.p0.title, 'Unsynced P0 Draft')
  assert.equal(S.base.pages[created.id].title, 'Team Spec v2')
})

test('multiple pending teamspace creates before flush partition to one createInSpace per commit so none leaks to Private', async (t) => {
  const { sync, doc } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  const p1 = newPage('Eng Page')
  const p2 = newPage('Design Page')
  assert.equal(sync.createPageInSpace(p1, 'sp_eng'), true)
  assert.equal(sync.createPageInSpace(p2, 'sp_design'), true)
  // Also attach a subpage under p2 before either commit runs.
  const p2Child = newPage('Design Child', p2.id)
  sync.change('subpage', () => {
    S.doc.pages[p2Child.id] = p2Child
  }, false, undefined, '', { create: p2Child.id })

  const calls = []
  let rev = 1
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    return Response.json(makeCommitAck(doc, body, ++rev))
  }

  await sync.flush()

  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].createInSpace, { page: p1.id, space: 'sp_eng' })
  assert.deepEqual(Object.keys(calls[0].delta.pages), [p1.id], 'commit 1 must hold back p2 and p2Child')

  assert.deepEqual(calls[1].createInSpace, { page: p2.id, space: 'sp_design' })
  assert.deepEqual(Object.keys(calls[1].delta.pages).sort(), [p2.id, p2Child.id].sort())
  assert.equal(sync.info.areas[p1.id], 'sp_eng')
  assert.equal(sync.info.areas[p2.id], 'sp_design')
  assert.equal(S.status, 'saved')
})

test('transient network error and duplicate receipt retry reuse the exact request id and createInSpace with zero duplicates', async (t) => {
  const { sync, doc } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  const created = newPage('Offline Spec')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)

  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) throw new TypeError('Failed to fetch')
    if (calls.length === 2) {
      // Simulate server already committed attempt #1 -> returns idempotent duplicate receipt!
      return Response.json({ ...makeCommitAck(doc, body, 2, { [created.id]: 'sp_eng' }), duplicate: true })
    }
    if (body.action === 'sync') {
      return Response.json(makeCommitAck(doc, { ...calls[0], access: body.access }, 2, { [created.id]: 'sp_eng' }, true))
    }
    return Response.json(makeCommitAck(doc, body, 3, { [created.id]: 'sp_eng' }))
  }

  // Attempt #1 hits network outage.
  await sync.flush()
  assert.equal(S.status, 'offline')
  assert.equal(sync.pageArea(created.id), 'sp_eng', 'page must stay in teamspace while offline')
  assert.equal(renderSidebarView(S.doc).list.querySelector(`[data-section="private"] .side-page[data-page="${created.id}"]`), null)

  // User keeps typing while offline.
  typing(S.doc.pages[created.id], created.id + '-title', () => {
    S.doc.pages[created.id].title = 'Offline Spec Revised'
  })

  // Network returns -> retry reuses exact same request ID + createInSpace, catches up, then sends revision.
  await sync.flush()

  assert.deepEqual(calls.map((c) => c.action), ['commit', 'commit', 'sync', 'commit'])
  assert.equal(calls[1].request, calls[0].request, 'retry must reuse exact idempotency request key')
  assert.deepEqual(calls[1].createInSpace, calls[0].createInSpace)
  assert.deepEqual(calls[1].delta, calls[0].delta)
  assert.equal(calls[3].createInSpace, undefined)
  assert.equal(calls[3].delta.pages[created.id].title, 'Offline Spec Revised')
  assert.equal(S.status, 'saved')
  assert.equal(sync.info.areas[created.id], 'sp_eng')
  assert.equal(S.base.pages[created.id].title, 'Offline Spec Revised')
})

for (const rejection of [
  { status: 403, error: '没有在此团队空间创建页面的权限', spacesAfter: [makeSpace('sp_eng', '研发空间', 1)] },
  { status: 404, error: '团队空间不存在', spacesAfter: [makeSpace('sp_design', '设计空间', 4)] },
]) {
  test(`hard rejection (${rejection.status}) leaves zero private page, preserves P0 draft, blocks undo resurrection, and surfaces recoverable input`, async (t) => {
    const { sync, doc, p0 } = mountSyncFixture()
    const originalFetch = globalThis.fetch
    t.after(() => {
      sync.ended = true
      clearTimeout(sync.timer)
      globalThis.fetch = originalFetch
    })

    // Unsynced draft on P0 before clicking teamspace +.
    typing(p0, 'p0-title', () => {
      p0.title = 'Preserved P0 Draft'
    })

    const created = newPage('')
    assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
    S.pageId = created.id
    typing(created, created.id + '-title', () => {
      created.title = 'Lost Space Title'
    })
    typing(created, created.id + '-b1', () => {
      created.blocks[0].html = 'Important unsaved notes'
    })

    const calls = []
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init.body))
      calls.push(body)
      if (calls.length === 1) {
        return Response.json({ error: rejection.error }, { status: rejection.status })
      }
      if (body.action === 'sync') {
        const serverDoc = makeDoc({ p0: makePage('p0', 'Existing Note', 'original body') })
        return Response.json(makeFullSnapshot(serverDoc, { rev: 1, access: 2, spaces: rejection.spacesAfter }))
      }
      return Response.json(makeCommitAck(doc, body, 2))
    }

    await sync.flush()

    // Rejected page is completely purged from doc, sidebar, pendingSpaces, and undo/redo history.
    assert.equal(S.doc.pages[created.id], undefined, 'rejected teamspace page must not remain in S.doc')
    assert.equal(S.base.pages[created.id], undefined)
    assert.equal(sync.pageArea(created.id), undefined)
    assert.equal(renderSidebarView(S.doc).list.querySelector(`.side-page[data-page="${created.id}"]`), null)

    // Prior page P0 draft survived and committed cleanly WITHOUT createInSpace or rejected page!
    assert.deepEqual(calls.map((c) => c.action), ['commit', 'sync', 'commit'])
    assert.equal(calls[2].createInSpace, undefined)
    assert.deepEqual(Object.keys(calls[2].delta.pages), ['p0'])
    assert.equal(calls[2].delta.pages.p0.title, 'Preserved P0 Draft')
    assert.equal(S.base.pages.p0.title, 'Preserved P0 Draft')
    assert.equal(S.status, 'saved')

    // Undo / Redo cannot resurrect the rejected page as a Private page!
    sync.undo()
    sync.undo(true)
    assert.equal(S.doc.pages[created.id], undefined, 'undo/redo must never resurrect rejected createInSpace page')

    // Recoverable user input modal is mounted with copy + download controls!
    assert.equal(isModal(), true, 'recovery modal must be displayed when user typed content')
    const modalText = dialogEl.textContent
    assert.match(modalText, /Lost Space Title/)
    assert.match(modalText, /Important unsaved notes/)

    const copyBtn = dialogEl.querySelectorAll('button').find((b) => b.textContent.includes('复制内容'))
    const downloadBtn = dialogEl.querySelectorAll('button').find((b) => b.textContent.includes('下载备份'))
    assert.ok(copyBtn, 'recovery modal must provide Copy button')
    assert.ok(downloadBtn, 'recovery modal must provide Download button')
    copyBtn.click()
    assert.equal(copiedTexts.length, 1)
    assert.match(copiedTexts[0], /Lost Space Title/)
    assert.match(copiedTexts[0], /Important unsaved notes/)
    downloadBtn.click()
    assert.equal(downloadedBlobs.length, 1)
    closeModal()
  })
}

test('hard rejection of an untyped blank teamspace page cleans up without opening an empty recovery modal', async (t) => {
  const { sync } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  const created = newPage('')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  S.pageId = created.id

  let step = 0
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    step++
    if (step === 1) return Response.json({ error: '团队空间不存在' }, { status: 404 })
    assert.equal(body.action, 'sync')
    const serverDoc = makeDoc({ p0: makePage('p0', 'Existing Note', 'original body') })
    return Response.json(makeFullSnapshot(serverDoc, { rev: 1, access: 2, spaces: [] }))
  }

  await sync.flush()

  assert.equal(S.doc.pages[created.id], undefined)
  assert.equal(S.status, 'saved')
  assert.equal(isModal(), false, 'blank rejected page should toast rather than open a modal')
  assert.match(toastEl.textContent, /团队空间不存在/)
})

test('409 conflict on prior page P0 bundled with valid createInSpace rebases P0 and retries both atomically', async (t) => {
  const { sync, doc, p0 } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  typing(p0, 'p0-title', () => {
    p0.title = 'Local P0 Title'
  })
  const created = newPage('New Team Page')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)

  const serverP0 = structuredClone(S.base.pages.p0)
  serverP0.blocks.push({ id: 'peer_b2', type: 'text', html: 'Peer block' })
  const headDoc = makeDoc({ p0: serverP0 })
  const head = makeFullSnapshot(headDoc, { rev: 2, access: 1 })

  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return Response.json({ error: 'version changed' }, { status: 409 })
    if (body.action === 'sync') return Response.json(head)
    return Response.json(makeCommitAck(doc, body, 3, { [created.id]: 'sp_eng' }))
  }

  await sync.flush()

  assert.deepEqual(calls.map((c) => c.action), ['commit', 'sync', 'commit'])
  assert.deepEqual(calls[2].createInSpace, { page: created.id, space: 'sp_eng' })
  assert.equal(calls[2].delta.pages.p0.title, 'Local P0 Title')
  assert.equal(calls[2].delta.pages.p0.blocks[1].html, 'Peer block')
  assert.equal(calls[2].delta.pages[created.id].title, 'New Team Page')
  assert.equal(sync.info.areas[created.id], 'sp_eng')
  assert.equal(S.status, 'saved')
})

test('undo and redo before first commit retain teamspace ownership and never leak to Private', async (t) => {
  const { sync, doc } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  const created = newPage('Undoable Team Page')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  sync.undo()
  assert.equal(S.doc.pages[created.id], undefined)
  sync.undo(true)
  assert.ok(S.doc.pages[created.id])
  assert.equal(sync.pageArea(created.id), 'sp_eng')

  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    return Response.json(makeCommitAck(doc, body, 2, { [created.id]: 'sp_eng' }))
  }

  await sync.flush()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].createInSpace, { page: created.id, space: 'sp_eng' })
  assert.equal(sync.info.areas[created.id], 'sp_eng')
})

test('offline recovery draft preserves createSpaces metadata and refuses silent fallback to Private if space is gone or downgraded', () => {
  const p0 = makePage('p0', 'Existing', 'body')
  const doc = makeDoc({ p0 })
  const versions = { pages: { p0: 1 }, dbs: {} }
  const created = newPage('Offline Team Note')
  const delta = { pages: { [created.id]: created } }
  const draft = draftOf(delta, doc, versions, 1, 5, false, { [created.id]: 'sp_eng' })
  assert.deepEqual(draft.createSpaces, { [created.id]: 'sp_eng' })

  const baseInfo = {
    ...makeIdentity([makeSpace('sp_eng', '研发空间', 4)]),
    roles: { p0: 5 },
    dbRoles: {},
    schemaLocked: {},
    records: {},
    aiBlocked: {},
  }

  // Space still valid with edit access -> ready with createSpaces preserved!
  const ready = planDraft(draft, doc, versions, baseInfo, 2, 5)
  assert.equal(ready.status, 'ready')
  assert.deepEqual(ready.createSpaces, { [created.id]: 'sp_eng' })

  // Space downgraded to viewer (role 1) -> review only (downloadable, NEVER auto-recovered as Private)!
  const downgraded = planDraft(
    draft,
    doc,
    versions,
    { ...baseInfo, spaces: [makeSpace('sp_eng', '研发空间', 1)] },
    2,
    5,
  )
  assert.equal(downgraded.status, 'review')
  assert.equal(downgraded.createSpaces, undefined)

  // Space deleted -> review only (downloadable, NEVER auto-recovered as Private)!
  const deleted = planDraft(draft, doc, versions, { ...baseInfo, spaces: [] }, 2, 5)
  assert.equal(deleted.status, 'review')
  assert.equal(deleted.createSpaces, undefined)

  // Tampered metadata -> discard!
  assert.equal(planDraft({ ...draft, createSpaces: 'bad' }, doc, versions, baseInfo, 2, 5).status, 'discard')
  assert.equal(
    planDraft({ ...draft, createSpaces: JSON.parse('{"__proto__":"sp_eng"}') }, doc, versions, baseInfo, 2, 5).status,
    'discard',
  )

  // buildCommitBody wire validation rejects invalid createInSpace shapes.
  const cursor = { since: 1, access: 5 }
  assert.throws(() =>
    buildCommitBody({
      cursor,
      delta: { pages: { p0 } },
      currentVersions: versions,
      requestId: 'req_1',
      reason: 'test',
      aiWrite: false,
      createInSpace: { page: 'p0', space: 'sp_eng' },
    }),
  )
  assert.throws(() =>
    buildCommitBody({
      cursor,
      delta: { pages: {} },
      currentVersions: versions,
      requestId: 'req_2',
      reason: 'test',
      aiWrite: false,
      createInSpace: { page: created.id, space: 'sp_eng' },
    }),
  )
  assert.throws(() =>
    buildCommitBody({
      cursor,
      delta,
      currentVersions: versions,
      requestId: 'req_3',
      reason: 'test',
      aiWrite: false,
      createInSpace: { page: created.id, space: '__proto__' },
    }),
  )
  const valid = buildCommitBody({
    cursor,
    delta,
    currentVersions: versions,
    requestId: 'req_4',
    reason: '新建团队页面',
    aiWrite: false,
    createInSpace: { page: created.id, space: 'sp_eng' },
  })
  assert.deepEqual(valid.createInSpace, { page: created.id, space: 'sp_eng' })
})

test('Team.pageScope immediately reflects pending teamspace for new page and subpage without polluting info.areas', (t) => {
  const { sync } = mountSyncFixture({ useTeam: true })
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
  })
  const created = newPage('Unsaved Team Page')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  const child = newPage('Unsaved Child', created.id)
  S.doc.pages[child.id] = child

  assert.equal(sync.pageScope(created).text, '研发空间')
  assert.equal(sync.pageScope(created).pillIcon, 'home')
  assert.equal(sync.pageScope(child).text, '研发空间')
  assert.equal(Object.hasOwn(sync.info.areas, created.id), false, 'must not mutate confirmed info.areas cache map')
})

test('offline saveDraft and checkDrafts reload recovery restores pending teamspace ownership before render and commit', async (t) => {
  const { sync, doc } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  // Step 1: Session A creates a page in sp_eng while offline and saves journal draft.
  let savedJournal = null
  const mockCache = (recoverable = async () => []) => ({
    valid: () => true,
    schedule() {},
    prune: async () => {},
    journalWrite: async (edit) => {
      savedJournal = edit
      return true
    },
    recoverable,
  })
  sync.cache = mockCache()
  const created = newPage('Offline Reload Page')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  sync.saveDraft()
  assert.ok(savedJournal, 'offline create must write journal draft')
  assert.deepEqual(savedJournal.createSpaces, { [created.id]: 'sp_eng' })
  sync.ended = true
  clearTimeout(sync.timer)

  // Step 2: Fresh Session B after reload with sp_eng still editable -> checkDrafts offers Resume.
  const sessionB = mountSyncFixture()
  t.after(() => {
    sessionB.sync.ended = true
    clearTimeout(sessionB.sync.timer)
  })
  const recoveredEntry = { ...savedJournal, tab: 'prev-tab', generation: 'g1', key: 'k' }
  sessionB.sync.cache = {
    valid: () => true,
    schedule() {},
    prune: async () => {},
    journalWrite: async () => true,
    hasDraft: async entry => entry === recoveredEntry,
    recoverable: async () => [recoveredEntry],
  }
  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (body.action === 'sync') {
      return Response.json(makeFullSnapshot(makeDoc({ p0: S.base.pages.p0 }), { rev: 1, access: 1 }))
    }
    return Response.json(makeCommitAck(doc, body, 2, { [created.id]: 'sp_eng' }))
  }

  let sawPrivateDuringRecovery = false
  let sawSpaceDuringRecovery = false
  S.render = () => {
    const view = renderSidebarView(S.doc).list
    if (view.querySelector(`[data-section="private"] .side-page[data-page="${created.id}"]`)) {
      sawPrivateDuringRecovery = true
    }
    if (view.querySelector(`.bl-space[data-space="sp_eng"] .side-page[data-page="${created.id}"]`)) {
      sawSpaceDuringRecovery = true
    }
  }

  await sessionB.sync.checkDrafts()
  assert.equal(isModal(), true, 'checkDrafts must present recovery dialog')
  const resumeBtn = dialogEl.querySelectorAll('button').find((b) => b.textContent.includes('恢复修改'))
  assert.ok(resumeBtn, 'recovery dialog must allow resuming when teamspace is still writable')
  resumeBtn.click()
  await new Promise((r) => setTimeout(r, 20))
  await sessionB.sync.flush()

  assert.equal(sawPrivateDuringRecovery, false, 'recovered teamspace page must never flash in Private')
  assert.equal(sawSpaceDuringRecovery, true, 'recovered teamspace page must appear in sp_eng immediately')
  const commitCall = calls.find((c) => c.action === 'commit')
  assert.ok(commitCall, 'resumed draft must commit')
  assert.deepEqual(commitCall.createInSpace, { page: created.id, space: 'sp_eng' })
  assert.equal(sessionB.sync.info.areas[created.id], 'sp_eng')

  // Step 3: Fresh Session C where sp_eng was deleted -> checkDrafts must NOT offer Resume (download only)!
  const sessionC = mountSyncFixture({ spaces: [] })
  t.after(() => {
    sessionC.sync.ended = true
    clearTimeout(sessionC.sync.timer)
  })
  sessionC.sync.cache = {
    valid: () => true,
    schedule() {},
    prune: async () => {},
    journalWrite: async () => true,
    hasDraft: async entry => entry === recoveredEntry,
    recoverable: async () => [recoveredEntry],
  }
  await sessionC.sync.checkDrafts()
  assert.equal(isModal(), true)
  const blockedResume = dialogEl.querySelectorAll('button').find((b) => b.textContent.includes('恢复修改'))
  const downloadBtn = dialogEl.querySelectorAll('button').find((b) => b.textContent.includes('下载草稿'))
  assert.equal(blockedResume, undefined, 'deleted teamspace draft must not allow auto-recovery into Private')
  assert.ok(downloadBtn, 'deleted teamspace draft must still be downloadable')
  closeModal()
})

test('403 rejection when P0 was also downgraded reverts P0 cleanly without infinite retry while recovering P1 input', async (t) => {
  const { sync, p0 } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  typing(p0, 'p0-title', () => {
    p0.title = 'Unauthorized P0 Edit'
  })
  const created = newPage('')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  typing(created, created.id + '-title', () => {
    created.title = 'Recoverable P1 Title'
  })

  const calls = []
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return Response.json({ error: '权限不足' }, { status: 403 })
    assert.equal(body.action, 'sync')
    const serverDoc = makeDoc({ p0: makePage('p0', 'Existing Note', 'original body') })
    return Response.json(
      makeFullSnapshot(serverDoc, {
        rev: 2,
        access: 2,
        roles: { p0: 1 },
        spaces: [makeSpace('sp_eng', '研发空间', 1)],
      }),
    )
  }

  await sync.flush()

  assert.deepEqual(calls.map((c) => c.action), ['commit', 'sync'], 'must not retry unauthorized P0 edit')
  assert.equal(S.doc.pages[created.id], undefined)
  assert.equal(S.doc.pages.p0.title, 'Existing Note', 'downgraded P0 must revert to server head')
  assert.equal(S.status, 'saved')
  assert.equal(isModal(), true)
  assert.match(dialogEl.textContent, /Recoverable P1 Title/)
  closeModal()
})

test('clicking a stale teamspace + button after role downgrade refuses creation without expanding or leaking Private page', (t) => {
  const { sync, doc, navCalls } = mountSyncFixture()
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
  })
  pref.sections['team-sp_eng'] = true
  const view = renderSidebarView(doc)
  const plusBtn = view.list.querySelector('.bl-space[data-space="sp_eng"] button[aria-label="在 研发空间 新建页面"]')
  assert.ok(plusBtn)

  // Downgrade live space role before user clicks the already-rendered button.
  sync.info.spaces = [makeSpace('sp_eng', '研发空间', 1)]
  plusBtn.click()

  assert.deepEqual(Object.keys(S.doc.pages), ['p0'])
  assert.equal(navCalls.length, 0)
  assert.equal(pref.sections['team-sp_eng'], true, 'collapsed space must remain collapsed when denied')
  assert.match(toastEl.textContent, /当前权限无法在此团队空间创建页面/)
})

test('Track B full-snapshot access bump on commit.createInSpace preserves in-flight typing and advances follow-up access cursor', async (t) => {
  const { sync, doc, p0 } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
  })

  typing(p0, 'p0-title', () => {
    p0.title = 'Prior Draft'
  })
  const created = newPage('')
  assert.equal(sync.createPageInSpace(created, 'sp_eng'), true)
  typing(created, created.id + '-title', () => {
    created.title = 'Initial Team Title'
  })

  const calls = []
  const firstCommit = pendingResponse()
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    if (calls.length === 1) return firstCommit.promise
    return Response.json(makeCommitAck(doc, body, 3, { [created.id]: 'sp_eng' }))
  }

  const flushPromise = sync.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].access, 1)
  assert.deepEqual(calls[0].createInSpace, { page: created.id, space: 'sp_eng' })

  // Keep typing on the new page while Track B commit is in-flight!
  typing(S.doc.pages[created.id], created.id + '-title', () => {
    S.doc.pages[created.id].title = 'In-Flight Team Title'
  })

  // Track B bumps access (policy=true) -> returns full:true, access:2, commit:2, areas[created.id]='sp_eng'.
  const committedDoc = makeDoc({
    p0: structuredClone(calls[0].delta.pages.p0),
    [created.id]: structuredClone(calls[0].delta.pages[created.id]),
  })
  const fullAck = {
    ...makeFullSnapshot(committedDoc, {
      rev: 2,
      access: 2,
      areas: { p0: 'mine', [created.id]: 'sp_eng' },
      roles: { p0: 5, [created.id]: 5 },
      owners: { p0: true, [created.id]: true },
      versions: { pages: { p0: 2, [created.id]: 2 }, dbs: {} },
    }),
    commit: 2,
  }
  firstCommit.resolve(Response.json(fullAck))
  await flushPromise

  assert.equal(calls.length, 2, 'follow-up typing must commit cleanly after full-snapshot access bump')
  assert.equal(calls[1].access, 2, 'follow-up commit must use bumped access cursor')
  assert.equal(calls[1].createInSpace, undefined)
  assert.equal(calls[1].delta.pages[created.id].title, 'In-Flight Team Title')
  assert.equal(sync.access, 2)
  assert.equal(sync.info.areas[created.id], 'sp_eng')
  assert.equal(S.base.pages[created.id].title, 'In-Flight Team Title')
  assert.equal(S.status, 'saved')
})

test('revoked create backup contains only typed text, never assets, links, properties or database records', async t => {
  const { sync } = mountSyncFixture()
  const originalFetch = globalThis.fetch
  t.after(() => {
    sync.ended = true
    clearTimeout(sync.timer)
    globalThis.fetch = originalFetch
    closeModal()
  })
  const p = newPage('Handwritten title')
  p.props = { secret: 'Old property' }
  p.blocks[0].html = 'Typed paragraph'
  p.blocks.push(
    { id: 'photo', type: 'image', media: { name: 'Old photo' }, caption: 'Old caption' },
    { id: 'link', type: 'page', page: 'p0', html: 'Old reference' },
    { id: 'db', type: 'database', db: 'db0', html: 'Old database' },
    { id: 'url', type: 'text', html: '/api/assets/OldAsset #/p0' },
  )
  assert.equal(sync.createPageInSpace(p, 'sp_eng'), true)
  const actions = []
  globalThis.fetch = async (_url, init) => {
    actions.push(JSON.parse(init.body).action)
    if (actions.length === 1) return Response.json({ error: '权限不足' }, { status: 403 })
    return Response.json(makeFullSnapshot(makeDoc({}), { access: 2, spaces: [] }))
  }
  await sync.flush()
  assert.deepEqual(actions, ['commit', 'sync'])
  assert.deepEqual(Object.keys(S.doc.pages), [])
  const copy = dialogEl.querySelectorAll('button').find(b => b.textContent.includes('复制内容'))
  copy.click()
  assert.deepEqual(copiedTexts, ['Handwritten title\nTyped paragraph'])
})

test('a rejected queue keeps plain words of a newly typed local child, without sending a private page', async t => {
  const { sync } = mountSyncFixture()
  const previous = globalThis.fetch
  t.after(() => { sync.ended = true; clearTimeout(sync.timer); globalThis.fetch = previous; closeModal() })
  const root = newPage('First title')
  assert.equal(sync.createPageInSpace(root, 'sp_eng'), true)
  const child = newPage('Local child title', root.id)
  child.blocks[0].html = 'Local child words'
  sync.change('subpage', () => {
    S.doc.pages[child.id] = child
    root.blocks.push({ id: 'childlink', type: 'page', page: child.id, html: '' })
  }, false)
  const actions = []
  globalThis.fetch = async (_url, init) => {
    actions.push(JSON.parse(init.body).action)
    if (actions.length === 1) return Response.json({ error: '权限不足' }, { status: 403 })
    return Response.json(makeFullSnapshot(makeDoc({}), { access: 2, spaces: [] }))
  }
  await sync.flush()
  assert.deepEqual(actions, ['commit', 'sync'])
  assert.deepEqual(Object.keys(S.doc.pages), [])
  const copy = dialogEl.querySelectorAll('button').find(b => b.textContent.includes('复制内容'))
  copy.click()
  assert.match(copiedTexts[0], /Local child title\nLocal child words/)
})
