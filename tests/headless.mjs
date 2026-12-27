// Browser integration tests and benchmarks must never start a personal browser.
// Playwright's non-persistent launch also creates a fresh profile for every run.
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { chromium } from 'playwright-core'

const shellName = /^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/i
const error = 'Browser checks require CHROME_PATH pointing to an executable, dedicated chrome-headless-shell. No browser started.'

export function headlessPath(path = process.env.CHROME_PATH) {
  if (!path || !isAbsolute(path) || !shellName.test(basename(path))) throw Error(error)
  try {
    const resolved = realpathSync(path)
    if (!shellName.test(basename(resolved)) || /\.app[\\/]/i.test(resolved) || !statSync(resolved).isFile()) throw Error(error)
    accessSync(resolved, constants.X_OK)
    return resolved
  } catch { throw Error(error) }
}

const allowed = new Set([
  '--disable-gpu-vsync', '--enable-precise-memory-info', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
])

export async function launchIsolated(args = []) {
  if (!Array.isArray(args) || args.some(arg => !allowed.has(arg))) throw Error('Unexpected test browser argument')
  const executablePath = headlessPath()
  const dir = mkdtempSync(join(tmpdir(), 'boundless-headless-'))
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  const env = { HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir,
    XDG_CACHE_HOME: dir, XDG_CONFIG_HOME: dir, APPDATA: dir, LOCALAPPDATA: dir }
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'WINDIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  try {
    const browser = await chromium.launch({
      executablePath, headless: true, chromiumSandbox: true, env,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--no-first-run', '--disable-extensions', ...args],
    })
    browser.once('disconnected', remove)
    return browser
  } catch (err) {
    remove()
    throw err
  }
}
