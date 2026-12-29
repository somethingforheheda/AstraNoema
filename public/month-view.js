// Auto-generated from web/month-view.ts by ops/web-build.ts. Do not edit directly.
import {captureDateResize, dateEditor, dateHandle, sameSpan} from './calendar-edit.js'
import {S, hasPageAccess, sessionOwner, title} from './state.js'
import {cell, dayKey, trashed} from './model.js'
import {btn, dismiss, div, grow, ib, icon, item, L, pageIcon, pop, span, stop} from './ui.js'
import {calendarGrid, dateLabel, weekLabels} from './properties.js'
import {monthWindow, moveSpan, readSpan, reserveLane, resizeSpan, spanValue} from './calendar-range.js'
const overflowDays = /* @__PURE__ */ new WeakMap();
function moreEvents(ctx, key, rows) {
  const button = btn(null, "+" + rows.length + L(" \u6761", " more"), (_e, anchor) => showOverflow(anchor, key, ctx), "btn small subtle calendar-more");
  button.dataset.menuAction = "calendar-more-" + key;
  button.setAttribute("aria-haspopup", "dialog");
  overflowDays.set(button, { ctx, rows });
  return button;
}
function showOverflow(anchor, key, original) {
  const owns = sessionOwner(), panel = anchor.closest("#peek,#scroll") || document;
  const db = '.database[data-block="' + CSS.escape(original.b.id) + '"][data-db="' + CSS.escape(original.db.id) + '"]';
  const entries = ({ ctx, rows }) => rows.map((p) => {
    const entry = item(pageIcon(p), title(p), () => {
      const doc = S.doc;
      if (owns() && anchor.isConnected && ctx.root.contains(anchor) && doc && doc.pages[p.id] === p && hasPageAccess(p) && !trashed(doc, p) && ctx.access === S.team?.access) ctx.open(p);
    });
    entry.dataset.calendarRow = p.id;
    return entry;
  });
  const watch = () => {
    observer.disconnect();
    for (let el = anchor.parentElement; el; el = el.parentElement) observer.observe(el, { childList: true });
  };
  const observer = new MutationObserver(() => {
    if (anchor.isConnected) return;
    if (box !== document.querySelector("#pop > .popover")) return observer.disconnect();
    const next = panel.querySelector(db + ' .month-cell[data-day="' + key + '"] .calendar-more');
    const live = next && overflowDays.get(next);
    const focused = box.contains(document.activeElement);
    const id = focused ? document.activeElement?.dataset.calendarRow : void 0;
    if (!next || !live || !owns() || live.ctx.p.id !== original.p.id || live.ctx.v.id !== original.v.id || live.ctx.access !== S.team?.access) {
      dismiss("calendar-refresh");
      if (focused && owns()) panel.querySelector(db)?.focus({ preventScroll: true });
      return;
    }
    anchor = next;
    const items = entries(live);
    box.replaceChildren(...items);
    box.bindTrigger?.(next);
    if (focused) (items.find((el) => el.dataset.calendarRow === id) || items[0])?.focus({ preventScroll: true });
    watch();
  });
  const box = pop(anchor, entries(overflowDays.get(anchor)), { close: () => observer.disconnect() });
  box.setAttribute("aria-label", key + L(" \u7684\u66F4\u591A\u6D3B\u52A8", " \xB7 More events"));
  watch();
}
function place(el, part, lane) {
  el.style.gridRow = String(part.week + 2);
  el.style.gridColumn = part.first % 7 + 1 + " / span " + (part.last - part.first + 1);
  el.style.setProperty("--lane", String(lane));
  el.classList.toggle("continues-before", !part.head);
  el.classList.toggle("continues-after", !part.tail);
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
  const { writable, current, save } = dateEditor(ctx, doc, c, grid);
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
    if (hidden[i].length) day.append(moreEvents(ctx, key, hidden[i]));
    if (add) day.ondblclick = (e) => {
      if (e.target === day) ctx.add({ day: key });
    };
    grid.append(day);
    return day;
  });
  function dayAt(x, y) {
    const clip = grid.closest(".db-canvas")?.getBoundingClientRect();
    if (clip && (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom)) return "";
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
    if (sameSpan(preview, range)) return;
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
    const tip = span("calendar-resize-tip", "");
    tip.setAttribute("role", "status");
    const finish = () => {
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
      if (!sameSpan(preview, next)) {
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
    captureDateResize(handle, e, () => current(page, range), update, finish, (next) => save(page, range, next));
  }
  function grip(entry, edge) {
    const { page, range } = entry;
    const handle = dateHandle(ctx, page, range, edge, "calendar-resize", save);
    handle.onpointerdown = (e) => resize(entry, edge, handle, e);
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
