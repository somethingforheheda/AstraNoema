// Auto-generated from web/calendar-range.ts by ops/web-build.ts. Do not edit directly.
import {dayKey, dayRange, plusDays} from './model.js'
const laneCount = 4;
const day = (stamp) => stamp.slice(0, 10);
function calendarDay(stamp) {
  const key = day(stamp);
  return key && dayKey(key) === key ? key : "";
}
function clockPart(stamp) {
  return stamp.length <= 10 ? "" : stamp.slice(10).replace(/^ /, "T").replace(/^T(\d):/, "T0$1:");
}
function crossesMidnight(start, end) {
  if (start.length <= 10 || end.length <= 10) return false;
  const clock = (stamp) => {
    const suffix = clockPart(stamp);
    return Date.parse("2000-01-02" + suffix + (/(?:Z|[+-]\d\d:?\d\d)$/i.test(suffix) ? "" : "Z"));
  };
  return clock(start) > clock(end);
}
function reversedRange(start, end) {
  return day(start) === day(end) ? crossesMidnight(start, end) : day(start) > day(end);
}
function readSpan(value) {
  const [start, until] = dayRange(value);
  const end = until || start;
  if (!calendarDay(start)) return;
  if (until && (!calendarDay(end) || reversedRange(start, end))) {
    return { start, end: start, invalidEnd: true };
  }
  return { start, end };
}
function spanValue({ start, end }) {
  if (start === end) return start;
  if (day(start) === day(end)) {
    if (start.length === 10) return end;
    if (end.length === 10) return start;
  }
  return { start, end };
}
function resizeSpan(span, edge, target) {
  const { start, end } = span;
  const left = day(start), right = day(end);
  const overnight = crossesMidnight(start, end);
  if (edge === "left") {
    const limit2 = overnight ? plusDays(-1, right) : right;
    return { start: (target > limit2 ? limit2 : target) + start.slice(10), end };
  }
  const limit = overnight ? plusDays(1, left) : left;
  return { start, end: (target < limit ? limit : target) + end.slice(10) };
}
function moveSpan(span, grabbed, target) {
  const offset = (Date.parse(target) - Date.parse(grabbed)) / 864e5;
  const start = plusDays(offset, day(span.start)), end = plusDays(offset, day(span.end));
  if (!start || !end) return span;
  return { start: start + span.start.slice(10), end: end + span.end.slice(10) };
}
function monthWindow(keys) {
  const index = new Map(keys.map((key, i) => [key, i]));
  const last = keys.length - 1;
  return function segments(span) {
    const a = day(span.start), b = day(span.end);
    if (b < keys[0] || a > keys[last]) return [];
    const from = index.get(a) ?? 0, until = index.get(b) ?? last;
    const parts = [];
    for (let first = from; first <= until; ) {
      const week = Math.floor(first / 7);
      const end = Math.min(until, week * 7 + 6);
      parts.push({ first, last: end, week, head: a === keys[first], tail: b === keys[end] });
      first = end + 1;
    }
    return parts;
  };
}
function reserveLane(occupied, segment) {
  const mask = (1 << segment.last - segment.first + 1) - 1 << segment.first % 7;
  for (let lane = 0; lane < laneCount; lane++) {
    if (!(occupied[lane] & mask)) {
      occupied[lane] = (occupied[lane] || 0) | mask;
      return lane;
    }
  }
  return -1;
}
export {calendarDay, clockPart, laneCount, monthWindow, moveSpan, readSpan, reserveLane, resizeSpan, reversedRange, spanValue}
