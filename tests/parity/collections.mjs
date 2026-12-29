import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { withWorkspace, newOwner, openPage, waitForEditor } from './browser.mjs'
import { collectionFilter } from '../../public/collection-rules.js'
import { setup, note } from './collab-fixture.mjs'
import { isCollectionList } from '../../public/collection-schema.js'

const mk=(id,title,parent=null)=>({id,title,parent,props:{},created:Date.now(),updated:Date.now(),blocks:[{id:id+'Text',type:'text',html:'内容 '+title}]})
const rule={id:'reports',name:'访谈',term:'访谈',scope:'tree',parent:'group',days:14,files:'any',favorite:false}
test('smart collections match the local calendar, fields, descendants and attachment properties',()=>{
  const group=mk('group','访谈'),a=mk('a','访谈 A','group'),b=mk('b','访谈 b','a')
  const now=new Date(2026,11,15,12,5)
  b.db='table'
  b.props.attach=[{asset:'sample.bin'}]
  b.updated=new Date(2026,11,2).getTime()
  const doc={pages:{group,a,b},dbs:{table:{columns:[{id:'attach',type:'file'}]}},favorites:['b']}
  const matches=(opts={})=>Object.values(doc.pages).filter(collectionFilter(doc,{...rule,...opts},now)).map(p=>p.id)
  assert.ok(isCollectionList([rule]))
  assert.equal(isCollectionList([rule,rule]),false)
  assert.equal(isCollectionList([{...rule,parent:''}]),false)
  assert.deepEqual(matches(),['a','b'])
  assert.deepEqual(matches({files:'with',favorite:true}),['b'])
  assert.deepEqual(matches({files:'without'}),['a'])
  assert.deepEqual(matches({scope:'root'}),['group'])
  assert.deepEqual(matches({scope:'record',term:'B'}),['b'])
  assert.deepEqual(matches({scope:'nested'}),['a'])
  b.updated--
  assert.deepEqual(matches(),['a'])
  a.blocks[0].media={asset:'image'}
  assert.deepEqual(matches({files:'with'}),['a'])
  a.parent='b'
  assert.deepEqual(matches(),[])
})
test('personal collection previews, survives a reload, refreshes in place and rejects a stale edit',async()=>withWorkspace(async(base,browser)=>{
  const {cookie,authenticated}=await newOwner(base)
  const call=async(action,args={})=>{
    const res=await fetch(base+'/api/team',{method:'POST',headers:authenticated,body:JSON.stringify({action,...args})})
    const out=await res.json()
    assert.equal(res.status,200,JSON.stringify(out).slice(0,320))
    return out
  }
  const start=await call('sync')
  await call('commit',{since:start.rev,access:start.access,versions:{pages:{},dbs:{}},request:randomUUID(),
    delta:{pages:{group:mk('group','项目甲'),a:mk('a','访谈 A','group'),b:mk('b','内部纪要','group'),c:mk('c','访谈 C')}}})
  const before=await call('sync')
  const errors=[]
  async function launch(){
    const p=await openPage(browser,base,cookie)
    p.setDefaultTimeout(5000)
    p.on('pageerror',e=>errors.push(e.message))
    await p.emulateMedia({reducedMotion:'reduce'})
    await p.goto(base+'/#/group')
    await waitForEditor(p,'group')
    return p
  }
  const p=await launch()
  const edit=p.locator('.collection-edit')
  const pick=async(name,text)=>{
    await edit.getByRole('combobox',{name,exact:true}).click()
    await p.getByRole('option',{name:text,exact:true}).click()
  }
  await p.locator('.collection-new').click()
  await edit.getByPlaceholder('集合名称').fill(rule.name)
  await edit.getByPlaceholder('标题含有的文字，可留空').fill(rule.term)
  await pick('页面范围','指定页面下的内容')
  await edit.locator('.collection-parent').click()
  await p.locator('[data-hit=group]').click()
  await pick('最后编辑','最近 14 天')
  await pick('附件','无附件')
  await edit.locator('.collection-count').filter({hasText:'1 个页面'}).waitFor()
  if(process.env.BN_SHOTS)await p.screenshot({path:process.env.BN_SHOTS+'/collection.png'})
  await edit.getByRole('button',{name:'保存',exact:true}).click()
  await p.locator('[data-hit=a]').waitFor()
  assert.equal(await p.locator('.search-item').count(),1)
  const first=await call('sync')
  assert.equal(first.rev,before.rev)
  assert.deepEqual(first.sidebar.collections,[{...rule,id:first.sidebar.collections[0].id,files:'without'}])
  const renamed={...first.doc.pages.b,title:'访谈 B'}
  await call('commit',{since:first.rev,access:first.access,request:randomUUID(),
    versions:{pages:{b:first.versions.pages.b},dbs:{}},delta:{pages:{b:renamed}}})
  await p.locator('[data-hit=b]').waitFor()
  assert.equal(await p.locator('.search-item').count(),2)
  await p.locator('[data-hit=b]').click()
  await waitForEditor(p,'b')
  await p.reload()
  await waitForEditor(p,'b')
  const other=await launch()
  for(const win of [other,p])await win.locator('.collection-row .icon-btn').click()
  await edit.getByPlaceholder('集合名称').fill('访谈汇总')
  await edit.getByRole('button',{name:'保存',exact:true}).click()
  await p.locator('[data-hit=b]').waitFor()
  await other.getByPlaceholder('集合名称').fill('过期窗口')
  const stale=other.waitForResponse(r=>r.url().endsWith('/api/team')&&r.request().postDataJSON()?.action==='sidebar-save')
  await other.locator('.collection-edit .primary').click()
  assert.equal((await stale).status(),409)
  const latest=await call('sync')
  assert.equal(latest.sidebar.collections[0].name,'访谈汇总')
  await other.close()
  await p.keyboard.press('Escape')
  await p.locator('.collection-row .icon-btn').click()
  await edit.getByRole('button',{name:'删除',exact:true}).click()
  await p.getByRole('dialog').last().getByRole('button',{name:'删除',exact:true}).click()
  await p.locator('.collection-new').waitFor()
  const after=await call('sync')
  assert.deepEqual(after.sidebar.collections,[])
  assert.deepEqual(after.doc.pages,latest.doc.pages)
  assert.equal(after.rev,latest.rev)
  assert.deepEqual(errors,[])
}))

