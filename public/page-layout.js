// Auto-generated from web/page-layout.ts by ops/web-build.ts. Do not edit directly.
const MAX_LANES = 6;
const MAX_LEVELS = 3;
const fields = ["columns", "side", "columnRatio", "columnCount", "columnWidths", "columnPath"];
function clearSlot(b) {
  for (const k of fields) delete b[k];
}
function slotOf(b) {
  const result = {};
  if (b.columns) {
    result.columns = b.columns;
    result.side = b.side;
  }
  if (b.columnRatio != null) result.columnRatio = b.columnRatio;
  if (b.columnCount != null) result.columnCount = b.columnCount;
  if (b.columnWidths) result.columnWidths = b.columnWidths;
  if (b.columnPath) result.columnPath = b.columnPath;
  return result;
}
function inheritSlot(b, source) {
  const next = slotOf(source);
  clearSlot(b);
  Object.assign(b, next);
}
function validWeights(weights) {
  return Array.isArray(weights) && weights.length >= 2 && weights.length <= MAX_LANES && weights.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 1e4) && Math.min(...weights) * 20 >= weights.reduce((sum, value) => sum + value, 0);
}
const sideOf = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < MAX_LANES ? v : 0;
function nestedSlots(b) {
  const path = b.columnPath;
  if (!b.columns || !Array.isArray(path) || path.length >= MAX_LEVELS || !path.every(
    (x) => x && typeof x.id === "string" && x.id.length > 0 && x.id.length <= 120 && x.side === sideOf(x.side)
  ))
    return [];
  return path;
}
function levelOf(b, index) {
  if (!b.columns || typeof b.columns !== "string") return;
  return index === 0 ? { id: b.columns, side: sideOf(b.side), widths: b.columnWidths } : nestedSlots(b)[index - 1];
}
function sameLane(a, b) {
  if ((a.columns || "") !== (b.columns || "")) return false;
  if (!a.columns) return true;
  if ((a.side || 0) !== (b.side || 0)) return false;
  if (!a.columnPath && !b.columnPath) return true;
  const x = nestedSlots(a), y = nestedSlots(b);
  return x.length === y.length && x.every((s, i) => s.id === y[i].id && s.side === y[i].side);
}
function removeLevel(b, depth) {
  const nested = nestedSlots(b);
  if (!depth) {
    clearSlot(b);
    if (!nested.length) return;
    b.columns = nested[0].id;
    b.side = nested[0].side;
    if (nested[0].widths) b.columnWidths = nested[0].widths;
  }
  const path = nested.filter((_, i) => i !== (depth ? depth - 1 : 0));
  if (path.length) b.columnPath = path;
  else delete b.columnPath;
}
function setWeights(b, depth, widths) {
  if (!depth) {
    delete b.columnRatio;
    b.columnWidths = widths;
  } else b.columnPath = nestedSlots(b).map((slot, i) => i === depth - 1 ? { ...slot, widths } : slot);
}
function compact(items, depth) {
  if (depth >= MAX_LEVELS) return;
  const groups = /* @__PURE__ */ new Map();
  for (const b of items) {
    const slot = levelOf(b, depth);
    if (!slot) continue;
    let group = groups.get(slot.id);
    if (!group) {
      group = [];
      groups.set(slot.id, group);
    }
    group.push(b);
  }
  for (const group of groups.values()) {
    const sides = [...new Set(group.map((b) => levelOf(b, depth).side))].sort((a, b) => a - b);
    if (sides.length < 2) {
      for (const b of group) removeLevel(b, depth);
      compact(group, depth);
      continue;
    }
    const weights = group.map((b) => levelOf(b, depth)?.widths).find(validWeights);
    if (sides.some((s, i) => s !== i) || weights && weights.length !== sides.length) {
      const next = weights ? sides.map((s) => weights[s] ?? 1) : void 0;
      for (const b of group) {
        const side = sides.indexOf(levelOf(b, depth).side);
        if (!depth) b.side = side;
        else b.columnPath = nestedSlots(b).map((slot, i) => i === depth - 1 ? { ...slot, side } : slot);
        if (next) setWeights(b, depth, validWeights(next) ? next : sides.map(() => 1));
      }
    }
    compact(group, depth + 1);
  }
}
function normalizeLanes(blocks) {
  compact(blocks, 0);
}
function partition(items, depth, single, group) {
  for (let i = 0; i < items.length; ) {
    const b = items[i], slot = levelOf(b, depth);
    if (!slot) {
      single(b);
      i++;
      continue;
    }
    const start = i, lanes = [[], []];
    let weights, ratio;
    while (i < items.length) {
      const row = items[i], pos = levelOf(row, depth);
      if (!pos || pos.id !== slot.id) break;
      if (!weights && validWeights(pos.widths)) weights = pos.widths;
      if (!depth && ratio == null && typeof row.columnRatio === "number" && Number.isFinite(row.columnRatio))
        ratio = Math.max(20, Math.min(80, row.columnRatio));
      while (lanes.length <= pos.side) lanes.push([]);
      lanes[pos.side].push(row);
      i++;
    }
    if (!weights || weights.length !== lanes.length)
      weights = lanes.length === 2 && ratio != null ? [ratio, 100 - ratio] : lanes.map(() => 1);
    group({ items: items.slice(start, i), lanes, weights, depth });
  }
}
const tracks = (weights) => weights.map((n) => "minmax(0," + n + "fr)").join(" ");
function resizePair(weights, at, delta) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const next = weights.map((n) => Math.round(1e4 * n / sum));
  next[next.indexOf(Math.max(...next))] += 1e4 - next.reduce((a, b) => a + b, 0);
  const total = next[at] + next[at + 1];
  const min = 500;
  next[at] = Math.max(min, Math.min(total - min, next[at] + Math.round(delta * 1e4)));
  next[at + 1] = total - next[at];
  return next;
}
function validCardRatio(value) {
  if (value === "auto" || value === "original") return true;
  if (typeof value !== "string" || !/^[1-9][0-9]{0,3}:[1-9][0-9]{0,3}$/.test(value)) return false;
  const [w, h] = value.split(":").map(Number);
  return h <= 4 * w && w <= 5 * h;
}
export {MAX_LANES, MAX_LEVELS, clearSlot, inheritSlot, levelOf, nestedSlots, normalizeLanes, partition, removeLevel, resizePair, sameLane, setWeights, slotOf, tracks, validCardRatio, validWeights}
