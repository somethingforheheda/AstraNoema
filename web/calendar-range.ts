import { dayKey, dayRange, plusDays } from './model.js'

export type Span = { start: string; end: string }
export type DisplaySpan = Span & { invalidEnd?: boolean }
export type Edge = 'left' | 'right'
export type Segment = { first: number; last: number; week: number; head: boolean; tail: boolean }
export const laneCount = 4
const day = (stamp: string) => stamp.slice(0, 10)

export function calendarDay(stamp: string) {
  const key = day(stamp)
  return key && dayKey(key) === key ? key : ''
}

// Some CSV and Markdown imports separate the day and time with a space.
// Preserve the source spelling on drag; only normalize for comparisons/UI.
export function clockPart(stamp: string) {
  return stamp.length <= 10 ? '' : stamp.slice(10).replace(/^ /, 'T').replace(/^T(\d):/, 'T0$1:')
}

function crossesMidnight(start: string, end: string) {
  if (start.length <= 10 || end.length <= 10) return false
  const clock = (stamp: string) => {
    const suffix = clockPart(stamp)
    return Date.parse('2000-01-02' + suffix + (/(?:Z|[+-]\d\d:?\d\d)$/i.test(suffix) ? '' : 'Z'))
  }
  return clock(start) > clock(end)
}

export function reversedRange(start: string, end: string) {
  return day(start) === day(end) ? crossesMidnight(start, end) : day(start) > day(end)
}

export function readSpan(value: unknown): DisplaySpan | undefined {
  const [start, until] = dayRange(value)
  const end = until || start
  if (!calendarDay(start)) return
  // Legacy imports may have an impossible or reversed end. Keep an entry
  // at its valid start so it can be opened and corrected, without writing it.
  if (until && (!calendarDay(end) || reversedRange(start, end))) {
    return { start, end: start, invalidEnd: true }
  }
  return { start, end }
}

export function spanValue({ start, end }: Span) {
  if (start === end) return start
  if (day(start) === day(end)) {
    if (start.length === 10) return end
    if (end.length === 10) return start
  }
  return { start, end }
}

// Keep wall-clock times and offsets attached to their own endpoints. Only
// the date labels move, even on a daylight-saving transition.
export function resizeSpan(span: Span, edge: Edge, target: string): Span {
  const { start, end } = span
  const left = day(start), right = day(end)
  const overnight = crossesMidnight(start, end)
  if (edge === 'left') {
    const limit = overnight ? plusDays(-1, right) : right
    return { start: (target > limit ? limit : target) + start.slice(10), end }
  }
  const limit = overnight ? plusDays(1, left) : left
  return { start, end: (target < limit ? limit : target) + end.slice(10) }
}

export function moveSpan(span: Span, grabbed: string, target: string): Span {
  const offset = (Date.parse(target) - Date.parse(grabbed)) / 86400000
  const start = plusDays(offset, day(span.start)), end = plusDays(offset, day(span.end))
  if (!start || !end) return span
  return { start: start + span.start.slice(10), end: end + span.end.slice(10) }
}

export function monthWindow(keys: string[]) {
  const index = new Map(keys.map((key, i) => [key, i]))
  const last = keys.length - 1
  // Inclusive day numbers. Off-screen and continuation ends cannot be resized
  // from the artificial cut at a week/month boundary.
  return function segments(span: Span): Segment[] {
    const a = day(span.start), b = day(span.end)
    if (b < keys[0] || a > keys[last]) return []
    const from = index.get(a) ?? 0, until = index.get(b) ?? last
    const parts: Segment[] = []
    for (let first = from; first <= until;) {
      const week = Math.floor(first / 7)
      const end = Math.min(until, week * 7 + 6)
      parts.push({ first, last: end, week, head: a === keys[first], tail: b === keys[end] })
      first = end + 1
    }
    return parts
  }
}

// One bit per weekday. A card needs a free lane for its entire visible
// segment. Never show half a record because only one day was crowded.
export function reserveLane(occupied: number[], segment: Segment) {
  const mask = ((1 << (segment.last - segment.first + 1)) - 1) << (segment.first % 7)
  for (let lane = 0; lane < laneCount; lane++) {
    if (!(occupied[lane] & mask)) {
      occupied[lane] = (occupied[lane] || 0) | mask
      return lane
    }
  }
  return -1
}
