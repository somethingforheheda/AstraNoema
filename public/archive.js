// Auto-generated from web/archive.ts by ops/web-build.ts. Do not edit directly.
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const limit = 4294967295;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? n >>> 1 ^ 3988292384 : n >>> 1;
  return n >>> 0;
});
function update(crc, data) {
  for (let i = 0; i < data.length; i++) crc = crc >>> 8 ^ crcTable[(crc ^ data[i]) & 255];
  return crc;
}
function textCRC32(text) {
  return (update(limit, enc.encode(text)) ^ limit) >>> 0;
}
function ensure(ok, reason = "ZIP \u6587\u4EF6\u4E0D\u5B8C\u6574\u6216\u683C\u5F0F\u4E0D\u652F\u6301") {
  if (!ok) throw Error(reason);
}
const isAbort = (err) => (err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
const isBlob = (v) => v instanceof Blob && Number.isSafeInteger(v.size) && v.size >= 0;
function stopIfCancelled(signal) {
  if (signal?.aborted) throw new DOMException("\u5DF2\u53D6\u6D88", "AbortError");
}
function decodeUtf8(bytes) {
  try {
    return dec.decode(bytes);
  } catch {
    throw Error("\u538B\u7F29\u5305\u4E2D\u6709\u65E0\u6548\u7684 UTF-8 \u6587\u4EF6\u540D");
  }
}
function filePath(name) {
  ensure(typeof name === "string" && name.length > 0, "\u538B\u7F29\u5305\u4E2D\u6709\u65E0\u6548\u8DEF\u5F84");
  const path = name.replaceAll("\\", "/").normalize("NFC");
  const items = path.split("/");
  ensure(path.length > 0 && path.length <= 4096 && enc.encode(path).length < 65535 && items.length <= 128 && !/^[\w+-]+:|[\u0000-\u001f\u007f]/.test(path) && items.every((x) => x !== "" && x !== "." && x !== ".."), "\u538B\u7F29\u5305\u4E2D\u6709\u65E0\u6548\u8DEF\u5F84");
  return path;
}
const visible = (name) => !name.split("/").some((x) => x[0] === "." || x === "__MACOSX");
const readView = async (blob, position, len) => {
  ensure(Number.isSafeInteger(position) && Number.isSafeInteger(len) && position >= 0 && len >= 0 && position + len <= blob.size);
  const buf = await blob.slice(position, position + len).arrayBuffer();
  ensure(buf.byteLength === len);
  return new DataView(buf);
};
function validatePaths(sources) {
  const names = /* @__PURE__ */ new Set();
  for (const source of sources) {
    ensure(!names.has(source.path), "\u6709\u91CD\u590D\u6587\u4EF6\u8DEF\u5F84 " + source.path);
    names.add(source.path);
  }
  return sources;
}
function directoryFiles(files) {
  ensure(files != null && typeof files[Symbol.iterator] === "function", "\u6587\u4EF6\u5939\u6587\u4EF6\u5217\u8868\u65E0\u6548");
  const sources = [];
  let count = 0;
  for (const file of files) {
    ensure(++count < 65535, "\u6587\u4EF6\u6570\u91CF\u8FC7\u591A\uFF0C\u8BF7\u5206\u6279\u5BFC\u5165");
    ensure(isBlob(file), "\u6587\u4EF6\u5939\u5305\u542B\u65E0\u6548\u6587\u4EF6\u9879");
    const rel = file.webkitRelativePath;
    if (rel !== void 0 && rel !== null && rel !== "") ensure(typeof rel === "string", "\u538B\u7F29\u5305\u4E2D\u6709\u65E0\u6548\u8DEF\u5F84");
    const path = filePath(rel || file.name);
    if (visible(path)) sources.push({ path, size: file.size, read: async (signal) => {
      stopIfCancelled(signal);
      return file;
    } });
  }
  return validatePaths(sources);
}
async function readZip(file, signal) {
  stopIfCancelled(signal);
  ensure(isBlob(file) && file.size >= 22);
  const offset = Math.max(0, file.size - 65557);
  const tail = await readView(file, offset, file.size - offset);
  stopIfCancelled(signal);
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 101010256 || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  ensure(end >= 0);
  const n = tail.getUint16(end + 10, true), len = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  ensure(tail.getUint32(end + 4, true) === 0 && tail.getUint16(end + 8, true) === n, "\u591A\u5377\u538B\u7F29\u5305\u8BF7\u5148\u89E3\u538B\uFF0C\u518D\u5BFC\u5165\u6587\u4EF6\u5939");
  ensure(n < 65535 && start < limit && len < limit, "ZIP64 \u8BF7\u5148\u89E3\u538B\uFF0C\u518D\u9009\u62E9\u5BFC\u5165\u6587\u4EF6\u5939");
  ensure(len <= 64 * 1024 * 1024 && start + len <= offset + end);
  const dir = await readView(file, start, len), files = [];
  stopIfCancelled(signal);
  let cursor = 0;
  for (let index = 0; index < n; index++) {
    stopIfCancelled(signal);
    ensure(cursor + 46 <= len && dir.getUint32(cursor, true) === 33639248);
    const u16 = (i) => dir.getUint16(cursor + i, true), u32 = (i) => dir.getUint32(cursor + i, true);
    const flags = u16(8), method = u16(10), crc = u32(16), packed = u32(20), size = u32(24);
    const nameLen = u16(28), step = 46 + nameLen + u16(30) + u16(32), local = u32(42);
    ensure(size < limit && packed < limit && local < limit, "ZIP64 \u8BF7\u5148\u89E3\u538B\uFF0C\u518D\u9009\u62E9\u5BFC\u5165\u6587\u4EF6\u5939");
    ensure(nameLen > 0 && cursor + step <= len && local + 30 <= start);
    ensure(!(flags & 1), "\u8BF7\u5148\u81EA\u884C\u89E3\u538B\u52A0\u5BC6\u6587\u4EF6\uFF0C\u518D\u9009\u62E9\u5BFC\u5165\u6587\u4EF6\u5939");
    const name = decodeUtf8(new Uint8Array(dir.buffer, dir.byteOffset + cursor + 46, nameLen));
    cursor += step;
    if (name.endsWith("/") || name.endsWith("\\")) {
      ensure(size === 0);
      filePath(name.replaceAll("\\", "/").replace(/\/+$/, ""));
      continue;
    }
    const path = filePath(name);
    if (!visible(path)) continue;
    if (method === 0) ensure(size === packed);
    if (method === 8 && size > 0) ensure(packed > 0);
    let verifiedSlice;
    async function read(readSignal) {
      stopIfCancelled(readSignal);
      if (verifiedSlice) return verifiedSlice;
      const header = await readView(file, local, 30);
      stopIfCancelled(readSignal);
      const localFlags = header.getUint16(6, true), localNameLen = header.getUint16(26, true);
      ensure(header.getUint32(0, true) === 67324752 && header.getUint16(8, true) === method);
      ensure(!(localFlags & 1), "\u8BF7\u5148\u81EA\u884C\u89E3\u538B\u52A0\u5BC6\u6587\u4EF6\uFF0C\u518D\u9009\u62E9\u5BFC\u5165\u6587\u4EF6\u5939");
      const first = local + 30 + localNameLen + header.getUint16(28, true);
      ensure(localNameLen === nameLen && first + packed <= start);
      const nameView = await readView(file, local + 30, localNameLen);
      ensure(decodeUtf8(new Uint8Array(nameView.buffer, nameView.byteOffset, localNameLen)) === name, "ZIP \u6587\u4EF6\u5934\u4E0E\u76EE\u5F55\u4E0D\u4E00\u81F4 " + path);
      if (!(localFlags & 8) && !(flags & 8)) {
        ensure(header.getUint32(14, true) === crc && header.getUint32(18, true) === packed && header.getUint32(22, true) === size, "ZIP \u6587\u4EF6\u5934\u6821\u9A8C\u4E0D\u4E00\u81F4 " + path);
      }
      const bytes = file.slice(first, first + packed);
      ensure(bytes.size === packed);
      let stream = bytes.stream();
      if (method === 8) {
        ensure(packed > 0, "\u6587\u4EF6\u89E3\u538B\u5931\u8D25 " + path);
        try {
          stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
        } catch {
          throw Error("\u6B64\u6D4F\u89C8\u5668\u65E0\u6CD5\u89E3\u538B\u3002\u53EF\u4EE5\u89E3\u538B\u540E\u5BFC\u5165\u6587\u4EF6\u5939\u3002");
        }
      } else ensure(method === 0 && size === packed, "\u8BF7\u5148\u89E3\u538B\uFF0C\u518D\u9009\u62E9\u5BFC\u5165\u6587\u4EF6\u5939");
      let checksum2 = 4294967295, total = 0;
      const checked = stream.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          stopIfCancelled(readSignal);
          total += chunk.byteLength;
          ensure(total <= size, "\u6587\u4EF6\u6821\u9A8C\u5931\u8D25 " + path);
          checksum2 = update(checksum2, chunk);
          if (method !== 0) controller.enqueue(chunk);
        }
      }));
      let data;
      try {
        data = await new Response(checked).blob();
      } catch (err) {
        stopIfCancelled(readSignal);
        if (isAbort(err)) throw err;
        if (err instanceof Error && err.message.startsWith("\u6587\u4EF6\u6821\u9A8C\u5931\u8D25")) throw err;
        throw Error("\u6587\u4EF6\u89E3\u538B\u5931\u8D25 " + path);
      }
      stopIfCancelled(readSignal);
      ensure(total === size && (checksum2 ^ 4294967295) >>> 0 === crc, "\u6587\u4EF6\u6821\u9A8C\u5931\u8D25 " + path);
      if (method === 0) verifiedSlice = bytes;
      return verifiedSlice ?? data;
    }
    files.push({ path, size, read });
  }
  ensure(cursor === len);
  return validatePaths(files);
}
async function checksum(blob, signal) {
  stopIfCancelled(signal);
  const reader = blob.stream().getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {
    });
  };
  signal?.addEventListener("abort", cancel, { once: true });
  let crc = 4294967295;
  try {
    while (true) {
      stopIfCancelled(signal);
      const { done, value } = await reader.read();
      stopIfCancelled(signal);
      if (done) return (crc ^ 4294967295) >>> 0;
      crc = update(crc, value);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
async function entryBlob(entry, path, signal) {
  stopIfCancelled(signal);
  const raw = entry.data;
  if (typeof raw !== "function") {
    if (isBlob(raw)) return raw;
    if (typeof raw === "string" || raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) return new Blob([raw]);
    throw Error("\u5BFC\u51FA\u6761\u76EE\u5185\u5BB9\u65E0\u6548 " + path);
  }
  if (!signal) {
    const r = await raw();
    ensure(isBlob(r), "\u5BFC\u51FA\u9644\u4EF6\u6570\u636E\u65E0\u6548 " + path);
    return r;
  }
  let cancel;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(new DOMException("\u5DF2\u53D6\u6D88", "AbortError"));
    signal.addEventListener("abort", cancel, { once: true });
  });
  const load = Promise.resolve().then(() => raw(signal));
  load.catch(() => {
  });
  try {
    const r = await Promise.race([load, cancelled]);
    ensure(isBlob(r), "\u5BFC\u51FA\u9644\u4EF6\u6570\u636E\u65E0\u6548 " + path);
    return r;
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
async function writeZip(entries, progress, signal) {
  stopIfCancelled(signal);
  ensure(Array.isArray(entries), "\u5BFC\u51FA\u6761\u76EE\u5217\u8868\u65E0\u6548");
  const files = [], central = [], seen = /* @__PURE__ */ new Set();
  let offset = 0, dirSize = 0;
  const large = "ZIP \u8D85\u8FC7 4 GiB \u6216\u6587\u4EF6\u6570\u91CF\u8FC7\u591A\u3002\u8BF7\u4F7F\u7528\u5B8C\u6574 .ink \u5907\u4EFD\u3002";
  ensure(entries.length < 65535, large);
  const date = /* @__PURE__ */ new Date();
  const dateBits = Math.max(1980, date.getFullYear()) - 1980 << 9 | date.getMonth() + 1 << 5 | date.getDate();
  const timeBits = date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1;
  for (const [i, entry] of entries.entries()) {
    stopIfCancelled(signal);
    ensure(entry !== null && typeof entry === "object" && !Array.isArray(entry), "\u5BFC\u51FA\u6761\u76EE\u65E0\u6548");
    const path = filePath(entry.path), name = enc.encode(path);
    ensure(name.length < 65535 && !seen.has(path), "\u91CD\u590D\u6216\u65E0\u6548\u7684\u6587\u4EF6\u540D " + path);
    seen.add(path);
    progress?.(i, entries.length, path);
    const blob = await entryBlob(entry, path, signal);
    ensure(isBlob(blob), "\u5BFC\u51FA\u9644\u4EF6\u6570\u636E\u65E0\u6548 " + path);
    ensure(blob.size < limit && offset + 30 + name.length + blob.size < limit, large);
    const crc = await checksum(blob, signal);
    stopIfCancelled(signal);
    const local = new DataView(new ArrayBuffer(30)), record = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 67324752, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 2048, true);
    local.setUint16(10, timeBits, true);
    local.setUint16(12, dateBits, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    record.setUint32(0, 33639248, true);
    record.setUint16(4, 20, true);
    new Uint8Array(record.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
    record.setUint32(42, offset, true);
    files.push(local, name, blob);
    central.push(record, name);
    offset += 30 + name.length + blob.size;
    dirSize += 46 + name.length;
  }
  ensure(dirSize < limit && offset + dirSize + 22 < limit, large);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 101010256, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...central, end], { type: "application/zip" });
}
export {directoryFiles, filePath, readZip, textCRC32, writeZip}
