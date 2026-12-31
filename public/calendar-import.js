// Auto-generated from web/calendar-import.ts by ops/web-build.ts. Do not edit directly.
import {calendarBytes, calendarInfo, CalendarError, readCalendar} from './calendar-feed.js'
import {calendarConflict, calendarDetails, calendarKey, calendarMismatch, findCalendar, planCalendar} from './calendar-projection.js'
import {openReceipt} from './import-receipt.js'
import {readUtf8Text} from './transfer-checks.js'
import {S, change, flush, hasPageAccess, sessionOwner} from './state.js'
import {dayKey, invalidateDB, trashed} from './model.js'
import {btn, closeModal, div, field, grow, h, input, L, modal, modalHead, note, pickFiles, toast} from './ui.js'
const sessions = /* @__PURE__ */ new WeakMap();
function handles() {
  const owner = S.team || S.store;
  if (!owner) throw notReady();
  let map = sessions.get(owner);
  if (!map) sessions.set(owner, map = /* @__PURE__ */ new Map());
  for (const [id, saved] of map) if (!saved.owns()) {
    saved.stop();
    map.delete(id);
  }
  return map;
}
const scope = () => JSON.stringify([location.origin, S.team ? ["team", S.team.info.workspace?.id || "", S.team.info.user.id] : [S.store?.private ? "server" : "browser", window.boundlessPath || ""]]);
const notReady = () => Error(L("\u8BF7\u6838\u5BF9\u8FDE\u63A5\u548C\u4FDD\u5B58\u72B6\u6001\uFF0C\u91CD\u65B0\u9884\u89C8\u3002", "Check your connection and saved changes, then preview again."));
const privateOnly = () => Error(L("\u4EC5\u53EF\u66F4\u65B0\u4F60\u672C\u4EBA\u62E5\u6709\u4E14\u672A\u5171\u4EAB\u7684\u79C1\u6709\u65E5\u5386\u3002", "Update only private, unshared calendars that you own."));
const snapshot = (p) => p ? JSON.stringify(p) : "";
function current(key) {
  const { doc, team } = S;
  if (!doc) throw notReady();
  const data = findCalendar(doc, key);
  if (!data) return;
  const { db, host, rows } = data;
  for (const p of [host, ...rows]) {
    if (trashed(doc, p) || !hasPageAccess(p) || team?.bodyPending?.(p.id)) throw calendarConflict();
    if (team) {
      const published = team.info.published;
      const outgoing = team.info.outgoing;
      if (!team.info.owners[p.id] || team.role(p) !== 5 || team.info.areas[p.id] !== "mine" || outgoing?.[p.id] || (published?.[p.id] || 0) > Date.now()) throw privateOnly();
    }
  }
  if (team && (team.info.dbRoles[db.id] !== 5 || team.info.schemaLocked[db.id] || team.info.readOnly[db.id]?.length || team.info.rules?.[db.id])) throw privateOnly();
  return data;
}
async function complete(key, check) {
  const roots = Object.keys(S.doc.pages).filter((id) => id.startsWith("ics1" + key.slice(0, 32)));
  const ids = [...roots, ...Object.values(S.doc.dbs).filter((db) => roots.includes(db.page)).flatMap((db) => db.order)];
  const ready = S.team?.waitForPages?.(ids);
  if (ready && !await ready) throw notReady();
  check();
  return current(key);
}
async function save(preview, check) {
  const { key, before, plan } = preview;
  const { host, db, write } = plan;
  await flush();
  check();
  if (S.team && !await S.team.connected()) throw notReady();
  check();
  await complete(key, check);
  const assertCurrent = () => {
    check();
    if (S.status !== "saved" || S.disconnected) throw notReady();
    const live = current(key);
    if (snapshot(live) !== before) throw calendarConflict();
    const doc = S.doc;
    if (!live && (Object.hasOwn(doc.pages, host.id) || Object.hasOwn(doc.dbs, db.id))) throw calendarConflict();
    const allowed = new Set(live?.db.order);
    if (write.some((p) => Object.hasOwn(doc.pages, p.id) && !allowed.has(p.id))) throw calendarConflict();
  };
  const { store, team } = S;
  const context = team ? await team.importScope?.() : store?.local ? {
    db: store.local,
    store: "workspace",
    scope: scope(),
    active: () => store === S.store && !S.team
  } : void 0;
  assertCurrent();
  const receipt = await openReceipt(context && { ...context, scope: context.scope + "\0calendar-v1" }, key);
  async function apply() {
    assertCurrent();
    if (receipt?.previous && receipt.previous.phase !== "preparing" && receipt.previous.root !== host.id) throw calendarConflict();
    if (!plan.changed) {
      if (receipt?.previous?.phase === "submitted") await receipt.committed();
      return;
    }
    const max = S.store?.config?.maxDocument;
    if (max) {
      const doc = S.doc;
      const pages = { ...doc.pages, [host.id]: host, ...Object.fromEntries(write.map((p) => [p.id, p])) };
      if (new Blob([JSON.stringify({ ...doc, pages, dbs: { ...doc.dbs, [db.id]: db } })]).size > max - 1024)
        throw Error(L("\u5DE5\u4F5C\u533A\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8BF7\u7F29\u5C0F\u65E5\u671F\u8303\u56F4\u3002", "Not enough workspace space. Select a smaller range."));
    }
    await receipt?.prepare(host.id);
    assertCurrent();
    let applied = false;
    change(preview.disconnect ? L("\u65AD\u5F00\u65E5\u5386", "Disconnect calendar") : L("\u66F4\u65B0\u53EA\u8BFB\u65E5\u5386", "Update read-only calendar"), () => {
      const doc = S.doc;
      doc.pages[host.id] = host;
      for (const p of write) doc.pages[p.id] = p;
      if (!before || db.order.length !== doc.dbs[db.id].order.length) doc.dbs[db.id] = db;
      invalidateDB(doc.dbs[db.id], doc);
      if (!doc.home) doc.home = host.id;
      applied = true;
    }, false, null, "", "loaded");
    if (!applied) throw notReady();
    try {
      await receipt?.submitted([host.id]);
    } finally {
      await flush();
    }
    check();
    if (S.status !== "saved" || S.base?.pages[host.id]?.blocks[0]?.html !== host.blocks[0].html || write.some((p) => !S.base?.pages[p.id]) || S.base?.dbs[db.id]?.order.length !== db.order.length) throw notReady();
    await receipt?.committed();
  }
  if (receipt) await receipt.exclusive(apply);
  else await apply();
}
const refreshInterval = 15 * 60 * 1e3;
function remember(id, file, auto, whole) {
  const map = handles();
  map.get(id)?.stop();
  map.delete(id);
  if (!file) return;
  const owns = sessionOwner(), controller = new AbortController();
  const { signal } = controller;
  let timer = 0, running = false, next = Date.now() + refreshInterval;
  const stop = () => {
    controller.abort();
    window.clearInterval(timer);
    entry.active = false;
  };
  const entry = { file, owns, whole, active: auto, stop };
  map.set(id, entry);
  const forget = () => {
    stop();
    if (map.get(id) === entry) map.delete(id);
  };
  window.addEventListener("bl:end", forget, { once: true, signal });
  if (!auto) return;
  function check() {
    if (signal.aborted || !owns() || !S.doc || map.get(id) !== entry || S.team?.public || S.team?.paused) throw notReady();
  }
  async function refresh() {
    if (!owns()) {
      forget();
      return;
    }
    if (running || signal.aborted || document.hidden || Date.now() < next || S.disconnected || S.status !== "saved" || document.querySelector("#dialog > *") || navigator.onLine === false) return;
    running = true;
    try {
      check();
      const host = S.doc.pages[id];
      if (!host || host.trash) {
        forget();
        return;
      }
      const { key, active, from, to, zone } = calendarDetails(host);
      if (!active) {
        forget();
        return;
      }
      const prior = await complete(key, check);
      if (!prior || prior.host.id !== id) throw calendarConflict();
      const before = snapshot(prior);
      const latest = await entry.file.getFile(signal);
      check();
      const text = await readUtf8Text(latest, "", calendarBytes);
      check();
      const feed = readCalendar(text, { from, to, zone });
      const name = prior.db.title;
      if (await calendarKey(scope(), feed.identity, name, feed.name) !== key) throw calendarMismatch();
      check();
      const plan = await planCalendar(key, name, prior, feed, whole, L);
      check();
      if (snapshot(current(key)) !== before) throw calendarConflict();
      if (!plan.changed) return;
      if (S.status !== "saved" || document.querySelector("#dialog > *")) return;
      await save({ plan, key, before, disconnect: false }, check);
      if (S.pageId === id && !S.peekId) S.render();
      toast(L("\u65E5\u5386\u81EA\u52A8\u66F4\u65B0", "Calendar refreshed") + " \xB7 " + summary(plan));
    } catch {
      if (!owns()) {
        forget();
        return;
      }
      if (signal.aborted) return;
      stop();
      toast(L("\u5DF2\u6682\u505C\u65E5\u5386\u81EA\u52A8\u66F4\u65B0\uFF0C\u8BF7\u5728\u300C\u66F4\u65B0\u65E5\u5386\u300D\u4E2D\u6838\u5BF9\u6765\u6E90\u4E0E\u6743\u9650\u3002", "Automatic calendar updates paused. Check the source and access in Update calendar."));
    } finally {
      running = false;
      next = Date.now() + refreshInterval;
    }
  }
  timer = window.setInterval(() => void refresh(), 6e4);
  document.addEventListener("visibilitychange", () => void refresh(), { signal });
  window.addEventListener("online", () => void refresh(), { signal });
}
function subscription(address) {
  const url = address.trim();
  if (!/^(https|webcal):\/\//i.test(url)) throw Error(L("\u8BF7\u586B\u5199 HTTPS \u6216 webcal \u65E5\u5386\u76F4\u94FE\u3002", "Enter an HTTPS or webcal calendar URL."));
  const team = S.team;
  return { remote: true, async getFile(signal) {
    if (!team?.readCalendarFeed || team !== S.team) throw notReady();
    const text = await team.readCalendarFeed(url, signal || new AbortController().signal);
    return new File([text], "calendar.ics", { type: "text/calendar" });
  } };
}
function summary(plan) {
  const { added, updated, cancelled, removed, stale } = plan;
  return [
    L("\u65B0\u589E " + added, added + " new"),
    L("\u66F4\u65B0 " + updated, updated + " updated"),
    L("\u53D6\u6D88 " + cancelled, cancelled + " cancelled"),
    L("\u79FB\u9664 " + removed, removed + " removed"),
    stale ? L("\u5FFD\u7565\u65E7\u7248 " + stale, stale + " older entries ignored") : ""
  ].filter(Boolean).join(" \xB7 ");
}
function safeLabel(value) {
  const label = value.replace(/\s+/g, " ").trim();
  if (!label || label.length > 150 || /:\/\/|[?&][\w-]+=/.test(label))
    throw Error(L("\u8BF7\u586B\u5199\u7B80\u77ED\u7684\u65E5\u5386\u540D\u79F0\uFF0C\u4E0D\u8981\u7C98\u8D34\u8BA2\u9605\u5730\u5740\u3002", "Enter a short calendar name. Leave out subscription URLs."));
  return label;
}
function openCalendarImport(file, target) {
  if (!S.doc || S.team && (S.team.public || !S.team.canNew(null))) return;
  const owns = sessionOwner();
  let details;
  try {
    if (target) details = calendarDetails(target);
  } catch {
    const error = calendarConflict();
    toast(L(error.message, error.english));
    return;
  }
  const db = target?.blocks[1]?.db;
  const source = db && S.doc.dbs[db]?.title || "";
  const caption = L("\u53EA\u8BFB\u65E5\u5386\u540C\u6B65", "Read-only calendar sync");
  const body = div("modal-body calendar-import-body"), footer = div("modal-foot");
  const status = div({ class: "calendar-import-status", role: "status", "aria-live": "polite" });
  const year = (/* @__PURE__ */ new Date()).getFullYear();
  const label = input(source, L("\u65E5\u5386\u540D\u79F0", "Calendar name"), null, { maxlength: 150, readOnly: !!target });
  const zone = input(
    details?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    L("\u663E\u793A\u65F6\u533A", "Display time zone"),
    null,
    { maxlength: 128, readOnly: !!target }
  );
  const from = input(details?.from || year + "-01-01", L("\u5F00\u59CB\u65E5\u671F", "Start date"), null, { type: "date" });
  const to = input(details?.to || year + 1 + "-12-31", L("\u7ED3\u675F\u65E5\u671F", "End date"), null, { type: "date" });
  const whole = h("input", { type: "checkbox" });
  const automatic = h("input", { type: "checkbox" });
  const autoRow = h(
    "label",
    "calendar-import-check",
    automatic,
    L("\u672C\u6B21\u4F1A\u8BDD\u81EA\u52A8\u66F4\u65B0\uFF08\u9875\u9762\u53EF\u89C1\u65F6\u6BCF 15 \u5206\u949F\uFF09", "Auto-update every 15 minutes while this tab is visible")
  );
  autoRow.hidden = true;
  const address = input(
    "",
    L("\u65E5\u5386\u8BA2\u9605\u5730\u5740", "Calendar feed URL"),
    null,
    { type: "password", autocomplete: "off", spellcheck: false, placeholder: "https://\u2026 / webcal://\u2026", maxlength: 4096 }
  );
  const controller = new AbortController();
  const fileName = div("calendar-import-source");
  const picker = window;
  let busy = false, cancelled = false, raw = "", handle;
  const dialog = modal([modalHead(caption), body, footer], { title: caption, cls: "calendar-import", width: 550, close: () => {
    cancelled = true;
    controller.abort();
  } });
  function check() {
    if (cancelled || !owns() || !dialog.isConnected) throw new DOMException("Cancelled", "AbortError");
    if (!S.doc || S.team && (S.team.paused || S.team.public || !S.team.canNew(null))) throw notReady();
  }
  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("failure", error);
  }
  async function task(run) {
    if (busy) return;
    try {
      check();
      busy = true;
      body.inert = true;
      footer.querySelectorAll("button").forEach((b) => {
        b.disabled = true;
      });
      message(L("\u6B63\u5728\u6838\u5BF9\u65E5\u5386\u2026", "Checking calendar\u2026"));
      await run();
      if (!cancelled) message("");
    } catch (e) {
      if (cancelled || !dialog.isConnected || !owns()) return;
      if (e instanceof DOMException && e.name === "AbortError") message("");
      else message(e instanceof CalendarError ? L(e.message, e.english) : e instanceof Error ? e.message : L("\u8BF7\u9009\u62E9\u6709\u6548\u7684 .ics \u6587\u4EF6\u3002", "Choose a valid .ics file."), true);
    } finally {
      busy = false;
      body.inert = false;
      footer.querySelectorAll("button").forEach((b) => {
        b.disabled = false;
      });
    }
  }
  async function pick(file2, capability) {
    check();
    raw = "";
    handle = void 0;
    autoRow.hidden = true;
    automatic.checked = false;
    fileName.textContent = "";
    const text = await readUtf8Text(file2, file2.name, calendarBytes);
    check();
    const info = calendarInfo(text);
    if (!target) label.value = safeLabel(info.name || file2.name.replace(/\.ics$/i, ""));
    fileName.textContent = (capability?.remote ? L("\u5DF2\u8BFB\u53D6\u8BA2\u9605", "Feed loaded") : file2.name) + (info.name ? " \xB7 " + info.name : "");
    raw = text;
    handle = capability;
    address.value = "";
    autoRow.hidden = !handle;
    const saved = target && handles().get(target.id);
    if (saved && saved.file === handle) {
      automatic.checked = saved.active;
      whole.checked = saved.whole;
    }
  }
  async function reread(selected) {
    let latest;
    if (selected.remote) latest = await selected.getFile(controller.signal);
    else try {
      latest = await selected.getFile();
    } catch {
      throw Error(L("\u6587\u4EF6\u5DF2\u79FB\u52A8\u6216\u8BFB\u53D6\u6743\u9650\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "File moved or access expired. Select it again."));
    }
    await pick(latest, selected);
  }
  function form() {
    const saved = target && details?.active ? handles().get(target.id) : void 0;
    const selectFile = btn("upload", L("\u9009\u62E9 .ics \u6587\u4EF6", "Choose .ics file"), () => task(async () => {
      const [selected] = await pickFiles(".ics,text/calendar");
      if (selected) await pick(selected);
    }), "btn border");
    const keep = picker.showOpenFilePicker ? btn("folder", L("\u672C\u6B21\u4F1A\u8BDD\u8BB0\u4F4F\u6587\u4EF6", "Remember for this session"), () => task(async () => {
      const [selected] = await picker.showOpenFilePicker({ multiple: false, types: [{ description: "iCalendar", accept: { "text/calendar": [".ics"] } }] });
      if (selected) await reread(selected);
    }), "btn border") : null;
    const online = S.team?.readCalendarFeed && S.team.aiEnabled !== false;
    const urlTools = online ? div(
      "calendar-import-link",
      field(L("\u65E5\u5386\u8BA2\u9605\u5730\u5740", "Calendar feed URL"), address),
      btn("link", L("\u8BFB\u53D6\u8BA2\u9605", "Read feed"), () => task(() => reread(subscription(address.value))), "btn border")
    ) : null;
    const pause = saved?.active ? btn("pause", L("\u6682\u505C\u81EA\u52A8\u66F4\u65B0", "Pause auto-update"), () => {
      remember(target.id, saved.file, false, saved.whole);
      automatic.checked = false;
      form();
      message(L("\u81EA\u52A8\u66F4\u65B0\u5DF2\u6682\u505C\u3002", "Automatic updates paused."));
    }, "btn border") : null;
    body.replaceChildren(
      note(online ? L("\u8BFB\u53D6\u8BA2\u9605\u6216\u9009\u62E9 .ics \u6587\u4EF6\uFF0C\u9884\u89C8\u540E\u4FDD\u5B58\u5230\u79C1\u6709\u65E5\u5386\u3002", "Read a feed or choose an .ics file, then preview and save to a private calendar.") : L("\u9009\u62E9 .ics \u6587\u4EF6\uFF0C\u9884\u89C8\u5E76\u786E\u8BA4\u540E\u4FDD\u5B58\u5230\u79C1\u6709\u65E5\u5386\u3002", "Choose an .ics file, then review and save to a private calendar.")),
      ...urlTools ? [urlTools, note(L("\u5DE5\u4F5C\u533A\u670D\u52A1\u5668\u901A\u8FC7 HTTPS \u8BFB\u53D6\u65E5\u5386\u3002\u5730\u5740\u53EA\u4FDD\u7559\u5230\u6B64\u6807\u7B7E\u9875\u5237\u65B0\u6216\u5173\u95ED\u3002", "The workspace server reads an HTTPS feed. The address is held only in this tab until reload."))] : [],
      div(
        "calendar-import-tools",
        selectFile,
        keep,
        saved ? btn("history", saved.file.remote ? L("\u91CD\u8BFB\u8BA2\u9605", "Read feed again") : L("\u91CD\u8BFB\u6587\u4EF6", "Read file again"), () => task(() => reread(saved.file)), "btn border") : null,
        pause
      ),
      fileName,
      autoRow,
      field(L("\u65E5\u5386\u540D\u79F0", "Calendar name"), label),
      field(L("\u663E\u793A\u65F6\u533A", "Display time zone"), zone),
      note(L("\u4F8B\u5982 Asia/Shanghai \u6216 UTC+08:00\u3002\u5168\u5929\u6D3B\u52A8\u4FDD\u7559\u539F\u65E5\u671F\u3002", "Use a zone like Asia/Shanghai or UTC+08:00. All-day events keep their dates.")),
      div("calendar-import-range", field(L("\u5F00\u59CB\u65E5\u671F", "Start date"), from), field(L("\u7ED3\u675F\u65E5\u671F", "End date"), to)),
      h("label", "calendar-import-check", whole, L("\u8FD9\u662F\u5B8C\u6574\u5BFC\u51FA\uFF0C\u5C06\u8303\u56F4\u5185\u7F3A\u5C11\u7684\u6D3B\u52A8\u6807\u4E3A\u5DF2\u79FB\u9664", "Full export. Mark missing events in this range as removed.")),
      note(L("\u9ED8\u8BA4\u589E\u91CF\u66F4\u65B0\u3002\u53D6\u6D88\u6216\u79FB\u9664\u7684\u6D3B\u52A8\u4ECD\u53EF\u5728\u5386\u53F2\u8868\u4E2D\u67E5\u770B\u3002", "Updates are incremental by default. Cancelled and removed events remain in history."))
    );
    footer.replaceChildren(
      status,
      ...details?.active ? [btn(null, L("\u65AD\u5F00\u65E5\u5386", "Disconnect"), () => task(() => review(true)), "btn subtle")] : [],
      grow(),
      btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"),
      btn(null, L("\u9884\u89C8\u540C\u6B65", "Preview sync"), () => task(() => review(false)), "btn primary")
    );
    body.scrollTop = 0;
  }
  async function review(disconnect) {
    if (!disconnect && address.value.trim()) await reread(subscription(address.value));
    if (!disconnect && !raw) throw Error(L("\u8BF7\u5148\u9009\u62E9\u65E5\u5386\u6587\u4EF6\u3002", "Choose a calendar file first."));
    const name = safeLabel(label.value);
    const feed = disconnect ? void 0 : readCalendar(raw, { zone: zone.value.trim(), from: from.value, to: to.value });
    let key = details?.key || "";
    if (disconnect) {
      const owner = await calendarKey(scope(), "", "");
      check();
      if (key.slice(0, 12) !== owner.slice(0, 12)) throw calendarMismatch();
    }
    if (feed) {
      const proposed = await calendarKey(scope(), feed.identity, name, feed.name);
      check();
      if (!key) key = proposed;
      if (key !== proposed && !(target && !feed.identity && feed.method === "CANCEL" && proposed.slice(0, 12) === key.slice(0, 12))) throw calendarMismatch();
    }
    const prior = await complete(key, check);
    if (target && prior?.host.id !== target.id) throw calendarConflict();
    const before = snapshot(prior);
    const plan = await planCalendar(key, name, prior, feed, whole.checked, L);
    check();
    if (snapshot(current(key)) !== before) throw calendarConflict();
    present({ plan, key, before, disconnect }, feed, !!prior && !calendarDetails(prior.host).active);
  }
  function present(preview, feed, reconnect) {
    const { plan, key, before, disconnect } = preview;
    const { zone: zone2, from: from2, to: to2 } = plan.range;
    const action = disconnect ? L("\u786E\u8BA4\u65AD\u5F00", "Disconnect") : reconnect ? L("\u91CD\u65B0\u8FDE\u63A5", "Reconnect") : !plan.changed ? L("\u6253\u5F00\u65E5\u5386", "Open calendar") : L("\u786E\u8BA4\u540C\u6B65", "Sync calendar");
    const first = plan.write[0] || plan.rows[0];
    body.replaceChildren(
      h("strong", "", plan.host.title),
      note(disconnect ? L("\u65AD\u5F00\u540E\u4FDD\u7559\u5DF2\u6709\u6D3B\u52A8\uFF0C\u5FD8\u8BB0\u672C\u6B21\u4F1A\u8BDD\u4E2D\u7684\u6587\u4EF6\u3002\u91CD\u65B0\u9009\u62E9\u6765\u6E90\u53EF\u7EE7\u7EED\u66F4\u65B0\u3002", "Keep the snapshot and forget the session file. Select the source again to reconnect.") : !before ? L("\u5C06\u521B\u5EFA\u72EC\u7ACB\u7684\u79C1\u6709\u65E5\u5386\u3002", "Create a separate private calendar.") : reconnect ? L("\u5C06\u91CD\u65B0\u8FDE\u63A5\u8FD9\u4E2A\u65E5\u5386\uFF0C\u4FDD\u7559\u539F\u6709\u8BB0\u5F55\u3002", "Reconnect this calendar and retain prior entries.") : L("\u5C06\u66F4\u65B0\u5DF2\u6709\u65E5\u5386\u3002\u8BF7\u6838\u5BF9\u6587\u4EF6\u4E0E\u65E5\u5386\u6765\u81EA\u540C\u4E00\u6765\u6E90\u3002", "Update an existing calendar. Verify that the file belongs to this source.")),
      div("calendar-import-source", [zone2, from2 + " \u2192 " + to2].join(" \xB7 ")),
      div("calendar-import-summary", disconnect ? L("\u4FDD\u7559 " + plan.rows.length + " \u6761\u8BB0\u5F55", "Keep " + plan.rows.length + " records") : summary(plan))
    );
    if (feed) {
      const entries = plan.write.length ? plan.write : plan.rows;
      body.append(div("calendar-import-preview", entries.slice(0, 80).map((p) => div("calendar-import-line", h("span", "", String(p.props.icalStart)), h("strong", "", p.title), h("span", "", String(p.props.icalStatus))))));
      if (entries.length > 80) body.append(note(L("\u9884\u89C8\u524D 80 \u6761\u3002", "Showing the first 80 entries.")));
      if (feed.warnings.includes("dedup")) body.append(note(L("\u5DF2\u6309\u6807\u8BC6\u548C\u7248\u672C\u5408\u5E76\u91CD\u590D\u6D3B\u52A8\u3002", "Duplicate entries were merged by ID and revision.")));
      if (feed.warnings.includes("components")) body.append(note(L("\u5FFD\u7565\u4E86\u5F85\u529E\u4E8B\u9879\u7B49\u975E\u6D3B\u52A8\u5185\u5BB9\u3002", "Non-event components, such as to-dos, were skipped.")));
      if (handle && automatic.checked) body.append(note(L("\u786E\u8BA4\u540E\uFF0C\u6B64\u6807\u7B7E\u9875\u5C06\u5728\u53EF\u89C1\u65F6\u6BCF 15 \u5206\u949F\u6309\u5F53\u524D\u8303\u56F4\u81EA\u52A8\u540C\u6B65\u3002", "After confirmation, this tab will sync this range every 15 minutes while visible.")));
      if (whole.checked) body.append(note(L("\u5DF2\u9009\u62E9\u5B8C\u6574\u5BFC\u51FA\u3002\u4EC5\u6807\u8BB0\u6B64\u65E5\u671F\u8303\u56F4\u5185\u7684\u7F3A\u5931\u6D3B\u52A8\u3002", "Full export selected. Missing entries will be marked only within these dates.")));
      body.append(note(L("\u53EA\u4FDD\u5B58\u65E5\u7A0B\u3001\u65F6\u95F4\u3001\u5730\u70B9\u548C\u63CF\u8FF0\u3002\u9644\u4EF6\u3001\u53C2\u4E0E\u8005\u548C\u63D0\u9192\u4E0D\u4F1A\u5BFC\u5165\u3002", "Save event details, times, locations and descriptions. Skip attachments, attendees and alarms.")));
    }
    body.scrollTop = 0;
    footer.replaceChildren(
      status,
      grow(),
      btn(null, L("\u8FD4\u56DE", "Back"), () => {
        message("");
        form();
      }, "btn border"),
      btn(null, action, () => task(async () => {
        await save(preview, check);
        check();
        const data = current(key);
        if (!data || data.host.id !== plan.host.id) throw calendarConflict();
        remember(data.host.id, disconnect ? void 0 : handle, automatic.checked, whole.checked);
        const view = data.host.blocks[1].views?.find((v) => v.layout === "calendar");
        const start = String(first?.props.icalStart || dayKey());
        if (view && (!before || plan.write.length)) S.month[view.id] = /* @__PURE__ */ new Date(start.slice(0, 7) + "-01T12:00:00");
        S.navigate(data.host);
        if (plan.changed) toast(disconnect ? L("\u65E5\u5386\u5DF2\u65AD\u5F00", "Calendar disconnected") : summary(plan));
      }), "btn primary")
    );
  }
  form();
  if (file) void task(() => pick(file));
}
export {openCalendarImport}
