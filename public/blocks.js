// Auto-generated from web/blocks.ts by ops/web-build.ts. Do not edit directly.
import {S, copyAccess, change, changeSinglePage, title, undo, viewOwner, canEditStructure, canArrangeDatabase} from './state.js'
import {pageFont, pageFonts} from './page-fonts.js'
import {block, blockTrees, blockRemoval, normalizeColumnGroups, duplicateTrees, canIndentTrees, indentTrees, shiftSelectedBlocks, trashPage, trashDatabase, trashDetachedTable, clamp, clone, same, uid, colors, safeURL, sameBlockSlot, newView} from './model.js'
import {$, $$, div, span, btn, ib, stop, toast, hasPop, isModal, L, copyText, confirmAction, pop} from './ui.js'
import {plain, textHTML, cleanHTML, attachmentURL, colorList, privateRefs, isBlankStarterPage} from './rich.js'
import {toMarkdown} from './transfer.js'
import {clearSlot, validWeights, slotOf, MAX_LANES, nestedSlots} from './page-layout.js'
import {widgetTypes, widgetURL} from './page-widgets.js'
import {spanIndex} from './cells.js'
let current = null;
const active = () => current && S.doc?.pages[current.page];
const node = (p, b) => $('[data-doc="' + p.id + '"] .block[data-bid="' + b.id + '"]');
function selection(p) {
  if (!current) return [];
  const { ids, start, end } = current;
  if (ids) return p.blocks.filter((b2) => ids.has(b2.id));
  const a = p.blocks.findIndex((b2) => start === b2.id), b = p.blocks.findIndex((b2) => end === b2.id);
  return a < 0 || b < 0 ? [] : p.blocks.slice(Math.min(a, b), Math.max(a, b) + 1);
}
function announce() {
  document.querySelector('[data-pane="chat"]')?.dispatchEvent(new Event("bl:selection"));
}
function snapshot() {
  const p = active();
  if (!p) return null;
  const ids = selection(p).map((b) => b.id);
  return ids.length ? { page: p.id, ids } : null;
}
function release(silent = false) {
  const selected = !!current;
  current = null;
  $$(".block-picked").forEach((el) => el.classList.remove("block-picked"));
  $(".block-toolbar")?.remove();
  if (selected && silent !== true) announce();
}
function markdown(p, items) {
  return toMarkdown({ ...p, title: "", db: null, blocks: items }).split("\n").slice(2).join("\n");
}
const BLOCK_CLIP = "application/x-boundless-blocks";
const clipRichTypes = /* @__PURE__ */ new Set(["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "quote", "callout", "code"]);
const clipMediaTypes = /* @__PURE__ */ new Set(["image", "video", "audio", "file"]);
let lastOwnedCut = null;
const assetKey = (team, p, key) => JSON.stringify([team.info.user.id, team.info.workspace?.id || "", p.id, key]);
const validAsset = (key) => typeof key === "string" && (S.team ? /^[a-f0-9]{64}$/ : /^[a-z0-9]{10,80}$/i).test(key);
const ownsHistory = (p) => !!p && !S.team?.public && S.team?.info.owners?.[p.id] && S.team.role(p) === 5;
function copiedHTML(value, sameScope) {
  const html = cleanHTML(typeof value === "string" ? value : "");
  if (!/data-(?:bl-private|ref|person)=/.test(html)) return html;
  const box = div("");
  box.innerHTML = html;
  for (const el of box.querySelectorAll("[data-bl-private],a[data-ref],[data-person]")) {
    if (el.hasAttribute("data-bl-private") || !sameScope || el.dataset.ref && !Object.hasOwn(S.doc?.pages ?? {}, el.dataset.ref))
      el.replaceWith(el.textContent ?? "");
  }
  return box.innerHTML;
}
const clipFields = [
  "type",
  "html",
  "closed",
  "checked",
  "emoji",
  "language",
  "noWrap",
  "color",
  "bg",
  "caption",
  "width",
  "align",
  "alt",
  "href",
  "url",
  "name",
  "cells",
  "widths",
  "header",
  "first",
  "merges",
  "cellColors",
  "page",
  "db",
  "columns",
  "side",
  "columnRatio",
  "columnCount",
  "columnPath",
  "columnWidths",
  "mediaCaption",
  "kind",
  "tone",
  "height",
  "hideTitle"
];
function clipFieldsOf(src, fields) {
  const item = {};
  for (const key of fields) if (Object.hasOwn(src, key)) item[key] = src[key];
  return item;
}
const printable = (html) => /data-bl-private=/i.test(html) ? copiedHTML(html, true) : html;
function serializeCopiedBlocks(p, tree, ticket) {
  if (!tree.length) return "";
  const selected = new Set(tree), partial = /* @__PURE__ */ new Set();
  for (const x of p.blocks) if (x.columns && !selected.has(x)) partial.add(x.columns);
  let anchor = null;
  const blocks = [];
  for (const b of tree) {
    const depth = b.depth || 0;
    if (!anchor || !sameBlockSlot(anchor, b) || depth <= anchor.depth) anchor = { ...slotOf(b), depth };
    const item = clipFieldsOf(b, clipFields);
    if (item.html) item.html = printable(item.html);
    if (b.type === "table" && b.cells) item.cells = b.cells.map((row) => row.map(printable));
    if (b.media) item.media = clipFieldsOf(b.media, ["asset", "url", "name", "mime", "size", "width", "height", "ratio"]);
    if (b.page) item.label = S.doc?.pages[b.page]?.title;
    if (b.db) {
      item.label = S.doc?.dbs[b.db]?.title;
      item.view = b.views?.[0]?.id;
    }
    item.depth = clamp(depth - anchor.depth, 0, 8);
    if (partial.has(item.columns)) clearSlot(item);
    blocks.push(item);
  }
  if (!blocks.length) return "";
  return JSON.stringify({
    v: 1,
    ticket,
    origin: typeof location !== "undefined" ? location.origin : "",
    workspace: S.team?.info?.workspace?.id || "",
    user: S.team?.info?.user?.id || "",
    public: !!S.team?.public,
    source: p.id,
    private: !!S.store?.private,
    blocks
  });
}
function writeBlockClipboard(clip, p, tree, cut) {
  lastOwnedCut = null;
  clip.setData("text/plain", markdown(p, tree));
  const assets = /* @__PURE__ */ new Set();
  const team = S.team;
  if (cut && team && ownsHistory(p)) {
    for (const b of tree) if (b.media?.asset) assets.add(assetKey(team, p, b.media.asset));
  }
  const ticket = assets.size ? uid() : void 0;
  const raw = serializeCopiedBlocks(p, tree, ticket);
  if (!raw) return false;
  try {
    clip.setData(BLOCK_CLIP, raw);
    if (!Array.from(clip.types || []).includes(BLOCK_CLIP) && clip.getData?.(BLOCK_CLIP) !== raw) return false;
  } catch {
    return false;
  }
  if (ticket) lastOwnedCut = { ticket, assets };
  return true;
}
const record = (value) => !!value && typeof value === "object";
const list = (value) => Array.isArray(value);
const finite = (value) => Number.isFinite(value);
const isElement = (value) => !!value && typeof value === "object" && "closest" in value && typeof value.closest === "function";
const isBlurrable = (value) => !!value && typeof value === "object" && "blur" in value && typeof value.blur === "function";
const isExtents = (value) => [value.top, value.left, value.bottom, value.right].every(Number.isSafeInteger);
const removalKeys = ["items", "children", "detached", "sources", "orphans"];
const color = (value) => typeof value === "string" && colors.includes(value);
function readBlockClipboard(clip, p) {
  if (!clip || !p) return null;
  const raw = clip.getData?.(BLOCK_CLIP);
  if (!raw) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record(data) || data.v !== 1 || !list(data.blocks) || !data.blocks.length) return null;
  const sameScope = data.origin === (typeof location !== "undefined" ? location.origin : "") && (data.workspace || "") === (S.team?.info?.workspace?.id || "") && (data.user || "") === (S.team?.info?.user?.id || "") && !!data.public === !!S.team?.public && !!data.private === !!S.store?.private;
  const doc = S.doc;
  const source = sameScope && doc && typeof data.source === "string" && Object.hasOwn(doc.pages, data.source) ? doc.pages[data.source] : null;
  const assets = new Set(source?.blocks.flatMap((b) => b.media?.asset ? [b.media.asset] : []));
  const team = S.team;
  const canUseAsset = (key) => sameScope && validAsset(key) && (!team || !!(source && team.role(source) > 0 && (assets.has(key) || lastOwnedCut && data.ticket === lastOwnedCut.ticket && ownsHistory(source) && lastOwnedCut.assets.has(assetKey(team, source, key)))));
  let unavailable = false;
  const usedIds = new Set((p.blocks || []).map((x) => x.id));
  const nextId = () => {
    let id = uid();
    while (usedIds.has(id)) id = uid();
    usedIds.add(id);
    return id;
  };
  const colGroups = /* @__PURE__ */ new Map();
  const out = [];
  for (const rawBlock of data.blocks) {
    if (!record(rawBlock) || typeof rawBlock.type !== "string") continue;
    const type = rawBlock.type;
    const depth = clamp(Math.trunc(Number(rawBlock.depth)) || 0, 0, 8);
    let next = null;
    if (clipRichTypes.has(type)) {
      const html = type === "code" ? textHTML(plain(typeof rawBlock.html === "string" ? rawBlock.html : "")) : copiedHTML(rawBlock.html, sameScope);
      next = { id: nextId(), type, html, depth };
      if (type === "text" && rawBlock.mediaCaption) next.mediaCaption = true;
      if (type === "toggle") next.closed = !!rawBlock.closed;
      if (type === "todo") next.checked = !!rawBlock.checked;
      if (type === "callout") next.emoji = typeof rawBlock.emoji === "string" && rawBlock.emoji ? rawBlock.emoji.slice(0, 12) : "\u{1F4A1}";
      if (type === "code") {
        if (typeof rawBlock.language === "string" && rawBlock.language) next.language = rawBlock.language.slice(0, 40);
        if (rawBlock.noWrap) next.noWrap = true;
      }
      if (color(rawBlock.color)) {
        next.color = rawBlock.color;
        if (rawBlock.bg) next.bg = true;
      }
    } else if (clipMediaTypes.has(type)) {
      const src = record(rawBlock.media) ? rawBlock.media : null;
      let media = null;
      if (src) {
        const m = {};
        if (canUseAsset(src.asset)) m.asset = src.asset;
        else if (!src.asset && typeof src.url === "string") {
          const url = safeURL(src.url);
          if (url && (type === "file" || url.startsWith("https:")) && !attachmentURL(url)) m.url = url;
        }
        if (m.asset || m.url) {
          if (typeof src.name === "string") m.name = src.name.slice(0, 300);
          if (typeof src.mime === "string") m.mime = src.mime.slice(0, 120);
          if (finite(src.size) && src.size >= 0) m.size = src.size;
          if (finite(src.width) && src.width > 0) m.width = src.width;
          if (finite(src.height) && src.height > 0) m.height = src.height;
          if (finite(src.ratio) && src.ratio > 0) m.ratio = src.ratio;
          media = m;
        }
      }
      if (!media) {
        unavailable = true;
        const label = rawBlock.caption || src?.name || L("\u9644\u4EF6\u4E0D\u53EF\u7528", "Attachment unavailable");
        out.push({ id: nextId(), type: "text", html: textHTML(String(label)), depth });
        continue;
      }
      next = { id: nextId(), type, html: "", depth, media };
      if (typeof rawBlock.caption === "string" && rawBlock.caption) next.caption = rawBlock.caption;
      const width = Number(rawBlock.width);
      if (finite(width) && width > 0) next.width = clamp(width, 12, 100);
      if (typeof rawBlock.align === "string" && ["left", "center", "right"].includes(rawBlock.align)) next.align = rawBlock.align;
      if (typeof rawBlock.alt === "string" && rawBlock.alt) next.alt = rawBlock.alt;
      if (typeof rawBlock.href === "string") {
        const href = safeURL(rawBlock.href);
        if (href) next.href = href;
      }
    } else if (type === "widget" && typeof rawBlock.kind === "string" && widgetTypes.includes(rawBlock.kind)) {
      const url = widgetURL(rawBlock.url);
      if (rawBlock.kind !== "embed" || url) {
        next = { id: nextId(), type, html: "", depth, kind: rawBlock.kind };
        if (rawBlock.kind === "embed") next.url = url;
        if (typeof rawBlock.tone === "string" && ["sage", "rose", "cream", "auto"].includes(rawBlock.tone)) next.tone = rawBlock.tone;
        if (typeof rawBlock.caption === "string") next.caption = rawBlock.caption.slice(0, 160);
        if (finite(rawBlock.height)) next.height = clamp(rawBlock.height, 120, 1200);
      }
    } else if (type === "divider" || type === "toc") {
      next = { id: nextId(), type, html: "", depth };
    } else if (type === "bookmark") {
      const url = safeURL(rawBlock.url);
      if (url) next = { id: nextId(), type, html: "", depth, url, name: typeof rawBlock.name === "string" && rawBlock.name ? rawBlock.name.slice(0, 300) : new URL(url).hostname };
    } else if (type === "table") {
      if (list(rawBlock.cells) && rawBlock.cells.length && list(rawBlock.widths) && rawBlock.widths.length) {
        const cols = rawBlock.widths.length;
        const cells = rawBlock.cells.filter((r) => list(r) && r.length === cols).map((r) => r.map((v) => copiedHTML(v, sameScope)));
        if (cells.length) {
          next = { id: nextId(), type, html: "", depth, cells, widths: rawBlock.widths.map((w) => clamp(Number(w) || 160, 60, 950)), header: !!rawBlock.header };
          if (rawBlock.first) next.first = true;
          if (list(rawBlock.merges)) {
            const merges = rawBlock.merges.map((value) => {
              const r = record(value) ? value : {};
              return { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
            });
            if (merges.every(isExtents)) {
              try {
                spanIndex({ cells, merges });
                next.merges = merges;
              } catch {
              }
            }
          }
          for (const [key, tint] of Object.entries(record(rawBlock.cellColors) ? rawBlock.cellColors : {})) {
            if (!record(tint) || !/^\d+:\d+$/.test(key)) continue;
            const [y, x] = key.split(":").map(Number);
            if (y >= cells.length || x >= cols) continue;
            for (const name of ["fg", "bg"]) if (color(tint[name]))
              ((next.cellColors ??= {})[key] ??= {})[name] = tint[name];
          }
        }
      }
    } else if ((type === "page" || type === "link") && sameScope && canEditStructure(p) && doc && typeof rawBlock.page === "string" && Object.hasOwn(doc.pages, rawBlock.page)) {
      next = { id: nextId(), type: "link", html: "", depth, page: rawBlock.page };
    } else if (type === "database" && sameScope && canEditStructure(p) && doc && typeof rawBlock.db === "string" && Object.hasOwn(doc.dbs, rawBlock.db) && canArrangeDatabase(rawBlock.db, source)) {
      const first = record(rawBlock.views) && rawBlock.views[0];
      const view = rawBlock.view || (record(first) ? first.id : void 0);
      const original = source?.blocks.find((b) => b.db === rawBlock.db && b.views?.[0]?.id === view);
      const views = (original?.views?.length ? clone(original.views) : [newView()]).map((v) => ({ ...v, id: uid() }));
      next = { id: nextId(), type: "database", html: "", depth, db: rawBlock.db, linked: true, views, ...rawBlock.hideTitle ? { hideTitle: true } : {} };
    }
    if (!next) {
      unavailable = true;
      next = { id: nextId(), type: "text", html: copiedHTML(rawBlock.html, sameScope) || textHTML(String(rawBlock.label || L("\u5185\u5BB9\u4E0D\u53EF\u7528", "Content unavailable"))), depth };
    }
    if (typeof rawBlock.columns === "string" && rawBlock.columns) {
      let group = colGroups.get(rawBlock.columns);
      if (!group) {
        group = uid();
        colGroups.set(rawBlock.columns, group);
      }
      next.columns = group;
      next.side = clamp(Math.trunc(Number(rawBlock.side)) || 0, 0, MAX_LANES - 1);
      if (validWeights(rawBlock.columnWidths)) next.columnWidths = rawBlock.columnWidths;
      const levels = nestedSlots({ columns: group, columnPath: rawBlock.columnPath });
      if (levels.length) next.columnPath = levels.map((slot) => {
        if (!colGroups.has(slot.id)) colGroups.set(slot.id, uid());
        return { id: colGroups.get(slot.id), side: slot.side, ...validWeights(slot.widths) ? { widths: slot.widths } : {} };
      });
      if (rawBlock.columnCount === 2 || rawBlock.columnCount === 3) next.columnCount = rawBlock.columnCount;
      if (Number.isFinite(rawBlock.columnRatio)) next.columnRatio = clamp(Number(rawBlock.columnRatio), 20, 80);
    }
    out.push(next);
  }
  if (!out.length) return null;
  if (unavailable) toast(L("\u90E8\u5206\u5185\u5BB9\u65E0\u6CD5\u76F4\u63A5\u7C98\u8D34\uFF0C\u5DF2\u4FDD\u7559\u6587\u5B57\u8BF4\u660E", "Some items were pasted as text"));
  normalizeColumnGroups(out);
  for (const item of out) if (!item.columns) delete item.columnCount;
  return out;
}
const protectedTypes = ["database", "page", "link"];
const protectedBlock = (b) => protectedTypes.includes(b.type);
function fixedBlock(p, b) {
  return protectedBlock(b) && (!canEditStructure(p) || b.type === "database" && !canArrangeDatabase(b.db, p));
}
function canArrangeBlocks(p, blocks) {
  return !S.team || !blocks.some((b) => fixedBlock(p, b));
}
function canEditBlockTree(p, roots) {
  return !S.team || canArrangeBlocks(p, blockTrees(p.blocks, roots));
}
function canRemoveBlockTree(p, roots) {
  return canEditStructure(p) || !blockTrees(p.blocks, roots).some(protectedBlock);
}
function canReorderBlocks(p, ordered) {
  if (canEditStructure(p)) return true;
  return protectedTypes.every((type) => {
    const prior = p.blocks.filter((b) => b.type === type);
    let index = 0;
    return ordered.every((b) => b.type !== type || b === prior[index++]) && index === prior.length;
  });
}
function canDetachColumns(p, items, keepRatio = true) {
  if (!S.team || !items.some((b) => b.columns)) return true;
  const affected = new Set(items.map((b) => b.columns).filter(Boolean)), removed = new Set(items);
  const others = p.blocks.filter((b) => b.columns && affected.has(b.columns) && !removed.has(b));
  if (canArrangeBlocks(p, others)) return true;
  const ratios = /* @__PURE__ */ new Map();
  if (keepRatio) for (const b of p.blocks) {
    if (b.columns && typeof b.columnRatio === "number" && !ratios.has(b.columns)) ratios.set(b.columns, b.columnRatio);
  }
  const next = others.map((b) => ({ ...b }));
  normalizeColumnGroups(next, ratios);
  return others.every((b, i) => !fixedBlock(p, b) || same(b, next[i]));
}
const protectedRef = (b) => !!(privateRefs(b.html) || b.cells?.some((row) => row.some((cell) => privateRefs(cell))));
function requiresOriginal(blocks) {
  if (!S.team || !blocks.some(protectedRef)) return false;
  toast(L("\u53D7\u4FDD\u62A4\u7684\u5F15\u7528\u9700\u8981\u4FDD\u7559\u5728\u539F\u533A\u5757\u3002\u53EF\u590D\u5236\u53EF\u89C1\u6587\u5B57\u3002", "Protected references must stay in the original block. You can copy the visible text."));
  return true;
}
const mountedBlocks = /* @__PURE__ */ new WeakMap();
function blockColorClass(b) {
  return b.color && colors.includes(b.color) ? " color-" + b.color + (b.bg ? " bg-mark" : " fg-mark") : "";
}
function attributePainter(p, items) {
  if (p.database || p.id !== (S.peekId || S.pageId)) return;
  const body = $((S.peekId ? "#peek" : "#scroll") + ' [data-doc="' + p.id + '"] .blocks');
  if (!body || mountedBlocks.get(body)?.page !== p) return;
  const rows = items.length > 1 ? new Map($$(".block[data-bid]", body).map((row) => [row.dataset.bid, row])) : null;
  const paints = [];
  for (const block2 of items) {
    const row = rows ? rows.get(block2.id) : $('.block[data-bid="' + block2.id + '"]', body);
    if (!row || row.closest(".blocks") !== body || !row.classList.contains("b-" + block2.type)) return;
    const old = blockColorClass(block2);
    const box = block2.type === "todo" ? row.querySelector(":scope > .rich-wrap > .marker > input.tick") : null;
    const field = box && row.querySelector(":scope > .rich-wrap > .rich");
    if (block2.type === "todo" && (!box || !field)) return;
    paints.push(() => {
      const next = blockColorClass(block2);
      if (old !== next) {
        if (old) row.classList.remove(...old.trim().split(" "));
        if (next) row.classList.add(...next.trim().split(" "));
      }
      if (box && field) {
        box.checked = !!block2.checked;
        field.classList.toggle("done", box.checked);
      }
    });
  }
  return () => {
    for (const paint of paints) paint();
  };
}
function changeBlockAttributes(p, items, patch) {
  if (!items.length || p.locked || p.database || S.doc?.pages[p.id] !== p || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId || S.team && !S.team.canEdit(p) || !canArrangeBlocks(p, items)) return false;
  const owned = items.length > 1 ? new Set(p.blocks) : null;
  if (items.some((b) => !(owned ? owned.has(b) : p.blocks.includes(b)) || "checked" in patch && b.type !== "todo")) return false;
  if (items.every((b) => "checked" in patch ? Boolean(b.checked) === Boolean(patch.checked) : (b.color || "") === (patch.color || "") && Boolean(b.color && b.bg) === Boolean(patch.color && patch.bg))) return true;
  const paint = attributePainter(p, items);
  let changed = false;
  const apply = () => {
    for (const b of items) Object.assign(b, patch);
    changed = true;
  };
  if (paint) changeSinglePage(p, apply);
  else change(title(p), apply, true, p, "", "page");
  if (!changed || S.doc?.pages[p.id] !== p) return false;
  paint?.();
  if (paint && p.db) S.recordBodyChanged?.(p, true);
  return true;
}
const pageFontClasses = pageFonts.map(([id]) => "font-" + id);
function paintPageAppearance(p) {
  if (p.database || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId) return false;
  const scope = p.id === S.peekId ? "#peek .peek-overlay:not(.leaving)" : "#scroll";
  const article = $(scope + ' .doc[data-doc="' + CSS.escape(p.id) + '"]');
  if (!article) return false;
  article.classList.toggle("full", Boolean(p.full || p.database));
  article.classList.toggle("compact", Boolean(p.small));
  article.classList.remove(...pageFontClasses);
  article.classList.add("font-" + pageFont(p.font));
  return true;
}
function changePageAppearance(p, mutate) {
  if (!S.doc || S.doc.pages[p.id] !== p || p.locked || p.database || S.team && (S.team.ended || !S.team.canEdit(p))) return;
  const scope = p.id === S.peekId ? "#peek .peek-overlay:not(.leaving)" : "#scroll";
  const canLocal = p.id === (S.peekId || S.pageId) && !(S.expanded && !S.peekId) && Boolean($(scope + ' .doc[data-doc="' + CSS.escape(p.id) + '"]'));
  if (!canLocal) {
    change(title(p), mutate, true, p, "", "page");
    return;
  }
  let applied = false;
  changeSinglePage(p, () => {
    mutate();
    applied = true;
  });
  if (applied && S.doc?.pages[p.id] === p) {
    if (!paintPageAppearance(p)) S.render();
    else if (p.db) S.recordBodyChanged?.(p, true);
  }
}
function sameBlockAttributes(a, b) {
  return a.checked === b.checked && a.color === b.color && a.bg === b.bg;
}
function replayBlockAttributes(p, index, fresh, base) {
  if (S.expanded && !S.peekId) return false;
  const rest = ({ checked, color: color2, bg, ...b }) => b;
  const items = [], sources = [];
  const baseline = new Set(base?.blocks);
  for (const [i, next] of fresh.entries()) {
    const b = p.blocks[index + i];
    if (!b || b.id !== next.id || !same(rest(b), rest(next))) return false;
    if (sameBlockAttributes(b, next)) continue;
    if (baseline.has(b) || b.checked !== next.checked && b.type !== "todo") return false;
    items.push(b);
    sources.push(next);
  }
  if (!items.length || !canArrangeBlocks(p, items)) return false;
  const paint = attributePainter(p, items);
  if (!paint) return false;
  items.forEach((b, i) => {
    for (const field of ["checked", "color", "bg"]) {
      if (!Object.hasOwn(sources[i], field)) delete b[field];
      else Object.assign(b, { [field]: sources[i][field] });
    }
  });
  paint();
  return true;
}
const LOCAL_PATCH_MAX = 64;
const paragraphTypes = /* @__PURE__ */ new Set(["text", "quote", "bullet", "todo", "number", "h1", "h2", "h3", "divider", "callout"]);
const isPatchableParagraphType = (type) => paragraphTypes.has(type);
const paragraphFields = /* @__PURE__ */ new Set(["id", "type", "html", "depth", "checked", "color", "bg", "emoji"]);
const columnFields = /* @__PURE__ */ new Set(["columns", "side", "columnRatio", "columnCount", "columnWidths", "columnPath"]);
function canPatchParagraph(b) {
  return !!b && paragraphTypes.has(b.type) && !privateRefs(b.html) && Object.keys(b).every((key) => paragraphFields.has(key) || !!b.columns && typeof b.columns === "string" && columnFields.has(key));
}
function bodyAnchor(p, body, target) {
  if (!target) return null;
  const el = node(p, target);
  const anchor = target.columns ? el?.closest('.columns[data-level="0"]') ?? null : el;
  return anchor && anchor.parentElement === body ? anchor : null;
}
function listNumber(blocks, index) {
  if (blocks[index]?.type !== "number") return 0;
  const depth = blocks[index].depth || 0;
  let number = 1;
  for (let i = index - 1; i >= 0; i--) {
    if (!sameBlockSlot(blocks[i], blocks[index])) break;
    const prior = blocks[i].depth || 0;
    if (prior > depth) continue;
    if (prior < depth || blocks[i].type !== "number") break;
    number++;
  }
  return number;
}
function relabel(blocks, index, row) {
  const counters = [];
  for (let i = index; i < blocks.length; i++) {
    const b = blocks[i], depth = b.depth || 0;
    if (b.columns || !depth && b.type !== "number") break;
    if (!row || row.getAttribute("data-bid") !== b.id) return false;
    counters.length = depth + 1;
    if (b.type === "number") {
      const marker = row.querySelector(".number-marker");
      if (!marker) return false;
      const prior = counters[depth];
      const value = prior == null ? listNumber(blocks, i) : prior + 1;
      counters[depth] = value;
      const label = String(value) + ".";
      if (marker.textContent !== label) marker.textContent = label;
    } else counters[depth] = 0;
    row = row.nextElementSibling;
  }
  return true;
}
const heading = (el) => el.matches(".b-h1,.b-h2,.b-h3");
function columnPatch(view, body, index, count, items, group) {
  const p = view.page;
  let start = index, end = index + count;
  while (start > 0 && p.blocks[start - 1].columns === group) start--;
  while (end < p.blocks.length && p.blocks[end].columns === group) end++;
  const eligible = (b) => b.columns === group && canPatchParagraph(b);
  if (end === start || end - start > 48 || !p.blocks.slice(start, end).every(eligible) || !items.every(eligible) || p.blocks.some((b, i) => b.columns === group && (i < start || i >= end))) return;
  const grid = node(p, p.blocks[start])?.closest('.columns[data-level="0"]');
  if (!grid || grid.parentElement !== body || grid.querySelector(".dragging")) return;
  const before = p.blocks[start - 1], after = p.blocks[end];
  return () => {
    const limit = end + items.length - count;
    if (!body.isConnected || grid.parentElement !== body || limit <= start || limit - start > 48 || items.some((b, i) => p.blocks[index + i] !== b) || p.blocks[start - 1] !== before || p.blocks[limit] !== after || !p.blocks.slice(start, limit).every(eligible)) return false;
    const next = view.columns(start, limit);
    if (!next) return false;
    const selector = ".b-h1,.b-h2,.b-h3";
    const outline = !!grid.querySelector(selector) || !!next.querySelector(selector);
    grid.replaceWith(next);
    if (outline) body.dispatchEvent(new CustomEvent("ink:outline-sync", { bubbles: true }));
    return true;
  };
}
function paragraphNodes(p, index, count, items = []) {
  if (index < 0 || index + count > p.blocks.length || count > LOCAL_PATCH_MAX || items.length > LOCAL_PATCH_MAX || p.locked || p.database || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId) return;
  const record2 = !!p.db;
  const ordinary = !record2 && !p.notionLayout;
  const size = p.blocks.length, proposed = size - count + items.length;
  if (!proposed || S.team && !S.team.canEdit(p) || p.notionLayout && (!record2 && Math.min(size, proposed) <= 1 || p.blocks[index - 1]?.media)) return;
  const body = $((S.peekId ? "#peek " : "#scroll ") + '[data-doc="' + p.id + '"] .blocks');
  const view = body && mountedBlocks.get(body);
  if (!body || !view || view.page !== p) return;
  const prior = p.blocks.slice(index, index + count);
  if (!prior.every(canPatchParagraph) || !items.every(canPatchParagraph)) return;
  const group = (prior[0] || items[0])?.columns;
  const after = p.blocks[index + count];
  const preserved = p.blocks.length - count;
  const otherColumns = count > items.length ? p.blocks.filter((b) => b.columns && b.columns !== group) : [];
  const slots = otherColumns.map(slotOf);
  const unchanged = () => p.blocks.length === preserved + items.length && otherColumns.every((b, i) => same(slots[i], slotOf(b)));
  const painted = () => {
    if (ordinary) body.classList.toggle("long-prose", p.blocks.length >= 120);
    if (size === 1 || p.blocks.length === 1) {
      const sole = p.blocks.length === 1, first = p.blocks[0];
      if (first && canPatchParagraph(first))
        node(p, first)?.querySelector(".rich")?.classList.toggle("first", sole);
      if (ordinary) {
        const starter = body.nextElementSibling;
        const show = sole && isBlankStarterPage(p) && (!S.team || S.team.canEdit(p));
        if (starter instanceof HTMLElement && starter.classList.contains("starter")) starter.hidden = !show;
        else if (show) return false;
      }
    }
    if (record2) S.recordBodyChanged?.(p, true);
    return true;
  };
  if (typeof group === "string" && group) {
    const repaint = columnPatch(view, body, index, count, items, group);
    if (repaint) return () => unchanged() && repaint() && painted();
    return;
  }
  if (prior.some((b) => b.columns) || items.some((b) => b.columns)) return;
  const anchor = bodyAnchor(p, body, after);
  if (after && !anchor) return;
  const oldDepth = prior[0]?.depth || 0;
  const previous = [];
  for (const b of prior) {
    const el = node(p, b);
    if (!el || el.parentElement !== body) return;
    previous.push(el);
  }
  const lastText = !after && prior[0]?.type === "text" && prior[0] === items[0] && (count === 1 && items.length === 2 || count === 2 && items.length === 1) ? { ...prior[0] } : void 0;
  return () => {
    if (!body.isConnected || items.length > LOCAL_PATCH_MAX || p.blocks[index + items.length] !== after || !unchanged() || anchor && anchor.parentElement !== body || previous.some((el) => el.parentElement !== body)) return false;
    const besideVisibleSibling = !count && !!anchor && !after?.columns && !!after?.depth && items.every((b) => b.depth === after.depth);
    if ((p.blocks[index]?.depth || 0) > oldDepth && !besideVisibleSibling) {
      const prev = p.blocks[index - 1];
      if (!prev || prev.type === "toggle" || node(p, prev)?.parentElement !== body) return false;
    }
    const next = [];
    for (const [i, b] of items.entries()) {
      if (p.blocks[index + i] !== b || b.columns || !canPatchParagraph(b)) return false;
      if (!i && lastText && b === prior[0] && same(b, lastText)) {
        next.push(previous[0]);
        continue;
      }
      const el = view.row(index + i);
      if (!el) return false;
      next.push(el);
    }
    const refreshOutline = previous.some(heading) || next.some(heading);
    if (!relabel(p.blocks, index + items.length, anchor)) return false;
    if (previous.length) {
      for (let i = 1; i < previous.length; i++) previous[i].remove();
      if (previous[0] === next[0]) previous[0].after(...next.slice(1));
      else previous[0].replaceWith(...next);
    } else for (const el of next) body.insertBefore(el, anchor);
    if (refreshOutline) body.dispatchEvent(new CustomEvent("ink:outline-sync", { bubbles: true }));
    return painted();
  };
}
function moveParagraphNodes(p, sourceIdx, items, afterDest) {
  if (sourceIdx < 0 || !items.length || items.length > LOCAL_PATCH_MAX || sourceIdx + items.length > p.blocks.length || p.locked || p.database || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId) return;
  const record2 = !!p.db;
  if (!record2 && p.blocks.length <= 1 || S.team && !S.team.canEdit(p) || p.notionLayout) return;
  if (items.some((b, i) => p.blocks[sourceIdx + i] !== b || b.columns || !canPatchParagraph(b))) return;
  if (afterDest && items.includes(afterDest)) return;
  const body = $((S.peekId ? "#peek " : "#scroll ") + '[data-doc="' + p.id + '"] .blocks');
  const view = body && mountedBlocks.get(body);
  if (!body || !view || view.page !== p) return;
  const oldEls = [];
  for (const b of items) {
    const el = node(p, b);
    if (!el || el.parentElement !== body) return;
    oldEls.push(el);
  }
  const destAnchor = bodyAnchor(p, body, afterDest);
  if (afterDest && !destAnchor) return;
  const oldAfter = p.blocks[sourceIdx + items.length];
  const oldAfterAnchor = bodyAnchor(p, body, oldAfter);
  if (oldAfter && !oldAfterAnchor) return;
  const size = p.blocks.length;
  return () => {
    if (!body.isConnected || p.blocks.length !== size || destAnchor && destAnchor.parentElement !== body || oldEls.some((el) => el.parentElement !== body)) return false;
    const finalIdx = p.blocks.indexOf(items[0]);
    if (finalIdx < 0 || finalIdx + items.length > p.blocks.length || items.some((b, i) => p.blocks[finalIdx + i] !== b || b.columns || !canPatchParagraph(b)) || p.blocks[finalIdx + items.length] !== afterDest) return false;
    const prevBlock = p.blocks[finalIdx - 1];
    if ((items[0].depth || 0) > 0 && (!prevBlock || prevBlock.type === "toggle" || node(p, prevBlock)?.parentElement !== body)) return false;
    const next = [];
    for (let i = 0; i < items.length; i++) {
      const el = view.row(finalIdx + i);
      if (!el) return false;
      next.push(el);
    }
    const refreshOutline = oldEls.some(heading) || next.some(heading);
    for (const el of oldEls) el.remove();
    if (destAnchor) destAnchor.before(...next);
    else body.append(...next);
    if (oldAfter && oldAfterAnchor && oldAfterAnchor.parentElement === body) {
      const oldIdx = p.blocks.indexOf(oldAfter);
      if (oldIdx < 0 || !relabel(p.blocks, oldIdx, oldAfterAnchor)) return false;
    }
    if (!relabel(p.blocks, finalIdx + items.length, destAnchor)) return false;
    if (refreshOutline) body.dispatchEvent(new CustomEvent("ink:outline-sync", { bubbles: true }));
    if (record2) S.recordBodyChanged?.(p, true);
    return true;
  };
}
function rowLookup(p) {
  let first = true, rows;
  return (b) => {
    if (first) {
      first = false;
      return node(p, b);
    }
    if (!rows) {
      rows = /* @__PURE__ */ new Map();
      for (const el of $$('[data-doc="' + p.id + '"] .block[data-bid]')) {
        if (el.dataset.bid) rows.set(el.dataset.bid, el);
      }
    }
    return rows.get(b.id);
  };
}
function removeBlocks(p, roots, focus = false) {
  if (!roots.length || p.locked || p.database || !S.doc) return;
  const plan = blockRemoval(S.doc, p, roots);
  const { items, children: pages, detached, sources } = plan;
  if (!items.length || !canEditStructure(p) && items.some(protectedBlock) || requiresOriginal(items)) return;
  if (!canDetachColumns(p, items, false)) return toast(L("\u8BF7\u4FDD\u7559\u53D7\u4FDD\u62A4\u533A\u5757\u6240\u5728\u7684\u5206\u680F", "Keep the columns containing protected blocks."));
  const retainParent = () => !!S.team && S.team.info.areas?.[p.id] !== "mine";
  const keepParent = retainParent();
  const team = S.team;
  if (team && (pages.some((page) => team.role(page) < 5) || !keepParent && detached.some((page) => !team.info.canCreate || team.role(page) < 5))) {
    release();
    return toast(L("\u9700\u8981\u5B50\u9875\u9762\u7684\u5B8C\u5168\u8BBF\u95EE\u6743\u9650\u624D\u80FD\u79FB\u9664\u6B64\u9875\u9762\u5757", "Full access to the subpage is required to remove this page block"));
  }
  const eligible = (db, source = false) => {
    const host = db && S.doc?.pages[db.page];
    if (!db || !host || host.locked || db.locked) return false;
    if (!S.team) return true;
    const role = S.team.info.dbRoles?.[db.id] ?? (!S.base?.dbs?.[db.id] ? S.team.role(host) : 0);
    return role >= (source ? 4 : 5) && !S.team.info.schemaLocked?.[db.id] && S.team.canEdit(host);
  };
  const dbs = sources.filter((b) => eligible(S.doc?.dbs[b.db], true));
  const orphans = plan.orphans.filter((db) => eligible(db));
  const retained = sources.length > dbs.length || plan.orphans.length > orphans.length;
  const count = dbs.length + orphans.length;
  const chosen = new Set(items);
  const run2 = () => {
    const doc = S.doc;
    const live = doc && blockRemoval(doc, p, roots);
    if (!doc || !live || doc.pages[p.id] !== p || p.locked || S.team && !S.team.canEdit(p) || !canRemoveBlockTree(p, roots) || !canDetachColumns(p, live.items, false) || retainParent() !== keepParent || orphans.some((d) => !eligible(d)) || dbs.some((b) => !eligible(doc.dbs[b.db], true)) || removalKeys.some((k) => live[k].length !== plan[k].length || live[k].some((b, i) => b !== plan[k][i]))) {
      release();
      return toast(L("\u9875\u9762\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9", "The page changed. Select the blocks again."));
    }
    if (requiresOriginal(items)) return;
    release();
    const index = p.blocks.indexOf(items[0]);
    const singlePage = !pages.length && !detached.length && !sources.length && !plan.orphans.length && !dbs.length && !orphans.length;
    const local = singlePage && items.every((b, i) => b === p.blocks[index + i]) && paragraphNodes(p, index, items.length);
    let removed = false;
    const remove = () => {
      for (const page of pages) {
        page.removedAt = index;
        trashPage(doc, page);
      }
      if (!keepParent) for (const page of detached) page.parent = null;
      for (const b of dbs) trashDatabase(doc, p, b);
      for (const db of orphans) trashDetachedTable(doc, db);
      p.blocks = p.blocks.filter((b) => !chosen.has(b));
      normalizeColumnGroups(p.blocks);
      if (!p.blocks.length) p.blocks.push(block());
      removed = true;
    };
    if (local && (p.db || p.notionLayout)) changeSinglePage(p, remove);
    else change(title(p), remove, !local, p, "", singlePage ? "page" : "workspace");
    if (!removed || S.doc?.pages[p.id] !== p) return;
    if (local && !local()) S.render();
    if (focus) {
      const lookup = rowLookup(p);
      const editable = (b) => {
        const field = lookup(b)?.querySelector(".rich,.simple-edit,.db-title");
        return field?.isContentEditable && !field.closest("[hidden],[inert]");
      };
      let previous, next;
      for (let i = index - 1; i >= 0; i--) if (editable(p.blocks[i])) {
        previous = p.blocks[i];
        break;
      }
      if (!previous) {
        for (let i = index; i < p.blocks.length; i++) if (editable(p.blocks[i])) {
          next = p.blocks[i];
          break;
        }
      }
      if (previous || next) S.focusBlock?.(p, previous || next, previous ? "end" : 0);
      else $('[data-doc="' + p.id + '"] .page-title')?.focus();
    }
    const owner = viewOwner(), serial = S.editSerial;
    const restore = () => {
      if (!owner() || serial !== S.editSerial)
        return toast(L("\u9875\u9762\u6216\u7F16\u8F91\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6309\u987A\u5E8F\u64A4\u9500\u3002", "The page or edit history changed. Undo recent edits in order."));
      const id = focus && items.length === 1 && canPatchParagraph(items[0]) ? items[0].id : void 0;
      const missing = id && !S.doc?.pages[p.id]?.blocks.some((b) => b.id === id);
      undo();
      if (!missing || hasPop() || isModal() || (S.peekId || S.pageId) !== p.id) return;
      const page = S.doc?.pages[p.id], restored = page?.blocks.find((b) => b.id === id);
      if (page && !page.locked && restored && node(page, restored)?.querySelector(".rich")?.isContentEditable)
        S.focusBlock?.(page, restored, "end");
    };
    toast(retained ? L("\u533A\u5757\u5DF2\u79FB\u9664\uFF0C\u53D7\u4FDD\u62A4\u7684\u6570\u636E\u5E93\u53CA\u8BB0\u5F55\u5DF2\u4FDD\u7559", "Block removed. Protected databases and records are retained.") : detached.length && !pages.length && !count ? keepParent ? L("\u5DF2\u79FB\u9664\u9875\u9762\u5757\uFF0C\u4ECD\u88AB\u5F15\u7528\u7684\u5B50\u9875\u9762\u4FDD\u7559\u539F\u5171\u4EAB\u6743\u9650", "Page block removed. Referenced subpages keep their shared access.") : L("\u5DF2\u79FB\u9664\u9875\u9762\u5757\uFF0C\u4ECD\u88AB\u5F15\u7528\u7684\u5B50\u9875\u9762\u5DF2\u79FB\u5230\u9876\u5C42\u4FDD\u7559", "Page block removed. Referenced subpages moved to top level.") : L("\u5185\u5BB9\u5757\u5DF2\u5220\u9664", "Blocks removed"), L("\u64A4\u9500", "Undo"), restore);
  };
  if (!pages.length && !count) return run2();
  const detail = [
    pages.length && L(pages.length + " \u4E2A\u5B50\u9875\u9762", pages.length + " subpages"),
    count && L(count + " \u4E2A\u6570\u636E\u5E93\u53CA\u5176\u8BB0\u5F55", count + " databases and their records")
  ].filter(Boolean).join(L("\u3001", " and "));
  const last = orphans.length ? L("\u8FD9\u662F\u300C" + orphans.map((d) => d.title || "\u672A\u547D\u540D\u6570\u636E\u5E93").join("\u300D\u3001\u300C") + "\u300D\u6700\u540E\u53EF\u89C1\u7684\u5F15\u7528\u3002", "Last visible reference to " + orphans.map((d) => d.title || "Untitled database").join(", ") + ". ") : "";
  confirmAction(
    L("\u5220\u9664\u6240\u9009\u5185\u5BB9\uFF1F", "Remove selected blocks?"),
    last + L(
      detail + "\u5C06\u79FB\u5230\u56DE\u6536\u7AD9\u3002\u4ECD\u88AB\u5F15\u7528\u7684\u9875\u9762\u548C\u6570\u636E\u5E93\u4F1A\u4FDD\u7559" + (detached.length ? "\uFF0C\u5B50\u9875\u9762\u5C06\u79FB\u51FA\u5F53\u524D\u7236\u9875\u3002" : "\u3002"),
      detail + " will move to Trash. Referenced pages and databases will be kept" + (detached.length ? " (subpages will be moved to top level)." : ".")
    ),
    run2,
    L("\u79FB\u5230\u56DE\u6536\u7AD9", "Move to trash"),
    true
  );
}
function run(p, items, command) {
  if (!items.length || p.database) return release();
  const tree = blockTrees(p.blocks, items);
  if (!tree.length) return release();
  const tail = tree.at(-1);
  if (!tail) return release();
  const start = p.blocks.indexOf(tree[0]), last = p.blocks.indexOf(tail);
  if (start < 0 || last < 0) return release();
  if (command === "copy") {
    copyText(markdown(p, tree));
    return;
  }
  if (p.locked || S.team && !S.team.canEdit(p)) return;
  if (command === "delete") return removeBlocks(p, items, true);
  const doc = S.doc;
  if (command === "duplicate" && !doc) return;
  let ordered;
  if (command === "up" || command === "down") {
    ordered = p.blocks.slice();
    if (!shiftSelectedBlocks(ordered, items, command === "up" ? -1 : 1) || !canReorderBlocks(p, ordered)) return;
  } else if (!canArrangeBlocks(p, typeof command === "object" ? items : tree)) return;
  if ((command === "indent" || command === "outdent") && !canIndentTrees(p.blocks, tree, command === "outdent" ? -1 : 1)) return;
  release();
  if (typeof command === "object") {
    changeBlockAttributes(p, items, command);
    return;
  }
  let after, chosen = items;
  const contiguous = tree.every((b, i) => b === p.blocks[start + i]);
  const createsExternal = command === "duplicate" && tree.some((b) => b.type === "page" || b.type === "database");
  let paint;
  const added = [];
  if (command === "duplicate" && doc) {
    if (!createsExternal && contiguous && !tree.some((b) => b.columns) && tree.length <= LOCAL_PATCH_MAX && tree.every(canPatchParagraph))
      paint = paragraphNodes(p, last + 1, 0, added);
  } else if (command === "indent" || command === "outdent") {
    if (contiguous && tree.length <= LOCAL_PATCH_MAX) paint = paragraphNodes(p, start, tree.length, tree);
  } else if (ordered && ordered.length === p.blocks.length) {
    let diffStart = 0, diffEnd = ordered.length - 1;
    while (diffStart <= diffEnd && p.blocks[diffStart] === ordered[diffStart]) diffStart++;
    while (diffEnd >= diffStart && p.blocks[diffEnd] === ordered[diffEnd]) diffEnd--;
    if (diffStart <= diffEnd && diffEnd - diffStart + 1 <= LOCAL_PATCH_MAX)
      paint = paragraphNodes(p, diffStart, diffEnd - diffStart + 1, ordered.slice(diffStart, diffEnd + 1));
  }
  let applied = false;
  const mutate = () => {
    if (command === "duplicate" && doc) {
      chosen = duplicateTrees(doc, p, tree, L(" \u526F\u672C", " copy"), copyAccess());
      added.push(...chosen);
      after = [chosen[0], chosen.at(-1)];
    } else if (command === "indent" || command === "outdent") {
      indentTrees(p.blocks, tree, command === "outdent" ? -1 : 1);
      after = [items[0], items.at(-1)];
    } else if (ordered) {
      p.blocks = ordered;
      after = [items[0], items.at(-1)];
    }
    applied = true;
  };
  if (paint) changeSinglePage(p, mutate);
  else change(title(p), mutate, true, p, "", createsExternal ? "workspace" : "page");
  if (paint && applied && S.doc?.pages[p.id] === p && !paint()) S.render();
  if (after) selectBlocks(p, after[0], after[1], chosen.map((b) => b.id));
}
function selectBlocks(p, first, last = first, ids = null) {
  if (p.database || !first || !last) return;
  release(true);
  if (isBlurrable(document.activeElement)) document.activeElement.blur();
  getSelection()?.removeAllRanges();
  $("#format")?.replaceChildren();
  current = { page: p.id, start: first.id, end: last.id, ids: ids && new Set(ids) };
  const items = selection(p);
  if (!items.length) return release();
  const picked = new Set(items.map((b) => b.id));
  for (const el of $$('[data-doc="' + p.id + '"] .block[data-bid]')) if (el.dataset.bid && picked.has(el.dataset.bid)) el.classList.add("block-picked");
  const editTree = !p.locked && canEditBlockTree(p, items);
  const bar = div(
    "block-toolbar format-bar",
    span("bulk-count", items.length + L(" \u4E2A\u5185\u5BB9\u5757", " blocks")),
    S.team?.ai?.availableSource(p) ? [
      btn("boundlessAI", L("\u8BE2\u95EE AI", "Ask AI"), () => {
        const panel = $('.bl-pane[data-pane="chat"]');
        if (panel) panel.dispatchEvent(new Event("bl:ask-selection"));
        else S.team?.ai.chat().catch((err) => toast(err.message));
      }, "btn small", L("\u5728\u53F3\u4FA7\u8BE2\u95EE\u8FD9\u4E9B\u533A\u5757", "Ask about these blocks in the side panel"), 16),
      S.team.canEdit(p) ? ib("bulb", L("\u5C31\u5730\u7F16\u8F91\u6240\u9009\u6587\u5B57", "Edit selected text in place"), () => S.team?.ai.multi(p, items)) : null
    ] : null,
    p.locked || !items.some((b) => ["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "quote", "callout", "code"].includes(b.type)) ? null : ib("refresh", L("\u8F6C\u6362\u4E3A", "Turn into"), (_e, t) => S.convertBlocks?.(p, items, t)),
    !editTree ? null : ib("corner", L("\u79FB\u52A8\u5230", "Move to"), () => S.moveBlocks?.(p, items)),
    !editTree ? null : ib("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => run(p, items, "duplicate")),
    ib("code", L("\u590D\u5236\u4E3A Markdown", "Copy as Markdown"), () => run(p, items, "copy")),
    p.locked ? null : [
      !canArrangeBlocks(p, items) ? null : ib("palette", L("\u989C\u8272", "Color"), (_e, t) => {
        const first2 = items[0], same2 = items.every((b) => b.color === first2.color && !!b.bg === !!first2.bg);
        const active2 = same2 ? { fg: first2.bg ? "" : first2.color || "", bg: first2.bg ? first2.color || "" : "" } : void 0;
        pop(
          t,
          colorList((color2, bg) => run(p, items, { color: color2, bg: !!color2 && bg }), active2),
          { width: 242, above: true, sheet: true, cls: "palette-pop" }
        );
      }),
      ib("sortUp", L("\u4E0A\u79FB", "Move up"), () => run(p, items, "up")),
      ib("sortDown", L("\u4E0B\u79FB", "Move down"), () => run(p, items, "down")),
      canRemoveBlockTree(p, items) ? ib("trash", L("\u5220\u9664", "Delete"), () => run(p, items, "delete")) : null
    ],
    ib("x", L("\u53D6\u6D88\u9009\u62E9", "Deselect"), release)
  );
  document.body.append(bar);
  const rect = node(p, items[0])?.closest(".scroller")?.getBoundingClientRect();
  if (rect) {
    bar.style.left = rect.left + rect.width / 2 + "px";
    bar.style.maxWidth = Math.max(200, rect.width - 18) + "px";
  }
  announce();
}
function extend(p, b) {
  const first = active() === p ? p.blocks.find((x) => x.id === current?.start) : null;
  selectBlocks(p, first || b, b);
}
function editSelection(e) {
  const p = active();
  if (!p || isModal() || hasPop() || e.isComposing || e.defaultPrevented || isElement(e.target) && e.target.closest(".bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]")) return;
  const items = selection(p);
  if (!items.length) return release();
  const key = e.key, mod = e.ctrlKey || e.metaKey;
  if (key === "Escape") {
    stop(e);
    release();
    return;
  }
  if (key === "Enter") {
    stop(e);
    release();
    S.focusBlock?.(p, items[0]);
    return;
  }
  if (mod && key.toLowerCase() === "a") {
    stop(e);
    selectBlocks(p, p.blocks[0], p.blocks.at(-1));
    return;
  }
  if (mod && e.altKey && /^Digit[0-8]$/.test(e.code) && !p.locked) {
    const type = ["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "code"][Number(e.code.at(-1))];
    stop(e);
    S.turnBlocksType?.(p, items, type);
    return;
  }
  if (mod && key.toLowerCase() === "d") {
    stop(e);
    run(p, items, "duplicate");
    return;
  }
  if (mod && key.toLowerCase() === "z") {
    release();
    return;
  }
  if (["Delete", "Backspace"].includes(key)) {
    stop(e);
    run(p, items, "delete");
    return;
  }
  if (key === "Tab") {
    stop(e);
    run(p, items, e.shiftKey ? "outdent" : "indent");
    return;
  }
  if (["ArrowUp", "ArrowDown"].includes(key)) {
    stop(e);
    const dir = key === "ArrowDown" ? 1 : -1;
    if (mod || e.altKey) {
      run(p, items, dir === 1 ? "down" : "up");
      return;
    }
    const visible = new Set(Array.from($$('[data-doc="' + p.id + '"] .block[data-bid]'), (el) => el.dataset.bid));
    let idx = p.blocks.findIndex((b) => b.id === current?.end);
    if (idx < 0) return release();
    do {
      idx += dir;
    } while (p.blocks[idx] && !visible.has(p.blocks[idx].id));
    const next = p.blocks[idx];
    if (!next) return;
    if (e.shiftKey) extend(p, next);
    else selectBlocks(p, next);
    node(p, next)?.scrollIntoView({ block: "nearest" });
  }
}
function canCutTree(p, tree) {
  const selected = new Set(tree);
  const remains = S.team && !ownsHistory(p) ? new Set(p.blocks.filter((b) => !selected.has(b)).map((b) => b.media?.asset)) : null;
  return tree.every((b) => {
    if (b.upload || b.aiSpec || b.agentId || S.team && protectedRef(b)) return false;
    if (clipMediaTypes.has(b.type)) {
      const { asset, url } = b.media || {};
      if (asset) return validAsset(asset) && (!remains || remains.has(asset));
      const link = safeURL(url);
      return !!link && !attachmentURL(link) && (b.type === "file" || link.startsWith("https:"));
    }
    if (b.type === "bookmark") return !!safeURL(b.url);
    if (b.type === "link") return canEditStructure(p) && typeof b.page === "string" && Object.hasOwn(S.doc?.pages ?? {}, b.page);
    return clipRichTypes.has(b.type) || ["table", "divider", "toc"].includes(b.type);
  });
}
function setupSelection() {
  window.addEventListener("bl:end", () => {
    lastOwnedCut = null;
  });
  Object.assign(S, { selectBlocks, releaseBlocks: release, extendBlocks: extend, blockSelection: snapshot });
  document.addEventListener("pointerdown", (e) => {
    const target = isElement(e.target) ? e.target : null;
    if (target?.closest(".block-toolbar,#pop,#dialog,.bl-pane,.pick-layer,.bl-floating-ai,.bl-draft-stage")) return;
    const el = target?.closest(".block") || null;
    if (current && e.shiftKey && el && el.closest("[data-doc]")?.dataset.doc === current.page) {
      const p = active();
      stop(e);
      if (p) extend(p, p.blocks.find((b) => b.id === el.dataset.bid));
      return;
    }
    if (current) release();
    beginMarquee(e);
  }, true);
  document.addEventListener("keydown", editSelection);
  for (const event of ["copy", "cut"]) document.addEventListener(event, (e) => {
    const p = active();
    if (!p || isModal() || hasPop() || isElement(e.target) && e.target.closest(".bl-pane,.bl-inline-writer,input,textarea,[contenteditable=true],[contenteditable=plaintext-only]")) return;
    const items = selection(p);
    if (!items.length || !e.clipboardData) return;
    stop(e);
    const tree = blockTrees(p.blocks, items);
    const cut = event === "cut" && !p.locked;
    const remove = cut && canCutTree(p, tree);
    const copied = writeBlockClipboard(e.clipboardData, p, tree, remove);
    if (cut) {
      if (!remove || !copied) return toast(L("\u90E8\u5206\u5185\u5BB9\u65E0\u6CD5\u5B8C\u6574\u526A\u5207\uFF0C\u5DF2\u4FDD\u7559\u539F\u533A\u5757", "Some items cannot be cut intact. The original blocks were kept."));
      run(p, items, "delete");
    }
  });
}
function blockHits(rows, x0, y0, x1, y1) {
  const t = Math.min(y0, y1), b = Math.max(y0, y1);
  const l = Math.min(x0, x1), r = Math.max(x0, x1);
  const vertical = rows.filter((item) => item.bottom > t && item.top < b);
  const direct = vertical.filter((item) => item.right >= l && item.left <= r);
  if (direct.length || !vertical.length) return direct;
  let distance = Infinity;
  for (const item of vertical) distance = Math.min(distance, Math.max(item.left - r, l - item.right));
  return vertical.filter((item) => Math.max(item.left - r, l - item.right) <= distance + 12);
}
let cancelDrag;
function beginMarquee(e) {
  if (!e.isPrimary || e.button !== 0 || e.pointerType === "touch" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || isModal() || hasPop() || S.drag) return;
  const origin = isElement(e.target) ? e.target : null;
  const doc = origin?.closest("article[data-doc]") || null, scroller = doc?.closest(".scroller") || null;
  if (!origin || !doc || !scroller || origin.closest("input,textarea,select,button:not(.page-link),a,.block-handle,.simple-table,.database,.page-header,.page-title,.cover,.starter,.row-props,.media-tools,.media-handle,video,audio,iframe,.code-head,.bl-inline-writer,.block-comment,.toc,.resize,.lane-divider")) return;
  const docId = doc.dataset.doc;
  const p = docId ? S.doc?.pages[docId] : void 0;
  if (!p || p.database) return;
  const first = origin.closest(".block[data-bid]"), body = doc.querySelector(".blocks");
  if (!body || !body.children.length) return;
  const fromText = first && origin.closest(".rich,.caption,.simple-edit");
  const firstRect = first?.getBoundingClientRect();
  const pointer = e.pointerId, viewport = scroller.getBoundingClientRect(), top = viewport.top;
  const x0 = e.clientX, y0 = e.clientY, base = scroller.scrollTop;
  if (!first && y0 < body.getBoundingClientRect().top - 32) return;
  cancelDrag?.();
  const events = new AbortController(), signal = events.signal;
  let x = x0, y = y0, selected = [], rows = [], band = null, raf = 0, started = false, last = 0, dirty = true;
  const listen = (target, type, fn) => target.addEventListener(type, fn, { capture: true, signal });
  const localY = (sy) => sy - top + scroller.scrollTop;
  const anchor = y0 - top + base;
  const collect = () => {
    const bodyRect = body.getBoundingClientRect();
    rows = $$(".block[data-bid]", body).flatMap((el) => {
      const r = el.getBoundingClientRect(), id = el.dataset.bid;
      if (!id || !r.height || !r.width) return [];
      const slot = el.closest(".column")?.getBoundingClientRect() || bodyRect;
      return [{
        el,
        id,
        top: localY(r.top),
        bottom: localY(r.bottom),
        left: Math.min(r.left, slot.left),
        right: Math.max(r.right, slot.right)
      }];
    });
    dirty = false;
  };
  const paint = () => {
    if (!doc.isConnected || S.doc?.pages[p.id] !== p) return finish(false);
    if (dirty) collect();
    const sy = clamp(y, top, viewport.bottom), sx = clamp(x, viewport.left, viewport.right);
    const hits = blockHits(rows, x0, anchor, sx, localY(sy));
    const a = new Set(selected), b = new Set(hits);
    for (const r of selected) if (!b.has(r)) r.el.classList.remove("block-picked");
    for (const r of hits) if (!a.has(r)) r.el.classList.add("block-picked");
    selected = hits;
    const originY = clamp(anchor + top - scroller.scrollTop, top, viewport.bottom);
    if (band) Object.assign(band.style, {
      left: Math.min(x0, sx) + "px",
      top: Math.min(originY, sy) + "px",
      width: Math.max(2, Math.abs(sx - x0)) + "px",
      height: Math.max(2, Math.abs(sy - originY)) + "px"
    });
  };
  const frame = (t) => {
    raf = 0;
    if (signal.aborted || !started) return;
    const edge = 38;
    const speed = clamp((y - viewport.bottom + edge) / edge, 0, 1) - clamp((top + edge - y) / edge, 0, 1);
    const old = scroller.scrollTop;
    if (speed) scroller.scrollTop += speed * Math.min(32, last ? t - last : 16) * 1.15;
    last = t;
    paint();
    if (speed && scroller.scrollTop !== old && !raf && !signal.aborted) raf = requestAnimationFrame(frame);
  };
  const refresh = () => {
    if (started && !raf) raf = requestAnimationFrame(frame);
  };
  const move = (ev) => {
    if (ev.pointerId !== pointer) return;
    if (!(ev.buttons & 1)) return finish(false);
    x = ev.clientX;
    y = ev.clientY;
    if (!started) {
      if (Math.hypot(x - x0, y - y0) < 5) return;
      if (fromText) {
        const at = document.elementFromPoint(x, y)?.closest(".block[data-bid]");
        if (at === first || !at && firstRect && y >= firstRect.top - 3 && y <= firstRect.bottom + 3) return;
      }
      if (!doc.isConnected || S.drag) return finish(false);
      if (isBlurrable(document.activeElement) && doc.contains(document.activeElement)) document.activeElement.blur();
      if (signal.aborted || !doc.isConnected || S.drag) return finish(false);
      getSelection()?.removeAllRanges();
      $("#format")?.replaceChildren();
      band = div("block-marquee");
      band.setAttribute("aria-hidden", "true");
      document.body.append(band);
      started = true;
      doc.classList.add("block-sweeping");
      if (ev.isTrusted && doc.isConnected) try {
        doc.setPointerCapture(pointer);
      } catch {
      }
    }
    if (ev.cancelable) ev.preventDefault();
    refresh();
  };
  const finish = (apply) => {
    if (signal.aborted) return;
    events.abort();
    cancelDrag = null;
    cancelAnimationFrame(raf);
    if (!started) return;
    if (doc.hasPointerCapture(pointer)) doc.releasePointerCapture(pointer);
    doc.classList.remove("block-sweeping");
    band?.remove();
    band = null;
    for (const r of selected) r.el.classList.remove("block-picked");
    const guard = (ev) => {
      if (ev.detail > 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    document.addEventListener("click", guard, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", guard, true), 80);
    if (!apply || !doc.isConnected || !selected.length || S.doc?.pages[p.id] !== p) return;
    const ids = selected.map((item) => item.id);
    const byId = new Map(p.blocks.map((item) => [item.id, item]));
    const firstId = ids[0], lastId = ids[ids.length - 1];
    const [a, b] = localY(y) < anchor ? [lastId, firstId] : [firstId, lastId];
    selectBlocks(p, a ? byId.get(a) : void 0, b ? byId.get(b) : void 0, ids);
  };
  cancelDrag = () => finish(false);
  listen(document, "pointermove", move);
  listen(document, "pointerup", (ev) => {
    if (ev.pointerId !== pointer) return;
    if (started) {
      x = ev.clientX;
      y = ev.clientY;
      paint();
    }
    finish(true);
  });
  listen(document, "pointercancel", (ev) => {
    if (ev.pointerId === pointer) finish(false);
  });
  listen(doc, "lostpointercapture", (ev) => {
    if (ev.pointerId === pointer && ev.target === doc) finish(false);
  });
  window.addEventListener("blur", cancelDrag, { signal });
  listen(window, "resize", cancelDrag);
  listen(scroller, "scroll", refresh);
  listen(doc, "dragstart", (ev) => {
    if (started || origin.closest(".page-link")) ev.preventDefault();
    else finish(false);
  });
  listen(doc, "selectstart", (ev) => {
    if (started) ev.preventDefault();
  });
  listen(window, "keydown", (ev) => {
    if (started && ev.key === "Escape") {
      stop(ev);
      finish(false);
    }
  });
}
export {BLOCK_CLIP, LOCAL_PATCH_MAX, blockColorClass, blockHits, canArrangeBlocks, canDetachColumns, canEditBlockTree, canPatchParagraph, canRemoveBlockTree, canReorderBlocks, changeBlockAttributes, changePageAppearance, copiedHTML, isPatchableParagraphType, listNumber, mountedBlocks, moveParagraphNodes, paintPageAppearance, paragraphNodes, readBlockClipboard, removeBlocks, replayBlockAttributes, requiresOriginal, rowLookup, sameBlockAttributes, selectBlocks, setupSelection}
