// Auto-generated from web/state.ts by ops/web-build.ts. Do not edit directly.
import {LocalChanges, editHint, snapshotFor, replayDelta, confirmDelta} from './local-edits.js'
import {workspaceName, clone, same, validateDoc, trashed, pages, invalidateDB} from './model.js'
import {NotebookStore, mergeChanges, validateLocalDoc} from './storage.js'
import {exampleWorkspace} from './seed.js'
import {applyUploads, findUploads} from './uploads.js'
import {L, toast, modal, closeModal, isModal, hasPop, dismiss, btn, div, label, item, fail, modalHead, download, prettyTime, $, h} from './ui.js'
const workspace = {
  doc: null,
  store: null,
  editSerial: 0,
  rev: 0,
  base: null,
  pageId: null,
  peekId: null,
  peekMode: "side",
  peekFrom: null,
  expanded: null,
  render: () => {
  },
  navigate: () => {
  },
  openRow: () => {
  },
  newPage: () => void 0,
  search: () => {
  },
  emoji: () => {
  },
  media: () => {
  },
  export: () => {
  },
  status: "opening",
  query: {},
  rows: /* @__PURE__ */ new Map(),
  cell: null,
  drag: null,
  month: {},
  limits: {},
  showFilters: /* @__PURE__ */ new Map(),
  collapsed: /* @__PURE__ */ new Set(),
  pageLocked: false
};
const S = workspace;
function attachTeam(team) {
  workspace.team = team;
}
const syncOwner = {
  useStore(store) {
    workspace.store = store;
  },
  install(doc) {
    workspace.doc = doc;
  },
  setBase(doc) {
    workspace.base = doc;
  },
  acknowledge(revision) {
    workspace.rev = revision;
  },
  noteEdit() {
    workspace.editSerial++;
  },
  setStatus(value) {
    workspace.status = value;
  },
  setOffline(value) {
    workspace.disconnected = value;
  }
};
let viewGeneration = 0;
function setPeek(id, from = null) {
  const origin = id ? from : null;
  if (workspace.peekId === id && workspace.peekFrom === origin) return;
  viewGeneration++;
  workspace.peekId = id;
  workspace.peekFrom = origin;
  S.cell = null;
}
function resetPageView(closePeek = true) {
  viewGeneration++;
  if (closePeek) setPeek(null);
  S.expanded = null;
  S.cell = null;
  S.drag = null;
  S.rows.clear();
}
function activatePage(id, closePeek = true) {
  resetPageView(closePeek);
  workspace.pageId = id;
}
function page() {
  return S.pageId ? S.doc?.pages[S.pageId] : void 0;
}
function editing() {
  return S.peekId && S.doc?.pages[S.peekId] || page();
}
const activeWorkspaceName = (doc = S.doc) => workspaceName(doc, !S.team?.info?.workspace?.id);
const title = (p) => p?.title || L("\u672A\u547D\u540D", "Untitled");
const locked = (p) => !!p?.locked;
const canManagePage = (p) => !S.team || !!p && !S.team.ended && !S.team.public && S.team.role(p) === 5;
const canEditStructure = (p) => !S.team || !!p && !S.team.ended && !S.team.public && S.team.role(p) >= 4;
function copyAccess() {
  const team = S.team;
  if (!team?.info) return;
  const { readOnly, people, public: shared } = team.info;
  return { readOnly, people, public: shared, canMirror(page2, db, c) {
    const source = S.doc?.pages[db.page];
    return !!source && team.role(source) >= 3 && (team.info.dbRoles[db.id] ?? 0) >= 3 && !(source.locked && (team.role(source) >= 4 || team.info.pageLocks?.[source.id])) && team.canEdit(page2) && !team.columnLocked({ db }, c);
  }, requireBody(id) {
    if (!team.bodyPending?.(id)) return;
    void team.waitForPages?.([id]);
    throw Error(L("\u6B63\u5728\u52A0\u8F7D\u5B50\u9875\u9762\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "Loading a subpage. Try again shortly."));
  } };
}
function sessionOwner() {
  const { store, team } = S;
  const user = team?.info?.user?.id, space = team?.info?.workspace?.id;
  return () => store === S.store && team === S.team && !team?.ended && user === team?.info?.user?.id && space === team?.info?.workspace?.id;
}
function viewOwner() {
  const { pageId, peekId } = S;
  const current = sessionOwner(), generation = viewGeneration;
  return () => current() && generation === viewGeneration && S.pageId === pageId && S.peekId === peekId;
}
function editablePageTarget(p) {
  const ownsView = viewOwner(), id = p.id;
  return () => {
    const { doc, team } = S;
    const live = doc?.pages[id];
    if (!ownsView() || !live || live.locked || live.database || trashed(doc, live) || team && !team.canEdit(live)) return;
    return live;
  };
}
function afterPageSave(id, applied, show) {
  const ownsView = viewOwner();
  const saved = () => {
    if (!ownsView()) return;
    const page2 = S.doc?.pages[id], base = S.base?.pages[id];
    if (page2 && applied(page2) && (!S.team || base && applied(base))) show(page2);
  };
  if (S.team) void S.team.flush().then(saved).catch(fail);
  else saved();
}
function hasPageAccess(p) {
  if (!S.team) return true;
  if (S.team.ended || !S.doc || !Object.hasOwn(S.doc.pages, p.id)) return false;
  if (S.team.info.roles[p.id] != null) return S.team.role(p) > 0;
  if (!S.base?.pages || Object.hasOwn(S.base.pages, p.id)) return false;
  return S.team.public ? !!(p.db && S.team.info.dbRoles[p.db] >= 3) : S.team.role(p) > 0;
}
function canArrangeDatabase(id, source) {
  const { doc, team, base } = S;
  if (!id || !doc || !Object.hasOwn(doc.dbs, id)) return false;
  if (!team) return true;
  const db = doc.dbs[id];
  if (team.ended || team.public || team.info.schemaLocked?.[id] || db.locked || db.trash || doc.pages[db.page]?.locked) return false;
  const role = team.info.dbRoles?.[id];
  if (role !== void 0) return role >= 4;
  return !!(base && !Object.hasOwn(base.dbs, id) && source && doc.pages[db.page] === source && !source.locked && team.canEdit(source) && canEditStructure(source) && source.blocks.some((b) => b.type === "database" && b.db === id && !b.linked));
}
function canDescribeDatabase(page2, db) {
  const { doc, team, base } = S;
  if (!doc || doc.pages[page2.id] !== page2 || doc.dbs[db.id] !== db || page2.locked || db.locked || doc.pages[db.page]?.locked) return false;
  if (!team) return true;
  if (!canEditStructure(page2) || team.info.schemaLocked[db.id]) return false;
  const role = team.info.dbRoles[db.id];
  return role === void 0 ? !base?.dbs[db.id] : role >= 4;
}
function locationFor(p, params = {}) {
  return "#/" + p.id + (Object.keys(params).length ? "?" + new URLSearchParams(params) : "");
}
function pageURL(p, params = {}) {
  return (location.protocol === "file:" ? "" : location.origin + location.pathname) + locationFor(p, params);
}
const undoStack = [], redoStack = [];
const finishedUploads = /* @__PURE__ */ new Map();
let groupKey = "", groupTime = 0;
let serial = 0, storedSerial = 0, saving = null;
let saveTimer, backupTimer;
let checking = 0, checkSeq = 0, paused = false, reason = "", retryDelay = 1600;
let journal = new LocalChanges();
let baseShallow = false;
let lifetime = new AbortController();
function localOwner(store) {
  const { signal } = lifetime;
  return () => !signal.aborted && S.store === store && !S.team;
}
function currentView() {
  const { store, team, doc, pageId, peekId, rev, editSerial } = S;
  const { signal } = lifetime;
  const generation = viewGeneration, access = team?.access;
  return () => !signal.aborted && !team?.ended && team === S.team && team?.access === access && S.store === store && generation === viewGeneration && S.doc === doc && S.pageId === pageId && S.peekId === peekId && S.rev === rev && S.editSerial === editSerial;
}
function setBaseDoc(doc, detached = false) {
  baseShallow = !detached && Object.keys(doc.pages).length > 400;
  workspace.base = detached ? doc : baseShallow ? { ...doc, favorites: [...doc.favorites], pages: { ...doc.pages }, dbs: { ...doc.dbs } } : clone(doc);
}
function materializeBase() {
  if (baseShallow && S.base) {
    workspace.base = clone(S.base);
    baseShallow = false;
  }
}
const changed = () => serial !== storedSerial;
const setStatus = (status, error = "") => {
  workspace.status = status;
  workspace.error = error;
  document.dispatchEvent(new CustomEvent("ink:status"));
};
function connectionStatus(connected) {
  if (!S.store?.private || Boolean(S.disconnected) === !connected) return;
  workspace.disconnected = !connected;
  document.dispatchEvent(new CustomEvent("ink:status"));
  if (connected) document.dispatchEvent(new CustomEvent("ink:reconnected"));
}
let probe;
function checkConnection() {
  if (S.team) return S.team.connected();
  const { store } = S;
  if (!store?.private) return Promise.resolve(true);
  if (probe?.store === store) return probe.promise;
  const { signal } = lifetime;
  const owner = localOwner(store);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 8e3);
  const promise = store.revision(controller.signal).then((rev) => {
    if (!owner()) return false;
    if (!Number.isSafeInteger(rev) || rev < 0) throw Error("Invalid revision");
    connectionStatus(true);
    return true;
  }).catch(() => {
    if (owner()) connectionStatus(false);
    return false;
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    if (probe?.promise === promise) probe = void 0;
  });
  probe = { store, promise };
  return promise;
}
function statusText() {
  if (S.disconnected && S.status === "saved") return L("\u79C1\u6709\u8FDE\u63A5\u5DF2\u65AD\u5F00", "Private connection lost");
  const labels = {
    opening: L("\u6253\u5F00\u4E2D\u2026", "Opening\u2026"),
    saving: L("\u6B63\u5728\u4FDD\u5B58\u2026", "Saving\u2026"),
    saved: S.store?.private ? L("\u5DF2\u4FDD\u5B58\u5230\u670D\u52A1\u5668", "Saved to server") : L("\u5DF2\u4FDD\u5B58\u5230\u6B64\u6D4F\u89C8\u5668", "Saved in this browser"),
    offline: L("\u5C1A\u672A\u540C\u6B65\uFF0C\u6B63\u5728\u91CD\u8BD5", "Waiting to sync, retrying"),
    conflict: L("\u9700\u8981\u5408\u5E76\u66F4\u6539", "Resolve changes")
  };
  return labels[S.disconnected && S.status === "saving" ? "offline" : S.status] || "";
}
function historySelection(marks, redo) {
  if (marks) return redo ? { from: marks.before, to: marks.after } : { from: marks.after, to: marks.before };
}
function continuedInput(last, marks, inTime) {
  if (last?.session && last.session === marks?.session) return true;
  if (!inTime) return false;
  if (!last || !marks) return true;
  const a = last.after, b = marks.before;
  return a.page === b.page && a.bid === b.bid && a.peek === b.peek && a.anchor === b.anchor && a.focus === b.focus;
}
function schedule(label2) {
  workspace.editSerial = ++serial;
  reason = label2 || title(editing());
  if (paused) return;
  setStatus("saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 440);
  clearTimeout(backupTimer);
  if (S.doc && Object.keys(S.doc.pages).length <= 1e3) backupTimer = setTimeout(keepDraft, 100);
}
function keepDraft() {
  const { store, doc } = S;
  if (!changed() || !doc || !store || S.team || lifetime.signal.aborted || Object.keys(doc.pages).length > 1e3) return;
  store.draft({ base: S.rev, doc, label: reason }).catch(() => {
  });
}
function change(label2, fn, refresh = true, p = editing(), group = "", scope = "workspace", marks) {
  return applyChange(label2, fn, refresh, p, group, scope, marks);
}
function changeSinglePage(p, fn, marks) {
  return applyChange(title(p), fn, false, p, "", "single-page", marks);
}
function applyChange(label2, fn, refresh, p, group, scope, marks, rollback, typed) {
  const { doc, team } = S;
  if (!doc || team?.ended || p && doc.pages[p.id] !== p) return;
  const single = scope === "single-page" && p && !p.database;
  if (scope === "single-page") scope = "page";
  const dbId = p?.db;
  if (dbId && p && (!refresh || typeof refresh !== "object" || refresh.kind !== "cell")) {
    const apply = fn, priorTitle = p.title;
    fn = () => {
      apply();
      if (p.title !== priorTitle) invalidateDB(doc.dbs[dbId], doc);
    };
  }
  if (team) return team.change(label2 || title(p), fn, refresh, p, group, scope, marks, typed);
  if (paused || lifetime.signal.aborted) return;
  const hint = single ? { pages: [p] } : editHint(refresh, p);
  const now = Date.now(), prior = undoStack.at(-1);
  const continuing = !!(prior && group && group === groupKey && continuedInput(prior.marks, marks, now - groupTime <= 1e3));
  const undoHint = single ? hint : continuing && p && !p.database && scope === "page" ? { pages: [p] } : hint && Object.keys(doc.pages).length > 400 ? hint : null;
  const before = continuing && rollback ? rollback : snapshotFor(doc, undoHint, { page: S.pageId, peek: S.peekId, marks });
  if (!hint) materializeBase();
  const commitTrack = journal.stage(doc, S.base, hint);
  try {
    fn();
  } catch (err) {
    if (typeof before === "function") before();
    else if (before.delta) replayDelta(doc, before.delta);
    else workspace.doc = JSON.parse(before.snapshot);
    S.render();
    fail(err);
    console.error(err);
    return;
  }
  if (single && typeof before !== "function" && before.delta && same(before.delta.pages[p.id], doc.pages[p.id])) return;
  commitTrack();
  if (continuing && prior) {
    if (prior.marks && marks) prior.marks = { ...marks, before: prior.marks.before };
  } else if (typeof before !== "function") {
    undoStack.push(single ? { ...before, singlePage: true } : before);
    const limit = before.delta ? 60 : Math.max(3, Math.min(80, Math.floor(36e6 / before.snapshot.length)));
    if (undoStack.length > limit) undoStack.splice(0, undoStack.length - limit);
  }
  groupKey = group;
  groupTime = now;
  redoStack.length = 0;
  if (p && S.doc?.pages[p.id] === p) p.updated = now;
  schedule(label2);
  if (refresh) S.render(refresh);
}
function typing(p, key, edit, scope = "page", marks) {
  if (typeof edit === "function") return change(title(p), edit, false, p, key, scope, marks);
  if ("block" in edit) {
    const { block, html } = edit, previous2 = block.html;
    return applyChange(title(p), () => {
      block.html = html;
    }, false, p, key, scope, marks, () => {
      if (previous2 === void 0) delete block.html;
      else block.html = previous2;
    }, edit);
  }
  const previous = p.title;
  applyChange(title(p), () => {
    p.title = edit.title;
  }, false, p, key, scope, marks, () => {
    p.title = previous;
  }, edit);
}
function finishUpload(id, result) {
  if (!S.doc || S.team?.ended || !S.team && lifetime.signal.aborted) return [];
  finishedUploads.set(id, result);
  if (paused) return [];
  if (!S.team && baseShallow && findUploads(S.doc, true).some((x) => x.b.upload.id === id)) materializeBase();
  const updated = applyUploads(S.doc, /* @__PURE__ */ new Map([[id, result]]));
  const stamp = Date.now();
  for (const { p } of updated) p.updated = stamp;
  if (S.team) S.team.uploaded(id, result, stamp, updated.length > 0);
  else if (updated.length) {
    journal.track(S.doc, S.base, null);
    schedule(L("\u4E0A\u4F20\u9644\u4EF6", "Upload attachment"));
  }
  return updated;
}
const canUndo = () => S.team ? S.team.canUndo(false) : undoStack.length > 0;
const canRedo = () => S.team ? S.team.canUndo(true) : redoStack.length > 0;
function undo(redo = false, keyboard = false) {
  if (S.team) return S.team.undo(redo, keyboard);
  const { doc, pageId, peekId } = S;
  if (!doc || paused || lifetime.signal.aborted) return;
  dismiss();
  const from = redo ? redoStack : undoStack, to = redo ? undoStack : redoStack;
  const saved = from.at(-1);
  if (!saved) return;
  const owner = peekId || pageId;
  const prior = saved.singlePage && saved.delta && owner && saved.page === pageId && saved.peek === peekId && saved.delta.pages[owner] && Object.keys(saved.delta.pages).length === 1 && !Object.keys(saved.delta.dbs).length ? doc.pages[owner] : void 0;
  let restored = doc;
  if (saved.delta) {
    const delta = journal.invert(doc, S.base, saved.delta);
    to.push({ delta, page: pageId, peek: peekId, marks: saved.marks, singlePage: saved.singlePage });
    replayDelta(doc, saved.delta);
  } else {
    restored = JSON.parse(saved.snapshot);
    if (keyboard && !redo && !peekId && pageId && page()?.parent && !restored.pages[pageId]) return;
    materializeBase();
    journal.track(doc, S.base, null);
    to.push(snapshotFor(doc, null, { page: pageId, peek: peekId, marks: saved.marks }));
    workspace.doc = restored;
  }
  from.pop();
  if (finishedUploads.size) {
    if (saved.delta) {
      const scoped = {};
      for (const id of Object.keys(saved.delta.pages)) if (restored.pages[id]) scoped[id] = restored.pages[id];
      applyUploads({ pages: scoped }, finishedUploads);
    } else applyUploads(restored, finishedUploads);
  }
  const destination = saved.page && !trashed(restored, restored.pages[saved.page]) ? saved.page : pageId;
  const keepView = prior && owner && destination === pageId && (peekId || !S.expanded && !S.drag) && !trashed(restored, restored.pages[owner]);
  if (!keepView) {
    activatePage(destination);
    if (saved.peek && !trashed(restored, restored.pages[saved.peek])) setPeek(saved.peek);
  }
  groupKey = "";
  const active = page();
  if (active && !keepView) history.replaceState(null, "", locationFor(active));
  schedule(redo ? L("\u91CD\u505A", "Redo") : L("\u64A4\u9500", "Undo"));
  const selection = historySelection(saved.marks, redo);
  if (prior) S.render("history", selection, prior);
  else S.render("history", selection);
}
function acknowledged(result) {
  if (result.conflict || typeof result.rev !== "number" || !Number.isSafeInteger(result.rev) || result.rev < 0)
    throw Error("Invalid commit revision");
  return result.rev;
}
async function conflict(store, owner) {
  const head = await store.load();
  if (!owner()) return;
  const theirs = head.doc;
  if (!theirs || !S.doc || !S.base) throw Error("\u65E0\u6CD5\u8BFB\u53D6\u6700\u65B0\u7248\u672C");
  const mine = clone(S.doc);
  const merged = mergeChanges(S.base, mine, theirs);
  const install = (result) => {
    workspace.doc = result;
    workspace.rev = head.rev;
    setBaseDoc(theirs);
    journal = new LocalChanges();
    resetPageView(false);
  };
  if (!merged.conflicts.length) {
    install(merged.doc);
    applyUploads(merged.doc, finishedUploads);
    journal.track(merged.doc, S.base, null);
    clearHistory();
    S.render();
    schedule(L("\u5408\u5E76\u6539\u52A8", "Merged changes"));
    return;
  }
  paused = true;
  setStatus("conflict");
  await store.draft({ base: S.rev, doc: mine, label: reason }).catch(() => {
  });
  if (!owner()) return;
  const choose = async (action) => {
    if (!owner() || !paused) return;
    if (action === "export") {
      await exportAll(mine);
      return;
    }
    const resolved = action === "mine" ? merged.doc : clone(theirs);
    install(resolved);
    paused = false;
    let dropDraft = false;
    if (action === "mine") {
      journal.track(resolved, S.base, null);
      schedule(L("\u5904\u7406\u7248\u672C\u51B2\u7A81", "Resolved conflict"));
    } else {
      storedSerial = serial;
      setStatus("saved");
      dropDraft = true;
    }
    if (applyUploads(resolved, finishedUploads).length) {
      journal.track(resolved, S.base, null);
      schedule(L("\u4E0A\u4F20\u9644\u4EF6", "Upload attachment"));
      dropDraft = false;
    }
    clearHistory();
    closeModal();
    S.render();
    if (dropDraft) await store.draft(null).catch(fail);
  };
  modal(
    [
      div("modal-head", h("h2", "", L("\u540C\u4E00\u5904\u5185\u5BB9\u5728\u522B\u5904\u88AB\u4FEE\u6539", "This content also changed elsewhere"))),
      div(
        "modal-body",
        L("\u8BF7\u9009\u62E9\u4FDD\u7559\u54EA\u4E2A\u7248\u672C\u3002\u53EF\u4EE5\u5148\u4E0B\u8F7D\u5F53\u524D\u8349\u7A3F\uFF0C\u53E6\u4E00\u4E2A\u7248\u672C\u4ECD\u53EF\u5728\u5386\u53F2\u8BB0\u5F55\u4E2D\u627E\u5230\u3002", "Choose a version to keep. Download a draft first if needed."),
        div("spacer"),
        item("download", L("\u5BFC\u51FA\u6211\u7684\u8349\u7A3F", "Export my draft"), () => choose("export").catch(fail)),
        item("history", L("\u4F7F\u7528\u6700\u65B0\u4FDD\u5B58\u7684\u7248\u672C", "Use latest saved version"), () => choose("theirs")),
        item("edit", L("\u51B2\u7A81\u5904\u4FDD\u7559\u6211\u7684\u4FEE\u6539", "Keep my edits for conflicting fields"), () => choose("mine"))
      )
    ],
    { width: 470, strict: true, cls: "strict" }
  );
}
async function flush() {
  if (S.team) return S.team.flush();
  clearTimeout(saveTimer);
  const { doc, store, rev, base } = S;
  if (!store || !doc || !changed() || paused) return;
  const owner = localOwner(store);
  if (saving) {
    await saving;
    if (owner() && changed() && !paused && S.status !== "offline") await flush();
    return;
  }
  const target = serial, batch = journal;
  const { snapshot, hint } = batch.prepare(doc, store.private);
  journal = new LocalChanges();
  const write = async () => {
    try {
      const result = await store.commit(rev, snapshot, reason, base, hint);
      if (!owner()) return;
      if (result.conflict) {
        journal.retryAfter(batch);
        await conflict(store, owner);
        return;
      }
      workspace.rev = acknowledged(result);
      if (result.recoveredBase) setBaseDoc(result.recoveredBase, true);
      else if (hint && S.base && S.base.pages !== S.doc?.pages) confirmDelta(S.base, hint);
      else if (!hint) setBaseDoc(snapshot, true);
      storedSerial = target;
      retryDelay = 1600;
      connectionStatus(true);
      if (!changed()) {
        setStatus("saved");
        store.draft(null).catch(() => {
        });
      }
    } catch (err) {
      if (!owner()) return;
      journal.retryAfter(batch);
      setStatus("offline", err instanceof Error ? err.message : String(err));
      keepDraft();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 22e3);
    }
  };
  const task = write();
  saving = task;
  try {
    await task;
  } finally {
    if (saving === task) saving = null;
    if (owner() && changed() && S.status === "saving") {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 180);
    }
  }
}
function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  groupKey = "";
  S.cell = null;
  S.rows.clear();
  if (!paused) finishedUploads.clear();
}
function canReload() {
  return !S.team && S.store && S.doc && !document.hidden && !changed() && !saving && !paused && !S.uploads && !isModal() && !hasPop() && !document.activeElement?.matches("input,textarea,[contenteditable=true],[contenteditable=plaintext-only]") && ![...document.querySelectorAll("video,audio")].some((e) => !e.paused);
}
async function checkOtherTab() {
  if (checking || !canReload()) return;
  const { store, rev } = S;
  if (!store) return;
  const valid = currentView();
  const current = () => valid() && canReload();
  const token = ++checkSeq;
  checking = token;
  try {
    if (S.disconnected && !await checkConnection()) return;
    if (!current()) return;
    const latest = await store.revision();
    if (!current()) return;
    if (!Number.isSafeInteger(latest) || latest < 0) throw Error("Invalid revision");
    connectionStatus(true);
    if (latest <= rev) return;
    const head = await store.load();
    if (!current() || !head?.doc || !Number.isSafeInteger(head.rev) || head.rev < latest) return;
    workspace.doc = validateDoc(head.doc);
    workspace.rev = head.rev;
    setBaseDoc(workspace.doc);
    journal = new LocalChanges();
    resetPageView(false);
    clearHistory();
    S.render();
    toast(L("\u5DF2\u8F7D\u5165\u5176\u4ED6\u7A97\u53E3\u7684\u4FEE\u6539", "Loaded changes from another window"));
  } catch {
    if (current()) connectionStatus(false);
  } finally {
    if (checking === token) checking = 0;
  }
}
function disposeLocal() {
  lifetime.abort();
  clearTimeout(saveTimer);
  clearTimeout(backupTimer);
  probe = void 0;
  checking = 0;
}
function watchLocal(store) {
  const { signal } = lifetime;
  const owner = localOwner(store);
  const run = (fn) => () => {
    if (owner()) fn();
  };
  if (store.config.authenticated) {
    if ("BroadcastChannel" in window) {
      const channel = new BroadcastChannel("inkstone-logout");
      channel.onmessage = run(() => {
        if (!changed() && !S.uploads) location.replace("/");
      });
      signal.addEventListener("abort", () => channel.close?.(), { once: true });
    }
    window.addEventListener("pageshow", (e) => {
      if (owner() && e.persisted) location.reload();
    }, { signal });
    document.addEventListener("ink:login-required", run(() => {
      if (!changed() && !S.uploads) location.reload();
      else toast(L("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u5728\u65B0\u6807\u7B7E\u9875\u91CD\u65B0\u767B\u5F55", "Sign in again in another tab"), L("\u767B\u5F55", "Sign in"), run(() => window.open("/", "_blank", "noopener")), 1e4);
    }), { signal });
  }
  window.addEventListener("beforeunload", (e) => {
    if (!owner()) return;
    if ($("#pop .cell-input") || $("#pop .date-pop")) dismiss();
    if (changed() || S.uploads) {
      keepDraft();
      void flush();
      e.preventDefault();
      e.returnValue = "";
    }
  }, { signal });
  window.addEventListener("pagehide", run(() => {
    keepDraft();
    void flush();
  }), { signal });
  window.addEventListener("online", run(() => {
    void checkConnection();
    void flush();
  }), { signal });
  document.addEventListener("visibilitychange", run(() => document.hidden ? flush() : checkOtherTab()), { signal });
  window.addEventListener("focus", run(checkOtherTab), { signal });
  const interval = setInterval(run(checkOtherTab), 12e3);
  signal.addEventListener("abort", () => clearInterval(interval), { once: true });
}
async function initialize() {
  if (S.team) return S.team.initialize();
  if (changed() || saving) throw Error(L("\u5C1A\u6709\u672A\u4FDD\u5B58\u7684\u4FEE\u6539", "Unsaved changes"));
  disposeLocal();
  lifetime = new AbortController();
  const { signal } = lifetime;
  window.addEventListener("bl:end", disposeLocal, { once: true, signal });
  const store = await NotebookStore.open();
  if (signal.aborted || S.team) return;
  workspace.store = store;
  const owner = localOwner(store);
  let head = await store.load();
  if (!owner()) return;
  if (!head.doc) {
    const sample = exampleWorkspace();
    const saved = await store.commit(0, sample, L("\u521D\u59CB\u5DE5\u4F5C\u533A", "Initial workspace"));
    if (!owner()) return;
    head = saved.conflict ? await store.load() : { doc: sample, rev: acknowledged(saved) };
  }
  if (!owner()) return;
  workspace.doc = validateDoc(head.doc);
  setBaseDoc(workspace.doc);
  workspace.rev = head.rev;
  journal = new LocalChanges();
  paused = false;
  workspace.disconnected = false;
  clearHistory();
  setStatus("saved");
  watchLocal(store);
  const valid = currentView();
  const rawDrafts = await store.drafts().catch(() => []);
  if (!valid()) return;
  const drafts = rawDrafts.filter((x) => !same(x.doc, S.doc));
  if (drafts.length) {
    const timer = setTimeout(() => {
      if (owner() && !changed()) toast(L("\u53D1\u73B0\u5C1A\u672A\u540C\u6B65\u7684\u8349\u7A3F", "Unsynced drafts found"), L("\u67E5\u770B", "Review"), showHistory, 9e3);
    }, 700);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }
}
async function exportAll(doc = S.doc) {
  const { store, team } = S;
  const { signal } = lifetime;
  if (!store || !doc || team?.ended || !team && signal.aborted) return;
  const valid = currentView();
  const ready = team?.waitForPages?.();
  if (ready) {
    toast(L("\u6B63\u5728\u8BFB\u53D6\u5907\u4EFD\u6240\u9700\u7684\u9875\u9762\u2026", "Loading all pages for backup\u2026"));
    if (!await ready || !valid() || team?.waitForPages?.())
      return toast(L("\u5185\u5BB9\u5DF2\u53D8\u5316\u6216\u672A\u52A0\u8F7D\u5B8C\uFF0C\u8BF7\u91CD\u65B0\u5907\u4EFD", "Content changed or is unavailable. Back up again."));
  }
  const result = await store.backup(clone(doc), (n, total) => {
    if (valid()) toast(L("\u6B63\u5728\u6253\u5305\u9644\u4EF6 ", "Packing files ") + (n + 1) + " / " + total);
  });
  if (S.store !== store || S.team !== team || team?.ended || !team && signal.aborted) return;
  if (team && !valid()) return toast(L("\u6743\u9650\u6216\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u5BFC\u51FA", "Access or content changed, please export again"));
  download(result, activeWorkspaceName(doc) + "-" + (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) + ".ink");
  toast(L("\u5907\u4EFD\u5DF2\u5BFC\u51FA\uFF0C\u5305\u542B\u9875\u9762\u548C\u9644\u4EF6", "Exported pages and media"));
}
function replaceWorkspace(input, label2) {
  const doc = validateDoc(input);
  if (S.team) return S.team.importCopy(doc);
  if (paused) return;
  validateLocalDoc(doc);
  dismiss();
  closeModal();
  change(label2, () => {
    workspace.doc = clone(doc);
    const keep = S.pageId && !trashed(doc, doc.pages[S.pageId]) ? S.pageId : null;
    activatePage(keep || doc.home || pages(doc, false)[0]?.id || null);
  }, true, null);
  const active = page();
  if (active) history.replaceState(null, "", locationFor(active));
  void flush();
}
let historyRequest = 0;
async function showHistory() {
  const { team, store } = S;
  if (team) return canManagePage(editing()) ? team.history(editing()) : void 0;
  if (!store) return;
  const owner = localOwner(store), generation = viewGeneration, token = ++historyRequest;
  const current = () => owner() && viewGeneration === generation && token === historyRequest;
  const opening = $("#dialog .modal");
  const available = () => {
    const dialog = $("#dialog .modal");
    return current() && (!dialog || dialog === opening);
  };
  try {
    await flush();
    if (!available() || paused) return;
    const valid = currentView();
    const list = await store.history();
    if (!available() || !valid()) return;
    const rawDrafts = await store.drafts();
    if (!available() || !valid()) return;
    const drafts = rawDrafts.filter((d) => !same(d.doc, S.doc));
    let request = 0, browsing = true;
    const preview = async (m) => {
      if (!browsing || !current() || !valid()) return;
      const id = ++request;
      const selected = () => browsing && current() && valid() && id === request;
      let doc;
      try {
        doc = "doc" in m ? m.doc : (await store.load(m.rev)).doc;
      } catch (error) {
        if (selected()) fail(error);
        return;
      }
      if (!selected()) return;
      if (!doc) throw Error(L("\u65E0\u6CD5\u8BFB\u53D6\u6B64\u7248\u672C", "Version unavailable"));
      if ("tab" in m) validateLocalDoc(doc);
      const items = pages(doc, false);
      let open = true;
      const run = async () => {
        if (!open || !current() || !valid() || id !== request) return toast(L("\u5DE5\u4F5C\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5386\u53F2\u7248\u672C", "Workspace changed, reopen history"));
        const before = S.rev;
        replaceWorkspace(doc, L("\u6062\u590D\u7248\u672C", "Restored version"));
        if (!("tab" in m)) return;
        const restored = S.doc, target = serial;
        await flush();
        if (owner() && S.doc === restored && serial === target && storedSerial === target && S.status === "saved" && S.rev > before)
          await store.draft(null, m.tab, m);
      };
      modal([
        modalHead(L("\u6062\u590D\u6574\u4E2A\u5DE5\u4F5C\u533A", "Restore entire workspace")),
        div(
          "modal-body",
          prettyTime("edited" in m ? m.edited : m.time, true) + " \xB7 " + items.length + L(" \u4E2A\u9875\u9762", " pages"),
          div("preview-history", items.slice(0, 12).map((p) => div("preview-item", p.icon || "\u3000", title(p)))),
          L("\u6B64\u64CD\u4F5C\u4F1A\u66FF\u6362\u5F53\u524D\u5DE5\u4F5C\u533A\u3002\u8FD8\u539F\u524D\u7684\u5185\u5BB9\u4ECD\u53EF\u5728\u5386\u53F2\u7248\u672C\u4E2D\u627E\u5230\u3002", "This replaces the workspace. The prior version remains in history.")
        ),
        div("modal-foot", btn("back", L("\u8FD4\u56DE", "Back"), showHistory), btn("download", L("\u5BFC\u51FA", "Export"), () => exportAll(doc).catch(fail), "btn border"), btn(null, L("\u6062\u590D", "Restore"), () => run().catch(fail), "btn primary"))
      ], { width: 510, close: () => {
        open = false;
      } });
    };
    modal([modalHead(L("\u5DE5\u4F5C\u533A\u5386\u53F2\u7248\u672C", "Version history")), div(
      "modal-body stack",
      drafts.length ? label(L("\u672A\u540C\u6B65\u7684\u8349\u7A3F", "Unsynced drafts")) : null,
      drafts.map((d) => item("edit", d.label || L("\u8349\u7A3F", "Draft"), () => preview(d).catch(fail), prettyTime(d.time, true))),
      label(L("\u81EA\u52A8\u4FDD\u5B58\u7684\u7248\u672C", "Saved versions")),
      list.map((m) => item(m.rev === S.rev ? "check" : "history", m.label || "#" + m.rev, () => preview(m).catch(fail), prettyTime(m.edited, true) + " \xB7 v" + m.rev))
    )], { width: 520, close: () => {
      browsing = false;
    } });
  } catch (err) {
    if (available()) fail(err);
  }
}
export {S, activatePage, activeWorkspaceName, afterPageSave, attachTeam, canArrangeDatabase, canDescribeDatabase, canEditStructure, canManagePage, canRedo, canUndo, change, changeSinglePage, checkConnection, continuedInput, copyAccess, editablePageTarget, editing, exportAll, finishUpload, flush, hasPageAccess, historySelection, initialize, locationFor, locked, page, pageURL, replaceWorkspace, resetPageView, sessionOwner, setPeek, showHistory, statusText, syncOwner, title, typing, undo, viewOwner}
