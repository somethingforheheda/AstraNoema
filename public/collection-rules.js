// Auto-generated from web/collection-rules.ts by ops/web-build.ts. Do not edit directly.
function hasAttachment(doc, p) {
  if (p.blocks.some((b) => !!b.media)) return true;
  return !!p.db && !!doc.dbs[p.db]?.columns.some((c) => {
    const v = p.props?.[c.id];
    return c.type === "file" && Array.isArray(v) && v.some((x) => x && (x.asset || x.url));
  });
}
function below(doc, p, parent) {
  if (p.id === parent) return false;
  const seen = /* @__PURE__ */ new Set();
  for (let id = p.parent; id && Object.hasOwn(doc.pages, id) && !seen.has(id); id = doc.pages[id].parent) {
    if (id === parent) return true;
    seen.add(id);
  }
  return false;
}
function collectionFilter(doc, r, now = /* @__PURE__ */ new Date()) {
  const favorites = r.favorite ? new Set(doc.favorites) : null;
  const term = r.term.trim().toLowerCase();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  midnight.setDate(midnight.getDate() + 1 - r.days);
  const after = midnight.getTime();
  return (p) => {
    if (r.days && !(p.updated >= after)) return false;
    if (favorites && !favorites.has(p.id)) return false;
    if (term && !p.title.toLowerCase().includes(term)) return false;
    if (r.scope === "root" && (p.parent || p.db)) return false;
    if (r.scope === "nested" && (!p.parent || p.db)) return false;
    if (r.scope === "record" && !p.db) return false;
    if (r.scope === "tree" && !below(doc, p, r.parent)) return false;
    return r.files === "any" || hasAttachment(doc, p) === (r.files === "with");
  };
}
export {collectionFilter}
