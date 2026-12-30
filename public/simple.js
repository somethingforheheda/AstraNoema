// Auto-generated from web/simple.ts by ops/web-build.ts. Do not edit directly.
import {S, change, changeSinglePage, typing, title, canEditStructure, viewOwner} from './state.js'
import {col, createDB, row, clamp, colors, same, trashed} from './model.js'
import {$, $$, h, div, ib, item, line, toggle, pop, label, L, stop, pos, dragResize, confirmAction, copyText, dismiss, isModal, hasPop, isComposingInput, submenu, closeFlyout, input, note, toast} from './ui.js'
import {cleanHTML, fillRich, plain, caret, offsetOf, pointOffset, editorText, textHTML, colorList, privateRefs, isFormatInput} from './rich.js'
import {cellKey, rectangle, multipleCells, intersects, eachCell, spanIndex, includeSpans, mergeCells, unmergeCells, colorCells, transformAxis, moveAxisBand, serializeTableRange, parseTableClipboard, pasteTouches} from './cells.js'
import {inheritSlot} from './page-layout.js'
import {tableEdit} from './motion.js'
import {showTableAxis, tableHandles} from './table-drag.js'
const mountedTables = /* @__PURE__ */ new WeakMap();
function simpleData(rows = 3, cols = 3) {
  return { cells: Array.from({ length: rows }, () => Array(cols).fill("")), widths: Array(cols).fill(Math.floor(690 / cols)), header: false, first: false };
}
function convert(p, b) {
  const doc = S.doc;
  if (!doc || doc.pages[p.id] !== p || p.locked || !p.blocks.includes(b) || !canEditStructure(p)) return;
  change(L("\u8F6C\u6362\u4E3A\u6570\u636E\u5E93", "Turn into database"), () => {
    const headers = b.header ? b.cells[0] : [];
    const cols = b.cells[0].map((_x, i) => col(i ? "text" : "title", plain(headers[i]) || (i ? L("\u5217 ", "Column ") + (i + 1) : L("\u540D\u79F0", "Name")), b.widths[i]));
    const next = createDB(doc, p, L("\u65B0\u6570\u636E\u5E93", "New database"), cols);
    inheritSlot(next, b);
    if (b.depth) next.depth = b.depth;
    const db = doc.dbs[next.db];
    for (const cells of b.cells.slice(b.header ? 1 : 0)) {
      const props = {};
      cells.slice(1).forEach((v, i) => props[cols[i + 1].id] = plain(v));
      row(doc, db, plain(cells[0]), props);
    }
    p.blocks.splice(p.blocks.indexOf(b), 1, next);
  }, true, p);
}
function warnProtected() {
  toast(L("\u53D7\u4FDD\u62A4\u7684\u5F15\u7528\u9700\u8981\u4FDD\u7559\u5728\u539F\u5355\u5143\u683C\uFF0C\u672A\u5E94\u7528\u672C\u6B21\u64CD\u4F5C", "Protected references must stay in their original cells. No changes made."));
}
function paintCells(p, b, root, range, color, bg) {
  const next = { cells: b.cells, cellColors: b.cellColors && structuredClone(b.cellColors) };
  colorCells(next, range, color, bg);
  if (!same(next.cellColors, b.cellColors)) editTable(p, b, root, () => {
    b.cellColors = next.cellColors;
  });
}
function editTable(p, b, root, mutate, repaint = true) {
  if (!root.isConnected || p.locked || S.team && !S.team.canEdit(p) || !p.blocks.includes(b)) return;
  const row2 = root.parentElement;
  if (p.database || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId || !row2?.classList.contains("b-table") || row2.dataset.bid !== b.id) {
    change(title(p), mutate, repaint, p, "", "page");
    return;
  }
  let applied = false;
  changeSinglePage(p, () => {
    mutate();
    applied = true;
  });
  if (!applied || S.doc?.pages[p.id] !== p) return;
  if (repaint) {
    S.releaseBlocks?.();
    if (!root.isConnected || root.parentElement !== row2) return S.render();
    const left = root.scrollLeft;
    const fresh = simpleTable(p, b, Boolean(p.locked || S.team && !S.team.canEdit(p)));
    root.replaceWith(fresh);
    if (left) fresh.scrollLeft = left;
  }
  if (p.db) S.recordBodyChanged?.(p, true);
}
function simpleTable(p, b, locked, commands) {
  const root = div("simple-table");
  root.dataset.scrollKey = "simple:" + p.id + ":" + b.id;
  const n = b.cells[0].length, m = b.cells.length;
  const table = h("table", { class: "simple-grid" + (b.header ? " has-header" : "") + (b.first ? " has-first" : "") });
  const colgroup = h("colgroup");
  for (let i = 0; i < n; i++) colgroup.append(h("col", { style: { width: b.widths[i] + "px" } }));
  const resize = () => table.style.width = b.widths.reduce((s, n2) => s + n2, 0) + "px";
  resize();
  const spans = spanIndex(b);
  const protectedCells = [];
  function blocked(touches) {
    if (!protectedCells.some(([y, x]) => touches(y, x))) return false;
    warnProtected();
    return true;
  }
  const get = (y, x) => {
    const region = spans.get(cellKey(y, x));
    return $('.simple-edit[data-coord="' + (region?.top ?? y) + "-" + (region?.left ?? x) + '"]', root);
  };
  function focus(y, x, where = "all") {
    queueMicrotask(() => caret($('[data-doc="' + p.id + '"] .block[data-bid="' + b.id + '"] [data-coord="' + y + "-" + x + '"]'), where));
  }
  function insert(axis, index, copy = -1) {
    flushActive();
    if (blocked((y, x) => {
      const i = axis === "row" ? y : x;
      return i >= index || i === copy;
    })) return;
    tableEdit(root, axis, "insert", index, copy, () => editTable(p, b, root, () => transformAxis(b, axis, "insert", index, copy)));
    focus(axis === "row" ? index : 0, axis === "col" ? index : 0);
  }
  function remove(axis, index) {
    flushActive();
    const row2 = axis === "row";
    if (blocked((y, x) => {
      const i = row2 ? y : x;
      if (i !== index) return i > index;
      const span = spans.get(cellKey(y, x));
      return !(span && span.top === y && span.left === x && (row2 ? span.bottom > y : span.right > x));
    })) return;
    if ((row2 ? m : n) === 1) return S.removeBlock?.(p, b);
    tableEdit(root, axis, "delete", index, -1, () => editTable(p, b, root, () => transformAxis(b, axis, "delete", index)));
  }
  let selection = null, start = null, end = null;
  function clearHighlight() {
    for (const td of $$(".simple-picked", root)) td.classList.remove("simple-picked");
    selection = start = end = null;
  }
  function selectCells(y, x) {
    if (!start) start = [y, x];
    end = [y, x];
    selection = includeSpans(b, rectangle(start[0], start[1], y, x));
    getSelection()?.removeAllRanges();
    for (const td of $$("td", root)) {
      const at = td.dataset.at;
      if (!at) continue;
      const [i, j] = at.split(":").map(Number);
      td.classList.toggle("simple-picked", intersects(selection, rectangle(i, j)));
    }
  }
  function selectedText(r) {
    return serializeTableRange(b, r, plain);
  }
  function clearText(r, refocus = false) {
    flushActive();
    if (blocked((y, x) => intersects(r, rectangle(y, x)))) return;
    let any = false;
    eachCell(r, (i, j) => {
      if (b.cells[i][j]) any = true;
    });
    if (any) editTable(p, b, root, () => eachCell(r, (i, j) => b.cells[i][j] = ""));
    if (refocus) focus(r.top, r.left);
  }
  function menuAction() {
    const ownsView = viewOwner();
    return (action) => {
      const mounted = root.isConnected && current() ? root : $$(".simple-table").find((el) => el.dataset.scrollKey === root.dataset.scrollKey && !el.closest(".leaving"));
      const live = mounted && mountedTables.get(mounted);
      if (!ownsView() || !live?.current() || trashed(S.doc, live.p) || live.p.id !== p.id || live.b.id !== b.id || live.b !== b && !same(live.b, b)) {
        toast(L("\u8868\u683C\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672C\u6B21\u672A\u4FDD\u5B58\u3002\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The table or permissions changed. Select the cells again."));
        return;
      }
      action(live);
    };
  }
  function cellMenu(y, x, anchor) {
    if (locked) return;
    flushActive();
    if (selection && !intersects(selection, rectangle(y, x))) clearHighlight();
    const run = menuAction();
    const r = selection || includeSpans(b, rectangle(y, x));
    const merged = (b.merges || []).some((span) => intersects(span, r));
    const sameSpan = spans.get(cellKey(y, x));
    const canMerge = multipleCells(r) && (!sameSpan || ["top", "left", "bottom", "right"].some((k) => r[k] !== sameSpan[k]));
    function merge() {
      if (blocked((i, j) => (i !== r.top || j !== r.left) && intersects(r, rectangle(i, j)))) return;
      let loss = false;
      eachCell(r, (i, j) => {
        if ((i !== r.top || j !== r.left) && plain(b.cells[i][j]).trim()) loss = true;
      });
      const apply = () => run(({ p: p2, b: b2, root: root2 }) => {
        editTable(p2, b2, root2, () => mergeCells(b2, r));
        focus(r.top, r.left, "end");
      });
      if (!loss) return apply();
      confirmAction(L("\u5408\u5E76\u5355\u5143\u683C\uFF1F", "Merge cells?"), L("\u5C06\u4FDD\u7559\u5DE6\u4E0A\u89D2\u5355\u5143\u683C\u7684\u5185\u5BB9\uFF0C\u6E05\u7A7A\u5176\u4F59\u6240\u9009\u5355\u5143\u683C\u3002\u53EF\u4EE5\u64A4\u9500\u3002", "Keep the top-left cell and clear the other selected values. You can undo this."), apply, L("\u5408\u5E76", "Merge"));
    }
    const tint = () => {
      const current2 = b.cellColors?.[cellKey(r.top, r.left)];
      const active = multipleCells(r) ? void 0 : { fg: current2?.fg || "", bg: current2?.bg || "" };
      pop(
        anchor,
        colorList((color, bg) => run(({ p: p2, b: b2, root: root2 }) => paintCells(p2, b2, root2, r, color, bg)), active),
        { width: 242, sheet: true, cls: "palette-pop" }
      );
    };
    pop(anchor, [
      label(r.bottom - r.top + 1 + " \xD7 " + (r.right - r.left + 1)),
      canMerge ? item("table", L("\u5408\u5E76\u5355\u5143\u683C", "Merge cells"), () => run(merge)) : null,
      merged ? item("table", L("\u53D6\u6D88\u5408\u5E76", "Unmerge cells"), () => run(({ p: p2, b: b2, root: root2 }) => editTable(p2, b2, root2, () => unmergeCells(b2, r)))) : null,
      item("palette", L("\u989C\u8272", "Color"), () => run(tint)),
      item("duplicate", L("\u590D\u5236\u6240\u9009\u5185\u5BB9", "Copy selection"), () => run(() => copyText(selectedText(r)))),
      item("x", L("\u6E05\u7A7A\u5185\u5BB9", "Clear contents"), () => run((t) => t.clearText(r))),
      line(),
      item("plus", L("\u5728\u4E0B\u65B9\u63D2\u5165\u884C", "Insert row below"), () => run((t) => t.insert("row", r.bottom + 1))),
      item("plus", L("\u5728\u53F3\u4FA7\u63D2\u5165\u5217", "Insert column right"), () => run((t) => t.insert("col", r.right + 1)))
    ], { width: 210 });
  }
  function begin(e, y, x) {
    if (locked || e.button !== 0 || !(e.target instanceof Element) || e.target.closest("button,a,.simple-resize")) return;
    if (e.shiftKey && start) {
      stop(e);
      selectCells(y, x);
      return;
    }
    clearHighlight();
    start = [y, x];
    if (e.pointerType !== "mouse") return;
    const controller = new AbortController(), opts = { signal: controller.signal };
    window.addEventListener("pointermove", (ev) => {
      if (!(ev.buttons & 1)) return controller.abort();
      const dest = ev.target instanceof Element ? ev.target.closest("td[data-at]") : null;
      if (!dest || !table.contains(dest)) return;
      const at = dest.dataset.at;
      if (!at) return;
      const [i, j] = at.split(":").map(Number);
      if (!selection && i === y && j === x || end && i === end[0] && j === end[1]) return;
      stop(ev);
      selectCells(i, j);
    }, opts);
    const finish = () => {
      controller.abort();
      if (selection) {
        get(y, x)?.focus({ preventScroll: true });
        getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("pointerup", finish, opts);
    window.addEventListener("pointercancel", finish, opts);
    window.addEventListener("blur", finish, opts);
  }
  root.addEventListener("focusout", (e) => {
    if (e.relatedTarget instanceof Element && !root.contains(e.relatedTarget) && !e.relatedTarget.closest("#pop,#format,#dialog")) clearHighlight();
  });
  for (const action of ["cut", "copy"]) root.addEventListener(action, (e) => {
    if (!selection || !multipleCells(selection)) return;
    stop(e);
    if (!root.isConnected || !e.clipboardData || action === "cut" && (!interactive() || root.classList.contains("axis-dragging"))) return;
    flushActive();
    e.clipboardData.setData("text/plain", selectedText(selection));
    if (action === "cut") clearText(selection, true);
  });
  function tools(target) {
    flushActive();
    const run = menuAction();
    const whole = (fn) => () => run(({ p: p2, b: b2 }) => protectedCells.length ? warnProtected() : fn?.(p2, b2));
    pop(target, [
      toggle(L("\u6807\u9898\u884C", "Header row"), b.header, (v) => run(({ p: p2, b: b2, root: root2 }) => editTable(p2, b2, root2, () => b2.header = v)), "table"),
      toggle(L("\u6807\u9898\u5217", "Header column"), b.first, (v) => run(({ p: p2, b: b2, root: root2 }) => editTable(p2, b2, root2, () => b2.first = v)), "panel"),
      line(),
      item("maximize", L("\u9002\u5E94\u9875\u9762\u5BBD\u5EA6", "Fit to page width"), () => run(({ p: p2, b: b2, root: root2 }) => {
        const target2 = Math.max(70, Math.floor((root2.clientWidth - 4) / n));
        if (b2.widths.some((w) => w !== target2)) editTable(p2, b2, root2, () => b2.widths.fill(target2));
      })),
      canEditStructure(p) ? item("table", L("\u8F6C\u6362\u4E3A\u6570\u636E\u5E93", "Turn into database"), whole(convert)) : null,
      item("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), whole(S.duplicateBlock)),
      item("trash", L("\u5220\u9664\u8868\u683C", "Delete table"), whole(S.removeBlock), null, "danger")
    ]);
  }
  const current = () => S.doc?.pages[p.id] === p && p.blocks.includes(b) && !locked && !p.locked && (!S.team || S.team.canEdit(p));
  const interactive = () => current() && !isComposingInput() && !isModal() && !hasPop() && !root.closest(".leaving,[inert]");
  const rendered = /* @__PURE__ */ new WeakMap();
  function syncCell(edit, y, x, format = false) {
    if (!edit?.isConnected || !current() || isComposingInput(edit)) return;
    const html = edit.innerHTML, original = b.cells[y]?.[x];
    if (html === rendered.get(edit) || original == null) return;
    const next = cleanHTML(html);
    if (privateRefs(original) !== privateRefs(next)) {
      fillRich(edit, original);
      rendered.set(edit, edit.innerHTML);
      return warnProtected();
    }
    rendered.set(edit, html);
    if (original !== next) typing(p, format ? "" : b.id + "-" + y + "-" + x, () => b.cells[y][x] = next);
    if (commands && edit === document.activeElement && !format) {
      const match = editorText(edit).slice(0, offsetOf(edit)).match(/[@＠]([^@＠\s]{0,36})$/);
      if (match) commands.mention(p, b, edit, match);
      else commands.dismissIfFor(edit);
    }
  }
  const isHTMLEl = (v) => !!v && typeof v === "object" && "classList" in v && "blur" in v && typeof v.blur === "function";
  function flushActive() {
    const active = document.activeElement;
    if (!isHTMLEl(active) || !active.classList.contains("simple-edit") || isComposingInput(active)) return;
    if (!root.contains(active)) return active.blur();
    const [y, x] = (active.dataset.coord || "").split("-").map(Number);
    if (Number.isInteger(y) && Number.isInteger(x)) syncCell(active, y, x);
  }
  function axisMenu(target, axis, i) {
    if (!current() || !root.isConnected) return;
    flushActive();
    clearHighlight();
    const row2 = axis === "row", header = row2 ? "header" : "first";
    const range = row2 ? rectangle(i, 0, i, n - 1) : rectangle(0, i, m - 1, i);
    const run = menuAction();
    const act = (fn) => () => run(fn);
    const choices = [
      ...i === 0 ? [toggle(row2 ? L("\u6807\u9898\u884C", "Header row") : L("\u6807\u9898\u5217", "Header column"), b[header], (v) => {
        dismiss();
        run(({ p: p2, b: b2, root: root2 }) => editTable(p2, b2, root2, () => b2[header] = v));
      }, row2 ? "table" : "panel")] : [],
      submenu("paint", L("\u989C\u8272", "Color"), () => colorList((color, bg) => {
        run(({ p: p2, b: b2, root: root2 }) => paintCells(p2, b2, root2, range, color, bg));
      }), { mobileSheet: true }),
      item(row2 ? "up" : "insertLeft", row2 ? L("\u5728\u4E0A\u65B9\u63D2\u5165", "Insert above") : L("\u5728\u5DE6\u4FA7\u63D2\u5165", "Insert left"), act((t) => t.insert(axis, i))),
      item(row2 ? "down" : "insertRight", row2 ? L("\u5728\u4E0B\u65B9\u63D2\u5165", "Insert below") : L("\u5728\u53F3\u4FA7\u63D2\u5165", "Insert right"), act((t) => t.insert(axis, i + 1))),
      item("duplicate", row2 ? L("\u590D\u5236\u884C", "Duplicate row") : L("\u590D\u5236\u5217", "Duplicate column"), act((t) => t.insert(axis, i + 1, i))),
      item("x", L("\u6E05\u7A7A\u5185\u5BB9", "Clear contents"), act((t) => t.clearText(range))),
      item("trash", row2 ? L("\u5220\u9664\u884C", "Delete row") : L("\u5220\u9664\u5217", "Delete column"), act((t) => t.remove(axis, i)), null, "danger")
    ];
    const body2 = div("axis-actions", choices);
    const search = input("", L("\u641C\u7D22\u64CD\u4F5C\u2026", "Search actions\u2026"), (value) => {
      closeFlyout(false, true);
      const q = value.trim().toLowerCase();
      const matches = choices.filter((node) => (node.textContent || "").toLowerCase().includes(q));
      for (const choice of choices) choice.classList.remove("current");
      if (q) matches[0]?.classList.add("current");
      body2.replaceChildren(...matches.length ? matches : [note(L("\u6CA1\u6709\u627E\u5230\u64CD\u4F5C", "No matching actions"))]);
      panel.reposition?.();
    }, { autocomplete: "off" });
    const desktop = matchMedia("(hover:hover)").matches;
    if (!desktop) target.focus({ preventScroll: true });
    const release = showTableAxis(table, b, target);
    const panel = pop(
      target,
      [div("page-menu-search", search), body2],
      { width: 238, sheet: true, cls: "axis-menu", focus: desktop ? search : null, close: release }
    );
  }
  function handle(axis, i) {
    const el = ib("grip", axis === "row" ? L("\u884C\u64CD\u4F5C", "Row actions") : L("\u5217\u64CD\u4F5C", "Column actions"), (_e, t) => axisMenu(t, axis, i), "simple-grip " + axis, 14);
    el.dataset.track = String(i);
    el.setAttribute("aria-description", axis === "col" ? L("\u7B2C " + (i + 1) + " \u5217\uFF0C\u62D6\u52A8\u8C03\u6574\u987A\u5E8F", "Column " + (i + 1) + ", drag to reorder") : L("\u7B2C " + (i + 1) + " \u884C\uFF0C\u62D6\u52A8\u8C03\u6574\u987A\u5E8F", "Row " + (i + 1) + ", drag to reorder"));
    el.classList.add("touch-grip");
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("aria-expanded", "false");
    el.draggable = false;
    el.oncontextmenu = stop;
    return el;
  }
  function key(event, y, x, el) {
    if (event.isComposing || locked || commands?.commandKeys(event, el) || hasPop() || isModal() || root.classList.contains("axis-dragging")) return;
    const d = event.shiftKey ? -1 : 1, k = event.key;
    if (event.shiftKey && k === "F10") {
      stop(event);
      cellMenu(y, x, pos(el));
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && k.toLowerCase() === "a") {
      const s = getSelection();
      const full = !el.textContent || s?.rangeCount && s.toString().length >= el.textContent.length;
      if (full) {
        stop(event);
        start = [0, 0];
        selectCells(m - 1, n - 1);
        return;
      }
    }
    if (event.shiftKey && k.startsWith("Arrow")) {
      stop(event);
      if (!start) start = [y, x];
      const [i, j] = end || [y, x];
      selectCells(clamp(i + (k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0), 0, m - 1), clamp(j + (k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0), 0, n - 1));
      return;
    }
    if (selection && ["Delete", "Backspace"].includes(k)) {
      stop(event);
      clearText(selection, true);
      return;
    }
    if (selection && k === "Escape") {
      stop(event);
      clearHighlight();
      caret(el);
      return;
    }
    if (selection && !["Meta", "Control", "Shift", "Alt"].includes(k) && !event.metaKey && !event.ctrlKey) clearHighlight();
    const region = spans.get(cellKey(y, x));
    let yy = y, xx = x;
    if (k === "Tab") {
      do {
        xx += d;
        if (xx >= n) {
          xx = 0;
          yy++;
        } else if (xx < 0) {
          xx = n - 1;
          yy--;
        }
      } while (yy >= 0 && yy < m && get(yy, xx) === el);
    } else if (k === "Enter" && !event.shiftKey) yy = (region?.bottom ?? y) + 1;
    else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(k)) {
      const s = getSelection();
      if (!s?.isCollapsed || !s.rangeCount || !s.anchorNode) return;
      const pos2 = pointOffset(el, s.anchorNode, s.anchorOffset);
      const content = editorText(el).replace(/\n$/, "");
      if (k === "ArrowLeft" && pos2 === 0) xx--;
      else if (k === "ArrowRight" && pos2 >= content.length) xx = (region?.right ?? x) + 1;
      else if (k === "ArrowUp" || k === "ArrowDown") {
        const up = k === "ArrowUp";
        if ((up ? content.slice(0, pos2) : content.slice(pos2)).includes("\n")) return;
        const range = s.getRangeAt(0), box = range.getBoundingClientRect();
        const all = range.cloneRange();
        all.selectNodeContents(el);
        const lines = all.getBoundingClientRect();
        if (box.height && (up ? box.top - lines.top : lines.bottom - box.bottom) > box.height / 2) return;
        yy = up ? y - 1 : (region?.bottom ?? y) + 1;
      } else return;
    } else if (k === "Escape") {
      stop(event);
      const panel = el.closest(".peek-panel");
      el.blur();
      if (panel?.isConnected) panel.focus({ preventScroll: true });
      return;
    } else return;
    stop(event);
    if (yy === m && (k === "Tab" || k === "Enter")) return insert("row", m);
    start = null;
    if (get(yy, xx)) caret(get(yy, xx), "all");
  }
  function paste(e, y, x) {
    stop(e);
    if (!root.isConnected || !interactive() || root.classList.contains("axis-dragging") || !e.clipboardData) return;
    const { types } = e.clipboardData, text = e.clipboardData.getData("text/plain");
    if (!text && (!types || !Array.from(types).includes("text/plain"))) return;
    const parsed = parseTableClipboard(text);
    if (parsed.error !== void 0) return toast(parsed.error === "nul" ? L("\u7C98\u8D34\u5185\u5BB9\u5305\u542B\u7A7A\u5B57\u7B26\uFF0C\u8868\u683C\u672A\u66F4\u6539", "The clipboard contains a null character. Table unchanged.") : L("\u7C98\u8D34\u5185\u5BB9\u7684\u5F15\u53F7\u683C\u5F0F\u4E0D\u5B8C\u6574\uFF0C\u8868\u683C\u672A\u66F4\u6539", "Check the quotation marks. Table unchanged."));
    const { rows, cols } = parsed, one = rows.length === 1 && cols === 1;
    const multi = selection && multipleCells(selection) ? selection : null;
    if (multi) {
      y = multi.top;
      x = multi.left;
    }
    const region = multi && one ? multi : rectangle(y, x, y + rows.length - 1, x + cols - 1);
    const height = Math.max(m, region.bottom + 1), width = Math.max(n, region.right + 1);
    const limit = S.team ? 64 << 20 : S.store?.config?.maxDocument;
    if (limit) {
      let copies = 1;
      if (multi && one) {
        copies = 0;
        eachCell(region, (i, j) => {
          const span = spans.get(cellKey(i, j));
          if (!span || span.top === i && span.left === j) copies++;
        });
      }
      let size = height * (3 * width + 2) + 1;
      if (size <= limit && size + text.length * 6 * copies > limit) {
        const encoder = new TextEncoder();
        for (const line2 of rows) for (const value of line2) {
          size += copies * (encoder.encode(JSON.stringify(textHTML(value))).length - 2);
        }
      }
      if (size > limit) return toast(L("\u7C98\u8D34\u540E\u8868\u683C\u8D85\u8FC7\u4FDD\u5B58\u4E0A\u9650\uFF0C\u672A\u4FEE\u6539\u8868\u683C", "Paste exceeds the storage limit. Table unchanged."));
    }
    if (parsed.plain && !multi) return document.execCommand("insertText", false, text);
    const touches = (box) => pasteTouches(region, rows, one, box);
    if (blocked((i, j) => touches(spans.get(cellKey(i, j)) || rectangle(i, j)))) return;
    flushActive();
    const serial = S.editSerial, access = S.team?.access;
    const apply = () => {
      if (!root.isConnected || !interactive() || S.editSerial !== serial || S.team?.access !== access) return;
      editTable(p, b, root, () => {
        if (one) {
          const value = textHTML(rows[0][0]);
          eachCell(region, (i, j) => {
            const span = spans.get(cellKey(i, j));
            if (!span || span.top === i && span.left === j) b.cells[i][j] = value;
          });
          return;
        }
        if (b.merges) b.merges = b.merges.filter((span) => !touches(span));
        while (b.widths.length < width) b.widths.push(160);
        while (b.cells.length < height) b.cells.push([]);
        for (const line2 of b.cells) while (line2.length < width) line2.push("");
        rows.forEach((line2, i) => line2.forEach((value, j) => b.cells[y + i][x + j] = textHTML(value)));
      });
      focus(y, x);
    };
    const added = height * width - m * n;
    if (added > 5e3) return confirmAction(
      L("\u6269\u5C55\u666E\u901A\u8868\u683C\uFF1F", "Expand simple table?"),
      L("\u8FD9\u6B21\u7C98\u8D34\u5C06\u65B0\u589E " + added + " \u4E2A\u5355\u5143\u683C\uFF0C\u53EF\u80FD\u9700\u8981\u4E00\u4E9B\u65F6\u95F4\u3002", "Pasting adds " + added + " cells and may take a while."),
      apply,
      L("\u7EE7\u7EED\u7C98\u8D34", "Continue pasting")
    );
    apply();
  }
  const body = h("tbody");
  b.cells.forEach((r, y) => {
    const tr = h("tr");
    r.forEach((value, x) => {
      if (privateRefs(value)) protectedCells.push([y, x]);
      const id = cellKey(y, x), region = spans.get(id), tint = b.cellColors?.[id];
      if (region && (region.top !== y || region.left !== x)) return;
      const td = h("td", { "data-at": id, "data-col": x });
      if (region) {
        td.rowSpan = region.bottom - y + 1;
        td.colSpan = region.right - x + 1;
      }
      if (tint?.fg && colors.includes(tint.fg)) td.style.color = "var(--t-" + tint.fg + ")";
      if (tint?.bg && colors.includes(tint.bg)) td.style.background = "color-mix(in srgb,var(--" + tint.bg + (["red", "blue"].includes(tint.bg) ? "-tag" : "") + ") 48%,var(--bg))";
      const edit = fillRich(h("div", {
        class: "simple-edit",
        "data-coord": y + "-" + x,
        contenteditable: !locked,
        role: "textbox",
        "aria-label": L("\u7B2C " + (y + 1) + " \u884C\uFF0C\u7B2C " + (x + 1) + " \u5217", "Row " + (y + 1) + ", column " + (x + 1)),
        onkeydown: (e) => key(e, y, x, edit),
        onpaste: (e) => paste(e, y, x),
        onblur: () => syncCell(edit, y, x),
        onfocusout: () => syncCell(edit, y, x),
        oncompositionend: () => syncCell(edit, y, x),
        oninput: (e) => syncCell(edit, y, x, isFormatInput(e))
      }), value);
      td.append(edit);
      if (!locked) {
        rendered.set(edit, edit.innerHTML);
        td.onpointerdown = (e) => begin(e, y, x);
        td.oncontextmenu = (e) => {
          if (!getSelection()?.isCollapsed && !selection) return;
          stop(e);
          cellMenu(y, x, pos(e));
        };
        const more = ib("more", L("\u5355\u5143\u683C\u83DC\u5355", "Cell options"), (_e, button) => cellMenu(y, x, pos(button)), "simple-cell-menu tiny", 13);
        more.onpointerdown = (e) => e.preventDefault();
        td.append(more);
        if (!y) {
          const end2 = region?.right ?? x;
          const total = b.widths.slice(x, end2 + 1).reduce((sum, w) => sum + w, 0);
          let left = 0;
          for (let i = x; i <= end2; i++) {
            const grip2 = handle("col", i);
            if (end2 > x) grip2.style.left = "calc(" + (left + b.widths[i] / 2) / total * 100 + "% - 11px)";
            left += b.widths[i];
            td.append(grip2);
          }
        }
        if (!x) for (let i = y; i <= (region?.bottom ?? y); i++) {
          const grip2 = handle("row", i);
          if (td.rowSpan > 1) grip2.style.top = "calc(" + (i - y + 0.5) / td.rowSpan * 100 + "% - 11px)";
          td.append(grip2);
        }
        const grip = div("simple-resize");
        grip.onpointerdown = (e) => {
          if (e.button !== 0 || e.isPrimary === false || !interactive() || !root.isConnected) return;
          flushActive();
          const col2 = region?.right ?? x, { cells, widths } = b, start2 = widths[col2];
          let next = start2;
          const valid = () => root.isConnected && interactive() && b.cells === cells && b.widths === widths && widths[col2] === start2;
          const reset = () => {
            if (!root.isConnected) return;
            colgroup.children[col2].style.width = b.widths[col2] + "px";
            resize();
          };
          const cancel = dragResize(e, (dx) => {
            if (!valid()) return cancel();
            next = clamp(Math.round(start2 + dx), 60, 950);
            colgroup.children[col2].style.width = next + "px";
            table.style.width = widths.reduce((s, w) => s + w, 0) + next - start2 + "px";
          }, () => {
            if (!valid() || next === start2) return reset();
            editTable(p, b, root, () => widths[col2] = next, false);
            if (widths[col2] !== next) reset();
          }, reset);
        };
        td.append(grip);
      }
      tr.append(td);
    });
    body.append(tr);
  });
  table.append(colgroup, body);
  root.append(div(
    "simple-inner",
    table,
    !locked ? ib("plus", L("\u6DFB\u52A0\u5217", "Add column"), () => insert("col", n), "simple-add-col", 14) : null,
    !locked ? ib("plus", L("\u6DFB\u52A0\u884C", "Add row"), () => insert("row", m), "simple-add-row", 14) : null
  ));
  if (!locked) mountedTables.set(root, { p, b, root, current, insert, remove, clearText });
  if (!locked) root.append(ib("more", L("\u8868\u683C\u9009\u9879", "Table options"), (_e, t) => tools(t), "simple-tools", 16));
  if (!locked) tableHandles(root, table, b, {
    current: interactive,
    prepare() {
      flushActive();
      clearHighlight();
    },
    move(axis, from, end2, to) {
      flushActive();
      if (blocked((y, x) => {
        const i = axis === "row" ? y : x;
        return i >= Math.min(from, to) && i <= Math.max(end2, to + end2 - from);
      })) return;
      tableEdit(root, axis, "move", to, from, () => editTable(p, b, root, () => moveAxisBand(b, axis, from, end2, to)), end2 - from + 1);
    }
  });
  return root;
}
export {simpleData, simpleTable}
