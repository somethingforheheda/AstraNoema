import test from 'node:test'
import assert from 'node:assert/strict'
import {spanIndex,rectangle,mergeCells,unmergeCells,transformAxis,axisPlan,moveAxisBand,colorCells,includeSpans,serializeTableRange,parseTableClipboard,pasteTouches} from '../public/cells.js'
import {measure,showTableAxis} from '../public/table-drag.js'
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
test('measure handles zero-box <col> non-uniform widths and collapsed spanned rows',()=>{
  const block:any={
    cells:Array.from({length:4},(_,y)=>Array.from({length:3},(_,x)=>y+':'+x)),
    widths:[60,320,90],
    merges:[rectangle(0,0,1,2)]
  }
  const zeroRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0})
  const cols=block.widths.map(()=>({getBoundingClientRect:zeroRect}))
  // Simulate row 0 absorbing the full 72px merged height while empty row 1 collapses to 0px.
  const rows=[
    {children:[{}],getBoundingClientRect:()=>({left:10,top:20,right:480,bottom:92,width:470,height:72})},
    {children:[],getBoundingClientRect:()=>({left:10,top:92,right:480,bottom:92,width:470,height:0})},
    {children:[{}],getBoundingClientRect:()=>({left:10,top:92,right:480,bottom:128,width:470,height:36})},
    {children:[{}],getBoundingClientRect:()=>({left:10,top:128,right:480,bottom:164,width:470,height:36})},
  ]
  const table:any={
    getBoundingClientRect:()=>({left:10,top:20,right:480,bottom:164,width:470,height:144}),
    querySelectorAll:(sel:string)=>sel==='colgroup col'?cols:rows
  }
  assert.deepEqual(measure(table,block,'col'),[{start:0,end:2,lo:0,hi:470}])
  assert.deepEqual(measure(table,block,'row'),[
    {start:0,end:1,lo:0,hi:72},
    {start:2,end:2,lo:72,hi:108},
    {start:3,end:3,lo:108,hi:144},
  ])
})
test('showTableAxis preserves axis-open when switching directly between axis menus',t=>{
  const savedDoc=globalThis.document
  t.after(()=>{globalThis.document=savedDoc})
  const bands:any[]=[]
  globalThis.document={
    createElement:()=>{
      const el:any={className:'',style:{},setAttribute(){},remove(){const i=bands.indexOf(el);if(i>=0)bands.splice(i,1)}}
      return el
    }
  } as any
  const classes=new Set<string>()
  const root:any={
    classList:{add:(c:string)=>classes.add(c),remove:(c:string)=>classes.delete(c),contains:(c:string)=>classes.has(c)},
    querySelector:(sel:string)=>sel==='.menu-band'?bands[0]||null:null
  }
  const block=fixture()
  const rows=block.cells.map((_,y)=>({
    children:[{}],
    getBoundingClientRect:()=>({left:0,top:y*36,right:480,bottom:(y+1)*36,width:480,height:36})
  }))
  const table:any={
    parentElement:{append:(el:any)=>bands.push(el)},
    closest:(sel:string)=>sel==='.simple-table'?root:null,
    getBoundingClientRect:()=>({left:0,top:0,right:480,bottom:108,width:480,height:108}),
    querySelectorAll:()=>rows
  }
  const grip=(i:number):any=>({dataset:{track:String(i)},classList:{contains:(c:string)=>c==='row'}})
  const release0=showTableAxis(table,block,grip(0))
  assert.equal(classes.has('axis-open'),true)
  const release1=showTableAxis(table,block,grip(1))
  release0?.()
  assert.equal(bands.length,1)
  assert.equal(classes.has('axis-open'),true)
  release1?.()
  assert.equal(bands.length,0)
  assert.equal(classes.has('axis-open'),false)
})

test('ordinary table clipboard preserves embedded delimiters and a final empty record',()=>{
  const copy=(cells:string[][])=>serializeTableRange({cells},rectangle(0,0,cells.length-1,cells[0].length-1),String)
  for(const cells of [[['A\tB','说"你好"',''],['0','行一\n行二','  ']], [['A'],['']], [['a\nb']], [['\t']]]){
    assert.deepEqual(parseTableClipboard(copy(cells)).rows,cells)
  }
  assert.equal(copy([['"字面"']]),'"字面"')
  assert.deepEqual(parseTableClipboard('\uFEFF"A\rB"\t"C""D"\r\n0\r\n').rows,[['A\nB','C"D'],['0']])
  assert.deepEqual(parseTableClipboard('12" 屏幕\t1\nA\t\nB').rows,[['12" 屏幕','1'],['A',''],['B']])
  assert.equal(parseTableClipboard('"普通文字').plain,true)
  for(const bad of ['A\t"未闭合','"已闭合"多余\t1','x\0y'])assert.ok(parseTableClipboard(bad).error)
})
test('ragged clipboard only touches written coordinates including explicit empties and intersected spans',()=>{
  const rows=parseTableClipboard('1\t2\t3\n4\n5\t').rows
  const target=rectangle(2,4,4,6),touches=span=>pasteTouches(target,rows,false,span)
  assert.equal(touches(rectangle(3,5)),false)
  assert.equal(touches(rectangle(4,5)),true)
  assert.equal(touches(rectangle(3,6,4,7)),false)
  assert.equal(touches(rectangle(3,5,4,6)),true)
  assert.equal(touches(rectangle(1,3,2,4)),true)
  assert.equal(touches(rectangle(1,1)),false)
  assert.equal(pasteTouches(target,[['0']],true,rectangle(4,6)),true)
})
test('clipboard dimensions stay sparse and do not impose row or column truncation',()=>{
  const data=parseTableClipboard('x\t'.repeat(300)+'\n'.repeat(2000)+'z')
  assert.equal(data.cols,301)
  assert.equal(data.rows.length,2001)
  assert.deepEqual(data.rows.at(-1),['z'])
  assert.equal(data.rows[1].length,1)
})
