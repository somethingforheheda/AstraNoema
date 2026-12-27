import { L, btn, div, h, ib, select, span } from '../public/ui.js'
import { ASSET_KINDS, type AssetKind } from './asset-contract'
import { network } from './asset-policy'
import type { AssetSettings, CachePanelState, CacheSettingsControl, SavedPage } from './cache-panel-contract'
import './cache-panel.css'

const MiB = 1024 * 1024
const limits = [256, 512, 1024, 2048, 5120, 10240].map((n) => n * MiB)

function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024
    i++
  }
  return Number(bytes.toFixed(bytes < 10 ? 2 : 1)) + ' ' + units[i]
}

function partialPin(page: SavedPage) {
  return L(
    `${page.pinned} 项已固定，${page.skipped} 项超大附件按需加载。`,
    `${page.pinned} pinned. ${page.skipped} over the limit and available on demand.`,
  )
}

function row(title: string, note: string | HTMLElement, control: HTMLElement) {
  return div(
    'bl-set-row',
    div('bl-set-row-copy', div('bl-set-row-title', title), note && div('bl-set-row-desc', note)),
    div('bl-set-row-control', control),
  )
}

function overview({ usage, budget }: CachePanelState, actions: HTMLElement) {
  const labels: Record<AssetKind, string> = {
    image: L('图片', 'Images'),
    audio: L('音频', 'Audio'),
    video: L('视频', 'Video'),
    file: L('其他', 'Other'),
  }
  const bar = div({ class: 'bl-cache-bar', 'aria-hidden': true })
  const legend = div('bl-cache-legend')
  for (const kind of ASSET_KINDS) {
    const bytes = usage.byKind[kind]
    const color = 'bl-cache-' + kind
    bar.append(span({ class: color, style: { width: (100 * bytes) / Math.max(1, budget, usage.total) + '%' } }))
    legend.append(div('', span(color), labels[kind], h('strong', '', size(bytes))))
  }
  return div(
    'bl-cache-overview',
    div(
      'bl-cache-line',
      div('', h('strong', '', size(usage.total)), L(' 已用，当前上限 ', ' used of '), size(budget)),
      actions,
    ),
    bar,
    legend,
    usage.pinned > 0 &&
      div(
        'bl-set-row-desc',
        L('已固定 ', 'Pinned '),
        size(usage.pinned),
        usage.pinned > budget
          ? L('，已超过当前上限。取消部分固定可释放空间。', '. Over the limit. Unpin some pages to free space.')
          : L('，多页共用的附件只计一次。', '. Attachments shared across pages are counted once.'),
      ),
  )
}

function preloadNote(settings: AssetSettings, network: CachePanelState['network']) {
  if (!settings.enabled) return L('开启缓存后可设置预加载方式。', 'Turn on caching to choose how to preload.')
  if (settings.preload === 'manual') return L('打开附件时再加载。', 'Load attachments when opened.')
  if (settings.preload === 'auto') return L('自动预加载附件。', 'Preload attachments automatically.')
  if (network === 'wifi') return L('已连接 Wi-Fi。', 'Connected to Wi-Fi.')
  return network === 'unknown'
    ? L('无法确认 Wi-Fi 连接，仅按需加载。', 'Wi-Fi cannot be confirmed. Loading on demand only.')
    : L('当前未连接 Wi-Fi，仅按需加载。', 'Not connected to Wi-Fi. Loading on demand only.')
}

