// Auto-generated from web/app.ts by ops/web-build.ts. Do not edit directly.
import {S, initialize, activatePage, setPeek, title, page, editing, undo, flush, pageURL, locationFor} from './state.js'
import {pages, trashed, clamp, invalidateDB} from './model.js'
import {$, $$, h, div, span, btn, ib, icon, grow, pref, preferences, initUI, onBackdrop, fail, copyText, closeModal, isModal, hasPop, dismiss, stop, dragResize, tip, L, captureFocusHint, restoreFocus, isFocusableVisible, isComposingInput, rebindMenuIn} from './ui.js'
import {setupNav, renderSidebar, syncSidebarActive, revealSidebarPage, renderBar, syncWindowTitle, topActions, sidebarClosed, search, recordVisit, hasPageAccess} from './navigation.js'
import {setupDB, renderDatabase, refreshDatabase, refreshRecordExcerpts} from './database.js'
import {setupEditor, documentView, jumpTo, resetJumpReveals, repaintParagraphHistory} from './editor.js'
import {mountOutline} from './page-outline.js'
import {replaceWidgetView, watchEmbedPreferences} from './page-widgets.js'
import {caret, editorMark, restoreEditorMark} from './rich.js'
import {setupTransfer} from './transfer.js'
import {reconcileUploads} from './media.js'
import {peekIn, peekOut, reveal, editorPositions, editorMove, setupBack, surfaceState, morphSurface, databaseBefore, databaseAfter} from './motion.js'
const editorTeam = S.team;
const lifetime = new AbortController();
const sessionActive = () => !lifetime.signal.aborted && S.team === editorTeam && !editorTeam?.ended;
const small = () => matchMedia("(max-width:760px)").matches;
const returnPoints = /* @__PURE__ */ new Map();
let clearOutline;
let clearPeekOutline;
function releasePeekOutline() {
  clearPeekOutline?.();
  clearPeekOutline = void 0;
}
let cancelReturn;
let lastPage;
function leavePoint(el = document.activeElement) {
  const id = S.pageId;
  if (!sessionActive() || !id || S.expanded) return;
  const scroll = $("#scroll");
  if (!scroll || scroll.firstElementChild?.dataset.doc !== id) return;
  const mark = editorMark(el);
  const prior = returnPoints.get(id);
  returnPoints.delete(id);
  returnPoints.set(id, { top: scroll.scrollTop, mark: mark?.page === id && !mark.peek ? mark : prior?.mark });
  if (returnPoints.size > 80) {
    const oldest = returnPoints.keys().next();
    if (!oldest.done) returnPoints.delete(oldest.value);
  }
}
function returnToPage(id, focusOnly = false) {
  const point = returnPoints.get(id);
  if (!point || S.pageId !== id || S.expanded || S.peekId) return;
  const scroll = $("#scroll");
  if (!scroll) return;
  const body = scroll.firstElementChild;
  if (!body || body.dataset.doc !== id) return;
  if (!focusOnly) scroll.scrollTop = point.top;
  if (!small()) restoreEditorMark(point.mark);
  if (focusOnly || scroll.scrollTop + 1 >= point.top || typeof ResizeObserver === "undefined") return;
  const stop2 = () => {
    observer.disconnect();
    clearTimeout(timeout);
    for (const event of gestures) document.removeEventListener(event, stop2, true);
    if (cancelReturn === stop2) cancelReturn = void 0;
  };
  const observer = new ResizeObserver(() => {
    if (!sessionActive() || !body.isConnected || id !== S.pageId) return stop2();
    scroll.scrollTop = point.top;
    if (scroll.scrollTop + 1 >= point.top) stop2();
  });
  const timeout = setTimeout(stop2, 2500);
  const gestures = ["wheel", "touchstart", "pointerdown", "keydown", "beforeinput"];
  for (const event of gestures) document.addEventListener(event, stop2, true);
  cancelReturn = stop2;
  observer.observe(body);
}
function isAccessible(p) {
  if (!p || !S.doc || !Object.hasOwn(S.doc.pages, p.id)) return false;
  const live = S.doc.pages[p.id];
  return !trashed(S.doc, live) && hasPageAccess(live);
}
function validPageOrParent() {
  if (!S.doc || isAccessible(page())) return;
  const oldId = S.pageId;
  const parent = page()?.parent || (lastPage?.id === oldId ? lastPage.parent : null);
  const prior = parent ? S.doc.pages[parent] : void 0;
  const next = isAccessible(prior) ? prior : currentHome();
  if (oldId === next?.id) return;
  if (oldId) returnPoints.delete(oldId);
  activatePage(next?.id || null, !!S.peekId && !isAccessible(S.doc.pages[S.peekId]));
  if (oldId && !S.team?.ai.inChatPage() && location.hash.startsWith("#/"))
    history.replaceState(history.state, "", next ? locationFor(next) : "#/");
  S.team?.visit(next);
}
function route() {
  if (!sessionActive() || !S.doc) return;
  const [id, params] = location.hash.replace(/^#\/?/, "").split("?");
  if (S.team && !S.team.public && S.team.aiEnabled !== false && /^ai\/[a-zA-Z0-9_-]*$/.test(id)) {
    if (!page()) navigate(currentHome(), { history: false });
    S.team.ai.chatPage(id.slice(3), true);
    return;
  }
  const args = new URLSearchParams(params);
  const p = Object.hasOwn(S.doc.pages, id) ? S.doc.pages[id] : null;
  const view = args.get("view"), block = args.get("block");
  if (isAccessible(p)) {
    if (S.team?.ai.inChatPage() && S.pageId === p.id && !params && !S.expanded) {
      S.team.ai.leaveChatPage();
      S.team.visit(p);
      if (small()) sidebarClosed(true);
      returnToPage(p.id, true);
      if (p.blocks.length <= 120) reveal($("#scroll")?.firstElementChild, 0, 5, 190);
      return;
    }
    if (view && block && p.blocks.find((b) => b.id === block)?.views?.some((v) => v.id === view)) {
      pref.views[block] = view;
      preferences();
    }
    navigate(p, { block, history: false, expanded: args.get("db") });
  } else navigate(currentHome(), { replace: true });
}
function currentHome() {
  if (!S.doc) return null;
  const active = S.doc.home ? S.doc.pages[S.doc.home] : null;
  return isAccessible(active) ? active : pages(S.doc, false).find(isAccessible) || null;
}
let peekRevision = 0, peekOrigin = null, peekOriginHint = null;
function focusPageTarget() {
  const scroll = $("#scroll");
  if (!scroll) return;
  const target = $("[data-doc]", scroll) || scroll;
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}
function navigate(requested, opts = {}, checked = false) {
  if (!sessionActive() || !S.doc) return;
  if (!checked && S.team?.public && isAccessible(requested) && S.team.preferAccount?.(
    requested.id,
    opts.history === false && location.hash.startsWith("#/" + requested.id) ? location.hash : locationFor(requested, opts.block ? { block: opts.block } : {}),
    () => navigate(requested, opts, true)
  )) return;
  cancelReturn?.();
  leavePoint();
  S.team?.ai.leaveChatPage();
  clearTimeout(S.hoverTimer);
  S.releaseBlocks?.();
  if (S.pageId !== requested?.id) {
    S.store?.release();
    resetJumpReveals();
  }
  dismiss();
  while (isModal()) closeModal();
  if (!sessionActive() || !S.doc) return;
  const live = requested && Object.hasOwn(S.doc.pages, requested.id) ? S.doc.pages[requested.id] : null;
  const p = requested && !isAccessible(live) ? currentHome() : live;
  activatePage(p?.id || null);
  peekOrigin = null;
  peekOriginHint = null;
  syncWindowTitle(p ?? void 0, false);
  S.team?.visit(p);
  recordVisit(p && !p.template && opts.history !== false ? p.id : null, opts.fromRecents);
  if (p) {
    if (!p.template && opts.history !== false) {
      const hash = locationFor(p, opts.block ? { block: opts.block } : {});
      if (opts.replace) history.replaceState(null, "", hash);
      else if (location.hash !== hash) history.pushState({ boundlessBack: true }, "", hash);
    }
    if (opts.expanded) S.expanded = p.blocks.find((b) => b.id === opts.expanded && b.type === "database") ?? null;
  } else if (opts.replace && location.hash.startsWith("#/")) history.replaceState(null, "", "#/");
  $("#workspace")?.classList.remove("float");
  if (small()) sidebarClosed(true);
  const matched = S.render("reset", opts.block);
  if (p && !p.db && !opts.expanded) revealSidebarPage(p.id, !!opts.focus);
  if (p && !opts.focus && !opts.block && !opts.expanded && !matched) returnToPage(p.id);
  if (p && opts.focus) queueMicrotask(() => {
    if (sessionActive() && p.id === S.pageId && !S.peekId && isAccessible(p)) caret($(".page-title", $("#scroll")), "all");
  });
  else if (p && !opts.block && (opts.focusPage || !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected)) {
    if (!$("#scroll")?.contains(document.activeElement)) focusPageTarget();
  }
  const block = opts.block;
  if (p && block && !matched) requestAnimationFrame(() => {
    if (!sessionActive() || S.pageId !== p.id) return;
    const current = S.doc?.pages[p.id];
    if (isAccessible(current)) jumpTo(current, block);
  });
}
function expandDB(page2, block) {
  if (!sessionActive()) return;
  const p = S.doc?.pages[page2.id];
  if (!isAccessible(p)) return;
  const b = p.blocks.find((b2) => b2.id === block.id && b2.type === "database");
  if (!b) return;
  if (S.expanded) {
    navigate(p, { block: b.id });
    return;
  }
  leavePoint();
  activatePage(p.id);
  S.expanded = b;
  S.team?.ai.contextChanged?.();
  history.pushState({ boundlessBack: true }, "", locationFor(p, { db: b.id }));
  S.render("reset");
}
function restorePeekOrigin(origin, hint) {
  if (hint?.block && hint.db && hint.col && hint.row) {
    const { block, db, row, col, doc } = hint;
    const table = doc === S.pageId && $('#scroll .database[data-block="' + CSS.escape(block) + '"][data-db="' + CSS.escape(db) + '"]');
    const cell = table && isAccessible(S.doc?.pages[row]) && $('.db-row[data-row="' + CSS.escape(row) + '"] .db-cell[data-col="' + CSS.escape(col) + '"]', table);
    if (isFocusableVisible(cell)) cell.focus({ preventScroll: true });
    else focusPageTarget();
    return;
  }
  restoreFocus(origin, hint);
}
function recordBodyChanged(p, structural = false) {
  if (!sessionActive() || !p.db || p.id !== (S.peekId || S.pageId) || S.doc?.pages[p.id] !== p || !isAccessible(p)) return;
  const db = S.doc.dbs[p.db];
  if (!db || db.trash) return;
  const timed = db.columns.some((c) => c.type === "updated");
  if (timed) {
    invalidateDB(db, S.doc);
    if (structural) {
      refreshDatabase(db.id);
      return;
    }
  }
  refreshRecordExcerpts(p);
  if (S.peekId && !timed && peekRevision + 1 === S.editSerial) peekRevision = S.editSerial;
}
function closePeek() {
  if (!sessionActive() || !S.peekId) return;
  dismiss("close");
  const origin = peekOrigin, hint = peekOriginHint;
  peekOrigin = null;
  peekOriginHint = null;
  setPeek(null);
  S.team?.ai.contextChanged?.();
  const peek = $("#peek");
  releasePeekOutline();
  if (peek) peekOut(peek);
  if (peekRevision !== S.editSerial) render();
  else $$(".db-cell.focused,.db-cell.in-range").forEach((el) => el.classList.remove("focused", "in-range"));
  restorePeekOrigin(origin, hint);
}
function openRow(requested, opts = {}, checked = false) {
  if (!requested || !sessionActive()) return;
  const p = S.doc?.pages[requested.id];
  if (!isAccessible(p)) return;
  dismiss("close");
  if (S.team?.ai.inChatPage() || opts.mode === "full" || p.id === S.pageId || !p.db) return navigate(p, opts);
  if (!checked && S.team?.public && S.team.preferAccount?.(p.id, locationFor(p), () => openRow(p, opts, true))) return;
  if (!S.peekId) {
    peekRevision = S.editSerial;
    peekOrigin = document.activeElement;
    peekOriginHint = captureFocusHint(peekOrigin) || { scope: "scroll" };
    const cell = peekOrigin?.closest(".db-cell");
    const table = cell?.closest("#scroll .database");
    const ctx = opts.ctx;
    if (table && cell && peekOriginHint.row === p.id)
      Object.assign(peekOriginHint, { doc: S.pageId, block: table.dataset.block, db: table.dataset.db, col: cell.dataset.col });
    else if (ctx?.v.layout === "table" && ctx.p?.id === S.pageId && ctx.b)
      Object.assign(peekOriginHint, { doc: S.pageId, block: ctx.b.id, db: ctx.db.id, col: ctx.cols.find((c) => c.type === "title")?.id, row: p.id });
    if (!peekOriginHint.row) peekOriginHint.row = p.id;
  }
  setPeek(p.id, opts.ctx?.b?.id ?? null);
  S.team?.ai.contextChanged?.();
  S.peekMode = opts.mode || S.peekMode || "side";
  S.cell = null;
  renderPeek();
  if (opts.focus) queueMicrotask(() => {
    if (sessionActive() && S.peekId === p.id && isAccessible(p)) caret($("#peek .page-title"), "all");
  });
  else if (!$("#peek")?.contains(document.activeElement)) $("#peek .peek-panel")?.focus({ preventScroll: true });
}
let peekDir = 1;
function peekCandidates(p) {
  const ctx = S.peekFrom ? S.context?.(S.peekFrom) : void 0;
  const rows = ctx?.rows, ids = (p.db ? S.doc?.dbs[p.db]?.order : void 0) || [], order = rows || ids;
  const idx = rows ? rows.findIndex((record) => record.id === p.id) : ids.indexOf(p.id);
  const neighbor = (n) => {
    if (idx < 0) return;
    for (let i = idx + n; i >= 0 && i < order.length; i += n) {
      const entry = order[i];
      const next = S.doc?.pages[typeof entry === "string" ? entry : entry.id];
      if (next?.db === p.db && isAccessible(next)) return next;
    }
  };
  return { ctx, neighbor };
}
function stepPeek(n) {
  const p = S.peekId ? S.doc?.pages[S.peekId] : void 0;
  if (!isAccessible(p)) return;
  const { ctx, neighbor } = peekCandidates(p), next = neighbor(n);
  if (next) {
    peekDir = n;
    openRow(next, { ctx, mode: S.peekMode });
  }
}
function renderPeek() {
  releasePeekOutline();
  const root = $("#peek"), p = S.peekId ? S.doc?.pages[S.peekId] : void 0;
  const hadPeekFocus = !!root?.contains(document.activeElement);
  if (!isAccessible(p)) {
    const origin = peekOrigin, hint = peekOriginHint, unavailable = !!S.peekId;
    setPeek(null);
    peekOrigin = null;
    peekOriginHint = null;
    if (root) peekOut(root, unavailable);
    if (hadPeekFocus && hint) restorePeekOrigin(origin, hint);
    return;
  }
  if (!root) return;
  const activeInPeekBar = !!root.querySelector(".peek-bar")?.contains(document.activeElement);
  const peekBarCls = activeInPeekBar ? [".peek-mode", ".peek-prev", ".peek-next", ".peek-close", ".peek-close-x", ".peek-expand", ".favorite-action"].find((c) => document.activeElement?.matches(c)) : null;
  const peekBarHint = activeInPeekBar ? captureFocusHint(document.activeElement) : null;
  const previous = $(".peek-scroll", root);
  const prevTop = previous?.querySelector("[data-doc]")?.dataset.doc === p.id ? previous.scrollTop : 0;
  const center = S.peekMode === "center";
  const prior = previous && previous.closest(".peek-overlay")?.classList.contains("center") !== center ? surfaceState(previous.closest(".peek-panel")) : null;
  const expand = () => {
    const before = surfaceState(panel);
    const body = $(".peek-scroll", panel), scrollTop = body?.scrollTop || 0;
    const offset = body ? ($(".page-content", body)?.getBoundingClientRect().top || 0) - body.getBoundingClientRect().top : 0;
    releasePeekOutline();
    peekOut(root, true);
    navigate(p);
    const dest = $("#scroll");
    if (scrollTop > 0 && dest) {
      const y = ($(".page-content", dest)?.getBoundingClientRect().top || 0) - dest.getBoundingClientRect().top;
      dest.scrollTop = Math.max(0, y - offset);
    }
    morphSurface($("#main"), before, 410);
  };
  const { neighbor } = peekCandidates(p);
  const prevBtn = ib("up", L("\u4E0A\u4E00\u6761", "Previous page"), () => stepPeek(-1), "desktop peek-prev", 16);
  const nextBtn = ib("down", L("\u4E0B\u4E00\u6761", "Next page"), () => stepPeek(1), "desktop peek-next", 16);
  prevBtn.disabled = !neighbor(-1);
  nextBtn.disabled = !neighbor(1);
  const bar = div(
    "peek-bar",
    ib(center ? "x" : "expand", tip(L("\u5173\u95ED", "Close"), "Esc"), closePeek, center ? "peek-close-x" : "peek-close"),
    ib("maximize", L("\u6574\u9875\u6253\u5F00", "Open as full page"), expand, "peek-expand"),
    ib(center ? "panelRight" : "panel", L("\u5207\u6362\u9884\u89C8\u65B9\u5F0F", "Change peek mode"), () => {
      S.peekMode = center ? "side" : "center";
      renderPeek();
    }, "peek-mode"),
    prevBtn,
    nextBtn,
    grow(),
    topActions(p)
  );
  const resize = div("peek-resize");
  resize.onpointerdown = (e) => {
    const panelEl = $(".peek-panel");
    if (!panelEl || e.button !== 0 || !e.isPrimary) return;
    const start2 = panelEl.offsetWidth;
    const style = document.documentElement.style, original = style.getPropertyValue("--peek");
    const reset = () => style.setProperty("--peek", original);
    let next = start2;
    dragResize(e, (dx) => {
      next = clamp(start2 - dx, 380, Math.min(innerWidth * 0.95, 1300));
      style.setProperty("--peek", next + "px");
    }, () => {
      if (next === start2 || S.peekId !== p.id || !panelEl.isConnected) return reset();
      pref.resizedPeek = true;
      pref.width = next;
      preferences();
    }, reset);
  };
  const panel = div("peek-panel", center ? null : resize, bar, div("scroller peek-scroll", documentView(p, true)));
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", title(p));
  panel.tabIndex = -1;
  if (center) panel.setAttribute("aria-modal", "true");
  const overlay = div("peek-overlay" + (center ? " center" : ""), panel);
  onBackdrop(overlay, closePeek);
  replaceWidgetView(root, overlay);
  const nextScroll = $("#peek .peek-scroll");
  if (prevTop && nextScroll) nextScroll.scrollTop = prevTop;
  if (nextScroll) {
    clearPeekOutline = mountOutline(nextScroll, p, (id) => {
      const current = S.peekId ? S.doc?.pages[S.peekId] : void 0;
      if (sessionActive() && current?.id === p.id && isAccessible(current))
        jumpTo(current, id, void 0, "start");
    });
  }
  const dir = peekDir;
  peekDir = 1;
  peekIn(overlay, center, p.id, closePeek, prior, dir);
  rebindMenuIn(overlay);
  if (activeInPeekBar) {
    const matched = peekBarCls ? overlay.querySelector(peekBarCls) : null;
    if (isFocusableVisible(matched)) matched.focus({ preventScroll: true });
    else restoreFocus(null, peekBarHint, panel);
  } else if (hadPeekFocus && document.activeElement === document.body) panel.focus({ preventScroll: true });
}
let titleObserver;
function followTitle(scroll) {
  titleObserver?.disconnect();
  const title2 = scroll.querySelector(".page-title");
  const bar = $("#bar");
  if (!bar) return;
  bar.classList.toggle("past-title", !title2 || scroll.scrollTop > 0);
  if (!title2) return;
  titleObserver = new IntersectionObserver(([entry]) => {
    if (sessionActive() && entry.target.isConnected) bar.classList.toggle("past-title", entry.boundingClientRect.bottom <= scroll.getBoundingClientRect().top);
  }, { root: scroll });
  titleObserver.observe(title2);
}
function readingAnchor(scroll) {
  if (!scroll || scroll.scrollTop <= 0) return;
  const doc = scroll.querySelector("[data-doc]");
  if (!doc) return;
  const viewport = scroll.getBoundingClientRect();
  for (const [x, y] of [[0.5, 0.5], [0.25, 0.35], [0.75, 0.65], [0.5, 0.2]]) {
    const hit = document.elementsFromPoint(viewport.left + viewport.width * x, viewport.top + viewport.height * y).find((el) => el.matches(".block[data-bid]") && doc.contains(el));
    const bid = hit?.getAttribute("data-bid");
    if (!hit || !bid) continue;
    const offset = hit.getBoundingClientRect().top - viewport.top;
    return (next) => {
      const article = next?.querySelector("[data-doc]");
      if (!next || !article || article.dataset.doc !== doc.dataset.doc) return;
      const target = article.querySelector('.block[data-bid="' + CSS.escape(bid) + '"]');
      if (target) next.scrollTop += target.getBoundingClientRect().top - next.getBoundingClientRect().top - offset;
    };
  }
}
function render(mode = true, target, prior) {
  if (!sessionActive() || !S.doc) return;
  reconcileUploads();
  if ((mode === "nav" || typeof mode === "object" || typeof mode === "string" && mode.startsWith("db:")) && (S.pageId && !isAccessible(S.doc.pages[S.pageId]) || S.peekId && !isAccessible(S.doc.pages[S.peekId]))) mode = true;
  if (typeof mode === "string" && mode.startsWith("db:")) {
    refreshDatabase(mode.slice(3));
    return;
  }
  if (mode && typeof mode === "object" && mode.type === "db") {
    if (mode.kind === "peer-body" && mode.rows?.length === 1) {
      const p2 = mode.rows[0], db = S.doc.dbs[mode.db];
      if (db && !db.trash && p2.db === db.id && S.doc.pages[p2.id] === p2 && isAccessible(p2) && !db.columns.some((c) => c.type === "updated")) {
        refreshRecordExcerpts(p2);
        return;
      }
    }
    refreshDatabase(mode.db, mode);
    return;
  }
  let mark = mode === "history" ? editorMark(document.activeElement, true) : void 0;
  if (mark && target && typeof target === "object" && mode === "history") {
    const { from, to } = target;
    if (to && from && to.page === mark.page && to.peek === mark.peek && to.descriptionDb === mark.descriptionDb) {
      const unchanged = from.anchor === mark.anchor && from.focus === mark.focus;
      if (from.bid === mark.bid && (unchanged || to.bid === mark.bid && to.anchor === to.focus)) mark = to;
    }
  }
  if (mode === "peer" && prior && prior.id === S.pageId && !S.peekId && !S.expanded && isAccessible(S.doc.pages[prior.id]) && repaintParagraphHistory(prior)) return;
  if (mode === "history") {
    $("#format")?.replaceChildren();
    if (prior && repaintParagraphHistory(prior)) {
      if (mark) restoreEditorMark(mark, true);
      return;
    }
  }
  validPageOrParent();
  const p = page();
  lastPage = p ? { id: p.id, parent: p.parent } : void 0;
  const scroll = $("#scroll");
  const database = mode === "reset" && scroll ? databaseBefore(scroll, p?.id, S.expanded?.id, typeof target === "string" ? target : void 0) : null;
  const current = database ? S.context?.(database.id) : void 0;
  if (p && current && current.p === p && current.revision === S.rev && current.serial === S.editSerial && current.access === S.team?.access && (!pref.recent.length || $("#sidebar .recent-pages .side-page")?.dataset.page === pref.recent[0])) {
    for (const row of $$("#sidebar .side-page")) row.classList.toggle("active", row.dataset.page === p.id && !S.expanded);
  } else if (mode !== "reset" || !syncSidebarActive()) renderSidebar();
  renderBar();
  if (mode === "nav") {
    if (S.peekId) renderPeek();
    return;
  }
  S.releaseBlocks?.();
  if (!scroll) {
    renderPeek();
    return;
  }
  clearOutline?.();
  clearOutline = void 0;
  const top = mode === "reset" ? 0 : scroll.scrollTop, prev = mode === "reset" ? 0 : $("#peek .peek-scroll")?.scrollTop || 0;
  const restoreTop = mode === "peer" ? readingAnchor(scroll) : void 0;
  const restorePeek = mode === "peer" && S.peekId ? readingAnchor($("#peek .peek-scroll")) : void 0;
  const before = mode === "reset" ? null : editorPositions(scroll);
  const beforePeek = S.peekId && mode !== "reset" ? editorPositions($("#peek")) : null;
  const offsets = mode === "reset" ? null : new Map($$("[data-scroll-key]").map((x) => [x.dataset.scrollKey, x.scrollLeft]));
  S.clearContexts?.(database?.id, mode === "reset" || mode === "history");
  if (!p) {
    const limited = S.team?.info?.canCreate === false;
    scroll.replaceChildren(div(
      "empty-state",
      icon("page", 39),
      limited ? L("\u6682\u65E0\u53EF\u8BBF\u95EE\u7684\u9875\u9762", "No accessible pages") : L("\u8FD8\u6CA1\u6709\u9875\u9762", "No pages yet"),
      limited ? null : btn("plus", L("\u65B0\u5EFA\u9875\u9762", "New page"), () => S.newPage(), "btn primary")
    ));
  } else {
    const expanded = S.expanded;
    if (expanded) S.expanded = p.blocks.find((b) => b.id === expanded.id && b.type === "database") ?? null;
    if (S.expanded) {
      const root = h("article", { class: "doc full expanded-doc", "data-doc": p.id }, div("page-content", renderDatabase(p, S.expanded, true)));
      scroll.replaceChildren(root);
    } else {
      replaceWidgetView(scroll, documentView(p));
      clearOutline = mountOutline(scroll, p, (id) => {
        const current2 = page();
        if (sessionActive() && current2?.id === p.id && !S.peekId && isAccessible(current2))
          jumpTo(current2, id, void 0, "start");
      });
    }
  }
  renderPeek();
  if (offsets) for (const el of $$("[data-scroll-key]")) el.scrollLeft = offsets.get(el.dataset.scrollKey) || 0;
  scroll.scrollTop = top;
  followTitle(scroll);
  if (mark) restoreEditorMark(mark, true);
  const peekScroll = S.peekId ? $("#peek .peek-scroll") : null;
  if (peekScroll) peekScroll.scrollTop = prev;
  restoreTop?.(scroll);
  restorePeek?.(peekScroll);
  if (mode === "reset") {
    scroll.style.translate = "";
    if (databaseAfter(scroll, database)) return true;
    if (!p || p.blocks.length <= 120) reveal(scroll.firstElementChild, small() ? 12 : 0, small() ? 0 : 7, 225);
  } else {
    editorMove(before, scroll);
    if (beforePeek) editorMove(beforePeek, $("#peek"));
  }
}
function keys(e) {
  if (!sessionActive() || !S.doc || e.defaultPrevented || e.isComposing || e.keyCode === 229 || isComposingInput(e.target ?? void 0)) return;
  const mod = (e.metaKey || e.ctrlKey) && !e.altKey, key = e.key.toLowerCase();
  if (!mod && key !== "escape") return;
  if (isModal() || hasPop() || $(".pick-layer:not(.pick-leaving)")) return;
  if (key === "escape") {
    if (S.peekId) {
      stop(e);
      closePeek();
    } else if (S.expanded) {
      stop(e);
      navigate(page(), { block: S.expanded.id });
    } else if (small()) sidebarClosed(true);
    return;
  }
  if (key === "p" && !e.shiftKey || key === "k" && !e.shiftKey) {
    stop(e);
    search();
    return;
  }
  if (key === "n" && !e.shiftKey) {
    stop(e);
    S.newPage();
    return;
  }
  if (key === "," && !e.shiftKey && S.team && !S.team.public) {
    stop(e);
    S.team.settings();
    return;
  }
  if (key === "\\" && !S.team?.public) {
    stop(e);
    const ws = $("#workspace");
    if (ws) sidebarClosed(!ws.classList.contains("closed"));
    return;
  }
  if (key === "s" && !e.shiftKey) {
    stop(e);
    flush();
    return;
  }
  if (S.team?.ai.inChatPage()) return;
  if (key === "l" && e.shiftKey) {
    const current = editing();
    if (current) {
      stop(e);
      copyText(pageURL(current));
      return;
    }
  }
  if (key === "/" && e.shiftKey) {
    stop(e);
    S.shortcuts?.();
    return;
  }
  const targetEl = e.target instanceof Element ? e.target : null;
  if (targetEl?.closest("input,textarea,select,.picker,.bl-prompt")) return;
  if (key === "z" || key === "y") {
    const cur = editing();
    const redo = e.shiftKey || key === "y";
    if (cur && (cur.locked || S.team && !S.team.canEdit(cur)) && !S.team?.canReplayRecords(cur, redo)) return;
    stop(e);
    undo(redo, true);
  }
  if (S.peekId && e.ctrlKey && e.shiftKey && ["k", "j"].includes(key) && targetEl?.closest("#peek")) {
    stop(e);
    stepPeek(key === "j" ? 1 : -1);
  }
}
async function start() {
  const { signal } = lifetime;
  window.addEventListener("bl:end", () => {
    clearOutline?.();
    releasePeekOutline();
    resetJumpReveals();
    lifetime.abort();
    cancelReturn?.();
    titleObserver?.disconnect();
    returnPoints.clear();
    lastPage = void 0;
    peekOrigin = null;
    peekOriginHint = null;
  }, { once: true });
  initUI();
  Object.assign(S, { render, navigate, openRow, expandDB, closePeek, recordBodyChanged });
  await initialize();
  if (!sessionActive()) return;
  setupNav();
  setupDB();
  setupEditor();
  setupTransfer();
  watchEmbedPreferences(signal);
  $("#scroll")?.addEventListener("focusout", (e) => {
    if (e.target instanceof Element && e.target.closest(".rich,.page-title")) leavePoint(e.target);
  }, { signal });
  setupBack(() => sessionActive() && history.state?.boundlessBack && !S.peekId && !hasPop() && !isModal(), () => history.back());
  const workspace = $("#workspace");
  if (workspace) workspace.hidden = false;
  const requested = location.hash.split("?")[0].slice(2);
  route();
  if (!sessionActive()) return;
  S.team?.ready(requested);
  if (!sessionActive()) return;
  const boot = $("#boot");
  if (boot) boot.hidden = true;
  window.addEventListener("popstate", route, { signal });
  document.addEventListener("keydown", keys, { signal });
  function report(err) {
    if (!sessionActive()) return;
    const trace = err && typeof err === "object" && "stack" in err ? String(err.stack || "") : "";
    if (/(?:chrome|moz|safari-web)-extension:\/\//.test(trace) && !trace.includes(location.origin + "/")) return;
    fail(err);
  }
  window.addEventListener("unhandledrejection", (e) => report(e.reason), { signal });
  window.addEventListener("error", (e) => {
    if (e.error) report(e.error);
  }, { signal });
}
start().catch((err) => {
  if (!sessionActive()) return;
  console.error(err);
  const workspace = $("#workspace");
  if (workspace) workspace.hidden = true;
  const boot = $("#boot");
  if (!boot) return;
  boot.classList.remove("bl-opening");
  boot.removeAttribute("aria-busy");
  boot.replaceChildren(icon("alert", 30), span("", L("\u5DE5\u4F5C\u533A\u672A\u80FD\u6253\u5F00", "Unable to open workspace")), span("note", err instanceof Error ? err.message : String(err)), btn("refresh", L("\u91CD\u65B0\u52A0\u8F7D", "Reload"), () => location.reload(), "btn border"));
});
