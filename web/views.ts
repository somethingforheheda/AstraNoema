import type {Anchor,DatabaseContext,DatabaseView,FilterState,Person,Rule,Sort} from './database-types.js'
import type {Column,Database,Page,TeamDatabaseTools,View} from './types.js'
import type {ElementProps,PopoverElement,RectLike,UIElement} from './ui.js'
import {S,copyAccess,change,title,pageURL,viewOwner} from './state.js'
import {column,viewDateColumn,types,visibleCols,tagTypes,colors,readOnly,layouts,clone,uid,moveTo,trashed,sourceBlock,copyPage,trashPage,row,activeFilters,filterLeaves,unaryFilters,empty,display,stripHtmlToText} from './model.js'
import {$,$$,isComposingInput,h,div,span,append,grow,icon,btn,ib,input,select,field,toggle,tag,item,line,label,note,pop,dismiss,pos,toast,copyText,promptText,confirmAction,stop,L,pref,preferences,submenu,pageIcon} from './ui.js'
import {typeIcon,typeName,viewChange,viewEditor,addChartMeasure,recordChange,propertySettings,chooseColumnType} from './properties.js'
import {choiceFilter,singleProperty,choiceValues,filterState,filteredView,filterKey,keepFilters,canBrowse} from './view-filters.js'
import {animateUI} from './motion.js'
import {validCardRatio} from './page-layout.js'
import {QuerySession} from './db-query.js'

type Target=Anchor|RectLike
type RuleGroup={filters:Rule[];logic?:string}
type FilterDraft=Pick<FilterState,'filters'|'logic'>
type IdentityChanges=Partial<Pick<DatabaseView,'name'|'glyph'|'description'>>
type Choice=[string,string,{icon?:string;placeholder?:boolean}]
type FilterMode='filters'|'colors'
function makeTextarea(props:ElementProps<UIElement>):HTMLTextAreaElement{
  const el=h('textarea',props)
  if(!(el instanceof HTMLTextAreaElement))throw new TypeError('Expected textarea element')
  return el
}
function isRuleGroup(r:Rule):r is Rule&RuleGroup{
  return Array.isArray(r.filters)
}

