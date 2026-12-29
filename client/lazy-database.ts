// The desktop/single-file builds keep the synchronous database implementation.
// Only the Team build uses this adapter.
import { S } from '../public/state.js'
import { btn, div, fail } from '../public/ui.js'
import type { Block, Data, Page } from './net'

type Engine = typeof import('../public/database.js')
let engine: Engine | undefined
let loading: Promise<Engine> | undefined

function load(): Promise<Engine> {
  return (loading ??= import('../public/database.js').then(mod => {
    mod.setupDB()
    return engine = mod
  }).catch(err => {
    loading = undefined
    throw err
  }))
}

export function warmDatabase(p: Page) {
  if (!engine && (p.db || p.database || p.blocks?.some(b => b.type === 'database')))
    void load().catch(() => {})
}

function pending(render: () => HTMLElement | undefined) {
  const host: HTMLElement = div('bl-db-loading', '正在加载数据库…')
  host.setAttribute('role', 'status')
  async function replace() {
    try {
      await load()
      if (!host.isConnected || S.team?.ended) return
      const node = render()
      if (!node) return host.remove()
      const focused = document.activeElement === host
      host.replaceWith(node)
      if (focused) {
        const title = node.querySelector<HTMLElement>('.db-title[contenteditable="plaintext-only"]')
        if (title) {
          title.focus({ preventScroll: true })
          getSelection()?.collapse(title, title.childNodes.length)
        }
      }
    } catch {
      if (host.isConnected) host.replaceChildren(btn('refresh', '重新加载数据库', replace, 'btn border'))
    }
  }
  void replace()
  return host
}

export function renderDatabase(p: Page, block: Block, expanded = false) {
  if (engine) return engine.renderDatabase(p, block, expanded)
  return pending(() => {
    const page = S.doc?.pages[p.id]
    const current = page?.blocks.find((b: Block) => b.id === block.id && b.db === block.db)
    if (current) return engine!.renderDatabase(page, current, expanded)
  })
}

export function refreshDatabase(id: string, hint?: Data) {
  engine?.refreshDatabase(id, hint)
}

// No gallery is mounted until the database module has loaded.
export function refreshRecordExcerpts(page: Page) {
  engine?.refreshRecordExcerpts(page)
}

export function setupDB() {
  if (engine) return
  Object.assign(S, {
    database: renderDatabase,
    clearContexts: () => {},
    context: () => undefined,
    tableController: () => undefined,
    rowProperties: (p: Page, db: { id: string }) => pending(() => {
      const row = S.doc?.pages[p.id]
      const source = S.doc?.dbs[db.id]
      if (row && source) return S.rowProperties(row, source)
    }),
    addRow: (p: Page, b: Block) => {
      void load().then(() => {
        if (S.doc.pages[p.id] === p && S.pageId === p.id && !S.team?.ended) S.addRow(p, b)
      }).catch(fail)
    },
  })
}
