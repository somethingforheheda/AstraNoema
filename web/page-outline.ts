import type { Page } from './types.js'
import { L } from './ui.js'
import { plain } from './rich.js'

type Heading = { id: string; level: number; title: string; node?: HTMLElement }
type Position = { index: number; y: number }

// Position is independent of reading order: two columns can start on the same line.
export function sectionAt(positions: Position[], y: number) {
  let lo = 0, hi = positions.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (positions[mid].y <= y) lo = mid + 1
    else hi = mid
  }
  let i = Math.max(0, lo - 1)
  while (i && positions[i].y - positions[i - 1].y < 2) i--
  return positions[i]?.index ?? 0
}

// The inline table and floating rail share one list, including headings under
// closed toggles. Only the floating rail lives outside the article.
export function mountOutline(scroll: HTMLElement, page: Page, jump: (id: string) => void) {
  const content = scroll.firstElementChild
  if (!(content instanceof HTMLElement) || content.dataset.doc !== page.id || page.database) return
  const article = content
  const floating = !scroll.classList.contains('peek-scroll') || !!page.showcase
  const contents = article.querySelectorAll<HTMLElement>('.b-toc > .toc')
  if ((!floating && !contents.length) || !page.blocks.some(b => /^h[123]$/.test(b.type))) return
  const nav = document.createElement('nav')
  const rail = document.createElement('button')
  const list = document.createElement('div')
  const label = L('页面目录', 'Page outline')
  nav.className = page.showcase ? 'page-outline template-outline' : 'page-outline'
  nav.setAttribute('aria-label', label)
  rail.type = 'button'
  rail.className = 'outline-rail'
  rail.setAttribute('aria-label', label)
  list.id = scroll.classList.contains('peek-scroll') ? 'peek-outline-list' : 'page-outline-list'
  rail.setAttribute('aria-controls', list.id)
  rail.setAttribute('aria-expanded', 'false')
  list.className = 'outline-list'
  list.hidden = true
  nav.append(rail, list)
  const lifetime = new AbortController()
  const { signal } = lifetime
  let headings: Heading[] = [], positions: Position[] = []
  let selected = -1, frame = 0, timer = 0, measure = true
  let pinned = false, requested = -1
  let titleOffset = 0
  const marks: HTMLElement[] = []
  let rows: HTMLButtonElement[] = []
  let lastStart = -1
  const refreshRail = () => {
    const start = Math.max(0, Math.min(selected - (marks.length >> 1), headings.length - marks.length))
    for (let i = 0; i < marks.length; ++i) {
      if (start !== lastStart) marks[i].dataset.level = String(headings[start + i].level)
      marks[i].classList.toggle('current', start + i === selected)
    }
    lastStart = start
  }
  function select(index: number) {
    if (index === selected) return
    rows[selected]?.removeAttribute('aria-current')
    selected = index
    rows[index]?.setAttribute('aria-current', 'location')
    refreshRail()
  }
  function update() {
    frame = 0
    if (!nav.isConnected) return
    if (measure) {
      const origin = scroll.getBoundingClientRect().top - scroll.scrollTop
      if (page.showcase && page.cover) {
        const title = article.querySelector('.page-title')
        titleOffset = title ? title.getBoundingClientRect().top - origin + scroll.offsetTop + 8 : 0
      }
      positions = []
      headings.forEach(({ node }, index) => {
        if (node?.isConnected) positions.push({ index, y: node.getBoundingClientRect().top - origin })
      })
      positions.sort((a, b) => a.y - b.y || a.index - b.index)
      measure = false
    }
    // Start beside the title. The rail should not sit on a full-bleed cover.
    if (titleOffset) {
      const offset = Math.round(Math.max(0, titleOffset - scroll.scrollTop))
      nav.style.top = offset ? 'max(clamp(68px,19%,210px),min(48%, ' + offset + 'px))' : ''
    }
    const end = scroll.scrollHeight - scroll.clientHeight
    // A jump to the right column or a short final section can share its
    // scroll offset with another heading. Prefer the explicit destination.
    if (requested >= 0) {
      const target = positions.find(p => p.index === requested)
      if (target && Math.abs(Math.max(0, Math.min(end, target.y - 26)) - scroll.scrollTop) < 3)
        return select(requested)
    }
    const bottom = end > 1 && scroll.scrollTop >= end - 1
    select(bottom && positions.length ? positions[positions.length - 1].index :
      sectionAt(positions, scroll.scrollTop + Math.min(165, scroll.clientHeight * .24)))
  }
  const schedule = () => {
    if (!frame && nav.isConnected) frame = requestAnimationFrame(update)
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    measure = true
    schedule()
  }) : undefined
  function hide() {
    clearTimeout(timer)
    pinned = false
    rail.setAttribute('aria-expanded', 'false')
    list.hidden = true
    nav.classList.remove('open')
  }
  function show() {
    clearTimeout(timer)
    if (!list.hidden) return
    if (!rows.length) {
      const min = headings.reduce((v, h) => Math.min(v, h.level), 3)
      rows = headings.map(h => {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'outline-row'
        row.dataset.heading = h.id
        row.textContent = row.title = h.title
        row.style.paddingInlineStart = 5 + (h.level - min) * 13 + 'px'
        row.onclick = () => {
          if (!article.isConnected) return
          hide()
          jump(h.id)
        }
        return row
      })
      list.replaceChildren(...rows)
    }
    rows[selected]?.setAttribute('aria-current', 'location')
    nav.classList.add('open')
    rail.setAttribute('aria-expanded', 'true')
    list.hidden = false
    const row = rows[selected]
    if (row) list.scrollTop = row.offsetTop - list.clientHeight / 2
  }
  function collect() {
    const all = page.blocks.filter(b => /^h[123]$/.test(b.type))
    if (!all.length) return
    const nodes = new Map<string, HTMLElement>()
    for (const node of article.querySelectorAll<HTMLElement>('.block:is(.b-h1,.b-h2,.b-h3)[data-bid]'))
      nodes.set(node.dataset.bid!, node)
    const next: Heading[] = []
    for (const b of all) {
      const node = nodes.get(b.id)
      const title = (node?.querySelector('.rich')?.textContent ?? plain(b.html)).trim()
      if (title) next.push({ id: b.id, level: Number(b.type[1]), title, node })
    }
    for (const toc of contents) {
      const focused = toc.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.tocBid : undefined
      const links = next.map(h => {
        const link = document.createElement('button')
        link.type = 'button'
        link.className = 'toc-row'
        link.dataset.tocBid = h.id
        link.style.paddingLeft = 12 * (h.level - 1) + 'px'
        link.textContent = h.title
        link.onclick = () => { if (article.isConnected) jump(h.id) }
        return link
      })
      if (links.length) toc.replaceChildren(...links)
      else {
        const hint = document.createElement('span')
        hint.className = 'muted'
        hint.textContent = L('页面标题会自动显示在这里', 'Headings will appear here')
        toc.replaceChildren(hint)
      }
      if (focused) links.find(link => link.dataset.tocBid === focused)?.focus({preventScroll:true})
    }
    if (!floating) return
    const open = !list.hidden, wasPinned = pinned, top = list.scrollTop
    const current = headings[selected]?.id, focus = rows.find(row => row === document.activeElement)?.dataset.heading
    hide()
    rows = []
    list.replaceChildren()
    headings = next
    if (next.length < 2) {
      observer?.disconnect()
      nav.remove()
      return
    }
    if (!nav.isConnected) {
      scroll.after(nav)
      observer?.observe(scroll)
      observer?.observe(article)
    }
    marks.length = 0
    for (let i = 0; i < Math.min(24, next.length); i++) marks.push(document.createElement('i'))
    rail.replaceChildren(...marks)
    requested = lastStart = selected = -1
    select(Math.max(0, next.findIndex(h => h.id === current)))
    if (open) {
      pinned = wasPinned
      show()
      list.scrollTop = top
      if (focus) (rows.find(row => row.dataset.heading === focus) ?? rows[selected])?.focus({preventScroll:true})
    }
    measure = true
    schedule()
  }

  // Listen to heading edits only. A normal keystroke must not scan a long document.
  const edited = (e: Event) => {
    if (e.target instanceof Element && e.target.closest('.b-h1,.b-h2,.b-h3')) collect()
  }
  scroll.addEventListener('ink:outline-sync', collect, {signal})
  scroll.addEventListener('input', edited, {signal})
  scroll.addEventListener('compositionend', edited, {signal})
  scroll.addEventListener('ink:outline-jump', e => {
    requested = headings.findIndex(h => h.id === (e as CustomEvent<string>).detail)
    if (requested >= 0) select(requested)
    measure = true
    schedule()
  }, {signal})
  scroll.addEventListener('scroll', schedule, {passive:true, signal})
  nav.onpointerenter = e => {
    clearTimeout(timer)
    if (e.pointerType === 'mouse' && list.hidden) timer = window.setTimeout(show, 120)
  }
  nav.onpointerdown = () => { clearTimeout(timer) }
  nav.onpointerleave = () => {
    clearTimeout(timer)
    if (!pinned && !nav.contains(document.activeElement)) timer = window.setTimeout(hide, 140)
  }
  rail.onclick = () => {
    if (pinned) return hide()
    pinned = true
    show()
    rows[selected]?.focus({preventScroll:true})
  }
  nav.addEventListener('focusout', e => {
    if (!nav.contains(e.relatedTarget as Node | null)) hide()
  })
  nav.onkeydown = e => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      hide()
      rail.focus({preventScroll:true})
      return
    }
    if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    pinned = true
    show()
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
      i < 0 ? selected : i + (e.key === 'ArrowUp' ? -1 : 1)
    rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus()
  }
  document.addEventListener('pointerdown', e => {
    if (!list.hidden && !nav.contains(e.target as Node)) hide()
  }, {capture:true,signal})
  collect()
  return () => {
    lifetime.abort()
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    observer?.disconnect()
    nav.remove()
  }
}
