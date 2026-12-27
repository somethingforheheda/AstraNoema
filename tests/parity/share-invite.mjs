// Exercise the actual invitation picker, grants and one-time link dialog with
// an in-memory sharing projection. No email or external delivery is involved.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { launchIsolated } from '../headless.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const { outputFiles } = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import './public/base.css'
      import './client/team.css'
      import { S } from './public/state.js'
      import { initUI, modal, div, pref, preferences } from './public/ui.js'
      import { invite } from './client/members'
      import { config } from './client/net'
      import { shareInvite } from './client/share-invite'
      import { workspace, newPage } from './public/model.js'
      pref.reduceMotion = true
      initUI()
      const me = { id: 'owner', name: 'Owner', kind: 'owner' }
      const peers = [
        me,
        { id: 'a', name: 'Sample', kind: 'member', username: 'alice@example.invalid' },
        { id: 'b', name: 'Sample', kind: 'member', username: 'bob' },
        { id: 'guest', name: 'Visitor', kind: 'guest', username: 'guest' },
        { id: 'granted', name: 'Editor', kind: 'member', username: 'editor' },
        { id: 'inactive', name: 'Disabled', kind: 'member', disabled: true },
      ]
      const groups = [
        { id: 'team', name: 'Design', kind: 'space', role: 4 },
        { id: 'group', name: 'Readers', kind: 'group', role: 1 },
        { id: 'hidden', name: 'Hidden group', kind: 'group', role: 0 },
      ]
      const app = window.app = {
        calls: [], closed: 0,
        open({ selected = '', database = false, lang = 'zh' } = {}) {
          Object.assign(pref, { lang, theme: lang === 'zh' ? 'dark' : 'light' })
          preferences()
          config.actor = me
          const page = newPage('Review')
          if (database) page.blocks.push({ type: 'database' })
          S.doc = workspace()
          S.doc.pages[page.id] = page
          S.pageId = page.id
          S.status = 'saved'
          S.team = {
            admin: true, public: false, role: () => 5,
            info: { user: me, people: [...peers, {id:'unlisted',username:'different',name:'Other'}],
              canCreate: true, workspace: { id: 'local' }, spaces: groups },
            async flush() {}, async refresh() {},
          }
          app.calls = []
          app.closed = 0
          app.hold = app.stop = app.error = ''
          app.ready = false
          app.meta = {
            people: peers.map(({ username, ...person }) => person), owner: me.id, grants: { granted: 4 }
          }
          const content = shareInvite({ page, selected, groups, meta: structuredClone(app.meta),
            back: () => app.closed++, invite: () => invite(page) })
          modal([div('modal-body', content)], { cls: 'bl-modal bl-share-dialog', focus: false, width: 450 })
        },
        move() { S.pageId = 'elsewhere' },
        replace() { config.actor = { id: 'other' } },
      }
      window.fetch = async (url, init) => {
        const data = JSON.parse(init.body)
        const {action, target, page, ...body} = data
        app.calls.push({action, ...(target && { target }), ...body})
        if (app.hold === action) {
          app.hold = ''
          app.ready = true
          await new Promise(done => { app.release = done })
        }
        if (action === 'sharing') return Response.json(app.meta)
        if (action === 'invite') return Response.json({ code: 'fixture' })
        if (action !== 'grant') throw Error('Unknown request')
        if (target === app.error) return Response.json({error:'已失去权限'}, {status:403})
        if (body.onlyIfAbsent && Object.hasOwn(app.meta.grants, target)) return Response.json({error:'已有授权'}, {status:409})
        app.meta.grants[target] = body.role
        return Response.json({})
      }
    `,
  },
  bundle: true, write: false, outfile: 'invite.js', target: 'es2022',
})
const browser = await launchIsolated(['--host-resolver-rules=MAP * ~NOTFOUND'])
try {
  const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(4200)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    if (route.request().resourceType() !== 'document') {
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.fulfill({ contentType: 'text/html', body: '<div id="dialog"></div><div id="pop"></div><div id="toast"></div><div id="format"></div><div id="tooltip"></div>' })
  })
  await page.goto('https://share.invalid/w/local/')
  await page.addStyleTag({ content: outputFiles.find(f => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith('.js')).text })
  const open = async options => {
    await page.evaluate(options => window.app.open(options), options)
    await page.locator('.bl-share-invite').waitFor()
  }
  const calls = () => page.evaluate(() => window.app.calls)
  const grants = async () => (await calls()).filter(call => call.action === 'grant')
  const button = name => page.getByRole('button', { name, exact: true })
  const entry = page.locator('.bl-invite-line input')
  const candidates = page.locator('.bl-invite-option')
  const confirm = () => button('确认邀请').click()
  const review = () => button('邀请').click()
  const permission = page.getByRole('combobox', { name: '邀请权限' })

  await open()
  assert.equal(await page.locator('.bl-invite-choices').isVisible(), false)
  await entry.click()
  assert.equal(await candidates.count(), 5)
  const text = (await candidates.allInnerTexts()).join('')
  assert.doesNotMatch(text, /Disabled|Hidden group|Owner|Other|Editor/)
  await entry.fill('Sample')
  await review()
  await page.getByText('有同名对象，请从候选中选择。').waitFor()
  assert.equal(await candidates.count(), 2)
  await entry.press('ArrowDown')
  await entry.press('ArrowDown')
  await entry.press('Enter')
  const selected = page.locator('.bl-invite-token')
  assert.equal(await selected.count(), 1)
  assert.match(await selected.innerText(), /bob/)
  assert.ok(await selected.getByRole('button', { name: /移除 .*bob/ }).isVisible())
  await review()
  await permission.waitFor()
  assert.equal(await permission.evaluate(el => el.value), '1')
  assert.match(await page.locator('.bl-invite-targets').innerText(), /bob/)
  await button('取消').click()
  assert.deepEqual(await calls(), [])

  await open()
  await entry.fill('alice@example.invalid, @bob, Readers，Design, @bob')
  await review()
  assert.equal(await page.locator('.bl-invite-targets > .bl-row').count(), 4)
  assert.deepEqual(await calls(), [])
  await permission.click()
  await page.getByRole('option', { name: /可评论/ }).click()
  await confirm()
  await page.waitForFunction(() => app.closed === 1)
  assert.deepEqual(await grants(), ['a','b','group','team'].map(target => ({ action: 'grant', target, role: 2, onlyIfAbsent: true })))
  console.log('PASS same-name disambiguation, keyboard, cancellation, local address, comma list and group permissions')

  await open({ selected: 'guest', database: true })
  await review()
  await permission.click()
  assert.equal(await page.getByRole('option', { name: /完全访问/ }).count(), 0)
  await page.getByRole('option', { name: /可编辑内容/ }).click()
  await confirm()
  await page.waitForFunction(() => app.closed === 1)
  assert.equal((await grants())[0].role, 3)

  await open()
  await entry.fill('external@example.invalid')
  await review()
  assert.deepEqual(await calls(), [])
  await button('通过链接邀请').click()
  assert.deepEqual(await calls(), [])
  await button('生成邀请链接').click()
  const output = page.locator('#dialog input[readonly]')
  await output.waitFor()
  assert.ok(await output.evaluate(el => el.value === location.origin + '/w/local/#join=fixture'))
  assert.deepEqual(await calls(), [{ action: 'invite', kind: 'guest', role: 2, minutes: 1440 }])
  console.log('PASS guest ceiling, database content role and one-use workspace link without address transmission')

  await open()
  await entry.fill('alice@example.invalid, bob, Readers')
  await review()
  await page.evaluate(() => { app.meta.grants.a = 4; app.error = 'group' })
  await confirm()
  await page.getByText('已失去权限').waitFor()
  const report = await page.locator('.bl-invite-review').innerText()
  assert.match(report, /已授权 bob/)
  assert.match(report, /已保留原权限 alice@example.invalid/)
  assert.match(report, /尚未确认 Readers/)
  assert.deepEqual((await grants()).map(call => call.target), ['b', 'group'])
  assert.equal(await page.evaluate(() => app.meta.grants.a), 4)
  console.log('PASS pre-existing grants preserved, successful and unconfirmed recipients reported separately')

  for (const action of ['cancel', 'move', 'replace']) {
    await open()
    await entry.fill('bob')
    await review()
    await page.evaluate(() => { app.hold = 'sharing' })
    await confirm()
    await page.waitForFunction(() => app.ready)
    if (action === 'cancel') await button('取消').click()
    await page.evaluate(action => {
      if (action === 'move') app.move()
      if (action === 'replace') app.replace()
      app.release()
    }, action)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.deepEqual(await grants(), [])
  }
  await open()
  await entry.fill('bob, Design')
  await review()
  await page.evaluate(() => { app.hold = 'grant' })
  await confirm()
  await page.waitForFunction(() => app.ready)
  await page.evaluate(() => { app.move(); app.release() })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.deepEqual((await grants()).map(call => call.target), ['b'])
  await open()
  await entry.fill('bob, Design')
  await review()
  await page.evaluate(() => { app.hold = 'grant' })
  await confirm()
  await page.waitForFunction(() => app.ready)
  await button('停止后续邀请').click()
  await page.evaluate(() => app.release())
  await button('刷新共享列表').waitFor()
  assert.deepEqual((await grants()).map(call => call.target), ['b'])
  assert.match(await page.locator('.bl-invite-review').innerText(), /已授权 bob/)
  console.log('PASS stale reads and page changes stop pending writes')

  await page.setViewportSize({ width: 320, height: 568 })
  await open({ lang: 'en' })
  await entry.fill('alice@example.invalid')
  await button('Invite').click()
  await button('Confirm invitation').waitFor()
  assert.ok(await page.locator('.bl-share-invite').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(errors, [])
  console.log('PASS narrow light theme, no errors or outside requests')
} finally {
  await browser.close()
}
