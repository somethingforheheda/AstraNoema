import test from 'node:test'
import assert from 'node:assert/strict'
import { workspace, newPage, validateDoc } from '../../public/model.js'

Object.defineProperty(globalThis,'localStorage',{value:{getItem:()=>null},configurable:true})
const { TEMPLATES, applyTemplate } = await import('../../public/templates.js')
const { simpleData } = await import('../../public/simple.js')

test('reading notes render a complete table both in place and on a new page', () => {
  for (const inPlace of [false,true]) {
    const doc=workspace(), target=inPlace?newPage('existing title'):null
    if (target) doc.pages[target.id]=target
    const page=applyTemplate(doc,target,'reading')
    if (target) {
      assert.equal(page,target)
      assert.equal(page.title,'existing title')
    }
    const table=page.blocks.find(b=>b.type==='table')
    assert.ok(table)
    assert.equal(table.header,true)
    assert.deepEqual(table.widths,simpleData(2,3).widths)
    assert.deepEqual(table.cells.map(r=>r.length),[3,3])
    const stored=validateDoc(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(stored.pages[page.id].blocks,page.blocks)
  }
})

test('all built-in templates create workspaces that survive validation and a JSON round trip', () => {
  for (const template of TEMPLATES) {
    const doc=workspace()
    const page=applyTemplate(doc,null,template.id)
    const loaded=validateDoc(JSON.parse(JSON.stringify(doc)))
    assert.equal(loaded.pages[page.id].title,page.title,template.id)
    assert.equal(page.blocks.some(b=>b.type==='database'),template.hasDb,template.id)
    for (const db of Object.values(loaded.dbs)) {
      assert.equal(db.page,page.id,template.id)
      for (const id of db.order) assert.equal(loaded.pages[id].db,db.id,template.id)
    }
  }
})
