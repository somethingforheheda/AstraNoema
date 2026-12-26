// Auto-generated from web/uploads.ts by ops/web-build.ts. Do not edit directly.
import {block, uid, trashed, blockSubtreeEnd, column} from './model.js'
function resolveFileDestination(doc, target) {
  const db = doc?.dbs[target.db];
  if (!db || db.trash) return;
  const p = doc.pages[target.page], c = column(db, target.col), owner = doc.pages[db.page];
  if (trashed(doc, p) || owner && trashed(doc, owner) || c?.type !== "file") return;
  const rows = target.rows.map((id) => doc.pages[id]);
  if (!rows.length || rows.some((r) => !r || r.db !== db.id || r.locked || trashed(doc, r))) return;
  return { db, p, c, rows, owner };
}
function placeUploads(page, at, entries, { target, before = false } = {}) {
  const blocks = page.blocks;
  const anchor = blocks[at];
  if (target && (!anchor || anchor.id !== target || entries.length !== 1)) throw Error("\u4E0A\u4F20\u4F4D\u7F6E\u5DF2\u6539\u53D8");
  const style = { depth: anchor?.depth || 0 };
  if (anchor?.columns) Object.assign(style, { columns: anchor.columns, side: anchor.side });
  const blank = (b) => b?.type === "text" && (!b.html || b.html === "<br>");
  const after = blockSubtreeEnd(blocks, at);
  let cursor = before || blank(anchor) ? at : after;
  if (target) {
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
  if (blank(next) && next.columns === style.columns && next.side === style.side && (next.depth || 0) === style.depth) return next;
  const line = block("text", "", style);
  blocks.splice(cursor, 0, line);
  return line;
}
function uploadEntry(file, kind) {
  return { kind, marker: { id: uid(), name: file.name, size: file.size } };
}
function findUploads(doc, includeTrash = false) {
  const found = [];
  for (const p of Object.values(doc.pages)) {
    for (const b of p.blocks) {
      if (b.upload?.id && (includeTrash || !trashed(doc, p))) found.push({ p, b });
    }
  }
  return found;
}
function applyUploads(doc, results) {
  if (!results.size) return [];
  const updated = [];
  for (const { p, b } of findUploads(doc, true)) {
    const result = results.get(b.upload.id);
    if (!result) continue;
    b.media = result.media;
    b.type = result.kind;
    delete b.upload;
    updated.push({ p, b });
  }
  return updated;
}
export {applyUploads, findUploads, placeUploads, resolveFileDestination, uploadEntry}
