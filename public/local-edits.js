// Auto-generated from web/local-edits.ts by ops/web-build.ts. Do not edit directly.
import {clone, invalidateDB} from './model.js'
function editHint(refresh, owner) {
  if (!refresh || typeof refresh !== "object") return null;
  const { rows } = refresh;
  if ((refresh.delta || refresh.multiDelta) && Array.isArray(rows) && rows.length > 0 && rows.length <= 200)
    return { pages: owner && !rows.includes(owner) ? [...rows, owner] : rows };
  if (refresh.type === "db" && refresh.kind === "col-width" && refresh.db && owner)
    return { pages: [owner], db: refresh.db };
  return null;
}
function records(items, ids) {
  const values = {};
  for (const id of ids) values[id] = items[id] ? clone(items[id]) : null;
  return values;
}
function restore(items, values) {
  for (const [id, value] of Object.entries(values)) {
    if (value === null) delete items[id];
    else items[id] = value;
  }
}
function snapshotFor(doc, hint, view) {
  if (!hint) return { ...view, snapshot: JSON.stringify(doc) };
  return { ...view, delta: {
    pages: records(doc.pages, hint.pages.map((p) => p.id)),
    dbs: records(doc.dbs, hint.db ? [hint.db] : [])
  } };
}
function replayDelta(doc, delta) {
  const dbs = new Set(Object.keys(delta.dbs));
  for (const id of Object.keys(delta.pages)) {
    const before = doc.pages[id]?.db, after = delta.pages[id]?.db;
    if (before) dbs.add(before);
    if (after) dbs.add(after);
  }
  restore(doc.pages, delta.pages);
  restore(doc.dbs, delta.dbs);
  for (const id of dbs) invalidateDB(doc.dbs[id], doc);
}
function stageRecords(live, base, before, ids) {
  const pending = /* @__PURE__ */ new Map();
  for (const id of ids) {
    if (before.has(id) || pending.has(id)) continue;
    const item = live[id], original = item ? clone(item) : null;
    if (original && base && base !== live && base[id] === item) base[id] = original;
    pending.set(id, original);
  }
  return () => {
    for (const [id, item] of pending) if (!before.has(id)) before.set(id, item);
  };
}
class LocalChanges {
  full = false;
  pages = /* @__PURE__ */ new Map();
  dbs = /* @__PURE__ */ new Map();
  track(doc, base, hint) {
    this.stage(doc, base, hint)();
  }
  stage(doc, base, hint) {
    if (!hint) return () => {
      this.full = true;
    };
    const pages = stageRecords(doc.pages, base?.pages, this.pages, hint.pages.map((p) => p.id));
    const dbs = hint.db ? stageRecords(doc.dbs, base?.dbs, this.dbs, [hint.db]) : null;
    return () => {
      pages();
      dbs?.();
    };
  }
  invert(doc, base, delta) {
    const pages = Object.keys(delta.pages), dbs = Object.keys(delta.dbs);
    stageRecords(doc.pages, base?.pages, this.pages, pages)();
    stageRecords(doc.dbs, base?.dbs, this.dbs, dbs)();
    return { pages: records(doc.pages, pages), dbs: records(doc.dbs, dbs) };
  }
  prepare(doc, remote) {
    if (remote || this.full || !this.pages.size && !this.dbs.size) return { snapshot: clone(doc) };
    const hint = {
      changedPages: records(doc.pages, this.pages.keys()),
      changedDbs: records(doc.dbs, this.dbs.keys()),
      prevPages: Object.fromEntries(this.pages),
      prevDbs: Object.fromEntries(this.dbs)
    };
    const pages = { ...doc.pages }, dbs = { ...doc.dbs };
    restore(pages, hint.changedPages);
    restore(dbs, hint.changedDbs);
    return { snapshot: { ...doc, favorites: [...doc.favorites], pages, dbs }, hint };
  }
  retryAfter(previous) {
    if (previous.full) this.full = true;
    for (const [id, p] of previous.pages) this.pages.set(id, p);
    for (const [id, db] of previous.dbs) this.dbs.set(id, db);
  }
}
function confirmDelta(base, hint) {
  restore(base.pages, hint.changedPages);
  restore(base.dbs, hint.changedDbs);
}
export {LocalChanges, confirmDelta, editHint, replayDelta, snapshotFor}
