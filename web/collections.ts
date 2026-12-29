import {S,hasPageAccess,title,viewOwner} from './state.js'
import {uid,pages,trashed} from './model.js'
import {L,div,btn,ib,field,input,select,grow,toggle,confirmAction,toast,modal,modalHead,closeModal,fail,pref,preferences} from './ui.js'
import {collectionFilter} from './collection-rules.js'
import {isCollectionList} from './collection-schema.js'
import type {CollectionRule} from './collection-schema.js'
import type {Page} from './types.js'

type CollectionActions={
  open:(r:CollectionRule)=>void
  pick:(accept:(p:Page|null)=>void)=>void
  redraw:()=>void
  section:(id:string,name:string,rows:HTMLElement[],actions:HTMLElement[])=>HTMLElement
}

function visibleParent(id:string){
  const doc=S.doc,p=doc&&Object.hasOwn(doc.pages,id)&&doc.pages[id]
  return p&&!p.template&&!trashed(doc,p)&&hasPageAccess(p)?p:null
}
function savedRules(){
  const list=S.team?S.team.info.sidebar?.collections:pref.collections
  return isCollectionList(list)?list:[]
}

export function currentCollection(r:CollectionRule){
  return !!S.doc&&(!r.parent||!!visibleParent(r.parent))&&savedRules().some(item=>
    (Object.keys(r) as (keyof CollectionRule)[]).every(key=>r[key]===item[key]))
}

// A collection has no membership index. Intersect its rule with the same
// authorized pages the library uses, including after every incoming revision.
export function watchCollection(refresh:()=>void){
  let day=0, timer=0, stopped=false
  const schedule=()=>{
    if(stopped)return
    clearTimeout(day)
    const next=new Date()
    next.setHours(24,0,0,0)
    day=window.setTimeout(()=>{refresh();schedule()},Math.max(1,next.getTime()-Date.now()))
  }
  const update=()=>{clearTimeout(timer);timer=window.setTimeout(refresh,100)}
  const visible=()=>{if(!document.hidden){schedule();refresh()}}
  const listeners=['ink:pages-changed','ink:pages-ready']
  schedule()
  for(const name of listeners)document.addEventListener(name,refresh)
  document.addEventListener('visibilitychange',visible)
  document.addEventListener('ink:status',update)
  return ()=>{
    stopped=true
    clearTimeout(day);clearTimeout(timer)
    for(const name of listeners)document.removeEventListener(name,refresh)
    document.removeEventListener('visibilitychange',visible)
    document.removeEventListener('ink:status',update)
  }
}

