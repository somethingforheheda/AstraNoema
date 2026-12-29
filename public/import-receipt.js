// Auto-generated from web/import-receipt.ts by ops/web-build.ts. Do not edit directly.
import {uid} from './model.js'
const retention = 30 * 864e5;
const maxReceipts = 20;
const validId = (v) => typeof v === "string" && /^[a-z0-9]{1,80}$/i.test(v);
const validHash = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function validReceipt(value) {
  if (!value || typeof value !== "object") return false;
  const r = value;
  return r.version === 1 && validHash(r.fingerprint) && validId(r.attempt) && validId(r.stamp) && validId(r.root) && (r.phase === "preparing" || r.phase === "submitted" || r.phase === "committed") && Number.isSafeInteger(r.at) && [r.source, r.mapping, r.output].every((v) => v === void 0 || validHash(v)) && typeof r.completed === "number" && Number.isSafeInteger(r.completed) && r.completed >= 0 && r.completed < 65535;
}
function abort() {
  throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
}
const enc = new TextEncoder();
async function hash(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
function receiptDigest(value) {
  return hash(enc.encode(JSON.stringify(value)));
}
async function importFingerprint(kind, files, signal, progress) {
  if (!globalThis.crypto?.subtle || !files.length) return;
  const list = [], step = 4 * 1024 * 1024;
  for (const [i, file] of files.entries()) {
    if (signal?.aborted) abort();
    const parts = [];
    for (let start = 0; start < file.size; start += step) {
      if (signal?.aborted) abort();
      const end = Math.min(start + step, file.size);
      parts.push(await hash(await file.slice(start, end).arrayBuffer()));
      progress?.(i, files.length, file.name, end / file.size);
    }
    const path = kind === "zip" || kind === "csv" ? "" : kind === "folder" ? file.webkitRelativePath || file.name : file.name;
    list.push(await hash(enc.encode(JSON.stringify([path, file.size, parts]))));
  }
  if (signal?.aborted) abort();
  return hash(enc.encode(JSON.stringify([1, kind, list.sort()])));
}
const range = (prefix) => IDBKeyRange.bound(prefix, prefix + "\uFFFF");
const busy = () => new Error("\u53E6\u4E00\u7A97\u53E3\u66F4\u65B0\u4E86\u5BFC\u5165\u8FDB\u5EA6\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u6587\u4EF6\u67E5\u770B\u6700\u65B0\u72B6\u6001");
class ImportReceipt {
  prefix;
  header;
  assets;
  current;
  related;
  source;
  context;
  fingerprint;
  constructor(context, fingerprint, source) {
    this.context = context;
    this.fingerprint = fingerprint;
    if (source !== void 0 && !validHash(source)) throw Error("\u65E0\u6CD5\u6838\u5BF9\u5BFC\u5165\u6765\u6E90");
    this.source = source;
    this.prefix = context.scope + "\0import-v1\0";
    this.header = this.prefix + "m\0" + fingerprint;
    this.assets = this.prefix + "a\0" + fingerprint + "\0";
  }
  get previous() {
    return this.current;
  }
  get sameName() {
    return this.related;
  }
  check() {
    if (!this.context.active()) abort();
  }
  run(mode, key, use) {
    this.check();
    const c = this.context;
    return new Promise((resolve, reject) => {
      const tx = c.db.transaction(c.store, mode), table = tx.objectStore(c.store);
      const request = table.get(key);
      let value;
      tx.onabort = () => reject(tx.error || new Error("\u5BFC\u5165\u8FDB\u5EA6\u672A\u80FD\u4FDD\u5B58\uFF0C\u8BF7\u68C0\u67E5\u6D4F\u89C8\u5668\u5B58\u50A8"));
      tx.oncomplete = () => {
        try {
          this.check();
          resolve(value);
        } catch (e) {
          reject(e);
        }
      };
      request.onsuccess = () => {
        try {
          this.check();
          value = use(request.result, table);
        } catch (e) {
          reject(e);
          tx.abort();
        }
      };
    });
  }
  async read() {
    this.current = await this.run("readwrite", this.header, (raw, table) => {
      const all = table.getAll(range(this.prefix + "m\0"));
      all.onsuccess = () => {
        if (!this.context.active()) {
          table.transaction.abort();
          return;
        }
        const rows = all.result.filter(validReceipt).sort((a, b) => b.at - a.at);
        for (const [i, r] of rows.entries()) {
          if (Date.now() - r.at <= retention && (i < maxReceipts || r.fingerprint === this.fingerprint)) {
            if (!this.related && this.source && r.source === this.source && r.fingerprint !== this.fingerprint && r.phase !== "preparing") this.related = r;
            continue;
          }
          table.delete(this.prefix + "m\0" + r.fingerprint);
          table.delete(range(this.prefix + "a\0" + r.fingerprint + "\0"));
        }
      };
      if (raw === void 0) return;
      if (!validReceipt(raw) || raw.fingerprint !== this.fingerprint) throw Error("\u65E0\u6CD5\u6838\u5BF9\u672C\u5730\u5BFC\u5165\u56DE\u6267");
      return Date.now() - raw.at <= retention ? raw : void 0;
    });
  }
  async advance(phase, root, asset, fresh = false, targets, proof) {
    this.current = await this.run("readwrite", this.header, (raw, table) => {
      const prior = this.current;
      if (prior ? !validReceipt(raw) || raw.stamp !== prior.stamp : raw !== void 0) throw busy();
      if (!fresh && prior?.phase !== (phase === "committed" ? "submitted" : "preparing")) throw busy();
      if (fresh) table.delete(range(this.assets));
      const next = {
        version: 1,
        fingerprint: this.fingerprint,
        attempt: fresh || !prior ? uid() : prior.attempt,
        stamp: uid(),
        phase,
        root,
        at: Date.now(),
        completed: fresh ? 0 : prior?.completed || 0
      };
      if (this.source) next.source = this.source;
      for (const key of ["mapping", "output"]) {
        const value = proof?.[key] || (!fresh ? prior?.[key] : void 0);
        if (value !== void 0) {
          if (!validHash(value)) throw Error("\u65E0\u6CD5\u6838\u5BF9\u5BFC\u5165\u6458\u8981");
          next[key] = value;
        }
      }
      if (targets) table.put({ attempt: next.attempt, ids: targets }, this.assets + "pages");
      if (asset) {
        const req = table.get(asset.key);
        req.onsuccess = () => {
          if (!this.context.active()) {
            table.transaction.abort();
            return;
          }
          if (!req.result) next.completed++;
          table.put(asset.item, asset.key);
          table.put(next, this.header);
        };
      } else table.put(next, this.header);
      return next;
    });
  }
  async prepare(root, proof) {
    await this.advance("preparing", root, void 0, !!proof || this.current?.phase !== "preparing", void 0, proof);
  }
  async submitted(targets = []) {
    await this.advance("submitted", this.current.root, void 0, false, targets);
  }
  async targets() {
    return this.run("readonly", this.assets + "pages", (raw) => {
      const stored = raw;
      if (!stored || stored.attempt !== this.current?.attempt || !Array.isArray(stored.ids) || !stored.ids.every(validId)) return [];
      return stored.ids;
    });
  }
  async committed() {
    try {
      await this.advance("committed", this.current.root);
    } catch {
    }
  }
  async upload(path, file, exists, send) {
    const key = this.assets + await hash(enc.encode(JSON.stringify([path, file.type, file.size])));
    const cached = await this.run("readonly", key, (raw) => raw);
    if (cached && cached.size === file.size && validId(cached.asset) && await exists(cached.asset)) {
      this.check();
      return { asset: cached.asset };
    }
    this.check();
    const result = await send();
    await this.advance("preparing", this.current.root, { key, item: { asset: result.asset, size: file.size } });
    return result;
  }
  async exclusive(task) {
    this.check();
    if (!globalThis.navigator?.locks) return task();
    await navigator.locks.request(this.header, { ifAvailable: true }, async (lock) => {
      if (!lock) throw busy();
      this.check();
      await task();
    });
  }
}
async function openReceipt(context, fingerprint, source) {
  if (!context || !fingerprint) return;
  const receipt = new ImportReceipt(context, fingerprint, source);
  await receipt.read();
  return receipt;
}
export {ImportReceipt, importFingerprint, openReceipt, receiptDigest}
