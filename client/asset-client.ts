import { S, sessionOwner, viewOwner, title } from '../public/state.js'
import { L } from '../public/ui.js'
import { base } from './net'
import { AssetResponseError, NewerAccess, verifiedAsset, type VerifiedAsset } from './asset-http'
import { createAssetPump } from './asset-pump'
import { attachments, readablePage, sameFiles } from './asset-sources'
import { defaultSettings, network, storageBudget } from './asset-policy'
import { assetWorkerControlling } from './asset-bridge'
import { checkSession, clearAssets, configure, refreshBudget, repository, session, usable } from './asset-session'
import { streamViaWorker } from './asset-preload'
import type { AssetLease, AssetUsage } from './asset-contract'
import type { CachePanelState, CacheSettingsControl, SavedPage } from './cache-panel-contract'

const empty = (): AssetUsage => ({
  total: 0,
  files: 0,
  pinned: 0,
  byKind: { image: 0, video: 0, audio: 0, file: 0 },
})
const pageId = () => S.peekId || S.pageId
const stale = () =>
  new Error(L('页面或权限已变化，请重新打开设置。', 'The page or permissions changed. Reopen settings.'))
const space = () =>
  new Error(
    L('可用空间不足，请增加缓存上限或取消部分固定。', 'Not enough space. Raise the limit or unpin other pages.'),
  )

async function listPins(lease: AssetLease) {
  const saved = new Map<string, { bytes: number; ids: string[]; skipped: Set<string> }>()
  for (const row of await repository.catalog(lease)) {
    for (const id of row.pages) {
      const pin = saved.get(id) ?? { bytes: 0, ids: [], skipped: new Set<string>() }
      pin.bytes += row.stored
      pin.ids.push(row.file.id)
      saved.set(id, pin)
    }
    for (const [id, skipped] of row.skippedByPage ?? []) {
      const pin = saved.get(id)
      if (pin && row.pages.includes(id)) for (const key of skipped) pin.skipped.add(key)
    }
  }
  const pages: SavedPage[] = []
  for (const [id, pin] of saved) {
    const page = readablePage(id)
    if (page && sameFiles(attachments(page), [...pin.ids, ...pin.skipped].sort())) {
      pages.push({ id, title: title(page), bytes: pin.bytes, pinned: pin.ids.length, skipped: pin.skipped.size })
    }
  }
  return pages
}

type Active = NonNullable<Awaited<ReturnType<typeof session>>>
async function inspect(s?: Active): Promise<CachePanelState> {
  const settings = s?.settings ?? defaultSettings()
  const usage = s?.lease ? ((await refreshBudget(s)) ?? empty()) : empty()
  const pages = s?.lease && usage.pinned ? await listPins(s.lease) : []
  if (s) checkSession(s)
  const id = pageId()
  const page = id && s ? readablePage(id) : undefined
  const current = page
    ? {
        id: page.id,
        title: title(page),
        unavailable: !attachments(page).length
          ? L('本页没有可缓存的自托管附件。', 'This page has no hosted attachments to cache.')
          : undefined,
      }
    : undefined
  return {
    available: !!s,
    settings,
    network: network(),
    usage,
    pages,
    current,
    budget:
      s?.budget ||
      (s?.lease
        ? 0
        : storageBudget(settings.limit, 0, await navigator.storage?.estimate?.().catch(() => undefined))),
  }
}

