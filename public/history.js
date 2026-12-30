// Auto-generated from web/history.ts by ops/web-build.ts. Do not edit directly.
import {S, change, flush, title, showHistory, undo} from './state.js'
import {h, div, span, btn, grow, icon, note, modal, modalHead, toast, copyText, confirmAction, fail, L} from './ui.js'
import {clone, block, normalizeColumnGroups, remapLanes} from './model.js'
import {inheritSlot} from './page-layout.js'
import {plain} from './rich.js'
import {animateUI, flashCopied} from './motion.js'
const plainSpan = /<span(?: data-mark(?:="[a-z]*")? class="color-[a-z]+ (?:fg|bg)-mark"| class="color-[a-z]+ (?:fg|bg)-mark" data-mark(?:="[a-z]*")?)>([^<]*)<\/span>/g;
const plainPair = /<(b|i|strong|em|u|mark|code|s|del|strike|kbd|sup|sub)>([^<]*)<\/\1>|<br[ \t\n\f]*\/?>/gi;
function displayPlain(html) {
  if (!html || html === "<br>") return "";
  if (typeof html === "string" && !/[&\0\r]/.test(html)) {
    if (!html.includes("<")) return html;
    let text = html;
    for (let pass = 0; pass < 4 && text.includes("<"); pass++) {
      const before = text;
      if (text.includes("<span")) text = text.replace(plainSpan, "$1");
      text = text.replace(plainPair, (_, tag, body) => tag ? body : "\n");
      if (text === before) break;
    }
    if (!text.includes("<") && text !== "\n") return text;
  }
  return plain(html);
}
function historyPreview() {
  return div({ class: "history-preview", tabindex: 0, role: "region", "aria-label": L("\u7248\u672C\u9884\u89C8", "Version preview") });
}
function historyBody(blocks, textOf, line) {
  const content = document.createDocumentFragment(), text = [];
  const size = 32;
  const boundary = "contentVisibility" in document.documentElement.style ? Math.max(0, Math.floor(blocks.length / size) - 2) * size : 0;
  let parent = content;
  for (const [i, b] of blocks.entries()) {
    if (i === boundary) parent = content;
    else if (i < boundary && i % size === 0) {
      parent = div("version-group");
      parent.style.contentVisibility = "auto";
      parent.style.containIntrinsicBlockSize = "auto " + size * 3.5 + "em";
      content.append(parent);
    }
    const value = textOf(b);
    text.push(value);
    const row = div("version-block kind-" + b.type, line(b, value));
    if (boundary && i <= boundary && i % size === 0) row.style.marginBlockStart = "0";
    parent.append(row);
  }
  return { content, text };
}
function previewText(doc, b) {
  if (b.type === "database") return "\u25A6 " + (b.db && doc.dbs[b.db]?.title || L("\u6570\u636E\u5E93", "Database"));
  if (b.type === "page" || b.type === "link") return "\u2197 " + title(b.page ? doc.pages[b.page] : void 0);
  if (b.type === "divider") return "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500";
  if (b.type === "table") return (b.cells ?? []).map((r) => r.map(displayPlain).join("  \u2502  ")).join("\n");
  if (b.media) return "\u29C9 " + (b.media.name || "") + (b.caption ? " \xB7 " + b.caption : "");
  if (b.type === "bookmark") return b.url || "";
  const prefix = b.type === "todo" ? b.checked ? "\u2713 " : "\u25A1 " : b.type === "bullet" ? "\u2022 " : b.type === "quote" ? "\u258E" : "";
  return prefix + displayPlain(b.html);
}
function previewLine(b, text) {
  if (b.type === "divider") return h("hr");
  const name = b.type === "database" ? "table" : ["page", "link"].includes(b.type) ? "arrowUpRight" : b.media ? "clip" : b.type === "todo" ? b.checked ? "checkSquare" : "square" : b.type === "bullet" ? "bullet" : b.type === "quote" ? "quote" : null;
  return name ? [icon(name, 16), " ", text.slice(b.type === "quote" ? 1 : 2)] : text;
}
function restoreContent(p, old) {
  const container = (b) => b.type === "database" || b.type === "page";
  const stillPresent = new Map(p.blocks.filter(container).map((b) => [b.id, b]));
  const next = [];
  for (const b of old.blocks) {
    if (container(b)) {
      const match = stillPresent.get(b.id);
      if (match && b.type === match.type && b.db === match.db && b.page === match.page) {
        const copy = clone(match);
        inheritSlot(copy, b);
        copy.depth = b.depth || 0;
        next.push(copy);
        stillPresent.delete(b.id);
      }
    } else next.push(clone(b));
  }
  normalizeColumnGroups(next);
  const extras = Array.from(stillPresent.values(), (b) => clone(b));
  const used = new Set(next.map((b) => b.columns).filter(Boolean)), renamed = /* @__PURE__ */ new Map();
  for (const b of extras) {
    if (b.depth) b.depth = 0;
    if (b.columns && used.has(b.columns)) remapLanes(b, renamed);
  }
  normalizeColumnGroups(extras);
  next.push(...extras);
  if (!next.length) next.push(block());
  change(L("\u6062\u590D\u9875\u9762 \xB7 ", "Restored page \xB7 ") + title(old), () => {
    function restoreKey(k) {
      if (Object.hasOwn(old, k)) p[k] = clone(old[k]);
      else delete p[k];
    }
    for (const k of ["title", "icon", "cover", "coverMode", "position", "small", "full", "font"]) restoreKey(k);
    if (!p.database) p.blocks = next;
    const dbId = p.database && p.blocks[0]?.db;
    const db = dbId && S.doc?.dbs[dbId];
    if (db) db.title = p.title;
  }, true, p);
  toast(L("\u5DF2\u6062\u590D\u9875\u9762", "Page restored"), L("\u64A4\u9500", "Undo"), () => undo());
}
async function pageHistory(p) {
  try {
    await flush();
    if (!S.store) return;
    const store = S.store;
    const versions = await store.history();
    const list = div("history-index"), preview = historyPreview(), footer = div("modal-foot");
    if (!versions.length) return toast(L("\u5C1A\u65E0\u5386\u53F2\u7248\u672C", "No history yet"));
    let sequence = 0;
    async function pick(v, el) {
      const token = ++sequence;
      const switching = preview.childElementCount > 0 && !preview.firstElementChild?.classList.contains("empty-note");
      for (const other of list.children) other.classList.toggle("selected", other === el);
      if (switching) {
        preview.style.opacity = "0.6";
        preview.setAttribute("aria-busy", "true");
      } else {
        preview.replaceChildren(note(L("\u6B63\u5728\u8BFB\u53D6\u2026", "Loading\u2026")));
        footer.replaceChildren();
      }
      const { doc } = await store.load(v.rev);
      if (token !== sequence) return;
      preview.style.opacity = "";
      preview.removeAttribute("aria-busy");
      const old = doc?.pages[p.id];
      if (!doc || !old) {
        preview.replaceChildren(note(L("\u6B64\u65F6\u8FD8\u6CA1\u6709\u8FD9\u4E2A\u9875\u9762\u3002", "This page did not exist yet.")));
        footer.replaceChildren();
        return;
      }
      const { content, text } = historyBody(old.blocks, (b) => previewText(doc, b), previewLine);
      const time = new Date(v.edited).toLocaleString(L("zh-CN", "en-US"));
      preview.replaceChildren(
        span("muted", time + " \xB7 v" + v.rev),
        h("h2", "version-title", old.icon || "", title(old)),
        content
      );
      preview.scrollTop = 0;
      if (switching) animateUI(preview, [{ opacity: 0.55, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], 165);
      footer.replaceChildren();
      footer.append(
        btn("duplicate", L("\u590D\u5236\u7EAF\u6587\u672C", "Copy text"), (_e, t) => {
          copyText([title(old), ...text].join("\n"));
          flashCopied(t);
        }, "btn subtle"),
        grow(),
        btn(null, L("\u5DE5\u4F5C\u533A\u7248\u672C", "Workspace history"), showHistory, "btn border")
      );
      if (!p.locked && v.rev !== S.rev && !p.database) {
        footer.append(btn(null, L("\u6062\u590D\u672C\u9875", "Restore page"), () => confirmAction(
          L("\u6062\u590D\u8FD9\u4E00\u9875\uFF1F", "Restore this page?"),
          L("\u6062\u590D\u6807\u9898\u3001\u5C01\u9762\u3001\u6B63\u6587\u548C\u5A92\u4F53\u3002\u4FDD\u7559\u73B0\u6709\u7684\u5B50\u9875\u9762\u3001\u6570\u636E\u5E93\u3001\u5C5E\u6027\u503C\u548C\u8BC4\u8BBA\u3002", "Restore the title, cover, blocks and media. Existing subpages, databases, property values and comments are kept."),
          () => restoreContent(p, old),
          L("\u6062\u590D", "Restore")
        ), "btn primary"));
      }
    }
    for (const v of versions) {
      const time = new Date(v.edited).toLocaleString(L("zh-CN", "en-US"), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const el = btn(null, [span("truncate", time), span("truncate meta", "v" + v.rev + " \xB7 " + (v.label || ""))], (_e, b) => {
        void pick(v, b).catch(fail);
      }, "history-version");
      list.append(el);
    }
    modal([modalHead(L("\u9875\u9762\u5386\u53F2", "Page history")), div("history-browser", list, preview), footer], { width: 850 });
    const first = list.firstElementChild;
    if (first) await pick(versions[0], first);
  } catch (err) {
    fail(err);
  }
}
export {displayPlain, historyBody, historyPreview, pageHistory}
