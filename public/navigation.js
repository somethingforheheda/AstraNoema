// Auto-generated from web/navigation.ts by ops/web-build.ts. Do not edit directly.
import {S, copyAccess, activeWorkspaceName, hasPageAccess, viewOwner, afterPageSave, setPeek, change, undo, canUndo, canRedo, title, editing, page, pageURL, canManagePage, canEditStructure, canDescribeDatabase, showHistory, exportAll, flush, statusText, checkConnection} from './state.js'
import {displayPlain, pageHistory} from './history.js'
import {collectionSection, currentCollection, watchCollection} from './collections.js'
import {collectionFilter} from './collection-rules.js'
import {phraseWeight, matchWeight} from './search-rank.js'
import {pageFontPicker} from './font-picker.js'
import {changePageAppearance} from './blocks.js'
import {skinPicker} from './skin.js'
import {recentTracker, moveRecent} from './recents.js'
import {windowTitle, pages, ancestors, children, orderChildren, trashed, referencedTables, blockingDatabase, trashPage, restoreParent, restorePage, restoreDatabase, purgePage, purgeDatabase, movePage, copyPage, moveTo, invalidateDB, newPage, block, createDB, dayKey, pageSearchText, searchTarget} from './model.js'
import {$, $$, h, div, span, btn, ib, grow, line, icon, pageIcon, tip, toggle, input, select, item, label, note, L, pref, preferences, pop, submenu, closeFlyout, dismiss, toast, fail, modal, modalHead, closeModal, confirmAction, promptText, copyText, dragResize, prettyTime, stop, pos, append, isComposingInput, captureFocusHint, restoreFocus, isFocusableVisible, rebindMenuIn, menuAnchoredIn} from './ui.js'
import {AdaptiveVirtualizer, toVisualTop} from './db-virtual.js'
import {setupSideMotion, slideSidebar, pulse, flashCopied, positions, reorder, motionPreference, reveal, animateUI} from './motion.js'
const small = () => matchMedia("(max-width:760px)").matches;
function recent() {
  const doc = S.doc;
  if (!doc) return [];
  const ids = pref.recent;
  return ids.map((id) => doc.pages[id]).filter((p) => p && !p.template && !trashed(doc, p));
}
const recordVisit = recentTracker(
  pref,
  (id) => {
    const cur = page();
    return S.pageId === id && !!cur && !trashed(S.doc, cur) && !cur.template;
  },
  (id, delayed) => {
    preferences();
    if (delayed) moveRecent($("#sidebar .recent-pages"), id);
  }
);
const fav = (p) => S.doc?.favorites.includes(p.id);
function favorite(p) {
  const adding = !fav(p);
  change(title(p), () => {
    if (!S.doc) return;
    if (!adding) S.doc.favorites = S.doc.favorites.filter((x) => x !== p.id);
    else S.doc.favorites.push(p.id);
  }, "nav", null);
  const btnEl = $(S.peekId === p.id ? "#peek .favorite-action" : "#bar .favorite-action");
  const svg = btnEl?.querySelector(".ic");
  if (adding) {
    pulse(svg, true);
    if (btnEl) animateUI(btnEl, [{ boxShadow: "0 0 0 0 rgba(232,185,49,.45)" }, { boxShadow: "0 0 0 7px rgba(232,185,49,0)" }], 340, "ease-out");
  } else if (svg) {
    animateUI(svg, [{ transform: "scale(.84)" }, { transform: "scale(1)" }], 180);
  }
}
function newNote(parent = null, database = false, kind = "", initialTitle = "") {
  if (!S.doc || S.team && !S.team.canNew(parent)) return;
  const p = newPage(initialTitle, parent?.id || null);
  change(L("\u65B0\u5EFA\u9875\u9762", "New page"), () => {
    if (!S.doc) return;
    S.doc.pages[p.id] = p;
    if (parent) {
      parent.blocks.push(block("page", "", { page: p.id }));
      if (!pref.open.includes(parent.id)) {
        pref.open.push(parent.id);
        preferences();
      }
    }
    if (database) {
      p.database = true;
      p.full = true;
      p.blocks = [createDB(S.doc, p, "")];
    } else {
      if (pref.defaultFull) p.full = true;
      if (pref.defaultSmall) p.small = true;
    }
    if (kind === "meeting") {
      p.title = dayKey() + " " + L("\u4F1A\u8BAE\u8BB0\u5F55", "Meeting notes");
      p.icon = "\u{1F4DD}";
      p.blocks = [block("h2", L("\u8BAE\u9898", "Agenda")), block("bullet"), block("h2", L("\u8BA8\u8BBA\u8BB0\u5F55", "Notes")), block(), block("h2", L("\u884C\u52A8\u9879", "Action items")), block("todo")];
    } else if (kind === "journal") {
      p.title = dayKey();
      p.icon = "\u{1F4D4}";
      p.blocks = [block("h2", L("\u4ECA\u5929\u7684\u91CD\u70B9", "Focus")), block("todo"), block("h2", L("\u968F\u60F3", "Thoughts")), block(), block("h2", L("\u4ECA\u5929\u7684\u6536\u83B7", "Reflections")), block()];
    }
  }, false, parent, "", database ? "loaded" : { create: p.id });
  if (S.doc.pages[p.id] !== p) return;
  S.navigate(p, { focus: true });
  return p;
}
function protectTables(host, table = null) {
  const doc = S.doc;
  if (!doc || !host && !table) return true;
  const ids = /* @__PURE__ */ new Set();
  const kept = referencedTables(doc, host, table, ids);
  if (!kept.length) return false;
  const names = kept.map((d) => d.title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database")).join("\u3001");
  const links = [...ids].map((id) => doc.pages[id]).filter((p) => !trashed(doc, p) && !p.template);
  const caption = L("\u6570\u636E\u5E93\u4ECD\u88AB\u5F15\u7528", "Database still in use");
  modal([
    modalHead(caption),
    div("modal-body", div(
      "stack",
      note(L("\u300C" + names + "\u300D\u4ECD\u5728\u4F7F\u7528\u3002\u8BF7\u5148\u79FB\u9664\u5173\u8054\u89C6\u56FE\u3001\u94FE\u63A5\u6216\u6536\u85CF\uFF0C\u518D\u5220\u9664\u3002", names + " is still in use. Remove any linked views, links or favorites first.")),
      links.map((p) => item("page", title(p), () => {
        closeModal();
        const target = S.doc?.pages[p.id];
        if (target && !trashed(S.doc, target)) S.navigate(target);
      }))
    )),
    div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"))
  ], { width: 420, title: caption });
  return true;
}
function canTrashPage(p) {
  return !!p && !p.locked && (canManagePage(p) || !!S.team && !S.team.public && (p.db || S.team.info.records?.[p.id]) && S.team.canEdit(p));
}
function trash(p) {
  if (!canTrashPage(p) || S.doc?.pages[p.id] !== p || protectTables(p)) return;
  const parent = p.parent ? S.doc.pages[p.parent] : void 0;
  const canRestore = canManagePage(p);
  change(L("\u79FB\u5230\u56DE\u6536\u7AD9", "Move to trash"), () => {
    if (S.doc) trashPage(S.doc, p);
  }, false, p);
  if (S.doc?.pages[p.id] !== p || !p.trash) return;
  if (S.peekId && trashed(S.doc, S.doc.pages[S.peekId])) setPeek(null);
  if (trashed(S.doc, page())) S.navigate(!trashed(S.doc, parent) ? parent : pages(S.doc, false)[0], { replace: true });
  else S.render();
  const message = L("\u5DF2\u79FB\u5230\u56DE\u6536\u7AD9", "Moved to trash");
  if (canRestore) toast(message, L("\u64A4\u9500", "Undo"), () => undo());
  else toast(message);
}
function duplicate(p) {
  if (!S.doc) return;
  if (S.doc.pages[p.id] !== p || trashed(S.doc, p)) {
    return toast(L("\u9875\u9762\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u8981\u590D\u5236\u7684\u9875\u9762\u3002", "The page changed. Select it again to duplicate it."));
  }
  if (S.team?.bodyPending) {
    const children2 = /* @__PURE__ */ new Map();
    for (const row of Object.values(S.doc.pages)) {
      if (!row.parent || row.trash) continue;
      let items = children2.get(row.parent);
      if (!items) children2.set(row.parent, items = []);
      items.push(row.id);
    }
    const branch = /* @__PURE__ */ new Set([p.id]);
    for (const id of branch) for (const child of children2.get(id) || []) branch.add(child);
    if (p.parent) branch.add(p.parent);
    const pending = Array.from(branch).filter((id) => S.team?.bodyPending?.(id));
    if (pending.length) {
      const current = viewOwner(), rev = S.rev, serial = S.editSerial;
      void S.team.waitForPages?.(pending)?.then((ok) => {
        if (!current()) return;
        if (ok && S.rev === rev && S.editSerial === serial && S.doc?.pages[p.id] === p && pending.every((id) => !S.team?.bodyPending?.(id))) duplicate(p);
        else toast(L("\u9875\u9762\u5DF2\u53D8\u5316\u6216\u672A\u5B8C\u5168\u8F7D\u5165\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9", "Page changed or could not load. Select it again."));
      }).catch(fail);
      return;
    }
  }
  if (p.db) {
    const { doc, team } = S;
    const db = doc.dbs[p.db], source = db && doc.pages[db.page], parent = p.parent ? doc.pages[p.parent] : null;
    const role = team?.info.dbRoles[p.db] ?? (team && (team.public || S.base?.dbs[p.db]) ? 0 : 5);
    if (!db || !source || !parent || db.trash || trashed(doc, source) || role < (p.template ? 4 : 3) || team?.public || !(p.template ? db.templates : db.order).includes(p.id) || db.locked && (!team || role < 5) || source.locked && (!team || team.role(source) >= 4 || team.info.pageLocks?.[source.id]) || parent !== source && (parent.db !== db.id || parent.locked || team && team.role(parent) < 3)) {
      return toast(L("\u6570\u636E\u5E93\u6216\u7236\u9879\u76EE\u5DF2\u9501\u5B9A\uFF0C\u6216\u5F53\u524D\u6743\u9650\u4E0D\u5141\u8BB8\u521B\u5EFA\u526F\u672C\u3002", "Check the database, parent item and your permissions before duplicating."));
    }
    let created = "";
    change(L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => {
      const next = copyPage(doc, p, { title: title(p) + L(" \u526F\u672C", " copy"), locked: false }, true, copyAccess());
      created = next.id;
      if (!next.template) moveTo(db.order, next.id, p.id, true);
      invalidateDB(db, doc);
    }, "db:" + db.id, null, "", "loaded");
    if (created) afterPageSave(created, (entry) => entry.db === db.id && entry.parent === parent.id, (entry) => S.navigate(entry));
    return;
  }
  const rawParent = p.parent ? S.doc.pages[p.parent] : null;
  const canPlaceInParent = !!rawParent && !rawParent.locked && !rawParent.database && canEditStructure(rawParent) && (!S.team || S.team.canEdit(rawParent));
  const targetParent = canPlaceInParent ? rawParent : null;
  if (S.team && !S.team.canNew(targetParent)) return;
  let copy;
  change(L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => {
    if (!S.doc) return;
    const next = copyPage(S.doc, p, { title: title(p) + L(" \u526F\u672C", " copy"), locked: false, ...targetParent ? {} : { parent: null } }, true, copyAccess());
    copy = next;
    if (targetParent) {
      const blocks = targetParent.blocks;
      const idx = blocks.findIndex((b) => b.page === p.id);
      blocks.splice(idx < 0 ? blocks.length : idx + 1, 0, block("page", "", { page: next.id }));
    }
  }, false, null, "", "loaded");
  if (copy) S.navigate(copy);
}
function movablePage(p) {
  if (!p || p.db || p.trash || p.locked || S.doc?.pages[p.id] !== p) return false;
  const old = p.parent ? S.doc.pages[p.parent] : null;
  return !old?.locked && (!S.team || !S.team.public && S.team.canEdit(p) && (!old || S.team.canEdit(old) && canEditStructure(old)));
}
function pageDropMode(r, y, canNest) {
  if (!canNest) return y - r.top < r.height / 2 ? "before" : "after";
  return y - r.top < 7 ? "before" : r.bottom - y < 7 ? "after" : "over";
}
function canPlacePage(p, dest) {
  if (!movablePage(p)) return false;
  if (S.team && (p.parent || null) !== (dest?.id || null) && S.team.role(p) < 5) return false;
  if (!dest) return !S.team || S.team.info.canCreate;
  return dest === S.doc?.pages[dest.id] && !dest.locked && !dest.database && !trashed(S.doc, dest) && canEditStructure(dest) && (!S.team || S.team.canEdit(dest)) && !ancestors(S.doc, dest.id).some((a) => a.id === p.id);
}
function chooseParent(p) {
  if (!movablePage(p)) return;
  S.pickPage?.(L("\u79FB\u52A8\u5230", "Move to"), (dest) => {
    if (!canPlacePage(p, dest)) return;
    change(L("\u79FB\u52A8\u9875\u9762", "Move page"), () => {
      if (S.doc) movePage(S.doc, p, dest?.id || null);
    }, true, p);
  }, (dest) => canPlacePage(p, dest), !S.team || S.team.info.canCreate);
}
function rename(p, anchor) {
  const original = p.title || "", name = L("\u91CD\u547D\u540D", "Rename");
  function save(v) {
    if (v.trim() === original) return;
    const current = S.doc?.pages[p.id];
    if (!current || trashed(S.doc, current) || current.locked || S.team && !S.team.canEdit(current)) return;
    if ((current.title || "") !== original) return toast(L("\u6807\u9898\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u547D\u540D", "Title changed. Rename again."));
    change(title(current), () => {
      current.title = v.trim();
      const id = current.blocks[0]?.db, db = current.database && !S.team?.public && id && S.doc?.dbs[id];
      if (db && db.page === current.id && canDescribeDatabase(current, db)) db.title = current.title;
    }, true, current);
  }
  if (!anchor) return promptText(name, original, save);
  const field = input(original, name, null, { autocomplete: "off", onkeydown: (e) => {
    if (e.key === "Enter") {
      stop(e);
      dismiss("save");
    }
  } });
  pop(anchor, [pageIcon(p, 18), field, ib("check", L("\u5B8C\u6210", "Done"), () => dismiss("save"))], {
    cls: "side-rename",
    width: 320,
    focus: field,
    select: true,
    arrows: false,
    close: (reason) => {
      if (reason === "save" || reason === "outside") save(field.value);
    }
  });
}
function editedTime(stamp) {
  if (!stamp) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - stamp) / 6e4));
  const relative = new Intl.RelativeTimeFormat(L("zh-CN", "en-US"), { numeric: "auto" });
  if (minutes < 1) return L("\u521A\u521A", "just now");
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
  if (minutes < 10080) return relative.format(-Math.floor(minutes / 1440), "day");
  return prettyTime(stamp);
}
function* menuText(p) {
  for (const b of p.blocks) {
    if (b.html) yield displayPlain(b.html);
    if (b.caption) yield b.caption;
    for (const row of b.cells || []) for (const value of row) if (value) yield displayPlain(value);
  }
}
function pageMenuMeta(p) {
  const last = div("page-menu-date", prettyTime(p.updated, true));
  const summary = span("meta", L("\u6B63\u5728\u7EDF\u8BA1\u5B57\u6570\u2026", "Counting characters\u2026"));
  const footer = div(
    "page-menu-meta",
    span("meta", L("\u4E0A\u6B21\u7F16\u8F91\u65E5\u671F", "Last edited")),
    last,
    summary
  );
  const current = viewOwner();
  function update(page2) {
    if (S.team?.bodyPending?.(page2.id)) {
      summary.textContent = L("\u6B63\u6587\u5C1A\u672A\u8F7D\u5165", "Content not loaded");
      return;
    }
    const parts = menuText(page2), stamp = page2.updated, serial = S.editSerial;
    let count = 0;
    function step() {
      const until = performance.now() + 3;
      do {
        const next = parts.next();
        if (next.done) {
          summary.textContent = L("\u6B63\u6587 ", "Content: ") + count + L(" \u5B57", " characters");
          return;
        }
        const compact = next.value.replace(/\s/g, "");
        count += /[\ud800-\udbff]/.test(compact) ? Array.from(compact).length : compact.length;
      } while (performance.now() < until);
      requestAnimationFrame(() => {
        const live = S.doc?.pages[page2.id];
        if (!current() || !summary.closest("#pop") || !live || !hasPageAccess(live)) return;
        if (page2 === live && stamp === live.updated && serial === S.editSerial) step();
        else update(live);
      });
    }
    step();
  }
  update(p);
  if (S.team?.lastEdit) void S.team.lastEdit(p).then((edit) => {
    if (edit?.name && last.closest("#pop")) last.textContent = edit.name + " \xB7 " + prettyTime(edit.stamp || p.updated, true);
  });
  return footer;
}
function pageMenu(p, target, short = false) {
  const footer = pageMenuMeta(p);
  if (S.team?.restrictedMenu(p, target, footer)) return;
  const r = pos(target);
  const locked = !!p.locked;
  const fonts = !short && !p.database && !locked ? pageFontPicker(p) : null;
  const actions = (nodes) => nodes.flat(Infinity).filter((n) => n instanceof HTMLElement && !n.matches(".line"));
  const rowAnchor = () => {
    const opener = target instanceof MouseEvent ? target.target : target;
    return opener instanceof Element ? opener.closest(".side-page") || r : r;
  };
  const renameItems = locked ? [] : [item("pen", L("\u91CD\u547D\u540D", "Rename"), () => rename(p, short ? rowAnchor() : null)), item("smile", L("\u66F4\u6362\u56FE\u6807", "Change icon"), () => S.emoji(p, r))];
  const appearance = actions([fonts ? [
    fonts.row,
    toggle(L("\u5C0F\u53F7\u6587\u672C", "Small text"), p.small, (v) => changePageAppearance(p, () => {
      p.small = v;
    }), "paragraph"),
    toggle(L("\u5168\u5BBD", "Full width"), p.full, (v) => changePageAppearance(p, () => {
      p.full = v;
    }), "maximize"),
    toggle(L("\u6A21\u677F\u6392\u7248", "Template layout"), p.showcase, (v) => change(title(p), () => p.showcase = v, true, p, "", "page"), "gallery")
  ] : null, !short ? renameItems : null]);
  const ai = short ? [] : actions([S.team?.ai.pageItems(p)]);
  const collaboration = actions([S.team?.pageItems(p, true)]);
  const common = actions([
    item("link", L("\u590D\u5236\u94FE\u63A5", "Copy link"), () => copyText(pageURL(p)), "\u2318 \u21E7 L"),
    !short ? item("code", L("\u590D\u5236\u9875\u9762\u5185\u5BB9", "Copy page content"), () => S.copyMarkdown?.(p), "Markdown") : null,
    short ? renameItems : null,
    item("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => duplicate(p)),
    movablePage(p) && (!S.team || S.team.role(p) >= 5) ? item("corner", L("\u79FB\u52A8\u5230", "Move to"), () => chooseParent(p)) : null,
    canManagePage(p) ? item("history", L("\u7248\u672C\u5386\u53F2", "Version history"), () => {
      if (S.doc?.pages[p.id] === p && canManagePage(p)) return S.team ? S.team.history(p) : pageHistory(p);
    }) : null
  ]);
  const management = actions([
    !short ? item("upload", L("\u5BFC\u5165", "Import"), () => S.importFiles?.(p)) : null,
    item("download", L("\u5BFC\u51FA\u9875\u9762", "Export page"), () => S.export(p)),
    canManagePage(p) ? toggle(L("\u9501\u5B9A\u9875\u9762", "Lock page"), locked, (v) => {
      dismiss();
      if (S.doc?.pages[p.id] === p && canManagePage(p)) change(title(p), () => p.locked = v, true, p, "", "page");
    }, "lock") : null,
    canTrashPage(p) ? item("trash", L("\u79FB\u5230\u56DE\u6536\u7AD9", "Move to trash"), () => trash(p), null, "danger") : null
  ]);
  const allowUndo = (redo) => !locked && (!S.team || S.team.canEdit(p)) || S.team?.canReplayRecords(p, redo);
  const other = actions([
    !short ? item("monitor", L("\u6253\u5370\u6216\u53E6\u5B58\u4E3A PDF", "Print or save as PDF"), () => window.print()) : null,
    item("star", fav(p) ? L("\u53D6\u6D88\u6536\u85CF", "Remove from favorites") : L("\u6DFB\u52A0\u5230\u6536\u85CF", "Add to favorites"), () => favorite(p)),
    !p.db && S.doc?.home !== p.id ? item("home", L("\u8BBE\u4E3A\u4E3B\u9875", "Set as home"), () => change(title(p), () => {
      if (S.doc) S.doc.home = p.id;
    }, "nav", null)) : null,
    !short && S.store?.private ? item("id", L("\u590D\u5236\u9875\u9762 ID", "Copy page ID"), () => copyText(p.id)) : null,
    !short && matchMedia("(max-width:680px)").matches ? S.mobilePageActions?.(p, r) : null,
    !short ? [item("undo", L("\u64A4\u9500", "Undo"), () => undo(false, !!S.team), "\u2318 Z", allowUndo(false) && canUndo() ? "" : "unavailable"), item("redo", L("\u91CD\u505A", "Redo"), () => undo(true, !!S.team), "\u2318 \u21E7 Z", allowUndo(true) && canRedo() ? "" : "unavailable")] : null
  ]);
  const body = div("page-menu-actions");
  const searchable = [...common, ...appearance, ...ai, ...collaboration, ...management, ...other];
  const searchBox = input("", L("\u641C\u7D22\u64CD\u4F5C\u2026", "Search actions\u2026"), draw, { autocomplete: "off" });
  const viewHeight = window.visualViewport?.height || innerHeight;
  const compact = viewHeight < 600, veryCompact = viewHeight < 550;
  let menu;
  function draw() {
    fonts?.cancel();
    closeFlyout(false, true);
    body.replaceChildren();
    searchable.forEach((node) => node.classList.remove("current"));
    const query = searchBox.value.trim().toLowerCase();
    if (query) {
      const matches = searchable.filter((node) => [node.textContent, node.dataset.search, node.getAttribute("aria-label")].join(" ").toLowerCase().includes(query));
      append(body, matches.length ? matches : note(L("\u6CA1\u6709\u627E\u5230\u64CD\u4F5C", "No matching actions")));
      $('.item:not(:disabled):not(.unavailable):not([aria-disabled="true"])', body)?.classList.add("current");
    } else {
      append(
        body,
        common,
        appearance.length || ai.length ? [
          line(),
          appearance.length ? submenu("type", L("\u5916\u89C2\u548C\u5E03\u5C40", "Appearance & layout"), () => appearance, { onClose: fonts?.cancel }) : null,
          ai.length ? submenu("bulb", L("\u4E0E AI \u4E00\u8D77\u4F7F\u7528", "Use with AI"), () => ai) : null
        ] : null,
        collaboration.length && !veryCompact ? [line(), compact ? submenu("group", L("\u534F\u4F5C\u4E0E\u901A\u77E5", "Collaboration & alerts"), () => collaboration) : collaboration] : null,
        !veryCompact ? [line(), management] : null,
        line(),
        submenu("more", L("\u66F4\u591A", "More"), () => veryCompact ? [collaboration.length ? [collaboration, line()] : null, management, line(), other] : other)
      );
    }
    menu?.reposition?.();
  }
  draw();
  menu = pop(
    r,
    [!short ? div("page-menu-search", icon("search", 15), searchBox) : null, body, line(), footer],
    { align: "right", width: 290, cls: "page-menu", sheet: true, focus: !short && !small() ? searchBox : null, close: fonts?.cancel }
  );
}
async function signOut() {
  if (S.team) return S.team.logout();
  try {
    await flush();
    if (S.uploads || S.status !== "saved") return toast(L("\u8BF7\u7B49\u5F85\u7B14\u8BB0\u548C\u9644\u4EF6\u4FDD\u5B58\u5B8C\u6210\u3002", "Wait for notes and uploads to finish saving."));
    const response = await fetch("/logout", { method: "POST", headers: { "X-Boundless": "1", "Content-Type": "application/json" }, body: "{}" });
    if (!response.ok) throw Error(L("\u672A\u80FD\u9000\u51FA\u767B\u5F55", "Sign out failed"));
    if ("BroadcastChannel" in window) new BroadcastChannel("inkstone-logout").postMessage("logout");
    location.replace("/");
  } catch (error) {
    fail(error);
  }
}
function workspaceMenu(target) {
  if (S.team && !S.team.public && S.team.workspaceMenu) return S.team.workspaceMenu(target);
  if (!S.store || !S.doc) return;
  const r = pos(target);
  pop(r, [
    S.team?.accountItems(),
    label(activeWorkspaceName()),
    div(
      "workspace-info",
      icon(S.store.private ? "server" : "monitor", 20),
      div(
        "stack",
        span("", S.store.private ? L("\u79C1\u6709\u5DE5\u4F5C\u533A", "Private workspace") : L("\u6D4F\u89C8\u5668\u5DE5\u4F5C\u533A", "Browser workspace")),
        span("note", S.store.config.authenticated ? L("\u901A\u8FC7 HTTPS \u4FDD\u5B58\u5230\u670D\u52A1\u5668", "Saved via HTTPS") : S.store.private ? L("\u901A\u8FC7 SSH \u4FDD\u5B58\u5230\u670D\u52A1\u5668", "Saved on the server via SSH") : L("\u4EC5\u4FDD\u5B58\u5728\u6B64\u6D4F\u89C8\u5668\u3002\u6E05\u9664\u7F51\u7AD9\u6570\u636E\u524D\u8BF7\u5148\u5BFC\u51FA\u3002", "Stored here only. Back up before clearing site data."))
      )
    ),
    S.store.config.authenticated ? item("lock", L("\u9000\u51FA\u767B\u5F55", "Sign out"), signOut) : null,
    S.team && !S.team.admin ? null : item("pen", L("\u5DE5\u4F5C\u533A\u540D\u79F0", "Workspace name"), () => promptText(L("\u5DE5\u4F5C\u533A\u540D\u79F0", "Workspace name"), activeWorkspaceName(), (v) => {
      if (v.trim()) change(v, () => {
        if (S.doc) S.doc.name = v.trim();
      }, "nav", null);
    })),
    line(),
    label(L("\u5916\u89C2", "Appearance")),
    div("choices", ...[
      ["sun", "light", L("\u6D45\u8272", "Light")],
      ["moon", "dark", L("\u6DF1\u8272", "Dark")],
      ["monitor", "system", L("\u7CFB\u7EDF", "System")]
    ].map(([ic, mode, txt]) => btn(ic, txt, () => {
      pref.theme = mode;
      preferences();
      workspaceMenu(r);
    }, "btn " + (pref.theme === mode ? "active" : "")))),
    skinPicker(pref.lang === "en"),
    toggle(L("\u51CF\u5C11\u52A8\u6001\u6548\u679C", "Reduce motion"), !!pref.reduceMotion, (on) => {
      pref.reduceMotion = on;
      preferences();
      motionPreference(on);
    }),
    item("language", L("\u754C\u9762\u8BED\u8A00", "Language"), () => {
      pref.lang = pref.lang === "zh" ? "en" : "zh";
      preferences();
      S.render();
    }, L("English", "\u7B80\u4F53\u4E2D\u6587")),
    line(),
    item("book", L("\u6A21\u677F\u4E2D\u5FC3", "Templates"), () => S.templates?.()),
    item("upload", L("\u5BFC\u5165\u6587\u4EF6\u6216\u5907\u4EFD", "Import files or backup"), () => S.importFiles?.(page())),
    item("archive", L("\u5BFC\u51FA Markdown \u548C\u9644\u4EF6", "Export Markdown & media"), () => S.exportReadable?.()),
    item("download", L("\u5BFC\u51FA\u5B8C\u6574\u5907\u4EFD", "Back up workspace"), () => exportAll().catch(fail)),
    item("code", L("AI \u5DE5\u5177\u4E0E Markdown", "AI tools & Markdown"), () => S.aiTools?.(editing())),
    canManagePage(editing()) ? item("history", L("\u5DE5\u4F5C\u533A\u5386\u53F2\u7248\u672C", "Version history"), showHistory) : null,
    item("trash", L("\u56DE\u6536\u7AD9", "Trash"), () => trashView())
  ], { width: 281, above: true, sheet: true });
}
function sidebarMore(target) {
  const canCreate = !S.team || !!S.team.info?.canCreate;
  pop(target, [
    item("library", L("\u9875\u9762\u5E93", "Library"), () => search("", { library: true })),
    item("book", L("\u6A21\u677F\u4E2D\u5FC3", "Templates"), () => S.templates?.()),
    canCreate ? item("table", L("\u65B0\u5EFA\u6570\u636E\u5E93", "New database"), () => newNote(null, true)) : null,
    canCreate ? item("upload", L("\u5BFC\u5165", "Import"), () => S.importFiles?.(page())) : null,
    item("download", L("\u5BFC\u51FA\u5B8C\u6574\u5907\u4EFD", "Back up workspace"), () => exportAll().catch(fail)),
    item("code", L("AI \u5DE5\u5177\u4E0E Markdown", "AI tools & Markdown"), () => S.aiTools?.(editing())),
    canManagePage(editing()) ? item("history", L("\u5386\u53F2\u7248\u672C", "Version history"), showHistory) : null,
    canCreate ? item("trash", L("\u56DE\u6536\u7AD9", "Trash"), () => trashView()) : null
  ], { above: true });
}
function shortcutHelp() {
  const commands = [
    ["\u2318 / Ctrl  K", L("\u5168\u5C40\u641C\u7D22", "Search workspace")],
    ["\u2318 / Ctrl  N", L("\u65B0\u5EFA\u9875\u9762\uFF08\u6D4F\u89C8\u5668\u53EF\u80FD\u4FDD\u7559\u6B64\u5FEB\u6377\u952E\uFF09", "New page (browser may reserve this shortcut)")],
    ["\u2318 / Ctrl  \\", L("\u663E\u793A\u6216\u6536\u8D77\u4FA7\u680F", "Toggle sidebar")],
    ["\u2318 / Ctrl  ,", L("\u6253\u5F00\u8BBE\u7F6E", "Open settings")],
    ["\u2318 / Ctrl  Z", L("\u64A4\u9500", "Undo")],
    ["\u2318 / Ctrl  \u21E7 Z", L("\u91CD\u505A", "Redo")],
    ["\u2318 / Ctrl  \u21E7 L", L("\u590D\u5236\u9875\u9762\u94FE\u63A5", "Copy link")],
    ["/", L("\u63D2\u5165\u5185\u5BB9\u5757", "Insert a block")],
    ["@", L("\u63D0\u53CA\u9875\u9762", "Mention a page")],
    ["#  ##  ###", L("\u52A0\u7A7A\u683C\u53D8\u6210\u4E09\u7EA7\u6807\u9898", "Space to create headings")],
    ["-   1.   []   >", L("\u52A0\u7A7A\u683C\u521B\u5EFA\u5217\u8868\u3001\u5F85\u529E\u6216\u6298\u53E0\u5757", "Space for lists, to-dos or toggles")],
    ["Tab / \u21E7 Tab", L("\u7F29\u8FDB\u6216\u53D6\u6D88\u7F29\u8FDB", "Indent or outdent")],
    ["\u2318 / Ctrl  D", L("\u590D\u5236\u5F53\u524D\u5757", "Duplicate block")],
    ["\u2318 B / I / U / K", L("\u52A0\u7C97\u3001\u659C\u4F53\u3001\u4E0B\u5212\u7EBF\u3001\u94FE\u63A5", "Bold, italic, underline, link")],
    ["\u2318 / Ctrl  \u21B5", L("\u5207\u6362\u5F85\u529E\u6216\u6253\u5F00\u6570\u636E\u5E93\u884C", "Toggle to-do or open row")],
    ["Esc", L("\u9000\u51FA\u7F16\u8F91\u3001\u5173\u95ED\u5F39\u7A97", "Stop editing or close")]
  ];
  modal([modalHead(L("\u5FEB\u6377\u952E", "Keyboard shortcuts")), div("modal-body", commands.map(([k, v]) => div("shortcut-row", span("", v), h("kbd", "", k))))], { width: 500 });
}
function trashWindow(list, total, make, top, refresh) {
  function item2(i) {
    const row = make(i);
    row.dataset.trashIndex = String(i);
    row.setAttribute("role", "listitem");
    row.setAttribute("aria-posinset", String(i + 1));
    row.setAttribute("aria-setsize", String(total));
    return row;
  }
  list.setAttribute("role", "list");
  if (total <= 48 || typeof ResizeObserver === "undefined") {
    list.replaceChildren(...Array.from({ length: total }, (_, i) => item2(i)));
    list.scrollTop = top;
    return;
  }
  const host = div("trash-window"), mounted = /* @__PURE__ */ new Map();
  const doc = S.doc, access = S.team?.access;
  list.tabIndex = 0;
  Object.assign(host.style, { display: "grid", gridTemplateColumns: "minmax(0,1fr)", overflowAnchor: "none" });
  const virtual = new AdaptiveVirtualizer(6, 12);
  virtual.resetUniform(total, 64);
  let frame = 0, anchor = 0, adjust = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (!host.isConnected) return;
      if (doc !== S.doc || access !== S.team?.access) return refresh();
      draw(list.scrollTop + adjust);
    });
  }
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.target === list) {
        schedule();
        continue;
      }
      const row = entry.target, i = Number(row.dataset.trashIndex);
      const height = entry.borderBoxSize?.[0]?.blockSize || row.offsetHeight;
      if (!height || mounted.get(i) !== row) continue;
      const { delta, scrollAdjust } = virtual.updateHeight(i, height, anchor);
      if (delta) {
        adjust += scrollAdjust;
        schedule();
      }
    }
  });
  function draw(y) {
    const height = list.clientHeight || 520;
    const atEnd = list.scrollTop > 0 && list.scrollTop + height >= list.scrollHeight - 1;
    const active = document.activeElement?.closest("[data-trash-index]");
    const pinned = active && host.contains(active) ? [Number(active.dataset.trashIndex)] : void 0;
    const view = virtual.computeWindow(y, height, performance.now(), pinned);
    const keep = new Set(view.mountedIndices);
    anchor = view.anchorIndex;
    for (const [i, row] of mounted) {
      if (keep.has(i)) continue;
      observer.unobserve(row);
      mounted.delete(i);
      row.remove();
    }
    let next = host.firstElementChild, offset = 0;
    for (const i of view.mountedIndices) {
      let row = mounted.get(i);
      if (!row) {
        row = item2(i);
        mounted.set(i, row);
        host.insertBefore(row, next);
        observer.observe(row);
      } else next = row.nextElementSibling;
      const gap = Math.max(0, toVisualTop(virtual.tree.offsetOf(i), y, view.mapping) - offset);
      row.style.marginTop = gap + "px";
      offset += gap + virtual.tree.get(i);
    }
    host.style.paddingBottom = Math.max(0, view.mapping.virtualHeight - offset) + "px";
    if (atEnd) list.scrollTop = list.scrollHeight;
    else if (adjust) list.scrollTop = y;
    adjust = 0;
  }
  draw(top);
  list.replaceChildren(host);
  list.scrollTop = top;
  function jump(event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    adjust = 0;
    list.scrollTop = event.key === "Home" ? 0 : list.scrollHeight;
  }
  list.addEventListener("keydown", jump);
  list.addEventListener("scroll", schedule, { passive: true });
  observer.observe(list);
  return () => {
    list.removeAttribute("tabindex");
    list.removeEventListener("keydown", jump);
    list.removeEventListener("scroll", schedule);
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
function trashView(initialQuery = "", initialKind = "all") {
  const list = div("trash-list");
  list.setAttribute("aria-label", L("\u56DE\u6536\u7AD9", "Trash"));
  const current = viewOwner();
  const filters = div("trash-filters");
  const foot = div("modal-foot trash-foot");
  let kind = initialKind;
  let release, previous = "";
  const searchBox = input(initialQuery, L("\u641C\u7D22\u56DE\u6536\u7AD9\u4E2D\u7684\u9875\u9762\u6216\u6570\u636E\u5E93\u2026", "Search pages or databases in trash\u2026"), render);
  const canRestore = (p) => {
    const { doc, team } = S;
    if (!p || !doc || doc.pages[p.id] !== p || p.locked) return false;
    if (!team) return true;
    if (!team.canEdit(p) || team.public || team.ended) return false;
    return ancestors(doc, p.id).every((a) => {
      if ((a.trash || a.removedAt != null || a.removedSlot) && !team.canEdit(a)) return false;
      const parent = restoreParent(doc, a);
      return !parent || team.canEdit(parent) && canEditStructure(parent);
    });
  };
  const canClean = (p, column) => {
    const { doc, team } = S;
    if (!team) return true;
    if (!doc || team.ended || team.public || !team.canEdit(p)) return false;
    if (!column) return canEditStructure(p);
    const db = p.db && doc.dbs[p.db];
    return !!db && !db.locked && !doc.pages[db.page]?.locked && !team.columnLocked({ db }, column);
  };
  const canRestoreDb = (db) => S.doc?.dbs[db.id] === db && !!db.trash && !!db.removed && canRestore(S.doc.pages[db.page]) && (!S.team || canEditStructure(S.doc.pages[db.page]) && S.team.info.dbRoles?.[db.id] >= (db.locked ? 5 : 4));
  function blockedHint(parent, restorable) {
    if (!parent) return restorable ? null : div("trash-meta", L("\u8BF7\u5148\u89E3\u9664\u9501\u5B9A\u6216\u53D6\u5F97\u76F8\u5173\u9875\u9762\u548C\u6570\u636E\u5E93\u7684\u7F16\u8F91\u6743\u9650", "Unlock the affected pages or databases, or request edit access."));
    const name = parent.title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database");
    return div("trash-meta", L("\u8BF7\u5148\u6062\u590D\u4E0A\u5C42\u6570\u636E\u5E93\u300C" + name + "\u300D", "Restore the parent database \u201C" + name + "\u201D first"));
  }
  const canPurgePage = (p) => !S.team || !p || !!S.team.info?.owners?.[p.id];
  const canPurgeDb = (db) => !S.team || S.team.info?.dbRoles?.[db.id] === 5;
  function originOf(p) {
    if (p.db && S.doc?.dbs[p.db]) return L("\u6570\u636E\u5E93\uFF1A", "Database: ") + (S.doc?.dbs[p.db].title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database"));
    if (p.parent && S.doc?.pages[p.parent]) return L("\u539F\u4F4D\u7F6E\uFF1A", "From: ") + title(S.doc?.pages[p.parent]);
    return L("\u5DE5\u4F5C\u533A\u9876\u5C42", "Workspace root");
  }
  function dbOriginOf(db) {
    const host = S.doc?.pages[db.page];
    return host ? L("\u6240\u5728\u9875\u9762\uFF1A", "In page: ") + title(host) : L("\u72EC\u7ACB\u6570\u636E\u5E93", "Database");
  }
  function render() {
    const doc = S.doc;
    if (!doc || !current()) {
      release?.();
      list.replaceChildren();
      filters.replaceChildren();
      foot.replaceChildren();
      return;
    }
    const term = searchBox.value.trim().toLowerCase();
    const key = kind + ":" + term, top = previous === key ? list.scrollTop : 0;
    previous = key;
    release?.();
    release = void 0;
    const allDbs = Object.values(doc.dbs).filter((db) => !!db.trash && !!db.removed).sort((a, b) => b.trash - a.trash);
    const allPages = Object.values(doc.pages).filter((p) => !!p.trash && !(p.db && doc.dbs[p.db]?.trash)).sort((a, b) => b.trash - a.trash);
    const totalAll = allDbs.length + allPages.length;
    const dbs = allDbs.filter((db) => (db.title || L("\u6570\u636E\u5E93", "Database")).toLowerCase().includes(term) || dbOriginOf(db).toLowerCase().includes(term));
    const found = allPages.filter((p) => title(p).toLowerCase().includes(term) || originOf(p).toLowerCase().includes(term));
    const showDbs = kind === "pages" ? [] : dbs;
    const showPages = kind === "dbs" ? [] : found;
    const filterTabs = [
      ["all", L("\u5168\u90E8", "All"), allDbs.length + allPages.length],
      ["pages", L("\u9875\u9762", "Pages"), allPages.length],
      ["dbs", L("\u6570\u636E\u5E93", "Databases"), allDbs.length]
    ];
    filters.replaceChildren(...filterTabs.map(([id, txt, n]) => {
      const tab = btn(null, txt + " (" + n + ")", () => {
        kind = id;
        render();
        $(".active", filters)?.focus({ preventScroll: true });
      }, "btn small trash-chip" + (kind === id ? " active" : ""));
      tab.setAttribute("aria-pressed", String(kind === id));
      return tab;
    }));
    const dbRow = (db) => {
      const host = doc.pages[db.page];
      const parentTable = blockingDatabase(doc, host);
      const restorable = !parentTable && canRestoreDb(db);
      const purgeable = canPurgeDb(db);
      return div(
        "trash-row",
        icon("table", 18),
        div(
          "grow",
          div("truncate", db.title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database")),
          div("trash-meta", span("", dbOriginOf(db)), span("", "\xB7"), span("", prettyTime(db.trash, true))),
          blockedHint(parentTable, restorable)
        ),
        restorable ? ib("undo", L("\u6062\u590D\u6570\u636E\u5E93", "Restore database"), () => {
          if (!S.doc || !canRestoreDb(db) || blockingDatabase(S.doc, S.doc.pages[db.page])) return render();
          change(L("\u6062\u590D\u6570\u636E\u5E93", "Restore database"), () => S.doc && restoreDatabase(S.doc, db), true, S.doc.pages[db.page]);
          render();
        }) : null,
        purgeable ? ib("trash", L("\u6C38\u4E45\u5220\u9664\u6570\u636E\u5E93", "Delete database permanently"), () => confirmAction(
          L("\u6C38\u4E45\u5220\u9664\u6570\u636E\u5E93\uFF1F", "Permanently delete database?"),
          (db.title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database")) + L(" \u53CA\u5176\u5168\u90E8\u8BB0\u5F55\u5C06\u88AB\u5F7B\u5E95\u79FB\u9664\uFF0C\u65E0\u6CD5\u6062\u590D\u3002", " and all its records will be removed permanently."),
          () => {
            if (S.doc?.dbs[db.id] !== db || !db.trash || !canPurgeDb(db) || protectTables(null, db)) return;
            change(L("\u6C38\u4E45\u5220\u9664\u6570\u636E\u5E93", "Delete database permanently"), () => S.doc && purgeDatabase(S.doc, db, canClean), true, null);
            trashView(searchBox.value, kind);
          },
          L("\u6C38\u4E45\u5220\u9664", "Delete permanently"),
          true,
          () => trashView(searchBox.value, kind)
        ), "danger") : null
      );
    };
    const pageRow = (p) => {
      const parentTable = blockingDatabase(doc, p);
      const restorable = !parentTable && canRestore(p);
      const purgeable = canPurgePage(p);
      return div(
        "trash-row",
        pageIcon(p),
        div(
          "grow",
          div("truncate", title(p)),
          div("trash-meta", span("", originOf(p)), span("", "\xB7"), span("", prettyTime(p.trash, true))),
          blockedHint(parentTable, restorable)
        ),
        restorable ? ib("undo", L("\u6062\u590D", "Restore"), () => {
          if (!S.doc || !canRestore(p) || !p.trash || blockingDatabase(S.doc, p)) return render();
          change(L("\u6062\u590D\u9875\u9762", "Restore page"), () => S.doc && restorePage(S.doc, p), true, null);
          render();
          afterPageSave(p.id, (live) => !live.trash, (live) => toast(L("\u5DF2\u6062\u590D\u300C" + title(live) + "\u300D", 'Restored "' + title(live) + '"'), L("\u6253\u5F00", "Open"), () => {
            const target = S.doc?.pages[p.id];
            if (target && !trashed(S.doc, target)) {
              closeModal();
              S.navigate(target);
            }
          }));
        }) : null,
        purgeable ? ib("trash", L("\u6C38\u4E45\u5220\u9664", "Delete permanently"), () => confirmAction(
          L("\u6C38\u4E45\u5220\u9664\u9875\u9762\uFF1F", "Permanently delete?"),
          title(p) + L(" \u53CA\u5176\u5B50\u9875\u9762\u5C06\u4ECE\u5DE5\u4F5C\u533A\u5F7B\u5E95\u79FB\u9664\u3002", " and its subpages will be removed permanently."),
          () => {
            if (S.doc?.pages[p.id] !== p || !p.trash || !canPurgePage(p) || protectTables(p)) return;
            change(L("\u6C38\u4E45\u5220\u9664", "Delete permanently"), () => S.doc && purgePage(S.doc, p, void 0, canClean), true, null);
            trashView(searchBox.value, kind);
          },
          L("\u6C38\u4E45\u5220\u9664", "Delete permanently"),
          true,
          () => trashView(searchBox.value, kind)
        ), "danger") : null
      );
    };
    const shownCount = showDbs.length + showPages.length;
    if (!shownCount) {
      list.removeAttribute("role");
      list.replaceChildren(div(
        "empty-state",
        icon("trash", 32),
        totalAll ? L("\u6CA1\u6709\u5339\u914D\u7684\u56DE\u6536\u7AD9\u9879\u76EE", "No matching items in trash") : L("\u56DE\u6536\u7AD9\u4E3A\u7A7A", "No pages in trash")
      ));
    } else release = trashWindow(list, shownCount, (i) => i < showDbs.length ? dbRow(showDbs[i]) : pageRow(showPages[i - showDbs.length]), top, render);
    const purgeableDbs = allDbs.filter((db) => canPurgeDb(db));
    const purgeablePages = allPages.filter((p) => canPurgePage(p));
    const purgeCount = purgeableDbs.length + purgeablePages.length;
    const summaryText = totalAll === shownCount ? L("\u5171 " + totalAll + " \u9879", "Total " + totalAll) : L("\u663E\u793A " + shownCount + " / " + totalAll + " \u9879", "Showing " + shownCount + " / " + totalAll);
    const restoreBtn = btn("undo", L("\u5168\u90E8\u6062\u590D", "Restore all"), () => {
      const restorableDbs = showDbs.filter(canRestoreDb).sort((a, b) => ancestors(doc, a.page).length - ancestors(doc, b.page).length);
      const restorablePages = showPages.filter(canRestore);
      let count = 0;
      change(L("\u6279\u91CF\u6062\u590D", "Restore all"), () => {
        if (!S.doc) return;
        for (const db of restorableDbs) if (canRestoreDb(db) && restoreDatabase(S.doc, db)) count++;
        for (const p of restorablePages) if (p.trash && canRestore(p) && restorePage(S.doc, p)) count++;
      }, true, null);
      if (count) toast(L("\u5DF2\u6062\u590D ", "Restored ") + count + L(" \u9879", " items"));
      render();
    }, "btn border");
    restoreBtn.disabled = !showDbs.some((db) => canRestoreDb(db) && !blockingDatabase(doc, doc.pages[db.page])) && !showPages.some((p) => canRestore(p) && !blockingDatabase(doc, p));
    const skippedOthers = totalAll - purgeCount;
    const emptyBtn = btn("trash", L("\u6E05\u7A7A\u56DE\u6536\u7AD9", "Empty trash"), () => confirmAction(
      L("\u6E05\u7A7A\u56DE\u6536\u7AD9\uFF1F", "Empty trash?"),
      L("\u5C06\u6C38\u4E45\u5220\u9664\u56DE\u6536\u7AD9\u4E2D\u5C5E\u4E8E\u4F60\u7684 ", "Permanently delete your ") + purgeCount + L(" \u9879\u5185\u5BB9\uFF08\u542B\u5B50\u9875\u9762\u548C\u6570\u636E\u5E93\uFF09\uFF0C\u6B64\u64CD\u4F5C\u4E0D\u53EF\u64A4\u9500\u3002", " items (including subpages and databases). This cannot be undone.") + (skippedOthers > 0 ? L("\uFF08\u53E6\u6709 " + skippedOthers + " \u9879\u4ED6\u4EBA\u6240\u6709\u7684\u5171\u4EAB\u5185\u5BB9\u5C06\u88AB\u4FDD\u7559\uFF09", " (" + skippedOthers + " shared items owned by others will be kept.)") : ""),
      () => {
        const current2 = S.doc;
        if (!current2) return;
        if (purgeableDbs.some((db) => current2.dbs[db.id] !== db || !db.trash || !canPurgeDb(db) || protectTables(null, db)) || purgeablePages.some((p) => current2.pages[p.id] !== p || !p.trash || !canPurgePage(p) || protectTables(p))) return;
        change(L("\u6E05\u7A7A\u56DE\u6536\u7AD9", "Empty trash"), () => {
          for (const db of purgeableDbs) purgeDatabase(current2, db, canClean);
          for (const p of purgeablePages) if (current2.pages[p.id]) purgePage(current2, p, void 0, canClean);
        }, true, null);
        toast(L("\u5DF2\u6E05\u7A7A\u56DE\u6536\u7AD9", "Trash emptied"));
        trashView(searchBox.value, kind);
      },
      L("\u6E05\u7A7A\u56DE\u6536\u7AD9", "Empty trash"),
      true,
      () => trashView(searchBox.value, kind)
    ), "btn border danger");
    emptyBtn.disabled = purgeCount === 0;
    foot.replaceChildren(span("meta trash-summary", summaryText), grow(), restoreBtn, emptyBtn);
  }
  render();
  modal(
    [modalHead(L("\u56DE\u6536\u7AD9", "Trash")), div("modal-body stack", div("trash-toolbar", searchBox, filters), list), foot],
    { width: 620, close: () => release?.() }
  );
}
function searchTerm(value) {
  const term = value.trim();
  const quoted = term.match(/^(?:"(.+)"|“(.+)”)$/);
  return (quoted ? (quoted[1] || quoted[2]).trim() : term).toLowerCase();
}
function searchBatch(candidates, q, order, sort) {
  const matches = [], remaining = [];
  const collator = sort === "title" ? new Intl.Collator("zh") : null;
  function compare(a, b) {
    if (a.score !== b.score) return a.score - b.score;
    if (sort === "relevance" && q && a.weight !== b.weight) return b.weight - a.weight;
    if (collator) return collator.compare(title(a.p), title(b.p));
    if (sort === "recent" && a.index !== b.index) return a.index - b.index;
    return b.p.updated - a.p.updated;
  }
  const entry = (p, score, at = -1, weight = 0) => ({ p, score, at, weight, index: order.get(p.id) ?? 9999 });
  let exact = false;
  for (const p of candidates) {
    const name = title(p).toLowerCase();
    if (q && !name.includes(q)) {
      remaining.push(p);
      continue;
    }
    if (name === q) exact = true;
    const weight = sort === "relevance" && q ? name === q ? 3 : 1 / (1 + name.indexOf(q)) + q.length / Math.max(name.length, 1) : 0;
    matches.push(entry(p, q && !name.startsWith(q) ? 1 : 0, -1, weight));
  }
  matches.sort(compare);
  function appendBody(offset, rank) {
    const tail = [];
    for (const p of remaining) {
      const at = offset(p);
      if (at >= 0) tail.push(entry(p, 2, at, rank?.(p, at)));
    }
    remaining.length = 0;
    for (const result of tail.sort(compare)) matches.push(result);
  }
  return { matches, exact, appendBody };
}
function contents(p) {
  return S.doc ? pageSearchText(S.doc, p) : "";
}
function sourceOffset(text, lower, at, end = false) {
  if (text.length === lower.length) return at;
  let units = 0, visible = 0;
  for (const char of text) {
    if (units === at) return visible;
    units += char.toLowerCase().length;
    if (at < units) return visible + (end ? char.length : 0);
    visible += char.length;
  }
  return visible;
}
function highlightText(source, q) {
  if (!q) return source;
  const text = String(source || "");
  const lower = text.toLowerCase(), term = q.toLowerCase();
  const idx = lower.indexOf(term);
  if (idx < 0) return text;
  const parts = [];
  let pos2 = 0, found = idx;
  while (found >= 0 && parts.length < 12) {
    const start = sourceOffset(text, lower, found);
    const stop2 = sourceOffset(text, lower, found + term.length, true);
    if (start > pos2) parts.push(text.slice(pos2, start));
    if (stop2 > pos2) parts.push(h("mark", "search-hit", text.slice(Math.max(pos2, start), stop2)));
    pos2 = stop2;
    found = lower.indexOf(term, found + term.length);
  }
  if (pos2 < text.length) parts.push(text.slice(pos2));
  return parts;
}
function search(initial = "", opts = {}) {
  const belongs = viewOwner(), index = S.team?.searchIndex, team = S.team;
  const headline = opts.title || (opts.library ? L("\u9875\u9762\u5E93", "Library") : L("\u641C\u7D22", "Search"));
  const rule = opts.collection;
  const allowed = () => {
    if (!S.doc || rule && !currentCollection(rule)) return [];
    const filter = rule ? collectionFilter(S.doc, rule) : opts.allow;
    return pages(S.doc).filter((p) => hasPageAccess(p) && (!filter || filter(p)));
  };
  let all = allowed(), rev = S.rev, edit = S.editSerial, access = S.team?.access || 0, sequence = 0, waiting = false, openWhenReady = 0, drawnKey = "";
  const box = input(initial, opts.title || L("\u641C\u7D22\u9875\u9762\u3001\u5185\u5BB9\u6216\u5FEB\u6377\u64CD\u4F5C\u2026", "Search pages, content or actions\u2026"), draw, { class: "search-box", autocomplete: "off" });
  const results = div("search-results");
  const askAI = S.team && !S.team.public && S.team.aiEnabled !== false && !opts.pick ? btn("bulb", L("\u7528 AI \u67E5\u8BE2\u6240\u9009\u6765\u6E90", "Ask AI about selected sources"), () => S.team?.ai.chat(void 0, { prompt: box.value, search: true }), "item search-ai") : null;
  const sort = select([["recent", L("\u6700\u8FD1\u8BBF\u95EE", "Recently visited"), { icon: "history", menuOnly: true }], ["relevance", L("\u76F8\u5173\u5EA6", "Relevance"), { icon: "search", menuOnly: true }], ["edited", L("\u6700\u540E\u7F16\u8F91", "Last edited"), { icon: "clock", menuOnly: true }], ["title", L("\u6309\u540D\u79F0", "Name"), { icon: "type", menuOnly: true }]], opts.library ? "edited" : "recent", draw, "search-filter", { label: L("\u7ED3\u679C\u6392\u5E8F", "Sort results") });
  const kind = select([["all", L("\u5168\u90E8", "All")], ["notes", L("\u9875\u9762", "Pages")], ["db", L("\u542B\u6570\u636E\u5E93", "Databases")], ["row", L("\u6570\u636E\u5E93\u6761\u76EE", "Database pages")], ["fav", L("\u6536\u85CF", "Favorites")]].filter(([id]) => id !== "fav" || !S.team?.public).map(([id, name], i) => [id, name, { icon: ["grid", "page", "table", "list", "star"][i], menuOnly: true }]), opts.kind || "all", draw, "search-filter", { label: L("\u5185\u5BB9\u7C7B\u578B", "Content type") });
  const order = new Map(recent().map((p, i) => [p.id, i]));
  const textById = /* @__PURE__ */ new Map();
  const canCreate = !S.team || !!S.team.info?.canCreate;
  const quickActions = !opts.pick && !opts.library ? [
    canCreate ? { ic: "edit", name: L("\u65B0\u5EFA\u9875\u9762", "New page"), hint: "\u2318 N", keys: "\u65B0\u5EFA \u9875\u9762 new page create add", run: () => newNote() } : null,
    canCreate ? { ic: "table", name: L("\u65B0\u5EFA\u6570\u636E\u5E93", "New database"), hint: "", keys: "\u65B0\u5EFA \u6570\u636E\u5E93 \u8868\u683C new database table", run: () => newNote(null, true) } : null,
    !S.team?.public ? { ic: "book", name: L("\u6253\u5F00\u6A21\u677F\u4E2D\u5FC3", "Open templates"), hint: "", keys: "\u6A21\u677F \u4E2D\u5FC3 templates gallery", run: () => S.templates?.() } : null,
    S.team && !S.team.public ? { ic: "settings", name: L("\u6253\u5F00\u8BBE\u7F6E", "Open settings"), hint: "\u2318 ,", keys: "\u8BBE\u7F6E \u504F\u597D \u8D26\u53F7 \u6210\u5458 settings preferences", run: () => S.team?.settings() } : null,
    S.team && !S.team.public ? { ic: "inbox", name: L("\u6253\u5F00\u6536\u4EF6\u7BB1", "Open inbox"), hint: "", keys: "\u6536\u4EF6\u7BB1 \u901A\u77E5 inbox notifications", run: () => S.team?.openInbox?.() } : null,
    S.team && !S.team.public && canCreate ? { ic: "plus", name: L("\u65B0\u5EFA\u5DE5\u4F5C\u7A7A\u95F4", "New workspace"), hint: "", keys: "\u65B0\u5EFA \u5DE5\u4F5C\u7A7A\u95F4 workspace create", run: () => S.team?.createWorkspace?.() } : null,
    S.team && !S.team.public ? { ic: "panel", name: L("\u81EA\u5B9A\u4E49\u4FA7\u8FB9\u680F", "Customize sidebar"), hint: "", keys: "\u81EA\u5B9A\u4E49 \u4FA7\u8FB9\u680F sidebar customize", run: () => S.team?.customizeSidebar?.() } : null,
    { ic: pref.theme === "dark" ? "sun" : "moon", name: pref.theme === "dark" ? L("\u5207\u6362\u5230\u6D45\u8272\u5916\u89C2", "Switch to light mode") : L("\u5207\u6362\u5230\u6DF1\u8272\u5916\u89C2", "Switch to dark mode"), hint: "", keys: "\u4E3B\u9898 \u5916\u89C2 \u6DF1\u8272 \u6D45\u8272 \u6697\u9ED1 dark light theme appearance", run: () => {
      pref.theme = pref.theme === "dark" ? "light" : "dark";
      preferences();
    } },
    canCreate ? { ic: "upload", name: L("\u5BFC\u5165\u6587\u4EF6", "Import files"), hint: "", keys: "\u5BFC\u5165 import markdown csv zip ink", run: () => S.importFiles?.(page()) } : null,
    page() ? { ic: "download", name: L("\u5BFC\u51FA\u5F53\u524D\u9875\u9762", "Export current page"), hint: "", keys: "\u5BFC\u51FA export markdown html pdf", run: () => {
      const cur = page();
      if (cur) S.export(cur);
    } } : null,
    canCreate ? { ic: "trash", name: L("\u6253\u5F00\u56DE\u6536\u7AD9", "Open trash"), hint: "", keys: "\u56DE\u6536\u7AD9 \u5220\u9664 trash deleted restore", run: () => trashView() } : null,
    { ic: "help", name: L("\u952E\u76D8\u5FEB\u6377\u952E", "Keyboard shortcuts"), hint: "\u2318 \u21E7 /", keys: "\u5FEB\u6377\u952E \u5E2E\u52A9 shortcuts help keyboard", run: () => shortcutHelp() }
  ].filter((action) => action !== null) : [];
  const usable = () => {
    if (belongs()) return true;
    if (box.isConnected && box.closest(".modal") && !box.closest("[inert]")) closeModal();
    return false;
  };
  const stale = () => rev !== S.rev || edit !== S.editSerial || access !== (S.team?.access || 0);
  function matchesKind(p, filter, favorites) {
    if (filter === "all") return true;
    if (filter === "row") return !!p.db;
    if (filter === "notes") return !p.db;
    if (filter === "db") return p.blocks.some((b) => b.type === "database");
    return favorites ? favorites.has(p.id) : S.doc?.favorites.includes(p.id);
  }
  function resolveHit(target) {
    if (!usable()) return null;
    const live = S.doc && Object.hasOwn(S.doc.pages, target.id) ? S.doc.pages[target.id] : null;
    if (!live || !hasPageAccess(live)) {
      toast(L("\u6CA1\u6709\u6B64\u9875\u6743\u9650\uFF0C\u6216\u9875\u9762\u5DF2\u88AB\u79FB\u9664", "Page is unavailable or access was revoked"));
      draw(void 0, void 0, true);
      return null;
    }
    if (trashed(S.doc, live)) {
      toast(L("\u8BE5\u9875\u9762\u5DF2\u79FB\u5165\u56DE\u6536\u7AD9", "This page has been moved to trash"));
      draw(void 0, void 0, true);
      return null;
    }
    if (live.template || opts.allow && !opts.allow(live) || !matchesKind(live, kind.value) || rule && (!currentCollection(rule) || !S.doc || !collectionFilter(S.doc, rule)(live))) {
      toast(L("\u8BE5\u9875\u9762\u5DF2\u4E0D\u5728\u5F53\u524D\u8303\u56F4\u5185", "This page is no longer in the current scope"));
      draw(void 0, void 0, true);
      return null;
    }
    return live;
  }
  function pauseForComposition() {
    sequence++;
    waiting = false;
    openWhenReady = 0;
    drawnKey = "";
    S.team?.searchIndex?.cancel?.();
    team?.cancelPageSearch?.();
    results.setAttribute("aria-busy", "false");
    results.replaceChildren();
    askAI?.classList.remove("current");
  }
  box.addEventListener("compositionstart", pauseForComposition);
  box.addEventListener("compositionend", () => draw());
  box.addEventListener("ink:composition-recovered", () => draw());
  box.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || isComposingInput(box)) return;
    const first = $(".search-item", results);
    if (first) {
      if ((e.key === "Enter" || e.key === "ArrowDown") && !askAI?.classList.contains("current") && !$(".current", results)) {
        stop(e);
        if (e.key === "Enter") first.click();
        else {
          first.classList.add("current");
          first.scrollIntoView({ block: "nearest" });
        }
      }
      return;
    }
    if (!waiting) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      stop(e);
      openWhenReady = 0;
    } else if (e.key === "Enter" && !askAI?.classList.contains("current")) {
      stop(e);
      openWhenReady = sequence;
    }
  });
  function draw(_value, event, force = false) {
    if (!usable()) return;
    if (event?.isComposing || isComposingInput(box)) {
      pauseForComposition();
      return;
    }
    const nextKey = [box.value, kind.value, sort.value, S.rev, S.editSerial, S.team?.access || 0].join("\0");
    if (!force && event?.type === "input" && nextKey === drawnKey && !stale()) return;
    drawnKey = nextKey;
    const id = ++sequence;
    waiting = false;
    openWhenReady = 0;
    askAI?.classList.remove("current");
    $(".current", results)?.classList.remove("current");
    results.scrollTop = 0;
    if (force || stale()) {
      all = allowed();
      rev = S.rev;
      edit = S.editSerial;
      access = S.team?.access || 0;
      textById.clear();
    }
    const rawQ = box.value.trim(), q = searchTerm(rawQ);
    if (!q) S.team?.searchIndex?.cancel?.();
    const ranked = sort.value === "relevance";
    const filter = kind.value;
    const favorites = filter === "fav" ? new Set(S.doc?.favorites) : null;
    const candidates = filter === "all" ? all : all.filter((p) => matchesKind(p, filter, favorites));
    team?.cancelPageSearch?.();
    let incomplete = false;
    let remote = null;
    const query = q && team?.matchPages?.(q, candidates);
    const missing = query ? new Set(candidates.filter((p) => team?.bodyPending?.(p.id)).map((p) => p.id)) : void 0;
    const bodies = q && !query ? team?.waitForPages?.() : void 0;
    const work = q && (query ? Promise.all([query, index?.find(q)]).then(([rows, hits]) => {
      incomplete = rows === "unavailable";
      remote = rows === "unavailable" ? /* @__PURE__ */ new Map() : rows;
      return hits ?? null;
    }) : bodies ? bodies.then(async (ok) => {
      await Promise.resolve();
      if (!ok || id !== sequence || !box.isConnected || !usable() || stale()) return null;
      return S.team?.searchIndex?.find(q, ranked) ?? null;
    }) : S.team?.searchIndex?.find(q, ranked));
    const pendingHit = (p) => remote && team?.bodyPending?.(p.id) ? remote.get(p.id) : void 0;
    const batch = searchBatch(candidates, q, order, sort.value);
    const { matches } = batch;
    let count = 0, limit = 80;
    const heading = label("");
    const more = btn(null, L("\u663E\u793A\u66F4\u591A", "Show more"), () => {
      limit += 80;
      appendRows();
      box.focus({ preventScroll: true });
    }, "btn subtle search-more");
    more.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };
    results.replaceChildren();
    if (opts.root && !q) results.append(item("home", activeWorkspaceName(), () => {
      closeModal();
      opts.pick?.(null);
    }));
    results.append(more);
    function appendRows() {
      if (matches.length) {
        if (!heading.parentNode) results.insertBefore(heading, more);
        const sortLabel = sort.selectedIndex != null ? sort.options?.[sort.selectedIndex]?.text || "" : "";
        heading.textContent = q ? L("\u9875\u9762", "Pages") + " \xB7 " + matches.length : sortLabel;
      }
      const fragment = document.createDocumentFragment();
      while (count < Math.min(limit, matches.length)) {
        const { p, at } = matches[count++];
        let detail = pendingHit(p)?.detail || "";
        if (at >= 0 && !detail) {
          const s = textById.get(p.id) ?? contents(p);
          const visible = sourceOffset(s, s.toLowerCase(), at);
          let start = Math.max(0, visible - 20), stop2 = visible + 80;
          if (/[\uDC00-\uDFFF]/.test(s.charAt(start))) start++;
          if (/[\uDC00-\uDFFF]/.test(s.charAt(stop2))) stop2--;
          detail = (start ? "\u2026" : "") + s.slice(start, stop2);
        }
        const trailParts = ancestors(S.doc, p.id).slice(0, -1).filter(hasPageAccess).map(title);
        if (p.db && S.doc?.dbs[p.db]) trailParts.push(S.doc.dbs[p.db].title || L("\u672A\u547D\u540D\u6570\u636E\u5E93", "Untitled database"));
        const trail = trailParts.join(" / ");
        const highlighted = detail ? highlightText(detail, q) : null;
        const sub = detail ? trail ? [trail, " \xB7 ", highlighted] : highlighted : trail || activeWorkspaceName();
        const row = item(
          pageIcon(p, 20),
          div("grow", div("truncate result-name", highlightText(title(p), q)), div("truncate result-sub", sub)),
          (e) => {
            const live = resolveHit(p);
            if (!live || !S.doc) return;
            if (stale() && pendingHit(live)) {
              draw(void 0, void 0, true);
              return;
            }
            const hit = at >= 0 && !opts.pick ? pendingHit(live) ?? searchTarget(S.doc, live, q) : {};
            if (!hit && !title(live).toLowerCase().includes(q)) {
              toast(L("\u5185\u5BB9\u5DF2\u66F4\u65B0\uFF0C\u641C\u7D22\u7ED3\u679C\u5DF2\u5237\u65B0", "Content changed. Search results refreshed."));
              draw(void 0, void 0, true);
              return;
            }
            const block2 = hit?.block;
            if (!opts.pick && (e.ctrlKey || e.metaKey)) {
              window.open(pageURL(live, block2 ? { block: block2 } : {}), "_blank", "noopener");
              return;
            }
            if (opts.pick && team?.bodyPending?.(live.id)) {
              void team.waitForPages?.([live.id])?.then((ok) => {
                if (id !== sequence || !box.isConnected || !usable()) return;
                if (!ok || stale() || team.bodyPending?.(live.id)) return draw(void 0, void 0, true);
                const verified = resolveHit(live);
                if (verified) {
                  closeModal();
                  opts.pick?.(verified);
                }
              }).catch(fail);
              return;
            }
            closeModal();
            if (opts.pick) opts.pick(live);
            else S.navigate(live, { focusPage: true, block: block2 });
          },
          prettyTime(p.updated),
          "search-item"
        );
        row.dataset.hit = p.id;
        fragment.append(row);
      }
      if (fragment.childNodes.length) results.insertBefore(fragment, more);
      more.hidden = count >= matches.length;
    }
    function activateFirst() {
      if (!askAI?.classList.contains("current") && !$(".current", results)) $(".item", results)?.classList.add("current");
    }
    function finish(hits) {
      const initial2 = !waiting || !count;
      waiting = false;
      const weights = ranked && hits && !query ? new Map(Array.from(hits.keys(), (key, i) => [key, hits.size - i])) : null;
      batch.appendBody((p) => {
        if (remote && team?.bodyPending?.(p.id)) return remote.get(p.id)?.at ?? -1;
        if (hits && !missing?.has(p.id)) return hits.get(p.id) ?? -1;
        let text = textById.get(p.id);
        if (text === void 0) {
          text = contents(p);
          textById.set(p.id, text);
        }
        return text.toLowerCase().indexOf(q);
      }, ranked ? (p, at) => {
        const hit = pendingHit(p);
        if (hit) return matchWeight(hit.length, hit.count, at);
        if (weights) return weights.get(p.id) ?? 0;
        const text = textById.get(p.id) ?? contents(p);
        textById.set(p.id, text);
        return phraseWeight(text.toLowerCase(), q, at);
      } : void 0);
      results.setAttribute("aria-busy", "false");
      appendRows();
      const matchedActions = q && quickActions.length ? quickActions.filter((a) => (a.name + " " + a.keys).toLowerCase().includes(q)).slice(0, 5) : [];
      if (matchedActions.length) {
        results.append(label(L("\u5FEB\u6377\u64CD\u4F5C", "Quick actions")));
        for (const a of matchedActions) {
          results.append(item(a.ic, span("truncate", highlightText(a.name, q)), () => {
            closeModal();
            a.run();
          }, a.hint || null, "search-action"));
        }
      }
      if (incomplete) {
        openWhenReady = 0;
        const retry = btn(null, L("\u91CD\u8BD5", "Retry"), () => {
          box.focus({ preventScroll: true });
          draw(void 0, void 0, true);
        }, "btn small subtle search-retry");
        retry.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        };
        results.prepend(h(
          "div",
          { role: "status", class: "cluster search-partial" },
          span("grow meta", L("\u90E8\u5206\u9875\u9762\u7684\u6B63\u6587\u6682\u65F6\u65E0\u6CD5\u641C\u7D22", "Some pages could not be searched")),
          retry
        ));
      }
      if (!incomplete && !matches.length && !matchedActions.length && !(opts.root && !q)) results.append(div("empty-state", icon("search", 26), L("\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684\u9875\u9762", "No matching pages")));
      if (!incomplete && !opts.pick && !rule && q && canCreate && !batch.exact) {
        results.append(item("plus", L("\u65B0\u5EFA\u9875\u9762\u300C" + rawQ + "\u300D", 'Create page "' + rawQ + '"'), () => {
          closeModal();
          newNote(null, false, "", rawQ);
        }, L("\u65B0\u9875\u9762", "New"), "search-create"));
      }
      if (initial2) activateFirst();
      if (openWhenReady === id) $(".search-item.current", results)?.click();
    }
    if (!work) return finish();
    waiting = true;
    results.setAttribute("aria-busy", "true");
    appendRows();
    activateFirst();
    const busy = div("menu-label search-busy", L("\u6B63\u5728\u641C\u7D22\u6B63\u6587\u2026", "Searching content\u2026"));
    results.append(busy);
    void work.then((hits) => {
      if (id !== sequence || !box.isConnected || !usable() || searchTerm(box.value) !== q) return;
      if (stale() || query && remote === null) {
        const open = openWhenReady === id;
        draw(void 0, void 0, true);
        if (open && waiting) openWhenReady = sequence;
        else if (open && usable()) $(".search-item.current", results)?.click();
        return;
      }
      busy.remove();
      finish(hits);
    });
  }
  draw();
  let unwatch;
  const panel = modal([
    div("search-line", icon("search", 22), box, ib("x", L("\u5173\u95ED", "Close"), closeModal)),
    div("search-options", kind, sort, grow(), span("meta", headline)),
    askAI,
    results,
    div("search-footer", span("", L("\u2191\u2193 \u9009\u62E9\u3000\u21B5 \u6253\u5F00\u3000Esc \u5173\u95ED", "\u2191\u2193 Select\u3000\u21B5 Open\u3000Esc Close")), grow(), icon("page", 15), activeWorkspaceName())
  ], { cls: "search-modal", width: 680, arrows: true, focus: box, title: headline, stack: opts.stack, close: () => {
    unwatch?.();
    sequence++;
    waiting = false;
    openWhenReady = 0;
    index?.cancel?.();
    team?.cancelPageSearch?.();
  } });
  if (rule) {
    let day = dayKey();
    unwatch = watchCollection(() => {
      if (!box.isConnected || !usable()) return;
      if (!currentCollection(rule)) {
        closeModal();
        return;
      }
      if (stale() || day !== dayKey()) {
        day = dayKey();
        draw(void 0, void 0, true);
      }
    });
  }
  const guard = (event) => {
    if (!usable()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  panel.addEventListener("keydown", guard, true);
  panel.addEventListener("click", guard, true);
}
let toggledTree = null;
let activeChildIndex = null;
const SIDEBAR_FLIP_MAX = 120;
const SIDEBAR_CHUNK = 120;
const sidebarWindows = /* @__PURE__ */ new Map();
const observers = /* @__PURE__ */ new Set();
const tabPositions = /* @__PURE__ */ new Map();
const windowRows = /* @__PURE__ */ new WeakMap();
let sidebarFrames = [];
let releaseSidebar;
let sidebarTargets = [];
function sidebarShift(top, bottom, height) {
  return top < 0 ? top : Math.max(0, bottom - height);
}
function revealSidebarPage(id, created = false) {
  if (S.team?.public || small()) return;
  const list = $("#sidebar .side-list");
  if (!list?.clientHeight) return;
  const bounds = list.getBoundingClientRect();
  const rows = () => $$('.side-page[data-page="' + CSS.escape(id) + '"]', list);
  const distance = (row2) => {
    const r = row2.getBoundingClientRect();
    return sidebarShift(r.top - bounds.top, r.bottom - bounds.top, list.clientHeight);
  };
  const main = (row2) => !row2.closest('[data-section="recent"],[data-section="favorite"]');
  let found = rows();
  if (!created && found.some((row2) => !distance(row2))) return;
  if (!found.some(main)) {
    for (const reveal2 of sidebarTargets) {
      reveal2(id, list);
      found = rows();
      if (found.some(main)) break;
    }
  }
  const row = found.find(main) || found[0];
  if (row) list.scrollTop += distance(row);
}
function virtualSidebar(box, items, key, renderOne, afterChunk, tree) {
  const index = activeChildIndex;
  if (!index || typeof ResizeObserver === "undefined" || key === "recent") return false;
  const limit = SIDEBAR_CHUNK * 4;
  if (items.length < limit && (!tree || !pref.open.length || !index.size && !items.some((p) => p.database))) return false;
  const slots = [];
  const open = new Set(pref.open);
  const visit = (p, depth = 0, parent = "") => {
    slots.push({ page: p, depth, parent });
    if (!tree || depth > 12 || !open.has(p.id)) return;
    for (const child of index.get(p.id) || []) visit(child, depth + 1, p.id);
    if (p.database) for (const view of p.blocks[0]?.views || []) slots.push({ page: p, depth, parent: p.id, view });
  };
  for (const p of items) visit(p);
  if (slots.length < limit) return false;
  const host = div("side-window");
  const rows = /* @__PURE__ */ new Map();
  let height = small() ? 38 : 31, from = -1, to = -1;
  host.style.position = "relative";
  host.style.height = height * slots.length + "px";
  box.append(host);
  function update(list) {
    if (!host.isConnected) return;
    const dy = list.getBoundingClientRect().top - host.getBoundingClientRect().top;
    const size = small() ? 38 : 31;
    const { start, end } = sidebarRange(slots.length, dy, list.clientHeight, size);
    if (from === start && to === end && height === size) return;
    if (height !== size) {
      height = size;
      host.style.height = height * slots.length + "px";
      for (const [i, row] of rows) row.style.top = height * i + "px";
    }
    from = start;
    to = end;
    for (const [i, row] of rows) {
      if (i >= from && i < to || row.contains(document.activeElement) || S.drag?.type === "page" && S.drag.id === row.dataset.page || menuAnchoredIn(row)) continue;
      row.remove();
      rows.delete(i);
    }
    const previous = activeChildIndex;
    activeChildIndex = index;
    try {
      let next = host.firstElementChild;
      for (let i = from; i < to; i++) {
        while (next instanceof HTMLElement && Number(next.dataset.sideIndex) < i) next = next.nextElementSibling;
        const current = rows.get(i);
        if (current) {
          next = current.nextElementSibling;
          continue;
        }
        const { page: p, depth, parent, view } = slots[i];
        const rendered = view ? sideView(p, view, depth) : depth ? sidePage(p, key, depth, true, parent, true) : renderOne(p, true);
        const row = Array.isArray(rendered) ? rendered[0] : rendered;
        row.dataset.sideIndex = String(i);
        row.style.position = "absolute";
        row.style.top = height * i + "px";
        host.insertBefore(row, next);
        rows.set(i, row);
      }
      afterChunk?.(host);
    } finally {
      activeChildIndex = previous;
    }
  }
  sidebarFrames.push(update);
  function reveal2(list, target) {
    if (!host.isConnected) return;
    const i = typeof target === "number" ? target : target === "last" ? slots.length - 1 : slots.findIndex((slot) => slot.page.id === target.page && !slot.view);
    if (i < 0 || i >= slots.length) return;
    const top = host.getBoundingClientRect().top - list.getBoundingClientRect().top + i * height;
    list.scrollTop += sidebarShift(top, top + height, list.clientHeight);
    update(list);
    return rows.get(i);
  }
  windowRows.set(host, reveal2);
  if (tree) sidebarTargets.push((id, list) => {
    reveal2(list, { page: id });
  });
  return true;
}
function sidebarRange(total, top, visible, height) {
  const count = Math.min(total, Math.max(SIDEBAR_CHUNK, Math.ceil(visible / height) + 80));
  const start = Math.min(total - count, Math.max(0, Math.floor((top / height - 32) / 16) * 16));
  return { start, end: start + count };
}
function watchSidebar(list) {
  if (!sidebarFrames.length) return;
  const frames = sidebarFrames;
  let ticket = 0;
  function draw() {
    ticket = 0;
    for (const update of frames) update(list);
  }
  function queue() {
    if (!ticket) ticket = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(queue);
  observer.observe(list);
  list.addEventListener("scroll", queue, { passive: true });
  releaseSidebar = () => {
    observer.disconnect();
    list.removeEventListener("scroll", queue);
    cancelAnimationFrame(ticket);
  };
  draw();
}
function appendSidebarPages(box, items, key, renderOne, afterChunk, tree = false) {
  if (virtualSidebar(box, items, key, renderOne, afterChunk, tree)) return;
  if (items.length <= SIDEBAR_CHUNK) {
    for (const item2 of items) append(box, renderOne(item2));
    afterChunk?.(box);
    return;
  }
  const scope = JSON.stringify([S.store?.tab, pref.sidebarTab, key]);
  let shown = 0, observer;
  const index = activeChildIndex;
  const more = btn("more", "", () => add(SIDEBAR_CHUNK), "nav-btn dim-text side-load-more", "", 15);
  function add(count) {
    const end = Math.min(items.length, shown + count);
    const frag = document.createDocumentFragment(), previous = activeChildIndex;
    activeChildIndex = index;
    try {
      for (; shown < end; shown++) append(frag, renderOne(items[shown]));
    } finally {
      activeChildIndex = previous;
    }
    sidebarWindows.set(scope, shown);
    more.remove();
    box.append(frag);
    afterChunk?.(box);
    if (shown < items.length) {
      const left = items.length - shown;
      more.textContent = L("\u663E\u793A\u66F4\u591A\uFF08\u5269\u4F59 " + left + " \u9879\uFF09", "Show more (" + left + " left)");
      more.setAttribute("aria-label", more.textContent);
      box.append(more);
    } else if (observer) {
      observer.disconnect();
      observers.delete(observer);
    }
  }
  add(Math.max(sidebarWindows.get(scope) || 0, SIDEBAR_CHUNK));
  if (tree && shown < items.length) sidebarTargets.push((id) => {
    if (!more.isConnected) return;
    const path = new Set(ancestors(S.doc, id).map((p) => p.id));
    const at = items.findIndex((p) => path.has(p.id));
    if (at >= shown) add(at + 1 - shown);
  });
  if (shown < items.length && typeof IntersectionObserver !== "undefined") {
    queueMicrotask(() => {
      if (!more.isConnected) return;
      observer = new IntersectionObserver((entries) => {
        if (more.isConnected && entries.some((e) => e.isIntersecting)) add(SIDEBAR_CHUNK);
      }, { root: more.closest(".side-list"), rootMargin: "0px 0px 200px" });
      observers.add(observer);
      observer.observe(more);
    });
  }
}
function sidebarAnchor(list) {
  if (!list?.scrollTop || !list.getBoundingClientRect) return;
  const rect = list.getBoundingClientRect();
  let row = toggledTree && list.querySelector('[data-motion-id="' + CSS.escape(toggledTree.key) + '"]');
  if (!row && rect.width && rect.height && document.elementsFromPoint) {
    const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + Math.min(50, rect.height / 2));
    row = stack.find((item2) => item2.classList.contains("side-page") && list.contains(item2)) || null;
  }
  if (!row) return;
  const top = row.getBoundingClientRect().top;
  if (top < rect.top - 40 || top > rect.bottom) return;
  return { id: row.dataset.motionId, offset: top - rect.top };
}
function restoreSidebarScroll(list, top, anchor) {
  if (!top) return;
  list.scrollTop = top;
  if (!anchor?.id) return;
  const row = list.querySelector('[data-motion-id="' + CSS.escape(anchor.id) + '"]');
  if (!row) return;
  const target = list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
  const gap = Math.ceil(target + list.clientHeight - list.scrollHeight);
  if (gap > 0) {
    const pad = div("side-tail-space");
    pad.setAttribute("aria-hidden", "true");
    pad.style.height = gap + "px";
    list.append(pad);
    const trim = () => {
      const needed = Math.ceil(list.scrollTop + list.clientHeight - list.scrollHeight + pad.offsetHeight);
      if (needed <= 0) {
        list.removeEventListener("scroll", trim);
        pad.remove();
      } else if (needed < pad.offsetHeight) pad.style.height = needed + "px";
    };
    list.addEventListener("scroll", trim, { passive: true });
  }
  list.scrollTop = target;
}
function buildChildIndex(doc) {
  const map = /* @__PURE__ */ new Map();
  const areas = S.team?.info?.areas;
  const all = Object.values(doc.pages);
  for (let i = 0; i < all.length; i++) {
    const child = all[i];
    if (!child || child.db || child.trash || child.template || !child.parent) continue;
    if (areas && areas[child.id] && areas[child.id] !== areas[child.parent]) continue;
    let list = map.get(child.parent);
    if (!list) {
      list = [];
      map.set(child.parent, list);
    }
    list.push(child);
  }
  for (const [pid, list] of map) if (list.length > 1) map.set(pid, orderChildren(doc.pages[pid], list));
  return map;
}
function sidePage(p, section2, depth = 0, tree = section2 === "tree", parentKey = "", one = false) {
  const isOpen = pref.open.includes(p.id);
  const sub = tree ? activeChildIndex ? activeChildIndex.get(p.id) || [] : S.doc ? children(S.doc, p.id).filter((child) => !S.team || !S.team.info.areas[child.id] || S.team.info.areas[child.id] === S.team.info.areas[p.id]) : [] : [];
  const viewList = p.database ? p.blocks[0]?.views || [] : [];
  const expandable = tree && depth <= 12 && (sub.length > 0 || viewList.length > 0);
  const go = () => S.navigate(p, { fromRecents: section2 === "recent" });
  let warmTimer;
  const warm = () => {
    if (!S.team?.warmPage || S.pageId === p.id || globalThis.navigator?.connection?.saveData) return;
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => {
      if (row.isConnected && S.doc?.pages[p.id] === p) S.team?.warmPage?.(p);
    }, 90);
  };
  const arrow = expandable ? btn(null, [span("normal-icon", pageIcon(p, 18)), span("hover-arrow", icon(isOpen ? "down" : "right", 14))], () => {
    toggledTree = { id: p.id, key: section2 + ":" + p.id, opened: !isOpen };
    pref.open = isOpen ? pref.open.filter((id) => id !== p.id) : [...pref.open, p.id];
    preferences();
    renderSidebar();
  }, "side-ico", L("\u5C55\u5F00\u6216\u6536\u8D77", "Toggle")) : h("span", { class: "side-ico", "aria-hidden": "true" }, pageIcon(p, 18));
  if (expandable) arrow.setAttribute("aria-expanded", String(isOpen));
  const openBtn = btn(null, title(p), go, "page-open");
  if (S.pageId === p.id && !S.expanded) openBtn.setAttribute("aria-current", "page");
  const canAddSub = !p.locked && !p.database && canEditStructure(p) && (!S.team || S.team.canEdit(p));
  const movable = tree && movablePage(p);
  const clearDrop = () => row.classList.remove("drop-before", "drop-after", "drop-over");
  const dropSource = () => {
    if (!tree || S.drag?.type !== "page" || !S.drag.id || p.db || S.doc?.pages[p.id] !== p || p.id === S.drag.id) return null;
    return S.doc.pages[S.drag.id];
  };
  const row = h(
    "div",
    {
      class: "side-page" + (S.pageId === p.id && !S.expanded ? " active" : "") + (expandable ? " tree" : ""),
      style: { paddingLeft: "calc(var(--side-indent, 8px) + " + depth * 18 + "px)" },
      onpointerenter: warm,
      onpointerleave: () => clearTimeout(warmTimer),
      draggable: movable,
      "data-page": p.id,
      "data-parent-id": parentKey || null,
      "data-motion-id": section2 + ":" + p.id,
      oncontextmenu: (e) => {
        stop(e);
        pageMenu(p, e, true);
      },
      onclick: go,
      ondragstart: (e) => {
        if (!e.dataTransfer || !movable || !movablePage(p)) {
          e.preventDefault();
          return;
        }
        S.drag = { type: "page", id: p.id };
        e.dataTransfer.setData("text/plain", pageURL(p));
        e.dataTransfer.effectAllowed = "move";
      },
      ondragend: () => {
        S.drag = null;
        $$(".side-page.drop-before,.side-page.drop-after,.side-page.drop-over").forEach((el) => el.classList.remove("drop-before", "drop-after", "drop-over"));
      },
      ondragover: (e) => {
        const source = dropSource();
        if (!source) {
          clearDrop();
          return;
        }
        const r = pos(row), canNest = !p.database && !p.locked && canEditStructure(p) && (!S.team || S.team.canEdit(p));
        const mode = pageDropMode(r, e.clientY, canNest);
        const dest = mode === "over" ? p : p.parent ? S.doc?.pages[p.parent] || null : null;
        if (!canPlacePage(source, dest)) {
          clearDrop();
          return;
        }
        stop(e);
        if (!row.classList.contains("drop-" + mode)) {
          clearDrop();
          row.classList.add("drop-" + mode);
        }
      },
      ondragleave: (e) => {
        if (!(e.relatedTarget instanceof Node) || !row.contains(e.relatedTarget)) clearDrop();
      },
      ondrop: (e) => {
        const mode = row.classList.contains("drop-before") ? "before" : row.classList.contains("drop-after") ? "after" : row.classList.contains("drop-over") ? "over" : "";
        const source = dropSource();
        clearDrop();
        if (!source || !mode) return;
        stop(e);
        S.drag = null;
        const dest = mode === "over" ? p : p.parent ? S.doc?.pages[p.parent] || null : null;
        if (!canPlacePage(source, dest)) return;
        change(L("\u79FB\u52A8\u9875\u9762", "Move page"), () => {
          if (!S.doc) return;
          if (!movePage(S.doc, source, mode === "over" ? p.id : p.parent, mode === "over" ? null : p.id, mode === "after")) return;
          if (mode === "over" && !pref.open.includes(p.id)) pref.open.push(p.id);
          preferences();
        }, true, source);
      }
    },
    arrow,
    openBtn,
    div(
      "side-actions",
      ib("more", L("\u66F4\u591A\u64CD\u4F5C", "Actions"), (_e, b) => pageMenu(p, b, true), "tiny", 16),
      canAddSub ? ib("plus", L("\u6DFB\u52A0\u5B50\u9875\u9762", "Add subpage"), () => newNote(p), "tiny", 16) : null
    )
  );
  if (one || !expandable || !isOpen) return row;
  return [
    row,
    sub.map((child) => sidePage(child, section2, depth + 1, true, p.id)),
    viewList.map((v) => sideView(p, v, depth))
  ];
}
function sideView(p, v, depth) {
  return h("button", { class: "nav-btn", "data-parent-id": p.id, style: { paddingLeft: "calc(var(--side-indent, 8px) + " + (22 + depth * 18) + "px)" }, onclick: () => {
    pref.views[p.blocks[0].id] = v.id;
    preferences();
    S.navigate(p);
  } }, icon("bullet", 15), v.name);
}
let toggledSection = null;
function markSectionToggle(kind, key, opened) {
  toggledSection = { kind, key, opened };
}
function section(id, text, items, actions = []) {
  const shut = pref.sections[id];
  const toggleBtn = btn(null, [span("truncate", text), icon(shut ? "right" : "down", 12)], () => {
    markSectionToggle("section", id, !!shut);
    pref.sections[id] = !shut;
    preferences();
    renderSidebar();
  }, "section-text");
  toggleBtn.setAttribute("aria-expanded", String(!shut));
  return h("div", { class: "side-section", "data-section": id }, div("side-section-head", toggleBtn, grow(), actions), shut ? null : items);
}
function sidebarClosed(value, instant = false) {
  clearTimeout(S.hoverTimer);
  const closed = !!(S.team?.public || value);
  const side = $("#sidebar");
  const hadSidePop = menuAnchoredIn(side);
  const wasInSidebar = side?.contains(document.activeElement) || hadSidePop && $("#pop")?.contains(document.activeElement);
  const wasOnOpenToggle = !!(document.activeElement instanceof Element && document.activeElement.closest("#bar .side-open-toggle"));
  slideSidebar(closed, small(), instant);
  if (side) {
    side.inert = closed;
    if (closed) side.setAttribute("aria-hidden", "true");
    else side.removeAttribute("aria-hidden");
  }
  if (closed && hadSidePop) dismiss("close");
  if (!small() && !S.team?.public) {
    pref.collapsed = value;
    preferences();
  }
  renderBar();
  if (closed && (wasInSidebar || side && side.contains(document.activeElement))) {
    restoreFocus($("#bar .side-open-toggle"), { scope: "bar" }, $("#bar"));
  } else if (!closed && wasOnOpenToggle) {
    const target = $("#sidebar .side-close-toggle") || $("#sidebar .side-search") || $("#sidebar .side-page.active .page-open");
    restoreFocus(target, { scope: "sidebar" }, side);
  }
}
function sidebarStructureKey() {
  if (!S.doc) return "";
  return [
    S.rev,
    S.editSerial,
    S.team?.access || 0,
    pref.sidebarTab || "",
    pref.open.join(","),
    JSON.stringify(pref.sections || {}),
    pref.lang || "",
    S.doc.name || "",
    (S.doc.favorites || []).join(","),
    S.team?.info?.sidebar?.version || 0,
    S.team?.info?.user?.portrait || ""
  ].join("|");
}
function syncSidebarActive() {
  const root = $("#sidebar");
  if (!S.doc || !root || S.team?.public) return false;
  const key = sidebarStructureKey();
  if (!key || root.dataset.structKey !== key) return false;
  if (!root.querySelector(".side-list")) return false;
  const versions = $(".side-history", root);
  if (versions) versions.hidden = !canManagePage(page());
  const recentSec = root.querySelector('[data-section="recent"]');
  const recentList = recentSec?.querySelector(".recent-pages") || null;
  const newest = pref.recent[0];
  if (recentSec && !pref.sections[pref.sidebarTab && pref.sidebarTab !== "home" ? pref.sidebarTab + ":recent" : "recent"]) {
    if (newest && !recentList && S.doc.pages[newest] && !trashed(S.doc, S.doc.pages[newest])) return false;
    if (newest && recentList && recentList.firstElementChild?.getAttribute("data-page") !== newest) {
      const existing = recentList.querySelector('.side-page[data-page="' + CSS.escape(newest) + '"]');
      if (existing) {
        moveRecent(recentList, newest);
      } else {
        const targetPage = S.doc.pages[newest];
        if (targetPage && !targetPage.template && !trashed(S.doc, targetPage)) {
          const row = sidePage(targetPage, "recent", 0, false);
          recentList.prepend(Array.isArray(row) ? row[0] : row);
          const cap = Number(recentList.dataset.limit) || 10;
          while (recentList.children.length > cap) recentList.lastElementChild?.remove();
        }
      }
    }
  }
  const targetId = S.expanded ? null : S.pageId;
  for (const row of $$("#sidebar .side-page.active")) {
    if (row.dataset.page !== targetId) {
      row.classList.remove("active");
      row.querySelector(".page-open")?.removeAttribute("aria-current");
    }
  }
  if (targetId) {
    for (const row of $$('#sidebar .side-page[data-page="' + CSS.escape(targetId) + '"]')) {
      row.classList.add("active");
      row.querySelector(".page-open")?.setAttribute("aria-current", "page");
    }
  }
  return true;
}
function renderSidebar() {
  const root = $("#sidebar"), previous = $(".side-list", root);
  const sidebarVisible = !$("#workspace")?.classList.contains("closed") || $("#workspace")?.classList.contains("float");
  const savedFocus = sidebarVisible && root && document.activeElement && root.contains(document.activeElement) ? captureFocusHint(document.activeElement) : null;
  for (const observer of observers) observer.disconnect();
  observers.clear();
  releaseSidebar?.();
  releaseSidebar = void 0;
  sidebarFrames = [];
  sidebarTargets = [];
  if (!root) return;
  if (S.team?.public) {
    root.replaceChildren();
    delete root.dataset.structKey;
    return;
  }
  const doc = S.doc;
  if (!doc) return;
  const prevTab = previous?.dataset.tab, prevScroll = previous?.scrollTop || 0;
  const sectionEvent = toggledSection;
  toggledSection = null;
  const anchor = sectionEvent ? null : sidebarAnchor(previous);
  if (previous) tabPositions.set(prevTab || "", prevScroll);
  const prevRowCount = root.querySelectorAll(".side-page").length;
  const allowFlip = prevRowCount <= SIDEBAR_FLIP_MAX;
  const oldRows = sectionEvent || !allowFlip ? null : positions(root, ".side-page", "motionId");
  const oldSections = sectionEvent ? positions(root, "[data-section]", "section") : null;
  const oldSpaces = sectionEvent?.kind === "space" ? positions(root, ".bl-space[data-space]", "space") : null;
  const size = div("sidebar-resize");
  size.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const start = pref.sidebar;
    const show = (value) => document.documentElement.style.setProperty("--sidebar", value + "px");
    let next = start;
    dragResize(e, (dx) => {
      next = Math.round(Math.min(480, Math.max(204, start + dx)));
      show(next);
    }, () => {
      if (pref.sidebar !== start) return show(pref.sidebar);
      if (next !== start) {
        pref.sidebar = next;
        preferences();
      }
    }, () => show(pref.sidebar));
  };
  const favorites = doc.favorites.map((id) => doc.pages[id]).filter((p) => !trashed(doc, p));
  const recentPages = recent();
  const areas = S.team?.info.areas;
  activeChildIndex = buildChildIndex(doc);
  const tree = areas ? Object.values(doc.pages).filter((p) => !p.db && !p.template && !p.trash && (!p.parent || areas[p.id] && areas[p.parent] && areas[p.id] !== areas[p.parent] && !trashed(doc, p))) : children(doc, null);
  const custom = S.team?.sidebar({ recent: recentPages, favorites, tree, sidePage, trashView: () => trashView() });
  function renderChunkedTree(items) {
    const box = div("side-tree-rows");
    appendSidebarPages(box, items, "tree", (p, one) => sidePage(p, "tree", 0, true, "", one), void 0, true);
    return box;
  }
  const collections = () => collectionSection({
    open: (r) => search("", { library: true, title: r.name, collection: r }),
    pick: (accept) => search("", { title: L("\u9009\u62E9\u4E0A\u7EA7\u9875\u9762", "Choose a parent page"), pick: accept, stack: true }),
    section,
    redraw: renderSidebar
  });
  const list = custom?.list || div(
    "side-list",
    btn("edit", L("\u65B0\u5EFA\u9875\u9762", "New page"), () => newNote(), "nav-btn", "", 19),
    btn("table", L("\u65B0\u5EFA\u6570\u636E\u5E93", "New database"), () => newNote(null, true), "nav-btn", "", 19),
    btn("library", L("\u9875\u9762\u5E93", "Library"), () => search("", { library: true }), "nav-btn", "", 19),
    !S.team?.public ? collections() : null,
    section("recent", L("\u6700\u8FD1\u8BBF\u95EE", "Recents"), [h("div", { class: "recent-pages", "data-limit": "9" }, recentPages.slice(0, 9).map((p) => sidePage(p, "recent"))), btn("more", L("\u67E5\u770B\u5168\u90E8", "View all"), () => search(), "nav-btn dim-text")]),
    section("favorite", L("\u6536\u85CF", "Favorites"), favorites.length ? favorites.map((p) => sidePage(p, "favorite")) : div("side-empty", L("\u70B9\u51FB\u9875\u9762\u53F3\u4E0A\u89D2\u7684\u661F\u6807\u6536\u85CF", "Star a page to add it here"))),
    section("private", L("\u6211\u7684\u9875\u9762", "Private"), renderChunkedTree(tree), [ib("plus", L("\u65B0\u5EFA\u9875\u9762", "New page"), () => newNote(), "tiny")]),
    div("spacer"),
    btn("trash", L("\u56DE\u6536\u7AD9", "Trash"), () => trashView(), "nav-btn")
  );
  activeChildIndex = null;
  if (custom && !S.team?.public && list.dataset.collections === "true")
    list.insertBefore(collections(), list.querySelector(":scope > .side-section,:scope > .bl-side-utility"));
  const versions = ib("history", L("\u7248\u672C\u8BB0\u5F55", "Version history"), showHistory, "side-history", 19);
  versions.hidden = !canManagePage(page());
  root.replaceChildren(...[
    div("side-top", ib("panel", tip(L("\u6536\u8D77\u4FA7\u8FB9\u680F", "Close sidebar"), "\u2318 \\"), () => sidebarClosed(true), "side-close-toggle", 19), S.team?.workspaceButton ? S.team.workspaceButton() : S.team?.profileButton(), grow(), custom?.inbox, versions, !S.team || S.team.info?.canCreate ? ib("edit", L("\u65B0\u5EFA\u9875\u9762", "New page"), () => newNote(), "", 19) : null),
    btn(null, [L("\u641C\u7D22", "Search"), grow(), h("kbd", "", "\u2318K")], () => search(), "side-search"),
    custom?.tabs || div(
      "side-mode",
      btn("home", L("\u4E3B\u9875", "Home"), () => {
        const current = S.doc;
        if (!current) return;
        const home = current.home && current.pages[current.home];
        S.navigate(home && !trashed(current, home) ? home : pages(current, false)[0]);
      }, "btn", "", 19),
      ib("library", L("\u9875\u9762\u5E93", "Library"), () => search("", { library: true })),
      ib("star", L("\u6536\u85CF", "Favorites"), () => search("", { kind: "fav" }))
    ),
    list,
    custom?.footer,
    div(
      "side-bottom",
      S.team && !S.team.public ? S.team.profileButton() : btn(null, [S.team?.workspaceLogo?.() || h("img", { class: "workspace-logo", src: $('link[rel="icon"][type="image/svg+xml"]')?.href || "/boundless.svg?v=2", alt: "", width: 20, height: 20 }), span("truncate", activeWorkspaceName()), icon("down", 13)], (_e, b) => workspaceMenu(b), "btn"),
      ib("help", L("\u5E2E\u52A9\u548C\u5FEB\u6377\u952E", "Help & shortcuts"), shortcutHelp),
      ib("grid", L("\u5DE5\u4F5C\u533A\u5DE5\u5177", "Workspace tools"), (_e, b) => sidebarMore(b))
    ),
    size
  ].filter(Boolean));
  root.dataset.structKey = sidebarStructureKey();
  const offset = tabPositions.get(list.dataset.tab || "") || 0;
  if (previous && offset) list.scrollTop = offset;
  watchSidebar(list);
  if (previous) restoreSidebarScroll(list, offset, prevTab === list.dataset.tab ? anchor : null);
  if (previous && prevTab && list.dataset.tab && prevTab !== list.dataset.tab) {
    const tabs = [...root.querySelectorAll(".bl-nav-tab")];
    const activeTab = root.querySelector(".bl-nav-tab.active");
    const prevIdx = Number(previous.dataset.tabIdx ?? -1);
    const nextIdx = activeTab ? tabs.indexOf(activeTab) : -1;
    if (nextIdx >= 0) list.dataset.tabIdx = String(nextIdx);
    const dir = prevIdx >= 0 && nextIdx >= 0 && nextIdx !== prevIdx ? nextIdx > prevIdx ? 1 : -1 : 1;
    if (activeTab) {
      activeTab.style.transformOrigin = dir > 0 ? "left center" : "right center";
      animateUI(activeTab, [{ opacity: 0.72, transform: "scaleX(.84)" }, { opacity: 1, transform: "scaleX(1)" }], 185);
    }
    animateUI(list, [{ opacity: 0.62, translate: dir * 8 + "px 0" }, { opacity: 1, translate: "0 0" }], 185);
  } else if (list.dataset.tab) {
    const tabs = [...root.querySelectorAll(".bl-nav-tab")];
    const activeTab = root.querySelector(".bl-nav-tab.active");
    const idx = activeTab ? tabs.indexOf(activeTab) : -1;
    if (idx >= 0) list.dataset.tabIdx = String(idx);
  }
  if (sectionEvent) {
    reorder(oldSections, root, "[data-section]", "section", 215);
    if (oldSpaces) reorder(oldSpaces, root, ".bl-space[data-space]", "space", 215);
    const sel = sectionEvent.kind === "space" ? '.bl-space[data-space="' + CSS.escape(sectionEvent.key) + '"]' : '[data-section="' + CSS.escape(sectionEvent.key) + '"]';
    const box = root.querySelector(sel);
    const chevron = box?.querySelector(sectionEvent.kind === "space" ? ":scope > .bl-row > .nav-btn > svg:first-child" : ":scope > .side-section-head .section-text svg");
    if (chevron) animateUI(chevron, [{ rotate: sectionEvent.opened ? "-90deg" : "90deg" }, { rotate: "0deg" }], 170);
    if (sectionEvent.opened && box) {
      const revealTargets = sectionEvent.kind === "space" ? [...box.children].slice(1, 9) : [...box.querySelectorAll(":scope > .bl-section-rows, :scope > .recent-pages, :scope > .side-empty, :scope > .nav-btn")];
      revealTargets.forEach((node, idx) => animateUI(node, [
        { opacity: 0, translate: "0 -6px" },
        { opacity: 0, offset: 0.24, translate: "0 -4px" },
        { opacity: 1, translate: "0 0" }
      ], 205 + Math.min(idx, 4) * 14));
    }
  } else if (oldRows && root.querySelectorAll(".side-page").length <= SIDEBAR_FLIP_MAX) {
    reorder(oldRows, root, ".side-page", "motionId", 245);
  }
  const treeEvent = toggledTree;
  toggledTree = null;
  if (treeEvent) {
    const parentRow = root.querySelector('.side-page[data-motion-id="' + CSS.escape(treeEvent.key) + '"]');
    const arrowSvg = parentRow?.querySelector(".hover-arrow svg");
    if (arrowSvg) animateUI(arrowSvg, [{ rotate: treeEvent.opened ? "-90deg" : "90deg" }, { rotate: "0deg" }], 170);
    if (treeEvent.opened) {
      const kids = [...root.querySelectorAll('[data-parent-id="' + CSS.escape(treeEvent.id) + '"]')].slice(0, 8);
      kids.forEach((child, idx) => animateUI(child, [{ opacity: 0.25, translate: "0 -5px" }, { opacity: 1, translate: "0 0" }], 165 + idx * 16));
    }
  }
  rebindMenuIn(root);
  if (savedFocus) restoreFocus(null, savedFocus, root);
}
function topActions(p) {
  if (!p) return [];
  if (S.team) return S.team.bar(p, (t) => pageMenu(p, t), () => favorite(p));
  return [
    p.locked ? ib("lock", L("\u89E3\u9501\u9875\u9762", "Unlock page"), () => change(title(p), () => p.locked = false, true, p)) : null,
    ib("comment", L("\u8BC4\u8BBA", "Comments"), () => S.comments?.(p), "desktop"),
    ib("link", L("\u590D\u5236\u94FE\u63A5", "Copy link"), (_e, t) => {
      copyText(pageURL(p));
      flashCopied(t);
    }),
    ib("star", fav(p) ? L("\u53D6\u6D88\u6536\u85CF", "Unfavorite") : L("\u6536\u85CF", "Favorite"), () => favorite(p), "favorite-action" + (fav(p) ? " fav" : ""), 19),
    ib("more", L("\u66F4\u591A\u64CD\u4F5C", "Actions"), (_e, b) => pageMenu(p, b), "", 19)
  ];
}
function syncWindowTitle(p = page(), chat = !!S.team?.ai.inChatPage()) {
  const next = windowTitle(chat ? L("\u661F\u5FF5\u7B14\u8BB0 AI", "AstraNoema AI") : title(p), activeWorkspaceName());
  if (document.title !== next) document.title = next;
}
function renderBar() {
  const p = page();
  const trail = ancestors(S.doc, p?.id);
  const crumbs = div("breadcrumb");
  trail.forEach((x, i) => {
    if (i > 0 && i < trail.length - 2) return;
    if (i) crumbs.append(span("sep", "/"));
    if (i === trail.length - 2 && i > 1) crumbs.append(ib("more", L("\u4E0A\u7EA7\u9875\u9762", "Ancestors"), (_e, b) => pop(b, trail.slice(1, -2).map((a) => item(pageIcon(a), title(a), () => S.navigate(a)))))), crumbs.append(span("sep", "/"));
    crumbs.append(btn(pageIcon(x, 16), title(x), () => {
      if (i === trail.length - 1 && !x.locked && !S.expanded && (!S.team || S.team.canEdit(x))) rename(x);
      else S.navigate(x);
    }, "btn crumb"));
  });
  const db = S.expanded?.db && S.doc?.dbs[S.expanded.db];
  if (db) crumbs.append(span("sep", "/"), btn("table", db.title || L("\u6570\u636E\u5E93", "Database"), () => S.navigate(p), "btn crumb"));
  const toggle2 = ib("panel", tip(L("\u6253\u5F00\u4FA7\u8FB9\u680F", "Open sidebar"), "\u2318 \\"), () => sidebarClosed(false), "side-open-toggle", 19);
  toggle2.onpointerenter = () => {
    if (!small() && $("#workspace")?.classList.contains("closed")) S.hoverTimer = setTimeout(() => {
      const ws2 = $("#workspace");
      if (toggle2.isConnected && ws2 && !ws2.classList.contains("side-moving")) {
        ws2.classList.add("float");
        const side = $("#sidebar");
        if (side) {
          side.inert = false;
          side.removeAttribute("aria-hidden");
        }
      }
    }, 270);
  };
  toggle2.onpointerleave = () => clearTimeout(S.hoverTimer);
  const indicator = div("save-indicator");
  const parent = S.expanded ? p : S.team?.public ? trail.at(-2) : void 0;
  const back = history.state?.boundlessBack ? ib("left", L("\u8FD4\u56DE", "Back"), () => history.back(), "mobile-back") : parent && hasPageAccess(parent) && !trashed(S.doc, parent) ? ib("left", S.expanded ? L("\u8FD4\u56DE\u9875\u9762", "Back to page") : L("\u8FD4\u56DE\u4E0A\u7EA7\u9875\u9762", "Back to parent"), () => {
    if (page() !== p || !hasPageAccess(parent) || trashed(S.doc, parent)) return;
    if (parent === p ? S.expanded : S.team?.public) S.navigate(parent, { replace: true });
  }, "mobile-back") : null;
  const bar = $("#bar");
  const hadBarFocus = !!(bar && document.activeElement && bar.contains(document.activeElement));
  const wasOpenToggle = !!(document.activeElement instanceof Element && document.activeElement.closest(".side-open-toggle"));
  const barHint = hadBarFocus && !wasOpenToggle ? captureFocusHint(document.activeElement) : null;
  const ws = $("#workspace");
  bar?.replaceChildren(...[back, !S.team?.public && ws?.classList.contains("closed") ? toggle2 : null, crumbs, S.team?.barScope?.(p), grow(), indicator, ...topActions(p)].filter(Boolean));
  updateStatus();
  S.team?.paint();
  syncWindowTitle(p);
  if (bar) rebindMenuIn(bar);
  if (barHint && bar) restoreFocus(null, barHint, bar);
}
function saveWarning() {
  return S.disconnected || ["offline", "conflict"].includes(S.status);
}
function rejectedPage() {
  const p = editing();
  return p && S.status === "saved" && S.team?.hasRejectedEdit?.(p.id) ? p : void 0;
}
function openStatus(_e, b) {
  const rejected = rejectedPage();
  if (rejected) {
    if (S.team?.recoverRejectedEdit?.(rejected.id)) return;
    pop(b, [note(L("\u7F16\u8F91\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u5F53\u524D\u663E\u793A\u670D\u52A1\u5668\u4E0A\u7684\u7248\u672C\u3002", "Edit access changed. The server version is shown."))], { align: "right" });
    return;
  }
  const warn = saveWarning();
  pop(b, [
    label(statusText()),
    S.error ? note(S.error) : null,
    S.disconnected && S.store?.config.authenticated ? note(L("\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u91CD\u65B0\u767B\u5F55\u3002", "Check the connection or sign in again.")) : S.disconnected ? note(L("\u8BF7\u68C0\u67E5 SSH \u8FDE\u63A5\u3002\u8FDE\u63A5\u6062\u590D\u540E\u4F1A\u81EA\u52A8\u91CD\u8BD5\u52A0\u8F7D\u9644\u4EF6\u3002", "Check the SSH tunnel. Attachments retry on reconnect.")) : note(S.store?.private ? L("\u4EC5\u6B64\u79C1\u6709\u5165\u53E3\u8BBF\u95EE\u670D\u52A1\u5668\u6570\u636E\u3002", "Your workspace is saved through SSH.") : L("\u4EC5\u4FDD\u5B58\u5728\u5F53\u524D\u6D4F\u89C8\u5668\u3002\u8BF7\u5B9A\u671F\u5BFC\u51FA\u5907\u4EFD\u3002", "Stored in this browser. Back up regularly.")),
    line(),
    warn ? item("refresh", L("\u7ACB\u5373\u91CD\u8BD5", "Retry now"), () => {
      checkConnection();
      flush();
    }) : null,
    item("download", L("\u5BFC\u51FA\u5907\u4EFD", "Back up"), () => exportAll().catch(fail)),
    canManagePage(editing()) ? item("history", L("\u5386\u53F2\u7248\u672C", "Version history"), showHistory) : null
  ], { align: "right" });
}
function updateStatus() {
  const root = $(".save-indicator");
  if (!root || !S.doc) return;
  const p = page(), rejected = rejectedPage(), warn = !!rejected || saveWarning();
  const name = rejected ? L("\u6B64\u9875\u7684\u4FEE\u6539\u672A\u4FDD\u5B58", "Changes to this page were not saved") : !warn && S.status === "saved" && p?.updated ? L("\u4E0A\u6B21\u7F16\u8F91 ", "Last edited ") + editedTime(p.updated) : statusText();
  const hint = rejected ? name : [statusText(), prettyTime(p?.updated, true)].filter(Boolean).join("\n");
  const status = root.querySelector("button.edit-state");
  if (!status) {
    root.append(btn(null, name, openStatus, "btn edit-state" + (warn ? " warn" : ""), hint));
    return;
  }
  const text = status.querySelector(".truncate")?.firstChild;
  if (text && text.nodeValue !== name) text.nodeValue = name;
  if (status.getAttribute("aria-label") !== name) status.setAttribute("aria-label", name);
  if (status.dataset.tip !== hint) status.dataset.tip = hint;
  if (status.classList.contains("warn") !== warn) {
    status.classList.toggle("warn", warn);
    reveal(status, 0, -3, 155);
  }
}
function closeDrawerForModal() {
  if (small() && $("#workspace:not(.closed)")) sidebarClosed(true, true);
}
function setupNav() {
  document.addEventListener("ink:modal-open", closeDrawerForModal);
  window.addEventListener("bl:end", () => document.removeEventListener("ink:modal-open", closeDrawerForModal), { once: true });
  Object.assign(S, {
    search,
    newPage: newNote,
    trash,
    duplicate,
    pageMenu,
    rename,
    favorite,
    shortcuts: shortcutHelp,
    workspaceMenu,
    pickPage: (headline, pick, allow, root = false) => search("", { title: headline, pick, allow, root })
  });
  const initClosed = !!S.team?.public || pref.collapsed || small();
  $("#workspace")?.classList.toggle("closed", initClosed);
  const side = $("#sidebar");
  if (side) {
    side.inert = initClosed;
    if (initClosed) side.setAttribute("aria-hidden", "true");
    else side.removeAttribute("aria-hidden");
    side.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || isComposingInput(e.target ?? void 0) || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target || target.matches("input,textarea,[contenteditable=true],[contenteditable=plaintext-only]")) return;
      const row = target.closest(".side-page,button.nav-btn[data-parent-id]");
      if (!row || target.closest(".side-actions")) return;
      const key = e.key;
      if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) return;
      const list = row.closest(".side-list");
      if (!list) return;
      const focusTarget = (el) => el.matches(".side-page") ? el.querySelector(".page-open") : el;
      const rows = $$(".side-page,button.nav-btn[data-parent-id]", list).filter((el) => isFocusableVisible(focusTarget(el)));
      const idx = rows.indexOf(row);
      if (idx < 0) return;
      const locate = (el, at) => {
        const host = el.closest(".side-window");
        return host ? windowRows.get(host)?.(list, at) : void 0;
      };
      const slot = Number(row.dataset.sideIndex);
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
        stop(e);
        const nextIdx = key === "Home" ? 0 : key === "End" ? rows.length - 1 : key === "ArrowDown" ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1);
        const next = rows[nextIdx];
        const mounted = key === "Home" || key === "End" ? locate(next, key === "Home" ? 0 : "last") : locate(row, slot + (key === "ArrowDown" ? 1 : -1));
        const dest = focusTarget(mounted || next);
        dest?.focus({ preventScroll: true });
        dest?.scrollIntoView({ block: "nearest" });
        return;
      }
      const toggleBtn = row.matches(".side-page") ? row.querySelector("button.side-ico") : null;
      const expanded = toggleBtn?.getAttribute("aria-expanded") === "true";
      const scope = row.closest("[data-section]") || list;
      if (key === "ArrowRight" && toggleBtn) {
        stop(e);
        if (!expanded) {
          toggleBtn.click();
        } else {
          const pid = row.dataset.page;
          const child = pid ? locate(row, slot + 1) || $$('[data-parent-id="' + CSS.escape(pid) + '"]', scope).find((el) => isFocusableVisible(focusTarget(el))) : null;
          const dest = child ? focusTarget(child) : null;
          dest?.focus({ preventScroll: true });
          dest?.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (key === "ArrowLeft") {
        if (toggleBtn && expanded) {
          stop(e);
          toggleBtn.click();
          return;
        }
        const parentId = row.dataset.parentId;
        if (parentId) {
          const parentRow = locate(row, { page: parentId }) || scope.querySelector('.side-page[data-page="' + CSS.escape(parentId) + '"]');
          const dest = parentRow ? focusTarget(parentRow) : null;
          if (dest && isFocusableVisible(dest)) {
            stop(e);
            dest.focus({ preventScroll: true });
            dest.scrollIntoView({ block: "nearest" });
          }
        }
      }
    });
  }
  setupSideMotion(() => sidebarClosed(true));
  const shade = $("#shade");
  if (shade) shade.onclick = () => sidebarClosed(true);
  if (side) side.onpointerleave = () => {
    const ws = $("#workspace");
    if (!ws?.classList.contains("float")) return;
    ws.classList.remove("float");
    if (ws.classList.contains("closed")) {
      const s = $("#sidebar");
      const hadFocus = !!(s && document.activeElement && s.contains(document.activeElement));
      if (s) {
        s.inert = true;
        s.setAttribute("aria-hidden", "true");
      }
      if (hadFocus) restoreFocus($("#bar .side-open-toggle"), { scope: "bar" }, $("#bar"));
    }
  };
  document.addEventListener("ink:status", updateStatus);
  matchMedia("(max-width:760px)").addEventListener("change", () => sidebarClosed(small() || pref.collapsed, true));
}
export {appendSidebarPages, canPlacePage, hasPageAccess, markSectionToggle, pageDropMode, recordVisit, renderBar, renderSidebar, revealSidebarPage, search, searchBatch, searchTerm, setupNav, sidebarClosed, sidebarRange, sidebarShift, sidebarStructureKey, syncSidebarActive, syncWindowTitle, topActions, trash}
