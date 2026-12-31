// Auto-generated from web/properties.ts by ops/web-build.ts. Do not edit directly.
import {S, change, title, viewOwner, afterPageSave} from './state.js'
import {activeDatabase, activeRelationTarget, assignablePerson, personMatcher, cell, value, display, col, column, readOnly, tagTypes, colors, empty, uid, stringify, types, parseCell, setCell, mirrorOccupied, renameOption, removeColumn, reconcileViewColumn, allViews, dayRange, dayKey, plusDays, safeURL, clone, clamp, trashed, sourceBlock, row, filterLeaves, pruneFilters, insertColumn, invalidateDB, same, applyMultiDelta, reorderList} from './model.js'
import {resolveFileDestination} from './uploads.js'
import {filteredView} from './view-filters.js'
import {clockPart, reversedRange} from './calendar-range.js'
import {compileFormula, analyzeFormula, renameFormulaReferences, functionCatalog, inspectFormulaCaret} from './formula.js'
import {$, h, div, span, btn, ib, grow, icon, input, field, select, checkbox, pageIcon, tag, item, label, line, note, toggle, modal, modalHead, closeModal, pop, dismiss, pos, confirmAction, toast, copyText, L, pref, stop, submenu} from './ui.js'
import {mediaPicker, mediaKind, previewNode, fileList, lightbox, sendFiles} from './media.js'
function makeTextarea(props) {
  const el = h("textarea", props);
  if (!(el instanceof HTMLTextAreaElement)) throw new TypeError("Expected textarea element");
  return el;
}
function toMediaAnchor(r) {
  if (typeof DOMRectReadOnly !== "undefined" && r instanceof DOMRectReadOnly) return r;
  const snapshot = { x: r.left, y: r.top, top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  return { ...snapshot, toJSON: () => snapshot };
}
const typeName = (type) => L(...types[type]);
const glyphs = ["page", "text", "star", "pin", "calendar", "clock", "status", "checkSquare", "person", "mail", "link", "clip", "hash", "table", "folder", "flag", "bulb", "sparkles"];
const typeIcon = (c, size = 16) => icon(typeof c !== "string" && c.glyph && glyphs.includes(c.glyph) ? c.glyph : types[typeof c === "string" ? c : c.type]?.[2] || "text", size);
const labelFor = (c, name) => tag(name, c?.options?.find((x) => x.name === name)?.color || "gray", c?.type === "status");
function isChoiceColumn(c) {
  return tagTypes.includes(c.type) && Array.isArray(c.options);
}
function cleanOrder(db, v) {
  const ids = new Set(db.columns.map((c) => c.id));
  if (v.columnOrder) v.columnOrder = [...new Set(v.columnOrder.filter((id) => ids.has(id)))];
  const titleId = db.columns.find((c) => c.type === "title")?.id;
  if (titleId) ids.delete(titleId);
  v.hidden = [...new Set(v.hidden.filter((id) => ids.has(id)))];
}
const viewChange = (ctx, fn, why) => change(why || ctx.db.title || title(ctx.p), () => {
  const schema = JSON.stringify(ctx.db.columns), order = ctx.v?.columnOrder, hidden = ctx.v?.hidden;
  fn();
  if (ctx.v && (ctx.v.columnOrder !== order || ctx.v.hidden !== hidden)) cleanOrder(ctx.db, ctx.v);
  if (schema !== JSON.stringify(ctx.db.columns)) invalidateDB(ctx.db, S.doc);
}, "db:" + ctx.db.id, ctx.p);
function canWritePage(p) {
  if (!p || p.locked) return false;
  if (!S.team) return true;
  if (S.team.info.roles[p.id] == null && S.base?.pages[p.id]) return false;
  return !S.team.public && S.team.canEdit(p);
}
function canConfigure(db) {
  const source = db && S.doc?.pages[db.page];
  if (!db || !source || db.trash || db.locked || !canWritePage(source) || trashed(S.doc, source)) return false;
  if (S.team && S.team.info.dbRoles[db.id] == null && S.base?.dbs[db.id]) return false;
  const check = { db, p: source, configLocked: false };
  S.team?.configureDB(check);
  return !check.configLocked && (!S.team || S.team.role(source) >= 4);
}
function schemaScope(db, c, mode) {
  const pages = /* @__PURE__ */ Object.create(null);
  if (!S.doc || !c && mode !== "insert") return null;
  const replace = mode !== "insert" && !!c;
  if (replace && c.mirror && !canConfigure(c.target ? S.doc.dbs[c.target] : void 0)) return null;
  for (const p of Object.values(S.doc.pages)) {
    const writable = canWritePage(p);
    if (writable && (!S.team || S.team.role(p) >= 4)) {
      pages[p.id] = p;
      continue;
    }
    if (p.db === db.id) {
      if (writable) pages[p.id] = { ...p, blocks: [] };
      else if (replace && typeof mode === "object") {
        const value2 = p.props[c.id];
        if (value2 === mode.option || Array.isArray(value2) && value2.includes(mode.option)) return null;
      } else if (replace) {
        const value2 = p.props[c.id];
        const blankDate = c.type === "date" && typeof value2 === "object" && (!value2 || !("start" in value2 && value2.start) && !("end" in value2 && value2.end));
        const retired = mode === "person" && (p.template || trashed(S.doc, p));
        if (!retired && !empty(value2) && !blankDate && !(c.type === "check" && value2 === false)) return null;
      }
    }
    if (replace) for (const b of p.blocks) {
      if (b.db !== db.id) continue;
      if (mode === "remove" && b.linked && S.team && S.team.role(p) < 4) continue;
      for (const v of b.views || []) {
        if (typeof mode === "object") {
          const predicates = [...filterLeaves(v.filters), ...v.colors || []];
          if (predicates.some((f) => f.col === c.id && f.value === mode.option)) return null;
          continue;
        }
        if ([v.group, v.subGroup, v.date, v.chartValue, v.preview].includes(c.id) || v.sorts?.some((s) => s.col === c.id)) return null;
        const rules = [...filterLeaves(v.filters), ...v.colors || []];
        if (rules.some((f) => f.col === c.id && !(mode === "text" && ["select", "status"].includes(c.type) && ["eq", "neq", "empty", "notEmpty"].includes(f.op || "")))) return null;
      }
    }
  }
  return { ...S.doc, pages };
}
function liveConfig(ctx, colId) {
  let mounted;
  if (!S.doc) return null;
  const p = S.doc.pages[ctx.p.id], db = S.doc.dbs[ctx.db.id];
  if (!canWritePage(p) || trashed(S.doc, p) || !canConfigure(db)) return null;
  if (ctx.detail === true) {
    if (p.db !== db.id || p.id !== S.pageId && p.id !== S.peekId) return null;
    mounted = ctx;
  } else {
    const current = S.context?.(ctx.b.id);
    if (!current?.root.isConnected || current.p !== p || current.db !== db || current.v.id !== ctx.v.id || current.filterUser !== ctx.filterUser || S.team && S.team.role(p) < 4) return null;
    mounted = current;
  }
  const c = colId != null ? column(db, colId) ?? null : null;
  if (colId != null && (!c || S.team?.columnLocked(mounted, c))) return null;
  return { ctx: { ...mounted, p, db }, c };
}
function viewEditor(ctx) {
  const ownsView = viewOwner();
  return (update) => {
    const live = ownsView() && !ctx.configLocked ? liveConfig(ctx, null)?.ctx : null;
    if (!live || live.detail || live.configLocked || live.b.hideTitle !== ctx.b.hideTitle || live.db.page !== ctx.db.page || live.db.subitems !== ctx.db.subitems || live.v !== ctx.v && !same(live.v, ctx.v) || live.db.columns !== ctx.db.columns && !same(live.db.columns, ctx.db.columns)) {
      dismiss();
      toast(L("\u89C6\u56FE\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672C\u6B21\u672A\u4FDD\u5B58\u3002\u8BF7\u91CD\u65B0\u6253\u5F00\u8BBE\u7F6E\u3002", "The view or permissions changed. Reopen settings and try again."));
      return;
    }
    let applied = false;
    viewChange(live, () => {
      update(live);
      applied = true;
    });
    if (!applied) return;
    ctx = live;
    return live;
  };
}
function addChartMeasure(edit) {
  let created = "";
  const live = edit(({ db, v }) => {
    const next = col("number", uniqueName(db, L("\u6570\u503C", "Value")));
    db.columns.push(next);
    created = v.chartValue = next.id;
    v.chartAgg = "sum";
  });
  if (!live || !created) return;
  afterPageSave(
    live.p.id,
    (p) => !!p.blocks.find((block) => block.id === live.b.id && block.db === live.db.id)?.views?.some((view) => view.id === live.v.id && view.chartValue === created),
    () => toast(L("\u5DF2\u65B0\u5EFA\u6570\u503C\u5217\u5E76\u8BBE\u4E3A\u7EDF\u8BA1\u503C", "Added number property for chart"))
  );
  return live;
}
function runConfig(ctx, colId, fn, mode) {
  const resolved = liveConfig(ctx, colId), before = colId != null ? column(ctx.db, colId) : null;
  const liveCol = resolved?.c ?? null;
  if (!resolved || colId != null && (!before || !liveCol || ["name", "type", "target", "mirror", "description", "glyph"].some((k) => before[k] !== liveCol[k]))) {
    toast(L("\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u83DC\u5355", "Database or permissions changed. Reopen the menu."));
    return null;
  }
  const scoped = mode ? schemaScope(resolved.ctx.db, resolved.c, mode) : "";
  if (mode && !scoped) {
    toast(typeof mode === "object" ? L("\u53EA\u8BFB\u8BB0\u5F55\u6216\u7B5B\u9009\u6761\u4EF6\u4ECD\u5728\u4F7F\u7528\u8FD9\u4E2A\u9009\u9879\uFF0C\u672A\u4FEE\u6539\u3002", "A read-only record or filter still uses this option. Nothing changed.") : L("\u65E0\u6CD5\u5B8C\u6574\u66F4\u65B0\u6B64\u5C5E\u6027\uFF0C\u8BF7\u68C0\u67E5\u6743\u9650\u548C\u89C6\u56FE\u8BBE\u7F6E", "Check permissions and view settings before changing this property."));
    return null;
  }
  viewChange(resolved.ctx, () => fn(resolved.ctx, resolved.c, scoped));
  return resolved;
}
function insertColumnWritable(scoped, db, next, near, after = true) {
  for (const v of allViews(scoped, db)) cleanOrder(db, v);
  insertColumn(scoped, db, next, near, after);
}
function recordChange(ctx, source, order, fn, edit) {
  const { db } = ctx;
  if (ctx.locked || !S.doc || S.doc.dbs[db.id] !== db || db.trash || S.doc.pages[ctx.p.id] !== ctx.p) return;
  if (source && (S.doc.pages[source.id] !== source || source.db !== db.id || source.locked || source.trash)) return;
  if (S.team) {
    const role = S.team.info.dbRoles[db.id] ?? (S.team.public ? 0 : 5);
    if (ctx.access !== S.team.access || role < 3 || S.team.role(ctx.p) < 1 || source && !S.team.canEdit(source))
      return toast(L("\u5F53\u524D\u6743\u9650\u65E0\u6CD5\u4FEE\u6539\u8BB0\u5F55", "You cannot edit this record"));
    if (order && db.locked && role < 5) return toast(L("\u6570\u636E\u5E93\u5DF2\u9501\u5B9A", "Database is locked"));
  }
  const loaded = edit === "date" && source && !order && !S.team?.bodyPending?.(source.id) && !S.team?.bodyPending?.(ctx.p.id);
  change(db.title || title(ctx.p), fn, "db:" + db.id, null, "", loaded ? "loaded" : "workspace");
}
function uniqueName(db, desired, ignore) {
  let s = desired, n = 2;
  while (db.columns.some((c) => c !== ignore && c.name === s)) s = desired + " " + n++;
  return s;
}
function dateLabel(raw, c) {
  if (!raw) return "";
  return dayRange(raw).filter(Boolean).map((part) => {
    const str = String(part);
    const clock = clockPart(str);
    const moment = new Date(str.slice(0, 10) + (clock || "T00:00:00"));
    if (isNaN(+moment)) return str;
    const timed = clock.startsWith("T");
    const lang = L("zh-CN", "en-US");
    const fmt = c?.dateFormat || "long";
    const key = dayKey(moment);
    let text = fmt === "short" ? key : moment.toLocaleDateString(lang, { year: "numeric", month: "short", day: "numeric" });
    if (fmt === "relative") text = key === dayKey() ? L("\u4ECA\u5929", "Today") : key === plusDays(1) ? L("\u660E\u5929", "Tomorrow") : key === plusDays(-1) ? L("\u6628\u5929", "Yesterday") : text;
    if (timed) text += " " + moment.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hour12: false });
    return text;
  }).join(" \u2192 ");
}
function linkNode(v, type) {
  const url = type === "url" ? safeURL(v) : type === "email" ? "mailto:" + encodeURIComponent(v) : "tel:" + v.replace(/[^\d+]/g, "");
  if (!url) return span("cell-text", v);
  let content = v;
  if (type === "url") {
    const u = new URL(url);
    const path = (u.pathname === "/" && !u.search ? "" : u.pathname) + u.search + u.hash;
    const short = path.length > 17 ? path.slice(0, 4) + "\u2026" + path.slice(-6) : path;
    content = [span("url-domain", u.hostname.replace(/^www\./, "")), span("url-path", short)];
  }
  return h("a", { class: "data-url truncate", href: url, target: "_blank", rel: "noopener noreferrer", "data-tip": v, onclick: (e) => e.stopPropagation() }, content);
}
function formatNumber(v, c) {
  if (typeof v !== "number") return stringify(v);
  const fmt = c?.format || "plain";
  if (fmt === "plain") return String(v);
  const opts = { maximumFractionDigits: 4 };
  if (fmt === "percent") opts.style = "percent";
  if (["CNY", "USD", "EUR", "JPY", "GBP"].includes(fmt)) {
    opts.style = "currency";
    opts.currency = fmt;
  }
  const formatter = new Intl.NumberFormat(L("zh-CN", "en-US"), opts);
  const text = formatter.format(v === 0 ? 0 : v);
  return v < 0 && v > -1 && !/[1-9]/.test(text) ? formatter.format(0) : text;
}
const stringValues = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const mediaValues = (v) => Array.isArray(v) && v.every((x) => x && typeof x === "object");
function cellContent(ctx, p, c, options = {}) {
  const doc = S.doc;
  if (!doc) return null;
  const v = options.hasVal ? options.val : cell(doc, p, c);
  if (c.type === "title") {
    const open = () => ctx.detail !== true && (ctx.root?.classList.contains("selecting-rows") && matchMedia("(max-width:680px), (pointer:coarse)").matches ? ctx.select(p) : ctx.open(p));
    return [
      ctx.v?.showPageIcon === false ? null : btn(pageIcon(p, 18), null, open, "row-icon", L("\u6253\u5F00\u9875\u9762", "Open page")),
      span("row-name cell-text" + (p.title ? "" : " dim-text"), title(p)),
      !options.plain ? btn("panelRight", L("\u6253\u5F00", "OPEN"), open, "open-row", L("\u5728\u9875\u9762\u4E2D\u6253\u5F00", "Open as page"), 13) : null
    ];
  }
  if (c.type === "check") {
    const tick = checkbox(v, (next) => {
      if (!ctx.locked && !p.locked && !S.team?.columnLocked(ctx, c)) commit(ctx, [p], c, next);
    }, c.name);
    tick.disabled = !!(p.locked || ctx.locked || S.team?.columnLocked(ctx, c));
    return tick;
  }
  if (empty(v)) return options.placeholder ? span("empty-value", L("\u7A7A", "Empty")) : null;
  if (c.type === "person" && stringValues(v)) return v.map((id) => tag(globalThis.boundlessName?.(id) || "\u6210\u5458", "blue"));
  if (tagTypes.includes(c.type)) return (Array.isArray(v) ? v : [v]).map((x) => labelFor(c, x));
  if (c.type === "file" && mediaValues(v)) {
    return v.map((m, i) => {
      const kind = mediaKind(m);
      const content = kind === "image" ? previewNode(m, "image", { thumb: true }) : [icon(kind === "file" ? "clip" : kind, 15), span("truncate", m.name)];
      return btn(null, content, (_e, t) => lightbox(v, i, kind, $("img", t)), "file-chip", m.name);
    });
  }
  if (c.type === "relation" && stringValues(v)) {
    return v.map((id) => doc.pages[id]).filter((x) => !trashed(S.doc, x)).map((x) => btn(pageIcon(x, 16), title(x), () => S.openRow(x), "rel-chip"));
  }
  if (["url", "email", "phone"].includes(c.type)) return linkNode(stringify(v), c.type);
  if (["date", "created", "updated"].includes(c.type)) return span("cell-text", dateLabel(v, c));
  if (typeof v === "number") {
    const num = span("number-value", formatNumber(v, c));
    if (c.style === "bar" || c.style === "ring") {
      const pct = clamp(v / Number(c.max || 100) * 100, 0, 100);
      return [num, h("span", { class: "value-" + c.style + " color-" + (c.color || "green"), style: { background: c.style === "ring" ? "conic-gradient(var(--ink) " + pct + "%, var(--active) 0)" : "linear-gradient(to right,var(--ink) " + pct + "%, var(--active) 0)" } })];
    }
    return num;
  }
  if (typeof v === "boolean") return icon(v ? "checkSquare" : "square", 16);
  const text = stringify(v);
  if (["formula", "rollup"].includes(c.type) && text.startsWith("\u26A0 ")) return span("cell-text danger", icon("alert", 15), " ", text.slice(2));
  return span("cell-text", text);
}
function selectionChanged() {
  toast(L("\u6240\u9009\u8BB0\u5F55\u5DF2\u53D8\u66F4\uFF0C\u672C\u6B21\u672A\u4FDD\u5B58\u3002\u8BF7\u91CD\u65B0\u9009\u62E9\u8BB0\u5F55\u3002", "The selection changed. Nothing was saved. Select the records again."));
}
function writableSource(doc, db) {
  const source = doc.pages[db.page], team = S.team;
  if (!source || db.trash || trashed(doc, source)) return false;
  if (!team) return !source.locked;
  const role = team.role(source);
  return role >= 3 && (team.info.dbRoles[db.id] ?? (team.public || S.base?.dbs[db.id] ? 0 : 5)) >= 3 && !(source.locked && (role >= 4 || team.info.pageLocks?.[source.id]));
}
function canEditMirror(doc, c, id) {
  if (c.type !== "relation" || !c.mirror) return true;
  const db = c.target ? doc.dbs[c.target] : void 0;
  const back = column(db, c.mirror);
  if (!db || back?.type !== "relation" || !writableSource(doc, db) || S.team?.columnLocked({ db }, back)) return false;
  if (id === void 0) return true;
  const target = doc.pages[id];
  return !!target && target.db === db.id && !target.template && !target.locked && !trashed(doc, target) && (!S.team || S.team.canEdit(target));
}
function canSetRelation(doc, c, record, value2) {
  if (c.type !== "relation") return true;
  if (Array.isArray(value2) && (c.single && value2.length > 1 || value2.some((id) => !activeRelationTarget(doc, c, id)))) return false;
  if (!Array.isArray(value2) && !empty(value2)) return false;
  if (!c.mirror || record?.template) return true;
  if (!canEditMirror(doc, c)) return false;
  const prev = record?.props[c.id], after = new Set(Array.isArray(value2) ? value2 : []);
  for (const id of /* @__PURE__ */ new Set([...Array.isArray(prev) ? prev : [], ...after])) {
    const linked = doc.pages[id]?.props[c.mirror];
    const has = !!record && Array.isArray(linked) && linked.includes(record.id);
    if (after.has(id) && !has && mirrorOccupied(doc, c, id, record?.id)) return false;
    if (after.has(id) !== has && !canEditMirror(doc, c, id)) return false;
  }
  return true;
}
function commit(ctx, rows, c, v, after) {
  if (ctx.locked || readOnly.includes(c.type) || S.team?.columnLocked(ctx, c)) return;
  const doc = S.doc;
  if (!doc) return;
  const db = doc.dbs[ctx.db.id], current = column(db, c.id);
  if (!db || !current || current.type !== c.type || !writableSource(doc, db)) return selectionChanged();
  rows = rows.map((r) => doc.pages[r.id]);
  if (rows.some((r) => !r || r.db !== db.id || trashed(doc, r) || !canSetRelation(doc, current, r, v))) return selectionChanged();
  c = current;
  const hint = { type: "db", db: ctx.db.id, kind: "cell", rows, colId: c.id, delta: !after && rows.length === 1 && c.type !== "relation", multiDelta: !after && rows.length <= 200 && c.type !== "relation" };
  change(c.name, () => {
    for (const p of rows) if (!p.locked) setCell(doc, p, c, clone(v));
    after?.();
  }, hint, rows[0]);
}
function pickerCells(ctx, rows, c) {
  const { doc, team } = S;
  if (!doc || !rows.length || ctx.locked) return null;
  const db = doc.dbs[ctx.db.id], host = doc.pages[ctx.p.id], current = column(db, c.id);
  if (!db || trashed(doc, host) || !writableSource(doc, db) || !current || current.type !== c.type || current.target !== c.target || current.mirror !== c.mirror || current.single !== c.single || team?.columnLocked(ctx, current)) return null;
  if (ctx.detail) {
    if (host.db !== db.id || host.id !== S.pageId && host.id !== S.peekId) return null;
  } else {
    const mounted = S.context?.(ctx.b.id);
    if (!mounted?.root.isConnected || mounted.p !== host || mounted.db !== db || mounted.locked || mounted.v.id !== ctx.v.id || mounted.filterUser !== ctx.filterUser) return null;
  }
  if (team && team.role(host) < (!ctx.detail && ctx.b.linked ? 1 : 3)) return null;
  const records = rows.map((r) => doc.pages[r.id]);
  if (records.some((p) => !p || p.db !== db.id || trashed(doc, p) || p.locked || team && !team.canEdit(p))) return null;
  return { doc, db, records, current };
}
function commitMulti(ctx, rows, c, added = [], removed = [], before) {
  const live = pickerCells(ctx, rows, c);
  if (!live) return selectionChanged();
  const { doc, db, records, current } = live;
  if (current.type === "person" && S.team && added.some((id) => !S.team?.info.people?.some((u) => u.id === id && !u.disabled && u.kind !== "anonymous"))) return selectionChanged();
  const edits = [];
  for (const rec of records) {
    const existing = cell(doc, rec, current) || [];
    if (!stringValues(existing)) return selectionChanged();
    const next = applyMultiDelta(existing, added, removed);
    if (!canSetRelation(doc, current, rec, next)) return selectionChanged();
    if (!same(existing, next)) edits.push({ rec, next });
  }
  if (!before && !edits.length) return;
  change(current.name, () => {
    before?.();
    for (const { rec, next } of edits) setCell(doc, rec, current, next);
  }, "db:" + db.id, records[0]);
}
function optionEdit(ctx, c, option, target, back) {
  const r = pos(target), owns = viewOwner(), original = clone(option);
  const name = input(original.name, L("\u9009\u9879\u540D\u79F0", "Option name"), null, { onkeydown: (e) => {
    if (e.key === "Enter") {
      stop(e);
      save();
    }
  } });
  const apply = (next, color) => {
    const current = owns() ? liveConfig(ctx, c.id)?.c : null;
    const found = current?.options?.find((o) => o.name === original.name);
    if (!current || !found || !same(found, original)) return selectionChanged();
    if (next && next !== original.name && current.options?.some((o) => o.name === next)) return toast(L("\u5DF2\u6709\u76F8\u540C\u540D\u79F0", "Name already exists"));
    dismiss();
    if (next === original.name) {
      if (color) runConfig(ctx, c.id, () => {
        found.color = color;
      });
    } else {
      const applied = runConfig(ctx, c.id, (live, col2, scoped) => {
        if (color) found.color = color;
        renameOption(scoped, live.db, col2, original.name, next);
      }, { option: original.name });
      if (!applied) return;
    }
    back?.();
  };
  const save = () => {
    if (name.value.trim()) apply(name.value.trim());
  };
  pop(r, [
    div("pad row", name, ib("check", L("\u4FDD\u5B58", "Save"), save)),
    line(),
    label(L("\u989C\u8272", "Color")),
    colors.map((color, i) => item(
      span("swatch color-" + color),
      L(["\u7070\u8272", "\u68D5\u8272", "\u6A59\u8272", "\u9EC4\u8272", "\u7EFF\u8272", "\u84DD\u8272", "\u7D2B\u8272", "\u7C89\u8272", "\u7EA2\u8272"][i], color[0].toUpperCase() + color.slice(1)),
      () => apply(name.value.trim() || original.name, color),
      original.color === color ? icon("check", 15) : null
    )),
    line(),
    item("trash", L("\u5220\u9664\u9009\u9879", "Delete option"), () => confirmAction(
      L("\u5220\u9664\u9009\u9879\uFF1F", "Delete option?"),
      L("\u6240\u6709\u4F7F\u7528\u6B64\u9009\u9879\u7684\u8BB0\u5F55\u90FD\u4F1A\u66F4\u65B0\u3002", "This will update every page using this option."),
      () => apply(""),
      L("\u5220\u9664", "Delete"),
      true
    ), null, "danger")
  ], { width: 214, focus: name, select: true });
}
function bindCellPicker(panel, ctx, rows, c) {
  if (!panel || ctx.v?.layout !== "table" || !ctx.b || rows.length !== 1) return;
  panel.cellOrigin = { block: ctx.b.id, db: ctx.db.id, view: ctx.v.id, row: rows[0].id, col: c.id, type: c.type };
  panel.addEventListener("click", (e) => {
    if (panel !== $("#pop > .popover")) stop(e);
  }, true);
}
function tagsPicker(ctx, rows, c, target, initial = "") {
  const r = pos(target), multi = c.type === "multi";
  const selected = () => {
    const live = pickerCells(ctx, rows, c);
    const value2 = live && cell(live.doc, live.records[0], live.current);
    if (multi) return stringValues(value2) ? [...value2] : [];
    return typeof value2 === "string" && value2 ? [value2] : [];
  };
  const chips = div("chosen-tags");
  const results = div("menu-scroll");
  const text = input(initial, L("\u641C\u7D22\u6216\u521B\u5EFA\u2026", "Search or create\u2026"), draw, { class: "tag-input", onkeydown: (e) => {
    if (e.key === "Backspace" && !text.value) {
      const last = selected().at(-1);
      if (last !== void 0) {
        stop(e);
        choose(last, true);
      }
    }
    if (e.key === "Enter" && !e.isComposing) {
      stop(e);
      ($(".current", results) || $(".tag-option", results))?.click();
    }
  } });
  const reopen = () => tagsPicker(ctx, rows, c, r);
  function choose(name, remove = false, newName = false) {
    const live = pickerCells(ctx, rows, c);
    if (!live || !isChoiceColumn(live.current)) return selectionChanged();
    const current = live.current;
    const found = current.options.find((o) => newName ? o.name.toLowerCase() === name.toLowerCase() : o.name === name);
    if (newName && found) name = found.name;
    if (newName && !found && (ctx.configLocked || !liveConfig(ctx, c.id))) return selectionChanged();
    if (!newName && name && !remove && !found) return selectionChanged();
    const addOption2 = newName && !found ? () => {
      current.options.push({ name, color: colors[(current.options.length + 4) % colors.length] });
      invalidateDB(live.db, live.doc);
    } : null;
    if (!multi) {
      dismiss();
      commit(ctx, rows, c, remove ? "" : name, addOption2);
      return;
    }
    commitMulti(ctx, rows, c, remove ? [] : [name], remove ? [name] : [], addOption2);
    text.value = "";
    draw();
    text.focus();
  }
  function draw() {
    const live = pickerCells(ctx, rows, c);
    if (!live || !isChoiceColumn(live.current)) return;
    const current = live.current;
    const q = text.value.trim().toLowerCase(), items = selected();
    chips.replaceChildren(...items.map((name) => {
      const chip = labelFor(current, name);
      chip.append(ib("x", L("\u79FB\u9664", "Remove"), () => choose(name, true), "tiny", 12));
      return chip;
    }));
    results.replaceChildren(label(L("\u9009\u62E9\u9009\u9879\u6216\u521B\u5EFA\u4E00\u4E2A", "Select an option or create one")));
    for (const o of current.options.filter((o2) => o2.name.toLowerCase().includes(q))) {
      const checked = items.includes(o.name);
      const option = item(null, labelFor(current, o.name), () => choose(o.name, multi && checked), checked ? icon("check", 15) : null, "tag-option keep");
      const handle = ib("more", L("\u7F16\u8F91\u9009\u9879", "Edit option"), (_e, t) => optionEdit(ctx, current, o, t, reopen), "tiny", 16);
      results.append(div("option-line", option, !ctx.configLocked ? handle : null));
    }
    if (q && !current.options.some((o) => o.name.toLowerCase() === q) && !ctx.configLocked) {
      results.append(item("plus", [span("", L("\u65B0\u5EFA", "Create")), tag(text.value.trim(), colors[(current.options.length + 4) % colors.length])], () => choose(text.value.trim(), false, true), null, "tag-option keep"));
    }
    if (!multi && items.length) results.append(item("x", L("\u6E05\u7A7A", "Clear"), () => choose("", true), null, "keep"));
    $(".tag-option", results)?.classList.add("current");
  }
  draw();
  const panel = pop(r, [div("tag-top", chips, text), results], { over: true, width: Math.max(260, Math.min(450, r.width + 25)), focus: text, cls: "tag-menu", sheet: true });
  bindCellPicker(panel, ctx, rows, c);
}
function relationPicker(ctx, rows, c, target) {
  const r = pos(target), destination = c.target && S.doc?.dbs[c.target];
  if (!destination) return toast(L("\u8BF7\u5728\u5C5E\u6027\u8BBE\u7F6E\u4E2D\u9009\u62E9\u76EE\u6807\u6570\u636E\u5E93\u3002", "Choose a database in property settings."));
  const destId = destination.id;
  const resolve = () => {
    const live = pickerCells(ctx, rows, c);
    if (!live || live.current.target !== destId) return null;
    const dest = live.doc.dbs[destId];
    if (!dest || dest.trash || trashed(live.doc, live.doc.pages[dest.page])) return null;
    const exclusive = !!live.current.mirror && column(dest, live.current.mirror)?.single;
    const canCreate = (!exclusive || live.records.length === 1) && !dest.locked && writableSource(live.doc, dest) && canEditMirror(live.doc, live.current) && (!live.current.single || live.records.every((p) => canSetRelation(live.doc, live.current, p, [])));
    return { ...live, dest, canCreate };
  };
  const list = div("menu-scroll"), query = input("", L("\u641C\u7D22\u6216\u65B0\u5EFA\u9875\u9762\u2026", "Search or create page\u2026"), draw, { onkeydown: (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      stop(e);
      ($(".current", list) || $(".item", list))?.click();
    }
  } });
  function draw() {
    const live = resolve();
    if (!live) {
      list.replaceChildren(note(L("\u5173\u8054\u6216\u6743\u9650\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u3002", "The relation or access changed. Reopen the picker.")));
      return;
    }
    const { doc, dest, current, records } = live;
    const selected = cell(doc, records[0], current);
    if (!stringValues(selected)) return;
    const selectedSet = new Set(selected);
    const term = query.value.trim(), lower = term.toLowerCase();
    list.replaceChildren(label(dest.title || title(doc.pages[dest.page])));
    const canClear = records.every((p) => canSetRelation(doc, current, p, []));
    if (!canEditMirror(doc, current) || current.single && !canClear) {
      list.append(note(L("\u4FEE\u6539\u53CC\u5411\u5173\u8054\u9700\u8981\u80FD\u7F16\u8F91\u5BF9\u65B9\u7684\u5173\u8054\u5B57\u6BB5\u3002", "Editing a two-way relation requires write access to the reverse field.")));
      return;
    }
    const MAX_SHOWN = 80;
    let shown = 0, totalMatches = 0;
    const appendCandidate = (id) => {
      const p = doc.pages[id];
      if (!p || p.db !== dest.id || trashed(doc, p) || !canEditMirror(doc, current, id)) return;
      if (!selectedSet.has(id) && current.mirror && column(dest, current.mirror)?.single && (records.length > 1 || mirrorOccupied(doc, current, id, records[0]?.id))) return;
      if (lower && !title(p).toLowerCase().includes(lower)) return;
      totalMatches++;
      if (shown >= MAX_SHOWN) return;
      shown++;
      list.append(item(pageIcon(p), title(p), () => {
        const latest = resolve();
        const target2 = latest?.doc.pages[id];
        if (!latest || !target2 || target2.db !== destId || trashed(latest.doc, target2) || !canEditMirror(latest.doc, latest.current, id)) {
          draw();
          return selectionChanged();
        }
        const removing = selectedSet.has(id);
        if (latest.current.single) commit(ctx, rows, latest.current, removing ? [] : [id]);
        else commitMulti(ctx, rows, latest.current, removing ? [] : [id], removing ? [id] : []);
        if (latest.current.single) dismiss();
        else {
          query.value = "";
          draw();
          query.focus();
        }
      }, selectedSet.has(id) ? icon("check", 15) : null, "keep"));
    };
    for (const id of selected) appendCandidate(id);
    for (let i = 0; i < dest.order.length; i++) {
      const id = dest.order[i];
      if (selectedSet.has(id)) continue;
      appendCandidate(id);
      if (!lower && shown >= MAX_SHOWN) {
        totalMatches = dest.order.length;
        break;
      }
    }
    if (totalMatches > shown) {
      list.append(note(L("\u5DF2\u663E\u793A\u524D " + shown + " \u6761\uFF0C\u5171 " + totalMatches + " \u6761\uFF1B\u8F93\u5165\u5173\u952E\u8BCD\u7CBE\u786E\u5B9A\u4F4D", "Showing first " + shown + " of " + totalMatches + "; type to filter")));
    }
    if (term && live.canCreate) list.append(item("plus", L("\u65B0\u5EFA ", "Create ") + term, () => {
      const latest = resolve();
      if (!latest?.canCreate) return selectionChanged();
      const { doc: doc2, db, records: records2, current: current2, dest: dest2 } = latest;
      change(current2.name, () => {
        const p = row(doc2, dest2, term, {}, {}, S.team?.info);
        for (const rec of records2) {
          const existing = cell(doc2, rec, current2) || [];
          if (stringValues(existing)) setCell(doc2, rec, current2, current2.single ? [p.id] : applyMultiDelta(existing, [p.id]));
        }
      }, "db:" + db.id, records2[0]);
      if (current2.single) dismiss();
      else {
        query.value = "";
        draw();
        query.focus();
      }
    }, null, "keep"));
    if (selected.length && canClear) list.append(item("x", L("\u6E05\u9664\u5173\u8054", "Clear relations"), () => {
      const latest = resolve();
      if (!latest) return selectionChanged();
      commit(ctx, rows, latest.current, []);
    }));
    $(".item", list)?.classList.add("current");
  }
  draw();
  const panel = pop(r, [div("pad", query), list], { over: true, width: 310, focus: query, active: true, sheet: true });
  bindCellPicker(panel, ctx, rows, c);
}
function calendarGrid(date, render, weekStart = 1) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1, 12);
  const offset = (first.getDay() - weekStart + 7) % 7;
  const total = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const n = Math.ceil((offset + total) / 7) * 7;
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(first);
    d.setDate(i - offset + 1);
    return render(d, dayKey(d), d.getMonth() !== date.getMonth());
  });
}
const weekLabels = (start = 1) => Array.from({ length: 7 }, (_, i) => L("\u65E5\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D"[(i + start) % 7], ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][(i + start) % 7]));
const monthText = (date) => date.toLocaleDateString(L("zh-CN", "en-US"), { year: "numeric", month: "long" });
function datePicker(ctx, rows, c, target) {
  if (!S.doc) return;
  const initial = cell(S.doc, rows[0], c);
  let [start, end] = dayRange(initial);
  let timed = clockPart(start).startsWith("T") || clockPart(end).startsWith("T"), range = !!end, endpoint = 0;
  let month = /* @__PURE__ */ new Date((start || dayKey()).slice(0, 10) + "T12:00");
  if (!Number.isFinite(+month)) month = /* @__PURE__ */ new Date();
  let modified = false;
  const caption = span("grow"), cal = div("date-grid");
  const header = div(
    "date-head",
    caption,
    ib("left", L("\u4E0A\u4E2A\u6708", "Previous month"), () => turn(-1), "tiny", 15),
    ib("bullet", L("\u672C\u6708", "This month"), () => {
      month = /* @__PURE__ */ new Date();
      draw();
    }, "tiny", 14),
    ib("right", L("\u4E0B\u4E2A\u6708", "Next month"), () => turn(1), "tiny", 15)
  );
  const props = { onkeydown: (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      stop(e);
      dismiss();
    }
  } };
  const a = input("", "", (v) => {
    start = v;
    modified = true;
    draw();
  }, props);
  const b = input("", "", (v) => {
    end = v;
    modified = true;
    draw();
  }, props);
  a.onfocus = () => endpoint = 0;
  b.onfocus = () => endpoint = 1;
  const dates = div("date-inputs", a);
  let shown, days = [];
  function update() {
    for (const [field2, stamp] of [[a, start], [b, end]]) {
      const clock = clockPart(stamp);
      const type = timed && (!stamp || clock.startsWith("T")) ? "datetime-local" : "date";
      if (field2.type !== type) field2.type = type;
      field2.value = stamp.slice(0, 10) + (type === "date" ? "" : clock.slice(0, 6));
    }
    if (!range) b.remove();
    else if (!b.parentNode) dates.append(b);
    draw();
  }
  function turn(n) {
    month = new Date(month.getFullYear(), month.getMonth() + n, 1);
    draw();
  }
  function pick(key) {
    modified = true;
    const fmt = (old) => key + (old ? old.slice(10) : timed ? "T09:00" : "");
    if (range && endpoint === 1) {
      end = fmt(end);
      if (start && reversedRange(start, end)) [start, end] = [end, start];
      endpoint = 0;
    } else {
      start = fmt(start);
      if (range && (!end || reversedRange(start, end))) end = start;
      endpoint = 1;
    }
    if (!range && !timed) {
      dismiss("escape");
      commit(ctx, rows, c, start);
    } else update();
  }
  function draw() {
    if (shown !== month) {
      shown = month;
      caption.textContent = monthText(month);
      const ws = pref.weekStart === 0 ? 0 : 1;
      days = calendarGrid(month, (d, key, other) => ({
        key,
        button: btn(null, String(d.getDate()), () => pick(key), other ? "day muted-day" : "day", key)
      }), ws);
      cal.replaceChildren(...weekLabels(ws).map((x) => span("weekday", x)), ...days.map((day) => day.button));
    }
    const today = dayKey(), first = start.slice(0, 10), last = end.slice(0, 10);
    for (const { key, button } of days) {
      button.classList.toggle("today", key === today);
      button.classList.toggle("selected", key === first || range && key === last);
      button.classList.toggle("between", range && key > first && key < last);
    }
  }
  const save = (reason) => {
    if (reason === "escape" || !modified) return;
    if (a.validity?.badInput || range && b.validity?.badInput)
      return toast(L("\u65E5\u671F\u8FD8\u6CA1\u586B\u5B8C\u6574\uFF0C\u5DF2\u4FDD\u7559\u539F\u503C", "Incomplete date. Original value kept."));
    if (range && start && end && reversedRange(start, end)) [start, end] = [end, start];
    commit(ctx, rows, c, range && end ? start ? { start, end } : end : start);
  };
  update();
  const panel = pop(
    target,
    [
      dates,
      header,
      cal,
      line(),
      toggle(L("\u7ED3\u675F\u65E5\u671F", "End date"), range, (v) => {
        range = v;
        if (range) {
          start = start || dayKey() + (timed ? "T09:00" : "");
          end = end || start;
          endpoint = 1;
        }
        modified = true;
        update();
      }, "calendar"),
      toggle(L("\u5305\u542B\u65F6\u95F4", "Include time"), timed, (v) => {
        timed = v;
        const fmt = (x) => x.slice(0, 10) + (v ? clockPart(x) || "T09:00" : "");
        start = fmt(start || dayKey());
        end = end ? fmt(end) : "";
        modified = true;
        update();
      }, "clock"),
      line(),
      div(
        "row",
        btn(null, L("\u6E05\u9664", "Clear"), () => {
          dismiss("escape");
          commit(ctx, rows, c, "");
        }, "btn subtle"),
        btn(null, L("\u4ECA\u5929", "Today"), () => pick(dayKey()), "btn subtle"),
        grow(),
        btn(null, L("\u5B8C\u6210", "Done"), () => dismiss(), "btn primary")
      )
    ],
    { width: 285, cls: "date-pop", arrows: false, focus: true, close: save, sheet: true }
  );
  bindCellPicker(panel, ctx, rows, c);
  panel.addEventListener("click", (e) => {
    if (!e.detail || e.defaultPrevented || panel !== $("#pop > .popover")) return;
    const button = e.target instanceof Element ? e.target.closest("button") : null;
    if (button && button !== document.activeElement) button.focus({ preventScroll: true });
  }, true);
}
function fileReceiver(ctx, rows, c) {
  const target = { db: ctx.db.id, page: ctx.p.id, col: c.id, rows: rows.filter((r) => !r.locked).map((r) => r.id) };
  const store = S.store, team = S.team, user = team?.info?.user?.id, workspace = team?.info?.workspace?.id;
  const resolve = () => {
    if (S.store !== store || S.team !== team || team?.ended || team?.info?.user?.id !== user || team?.info?.workspace?.id !== workspace || S.status === "conflict") return;
    const slot = resolveFileDestination(S.doc, target);
    if (!slot) return;
    const { db, p, c: c2, rows: rows2, owner } = slot;
    const live = { ...ctx, db, p, locked: !!(p.locked || owner?.locked) };
    team?.configureDB(live);
    if (live.locked || team?.columnLocked(live, c2) || team && rows2.some((r) => !team.canEdit(r))) return;
    return { live, rows: rows2, c: c2 };
  };
  if (ctx.locked || !resolve()) return;
  return (added, removed) => {
    if (!added.length && !removed) return;
    const slot = resolve();
    if (!slot) {
      if (!team?.ended) toast(L("\u9644\u4EF6\u4F4D\u7F6E\u6216\u6743\u9650\u5DF2\u6539\u53D8\uFF0C\u672A\u4FEE\u6539\u8BB0\u5F55", "Attachment destination or access changed. Record unchanged."));
      return;
    }
    const { live, rows: rows2, c: c2 } = slot, doc = S.doc;
    if (!doc) return;
    const edits = [];
    for (const r of rows2) {
      const files = cell(doc, r, c2);
      if (!mediaValues(files)) return;
      if (!removed) {
        edits.push([r, [...files, ...clone(added)]]);
        continue;
      }
      let occurrence = removed.occurrence;
      const at = files.findIndex((f) => same(f, removed.file) && occurrence-- === 0);
      if (at >= 0) edits.push([r, files.filter((_, i) => i !== at)]);
    }
    if (!edits.length) return;
    if (edits.length === 1) return commit(live, [edits[0][0]], c2, edits[0][1]);
    const hint = { type: "db", db: live.db.id, kind: "cell", rows: edits.map(([r]) => r), colId: c2.id, multiDelta: edits.length <= 200 };
    change(c2.name, () => {
      for (const [r, value2] of edits) setCell(doc, r, c2, value2);
    }, hint, edits[0][0]);
  };
}
function uploadCellFiles(ctx, p, c, files) {
  if (!p || c?.type !== "file" || !files.length) return;
  const add = fileReceiver(ctx, [p], c);
  if (add) return sendFiles(files, add);
}
function filesPicker(ctx, rows, c, target) {
  const r = pos(target);
  if (!S.doc) return;
  const files = cell(S.doc, rows[0], c);
  if (!mediaValues(files)) return;
  const add = fileReceiver(ctx, rows, c);
  if (!add) return;
  const mediaAnchor = toMediaAnchor(r);
  const actions = div(
    "row",
    btn("upload", L("\u6DFB\u52A0\u6587\u4EF6", "Add files"), () => mediaPicker(mediaAnchor, "file", add, { multiple: true }), "btn block-btn"),
    btn("link", L("\u94FE\u63A5", "Link"), () => mediaPicker(mediaAnchor, "file", add, { multiple: true, tab: "url" }), "btn")
  );
  const drop = h(
    "div",
    {
      class: "file-drop",
      ondragover: (e) => {
        stop(e);
        drop.classList.add("drop-over");
      },
      ondragleave: () => {
        drop.classList.remove("drop-over");
      },
      ondrop: (e) => {
        stop(e);
        dismiss();
        if (e.dataTransfer?.files.length) sendFiles([...e.dataTransfer.files], add);
      }
    },
    files.length ? fileList(files, (_next, index) => {
      const file = files[index];
      const occurrence = files.slice(0, index).filter((f) => same(f, file)).length;
      add([], { file, occurrence });
      const doc = S.doc;
      if (!doc) return;
      const current = rows.map((row2) => doc.pages[row2.id]);
      if (current.every(Boolean)) filesPicker(ctx, current, c, r);
    }) : note(L("\u62D6\u653E\u6587\u4EF6\uFF0C\u6216\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u4E0A\u4F20\u3002", "Drop files here or upload below.")),
    line(),
    actions
  );
  bindCellPicker(pop(r, [drop], { width: 352, over: true, sheet: true }), ctx, rows, c);
}
function fileDrop(el, ctx, p, c) {
  if (c?.type !== "file") {
    el.ondragover = el.ondragleave = el.ondrop = null;
    return;
  }
  el.ondragover = (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    stop(e);
    if (!ctx.locked && !p.locked && !S.team?.columnLocked(ctx, c)) el.classList.add("drop-over");
    else e.dataTransfer.dropEffect = "none";
  };
  el.ondragleave = () => el.classList.remove("drop-over");
  el.ondrop = (e) => {
    if (!e.dataTransfer?.files.length) return;
    stop(e);
    el.classList.remove("drop-over");
    if (el.isConnected) uploadCellFiles(ctx, p, c, [...e.dataTransfer.files]);
  };
}
function editCell(ctx, record, c, target, options = {}) {
  const rows = Array.isArray(record) ? record : [record], p = rows[0];
  if (!S.doc || !p || !c || ctx.locked || p.locked || S.team?.columnLocked(ctx, c)) return;
  if (readOnly.includes(c.type)) {
    if (!ctx.configLocked && ["formula", "rollup"].includes(c.type)) propertySettings(ctx, c, target);
    return;
  }
  const v = cell(S.doc, p, c);
  const r = pos(target);
  if (c.type === "person" && S.team) {
    const panel = S.team.personPicker(rows, c, r, (next) => {
      if (next && !Array.isArray(next) && (next.add || next.remove)) commitMulti(ctx, rows, c, next.add || [], next.remove || []);
      else commit(ctx, rows, c, next);
    });
    return bindCellPicker(panel instanceof HTMLElement ? panel : null, ctx, rows, c);
  }
  if (isChoiceColumn(c)) return tagsPicker(ctx, rows, c, r, options.initial);
  if (c.type === "date") return datePicker(ctx, rows, c, r);
  if (c.type === "check") return commit(ctx, rows, c, !v);
  if (c.type === "relation") return relationPicker(ctx, rows, c, r);
  if (c.type === "file") return filesPicker(ctx, rows, c, r);
  const current = options.initial ?? stringify(v);
  const control = makeTextarea({ class: "cell-input", rows: 1, placeholder: c.name, "aria-label": c.name, value: current, spellcheck: c.type === "text" });
  control.inputMode = c.type === "number" ? "decimal" : c.type === "url" ? "url" : "text";
  const resize = () => {
    control.style.height = "auto";
    control.style.height = clamp(control.scrollHeight, 36, 300) + "px";
    control.closest(".popover")?.reposition?.();
  };
  let explicit = false;
  control.oninput = () => {
    explicit = true;
    resize();
  };
  let composing = false;
  control.addEventListener("compositionstart", () => {
    composing = true;
  });
  control.addEventListener("compositionend", () => {
    composing = false;
  });
  control.addEventListener("ink:composition-recovered", () => {
    composing = false;
  });
  control.onkeydown = (e) => {
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey || e.key === "Tab") {
      explicit = true;
      stop(e);
      const tab = e.key === "Tab";
      dismiss();
      if (!ctx.detail) S.stepCell?.(ctx, p, c, tab ? 0 : 1, tab ? e.shiftKey ? -1 : 1 : 0);
    }
  };
  control.onpaste = (e) => {
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!ctx.detail && text.includes("	") && S.pasteGrid) {
      stop(e);
      dismiss("escape");
      S.pasteGrid(ctx, p, c, text);
    }
  };
  function save(reason) {
    S.setEditingCell?.(null);
    if (!S.doc || reason === "escape" || control.value === stringify(v) && (rows.length === 1 || !explicit)) return;
    const raw = control.value;
    const next = parseCell(S.doc, c, raw);
    if (c.type === "number" && raw.trim() && next === "") {
      toast(L("\u6570\u5B57\u683C\u5F0F\u65E0\u6548\uFF0C\u5DF2\u4FDD\u7559\u539F\u503C", "Invalid number. Original value kept."));
      return;
    }
    function submit(expected) {
      const live = S.doc?.pages[p.id], db = S.doc?.dbs[ctx.db.id];
      if (!S.doc || !live || live.locked || trashed(S.doc, live) || !db || db.trash || column(db, c.id)?.type !== c.type) {
        toast(L("\u8BB0\u5F55\u6216\u5C5E\u6027\u5DF2\u53D8\u66F4\uFF0C\u65E0\u6CD5\u4FDD\u5B58\u3002", "The record or property has changed."));
        return;
      }
      const latest = cell(S.doc, live, c);
      if (rows.length === 1 && !same(latest, expected)) {
        if (same(latest, next)) return;
        confirmAction(
          L("\u6B64\u5355\u5143\u683C\u5DF2\u88AB\u5176\u4ED6\u4EBA\u4FEE\u6539", "This cell has changed"),
          div(
            "stack",
            note(L("\u5F53\u524D\u5185\u5BB9", "Current value")),
            div("", stringify(latest)),
            note(L("\u6211\u7684\u8F93\u5165", "My draft")),
            div("", raw)
          ),
          () => {
            submit(latest);
          },
          L("\u4F7F\u7528\u6211\u7684\u8F93\u5165", "Use my draft")
        );
        return;
      }
      commit(ctx, rows, c, next);
    }
    submit(v);
  }
  const body = [control];
  if (["url", "email", "phone"].includes(c.type) && typeof v === "string" && v) body.push(line(), div("row pad", linkNode(v, c.type), grow(), ib("duplicate", L("\u590D\u5236", "Copy"), () => copyText(v), "tiny", 16)));
  if (ctx.b?.id) S.setEditingCell?.({ block: ctx.b.id, rowId: p.id, colId: c.id });
  pop(r, body, { over: true, width: clamp(Math.ceil(r.width) + 2, 200, 620), x: -1, y: -1, gap: 0, cls: "text-cell-pop", arrows: false, close: save });
  resize();
  control.focus({ preventScroll: true });
  if (options.select) control.select();
  else control.setSelectionRange(control.value.length, control.value.length);
}
const aggregations = { all: ["\u663E\u793A\u539F\u59CB\u503C", "Show original"], uniqueValues: ["\u663E\u793A\u552F\u4E00\u503C", "Show unique values"], count: ["\u5168\u90E8\u8BA1\u6570", "Count all"], filled: ["\u975E\u7A7A\u8BA1\u6570", "Count not empty"], empty: ["\u7A7A\u503C\u8BA1\u6570", "Count empty"], unique: ["\u552F\u4E00\u503C\u8BA1\u6570", "Count unique"], percent: ["\u975E\u7A7A\u767E\u5206\u6BD4", "Percent not empty"], percentEmpty: ["\u7A7A\u503C\u767E\u5206\u6BD4", "Percent empty"], sum: ["\u6C42\u548C", "Sum"], avg: ["\u5E73\u5747\u503C", "Average"], median: ["\u4E2D\u4F4D\u6570", "Median"], min: ["\u6700\u5C0F\u503C", "Min"], max: ["\u6700\u5927\u503C", "Max"], range: ["\u8303\u56F4", "Range"], checked: ["\u5DF2\u52FE\u9009", "Checked"], unchecked: ["\u672A\u52FE\u9009", "Unchecked"], percentChecked: ["\u52FE\u9009\u767E\u5206\u6BD4", "Percent checked"], earliest: ["\u6700\u65E9\u65E5\u671F", "Earliest date"], latest: ["\u6700\u665A\u65E5\u671F", "Latest date"] };
function aggOptions(c, rollup = false) {
  let modes = rollup ? ["all", "uniqueValues"] : [];
  modes.push("count", "filled", "empty", "unique", "percent", "percentEmpty");
  if (["number", "formula", "rollup"].includes(c?.type)) modes.push("sum", "avg", "median", "min", "max", "range");
  if (["date", "created", "updated"].includes(c?.type)) modes.push("earliest", "latest");
  if (c?.type === "check") modes.push("checked", "unchecked", "percentChecked");
  return modes.map((id) => [id, L(...aggregations[id])]);
}
const aggLabel = (id) => aggregations[id] ? L(...aggregations[id]) : "";
function calcOptions(ctx, c) {
  const v = ctx.v;
  return [
    item("x", L("\u65E0", "None"), () => runConfig(ctx, c.id, (live, colItem) => {
      delete live.v.calc[colItem.id];
    }), !v.calc[c.id] ? icon("check", 15) : null),
    ...aggOptions(c).map(([id, text]) => item("sigma", text, () => runConfig(ctx, c.id, (live, colItem) => {
      live.v.calc[colItem.id] = id;
    }), v.calc[c.id] === id ? icon("check", 15) : null))
  ];
}
function calcMenu(ctx, c, r) {
  if (!c || ctx.configLocked) return;
  pop(r, [label(c.name), calcOptions(ctx, c)], { width: 204, above: true });
}
function changeType(ctx, colItem, type, target) {
  const doc = S.doc;
  if (!doc || !colItem || type === colItem.type || colItem.type === "title" || ctx.configLocked) return;
  const initial = liveConfig(ctx, colItem.id);
  if (!initial) return toast(L("\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u83DC\u5355", "Database or permissions changed. Reopen the menu."));
  const run = () => {
    const assignments = /* @__PURE__ */ new Map();
    if (type === "person") {
      const doc2 = S.doc, live = liveConfig(ctx, colItem.id);
      if (!doc2 || !live?.c || live.c.type !== colItem.type) return selectionChanged();
      const match = personMatcher(S.team?.info.people);
      for (const p of Object.values(doc2.pages)) if (p.db === live.ctx.db.id) {
        const result = match(display(doc2, p, live.c));
        if (result.unmatched && (p.template || trashed(doc2, p))) continue;
        if (result.unmatched) return toast(L("\u6709\u6210\u5458\u65E0\u6CD5\u552F\u4E00\u5339\u914D\uFF0C\u8BF7\u68C0\u67E5\u59D3\u540D\u6216\u4F7F\u7528\u6210\u5458 ID\u3002\u539F\u5217\u5DF2\u4FDD\u7559\u3002", "Some people could not be matched uniquely. Check names or use member IDs. The column was kept."));
        assignments.set(p.id, result.ids);
      }
    }
    const resolved = runConfig(ctx, colItem.id, (live, c, scoped) => {
      const current = S.doc;
      if (!current || type === c.type || c.type === "title") return;
      const copy = col(type, c.name, c.width, { id: c.id });
      const entries = Object.values(current.pages).filter((p) => p.db === live.db.id && scoped.pages[p.id]).map((p) => [p, display(current, p, c)]);
      const orig = c.type;
      if (tagTypes.includes(orig) && tagTypes.includes(type) && c.options) copy.options = clone(c.options);
      const mirror = c.target && c.mirror && column(current.dbs[c.target], c.mirror);
      if (mirror) delete mirror.mirror;
      for (const key in c) Reflect.deleteProperty(c, key);
      Object.assign(c, copy);
      for (const [p, raw] of entries) {
        delete p.props[c.id];
        if (!readOnly.includes(type)) setCell(current, p, c, type === "person" ? assignments.get(p.id) : parseCell(current, c, raw));
      }
      for (const v of allViews(scoped, live.db)) {
        delete v.calc[c.id];
        reconcileViewColumn(v, c.id, type);
        v.filters = pruneFilters(v.filters, c.id);
        if (v.colors) v.colors = v.colors.filter((f) => f.col !== c.id);
      }
    }, type);
    if (resolved?.c) propertySettings(resolved.ctx, resolved.c, target);
  };
  if (initial.ctx.db.order.some((id) => !empty(cell(doc, doc.pages[id], initial.c)))) confirmAction(
    L("\u66F4\u6539\u5C5E\u6027\u7C7B\u578B\uFF1F", "Change property type?"),
    type === "person" ? L("\u5C06\u6309\u6210\u5458\u59D3\u540D\u3001\u90AE\u7BB1\u6216 ID \u5339\u914D\u3002\u65E0\u6CD5\u552F\u4E00\u5339\u914D\u65F6\u4F1A\u4FDD\u7559\u6574\u5217\u539F\u503C\u3002", "Match names, emails or member IDs. The column stays intact if a name cannot be matched uniquely.") : L("\u65E0\u6CD5\u8F6C\u6362\u7684\u503C\u5C06\u88AB\u6E05\u7A7A\u3002\u53EF\u7528\u64A4\u9500\u6062\u590D\u3002", "Incompatible values will be cleared. You can undo this."),
    run,
    L("\u66F4\u6539", "Change")
  );
  else run();
}
function chooseColumnType(ctx, target, c, near, after = true) {
  if (ctx.configLocked) return;
  if (!liveConfig(ctx, c ? c.id : near ?? null)) return toast(L("\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u83DC\u5355", "Database or permissions changed. Reopen the menu."));
  const r = pos(target);
  const list = div("menu-scroll");
  const q = input("", L("\u641C\u7D22\u5C5E\u6027\u7C7B\u578B\u2026", "Find a type\u2026"), draw);
  function draw() {
    list.replaceChildren();
    for (const [type, info] of Object.entries(types)) {
      if (type === "title" || !info.join(" ").toLowerCase().includes(q.value.trim().toLowerCase())) continue;
      list.append(item(typeIcon(type), typeName(type), () => {
        if (c) return changeType(ctx, c, type, r);
        let next;
        const resolved = runConfig(ctx, near ?? null, (live, _, scoped) => {
          next = col(type, uniqueName(live.db, typeName(type)));
          insertColumnWritable(scoped, live.db, next, near, after);
          if (type === "status") for (const id of live.db.order) {
            const rec = scoped.pages[id];
            if (!trashed(S.doc, rec)) rec.props[next.id] = next.options?.[0]?.name;
          }
        }, "insert");
        if (resolved && next) propertySettings(resolved.ctx, next, r, true);
      }, c?.type === type ? icon("check", 16) : null));
    }
    $(".item", list)?.classList.add("current");
  }
  draw();
  pop(r, [div("pad", q), label(c ? L("\u66F4\u6539\u7C7B\u578B", "Change type") : L("\u65B0\u5EFA\u5C5E\u6027", "New property")), list], { width: 254, focus: q });
}
function addOption(ctx, c, target, back) {
  const update = propertyWriter(ctx, c);
  const name = input("", L("\u65B0\u9009\u9879", "New option"), null, { onkeydown: (e) => {
    if (e.key === "Enter") {
      stop(e);
      save();
    }
  } });
  function save() {
    const s = name.value.trim();
    if (!s || c.options.some((o) => o.name === s)) return;
    const options = [...c.options, { name: s, color: colors[(c.options.length + 4) % colors.length] }];
    if (update({ options })) {
      dismiss();
      back();
    }
  }
  pop(target, div("row pad", name, ib("plus", L("\u6DFB\u52A0", "Add"), save)), { focus: name, width: 255 });
}
function updateName(ctx, c, desired, metadata) {
  const s = desired.trim() || c.name;
  if (c.name === s && (!metadata || Object.keys(metadata).every((k) => metadata[k] === (c[k] || "")))) return;
  runConfig(ctx, c.id, (live, liveCol) => {
    const next = uniqueName(live.db, s, liveCol);
    if (metadata) for (const [k, v] of Object.entries(metadata)) {
      if (v) liveCol[k] = v;
      else delete liveCol[k];
    }
    if (liveCol.name === next) return;
    const doc = S.doc;
    for (const db of Object.values(doc.dbs)) {
      if (db !== live.db && !canConfigure(db)) continue;
      for (const f of db.columns) {
        if (f.type !== "formula" || !f.formula) continue;
        const source = renameFormulaReferences(f.formula, doc.dbs, db, live.db, liveCol.name, next);
        if (source !== f.formula) {
          f.formula = source;
          if (db !== live.db) invalidateDB(db, doc);
        }
      }
    }
    liveCol.name = next;
  });
}
function formulaDialog(ctx, c) {
  const ownsView = viewOwner(), original = c.formula || "";
  const originalColumns = ctx.db.columns.map(({ id, name, type }) => ({ id, name, type }));
  const colTypes = Object.fromEntries(originalColumns.map((o) => [o.name, o.type]));
  const text = makeTextarea({ class: "input formula-input formula-textarea", spellcheck: false, rows: 5, placeholder: 'prop("\u6570\u91CF") * prop("\u5355\u4EF7")', value: c.formula || "" });
  const highlight = h("pre", { class: "formula-highlight", "aria-hidden": "true" });
  const editorWrap = div("formula-editor-wrap", highlight, text);
  const sigBar = div("formula-sig-bar");
  sigBar.hidden = true;
  const suggest = div("formula-suggest");
  suggest.hidden = true;
  const result = div("formula-result"), typeTag = span("formula-type-badge", "");
  const doc = S.doc;
  if (!doc) return;
  const rows = ctx.db.order.map((id) => doc.pages[id]).filter((p) => p && !p.trash);
  let i = 0, activeSuggest = 0, suggestItems = [], activeCategory = "all";
  const typeLabels = { number: L("\u6570\u5B57", "Number"), string: L("\u6587\u672C", "Text"), boolean: L("\u5E03\u5C14", "Bool"), date: L("\u65E5\u671F", "Date"), list: L("\u5217\u8868", "List"), page: L("\u9875\u9762", "Page"), any: L("\u52A8\u6001", "Any"), unknown: L("\u9519\u8BEF", "Error") };
  const categories = [["all", L("\u5168\u90E8", "All")], ["property", L("\u5C5E\u6027", "Prop")], ["logic", L("\u903B\u8F91", "Logic")], ["math", L("\u6570\u5B66", "Math")], ["text", L("\u6587\u672C", "Text")], ["date", L("\u65E5\u671F", "Date")], ["list", L("\u5217\u8868", "List")]];
  const insert = (s, inside = false) => {
    const selected = text.value.slice(text.selectionStart, text.selectionEnd);
    text.setRangeText(inside ? s.slice(0, -1) + selected + ")" : s, text.selectionStart, text.selectionEnd, "end");
    if (inside && !selected) text.setSelectionRange(text.selectionEnd - 1, text.selectionEnd - 1);
    suggest.hidden = true;
    text.focus();
    draw();
  };
  function renderHighlight(src, analysis, caretInfo) {
    highlight.replaceChildren();
    if (!src) {
      highlight.append(document.createTextNode("\n"));
      return;
    }
    const errStart = analysis.diagnostics[0]?.start ?? -1;
    const errEnd = analysis.diagnostics[0]?.end ?? -1;
    const matchSet = new Set(caretInfo.matchingBrackets || []);
    const badSet = new Set(caretInfo.unmatchedBrackets || []);
    const tokens = analysis.tokens || [];
    let cursor = 0;
    const pushSeg = (str, cls) => {
      if (!str) return;
      highlight.append(cls ? h("span", { class: cls }, str) : document.createTextNode(str));
    };
    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      if (tok.start > cursor) pushSeg(src.slice(cursor, tok.start), "");
      let cls = "ft-" + tok.kind;
      if (tok.kind === "ident" && tokens[idx + 1]?.raw === "(") cls = "ft-fn";
      if (tok.kind === "string" && tokens[idx - 1]?.raw === "(" && tokens[idx - 2]?.raw === "prop") cls = "ft-prop";
      if (matchSet.has(tok.start)) cls += " ft-bracket-match";
      if (badSet.has(tok.start)) cls += " ft-bracket-bad";
      if (errStart >= 0 && tok.start < errEnd && tok.end > errStart) cls += " ft-err";
      pushSeg(src.slice(tok.start, tok.end), cls);
      cursor = tok.end;
    }
    if (cursor < src.length) {
      const tail = src.slice(cursor);
      pushSeg(tail, errStart >= cursor ? "ft-err" : "");
    }
    if (src.endsWith("\n")) highlight.append(document.createTextNode(" "));
    highlight.scrollTop = text.scrollTop;
    highlight.scrollLeft = text.scrollLeft;
  }
  function renderSuggest(caretInfo) {
    const w = caretInfo.wordAtCaret;
    if (!w.text && !w.inPropString) {
      suggest.hidden = true;
      suggestItems = [];
      return;
    }
    const q = w.text.toLowerCase();
    const items = [];
    if (w.inPropString) {
      for (const o of ctx.db.columns) {
        if (o === c) continue;
        if (!q || o.name.toLowerCase().includes(q)) {
          items.push({ kind: "prop", label: o.name, meta: typeName(o.type), apply: () => {
            text.setRangeText(o.name, w.start, w.end, "end");
            suggest.hidden = true;
            text.focus();
            draw();
          } });
        }
      }
    } else if (q.length >= 1) {
      for (const o of ctx.db.columns) {
        if (o === c) continue;
        if (o.name.toLowerCase().includes(q)) {
          items.push({ kind: "prop", label: 'prop("' + o.name + '")', meta: typeName(o.type), apply: () => {
            text.setRangeText("prop(" + JSON.stringify(o.name) + ")", w.start, w.end, "end");
            suggest.hidden = true;
            text.focus();
            draw();
          } });
        }
      }
      for (const fn of functionCatalog) {
        if (fn.name.toLowerCase().startsWith(q) || fn.name.toLowerCase().includes(q)) {
          items.push({ kind: "fn", label: fn.name + "()", meta: fn.signature, apply: () => {
            const emptyArgs = ["id", "pi", "today", "now"].includes(fn.name);
            text.setRangeText(fn.name + "()", w.start, w.end, "end");
            if (!emptyArgs) text.setSelectionRange(text.selectionEnd - 1, text.selectionEnd - 1);
            suggest.hidden = true;
            text.focus();
            draw();
          } });
        }
      }
    }
    suggestItems = items.slice(0, 8);
    if (!suggestItems.length) {
      suggest.hidden = true;
      return;
    }
    activeSuggest = Math.min(activeSuggest, suggestItems.length - 1);
    suggest.hidden = false;
    suggest.replaceChildren(...suggestItems.map((it, idx) => h("button", {
      type: "button",
      class: "formula-suggest-item" + (idx === activeSuggest ? " active" : ""),
      onmousedown: (e) => {
        stop(e);
        it.apply();
      }
    }, span("fs-kind fs-" + it.kind, it.kind === "prop" ? L("\u5C5E\u6027", "P") : "\u0192"), span("fs-label", it.label), span("fs-meta truncate", it.meta))));
  }
  function renderSignature(caretInfo) {
    const call = caretInfo.activeCall;
    if (!call?.meta) {
      sigBar.hidden = true;
      return;
    }
    sigBar.hidden = false;
    sigBar.replaceChildren(
      span("fsig-sig", call.meta.signature),
      span("fsig-desc", call.meta.description),
      span("fsig-ex", L("\u793A\u4F8B\uFF1A", "Example: ") + call.meta.example)
    );
  }
  function draw() {
    const src = text.value;
    const analysis = analyzeFormula(src, colTypes);
    const caretInfo = inspectFormulaCaret(src, text.selectionStart || 0);
    renderHighlight(src, analysis, caretInfo);
    renderSignature(caretInfo);
    renderSuggest(caretInfo);
    const preview = rows[i];
    typeTag.textContent = typeLabels[analysis.inferredType] || "";
    typeTag.dataset.kind = analysis.inferredType;
    const errDiag = analysis.diagnostics.find((d) => d.severity === "error");
    if (errDiag) {
      result.classList.add("danger");
      result.textContent = L("\u7B2C " + errDiag.line + " \u884C\u7B2C " + errDiag.column + " \u5217\uFF1A", "Line " + errDiag.line + ", col " + errDiag.column + ": ") + errDiag.message;
      return false;
    }
    try {
      compileFormula(src);
      result.classList.remove("danger");
    } catch (e) {
      result.classList.add("danger");
      result.textContent = e instanceof Error ? e.message : String(e);
      return false;
    }
    try {
      const v = preview && S.doc ? value(S.doc, preview, { ...c, formula: src }) : "";
      const warn = analysis.diagnostics.find((d) => d.severity === "warning");
      result.textContent = (preview ? L("\u9884\u89C8 \xB7 ", "Preview \xB7 ") + title(preview) + " \u2192 " + (stringify(v) || L("\u7A7A", "Empty")) : L("\u8BED\u6CD5\u68C0\u67E5\u901A\u8FC7", "Valid expression")) + (warn ? "  \xB7  \u26A0 " + warn.message : "");
    } catch (e) {
      result.classList.add("danger");
      result.textContent = title(preview) + " \xB7 " + (e instanceof Error ? e.message : String(e));
    }
    return true;
  }
  const save = () => {
    if (!draw()) return;
    const live = ownsView() ? liveConfig(ctx, c.id) : null;
    const target = live?.c, formula = text.value.trim();
    const deps = new Set(analyzeFormula(formula, colTypes).dependencies);
    const inputs = (columns) => columns.filter((col2) => deps.has(col2.name)).map((col2) => [col2.id, col2.name, col2.type]);
    if (!live || !target || live.ctx.configLocked || target.type !== "formula" || (target.formula || "") !== original && target.formula !== formula || !same(inputs(originalColumns), inputs(live.ctx.db.columns))) {
      toast(L("\u516C\u5F0F\u3001\u76F8\u5173\u5C5E\u6027\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u4FDD\u5B58\u3002\u8BF7\u5148\u590D\u5236\u8349\u7A3F\u3002", "The formula, its inputs or access changed. Copy your draft before reopening."));
      return;
    }
    if ((target.formula || "") === formula) return closeModal();
    let applied = false;
    viewChange(live.ctx, () => {
      target.formula = formula;
      applied = true;
    });
    if (applied && text.isConnected) closeModal();
  };
  text.oninput = draw;
  text.onscroll = () => {
    highlight.scrollTop = text.scrollTop;
    highlight.scrollLeft = text.scrollLeft;
  };
  text.onclick = draw;
  text.onkeyup = (e) => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) draw();
  };
  text.onkeydown = (e) => {
    if (e.isComposing) return;
    if (!suggest.hidden && suggestItems.length) {
      if (e.key === "ArrowDown") {
        stop(e);
        activeSuggest = (activeSuggest + 1) % suggestItems.length;
        renderSuggest(inspectFormulaCaret(text.value, text.selectionStart || 0));
        return;
      }
      if (e.key === "ArrowUp") {
        stop(e);
        activeSuggest = (activeSuggest + suggestItems.length - 1) % suggestItems.length;
        renderSuggest(inspectFormulaCaret(text.value, text.selectionStart || 0));
        return;
      }
      if (e.key === "Tab" || e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        stop(e);
        suggestItems[activeSuggest]?.apply();
        return;
      }
      if (e.key === "Escape") {
        stop(e);
        suggest.hidden = true;
        return;
      }
    }
    if (e.key === "Tab") {
      stop(e);
      insert("  ");
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      stop(e);
      save();
    }
  };
  const actions = rows.length < 2 ? null : [
    ib("left", L("\u4E0A\u4E00\u6761\u8BB0\u5F55", "Previous record"), () => {
      i = (i + rows.length - 1) % rows.length;
      draw();
    }, "tiny", 14),
    ib("right", L("\u4E0B\u4E00\u6761\u8BB0\u5F55", "Next record"), () => {
      i = (i + 1) % rows.length;
      draw();
    }, "tiny", 14)
  ];
  const catalog = div("cluster formula-catalog");
  const helpBox = div("formula-help-box", span("muted", L("\u60AC\u6D6E\u6216\u70B9\u51FB\u4E0B\u65B9\u51FD\u6570\u67E5\u770B\u7B7E\u540D\u4E0E\u793A\u4F8B", "Hover a function to inspect its signature and example")));
  const catTabs = div("formula-cats");
  const lookup = input("", L("\u67E5\u627E\u51FD\u6570\u2026", "Find a function\u2026"), () => renderFns(lookup.value));
  function renderCats() {
    catTabs.replaceChildren(...categories.map(([id, name]) => btn(null, name, () => {
      activeCategory = id;
      renderCats();
      renderFns(lookup.value);
    }, "btn small formula-cat" + (activeCategory === id ? " active" : ""))));
  }
  function renderFns(s = "") {
    const q = s.toLowerCase().trim();
    const list = functionCatalog.filter((m) => (activeCategory === "all" || m.category === activeCategory) && (!q || m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)));
    catalog.replaceChildren(...list.map((m) => {
      const b = btn(null, m.name, () => insert(m.name + "()", !["id", "pi", "today", "now"].includes(m.name)), "btn border small", m.signature);
      b.onmouseenter = () => helpBox.replaceChildren(span("fh-sig", m.signature), span("fh-desc", m.description), span("fh-ex", m.example));
      return b;
    }));
    if (!catalog.childElementCount) catalog.append(note(L("\u6CA1\u6709\u5339\u914D\u7684\u51FD\u6570", "No matching functions")));
    catalog.scrollTop = 0;
  }
  renderCats();
  draw();
  renderFns();
  modal([
    modalHead(L("\u7F16\u8F91\u516C\u5F0F", "Edit formula")),
    div(
      "modal-body stack",
      S.team?.ai.formula(ctx, c, text, draw),
      div("formula-stage", editorWrap, suggest),
      sigBar,
      div("row formula-preview", typeTag, result, grow(), actions),
      label(L("\u5C5E\u6027", "Properties")),
      div("cluster", ctx.db.columns.filter((o) => o !== c).map((o) => btn(typeIcon(o), o.name, () => insert("prop(" + JSON.stringify(o.name) + ")"), "btn border small"))),
      div("row formula-find", label(L("\u51FD\u6570", "Functions")), catTabs, grow(), lookup),
      catalog,
      helpBox,
      note(L("\u652F\u6301\u8BED\u6CD5\u9AD8\u4EAE\u3001\u81EA\u52A8\u8865\u5168\uFF08\u2191\u2193 / Tab\uFF09\u3001\u62EC\u53F7\u5339\u914D\u548C\u591A\u884C\u7F16\u8F91\u3002\u6309 \u2318 \u6216 Ctrl \u52A0\u56DE\u8F66\u4FDD\u5B58\u3002", "Supports syntax highlighting, autocomplete, bracket matching and multi-line editing. Press \u2318/Ctrl + Enter to save."))
    ),
    div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), btn(null, L("\u5B8C\u6210", "Done"), save, "btn primary"))
  ], { width: 680, focus: text });
}
function relationSettings(ctx, c, again) {
  const doc = S.doc;
  if (!doc) return [];
  const targets = Object.values(doc.dbs).filter((d) => !d.trash && !trashed(doc, doc.pages[d.page]));
  const owns = viewOwner(), targetId = c.target, reverseId = c.mirror;
  const dest = targetId ? doc.dbs[targetId] : void 0;
  const resolve = () => {
    const doc2 = S.doc, live = owns() ? liveConfig(ctx, c.id) : null;
    if (!doc2 || !live?.c || live.c.type !== "relation" || live.c.target !== targetId || live.c.mirror !== reverseId) return;
    const dest2 = targetId ? doc2.dbs[targetId] : void 0;
    if (reverseId && (!canConfigure(dest2) || column(dest2, reverseId)?.mirror !== live.c.id)) return;
    return { doc: doc2, live: live.ctx, col: live.c, dest: dest2 };
  };
  const links = (doc2) => Object.values(doc2.pages).flatMap((p) => {
    const ids = p.db === ctx.db.id ? p.props[c.id] : null;
    return Array.isArray(ids) && ids.length ? [{ id: p.id, ids: ids.slice() }] : [];
  });
  const switchTarget = (id) => {
    if (!id || id === targetId) return;
    const initial = resolve();
    if (!initial) return selectionChanged();
    const previous = links(initial.doc);
    const run = () => {
      const current = resolve(), target = current?.doc.dbs[id];
      if (!current || !target || target.trash || trashed(current.doc, current.doc.pages[target.page]) || !same(links(current.doc), previous)) return selectionChanged();
      const { doc: doc2, live, col: col2, dest: dest2 } = current;
      if (previous.some((row2) => !canWritePage(doc2.pages[row2.id]))) return selectionChanged();
      viewChange(live, () => {
        const mirror = column(dest2, reverseId);
        if (mirror) delete mirror.mirror;
        delete col2.mirror;
        for (const row2 of previous) delete doc2.pages[row2.id].props[col2.id];
        col2.target = id;
      });
      again();
    };
    if (previous.length) confirmAction(L("\u5207\u6362\u6570\u636E\u5E93\uFF1F", "Change database?"), L("\u5C06\u79FB\u9664\u8FD9\u4E00\u5217\u4E2D\u7684\u539F\u6709\u5173\u8054\u3002", "Existing links in this column will be cleared."), run);
    else run();
  };
  const picker = select([["", L("\u9009\u62E9\u6570\u636E\u5E93", "Choose database"), { placeholder: true }], ...targets.map((x) => [x.id, x.title || title(doc.pages[x.page]), { icon: "table" }])], targetId || "", switchTarget);
  if (reverseId && !canConfigure(dest)) picker.disabled = true;
  const makeTwoWay = () => {
    const current = resolve();
    if (!current?.dest || !canConfigure(current.dest) || current.col.mirror) return selectionChanged();
    const { doc: doc2, dest: dest2, live } = current;
    const reverse = /* @__PURE__ */ new Map();
    for (const row2 of links(doc2)) {
      if (doc2.pages[row2.id].template || trashed(doc2, doc2.pages[row2.id])) continue;
      for (const id of row2.ids) {
        const target = doc2.pages[id];
        if (!target || target.template || trashed(doc2, target)) continue;
        if (target.db !== dest2.id || !canWritePage(target)) return selectionChanged();
        const ids = reverse.get(target) || /* @__PURE__ */ new Set();
        ids.add(row2.id);
        reverse.set(target, ids);
      }
    }
    viewChange(live, () => {
      const other = col("relation", uniqueName(dest2, live.db.title || title(live.p)), 200, { target: live.db.id, mirror: current.col.id });
      dest2.columns.push(other);
      current.col.mirror = other.id;
      for (const [page, ids] of reverse) {
        page.props[other.id] = [...ids];
        page.updated = Date.now();
      }
      invalidateDB(dest2, doc2);
    });
    again();
  };
  return [
    field(L("\u5173\u8054\u5230", "Related to"), picker),
    toggle(L("\u53EA\u5141\u8BB8\u4E00\u4E2A\u9875\u9762", "Limit to one page"), c.single, (v) => runConfig(ctx, c.id, (_, current) => {
      current.single = v;
    })),
    picker.disabled ? note(L("\u5207\u6362\u53CC\u5411\u5173\u8054\u524D\u9700\u8981\u80FD\u7F16\u8F91\u539F\u76EE\u6807\u5E93\u7684\u5C5E\u6027\u3002", "Changing this relation requires permission to edit the original database properties.")) : dest && !reverseId && canConfigure(dest) ? item("both", L("\u521B\u5EFA\u53CC\u5411\u5173\u8054", "Add two-way relation"), makeTwoWay) : reverseId ? note(L("\u53CC\u5411\u5173\u8054\u5DF2\u5F00\u542F", "Two-way relation enabled")) : null
  ];
}
function propertyWriter(ctx, c) {
  const active = viewOwner(), expected = clone(c);
  return (patch, allow) => {
    const live = active() ? liveConfig(ctx, c.id) : null;
    const target = live?.c;
    const keys = Object.keys(patch);
    const check = ["name", "type", ...keys];
    if ("max" in patch || "color" in patch) check.push("style");
    if (expected.type === "rollup") check.push("rel", "prop", "aggregation");
    if (!live || live.ctx.configLocked || !target || check.some((key) => !same(expected[key], target[key])) || allow && !allow(live.ctx.db)) {
      toast(L("\u5C5E\u6027\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u4FDD\u5B58\u3002\u8BF7\u91CD\u65B0\u6253\u5F00\u8BBE\u7F6E\u3002", "Property or access changed. Reopen settings before saving."));
      return false;
    }
    if (keys.every((key) => same(target[key], patch[key]))) return true;
    let applied = false;
    viewChange(live.ctx, () => {
      Object.assign(target, clone(patch));
      applied = true;
    });
    if (applied) Object.assign(expected, clone(patch));
    return applied;
  };
}
function rollupSettings(ctx, c, again, update) {
  const rels = ctx.db.columns.filter((x) => x.type === "relation" && activeDatabase(S.doc, x.target));
  const dest = activeDatabase(S.doc, rels.find((x) => x.id === c.rel)?.target);
  const unavailable = c.rel && !dest ? note(L("\u539F\u5173\u8054\u4E0D\u53EF\u7528\uFF0C\u8BF7\u9009\u62E9\u5176\u4ED6\u5173\u8054\u3002", "Previous relation unavailable. Choose another relation.")) : null;
  if (!rels.length) return unavailable || note(L("\u8BF7\u5148\u6DFB\u52A0\u5E76\u914D\u7F6E\u4E00\u4E2A\u300C\u5173\u8054\u300D\u5C5E\u6027\u3002", "Create a relation first."));
  const prop = column(dest, c.prop);
  const targets = new Map(rels.map((r) => [r.id, r.target]));
  const inputs = new Map(dest?.columns.map((p) => [p.id, { type: p.type, name: p.name }]));
  const available = (db, rel, key) => {
    if (!rel) return !key;
    const link = column(db, rel);
    const other = activeDatabase(S.doc, link?.target);
    if (!other || link?.type !== "relation" || link.target !== targets.get(rel)) return false;
    if (!key) return true;
    const prior = inputs.get(key), now = column(other, key);
    return !!prior && !!now && prior.type === now.type && prior.name === now.name;
  };
  return [unavailable, field(L("\u5173\u8054", "Relation"), select([["", L("\u9009\u62E9\u5173\u8054", "Choose a relation"), { placeholder: true }], ...rels.map((x) => [x.id, x.name, { icon: "arrowUpRight" }])], dest ? c.rel || "" : "", (id) => {
    if (update({ rel: id, prop: "", aggregation: "count" }, (db) => available(db, id))) again();
  })), dest ? field(L("\u76EE\u6807\u5C5E\u6027", "Target property"), select([["", L("\u9009\u62E9\u5C5E\u6027", "Property"), { placeholder: true }], ...dest.columns.filter((x) => x !== c).map((x) => [x.id, x.name, { icon: types[x.type]?.[2] }])], c.prop || "", (id) => {
    if (update({ prop: id, aggregation: "count" }, (db) => available(db, c.rel, id))) again();
  })) : null, prop ? field(L("\u8BA1\u7B97\u65B9\u5F0F", "Calculate"), select(aggOptions(prop, true), c.aggregation || "count", (id) => update({ aggregation: id }, (db) => available(db, c.rel, c.prop)))) : null];
}
function propertySettings(ctx, c, target, selectName = false) {
  if (!c || ctx.configLocked) return;
  const resolved = liveConfig(ctx, c.id);
  if (!resolved || !resolved.c) return toast(L("\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u83DC\u5355", "Database or permissions changed. Reopen the menu."));
  ctx = resolved.ctx;
  c = resolved.c;
  const r = pos(target), again = () => propertySettings(ctx, c, r);
  const update = propertyWriter(ctx, c);
  const name = input(c.name, L("\u5C5E\u6027\u540D\u79F0", "Property name"), null, { onkeydown: (e) => {
    if (e.key === "Enter") {
      stop(e);
      dismiss();
    }
  } });
  const body = [
    div("row pad", typeIcon(c, 20), name, ib("check", L("\u5B8C\u6210", "Done"), () => dismiss(), "tiny blue")),
    line(),
    c.type !== "title" ? item("refresh", L("\u7C7B\u578B", "Type"), () => chooseColumnType(ctx, r, c), typeName(c.type)) : note(L("\u6BCF\u6761\u8BB0\u5F55\u7684\u9875\u9762\u6807\u9898", "Page title for each record"))
  ];
  if (isChoiceColumn(c)) {
    body.push(line(), div("row", label(L("\u9009\u9879", "Options")), grow(), ib("plus", L("\u6DFB\u52A0\u9009\u9879", "Add option"), () => addOption(ctx, c, r, again), "tiny")));
    const list = div("menu-scroll");
    c.options.forEach((o) => {
      const current = item("grip", labelFor(c, o.name), () => optionEdit(ctx, c, o, r, again), icon("more", 17));
      current.draggable = true;
      current.ondragstart = (e) => {
        S.drag = { type: "tag-order", o };
        e.dataTransfer?.setData("text/plain", o.name);
      };
      current.ondragend = () => {
        S.drag = null;
        current.classList.remove("drop-before");
      };
      current.ondragover = (e) => {
        if (S.drag?.type === "tag-order" && S.drag.o !== o) {
          stop(e);
          current.classList.add("drop-before");
        }
      };
      current.ondragleave = () => current.classList.remove("drop-before");
      current.ondrop = (e) => {
        current.classList.remove("drop-before");
        if (S.drag?.type !== "tag-order") return;
        stop(e);
        const source = S.drag.o;
        S.drag = null;
        if (source === o) return;
        const options = c.options.slice();
        if (reorderList(options, source, o) && update({ options })) again();
      };
      list.append(current);
    });
    body.push(list, item("plus", L("\u6DFB\u52A0\u9009\u9879", "Add option"), () => addOption(ctx, c, r, again)));
  }
  if (c.type === "number") {
    const format = select([["plain", L("\u6570\u5B57", "Number")], ["comma", L("\u5343\u4F4D\u5206\u9694", "With commas")], ["percent", L("\u767E\u5206\u6BD4", "Percent")], ["CNY", "\xA5 CNY"], ["USD", "$ USD"], ["EUR", "\u20AC EUR"], ["JPY", "\xA5 JPY"], ["GBP", "\xA3 GBP"]], c.format || "plain", (v) => update({ format: v }));
    const mode = select([["number", L("\u6570\u5B57", "Number")], ["bar", L("\u8FDB\u5EA6\u6761", "Bar")], ["ring", L("\u5706\u73AF", "Ring")]], c.style || "number", (v) => {
      if (update({ style: v })) again();
    });
    body.push(line(), field(L("\u6570\u5B57\u683C\u5F0F", "Number format"), format), field(L("\u663E\u793A\u4E3A", "Show as"), mode));
    if (c.style && c.style !== "number") {
      const max = input(c.max || 100, "100", null, { type: "number", min: 0.01, onchange: (e) => {
        if (!(e.target instanceof HTMLInputElement)) return;
        const nextMax = Math.max(0.01, Number(e.target.value) || 100);
        update({ max: nextMax });
      } });
      body.push(field(L("\u6700\u5927\u503C", "Divide by"), max), field(L("\u989C\u8272", "Color"), select(colors.map((key, i) => [key, L(["\u7070\u8272", "\u68D5\u8272", "\u6A59\u8272", "\u9EC4\u8272", "\u7EFF\u8272", "\u84DD\u8272", "\u7D2B\u8272", "\u7C89\u8272", "\u7EA2\u8272"][i], key), { color: key }]), c.color || "green", (v) => update({ color: v }))));
    }
  }
  if (["date", "created", "updated"].includes(c.type)) body.push(field(L("\u65E5\u671F\u683C\u5F0F", "Date format"), select([["long", L("\u5B8C\u6574\u65E5\u671F", "Full date")], ["short", "YYYY-MM-DD"], ["relative", L("\u76F8\u5BF9\u65E5\u671F", "Relative")]], c.dateFormat || "long", (v) => update({ dateFormat: v }))));
  if (c.type === "relation") body.push(relationSettings(ctx, c, again));
  if (c.type === "rollup") body.push(rollupSettings(ctx, c, again, update));
  if (c.type === "formula") body.push(item("sigma", L("\u7F16\u8F91\u516C\u5F0F", "Edit formula"), () => formulaDialog(ctx, c)), note(c.formula || L("\u5C1A\u672A\u8BBE\u7F6E\u516C\u5F0F", "No formula yet")));
  if (c.type === "id") body.push(field(L("\u524D\u7F00", "Prefix"), input(c.prefix || "", "ID", null, { onchange: (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    const nextPrefix = e.target.value;
    update({ prefix: nextPrefix });
  } })));
  body.push(line(), btn(null, L("\u5B8C\u6210", "Done"), () => dismiss(), "btn primary wide-btn"));
  pop(r, body, { width: 284, focus: selectName ? name : null, select: selectName, close: (reason) => {
    if (reason !== "escape") updateName(ctx, c, name.value);
  } });
}
function columnMenu(ctx, c, target) {
  const { db } = ctx;
  const dbCtx = ctx.detail === true ? null : ctx;
  const r = pos(target), locked = ctx.configLocked, primary = c.type === "title";
  const name = input(c.name, L("\u5C5E\u6027\u540D\u79F0", "Property name"), null, { readOnly: locked, onkeydown: (e) => {
    if (e.key === "Enter") {
      stop(e);
      dismiss();
    }
  } });
  let glyph = c.glyph || "";
  const showDescription = !locked || !!c.description?.trim();
  const desc = makeTextarea({ class: "input column-description", value: c.description || "", placeholder: locked ? "" : L("\u6DFB\u52A0\u5C5E\u6027\u8BF4\u660E\u2026", "Add a description\u2026"), rows: 2, readOnly: locked, "aria-label": L("\u5C5E\u6027\u8BF4\u660E", "Property description") });
  const choose = div("column-icons");
  desc.hidden = choose.hidden = true;
  const info = ib("info", L("\u5C5E\u6027\u8BF4\u660E", "Property description"), () => {
    setExtras(desc.hidden ? desc : null);
    if (!desc.hidden) desc.focus({ preventScroll: true });
  }, "column-info" + (c.description ? " has-info" : ""), 15);
  const mark = ib(typeIcon(c), L("\u66F4\u6539\u5C5E\u6027\u56FE\u6807", "Change property icon"), () => setExtras(choose.hidden ? choose : null), "column-type");
  mark.disabled = locked;
  function setExtras(el) {
    desc.hidden = el !== desc;
    choose.hidden = el !== choose;
    info.setAttribute("aria-expanded", String(!desc.hidden));
    mark.setAttribute("aria-expanded", String(!choose.hidden));
    box.reposition?.();
  }
  function setGlyph(value2) {
    glyph = value2;
    mark.replaceChildren(typeIcon({ ...c, glyph }));
    setExtras(null);
    mark.focus({ preventScroll: true });
  }
  if (!locked) for (const key of ["", ...glyphs]) {
    const symbol = key ? icon(key, 16) : typeIcon(c.type);
    choose.append(ib(symbol, key ? L("\u5C5E\u6027\u56FE\u6807", "Property icon") + " \xB7 " + key : L("\u9ED8\u8BA4\u56FE\u6807", "Default icon"), () => setGlyph(key), "tiny"));
  }
  const head = div("column-edit", mark, div("column-input", name, showDescription ? info : null));
  const checked = (on) => on ? icon("check", 15) : null;
  const order = dbCtx ? filteredView(dbCtx).sorts : [];
  const sorting = () => [
    ...[false, true].map((desc2) => item(desc2 ? "desc" : "asc", desc2 ? L("\u964D\u5E8F", "Descending") : L("\u5347\u5E8F", "Ascending"), () => {
      S.applySorts?.(ctx, [{ col: c.id, desc: desc2 }, ...order.filter((s) => s.col !== c.id)]);
    }, checked(order.some((s) => s.col === c.id && !!s.desc === desc2)))),
    order.some((s) => s.col === c.id) ? item("x", L("\u79FB\u9664\u6392\u5E8F", "Remove sort"), () => S.applySorts?.(ctx, order.filter((s) => s.col !== c.id))) : null
  ];
  const group = () => !dbCtx ? [] : [
    item(typeIcon(c), L("\u6309\u300C", "Group by \u201C") + c.name + L("\u300D\u5206\u7EC4", "\u201D"), () => runConfig(dbCtx, c.id, (live, liveCol) => {
      live.v.group = liveCol.id;
      live.v.collapsed = [];
    }), checked(dbCtx.v.group === c.id)),
    dbCtx.v.group ? item("x", L("\u53D6\u6D88\u5206\u7EC4", "Remove grouping"), () => runConfig(dbCtx, null, (live) => {
      live.v.group = "";
      live.v.collapsed = [];
    })) : null,
    line(),
    item("group", L("\u5206\u7EC4\u8BBE\u7F6E", "Group settings"), () => S.groups?.(dbCtx, r), icon("right", 14))
  ];
  const hiddenCount = dbCtx ? db.columns.filter((col2) => col2.type !== "title" && dbCtx.v.hidden.includes(col2.id)).length : 0;
  const viewOptions = !dbCtx || locked ? [] : [
    line(),
    item("filter", L("\u7B5B\u9009", "Filter"), () => S.filters?.(dbCtx, r, c)),
    submenu("sort", L("\u6392\u5E8F", "Sort"), sorting),
    c.type !== "file" ? submenu("group", L("\u7FA4\u7EC4", "Group"), group) : null,
    dbCtx.v.layout !== "table" ? submenu("sigma", L("\u8BA1\u7B97", "Calculate"), () => calcOptions(dbCtx, c)) : null,
    !primary ? item("eye", L("\u9690\u85CF", "Hide"), () => runConfig(dbCtx, c.id, (live, liveCol) => {
      if (!live.v.hidden.includes(liveCol.id)) live.v.hidden = [...live.v.hidden, liveCol.id];
    })) : null,
    hiddenCount ? item("eye", L("\u6062\u590D\u5DF2\u9690\u85CF\u7684\u5217 (" + hiddenCount + ")", "Restore hidden (" + hiddenCount + ")"), () => runConfig(dbCtx, null, (live) => {
      live.v.hidden = [];
    })) : null,
    item("wrap", L("\u5185\u5BB9\u6362\u884C\u663E\u793A", "Wrap content"), () => runConfig(dbCtx, c.id, (live, liveCol) => {
      live.v.wrap[liveCol.id] = !(live.v.wrap[liveCol.id] ?? live.v.wrapAll);
    }), checked(dbCtx.v.wrap[c.id] ?? dbCtx.v.wrapAll))
  ];
  const box = pop(r, [
    head,
    showDescription ? desc : null,
    choose,
    dbCtx && !locked && dbCtx.v.layout === "table" ? [
      item("pin", dbCtx.v.freeze === c.id ? L("\u53D6\u6D88\u51BB\u7ED3", "Unfreeze") : L("\u51BB\u7ED3\u81F3\u6B64\u5217", "Freeze up to here"), () => runConfig(dbCtx, c.id, (live, liveCol) => {
        live.v.freeze = live.v.freeze === liveCol.id ? "" : liveCol.id;
      })),
      submenu("sigma", L("\u8BA1\u7B97", "Calculate"), () => calcOptions(dbCtx, c)),
      line()
    ] : null,
    primary && !locked && dbCtx ? toggle(L("\u663E\u793A\u9875\u9762\u56FE\u6807", "Show page icon"), dbCtx.v.showPageIcon !== false, (on) => {
      dismiss();
      runConfig(dbCtx, null, (live) => {
        live.v.showPageIcon = on;
      });
    }, "smile") : null,
    !primary && !locked ? [
      item("settings", L("\u7F16\u8F91\u5C5E\u6027", "Edit property"), () => propertySettings(ctx, c, r), icon("right", 14)),
      item("refresh", L("\u66F4\u6539\u7C7B\u578B", "Change type"), () => chooseColumnType(ctx, r, c), typeName(c.type))
    ] : null,
    S.team?.ai.columnItems(ctx, c),
    !locked ? [
      viewOptions,
      line(),
      dbCtx ? [
        item("insertLeft", L("\u5728\u5DE6\u4FA7\u63D2\u5165", "Insert left"), () => chooseColumnType(dbCtx, r, null, c.id, false)),
        item("insertRight", L("\u5728\u53F3\u4FA7\u63D2\u5165", "Insert right"), () => chooseColumnType(dbCtx, r, null, c.id, true))
      ] : null,
      !primary ? [item("duplicate", L("\u590D\u5236\u5C5E\u6027", "Duplicate property"), () => runConfig(ctx, c.id, (live, liveCol, scoped) => {
        if (liveCol.type === "title") return;
        const next = { ...clone(liveCol), id: uid(), name: uniqueName(live.db, liveCol.name) };
        delete next.mirror;
        insertColumnWritable(scoped, live.db, next, liveCol.id);
        const active = next.type === "person" && S.team ? new Set((S.team.info.people || []).filter(assignablePerson).map((p) => p.id)) : null;
        for (const p of Object.values(scoped.pages)) {
          const value2 = p.props[liveCol.id];
          if (p.db !== live.db.id || value2 == null) continue;
          if (active) {
            const ids = Array.isArray(value2) ? value2.filter((id) => active.has(id)) : [];
            if (ids.length) p.props[next.id] = ids;
          } else p.props[next.id] = clone(value2);
        }
      }, "insert")), item("trash", L("\u5220\u9664\u5C5E\u6027", "Delete property"), () => confirmAction(
        L("\u5220\u9664\u5C5E\u6027\uFF1F", "Delete property?"),
        L("\u6240\u6709\u89C6\u56FE\u90FD\u4F1A\u79FB\u9664\u300C", "All views will lose \u201C") + c.name + L("\u300D\u53CA\u8BE5\u5217\u4E2D\u7684\u5185\u5BB9\u3002\u5176\u4ED6\u9875\u9762\u4E2D\u4F9D\u8D56\u6B64\u5217\u7684\u7B5B\u9009\u53EF\u80FD\u9700\u8981\u91CD\u65B0\u8BBE\u7F6E\u3002", "\u201D and its values. Filters on other pages may need a new property."),
        () => runConfig(ctx, c.id, (live, liveCol, scoped) => {
          removeColumn(scoped, live.db, liveCol);
          for (const v of allViews(scoped, live.db)) cleanOrder(live.db, v);
        }, "remove"),
        L("\u5220\u9664", "Delete"),
        true
      ), null, "danger")] : null
    ] : note(L("\u6570\u636E\u5E93\u5DF2\u9501\u5B9A", "Database locked"))
  ], {
    width: 248,
    cls: "column-menu",
    gap: 1,
    sheet: true,
    focus: !locked && !matchMedia("(max-width:680px), (pointer:coarse)").matches ? name : null,
    select: true,
    close: (reason) => {
      if (!locked && reason !== "escape") updateName(ctx, c, name.value, { description: desc.value.trim(), glyph });
    }
  });
}
function rowProperties(p, db) {
  const doc = S.doc;
  if (!doc) return null;
  const ctx = { p, db, detail: true, locked: !!(p.locked || doc.pages[db.page]?.locked), configLocked: !!(db.locked || p.locked || doc.pages[db.page]?.locked) };
  S.team?.configureDB(ctx);
  const root = h("div", { class: "row-props", "data-props": db.id, "data-record": p.id });
  if (db.subitems && !p.template) {
    const source = sourceBlock(doc, db);
    const parent = p.parent && p.parent !== db.page ? doc.pages[p.parent] : null;
    const children = db.order.map((id) => doc.pages[id]).filter((x) => x && x.parent === p.id && !x.trash);
    const open = (x) => btn(pageIcon(x, 16), title(x), () => S.openRow(x), "rel-chip");
    root.append(div(
      "prop-pair",
      span("prop-key", icon("arrowUpRight", 16), L("\u7236\u9879\u76EE", "Parent item")),
      div(
        "prop-value cluster",
        parent ? open(parent) : span("empty-value", L("\u9876\u5C42", "Top level")),
        !ctx.configLocked && source?.views?.length ? ib("pen", L("\u66F4\u6539\u7236\u9879\u76EE", "Change parent item"), (_e, t) => S.parentPicker?.({ ...ctx, b: source, v: source.views?.[0] }, p, t), "tiny", 14) : null
      )
    ));
    if (children.length) root.append(div(
      "prop-pair",
      span("prop-key", icon("list", 16), L("\u5B50\u9879\u76EE", "Sub-items")),
      div("prop-value cluster", children.map(open))
    ));
  }
  const available = db.columns.filter((c) => c.type !== "title" && !c.hideOnPage);
  const order = new Set(Array.isArray(p.primaryProperties) ? p.primaryProperties : []);
  const byId = new Map(available.map((c) => [c.id, c]));
  const primary = Array.from(order).flatMap((id) => byId.get(id) ?? []);
  const rest = primary.length ? available.filter((c) => !order.has(c.id)) : [];
  const more = h(
    "details",
    { class: "secondary-props" },
    h("summary", {}, L("\u53E6\u6709 " + rest.length + " \u4E2A\u5C5E\u6027", rest.length + " more properties"))
  );
  for (const c of primary.length ? [...primary, ...rest] : available) {
    const key = btn(typeIcon(c, 17), c.name, (_e, t) => columnMenu(ctx, c, t), "prop-key");
    const value2 = h(
      "div",
      {
        class: "prop-value " + (readOnly.includes(c.type) ? "readonly" : ""),
        role: "button",
        tabindex: 0,
        "aria-label": c.name,
        onclick: (e) => {
          if (!(e.target instanceof Element && e.target.closest("a,button,input"))) editCell(ctx, p, c, value2);
        },
        onkeydown: (e) => {
          if (e.key === "Enter" && e.target === value2) {
            stop(e);
            editCell(ctx, p, c, value2);
          }
        }
      },
      cellContent(ctx, p, c, { placeholder: true })
    );
    if (c.type === "file") {
      fileDrop(value2, ctx, p, c);
      value2.onpaste = (e) => {
        if (e.defaultPrevented || !e.clipboardData?.files?.length) return;
        stop(e);
        if (value2.isConnected) uploadCellFiles(ctx, p, c, [...e.clipboardData.files]);
      };
    }
    const section = primary.length && !order.has(c.id) ? more : root;
    section.append(div("prop-pair", key, value2));
  }
  if (rest.length) root.append(more);
  if (!ctx.configLocked) root.append(btn("plus", L("\u6DFB\u52A0\u5C5E\u6027", "Add a property"), (_e, t) => chooseColumnType(ctx, t), "btn subtle add-prop"));
  return root;
}
export {addChartMeasure, aggLabel, aggOptions, calcMenu, calendarGrid, canEditMirror, canSetRelation, cellContent, chooseColumnType, columnMenu, dateLabel, editCell, fileDrop, formatNumber, labelFor, monthText, propertySettings, recordChange, rowProperties, typeIcon, typeName, uniqueName, uploadCellFiles, viewChange, viewEditor, weekLabels}
