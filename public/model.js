// Auto-generated from web/model.ts by ops/web-build.ts. Do not edit directly.
import {compileFormula, executeBytecode, pageReference, personReference, getFormulaGraph, getCachedComputed, setCachedComputed, invalidateFormulaRecord, invalidateFormulaDatabase, invalidateCrossDatabaseDependents} from './formula.js'
import {clearSlot, inheritSlot, normalizeLanes, sameLane, slotOf} from './page-layout.js'
import {spanIndex} from './cells.js'
import {clockPart, activeFilterNodes, UNARY_FILTERS, queryDatabase, groupRows, groupRowsNested, aggregateValues, evaluateFilterMatch, getTableIndex, invalidateDatabaseIndex, invalidateRecordIndex} from './db-query.js'
const uid = () => [...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join("");
const clone = (v) => v === void 0 ? v : structuredClone(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const colors = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
const has = (obj, id) => obj != null && Object.hasOwn(obj, id);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const empty = (v) => v == null || v === "" || Array.isArray(v) && !v.length;
const escapeText = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeURL = (value2, protocol = "https:") => {
  const s = String(value2 || "").trim();
  if (!s) return "";
  try {
    let u = new URL(/^[a-z][\w+.-]*:/i.test(s) ? s : protocol + "//" + s);
    return ["http:", "https:"].includes(u.protocol) ? u.href : "";
  } catch {
    return "";
  }
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function validDay(key) {
  const d = /* @__PURE__ */ new Date(key + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === key;
}
const dayKey = (date = /* @__PURE__ */ new Date()) => {
  if (date == null) return "";
  if (typeof date === "string") {
    const value2 = date.trim(), key = value2.slice(0, 10);
    if (ISO_DAY.test(key)) {
      if (!validDay(key)) return "";
      if (value2 === key) return key;
    }
  }
  const d = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(d.getTime())) return "";
  return [String(d.getFullYear()).padStart(4, "0"), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
const plusDays = (n, day = /* @__PURE__ */ new Date()) => {
  if (!Number.isFinite(n)) return "";
  const key = dayKey(day);
  if (!key) return "";
  const d = /* @__PURE__ */ new Date(key + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 0 && d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0, 10) : "";
};
const dayRange = (value2) => {
  if (value2 && typeof value2 === "object") {
    const start = "start" in value2 ? value2.start : "", end = "end" in value2 ? value2.end : "";
    return [typeof start === "string" ? start : "", typeof end === "string" ? end : ""];
  }
  return [typeof value2 === "string" ? value2 : "", ""];
};
const tagTypes = ["select", "status", "multi"];
const readOnly = ["formula", "rollup", "created", "updated", "id"];
const types = {
  title: ["\u540D\u79F0", "Title", "type"],
  text: ["\u6587\u672C", "Text", "text"],
  number: ["\u6570\u5B57", "Number", "hash"],
  select: ["\u5355\u9009", "Select", "select"],
  multi: ["\u591A\u9009", "Multi-select", "multi"],
  status: ["\u72B6\u6001", "Status", "status"],
  date: ["\u65E5\u671F", "Date", "calendar"],
  check: ["\u590D\u9009\u6846", "Checkbox", "checkSquare"],
  url: ["\u7F51\u5740", "URL", "link"],
  email: ["\u7535\u5B50\u90AE\u4EF6", "Email", "mail"],
  phone: ["\u7535\u8BDD", "Phone", "phone"],
  file: ["\u6587\u4EF6\u548C\u5A92\u4F53", "Files & media", "clip"],
  formula: ["\u516C\u5F0F", "Formula", "sigma"],
  relation: ["\u5173\u8054", "Relation", "arrowUpRight"],
  rollup: ["\u6C47\u603B", "Rollup", "search"],
  created: ["\u521B\u5EFA\u65F6\u95F4", "Created time", "clock"],
  updated: ["\u6700\u540E\u7F16\u8F91\u65F6\u95F4", "Last edited time", "history"],
  id: ["\u7F16\u53F7", "ID", "id"]
};
const layouts = {
  table: ["\u8868\u683C", "Table"],
  board: ["\u770B\u677F", "Board"],
  list: ["\u5217\u8868", "List"],
  gallery: ["\u753B\u5ECA", "Gallery"],
  calendar: ["\u65E5\u5386", "Calendar"],
  timeline: ["\u65F6\u95F4\u7EBF", "Timeline"],
  chart: ["\u56FE\u8868", "Chart"],
  form: ["\u8868\u5355", "Form"]
};
function block(type = "text", text = "", options = {}) {
  return { id: uid(), type, html: escapeText(text), ...options };
}
function markdownFence(line, open = "") {
  const text = line.trim();
  const marker = text.match(/^(`{3,}|~{3,})/)?.[0];
  if (!marker) return "";
  if (open) return marker === text && marker.startsWith(open) ? marker : "";
  return marker[0] === "`" && text.includes("`", marker.length) ? "" : marker;
}
function importedCaption(b, next) {
  if (!b?.media || !b.caption || b.alt !== b.caption) return "";
  if (next?.type === "text" && next.html === escapeText(b.caption) && sameLane(next, b)) return "paragraph";
  const original = b.media.name?.replace(/ \d+(?=\.[a-z0-9]+$)/i, "");
  return original === b.caption && original !== b.media.name ? "filename" : "";
}
function newPage(title = "", parent = null, extra = {}) {
  const id = uid(), now = Date.now();
  return { id, parent, title, created: now, updated: now, icon: "", blocks: [block()], props: {}, ...extra };
}
const productName = "\u661F\u5FF5\u7B14\u8BB0 \xB7 AstraNoema";
function workspaceName(doc, primary = true) {
  const name = doc?.name;
  return !name || primary && (name === "\u58A8\u9875" || name === "\u65E0\u754C\u7B14\u8BB0" || name === "\u661F\u5FF5 \xB7 AstraNoema") ? productName : name;
}
function windowTitle(subject, name) {
  return subject + " \xB7 " + name + (name === productName || name === "\u661F\u5FF5\u7B14\u8BB0" || name === "AstraNoema" ? "" : " \xB7 " + productName);
}
function workspace(_name) {
  return { schema: 1, name: productName, home: null, pages: {}, dbs: {}, favorites: [] };
}
const defaultWidths = { title: 280, text: 210, url: 245, check: 110, number: 135, date: 185, created: 200, updated: 200, relation: 200 };
function col(type = "text", name = types[type][0], width, extra = {}) {
  return {
    id: type === "title" ? "title" : uid(),
    type,
    name,
    width: width || defaultWidths[type] || 150,
    options: type === "status" ? [{ name: "\u672A\u5F00\u59CB", color: "gray" }, { name: "\u8FDB\u884C\u4E2D", color: "blue" }, { name: "\u5DF2\u5B8C\u6210", color: "green" }] : [],
    ...extra
  };
}
function newView(layout = "table", name = layouts[layout][0], options = {}) {
  return { id: uid(), name, layout, filters: [], sorts: [], hidden: [], widths: {}, wrap: {}, calc: {}, ...layout === "table" ? { freeze: "title" } : {}, ...options };
}
function createDB(doc, page, title = "\u65B0\u6570\u636E\u5E93", columns = [col("title"), col("multi", "\u6807\u7B7E")], views = [newView()]) {
  const db = { id: uid(), page: page.id, title, columns, order: [], seq: 0, templates: [] };
  doc.dbs[db.id] = db;
  return block("database", "", { db: db.id, views });
}
function assignablePerson(p) {
  return !!p?.id && !p.disabled && p.kind !== "anonymous" && p.role !== "anonymous";
}
function prepareNewRecords(access) {
  if (!access) return;
  let active;
  return (db, props) => {
    for (const key of access.readOnly?.[db.id] || []) delete props[key];
    for (const c of db.columns) {
      if (c.type !== "person" || !Object.hasOwn(props, c.id)) continue;
      const raw = props[c.id];
      if (access.public || !Array.isArray(raw)) {
        delete props[c.id];
        continue;
      }
      const idsAvailable = active ??= new Set((access.people || []).filter(assignablePerson).map((p) => p.id));
      const ids = raw.filter((id) => idsAvailable.has(id));
      if (ids.length) props[c.id] = ids;
      else delete props[c.id];
    }
  };
}
function statusDefaults(db, props) {
  for (const c of db.columns) if (c.type === "status" && props[c.id] == null && c.options?.length) props[c.id] = c.options[0].name;
}
function row(doc, db, title = "", props = {}, extra = {}, access) {
  const p = newPage(title, db.page, { db: db.id, props, ...extra });
  statusDefaults(db, p.props);
  prepareNewRecords(access)?.(db, p.props);
  if (p.template) db.templates.push(p.id);
  else {
    p.num = ++db.seq;
    db.order.push(p.id);
  }
  doc.pages[p.id] = p;
  invalidateDB(db, doc);
  return p;
}
function setRecordParent(doc, p, parent = null) {
  const db = p?.db ? doc.dbs[p.db] : void 0;
  if (!db || db.locked || p.locked || p.template || doc.pages[db.page]?.locked) return false;
  if (parent && (parent.db !== db.id || parent.template || parent.locked || trashed(doc, parent) || ancestors(doc, parent.id).some((item) => item.id === p.id))) return false;
  p.parent = parent?.id || db.page;
  if (parent) db.subitems = true;
  p.updated = Date.now();
  invalidateDB(db, doc);
  return true;
}
function recordTree(rows, collapsed = () => false) {
  const groups = /* @__PURE__ */ new Map(), ids = new Set(rows.map((p) => p.id)), roots = [];
  for (const p of rows) {
    if (!p.parent || !ids.has(p.parent)) {
      roots.push(p);
      continue;
    }
    const siblings = groups.get(p.parent);
    if (siblings) siblings.push(p);
    else groups.set(p.parent, [p]);
  }
  const result = [], pending = roots.reverse().map((p) => [p, 0]);
  while (pending.length) {
    const [p, depth] = pending.pop();
    const children2 = groups.get(p.id) || [], closed = !!(children2.length && collapsed(p));
    result.push({ p, depth, count: children2.length, closed });
    if (!closed) for (let i = children2.length - 1; i >= 0; i--) pending.push([children2[i], depth + 1]);
  }
  return result;
}
const column = (db, id) => db?.columns.find((c) => c.id === id);
function viewDateColumn(db, v) {
  const selected = column(db, v.date);
  return selected?.type === "date" ? selected : db.columns.find((c) => c.type === "date");
}
function orderChildren(parent, list) {
  if (list.length < 2 || !parent?.blocks?.length) return list;
  const pending = new Map(list.map((p) => [p.id, p]));
  const ordered = [];
  for (const b of parent.blocks) {
    if (b.type !== "page" || !b.page) continue;
    const p = pending.get(b.page);
    if (p) {
      ordered.push(p);
      pending.delete(b.page);
    }
    if (!pending.size) break;
  }
  for (const p of pending.values()) ordered.push(p);
  return ordered;
}
function children(doc, id) {
  const list = Object.values(doc.pages).filter((p) => p.parent === id && !p.db && !p.trash && !p.template);
  return orderChildren(id ? doc.pages[id] : null, list);
}
function ancestors(doc, id) {
  const items = [], seen = /* @__PURE__ */ new Set();
  while (doc && id && has(doc.pages, id) && !seen.has(id)) {
    items.unshift(doc.pages[id]);
    seen.add(id);
    id = doc.pages[id].parent;
  }
  return items;
}
const trashed = (doc, p) => !p || !!p.trash || p.parent && ancestors(doc, p.parent).some((x) => x.trash) || false;
const pages = (doc, withRows = true) => Object.values(doc.pages).filter((p) => !p.template && (withRows || !p.db) && !trashed(doc, p));
const visibleCols = (db, v) => {
  const cols = db.columns.filter((c) => c.type === "title" || !v.hidden?.includes(c.id));
  const order = v.columnOrder;
  if (!order) return cols;
  return [...order.map((id) => cols.find((c) => c.id === id)).filter((c) => c !== void 0), ...cols.filter((c) => !order.includes(c.id))];
};
function activeDatabase(doc, id) {
  const db = id && doc?.dbs[id];
  return db && !db.trash && !trashed(doc, doc?.pages[db.page]) ? db : void 0;
}
function activeRelationTarget(doc, c, id) {
  const p = typeof id === "string" ? doc.pages[id] : void 0;
  return !!p && !!c.target && p.db === c.target && !p.template && !trashed(doc, p) && !!activeDatabase(doc, c.target);
}
const sourceBlock = (doc, db) => db ? doc.pages[db.page]?.blocks.find((b) => b.type === "database" && b.db === db.id && !b.linked) : void 0;
function allViews(doc, db) {
  return Object.values(doc.pages).flatMap((p) => p.blocks.filter((b) => b.db === db.id && b.views).flatMap((b) => b.views || []));
}
function insertColumn(doc, db, c, near = null, after = true) {
  const index = db.columns.findIndex((col2) => col2.id === near);
  for (const view of allViews(doc, db)) {
    const current = view.columnOrder;
    if (!current) continue;
    const order = [...current, ...db.columns.map((k) => k.id).filter((id) => !current.includes(id))];
    const at = near === null ? -1 : order.indexOf(near);
    order.splice(at < 0 ? order.length : at + Number(after), 0, c.id);
    view.columnOrder = order;
  }
  db.columns.splice(index < 0 ? db.columns.length : index + Number(after), 0, c);
  invalidateDB(db, doc);
}
function moveTo(arr, from, to, after = false) {
  const i = arr.indexOf(from);
  if (i < 0 || from === to) return;
  arr.splice(i, 1);
  const j = to == null ? -1 : arr.indexOf(to);
  arr.splice(j < 0 ? arr.length : j + Number(after), 0, from);
}
function copySlotKey(result, slot, key) {
  if (slot && Object.hasOwn(slot, key)) result[key] = slot[key];
  else delete result[key];
}
function atPageSlot(link, slot) {
  const result = { ...link };
  for (const key of ["columns", "side", "depth", "columnRatio", "columnCount", "columnWidths", "columnPath"]) copySlotKey(result, slot, key);
  return result;
}
function movePage(doc, p, to, sibling = null, after = false) {
  if (!p || doc.pages[p.id] !== p || p.db || p.trash || p.locked) return false;
  const old = p.parent ? doc.pages[p.parent] : void 0, dest = to ? doc.pages[to] : void 0, target = sibling ? doc.pages[sibling] : void 0;
  if (old?.locked || to && (!dest || dest.database || dest.locked || trashed(doc, dest) || ancestors(doc, to).some((a) => a.id === p.id))) return false;
  if (sibling && (!target || target.id === p.id || target.db || target.trash || (target.parent || null) !== (to || null))) return false;
  const same2 = (p.parent || null) === (to || null);
  const link = old?.blocks.find((b) => b.type === "page" && b.page === p.id);
  let placed = false;
  if (same2) {
    const peers = children(doc, to || null);
    const index = peers.findIndex((x) => x.id === p.id);
    if (index >= 0 && (sibling ? peers[index + (after ? -1 : 1)]?.id === sibling : index === peers.length - 1)) return true;
    if (old && link) {
      const links = old.blocks.filter((b) => b.type === "page" && b.page && doc.pages[b.page]?.parent === to);
      const neighbor = sibling ? links.find((b) => b.page === sibling) : null;
      if (!sibling || neighbor) {
        const slots = new Set(links);
        moveTo(links, link, neighbor, after);
        let cursor = 0;
        old.blocks = old.blocks.map((b) => slots.has(b) ? atPageSlot(links[cursor++], b) : b);
        placed = true;
      }
    }
  }
  if (!placed) {
    if (old) {
      old.blocks = old.blocks.filter((b) => !(b.type === "page" && b.page === p.id));
      normalizeColumnGroups(old.blocks);
    }
    p.parent = to || null;
    if (dest) {
      const a = dest.blocks, i = sibling ? a.findIndex((b) => b.type === "page" && b.page === sibling) : -1;
      const slot = i < 0 ? null : a[i];
      const at = i < 0 ? a.length : after ? blockSubtreeEnd(a, i) : i;
      const moved = link && !a.some((b) => b.id === link.id) ? link : block("page", "", { page: p.id });
      a.splice(at, 0, atPageSlot(moved, slot));
    }
  }
  const ids = Object.keys(doc.pages);
  moveTo(ids, p.id, sibling, after);
  doc.pages = Object.fromEntries(ids.map((k) => [k, doc.pages[k]]));
  return true;
}
function canMergeBlocks(a, b, richTypes) {
  if (!a || !b) return false;
  if (!richTypes.includes(a.type) || !richTypes.includes(b.type)) return false;
  if (a.type === "code" !== (b.type === "code")) return false;
  return sameLane(a, b);
}
function normalizeColumnGroups(blocks, ratios = /* @__PURE__ */ new Map()) {
  normalizeLanes(blocks);
  const assigned = /* @__PURE__ */ new Set();
  for (const b of blocks) if (b.columns && !b.columnWidths && !assigned.has(b.columns)) {
    const ratio = ratios.get(b.columns);
    if (ratio != null) {
      b.columnRatio = ratio;
      assigned.add(b.columns);
    }
  }
}
const sameBlockSlot = (a, b) => !!a && !!b && sameLane(a, b);
function blockSubtreeEnd(blocks, start) {
  const root = blocks[start];
  if (!root) return start;
  let end = start + 1;
  while (end < blocks.length && sameBlockSlot(root, blocks[end]) && (blocks[end].depth || 0) > (root.depth || 0)) end++;
  return end;
}
function canIndentTrees(blocks, tree, by) {
  if (!tree.length) return false;
  const selection = new Set(tree);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!selection.has(b)) continue;
    const depth = b.depth || 0, prev = blocks[i - 1];
    if (by < 0) {
      if (depth === 0) return false;
      continue;
    }
    if (depth >= 8 || !sameBlockSlot(b, prev)) return false;
    if (!selection.has(prev) && depth > (prev.depth || 0)) return false;
  }
  return true;
}
function indentTrees(blocks, tree, by) {
  if (!canIndentTrees(blocks, tree, by)) return false;
  for (const b of tree) b.depth = (b.depth || 0) + by;
  return true;
}
function shiftUnits(blocks, roots, direction, wholeGroups) {
  const n = blocks.length;
  if (n < 2 || !roots.length) return false;
  const selected = new Set(roots);
  const ends = new Uint32Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const b = blocks[i], depth = b.depth || 0;
    let end = i + 1;
    while (end < n && sameBlockSlot(b, blocks[end]) && (blocks[end].depth || 0) > depth) end = ends[end];
    ends[i] = end;
  }
  const covered = new Uint32Array(n + 1);
  let until = 0;
  for (let i = 0; i < n; i++) {
    if (selected.has(blocks[i])) until = Math.max(until, ends[i]);
    covered[i + 1] = covered[i] + Number(i < until);
  }
  if (!covered[n]) return false;
  let moved = false;
  const result = [];
  function emit(lo, hi, outer) {
    const units = [];
    for (let i = lo; i < hi; ) {
      const b = blocks[i], group = outer && !!b.columns;
      let end = ends[i];
      if (group) while (end < hi && blocks[end].columns === b.columns) end++;
      const count = covered[end] - covered[i];
      const fixed = group && end < n && !blocks[end].columns && (blocks[end].depth || 0) > 0;
      units.push({
        start: i,
        end,
        depth: group ? 0 : b.depth || 0,
        group,
        whole: count === end - i && (!group || wholeGroups),
        touched: count > 0,
        fixed
      });
      i = end;
    }
    for (let i = direction < 0 ? 1 : units.length - 2; i >= 0 && i < units.length; i -= direction) {
      const a = units[i], b = units[i + direction];
      if (!a.whole || b.touched || a.fixed || b.fixed || a.depth !== b.depth) continue;
      units[i] = b;
      units[i + direction] = a;
      moved = true;
    }
    for (const u of units) {
      if (!u.touched || u.whole) {
        for (let i = u.start; i < u.end; i++) result.push(blocks[i]);
      } else if (u.group) {
        for (let i = u.start; i < u.end; ) {
          let end = i + 1;
          while (end < u.end && sameBlockSlot(blocks[i], blocks[end])) end++;
          emit(i, end, false);
          i = end;
        }
      } else {
        result.push(blocks[u.start]);
        emit(u.start + 1, u.end, false);
      }
    }
  }
  emit(0, n, true);
  if (!moved || result.length !== n) return false;
  for (let i = 0; i < n; i++) blocks[i] = result[i];
  return true;
}
function shiftBlockSubtree(blocks, index, direction) {
  if (!Number.isInteger(index) || index < 0 || index >= blocks.length) return false;
  return shiftUnits(blocks, [blocks[index]], direction, false);
}
function shiftSelectedBlocks(blocks, roots, direction) {
  return shiftUnits(blocks, roots, direction, true);
}
function splicePastedBlocks(target, before, after, parsed, richTypes) {
  if (!parsed.length) return [];
  const inlineMergeable = (x) => richTypes.includes(x.type) && x.type !== "code";
  const out = [...parsed];
  let keptPrefix = false;
  const toggle = target.type === "toggle";
  if (toggle) {
    const head = { ...target, html: before };
    if (out[0].type === "text") head.html += out.shift()?.html || "";
    out.unshift(head);
    keptPrefix = true;
  } else if (inlineMergeable(out[0])) {
    out[0].html = before + (out[0].html || "");
    if (out[0].type === "text" && target.type !== "text") {
      out[0].type = target.type;
      if (target.type === "todo" && target.checked) out[0].checked = true;
      if (target.type === "callout" && target.emoji) out[0].emoji = target.emoji;
    }
    out[0].id = target.id;
  } else if (before) {
    out.unshift({ ...target, html: before });
    keptPrefix = true;
  } else {
    out[0].id = target.id;
  }
  if (after) {
    const last = out[out.length - 1];
    if (inlineMergeable(last)) last.html = (last.html || "") + after;
    else out.push(block("text", "", { html: after }));
  }
  const base = (target.depth || 0) + Number(toggle && !target.closed);
  const indent = toggle ? out[1]?.depth || 0 : 0;
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    if (!(keptPrefix && i === 0)) x.depth = clamp(base + Math.max(0, (x.depth || 0) - indent), 0, 8);
    if (target.columns) inheritSlot(x, target);
  }
  return out;
}
function applyMultiDelta(existing, added = [], removed = []) {
  const keyOf = (x) => x && typeof x === "object" ? x.asset || x.url || JSON.stringify(x) : x;
  const drop = new Set(removed.map(keyOf));
  const out = (Array.isArray(existing) ? existing : []).filter((x) => !drop.has(keyOf(x)));
  const seen = new Set(out.map(keyOf));
  for (const item of added) {
    const k = keyOf(item);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}
function reorderList(list, source, target) {
  if (source === target) return false;
  const from = list.indexOf(source), to = list.indexOf(target);
  if (from < 0 || to < 0 || from === to) return false;
  list.splice(from, 1);
  list.splice(list.indexOf(target), 0, source);
  return true;
}
const HTML_ENTITY_RE = /&(?:#x27|#39|nbsp|amp|lt|gt|quot);/gi;
const HTML_ENTITIES = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'" };
function stripHtmlToText(html) {
  if (!html) return "";
  const s = typeof html === "string" ? html : String(html);
  if (!s.includes("<") && !s.includes("&")) return s;
  const noTags = s.includes("<") ? s.replace(/<\/?(?:br|div|p|li|tr|td|th|h[1-6])\b[^>]*>/gi, " ").replace(/<[^>]*>/g, "") : s;
  return noTags.includes("&") ? noTags.replace(HTML_ENTITY_RE, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m) : noTags;
}
function searchableBlock(doc, b) {
  const visible = (text = "") => stripHtmlToText(text.includes("data-ref") ? text.replace(/<a\b[^>]*?\sdata-ref=["']([\w-]+)["'][^>]*>[\s\S]*?<\/a>/gi, (_, id) => {
    const target = doc.pages[id];
    return target && !trashed(doc, target) ? escapeText(target.title || "\u672A\u547D\u540D") : "";
  }) : text);
  const html = visible(b.html);
  if (!b.caption && !b.name && !b.url && !b.cells && !b.media?.name && !b.db) return html;
  return [
    html,
    b.caption,
    b.name,
    b.url,
    b.cells?.flat().map(visible).join(" "),
    b.media?.name,
    b.db && doc.dbs[b.db]?.title
  ].filter(Boolean).join(" ");
}
const normalizeSearch = (s) => s.replace(/\s+/g, " ").trim();
function pageSearchText(doc, p) {
  const blocks = p.blocks || [];
  if (!p.db && blocks.length === 1) return normalizeSearch(searchableBlock(doc, blocks[0]));
  const fields = [];
  for (const b of blocks) {
    const value2 = searchableBlock(doc, b);
    if (value2) fields.push(value2);
  }
  if (p.db) for (const c of doc.dbs[p.db]?.columns || []) {
    const v = display(doc, p, c);
    if (v) fields.push(v);
  }
  return normalizeSearch(fields.join(" "));
}
function searchTarget(doc, p, term) {
  const q = term.toLowerCase();
  if (!q) return {};
  const at = pageSearchText(doc, p).toLowerCase().indexOf(q);
  if (at < 0) return null;
  let start = 0;
  for (const b of p.blocks || []) {
    const field = normalizeSearch(searchableBlock(doc, b));
    if (!field) continue;
    const end = start + field.toLowerCase().length;
    if (at < end) return { block: b.id };
    start = end + 1;
  }
  return {};
}
function blockTrees(blocks, roots) {
  const selected = new Set(roots);
  let anchor = null, depth = null;
  return blocks.filter((b) => {
    const level = b.depth || 0;
    if (depth !== null && level > depth && sameBlockSlot(anchor, b)) return true;
    if (selected.has(b)) {
      anchor = b;
      depth = level;
      return true;
    }
    anchor = null;
    depth = null;
    return false;
  });
}
function liveTargets(doc, children2, databases, chosen, host = "", protect = false, referrers = null) {
  const edges = /* @__PURE__ */ new Map();
  let origin = "";
  function owner(id, incoming = false) {
    const seen = /* @__PURE__ */ new Set();
    while (id && doc.pages[id] && !seen.has(id)) {
      seen.add(id);
      const target = doc.pages[id];
      if (id === host) return false;
      if (target.trash && !(protect && incoming)) return false;
      if (children2.has(id)) return "p:" + id;
      if (target.db && databases.has(target.db)) return "d:" + target.db;
      id = target.parent;
    }
    return null;
  }
  const dbOwner = (id) => databases.has(id) ? "d:" + id : owner(doc.dbs[id]?.page);
  function ref(src, dst) {
    if (!dst || src === false || src === dst) return;
    if (src === null && origin) referrers?.add(origin);
    const targets = edges.get(src);
    if (targets) targets.add(dst);
    else edges.set(src, /* @__PURE__ */ new Set([dst]));
  }
  function links(src, value2) {
    if (Array.isArray(value2)) for (const part of value2) links(src, part);
    else if (typeof value2 === "string") {
      for (const m of value2.matchAll(/(?:#\/|data-ref\s*=\s*["'])([a-zA-Z0-9_-]+)/g)) ref(src, owner(m[1], true));
    }
  }
  for (const id of [doc.home, ...doc.favorites || []]) ref(null, owner(id, true));
  for (const id of databases) ref("d:" + id, owner(doc.dbs[id]?.page, true));
  for (const page of Object.values(doc.pages)) {
    const src = owner(page.id);
    if (src === false) continue;
    origin = page.id;
    for (const b of page.blocks) {
      if (chosen.has(b)) continue;
      if (b.page) ref(src, owner(b.page, true));
      if (b.db) ref(src, dbOwner(b.db));
      for (const k of ["html", "cells", "url", "href"]) links(src, b[k]);
    }
    for (const c of page.db ? doc.dbs[page.db]?.columns || [] : []) {
      const value2 = page.props?.[c.id];
      if (c.type === "relation" && Array.isArray(value2)) for (const id of value2) ref(src, owner(id, true));
      else links(src, value2);
    }
  }
  for (const db of Object.values(doc.dbs)) if (!db.trash) {
    origin = db.page;
    for (const c of db.columns) if (c.type === "relation" && c.target) ref(dbOwner(db.id), dbOwner(c.target));
  }
  const live = /* @__PURE__ */ new Set([null]);
  for (const src of live) for (const dst of edges.get(src) || []) live.add(dst);
  return live;
}
function detachedTables(doc) {
  const byHost = /* @__PURE__ */ new Map();
  const ids = /* @__PURE__ */ new Set();
  for (const db of Object.values(doc.dbs)) {
    const p = doc.pages[db.page];
    if (!p || p.database || db.trash || trashed(doc, p)) continue;
    let blocks = byHost.get(p.id);
    if (!blocks) {
      blocks = new Set(p.blocks.filter((b) => b.type === "database" && !b.linked).map((b) => b.db));
      byHost.set(p.id, blocks);
    }
    if (!blocks.has(db.id)) ids.add(db.id);
  }
  return ids;
}
function referencedTables(doc, host, table = null, referrers = null) {
  if (!host && !table) return [];
  const hostId = table ? "" : host?.id || "";
  const candidates = Object.values(doc.dbs).filter((db) => table ? db.id === table.id || ancestors(doc, db.page).some((p) => p.db === table.id) : ancestors(doc, db.page).some((p) => p.id === hostId));
  if (!candidates.length) return [];
  const ids = new Set(candidates.map((d) => d.id));
  const live = liveTargets(doc, /* @__PURE__ */ new Set(), ids, /* @__PURE__ */ new Set(), hostId, true, referrers);
  return candidates.filter((d) => live.has("d:" + d.id));
}
function blockRemoval(doc, p, roots) {
  const items = blockTrees(p.blocks, roots), chosen = new Set(items);
  const children2 = /* @__PURE__ */ new Set(), sources = /* @__PURE__ */ new Map();
  for (const b of items) {
    if (b.linked) continue;
    if (b.type === "page" && b.page && doc.pages[b.page]?.parent === p.id && !doc.pages[b.page].trash) children2.add(b.page);
    if (b.type === "database" && b.db && doc.dbs[b.db]?.page === p.id && !doc.dbs[b.db].trash) sources.set(b.db, b);
  }
  const result = { items, children: [], detached: [], sources: [], orphans: [] };
  if (!children2.size && !sources.size && !items.some((b) => b.db || b.page || b.cells || [b.html, b.href, b.url].some((x) => typeof x === "string" && /#\/|data-ref/.test(x)))) return result;
  const detached = detachedTables(doc);
  const databases = /* @__PURE__ */ new Set([...sources.keys(), ...detached]);
  if (!children2.size && !databases.size) return result;
  const live = liveTargets(doc, children2, databases, chosen);
  result.children = [...children2].filter((id) => !live.has("p:" + id)).map((id) => doc.pages[id]);
  const remaining = new Set(p.blocks.filter((b) => !chosen.has(b) && b.type === "page").map((b) => b.page));
  result.detached = [...children2].filter((id) => live.has("p:" + id) && !remaining.has(id)).map((id) => doc.pages[id]);
  result.sources = [...sources.values()].filter((b) => !live.has("d:" + b.db));
  const lost = [...detached].filter((id) => !live.has("d:" + id));
  if (lost.length) {
    const earlier = liveTargets(doc, children2, databases, /* @__PURE__ */ new Set());
    result.orphans = lost.filter((id) => earlier.has("d:" + id)).map((id) => doc.dbs[id]);
  }
  return result;
}
function removedSlot(blocks, index) {
  const b = blocks[index];
  if (!b) return;
  const slot = atPageSlot({ id: b.id }, b), depth = b.depth || 0;
  for (let i = index - 1; i >= 0 && sameBlockSlot(b, blocks[i]); i--) {
    const level = blocks[i].depth || 0;
    if (level < depth) {
      slot.parent = blocks[i].id;
      break;
    }
    if (level === depth && !slot.prev) slot.prev = blocks[i].id;
    if (!depth && slot.prev) break;
  }
  const next = blocks[blockSubtreeEnd(blocks, index)];
  if (sameBlockSlot(b, next) && (next.depth || 0) === depth) slot.next = next.id;
  return slot;
}
function restoreAtSlot(doc, blocks, source, index, slot) {
  const node = atPageSlot(source, slot);
  if (blocks.some((b) => b.id === node.id)) node.id = uid();
  const depth = node.depth || 0;
  function locate(id) {
    if (!id) return -1;
    const i = blocks.findIndex((b2) => b2.id === id), b = blocks[i];
    if (!sameBlockSlot(node, b) || b.trash) return -1;
    if (b.type === "page" && (!b.page || trashed(doc, doc.pages[b.page]))) return -1;
    if (b.type === "database") {
      const db = b.db && doc.dbs[b.db];
      if (!db || db.trash || trashed(doc, doc.pages[db.page])) return -1;
    }
    return i;
  }
  const parent = depth ? locate(slot?.parent) : -1;
  let at = -1;
  if (!depth || parent >= 0 && (blocks[parent].depth || 0) === depth - 1) {
    const end = parent < 0 ? blocks.length : blockSubtreeEnd(blocks, parent);
    const sibling = (i) => i > parent && i < end && (blocks[i].depth || 0) === depth;
    const next = locate(slot?.next), prev = locate(slot?.prev);
    if (sibling(next)) at = next;
    else if (sibling(prev)) at = blockSubtreeEnd(blocks, prev);
    else if (parent >= 0) at = end;
  }
  if (at < 0) {
    delete node.depth;
    clearSlot(node);
    at = index !== void 0 && Number.isInteger(index) && index >= 0 ? Math.min(index, blocks.length) : blocks.length;
    while (at < blocks.length && ((blocks[at].depth || 0) > 0 || blocks[at].columns && blocks[at].columns === blocks[at - 1]?.columns)) at++;
  }
  blocks.splice(at, 0, node);
}
function trashPage(doc, p) {
  if (!p) return;
  if (!p.db && p.removedAt != null) {
    const blocks = p.parent ? doc.pages[p.parent]?.blocks || [] : [];
    const index = blocks.findIndex((b) => b.type === "page" && b.page === p.id && !b.linked);
    if (index >= 0) {
      p.removedAt = index;
      p.removedSlot = removedSlot(blocks, index);
    }
  }
  p.trash = Date.now();
  if (p.db) {
    const db = doc.dbs[p.db];
    if (db) {
      if (p.template && db.default === p.id) db.default = "";
      invalidateDB(db, doc);
    }
  }
  for (const db of Object.values(doc.dbs)) if (db.page === p.id || db.subitems) invalidateDB(db, doc);
}
function blockingDatabase(doc, p) {
  if (!p) return null;
  for (const parent of ancestors(doc, p.id)) {
    const table = parent.db ? doc.dbs[parent.db] : void 0;
    if (table?.trash) return table;
  }
  return null;
}
function restoreParent(doc, p) {
  const parent = !p.db && p.parent && doc.pages[p.parent];
  return parent && !parent.blocks.some((b) => b.type === "page" && b.page === p.id) ? parent : void 0;
}
function reconcileRestoredLinks(doc, roots) {
  if (!roots.size) return;
  for (const db of Object.values(doc.dbs)) {
    if (db.trash) continue;
    const links = db.columns.filter((c) => c.type === "relation" && c.mirror && c.target && column(doc.dbs[c.target], c.mirror)?.single);
    if (!links.length) continue;
    for (const id of db.order) {
      const record = doc.pages[id];
      if (!record || record.template || record.trash || !links.some((c) => Array.isArray(record.props[c.id]))) continue;
      const path = ancestors(doc, id);
      if (path.some((a) => a.trash) || !path.some((a) => roots.has(a.id))) continue;
      for (const c of links) {
        const ids = record.props[c.id];
        if (Array.isArray(ids)) record.props[c.id] = ids.filter((key) => !mirrorOccupied(doc, c, key, id));
      }
    }
  }
}
function restorePage(doc, p) {
  if (!p || doc.pages[p.id] !== p || blockingDatabase(doc, p)) return false;
  const roots = /* @__PURE__ */ new Set();
  for (const a of ancestors(doc, p.id)) {
    if (a.trash) roots.add(a.id);
    delete a.trash;
    const parent = restoreParent(doc, a);
    if (parent) {
      const link = block("page", "", { page: a.id });
      if (a.removedSlot?.id) link.id = a.removedSlot.id;
      restoreAtSlot(doc, parent.blocks, link, a.removedAt, a.removedSlot);
    }
    delete a.removedAt;
    delete a.removedSlot;
    if (a.db && doc.dbs[a.db]) invalidateDatabaseIndex(doc.dbs[a.db]);
  }
  reconcileRestoredLinks(doc, roots);
  for (const db of Object.values(doc.dbs)) invalidateDB(db);
  return true;
}
function trashDatabase(doc, p, b) {
  const db = b.db && doc.dbs[b.db];
  if (!db || b.linked || db.page !== p.id) return;
  invalidateDB(db, doc);
  db.trash = Date.now();
  const index = p.blocks.indexOf(b);
  db.removed = { block: clone(b), index, slot: removedSlot(p.blocks, index), rows: [] };
  for (const id of [...db.order, ...db.templates]) {
    const record = doc.pages[id];
    if (record && !record.trash) {
      record.trash = db.trash;
      db.removed.rows.push(id);
    }
  }
}
function trashDetachedTable(doc, db) {
  const host = doc.pages[db.page];
  if (!host || host.database || db.trash || sourceBlock(doc, db)) return;
  trashDatabase(doc, host, block("database", "", { db: db.id, views: [newView()] }));
}
function restoreDatabase(doc, db) {
  const p = doc.pages[db.page];
  if (!p || doc.dbs[db.id] !== db || !db.removed || !restorePage(doc, p)) return false;
  const { block: source, index, rows, slot } = db.removed;
  if (!sourceBlock(doc, db)) {
    const restored = clone(source);
    if (restored.linked) delete restored.linked;
    restoreAtSlot(doc, p.blocks, restored, index, slot);
  }
  for (const id of rows || []) {
    const record = doc.pages[id];
    if (record?.db === db.id && record.trash === db.trash) delete record.trash;
  }
  delete db.trash;
  delete db.removed;
  reconcileRestoredLinks(doc, new Set(rows));
  invalidateDB(db, doc);
  return true;
}
function removeReferences(page, refers) {
  page.blocks = page.blocks.filter((b) => !refers(b));
  normalizeColumnGroups(page.blocks);
  if (!page.database && !page.blocks.length) page.blocks.push(block());
}
function purgePage(doc, p, seen = /* @__PURE__ */ new Set(), canClean) {
  if (!p || seen.has(p.id)) return;
  seen.add(p.id);
  for (const child of Object.values(doc.pages)) if (child.parent === p.id) purgePage(doc, child, seen, canClean);
  const db = p.db && doc.dbs[p.db];
  if (db) {
    for (const k of ["templates", "order"]) db[k] = db[k].filter((id) => id !== p.id);
    if (db.default === p.id) db.default = "";
  }
  for (const db2 of Object.values(doc.dbs)) if (db2.page === p.id) delete doc.dbs[db2.id];
  const refers = (b) => b.type === "page" && b.page === p.id;
  const changed = /* @__PURE__ */ new Set();
  for (const other of Object.values(doc.pages)) {
    if (other.blocks.some(refers) && (!canClean || canClean(other))) removeReferences(other, refers);
    const source = other.db && doc.dbs[other.db];
    if (!source) continue;
    for (const c of source.columns) {
      if (c.type !== "relation") continue;
      const links = other.props[c.id];
      if (!Array.isArray(links) || !links.includes(p.id) || canClean && !canClean(other, c)) continue;
      other.props[c.id] = links.filter((id) => id !== p.id);
      changed.add(source);
    }
  }
  for (const affected of changed) invalidateDB(affected, doc);
  doc.favorites = doc.favorites.filter((id) => id !== p.id);
  if (doc.home === p.id) doc.home = null;
  if (db) invalidateDB(db, doc);
  delete doc.pages[p.id];
}
function purgeDatabase(doc, db, canClean) {
  if (!db || !doc.dbs[db.id]) return;
  invalidateDB(db, doc);
  const ids = /* @__PURE__ */ new Set([...db.order || [], ...db.templates || [], ...db.removed?.rows || []]);
  const removed = /* @__PURE__ */ new Set();
  for (const id of ids) {
    const record = doc.pages[id];
    if (record) purgePage(doc, record, removed, canClean);
  }
  const refers = (b) => b.type === "database" && b.db === db.id;
  for (const other of Object.values(doc.pages)) {
    if (other.blocks.some(refers) && (!canClean || canClean(other))) removeReferences(other, refers);
  }
  delete doc.dbs[db.id];
}
const visibleLabel = (html) => typeof html === "string" && html.includes("data-bl-private") ? html.replace(/<span\b[^>]*\sdata-bl-private=["']\d+["'][^>]*>([^<]*)<\/span>/gi, "$1") : html;
function copyGraph(doc, withChildren, fromTemplate = false, access) {
  const prepare = prepareNewRecords(access);
  const mapping = /* @__PURE__ */ new Map(), dbmap = /* @__PURE__ */ new Map(), copiedDbs = /* @__PURE__ */ new Set(), made = [];
  function copy(original, override) {
    access?.requireBody?.(original.id);
    const p = { ...clone(original), id: uid(), updated: Date.now(), created: Date.now(), ...override };
    delete p.trash;
    if (fromTemplate) delete p.comments;
    made.push(p);
    mapping.set(original.id, p.id);
    doc.pages[p.id] = p;
    if (p.db) {
      const db = doc.dbs[p.db];
      prepare?.(db, p.props);
      if (p.template) db.templates.push(p.id);
      else {
        p.num = ++db.seq;
        db.order.push(p.id);
      }
      if (withChildren && db.subitems && !p.template && p.db === original.db) {
        const nested = db.order.map((id) => doc.pages[id]).filter((x) => x && x.parent === original.id && !x.trash && !mapping.has(x.id));
        for (const child of nested) copy(child, { parent: p.id });
      }
    }
    copyContents(original.id, p.id, p.blocks, "");
    return p;
  }
  function copyContents(sourceId, parent, blocks, suffix) {
    for (const b of blocks) {
      b.id = uid();
      if (b.html) b.html = visibleLabel(b.html);
      if (b.type === "table" && b.cells) b.cells = b.cells.map((row2) => row2.map(visibleLabel));
      if (b.type === "page" && b.page && doc.pages[b.page] && withChildren && !mapping.has(b.page)) {
        const child = doc.pages[b.page];
        if (child.parent === sourceId && !child.trash) b.page = copy(child, { parent }).id;
      }
      if (b.type === "database") {
        b.views?.forEach((v) => v.id = uid());
        const src = b.db && doc.dbs[b.db];
        if (src && !b.linked && src.page === sourceId && !dbmap.has(src.id)) {
          const db = { ...clone(src), id: uid(), page: parent, order: [], templates: [], seq: 0 };
          if (suffix) db.title += suffix;
          delete db.removed;
          dbmap.set(src.id, db.id);
          doc.dbs[db.id] = db;
          b.db = db.id;
          for (const id of [...src.order, ...src.templates]) {
            const r = doc.pages[id];
            if (!trashed(doc, r) && !mapping.has(id)) copy(r, { db: db.id, parent });
          }
        }
      }
    }
  }
  const remapLinks = (html) => html.replace(/<a\b[^>]*>/gi, (tag) => tag.replace(
    /(\s(?:href\s*=\s*["']#\/|data-ref\s*=\s*["']))([\w-]+)(?=["'])/gi,
    (_, prefix, id) => prefix + (mapping.get(id) || id)
  ));
  function remap(blocks) {
    for (const b of blocks) {
      if (mapping.size) {
        if (typeof b.html === "string" && b.html.includes("<")) b.html = remapLinks(b.html);
        if (b.type === "table" && Array.isArray(b.cells)) {
          for (const cells of b.cells) if (Array.isArray(cells)) {
            for (let i = 0; i < cells.length; i++) if (typeof cells[i] === "string" && cells[i].includes("<")) cells[i] = remapLinks(cells[i]);
          }
        }
      }
      if (b.page && mapping.has(b.page)) b.page = mapping.get(b.page);
      if (b.db && dbmap.has(b.db)) b.db = dbmap.get(b.db);
      if (b.type !== "database" || !b.db || !copiedDbs.has(b.db)) continue;
      const db = doc.dbs[b.db];
      for (const view of b.views || []) {
        for (const rule of [...filterLeaves(view.filters || []), ...filterLeaves(view.colors || [])]) {
          const c = column(db, rule.col);
          if (c?.type !== "relation" || !c.target || !copiedDbs.has(c.target)) continue;
          const mapValue = (id) => typeof id === "string" ? mapping.get(id) || id : id;
          rule.value = Array.isArray(rule.value) ? rule.value.map(mapValue) : mapValue(rule.value);
        }
      }
    }
  }
  function finish() {
    for (const [old, id] of mapping) {
      const p = doc.pages[old], parent = p.parent ? doc.pages[p.parent] : void 0;
      if (p.db && parent?.db === p.db) doc.pages[id].parent = mapping.get(parent.id) ?? doc.pages[id].parent;
    }
    for (const id of dbmap.values()) {
      copiedDbs.add(id);
      const db = doc.dbs[id];
      if (db.default) {
        const template = mapping.get(db.default);
        db.default = template && db.templates.includes(template) ? template : "";
      }
      for (const c of db.columns) {
        if (c.target && dbmap.has(c.target)) c.target = dbmap.get(c.target);
        else if (c.type === "relation") delete c.mirror;
      }
    }
    for (const p of made) {
      remap(p.blocks);
      for (const c of p.db ? doc.dbs[p.db]?.columns || [] : []) {
        const ids = p.props[c.id];
        if (c.type !== "relation" || !Array.isArray(ids)) continue;
        const values = ids.map((id) => mapping.get(id) || id).filter((id) => activeRelationTarget(doc, c, id));
        if (values.length) p.props[c.id] = values;
        else delete p.props[c.id];
        if (!c.mirror || !c.target || p.template || !p.db || copiedDbs.has(p.db)) continue;
        const dest = doc.dbs[c.target], back = column(dest, c.mirror);
        const links = values.filter((id) => {
          const target = doc.pages[id];
          return back?.type === "relation" && !target.locked && !mirrorOccupied(doc, c, id, p.id) && (access?.canMirror?.(target, dest, back) ?? !doc.pages[dest.page]?.locked);
        });
        delete p.props[c.id];
        if (links.length) setCell(doc, p, c, links);
      }
    }
  }
  return { copy, copyContents, remap, finish };
}
function copyPage(doc, source, extra = {}, withChildren = true, access) {
  const graph = copyGraph(doc, withChildren, !!source.template, access);
  const result = graph.copy(source, extra);
  graph.finish();
  return result;
}
function partialColumnGroups(blocks, selected) {
  const partial = /* @__PURE__ */ new Set();
  for (const b of blocks) if (b.columns && !selected.has(b)) partial.add(b.columns);
  return partial;
}
function remapLanes(b, ids) {
  const id = (old) => {
    if (!ids.has(old)) ids.set(old, uid());
    return ids.get(old);
  };
  if (b.columns) b.columns = id(b.columns);
  if (b.columnPath) b.columnPath = b.columnPath.map((slot) => ({ ...slot, id: id(slot.id) }));
}
function duplicateTrees(doc, page, tree, suffix, access) {
  if (!tree.length) return [];
  const selected = new Set(tree), partial = partialColumnGroups(page.blocks, selected);
  const groups = /* @__PURE__ */ new Map(), copies = clone(tree);
  const graph = copyGraph(doc, true, false, access);
  graph.copyContents(page.id, page.id, copies, suffix);
  graph.finish();
  graph.remap(copies);
  const out = [];
  let anchor = null, first = 0, next = 0;
  const flush = () => {
    while (first < next) out.push(copies[first++]);
    anchor = null;
  };
  for (const b of page.blocks) {
    const whole = b.columns && !partial.has(b.columns);
    if (anchor && (!selected.has(b) || (whole ? anchor.columns !== b.columns : !sameBlockSlot(anchor, b) || (b.depth || 0) < (anchor.depth || 0)))) flush();
    out.push(b);
    if (!selected.has(b)) continue;
    if (!anchor) anchor = b;
    if (whole) remapLanes(copies[next], groups);
    next++;
  }
  flush();
  page.blocks = out;
  return copies;
}
function extractTrees(page, tree, destination) {
  const selected = new Set(tree), partial = partialColumnGroups(page.blocks, selected);
  const existing = /* @__PURE__ */ new Set();
  for (const b of destination?.blocks || []) {
    if (b.columns) existing.add(b.columns);
    for (const slot of b.columnPath || []) existing.add(slot.id);
  }
  const collisions = /* @__PURE__ */ new Set();
  for (const b of tree) if (b.columns && (existing.has(b.columns) || b.columnPath?.some((s) => existing.has(s.id)))) collisions.add(b.columns);
  const remap = /* @__PURE__ */ new Map();
  const ratios = /* @__PURE__ */ new Map();
  let anchor = null;
  for (const b of page.blocks) {
    if (b.columns && b.columnRatio !== void 0 && Number.isFinite(b.columnRatio) && !ratios.has(b.columns)) ratios.set(b.columns, b.columnRatio);
    if (!selected.has(b)) {
      anchor = null;
      continue;
    }
    const depth = b.depth || 0;
    if (!anchor || !sameBlockSlot(anchor, b) || depth <= anchor.depth) anchor = { ...slotOf(b), depth };
    b.depth = depth - anchor.depth;
    if (b.columns && partial.has(b.columns)) clearSlot(b);
    else if (b.columns && collisions.has(b.columns)) remapLanes(b, remap);
  }
  page.blocks = page.blocks.filter((x) => !selected.has(x));
  normalizeColumnGroups(page.blocks, ratios);
  if (!page.blocks.length) page.blocks.push(block());
}
function stringify(v) {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(stringify).join(", ");
  if (typeof v === "object") {
    if ("start" in v && v.start) return [v.start, "end" in v ? v.end : ""].filter(Boolean).join(" \u2192 ");
    return "name" in v && typeof v.name === "string" ? v.name : "";
  }
  return String(v);
}
function calculate(values, mode = "count") {
  return aggregateValues(values, mode);
}
function formulaPeople(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((id) => typeof id === "string").map((id) => {
    const person = globalThis.boundlessPerson?.(id);
    return personReference(id, person?.name || globalThis.boundlessName?.(id) || "\u6210\u5458", person?.email || "");
  });
}
const fastBudget = { left: 3e4 };
function readBoundDep(doc, p, dep, stack, graph) {
  const t = dep.type;
  if (t === "number") {
    const v2 = p.props[dep.id];
    return v2 == null || v2 === "" ? 0 : v2;
  }
  if (t === "title") return p.title;
  if (t === "check") return !!p.props[dep.id];
  if (t === "text" || t === "select" || t === "status" || t === "url" || t === "email" || t === "phone" || t === "date") return p.props[dep.id] ?? "";
  if (t === "id") return (dep.prefix ? dep.prefix + "-" : "") + p.num;
  if (t === "created" || t === "updated") return new Date(p[t] ?? NaN).toISOString();
  if (t === "formula" || t === "rollup") return value(doc, p, dep, stack, graph);
  if (t === "relation") {
    const ids = p.props[dep.id];
    if (!Array.isArray(ids) || !ids.length) return [];
    const out = [];
    for (let i = 0; i < ids.length; i++) {
      const r = doc.pages[ids[i]];
      if (r && !trashed(doc, r)) out.push(pageReference(r.id, r.title));
    }
    return out;
  }
  const v = p.props[dep.id];
  if (t === "person") return formulaPeople(v);
  return v ?? (t === "multi" || t === "file" ? [] : "");
}
function value(doc, p, c, stack = null, knownGraph = null) {
  if (!c || !p) return "";
  const t = c.type;
  if (t === "title") return p.title;
  if (t === "number" || t === "text" || t === "select" || t === "status" || t === "url" || t === "email" || t === "phone" || t === "date") return p.props[c.id] ?? "";
  if (t === "check") return !!p.props[c.id];
  if (t === "id") return (c.prefix ? c.prefix + "-" : "") + p.num;
  if (t === "created" || t === "updated") return new Date(p[t] ?? NaN).toISOString();
  if (t === "formula" || t === "rollup") {
    const db = p.db ? doc.dbs[p.db] : void 0;
    const graph = knownGraph && db && knownGraph.getColumnById(c.id) === c ? knownGraph : db ? getFormulaGraph(db) : null;
    const useCache = db && graph && c === graph.getColumnById(c.id);
    const key = stack ? p.id + ":" + c.id : "";
    if (stack && (stack.has(key) || stack.size >= 16)) throw Error("\u68C0\u6D4B\u5230\u5FAA\u73AF\u5F15\u7528");
    if (useCache) {
      const cycleMsg = graph.getCycleError(c.id);
      if (cycleMsg) throw Error(cycleMsg);
      const hit = getCachedComputed(db, p.id, c.id, p.updated || 0, graph);
      if (hit) {
        if (hit.ok) return hit.value;
        throw Error(hit.error);
      }
    }
    if (t === "formula" && useCache && !stack) {
      const plan = graph.getColumnPlan(c.id);
      if (plan && plan.bytecode && !plan.hasComputedDep) {
        fastBudget.left = 29999;
        const depCols = plan.depCols;
        const propNames = plan.bytecode.propNames;
        try {
          const out = executeBytecode(plan.bytecode, (idx) => {
            const dep = depCols[idx];
            if (!dep) throw Error("\u627E\u4E0D\u5230\u5C5E\u6027 " + propNames[idx]);
            return readBoundDep(doc, p, dep, null, graph);
          }, fastBudget);
          setCachedComputed(db, p.id, c.id, p.updated || 0, { ok: true, value: out }, graph);
          return out;
        } catch (err) {
          setCachedComputed(db, p.id, c.id, p.updated || 0, { ok: false, error: err instanceof Error ? err.message : String(err) }, graph);
          throw err;
        }
      }
    }
    if (!stack) stack = /* @__PURE__ */ new Set();
    const entryKey = key || p.id + ":" + c.id;
    if (stack.has(entryKey) || stack.size >= 16) throw Error("\u68C0\u6D4B\u5230\u5FAA\u73AF\u5F15\u7528");
    stack.budget ??= { left: 3e4 };
    if (--stack.budget.left < 0) throw Error("\u516C\u5F0F\u8BA1\u7B97\u91CF\u8FC7\u5927");
    stack.add(entryKey);
    try {
      let out;
      if (t === "formula") {
        const plan = useCache ? graph.getColumnPlan(c.id) : null;
        if (plan && plan.bytecode) {
          const depCols = plan.depCols;
          const propNames = plan.bytecode.propNames;
          out = executeBytecode(plan.bytecode, (idx) => {
            const dep = depCols[idx];
            if (!dep) throw Error("\u627E\u4E0D\u5230\u5C5E\u6027 " + propNames[idx]);
            return readBoundDep(doc, p, dep, stack, graph);
          }, stack.budget);
        } else {
          const runner = plan ? plan.runner : compileFormula(c.formula || "");
          out = runner((name, recordId) => {
            const record = recordId ? doc.pages[recordId] : p;
            const recDb = record?.db ? doc.dbs[record.db] : void 0;
            const dep = recDb === db && graph ? graph.getColumnByName(name) : recDb?.columns.find((x) => x.name === name);
            if (!dep) throw Error("\u627E\u4E0D\u5230\u5C5E\u6027 " + name);
            const val = value(doc, record, dep, stack, recDb === db ? graph : null);
            if (dep.type === "relation") return (Array.isArray(val) ? val : []).map((id) => doc.pages[id]).filter((r) => r && !trashed(doc, r)).map((r) => pageReference(r.id, r.title));
            if (dep.type === "person") return formulaPeople(val);
            if (dep.type === "number" && empty(val)) return 0;
            return val;
          }, p.id, stack.budget);
        }
      } else {
        const rel = graph && c.rel ? graph.getColumnById(c.rel) : column(db, c.rel);
        const dest = rel?.target ? doc.dbs[rel.target] : void 0, prop = column(dest, c.prop);
        if (!rel || !dest || !prop) out = "";
        else {
          const ids = p.props[rel.id];
          if (!Array.isArray(ids) || !ids.length) out = calculate([], c.aggregation || "count");
          else {
            const destPage = doc.pages[dest.page];
            const destAlive = Boolean(destPage && !trashed(doc, destPage));
            const vals = [];
            for (let i = 0; i < ids.length; i++) {
              const x = doc.pages[ids[i]];
              if (!x || x.trash || x.template) continue;
              if (x.parent === dest.page ? !destAlive : trashed(doc, x)) continue;
              vals.push(value(doc, x, prop, stack, null));
            }
            out = calculate(vals, c.aggregation || "count");
            if (Array.isArray(out)) {
              if (prop.type === "relation") out = out.map((id) => doc.pages[id]?.title || "");
              else if (prop.type === "person") out = out.map((id) => globalThis.boundlessName?.(id) || "\u6210\u5458");
            }
          }
        }
      }
      if (useCache) setCachedComputed(db, p.id, c.id, p.updated || 0, { ok: true, value: out }, graph);
      return out;
    } catch (err) {
      if (useCache && stack.size <= 1) setCachedComputed(db, p.id, c.id, p.updated || 0, { ok: false, error: err instanceof Error ? err.message : String(err) }, graph);
      throw err;
    } finally {
      stack.delete(entryKey);
    }
  }
  const v = p.props[c.id];
  if (t === "relation" && Array.isArray(v)) return v.filter((id) => {
    const target = doc.pages[id];
    return target && !target.template && !trashed(doc, target);
  });
  return v ?? (["multi", "file", "relation", "person"].includes(t) ? [] : "");
}
function cell(doc, p, c) {
  try {
    return value(doc, p, c);
  } catch (e) {
    return "\u26A0 " + (e instanceof Error ? e.message : String(e));
  }
}
function display(doc, p, c) {
  const v = cell(doc, p, c);
  if (c?.type === "person" && Array.isArray(v)) return v.map((id) => globalThis.boundlessName?.(id) || id).join(", ");
  if (c?.type === "relation" && Array.isArray(v)) return v.map((id) => doc.pages[id]?.title || "").join(", ");
  return stringify(v);
}
function mirrorOccupied(doc, c, id, source) {
  if (!c.mirror || !c.target || !column(doc.dbs[c.target], c.mirror)?.single) return false;
  const links = doc.pages[id]?.props[c.mirror];
  return Array.isArray(links) && links.some((other) => other !== source && !doc.pages[other]?.template && !trashed(doc, doc.pages[other]));
}
function setCell(doc, p, c, v) {
  if (!p || !c || readOnly.includes(c.type)) return;
  if (c.type === "title") p.title = stringify(v);
  else {
    if (c.type === "relation" && Array.isArray(v) && c.single && v.length > 1) return;
    if (c.type === "relation" && c.mirror && !p.template) {
      if (Array.isArray(v) && v.some((id) => mirrorOccupied(doc, c, id, p.id))) return;
      const prev = p.props[c.id], nextIds = new Set(Array.isArray(v) ? v : []);
      for (const id of /* @__PURE__ */ new Set([...Array.isArray(prev) ? prev : [], ...nextIds])) {
        const target = doc.pages[id];
        if (!target) continue;
        const single = !!c.target && column(doc.dbs[c.target], c.mirror)?.single;
        const linked = target.props[c.mirror];
        const next = new Set(Array.isArray(linked) ? linked.filter((key) => !doc.pages[key]?.template && (!single || !nextIds.has(id) || !trashed(doc, doc.pages[key]))) : []);
        if (nextIds.has(id) === next.has(p.id)) continue;
        if (nextIds.has(id)) next.add(p.id);
        else next.delete(p.id);
        target.props[c.mirror] = [...next];
        target.updated = Date.now();
      }
    }
    if (empty(v)) delete p.props[c.id];
    else p.props[c.id] = v;
  }
  p.updated = Date.now();
  if (p.db && doc.dbs[p.db]) {
    const db = doc.dbs[p.db];
    recordDirtyCell(db.id, p, c.id);
    const affected = invalidateFormulaRecord(db, p.id, c.id);
    invalidateRecordIndex(doc, db, p.id, [c.id, ...affected], queryEvaluator, true);
    invalidateRelated(doc, db.id);
  }
  if (c.type === "relation" && c.mirror && c.target) invalidateDB(doc.dbs[c.target], doc);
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
  const a = start.slice(0, 10), b = end.slice(0, 10);
  return a === b ? crossesMidnight(start, end) : a > b;
}
function normalizeDateText(raw) {
  return stringify(raw).trim().replace(
    /(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?/g,
    (_, y, m, d, hh, mm) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}${hh ? `T${hh.padStart(2, "0")}:${mm}` : ""}`
  );
}
function personMatcher(people = []) {
  const identifiers = /* @__PURE__ */ new Map(), names = /* @__PURE__ */ new Map();
  for (const person of Array.isArray(people) ? people : []) {
    if (!person?.id) continue;
    const id = assignablePerson(person) ? person.id : null;
    identifiers.set(person.id, id);
    if (!id) continue;
    for (const alias of [person.name, person.email]) {
      const key = String(alias || "").trim().toLowerCase();
      if (key) names.set(key, names.has(key) && names.get(key) !== id ? null : id);
    }
  }
  return (raw) => {
    const s = stringify(raw).trim();
    const ids = /* @__PURE__ */ new Set();
    let unmatched = false;
    for (const token of s.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean)) {
      const id = identifiers.has(token) ? identifiers.get(token) : names.get(token.toLowerCase());
      if (id) ids.add(id);
      else unmatched = true;
    }
    return { ids: [...ids], unmatched: unmatched || !!s && !ids.size };
  };
}
function parsePersonCell(raw, people = []) {
  return personMatcher(people)(raw).ids;
}
const currencyPrefix = /^([+-]?)\s*(?:(?:CN|JP)?[¥￥]|(?:US)?\$|€|£|CNY|RMB|JPY|USD|EUR|GBP)\s*/i;
const decimalCell = /^([+-]?)((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?(\s*%)?$/i;
function parseNumericCell(text) {
  const value2 = text.replace(/[０-９．＋－％，＄]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248)).replaceAll("\u2212", "-");
  const prefix = currencyPrefix.exec(value2);
  const match = decimalCell.exec(prefix ? value2.slice(prefix[0].length) : value2);
  if (!match) return "";
  const [, sign, mantissa, exponent, percent] = match;
  if (prefix && (percent || prefix[1] && sign)) return "";
  const power = Number(exponent || 0) - (percent ? 2 : 0);
  const n = Number((sign || prefix?.[1] || "") + mantissa.replaceAll(",", "") + "e" + power);
  if (!Number.isFinite(n) || n === 0 && /[1-9]/.test(mantissa)) return "";
  return n === 0 ? 0 : n;
}
function parseCell(doc, c, raw, { add = true, people = null } = {}) {
  const s = stringify(raw).trim();
  if (empty(s)) return ["multi", "relation", "file", "person"].includes(c.type) ? [] : c.type === "check" ? false : "";
  if (c.type === "number") return parseNumericCell(s);
  if (c.type === "check") return /^(1|true|y|yes|x|✓|是|完成|已完成|已勾选|checked|✔|☑)$/i.test(s);
  if (c.type === "date") {
    const [start, end] = normalizeDateText(s).split(/\s*(?:→|～|至|\s-\s)\s*/).map((x) => x.replaceAll("/", "-"));
    const fix = (x) => {
      if (!x) return "";
      const m = x.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?$/);
      if (m) {
        const [, y, mo, d, hh, mm] = m;
        const hr = hh === void 0 ? 0 : +hh, min = mm === void 0 ? 0 : +mm;
        const key = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
        if (!validDay(key) || hr > 23 || min > 59) return "";
        return key + (hh !== void 0 ? `T${hh.padStart(2, "0")}:${mm}` : "");
      }
      if (Number.isNaN(Date.parse(x))) return "";
      return dayKey(new Date(x));
    };
    const a = fix(start), b = fix(end);
    if (!a || !b) return a;
    return reversedRange(a, b) ? { start: b, end: a } : { start: a, end: b };
  }
  if (c.type === "relation") {
    const db = activeDatabase(doc, c.target);
    if (!db) return [];
    const names = s.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
    return [...new Set(names.map((name) => db.order.find((id) => {
      const p = doc.pages[id];
      return p && (id === name || p.title === name) && activeRelationTarget(doc, c, id);
    })).filter((id) => id !== void 0))];
  }
  if (c.type === "file") return [];
  if (c.type === "person") return parsePersonCell(s, people || []);
  if (tagTypes.includes(c.type)) {
    const values = Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : s.split(/[,，]/);
    const list = c.type === "multi" ? [...new Set(values.map((x) => x.trim()).filter(Boolean))] : [s];
    if (add) {
      const options = c.options ??= [];
      for (const name of list) if (!options.some((o) => o.name === name)) options.push({ name, color: colors[(options.length + 4) % colors.length] });
    }
    return c.type === "multi" ? list : s;
  }
  return stringify(raw);
}
function renameOption(doc, db, c, old, next) {
  if (!c.options) return false;
  const item = c.options.find((o) => o.name === old);
  if (!item || old === next || c.options.some((o) => o.name === next)) return false;
  if (next) item.name = next;
  else c.options = c.options.filter((o) => o !== item);
  for (const p of Object.values(doc.pages).filter((p2) => p2.db === db.id)) {
    const v = p.props[c.id];
    if (c.type === "multi" && Array.isArray(v)) p.props[c.id] = v.map((x) => x === old ? next : x).filter(Boolean);
    else if (v === old) p.props[c.id] = next;
  }
  function update(rules) {
    return rules.filter((rule) => {
      if (rule.filters) {
        rule.filters = update(rule.filters);
        return rule.filters.length > 0;
      }
      if (rule.col !== c.id) return true;
      if (Array.isArray(rule.value) && rule.value.includes(old)) {
        rule.value = rule.value.map((x) => x === old ? next : x).filter(Boolean);
        return rule.value.length > 0;
      }
      if (rule.value !== old) return true;
      if (!next) return false;
      rule.value = next;
      return true;
    });
  }
  for (const v of allViews(doc, db)) {
    v.filters = update(v.filters || []);
    if (v.colors) v.colors = update(v.colors);
  }
  invalidateDB(db, doc);
  return true;
}
function setViewGroup(v, id) {
  v.group = id;
  if (!id || v.subGroup === id) delete v.subGroup;
  v.collapsed = [];
}
function reconcileViewColumn(v, id, type) {
  if (v.chartValue === id && (!type || !["number", "formula", "rollup"].includes(type))) {
    delete v.chartValue;
    delete v.chartAgg;
  }
  if (!type || type === "file") {
    if (v.group === id) {
      delete v.group;
      delete v.subGroup;
    } else if (v.subGroup === id) delete v.subGroup;
  }
  if (v.date === id && type !== "date") delete v.date;
  if (v.preview === id && type !== "file") delete v.preview;
}
function removeColumn(doc, db, c) {
  if (c.type === "title") return;
  db.columns = db.columns.filter((x) => x.id !== c.id);
  for (const p of Object.values(doc.pages)) if (p.db === db.id) delete p.props[c.id];
  if (c.mirror && c.target) {
    const target = doc.dbs[c.target], other = column(target, c.mirror);
    if (other) delete other.mirror;
  }
  for (const v of allViews(doc, db)) {
    v.filters = pruneFilters(v.filters, c.id);
    v.sorts = (v.sorts || []).filter((x) => x.col !== c.id);
    v.colors = v.colors?.filter((x) => x.col !== c.id) || [];
    v.hidden = (v.hidden || []).filter((id) => id !== c.id);
    if (v.columnOrder) v.columnOrder = v.columnOrder.filter((id) => id !== c.id);
    for (const k of ["widths", "wrap", "calc"]) delete v[k]?.[c.id];
    if (v.freeze === c.id) delete v.freeze;
    reconcileViewColumn(v, c.id);
  }
  invalidateDB(db, doc);
}
const filterLeaves = (rules = []) => rules.flatMap((x) => x.filters ? filterLeaves(x.filters) : [x]);
function pruneFilters(rules = [], id) {
  const result = [];
  for (const f of rules) {
    if (f.filters) {
      const filters = pruneFilters(f.filters, id);
      if (filters.length) result.push({ ...f, filters });
    } else if (f.col !== id) result.push(f);
  }
  return result;
}
const unaryFilters = [...UNARY_FILTERS];
const activeFilters = activeFilterNodes;
const queryEvaluator = {
  cell,
  display,
  trashed,
  mayMatchFormulaText: (db, id, q) => getFormulaGraph(db).mayMatchText(id, q)
};
const dirtyEdits = /* @__PURE__ */ new Map();
function markDirtyFull(dbId) {
  if (dbId) dirtyEdits.set(dbId, "full");
}
function recordDirtyCell(dbId, p, colId) {
  const cur = dirtyEdits.get(dbId);
  if (cur === "full") return;
  if (!cur) {
    dirtyEdits.set(dbId, { rows: /* @__PURE__ */ new Set([p]), cols: /* @__PURE__ */ new Set([colId]) });
    return;
  }
  cur.rows.add(p);
  cur.cols.add(colId);
  if (cur.rows.size > 64) dirtyEdits.set(dbId, "full");
}
function consumeCellEdits(dbId) {
  const cur = dirtyEdits.get(dbId);
  dirtyEdits.delete(dbId);
  return cur || null;
}
function invalidateRelated(doc, id) {
  for (const dependent of invalidateCrossDatabaseDependents(doc.dbs, id)) {
    invalidateDatabaseIndex(doc.dbs[dependent]);
    markDirtyFull(dependent);
  }
}
function needsTableRefresh(id) {
  return dirtyEdits.get(id) === "full";
}
function invalidateDB(db, doc) {
  if (!db) return;
  markDirtyFull(db.id);
  invalidateFormulaDatabase(db);
  invalidateDatabaseIndex(db);
  if (doc) invalidateRelated(doc, db.id);
}
function matches(doc, p, c, f) {
  if (!c) return false;
  return evaluateFilterMatch(cell(doc, p, c), c, f);
}
function query(doc, db, v, search = "", options = {}) {
  return queryDatabase(doc, db, v, queryEvaluator, { search, ...options });
}
function calculateColumn(doc, db, rows, c, mode = "count") {
  return getTableIndex(db).aggregateColumn(doc, rows, c, mode, queryEvaluator);
}
function getCachedColumnAggregate(db, rows, c, mode = "count") {
  return getTableIndex(db).getCachedAggregate(c.id, mode, rows.length);
}
function setCachedColumnAggregate(db, rows, c, mode, val) {
  getTableIndex(db).setCachedAggregate(c.id, mode, rows.length, val);
}
function groupBy(doc, rows, c, showEmpty = false) {
  return groupRows(doc, rows, c, queryEvaluator, showEmpty);
}
function groupByNested(doc, rows, c, subCol, showEmpty = false) {
  return groupRowsNested(doc, rows, c, subCol, queryEvaluator, showEmpty);
}
function seedCalendar() {
  const now = /* @__PURE__ */ new Date(), today = dayKey(now), dow = now.getDay() || 7;
  const month = (offset) => dayKey(new Date(now.getFullYear(), now.getMonth() + offset, 1, 12));
  return {
    today,
    tomorrow: plusDays(1, now),
    yesterday: plusDays(-1, now),
    next7: plusDays(7, now),
    last7: plusDays(-7, now),
    weekStart: plusDays(1 - dow, now),
    weekEnd: plusDays(7 - dow, now),
    thisMonth: today.slice(0, 7),
    lastMonth: month(-1).slice(0, 7),
    nextMonth: month(1)
  };
}
function isDateRange(value2) {
  return !!value2 && typeof value2 === "object" && "start" in value2 && typeof value2.start === "string" && (!("end" in value2) || value2.end == null || typeof value2.end === "string");
}
function seedDate(value2, c, rules, days) {
  const accepts = (candidate) => rules.every((r) => evaluateFilterMatch(candidate, c, r, days));
  if (accepts(value2)) return value2;
  let lo = "", hi = "", required = false, blank = false;
  const excluded = /* @__PURE__ */ new Set();
  const bound = (value3) => {
    const key = String(value3 ?? "").toLowerCase();
    if (key === "today" || key === "tomorrow" || key === "yesterday") return days[key];
    return ISO_DAY.test(key) && validDay(key) ? key : "";
  };
  for (const rule of rules) {
    const { op } = rule;
    if (op === "empty") {
      blank = true;
      continue;
    }
    let start = "", end = "";
    if (op === "next7") {
      start = days.today;
      end = days.next7;
    } else if (op === "last7") {
      start = days.last7;
      end = days.today;
    } else if (op === "thisWeek") {
      start = days.weekStart;
      end = days.weekEnd;
    } else if (op === "thisMonth") {
      start = days.thisMonth + "-01";
      end = plusDays(-1, days.nextMonth);
    } else if (op === "lastMonth") {
      start = days.lastMonth + "-01";
      end = plusDays(-1, days.thisMonth + "-01");
    } else if (op !== "notEmpty") {
      const key = bound(rule.value);
      if (!key && (op !== "between" || !empty(rule.value))) return;
      if (op === "neq") {
        excluded.add(key);
        continue;
      }
      if (op === "between") {
        start = key;
        end = bound(rule.valueEnd);
        if (!end && !empty(rule.valueEnd)) return;
      } else if (op === "eq") start = end = key;
      else if (op === "gte") start = key;
      else if (op === "lte") end = key;
      else if (op === "gt") start = plusDays(1, key);
      else if (op === "lt") end = plusDays(-1, key);
      else return;
    }
    required = true;
    if (start && (!lo || start > lo)) lo = start;
    if (end && (!hi || end < hi)) hi = end;
  }
  if (!required) return "";
  if (blank || lo && hi && lo > hi) return;
  const within = (d) => d && (!lo || lo <= d) && (!hi || d <= hi);
  const from = within(days.today) ? days.today : lo || hi;
  for (let i = 0; i <= excluded.size; i++) {
    for (const d of i ? [plusDays(i, from), plusDays(-i, from)] : [from]) {
      if (!within(d) || excluded.has(d)) continue;
      if (!accepts(d)) return;
      if (typeof value2 === "string" && value2[10] === "T") return d + value2.slice(10);
      if (isDateRange(value2) && value2.start) {
        const moved = { ...value2, start: d + value2.start.slice(10) };
        if (value2.end) {
          const offset = (Date.parse(d) - Date.parse(value2.start.slice(0, 10))) / 864e5;
          const end = plusDays(offset, value2.end.slice(0, 10));
          if (!end) return d;
          moved.end = end + value2.end.slice(10);
        }
        if (accepts(moved)) return moved;
      }
      return d;
    }
  }
}
function groupValue(doc, c, key) {
  if (c.type === "multi" || c.type === "person") return key ? [String(key)] : [];
  return parseCell(doc, c, key, { add: false });
}
function seedForView(doc, db, v, group, day, baseProps, title = "") {
  const hasBase = baseProps != null;
  const props = hasBase ? clone(baseProps) : {};
  if (hasBase) statusDefaults(db, props);
  const cand = { id: "", db: db.id, title, props };
  const clearVal = (c) => ["multi", "relation", "file", "person"].includes(c.type) ? [] : c.type === "check" ? false : "";
  const excludedByCol = /* @__PURE__ */ new Map();
  const dateRules = /* @__PURE__ */ new Map(), alternatives = [];
  let days;
  const matchesNode = (node) => {
    if (node.filters) {
      return node.logic === "or" ? node.filters.some(matchesNode) : node.filters.every(matchesNode);
    }
    const c = column(db, node.col);
    if (c?.type === "date") return evaluateFilterMatch(props[c.id], c, node, days ??= seedCalendar());
    return !!c && !readOnly.includes(c.type) && matches(doc, cand, c, node);
  };
  function applyNode(node) {
    if (node.filters) {
      if (node.logic === "or") {
        if (node.filters.every((f) => !f.filters) && node.filters.some((f) => column(db, f.col)?.type === "date")) {
          alternatives.push(node);
          return;
        }
        if (hasBase && matchesNode(node)) return;
        if (node.filters[0]) applyNode(node.filters[0]);
        return;
      }
      for (const child of node.filters) applyNode(child);
      return;
    }
    const c = column(db, node.col);
    if (!c || readOnly.includes(c.type) || c.type === "title") return;
    if (c.type === "date") {
      const rules = dateRules.get(c);
      if (rules) rules.push(node);
      else dateRules.set(c, [node]);
      return;
    }
    if (node.op === "checked") {
      props[c.id] = true;
      return;
    }
    if (node.op === "unchecked") {
      if (!hasBase || props[c.id]) props[c.id] = false;
      return;
    }
    if (node.op === "empty") {
      if (!hasBase || !empty(props[c.id]) || c.type === "status") props[c.id] = clearVal(c);
      return;
    }
    if (node.op === "excludes" && ["multi", "relation", "person"].includes(c.type)) {
      const items = props[c.id];
      if (Array.isArray(items)) {
        const drop = new Set([node.value].flat().map((x) => String(x).toLowerCase()));
        props[c.id] = items.filter((x) => !drop.has(String(x).toLowerCase()));
      }
      return;
    }
    if (node.op === "neq" && ["status", "select"].includes(c.type)) {
      const excluded = excludedByCol.get(c.id) ?? /* @__PURE__ */ new Set();
      excluded.add(String(node.value).toLowerCase());
      excludedByCol.set(c.id, excluded);
      return;
    }
    if (node.op === "eq" || node.op === "contains" && ["multi", "relation", "person"].includes(c.type)) {
      if (hasBase && matches(doc, cand, c, node)) return;
      const parsed = Array.isArray(node.value) && (c.type === "person" || c.type === "multi") ? node.value.filter(Boolean) : groupValue(doc, c, node.value);
      const items = props[c.id];
      props[c.id] = Array.isArray(parsed) ? [.../* @__PURE__ */ new Set([...Array.isArray(items) ? items : [], ...parsed])] : parsed;
    }
  }
  applyNode({ logic: v.logic, filters: activeFilters(v.filters) });
  for (const [c, rules] of dateRules) {
    const candidate = seedDate(props[c.id], c, rules, days ??= seedCalendar());
    if (candidate !== void 0) props[c.id] = candidate;
  }
  for (const node of alternatives) {
    if (matchesNode(node)) continue;
    for (const child of node.filters || []) {
      const c = column(db, child.col);
      if (!c || readOnly.includes(c.type) || c.type === "title") continue;
      if (c.type !== "date") {
        applyNode(child);
        break;
      }
      const rules = [...dateRules.get(c) || [], child];
      const candidate = seedDate(props[c.id], c, rules, days ??= seedCalendar());
      if (candidate === void 0) continue;
      props[c.id] = candidate;
      dateRules.set(c, rules);
      break;
    }
  }
  for (const [colId, blocked] of excludedByCol) {
    const c = column(db, colId);
    if (!c || !c.options?.length) continue;
    const current = props[colId] ?? (c.type === "status" ? c.options[0]?.name : "");
    if (current && blocked.has(String(current).toLowerCase())) {
      const allowed = c.options.find((o) => !blocked.has(o.name.toLowerCase()));
      props[colId] = allowed ? allowed.name : "";
    }
  }
  if (v.group && group !== void 0) {
    const c = column(db, v.group);
    if (c && !readOnly.includes(c.type) && c.type !== "title") {
      props[c.id] = groupValue(doc, c, group);
    }
  }
  if (day) {
    const date = v.layout === "calendar" || v.layout === "timeline" ? viewDateColumn(db, v) : column(db, v.date);
    if (date?.type === "date") props[date.id] = day;
  }
  return props;
}
function parseDelimited(text, delimiter = ",") {
  text = text.replace(/^\uFEFF/, "");
  const rows = [];
  let line = [], cell2 = "", quotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quotes && text[i + 1] === '"') {
      cell2 += '"';
      i++;
    } else if (ch === '"' && (quotes || !cell2)) quotes = !quotes;
    else if (ch === delimiter && !quotes) {
      line.push(cell2);
      cell2 = "";
    } else if ((ch === "\r" || ch === "\n") && !quotes) {
      line.push(cell2);
      rows.push(line);
      line = [];
      cell2 = "";
      if (ch === "\r" && text[i + 1] === "\n") i++;
    } else cell2 += ch;
  }
  if (quotes) throw Error("\u5F15\u53F7\u672A\u95ED\u5408");
  if (line.length || cell2 || text.endsWith('""')) rows.push([...line, cell2]);
  return rows;
}
function delimited(rows, sep = ",", safe = false) {
  return rows.map((r) => r.map((cell2) => {
    let s = stringify(cell2);
    if (safe && /^[\s]*[=+@\-\t\r]/.test(s) && !/^[-+]\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return s.includes(sep) || /[\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(sep)).join("\r\n");
}
function inferType(values) {
  const v = values.filter((x) => x?.trim());
  if (!v.length) return "text";
  if (v.every((x) => /^https?:\/\/[^\s]+$/i.test(x))) return "url";
  if (v.every((x) => /^(true|false|是|否|yes|no|✓|☑|☐)$/i.test(x))) return "check";
  if (v.every((x) => /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(normalizeDateText(x)))) return "date";
  if (v.every((x) => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(x) && x.length < 16)) return "number";
  return "text";
}
function validateDoc(input) {
  function bad() {
    throw Error("\u5DE5\u4F5C\u533A\u6587\u4EF6\u683C\u5F0F\u4E0D\u6B63\u786E");
  }
  const okId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id) && !["__proto__", "prototype", "constructor"].includes(id);
  const validRules = (list, depth = 0) => depth <= 3 && Array.isArray(list) && list.every((f) => f && (f.filters ? validRules(f.filters, depth + 1) : okId(f.col) && typeof f.op === "string"));
  if (!input || typeof input !== "object" || !("schema" in input) || input.schema !== 1 || !("pages" in input) || !input.pages || typeof input.pages !== "object" || !("dbs" in input) || !input.dbs || typeof input.dbs !== "object" || !("favorites" in input) || !Array.isArray(input.favorites)) bad();
  const doc = input;
  for (const [id, p] of Object.entries(doc.pages)) {
    if (!p || !okId(id) || p.id !== id || typeof p.title !== "string" || !Array.isArray(p.blocks) || !p.props) bad();
    for (const b of p.blocks) {
      if (!b || !okId(b.id) || typeof b.type !== "string") bad();
      if (b.type === "database") {
        if (!Array.isArray(b.views) || !b.views.length) bad();
        for (const v of b.views) if (!v || !okId(v.id) || !has(layouts, v.layout) || !Array.isArray(v.hidden) || !validRules(v.filters) || !Array.isArray(v.sorts)) bad();
      }
      if (b.type === "table") {
        const { cells, widths } = b;
        if (!Array.isArray(cells) || !cells.length || !Array.isArray(widths) || !widths.length || !cells.every((row2) => Array.isArray(row2) && row2.length === widths.length && row2.every((v) => typeof v === "string"))) bad();
        if (b.merges) {
          if (!Array.isArray(b.merges)) bad();
          spanIndex({ cells, merges: b.merges });
        }
      }
    }
    if (p.parent && ancestors(doc, p.parent).some((a) => a.id === p.id)) bad();
  }
  for (const [id, db] of Object.entries(doc.dbs)) {
    if (!db || !okId(id) || db.id !== id || !Array.isArray(db.order) || !Array.isArray(db.templates) || !Array.isArray(db.columns) || !db.columns.some((c) => c.type === "title")) bad();
    for (const c of db.columns) if (!c || !okId(c.id) || !has(types, c.type) || !Array.isArray(c.options) || typeof c.name !== "string") bad();
  }
  return doc;
}
export {activeDatabase, activeFilters, activeRelationTarget, allViews, ancestors, applyMultiDelta, assignablePerson, block, blockRemoval, blockSubtreeEnd, blockTrees, blockingDatabase, calculate, calculateColumn, canIndentTrees, canMergeBlocks, cell, children, clamp, clockPart, clone, col, colors, column, consumeCellEdits, copyPage, createDB, crossesMidnight, dayKey, dayRange, delimited, display, duplicateTrees, empty, escapeText, extractTrees, filterLeaves, getCachedColumnAggregate, groupBy, groupByNested, groupValue, has, importedCaption, indentTrees, inferType, insertColumn, invalidateDB, layouts, markdownFence, matches, mirrorOccupied, movePage, moveTo, needsTableRefresh, newPage, newView, normalizeColumnGroups, normalizeDateText, orderChildren, pageSearchText, pages, parseCell, parseDelimited, parsePersonCell, personMatcher, plusDays, productName, pruneFilters, purgeDatabase, purgePage, query, readOnly, reconcileViewColumn, recordTree, referencedTables, remapLanes, removeColumn, renameOption, reorderList, restoreDatabase, restorePage, restoreParent, reversedRange, row, safeURL, same, sameBlockSlot, searchTarget, seedForView, setCachedColumnAggregate, setCell, setRecordParent, setViewGroup, shiftBlockSubtree, shiftSelectedBlocks, sourceBlock, splicePastedBlocks, stringify, stripHtmlToText, tagTypes, trashDatabase, trashDetachedTable, trashPage, trashed, types, uid, unaryFilters, validateDoc, value, viewDateColumn, visibleCols, visibleLabel, windowTitle, workspace, workspaceName}
