// Auto-generated from web/ui.ts by ops/web-build.ts. Do not edit directly.
import {initMotion, retire, cancelRetired, menuIn, modalIn, bindSheet, reveal, surfaceState} from './motion.js'
import {icon} from './icons.js'
import {panelViewport, panelPosition, lockPanel} from './panels.js'
import {makePicker, closePicker} from './picker.js'
import {clamp, colors} from './model.js'
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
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
const L = (...args) => {
  const [zh, en] = args;
  return pref.lang === "zh" || en === void 0 ? zh : en;
};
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
  document.documentElement.lang = L("zh-CN", "en");
  document.documentElement.style.setProperty("--sidebar", clamp(pref.sidebar, 204, 480) + "px");
  document.documentElement.style.setProperty("--peek", pref.width === 720 && !pref.resizedPeek ? "clamp(440px,50vw,1300px)" : clamp(pref.width, 380, 1300) + "px");
}
function h(tag2, props, ...kids) {
  const e = document.createElement(tag2);
  if (typeof props === "string") e.className = props;
  else if (props) for (const [key, v] of Object.entries(props)) {
    if (v === null || v === void 0) continue;
    if (key === "style" && typeof v === "object") {
      for (const [prop, value] of Object.entries(v)) {
        if (prop.startsWith("--")) e.style.setProperty(prop, value);
        else e.style[prop] = value;
      }
    } else if (key === "dataset") Object.assign(e.dataset, v);
    else if (key === "class") e.className = String(v);
    else if (key.startsWith("on") && typeof v === "function") e.addEventListener(key.slice(2), v);
    else if (key === "ref") v(e);
    else if (["disabled", "checked", "selected", "hidden", "readOnly", "multiple", "autofocus", "value", "indeterminate", "controls", "muted", "draggable", "open"].includes(key)) e[key] = v;
    else e.setAttribute(key, String(v));
  }
  append(e, ...kids);
  return e;
}
function append(el, ...kids) {
  for (const k of kids.flat(Infinity)) if (k !== void 0 && k !== null && typeof k !== "boolean") el.append(k instanceof Node ? k : String(k));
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
  const aria = typeof text === "string" && text || tooltip.split("\n")[0] || (!text && typeof name === "string" ? name : null);
  const b = h(
    "button",
    {
      type: "button",
      class: cls,
      "aria-label": aria,
      "data-tip": tooltip || null,
      onclick: (e) => {
        if (b.disabled) return;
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
const ib = (name, title, fn, cls = "", size = 18) => btn(name, null, fn, "icon-btn " + cls, title, size);
const item = (name, text, fn, after, extra = "") => {
  const el = btn(name, text, (e, b) => {
    if (!extra.includes("keep")) dismiss();
    fn?.(e, b);
  }, "item " + extra);
  if (after) append(el, grow(), typeof after === "string" ? span("meta truncate", after) : after);
  return el;
};
function toggle(text, active, fn, name = null) {
  const sw = span("switch" + (active ? " on" : ""), span("knob"));
  const b = item(name, text, () => {
    active = !active;
    sw.classList.toggle("on", active);
    b.setAttribute("aria-checked", active);
    fn(active);
  }, sw, "keep");
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", !!active);
  return b;
}
function input(value, placeholder = "", change, opts = {}) {
  const { onkeydown, oninput, ...rest } = opts;
  const e = h("input", {
    class: "input",
    value: value ?? "",
    placeholder,
    "aria-label": placeholder || null,
    ...rest,
    oninput: (event) => {
      change?.(e.value, event);
      oninput?.(event);
    },
    onkeydown: (event) => {
      if (!event.isComposing) onkeydown?.(event);
    }
  });
  return e;
}
function select(options, value, change, cls = "input", config = {}) {
  return makePicker(h, L, options, value, change, cls, config);
}
function field(title, control) {
  if (control?.matches?.(".picker:not([aria-label])") && typeof title === "string") control.setAttribute("aria-label", title);
  return h("label", "field", span("field-title", title), control);
}
function tag(name, color = "gray", dot = false) {
  const safe = colors.includes(color) ? color : "gray";
  return span("tag color-" + safe + (dot ? " status" : ""), dot ? span("dot") : null, span("truncate", name));
}
function pageIcon(p, size = 18) {
  if (p?.icon) return h("span", { class: "emoji", style: { fontSize: +(size * 0.8).toFixed(1) + "px", width: size + "px", height: size + "px" } }, p.icon);
  return icon(p?.database ? "table" : p?.blocks?.some((b) => b.html || b.type !== "text") ? "page" : "blank", size);
}
function checkbox(checked, fn, aria = L("\u9009\u62E9", "Select"), mixed = false) {
  return h("input", { class: "tick", type: "checkbox", checked: !!checked, indeterminate: mixed, "aria-label": aria, onclick: (e) => e.stopPropagation(), onchange: (e) => fn(e.target.checked, e) });
}
const stop = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const rectSources = /* @__PURE__ */ new WeakMap();
function pos(target) {
  if (target instanceof Element || target instanceof Range) {
    const rect = target.getBoundingClientRect();
    if (target instanceof Element) rectSources.set(rect, target);
    return rect;
  }
  if (target && target.clientX != null) return { top: target.clientY, bottom: target.clientY, left: target.clientX, right: target.clientX, width: 0, height: 0 };
  return target || { top: innerHeight / 2, bottom: innerHeight / 2, left: innerWidth / 2, right: innerWidth / 2, width: 0, height: 0 };
}
let onDismiss = null, anchor = null, initialFocus = null, releaseMenu = null, releaseDialog = null, opener = null;
function isOpener(e) {
  return !!opener && opener.isConnected && opener.contains(e.target) && !e.target.closest("#pop,.pick-layer");
}
function dismiss(reason = "close") {
  closeFlyout(false, true);
  closePicker();
  const cb = onDismiss, trigger = opener;
  onDismiss = null;
  releaseMenu?.();
  releaseMenu = null;
  anchor = null;
  opener = null;
  if (reason === "replace") $("#pop").replaceChildren();
  else retire($("#pop"), "menu");
  if (reason === "escape" && trigger?.isConnected) trigger.focus({ preventScroll: true });
  hideTip();
  cb?.(reason);
}
function menuSource(rect) {
  const source = rectSources.get(rect);
  if (!source || source.isConnected || !source.dataset.menuAction) return source;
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
  const prior = $("#pop").firstElementChild;
  const source = menuSource(r);
  const button = source?.closest("button,[role=button],[role=gridcell],[role=columnheader]") || currentAction;
  const trigger = button?.isConnected && !button.closest("#pop,#format") ? button : null;
  const updating = prior && prior.dataset.kind === (opts.cls || "") && source === anchor && (source?.matches("input,textarea,[contenteditable]") || opts.cls === "slash-menu" || opts.cls === "mention-menu");
  dismiss("replace");
  cancelRetired("menu");
  $("#format")?.replaceChildren();
  opener = trigger;
  anchor = source;
  const box = div("popover " + (opts.cls || ""), children);
  box.dataset.kind = opts.cls || "";
  box.setAttribute("role", opts.role || "dialog");
  if (opts.width) box.style.width = opts.width + "px";
  $("#pop").replaceChildren(box);
  const unlock = lockPanel($("#pop"));
  let previousExpanded = trigger?.getAttribute("aria-expanded");
  trigger?.setAttribute("aria-expanded", "true");
  onDismiss = opts.close;
  let frame = 0;
  let bounds = r, above = opts.above;
  const place = () => {
    if (!box.isConnected || box !== $("#pop").firstElementChild || innerHeight <= 1 || innerWidth <= 1) return;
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
  const restore = (button2) => {
    if (!button2) return;
    if (previousExpanded == null) button2.removeAttribute("aria-expanded");
    else button2.setAttribute("aria-expanded", previousExpanded);
  };
  box.bindTrigger = (next) => {
    if (!next?.isConnected || next === opener || box !== $("#pop").firstElementChild) return;
    restore(opener);
    if (anchor) observer?.unobserve?.(anchor);
    opener = anchor = next;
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
  if (opts.focus) focusSoon(opts.focus === true ? $("input,textarea,[contenteditable]", box) : opts.focus, opts.select);
  if (opts.arrows !== false) menuKeys(box, !!opts.active);
  box.reposition = place;
  return box;
}
const hasPop = () => !!$("#pop").firstChild;
function rebindMenu(previous, next) {
  if (!opener || !previous.contains(opener) || !opener.dataset.menuAction) return;
  const replacement = $$("[data-menu-action]", next).find((b) => b.dataset.menuAction === opener.dataset.menuAction);
  if (replacement) $("#pop").firstElementChild?.bindTrigger(replacement);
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
function submenu(name, text, children, { mobileSheet = false } = {}) {
  let timer = 0;
  const clear = () => clearTimeout(timer);
  const button = btn(name, text, () => {
    clear();
    if (flyout?.button === button) closeFlyout(true);
    else open(false);
  }, "item submenu-trigger");
  button.append(grow(), icon("right", 14));
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-haspopup", "dialog");
  function open(focus) {
    clear();
    if (!button.isConnected || !button.closest("#pop")) return;
    if (flyout?.button === button) {
      if (focus) flyout.panel.querySelector("button")?.focus({ preventScroll: true });
      return;
    }
    closeFlyout(false, true);
    cancelRetired("flyout");
    const root = button.closest(".popover");
    const back = mobileSheet ? ib("left", L("\u8FD4\u56DE\u83DC\u5355", "Back to menu"), () => closeFlyout(true), "", 16) : null;
    const header = back ? div("submenu-sheet-head", back, span("", text)) : null;
    const panel = div("", children());
    panel.id = "menu-options-" + ++flyoutId;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", text);
    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-expanded", "true");
    const backdrop = mobileSheet ? div("submenu-sheet-backdrop") : null;
    if (backdrop) onBackdrop(backdrop, () => closeFlyout(true));
    const layer = div("submenu-layer", panel);
    let mode = "", unlock = null, previousInert;
    const releaseSheet = () => {
      if (!unlock) return;
      root.inert = previousInert;
      unlock();
      unlock = null;
      backdrop.remove();
      header.remove();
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
        if (layer.parentElement !== parent) {
          const before = inline ? button.nextSibling : null;
          if (layer.isConnected && parent.moveBefore) parent.moveBefore(layer, before);
          else parent.insertBefore(layer, before);
        }
        if (sheet) {
          layer.prepend(backdrop);
          panel.prepend(header);
          previousInert = root.inert;
          root.inert = true;
          unlock = lockPanel(layer);
        }
        if (mobileSheet) bindSheet(panel, () => closeFlyout(true), "submenu-sheet");
        if (focusBack) back.focus({ preventScroll: true });
        else if (inPanel && document.activeElement === document.body)
          (active === back ? button : active).focus({ preventScroll: true });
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
      if (e.key === "ArrowLeft" && !e.isComposing) {
        stop(e);
        closeFlyout(true);
      }
    };
    if (focus && mode !== "sheet") $("button", panel)?.focus({ preventScroll: true });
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
      if (!matchMedia("(max-width:680px)").matches) open(false);
    }, 145);
  };
  button.onpointerleave = leave;
  button.onkeydown = (e) => {
    if (e.key === "ArrowRight" && !e.isComposing) {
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
  const controls = () => $$(".item:not(:disabled)", root).filter((x) => x.offsetHeight > 0 && !x.closest("[hidden],[inert]"));
  if (active) controls()[0]?.classList.add("current");
  root.addEventListener("focusin", (e) => {
    if (e.target.closest("button")) $(".current", root)?.classList.remove("current");
  });
  root.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "touch" && event.target.closest(".item")) $(".current", root)?.classList.remove("current");
  });
  root.addEventListener("keydown", (event) => {
    if (root.classList.contains("submenu-inline")) return;
    if (event.isComposing || event.defaultPrevented || event.target.matches(".picker,textarea,input[type=date],input[type=number]")) return;
    const inInput = event.target.matches?.("input,[contenteditable=true],[contenteditable=plaintext-only]");
    if (!["ArrowUp", "ArrowDown", "Enter"].includes(event.key) && !(!inInput && ["Home", "End"].includes(event.key))) return;
    const items = controls();
    if (!items.length) return;
    const last = $(".current", root);
    if (event.key === "Enter") {
      if (last && items.includes(last)) {
        stop(event);
        last.click();
      }
      return;
    }
    stop(event);
    last?.classList.remove("current");
    const idx = items.indexOf(last || event.target.closest(".item"));
    const nextIdx = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : idx === -1 ? event.key === "ArrowDown" ? 0 : items.length - 1 : (idx + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
    const current = items[nextIdx];
    current.classList.add("current");
    current.scrollIntoView({ block: "nearest" });
  });
}
const isModal = () => !!$("#dialog").firstChild;
let afterModal = null;
function closeModal() {
  dismiss();
  const cb = afterModal;
  afterModal = null;
  releaseDialog?.();
  releaseDialog = null;
  retire($("#dialog"), "modal");
  if (initialFocus?.isConnected) initialFocus.focus({ preventScroll: true });
  initialFocus = null;
  cb?.();
}
let pointerKind = "mouse";
let lastOutside = null;
function rememberOutside(e) {
  if (e.detail && e.button === 0) lastOutside = {
    x: e.clientX,
    y: e.clientY,
    kind: e.pointerType || pointerKind,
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
  if (hasPop() || isModal() || e.button !== 0 || !down && !e.detail || (e.pointerType || pointerKind) !== g.kind || down && g.blocked || (!g.down || down) && performance.now() >= g.until || Math.hypot(e.clientX - g.x, e.clientY - g.y) > (touch ? 12 : 5)) {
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
      if (layer.parentElement === $("#dialog")) rememberOutside(e);
      close();
    }
    pressed = false;
  });
}
function modal(children, opts = {}) {
  const prior = isModal() ? surfaceState($("#dialog .modal")) : null;
  if (isModal()) closeModal();
  dismiss();
  $("#format")?.replaceChildren();
  initialFocus = document.activeElement;
  const box = h("div", { class: "modal " + (opts.cls || ""), role: "dialog", "aria-modal": "true", "aria-label": opts.title || L("\u5DE5\u4F5C\u533A", "Workspace"), tabindex: -1 }, children);
  if (opts.width) box.style.width = opts.width + "px";
  const dim = div("dim", box);
  if (!opts.strict) onBackdrop(dim, closeModal);
  cancelRetired("modal");
  if (!opts.strict && !opts.focus && !opts.cls && !box.querySelector("input,textarea")) {
    box.reposition = () => bindSheet(box, closeModal);
    box.reposition();
  }
  $("#dialog").replaceChildren(dim);
  releaseDialog = lockPanel(box);
  modalIn(dim, box, prior);
  afterModal = opts.close;
  const dest = opts.focus === false ? box : opts.focus || $("input,textarea", box) || box;
  focusSoon(dest, opts.select);
  if (opts.arrows) menuKeys(box, opts.active);
  return box;
}
const modalHead = (title) => div("modal-head", h("h2", "", title), grow(), ib("x", L("\u5173\u95ED", "Close"), closeModal));
function confirmAction(title, body, run, ok = L("\u786E\u8BA4", "Confirm"), danger = false, cancel = null) {
  let confirmed = false;
  const submit = btn(null, ok, () => {
    confirmed = true;
    closeModal();
    const task = run();
    if (task?.catch) task.catch(fail);
  }, danger ? "btn danger-fill" : "btn primary");
  modal([modalHead(title), div("modal-body", body), div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), submit)], { width: 410, title, focus: false, close: () => {
    if (!confirmed && cancel) queueMicrotask(() => {
      if (!isModal()) cancel();
    });
  } });
}
function promptText(title, initial, save, placeholder = "", multiline = false) {
  const field2 = multiline ? h("textarea", { class: "input", value: initial, rows: 5, placeholder }) : input(initial, placeholder);
  const go = () => {
    const v = field2.value;
    closeModal();
    const task = save(v);
    if (task?.catch) task.catch(fail);
  };
  field2.addEventListener("keydown", (e) => {
    if (!e.isComposing && e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
      stop(e);
      go();
    }
  });
  modal([modalHead(title), div("modal-body", field2), div("modal-foot", btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"), btn(null, L("\u5B8C\u6210", "Done"), go, "btn primary"))], { width: 420, title, select: true });
}
function focusSoon(e, select2 = false) {
  if (!e) return;
  queueMicrotask(() => {
    if (!e.isConnected || e.closest?.("[inert],.leaving,[aria-hidden=true]")) return;
    e.focus({ preventScroll: true });
    if (select2) e.select?.();
  });
}
let toastTimer;
function toast(text, action, fn, duration = 3200) {
  clearTimeout(toastTimer);
  const root = $("#toast");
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
  if (err?.name !== "AbortError") toast(err?.name === "QuotaExceededError" ? L("\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8BF7\u5BFC\u51FA\u5907\u4EFD\u3002", "Storage is full. Please export a backup.") : err?.message || String(err), null, null, 6500);
}
function download(blob, name) {
  const url = typeof blob === "string" ? blob : URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 160), rel: "noopener noreferrer" });
  document.body.append(a);
  a.click();
  a.remove();
  if (typeof blob !== "string") setTimeout(() => URL.revokeObjectURL(url), 6e4);
}
function fileInput(accept, multiple, directory, finish) {
  const el = h("input", { type: "file", accept, multiple, hidden: true, webkitdirectory: directory ? "" : null });
  let active = true;
  const done = (files) => {
    if (!active) return;
    active = false;
    el.remove();
    finish(files);
  };
  el.onchange = () => done([...el.files]);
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
    tmp.select();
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
  const x = event.clientX, y = event.clientY, id = event.pointerId;
  const ctrl = new AbortController();
  const options = { signal: ctrl.signal };
  const matches = (e) => id == null || e.pointerId == null || e.pointerId === id;
  const move = (e) => {
    if (matches(e)) update(e.clientX - x, e.clientY - y, e);
  };
  const finish = (e, cancel = false) => {
    if (ctrl.signal.aborted || !matches(e)) return;
    ctrl.abort();
    document.body.classList.remove("resizing");
    if (cancel && rollback) rollback();
    else done?.(e);
  };
  const abort = () => finish({}, true);
  document.body.classList.add("resizing");
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", (e) => finish(e), options);
  window.addEventListener("pointercancel", (e) => finish(e, true), options);
  if (rollback) {
    window.addEventListener("blur", abort, options);
    window.addEventListener("pointerdown", abort, { capture: true, ...options });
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
    }, { capture: true, ...options });
  }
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
let tipTimer, tipNode;
function hideTip() {
  clearTimeout(tipTimer);
  $("#tooltip").hidden = true;
  tipNode = null;
}
let imeTarget = null, imeId = 0;
const isComposingInput = (target) => !!imeTarget && (!target || imeTarget === target);
const inputSession = (target) => isComposingInput(target) ? imeId : 0;
function bindComposition(root) {
  let watcher;
  const finish = (target) => {
    if (!target || target !== imeTarget) return;
    imeTarget = null;
    watcher?.disconnect();
    watcher = void 0;
    root.dispatchEvent(new Event("ink:composition-finished"));
  };
  root.addEventListener("compositionstart", (e) => {
    finish(imeTarget);
    imeTarget = e.target;
    imeId++;
    const field2 = e.target;
    if (field2.isConnected) {
      watcher = new MutationObserver(() => {
        if (!field2.isConnected) finish(field2);
      });
      for (let node = field2.parentNode; node; node = node.parentNode) watcher.observe(node, { childList: true });
    }
  }, true);
  for (const name of ["compositionend", "focusout"]) {
    root.addEventListener(name, (e) => finish(e.target), true);
  }
  root.addEventListener("keydown", (e) => {
    if (!(e.isComposing || e.keyCode === 229 || isComposingInput(e.target))) return;
    if (!e.target?.closest?.("input,textarea,[contenteditable=true],[contenteditable=plaintext-only]")) return;
    e.stopPropagation();
  }, true);
}
function initUI() {
  bindComposition(window);
  initMotion(pref);
  preferences();
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change", preferences);
  window.addEventListener("resize", () => {
    if (isModal()) $("#dialog .modal")?.reposition?.();
    if (hasPop()) $("#pop").firstChild.reposition?.();
  });
  const outsideMenu = (e) => hasPop() && !e.target.closest("#pop .popover,#pop .submenu-sheet-backdrop,.pick-layer");
  window.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && outsideMenu(e) && $("#pop > .block-menu")) dismiss();
  }, true);
  window.addEventListener("pointerdown", (e) => {
    hideTip();
    pointerKind = e.pointerType || "mouse";
    if (repeatsOutside(e)) {
      stop(e);
      return;
    }
    if (e.target.closest(".pick-layer")) return;
    if (outsideMenu(e)) {
      stop(e);
      return;
    }
    if (flyout && !flyout.button.contains(e.target) && !flyout.layer.contains(e.target)) closeFlyout();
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
    if (hasPop() && anchor instanceof Element && e.target instanceof Element && e.target.contains(anchor) && !e.target.closest("#pop")) $("#pop").firstChild.reposition?.();
  }, true);
  document.addEventListener("pointerover", (e) => {
    const target = e.target.closest?.("[data-tip]");
    if (target === tipNode) return;
    hideTip();
    if (!target || e.pointerType === "touch" || !target.dataset.tip) return;
    tipNode = target;
    tipTimer = setTimeout(() => {
      if (!target.isConnected) return;
      const t = $("#tooltip"), [txt, key] = target.dataset.tip.split("\n");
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
    if (tipNode && !tipNode.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener("keydown", (e) => {
    hideTip();
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape" && (hasPop() || isModal())) {
      stop(e);
      if (flyout) closeFlyout(true);
      else if (hasPop()) dismiss("escape");
      else if (!$("#dialog .strict")) closeModal();
    } else if (e.key === "Tab" && isModal() && !hasPop()) {
      const dialog = $("#dialog");
      const controls = $$('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[tabindex]:not([tabindex="-1"])', dialog).filter((x) => x.offsetHeight && !x.closest("[inert]"));
      if (!controls.length) {
        stop(e);
        return;
      }
      const active = document.activeElement;
      const inDialog = active && dialog.contains(active) && active !== $(".modal", dialog);
      if (!inDialog) {
        stop(e);
        (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
      } else if (e.shiftKey && controls[0] === active) {
        stop(e);
        controls.at(-1)?.focus();
      } else if (!e.shiftKey && controls.at(-1) === active) {
        stop(e);
        controls[0]?.focus();
      }
    }
  });
}
export {$, $$, L, append, bindComposition, btn, checkbox, closeFlyout, closeModal, confirmAction, copyText, dismiss, div, download, dragResize, fail, field, fileInput, focusSoon, grow, h, hasPop, ib, icon, initUI, input, inputSession, isComposingInput, isModal, item, label, line, menuKeys, modal, modalHead, note, onBackdrop, pageIcon, pickFiles, pop, pos, pref, preferences, prettyTime, promptText, rebindMenu, select, sizeText, span, stop, submenu, tag, tip, toast, toggle}
