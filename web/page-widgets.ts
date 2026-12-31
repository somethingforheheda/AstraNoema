import type { Block } from './types.js'
import { sha256Hex } from './backup.js'
import { S, sessionOwner } from './state.js'
import { L, h, div, span, btn, ib, icon, input, select, modal, modalHead, closeModal, toast, label } from './ui.js'

export const widgetTypes = ['clock', 'calendar', 'embed']
const tones = ['cream', 'sage', 'rose', 'auto']
export function widgetURL(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return ''
  const m = /^https:\/\/([A-Za-z0-9.-]+)(?::443)?(?:[/?#][^\s\\\x00-\x1f\x7f]*)?$/.exec(value)
  if (!m) return ''
  const labels = m[1].toLowerCase().split('.'),
    last = labels.at(-1)!
  if (
    labels.length < 2 ||
    ['localhost', 'local', 'internal', 'lan', 'home'].includes(last) ||
    !/^[a-z]+$/.test(last) ||
    !labels.every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))
  )
    return ''
  try {
    const u = new URL(value)
    if (u.origin === location.origin) return ''
    return u.href
  } catch {
    return ''
  }
}

export function widgetSettings(src: Partial<Block>, onSave: (next: Partial<Block>) => boolean) {
  const kind = src.kind || 'clock',
    embed = kind === 'embed'
  let tone = tones.includes(src.tone || '') ? src.tone! : 'cream'
  const url = input(src.url || '', 'https://…', null, { type: 'url', maxLength: 2048 })
  const caption = input(src.caption || '', L('可选', 'Optional'), null, { maxLength: 160 })
  const height = input(src.height ?? (embed ? 320 : ''), L('自动', 'Auto'), null, {
    type: 'number',
    min: 120,
    max: 1200,
  })
  const palette = select(
    [
      ['cream', L('奶油', 'Cream')],
      ['sage', L('鼠尾草', 'Sage')],
      ['rose', L('玫瑰', 'Rose')],
      ['auto', L('跟随页面', 'Page theme')],
    ],
    tone,
    (v) => (tone = v),
  )
  const save = () => {
    const address = embed ? widgetURL(url.value.trim()) : ''
    if (embed && !address) {
      toast(L('请填写外部 HTTPS 网页地址', 'Enter an external HTTPS URL'))
      url.focus()
      return
    }
    if (!height.checkValidity()) {
      toast(L('高度需要在 120 到 1200 像素之间', 'Choose a height between 120 and 1200 px'))
      height.focus()
      return
    }
    const applied = onSave({
      kind,
      tone,
      ...(address ? { url: address } : {}),
      ...(height.value ? { height: Number(height.value) } : {}),
      ...(caption.value ? { caption: caption.value } : {}),
    })
    if (applied && dialog.isConnected) closeModal()
  }
  const dialog = modal(
    [
      modalHead(
        embed
          ? L('嵌入网页', 'Embed web page')
          : kind === 'clock'
            ? L('时钟', 'Clock')
            : L('迷你月历', 'Mini calendar'),
      ),
      div(
        'modal-body widget-form',
        embed
          ? [
              label(L('网页地址', 'Web address')),
              url,
              div(
                'muted',
                L(
                  '读者可选择单次加载或在此设备自动加载。部分网站限制嵌入。',
                  'Readers can load once or enable auto-load on their device. Some sites restrict embedding.',
                ),
              ),
            ]
          : null,
        label(L('配色', 'Palette')),
        palette,
        label(L('高度（像素）', 'Height (px)')),
        height,
        label(L('说明', 'Caption')),
        caption,
        btn(null, L('保存', 'Save'), save, 'btn primary wide-btn'),
      ),
    ],
    { width: 390, focus: embed ? url : caption },
  )
}

