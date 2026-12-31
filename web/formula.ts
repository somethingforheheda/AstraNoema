// Compatibility facade delegating to the TypeScript-compiled Formula 2.0 engine (db-formula.js).
import {pageReference, personReference, isStyledText, functionNames, compileFormula, compileFormulaAstOnly, executeBytecode, parseFormulaAst, tokenizeFormula, analyzeFormula, functionCatalog, getFunctionMeta, registerFormulaFunction, getFormulaGraph, getCachedComputed, setCachedComputed, invalidateFormulaRecord, invalidateFormulaDatabase, invalidateCrossDatabaseDependents, inspectFormulaCaret} from './db-formula.js'

export {pageReference, personReference, isStyledText, functionNames, compileFormula, compileFormulaAstOnly, executeBytecode, parseFormulaAst, tokenizeFormula, analyzeFormula, functionCatalog, getFunctionMeta, registerFormulaFunction, getFormulaGraph, getCachedComputed, setCachedComputed, invalidateFormulaRecord, invalidateFormulaDatabase, invalidateCrossDatabaseDependents, inspectFormulaCaret}

import type { Database } from './types.js'

// Track which table a relation expression refers to. Equal column names in
// unrelated tables and local variables must stay untouched.
export function renameFormulaReferences(source:string, tables:Record<string,Database>, host:Database, target:Database, old:string, next:string){
  if(!source.includes(old)&&!source.includes('\\'))return source
  let parsed:ReturnType<typeof parseFormulaAst>
  try{parsed=parseFormulaAst(source)}catch{return source} // Keep incomplete formulas editable.
  type Node=NonNullable<typeof parsed.ast>
  type Scope=Map<string,Database|undefined>
  const edits:{start:number;end:number;text:string}[]=[]
  const quoted=JSON.stringify(next)
  const prop=(table:Database|undefined,key:string,token:Node,kind:'bare'|'member'|'quoted')=>{
    if(table===target&&key===old){
      if(kind==='member'){
        const last=parsed.tokens.find(t=>t.end===token.end||t.start>=token.target!.end&&t.end<=token.end&&t.raw===key)
        if(last)edits.push({start:last.start,end:last.end,text:'prop('+quoted+')'})
      }else edits.push({start:token.start,end:token.end,text:kind==='bare'?'prop('+quoted+')':quoted})
    }
    const c=table?.columns.find(c=>c.name===key)
    return c?.type==='relation'&&c.target?tables[c.target]:undefined
  }
  function walk(node:Node|undefined,scope:Scope):Database|undefined{
    if(!node)return
    const name=node.name||'', args=node.args||[]
    if(node.type==='ident')return scope.has(name)?scope.get(name):prop(host,name,node,'bare')
    if(node.type==='memberProp')return prop(walk(node.target,scope),node.propName!,node,'member')
    if(node.type==='call'){
      const key=args.at(-1)
      if(name==='prop'&&typeof key?.value==='string'&&(args.length===1||args.length===2))
        return prop(args.length===1?host:walk(args[0],scope),key.value,key,'quoted')
      if(name==='let'||name==='lets'){
        const local=new Map(scope)
        for(let i=0;i+1<args.length;i+=2)local.set(args[i].name!,walk(args[i+1],local))
        return walk(key,local)
      }
      const table=walk(args[0],scope)
      if(['map','filter','find','findIndex','every','some'].includes(name)){
        const result=walk(args[1],new Map(scope).set('current',table).set('index',undefined))
        return name==='map'?result:name==='filter'||name==='find'?table:undefined
      }
      for(const item of args.slice(1))walk(item,scope)
      if(['first','last','at','slice','unique','flat','sort','reverse'].includes(name))return table
      return
    }
    for(const child of [node.arg,node.left,node.right,node.cond,node.yes,node.no,...node.items||[]])walk(child,scope)
  }
  walk(parsed.ast||undefined,new Map())
  for(const e of edits.sort((a,b)=>b.start-a.start))source=source.slice(0,e.start)+e.text+source.slice(e.end)
  return source
}
