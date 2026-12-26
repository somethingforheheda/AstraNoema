import test from 'node:test'
import assert from 'node:assert/strict'
import {spanIndex,rectangle,mergeCells,unmergeCells,transformAxis,axisPlan,moveAxisBand,colorCells,includeSpans} from '../public/cells.js'
const fixture=(): any=>({cells:[['头','b','c'],['1','2','3'],['4','5','6']],widths:[100,200,180]})
test('merge uses top left content, expands partial selections and restores editable cells',()=>{
  const t=fixture()
  mergeCells(t,rectangle(1,1,0,0))
  assert.deepEqual(t.cells,[['头','','c'],['','','3'],['4','5','6']])
  assert.equal(spanIndex(t).size,4)
  assert.deepEqual(includeSpans(t,rectangle(1,1,2,2)),rectangle(0,0,2,2))
  unmergeCells(t,rectangle(0,1))
  assert.equal(spanIndex(t).size,0)
  assert.equal(t.cells[0][0],'头')
})
test('axis edits preserve styles, anchor text and column widths',()=>{
  const t=fixture()
  mergeCells(t,rectangle(0,0,1,1))
  colorCells(t,rectangle(0,0,1,1),'blue',true)
  transformAxis(t,'col','insert',1)
  assert.equal(spanIndex(t).size,6)
  assert.equal(t.cellColors['1:2'].bg,'blue')
  assert.deepEqual(t.widths,[100,100,200,180])
  transformAxis(t,'row','delete',0)
  assert.equal(t.cells[0][0],'头')
  assert.equal(spanIndex(t).size,3)
  transformAxis(t,'col','move',0,3)
  assert.equal(t.cells[0][1],'头')
  assert.equal(t.cellColors['0:1'].bg,'blue')
  assert.deepEqual(t.widths,[180,100,100,200])
  assert.equal(spanIndex(t).size,3)
  transformAxis(t,'col','delete',1)
  assert.equal(t.cells[0][1],'头')
  transformAxis(t,'row','insert',1,0)
  assert.deepEqual(t.cells[0],t.cells[1])
})
test('malformed or overlapping table ranges never render',()=>{
  const t=fixture()
  t.merges=[rectangle(0,1,1,2),rectangle(0,0,1,1)]
  assert.throws(()=>spanIndex(t))
  t.merges=[rectangle(0,0,1234567,99999)]
  assert.throws(()=>spanIndex(t))
})
test('drag destinations are final positions after removing the source',()=>{
  const t=fixture()
  assert.deepEqual(axisPlan(t,'row'),[{start:0,end:0},{start:1,end:1},{start:2,end:2}])
  assert.equal(moveAxisBand(t,'row',0,0,2),true)
  assert.equal(moveAxisBand(t,'col',2,2,0),true)
  assert.deepEqual(t.cells,[['3','1','2'],['6','4','5'],['c','头','b']])
  assert.deepEqual(t.widths,[180,100,200])
})
function mergedBands(){
  const t:any={
    cells:Array.from({length:7},(_,i)=>Array.from({length:7},(_,j)=>i+':'+j)),
    widths:[70,80,90,100,110,120,130]
  }
  // Different rectangles link 1–2 and 2–3 on both axes. The adjacent 4–5 band stays separate.
  for(const span of [rectangle(2,0,3,0),rectangle(1,1,2,2),rectangle(0,2,0,3),rectangle(4,4,5,5)])mergeCells(t,span)
  colorCells(t,rectangle(2,0),'blue')
  colorCells(t,rectangle(5,5),'green',true)
  return t
}
test('dragging connected bands keeps all merged anchors, colors and widths',()=>{
  const t=mergedBands(),before=structuredClone(t)
  const plan=[{start:0,end:0},{start:1,end:3},{start:4,end:5},{start:6,end:6}]
  assert.deepEqual(axisPlan(t,'row'),plan)
  assert.deepEqual(axisPlan(t,'col'),plan)
  assert.equal(moveAxisBand(t,'row',1,3,3),true)
  assert.equal(moveAxisBand(t,'col',4,5,1),true)
  const order=[0,4,5,1,2,3,6]
  assert.deepEqual(t.cells,order.map(i=>order.map(j=>before.cells[i][j])))
  assert.deepEqual(t.widths,order.map(j=>before.widths[j]))
  assert.deepEqual(t.merges,[rectangle(4,0,5,0),rectangle(3,3,4,4),rectangle(0,4,0,5),rectangle(1,1,2,2)])
  assert.deepEqual(t.cellColors,{'4:0':{fg:'blue'},'2:2':{bg:'green'}})
  assert.equal(spanIndex(t).size,12)
  assert.equal(moveAxisBand(t,'col',1,2,4),true)
  assert.equal(moveAxisBand(t,'row',3,5,1),true)
  assert.deepEqual(t,before)
})
test('partial sources and drops inside another merged band leave the table untouched',()=>{
  const t=mergedBands(),before=structuredClone(t)
  for(const axis of ['row','col']){
    for(const [lo,hi,dest] of [[1,2,0],[2,3,0],[1,3,2],[4,5,2],[0,0,1],[6,6,5],
      [-1,0,2],[4,7,0],[3,1,0],[1,3,-1],[1,3,5],[1,3,1],[0,0,0.5],[0,0,NaN]]){
      assert.equal(moveAxisBand(t,axis,lo,hi,dest),false)
      assert.deepEqual(t,before)
    }
  }
})
