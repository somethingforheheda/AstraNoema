// Browser entry for motion.mjs. Boot the real editor, keep workspace and clipboard inside the test.
import '../../public/app.js'
import { team } from '../../client/team.ts'
import { S, flush } from '../../public/state.js'
import { block, col, createDB, newPage, newView, row, workspace } from '../../public/model.js'
import { renderSidebar } from '../../public/navigation.js'
import { pageHistory } from '../../public/history.js'
import { templateGallery } from '../../public/templates.js'
import { renderLayout } from '../../public/layouts.js'
import * as motion from '../../public/motion.js'
import * as ui from '../../public/ui.js'
import { changePane, exitPane, paneLive } from '../../client/panels.ts'
import { clip } from '../../client/widgets.ts'
import { sidebar } from '../../client/sidebar.ts'
import { historyPage, share } from '../../client/members.ts'
import { openSettings } from '../../client/settings.ts'

const { div, btn, pref } = ui
const q = (selector, root = document) => root.querySelector(selector)
const all = (selector, root = document) => [...root.querySelectorAll(selector)]
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const css = el => getComputedStyle(el)
const check = (ok, message) => { if (!ok) throw Error(message) }
const near = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance
const matrix = el => new DOMMatrixReadOnly(css(el).transform === 'none' ? '' : css(el).transform)
const finite = el => el.getAnimations().filter(a => Number.isFinite(a.effect.getComputedTiming().endTime))
// Seek the browser's real animation rather than racing wall-clock delays on slow CI machines.
function sample(el, fraction, property = 'opacity') {
  const list = finite(el)
  check(list.length, 'no active animation on ' + el?.className)
  for (const a of list) {
    a.pause()
    const { delay, duration } = a.effect.getTiming()
    a.currentTime = delay + duration * fraction
  }
  return css(el)[property]
}
function end(el) { for (const a of el.getAnimations({ subtree: true })) if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish() }
function stage(...nodes) {
  q('#stage')?.remove()
  const el = div('', ...nodes)
  el.id = 'stage'
  el.style.cssText = 'position:fixed;z-index:22;top:80px;left:300px;width:780px;background:var(--bg);padding:16px'
  document.body.append(el)
  return el
}
function seed() {
  const doc = S.doc = workspace()
  const home = doc.pages.host = newPage('Motion', null, { id: 'host', icon:'🌱' })
  pref.lang='zh'
  doc.home = S.pageId = home.id
  doc.pages.child = newPage('Child', home.id, { id:'child' })
  const status = col('status','Status')
  const table = createDB(doc, home, 'QA', [col('title'), status], [newView(),newView('list')])
  const db = doc.dbs[table.db]
  const rows = ['First','Second','Third'].map((name,i)=>row(doc,db,name,{[status.id]:status.options[i].name}))
  home.blocks = [block('toggle','Details',{closed:true}),block('text','Child A',{depth:1}),block('text','Child B',{depth:1}),block('text','Below'),table,block('text','After table')]
  pref.open = []
  pref.recent = [home.id]
  S.render('reset')
  Object.assign(window.qa,{doc,home,table,db,rows,status})
}
Object.defineProperty(navigator,'clipboard',{ value:{ writeText: async text => { window.qa.copied = text } } })
async function until(ready, what) {
  for (const deadline=performance.now()+4500; performance.now()<deadline;) {
    if (ready()) return
    await frame()
  }
  throw Error('Did not settle: '+what)
}
function glide(el, what) {
  const start = +sample(el,0)
  check(start > 0 && start < 1 && +sample(el,.65) > start, what+' does not fade in')
  end(el)
}
function teamContext() {
  const user = { id:'owner',name:'Owner',kind:'owner' }
  return { info:{user,roles:{host:5},workspace:{id:'local'},people:[user],canCreate:true,
      areas:{host:'alpha',child:'alpha'},owners:{host:true},inbox:[],spaces:[{kind:'space',id:'alpha',name:'QA',role:5}],
      sidebar:{tabs:['one','two'].map(id=>({id,name:id,sections:['spaces','private'],shortcuts:[],options:{}}))}},
    versions:{pages:{host:2}}, role:()=>5, sidebar, profileButton:()=>btn(null,user.name),
    flush:async()=>{},canNew:()=>true,canEdit:()=>true,ai:{inChatPage:()=>false} }
}
async function peeks() {
  const {db,home,rows} = window.qa
  const saved = db.order
  db.order = [rows[0].id,home.id,'missing',rows[1].id,rows[2].id]
  rows[1].trash = 1
  for (const mode of ['side','center']) {
    S.openRow(rows[0],{mode})
    const panel = q('.peek-panel'), veil=panel.parentElement
    const first = +css(panel).opacity
    check(+css(veil).opacity===1,'peek backdrop must not fade content')
    if (mode==='side') check(first===1 && matrix(panel).m41>0,'side peek starts solid off-screen')
    else check(first<1,'center peek starts separately from backdrop')
    await until(()=>!panel.style.transform,'peek open')
    check(+css(panel).opacity===1 && matrix(panel).m41===0,'peek final position')
    check(q('.peek-prev').disabled && !q('.peek-next').disabled,'peek start bounds')
    for(const [direction,title] of [[1,'Third'],[-1,'First']]) {
      q(direction>0?'.peek-next':'.peek-prev').click()
      const scroll = q('.peek-scroll')
      check(q('.page-title',scroll).textContent===title,'peek must skip missing, foreign and trashed records')
      check(q(direction>0?'.peek-next':'.peek-prev').disabled,'peek end bounds')
      const start = +sample(scroll,0)
      check(start>=.5 && start<1 && parseFloat(css(scroll).translate.split(' ')[1])*direction>0,'directional reveal')
      check(+sample(scroll,.5)>.96,'peek text stays legible during transition')
      end(scroll)
    }
    S.closePeek()
    check(q('.peek-panel').closest('[inert]'),'closed peek must release interaction immediately')
    await until(()=>!q('.peek-panel'),'peek exit')
  }
  db.order=saved
  delete rows[1].trash
}
async function surfaces() {
  templateGallery()
  const box = q('#dialog .modal'), veil=box.parentElement
  const shade = sample(veil,0,'backgroundColor')
  check(+css(veil).opacity===1 && shade!==sample(veil,.75,'backgroundColor'),'modal scrim fades independently')
  check(+sample(box,0)<.1 && +sample(box,.45)>.97,'modal content becomes solid early')
  end(veil)
  const preview=q('.tpl-preview'), old=preview.textContent
  all('.tpl-item')[1].click()
  check(preview.textContent!==old,'template selection changes preview')
  glide(preview,'template preview')
  end(box)
  check(matrix(q('.tpl-item.active .tpl-item-icon')).a>1,'selected template icon lifts')
  ui.closeModal()
  check(veil.inert && !q('#dialog .modal') && +css(veil).opacity===1,'closing modal is non-interactive')
  check(sample(veil,0,'backgroundColor')!==sample(veil,.95,'backgroundColor'),'modal backdrop fades out')
  check(+sample(box,.95)<+sample(box,0),'modal exits independently')
  end(veil)
  await until(()=>!veil.isConnected,'modal exit cleanup')
  const surface=stage(div('format-bar bl-format',btn(null,'Format')))
  const bar=surface.firstElementChild
  check(+sample(bar,0)<.6 && +sample(bar,.5)>.92,'floating format bar becomes readable early')
  end(surface)
  motion.reveal(surface,5,5)
  check(+sample(surface,0)>=.5 && +sample(surface,.5)>.95,'generic reveal stays readable')
  surface.remove()
}
function charts() {
  const {table,status}=window.qa
  for(const [kind,fill,value] of [['bar','.bar-fill','.bar-value'],['column','.col-fill','.col-val'],['line','.line-dot','.legend-item']]) {
    const ctx={...S.context(table.id),v:newView('chart','Results',{chart:kind,group:status.id})}
    const root=stage(renderLayout(ctx))
    for (const selector of [fill,value]) {
      const nodes=all(selector,root)
      const delay = n=>finite(n)[0].effect.getTiming().delay
      check(nodes.length===3 && delay(nodes[2])>delay(nodes[1]) && delay(nodes[1])>delay(nodes[0]),'stagger '+selector)
    }
    const el=q(fill,root)
    sample(el,0)
    check((kind==='bar'?parseFloat(css(el).scale):kind==='column'?matrix(el).d:matrix(el).a)<.01,'collapsed start '+kind)
    if(kind==='line') {
      const line=q('.line-path')
      const start=parseFloat(sample(line,0,'strokeDashoffset'))
      check(start>0 && near(start,line.pathLength.baseVal),'stroke starts hidden')
      check(parseFloat(sample(line,.99,'strokeDashoffset'))<1 && +css(el).opacity<.1,'line draws before points')
    }
    end(root)
    check(near(matrix(el).a,1,.01)&&near(matrix(el).d,1,.01)&&+css(el).opacity===1,'chart at rest')
    const action=q('[data-chart-control=type]',root)
    action.click()
    const pop=q('#pop .popover'), anchor=action.getBoundingClientRect()
    check(+sample(pop,0)<.1 && +sample(pop,.45)>.96,'popover readable early')
    end(pop)
    const bounds=pop.getBoundingClientRect()
    check(bounds.left<anchor.right && bounds.right>anchor.left && Math.abs(bounds.top-anchor.bottom)<40,'chart menu anchored to clicked control')
    ui.dismiss()
    root.remove()
  }
}
function editor() {
  end(document)
  const star = ()=>q('#bar .favorite-action')
  const was = star().classList.contains('fav')
  for(const active of [true,false]) {
    star().click()
    const svg=q('svg',star())
    sample(svg,0)
    check(star().classList.contains('fav')===active && !was,'favorite toggle')
    check(matrix(svg).a<1 && (Math.abs(matrix(svg).b)>.05)===active,'only adding a favorite spins the star')
    end(document)
  }
  const click = selector=>q(selector).click()
  click('.toggle-marker')
  const child=all('#scroll .block').find(el=>el.textContent.includes('Child A'))
  check(+sample(child,.025)<.15,'expanding children wait for lower blocks to move')
  const arrow = q('.toggle-marker svg')
  check(Math.abs(parseFloat(sample(arrow,0,'rotate')))>45,'toggle chevron rotates')
  end(document)
  click('.toggle-marker')
  check(!q('.block-exit')&&!q('#scroll').textContent.includes('Child A'),'collapsed group leaves no stray line')
  end(document)
  click('.side-page.tree .side-ico')
  check(q('.side-page[data-page=child]'),'expanded tree renders children')
  const icon=q('.side-page.tree .hover-arrow svg')
  check(finite(icon).length,'tree arrow animated')
  end(document)
  function search() {
    click('.database .search-action')
    const box=q('.db-search')
    sample(box,0)
    check(near(parseFloat(css(box).transformOrigin),box.offsetWidth,2) && matrix(box).a<.8,'search opens from the right')
    end(box)
    click('.db-search button')
  }
  search()
  all('.view-tab')[1].click()
  const canvas=q('.db-canvas')
  const alpha=+sample(canvas,0)
  check(alpha>=.7 && alpha<1 && +sample(canvas,.7)>alpha,'view switch avoids dim flash')
  end(document)
  search()
}

