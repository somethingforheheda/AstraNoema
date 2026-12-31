// Auto-generated from web/migration.ts by ops/web-build.ts. Do not edit directly.
import {workspace, newPage, block, createDB, col, row, delimited, inferType, normalizeDateText, parseCell, setCell, escapeText, validateDoc, uid, newView, colors, importedCaption, trashed, markdownFence, safeURL} from './model.js'
import {filePath, textCRC32} from './archive.js'
const directory = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const base = (path) => path.split("/").at(-1) ?? "";
const stem = (path) => path.replace(/\.[^./]+$/, "").replace(/([a-f0-9]{32})_all$/i, "$1");
const displayName = (name) => name.replace(/(?:\s+|^)(?:boundless-)?[a-f0-9]{32}(?:_all)?$/i, "").trim() || name;
const archiveKey = (path) => base(stem(path)).match(/\sboundless-([a-f0-9]{32})$/i)?.[1] || "";
const isBoundlessExport = (path) => !!archiveKey(path);
function archiveRecordIndex(input) {
  const result = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return result;
  const valid = (key) => typeof key === "string" && /^[a-f0-9]{32}$/.test(key);
  const positions = (a, limit) => Array.isArray(a) && a.every((v, i) => Number.isSafeInteger(v) && v >= 0 && v < limit && (!i || a[i - 1] < v));
  for (const [key, entry] of Object.entries(input)) {
    if (!valid(key) || !entry || typeof entry !== "object") continue;
    const { title, rows, csv } = entry;
    if (typeof title !== "number" || !Number.isSafeInteger(title) || title < 0 || !Array.isArray(rows) || !rows.every(valid) || new Set(rows).size !== rows.length) continue;
    result[key] = { title, rows };
    if (csv && Number.isSafeInteger(csv.width) && csv.width > title && Number.isSafeInteger(csv.crc) && csv.crc >= 0 && csv.crc <= 4294967295 && positions(csv.protected, rows.length * csv.width)) {
      result[key].csv = { width: csv.width, crc: csv.crc, protected: csv.protected };
      if (positions(csv.headers, csv.width)) result[key].csv.headers = csv.headers;
    }
  }
  return result;
}
const markdownDepth = (line) => Math.min(8, Math.floor((line.match(/^\s*/)?.[0] ?? "").replace(/\t/g, "  ").length / 2));
const ext = (path) => (path.split(".").at(-1) ?? "").toLowerCase();
const mediaTypes = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  pdf: "application/pdf"
};
function relativePath(source, target) {
  const from = directory(source).split("/").filter(Boolean), to = target.split("/");
  while (from.length && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return "../".repeat(from.length) + to.map((x) => encodeURIComponent(x).replaceAll("(", "%28").replaceAll(")", "%29")).join("/");
}
function resolveLink(source, link) {
  const name = link.trim().replace(/^<|>$/g, "").split(/[?#]/)[0];
  if (!name || /^([a-z][a-z\d+.-]*:|\/|\\)/i.test(name)) return "";
  try {
    const parts = directory(source).split("/").filter(Boolean);
    const decoded = name.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
    if (!decoded || /^([a-z][a-z\d+.-]*:|\/|\\)/i.test(decoded)) return "";
    for (const item of decoded.split(/[\\/]/)) {
      if (!item || item === ".") continue;
      if (item === "..") {
        if (!parts.length) return "";
        parts.pop();
      } else parts.push(item);
    }
    return filePath(parts.join("/"));
  } catch {
    return "";
  }
}
function ensureActive(signal) {
  if (signal?.aborted) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
}
const notionId = (path) => base(stem(path)).match(/(?:^|\s)([a-f0-9]{32})$/i)?.[1];
const folderName = (path) => stem(path).replace(/\s+[a-f0-9]{32}$/i, "");
function tableViews(db, settings) {
  if (!Array.isArray(settings?.views)) return [];
  const field = (name) => name === void 0 ? void 0 : db.columns.find((c) => c.name === name)?.id;
  return settings.views.filter((v) => v.type === "table" && typeof v.name === "string").map((v) => {
    const view = newView("table", v.name);
    view.wrapAll = v.wrapAll === true;
    view.compactTitle = v.compactTitle === true;
    const columnOrder = (v.displayProperties || []).map(field).filter((id) => Boolean(id));
    view.columnOrder = columnOrder;
    if (columnOrder.length) view.hidden = db.columns.filter((c) => c.type !== "title" && !columnOrder.includes(c.id)).map((c) => c.id);
    const widths = view.widths || (view.widths = {});
    for (const [name, width] of Object.entries(v.columnWidths || {})) {
      const id = field(name);
      if (id && typeof width === "number" && Number.isFinite(width)) widths[id] = Math.max(82, Math.min(1e3, width));
    }
    const sorts = view.sorts || (view.sorts = []);
    for (const s of v.sorts || []) {
      const id = field(s.property);
      if (id) sorts.push({ col: id, desc: s.direction === "descending" });
    }
    const filters = view.filters || (view.filters = []);
    for (const f of v.advancedFilter?.filters || []) {
      const id = field(f.property);
      if (id && typeof f.operator === "string" && ["enum_is", "enum_is_not"].includes(f.operator) && typeof f.value?.value === "string") {
        filters.push({ col: id, op: f.operator === "enum_is" ? "eq" : "neq", value: f.value.value });
      }
    }
    if (v.advancedFilter?.operator === "or") view.logic = "or";
    return view;
  });
}
function detectCSVDelimiter(text, filename = "") {
  if (/\.tsv$/i.test(filename || "")) return "	";
  const src = String(text ?? "").replace(/^\uFEFF+/, "");
  let i = 0;
  while (i < src.length) {
    let j = i;
    while (j < src.length && src[j] === " ") j++;
    if (j < src.length && (src[j] === "\r" || src[j] === "\n")) {
      i = j + (src[j] === "\r" && src[j + 1] === "\n" ? 2 : 1);
      continue;
    }
    break;
  }
  let tabs = 0, commas = 0, semis = 0;
  let quotes = false, atStart = true;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quotes) {
      if (ch === '"' && src[i + 1] === '"') {
        i++;
        continue;
      }
      if (ch === '"') quotes = false;
      continue;
    }
    if (ch === '"' && atStart) {
      quotes = true;
      atStart = false;
      continue;
    }
    if (ch === "\r" || ch === "\n") break;
    if (ch === "	") {
      tabs++;
      atStart = true;
    } else if (ch === ",") {
      commas++;
      atStart = true;
    } else if (ch === ";") {
      semis++;
      atStart = true;
    } else if (ch !== " ") atStart = false;
  }
  if (tabs > 0) return "	";
  if (semis > 0 && commas === 0) return ";";
  return ",";
}
function parseCSVRows(text, sep = ",", starts) {
  const src = String(text ?? "").replace(/^\uFEFF+/, "");
  const rows = [];
  let line = [];
  let i = 0;
  const n = src.length;
  if (!n) return rows;
  const readQuoted = (start) => {
    let j = start + 1;
    let out = "";
    while (j < n) {
      const ch = src[j];
      if (ch === '"') {
        if (src[j + 1] === '"') {
          out += '"';
          j += 2;
          continue;
        }
        return { value: out, next: j + 1, closed: true };
      }
      if (ch === "\r") {
        out += "\n";
        j += src[j + 1] === "\n" ? 2 : 1;
        continue;
      }
      out += ch;
      j++;
    }
    return { value: out, next: j, closed: false };
  };
  const isFieldEnd = (idx) => idx >= n || src[idx] === sep || src[idx] === "\r" || src[idx] === "\n";
  let physical = 1;
  while (i < n) {
    if (starts && !line.length) starts.push(physical);
    let cell = "";
    let wsEnd = i;
    while (wsEnd < n && (src[wsEnd] === " " || sep !== "	" && src[wsEnd] === "	")) wsEnd++;
    let usedLenientQuote = false;
    if (wsEnd > i && src[wsEnd] === '"') {
      const q = readQuoted(wsEnd);
      if (q.closed) {
        let after = q.next;
        while (after < n && (src[after] === " " || sep !== "	" && src[after] === "	")) after++;
        if (isFieldEnd(after)) {
          cell = q.value;
          i = after;
          usedLenientQuote = true;
        }
      }
    }
    if (!usedLenientQuote && src[i] === '"') {
      const q = readQuoted(i);
      if (!q.closed) throw Error("\u5F15\u53F7\u672A\u95ED\u5408");
      cell = q.value;
      i = q.next;
      let after = i;
      while (after < n && (src[after] === " " || sep !== "	" && src[after] === "	")) after++;
      if (isFieldEnd(after)) {
        i = after;
      } else {
        while (i < n && src[i] !== sep && src[i] !== "\r" && src[i] !== "\n") cell += src[i++];
      }
    } else if (!usedLenientQuote) {
      while (i < n && src[i] !== sep && src[i] !== "\r" && src[i] !== "\n") cell += src[i++];
    }
    if (starts && cell.includes("\n")) physical += cell.split("\n").length - 1;
    line.push(cell);
    if (i < n && src[i] === sep) {
      i++;
      if (i === n) {
        line.push("");
        rows.push(line);
        line = [];
      }
    } else if (i < n && (src[i] === "\r" || src[i] === "\n")) {
      physical++;
      if (src[i] === "\r" && src[i + 1] === "\n") i += 2;
      else i++;
      rows.push(line);
      line = [];
    } else {
      rows.push(line);
      line = [];
    }
  }
  return rows;
}
function parseCSVTable(text, filename = "", fallbackPrefix = "\u5217 ", emptyMessage = "\u8868\u683C\u4E3A\u7A7A", keepEmptyRows = false, origin) {
  return csvTable(text, filename, fallbackPrefix, emptyMessage, keepEmptyRows, void 0, origin);
}
function csvTable(text, filename, fallbackPrefix, emptyMessage, keepEmptyRows, index, origin) {
  const clean = String(text ?? "").replace(/^\uFEFF+/, "");
  const sep = detectCSVDelimiter(clean, filename);
  const starts = origin ? [] : void 0;
  const parsed = parseCSVRows(clean, sep, starts);
  const header = parsed.findIndex((row2) => row2.length !== 1 || !!row2[0].trim());
  if (header < 0 || !parsed[header].length) throw Error(emptyMessage);
  const rawHeader = parsed[header];
  if (rawHeader.length) rawHeader[0] = rawHeader[0].replace(/^\uFEFF+/, "");
  const dataRows = parsed.filter((r, i) => {
    if (i <= header || !keepEmptyRows && !r.some((v) => v.trim())) return false;
    if (origin && starts) origin.lines.push(starts[i]);
    return true;
  });
  if (origin && starts) {
    origin.heading = starts[header];
    origin.headers = [...rawHeader];
    origin.blanks = parsed.length - dataRows.length - 1;
  }
  let width = rawHeader.length;
  for (const r of dataRows) {
    for (let j = r.length - 1; j >= width; j--) {
      if (r[j] !== "") {
        width = j + 1;
        break;
      }
    }
  }
  const trimmed = Array.from({ length: width }, (_, i) => (rawHeader[i] ?? "").trim());
  if (index?.csv?.width === width && index.rows.length === dataRows.length) {
    for (const i of index.csv.headers ?? []) {
      const raw = rawHeader[i] ?? "";
      const unguarded = unguardCSV(raw);
      if (raw !== unguarded) trimmed[i] = unguarded;
    }
  }
  const explicit = new Set(trimmed.filter(Boolean));
  const taken = /* @__PURE__ */ new Set();
  const top = trimmed.map((raw, i) => {
    let proposed = raw;
    if (!proposed) {
      let idx = i + 1;
      proposed = fallbackPrefix + idx;
      while (explicit.has(proposed) || taken.has(proposed)) proposed = fallbackPrefix + ++idx;
    }
    let name = proposed, k = 2;
    if (taken.has(name)) {
      do {
        name = proposed + " " + k++;
      } while (taken.has(name) || explicit.has(name));
    }
    taken.add(name);
    return name;
  });
  const rows = dataRows.map((r) => Array.from({ length: width }, (_, i) => i < r.length ? String(r[i] ?? "") : ""));
  return { top, rows };
}
const sciNumberPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;
function decimalKey(value) {
  const [base2, power = "0"] = value.split(/[eE]/);
  const [integer, fraction = ""] = base2.replace(/^-/, "").split(".");
  const digits = (integer + fraction).replace(/^0+/, "");
  return digits ? digits.replace(/0+$/, "") + "e" + (digits.length - fraction.length + Number(power)) : "0";
}
function csvDate(doc, value) {
  if (/\d:\d{2}:\d{2}/.test(value)) return false;
  const parts = normalizeDateText(value).split(/\s*(?:→|～|至|\s-\s)\s*/);
  return parts.length <= 2 && parts.every((part) => /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T ]\d{1,2}:\d{2})?$/.test(part) && parseCell(doc, { type: "date" }, part));
}
function inferCSVColumnType(doc, values) {
  const trimmed = [];
  for (const raw of values) {
    const s = String(raw ?? "").trim();
    if (s) trimmed.push(s);
  }
  if (!trimmed.length) return "text";
  let kind = inferType(trimmed.map(normalizeDateText));
  if (kind === "text" && trimmed.every((x) => sciNumberPattern.test(x) && (/[eE]/.test(x) ? Number.isFinite(Number(x)) && decimalKey(x) === decimalKey(String(Number(x))) : x.length < 16))) {
    kind = "number";
  }
  if (kind === "date" && !trimmed.every((v) => csvDate(doc, v))) kind = "text";
  if (kind === "number" && trimmed.some((v) => typeof parseCell(doc, { type: "number" }, v) !== "number")) kind = "text";
  return kind;
}
function parseCSVCellValue(doc, c, raw, options) {
  const text = raw == null ? "" : String(raw);
  if (c.type === "text" || c.type === "title") return text;
  if (c.type === "check" && !text.trim()) return "";
  if (c.type === "multi") {
    const s = text.trim();
    if (!s) return [];
    const optionList = c.options || [];
    const commaOpts = optionList.map((o) => o?.name).filter((name) => typeof name === "string" && /[,，]/.test(name)).sort((a, b) => b.length - a.length);
    if (!commaOpts.length) return parseCell(doc, c, text, options);
    const out = [];
    const pushItem = (item) => {
      const t = item.trim();
      if (!t || out.includes(t)) return;
      out.push(t);
      if (options?.add !== false && !optionList.some((o) => o.name === t)) parseCell(doc, { ...c, type: "select", options: optionList }, t, options);
    };
    let pos = 0;
    while (pos < s.length) {
      while (pos < s.length && /[\s,，]/.test(s[pos])) pos++;
      if (pos >= s.length) break;
      const hit = commaOpts.find(
        (opt) => s.startsWith(opt, pos) && (pos + opt.length === s.length || /^[\s]*[,，]/.test(s.slice(pos + opt.length)))
      );
      if (hit) {
        pushItem(hit);
        pos += hit.length;
        continue;
      }
      let next = pos;
      while (next < s.length && s[next] !== "," && s[next] !== "\uFF0C") next++;
      pushItem(s.slice(pos, next));
      pos = next + 1;
    }
    return out;
  }
  if (c.type === "date") return parseCell(doc, c, normalizeDateText(text), options);
  return parseCell(doc, c, text, options);
}
function protectSpreadsheetCell(s) {
  return /^[\s]*[=+@\-\t\r]/.test(s) && !/^[-+]\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s) ? "'" + s : s;
}
function unguardCSV(value) {
  return value.startsWith("'") && protectSpreadsheetCell(value.slice(1)) === value ? value.slice(1) : value;
}
function formatSafeCSV(rows, sep = ",") {
  return encodeSafeCSV(rows, sep);
}
function encodeSafeCSV(rows, sep, onProtect) {
  return rows.map((r, y) => r.map((cell, x) => {
    let s = cell == null ? "" : String(cell);
    if (s.includes("\r")) s = s.replace(/\r\n?/g, "\n");
    const guarded = protectSpreadsheetCell(s);
    if (s !== guarded) onProtect?.(y, x);
    s = guarded;
    if (s === "" && r.length === 1) return '""';
    return s.includes(sep) || /[\n\r\t;"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(sep)).join("\r\n");
}
function importTable(doc, p, source, raw, getFile, describe, warn, settings, index) {
  const boundless = isBoundlessExport(source.path);
  const matched = boundless && index && (!index.csv || index.csv.crc === textCRC32(raw)) ? index : void 0;
  const origin = { headers: [], lines: [], heading: 1, blanks: 0 };
  const { top: names, rows } = csvTable(raw, source.path, "\u5217 ", "\u8868\u683C\u6CA1\u6709\u5217\u540D " + base(source.path), boundless, matched, origin);
  const binding = matched && (!matched.csv || matched.csv.width === names.length) && matched.rows.length === rows.length && matched.title < names.length ? matched : void 0;
  if (binding?.csv) for (const position of binding.csv.protected) {
    const fields = rows[Math.floor(position / names.length)], i = position % names.length;
    fields[i] = unguardCSV(fields[i]);
  }
  const configured = binding?.title ?? names.findIndex((x) => settings?.schema?.[x]?.type === "title");
  const initial = configured >= 0 ? configured : Math.max(0, names.findIndex((x) => /^(名称|名字|标题|姓名|name|title)$/i.test(x)));
  function attached(value) {
    return value.split(/,\s+/).map((part) => getFile(source.path, part.match(/^!?\[.*?\]\((.+)\)$/)?.[1] || part, false));
  }
  const columns = names.map((name, i) => {
    if (i === initial) return col("title", name);
    const values = rows.map((r) => r[i]?.trim()).filter(Boolean);
    const spec = settings?.schema?.[name];
    let kind = inferCSVColumnType(doc, values);
    if (values.length && values.every((v) => attached(v).every(Boolean))) kind = "file";
    else if (spec?.type && ["text", "url", "select", "multi_select", "date"].includes(spec.type)) kind = spec.type === "multi_select" ? "multi" : spec.type;
    else if (/^(状态|阶段|status)$/i.test(name)) kind = "status";
    else if (/^(标签|分类标签|tags|multi-select)$/i.test(name)) kind = "multi";
    else if (/^(类别|类型|type|category|select)$/i.test(name)) kind = "select";
    else if (kind === "text" && values.length && values.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) kind = "email";
    if (kind === "date" && !values.every((v) => csvDate(doc, v))) kind = "text";
    const c = col(kind, name, void 0, kind === "status" ? { options: [] } : void 0);
    if (["select", "multi"].includes(kind) && Array.isArray(spec?.options)) {
      c.options = spec.options.filter((o) => typeof o?.name === "string").map((o) => ({ name: o.name, color: typeof o.color === "string" && colors.includes(o.color) ? o.color : "gray" }));
    }
    return c;
  });
  for (const [i, c] of columns.entries()) {
    const header = origin.headers[i] || "", path = source.path;
    describe({ path, column: i + 1, source: header, name: c.name, type: c.type });
    if (c.name !== header && !binding?.csv?.headers?.includes(i)) warn({ path, line: origin.heading, column: i + 1, kind: "header" });
    if (c.type === "text" && settings?.schema?.[c.name]?.type === "date")
      warn({ path, line: origin.heading, column: i + 1, kind: "plain-date" });
  }
  const titleCol = columns[initial];
  p.database = true;
  p.full = true;
  const b = createDB(doc, p, p.title, [titleCol, ...columns.filter((c) => c !== titleCol)]);
  p.blocks = [b];
  const db = doc.dbs[b.db], records = /* @__PURE__ */ new Map(), metadata = /* @__PURE__ */ new Map();
  if (typeof settings?.description === "string") db.description = settings.description;
  if (settings?.singleToolbar === true) b.singleToolbar = true;
  const views = tableViews(db, settings);
  if (views.length) b.views = views;
  const byFile = /* @__PURE__ */ new Map();
  for (const [position, fields] of rows.entries()) {
    const title = fields[initial] || "";
    const record = row(doc, db, title);
    if (binding) byFile.set(binding.rows[position], record);
    metadata.set(record.id, new Set(names.map((name, i) => name + ": " + (fields[i] || ""))));
    columns.forEach((c, i) => {
      if (c === titleCol) return;
      const value = fields[i] || "";
      if (c.type === "file") {
        const files = attached(value).filter((f) => Boolean(f)).map((f) => getFile(source.path, relativePath(source.path, f.path), true)).filter((m) => Boolean(m));
        if (files.length) setCell(doc, record, c, files);
      } else setCell(doc, record, c, parseCSVCellValue(doc, c, value));
    });
    const key = title.normalize("NFC").trim();
    let bucket = records.get(key);
    if (!bucket) {
      bucket = [];
      records.set(key, bucket);
    }
    bucket.push(record);
  }
  if (Array.isArray(settings?.recordOrder)) {
    const order = new Map(settings.recordOrder.map((title, index2) => [title, index2]));
    db.order.sort((a, b2) => (order.get(doc.pages[a].title) ?? Infinity) - (order.get(doc.pages[b2].title) ?? Infinity));
    db.order.forEach((id, i) => doc.pages[id].num = i + 1);
  }
  return { db, records, metadata, boundless, byFile, assigned: /* @__PURE__ */ new Set() };
}
function indexedHeading(table, path, text) {
  const title = table.byFile.get(archiveKey(path))?.title;
  if (!title) return;
  const plain = unguardCSV(title);
  if (!title.includes("\n") && plain.trim()) return;
  for (const candidate of [title, plain]) {
    const header = "# " + candidate;
    if (text === header || text.startsWith(header + "\n\n")) return candidate;
  }
}
function ambiguousGuard(table, path, heading, files) {
  if (!table.boundless || table.byFile.size || !archiveKey(path)) return false;
  const guarded = protectSpreadsheetCell(heading);
  const plain = unguardCSV(guarded);
  if (guarded === plain || (table.records.get(guarded.trim())?.length ?? 0) < 2) return false;
  const folder = directory(path) + "/";
  return files.has(folder + safePart(guarded, "Untitled")) && files.has(folder + safePart(plain, "Untitled"));
}
function takeRecord(table, path, label, heading) {
  const fileKey = table.boundless ? archiveKey(path) : "";
  if (table.byFile.size && !table.byFile.has(fileKey)) return;
  const queue = (key) => {
    const matches = table.records.get(key);
    while (matches?.length && table.assigned.has(matches[0].id)) matches.shift();
    return matches?.shift();
  };
  if (!fileKey) {
    const record2 = queue(label);
    if (record2) table.assigned.add(record2.id);
    return record2;
  }
  const blank = displayName(base(stem(path))) === "Untitled" && (label === "\u672A\u547D\u540D" || label === "Untitled");
  const guarded = protectSpreadsheetCell(heading).trim();
  const protectedTitle = (raw) => raw.startsWith("'") && raw.slice(1).normalize("NFC").trim() === label && protectSpreadsheetCell(raw.slice(1)) === raw;
  let record = table.byFile.get(fileKey);
  if (record) {
    const original = record.title.normalize("NFC").trim();
    if (table.assigned.has(record.id) || !(original === label || protectedTitle(record.title) || !original && blank)) record = void 0;
  }
  record ??= (blank && label === "\u672A\u547D\u540D" ? queue("") : void 0) ?? queue(label) ?? (guarded !== label ? queue(guarded) : void 0) ?? (blank ? queue("") : void 0);
  if (!record) return;
  table.assigned.add(record.id);
  if (protectedTitle(record.title)) record.title = record.title.slice(1);
  return record;
}
async function prepareMigration(sources, title, parse, signal, notify) {
  const doc = workspace();
  let root = newPage(title || "\u5BFC\u5165\u7684\u7B14\u8BB0", null, { icon: "\u{1F4E6}", blocks: [] });
  doc.home = root.id;
  doc.pages[root.id] = root;
  const all = new Map(sources.map((f) => [f.path, f]));
  const pages = /* @__PURE__ */ new Map(), byStem = /* @__PURE__ */ new Map(), dbs = /* @__PURE__ */ new Map(), notionAll = /* @__PURE__ */ new Map(), attachments = /* @__PURE__ */ new Map();
  let layout = {};
  let records = {};
  const assetNames = /* @__PURE__ */ new Map();
  const manifest = sources.find((f) => ["boundless-layout.json", "inkstone-layout.json"].includes(base(f.path)));
  if (manifest && manifest.size <= 4 * 1024 * 1024) {
    const data = JSON.parse(await (await manifest.read(signal || void 0)).text());
    if (typeof data?.format === "string" && ["boundless-layout-v1", "inkstone-layout-v1"].includes(data.format)) {
      layout = data.pages || {};
      if (data.format === "boundless-layout-v1") records = archiveRecordIndex(data.records);
      if (data.assets && typeof data.assets === "object" && !Array.isArray(data.assets)) {
        const manifestDir = directory(manifest.path);
        for (const [k, v] of Object.entries(data.assets)) {
          const nk = k.replaceAll("\\", "/").normalize("NFC");
          if (typeof v !== "string" || !/^assets\/[a-z0-9][a-z0-9_-]{0,119}-[^/]+$/i.test(nk)) continue;
          const clean = v.normalize("NFC").trim();
          if (!clean || clean === "." || clean === ".." || /[/\\\u0000-\u001f\u007f]/.test(clean) || clean.length > 255) continue;
          try {
            const path = filePath(manifestDir ? manifestDir + "/" + nk : nk);
            if (all.has(path)) assetNames.set(path, clean);
          } catch {
          }
        }
      }
    }
  }
  const documents = sources.filter((f) => !assetNames.has(f.path) && /\.(md|markdown|csv|tsv)$/i.test(f.path));
  const tables = documents.filter((f) => /\.(csv|tsv)$/i.test(f.path));
  const notes = documents.filter((f) => /\.m(?:arkdown|d)$/i.test(f.path));
  if (!documents.length) throw Error("\u627E\u4E0D\u5230 Markdown \u6216 CSV \u6587\u4EF6\u3002\u8BF7\u5BFC\u51FA Markdown & CSV\uFF0C\u5982\u6709\u5185\u5C42 ZIP \u8BF7\u5148\u89E3\u538B\u3002");
  if (documents.reduce((a, f) => a + f.size, 0) > 128 * 1024 * 1024) throw Error("Markdown \u548C CSV \u603B\u91CF\u8D85\u8FC7 128 MiB\uFF0C\u8BF7\u5206\u6279\u5BFC\u5165\u3002\u56FE\u7247\u548C\u89C6\u9891\u4E0D\u8BA1\u5165\u6B64\u503C\u3002");
  const paths = new Set(documents.map((f) => f.path));
  const aliases = /* @__PURE__ */ new Map(), views = /* @__PURE__ */ new Map();
  const settings = (path) => {
    const id = notionId(path) || archiveKey(path);
    return id && layout[id] || {};
  };
  for (const f of documents) {
    const key = stem(f.path), short = folderName(f.path);
    if (short === key) continue;
    if (!aliases.has(short)) aliases.set(short, key);
    else if (aliases.get(short) !== key) aliases.set(short, null);
  }
  function owner(folder) {
    return byStem.has(folder) || dbs.has(folder) ? folder : aliases.get(folder) || folder;
  }
  const candidates = /* @__PURE__ */ new Map();
  for (const f of tables) {
    if (!notionId(f.path) || !paths.has(stem(f.path) + "_all.csv") || /_all\.csv$/i.test(f.path)) continue;
    const key = directory(f.path) + "/" + f.size;
    let bucket = candidates.get(key);
    if (!bucket) {
      bucket = [];
      candidates.set(key, bucket);
    }
    bucket.push(f);
  }
  for (const f of tables) {
    const source = settings(f.path).source;
    if (!notionId(f.path) || paths.has(stem(f.path) + "_all.csv") || !source && !/^(无标题|Untitled)$/i.test(displayName(base(stem(f.path))))) continue;
    const matches = (candidates.get(directory(f.path) + "/" + f.size) || []).filter((x) => !source || notionId(x.path) === source);
    if (matches.length !== 1) continue;
    const other = matches[0];
    const viewText = await (await f.read(signal || void 0)).text();
    if (viewText === await (await other.read(signal || void 0)).text()) views.set(f.path, other.path);
  }
  const resolveTarget = (path, url, map) => {
    const direct = resolveLink(path, url);
    if (direct && map.has(direct)) return direct;
    const trimmed = String(url || "").trim().replace(/^<|>$/g, "");
    if (trimmed.includes("#") && !trimmed.startsWith("#")) {
      const literal = resolveLink(path, trimmed.replaceAll("#", "%23"));
      if (literal && map.has(literal)) return literal;
    }
    return direct;
  };
  function fileFor(path, url, attach) {
    const src = all.get(resolveTarget(path, url, all));
    if (!src || paths.has(src.path) || !src.size) return null;
    if (!attach) return src;
    let entry = attachments.get(src.path);
    if (!entry) {
      const media2 = { name: assetNames.get(src.path) || base(src.path), mime: mediaTypes[ext(src.path)] || "application/octet-stream", size: src.size };
      entry = { src, media: media2 };
      attachments.set(src.path, entry);
    }
    return entry.media;
  }
  const docs = [...tables.sort((a, b) => Number(/_all\.csv$/i.test(b.path)) - Number(/_all\.csv$/i.test(a.path))), ...notes.sort((a, b) => a.path.split("/").length - b.path.split("/").length)];
  const bodies = [];
  const sourceWarnings = [];
  const sourceFields = [];
  let fieldCount = 0;
  const describe = (field) => {
    fieldCount++;
    if (sourceFields.length < 120) sourceFields.push(field);
  };
  let warningCount = 0;
  const warn = (entry) => {
    warningCount++;
    if (sourceWarnings.length < 120) sourceWarnings.push(entry);
  };
  const recordNames = new Set(notes.filter((f) => isBoundlessExport(f.path)).map((f) => directory(f.path) + "/" + displayName(base(stem(f.path)))));
  let separateRecordNotes = 0;
  let counter = 0;
  for (const file of docs) {
    ensureActive(signal);
    notify?.(++counter, docs.length, file.path);
    if (views.has(file.path)) continue;
    const key = stem(file.path), database = /\.(csv|tsv)$/i.test(file.path), name = displayName(base(key));
    const allPage = notionAll.get(key);
    if (database && /\.csv$/i.test(file.path) && !/_all\.csv$/i.test(file.path) && allPage) {
      pages.set(file.path, allPage);
      continue;
    }
    let text = (await (await file.read(signal || void 0)).text()).replace(/^\uFEFF+/, "").replace(/\r\n?/g, "\n");
    const original = text;
    const table = dbs.get(owner(directory(file.path)));
    const indexed = table && !database ? indexedHeading(table, file.path, text) : void 0;
    const heading = !database && indexed === void 0 ? text.match(/^# (.+)(?:\n|$)/) : null;
    if (indexed !== void 0) text = text.slice(2 + indexed.length).replace(/^\n\n/, "");
    else if (heading) text = text.slice(heading[0].length).replace(/^\n/, "");
    const raw = (indexed ?? heading?.[1] ?? name).normalize("NFC");
    const label = indexed !== void 0 ? raw.trim() : raw.trim() || name.normalize("NFC");
    const ambiguous = table && !database && ambiguousGuard(table, file.path, raw, recordNames);
    if (ambiguous) {
      separateRecordNotes++;
      warn({ path: file.path, line: 1, kind: "ambiguous" });
    }
    const record = table && !database && !ambiguous ? takeRecord(table, file.path, label, raw) : void 0;
    const p = record || newPage(label, null, { blocks: [] });
    const style = settings(file.path);
    if (notionId(file.path)) p.notionLayout = true;
    if (typeof style.icon === "string" && style.icon.length <= 24) p.icon = style.icon;
    if (style.full === true) p.full = true;
    if (typeof style.cover === "string") {
      const cover = fileFor(file.path, style.cover, true);
      if (cover?.mime.startsWith("image/")) {
        p.cover = cover;
        p.position = typeof style.position === "number" && Number.isFinite(style.position) ? Math.max(0, Math.min(100, style.position)) : 50;
      }
    }
    pages.set(file.path, p);
    doc.pages[p.id] = p;
    if (database) {
      if (notionId(file.path) && /_all\.csv$/i.test(file.path)) notionAll.set(key, p);
      if (!byStem.has(key)) byStem.set(key, p);
      const imported = importTable(doc, p, file, text, fileFor, describe, warn, style, records[archiveKey(file.path)]);
      dbs.set(key, dbs.has(key) ? null : imported);
    } else {
      const existing = byStem.get(key);
      byStem.set(key, byStem.has(key) && !existing?.database ? null : p);
      const meta = table?.metadata.get(p.id);
      const prefix = text.match(/^([\s\S]+?)(?:\n\n|\n?$)/);
      if (notionId(file.path) && meta && prefix && prefix[1].split("\n").every((line) => meta.has(line))) text = text.slice(prefix[0].length);
      const firstLine = original.slice(0, original.length - text.length).split("\n").length;
      bodies.push({ p, file, text, firstLine });
    }
  }
  for (const [path, source] of views) {
    const target = pages.get(source);
    if (target) pages.set(path, target);
  }
  for (const [path, p] of pages) {
    if (p.db || views.has(path)) continue;
    let folder = directory(path), parent = null;
    while (folder) {
      parent = byStem.get(owner(folder));
      if (parent && parent !== p && !parent.database) break;
      parent = null;
      folder = directory(folder);
    }
    p.parent = (parent || root).id;
  }
  let unresolved = 0;
  const inlines = [];
  for (const { p, file, text, firstLine } of bodies) {
    ensureActive(signal);
    const boundless = isBoundlessExport(file.path);
    const rewriteMentions = (html) => html.replace(
      /<(code|a|span)\b[^>]*>[\s\S]*?<\/\1>|\[((?:[^\[\]<]|<\/?(?:strong|em|s|b|i|del)>)+)\]\(([^)<]+)\)/gi,
      (full, _protected, label, link) => {
        if (!link) return full;
        const target = pages.get(resolveTarget(file.path, link.replaceAll("&amp;", "&"), pages));
        return target ? '<a href="#/' + target.id + '" class="mention" data-ref="' + target.id + '">' + label + "</a>" : full;
      }
    );
    const out = [], pending = [];
    let fence = "", aside = null;
    const flush = () => {
      if (!pending.length) return;
      const blocks = parse(pending.join("\n"));
      if (boundless && blocks.length) {
        const first = blocks[0];
        first.depth ??= markdownDepth(pending[0]);
        if (blocks.length > 1 && ["text", "quote"].includes(first.type) && blocks.every((b) => b.type === first.type)) {
          first.html = blocks.map((b) => b.html).join("<br>");
          blocks.length = 1;
        }
      }
      let lastLine = null;
      for (const b of blocks) {
        if (b.type === "table" && Array.isArray(b.cells)) {
          b.cells = b.cells.map((row2) => row2.map((cell) => typeof cell === "string" && cell ? rewriteMentions(cell) : cell));
        } else if (b.type !== "code" && b.html) {
          b.html = rewriteMentions(b.html);
        }
        if (p.notionLayout && b.type === "text" && b.html && lastLine && lastLine.depth === b.depth) {
          lastLine.html += "<br>" + b.html;
        } else {
          out.push(b);
          lastLine = b.type === "text" && b.html ? b : null;
        }
      }
      pending.length = 0;
    };
    let start = firstLine;
    for (const [position, line] of text.split("\n").entries()) {
      const marker = markdownFence(line, fence);
      if (marker && !fence) start = firstLine + position;
      if (marker) fence = fence ? "" : marker;
      if (marker || fence) {
        pending.push(line);
        continue;
      }
      const simplified = markdownLoss(line);
      if (simplified) warn({ path: file.path, line: firstLine + position, kind: simplified });
      if (/^\s*<aside[ >]/i.test(line)) {
        flush();
        aside = [];
      }
      if (aside) {
        aside.push(line.replace(/<[^>]*>/g, "").trim());
        if (/<\/aside>/i.test(line)) {
          const lines = aside.filter(Boolean);
          const emoji = new RegExp("^\\p{Extended_Pictographic}[\\uFE0F\\u200D\\p{Extended_Pictographic}\\p{Emoji_Modifier}]*$", "u").test(lines[0] || "") ? lines.shift() : "\u{1F4A1}";
          const html = lines.map((line2) => parse(line2).map((b) => b.html || escapeText(line2)).join("<br>")).join("<br><br>");
          out.push(block("callout", "", { emoji, html }));
          aside = null;
        }
        continue;
      }
      if (!line.trim()) {
        if (boundless && line && pending.at(-1)?.endsWith("  ")) pending.push(line);
        else flush();
        continue;
      }
      const match = line.trim().match(/^(!?)\[((?:[^\]]|\](?!\())*)\]\((.+)\)$/);
      if (match && !/^(https?:|mailto:|#)/i.test(match[3])) {
        const [, , caption, link] = match;
        const dest = resolveTarget(file.path, link, pages);
        const target = pages.get(dest);
        if (target && target !== p) {
          flush();
          if (target.database && (views.has(dest) || settings(dest).inline === true)) {
            const source = target.blocks[0], db = source?.db ? doc.dbs[source.db] : void 0;
            if (db && views.has(dest)) {
              const configured = tableViews(db, settings(dest));
              out.push(block("database", "", { db: db.id, linked: true, hideTitle: settings(dest).hideTitle === true, views: configured.length ? configured : [newView()] }));
            } else if (db && target.parent === p.id && !inlines.some((x) => x.target === target)) {
              inlines.push({ p, target, db });
              out.push(source);
            } else out.push(block("link", "", { page: target.id }));
            continue;
          }
          const owned = target.parent === p.id && !target.db && !out.some((b) => b.type === "page" && b.page === target.id);
          if (!owned && !target.database && !match[1] && /(\*\*|~~|\*)[^\n]+\1/.test(caption)) {
            pending.push(line);
            flush();
            continue;
          }
          const linkBlock = block(owned ? "page" : "link", "", { page: target.id });
          if (boundless) linkBlock.depth = markdownDepth(line);
          out.push(linkBlock);
          continue;
        }
        const media2 = fileFor(file.path, link, true);
        if (media2) {
          flush();
          const kind = media2.mime.split("/")[0];
          const mediaBlock = block(["image", "video", "audio"].includes(kind) ? kind : "file", "", { media: media2, alt: caption, caption: caption !== media2.name ? caption : "" });
          if (boundless) mediaBlock.depth = markdownDepth(line);
          out.push(mediaBlock);
          continue;
        }
        unresolved++;
        warn({ path: file.path, line: firstLine + position, kind: "unresolved" });
      }
      if (match || /^\s*https?:\/\/\S+\s*$/i.test(line)) {
        flush();
        pending.push(line);
        flush();
      } else pending.push(line);
    }
    if (fence) warn({ path: file.path, line: start, kind: "fence" });
    if (aside) pending.push(...aside);
    flush();
    p.blocks = out;
    const style = settings(file.path);
    if (style.pairedImages === true) {
      const images = out.flatMap((b, i) => b.type === "image" ? [i] : []);
      for (let n = 0; n + 1 < images.length; n += 2) {
        const a = images[n], b = images[n + 1];
        if (b > a + 2 || b === a + 2 && out[a + 1].type !== "text") continue;
        const columns = uid();
        for (const [index, side] of [[a, 0], [b, 1]]) {
          Object.assign(out[index], { columns, side });
          const caption = out[index + 1];
          if (caption?.type === "text" && caption.html) {
            Object.assign(caption, { columns, side, mediaCaption: true });
            if (out[index].caption === caption.html) out[index].caption = "";
          }
        }
      }
    }
    const callouts = out.filter((b) => b.type === "callout");
    callouts.forEach((b, i) => {
      const color = style.callouts?.[i];
      if (typeof color === "string" && colors.includes(color)) {
        b.color = color;
        b.bg = true;
      }
    });
    if (Array.isArray(style.columns)) for (const group of style.columns) {
      const { start: start2, split, end, ratio } = group;
      if (typeof start2 !== "number" || typeof split !== "number" || typeof end !== "number" || ![start2, split, end].every(Number.isInteger) || start2 < 0 || start2 >= split || split >= end || end > out.length) continue;
      const columns = uid();
      for (let i = start2; i < end; i++) Object.assign(out[i], { columns, side: i < split ? 0 : 1, columnRatio: typeof ratio === "number" && Number.isFinite(ratio) ? Math.max(20, Math.min(80, ratio)) : 50 });
    }
    if (out.some((b) => b.columns)) {
      p.columnLayout = true;
      p.blocks = out.filter((b, i) => !(b.columns && b.type === "text" && !b.html && out[i + 1]?.type === "h2" && b.side === out[i + 1].side));
    }
    if (p.notionLayout) {
      p.blocks = p.blocks.filter((b, i, list) => b.type !== "text" || b.html || b.columns || list[i - 1]?.type === "code" || list[i + 1]?.type === "code");
      p.blocks.forEach((b, i) => {
        const next = p.blocks[i + 1], kind = importedCaption(b, next);
        if (kind === "paragraph" && next) next.mediaCaption = true;
        if (kind) b.caption = "";
      });
      if (typeof style.spaceBeforeTable === "number" && Number.isInteger(style.spaceBeforeTable) && style.spaceBeforeTable > 0) {
        const at = p.blocks.findIndex((b) => b.type === "page" && Boolean(b.page && doc.pages[b.page]?.database));
        if (at >= 0) p.blocks.splice(at, 0, ...Array.from({ length: Math.min(4, style.spaceBeforeTable) }, () => block()));
      }
    }
  }
  for (const { p, target, db } of inlines) {
    db.page = p.id;
    for (const child of Object.values(doc.pages)) {
      if (child.parent === target.id) child.parent = p.id;
      for (const b of child.blocks) {
        if (b.page === target.id) {
          b.type = "link";
          b.page = p.id;
        }
        if (b.html?.includes(target.id)) b.html = b.html.replaceAll("#/" + target.id, "#/" + p.id).replaceAll('data-ref="' + target.id + '"', 'data-ref="' + p.id + '"');
      }
    }
    delete doc.pages[target.id];
  }
  const linked = new Set(Object.values(doc.pages).flatMap((p) => p.blocks.filter((b) => b.type === "page").map((b) => b.page)));
  for (const p of Object.values(doc.pages)) {
    if (p.parent && !p.db && !linked.has(p.id)) doc.pages[p.parent].blocks.push(block("page", "", { page: p.id }));
  }
  if (root.blocks.length === 1) {
    const landingId = root.blocks[0].page;
    const landing = landingId ? doc.pages[landingId] : void 0;
    const file = notes.find((f) => pages.get(f.path) === landing);
    if (landing && file && notionId(file.path) && (settings(file.path).landing || documents.some((f) => directory(f.path) === folderName(file.path)))) {
      delete doc.pages[root.id];
      root = landing;
      root.parent = null;
      doc.home = root.id;
    }
  }
  for (const p of Object.values(doc.pages)) if (!p.blocks.length) p.blocks.push(block());
  validateDoc(doc);
  const media = [...attachments.values()];
  const inlineHosts = new Map(inlines.map(({ target, p }) => [target.id, p.id]));
  const sourcePaths = [...pages.keys()].sort();
  const sourcePages = sourcePaths.map((path) => {
    const id = pages.get(path).id;
    return inlineHosts.get(id) || id;
  });
  return {
    doc,
    root,
    media,
    sourcePages,
    sourcePaths,
    sourceFields,
    fieldCount,
    sourceWarnings,
    warningCount,
    unresolved,
    separateRecordNotes,
    mediaBytes: media.reduce((n, m) => n + m.src.size, 0),
    rows: Object.values(doc.pages).filter((p) => p.db).length,
    tables: Object.keys(doc.dbs).length,
    notes: notes.length
  };
}
function markdownLoss(line) {
  if (/^\s*#{4,6}\s+/.test(line)) return "heading";
  if (line.trim() && (line.match(/^\s+/)?.[0] || "").replace(/\t/g, "  ").length >= 18) return "depth";
}
async function saveMigration(plan, store, signal, notify) {
  const assets = [], staged = /* @__PURE__ */ new Map();
  const count = plan.media.length, steps = count > 1 ? count * 2 : count;
  async function readChecked({ media, src }) {
    ensureActive(signal);
    const blob = await src.read(signal || void 0);
    ensureActive(signal);
    if (!(blob instanceof Blob) || blob.size !== src.size) throw Error("\u6587\u4EF6\u5927\u5C0F\u53D1\u751F\u53D8\u5316 " + media.name);
    return blob;
  }
  if (count > 1) {
    let remaining = 32 * 1024 * 1024;
    for (let i = 0; i < count; i++) {
      notify?.(i, steps, plan.media[i].media.name, 0);
      const blob = await readChecked(plan.media[i]);
      if (blob.size <= remaining) {
        staged.set(i, blob);
        remaining -= blob.size;
      }
    }
  }
  for (let i = 0; i < count; i++) {
    ensureActive(signal);
    const item = plan.media[i], { media } = item, step = steps - count + i;
    notify?.(step, steps, media.name, 0);
    const blob = staged.get(i) ?? await readChecked(item);
    ensureActive(signal);
    staged.delete(i);
    const data = new File([blob], media.name, { type: media.mime });
    const saved = await store.upload(data, (n) => notify?.(step, steps, media.name, n), signal || void 0, item);
    assets.push(saved.asset);
  }
  ensureActive(signal);
  for (let i = 0; i < plan.media.length; i++) plan.media[i].media.asset = assets[i];
  return plan.doc;
}
function safePart(text, fallback) {
  const clean = String(text || "").normalize("NFC").replace(/[/\\:*?"<>|\u0000-\u001f]/g, "-").trim().replace(/^\.+|\.+$/g, "");
  return [...clean || fallback].slice(0, 52).join("");
}
function suffix(id) {
  let n = 0n;
  for (const ch of id) n = n * 131n + BigInt(ch.codePointAt(0) ?? 0) & (1n << 128n) - 1n;
  return "boundless-" + n.toString(16).padStart(32, "0");
}
function exportEntries(doc, active, render, display, encodeRows, loadFile) {
  const ids = new Set(active.map((p) => p.id)), paths = /* @__PURE__ */ new Map(), tables = /* @__PURE__ */ new Map(), assets = /* @__PURE__ */ new Map(), assetNames = {};
  function tablePath(db) {
    const cached = tables.get(db.id);
    if (cached) return cached;
    const owner = doc.pages[db.page];
    const path = owner?.database ? notePath(owner) : stem(notePath(owner)) + "/" + safePart(db.title, "Database") + " " + suffix(db.id) + ".csv";
    tables.set(db.id, path);
    return path;
  }
  function notePath(p) {
    const cached = paths.get(p.id);
    if (cached) return cached;
    const file = safePart(p.title, "Untitled") + " " + suffix(p.id) + (p.database ? ".csv" : ".md");
    const parent = p.parent ? doc.pages[p.parent] : void 0;
    const folder = p.db && doc.dbs[p.db] ? tablePath(doc.dbs[p.db]) : parent && ids.has(parent.id) ? notePath(parent) : "";
    const path = folder ? stem(folder) + "/" + file : file;
    paths.set(p.id, path);
    return path;
  }
  function mediaPath(m, from) {
    if (m.url) return safeURL(m.url);
    if (!m.asset) return "";
    let target = assets.get(m.asset);
    if (!target) {
      const name = m.name || "";
      const extension = /\.([a-zA-Z0-9]{1,12})$/.exec(name)?.[0] || "";
      const filename = safePart(extension ? name.slice(0, -extension.length) : name, "File") + extension;
      target = "assets/" + m.asset + "-" + filename;
      assets.set(m.asset, target);
      const raw = name.normalize("NFC").replace(/[/\\\u0000-\u001f]/g, "-").trim();
      assetNames[target] = raw && raw.length <= 255 ? raw : filename;
    }
    return relativePath(from, target);
  }
  const out = [];
  const records = {};
  const layouts = {};
  for (const p of active) {
    if (p.database) continue;
    const path = notePath(p);
    const opts = {
      doc,
      archive: true,
      relativePage: (ref) => ids.has(ref.id) ? relativePath(path, notePath(ref)) : "",
      media: (m) => mediaPath(m, path),
      database: (db) => db && ids.has(db.page) ? relativePath(path, tablePath(db)) : ""
    };
    let data = render(p, opts);
    if (p.cover?.asset) data += "\n\n![Cover](" + mediaPath(p.cover, path) + ")";
    out.push({ path, data });
  }
  for (const db of Object.values(doc.dbs)) {
    if (db.trash || !ids.has(db.page)) continue;
    const path = tablePath(db);
    const multi = db.columns.filter((c) => c.type === "multi" && c.options?.some((o) => /[,，]/.test(o.name)));
    if (multi.length) layouts[archiveKey(path)] = { schema: Object.fromEntries(multi.map((c) => [c.name, { type: "multi_select", options: c.options }])) };
    const keys = [];
    const matrix = [db.columns.map((c) => c.name)];
    for (const id of db.order) {
      if (!ids.has(id)) continue;
      const record = doc.pages[id];
      if (!record) continue;
      keys.push(archiveKey(notePath(record)));
      matrix.push(db.columns.map((c) => {
        if (c.type === "check" && record.props[c.id] == null) return "";
        if (c.type === "file") {
          const files = record.props[c.id];
          return Array.isArray(files) ? files.map((m) => mediaPath(m, path)).join(", ") : "";
        }
        if (c.type === "relation") {
          const relIds = record.props[c.id];
          return Array.isArray(relIds) ? relIds.filter((rid) => typeof rid === "string").map((rid) => doc.pages[rid]).filter((x) => Boolean(x && !trashed(doc, x))).map((x) => x.title || "").join(", ") : "";
        }
        return display(doc, record, c);
      }));
    }
    const title = db.columns.findIndex((c) => c.type === "title"), width = db.columns.length;
    const guarded = [], headers = [];
    const csvBody = encodeRows && encodeRows !== delimited && encodeRows !== formatSafeCSV ? encodeRows(matrix, ",", true) : encodeSafeCSV(matrix, ",", (y, x) => {
      if (y === 0) headers.push(x);
      else guarded.push((y - 1) * width + x);
    });
    if (keys.length || headers.length) {
      const index = { title, rows: keys };
      if (guarded.length || headers.length) index.csv = { width, crc: textCRC32(csvBody.replace(/\r\n?/g, "\n")), protected: guarded, headers };
      records[archiveKey(path)] = index;
    }
    out.push({ path, data: "\uFEFF" + csvBody });
  }
  for (const [id, path] of assets) out.push({ path, data: (signal) => loadFile(id, signal) });
  if (assets.size || Object.keys(records).length || Object.keys(layouts).length) out.push({ path: "boundless-layout.json", data: JSON.stringify({ format: "boundless-layout-v1", pages: layouts, assets: assetNames, records }) });
  return out;
}
export {archiveRecordIndex, detectCSVDelimiter, exportEntries, formatSafeCSV, inferCSVColumnType, markdownLoss, parseCSVCellValue, parseCSVRows, parseCSVTable, prepareMigration, relativePath, resolveLink, saveMigration}
