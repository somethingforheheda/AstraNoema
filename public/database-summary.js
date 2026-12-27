// Auto-generated from web/database-summary.ts by ops/web-build.ts. Do not edit directly.
import {calculate, calculateColumn, cell, getCachedColumnAggregate, setCachedColumnAggregate} from './model.js'
import {btn, div, span} from './ui.js'
import {aggLabel, calcMenu, formatNumber} from './properties.js'
const SUMMARY_FOOTER_HEIGHT = 40;
const SUMMARY_GROUP_HEIGHT = 34;
const SUMMARY_DEFER_THRESHOLD = 4e3;
const SUMMARY_CHUNK_SIZE = 400;
const SUMMARY_FRAME_BUDGET_MS = 3.5;
const NUMERIC_FORMAT_MODES = /* @__PURE__ */ new Set(["sum", "avg", "median", "min", "max", "range"]);
function getColumnCalcMode(view, colId) {
  const mode = view?.calc?.[colId];
  if (!mode || mode === "none") return null;
  return mode;
}
function hasActiveSummary(cols, view) {
  for (let i = 0; i < cols.length; i++) {
    if (getColumnCalcMode(view, cols[i].id) !== null) return true;
  }
  return false;
}
function summaryFooterHeight(footer) {
  return footer?.hasCalc ? SUMMARY_FOOTER_HEIGHT : 0;
}
function formatSummaryValue(value, mode, col) {
  if (typeof value === "number") {
    return formatNumber(value, NUMERIC_FORMAT_MODES.has(mode) ? col : void 0);
  }
  return String(value ?? "");
}
function computeMountedSummaryColumns(visibleCols, metrics, cols, view) {
  const mounted = [];
  for (let i = 0; i < visibleCols.mountedIndices.length; i++) {
    const x = visibleCols.mountedIndices[i];
    const col = cols[x];
    if (!col) continue;
    if (x < metrics.frozenCount || getColumnCalcMode(view, col.id) !== null) {
      mounted.push(x);
    }
  }
  return mounted;
}
function createFrozenSpacer(col, colIndex) {
  const spacer = div("db-vcell db-vsummary-spacer");
  spacer.setAttribute("aria-hidden", "true");
  spacer.dataset.col = col.id;
  spacer.dataset.colIdx = String(colIndex);
  spacer.dataset.calcMode = "";
  return spacer;
}
function appendGutter(rowEl, gutterWidth) {
  if (!gutterWidth) return;
  const gutter = div("db-v-gutter frozen");
  gutter.style.width = gutterWidth + "px";
  rowEl.append(gutter);
}
class TableSummaryManager {
  token = 0;
  frames = /* @__PURE__ */ new Set();
  destroyed = false;
  positionColumn;
  constructor(positionColumn) {
    this.positionColumn = positionColumn;
  }
  cancelPending() {
    this.token++;
    for (const fid of this.frames) cancelAnimationFrame(fid);
    this.frames.clear();
  }
  destroy() {
    this.destroyed = true;
    this.cancelPending();
  }
  createFooter(item, metrics) {
    const el = div("db-vsummary db-vfooter has-calc");
    el.setAttribute("role", "row");
    appendGutter(el, metrics.gutterWidth);
    return { el, item, colMap: /* @__PURE__ */ new Map(), hasCalc: true };
  }
  createGroupSummary(item, ctx, doc, metrics, visibleCols) {
    const el = div("db-vitem db-vsummary");
    el.setAttribute("role", "row");
    const colMap = /* @__PURE__ */ new Map();
    appendGutter(el, metrics.gutterWidth);
    this.syncCells(el, colMap, item, ctx, doc, metrics, visibleCols);
    return { el, itemKey: item.key, item, colMap };
  }
  syncFooter(footer, ctx, doc, metrics, visibleCols) {
    if (!footer) return;
    footer.el.style.width = metrics.totalWidth + "px";
    this.syncCells(footer.el, footer.colMap, footer.item, ctx, doc, metrics, visibleCols);
  }
  repositionFooter(footer, metrics) {
    if (!footer) return;
    footer.el.style.width = metrics.totalWidth + "px";
    for (const [ci, node] of footer.colMap) {
      this.positionColumn(node, metrics, ci);
    }
  }
  syncCells(el, colMap, item, ctx, doc, metrics, visibleCols) {
    const visible = computeMountedSummaryColumns(visibleCols, metrics, ctx.cols, ctx.v);
    const wanted = new Set(visible);
    for (const [x, node] of colMap) {
      if (!wanted.has(x)) {
        node.remove();
        colMap.delete(x);
        continue;
      }
      const col = ctx.cols[x];
      const expectedMode = col ? getColumnCalcMode(ctx.v, col.id) ?? "" : "";
      if (!col || node.dataset.col !== col.id || (node.dataset.calcMode ?? "") !== expectedMode) {
        const replacement = expectedMode ? this.buildCell(doc, ctx, col, x, item.rows, expectedMode) : createFrozenSpacer(col, x);
        this.positionColumn(replacement, metrics, x);
        node.replaceWith(replacement);
        colMap.set(x, replacement);
      } else {
        this.positionColumn(node, metrics, x);
      }
    }
    for (let i = 0; i < visible.length; i++) {
      const x = visible[i];
      if (colMap.has(x)) continue;
      const col = ctx.cols[x];
      if (!col) continue;
      const mode = getColumnCalcMode(ctx.v, col.id);
      const node = mode ? this.buildCell(doc, ctx, col, x, item.rows, mode) : createFrozenSpacer(col, x);
      this.positionColumn(node, metrics, x);
      colMap.set(x, node);
      el.append(node);
    }
  }
  buildCell(doc, ctx, col, colIndex, rows, mode) {
    const lbl = aggLabel(mode);
    let val = null;
    let deferred = false;
    if (rows.length > SUMMARY_DEFER_THRESHOLD) {
      const cached = getCachedColumnAggregate(ctx.db, rows, col, mode);
      if (cached.hit) val = cached.value;
      else deferred = true;
    } else {
      val = calculateColumn(doc, ctx.db, rows, col, mode);
    }
    const valEl = span("agg-value", deferred ? "\u2026" : formatSummaryValue(val, mode, col));
    const el = btn(
      null,
      [span("agg-label", lbl), valEl],
      (_e, target) => calcMenu(ctx, col, target),
      "calc-cell db-vcell"
    );
    el.dataset.col = col.id;
    el.dataset.colIdx = String(colIndex);
    el.dataset.calcMode = mode;
    el.disabled = ctx.configLocked;
    el.setAttribute("aria-label", col.name + " \xB7 " + lbl + " " + (valEl.textContent ?? ""));
    valEl.setAttribute("aria-live", "polite");
    if (deferred) this.scheduleCalc(doc, ctx.db, valEl, col, mode, rows);
    return el;
  }
  patchSummaryEntries(entries, changedColIndices, ctx, doc, metrics) {
    for (const entry of entries) {
      if (entry.item.kind !== "summary" || !entry.colMap || !entry.item.rows) continue;
      for (const x of changedColIndices) {
        const col = ctx.cols[x];
        if (!col) continue;
        const mode = getColumnCalcMode(ctx.v, col.id);
        if (!mode) continue;
        const oldNode = entry.colMap.get(x);
        if (!oldNode) continue;
        const fresh = this.buildCell(doc, ctx, col, x, entry.item.rows, mode);
        this.positionColumn(fresh, metrics, x);
        oldNode.replaceWith(fresh);
        entry.colMap.set(x, fresh);
      }
    }
  }
  scheduleCalc(doc, db, valEl, col, mode, rows) {
    const token = this.token;
    const vals = new Array(rows.length);
    let cursor = 0;
    const step = () => {
      if (this.destroyed || this.token !== token || !valEl.isConnected) return;
      const t0 = performance.now();
      while (cursor < rows.length && performance.now() - t0 < SUMMARY_FRAME_BUDGET_MS) {
        const end = Math.min(rows.length, cursor + SUMMARY_CHUNK_SIZE);
        for (; cursor < end; cursor++) vals[cursor] = cell(doc, rows[cursor], col);
      }
      if (cursor < rows.length) {
        const fid2 = requestAnimationFrame(() => {
          this.frames.delete(fid2);
          step();
        });
        this.frames.add(fid2);
        return;
      }
      const res = calculate(vals, mode);
      setCachedColumnAggregate(db, rows, col, mode, res);
      if (!this.destroyed && this.token === token && valEl.isConnected) {
        const formatted = formatSummaryValue(res, mode, col);
        valEl.textContent = formatted;
        valEl.parentElement?.setAttribute("aria-label", col.name + " \xB7 " + aggLabel(mode) + " " + formatted);
      }
    };
    const fid = requestAnimationFrame(() => {
      this.frames.delete(fid);
      step();
    });
    this.frames.add(fid);
  }
}
export {SUMMARY_CHUNK_SIZE, SUMMARY_DEFER_THRESHOLD, SUMMARY_FOOTER_HEIGHT, SUMMARY_FRAME_BUDGET_MS, SUMMARY_GROUP_HEIGHT, TableSummaryManager, computeMountedSummaryColumns, formatSummaryValue, getColumnCalcMode, hasActiveSummary, summaryFooterHeight}
