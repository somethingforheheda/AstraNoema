import type {Column,Database,FilterRule,SortRule,View} from './types.js'
// Simple choice filters are stored as ordinary predicates. Multiple options on
// the same property match *any* selected value; an exclusion must reject *all*.
// Existing advanced groups keep their own logic, even on the same property.
import {activeFilters,clone,column,same,tagTypes} from './model.js'

type FilterState={filters:FilterRule[];logic:'and'|'or';sorts:SortRule[]}
type Draft={base:FilterState;state:FilterState}
type FilterContext={
  db:Database; p:{id:string;showcase?:boolean}; b:{id:string}
  v:View&Required<Pick<View,'filters'|'sorts'>>
  configLocked?:boolean; filterUser?:string; personalFilters?:FilterState|null
}

const includes = ['eq','contains']
const excludes = ['neq','excludes']

export function choiceFilter(c:Pick<Column,'id'>,op:string,values:Iterable<string>):FilterRule|null{
  const rules=[...new Set(values)].map(value=>({col:c.id,op,value}))
  if(!rules.length)return null
  if(rules.length===1)return rules[0]
  return {quick:true,logic:excludes.includes(op)?'and':'or',filters:rules}
}

export function singleProperty(db:Database,rule:FilterRule|null):Column|null{
  if(!rule)return null
  if(!rule.filters)return column(db,rule.col)||null
  const first=rule.filters[0]
  if(!rule.quick||!first||!rule.filters.every(r=>!r.filters&&r.col===first.col&&r.op===first.op))return null
  const c=column(db,first.col)
  if(!c||(!tagTypes.includes(c.type)&&c.type!=='person'))return null
  if(typeof first.op!=='string')return null
  if(rule.logic==='or'?!includes.includes(first.op):!excludes.includes(first.op))return null
  return c
}
export function choiceValues(rule:FilterRule){
  return (rule.filters||[rule]).map(r=>r.value).filter(v=>v!==null&&v!==undefined&&v!=='')
}

export function filterState(view:Pick<View,'filters'|'logic'|'sorts'>):FilterState{
  const filters=activeFilters(view.filters)
  return {filters,logic:filters.length>1&&view.logic==='or'?'or':'and',sorts:view.sorts||[]}
}

// All normal commands keep the real view object. Querying rows and creating
// rows use the effective filters without mutating the shared database page.
export function filteredView(ctx:FilterContext){
  return ctx.personalFilters?{...ctx.v,...ctx.personalFilters}:ctx.v
}
export function filterKey(ctx:FilterContext){
  // Never persist a public URL or share credential in a preference key.
  const scope=(globalThis.boundlessPath||'').match(/^\/w\/[\w-]+(?=\/|$)/)?.[0]||''
  return scope
    ?JSON.stringify([scope,ctx.filterUser||'',ctx.p.id,ctx.db.id,ctx.b.id,ctx.v.id])
    :JSON.stringify([ctx.filterUser||'',ctx.p.id,ctx.db.id,ctx.b.id,ctx.v.id])
}

function valid(db:Database,rules:unknown,depth=0):boolean{
  return depth<=3&&Array.isArray(rules)&&rules.every((f:FilterRule)=>{
    if(!f||typeof f!=='object')return false
    if(f.filters)return valid(db,f.filters,depth+1)
    const c:Column|undefined=column(db,f.col)
    if(!c||typeof f.op!=='string')return false
    if(tagTypes.includes(c.type)&&f.value&&[...includes,...excludes].includes(f.op))
      return Array.isArray(c.options)&&c.options.some(opt=>opt.name===f.value)
    return true
  })
}

// A temporary filter is specific to an authenticated user, this tab, this
// database block and this view. Nothing is written to notes by a personal edit.
// Discard stale drafts after a shared change, a schema change or loss of access.
const local=new Map<string,Draft>()
const draftKey=(ctx:FilterContext)=>'boundless:filters:1:'+filterKey(ctx)
function load(key:string):Draft|null|undefined{
  if(local.has(key))return local.get(key)
  try{return JSON.parse(sessionStorage.getItem(key)??'null')}catch{return null}
}
function store(key:string,draft:Draft|null){
  if(draft)local.set(key,draft)
  else local.delete(key)
  try{
    if(draft)sessionStorage.setItem(key,JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  }catch{ /* Memory remains available when storage is disabled. */ }
}
// Reader changes are ephemeral. Key by the mounted view object so an ACL
// refresh or new share never recovers another viewer's search or filters.
const readerFilters=new WeakMap<View,Draft>()
export function canBrowse(ctx:FilterContext){
  return !ctx.configLocked||!!(ctx.p.showcase&&ctx.v.presentation&&ctx.v.showToolbar)
}
export function attachFilters(ctx:FilterContext,user:string|null|undefined){
  ctx.filterUser=user||''
  ctx.personalFilters=null
  if(ctx.configLocked&&canBrowse(ctx)){
    const draft=readerFilters.get(ctx.v)
    if(draft&&same(draft.base,filterState(ctx.v))&&valid(ctx.db,draft.state.filters)&&
      draft.state.sorts.every(s=>column(ctx.db,s.col)))ctx.personalFilters=clone(draft.state)
    else readerFilters.delete(ctx.v)
    return
  }
  if(!user)return
  const key=draftKey(ctx),draft=load(key)
  if(!draft)return
  if(ctx.configLocked||!same(draft.base,filterState(ctx.v))||!valid(ctx.db,draft.state?.filters)||
     !Array.isArray(draft.state.sorts)||draft.state.sorts.some(s=>!s||!column(ctx.db,s.col))){
    store(key,null)
    return
  }
  ctx.personalFilters=clone(draft.state)
}
export function keepFilters(ctx:FilterContext,proposed:Partial<FilterState>|null){
  if(!canBrowse(ctx)||(!ctx.configLocked&&!ctx.filterUser))return
  const base=filterState(ctx.v)
  const state=proposed&&filterState({...filteredView(ctx),...proposed})
  ctx.personalFilters=state&&!same(state,base)?clone(state):null
  if(ctx.configLocked){
    if(ctx.personalFilters)readerFilters.set(ctx.v,{base,state:ctx.personalFilters})
    else readerFilters.delete(ctx.v)
    return
  }
  store(draftKey(ctx),ctx.personalFilters?{base,state:ctx.personalFilters}:null)
}