async function groups() {
  const {home,db,table,status}=window.qa
  for (const kind of ['list','gallery','board','table']) {
    let view=table.views.find(v=>v.layout===kind)
    if(!view){view=newView(kind);table.views.push(view)}
    view.group=status.id
    pref.views[table.id]=view.id
    S.render('db:'+db.id)
    for(const expanded of [false,true]){
      if(expanded)S.expandDB(home,table)
      await frame()
      end(document)
      const root=q('#scroll .database')
      const where=kind+(expanded?' expanded':' inline')
      check(root.classList.contains('expanded')===expanded,where+' must be mounted')
      const uid=q('.group-label',root).dataset.groupKey
      const heading=()=>q('#scroll .database .group-label[data-group-key="'+CSS.escape(uid)+'"]')
      for(const open of [false,true]){
        heading().click()
        const button=heading(), arrow=q('svg',button)
        check(button.ariaExpanded===String(open),where+' disclosure state')
        check(parseFloat(sample(arrow,0,'rotate'))*(open?-1:1)>45,where+' disclosure rotates')
        const first=q('#scroll .db-row')
        if(kind==='table'&&open)check(first.textContent.includes('First') && +sample(first,.02)<.3 &&
          Math.abs(matrix(first).b)<.01,'fresh rows wait for space without tilting')
        end(document)
        check(matrix(arrow).a>.99,where+' arrow is not flipped twice')
      }
      if(expanded){
        S.expandDB(home,table)
        const peer=all('#scroll .block').find(el=>el.textContent.includes('After table'))
        check(peer && +sample(peer,.03)<.1 && +sample(peer,.95)>.96,'neighbour waits for '+kind+' to return')
        end(document)
      }
    }
  }
}

