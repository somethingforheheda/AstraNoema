// Standalone Chromium regression. It builds the editor in memory with a synthetic
// team adapter. Network requests, existing profiles and live workspaces are unused.
import { launchIsolated } from '../headless.mjs'
import { build } from 'esbuild'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')
const source=root
const pub=path.join(root,'public')
const body=fs.readFileSync(path.join(pub,'index.html'),'utf8').split('<body>')[1].split('<noscript>')[0].replace(/<img[^>]+>/g,'')
const html='<html><head><style>#scroll{height:450px;overflow:auto}#scroll .block{height:40px}#peek{display:block}.peek-scroll{height:300px;overflow:auto}</style></head><body>'+body+'</body></html>'
const entry=`
import {S} from './web/state.js'
import {pref} from './web/ui.js'
import {workspace,newPage,block,createDB,row} from './web/model.js'
pref.reduceMotion=true;pref.lang='en';pref.recent=[];pref.open=[]
const doc=workspace()
const add=(id,parent=null)=>doc.pages[id]=newPage('Title '+id,parent,{id,blocks:[block('text','content '+id)]})
const home=add('home'),parent=add('parent'),child=add('child','parent'),privatePage=add('private'),host=add('host')
for(let i=1;i<50;i++)home.blocks.push(block('text','item '+i))
doc.home='home'
const dbBlock=createDB(doc,host,'Demo')
host.blocks=[dbBlock]
const db=doc.dbs[dbBlock.db]
const rows=['first','hidden','third'].map(title=>row(doc,db,title))
for(const r of rows)r.blocks=[block('text','body '+r.title)]
const roles=Object.fromEntries(Object.keys(doc.pages).map(id=>[id,1]))
roles.private=0;roles[rows[1].id]=0
const visits=[],ready=[],events=[]
let resolve,reject
const gate=new Promise((yes,no)=>{resolve=yes;reject=no})
const team={
  public:true,ended:false,access:1,
  info:{user:{id:'synthetic'},roles,dbRoles:{[db.id]:1},schemaLocked:{},areas:{},owners:{},records:{},canCreate:false,people:[]},
  ai:{inChatPage:()=>false,leaveChatPage(){},contextChanged(){},decoration(){},availableSource:()=>false},
  role:p=>p?roles[p.id]||0:0,canEdit:()=>false,canNew:()=>false,
  async initialize(){
    S.store={release(){events.push('release')},private:true,config:{}}
    await gate
    if(team.ended||S.team!==team)return
    S.doc=doc;S.base=structuredClone(doc);S.rev=3;S.status='saved'
  },
  visit:p=>visits.push(p?.id||null),ready:v=>ready.push(v),
  bar:()=>[],barScope(){},paint(){},commentCount:()=>0,emptyChoices:()=>[],
  configureDB(){},columnLocked:()=>true,canReplayRecords:()=>false,canUndo:()=>false,slash:()=>[],pinViewItem(){},
  blockItems:()=>null,lastEdit:async()=>null,blockLastEdit:async()=>null,
  flush:async()=>{},settings(){},warmPage(){}
}
S.team=team
const expire=()=>{
  team.ended=true
  document.body.innerHTML='<div class="bl-gate">expired</div>'
  window.dispatchEvent(new Event('bl:end'))
}
const settle=async()=>{await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));await new Promise(done=>setTimeout(done,15))}
const f={S,team,doc,pref,roles,visits,ready,events,expire,settle,resolve,reject,rows,db,dbBlock}
globalThis.fixture=f
import('./web/app.js').then(()=>f.loaded=true)
`
async function assembled() {
 const app=await build({stdin:{contents:entry,resolveDir:source},bundle:true,write:false,format:'iife',target:'es2022',
   plugins:[{name:'only-local-engines',setup(b){
     b.onResolve({filter:/^\.\/db-(query|formula|interact|virtual)\.js$/},a=>({path:path.join(pub,a.path.slice(2))}))
   }}]})
 return app.outputFiles[0].text
}
const task=fs.mkdtempSync(path.join(os.tmpdir(),'boundless-editor-'))
let browser
try{
 browser=await launchIsolated()
 const run=async(scenario,code)=>{
   const context=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1210,height:800},reducedMotion:'reduce'})
   const page=await context.newPage(),problems=[]
   page.on('pageerror',err=>problems.push((err.stack||err.message).split('\n').slice(0,4).join('\n')))
   page.on('console',msg=>{if(msg.type()==='error'&&!(scenario==='startup-error'&&msg.text().includes('synthetic fault')))problems.push(msg.text().slice(0,240))})
   await page.route('**/*',r=>r.abort())
   try{
    await page.setContent(html)
    await page.evaluate(()=>history.replaceState(null,'','#/home'))
    await page.addScriptTag({content:code})
    await page.waitForFunction(()=>globalThis.fixture?.loaded,{},{timeout:2000})
    const checks=await page.evaluate(async(scenario)=>{
      const {S,doc,team,roles,visits,ready,expire,settle,resolve,reject,rows,db}=globalThis.fixture
      const results=[]
      const ok=(v,name)=>{if(!v)throw Error(name+' at '+location.hash+' page '+S.pageId+' boot='+document.querySelector('#boot')?.textContent?.slice(0,80));results.push(name)}
      const view=()=>document.querySelector('#scroll [data-doc]')?.dataset.doc
      const panel=()=>document.querySelector('#peek [data-doc]')?.dataset.doc
      const pop=hash=>{history.replaceState(null,'',hash);window.dispatchEvent(new PopStateEvent('popstate'))}
      const ended=()=>{
        pop('#/parent')
        document.dispatchEvent(new Event('scroll'))
        document.querySelector('.bl-gate').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))
        document.querySelector('.bl-gate').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))
        S.navigate(doc.pages.child,{focus:true});S.render('nav')
      }
      if(scenario==='expiry-during-load'){
        expire();reject(Error('expired'));await settle()
        ok(!!document.querySelector('.bl-gate')&&!ready.length&&!visits.length,'expiry during load leaves gate intact')
      }else if(scenario==='session-change'){
        S.team={...team,ready(){throw Error('stale session ready')}}
        document.body.innerHTML='<div class="replacement">fresh</div>'
        resolve();await settle()
        ok(document.querySelector('.replacement')?.textContent==='fresh'&&!ready.length&&!visits.length,'superseded session cannot mount')
      }else if(scenario==='startup-error'){
        reject(Error('synthetic fault'));await settle()
        ok(document.querySelector('#workspace').hidden&&document.querySelector('#boot').textContent.includes('synthetic fault')&&!!document.querySelector('#boot button'),'ordinary initialization failure still offers reload')
      }else{
        history.replaceState(null,'','#/child')
        resolve();await settle()
        ok(view()==='child'&&ready[0]==='child'&&visits[0]==='child','uses latest hash on boot')
        if(scenario==='expiry-after-ready'){
          const count=visits.length
          document.dispatchEvent(new Event('selectionchange'))
          expire();ended();await settle()
          await new Promise(resolve=>setTimeout(resolve,120))
          ok(!document.querySelector('#format,#tooltip'),'expired input and delayed selections leave the gate undisturbed')
          ok(!!document.querySelector('.bl-gate')&&visits.length===count,'expired tab ignores queued input and navigation')
        }else if(scenario==='revoke'){
          roles.child=0;team.access++
          S.render('nav');await settle()
          ok(view()==='parent'&&S.pageId==='parent'&&location.hash==='#/parent'&&!document.querySelector('#scroll').textContent.includes('content child'),'nav refresh drops revoked page')
          roles.parent=0;team.access++
          S.render('db:'+db.id);await settle()
          ok(view()==='home'&&S.pageId==='home'&&location.hash==='#/home','partial DB refresh cannot retain revoked page')
          S.openRow(rows[0],{mode:'side'});await settle()
          ok(panel()===rows[0].id,'accessible record opens in peek')
          document.querySelector('.peek-next').click();await settle()
          ok(panel()===rows[2].id,'peek skips hidden record')
          roles[rows[2].id]=0;team.access++;S.render('db:'+db.id)
          ok(!S.peekId&&!panel(),'revoked record is removed synchronously')
          S.openRow(rows[1]);await settle()
          ok(!S.peekId&&!panel(),'cannot reopen unavailable record')
          for(const id of Object.keys(roles))roles[id]=0
          team.access++;S.render('nav');await settle()
          ok(!S.pageId&&!view()&&!panel()&&location.hash==='#/','no visible pages clears the old route')
          pop('#/child');await settle()
          ok(!view()&&location.hash==='#/','unavailable deep link without a fallback stays empty')
        }else{
          pop('#/private');await settle()
          ok(view()==='home'&&location.hash==='#/home','unauthorized route falls back')
          pop('#/__proto__');await settle()
          ok(view()==='home'&&location.hash==='#/home','unknown route falls back')
          const scroll=document.querySelector('#scroll')
          scroll.scrollTop=400
          S.navigate(doc.pages.parent);await settle()
          ok(view()==='parent'&&history.state?.boundlessBack===true,'navigates using tab-local history')
          const returned=new Promise(resolve=>window.addEventListener('popstate',resolve,{once:true}))
          history.back();await returned;await settle()
          ok(view()==='home'&&Math.abs(scroll.scrollTop-400)<2,'back restores scroll')
          S.navigate(doc.pages.child,{focus:true})
          S.navigate(doc.pages.parent);await settle()
          ok(view()==='parent'&&!document.querySelector('#scroll .page-title')?.matches(':focus'),'queued focus cannot follow to a different page')
          pop('#/home?db=missing');await settle()
          ok(!S.expanded&&view()==='home','missing database exits expanded mode')
          const stale={...doc.pages.child,title:'stale'}
          S.navigate(stale);await settle()
          ok(view()==='child'&&!document.querySelector('#scroll').textContent.includes('stale'),'navigation resolves current projection')
          delete doc.pages.child;delete roles.child;team.access++;S.render();await settle()
          ok(view()==='parent'&&location.hash==='#/parent','removed page returns to parent')
        }
      }
      return results
    },scenario)
    return {scenario,checks,problems}
   }catch(err){return {scenario,error:err.message.split('\n')[0],problems}}
   finally{await context.close()}
 }
 const reports=[],code=await assembled()
 for(const scenario of ['expiry-during-load','session-change','startup-error','expiry-after-ready','revoke','route']){
   const value=await run(scenario,code)
   console.log(JSON.stringify(value))
   reports.push(value)
 }
 if(reports.some(v=>v.error||v.problems.length))process.exitCode=1
 else console.log('Passed '+reports.reduce((n,r)=>n+r.checks.length,0)+' checks across '+reports.length+' synthetic sessions')
}finally{
 try{await browser?.close()}finally{fs.rmSync(task,{recursive:true,force:true})}
}
