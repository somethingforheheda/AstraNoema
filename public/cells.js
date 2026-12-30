// Auto-generated from web/cells.ts by ops/web-build.ts. Do not edit directly.
const cellKey = (y, x) => y + ":" + x;
const rectangle = (y, x, endY = y, endX = x) => ({
  top: Math.min(y, endY),
  left: Math.min(x, endX),
  bottom: Math.max(y, endY),
  right: Math.max(x, endX)
});
const multipleCells = (r) => r.top !== r.bottom || r.left !== r.right;
const intersects = (a, b) => a.top <= b.bottom && a.bottom >= b.top && a.left <= b.right && a.right >= b.left;
function eachCell(r, fn) {
  for (let y = r.top; y <= r.bottom; y++) for (let x = r.left; x <= r.right; x++) fn(y, x);
}
const integerRange = (r) => [r.top, r.left, r.bottom, r.right].every(Number.isSafeInteger);
function spanIndex(b) {
  const map = /* @__PURE__ */ new Map();
  for (const region of b.merges || []) {
    if (!integerRange(region)) throw Error("\u65E0\u6548\u7684\u5408\u5E76\u533A\u57DF");
    const { top, left, bottom, right } = region;
    if (top < 0 || left < 0 || bottom < top || right < left || bottom >= b.cells.length || right >= b.cells[0].length || !multipleCells(region)) throw Error("\u65E0\u6548\u7684\u5408\u5E76\u533A\u57DF");
    eachCell(region, (y, x) => {
      const k = cellKey(y, x);
      if (map.has(k)) throw Error("\u5408\u5E76\u533A\u57DF\u91CD\u53E0");
      map.set(k, region);
    });
  }
  return map;
}
function includeSpans(b, box) {
  let r = box;
  let changed = true;
  while (changed) {
    changed = false;
    for (const span of b.merges || []) {
      if (!intersects(r, span)) continue;
      if (span.top < r.top || span.bottom > r.bottom || span.left < r.left || span.right > r.right) {
        r = {
          top: Math.min(r.top, span.top),
          left: Math.min(r.left, span.left),
          bottom: Math.max(r.bottom, span.bottom),
          right: Math.max(r.right, span.right)
        };
        changed = true;
      }
    }
  }
  return r;
}
function unmergeCells(b, box) {
  if (b.merges) b.merges = b.merges.filter((r) => !intersects(r, box));
}
function mergeCells(b, box) {
  const r = includeSpans(b, box);
  if (!multipleCells(r)) return;
  unmergeCells(b, r);
  eachCell(r, (y, x) => {
    if (y !== r.top || x !== r.left) b.cells[y][x] = "";
  });
  (b.merges ??= []).push(r);
}
function colorCells(b, box, color, bg = false) {
  if (!color && !b.cellColors) return;
  const colors = b.cellColors ??= {};
  eachCell(box, (y, x) => {
    const key = cellKey(y, x);
    if (!color) delete colors[key];
    else (colors[key] ??= {})[bg ? "bg" : "fg"] = color;
  });
}
const axisLength = (b, axis) => axis === "row" ? b.cells.length : b.cells[0].length;
function axisPlan(b, axis) {
  const row = axis === "row", ends = Array.from({ length: axisLength(b, axis) }, (_, i) => i);
  for (const span of b.merges || []) {
    const start2 = row ? span.top : span.left;
    ends[start2] = Math.max(ends[start2], row ? span.bottom : span.right);
  }
  const plan = [];
  let start = 0, end = 0;
  for (let i = 0; i < ends.length; i++) {
    end = Math.max(end, ends[i]);
    if (i === end) {
      plan.push({ start, end });
      start = i + 1;
    }
  }
  return plan;
}
function moveAxisBand(b, axis, fromStart, fromEnd, destStart) {
  if (axis !== "row" && axis !== "col" || ![fromStart, fromEnd, destStart].every(Number.isSafeInteger)) return false;
  const length = axisLength(b, axis), count = fromEnd - fromStart + 1;
  if (fromStart < 0 || count < 1 || fromEnd >= length || destStart < 0 || destStart > length - count || destStart === fromStart) return false;
  const plan = axisPlan(b, axis);
  const boundary = (i) => i === length || plan.some((group) => group.start === i);
  const before = destStart > fromStart ? destStart + count : destStart;
  if (!boundary(fromStart) || !boundary(fromEnd + 1) || !boundary(before)) return false;
  editAxis(b, axis, "move", destStart, fromStart, count);
  return true;
}
function transformAxis(b, axis, action, index, from = -1) {
  editAxis(b, axis, action, index, from, 1);
}
function editAxis(b, axis, action, index, from, count) {
  const row = axis === "row", lo = row ? "top" : "left", hi = row ? "bottom" : "right";
  const n = b.cells[0].length, length = axisLength(b, axis);
  let indices = Array.from({ length }, (_, i) => i);
  const duplicate = action === "insert" && from >= 0;
  if (action === "insert") indices.splice(index, 0, -1);
  else if (action === "delete") {
    if (length <= 1) throw Error("\u8868\u683C\u81F3\u5C11\u4FDD\u7559\u4E00\u4E2A\u5355\u5143\u683C");
    indices.splice(index, 1);
  } else if (action === "move") {
    const moved = indices.splice(from, count);
    indices = indices.slice(0, index).concat(moved, indices.slice(index));
  } else throw Error("\u672A\u77E5\u8868\u683C\u64CD\u4F5C");
  const map = Array(length).fill(-1);
  indices.forEach((old, i) => {
    if (old >= 0) map[old] = i;
  });
  const colors = {};
  for (const [key, value] of Object.entries(b.cellColors || {})) {
    const [y, x] = key.split(":").map(Number), old = row ? y : x;
    const next = map[old];
    if (next >= 0) colors[row ? cellKey(next, x) : cellKey(y, next)] = { ...value };
    if (duplicate && old === from) colors[row ? cellKey(index, x) : cellKey(y, index)] = { ...value };
  }
  const merges = [];
  for (const span of b.merges || []) {
    const start = span[lo], end = span[hi];
    if (action === "delete" && start === index && end > start) {
      const { top, left } = span;
      b.cells[top + Number(row)][left + Number(!row)] = b.cells[top][left];
      const old = b.cellColors?.[cellKey(top, left)];
      if (old) colors[cellKey(top, left)] = { ...old };
    }
    const kept = map.slice(start, end + 1).filter((i) => i >= 0);
    if (!kept.length) continue;
    const min = Math.min(...kept), max = Math.max(...kept);
    if (action === "move" && kept.some((i, k) => i !== min + k)) continue;
    if (duplicate && start === from && end === from) merges.push({ ...span, [lo]: index, [hi]: index });
    const next = { ...span, [lo]: min, [hi]: max };
    if (multipleCells(next)) merges.push(next);
  }
  if (row) b.cells = indices.map((i) => i >= 0 ? b.cells[i] : duplicate ? [...b.cells[from]] : Array(n).fill(""));
  else {
    b.widths = indices.map((i) => i >= 0 ? b.widths[i] : b.widths[duplicate ? from : Math.max(0, index - 1)] || 160);
    b.cells = b.cells.map((r) => indices.map((i) => i >= 0 ? r[i] : duplicate ? r[from] : ""));
  }
  if (duplicate) for (const span of merges) {
    if (span[lo] < index && index < span[hi]) {
      if (row) b.cells[index].fill("", span.left, span.right + 1);
      else for (let y = span.top; y <= span.bottom; y++) b.cells[y][index] = "";
    }
  }
  b.merges = merges;
  b.cellColors = colors;
}
function serializeTableRange(b, r, toPlain) {
  const spans = spanIndex(b), lines = [];
  const single = !multipleCells(r);
  for (let y = r.top; y <= r.bottom; y++) {
    const fields = [];
    for (let x = r.left; x <= r.right; x++) {
      const span = spans.get(cellKey(y, x));
      const s = span && (span.top !== y || span.left !== x) ? "" : toPlain(b.cells[y][x]).replace(/\r\n?/g, "\n");
      const trailing = !s && !single && y === r.bottom && r.left === r.right;
      fields.push(trailing || /[\t\n]/.test(s) || !single && s.includes('"') ? '"' + s.replace(/"/g, '""') + '"' : s);
    }
    lines.push(fields.join("	"));
  }
  return lines.join("\r\n");
}
function pasteTouches(region, rows, fill, box) {
  if (!intersects(region, box)) return false;
  if (fill) return true;
  const first = Math.max(region.top, box.top), last = Math.min(region.bottom, box.bottom);
  for (let y = first; y <= last; y++) if (region.left + rows[y - region.top].length > box.left) return true;
  return false;
}
function parseTableClipboard(raw) {
  if (raw.includes("\0")) return { error: "nul" };
  if (!/[\t\r\n]/.test(raw)) return { plain: true, rows: [[raw]], cols: 1 };
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rows = [];
  let fields = [], cols = 0, i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      let value = "";
      i++;
      for (; ; ) {
        const end = text.indexOf('"', i);
        if (end < 0) return { error: "quote" };
        value += text.slice(i, end);
        i = end + 1;
        if (text[i] !== '"') break;
        value += '"';
        i++;
      }
      if (i < text.length && text[i] !== "	" && text[i] !== "\n") return { error: "quote" };
      fields.push(value);
    } else {
      const start = i;
      while (i < text.length && text[i] !== "	" && text[i] !== "\n") i++;
      fields.push(text.slice(start, i));
    }
    if (text[i++] === "	") {
      if (i < text.length) continue;
      fields.push("");
    }
    rows.push(fields);
    cols = Math.max(cols, fields.length);
    fields = [];
  }
  return { plain: false, rows, cols };
}
export {axisPlan, cellKey, colorCells, eachCell, includeSpans, intersects, mergeCells, moveAxisBand, multipleCells, parseTableClipboard, pasteTouches, rectangle, serializeTableRange, spanIndex, transformAxis, unmergeCells}
