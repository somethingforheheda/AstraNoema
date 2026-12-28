// Auto-generated from web/month-view.ts by ops/web-build.ts. Do not edit directly.
import {S, title} from './state.js'
import {cell, column, dayKey, plusDays, setCell} from './model.js'
import {btn, div, grow, ib, icon, item, L, pageIcon, pop, span, stop} from './ui.js'
import {calendarGrid, dateLabel, recordChange, weekLabels} from './properties.js'
import {monthWindow, moveSpan, readSpan, reserveLane, resizeSpan, spanValue} from './calendar-range.js'
function place(el, part, lane) {
  el.style.gridRow = String(part.week + 2);
  el.style.gridColumn = part.first % 7 + 1 + " / span " + (part.last - part.first + 1);
  el.style.setProperty("--lane", String(lane));
  el.classList.toggle("continues-before", !part.head);
  el.classList.toggle("continues-after", !part.tail);
}
function same(a, b) {
  return a?.start === b?.start && a?.end === b?.end && a?.invalidEnd === b?.invalidEnd;
}
function monthView(ctx, c, month, weekStart, card) {
  const doc = S.doc, team = S.team;
  if (!doc) return div("empty-state");
  const grid = div("calendar-grid", weekLabels(weekStart).map((label) => div("calendar-week", label)));
  const days = calendarGrid(month, (d, key, other) => ({ d, key, other }), weekStart);
  const keys = days.map((d) => d.key), segments = monthWindow(keys);
  const weeks = Array.from({ length: days.length / 7 }, () => ({ lanes: [], more: false }));
  const hidden = days.map(() => []);
  const placed = [];
  const today = dayKey();
  for (const page of ctx.rows) {
    const range = readSpan(cell(doc, page, c));
    if (!range) continue;
    for (const part of segments(range)) {
      const week = weeks[part.week];
      const lane = reserveLane(week.lanes, part);
      if (lane >= 0) placed.push({ page, range, part, lane });
      else {
        week.more = true;
        for (let d = part.first; d <= part.last; d++) hidden[d].push(page);
      }
    }
  }
  const writable = (page) => c.type === "date" && !ctx.locked && !page.locked && !page.trash && !ctx.db.trash && page.db === ctx.db.id && doc.pages[page.id] === page && (!team || !team.ended && team.access === ctx.access && team.canEdit(page) && !team.columnLocked(ctx, c));
  const current = (page, previous) => !previous?.invalidEnd && grid.isConnected && S.doc === doc && S.team === team && ctx.root.contains(grid) && doc.dbs[ctx.db.id] === ctx.db && column(ctx.db, c.id) === c && ctx.v.layout === "calendar" && writable(page) && same(readSpan(cell(doc, page, c)), previous);
  const save = (page, previous, next) => {
    if (same(previous, next) || !current(page, previous)) return;
    recordChange(ctx, page, false, () => setCell(doc, page, c, spanValue(next)));
  };
  const cells = days.map(({ d, key, other }, i) => {
    const add = !ctx.locked && !ctx.orderLocked && c.type === "date" && !team?.columnLocked(ctx, c);
    const day = div(
      "month-cell" + (other ? " adjacent" : "") + (key === today ? " current-day" : ""),
      div(
        "date-number",
        add ? ib("plus", L("\u5728\u6B64\u65E5\u671F\u65B0\u5EFA", "New on this date"), () => ctx.add({ day: key }), "tiny", 15) : null,
        grow(),
        span("", d.getDate() === 1 ? L(
          d.getMonth() + 1 + "\u67081\u65E5",
          d.toLocaleDateString("en", { month: "short", day: "numeric" })
        ) : String(d.getDate()))
      )
    );
    day.dataset.day = key;
    const row = Math.floor(i / 7), week = weeks[row];
    day.style.gridColumn = String(i % 7 + 1);
    day.style.gridRow = String(row + 2);
    day.style.setProperty("--slots", String(week.lanes.length + Number(week.more)));
    if (hidden[i].length) day.append(btn(null, "+" + hidden[i].length + L(" \u6761", " more"), (_e, anchor) => {
      pop(anchor, hidden[i].map((p) => item(pageIcon(p), title(p), () => ctx.open(p))));
    }, "btn small subtle calendar-more"));
    if (add) day.ondblclick = (e) => {
      if (e.target === day) ctx.add({ day: key });
    };
    grid.append(day);
    return day;
  });
  function dayAt(x, y) {
    const bounds = grid.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return "";
    let week = 0;
    for (; week < weeks.length; week++) {
      const row = cells[week * 7].getBoundingClientRect();
      if (y < row.top) return "";
      if (y < row.bottom) break;
    }
    if (week === weeks.length) return "";
    let col = 0;
    while (col < 6 && x >= cells[col].getBoundingClientRect().right) col++;
    return keys[week * 7 + col];
  }
  let preview;
  const ghosts = [];
  function clearPreview() {
    preview = void 0;
    for (const ghost of ghosts) ghost.remove();
    ghosts.length = 0;
    grid.querySelectorAll(".range-source").forEach((node) => node.classList.remove("range-source"));
  }
  function show(page, range, lane) {
    if (same(preview, range)) return;
    clearPreview();
    preview = range;
    for (const node of grid.querySelectorAll(".record-calendar"))
      if (node.dataset.row === page.id) node.classList.add("range-source");
    for (const part of segments(range)) {
      const ghost = div("calendar-ghost", span("truncate", title(page)));
      ghost.setAttribute("aria-hidden", "true");
      place(ghost, part, Math.min(lane, Math.max(0, weeks[part.week].lanes.length - 1)));
      ghosts.push(ghost);
      grid.append(ghost);
    }
  }
  function resize(entry, edge, handle, e) {
    const { page, range, lane } = entry;
    if (e.button || !e.isPrimary || !current(page, range)) return;
    stop(e);
    const id = e.pointerId;
    handle.setPointerCapture(id);
    const events = new AbortController();
    const opts = { signal: events.signal, capture: true };
    const tip = span("calendar-resize-tip", "");
    tip.setAttribute("role", "status");
    const finish = () => {
      events.abort();
      grid.classList.remove("is-resizing");
      tip.remove();
      clearPreview();
    };
    const update = (ev) => {
      const key = dayAt(ev.clientX, ev.clientY);
      if (!key) {
        clearPreview();
        tip.hidden = true;
        return;
      }
      const next = resizeSpan(range, edge, key);
      if (!same(preview, next)) {
        show(page, next, lane);
        const days2 = 1 + (Date.parse(next.end.slice(0, 10)) - Date.parse(next.start.slice(0, 10))) / 864e5;
        tip.textContent = dateLabel(spanValue(next), c) + " \xB7 " + days2 + L(" \u5929", days2 === 1 ? " day" : " days");
        tip.hidden = false;
      }
      tip.style.left = Math.max(6, Math.min(innerWidth - tip.offsetWidth - 6, ev.clientX + 14)) + "px";
      tip.style.top = (ev.clientY > 54 ? ev.clientY - 41 : ev.clientY + 18) + "px";
      return next;
    };
    tip.hidden = true;
    document.body.append(tip);
    grid.classList.add("is-resizing");
    window.addEventListener("pointermove", (ev) => {
      if (ev.pointerId !== id) return;
      if (!current(page, range)) return finish();
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= 3 || preview) update(ev);
    }, opts);
    window.addEventListener("pointerup", (ev) => {
      if (ev.pointerId !== id) return;
      stop(ev);
      const next = preview && current(page, range) ? update(ev) : void 0;
      finish();
      if (next) save(page, range, next);
    }, opts);
    window.addEventListener("pointercancel", (ev) => {
      if (ev.pointerId === id) finish();
    }, opts);
    window.addEventListener("lostpointercapture", (ev) => {
      if (ev.pointerId === id) finish();
    }, opts);
    window.addEventListener("blur", finish, opts);
    window.addEventListener("bl:end", finish, opts);
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        stop(ev);
        ev.stopImmediatePropagation();
        finish();
      }
    }, opts);
  }
  function grip(entry, edge) {
    const { page, range } = entry;
    const start = edge === "left";
    const handle = span("calendar-resize " + edge);
    handle.dataset.tip = "";
    const label = start ? L("\u8C03\u6574\u5F00\u59CB\u65E5\u671F", "Resize start date") : L("\u8C03\u6574\u7ED3\u675F\u65E5\u671F", "Resize end date");
    handle.setAttribute("aria-label", label + " \xB7 " + title(page));
    handle.setAttribute("role", "slider");
    const value = (start ? range.start : range.end).slice(0, 10);
    const ordinal = (stamp) => String(Date.parse(stamp.slice(0, 10)) / 864e5);
    const min = resizeSpan(range, edge, "0000-01-01"), max = resizeSpan(range, edge, "9999-12-31");
    handle.setAttribute("aria-valuetext", value);
    handle.setAttribute("aria-valuenow", ordinal(value));
    handle.setAttribute("aria-valuemin", ordinal(start ? min.start : min.end));
    handle.setAttribute("aria-valuemax", ordinal(start ? max.start : max.end));
    handle.tabIndex = 0;
    handle.onpointerdown = (e) => resize(entry, edge, handle, e);
    handle.onclick = handle.ondblclick = stop;
    handle.onkeydown = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      stop(e);
      const delta = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 7 : 1);
      const key = plusDays(delta, value);
      const parent = ctx.root.parentElement;
      if (!key || !parent) return;
      save(page, range, resizeSpan(range, edge, key));
      if (!handle.isConnected && document.activeElement === document.body) {
        const id = CSS.escape(page.id);
        parent.querySelector('.record-calendar[data-row="' + id + '"] .calendar-resize.' + edge)?.focus({ preventScroll: true });
      }
    };
    return handle;
  }
  let move;
  for (const entry of placed) {
    const { page, part, lane, range } = entry;
    const node = card(ctx, page, "calendar");
    place(node, part, lane);
    node.dataset.calendarSegment = page.id + "/" + keys[0] + "/" + part.week;
    node.dataset.start = keys[part.first];
    node.dataset.end = keys[part.last];
    node.dataset.tip = range.invalidEnd ? L("\u7ED3\u675F\u65E5\u671F\u65E0\u6548\uFF0C\u8BF7\u6253\u5F00\u8BB0\u5F55\u4FEE\u6B63", "Open this record to correct its end date") : dateLabel(spanValue(range), c);
    if (range.invalidEnd) node.prepend(icon("alert", 14));
    if (!range.invalidEnd && writable(page)) {
      if (part.head) node.prepend(grip(entry, "left"));
      if (part.tail) node.append(grip(entry, "right"));
      let anchor = "";
      node.addEventListener("pointerdown", (ev) => {
        anchor = dayAt(ev.clientX, ev.clientY);
      });
      node.addEventListener("dragstart", (ev) => {
        if (grid.classList.contains("is-resizing") || !current(page, range)) {
          stop(ev);
          S.drag = null;
          return;
        }
        move = { page, range, lane, anchor: anchor || keys[part.first] };
      });
      node.addEventListener("dragend", () => {
        move = void 0;
        clearPreview();
      });
    } else node.draggable = false;
    grid.append(node);
  }
  const drag = (ev) => {
    const data = S.drag;
    if (data?.type !== "dbrow" || data.db !== ctx.db.id || !data.row) return;
    stop(ev);
    const key = dayAt(ev.clientX, ev.clientY), page = doc.pages[data.row];
    const source = move?.page.id === data.row ? move : void 0;
    const before = source ? source.range : page && readSpan(cell(doc, page, c));
    if (!key || !page || !current(page, before)) return clearPreview();
    const next = before ? moveSpan(before, source?.anchor || before.start.slice(0, 10), key) : { start: key, end: key };
    if (ev.type === "drop") {
      S.drag = null;
      move = void 0;
      clearPreview();
      save(page, before, next);
    } else show(page, next, source?.lane || 0);
  };
  grid.addEventListener("dragover", drag, true);
  grid.addEventListener("drop", drag, true);
  grid.addEventListener("dragleave", (e) => {
    if (!(e.relatedTarget instanceof Node && grid.contains(e.relatedTarget))) clearPreview();
  });
  return grid;
}
export {monthView}
