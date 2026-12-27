import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { ComponentDOM } from './client.test.ts'
import { editorFixture } from './editor-fixture.ts'

function deferred<T>() {
  let resolve: (value: T) => void, reject: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export async function widgetBehavior(t: TestContext, dom: ComponentDOM) {
  const { fixture, tick, button, dialog, textOf } = editorFixture(dom)
  await t.test('a failed older read cannot evict the pending refresh, and a failed current read retries', async () => {
    const { dialogRead } = fixture()
    const old = deferred<string>(),
      fresh = deferred<string>(),
      failed = deferred<string>()
    const queue = [old.promise, fresh.promise, failed.promise, Promise.resolve('retried')]
    const read = dialogRead(() => queue.shift())
    assert.equal(read(), old.promise)
    assert.equal(read(), old.promise)
    assert.equal(read(true), fresh.promise)
    old.reject(Error('late'))
    await assert.rejects(old.promise)
    assert.equal(read(), fresh.promise)
    fresh.resolve('latest')
    assert.equal(await read(), 'latest')
    assert.equal(read(true), failed.promise)
    failed.reject(Error('retry'))
    await assert.rejects(failed.promise)
    assert.equal(await read(), 'retried')
  })
  await t.test('a returned tab rejects refresh callbacks from the prior visit', async () => {
    const { tabBox } = fixture()
    type Refresh = (fresh?: boolean) => Promise<void>
    const visits: Refresh[] = []
    await tabBox(
      ['A', 'B'],
      'A',
      (tab: string) => tab,
      (tab: string, refresh: Refresh, fresh: boolean) => {
        visits.push(refresh)
        return { content: tab + visits.length + (fresh ? '-fresh' : '') }
      },
    )
    button('B').click()
    await tick()
    button('A').click()
    await tick()
    await visits[0](true)
    assert.equal(visits.length, 3)
    assert.match(textOf(dialog), /A3/)
    await visits[2](true)
    assert.match(textOf(dialog), /A4-fresh/)
  })
  await t.test('a picker returns strings and rolls back only to the last accepted value', async () => {
    const { chooser } = fixture()
    const later = deferred<void>(),
      seen: string[] = []
    const pick = chooser(
      [
        [1, 'One'],
        [2, 'Two'],
        [3, 'Three'],
      ],
      1,
      (value: string) => {
        seen.push(value)
        if (value === '3') return later.promise
      },
    )
    pick.value = '2'
    pick.dispatchEvent(new Event('change'))
    pick.value = '3'
    pick.dispatchEvent(new Event('change'))
    assert.equal(pick.disabled, true)
    later.reject(Error('rejected'))
    await tick()
    assert.equal(pick.value, '2')
    assert.equal(pick.disabled, false)
    assert.deepEqual(seen, ['2', '3'])
  })
  await t.test('both workspace icon pickers receive the clicked button as anchor', async () => {
    const { S, openSettings, createWorkspaceDialog, closeModal } = fixture()
    let anchor: HTMLElement | undefined
    S.emojiPicker = (target: HTMLElement) => {
      anchor = target
    }
    await openSettings('通用')
    const current = button('选择图标')
    current.click()
    assert.ok(anchor === current)
    closeModal()
    createWorkspaceDialog()
    const create = button('选择图标')
    create.click()
    assert.ok(anchor === create)
  })
  await t.test(
    'reopened notification switches share the pending save and merge independent acknowledgements',
    async () => {
      const first = deferred<object>(),
        second = deferred<object>()
      const jobs = [first, second]
      const { info, openSettings, closeModal } = fixture(({ action }) =>
        action === 'notify-prefs' ? jobs.shift().promise : {},
      )
      await openSettings('通知')
      button('提及与任务分配').click()
      closeModal()
      await openSettings('通知')
      const pending = button('提及与任务分配')
      assert.equal(pending.disabled, true)
      pending.click()
      assert.equal(jobs.length, 1)
      button('评论回复').click()
      second.resolve({ notifyPrefs: { mentions: true, replies: false } })
      await tick()
      first.resolve({ notifyPrefs: { mentions: false, replies: true } })
      await tick()
      assert.equal(info.notifyPrefs.mentions, false)
      assert.equal(info.notifyPrefs.replies, false)
      assert.equal(pending.disabled, false)
    },
  )
  await t.test('a late public-page response cannot appear in a different workspace on the same adapter', async () => {
    const pending = deferred<object>()
    const { info, openSettings } = fixture(({ action }) => (action === 'public-links' ? pending.promise : {}))
    const opened = openSettings('公共页面')
    info.workspace.id = 'other'
    pending.resolve({ access: 2, links: [{ page: 'old', title: 'Old workspace page', role: 1, live: false }] })
    await opened
    assert.doesNotMatch(textOf(dialog), /Old workspace page/)
  })
  await t.test('a late sharing response stays with its original workspace and access revision', async () => {
    for (const change of ['workspace', 'access']) {
      const pending = deferred<object>()
      const reads: string[] = []
      const { page, info, team } = fixture(({ action }) => {
        reads.push(action)
        return pending.promise
      })
      info.roles[page.id] = 1
      team.barScope(page).click()
      await tick()
      assert.deepEqual(reads, ['my-access'])
      if (change === 'workspace') info.workspace.id = 'other'
      else team.access++
      pending.resolve({ role: 1, why: [['Old workspace access', 1]], pending: false })
      await tick()
      assert.doesNotMatch(textOf(dialog), /Old workspace access/)
    }
  })
  await t.test('a write cannot cross a session change while flushing the original edits', async () => {
    const barrier = deferred<void>(),
      actions: string[] = []
    const { S, team, write, page } = fixture(({ action }) => {
      actions.push(action)
      return {}
    })
    team.flush = () => barrier.promise
    const pending = write('make-private', { page: page.id })
    S.team = { ...team, ended: false, refresh: async () => actions.push('refresh') }
    barrier.resolve()
    const outcome = await pending.catch((error: Error) => error.name)
    assert.deepEqual(actions, [])
    assert.equal(outcome, 'AbortError')
  })
  await t.test('signing back in as the same user does not resume a previous write', async () => {
    const pending = deferred<void>(),
      actions: string[] = []
    const { config, team, write } = fixture(({ action }) => {
      actions.push(action)
      return {}
    })
    config.actor = { id: 'me' }
    team.flush = () => pending.promise
    team.refresh = async () => actions.push('refresh')
    const task = write('grant', { role: 1 })
    config.actor = { id: 'me' }
    pending.resolve()
    await assert.rejects(task, { name: 'AbortError' })
    assert.deepEqual(actions, [])
  })
  await t.test('an acknowledged write refreshes only its initiating workspace', async () => {
    const calls: string[] = []
    const later = deferred<object>()
    const { team, info, write } = fixture(({ action }) => {
      calls.push(action)
      return action === 'grant' ? { ok: true } : later.promise
    })
    team.flush = async () => calls.push('flush')
    team.refresh = async () => calls.push('refresh')
    assert.equal((await write('grant', { role: 1 })).ok, true)
    assert.deepEqual(calls, ['flush', 'grant', 'refresh'])
    const waiting = write('inherit', { on: false })
    await tick()
    info.workspace.id = 'next'
    later.resolve({ ok: true })
    await assert.rejects(waiting, { name: 'AbortError' })
    assert.deepEqual(calls, ['flush', 'grant', 'refresh', 'flush', 'inherit'])
  })
  await t.test('a stale sidebar receipt cannot change a new account, workspace or permission scope', async t => {
    for (const change of ['login', 'workspace', 'access']) {
      await t.test(change, async () => {
        const { team, info, config, page, browser } = fixture()
        config.actor = { id: 'me' }
        const replies = [deferred<Response>(), deferred<Response>(), deferred<Response>()]
        const requests: { version: number, tabs: { sections: string[] }[] }[] = []
        browser.fetch = (_url, init) => {
          const body = JSON.parse(String(init.body))
          assert.equal(body.action, 'sidebar-save')
          requests.push(body)
          return replies[requests.length - 1].promise
        }
        let cached = 0
        team.saveCacheMeta = () => cached++
        const pin = (id: string) => team.pinViewItem(page, { id: 'block' }, { id }).click()
        pin('old')
        if (change === 'workspace') info.workspace.id = 'next'
        if (change === 'login') config.actor = { id: 'me' }
        if (change === 'access') team.access++
        pin('current')
        assert.equal(requests.length, 2)
        assert.ok(!requests[1].tabs[0].sections.some(key => key.endsWith(':old')))
        const stale = { version: 6, tabs: requests[0].tabs }
        replies[0].resolve(change === 'workspace'
          ? Response.json({ error: 'Conflict', access: team.access, sidebar: stale }, { status: 409 })
          : Response.json(stale))
        await tick()
        assert.equal(team.info.sidebar, undefined)
        assert.equal(cached, 0)
        pin('queued')
        assert.equal(requests.length, 2)
        replies[1].resolve(Response.json({ version: 1, tabs: requests[1].tabs }))
        await tick()
        assert.equal(requests[2].version, 1)
        assert.deepEqual(requests[2].tabs[0].sections.slice(-2),
          ['current', 'queued'].map(id => 'view:' + page.id + ':block:' + id))
        replies[2].resolve(Response.json({ version: 2, tabs: requests[2].tabs }))
        await tick()
        assert.equal(team.info.sidebar.version, 2)
        assert.equal(cached, 2)
      })
    }
  })
  await t.test('expiry discards a late successful sidebar save without touching the cache', async () => {
    const late = deferred<object>()
    const { team, page } = fixture(() => late.promise)
    let cached = 0
    team.saveCacheMeta = () => cached++
    team.pinViewItem(page, { id: 'block' }, { id: 'view' }).click()
    team.ended = true
    late.resolve({ version: 1, tabs: [] })
    await tick()
    assert.equal(team.info.sidebar, undefined)
    assert.equal(cached, 0)
  })
  await t.test('revocation filters hidden pins from a draft and keeps unrelated changes', async () => {
    const { S, team, page, info, browser } = fixture()
    const pin = 'view:' + page.id + ':block:view'
    team.info.inbox = []
    team.info.sidebar = { version: 4, tabs: [{
      id: 'home', name: 'Home', shortcuts: ['page:' + page.id], sections: ['favorite', pin],
      options: { [pin]: { limit: 10 } },
    }] }
    team.customizeSidebar()
    team.pinViewItem({ id: 'other' }, { id: 'b' }, { id: 'v' }).click()
    info.roles[page.id] = 0
    info.roles.other = 5
    S.doc.pages.other = { ...page, id: 'other' }
    team.access++
    const requests = []
    browser.fetch = (_url, init) => {
      const body = JSON.parse(String(init.body))
      requests.push(body)
      return Promise.resolve(Response.json({ version: 5, tabs: body.tabs }))
    }
    button('完成', team.sidebar({}).footer).click()
    await tick()
    assert.deepEqual(requests[0].tabs[0], {
      id: 'home', name: 'Home', shortcuts: [], sections: ['favorite', 'view:other:b:v'], options: {},
    })
  })
  await t.test('sidebar conflicts wait for an explicit choice, including a legacy response or an empty layout', async () => {
    for (const legacy of [true, false]) {
      const { team, page, browser } = fixture()
      team.info.inbox = []
      team.info.sidebar = { version: 4, tabs: [{ id: 'home', name: 'Home', sections: [], shortcuts: [], options: {} }] }
      const versions: number[] = []
      browser.fetch = (_url, init) => {
        const body = JSON.parse(String(init.body))
        versions.push(body.version)
        return Promise.resolve(versions.length === 1
          ? Response.json(legacy ? { error: 'Refresh' } : { access: team.access, sidebar: null }, { status: 409 })
          : Response.json({ version: body.version + 1, tabs: body.tabs }))
      }
      team.customizeSidebar()
      team.pinViewItem(page, { id: 'block' }, { id: 'view' }).click()
      button('完成', team.sidebar({}).footer).click()
      await tick()
      assert.deepEqual(versions, [4])
      button(legacy ? '完成' : '覆盖保存', team.sidebar({}).footer).click()
      await tick()
      assert.deepEqual(versions, [4, legacy ? 4 : 0])
      assert.deepEqual(team.info.sidebar.tabs[0].sections, ['view:' + page.id + ':block:view'])
    }
  })
  await t.test('a public link confirmation belongs to the workspace that opened it', async () => {
    const actions: string[] = []
    const { team, info, openSettings } = fixture(({ action }) => {
      if (action === 'public-links')
        return {
          access: 1,
          links: [
            {
              page: 'public',
              title: 'Example',
              general: true,
              role: 1,
              live: true,
              expires: 253402300799000,
              canManage: true,
            },
          ],
        }
      if (action === 'web-link') actions.push(action)
      return {}
    })
    team.refresh = async () => actions.push('refresh')
    await openSettings('公共页面')
    const label = '关闭链接访问'
    button(label).click()
    button(label, dialog.children.at(-1)).click()
    await tick()
    assert.deepEqual(actions, ['web-link', 'refresh'])
    button(label).click()
    info.workspace.id = 'other'
    button(label, dialog.children.at(-1)).click()
    await tick()
    assert.deepEqual(actions, ['web-link', 'refresh'])
  })
}
