import assert from 'node:assert/strict'
import test from 'node:test'
import { NotebookStore, cancelUpload } from '../../public/storage.js'

const partBytes = 16
const file = new File([new Uint8Array(partBytes + 1)], 'synthetic.bin')

for (const outcome of ['cancel', 'detach', 'offline', 'offline-cancel', 'changed-actor', 'changed-workspace', 'done', 'personal']) {
  test('resumable team upload cleanup: ' + outcome, async () => {
    const original = new Map(['fetch', 'XMLHttpRequest', 'boundlessActor', 'boundlessPath']
      .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
    const controller = new AbortController()
    const requests = []
    let chunks = 0
    try {
      globalThis.boundlessActor = 'u_1'
      globalThis.boundlessPath = '/w/example'
      globalThis.fetch = async (url, options) => {
        requests.push([url, options.method || 'GET', options.headers])
        return Response.json({ offset: 0 })
      }
      globalThis.XMLHttpRequest = class {
        upload = {}
        headers = {}
        open(method, url) {
          assert.equal(method, 'PUT')
          assert.equal(url, requests[0][0])
        }
        setRequestHeader(k, v) { this.headers[k] = v }
        abort() { this.onabort(); this.onloadend() }
        send() {
          assert.equal(this.headers['X-Actor'], 'u_1')
          chunks++
          if (chunks === 1 || outcome === 'done') {
            this.status = 200
            this.response = chunks === 1 ? { offset: partBytes } : { id: 'a'.repeat(64) }
            this.onload()
            this.onloadend()
          } else if (outcome.startsWith('offline')) {
            this.onerror()
            this.onloadend()
          } else if (outcome === 'detach') {
            controller.abort()
          } else {
            if (outcome === 'changed-actor') globalThis.boundlessActor = 'u_2'
            if (outcome === 'changed-workspace') globalThis.boundlessPath = '/w/next'
            cancelUpload(controller)
          }
        }
      }
      const store = new NotebookStore()
      store.config = { team: outcome !== 'personal', upload: true, partBytes }
      store.private = true
      const operation = store.upload(file, undefined, controller.signal)
      if (outcome === 'done') {
        assert.equal((await operation).asset, 'a'.repeat(64))
        cancelUpload(controller)
      } else if (outcome.startsWith('offline')) {
        await assert.rejects(operation, /网络中断/)
        if (outcome === 'offline-cancel') cancelUpload(controller)
      } else {
        await assert.rejects(operation, { name: 'AbortError' })
        cancelUpload(controller)
      }
      assert.equal(chunks, 2)
      assert.match(requests[0][0], /^\/w\/example\/api\/uploads\/[a-f0-9]{64}$/)
      assert.equal(requests[0][1], 'GET')
      if (outcome === 'cancel' || outcome === 'offline-cancel') {
        assert.deepEqual(requests.slice(1), [[requests[0][0], 'DELETE', {'X-Boundless': '1', 'X-Actor': 'u_1'}]])
      } else {
        assert.equal(requests.length, 1)
      }
    } finally {
      for (const [name, old] of original) {
        if (old) Object.defineProperty(globalThis, name, old)
        else delete globalThis[name]
      }
    }
  })
}
