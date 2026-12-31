// Auto-generated from web/calendar-feed.ts by ops/web-build.ts. Do not edit directly.
const calendarBytes = 2 * 1024 * 1024;
const day = 864e5;
class CalendarError extends Error {
  english;
  constructor(zh, en) {
    super(zh);
    this.english = en;
  }
}
const malformed = () => new CalendarError("\u65E5\u5386\u6587\u4EF6\u683C\u5F0F\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u9009\u62E9 UTF-8 \u7F16\u7801\u7684 .ics \u6587\u4EF6\u3002", "Select a complete UTF-8 iCalendar (.ics) file.");
const invalidDate = () => new CalendarError("\u6D3B\u52A8\u7684\u65E5\u671F\u3001\u65F6\u533A\u6216\u7ED3\u675F\u65F6\u95F4\u65E0\u6548\u3002", "Invalid event date, time zone or end time.");
const unsupported = (key) => new CalendarError("\u6682\u4E0D\u652F\u6301\u6B64\u65E5\u5386\u89C4\u5219 \xB7 " + key, "Unsupported iCalendar rule \xB7 " + key);
const overflow = () => new CalendarError("\u6587\u4EF6\u8FC7\u5927\u6216\u91CD\u590D\u6B21\u6570\u8FC7\u591A\uFF0C\u8BF7\u7F29\u5C0F\u540C\u6B65\u8303\u56F4\u6216\u5206\u6279\u5BFC\u51FA\u3002", "Calendar is too large. Narrow the date range or export in smaller batches.");
const collision = () => new CalendarError("\u540C\u4E00\u6D3B\u52A8\u548C\u7248\u672C\u5728\u6587\u4EF6\u4E2D\u6709\u4E0D\u540C\u5185\u5BB9\u3002\u8BF7\u6838\u5BF9\u6765\u6E90\u540E\u91CD\u65B0\u5BFC\u51FA\u3002", "Conflicting entries for one event and revision. Check the source and re-export.");
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const dateTime = (t) => new Date(t).toISOString().slice(0, 19);
const week = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const getWeekday = (v) => {
  const i = week.indexOf(v);
  if (i < 0) throw unsupported("BYDAY");
  return i;
};
function dayValue(value) {
  const n = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(n) || dayKey(n) !== value || value < "1000-01-01" || value > "9998-12-31") throw invalidDate();
  return n;
}
const zoneNames = /* @__PURE__ */ new Map([
  ["China Standard Time", "Asia/Shanghai"],
  ["Taipei Standard Time", "Asia/Taipei"],
  ["Singapore Standard Time", "Asia/Singapore"],
  ["Tokyo Standard Time", "Asia/Tokyo"],
  ["India Standard Time", "Asia/Kolkata"],
  ["Eastern Standard Time", "America/New_York"],
  ["Central Standard Time", "America/Chicago"],
  ["Mountain Standard Time", "America/Denver"],
  ["Pacific Standard Time", "America/Los_Angeles"],
  ["GMT Standard Time", "Europe/London"],
  ["W. Europe Standard Time", "Europe/Berlin"],
  ["Romance Standard Time", "Europe/Paris"],
  ["AUS Eastern Standard Time", "Australia/Sydney"],
  ["New Zealand Standard Time", "Pacific/Auckland"]
]);
const formats = /* @__PURE__ */ new Map();
function formatter(zone) {
  let fmt = formats.get(zone);
  if (fmt !== void 0) return fmt;
  if (!zone || zone.length > 128) throw invalidDate();
  const offset = zone.match(/^(?:GMT|UTC)?([+-])(\d{1,2})(?::?(\d{2}))?$/i);
  if (offset) {
    const hours = Number(offset[2]), minutes = Number(offset[3] || 0);
    if (hours > 23 || minutes > 59) throw invalidDate();
    fmt = (offset[1] === "-" ? -1 : 1) * (hours * 60 + minutes) * 6e4;
  } else try {
    fmt = new Intl.DateTimeFormat("en-GB", { timeZone: zone, calendar: "gregory", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  } catch {
    throw new CalendarError("\u65E0\u6CD5\u8BC6\u522B\u65F6\u533A\uFF0C\u8BF7\u7528 IANA \u65F6\u533A\u6216 UTC \u91CD\u65B0\u5BFC\u51FA\u3002", "Unknown time zone. Re-export using an IANA zone or UTC.");
  }
  if (formats.size >= 64) formats.clear();
  formats.set(zone, fmt);
  return fmt;
}
function wallAt(time, zone) {
  if (zone === "UTC") return time;
  const fmt = formatter(zone);
  if (typeof fmt === "number") return time + fmt;
  const n = {};
  for (const part of fmt.formatToParts(time)) if (part.type !== "literal") n[part.type] = Number(part.value);
  return Date.UTC(n.year, n.month - 1, n.day, n.hour, n.minute, n.second);
}
function instant(value, generated = false) {
  const { wall, zone, allDay } = value;
  if (allDay || zone === "UTC") return wall;
  const before = wallAt(wall - day, zone) - (wall - day);
  const after = wallAt(wall + day, zone) - (wall + day);
  const a = wall - before, b = wall - after;
  if (before === after) return a;
  if (wallAt(a, zone) === wall) return a;
  if (wallAt(b, zone) === wall) return b;
  return generated ? NaN : a;
}
function parseStamp(prop, fallback) {
  const value = prop.value.trim(), kind = prop.params.get("VALUE")?.toUpperCase(), tz = prop.params.get("TZID");
  const m = value.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/i);
  if (!m) throw invalidDate();
  const allDay = !m[4], zone = allDay || m[7] ? "UTC" : tz || fallback;
  if (tz && (m[7] || allDay) || kind && kind !== (allDay ? "DATE" : "DATE-TIME")) throw invalidDate();
  const h = Number(m[4] || 0), min = Number(m[5] || 0), sec = Number(m[6] || 0);
  if (h > 23 || min > 59 || sec > 59) throw invalidDate();
  if (!allDay) formatter(zone);
  return { wall: dayValue(m[1] + "-" + m[2] + "-" + m[3]) + ((h * 60 + min) * 60 + sec) * 1e3, zone, allDay };
}
const stampKey = (m) => m.allDay ? dayKey(m.wall) : dateTime(instant(m)) + "Z";
function duration(start, end, period) {
  if (end && period) throw invalidDate();
  if (end) {
    const finish = parseStamp(end, start.zone);
    const length = instant(finish) - instant(start);
    if (start.allDay !== finish.allDay || length < 0 || start.allDay && length === 0) throw invalidDate();
    return start.allDay ? { days: length / day, exact: 0 } : { days: 0, exact: length };
  }
  if (!period) return;
  const m = period.match(/^\+?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/);
  if (!m || !m.slice(1).some(Boolean) || period.endsWith("T")) throw invalidDate();
  const [weeks, days, hours, minutes, seconds] = m.slice(1).map((n) => Number(n || 0));
  const span = { days: weeks * 7 + days, exact: ((hours * 60 + minutes) * 60 + seconds) * 1e3 };
  if (start.allDay && !span.days || span.days > 36600 || span.exact > 36600 * day || start.allDay && span.exact) throw invalidDate();
  return span;
}
function integer(v, min, max, zero = false) {
  const n = Number(v);
  if (!/^[+-]?\d+$/.test(v) || !Number.isSafeInteger(n) || n < min || n > max || !zero && !n) throw malformed();
  return n;
}
function rule(raw, start) {
  const items = /* @__PURE__ */ new Map();
  for (const part of raw.toUpperCase().replace(/;+$/, "").split(";")) {
    const [k, v, extra] = part.split("=");
    if (!v || extra !== void 0 || items.has(k) || v.length > 2048) throw malformed();
    if (!["FREQ", "COUNT", "UNTIL", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST", "BYHOUR", "BYMINUTE", "BYSECOND", "BYYEARDAY", "BYWEEKNO"].includes(k)) throw unsupported(k);
    items.set(k, v);
  }
  const frequency = items.get("FREQ") || "";
  if (!["SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(frequency)) throw unsupported("FREQ=" + frequency);
  if (items.has("COUNT") && items.has("UNTIL")) throw malformed();
  const interval = integer(items.get("INTERVAL") || "1", 1, 1e4);
  const count = items.has("COUNT") ? integer(items.get("COUNT"), 1, 2147483647) : Infinity;
  let until = Infinity;
  if (items.has("UNTIL")) {
    const when = parseStamp({ name: "UNTIL", params: /* @__PURE__ */ new Map(), value: items.get("UNTIL") }, start.zone);
    if (when.allDay !== start.allDay) throw invalidDate();
    until = instant(when);
  }
  const values = (k) => items.get(k)?.split(",") || [];
  const weekdays = values("BYDAY").map((v) => {
    const match = v.match(/^([+-]?\d+)?([A-Z]{2})$/);
    if (!match) throw unsupported("BYDAY");
    const ordinal = match[1] ? integer(match[1], -53, 53) : 0;
    if (ordinal && frequency !== "MONTHLY" && frequency !== "YEARLY") throw unsupported("BYDAY");
    return { weekday: getWeekday(match[2]), ordinal };
  });
  const monthDays = values("BYMONTHDAY").map((v) => integer(v, -31, 31));
  const months = values("BYMONTH").map((v) => integer(v, 1, 12));
  const positions = values("BYSETPOS").map((v) => integer(v, -366, 366));
  const yearDays = values("BYYEARDAY").map((v) => integer(v, -366, 366));
  const weeks = values("BYWEEKNO").map((v) => integer(v, -53, 53));
  const times = (key, max) => [...new Set(values(key).map((v) => integer(v, 0, max, true)))].sort((a, b) => a - b);
  const hours = times("BYHOUR", 23), minutes = times("BYMINUTE", 59), seconds = times("BYSECOND", 59);
  const hasTime = hours.length || minutes.length || seconds.length;
  if (start.allDay && (hasTime || unitOf(frequency) < day) || monthDays.length && frequency === "WEEKLY" || yearDays.length && ["DAILY", "WEEKLY", "MONTHLY"].includes(frequency) || weeks.length && (frequency !== "YEARLY" || weekdays.some((v) => v.ordinal)) || positions.length && !hasTime && !weekdays.length && !months.length && !monthDays.length && !weeks.length && !yearDays.length) throw malformed();
  if (weekdays.length > 64 || monthDays.length > 62 || months.length > 12 || positions.length > 732) throw overflow();
  return {
    frequency,
    weekdays,
    monthDays,
    months,
    positions,
    weekStart: getWeekday(items.get("WKST") || "MO"),
    interval,
    count,
    until,
    hours,
    minutes,
    seconds,
    yearDays,
    weeks
  };
}
const hour = 36e5, minute = 6e4;
const unitOf = (f) => f === "SECONDLY" ? 1e3 : f === "MINUTELY" ? minute : f === "HOURLY" ? hour : f === "DAILY" ? day : f === "WEEKLY" ? 7 * day : Infinity;
function firstWeek(year, wkst) {
  const fourth = Date.UTC(year, 0, 4);
  return fourth - (new Date(fourth).getUTCDay() - wkst + 7) % 7 * day;
}
function* repeats(start, rule2, from, through, budget) {
  const { frequency, weekdays, monthDays, months, positions, weekStart, count, until, interval, yearDays, weeks } = rule2;
  const initial = new Date(start.wall), year = initial.getUTCFullYear(), month = initial.getUTCMonth();
  const unit = unitOf(frequency);
  const base = Math.floor(start.wall / Math.min(day, unit)) * Math.min(day, unit);
  const period = (step) => {
    if (unit <= day) return base + step * unit;
    if (frequency === "WEEKLY") return base + day * (step * 7 - (initial.getUTCDay() - weekStart + 7) % 7);
    if (frequency === "MONTHLY") return Date.UTC(year, month + step, 1);
    return weeks.length ? firstWeek(year + step, weekStart) : Date.UTC(year + step, 0, 1);
  };
  if (instant(start) > until) throw invalidDate();
  let begin = 0, generated = 1;
  if (!Number.isFinite(count) && from > base) {
    const cursor = new Date(from);
    const offset = Number.isFinite(unit) ? (from - base) / unit : frequency === "MONTHLY" ? (cursor.getUTCFullYear() - year) * 12 + cursor.getUTCMonth() - month : cursor.getUTCFullYear() - year;
    begin = Math.max(0, Math.floor(offset / interval) - 1);
  }
  const times = (values, field, original, at) => unit > field ? values.length ? values : [original] : !values.length || values.includes(at) ? [at] : [];
  for (let i = begin; generated < count; i++) {
    const step = i * interval, boundary = period(step);
    if (!Number.isFinite(boundary) || boundary > through || boundary > until + day * 2) break;
    const end = unit <= day ? boundary + unit : period(step + 1);
    const clock = new Date(boundary);
    const hours = times(rule2.hours, hour, initial.getUTCHours(), clock.getUTCHours());
    const minutes = times(rule2.minutes, minute, initial.getUTCMinutes(), clock.getUTCMinutes());
    const seconds = times(rule2.seconds, 1e3, initial.getUTCSeconds(), clock.getUTCSeconds());
    const candidates = [];
    for (let date = Math.floor(boundary / day) * day; date < end; date += day) {
      if (--budget.days < 0) throw overflow();
      if (!hours.length || !minutes.length || !seconds.length) continue;
      const d = new Date(date), y = d.getUTCFullYear(), m = d.getUTCMonth(), dom = d.getUTCDate(), weekday = d.getUTCDay();
      if (months.length && !months.includes(m + 1)) continue;
      if (weeks.length) {
        const n = Math.floor((date - boundary) / (7 * day));
        if (!weeks.includes(n + 1) && !weeks.includes(n - (end - boundary) / (7 * day))) continue;
      }
      if (yearDays.length && !yearDays.includes((date - Date.UTC(y, 0, 1)) / day + 1) && !yearDays.includes((date - Date.UTC(y + 1, 0, 1)) / day)) continue;
      const defaultDay = !monthDays.length && !weekdays.length && !weeks.length && !yearDays.length;
      if (frequency === "YEARLY" && !months.length && defaultDay && m !== month) continue;
      if (frequency === "WEEKLY" && !weekdays.length && weekday !== initial.getUTCDay()) continue;
      if ((frequency === "MONTHLY" || frequency === "YEARLY") && defaultDay && dom !== initial.getUTCDate()) continue;
      const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      if (monthDays.length && !monthDays.includes(dom) && !monthDays.includes(dom - last - 1)) continue;
      if (weekdays.length) {
        const byYear = frequency === "YEARLY" && !months.length;
        const front = byYear ? (date - Date.UTC(y, 0, 1)) / day : dom - 1;
        const back = byYear ? (Date.UTC(y + 1, 0, 1) - date) / day - 1 : last - dom;
        if (!weekdays.some((v) => v.weekday === weekday && (!v.ordinal || v.ordinal === Math.floor(front / 7) + 1 || v.ordinal === -Math.floor(back / 7) - 1))) continue;
      }
      for (const h of hours) for (const m2 of minutes) for (const s of seconds) {
        if (--budget.times < 0) throw overflow();
        const wall = date + h * hour + m2 * minute + s * 1e3;
        if (positions.length && !Number.isFinite(instant({ ...start, wall }, true))) continue;
        candidates.push(wall);
      }
    }
    const wanted = positions.length ? Array.from(new Set(positions.map((n) => candidates[n > 0 ? n - 1 : candidates.length + n]).filter(Number.isFinite))).sort((a, b) => a - b) : candidates;
    for (const wall of wanted) {
      if (wall <= start.wall) continue;
      if (wall > through || generated >= count) return;
      const item = { ...start, wall };
      const time = instant(item, true);
      if (!Number.isFinite(time)) continue;
      if (time > until) return;
      generated++;
      yield item;
    }
  }
}
function property(line) {
  let quoted = false;
  const fields = [];
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (quoted || line[i] !== ";" && line[i] !== ":") continue;
    fields.push(line.slice(from, i));
    from = i + 1;
    if (line[i] !== ":") continue;
    const name = fields.shift().toUpperCase(), params = /* @__PURE__ */ new Map();
    for (const attr of fields) {
      const at = attr.indexOf("=");
      if (at <= 0) throw malformed();
      const key = attr.slice(0, at).toUpperCase(), value = attr.slice(at + 1);
      if (params.has(key)) throw malformed();
      params.set(key, value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value);
    }
    return { name, params, value: line.slice(from) };
  }
  throw malformed();
}
function unescapeText(s) {
  return s.replace(/\\([\\,;nN])/g, (_, c) => c === "N" || c === "n" ? "\n" : c).trim();
}
const compact = (s) => unescapeText(s).replace(/\s+/g, " ");
function getLine(properties, name) {
  const all = properties.filter((p) => p.name === name);
  if (all.length > 1) throw malformed();
  return all[0];
}
const get = (props, name) => getLine(props, name)?.value.trim() || "";
function readDateList(properties, name, zone, first) {
  const dates = [];
  if (!first) return dates;
  for (const p of properties.filter((p2) => p2.name === name)) {
    const period = p.params.get("VALUE")?.toUpperCase() === "PERIOD";
    if (period && (name !== "RDATE" || first.allDay)) throw invalidDate();
    const params = new Map(p.params);
    if (period) params.delete("VALUE");
    for (const value of p.value.split(",")) {
      const parts = value.split("/");
      if (parts.length !== (period ? 2 : 1)) throw invalidDate();
      const s = parseStamp({ ...p, params, value: parts[0] }, zone);
      if (period) {
        const end = parts[1];
        s.span = /^\+?P/.test(end) ? duration(s, void 0, end) : duration(s, { ...p, params, value: end }, "");
        if (!s.span || !s.span.days && !s.span.exact) throw invalidDate();
      }
      if (first.allDay !== s.allDay) throw invalidDate();
      dates.push(s);
      if (dates.length > 5e3) throw overflow();
    }
  }
  return dates;
}
function readEvent(props, zone, cancel, masterZone) {
  const uid = get(props, "UID"), title = compact(get(props, "SUMMARY")), location = compact(get(props, "LOCATION"));
  const description = unescapeText(get(props, "DESCRIPTION"));
  if (!uid || uid.length > 1024 || title.length > 1500 || location.length > 2048 || description.length > 1e5) throw malformed();
  const cancelled = cancel || get(props, "STATUS").toUpperCase() === "CANCELLED";
  const sequence = integer(get(props, "SEQUENCE") || "0", 0, 2147483647, true);
  const modified = getLine(props, "LAST-MODIFIED") || getLine(props, "DTSTAMP");
  const stamp = modified ? stampKey(parseStamp(modified, "UTC")) : "";
  const begin = getLine(props, "DTSTART"), start = begin ? parseStamp(begin, zone) : void 0;
  if (!start && !cancelled) throw invalidDate();
  const rid = getLine(props, "RECURRENCE-ID");
  if (rid?.params.has("RANGE")) throw unsupported("RANGE");
  const original = rid ? parseStamp(rid, masterZone || start?.zone || zone) : void 0;
  const length = start ? duration(start, getLine(props, "DTEND"), get(props, "DURATION")) : void 0;
  const rules = get(props, "RRULE");
  if (rules && rid || get(props, "EXRULE")) throw unsupported("EXRULE / RECURRENCE-ID");
  const repeat = rules && start ? rule(rules, start) : void 0;
  const dataZone = start?.zone || zone;
  return {
    uid,
    title,
    location,
    description,
    sequence,
    stamp,
    cancelled,
    start,
    original,
    duration: length,
    repeat,
    include: readDateList(props, "RDATE", dataZone, start),
    exclude: readDateList(props, "EXDATE", dataZone, start)
  };
}
function compareRevision(a, b) {
  return a.sequence - b.sequence || (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0);
}
function calendarEvents(text) {
  if (text.length > calendarBytes || new TextEncoder().encode(text).byteLength > calendarBytes) throw overflow();
  if (text.includes("\0")) throw malformed();
  const stack = [], headers = [], events = [];
  const aliases = /* @__PURE__ */ new Map();
  let timezone;
  let part, ended = false, ignored = 0;
  for (const raw of text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n")) {
    if (!raw.trim()) continue;
    if (ended) throw malformed();
    const group = raw.match(/^(BEGIN|END):([A-Za-z0-9-]+)\s*$/i);
    if (group) {
      const type = group[2].toUpperCase();
      if (group[1].toUpperCase() === "BEGIN") {
        if (!stack.length && type !== "VCALENDAR" || stack.length >= 10) throw malformed();
        if (type === "VEVENT") {
          if (stack.length !== 1 || part) throw malformed();
          part = [];
        } else if (stack.length === 1 && type === "VTIMEZONE") timezone = [];
        else if (stack.length === 1) ignored++;
        stack.push(type);
      } else {
        if (stack.pop() !== type) throw malformed();
        if (type === "VEVENT") {
          if (!part) throw malformed();
          events.push(part);
          if (events.length > 2500) throw overflow();
          part = void 0;
        }
        if (type === "VTIMEZONE" && timezone) {
          const id = get(timezone, "TZID"), location = get(timezone, "X-LIC-LOCATION");
          if (id && location) {
            if (aliases.has(id) && aliases.get(id) !== location) throw invalidDate();
            aliases.set(id, location);
          }
          timezone = void 0;
        }
        if (!stack.length) ended = true;
      }
      continue;
    }
    if (!stack.length) throw malformed();
    if (stack.length === 1) headers.push(property(raw));
    if (stack.length === 2 && part) part.push(property(raw));
    if (stack.length === 2 && timezone) timezone.push(property(raw));
  }
  if (!ended || stack.length || !events.length && get(headers, "VERSION") !== "2.0") throw malformed();
  const resolveZone = (value) => {
    const name = aliases.get(value) || value;
    return zoneNames.get(name) || name.replace(/^\//, "");
  };
  for (const row of events) for (const prop of row) {
    const zone = prop.params.get("TZID");
    if (zone) prop.params.set("TZID", resolveZone(zone));
  }
  for (const prop of headers) if (prop.name === "X-WR-TIMEZONE") prop.value = resolveZone(prop.value.trim());
  return { headers, events, ignored };
}
function instance(event, start, occurrence, zone, base) {
  const span = start.span || event.duration || base?.duration || { days: Number(start.allDay), exact: 0 };
  const first = instant(start);
  const last = instant({ ...start, wall: start.wall + span.days * day }) + span.exact;
  if (!Number.isFinite(last) || last < first) throw invalidDate();
  const local = (n) => start.allDay ? n : wallAt(n, zone);
  return {
    uid: event.uid,
    sequence: event.sequence,
    stamp: event.stamp,
    occurrence,
    cancelled: false,
    title: event.title || base?.title || "",
    location: event.location || base?.location || "",
    description: event.description || base?.description || "",
    start: start.allDay ? dayKey(first) : dateTime(local(first)),
    end: start.allDay ? dayKey(last) : dateTime(local(last)),
    first: dayKey(local(first)),
    last: dayKey(local(last > first ? last - 1e3 : last)),
    allDay: start.allDay,
    zone: start.allDay ? "" : start.zone,
    detached: !!event.original
  };
}
const revision = (v) => ({ uid: v.uid, sequence: v.sequence, stamp: v.stamp, cancelled: v.cancelled });
function readHeader(headers) {
  const name = compact(get(headers, "X-WR-CALNAME") || get(headers, "NAME"));
  const identity = get(headers, "UID") || get(headers, "X-WR-RELCALID");
  if (name.length > 500 || identity.length > 1024) throw malformed();
  return { name, identity };
}
function calendarInfo(text) {
  return readHeader(calendarEvents(text).headers);
}
function readCalendar(text, range) {
  const lower = dayValue(range.from), upper = dayValue(range.to);
  const limit = new Date(lower);
  limit.setUTCFullYear(limit.getUTCFullYear() + 2);
  if (upper < lower || upper >= limit.getTime()) throw new CalendarError("\u540C\u6B65\u8303\u56F4\u9700\u5728\u4E24\u5E74\u4EE5\u5185\u3002", "Select a range of no more than two years.");
  formatter(range.zone);
  const { headers, events, ignored } = calendarEvents(text);
  const { name, identity } = readHeader(headers);
  const method = get(headers, "METHOD").toUpperCase();
  if (method && !["PUBLISH", "REQUEST", "CANCEL"].includes(method)) throw unsupported("METHOD=" + method);
  const defaultZone = get(headers, "X-WR-TIMEZONE") || range.zone;
  const warnings = /* @__PURE__ */ new Set();
  if (ignored) warnings.add("components");
  const groups = /* @__PURE__ */ new Map();
  const detached = [];
  function collect(props) {
    const uid = get(props, "UID");
    const group = groups.get(uid) || /* @__PURE__ */ new Map();
    const event = readEvent(props, defaultZone, method === "CANCEL", group.get("*")?.start?.zone);
    const key = event.original ? stampKey(event.original) : "*";
    const prior = group.get(key);
    if (prior) {
      const delta = compareRevision(event, prior);
      if (!delta && JSON.stringify(prior) !== JSON.stringify(event)) throw collision();
      warnings.add("dedup");
      if (delta <= 0) return;
    }
    group.set(key, event);
    groups.set(uid, group);
  }
  for (const props of events) {
    if (getLine(props, "RECURRENCE-ID")) detached.push(props);
    else collect(props);
  }
  for (const props of detached) collect(props);
  const items = [], masters = [], cancelled = [], outside = [];
  const budget = { days: 15e5, times: 8e4 };
  let weight = 0;
  const add = (event, at, key, base) => {
    const item = instance(event, at, key, range.zone, base);
    if (item.first > range.to || item.last < range.from) {
      if (event.original) outside.push({ ...revision(event), occurrence: key });
      return;
    }
    weight += item.description.length + item.location.length + item.title.length + 512;
    if (items.length >= 2500 || weight > 4e6) throw overflow();
    items.push(item);
  };
  const cancel = (event, original, occurrence) => {
    const start = original.allDay ? dayKey(original.wall) : dateTime(wallAt(instant(original), range.zone));
    cancelled.push({ ...revision(event), occurrence, cancelled: true, start, title: event.title, zone: original.allDay ? "" : original.zone });
    if (cancelled.length > 2500) throw overflow();
  };
  for (const group of groups.values()) {
    const master = group.get("*");
    if (master) {
      masters.push(revision(master));
      group.delete("*");
    }
    if (master && !master.cancelled && master.start) {
      const first = master.start;
      const repeating = !!(master.repeat || master.include.length || master.exclude.length || group.size);
      const exceptions = new Set(master.exclude.map(stampKey)), seen = /* @__PURE__ */ new Set();
      const apply = (s) => {
        const occurrence = repeating ? stampKey(s) : "single";
        if (seen.has(occurrence)) return;
        seen.add(occurrence);
        const override = group.get(occurrence);
        if (override && override.sequence >= master.sequence) return;
        if (exceptions.has(occurrence)) {
          cancel(master, s, occurrence);
          return;
        }
        add(master, s, occurrence);
      };
      for (const s of master.include) if (s.span) apply(s);
      apply(first);
      const duration2 = master.duration;
      const from = lower - day * 3 - (duration2 ? duration2.days * day + duration2.exact : 0);
      if (master.repeat) for (const s of repeats(first, master.repeat, from, upper + day * 3, budget)) apply(s);
      for (const s of master.include) if (!s.span) apply(s);
    }
    for (const [occurrence, event] of group) {
      if (master && (master.sequence > event.sequence || master.cancelled && compareRevision(master, event) >= 0)) continue;
      if (master?.start && event.original && master.start.allDay !== event.original.allDay) throw invalidDate();
      if (event.cancelled && event.original) cancel(event, event.original, occurrence);
      else if (event.start) add(event, event.start, occurrence, master);
    }
  }
  items.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  return { name, identity, range, items, masters, cancelled, outside, method, warnings: [...warnings] };
}
export {CalendarError, calendarBytes, calendarInfo, compareRevision, readCalendar}