test('an unrelated grant updates the collection count without stranding the open editor',async()=>withWorkspace(async(base,browser)=>{
  const {admin,editor,seed,grant,open}=await setup(base,browser)
  await seed(admin,[note('reportA'),note('reportB')])
  await grant('reportA',4)
  const tabs=[{id:'home',name:'主页',shortcuts:['library'],sections:['shared'],options:{}}]
  await editor('sidebar-save',{version:0,tabs,collections:[{...rule,parent:'',scope:'all',term:'report',days:0}]})
  const p=await open('reportA')
  await p.locator('.collection-row .icon-btn').click()
  const edit=p.locator('.collection-edit'),count=edit.locator('.collection-count')
  await count.filter({hasText:'1 个页面'}).waitFor()
  await edit.getByPlaceholder('集合名称').fill('通讯')
  await grant('reportB',1)
  await count.filter({hasText:'2 个页面'}).waitFor()
  assert.ok(await edit.getByRole('button',{name:'删除',exact:true}).isEnabled())
  await edit.getByRole('button',{name:'保存',exact:true}).click()
  await p.locator('.search-item[data-hit=reportB]').waitFor()
  assert.equal((await editor('sync')).sidebar.collections[0].name,'通讯')
  await grant('reportB',0)
  await p.locator('.search-item[data-hit=reportB]').waitFor({state:'detached'})
  assert.ok(!(await editor('sync')).doc.pages.reportB)
}))
