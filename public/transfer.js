// Auto-generated from web/transfer.ts by ops/web-build.ts. Do not edit directly.
import {codeSpan, encodeTableCell} from './markdown-inline.js'
import {pageFont} from './page-fonts.js'
import {cancelUpload} from './storage.js'
import {S, sessionOwner, viewOwner, activeWorkspaceName, title, change, replaceWorkspace, exportAll, flush, pageURL, hasPageAccess, editablePageTarget, afterPageSave} from './state.js'
import {importFingerprint, openReceipt, receiptDigest} from './import-receipt.js'
import {applyCSV, checkMarkdown, issueLabels, mappingProof, outputProof, planCSV} from './import-plan.js'
import {openSourceImport} from './source-import.js'
import {openCalendarImport} from './calendar-import.js'
import {clone, block, newPage, types, readOnly, display, visibleCols, delimited, query, trashed, activeDatabase, safeURL, pages, validateDoc, markdownFence, sameBlockSlot, colors} from './model.js'
import {cellKey, spanIndex} from './cells.js'
import {plain, cleanHTML, parseMarkdown} from './rich.js'
import {$, h, div, span, btn, ib, icon, item, field, label, line, note, input, select, toggle, modal, modalHead, closeModal, promptEdit, pickFiles, toast, L, download, fail, grow, copyText, sizeText, pref} from './ui.js'
import {filteredView} from './view-filters.js'
import {typeName} from './properties.js'
import {readZip, writeZip, directoryFiles} from './archive.js'
import {prepareMigration, saveMigration, exportEntries, parseCSVTable, inferCSVColumnType, formatSafeCSV} from './migration.js'
import {partition, tracks} from './page-layout.js'
import {widgetURL} from './page-widgets.js'
import {isRecord, isBlob, stopAborted, collectAssetKeys, TransferError} from './backup.js'
import {DEFAULT_TEXT_MAX, validateBackupPlan, classifyTransferError, preflightArchiveSources, sanitizeImportedDoc, isAssetKey, createValidatedUploadStore, readExportAsset, validateImportFile, readUtf8Text} from './transfer-checks.js'
const pathPrefix = () => {
  const v = globalThis.boundlessPath;
  return typeof v === "string" ? v : "";
};
function reportTransferError(err) {
  const info = classifyTransferError(err);
  if (!info.abort) fail(Error(info.message));
  return info;
}
const warningNotes = (warnings) => warnings.length ? [...warnings.slice(0, 4).map((m) => note("\u26A0 " + m)), ...warnings.length > 4 ? [note(L("\u53E6\u6709 " + (warnings.length - 4) + " \u9879\u964D\u7EA7\u63D0\u793A\u3002", warnings.length - 4 + " more warnings."))] : []] : [];
function safeFilename(name, fallback = "Untitled") {
  const safeFb = String(fallback || "Untitled").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "") || "Untitled";
  const raw = typeof name === "string" ? name : "";
  const m = raw.match(/^(.*?)(\.[a-zA-Z0-9]{1,12})$/);
  const stem = m ? m[1] : raw, ext = m ? m[2] : "";
  const clean = stem.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  return (clean || safeFb).slice(0, Math.max(1, 120 - ext.length)) + ext;
}
function parseImportedNote(text, filename = "") {
  if (text != null && typeof text !== "string") throw new TransferError("corrupt-source", L("\u7B14\u8BB0\u5185\u5BB9\u5FC5\u987B\u662F\u6587\u672C", "Note content must be text"));
  const clean = String(text ?? "").replace(/^\uFEFF/, "");
  if (clean.includes("\0")) throw new TransferError("corrupt-source", L("\u7B14\u8BB0\u6587\u4EF6\u5305\u542B\u4E8C\u8FDB\u5236\u63A7\u5236\u5B57\u7B26\uFF0C\u65E0\u6CD5\u5BFC\u5165", "Note contains binary null bytes"));
  const safeName = typeof filename === "string" ? filename.replaceAll("\\", "/").split("/").pop()?.replace(/[\u0000-\u001f\u007f]+/g, "").replace(/\.[^.]+$/, "").replace(/^[.\s]+|[.\s]+$/g, "") || "" : "";
  const head = /\.txt$/i.test(filename) ? null : clean.match(/^# ([^\r\n]+)(?:\r\n?|\n|$)/);
  const title2 = head?.[1]?.trim() || safeName || "Untitled";
  const body = head ? clean.slice(head[0].length).replace(/^(?:[ \t]*(?:\r\n?|\n))+/, "") : clean;
  return { title: title2, body };
}
function saveText(name, text, type = "text/plain") {
  download(new Blob([text], { type: type + ";charset=utf-8" }), safeFilename(name));
}
function md(html, options) {
  if (!html) return "";
  const root = div("");
  root.innerHTML = cleanHTML(html);
  function render(node) {
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1) return "";
    const el = node;
    const content = Array.from(el.childNodes).map(render).join("");
    switch (el.nodeName) {
      case "B":
      case "STRONG":
        return "**" + content + "**";
      case "I":
      case "EM":
        return "*" + content + "*";
      case "S":
      case "STRIKE":
      case "DEL":
        return "~~" + content + "~~";
      case "A": {
        if (el.dataset.ref && options?.relativePage) {
          const ref = options.doc?.pages[el.dataset.ref];
          const path = ref && options.relativePage(ref);
          return path ? "[" + content + "](" + path + ")" : content;
        }
        const href = el.getAttribute("href");
        return href ? "[" + content + "](" + href.replace(/[()]/g, "\\$&") + ")" : content;
      }
      case "SPAN":
        return el.dataset?.blEquation === "1" ? "$" + content + "$" : content;
      case "BR":
        return "\n";
      case "CODE":
        return codeSpan(content);
      default:
        return content;
    }
  }
  return render(root);
}
function mdTable(rows) {
  if (!rows.length) return "";
  const line2 = (r) => "| " + r.map((v) => encodeTableCell(String(v || ""))).join(" | ") + " |";
  return [line2(rows[0]), line2(rows[0].map(() => "---")), ...rows.slice(1).map(line2)].join("\n");
}
function exportCell(doc, p, c) {
  if (c.type === "check" && p.props?.[c.id] == null) return "";
  if (c?.type === "relation") {
    const ids = p.props?.[c.id];
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string").map((id) => doc.pages?.[id]).filter((x) => Boolean(x && !trashed(doc, x))).map((x) => x.title || "").join(", ") : "";
  }
  return display(doc, p, c);
}
function matrix(ctx, doc = S.doc) {
  if (!doc) return [ctx.cols.map((c) => c.name)];
  return [ctx.cols.map((c) => c.name), ...ctx.rows.map((p) => ctx.cols.map((c) => exportCell(doc, p, c)))];
}
function liveContext(ctx) {
  const db = S.doc?.dbs?.[ctx?.db?.id] || ctx?.db;
  const p = ctx?.p?.id ? S.doc?.pages?.[ctx.p.id] || ctx.p : ctx?.p;
  const b = p?.blocks?.find((x) => x.id === ctx?.b?.id) || ctx?.b;
  const v = b?.views?.find((x) => x.id === ctx?.v?.id) || ctx?.v || b?.views?.[0];
  if (!db || !v || S.doc?.dbs?.[db.id] !== db) return ctx;
  const active = b && S.context?.(b.id);
  const effective = active && active.v.id === v.id ? filteredView(active) : v;
  const search = (b && S.query[b.id]) ?? ctx.search ?? "";
  return { ...ctx, db, p, b, v, cols: visibleCols(db, v), rows: query(S.doc, db, effective, search, { lang: pref.lang }) };
}
function contextFor(b) {
  if (!S.doc || !b.db) return null;
  const db = S.doc.dbs[b.db], v = b.views?.[0];
  return db && v ? { db, v, b, cols: visibleCols(db, v), rows: query(S.doc, db, v) } : null;
}
function resolveContext(b) {
  const live = S.context?.(b.id);
  return live || contextFor(b);
}
function listCounter() {
  const nums = [];
  let previous;
  return (b) => {
    if (previous && !sameBlockSlot(previous, b)) nums.length = 0;
    previous = b;
    const depth = b.depth || 0;
    nums.length = depth + 1;
    nums[depth] = b.type === "number" ? (nums[depth] || 0) + 1 : 0;
    return nums[depth];
  };
}
function toMarkdown(p, options = {}) {
  const out = ["# " + title(p)];
  if (!options.archive) out.push("");
  const doc = options.doc || S.doc;
  if (p.db && doc && !options.relativePage) {
    const record = { ...p, db: p.db };
    for (const c of doc.dbs[p.db]?.columns.slice(1) || []) out.push("- **" + c.name + "** " + display(doc, record, c));
  }
  const count = listCounter();
  let previousText = false, previousTable = false;
  for (const b of p.blocks) {
    const txt = md(b.html || "", options), pad = "  ".repeat(b.depth || 0), itemNum = count(b);
    let raw = txt;
    switch (b.type) {
      case "h1":
      case "h2":
      case "h3":
        raw = "#".repeat(+b.type.slice(1)) + " " + txt;
        break;
      case "todo":
        raw = "- [" + (b.checked ? "x" : " ") + "] " + txt;
        break;
      case "bullet":
        raw = "- " + txt;
        break;
      case "number":
        raw = itemNum + ". " + txt;
        break;
      case "quote":
        raw = "> " + txt;
        break;
      case "callout":
        raw = "> " + (b.emoji ? b.emoji + " " : "") + txt;
        break;
      case "divider":
        raw = "---";
        break;
      case "code": {
        const content = b.html === "<br>" ? "\n" : plain(b.html), language = String(b.language || "");
        let marker = language.includes("`") ? "~~~" : "```";
        for (const line2 of content.split("\n")) {
          const nested = markdownFence(line2, marker);
          if (nested) marker = nested + marker[0];
        }
        raw = marker + language + "\n" + content + "\n" + marker;
        break;
      }
      case "page":
      case "link": {
        const dest = doc && b.page ? doc.pages[b.page] : void 0;
        const href = dest && doc && !trashed(doc, dest) ? options.relativePage ? options.relativePage(dest) : pageURL(dest) : "";
        raw = href ? "[" + title(dest) + "](" + href + ")" : "";
        break;
      }
      case "widget": {
        const name = b.caption || (b.kind === "clock" ? L("\u65F6\u949F", "Clock") : b.kind === "calendar" ? L("\u6708\u5386", "Calendar") : L("\u5D4C\u5165\u7F51\u9875", "Web embed"));
        const url = b.kind === "embed" ? widgetURL(b.url) : "";
        raw = url ? "[" + name + "](" + url + ")" : "[" + name + "]";
        break;
      }
      case "bookmark": {
        const url = safeURL(b.url);
        raw = url ? "[" + (b.name || url) + "](" + url + ")" : b.name || "";
        break;
      }
      case "image":
      case "video":
      case "audio":
      case "file": {
        const m = b.media;
        if (m) {
          const href = options.media ? options.media(m) : m.url ? safeURL(m.url) : m.asset ? S.store?.private ? location.origin + pathPrefix() + "/api/assets/" + m.asset : "attachment:" + m.asset : "";
          if (href) raw = (b.type === "image" ? "!" : "") + "[" + (b.caption || m.name || b.type) + "](" + href + ")";
        }
        break;
      }
      case "database": {
        const db = doc && b.db ? doc.dbs[b.db] : void 0;
        if (!db || db.trash || !doc || trashed(doc, doc.pages[db.page])) break;
        if (options.database) {
          const href = options.database(db);
          raw = href ? "[" + (db.title || "Database") + "](" + href + ")" : "";
        } else {
          const ctx = resolveContext(b);
          if (ctx) raw = "## " + ctx.db.title + "\n\n" + mdTable(matrix(ctx, doc));
        }
        break;
      }
      case "table":
        raw = mdTable((b.cells || []).map((r) => r.map((v) => md(v, options))));
        break;
      case "toggle":
        raw = "- " + txt;
        break;
    }
    if (b.type === "quote" || b.type === "callout") {
      raw = raw.replaceAll("\n", "  \n" + pad + "> ");
      if (b.type === "callout") raw = "> [!NOTE]\n" + pad + raw;
    } else if (["bullet", "number", "todo", "toggle"].includes(b.type)) {
      const indent = b.type === "number" ? " ".repeat(String(itemNum).length + 2) : "  ";
      raw = raw.replaceAll("\n", "  \n" + pad + indent);
    } else if (b.type === "code") {
      if (pad) raw = raw.replace(/\n(?=[^\n])/g, "\n" + pad);
    } else if ((options.archive || b.type === "text") && b.type !== "table") {
      raw = raw.replaceAll("\n", "\n" + pad);
    }
    const paragraph = b.type === "text" && !!raw.trim();
    if (!options.archive && (previousText && paragraph || previousTable && b.type === "table")) out.push("");
    out.push(pad + raw);
    previousText = paragraph;
    previousTable = b.type === "table";
  }
  return out.join(options.archive ? "\n\n" : "\n");
}
function collectSubpages(root, seen = /* @__PURE__ */ new Set()) {
  const out = [];
  const doc = S.doc;
  if (!doc) return out;
  seen.add(root.id);
  const children = /* @__PURE__ */ new Map();
  for (const row of Object.values(doc.pages)) {
    if (!row?.parent || row.db || row.template || row.trash) continue;
    let group = children.get(row.parent);
    if (!group) children.set(row.parent, group = []);
    group.push(row);
  }
  const stack = [...children.get(root.id) || []].reverse();
  while (stack.length) {
    const child = stack.pop();
    if (seen.has(child.id) || trashed(doc, child)) continue;
    seen.add(child.id);
    out.push(child);
    const items = children.get(child.id);
    if (items) for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
  }
  return out;
}
function escHTML(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function htmlTable(rows) {
  if (!rows.length) return "";
  const head = "<thead><tr>" + rows[0].map((v) => "<th>" + escHTML(v) + "</th>").join("") + "</tr></thead>";
  const body = "<tbody>" + rows.slice(1).map((r) => "<tr>" + r.map((v) => "<td>" + escHTML(v) + "</td>").join("") + "</tr>").join("") + "</tbody>";
  return "<table>" + head + body + "</table>";
}
function htmlSimpleTable(b) {
  const rows = b.cells || [];
  if (!rows.length || !rows[0]?.length) return "";
  let spans = /* @__PURE__ */ new Map();
  if (b.merges?.length) {
    try {
      spans = spanIndex({ cells: rows, merges: b.merges });
    } catch {
    }
  }
  const hasHeader = !!b.header;
  const hasFirst = !!b.first;
  const headerSpansDown = spans.size && b.merges?.some((s) => s.top === 0 && s.bottom > 0);
  const cellMarkup = (y, x, raw) => {
    const key = cellKey(y, x), region = spans.get(key);
    if (region && (region.top !== y || region.left !== x)) return "";
    const tag = hasHeader && y === 0 || hasFirst && x === 0 ? "th" : "td";
    const attrs = [];
    if (region) {
      const rs = region.bottom - y + 1, cs = region.right - x + 1;
      if (rs > 1) attrs.push('rowspan="' + rs + '"');
      if (cs > 1) attrs.push('colspan="' + cs + '"');
    }
    const tint = b.cellColors?.[key];
    const cls = [];
    if (tint?.fg && colors.includes(tint.fg)) cls.push("t-fg-" + tint.fg);
    if (tint?.bg && colors.includes(tint.bg)) cls.push("t-bg-" + tint.bg);
    if (cls.length) attrs.push('class="' + cls.join(" ") + '"');
    const attrStr = attrs.length ? " " + attrs.join(" ") : "";
    return "<" + tag + attrStr + ">" + cleanHTML(raw || "") + "</" + tag + ">";
  };
  const renderRow = (r, y) => "<tr>" + r.map((v, x) => cellMarkup(y, x, v)).join("") + "</tr>";
  if (hasHeader && !headerSpansDown) {
    return "<table><thead>" + renderRow(rows[0], 0) + "</thead><tbody>" + rows.slice(1).map((r, i) => renderRow(r, i + 1)).join("") + "</tbody></table>";
  }
  return "<table><tbody>" + rows.map((r, y) => renderRow(r, y)).join("") + "</tbody></table>";
}
function mediaHref(m) {
  if (!m) return "";
  if (m.url) return safeURL(m.url);
  if (m.asset && isAssetKey(m.asset) && S.store?.private) return location.origin + pathPrefix() + "/api/assets/" + m.asset;
  return "";
}
function pageHTMLSection(p, headingTag = "h1", subIds = /* @__PURE__ */ new Set()) {
  const doc = S.doc;
  const parts = ["<" + headingTag + ">" + (p.icon ? escHTML(p.icon) + " " : "") + escHTML(title(p)) + "</" + headingTag + ">"];
  if (p.db && doc?.dbs[p.db]) {
    const props = (doc.dbs[p.db].columns || []).slice(1).map((c) => "<li><strong>" + escHTML(c.name) + "</strong>: " + escHTML(display(doc, p, c)) + "</li>").join("");
    if (props) parts.push('<ul class="props">' + props + "</ul>");
  }
  const renderBlocks = (blocks) => {
    const out = [];
    const count = listCounter();
    const toggles = [];
    for (const b of blocks) {
      const depth = b.depth || 0, itemNum = count(b);
      while (toggles.length && toggles[toggles.length - 1] >= depth) {
        out.push("</details>");
        toggles.pop();
      }
      const at = out.length;
      const html = cleanHTML(b.html || "");
      const indent = depth ? ' style="margin-left:' + depth * 20 + 'px"' : "";
      switch (b.type) {
        case "h1":
        case "h2":
        case "h3":
          out.push("<" + b.type + indent + ">" + html + "</" + b.type + ">");
          break;
        case "todo":
          out.push('<div class="todo"' + indent + '><input type="checkbox" disabled' + (b.checked ? " checked" : "") + "> <span>" + html + "</span></div>");
          break;
        case "bullet":
          out.push('<div class="bullet"' + indent + ">\u2022 " + html + "</div>");
          break;
        case "number":
          out.push('<div class="bullet"' + indent + ">" + itemNum + ". " + html + "</div>");
          break;
        case "toggle":
          out.push('<details class="toggle"' + (b.closed ? "" : " open") + indent + "><summary>" + html + "</summary>");
          toggles.push(depth);
          break;
        case "quote":
          out.push("<blockquote" + indent + ">" + html + "</blockquote>");
          break;
        case "callout":
          out.push('<div class="callout"' + indent + ">" + (b.emoji ? "<span>" + escHTML(b.emoji) + "</span> " : "") + html + "</div>");
          break;
        case "divider":
          out.push("<hr>");
          break;
        case "code":
          out.push("<pre" + indent + "><code>" + escHTML(b.html === "<br>" ? "\n" : plain(b.html)) + "</code></pre>");
          break;
        case "table":
          out.push(htmlSimpleTable(b));
          break;
        case "page":
        case "link": {
          const dest = doc && b.page ? doc.pages[b.page] : void 0;
          if (dest && doc && !trashed(doc, dest)) {
            const href = subIds.has(dest.id) ? "#sub-" + dest.id : pageURL(dest);
            const label2 = (dest.icon ? escHTML(dest.icon) + " " : "\u{1F4C4} ") + escHTML(title(dest));
            out.push('<p class="page-ref"' + indent + '><a href="' + escHTML(href) + '">' + label2 + "</a></p>");
          }
          break;
        }
        case "database": {
          const db = doc && b.db ? doc.dbs[b.db] : void 0;
          if (!db || db.trash || !doc || trashed(doc, doc.pages[db.page])) break;
          const ctx = resolveContext(b);
          if (ctx) out.push("<h3>" + escHTML(ctx.db.title || L("\u6570\u636E\u5E93", "Database")) + "</h3>" + htmlTable(matrix(ctx, doc)));
          break;
        }
        case "widget": {
          const name = escHTML(b.caption || (b.kind === "clock" ? L("\u65F6\u949F", "Clock") : b.kind === "calendar" ? L("\u6708\u5386", "Calendar") : L("\u5D4C\u5165\u7F51\u9875", "Web embed")));
          const url = b.kind === "embed" ? widgetURL(b.url) : "";
          out.push("<p" + indent + ">" + (url ? '<a href="' + escHTML(url) + '">' + name + "</a>" : name) + "</p>");
          break;
        }
        case "bookmark":
          out.push("<p" + indent + '><a href="' + escHTML(safeURL(b.url) || "#") + '">' + escHTML(b.name || b.url) + "</a></p>");
          break;
        case "image": {
          const src = mediaHref(b.media);
          if (src) {
            const cap = b.caption ? "<figcaption>" + escHTML(b.caption) + "</figcaption>" : "";
            out.push("<figure" + indent + '><img src="' + escHTML(src) + '" alt="' + escHTML(b.caption || b.media?.name || "") + '">' + cap + "</figure>");
          }
          break;
        }
        case "video":
        case "audio":
        case "file": {
          const src = mediaHref(b.media);
          const name = b.caption || b.media?.name || b.type;
          if (src) out.push('<p class="attachment"' + indent + '>\u{1F4CE} <a href="' + escHTML(src) + '">' + escHTML(name) + "</a></p>");
          else if (name) out.push('<p class="attachment"' + indent + ">\u{1F4CE} " + escHTML(name) + "</p>");
          break;
        }
        default:
          if (html) out.push("<p" + indent + ">" + html + "</p>");
          break;
      }
      if (b.color && colors.includes(b.color) && out.length > at) {
        const cls = "color-" + b.color + " " + (b.bg ? "bg-mark" : "fg-mark");
        out[at] = out[at].replace(/^<([\w]+)( class=")?/, (_, tag, attr) => "<" + tag + ' class="' + cls + (attr ? " " : '"'));
      }
    }
    for (const _ of toggles) out.push("</details>");
    return out.join("\n");
  };
  const renderLanes = (blocks, depth) => {
    const out = [];
    let run = [];
    function flush2() {
      if (run.length) out.push(renderBlocks(run));
      run = [];
    }
    partition(blocks, depth, (b) => run.push(b), (g) => {
      flush2();
      const cols = g.lanes.map((lane) => '<div class="col">' + renderLanes(lane, depth + 1) + "</div>").join("");
      out.push('<div class="columns columns-' + g.lanes.length + '" style="grid-template-columns:' + tracks(g.weights) + '">' + cols + "</div>");
    });
    flush2();
    return out.join("\n");
  };
  parts.push(renderLanes(p.blocks || [], 0));
  return parts.join("\n");
}
const exportFonts = {
  default: "inherit",
  serif: 'Georgia,"Songti SC",SimSun,"Noto Serif CJK SC",serif',
  mono: '"SFMono-Regular",Consolas,"Liberation Mono",monospace',
  kai: '"Kaiti SC",KaiTi,STKaiti,"LXGW WenKai",serif',
  fangsong: 'STFangsong,FangSong,"Zhuque Fangsong",serif',
  rounded: '"Yuanti SC",YouYuan,"Resource Han Rounded SC",sans-serif',
  hand: '"Hannotate SC","Xiaolai SC",KaiTi,serif',
  xingkai: '"Xingkai SC",STXingkai,"Zhi Mang Xing",KaiTi,serif',
  weibei: '"Weibei SC",STWeibei,"Ma Shan Zheng",KaiTi,serif'
};
function toHTML(p, includeSubpages = false) {
  const subs = includeSubpages ? collectSubpages(p) : [];
  const subIds = new Set(subs.map((x) => x.id));
  const fonts = new Set([p, ...subs].map((page) => pageFont(page.font)));
  const fontCSS = [...fonts].map((id) => ".font-" + id + "{font-family:" + exportFonts[id] + "}").join("");
  const sections = [
    '<article class="font-' + pageFont(p.font) + '">' + pageHTMLSection(p, "h1", subIds) + "</article>",
    ...subs.map((sub) => '<section id="sub-' + escHTML(sub.id) + '" class="subpage font-' + pageFont(sub.font) + '">' + pageHTMLSection(sub, "h2", subIds) + "</section>")
  ];
  const palette = [
    ["gray", "#787774", "#aaa8a4"],
    ["brown", "#9f6b53", "#ca9275"],
    ["orange", "#d9730d", "#ef914d"],
    ["yellow", "#bf8c12", "#dcae51"],
    ["green", "#328566", "#72bd96"],
    ["blue", "#2376b7", "#6eaded"],
    ["purple", "#8659b2", "#b788e3"],
    ["pink", "#b8407a", "#df83ad"],
    ["red", "#ca453d", "#f3726a"]
  ];
  const cellCSS = palette.map(([name, light, dark]) => ".t-fg-" + name + ",.color-" + name + ".fg-mark{color:" + light + "}.t-bg-" + name + ",.color-" + name + ".bg-mark{background:" + light + "24}@media(prefers-color-scheme:dark){.t-fg-" + name + ",.color-" + name + ".fg-mark{color:" + dark + "}.t-bg-" + name + ",.color-" + name + ".bg-mark{background:" + dark + "32}}").join("");
  const css = ':root{color-scheme:light dark}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:820px;margin:40px auto;padding:0 24px;line-height:1.7;color:#1f2328;background:#fff}h1,h2,h3{line-height:1.3}blockquote{border-left:3px solid #888;margin:12px 0;padding:6px 14px;background:#f6f8fa}.callout{padding:12px 14px;border-radius:8px;background:#f6f8fa;margin:12px 0}pre{padding:12px 14px;border-radius:8px;overflow:auto;background:#f6f8fa}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #d0d7de;padding:7px 10px;text-align:left}th{background:#f6f8fa;font-weight:600}img{max-width:100%;border-radius:8px}figcaption{font-size:13px;color:#666;margin-top:4px}.subpage{margin-top:40px;padding-top:24px;border-top:1px solid #d0d7de}.todo{display:flex;gap:8px;align-items:center;margin:4px 0}.toggle{margin:6px 0}.page-ref a,.attachment a{color:#2f81f7;text-decoration:none}.page-ref a:hover,.attachment a:hover{text-decoration:underline}.columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin:12px 0}.columns-3{grid-template-columns:repeat(3,minmax(0,1fr))}@media(max-width:680px){.columns,.columns-3{grid-template-columns:1fr!important}}span[data-bl-equation="1"]{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 5px;border-radius:4px;background:rgba(128,128,128,.12)}@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#191919}blockquote,.callout,pre{background:#242424}th,td{border-color:#333}th{background:#222}}';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escHTML(title(p)) + "</title><style>" + css + cellCSS + fontCSS + "</style></head><body>" + sections.join("\n") + "</body></html>";
}
function toMarkdownBundle(p, includeSubpages = false) {
  if (!includeSubpages) return toMarkdown(p);
  const subs = collectSubpages(p);
  if (!subs.length) return toMarkdown(p);
  return [toMarkdown(p), ...subs.map((sub) => "---\n\n" + toMarkdown(sub))].join("\n\n");
}
function exportCSV(ctx) {
  if (!activeDatabase(S.doc, ctx.db.id)) return toast(L("\u6570\u636E\u6E90\u5DF2\u79FB\u9664\uFF0C\u65E0\u6CD5\u5BFC\u51FA", "Data source is unavailable"));
  const live = liveContext(ctx);
  saveText((live.db.title || "Database") + " - " + live.v.name + ".csv", "\uFEFF" + formatSafeCSV(matrix(live), ","), "text/csv");
}
function exportMenu(p) {
  const current = sessionOwner(), doc = S.doc, access = S.team?.access;
  const valid = () => current() && S.doc === doc && S.team?.access === access && doc?.pages[p.id] === p && hasPageAccess(p);
  if (!valid()) return;
  if (S.team?.bodyPending?.(p.id)) {
    void S.team.waitForPages?.([p.id])?.then((ok) => {
      if (ok && valid() && !S.team?.bodyPending?.(p.id)) exportMenu(p);
      else if (current()) toast(L("\u9875\u9762\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00", "Page changed. Open it again."));
    }).catch(reportTransferError);
    return;
  }
  const dbs = p.blocks.filter((b) => b.type === "database" && Boolean(activeDatabase(doc, b.db)));
  const subs = collectSubpages(p);
  let fmt = "md";
  let includeSubs = false;
  const options = [
    ["md", L("Markdown (.md)", "Markdown (.md)"), { icon: "page" }],
    ["html", L("HTML \u7F51\u9875 (.html)", "HTML (.html)"), { icon: "globe" }],
    ...dbs.map((b) => ["csv:" + b.id, "CSV \xB7 " + (doc?.dbs[b.db]?.title || title(p)) + " (.csv)", { icon: "table" }]),
    ["zip", L("\u5DE5\u4F5C\u533A Markdown\u3001CSV \u548C\u9644\u4EF6 (.zip)", "Workspace Markdown, CSV & media (.zip)"), { icon: "archive" }],
    ["ink", L("\u5B8C\u6574\u5DE5\u4F5C\u533A\u5907\u4EFD (.ink)", "Workspace backup (.ink)"), { icon: "download" }]
  ];
  const descEl = note("");
  const subWrap = div("export-opt-row");
  const refreshUI = () => {
    const tips = {
      md: L("\u5305\u542B\u9875\u9762\u6B63\u6587\u3001\u5F85\u529E\u548C\u5185\u8054\u8868\u683C\uFF0C\u9002\u5408\u5728\u5176\u4ED6 Markdown \u5DE5\u5177\u6216 AI \u4E2D\u6253\u5F00\u3002", "Includes page text, to-dos and inline tables. Great for Markdown tools or AI."),
      html: L("\u751F\u6210\u5E26\u6392\u7248\u7684\u72EC\u7ACB HTML \u7F51\u9875\u6587\u4EF6\uFF0C\u53EF\u5728\u6D4F\u89C8\u5668\u76F4\u63A5\u9605\u8BFB\u6216\u6253\u5370\u4E3A PDF\u3002", "Generates a styled standalone HTML page ready for viewing or printing to PDF."),
      zip: L("\u5BFC\u51FA\u6574\u4E2A\u5DE5\u4F5C\u533A\u7684\u9875\u9762\u3001\u6570\u636E\u5E93\u548C\u4E0A\u4F20\u9644\u4EF6\uFF0C\u4E0D\u542B\u56DE\u6536\u7AD9\u4E0E\u5386\u53F2\u8BB0\u5F55\u3002", "Exports active workspace pages, databases and media without trash or history."),
      ink: L("\u5305\u542B\u5168\u90E8\u9875\u9762\u3001\u6570\u636E\u6E90\u3001\u89C6\u56FE\u914D\u7F6E\u548C\u4E0A\u4F20\u9644\u4EF6\uFF0C\u53EF\u7528\u4E8E\u5B8C\u6574\u6062\u590D\u5DE5\u4F5C\u533A\u3002", "Full workspace archive including all pages, databases, views and attachments.")
    };
    const tipText = fmt === "md" || fmt === "html" || fmt === "zip" || fmt === "ink" ? tips[fmt] : "";
    descEl.textContent = fmt.startsWith("csv:") ? L("\u6309\u5F53\u524D\u89C6\u56FE\u5BFC\u51FA\u6570\u636E\u5E93\u8868\u683C\u4E3A UTF-8 CSV\uFF0C\u53EF\u76F4\u63A5\u7528 Excel \u6216 Numbers \u6253\u5F00\u3002", "Exports the database table as UTF-8 CSV for Excel or Numbers.") : tipText;
    const supportsSubs = fmt === "md" || fmt === "html";
    subWrap.hidden = !supportsSubs;
    if (supportsSubs) {
      const subToggle = toggle(
        L("\u5305\u542B\u5B50\u9875\u9762", "Include subpages") + (subs.length ? L("\uFF08\u5171 " + subs.length + " \u9875\uFF09", " (" + subs.length + ")") : L("\uFF08\u5F53\u524D\u65E0\u5B50\u9875\u9762\uFF09", " (none)")),
        subs.length ? includeSubs : false,
        (v) => {
          if (subs.length) includeSubs = v;
        }
      );
      if (!subs.length) {
        subToggle.disabled = true;
        subToggle.classList.add("unavailable");
      }
      subWrap.replaceChildren(subToggle);
    }
  };
  const picker = select(options, fmt, (v) => {
    fmt = v;
    refreshUI();
  }, "input", { label: L("\u5BFC\u51FA\u683C\u5F0F", "Export format") });
  refreshUI();
  const runExport = async () => {
    const whole = fmt === "ink" || fmt === "zip";
    const ids = !whole && includeSubs && (fmt === "md" || fmt === "html") ? [p.id, ...subs.map((page) => page.id)] : [p.id];
    const ready = whole ? S.team?.waitForPages?.() : ids.some((id) => S.team?.bodyPending?.(id)) ? S.team?.waitForPages?.(ids) : void 0;
    const rev = S.rev, edit = S.editSerial;
    if (ready) {
      submit.disabled = true;
      picker.disabled = true;
      descEl.textContent = L("\u6B63\u5728\u8BFB\u53D6\u5BFC\u51FA\u6240\u9700\u7684\u9875\u9762\u2026", "Loading the pages to export\u2026");
      const ok = await ready;
      if (!submit.isConnected) return;
      if (!ok || rev !== S.rev || edit !== S.editSerial || ids.some((id) => S.team?.bodyPending?.(id)) || whole && S.team?.waitForPages?.()) {
        closeModal();
        return toast(L("\u5185\u5BB9\u5DF2\u53D8\u5316\u6216\u52A0\u8F7D\u4E2D\u65AD\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u51FA", "Content changed or could not load. Export again."));
      }
    }
    if (!valid()) return closeModal();
    closeModal();
    if (fmt === "md") {
      saveText(title(p) + ".md", toMarkdownBundle(p, includeSubs), "text/markdown");
      toast(L("\u5DF2\u5BFC\u51FA Markdown", "Exported Markdown"));
    } else if (fmt === "html") {
      saveText(title(p) + ".html", toHTML(p, includeSubs), "text/html");
      toast(L("\u5DF2\u5BFC\u51FA HTML", "Exported HTML"));
    } else if (fmt.startsWith("csv:")) {
      const bid = fmt.slice(4);
      const b = dbs.find((x) => x.id === bid);
      const ctx = b ? resolveContext(b) : null;
      if (ctx) exportCSV(ctx);
    } else if (fmt === "zip") {
      void exportReadable();
    } else if (fmt === "ink") {
      void exportAll().catch(reportTransferError);
    }
  };
  const submit = btn("download", L("\u5BFC\u51FA", "Export"), () => void runExport().catch(reportTransferError), "btn primary");
  modal([
    modalHead(L("\u5BFC\u51FA", "Export") + " \xB7 " + title(p)),
    div("modal-body stack export-form", field(L("\u5BFC\u51FA\u683C\u5F0F", "Export format"), picker), subWrap, descEl),
    div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), submit)
  ], { width: 480 });
}
function requireImportReady() {
  if (S.team?.waitForPages?.()) throw new TransferError("conflict", L("\u9875\u9762\u8FD8\u5728\u52A0\u8F7D\uFF0C\u7A0D\u540E\u518D\u5BFC\u5165", "Wait for pages to finish loading before importing."));
}
async function importBackup(file) {
  try {
    let check = function(transferring = false) {
      current();
      if (hasFiles && team && !team.info.upload) throw Error("\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
      if (!team && (original !== S.doc || rev !== S.rev || serial !== S.editSerial)) throw changed();
      if (S.status !== "saved" || S.disconnected || (S.uploads || 0) > (transferring ? 1 : 0))
        throw Error(L("\u8BF7\u7B49\u5F85\u5F53\u524D\u4FEE\u6539\u548C\u9644\u4EF6\u4FDD\u5B58\u5B8C\u6BD5\u3002", "Wait for pending changes and uploads to finish."));
    };
    const store = S.store, team = S.team, actor = team?.info.user.id, workspaceId = team?.info.workspace?.id;
    if (!store) throw Error(L("\u5DE5\u4F5C\u533A\u5C1A\u672A\u5C31\u7EEA\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", "Workspace store is not ready."));
    const changed = () => Error(L("\u5DE5\u4F5C\u533A\u6216\u5185\u5BB9\u5DF2\u66F4\u6539\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5907\u4EFD\u3002", "The workspace or its contents changed. Select the backup again."));
    const current = () => {
      if (S.store !== store || S.team !== team || team?.ended || team?.paused || actor !== team?.info.user.id || workspaceId !== team?.info.workspace?.id) throw changed();
      requireImportReady();
      if (team && (team.public || !team.info.canCreate)) throw Error("\u9700\u8981\u6210\u5458\u6743\u9650\u624D\u80FD\u5BFC\u5165\u5DE5\u4F5C\u533A");
    };
    current();
    const validFile = validateImportFile(file, "ink");
    await flush();
    current();
    const original = S.doc, rev = S.rev, serial = S.editSerial;
    let hasFiles = false;
    check();
    const plan = validateBackupPlan(await store.prepareBackup(validFile, void 0, L));
    hasFiles = !!plan.files.length;
    check();
    if ($("#dialog .modal")) return;
    const sanitized = sanitizeImportedDoc(plan.doc, { mode: "backup", inPlace: true, availableAssets: new Set(plan.files.map((e) => e.key)) });
    plan.doc = sanitized.doc;
    if (plan.files.length && (sanitized.stats.missingAttachments || sanitized.stats.invalidCovers || sanitized.stats.invalidFileEntries)) {
      const live = collectAssetKeys(plan.doc);
      plan.files = plan.files.filter((e) => live.has(e.key));
      plan.mediaBytes = plan.files.reduce((n, e) => n + e.file.size, 0);
      hasFiles = !!plan.files.length;
    }
    const copy = team?.prepareImportCopy(plan.doc);
    if (copy) plan.doc = copy.doc;
    const docs = Object.values(plan.doc.pages);
    const records = docs.filter((p) => p.db).length, count = docs.length - records, tables = Object.keys(plan.doc.dbs).length;
    const amount = sizeText(plan.mediaBytes);
    const summary = L(
      count + " \u4E2A\u9875\u9762\u3001" + tables + " \u4E2A\u6570\u636E\u5E93\u3001" + records + " \u6761\u8BB0\u5F55\u3001" + plan.files.length + " \u4E2A\u9644\u4EF6\uFF08" + amount + "\uFF09",
      count + " pages, " + tables + " databases, " + records + " records, " + plan.files.length + " attachments (" + amount + ")"
    );
    const heading = team ? "\u5C06\u5907\u4EFD\u5BFC\u5165\u4E2A\u4EBA\u7A7A\u95F4\uFF1F" : L("\u7528\u5907\u4EFD\u66FF\u6362\u6B64\u5DE5\u4F5C\u533A\uFF1F", "Replace this workspace?");
    const restore = async () => {
      check();
      const write = async (signal, update) => {
        const guard = () => check(true);
        const checkRev = async () => {
          const cur = await store.revision(signal);
          if (typeof cur !== "number" || !Number.isSafeInteger(cur)) throw new TransferError("invalid-response", L("\u5DE5\u4F5C\u533A\u7248\u672C\u53F7\u54CD\u5E94\u65E0\u6548", "Invalid revision response"));
          if (cur !== rev) throw changed();
        };
        guard();
        if (!team) await checkRev();
        const savedDoc = await store.saveBackup(plan, update, signal, guard);
        if (!isRecord(savedDoc)) throw new TransferError("invalid-response", L("\u4FDD\u5B58\u5907\u4EFD\u8FD4\u56DE\u6570\u636E\u65E0\u6548", "Invalid backup save response"));
        const restored2 = validateDoc(savedDoc);
        if (plan.files.length) {
          for (const k of collectAssetKeys(savedDoc)) if (!isAssetKey(k)) throw new TransferError("invalid-response", L("\u9644\u4EF6\u4E0A\u4F20\u540E\u8FD4\u56DE\u4E86\u65E0\u6548\u7684\u9644\u4EF6 ID", "Invalid attachment ID after upload"));
        }
        if (!team && plan.files.length) await checkRev();
        stopAborted(signal);
        return restored2;
      };
      const doc = await transferTask(L("\u6B63\u5728\u5BFC\u5165\u5907\u4EFD", "Importing backup"), write);
      check();
      if (copy) return copy.save();
      replaceWorkspace(doc, L("\u5BFC\u5165\u5907\u4EFD", "Imported backup"));
      const restored = S.doc;
      await flush();
      if (!restored || S.store !== store || restored === original || S.doc !== restored || S.status !== "saved" || S.rev <= rev)
        throw Error(L("\u672A\u786E\u8BA4\u5907\u4EFD\u5DF2\u4FDD\u5B58\uFF0C\u8BF7\u68C0\u67E5\u540C\u6B65\u72B6\u6001\u3002", "Could not confirm the restore. Check the save status."));
      const target = (doc.home ? restored.pages[doc.home] : void 0) || pages(restored, false)[0];
      if (target) S.navigate(target);
      if (sanitized.warnings.length) toast(L("\u5907\u4EFD\u5DF2\u5BFC\u5165\uFF08\u5DF2\u81EA\u52A8\u6E05\u7406 " + sanitized.warnings.length + " \u9879\u5F02\u5E38\u5F15\u7528\uFF09", "Backup imported with " + sanitized.warnings.length + " warnings."));
    };
    const submit = btn(null, team ? "\u5BFC\u5165\u526F\u672C" : L("\u66FF\u6362", "Replace"), () => {
      if ($("#dialog .modal") !== dialog || submit.disabled) return;
      submit.disabled = true;
      closeModal();
      void restore().catch(reportTransferError);
    }, team ? "btn primary" : "btn danger-fill");
    const dialog = modal([
      modalHead(heading),
      div(
        "modal-body stack",
        div("import-origin", validFile.name),
        div("", summary),
        ...warningNotes(sanitized.warnings),
        note(team ? "\u539F\u6709\u7B14\u8BB0\u4FDD\u6301\u4E0D\u53D8\u3002\u4EBA\u5458\u548C\u5171\u4EAB\u6743\u9650\u9700\u5728\u5BFC\u5165\u540E\u91CD\u65B0\u6307\u5B9A\u3002" : L("\u5F53\u524D\u5185\u5BB9\u4F1A\u4FDD\u7559\u5728\u5DE5\u4F5C\u533A\u5386\u53F2\u7248\u672C\u4E2D\u3002\u4E5F\u53EF\u4EE5\u5148\u4E0B\u8F7D\u4E00\u4EFD\u5907\u4EFD\u3002", "The current workspace is kept in version history. You may also download it first.")),
        plan.files.length ? note(L("\u786E\u8BA4\u540E\u5F00\u59CB\u5199\u5165\u9644\u4EF6\u3002\u4E2D\u9014\u53D6\u6D88\u4F1A\u4FDD\u7559\u5DF2\u5199\u5165\u7684\u9644\u4EF6\u3002", "Files are written after confirmation. Cancelling keeps files already saved.")) : null,
        !team ? btn("download", L("\u4E0B\u8F7D\u5F53\u524D\u5907\u4EFD", "Download current backup"), () => exportAll().catch(reportTransferError), "btn border") : null
      ),
      div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), submit)
    ], { width: 430, title: heading, focus: false });
  } catch (e) {
    reportTransferError(e);
  }
}
function locations(report, expand = true) {
  if (!report.count) return;
  const heading = L("\u9700\u6838\u5BF9 " + report.count + " \u9879\u8F6C\u6362", report.count + " conversions to review");
  return h(
    "details",
    { class: "import-issues", open: expand },
    h("summary", "", heading),
    report.issues.map((item2) => {
      const place = [item2.path, L("\u7B2C " + item2.line + " \u884C", "Line " + item2.line), item2.column ? L("\u7B2C " + item2.column + " \u5217", "Column " + item2.column) : ""];
      return div(
        "import-issue",
        h("strong", "", place.filter(Boolean).join(" \xB7 ")),
        span("", L(...issueLabels[item2.kind])),
        item2.sample ? h("code", "", item2.sample) : null
      );
    }),
    report.count > report.issues.length ? note(L("\u4EC5\u5217\u51FA\u524D " + report.issues.length + " \u9879\u3002", "Showing the first " + report.issues.length + " entries.")) : null
  );
}
function sourceList(paths, targets) {
  return h(
    "details",
    "import-sources",
    h("summary", "", L("\u6765\u6E90\u6587\u4EF6", "Source files") + " \xB7 " + paths.length),
    paths.slice(0, 120).map((name, i) => div("import-source", span("", name), span("", targets[i] || ""))),
    paths.length > 120 ? note(L("\u4EC5\u5217\u51FA\u524D 120 \u4E2A\u6587\u4EF6\u3002", "Showing the first 120 files.")) : null
  );
}
function parseCSV(text, file, origin) {
  if (typeof text !== "string") throw new TransferError("corrupt-source", L("CSV \u5185\u5BB9\u5FC5\u987B\u662F\u6587\u672C", "CSV content must be text"));
  if (text.includes("\0")) throw new TransferError("corrupt-source", L("CSV \u6587\u4EF6\u5305\u542B\u4E8C\u8FDB\u5236\u63A7\u5236\u5B57\u7B26\uFF0C\u65E0\u6CD5\u5BFC\u5165", "CSV contains binary null bytes"));
  return parseCSVTable(text, file?.name || "", L("\u5217 ", "Column "), L("\u8868\u683C\u4E3A\u7A7A", "Empty table"), false, origin);
}
function canMergeCSV({ p, b, db }) {
  const { team, doc } = S, source = doc?.pages[db.page], host = doc?.pages[p.id];
  const block2 = host?.blocks.find((item2) => item2.id === b.id);
  if (!doc || !source || !host || doc.dbs[db.id] !== db || db.trash || trashed(doc, source) || trashed(doc, host) || block2?.type !== "database" || block2.db !== db.id || !!block2.linked !== !!b.linked || !block2.linked && source !== host) return false;
  if (!team) return !source.locked && !db.locked;
  if (team.ended || team.paused || team.public || team.role(host) < 1) return false;
  const role = team.info.dbRoles[db.id] ?? team.role(source);
  return !team.info.pageLocks?.[source.id] && (team.canEdit(source) || team.role(source) === 3) && role >= 3 && (!db.locked || role === 5);
}
function csvSchemaWritable(db) {
  return !db || !S.team || !db.locked && (S.team.info.dbRoles[db.id] ?? S.team.role(S.doc?.pages[db.page])) >= 4 && !S.team.info.schemaLocked[db.id];
}
function csvWritable(db, c) {
  return !!c && !readOnly.includes(c.type) && !["relation", "file"].includes(c.type) && !S.team?.info.readOnly[db.id]?.includes(c.id);
}
function csvTarget(ctx) {
  const { team, store, pageId, peekId, doc } = S, user = team?.info.user.id, workspace = team?.info.workspace?.id;
  const source = ctx && doc?.pages[ctx.db.page];
  const shape = ctx && JSON.stringify(ctx.db);
  const rows = ctx?.db.order.map((id) => {
    const p = doc?.pages[id];
    return { id, p, confirmed: S.base?.pages[id], updated: p?.updated, title: p?.title };
  });
  const access = team?.access;
  return () => {
    if (S.team !== team || S.store !== store || S.doc !== doc || team?.ended || team?.paused || team?.public || team?.info.user.id !== user || team?.info.workspace?.id !== workspace) return false;
    if (!ctx) return !team || team.info.canCreate && team.access === access;
    return S.pageId === pageId && S.peekId === peekId && source === doc?.pages[ctx.db.page] && canMergeCSV(ctx) && team?.access === access && shape === JSON.stringify(ctx.db) && !!rows?.every(({ id, p, confirmed, updated, title: title2 }) => p === doc?.pages[id] && confirmed === S.base?.pages[id] && updated === p?.updated && title2 === p?.title);
  };
}
async function csvDialog(file, text, ctx, current) {
  const stale = () => toast(L("\u5DE5\u4F5C\u533A\u3001\u76EE\u6807\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u5165\u3002", "The workspace, database or permissions changed. Reopen the import."));
  const initialDoc = S.doc;
  if (!current() || !initialDoc) return stale();
  const origin = { headers: [], heading: 1, lines: [], blanks: 0 };
  const { top, rows } = parseCSV(text, file, origin);
  const db = ctx?.db;
  const people = S.team?.info?.people || [];
  const directory = JSON.stringify(people);
  const allowNew = csvSchemaWritable(db);
  const shapes = new Map(db?.columns.map((c) => [c.id, c.type]) || []);
  const editableCols = db ? db.columns.filter((c) => csvWritable(db, c)) : [];
  const titleCol = editableCols.find((c) => c.type === "title");
  const hasExplicitTitleMatch = !!(titleCol && top.some((name) => name === titleCol.name));
  const claimed = /* @__PURE__ */ new Set();
  const fields = top.map((name, i) => {
    const matches = editableCols.filter((c) => c.name === name && !claimed.has(c.id));
    const known = matches.length === 1 ? matches[0] : void 0;
    let target = known?.id || "";
    if (matches.length > 1) target = "skip";
    if (!target && db?.columns.some((c) => c.name === name && !csvWritable(db, c))) target = "skip";
    if (!target && !i && db && titleCol && !hasExplicitTitleMatch && !claimed.has(titleCol.id)) target = titleCol.id;
    if (!target && !allowNew) target = "skip";
    if (target && target !== "skip") claimed.add(target);
    const targetCol = target ? editableCols.find((c) => c.id === target) : null;
    const type = targetCol?.type || (!db && !i ? "title" : inferCSVColumnType(initialDoc, rows.map((a) => a[i] ?? "")));
    return { name, type, target };
  });
  const typeMeta = types;
  const typesList = Object.keys(types).filter((t) => !readOnly.includes(t) && !["relation", "file", "title", ...people.length ? [] : ["person"]].includes(t));
  const check = () => {
    if (!current() || fields.some((f) => f.type === "person" || db?.columns.find((c) => c.id === f.target)?.type === "person") && directory !== JSON.stringify(S.team?.info.people || []) || db && fields.some((f) => {
      if (!f.target) return !allowNew || !csvSchemaWritable(db);
      if (f.target === "skip") return false;
      const col = db.columns.find((c) => c.id === f.target);
      return !col || !editableCols.includes(col) || !csvWritable(db, col) || shapes.get(f.target) !== col.type;
    })) throw Error(L("\u5DE5\u4F5C\u533A\u3001\u76EE\u6807\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u5165\u3002", "The workspace, database or permissions changed. Reopen the import."));
  };
  const receipt = await importReceipt("csv", [file], check, void 0, void 0, db?.id);
  check();
  const options = { people, allowNew, readOnly: db && S.team ? S.team.info.readOnly[db.id] || [] : [] };
  const convert = () => planCSV(file.name, { top, rows, origin }, fields, db, options);
  let plan = convert();
  const firstMapping = receipt?.previous?.mapping ? await mappingProof(plan) : void 0;
  check();
  if (!await confirmNewImport(receipt, check, { mapping: firstMapping, merge: !!db, path: file.name })) return;
  check();
  const owns = sessionOwner(), landing = S.pageId, peek = S.peekId;
  const controls = div("csv-fields"), summary = div("import-csv-summary");
  const buildSummary = () => {
    const report = locations(plan);
    const detail = plan.columns.map((c, i) => div(
      "import-source",
      span("", i + 1 + " \xB7 " + (origin.headers[i] || L("\u7A7A\u5217\u540D", "Blank header"))),
      span("", c ? c.name + " \xB7 " + typeName(c.type) : L("\u8DF3\u8FC7", "Skip"))
    ));
    summary.replaceChildren(h("details", "import-sources", h("summary", "", L("\u539F\u59CB\u5B57\u6BB5\u4E0E\u76EE\u6807\u5C5E\u6027", "Source and destination fields") + " \xB7 " + top.length), ...detail));
    if (report) summary.append(report);
  };
  function refresh() {
    if (!current()) return stale();
    plan = convert();
    buildSummary();
  }
  const destinations = editableCols.map((c, i) => [
    c.id,
    editableCols.some((o) => o !== c && o.name === c.name) ? c.name + " \xB7 " + (i + 1) + " \xB7 " + typeName(c.type) : c.name,
    { icon: typeMeta[c.type]?.[2] }
  ]);
  function draw() {
    controls.replaceChildren(...fields.map((f, i) => {
      const name = input(f.name, L("\u540D\u79F0", "Name"), (v) => {
        f.name = v;
      }, { readOnly: !!f.target, onchange: refresh });
      const kind = select(
        (!db && !i ? ["title"] : typesList).map((k) => [k, typeName(k), { icon: typeMeta[k]?.[2] }]),
        f.type,
        (next) => {
          f.type = next;
          refresh();
        },
        "input",
        { label: L("\u5217\u7C7B\u578B", "Column type") + " \xB7 " + f.name }
      );
      const mapping = db ? select(
        [...allowNew ? [["", L("\u65B0\u5EFA\u5217", "New property")]] : [], ["skip", L("\u8DF3\u8FC7", "Skip")], ...destinations],
        f.target,
        (id) => {
          f.target = id;
          draw();
          refresh();
        },
        "input",
        { label: L("\u5BFC\u5165\u5230", "Import into") + " \xB7 " + top[i] }
      ) : null;
      return div("row", name, mapping, !f.target ? kind : null);
    }));
  }
  let busy = false;
  async function run() {
    if ($("#dialog .modal") !== dialog || busy) return;
    const mapped = fields.map((f) => f.target).filter((id) => id && id !== "skip");
    if (new Set(mapped).size !== mapped.length) return toast(L("\u8BF7\u5C06\u5404\u5217\u6620\u5C04\u5230\u4E0D\u540C\u7684\u5C5E\u6027", "Choose a different property for each column"));
    if (fields.every((f) => f.target === "skip")) return toast(L("\u8BF7\u81F3\u5C11\u5BFC\u5165\u4E00\u5217", "Choose at least one column"));
    if (db && !rows.length) return toast(L("\u6CA1\u6709\u53EF\u8FFD\u52A0\u7684\u8BB0\u5F55", "No records to append"));
    const live = () => {
      if ($("#dialog .modal") !== dialog) throw new DOMException("Cancelled", "AbortError");
      check();
    };
    async function add() {
      live();
      const { host, records } = plan;
      const pages2 = host ? [host, ...records] : records;
      const ids = pages2.map((p) => p.id), dbIds = host ? [plan.db.id] : [];
      checkImportPages(ids, dbIds);
      if (receipt) {
        await flush();
        live();
        if (S.team && !await S.team.connected() || S.disconnected || S.status !== "saved")
          throw Error(L("\u8BF7\u5728\u4FDD\u5B58\u5B8C\u6210\u540E\u91CD\u8BD5", "Wait until changes are saved and retry"));
        live();
        const [mapping, output] = await Promise.all([mappingProof(plan), outputProof(pages2)]);
        live();
        checkImportPages(ids, dbIds);
        await receipt.prepare(ids[0], { mapping, output });
        live();
        await receipt.submitted(ids);
        live();
        checkImportPages(ids, dbIds);
      }
      let applied = false;
      change(L("\u5BFC\u5165 CSV", "Import CSV"), () => {
        applyCSV(S.doc, plan, db);
        applied = true;
      }, !!ctx, null, "", "loaded");
      if (!applied) return;
      closeModal();
      if (receipt || host) {
        await flush();
        if (!owns()) return;
        const confirmed = S.base?.dbs[plan.db.id];
        const order = new Set(confirmed?.order);
        if (S.status !== "saved" || !confirmed || !ids.every((id) => S.base?.pages[id]) || records.some((p) => !order.has(p.id)))
          throw Error(L("\u672A\u786E\u8BA4\u5BFC\u5165\uFF0C\u8BF7\u6838\u5BF9\u540C\u6B65\u540E\u91CD\u9009\u540C\u4E00\u6587\u4EF6\u3002", "Import unconfirmed. Check sync and reselect this file."));
        await receipt?.committed();
        if (host && owns() && S.pageId === landing && S.peekId === peek && S.doc?.pages[host.id] && hasPageAccess(S.doc.pages[host.id]))
          S.navigate(S.doc.pages[host.id]);
      }
      if (owns()) toast(L("\u5BFC\u5165\u4E86 " + rows.length + " \u6761\u8BB0\u5F55", "Imported " + rows.length + " records"));
    }
    try {
      live();
      busy = true;
      controls.inert = true;
      submit.disabled = true;
      if (receipt) await receipt.exclusive(add);
      else await add();
    } catch (e) {
      if (owns()) reportTransferError(e);
    } finally {
      busy = false;
      controls.inert = false;
      submit.disabled = false;
    }
  }
  draw();
  buildSummary();
  const submit = btn(null, L("\u5BFC\u5165", "Import"), () => void run(), "btn primary");
  const dialog = modal([
    modalHead((db ? L("\u5408\u5E76 CSV", "Merge CSV") : L("\u5BFC\u5165\u6570\u636E\u5E93", "Import database")) + " \xB7 " + rows.length + L(" \u884C", " rows")),
    div(
      "modal-body stack",
      div("import-origin", file.name + " \u2192 " + (db?.title || L("\u65B0\u6570\u636E\u5E93", "New database"))),
      note(L("\u7B2C " + origin.heading + " \u884C\u7528\u4F5C\u5217\u540D\u3002\u68C0\u67E5\u5217\u7C7B\u578B\u540E\u5BFC\u5165\u3002", "Line " + origin.heading + " contains headers. Check each type before importing.")),
      origin.blanks ? note(L("\u8DF3\u8FC7 " + origin.blanks + " \u4E2A\u7A7A\u884C\u3002", "Omitting " + origin.blanks + " blank rows.")) : null,
      controls,
      summary,
      !receipt ? note(L("\u5F53\u524D\u6D4F\u89C8\u5668\u65E0\u6CD5\u4FDD\u7559\u5BFC\u5165\u56DE\u6267\u3002", "Import receipts are unavailable in this browser.")) : null
    ),
    div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), submit)
  ], { width: 560 });
}
async function chooseCSV(ctx) {
  const current = csvTarget(ctx);
  if (!current()) return toast(L("\u5F53\u524D\u6CA1\u6709\u5BFC\u5165\u6743\u9650", "Import is not available"));
  const [file] = await pickFiles(".csv,.tsv");
  if (!file) return;
  try {
    const maxBytes = Number(S.store?.config?.maxDocument) || DEFAULT_TEXT_MAX;
    await csvDialog(file, await readUtf8Text(validateImportFile(file, "csv", { maxBytes }), file.name, maxBytes), ctx, current);
  } catch (e) {
    reportTransferError(e);
  }
}
function importTarget() {
  const team = S.team, store = S.store, actor = team?.info.user.id, workspace = team?.info.workspace?.id;
  const access = team?.access;
  const check = () => {
    if (store !== S.store || team !== S.team || team?.ended || team?.paused || team?.info.user.id !== actor || team?.info.workspace?.id !== workspace)
      throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
    if (team?.access !== access) throw new TransferError("conflict", L("\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u6587\u4EF6\u3002", "Permissions changed. Select the files again."));
    if (team?.public) throw Error(L("\u5F53\u524D\u8D26\u53F7\u6CA1\u6709\u65B0\u5EFA\u9875\u9762\u6743\u9650", "You do not have permission to create pages"));
    if (S.team && !S.team.canNew(null)) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
  };
  check();
  return check;
}
async function importReceipt(kind, files, check, signal, progress, target = "") {
  const store = S.store, team = S.team;
  const context = team ? await team.importScope?.() : store?.local ? {
    db: store.local,
    store: "workspace",
    scope: "imports-" + (store.private ? "server" : "local") + "-" + pathPrefix(),
    active: () => store === S.store && !S.team
  } : void 0;
  check();
  if (!context) return;
  const id = await importFingerprint(kind, files, signal, progress);
  check();
  if (id && (kind === "notes" || kind === "csv")) {
    const source = await receiptDigest([kind, target, files.map((file) => file.name.normalize("NFC")).sort()]);
    const fingerprint = kind === "csv" ? await receiptDigest([kind, target, /\.tsv$/i.test(files[0].name), id]) : id;
    check();
    return openReceipt(context, fingerprint, source);
  }
  return openReceipt(context, id);
}
async function confirmNewImport(receipt, check, info) {
  const prior = receipt?.previous || receipt?.sameName;
  if (!receipt || !prior || prior.phase === "preparing") return true;
  const different = !receipt.previous;
  const known = different ? [] : await receipt.targets();
  check();
  if (info && S.team) {
    if (!await S.team.connected()) throw Error(L("\u8BF7\u5148\u6062\u590D\u8FDE\u63A5\uFF0C\u6838\u5BF9\u4E0A\u6B21\u5BFC\u5165\u3002", "Reconnect to verify the last import."));
    check();
    const ready = S.team.waitForPages?.(known.filter((id) => S.team?.bodyPending?.(id)));
    if (ready && !await ready) throw Error(L("\u5BFC\u5165\u7684\u9875\u9762\u8FD8\u5728\u52A0\u8F7D\u3002", "Imported pages are still loading."));
  }
  check();
  const target = (id) => {
    const doc = S.doc;
    const p = doc && Object.hasOwn(doc.pages, id) && doc.pages[id];
    return p && !p.template && !trashed(doc, p) && hasPageAccess(p) ? p : null;
  };
  const available = [...new Set(known)].filter((id) => target(id));
  const existing = target(prior.root) || target(available[0]);
  const incomplete = !different && (!known.length || available.length !== new Set(known).size || !target(prior.root));
  const edited = !different && !incomplete && prior.output && prior.output !== await outputProof(known.map((id) => target(id)));
  const remapped = !!(info?.mapping && prior.mapping && info.mapping !== prior.mapping);
  check();
  if (!different && prior.phase === "submitted" && prior.output && !incomplete && !edited && known.every((id) => S.base?.pages[id])) {
    if (prior.output === await outputProof(known.map((id) => S.base.pages[id]))) await receipt.committed();
    check();
  }
  const heading = different ? L("\u540C\u540D\u6587\u4EF6\u5185\u5BB9\u5DF2\u53D8\u5316", "Same filename, different contents") : existing ? L("\u5DF2\u5BFC\u5165\u8FD9\u6279\u6587\u4EF6", "Already imported") : prior.phase === "submitted" ? L("\u4E0A\u6B21\u63D0\u4EA4\u8FD8\u9700\u6838\u5BF9", "Check the previous import") : L("\u4E0A\u6B21\u5BFC\u5165\u7684\u9875\u9762\u5DF2\u4E0D\u53EF\u7528", "Previous import unavailable");
  return new Promise((resolve) => {
    const open = existing && btn(null, L("\u6253\u5F00\u539F\u9875", "Open page"), () => {
      try {
        check();
        const live = target(existing.id);
        closeModal();
        if (live) S.navigate(live);
        else toast(L("\u9875\u9762\u5DF2\u79FB\u9664\u6216\u6743\u9650\u5DF2\u53D8\u5316", "Page unavailable or access changed"));
      } catch (e) {
        reportTransferError(e);
      }
    }, "btn primary");
    modal(
      [
        modalHead(heading),
        div(
          "modal-body",
          info ? div("import-origin", info.path) : null,
          different ? note(L("\u540C\u540D\u6587\u4EF6\u66FE\u7ECF\u5BFC\u5165\u3002\u8BF7\u6838\u5BF9\u7248\u672C\uFF0C\u539F\u6709\u5185\u5BB9\u4F1A\u4FDD\u7559\u3002", "A file with this name was imported before. Check the version. Existing content will be kept.")) : null,
          incomplete ? note(L("\u4E0A\u6B21\u5BFC\u5165\u7684\u90E8\u5206\u8BB0\u5F55\u6216\u56DE\u6267\u4E0D\u53EF\u7528\u3002\u8BF7\u5148\u68C0\u67E5\u6743\u9650\u3001\u56DE\u6536\u7AD9\u548C\u4FDD\u5B58\u72B6\u6001\u3002", "Some earlier records or receipts are missing. Check access, trash and sync.")) : null,
          edited ? note(L("\u5BFC\u5165\u540E\u7684\u5185\u5BB9\u6216\u4F4D\u7F6E\u5DF2\u53D8\u5316\uFF0C\u6253\u5F00\u539F\u9875\u53EF\u6838\u5BF9\u540E\u7EED\u7F16\u8F91\u3002", "The imported content or its location changed. Open the original to review edits.")) : null,
          remapped ? note(L("\u5F53\u524D\u9ED8\u8BA4\u5B57\u6BB5\u6620\u5C04\u4E0E\u4E0A\u6B21\u4E0D\u540C\u3002", "The current default mapping differs from the last import.")) : null,
          info?.merge ? note(L("\u518D\u6B21\u8FFD\u52A0\u4F1A\u521B\u5EFA\u65B0\u7684\u8BB0\u5F55\uFF0C\u4E0D\u4F1A\u66FF\u6362\u5DF2\u6709\u8BB0\u5F55\u3002", "Appending again creates new records and keeps the existing ones.")) : null,
          existing ? !different && !edited && !incomplete ? note(L("\u5DF2\u627E\u5230\u4E0A\u6B21\u5BFC\u5165\u7684\u5185\u5BB9\uFF0C\u6253\u5F00\u539F\u9875\u5373\u53EF\u67E5\u770B\u3002", "Open the original to review your earlier import.")) : null : note(L("\u8BF7\u5148\u786E\u8BA4\u540C\u6B65\u72B6\u6001\u548C\u56DE\u6536\u7AD9\u3002\u53E6\u5B58\u4E00\u4EFD\u4F1A\u521B\u5EFA\u65B0\u7684\u72EC\u7ACB\u9875\u9762\u3002", "Check sync and trash first. Saving a copy creates new pages."))
        ),
        div(
          "modal-foot",
          btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn subtle"),
          grow(),
          btn(null, info?.merge ? L("\u518D\u8FFD\u52A0\u4E00\u4EFD", "Append another copy") : L("\u53E6\u5B58\u4E00\u4EFD", "Import another copy"), () => {
            resolve(true);
            closeModal();
          }, "btn border"),
          open
        )
      ],
      { width: 420, title: heading, cls: "import-replay", close: () => resolve(false) }
    );
  });
}
function checkImportPages(ids, dbs = []) {
  if (!S.doc || ids.some((id) => Object.hasOwn(S.doc.pages, id)) || dbs.some((id) => Object.hasOwn(S.doc.dbs, id)))
    throw new TransferError("conflict", L("\u5BFC\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u6587\u4EF6", "Import target changed. Select the files again."));
  if (S.status === "conflict") throw new TransferError("conflict", L("\u8BF7\u5148\u5904\u7406\u4FDD\u5B58\u51B2\u7A81", "Resolve save conflicts first"));
}
async function filesToNotes(files) {
  const check = importTarget();
  const owns = sessionOwner(), landing = S.pageId, peek = S.peekId;
  if (!Array.isArray(files) || !files.length) return;
  const maxDoc = Number(S.store?.config?.maxDocument) || 0, maxSingle = maxDoc || DEFAULT_TEXT_MAX;
  let totalBytes = 0;
  const validated = files.map((file) => {
    const v = validateImportFile(file, "md", { maxBytes: maxSingle });
    if (maxDoc && (totalBytes += v.size) > maxDoc) throw new TransferError("limit", L("\u6240\u9009\u6587\u4EF6\u603B\u5927\u5C0F\u8D85\u8FC7\u5DE5\u4F5C\u533A\u5BB9\u91CF\u9650\u5236", "Selected files exceed workspace size limit"));
    return v;
  });
  const report = { count: 0, issues: [] };
  const first = /* @__PURE__ */ new Set(), repeated = /* @__PURE__ */ new Set();
  for (const file of files) {
    if (first.has(file.name)) repeated.add(file.name);
    first.add(file.name);
  }
  const names = files.map((file, i) => repeated.has(file.name) ? file.name + " \xB7 #" + (i + 1) : file.name);
  const notes = await Promise.all(validated.map(async (file, i) => {
    const source = await readUtf8Text(file, file.name || "", maxSingle);
    const parsed = parseImportedNote(source, file.name || "");
    if (!/\.txt$/i.test(file.name || "")) checkMarkdown(report, names[i], source, parsed.body);
    const p = newPage(parsed.title, null, { full: !!pref.defaultFull, small: !!pref.defaultSmall });
    p.blocks = parseMarkdown(parsed.body, /\.txt$/i.test(file.name || "") ? "lines" : "markdown");
    if (!p.blocks.length) p.blocks = [block()];
    return p;
  }));
  if (!notes.length) return;
  const receipt = await importReceipt("notes", files, check);
  check();
  if (!await confirmNewImport(receipt, check, { path: files.length === 1 ? names[0] : L(files.length + " \u4E2A\u6587\u4EF6", files.length + " files") })) return;
  check();
  const titles = notes.map((p) => p.title);
  const details = () => div("modal-body stack", sourceList(names, titles), locations(report));
  if (report.count) {
    const confirmed = await new Promise((resolve) => {
      modal(
        [modalHead(L("\u6838\u5BF9\u7B14\u8BB0\u8F6C\u6362", "Review note conversion")), details(), div(
          "modal-foot",
          btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"),
          btn(null, L("\u786E\u8BA4\u5BFC\u5165", "Import"), () => {
            resolve(true);
            closeModal();
          }, "btn primary")
        )],
        { width: 520, cls: "import-notes", close: () => resolve(false) }
      );
    });
    if (!confirmed) return;
  }
  const sorted = notes.map((p, i) => ({ name: files[i].name, p })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map((r) => r.p);
  const proof = receipt ? await outputProof(sorted) : void 0;
  check();
  const add = async () => {
    check();
    const ids = notes.map((n) => n.id);
    if (receipt) {
      await flush();
      check();
      if (S.team && !await S.team.connected() || S.disconnected || S.status !== "saved")
        throw Error(L("\u8BF7\u5728\u4FDD\u5B58\u5B8C\u6210\u540E\u91CD\u8BD5", "Wait until changes are saved and retry"));
      check();
    }
    checkImportPages(ids);
    await receipt?.prepare(notes[0].id, { output: proof });
    check();
    await receipt?.submitted(sorted.map((p) => p.id));
    check();
    checkImportPages(ids);
    const scope = S.doc?.home ? { create: ids } : "loaded";
    change(L("\u5BFC\u5165\u7B14\u8BB0", "Import notes"), () => {
      const doc = S.doc;
      if (!doc) return;
      for (const p of notes) doc.pages[p.id] = p;
      if (!doc.home) doc.home = notes[0].id;
    }, false, null, "", scope);
    if (!ids.every((id) => S.doc?.pages[id])) return;
    await flush();
    check();
    if (S.status !== "saved" || !ids.every((id) => S.base?.pages[id]))
      throw Error(L("\u672A\u786E\u8BA4\u5BFC\u5165\uFF0C\u8BF7\u6838\u5BF9\u540C\u6B65\u540E\u91CD\u9009\u540C\u4E00\u6587\u4EF6\u3002", "Import unconfirmed. Check sync and reselect this file."));
    await receipt?.committed();
    check();
    const target = S.doc?.pages[notes[0].id];
    if (target && S.pageId === landing && S.peekId === peek && hasPageAccess(target) && !trashed(S.doc, target)) S.navigate(target);
    if (owns() && S.status === "saved") toast(L("\u5DF2\u5BFC\u5165 " + notes.length + " \u9875", "Imported " + notes.length + " pages"), L("\u67E5\u770B\u6765\u6E90", "View sources"), () => {
      if (owns() && ids.every((id) => S.doc?.pages[id] && hasPageAccess(S.doc.pages[id]) && !trashed(S.doc, S.doc.pages[id])))
        modal([modalHead(L("\u5BFC\u5165\u6765\u6E90", "Import sources")), details()], { width: 520 });
    }, 5200);
  };
  if (receipt) await receipt.exclusive(add);
  else await add();
}
async function transferTask(caption, run) {
  const controller = new AbortController(), progress = h("progress", { class: "transfer-meter", max: 1, value: 0 });
  const count = span("meta", ""), current = span("truncate grow", "");
  let active = true;
  const abort = () => {
    if (active) controller.abort();
  };
  const cancel = btn(null, L("\u53D6\u6D88", "Cancel"), () => {
    if (active) cancelUpload(controller);
    cancel.disabled = true;
  }, "btn border");
  const dlg = modal([
    div("modal-head", h("h2", "", caption)),
    div("modal-body stack", div("row", current, count), progress),
    div("modal-foot", cancel)
  ], { width: 440, title: caption, strict: true, cls: "strict", focus: false, close: abort });
  const update = (i, total, name, ratio = 0) => {
    progress.value = (i + ratio) / Math.max(total, 1);
    count.textContent = i + 1 + " / " + total;
    current.textContent = name;
  };
  S.uploads = (S.uploads || 0) + 1;
  if (typeof window !== "undefined") window.addEventListener("bl:end", abort);
  try {
    const result = await run(controller.signal, update);
    stopAborted(controller.signal);
    return result;
  } catch (err) {
    stopAborted(controller.signal);
    throw err;
  } finally {
    active = false;
    if (typeof window !== "undefined") window.removeEventListener("bl:end", abort);
    S.uploads = Math.max(0, (S.uploads || 1) - 1);
    if ($("#dialog .modal") === dlg) closeModal();
  }
}
async function exportReadable() {
  if (S.team?.waitForPages?.()) return toast(L("\u9875\u9762\u8FD8\u5728\u52A0\u8F7D\uFF0C\u7A0D\u540E\u53EF\u4EE5\u5BFC\u51FA", "Please wait for pages to load before exporting."));
  try {
    if (!S.doc) return;
    const store = S.store;
    if (!store) throw new TransferError("unknown", L("\u5F53\u524D\u5B58\u50A8\u4E0D\u652F\u6301\u8BFB\u53D6\u9644\u4EF6", "Storage cannot read attachments"));
    const doc = clone(S.doc);
    const entries = exportEntries(doc, pages(doc), toMarkdown, display, delimited, (id, signal) => readExportAsset(store, id, signal));
    if (!entries.length) return toast(L("\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u9875\u9762", "No pages to export"));
    const zip = await transferTask(
      L("\u6B63\u5728\u6253\u5305 Markdown \u548C\u9644\u4EF6", "Exporting Markdown & attachments"),
      (signal, update) => writeZip(entries, update, signal)
    );
    download(zip, safeFilename(activeWorkspaceName(doc) + "-" + (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) + ".zip", "workspace.zip"));
    toast(L("\u5DF2\u6253\u5305 ", "Packed ") + entries.length + L(" \u4E2A\u6587\u4EF6", " files"));
  } catch (e) {
    reportTransferError(e);
  }
}
async function importExported(folder = false, presetFiles = null) {
  closeModal();
  try {
    const current = importTarget();
    let applying = false;
    const check = () => {
      current();
      if (applying) requireImportReady();
    };
    const chosen = presetFiles ?? await pickFiles(folder ? "" : ".zip", folder, folder);
    if (!Array.isArray(chosen) || !chosen.length) return;
    check();
    if (!folder) validateImportFile(chosen[0], "zip");
    else if (!chosen.every((f) => isBlob(f))) throw new TransferError("corrupt-source", L("\u6587\u4EF6\u5939\u5305\u542B\u65E0\u6548\u6587\u4EF6\u9879", "Folder contains an invalid file"));
    const rawLabel = folder ? String(chosen[0].webkitRelativePath || chosen[0].name || "").split("/")[0] : String(chosen[0].name || "").replace(/\.zip$/i, "");
    const label2 = safeFilename(rawLabel, L("\u5BFC\u5165\u7684\u7B14\u8BB0", "Imported notes"));
    const { plan, warnings, receipt } = await transferTask(L("\u6B63\u5728\u8BFB\u53D6\u7B14\u8BB0\u548C\u8868\u683C", "Reading notes and tables"), async (signal, update) => {
      const rawSrc = folder ? directoryFiles(chosen) : await readZip(chosen[0], signal);
      const pre = await preflightArchiveSources(rawSrc, signal);
      const p = await prepareMigration(pre.sources, label2, parseMarkdown, signal, (i, total, name2) => update(i - 1, total, name2, 1));
      const san = sanitizeImportedDoc(p.doc, { mode: "migration", pendingMedia: new Set(p.media.map((m) => m.media)), inPlace: true });
      const receipt2 = await importReceipt(folder ? "folder" : "zip", chosen, check, signal, update);
      return { plan: p, warnings: [...pre.warnings, ...san.warnings], receipt: receipt2 };
    });
    check();
    if (!await confirmNewImport(receipt, check)) return;
    check();
    const resume = receipt?.previous?.phase === "preparing" ? receipt.previous : null;
    const name = input(plan.root.title, L("\u5BFC\u5165\u9875\u9762\u540D\u79F0", "Import page title"));
    const maxFile = S.store?.config?.maxFile;
    if (maxFile && maxFile > 0 && plan.media.some((item2) => item2.src.size > maxFile))
      throw new TransferError("limit", L("\u5BFC\u5165\u7684\u9644\u4EF6\u8D85\u8FC7\u5355\u6587\u4EF6\u5927\u5C0F\u9650\u5236", "An imported attachment exceeds the file size limit"));
    const capacity = () => {
      const max = S.store?.config?.maxDocument;
      if (max && new Blob([JSON.stringify(S.doc), JSON.stringify(plan.doc)]).size > max - 1024)
        throw new TransferError("limit", L("\u6587\u5B57\u548C\u8868\u683C\u8D85\u8FC7\u5F53\u524D\u5DE5\u4F5C\u533A\u5BB9\u91CF\uFF0C\u8BF7\u62C6\u6210\u51E0\u6B21\u5BFC\u5165\u6216\u8C03\u6574\u5143\u6570\u636E\u4E0A\u9650\u3002", "The combined notes exceed the workspace metadata limit. Adjust the limit or reduce the selection."));
    };
    capacity();
    const add = async () => {
      check();
      const origin = viewOwner(), initialHash = globalThis.location?.hash;
      plan.root.title = name.value.trim() || plan.root.title;
      capacity();
      const free = () => checkImportPages(Object.keys(plan.doc.pages), Object.keys(plan.doc.dbs));
      free();
      await receipt?.prepare(plan.root.id);
      check();
      if (plan.media.length) {
        if (S.team && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
        const baseStore = S.store;
        if (!baseStore || typeof baseStore.upload !== "function") throw new TransferError("unknown", L("\u5F53\u524D\u5B58\u50A8\u672A\u63D0\u4F9B\u9644\u4EF6\u4E0A\u4F20\u80FD\u529B", "Storage does not support uploads"));
        const uploadStore = createValidatedUploadStore({
          upload: (file, progress, signal) => {
            check();
            if (S.team && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
            if (S.status === "conflict") throw new TransferError("conflict", L("\u8BF7\u5148\u5904\u7406\u4FDD\u5B58\u51B2\u7A81", "Resolve save conflicts first"));
            return baseStore.upload(file, progress, signal);
          }
        });
        await transferTask(
          L("\u5BFC\u5165\u5F15\u7528\u7684\u9644\u4EF6", "Importing referenced files"),
          (signal, update) => saveMigration(plan, {
            upload: async (file, progress, abort, source) => {
              check();
              if (S.team && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
              const send = () => uploadStore.upload(file, progress, abort);
              if (!receipt || !source) return send();
              return receipt.upload(source.src.path, file, (id) => {
                check();
                return baseStore.hasUpload(id, file.size, abort);
              }, send);
            }
          }, signal, update)
        );
        for (const m of plan.media) if (!isAssetKey(m.media.asset)) throw new TransferError("invalid-response", L("\u9644\u4EF6\u4E0A\u4F20\u672A\u8FD4\u56DE\u6709\u6548\u7684\u9644\u4EF6 ID\uFF0C\u5DF2\u53D6\u6D88\u5199\u5165", "Upload missing valid asset ID"));
      }
      check();
      if (plan.media.length && S.team && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
      capacity();
      free();
      await receipt?.submitted(plan.sourcePages);
      check();
      free();
      if (plan.media.length && S.team && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
      change(L("\u5BFC\u5165\u5DE5\u4F5C\u533A", "Import pages"), () => {
        const doc = S.doc;
        if (!doc) return;
        Object.assign(doc.pages, plan.doc.pages);
        Object.assign(doc.dbs, plan.doc.dbs);
        if (!doc.home) doc.home = plan.root.id;
      }, false, null);
      if (!S.doc?.pages[plan.root.id]) throw new TransferError("conflict", L("\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u5BFC\u5165\u3002", "Content changed. Check the import again."));
      await flush();
      check();
      if (S.status !== "saved" || !S.base?.pages[plan.root.id])
        throw Error(L("\u5C1A\u672A\u786E\u8BA4\u5BFC\u5165\uFF0C\u8BF7\u68C0\u67E5\u540C\u6B65\u72B6\u6001", "Import not confirmed. Check your sync status."));
      await receipt?.committed();
      check();
      const target = S.doc.pages[plan.root.id];
      if (origin() && initialHash === globalThis.location?.hash && !$("#dialog .modal") && target && !trashed(S.doc, target) && hasPageAccess(target)) S.navigate(target);
      toast(warnings.length ? L("\u5DF2\u6DFB\u52A0\u5230\u65B0\u9875\u9762\uFF08\u542B " + warnings.length + " \u9879\u964D\u7EA7\u63D0\u793A\uFF0C\u53EF\u64A4\u9500\u672C\u6B21\u5BFC\u5165\uFF09", "Added with " + warnings.length + " warnings.") : L("\u5DF2\u6DFB\u52A0\u5230\u65B0\u9875\u9762\uFF0C\u53EF\u64A4\u9500\u672C\u6B21\u5BFC\u5165", "Added as a new page. You can undo this import."));
    };
    const labelSave = resume ? L("\u7EE7\u7EED\u5BFC\u5165", "Resume import") : L("\u5BFC\u5165", "Import");
    const save = async () => {
      const visible = () => $("#dialog .modal") === dialog;
      if (!visible() || submit.disabled) return;
      submit.disabled = true;
      name.disabled = true;
      try {
        current();
        if (S.team) {
          submit.textContent = L("\u6B63\u5728\u6838\u5BF9\u2026", "Checking\u2026");
          const connected = await S.team.connected();
          if (!visible()) return;
          current();
          if (!connected || S.disconnected) throw new TransferError("conflict", L("\u8BF7\u8054\u7F51\u540E\u518D\u5BFC\u5165\u3002", "Reconnect before importing."));
          if (plan.media.length && !S.team.info.upload) throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
          const ready = S.team.waitForPages?.();
          if (ready) {
            submit.textContent = L("\u6B63\u5728\u8F7D\u5165\u9875\u9762\u2026", "Loading pages\u2026");
            const complete = await ready;
            if (!visible()) return;
            current();
            const refreshed = complete && await S.team.connected();
            if (!visible()) return;
            current();
            if (!refreshed || S.disconnected) throw new TransferError("conflict", L("\u9875\u9762\u672A\u52A0\u8F7D\u5B8C\u6210\uFF0C\u8BF7\u91CD\u8BD5\u3002", "Some pages are unavailable. Retry."));
          }
        }
        applying = true;
        check();
        closeModal();
        if (receipt) await receipt.exclusive(add);
        else await add();
      } catch (e) {
        const info = classifyTransferError(e);
        if (receipt?.previous?.phase === "preparing" && receipt.previous.completed) {
          toast((info.abort ? "" : info.message + " ") + L("\u8FDB\u5EA6\u5DF2\u4FDD\u7559\uFF0C\u91CD\u65B0\u9009\u62E9\u76F8\u540C\u7684\u6587\u4EF6\u5373\u53EF\u7EE7\u7EED", "Select the same files to resume"), null, null, 6e3);
        } else if (!info.abort) fail(Error(info.message));
      } finally {
        if (visible()) {
          applying = false;
          submit.disabled = false;
          name.disabled = false;
          submit.textContent = labelSave;
        }
      }
    };
    const submit = btn(null, labelSave, save, "btn primary");
    const rows = [
      [L("Markdown \u6587\u4EF6", "Markdown files"), plan.notes],
      [L("\u6570\u636E\u5E93", "Databases"), plan.tables],
      [L("\u8BB0\u5F55", "Records"), plan.rows],
      [L("\u5F15\u7528\u7684\u9644\u4EF6", "Referenced files"), plan.media.length + " \xB7 " + sizeText(plan.mediaBytes)]
    ];
    const dialog = modal([
      modalHead(resume ? L("\u7EE7\u7EED\u4E0A\u6B21\u5BFC\u5165", "Resume import") : L("\u5BFC\u5165\u4E3A\u65B0\u9875\u9762", "Import as new page")),
      div(
        "modal-body stack",
        resume ? note(L("\u4E0A\u6B21\u5DF2\u4E0A\u4F20 " + resume.completed + " \u4E2A\u9644\u4EF6\u3002\u5C06\u6838\u5BF9\u5DF2\u4E0A\u4F20\u7684\u6587\u4EF6\uFF0C\u7EE7\u7EED\u5269\u4F59\u90E8\u5206\u3002", resume.completed + " files uploaded. We will check them before resuming.")) : null,
        !receipt ? note(L("\u5F53\u524D\u6D4F\u89C8\u5668\u65E0\u6CD5\u4FDD\u7559\u5BFC\u5165\u8FDB\u5EA6\u3002", "Import progress is unavailable in this browser.")) : !resume && plan.media.length ? note(L("\u5982\u679C\u4E0A\u4F20\u4E2D\u65AD\uFF0C\u8BF7\u5728\u672C\u6D4F\u89C8\u5668\u91CD\u65B0\u9009\u62E9\u540C\u4E00\u6279\u6587\u4EF6\u7EE7\u7EED\u3002", "If interrupted, reselect the same files in this browser to resume.")) : null,
        field(L("\u9875\u9762\u540D\u79F0", "Page title"), name),
        line(),
        rows.map(([key, n]) => div("row", span("", key), grow(), span("meta", n))),
        plan.sourcePaths && plan.sourcePages ? sourceList(plan.sourcePaths, plan.sourcePages.map((id) => plan.doc.pages[id]?.title || "")) : null,
        plan.sourceFields?.length ? h(
          "details",
          "import-sources import-archive-fields",
          h("summary", "", L("\u539F\u59CB\u5B57\u6BB5\u4E0E\u76EE\u6807\u5C5E\u6027", "Source and destination fields") + " \xB7 " + plan.fieldCount),
          plan.sourceFields.map((field2) => div(
            "import-source",
            span("", field2.path + " \xB7 " + field2.column + " \xB7 " + (field2.source || L("\u7A7A\u5217\u540D", "Blank header"))),
            span("", field2.name + " \xB7 " + typeName(field2.type))
          )),
          (plan.fieldCount || 0) > 120 ? note(L("\u4EC5\u5217\u51FA\u524D 120 \u4E2A\u5B57\u6BB5\u3002", "Showing the first 120 fields.")) : null
        ) : null,
        plan.sourceWarnings?.length ? locations({ issues: plan.sourceWarnings, count: plan.warningCount || plan.sourceWarnings.length }) : null,
        plan.root.columnLayout ? note(L("\u5DF2\u8BFB\u53D6\u5206\u680F\u5E03\u5C40\u3001\u9875\u9762\u56FE\u6807\u548C\u6570\u636E\u5E93\u89C6\u56FE\u3002", "Column layout, icons and database views loaded.")) : plan.notes > 1 ? note(L("\u6309\u76EE\u5F55\u8FD8\u539F\u9875\u9762\u5C42\u7EA7\u3002\u666E\u901A Markdown \u5BFC\u51FA\u4E0D\u5305\u542B\u539F\u59CB\u5C01\u9762\u3001\u5206\u680F\u548C\u89C6\u56FE\u8BBE\u7F6E\u3002", "Folders restore the page hierarchy. Plain Markdown omits cover, column and view settings.")) : null,
        plan.unresolved ? note(plan.unresolved + L(" \u4E2A\u672C\u5730\u94FE\u63A5\u627E\u4E0D\u5230\u6587\u4EF6\uFF0C\u5C06\u4FDD\u7559\u539F\u6587\u3002", " unresolved local links will remain as text.")) : null,
        plan.separateRecordNotes ? note(plan.separateRecordNotes + L(" \u4EFD\u6B63\u6587\u65E0\u6CD5\u533A\u5206\u5BF9\u5E94\u7684\u540C\u540D\u8BB0\u5F55\uFF0C\u5C06\u4FDD\u7559\u4E3A\u72EC\u7ACB\u9875\u9762\u3002", " record notes have ambiguous titles and will be kept as separate pages.")) : null,
        ...warningNotes(warnings),
        line(),
        note(S.store?.private ? L("\u70B9\u51FB\u300C\u5BFC\u5165\u300D\u540E\uFF0C\u9875\u9762\u548C\u5F15\u7528\u7684\u6587\u4EF6\u4F1A\u4FDD\u5B58\u5230\u79C1\u6709\u670D\u52A1\u5668\u3002", "Import saves the pages and referenced files on your private server.") : L("\u9875\u9762\u548C\u5F15\u7528\u7684\u6587\u4EF6\u4F1A\u4FDD\u5B58\u5728\u5F53\u524D\u6D4F\u89C8\u5668\u4E2D\u3002", "Pages and referenced files will be saved in this browser."))
      ),
      div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), submit)
    ], { width: 460, focus: name });
  } catch (e) {
    reportTransferError(e);
  }
}
async function handleDroppedFiles(fileList) {
  if (!fileList || typeof fileList.length !== "number" && typeof fileList[Symbol.iterator] !== "function") return;
  const files = Array.from(fileList).filter((f) => isBlob(f) && typeof f.name === "string");
  if (!files.length) return;
  if (files.length === 1 && /\.(html?|json)$/i.test(files[0].name)) {
    openSourceImport(files[0]);
    return;
  }
  if (files.length === 1 && /\.ics$/i.test(files[0].name)) {
    openCalendarImport(files[0]);
    return;
  }
  const zip = files.find((f) => /\.zip$/i.test(f.name));
  if (zip) {
    await importExported(false, [zip]);
    return;
  }
  const ink = files.find((f) => /\.ink$/i.test(f.name));
  if (ink) {
    closeModal();
    await importBackup(ink);
    return;
  }
  const csv = files.find((f) => /\.(csv|tsv)$/i.test(f.name));
  if (csv) {
    closeModal();
    const current = csvTarget();
    try {
      const maxBytes = Number(S.store?.config?.maxDocument) || DEFAULT_TEXT_MAX;
      await csvDialog(csv, await readUtf8Text(validateImportFile(csv, "csv", { maxBytes }), csv.name, maxBytes), null, current);
    } catch (e) {
      reportTransferError(e);
    }
    ;
    return;
  }
  const docs = files.filter((f) => /\.(md|markdown|txt)$/i.test(f.name));
  if (docs.length) {
    closeModal();
    try {
      await filesToNotes(docs);
    } catch (e) {
      reportTransferError(e);
    }
    ;
    return;
  }
  toast(L("\u8BF7\u62D6\u5165\u7B14\u8BB0\u3001\u8868\u683C\u3001\u5355\u4E2A .ics \u65E5\u5386\u6216\u5907\u4EFD\u6587\u4EF6\u3002", "Drop notes, a table, a single .ics calendar or a backup."));
}
function importMenu() {
  const choose = async (type, many, fn) => {
    closeModal();
    try {
      const files = await pickFiles(type, many);
      if (files.length) await fn(files);
    } catch (e) {
      fail(e);
    }
  };
  const dropzone = h(
    "button",
    {
      type: "button",
      class: "import-dropzone",
      onclick: async () => {
        try {
          const files = await pickFiles(".md,.markdown,.txt,.csv,.tsv,.zip,.ink,.html,.htm,.json,.ics", true);
          if (files.length) await handleDroppedFiles(files);
        } catch (e) {
          fail(e);
        }
      },
      ondragenter: (e) => {
        e.preventDefault();
        dropzone.classList.add("drag-over");
      },
      ondragover: (e) => {
        e.preventDefault();
        dropzone.classList.add("drag-over");
      },
      ondragleave: (e) => {
        if (e.target === dropzone) dropzone.classList.remove("drag-over");
      },
      ondrop: (e) => {
        e.preventDefault();
        dropzone.classList.remove("drag-over");
        void handleDroppedFiles(e.dataTransfer?.files);
      }
    },
    div("import-dropzone-title", icon("upload", 18), span("", L("\u62D6\u62FD\u6587\u4EF6\u5230\u6B64\u5904\uFF0C\u6216\u70B9\u51FB\u9009\u62E9\u6587\u4EF6", "Drop files here, or click to browse"))),
    div("meta", L("\u652F\u6301\u6587\u7AE0\u3001\u8868\u683C\u3001.ics \u65E5\u5386\u3001Notion .zip \u4E0E .ink \u5907\u4EFD", "Articles, tables, .ics calendars, Notion .zip and .ink backups"))
  );
  modal([modalHead(L("\u5BFC\u5165", "Import")), div(
    "modal-body",
    dropzone,
    line(),
    item("book", L("\u7F51\u9875\u526A\u85CF\u4E0E\u8BFB\u4E66\u6458\u5F55", "Web clips and highlights"), () => openSourceImport()),
    note(L("\u7C98\u8D34\u6B63\u6587\u6216\u5BFC\u5165\u6587\u7AE0\u4E0E\u4E66\u6458\uFF0C\u4FDD\u7559\u6765\u6E90\u548C\u4E2A\u4EBA\u6279\u6CE8\u3002", "Paste an article or import highlights with sources and personal notes.")),
    line(),
    item("calendar", L("\u53EA\u8BFB\u65E5\u5386\u540C\u6B65", "Read-only calendar sync"), () => openCalendarImport()),
    note(L("\u4ECE .ics \u6587\u4EF6\u521B\u5EFA\u6216\u66F4\u65B0\u72EC\u7ACB\u7684\u79C1\u6709\u65E5\u5386\u3002", "Create or update a private calendar from an .ics file.")),
    line(),
    item("archive", L("Notion \u5BFC\u51FA\u5305 (.zip)", "Notion export (.zip)"), () => importExported()),
    item("upload", L("\u5BFC\u5165\u5DF2\u89E3\u538B\u7684\u6587\u4EF6\u5939", "Import an extracted folder"), () => importExported(true)),
    note(L("\u8BF7\u9009\u62E9 Markdown & CSV \u683C\u5F0F\u3002\u4F1A\u5728\u65B0\u9875\u9762\u4E2D\u8FD8\u539F\u5C42\u7EA7\u3001\u8868\u683C\u548C\u5F15\u7528\u7684\u9644\u4EF6\u3002\u5BFC\u5165\u524D\u53EF\u67E5\u770B\u6570\u91CF\u3002", "Use Markdown & CSV. Preview the pages, tables and linked files before adding them under a new page.")),
    line(),
    item("page", L("Markdown \u6216\u7EAF\u6587\u672C", "Markdown or plain text"), () => choose(".md,.markdown,.txt", true, filesToNotes)),
    note(L("\u6BCF\u4E2A\u6587\u4EF6\u521B\u5EFA\u4E00\u4E2A\u72EC\u7ACB\u9875\u9762\u3002", "Each file becomes its own page.")),
    line(),
    item("table", "CSV / TSV", () => {
      closeModal();
      chooseCSV();
    }),
    note(L("\u5BFC\u5165\u4E3A\u65B0\u7684\u6570\u636E\u5E93\u3002", "Import as a new database.")),
    line(),
    item("archive", L("\u6062\u590D .ink \u5DE5\u4F5C\u533A\u5907\u4EFD", "Restore .ink backup"), () => choose(".ink", false, ([file]) => importBackup(file))),
    note(S.team ? "\u5C06\u5907\u4EFD\u5BFC\u5165\u4E3A\u4E2A\u4EBA\u526F\u672C\uFF0C\u786E\u8BA4\u540E\u5F00\u59CB\u5199\u5165\u3002" : L("\u6062\u590D\u5907\u4EFD\u4F1A\u66FF\u6362\u6574\u4E2A\u5DE5\u4F5C\u533A\uFF0C\u5BFC\u5165\u524D\u4F1A\u518D\u6B21\u786E\u8BA4\u3002", "Restore replaces the workspace after confirmation."))
  )], { width: 440 });
}
async function importKind(kind) {
  const choose = async (type, many, fn) => {
    try {
      const files = await pickFiles(type, many);
      if (files.length) await fn(files);
    } catch (e) {
      reportTransferError(e);
    }
  };
  if (kind === "source") return openSourceImport();
  if (kind === "calendar") return openCalendarImport();
  if (kind === "zip") return importExported(false);
  if (kind === "folder") return importExported(true);
  if (kind === "md") return choose(".md,.markdown,.txt", true, filesToNotes);
  if (kind === "csv") return chooseCSV();
  if (kind === "ink") return choose(".ink", false, ([file]) => importBackup(file));
  if (kind === "any") return choose(".md,.markdown,.txt,.csv,.tsv,.zip,.ink,.html,.htm,.json,.ics", true, handleDroppedFiles);
}
function setupTransfer() {
  Object.assign(S, { export: exportMenu, exportCSV, exportReadable, toHTML, importFiles: importMenu, importDrop: handleDroppedFiles, importKind, canMergeCSV, mergeCSV: chooseCSV, copyMarkdown: (p) => copyText(toMarkdown(p)), aiTools });
}
function aiTools(p) {
  const hasServer = Boolean(S.store?.private);
  const cli = "python3 boundless.py" + (location.port && location.port !== "18644" ? " --port " + location.port : "");
  const example = (cmd, hint) => div("tool-example", span("meta", hint), div("row", h("code", "grow", cmd), ib("duplicate", L("\u590D\u5236", "Copy"), () => copyText(cmd), "tiny", 16)));
  const db = p?.db || p?.blocks.find((b) => b.type === "database")?.db;
  modal([modalHead(L("AI \u5DE5\u5177\u4E0E Markdown", "AI tools & Markdown")), div(
    "modal-body stack",
    p ? [
      item("duplicate", L("\u590D\u5236\u672C\u9875\u4E3A Markdown", "Copy page as Markdown"), () => S.copyMarkdown?.(p)),
      !p.database && !p.locked ? item("plus", L("\u5C06 Markdown \u8FFD\u52A0\u5230\u672C\u9875", "Append Markdown to page"), () => {
        const current = editablePageTarget(p);
        promptEdit(L("\u8FFD\u52A0 Markdown", "Append Markdown"), "", (v) => {
          const live = current();
          if (!live) {
            toast(L("\u9875\u9762\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u8FFD\u52A0\u3002\u8F93\u5165\u5185\u5BB9\u4ECD\u5728\u6B64\u5904\u3002", "The page or access changed. Your draft is still here."));
            return false;
          }
          const blocks = parseMarkdown(v);
          if (!blocks.length) return false;
          let applied = false;
          change(title(live), () => {
            const last = live.blocks.at(-1);
            if (last?.type === "text" && !last.html && !last.columns) live.blocks.pop();
            live.blocks.push(...blocks);
            applied = true;
          }, true, live);
          if (applied) afterPageSave(live.id, (page) => page.blocks.some((b) => b.id === blocks[0].id), (page) => S.jumpTo?.(page, blocks[0].id));
          return applied;
        }, L("\u7C98\u8D34 AI \u6574\u7406\u597D\u7684 Markdown \u5185\u5BB9", "Paste Markdown here"), true);
      }) : null
    ] : null,
    item("upload", L("\u4ECE\u6587\u4EF6\u5BFC\u5165\u7B14\u8BB0", "Import notes from files"), importMenu),
    line(),
    label(L("\u8FDE\u63A5\u5916\u90E8 AI \u52A9\u624B", "Connect an external AI assistant")),
    hasServer ? [
      note(L("\u5728\u6E90\u4EE3\u7801\u76EE\u5F55\u8FD0\u884C\u3002AI \u53EF\u901A\u8FC7 MCP \u641C\u7D22\u3001\u8BFB\u53D6\u548C\u7F16\u8F91\u7B14\u8BB0\u3002\u53EA\u8BFB\u547D\u4EE4\u4EC5\u63D0\u4F9B\u67E5\u8BE2\u5DE5\u5177\u3002", "Run in the source directory. MCP provides note tools to AI clients. Read-only mode exposes queries only.")),
      example(cli + " --read-only mcp", L("\u53EA\u8BFB MCP", "Read-only MCP")),
      example(cli + " mcp", L("\u53EF\u7F16\u8F91 MCP", "Read and write MCP")),
      p ? example(cli + " get " + p.id, L("\u8BFB\u53D6\u5F53\u524D\u9875\u9762\u548C\u5757 ID", "Read this page and its block IDs")) : null,
      db ? example(cli + " query " + db, L("\u8BFB\u53D6\u6570\u636E\u5E93", "Query database")) : null,
      example(cli + " openapi", L("\u5BFC\u51FA\u63A5\u53E3\u5B9A\u4E49", "Export API schema")),
      note(L("\u7F16\u8F91\u5DF2\u6709\u5185\u5BB9\u65F6\u8BF7\u4F20\u5165\u6700\u65B0\u7248\u672C\u53F7\u3002\u5220\u9664\u7684\u9875\u9762\u4F1A\u8FDB\u5165\u56DE\u6536\u7AD9\u3002", "Use the current revision to edit existing content. Deleted pages go to Trash."))
    ] : note(L("\u6B64\u5165\u53E3\u7684\u6570\u636E\u7559\u5728\u6D4F\u89C8\u5668\u4E2D\u3002\u53EF\u590D\u5236 Markdown \u7ED9 AI\uFF0C\u6216\u5BFC\u51FA\u5B8C\u6574\u5907\u4EFD\u5E76\u5728\u79C1\u6709\u5165\u53E3\u5BFC\u5165\u540E\u4F7F\u7528 MCP\u3002", "Notes stay in this browser. Copy Markdown into your AI client, or transfer a backup to the private server to use MCP."))
  )], { width: 560 });
}
export {parseCSV, parseImportedNote, safeFilename, setupTransfer, toHTML, toMarkdown}
