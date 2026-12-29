export interface ColumnLevel {
  id: string
  side: number
  widths?: number[]
}
type Slot = {
  columns?: string | unknown[][]
  side?: number
  columnCount?: number
  columnRatio?: number
  columnWidths?: number[]
  columnPath?: ColumnLevel[]
}

// Each run retains the original flat block order and stable IDs. Only the
// outer lane uses the legacy columns/side fields. This also preserves old notes.
export const MAX_LANES = 6
export const MAX_LEVELS = 3
const fields = ['columns', 'side', 'columnRatio', 'columnCount', 'columnWidths', 'columnPath'] as const

export function clearSlot(b: Slot) {
  for (const k of fields) delete b[k]
}
export function slotOf<B extends Slot>(b: B): Pick<B, keyof Slot & keyof B> {
  const result: Slot = {}
  if (b.columns) {
    result.columns = b.columns
    result.side = b.side
  }
  if (b.columnRatio != null) result.columnRatio = b.columnRatio
  if (b.columnCount != null) result.columnCount = b.columnCount
  if (b.columnWidths) result.columnWidths = b.columnWidths
  if (b.columnPath) result.columnPath = b.columnPath
  return result as Pick<B, keyof Slot & keyof B>
}
export function inheritSlot(b: Slot, source: Slot) {
  const next = slotOf(source)
  clearSlot(b)
  Object.assign(b, next)
}
export function validWeights(weights: unknown): weights is number[] {
  return (
    Array.isArray(weights) &&
    weights.length >= 2 &&
    weights.length <= MAX_LANES &&
    weights.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 10000) &&
    Math.min(...weights) * 20 >= weights.reduce((sum, value) => sum + value, 0)
  )
}
const sideOf = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < MAX_LANES ? v : 0
export function nestedSlots(b: Slot): ColumnLevel[] {
  const path = b.columnPath
  if (
    !b.columns ||
    !Array.isArray(path) ||
    path.length >= MAX_LEVELS ||
    !path.every(
      (x) =>
        x && typeof x.id === 'string' && x.id.length > 0 && x.id.length <= 120 && x.side === sideOf(x.side),
    )
  )
    return []
  return path
}
export function levelOf(b: Slot, index: number): ColumnLevel | undefined {
  if (!b.columns || typeof b.columns !== 'string') return
  return index === 0
    ? { id: b.columns, side: sideOf(b.side), widths: b.columnWidths }
    : nestedSlots(b)[index - 1]
}
export function sameLane(a: Slot, b: Slot) {
  if ((a.columns || '') !== (b.columns || '')) return false
  if (!a.columns) return true
  if ((a.side || 0) !== (b.side || 0)) return false
  if (!a.columnPath && !b.columnPath) return true
  const x = nestedSlots(a),
    y = nestedSlots(b)
  return x.length === y.length && x.every((s, i) => s.id === y[i].id && s.side === y[i].side)
}
export function removeLevel(b: Slot, depth: number) {
  const nested = nestedSlots(b)
  if (!depth) {
    clearSlot(b)
    if (!nested.length) return
    b.columns = nested[0].id
    b.side = nested[0].side
    if (nested[0].widths) b.columnWidths = nested[0].widths
  }
  const path = nested.filter((_, i) => i !== (depth ? depth - 1 : 0))
  if (path.length) b.columnPath = path
  else delete b.columnPath
}
export function setWeights(b: Slot, depth: number, widths: number[]) {
  if (!depth) {
    delete b.columnRatio
    b.columnWidths = widths
  } else b.columnPath = nestedSlots(b).map((slot, i) => (i === depth - 1 ? { ...slot, widths } : slot))
}
function compact(items: Slot[], depth: number) {
  if (depth >= MAX_LEVELS) return
  const groups = new Map<string, Slot[]>()
  for (const b of items) {
    const slot = levelOf(b, depth)
    if (!slot) continue
    let group = groups.get(slot.id)
    if (!group) {
      group = []
      groups.set(slot.id, group)
    }
    group.push(b)
  }
  for (const group of groups.values()) {
    const sides = [...new Set(group.map((b) => levelOf(b, depth)!.side))].sort((a, b) => a - b)
    if (sides.length < 2) {
      for (const b of group) removeLevel(b, depth)
      compact(group, depth)
      continue
    }
    const weights = group.map((b) => levelOf(b, depth)?.widths).find(validWeights)
    if (sides.some((s, i) => s !== i) || (weights && weights.length !== sides.length)) {
      const next = weights ? sides.map((s) => weights[s] ?? 1) : undefined
      for (const b of group) {
        const side = sides.indexOf(levelOf(b, depth)!.side)
        if (!depth) b.side = side
        else b.columnPath = nestedSlots(b).map((slot, i) => (i === depth - 1 ? { ...slot, side } : slot))
        if (next) setWeights(b, depth, validWeights(next) ? next : sides.map(() => 1))
      }
    }
    compact(group, depth + 1)
  }
}
export function normalizeLanes(blocks: Slot[]) {
  compact(blocks, 0)
}

// Partitions for rendering, export and the in-app AI before/after preview.
export type LaneGroup<B> = { items: B[]; lanes: B[][]; weights: number[]; depth: number }
export function partition<B extends Slot & { id: string }>(
  items: B[],
  depth: number,
  single: (b: B) => void,
  group: (g: LaneGroup<B>) => void,
) {
  for (let i = 0; i < items.length;) {
    const b = items[i],
      slot = levelOf(b, depth)
    if (!slot) {
      single(b)
      i++
      continue
    }
    const start = i,
      lanes: B[][] = [[], []]
    let weights: number[] | undefined, ratio: number | undefined
    while (i < items.length) {
      const row = items[i],
        pos = levelOf(row, depth)
      if (!pos || pos.id !== slot.id) break
      if (!weights && validWeights(pos.widths)) weights = pos.widths
      if (!depth && ratio == null && typeof row.columnRatio === 'number' && Number.isFinite(row.columnRatio))
        ratio = Math.max(20, Math.min(80, row.columnRatio))
      while (lanes.length <= pos.side) lanes.push([])
      lanes[pos.side].push(row)
      i++
    }
    if (!weights || weights.length !== lanes.length)
      weights = lanes.length === 2 && ratio != null ? [ratio, 100 - ratio] : lanes.map(() => 1)
    group({ items: items.slice(start, i), lanes, weights, depth })
  }
}
export const tracks = (weights: number[]) => weights.map((n) => 'minmax(0,' + n + 'fr)').join(' ')

// Work in basis points. The other tracks do not move, even on repeated drags.
export function resizePair(weights: number[], at: number, delta: number) {
  const sum = weights.reduce((a, b) => a + b, 0)
  const next = weights.map((n) => Math.round((10000 * n) / sum))
  // Assign any rounding error to the widest lane so two 5% neighbours stay valid.
  next[next.indexOf(Math.max(...next))] += 10000 - next.reduce((a, b) => a + b, 0)
  const total = next[at] + next[at + 1]
  const min = 500
  next[at] = Math.max(min, Math.min(total - min, next[at] + Math.round(delta * 10000)))
  next[at + 1] = total - next[at]
  return next
}

export function validCardRatio(value: unknown): value is string {
  if (value === 'auto' || value === 'original') return true
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,3}:[1-9][0-9]{0,3}$/.test(value)) return false
  const [w, h] = value.split(':').map(Number)
  return h <= 4 * w && w <= 5 * h
}
