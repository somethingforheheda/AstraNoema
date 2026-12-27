// Synthetic CPU checks. Run from the project root with Node, after build:engine.
// Includes the production sync and undo code, not DOM paint, I/O or network time.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { generateWorkspace } from './dataset.ts'
import { TextIndex } from '../client/search-core.ts'

globalThis.window = globalThis
Object.defineProperty(globalThis,'localStorage',{value:{getItem:()=>null}})
globalThis.location = { pathname:'/' }
globalThis.document = {
  dispatchEvent(){},
  querySelector: selector => ({ '#pop': {firstElementChild:null}, '#tooltip': {hidden:true} })[selector] || null,
}
const built = await build({
  stdin: { contents: `export {Sync} from './client/sync.ts'
      export {S} from './public/state.js'
      export {pages,pageSearchText} from './public/model.js'`,resolveDir: process.cwd() },
  bundle:true, write:false, format:'esm',
})
const {Sync,S,pages,pageSearchText} = await import(
  'data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))
const rows = 10000
const samples = []
const median = list => [...list].sort((a,b)=>a-b)[list.length>>1]
const measured = (fn) => {
  const start = performance.now()
  fn()
  return performance.now()-start
}

for(let round = 0;round<8;round++){
  globalThis.gc?.()
  const {doc} = generateWorkspace({rows,cols:20})
  const team = new Sync()
  Object.assign(S,{team,doc,pageId:doc.home,render(){},editSerial:0})
  team.info = {roles:Object.fromEntries(Object.keys(doc.pages).map(id => [id,5])),records:{},public:false}
  team.setBaseDoc(doc)
  const p = doc.pages.r_1, old = p.title
  const sample = {}
  try {
    sample.type = measured(()=>team.change('title',()=>{p.title='Updated'},false,p,'title','page'))
    assert.equal(S.base.pages[p.id].title,old)
    S.doc.pages.r_2={...S.doc.pages.r_2,title:'Concurrent change'}
    sample.undo = measured(()=>team.undo())
    assert.equal(S.doc.pages.r_1.title,old)
    assert.equal(S.doc.pages.r_2.title,'Concurrent change')
    sample.redo = measured(()=>team.undo(true))
    assert.equal(S.doc.pages.r_1.title,'Updated')
    assert.equal(S.doc.pages.r_2.title,'Concurrent change')
    const page={id:'example',title:'Example',blocks:[],props:{},created:1,updated:1}
    sample.create = measured(()=>team.change('new',()=>{S.doc.pages[page.id]=page},false,null,'',{create:page.id}))
    assert.ok(!S.base.pages[page.id])
    assert.equal(S.doc.pages[page.id].title,'Example')
    const all=pages(S.doc), index=new TextIndex()
    const query='not-found-7319'
    sample.extract = measured(()=>{
      const batch = all.map(page=>[page.id,pageSearchText(S.doc,page)])
      index.set(batch)
    })
    sample.query = measured(()=>assert.equal(index.search(query).length,0))
    sample.prefix = measured(()=>assert.equal(index.search(query+'0').length,0))
    if(round) samples.push(sample)
  } finally {
    clearTimeout(team.timer)
  }
}
const medianMs = Object.fromEntries(Object.keys(samples[0]).map(name=>
  [name,Number(median(samples.map(sample=>sample[name])).toFixed(3))]))
console.log(JSON.stringify({rows,columns:20,samples:samples.length,medianMs}))
if (process.argv.includes('--check')) {
  for(const op of ['type','undo','redo','create','query'])
    assert.ok(medianMs[op] < 20, op+' over 20 ms CPU budget on synthetic workspace')
}
