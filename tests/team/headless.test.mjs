import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { headlessPath, launchIsolated } from '../headless.mjs'

test('browser selection rejects missing paths, personal channels and implicit defaults before launch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'boundless-guard-'))
  try {
    for (const path of ['', 'chrome-headless-shell', 'chrome', 'edge', process.execPath,
      join(dir, 'chrome-headless-shell'), join(dir, 'browser.app', 'Contents', 'MacOS', 'browser')]) {
      assert.throws(() => headlessPath(path), /CHROME_PATH/)
    }
    if (process.platform !== 'win32') {
      const disguised = join(dir, 'chrome-headless-shell')
      symlinkSync(process.execPath, disguised)
      assert.throws(() => headlessPath(disguised), /CHROME_PATH/)
    }
    await assert.rejects(launchIsolated(['--user-data-dir=' + dir]), /argument/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