// No polling per block. A single minute tick drives mounted native widgets.
const live = new Map<HTMLElement, (now: Date) => void>()
let timer: number | undefined
function tick() {
  timer = undefined
  const now = new Date()
  for (const [root, draw] of live)
    if (root.isConnected) draw(now)
    else live.delete(root)
  if (live.size) schedule()
}
function schedule() {
  if (timer === undefined) timer = window.setTimeout(tick, 60025 - (Date.now() % 60000))
}
function watch(root: HTMLElement, draw: (now: Date) => void) {
  draw(new Date())
  live.set(root, draw)
  schedule()
  // Discard discarded renders on the next frame, including virtualized records.
  requestAnimationFrame(() => {
    if (!root.isConnected) live.delete(root)
  })
}
function clock() {
  const hour = span('dial-hand hour'),
    minute = span('dial-hand minute'),
    pin = span('dial-pin')
  const dial = div(
    'widget-dial',
    Array.from({ length: 60 }, (_, i) =>
      h('i', { class: i % 5 ? 'minor' : 'major', style: { transform: 'rotate(' + i * 6 + 'deg)' } }),
    ),
    hour,
    minute,
    pin,
  )
  dial.role = 'img'
  watch(dial, (now) => {
    const m = now.getMinutes()
    hour.style.transform = 'rotate(' + ((now.getHours() % 12) * 30 + m / 2) + 'deg)'
    minute.style.transform = 'rotate(' + m * 6 + 'deg)'
    dial.setAttribute('aria-label', now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))
  })
  return dial
}
function month() {
  const title = btn(
    null,
    '',
    () => {
      offset = 0
      draw(new Date())
    },
    'btn calendar-today',
    L('回到本月', 'This month'),
  )
  const grid = div('mini-month-grid')
  let offset = 0
  const draw = (now: Date) => {
    const first = new Date(now.getFullYear(), now.getMonth() + offset, 1)
    const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
    const start = (first.getDay() + 6) % 7
    title.textContent = first.toLocaleString(L('zh-CN', 'en-US'), { year: 'numeric', month: 'long' })
    grid.replaceChildren(
      ...L('一 二 三 四 五 六 日', 'M T W T F S S')
        .split(' ')
        .map((x) => span('weekday', x)),
    )
    for (let i = 1 - start; i <= length; i++) {
      const date = span('', i > 0 ? String(i) : '')
      if (offset === 0 && i === now.getDate()) date.setAttribute('aria-current', 'date')
      grid.append(date)
    }
  }
  const page = (step: number) => {
    offset += step
    draw(new Date())
  }
  const root = div(
    'mini-month',
    div(
      'mini-month-head',
      ib('left', L('上个月', 'Previous month'), () => page(-1), 'tiny', 14),
      title,
      ib('right', L('下个月', 'Next month'), () => page(1), 'tiny', 14),
    ),
    grid,
  )
  watch(root, draw)
  return root
}
// An external page is a reader's decision. Never write this permission into
// the block or store the URL (which can include private query parameters).
function embedPreferenceKey() {
  if (!globalThis.crypto?.subtle) return ''
  const { team, store } = S
  if (!team) return store ? 'bn-local-embeds:' + (store.private ? 'server' : 'browser') : ''
  if (team.public || team.ended || !team.info.user.id) return ''
  const workspace = (globalThis.boundlessPath || '').match(/^\/w\/[\w-]+$/)?.[0] || ''
  return 'bn-embed-pref:' + location.origin + '|' + workspace + '|' + team.info.user.id
}
function readEmbeds(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(items)) return items.slice(-128).filter((s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s))
  } catch { /* Private browsing may disable local storage. */ }
  return []
}

type EmbedView = {
  identity: string
  owns: () => boolean
  show: (prior?: HTMLIFrameElement) => void
  sync: () => void
}
const embeds = new WeakMap<Element, EmbedView>()
let opened = false

export function watchEmbedPreferences(signal: AbortSignal) {
  window.addEventListener('storage', (event) => {
    if (!opened || (event.key !== null && event.key !== embedPreferenceKey())) return
    for (const el of document.querySelectorAll('.widget-embed')) embeds.get(el)?.sync()
  }, { signal })
}

// Detaching an iframe resets its browsing context, including a running timer.
// Move only a matching, already open frame between connected copies of the
// same view. Older browsers can still restore it without a second click.
export function replaceWidgetView(root: HTMLElement, next: HTMLElement) {
  const frames = opened && root.querySelectorAll<HTMLIFrameElement>('.widget-embed > iframe')
  if (!frames || !frames.length) return root.replaceChildren(next)
  const prior = new Map<string, HTMLIFrameElement>()
  for (const frame of frames) {
    const state = embeds.get(frame.parentElement!)
    if (state?.owns()) prior.set(state.identity, frame)
  }
  const previous = Array.from(root.childNodes)
  root.append(next)
  for (const box of next.querySelectorAll('.widget-embed')) {
    const state = embeds.get(box)
    const frame = state && prior.get(state.identity)
    if (state && frame) {
      prior.delete(state.identity)
      state.show(frame)
    }
  }
  for (const node of previous) node.remove()
}

