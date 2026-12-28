// Auto-generated from web/transfer-checks.ts by ops/web-build.ts. Do not edit directly.
import {filePath} from './archive.js'
import {archiveRecordIndex} from './migration.js'
import {L} from './ui.js'
import {validateDoc, clone, has, safeURL, pages, block, escapeText} from './model.js'
import {TransferError, stopAborted, isRecord, isBlob, isSafeIdentifier, isSimpleName, isValidMime, hasForbiddenProtoKey, stripForbiddenProtoKeys, sha256Hex, SHA256_HEX, FORBIDDEN_KEYS} from './backup.js'
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
const DEFAULT_TEXT_MAX = 32 * 1024 * 1024;
const MAX_MANIFEST = 4 * 1024 * 1024;
const ASSET_KEY = /^[a-z0-9]{10,80}$/i;
const MEDIA_TYPES = /* @__PURE__ */ new Set(["image", "video", "audio", "file"]);
const MANIFEST_NAMES = /* @__PURE__ */ new Set(["boundless-layout.json", "inkstone-layout.json"]);
const MANIFEST_FORMATS = /* @__PURE__ */ new Set(["boundless-layout-v1", "inkstone-layout-v1"]);
const isAssetKey = (v) => typeof v === "string" && ASSET_KEY.test(v);
const isAbort = (e) => !!e && typeof e === "object" && (e.name === "AbortError" || e instanceof TransferError && e.abort);
const isResponseLike = (v) => isRecord(v) && typeof v.ok === "boolean" && typeof v.status === "number" && Number.isFinite(v.status) && (typeof v.text === "function" || typeof v.blob === "function");
const cleanSnippet = (s, max = 180) => {
  const c = s.replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return c.length > max ? c.slice(0, max) + "\u2026" : c;
};
const copySafeFields = (src) => {
  const out = {};
  for (const k of Object.keys(src)) {
    if (!FORBIDDEN_KEYS.has(k)) out[k] = src[k];
  }
  return out;
};
const classifyHttpStatus = (s, msg) => {
  if (s === 401)
    return { kind: "auth", status: 401, abort: false, retryable: false, message: msg || L("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55", "Session expired.") };
  if (s === 403)
    return { kind: "permission", status: 403, abort: false, retryable: false, message: msg || L("\u6CA1\u6709\u6267\u884C\u6B64\u64CD\u4F5C\u7684\u6743\u9650", "Permission denied.") };
  if (s === 409)
    return { kind: "conflict", status: 409, abort: false, retryable: false, message: msg || L("\u8BF7\u5148\u5904\u7406\u4FDD\u5B58\u51B2\u7A81", "Resolve save conflicts first.") };
  if (s === 413)
    return { kind: "limit", status: 413, abort: false, retryable: false, message: msg || L("\u6587\u4EF6\u6216\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Exceeds size limit.") };
  if (s === 507)
    return { kind: "storage", status: 507, abort: false, retryable: false, message: msg || L("\u670D\u52A1\u5668\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u5B8C\u6210\u4E0A\u4F20\u3002", "Server storage is full.") };
  return {
    kind: "http",
    status: s,
    abort: false,
    retryable: s === 408 || s === 429 || s >= 500,
    message: msg || (s >= 500 ? L("\u670D\u52A1\u5668\u5904\u7406\u5931\u8D25 (" + s + ")", "Server error (" + s + ")") : L("\u8BF7\u6C42\u5931\u8D25 (" + s + ")", "Request failed (" + s + ")"))
  };
};
function classifyTransferError(err) {
  if (isAbort(err))
    return { kind: "abort", abort: true, retryable: false, message: L("\u64CD\u4F5C\u5DF2\u53D6\u6D88", "Operation cancelled") };
  if (err instanceof TransferError)
    return {
      kind: err.kind,
      status: err.status,
      message: err.message,
      retryable: err.retryable,
      abort: err.abort
    };
  const name = err && typeof err === "object" ? String(err.name || "") : "";
  const msg = (err instanceof Error ? err.message : typeof err === "string" ? err : isRecord(err) && typeof err.message === "string" ? err.message : "").trim();
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED")
    return {
      kind: "storage",
      abort: false,
      retryable: false,
      message: L("\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8BF7\u5BFC\u51FA\u5907\u4EFD\u3002", "Storage is full. Please export a backup.")
    };
  if (name === "SyntaxError" || /Unexpected token|JSON\.parse|is not valid JSON|Unterminated string/i.test(msg))
    return {
      kind: "corrupt-source",
      abort: false,
      retryable: false,
      message: L("\u6587\u4EF6\u5185\u5BB9\u6216 JSON \u683C\u5F0F\u5DF2\u635F\u574F\uFF0C\u65E0\u6CD5\u5BFC\u5165\u3002", "The file content or JSON format is corrupted.")
    };
  if (name === "TimeoutError" || /网络中断|Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED|ECONNRESET|ERR_NETWORK|ERR_CONNECTION|ENOTFOUND|ETIMEDOUT|socket hang up|timed out/i.test(
    msg
  ))
    return {
      kind: "network",
      abort: false,
      retryable: true,
      message: /网络中断/.test(msg) ? msg : L("\u7F51\u7EDC\u8FDE\u63A5\u4E2D\u65AD\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5\u3002", "Network connection lost. Try again.")
    };
  if (/登录已过期|\(401\)/.test(msg))
    return {
      kind: "auth",
      status: 401,
      abort: false,
      retryable: false,
      message: msg || L("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55", "Session expired.")
    };
  if (/没有.*权限|需要成员权限|未开放附件上传|\(403\)/.test(msg))
    return {
      kind: "permission",
      status: 403,
      abort: false,
      retryable: false,
      message: msg || L("\u6CA1\u6709\u6267\u884C\u6B64\u64CD\u4F5C\u7684\u6743\u9650", "Permission denied.")
    };
  if (/磁盘剩余空间不足|存储空间不足|\(507\)/.test(msg))
    return {
      kind: "storage",
      status: 507,
      abort: false,
      retryable: false,
      message: msg || L("\u670D\u52A1\u5668\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u5B8C\u6210\u4E0A\u4F20\u3002", "Server storage is full.")
    };
  if (/超过大小限制|超过当前工作区容量|文件上限|部署者设置的文件上限|文件数量过多|超过 4 GiB|\(413\)/.test(msg))
    return {
      kind: "limit",
      status: 413,
      abort: false,
      retryable: false,
      message: msg || L("\u6587\u4EF6\u6216\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Exceeds size limit.")
    };
  if (/保存冲突|版本.*冲突|\(409\)/.test(msg))
    return {
      kind: "conflict",
      status: 409,
      abort: false,
      retryable: false,
      message: msg || L("\u8BF7\u5148\u5904\u7406\u4FDD\u5B58\u51B2\u7A81", "Resolve save conflicts first.")
    };
  const m = msg.match(/\((\d{3})\)/);
  if (m) {
    const s = Number(m[1]);
    if (s >= 400 && s <= 599) return classifyHttpStatus(s, msg);
  }
  if (isRecord(err) && typeof err.status === "number" && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599) {
    return classifyHttpStatus(err.status, msg);
  }
  if (/找不到附件/.test(msg))
    return { kind: "http", status: 404, abort: false, retryable: false, message: msg };
  if (/请允许浏览器存储网站数据|无法保存/.test(msg))
    return { kind: "storage", abort: false, retryable: false, message: msg };
  if (/响应无效|缺少.*ID|返回数据无效|上传进度无效|附件未保存|非 JSON/.test(msg))
    return { kind: "invalid-response", abort: false, retryable: false, message: msg };
  if (/ZIP|校验|解压|无效路径|重复文件路径|重复或无效的文件名|文件夹文件列表无效|文件夹包含无效文件项|导入源|UTF-8|备份|工作区文件格式不正确|引号未闭合|文件为空|表格为空|附件列表|二进制控制字符|编码无效|找不到 Markdown|读取不完整|格式无效|附件编号无效|原型键|无效的文件对象/.test(
    msg
  ))
    return { kind: "corrupt-source", abort: false, retryable: false, message: msg };
  return {
    kind: "unknown",
    abort: false,
    retryable: false,
    message: msg || L("\u5BFC\u5165\u6216\u5BFC\u51FA\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002", "Transfer failed. Please try again.")
  };
}
async function parseTransferResponse(res, opts = {}) {
  if (!isResponseLike(res))
    throw new TransferError("invalid-response", L("\u670D\u52A1\u54CD\u5E94\u7ED3\u6784\u65E0\u6548", "Invalid response object"));
  const status = res.status;
  if (!res.ok) {
    let raw = "", detail = "";
    if (typeof res.text === "function") {
      try {
        raw = await res.text();
      } catch {
      }
    }
    let ct = "";
    try {
      ct = res.headers?.get?.("content-type") || "";
    } catch {
    }
    const trimmed = raw.trim();
    if (trimmed && (/json/i.test(ct) || trimmed.startsWith("{"))) {
      try {
        const p = JSON.parse(trimmed);
        if (isRecord(p)) {
          const c = p.message ?? p.error ?? p.detail;
          if (typeof c === "string") detail = cleanSnippet(c);
        }
      } catch {
      }
    } else if (trimmed && !/^</.test(trimmed) && !/html/i.test(ct)) detail = cleanSnippet(trimmed);
    const table = {
      401: ["auth", L("\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55", "Session expired.")],
      403: ["permission", L("\u6CA1\u6709\u6267\u884C\u6B64\u64CD\u4F5C\u7684\u6743\u9650", "Permission denied.")],
      404: ["http", L("\u8BF7\u6C42\u7684\u8D44\u6E90\u6216\u9644\u4EF6\u4E0D\u5B58\u5728 (404)", "Resource not found (404).")],
      408: ["http", L("\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5 (408)", "Request timeout (408)."), true],
      409: ["conflict", L("\u5DE5\u4F5C\u533A\u7248\u672C\u5DF2\u51B2\u7A81\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5", "Workspace conflict.")],
      413: ["limit", L("\u6587\u4EF6\u6216\u5DE5\u4F5C\u533A\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Exceeds size limit.")],
      429: ["http", L("\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5 (429)", "Too many requests (429)."), true],
      507: ["storage", L("\u670D\u52A1\u5668\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u5B8C\u6210\u4E0A\u4F20\u3002", "Server storage is full.")]
    };
    const mapped = table[status];
    if (mapped) throw new TransferError(mapped[0], detail || mapped[1], { status, retryable: mapped[2] });
    throw new TransferError(
      "http",
      detail || (status >= 500 ? L("\u670D\u52A1\u5668\u5904\u7406\u5931\u8D25 (" + status + ")", "Server error (" + status + ")") : L("\u8BF7\u6C42\u5931\u8D25 (" + status + ")", "Request failed (" + status + ")")),
      { status, retryable: status >= 500 }
    );
  }
  if (!opts.expectJson) return res;
  if (typeof res.text !== "function")
    throw new TransferError("invalid-response", L("\u670D\u52A1\u5668\u54CD\u5E94\u7F3A\u5C11\u53EF\u8BFB\u5185\u5BB9", "Response body is unreadable"), {
      status
    });
  let body;
  try {
    body = await res.text();
  } catch (cause) {
    if (isAbort(cause)) throw cause;
    throw new TransferError("network", L("\u8BFB\u53D6\u670D\u52A1\u5668\u54CD\u5E94\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5", "Failed to read response"), {
      status,
      retryable: true,
      cause
    });
  }
  if (typeof opts.maxBytes === "number" && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 && new Blob([body]).size > opts.maxBytes) {
    throw new TransferError("limit", L("\u670D\u52A1\u5668\u54CD\u5E94\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "Response exceeds size limit"), { status });
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (cause) {
    throw new TransferError(
      "invalid-response",
      L("\u670D\u52A1\u5668\u8FD4\u56DE\u4E86\u975E JSON \u54CD\u5E94", "Server returned a non-JSON response"),
      { status, cause }
    );
  }
  if (!isRecord(parsed) || hasForbiddenProtoKey(parsed))
    throw new TransferError(
      "invalid-response",
      L("\u670D\u52A1\u5668\u54CD\u5E94\u7ED3\u6784\u65E0\u6548", "Response payload must be a safe object"),
      { status }
    );
  if (opts.requireId && !(opts.idFields || ["asset", "id"]).some(
    (k) => Object.hasOwn(parsed, k) && (isAssetKey(parsed[k]) || isSafeIdentifier(parsed[k]))
  )) {
    throw new TransferError(
      "invalid-response",
      L("\u670D\u52A1\u5668\u54CD\u5E94\u7F3A\u5C11\u6709\u6548\u7684\u8D44\u6E90 ID", "Response is missing a valid resource ID"),
      { status }
    );
  }
  return parsed;
}
async function extractUploadedAssetId(raw) {
  const payload = isResponseLike(raw) ? await parseTransferResponse(raw, { expectJson: true, requireId: true, idFields: ["asset", "id"] }) : raw;
  if (!isRecord(payload) || hasForbiddenProtoKey(payload))
    throw new TransferError(
      "invalid-response",
      L("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u7F3A\u5C11\u5408\u6CD5\u7684\u9644\u4EF6 ID", "Invalid upload response: missing valid attachment ID")
    );
  const id = Object.hasOwn(payload, "asset") ? payload.asset : Object.hasOwn(payload, "id") ? payload.id : void 0;
  if (!isAssetKey(id)) {
    const msg = typeof payload.message === "string" && payload.message.trim() ? "\uFF1A" + cleanSnippet(payload.message, 80) : "";
    throw new TransferError(
      "invalid-response",
      L("\u4E0A\u4F20\u54CD\u5E94\u65E0\u6548\uFF0C\u7F3A\u5C11\u5408\u6CD5\u7684\u9644\u4EF6 ID", "Invalid upload response: missing valid attachment ID") + msg
    );
  }
  return id;
}
function createValidatedUploadStore(store) {
  if (!store || typeof store.upload !== "function")
    throw new TransferError("unknown", L("\u5F53\u524D\u5B58\u50A8\u672A\u63D0\u4F9B\u9644\u4EF6\u4E0A\u4F20\u80FD\u529B", "Storage does not support uploads"));
  return {
    async upload(file, progress, signal) {
      stopAborted(signal);
      let raw;
      try {
        raw = await store.upload(file, progress, signal);
      } catch (e) {
        stopAborted(signal);
        if (isAbort(e)) throw e;
        const c = classifyTransferError(e);
        throw new TransferError(c.kind, c.message, { status: c.status, retryable: c.retryable, cause: e });
      }
      stopAborted(signal);
      const asset = await extractUploadedAssetId(raw);
      return { ...isRecord(raw) ? copySafeFields(raw) : {}, asset };
    }
  };
}
async function readExportAsset(store, id, signal) {
  stopAborted(signal);
  if (!isAssetKey(id)) throw new TransferError("corrupt-source", L("\u9644\u4EF6\u7F16\u53F7\u65E0\u6548", "Invalid attachment ID"));
  if (!store || typeof store.blob !== "function")
    throw new TransferError("unknown", L("\u5F53\u524D\u5B58\u50A8\u4E0D\u652F\u6301\u8BFB\u53D6\u9644\u4EF6", "Storage cannot read attachments"));
  let raw;
  try {
    raw = await store.blob(id, signal || void 0);
  } catch (e) {
    stopAborted(signal);
    if (isAbort(e)) throw e;
    const c = classifyTransferError(e);
    throw new TransferError(c.kind, c.message, { status: c.status, retryable: c.retryable, cause: e });
  }
  stopAborted(signal);
  let blob = raw;
  if (isResponseLike(raw)) {
    await parseTransferResponse(raw, { expectJson: false });
    if (typeof raw.blob !== "function")
      throw new TransferError("invalid-response", L("\u8BFB\u53D6\u9644\u4EF6\u8FD4\u56DE\u6570\u636E\u65E0\u6548", "Invalid attachment response"));
    try {
      blob = await raw.blob();
    } catch (cause) {
      stopAborted(signal);
      if (isAbort(cause)) throw cause;
      const c = classifyTransferError(cause);
      throw new TransferError(c.kind === "unknown" ? "network" : c.kind, c.message, {
        status: c.status,
        retryable: c.kind === "unknown" ? true : c.retryable,
        cause
      });
    }
    stopAborted(signal);
  }
  if (!isBlob(blob) || blob.size <= 0)
    throw new TransferError(
      "invalid-response",
      L("\u8BFB\u53D6\u9644\u4EF6\u8FD4\u56DE\u6570\u636E\u65E0\u6548\u6216\u4E3A\u7A7A", "Attachment data is invalid or empty")
    );
  return blob;
}
function validateImportFile(file, kind, opts = {}) {
  const exts = {
    ink: [/\.ink$/i, ".ink"],
    zip: [/\.zip$/i, ".zip"],
    csv: [/\.(csv|tsv)$/i, ".csv / .tsv"],
    md: [/\.(md|markdown|txt)$/i, ".md / .markdown / .txt"]
  };
  if (typeof kind !== "string" || !Object.hasOwn(exts, kind))
    throw new TransferError("corrupt-source", L("\u4E0D\u652F\u6301\u7684\u5BFC\u5165\u6587\u4EF6\u7C7B\u578B", "Unsupported import kind"));
  if (!isBlob(file)) throw new TransferError("corrupt-source", L("\u65E0\u6548\u7684\u5BFC\u5165\u6587\u4EF6\u5BF9\u8C61", "Invalid import file"));
  const named = file;
  if (named.name !== void 0) {
    if (typeof named.name !== "string")
      throw new TransferError("corrupt-source", L("\u5BFC\u5165\u6587\u4EF6\u540D\u65E0\u6548", "Invalid filename"));
    if (named.name.length > 0) {
      if (!isSimpleName(named.name))
        throw new TransferError(
          "corrupt-source",
          L("\u5BFC\u5165\u6587\u4EF6\u540D\u5305\u542B\u975E\u6CD5\u8DEF\u5F84\u6216\u63A7\u5236\u5B57\u7B26", "Filename contains invalid path or control characters")
        );
      if (!exts[kind][0].test(named.name.trim()))
        throw new TransferError(
          "corrupt-source",
          L("\u6587\u4EF6\u6269\u5C55\u540D\u4E0D\u53D7\u652F\u6301\uFF0C\u8BF7\u9009\u62E9 " + exts[kind][1] + " \u6587\u4EF6", "Unsupported file extension.")
        );
    } else if (typeof File !== "undefined" && file instanceof File)
      throw new TransferError("corrupt-source", L("\u5BFC\u5165\u6587\u4EF6\u540D\u4E0D\u80FD\u4E3A\u7A7A", "Filename cannot be empty"));
  }
  if (typeof file.type !== "string")
    throw new TransferError("corrupt-source", L("\u6587\u4EF6 MIME \u7C7B\u578B\u65E0\u6548", "Invalid MIME type"));
  const mime = file.type.trim().toLowerCase();
  if (mime) {
    if (!isValidMime(mime))
      throw new TransferError("corrupt-source", L("\u6587\u4EF6 MIME \u7C7B\u578B\u683C\u5F0F\u65E0\u6548", "Malformed MIME type"));
    const base = mime.split(";")[0].trim();
    if (/^(image|video|audio)\//.test(base))
      throw new TransferError(
        "corrupt-source",
        L("\u5A92\u4F53\u6587\u4EF6\u65E0\u6CD5\u4F5C\u4E3A\u6587\u6863\u6216\u5DE5\u4F5C\u533A\u5BFC\u5165", "Media files cannot be imported as documents")
      );
    if ((kind === "md" || kind === "csv") && /^application\/(zip|x-zip-compressed|pdf|x-msdownload|x-dosexec|gzip)$/.test(base))
      throw new TransferError(
        "corrupt-source",
        L("\u8BE5\u6587\u4EF6\u4E0D\u662F\u6709\u6548\u7684\u6587\u672C\u6216\u8868\u683C\u683C\u5F0F", "Not a valid text or table file")
      );
  }
  if (kind !== "md" && file.size === 0)
    throw new TransferError("corrupt-source", L("\u5BFC\u5165\u6587\u4EF6\u4E3A\u7A7A", "Import file is empty"));
  if (typeof opts.maxBytes === "number" && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 && file.size > opts.maxBytes)
    throw new TransferError("limit", L("\u6587\u4EF6\u8D85\u8FC7\u5F53\u524D\u5927\u5C0F\u9650\u5236", "File exceeds size limit"));
  return file;
}
async function readUtf8Text(file, label = "", maxBytes) {
  if (!isBlob(file)) throw new TransferError("corrupt-source", L("\u65E0\u6548\u7684\u6587\u672C\u6587\u4EF6\u5BF9\u8C61", "Invalid text file"));
  if (typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 0 && file.size > maxBytes)
    throw new TransferError("limit", L("\u6587\u4EF6\u8D85\u8FC7\u5F53\u524D\u5927\u5C0F\u9650\u5236", "File exceeds size limit"));
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size)
    throw new TransferError("corrupt-source", L("\u6587\u4EF6\u8BFB\u53D6\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u91CD\u8BD5", "Incomplete file read, please retry"));
  let text;
  try {
    text = utf8Fatal.decode(bytes);
  } catch (cause) {
    throw new TransferError(
      "corrupt-source",
      L("\u6587\u4EF6\u7F16\u7801\u65E0\u6548\uFF0C\u8BF7\u4F7F\u7528 UTF-8 \u6587\u672C", "Invalid UTF-8 text") + (label ? "\uFF1A" + label : ""),
      { cause }
    );
  }
  if (text.includes("\0"))
    throw new TransferError(
      "corrupt-source",
      L("\u6587\u4EF6\u5305\u542B\u4E8C\u8FDB\u5236\u63A7\u5236\u5B57\u7B26\uFF0C\u65E0\u6CD5\u4F5C\u4E3A\u6587\u672C\u5BFC\u5165", "Contains binary null bytes") + (label ? "\uFF1A" + label : "")
    );
  return text;
}
function validateBackupPlan(raw) {
  if (!isRecord(raw) || !isRecord(raw.doc) || hasForbiddenProtoKey(raw.doc) || !Array.isArray(raw.files) || typeof raw.mediaBytes !== "number" || !Number.isSafeInteger(raw.mediaBytes) || raw.mediaBytes < 0) {
    throw new TransferError("corrupt-source", L("\u5907\u4EFD\u89E3\u6790\u7ED3\u679C\u65E0\u6548", "Invalid backup plan"));
  }
  const files = [], seen = /* @__PURE__ */ new Set();
  let totalBytes = 0;
  for (const e of raw.files) {
    if (!isRecord(e) || !isSafeIdentifier(e.key) || seen.has(e.key) || !isBlob(e.file) || e.file.size < 1)
      throw new TransferError("corrupt-source", L("\u5907\u4EFD\u9644\u4EF6\u6761\u76EE\u65E0\u6548", "Invalid backup entry"));
    seen.add(e.key);
    totalBytes += e.file.size;
    files.push({ key: e.key, file: e.file });
  }
  if (totalBytes !== raw.mediaBytes)
    throw new TransferError("corrupt-source", L("\u5907\u4EFD\u9644\u4EF6\u5B57\u8282\u7EDF\u8BA1\u4E0D\u4E00\u81F4", "Backup media byte total mismatch"));
  const doc = validateDoc(raw.doc);
  return { doc, files, mediaBytes: raw.mediaBytes };
}
async function preflightArchiveSources(rawSources, signal) {
  stopAborted(signal);
  if (!Array.isArray(rawSources))
    throw new TransferError("corrupt-source", L("\u5BFC\u5165\u6E90\u5217\u8868\u65E0\u6548", "Invalid archive source list"));
  const sources = [], byPath = /* @__PURE__ */ new Map();
  for (const item of rawSources) {
    if (!isRecord(item) || typeof item.size !== "number" || !Number.isSafeInteger(item.size) || item.size < 0 || typeof item.read !== "function")
      throw new TransferError("corrupt-source", L("\u5BFC\u5165\u6E90\u5305\u542B\u65E0\u6548\u6587\u4EF6\u9879", "Invalid archive entry"));
    const p = filePath(item.path);
    if (byPath.has(p)) throw new TransferError("corrupt-source", "\u6709\u91CD\u590D\u6587\u4EF6\u8DEF\u5F84 " + p);
    const entry = {
      path: p,
      size: item.size,
      read: item.read
    };
    sources.push(entry);
    byPath.set(p, entry);
  }
  const warnings = [], missingManifestAssets = [], emptyManifestAssets = [], hashMismatchAssets = [];
  const excluded = /* @__PURE__ */ new Set(), cleanAssetPaths = /* @__PURE__ */ new Set();
  let invalidManifest = false, cleanManifest = null;
  const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1), dirOf = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  const manifest = sources.find((f) => MANIFEST_NAMES.has(baseOf(f.path)));
  if (manifest) {
    const label = baseOf(manifest.path);
    const dropManifest = (msg) => {
      invalidManifest = true;
      excluded.add(manifest.path);
      warnings.push(msg);
    };
    if (manifest.size === 0 || manifest.size > MAX_MANIFEST) {
      dropManifest(
        L(
          "\u5E03\u5C40\u6E05\u5355 " + label + " \u4E3A\u7A7A\u6216\u8D85\u8FC7\u5927\u5C0F\u9650\u5236\uFF0C\u5DF2\u5FFD\u7565\u5E03\u5C40\u914D\u7F6E\u5E76\u7EE7\u7EED\u5BFC\u5165\u3002",
          "Manifest " + label + " is empty or too large; skipped."
        )
      );
    } else {
      const blob = await manifest.read(signal || void 0);
      stopAborted(signal);
      let parsed = null, bad = !isBlob(blob);
      if (!bad) {
        try {
          parsed = JSON.parse(await readUtf8Text(blob, manifest.path, MAX_MANIFEST));
        } catch (cause) {
          if (isAbort(cause)) throw cause;
          bad = true;
        }
      }
      if (bad || !isRecord(parsed) || typeof parsed.format !== "string" || !MANIFEST_FORMATS.has(parsed.format)) {
        dropManifest(
          L(
            "\u5E03\u5C40\u6E05\u5355 " + label + " \u5DF2\u635F\u574F\u6216\u683C\u5F0F\u4E0D\u53D7\u652F\u6301\uFF0C\u5DF2\u5FFD\u7565\u5E03\u5C40\u914D\u7F6E\u5E76\u7EE7\u7EED\u5BFC\u5165\u3002",
            "Manifest " + label + " is corrupted; skipped."
          )
        );
      } else {
        let cleanList = function(obj, key, keep) {
          const value = obj[key];
          if (value === void 0) return [];
          if (!Array.isArray(value)) {
            delete obj[key];
            droppedPages++;
            return [];
          }
          const items = value.filter(keep);
          if (items.length !== value.length) droppedPages++;
          obj[key] = items;
          return items;
        };
        const cleanPages = /* @__PURE__ */ Object.create(null);
        let droppedPages = 0;
        if (parsed.pages != null) {
          if (!isRecord(parsed.pages)) droppedPages++;
          else
            for (const [id, rs] of Object.entries(parsed.pages)) {
              if (FORBIDDEN_KEYS.has(id) || !isRecord(rs)) {
                droppedPages++;
                continue;
              }
              const st = stripForbiddenProtoKeys(copySafeFields(clone(rs)));
              cleanList(st, "columns", isRecord);
              for (const view of cleanList(st, "views", isRecord)) {
                cleanList(view, "displayProperties", (item) => typeof item === "string");
                cleanList(view, "sorts", isRecord);
                if (isRecord(view.advancedFilter)) cleanList(view.advancedFilter, "filters", isRecord);
              }
              for (const [k, ok] of [
                ["schema", isRecord(st.schema)],
                ["callouts", Array.isArray(st.callouts)],
                ["recordOrder", Array.isArray(st.recordOrder)]
              ]) {
                if (st[k] !== void 0 && !ok) {
                  delete st[k];
                  droppedPages++;
                }
              }
              cleanPages[id] = st;
            }
        }
        if (droppedPages)
          warnings.push(
            L(
              "\u5E03\u5C40\u6E05\u5355\u4E2D\u6709 " + droppedPages + " \u9879\u9875\u9762\u914D\u7F6E\u683C\u5F0F\u5F02\u5E38\uFF0C\u5DF2\u5B89\u5168\u8DF3\u8FC7\u3002",
              droppedPages + " malformed manifest entries skipped."
            )
          );
        const cleanAssets = /* @__PURE__ */ Object.create(null), seenAssetKeys = /* @__PURE__ */ new Set(), mdir = dirOf(manifest.path);
        const hashes = isRecord(parsed.assetHashes) ? parsed.assetHashes : isRecord(parsed.hashes) ? parsed.hashes : null;
        const normHashes = /* @__PURE__ */ new Map();
        const digest = (v) => typeof v === "string" ? v.toLowerCase() : v;
        if (hashes)
          for (const [hk, hv] of Object.entries(hashes)) {
            const key = hk.replaceAll("\\", "/").normalize("NFC");
            const value = digest(hv);
            normHashes.set(key, normHashes.has(key) && normHashes.get(key) !== value ? false : value);
          }
        const rejectBadHash = (resolved) => {
          if (!excluded.has(resolved)) hashMismatchAssets.push(resolved);
          excluded.add(resolved);
          cleanAssetPaths.delete(resolved);
        };
        if (parsed.assets != null) {
          if (!isRecord(parsed.assets))
            warnings.push(
              L("\u5E03\u5C40\u6E05\u5355\u4E2D\u7684\u9644\u4EF6\u6620\u5C04\u683C\u5F0F\u65E0\u6548\uFF0C\u5DF2\u5FFD\u7565\u9644\u4EF6\u5143\u6570\u636E\u3002", "Invalid assets map in manifest.")
            );
          else
            for (const [k, rv] of Object.entries(parsed.assets)) {
              stopAborted(signal);
              const nk = k.replaceAll("\\", "/").normalize("NFC");
              if (!/^assets\/[a-z0-9][a-z0-9_-]{0,119}-[^/]+$/i.test(nk)) {
                warnings.push(L("\u5E03\u5C40\u6E05\u5355\u5305\u542B\u975E\u6CD5\u9644\u4EF6\u8DEF\u5F84\u952E\uFF1A", "Ignored invalid asset key: ") + k);
                continue;
              }
              let resolved;
              try {
                resolved = filePath(mdir ? mdir + "/" + nk : nk);
              } catch {
                warnings.push(L("\u5E03\u5C40\u6E05\u5355\u5305\u542B\u8D8A\u754C\u9644\u4EF6\u8DEF\u5F84\uFF1A", "Ignored invalid path: ") + k);
                continue;
              }
              if (seenAssetKeys.has(nk)) {
                delete cleanAssets[nk];
                rejectBadHash(resolved);
                warnings.push(L("\u5E03\u5C40\u6E05\u5355\u5305\u542B\u91CD\u590D\u9644\u4EF6\u952E\uFF0C\u5DF2\u8DF3\u8FC7\uFF1A", "Duplicate asset key in manifest skipped: ") + nk);
                continue;
              }
              seenAssetKeys.add(nk);
              const rName = isRecord(rv) ? rv.name : rv;
              const claims = [normHashes.get(nk), ...isRecord(rv) ? [rv.sha256, rv.hash] : []].filter((v) => v != null).map(digest);
              const dHash = claims.every((value) => value === claims[0]) ? claims[0] : false;
              const dSize = isRecord(rv) ? rv.size : void 0;
              if (!isSimpleName(rName)) {
                warnings.push(L("\u5E03\u5C40\u6E05\u5355\u5305\u542B\u975E\u6CD5\u9644\u4EF6\u6587\u4EF6\u540D\uFF1A", "Ignored invalid filename: ") + k);
                continue;
              }
              const target = byPath.get(resolved);
              if (!target) {
                missingManifestAssets.push(resolved);
                continue;
              }
              if (target.size === 0) {
                emptyManifestAssets.push(resolved);
                excluded.add(resolved);
                continue;
              }
              if (dSize != null && (typeof dSize !== "number" || !Number.isSafeInteger(dSize) || dSize !== target.size)) {
                rejectBadHash(resolved);
                continue;
              }
              if (dHash != null) {
                if (typeof dHash !== "string" || !SHA256_HEX.test(dHash)) {
                  rejectBadHash(resolved);
                  continue;
                }
                const targetBlob = await target.read(signal || void 0);
                stopAborted(signal);
                if (!isBlob(targetBlob) || targetBlob.size !== target.size) {
                  rejectBadHash(resolved);
                  continue;
                }
                const ab = await targetBlob.arrayBuffer();
                stopAborted(signal);
                if (ab.byteLength !== target.size || await sha256Hex(ab, L) !== dHash.toLowerCase()) {
                  rejectBadHash(resolved);
                  continue;
                }
                stopAborted(signal);
              }
              cleanAssets[nk] = rName.normalize("NFC").trim();
              cleanAssetPaths.add(resolved);
            }
        }
        if (missingManifestAssets.length)
          warnings.push(
            L(
              "\u6E05\u5355\u4E2D\u58F0\u660E\u7684 " + missingManifestAssets.length + " \u4E2A\u9644\u4EF6\u7F3A\u5931\uFF0C\u5DF2\u8DF3\u8FC7\u5BF9\u5E94\u9644\u4EF6\u3002",
              missingManifestAssets.length + " manifest attachments missing."
            )
          );
        if (emptyManifestAssets.length)
          warnings.push(
            L(
              "\u6E05\u5355\u4E2D\u58F0\u660E\u7684 " + emptyManifestAssets.length + " \u4E2A\u9644\u4EF6\u5B57\u8282\u4E3A\u7A7A\uFF0C\u5DF2\u8DF3\u8FC7\u5BF9\u5E94\u9644\u4EF6\u3002",
              emptyManifestAssets.length + " manifest attachments empty."
            )
          );
        if (hashMismatchAssets.length)
          warnings.push(
            L(
              "\u6E05\u5355\u4E2D\u58F0\u660E\u7684 " + hashMismatchAssets.length + " \u4E2A\u9644\u4EF6\u54C8\u5E0C\u6821\u9A8C\u4E0D\u5339\u914D\uFF0C\u5DF2\u8DF3\u8FC7\u5BF9\u5E94\u9644\u4EF6\u3002",
              hashMismatchAssets.length + " manifest attachments failed hash check."
            )
          );
        const cleanBlob = new Blob(
          [JSON.stringify({ format: parsed.format, pages: cleanPages, assets: cleanAssets, records: archiveRecordIndex(parsed.records) })],
          { type: "application/json" }
        );
        cleanManifest = {
          path: manifest.path,
          size: cleanBlob.size,
          read: async (s) => {
            stopAborted(s);
            return cleanBlob;
          }
        };
      }
    }
  }
  const wrapText = (src) => {
    let ok = false;
    return {
      path: src.path,
      size: src.size,
      async read(s) {
        stopAborted(s);
        const b = await src.read(s);
        stopAborted(s);
        if (!isBlob(b))
          throw new TransferError(
            "corrupt-source",
            L("\u538B\u7F29\u5305\u6587\u4EF6\u5185\u5BB9\u65E0\u6548\uFF1A", "Invalid archive file: ") + src.path
          );
        if (!ok) {
          await readUtf8Text(b, src.path);
          ok = true;
        }
        return b;
      }
    };
  };
  const next = sources.filter((s) => !excluded.has(s.path)).map(
    (s) => cleanManifest && s.path === cleanManifest.path ? cleanManifest : !cleanAssetPaths.has(s.path) && /\.(md|markdown|csv|tsv)$/i.test(s.path) ? wrapText(s) : s
  );
  return {
    sources: next,
    warnings,
    missingManifestAssets,
    emptyManifestAssets,
    hashMismatchAssets,
    invalidManifest,
    hasManifest: Boolean(manifest)
  };
}
function isValidMedia(v, avail, pending) {
  if (!isRecord(v)) return false;
  if (pending?.has(v)) return true;
  if (typeof v.asset === "string" && v.asset.length > 0)
    return avail ? avail.has(v.asset) && (isAssetKey(v.asset) || isSafeIdentifier(v.asset)) : isAssetKey(v.asset);
  return typeof v.url === "string" && v.url.trim().length > 0 && Boolean(safeURL(v.url));
}
function cleanMediaRef(r) {
  if (r.url !== void 0) {
    const u = typeof r.url === "string" ? safeURL(r.url) : "";
    if (u) r.url = u;
    else delete r.url;
  }
  if (r.poster !== void 0) {
    const p = typeof r.poster === "string" ? safeURL(r.poster) : "";
    if (p) r.poster = p;
    else delete r.poster;
  }
  if (r.name !== void 0 && typeof r.name !== "string") delete r.name;
  if (r.mime !== void 0 && (typeof r.mime !== "string" || r.mime.trim() !== "" && !isValidMime(r.mime)))
    r.mime = "application/octet-stream";
  if (r.size !== void 0 && (typeof r.size !== "number" || !Number.isFinite(r.size) || r.size < 0))
    delete r.size;
  for (const dim of ["width", "height", "ratio"]) {
    const v = r[dim];
    if (v !== void 0 && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) delete r[dim];
  }
}
function cleanViewRules(rules, db, doc) {
  if (!Array.isArray(rules)) return { rules: [], changed: Boolean(rules) };
  const cols = new Map(db.columns.map((c) => [c.id, c])), out = [];
  let changed = false;
  for (const item of rules) {
    if (!isRecord(item)) {
      changed = true;
      continue;
    }
    const cleanItem = copySafeFields(item);
    if (Array.isArray(cleanItem.filters)) {
      const sub = cleanViewRules(cleanItem.filters, db, doc);
      if (sub.changed) changed = true;
      if (sub.rules.length) out.push({ ...cleanItem, filters: sub.rules });
      else changed = true;
      continue;
    }
    const c = typeof cleanItem.col === "string" ? cols.get(cleanItem.col) : void 0;
    if (c?.type === "relation" && !["empty", "notEmpty"].includes(String(cleanItem.op || ""))) {
      if (Array.isArray(cleanItem.value)) {
        const ok = cleanItem.value.filter(
          (id) => typeof id === "string" && has(doc.pages, id) && (!c.target || doc.pages[id].db === c.target)
        );
        if (ok.length !== cleanItem.value.length) changed = true;
        if (ok.length) out.push({ ...cleanItem, value: ok });
        else changed = true;
        continue;
      }
      if (typeof cleanItem.value === "string" && cleanItem.value && (!has(doc.pages, cleanItem.value) || c.target && doc.pages[cleanItem.value].db !== c.target)) {
        changed = true;
        continue;
      }
    }
    out.push(cleanItem);
  }
  return { rules: out, changed };
}
function cleanViewSorts(sorts, db) {
  if (!Array.isArray(sorts)) return { sorts: [], changed: Boolean(sorts) };
  const cols = new Set(db.columns.map((c) => c.id));
  const out = [];
  let changed = false;
  for (const item of sorts) {
    if (!isRecord(item) || typeof item.col !== "string" || !cols.has(item.col)) {
      changed = true;
      continue;
    }
    const cleanSort = { col: item.col };
    if (typeof item.desc === "boolean") cleanSort.desc = item.desc;
    else if (item.desc !== void 0) changed = true;
    out.push(cleanSort);
  }
  return { sorts: out, changed };
}
function cleanPageComments(comments) {
  if (!Array.isArray(comments)) return void 0;
  const out = [];
  for (const item of comments) {
    if (!isRecord(item) || !isSafeIdentifier(item.id) || typeof item.text !== "string") continue;
    const clean = {
      id: item.id,
      text: item.text,
      time: typeof item.time === "number" && Number.isFinite(item.time) ? item.time : 0
    };
    if (typeof item.block === "string" && isSafeIdentifier(item.block)) clean.block = item.block;
    else if (item.block === null) clean.block = null;
    if (typeof item.quote === "string") clean.quote = item.quote;
    if (typeof item.resolved === "boolean") clean.resolved = item.resolved;
    out.push(clean);
  }
  return out;
}
function sanitizeImportedDoc(rawDoc, opts = {}) {
  if (!isRecord(rawDoc) || !isRecord(rawDoc.pages) || !isRecord(rawDoc.dbs))
    throw new TransferError("corrupt-source", L("\u5DE5\u4F5C\u533A\u6587\u4EF6\u683C\u5F0F\u4E0D\u6B63\u786E", "Invalid workspace document"));
  const doc = opts.inPlace ? rawDoc : clone(rawDoc);
  validateDoc(doc);
  stripForbiddenProtoKeys(doc);
  const stats = {
    missingAttachments: 0,
    brokenRelations: 0,
    invalidRelationValues: 0,
    invalidFileEntries: 0,
    brokenLinks: 0,
    brokenDbRefs: 0,
    brokenHomeOrFavorites: 0,
    invalidCovers: 0
  };
  const mode = opts.mode || "migration";
  for (const db of Object.values(doc.dbs)) {
    if (typeof db.page !== "string" || !has(doc.pages, db.page)) {
      if (mode === "backup")
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u7F3A\u5C11\u6570\u636E\u5E93\u6240\u5728\u9875\u9762", "Backup is missing a database host page")
        );
      delete doc.dbs[db.id];
      stats.brokenDbRefs++;
    }
  }
  for (const p of Object.values(doc.pages)) {
    if (p.db != null && (typeof p.db !== "string" || !has(doc.dbs, p.db))) {
      if (mode === "backup")
        throw new TransferError(
          "corrupt-source",
          L("\u5907\u4EFD\u7F3A\u5C11\u8BB0\u5F55\u6240\u5C5E\u7684\u6570\u636E\u5E93", "Backup is missing a record database")
        );
      delete p.db;
      stats.brokenDbRefs++;
    }
  }
  for (const db of Object.values(doc.dbs)) {
    const dedupe = (ids) => {
      const out = [], seen = /* @__PURE__ */ new Set();
      for (const id of ids) {
        if (typeof id === "string" && !seen.has(id) && has(doc.pages, id) && doc.pages[id].db === db.id) {
          seen.add(id);
          out.push(id);
        } else stats.brokenLinks++;
      }
      return out;
    };
    db.order = dedupe(db.order);
    db.templates = dedupe(db.templates);
    if (db.default != null && db.default !== "" && (typeof db.default !== "string" || !has(doc.pages, db.default))) {
      delete db.default;
      stats.brokenLinks++;
    }
    for (const c of db.columns) {
      if (c.type === "relation") {
        if (c.target != null && c.target !== "" && (typeof c.target !== "string" || !has(doc.dbs, c.target))) {
          delete c.target;
          delete c.mirror;
          delete c.reverse;
          stats.brokenRelations++;
        }
        if (c.mirror != null && c.mirror !== "" && (typeof c.mirror !== "string" || !c.target || !doc.dbs[c.target]?.columns.some((x) => x.id === c.mirror))) {
          delete c.mirror;
          stats.brokenRelations++;
        }
      } else if (c.type === "rollup") {
        for (const rk of ["rel", "relation"])
          if (c[rk] != null && c[rk] !== "" && (typeof c[rk] !== "string" || !db.columns.some((x) => x.id === c[rk] && x.type === "relation"))) {
            delete c[rk];
            stats.brokenRelations++;
          }
      }
    }
  }
  for (const p of Object.values(doc.pages)) {
    if (p.parent != null && (typeof p.parent !== "string" || !has(doc.pages, p.parent))) {
      p.parent = p.db && has(doc.dbs, p.db) ? doc.dbs[p.db].page : null;
      stats.brokenLinks++;
    }
    const rawCover = p.cover;
    if (rawCover != null && !(isRecord(rawCover) && typeof rawCover.preset === "number" && Number.isInteger(rawCover.preset) && rawCover.preset >= 0)) {
      if (isValidMedia(rawCover, opts.availableAssets, opts.pendingMedia)) cleanMediaRef(rawCover);
      else {
        if (isRecord(rawCover) && typeof rawCover.asset === "string" && rawCover.asset)
          stats.missingAttachments++;
        delete p.cover;
        stats.invalidCovers++;
      }
    }
    if (p.comments !== void 0) {
      const cleanedComments = cleanPageComments(p.comments);
      if (cleanedComments) p.comments = cleanedComments;
      else delete p.comments;
    }
    const kept = [];
    for (const rb of p.blocks) {
      const b = rb;
      if (b.href !== void 0) {
        if (typeof b.href !== "string" || b.href.trim() !== "" && !safeURL(b.href)) {
          delete b.href;
          stats.brokenLinks++;
        }
      }
      if (b.type === "bookmark" && b.url !== void 0) {
        if (typeof b.url !== "string" || b.url.trim() !== "" && !safeURL(b.url)) {
          delete b.url;
          stats.brokenLinks++;
        }
      }
      if (b.type === "page" || b.type === "link") {
        if (typeof b.page !== "string" || !has(doc.pages, b.page)) {
          stats.brokenLinks++;
          continue;
        }
      } else if (b.type === "database") {
        if (typeof b.db !== "string" || !has(doc.dbs, b.db)) {
          stats.brokenDbRefs++;
          continue;
        }
        const db = doc.dbs[b.db];
        for (const v of b.views || []) {
          const nf = cleanViewRules(v.filters, db, doc);
          if (nf.changed) {
            v.filters = nf.rules;
            stats.brokenRelations++;
          }
          const ns = cleanViewSorts(v.sorts, db);
          if (ns.changed) {
            v.sorts = ns.sorts;
            stats.brokenRelations++;
          }
          if (Array.isArray(v.colors)) {
            const nc = cleanViewRules(v.colors, db, doc);
            if (nc.changed) {
              v.colors = nc.rules;
              stats.brokenRelations++;
            }
          }
        }
      } else if (MEDIA_TYPES.has(b.type)) {
        const rawMedia = b.media;
        if (isValidMedia(rawMedia, opts.availableAssets, opts.pendingMedia)) cleanMediaRef(rawMedia);
        else {
          const label = typeof b.caption === "string" && b.caption.trim() || isRecord(rawMedia) && typeof rawMedia.name === "string" && rawMedia.name.trim() || b.type;
          stats.missingAttachments++;
          const deg = {
            id: b.id,
            type: "text",
            html: escapeText(L("[\u7F3A\u5931\u9644\u4EF6] ", "[Missing attachment] ") + label)
          };
          if (typeof b.depth === "number" && Number.isInteger(b.depth) && b.depth > 0) deg.depth = b.depth;
          if (typeof b.columns === "string" && b.columns) {
            deg.columns = b.columns;
            if (typeof b.side === "number") deg.side = b.side;
            if (typeof b.columnRatio === "number" && Number.isFinite(b.columnRatio))
              deg.columnRatio = b.columnRatio;
          }
          kept.push(deg);
          continue;
        }
      }
      kept.push(rb);
    }
    p.blocks = kept.length ? kept : [block()];
    if (p.db && has(doc.dbs, p.db)) {
      const props = p.props;
      for (const c of doc.dbs[p.db].columns) {
        const val = props[c.id];
        if (val == null) continue;
        if (c.type === "relation") {
          if (!Array.isArray(val)) {
            props[c.id] = [];
            stats.invalidRelationValues++;
            continue;
          }
          const out = [], seen = /* @__PURE__ */ new Set();
          let changed = false;
          for (const x of val) {
            if (typeof x === "string" && !seen.has(x) && has(doc.pages, x) && (!c.target || doc.pages[x].db === c.target)) {
              seen.add(x);
              out.push(x);
            } else changed = true;
          }
          if (changed) {
            props[c.id] = out;
            stats.invalidRelationValues++;
          }
        } else if (c.type === "file") {
          if (!Array.isArray(val)) {
            props[c.id] = [];
            stats.invalidFileEntries++;
            continue;
          }
          const out = [];
          for (const x of val) {
            if (isValidMedia(x, opts.availableAssets, opts.pendingMedia)) {
              cleanMediaRef(x);
              out.push(x);
            } else {
              stats.invalidFileEntries++;
              if (isRecord(x) && typeof x.asset === "string" && x.asset) stats.missingAttachments++;
            }
          }
          if (out.length !== val.length) props[c.id] = out;
        }
      }
    }
  }
  if (doc.home != null && (typeof doc.home !== "string" || !has(doc.pages, doc.home))) {
    doc.home = pages(doc, false)[0]?.id || Object.keys(doc.pages)[0] || null;
    stats.brokenHomeOrFavorites++;
  }
  const favs = [], seenFavs = /* @__PURE__ */ new Set();
  for (const id of doc.favorites) {
    if (typeof id === "string" && !seenFavs.has(id) && has(doc.pages, id)) {
      seenFavs.add(id);
      favs.push(id);
    } else stats.brokenHomeOrFavorites++;
  }
  doc.favorites = favs;
  validateDoc(doc);
  const warnings = [];
  if (stats.missingAttachments)
    warnings.push(
      L(
        "\u68C0\u6D4B\u5230 " + stats.missingAttachments + " \u5904\u7F3A\u5931\u6216\u65E0\u6548\u9644\u4EF6\u5F15\u7528\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u6587\u672C\u5360\u4F4D\u6216\u79FB\u9664\u65E0\u6548\u5C01\u9762\u3002",
        stats.missingAttachments + " missing/invalid attachments degraded."
      )
    );
  if (stats.brokenRelations)
    warnings.push(
      L(
        "\u68C0\u6D4B\u5230 " + stats.brokenRelations + " \u5904\u5931\u6548\u7684\u6570\u636E\u5E93\u5173\u8054\u914D\u7F6E\uFF0C\u5DF2\u81EA\u52A8\u89E3\u9664\u65AD\u94FE\u76EE\u6807\u3002",
        stats.brokenRelations + " broken relation targets cleared."
      )
    );
  if (stats.invalidRelationValues)
    warnings.push(
      L(
        "\u68C0\u6D4B\u5230 " + stats.invalidRelationValues + " \u5904\u975E\u6CD5\u7684\u5173\u8054\u5B57\u6BB5\u503C\uFF0C\u5DF2\u6E05\u7406\u65E0\u6548\u6761\u76EE\u3002",
        stats.invalidRelationValues + " invalid relation values cleaned."
      )
    );
  if (stats.invalidFileEntries)
    warnings.push(
      L(
        "\u68C0\u6D4B\u5230 " + stats.invalidFileEntries + " \u5904\u65E0\u6548\u7684\u6587\u4EF6\u5217\u6761\u76EE\uFF0C\u5DF2\u81EA\u52A8\u8FC7\u6EE4\u3002",
        stats.invalidFileEntries + " invalid file entries filtered."
      )
    );
  const broken = stats.brokenLinks + stats.brokenDbRefs + stats.brokenHomeOrFavorites + stats.invalidCovers;
  if (broken)
    warnings.push(
      L(
        "\u68C0\u6D4B\u5230 " + broken + " \u5904\u65AD\u94FE\u9875\u9762\u3001\u6570\u636E\u5E93\u6216\u65E0\u6548\u5C01\u9762\u5F15\u7528\uFF0C\u5DF2\u81EA\u52A8\u4FEE\u590D\u5E76\u907F\u514D\u5199\u5165\u810F\u5F15\u7528\u3002",
        broken + " broken page/database/cover refs cleaned."
      )
    );
  return { doc, warnings, stats };
}
export {DEFAULT_TEXT_MAX, MAX_MANIFEST, classifyTransferError, createValidatedUploadStore, extractUploadedAssetId, isAssetKey, parseTransferResponse, preflightArchiveSources, readExportAsset, readUtf8Text, sanitizeImportedDoc, validateBackupPlan, validateImportFile}
