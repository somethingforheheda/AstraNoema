import assert from 'node:assert/strict'
import test from 'node:test'
import { renderLayout } from '../../public/layouts.js'
import { addRow } from '../../public/database.js'
import { S } from '../../public/state.js'
import { workspace, newPage, newView, col, createDB } from '../../public/model.js'

test('a failed form submission keeps all fields for retry and never reports success', t => {
  class Control extends EventTarget {
    children = []
    value = ''
    hidden = false
    resetCount = 0
    constructor(name) { super(); this.tagName = name }
    setAttribute(key, value) { if (key === 'class') this.className = value }
    append(...children) { this.children.push(...children) }
    replaceChildren(...children) { this.children = children }
    querySelectorAll(names) {
      const tags = names.split(',')
      return this.descendants().filter(el=>tags.includes(el.tagName))
    }
    descendants() {
      return [this, ...this.children.flatMap(child => child instanceof Control ? child.descendants() : [])]
    }
    reset() {
      this.resetCount++
      for (const el of this.descendants()) if (el.tagName === 'input' || el.tagName === 'textarea') el.value = ''
    }
  }

  class Multiline extends Control {
    constructor() { super('textarea') }
  }
  const toast = new Control('div')
  const previous = { document: globalThis.document, Node: globalThis.Node, HTMLTextAreaElement: globalThis.HTMLTextAreaElement }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  })
  t.mock.method(globalThis, 'setTimeout', () => 0)
  globalThis.Node = Control
  globalThis.HTMLTextAreaElement = Multiline
  globalThis.document = {
    hidden: true,
    createElement: tag => tag === 'textarea' ? new Multiline() : new Control(tag),
    createElementNS: (_ns, tag) => new Control(tag),
    querySelector: key => key === '#toast' ? toast : null,
  }

  const oldState = { doc: S.doc, team: S.team, rows: S.rows, cell: S.cell }
  t.after(() => Object.assign(S, oldState))
  const doc = workspace(), host = newPage('Scratch')
  doc.pages[host.id] = host
  doc.home = host.id
  const cols = [col('title', 'Title'), col('text', 'Notes', undefined, { id: 'notes' })]
  const b = createDB(doc, host, 'Form', cols, [newView('form')])
  host.blocks = [b]
  const db = doc.dbs[b.db]
  S.doc = doc
  S.rows = new Map()
  S.team = {
    public: false, access: 1, info: { dbRoles: { [db.id]: 5 } },
    role: () => 5, canEdit: () => true, columnLocked: () => false,
    change: (_label, apply) => apply(),
  }
  const ctx = {
    b, p: host, db, cols, v: b.views[0], access: 1, locked: false, orderLocked: true,
    add: opts => addRow(ctx, opts),
  }
  const lockedForm = renderLayout(ctx)
  assert.ok(lockedForm.querySelectorAll('input,textarea,button').every(el => el.disabled))
  ctx.orderLocked = false
  const form = renderLayout(ctx)
  const banner = form.children[0]
  const title = form.descendants().find(el => el.tagName === 'input')
  const notes = form.descendants().find(el => el.tagName === 'textarea')
  function fill(el, value) {
    el.value = value
    el.dispatchEvent(new Event('input'))
  }
  const submit = () => form.onsubmit(new Event('submit', {cancelable: true}))
  fill(title, '试用记录')
  fill(notes, '第一行\n第二行')
  ctx.orderLocked = true
  submit()
  assert.equal(db.order.length, 0)
  assert.equal(form.resetCount, 0)
  assert.equal(title.value, '试用记录')
  assert.equal(notes.value, '第一行\n第二行')
  assert.equal(banner.hidden, false)
  assert.match(banner.className, /error/)
  assert.equal(toast.children.length, 0)

  // The view can also go stale between opening the form and submitting.
  ctx.orderLocked = false
  S.team.access++
  submit()
  assert.equal(db.order.length, 0)
  assert.equal(form.resetCount, 0)
  assert.equal(title.value, '试用记录')
  assert.equal(notes.value, '第一行\n第二行')
  assert.match(banner.className, /error/)

  ctx.access = S.team.access
  submit()
  assert.equal(db.order.length, 1)
  const created = doc.pages[db.order[0]]
  assert.equal(created.title, '试用记录')
  assert.equal(created.props.notes, '第一行\n第二行')
  assert.equal(form.resetCount, 1)
  assert.equal(title.value, '')
  assert.equal(notes.value, '')
  assert.match(banner.className, /success/)
  assert.equal(toast.children.length, 1)

  toast.replaceChildren()
  ctx.orderLocked = true
  fill(title, '下一条')
  submit()
  assert.equal(form.resetCount, 1)
  assert.equal(title.value, '下一条')
  assert.equal(toast.children.length, 0)
  assert.match(banner.className, /error/)
  assert.equal(db.order.length, 1)
})