const searchSessions=new Map<string,QuerySession>()
function searchSessionFor(id:string){
  let s=searchSessions.get(id)
  if(!s){s=new QuerySession();searchSessions.set(id,s)}
  return s
}
const noValue=new Set<string>(unaryFilters)
const ops:Record<string,[string,string]>={eq:['是','Is'],neq:['不是','Is not'],contains:['包含','Contains'],excludes:['不包含','Does not contain'],starts:['开头是','Starts with'],ends:['结尾是','Ends with'],gt:['大于','Greater than'],gte:['大于或等于','At least'],lt:['小于','Less than'],lte:['小于或等于','At most'],between:['介于','Between'],empty:['为空','Is empty'],notEmpty:['不为空','Is not empty'],checked:['已勾选','Checked'],unchecked:['未勾选','Unchecked'],last7:['过去 7 天','Past 7 days'],next7:['未来 7 天','Next 7 days']}
const dates=['date','created','updated']
Object.assign(ops,{thisWeek:['本周','This week'],thisMonth:['本月','This month'],lastMonth:['上月','Last month']})
const layoutName=(x:string):string=>L(...layouts[x as keyof typeof layouts])
function operators(c:Column|undefined){
  if(!c)return []
  if(c.type==='check')return ['checked','unchecked']
  let keys=['contains','excludes','eq','neq','starts','ends']
  if(['number','formula','rollup'].includes(c.type)||dates.includes(c.type))keys=['eq','neq','gt','gte','lt','lte','between']
  if(dates.includes(c.type))keys.push('last7','next7','thisWeek','thisMonth','lastMonth')
  if(['status','select'].includes(c.type))keys=['eq','neq']
  if(['multi','relation','person'].includes(c.type))keys=['contains','excludes']
  if(c.type==='file')keys=[]
  return [...keys,'empty','notEmpty']
}
function opText(key:string,c?:Column){
  if(c&&dates.includes(c.type)&&(key==='gt'||key==='lt'||key==='gte'||key==='lte'))return L(
    {gt:'晚于',lt:'早于',gte:'不早于',lte:'不晚于'}[key],{gt:'After',lt:'Before',gte:'On or after',lte:'On or before'}[key])
  return ops[key]?L(...ops[key]):''
}
const columnOptions=(db:Database):Choice[]=>db.columns.map(c=>[c.id,c.name,{icon:types[c.type as keyof typeof types]?.[2]||'text'}])
const head=(text:string,back?:(()=>void)|null)=>div('head-row',back?ib('left',L('返回','Back'),back,'tiny',15):null,span('grow',text),ib('x',L('关闭','Close'),()=>dismiss(),'tiny',16))
function colPicker(ctx:DatabaseContext,r:Target,run:(c:Column)=>void,allow:(c:Column)=>boolean=()=>true,caption:string=L('选择属性','Choose a property')){
  const results=div('menu-scroll')
  const q=input('',L('查找属性…','Find a property…'),draw)
  function draw(){
    results.replaceChildren(...ctx.db.columns.filter(c=>allow(c)&&c.name.toLowerCase().includes(q.value.trim().toLowerCase())).map(c=>item(typeIcon(c),c.name,()=>run(c))))
    if(!results.childElementCount)results.append(note(L('没有匹配的属性','No matching properties')))
    $('.item',results)?.classList.add('current')
  }
  draw()
  pop(r,[label(caption),div('pad',q),results],{width:242,focus:q,align:'right'})
}
function personName(id: string){
  return S.team?.info?.people?.find((u:Person)=>u.id===id)?.name||globalThis.boundlessName?.(id)||id
}
function personChoices(selected:unknown=null){
  const list:Person[]=(S.team?.info?.people||[]).filter((u:Person)=>!u.disabled&&u.kind!=='anonymous')
  const extras=Array.isArray(selected)?selected:typeof selected==='string'?[selected]:[]
  const seen=new Set(list.map((u:Person)=>u.id))
  const out=[...list]
  for(const id of extras){
    if(typeof id==='string'&&id&&!seen.has(id)){
      seen.add(id)
      const found=(S.team?.info?.people||[]).find((u:Person)=>u.id===id)
      out.push(found||{id,name:personName(id)})
    }
  }
  return out
}
function ruleEditor(db:Database,f:Rule,redraw:()=>void,onChange?:()=>void){
  const c:Column|undefined=column(db,f.col)
  const options=columnOptions(db)
  if(!c)options.unshift(['',L('属性不可用','Property unavailable'),{placeholder:true}])
  const fields=select(options,c?.id||'',(id:string)=>{
    const next=column(db,id)
    if(!next)return
    f.col=id;f.op=operators(next)[0];f.value='';delete f.valueEnd;redraw()
  },'input',{label:L('筛选属性','Filter property')})
  if(!c)return [fields,note(L('请选择其他属性或移除此条件','Choose another property or remove this rule'))]
  const op=select(operators(c).map(k=>[k,opText(k,c)]),f.op,(next:string)=>{f.op=next;redraw()},'input',{label:L('筛选条件','Condition')})
  let control
  const placeholder=L('值…','Value…')
  const set=(v:string)=>{f.value=v;onChange?.()}
  const blank=['',L('选择值…','Choose…'),{placeholder:true}]
  if(!noValue.has(f.op||'')){
    if(f.op==='between'){
      const setEnd=(v:string)=>{f.valueEnd=v;onChange?.()}
      if(dates.includes(c.type)){
        control=div('between-inputs',
          input(f.value||'',L('开始日期','Start'),set,{type:'date'}),
          span('muted','–'),
          input(f.valueEnd||'',L('结束日期','End'),setEnd,{type:'date'}))
      }else{
        control=div('between-inputs',
          input(f.value??'',L('最小值','Min'),set,{type:'number',step:'any'}),
          span('muted','–'),
          input(f.valueEnd??'',L('最大值','Max'),setEnd,{type:'number',step:'any'}))
      }
    }else if(tagTypes.includes(c.type))control=select([blank,...(c.options||[]).map(o=>[o.name,o.name,{color:o.color}])],f.value,set,'input',{label:c.name})
    else if(c.type==='person'&&S.team?.info?.people){
      const people=personChoices(f.value)
      control=select([blank,...people.map(u=>[u.id,u.name,{icon:'person'}])],f.value,set,'input',{label:c.name,search:L('搜索成员…','Find a person…')})
    }else if(c.type==='relation'){
      const doc=S.doc
      const targetDb=c.target?doc?.dbs[c.target]:undefined
      const relOpts:Choice[]=[]
      const seenRel=new Set<string>()
      if(typeof f.value==='string'&&f.value&&doc?.pages[f.value]&&!trashed(doc,doc.pages[f.value])){
        seenRel.add(f.value)
        relOpts.push([f.value,title(doc.pages[f.value]),{icon:'page'}])
      }
      for(const id of targetDb?.order||[]){
        if(seenRel.has(id))continue
        const p=doc?.pages[id]
        if(!p||trashed(doc,p))continue
        seenRel.add(id)
        relOpts.push([p.id,title(p),{icon:'page'}])
        if(relOpts.length>=200)break
      }
      control=select([blank,...relOpts],f.value,set,'input',{label:c.name,search:L('搜索记录…','Find a page…')})
    }else if(dates.includes(c.type)){
      const relative=typeof f.value==='string'&&['today','yesterday','tomorrow'].includes(f.value)
      control=div('stack',select([['',L('指定日期','Exact date')],['today',L('今天','Today')],['yesterday',L('昨天','Yesterday')],['tomorrow',L('明天','Tomorrow')]],relative?f.value:'',(v:string)=>{set(v);redraw()},'input',{label:L('日期条件','Date condition')}),relative?null:input(f.value,'',set,{type:'date'}))
    }else control=input(f.value,placeholder,set,{type:c.type==='number'?'number':'text'})
  }
  return [fields,op,control]
}
// A view tab names a view. The filter button discloses its current predicates;
// only the explicit add action creates a new condition.
function unavailable(db:Database,rules:Rule[]){
  return filterLeaves(rules).some((f:Rule)=>!column(db,f.col))
}
function rulesOpen(ctx:DatabaseContext){
  return S.showFilters.get(filterKey(ctx))??!!(ctx.v.showRules||ctx.personalFilters||unavailable(ctx.db,activeFilters(ctx.v.filters)))
}
function showRules(ctx:DatabaseContext,visible:boolean){
  S.showFilters.set(filterKey(ctx),visible)
  const bar:(HTMLElement&{ruleAnimation?:Animation})|null=$('.db-toolbar',ctx.root)
  if(!bar)return
  const had=!!$('.rule-chips',bar)
  const resize=had!==visible
  const before=resize?bar.getBoundingClientRect().height:0
  renderRules(ctx,bar)
  if(!resize||!before)return
  bar.ruleAnimation?.cancel()
  const height=bar.getBoundingClientRect().height
  if(height!==before)bar.ruleAnimation=animateUI(bar,[{height:before+'px',overflow:'hidden'},{height:height+'px',overflow:'hidden'}],205)
  if(visible)animateUI($('.rule-chips',bar),[{opacity:0,transform:'translateY(-5px)'},{opacity:1,transform:'none'}],180)
}
function currentView(ctx:DatabaseContext){
  const live:DatabaseContext|undefined=S.context?.(ctx.b.id)
  return live&&(['p','db','v','b','filterUser','access'] as const).every(key=>live[key]===ctx[key])?live:ctx
}
function canApply(ctx:DatabaseContext){
  if(canBrowse(ctx)&&ctx.root.isConnected&&ctx.p===S.doc?.pages[ctx.p.id]&&ctx.b.views.includes(ctx.v)&&
    (!ctx.filterUser||ctx.filterUser===S.team?.info.user.id))return true
  dismiss()
  toast(L('视图已更新，请重新打开筛选','The view changed. Please reopen its filters.'))
  return false
}
function refreshResults(ctx:DatabaseContext){
  S.limits[ctx.b.id]=100
  S.rows.delete(ctx.b.id)
  if(S.cell?.block===ctx.b.id)S.cell=null
  const state=filterState(filteredView(ctx))
  showRules(ctx,!!(state.filters.length||state.sorts.length||ctx.v.showRules||ctx.personalFilters))
  S.redrawRows?.(ctx)
}
function applyRules(ctx:DatabaseContext,next:Partial<FilterState>){
  ctx=currentView(ctx)
  if(!canApply(ctx))return false
  const state=filterState({...filteredView(ctx),...next})
  if(ctx.configLocked||ctx.filterUser)keepFilters(ctx,state)
  else change(ctx.db.title||title(ctx.p),()=>Object.assign(ctx.v,state),false,ctx.p)
  refreshResults(ctx)
  return true
}
function focusFilter(ctx:DatabaseContext){
  const button=$('.db-toolbar .filter-action',currentView(ctx).root)
  if(button?.isConnected&&!button.disabled)button.focus({preventScroll:true})
}
function publishRules(ctx:DatabaseContext){
  ctx=currentView(ctx)
  if(ctx.configLocked||!ctx.personalFilters||!canApply(ctx))return
  const state=clone(ctx.personalFilters)
  keepFilters(ctx,null)
  viewChange(ctx,()=>Object.assign(ctx.v,state))
}
function ruleText(db:Database,f:Rule,describe=false){
  const c=singleProperty(db,f)
  if(!c&&unavailable(db,f.filters||[f]))return L('筛选属性不可用','Filter property unavailable')
  if(!c)return filterLeaves(f.filters||[f]).length+L(' 个条件',' rules')
  const op=(f.filters?f.filters[0]?.op:f.op)||''
  const names=choiceValues(f).map(value=>{
    const v=String(value)
    if(c.type==='person')return personName(v)
    if(c.type==='relation')return title(S.doc?.pages[v])
    if(dates.includes(c.type))return ({today:L('今天','Today'),yesterday:L('昨天','Yesterday'),tomorrow:L('明天','Tomorrow')})[v as 'today'|'yesterday'|'tomorrow']||v
    return v
  })
  if(noValue.has(op))return c.name+' '+opText(op,c)
  if(op==='between'){
    const leaf=f.filters?f.filters[0]:f
    return c.name+' '+opText('between',c)+' '+(empty(leaf.value)?'…':leaf.value)+' – '+(empty(leaf.valueEnd)?'…':leaf.valueEnd)
  }
  const desc=names.join(L('、',', '))
  if(describe&&op==='contains')return c.name+' '+opText(op,c)+' '+desc
  return c.name+(op==='eq'||op==='contains'&&(tagTypes.includes(c.type)||c.type==='person')?' · ':' '+opText(op,c)+' ')+desc
}
function filterChoices(ctx:DatabaseContext,target:Target){
  if(!canBrowse(ctx))return
  const r=pos(target)
  const results=div('menu-scroll')
  const state=filterState(filteredView(ctx))
  const q=input('',L('筛选条件…','Filter by…'),draw)
  function draw(){
    const items=[]
    for(const c of ctx.db.columns){
      if(!c.name.toLowerCase().includes(q.value.trim().toLowerCase()))continue
      const index=state.filters.findIndex(f=>singleProperty(ctx.db,f)?.id===c.id)
      items.push(item(typeIcon(c),c.name,()=>filters(ctx,r,c),index>=0?icon('check',15):null))
    }
    results.replaceChildren(...(items.length?items:[note(L('没有匹配的属性','No matching properties'))]))
    $('.item',results)?.classList.add('current')
  }
  draw()
  pop(r,[div('pad',q),results,line(),item('filter',L('添加高级筛选','Add advanced filter'),()=>advancedFilters(ctx,r,null,'filters',true))],
      {width:262,focus:q,sheet:true,align:'right',cls:'filter-properties'})
}
function filtersMenu(ctx:DatabaseContext,target:Target){
  const r=pos(target)
  const state=filterState(filteredView(ctx))
  if(!state.filters.length)return filterChoices(ctx,r)
  const items=ruleButtons(ctx,state,false)
  pop(r,[head(L('筛选','Filter')),div('menu-scroll',items),line(),
    item('plus',L('添加筛选条件','Add filter'),()=>filterChoices(ctx,r)),
    item('filter',L('高级筛选','Advanced filter'),()=>advancedFilters(ctx,r))],{width:302,align:'right',sheet:true})
}
function toggleFilters(ctx:DatabaseContext,target:Target){
  ctx=currentView(ctx)
  if(!canBrowse(ctx))return
  const hasRules=filteredView(ctx).filters.length||ctx.personalFilters
  if(!hasRules&&!filteredView(ctx).sorts.length){
    if(rulesOpen(ctx))showRules(ctx,false)
    else filterChoices(ctx,target)
    return
  }
  showRules(ctx,!rulesOpen(ctx))
}
function ruleButtons(ctx:DatabaseContext,state:FilterState,chips=true){
  const combined=state.logic==='or'&&state.filters.length>1
  const rows=combined?[state]:state.filters
  return rows.map((rule,i)=>{
    const c=combined?null:singleProperty(ctx.db,rule)
    const text=ruleText(ctx.db,rule,!!(ctx.p.showcase&&ctx.v.presentation))
    const open=(_:MouseEvent,target:HTMLButtonElement)=>c?quickFilter(ctx,target,c,i):advancedFilters(ctx,target)
    const label=c?text:L('高级筛选 · ','Advanced filter · ')+text
    const mark=c?typeIcon(c,15):icon('filter',15)
    const b=btn(mark,label,open,chips?'pill filter-chip filter-rule':'item filter-rule',label)
    b.append(icon(chips?'down':'right',13))
    if(c)b.dataset.col=c.id
    b.setAttribute('aria-haspopup','dialog')
    b.disabled=!canBrowse(ctx)
    return b
  })
}
export function renderRules(ctx:DatabaseContext,bar:HTMLElement){
  const state=filterState(filteredView(ctx))
  const showing=rulesOpen(ctx)
  $('.sort-action',bar)?.classList.toggle('blue',!!state.sorts.length)
  const control=$('.filter-action',bar)
  if(control){
    control.classList.toggle('blue',!!state.filters.length||showing)
    control.setAttribute('aria-expanded',String(showing))
    control.dataset.tip=L('筛选','Filter')+(state.filters.length?' · '+state.filters.map(f=>ruleText(ctx.db,f)).join(' / '):'')
  }
  let chips=$('.rule-chips',bar)
  if(!showing){chips?.remove();return}
  if(!chips){
    chips=div('rule-chips')
    bar.append(chips)
  }
  const controls=[]
  for(const s of state.sorts){
    const c=column(ctx.db,s.col)
    if(!c)continue
    const chip=btn(s.desc?'desc':'asc',c.name,(_e:MouseEvent,t:HTMLButtonElement)=>sorts(ctx,t),'pill filter-chip','',14)
    chip.disabled=!canBrowse(ctx)
    controls.push(chip)
  }
  controls.push(...ruleButtons(ctx,state))
  if(canBrowse(ctx)){
    controls.push(btn('plus',L('筛选','Filter'),(_e:MouseEvent,t:HTMLButtonElement)=>filterChoices(ctx,t),'btn small subtle filter-add',L('添加筛选条件','Add filter'),14))
    if(ctx.personalFilters){
      controls.push(div('filter-save-actions',
        btn(null,L('重置','Reset'),()=>{const live=currentView(ctx);keepFilters(live,null);refreshResults(live)},'btn small filter-reset',L('恢复已保存的筛选和排序','Restore saved filters and sorts')),
        ctx.configLocked?null:btn(null,L('为所有人保存','Save for everyone'),()=>publishRules(ctx),'btn small filter-publish',L('当前仅对你生效，点击后更新共享视图','Only you see these changes until you save'))))
    }
  }
  if(!controls.length){chips.remove();return}
  chips.replaceChildren(...controls)
}
export function filters(ctx:DatabaseContext,target:Target,c?:Column|null,mode:FilterMode='filters'){
  ctx=currentView(ctx)
  if(!canBrowse(ctx)||(ctx.configLocked&&mode==='colors'))return
  if(mode==='colors')return advancedFilters(ctx,target,c,mode)
  if(!c)return filtersMenu(ctx,target)
  const state=filterState(filteredView(ctx))
  const index=state.filters.findIndex(f=>singleProperty(ctx.db,f)?.id===c.id)
  if(state.logic==='or'&&state.filters.length>1)return advancedFilters(ctx,target,index>=0?null:c)
  return quickFilter(ctx,target,c,index)
}
// A live editor owns one slot for its entire lifetime, even when the last
// checkbox is cleared and the slot temporarily disappears from the query.
function quickFilter(ctx:DatabaseContext,target:Target,c:Column,index:number){
  const r=pos(target),state:FilterState=clone(filterState(filteredView(ctx)))
  const i=index<0?state.filters.length:index
  const [original]=state.filters.splice(i,1)
  const draft:Rule=clone(original?.filters?.[0]||original||{col:c.id,op:operators(c)[0],value:''})
  const values=new Set(original?choiceValues(original).filter((v):v is string=>typeof v==='string'):[])
  const isPersonChoice=c.type==='person'&&!!S.team?.info?.people
  const isChoice=tagTypes.includes(c.type)||isPersonChoice
  const unary=operators(c).every(op=>noValue.has(op))
  const next=(rule:Rule|null):FilterDraft=>{
    const filters=state.filters.slice()
    if(rule)filters.splice(i,0,rule)
    return {filters,logic:state.logic}
  }
  let box:PopoverElement|undefined,search:HTMLElement|null|undefined
  const body=div('quick-body')
  function rule(){
    const opKey=draft.op||''
    if(noValue.has(opKey))return {...draft,value:''}
    if(isChoice)return choiceFilter(c,opKey,values)
    return {...draft}
  }
  function live(){
    if(!applyRules(ctx,next(rule())))return
    const chip=$$('.rule-chips .filter-rule',ctx.root)[i]
    if(chip?.dataset.col===c.id)box?.bindTrigger?.(chip)
  }
  function choices(){
    const list=div('menu-scroll quick-choices')
    const inputEl=input('',isPersonChoice?L('搜索成员…','Search people…'):L('搜索一个或多个选项…','Search for one or more options…'),drawChoices)
    search=inputEl
    function drawChoices(){
      const text=inputEl.value.trim().toLowerCase()
      const items=isPersonChoice
        ?personChoices([...values]).filter(u=>u.name.toLowerCase().includes(text)).map(u=>{
          const b=btn(null,[span('quick-tick',icon('check',13)),icon('person',15),span('truncate',u.name)],()=>{
            if(values.has(u.id))values.delete(u.id)
            else values.add(u.id)
            b.setAttribute('aria-checked',String(values.has(u.id)))
            live()
          },'item quick-choice')
          b.setAttribute('role','checkbox')
          b.setAttribute('aria-label',u.name)
          b.setAttribute('aria-checked',String(values.has(u.id)))
          return b
        })
        :(c.options||[]).filter(o=>o.name.toLowerCase().includes(text)).map(o=>{
          const b=btn(null,[span('quick-tick',icon('check',13)),tag(o.name,o.color,c.type==='status')],()=>{
            if(values.has(o.name))values.delete(o.name)
            else values.add(o.name)
            b.setAttribute('aria-checked',String(values.has(o.name)))
            live()
          },'item quick-choice')
          b.setAttribute('role','checkbox')
          b.setAttribute('aria-label',o.name)
          b.setAttribute('aria-checked',String(values.has(o.name)))
          return b
        })
      list.replaceChildren(...(items.length?items:[note(isPersonChoice?L('没有匹配的成员','No matching people'):L('没有匹配的选项','No matching options'))]))
      if(text)items[0]?.classList.add('current')
      box?.reposition?.()
    }
    drawChoices()
    return [div('pad',inputEl),list]
  }
  function draw(){
    search=null
    body.replaceChildren()
    if(unary){
      for(const op of operators(c)){
        body.append(item(null,opText(op,c),()=>{draft.op=op;live()},original&&op===draft.op?icon('check',15):null))
      }
    }else if(!noValue.has(draft.op||'')){
      if(isChoice)append(body,choices())
      else{
        const value=ruleEditor(ctx.db,draft,draw,live)[2]
        body.append(div('pad',value))
        search=$('input',body)
      }
    }
    box?.reposition?.()
  }
  const op=unary?null:select(operators(c).map(k=>[k,opText(k,c)]),draft.op,(k:string)=>{
    draft.op=k
    draw()
    live()
    search?.focus({preventScroll:true})
  },'quick-operator',{label:L('筛选条件','Condition')})
  const more=ib('more',L('筛选选项','Filter options'),()=>{
    options.hidden=!options.hidden
    more.setAttribute('aria-expanded',String(!options.hidden))
    body.hidden=!options.hidden
    if(box)$('.current',box)?.classList.remove('current')
    box?.reposition?.()
  },'tiny',16)
  more.setAttribute('aria-expanded','false')
  const options=div('quick-options',
    item('filter',L('添加到高级筛选','Add to advanced filter'),()=>{
      const entry=rule()
      const group=entry
        ?(entry.filters?{logic:entry.logic,filters:entry.filters}:{logic:'and',filters:[entry]})
        :{logic:'and',filters:[{col:c.id,op:draft.op,value:''}]}
      advancedFilters(ctx,r,null,'filters',false,next(group))
    }),
    item('trash',L('删除筛选','Delete filter'),()=>{
      // item() closes the popover before applying. The old chip is removed by the redraw.
      if(applyRules(ctx,next(null)))focusFilter(ctx)
    }))
  options.hidden=true
  const header=div('head-row quick-head',typeIcon(c,16),span('truncate',c.name),op,grow(),more)
  draw()
  box=pop(r,[header,body,options],{width:284,sheet:true,cls:'quick-pop',focus:search,arrows:isChoice||unary,
    close:(reason:string)=>{
      if(reason==='escape'&&document.activeElement===document.body)focusFilter(ctx)
    }})
  box.addEventListener('keydown',e=>{
    if(!e.isComposing&&!e.defaultPrevented&&e.key==='Enter'&&e.target===search&&!isChoice){stop(e);dismiss('escape')}
  })
}
function advancedFilters(ctx:DatabaseContext,target:Target,c?:Column|null,mode:FilterMode='filters',adding=false,prepared:FilterDraft|null=null){
  if(!canBrowse(ctx)||(ctx.configLocked&&mode==='colors'))return
  const {v,db}=ctx,r=pos(target),color=mode==='colors'
  const edit=viewEditor(ctx)
  const root:FilterDraft=color?{filters:clone(v.colors||[]),logic:'and'}:clone(prepared||filterState(filteredView(ctx)))
  function add(prop:Column,group:RuleGroup=root){
    group.filters.push({col:prop.id,op:operators(prop)[0],value:'',...color?{color:colors[(group.filters.length+4)%colors.length]}:{}})
  }
  if(c)add(c)
  if(adding){
    const group={logic:'and',filters:[]}
    add(db.columns[0],group)
    root.filters.push(group)
  }
  if(!root.filters.length)return colPicker(ctx,r,prop=>advancedFilters(ctx,r,prop,mode),()=>true,color?L('按属性着色','Color by'):L('按属性筛选','Filter by'))
  const list=div('rules-list')
  let box:PopoverElement|undefined
  const firstField=()=>$('.rule button.picker:not(:disabled)',list)||$('button:not(:disabled)',list)
  const draw=()=>{
    // A picker commits to the previous trigger just before the rule is rebuilt.
    const active=document.activeElement instanceof HTMLElement?document.activeElement:null
    const rule=active&&list.contains(active)?active.closest('.rule'):null
    const row=rule?$$('.rule',list).indexOf(rule):-1
    const field=rule&&active?$$('button.picker',rule).indexOf(active):-1
    list.replaceChildren()
    renderGroup(root,list,0)
    box?.reposition?.()
    if(row>=0&&box?.isConnected&&document.activeElement===document.body){
      const next=$$('.rule',list)[row]
      const control=next&&field>=0?$$('button.picker',next)[field]:null
      const target=control&&!control.disabled?control:firstField()
      target?.focus({preventScroll:true})
    }
  }
  function renderGroup(group:RuleGroup,container:HTMLElement,depth:number){
    const {logic,filters:rules}=group
    rules.forEach((f,i)=>{
      const del=ib('x',f.filters?L('删除条件组','Remove group'):L('删除条件','Remove rule'),()=>{rules.splice(i,1);draw()},'tiny',15)
      const prefix=!i?span('logic',L('当','Where')):i===1&&!color?
        select([['and',L('且','And')],['or',L('或','Or')]],logic,(next:string)=>{group.logic=next==='or'?'or':'and';draw()},'logic-select',{label:L('组合条件','Combine rules')}):
        span('logic',color?L('当','Where'):logic==='or'?L('或','Or'):L('且','And'))
      if(isRuleGroup(f)){
        const children=div('nested-rules')
        children.append(div('row',prefix,span('meta',L('条件组','Filter group')),grow(),del))
        renderGroup(f,children,depth+1)
        container.append(children)
        return
      }
      const fields=ruleEditor(db,f,draw)
      const colorPicker=color?div('color-pick',colors.map(n=>btn(null,n===f.color?icon('check',12):null,()=>{f.color=n;draw()},'swatch color-'+n,n))):null
      container.append(div('rule-group',div('rule',prefix,fields,del),colorPicker))
    })
    const another=btn('plus',color?L('添加颜色条件','Add rule'):L('添加筛选条件','Add filter'),()=>{add(db.columns[0],group);draw()},'btn subtle small')
    const nested=!color&&depth<3?btn('plus',L('添加条件组','Add filter group'),()=>{
      const child={logic:'or',filters:[]}
      add(db.columns[0],child);add(db.columns[0],child)
      rules.push(child);draw()
    },'btn subtle small'):null
    container.append(div('cluster',another,nested))
  }
  function save(){
    dismiss()
    const rules=activeFilters(root.filters)
    if(color)edit(({v})=>v.colors=rules)
    else if(applyRules(ctx,{filters:rules,logic:root.logic})&&!rules.length)focusFilter(ctx)
  }
  draw()
  box=pop(r,[head(color?L('条件颜色','Conditional color'):L('高级筛选','Advanced filter')),list,line(),
    div('row pad',btn('trash',L('全部清除','Clear all'),()=>{root.filters.length=0;save()},'btn subtle small'),grow(),btn(null,L('取消','Cancel'),()=>dismiss(),'btn'),btn(null,L('完成','Done'),save,'btn primary'))],
    {width:548,align:'right',arrows:false,cls:'rules-pop',focus:firstField(),
      close:(reason:string)=>{
        if(!color&&reason==='escape'&&document.activeElement===document.body)focusFilter(ctx)
      }})
  box.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.target instanceof Element&&e.target.tagName==='INPUT'){stop(e);save()}}
}
export function sorts(ctx:DatabaseContext,target:Target,c?:Column){
  ctx=currentView(ctx)
  if(!canBrowse(ctx))return
  const {db}=ctx,r=pos(target),rules:Sort[]=clone(filteredView(ctx).sorts)
  if(c&&!rules.find(s=>s.col===c.id))rules.push({col:c.id,desc:false})
  if(!rules.length)return colPicker(ctx,r,prop=>sorts(ctx,r,prop),()=>true,L('排序依据','Sort by'))
  const list=div('rules-list')
  function draw(){
    list.replaceChildren(...rules.map((s,i)=>div('sort-rule',
      ib('sortUp',L('提高优先级','Move up'),()=>{if(i){rules.splice(i-1,0,...rules.splice(i,1));draw()}},'tiny',14),
      select(columnOptions(db),s.col,(id:string)=>s.col=id,'input',{label:L('排序依据','Sort by')}),
      select([['asc',L('升序','Ascending'),{icon:'asc'}],['desc',L('降序','Descending'),{icon:'desc'}]],s.desc?'desc':'asc',(next:string)=>s.desc=next==='desc','input',{label:L('排序方向','Sort order')}),
      ib('x',L('移除','Remove'),()=>{rules.splice(i,1);draw()},'tiny',15))))
  }
  const save=()=>{dismiss();applyRules(ctx,{sorts:rules})}
  draw()
  const box=pop(r,[head(L('排序','Sort')),list,btn('plus',L('添加排序','Add sort'),()=>{
    const prop=db.columns.find(c=>!rules.some(s=>s.col===c.id))
    if(prop)rules.push({col:prop.id,desc:false})
    draw();box.reposition?.()
  },'btn subtle'),line(),div('pad row',btn('trash',L('全部清除','Clear all'),()=>{rules.length=0;save()},'btn subtle small'),grow(),btn(null,L('完成','Done'),save,'btn primary'))],{width:410,align:'right',arrows:false})
}
function groups(ctx:DatabaseContext,target:Target,callback?:()=>void){
  const r=pos(target),{v,db}=ctx
  const edit=viewEditor(ctx)
  const set=(id:string)=>{if(edit(({v})=>{v.group=id;if(!id||v.subGroup===id)delete v.subGroup;v.collapsed=[]}))callback?.()}
  const setSub=(id:string)=>{if(edit(({v})=>{if(!id)delete v.subGroup;else v.subGroup=id}))callback?.()}
  const allowSub=Boolean(v.group&&['table','board'].includes(v.layout))
  const subMenu=()=>{
    const choices=db.columns.filter(c=>c.id!==v.group&&!['file'].includes(c.type))
    pop(r,[head(L('子分组','Sub-group'),()=>groups(ctx,r,callback)),
      item('x',L('无子分组','None'),()=>setSub(''),!v.subGroup?icon('check',15):null),
      ...choices.map(c=>item(typeIcon(c),c.name,()=>setSub(c.id),c.id===v.subGroup?icon('check',15):null))
    ],{align:'right',width:252})
  }
  pop(r,[head(L('分组依据','Group by'),callback),!['board','chart'].includes(v.layout)?item('x',L('不分组','None'),()=>set(''),!v.group?icon('check',15):null):null,
    db.columns.filter(c=>!['file'].includes(c.type)).map(c=>item(typeIcon(c),c.name,()=>set(c.id),c.id===v.group?icon('check',15):null)),
    allowSub?[line(),viewItem('group',L('子分组','Sub-group'),subMenu,column(db,v.subGroup)?.name||L('无','None'))]:null,
    line(),toggle(L('隐藏空白分组','Hide empty groups'),v.hideEmpty??v.layout!=='board',(x:boolean)=>edit(({v})=>v.hideEmpty=x))],{align:'right',width:252})
}
function properties(ctx:DatabaseContext,target:Target,mode:'visibility'|'edit'='visibility'){
  const r=pos(target),{db}=ctx,apply=viewEditor(ctx)
  let v=ctx.v
  const edit=mode==='edit'
  const cols:Column[]=edit?db.columns:[...visibleCols(db,v),...db.columns.filter(c=>v.hidden.includes(c.id)&&c.type!=='title')]
  const list=div('menu-scroll')
  const search=input('',L('搜索属性…','Find properties…'),draw)
  function updateInPlace(fn: (v:DatabaseView) => void){
    const scrollTop=list.scrollTop
    const live=apply(({v})=>fn(v))
    if(!live)return
    ctx=live
    v=live.v
    draw()
    list.scrollTop=scrollTop
  }
  function toggleCol(c:Column){
    updateInPlace(v=>{v.hidden=v.hidden.includes(c.id)?v.hidden.filter(id=>id!==c.id):[...v.hidden,c.id]})
  }
  function draw(){
    const q=search.value.trim().toLowerCase()
    list.replaceChildren()
    for(const c of cols.filter(c=>c.name.toLowerCase().includes(q))){
      const hidden=v.hidden.includes(c.id),fixed=!edit&&c.type==='title'
      const button=item(typeIcon(c),c.name,()=>edit?propertySettings(ctx,c,r):!fixed&&toggleCol(c),
        edit?icon('right',14):fixed?icon('lock',14):icon(hidden?'hidden':'eye',16),edit?'':'keep')
      if(hidden&&!edit)button.classList.add('dim-text')
      list.append(button)
    }
    if(!list.childElementCount)list.append(note(L('没有匹配的属性','No matching properties')))
  }
  draw()
  pop(r,[head(edit?L('编辑属性','Edit properties'):L('属性可见性','Property visibility'),()=>settings(ctx,r)),
    div('pad',search),!edit?div('row',btn(null,L('全部显示','Show all'),()=>updateInPlace(v=>{v.hidden=[]}),'btn small subtle'),grow(),
    btn(null,L('全部隐藏','Hide all'),()=>updateInPlace(v=>{v.hidden=db.columns.filter(c=>c.type!=='title').map(c=>c.id)}),'btn small subtle')):null,
    list,line(),item('plus',L('新建属性','New property'),()=>chooseColumnType(ctx,r))],{width:278,align:'right',focus:search})
}
function layoutOptions(ctx:DatabaseContext){
  const {db,v,b}=ctx
  const options=[]
  const edit=viewEditor(ctx)
  const save=<K extends keyof DatabaseView>(key:K,value:DatabaseView[K])=>edit(({v})=>v[key]=value)
  options.push(field(L('打开页面的方式','Open pages in'),select([['side',L('侧边预览','Side peek'),{icon:'panelRight'}],['center',L('居中预览','Center peek'),{icon:'minimize'}],['full',L('整页','Full page'),{icon:'maximize'}]],v.peek||'side',(x:string)=>save('peek',x))))
  if(['table','list','board','gallery'].includes(v.layout))options.push(toggle(L('显示页面图标','Show page icon'),v.showPageIcon!==false,(x:boolean)=>save('showPageIcon',x),'smile'))
  if(v.layout==='table')options.push(toggle(L('全部列自动换行','Wrap all columns'),v.wrapAll,(x:boolean)=>edit(({v})=>{v.wrapAll=x;v.wrap={}}),'wrap'),
    toggle(L('垂直分隔线','Vertical lines'),v.lines!==false,(x:boolean)=>save('lines',x),'panel'),
    toggle(L('显示行号','Show row numbers'),v.rowNumbers,(x:boolean)=>save('rowNumbers',x),'hash'),
    toggle(L('紧凑行高','Compact rows'),v.compact,(x:boolean)=>save('compact',x),'list'))
  if(['gallery','board'].includes(v.layout)){
    const ratio=validCardRatio(v.cardRatio)?v.cardRatio:'auto'
    const sizes:[string,string][]=[['auto',L('默认高度','Default height')],['original',L('原图比例','Original')],['16:9','16:9'],['4:3','4:3'],['1:1','1:1'],['3:4','3:4']]
    if(!sizes.some(([key])=>key===ratio))sizes.push([ratio,ratio])
    sizes.push(['custom',L('自定义…','Custom…')])
    const choose=(choice:string)=>{
      if(choice!=='custom')return save('cardRatio',choice)
      promptText(L('图片比例（宽:高）','Aspect ratio (W:H)'),ratio.includes(':')?ratio:'3:2',value=>{
        const parsed=value.trim().replace('：',':')
        if(!validCardRatio(parsed))return toast(L('请输入 1:4 至 5:1 之间的宽高比','Enter a ratio between 1:4 and 5:1'))
        save('cardRatio',parsed)
      },'3:2')
    }
    options.push(field(L('图片比例','Aspect ratio'),select(sizes,ratio,choose)))
    if(!v.fit)options.push(item('image',L('默认裁切焦点','Default focus'),()=>{
      promptText(L('水平和垂直焦点（0–100）','X and Y focus (0–100)'),(v.focusX??50)+','+(v.focusY??50),value=>{
        const coords=value.trim().split(/[,， ]+/)
        if(coords.length!==2||!coords.every(x=>/^\d{1,3}$/.test(x)&&Number(x)<=100))return toast(L('请输入两个 0 到 100 的整数','Enter two values from 0 to 100'))
        edit(({v})=>{v.focusX=Number(coords[0]);v.focusY=Number(coords[1])})
      },'50,50')
    },span('muted',(v.focusX??50)+'% · '+(v.focusY??50)+'%')))
    options.push(field(L('卡片预览','Card preview'),select([['none',L('无','None')],['cover',L('页面封面','Page cover')],['content',L('页面内容','Page content')],...db.columns.filter(c=>c.type==='file').map(c=>[c.id,c.name])],
      v.preview??(v.layout==='gallery'?'content':'none'),(x:string)=>save('preview',x))),
      field(L('卡片大小','Card size'),select([['small',L('小','Small')],['medium',L('中','Medium')],['large',L('大','Large')]],v.cardSize||'medium',(x:string)=>save('cardSize',x))),
      toggle(L('完整显示图片','Fit image'),v.fit,(x:boolean)=>save('fit',x)))
  }
  if(['calendar','timeline'].includes(v.layout)){
    const props=db.columns.filter(c=>c.type==='date')
    options.push(field(L('日期属性','Show by'),select(props.map(c=>[c.id,c.name,{icon:'calendar'}]),viewDateColumn(db,v)?.id,(id:string)=>save('date',id))),
      toggle(L('周日为一周开始','Start week on Sunday'),v.sunday??(pref.weekStart===0),(x:boolean)=>save('sunday',x)))
  }
  if(v.layout==='chart'){
    options.push(
      field(L('图表类型','Chart type'),select([['bar',L('条形图','Horizontal bar')],['column',L('柱状图','Vertical bar')],['line',L('折线图','Line')],['donut',L('环形图','Donut')]],v.chart||'bar',(x:string)=>save('chart',x))),
      field(L('统计值','Measure'),select([['',L('记录数','Count')],...db.columns.filter(c=>['number','formula','rollup'].includes(c.type)).map(c=>[c.id,c.name])],v.chartValue||'',(x:string)=>save('chartValue',x))),
      ...(v.chartValue?[field(L('聚合方式','Aggregation'),select([['sum',L('求和','Sum')],['avg',L('平均值','Average')],['median',L('中位数','Median')],['min',L('最小值','Min')],['max',L('最大值','Max')]],v.chartAgg||'sum',(x:string)=>save('chartAgg',x)))]:[]),
      field(L('排序方式','Sort'),select([['default',L('默认顺序','Default')],['value_desc',L('按数值降序','Value desc')],['value_asc',L('按数值升序','Value asc')],['label_asc',L('按名称','Label A–Z')]],v.chartSort||'default',(x:string)=>edit(({v})=>{if(x==='default')delete v.chartSort;else v.chartSort=x}))))
  }
  if(['gallery','board','list'].includes(v.layout)){
    options.push(line(),toggle(L('展示模式','Presentation mode'),v.presentation,(on:boolean)=>edit(({v})=>{
      v.presentation=on
      for(const key of ['showNew','showEdit','showCardAdd','showToolbar','showTabs'] as const)delete v[key]
    }),'image'))
    for(const [key,zh,en] of [
      ['showToolbar','工具栏','Toolbar'],['showTabs','视图标签','View tabs'],['showNew','新建按钮','New button'],
      ['showCardAdd','新建占位卡','Add card'],['showEdit','卡片编辑操作','Card editing controls'],
    ] as const)options.push(toggle(L(zh,en),v[key]??!v.presentation,(on:boolean)=>save(key,on)))
  }
  if(!ctx.p.database&&!ctx.expanded)options.push(toggle(L('显示数据库标题','Show database title'),!(b.hideTitle??v.presentation),(x:boolean)=>edit(({b})=>b.hideTitle=!x)))
  return options
}
function hasViewState(v:View):v is DatabaseView{
  return !!(v.filters&&v.sorts&&v.hidden&&v.widths&&v.wrap&&v.calc)
}
function layoutsMenu(ctx:DatabaseContext,target:Target,adding=false){
  const r=pos(target),{v}=ctx,edit=viewEditor(ctx)
  const choose=(kind:string)=>edit(({b,v,db})=>{
    if(adding){
      let name=layoutName(kind)
      for(let i=2;b.views.some(v=>v.name===name);i++)name=layoutName(kind)+' '+i
      const next=S.configureView?.(db,kind,name)
      if(!next||!hasViewState(next))return
      b.views.push(next);pref.views[b.id]=next.id;preferences()
    }else{
      const config=S.configureView?.(db,kind)
      if(!config)return
      if(!v.group&&config.group)v.group=config.group
      if(!v.date&&config.date)v.date=config.date
      if(kind==='chart'){
        if(!v.chart&&config.chart)v.chart=config.chart
        if(v.chartValue===undefined&&config.chartValue)v.chartValue=config.chartValue
      }
      S.rows.delete(b.id)
      v.layout=kind
    }
  })
  pop(r,[head(adding?L('添加视图','New view'):L('布局','Layout'),adding?null:()=>settings(ctx,r)),
    div('layout-choices',Object.keys(layouts).map(k=>btn(k,layoutName(k),()=>{dismiss();choose(k)},'layout-choice '+(!adding&&v.layout===k?'selected':''),'',23))),
    !adding?[line(),layoutOptions(ctx)]:null],{width:309,sheet:true,align:'right'})
}
function copyLink(ctx:DatabaseContext){
  const {b,v,p}=ctx
  copyText(pageURL(p,{block:b.id,view:v.id}))
}
const viewGlyphs=[...Object.keys(layouts),'star','clock','page','checkSquare','folder','flag','book','archive','heart','sparkles','person','pin']
const viewIcon=(v:DatabaseView)=>v.glyph&&viewGlyphs.includes(v.glyph)?v.glyph:v.layout
const viewTip=(v:DatabaseView)=>v.description?v.name+' · '+v.description.replace(/\s+/g,' '):v.name
const tabStyle=(ctx:DatabaseContext)=>pref.viewLabels?.[ctx.db.id]||'both'
const displayOptions=(ctx:DatabaseContext)=>[
  ['both',L('图标和文本','Icon and text'),'panel'],
  ['icon',L('仅图标','Icon only'),'square'],
  ['text',L('仅文本','Text only'),'type']
].map(([mode,text,ic])=>item(ic,text,()=>{
  pref.viewLabels={...pref.viewLabels,[ctx.db.id]:mode}
  preferences()
  S.render('db:'+ctx.db.id)
},tabStyle(ctx)===mode?icon('check',15):null))