function webEmbed(pageId: string, b: Block) {
  const url = widgetURL(b.url)
  if (!url) return div('widget-invalid', L('无效的外部网页地址', 'Invalid external URL'))
  const host = new URL(url).hostname
  const box = div('widget-embed')
  const key = embedPreferenceKey()
  const owns = sessionOwner()
  const identity = JSON.stringify([key, pageId, b.id, url])
  const active = () => box.isConnected && owns() && (S.pageId === pageId || S.peekId === pageId)
  let token = ''
  let touched = false
  const open = h(
    'a',
    {
      class: 'btn small embed-open',
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      referrerpolicy: 'no-referrer',
      'aria-label': L('新窗口打开', 'Open separately'),
    },
    icon('external', 15),
    span('', L('新窗口打开', 'Open separately')),
  )
  const load = btn('external', L('加载网页', 'Load page'), () => show(), 'btn widget-load')
  const always = btn(null, L('在此设备自动加载', 'Always load on this device'), () => {
    remember(true)
    show()
  }, 'btn small embed-always', L('仅此账号和当前浏览器，此组件换地址后需重新允许', 'Only for this account, browser and widget address'))
  const auto = h('input', { type: 'checkbox' })
  auto.onchange = () => remember(auto.checked)
  const option = h('label', { class: 'embed-auto', 'data-tip': L('仅在此设备自动加载此网页', 'Automatically load this page on this device') },
    auto, L('自动加载', 'Auto-load'))
  const reload = ib('refresh', L('重新加载网页', 'Reload page'), () => show(), 'tiny', 15)
  const close = ib('x', L('关闭网页', 'Close page'), () => {
    if (auto.checked) remember(false)
    reset()
  }, 'tiny')
  function sync() {
    auto.checked = !!token && readEmbeds(key).includes(token)
    close.dataset.tip = auto.checked ? L('关闭网页并取消自动加载', 'Close and turn off auto-load') : L('关闭网页', 'Close page')
    close.setAttribute('aria-label', close.dataset.tip)
  }
  function remember(on: boolean) {
    if (!active() || !key || !token) return
    const saved = readEmbeds(key).filter((id) => id !== token)
    if (on) saved.push(token)
    try {
      if (saved.length) localStorage.setItem(key, JSON.stringify(saved.slice(-128)))
      else localStorage.removeItem(key)
    } catch { /* Read back the actual setting before updating the control. */ }
    sync()
    if (auto.checked !== on) toast(L('浏览器无法保存自动加载设置', 'The browser could not save your auto-load setting'))
  }
  function show(prior?: HTMLIFrameElement) {
    if (!active()) return
    opened = true
    touched = true
    box.replaceChildren(div('embed-bar', span('truncate', host), key ? option : null, reload, open, close))
    const title = b.caption || host
    if (prior && box.moveBefore) {
      try {
        box.moveBefore(prior, null)
        prior.title = title
        return
      } catch { /* Fall through to a fresh frame if preservation isn't available. */ }
    }
    // No same-origin, popups, form submission or parent navigation.
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'")
    frame.setAttribute('credentialless', '')
    frame.referrerPolicy = 'no-referrer'
    frame.title = title
    frame.src = url
    box.append(frame)
  }
  function reset() {
    box.replaceChildren(div('embed-consent', h('strong', '', host), load, key ? always : null, open))
  }
  embeds.set(box, { identity, owns, show, sync })
  reset()
  if (key) {
    always.disabled = auto.disabled = true
    void sha256Hex(new TextEncoder().encode(identity).buffer).then((hash) => {
      if (!active()) return
      token = hash
      always.disabled = auto.disabled = false
      sync()
      if (!touched && auto.checked) show()
    }).catch(() => {
      always.remove()
      option.remove()
    })
  }
  return box
}
export function pageWidget(pageId: string, b: Block, edit?: () => void) {
  const tone = tones.includes(b.tone || '') ? b.tone : 'cream'
  const body = div(
    'widget-body tone-' + tone,
    b.kind === 'clock' ? clock() : b.kind === 'calendar' ? month() : webEmbed(pageId, b),
  )
  if (typeof b.height === 'number' && Number.isFinite(b.height))
    body.style.height = Math.max(120, Math.min(1200, b.height)) + 'px'
  const controls = edit
    ? ib('settings', L('小组件设置', 'Widget settings'), edit, 'widget-edit tiny')
    : null
  return div('page-widget', body, controls, b.caption ? div('media-caption', b.caption) : null)
}
