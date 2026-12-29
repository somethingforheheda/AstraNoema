import { S } from './state.js'
import { changePageAppearance } from './blocks.js'
import { $$, btn, dismiss, div, L, span, stop } from './ui.js'
import { pageFont, pageFonts } from './page-fonts.js'
import type { PageFont } from './page-fonts.js'
import type { Page } from './types.js'

export function pageFontPicker(page: Page) {
  const selected = pageFont(page.font)
  const row = div('font-row')
  const name = L('字体', 'Font')
  row.setAttribute('role', 'group')
  row.setAttribute('aria-label', name)
  row.dataset.search = name + ' ' + pageFonts.flat().join(' ')
  let timer: ReturnType<typeof setTimeout> | undefined
  let preview: HTMLElement | undefined
  const current = () => S.doc?.pages[page.id] === page && !page.locked && !page.database &&
    (!S.team || (!S.team.ended && S.team.canEdit(page))) && (page.id === S.pageId || page.id === S.peekId)
  function cancel() {
    clearTimeout(timer)
    preview?.style.removeProperty('--preview-font')
    preview = undefined
  }
  function show(id: PageFont, button: HTMLElement) {
    cancel()
    if (id === selected) return
    // Passing over a tile on the way to a different command must not request a full webfont.
    timer = setTimeout(() => {
      if (!current() || !button.closest('#pop') || !button.matches(':hover,:focus-visible')) return
      const scope = page.id === S.peekId ? '#peek .peek-overlay:not(.leaving)' : '#scroll'
      preview = $$<HTMLElement>(scope + ' .doc[data-doc]').find(el => el.dataset.doc === page.id)
      preview?.style.setProperty('--preview-font', 'var(--face-' + id + ')')
    }, 160)
  }
  const controls = pageFonts.map(([id, zh, en], i) => {
    const sample = span('font-preview', '永 Ag')
    sample.setAttribute('aria-hidden', 'true')
    const button = btn(null, [sample, span('font-name', L(zh, en))], () => {
      cancel()
      const valid = current() && row.isConnected
      dismiss('select')
      if (valid && current() && pageFont(page.font) !== id)
        changePageAppearance(page, () => { page.font = id })
    }, 'font-btn font-' + id + (selected === id ? ' selected' : ''))
    button.setAttribute('aria-pressed', String(selected === id))
    button.setAttribute('aria-label', L(zh, en))
    button.onpointerenter = e => { if (e.pointerType === 'mouse') show(id, button) }
    button.onpointerleave = button.onpointercancel = button.onblur = cancel
    button.onfocus = () => { if (button.matches(':focus-visible')) show(id, button) }
    button.onkeydown = e => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key]
      if (!step || e.altKey || e.ctrlKey || e.metaKey) return
      stop(e)
      controls[(i + step + controls.length) % controls.length].focus()
    }
    return button
  })
  row.append(...controls)
  return { row, cancel }
}