// The view's name, icon and description belong to this view. A close with
// no edits, or Escape, must not write to the database or rename its source.
function viewIdentity(ctx:DatabaseContext){
  const {v}=ctx,locked=ctx.configLocked,edit=viewEditor(ctx)
  const original={name:v.name,description:v.description||'',glyph:v.glyph||''}
  let glyph=original.glyph
  const name=input(original.name,L('视图名称','View name'),null,{
    class:'input view-name',readOnly:locked,onkeydown:(e:KeyboardEvent)=>{if(e.key==='Enter'){stop(e);dismiss()}}
  })
  const description=makeTextarea({class:'input view-description',rows:2,readOnly:locked,
    'aria-label':L('视图描述','View description'),placeholder:L('添加视图描述…','Add view description…'),value:original.description,
    onkeydown:(e:KeyboardEvent)=>{if(!e.isComposing&&e.key==='Enter'&&(e.metaKey||e.ctrlKey)){stop(e);dismiss()}}
  })
  const choices=div('view-icons')
  description.hidden=choices.hidden=true
  const info=ib('info',original.description?L('查看视图描述','View description'):L('添加视图描述','Add view description'),
    ()=>expand(description),'view-info',16)
  const button=ib(viewIcon(v),L('更改视图图标','Change view icon'),()=>expand(choices),'view-glyph',17)
  button.disabled=locked
  info.hidden=locked&&!original.description
  button.setAttribute('aria-expanded','false')
  info.setAttribute('aria-expanded','false')
  if(original.description)info.dataset.tip=original.description
  const row=div('view-identity',button,div('view-identity-field',name,info))
  const field=div('view-identity-group',row,description,choices)
  function expand(el:HTMLElement|null){
    const opening=el?.hidden
    description.hidden=!(opening&&el===description)
    choices.hidden=!(opening&&el===choices)
    info.setAttribute('aria-expanded',String(!description.hidden))
    button.setAttribute('aria-expanded',String(!choices.hidden))
    field.closest('.popover')?.reposition?.()
    if(opening){
      animateUI(el,[{opacity:0,transform:'translateY(-4px)'},{opacity:1,transform:'none'}],170)
      if(el===description)description.focus({preventScroll:true})
    }
  }
  function selectIcon(id:string){
    glyph=id
    button.replaceChildren(icon(id||v.layout,17))
    expand(null)
    button.focus({preventScroll:true})
  }
  const names:Record<string,[string,string]>={star:['星标','Star'],clock:['时钟','Clock'],page:['页面','Page'],checkSquare:['任务','Task'],
    folder:['文件夹','Folder'],flag:['旗帜','Flag'],book:['书籍','Book'],archive:['归档','Archive'],
    heart:['心形','Heart'],sparkles:['闪光','Sparkles'],person:['人员','Person'],pin:['图钉','Pin']}
  if(!locked)for(const id of viewGlyphs){
    const b=ib(id,L(...(layouts[id as keyof typeof layouts]||names[id])),()=>selectIcon(id),'',17)
    b.dataset.glyph=id
    choices.append(b)
  }
  if(!locked)choices.append(btn('undo',L('恢复默认图标','Reset icon'),()=>selectIcon(''),'btn small subtle', '',14))
  function save(reason:string){
    if(locked||reason==='escape'||!ctx.b.views.includes(v))return
    const update:IdentityChanges={}
    if(name.value!==original.name&&name.value.trim()&&name.value.trim()!==v.name)update.name=name.value.trim()
    if(description.value!==original.description)update.description=description.value.trim()
    if(glyph!==original.glyph)update.glyph=glyph
    if(!Object.keys(update).length)return
    edit(({v})=>{
      for(const [key,value] of Object.entries(update) as [keyof IdentityChanges,string][]){if(value)v[key]=value;else delete v[key]}
    })
  }
  return {field,save,focus:!locked&&!matchMedia('(max-width:680px), (pointer:coarse)').matches?name:null}
}
function dbSourceTitle(ctx:DatabaseContext){
  const host=S.doc?.pages[ctx.db.page]
  return host?title(host):ctx.db.title
}
function viewOptions(ctx:DatabaseContext,target:Target){
  const r=pos(target),{p,b,v}=ctx,edit=viewEditor(ctx)
  pop(r,[
    b.linked?item('arrowUpRight',L('前往数据源','Open source'),()=>openSource(ctx),dbSourceTitle(ctx)):null,
    item('database',L('管理数据源','Manage data sources'),()=>sourceMenu(ctx,r)),
    item('settings',L('编辑视图','Edit view'),()=>settings(ctx,r)),
    submenu('eye',L('显示方式','Display as'),()=>displayOptions(ctx)),
    !ctx.configLocked?[item('pen',L('重命名','Rename'),()=>promptText(L('视图名称','View name'),v.name,(name:string)=>{if(name.trim())edit(({v})=>v.name=name.trim())})),
    item('duplicate',L('复制视图','Duplicate view'),()=>{
      edit(({b,v})=>{
        const other={...clone(v),id:uid(),name:v.name+L(' 副本',' copy')}
        b.views.splice(b.views.indexOf(v)+1,0,other)
        pref.views[b.id]=other.id;preferences()
      })
    })]:null,
    item('link',L('复制视图链接','Copy link to view'),()=>copyLink(ctx)),
    S.team&&!S.team.public?S.team.pinViewItem(p,b,v):null,
    item('download',L('导出视图为 CSV','Export view as CSV'),()=>S.exportCSV?.(ctx)),
    !ctx.configLocked&&b.views.length>1?[line(),item('trash',L('删除视图','Delete view'),()=>confirmAction(L('删除视图？','Delete view?'),
      L('记录会保留在其他视图中。','Records will stay available in other views.'),()=>edit(({b,v})=>{
        if(b.views.length<2)return
        b.views=b.views.filter(x=>x.id!==v.id);pref.views[b.id]=b.views[0].id;preferences()
      }),L('删除','Delete'),true),null,'danger')]:null
  ],{width:220,sheet:true})
}
function subitems(ctx:DatabaseContext,r:Target){
  const {db,v}=ctx,edit=viewEditor(ctx)
  const nested=['table','list'].includes(v.layout)
  const options=[...(nested?[['nested',L('折叠嵌套','Nested in toggle')]]:[]),
    ['flat',L('平铺所有项目','Flattened list')],['parents',L('仅父项目','Parent items only')],['children',L('仅子项目','Sub-items only')]]
  const current=v.subitems||'nested'
  pop(r,[head(L('子项目','Sub-items'),()=>settings(ctx,r)),label(L('在此视图中显示','Show in this view')),
    options.map(([id,text])=>item('list',text,()=>edit(({db,v})=>{db.subitems=true;v.subitems=id}),
      db.subitems&&id===(!nested&&current==='nested'?'flat':current)?icon('check',15):null)),
    line(),note(L('点击行首六点添加子项目。按住 Alt 拖动记录到父项目也能建立层级。父项目进入回收站时，子项目会一起隐藏。','Use row options or Alt-drag a record onto its parent. Trashing a parent hides its sub-items.'))],
    {width:280,align:'right'})
}
// A single settings root keeps view identity above data-source actions.
// The same actions are used by the compact toolbar and its settings panel.
function viewItem(symbol:string|Node,text:string,run:()=>void,value?:string|number){
  const after=span('view-option-meta',value!==undefined&&value!==''?span('truncate',String(value)):null,icon('right',14))
  return item(symbol,text,run,after)
}
// An inline source may have been removed while other views still use the
// database. Keep the original permissions and open the surviving view by ID.
export function openSource(ctx:DatabaseContext){
  const {db,p,b}=currentView(ctx)
  if(!S.doc)return
  const source=sourceBlock(S.doc,db)
  dismiss()
  if(source)return S.navigate(S.doc.pages[db.page],{block:source.id})
  if(S.expanded?.id!==b.id)S.expandDB?.(p,b)
}
function sourceMenu(ctx:DatabaseContext,r:Target){
  if(!S.doc)return
  const {db,b}=ctx,p=S.doc.pages[db.page]
  const links=[]
  for(const page of Object.values(S.doc.pages)){
    if(page.template||trashed(S.doc,page))continue
    for(const entry of page.blocks)if(entry.type==='database'&&entry.db===db.id&&entry.linked){
      links.push(item('arrowUpRight',title(page),()=>S.navigate(page,{block:entry.id}),entry.id===b.id?icon('check',15):null))
    }
  }
  const name=db.title||title(p)
  pop(r,[head(L('管理数据源','Manage data sources'),()=>settings(ctx,r)),
    label(L('数据源','Data source')),
    item('database',name,()=>openSource(ctx),icon('arrowUpRight',14)),
    !ctx.configLocked?viewItem('list',L('编辑属性','Edit properties'),()=>properties(ctx,r,'edit')):null,
    S.store?.private?item('id',L('复制数据库 ID','Copy database ID'),()=>copyText(db.id)):null,
    links.length?[line(),label(L('链接的数据库','Linked databases')),div('menu-scroll',links)]:null
  ],{width:286,align:'right',sheet:true})
}
function extraSettings(ctx:DatabaseContext,r:Target){
  const {b,v}=ctx,edit=viewEditor(ctx)
  pop(r,[head(L('更多设置','More settings'),()=>settings(ctx,r)),
    !ctx.configLocked?[
      item('plus',L('添加视图','Add view'),()=>layoutsMenu(ctx,r,true)),
      viewItem(viewIcon(v),L('当前视图选项','Current view options'),()=>viewOptions(ctx,r),v.name),
      !ctx.p.database&&!ctx.expanded?toggle(L('显示数据库标题','Show database title'),!b.hideTitle,(x:boolean)=>{
        dismiss();edit(({b})=>b.hideTitle=!x)
      },'type'):null,
      toggle(L('显示筛选和排序栏','Show filter and sort bar'),v.showRules,(value:boolean)=>{
        edit(live=>{S.showFilters.delete(filterKey(live));live.v.showRules=value})
      },'filter'),
      viewItem('list',L('子项目','Sub-items'),()=>subitems(ctx,r))
    ]:null,
    S.team?.ai?.databaseItems?.(ctx),line(),
    S.canMergeCSV?.(ctx)?item('upload',L('合并 CSV','Merge with CSV'),()=>S.mergeCSV?.(ctx)):null,
    item('download',L('导出 CSV','Export CSV'),()=>S.exportCSV?.(ctx))
  ],{width:286,sheet:true,align:'right'})
}
const toolsFor=(ctx:DatabaseContext):TeamDatabaseTools=>S.team?.ai?.databaseTools?.(ctx)||{}
function automationMenu(ctx:DatabaseContext,target:Target,back?:()=>void){
  const r=pos(target),tools=toolsFor(ctx)
  if(!tools.automation)return
  pop(r,[head(L('自动化','Automations'),back),tools.automation()],{width:286,align:'right',sheet:true,cls:'db-automations'})
}
function fillMenu(ctx:DatabaseContext,target:Target,back?:()=>void){
  const r=pos(target),tools=toolsFor(ctx)
  if(!tools.fill||!tools.columns)return
  const {fill,columns}=tools
  const q=input('',L('搜索属性…','Search properties…'),draw)
  const list=div('menu-scroll')
  function draw(){
    const filtered=columns.filter(c=>c.name.toLowerCase().includes(q.value.trim().toLowerCase()))
    list.replaceChildren(...filtered.map(c=>viewItem(typeIcon(c),c.name,()=>fill(c),typeName(c.type))))
    if(!filtered.length)list.append(note(L('没有匹配的属性','No matching properties')))
  }
  draw()
  pop(r,[head(L('AI 自动填充','AI Autofill'),back),div('pad',q),list],{width:286,align:'right',sheet:true,cls:'db-autofill'})
}
export function settings(ctx:DatabaseContext,target:Target){
  if(!S.doc)return
  ctx=currentView(ctx)
  const r=pos(target),{b,v,db}=ctx,source=sourceBlock(S.doc,db)
  const page=S.doc.pages[db.page]
  const identity=viewIdentity(ctx),effective=filteredView(ctx),tools=toolsFor(ctx),ownsView=viewOwner()
  const back=()=>settings(ctx,r)
  const edit=viewEditor(ctx)
  const chartChange=(apply:(view:DatabaseView)=>void)=>{
    const live=edit(({v})=>apply(v))
    if(live)settings(live,r)
  }
  const linked=b.linked&&page&&(source||!ctx.expanded)
  const origin=item('source',L('来源','Source'),()=>{if(linked)openSource(ctx)},
    span('meta truncate',db.title||title(page)),'view-source')
  origin.disabled=!linked
  const chartKindLabels:Record<string,string>={bar:L('条形图','Horizontal bar'),column:L('柱状图','Vertical bar'),line:L('折线图','Line'),donut:L('环形图','Donut')}
  const chartTypeMenu=()=>{
    const cur=v.chart||'bar'
    pop(r,[head(L('图表类型','Chart type'),back),
      ...[['column',L('柱状图','Vertical bar')],['bar',L('条形图','Horizontal bar')],['line',L('折线图','Line')],['donut',L('环形图','Donut')]].map(([id,txt])=>
        item('chart',txt,()=>chartChange(v=>{v.chart=id}),cur===id?icon('check',15):null))
    ],{width:252,align:'right',sheet:true})
  }
  const chartMeasureMenu=()=>{
    const numeric=db.columns.filter(c=>['number','formula','rollup'].includes(c.type))
    const curAgg=v.chartAgg||'sum'
    const aggLabels: Record<string, string>={sum:L('求和','Sum'),avg:L('平均值','Average'),median:L('中位数','Median'),min:L('最小值','Min'),max:L('最大值','Max')}
    pop(r,[head(L('统计值','Measure'),back),
      item('hash',L('记录数','Count'),()=>chartChange(v=>{v.chartValue='';delete v.chartAgg}),!v.chartValue?icon('check',15):null),
      ...numeric.map(c=>item('hash',(aggLabels[curAgg]||aggLabels.sum)+' · '+c.name,()=>chartChange(v=>{v.chartValue=c.id;if(!v.chartAgg)v.chartAgg='sum'}),v.chartValue===c.id?icon('check',15):null)),
      ...(v.chartValue?[
        line(),label(L('聚合方式','Aggregation')),
        ...Object.entries(aggLabels).map(([id,txt])=>item('sigma',txt,()=>chartChange(v=>{v.chartAgg=id}),curAgg===id?icon('check',15):null))
      ]:[]),
      line(),
      item('plus',L('新建数值列','New number property'),()=>{
        const live=addChartMeasure(edit)
        if(live)settings(live,r)
      })
    ],{width:262,align:'right',sheet:true})
  }
  const controls=!ctx.configLocked?[
    viewItem(v.layout,L('布局','Layout'),()=>layoutsMenu(ctx,r),layoutName(v.layout)),
    ...(v.layout==='chart'?[
      viewItem('chart',L('图表类型','Chart type'),chartTypeMenu,chartKindLabels[v.chart||'bar']||chartKindLabels.bar),
      viewItem('hash',L('统计值','Measure'),chartMeasureMenu,column(db,v.chartValue)?.name||L('记录数','Count')),
    ]:[]),
    viewItem('eye',L('属性是否可见','Property visibility'),()=>properties(ctx,r),visibleCols(db,v).length),
    viewItem('filter',L('筛选','Filter'),()=>filters(ctx,r),effective.filters.length||''),
    viewItem('sort',L('排序','Sort'),()=>sorts(ctx,r),effective.sorts.length||''),
    viewItem('group',L('分组','Group'),()=>groups(ctx,r),column(db,v.group)?.name),
    viewItem('paint',L('条件颜色','Conditional color'),()=>filters(ctx,r,null,'colors'),v.colors?.length||'')
  ]:null
  const panel=pop(r,[label(L('查看设置','View settings')),identity.field,controls,
    item('link',L('拷贝视图链接','Copy link to view'),()=>copyLink(ctx)),
    line(),label(L('数据源设置','Data source settings')),origin,
    !ctx.configLocked?viewItem('list',L('编辑属性','Edit properties'),()=>properties(ctx,r,'edit')):null,
    tools.automation?viewItem('bolt',L('自动化','Automations'),()=>automationMenu(currentView(ctx),r,back)):null,
    tools.fill?viewItem('autofill',L('AI 自动填充','AI Autofill'),()=>fillMenu(currentView(ctx),r,back)):null,
    viewItem('more',L('更多设置','More settings'),()=>extraSettings(currentView(ctx),r)),
    line(),viewItem('database',L('管理数据源','Manage data sources'),()=>sourceMenu(currentView(ctx),r)),
    canLock(ctx)?toggle(L('锁定数据库','Lock database'),db.locked,(x:boolean)=>{
      dismiss()
      const live:DatabaseContext|undefined=S.context?.(b.id)
      if(!ownsView()||!live?.root.isConnected||live.p.id!==ctx.p.id||live.db.id!==db.id||
        live.v.id!==v.id||!canLock(live))return toast(L('视图或权限已变化，请重新打开设置。','The view or permissions changed. Reopen settings.'))
      if(!!live.db.locked!==x)viewChange(live,()=>live.db.locked=x)
    },db.locked?'lock':'unlock'):null
  ],{width:282,sheet:true,align:'right',cls:'view-settings-pop',alignRow:$('.view-identity',identity.field),focus:identity.focus,close:identity.save})
  panel.setAttribute('aria-label',L('视图设置','View settings'))
}
function canLock(ctx:DatabaseContext){
  const {db,locked}=ctx
  if(locked||!S.doc||S.doc.pages[db.page]?.locked)return false
  if(!S.team)return true
  return !S.team.public&&S.team.canEdit(ctx.p)&&(S.team.info.dbRoles[db.id]??(S.base?.dbs[db.id]?0:5))>=(db.locked?5:4)&&!S.team.info.schemaLocked[db.id]
}
export function recordTemplate(db:Database,id:string){
  const p=S.doc?.pages[id]
  return p?.template&&p.db===db.id&&!trashed(S.doc,p)&&(!S.team||S.team.role(p)>0)?p:null
}
function templateSummary(db:Database,p:Page){
  if(!S.doc)return ''
  const parts=[]
  for(const c of db.columns){
    if(c.type==='title'||readOnly.includes(c.type))continue
    const text=c.type==='check'?(p.props[c.id]?c.name:''):display(S.doc,p,c).trim()
    if(text)parts.push(text.slice(0,24))
    if(parts.length===2)break
  }
  if(parts.length)return parts.join(' · ')
  for(const b of p.blocks||[]){
    const text=stripHtmlToText(b.html||'').trim()||b.caption||b.media?.name||''
    if(text)return text.slice(0,24)
  }
  return ''
}
export function newOptions(ctx:DatabaseContext,target:Target){
  ctx=currentView(ctx)
  const {db}=ctx,r=pos(target)
  const templates=db.templates.map(id=>recordTemplate(db,id)).filter((p):p is Page=>!!p)
  const titleCounts=new Map<string, number>()
  for(const p of templates)titleCounts.set(title(p),(titleCounts.get(title(p))||0)+1)
  const summaries=new Map<string, string>()
  const summaryCounts=new Map<string, number>()
  for(const p of templates){
    const name=title(p)
    if((titleCounts.get(name)||0)<2)continue
    const sum=templateSummary(db,p)
    summaries.set(p.id,sum)
    const key=name+'\0'+sum
    summaryCounts.set(key,(summaryCounts.get(key)||0)+1)
  }
  const dupOrder=new Map<string, number>()
  const manage=()=>{
    const live:DatabaseContext|undefined=S.context?.(ctx.b.id)
    if(live&&live.db===db&&live.p===ctx.p&&live.v===ctx.v&&!live.configLocked&&!live.locked&&!live.orderLocked&&
      (!S.team||!S.team.public&&(S.team.info.dbRoles[db.id]??5)>=4))return live
    toast(L('模板或权限已更新，请重新打开菜单','Templates or permissions changed. Reopen the menu.'))
  }
  const more=(p:Page,t:Target)=>{
    const withTemplate=(fn:(live:DatabaseContext)=>void)=>()=>{
      const live=manage()
      if(!live)return
      if(!db.templates.includes(p.id)||recordTemplate(db,p.id)!==p)
        return toast(L('模板已更新，请重新选择','Template changed. Choose it again.'))
      fn(live)
    }
    pop(t,[
      item('pen',L('编辑模板','Edit template'),withTemplate(live=>live.open(p))),
      item('check',db.default===p.id?L('取消默认','Remove default'):L('设为默认','Set as default'),
        withTemplate(live=>recordChange(live,null,true,()=>db.default=db.default===p.id?'':p.id))),
      item('duplicate',L('创建副本','Duplicate'),withTemplate(live=>recordChange(live,null,true,
        ()=>{if(S.doc)copyPage(S.doc,p,{title:title(p)+L(' 副本',' copy'),locked:false},true,copyAccess())}))),
      !p.locked?item('trash',L('删除模板','Delete template'),withTemplate(live=>{
        recordChange(live,p,true,()=>{if(S.doc)trashPage(S.doc,p)})
        if(p.trash&&S.peekId===p.id)S.closePeek?.()
      }),null,'danger'):null
    ],{width:200,align:'right'})
  }
  pop(r,[label(L('新建记录','New page')),item('blank',L('空白页面','Empty page'),()=>ctx.add({template:null})),line(),
    label(L('模板','Templates')),templates.map(p=>{
      const name=title(p)
      const duplicate=(titleCounts.get(name)||0)>1
      const sum=summaries.get(p.id)||''
      const key=name+'\0'+sum
      let disambig=''
      if(duplicate){
        const ordinal=(dupOrder.get(name)||0)+1
        dupOrder.set(name,ordinal)
        disambig=sum&&summaryCounts.get(key)===1?sum:[sum,'#'+ordinal].filter(Boolean).join(' · ')
      }
      const meta=[disambig,p.id===db.default?L('默认','Default'):''].filter(Boolean).join(' · ')
      const choose=item(pageIcon(p,16),name,()=>ctx.add({template:p.id}),meta||null)
      choose.dataset.template=p.id
      if(disambig){
        choose.setAttribute('aria-label',name+' · '+disambig+(p.id===db.default?' · '+L('默认','Default'):''))
        choose.dataset.tip=name+' · '+disambig
      }
      const actions=!ctx.configLocked?ib('more',L('模板选项','Template options'),(_e:MouseEvent,t:HTMLButtonElement)=>more(p,t),'tiny',16):null
      if(actions)actions.dataset.template=p.id
      const rowEl=div('option-line',choose,actions)
      rowEl.dataset.template=p.id
      return rowEl
    }),
    !ctx.configLocked?item('plus',L('新建模板','New template'),()=>{
      const live=manage()
      if(!live)return
      let p:Page|undefined
      recordChange(live,null,true,()=>{if(S.doc)p=row(S.doc,db,'',{}, {template:true},S.team?.info)})
      if(p&&S.doc?.pages[p.id]===p)live.open(p,{focus:true})
    }):null],{width:280,sheet:true,align:'right'})
}
function selectView(ctx:DatabaseContext,view:DatabaseView){
  const [path,query]=location.hash.split('?')
  const params=new URLSearchParams(query)
  if(path==='#/'+ctx.p.id&&params.get('block')===ctx.b.id&&params.has('view')){
    params.set('view',view.id)
    history.replaceState(history.state,'',path+'?'+params)
  }
  pref.views[ctx.b.id]=view.id;preferences();S.cell=null;S.rows.delete(ctx.b.id)
  S.render('db:'+ctx.db.id)
}
function mobileViews(ctx:DatabaseContext,target:Target){
  const {b,v,p}=ctx,r=pos(target)
  pop(r,[
    label(L('切换视图','Switch view')),
    b.views.map(view=>item(viewIcon(view),view.name,()=>{
      if(view.id!==v.id)selectView(ctx,view)
    },view.id===v.id?icon('check',18):null)),
    !ctx.configLocked?item('plus',L('添加视图','Add view'),()=>layoutsMenu(ctx,r,true)):null,
    line(),item('more',L('当前视图选项','Current view options'),()=>viewOptions(ctx,r)),
    !p.database?item(ctx.expanded?'minimize':'maximize',ctx.expanded?L('返回页面','Back to page'):L('展开为整页','Expand as full page'),()=>S.expandDB?.(p,b)):null
  ],{width:268,sheet:true})
}
export function toolbar(ctx:DatabaseContext,inlineTitle:HTMLElement|null=null){
  const {p,b,v,db}=ctx
  const tabs=div('db-tabs')
  const style=tabStyle(ctx)
  if(!inlineTitle)for(const view of b.views){
    const changeView=()=>selectView(ctx,view)
    const t=btn(style==='text'?null:viewIcon(view),style==='icon'?null:view.name,(_e:MouseEvent,t:HTMLButtonElement)=>view.id===v.id?viewOptions(ctx,t):changeView(),
      'view-tab'+(view.id===v.id?' active':'')+(style==='icon'?' icon-only':''),viewTip(view),16)
    t.setAttribute('aria-label',view.name)
    if(view.description)t.setAttribute('aria-description',view.description)
    t.dataset.view=view.id;t.dataset.menuAction='view:'+view.id;t.setAttribute('role','tab');t.setAttribute('aria-selected',view.id===v.id)
    t.oncontextmenu=(e:MouseEvent)=>{stop(e);if(view.id!==v.id)changeView();viewOptions({...ctx,v:view},e)}
    if(!ctx.configLocked){
      t.draggable=true
      t.ondragstart=(e:DragEvent)=>{S.drag={type:'view',id:b.id,view};e.stopPropagation();e.dataTransfer?.setData('text/plain',view.name)}
      t.ondragend=()=>S.drag=null
      t.ondragover=(e:DragEvent)=>{if(S.drag?.type==='view'&&S.drag.id===b.id){stop(e);t.classList.add('drop-over')}}
      t.ondragleave=()=>t.classList.remove('drop-over')
      t.ondrop=(e:DragEvent)=>{
        const d=S.drag
        if(d?.type!=='view'||d.id!==b.id)return
        stop(e);S.drag=null;t.classList.remove('drop-over')
        const source=b.views.find(v=>v===d.view)
        if(source)viewChange(ctx,()=>moveTo(b.views,source,view,e.clientX>pos(t).left+pos(t).width/2))
      }
    }
    tabs.append(t)
  }
  if(!ctx.configLocked){
    const add=ib('plus',L('添加视图','Add view'),(_e:MouseEvent,t:HTMLButtonElement)=>layoutsMenu(ctx,t,true),'add-view',17)
    if(inlineTitle)inlineTitle.insertBefore(add,$('.db-name-more',inlineTitle))
    else tabs.append(add)
  }
  const actions=div('db-actions')
  const search=ib('search',L('搜索','Search'),()=>{S.query[b.id]='';S.render('db:'+db.id);queueMicrotask(()=>$('.database[data-block="'+b.id+'"] .db-search input')?.focus())},'search-action')
  const compact=p.showcase&&v.presentation&&!ctx.expanded
  let searchBox:HTMLElement|null=null
  if(S.query[b.id]!=null){
    const close=()=>{
      searchSessionFor(b.id).cancel()
      delete S.query[b.id]
      S.render('db:'+db.id)
      queueMicrotask(()=>{
        const root=S.context?.(b.id)?.root
        if(root?.isConnected&&(document.activeElement===document.body||root.contains(document.activeElement)))
          $('.db-toolbar .search-action',root)?.focus({preventScroll:true})
      })
    }
    const searchText=(txt:string)=>{
      S.query[b.id]=txt
      const session=searchSessionFor(b.id)
      const delay=ctx.db.order.length>2000?85:20
      session.runDebounced(delay,token=>{
        if(!session.isCurrent(token))return
        const live=S.context?.(b.id)||ctx
        if(live.root?.isConnected)S.redrawRows?.(live)
      })
    }
    const field=input(S.query[b.id],compact?L('输入并搜索…','Type to search…'):L('搜索…','Search…'),(txt,e)=>{
      if(!isComposingInput(e.target)&&!(e as InputEvent).isComposing)searchText(txt)
    },{oncompositionstart:()=>searchSessionFor(b.id).cancel(),oncompositionend:()=>searchText(field.value),
      onkeydown:(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing){stop(e);close()}},class:'plain-input'})
    searchBox=div('db-search',icon('search',16),field,ib('x',L('关闭搜索','Close search'),close,'tiny',14))
    if(!compact)actions.append(searchBox)
  }
  if(canBrowse(ctx)){
    append(actions,ib('filter',L('筛选','Filter'),(_e:MouseEvent,t:HTMLButtonElement)=>toggleFilters(ctx,t),'filter-action',17),
      ib('sort',L('排序','Sort'),(_e:MouseEvent,t:HTMLButtonElement)=>sorts(ctx,t),'sort-action'+(v.sorts.length?' blue':''),17))
  }
  const tools=toolsFor(ctx)
  if(tools.automation)actions.append(ib('bolt',L('自动化','Automations'),(_e:MouseEvent,t:HTMLButtonElement)=>automationMenu(ctx,t),'automation-action',17))
  if(tools.fill)actions.append(ib('autofill',L('AI 自动填充','AI Autofill'),(_e:MouseEvent,t:HTMLButtonElement)=>fillMenu(ctx,t),'autofill-action',17))
  if(!searchBox)actions.append(search)
  else if(compact)actions.append(searchBox)
  if(!p.database)actions.append(ib(ctx.expanded?'minimize':'maximize',ctx.expanded?L('返回页面','Back to page'):L('展开为整页','Expand as full page'),()=>S.expandDB?.(p,b),'expand-action',17))
  actions.append(ib(ctx.configLocked?'lock':'settings',L('视图设置','View settings'),(_e:MouseEvent,t:HTMLButtonElement)=>settings(ctx,t),'view-settings',18))
  if(!ctx.locked&&!ctx.orderLocked&&v.layout!=='form'){
    actions.append(div('new-split',btn('plus',L('新建','New'),()=>ctx.add(),'new-record'),ib('down',L('更多新建选项','More add options'),(_e:MouseEvent,t:HTMLButtonElement)=>newOptions(ctx,t),'new-arrow',15)))
  }
  const picker=btn(viewIcon(v),v.name,(_e:MouseEvent,t:HTMLButtonElement)=>mobileViews(ctx,t),'mobile-view')
  picker.append(icon('down',15))
  picker.setAttribute('aria-haspopup','dialog')
  picker.setAttribute('aria-label',L('切换视图，当前为','Switch view, current view ')+v.name)
  // Keep a keyboard-reachable exit even with every display control hidden.
  const showTools=(v.showToolbar??!v.presentation)||S.query[b.id]!=null||ctx.expanded
  const showTabs=(v.showTabs??!v.presentation)||ctx.expanded
  if(!(v.showNew??!v.presentation))actions.querySelector('.new-split')?.remove()
  if(!showTools){
    for(const child of Array.from(actions.children))if(!child.matches('.new-split,.view-settings'))child.remove()
    if(ctx.configLocked)actions.querySelector('.view-settings')?.remove()
    else actions.querySelector('.view-settings')?.classList.add('presentation-gear')
  }
  if(compact&&showTools){
    // The visible actions belong to this view. Keep configuration one click
    // away without inserting a second title or changing the card positions.
    actions.querySelectorAll('.automation-action,.autofill-action,.expand-action').forEach(el=>el.remove())
    if(showTabs||inlineTitle)actions.querySelector('.view-settings')?.remove()
    else actions.querySelector('.view-settings')?.classList.add('compact-settings')
    tabs.querySelector('.add-view')?.remove()
    inlineTitle?.querySelector('.add-view')?.remove()
  }
  if(!showTabs)inlineTitle?.querySelector('.add-view')?.remove()
  const row=div('toolbar',inlineTitle||(showTabs?[tabs,picker]:null),actions)
  if(!inlineTitle&&!showTabs&&!showTools&&!actions.querySelector('.new-split'))row.classList.add('presentation-toolbar')
  const bar=div('db-toolbar',row)
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label',L('视图','View')+' · '+v.name)
  if(v.description)bar.setAttribute('aria-description',v.description)
  const gear=$('.view-settings',bar)
  if(inlineTitle&&gear)gear.dataset.tip=L('视图设置','View settings')+' · '+viewTip(v)
  for(const role of ['view-settings','automation-action','autofill-action','add-view','new-arrow','mobile-view','sort-action','filter-action']){
    const action=$('.'+role,bar)
    if(action)action.dataset.menuAction=role
  }
  if(showTools)renderRules(ctx,bar)
  if(!inlineTitle)queueMicrotask(()=>{
    const active=$('.active',tabs)
    if(active&&(active.offsetLeft<tabs.scrollLeft||active.offsetLeft+active.offsetWidth>tabs.scrollLeft+tabs.clientWidth))tabs.scrollLeft=Math.max(0,active.offsetLeft-5)
  })
  return bar
}
export function setupViews(){
  Object.assign(S,{filters,sorts,applySorts:(ctx:DatabaseContext,sorts:Sort[])=>applyRules(ctx,{sorts}),groups,properties,viewSettings:settings,addView:(ctx:DatabaseContext,t:Target)=>layoutsMenu(ctx,t,true)})
}
