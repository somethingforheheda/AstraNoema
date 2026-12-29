import type { Block } from './types.js'
import { L, h, div, span, btn, ib, input, select, modal, modalHead, closeModal, toast, label } from './ui.js'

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
    if (height.value && !height.checkValidity()) {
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
                  '读者点击后才会连接该网站。部分网站限制嵌入。',
                  'Loads only on a reader’s click. Some sites restrict embedding.',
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
function webEmbed(b: Block) {
  const url = widgetURL(b.url)
  if (!url) return div('widget-invalid', L('无效的外部网页地址', 'Invalid external URL'))
  const host = new URL(url).hostname
  const box = div('widget-embed')
  const open = h(
    'a',
    {
      class: 'btn small',
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      referrerpolicy: 'no-referrer',
    },
    L('新窗口打开', 'Open separately'),
  )
  const load = btn(
    'external',
    L('加载网页', 'Load page'),
    () => {
      // No same-origin, popups, form submission or parent navigation.
      const frame = document.createElement('iframe')
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.setAttribute(
        'allow',
        "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'",
      )
      frame.setAttribute('credentialless', '')
      frame.referrerPolicy = 'no-referrer'
      frame.title = b.caption || host
      frame.src = url
      box.replaceChildren(
        div('embed-bar', span('truncate', host), open, ib('x', L('关闭网页', 'Close page'), reset, 'tiny')),
        frame,
      )
    },
    'btn widget-load',
  )
  function reset() {
    box.replaceChildren(div('embed-consent', h('strong', '', host), load, open))
  }
  reset()
  return box
}
export function pageWidget(b: Block, edit?: () => void) {
  const tone = tones.includes(b.tone || '') ? b.tone : 'cream'
  const body = div(
    'widget-body tone-' + tone,
    b.kind === 'clock' ? clock() : b.kind === 'calendar' ? month() : webEmbed(b),
  )
  if (typeof b.height === 'number' && Number.isFinite(b.height))
    body.style.height = Math.max(120, Math.min(1200, b.height)) + 'px'
  const controls = edit
    ? ib('settings', L('小组件设置', 'Widget settings'), edit, 'widget-edit tiny')
    : null
  return div('page-widget', body, controls, b.caption ? div('media-caption', b.caption) : null)
}
