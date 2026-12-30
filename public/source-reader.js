// Auto-generated from web/source-reader.ts by ops/web-build.ts. Do not edit directly.
import {block, blockSubtreeEnd, newPage, parseDelimited, uid} from './model.js'
import {parseMarkdown, plain, textHTML} from './rich.js'
import {L} from './ui.js'
const sourceByteLimit = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const trim = (s) => s.replace(/\r\n?/g, "\n").trim();
const oneLine = (s) => s.replace(/\s+/g, " ").trim();
const limit = () => Error(L("\u4E00\u6B21\u6700\u591A\u8BFB\u53D6 2 MB\u30015,000 \u4E2A\u6BB5\u843D\u548C 100 \u4E2A\u6765\u6E90\u3002\u8BF7\u5206\u6279\u5BFC\u5165\u3002", "Import up to 2 MB, 5,000 passages and 100 sources at a time."));
const invalid = () => Error(L("\u6458\u5F55\u683C\u5F0F\u4E0D\u5B8C\u6574\u3002\u8BF7\u68C0\u67E5\u51FA\u5904\u3001\u6458\u5F55\u6B63\u6587\u4E0E\u4F4D\u7F6E\u3002", "Check the source, highlight text and location."));
function bounded(s, max = 512) {
  if (!s || s.length > max || s.includes("\0")) throw invalid();
  return s;
}
function sourceText(raw, tsv = false) {
  if (raw.length > sourceByteLimit || encoder.encode(raw).length > sourceByteLimit) throw limit();
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!tsv) return bounded(text.trim(), sourceByteLimit);
  let first = 0, last = text.length;
  while (first < last && text[first] !== "	" && !text[first].trim()) first++;
  while (last > first && text[last - 1] !== "	" && !text[last - 1].trim()) last--;
  return bounded(text.slice(first, last), sourceByteLimit);
}
function validURL(s) {
  try {
    if (s.length > 4096 || !/^https?:\/\//i.test(s) || /[\u0000-\u0020\\]/.test(s)) return "";
    const u = new URL(s);
    if (u.username || u.password) return "";
    return u.href.length <= 4096 ? u.href : "";
  } catch {
    return "";
  }
}
function sourceURL(url) {
  const value = validURL(url.trim());
  if (!value) throw Error(L("\u8BF7\u586B\u5199\u539F\u59CB\u7F51\u5740\uFF0C\u4F7F\u7528 http \u6216 https \u4E14\u4E0D\u542B\u8D26\u53F7\u5BC6\u7801\u3002", "Enter an HTTP or HTTPS source URL without credentials."));
  return value;
}
function htmlCapture(raw) {
  const tpl = document.createElement("template");
  tpl.innerHTML = raw;
  const doc = tpl.content;
  const first = doc.querySelector("article") || doc.querySelector("main") || doc;
  const candidate = doc.querySelector('link[rel~="canonical"]')?.getAttribute("href") || doc.querySelector('meta[property="og:url"]')?.getAttribute("content") || raw.match(/^SourceURL:(https?:\/\/[^\s]+)/im)?.[1] || "";
  const url = validURL(candidate.trim());
  const parts = [];
  const ignore = /* @__PURE__ */ new Set(["SCRIPT", "NOSCRIPT", "TITLE", "STYLE", "TEMPLATE", "OBJECT", "EMBED", "SVG", "CANVAS", "IFRAME", "FORM", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "OPTION", "NAV", "ASIDE", "FOOTER", "AUDIO", "VIDEO", "IMG", "MATH", "PICTURE", "HEAD", "META", "LINK", "BASE"]);
  const blocks = /* @__PURE__ */ new Set(["P", "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FIGURE", "FIGCAPTION", "PRE", "ADDRESS", "LI", "OL", "UL", "DL", "DT", "DD", "TABLE", "TR", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "HR"]);
  let buffer = "", nodes = 0;
  function take(type) {
    const text = trim(buffer).replace(/[ \t]+/g, " ");
    buffer = "";
    if (!text) return;
    if (parts.length >= 5e3) throw limit();
    parts.push({ key: String(parts.length + 1), type, text });
  }
  function collect(parent, type, depth) {
    if (depth > 96) throw limit();
    for (const child of Array.from(parent.childNodes)) {
      if (++nodes > 1e5) throw limit();
      if (child.nodeType === 3) {
        buffer += (child.nodeValue || "").replace(/\s+/g, " ");
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child, name = el.tagName.toUpperCase();
      if (ignore.has(name) || el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") continue;
      if (name === "BR") {
        buffer += "\n";
        continue;
      }
      if (name === "TD" || name === "TH") buffer += " ";
      const isBlock = blocks.has(name);
      const kind = /^H[1-6]$/.test(name) ? "h" + Math.min(3, Number(name[1])) : name === "BLOCKQUOTE" ? "quote" : name === "LI" ? "bullet" : type;
      if (isBlock) take(type);
      collect(el, kind, depth + 1);
      if (isBlock) take(kind);
    }
  }
  collect(first, "text", 0);
  take("text");
  const title = oneLine(doc.querySelector("title")?.textContent || parts.find((p) => p.type === "h1")?.text || "");
  const warnings = [L("HTML \u4EC5\u4FDD\u7559\u6587\u5B57\u3001\u6807\u9898\u3001\u5217\u8868\u548C\u5F15\u6587\u3002\u4E0D\u4F1A\u52A0\u8F7D\u7F51\u9875\u3001\u56FE\u7247\u6216\u9644\u4EF6\u3002", "HTML keeps text, headings, lists and quotes. No pages, images or attachments are fetched.")];
  if (first !== doc) warnings.push(L("\u53EA\u63D0\u53D6\u6587\u7AE0\u4E3B\u4F53\uFF0C\u8BF7\u6838\u5BF9\u6BB5\u843D\u3002", "Only the main article is included. Check the passages."));
  return { source: { title, url, kind: "article", parts }, warnings };
}
function captureArticle(input, format) {
  const raw = sourceText(input);
  if (format === "html") return htmlCapture(raw);
  const parts = [];
  function add(type, text) {
    const clean = trim(text);
    if (!clean) return;
    if (parts.length >= 5e3) throw limit();
    parts.push({ type, key: String(parts.length + 1), text: clean });
  }
  const warnings = [];
  if (format === "markdown") {
    if (raw.split("\n").length > 16e3 || raw.split("|").length > 2048) throw limit();
    for (const b of parseMarkdown(raw)) {
      if (b.type === "table") {
        for (const row of b.cells || []) add("text", row.map((c) => plain(c)).join(" \xB7 "));
      } else if (b.type === "image") add("text", b.alt || "");
      else if (b.type === "todo") add("bullet", (b.checked ? "\u2611 " : "\u2610 ") + plain(b.html));
      else if (b.type !== "divider") add(b.type === "code" || b.type === "callout" ? "text" : b.type, plain(b.html));
    }
    warnings.push(L("Markdown \u4EC5\u4FDD\u7559\u6587\u5B57\u3001\u6807\u9898\u3001\u5217\u8868\u548C\u5F15\u6587\u3002\u8868\u683C\u6309\u884C\u8F6C\u4E3A\u6587\u5B57\uFF0C\u7701\u7565\u6837\u5F0F\u3001\u94FE\u63A5\u76EE\u6807\u548C\u9644\u4EF6\u3002", "Markdown keeps text, headings, lists and quotes. Tables become text rows. Styles, link targets and attachments are omitted."));
  } else {
    for (const line of raw.split("\n")) add("text", line);
  }
  return { source: { kind: "article", title: parts.find((p) => p.type === "h1")?.text || "", url: "", parts }, warnings };
}
function object(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value;
}
function field(row, ...keys) {
  for (const k of keys) {
    const v = row[k];
    if (v == null || v === "") continue;
    if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
    if (typeof v !== "string") throw invalid();
    return trim(v);
  }
  return "";
}
function csvRows(text, delimiter) {
  if (text.split(delimiter).length > 12e4) throw limit();
  const [names, ...rows] = parseDelimited(text, delimiter);
  const keys = names.map((n) => oneLine(n).toLowerCase().replace(/[ -]+/g, "_"));
  if (keys.length > 100 || new Set(keys).size !== keys.length) throw invalid();
  return rows.filter((v) => v.some((x) => x.trim())).map((row) => {
    if (row.length !== keys.length) throw invalid();
    return Object.fromEntries(keys.map((key, i) => [key, row[i]]));
  });
}
function readHighlights(input, format) {
  const text = sourceText(input, format === "tsv"), warnings = /* @__PURE__ */ new Set();
  let rows;
  if (format === "json") {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw Error(L("\u65E0\u6CD5\u8BFB\u53D6 JSON \u6587\u4EF6\u3002", "Cannot read the JSON file."));
    }
    if (Array.isArray(parsed)) rows = parsed;
    else {
      const doc = object(parsed);
      const list = doc.results ?? doc.items ?? [doc];
      if (!Array.isArray(list)) throw invalid();
      rows = list;
      if (doc.nextPageCursor || doc.next || doc.next_cursor) warnings.add(L("\u8FD8\u6709\u4E0B\u4E00\u6279\u6458\u5F55\u3002\u5BFC\u5165\u4E0B\u4E00\u4EFD\u5BFC\u51FA\u6587\u4EF6\u5373\u53EF\u7EE7\u7EED\u3002", "More highlights are available. Import the next export to continue."));
    }
  } else rows = csvRows(text, format === "csv" ? "," : "	");
  const books = /* @__PURE__ */ new Map();
  let count = 0;
  for (const r of rows) {
    const book = object(r);
    if (book.is_deleted === true || book.deleted === true) {
      warnings.add(deletedWarning());
      continue;
    }
    const entries = book.highlights ?? [book];
    if (!Array.isArray(entries)) throw invalid();
    for (const entry of entries) {
      const row = object(entry);
      if (row.is_deleted === true || row.deleted === true) {
        warnings.add(deletedWarning());
        continue;
      }
      if (++count > 5e3) throw limit();
      const title = bounded(oneLine(field(book, "title", "book_title", "book", "\u4E66\u540D", "\u6807\u9898")));
      const author = oneLine(field(book, "author", "book_author", "\u4F5C\u8005"));
      if (author) bounded(author);
      const rawURL = field(book, "source_url", "url", "\u7F51\u5740", "\u539F\u6587\u94FE\u63A5");
      const url = rawURL ? sourceURL(rawURL) : "";
      const identifier = field(book, "sourceId", "source_id", "user_book_id", "book_id", "isbn", "asin", "amazon_book_id", "\u6765\u6E90\u7F16\u53F7") || (book.highlights ? field(book, "id") : "");
      if (identifier) bounded(identifier);
      if (!identifier && !url && !author) throw Error(L("\u8BF7\u63D0\u4F9B\u6765\u6E90\u7F16\u53F7\u3001\u7F51\u5740\u6216\u4E66\u540D\u4E0E\u4F5C\u8005\uFF0C\u907F\u514D\u540C\u540D\u4E66\u76EE\u6DF7\u6DC6\u3002", "Provide a source ID, URL or title and author to distinguish similar books."));
      if (!identifier && !url) warnings.add(L("\u90E8\u5206\u6765\u6E90\u6309\u4E66\u540D\u548C\u4F5C\u8005\u8BC6\u522B\u3002\u8BF7\u6838\u5BF9\u540C\u540D\u4E66\u76EE\u3002", "Some sources are identified by title and author. Check for duplicate names."));
      const identity = identifier ? "id:" + identifier : url ? "url:" + url : JSON.stringify([title, author]);
      let group = books.get(identity);
      if (!group) {
        if (books.size >= 100) throw limit();
        group = { source: { kind: "highlights", identifier, title, author, url, parts: [] }, passages: /* @__PURE__ */ new Map() };
        books.set(identity, group);
      } else if (group.source.title !== title || group.source.author !== author || group.source.url !== url) throw invalid();
      const body = bounded(field(row, "text", "highlight", "\u6458\u5F55", "\u539F\u6587"), 1e5);
      const loc = oneLine(field(row, "location", "page", "position", "\u4F4D\u7F6E", "\u9875\u7801"));
      if (loc) bounded(loc);
      const mark = field(row, "highlightId", "highlight_id", "id", "\u6458\u5F55\u7F16\u53F7");
      const key = mark ? "id:" + bounded(mark) : loc ? "location:" + bounded(loc) : "text:" + body;
      if (!mark && !loc) warnings.add(L("\u90E8\u5206\u6458\u5F55\u6CA1\u6709\u7F16\u53F7\u6216\u4F4D\u7F6E\u3002\u76F8\u540C\u6587\u5B57\u53EA\u5BFC\u5165\u4E00\u6B21\uFF0C\u6539\u5B57\u5C06\u65B0\u589E\u4E00\u6761\u3002", "Some highlights have no ID or location. Identical text imports once. Corrections add a new item."));
      const note = field(row, "note", "annotation", "\u7B14\u8BB0", "\u6279\u6CE8");
      const highlighted = oneLine(field(row, "highlighted_at", "highlightedAt", "date", "\u6458\u5F55\u65F6\u95F4"));
      if (note) bounded(note, 1e5);
      if (highlighted) bounded(highlighted, 100);
      const part = { type: "quote", key, text: body, location: loc, highlighted, note };
      const seen = group.passages.get(key);
      if (seen) {
        if (JSON.stringify(seen) !== JSON.stringify(part)) throw Error(L("\u540C\u4E00\u4F4D\u7F6E\u6709\u591A\u6761\u4E0D\u540C\u6458\u5F55\uFF0C\u8BF7\u6DFB\u52A0\u552F\u4E00\u7684\u6458\u5F55\u7F16\u53F7\u6216\u5206\u522B\u5BFC\u5165\u3002", "Different highlights share a location. Supply distinct IDs or import in separate batches."));
        continue;
      }
      group.passages.set(key, part);
      group.source.parts.push(part);
    }
  }
  if (!books.size) throw invalid();
  warnings.add(L("\u4FDD\u7559\u4E66\u76EE\u3001\u6458\u5F55\u3001\u4F4D\u7F6E\u3001\u539F\u59CB\u65F6\u95F4\u548C\u6279\u6CE8\u3002\u989C\u8272\u3001\u6807\u7B7E\u548C\u5176\u4ED6\u5B57\u6BB5\u4E0D\u4F1A\u5BFC\u5165\u3002", "Keeps book details, highlights, locations, dates and notes. Colors, tags and other fields are omitted."));
  return { sources: Array.from(books.values(), (g) => g.source), warnings: [...warnings] };
}
function deletedWarning() {
  return L("\u5DF2\u8DF3\u8FC7\u6765\u6E90\u4E2D\u6807\u8BB0\u4E3A\u5220\u9664\u7684\u5185\u5BB9\uFF0C\u672C\u5730\u6458\u5F55\u5C06\u4FDD\u7559\u3002", "Deleted items are skipped. Previous highlights are kept.");
}
const sourceConflict = () => Error(L(
  "\u539F\u6587\u6216\u6279\u6CE8\u9875\u53D1\u751F\u53D8\u5316\u3002\u8BF7\u6838\u5BF9\u6743\u9650\u3001\u9875\u9762\u4F4D\u7F6E\u548C\u56DE\u6536\u7AD9\uFF0C\u518D\u91CD\u65B0\u9884\u89C8\u3002",
  "A source or notes page changed. Check permissions, page location and trash, then preview again."
));
async function digest(value) {
  if (!globalThis.crypto?.subtle) throw Error(L("\u9700\u8981 HTTPS \u6216\u672C\u673A\u73AF\u5883\u624D\u80FD\u6838\u5BF9\u6765\u6E90\u3002", "Use HTTPS or localhost to verify sources."));
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
function sourceKey(scope, source) {
  const identity = source.identifier ? ["id", source.identifier] : source.url ? ["url", sourceURL(source.url)] : ["book", source.author, source.title];
  return digest(["reading-v1", scope, source.kind, identity]);
}
function sourceRole(id, key) {
  const token = key.slice(0, 32);
  return id.startsWith("sn1" + token) ? "notes" : id.startsWith("sv1" + token) ? "version" : null;
}
function previousArticle(page) {
  const [link, meta, ...body] = page.blocks;
  if (!page.locked || link?.type !== "bookmark" || !link.url || !link.name || !meta?.id.startsWith("scmeta") || !body.length || body.some((b) => !b.id.startsWith("scpara"))) throw sourceConflict();
  const parts = body.map((b, i) => ({ key: String(i + 1), type: b.type, text: plain(b.html) }));
  return { source: { kind: "article", title: link.name, url: link.url, parts }, warnings: [] };
}
async function preparePassages(key, source) {
  const rows = [];
  for (let i = 0; i < source.parts.length; i += 64) {
    rows.push(...await Promise.all(source.parts.slice(i, i + 64).map(async (part) => {
      const identity = await digest([key, part.key]);
      const value = await digest([identity, part.type, part.text, part.location || ""]);
      const id = "scpara" + identity.slice(0, 32) + value.slice(0, 32);
      const text = part.location ? part.location + " \xB7 " + part.text : part.text;
      return { part, body: block(part.type, "", { id, html: textHTML(text) }) };
    })));
  }
  return rows;
}
function snapshotDigest(key, notebook, id, blocks) {
  return digest([key, notebook, id, blocks.map((b, i) => [i === 1 ? "" : b.id, b.type, b.html || "", b.url || "", b.name || "", b.emoji || ""])]);
}
function linkTarget(b) {
  const match = b.html?.match(/<a\s[^<>]*?\bhref=["']#\/([a-z0-9]+)\?block=(scpara[a-f0-9]{64})["']/);
  if (!match) throw sourceConflict();
  return { page: match[1], block: match[2] };
}
async function verifyVersions(key, notebook, versions) {
  const first = /* @__PURE__ */ new Map(), byHash = /* @__PURE__ */ new Map();
  const known = /* @__PURE__ */ new Set(), cited = /* @__PURE__ */ new Set();
  const referenced = /* @__PURE__ */ new Set();
  const blocks = /* @__PURE__ */ new Map();
  for (const version of versions) {
    const [link, meta, ...body] = version.blocks;
    if (!version.locked || !link || !meta || !body.length || !/^sclink[a-f0-9]{64}$/.test(link.id) || meta.id !== "scmeta" + await snapshotDigest(key, notebook.id, version.id, version.blocks)) throw sourceConflict();
    if (byHash.has(link.id)) throw sourceConflict();
    byHash.set(link.id, version);
    const ids = /* @__PURE__ */ new Set();
    blocks.set(version.id, ids);
    for (const b of body) {
      if (!/^scpara[a-f0-9]{64}$/.test(b.id) || ids.has(b.id)) throw sourceConflict();
      ids.add(b.id);
      first.set(b.id, { page: version, body: b });
      known.add(b.id.slice(0, 38));
    }
  }
  for (const b of notebook.blocks) {
    if (!/^sccite[a-f0-9]{64}$/.test(b.id)) continue;
    const link = linkTarget(b);
    if (!blocks.get(link.page)?.has(link.block)) throw sourceConflict();
    referenced.add(link.page);
    cited.add(link.page + "/" + link.block);
  }
  if (referenced.size !== versions.length) throw sourceConflict();
  return { first, known, cited, versions: byHash };
}
async function versionPage(source, key, notebook, sequence, rows, hash) {
  const id = "sv1" + key.slice(0, 32) + uid();
  const title = source.title + " \xB7 v" + sequence;
  const label = [source.title, source.author, source.identifier].filter(Boolean).join(" \xB7 ");
  const link = source.url ? block("bookmark", "", { id: "sclink" + hash, url: sourceURL(source.url), name: label }) : block("text", label, { id: "sclink" + hash });
  const stamp = (/* @__PURE__ */ new Date()).toISOString();
  const meta = block("callout", "v" + sequence + " \xB7 " + stamp + " \xB7 " + hash.slice(0, 12), { emoji: source.kind === "article" ? "\u{1F553}" : "\u{1F4DA}" });
  const blocks = [link, meta, ...rows.map((row) => row.body)];
  meta.id = "scmeta" + await snapshotDigest(key, notebook, id, blocks);
  return newPage(title, null, { id, icon: source.kind === "article" ? "\u{1F4C4}" : "\u{1F4D6}", locked: true, blocks });
}
async function planSource(source, key, pages, citation) {
  if (!source.parts.length) throw Error(L("\u8BF7\u63D0\u4F9B\u81F3\u5C11\u4E00\u6BB5\u6B63\u6587\u3002", "Include at least one passage."));
  if (source.kind === "article") sourceURL(source.url);
  bounded(source.title);
  const notes = pages.filter((p) => sourceRole(p.id, key) === "notes");
  const versions = pages.filter((p) => sourceRole(p.id, key) === "version");
  if (notes.length > 1 || !!notes.length !== !!versions.length || notes.length + versions.length !== pages.length || pages.some((p) => p.parent || p.db || p.database || p.template || p.trash)) throw sourceConflict();
  const id = notes[0]?.id || "sn1" + key.slice(0, 32) + uid();
  const stamp = "sclog" + await digest([key, id]);
  if (notes[0] && (notes[0].locked || notes[0].blocks[0]?.id !== stamp)) throw sourceConflict();
  const notebook = notes[0] || newPage(source.title + L(" \xB7 \u6279\u6CE8", " \xB7 Notes"), null, { id, icon: "\u270D\uFE0F", blocks: [
    block("callout", L("\u70B9\u51FB\u6BB5\u843D\u94FE\u63A5\u53EF\u67E5\u770B\u5BF9\u5E94\u7248\u672C\u7684\u539F\u6587\u3002\u4E0B\u65B9\u53EF\u4EE5\u81EA\u7531\u6279\u6CE8\u3002", "Open a citation to read that version. Add your own notes below."), { id: stamp, emoji: "\u{1F516}" })
  ] });
  const old = await verifyVersions(key, notebook, versions);
  const parts = await preparePassages(key, source);
  const article = source.kind === "article";
  const selected = citation?.index ?? 0;
  if (!parts[selected]) throw invalid();
  const changed = article ? parts : parts.filter((row) => !old.first.has(row.body.id));
  const versionHash = await digest(changed.map((row) => row.body.id));
  const prior = article ? old.versions.get("sclink" + versionHash) : void 0;
  const snapshot = !prior && changed.length ? await versionPage(source, key, id, versions.length + 1, changed, versionHash) : void 0;
  const corrections = snapshot ? changed.filter((row) => old.known.has(row.body.id.slice(0, 38))).length : 0;
  const sections = [];
  let opening;
  let citations = 0;
  const ids = new Set(notebook.blocks.map((b) => b.id));
  for (const row of article ? [parts[selected]] : parts) {
    const target = article ? prior || snapshot : old.first.get(row.body.id)?.page || snapshot;
    if (!target) throw sourceConflict();
    const bid = row.body.id;
    const note = article ? citation?.note.trim() || "" : row.part.note || "";
    const copy = article ? !!citation?.copy : true;
    const link = target.id + "/" + bid;
    opening ??= { page: target.id, block: bid };
    const cid = "sccite" + await digest([id, link, article ? note : "", copy]);
    if (ids.has(cid) || !copy && !note && old.cited.has(link)) continue;
    const location = article ? L("\u7B2C " + (selected + 1) + " \u6BB5", "Paragraph " + (selected + 1)) : row.part.location || "";
    const caption = [location, row.part.highlighted].filter(Boolean).join(" \xB7 ");
    const html = '<a href="#/' + target.id + "?block=" + bid + '" class="mention" data-ref="' + target.id + '">' + textHTML(target.title) + "</a>" + (caption ? " \xB7 " + textHTML(caption) : "");
    sections.push(block("text", "", { id: cid, html }));
    if (copy) sections.push(block("quote", "", { html: textHTML(row.part.text) }));
    sections.push(block("text", "", { html: textHTML(note) }));
    citations++;
  }
  if (!opening) throw invalid();
  const { blocks } = notebook;
  let insertAt = blockSubtreeEnd(blocks, 0);
  if (blocks[0].columns) while (blocks[insertAt]?.columns === blocks[0].columns) insertAt = blockSubtreeEnd(blocks, insertAt);
  const result = sections.length ? { ...notebook, blocks: [...blocks.slice(0, insertAt), ...sections, ...blocks.slice(insertAt)] } : notebook;
  return {
    notebook: result,
    insertAt,
    snapshot,
    opening,
    citations,
    corrections,
    additions: snapshot ? changed.length - corrections : 0,
    seen: snapshot ? parts.length - changed.length : parts.length
  };
}
export {captureArticle, planSource, previousArticle, readHighlights, sourceByteLimit, sourceConflict, sourceKey, sourceRole, sourceURL}
