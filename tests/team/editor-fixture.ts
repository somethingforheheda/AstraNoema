import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { build } from 'esbuild'
import type { ComponentDOM } from './client.test.ts'

export type SentDelta = {
  pages?: Record<string, { id: string; db?: string; title: string; props: Record<string, unknown>; parent?: string }>
  dbs?: Record<string, { order: string[] }>
}

// Compile the production handlers once. Each scenario gets its own team,
// state and transport. The real menu and dialog callbacks run against componentDOM.
const built = await build({
  stdin: {
    contents: `
    export { S } from './public/state.js'
    export { pref, closeModal, dismiss } from './public/ui.js'
    export { search, setupNav, canPlacePage } from './public/navigation.js'
    export { templateGallery } from './public/templates.js'
    export { renderBlocks } from './public/editor.js'
    export { pointOffset } from './public/rich.js'
    export { createEditorStructure } from './public/editor-structure.js'
    export { settings as viewSettings } from './public/views.js'
    export { newPage, createDB, col, newView, block, row, dayKey, types } from './public/model.js'
    export { editCell, propertySettings, chooseColumnType } from './public/properties.js'
    export { setupTransfer } from './public/transfer.js'
    export { pageHistory } from './public/history.js'
    export { team } from './client/team.ts'
    export { config } from './client/net.ts'
    export { chooser, dialogRead, tabBox, write } from './client/widgets.ts'
    export { openSettings, createWorkspaceDialog } from './client/settings.ts'
  `,
    resolveDir: process.cwd(),
  },
  define: { __BL_SEARCH_MODULE__: '"/search.js"' },
  external: ['/math.js'],
  loader: { '.css': 'empty' },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'app',
})
const script = new Script(built.outputFiles[0].text + ';app')

export function editorFixture({ makeEl, allNodes, textOf }: ComponentDOM) {
  document.documentElement.setAttribute('data-still', '')
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  const el = (tag: string) => {
    const node = makeEl(tag)
    Object.defineProperties(node, {
      firstChild: { get: () => node.children[0] },
      firstElementChild: { get: () => node.children[0] },
      childNodes: { get: () => node.children },
      parentNode: { get: () => node.parentElement },
      childElementCount: { get: () => node.children.length },
    })
    node.getClientRects = () => [node.getBoundingClientRect()]
    node.contains = (child: Node) => allNodes(node).includes(child)
    node.matches = (sel: string) => sel.startsWith('.') && node.classList.contains(sel.slice(1))
    node.closest = (sel: string) => (sel === '#dialog' && dialog.contains(node) ? dialog : null)
    // These fixtures contain plain text, with no HTML markup.
    Object.defineProperty(node, 'innerHTML', {
      get: () => node.textContent || textOf(node),
      set: (value: string) => {
        node.textContent = value
        if (tag === 'template') node.content = { childNodes: [{ nodeType: 3, data: value }] }
      },
    })
    return node
  }
  const dialog = el('div'),
    popup = el('div')
  const find = (root: HTMLElement, name: string) => allNodes(root).find((node) => node.classList?.contains(name))
  const button = (label: string, root = dialog) => {
    const b = allNodes(root).find((node) => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === label)
    assert.ok(b, 'Expected ' + label + ' in ' + textOf(root).slice(0, 260))
    return b
  }
  const originalQuery = document.querySelector
  const isTag = (tag: string) => ({ [Symbol.hasInstance]: (node?: HTMLElement) => node?.tagName === tag })
  type Body = {
    action: string
    name?: string
    rev?: number
    latest?: boolean
    since?: number
    access?: number
    delta?: SentDelta
  }
  function fixture(reply: (body: Body) => object = () => ({}), sync = false) {
    dialog.replaceChildren()
    popup.replaceChildren()
    const browser = {
      window: Object.assign(window, { setTimeout, clearTimeout }),
      ...window,
      document: Object.assign(document, {
        createElement: el,
        createDocumentFragment: () => el('fragment'),
        querySelector: (s: string) =>
          s === '#dialog'
            ? dialog
            : s === '#pop'
              ? popup
              : s === '#pop > .popover'
                ? popup.firstElementChild
                : s === '#dialog .modal'
                  ? find(dialog, 'modal')
                  : originalQuery(s),
      }),
      location: { pathname: '/', hash: '', origin: 'https://fixture.test' },
      matchMedia,
      localStorage,
      Node,
      Element: Node,
      HTMLElement: Node,
      Range: class {},
      HTMLInputElement: isTag('INPUT'),
      HTMLTextAreaElement: isTag('TEXTAREA'),
      MutationObserver: class {
        observe() {}
        disconnect() {}
        takeRecords() {
          return []
        }
      },
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      getComputedStyle: () => ({ opacity: '1' }),
      navigator: { language: 'zh' },
      crypto,
      structuredClone,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      queueMicrotask,
      AbortController,
      Event,
      CustomEvent,
      performance,
      File,
      Blob,
      DOMException,
      CSS: { escape: String },
      fetch: async (_url: string, init: RequestInit) => Response.json(await reply(JSON.parse(String(init.body)))),
    }
    const app = script.runInNewContext(browser, { displayErrors: false })
    const { S, team, pref, newPage } = app
    pref.lang = 'zh'
    const page = newPage('Live')
    const doc = { schema: 1, name: 'First', pages: { [page.id]: page }, dbs: {}, favorites: [], home: page.id }
    const info = {
      user: { id: 'me', name: 'Owner', kind: 'owner' },
      workspace: { id: 'work', name: 'First', isPrimary: true },
      roles: { [page.id]: 5 },
      records: {},
      people: [],
      public: false,
      canCreate: true,
      aiBlocked: {},
      dbRoles: {},
      schemaLocked: {},
      readOnly: {},
      owners: {},
      areas: {},
      rules: {},
    }
    Object.assign(S, { doc, team, base: structuredClone(doc), rev: 2, pageId: page.id, status: 'saved' })
    team.info = info
    team.versions = { pages: { [page.id]: 2 }, dbs: {} }
    if (!sync) Object.assign(team, { searchIndex: undefined, change: (_label: string, apply: () => void) => apply() })
    return { ...app, page, doc, info, browser }
  }
  return { fixture, tick, button, el, find, dialog, popup, allNodes, textOf }
}
