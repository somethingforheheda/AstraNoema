// Auto-generated from web/storage.ts by ops/web-build.ts. Do not edit directly.
import {uid, clone, same, safeURL, has, validateDoc, productName} from './model.js'
import {levelOf, MAX_LEVELS, removeLevel} from './page-layout.js'
import {readInkEnvelope, isRecord, isBlob, isSafeIdentifier, FORBIDDEN_KEYS, TransferError} from './backup.js'
function validateInkEnvelope(file, config = {}, signal, localize) {
  return readInkEnvelope((value) => checkBackupDoc(value, localize), file, config, signal, localize);
}
const ASSET_ID_RE = /^[a-z0-9]{10,80}$/i;
const prefix = () => globalThis.boundlessPath || "";
const headers = { "X-Boundless": "1" };
const databaseName = "inkstone-workspace-v1";
const notifyLoginRequired = () => {
  if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("ink:login-required"));
};
const request = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error || Error("\u65E0\u6CD5\u4FDD\u5B58"));
  tx.onerror = () => reject(tx.error || Error("\u65E0\u6CD5\u4FDD\u5B58"));
});
function localDatabase() {
  if (!globalThis.indexedDB) throw Error("\u8BF7\u5141\u8BB8\u6D4F\u89C8\u5668\u5B58\u50A8\u7F51\u7AD9\u6570\u636E");
  const req = indexedDB.open(databaseName, 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    for (const name of ["workspace", "versions", "assets", "drafts", "pages", "dbs"]) {
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    }
  };
  return request(req);
}
async function api(path, options = {}) {
  const res = await fetch(prefix() + "/api/" + path, {
    cache: "no-store",
    ...options,
    headers: {
      ...headers,
      ...globalThis.boundlessActor ? { "X-Actor": globalThis.boundlessActor } : {},
      ...options.headers
    }
  });
  if (res.status === 401) {
    notifyLoginRequired();
    throw Error("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55");
  }
  if (res.status === 409) {
    try {
      const body = await res.json();
      if (isRecord(body)) return { ...body, conflict: true };
    } catch {
    }
    return { conflict: true };
  }
  if (res.status === 413) throw Error("\u6587\u4EF6\u6216\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236");
  if (res.status === 507) throw Error("\u670D\u52A1\u5668\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u5B8C\u6210\u4E0A\u4F20\u3002 (507)");
  if (!res.ok) throw Error("\u8BFB\u53D6\u6216\u4FDD\u5B58\u5931\u8D25 (" + res.status + ")");
  try {
    return await res.json();
  } catch {
    throw Error("\u670D\u52A1\u5668\u8FD4\u56DE\u4E86\u975E JSON \u54CD\u5E94");
  }
}
function checkUpload(signal) {
  if (signal?.aborted) throw new DOMException("\u4E0A\u4F20\u5DF2\u53D6\u6D88", "AbortError");
}
async function putLocal(db, store, key, value, signal) {
  checkUpload(signal);
  const tx = db.transaction(store, "readwrite");
  const end = finished(tx);
  const abort = () => {
    try {
      tx.abort();
    } catch {
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (value == null) tx.objectStore(store).delete(key);
    else tx.objectStore(store).put(value, key);
    await end;
  } finally {
    signal?.removeEventListener("abort", abort);
    checkUpload(signal);
  }
}
function postBlob(file, progress, signal, part = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(part ? "PUT" : "POST", prefix() + (part ? "/api/uploads/" + part.key : "/api/assets"));
    if (part) {
      xhr.setRequestHeader("Content-Range", "bytes " + part.start + "-" + (part.start + file.size - 1) + "/" + part.total);
    }
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-Boundless", "1");
    if (globalThis.boundlessActor) xhr.setRequestHeader("X-Actor", globalThis.boundlessActor);
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => progress?.(event.loaded / (event.total || file.size || 1));
    xhr.onerror = () => reject(Error(part ? "\u7F51\u7EDC\u4E2D\u65AD\uFF0C\u91CD\u65B0\u9009\u62E9\u540C\u4E00\u6587\u4EF6\u53EF\u4EE5\u7EED\u4F20" : "\u7F51\u7EDC\u4E2D\u65AD\uFF0C\u8BF7\u91CD\u65B0\u4E0A\u4F20"));
    xhr.onabort = () => reject(new DOMException("\u4E0A\u4F20\u5DF2\u53D6\u6D88", "AbortError"));
    xhr.onload = () => {
      const resp = xhr.response;
      if ([200, 201].includes(xhr.status)) {
        if (isRecord(resp)) return resolve(resp);
        return reject(Error("\u670D\u52A1\u5668\u8FD4\u56DE\u4E86\u975E JSON \u54CD\u5E94"));
      }
      const msg = isRecord(resp) && typeof resp.message === "string" && resp.message.trim() ? resp.message.trim() : "";
      if (xhr.status === 401) {
        notifyLoginRequired();
        return reject(Error(msg || "\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55 (401)"));
      }
      if (xhr.status === 413) return reject(Error(msg || "\u6587\u4EF6\u6216\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236 (413)"));
      if (xhr.status === 507) return reject(Error(msg || "\u670D\u52A1\u5668\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u5B8C\u6210\u4E0A\u4F20\u3002"));
      reject(Error(msg || "\u4E0A\u4F20\u5931\u8D25 (" + xhr.status + ")"));
    };
    const cancel = () => xhr.abort();
    xhr.onloadend = () => signal?.removeEventListener("abort", cancel);
    if (signal?.aborted) return reject(new DOMException("\u4E0A\u4F20\u5DF2\u53D6\u6D88", "AbortError"));
    signal?.addEventListener("abort", cancel, { once: true });
    xhr.send(file);
  });
}
const pendingUploads = /* @__PURE__ */ new WeakMap();
function cancelUpload(controller) {
  const { signal } = controller;
  if (signal.aborted) return;
  const pending = pendingUploads.get(signal);
  pendingUploads.delete(signal);
  controller.abort();
  if (!pending || pending.actor !== globalThis.boundlessActor || pending.base !== prefix()) return;
  void fetch(pending.base + "/api/uploads/" + pending.key, {
    method: "DELETE",
    cache: "no-store",
    headers: { ...headers, "X-Actor": pending.actor }
  }).catch(() => {
  });
}
async function upload(file, progress, signal, step, team = false) {
  if (!step || file.size <= step || !crypto.subtle) {
    const receipt = await postBlob(file, progress, signal);
    if (typeof receipt.id !== "string" || !ASSET_ID_RE.test(receipt.id)) {
      throw Error("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u7F3A\u5C11\u5408\u6CD5\u7684\u9644\u4EF6 ID");
    }
    return receipt.id;
  }
  const actor = globalThis.boundlessActor;
  const base = prefix();
  const size = file.size;
  const hashes = new Uint8Array(Math.ceil(size / step) * 32);
  const check = () => {
    checkUpload(signal);
    if (team && (actor !== globalThis.boundlessActor || base !== prefix())) {
      throw new DOMException("\u8D26\u53F7\u6216\u5DE5\u4F5C\u7A7A\u95F4\u5DF2\u5207\u6362", "AbortError");
    }
  };
  for (let start2 = 0, i = 0; start2 < size; start2 += step, i++) {
    check();
    const digest = await crypto.subtle.digest("SHA-256", await file.slice(start2, start2 + step).arrayBuffer());
    hashes.set(new Uint8Array(digest), i * 32);
    progress?.(Math.min(1, (start2 + step) / size) * 0.08);
  }
  const key = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", hashes)),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
  check();
  const state = await api("uploads/" + key, { signal });
  check();
  if (!isRecord(state)) throw Error("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
  if (typeof state.id === "string" && ASSET_ID_RE.test(state.id)) {
    if (signal) pendingUploads.delete(signal);
    progress?.(1);
    return state.id;
  }
  if (state.id != null) throw Error("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u7F3A\u5C11\u5408\u6CD5\u7684\u9644\u4EF6 ID");
  const initialOffset = state.offset;
  if (typeof initialOffset !== "number" || !Number.isSafeInteger(initialOffset) || initialOffset < 0) {
    throw Error("\u4E0A\u4F20\u8FDB\u5EA6\u65E0\u6548\uFF0C\u8BF7\u91CD\u8BD5");
  }
  if (team && actor && signal) pendingUploads.set(signal, { actor, base, key });
  let start = Math.floor(Math.min(initialOffset, size - 1) / step) * step;
  while (start < size) {
    check();
    const slice = file.slice(start, start + step, file.type);
    const partState = await postBlob(
      slice,
      (k) => progress?.(0.08 + 0.92 * (start + k * slice.size) / size),
      signal,
      { key, start, total: size }
    );
    check();
    if (typeof partState.id === "string" && ASSET_ID_RE.test(partState.id)) {
      if (signal) pendingUploads.delete(signal);
      progress?.(1);
      return partState.id;
    }
    if (partState.id != null) throw Error("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u7F3A\u5C11\u5408\u6CD5\u7684\u9644\u4EF6 ID");
    const nextOffset = partState.offset;
    if (typeof nextOffset !== "number" || !Number.isSafeInteger(nextOffset) || nextOffset <= start) {
      throw Error("\u4E0A\u4F20\u8FDB\u5EA6\u65E0\u6548\uFF0C\u8BF7\u91CD\u8BD5");
    }
    start = nextOffset;
  }
  throw Error("\u6587\u4EF6\u672A\u4FDD\u5B58\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u4EE5\u7EED\u4F20\u3002");
}
function invalidLocal(part) {
  throw Error("\u672C\u5730\u5DE5\u4F5C\u533A" + part + "\u7F3A\u5931\u6216\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u65E0\u6CD5\u8BFB\u53D6");
}
function isStoredPage(value) {
  return isRecord(value) && isSafeIdentifier(value.id) && typeof value.title === "string" && (value.parent == null || typeof value.parent === "string") && (value.created === void 0 || typeof value.created === "number") && (value.updated === void 0 || typeof value.updated === "number") && Array.isArray(value.blocks) && isRecord(value.props);
}
function isStoredDatabase(value) {
  return isRecord(value) && isSafeIdentifier(value.id) && (value.title === void 0 || typeof value.title === "string") && (value.page === void 0 || typeof value.page === "string") && (value.seq === void 0 || typeof value.seq === "number") && Array.isArray(value.columns) && value.columns.length > 0 && Array.isArray(value.order) && Array.isArray(value.templates);
}
function checkBackupDoc(value, localize = (zh, _en) => zh) {
  const bad = () => {
    throw new TransferError("corrupt-source", localize("\u5907\u4EFD\u4E2D\u7684\u9875\u9762\u6216\u6570\u636E\u5E93\u683C\u5F0F\u4E0D\u6B63\u786E", "Invalid page or database in the backup"));
  };
  const doc = validateDoc(value);
  if (doc.name !== void 0 && typeof doc.name !== "string") bad();
  for (const page of Object.values(doc.pages)) {
    if (!isStoredPage(page)) bad();
    const ids = /* @__PURE__ */ new Set();
    for (const b of page.blocks) {
      if (ids.has(b.id) || b.html !== void 0 && typeof b.html !== "string") bad();
      ids.add(b.id);
      if (b.depth !== void 0 && (!Number.isSafeInteger(b.depth) || b.depth < 0)) bad();
      if (b.type === "code" && b.language !== void 0 && typeof b.language !== "string") bad();
      if (b.type !== "database") continue;
      const views = /* @__PURE__ */ new Set();
      for (const v of b.views || []) {
        if (views.has(v.id) || typeof v.layout !== "string" || v.name !== void 0 && typeof v.name !== "string") bad();
        views.add(v.id);
        for (const map of [v.widths, v.wrap, v.calc]) if (map !== void 0 && !isRecord(map)) bad();
      }
    }
  }
  for (const db of Object.values(doc.dbs)) {
    if (!isStoredDatabase(db)) bad();
    const ids = /* @__PURE__ */ new Set();
    for (const c of db.columns) {
      if (ids.has(c.id) || typeof c.type !== "string") bad();
      ids.add(c.id);
      for (const o of c.options || []) if (!isRecord(o) || typeof o.name !== "string") bad();
    }
  }
  return doc;
}
function completeLegacyBackup(doc) {
  doc.name ??= productName;
  doc.home ??= null;
  const missingSeq = /* @__PURE__ */ new Set();
  for (const db of Object.values(doc.dbs)) {
    db.title ??= doc.pages[db.page]?.title || "";
    if (db.seq === void 0) {
      db.seq = db.order.length;
      missingSeq.add(db.id);
    }
  }
  for (const page of Object.values(doc.pages)) {
    page.parent ??= null;
    page.created ??= page.updated ?? 0;
    page.updated ??= page.created;
    if (page.db && missingSeq.has(page.db) && typeof page.num === "number" && Number.isSafeInteger(page.num)) {
      const db = doc.dbs[page.db];
      db.seq = Math.max(db.seq, page.num);
    }
  }
}
function isStoredMeta(value) {
  return isRecord(value) && (value.name === void 0 || typeof value.name === "string") && (value.home == null || typeof value.home === "string") && (value.favorites === void 0 || isStringArray(value.favorites)) && (value.dbIds === void 0 || isStringArray(value.dbIds)) && (value.pageOrder === void 0 || isStringArray(value.pageOrder));
}
function isHeadMeta(value) {
  return isRecord(value) && value.sharded === true && typeof value.rev === "number" && Number.isSafeInteger(value.rev) && value.rev >= 0 && (value.schema === void 0 || typeof value.schema === "number") && (value.label === void 0 || typeof value.label === "string") && (value.edited === void 0 || typeof value.edited === "number") && isStoredMeta(value);
}
function readShards(items, order, valid, part) {
  const pending = /* @__PURE__ */ new Map();
  for (const item of items) {
    if (!valid(item) || pending.has(item.id)) invalidLocal(part);
    pending.set(item.id, item);
  }
  const result = {};
  for (const id of order ?? []) {
    const item = pending.get(id);
    if (!item) invalidLocal(part);
    result[id] = item;
    pending.delete(id);
  }
  for (const [id, item] of pending) result[id] = item;
  return result;
}
function undoShards(items, previous, valid, part) {
  if (previous === void 0) return;
  if (!isRecord(previous)) invalidLocal(part);
  for (const [id, item] of Object.entries(previous)) {
    if (!isSafeIdentifier(id)) invalidLocal(part);
    if (item === null) delete items[id];
    else if (valid(item) && item.id === id) items[id] = item;
    else invalidLocal(part);
  }
}
function restoreOrder(items, order) {
  const ordered = {};
  for (const id of order) {
    if (typeof id !== "string" || !has(items, id)) invalidLocal("\u5386\u53F2\u987A\u5E8F");
    ordered[id] = items[id];
  }
  for (const id of Object.keys(items)) if (!has(ordered, id)) ordered[id] = items[id];
  return ordered;
}
function validateLocalDoc(doc) {
  if (!isStoredMeta(doc) || !isRecord(doc) || !isRecord(doc.pages) || !isRecord(doc.dbs) || !isStringArray(doc.favorites)) {
    invalidLocal("\u5FEB\u7167");
  }
  for (const id in doc.pages) {
    const page = doc.pages[id];
    if (!isStoredPage(page) || page.id !== id) invalidLocal("\u5FEB\u7167\u9875\u9762");
  }
  for (const id in doc.dbs) {
    const db = doc.dbs[id];
    if (!isStoredDatabase(db) || db.id !== id) invalidLocal("\u5FEB\u7167\u6570\u636E\u5E93");
  }
}
function readLocalSnapshot(raw) {
  if (!isRecord(raw) || typeof raw.rev !== "number" || !Number.isSafeInteger(raw.rev) || raw.rev < 0) {
    invalidLocal("\u5FEB\u7167\u7248\u672C");
  }
  if (raw.rev === 0 && raw.doc == null) return { rev: 0, doc: null };
  validateLocalDoc(raw.doc);
  return parseNotebookHead(raw);
}
function sameOrder(order, ids) {
  return !!order && order.length === ids.length && order.every((id, i) => id === ids[i]);
}
function inPlace(ids, records, baseline, after = {}, before = {}, valid) {
  if (!isRecord(after) || !isRecord(before) || Object.keys(after).length !== Object.keys(before).length) return false;
  if (baseline) for (const id of ids) {
    const old = baseline[id], next = records[id];
    if (old !== next && (!old || !next || old.title !== next.title || old.updated !== next.updated) && !has(after, id))
      return false;
  }
  for (const id of Object.keys(after)) {
    const next = records[id], prior = before[id];
    if (!has(records, id) || !has(before, id) || !valid(next) || next.id !== id || !valid(prior) || prior.id !== id || after[id] !== next && !same(after[id], next)) return false;
    const old = baseline?.[id];
    if (old && old !== next && old !== prior && !same(old, prior)) return false;
  }
  return true;
}
function parseNotebookHead(raw) {
  if (!isRecord(raw) || typeof raw.rev !== "number" || !Number.isSafeInteger(raw.rev) || raw.rev < 0) {
    throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
  }
  if (raw.doc !== null && raw.doc !== void 0 && !isRecord(raw.doc)) {
    throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
  }
  return {
    rev: raw.rev,
    edited: typeof raw.edited === "number" ? raw.edited : void 0,
    label: typeof raw.label === "string" ? raw.label : "",
    doc: raw.doc ?? null
  };
}
class NotebookStore {
  urls = /* @__PURE__ */ new Map();
  config = {};
  private = false;
  local = null;
  tab = "";
  static async open() {
    const config=await fetch('/mode.json',{cache:'no-store'}).then(r=>r.json())
    if (!isRecord(config) || typeof config.app !== "string" || typeof config.mode !== "string" || !["boundless-notes", "inkstone-notes"].includes(config.app) || !["private", "browser"].includes(config.mode)) {
      throw Error("\u5DE5\u4F5C\u533A\u5165\u53E3\u4E0D\u53EF\u7528");
    }
    const s = new NotebookStore();
    s.config = config;
    s.private = config.mode === "private";
    try {
      s.local = await localDatabase();
    } catch (e) {
      if (!s.private) throw e;
    }
    s.tab = uid();
    return s;
  }
  requireLocal() {
    if (!this.local) throw Error("\u8BF7\u5141\u8BB8\u6D4F\u89C8\u5668\u5B58\u50A8\u7F51\u7AD9\u6570\u636E");
    return this.local;
  }
  readStore(name, key) {
    return request(this.requireLocal().transaction(name).objectStore(name).get(key));
  }
  async loadShardedHead() {
    if (!this.local) return null;
    const tx = this.local.transaction(["workspace", "pages", "dbs"], "readonly");
    const [meta, pageList, dbList] = await Promise.all([
      request(tx.objectStore("workspace").get("head-meta")),
      request(tx.objectStore("pages").getAll()),
      request(tx.objectStore("dbs").getAll())
    ]);
    if (meta === void 0 && !pageList.length && !dbList.length) return null;
    if (!isHeadMeta(meta)) invalidLocal("\u7D22\u5F15");
    const doc = {
      schema: meta.schema ?? 1,
      name: meta.name ?? productName,
      home: meta.home ?? null,
      favorites: meta.favorites ?? [],
      pages: readShards(pageList, meta.pageOrder, isStoredPage, "\u9875\u9762"),
      dbs: readShards(dbList, meta.dbIds, isStoredDatabase, "\u6570\u636E\u5E93")
    };
    return { rev: meta.rev, edited: meta.edited, label: meta.label || "", doc };
  }
  async load(rev) {
    if (this.private) return parseNotebookHead(await api(rev ? "history/" + rev : "state"));
    if (!rev) {
      const sharded = await this.loadShardedHead();
      if (sharded) return sharded;
      const legacy = await this.readStore("workspace", "head");
      if (legacy === void 0) return { rev: 0, doc: null };
      return readLocalSnapshot(legacy);
    }
    const entry = await this.readStore("versions", rev);
    if (entry !== void 0 && (!isRecord(entry) || entry.rev !== void 0 && entry.rev !== rev)) {
      invalidLocal("\u5386\u53F2\u7248\u672C");
    }
    if (isRecord(entry) && entry.doc !== void 0) {
      return readLocalSnapshot({ ...entry, rev });
    }
    const head = await this.loadShardedHead();
    if (!head || !head.doc) return { rev: 0, doc: null };
    if (rev === head.rev) return head;
    if (rev > head.rev || !isRecord(entry)) return { rev: 0, doc: null };
    const doc = head.doc;
    const tx = this.requireLocal().transaction("versions", "readonly");
    const store = tx.objectStore("versions");
    for (let r = head.rev; r > rev; r--) {
      const step = await request(store.get(r));
      if (!isRecord(step) || step.rev !== void 0 && step.rev !== r) invalidLocal("\u5386\u53F2\u7248\u672C");
      if (step.undoDelta === void 0 && (step.sharded === true || isRecord(step.doc))) return { rev: 0, doc: null };
      const delta = step.undoDelta;
      if (!isRecord(delta) || delta.prevMeta === void 0 && delta.prevPages === void 0 && delta.prevDbs === void 0) {
        invalidLocal("\u5386\u53F2\u589E\u91CF");
      }
      undoShards(doc.pages, delta.prevPages, isStoredPage, "\u5386\u53F2\u9875\u9762");
      undoShards(doc.dbs, delta.prevDbs, isStoredDatabase, "\u5386\u53F2\u6570\u636E\u5E93");
      const pm = delta.prevMeta;
      if (pm === void 0) continue;
      if (!isStoredMeta(pm)) invalidLocal("\u5386\u53F2\u7D22\u5F15");
      if (pm.name !== void 0) doc.name = pm.name;
      if (pm.home !== void 0) doc.home = pm.home;
      if (pm.favorites !== void 0) doc.favorites = pm.favorites;
      if (pm.pageOrder) doc.pages = restoreOrder(doc.pages, pm.pageOrder);
      if (pm.dbIds) doc.dbs = restoreOrder(doc.dbs, pm.dbIds);
    }
    return {
      rev,
      edited: typeof entry.edited === "number" ? entry.edited : head.edited,
      label: typeof entry.label === "string" ? entry.label : "",
      doc
    };
  }
  async revision(signal) {
    if (this.private) {
      const data = await api("revision", { signal });
      if (!isRecord(data) || typeof data.rev !== "number" || !Number.isSafeInteger(data.rev) || data.rev < 0) {
        throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
      }
      return data.rev;
    }
    const rev = await this.readStore("workspace", "rev");
    return typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0 ? rev : 0;
  }
  async history() {
    if (this.private) {
      const list2 = await api("history");
      if (!Array.isArray(list2)) throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
      return list2;
    }
    const list = await this.readStore("workspace", "history");
    return Array.isArray(list) ? list : [];
  }
  async commit(base, doc, label = "", previous, dirtyHint) {
    if (typeof base !== "number" || !Number.isSafeInteger(base) || base < 0) {
      throw Error("\u7248\u672C\u7F16\u53F7\u65E0\u6548");
    }
    if (!isRecord(doc) || !isRecord(doc.pages) || !isRecord(doc.dbs)) {
      throw Error("\u5DE5\u4F5C\u533A\u6587\u4EF6\u683C\u5F0F\u4E0D\u6B63\u786E");
    }
    if (this.private) {
      const data = previous && base && this.config.delta ? { base, delta: workspaceDelta(previous, doc), label } : { base, doc, label };
      const res = await api("state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      });
      if (!isRecord(res)) throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
      if (res.conflict === true) {
        return typeof res.rev === "number" && Number.isSafeInteger(res.rev) ? { conflict: true, rev: res.rev } : { conflict: true };
      }
      if (typeof res.rev !== "number" || !Number.isSafeInteger(res.rev) || res.rev < 0) {
        throw Error("\u8FD4\u56DE\u6570\u636E\u65E0\u6548");
      }
      return { rev: res.rev };
    }
    const tx = this.requireLocal().transaction(["workspace", "versions", "pages", "dbs"], "readwrite");
    const end = finished(tx);
    const state = tx.objectStore("workspace");
    const versions = tx.objectStore("versions");
    const pagesStore = tx.objectStore("pages");
    const dbsStore = tx.objectStore("dbs");
    let recoveredBase;
    const op = new Promise((resolve, reject) => {
      const r = state.get("rev");
      r.onsuccess = () => {
        const rev = typeof r.result === "number" && Number.isSafeInteger(r.result) ? r.result : 0;
        if (rev !== base) return resolve({ conflict: true, rev });
        const hReq = state.get("history");
        const mReq = state.get("head-meta");
        let historyVal = [];
        let headMeta = null;
        const pageIds = Object.keys(doc.pages);
        const dbIds = Object.keys(doc.dbs);
        const write = () => {
          const meta = { rev: rev + 1, edited: Date.now(), label };
          const nextHeadMeta = {
            ...meta,
            sharded: true,
            schema: doc.schema || 1,
            name: doc.name,
            home: doc.home ?? null,
            favorites: doc.favorites || [],
            pageOrder: pageIds,
            dbIds
          };
          const history = [meta, ...historyVal];
          const historyLimit = 48;
          for (const old of history.splice(historyLimit)) versions.delete(old.rev);
          const incremental = Boolean(headMeta?.sharded && (dirtyHint || previous));
          if (incremental && headMeta) {
            const prevPages = {};
            const prevDbs = {};
            if (dirtyHint) {
              for (const id of Object.keys(dirtyHint.changedPages || {})) pagesStore.put(doc.pages[id], id);
              for (const id of Object.keys(dirtyHint.changedDbs || {})) dbsStore.put(doc.dbs[id], id);
              Object.assign(prevPages, dirtyHint.prevPages);
              Object.assign(prevDbs, dirtyHint.prevDbs);
            } else if (previous) {
              for (const id of Object.keys(previous.pages || {})) {
                if (FORBIDDEN_KEYS.has(id)) continue;
                if (!has(doc.pages, id)) {
                  pagesStore.delete(id);
                  prevPages[id] = previous.pages[id];
                }
              }
              for (const id of pageIds) {
                const prev = previous.pages?.[id];
                const next = doc.pages[id];
                if (prev !== next && !same(prev, next)) {
                  pagesStore.put(next, id);
                  prevPages[id] = prev === void 0 ? null : prev;
                }
              }
              for (const id of Object.keys(previous.dbs || {})) {
                if (FORBIDDEN_KEYS.has(id)) continue;
                if (!has(doc.dbs, id)) {
                  dbsStore.delete(id);
                  prevDbs[id] = previous.dbs[id];
                }
              }
              for (const id of dbIds) {
                const prev = previous.dbs?.[id];
                const next = doc.dbs[id];
                if (prev !== next && !same(prev, next)) {
                  dbsStore.put(next, id);
                  prevDbs[id] = prev === void 0 ? null : prev;
                }
              }
            }
            const prevMeta = {
              name: headMeta.name ?? productName,
              home: headMeta.home ?? null,
              favorites: headMeta.favorites || []
            };
            if (!dirtyHint && !sameOrder(headMeta.pageOrder, pageIds)) prevMeta.pageOrder = headMeta.pageOrder;
            if (!dirtyHint && !sameOrder(headMeta.dbIds, dbIds)) prevMeta.dbIds = headMeta.dbIds;
            versions.put({ ...meta, undoDelta: { prevMeta, prevPages, prevDbs } }, meta.rev);
          } else {
            pagesStore.clear();
            dbsStore.clear();
            for (let i = 0; i < pageIds.length; i++) pagesStore.put(doc.pages[pageIds[i]], pageIds[i]);
            for (let i = 0; i < dbIds.length; i++) dbsStore.put(doc.dbs[dbIds[i]], dbIds[i]);
            state.delete("head");
            if (pageIds.length <= 400) versions.put({ ...meta, doc }, meta.rev);
            else versions.put({ ...meta, sharded: true }, meta.rev);
          }
          state.put(history, "history");
          state.put(meta.rev, "rev");
          state.put(nextHeadMeta, "head-meta");
          resolve(recoveredBase ? { rev: meta.rev, recoveredBase } : { rev: meta.rev });
        };
        hReq.onsuccess = () => {
          historyVal = Array.isArray(hReq.result) ? hReq.result : [];
        };
        const prepare = async () => {
          const stored = mReq.result;
          if (stored !== void 0 && (!isHeadMeta(stored) || stored.rev !== rev)) invalidLocal("\u7D22\u5F15");
          headMeta = stored ?? null;
          if (!headMeta && rev > 0) {
            const legacy = readLocalSnapshot(await request(state.get("head")));
            if (legacy.rev !== rev) invalidLocal("\u7D22\u5F15");
          }
          if (!isStoredMeta(doc) || !isStringArray(doc.favorites) || doc.schema !== 1) invalidLocal("\u4FDD\u5B58\u7D22\u5F15");
          if (headMeta && dirtyHint && headMeta.name === doc.name && headMeta.home === doc.home && same(headMeta.favorites, doc.favorites) && sameOrder(headMeta.pageOrder, pageIds) && sameOrder(headMeta.dbIds, dbIds) && inPlace(pageIds, doc.pages, previous?.pages, dirtyHint.changedPages, dirtyHint.prevPages, isStoredPage) && inPlace(dbIds, doc.dbs, previous?.dbs, dirtyHint.changedDbs, dirtyHint.prevDbs, isStoredDatabase)) return write();
          validateLocalDoc(doc);
          if (dirtyHint) {
            recoveredBase = clone(doc);
            doc = recoveredBase;
          }
          if (headMeta && (dirtyHint || previous)) {
            if (!previous) invalidLocal("\u4FDD\u5B58\u57FA\u7EBF");
            const priorPages = Object.keys(previous.pages), priorDbs = Object.keys(previous.dbs);
            if (dirtyHint || !sameOrder(headMeta.pageOrder, priorPages) || !sameOrder(headMeta.dbIds, priorDbs)) {
              const [oldPages, oldDbs] = await Promise.all([request(pagesStore.getAll()), request(dbsStore.getAll())]);
              const pages = readShards(oldPages, headMeta.pageOrder, isStoredPage, "\u9875\u9762");
              const dbs = readShards(oldDbs, headMeta.dbIds, isStoredDatabase, "\u6570\u636E\u5E93");
              if (priorPages.length !== oldPages.length || priorPages.some((id) => !has(pages, id)) || priorDbs.length !== oldDbs.length || priorDbs.some((id) => !has(dbs, id))) invalidLocal("\u4FDD\u5B58\u57FA\u7EBF");
              previous = { ...previous, pages, dbs };
              headMeta = { ...headMeta, pageOrder: Object.keys(pages), dbIds: Object.keys(dbs) };
            } else validateLocalDoc(previous);
          }
          dirtyHint = null;
          write();
        };
        mReq.onsuccess = () => {
          void prepare().catch((error) => {
            reject(error);
            if (!tx.error) tx.abort();
          });
        };
        hReq.onerror = () => reject(hReq.error);
        mReq.onerror = () => reject(mReq.error);
      };
      r.onerror = () => reject(r.error);
    });
    return (await Promise.all([op, end]))[0];
  }
  async draft(value, tab = this.tab, expected) {
    if (!this.local) return;
    if (!value && expected) {
      const tx = this.local.transaction("drafts", "readwrite");
      const end = finished(tx);
      const drafts = tx.objectStore("drafts");
      const read = drafts.get(tab);
      read.onsuccess = () => {
        if (same(read.result, expected)) drafts.delete(tab);
      };
      return end;
    }
    return putLocal(
      this.local,
      "drafts",
      tab,
      value ? { ...value, tab, time: Date.now(), private: this.private } : null
    );
  }
  async drafts() {
    if (!this.local) return [];
    const all = await request(this.local.transaction("drafts").objectStore("drafts").getAll());
    if (!Array.isArray(all)) return [];
    return all.filter(
      (x) => isRecord(x) && x.private === this.private && typeof x.tab === "string" && x.tab !== this.tab && typeof x.time === "number"
    ).sort((a, b) => b.time - a.time);
  }
  async upload(file, progress, signal) {
    if (!isBlob(file)) throw Error("\u65E0\u6548\u7684\u6587\u4EF6\u5BF9\u8C61");
    if (this.config.team && !this.config.upload) throw Error("\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
    if (this.config.maxFile && file.size > this.config.maxFile) {
      throw Error("\u90E8\u7F72\u8005\u8BBE\u7F6E\u7684\u6587\u4EF6\u4E0A\u9650\u4E3A " + Math.round(this.config.maxFile / 1048576) + " MB");
    }
    if (!file.size) throw Error("\u6587\u4EF6\u4E3A\u7A7A");
    let target = file;
    const fileName = "name" in target && typeof target.name === "string" ? target.name : "";
    if ((!target.type || target.type === "application/octet-stream") && fileName) {
      const extension = fileName.split(".").at(-1)?.toLowerCase() || "";
      const type = (/* @__PURE__ */ new Map([
        ["png", "image/png"],
        ["jpg", "image/jpeg"],
        ["jpeg", "image/jpeg"],
        ["avif", "image/avif"],
        ["webp", "image/webp"],
        ["gif", "image/gif"],
        ["mp4", "video/mp4"],
        ["m4v", "video/mp4"],
        ["mov", "video/quicktime"],
        ["webm", "video/webm"],
        ["ogv", "video/ogg"],
        ["mp3", "audio/mpeg"],
        ["m4a", "audio/mp4"],
        ["aac", "audio/aac"],
        ["wav", "audio/wav"],
        ["ogg", "audio/ogg"],
        ["flac", "audio/flac"]
      ])).get(extension);
      if (type) {
        const lastModified = "lastModified" in target && typeof target.lastModified === "number" ? target.lastModified : Date.now();
        target = new File([target], fileName, { type, lastModified });
      }
    }
    let asset;
    if (this.private) {
      asset = await upload(target, progress, signal, this.config.partBytes, this.config.team);
    } else {
      asset = uid();
      await putLocal(this.requireLocal(), "assets", asset, target, signal);
      progress?.(1);
    }
    return { asset, name: fileName || "\u6587\u4EF6", mime: target.type || "application/octet-stream", size: target.size };
  }
  // A prior import may have lost access to an unreferenced upload. Recheck
  // it in the current workspace, without transferring the file a second time.
  async hasUpload(key, size, signal) {
    if (!ASSET_ID_RE.test(key) || size <= 0) return false;
    checkUpload(signal);
    if (!this.private) {
      const blob = await this.readStore("assets", key);
      return isBlob(blob) && blob.size === size;
    }
    const r = await fetch(prefix() + "/api/assets/" + key, {
      method: "HEAD",
      cache: "no-store",
      headers,
      signal
    });
    if (r.status === 401) {
      notifyLoginRequired();
      throw Error("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55");
    }
    return r.ok && Number(r.headers.get("content-length")) === size;
  }
  async blob(key, signal) {
    if (signal?.aborted) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
    if (typeof key !== "string" || !ASSET_ID_RE.test(key)) throw Error("\u9644\u4EF6\u7F16\u53F7\u65E0\u6548");
    let blob;
    if (this.private) {
      const r = await fetch(prefix() + "/api/assets/" + key, { headers, signal });
      if (r.status === 401) {
        notifyLoginRequired();
        throw Error("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55");
      }
      if (r.status === 403) throw Error("\u6CA1\u6709\u6267\u884C\u6B64\u64CD\u4F5C\u7684\u6743\u9650 (403)");
      if (r.status === 404) throw Error("\u627E\u4E0D\u5230\u9644\u4EF6");
      if (!r.ok) throw Error("\u8BFB\u53D6\u6216\u4FDD\u5B58\u5931\u8D25 (" + r.status + ")");
      blob = await r.blob();
    } else {
      blob = await this.readStore("assets", key);
    }
    if (signal?.aborted) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
    if (!isBlob(blob)) throw Error("\u627E\u4E0D\u5230\u9644\u4EF6");
    return blob;
  }
  async url(media) {
    if (!media) return "";
    if (media.url) return safeURL(media.url);
    const key = media.asset;
    if (typeof key !== "string" || !ASSET_ID_RE.test(key)) return "";
    if (this.private) return prefix() + "/api/assets/" + key;
    let pending = this.urls.get(key);
    if (!pending) {
      pending = this.blob(key).then((blob) => URL.createObjectURL(blob)).catch((e) => {
        this.urls.delete(key);
        throw e;
      });
      this.urls.set(key, pending);
    }
    return pending;
  }
  release() {
    for (const promise of this.urls.values()) promise.then((x) => URL.revokeObjectURL(x)).catch(() => {
    });
    this.urls.clear();
  }
  async backup(doc, progress) {
    const refs = collectMedia(doc);
    const parts = [];
    const media = [];
    for (const [key, items] of refs) {
      progress?.(parts.length, refs.size);
      const blob = await this.blob(key);
      parts.push(blob);
      media.push({ key, size: blob.size, name: items[0].name, mime: items[0].mime });
    }
    const meta = new Blob([JSON.stringify({ format: "inkstone-v1", doc, media })]);
    const header = "INKSTONE1\n" + String(meta.size).padStart(10, "0") + "\n";
    return new Blob([header, meta, ...parts], { type: "application/octet-stream" });
  }
  // Preparing a preview must never write a blob, even if the final entry is invalid.
  async prepareBackup(file, signal, localize) {
    return validateInkEnvelope(file, this.config, signal, localize);
  }
  async saveBackup(plan, progress, signal, check) {
    if (!isRecord(plan) || !isRecord(plan.doc) || !Array.isArray(plan.files)) {
      throw Error("\u5907\u4EFD\u89E3\u6790\u7ED3\u679C\u65E0\u6548");
    }
    const { doc, files } = plan;
    const refs = collectMedia(doc);
    const saved = /* @__PURE__ */ new Map();
    const keys = new Set(files.map((entry) => entry.key));
    for (const key of refs.keys()) if (!keys.has(key)) throw Error("\u9644\u4EF6\u5217\u8868\u4E0D\u5B8C\u6574");
    for (const [i, { key, file }] of files.entries()) {
      checkUpload(signal);
      check?.();
      progress?.(i, files.length, file.name, 0);
      checkUpload(signal);
      const result = await this.upload(file, (n) => progress?.(i, files.length, file.name, n), signal);
      checkUpload(signal);
      if (!isRecord(result) || !isSafeIdentifier(result.asset)) throw Error("\u9644\u4EF6\u672A\u4FDD\u5B58");
      saved.set(key, result.asset);
    }
    checkUpload(signal);
    check?.();
    for (const [key, items] of refs) {
      const nextAsset = saved.get(key);
      if (!nextAsset) throw Error("\u9644\u4EF6\u672A\u4FDD\u5B58");
      for (const item of items) item.asset = nextAsset;
    }
    completeLegacyBackup(doc);
    return doc;
  }
  async importBackup(file, progress, signal) {
    return this.saveBackup(await this.prepareBackup(file, signal), progress, signal);
  }
}
function workspaceDelta(previous, doc) {
  const delta = {};
  if (previous.home !== doc.home && !same(previous.home, doc.home)) delta.home = doc.home;
  if (previous.name !== doc.name && !same(previous.name, doc.name)) delta.name = doc.name;
  if (previous.favorites !== doc.favorites && !same(previous.favorites, doc.favorites)) delta.favorites = doc.favorites;
  const pageChanges = {};
  const prevPages = previous.pages;
  const nextPages = doc.pages;
  const prevPageKeys = Object.keys(prevPages);
  const nextPageKeys = Object.keys(nextPages);
  for (let i = 0; i < prevPageKeys.length; i++) {
    const id = prevPageKeys[i];
    if (!FORBIDDEN_KEYS.has(id) && !has(nextPages, id)) pageChanges[id] = null;
  }
  for (let i = 0; i < nextPageKeys.length; i++) {
    const id = nextPageKeys[i];
    if (FORBIDDEN_KEYS.has(id)) continue;
    const next = nextPages[id];
    const prev = prevPages[id];
    if (prev !== next && !same(prev, next)) pageChanges[id] = next;
  }
  if (Object.keys(pageChanges).length) delta.pages = pageChanges;
  let orderSame = prevPageKeys.length === nextPageKeys.length;
  if (orderSame) {
    for (let i = 0; i < prevPageKeys.length; i++) {
      if (prevPageKeys[i] !== nextPageKeys[i]) {
        orderSame = false;
        break;
      }
    }
  }
  if (!orderSame) delta.page_order = nextPageKeys;
  const dbChanges = {};
  const prevDbs = previous.dbs;
  const nextDbs = doc.dbs;
  const prevDbKeys = Object.keys(prevDbs);
  const nextDbKeys = Object.keys(nextDbs);
  for (let i = 0; i < prevDbKeys.length; i++) {
    const id = prevDbKeys[i];
    if (!FORBIDDEN_KEYS.has(id) && !has(nextDbs, id)) dbChanges[id] = null;
  }
  for (let i = 0; i < nextDbKeys.length; i++) {
    const id = nextDbKeys[i];
    if (FORBIDDEN_KEYS.has(id)) continue;
    const next = nextDbs[id];
    const prev = prevDbs[id];
    if (prev !== next && !same(prev, next)) dbChanges[id] = next;
  }
  if (Object.keys(dbChanges).length) delta.dbs = dbChanges;
  return delta;
}
function collectMedia(doc) {
  const refs = /* @__PURE__ */ new Map();
  const visiting = /* @__PURE__ */ new Set();
  function walk(obj) {
    if (!obj || typeof obj !== "object") return;
    if (visiting.has(obj)) return;
    visiting.add(obj);
    try {
      if (Array.isArray(obj)) {
        for (const item of obj) walk(item);
        return;
      }
      const record = obj;
      if (Object.hasOwn(record, "asset") && typeof record.asset === "string" && record.asset.length > 0) {
        const list = refs.get(record.asset) || [];
        list.push(record);
        refs.set(record.asset, list);
      }
      for (const child of Object.values(record)) walk(child);
    } finally {
      visiting.delete(obj);
    }
  }
  walk(doc);
  return refs;
}
const isStringArray = (x) => Array.isArray(x) && x.every((id) => typeof id === "string");
const isIdRecordArray = (x) => Array.isArray(x) && x.every((y) => isRecord(y) && typeof y.id === "string");
function collapseMergedLanes(before, merged) {
  const hasLanes = (b) => typeof b.columns === "string" && !!b.columns;
  const mask = (items) => {
    const groups = /* @__PURE__ */ new Map();
    for (const b of items) {
      if (!hasLanes(b)) continue;
      for (let depth = 0; depth < MAX_LEVELS; depth++) {
        const level = levelOf(b, depth);
        if (!level) break;
        groups.set(level.id, (groups.get(level.id) || 0) | 1 << level.side);
      }
    }
    return groups;
  };
  const prior = mask(before);
  if (!prior.size) return;
  const collapsed = /* @__PURE__ */ new Set();
  for (const [id, current] of mask(merged)) {
    const old = prior.get(id) || 0;
    if ((old & old - 1) !== 0 && (current & current - 1) === 0) collapsed.add(id);
  }
  if (!collapsed.size) return;
  for (const b of merged) {
    if (!hasLanes(b)) continue;
    for (let depth = MAX_LEVELS - 1; depth >= 0; depth--) {
      const slot = levelOf(b, depth);
      if (slot && collapsed.has(slot.id)) removeLevel(b, depth);
    }
  }
}
function sameTableGrid(a, b, c) {
  if (!Array.isArray(a) || !a.length || !isStringArray(a[0]) || !a[0].length) return false;
  const width = a[0].length;
  return [a, b, c].every((grid) => Array.isArray(grid) && grid.length === a.length && grid.every((row) => isStringArray(row) && row.length === width));
}
function completeMergeOrder(preferred, extra, kept) {
  const head = { id: "" };
  const first = /* @__PURE__ */ new Map();
  let tail = head;
  for (const id of preferred) {
    tail = tail.next = { id };
    if (!first.has(id)) first.set(id, tail);
  }
  let previous = head;
  for (const id of extra) {
    const found = first.get(id);
    if (found) previous = found;
    else if (kept && !kept(id)) previous = head;
    else {
      const entry = { id, next: previous.next };
      previous.next = entry;
      previous = entry;
      first.set(id, entry);
    }
  }
  const order = [];
  for (let item = head.next; item; item = item.next) order.push(item.id);
  return order;
}
function mergeChanges(base, mine, theirs) {
  const conflicts = [];
  function merge(a, b, c, path) {
    if (same(b, c) || same(a, c)) return clone(b);
    if (same(a, b)) return clone(c);
    const leafKey = path.at(-1) || "";
    if (["updated", "seq"].includes(leafKey) && typeof b === "number" && typeof c === "number") {
      return Math.max(b, c);
    }
    if (["order", "templates", "favorites", "hidden", "columnOrder"].includes(leafKey) && isStringArray(a) && isStringArray(b) && isStringArray(c)) {
      const baseSet = new Set(a);
      const localSet = new Set(b);
      const remoteSet = new Set(c);
      const kept = (id) => !baseSet.has(id) || localSet.has(id) && remoteSet.has(id);
      const shared = (x) => x.filter((id) => baseSet.has(id) && kept(id));
      const original = shared(a), local = shared(b), remote = shared(c);
      const localMoved = !same(original, local);
      const remoteMoved = !same(original, remote);
      if (localMoved && remoteMoved && !same(local, remote)) conflicts.push(path.join("."));
      return completeMergeOrder((localMoved ? b : c).filter(kept), localMoved ? c : b, kept);
    }
    if (isRecord(a) && isRecord(b) && isRecord(c)) {
      if (path.at(-2) === "props" && [a, b, c].every((v) => typeof v.start === "string" && (!has(v, "end") || typeof v.end === "string") && Object.keys(v).every((k) => k === "start" || k === "end"))) {
        conflicts.push(path.join("."));
        return clone(b);
      }
      const out = /* @__PURE__ */ Object.create(null);
      const table = path.at(-3) === "blocks" && path.at(-2) === "items" && a.type === "table" && b.type === "table" && c.type === "table";
      for (const k of /* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)])) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        if (table && k === "cells" && same(a.merges ?? [], b.merges ?? []) && same(a.merges ?? [], c.merges ?? []) && sameTableGrid(a.cells, b.cells, c.cells)) {
          const left = b.cells, right = c.cells;
          out.cells = a.cells.map((row, y) => row.map((value, x) => merge(value, left[y][x], right[y][x], [...path, "cells", String(y), String(x)])));
          continue;
        }
        const v = merge(has(a, k) ? a[k] : void 0, has(b, k) ? b[k] : void 0, has(c, k) ? c[k] : void 0, [...path, k]);
        if (v !== void 0) out[k] = v;
      }
      return out;
    }
    if (isIdRecordArray(a) && isIdRecordArray(b) && isIdRecordArray(c)) {
      const index = (x) => {
        const map = /* @__PURE__ */ Object.create(null);
        for (const y of x) {
          if (!FORBIDDEN_KEYS.has(y.id)) map[y.id] = y;
        }
        return map;
      };
      const byId = merge(index(a), index(b), index(c), [...path, "items"]);
      const ids = (x) => x.map((y) => y.id).filter((id) => has(byId, id));
      const orig = ids(a);
      const local = ids(b);
      const remote = ids(c);
      let arr = orig;
      if (orig.length !== local.length || orig.length !== remote.length || orig.some((id, i) => id !== local[i] || id !== remote[i])) {
        const originalIds = new Set(orig);
        const sharedLocal = local.filter((id) => originalIds.has(id));
        const sharedRemote = remote.filter((id) => originalIds.has(id));
        const localMoved = !same(orig, sharedLocal);
        const remoteMoved = !same(orig, sharedRemote);
        if (localMoved && remoteMoved && !same(sharedLocal, sharedRemote)) conflicts.push(path.join("."));
        arr = localMoved ? completeMergeOrder(local, remote) : completeMergeOrder(remote, local);
      }
      const ordered = arr.map((id) => byId[id]);
      if (leafKey === "blocks") collapseMergedLanes(a, ordered);
      return ordered;
    }
    conflicts.push(path.join("."));
    return clone(b);
  }
  const doc = merge(base, mine, theirs, []);
  for (const db of Object.values(doc.dbs || {})) {
    const remote = new Set(theirs.dbs?.[db.id]?.order || []);
    const used = /* @__PURE__ */ new Set();
    for (const id of [...db.order.filter((x) => remote.has(x)), ...db.order.filter((x) => !remote.has(x))]) {
      const p = doc.pages[id];
      if (!p) continue;
      if (used.has(p.num)) p.num = ++db.seq;
      used.add(p.num);
    }
  }
  return { doc, conflicts };
}
export {NotebookStore, cancelUpload, collectMedia, mergeChanges, validateInkEnvelope, validateLocalDoc, workspaceDelta}
