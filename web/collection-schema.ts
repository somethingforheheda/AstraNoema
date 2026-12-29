/** Saved personal predicates. Never persist the set of matching page IDs. */
export type CollectionRule = {
  id: string
  name: string
  term: string
  scope: 'all'|'root'|'nested'|'record'|'tree'
  parent: string
  days: 0|1|7|14|30|90
  files: 'any'|'with'|'without'
  favorite: boolean
}

const idPattern=/^[a-zA-Z0-9_-]{1,120}$/
export function isCollectionList(value:unknown):value is CollectionRule[]{
  if(!Array.isArray(value)||value.length>32)return false
  const ids=new Set<string>()
  for(const row of value){
    if(!row||typeof row.id!=='string'||!idPattern.test(row.id)||ids.has(row.id)||
      typeof row.name!=='string'||!row.name.trim()||[...row.name].length>48||
      typeof row.term!=='string'||[...row.term].length>128||
      !['all','root','nested','record','tree'].includes(row.scope)||
      !['any','with','without'].includes(row.files)||![0,1,7,14,30,90].includes(row.days)||
      typeof row.favorite!=='boolean'||typeof row.parent!=='string'||
      (row.scope==='tree'?!idPattern.test(row.parent):!!row.parent))return false
    ids.add(row.id)
  }
  return true
}