async function panes() {
  const hello=div('bl-hello',btn('sparkles','Welcome',null,'bl-chat-mark'),div('','Prompt'))
  const body=div('bl-pane-body',hello), foot=div('bl-pane-foot',div('bl-askbox','Composer'))
  const pane=div('bl-pane',div('bl-chat-top','Chat'),body,foot)
  pane.dataset.pane='chat'
  q('#workspace').append(pane)
  const rect=el=>el.getBoundingClientRect()
  for(const floating of [true,false]) {
    if(!floating){
      const feed=div('bl-message','Pinned stream')
      feed.style.minHeight='1600px'
      body.replaceChildren(feed)
      body.scrollTop=body.scrollHeight
    }
    const prior=rect(body), old=rect(pane)
    changePane(pane,()=>pane.classList.toggle('bl-floating',floating))
    const animations=pane.getAnimations({subtree:true})
    check(animations.length>1,'frame and feed both animate')
    for(const a of animations){ a.pause(); a.currentTime=0 }
    check(near(prior.bottom,rect(body).bottom,2),'feed starts at the old bottom edge')
    end(pane)
    await until(()=>!pane.classList.contains('bl-moving-pane'),'dock/float cleanup')
    check(Math.abs(old.height-rect(pane).height)>20,'pane geometry changed')
    if(floating)check(near(rect(hello).bottom,rect(body).bottom,8),'welcome remains pinned to composer')
    else check(near(body.scrollHeight-body.clientHeight,body.scrollTop,2),'feed remains pinned after docking')
  }
  body.replaceChildren(hello)
  const before=rect(hello)
  exitPane(pane)
  check(!paneLive(pane)&&pane.closest('[inert]'),'departed pane is no longer interactive')
  check(near(rect(hello).top,before.top,3) && !hello.getAnimations({subtree:true}).length,'welcome stays put without replaying')
  end(document)
  await until(()=>!pane.isConnected,'pane exits')
}
async function sidebarAndSettings() {
  await flush()
  S.team=teamContext()
  renderSidebar()
  for (const [index,direction] of [[1,1],[0,-1]]) {
    all('.bl-nav-tab')[index].click()
    const list=q('.side-list')
    check(parseFloat(sample(list,0,'translate'))*direction>0,'tab glide follows direction')
    check(q('.bl-nav-tab.active').textContent===['one','two'][index],'correct tab selected')
    end(document)
  }
  for (const selector of ['.bl-space .nav-btn','[data-section=spaces] .section-text']) {
    for(const expanded of [false,true]) {
      const before=q('.bl-side-utility').getBoundingClientRect().top
      q(selector).click()
      const button=q(selector), tools=q('.bl-side-utility')
      check(button.getAttribute('aria-expanded')===String(expanded),'sidebar expansion state')
      const angle=parseFloat(sample(q('svg',button),0,'rotate'))
      check(matrix(q('svg',button)).a>.99,'disclosure chevrons must not inherit the dropdown flip')
      check(angle*(expanded?-1:1)>45,'sidebar disclosure rotates in correct direction')
      sample(tools,0)
      check(near(tools.getBoundingClientRect().top,before,2),'utility buttons start at previous position')
      end(document)
      check((tools.getBoundingClientRect().top-before)*(expanded?1:-1)>10,'utility buttons move with section')
    }
  }
  await openSettings('偏好')
  const inner=q('.bl-settings-inner'), title=q('.bl-settings-head-copy')
  check(q('[role=switch]',inner),'preferences rendered')
  const old=title.textContent
  all('.bl-settings-nav-btn').find(el=>el.textContent.includes('导入')).click()
  await until(()=>!inner.inert,'settings tab')
  check(old!==title.textContent && !inner.textContent.includes('重试'),'settings panel changes')
  glide(inner,'settings body')
  ui.closeModal()
  end(document)
  S.team=null
}
async function revisions() {
  await flush()
  const {home}=window.qa
  const store=S.store, saved = {history:store.history,load:store.load,fetch:window.fetch}
  const versions=[2,1].map(rev=>({rev,stamp:Date.now(),edited:Date.now(),label:'Version '+rev}))
  let release
  async function read(rev) {
    if(rev===1)await new Promise(resolve=>{release=resolve})
    const lines=Array.from({length:256},(_,i)=>block('text','',{html:'<b>段落 '+i+'</b> &amp; 🍃<br>第二行'}))
    return {...home,title:'Revision '+rev,blocks:[block('text','Text '+rev),...lines,block('text','末页 '+rev)]}
  }
  store.history=async()=>versions
  store.load=async rev=>({doc:{pages:{host:await read(rev)}}})
  window.fetch=async (url,options)=>{
    if(!String(url).endsWith('/api/team'))return saved.fetch(url,options)
    const {action,rev}=JSON.parse(options.body)
    if(action==='history')return Response.json({history:rev ? await read(rev):versions})
    if(action==='my-access')return Response.json({role:4,why:[]})
    throw Error('Unexpected operation '+action)
  }
  const copied=(button,text)=>{
    window.qa.copied=''
    button.click()
    check(window.qa.copied.includes(text) && q('.i-check',button),'copy feedback for '+text)
    end(button)
    return css(button).color
  }
  try{
    for(const shared of [false,true]) {
      if(shared)S.team=teamContext()
      await (shared?historyPage:pageHistory)(home)
      const preview=q('.history-preview')
      check(q('.version-title',preview).textContent.endsWith('Revision 2'),'initial revision')
      all('.history-version')[1].click()
      await until(()=>!!release,'revision pending')
      check(preview.getAttribute('aria-busy')==='true' && +css(preview).opacity>.4 && +css(preview).opacity<.8 &&
        preview.textContent.includes('Text 2'),'previous content stays visible while reading')
      release();release=undefined
      await until(()=>preview.textContent.includes('Text 1'),'new revision')
      check(!preview.hasAttribute('aria-busy'),'finished loading revision')
      glide(preview,'revision preview')
      const lines=all('.version-block',preview)
      check(lines.length===258&&lines[1].textContent==='段落 0 & 🍃\n第二行','all rich history rows remain readable')
      const selection=getSelection()
      selection.setBaseAndExtent(lines.at(-1).firstChild,4,lines[0].firstChild,0)
      check(selection.toString().includes('段落 173 & 🍃\n第二行')&&selection.toString().endsWith('末页 1'),'select across groups')
      selection.removeAllRanges()
      copied(q('#dialog .modal-foot button'),'Text 1')
      check(window.qa.copied.endsWith('末页 1')&&!window.qa.copied.includes('末页 2'),'copies only the selected version in full')
      ui.closeModal();end(document)
    }
    S.team.info.canCreate=false
    await share(home)
    copied(q('#dialog .modal-foot .i-link').parentElement,'#/host')
    ui.closeModal();end(document)
    const top=stage(...team.bar.call({...S.team,signal(){},pageScope:()=>({})},home,()=>{},()=>{}))
    copied(q('.i-link',top).parentElement,'#/host')
    const link=clip('test://example'), button=q('button',link)
    stage(link)
    const original=q('svg',button), dark=copied(button,'test://example')
    await Promise.resolve()
    pref.theme='light'
    ui.preferences()
    check(css(button).transitionDuration==='0s','theme switch suppresses stale transitions')
    const light=copied(button,'test://example')
    check(light!==dark && [dark,light].every(v=>{const [r,g,b]=v.match(/\d+/g).map(Number);return g>r&&g>b}),'copy feedback has contrasting greens')
    await frame()
    check(css(button).transitionDuration!=='0s','theme switch restores transitions')
    await until(()=>q('svg',button)===original,'restore original icon after repeated copy')
  }finally{
    Object.assign(store,{history:saved.history,load:saved.load})
    window.fetch=saved.fetch
    S.team=null
    q('#stage')?.remove()
  }
}


