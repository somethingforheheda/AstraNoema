// Auto-generated from web/database-rows.ts by ops/web-build.ts. Do not edit directly.
import {SUMMARY_GROUP_HEIGHT, hasActiveSummary} from './database-summary.js'
import {findMountedCellElement} from './database-selection.js'
import {S, copyAccess, title, pageURL, viewOwner, canDescribeDatabase} from './state.js'
import {groupBy, groupByNested, column, display, setCell, delimited, row, moveTo, copyPage, clone, seedForView, groupValue, trashed, recordTree, setRecordParent, ancestors, invalidateDB, sourceBlock} from './model.js'
import {h, div, span, icon, btn, ib, item, label, line, note, pop, pos, dismiss, checkbox, L, toast, copyText, stop, input} from './ui.js'
import {canSetRelation, editCell, viewChange, recordChange} from './properties.js'
import {recordTemplate} from './views.js'
import {canAddInGroup, occupiedGroup, groupLabel, groupLocked, isRegroup, groupDropInfo, applyRegroup, toastReadOnlyGroup, toastSortOrder} from './layouts.js'
import {touchMove, markEdge, animateUI} from './motion.js'
import {filteredView} from './view-filters.js'
function requireDoc() {
  if (!S.doc) throw new Error("Document is not loaded");
  return S.doc;
}
function isContainedNode(container, target) {
  return target instanceof Node && container.contains(target);
}
function foldedKey(ctx, p) {
  return "item:" + ctx.v.id + ":" + p.id;
}
function parentPicker(ctx, p, r) {
  if (ctx.configLocked || p.locked || !S.doc || !ctx.v) return;
  const ownsView = viewOwner(), previous = p.parent, sourceId = ctx.db.page;
  const live = () => {
    const doc = S.doc;
    if (!doc || !ownsView()) return null;
    const db = doc.dbs[ctx.db.id], record = doc.pages[p.id], host = doc.pages[ctx.p.id];
    const source = db && doc.pages[db.page];
    if (!db || db.trash || db.page !== sourceId || !source || trashed(doc, source) || !canDescribeDatabase(source, db) || !record || record.db !== db.id || record.template || record.locked || record.parent !== previous || trashed(doc, record) || !db.order.includes(record.id) || !host || host.locked || trashed(doc, host) || S.team && !S.team.canEdit(record)) return null;
    if (ctx.detail) {
      if (host !== record || sourceBlock(doc, db)?.id !== ctx.b.id) return null;
    } else {
      const current = S.context?.(ctx.b.id);
      if (!current?.root.isConnected || current.p !== host || current.db !== db || current.v.id !== ctx.v.id || current.filterUser !== ctx.filterUser || current.configLocked || current.locked) return null;
    }
    return { doc, db, record, host };
  };
  const eligible = (doc, db, x) => !!x && x.db === db.id && !x.template && !x.locked && !trashed(doc, x) && !ancestors(doc, x.id).some((a) => a.id === p.id);
  const changed = () => toast(L("\u7236\u9879\u76EE\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672C\u6B21\u672A\u4FDD\u5B58\u3002\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The parent or permissions changed. Select a parent again."));
  const choose = (id) => {
    dismiss();
    const target = live();
    if (!target) {
      changed();
      return;
    }
    const { doc, db, record, host } = target;
    const next = id ? doc.pages[id] : null;
    if (id && (!db.order.includes(id) || !eligible(doc, db, next))) {
      changed();
      return;
    }
    if (record.parent === (next?.id || db.page)) return;
    viewChange({ p: host, db, v: ctx.v }, () => {
      if (!setRecordParent(doc, record, next)) throw Error(L("\u65E0\u6CD5\u66F4\u6539\u7236\u9879\u76EE", "Unable to change the parent item"));
      if (next) S.collapsed.delete(foldedKey(ctx, next));
    });
    if (S.peekId) S.render();
  };
  const choices = div("menu-scroll");
  const find = input("", L("\u67E5\u627E\u7236\u9879\u76EE\u2026", "Find parent item\u2026"), draw);
  function draw() {
    const target = live();
    if (!target) {
      choices.replaceChildren(note(L("\u7236\u9879\u76EE\u6216\u6743\u9650\u5DF2\u53D8\u5316", "The parent or permissions changed")));
      return;
    }
    const { doc, db } = target;
    const q = find.value.toLowerCase();
    const results = db.order.map((id) => doc.pages[id]).filter((x) => eligible(doc, db, x) && title(x).toLowerCase().includes(q)).slice(0, 80);
    choices.replaceChildren(...results.map((x) => item("page", title(x), () => choose(x.id), previous === x.id ? icon("check", 15) : null)));
    if (!results.length) choices.append(note(L("\u6CA1\u6709\u53EF\u9009\u7684\u7236\u9879\u76EE", "No parent items available")));
  }
  draw();
  pop(
    r,
    [
      label(L("\u66F4\u6539\u7236\u9879\u76EE", "Change parent item")),
      div("pad", find),
      item("arrowUpRight", L("\u79FB\u5230\u9876\u5C42", "Move to top level"), () => choose(null), p.parent === ctx.db.page ? icon("check", 15) : null),
      line(),
      choices
    ],
    { width: 300, focus: find }
  );
}
function moveGroup(ctx, p, key, c = column(ctx.db, ctx.v.group)) {
  const doc = S.doc;
  if (!doc || !c || p.locked || !isRegroup(p, c, key)) return;
  if (groupLocked(ctx, c, key)) return toastReadOnlyGroup(occupiedGroup(c, key));
  const next = groupValue(doc, c, key);
  if (canSetRelation(doc, c, p, next)) setCell(doc, p, c, next);
}
function buildTableFlatItems(doc, ctx, baseHeight, hasWrapColumns, estimateWrappedHeight) {
  const { db, v } = ctx;
  const prop = column(db, v.group);
  const subProp = prop && v.subGroup && v.subGroup !== v.group ? column(db, v.subGroup) : void 0;
  const buckets = subProp ? groupByNested(doc, ctx.rows, prop, subProp, v.hideEmpty === false) : groupBy(doc, ctx.rows, prop, v.hideEmpty === false).map(([key, rows]) => ({ key, rows, subGroups: void 0 }));
  const items = [];
  const drawn = [];
  const drawnIndex = /* @__PURE__ */ new Map();
  const rowIdToFlat = /* @__PURE__ */ new Map();
  const nested = Boolean(db.subitems && (!v.subitems || v.subitems === "nested"));
  let rowCounter = 0;
  let footerItem = null;
  const pushRow = (p, tree, groupKey, subKey) => {
    const dIdx = drawn.length;
    drawn.push(p);
    if (!drawnIndex.has(p.id)) drawnIndex.set(p.id, dIdx);
    const flatIdx = items.length;
    const earlier = rowIdToFlat.get(p.id);
    if (earlier === void 0) rowIdToFlat.set(p.id, flatIdx);
    else if (typeof earlier === "number") rowIdToFlat.set(p.id, [earlier, flatIdx]);
    else earlier.push(flatIdx);
    items.push({ kind: "row", key: "r:" + p.id + ":" + groupKey + (subKey !== void 0 ? ":" + subKey : ""), p, rowNo: rowCounter++, drawnIdx: dIdx, groupKey, subKey, tree });
  };
  const pushRowList = (list, groupKey, subKey) => {
    if (nested) {
      const visible = recordTree(list, (p) => S.collapsed.has(foldedKey(ctx, p)));
      for (let i = 0; i < visible.length; i++) pushRow(visible[i].p, visible[i], groupKey, subKey);
    } else {
      for (let i = 0; i < list.length; i++) pushRow(list[i], null, groupKey, subKey);
    }
  };
  if (!buckets.length && !ctx.locked && !ctx.orderLocked) items.push({ kind: "add", key: "add" });
  for (const { key, rows, subGroups } of buckets) {
    const closed = Boolean(prop && S.collapsed.has(v.id + ":" + key));
    if (prop) {
      items.push({ kind: "group", key: "g:" + key, groupKey: key, prop, count: rows.length, closed });
      if (closed) continue;
    }
    if (subProp && subGroups) {
      for (const sg of subGroups) {
        const subUid = "sub:" + v.id + ":" + key + ":" + sg.key;
        const subClosed = S.collapsed.has(subUid);
        items.push({ kind: "subgroup", key: "sg:" + key + ":" + sg.key, groupKey: key, subKey: sg.key, subUid, prop: subProp, count: sg.rows.length, closed: subClosed });
        if (!subClosed) pushRowList(sg.rows, key, sg.key);
      }
    } else {
      pushRowList(rows, key);
    }
    if (!ctx.locked && !ctx.orderLocked && canAddInGroup(ctx, prop, key)) {
      if (!db.order.length && !ctx.p.database && !ctx.expanded && !ctx.b.linked && !prop && !S.query[ctx.b.id] && !filteredView(ctx).filters?.length) {
        for (let i = 0; i < 3; i++) items.push({ kind: "guide", key: "guide:" + i });
      }
      items.push({ kind: "add", key: "a:" + key, groupKey: key, prop });
    }
    if (hasActiveSummary(ctx.cols, v)) {
      const summaryItem = { kind: "summary", key: "s:" + key, groupKey: key, rows };
      if (prop) {
        items.push(summaryItem);
      } else {
        footerItem = summaryItem;
      }
    }
  }
  const heights = new Int32Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === "group") {
      heights[i] = 44;
      continue;
    }
    if (it.kind === "subgroup") {
      heights[i] = 36;
      continue;
    }
    if (it.kind === "guide") {
      heights[i] = baseHeight;
      continue;
    }
    if (it.kind === "add") {
      heights[i] = 35;
      continue;
    }
    if (it.kind === "summary") {
      heights[i] = SUMMARY_GROUP_HEIGHT;
      continue;
    }
    heights[i] = hasWrapColumns ? estimateWrappedHeight(it) : baseHeight;
  }
  return { items, drawn, drawnIndex, rowIdToFlat, heights, footerItem };
}
class DatabaseRowsController {
  host;
  constructor(host) {
    this.host = host;
  }
  rowMenu(ctx, p, r) {
    const owns = viewOwner(), blockId = ctx.b.id, hostId = ctx.p.id, viewId = ctx.v.id, dbId = ctx.db.id;
    const { access, filterUser, locked, configLocked, orderLocked } = ctx;
    const isPicked = this.host.hasSelectedRow(blockId, p.id);
    const selected = isPicked ? this.host.selectedRows(ctx) : [p];
    const ids = selected.map((rec) => rec.id);
    const titleCol = ctx.db.columns.find((c) => c.type === "title");
    const changed = () => toast(L("\u8BB0\u5F55\u3001\u89C6\u56FE\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u884C\u83DC\u5355\u3002", "Records, view or permissions changed. Reopen the row menu."));
    const action = (run) => () => {
      const doc = S.doc, live = this.host.getContext(blockId), rec = doc?.pages[p.id];
      if (!owns() || !doc || !live?.root.isConnected || live.p.id !== hostId || live.p !== doc.pages[hostId] || live.db.id !== dbId || live.db !== doc.dbs[dbId] || live.db.trash || live.v.id !== viewId || live.filterUser !== filterUser || live.access !== access || access !== S.team?.access || locked !== live.locked || configLocked !== live.configLocked || orderLocked !== live.orderLocked || !rec || rec.db !== dbId || rec.template || rec.parent !== p.parent || !!rec.locked !== !!p.locked || trashed(doc, rec) || !live.rows.includes(rec) || this.host.hasSelectedRow(blockId, rec.id) !== isPicked) return changed();
      const picked = isPicked ? this.host.selectedRows(live) : [rec];
      if (!ids.length || picked.length !== ids.length || picked.some((row2, i) => row2.id !== ids[i] || row2 !== doc.pages[row2.id] || row2.db !== dbId || row2.trash || !!row2.locked !== !!selected[i].locked)) return changed();
      return run(live, rec, picked);
    };
    pop(r, [
      item("panelRight", L("\u4FA7\u8FB9\u6253\u5F00", "Open in side peek"), action((live, rec) => live.open(rec, { mode: "side" }))),
      item("maximize", L("\u6574\u9875\u6253\u5F00", "Open as page"), action((_, rec) => S.navigate(rec))),
      item("link", L("\u590D\u5236\u94FE\u63A5", "Copy link"), action((_, rec) => copyText(pageURL(rec)))),
      item("duplicate", L("\u590D\u5236\u8868\u683C\u5185\u5BB9", "Copy cells"), action((live, _, rows) => {
        const doc = requireDoc();
        copyText(delimited(rows.map((rec) => live.cols.map((c) => display(doc, rec, c))), "	"));
      })),
      !locked && !p.locked && titleCol ? item("pen", L("\u7F16\u8F91\u6807\u9898", "Edit title"), action((live, rec) => {
        const col = column(live.db, titleCol.id);
        if (col?.type !== "title" || S.team?.columnLocked(live, col)) return changed();
        editCell(live, rec, col, r);
      })) : null,
      !locked ? [
        line(),
        item("checkSquare", isPicked ? L("\u53D6\u6D88\u9009\u62E9\u6B64\u884C", "Deselect row") : L("\u9009\u62E9\u8BB0\u5F55", "Select row"), action((live, rec) => live.select(rec))),
        !orderLocked ? item("plus", L("\u5728\u4E0B\u65B9\u63D2\u5165", "Insert below"), action((live, rec) => live.add({ after: rec, inline: true }))) : null,
        !configLocked && !p.locked ? [
          item("plus", L("\u6DFB\u52A0\u5B50\u9879\u76EE", "Add sub-item"), action((live, rec) => live.add({ parent: rec, inline: true }))),
          item("arrowUpRight", L("\u66F4\u6539\u7236\u9879\u76EE", "Change parent item"), action((live, rec) => parentPicker(live, rec, r)))
        ] : null,
        !orderLocked ? item("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), action((live, _, rows) => this.host.duplicateRows(live, rows))) : null,
        !p.locked && !S.team?.public ? item("trash", L("\u79FB\u5230\u56DE\u6536\u7AD9", "Move to trash"), action((live, _, rows) => this.host.removeRows(live, rows)), null, "danger") : null
      ] : null
    ], { width: 230, sheet: true });
  }
  addRow(ctx, options = {}) {
    if (!ctx?.db || ctx.locked || ctx.orderLocked || !S.doc) return;
    const { db, v } = ctx;
    if (!canAddInGroup(ctx, column(db, v.group), options.group)) {
      toast(L("\u8FD9\u4E2A\u5206\u7EC4\u4E3A\u53EA\u8BFB\u6216\u5DF2\u4E0D\u53EF\u7528\uFF0C\u8BF7\u9009\u62E9\u5176\u4ED6\u5206\u7EC4\u3002", "Choose another group. This group is read-only or unavailable."));
      return;
    }
    const doc = S.doc, values = options.props;
    if (values && db.columns.some((c) => Object.hasOwn(values, c.id) && !canSetRelation(doc, c, void 0, values[c.id]))) {
      toast(L("\u5173\u8054\u8BB0\u5F55\u4E0D\u53EF\u7F16\u8F91\uFF0C\u5DF2\u4FDD\u7559\u586B\u5199\u5185\u5BB9\u3002", "The related record is not editable. Your entries were kept."));
      return;
    }
    const requested = options.template;
    const id = requested === void 0 ? db.default : typeof requested === "string" ? requested : requested?.id;
    const template = id && db.templates.includes(id) ? recordTemplate(db, id) : null;
    if (requested && !template) {
      toast(L("\u6A21\u677F\u5DF2\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9", "Template unavailable. Choose another template."));
      return;
    }
    const created = { page: void 0 };
    recordChange(ctx, null, true, () => {
      const doc2 = requireDoc();
      const name = options.title ?? template?.title ?? "";
      const props = seedForView(doc2, db, filteredView(ctx), options.group, options.day, template?.props, name);
      if (options.props) Object.assign(props, clone(options.props));
      const nextPage = template ? copyPage(doc2, template, { title: name, template: false, locked: false, props }, true, copyAccess()) : row(doc2, db, name, props, {}, S.team?.info);
      if (template) invalidateDB(db, doc2);
      created.page = nextPage;
      const afterParentId = options.after?.parent;
      const afterParent = afterParentId ? doc2.pages[afterParentId] : void 0;
      const parent = options.parent || (afterParent?.db === db.id ? afterParent : null);
      if (parent && !ctx.configLocked) {
        if (!setRecordParent(doc2, nextPage, parent)) throw Error(L("\u65E0\u6CD5\u66F4\u6539\u7236\u9879\u76EE", "Unable to change the parent item"));
        S.collapsed.delete(foldedKey(ctx, parent));
      }
      for (const c of db.columns) if (c.type === "relation" && c.mirror && nextPage.props[c.id]) {
        if (canSetRelation(doc2, c, nextPage, nextPage.props[c.id])) setCell(doc2, nextPage, c, nextPage.props[c.id]);
        else delete nextPage.props[c.id];
      }
      if (options.after) {
        moveTo(db.order, nextPage.id, options.after.id, true);
        invalidateDB(db);
      }
      if (!options.keepSearch) delete S.query[ctx.b.id];
      this.host.clearSelectedRows(ctx);
    });
    const liveDoc = S.doc;
    const p = created.page;
    if (!p || !liveDoc || liveDoc.pages[p.id] !== p) return;
    if (options.silent) return p;
    const live = this.host.getContext(ctx.b.id) || ctx;
    if (options.inline && v.layout === "table") {
      this.host.scrollToCell(ctx.b.id, p.id, "title");
      const titleCol = column(db, "title");
      const target = titleCol ? findMountedCellElement(ctx.b.id, p.id, titleCol.id) : null;
      if (target && titleCol) {
        this.host.activateCell(target, false);
        editCell(live, p, titleCol, target, { select: true });
        return p;
      }
    }
    live.open(p, { focus: true });
    return p;
  }
  dragRow(ctx, p, grip, el) {
    const liveRow = () => {
      const rowId = el?.dataset.row;
      return (rowId ? S.doc?.pages[rowId] : void 0) || p;
    };
    grip.draggable = true;
    if (el && !p.locked) {
      touchMove(
        grip,
        el,
        "row",
        () => {
          const cur = liveRow();
          if (cur && !cur.locked) S.drag = { type: "dbrow", db: ctx.db.id, row: cur.id };
        },
        () => {
          S.drag = null;
        },
        el.matches(".record-list") ? ".record-list" : ".db-row",
        (t) => this.rowMenu(this.host.getContext(ctx.b.id) || ctx, liveRow(), t)
      );
    }
    grip.ondragstart = (e) => {
      const cur = liveRow();
      if (!cur || cur.locked) {
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      S.drag = { type: "dbrow", db: ctx.db.id, row: cur.id };
      if (e.dataTransfer) {
        e.dataTransfer.setData("text/plain", title(cur));
        e.dataTransfer.effectAllowed = "move";
        if (el) e.dataTransfer.setDragImage(el, 10, 10);
      }
    };
    grip.ondragend = () => {
      S.drag = null;
      ctx.root.querySelectorAll(".drop-before,.drop-after,.drop-over").forEach((x) => x.classList.remove("drop-before", "drop-after", "drop-over"));
    };
  }
  // Tables recycle row elements. Resolve the live record, group and view at
  // interaction time so controls never act on a previous occupant of the row.
  rowTools(ctx, p, el, groupKey, subKey) {
    const live = () => this.host.getContext(ctx.b.id) || ctx;
    const record = () => {
      const rowId = el.dataset.row;
      return rowId ? S.doc?.pages[rowId] : void 0;
    };
    const add = ib("plus", L("\u5728\u4E0B\u65B9\u63D2\u5165", "Insert below"), () => {
      const current = live(), after = record();
      if (after) current.add({ after, inline: true, group: current.v.group ? groupKey() : void 0 });
    }, "row-insert tiny", 16);
    const grip = ib("grip", L("\u62D6\u52A8\u6392\u5E8F\uFF0C\u70B9\u51FB\u6253\u5F00\u83DC\u5355", "Drag to reorder, click for options"), (_e, t) => {
      const rec = record();
      if (rec) this.rowMenu(live(), rec, t);
    }, "row-grip tiny", 16);
    const check = checkbox(
      this.host.hasSelectedRow(ctx.b.id, p.id),
      (yes, e) => {
        this.host.selectRow(live(), record(), yes, Boolean(e.shiftKey) || Boolean(live().shiftSelecting), Number(el.dataset.drawnIdx));
      },
      L("\u9009\u62E9\u8BB0\u5F55", "Select row")
    );
    check.addEventListener("click", (e) => {
      live().shiftSelecting = e.shiftKey;
    });
    this.dragRow(ctx, p, grip, el);
    const draggedRowId = () => {
      const drag = S.drag;
      if (!drag || drag.type !== "dbrow" || drag.db !== ctx.db.id || !drag.row || live().locked) return null;
      return drag.row;
    };
    const dropInfo = (current, source) => {
      const key = subKey?.();
      const subCol = key == null ? null : column(current.db, current.v.subGroup);
      return groupDropInfo(current, source, column(current.db, current.v.group), groupKey(), subCol, key);
    };
    const below = (e) => {
      const r = pos(el);
      return e.clientY >= r.top + r.height / 2;
    };
    el.ondragover = (e) => {
      const rowId = draggedRowId();
      const doc = S.doc;
      if (!rowId || !doc) return;
      const current = live(), source = doc.pages[rowId];
      if (!source || source.locked) return;
      const sec = el.closest(".card-section");
      if (!e.altKey || current.configLocked || record()?.locked) {
        const info = dropInfo(current, source);
        if (info.locked) {
          stop(e);
          markEdge(el);
          el.classList.remove("drop-over");
          sec?.classList.remove("drop-over");
          return;
        }
        if (info.fixedOrder) {
          stop(e);
          markEdge(el);
          if (sec) {
            el.classList.remove("drop-over");
            sec.classList.toggle("drop-over", info.regroup);
          } else {
            el.classList.toggle("drop-over", info.regroup);
          }
          return;
        }
      }
      stop(e);
      el.classList.remove("drop-over");
      sec?.classList.remove("drop-over");
      markEdge(el, rowId === el.dataset.row ? null : below(e) ? "after" : "before");
    };
    el.ondragleave = (e) => {
      if (!isContainedNode(el, e.relatedTarget)) {
        markEdge(el);
        el.classList.remove("drop-over");
      }
    };
    el.ondrop = (e) => {
      const rowId = draggedRowId();
      const doc = S.doc;
      if (!rowId || !doc) return;
      stop(e);
      const current = live(), source = doc.pages[rowId], target = record();
      const after = el.classList.contains("drop-after") || !el.classList.contains("drop-before") && below(e);
      S.drag = null;
      markEdge(el);
      el.classList.remove("drop-over");
      el.closest(".card-section")?.classList.remove("drop-over");
      if (!source || source.locked || !target || source === target) return;
      if (e.altKey && !current.configLocked && !target.locked) {
        viewChange(current, () => {
          const liveDoc = requireDoc();
          if (!setRecordParent(liveDoc, source, target)) throw Error(L("\u4E0D\u80FD\u79FB\u5165\u81EA\u5DF1\u7684\u5B50\u9879\u76EE", "Cannot move into a descendant"));
          S.collapsed.delete(foldedKey(current, target));
        });
        return;
      }
      const info = dropInfo(current, source);
      if (info.locked) return toastReadOnlyGroup(info.occupied);
      if (info.fixedOrder && !info.regroup) return toastSortOrder(current);
      recordChange(current, source, !info.fixedOrder, () => {
        if (!info.fixedOrder) {
          moveTo(current.db.order, source.id, target.id, after);
          invalidateDB(current.db);
        }
        applyRegroup(current, source, info);
      });
    };
    return div("row-tools", ctx.orderLocked ? null : add, grip, h("label", "row-selector", check));
  }
  mountStructuralItem(ctx, item2, metrics, syncGuideColumns) {
    const { v, db } = ctx;
    if (item2.kind === "group") {
      const el2 = div("db-vitem db-vgroup");
      const groupUid = v.id + ":" + item2.groupKey;
      const lbl = btn(item2.closed ? "right" : "down", [groupLabel(ctx, item2.prop, item2.groupKey), span("group-count", String(item2.count))], () => {
        const opened = !!item2.closed;
        if (item2.closed) S.collapsed.delete(groupUid);
        else S.collapsed.add(groupUid);
        S.render("db:" + db.id);
        const svg = ctx.root.querySelector('.group-label[data-group-key="' + CSS.escape(groupUid) + '"] > svg:first-child');
        if (svg) animateUI(svg, [{ rotate: opened ? "-90deg" : "90deg" }, { rotate: "0deg" }], 170);
      }, "btn group-label", "", 14);
      lbl.dataset.groupKey = groupUid;
      lbl.setAttribute("aria-expanded", String(!item2.closed));
      el2.append(div("group-heading", lbl, !ctx.locked && !ctx.orderLocked && canAddInGroup(ctx, item2.prop, item2.groupKey) ? ib("plus", L("\u5728\u6B64\u7EC4\u65B0\u5EFA", "New page in group"), () => ctx.add({ group: item2.groupKey, inline: true }), "tiny", 16) : null));
      if (!ctx.locked && item2.prop) {
        el2.ondragover = (e) => {
          const drag = S.drag, doc = S.doc;
          if (!drag || drag.type !== "dbrow" || drag.db !== db.id || !drag.row || !doc) return;
          const liveCtx = this.host.getContext(ctx.b.id) || ctx, source = doc.pages[drag.row];
          if (!source || source.locked) return;
          stop(e);
          const regroup = isRegroup(source, item2.prop, item2.groupKey);
          el2.classList.toggle("drop-over", regroup && !groupLocked(liveCtx, item2.prop, item2.groupKey));
        };
        el2.ondragleave = (e) => {
          if (!isContainedNode(el2, e.relatedTarget)) el2.classList.remove("drop-over");
        };
        el2.ondrop = (e) => {
          const drag = S.drag, doc = S.doc;
          if (!drag || drag.type !== "dbrow" || drag.db !== db.id || !drag.row || !doc) return;
          stop(e);
          el2.classList.remove("drop-over");
          const liveCtx = this.host.getContext(ctx.b.id) || ctx, source = doc.pages[drag.row];
          S.drag = null;
          if (!source || source.locked) return;
          if (!isRegroup(source, item2.prop, item2.groupKey)) return;
          if (groupLocked(liveCtx, item2.prop, item2.groupKey)) return toastReadOnlyGroup(occupiedGroup(item2.prop, item2.groupKey));
          recordChange(liveCtx, source, false, () => moveGroup(liveCtx, source, item2.groupKey));
        };
      }
      return { el: el2, itemKey: item2.key, item: item2, colMap: null };
    }
    if (item2.kind === "subgroup") {
      const el2 = div("db-vitem db-vsubgroup");
      const lbl = btn(item2.closed ? "right" : "down", [groupLabel(ctx, item2.prop, item2.subKey), span("group-count", String(item2.count))], () => {
        if (item2.closed) S.collapsed.delete(item2.subUid);
        else S.collapsed.add(item2.subUid);
        S.render("db:" + db.id);
      }, "btn group-label sub-group-label", "", 13);
      lbl.dataset.groupKey = item2.subUid;
      lbl.setAttribute("aria-expanded", String(!item2.closed));
      el2.append(div("group-heading sub-heading", lbl));
      return { el: el2, itemKey: item2.key, item: item2, colMap: null };
    }
    if (item2.kind === "guide") {
      const el2 = btn(null, null, () => ctx.add({ inline: true }), "db-vitem db-guide", L("\u65B0\u5EFA\u9875\u9762", "New page"));
      el2.tabIndex = -1;
      if (metrics.gutterWidth) {
        const gutter = span("db-v-gutter");
        gutter.style.width = metrics.gutterWidth + "px";
        el2.append(gutter);
      }
      const entry = { el: el2, itemKey: item2.key, item: item2, colMap: /* @__PURE__ */ new Map() };
      syncGuideColumns(entry);
      return entry;
    }
    const el = div("db-vitem db-vadd", btn("plus", L("\u65B0\u5EFA\u9875\u9762", "New page"), () => ctx.add({ group: item2.prop ? item2.groupKey : void 0, inline: true }), "btn add-row"));
    return { el, itemKey: item2.key, item: item2, colMap: null };
  }
}
export {DatabaseRowsController, buildTableFlatItems, foldedKey, isContainedNode, moveGroup, parentPicker}
