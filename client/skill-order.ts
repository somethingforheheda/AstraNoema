// Moves are painted immediately. Serialize writes and collapse repeated key
// presses to a single newest order. Only a confirmed order is a rollback point.
export function orderWriter(
  committed: string[],
  save: (ids: string[]) => Promise<void>,
  rollback: (ids: string[], error: unknown) => void,
) {
  let next: string[] | undefined
  let pending: Promise<void> | undefined
  const drain = async () => {
    try {
      while (next) {
        const sent = next
        next = undefined
        try {
          await save(sent)
          committed = sent
        } catch (error) {
          if (!next) rollback(committed, error)
        }
      }
    } finally {
      pending = undefined
    }
  }
  return {
    write(ids: string[]) {
      next = ids
      pending ??= drain()
      return pending
    },
    settled: () => pending,
  }
}

// Measure the in-flight positions before cancelling a previous transition.
// Keeping the same DOM rows also preserves focus for keyboard reordering.
export function animateMove(list: HTMLElement, move: () => void) {
  const nodes = Array.from(list.children).filter((row): row is HTMLElement => row instanceof HTMLElement)
  const top = nodes.map(el => el.getBoundingClientRect().top)
  const active = document.activeElement
  const pane = list.closest('.bl-settings-body, .modal-body')
  const scroll = pane?.scrollTop
  nodes.forEach(node => node.getAnimations?.().forEach(a => a.cancel()))
  move()
  if (active instanceof HTMLElement && list.contains(active)) active.focus({ preventScroll: true })
  if (pane && scroll !== undefined) pane.scrollTop = scroll
  if (document.documentElement.hasAttribute('data-still') || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const offsets = nodes.map((el, i) => top[i] - el.getBoundingClientRect().top)
  nodes.forEach((el, i) => {
    if (Math.abs(offsets[i]) < 0.5) return
    el.animate?.(
      [{ transform: 'translateY(' + offsets[i] + 'px)' }, { transform: 'translateY(0)' }],
      { duration: 210, easing: 'cubic-bezier(.2,.78,.22,1)' },
    )
  })
}
