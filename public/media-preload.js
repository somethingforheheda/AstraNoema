// Auto-generated from web/media-preload.ts by ops/web-build.ts. Do not edit directly.
const NORMAL_ROOT_MARGIN = "280px 0px", REDUCED_ROOT_MARGIN = "0px 0px";
const NORMAL_ROOT_MARGIN_PX = 280, NORMAL_PRELOAD_CONCURRENCY = 2, REDUCED_PRELOAD_CONCURRENCY = 1;
let networkAllows;
let onIdle;
function onMediaIdle(handler) {
  onIdle = handler;
}
function releaseMediaFetch(id) {
  onIdle?.(id);
}
function setMediaPreloadGate(allowed) {
  networkAllows = allowed;
  notifySubscribers();
}
let injectedPolicy = null;
let suppressedGlobal = null;
const subscribers = /* @__PURE__ */ new Set();
let activeConn = null;
let activeMotion = null;
let activeReconnect = false;
function readNetworkConnection() {
  if (typeof navigator === "undefined") return null;
  const raw = Reflect.get(navigator, "connection") ?? Reflect.get(navigator, "mozConnection") ?? Reflect.get(navigator, "webkitConnection");
  return raw && typeof raw === "object" ? raw : null;
}
function readNetworkInfo() {
  const conn = readNetworkConnection();
  if (!conn) return { saveData: false, connectionType: "", effectiveType: "" };
  return {
    saveData: Boolean(conn.saveData),
    connectionType: typeof conn.type === "string" ? conn.type : "",
    effectiveType: typeof conn.effectiveType === "string" ? conn.effectiveType : ""
  };
}
function prefersReducedMotion() {
  if (typeof document !== "undefined" && document.documentElement?.hasAttribute("data-still")) return true;
  if (typeof matchMedia === "function") {
    try {
      return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
    }
  }
  return false;
}
function notifySubscribers() {
  for (const cb of [...subscribers]) cb();
}
function attachEnvListeners() {
  const conn = !activeConn ? readNetworkConnection() : null;
  if (conn && typeof conn.addEventListener === "function") {
    activeConn = conn;
    conn.addEventListener("change", notifySubscribers);
  }
  if (!activeMotion && typeof matchMedia === "function") {
    try {
      const mq = matchMedia("(prefers-reduced-motion: reduce)");
      if (typeof mq.addEventListener === "function") {
        activeMotion = mq;
        mq.addEventListener("change", notifySubscribers);
      }
    } catch {
    }
  }
  if (!activeReconnect && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    activeReconnect = true;
    document.addEventListener("ink:reconnected", notifySubscribers);
  }
}
function detachEnvListeners() {
  if (activeConn) {
    activeConn.removeEventListener?.("change", notifySubscribers);
    activeConn = null;
  }
  if (activeMotion) {
    activeMotion.removeEventListener?.("change", notifySubscribers);
    activeMotion = null;
  }
  if (activeReconnect && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    activeReconnect = false;
    document.removeEventListener("ink:reconnected", notifySubscribers);
  }
}
function subscribeMediaPolicy(cb) {
  const first = subscribers.size === 0;
  subscribers.add(cb);
  if (first) attachEnvListeners();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscribers.delete(cb);
    if (subscribers.size === 0) detachEnvListeners();
  };
}
function getMediaPreloadPolicy() {
  if (injectedPolicy) return injectedPolicy;
  const raw = Reflect.get(globalThis, "boundlessMediaPreloadPolicy");
  return typeof raw === "function" && raw !== suppressedGlobal ? raw : null;
}
function setMediaPreloadPolicy(policy) {
  if (typeof policy === "function") {
    injectedPolicy = policy;
    suppressedGlobal = null;
  } else {
    injectedPolicy = null;
    suppressedGlobal = policy === null ? Reflect.get(globalThis, "boundlessMediaPreloadPolicy") : null;
  }
  notifySubscribers();
}
function resolvePreloadMode(media, kind, eager) {
  if (networkAllows && !networkAllows()) return "none";
  const net = readNetworkInfo(), reducedMotion = prefersReducedMotion();
  const ctx = {
    media,
    kind,
    eager,
    reducedMotion,
    saveData: net.saveData,
    connectionType: net.connectionType,
    effectiveType: net.effectiveType
  };
  const policy = getMediaPreloadPolicy();
  if (policy) {
    try {
      const picked = policy(ctx);
      if (picked === "none" || picked === "metadata" || picked === "auto")
        return reducedMotion && picked === "auto" ? "metadata" : picked;
    } catch {
    }
  }
  if (eager) return "metadata";
  return net.saveData || net.effectiveType === "slow-2g" || net.effectiveType === "2g" ? "none" : "metadata";
}
function reducePreloading() {
  if (prefersReducedMotion()) return true;
  if (typeof navigator === "undefined") return false;
  try {
    const gib = "deviceMemory" in navigator ? navigator.deviceMemory : void 0;
    if (typeof gib === "number" && gib > 0 && gib <= 2) return true;
  } catch {
  }
  try {
    const cores = navigator.hardwareConcurrency;
    return cores === 1 || cores === 2;
  } catch {
    return false;
  }
}
function maxPreloadConcurrency() {
  return reducePreloading() ? REDUCED_PRELOAD_CONCURRENCY : NORMAL_PRELOAD_CONCURRENCY;
}
function preloadRootMargin() {
  return reducePreloading() ? { css: REDUCED_ROOT_MARGIN, px: 0 } : { css: NORMAL_ROOT_MARGIN, px: NORMAL_ROOT_MARGIN_PX };
}
function createPreloadQueue(hooks) {
  const active = /* @__PURE__ */ new Set(), queue = [];
  const pickNext = () => {
    for (let i = 0; i < queue.length; i++) if (hooks.isEager(queue[i])) return i;
    for (let i = 0; i < queue.length; i++) if (hooks.isVisibleNow(queue[i])) return i;
    return 0;
  };
  const pump = () => {
    for (const item of [...active]) if (!hooks.isConnected(item)) active.delete(item);
    for (let i = queue.length - 1; i >= 0; i--)
      if (!hooks.isQueued(queue[i]) || !hooks.isConnected(queue[i])) queue.splice(i, 1);
    const limit = maxPreloadConcurrency();
    while (active.size < limit && queue.length > 0) {
      const idx = pickNext(), item = queue[idx];
      queue.splice(idx, 1);
      if (!item || !hooks.isQueued(item) || !hooks.isConnected(item)) continue;
      const mode = hooks.resolveMode(item);
      if (mode === "none") {
        hooks.onDeferredNone(item);
        continue;
      }
      active.add(item);
      hooks.onStart(item, mode);
    }
  };
  return {
    enqueue: (item) => {
      if (!hooks.isConnected(item) || active.has(item)) return;
      if (!queue.includes(item)) queue.push(item);
      pump();
    },
    dequeue: (item) => {
      const idx = queue.indexOf(item);
      if (idx >= 0) {
        queue.splice(idx, 1);
        hooks.onDequeue(item);
      }
    },
    release: (item) => {
      const idx = queue.indexOf(item);
      if (idx >= 0) queue.splice(idx, 1);
      if (active.delete(item)) pump();
    },
    hasActive: (item) => active.has(item),
    pump,
    clear: () => {
      active.clear();
      queue.length = 0;
    }
  };
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("bl:media-policy", (e) => {
    if (typeof CustomEvent === "function" && e instanceof CustomEvent) {
      if (e.detail === null) setMediaPreloadPolicy(null);
      else if (typeof e.detail === "function") setMediaPreloadPolicy(e.detail);
      else notifySubscribers();
    } else notifySubscribers();
  });
}
export {createPreloadQueue, getMediaPreloadPolicy, maxPreloadConcurrency, onMediaIdle, prefersReducedMotion, preloadRootMargin, releaseMediaFetch, resolvePreloadMode, setMediaPreloadGate, setMediaPreloadPolicy, subscribeMediaPolicy}
