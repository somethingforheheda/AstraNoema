type Range=ReturnType<typeof rectangle>
type PendingRange=Record<keyof Range,unknown>
type Axis='row'|'col'
type Action='insert'|'delete'|'move'
type CellColors=Record<string,{fg?:string;bg?:string}>
type Table={cells:string[][];merges?:Range[];cellColors?:CellColors}
type EditableTable=Table&{widths:number[]}
type ParsedTable={error:'nul'|'quote';plain?:undefined;rows?:undefined;cols?:undefined}|
  {error?:undefined;plain:boolean;rows:string[][];cols:number}

// A simple table keeps unmerged cell coordinates even when one cell spans a rectangle.
export const cellKey=(y:number,x:number)=>y+':'+x
export const rectangle=(y:number,x:number,endY=y,endX=x)=>({
  top:Math.min(y,endY),left:Math.min(x,endX),bottom:Math.max(y,endY),right:Math.max(x,endX)
})
export const multipleCells=(r:Range)=>r.top!==r.bottom||r.left!==r.right
export const intersects=(a:Range,b:Range)=>a.top<=b.bottom&&a.bottom>=b.top&&a.left<=b.right&&a.right>=b.left
export function eachCell(r:Range,fn:(y:number,x:number)=>void){
  for(let y=r.top;y<=r.bottom;y++)for(let x=r.left;x<=r.right;x++)fn(y,x)
}
// Clipboard ranges and restored tables have not been validated at this point.
const integerRange=(r:PendingRange):r is Range=>[r.top,r.left,r.bottom,r.right].every(Number.isSafeInteger)
export function spanIndex(b:{cells:string[][];merges?:PendingRange[]}){
  const map=new Map<string,Range>()
  for(const region of b.merges||[]){
    if(!integerRange(region))throw Error('无效的合并区域')
    const {top,left,bottom,right}=region
    if(top<0||left<0||bottom<top||right<left||
         bottom>=b.cells.length||right>=b.cells[0].length||!multipleCells(region))throw Error('无效的合并区域')
    eachCell(region,(y,x)=>{
      const k=cellKey(y,x)
      if(map.has(k))throw Error('合并区域重叠')
      map.set(k,region)
    })
  }
  return map
}
export function includeSpans(b:Table,box:Range){
  let r=box
  let changed=true
  while(changed){
    changed=false
    for(const span of b.merges||[]){
      if(!intersects(r,span))continue
      if(span.top<r.top||span.bottom>r.bottom||span.left<r.left||span.right>r.right){
        r={top:Math.min(r.top,span.top),left:Math.min(r.left,span.left),
          bottom:Math.max(r.bottom,span.bottom),right:Math.max(r.right,span.right)}
        changed=true
      }
    }
  }
  return r
}
export function unmergeCells(b:Table,box:Range){
  if(b.merges)b.merges=b.merges.filter(r=>!intersects(r,box))
}
export function mergeCells(b:Table,box:Range){
  const r=includeSpans(b,box)
  if(!multipleCells(r))return
  unmergeCells(b,r)
  eachCell(r,(y,x)=>{if(y!==r.top||x!==r.left)b.cells[y][x]=''})
  ;(b.merges??=[]).push(r)
}
export function colorCells(b:Table,box:Range,color:string,bg=false){
  if(!color&&!b.cellColors)return
  const colors=b.cellColors??={}
  eachCell(box,(y,x)=>{
    const key=cellKey(y,x)
    if(!color)delete colors[key]
    else (colors[key]??={})[bg?'bg':'fg']=color
  })
}
const axisLength=(b:Table,axis:Axis)=>axis==='row'?b.cells.length:b.cells[0].length
// A span ties all indices it covers together, even if the next span is in a different column or row.
export function axisPlan(b:Table,axis:Axis): Array<{start:number,end:number}>{
  const row=axis==='row',ends=Array.from({length:axisLength(b,axis)},(_,i)=>i)
  for(const span of b.merges||[]){
    const start=row?span.top:span.left
    ends[start]=Math.max(ends[start],row?span.bottom:span.right)
  }
  const plan=[]
  let start=0,end=0
  for(let i=0;i<ends.length;i++){
    end=Math.max(end,ends[i])
    if(i===end){plan.push({start,end});start=i+1}
  }
  return plan
}
// Source endpoints are inclusive. The destination is the first index after removal.
export function moveAxisBand(b:EditableTable,axis:Axis,fromStart:number,fromEnd:number,destStart:number){
  if((axis!=='row'&&axis!=='col')||![fromStart,fromEnd,destStart].every(Number.isSafeInteger))return false
  const length=axisLength(b,axis),count=fromEnd-fromStart+1
  if(fromStart<0||count<1||fromEnd>=length||destStart<0||destStart>length-count||destStart===fromStart)return false
  const plan=axisPlan(b,axis)
  const boundary=(i:number)=>i===length||plan.some(group=>group.start===i)
  const before=destStart>fromStart?destStart+count:destStart
  if(!boundary(fromStart)||!boundary(fromEnd+1)||!boundary(before))return false
  editAxis(b,axis,'move',destStart,fromStart,count)
  return true
}
export function transformAxis(b:EditableTable,axis:Axis,action:Action,index:number,from=-1){
  editAxis(b,axis,action,index,from,1)
}
// Apply the same coordinate transformation to cells, colors, widths and ranges.
function editAxis(b:EditableTable,axis:Axis,action:Action,index:number,from:number,count:number){
  const row=axis==='row',lo=row?'top':'left',hi=row?'bottom':'right'
  const n=b.cells[0].length,length=axisLength(b,axis)
  let indices=Array.from({length},(_,i)=>i)
  const duplicate=action==='insert'&&from>=0
  if(action==='insert')indices.splice(index,0,-1)
  else if(action==='delete'){
    if(length<=1)throw Error('表格至少保留一个单元格')
    indices.splice(index,1)
  }else if(action==='move'){
    const moved=indices.splice(from,count)
    indices=indices.slice(0,index).concat(moved,indices.slice(index))
  }else throw Error('未知表格操作')
  const map=Array<number>(length).fill(-1)
  indices.forEach((old,i)=>{if(old>=0)map[old]=i})
  const colors:CellColors={}
  for(const [key,value] of Object.entries(b.cellColors||{})){
    const [y,x]=key.split(':').map(Number),old=row?y:x
    const next=map[old]
    if(next>=0)colors[row?cellKey(next,x):cellKey(y,next)]={...value}
    if(duplicate&&old===from)colors[row?cellKey(index,x):cellKey(y,index)]={...value}
  }
  const merges=[]
  for(const span of b.merges||[]){
    const start=span[lo],end=span[hi]
    if(action==='delete'&&start===index&&end>start){
      const {top,left}=span
      b.cells[top+Number(row)][left+Number(!row)]=b.cells[top][left]
      const old=b.cellColors?.[cellKey(top,left)]
      if(old)colors[cellKey(top,left)]={...old}
    }
    const kept=map.slice(start,end+1).filter(i=>i>=0)
    if(!kept.length)continue
    const min=Math.min(...kept),max=Math.max(...kept)
    if(action==='move'&&kept.some((i,k)=>i!==min+k))continue
    if(duplicate&&start===from&&end===from)merges.push({...span,[lo]:index,[hi]:index})
    const next={...span,[lo]:min,[hi]:max}
    if(multipleCells(next))merges.push(next)
  }
  if(row)b.cells=indices.map(i=>i>=0?b.cells[i]:duplicate?[...b.cells[from]]:Array<string>(n).fill(''))
  else{
    b.widths=indices.map(i=>i>=0?b.widths[i]:b.widths[duplicate?from:Math.max(0,index-1)]||160)
    b.cells=b.cells.map(r=>indices.map(i=>i>=0?r[i]:duplicate?r[from]:''))
  }
  // A cloned axis inside a span extends the original. Never leave a second
  // copy of its anchor text hidden behind the merge.
  if(duplicate)for(const span of merges){
    if(span[lo]<index&&index<span[hi]){
      if(row)b.cells[index].fill('',span.left,span.right+1)
      else for(let y=span.top;y<=span.bottom;y++)b.cells[y][index]=''
    }
  }
  b.merges=merges;b.cellColors=colors
}

