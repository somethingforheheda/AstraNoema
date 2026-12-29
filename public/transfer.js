// Auto-generated from web/transfer.ts by ops/web-build.ts. Do not edit directly.
import {codeSpan, encodeTableCell} from './markdown-inline.js'
import {pageFont} from './page-fonts.js'
import {cancelUpload} from './storage.js'
import {S, sessionOwner, activeWorkspaceName, title, change, replaceWorkspace, exportAll, flush, pageURL, hasPageAccess, editablePageTarget, afterPageSave} from './state.js'
import {importFingerprint, openReceipt} from './import-receipt.js'
import {openSourceImport} from './source-import.js'
import {openCalendarImport} from './calendar-import.js'
import {clone, col, createDB, block, newPage, row, types, readOnly, display, visibleCols, delimited, setCell, query, trashed, safeURL, pages, validateDoc, markdownFence} from './model.js'
import {plain, cleanHTML, parseMarkdown} from './rich.js'
import {$, h, div, span, btn, ib, icon, item, field, label, line, note, input, select, toggle, modal, modalHead, closeModal, promptEdit, pickFiles, toast, L, download, fail, grow, copyText, sizeText, pref} from './ui.js'
import {uniqueName, typeName} from './properties.js'
import {readZip, writeZip, directoryFiles} from './archive.js'
import {prepareMigration, saveMigration, exportEntries, parseCSVTable, inferCSVColumnType, parseCSVCellValue, formatSafeCSV} from './migration.js'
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
  return { ...ctx, db, p, b, v, cols: visibleCols(db, v), rows: query(S.doc, db, v, ctx?.search || "") };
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
function toMarkdown(p, options = {}) {
  const out = ["# " + title(p)];
  if (!options.archive) out.push("");
  const doc = options.doc || S.doc;
  if (p.db && doc && !options.relativePage) {
    const record = { ...p, db: p.db };
    for (const c of doc.dbs[p.db]?.columns.slice(1) || []) out.push("- **" + c.name + "** " + display(doc, record, c));
  }
  let n = 0, previousText = false, previousTable = false;
  for (const b of p.blocks) {
    const txt = md(b.html || "", options), pad = "  ".repeat(b.depth || 0);
    if (b.type !== "number") n = 0;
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
        raw = ++n + ". " + txt;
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
      case "bookmark":
        raw = b.url ? "[" + (b.name || b.url) + "](" + b.url + ")" : b.name || "";
        break;
      case "image":
      case "video":
      case "audio":
      case "file": {
        const m = b.media;
        if (m) {
          const href = options.media ? options.media(m) : m.url || (m.asset ? S.store?.private ? location.origin + pathPrefix() + "/api/assets/" + m.asset : "attachment:" + m.asset : "");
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
      const indent = b.type === "number" ? " ".repeat(String(n).length + 2) : "  ";
      raw = raw.replaceAll("\n", "  \n" + pad + indent);
    } else if ((options.archive || b.type === "text") && b.type !== "code" && b.type !== "table") {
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
  for (const row2 of Object.values(doc.pages)) {
    if (!row2?.parent || row2.db || row2.template || row2.trash) continue;
    let group = children.get(row2.parent);
    if (!group) children.set(row2.parent, group = []);
    group.push(row2);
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
function htmlTable(rows, rawHTML = false) {
  if (!rows.length) return "";
  const fmt = (v) => rawHTML ? cleanHTML(v || "") : escHTML(v);
  const head = "<thead><tr>" + rows[0].map((v) => "<th>" + fmt(v) + "</th>").join("") + "</tr></thead>";
  const body = "<tbody>" + rows.slice(1).map((r) => "<tr>" + r.map((v) => "<td>" + fmt(v) + "</td>").join("") + "</tr>").join("") + "</tbody>";
  return "<table>" + head + body + "</table>";
}
function mediaHref(m) {
  if (!m) return "";
  if (m.url) return safeURL(m.url) || m.url;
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
    let numIdx = 0;
    for (const b of blocks) {
      if (b.type !== "number") numIdx = 0;
      const html = cleanHTML(b.html || "");
      const indent = b.depth ? ' style="margin-left:' + b.depth * 20 + 'px"' : "";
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
          out.push('<div class="bullet"' + indent + ">" + ++numIdx + ". " + html + "</div>");
          break;
        case "toggle":
          out.push('<details open class="toggle"' + indent + "><summary>" + html + "</summary></details>");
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
          out.push("<pre><code>" + escHTML(plain(b.html || "")) + "</code></pre>");
          break;
        case "table":
          out.push(htmlTable(b.cells || [], true));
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
    }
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
  const css = ':root{color-scheme:light dark}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:820px;margin:40px auto;padding:0 24px;line-height:1.7;color:#1f2328;background:#fff}@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#191919}blockquote,.callout,pre{background:#242424}th,td{border-color:#333}}h1,h2,h3{line-height:1.3}blockquote{border-left:3px solid #888;margin:12px 0;padding:6px 14px;background:#f6f8fa}.callout{padding:12px 14px;border-radius:8px;background:#f6f8fa;margin:12px 0}pre{padding:12px 14px;border-radius:8px;overflow:auto;background:#f6f8fa}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #d0d7de;padding:7px 10px;text-align:left}img{max-width:100%;border-radius:8px}figcaption{font-size:13px;color:#666;margin-top:4px}.subpage{margin-top:40px;padding-top:24px;border-top:1px solid #d0d7de}.todo{display:flex;gap:8px;align-items:center;margin:4px 0}.toggle{margin:6px 0}.page-ref a,.attachment a{color:#2f81f7;text-decoration:none}.page-ref a:hover,.attachment a:hover{text-decoration:underline}.columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin:12px 0}.columns-3{grid-template-columns:repeat(3,minmax(0,1fr))}@media(max-width:680px){.columns,.columns-3{grid-template-columns:1fr!important}}span[data-bl-equation="1"]{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 5px;border-radius:4px;background:rgba(128,128,128,.12)}';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escHTML(title(p)) + "</title><style>" + css + fontCSS + "</style></head><body>" + sections.join("\n") + "</body></html>";
}
function toMarkdownBundle(p, includeSubpages = false) {
  if (!includeSubpages) return toMarkdown(p);
  const subs = collectSubpages(p);
  if (!subs.length) return toMarkdown(p);
  return [toMarkdown(p), ...subs.map((sub) => "---\n\n" + toMarkdown(sub))].join("\n\n");
}
function exportCSV(ctx) {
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
  const dbs = p.blocks.filter((b) => b.type === "database" && Boolean(b.db && doc?.dbs[b.db]));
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
function parseCSV(text, file) {
  if (typeof text !== "string") throw new TransferError("corrupt-source", L("CSV \u5185\u5BB9\u5FC5\u987B\u662F\u6587\u672C", "CSV content must be text"));
  if (text.includes("\0")) throw new TransferError("corrupt-source", L("CSV \u6587\u4EF6\u5305\u542B\u4E8C\u8FDB\u5236\u63A7\u5236\u5B57\u7B26\uFF0C\u65E0\u6CD5\u5BFC\u5165", "CSV contains binary null bytes"));
  const parsed = parseCSVTable(text, file?.name || "", L("\u5217 ", "Column "), L("\u8868\u683C\u4E3A\u7A7A", "Empty table"));
  return { top: parsed.top, rows: parsed.rows.filter((r) => r.some((v) => String(v || "").trim())) };
}
function canMergeCSV({ p, b, db }) {
  const { team, doc } = S, source = doc?.pages[db.page], host = doc?.pages[p.id];
  const block2 = host?.blocks.find((item2) => item2.id === b.id);
  if (!doc || !source || !host || doc.dbs[db.id] !== db || db.trash || trashed(doc, source) || trashed(doc, host) || block2?.type !== "database" || block2.db !== db.id || !!block2.linked !== !!b.linked || !block2.linked && source !== host) return false;
  if (!team) return !source.locked && !db.locked;
  if (team.ended || team.paused || team.public || team.role(host) < 1) return false;
  const role = team.info.dbRoles[db.id] ?? team.role(source);
  return (team.canEdit(source) || team.role(source) === 3) && role >= 3 && (!db.locked || role === 5);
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
  return () => {
    if (S.team !== team || S.store !== store || S.doc !== doc || team?.ended || team?.paused || team?.public || team?.info.user.id !== user || team?.info.workspace?.id !== workspace) return false;
    if (!ctx) return !team || team.info.canCreate;
    return S.pageId === pageId && S.peekId === peekId && source === doc?.pages[ctx.db.page] && canMergeCSV(ctx);
  };
}
function csvDialog(file, text, ctx, current) {
  requireImportReady();
  const stale = () => toast(L("\u5DE5\u4F5C\u533A\u3001\u76EE\u6807\u6570\u636E\u5E93\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u5165\u3002", "The workspace, database or permissions changed. Reopen the import."));
  const initialDoc = S.doc;
  if (!current() || !initialDoc) return stale();
  const { top, rows } = parseCSV(text, file);
  const db = ctx?.db;
  const people = S.team?.info?.people || [];
  const allowNew = csvSchemaWritable(db);
  const shapes = new Map(db?.columns.map((c) => [c.id, c.type]) || []);
  const editableCols = db ? db.columns.filter((c) => csvWritable(db, c)) : [];
  const titleCol = editableCols.find((c) => c.type === "title");
  const hasExplicitTitleMatch = !!(titleCol && top.some((name) => name === titleCol.name));
  const claimed = /* @__PURE__ */ new Set();
  const fields = top.map((name, i) => {
    const known = editableCols.find((c) => c.name === name && !claimed.has(c.id));
    let target = known?.id || "";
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
  const controls = div("csv-fields");
  function draw() {
    controls.replaceChildren(...fields.map((f, i) => {
      const name = input(f.name, L("\u540D\u79F0", "Name"), (v) => {
        f.name = v;
      });
      const kind = select((!db && !i ? ["title"] : typesList).map((k) => [k, typeName(k), { icon: typeMeta[k]?.[2] }]), f.type, (next) => {
        f.type = next;
      }, "input", { label: L("\u5217\u7C7B\u578B", "Column type") + " \xB7 " + f.name });
      const mapping = db ? select([...allowNew ? [["", L("\u65B0\u5EFA\u5217", "New property")]] : [], ["skip", L("\u8DF3\u8FC7", "Skip")], ...editableCols.map((c) => [c.id, c.name, { icon: typeMeta[c.type]?.[2] }])], f.target, (id) => {
        f.target = id;
        draw();
      }, "input", { label: L("\u5BFC\u5165\u5230", "Import into") + " \xB7 " + f.name }) : null;
      return div("row", name, mapping, !f.target ? kind : null);
    }));
  }
  function run() {
    if ($("#dialog .modal") !== dialog) return;
    if (!current()) return stale();
    const add = allowNew && csvSchemaWritable(db);
    if (db && fields.some((f) => {
      if (!f.target) return !add;
      if (f.target === "skip") return false;
      const col2 = db.columns.find((c) => c.id === f.target);
      return !col2 || !editableCols.includes(col2) || !csvWritable(db, col2) || shapes.get(f.target) !== col2.type;
    })) return stale();
    const mapped = fields.map((f) => f.target).filter((id) => id && id !== "skip");
    if (new Set(mapped).size !== mapped.length) return toast(L("\u8BF7\u5C06\u5404\u5217\u6620\u5C04\u5230\u4E0D\u540C\u7684\u5C5E\u6027", "Choose a different property for each column"));
    if (fields.every((f) => f.target === "skip")) return toast(L("\u8BF7\u81F3\u5C11\u5BFC\u5165\u4E00\u5217", "Choose at least one column"));
    let target, applied = false;
    change(L("\u5BFC\u5165 CSV", "Import CSV"), () => {
      const doc = S.doc;
      if (!doc) return;
      let table = db;
      if (!table) {
        const created = newPage((file.name || "").replace(/\.[^.]*$/, ""), null, { database: true, full: true });
        target = created;
        doc.pages[created.id] = created;
        const dbBlock = createDB(doc, created, created.title, []);
        created.blocks = [dbBlock];
        table = dbBlock.db ? doc.dbs[dbBlock.db] : void 0;
      }
      if (!table) return;
      const mapping = fields.map((f, i) => {
        if (f.target === "skip") return null;
        if (f.target) return table.columns.find((c) => c.id === f.target) || null;
        const newCol = col(!db && !i ? "title" : f.type === "title" ? "text" : f.type, uniqueName(table, f.name || top[i]));
        table.columns.push(newCol);
        return newCol;
      });
      const protectedIds = db && S.team ? S.team.info.readOnly[db.id] || [] : [];
      for (const cells of rows) {
        const p = row(doc, table);
        for (const id of protectedIds) delete p.props[id];
        cells.forEach((v, i) => {
          if (!S.doc || !mapping[i]) return;
          setCell(S.doc, p, mapping[i], parseCSVCellValue(S.doc, mapping[i], v, { people: S.team?.info.people || [], add }));
        });
      }
      applied = true;
    }, !!ctx, null);
    if (!applied) return;
    closeModal();
    if (target) S.navigate(target);
    toast(L("\u5BFC\u5165\u4E86 ", "Imported ") + rows.length + L(" \u6761\u8BB0\u5F55", " pages"));
  }
  draw();
  const dialog = modal([
    modalHead((db ? L("\u5408\u5E76 CSV", "Merge CSV") : L("\u5BFC\u5165\u6570\u636E\u5E93", "Import database")) + " \xB7 " + rows.length + L(" \u884C", " rows")),
    div("modal-body stack", note(L("\u7B2C\u4E00\u884C\u7528\u4F5C\u5217\u540D\u3002\u68C0\u67E5\u5217\u7C7B\u578B\u540E\u5BFC\u5165\u3002", "First row is used for headers. Check each type before importing.")), controls),
    div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), btn(null, L("\u5BFC\u5165", "Import"), run, "btn primary"))
  ], { width: 540 });
}
async function chooseCSV(ctx) {
  try {
    requireImportReady();
  } catch (e) {
    reportTransferError(e);
    return;
  }
  const current = csvTarget(ctx);
  if (!current()) return toast(L("\u5F53\u524D\u6CA1\u6709\u5BFC\u5165\u6743\u9650", "Import is not available"));
  const [file] = await pickFiles(".csv,.tsv");
  if (!file) return;
  try {
    const maxBytes = Number(S.store?.config?.maxDocument) || DEFAULT_TEXT_MAX;
    csvDialog(file, await readUtf8Text(validateImportFile(file, "csv", { maxBytes }), file.name, maxBytes), ctx, current);
  } catch (e) {
    reportTransferError(e);
  }
}
function importTarget() {
  const team = S.team, store = S.store, actor = team?.info.user.id, workspace = team?.info.workspace?.id;
  const check = () => {
    if (store !== S.store || team !== S.team || team?.ended || team?.paused || team?.info.user.id !== actor || team?.info.workspace?.id !== workspace)
      throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
    requireImportReady();
    if (team?.public) throw Error(L("\u5F53\u524D\u8D26\u53F7\u6CA1\u6709\u65B0\u5EFA\u9875\u9762\u6743\u9650", "You do not have permission to create pages"));
    if (S.team && !S.team.canNew(null)) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
  };
  check();
  return check;
}
async function importReceipt(kind, files, check, signal, progress) {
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
  return openReceipt(context, id);
}
async function confirmNewImport(receipt, check) {
  const prior = receipt?.previous;
  if (!receipt || !prior || prior.phase === "preparing") return true;
  const known = await receipt.targets();
  check();
  const target = (id) => {
    const doc = S.doc;
    const p = doc && Object.hasOwn(doc.pages, id) && doc.pages[id];
    return p && !p.template && !trashed(doc, p) && hasPageAccess(p) ? p : null;
  };
  const available = [...new Set(known)].filter((id) => target(id));
  const existing = target(prior.root) || target(available[0]);
  const heading = existing ? L("\u5DF2\u5BFC\u5165\u8FD9\u6279\u6587\u4EF6", "Already imported") : prior.phase === "submitted" ? L("\u4E0A\u6B21\u63D0\u4EA4\u8FD8\u9700\u6838\u5BF9", "Check the previous import") : L("\u4E0A\u6B21\u5BFC\u5165\u7684\u9875\u9762\u5DF2\u4E0D\u53EF\u7528", "Previous import unavailable");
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
        div("modal-body", existing ? note(available.length ? L("\u627E\u5230\u4E86 " + available.length + " \u4E2A\u6587\u4EF6\u5BF9\u5E94\u7684\u9875\u9762\u3002\u6253\u5F00\u539F\u9875\u53EF\u4FDD\u7559\u540E\u7EED\u7F16\u8F91\u3002", "Located pages for " + available.length + " files. Open the original to keep your edits.") : L("\u6253\u5F00\u539F\u9875\u53EF\u4FDD\u7559\u540E\u7EED\u7F16\u8F91\u3002", "Open the original to keep your edits.")) : note(L("\u8BF7\u5148\u786E\u8BA4\u540C\u6B65\u72B6\u6001\u548C\u56DE\u6536\u7AD9\u3002\u53E6\u5B58\u4E00\u4EFD\u4F1A\u521B\u5EFA\u65B0\u7684\u72EC\u7ACB\u9875\u9762\u3002", "Check sync and trash first. Saving a copy creates new pages."))),
        div(
          "modal-foot",
          btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn subtle"),
          grow(),
          btn(null, L("\u53E6\u5B58\u4E00\u4EFD", "Import another copy"), () => {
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
  if (!Array.isArray(files) || !files.length) return;
  const maxDoc = Number(S.store?.config?.maxDocument) || 0, maxSingle = maxDoc || DEFAULT_TEXT_MAX;
  let totalBytes = 0;
  const validated = files.map((file) => {
    const v = validateImportFile(file, "md", { maxBytes: maxSingle });
    if (maxDoc && (totalBytes += v.size) > maxDoc) throw new TransferError("limit", L("\u6240\u9009\u6587\u4EF6\u603B\u5927\u5C0F\u8D85\u8FC7\u5DE5\u4F5C\u533A\u5BB9\u91CF\u9650\u5236", "Selected files exceed workspace size limit"));
    return v;
  });
  const notes = await Promise.all(validated.map(async (file) => {
    const parsed = parseImportedNote(await readUtf8Text(file, file.name || "", maxSingle), file.name || "");
    const p = newPage(parsed.title, null, { full: !!pref.defaultFull, small: !!pref.defaultSmall });
    p.blocks = parseMarkdown(parsed.body, /\.txt$/i.test(file.name || "") ? "lines" : "markdown");
    if (!p.blocks.length) p.blocks = [block()];
    return p;
  }));
  if (!notes.length) return;
  const receipt = files.length > 1 ? await importReceipt("notes", files, check) : void 0;
  check();
  if (!await confirmNewImport(receipt, check)) return;
  const add = async () => {
    check();
    const ids = notes.map((n) => n.id);
    checkImportPages(ids);
    await receipt?.prepare(notes[0].id);
    check();
    await receipt?.submitted(notes.map((p, i) => ({ name: files[i].name, id: p.id })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map((row2) => row2.id));
    check();
    checkImportPages(ids);
    change(L("\u5BFC\u5165\u7B14\u8BB0", "Import notes"), () => {
      const doc = S.doc;
      if (!doc) return;
      for (const p of notes) doc.pages[p.id] = p;
      if (!doc.home) doc.home = notes[0].id;
    }, false, null);
    if (!ids.every((id) => S.doc?.pages[id])) return;
    S.navigate(notes[0]);
    await flush();
    check();
    if (receipt && S.status === "saved" && ids.every((id) => S.base?.pages[id])) await receipt.committed();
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
    const check = importTarget();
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
    const max = S.store?.config?.maxDocument;
    if (max && new Blob([JSON.stringify(S.doc), JSON.stringify(plan.doc)]).size > max - 1024) {
      throw new TransferError("limit", L("\u6587\u5B57\u548C\u8868\u683C\u8D85\u8FC7\u5F53\u524D\u5DE5\u4F5C\u533A\u5BB9\u91CF\uFF0C\u8BF7\u62C6\u6210\u51E0\u6B21\u5BFC\u5165\u6216\u8C03\u6574\u5143\u6570\u636E\u4E0A\u9650\u3002", "The combined notes exceed the workspace metadata limit. Adjust the limit or reduce the selection."));
    }
    const add = async () => {
      check();
      const free = () => checkImportPages(Object.keys(plan.doc.pages), Object.keys(plan.doc.dbs));
      free();
      await receipt?.prepare(plan.root.id);
      check();
      plan.root.title = name.value.trim() || plan.root.title;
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
      if (!S.doc?.pages[plan.root.id]) return;
      S.navigate(plan.root);
      await flush();
      check();
      if (S.status !== "saved" || !S.base?.pages[plan.root.id])
        throw Error(L("\u5C1A\u672A\u786E\u8BA4\u5BFC\u5165\uFF0C\u8BF7\u68C0\u67E5\u540C\u6B65\u72B6\u6001", "Import not confirmed. Check your sync status."));
      await receipt?.committed();
      check();
      toast(warnings.length ? L("\u5DF2\u6DFB\u52A0\u5230\u65B0\u9875\u9762\uFF08\u542B " + warnings.length + " \u9879\u964D\u7EA7\u63D0\u793A\uFF0C\u53EF\u64A4\u9500\u672C\u6B21\u5BFC\u5165\uFF09", "Added with " + warnings.length + " warnings.") : L("\u5DF2\u6DFB\u52A0\u5230\u65B0\u9875\u9762\uFF0C\u53EF\u64A4\u9500\u672C\u6B21\u5BFC\u5165", "Added as a new page. You can undo this import."));
    };
    const save = async () => {
      if ($("#dialog .modal") !== dialog) return;
      closeModal();
      try {
        if (receipt) await receipt.exclusive(add);
        else await add();
      } catch (e) {
        const info = classifyTransferError(e);
        if (receipt?.previous?.phase === "preparing" && receipt.previous.completed) {
          toast((info.abort ? "" : info.message + " ") + L("\u8FDB\u5EA6\u5DF2\u4FDD\u7559\uFF0C\u91CD\u65B0\u9009\u62E9\u76F8\u540C\u7684\u6587\u4EF6\u5373\u53EF\u7EE7\u7EED", "Select the same files to resume"), null, null, 6e3);
        } else if (!info.abort) fail(Error(info.message));
      }
    };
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
        plan.root.columnLayout ? note(L("\u5DF2\u8BFB\u53D6\u5206\u680F\u5E03\u5C40\u3001\u9875\u9762\u56FE\u6807\u548C\u6570\u636E\u5E93\u89C6\u56FE\u3002", "Column layout, icons and database views loaded.")) : plan.notes > 1 ? note(L("\u6309\u76EE\u5F55\u8FD8\u539F\u9875\u9762\u5C42\u7EA7\u3002\u666E\u901A Markdown \u5BFC\u51FA\u4E0D\u5305\u542B\u539F\u59CB\u5C01\u9762\u3001\u5206\u680F\u548C\u89C6\u56FE\u8BBE\u7F6E\u3002", "Folders restore the page hierarchy. Plain Markdown omits cover, column and view settings.")) : null,
        plan.unresolved ? note(plan.unresolved + L(" \u4E2A\u672C\u5730\u94FE\u63A5\u627E\u4E0D\u5230\u6587\u4EF6\uFF0C\u5C06\u4FDD\u7559\u539F\u6587\u3002", " unresolved local links will remain as text.")) : null,
        plan.separateRecordNotes ? note(plan.separateRecordNotes + L(" \u4EFD\u6B63\u6587\u65E0\u6CD5\u533A\u5206\u5BF9\u5E94\u7684\u540C\u540D\u8BB0\u5F55\uFF0C\u5C06\u4FDD\u7559\u4E3A\u72EC\u7ACB\u9875\u9762\u3002", " record notes have ambiguous titles and will be kept as separate pages.")) : null,
        ...warningNotes(warnings),
        line(),
        note(S.store?.private ? L("\u70B9\u51FB\u300C\u5BFC\u5165\u300D\u540E\uFF0C\u9875\u9762\u548C\u5F15\u7528\u7684\u6587\u4EF6\u4F1A\u4FDD\u5B58\u5230\u79C1\u6709\u670D\u52A1\u5668\u3002", "Import saves the pages and referenced files on your private server.") : L("\u9875\u9762\u548C\u5F15\u7528\u7684\u6587\u4EF6\u4F1A\u4FDD\u5B58\u5728\u5F53\u524D\u6D4F\u89C8\u5668\u4E2D\u3002", "Pages and referenced files will be saved in this browser."))
      ),
      div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), btn(null, resume ? L("\u7EE7\u7EED\u5BFC\u5165", "Resume import") : L("\u5BFC\u5165", "Import"), save, "btn primary"))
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
      csvDialog(csv, await readUtf8Text(validateImportFile(csv, "csv", { maxBytes }), csv.name, maxBytes), null, current);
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