function controls() {
  const sw=ui.toggle('Reduce motion',false,on=>motion.motionPreference(on))
  const drop=btn('down','Menu',(_e,b)=>b.setAttribute('aria-expanded',String(b.getAttribute('aria-expanded')!=='true')),'btn dropdown')
  const format=div('bl-format',div('bl-format-row',ui.ib('pen','Format',null,'blue')),btn(null,div('bl-mini-ai','AI'),null,'btn bl-ai-edit'))
  const slash=btn('page','Insert',null,'slash-item')
  q('svg',slash).classList.add('block-type-icon')
  const root=stage(btn(null,'Save',null,'btn primary'),btn(null,'Delete',null,'btn danger-fill'),
    div('bl-set-row-control',sw),drop,div('new-split',btn('plus','New')),
    btn('plus','New AI',null,'btn small bl-ai-new'),btn('right','More',null,'btn submenu-trigger'),slash,
    div('modal-head',ui.ib('x','Close')),format,btn('boundlessAI',null,null,'bl-floating-ai','AI',36),
    div('bl-askbox',div('bl-compose-actions',ui.ib('arrow','Send',null,'bl-submit'))),
    div('record-card','Card',div('card-actions',btn('more','Actions'))))
  root.style.cssText+=';display:flex;align-items:center;flex-wrap:wrap;gap:12px'
  end(root)
  check(css(q('.bl-format .blue')).backgroundColor!=='rgba(0, 0, 0, 0)','active formatting has a background')
  check(css(sw).backgroundColor==='rgba(0, 0, 0, 0)','switch row stays transparent')
  return css(q('.block-type-icon',root)).color
}
window.qa={motion,q,css,end,matrix,seed,peeks,charts,surfaces,editor,groups,panes,revisions,sidebarAndSettings,controls}
