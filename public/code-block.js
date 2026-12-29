// Auto-generated from web/code-block.ts by ops/web-build.ts. Do not edit directly.
import {S, change, title, viewOwner} from './state.js'
import {btn, copyText, div, grow, h, L, pref, preferences, select} from './ui.js'
import {plain} from './rich.js'
import {flashCopied} from './motion.js'
import {renderDiagram} from './diagram-renderer.js'
function indentCodeText(text, anchor, focus, outdent) {
  const start = Math.min(anchor, focus), end = Math.max(anchor, focus);
  if (start === end && !outdent) {
    return { text: text.slice(0, start) + "  " + text.slice(start), anchor: start + 2, focus: start + 2 };
  }
  const from = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
  const br = text.indexOf("\n", end === start ? end : end - 1);
  const to = br < 0 ? text.length : br;
  let at = from, nextAnchor = anchor, nextFocus = focus;
  const lines = text.slice(from, to).split("\n").map((line) => {
    const remove = outdent ? line.match(/^(?:[ \u00a0]{1,2}|\t)/)?.[0].length ?? 0 : 0;
    const prefix = !outdent && line ? "  " : "";
    const shift = (pos) => pos <= at ? 0 : prefix.length - Math.min(remove, pos - at);
    nextAnchor += shift(anchor);
    nextFocus += shift(focus);
    at += line.length + 1;
    return prefix + line.slice(remove);
  });
  const next = text.slice(0, from) + lines.join("\n") + text.slice(to);
  if (next !== text) return { text: next, anchor: nextAnchor, focus: nextFocus };
}
const names = [
  "Plain text",
  "Mermaid",
  "Typst",
  "JavaScript",
  "TypeScript",
  "Python",
  "SQL",
  "Shell",
  "JSON",
  "HTML",
  "CSS",
  "Go",
  "Java",
  "C",
  "C++",
  "C#",
  "Rust",
  "Markdown",
  "Formula",
  "Assembly",
  "Bash",
  "Clojure",
  "Dart",
  "Diff",
  "Dockerfile",
  "Elixir",
  "Erlang",
  "F#",
  "GraphQL",
  "Groovy",
  "Haskell",
  "INI",
  "JSX",
  "Julia",
  "Kotlin",
  "LaTeX",
  "Less",
  "Lua",
  "Makefile",
  "MATLAB",
  "Nginx",
  "Objective-C",
  "Perl",
  "PHP",
  "PowerShell",
  "Protobuf",
  "R",
  "Ruby",
  "Scala",
  "SCSS",
  "Solidity",
  "Swift",
  "TOML",
  "TSX",
  "Vue",
  "XML",
  "YAML",
  "Zig"
];
const keywords = {
  "Plain text": "\u7EAF\u6587\u672C txt",
  Mermaid: "mmd diagram flowchart sequence \u6D41\u7A0B\u56FE \u65F6\u5E8F\u56FE \u7518\u7279\u56FE \u56FE\u8868",
  Typst: "typ \u6280\u672F\u6587\u6863 \u6570\u5B66 \u516C\u5F0F \u6392\u7248",
  JavaScript: "js",
  TypeScript: "ts",
  Python: "py",
  Go: "golang",
  "C++": "cpp",
  "C#": "csharp",
  Markdown: "md",
  PowerShell: "pwsh ps1",
  Shell: "sh zsh",
  YAML: "yml",
  Rust: "rs",
  Ruby: "rb"
};
const languages = names.map((name) => [name, name, { keywords: keywords[name], icon: "code", menuOnly: true }]);
const isDiagram = (language) => typeof language === "string" && /^(mermaid|mmd)$/i.test(language.trim());
const darkTheme = () => document.documentElement.dataset.theme !== "light";
function codeText(html = "") {
  return /&|<(?!br\s*\/?>)/i.test(html) ? plain(html) : html.replace(/<br\s*\/?>/gi, "\n");
}
function remember(key, mode) {
  const views = pref.diagramViews;
  const next = views && typeof views === "object" ? { ...views } : {};
  delete next[key];
  if (mode !== "split") next[key] = mode;
  for (const old of Object.keys(next).slice(0, -128)) delete next[old];
  pref.diagramViews = next;
  preferences();
}
const mounted = /* @__PURE__ */ new Map();
let detach;
function onRemoval(root, dispose) {
  mounted.set(root, dispose);
  if (detach) return;
  detach = new MutationObserver((records) => {
    if (!records.some((record) => record.removedNodes.length)) return;
    for (const [element, release] of mounted) {
      if (element.isConnected) continue;
      mounted.delete(element);
      release();
    }
    if (!mounted.size) {
      detach?.disconnect();
      detach = void 0;
    }
  });
  detach.observe(document.body, { childList: true, subtree: true });
}
function addPreview({ root, header, source, editor, wrap, key, block, current, render }) {
  const saved = pref.diagramViews?.[key];
  let mode = saved === "code" || saved === "preview" ? saved : "split";
  const controls = h("div", { class: "code-views", role: "group", "aria-label": L("\u56FE\u8868\u89C6\u56FE", "Diagram view") });
  const buttons = /* @__PURE__ */ new Map();
  const status = h("div", { class: "diagram-status", role: "status" });
  const panel = h("figure", { class: "code-preview", "aria-label": L("\u56FE\u8868\u9884\u89C8", "Diagram preview") }, status);
  header.insertBefore(controls, wrap);
  root.append(panel);
  let visible = false, composing = false, showSource = false, version = 0;
  let pending;
  let timer;
  let shown;
  let lastHTML, lastDark;
  function layout() {
    root.dataset.view = mode;
    source.hidden = wrap.hidden = mode === "preview" && !showSource;
    panel.hidden = mode === "code";
    for (const [id, button] of buttons) {
      button.setAttribute("aria-pressed", String(mode === id));
      button.tabIndex = mode === id ? 0 : -1;
    }
  }
  function clear() {
    version++;
    pending?.abort();
    pending = void 0;
    clearTimeout(timer);
    if (shown) {
      shown.image.onload = shown.image.onerror = null;
      shown.image.remove();
      URL.revokeObjectURL(shown.url);
      shown = void 0;
    }
    panel.removeAttribute("aria-busy");
    status.hidden = true;
  }
  function fallback(reason, retry) {
    clear();
    showSource = true;
    layout();
    status.hidden = false;
    status.classList.toggle("diagram-error", retry);
    status.replaceChildren(reason);
    if (retry) status.append(btn("refresh", L("\u91CD\u8BD5", "Retry"), () => schedule(0, true), "btn small subtle"));
  }
  function failed(error) {
    const line = error instanceof Error && /\bline\s+(\d{1,6})\b/i.exec(error.message)?.[1];
    const reason = line ? L("\u8BF7\u68C0\u67E5 Mermaid \u4EE3\u7801\u7684\u7B2C " + line + " \u884C\u3002", "Check line " + line + " of the Mermaid source.") : L("\u65E0\u6CD5\u9884\u89C8 Mermaid \u56FE\u8868\u3002", "Unable to preview this Mermaid diagram.");
    fallback(reason, true);
  }
  async function draw(ticket, html, dark) {
    const valid = () => ticket === version && !composing && current() && isDiagram(block.language) && mode !== "code" && (block.html || "") === html && darkTheme() === dark;
    if (!valid()) return;
    try {
      const text = codeText(html);
      if (!text.trim()) return fallback(L("\u6CA1\u6709\u53EF\u9884\u89C8\u7684 Mermaid \u4EE3\u7801\u3002", "No Mermaid code to preview."), false);
      pending = new AbortController();
      const url = await render(text, dark, pending.signal);
      if (!valid()) return URL.revokeObjectURL(url);
      if (!url.startsWith("blob:")) return failed();
      const image = document.createElement("img");
      shown = { image, url };
      image.alt = L("Mermaid \u56FE\u8868", "Mermaid diagram");
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-label", L("\u7F29\u653E Mermaid \u56FE\u8868", "Zoom Mermaid diagram"));
      image.setAttribute("aria-pressed", "false");
      image.title = L("\u70B9\u51FB\u653E\u5927\u6216\u8FD8\u539F", "Click to zoom in or out");
      const zoom = (event) => {
        if (!valid()) return;
        event.preventDefault();
        event.stopPropagation();
        image.setAttribute("aria-pressed", String(image.getAttribute("aria-pressed") !== "true"));
        panel.scrollLeft = panel.scrollTop = 0;
      };
      image.addEventListener("click", zoom);
      image.addEventListener("keydown", (event) => {
        if (!event.repeat && (event.key === "Enter" || event.key === " ")) zoom(event);
      });
      image.draggable = false;
      image.hidden = true;
      image.onload = () => {
        if (!valid()) {
          if (shown?.image === image) clear();
          return;
        }
        if (showSource && mode === "preview" && document.activeElement === editor) mode = "split";
        showSource = false;
        layout();
        image.hidden = false;
        status.hidden = true;
        panel.removeAttribute("aria-busy");
      };
      image.onerror = () => {
        if (valid()) failed();
        else if (shown?.image === image) clear();
      };
      panel.append(image);
      image.src = url;
    } catch (error) {
      if (valid()) failed(error);
    }
  }
  function schedule(delay = 240, force = false) {
    const html = block.html || "", dark = darkTheme();
    if (!force && html === lastHTML && lastDark === dark) return;
    lastHTML = html;
    lastDark = dark;
    clear();
    if (!visible || composing || mode === "code" || !current()) return;
    status.hidden = false;
    status.classList.remove("diagram-error");
    status.textContent = L("\u6B63\u5728\u751F\u6210\u56FE\u8868\u2026", "Rendering diagram\u2026");
    panel.setAttribute("aria-busy", "true");
    const ticket = version;
    timer = setTimeout(() => void draw(ticket, html, dark), delay);
  }
  function choose(next) {
    if (mode === next || !current()) return;
    const wasCode = mode === "code";
    mode = next;
    remember(key, mode);
    layout();
    if (wasCode || mode === "code") schedule(0, true);
  }
  for (const [id, label] of [
    ["code", L("\u4EE3\u7801", "Code")],
    ["preview", L("\u9884\u89C8", "Preview")],
    ["split", L("\u62C6\u5206", "Split")]
  ]) {
    const button = btn(null, label, () => choose(id), "btn small subtle");
    button.dataset.view = id;
    button.addEventListener("keydown", (event) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      const modes = [...buttons.keys()];
      const next = modes[(modes.indexOf(id) + step + modes.length) % modes.length];
      choose(next);
      buttons.get(next)?.focus({ preventScroll: true });
    });
    buttons.set(id, button);
    controls.append(button);
  }
  layout();
  queueMicrotask(() => {
    if (!current()) return;
    const events = new AbortController(), { signal } = events;
    editor.addEventListener("compositionstart", () => {
      composing = true;
    }, { signal });
    const finish = () => {
      composing = false;
      schedule(240, true);
    };
    editor.addEventListener("compositionend", finish, { signal });
    editor.addEventListener("ink:composition-recovered", finish, { signal });
    editor.addEventListener("input", () => schedule(), { signal });
    const edits = new MutationObserver(() => schedule());
    edits.observe(editor, { characterData: true, subtree: true, childList: true });
    edits.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    let viewport;
    const activate = () => {
      if (visible || !current()) return;
      visible = true;
      viewport?.disconnect();
      schedule(0, true);
    };
    if (typeof IntersectionObserver === "function") {
      viewport = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) activate();
      }, { rootMargin: "180px" });
      viewport.observe(root);
    } else activate();
    onRemoval(root, () => {
      clear();
      edits.disconnect();
      viewport?.disconnect();
      events.abort();
    });
  });
}
let closeTypeset;
function addTypeset(root, header, wrap, editor, block, current) {
  const label = L("\u6392\u7248\u9884\u89C8", "Preview");
  const button = btn(
    null,
    label,
    toggle,
    "btn small subtle typst-toggle",
    L("\u5728\u672C\u673A\u6392\u7248\u3002\u9996\u6B21\u6700\u591A\u52A0\u8F7D\u7EA6 22 MB", "Typeset locally. Up to about 22 MB on first use.")
  );
  button.setAttribute("aria-expanded", "false");
  header.insertBefore(button, wrap);
  let close;
  function toggle() {
    if (close) return close();
    if (!current() || !S.team?.previewTypst) return;
    closeTypeset?.();
    const html = block.html, language = block.language, owner = viewOwner(), access = S.team.access;
    const panel = h("figure", { class: "typst-preview", "aria-label": L("Typst \u6392\u7248\u9884\u89C8", "Typst preview"), "aria-live": "polite" });
    panel.textContent = L("\u6B63\u5728\u52A0\u8F7D\u9884\u89C8\u2026", "Loading preview\u2026");
    const controller = new AbortController(), { signal } = controller;
    function live() {
      return !signal.aborted && panel.isConnected && owner() && S.team?.access === access && current() && block.language === language && block.html === html;
    }
    function dismiss() {
      if (signal.aborted) return;
      controller.abort();
      clearInterval(check);
      edits.disconnect();
      mounted.delete(root);
      if (!mounted.size) {
        detach?.disconnect();
        detach = void 0;
      }
      panel.replaceChildren();
      panel.remove();
      button.textContent = label;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-expanded", "false");
      if (closeTypeset === dismiss) closeTypeset = void 0;
      close = void 0;
    }
    close = closeTypeset = dismiss;
    const edits = new MutationObserver(dismiss);
    edits.observe(editor, { characterData: true, childList: true, subtree: true });
    editor.addEventListener("beforeinput", dismiss, { signal });
    editor.addEventListener("input", dismiss, { signal });
    window.addEventListener("pagehide", dismiss, { signal });
    const check = setInterval(() => {
      if (!live()) dismiss();
    }, 400);
    onRemoval(root, dismiss);
    header.after(panel);
    const active = L("\u5173\u95ED\u9884\u89C8", "Close preview");
    button.textContent = active;
    button.setAttribute("aria-label", active);
    button.setAttribute("aria-expanded", "true");
    void S.team.previewTypst(panel, { source: codeText(html), signal, live }).catch(() => {
      if (live()) panel.textContent = L("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u6392\u7248\u9884\u89C8\u3002", "Preview is currently unavailable.");
    });
  }
}
function codeBlock(page, block, editor, render = renderDiagram) {
  const root = div("code-block");
  const current = () => root.isConnected && S.doc?.pages[page.id] === page && page.blocks.includes(block) && block.type === "code" && (!S.team || !S.team.ended && S.team.role(page) >= 1);
  const writable = () => !page.locked && (!S.team || !S.team.paused && S.team.canEdit(page));
  const raw = typeof block.language === "string" && block.language.trim() ? block.language : "Plain text";
  const normalized = raw.trim().toLowerCase();
  const known = names.find((name) => name.toLowerCase() === normalized);
  const language = select(
    known ? languages : [[raw, raw], ...languages],
    known || raw,
    (name) => {
      if (!current() || !writable() || !names.includes(name)) {
        language.value = known || raw;
        return;
      }
      change(title(page), () => {
        block.language = name;
      }, true, page, "", "page");
      S.focusBlock?.(page, block);
    },
    "btn small subtle code-lang",
    { label: L("\u4EE3\u7801\u8BED\u8A00", "Code language"), search: L("\u641C\u7D22\u8BED\u8A00\u2026", "Find a language\u2026") }
  );
  if (!writable()) {
    language.disabled = true;
    editor.contentEditable = "false";
    editor.setAttribute("aria-readonly", "true");
  }
  const source = div("code-source", editor);
  let noWrap = !!block.noWrap;
  const wrap = btn("wrap", L("\u6362\u884C", "Wrap"), () => {
    if (!current()) return;
    if (writable()) {
      change(title(page), () => {
        block.noWrap = !block.noWrap;
      }, false, page, "", "page");
      noWrap = !!block.noWrap;
    } else noWrap = !noWrap;
    applyWrap();
  }, "btn small subtle code-wrap");
  function applyWrap() {
    source.classList.toggle("raw-code", noWrap);
    wrap.classList.toggle("active", !noWrap);
    wrap.setAttribute("aria-pressed", String(!noWrap));
  }
  applyWrap();
  const copy = btn("duplicate", L("\u590D\u5236", "Copy"), () => {
    if (!current()) return;
    void copyText(codeText(block.html));
    flashCopied(copy);
  }, "btn small subtle code-copy");
  const header = div("code-head", language, wrap, copy);
  root.append(header, source);
  if (isDiagram(raw)) addPreview({
    root,
    header,
    source,
    editor,
    wrap,
    key: JSON.stringify([page.id, block.id]),
    block,
    current,
    render
  });
  if (normalized === "typst" && S.team?.previewTypst) addTypeset(root, header, wrap, editor, block, current);
  header.insertBefore(grow(), wrap);
  return root;
}
export {codeBlock, indentCodeText}
