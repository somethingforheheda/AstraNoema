// A detached conversion plan keeps the preview and the eventual write
// identical. Paths, headers and cell values exist in memory only.
import type {Column,Database,NotebookDoc,Page,TeamPerson} from './types.js'
import type {CsvOrigin,MigrationWarning,ParsedCsvTable} from './migration.js'
import {clone,col,createDB,empty,markdownFence,newPage,personMatcher,tagTypes,workspace,invalidateDB} from './model.js'
import {markdownLoss,parseCSVCellValue} from './migration.js'
import {receiptDigest} from './import-receipt.js'

type Issue=MigrationWarning['kind']|'image'|'skipped'|'number'|'precision'|'date'|'end'|'minute'|'check'|'person'|'option'
export type ImportIssue={path:string,line:number,kind:Issue,column?:number,sample?:string}
export type Diagnostics={count:number,issues:ImportIssue[]}
export type CSVMapping={name:string,type:string,target:string}
type Options={people:readonly TeamPerson[],allowNew:boolean,readOnly:readonly string[]}
type Sheet=ParsedCsvTable&{origin:CsvOrigin}
export type CSVPlan=Diagnostics&{
  host?:Page,db:Database,records:Page[],columns:(Column|null)[],lines:number[],existing:boolean,
}
export const issueLabels:Record<Issue,[string,string]>={
  heading:['四级及更深的标题转为三级标题','Headings below level 3 become level 3'],
  depth:['缩进超过八层，保留到第八层','Indentation is limited to eight levels'],
  fence:['代码围栏未闭合，余下文字转为代码块','The unclosed code fence turns the remaining text into code'],
  image:['图片使用外部地址，访问时会从原站加载','This image will load from its original site when viewed'],
  unresolved:['找不到本地文件，保留链接文字','Local file not found. Keep the link text'],
  ambiguous:['有同名记录，正文保留为独立页面','Ambiguous record. Keep its text on a separate page'],
  header:['列名为空、重复或包含首尾空格，已调整名称','Empty, duplicate or padded header renamed'],
  skipped:['此列会跳过','This column will be skipped'],
  number:['无法转为数字，保留空值','Invalid number. Leave blank'],
  precision:['转为数字会改变前导零或精度','Number conversion changes leading zeros or precision'],
  date:['无法识别日期，保留空值','Invalid date. Leave blank'],
  'plain-date':['日期格式不统一，整列保留为文本','Mixed date formats. Keep the column as text'],
  end:['日期范围不完整，仅保留开始日期','Incomplete date range. Keep only the start date'],
  minute:['时间精度或时区信息会变化','Time precision or time zone information will change'],
  check:['无法识别，按未勾选处理','Unknown checkbox value. Treat as unchecked'],
  person:['只关联可唯一识别的成员','Only link uniquely matched members'],
  option:['无权新增选项，仅保留已有选项','Only existing options can be used'],
}
const maxIssues=120
function issue(report:Diagnostics,entry:ImportIssue){
  report.count++
  if(report.issues.length<maxIssues)report.issues.push(entry)
}
export function checkMarkdown(report:Diagnostics,path:string,source:string,body:string){
  if(/\.txt$/i.test(path))return
  const first=source.slice(0,source.length-body.length).split(/\r\n?|\n/).length
  let fence='',opening=0
  for(const [index,line] of body.split(/\r\n?|\n/).entries()){
    const marker=markdownFence(line,fence)
    if(marker){
      if(!fence)opening=index+first
      fence=fence?'':marker
      continue
    }
    if(fence)continue
    const reduced=markdownLoss(line)
    if(reduced)issue(report,{path,line:first+index,kind:reduced})
    const linked=line.trim().match(/^(!?)\[[^\]]*\]\(([^)]+)\)$/)
    if(!linked)continue
    const url=linked[2]
    if(!/^(https?:|mailto:|#)/i.test(url))issue(report,{path,line:first+index,kind:'unresolved'})
    else if(linked[1]&&/^https:\/\//i.test(url))
      issue(report,{path,line:first+index,kind:/\/api\/assets\/[a-f0-9]{64}(?:[?#]|$)/i.test(url)?'unresolved':'image'})
  }
  if(fence)issue(report,{path,line:opening,kind:'fence'})
}
function conversionLoss(c:Column,text:string,value:unknown):Issue|undefined{
  const clean=text.trim()
  if(!clean)return
  if(c.type==='number'){
    if(typeof value!=='number')return 'number'
    if(/^[-+]?0\d/.test(clean)||Number.isInteger(value)&&!Number.isSafeInteger(value))return 'precision'
  }
  if(c.type==='date'){
    if(!value)return 'date'
    if(/(?:→|～|至|\s-\s)/.test(clean)&&typeof value==='string')return 'end'
    if(/\d:\d\d:|\d(?:Z|[+-]\d\d:?\d\d)$/i.test(clean))return 'minute'
  }
  if(c.type==='check'&&value===false&&!/^(0|false|n|no|否|未完成|未勾选|unchecked|☐)$/i.test(clean))return 'check'
}
export function planCSV(path:string,sheet:Sheet,fields:readonly CSVMapping[],target:Database|undefined,options:Options):CSVPlan{
  const doc=workspace()
  const host=target?undefined:newPage(path.replace(/\.[^.]*$/,''),null,{database:true,full:true})
  if(host){
    doc.pages[host.id]=host
    host.blocks=[createDB(doc,host,host.title,[])]
  }
  const db=target?clone(target):doc.dbs[host!.blocks[0].db!]
  const taken=new Set(db.columns.map(c=>c.name))
  const columns=fields.map((f,i)=>{
    if(f.target==='skip')return null
    if(f.target){
      const match=db.columns.find(c=>c.id===f.target)
      if(!match||options.readOnly.includes(match.id))throw Error('列权限已变化')
      return match
    }
    if(!options.allowNew)throw Error('无权新增列')
    const base=f.name||sheet.top[i]
    let name=base,n=2
    while(taken.has(name))name=base+' '+n++
    taken.add(name)
    const created=col(!target&&!i?'title':f.type==='title'?'text':f.type,name)
    db.columns.push(created)
    return created
  })
  const {origin}=sheet
  const plan:CSVPlan={db,host,records:[],columns,count:0,issues:[],lines:origin.lines,existing:!!target}
  const people=personMatcher(options.people)
  const allowed=columns.map(c=>c&&!options.allowNew&&tagTypes.includes(c.type)?new Set(c.options?.map(o=>o.name)):null)
  columns.forEach((c,i)=>{
    const raw=origin.headers[i]||''
    if(raw!==sheet.top[i])issue(plan,{path,line:origin.heading,column:i+1,kind:'header',sample:raw.slice(0,80)})
    if(!c)issue(plan,{path,line:origin.heading,column:i+1,kind:'skipped',sample:sheet.top[i].slice(0,80)})
  })
  // Match row defaults without publishing a dirty database index while
  // the user is still choosing a column mapping.
  const defaults=db.columns.filter(c=>c.type==='status'&&c.options?.length&&!options.readOnly.includes(c.id))
  for(const [index,cells] of sheet.rows.entries()){
    const record=newPage('',db.page,{db:db.id,num:++db.seq})
    db.order.push(record.id)
    for(const c of defaults)record.props[c.id]=c.options![0].name
    cells.forEach((raw,i)=>{
      const c=columns[i]
      if(!c)return
      const person=c.type==='person'?people(raw):undefined
      let value:unknown=person?person.ids:parseCSVCellValue(doc,c,raw,{add:options.allowNew})
      let kind:Issue|undefined=person?.unmatched?'person':conversionLoss(c,raw,value)
      const choices=allowed[i]
      if(choices&&!empty(value)){
        const requested=Array.isArray(value)?value:[value]
        const accepted=requested.filter(v=>choices.has(v))
        if(accepted.length!==requested.length)kind='option'
        value=c.type==='multi'?accepted:accepted[0]||''
      }
      if(kind)issue(plan,{path,line:origin.lines[index],column:i+1,kind,sample:raw.slice(0,80)})
      if(c.type==='title')record.title=String(value??'')
      else if(empty(value))delete record.props[c.id]
      else record.props[c.id]=value
    })
    plan.records.push(record)
  }
  return plan
}
export function applyCSV(doc:NotebookDoc,plan:CSVPlan,db?:Database){
  if(db){
    for(const [i,c] of plan.db.columns.entries()){
      const previous=db.columns[i]
      if(!previous)db.columns.push(c)
      else if(previous.options?.length!==c.options?.length)previous.options=c.options
    }
    db.seq=plan.db.seq
    for(const p of plan.records)db.order.push(p.id)
  }else if(plan.host){
    doc.dbs[plan.db.id]=plan.db
    doc.pages[plan.host.id]=plan.host
    if(!doc.home)doc.home=plan.host.id
  }
  for(const p of plan.records)doc.pages[p.id]=p
  invalidateDB(db||plan.db,doc)
}
export function mappingProof(plan:CSVPlan){
  return receiptDigest(plan.columns.map(c=>c?[plan.existing?c.id:'',c.name,c.type]:null))
}
// Ignore server-maintained timestamps, but detect a moved or edited target.
// Canonical key order keeps identical Python and Rust projections equivalent.
export function outputProof(pages:readonly Page[]){
  const ordered=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(ordered)
    if(value&&typeof value==='object')return Object.keys(value).sort().map(k=>[k,ordered((value as Record<string,unknown>)[k])])
    return value
  }
  return receiptDigest(pages.map(p=>[p.id,p.parent,p.db||'',p.title,ordered(p.blocks),ordered(p.props)]))
}
