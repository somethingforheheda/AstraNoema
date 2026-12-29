// Auto-generated from web/calendar-projection.ts by ops/web-build.ts. Do not edit directly.
import {CalendarError, compareRevision} from './calendar-feed.js'
import {block, clone, col, createDB, dayRange, escapeText, newPage, newView, row, uid, workspace} from './model.js'
const encoder = new TextEncoder();
async function hash(values2) {
  if (!globalThis.crypto?.subtle) throw new CalendarError("\u8BF7\u5728\u5B89\u5168\u4E0A\u4E0B\u6587\u4E2D\u4F7F\u7528\u65E5\u5386\u540C\u6B65\u3002", "Use a secure context for calendar sync.");
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(values2)));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}
async function calendarKey(scope, identity, label, name = "") {
  const owner = await hash(["calendar-owner-v1", scope]);
  const source = await hash(["calendar-v1", scope, ...identity ? ["id", identity] : ["name", label, name]]);
  return owner.slice(0, 12) + source.slice(0, 52);
}
const calendarConflict = () => new CalendarError("\u65E5\u5386\u5185\u5BB9\u3001\u4F4D\u7F6E\u6216\u6743\u9650\u5DF2\u53D8\u52A8\u3002\u8BF7\u68C0\u67E5\u539F\u9875\uFF0C\u91CD\u65B0\u9884\u89C8\u3002", "The calendar, its location or access changed. Check the original and preview again.");
const calendarMismatch = () => new CalendarError("\u6587\u4EF6\u6765\u6E90\u4E0E\u5F53\u524D\u65E5\u5386\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u9009\u62E9\u540C\u4E00\u6765\u6E90\u7684\u5BFC\u51FA\u6587\u4EF6\u3002", "The file does not match this calendar. Choose an export from the same source.");
const nothing = () => new CalendarError("\u8303\u56F4\u5185\u6CA1\u6709\u6D3B\u52A8\uFF0C\u8BF7\u8C03\u6574\u65E5\u671F\u6216\u6838\u5BF9\u6587\u4EF6\u3002", "No events in range. Adjust the dates or check the file.");
const prefix = (key) => "ics1" + key.slice(0, 32);
function calendarDetails(host) {
  const header = host.blocks[0];
  const match = header?.id?.match(/^ical([in])([a-f0-9]{64})$/);
  const data = header?.html?.match(/ · ([^ <]+) · (\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d)<br>/);
  if (!match || !host.id.startsWith(prefix(match[2])) || !data || header.type !== "callout" || !["\u{1F4C5}", "\u23F8"].includes(header.emoji || "")) throw calendarConflict();
  const [, zone, from, to] = data;
  return { zone, from, to, active: header.emoji === "\u{1F4C5}", key: match[2], withId: match[1] === "i" };
}
function findCalendar(doc, key) {
  const hosts = Object.values(doc.pages).filter((p) => p.id.startsWith(prefix(key)));
  if (!hosts.length) return;
  const host = hosts[0], source = host.blocks[1], db = source?.db && doc.dbs[source.db];
  if (hosts.length !== 1 || host.trash || !host.locked || host.parent || host.db || host.blocks.length !== 2 || calendarDetails(host).key !== key || source?.type !== "database" || source.linked || !db || !db.locked || db.page !== host.id || db.trash || db.templates.length || db.order.length !== new Set(db.order).size || Object.values(doc.pages).filter((p) => p.db === db.id).length !== db.order.length) throw calendarConflict();
  const rows = db.order.map((id) => {
    const p = doc.pages[id];
    if (!p || p.trash || !p.locked || p.db !== db.id || p.parent !== host.id || p.blocks.length !== 1 || p.blocks[0]?.type !== "text" || typeof p.props.icalUID !== "string" || !p.props.icalOccurrence) throw calendarConflict();
    return p;
  });
  return { host, db, rows };
}
const technical = ["icalUID", "icalOccurrence", "icalSequence", "icalStamp", "icalBase", "icalReason", "icalOff"];
function emptyCalendar(key, label, withId, L) {
  const host = newPage(label, null, { id: prefix(key) + uid(), locked: true, full: true, icon: "\u{1F4C5}", blocks: [] });
  const doc = workspace();
  const columns = [
    col("title", L("\u6D3B\u52A8", "Event")),
    col("date", L("\u65E5\u671F", "Date"), 218, { id: "icalDay" }),
    col("text", L("\u5F00\u59CB", "Start"), 188, { id: "icalStart" }),
    col("text", L("\u7ED3\u675F\uFF08\u4E0D\u542B\uFF09", "End (exclusive)"), 188, { id: "icalEnd" }),
    col("text", L("\u6765\u6E90\u65F6\u533A", "Source zone"), 170, { id: "icalZone" }),
    col("text", L("\u5730\u70B9", "Location"), 185, { id: "icalPlace" }),
    col("text", L("\u72B6\u6001", "Status"), 120, { id: "icalStatus" }),
    ...technical.map((id) => col(id === "icalSequence" ? "number" : id === "icalOff" ? "check" : "text", id, void 0, { id, hideOnPage: true }))
  ];
  const view = (layout, name, history = false) => newView(layout, name, {
    date: "icalDay",
    hidden: [...technical],
    filters: [{ col: "icalOff", op: history ? "checked" : "unchecked" }],
    sorts: [{ col: "icalStart" }],
    showNew: false,
    showEdit: false,
    showPageIcon: false
  });
  const source = createDB(doc, host, label, columns, [
    view("calendar", L("\u65E5\u5386", "Calendar")),
    view("table", L("\u65E5\u7A0B", "Agenda")),
    view("table", L("\u5DF2\u53D6\u6D88\u6216\u79FB\u9664", "Cancelled or removed"), true)
  ]);
  const db = doc.dbs[source.db];
  db.locked = true;
  host.blocks.push(block("callout", "", { id: "ical" + (withId ? "i" : "n") + key }), source);
  return { host, db, rows: [] };
}
const markup = (text) => escapeText(text).replace(/\r?\n/g, "<br>");
function values(props) {
  return [...dayRange(props.icalDay), props.icalStart, props.icalEnd, props.icalZone, props.icalPlace, props.icalStatus, ...technical.map((k) => props[k])];
}
function checksum({ host, db, rows }, caption) {
  const header = host.blocks[0];
  return hash([
    host.id,
    header.id,
    header.emoji,
    caption,
    db.id,
    db.title,
    db.columns.map((c) => [c.id, c.type]),
    rows.map((p) => [p.id, p.title, p.blocks[0].id, p.blocks[0].html || "", values(p.props)])
  ]);
}
async function verify(data) {
  const caption = data.host.blocks[0].html || "";
  const raw = caption.slice(0, -12);
  if (caption !== raw + (await checksum(data, raw)).slice(0, 12)) throw calendarConflict();
}
async function finish(plan, active, L) {
  if (!plan.changed) return plan;
  const { zone, from, to } = plan.range;
  const header = plan.host.blocks[0];
  header.emoji = active ? "\u{1F4C5}" : "\u23F8";
  const mode = active ? L("\u53EA\u8BFB \xB7 \u624B\u52A8\u66F4\u65B0", "Read-only \xB7 Manual updates") : L("\u5DF2\u65AD\u5F00 \xB7 \u4FDD\u7559\u5FEB\u7167", "Disconnected \xB7 Snapshot retained");
  const updated = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  const caption = markup([mode, zone, from + " \u2192 " + to].join(" \xB7 ") + "\n" + L("\u66F4\u65B0\u4E8E ", "Updated ") + updated + L(" \xB7 \u7248\u672C ", " \xB7 Version "));
  header.html = caption + (await checksum(plan, caption)).slice(0, 12);
  plan.host.updated = Date.now();
  return plan;
}
function version(p) {
  return { sequence: Number(p.props.icalSequence), stamp: String(p.props.icalStamp || "") };
}
function baseOf(p) {
  const [sequence, stamp] = String(p.props.icalBase || "0/").split("/");
  return { sequence: Number(sequence), stamp: stamp || "" };
}
const packed = (v) => v.sequence + "/" + v.stamp;
function propsFor(item, token, base, L) {
  return {
    icalDay: item.first === item.last ? item.first : { start: item.first, end: item.last },
    icalStart: item.start.replace("T", " "),
    icalEnd: item.end.replace("T", " "),
    icalZone: item.allDay ? L("\u5168\u5929", "All day") : item.zone,
    icalPlace: item.location,
    icalStatus: L("\u65E5\u7A0B", "Scheduled"),
    icalUID: token,
    icalOccurrence: item.occurrence,
    icalSequence: item.sequence,
    icalStamp: item.stamp,
    icalReason: item.detached ? "override" : "",
    icalOff: false,
    icalBase: packed(base)
  };
}
function overlaps(p, range) {
  const [start, end] = dayRange(p.props.icalDay);
  return start <= range.to && (end || start) >= range.from;
}
const isCancelled = (p) => p.props.icalReason === "series" || p.props.icalReason === "instance";
const keyOf = (token, occurrence) => token + "|" + occurrence;
async function planCalendar(key, label, prior, feed, whole, L) {
  const data = prior ? clone(prior) : emptyCalendar(key, label, !!feed?.identity, L);
  if (prior) await verify(data);
  const details = prior ? calendarDetails(data.host) : void 0;
  if (details && details.key !== key) throw calendarMismatch();
  const range = feed?.range || details;
  if (!range) throw nothing();
  const plan = { ...data, range, changed: false, added: 0, updated: 0, stale: 0, cancelled: 0, removed: 0, write: [] };
  if (!feed) {
    plan.changed = !!details?.active;
    return finish(plan, false, L);
  }
  if (!prior && !feed.items.length) throw nothing();
  if (details && range.zone !== details.zone) throw new CalendarError("\u8BF7\u4F7F\u7528\u539F\u65E5\u5386\u7684\u663E\u793A\u65F6\u533A " + details.zone, "Use this calendar\u2019s display time zone " + details.zone);
  if (whole && (feed.method === "REQUEST" || feed.method === "CANCEL")) throw calendarMismatch();
  const en = plan.db.columns[0].name === "Event";
  const text = (zh, english) => en ? english : zh;
  const old = /* @__PURE__ */ new Map(), series = /* @__PURE__ */ new Map(), stopped = /* @__PURE__ */ new Map();
  for (const p of plan.rows) {
    const token = String(p.props.icalUID), id = keyOf(token, String(p.props.icalOccurrence));
    if (old.has(id)) throw calendarConflict();
    old.set(id, p);
    const before = series.get(token);
    if (!before || compareRevision(baseOf(p), before) > 0) series.set(token, baseOf(p));
    if (p.props.icalReason === "series") stopped.set(token, version(p));
  }
  const names = new Set([...feed.masters, ...feed.items, ...feed.cancelled, ...feed.outside].map((v) => v.uid));
  const tokens = /* @__PURE__ */ new Map();
  await Promise.all([...names].map(async (uid2) => tokens.set(uid2, (await hash([key, uid2])).slice(0, 32))));
  const tokenOf = (v) => tokens.get(v.uid);
  const heads = new Map(feed.masters.map((m) => [tokenOf(m), m]));
  const cancelled = new Map(feed.cancelled.map((c) => [keyOf(tokenOf(c), c.occurrence), c]));
  const movedOut = new Map(feed.outside.map((c) => [keyOf(tokenOf(c), c.occurrence), c]));
  const doc = workspace();
  doc.pages[plan.host.id] = plan.host;
  doc.dbs[plan.db.id] = plan.db;
  const write = (p) => {
    p.updated = Date.now();
    plan.write.push(p);
  };
  for (const item of feed.items) {
    const token = tokenOf(item), id = keyOf(token, item.occurrence), p = old.get(id);
    old.delete(id);
    const base = heads.get(token), before = series.get(token), stop = stopped.get(token);
    if (stop && compareRevision(item, stop) <= 0 || before && base && compareRevision(base, before) < 0 && compareRevision(item, before) <= 0 || p && (compareRevision(item, version(p)) < 0 || compareRevision(item, version(p)) === 0 && (isCancelled(p) || !whole && !item.detached && p.props.icalReason === "override"))) {
      plan.stale++;
      continue;
    }
    const props = propsFor(item, token, base || before || item, text);
    const title = item.title || text("\u672A\u547D\u540D\u6D3B\u52A8", "Untitled event"), html = markup(item.description);
    if (p) {
      if (p.title === title && p.blocks[0].html === html && JSON.stringify(values(p.props)) === JSON.stringify(values(props))) continue;
      Object.assign(p.props, props);
      p.title = title;
      p.blocks[0].html = html;
      write(p);
      plan.updated++;
    } else {
      const added = row(doc, plan.db, title, props, { locked: true, blocks: [block("text", "", { html })] });
      plan.rows.push(added);
      write(added);
      plan.added++;
    }
  }
  for (const [id, p] of old) {
    const token = String(p.props.icalUID), head = heads.get(token), exception = cancelled.get(id), moved = movedOut.get(id);
    cancelled.delete(id);
    const cancel = head?.cancelled ? head : exception;
    if (!cancel && (!overlaps(p, range) || !whole && !head && !moved || p.props.icalOff)) continue;
    const next = cancel || moved || head || version(p);
    if (compareRevision(next, version(p)) < 0) {
      plan.stale++;
      continue;
    }
    const reason = cancel ? head?.cancelled ? "series" : "instance" : "missing";
    if (p.props.icalReason === reason && compareRevision(next, version(p)) === 0) continue;
    Object.assign(p.props, {
      icalReason: reason,
      icalOff: true,
      icalSequence: next.sequence,
      icalStamp: next.stamp,
      icalStatus: cancel ? text("\u5DF2\u53D6\u6D88", "Cancelled") : text("\u5DF2\u79FB\u9664", "Removed")
    });
    if (head) p.props.icalBase = packed(head);
    write(p);
    if (cancel) plan.cancelled++;
    else plan.removed++;
  }
  const known = new Map(plan.rows.map((p) => [String(p.props.icalUID), p.title]));
  for (const entry of cancelled.values()) {
    const token = tokenOf(entry), when = entry.start.slice(0, 10);
    const head = heads.get(token), base = series.get(token);
    if (!known.has(token) || when < range.from || when > range.to || base && compareRevision(entry, base) < 0) continue;
    const props = {
      icalDay: when,
      icalStart: entry.start.replace("T", " "),
      icalEnd: "",
      icalPlace: "",
      icalZone: entry.zone || text("\u5168\u5929", "All day"),
      icalStatus: text("\u5DF2\u53D6\u6D88", "Cancelled"),
      icalUID: token,
      icalOccurrence: entry.occurrence,
      icalSequence: entry.sequence,
      icalStamp: entry.stamp,
      icalReason: "instance",
      icalOff: true,
      icalBase: packed(head || base || entry)
    };
    const tombstone = row(doc, plan.db, entry.title || known.get(token), props, { locked: true });
    plan.rows.push(tombstone);
    write(tombstone);
    plan.cancelled++;
  }
  if (plan.rows.length > 5e3) throw new CalendarError("\u672C\u65E5\u5386\u8BB0\u5F55\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u8BF7\u7F29\u5C0F\u8303\u56F4\u3002", "Calendar row limit reached. Select a smaller range.");
  plan.changed = !!plan.write.length || !details?.active || details.from !== range.from || details.to !== range.to;
  return finish(plan, true, text);
}
export {calendarConflict, calendarDetails, calendarKey, calendarMismatch, findCalendar, planCalendar}
