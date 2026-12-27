// Auto-generated from web/uploads.ts by ops/web-build.ts. Do not edit directly.
import {block, uid, trashed, blockSubtreeEnd, column, has} from './model.js'
const FORBIDDEN_IDS = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
function resolveFileDestination(doc, target) {
  if (!doc || !target || !doc.dbs || !doc.pages || typeof target.db !== "string" || typeof target.page !== "string" || typeof target.col !== "string" || !Array.isArray(target.rows)) {
    return void 0;
  }
  const db = has(doc.dbs, target.db) ? doc.dbs[target.db] : void 0;
  if (!db || db.trash) return void 0;
  const p = has(doc.pages, target.page) ? doc.pages[target.page] : void 0;
  const c = column(db, target.col);
  const owner = has(doc.pages, db.page) ? doc.pages[db.page] : void 0;
  if (!p || trashed(doc, p) || owner && trashed(doc, owner) || c?.type !== "file") return void 0;
  const rows = [];
  for (const id of target.rows) {
    if (typeof id !== "string" || !has(doc.pages, id)) return void 0;
    const r = doc.pages[id];
    if (!r || r.db !== db.id || r.locked || trashed(doc, r)) return void 0;
    rows.push(r);
  }
  if (!rows.length) return void 0;
  return { db, p, c, rows, owner };
}
function placeUploads(page, at, entries, options = {}) {
  if (!page || !Array.isArray(page.blocks) || !Array.isArray(entries)) {
    throw Error("\u4E0A\u4F20\u4F4D\u7F6E\u5DF2\u6539\u53D8");
  }
  const { target, before = false } = options;
  const blocks = page.blocks;
  const anchor = blocks[at];
  if (target && (!anchor || anchor.id !== target || entries.length !== 1)) {
    throw Error("\u4E0A\u4F20\u4F4D\u7F6E\u5DF2\u6539\u53D8");
  }
  const style = {
    depth: anchor?.depth || 0
  };
  if (anchor?.columns) {
    style.columns = anchor.columns;
    style.side = anchor.side;
  }
  const blank = (b) => b?.type === "text" && (!b.html || b.html === "<br>");
  const after = blockSubtreeEnd(blocks, at);
  let cursor = before || blank(anchor) ? at : after;
  if (target && anchor) {
    const resuming = !!anchor.upload;
    anchor.upload = entries[0].marker;
    cursor = after;
    if (anchor.media || resuming) return null;
  } else {
    cursor = Math.max(0, Math.min(blocks.length, cursor));
    const slots = entries.map(({ kind, marker }) => block(kind, "", { ...style, upload: marker }));
    blocks.splice(cursor, 0, ...slots);
    cursor += slots.length;
  }
  const next = blocks[cursor];
  if (blank(next) && next.columns === style.columns && next.side === style.side && (next.depth || 0) === style.depth) {
    return next;
  }
  const line = block("text", "", style);
  blocks.splice(cursor, 0, line);
  return line;
}
function uploadEntry(file, kind) {
  const meta = file && typeof file === "object" ? file : null;
  const name = typeof meta?.name === "string" ? meta.name : "";
  const size = typeof meta?.size === "number" && Number.isSafeInteger(meta.size) && meta.size >= 0 ? meta.size : 0;
  return { kind, marker: { id: uid(), name, size } };
}
function findUploads(doc, includeTrash = false) {
  if (!doc || !doc.pages || typeof doc.pages !== "object") return [];
  const found = [];
  for (const p of Object.values(doc.pages)) {
    if (!p || !Array.isArray(p.blocks)) continue;
    for (const b of p.blocks) {
      if (b?.upload && typeof b.upload.id === "string" && b.upload.id.length > 0 && (includeTrash || !trashed(doc, p))) {
        found.push({ p, b });
      }
    }
  }
  return found;
}
function isValidUploadResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const r = result;
  if (typeof r.kind !== "string" || !r.kind) return false;
  if (!r.media || typeof r.media !== "object" || Array.isArray(r.media)) return false;
  const m = r.media;
  if (m.asset !== void 0) {
    if (typeof m.asset !== "string" || !m.asset || FORBIDDEN_IDS.has(m.asset)) return false;
  }
  if (m.url !== void 0 && typeof m.url !== "string") return false;
  return true;
}
function applyUploads(doc, results) {
  if (!doc || !results || !results.size) return [];
  const updated = [];
  for (const { p, b } of findUploads(doc, true)) {
    const result = results.get(b.upload.id);
    if (!isValidUploadResult(result)) continue;
    b.media = result.media;
    b.type = result.kind;
    delete b.upload;
    updated.push({ p, b });
  }
  return updated;
}
export {applyUploads, findUploads, placeUploads, resolveFileDestination, uploadEntry}
