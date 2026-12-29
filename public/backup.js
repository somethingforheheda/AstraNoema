// Auto-generated from web/backup.ts by ops/web-build.ts. Do not edit directly.
const original = (zh) => zh;
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
const SHA256_HEX = /^[a-f0-9]{64}$/i;
const FORBIDDEN_KEYS = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const MIME_RE = /^[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)(?:\s*;[^\u0000-\u001f\u007f]*)?$/i;
class TransferError extends Error {
  kind;
  status;
  retryable;
  abort;
  constructor(kind, message, opts) {
    super(message);
    this.name = kind === "abort" ? "AbortError" : "TransferError";
    this.kind = kind;
    this.status = opts?.status;
    this.retryable = Boolean(opts?.retryable);
    this.abort = kind === "abort";
    if (opts && "cause" in opts) this.cause = opts.cause;
  }
}
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isBlob = (v) => v instanceof Blob && Number.isSafeInteger(v.size) && v.size >= 0;
const isSafeIdentifier = (v) => typeof v === "string" && SAFE_ID_RE.test(v) && !FORBIDDEN_KEYS.has(v);
const isValidMime = (v) => {
  const t = v.trim();
  return t.length > 0 && t.length <= 255 && MIME_RE.test(t);
};
const stopAborted = (signal) => {
  if (signal?.aborted) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
};
const isSimpleName = (n) => {
  if (typeof n !== "string") return false;
  const c = n.normalize("NFC").trim();
  return c.length > 0 && c.length <= 255 && c !== "." && c !== ".." && !/[/\\\u0000-\u001f\u007f]/.test(c);
};
function hasForbiddenProtoKey(value) {
  const visiting = /* @__PURE__ */ new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return false;
    if (visiting.has(node)) return false;
    visiting.add(node);
    try {
      if (Array.isArray(node)) {
        for (const item of node) {
          if (walk(item)) return true;
        }
        return false;
      }
      const obj = node;
      for (const k of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(k)) return true;
        if (walk(obj[k])) return true;
      }
      return false;
    } finally {
      visiting.delete(node);
    }
  };
  return walk(value);
}
function stripForbiddenProtoKeys(value) {
  const visiting = /* @__PURE__ */ new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (visiting.has(node)) return;
    visiting.add(node);
    try {
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const obj = node;
      for (const k of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(k)) delete obj[k];
        else walk(obj[k]);
      }
    } finally {
      visiting.delete(node);
    }
  };
  walk(value);
  return value;
}
async function sha256Hex(buf, L = original) {
  if (!globalThis.crypto?.subtle)
    throw new TransferError(
      "corrupt-source",
      L("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301 SHA-256 \u6821\u9A8C", "SHA-256 verification is unavailable")
    );
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", buf)),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
}
function collectAssetKeys(doc, L = original) {
  const keys = /* @__PURE__ */ new Set();
  const visiting = /* @__PURE__ */ new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (visiting.has(node)) return;
    visiting.add(node);
    try {
      if (Array.isArray(node)) {
        for (const x of node) walk(x);
        return;
      }
      const o = node;
      if (Object.hasOwn(o, "asset") && o.asset != null && o.asset !== "") {
        if (!isSafeIdentifier(o.asset))
          throw new TransferError("corrupt-source", L("\u5DE5\u4F5C\u533A\u9644\u4EF6\u5F15\u7528\u683C\u5F0F\u65E0\u6548", "Invalid attachment reference"));
        keys.add(o.asset);
      }
      for (const v of Object.values(o)) walk(v);
    } finally {
      visiting.delete(node);
    }
  };
  walk(doc);
  return keys;
}
const positiveCap = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
async function readInkEnvelope(validateDoc, file, config = {}, signal, L = original) {
  stopAborted(signal);
  if (!isBlob(file) || file.size < 21)
    throw new TransferError(
      "corrupt-source",
      L("\u8BF7\u4F7F\u7528\u661F\u5FF5\u7B14\u8BB0\u5BFC\u51FA\u7684 .ink \u5907\u4EFD", "Choose a valid .ink backup")
    );
  let header;
  try {
    const headerBuf = await file.slice(0, 21).arrayBuffer();
    if (headerBuf.byteLength !== 21)
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u6587\u4EF6\u65E0\u6548\u6216\u5DF2\u622A\u65AD", "Backup file is invalid or truncated"));
    header = utf8Fatal.decode(headerBuf);
  } catch (cause) {
    if (cause instanceof TransferError) throw cause;
    throw new TransferError(
      "corrupt-source",
      L("\u8BF7\u4F7F\u7528\u661F\u5FF5\u7B14\u8BB0\u5BFC\u51FA\u7684 .ink \u5907\u4EFD", "Choose a valid .ink backup"),
      { cause }
    );
  }
  stopAborted(signal);
  if (!/^INKSTONE1\n\d{10}\n$/.test(header))
    throw new TransferError(
      "corrupt-source",
      L("\u8BF7\u4F7F\u7528\u661F\u5FF5\u7B14\u8BB0\u5BFC\u51FA\u7684 .ink \u5907\u4EFD", "Choose a valid .ink backup")
    );
  const len = Number(header.slice(10, 20));
  if (!Number.isSafeInteger(len) || len < 2 || len > file.size - 21)
    throw new TransferError(
      "corrupt-source",
      L("\u5907\u4EFD\u6587\u4EF6\u65E0\u6548\u6216\u5DF2\u622A\u65AD", "Backup file is invalid or truncated")
    );
  const maxDocument = positiveCap(config.maxDocument);
  const maxFile = positiveCap(config.maxFile);
  if (maxDocument && len > maxDocument + 2097152)
    throw new TransferError("limit", L("\u5907\u4EFD\u6587\u4EF6\u65E0\u6548\u6216\u8FC7\u5927", "Backup exceeds size limit"));
  let metaText, payload;
  try {
    const metaBuf = await file.slice(21, 21 + len).arrayBuffer();
    if (metaBuf.byteLength !== len)
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u6587\u4EF6\u65E0\u6548\u6216\u5DF2\u622A\u65AD", "Backup file is invalid or truncated"));
    metaText = utf8Fatal.decode(metaBuf);
  } catch (cause) {
    if (cause instanceof TransferError) throw cause;
    throw new TransferError(
      "corrupt-source",
      L("\u5907\u4EFD\u5143\u6570\u636E\u7F16\u7801\u635F\u574F\uFF0C\u65E0\u6CD5\u89E3\u6790", "Backup metadata is not valid UTF-8"),
      { cause }
    );
  }
  stopAborted(signal);
  try {
    payload = JSON.parse(metaText);
  } catch (cause) {
    throw new TransferError(
      "corrupt-source",
      L("\u5907\u4EFD\u5143\u6570\u636E JSON \u5DF2\u635F\u574F\uFF0C\u65E0\u6CD5\u5BFC\u5165", "Backup metadata JSON is corrupted"),
      { cause }
    );
  }
  if (hasForbiddenProtoKey(payload)) {
    throw new TransferError(
      "corrupt-source",
      L("\u5907\u4EFD\u5305\u542B\u975E\u6CD5\u539F\u578B\u952E\uFF0C\u5DF2\u62D2\u7EDD\u5BFC\u5165", "Backup contains forbidden prototype keys")
    );
  }
  if (!isRecord(payload) || payload.format !== "inkstone-v1" || !Array.isArray(payload.media) || !isRecord(payload.doc) || !isRecord(payload.doc.pages) || !isRecord(payload.doc.dbs)) {
    throw new TransferError("corrupt-source", L("\u5907\u4EFD\u683C\u5F0F\u65E0\u6548", "Invalid backup format"));
  }
  const doc = validateDoc(payload.doc);
  if (maxDocument && new Blob([JSON.stringify(payload.doc)]).size > maxDocument)
    throw new TransferError("limit", L("\u5907\u4EFD\u4E2D\u7684\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Backup workspace exceeds size limit"));
  const refs = collectAssetKeys(payload.doc, L), seen = /* @__PURE__ */ new Set();
  const files = [];
  let offset = 21 + len;
  for (const item of payload.media) {
    stopAborted(signal);
    if (!isRecord(item) || !isSafeIdentifier(item.key) || seen.has(item.key) || !refs.delete(item.key))
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u9644\u4EF6\u5217\u8868\u65E0\u6548", "Invalid backup attachment list"));
    seen.add(item.key);
    const size = item.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > file.size - offset)
      throw new TransferError(
        "corrupt-source",
        L("\u5907\u4EFD\u9644\u4EF6\u5927\u5C0F\u65E0\u6548\u6216\u6587\u4EF6\u5DF2\u622A\u65AD", "Invalid attachment size or truncated backup")
      );
    if (maxFile && size > maxFile)
      throw new TransferError(
        "limit",
        L("\u5907\u4EFD\u4E2D\u7684\u9644\u4EF6\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Backup attachment exceeds max file size")
      );
    if (item.name != null && (typeof item.name !== "string" || item.name.trim() !== "" && !isSimpleName(item.name)))
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u9644\u4EF6\u6587\u4EF6\u540D\u65E0\u6548", "Invalid attachment filename"));
    if (item.mime != null && (typeof item.mime !== "string" || item.mime.trim() !== "" && !isValidMime(item.mime)))
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u9644\u4EF6 MIME \u7C7B\u578B\u65E0\u6548", "Invalid attachment MIME type"));
    const hasSha256 = item.sha256 != null;
    const hasHash = item.hash != null;
    if (hasSha256 && hasHash) {
      if (typeof item.sha256 !== "string" || typeof item.hash !== "string" || item.sha256.toLowerCase() !== item.hash.toLowerCase()) {
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u9644\u4EF6\u54C8\u5E0C\u58F0\u660E\u51B2\u7A81\uFF1A", "Conflicting backup attachment hash claims: ") + item.key
        );
      }
    }
    const hash = item.sha256 ?? item.hash;
    if (hash != null) {
      if (typeof hash !== "string" || !SHA256_HEX.test(hash))
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u9644\u4EF6\u54C8\u5E0C\u58F0\u660E\u683C\u5F0F\u65E0\u6548", "Invalid attachment hash format")
        );
      const sliceBuf = await file.slice(offset, offset + size).arrayBuffer();
      stopAborted(signal);
      if (sliceBuf.byteLength !== size)
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u9644\u4EF6\u8BFB\u53D6\u4E0D\u5B8C\u6574\u6216\u6587\u4EF6\u5DF2\u622A\u65AD", "Incomplete backup attachment read")
        );
      const actual = await sha256Hex(sliceBuf, L);
      stopAborted(signal);
      if (actual !== hash.toLowerCase())
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u9644\u4EF6\u6821\u9A8C\u54C8\u5E0C\u4E0D\u5339\u914D\uFF1A", "Backup attachment hash mismatch: ") + item.key
        );
    }
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : L("\u9644\u4EF6", "Attachment");
    const type = typeof item.mime === "string" ? item.mime : "";
    files.push({ key: item.key, file: new File([file.slice(offset, offset + size)], name, { type }) });
    offset += size;
  }
  if (refs.size > 0 || offset !== file.size)
    throw new TransferError(
      "corrupt-source",
      L("\u5907\u4EFD\u9644\u4EF6\u5217\u8868\u4E0D\u5B8C\u6574\u6216\u6587\u4EF6\u5DF2\u635F\u574F", "Backup attachment list is incomplete or corrupted")
    );
  if (payload.media.length > 0 && config.team && !config.upload)
    throw new TransferError("permission", "\u6B64\u9875\u9762\u672A\u5F00\u653E\u9644\u4EF6\u4E0A\u4F20");
  return {
    doc,
    files,
    mediaCount: payload.media.length,
    mediaBytes: file.size - 21 - len
  };
}
export {FORBIDDEN_KEYS, SHA256_HEX, TransferError, collectAssetKeys, hasForbiddenProtoKey, isBlob, isRecord, isSafeIdentifier, isSimpleName, isValidMime, readInkEnvelope, sha256Hex, stopAborted, stripForbiddenProtoKeys}