export function collectionSection(actions:CollectionActions){
  const create=L('新建动态集合','New smart collection')
  const heading=L('动态集合','Smart collections')
  function edit(original?:CollectionRule){
    const rules=savedRules(),base=Number(S.team?.info.sidebar?.version)||0
    const owns=viewOwner()
    if(!owns()||!S.doc||S.team?.public||original&&!currentCollection(original))return
    if(!original&&rules.length>=32)return toast(L('最多可保存 32 个动态集合','You can save up to 32 collections'))
    const draft:CollectionRule=original?{...original}:{id:uid(),name:'',term:'',days:0,scope:'all',files:'any',parent:'',favorite:false}
    const label=original?L('编辑动态集合','Edit smart collection'):create
    const name=input(draft.name,L('集合名称','Collection name'),null,{maxLength:48})
    const term=input(draft.term,L('标题含有的文字，可留空','Optional title keywords'),update,{maxLength:128})
    const parent=btn(null,'',()=>actions.pick(p=>{
      if(p&&owns()){draft.parent=p.id;update()}
    }),'input collection-parent')
    const source=field(L('选择上级页面','Parent page'),parent)
    const scope=select([['all',L('全部页面','All pages')],['root',L('顶层页面','Top-level pages')],['nested',L('所有子页面','All subpages')],['record',L('数据库条目','Database entries')],['tree',L('指定页面下的内容','Under a page')]],draft.scope,update)
    const days=select([['0',L('不限时间','Any time')],['1',L('今天','Today')],...[7,14,30,90].map(n=>[String(n),L('最近 '+n+' 天','Last '+n+' days')] as const)],String(draft.days),update)
    const files=select([['any',L('不限附件','Any')],['with',L('有附件','With attachments')],['without',L('无附件','No attachments')]],draft.files,update)
    const favorite=toggle(L('仅显示收藏','Favorites only'),draft.favorite,value=>{draft.favorite=value;update()},'star')
    const count=div('meta collection-count')
    count.setAttribute('aria-live','polite')
    const save=btn(null,L('保存','Save'),()=>submit(false),'btn primary')
    const remove=original?btn(null,L('删除','Delete'),()=>confirmAction(
      L('删除这个集合？','Delete this collection?'),L('集合里的页面将全部保留。','All pages will be kept.'),
      ()=>submit(true),L('删除','Delete'),true),'btn danger'):null
    let busy=false,pending=0,closed=false
    function read(){
      draft.name=name.value.trim()
      draft.term=term.value.trim()
      draft.scope=scope.value as CollectionRule['scope']
      draft.days=Number(days.value) as CollectionRule['days']
      draft.files=files.value as CollectionRule['files']
    }
    // An unrelated new grant changes the workspace access epoch. Re-read
    // visibility and the private layout instead of invalidating every draft.
    function valid(){return !closed&&owns()&&!!S.doc&&!S.team?.public}
    function editable(){
      return valid()&&(Number(S.team?.info.sidebar?.version)||0)===base&&
        (!original||currentCollection(original))
    }
    function update(){
      clearTimeout(pending)
      if(!editable()){
        count.textContent=L('集合已变化，请重新打开','Collection changed. Reopen to edit.')
        parent.textContent=''
        save.disabled=body.inert=true
        if(remove)remove.disabled=true
        return
      }
      body.inert=busy
      if(remove)remove.disabled=busy
      read()
      source.hidden=draft.scope!=='tree'
      const p=visibleParent(draft.parent)
      parent.textContent=p?title(p):L('选择页面…','Choose a page…')
      parent.setAttribute('aria-label',L('选择上级页面','Choose a parent page'))
      const invalid=!source.hidden&&!p
      save.disabled=busy||invalid
      if(invalid){count.textContent='';return}
      pending=window.setTimeout(()=>{
        if(!editable()||!S.doc)return
        const matches=collectionFilter(S.doc,draft)
        const n=pages(S.doc).filter(p=>hasPageAccess(p)&&matches(p)).length
        count.textContent=L(n+' 个页面',n+' matching pages')
      },120)
    }
    async function submit(deleting:boolean){
      if(busy||!valid())return
      if(!editable())return update()
      const rules=savedRules()
      read()
      if(!deleting){
        if(!draft.name){name.focus();return toast(L('请填写集合名称','Enter a collection name'))}
        if(draft.scope!=='tree')draft.parent=''
        if(draft.parent&&!visibleParent(draft.parent)||draft.scope==='tree'&&!draft.parent)return update()
      }
      const next=deleting?rules.filter(r=>r.id!==draft.id):original?rules.map(r=>r.id===draft.id?{...draft}:r):[...rules,{...draft}]
      if(!isCollectionList(next))return toast(L('请检查集合设置','Check the collection settings'))
      busy=save.disabled=true
      if(remove)remove.disabled=true
      body.inert=true
      try{
        if(S.team){
          if(!S.team.saveCollections||!await S.team.saveCollections(next,base)){
            if(valid())toast(L('访问范围已更新，请重新核对集合','Access changed. Review the collection.'))
            return
          }
        }else{
          pref.collections=next
          preferences()
        }
        if(!valid())return
        closeModal()
        if(!S.team)actions.redraw()
        if(!deleting)actions.open({...draft})
      }catch(e){if(valid())fail(e)}
      finally{
        busy=body.inert=false
        if(remove)remove.disabled=false
        if(valid())update()
      }
    }
    const body=div('modal-body',field(L('名称','Name'),name),field(L('页面范围','Scope'),scope),source,
      field(L('标题包含','Title contains'),term),div('collection-grid',field(L('最后编辑','Last edited'),days),field(L('附件','Attachments'),files)),favorite)
    const unwatch=watchCollection(update)
    modal([modalHead(label),body,div('modal-foot',remove,grow(),count,save)],
      {title:label,width:444,focus:name,cls:'collection-edit',strict:true,close:()=>{closed=true;clearTimeout(pending);unwatch()}})
    update()
  }
  const rules=savedRules().filter(r=>!r.parent||visibleParent(r.parent))
  if(!rules.length)return btn('filter',heading,()=>edit(),'nav-btn collection-new',create,18)
  const rows=rules.map(rule=>div('collection-row',
    btn('filter',rule.name,()=>{if(currentCollection(rule))actions.open(rule)},'nav-btn',rule.name,17),
    ib('more',L('编辑集合「'+rule.name+'」','Edit '+rule.name),()=>edit(rule),'tiny',16)))
  return actions.section('collections',heading,rows,[ib('plus',create,()=>edit(),'tiny',16)])
}
