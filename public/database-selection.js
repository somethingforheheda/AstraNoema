// Auto-generated from web/database-selection.ts by ops/web-build.ts. Do not edit directly.
import {SelectionModel} from './db-interact.js'
const EMPTY_BOUNDS = [-1, -1, -1, -1];
function targetToElement(target) {
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof Node !== "undefined" && target instanceof Node) return target.parentElement;
  return null;
}
function sameIdOrder(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id) return false;
  }
  return true;
}
function reconcileRange(sel, active, previous, rows, cols, rowIndex) {
  if (!active) {
    sel.clear();
    return null;
  }
  const position = sel.active?.row;
  const row = position != null && rows[position]?.id === active.p ? position : rowIndex.get(active.p);
  const col = cols.findIndex((c) => c.id === active.c);
  if (row === void 0 || col < 0) {
    sel.clear();
    return null;
  }
  if (!previous || !sel.isActive(row, col) || !sameIdOrder(previous.rows, rows) || !sameIdOrder(previous.cols, cols)) {
    sel.selectSingle(row, col);
    return { block: active.block, p: active.p, c: active.c };
  }
  return active;
}
function getDrawnRowIndex(drawn, drawnIndex, rowId) {
  if (!rowId) return -1;
  if (drawnIndex) {
    const idx = drawnIndex.get(rowId);
    if (idx !== void 0) return idx;
  }
  if (!drawn) return -1;
  for (let i = 0; i < drawn.length; i++) {
    if (drawn[i].id === rowId) return i;
  }
  return -1;
}
function isMultiCellSelection(sel) {
  if (!sel || !sel.ranges.length) return false;
  if (sel.ranges.length > 1) return true;
  const first = sel.ranges[0];
  return first.top !== first.bottom || first.left !== first.right;
}
function computeSelectionBounds(sel, active, blockId, cols, getRowIndex) {
  const rect = sel?.primaryRange();
  if (rect) return [rect.left, rect.right, rect.top, rect.bottom];
  if (!active || active.block !== blockId) return EMPTY_BOUNDS;
  const anchor = active.anchor ?? active;
  const x = cols.findIndex((col) => col.id === active.c);
  const xx = cols.findIndex((col) => col.id === anchor.c);
  const y = getRowIndex(active.p);
  const yy = getRowIndex(anchor.p);
  return [Math.min(x, xx), Math.max(x, xx), Math.min(y, yy), Math.max(y, yy)];
}
function isCellFillHandleTarget(sel, locked, rowIdx, colIdx) {
  if (locked || !sel) return false;
  const rect = sel.primaryRange();
  if (!rect) return false;
  return rowIdx === rect.bottom && colIdx === rect.right;
}
function computeShiftRowRange(rows, anchor, target, start, end) {
  if (anchor === void 0) return [target];
  const a = start != null && rows[start] === anchor ? start : rows.indexOf(anchor);
  const b = end != null && rows[end] === target ? end : rows.indexOf(target);
  if (a < 0 || b < 0) return [target];
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1);
}
function computeRowSelectionSync(selectedIds, rows) {
  const picked = [];
  const available = [];
  if (selectedIds.size > 0) {
    for (let i = 0; i < rows.length; i++) {
      const rec = rows[i];
      if (!selectedIds.has(rec.id)) continue;
      picked.push(rec);
      if (!rec.locked) available.push(rec);
    }
  }
  const allChecked = picked.length === rows.length && rows.length > 0;
  const indeterminate = picked.length > 0 && picked.length < rows.length;
  return { picked, available, allChecked, indeterminate };
}
function filterTopLevelSelectedRows(rows, getAncestorIds) {
  const pickedIds = /* @__PURE__ */ new Set();
  for (let i = 0; i < rows.length; i++) pickedIds.add(rows[i].id);
  const topLevel = [];
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const ancIds = getAncestorIds(rec.parent);
    let nested = false;
    for (let j = 0; j < ancIds.length; j++) {
      if (pickedIds.has(ancIds[j])) {
        nested = true;
        break;
      }
    }
    if (!nested) topLevel.push(rec);
  }
  return topLevel;
}
function computeFillDragTarget(source, rowIdx, colIdx) {
  const dy = rowIdx < source.top ? source.top - rowIdx : rowIdx > source.bottom ? rowIdx - source.bottom : 0;
  const dx = colIdx < source.left ? source.left - colIdx : colIdx > source.right ? colIdx - source.right : 0;
  if (dy >= dx && dy > 0) {
    return {
      axis: "vertical",
      target: {
        top: Math.min(source.top, rowIdx),
        bottom: Math.max(source.bottom, rowIdx),
        left: source.left,
        right: source.right
      }
    };
  }
  if (dx > 0) {
    return {
      axis: "horizontal",
      target: {
        top: source.top,
        bottom: source.bottom,
        left: Math.min(source.left, colIdx),
        right: Math.max(source.right, colIdx)
      }
    };
  }
  return {
    axis: null,
    target: { top: source.top, bottom: source.bottom, left: source.left, right: source.right }
  };
}
function isCellInFillPreview(source, target, rowIdx, colIdx) {
  const inTarget = rowIdx >= target.top && rowIdx <= target.bottom && colIdx >= target.left && colIdx <= target.right;
  if (!inTarget) return false;
  const inSource = rowIdx >= source.top && rowIdx <= source.bottom && colIdx >= source.left && colIdx <= source.right;
  return !inSource;
}
function isActiveTablePane(peekId, target) {
  const el = targetToElement(target);
  return Boolean(peekId) === Boolean(el?.closest("#peek"));
}
function isCellCoveredByOverlay(target, state) {
  if (!isActiveTablePane(state.peekId, target)) return true;
  if (!state.peekId && state.peekLeaving) return true;
  if (state.hasPop) return true;
  const el = targetToElement(target);
  if (state.isModal && !el?.closest("#dialog .modal")) return true;
  if (state.hasPickLayer) return true;
  return false;
}
function findMountedCellElement(blockId, rowId, colId, rootDoc = document, drawnIdx) {
  const dbEl = rootDoc.querySelector('.database[data-block="' + blockId + '"]');
  if (!dbEl) return null;
  const position = drawnIdx == null ? "" : '[data-drawn-idx="' + drawnIdx + '"]';
  return dbEl.querySelector('.db-row[data-row="' + rowId + '"]' + position + ' .db-cell[data-col="' + colId + '"]');
}
class DatabaseSelectionController {
  selections = /* @__PURE__ */ new Map();
  host;
  constructor(host) {
    this.host = host;
  }
  selectionFor(blockId) {
    let model = this.selections.get(blockId);
    if (!model) {
      model = new SelectionModel();
      this.selections.set(blockId, model);
    }
    return model;
  }
  peekSelection(blockId) {
    return this.selections.get(blockId);
  }
  getDrawnIndex(ctx, rowId, mounted) {
    const index = mounted ? Number(mounted.dataset.drawnIdx) : this.selections.get(ctx.b.id)?.active?.row;
    if (index != null && rowId && ctx.drawn[index]?.id === rowId) return index;
    return getDrawnRowIndex(ctx.drawn, ctx.drawnIndex, rowId);
  }
  selectedIds(ctx) {
    const rowsMap = this.host.getRowSelectionMap();
    let set = rowsMap.get(ctx.b.id);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      rowsMap.set(ctx.b.id, set);
    }
    return set;
  }
  selectedCount(blockId) {
    return this.host.getRowSelectionMap().get(blockId)?.size ?? 0;
  }
  hasSelectedRow(blockId, rowId) {
    return this.host.getRowSelectionMap().get(blockId)?.has(rowId) ?? false;
  }
  // The render plan excludes folded rows but can repeat a record in several groups.
  // Keep bulk actions in query order and visit each visible record once.
  visibleRows(ctx) {
    if (ctx.locked || !["table", "list"].includes(ctx.v.layout)) return [];
    const visible = ctx.drawnIndex ?? new Set(ctx.drawn.map((row) => row.id));
    return visible.size === ctx.rows.length ? ctx.rows : ctx.rows.filter((row) => visible.has(row.id));
  }
  selectedRows(ctx) {
    const set = this.selectedIds(ctx);
    if (!set.size) return [];
    return this.visibleRows(ctx).filter((rec) => set.has(rec.id));
  }
  selectRow(ctx, page, yes, shift = false, index) {
    if (ctx.locked || !page) return;
    const set = this.selectedIds(ctx);
    const list = ctx.drawn;
    if (shift && ctx.last) {
      const range = computeShiftRowRange(list, ctx.last, page, ctx.lastIndex, index);
      for (let i = 0; i < range.length; i++) {
        if (yes) set.add(range[i].id);
        else set.delete(range[i].id);
      }
    } else if (yes) {
      set.add(page.id);
    } else {
      set.delete(page.id);
    }
    ctx.last = page;
    ctx.lastIndex = index;
    this.updateSelected(ctx);
  }
  toggleRow(ctx, page) {
    this.selectRow(ctx, page, !this.selectedIds(ctx).has(page.id));
  }
  selectAllRows(ctx, yes) {
    const rowsMap = this.host.getRowSelectionMap();
    rowsMap.set(ctx.b.id, new Set(yes ? this.visibleRows(ctx).map((rec) => rec.id) : []));
    this.updateSelected(ctx);
  }
  updateSelected(ctx) {
    const set = this.selectedIds(ctx);
    const root = ctx.root;
    const rows = set.size ? this.visibleRows(ctx) : [];
    const summary = computeRowSelectionSync(set, rows);
    if (summary.picked.length !== set.size) {
      set.clear();
      for (const row of summary.picked) set.add(row.id);
    }
    if (!set.size || ctx.last && !ctx.drawn.includes(ctx.last)) {
      ctx.last = void 0;
      ctx.lastIndex = void 0;
    }
    const rowNodes = root.querySelectorAll(".db-row,.record-list");
    for (let i = 0; i < rowNodes.length; i++) {
      const el = rowNodes[i];
      const active = Boolean(el.dataset.row && set.has(el.dataset.row));
      el.classList.toggle("selected-row", active);
      const box = el.querySelector(".row-selector input");
      if (box) box.checked = active;
    }
    const { picked, available, allChecked, indeterminate } = summary;
    const wasSelecting = root.classList.contains("selecting-rows");
    root.classList.toggle("selecting-rows", picked.length > 0);
    if (wasSelecting !== picked.length > 0 && typeof matchMedia === "function" && matchMedia("(max-width:680px)").matches) {
      this.host.onMobileSelectionModeChange(ctx.b.id);
    }
    const checkAllNodes = root.querySelectorAll(".check-all");
    for (let i = 0; i < checkAllNodes.length; i++) {
      const tick = checkAllNodes[i].querySelector("input");
      if (!tick) continue;
      tick.checked = allChecked;
      tick.indeterminate = indeterminate;
    }
    const bar = root.querySelector(".bulk-holder");
    if (!bar) return;
    bar.replaceChildren();
    if (!picked.length) return;
    const { ui } = this.host;
    const editPropBtn = ui.btn(
      "pen",
      this.host.L("\u7F16\u8F91\u5C5E\u6027", "Edit property"),
      (_e, target) => {
        const rect = ui.pos(target);
        if (!available.length) {
          this.host.toast(this.host.L("\u6240\u9009\u8BB0\u5F55\u5DF2\u9501\u5B9A", "Selected records are locked"));
          return;
        }
        const editableCols = ctx.db.columns.filter(
          (col) => !this.host.isReadOnlyType(col.type) && col.type !== "title" && !this.host.isColumnLocked(ctx, col)
        );
        ui.pop(rect, [
          ui.label(this.host.L("\u4E3A\u9009\u4E2D\u7684\u884C\u8BBE\u7F6E\u5C5E\u6027", "Set a property for selected rows")),
          editableCols.map(
            (col) => ui.item(ui.typeIcon(col), col.name, () => this.host.editPropertyBulk(ctx, available, col, rect))
          )
        ]);
      },
      "btn small"
    );
    editPropBtn.disabled = !available.length;
    const copyBtn = ui.ib(
      "code",
      this.host.L("\u590D\u5236\u8868\u683C\u5185\u5BB9", "Copy cells"),
      () => {
        const doc = this.host.getDoc();
        if (!doc) return;
        const rowsTsv = picked.map((rec) => ctx.cols.map((col) => this.host.displayCell(doc, rec, col)));
        this.host.copyText(this.host.formatTsv(rowsTsv));
      },
      "",
      16
    );
    const trashBtn = !this.host.isPublicTeam() ? ui.ib(
      "trash",
      this.host.L("\u79FB\u5230\u56DE\u6536\u7AD9", "Move to trash"),
      () => this.removeRows(ctx, available),
      "",
      16
    ) : null;
    if (trashBtn) trashBtn.disabled = !available.length;
    const dupBtn = !ctx.orderLocked ? ui.ib(
      "duplicate",
      this.host.L("\u590D\u5236\u6240\u9009\u884C", "Duplicate selected"),
      () => this.duplicateRows(ctx, picked),
      "",
      16
    ) : null;
    const clearBtn = ui.ib(
      "x",
      this.host.L("\u53D6\u6D88\u9009\u62E9", "Deselect"),
      () => {
        set.clear();
        this.updateSelected(ctx);
      },
      "",
      16
    );
    bar.append(
      ui.div(
        "bulk-bar",
        ui.span("bulk-count", this.host.L("\u5DF2\u9009 ", "") + picked.length + this.host.L(" \u6761", " selected")),
        editPropBtn,
        copyBtn,
        dupBtn,
        trashBtn,
        clearBtn
      )
    );
  }
  duplicateRows(ctx, rows) {
    if (ctx.locked || ctx.orderLocked) return;
    const doc = this.host.getDoc();
    if (!doc) return;
    this.host.recordChange(ctx, null, true, () => {
      const topLevel = filterTopLevelSelectedRows(
        rows,
        (parentId) => this.host.ancestorsOf(doc, parentId).map((anc) => anc.id)
      );
      for (let i = 0; i < topLevel.length; i++) {
        const rec = topLevel[i];
        const next = this.host.copyPageRow(doc, rec, {
          title: this.host.titleOf(rec) + this.host.L(" \u526F\u672C", " copy"),
          locked: false
        });
        this.host.moveOrder(ctx.db.order, next.id, rec.id, true);
      }
      this.host.invalidateDb(ctx.db);
      this.selectedIds(ctx).clear();
    });
  }
  removeRows(ctx, rows) {
    if (ctx.locked || this.host.isPublicTeam()) return;
    const doc = this.host.getDoc();
    if (!doc) return;
    const removable = filterTopLevelSelectedRows(
      rows.filter((rec) => rec.db === ctx.db.id && this.host.canEditPage(rec)),
      (parent) => this.host.ancestorsOf(doc, parent).map((p) => p.id)
    );
    if (!removable.length) return;
    const canRestore = removable.every((rec) => this.host.canRestorePage(rec));
    const applied = this.host.changeRecords(ctx, new Set(removable), () => {
      for (let i = 0; i < removable.length; i++) this.host.trashPageRow(doc, removable[i]);
      this.selectedIds(ctx).clear();
      this.host.setActiveCell(null);
    });
    if (!applied) return;
    const message = removable.length + this.host.L(" \u6761\u8BB0\u5F55\u5DF2\u79FB\u5230\u56DE\u6536\u7AD9", " pages moved to trash");
    if (canRestore) this.host.toast(message, this.host.L("\u64A4\u9500", "Undo"), () => this.host.undo());
    else this.host.toast(message);
  }
  getBounds(ctx) {
    return computeSelectionBounds(
      this.selections.get(ctx.b.id),
      this.host.getActiveCell(),
      ctx.b.id,
      ctx.cols,
      (rowId) => this.getDrawnIndex(ctx, rowId)
    );
  }
  /**
   * O(1) fast-path check called on every cell render during virtual scrolling.
   * Avoids allocating SelectionModel or bounds tuples when no range is active.
   */
  isCellInRange(ctx, rowIdx, colIdx) {
    const sel = this.selections.get(ctx.b.id);
    if (sel && isMultiCellSelection(sel)) {
      return sel.contains(rowIdx, colIdx);
    }
    const active = this.host.getActiveCell();
    if (!active || active.block !== ctx.b.id || !active.anchor) return false;
    const [x1, x2, y1, y2] = this.getBounds(ctx);
    return x1 >= 0 && y1 >= 0 && colIdx >= x1 && colIdx <= x2 && rowIdx >= y1 && rowIdx <= y2;
  }
  isFillHandleCell(ctx, rowIdx, colIdx) {
    if (ctx.locked) return false;
    const sel = this.selections.get(ctx.b.id);
    return isCellFillHandleTarget(sel, false, rowIdx, colIdx);
  }
  syncSelectionDOM(ctx) {
    if (!ctx) return;
    const sel = this.selectionFor(ctx.b.id);
    const hasMulti = isMultiCellSelection(sel);
    const primary = sel.primaryRange();
    const rowNodes = ctx.root.querySelectorAll(".db-row");
    for (let i = 0; i < rowNodes.length; i++) {
      const rowEl = rowNodes[i];
      const y = this.getDrawnIndex(ctx, rowEl.dataset.row, rowEl);
      const cellNodes = rowEl.querySelectorAll(".db-cell");
      for (let j = 0; j < cellNodes.length; j++) {
        const el = cellNodes[j];
        const x = Number(el.dataset.colIdx);
        const isAct = sel.isActive(y, x);
        el.classList.toggle("focused", isAct);
        el.classList.toggle("in-range", hasMulti && sel.contains(y, x));
        if (primary && !ctx.locked && y === primary.bottom && x === primary.right) {
          this.host.onAttachFillHandle(el, ctx);
        } else {
          el.querySelector(".fill-handle")?.remove();
        }
      }
    }
  }
  activateCell(el, focus = true, extend = false, addNewRange = false) {
    if (!el) return;
    const block = el.closest(".database")?.dataset.block;
    const row = el.closest(".db-row");
    const rowId = row?.dataset.row;
    const colId = el.dataset.col;
    if (!block || !rowId || !colId) return;
    const ctx = this.host.getContext(block);
    if (!ctx) return;
    const y = this.getDrawnIndex(ctx, rowId, row);
    const x = Number(el.dataset.colIdx);
    if (y < 0 || x < 0) return;
    const sel = this.selectionFor(block);
    for (const [id, otherSel] of this.selections) {
      if (id !== block && otherSel.ranges.length) {
        otherSel.clear();
        this.syncSelectionDOM(this.host.getContext(id));
      }
    }
    if (addNewRange) sel.addRange(y, x);
    else if (extend) sel.extendTo(y, x);
    else sel.selectSingle(y, x);
    const prev = this.host.getActiveCell();
    const next = { block, p: rowId, c: colId };
    if (extend && prev?.block === block) {
      next.anchor = prev.anchor ?? { p: prev.p, c: prev.c };
    }
    this.host.setActiveCell(next);
    this.syncSelectionDOM(ctx);
    if (focus) el.focus({ preventScroll: true });
  }
  selectAllCells(ctx, activeRow, activeCol) {
    if (!ctx.drawn.length || !ctx.cols.length) return;
    this.selectionFor(ctx.b.id).selectAll(ctx.drawn.length, ctx.cols.length);
    this.host.setActiveCell({
      block: ctx.b.id,
      p: activeRow.id,
      c: activeCol.id,
      anchor: { p: ctx.drawn[0].id, c: ctx.cols[0].id }
    });
    this.syncSelectionDOM(ctx);
  }
  clearCellSelection(ctx) {
    this.host.setActiveCell(null);
    this.selectionFor(ctx.b.id).clear();
    this.syncSelectionDOM(ctx);
  }
  clearSelectionsOnOutsidePointerDown(target) {
    if (!this.isActivePane(target)) return;
    const el = targetToElement(target);
    if (el?.closest(".db-cell,#pop,.bulk-bar,.row-tools,.fill-handle")) return;
    this.host.setActiveCell(null);
    for (const [id, sel] of this.selections) {
      if (sel.ranges.length) {
        sel.clear();
        this.syncSelectionDOM(this.host.getContext(id));
      }
    }
    const staleCells = document.querySelectorAll(".db-cell.focused,.in-range");
    for (let i = 0; i < staleCells.length; i++) {
      staleCells[i].classList.remove("focused", "in-range");
    }
    const clickedBlock = el?.closest(".database")?.dataset.block ?? null;
    for (const [id, rowSelection] of this.host.getRowSelectionMap()) {
      const ctx = this.host.getContext(id);
      if (!rowSelection.size || !this.isActivePane(ctx?.root ?? null) || clickedBlock === id) continue;
      rowSelection.clear();
      if (ctx) this.updateSelected(ctx);
    }
  }
  releaseBlock(blockId) {
    this.selections.delete(blockId);
    this.host.getRowSelectionMap().delete(blockId);
    if (this.host.getActiveCell()?.block === blockId) this.host.setActiveCell(null);
  }
  retainOnly(keepBlockId) {
    for (const id of [...this.selections.keys()]) {
      if (id !== keepBlockId) this.selections.delete(id);
    }
    const active = this.host.getActiveCell();
    if (active && active.block !== keepBlockId) {
      this.host.setActiveCell(null);
    }
  }
  isActivePane(target) {
    return isActiveTablePane(this.host.getPeekId(), target);
  }
  isCoveredCell(target) {
    const peekId = this.host.getPeekId();
    return isCellCoveredByOverlay(target, {
      peekId,
      peekLeaving: !peekId && typeof document !== "undefined" && Boolean(document.querySelector("#peek .peek-overlay.leaving")),
      hasPop: this.host.hasPop(),
      isModal: this.host.isModal(),
      hasPickLayer: typeof document !== "undefined" && Boolean(document.querySelector(".pick-layer:not(.pick-leaving)"))
    });
  }
}
export {DatabaseSelectionController, computeFillDragTarget, computeRowSelectionSync, computeSelectionBounds, computeShiftRowRange, filterTopLevelSelectedRows, findMountedCellElement, getDrawnRowIndex, isActiveTablePane, isCellCoveredByOverlay, isCellFillHandleTarget, isCellInFillPreview, isMultiCellSelection, reconcileRange}
