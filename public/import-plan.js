// Auto-generated from web/import-plan.ts by ops/web-build.ts. Do not edit directly.
import {clone, col, createDB, empty, markdownFence, newPage, personMatcher, tagTypes, workspace, invalidateDB} from './model.js'
import {markdownLoss, parseCSVCellValue} from './migration.js'
import {receiptDigest} from './import-receipt.js'
const issueLabels = {
  heading: ["\u56DB\u7EA7\u53CA\u66F4\u6DF1\u7684\u6807\u9898\u8F6C\u4E3A\u4E09\u7EA7\u6807\u9898", "Headings below level 3 become level 3"],
  depth: ["\u7F29\u8FDB\u8D85\u8FC7\u516B\u5C42\uFF0C\u4FDD\u7559\u5230\u7B2C\u516B\u5C42", "Indentation is limited to eight levels"],
  fence: ["\u4EE3\u7801\u56F4\u680F\u672A\u95ED\u5408\uFF0C\u4F59\u4E0B\u6587\u5B57\u8F6C\u4E3A\u4EE3\u7801\u5757", "The unclosed code fence turns the remaining text into code"],
  image: ["\u56FE\u7247\u4F7F\u7528\u5916\u90E8\u5730\u5740\uFF0C\u8BBF\u95EE\u65F6\u4F1A\u4ECE\u539F\u7AD9\u52A0\u8F7D", "This image will load from its original site when viewed"],
  unresolved: ["\u627E\u4E0D\u5230\u672C\u5730\u6587\u4EF6\uFF0C\u4FDD\u7559\u94FE\u63A5\u6587\u5B57", "Local file not found. Keep the link text"],
  ambiguous: ["\u6709\u540C\u540D\u8BB0\u5F55\uFF0C\u6B63\u6587\u4FDD\u7559\u4E3A\u72EC\u7ACB\u9875\u9762", "Ambiguous record. Keep its text on a separate page"],
  header: ["\u5217\u540D\u4E3A\u7A7A\u3001\u91CD\u590D\u6216\u5305\u542B\u9996\u5C3E\u7A7A\u683C\uFF0C\u5DF2\u8C03\u6574\u540D\u79F0", "Empty, duplicate or padded header renamed"],
  skipped: ["\u6B64\u5217\u4F1A\u8DF3\u8FC7", "This column will be skipped"],
  number: ["\u65E0\u6CD5\u8F6C\u4E3A\u6570\u5B57\uFF0C\u4FDD\u7559\u7A7A\u503C", "Invalid number. Leave blank"],
  precision: ["\u8F6C\u4E3A\u6570\u5B57\u4F1A\u6539\u53D8\u524D\u5BFC\u96F6\u6216\u7CBE\u5EA6", "Number conversion changes leading zeros or precision"],
  date: ["\u65E0\u6CD5\u8BC6\u522B\u65E5\u671F\uFF0C\u4FDD\u7559\u7A7A\u503C", "Invalid date. Leave blank"],
  "plain-date": ["\u65E5\u671F\u683C\u5F0F\u4E0D\u7EDF\u4E00\uFF0C\u6574\u5217\u4FDD\u7559\u4E3A\u6587\u672C", "Mixed date formats. Keep the column as text"],
  end: ["\u65E5\u671F\u8303\u56F4\u4E0D\u5B8C\u6574\uFF0C\u4EC5\u4FDD\u7559\u5F00\u59CB\u65E5\u671F", "Incomplete date range. Keep only the start date"],
  minute: ["\u65F6\u95F4\u7CBE\u5EA6\u6216\u65F6\u533A\u4FE1\u606F\u4F1A\u53D8\u5316", "Time precision or time zone information will change"],
  check: ["\u65E0\u6CD5\u8BC6\u522B\uFF0C\u6309\u672A\u52FE\u9009\u5904\u7406", "Unknown checkbox value. Treat as unchecked"],
  person: ["\u53EA\u5173\u8054\u53EF\u552F\u4E00\u8BC6\u522B\u7684\u6210\u5458", "Only link uniquely matched members"],
  option: ["\u65E0\u6743\u65B0\u589E\u9009\u9879\uFF0C\u4EC5\u4FDD\u7559\u5DF2\u6709\u9009\u9879", "Only existing options can be used"]
};
const maxIssues = 120;
function issue(report, entry) {
  report.count++;
  if (report.issues.length < maxIssues) report.issues.push(entry);
}
function checkMarkdown(report, path, source, body) {
  if (/\.txt$/i.test(path)) return;
  const first = source.slice(0, source.length - body.length).split(/\r\n?|\n/).length;
  let fence = "", opening = 0;
  for (const [index, line] of body.split(/\r\n?|\n/).entries()) {
    const marker = markdownFence(line, fence);
    if (marker) {
      if (!fence) opening = index + first;
      fence = fence ? "" : marker;
      continue;
    }
    if (fence) continue;
    const reduced = markdownLoss(line);
    if (reduced) issue(report, { path, line: first + index, kind: reduced });
    const linked = line.trim().match(/^(!?)\[[^\]]*\]\(([^)]+)\)$/);
    if (!linked) continue;
    const url = linked[2];
    if (!/^(https?:|mailto:|#)/i.test(url)) issue(report, { path, line: first + index, kind: "unresolved" });
    else if (linked[1] && /^https:\/\//i.test(url))
      issue(report, { path, line: first + index, kind: /\/api\/assets\/[a-f0-9]{64}(?:[?#]|$)/i.test(url) ? "unresolved" : "image" });
  }
  if (fence) issue(report, { path, line: opening, kind: "fence" });
}
function conversionLoss(c, text, value) {
  const clean = text.trim();
  if (!clean) return;
  if (c.type === "number") {
    if (typeof value !== "number") return "number";
    if (/^[-+]?0\d/.test(clean) || Number.isInteger(value) && !Number.isSafeInteger(value)) return "precision";
  }
  if (c.type === "date") {
    if (!value) return "date";
    if (/(?:→|～|至|\s-\s)/.test(clean) && typeof value === "string") return "end";
    if (/\d:\d\d:|\d(?:Z|[+-]\d\d:?\d\d)$/i.test(clean)) return "minute";
  }
  if (c.type === "check" && value === false && !/^(0|false|n|no|否|未完成|未勾选|unchecked|☐)$/i.test(clean)) return "check";
}
function planCSV(path, sheet, fields, target, options) {
  const doc = workspace();
  const host = target ? void 0 : newPage(path.replace(/\.[^.]*$/, ""), null, { database: true, full: true });
  if (host) {
    doc.pages[host.id] = host;
    host.blocks = [createDB(doc, host, host.title, [])];
  }
  const db = target ? clone(target) : doc.dbs[host.blocks[0].db];
  const taken = new Set(db.columns.map((c) => c.name));
  const columns = fields.map((f, i) => {
    if (f.target === "skip") return null;
    if (f.target) {
      const match = db.columns.find((c) => c.id === f.target);
      if (!match || options.readOnly.includes(match.id)) throw Error("\u5217\u6743\u9650\u5DF2\u53D8\u5316");
      return match;
    }
    if (!options.allowNew) throw Error("\u65E0\u6743\u65B0\u589E\u5217");
    const base = f.name || sheet.top[i];
    let name = base, n = 2;
    while (taken.has(name)) name = base + " " + n++;
    taken.add(name);
    const created = col(!target && !i ? "title" : f.type === "title" ? "text" : f.type, name);
    db.columns.push(created);
    return created;
  });
  const { origin } = sheet;
  const plan = { db, host, records: [], columns, count: 0, issues: [], lines: origin.lines, existing: !!target };
  const people = personMatcher(options.people);
  const allowed = columns.map((c) => c && !options.allowNew && tagTypes.includes(c.type) ? new Set(c.options?.map((o) => o.name)) : null);
  columns.forEach((c, i) => {
    const raw = origin.headers[i] || "";
    if (raw !== sheet.top[i]) issue(plan, { path, line: origin.heading, column: i + 1, kind: "header", sample: raw.slice(0, 80) });
    if (!c) issue(plan, { path, line: origin.heading, column: i + 1, kind: "skipped", sample: sheet.top[i].slice(0, 80) });
  });
  const defaults = db.columns.filter((c) => c.type === "status" && c.options?.length && !options.readOnly.includes(c.id));
  for (const [index, cells] of sheet.rows.entries()) {
    const record = newPage("", db.page, { db: db.id, num: ++db.seq });
    db.order.push(record.id);
    for (const c of defaults) record.props[c.id] = c.options[0].name;
    cells.forEach((raw, i) => {
      const c = columns[i];
      if (!c) return;
      const person = c.type === "person" ? people(raw) : void 0;
      let value = person ? person.ids : parseCSVCellValue(doc, c, raw, { add: options.allowNew });
      let kind = person?.unmatched ? "person" : conversionLoss(c, raw, value);
      const choices = allowed[i];
      if (choices && !empty(value)) {
        const requested = Array.isArray(value) ? value : [value];
        const accepted = requested.filter((v) => choices.has(v));
        if (accepted.length !== requested.length) kind = "option";
        value = c.type === "multi" ? accepted : accepted[0] || "";
      }
      if (kind) issue(plan, { path, line: origin.lines[index], column: i + 1, kind, sample: raw.slice(0, 80) });
      if (c.type === "title") record.title = String(value ?? "");
      else if (empty(value)) delete record.props[c.id];
      else record.props[c.id] = value;
    });
    plan.records.push(record);
  }
  return plan;
}
function applyCSV(doc, plan, db) {
  if (db) {
    for (const [i, c] of plan.db.columns.entries()) {
      const previous = db.columns[i];
      if (!previous) db.columns.push(c);
      else if (previous.options?.length !== c.options?.length) previous.options = c.options;
    }
    db.seq = plan.db.seq;
    for (const p of plan.records) db.order.push(p.id);
  } else if (plan.host) {
    doc.dbs[plan.db.id] = plan.db;
    doc.pages[plan.host.id] = plan.host;
    if (!doc.home) doc.home = plan.host.id;
  }
  for (const p of plan.records) doc.pages[p.id] = p;
  invalidateDB(db || plan.db, doc);
}
function mappingProof(plan) {
  return receiptDigest(plan.columns.map((c) => c ? [plan.existing ? c.id : "", c.name, c.type] : null));
}
function outputProof(pages) {
  const ordered = (value) => {
    if (Array.isArray(value)) return value.map(ordered);
    if (value && typeof value === "object") return Object.keys(value).sort().map((k) => [k, ordered(value[k])]);
    return value;
  };
  return receiptDigest(pages.map((p) => [p.id, p.parent, p.db || "", p.title, ordered(p.blocks), ordered(p.props)]));
}
export {applyCSV, checkMarkdown, issueLabels, mappingProof, outputProof, planCSV}