// A single ordinary cell is plain text. Tabs and embedded line breaks need
// TSV quoting even when the selection contains only one cell.
export function serializeTableRange(b:Table,r:Range,toPlain:(html:string)=>string){
  const spans=spanIndex(b),lines=[]
  const single=!multipleCells(r)
  for(let y=r.top;y<=r.bottom;y++){
    const fields=[]
    for(let x=r.left;x<=r.right;x++){
      const span=spans.get(cellKey(y,x))
      const s=span&&(span.top!==y||span.left!==x)?'':toPlain(b.cells[y][x]).replace(/\r\n?/g,'\n')
      // A final empty record must be distinguishable from an Excel line ending.
      const trailing=!s&&!single&&y===r.bottom&&r.left===r.right
      fields.push(trailing||/[\t\n]/.test(s)||!single&&s.includes('"')?'"'+s.replace(/"/g,'""')+'"':s)
    }
    lines.push(fields.join('\t'))
  }
  return lines.join('\r\n')
}

// Missing fields in a short row are outside the write set. Treat a merged
// cell as a single target, even if the paste only touches its lower edge.
export function pasteTouches(region:Range,rows:string[][],fill:boolean,box:Range){
  if(!intersects(region,box))return false
  if(fill)return true
  const first=Math.max(region.top,box.top),last=Math.min(region.bottom,box.bottom)
  for(let y=first;y<=last;y++)if(region.left+rows[y-region.top].length>box.left)return true
  return false
}

// Keep ragged input sparse until the destination has been checked. In
// particular, a missing field and an explicitly empty field are distinct.
export function parseTableClipboard(raw:string):ParsedTable{
  if(raw.includes('\0'))return {error:'nul'}
  if(!/[\t\r\n]/.test(raw))return {plain:true,rows:[[raw]],cols:1}
  const text=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const rows:string[][]=[]
  let fields:string[]=[],cols=0,i=0
  while(i<text.length){
    if(text[i]==='"'){
      let value=''
      i++
      for(;;){
        const end=text.indexOf('"',i)
        if(end<0)return {error:'quote'}
        value+=text.slice(i,end)
        i=end+1
        if(text[i]!=='"')break
        value+='"'
        i++
      }
      if(i<text.length&&text[i]!=='\t'&&text[i]!=='\n')return {error:'quote'}
      fields.push(value)
    }else{
      const start=i
      while(i<text.length&&text[i]!=='\t'&&text[i]!=='\n')i++
      fields.push(text.slice(start,i))
    }
    if(text[i++]==='\t'){
      if(i<text.length)continue
      fields.push('')
    }
    rows.push(fields)
    cols=Math.max(cols,fields.length)
    fields=[]
  }
  return {plain:false,rows,cols}
}