export async function cachePanel(control: CacheSettingsControl, live: () => boolean): Promise<HTMLElement> {
  const root = div('bl-cache-panel')
  if (!live()) return root
  let state: CachePanelState
  const initial = await control.read().then(
    (value) => ({ value }),
    (error) => ({ error }),
  )
  if (!live()) return root
  const message = div({ class: 'bl-cache-message', role: 'status', 'aria-live': 'polite', tabindex: -1 })
  const content = div('bl-cache-content')
  root.append(message, content)
  let busy = false
  let transfer: AbortController | undefined

  // A settings tab can disappear without the session ending. Never finish a
  // download for an old tab, account or workspace.
  const lifetime = new AbortController()
  const current = () => !lifetime.signal.aborted && live() && root.isConnected
  function dispose() {
    observer.disconnect()
    lifetime.abort()
    transfer?.abort()
    root.replaceChildren()
    if (root.isConnected)
      root.append(div('bl-set-row-desc', L('会话或访问权限已更改。', 'Your session or access changed.')))
  }
  let mounted = false
  const check = () => {
    mounted ||= root.isConnected
    if (!live() || (mounted && !root.isConnected)) dispose()
  }
  const observer = new MutationObserver(check)
  observer.observe(document.getElementById('dialog') || document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['inert'],
  })
  window.addEventListener('bl:end', dispose, { once: true, signal: lifetime.signal })
  // Sync status can change while this dialog stays open. Only update the
  // preload control so a reconnect cannot steal focus or unlock another job.
  let updatePreload: (() => void) | undefined
  function connectionChanged() {
    check()
    if (current() && !busy && !content.querySelector('.bl-cache-confirm')) updatePreload?.()
  }
  for (const event of ['ink:status', 'ink:reconnected'])
    document.addEventListener(event, connectionChanged, { signal: lifetime.signal })
  for (const event of ['online', 'offline'])
    window.addEventListener(event, connectionChanged, { signal: lifetime.signal })

  const connection = 'connection' in navigator && navigator.connection
  const note = span({ 'aria-live': 'polite' })
  function updateNote() {
    const text = preloadNote(state.settings, connection instanceof EventTarget ? network() : state.network)
    if (note.textContent !== text) note.textContent = text
  }
  if (connection instanceof EventTarget) {
    connection.addEventListener(
      'change',
      () => {
        if (current() && note.isConnected) updateNote()
      },
      { signal: lifetime.signal },
    )
  }

  function lock() {
    for (const button of content.querySelectorAll('button')) button.disabled = true
  }

  function showError(error: unknown) {
    message.setAttribute('role', 'alert')
    message.textContent =
      error instanceof Error && error.message
        ? error.message
        : L('操作失败，请重试。', 'Something went wrong. Please try again.')
  }

  function failedRead(error: unknown) {
    updatePreload = undefined
    showError(error)
    content.replaceChildren(btn(null, L('重试', 'Retry'), () => void run(), 'btn border'))
  }

  // Always re-read after a write or cancellation. A partial download can
  // change the balance even when pinning the page failed.
  async function run(job?: () => Promise<void>, success = '') {
    if (!current() || busy) return
    const saving = transfer && state.current?.id
    let completed = false
    let returnFocus: HTMLButtonElement | undefined
    const focusLabel =
      content.contains(document.activeElement) && document.activeElement?.getAttribute('aria-label')
    busy = true
    lock()
    content.setAttribute('aria-busy', 'true')
    message.setAttribute('role', 'status')
    message.textContent = ''
    try {
      if (job) await job()
      if (job && current()) {
        completed = !transfer?.signal.aborted
        if (!completed) message.textContent = L('已取消', 'Canceled')
        else if (!saving) message.textContent = success
      }
    } catch (error) {
      if (current()) {
        if (
          transfer?.signal.aborted &&
          (error === transfer.signal.reason || (error instanceof DOMException && error.name === 'AbortError'))
        )
          message.textContent = L('已取消', 'Canceled')
        else showError(error)
      }
    } finally {
      transfer = undefined
    }
    if (!current()) return
    try {
      const next = await control.read()
      if (!current()) return
      state = next
      const controls = draw()
      if (controls && saving) {
        returnFocus = controls.prepare
        if (completed) {
          const saved = next.pages.find((page) => page.id === saving)
          if (!saved)
            showError(Error(L('未确认固定状态，请刷新缓存用量。', 'Could not confirm the pin. Refresh cache usage.')))
          else
            message.textContent = saved.skipped
              ? L(
                  `已固定 ${saved.pinned} 项，跳过 ${saved.skipped} 项超大附件。`,
                  `Pinned ${saved.pinned}. Skipped ${saved.skipped} over the limit.`,
                )
              : success
        }
      }
      if (controls && !job && success) message.textContent = success + ' · ' + size(next.usage.total)
    } catch (error) {
      if (!current()) return
      failedRead(error)
    } finally {
      busy = false
      content.removeAttribute('aria-busy')
      if (current() && document.activeElement === document.body) {
        if (message.getAttribute('role') === 'alert') message.focus()
        else if (returnFocus) returnFocus.focus()
        else if (job && message.textContent) message.focus()
        else if (focusLabel)
          [...content.querySelectorAll('button')]
            .find((button) => button.getAttribute('aria-label') === focusLabel)
            ?.focus({ preventScroll: true })
      }
    }
  }

  function confirmClear(anchor: HTMLElement, disable: boolean) {
    if (!current() || busy || !state.available) return
    lock()
    const cancel = btn(
      null,
      L('取消', 'Cancel'),
      () => {
        if (!current()) return
        const controls = draw()
        if (controls) (disable ? controls.enabled : controls.clear).focus()
      },
      'btn border',
    )
    const confirm = btn(
      null,
      disable ? L('关闭并清理', 'Turn off and clear') : L('确认清理', 'Clear cache'),
      () =>
        void run(
          () => (disable ? control.configure({ ...state.settings, enabled: false }) : control.clear()),
          L('已清理本机缓存', 'Local cache cleared'),
        ),
      'btn danger-fill',
    )
    anchor.after(
      div(
        'bl-cache-confirm',
        div(
          'bl-set-row-desc',
          L(
            '将清理此账号在当前工作空间的本机缓存，并取消所有页面固定。原附件和未同步草稿会保留。',
            'This clears the local cache for this account and workspace and unpins all pages. Original attachments and unsynced drafts are kept.',
          ),
        ),
        div('bl-cache-line', cancel, confirm),
      ),
    )
    cancel.focus()
  }

  function save(id: string, slot: HTMLElement) {
    if (
      !current() ||
      busy ||
      !state.available ||
      !state.settings.enabled ||
      state.current?.id !== id ||
      state.current.unavailable
    )
      return
    const task = new AbortController()
    transfer = task
    const meter = h('progress', { 'aria-label': L('下载进度', 'Download progress') })
    const status = span('', L('准备中…', 'Preparing…'))
    const cancel = btn(
      null,
      L('取消', 'Cancel'),
      () => {
        if (transfer !== task) return
        task.abort()
        cancel.disabled = true
        status.textContent = L('正在取消…', 'Canceling…')
      },
      'btn border',
    )
    void run(
      () => {
        slot.replaceChildren(div('bl-cache-line', meter, status, cancel))
        cancel.focus()
        return control.save(id, task.signal, (received, total) => {
          if (transfer !== task || task.signal.aborted) return
          if (!current()) return task.abort()
          if (total > 0) {
            meter.max = total
            meter.value = received
          } else meter.removeAttribute('value')
          status.textContent = size(received) + (total > 0 ? ' / ' + size(total) : '')
        })
      },
      L('此页的附件已固定', 'Attachments pinned for this page'),
    )
  }

  function draw() {
    updatePreload = undefined
    const { available, settings, pages, current: page } = state
    if (!available) {
      content.replaceChildren(
        div(
          'bl-set-row-desc',
          L('此设备暂时无法使用附件缓存。', 'Attachment caching is unavailable on this device.'),
        ),
        btn(null, L('重试', 'Retry'), () => void run(), 'btn border'),
      )
      return
    }
    const change = (patch: Partial<AssetSettings>) => run(() => control.configure({ ...settings, ...patch }))
    const clear = btn(null, L('清理本机缓存', 'Clear local cache'), () => confirmClear(usage, false), 'btn border')
    clear.disabled = !state.usage.total && !state.usage.files && !pages.length
    const refresh = ib(
      'refresh',
      L('刷新缓存用量', 'Refresh cache usage'),
      () => void run(undefined, L('缓存用量已刷新', 'Cache usage updated')),
    )
    const usage = overview(state, div('bl-cache-line bl-cache-actions', refresh, clear))
    const name = L('附件缓存', 'Attachment cache')
    const enabled = btn(null, span('switch' + (settings.enabled ? ' on' : ''), span('knob')), () =>
      settings.enabled ? confirmClear(toggle, true) : void change({ enabled: true }),
    )
    enabled.setAttribute('role', 'switch')
    enabled.setAttribute('aria-label', name)
    enabled.setAttribute('aria-checked', String(settings.enabled))
    const toggle = row(
      name,
      L(
        '自动管理本机空间。关闭后将停止缓存并清理此工作空间的缓存。',
        'Manage storage automatically. Turning this off clears the cache for this workspace.',
      ),
      enabled,
    )
    const limitName = L('容量上限', 'Cache limit')
    const capacity = select(
      limits.map((value) => [value, size(value)]),
      settings.limit,
      (value) => {
        const limit = Number(value)
        if (limits.includes(limit)) void change({ limit })
      },
      'input bl-select',
      { label: limitName },
    )
    const preloadName = L('预加载', 'Preloading')
    const preload = select(
      [
        ['auto', L('自动', 'Automatic')],
        ['wifi', L('仅 Wi-Fi', 'Wi-Fi only')],
        ['manual', L('按需', 'On demand')],
      ],
      settings.preload,
      (value) => {
        if (value === 'auto' || value === 'wifi' || value === 'manual') void change({ preload: value })
      },
      'input bl-select',
      { label: preloadName },
    )
    capacity.disabled = preload.disabled = !settings.enabled
    updateNote()
    const options = div(
      'bl-set-section',
      toggle,
      row(
        limitName,
        L('按浏览器可用空间调整，不预占容量。', 'Adapts to available browser storage. No space is reserved.'),
        capacity,
      ),
      row(preloadName, note, preload),
    )
    const unpin = (saved: SavedPage) => {
      const remove = btn(
        null,
        L('取消固定', 'Unpin'),
        () => void run(() => control.remove(saved.id)),
        'btn border',
      )
      remove.setAttribute('aria-label', L('取消固定', 'Unpin') + ' · ' + (saved.title || L('未命名', 'Untitled')))
      return remove
    }
    const pinned = page && pages.find((item) => item.id === page.id)
    const prepare = btn(
      'download',
      pinned ? L('更新预缓存', 'Refresh preload') : L('预缓存此页', 'Preload page'),
      () => {
        if (page) save(page.id, progress)
      },
      'btn border',
    )
    const hint = span({ 'aria-live': 'polite' })
    updatePreload = () => {
      const offline = control.offline()
      prepare.disabled = !settings.enabled || !page || !!page.unavailable || state.budget <= 0 || offline
      const text =
        page?.unavailable ||
        (offline
          ? L('联网后可预缓存附件。', 'Connect to preload attachments.')
          : settings.enabled && state.budget <= 0
            ? L('当前没有可用的缓存空间。', 'No cache space is available.')
            : pinned?.skipped
              ? L('打开时仍需联网验证权限。', 'Access is checked online when you open this page.')
              : L(
                  '固定此页的附件，打开时仍需联网验证权限。',
                  'Pin attachments for this page. Access is checked online when you open it.',
                ))
      if (hint.textContent !== text) hint.textContent = text
    }
    updatePreload()
    const progress = div('bl-cache-progress')
    const section = div(
      'bl-set-section',
      div('bl-set-section-title', L('按页预缓存', 'Page preloading')),
      row(
        page ? page.title || L('未命名', 'Untitled') : L('请先打开页面', 'Open a page first'),
        pinned?.skipped ? div('', partialPin(pinned), ' ', hint) : hint,
        pinned ? div('bl-cache-line', size(pinned.bytes), prepare, unpin(pinned)) : prepare,
      ),
      progress,
    )
    if (pages.length) {
      section.append(
        div(
          'bl-set-row-desc',
          L(
            '取消固定后，附件会按容量上限自动清理。',
            'Unpinned attachments can be evicted to stay within the cache limit.',
          ),
        ),
      )
      for (const saved of pages) {
        if (saved.id !== page?.id)
          section.append(
            row(
              saved.title || L('未命名', 'Untitled'),
              size(saved.bytes) + (saved.skipped ? ' · ' + partialPin(saved) : ''),
              unpin(saved),
            ),
          )
      }
    }
    content.replaceChildren(usage, options, section)
    return { enabled, clear, prepare }
  }
  if ('value' in initial) {
    state = initial.value
    draw()
  } else failedRead(initial.error)
  return root
}
