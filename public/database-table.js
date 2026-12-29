// Auto-generated from web/database-table.ts by ops/web-build.ts. Do not edit directly.
import {beginColumnDrag, columnOrderForMove} from './column-drag.js'
import {TableSummaryManager, summaryFooterHeight} from './database-summary.js'
import {findMountedCellElement, reconcileRange} from './database-selection.js'
import {buildTableFlatItems, isContainedNode} from './database-rows.js'
import {S, change, title} from './state.js'
import {column, display, clamp, matches} from './model.js'
import {getFormulaGraph} from './formula.js'
import {h, div, span, icon, btn, ib, pos, checkbox, pref, L, stop, dragResize} from './ui.js'
import {columnMenu, chooseColumnType, viewChange, typeIcon} from './properties.js'
import {settings} from './views.js'
import {animateUI, moving} from './motion.js'
import {filteredView} from './view-filters.js'
import {AdaptiveVirtualizer, computeColumnMetrics, computeScrollMapping, computeVisibleColumns, toScrollTopForLogical, toVisualTop} from './db-virtual.js'
import {requireDoc, activePopover, fillCellNode, makeCellNode, positionColumnElement, reconcileCellPicker, repositionTablePopover} from './database-cells.js'
const scrollMemory = /* @__PURE__ */ new Map();
function isMountedRowEntry(entry) {
  return entry.item.kind === "row" && entry.colMap !== null;
}
function baseRowHeight(ctx) {
  if (ctx.v.compact) return 29;
  if (typeof matchMedia === "function" && matchMedia("(max-width:680px)").matches) return 45;
  return 37;
}
function width(ctx, c) {
  return ctx.v.widths?.[c.id] || c.width || 160;
}
const tableTail = 72;
function frozenColumns(widths, requested, available, gutter) {
  if (requested < 1) return 0;
  let count = 0, used = gutter;
  const limit = Math.min(requested, widths.length);
  const budget = available - Math.min(220, Math.max(148, Math.round(available * 0.32)));
  while (count < limit && used + widths[count] <= budget) used += widths[count++];
  return count;
}
function requestedFrozenCount(ctx) {
  const freezeId = ctx.v.freeze;
  if (!freezeId) return 0;
  const direct = ctx.cols.findIndex((c) => c.id === freezeId);
  if (direct >= 0) return direct + 1;
  const dbCols = ctx.db.columns;
  const colOrder = ctx.v.columnOrder;
  const ordered = colOrder ? [...colOrder.map((id) => dbCols.find((c) => c.id === id)).filter((c) => Boolean(c)), ...dbCols.filter((c) => !colOrder.includes(c.id))] : dbCols;
  const fullIdx = ordered.findIndex((c) => c.id === freezeId);
  if (fullIdx < 0) return 0;
  const visibleIds = new Set(ctx.cols.map((c) => c.id));
  let count = 0;
  for (let i = 0; i < fullIdx; i++) if (visibleIds.has(ordered[i].id)) count++;
  return count;
}
function cellScrollLeft(metrics, index, left, viewport, rowStart = false) {
  if (rowStart && index === 0) return 0;
  if (index < metrics.frozenCount || index >= metrics.count) return left;
  const start = metrics.lefts[index], colWidth = metrics.widths[index];
  const room = viewport - metrics.frozenWidth;
  const trailing = index === metrics.count - 1 ? metrics.tailWidth : 0;
  const end = start + colWidth + Math.min(trailing, Math.max(0, room - colWidth));
  if (colWidth > room || start < left + metrics.frozenWidth) return Math.max(0, start - metrics.frozenWidth);
  if (end > left + viewport) return Math.max(0, end - viewport);
  return left;
}
function gutterWidthFor(ctx, environment) {
  const mobile = typeof matchMedia === "function" && matchMedia("(max-width:680px)").matches;
  const compact = mobile && matchMedia("(hover:hover) and (pointer:fine)").matches;
  const toolsW = ctx.locked ? 0 : mobile ? compact || environment.selectionStore.selectedCount(ctx.b.id) ? 28 : 0 : 70;
  return toolsW + (ctx.v.rowNumbers ? mobile ? 32 : 42 : 0);
}
function columnAffectsView(ctx, colId) {
  const v = filteredView(ctx);
  const depCols = getFormulaGraph(ctx.db).getAffectedColumns(colId);
  const affected = /* @__PURE__ */ new Set([colId, ...depCols]);
  if (v.group && affected.has(v.group)) return true;
  if (v.subGroup && affected.has(v.subGroup)) return true;
  if ((v.sorts || []).some((s) => affected.has(s.col))) return true;
  if ((v.colors || []).some((r) => Boolean(r.col && affected.has(r.col)))) return true;
  const hasFilter = (rules) => (rules || []).some((f) => f.filters ? hasFilter(f.filters) : Boolean(f.col && affected.has(f.col)));
  if (hasFilter(v.filters)) return true;
  if (S.query[ctx.b.id]?.trim()) return true;
  return false;
}
class VirtualTableController {
  environment;
  ctx;
  virtualizer;
  flatItems;
  rowIdToFlat;
  axes;
  heightCache;
  pendingMeasurements;
  observedContents;
  wrapColumns;
  mounted;
  rowPool;
  headCells;
  scrollFrame;
  measureFrame;
  summary;
  lastAnchorIndex;
  lastColKey;
  metrics;
  columnMove = null;
  previewWidths;
  resizingColId;
  cancelWidth = null;
  wasHidden;
  pendingScrollRestore;
  baseHeight = 36;
  heightSignature = "";
  destroyed;
  resizeObs;
  viewportObs;
  vscroll;
  grid;
  head;
  body;
  footer;
  emptyHint;
  onScrollBound;
  onWindowResizeBound;
  constructor(ctx, environment) {
    this.environment = environment;
    this.ctx = ctx;
    this.virtualizer = new AdaptiveVirtualizer(5, 14);
    this.flatItems = [];
    this.rowIdToFlat = /* @__PURE__ */ new Map();
    this.axes = null;
    this.heightCache = /* @__PURE__ */ new Map();
    this.pendingMeasurements = /* @__PURE__ */ new Map();
    this.observedContents = /* @__PURE__ */ new Map();
    this.wrapColumns = [];
    this.mounted = /* @__PURE__ */ new Map();
    this.rowPool = [];
    this.headCells = /* @__PURE__ */ new Map();
    this.scrollFrame = 0;
    this.measureFrame = 0;
    this.summary = new TableSummaryManager(positionColumnElement);
    this.footer = null;
    this.lastAnchorIndex = 0;
    this.lastColKey = "";
    this.metrics = computeColumnMetrics([], 0, 0, tableTail);
    this.previewWidths = /* @__PURE__ */ new Map();
    this.resizingColId = null;
    this.wasHidden = false;
    this.pendingScrollRestore = null;
    this.destroyed = false;
    this.resizeObs = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => this.onResize(entries)) : null;
    this.vscroll = div("db-vscroll");
    this.grid = h("div", { class: "db-grid db-vgrid", role: "grid" });
    this.head = h("div", { class: "db-head db-vhead", role: "row" });
    this.body = div("db-vbody");
    this.emptyHint = div("db-empty-hint", L("\u6CA1\u6709\u7B26\u5408\u5F53\u524D\u7B5B\u9009\u6216\u641C\u7D22\u6761\u4EF6\u7684\u8BB0\u5F55", "No pages match the current filters or search"));
    this.emptyHint.hidden = true;
    this.grid.append(this.head, this.body, this.emptyHint);
    this.vscroll.append(this.grid);
    this.onScrollBound = () => {
      if (this.vscroll.isConnected && this.vscroll.clientWidth > 0) {
        this.pendingScrollRestore = null;
        const mem = scrollMemory.get(this.ctx.b.id) || { top: 0, left: 0 };
        mem.top = this.vscroll.scrollTop;
        mem.left = this.vscroll.scrollLeft;
        scrollMemory.set(this.ctx.b.id, mem);
      }
      if (!this.scrollFrame) {
        this.scrollFrame = requestAnimationFrame(() => {
          this.scrollFrame = 0;
          if (!this.destroyed) this.renderWindow();
        });
      }
    };
    this.vscroll.addEventListener("scroll", this.onScrollBound, { passive: true });
    this.onWindowResizeBound = () => {
      if (this.destroyed) return;
      if (!this.vscroll.isConnected || !this.vscroll.clientWidth) {
        this.wasHidden = true;
        return;
      }
      const restoring = this.wasHidden || !!this.pendingScrollRestore;
      const saved = this.pendingScrollRestore || (this.wasHidden ? scrollMemory.get(this.ctx.b.id) || null : null);
      this.wasHidden = false;
      this.pendingScrollRestore = null;
      const prevGutter = this.metrics.gutterWidth;
      const prevFrozen = this.metrics.frozenCount;
      const prevBase = this.baseHeight;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const cellEl = active?.matches(".db-cell") && this.body.contains(active) ? active : null;
      const rowId = cellEl?.closest("[data-row]")?.dataset.row;
      const colId = cellEl?.dataset.col;
      const origin = activePopover()?.cellOrigin;
      const editor = origin ? { block: origin.block, rowId: origin.row, colId: origin.col } : this.environment.editingCell;
      this.computeMetrics();
      if (prevGutter !== this.metrics.gutterWidth || prevBase !== this.baseHeight) {
        if (restoring && saved) {
          this.vscroll.scrollTop = saved.top;
          this.vscroll.scrollLeft = saved.left;
        }
        this.updateData(this.ctx, false);
        reconcileCellPicker(this.environment, this.ctx);
        if (rowId && colId && document.activeElement === document.body) {
          this.scrollToCell(rowId, colId);
          findMountedCellElement(this.ctx.b.id, rowId, colId)?.focus({ preventScroll: true });
        } else if (editor?.block === this.ctx.b.id) {
          this.scrollToCell(editor.rowId, editor.colId);
        }
        repositionTablePopover(this.environment, this.ctx);
        return;
      }
      this.head.style.width = this.metrics.totalWidth + "px";
      this.body.style.width = this.metrics.totalWidth + "px";
      this.updateLayoutClasses();
      if (restoring && saved) {
        this.vscroll.scrollTop = saved.top;
        this.vscroll.scrollLeft = saved.left;
      }
      this.clampScroll();
      if (cellEl && colId) {
        const x = Number(cellEl.dataset.colIdx);
        this.vscroll.scrollLeft = cellScrollLeft(this.metrics, x, this.vscroll.scrollLeft, this.getViewportSize().vw);
      } else if (editor?.block === this.ctx.b.id && prevFrozen > this.metrics.frozenCount) {
        const ex = this.ctx.cols.findIndex((c) => c.id === editor.colId);
        if (ex >= this.metrics.frozenCount && ex < prevFrozen) {
          this.vscroll.scrollLeft = cellScrollLeft(this.metrics, ex, this.vscroll.scrollLeft, this.getViewportSize().vw);
        }
      }
      this.renderWindow();
      repositionTablePopover(this.environment, this.ctx);
      if (this.wrapColumns.length) this.measureWrappedRows(this.mounted);
    };
    window.addEventListener("resize", this.onWindowResizeBound, { passive: true });
    window.addEventListener("orientationchange", this.onWindowResizeBound, { passive: true });
    window.addEventListener("bl:layout", this.onWindowResizeBound, { passive: true });
    window.visualViewport?.addEventListener("resize", this.onWindowResizeBound, { passive: true });
    this.viewportObs = typeof ResizeObserver === "function" ? new ResizeObserver(this.onWindowResizeBound) : null;
    this.viewportObs?.observe(this.vscroll);
    this.updateData(ctx, true);
    if (!this.vscroll.isConnected) {
      queueMicrotask(() => {
        if (!this.destroyed && this.vscroll.isConnected && this.vscroll.clientWidth > 0) this.onWindowResizeBound();
      });
    }
  }
  cancelColumnMove() {
    this.columnMove?.cancel();
    if (S.drag?.type === "dbcol" && S.drag.owner === this) S.drag = null;
  }
  cancelRowAnimation(entry) {
    const anim = entry.anim;
    if (anim) {
      entry.anim = null;
      anim.cancel();
    }
  }
  runRowAnimation(entry, frames, duration) {
    this.cancelRowAnimation(entry);
    let anim = null;
    anim = animateUI(entry.el, frames, duration, void 0, () => {
      if (anim && entry.anim === anim) entry.anim = null;
    }) || null;
    entry.anim = anim;
  }
  destroy() {
    this.destroyed = true;
    this.cancelWidth?.();
    this.cancelColumnMove();
    if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame);
    if (this.measureFrame) cancelAnimationFrame(this.measureFrame);
    this.summary.destroy();
    for (const entry of this.mounted.values()) this.cancelRowAnimation(entry);
    this.vscroll.removeEventListener("scroll", this.onScrollBound);
    window.removeEventListener("resize", this.onWindowResizeBound);
    window.removeEventListener("orientationchange", this.onWindowResizeBound);
    window.removeEventListener("bl:layout", this.onWindowResizeBound);
    window.visualViewport?.removeEventListener("resize", this.onWindowResizeBound);
    this.resizeObs?.disconnect();
    this.viewportObs?.disconnect();
    this.pendingMeasurements.clear();
    this.observedContents.clear();
    this.heightCache.clear();
    this.previewWidths.clear();
    this.resizingColId = null;
    this.mounted.clear();
    this.rowPool.length = 0;
    this.headCells.clear();
  }
  clampScroll() {
    if (!this.vscroll.isConnected || !this.vscroll.clientWidth) return;
    const { vh, vw } = this.getViewportSize();
    const maxLeft = Math.max(0, this.metrics.totalWidth - vw);
    const nextLeft = clamp(this.vscroll.scrollLeft, 0, maxLeft);
    if (nextLeft !== this.vscroll.scrollLeft) this.vscroll.scrollLeft = nextLeft;
    const virtualH = computeScrollMapping(this.virtualizer.tree.total, vh).virtualHeight;
    const maxTop = Math.max(0, virtualH - vh);
    const nextTop = clamp(this.vscroll.scrollTop, 0, maxTop);
    if (nextTop !== this.vscroll.scrollTop) this.vscroll.scrollTop = nextTop;
    const mem = scrollMemory.get(this.ctx.b.id);
    if (mem && (mem.left !== this.vscroll.scrollLeft || mem.top !== this.vscroll.scrollTop)) {
      mem.left = this.vscroll.scrollLeft;
      mem.top = this.vscroll.scrollTop;
    }
  }
  computeMetrics() {
    const ctx = this.ctx;
    const widths = ctx.cols.map((c) => this.previewWidths.get(c.id) ?? width(ctx, c));
    const gutter = gutterWidthFor(ctx, this.environment);
    const available = this.vscroll.clientWidth;
    if ((ctx.p.database || ctx.expanded) && available >= 560 && !Object.keys(ctx.v.widths || {}).length && !this.previewWidths.size) {
      const total = widths.reduce((sum, w) => sum + w, 0);
      const remaining = available - gutter - tableTail;
      if (total > remaining && remaining >= total * 0.76) {
        const factor = remaining / total;
        widths.forEach((w, i) => {
          widths[i] = Math.max(Math.min(86, w), Math.floor(w * factor));
        });
      }
    }
    const requested = requestedFrozenCount(ctx);
    const frozen = frozenColumns(widths, requested, available || ctx.root?.clientWidth || window.innerWidth, gutter);
    this.metrics = computeColumnMetrics(widths, frozen, gutter, tableTail);
    this.baseHeight = baseRowHeight(ctx);
    const styleKey = JSON.stringify([this.baseHeight, !!ctx.v.compact, window.innerWidth, available, ctx.v.showPageIcon !== false]);
    this.wrapColumns = [];
    for (let x = 0; x < ctx.cols.length; x++) {
      const c = ctx.cols[x];
      if (ctx.v.wrap?.[c.id] ?? ctx.v.wrapAll) {
        this.wrapColumns.push({ c, x, signature: JSON.stringify([styleKey, c.id, c.type, this.metrics.widths[x]]) });
      }
    }
    this.heightSignature = JSON.stringify(this.wrapColumns.map((w) => w.signature));
    if (!this.wrapColumns.length) this.heightCache.clear();
  }
  wrappedHeightRecord(item2) {
    const doc = requireDoc();
    const previous = this.heightCache.get(item2.key);
    const cells = /* @__PURE__ */ new Map();
    let height = this.baseHeight;
    for (const { c, x, signature: colSignature } of this.wrapColumns) {
      const signature = c.type === "title" ? colSignature + "|" + JSON.stringify([item2.tree?.depth, item2.tree?.count, item2.tree?.closed]) : colSignature;
      const text = display(doc, item2.p, c);
      let cached = previous?.cells.get(c.id);
      if (!cached || cached.signature !== signature || cached.text !== text) {
        const charsPerLine = Math.max(6, Math.floor((Math.max(60, this.metrics.widths[x]) - 18) / 11));
        let lines = 0;
        for (const part of text.split(/\r\n?|\n/)) lines += Math.max(1, Math.ceil(part.length / charsPerLine));
        cached = { signature, text, height: Math.max(this.baseHeight, Math.min(12, lines) * 20 + (this.ctx.v.compact ? 8 : 16)) };
      }
      cells.set(c.id, cached);
      height = Math.max(height, cached.height);
    }
    const record = { signature: this.heightSignature, cells, height };
    this.heightCache.set(item2.key, record);
    return record;
  }
  buildFlatItems() {
    const doc = requireDoc();
    const ctx = this.ctx;
    this.footer?.el.remove();
    this.footer = null;
    const plan = buildTableFlatItems(doc, ctx, baseRowHeight(ctx), this.wrapColumns.length > 0, (item2) => this.wrappedHeightRecord(item2).height);
    if (plan.footerItem) {
      this.footer = this.summary.createFooter(plan.footerItem, this.metrics);
      this.grid.append(this.footer.el);
    }
    ctx.drawn = plan.drawn;
    ctx.drawnIndex = plan.drawnIndex;
    this.flatItems = plan.items;
    this.rowIdToFlat = plan.rowIdToFlat;
    const active = S.cell?.block === ctx.b.id ? S.cell : null;
    const cursor = reconcileRange(this.environment.selectionStore.selectionFor(ctx.b.id), active, this.axes, plan.drawn, ctx.cols, plan.drawnIndex);
    if (active) S.cell = cursor;
    this.axes = { rows: plan.drawn, cols: ctx.cols };
    this.virtualizer.resetHeights(plan.heights);
  }
  updateLayoutClasses() {
    const ctx = this.ctx, { v, db } = ctx;
    this.grid.className = "db-grid db-vgrid" + (v.lines === false ? " borderless" : "") + (v.compact ? " compact-rows" : "");
    this.grid.style.setProperty("--db-add-inset", this.metrics.gutterWidth + "px");
    this.grid.setAttribute("aria-label", db.title || title(ctx.p));
    const fullPage = !!(ctx.p.database || ctx.expanded);
    const inlineVirtual = !fullPage && (this.flatItems.length > 40 || ctx.cols.length > 12);
    this.vscroll.classList.toggle("full-vscroll", fullPage);
    this.vscroll.classList.toggle("inline-vscroll", inlineVirtual);
    this.vscroll.classList.toggle("natural-vscroll", !fullPage && !inlineVirtual);
  }
  updateData(ctx, restoreScroll = false) {
    this.cancelColumnMove();
    const canAnimate = !restoreScroll && moving() && this.mounted.size > 0 && this.mounted.size <= 120;
    const beforePos = canAnimate ? /* @__PURE__ */ new Map() : null;
    const prevFlatLen = this.flatItems.length;
    if (beforePos) {
      const scrollTop = this.vscroll.scrollTop;
      const mapping = this.virtualizer.computeWindow(scrollTop, this.getViewportSize().vh, performance.now()).mapping;
      for (const [idx, entry] of this.mounted) {
        if (entry.item.kind === "row" || entry.item.kind === "group") {
          const y = Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx), scrollTop, mapping));
          beforePos.set(entry.itemKey, y);
        }
      }
    }
    this.ctx = ctx;
    this.computeMetrics();
    this.buildFlatItems();
    this.updateLayoutClasses();
    this.emptyHint.hidden = !(ctx.rows.length === 0 && (filteredView(ctx).filters?.length || S.query[ctx.b.id]));
    this.summary.cancelPending();
    for (const entry of this.mounted.values()) {
      this.unobserveRow(entry);
      this.cancelRowAnimation(entry);
      entry.el.remove();
    }
    this.mounted.clear();
    this.rowPool.length = 0;
    this.head.replaceChildren();
    this.headCells.clear();
    this.lastColKey = "";
    this.head.style.width = this.metrics.totalWidth + "px";
    this.body.style.width = this.metrics.totalWidth + "px";
    if (restoreScroll) {
      const mem = scrollMemory.get(ctx.b.id);
      if (mem) {
        this.vscroll.scrollTop = mem.top;
        this.vscroll.scrollLeft = mem.left;
        this.pendingScrollRestore = this.vscroll.isConnected && this.vscroll.clientWidth > 0 ? null : { top: mem.top, left: mem.left };
      }
    }
    this.clampScroll();
    this.renderWindow();
    if (beforePos && beforePos.size) {
      const vh = this.getViewportSize().vh;
      const scrollTop = this.vscroll.scrollTop;
      const mapping = this.virtualizer.computeWindow(scrollTop, vh, performance.now()).mapping;
      let animated = 0, openedDown = false;
      const structuralChange = this.flatItems.length !== prevFlatLen;
      const fresh = [];
      for (const [idx, entry] of this.mounted) {
        if (animated >= 36) break;
        if (entry.item.kind !== "row" && entry.item.kind !== "group" && entry.item.kind !== "add") continue;
        const newY = Math.round(toVisualTop(this.virtualizer.tree.offsetOf(idx), scrollTop, mapping));
        const oldY = beforePos.get(entry.itemKey);
        if (oldY !== void 0) {
          const dy = oldY - newY;
          if (dy < -8) openedDown = true;
          if (Math.abs(dy) >= 2 && Math.abs(dy) <= vh * 1.15) {
            this.runRowAnimation(entry, [{ transform: "translate3d(0," + oldY + "px,0)" }, { transform: "translate3d(0," + newY + "px,0)" }], 225);
            animated++;
          }
        } else if (structuralChange && fresh.length < 24) {
          fresh.push({ entry, newY });
        }
      }
      fresh.forEach(({ entry, newY }, i) => {
        if (openedDown) {
          const stagger = Math.min(i, 5) * 15;
          this.runRowAnimation(entry, [
            { opacity: 0, transform: "translate3d(0," + (newY - 6) + "px,0)" },
            { opacity: 0, offset: 0.3, transform: "translate3d(0," + (newY - 4) + "px,0)" },
            { opacity: 1, transform: "translate3d(0," + newY + "px,0)" }
          ], 220 + stagger);
        } else {
          this.runRowAnimation(entry, [{ opacity: 0.45, transform: "translate3d(0," + (newY + 5) + "px,0)" }, { opacity: 1, transform: "translate3d(0," + newY + "px,0)" }], 175);
        }
      });
    }
  }
  getViewportSize() {
    const fullPage = !!(this.ctx.p.database || this.ctx.expanded);
    const footerH = summaryFooterHeight(this.footer);
    const height = this.vscroll.clientHeight || (fullPage ? Math.max(480, (window.innerHeight || 900) - 160) : Math.min(680, Math.max(320, this.virtualizer.tree.total + 36 + footerH)));
    const vh = Math.max(1, height - 36 - footerH);
    const vw = this.vscroll.clientWidth || this.ctx.root?.clientWidth || window.innerWidth || 1200;
    return { vh, vw };
  }
  flatPosition(rowId, drawnIndex) {
    const positions = this.rowIdToFlat.get(rowId);
    if (!Array.isArray(positions)) return positions;
    const current = drawnIndex ?? this.environment.selectionStore.selectionFor(this.ctx.b.id).active?.row;
    return positions.find((i) => {
      const item2 = this.flatItems[i];
      return item2.kind === "row" && item2.drawnIdx === current;
    }) ?? positions[0];
  }
  getPinnedIndices() {
    const pinnedRows = [], pinnedCols = [];
    const pin = (rowId, colId) => {
      if (rowId) {
        const rIdx = this.flatPosition(rowId);
        if (rIdx !== void 0) pinnedRows.push(rIdx);
      }
      if (colId) {
        const cIdx = this.ctx.cols.findIndex((c) => c.id === colId);
        if (cIdx >= 0) pinnedCols.push(cIdx);
      }
    };
    if (this.environment.editingCell && this.environment.editingCell.block === this.ctx.b.id) pin(this.environment.editingCell.rowId, this.environment.editingCell.colId);
    if (S.cell && S.cell.block === this.ctx.b.id) pin(S.cell.p, S.cell.c);
    const origin = activePopover()?.cellOrigin;
    if (origin && origin.block === this.ctx.b.id) pin(origin.row, origin.col);
    if (this.resizingColId) pin(null, this.resizingColId);
    if (this.columnMove) pinnedCols.push(this.columnMove.from);
    return { pinnedRows, pinnedCols };
  }
  renderHeader(visibleCols) {
    const ctx = this.ctx, { v, cols } = ctx, metrics = this.metrics;
    const effectiveView = filteredView(ctx);
    const colKey = visibleCols.mountedIndices.join(",") + "|" + metrics.frozenCount + "|" + metrics.gutterWidth + "|" + ctx.locked + "|" + ctx.configLocked + "|" + JSON.stringify(effectiveView.sorts);
    if (colKey === this.lastColKey) {
      for (const [x, el] of this.headCells) positionColumnElement(el, metrics, x);
      const tail2 = this.head.querySelector(".db-tail");
      if (tail2) tail2.style.left = metrics.totalWidth - metrics.tailWidth + "px";
      return;
    }
    this.lastColKey = colKey;
    this.head.replaceChildren();
    this.headCells.clear();
    if (!ctx.locked || v.rowNumbers) {
      const gutter = div("db-v-gutter frozen");
      gutter.style.width = metrics.gutterWidth + "px";
      if (!ctx.locked) {
        const picked = this.environment.selectionStore.selectedCount(ctx.b.id);
        const count = ctx.drawnIndex.size;
        const boxes = checkbox(picked === count && count > 0, (yes) => {
          this.environment.selectionStore.selectAllRows(ctx, yes);
        }, L("\u9009\u62E9\u6240\u6709\u884C", "Select all rows"));
        if (picked > 0 && picked < count) boxes.indeterminate = true;
        gutter.append(span("row-tools check-all", boxes));
      }
      if (v.rowNumbers) gutter.append(span("row-no", "#"));
      this.head.append(gutter);
    }
    for (const x of visibleCols.mountedIndices) {
      const c = cols[x];
      const el = h("div", { class: "head-cell db-vcell", "data-col": c.id, "data-col-idx": String(x), role: "columnheader" });
      const name = btn(typeIcon(c, 16), c.name, () => columnMenu(ctx, c, el), "head-name");
      name.setAttribute("aria-haspopup", "dialog");
      name.dataset.menuAction = "column:" + c.id;
      if (c.description) name.dataset.tip = c.description;
      if (x === metrics.frozenCount - 1) {
        name.append(icon("pin", 13));
        name.dataset.tip = [c.description, L("\u5DF2\u51BB\u7ED3 \xB7 \u70B9\u51FB\u8C03\u6574", "Frozen \xB7 Click to adjust")].filter(Boolean).join("\n");
      }
      const sort = (effectiveView.sorts || []).find((s) => s.col === c.id);
      if (sort) {
        el.setAttribute("aria-sort", sort.desc ? "descending" : "ascending");
        name.append(icon(sort.desc ? "sortDown" : "sortUp", 14));
      }
      el.append(name);
      if (!ctx.configLocked) {
        const validLayout = () => {
          const live = this.ctx, { p, b, db } = live;
          const doc = S.doc;
          const views = b.views || [];
          const activeView = views.find((view) => view.id === pref.views[b.id]) || views[0];
          if (this.destroyed || !this.vscroll.isConnected || live.v !== v || live.configLocked || p.locked || db.locked || db.trash || !doc || doc.pages[p.id] !== p || doc.dbs[db.id] !== db || doc.pages[db.page]?.locked || !p.blocks.includes(b) || v !== activeView) return false;
          if (S.team) {
            const check = { db, p, b, configLocked: false };
            S.team.configureDB(check);
            if (check.configLocked || !S.team.canEdit(p)) return false;
          }
          return true;
        };
        const size = div("col-resize");
        size.onpointerdown = (e) => {
          if (e.button !== 0 || this.resizingColId || this.columnMove || !validLayout()) return;
          const { p, b, v: liveView, db, cols: liveCols, configLocked } = this.ctx;
          const colIdx = liveCols.findIndex((colItem) => colItem.id === c.id);
          if (colIdx < 0 || configLocked) return;
          const start = this.metrics.widths[colIdx], saved = liveView.widths?.[c.id];
          let next = start;
          const valid = () => validLayout() && this.ctx.p === p && this.ctx.b === b && this.ctx.db === db && this.ctx.v === liveView && liveView.widths?.[c.id] === saved && this.ctx.cols.some((colItem) => colItem.id === c.id);
          const reset = () => {
            this.cancelWidth = null;
            this.resizingColId = null;
            this.previewWidths.delete(c.id);
          };
          const rollback = () => {
            reset();
            if (!this.destroyed && this.vscroll.isConnected) this.patchColumnWidth(c.id, start, false);
          };
          this.resizingColId = c.id;
          this.cancelWidth = dragResize(e, (dx) => {
            if (!valid()) return this.cancelWidth?.();
            next = clamp(Math.round(start + dx), 64, 1080);
            this.patchColumnWidth(c.id, next, true);
          }, () => {
            if (!valid() || next === start) return rollback();
            reset();
            change(db.title || title(p), () => {
              (liveView.widths ??= {})[c.id] = next;
            }, { type: "db", db: db.id, blockId: b.id, viewId: liveView.id, kind: "col-width", colId: c.id, width: next }, p);
            if (!this.destroyed && this.ctx.v.widths?.[c.id] !== next) this.patchColumnWidth(c.id, start, false);
          }, rollback);
        };
        size.ondblclick = (e) => {
          stop(e);
          const doc = S.doc;
          if (!doc || !validLayout()) return;
          const liveCtx = this.ctx;
          let canvas = null;
          try {
            canvas = document.createElement("canvas").getContext?.("2d") || null;
          } catch {
          }
          if (canvas) canvas.font = "14px " + (getComputedStyle(el).fontFamily || "sans-serif");
          const measure = (str) => {
            if (canvas) return canvas.measureText(str).width;
            let total = 0;
            for (const ch of str) total += ch.charCodeAt(0) > 255 ? 14 : 8.2;
            return total;
          };
          const max = Math.max(measure(c.name) + 25, ...liveCtx.rows.slice(0, 800).map((rowPage) => measure(display(doc, rowPage, c))));
          const nextW = clamp(Math.ceil(max + (c.type === "title" ? 66 : 34)), 82, 650);
          const colIdx = liveCtx.cols.findIndex((colItem) => colItem.id === c.id);
          if (colIdx >= 0 && nextW === this.metrics.widths[colIdx] && liveCtx.v.widths?.[c.id] === nextW) return;
          change(liveCtx.db.title || title(liveCtx.p), () => {
            (liveCtx.v.widths ??= {})[c.id] = nextW;
          }, { type: "db", db: liveCtx.db.id, blockId: liveCtx.b.id, viewId: liveCtx.v.id, kind: "col-width", colId: c.id, width: nextW }, liveCtx.p);
        };
        const active = () => !this.resizingColId && validLayout() && !this.environment.selectionStore.isCoveredCell(this.vscroll);
        const reorder = (id, target, after) => {
          if (!active() || id === target) return;
          const cur = this.ctx;
          const order = columnOrderForMove(cur.db.columns, v.columnOrder, id, target, after);
          if (!order) return;
          const pinned = requestedFrozenCount(cur);
          viewChange(cur, () => {
            if (pinned && v.freeze && cur.cols[pinned - 1]?.id === v.freeze) {
              const visible = new Set(cur.cols.map((c2) => c2.id));
              v.freeze = order.filter((key) => visible.has(key))[pinned - 1];
            }
            v.columnOrder = order;
          });
          const next = this.environment.controllers.get(cur.b.id);
          if (next && !next.destroyed && next.ctx.v === v && next.ctx.p === cur.p) {
            const index = next.ctx.cols.findIndex((colItem) => colItem.id === id);
            const sc = next.vscroll;
            const left = cellScrollLeft(next.metrics, index, sc.scrollLeft, sc.clientWidth);
            if (sc.scrollLeft !== left) {
              sc.scrollLeft = left;
              next.renderWindow();
            }
          }
        };
        name.draggable = true;
        name.setAttribute("aria-description", L("\u5355\u51FB\u8BBE\u7F6E\u5C5E\u6027\uFF0C\u62D6\u52A8\u8C03\u6574\u5217\u987A\u5E8F", "Click for property options or drag to reorder"));
        name.onpointerdown = (e) => {
          if (this.columnMove || !active()) return;
          this.columnMove = beginColumnDrag(e, name, this, x, {
            valid: active,
            release: () => {
              this.columnMove = null;
            },
            mounted: () => this.environment.controllers.get(ctx.b.id)?.grid,
            commit: (to) => reorder(c.id, cols[to].id, to > x)
          }) || null;
        };
        name.ondragstart = (e) => {
          if (!active() || this.columnMove) return stop(e);
          e.stopPropagation();
          S.drag = { type: "dbcol", block: ctx.b.id, col: c, view: v.id, owner: this, source: name };
          if (e.dataTransfer) {
            e.dataTransfer.setData("text/plain", c.name);
            e.dataTransfer.effectAllowed = "move";
          }
        };
        name.ondragend = () => {
          if (S.drag?.source === name) S.drag = null;
          this.headCells.forEach((cellEl) => cellEl.classList.remove("before", "after"));
        };
        const accepts = (d) => d?.type === "dbcol" && d.owner === this && Boolean(d.source?.isConnected) && d.block === ctx.b.id && d.view === v.id && d.col != null && d.col.id !== c.id && active();
        el.ondragover = (e) => {
          if (!accepts(S.drag)) return;
          stop(e);
          el.classList.remove("before", "after");
          const rect = pos(el);
          el.classList.add(e.clientX > rect.left + rect.width / 2 ? "after" : "before");
        };
        el.ondragleave = (e) => {
          if (!isContainedNode(el, e.relatedTarget)) el.classList.remove("before", "after");
        };
        el.ondrop = (e) => {
          const d = S.drag, after = el.classList.contains("after");
          this.headCells.forEach((cellEl) => cellEl.classList.remove("before", "after"));
          if (!accepts(d)) return;
          stop(e);
          S.drag = null;
          reorder(d.col.id, c.id, after);
        };
        el.append(size);
      }
      positionColumnElement(el, metrics, x);
      this.headCells.set(x, el);
      this.head.append(el);
    }
    const tail = div(
      "db-tail db-vcell",
      !ctx.configLocked ? ib("plus", L("\u6DFB\u52A0\u5C5E\u6027", "Add property"), (_e, t) => chooseColumnType(ctx, t), "", 17) : null,
      ib("more", L("\u66F4\u591A\u5C5E\u6027\u8BBE\u7F6E", "More options"), (_e, t) => ctx.configLocked ? settings(ctx, t) : S.properties?.(ctx, t), "", 17)
    );
    tail.style.left = metrics.totalWidth - metrics.tailWidth + "px";
    tail.style.width = metrics.tailWidth + "px";
    this.head.append(tail);
  }
  mountRowItem(flatIdx, item2, visibleCols) {
    const ctx = this.ctx, { v, db } = ctx, metrics = this.metrics;
    if (item2.kind === "group" || item2.kind === "subgroup" || item2.kind === "guide" || item2.kind === "add") {
      return this.environment.rowsController.mountStructuralItem(ctx, item2, metrics, (entry) => this.syncRowColumns(entry, visibleCols));
    }
    if (item2.kind === "summary") {
      return this.summary.createGroupSummary(item2, ctx, requireDoc(), metrics, visibleCols);
    }
    const doc = requireDoc();
    const { p, rowNo, drawnIdx, tree } = item2;
    const color = (v.colors || []).find((rule) => matches(doc, p, column(db, rule.col), rule));
    const isRowSelected = this.environment.selectionStore.hasSelectedRow(ctx.b.id, p.id);
    const pooled = this.rowPool.pop() ?? null;
    if (pooled) {
      const el2 = pooled.el;
      el2.className = "db-row db-vitem db-vrow" + (isRowSelected ? " selected-row" : "") + (color ? " tinted color-" + color.color : "");
      el2.dataset.row = p.id;
      el2.dataset.drawnIdx = String(item2.drawnIdx);
      el2.dataset.flatIdx = String(flatIdx);
      if (tree) el2.setAttribute("aria-level", String(tree.depth + 1));
      else el2.removeAttribute("aria-level");
      if (pooled.rowNoEl) pooled.rowNoEl.textContent = String(rowNo + 1);
      if (pooled.checkEl) pooled.checkEl.checked = isRowSelected;
      pooled.itemKey = item2.key;
      pooled.item = item2;
      const wanted = new Set(visibleCols.mountedIndices);
      for (const [x, node] of pooled.colMap) {
        if (!wanted.has(x)) {
          node.remove();
          pooled.colMap.delete(x);
        } else fillCellNode(this.environment, node, ctx, p, ctx.cols[x], x, tree, metrics, drawnIdx);
      }
      for (const x of visibleCols.mountedIndices) {
        if (!pooled.colMap.has(x)) {
          const cellEl = makeCellNode(this.environment, ctx, p, ctx.cols[x], x, tree, metrics, drawnIdx);
          pooled.colMap.set(x, cellEl);
          el2.append(cellEl);
        }
      }
      if (pooled.tailEl) {
        pooled.tailEl.style.left = metrics.totalWidth - metrics.tailWidth + "px";
        pooled.tailEl.style.width = metrics.tailWidth + "px";
      }
      return pooled;
    }
    const el = h("div", {
      class: "db-row db-vitem db-vrow" + (isRowSelected ? " selected-row" : "") + (color ? " tinted color-" + color.color : ""),
      role: "row",
      "data-row": p.id,
      "data-flat-idx": String(flatIdx),
      "data-drawn-idx": String(item2.drawnIdx),
      "aria-level": tree ? tree.depth + 1 : null
    });
    let checkEl = null, rowNoEl = null;
    if (metrics.gutterWidth || !ctx.locked) {
      const gutter = div("db-v-gutter frozen");
      gutter.style.width = metrics.gutterWidth + "px";
      if (!ctx.locked) {
        const liveItem = () => {
          const candidate = this.flatItems[Number(el.dataset.flatIdx)];
          return candidate?.kind === "row" ? candidate : void 0;
        };
        const tools = this.environment.rowsController.rowTools(ctx, p, el, () => liveItem()?.groupKey, () => liveItem()?.subKey);
        checkEl = tools.querySelector(".row-selector input");
        gutter.append(tools);
      }
      if (v.rowNumbers) {
        rowNoEl = span("row-no", String(rowNo + 1));
        gutter.append(rowNoEl);
      }
      el.append(gutter);
    }
    const colMap = /* @__PURE__ */ new Map();
    for (const x of visibleCols.mountedIndices) {
      const c = ctx.cols[x];
      const cellEl = makeCellNode(this.environment, ctx, p, c, x, tree, metrics, drawnIdx);
      colMap.set(x, cellEl);
      el.append(cellEl);
    }
    const tailEl = div("db-tail db-vcell");
    tailEl.style.left = metrics.totalWidth - metrics.tailWidth + "px";
    tailEl.style.width = metrics.tailWidth + "px";
    el.append(tailEl);
    return { el, itemKey: item2.key, item: item2, colMap, checkEl, rowNoEl, tailEl };
  }
  syncRowColumns(entry, visibleCols) {
    const ctx = this.ctx, metrics = this.metrics;
    const { el, item: item2, colMap } = entry;
    if (!colMap) return;
    if (item2.kind === "summary") {
      this.summary.syncCells(el, colMap, item2, ctx, requireDoc(), metrics, visibleCols);
      return;
    }
    const wanted = new Set(visibleCols.mountedIndices);
    for (const [x, node] of colMap) {
      if (!wanted.has(x)) {
        this.unobserveCell(entry, node);
        node.remove();
        colMap.delete(x);
      } else {
        positionColumnElement(node, metrics, x);
      }
    }
    for (const x of visibleCols.mountedIndices) {
      if (!colMap.has(x)) {
        if (item2.kind === "guide") {
          const mark = span("db-vcell");
          positionColumnElement(mark, metrics, x);
          colMap.set(x, mark);
          el.append(mark);
          continue;
        }
        if (!isMountedRowEntry(entry)) continue;
        const cellEl = makeCellNode(this.environment, ctx, entry.item.p, ctx.cols[x], x, entry.item.tree, metrics, entry.item.drawnIdx);
        colMap.set(x, cellEl);
        el.append(cellEl);
        this.observeCell(entry, cellEl);
        if (cellEl.classList.contains("wrap")) entry.measureDirty = true;
      }
    }
    const tail = el.querySelector(".db-tail");
    if (tail) tail.style.left = metrics.totalWidth - metrics.tailWidth + "px";
  }
  renderWindow() {
    const doc = S.doc;
    if (this.destroyed || !doc) return;
    if (this.vscroll.isConnected && this.vscroll.clientWidth > 0) this.clampScroll();
    const { vh, vw } = this.getViewportSize();
    const scrollTop = this.vscroll.scrollTop;
    const scrollLeft = this.vscroll.scrollLeft;
    const { pinnedRows, pinnedCols } = this.getPinnedIndices();
    const win = this.virtualizer.computeWindow(scrollTop, vh, performance.now(), pinnedRows);
    const visCols = computeVisibleColumns(this.metrics, scrollLeft, vw, 2, pinnedCols);
    this.lastAnchorIndex = win.anchorIndex;
    this.body.classList.toggle("db-compressed", win.mapping.compressed);
    this.body.style.height = Math.max(0, win.mapping.virtualHeight) + "px";
    this.renderHeader(visCols);
    this.summary.syncFooter(this.footer, this.ctx, doc, this.metrics, visCols);
    const wanted = new Set(win.mountedIndices);
    for (const [idx, entry] of this.mounted) {
      if (!wanted.has(idx)) {
        this.unobserveRow(entry);
        this.cancelRowAnimation(entry);
        entry.el.remove();
        this.mounted.delete(idx);
        if (isMountedRowEntry(entry) && this.rowPool.length < 48) {
          this.rowPool.push(entry);
        }
      }
    }
    const wrapAny = this.wrapColumns.length > 0;
    const frag = document.createDocumentFragment();
    const toMeasure = [];
    for (const idx of win.mountedIndices) {
      const item2 = this.flatItems[idx];
      if (!item2) continue;
      let entry = this.mounted.get(idx);
      if (!entry) {
        entry = this.mountRowItem(idx, item2, visCols);
        this.mounted.set(idx, entry);
        frag.append(entry.el);
        if (wrapAny && isMountedRowEntry(entry)) {
          for (const node of entry.colMap.values()) this.observeCell(entry, node);
          entry.measureDirty = true;
        }
      } else {
        this.syncRowColumns(entry, visCols);
      }
      if (wrapAny && isMountedRowEntry(entry) && (entry.measureDirty || entry.heightSignature !== this.heightSignature)) toMeasure.push([idx, entry]);
      const logicalY = this.virtualizer.tree.offsetOf(idx);
      const visualY = toVisualTop(logicalY, scrollTop, win.mapping);
      entry.el.style.transform = "translate3d(0," + Math.round(visualY) + "px,0)";
      entry.el.style.height = this.virtualizer.tree.get(idx) + "px";
    }
    if (frag.childNodes.length) this.body.append(frag);
    this.columnMove?.mount();
    if (toMeasure.length || this.pendingMeasurements.size) this.measureWrappedRows(toMeasure);
  }
  measureWrappedRows(pairs) {
    for (const [idx, entry] of pairs) {
      if (isMountedRowEntry(entry) && this.wrapColumns.length) this.pendingMeasurements.set(idx, entry);
    }
    if (this.destroyed || this.measureFrame || !this.pendingMeasurements.size) return;
    this.measureFrame = requestAnimationFrame(() => {
      this.measureFrame = 0;
      this.flushWrappedRows();
    });
  }
  flushWrappedRows() {
    if (this.destroyed || !S.doc || !this.vscroll.isConnected || !this.vscroll.clientWidth || !this.vscroll.clientHeight) return;
    const pairs = [];
    for (const [idx, entry] of this.pendingMeasurements) {
      if (this.mounted.get(idx) !== entry) {
        this.pendingMeasurements.delete(idx);
        continue;
      }
      if (!entry.el.isConnected) continue;
      const box = entry.el.getClientRects()[0];
      if (box && box.width > 0 && box.height > 0) {
        pairs.push([idx, entry]);
        this.pendingMeasurements.delete(idx);
      }
    }
    if (!pairs.length) return;
    let totalAdjust = 0, changed = false;
    for (const [, entry] of pairs) entry.el.classList.add("db-measuring");
    try {
      for (const [idx, entry] of pairs) {
        const record = this.wrappedHeightRecord(entry.item);
        const border = parseFloat(getComputedStyle(entry.el).borderBottomWidth) || 0;
        for (const [x, node] of entry.colMap) {
          if (!node.classList.contains("wrap")) continue;
          const box = node.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) continue;
          const cached = record.cells.get(this.ctx.cols[x].id);
          if (cached) cached.height = Math.ceil(box.height + border);
        }
        let height = this.baseHeight;
        for (const cached of record.cells.values()) height = Math.max(height, cached.height);
        record.height = height;
        entry.measureDirty = false;
        entry.heightSignature = this.heightSignature;
        const { delta, scrollAdjust } = this.virtualizer.updateHeight(idx, height, this.lastAnchorIndex);
        if (delta !== 0) {
          changed = true;
          totalAdjust += scrollAdjust;
        }
      }
    } finally {
      for (const [, entry] of pairs) entry.el.classList.remove("db-measuring");
    }
    if (changed) {
      if (totalAdjust !== 0) this.vscroll.scrollTop += totalAdjust;
      this.renderWindow();
    }
  }
  observeCell(entry, node) {
    if (!this.resizeObs || !node.classList.contains("wrap")) return;
    const targets = [...node.children].filter((child) => !child.matches(".open-row,.fill-handle"));
    if (!entry.observedCells) entry.observedCells = /* @__PURE__ */ new Map();
    entry.observedCells.set(node, targets);
    for (const target of targets) {
      this.observedContents.set(target, { entry, width: -1, height: -1 });
      this.resizeObs.observe(target);
    }
  }
  unobserveCell(entry, node) {
    const targets = entry.observedCells?.get(node);
    if (!targets) return;
    for (const target of targets) {
      this.resizeObs?.unobserve(target);
      this.observedContents.delete(target);
    }
    entry.observedCells?.delete(node);
  }
  unobserveRow(entry) {
    if (entry.observedCells) for (const node of entry.observedCells.keys()) this.unobserveCell(entry, node);
    const idx = Number(entry.el.dataset.flatIdx);
    if (this.pendingMeasurements.get(idx) === entry) this.pendingMeasurements.delete(idx);
  }
  onResize(entries) {
    if (this.destroyed) return;
    const pairs = [];
    for (const rec of entries) {
      const observed = this.observedContents.get(rec.target);
      if (!observed) continue;
      const { width: w, height: hVal } = rec.contentRect;
      if (observed.width === w && observed.height === hVal) continue;
      observed.width = w;
      observed.height = hVal;
      const entry = observed.entry, idx = Number(entry.el.dataset.flatIdx);
      if (this.mounted.get(idx) === entry) pairs.push([idx, entry]);
    }
    this.measureWrappedRows(pairs);
  }
  scrollToCell(rowId, colId, rowStart = false, drawnIndex) {
    const flatIdx = this.flatPosition(rowId, drawnIndex);
    if (flatIdx === void 0) return;
    const { vh, vw } = this.getViewportSize();
    const mapping = this.virtualizer.computeWindow(this.vscroll.scrollTop, vh, performance.now()).mapping;
    const rowTop = this.virtualizer.tree.offsetOf(flatIdx);
    const rowH = this.virtualizer.tree.get(flatIdx);
    const logicalCur = mapping.compressed ? this.vscroll.scrollTop * mapping.scale : this.vscroll.scrollTop;
    if (rowTop < logicalCur) {
      this.vscroll.scrollTop = toScrollTopForLogical(rowTop, vh, mapping);
    } else if (rowTop + rowH > logicalCur + vh) {
      this.vscroll.scrollTop = toScrollTopForLogical(rowTop + rowH - vh + 8, vh, mapping);
    }
    const cIdx = this.ctx.cols.findIndex((c) => c.id === colId);
    this.vscroll.scrollLeft = cellScrollLeft(this.metrics, cIdx, this.vscroll.scrollLeft, vw, rowStart);
    this.renderWindow();
  }
  /**
   * Fine-grained column width update: zero row rebuilds.
   * During active pointer drag (`preview=true`), updates ephemeral preview widths
   * without mutating S.doc / S.base so undo diffs and server sync stay intact.
   */
  patchColumnWidth(colId, nextWidth, preview = false) {
    const ctx = this.ctx;
    const x = ctx.cols.findIndex((c) => c.id === colId);
    if (x < 0) return;
    if (preview) this.previewWidths.set(colId, nextWidth);
    else this.previewWidths.delete(colId);
    this.computeMetrics();
    this.head.style.width = this.metrics.totalWidth + "px";
    this.body.style.width = this.metrics.totalWidth + "px";
    for (const [ci, el] of this.headCells) positionColumnElement(el, this.metrics, ci);
    this.summary.repositionFooter(this.footer, this.metrics);
    const headTail = this.head.querySelector(".db-tail");
    if (headTail) headTail.style.left = this.metrics.totalWidth - this.metrics.tailWidth + "px";
    for (const entry of this.mounted.values()) {
      if (!entry.colMap) continue;
      for (const [ci, node] of entry.colMap) positionColumnElement(node, this.metrics, ci);
      const tail = entry.el.querySelector(".db-tail");
      if (tail) tail.style.left = this.metrics.totalWidth - this.metrics.tailWidth + "px";
    }
    this.clampScroll();
    this.renderWindow();
    repositionTablePopover(this.environment, ctx);
  }
  /**
   * Fine-grained cell patch: updates only affected cells + dependent formulas + summary cells.
   * Returns true if handled in-place without rebuilding rows.
   */
  patchCells(rows, colId) {
    const doc = S.doc;
    if (!doc) return false;
    const ctx = this.ctx;
    if (columnAffectsView(ctx, colId)) return false;
    const depCols = /* @__PURE__ */ new Set([colId, ...getFormulaGraph(ctx.db).getAffectedColumns(colId)]);
    const changedColIndices = /* @__PURE__ */ new Set();
    ctx.cols.forEach((c, idx) => {
      if (depCols.has(c.id)) changedColIndices.add(idx);
    });
    const wrapAffected = this.wrapColumns.some(({ c }) => depCols.has(c.id));
    const toMeasure = [];
    let totalAdjust = 0, heightsChanged = false;
    const patchRow = (p, flatIdx) => {
      const item2 = this.flatItems[flatIdx];
      if (!item2 || item2.kind !== "row") return;
      item2.p = p;
      ctx.drawn[item2.drawnIdx] = p;
      const entry = this.mounted.get(flatIdx);
      const rowEntry = entry && isMountedRowEntry(entry) ? entry : void 0;
      if (wrapAffected) {
        const cached = this.heightCache.get(item2.key);
        for (const id of depCols) cached?.cells.delete(id);
        if (rowEntry) {
          rowEntry.measureDirty = true;
          toMeasure.push([flatIdx, rowEntry]);
        } else {
          const { delta, scrollAdjust } = this.virtualizer.updateHeight(flatIdx, this.wrappedHeightRecord(item2).height, this.lastAnchorIndex);
          if (delta !== 0) {
            heightsChanged = true;
            totalAdjust += scrollAdjust;
          }
        }
      }
      if (!rowEntry) return;
      for (const x of changedColIndices) {
        const node = rowEntry.colMap.get(x);
        if (node) {
          this.unobserveCell(rowEntry, node);
          fillCellNode(this.environment, node, ctx, p, ctx.cols[x], x, rowEntry.item.tree, this.metrics, rowEntry.item.drawnIdx);
          this.observeCell(rowEntry, node);
        }
      }
    };
    for (const p of rows) {
      const positions = this.rowIdToFlat.get(p.id);
      if (typeof positions === "number") patchRow(p, positions);
      else if (positions) for (const index of positions) patchRow(p, index);
    }
    const summaries = this.footer ? [this.footer] : this.mounted.values();
    this.summary.patchSummaryEntries(summaries, changedColIndices, ctx, doc, this.metrics);
    if (totalAdjust !== 0) this.vscroll.scrollTop += totalAdjust;
    if (heightsChanged) this.renderWindow();
    if (toMeasure.length) this.measureWrappedRows(toMeasure);
    return true;
  }
}
export {VirtualTableController, cellScrollLeft, frozenColumns}
