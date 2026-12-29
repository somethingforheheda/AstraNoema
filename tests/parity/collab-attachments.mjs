import { changedPages } from './changed-pages.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForEditor, withWorkspace } from './browser.mjs'
import { text, note, doc, prose, soon, setup, saved, html } from './collab-fixture.mjs'
const picture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC',
  'base64',
)
const choose = async (tab, id) => {
  await doc(tab, id).locator('.b-image .upload-btn').click()
  const [chooser] = await Promise.all([
    tab.waitForEvent('filechooser'),
    tab.locator('#pop .btn.primary').click(),
  ])
  await chooser.setFiles({ name: 'trial.png', mimeType: 'image/png', buffer: picture })
}
const replace = async (p, id, content) => {
  await prose(p, id).click({ clickCount: 3 })
  await p.keyboard.insertText(content)
  assert.equal(await prose(p, id).textContent(), content)
}
test('File lifetime follows the target block', { timeout: 85000 }, async (t) =>
  withWorkspace(async (base, browser) => {
    const { admin, editor, grant, open, seed } = await setup(base, browser)
    for (const mode of ['during', 'after', 'before'])
      await t.test(mode, async () => {
        const id = 'upload_' + mode,
          block = id + '_image'
        await seed(admin, [
          note(id, [
            text(id + '_p', 'Original content for an update'),
            { id: block, type: 'image', html: '' },
            text(id + '_tail', ''),
          ]),
        ])
        await grant(id, 4)
        const [a, b] = await Promise.all([open(id, true), open(id)])
        const lock = Promise.withResolvers(),
          pending = Promise.withResolvers(),
          upload = Promise.withResolvers(),
          started = Promise.withResolvers()
        const requests = [],
          failures = []
        let count = 0
        const photo = async (api) => (await api('sync')).doc.pages[id].blocks.find((x) => x.id === block)
        try {
          a.on('requestfailed', (r) => {
            if (r.url().endsWith('/api/assets')) failures.push(r.failure()?.errorText)
          })
          await a.route('**/api/assets', async (r) => {
            if (r.request().method() === 'POST') {
              started.resolve()
              await upload.promise
            }
            await r.continue().catch(() => {})
          })
          await a.route('**/api/team', async (r) => {
            const data = r.request().postDataJSON()
            if (data?.action === 'commit') {
              const img = changedPages(data)?.[id]?.blocks.find((x) => x.id === block)
              requests.push(img?.upload ? 'marker' : img?.media ? 'media' : 'text')
              if (++count === 1 && mode !== 'during') {
                pending.resolve()
                await lock.promise
              }
            }
            await r.continue().catch(() => {})
          })
          if (mode !== 'during') {
            await replace(a, id, 'Owner edit')
            await Promise.race([
              pending.promise,
              delay(4500, null, { ref: false }).then(() => {
                throw Error('No commit')
              }),
            ])
          }
          await choose(a, id)
          await Promise.race([
            started.promise,
            delay(4500, null, { ref: false }).then(() => {
              throw Error('No upload')
            }),
          ])
          const merge = a.locator('#dialog .modal.bl-merge')
          if (mode === 'during') {
            await replace(a, id, 'Unrelated sentence')
            await soon(
              async () => /Unrelated sentence/.test(await html(admin, id)),
              'unrelated text delayed',
            )
            await doc(b, id).getByText('Unrelated sentence', { exact: true }).waitFor()
          } else {
            const ok = saved(b)
            await replace(b, id, 'Second author')
            await ok
            lock.resolve()
            await merge.waitFor()
          }
          const placeholder = !!(await photo(editor))?.upload
          const broken = await doc(b, id).locator('.upload-card.failed').count()
          if (mode === 'before') {
            const finished = a.waitForResponse(
              (r) => r.url().endsWith('/api/assets') && r.request().method() === 'POST' && r.ok(),
            )
            upload.resolve()
            await finished
            await a.locator('.upload-stack .upload-progress').waitFor({ state: 'detached' })
          }
          if (mode !== 'during') await merge.getByRole('button', { name: '保留两边内容' }).click()
          upload.resolve()
          await soon(
            async () => !!(await photo(editor))?.media?.asset,
            'no completed upload in confirmed note',
          )
          const snap = await photo(editor)
          const title = await html(editor, id)
          assert.equal(placeholder, false)
          assert.equal(broken, 0)
          assert.deepEqual(failures, [])
          assert.equal(requests.includes('marker'), false)
          assert.ok(snap.media?.asset)
          assert.ok(!snap.upload)
          if (mode !== 'during') {
            assert.match(title, /Owner edit/)
            assert.match(title, /Second author/)
          }
          for (const tab of [a, b]) {
            await tab.reload()
            await waitForEditor(tab, id)
            assert.equal(await doc(tab, id).locator('.upload-card.failed').count(), 0)
            await doc(tab, id).locator('.b-image img').first().waitFor()
          }
        } finally {
          lock.resolve()
          upload.resolve()
          await Promise.all([a.context().close(), b.context().close()])
        }
      })
  }),
)
