// Auto-generated from web/ui.ts by ops/web-build.ts. Do not edit directly.
import {initMotion, retire, cancelRetired, menuIn, modalIn, bindSheet, reveal, surfaceState} from './motion.js'
import {icon} from './icons.js'
import {panelViewport, panelPosition, lockPanel} from './panels.js'
import {makePicker, closePicker} from './picker.js'
import {clamp, colors} from './model.js'
import {startSkin} from './skin.js'
function $(selector, root = document) {
  return root ? root.querySelector(selector) : null;
}
function $$(selector, root = document) {
  return root ? Array.from(root.querySelectorAll(selector)) : [];
}
const prefKey = () => globalThis.boundlessPref || "inkstone-ui";
let cached = {}, appearance = {};
try {
  cached = JSON.parse(localStorage.getItem(prefKey()) || "{}");
} catch {
}
try {
  appearance = JSON.parse(localStorage.getItem("boundless-appearance") || "{}");
} catch {
}
const pref = Object.assign({ theme: "dark", lang: "zh", sidebar: 270, collapsed: false, sections: {}, open: ["desk"], recent: ["desk", "tasks", "jot", "weekly", "journal", "guide", "media", "howtable"], views: {}, width: 720, highContrast: false, weekStart: 1, enterNewline: false, defaultFull: false, defaultSmall: false }, cached, appearance);
function L(...args) {
  const [zh, en] = args;
  return pref.lang === "zh" || en === void 0 ? zh : en;
}
function preferences() {
  try {
    localStorage.setItem(prefKey(), JSON.stringify(pref));
    localStorage.setItem("boundless-appearance", JSON.stringify({
      theme: pref.theme,
      lang: pref.lang,
      reduceMotion: !!pref.reduceMotion,
      highContrast: !!pref.highContrast,
      weekStart: pref.weekStart === 0 ? 0 : 1,
      enterNewline: !!pref.enterNewline,
      defaultFull: !!pref.defaultFull,
      defaultSmall: !!pref.defaultSmall
    }));
  } catch {
  }
  const rootEl = document.documentElement;
  const prevTheme = rootEl.dataset.theme || "", prevContrast = rootEl.dataset.contrast || "";
  const nextTheme = pref.theme === "system" ? matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light" : pref.theme;
  const nextContrast = pref.highContrast ? "high" : "";
  const themeChanged = !!prevTheme && (prevTheme !== nextTheme || prevContrast !== nextContrast);
  if (themeChanged) rootEl.setAttribute("data-theme-switching", "");
  rootEl.dataset.theme = nextTheme;
  rootEl.dataset.contrast = nextContrast;
  if (themeChanged) {
    void rootEl.offsetHeight;
    requestAnimationFrame(() => rootEl.removeAttribute("data-theme-switching"));
  }
  const lang = L("zh-CN", "en");
  if (rootEl.lang !== lang) rootEl.lang = lang;
  $("#shade")?.setAttribute("aria-label", L("\u6536\u8D77\u4FA7\u8FB9\u680F", "Close sidebar"));
  document.documentElement.style.setProperty("--sidebar", clamp(pref.sidebar, 204, 480) + "px");
  document.documentElement.style.setProperty("--peek", pref.width === 720 && !pref.resizedPeek ? "clamp(440px,50vw,1300px)" : clamp(pref.width, 380, 1300) + "px");
}
const DOM_PROPS = /* @__PURE__ */ new Set(["disabled", "checked", "selected", "hidden", "readOnly", "multiple", "autofocus", "value", "indeterminate", "controls", "muted", "draggable", "open"]);
function h(tag2, props, ...kids) {
  const e = document.createElement(tag2);
  if (typeof props === "string") e.className = props;
  else if (props) for (const [key, v] of Object.entries(props)) {
    if (v === null || v === void 0) continue;
    if (key === "style" && typeof v === "object") {
      for (const [prop, value] of Object.entries(v)) {
        if (value === null || value === void 0) continue;
        if (prop.startsWith("--")) e.style.setProperty(prop, String(value));
        else Reflect.set(e.style, prop, String(value));
      }
    } else if (key === "dataset") Object.assign(e.dataset, v);
    else if (key === "class") e.className = String(v);
    else if (key.startsWith("on") && typeof v === "function") e.addEventListener(key.slice(2), v);
    else if (key === "ref" && typeof v === "function") v(e);
    else if (DOM_PROPS.has(key)) Reflect.set(e, key, v);
    else e.setAttribute(key, String(v));
  }
  append(e, ...kids);
  return e;
}
function appendKids(el, kids) {
  for (const k of kids) {
    if (Array.isArray(k)) appendKids(el, k);
    else if (k !== void 0 && k !== null && typeof k !== "boolean") el.append(k instanceof Node ? k : String(k));
  }
}
function append(el, ...kids) {
  appendKids(el, kids);
  return el;
}
const div = (cls = "", ...kids) => h("div", cls, ...kids);
const span = (cls = "", ...kids) => h("span", cls, ...kids);
const grow = () => span("grow");
const line = () => h("div", "line");
const label = (text, ...children) => div("menu-label", text, ...children);
const note = (t) => div("muted note", t);
const tip = (txt, shortcut) => [txt, shortcut].filter(Boolean).join("\n");
let currentAction = null;
function btn(name, text, fn, cls = "btn", tooltip = "", size = 17) {
  const tipText = tooltip || "";
  const aria = typeof text === "string" && text || tipText.split("\n")[0] || (!text && typeof name === "string" ? name : null);
  const b = h(
    "button",
    {
      type: "button",
      class: cls,
      "aria-label": aria,
      "data-tip": tipText || null,
      onclick: (e) => {
        if (b.disabled || b.classList.contains("unavailable") || b.getAttribute("aria-disabled") === "true") return;
        e.stopPropagation();
        const prior = currentAction;
        currentAction = b;
        try {
          fn?.(e, b);
        } finally {
          currentAction = prior;
        }
      }
    },
    name ? icon(name, size) : null,
    typeof text === "string" && text ? span("truncate", text) : text
  );
  return b;
}
function ib(name, title, fn, cls = "", size = 18) {
  return btn(name, null, fn, "icon-btn " + cls, title || "", size);
}
function item(name, text, fn, after, extra = "") {
  const keep = extra.includes("keep");
  const unavailable = /\bunavailable\b/.test(extra);
  const el = btn(name, text, (e, b) => {
    if (b.disabled || b.classList.contains("unavailable") || b.getAttribute("aria-disabled") === "true") return;
    const prevOpener = opener, prevHint = openerHint;
    if (!keep) dismiss("select");
    fn?.(e, b);
    if (keep || !prevOpener && !prevHint) return;
    const restore = () => {
      const active = document.activeElement;
      if (!hasPop() && !isModal() && (!active || active === document.body || !active.isConnected)) restoreFocus(prevOpener, prevHint);
    };
    if (prevHint?.handle && !prevOpener?.isConnected) queueMicrotask(restore);
    else restore();
  }, "item " + extra);
  if (unavailable) {
    el.disabled = true;
    el.setAttribute("aria-disabled", "true");
  }
  if (after) append(el, grow(), typeof after === "string" ? span("meta truncate", after) : after);
  return el;
}
function toggle(text, active, fn, name = null) {
  const sw = span("switch" + (active ? " on" : ""), span("knob"));
  const b = item(name, text, () => {
    const next = b.getAttribute("aria-checked") !== "true";
    sw.classList.toggle("on", next);
    b.setAttribute("aria-checked", String(next));
    fn(next);
  }, sw, "keep");
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(!!active));
  return b;
}
function input(value, placeholder = "", change, opts = {}) {
  const { onkeydown, oninput, ...rest } = opts;
  const e = h("input", {
    class: "input",
    value: value == null ? "" : String(value),
    placeholder,
    "aria-label": placeholder || null,
    ...rest,
    oninput: (event) => {
      change?.(e.value, event);
      oninput?.(event);
    },
    onkeydown: (event) => {
      if (!isIME(event)) onkeydown?.(event);
    }
  });
  return e;
}
function select(options, value, change, cls = "input", config = {}) {
  return makePicker(h, L, options, value, change ?? void 0, cls, config);
}
function field(title, control) {
  const ctrl = control && typeof control === "object" ? control : null;
  if (ctrl?.matches?.(".picker:not([aria-label])") && typeof title === "string") ctrl.setAttribute?.("aria-label", title);
  return h("label", "field", span("field-title", title), control);
}
function tag(name, color = "gray", dot = false) {
  const safe = color && colors.includes(color) ? color : "gray";
  return span("tag color-" + safe + (dot ? " status" : ""), dot ? span("dot") : null, span("truncate", name));
}
function pageIcon(p, size = 18) {
  if (p?.icon) return h("span", { class: "emoji", style: { fontSize: +(size * 0.8).toFixed(1) + "px", width: size + "px", height: size + "px" } }, p.icon);
  return icon(p?.database ? "table" : p?.blocks?.some((b) => b.html || b.type !== "text") ? "page" : "blank", size);
}
function checkbox(checked, fn, aria = L("\u9009\u62E9", "Select"), mixed = false) {
  return h("input", { class: "tick", type: "checkbox", checked: !!checked, indeterminate: !!mixed, "aria-label": aria, onclick: (e) => e.stopPropagation(), onchange: (e) => fn?.(!!e.target.checked, e) });
}
const stop = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const rectSources = /* @__PURE__ */ new WeakMap();
const contextOrigins = /* @__PURE__ */ new WeakMap();
let contextOrigin = null;
function pos(target) {
  if (target instanceof Element || target instanceof Range) {
    const rect = target.getBoundingClientRect();
    if (target instanceof Element) rectSources.set(rect, target);
    return rect;
  }
  if (target && "clientX" in target && target.clientX != null) {
    const r = { top: target.clientY, bottom: target.clientY, left: target.clientX, right: target.clientX, width: 0, height: 0 };
    if ("type" in target && target.type === "contextmenu" && target.target instanceof Element) contextOrigins.set(r, target.target);
    return r;
  }
  return target || { top: innerHeight / 2, bottom: innerHeight / 2, left: innerWidth / 2, right: innerWidth / 2, width: 0, height: 0 };
}
const FOCUSABLE_SEL = 'button:not(:disabled):not(.unavailable):not([aria-disabled="true"]),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""],[tabindex]:not([tabindex="-1"])';
const MENU_ITEM_SEL = '.item:not(:disabled):not(.unavailable):not([aria-disabled="true"])';
const modalStack = [];
let onDismiss = null;
let anchor = null;
let releaseMenu = null;
let opener = null;
let openerHint = null;
let popOwnsFocus = false;
const isIME = (e) => !!(e?.isComposing || e?.keyCode === 229 || isComposingInput(e?.target));
function isFocusableVisible(el) {
  if (typeof HTMLElement === "undefined" || !(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.hidden || "disabled" in el && Boolean(el.disabled) || el instanceof HTMLInputElement && el.type === "hidden" || el.classList.contains("unavailable") || el.getAttribute("aria-disabled") === "true") return false;
  if (el.closest('[hidden],[inert],.leaving,[aria-hidden="true"],#workspace.closed:not(.float) #sidebar')) return false;
  return el.offsetHeight > 0 || el.getClientRects().length > 0;
}
function focusableControls(root) {
  if (!root) return [];
  return $$(FOCUSABLE_SEL, root).filter((x) => x.tabIndex >= 0 && isFocusableVisible(x));
}
function firstMenuEntry(root) {
  if (!root) return null;
  const found = $$(MENU_ITEM_SEL, root).find((x) => isFocusableVisible(x));
  return found || focusableControls(root)[0] || (root instanceof HTMLElement ? root : null);
}
function captureFocusHint(el) {
  if (typeof HTMLElement === "undefined" || !(el instanceof HTMLElement)) return null;
  const hint = {};
  if (el.dataset.menuAction) hint.menuAction = el.dataset.menuAction;
  if (el.parentElement?.classList.contains("block-handle")) {
    const page = el.closest("[data-doc]")?.dataset.doc;
    const block = el.closest("[data-bid]")?.dataset.bid;
    if (page && block) hint.handle = { page, block, grip: el.classList.contains("grip") };
  }
  const table = el.closest(".database[data-block]");
  if (table) hint.table = { page: table.closest("[data-doc]")?.dataset.doc, db: table.dataset.db, block: table.dataset.block };
  const aria = el.getAttribute("aria-label");
  if (aria) hint.aria = aria;
  if (el.closest("#dialog")) hint.scope = "dialog";
  else if (el.closest("#peek")) hint.scope = "peek";
  else if (el.closest("#bar")) hint.scope = "bar";
  else if (el.closest("#sidebar")) hint.scope = "sidebar";
  else if (el.closest("#scroll")) hint.scope = "scroll";
  const sideRow = el.closest(".side-page");
  if (sideRow) {
    hint.page = sideRow.dataset.page || "";
    hint.motionId = sideRow.dataset.motionId || "";
    if (el.classList.contains("side-ico")) hint.cls = "side-ico";
    else if (el.classList.contains("page-open")) hint.cls = "page-open";
  }
  const sec = el.closest("[data-section]");
  if (sec && el.classList.contains("section-text")) hint.section = sec.dataset.section || "";
  if (el.classList.contains("bl-nav-tab")) hint.navTab = true;
  const dbRow = el.closest("[data-row]");
  if (dbRow) hint.row = dbRow.dataset.row || "";
  return hint;
}
function findByHint(root, hint) {
  if (!root) return null;
  if (hint.handle) {
    const { page, block, grip } = hint.handle;
    const row = '[data-doc="' + CSS.escape(page) + '"] .block[data-bid="' + CSS.escape(block) + '"]';
    const button = root.querySelector(row + " > .block-handle > button" + (grip ? ".grip" : ":not(.grip)"));
    return isFocusableVisible(button) ? button : null;
  }
  if (hint.table) {
    const { page, block, db } = hint.table;
    const match = (el) => el.dataset.block === block && el.dataset.db === db && el.closest("[data-doc]")?.dataset.doc === page;
    if (!root.matches(".database[data-block]") || !match(root))
      root = $$(".database[data-block]", root).find(match) || null;
    if (!root) return null;
  }
  let found = null;
  if (hint.motionId) {
    const row = root.querySelector('.side-page[data-motion-id="' + CSS.escape(hint.motionId) + '"]');
    if (row) {
      if (hint.cls) found = row.querySelector("." + hint.cls);
      else if (hint.aria) found = Array.from(row.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === hint.aria) || null;
      if (!found) found = row.querySelector(".page-open");
    }
  }
  if (!found && hint.page) {
    const row = root.querySelector('.side-page[data-page="' + CSS.escape(hint.page) + '"]');
    if (row) {
      if (hint.cls) found = row.querySelector("." + hint.cls);
      else if (hint.aria) found = Array.from(row.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === hint.aria) || null;
      if (!found) found = row.querySelector(".page-open");
    }
  }
  if (!found && hint.section) found = root.querySelector('[data-section="' + CSS.escape(hint.section) + '"] .section-text');
  if (!found && hint.navTab) found = root.querySelector(".bl-nav-tab.active");
  if (!found && hint.row) {
    const row = root.querySelector('[data-row="' + CSS.escape(hint.row) + '"]');
    if (row) found = row.querySelector(".db-cell,[tabindex],button");
  }
  if (!found && hint.menuAction) found = $$("[data-menu-action]", root).find((b) => b.dataset.menuAction === hint.menuAction) || null;
  if (!found && hint.aria) {
    found = Array.from(root.querySelectorAll('button,[role="button"]')).find((b) => b.getAttribute("aria-label") === hint.aria) || null;
  }
  return isFocusableVisible(found) ? found : null;
}
function focusFallback(preferContainer) {
  const top = modalStack.at(-1);
  const containers = [
    preferContainer || null,
    top?.box || null,
    $("#peek .peek-overlay:not(.leaving) .peek-panel"),
    $("#bar"),
    $("#scroll"),
    !$("#workspace")?.classList.contains("closed") ? $("#sidebar") : null
  ];
  for (const c of containers) {
    if (!c || c.closest?.('[inert],.leaving,[hidden],[aria-hidden="true"]')) continue;
    const first = focusableControls(c)[0];
    if (first) {
      first.focus({ preventScroll: true });
      return first;
    }
    if (c instanceof HTMLElement && c.isConnected) {
      if (c.tabIndex < 0 && !c.hasAttribute("tabindex")) c.setAttribute("tabindex", "-1");
      c.focus({ preventScroll: true });
      return c;
    }
  }
  return null;
}
function restoreFocus(el, hint, preferContainer, fallback = true) {
  if (isFocusableVisible(el)) {
    el.focus({ preventScroll: true });
    return el;
  }
  if (hint) {
    let root = null;
    if (hint.scope === "dialog") root = modalStack.at(-1)?.box || $("#dialog .modal");
    else if (hint.scope === "peek") root = $("#peek .peek-overlay:not(.leaving) .peek-panel");
    else if (hint.scope === "bar") root = $("#bar");
    else if (hint.scope === "sidebar") root = !$("#workspace")?.classList.contains("closed") || $("#workspace")?.classList.contains("float") ? $("#sidebar") : null;
    else if (hint.scope === "scroll") root = $("#scroll");
    const relocated = findByHint(root, hint);
    if (relocated) {
      relocated.focus({ preventScroll: true });
      return relocated;
    }
  }
  return fallback ? focusFallback(preferContainer) : null;
}
function isOpener(e) {
  return !!opener && opener.isConnected && e.target instanceof Node && opener.contains(e.target) && !(e.target instanceof Element && e.target.closest("#pop,.pick-layer"));
}
function dismiss(reason = "close") {
  const popEl = $("#pop");
  const hadFocus = !!(popEl && document.activeElement && popEl.contains(document.activeElement));
  closeFlyout(false, true);
  closePicker();
  const cb = onDismiss, trigger = opener, hint = openerHint;
  onDismiss = null;
  releaseMenu?.();
  releaseMenu = null;
  anchor = null;
  opener = null;
  contextOrigin = null;
  openerHint = null;
  popOwnsFocus = false;
  if (popEl) {
    if (reason === "replace") popEl.replaceChildren();
    else retire(popEl, "menu");
  }
  const restore = (trigger || hint) && (reason === "escape" || reason === "toggle" || reason === "select" || reason === "close" && hadFocus);
  const returned = restore && restoreFocus(trigger, hint, null, false);
  hideTip();
  cb?.(reason);
  if (restore && !returned && !hasPop() && document.activeElement === document.body) focusFallback();
}
function menuSource(rect) {
  const source = rectSources.get(rect);
  if (!source || source.isConnected || !(source instanceof HTMLElement) || !source.dataset.menuAction) return source;
  const root = source.closest(".database[data-block]");
  if (!root) return source;
  const db = $$(".database[data-block]").find((el) => el.dataset.block === root.dataset.block && el.dataset.db === root.dataset.db);
  const replacement = db && $$("[data-menu-action]", db).find((el) => el.dataset.menuAction === source.dataset.menuAction);
  if (!replacement) return source;
  rectSources.set(rect, replacement);
  return replacement;
}
function pop(target, children, opts = {}) {
  const r = pos(target);
  const popHost = $("#pop");
  const prior = popHost?.firstElementChild || null;
  const priorOpener = opener, priorHint = openerHint;
  const fromPop = !!currentAction?.closest("#pop");
  const origin = contextOrigins.get(r) || (fromPop ? contextOrigin : null);
  const source = menuSource(r) || null;
  const button = source?.closest("button,[role=button],[role=gridcell],[role=columnheader]") || currentAction;
  let trigger = button?.isConnected && !button.closest("#pop,#format") ? button : null;
  if (!trigger && fromPop && priorOpener) trigger = priorOpener;
  if (!trigger && source instanceof Element && !source.closest("#pop,#format")) {
    trigger = source.querySelector(".page-open,button,[role=button]") || null;
  }
  const updating = !!prior && prior.dataset.kind === (opts.cls || "") && source === anchor && (source?.matches("input,textarea,[contenteditable]") || opts.cls === "slash-menu" || opts.cls === "mention-menu");
  dismiss("replace");
  cancelRetired("menu");
  $("#format")?.replaceChildren();
  opener = trigger;
  openerHint = trigger ? captureFocusHint(trigger) : fromPop ? priorHint : null;
  anchor = source;
  contextOrigin = origin;
  const box = div("popover " + (opts.cls || ""), children);
  box.dataset.kind = opts.cls || "";
  box.setAttribute("role", opts.role || "dialog");
  box.tabIndex = -1;
  if (opts.width) box.style.width = opts.width + "px";
  popHost?.replaceChildren(box);
  const unlock = popHost ? lockPanel(popHost) : () => {
  };
  let previousExpanded = trigger?.getAttribute("aria-expanded");
  trigger?.setAttribute("aria-expanded", "true");
  onDismiss = opts.close || null;
  let frame = 0;
  let bounds = r, above = opts.above;
  const place = () => {
    if (!box.isConnected || box !== $("#pop")?.firstElementChild || innerHeight <= 1 || innerWidth <= 1) return;
    const view = panelViewport();
    if (anchor?.isConnected && anchor.getClientRects().length) bounds = anchor.getBoundingClientRect();
    if (opts.anchorRect) bounds = opts.anchorRect() || bounds;
    const sheet = opts.sheet && bindSheet(box, dismiss);
    const limit = Math.max(0, view.height - 16);
    const fitRows = (height) => {
      if (!opts.minVertical) return;
      const room = height - (sheet ? 50 : 0);
      box.classList.toggle("menu-compact", room < opts.minVertical);
      box.classList.toggle("menu-tiny", room < opts.minVertical - 26);
    };
    const css = box.style;
    css.setProperty("--menu-height", Math.floor(limit) + "px");
    if (sheet) {
      fitRows(Math.min(limit, innerHeight * 0.75));
      css.left = css.top = css.maxWidth = "";
      css.bottom = Math.max(0, innerHeight - view.top - view.height) + "px";
      flyout?.reposition();
      return;
    }
    css.bottom = "";
    css.maxWidth = Math.max(0, Math.floor(view.width - 16)) + "px";
    const beside = opener?.dataset.menuAction === "view-settings";
    const row = opts.alignRow;
    const sideOffset = row?.offsetHeight ? Math.round((bounds.height - row.offsetHeight) / 2 - row.offsetTop) : 0;
    const p = panelPosition(bounds, view, box.offsetWidth, box.offsetHeight, { ...opts, above, beside, sideOffset, reserve: !!opener });
    if (opts.vertical) above = p.top < bounds.top;
    fitRows(p.maxHeight);
    css.setProperty("--menu-height", Math.floor(p.maxHeight) + "px");
    css.left = Math.round(p.left) + "px";
    css.top = Math.round(p.top) + "px";
    flyout?.reposition();
  };
  const adjust = () => {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  };
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(adjust) : null;
  observer?.observe(box);
  if (source) observer?.observe(source);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", adjust);
  viewport?.addEventListener("scroll", adjust);
  const restore = (buttonEl) => {
    if (!buttonEl) return;
    if (previousExpanded == null) buttonEl.removeAttribute("aria-expanded");
    else buttonEl.setAttribute("aria-expanded", previousExpanded);
  };
  box.bindTrigger = (next) => {
    if (!(next instanceof HTMLElement) || !next.isConnected || next === opener || box !== $("#pop")?.firstElementChild) return;
    restore(opener);
    if (anchor) observer?.unobserve?.(anchor);
    opener = anchor = next;
    contextOrigin = null;
    openerHint = captureFocusHint(next);
    rectSources.set(r, next);
    previousExpanded = opener.getAttribute("aria-expanded");
    opener.setAttribute("aria-expanded", "true");
    observer?.observe(next);
    adjust();
  };
  releaseMenu = () => {
    unlock();
    observer?.disconnect();
    cancelAnimationFrame(frame);
    viewport?.removeEventListener("resize", adjust);
    viewport?.removeEventListener("scroll", adjust);
    restore(opener);
  };
  place();
  if (!updating) menuIn(box, bounds);
  const keepTyping = opts.focus === false || opts.arrows === false && !opts.focus || !opts.focus && !trigger && source?.matches("input,textarea,[contenteditable]") && document.activeElement === source;
  popOwnsFocus = !keepTyping && opts.role !== "listbox" && !/\b(?:slash-menu|mention-menu|bl-typeahead|block-menu)\b/.test(opts.cls || "");
  if (opts.focus) {
    focusSoon(opts.focus === true ? $("input,textarea,[contenteditable]", box) || firstMenuEntry(box) : opts.focus, opts.select);
  } else if (!keepTyping) {
    focusSoon(firstMenuEntry(box));
  }
  if (opts.arrows !== false) menuKeys(box, !!opts.active);
  box.reposition = place;
  return box;
}
const hasPop = () => !!$("#pop")?.firstChild;
const menuAnchoredIn = (root) => !!(root && (opener && root.contains(opener) || anchor instanceof Element && root.contains(anchor) || contextOrigin && root.contains(contextOrigin)));
function rebindMenu(previous, next) {
  if (!opener || !previous.contains(opener) || !opener.dataset.menuAction) return;
  const replacement = $$("[data-menu-action]", next).find((b) => b.dataset.menuAction === opener?.dataset.menuAction);
  if (replacement) $("#pop")?.firstElementChild?.bindTrigger?.(replacement);
}
function rebindMenuIn(container) {
  if (!container || !hasPop() || !openerHint) return;
  if (opener?.isConnected && container.contains(opener)) return;
  const replacement = findByHint(container, openerHint);
  if (replacement) $("#pop")?.firstElementChild?.bindTrigger?.(replacement);
}
let flyout = null, flyoutId = 0;
function closeFlyout(focus = false, immediate = false) {
  if (!flyout) return;
  const { button, layer, dispose } = flyout;
  flyout = null;
  dispose();
  button.removeAttribute("aria-controls");
  button.setAttribute("aria-expanded", "false");
  if (focus && button.isConnected) button.focus({ preventScroll: true });
  if (!immediate && !layer.matches(".submenu-sheet-layer") && !layer.querySelector(".submenu-inline")) retire(layer, "flyout");
  layer.remove();
}
function submenu(name, text, children, { mobileSheet = false, onClose } = {}) {
  let timer;
  const clear = () => clearTimeout(timer);
  const button = btn(name, text, (e) => {
    clear();
    if (flyout?.button === button) closeFlyout(true);
    else open(e?.detail === 0);
  }, "item submenu-trigger");
  button.append(grow(), icon("right", 14));
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-haspopup", "dialog");
  function open(focus) {
    clear();
    if (!button.isConnected || !button.closest("#pop")) return;
    if (flyout?.button === button) {
      if (focus) firstMenuEntry(flyout.panel)?.focus({ preventScroll: true });
      return;
    }
    closeFlyout(false, true);
    cancelRetired("flyout");
    const root = button.closest(".popover");
    if (!root) return;
    const back = mobileSheet ? ib("left", L("\u8FD4\u56DE\u83DC\u5355", "Back to menu"), () => closeFlyout(true), "", 16) : null;
    const header = back ? div("submenu-sheet-head", back, span("", text)) : null;
    const panel = div("", children());
    panel.id = "menu-options-" + ++flyoutId;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", text);
    panel.tabIndex = -1;
    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-expanded", "true");
    const backdrop = mobileSheet ? div("submenu-sheet-backdrop") : null;
    if (backdrop) onBackdrop(backdrop, () => closeFlyout(true));
    const layer = div("submenu-layer", panel);
    let mode = "", unlock = null, previousInert = false;
    const releaseSheet = () => {
      if (!unlock) return;
      root.inert = previousInert;
      unlock();
      unlock = null;
      backdrop?.remove();
      header?.remove();
    };
    const reposition = () => {
      if (flyout?.panel !== panel) return;
      if (!button.isConnected || mode && !panel.isConnected) return closeFlyout();
      const phone = matchMedia("(max-width:680px)").matches;
      const next = phone ? mobileSheet ? "sheet" : "inline" : "popup";
      if (next !== mode) {
        clear();
        const active = document.activeElement;
        const inPanel = panel.contains(active);
        const sheet = next === "sheet", inline = next === "inline";
        const focusBack = sheet && (!mode || root.contains(active));
        mode = next;
        releaseSheet();
        layer.classList.toggle("submenu-sheet-layer", sheet);
        panel.classList.toggle("popover", !inline);
        panel.classList.toggle("submenu-pop", !phone);
        panel.classList.toggle("submenu-inline", inline);
        panel.style.left = panel.style.top = panel.style.maxWidth = panel.style.bottom = "";
        panel.style.removeProperty("--menu-height");
        const parent = inline ? button.parentElement : $("#pop");
        if (parent && layer.parentElement !== parent) {
          const before = inline ? button.nextSibling : null;
          if (layer.isConnected && parent.moveBefore) parent.moveBefore(layer, before);
          else parent.insertBefore(layer, before);
        }
        if (sheet && backdrop && header) {
          layer.prepend(backdrop);
          panel.prepend(header);
          previousInert = root.inert;
          root.inert = true;
          unlock = lockPanel(layer);
        }
        if (mobileSheet) bindSheet(panel, () => closeFlyout(true), "submenu-sheet");
        if (focusBack) back?.focus({ preventScroll: true });
        else if (inPanel && document.activeElement === document.body)
          (active === back ? button : active)?.focus({ preventScroll: true });
      }
      if (mode === "inline") return;
      const view = panelViewport();
      if (mode === "sheet") {
        const search = root.querySelector(".page-menu-search")?.getBoundingClientRect();
        const reserve = search ? clamp(search.bottom - view.top + 8, 56, Math.max(56, view.height * 0.3)) : 56;
        panel.style.setProperty("--menu-height", Math.max(0, view.height - reserve) + "px");
        panel.style.bottom = Math.max(0, innerHeight - view.top - view.height) + "px";
        return;
      }
      const r = pos(button);
      panel.style.setProperty("--menu-height", Math.max(0, view.height - 16) + "px");
      panel.style.maxWidth = Math.max(0, view.width - 16) + "px";
      const p = panelPosition(r, view, panel.offsetWidth, panel.offsetHeight, { side: true, gap: 4 });
      panel.style.left = Math.round(p.left) + "px";
      panel.style.top = Math.round(p.top) + "px";
    };
    root.addEventListener("scroll", reposition);
    flyout = { button, panel, layer, reposition, dispose() {
      clear();
      onClose?.();
      releaseSheet();
      root.removeEventListener("scroll", reposition);
    } };
    reposition();
    if (mode === "inline") {
      reveal(panel, 0, -5);
      panel.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (mode === "sheet") {
      reveal(panel, 0, 14, 180);
    } else {
      menuIn(panel, pos(button));
    }
    panel.onpointerenter = clear;
    panel.onpointerleave = leave;
    menuKeys(panel);
    panel.onkeydown = (e) => {
      if (e.key === "ArrowLeft" && !isIME(e) && !(e.target instanceof Element && e.target.matches("input,textarea,[contenteditable=true],[contenteditable=plaintext-only]"))) {
        stop(e);
        closeFlyout(true);
      }
    };
    if (focus && mode !== "sheet") firstMenuEntry(panel)?.focus({ preventScroll: true });
  }
  function leave(e) {
    clear();
    if (e.pointerType === "mouse" && flyout?.button === button && flyout.panel.matches(".submenu-pop")) timer = setTimeout(() => {
      if (flyout?.button === button && !flyout.panel.matches(":focus-within")) closeFlyout();
    }, 205);
  }
  button.onpointerenter = (e) => {
    clear();
    if (e.pointerType === "mouse" && !matchMedia("(max-width:680px)").matches) timer = setTimeout(() => {
      if (!matchMedia("(max-width:680px)").matches && !flyout?.panel.contains(document.activeElement)) open(false);
    }, 145);
  };
  button.onpointerleave = leave;
  button.onkeydown = (e) => {
    if (isIME(e)) return;
    if (e.key === "ArrowRight") {
      stop(e);
      open(true);
    } else if (e.key === "ArrowLeft" && flyout?.button === button) {
      stop(e);
      closeFlyout(true);
    }
  };
  return button;
}
function menuKeys(root, active = false) {
  const controls = () => $$(MENU_ITEM_SEL, root).filter((x) => isFocusableVisible(x));
  if (active) controls()[0]?.classList.add("current");
  root.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && e.target.closest("button")) $(".current", root)?.classList.remove("current");
  });
  root.addEventListener("pointerover", (event) => {
    if (root.contains(document.activeElement) && document.activeElement?.matches("input,[contenteditable]")) return;
    if (event.pointerType !== "touch" && event.target instanceof Element && event.target.closest(".item")) $(".current", root)?.classList.remove("current");
  });
  root.addEventListener("keydown", (event) => {
    if (root.classList.contains("submenu-inline")) return;
    const target = event.target instanceof Element ? event.target : null;
    if (isIME(event) || event.defaultPrevented || target?.matches(".picker,textarea,input[type=date],input[type=number]")) return;
    const inInput = !!target?.matches("input,[contenteditable=true],[contenteditable=plaintext-only]");
    const items = controls();
    if (!items.length) return;
    const last = $(".current", root);
    if (event.key === "ArrowRight" && last?.matches(".submenu-trigger") && items.includes(last)) {
      if (!inInput || !event.target.value) {
        stop(event);
        last.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: false, cancelable: true }));
        return;
      }
    }
    if (!["ArrowUp", "ArrowDown", "Enter"].includes(event.key) && !(!inInput && ["Home", "End"].includes(event.key))) return;
    if (event.key === "Enter") {
      const focusedItem = !inInput ? target?.closest(".item") || null : null;
      const chosen = last && items.includes(last) ? last : focusedItem && items.includes(focusedItem) ? focusedItem : null;
      if (chosen) {
        stop(event);
        chosen.click();
      }
      return;
    }
    stop(event);
    last?.classList.remove("current");
    const itemTarget = last || target?.closest(".item") || null;
    const idx = itemTarget ? items.indexOf(itemTarget) : -1;
    const nextIdx = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : idx === -1 ? event.key === "ArrowDown" ? 0 : items.length - 1 : (idx + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
    const current = items[nextIdx];
    if (!inInput) current.focus({ preventScroll: true });
    current.classList.add("current");
    current.scrollIntoView({ block: "nearest" });
  });
}
const isModal = () => !!$("#dialog")?.firstChild;
function pruneModals(end = false) {
  if (!modalStack.length) return;
  const host = $("#dialog");
  const first = end ? 0 : modalStack.findIndex(({ dim, box }) => !host || dim.parentElement !== host || box.parentElement !== dim);
  if (first < 0) return;
  const lost = modalStack.splice(first).reverse();
  for (const entry of lost) {
    entry.dim.remove();
    entry.releaseDialog?.();
  }
  const parent = modalStack.at(-1);
  if (parent) {
    parent.dim.inert = false;
    parent.dim.removeAttribute("aria-hidden");
  }
  for (const entry of lost) entry.afterModal?.();
}
const pickerValues = /* @__PURE__ */ new WeakMap();
function closeModal(replacing) {
  const isReplacing = replacing === true;
  pruneModals();
  const host = $("#dialog");
  if (!host) return;
  dismiss(isReplacing ? "replace" : "close");
  const top = modalStack.pop();
  if (!top) {
    if (host.firstChild) retire(host, "modal");
    return;
  }
  top.releaseDialog?.();
  const beneath = modalStack.at(-1);
  if (beneath) {
    top.dim.remove();
    beneath.dim.inert = false;
    beneath.dim.removeAttribute("aria-hidden");
    if (!isReplacing) restoreFocus(top.initialFocus, top.initialFocusHint, beneath.box);
  } else {
    if (isReplacing) top.dim.remove();
    else retire(host, "modal");
    if (!isReplacing) restoreFocus(top.initialFocus, top.initialFocusHint);
  }
  top.afterModal?.();
}
let pointerKind = "mouse";
let lastOutside = null;
function rememberOutside(e) {
  if (e.detail && e.button === 0) lastOutside = {
    x: e.clientX,
    y: e.clientY,
    kind: "pointerType" in e && e.pointerType || pointerKind,
    until: performance.now() + 320,
    down: false,
    fading: false,
    blocked: false
  };
}
function repeatsOutside(e) {
  const g = lastOutside;
  if (!g) return false;
  const down = e.type === "pointerdown";
  const touch = g.kind === "touch";
  if (hasPop() || isModal() || e.button !== 0 || !down && !e.detail || ("pointerType" in e && e.pointerType || pointerKind) !== g.kind || down && g.blocked || (!g.down || down) && performance.now() >= g.until || Math.hypot(e.clientX - g.x, e.clientY - g.y) > (touch ? 12 : 5)) {
    lastOutside = null;
    return false;
  }
  if (down) {
    g.down = true;
    g.fading = !!document.querySelector(".popover.leaving,.dim.leaving");
    return g.fading;
  }
  g.down = false;
  g.blocked = e.detail >= 2 || touch && g.fading;
  if (!g.blocked || e.type === "dblclick") lastOutside = null;
  return g.blocked;
}
function onBackdrop(layer, close) {
  let pressed = false;
  layer.addEventListener("pointerdown", (e) => {
    pressed = e.target === layer;
    if (pressed) stop(e);
  }, true);
  layer.addEventListener("pointercancel", () => {
    pressed = false;
  });
  layer.addEventListener("click", (e) => {
    if (pressed && e.target === layer) {
      stop(e);
      if (layer.parentElement === $("#dialog") && e instanceof MouseEvent) rememberOutside(e);
      close();
    }
    pressed = false;
  });
}
function modal(children, opts = {}) {
  pruneModals();
  if (!modalStack.length && window.matchMedia?.("(max-width:760px)").matches)
    document.dispatchEvent(new Event("ink:modal-open"));
  const stack = !!opts.stack && modalStack.length > 0;
  const topBefore = modalStack.at(-1);
  const prior = !stack && topBefore ? surfaceState(topBefore.box) : null;
  let inheritedFocus = null;
  let inheritedHint = null;
  if (!stack && modalStack.length) {
    inheritedFocus = modalStack[0].initialFocus;
    inheritedHint = modalStack[0].initialFocusHint;
    while (modalStack.length) closeModal(true);
  }
  dismiss("close");
  $("#format")?.replaceChildren();
  const savedFocus = stack && topBefore ? currentAction && topBefore.box.contains(currentAction) ? currentAction : topBefore.box.contains(document.activeElement) ? document.activeElement : topBefore.box : inheritedFocus && !$("#dialog")?.contains(inheritedFocus) ? inheritedFocus : document.activeElement;
  const savedHint = stack ? captureFocusHint(savedFocus) : inheritedFocus && savedFocus === inheritedFocus ? inheritedHint : captureFocusHint(savedFocus);
  const box = h("div", { class: "modal " + (opts.cls || ""), role: "dialog", "aria-modal": "true", "aria-label": opts.title || L("\u5DE5\u4F5C\u533A", "Workspace"), tabindex: -1 }, children);
  if (opts.width) box.style.width = opts.width + "px";
  const dim = div("dim", box);
  const live = () => box.parentElement === dim && dim.isConnected && dim.parentElement === $("#dialog") && modalStack.at(-1)?.box === box;
  for (const event of ["click", "keydown", "submit", "change", "drop"]) box.addEventListener(event, (e) => {
    if (!live() || e.target instanceof Element && e.target.closest("[inert]")) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  for (const event of ["focusin", "change"]) box.addEventListener(event, (e) => {
    const fieldEl = e.target;
    if (fieldEl instanceof HTMLElement && fieldEl.matches(".picker") && "value" in fieldEl) pickerValues.set(fieldEl, String(fieldEl.value));
  });
  if (stack) dim.style.zIndex = String(50 + modalStack.length);
  if (!opts.strict) onBackdrop(dim, () => {
    if (live()) closeModal();
  });
  cancelRetired("modal");
  const fields = stack && opts.focus === false ? 'input:not([type="checkbox"]),textarea' : "input,textarea";
  if (!opts.strict && !opts.focus && !opts.cls && !box.querySelector(fields)) {
    box.reposition = () => bindSheet(box, () => {
      if (live()) closeModal();
    });
    box.reposition();
  }
  const dialogHost = $("#dialog");
  if (stack && topBefore) {
    topBefore.dim.inert = true;
    topBefore.dim.setAttribute("aria-hidden", "true");
    dialogHost?.append(dim);
  } else {
    dialogHost?.replaceChildren(dim);
  }
  const release = lockPanel(box);
  const observer = new MutationObserver(() => pruneModals());
  for (const node of [dim, dim.parentElement, document.body]) if (node) observer.observe(node, { childList: true });
  modalStack.push({
    dim,
    box,
    releaseDialog: () => {
      observer.disconnect();
      release();
    },
    afterModal: opts.close || null,
    busyContent: opts.busyContent,
    initialFocus: savedFocus,
    initialFocusHint: savedHint,
    strict: !!opts.strict || /\bstrict\b/.test(opts.cls || "")
  });
  modalIn(dim, box, prior);
  const dest = opts.focus === false ? box : opts.focus === true ? $("input,textarea", box) || box : opts.focus || $("input,textarea", box) || box;
  focusSoon(dest, opts.select);
  if (opts.arrows) menuKeys(box, opts.active);
  return box;
}
const modalHead = (title) => div("modal-head", h("h2", "", title), grow(), ib("x", L("\u5173\u95ED", "Close"), () => closeModal()));
function confirmAction(title, body, run, ok = L("\u786E\u8BA4", "Confirm"), danger = false, cancel = null) {
  const parent = modalStack.at(-1), picker = document.activeElement;
  const previous = currentAction || !picker ? void 0 : pickerValues.get(picker);
  const restoreChoice = () => {
    if (previous !== void 0 && picker && parent?.box.contains(picker)) {
      picker.value = previous;
      pickerValues.set(picker, previous);
    }
  };
  let confirmed = false;
  const submit = btn(null, ok, () => {
    if (confirmed) return;
    confirmed = true;
    const finishParent = parent && !parent.strict;
    closeModal(finishParent);
    try {
      const raw = run();
      let task = raw && typeof raw === "object" ? raw : null;
      const content = parent?.busyContent;
      if (content && task?.finally && modalStack.at(-1) === parent) {
        const prior = content.hasAttribute("inert");
        content.setAttribute("inert", "");
        parent.box.setAttribute("aria-busy", "true");
        task = task.finally(() => {
          content.toggleAttribute("inert", prior);
          parent.box.removeAttribute("aria-busy");
        });
      }
      if (task?.catch) task.catch((error) => {
        if (parent && modalStack.at(-1) === parent) restoreChoice();
        fail(error);
      });
    } finally {
      if (finishParent && modalStack.at(-1) === parent) {
        if (parent.box.getAttribute("aria-busy") === "true") parent.box.focus({ preventScroll: true });
        else closeModal();
      }
    }
  }, danger ? "btn danger-fill" : "btn primary");
  const close = () => {
    if (confirmed) return;
    restoreChoice();
    if (!parent && cancel) queueMicrotask(() => {
      if (!isModal() && $("#dialog")) cancel();
    });
  };
  modal([modalHead(title), div("modal-body", body), div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), () => closeModal(), "btn border"), submit)], { width: 410, title, focus: false, stack: true, close });
}
function textDialog(title, initial, submit, placeholder, multiline) {
  const field2 = multiline ? h("textarea", { class: "input", value: initial, rows: 5, placeholder }) : input(initial, placeholder);
  const go = () => submit(field2.value || "");
  field2.addEventListener("keydown", (e) => {
    if (!isIME(e) && e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
      stop(e);
      go();
    }
  });
  modal([modalHead(title), div("modal-body", field2), div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), () => closeModal(), "btn border"), btn(null, L("\u5B8C\u6210", "Done"), go, "btn primary"))], { width: 420, title, select: true, stack: true });
}
function promptText(title, initial, onSave, placeholder = "", multiline = false) {
  textDialog(title, initial, (v) => {
    closeModal();
    const result = onSave(v);
    const task = result && typeof result === "object" ? result : null;
    if (task?.catch) task.catch(fail);
  }, placeholder, multiline);
}
function promptEdit(title, initial, apply, placeholder = "", multiline = false) {
  textDialog(title, initial, (v) => {
    const active = modalStack.at(-1);
    if (active && apply(v) && modalStack.at(-1) === active) closeModal();
  }, placeholder, multiline);
}
function focusSoon(e, select2 = false) {
  if (!e) return;
  queueMicrotask(() => {
    if (!e.isConnected || "disabled" in e && Boolean(e.disabled) || e.closest("[inert],.leaving,[aria-hidden=true]")) return;
    e.focus({ preventScroll: true });
    if (select2 && "select" in e && typeof e.select === "function") e.select();
  });
}
let toastTimer;
function toast(text, action, fn, duration = 3200) {
  clearTimeout(toastTimer);
  const root = $("#toast");
  if (!root) return;
  const close = () => {
    retire(root, "toast");
    clearTimeout(toastTimer);
  };
  root.replaceChildren(div("toast", span("", text), action && btn(null, action, () => {
    close();
    fn?.();
  }, "btn toast-link"), ib("x", L("\u5173\u95ED", "Close"), close, "", 15)));
  cancelRetired("toast");
  reveal(root.firstElementChild, 0, 8);
  toastTimer = setTimeout(close, duration);
}
function fail(err) {
  const e = err && typeof err === "object" ? err : null;
  if (e?.name !== "AbortError") toast(e?.name === "QuotaExceededError" ? L("\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8BF7\u5BFC\u51FA\u5907\u4EFD\u3002", "Storage is full. Please export a backup.") : typeof e?.message === "string" && e.message || String(err), null, null, 6500);
}
function download(blob, name, signal) {
  if (signal?.aborted) return;
  const url = typeof blob === "string" ? blob : URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 160), rel: "noopener noreferrer" });
  if (typeof blob !== "string") {
    const release = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", release);
      URL.revokeObjectURL(url);
    };
    const timer = setTimeout(release, 6e4);
    signal?.addEventListener("abort", release, { once: true });
  }
  document.body.append(a);
  try {
    a.click();
  } finally {
    a.remove();
  }
}
function fileInput(accept, multiple = false, directory = false, finish) {
  const el = h("input", { type: "file", accept: accept ?? null, multiple, hidden: true, webkitdirectory: directory ? "" : null });
  let active = true;
  const done = (files) => {
    if (!active) return;
    active = false;
    el.remove();
    finish?.(files);
  };
  el.onchange = () => done([...el.files || []]);
  el.oncancel = () => done([]);
  return el;
}
function pickFiles(accept, multiple = false, directory = false) {
  return new Promise((resolve) => {
    const el = fileInput(accept, multiple, directory, resolve);
    document.body.append(el);
    el.click();
  });
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const tmp = h("textarea", { style: { position: "fixed", top: "-500px" }, value: text }), last = document.activeElement;
    document.body.append(tmp);
    tmp.focus();
    tmp.select?.();
    const ok = document.execCommand("copy");
    tmp.remove();
    last?.focus({ preventScroll: true });
    if (!ok) {
      promptText(L("\u590D\u5236\u5185\u5BB9", "Copy"), text, () => {
      });
      return;
    }
  }
  toast(L("\u5DF2\u590D\u5236", "Copied"));
}
function dragResize(event, update, done, rollback) {
  stop(event);
  const x = event.clientX, y = event.clientY, id = "pointerId" in event ? event.pointerId : void 0;
  const handle = event.currentTarget instanceof Element ? event.currentTarget : null;
  const ctrl = new AbortController();
  const options = { signal: ctrl.signal, capture: true };
  const matches = (e) => id == null || e.pointerId == null || e.pointerId === id;
  let lastX = x, lastY = y, moved = false;
  const move = (e) => {
    if (!matches(e) || ctrl.signal.aborted) return;
    if (handle && !handle.isConnected) return abort();
    if (e.clientX === lastX && e.clientY === lastY) return;
    if (!moved) {
      moved = true;
      document.body.classList.add("resizing");
    }
    lastX = e.clientX;
    lastY = e.clientY;
    update(lastX - x, lastY - y, e);
  };
  const finish = (e) => {
    if (ctrl.signal.aborted) return;
    ctrl.abort();
    document.body.classList.remove("resizing");
    if (e) done?.(e);
    else rollback?.();
  };
  const abort = () => finish();
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", (e) => {
    if (!matches(e)) return;
    move(e);
    finish(e);
  }, options);
  window.addEventListener("pointercancel", (e) => {
    if (matches(e)) abort();
  }, options);
  window.addEventListener("lostpointercapture", (e) => {
    if (matches(e) && e.target === handle) abort();
  }, options);
  window.addEventListener("blur", abort, { signal: ctrl.signal });
  window.addEventListener("pointerdown", abort, options);
  window.addEventListener("bl:end", abort, options);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) abort();
  }, options);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      abort();
    }
  }, options);
  return abort;
}
function prettyTime(stamp, clock = false) {
  if (!stamp) return "";
  const d = new Date(stamp);
  return d.toLocaleDateString(L("zh-CN", "en-US"), { month: "short", day: "numeric", year: d.getFullYear() !== (/* @__PURE__ */ new Date()).getFullYear() ? "numeric" : void 0, ...clock ? { hour: "2-digit", minute: "2-digit" } : {} });
}
function sizeText(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return Math.round(n) + " B";
  const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** unit).toFixed(unit > 2 ? 2 : 1) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit];
}
let tipTimer, tipNode = null;
function hideTip() {
  clearTimeout(tipTimer);
  const t = $("#tooltip");
  if (t && !t.hidden) t.hidden = true;
  tipNode = null;
}
let imeTarget = null, imeId = 0;
const isComposingInput = (target) => !!imeTarget && (!target || imeTarget === target);
const inputSession = (target) => isComposingInput(target) ? imeId : 0;
function bindComposition(root) {
  let watcher;
  let sawPreedit = false;
  const finish = (target, recovered = true) => {
    if (!target || target !== imeTarget) return;
    imeTarget = null;
    sawPreedit = false;
    watcher?.disconnect();
    watcher = void 0;
    if (recovered && target.isConnected) target.dispatchEvent(new Event("ink:composition-recovered"));
    root.dispatchEvent(new Event("ink:composition-finished"));
  };
  root.addEventListener("compositionstart", (e) => {
    finish(imeTarget);
    imeTarget = e.target;
    imeId++;
    const field2 = e.target;
    if (field2?.isConnected) {
      watcher = new MutationObserver(() => {
        if (!field2.isConnected) finish(field2);
      });
      for (let node = field2.parentNode; node; node = node.parentNode) watcher.observe(node, { childList: true });
    }
  }, true);
  for (const name of ["compositionend", "focusout"]) {
    root.addEventListener(name, (e) => finish(e.target, name !== "compositionend"), true);
  }
  const input2 = (e) => {
    if (!imeTarget || e.target !== imeTarget) return;
    if (e.isComposing || /composition/i.test(e.inputType)) {
      if (e.isTrusted && e.isComposing) sawPreedit = true;
    } else if (e.inputType) finish(e.target);
  };
  root.addEventListener("beforeinput", input2, true);
  root.addEventListener("input", (e) => input2(e), true);
  root.addEventListener("keydown", (e) => {
    if (sawPreedit && e.isTrusted && e.isComposing === false && e.keyCode && e.keyCode !== 229 && !["Shift", "Alt", "Control", "Meta", "Dead", "Process", "Unidentified"].includes(e.key)) finish(e.target);
    if (!(e.isComposing || e.keyCode === 229 || isComposingInput(e.target))) return;
    const target = e.target && typeof e.target === "object" ? e.target : null;
    if (!target?.closest?.("input,textarea,[contenteditable=true],[contenteditable=plaintext-only]")) return;
    e.stopPropagation();
  }, true);
}
function bindGripInput() {
  const root = document.documentElement;
  const group = ".simple-grip,.block-handle,.row-tools";
  let keyboard = false;
  const set = (next) => {
    if (next === keyboard) return;
    keyboard = next;
    root.toggleAttribute("data-grip-keys", keyboard);
  };
  const focus = (e) => {
    const el = e.target;
    set(el instanceof Element && !!el.closest(group) && el.matches(":focus-visible"));
  };
  const pointer = () => set(false);
  window.addEventListener("focusin", focus, true);
  window.addEventListener("focusout", pointer, true);
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof Element && e.target.closest(group)) set(true);
  }, true);
  window.addEventListener("pointermove", pointer, { capture: true, passive: true });
  window.addEventListener("pointerdown", pointer, { capture: true, passive: true });
  window.addEventListener("bl:end", pointer);
}
function bindControlScopes() {
  const active = /* @__PURE__ */ new Map();
  function set(key, node) {
    const old = active.get(key);
    if (node === old) return;
    old?.removeAttribute(key);
    if (node) {
      node.setAttribute(key, "");
      active.set(key, node);
    } else active.delete(key);
  }
  function clear() {
    for (const [key, node] of active) node.removeAttribute(key);
    active.clear();
  }
  const signal = new AbortController();
  window.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch" || !(event.target instanceof Element)) return clear();
    const node = event.target;
    const block = node.closest(".block");
    const part = block || node.closest(".cover,.page-header");
    const row = node.closest(".db-row,.record-list,.record-card,.record-calendar");
    set("data-over-content", part?.closest(".doc"));
    set("data-over-row", row?.closest(".database"));
    set("data-over-child", block?.parentElement?.closest(".block"));
    set("data-over-grid", node.closest(".simple-table,.db-canvas")?.closest(".block"));
    set("data-over-item", node.closest(".side-page,.bl-skill-option")?.closest(".side-list,.bl-skill-menu"));
  }, { capture: true, passive: true, signal: signal.signal });
  window.addEventListener("pointerout", (event) => {
    if (!event.relatedTarget) clear();
  }, { capture: true, passive: true, signal: signal.signal });
  window.addEventListener("bl:end", () => {
    signal.abort();
    clear();
  }, { once: true });
}
function initUI() {
  startSkin();
  bindComposition(window);
  bindGripInput();
  bindControlScopes();
  window.addEventListener("bl:end", () => pruneModals(true));
  initMotion(pref);
  preferences();
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change", preferences);
  window.addEventListener("resize", () => {
    if (isModal()) (modalStack.at(-1)?.box || $("#dialog .modal"))?.reposition?.();
    if (hasPop()) $("#pop")?.firstElementChild?.reposition?.();
  });
  const outsideMenu = (e) => hasPop() && !(e.target instanceof Element && e.target.closest("#pop .popover,#pop .submenu-sheet-backdrop,.pick-layer"));
  window.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && outsideMenu(e) && $("#pop > .block-menu")) dismiss("outside");
  }, true);
  window.addEventListener("pointerdown", (e) => {
    hideTip();
    pointerKind = e.pointerType || "mouse";
    if (repeatsOutside(e)) {
      stop(e);
      return;
    }
    if (e.target instanceof Element && e.target.closest(".pick-layer")) return;
    if (outsideMenu(e)) {
      stop(e);
      return;
    }
    if (flyout && e.target instanceof Node && !flyout.button.contains(e.target) && !flyout.layer.contains(e.target)) closeFlyout();
  }, true);
  window.addEventListener("pointercancel", () => {
    lastOutside = null;
  }, true);
  window.addEventListener("dblclick", (e) => {
    if (repeatsOutside(e)) stop(e);
  }, true);
  window.addEventListener("click", (e) => {
    if (repeatsOutside(e)) {
      stop(e);
      return;
    }
    if (!outsideMenu(e)) return;
    const toggle2 = isOpener(e);
    if (!toggle2 && e.target !== $("#pop") && !e.detail) return;
    stop(e);
    if (!toggle2) rememberOutside(e);
    dismiss(toggle2 ? "toggle" : "outside");
  }, true);
  document.addEventListener("scroll", (e) => {
    hideTip();
    if (hasPop() && anchor instanceof Element && e.target instanceof Element && e.target.contains(anchor) && !e.target.closest("#pop")) $("#pop")?.firstElementChild?.reposition?.();
  }, true);
  document.addEventListener("pointerover", (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
    if (target === tipNode) return;
    hideTip();
    if (!target || e.pointerType === "touch" || !target.dataset.tip) return;
    tipNode = target;
    tipTimer = setTimeout(() => {
      if (!target.isConnected || !target.dataset.tip) return;
      const t = $("#tooltip");
      if (!t) return;
      const [txt, key] = target.dataset.tip.split("\n");
      t.replaceChildren(span("", txt));
      if (key) t.append(span("tip-key", key));
      t.hidden = false;
      const rect = pos(target), b = pos(t);
      t.style.left = clamp(rect.left + (rect.width - b.width) / 2, 5, innerWidth - b.width - 5) + "px";
      const above = target.classList.contains("page-emoji") && rect.top - b.height - 7 >= 5 || rect.bottom + b.height + 9 > innerHeight;
      t.style.top = clamp(above ? rect.top - b.height - 7 : rect.bottom + 6, 5, Math.max(5, innerHeight - b.height - 5)) + "px";
    }, 540);
  });
  document.addEventListener("pointerout", (e) => {
    if (tipNode && (!(e.relatedTarget instanceof Node) || !tipNode.contains(e.relatedTarget))) hideTip();
  });
  function trapTab(e, container) {
    const controls = focusableControls(container);
    if (!controls.length) {
      stop(e);
      container.focus?.({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    const idx = active ? controls.indexOf(active) : -1;
    const inDialog = idx >= 0;
    if (!inDialog) {
      stop(e);
      (e.shiftKey ? controls.at(-1) : controls[0])?.focus({ preventScroll: true });
    } else if (e.shiftKey && idx === 0) {
      stop(e);
      controls.at(-1)?.focus({ preventScroll: true });
    } else if (!e.shiftKey && idx === controls.length - 1) {
      stop(e);
      controls[0]?.focus({ preventScroll: true });
    }
  }
  document.addEventListener("keydown", (e) => {
    hideTip();
    if (isIME(e) || e.defaultPrevented) return;
    if (e.key === "Escape" && (hasPop() || isModal())) {
      stop(e);
      if (flyout) closeFlyout(true);
      else if (hasPop()) dismiss("escape");
      else {
        const top = modalStack.at(-1);
        if (top ? !top.strict && !top.box.classList.contains("strict") : !$("#dialog .strict")) closeModal();
      }
    } else if (e.key === "Tab") {
      let container = null;
      if (flyout && flyout.panel.contains(document.activeElement) && !flyout.panel.classList.contains("submenu-inline")) container = flyout.panel;
      else if (hasPop() && popOwnsFocus) container = $("#pop > .popover");
      else if (isModal()) container = modalStack.at(-1)?.box || $("#dialog .modal");
      else container = $("#peek .peek-overlay.center:not(.leaving) .peek-panel");
      if (container) trapTab(e, container);
    }
  });
}
export {$, $$, L, append, bindComposition, btn, captureFocusHint, checkbox, closeFlyout, closeModal, confirmAction, copyText, dismiss, div, download, dragResize, fail, field, fileInput, focusFallback, focusSoon, focusableControls, grow, h, hasPop, ib, icon, initUI, input, inputSession, isComposingInput, isFocusableVisible, isModal, item, label, line, menuAnchoredIn, menuKeys, modal, modalHead, note, onBackdrop, pageIcon, pickFiles, pop, pos, pref, preferences, prettyTime, promptEdit, promptText, rebindMenu, rebindMenuIn, restoreFocus, select, sizeText, span, stop, submenu, tag, tip, toast, toggle}