// Page-level preloading is explicit. Authenticate every file first and reject
// an over-budget group before starting a download. Only individual files
// larger than the entire budget can be left for on-demand access.
async function save(
  s: Active,
  id: string,
  signal: AbortSignal,
  progress: (n: number, total: number) => void,
  owner: () => boolean,
) {
  const { lease, budget } = s
  const page = readablePage(id)
  if (!page || !lease || !budget || !s.settings.enabled || S.disconnected || id !== pageId()) throw stale()
  const ids = attachments(page)
  if (!ids.length) throw stale()
  const controller = new AbortController()
  const abort = () => controller.abort()
  // Recheck membership on actual edits and server updates, not once per
  // 512 KiB chunk of a long recording on an otherwise unchanged page.
  let source = page,
    revision = S.rev,
    serial = S.editSerial
  const check = (final = false) => {
    checkSession(s)
    signal.throwIfAborted()
    controller.signal.throwIfAborted()
    const current = readablePage(id)
    if (S.disconnected || !owner() || pageId() !== id || !current) throw stale()
    if (final || current !== source || revision !== S.rev || serial !== S.editSerial) {
      if (!sameFiles(attachments(current), ids)) throw stale()
      source = current
      revision = S.rev
      serial = S.editSerial
    }
    return true
  }
  const files: VerifiedAsset[] = []
  const skipped: string[] = []
  const sourceView = {
    get revision() {
      return revision
    },
    current: check,
  }
  const pump = createAssetPump({
    ...repository,
    put: (lease, file, offset, bytes, budget, writeRevision) =>
      repository.put(lease, file, offset, bytes, budget, writeRevision, sourceView),
  })
  let pending = ''
  const watch = () => {
    try {
      check()
    } catch (reason) {
      controller.abort(reason)
    }
  }
  signal.addEventListener('abort', abort, { once: true })
  s.controller.signal.addEventListener('abort', abort, { once: true })
  // Hard navigation can leave the old document mounted in the back/forward cache.
  window.addEventListener('pagehide', abort, { signal: controller.signal })
  if (typeof document !== 'undefined') document.addEventListener('ink:status', watch)
  try {
    check()
    if (!(await repository.observe(lease, sourceView))) throw stale()
    let received = 0,
      total = 0
    // Bound metadata concurrency on large pages. Keep the first failed ID
    // separate from a sibling HEAD, and start no payload until every check passes.
    const inspectFile = async (key: string) => {
      try {
        return await verifiedAsset(base + '/api/assets/' + key, lease, controller.signal)
      } catch (error) {
        pending ||= key
        throw error
      }
    }
    for (let at = 0; at < ids.length; at += 2) {
      check()
      const batch = await Promise.all(ids.slice(at, at + 2).map(inspectFile))
      check()
      for (const verified of batch) {
        const { id, size } = verified.file
        if (size > budget) {
          skipped.push(id)
          continue
        }
        files.push(verified)
        total += size
      }
    }
    check(true)
    if (!files.length)
      throw Error(
        L(
          '本页附件均超过缓存上限，无法整份缓存。音视频可按需播放，其他附件可按需打开。',
          'Each attachment exceeds the cache limit. Full files cannot be cached. Play media or open files on demand.',
        ),
      )
    // Keep even this page's old pins until the replacement commits. Shared
    // versions still count only once across all referencing pages.
    const pinned = (await repository.catalog(lease)).filter((row) => row.pages.length)
    check()
    const present = new Set(pinned.map((row) => row.file.id + ':' + row.file.etag))
    let required = pinned.reduce((sum, row) => sum + row.stored, 0)
    for (const { file } of files) if (!present.has(file.id + ':' + file.etag)) required += file.size
    if (required > Math.min(budget, s.budget)) throw space()
    progress(0, total)
    for (const { file, fetchPart } of files) {
      check()
      pending = file.id
      const url = new URL(base + '/api/assets/' + file.id, location.origin).href
      const streamed =
        assetWorkerControlling() &&
        (await streamViaWorker(url, file, controller.signal, check, (bytes) => {
          received += bytes
          progress(received, total)
        }))
      if (streamed) continue
      const reader = pump
        .stream({
          lease,
          file,
          start: 0,
          end: file.size,
          budget,
          signal: controller.signal,
          async fetchPart(start, end, signal) {
            check()
            const bytes = await fetchPart(start, end, signal)
            check()
            return bytes
          },
        })
        .getReader()
      for (;;) {
        const piece = await reader.read()
        check()
        if (piece.done) break
        received += piece.value.byteLength
        progress(received, total)
      }
    }
    check(true)
    if (received !== total || required > s.budget) throw space()
    if (
      !(await repository.pin(
        lease,
        id,
        files.map((item) => item.file),
        sourceView,
        skipped,
      ))
    ) {
      check(true)
      const fresh =
        (await usable(lease)) &&
        (await repository.observe(lease, sourceView).catch((error) => {
          if (error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError') return true
          throw error
        }))
      throw fresh ? space() : stale()
    }
    check()
  } catch (error) {
    if (error instanceof AssetResponseError) {
      if (error.denied) {
        if (pending && !(error instanceof NewerAccess))
          await repository.remove(lease, pending, sourceView).catch(() => {})
        throw stale()
      }
      throw Error(L('附件暂时无法下载，请联网后重试。', 'Could not preload an attachment. Reconnect and retry.'))
    }
    throw error
  } finally {
    controller.abort()
    pump.cancel()
    signal.removeEventListener('abort', abort)
    s.controller.signal.removeEventListener('abort', abort)
    if (typeof document !== 'undefined') document.removeEventListener('ink:status', watch)
  }
}

// Native <a download> requests can bypass a service worker. Reuse complete
// file-backed parts only after a fresh authorization. A miss keeps the
// browser's normal download path, including streaming and resume support.
export async function cachedFile(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) return null
  const current = viewOwner()
  const s = await session()
  if (!s?.lease || !s.settings.enabled || !current()) return null
  const {
    lease,
    controller: { signal },
  } = s
  const ready = await repository.completed(lease, id).catch(() => false)
  checkSession(s)
  if (!ready || !current()) return null
  const offline = () => Error(L('请联网后重新下载附件。', 'Reconnect to download this file.'))
  if (S.disconnected) throw offline()
  let verified: VerifiedAsset
  try {
    verified = await verifiedAsset(base + '/api/assets/' + id, lease, signal)
  } catch (error) {
    if (error instanceof NewerAccess) return null
    if (error instanceof AssetResponseError) {
      if (error.denied) {
        await repository.remove(lease, id).catch(() => {})
        throw stale()
      }
      if (error.status === 200) return null
      throw offline()
    }
    throw error
  }
  checkSession(s)
  if (!current() || verified.file.kind !== 'file') return null
  const blob = await repository.download(lease, verified.file, s.budget > 0).catch(() => null)
  checkSession(s)
  if (S.disconnected) throw offline()
  return current() && blob?.size === verified.file.size ? { blob, signal } : null
}

export function storageControls(): CacheSettingsControl {
  const live = sessionOwner()
  let displayed: Active | undefined
  const use = async () => {
    const state = await session()
    if (!state || !live() || (displayed && displayed !== state)) throw stale()
    if (state.lease && !(await usable(state.lease))) throw stale()
    checkSession(state)
    return state
  }
  return {
    offline: () => !!S.disconnected || navigator.onLine === false,
    read: async () => {
      const s = live() ? await session(true) : undefined
      displayed = live() ? s : undefined
      return inspect(displayed)
    },
    async configure(settings) {
      await configure(await use(), settings)
      displayed = undefined
    },
    async clear() {
      await clearAssets(await use())
      displayed = undefined
    },
    async save(id, signal, progress) {
      const owner = viewOwner()
      return save(await use(), id, signal, progress, owner)
    },
    async remove(id) {
      const s = await use()
      if (
        !s.lease ||
        !(await repository.pin(s.lease, id, [], {
          revision: S.rev,
          current: () => {
            checkSession(s)
            return live()
          },
        }))
      )
        throw stale()
    },
  }
}
